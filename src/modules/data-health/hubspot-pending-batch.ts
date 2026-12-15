// ============================================================================
// CCE-5 lote (15/12/2026) — Aprovação em lote das sugestões com 90 pontos ou mais
// (Marcéllo, 15/12/2026 12:06 ET: "Pode preparar a aprovação em lote das sugestões com 90 pontos
// ou mais, só branch e PR, sem merge e sem deploy.").
//  - Prévia (GET, só leitura): itens PENDENTE com melhor sugestão >= 90 e segunda sugestão pelo
//    menos 10 pontos abaixo (ou inexistente), fora os excluídos por regra (tipo, Seta, CNPJ
//    diferente, destino disputado por mais de um pendente, destino inexistente).
//  - Aprovação (POST): um item por vez, SEMPRE por approveHubspotPendingMerge (mesmas regras:
//    confirm, motivo, CNPJs diferentes, Seta, versão). Falha de um item não para os demais.
//  - Auditoria: um evento do lote + os registros de cada item (feitos pelo merge individual).
// ============================================================================
import { randomUUID } from 'node:crypto';
import type { CrmRepository } from '../../db/repository';
import type { Company, Contact } from '../../db/types';
import { digitsOnly, OWN_COMPANY_CNPJS } from './hubspot-pending-matching';
import {
  approveHubspotPendingMerge,
  HubspotPendingError,
  HUBSPOT_PENDING_AUDIT_SOURCE,
  requireReason,
  stiContactsByHubspotId,
  type PendingActor,
} from './hubspot-pending-service';
import type { HubspotPendingCompany, HubspotPendingStore } from './hubspot-pending-store';

export const BATCH_MIN_SCORE = 90;
export const BATCH_MIN_GAP = 10;
export const BATCH_MAX_ITEMS = 500;
/** CNPJs da própria Seta (o segundo aparece em cadastros antigos; nunca recebe merge). */
export const BATCH_OWN_CNPJS = new Set<string>([...OWN_COMPANY_CNPJS, '14806925000132']);

export type BatchExclusionReason =
  | 'TIPO_NAO_PERMITIDO'
  | 'SEGUNDA_SUGESTAO_PROXIMA'
  | 'DESTINO_INEXISTENTE'
  | 'DESTINO_SETA'
  | 'CNPJ_DIFERENTE'
  | 'DESTINO_DISPUTADO';

export const BATCH_EXCLUSION_LABEL: Record<BatchExclusionReason, string> = {
  TIPO_NAO_PERMITIDO: 'Tipo do pendente exige revisão individual (conflito, CNPJ repetido ou CNPJ inválido).',
  SEGUNDA_SUGESTAO_PROXIMA: 'A segunda sugestão está a menos de 10 pontos da melhor.',
  DESTINO_INEXISTENTE: 'A empresa sugerida não existe mais no cadastro.',
  DESTINO_SETA: 'A empresa sugerida é a própria Seta.',
  CNPJ_DIFERENTE: 'A empresa sugerida tem CNPJ diferente do pendente.',
  DESTINO_DISPUTADO: 'Mais de um pendente aponta para a mesma empresa sugerida: revisão manual.',
};

export interface BatchPreviewRow {
  id: string;
  hubspotId: string;
  name: string;
  kind: string;
  cnpj: string | null;
  rowVersion: number;
  score: number;
  secondScore: number | null;
  targetCompanyId: string;
  targetCompanyName: string;
  targetCnpj: string | null;
  requiresMissingCnpjConfirmation: boolean;
  contactsCount: number;
  contactsToLink: number;
  dealsCount: number;
}

export interface BatchExcludedRow extends Omit<BatchPreviewRow, 'contactsToLink'> {
  reason: BatchExclusionReason;
  reasonLabel: string;
  reasons: BatchExclusionReason[];
  /** Outros pendentes que também apontam para o mesmo destino (DESTINO_DISPUTADO). */
  disputedWith?: string[];
}

export interface BatchPreview {
  criteria: { minScore: number; minGap: number; maxItemsPerCall: number };
  included: BatchPreviewRow[];
  excluded: BatchExcludedRow[];
  counts: {
    evaluated: number;
    included: number;
    excluded: number;
    excludedByReason: Record<BatchExclusionReason, number>;
    contactsToLink: number;
    dealsAffected: number;
    requiresMissingCnpjConfirmation: number;
    batches: number;
  };
  generatedAt: string;
}

async function loadAllPending(store: HubspotPendingStore): Promise<HubspotPendingCompany[]> {
  const out: HubspotPendingCompany[] = [];
  const limit = 500;
  for (let offset = 0; ; offset += limit) {
    const page = await store.list({ status: 'ALL', limit, offset, sort: 'score' });
    out.push(...page.items);
    if (page.items.length < limit || out.length >= page.total) break;
  }
  return out;
}

function contactsToLinkCount(p: HubspotPendingCompany, targetId: string, byHs: Map<string, Contact>, repo: CrmRepository): number {
  let n = 0;
  for (const hsId of p.contactHubspotIds || []) {
    const c = byHs.get(hsId);
    if (!c) continue;
    if (c.companyId === targetId) continue;
    if (c.companyId && repo.getCompanyById(c.companyId)) continue;
    n++;
  }
  return n;
}

/** Prévia só leitura: nada é gravado (nem recálculo de sugestões). Usa as sugestões guardadas na fila. */
export async function buildHubspotPendingBatchPreview(repo: CrmRepository, store: HubspotPendingStore): Promise<BatchPreview> {
  const all = await loadAllPending(store);
  const open = all.filter((p) => p.status === 'PENDENTE');
  // Destino disputado: conta todos os pendentes ainda abertos (PENDENTE ou PULADO) cuja melhor sugestão é o destino.
  const pointers = new Map<string, string[]>();
  for (const p of all) {
    if (p.status !== 'PENDENTE' && p.status !== 'PULADO') continue;
    const t = p.suggestions?.[0]?.companyId;
    if (!t) continue;
    const arr = pointers.get(t) || [];
    arr.push(p.id);
    pointers.set(t, arr);
  }
  const byHs = stiContactsByHubspotId(repo);
  const included: BatchPreviewRow[] = [];
  const excluded: BatchExcludedRow[] = [];
  let evaluated = 0;
  for (const p of open) {
    const best = p.suggestions?.[0];
    if (!best || Number(best.score) < BATCH_MIN_SCORE) continue;
    evaluated++;
    const second = p.suggestions[1] || null;
    const target: Company | undefined = repo.getCompanyById(best.companyId);
    const reasons: BatchExclusionReason[] = [];
    if (p.kind !== 'SEM_CNPJ') reasons.push('TIPO_NAO_PERMITIDO');
    if (second && Number(best.score) - Number(second.score) < BATCH_MIN_GAP) reasons.push('SEGUNDA_SUGESTAO_PROXIMA');
    const td = digitsOnly(target?.cnpj ?? best.companyCnpj);
    const pd = digitsOnly(p.cnpj);
    if (!target) reasons.push('DESTINO_INEXISTENTE');
    if (BATCH_OWN_CNPJS.has(td) || BATCH_OWN_CNPJS.has(pd)) reasons.push('DESTINO_SETA');
    if (pd && td && pd !== td) reasons.push('CNPJ_DIFERENTE');
    const others = (pointers.get(best.companyId) || []).filter((id) => id !== p.id);
    if (others.length > 0) reasons.push('DESTINO_DISPUTADO');
    const base = {
      id: p.id,
      hubspotId: p.hubspotId,
      name: p.name,
      kind: p.kind,
      cnpj: p.cnpj || null,
      rowVersion: p.rowVersion,
      score: Number(best.score),
      secondScore: second ? Number(second.score) : null,
      targetCompanyId: best.companyId,
      targetCompanyName: target?.name || best.companyName,
      targetCnpj: (target?.cnpj ?? best.companyCnpj) || null,
      requiresMissingCnpjConfirmation: !pd || !td,
      contactsCount: (p.contactHubspotIds || []).length,
      dealsCount: (p.dealHubspotIds || []).length,
    };
    if (reasons.length) {
      excluded.push({
        ...base,
        reason: reasons[0],
        reasonLabel: BATCH_EXCLUSION_LABEL[reasons[0]],
        reasons,
        ...(others.length ? { disputedWith: others } : {}),
      });
    } else {
      included.push({ ...base, contactsToLink: contactsToLinkCount(p, best.companyId, byHs, repo) });
    }
  }
  const byReason: Record<BatchExclusionReason, number> = {
    TIPO_NAO_PERMITIDO: 0, SEGUNDA_SUGESTAO_PROXIMA: 0, DESTINO_INEXISTENTE: 0, DESTINO_SETA: 0, CNPJ_DIFERENTE: 0, DESTINO_DISPUTADO: 0,
  };
  for (const e of excluded) byReason[e.reason]++;
  const deals = new Set<string>();
  const byId = new Map(open.map((p) => [p.id, p]));
  for (const r of included) for (const d of byId.get(r.id)?.dealHubspotIds || []) deals.add(String(d));
  const sortRows = <T extends { score: number; name: string; id: string }>(a: T, b: T) => b.score - a.score || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
  included.sort(sortRows);
  excluded.sort(sortRows);
  return {
    criteria: { minScore: BATCH_MIN_SCORE, minGap: BATCH_MIN_GAP, maxItemsPerCall: BATCH_MAX_ITEMS },
    included,
    excluded,
    counts: {
      evaluated,
      included: included.length,
      excluded: excluded.length,
      excludedByReason: byReason,
      contactsToLink: included.reduce((s, r) => s + r.contactsToLink, 0),
      dealsAffected: deals.size,
      requiresMissingCnpjConfirmation: included.filter((r) => r.requiresMissingCnpjConfirmation).length,
      batches: Math.ceil(included.length / BATCH_MAX_ITEMS),
    },
    generatedAt: new Date().toISOString(),
  };
}

export interface BatchApproveInput {
  confirm?: unknown;
  confirmMissingCnpj?: unknown;
  reason?: unknown;
  items?: unknown;
  actor: PendingActor;
}

export interface BatchItemResult {
  id: string;
  ok: boolean;
  status: 'MESCLADO' | 'JA_APLICADO' | 'FALHOU';
  targetCompanyId: string | null;
  contactsLinked: number;
  code?: string;
  error?: string;
  httpStatus?: number;
}

const ID_RE = /^hsp-[0-9A-Za-z_-]{1,64}$/;

export async function approveHubspotPendingBatch(repo: CrmRepository, store: HubspotPendingStore, input: BatchApproveInput) {
  if (input.confirm !== true) {
    throw new HubspotPendingError(422, 'CONFIRMATION_REQUIRED', 'A aprovação em lote é manual: confirme explicitamente (confirm: true).', { requiresConfirmation: true });
  }
  const reason = requireReason(input.reason);
  if (!Array.isArray(input.items) || input.items.length === 0) {
    throw new HubspotPendingError(400, 'BATCH_ITEMS_REQUIRED', 'Envie a lista de itens da prévia (items: [{ id, expectedRowVersion }]).');
  }
  if (input.items.length > BATCH_MAX_ITEMS) {
    throw new HubspotPendingError(400, 'BATCH_TOO_LARGE', 'No máximo ' + BATCH_MAX_ITEMS + ' itens por chamada (enviados: ' + input.items.length + ').', { maxItems: BATCH_MAX_ITEMS, received: input.items.length });
  }
  const items: Array<{ id: string; expectedRowVersion: number; targetCompanyId: string | null }> = [];
  const seen = new Set<string>();
  for (const raw of input.items as unknown[]) {
    const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const id = String(o.id ?? '');
    if (!ID_RE.test(id)) throw new HubspotPendingError(400, 'PENDING_ID_INVALID', 'Identificador de pendente inválido na lista do lote: "' + id.slice(0, 80) + '".');
    if (seen.has(id)) throw new HubspotPendingError(400, 'BATCH_DUPLICATE_ITEM', 'O item ' + id + ' aparece mais de uma vez na lista do lote.');
    seen.add(id);
    const v = o.expectedRowVersion;
    if (v === undefined || v === null || v === '' || !Number.isInteger(Number(v))) {
      throw new HubspotPendingError(400, 'BATCH_VERSION_REQUIRED', 'Informe o expectedRowVersion do item ' + id + ' (vem da prévia).');
    }
    items.push({ id, expectedRowVersion: Number(v), targetCompanyId: o.targetCompanyId ? String(o.targetCompanyId) : null });
  }

  const batchId = 'hspb-' + randomUUID();
  const batchTag = ' [lote ' + batchId + ']';
  const preview = await buildHubspotPendingBatchPreview(repo, store);
  const eligible = new Map(preview.included.map((r) => [r.id, r]));
  const excludedById = new Map(preview.excluded.map((r) => [r.id, r]));
  const results: BatchItemResult[] = [];

  for (const it of items) {
    const el = eligible.get(it.id);
    if (!el) {
      const ex = excludedById.get(it.id);
      results.push({
        id: it.id, ok: false, status: 'FALHOU', targetCompanyId: null, contactsLinked: 0,
        code: 'BATCH_ITEM_NOT_ELIGIBLE',
        error: ex ? 'Item fora do lote: ' + ex.reasonLabel : 'Item fora da prévia atual do lote (mudou, já foi resolvido ou não tem sugestão ≥ 90).',
        httpStatus: 409,
      });
      continue;
    }
    if (it.targetCompanyId && it.targetCompanyId !== el.targetCompanyId) {
      results.push({ id: it.id, ok: false, status: 'FALHOU', targetCompanyId: el.targetCompanyId, contactsLinked: 0, code: 'BATCH_TARGET_CHANGED', error: 'A empresa sugerida mudou desde a prévia.', httpStatus: 409 });
      continue;
    }
    try {
      // Sem atalhos: exatamente o mesmo caminho do merge individual do painel.
      const r = await approveHubspotPendingMerge(repo, store, {
        pendingId: it.id,
        targetCompanyId: el.targetCompanyId,
        confirm: true,
        confirmMissingCnpj: input.confirmMissingCnpj,
        reason: reason.length + batchTag.length <= 1000 ? reason + batchTag : reason,
        expectedRowVersion: it.expectedRowVersion,
        actor: input.actor,
      });
      results.push({
        id: it.id,
        ok: true,
        status: r.alreadyApplied ? 'JA_APLICADO' : 'MESCLADO',
        targetCompanyId: el.targetCompanyId,
        contactsLinked: r.details?.contactsLinked?.length ?? 0,
      });
    } catch (err) {
      if (err instanceof HubspotPendingError) {
        results.push({ id: it.id, ok: false, status: 'FALHOU', targetCompanyId: el.targetCompanyId, contactsLinked: 0, code: err.code, error: err.message, httpStatus: err.status });
      } else {
        const code = (err as { code?: string }).code;
        results.push({ id: it.id, ok: false, status: 'FALHOU', targetCompanyId: el.targetCompanyId, contactsLinked: 0, code: code || 'HUBSPOT_PENDING_ERROR', error: 'Não foi possível mesclar este item.', httpStatus: 500 });
      }
    }
  }

  const merged = results.filter((r) => r.status === 'MESCLADO').length;
  const already = results.filter((r) => r.status === 'JA_APLICADO').length;
  const failed = results.filter((r) => !r.ok).length;
  const contactsLinked = results.reduce((s, r) => s + r.contactsLinked, 0);
  const failedByCode: Record<string, number> = {};
  for (const r of results) if (!r.ok && r.code) failedByCode[r.code] = (failedByCode[r.code] || 0) + 1;
  const counts = { requested: items.length, merged, alreadyApplied: already, failed, contactsLinked, failedByCode };
  const audit = repo.appendCrmRecordAudit({
    actorName: input.actor.name,
    actorEmail: input.actor.email,
    action: 'MERGE',
    entityType: 'COMPANY',
    entityId: batchId,
    entityLabel: 'Aprovação em lote de sugestões ≥ 90',
    details:
      'Motivo: ' + reason + '. Painel de pendentes (CCE-5): aprovação em lote ' + batchId + ' por ' + input.actor.name + ': ' +
      items.length + ' item(ns) enviado(s), ' + merged + ' mesclado(s), ' + already + ' já aplicado(s), ' + failed + ' falha(s); ' + contactsLinked + ' contato(s) ligado(s).',
    metadata: {
      source: HUBSPOT_PENDING_AUDIT_SOURCE,
      kind: 'HUBSPOT_PENDING_BATCH',
      batchId,
      approvedBy: input.actor,
      reason,
      confirmMissingCnpj: input.confirmMissingCnpj === true,
      counts,
      items: results.map((r) => ({ id: r.id, status: r.status, targetCompanyId: r.targetCompanyId, code: r.code || null })),
    },
    source: 'API',
  });
  return { batchId, auditId: audit.id, counts, results };
}

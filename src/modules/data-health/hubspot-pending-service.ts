// ============================================================================
// CCE-5 (15/12/2026) — Ações do painel de pendentes do HubSpot (merge manual, criar, rejeitar, pular).
// Regras obrigatórias (Marcéllo, 29/10 e 26/11/2026):
//  - CNPJs diferentes NUNCA são mesclados (422 CONFLICTING_CNPJ_MERGE_BLOCKED);
//  - sem CNPJ em qualquer lado: só merge manual com confirmMissingCnpj: true;
//  - todo merge é manual: confirm: true + motivo obrigatório;
//  - a empresa-alvo mantém CNPJ e dados: só campos VAZIOS são completados, o resto do registro do
//    HubSpot vai para customProperties.hubspotMergedRecords[<id HubSpot>] (com o id do HubSpot);
//  - contatos associados são ligados à empresa sem trocar donos (contato já ligado a outra empresa
//    não é movido);
//  - histórico do HubSpot vira eventos de timeline (metadata.source = 'HUBSPOT');
//  - auditoria (crmRecordAuditLogs) com quem aprovou, o motivo e o antes/depois;
//  - idempotente: repetir a mesma aprovação devolve alreadyApplied sem duplicar nada.
// ============================================================================
import type { CrmRepository } from '../../db/repository';
import type { Company, Contact, TimelineEvent } from '../../db/types';
import { diffRecordFields } from '../crm-audit/record-audit';
import { validateCnpj } from './validators';
import { CompanyMatchIndex, corporateDomainOf, digitsOnly, OWN_COMPANY_CNPJS, type HubspotPendingSuggestion } from './hubspot-pending-matching';
import { applySuggestions } from './hubspot-pending-queue';
import type { HubspotPendingCompany, HubspotPendingResolution, HubspotPendingStatus, HubspotPendingStore } from './hubspot-pending-store';

export interface PendingActor {
  name: string;
  email: string | null;
}

export class HubspotPendingError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {}
  ) {
    super(message);
  }
}

export const REASON_MIN_LEN = 3;
export const REASON_MAX_LEN = 1000;
export const HUBSPOT_PENDING_AUDIT_SOURCE = 'HUBSPOT_PENDING';
export const HUBSPOT_TIMELINE_SOURCE = 'HUBSPOT';

function requireReason(reason: unknown, required = true): string {
  const r = String(reason ?? '').trim();
  if (r.length > REASON_MAX_LEN) {
    throw new HubspotPendingError(400, 'REASON_TOO_LONG', 'O motivo pode ter no máximo ' + REASON_MAX_LEN + ' caracteres (enviado: ' + r.length + ').', { maxLength: REASON_MAX_LEN, length: r.length });
  }
  if (required && r.length < REASON_MIN_LEN) {
    throw new HubspotPendingError(400, 'REASON_REQUIRED', 'Informe o motivo da decisão (mínimo de ' + REASON_MIN_LEN + ' caracteres).');
  }
  return r;
}

export { requireReason };

const isBlank = (v: unknown) => v === null || v === undefined || String(v).trim() === '';

function snapshot(c: Company): Record<string, unknown> {
  return JSON.parse(JSON.stringify(c)) as Record<string, unknown>;
}

/** Contatos do STI-hub por id do HubSpot (customProperties.hubspotId ou id cont-hs-<id>). */
export function stiContactsByHubspotId(repo: CrmRepository): Map<string, Contact> {
  const map = new Map<string, Contact>();
  for (const c of repo.listContacts()) {
    const hs = String((c.customProperties || {}).hubspotId || '');
    if (hs) map.set(hs, c);
    else if (c.id.startsWith('cont-hs-')) map.set(c.id.slice('cont-hs-'.length), c);
  }
  return map;
}

/** Empresa do STI-hub que já recebeu este registro do HubSpot (merge/criação anterior ou importação). */
export function companyHoldingHubspotId(repo: CrmRepository, hubspotId: string): Company | undefined {
  return repo.listCompanies().find((c) => {
    const cp = (c.customProperties || {}) as Record<string, unknown>;
    const merged = Array.isArray(cp.hubspotMergedIds) ? (cp.hubspotMergedIds as unknown[]).map(String) : [];
    return merged.includes(hubspotId) || String(cp.hubspotId || '') === hubspotId;
  });
}

/** Campos que o merge completaria na empresa-alvo (só os vazios). */
export function fillPreview(p: HubspotPendingCompany, target: Company): Record<string, unknown> {
  const fill: Record<string, unknown> = {};
  const dom = corporateDomainOf(p.domain);
  if (isBlank(target.domain) && dom) fill.domain = dom;
  if (isBlank(target.city) && p.address?.city) fill.city = p.address.city;
  if (isBlank(target.state) && p.address?.state) fill.state = p.address.state;
  const cp = (target.customProperties || {}) as Record<string, unknown>;
  if (isBlank(cp.phone) && isBlank(cp.telefone) && p.phone) fill.phone = p.phone;
  if (isBlank(cp.hubspotId)) fill.hubspotId = p.hubspotId;
  return fill;
}

export interface ApplyDetails {
  filledFields: string[];
  contactsLinked: string[];
  contactsAlreadyLinked: string[];
  contactsLinkedElsewhere: string[];
  contactsNotFound: string[];
  timelineEventIds: string[];
  auditId: string;
}

function applyPendingToCompany(
  repo: CrmRepository,
  p: HubspotPendingCompany,
  targetId: string,
  before: Record<string, unknown>,
  action: 'MERGE' | 'CREATE',
  actor: PendingActor,
  reason: string,
  now: string
): ApplyDetails {
  const target = repo.getCompanyById(targetId);
  if (!target) throw new HubspotPendingError(404, 'TARGET_COMPANY_NOT_FOUND', 'Empresa de destino não encontrada.');
  const fill = fillPreview(p, target);
  const cp = { ...((target.customProperties || {}) as Record<string, unknown>) };
  const mergedIds = Array.isArray(cp.hubspotMergedIds) ? (cp.hubspotMergedIds as unknown[]).map(String) : [];
  const records = cp.hubspotMergedRecords && typeof cp.hubspotMergedRecords === 'object' ? { ...(cp.hubspotMergedRecords as Record<string, unknown>) } : {};
  records[p.hubspotId] = {
    pendingId: p.id,
    kind: p.kind,
    kindReason: p.kindReason,
    action,
    name: p.name,
    domain: p.domain,
    phone: p.phone,
    cnpj: p.cnpj,
    address: p.address,
    hubspotOwnerId: p.hubspotOwnerId,
    hubspotOwnerName: p.hubspotOwnerName,
    properties: p.properties,
    contactHubspotIds: p.contactHubspotIds,
    dealHubspotIds: p.dealHubspotIds,
    history: p.history,
    approvedBy: actor,
    reason,
    at: now,
  };
  const patch: Record<string, unknown> = {};
  if (fill.domain) patch.domain = fill.domain;
  if (fill.city) patch.city = fill.city;
  if (fill.state) patch.state = fill.state;
  const nextCp: Record<string, unknown> = {
    ...cp,
    hubspotMergedIds: mergedIds.includes(p.hubspotId) ? mergedIds : [...mergedIds, p.hubspotId],
    hubspotMergedRecords: records,
  };
  if (fill.phone) nextCp.phone = fill.phone;
  if (fill.hubspotId) nextCp.hubspotId = fill.hubspotId;
  patch.customProperties = nextCp;
  repo.updateCompany(target.id, patch);

  // Contatos: liga só os que estão sem empresa (ou com empresa que não existe mais); dono intocado.
  const byHs = stiContactsByHubspotId(repo);
  const linked: string[] = [];
  const already: string[] = [];
  const elsewhere: string[] = [];
  const notFound: string[] = [];
  const contactChanges: Array<{ contactId: string; before: string | null; after: string }> = [];
  for (const hsId of p.contactHubspotIds) {
    const c = byHs.get(hsId);
    if (!c) { notFound.push(hsId); continue; }
    if (c.companyId === target.id) { already.push(c.id); continue; }
    if (c.companyId && repo.getCompanyById(c.companyId)) { elsewhere.push(c.id); continue; }
    const prevCompany = c.companyId || null;
    const ownerBefore = c.ownerId;
    const upd = repo.updateContact(c.id, { companyId: target.id });
    if (upd && upd.ownerId !== ownerBefore) {
      // nunca deveria acontecer: dono é preservado explicitamente
      repo.updateContact(c.id, { ownerId: ownerBefore });
    }
    linked.push(c.id);
    contactChanges.push({ contactId: c.id, before: prevCompany, after: target.id });
  }

  // Histórico do HubSpot => timeline (ids determinísticos; nada é duplicado numa repetição).
  const existing = new Set(repo.listTimelineEvents().map((e: TimelineEvent) => e.id));
  const evtIds: string[] = [];
  const baseMeta = { source: HUBSPOT_TIMELINE_SOURCE, importSource: 'hubspot', hubspotCompanyId: p.hubspotId, pendingId: p.id };
  const mk = (id: string, input: Partial<TimelineEvent> & { type: TimelineEvent['type']; title: string }) => {
    if (existing.has(id)) return;
    repo.createTimelineEvent({ ...input, id, companyId: target.id });
    existing.add(id);
    evtIds.push(id);
  };
  const safe = p.hubspotId.replace(/[^0-9A-Za-z]/g, '');
  if (p.history?.hubspotCreatedAt) {
    mk('evt-hsp-' + safe + '-criacao', {
      type: 'NOTE',
      title: 'HubSpot: empresa "' + p.name + '" cadastrada no HubSpot',
      body: 'Registro original do HubSpot (id ' + p.hubspotId + ').' + (p.hubspotOwnerName ? ' Dono no HubSpot: ' + p.hubspotOwnerName + '.' : ''),
      metadata: { ...baseMeta, kind: 'HUBSPOT_COMPANY_CREATED' },
      actor: 'HubSpot',
      createdAt: p.history.hubspotCreatedAt,
    });
  }
  for (const d of p.history?.deals || []) {
    const valor = d.amount !== null ? (d.currency || 'BRL') + ' ' + d.amount.toFixed(2) : 'sem valor';
    mk('evt-hsp-' + safe + '-deal-' + d.hubspotDealId.replace(/[^0-9A-Za-z]/g, ''), {
      type: 'NOTE',
      title: 'HubSpot: negócio "' + (d.name || d.hubspotDealId) + '"',
      body: [
        'Valor: ' + valor,
        d.pipeline ? 'Funil HubSpot: ' + d.pipeline : '',
        d.stage ? 'Etapa HubSpot: ' + d.stage : '',
        d.closeDate ? 'Fechamento: ' + d.closeDate.slice(0, 10) : '',
        d.ownerName ? 'Dono no HubSpot: ' + d.ownerName : '',
        'Id do negócio no HubSpot: ' + d.hubspotDealId,
      ].filter(Boolean).join('\n'),
      metadata: { ...baseMeta, kind: 'HUBSPOT_DEAL', hubspotDealId: d.hubspotDealId },
      actor: d.ownerName || 'HubSpot',
      createdAt: d.createdAt || p.history.hubspotCreatedAt || now,
    });
  }
  for (const e of p.history?.engagements || []) {
    mk('evt-hsp-' + safe + '-eng-' + String(e.id).replace(/[^0-9A-Za-z]/g, ''), {
      type: e.type,
      title: 'HubSpot: ' + e.title,
      body: e.body,
      metadata: { ...baseMeta, kind: 'HUBSPOT_ENGAGEMENT', hubspotEngagementId: e.id },
      actor: e.actor || 'HubSpot',
      createdAt: e.createdAt,
    });
  }
  mk('evt-hsp-' + safe + '-' + (action === 'MERGE' ? 'merge' : 'criada'), {
    type: 'NOTE',
    title:
      action === 'MERGE'
        ? 'HubSpot: empresa "' + p.name + '" mesclada nesta empresa'
        : 'HubSpot: empresa criada a partir do HubSpot ("' + p.name + '")',
    body: [p.history?.summary || '', 'Motivo: ' + reason, 'Aprovado por: ' + actor.name + (actor.email ? ' <' + actor.email + '>' : '')].filter(Boolean).join('\n'),
    metadata: { ...baseMeta, kind: action === 'MERGE' ? 'HUBSPOT_PENDING_MERGE' : 'HUBSPOT_PENDING_CREATE', approvedBy: actor, reason, contactsLinked: linked },
    actor: actor.name,
    createdAt: now,
  });

  const after = repo.getCompanyById(target.id)!;
  const audit = repo.appendCrmRecordAudit({
    actorName: actor.name,
    actorEmail: actor.email,
    action,
    entityType: 'COMPANY',
    entityId: target.id,
    entityLabel: after.name,
    changes: diffRecordFields(before, snapshot(after)),
    details:
      'Motivo: ' + reason + '. Painel de pendentes HubSpot (CCE-5): empresa HubSpot ' + p.hubspotId + ' "' + p.name + '" ' +
      (action === 'MERGE' ? 'mesclada em' : 'criada como') + ' "' + after.name + '" (CNPJ ' + (after.cnpj || 'não cadastrado') + '). ' +
      linked.length + ' contato(s) ligado(s); donos intocados.',
    metadata: {
      source: HUBSPOT_PENDING_AUDIT_SOURCE,
      pendingId: p.id,
      hubspotId: p.hubspotId,
      kind: p.kind,
      approvedBy: actor,
      reason,
      primaryId: target.id,
      duplicateId: p.id,
      targetCnpj: after.cnpj || null,
      hubspotCnpj: p.cnpj || null,
      filledFields: Object.keys(fill),
      contactsLinked: contactChanges,
      contactsAlreadyLinked: already,
      contactsLinkedElsewhere: elsewhere,
      contactsNotFound: notFound,
      timelineEventIds: evtIds,
    },
    source: 'API',
  });
  return {
    filledFields: Object.keys(fill),
    contactsLinked: linked,
    contactsAlreadyLinked: already,
    contactsLinkedElsewhere: elsewhere,
    contactsNotFound: notFound,
    timelineEventIds: evtIds,
    auditId: audit.id,
  };
}

async function loadPending(store: HubspotPendingStore, id: string): Promise<HubspotPendingCompany> {
  const p = await store.get(id);
  if (!p) throw new HubspotPendingError(404, 'PENDING_NOT_FOUND', 'Pendente do HubSpot não encontrado.');
  return p;
}

function checkVersion(p: HubspotPendingCompany, expected: unknown): void {
  if (expected === undefined || expected === null || expected === '') return;
  if (Number(expected) !== p.rowVersion) {
    throw new HubspotPendingError(409, 'PENDING_VERSION_CONFLICT', 'Este pendente foi alterado por outra pessoa. Recarregue antes de decidir.', { rowVersion: p.rowVersion });
  }
}

async function claim(store: HubspotPendingStore, p: HubspotPendingCompany, status: HubspotPendingStatus, resolution: HubspotPendingResolution): Promise<HubspotPendingCompany> {
  const claimed = await store.update(p.id, p.rowVersion, { ...p, status, resolution });
  if (!claimed) throw new HubspotPendingError(409, 'PENDING_VERSION_CONFLICT', 'Este pendente foi alterado por outra pessoa. Recarregue antes de decidir.');
  return claimed;
}

async function finish(store: HubspotPendingStore, claimed: HubspotPendingCompany, details: ApplyDetails): Promise<HubspotPendingCompany> {
  const resolution: HubspotPendingResolution = {
    ...(claimed.resolution as HubspotPendingResolution),
    auditIds: [details.auditId],
    contactsLinked: details.contactsLinked,
    contactsAlreadyLinked: details.contactsAlreadyLinked,
    contactsLinkedElsewhere: details.contactsLinkedElsewhere,
    contactsNotFound: details.contactsNotFound,
    timelineEventIds: details.timelineEventIds,
    filledFields: details.filledFields,
  };
  // Melhor esforço: o marcador na empresa (hubspotMergedIds) já garante a idempotência.
  return (await store.update(claimed.id, claimed.rowVersion, { ...claimed, resolution }).catch(() => null)) || { ...claimed, resolution };
}

async function rollbackClaim(store: HubspotPendingStore, claimed: HubspotPendingCompany, original: HubspotPendingCompany): Promise<void> {
  await store.update(claimed.id, claimed.rowVersion, { ...original }).catch(() => null);
}

export interface MergeInput {
  pendingId: string;
  targetCompanyId: string;
  confirm?: unknown;
  confirmMissingCnpj?: unknown;
  reason?: unknown;
  expectedRowVersion?: unknown;
  actor: PendingActor;
}

export async function approveHubspotPendingMerge(repo: CrmRepository, store: HubspotPendingStore, input: MergeInput) {
  const p = await loadPending(store, input.pendingId);
  const targetId = String(input.targetCompanyId || '').trim();
  if (!targetId) throw new HubspotPendingError(400, 'TARGET_REQUIRED', 'Informe a empresa de destino (targetCompanyId).');

  if (p.status === 'MESCLADO') {
    if (p.resolution?.targetCompanyId === targetId) {
      return { alreadyApplied: true, pending: p, company: repo.getCompanyById(targetId) || null };
    }
    throw new HubspotPendingError(409, 'PENDING_ALREADY_RESOLVED', 'Este pendente já foi mesclado em outra empresa.', { resolution: p.resolution });
  }
  if (p.status === 'CRIADO' || p.status === 'REJEITADO') {
    throw new HubspotPendingError(409, 'PENDING_ALREADY_RESOLVED', 'Este pendente já foi resolvido (' + p.status + '). Reabra antes de mesclar.', { resolution: p.resolution });
  }
  const target = repo.getCompanyById(targetId);
  if (!target) throw new HubspotPendingError(404, 'TARGET_COMPANY_NOT_FOUND', 'Empresa de destino não encontrada.');

  // Regra fiscal: CNPJs diferentes nunca são unificados.
  const pd = digitsOnly(p.cnpj);
  const td = digitsOnly(target.cnpj);
  if (OWN_COMPANY_CNPJS.has(td)) {
    throw new HubspotPendingError(422, 'OWN_COMPANY_MERGE_BLOCKED', 'A própria Seta (CNPJ ' + target.cnpj + ') não recebe empresas do HubSpot. Se o HubSpot tem o CNPJ da Seta neste cliente, é erro de cadastro: rejeite ou crie com o CNPJ correto.');
  }
  if (pd && td && pd !== td) {
    throw new HubspotPendingError(
      422,
      'CONFLICTING_CNPJ_MERGE_BLOCKED',
      'Bloqueio Fiscal: a empresa do HubSpot "' + p.name + '" (CNPJ ' + p.cnpj + ') e "' + target.name + '" (CNPJ ' + target.cnpj +
        ') têm CNPJs diferentes e não podem ser unificadas, mesmo que compartilhem domínio, grupo econômico ou sejam matriz/filial.',
      { pendingCnpj: p.cnpj, targetCnpj: target.cnpj }
    );
  }

  // Idempotência mesmo se a fila não tiver registrado o resultado (falha depois do merge).
  const holder = companyHoldingHubspotId(repo, p.hubspotId);
  if (holder && holder.id !== target.id) {
    throw new HubspotPendingError(409, 'HUBSPOT_ALREADY_LINKED_ELSEWHERE', 'Este registro do HubSpot já está na empresa "' + holder.name + '".', { companyId: holder.id });
  }
  const holderMerged = holder && Array.isArray(holder.customProperties?.hubspotMergedIds) && (holder.customProperties.hubspotMergedIds as unknown[]).map(String).includes(p.hubspotId);

  if (input.confirm !== true) {
    throw new HubspotPendingError(422, 'CONFIRMATION_REQUIRED', 'O merge é manual: confirme explicitamente (confirm: true).', { requiresConfirmation: true });
  }
  if ((!pd || !td) && input.confirmMissingCnpj !== true) {
    throw new HubspotPendingError(
      422,
      'MISSING_CNPJ_CONFIRMATION_REQUIRED',
      'Falta CNPJ: "' + p.name + '" (CNPJ ' + (p.cnpj || 'não cadastrado') + ') e "' + target.name + '" (CNPJ ' + (target.cnpj || 'não cadastrado') +
        ') não têm CNPJ nas duas. Para mesclar manualmente, confirme explicitamente (confirmMissingCnpj: true).',
      { requiresConfirmation: true, pendingCnpj: p.cnpj || null, targetCnpj: target.cnpj || null }
    );
  }
  const reason = requireReason(input.reason);
  checkVersion(p, input.expectedRowVersion);

  const now = new Date().toISOString();
  const resolution: HubspotPendingResolution = { action: 'MERGE', targetCompanyId: target.id, by: input.actor, reason, at: now, auditIds: [] };
  const claimed = await claim(store, p, 'MESCLADO', resolution);
  if (holderMerged) {
    // já aplicado antes (fila ficou para trás): só registra o resultado
    return { alreadyApplied: true, pending: claimed, company: repo.getCompanyById(target.id) || null };
  }
  let details: ApplyDetails;
  try {
    details = applyPendingToCompany(repo, claimed, target.id, snapshot(target), 'MERGE', input.actor, reason, now);
  } catch (err) {
    await rollbackClaim(store, claimed, p);
    throw err;
  }
  const done = await finish(store, claimed, details);
  return { alreadyApplied: false, pending: done, company: repo.getCompanyById(target.id) || null, details };
}

export interface CreateInput {
  pendingId: string;
  cnpj: unknown;
  name?: unknown;
  confirm?: unknown;
  reason?: unknown;
  expectedRowVersion?: unknown;
  actor: PendingActor;
}

export async function createCompanyFromHubspotPending(repo: CrmRepository, store: HubspotPendingStore, input: CreateInput) {
  const p = await loadPending(store, input.pendingId);
  const newId = 'comp-hs-' + p.hubspotId.replace(/[^0-9A-Za-z]/g, '');
  if (p.status === 'CRIADO') {
    const c = repo.getCompanyById(p.resolution?.targetCompanyId || newId);
    if (c) return { alreadyApplied: true, pending: p, company: c };
  }
  if (p.status === 'MESCLADO' || p.status === 'REJEITADO') {
    throw new HubspotPendingError(409, 'PENDING_ALREADY_RESOLVED', 'Este pendente já foi resolvido (' + p.status + ').', { resolution: p.resolution });
  }
  const v = validateCnpj(typeof input.cnpj === 'string' ? input.cnpj : String(input.cnpj ?? ''));
  if (!v.isValid || !v.digits) {
    throw new HubspotPendingError(422, 'INVALID_CNPJ', 'Informe um CNPJ válido para criar a empresa.', { reasonCode: v.reason || null });
  }
  if (OWN_COMPANY_CNPJS.has(v.digits)) {
    throw new HubspotPendingError(422, 'OWN_COMPANY_MERGE_BLOCKED', 'O CNPJ informado é o da própria Seta.');
  }
  const pdValid = validateCnpj(p.cnpj);
  if (pdValid.isValid && pdValid.digits !== v.digits && !OWN_COMPANY_CNPJS.has(pdValid.digits || '')) {
    throw new HubspotPendingError(422, 'CNPJ_DIFFERS_FROM_HUBSPOT', 'O CNPJ informado é diferente do CNPJ válido que o HubSpot tem para esta empresa (' + pdValid.formatted + ').', { hubspotCnpj: pdValid.formatted });
  }
  const existing = repo.listCompanies().find((c) => digitsOnly(c.cnpj) === v.digits);
  if (existing) {
    // Mesmo pendente repetido depois de falha na fila: a empresa criada por ele já existe.
    if (existing.id === newId && String(existing.customProperties?.hubspotId || '') === p.hubspotId) {
      // segue para registrar/completar (idempotente)
    } else {
      throw new HubspotPendingError(409, 'CNPJ_ALREADY_EXISTS', 'Já existe uma empresa com este CNPJ: "' + existing.name + '". Use o merge com ela.', {
        existingCompanyId: existing.id,
        existingCompanyName: existing.name,
      });
    }
  }
  const holder = companyHoldingHubspotId(repo, p.hubspotId);
  if (holder && holder.id !== newId) {
    throw new HubspotPendingError(409, 'HUBSPOT_ALREADY_LINKED_ELSEWHERE', 'Este registro do HubSpot já está na empresa "' + holder.name + '".', { companyId: holder.id });
  }
  if (input.confirm !== true) {
    throw new HubspotPendingError(422, 'CONFIRMATION_REQUIRED', 'Criar a empresa exige confirmação explícita (confirm: true).', { requiresConfirmation: true });
  }
  const reason = requireReason(input.reason);
  checkVersion(p, input.expectedRowVersion);

  const now = new Date().toISOString();
  const claimed = await claim(store, p, 'CRIADO', { action: 'CREATE', targetCompanyId: newId, by: input.actor, reason, at: now, auditIds: [] });
  let details: ApplyDetails;
  try {
    let company = repo.getCompanyById(newId);
    let before: Record<string, unknown> = {};
    if (!company) {
      const dom = corporateDomainOf(p.domain);
      company = repo.createCompany({
        id: newId,
        name: String(input.name ?? '').trim() || p.name,
        cnpj: v.formatted,
        domain: dom,
        city: p.address?.city ?? null,
        state: p.address?.state ?? null,
        customProperties: {
          hubspotId: p.hubspotId,
          importSource: 'hubspot-pending-cce5',
          ...(p.phone ? { phone: p.phone } : {}),
          ...(p.hubspotOwnerId ? { hubspotOriginalOwnerId: p.hubspotOwnerId } : {}),
          ...(p.history?.hubspotCreatedAt ? { hubspotCreatedAt: p.history.hubspotCreatedAt } : {}),
        },
      });
    } else {
      before = snapshot(company);
    }
    details = applyPendingToCompany(repo, claimed, company.id, before, 'CREATE', input.actor, reason, now);
  } catch (err) {
    await rollbackClaim(store, claimed, p);
    throw err;
  }
  const done = await finish(store, claimed, details);
  return { alreadyApplied: false, pending: done, company: repo.getCompanyById(newId) || null, details };
}

export interface DecisionInput {
  pendingId: string;
  reason?: unknown;
  expectedRowVersion?: unknown;
  actor: PendingActor;
}

/** Rejeitar (REJEITADO), pular (PULADO) ou reabrir (PENDENTE). Auditado; idempotente. */
export async function decideHubspotPending(
  repo: CrmRepository,
  store: HubspotPendingStore,
  decision: 'REJECT' | 'SKIP' | 'REOPEN',
  input: DecisionInput
) {
  const p = await loadPending(store, input.pendingId);
  const target: HubspotPendingStatus = decision === 'REJECT' ? 'REJEITADO' : decision === 'SKIP' ? 'PULADO' : 'PENDENTE';
  if (p.status === target) return { alreadyApplied: true, pending: p };
  const allowedFrom: Record<typeof decision, HubspotPendingStatus[]> = {
    REJECT: ['PENDENTE', 'PULADO'],
    SKIP: ['PENDENTE'],
    REOPEN: ['PULADO', 'REJEITADO'],
  };
  if (!allowedFrom[decision].includes(p.status)) {
    throw new HubspotPendingError(409, 'PENDING_INVALID_TRANSITION', 'Não é possível ' + (decision === 'REJECT' ? 'rejeitar' : decision === 'SKIP' ? 'pular' : 'reabrir') + ' um pendente em ' + p.status + '.', { status: p.status });
  }
  const reason = requireReason(input.reason, decision !== 'SKIP');
  checkVersion(p, input.expectedRowVersion);
  const now = new Date().toISOString();
  const audit = repo.appendCrmRecordAudit({
    actorName: input.actor.name,
    actorEmail: input.actor.email,
    action: 'UPDATE',
    entityType: 'COMPANY',
    entityId: p.id,
    entityLabel: 'HubSpot ' + p.hubspotId + ' — ' + p.name,
    changes: [{ field: 'status', before: p.status, after: target }],
    details: (reason ? 'Motivo: ' + reason + '. ' : '') + 'Painel de pendentes HubSpot (CCE-5): ' + p.status + ' -> ' + target + '.',
    metadata: { source: HUBSPOT_PENDING_AUDIT_SOURCE, pendingId: p.id, hubspotId: p.hubspotId, kind: p.kind, decision, approvedBy: input.actor, reason },
    source: 'API',
  });
  const resolution: HubspotPendingResolution | null =
    decision === 'REOPEN'
      ? null
      : { action: decision, targetCompanyId: null, by: input.actor, reason, at: now, auditIds: [audit.id] };
  const saved = await store.update(p.id, p.rowVersion, { ...p, status: target, resolution });
  if (!saved) throw new HubspotPendingError(409, 'PENDING_VERSION_CONFLICT', 'Este pendente foi alterado por outra pessoa. Recarregue antes de decidir.');
  return { alreadyApplied: false, pending: saved };
}

/** Recalcula as sugestões contra o estado atual (detalhe) e guarda se mudaram (melhor esforço). */
export async function refreshHubspotPendingSuggestions(repo: CrmRepository, store: HubspotPendingStore, p: HubspotPendingCompany, limit?: number): Promise<HubspotPendingCompany> {
  if (p.status !== 'PENDENTE' && p.status !== 'PULADO') return p;
  const index = new CompanyMatchIndex(repo.listCompanies(), repo.listContacts());
  const before = JSON.stringify(p.suggestions);
  const next = applySuggestions({ ...p }, index, limit);
  if (JSON.stringify(next.suggestions) === before) return p;
  return (await store.update(p.id, p.rowVersion, next).catch(() => null)) || next;
}

export function suggestionWithPreview(p: HubspotPendingCompany, s: HubspotPendingSuggestion, repo: CrmRepository) {
  const c = repo.getCompanyById(s.companyId);
  return { ...s, fillPreview: c ? fillPreview(p, c) : {} };
}

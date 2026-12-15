// ============================================================================
// CCE-5 (15/12/2026) — Negócios do HubSpot sem empresa que precisam de decisão manual.
// Gravados pela importação de negócios (15/12) com companyId nulo e:
//  - customProperties.pendentePainel = true + hubspotCompanyIdsPendentes (empresas do HubSpot
//    associadas, nenhuma no STI-hub com CNPJ único);
//  - customProperties.contatosEmpresasDivergentes = true (contatos do negócio em empresas diferentes).
// O usuário escolhe a empresa; só companyId e marcadores mudam (valor, etapa, dono intocados).
// Não mexe na fila de empresas.
// ============================================================================
import type { CrmRepository } from '../../db/repository';
import type { Deal } from '../../db/types';
import { diffRecordFields } from '../crm-audit/record-audit';
import { companyHoldingHubspotId, HubspotPendingError, type PendingActor, requireReason, HUBSPOT_PENDING_AUDIT_SOURCE } from './hubspot-pending-service';
import { pendingIdFor, type HubspotPendingStore } from './hubspot-pending-store';

export type PendingDealReason = 'EMPRESAS_HUBSPOT_PENDENTES' | 'CONTATOS_EM_EMPRESAS_DIVERGENTES';

export interface PendingDealCandidate {
  companyId: string | null;
  companyName: string | null;
  companyCnpj: string | null;
  source: 'EMPRESA_HUBSPOT_NO_STI' | 'FILA_PENDENTES' | 'EMPRESA_DO_CONTATO';
  hubspotCompanyId?: string;
  pendingId?: string;
  pendingStatus?: string;
  pendingName?: string;
  pendingTopSuggestion?: { companyId: string; companyName: string; score: number; band: string } | null;
  /**
   * true: a empresa do HubSpot ainda está na fila (PENDENTE/PULADO ou fora da fila) — não existe no
   * STI-hub; usar a sugestão dela no negócio NÃO resolve o pendente (decida a empresa no painel).
   */
  candidateStillPending: boolean;
  contactIds?: string[];
}

export interface PendingDealWarning {
  code: 'CANDIDATE_STILL_PENDING';
  message: string;
  pendingIds: string[];
}

const cpOf = (d: Deal) => (d.customProperties || {}) as Record<string, unknown>;

export function isPendingPanelDeal(d: Deal): boolean {
  const cp = cpOf(d);
  return cp.pendentePainel === true || cp.contatosEmpresasDivergentes === true;
}

export function listPendingPanelDeals(repo: CrmRepository, opts: { includeResolved?: boolean } = {}): Deal[] {
  return repo
    .listDeals()
    .filter((d) => isPendingPanelDeal(d) || (opts.includeResolved && cpOf(d).painelPendentesResolucao))
    .sort((a, b) => a.title.localeCompare(b.title));
}

function dealReasons(d: Deal): PendingDealReason[] {
  const cp = cpOf(d);
  const out: PendingDealReason[] = [];
  if (cp.pendentePainel === true) out.push('EMPRESAS_HUBSPOT_PENDENTES');
  if (cp.contatosEmpresasDivergentes === true) out.push('CONTATOS_EM_EMPRESAS_DIVERGENTES');
  return out;
}

export async function pendingDealView(repo: CrmRepository, store: HubspotPendingStore, d: Deal) {
  const cp = cpOf(d);
  const candidates: PendingDealCandidate[] = [];
  const seen = new Set<string>();
  const hsIds = Array.isArray(cp.hubspotCompanyIdsPendentes) ? (cp.hubspotCompanyIdsPendentes as unknown[]).map(String) : [];
  for (const hs of hsIds) {
    const holder = companyHoldingHubspotId(repo, hs);
    if (holder) {
      if (!seen.has(holder.id)) {
        seen.add(holder.id);
        candidates.push({ companyId: holder.id, companyName: holder.name, companyCnpj: holder.cnpj || null, source: 'EMPRESA_HUBSPOT_NO_STI', hubspotCompanyId: hs, candidateStillPending: false });
      }
      continue;
    }
    const p = await store.get(pendingIdFor(hs));
    const top = p?.suggestions?.[0];
    candidates.push({
      companyId: null,
      companyName: null,
      companyCnpj: null,
      source: 'FILA_PENDENTES',
      hubspotCompanyId: hs,
      pendingId: p?.id,
      pendingStatus: p?.status,
      pendingName: p?.name,
      pendingTopSuggestion: top ? { companyId: top.companyId, companyName: top.companyName, score: top.score, band: top.band } : null,
      candidateStillPending: !p || p.status === 'PENDENTE' || p.status === 'PULADO',
    });
  }
  const contactIds = [...new Set([d.contactId, ...((d as Deal & { contactIds?: string[] }).contactIds || [])].filter((x): x is string => Boolean(x)))];
  const byCompany = new Map<string, string[]>();
  const contacts = contactIds.map((id) => {
    const c = repo.getContactById(id);
    if (c?.companyId) byCompany.set(c.companyId, [...(byCompany.get(c.companyId) || []), id]);
    const comp = c?.companyId ? repo.getCompanyById(c.companyId) : undefined;
    return { contactId: id, name: c ? (c.firstName + ' ' + c.lastName).trim() : null, email: c?.email ?? null, companyId: c?.companyId ?? null, companyName: comp?.name ?? null };
  });
  for (const [cid, ids] of byCompany) {
    const comp = repo.getCompanyById(cid);
    if (!comp || seen.has(cid)) continue;
    seen.add(cid);
    candidates.push({ companyId: cid, companyName: comp.name, companyCnpj: comp.cnpj || null, source: 'EMPRESA_DO_CONTATO', contactIds: ids, candidateStillPending: false });
  }
  return {
    dealId: d.id,
    title: d.title,
    value: d.value,
    status: d.status,
    pipelineId: d.pipelineId,
    stageId: d.stageId,
    ownerId: d.ownerId,
    ownerName: d.ownerName ?? (cp.hubspotOwnerName as string | undefined) ?? null,
    hubspotDealId: (cp.hubspotDealId as string) || null,
    companyId: d.companyId,
    reasons: dealReasons(d),
    hubspotCompanyIdsPendentes: hsIds,
    contacts,
    candidates,
    hasCandidatesStillPending: candidates.some((c) => c.candidateStillPending),
    resolution: cp.painelPendentesResolucao ?? null,
  };
}

export interface AssignDealInput {
  dealId: string;
  companyId: unknown;
  confirm?: unknown;
  reason?: unknown;
  actor: PendingActor;
}

export async function assignCompanyToPendingDeal(repo: CrmRepository, store: HubspotPendingStore, input: AssignDealInput) {
  const deal = repo.getDealById(input.dealId);
  if (!deal) throw new HubspotPendingError(404, 'DEAL_NOT_FOUND', 'Negócio não encontrado.');
  const companyId = String(input.companyId ?? '').trim();
  if (!companyId) throw new HubspotPendingError(400, 'TARGET_REQUIRED', 'Informe a empresa (companyId).');
  const cp = cpOf(deal);
  const resolved = cp.painelPendentesResolucao as { companyId?: string } | undefined;
  if (!isPendingPanelDeal(deal)) {
    if (resolved && deal.companyId === companyId) return { alreadyApplied: true, candidateStillPending: false, warnings: [] as PendingDealWarning[], deal: await pendingDealView(repo, store, deal) };
    throw new HubspotPendingError(409, 'DEAL_NOT_PENDING', 'Este negócio não está aguardando decisão no painel.');
  }
  if (deal.companyId && deal.companyId !== companyId) {
    throw new HubspotPendingError(409, 'DEAL_ALREADY_HAS_COMPANY', 'Este negócio já tem empresa.', { companyId: deal.companyId });
  }
  const company = repo.getCompanyById(companyId);
  if (!company) throw new HubspotPendingError(404, 'TARGET_COMPANY_NOT_FOUND', 'Empresa não encontrada.');
  if (input.confirm !== true) {
    throw new HubspotPendingError(422, 'CONFIRMATION_REQUIRED', 'Escolher a empresa do negócio exige confirmação explícita (confirm: true).', { requiresConfirmation: true });
  }
  const reason = requireReason(input.reason);

  const view = await pendingDealView(repo, store, deal);
  const wasCandidate = view.candidates.some((c) => c.companyId === companyId || c.pendingTopSuggestion?.companyId === companyId);
  // Empresa escolhida pela sugestão de um pendente que continua na fila: avisa (não resolve o pendente).
  const stillPendingIds = view.candidates
    .filter((c) => c.candidateStillPending && c.pendingTopSuggestion?.companyId === companyId && c.companyId !== companyId)
    .map((c) => c.pendingId || pendingIdFor(String(c.hubspotCompanyId)));
  const warnings: PendingDealWarning[] = stillPendingIds.length
    ? [{ code: 'CANDIDATE_STILL_PENDING', message: 'A empresa do CRM de origem ligada a esta sugestão continua na fila de pendentes; decida-a no painel (o vínculo do negócio não a resolve).', pendingIds: stillPendingIds }]
    : [];
  const before = JSON.parse(JSON.stringify(deal)) as Record<string, unknown>;
  const now = new Date().toISOString();
  const nextCp: Record<string, unknown> = {
    ...cp,
    semEmpresa: false,
    pendentePainel: false,
    contatosEmpresasDivergentes: false,
    painelPendentesResolucao: {
      companyId,
      companyName: company.name,
      previousFlags: { pendentePainel: cp.pendentePainel === true, contatosEmpresasDivergentes: cp.contatosEmpresasDivergentes === true, semEmpresa: cp.semEmpresa === true },
      wasCandidate,
      by: input.actor,
      reason,
      at: now,
    },
  };
  // Só empresa e marcadores: valor/MRR/TCV, etapa, status e dono ficam como estão.
  const patch: Partial<Deal> = { companyId, customProperties: nextCp, tcv: deal.tcv ?? deal.value };
  if (deal.mrr !== undefined) patch.mrr = deal.mrr;
  const updated = repo.updateDeal(deal.id, patch);
  if (!updated) throw new HubspotPendingError(404, 'DEAL_NOT_FOUND', 'Negócio não encontrado.');
  repo.appendCrmRecordAudit({
    actorName: input.actor.name,
    actorEmail: input.actor.email,
    action: 'UPDATE',
    entityType: 'DEAL',
    entityId: deal.id,
    entityLabel: deal.title,
    changes: diffRecordFields(before, JSON.parse(JSON.stringify(updated))).filter((c) => c.field !== 'lastActivityAt'),
    details: 'Motivo: ' + reason + '. Painel de pendentes HubSpot (CCE-5): negócio sem empresa ligado a "' + company.name + '" (CNPJ ' + (company.cnpj || 'não cadastrado') + ').' + (wasCandidate ? '' : ' Empresa fora das sugestões.'),
    metadata: { source: HUBSPOT_PENDING_AUDIT_SOURCE, kind: 'DEAL_COMPANY_ASSIGN', dealId: deal.id, companyId, reasons: view.reasons, wasCandidate, candidateStillPending: stillPendingIds.length > 0, stillPendingIds, approvedBy: input.actor, reason },
    source: 'API',
  });
  return { alreadyApplied: false, candidateStillPending: stillPendingIds.length > 0, warnings, deal: await pendingDealView(repo, store, updated) };
}

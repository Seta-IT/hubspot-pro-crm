// ============================================================================
// Base principal x secundária: sugestão de empresa, merge confirmado e desfazer (15/12/2026).
// Decisões literais do Marcéllo (13:33 ET):
//  2) "Sim, no merge fica sempre a empresa ligada ao ERP."
//  3) "Sim, casar por nome e criar empresa passam a ser só sugestão, com confirmação."
//  4) "Quem cria o negócio confirma o merge."
//  5) "Sim, criar o desfazer do merge."
// Regras:
//  - Sugestão reaproveita o motor do painel de pendentes (CCE-5, CompanyMatchIndex). Nome e CNPJ
//    igual são os sinais; domínio (site/e-mail) é só apoio: sozinho nunca gera sugestão.
//  - Candidata com CNPJ diferente nunca é sugerida; a empresa da Seta nunca é candidata.
//  - Merge: fica sempre a empresa ligada ao ERP; CNPJs distintos bloqueados (422
//    CONFLICTING_CNPJ_MERGE_BLOCKED); a Seta (comp-gc-5125758) bloqueada; duas empresas ligadas a
//    clientes diferentes do ERP também (seria perder um vínculo).
//  - Merge reaponta contatos, negócios, timeline, chamados, tarefas, follow-ups, envios de
//    formulário, inscrições de cadência, propostas, contratos, faturas, vendas e OS; arquiva a
//    duplicada como alias (sem apagar) e guarda a foto para o desfazer.
// ============================================================================
import type {
  Company,
  Contact,
  CrmCompanyMergeMoved,
  CrmCompanyMergeSnapshot,
  CrmDatabaseState,
} from '../../db/types';
import type { CrmRepository } from '../../db/repository';
import {
  CompanyMatchIndex,
  bandFor,
  digitsOnly,
  type HubspotPendingBand,
  type HubspotPendingSignal,
} from '../data-health/hubspot-pending-matching';
import { getCompanyMergeBlock, haveConflictingCnpjs } from '../data-health/deduplication';
import {
  companyErpLinkId,
  getCompanyBase,
  isErpLinkedCompany,
  isMergeLockedCompany,
  type CompanyBase,
} from './company-base';

// ----------------------------------------------------------------------------
// Sugestões
// ----------------------------------------------------------------------------
export const UNIFICATION_SUGGESTION_LIMIT = 5;
export const BAND_LABEL_PT: Record<HubspotPendingBand, string> = { ALTA: 'Alta', MEDIA: 'Média', BAIXA: 'Baixa' };

export interface CompanyUnificationSuggestion {
  companyId: string;
  companyName: string;
  companyCnpj: string | null;
  companyCity: string | null;
  companyState: string | null;
  base: CompanyBase;
  erpLinked: boolean;
  score: number;
  band: HubspotPendingBand;
  signals: HubspotPendingSignal[];
  /** Nota de confiança em português (faixa, nota e sinais; domínio marcado como apoio). */
  note: string;
  /** Um dos lados sem CNPJ: unificar exige confirmação explícita (confirmMissingCnpj). */
  requiresMissingCnpjConfirmation: boolean;
}

export interface SuggestCompaniesInput {
  companies: Company[];
  contacts?: Contact[];
  name?: string | null;
  cnpj?: string | null;
  domain?: string | null;
  contactEmails?: string[];
  /** Só candidatas desta base (null/undefined = todas). */
  targetBase?: CompanyBase | null;
  excludeIds?: string[];
  limit?: number;
  /** Carteira: só empresas que o usuário enxerga. */
  canSee?: (companyId: string) => boolean;
}

const STRONG_SIGNALS = new Set(['CNPJ', 'NOME']);

/** Sinal sem contagem de contatos (o motor diz "N contato(s) com e-mail @x"; N pode vazar a carteira). */
export function publicSignal(x: HubspotPendingSignal): HubspotPendingSignal {
  if (x.type !== 'DOMINIO_EMAIL') return x;
  const doms = String(x.detail || '').match(/@[a-z0-9.-]+/gi) || [];
  return {
    ...x,
    points: 80,
    detail: (doms.length ? 'Contatos com e-mail ' + Array.from(new Set(doms)).join(', ') : 'Contatos com o mesmo domínio de e-mail') + ' apontam para esta empresa',
  };
}

export function suggestCompaniesForDeal(input: SuggestCompaniesInput): CompanyUnificationSuggestion[] {
  const exclude = new Set((input.excludeIds || []).filter(Boolean));
  const pool = (input.companies || []).filter(
    (c) =>
      c &&
      c.id &&
      !exclude.has(c.id) &&
      !isMergeLockedCompany(c) &&
      (!input.targetBase || getCompanyBase(c) === input.targetBase) &&
      (!input.canSee || input.canSee(c.id))
  );
  if (!pool.length) return [];
  const name = String(input.name || '').trim();
  const cnpj = String(input.cnpj || '').trim();
  if (!name && digitsOnly(cnpj).length !== 14) return [];
  const index = new CompanyMatchIndex(pool, input.contacts || []);
  const raw = index.suggest(
    { name, domain: input.domain || null, cnpj: cnpj || null, contactEmails: input.contactEmails || [] },
    50
  );
  const inputCnpj = digitsOnly(cnpj);
  const out: CompanyUnificationSuggestion[] = [];
  for (const s0 of raw) {
    // CISO 15/12: a nota e os sinais não contam contatos (podem estar fora da carteira de quem vê).
    const s = { ...s0, signals: s0.signals.map(publicSignal) };
    // Regra fiscal (redundante ao motor, de propósito): CNPJ diferente nunca é sugerido.
    const cCnpj = digitsOnly(s.companyCnpj);
    if (inputCnpj && cCnpj && inputCnpj !== cCnpj) continue;
    const strong = s.signals.filter((x) => STRONG_SIGNALS.has(x.type));
    if (!strong.length) continue; // domínio sozinho: só apoio, nunca sugestão
    const best = strong.reduce((m, x) => (x.points > m.points ? x : m), strong[0]);
    const otherTypes = new Set(s.signals.map((x) => x.type));
    otherTypes.delete(best.type);
    const score = Math.min(100, best.points + 4 * otherTypes.size);
    const band = bandFor(score);
    if (!band) continue;
    const company = index.getCompany(s.companyId);
    const details = s.signals
      .map((x) => (x.type === 'DOMINIO_SITE' || x.type === 'DOMINIO_EMAIL' ? x.detail + ' (apoio)' : x.detail))
      .join('; ');
    out.push({
      companyId: s.companyId,
      companyName: s.companyName,
      companyCnpj: s.companyCnpj,
      companyCity: s.companyCity,
      companyState: s.companyState,
      base: getCompanyBase(company),
      erpLinked: isErpLinkedCompany(company),
      score,
      band,
      signals: s.signals,
      note: 'Confiança ' + BAND_LABEL_PT[band] + ' (' + score + '/100): ' + details,
      requiresMissingCnpjConfirmation: !inputCnpj || !cCnpj,
    });
  }
  out.sort((a, b) => b.score - a.score || a.companyName.localeCompare(b.companyName, 'pt-BR'));
  return out.slice(0, Math.max(1, input.limit || UNIFICATION_SUGGESTION_LIMIT));
}

/** Base oposta: para uma secundária, procura a principal correspondente, e vice-versa. */
export function counterpartBase(company: Company): CompanyBase {
  return getCompanyBase(company) === 'PRINCIPAL' ? 'SECUNDARIA' : 'PRINCIPAL';
}

/** Sugestões para unificar uma empresa já escolhida (candidatas da outra base). */
export function suggestCounterparts(
  company: Company,
  companies: Company[],
  contacts: Contact[],
  opts: { canSee?: (id: string) => boolean; limit?: number } = {}
): CompanyUnificationSuggestion[] {
  if (isMergeLockedCompany(company)) return [];
  const emails = contacts
    .filter((c) => c.companyId === company.id && c.email)
    .map((c) => String(c.email));
  return suggestCompaniesForDeal({
    companies,
    contacts,
    name: company.name,
    cnpj: company.cnpj || null,
    domain: company.domain || null,
    contactEmails: emails,
    targetBase: counterpartBase(company),
    excludeIds: [company.id],
    canSee: opts.canSee,
    limit: opts.limit,
  });
}

/** Nota da sugestão entre duas empresas, recalculada no servidor (para a auditoria do merge). */
export function scoreCompanyPair(a: Company, b: Company, contacts: Contact[]): { score: number; band: string | null; note: string } {
  const hit = suggestCompaniesForDeal({
    companies: [b],
    contacts,
    name: a.name,
    cnpj: a.cnpj || null,
    domain: a.domain || null,
    contactEmails: contacts.filter((c) => c.companyId === a.id && c.email).map((c) => String(c.email)),
    limit: 1,
  })[0];
  if (!hit) return { score: 0, band: null, note: 'Sem sugestão automática: unificação escolhida pelo usuário.' };
  return { score: hit.score, band: hit.band, note: hit.note };
}

/**
 * CISO 15/12 (médio 1): o MERGE da criação de negócio só vale para um par que o servidor sugeriu
 * (recalculado aqui, com a carteira de quem pede). Fora disso exige a alçada de mesclar.
 */
export function isSuggestedCompanyPair(
  a: Company,
  b: Company,
  companies: Company[],
  contacts: Contact[],
  opts: { canSee?: (id: string) => boolean } = {}
): boolean {
  const inList = (from: Company, to: Company) => suggestCounterparts(from, companies, contacts, { canSee: opts.canSee }).some((s) => s.companyId === to.id);
  return inList(a, b) || inList(b, a);
}

// ----------------------------------------------------------------------------
// Escolha de quem cria o negócio (ERP: resolve-company; CRM: POST /api/deals companyResolution)
//  - MERGE  "Unificar": junta companyId com withCompanyId (ou a empresa atual); fica a do ERP;
//  - USE    "Usar sem unificar": liga o negócio à empresa escolhida, sem merge;
//  - CREATE "Nenhuma (criar uma nova)": no ERP cria a empresa da proposta; no CRM mantém a atual;
//  - NONE   fecha a sugestão sem mudar nada.
// ----------------------------------------------------------------------------
export type CompanyResolutionAction = 'MERGE' | 'USE' | 'CREATE' | 'NONE';
export const COMPANY_RESOLUTION_ACTIONS: CompanyResolutionAction[] = ['MERGE', 'USE', 'CREATE', 'NONE'];

export interface CompanyResolution {
  action: CompanyResolutionAction;
  companyId: string | null;
  withCompanyId: string | null;
  confirmMissingCnpj: boolean;
}

const RESOLUTION_ID = /^[A-Za-z0-9._:-]{1,120}$/;

export function parseCompanyResolution(
  raw: unknown
): { ok: true; value: CompanyResolution | null } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === '') return { ok: true, value: null };
  if (typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'companyResolution inválido.' };
  const r = raw as Record<string, unknown>;
  const action = String(r.action || '').trim().toUpperCase() as CompanyResolutionAction;
  if (!COMPANY_RESOLUTION_ACTIONS.includes(action)) {
    return { ok: false, error: 'Ação inválida: use MERGE (unificar), USE (usar sem unificar), CREATE (criar nova) ou NONE.' };
  }
  const id = (v: unknown): string | null | false => {
    if (v === undefined || v === null || v === '') return null;
    const s = String(v).trim();
    return RESOLUTION_ID.test(s) ? s : false;
  };
  const companyId = id(r.companyId);
  const withCompanyId = id(r.withCompanyId);
  if (companyId === false || withCompanyId === false) return { ok: false, error: 'Identificador de empresa inválido.' };
  if ((action === 'MERGE' || action === 'USE') && !companyId) {
    return { ok: false, error: 'Informe a empresa (companyId) para usar ou unificar.' };
  }
  return { ok: true, value: { action, companyId, withCompanyId, confirmMissingCnpj: r.confirmMissingCnpj === true } };
}

// ----------------------------------------------------------------------------
// Merge: orientação (fica a ligada ao ERP) e bloqueios
// ----------------------------------------------------------------------------
export type CompanyMergeBlockCode =
  | 'SAME_COMPANY_MERGE_BLOCKED'
  | 'OWN_COMPANY_MERGE_BLOCKED'
  | 'CONFLICTING_CNPJ_MERGE_BLOCKED'
  | 'BOTH_ERP_LINKED_MERGE_BLOCKED'
  | 'MISSING_CNPJ_MERGE_BLOCKED';

export interface CompanyMergeBlockInfo {
  status: number;
  code: CompanyMergeBlockCode;
  error: string;
  requiresConfirmation?: boolean;
}

export class CompanyMergeBlockedError extends Error {
  readonly block: CompanyMergeBlockInfo;
  constructor(block: CompanyMergeBlockInfo) {
    super(block.error);
    this.name = 'CompanyMergeBlockedError';
    this.block = block;
  }
}

/**
 * Decide quem fica (sempre a ligada ao ERP) e aplica as travas que valem sempre.
 * Sem CNPJ em algum lado é checado à parte (exige confirmação explícita).
 */
export function orientCompanyMerge(
  a: Company,
  b: Company
): { ok: true; keep: Company; merge: Company; swapped: boolean } | { ok: false; block: CompanyMergeBlockInfo } {
  if (a.id === b.id) {
    return { ok: false, block: { status: 400, code: 'SAME_COMPANY_MERGE_BLOCKED', error: 'As duas empresas são a mesma.' } };
  }
  if (isMergeLockedCompany(a) || isMergeLockedCompany(b)) {
    return {
      ok: false,
      block: {
        status: 422,
        code: 'OWN_COMPANY_MERGE_BLOCKED',
        error: 'A empresa da própria Seta (CNPJ 09.449.088/0001-06) não pode ser mesclada com outra empresa.',
      },
    };
  }
  if (haveConflictingCnpjs(a.cnpj, b.cnpj)) {
    return {
      ok: false,
      block: {
        status: 422,
        code: 'CONFLICTING_CNPJ_MERGE_BLOCKED',
        error: 'Bloqueio Fiscal: as empresas "' + a.name + '" (CNPJ ' + a.cnpj + ') e "' + b.name + '" (CNPJ ' + b.cnpj + ') possuem CNPJs diferentes e não podem ser unificadas, mesmo que sejam matriz/filial ou do mesmo grupo.',
      },
    };
  }
  const la = companyErpLinkId(a);
  const lb = companyErpLinkId(b);
  if (la && lb && la !== lb) {
    return {
      ok: false,
      block: {
        status: 422,
        code: 'BOTH_ERP_LINKED_MERGE_BLOCKED',
        error: 'As duas empresas estão ligadas a clientes diferentes do ERP; unificar perderia um vínculo. Resolva no ERP primeiro.',
      },
    };
  }
  if (!la && lb) return { ok: true, keep: b, merge: a, swapped: true };
  return { ok: true, keep: a, merge: b, swapped: false };
}

/** Travas completas (inclui "sem CNPJ em algum lado => só com confirmMissingCnpj"). */
export function checkCompanyMerge(
  a: Company,
  b: Company,
  opts: { confirmMissingCnpj?: boolean } = {}
): { ok: true; keep: Company; merge: Company; swapped: boolean } | { ok: false; block: CompanyMergeBlockInfo } {
  const oriented = orientCompanyMerge(a, b);
  if (!oriented.ok) return oriented;
  const missing = getCompanyMergeBlock(a.cnpj, b.cnpj);
  if (missing && missing.code === 'MISSING_CNPJ_MERGE_BLOCKED' && !opts.confirmMissingCnpj) {
    return {
      ok: false,
      block: {
        status: 422,
        code: 'MISSING_CNPJ_MERGE_BLOCKED',
        error: 'Falta CNPJ em uma das empresas: confirme explicitamente para unificar (confirmMissingCnpj: true).',
        requiresConfirmation: true,
      },
    };
  }
  return oriented;
}

// ----------------------------------------------------------------------------
// Reapontar referências (uma implementação só: merge e desfazer)
// ----------------------------------------------------------------------------
export function emptyMergeMoved(): CrmCompanyMergeMoved {
  return {
    contacts: [],
    deals: [],
    timelineEvents: [],
    tickets: [],
    tasks: [],
    followups: [],
    formSubmissions: [],
    sequenceEnrollments: [],
    proposals: [],
    contracts: [],
    invoices: [],
    salesOrders: [],
    serviceOrders: [],
    assocContacts: [],
    assocDeals: [],
  };
}

type Ref = { id?: string; companyId?: string | null };

/** Coleções com companyId que o merge reaponta (o que existe no código hoje). */
export function companyRefCollections(state: CrmDatabaseState): Array<[keyof CrmCompanyMergeMoved, Ref[]]> {
  const erp = state.erp;
  const arr = (v: unknown): Ref[] => (Array.isArray(v) ? (v as Ref[]) : []);
  return [
    ['contacts', arr(state.contacts)],
    ['deals', arr(state.deals)],
    ['timelineEvents', arr(state.timelineEvents)],
    ['tickets', arr(state.serviceTickets)],
    ['tasks', arr(state.tasks)],
    ['followups', arr(state.proposalFollowupEnrollments)],
    ['formSubmissions', arr(state.formSubmissions)],
    ['sequenceEnrollments', arr(state.sequenceEnrollments)],
    ['proposals', arr(erp?.proposals)],
    ['contracts', arr(erp?.rentalContracts)],
    ['invoices', arr(erp?.invoices)],
    ['salesOrders', arr(erp?.salesOrders)],
    ['serviceOrders', arr(erp?.serviceOrders)],
  ];
}

type AssocHolder = { id: string; companyId?: string | null; customProperties?: Record<string, unknown> | null };

function swapAssocList(holder: AssocHolder, fromId: string, toId: string): string[] | null {
  const cp = holder.customProperties;
  const raw = cp ? cp.associatedCompanyIds : undefined;
  if (!Array.isArray(raw)) return null;
  const list = raw.map((x) => String(x));
  if (!list.includes(fromId)) return null;
  const next = Array.from(new Set(list.map((x) => (x === fromId ? toId : x)))).filter((x) => x !== holder.companyId);
  holder.customProperties = { ...(cp || {}), associatedCompanyIds: next };
  return list;
}

/** Reaponta todas as referências fromId -> toId; devolve os ids movidos e as listas antigas. */
export function repointCompanyReferences(
  state: CrmDatabaseState,
  fromId: string,
  toId: string
): { moved: CrmCompanyMergeMoved; assocBefore: CrmCompanyMergeSnapshot['assocBefore'] } {
  const moved = emptyMergeMoved();
  for (const [key, list] of companyRefCollections(state)) {
    for (const row of list) {
      if (row && row.companyId === fromId) {
        row.companyId = toId;
        if (row.id) (moved[key] as string[]).push(String(row.id));
      }
    }
  }
  const assocBefore: CrmCompanyMergeSnapshot['assocBefore'] = { contacts: {}, deals: {} };
  for (const c of (state.contacts || []) as AssocHolder[]) {
    const before = swapAssocList(c, fromId, toId);
    if (before) {
      assocBefore.contacts[c.id] = before;
      moved.assocContacts.push(c.id);
    }
  }
  for (const d of (state.deals || []) as AssocHolder[]) {
    const before = swapAssocList(d, fromId, toId);
    if (before) {
      assocBefore.deals[d.id] = before;
      moved.assocDeals.push(d.id);
    }
  }
  return { moved, assocBefore };
}

export function countMoved(m: CrmCompanyMergeMoved): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(m)) out[k] = Array.isArray(v) ? v.length : 0;
  return out;
}

/** Campos (topo) que mudaram na empresa que ficou: antes/depois para a auditoria. */
export function companyFieldChanges(before: Company, after: Company): Array<{ field: string; before: unknown; after: unknown }> {
  const skip = new Set(['updatedAt', 'completenessScore']);
  const keys = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
  const out: Array<{ field: string; before: unknown; after: unknown }> = [];
  for (const k of keys) {
    if (skip.has(k)) continue;
    const b = (before as unknown as Record<string, unknown>)[k];
    const a = (after as unknown as Record<string, unknown>)[k];
    if (JSON.stringify(b) !== JSON.stringify(a)) out.push({ field: k, before: b ?? null, after: a ?? null });
  }
  return out;
}

// ----------------------------------------------------------------------------
// Desfazer
// ----------------------------------------------------------------------------
export type UndoCompanyMergeResult =
  | {
      ok: true;
      snapshot: CrmCompanyMergeSnapshot;
      restored: Company;
      kept: Company;
      movedBack: Record<string, number>;
      fieldsRestored: string[];
    }
  | { ok: false; status: number; code: string; error: string };

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * Desfaz um merge pela foto: devolve a empresa arquivada, move de volta só os registros que o
 * merge moveu e que ainda apontam para a que ficou, restaura as listas de associação e os campos
 * da que ficou que o merge mudou (só se ninguém editou depois). Auditoria fica com o chamador.
 */
/**
 * Lista de associação depois do desfazer: só desfaz a troca do merge (mergedId -> keptId).
 * Devolve null quando não há o que mudar.
 */
export function restoreAssociatedCompanyIds(
  currentRaw: unknown,
  before: string[],
  mergedId: string,
  keptId: string,
  _holderCompanyId?: string | null
): string[] | null {
  const current = Array.isArray(currentRaw) ? currentRaw.map((x) => String(x)) : [];
  const next = current.slice();
  if (!before.includes(keptId)) {
    const i = next.indexOf(keptId);
    if (i >= 0) next.splice(i, 1);
  }
  if (before.includes(mergedId) && !next.includes(mergedId)) {
    next.splice(Math.min(before.indexOf(mergedId), next.length), 0, mergedId);
  }
  return JSON.stringify(next) === JSON.stringify(current) ? null : next;
}

export function undoCompanyMerge(repo: CrmRepository, mergeId: string, actorName: string): UndoCompanyMergeResult {
  const snap = repo.getCompanyMergeSnapshot(mergeId);
  if (!snap) return { ok: false, status: 404, code: 'MERGE_NOT_FOUND', error: 'Unificação não encontrada.' };
  if (snap.status !== 'ACTIVE') {
    return { ok: false, status: 409, code: 'MERGE_ALREADY_UNDONE', error: 'Esta unificação já foi desfeita.' };
  }
  const kept = repo.getCompanyByExactId(snap.keptId);
  if (!kept) {
    return {
      ok: false,
      status: 409,
      code: 'KEPT_COMPANY_MISSING',
      error: 'A empresa que ficou no merge não existe mais (foi excluída ou unificada em outra). Desfaça antes a operação mais recente.',
    };
  }
  if (repo.getCompanyByExactId(snap.mergedId)) {
    return { ok: false, status: 409, code: 'MERGED_COMPANY_EXISTS', error: 'A empresa arquivada já voltou para a base.' };
  }
  const state = repo.getState();
  const restored = repo.restoreArchivedCompany(snap.mergedBefore);
  const movedBack: Record<string, number> = {};
  for (const [key, list] of companyRefCollections(state)) {
    const ids = new Set((snap.moved[key] as string[]) || []);
    let n = 0;
    if (ids.size) {
      for (const row of list) {
        if (row && row.id && ids.has(String(row.id)) && row.companyId === snap.keptId) {
          row.companyId = snap.mergedId;
          n++;
        }
      }
    }
    movedBack[key] = n;
  }
  // CISO 15/12: devolve só o que o merge mudou na lista (volta a arquivada, tira a que ficou se o
  // merge a colocou), preservando o que alguém associou ou removeu depois.
  const restoreAssoc = (rows: AssocHolder[], before: Record<string, string[]>, label: 'assocContacts' | 'assocDeals') => {
    let n = 0;
    for (const row of rows) {
      const prev = before[row.id];
      if (!prev) continue;
      const next = restoreAssociatedCompanyIds(row.customProperties?.associatedCompanyIds, prev, snap.mergedId, snap.keptId, row.companyId);
      if (!next) continue;
      row.customProperties = { ...(row.customProperties || {}), associatedCompanyIds: next };
      n++;
    }
    movedBack[label] = n;
  };
  restoreAssoc((state.contacts || []) as AssocHolder[], snap.assocBefore?.contacts || {}, 'assocContacts');
  restoreAssoc((state.deals || []) as AssocHolder[], snap.assocBefore?.deals || {}, 'assocDeals');

  // Campos da que ficou: volta ao valor de antes só onde o valor atual ainda é o do merge.
  const patch: Record<string, unknown> = {};
  const fieldsRestored: string[] = [];
  const cur = kept as unknown as Record<string, unknown>;
  const before = snap.keptBefore as unknown as Record<string, unknown>;
  const after = snap.keptAfter as unknown as Record<string, unknown>;
  for (const ch of companyFieldChanges(snap.keptBefore, snap.keptAfter)) {
    if (ch.field === 'id' || ch.field === 'customProperties') continue;
    if (sameJson(cur[ch.field], after[ch.field])) {
      patch[ch.field] = before[ch.field] ?? null;
      fieldsRestored.push(ch.field);
    }
  }
  const cpBefore = (before.customProperties || {}) as Record<string, unknown>;
  const cpAfter = (after.customProperties || {}) as Record<string, unknown>;
  const cpCur = { ...((cur.customProperties || {}) as Record<string, unknown>) };
  let cpChanged = false;
  for (const k of new Set([...Object.keys(cpBefore), ...Object.keys(cpAfter)])) {
    if (sameJson(cpBefore[k], cpAfter[k])) continue;
    if (!sameJson(cpCur[k], cpAfter[k])) continue;
    if (cpBefore[k] === undefined) delete cpCur[k];
    else cpCur[k] = cpBefore[k];
    cpChanged = true;
    fieldsRestored.push('customProperties.' + k);
  }
  let keptNow = kept;
  if (Object.keys(patch).length || cpChanged) {
    // updateCompany mescla customProperties: grava a lista final direto para remover chaves do merge.
    keptNow = repo.updateCompany(kept.id, patch) || kept;
    if (cpChanged) keptNow.customProperties = cpCur;
  }
  const done = repo.markCompanyMergeUndone(snap.id, actorName) || snap;
  return { ok: true, snapshot: done, restored, kept: keptNow, movedBack, fieldsRestored };
}

// Mescla manual de/para do modal do orçamento (16/12/2026).
export { orientManualCompanyMerge } from './company-merge-selection';

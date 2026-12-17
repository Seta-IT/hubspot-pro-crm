// CCE-5 (15/12/2026) — Tela do painel "Pendentes de importação" (empresas do CRM de origem
// sem CNPJ, CNPJ repetido, conflito ou CNPJ inválido). Regras puras e testáveis da tela.
// Contrato da API: docs/cce5-painel-pendentes-api.md. A fila NÃO entra no bootstrap: tudo aqui é
// carregado sob demanda quando a tela abre.

export const HP_BASE = '/api/data-health/hubspot-pending';
export const HP_DEALS_BASE = '/api/data-health/hubspot-pending-deals';

export type HpKind = 'SEM_CNPJ' | 'CNPJ_REPETIDO' | 'CONFLITO' | 'CNPJ_INVALIDO';
export type HpStatus = 'PENDENTE' | 'PULADO' | 'REJEITADO' | 'MESCLADO' | 'CRIADO';
export type HpBand = 'ALTA' | 'MEDIA' | 'BAIXA';
export type HpSort = 'score' | 'name' | 'recent';
export type HpSignalType = 'CNPJ' | 'DOMINIO_SITE' | 'DOMINIO_EMAIL' | 'NOME';

export const HP_KINDS: HpKind[] = ['SEM_CNPJ', 'CNPJ_REPETIDO', 'CONFLITO', 'CNPJ_INVALIDO'];
export const HP_STATUSES: HpStatus[] = ['PENDENTE', 'PULADO', 'REJEITADO', 'MESCLADO', 'CRIADO'];
export const HP_BANDS: HpBand[] = ['ALTA', 'MEDIA', 'BAIXA'];
/** Blocos de 500 (Marcéllo 15/12/2026): 500 é o padrão e o teto do servidor. */
export const HP_PAGE_SIZES = [25, 50, 100, 500];
export const HP_MAX_LIMIT = 500;
export const HP_MAX_Q = 120;

export const HP_KIND_LABEL: Record<HpKind, string> = {
  SEM_CNPJ: 'Sem CNPJ',
  CNPJ_REPETIDO: 'CNPJ repetido',
  CONFLITO: 'Conflito',
  CNPJ_INVALIDO: 'CNPJ inválido',
};
export const HP_STATUS_LABEL: Record<HpStatus, string> = {
  PENDENTE: 'Pendente',
  PULADO: 'Pulado',
  REJEITADO: 'Rejeitado',
  MESCLADO: 'Mesclado',
  CRIADO: 'Empresa criada',
};
export const HP_BAND_LABEL: Record<HpBand, string> = { ALTA: 'Alta (≥ 85)', MEDIA: 'Média (65–84)', BAIXA: 'Baixa (45–64)' };
export const HP_SIGNAL_LABEL: Record<HpSignalType, string> = {
  CNPJ: 'Mesmo CNPJ',
  DOMINIO_SITE: 'Mesmo domínio do site',
  DOMINIO_EMAIL: 'Domínio do e-mail dos contatos',
  NOME: 'Nome parecido',
};
export const HP_SORT_LABEL: Record<HpSort, string> = { score: 'Maior nota', name: 'Nome (A-Z)', recent: 'Mais recentes' };

export interface HpTopSuggestion { companyId: string; companyName: string; score: number; band: HpBand }
export interface HpResolution {
  action?: 'MERGE' | 'CREATE' | 'REJECT' | 'SKIP' | string;
  targetCompanyId?: string | null;
  by?: { name?: string | null; email?: string | null } | null;
  reason?: string | null;
  at?: string | null;
}

const RES_ACTION_LABEL: Record<string, string> = { MERGE: 'Merge aprovado', CREATE: 'Empresa criada', REJECT: 'Rejeitado', SKIP: 'Pulado' };

/** Linha "última decisão" (sem e-mail do autor na tela). */
export function resolutionLine(r: HpResolution | null | undefined): string {
  if (!r) return '';
  const parts = [RES_ACTION_LABEL[String(r.action || '')] || String(r.action || 'Decisão')];
  if (r.by?.name) parts.push('por ' + r.by.name);
  if (r.at) {
    const d = new Date(r.at);
    if (!Number.isNaN(d.getTime())) parts.push('em ' + d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }));
  }
  let s = parts.join(' ');
  if (r.targetCompanyId) s += ' · empresa ' + r.targetCompanyId;
  if (r.reason) s += ' · motivo: ' + r.reason;
  return s;
}

export interface HpListItem {
  id: string;
  hubspotId: string;
  kind: HpKind;
  kindReason?: string;
  status: HpStatus;
  name: string;
  domain?: string | null;
  phone?: string | null;
  cnpj?: string | null;
  city?: string | null;
  state?: string | null;
  hubspotOwnerName?: string | null;
  contactsCount?: number;
  dealsCount?: number;
  historySummary?: string | null;
  bestScore?: number | null;
  bestBand?: HpBand | null;
  topSuggestion?: HpTopSuggestion | null;
  suggestionsCount?: number;
  resolution?: HpResolution | null;
  rowVersion?: number;
  updatedAt?: string;
}

export interface HpCounts {
  total: number;
  byKind: Partial<Record<HpKind, number>>;
  byStatus: Partial<Record<HpStatus, number>>;
  withSuggestion: number;
}

export interface HpViewer { canDecide: boolean }
export interface HpListResponse { data: HpListItem[]; total: number; limit: number; offset: number; hasMore: boolean; counts?: HpCounts; viewer?: HpViewer }

export interface HpSignal { type: HpSignalType | string; points: number; detail?: string }
export interface HpSuggestion {
  companyId: string;
  companyName: string;
  companyCnpj?: string | null;
  companyDomain?: string | null;
  companyCity?: string | null;
  companyState?: string | null;
  score: number;
  band: HpBand;
  signals?: HpSignal[];
  requiresMissingCnpjConfirmation?: boolean;
  fillPreview?: Record<string, unknown> | Array<unknown> | null;
}
export interface HpContact { hubspotId: string; email?: string | null; name?: string | null; phone?: string | null }
export interface HpStiContact {
  hubspotId: string; hubspotEmail?: string | null; hubspotName?: string | null; contactId?: string | null;
  ownerName?: string | null; companyId?: string | null; companyName?: string | null; inStiHub?: boolean;
}
export interface HpHistoryDeal {
  hubspotDealId: string; name?: string | null; amount?: number | null; currency?: string | null; pipeline?: string | null;
  stage?: string | null; closeDate?: string | null; createdAt?: string | null; ownerName?: string | null;
}
export interface HpDetail extends HpListItem {
  address?: { street?: string | null; city?: string | null; state?: string | null; zip?: string | null; country?: string | null } | null;
  hubspotOwnerId?: string | null;
  properties?: Record<string, unknown>;
  contacts?: HpContact[];
  contactHubspotIds?: string[];
  dealHubspotIds?: string[];
  history?: {
    hubspotCreatedAt?: string | null; hubspotUpdatedAt?: string | null; contactsCount?: number; dealsCount?: number;
    dealsAmountTotal?: number | null; deals?: HpHistoryDeal[]; engagements?: unknown; summary?: string | null;
  } | null;
  related?: { hubspotIds?: string[]; stiCompanies?: Array<{ id: string; name: string; cnpj?: string | null }> } | null;
  suggestions?: HpSuggestion[];
  stiContacts?: HpStiContact[];
  suggestionsComputedAt?: string | null;
}

export interface HpDealCandidate {
  source: 'EMPRESA_HUBSPOT_NO_STI' | 'FILA_PENDENTES' | 'EMPRESA_DO_CONTATO' | string;
  companyId: string | null;
  companyName?: string | null;
  companyCnpj?: string | null;
  hubspotCompanyId?: string;
  pendingId?: string;
  pendingStatus?: HpStatus;
  pendingName?: string;
  pendingTopSuggestion?: HpTopSuggestion | null;
  /** true: empresa de origem ainda na fila; usar a sugestão no negócio não resolve o pendente. */
  candidateStillPending?: boolean;
  contactIds?: string[];
}
export interface HpDealView {
  dealId: string; title: string; value?: number; status?: string; pipelineId?: string; stageId?: string;
  ownerId?: string | null; ownerName?: string | null; hubspotDealId?: string | null; companyId: string | null;
  reasons?: string[]; hubspotCompanyIdsPendentes?: string[];
  contacts?: Array<{ contactId: string; name?: string | null; email?: string | null; companyId?: string | null; companyName?: string | null }>;
  candidates?: HpDealCandidate[];
  resolution?: HpResolution | null;
}

export const HP_DEAL_REASON_LABEL: Record<string, string> = {
  EMPRESAS_HUBSPOT_PENDENTES: 'Empresas do CRM de origem ainda pendentes',
  CONTATOS_EM_EMPRESAS_DIVERGENTES: 'Contatos em empresas diferentes',
};
export const HP_CANDIDATE_SOURCE_LABEL: Record<string, string> = {
  EMPRESA_HUBSPOT_NO_STI: 'Empresa do CRM de origem já no STI HUB CRM',
  FILA_PENDENTES: 'Empresa ainda na fila de pendentes',
  EMPRESA_DO_CONTATO: 'Empresa de um contato do negócio',
};

// ---------------------------------------------------------------------------
// CNPJ (validação no cliente, dígitos verificadores módulo 11)
// ---------------------------------------------------------------------------

export function cnpjDigits(v: unknown): string {
  return String(v ?? '').replace(/\D+/g, '');
}

export function isValidCnpjClient(v: unknown): boolean {
  const d = cnpjDigits(v);
  if (d.length !== 14 || /^(\d)\1{13}$/.test(d)) return false;
  const calc = (len: number): number => {
    const w = len === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    let s = 0;
    for (let i = 0; i < len; i++) s += Number(d[i]) * w[i];
    const r = s % 11;
    return r < 2 ? 0 : 11 - r;
  };
  return calc(12) === Number(d[12]) && calc(13) === Number(d[13]);
}

export function formatCnpj(v: unknown): string {
  const d = cnpjDigits(v);
  if (d.length !== 14) return String(v ?? '');
  return d.slice(0, 2) + '.' + d.slice(2, 5) + '.' + d.slice(5, 8) + '/' + d.slice(8, 12) + '-' + d.slice(12);
}

/** CNPJ da própria Seta: o backend recusa (OWN_COMPANY_MERGE_BLOCKED); a tela avisa antes. */
export const OWN_COMPANY_CNPJ_DIGITS = '09449088000106';

export type CnpjCheck = { ok: true; digits: string } | { ok: false; message: string };

export function checkCnpjForCreate(v: unknown): CnpjCheck {
  const d = cnpjDigits(v);
  if (!d) return { ok: false, message: 'Informe o CNPJ.' };
  if (d.length !== 14) return { ok: false, message: 'O CNPJ precisa ter 14 dígitos.' };
  if (!isValidCnpjClient(d)) return { ok: false, message: 'CNPJ inválido: os dígitos verificadores não conferem.' };
  if (d === OWN_COMPANY_CNPJ_DIGITS) return { ok: false, message: 'Este é o CNPJ da própria Seta. Não é possível criar nem mesclar com ele.' };
  return { ok: true, digits: d };
}

// ---------------------------------------------------------------------------
// Lista: filtros, URL e paginação
// ---------------------------------------------------------------------------

export interface HpListFilter {
  kind: HpKind | 'ALL';
  status: HpStatus | 'ALL';
  band: HpBand | 'ALL';
  hasSuggestion: 'ALL' | 'true' | 'false';
  q: string;
  sort: HpSort;
  page: number;
  pageSize: number;
}

export const HP_DEFAULT_FILTER: HpListFilter = {
  kind: 'ALL', status: 'PENDENTE', band: 'ALL', hasSuggestion: 'ALL', q: '', sort: 'score', page: 1, pageSize: 500,
};

export function clampPageSize(n: unknown): number {
  const v = Math.floor(Number(n));
  if (!Number.isFinite(v) || v < 1) return HP_DEFAULT_FILTER.pageSize;
  return Math.min(v, HP_MAX_LIMIT);
}

export function buildPendingListUrl(f: HpListFilter): string {
  const qs = new URLSearchParams();
  if (f.kind !== 'ALL') qs.set('kind', f.kind);
  // Padrão do servidor é PENDENTE; mandamos sempre para não depender do padrão.
  qs.set('status', f.status);
  if (f.band !== 'ALL') qs.set('band', f.band);
  if (f.hasSuggestion !== 'ALL') qs.set('hasSuggestion', f.hasSuggestion);
  const q = String(f.q || '').trim().slice(0, HP_MAX_Q);
  if (q) qs.set('q', q);
  qs.set('sort', f.sort);
  const size = clampPageSize(f.pageSize);
  qs.set('limit', String(size));
  qs.set('offset', String((Math.max(1, Math.floor(f.page) || 1) - 1) * size));
  return HP_BASE + '?' + qs.toString();
}

/** Muda um filtro e volta para a página 1 (menos quando a mudança é só a página). */
export function patchFilter(f: HpListFilter, patch: Partial<HpListFilter>): HpListFilter {
  const next = { ...f, ...patch };
  if (!('page' in patch)) next.page = 1;
  next.pageSize = clampPageSize(next.pageSize);
  return next;
}

export interface HpPageInfo { from: number; to: number; total: number; page: number; pages: number; hasPrev: boolean; hasNext: boolean }

export function pageInfo(total: number, offset: number, limit: number, rows: number): HpPageInfo {
  const size = Math.max(1, limit || 1);
  const t = Math.max(0, total || 0);
  const pages = Math.max(1, Math.ceil(t / size));
  const page = Math.floor(Math.max(0, offset) / size) + 1;
  return {
    from: rows > 0 ? offset + 1 : 0,
    to: rows > 0 ? offset + rows : 0,
    total: t,
    page,
    pages,
    hasPrev: offset > 0,
    hasNext: offset + rows < t,
  };
}

/** Busca no CRM de origem: CNPJ só conta com 4+ dígitos (regra do servidor). */
export function searchHint(q: string): string | null {
  const s = String(q || '').trim();
  if (!s) return null;
  if (s.length > HP_MAX_Q) return 'A busca usa só os primeiros 120 caracteres.';
  if (/^[\d.\/-]+$/.test(s) && cnpjDigits(s).length > 0 && cnpjDigits(s).length < 4) return 'Para buscar por CNPJ, digite pelo menos 4 dígitos.';
  return null;
}

// ---------------------------------------------------------------------------
// Payloads das ações (campos exatamente como o contrato)
// ---------------------------------------------------------------------------

export const REASON_MIN = 3;
export const REASON_MAX = 1000;

export function checkReason(reason: unknown, required = true): string | null {
  const r = String(reason ?? '').trim();
  if (!r) return required ? 'Informe o motivo.' : null;
  if (r.length < REASON_MIN) return 'O motivo precisa ter pelo menos 3 caracteres.';
  if (r.length > REASON_MAX) return 'O motivo pode ter no máximo 1.000 caracteres.';
  return null;
}

export function needsMissingCnpjConfirmation(pending: Pick<HpListItem, 'cnpj'>, suggestion?: Pick<HpSuggestion, 'requiresMissingCnpjConfirmation' | 'companyCnpj'> | null): boolean {
  if (suggestion && typeof suggestion.requiresMissingCnpjConfirmation === 'boolean') return suggestion.requiresMissingCnpjConfirmation;
  // Sem o campo, aplica a regra do contrato: pendente ou empresa sem CNPJ.
  return !cnpjDigits(pending.cnpj) || !cnpjDigits(suggestion?.companyCnpj);
}

export interface MergeForm {
  targetCompanyId: string;
  confirm: boolean;
  confirmMissingCnpj: boolean;
  reason: string;
  rowVersion?: number | null;
  requiresMissingCnpj: boolean;
}

export interface MergePayload {
  targetCompanyId: string;
  confirm: true;
  confirmMissingCnpj?: true;
  reason: string;
  expectedRowVersion?: number;
}

export type Built<T> = { ok: true; body: T } | { ok: false; message: string };

export function buildMergePayload(f: MergeForm): Built<MergePayload> {
  const target = String(f.targetCompanyId || '').trim();
  if (!target) return { ok: false, message: 'Escolha a empresa de destino.' };
  if (f.confirm !== true) return { ok: false, message: 'Marque a confirmação do merge manual.' };
  if (f.requiresMissingCnpj && f.confirmMissingCnpj !== true) return { ok: false, message: 'Confirme que está unindo uma empresa sem CNPJ.' };
  const rErr = checkReason(f.reason);
  if (rErr) return { ok: false, message: rErr };
  const body: MergePayload = { targetCompanyId: target, confirm: true, reason: String(f.reason).trim() };
  if (f.requiresMissingCnpj && f.confirmMissingCnpj === true) body.confirmMissingCnpj = true;
  if (typeof f.rowVersion === 'number' && Number.isFinite(f.rowVersion)) body.expectedRowVersion = f.rowVersion;
  return { ok: true, body };
}

export interface CreatePayload { cnpj: string; name?: string; confirm: true; reason: string; expectedRowVersion?: number }

export function buildCreatePayload(f: { cnpj: string; name?: string; confirm: boolean; reason: string; rowVersion?: number | null }): Built<CreatePayload> {
  const c = checkCnpjForCreate(f.cnpj);
  if (!c.ok) return { ok: false, message: c.message };
  if (f.confirm !== true) return { ok: false, message: 'Marque a confirmação para criar a empresa.' };
  const rErr = checkReason(f.reason);
  if (rErr) return { ok: false, message: rErr };
  const body: CreatePayload = { cnpj: formatCnpj(c.digits), confirm: true, reason: String(f.reason).trim() };
  const name = String(f.name || '').trim();
  if (name) body.name = name;
  if (typeof f.rowVersion === 'number' && Number.isFinite(f.rowVersion)) body.expectedRowVersion = f.rowVersion;
  return { ok: true, body };
}

export type HpDecision = 'reject' | 'skip' | 'reopen';
export const HP_DECISION_LABEL: Record<HpDecision, string> = { reject: 'Rejeitar', skip: 'Pular', reopen: 'Reabrir' };

/** Transições do contrato: reject (PENDENTE|PULADO), skip (PENDENTE), reopen (PULADO|REJEITADO). */
export function allowedDecisions(status: HpStatus): HpDecision[] {
  if (status === 'PENDENTE') return ['reject', 'skip'];
  if (status === 'PULADO') return ['reject', 'reopen'];
  if (status === 'REJEITADO') return ['reopen'];
  return [];
}

export function canMergeOrCreate(status: HpStatus): boolean {
  return status === 'PENDENTE' || status === 'PULADO';
}

export function buildDecisionPayload(d: HpDecision, reason: string, rowVersion?: number | null): Built<{ reason?: string; expectedRowVersion?: number }> {
  const err = checkReason(reason, d !== 'skip');
  if (err) return { ok: false, message: err };
  const body: { reason?: string; expectedRowVersion?: number } = {};
  const r = String(reason ?? '').trim();
  if (r) body.reason = r;
  if (typeof rowVersion === 'number' && Number.isFinite(rowVersion)) body.expectedRowVersion = rowVersion;
  return { ok: true, body };
}

export function buildAssignPayload(companyId: string, confirm: boolean, reason: string): Built<{ companyId: string; confirm: true; reason: string }> {
  const id = String(companyId || '').trim();
  if (!id) return { ok: false, message: 'Escolha a empresa do negócio.' };
  if (confirm !== true) return { ok: false, message: 'Marque a confirmação para vincular a empresa.' };
  const err = checkReason(reason);
  if (err) return { ok: false, message: err };
  return { ok: true, body: { companyId: id, confirm: true, reason: String(reason).trim() } };
}

// ---------------------------------------------------------------------------
// Erros do contrato -> mensagens em pt-BR
// ---------------------------------------------------------------------------

export interface HpApiError { status: number; code: string; message: string; extra: Record<string, unknown> }

const MSG: Record<string, string> = {
  MFA_AUTH_REQUIRED: 'Sua sessão expirou ou falta a verificação em duas etapas. Entre de novo.',
  MODULE_CRM_FORBIDDEN: 'Seu perfil não tem acesso ao módulo STI HUB CRM.',
  CRM_HUBSPOT_PENDING_FORBIDDEN: 'Seu perfil não pode revisar os pendentes de importação: a fila é da base inteira e exige carteira "Todos" ou administrador.',
  CRM_MERGE_FORBIDDEN: 'Sem permissão: seu perfil não tem a alçada de mesclar registros. Peça a um administrador.',
  INVALID_FILTER: 'Filtro inválido. Limpe os filtros e tente de novo.',
  PENDING_ID_INVALID: 'Identificador do pendente inválido.',
  PENDING_NOT_FOUND: 'Este pendente não existe mais na fila. Atualize a lista.',
  TARGET_REQUIRED: 'Escolha a empresa de destino.',
  REASON_REQUIRED: 'Informe o motivo (de 3 a 1.000 caracteres).',
  REASON_TOO_LONG: 'O motivo passou de 1.000 caracteres. Resuma o texto e tente de novo.',
  HUBSPOT_PENDING_TABLE_MISSING: 'O painel de pendentes ainda não foi preparado no banco. Peça ao administrador para rodar a migração dedicada da fila de pendentes e tente de novo.',
  TARGET_COMPANY_NOT_FOUND: 'A empresa escolhida não foi encontrada no STI HUB CRM/ERP. Atualize e escolha de novo.',
  CONFLICTING_CNPJ_MERGE_BLOCKED: 'Merge recusado: as duas empresas têm CNPJs diferentes. Empresas com CNPJs diferentes não podem ser unidas.',
  OWN_COMPANY_MERGE_BLOCKED: 'Merge recusado: não é permitido unir nem criar empresas com o cadastro da própria Seta.',
  CONFIRMATION_REQUIRED: 'Falta a confirmação explícita. Marque a caixa de confirmação e tente de novo.',
  MISSING_CNPJ_CONFIRMATION_REQUIRED: 'Uma das empresas está sem CNPJ. Confirme o merge sem CNPJ e tente de novo.',
  PENDING_ALREADY_RESOLVED: 'Este pendente já foi resolvido (mesclado, criado ou rejeitado). Reabra antes de decidir de novo.',
  HUBSPOT_ALREADY_LINKED_ELSEWHERE: 'Este registro do CRM de origem já está ligado a outra empresa.',
  PENDING_VERSION_CONFLICT: 'Outra pessoa alterou este pendente enquanto você revisava. Os dados foram recarregados; confira e tente de novo.',
  PENDING_INVALID_TRANSITION: 'Esta ação não vale para a situação atual do pendente. Atualize a lista.',
  INVALID_CNPJ: 'CNPJ inválido.',
  CNPJ_ALREADY_EXISTS: 'Este CNPJ já está cadastrado. Use "Aprovar merge" com a empresa existente.',
  CNPJ_DIFFERS_FROM_HUBSPOT: 'O CRM de origem tem um CNPJ válido diferente do informado. Use o CNPJ da origem ou revise o cadastro.',
  COMPANY_ID_CONFLICT: 'Já existe uma empresa criada para este registro do CRM de origem. Atualize a lista.',
  DEAL_ID_INVALID: 'Identificador do negócio inválido.',
  DEAL_NOT_FOUND: 'Negócio não encontrado.',
  DEAL_NOT_PENDING: 'Este negócio não está mais no painel de pendentes.',
  CANDIDATE_STILL_PENDING: 'A empresa sugerida ainda está na fila de pendentes; o vínculo do negócio não resolve o pendente.',
  DEAL_ALREADY_HAS_COMPANY: 'Este negócio já tem empresa vinculada.',
  BATCH_ITEMS_REQUIRED: 'Nenhum item foi enviado para o lote. Abra a prévia de novo.',
  BATCH_TOO_LARGE: 'O lote aceita no máximo 500 itens por vez. Divida em partes menores.',
  BATCH_DUPLICATE_ITEM: 'Um item aparece repetido na lista do lote. Abra a prévia de novo.',
  BATCH_VERSION_REQUIRED: 'Falta a versão de um item do lote. Abra a prévia de novo.',
  BATCH_ITEM_NOT_ELIGIBLE: 'Este item não está mais entre os incluídos na prévia do lote. Ele ficou para revisão manual; abra a prévia de novo.',
  BATCH_TARGET_CHANGED: 'A empresa sugerida para este item mudou desde a prévia. Abra a prévia de novo e confira.',
  TIPO_NAO_PERMITIDO: 'Fora do lote: o tipo do pendente (conflito, CNPJ repetido ou CNPJ inválido) exige revisão individual.',
  SEGUNDA_SUGESTAO_PROXIMA: 'Fora do lote: a segunda sugestão está a menos de 10 pontos da melhor. Revise manualmente.',
  DESTINO_INEXISTENTE: 'Fora do lote: a empresa sugerida não existe mais no cadastro.',
  DESTINO_SETA: 'Fora do lote: a empresa sugerida é a própria Seta.',
  CNPJ_DIFERENTE: 'Fora do lote: a empresa sugerida tem CNPJ diferente do pendente.',
  DESTINO_DISPUTADO: 'Fora do lote: mais de um pendente aponta para a mesma empresa sugerida. Revise manualmente.',
};

function str(v: unknown): string { return typeof v === 'string' ? v : v == null ? '' : String(v); }

export function hpErrorMessage(code: string, extra: Record<string, unknown> = {}, status = 0, fallback = ''): string {
  let base = MSG[code];
  if (code === 'CNPJ_ALREADY_EXISTS' && (extra.existingCompanyName || extra.existingCompanyId)) {
    base = 'Este CNPJ já está cadastrado em "' + str(extra.existingCompanyName || extra.existingCompanyId) + '". Use "Aprovar merge" com essa empresa.';
  } else if (code === 'HUBSPOT_ALREADY_LINKED_ELSEWHERE' && extra.companyId) {
    base = 'Este registro do CRM de origem já está ligado a outra empresa (' + str(extra.companyId) + ').';
  } else if (code === 'MISSING_CNPJ_CONFIRMATION_REQUIRED' && ('pendingCnpj' in extra || 'targetCnpj' in extra)) {
    base += ' (origem: ' + (str(extra.pendingCnpj) || 'sem CNPJ') + '; destino: ' + (str(extra.targetCnpj) || 'sem CNPJ') + ')';
  }
  if (base) return base;
  if (status === 401) return MSG.MFA_AUTH_REQUIRED;
  if (status === 403) return 'Sem permissão para esta ação.';
  if (status === 404) return 'Registro não encontrado.';
  if (status === 0) return 'Sem conexão com o servidor. Tente de novo.';
  if (status >= 500) return 'Erro no servidor (' + status + '). Tente de novo em instantes.';
  return fallback || 'Não foi possível concluir a ação' + (code ? ' (' + code + ')' : '') + '.';
}

export function parseHpError(status: number, json: unknown): HpApiError {
  const j = (json && typeof json === 'object' ? json : {}) as Record<string, unknown>;
  const code = str(j.code);
  const { error, code: _c, ...extra } = j;
  void _c;
  return { status, code, message: hpErrorMessage(code, extra, status, str(error)), extra };
}

/** Recusa que torna a tela somente leitura para este usuário. */
export function isPermissionError(e: Pick<HpApiError, 'code' | 'status'>): boolean {
  return e.code === 'CRM_MERGE_FORBIDDEN' || e.code === 'CRM_HUBSPOT_PENDING_FORBIDDEN' || e.code === 'MODULE_CRM_FORBIDDEN';
}

/** Recusas em que o item mudou no servidor: a tela recarrega o detalhe. */
export function shouldReloadAfter(e: Pick<HpApiError, 'code'>): boolean {
  return ['PENDING_VERSION_CONFLICT', 'PENDING_ALREADY_RESOLVED', 'PENDING_INVALID_TRANSITION', 'HUBSPOT_ALREADY_LINKED_ELSEWHERE', 'COMPANY_ID_CONFLICT'].includes(e.code);
}

// ---------------------------------------------------------------------------
// Permissões (dica do cliente; o servidor sempre decide)
// ---------------------------------------------------------------------------

export interface HpAccessHint { canView: boolean | null; canAct: boolean | null }

type UserLike = {
  roleId?: string | null;
  scope?: string | null;
  crmPermissions?: { portfolioScope?: string | null; canMergeCrmRecords?: boolean | null } | null;
  actionGuardsOverride?: { canMergeRecords?: boolean | null } | null;
} | null | undefined;

const ADMIN_ROLES = new Set(['SUPER_ADMIN', 'DIRETORIA']);

/**
 * null = não dá para saber no cliente (mostra e deixa o servidor recusar).
 * Só esconde quando o próprio cadastro diz que não pode.
 */
export function pendingAccessHint(user: UserLike, isAdmin: boolean | null): HpAccessHint {
  if (!user) return { canView: null, canAct: null };
  const admin = isAdmin === true || ADMIN_ROLES.has(String(user.roleId || ''));
  const scope = String(user.crmPermissions?.portfolioScope || user.scope || '');
  const canView = admin ? true : scope === 'TODOS' ? true : scope ? (isAdmin === null ? null : false) : null;
  const merge = user.crmPermissions?.canMergeCrmRecords;
  const override = user.actionGuardsOverride?.canMergeRecords;
  let canAct: boolean | null = null;
  if (merge === true || override === true) canAct = true;
  else if (merge === false && !admin) canAct = false;
  return { canView, canAct };
}

// ---------------------------------------------------------------------------
// Detalhe: exibição
// ---------------------------------------------------------------------------

export function fillPreviewFields(fp: HpSuggestion['fillPreview']): Array<{ field: string; value: string }> {
  const label: Record<string, string> = { domain: 'Domínio', city: 'Cidade', state: 'Estado', phone: 'Telefone', hubspotId: 'ID no CRM de origem' };
  if (!fp) return [];
  if (Array.isArray(fp)) {
    return fp.map((x) => {
      if (x && typeof x === 'object') {
        const o = x as Record<string, unknown>;
        const f = str(o.field || o.name || o.key);
        return { field: label[f] || f, value: str(o.value ?? o.to ?? '') };
      }
      const f = str(x);
      return { field: label[f] || f, value: '' };
    }).filter((x) => x.field);
  }
  return Object.entries(fp).filter(([, v]) => v !== null && v !== undefined && v !== '').map(([k, v]) => ({ field: label[k] || k, value: typeof v === 'object' ? JSON.stringify(v) : str(v) }));
}

export function addressLine(a: HpDetail['address']): string {
  if (!a) return '';
  const cityState = [a.city, a.state].filter(Boolean).join('/');
  return [a.street, cityState, a.zip, a.country].map((x) => str(x).trim()).filter(Boolean).join(' · ');
}

export function bandTone(b: HpBand | null | undefined): string {
  if (b === 'ALTA') return 'bg-emerald-50 text-emerald-700 border-emerald-200';
  if (b === 'MEDIA') return 'bg-amber-50 text-amber-700 border-amber-200';
  if (b === 'BAIXA') return 'bg-slate-100 text-slate-600 border-slate-200';
  return 'bg-white text-slate-400 border-slate-200';
}

// ---------------------------------------------------------------------------
// Chamadas HTTP (fetch injetável para os testes)
// ---------------------------------------------------------------------------

export type HpResult<T> = { ok: true; status: number; data: T; json: unknown } | { ok: false; error: HpApiError };

export async function hpRequest<T>(url: string, init: { method?: 'GET' | 'POST'; body?: unknown; signal?: AbortSignal } = {}, fetcher: typeof fetch = fetch): Promise<HpResult<T>> {
  let res: Response;
  try {
    res = await fetcher(url, {
      method: init.method || 'GET',
      cache: 'no-store',
      credentials: 'same-origin',
      headers: init.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: init.signal,
    });
  } catch (e) {
    if (e && typeof e === 'object' && (e as { name?: string }).name === 'AbortError') throw e;
    return { ok: false, error: { status: 0, code: 'NETWORK', message: hpErrorMessage('', {}, 0), extra: {} } };
  }
  const json = await res.json().catch(() => null);
  if (!res.ok) return { ok: false, error: parseHpError(res.status, json) };
  if (!json || typeof json !== 'object') {
    return { ok: false, error: { status: res.status, code: 'INVALID_RESPONSE', message: 'Resposta inválida do servidor.', extra: {} } };
  }
  const j = json as Record<string, unknown>;
  return { ok: true, status: res.status, data: ('data' in j ? j.data : j) as T, json };
}

export function pendingUrl(id: string, action?: 'merge' | 'create-company' | HpDecision): string {
  return HP_BASE + '/' + encodeURIComponent(id) + (action ? '/' + action : '');
}
export function pendingDealUrl(dealId: string, assign = false): string {
  return HP_DEALS_BASE + '/' + encodeURIComponent(dealId) + (assign ? '/assign-company' : '');
}

/** Busca de empresas sob demanda para o seletor (sem carregar a base inteira). */
export function companySearchUrl(q: string, limit = 10): string {
  const qs = new URLSearchParams();
  const s = String(q || '').trim().slice(0, HP_MAX_Q);
  if (s) qs.set('search', s);
  qs.set('sort', 'name_asc');
  qs.set('limit', String(Math.max(1, Math.min(25, Math.floor(limit) || 10))));
  qs.set('offset', '0');
  return '/api/companies?' + qs.toString();
}

/** CCE-5 (revisão): a lista informa se a sessão pode decidir; false => tela somente leitura. */
export function viewerReadOnly(j: { viewer?: HpViewer } | null | undefined): boolean {
  return Boolean(j && j.viewer && j.viewer.canDecide === false);
}

export const HP_CANDIDATE_STILL_PENDING_TEXT =
  'Ainda na fila de pendentes: a empresa do CRM de origem não foi decidida. Usar a sugestão vincula só o negócio; o pendente continua aberto.';

/** Aviso que a tela mostra depois de vincular (resposta do assign-company). */
export function assignWarningText(data: { candidateStillPending?: boolean; warnings?: Array<{ code: string; message?: string }> } | null | undefined): string {
  if (!data) return '';
  if (data.candidateStillPending || (data.warnings || []).some((w) => w.code === 'CANDIDATE_STILL_PENDING')) return HP_CANDIDATE_STILL_PENDING_TEXT;
  return '';
}

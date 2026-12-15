// ============================================================================
// STI HUB CRM — listas de registros (Empresas, Contatos, Negócios) no padrão das
// telas de referência: visualizações salvas por usuário (localStorage), colunas
// configuráveis, filtros rápidos, paginação 25/50/100, exportação CSV e regras das
// ações em massa (Excluir só com permissão de excluir do RBAC e confirmação digitada).
// Lógica pura (sem React/DOM) para ser testada em node:test.
// ============================================================================
import { canEditDealAsOwner, type DealEditActor } from './deal-owner-edit';

export type CrmListObject = 'companies' | 'contacts' | 'deals';
export type CrmListDisplay = 'table' | 'board';

export interface CrmListView {
  id: string;
  name: string;
  /** Visualizações fixas: "Todos/Todas" e "Meus/Minhas" (não podem ser excluídas). */
  builtin?: 'ALL' | 'MINE';
  filters: Record<string, string>;
  sort: string;
  columns: string[];
  perPage: number;
  display: CrmListDisplay;
  pipelineId?: string;
}

export interface CrmListState {
  views: CrmListView[];
  activeId: string;
}

export const CRM_LIST_PAGE_SIZES = [25, 50, 100] as const;
export const CRM_LIST_MAX_VIEWS = 20;
export const CRM_LIST_VIEW_NAME_MAX = 60;
export const BULK_DELETE_CONFIRM_WORD = 'EXCLUIR';

export function sanitizePerPage(v: unknown): number {
  const n = Number(v);
  return (CRM_LIST_PAGE_SIZES as readonly number[]).includes(n) ? n : 25;
}

function cleanText(v: unknown, max: number): string {
  return String(v ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, max);
}

/** Chave do localStorage por objeto e por usuário (id ou e-mail da sessão). */
export function crmListStorageKey(object: CrmListObject, userKey: string | null | undefined): string {
  const u = cleanText(userKey, 120).toLowerCase() || 'anonimo';
  return 'stihub.crm.list.v1.' + object + '.' + u;
}

export function defaultCrmViews(
  defaultColumns: string[],
  labels: { all: string; mine: string },
  defaults: { sort: string; display?: CrmListDisplay } = { sort: '' }
): CrmListView[] {
  const base = { filters: {}, sort: defaults.sort, columns: [...defaultColumns], perPage: 25, display: defaults.display || ('table' as CrmListDisplay) };
  return [
    { id: 'all', name: labels.all, builtin: 'ALL', ...base, filters: {} },
    { id: 'mine', name: labels.mine, builtin: 'MINE', ...base, filters: {} },
  ];
}

/** Colunas válidas, sem repetição e na ordem pedida; vazio cai no padrão. */
export function normalizeColumns(cols: unknown, allowed: readonly string[], fallback: readonly string[]): string[] {
  if (!Array.isArray(cols)) return [...fallback];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const c of cols) {
    const id = String(c);
    if (!allowed.includes(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out.length ? out : [...fallback];
}

export function toggleColumn(cols: string[], id: string): string[] {
  if (cols.includes(id)) return cols.length > 1 ? cols.filter((c) => c !== id) : cols;
  return [...cols, id];
}

export function moveColumn(cols: string[], id: string, delta: -1 | 1): string[] {
  const i = cols.indexOf(id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= cols.length) return cols;
  const out = [...cols];
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

function sanitizeFilters(raw: unknown, allowedFilters: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!allowedFilters.includes(k)) continue;
    const s = cleanText(v, 200);
    if (s) out[k] = s;
  }
  return out;
}

function sanitizeView(
  raw: unknown,
  fallback: CrmListView,
  opts: { allowedColumns: readonly string[]; allowedFilters: readonly string[]; allowedSorts: readonly string[] }
): CrmListView {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const sort = typeof r.sort === 'string' && opts.allowedSorts.includes(r.sort) ? r.sort : fallback.sort;
  const view: CrmListView = {
    id: fallback.id,
    name: cleanText(r.name, CRM_LIST_VIEW_NAME_MAX) || fallback.name,
    filters: sanitizeFilters(r.filters, opts.allowedFilters),
    sort,
    columns: normalizeColumns(r.columns, opts.allowedColumns, fallback.columns),
    perPage: sanitizePerPage(r.perPage ?? fallback.perPage),
    display: r.display === 'board' ? 'board' : 'table',
  };
  if (fallback.builtin) {
    view.builtin = fallback.builtin;
    view.name = fallback.name; // nome fixo nas visualizações padrão
  }
  const pid = cleanText(r.pipelineId, 80);
  if (pid) view.pipelineId = pid;
  return view;
}

/**
 * Lê o estado salvo (JSON desconhecido) e devolve um estado válido: as visualizações
 * padrão sempre existem, filtros/colunas/ordenação fora do domínio são descartados.
 */
export function parseCrmListState(
  raw: unknown,
  defaults: CrmListView[],
  opts: { allowedColumns: readonly string[]; allowedFilters: readonly string[]; allowedSorts: readonly string[] }
): CrmListState {
  const r = (raw && typeof raw === 'object' ? raw : {}) as { views?: unknown; activeId?: unknown };
  const saved = Array.isArray(r.views) ? (r.views as unknown[]) : [];
  const byId = new Map<string, unknown>();
  for (const v of saved) {
    const id = v && typeof v === 'object' ? cleanText((v as { id?: unknown }).id, 80) : '';
    if (id && !byId.has(id)) byId.set(id, v);
  }
  const views: CrmListView[] = defaults.map((d) => sanitizeView(byId.get(d.id) ?? d, d, opts));
  for (const [id, v] of byId) {
    if (views.length >= CRM_LIST_MAX_VIEWS) break;
    if (defaults.some((d) => d.id === id)) continue;
    const base: CrmListView = { ...defaults[0], id, name: 'Visualização', builtin: undefined };
    delete base.builtin;
    views.push(sanitizeView(v, base, opts));
  }
  const activeId = typeof r.activeId === 'string' && views.some((v) => v.id === r.activeId) ? r.activeId : views[0].id;
  return { views, activeId };
}

type ReadStorage = { getItem(key: string): string | null } | null | undefined;
type WriteStorage = { setItem(key: string, value: string): void } | null | undefined;

export function loadCrmListState(
  storage: ReadStorage,
  key: string,
  defaults: CrmListView[],
  opts: { allowedColumns: readonly string[]; allowedFilters: readonly string[]; allowedSorts: readonly string[] }
): CrmListState {
  let raw: unknown = null;
  try {
    raw = storage ? JSON.parse(storage.getItem(key) || 'null') : null;
  } catch {
    raw = null;
  }
  return parseCrmListState(raw, defaults, opts);
}

export function saveCrmListState(storage: WriteStorage, key: string, state: CrmListState): boolean {
  if (!storage) return false;
  try {
    storage.setItem(key, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

export function newCrmViewId(): string {
  return 'view-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

/** Nova visualização a partir de outra (a "+" das abas e "Clonar para nova exibição"). */
export function createCrmView(base: CrmListView, name: string, id: string = newCrmViewId()): CrmListView {
  const view: CrmListView = {
    ...base,
    id,
    name: cleanText(name, CRM_LIST_VIEW_NAME_MAX) || 'Nova visualização',
    filters: { ...base.filters },
    columns: [...base.columns],
  };
  delete view.builtin;
  return view;
}

export function cloneCrmView(base: CrmListView, id: string = newCrmViewId()): CrmListView {
  return createCrmView(base, (base.name + ' (cópia)').slice(0, CRM_LIST_VIEW_NAME_MAX), id);
}

export function canAddCrmView(state: CrmListState): boolean {
  return state.views.length < CRM_LIST_MAX_VIEWS;
}

export function upsertCrmView(state: CrmListState, view: CrmListView): CrmListState {
  const exists = state.views.some((v) => v.id === view.id);
  if (!exists && !canAddCrmView(state)) return state;
  const views = exists ? state.views.map((v) => (v.id === view.id ? view : v)) : [...state.views, view];
  return { views, activeId: view.id };
}

export function removeCrmView(state: CrmListState, id: string): CrmListState {
  const target = state.views.find((v) => v.id === id);
  if (!target || target.builtin) return state;
  const views = state.views.filter((v) => v.id !== id);
  return { views, activeId: state.activeId === id ? views[0].id : state.activeId };
}

function sameFilters(a: Record<string, string>, b: Record<string, string>): boolean {
  const ka = Object.keys(a).filter((k) => a[k]);
  const kb = Object.keys(b).filter((k) => b[k]);
  return ka.length === kb.length && ka.every((k) => a[k] === b[k]);
}

/** true quando o rascunho tem filtros/ordenação/colunas diferentes do último salvamento. */
export function isCrmViewDirty(saved: CrmListView, draft: CrmListView): boolean {
  return (
    !sameFilters(saved.filters, draft.filters) ||
    saved.sort !== draft.sort ||
    saved.columns.join('|') !== draft.columns.join('|') ||
    saved.perPage !== draft.perPage ||
    saved.display !== draft.display ||
    (saved.pipelineId || '') !== (draft.pipelineId || '') ||
    saved.name !== draft.name
  );
}

export function activeFilterCount(filters: Record<string, string>, ignore: readonly string[] = ['q']): number {
  return Object.entries(filters).filter(([k, v]) => v && !ignore.includes(k)).length;
}

// ----------------------------------------------------------------------------
// Paginação
// ----------------------------------------------------------------------------
export function pageCount(total: number, perPage: number): number {
  return Math.max(1, Math.ceil(Math.max(0, total) / Math.max(1, perPage)));
}

export function clampPage(page: number, total: number, perPage: number): number {
  const p = Math.floor(Number(page));
  if (!Number.isFinite(p) || p < 1) return 1;
  return Math.min(p, pageCount(total, perPage));
}

export function pageSlice<T>(rows: T[], page: number, perPage: number): T[] {
  const p = clampPage(page, rows.length, perPage);
  return rows.slice((p - 1) * perPage, p * perPage);
}

export function pageOffset(page: number, perPage: number): number {
  return (Math.max(1, Math.floor(page)) - 1) * perPage;
}

/** "‹ Voltar 1 2 3 … 11 Próximo ›" */
export function paginationWindow(page: number, pages: number): Array<number | '…'> {
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
  const set = new Set<number>([1, pages, page - 1, page, page + 1].filter((n) => n >= 1 && n <= pages));
  if (page <= 3) [2, 3, 4].forEach((n) => set.add(n));
  if (page >= pages - 2) [pages - 3, pages - 2, pages - 1].forEach((n) => set.add(n));
  const sorted = Array.from(set).sort((a, b) => a - b);
  const out: Array<number | '…'> = [];
  sorted.forEach((n, i) => {
    if (i > 0 && n - sorted[i - 1] > 1) out.push('…');
    out.push(n);
  });
  return out;
}

// ----------------------------------------------------------------------------
// Filtros de data
// ----------------------------------------------------------------------------
export type CrmDateRange = '' | 'ANY' | '7' | '30' | '90' | '365' | 'NONE';
export const CRM_DATE_RANGES: CrmDateRange[] = ['7', '30', '90', '365', 'NONE'];
export const CRM_DATE_RANGE_LABELS: Record<string, string> = {
  '7': 'Últimos 7 dias',
  '30': 'Últimos 30 dias',
  '90': 'Últimos 90 dias',
  '365': 'Últimos 12 meses',
  NONE: 'Sem data',
};

/** Data no passado dentro da janela (dias); NONE = sem data; vazio/ANY = qualquer. */
export function matchesDateRange(iso: string | null | undefined, range: string | null | undefined, now: Date = new Date()): boolean {
  const r = String(range || '');
  if (!r || r === 'ANY' || r === 'ALL') return true;
  const t = iso ? new Date(iso).getTime() : NaN;
  if (r === 'NONE') return Number.isNaN(t);
  const days = Number(r);
  if (!Number.isFinite(days) || days <= 0) return true;
  if (Number.isNaN(t)) return false;
  const diff = (now.getTime() - t) / 86_400_000;
  return diff >= 0 && diff <= days;
}

export type CrmCloseRange = '' | 'OVERDUE' | 'NEXT_30' | 'NEXT_90' | 'THIS_YEAR' | 'NONE';
export const CRM_CLOSE_RANGE_LABELS: Record<string, string> = {
  OVERDUE: 'Atrasados',
  NEXT_30: 'Próximos 30 dias',
  NEXT_90: 'Próximos 90 dias',
  THIS_YEAR: 'Este ano',
  NONE: 'Sem data',
};

export function matchesCloseRange(iso: string | null | undefined, range: string | null | undefined, now: Date = new Date()): boolean {
  const r = String(range || '');
  if (!r) return true;
  const t = iso ? new Date(iso).getTime() : NaN;
  if (r === 'NONE') return Number.isNaN(t);
  if (Number.isNaN(t)) return false;
  const ahead = (t - now.getTime()) / 86_400_000;
  if (r === 'OVERDUE') return ahead < 0;
  if (r === 'THIS_YEAR') return new Date(t).getFullYear() === now.getFullYear();
  if (r === 'NEXT_30') return ahead >= 0 && ahead <= 30;
  if (r === 'NEXT_90') return ahead >= 0 && ahead <= 90;
  return true;
}

export function normalizeListText(v: unknown): string {
  return String(v ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

// ----------------------------------------------------------------------------
// Contatos: parâmetros de GET /api/contacts (paginação no servidor)
// ----------------------------------------------------------------------------
export const CONTACT_LIST_FILTERS = ['q', 'owner', 'created', 'activity', 'leadStatus', 'lifecycleStage', 'buyingRole'] as const;
export const CONTACT_LIST_SORTS = ['recent', 'oldest', 'name_asc', 'name_desc'] as const;

export function buildContactListParams(
  view: Pick<CrmListView, 'filters' | 'sort' | 'perPage' | 'builtin'>,
  page: number
): URLSearchParams {
  const p = new URLSearchParams();
  const per = sanitizePerPage(view.perPage);
  p.set('limit', String(per));
  p.set('offset', String(pageOffset(page, per)));
  p.set('sort', (CONTACT_LIST_SORTS as readonly string[]).includes(view.sort) ? view.sort : 'recent');
  const f = view.filters || {};
  if (f.q) p.set('search', f.q);
  if (f.owner) p.set('owner', f.owner);
  if (f.created) p.set('created', f.created);
  if (f.activity) p.set('activity', f.activity);
  if (f.leadStatus) p.set('leadStatus', f.leadStatus);
  if (f.lifecycleStage) p.set('lifecycleStage', f.lifecycleStage);
  if (f.buyingRole) p.set('buyingRole', f.buyingRole);
  if (view.builtin === 'MINE') p.set('mine', '1');
  return p;
}

/** Filtros extras de contato no servidor (owner, created, activity, leadStatus). */
export function contactMatchesExtraFilters(
  c: { ownerId?: string | null; ownerName?: string | null; leadStatus?: string | null; createdAt?: string | null; lastActivityAt?: string | null; customProperties?: Record<string, unknown> | null },
  query: Record<string, string | undefined>,
  now: Date = new Date()
): boolean {
  const cp = (c.customProperties || {}) as Record<string, unknown>;
  if (query.owner) {
    const want = normalizeListText(query.owner);
    const have = normalizeListText(c.ownerName || cp.ownerName || '');
    if (want === '__none__') {
      if (have || c.ownerId) return false;
    } else if (have !== want && normalizeListText(c.ownerId) !== want) return false;
  }
  if (query.leadStatus && String(c.leadStatus || cp.hs_lead_status || '') !== query.leadStatus) return false;
  if (query.created && !matchesDateRange(c.createdAt, query.created, now)) return false;
  if (query.activity && !matchesDateRange(c.lastActivityAt, query.activity, now)) return false;
  return true;
}

// ----------------------------------------------------------------------------
// Negócios: lista em tabela (dados já carregados no cliente)
// ----------------------------------------------------------------------------
export const DEAL_LIST_FILTERS = ['q', 'owner', 'created', 'activity', 'close', 'stage', 'status'] as const;
export const DEAL_LIST_SORTS = ['createdAt:desc', 'createdAt:asc', 'title:asc', 'title:desc', 'value:desc', 'value:asc', 'closeDate:asc', 'lastActivityAt:desc'] as const;

export interface DealListLike {
  id: string;
  title: string;
  value: number;
  ownerId?: string | null;
  ownerName?: string | null;
  stageId: string;
  status?: string;
  pipelineId: string;
  createdAt?: string | null;
  lastActivityAt?: string | null;
  expectedCloseDate?: string | null;
  company?: { name?: string | null; cnpj?: string | null } | null;
  contact?: { firstName?: string | null; lastName?: string | null } | null;
}

export function filterDealsForList<T extends DealListLike>(
  deals: T[],
  view: Pick<CrmListView, 'filters' | 'builtin' | 'pipelineId'>,
  ctx: { mine?: { id?: string | null; email?: string | null; name?: string | null } | null; now?: Date } = {}
): T[] {
  const f = view.filters || {};
  const now = ctx.now || new Date();
  const q = normalizeListText(f.q);
  const qDigits = String(f.q || '').replace(/\D+/g, '');
  const mineKeys = [ctx.mine?.id, ctx.mine?.email, ctx.mine?.name].map(normalizeListText).filter(Boolean);
  return deals.filter((d) => {
    if (view.pipelineId && d.pipelineId !== view.pipelineId) return false;
    if (view.builtin === 'MINE') {
      const keys = [normalizeListText(d.ownerId), normalizeListText(d.ownerName)];
      if (!mineKeys.length || !keys.some((k) => k && mineKeys.includes(k))) return false;
    }
    if (f.owner) {
      const want = normalizeListText(f.owner);
      if (want === '__none__') {
        if (d.ownerId || d.ownerName) return false;
      } else if (normalizeListText(d.ownerName) !== want && normalizeListText(d.ownerId) !== want) return false;
    }
    if (f.stage && d.stageId !== f.stage) return false;
    if (f.status && String(d.status || '') !== f.status) return false;
    if (f.created && !matchesDateRange(d.createdAt, f.created, now)) return false;
    if (f.activity && !matchesDateRange(d.lastActivityAt, f.activity, now)) return false;
    if (f.close && !matchesCloseRange(d.expectedCloseDate, f.close, now)) return false;
    if (q) {
      const hay = normalizeListText(
        [d.title, d.company?.name, d.company?.cnpj, d.contact?.firstName, d.contact?.lastName, d.ownerName].filter(Boolean).join(' ')
      );
      const cnpj = String(d.company?.cnpj || '').replace(/\D+/g, '');
      if (!hay.includes(q) && !(qDigits.length >= 2 && cnpj.includes(qDigits))) return false;
    }
    return true;
  });
}

function ts(v: string | null | undefined): number {
  const t = v ? Date.parse(v) : NaN;
  return Number.isNaN(t) ? 0 : t;
}

export function sortDealsForList<T extends DealListLike>(deals: T[], sort: string): T[] {
  const out = [...deals];
  const [key, dir] = String(sort || 'createdAt:desc').split(':');
  const sign = dir === 'asc' ? 1 : -1;
  out.sort((a, b) => {
    if (key === 'title') return sign * a.title.localeCompare(b.title, 'pt-BR');
    if (key === 'value') return sign * ((a.value || 0) - (b.value || 0));
    if (key === 'closeDate') {
      const ta = ts(a.expectedCloseDate) || Number.MAX_SAFE_INTEGER;
      const tb = ts(b.expectedCloseDate) || Number.MAX_SAFE_INTEGER;
      return sign * (ta - tb);
    }
    if (key === 'lastActivityAt') return sign * (ts(a.lastActivityAt) - ts(b.lastActivityAt));
    return sign * (ts(a.createdAt) - ts(b.createdAt));
  });
  return out;
}

// ----------------------------------------------------------------------------
// Ações em massa: permissões
// ----------------------------------------------------------------------------
type ItemPerm = { view?: boolean; edit?: boolean; delete?: boolean };
type PermUser =
  | {
      crmItemPermissions?: Record<string, ItemPerm>;
      itemPermissions?: Record<string, ItemPerm>;
      crmPermissions?: { canDeleteCrmRecords?: boolean; canExportCrmData?: boolean } | null;
    }
  | null
  | undefined;
export type CrmListItemId = 'crm.contacts' | 'crm.companies' | 'crm.deals_kanban';

/**
 * Exclusão de um item do CRM: matriz IAM do item (delete) e a alçada "Excluir registros" do CRM
 * (canDeleteCrmRecords) quando informada. Sem matriz ou sem delete = negado (fail-closed).
 * O servidor revalida cada DELETE.
 */
export function canDeleteCrmItemFromPermissions(user: PermUser, itemId: CrmListItemId): boolean {
  const perm = user?.crmItemPermissions?.[itemId] || user?.itemPermissions?.[itemId];
  if (perm?.delete !== true) return false;
  return user?.crmPermissions?.canDeleteCrmRecords !== false;
}

/** Alçada "Exportar dados" do CRM (a mesma que o servidor exige no CSV de empresas). */
export function canExportCrmDataFromUser(user: PermUser): boolean {
  return user?.crmPermissions?.canExportCrmData === true;
}

export interface BulkDeleteGate {
  /** O botão Excluir aparece na barra de ações em massa. */
  visible: boolean;
  enabled: boolean;
  reason: string;
}

export function bulkDeleteGate(input: { canDelete: boolean; selectedCount: number; deletableCount?: number }): BulkDeleteGate {
  if (!input.canDelete) return { visible: false, enabled: false, reason: 'Seu perfil não tem permissão de excluir.' };
  if (input.selectedCount <= 0) return { visible: true, enabled: false, reason: 'Selecione ao menos um registro.' };
  if (input.deletableCount !== undefined && input.deletableCount <= 0) {
    return { visible: true, enabled: false, reason: 'Só o dono destes negócios (ou admin/diretoria) pode excluí-los.' };
  }
  return { visible: true, enabled: true, reason: '' };
}

/** Confirmação digitada do Excluir em massa (sem diferenciar maiúsculas). */
export function isBulkDeleteConfirmed(typed: string, count: number): boolean {
  return count > 0 && String(typed || '').trim().toUpperCase() === BULK_DELETE_CONFIRM_WORD;
}

/** Separa os negócios que o ator pode editar/excluir (trava DEAL_NOT_OWNER) dos bloqueados. */
export function partitionDealsByOwnerLock<T extends { ownerId?: string | null }>(
  deals: T[],
  actor: DealEditActor | null | undefined
): { allowed: T[]; blocked: T[] } {
  const allowed: T[] = [];
  const blocked: T[] = [];
  for (const d of deals) (canEditDealAsOwner(d, actor) ? allowed : blocked).push(d);
  return { allowed, blocked };
}

export interface BulkResult {
  ok: string[];
  failed: Array<{ id: string; message: string; code?: string }>;
}

/** Executa a ação item a item (concorrência limitada) e junta sucessos e falhas. */
export async function runBulk(
  ids: string[],
  fn: (id: string) => Promise<{ ok: boolean; message?: string; code?: string }>,
  concurrency = 4
): Promise<BulkResult> {
  const result: BulkResult = { ok: [], failed: [] };
  let next = 0;
  const worker = async () => {
    while (next < ids.length) {
      const id = ids[next++];
      try {
        const r = await fn(id);
        if (r.ok) result.ok.push(id);
        else result.failed.push({ id, message: r.message || 'Falhou.', code: r.code });
      } catch (e) {
        result.failed.push({ id, message: e instanceof Error ? e.message : 'Falhou.' });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, ids.length)) }, worker));
  return result;
}

export function bulkResultMessage(r: BulkResult, verb: string, noun: { one: string; many: string }): string {
  const n = r.ok.length;
  const base = n + ' ' + (n === 1 ? noun.one : noun.many) + ' ' + verb + (n === 1 ? '' : 's');
  if (!r.failed.length) return base + '.';
  // CISO 15/12 (PR #116): recusa de permissão do servidor (403 CRM_ITEM_FORBIDDEN) aparece explícita.
  const forbidden = r.failed.find((f) => f.code === 'CRM_ITEM_FORBIDDEN');
  if (forbidden) {
    return base + '; ' + r.failed.length + ' recusado' + (r.failed.length === 1 ? '' : 's') + '. Recusado pelo servidor: ' + forbidden.message;
  }
  const first = r.failed[0].message;
  return base + '; ' + r.failed.length + ' não ' + (r.failed.length === 1 ? 'pôde' : 'puderam') + ' ser alterado' + (r.failed.length === 1 ? '' : 's') + ' (' + first + ').';
}

// ----------------------------------------------------------------------------
// CSV da visualização atual (gerado no cliente)
// ----------------------------------------------------------------------------
export function csvCell(v: unknown): string {
  let s = String(v ?? '');
  // Proteção contra injeção de fórmula ao abrir no Excel/Sheets.
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[";\n\r,]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

export function rowsToCsv(headers: string[], rows: unknown[][]): string {
  const lines = [headers.map(csvCell).join(';'), ...rows.map((r) => r.map(csvCell).join(';'))];
  return '\uFEFF' + lines.join('\r\n');
}

export function displayOrDash(v: unknown): string {
  const s = String(v ?? '').trim();
  return s ? s : '--';
}

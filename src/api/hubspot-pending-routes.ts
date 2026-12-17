// ============================================================================
// CCE-5 (15/12/2026) — Rotas do painel de empresas pendentes do HubSpot.
// Contrato: docs/cce5-painel-pendentes-api.md. Autenticação/RBAC ficam no roteador
// (sessão 2FA + módulo CRM + escopo da carteira; ações exigem a alçada de mesclar).
// ============================================================================
import type { CrmRepository } from '../db/repository';
import { isHubspotPendingTableMissing, HUBSPOT_PENDING_MIGRATE_SCRIPT } from '../modules/data-health/hubspot-pending-store';
import {
  getDefaultHubspotPendingStore,
  isHubspotPendingKind,
  isHubspotPendingStatus,
  pendingListItem,
  PENDING_LIST_DEFAULT_LIMIT,
  PENDING_LIST_MAX_LIMIT,
  type HubspotPendingListFilter,
  type HubspotPendingStore,
} from '../modules/data-health/hubspot-pending-store';
import {
  approveHubspotPendingMerge,
  createCompanyFromHubspotPending,
  decideHubspotPending,
  HubspotPendingError,
  refreshHubspotPendingSuggestions,
  stiContactsByHubspotId,
  suggestionWithPreview,
  type PendingActor,
} from '../modules/data-health/hubspot-pending-service';
import { approveHubspotPendingBatch, buildHubspotPendingBatchPreview } from '../modules/data-health/hubspot-pending-batch';
import { assignCompanyToPendingDeal, listPendingPanelDeals, pendingDealView } from '../modules/data-health/hubspot-pending-deals';

export const HUBSPOT_PENDING_PATH = '/api/data-health/hubspot-pending';
export const HUBSPOT_PENDING_DEALS_PATH = '/api/data-health/hubspot-pending-deals';
const DEAL_ID_RE = /^[0-9A-Za-z_-]{1,80}$/;

type Query = Record<string, string | undefined>;
type ApiResponse = { status: number; body: unknown; headers?: Record<string, string> };

const NO_STORE = { 'Cache-Control': 'no-store, max-age=0' };
const ID_RE = /^hsp-[0-9A-Za-z_-]{1,64}$/;

/** O que a sessão pode fazer no painel (a tela usa para ficar somente leitura). */
export interface HubspotPendingViewer {
  /** true: tem a alçada de mesclar registros (POSTs do painel). O servidor revalida em cada POST. */
  canDecide: boolean;
}

export function isHubspotPendingRoute(cleanPath: string): boolean {
  return (
    cleanPath === HUBSPOT_PENDING_PATH ||
    cleanPath.startsWith(HUBSPOT_PENDING_PATH + '/') ||
    cleanPath === HUBSPOT_PENDING_DEALS_PATH ||
    cleanPath.startsWith(HUBSPOT_PENDING_DEALS_PATH + '/')
  );
}

/** POST do painel (exige a alçada de mesclar registros no roteador). */
export function isHubspotPendingMutation(method: string, cleanPath: string): boolean {
  return method === 'POST' && isHubspotPendingRoute(cleanPath);
}

function bool(v: string | undefined): boolean | undefined {
  if (v === undefined || v === '') return undefined;
  const s = v.toLowerCase();
  if (s === '1' || s === 'true' || s === 'sim') return true;
  if (s === '0' || s === 'false' || s === 'nao' || s === 'não') return false;
  return undefined;
}

function bad(status: number, code: string, error: string, extra: Record<string, unknown> = {}): ApiResponse {
  return { status, body: { error, code, ...extra }, headers: NO_STORE };
}

export function parseListFilter(query: Query): { ok: true; filter: HubspotPendingListFilter } | { ok: false; res: ApiResponse } {
  const kind = query.kind ? String(query.kind).toUpperCase() : undefined;
  if (kind && !isHubspotPendingKind(kind)) return { ok: false, res: bad(400, 'INVALID_FILTER', 'Filtro "kind" inválido. Use SEM_CNPJ, CNPJ_REPETIDO, CONFLITO ou CNPJ_INVALIDO.') };
  const status = query.status ? String(query.status).toUpperCase() : 'PENDENTE';
  if (status !== 'ALL' && !isHubspotPendingStatus(status)) return { ok: false, res: bad(400, 'INVALID_FILTER', 'Filtro "status" inválido.') };
  const band = query.band ? String(query.band).toUpperCase() : undefined;
  if (band && !['ALTA', 'MEDIA', 'BAIXA'].includes(band)) return { ok: false, res: bad(400, 'INVALID_FILTER', 'Filtro "band" inválido. Use ALTA, MEDIA ou BAIXA.') };
  const sort = query.sort ? String(query.sort).toLowerCase() : 'score';
  if (!['score', 'name', 'recent'].includes(sort)) return { ok: false, res: bad(400, 'INVALID_FILTER', 'Ordenação inválida. Use score, name ou recent.') };
  const rawLimit = Number(query.limit);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), PENDING_LIST_MAX_LIMIT) : PENDING_LIST_DEFAULT_LIMIT;
  const rawOffset = Number(query.offset);
  const offset = Number.isFinite(rawOffset) && rawOffset > 0 ? Math.floor(rawOffset) : 0;
  const q = String(query.q ?? '').trim().slice(0, 120);
  return { ok: true, filter: {
    kind: kind as HubspotPendingListFilter['kind'],
    status: status as HubspotPendingListFilter['status'],
    hasSuggestion: bool(query.hasSuggestion),
    band: band as HubspotPendingListFilter['band'],
    q: q || undefined,
    sort: sort as HubspotPendingListFilter['sort'],
    limit,
    offset,
  } };
}

export async function handleHubspotPendingRoute(
  repo: CrmRepository,
  method: string,
  cleanPath: string,
  query: Query,
  body: Record<string, unknown>,
  actor: PendingActor,
  viewer: HubspotPendingViewer = { canDecide: false },
  store: HubspotPendingStore = getDefaultHubspotPendingStore()
): Promise<ApiResponse> {
  try {
    // Negócios do HubSpot sem empresa que aguardam decisão manual (CCE-5, escopo extra 15/12)
    if (cleanPath === HUBSPOT_PENDING_DEALS_PATH && method === 'GET') {
      const includeResolved = bool(query.includeResolved) === true;
      const list = listPendingPanelDeals(repo, { includeResolved });
      const views = [];
      for (const d of list) views.push(await pendingDealView(repo, store, d));
      return { status: 200, headers: NO_STORE, body: { data: views, total: views.length, viewer } };
    }
    const dm = cleanPath.match(/^\/api\/data-health\/hubspot-pending-deals\/([^/]+)(?:\/([a-z-]+))?$/);
    if (dm) {
      const dealId = decodeURIComponent(dm[1]);
      if (!DEAL_ID_RE.test(dealId)) return bad(400, 'DEAL_ID_INVALID', 'Identificador de negócio inválido.');
      if (!dm[2] && method === 'GET') {
        const d = repo.getDealById(dealId);
        if (!d) return bad(404, 'DEAL_NOT_FOUND', 'Negócio não encontrado.');
        return { status: 200, headers: NO_STORE, body: { data: await pendingDealView(repo, store, d) } };
      }
      if (dm[2] === 'assign-company' && method === 'POST') {
        const r = await assignCompanyToPendingDeal(repo, store, { dealId, companyId: body.companyId, confirm: body.confirm, reason: body.reason, actor });
        return { status: 200, headers: NO_STORE, body: { data: r } };
      }
      return bad(404, 'NOT_FOUND', 'Rota não encontrada.');
    }

    if (cleanPath === HUBSPOT_PENDING_PATH && method === 'GET') {
      const parsed = parseListFilter(query);
      if (!parsed.ok) return parsed.res;
      const filter = parsed.filter;
      const [page, counts] = await Promise.all([store.list(filter), store.counts()]);
      return {
        status: 200,
        headers: NO_STORE,
        body: {
          data: page.items.map(pendingListItem),
          total: page.total,
          limit: filter.limit,
          offset: filter.offset,
          hasMore: filter.offset + page.items.length < page.total,
          counts,
          viewer,
        },
      };
    }

    // Aprovação em lote das sugestões >= 90 (15/12/2026). Antes do matcher /:id.
    if (cleanPath === HUBSPOT_PENDING_PATH + '/batch-preview' && method === 'GET') {
      return { status: 200, headers: NO_STORE, body: { data: await buildHubspotPendingBatchPreview(repo, store), viewer } };
    }
    if (cleanPath === HUBSPOT_PENDING_PATH + '/batch-approve') {
      if (method !== 'POST') return bad(405, 'METHOD_NOT_ALLOWED', 'Método não permitido.');
      const r = await approveHubspotPendingBatch(repo, store, {
        confirm: body.confirm,
        confirmMissingCnpj: body.confirmMissingCnpj,
        reason: body.reason,
        items: body.items,
        actor,
      });
      return { status: 200, headers: NO_STORE, body: { data: r } };
    }

    if (cleanPath === HUBSPOT_PENDING_PATH + '/summary' && method === 'GET') {
      return { status: 200, headers: NO_STORE, body: { data: await store.counts() } };
    }

    const m = cleanPath.match(/^\/api\/data-health\/hubspot-pending\/([^/]+)(?:\/([a-z-]+))?$/);
    if (!m) return bad(404, 'NOT_FOUND', 'Rota não encontrada.');
    const id = decodeURIComponent(m[1]);
    const action = m[2] || '';
    if (!ID_RE.test(id)) return bad(400, 'PENDING_ID_INVALID', 'Identificador de pendente inválido.');

    if (!action && method === 'GET') {
      const p0 = await store.get(id);
      if (!p0) return bad(404, 'PENDING_NOT_FOUND', 'Pendente do HubSpot não encontrado.');
      const p = await refreshHubspotPendingSuggestions(repo, store, p0);
      const byHs = stiContactsByHubspotId(repo);
      const stiContacts = p.contacts.map((c) => {
        const s = byHs.get(c.hubspotId);
        const comp = s?.companyId ? repo.getCompanyById(s.companyId) : undefined;
        return {
          hubspotId: c.hubspotId,
          hubspotEmail: c.email,
          hubspotName: c.name,
          contactId: s?.id ?? null,
          ownerName: s?.ownerName ?? null,
          companyId: s?.companyId ?? null,
          companyName: comp?.name ?? null,
          inStiHub: Boolean(s),
        };
      });
      return {
        status: 200,
        headers: NO_STORE,
        body: { data: { ...p, suggestions: p.suggestions.map((s) => suggestionWithPreview(p, s, repo)), stiContacts } },
      };
    }

    if (method !== 'POST') return bad(405, 'METHOD_NOT_ALLOWED', 'Método não permitido.');
    const common = { pendingId: id, reason: body.reason, expectedRowVersion: body.expectedRowVersion, actor };

    if (action === 'merge') {
      const r = await approveHubspotPendingMerge(repo, store, {
        ...common,
        targetCompanyId: String(body.targetCompanyId ?? ''),
        confirm: body.confirm,
        confirmMissingCnpj: body.confirmMissingCnpj,
      });
      return { status: 200, headers: NO_STORE, body: { data: r } };
    }
    if (action === 'create-company') {
      const r = await createCompanyFromHubspotPending(repo, store, { ...common, cnpj: body.cnpj, name: body.name, confirm: body.confirm });
      return { status: r.alreadyApplied ? 200 : 201, headers: NO_STORE, body: { data: r } };
    }
    if (action === 'reject' || action === 'skip' || action === 'reopen') {
      const r = await decideHubspotPending(repo, store, action === 'reject' ? 'REJECT' : action === 'skip' ? 'SKIP' : 'REOPEN', common);
      return { status: 200, headers: NO_STORE, body: { data: r } };
    }
    return bad(404, 'NOT_FOUND', 'Rota não encontrada.');
  } catch (err) {
    if (err instanceof HubspotPendingError) return bad(err.status, err.code, err.message, err.extra);
    if (isHubspotPendingTableMissing(err)) {
      return bad(503, 'HUBSPOT_PENDING_TABLE_MISSING', 'A fila de pendentes ainda não foi preparada no banco (migração pendente).', { migrateScript: HUBSPOT_PENDING_MIGRATE_SCRIPT });
    }
    const code = (err as { code?: string }).code;
    if (code === 'COMPANY_ID_CONFLICT') return bad(409, 'COMPANY_ID_CONFLICT', 'Já existe uma empresa com o id reservado para este pendente.');
    return bad(500, 'HUBSPOT_PENDING_ERROR', 'Não foi possível concluir a operação no painel de pendentes.');
  }
}

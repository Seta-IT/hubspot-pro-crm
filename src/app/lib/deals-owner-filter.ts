/**
 * Filtro visual por "Proprietário do negócio" no Kanban de Negócios (padrão HubSpot).
 * Apenas filtro de tela: NÃO restringe permissão nem visibilidade da API (todos continuam vendo todos os negócios).
 * Módulo puro, sem React.
 */

export const OWNER_FILTER_ALL = 'ALL';
export const OWNER_FILTER_MINE = '__MINE__';
export const OWNER_FILTER_NONE = '__NONE__';
export const OWNER_FILTER_STORAGE_KEY = 'stihub_deals_owner_filter';

const OWNER_ID_PREFIX = 'id:';
const OWNER_NAME_PREFIX = 'name:';

export interface DealOwnerRef {
  ownerId?: string | null;
  ownerName?: string | null;
}

export interface OwnerUserRef {
  id: string;
  name: string;
  email?: string | null;
}

export interface OwnerFilterOption {
  value: string;
  label: string;
}

export function normalizeOwnerText(v: unknown): string {
  return String(v ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanId(v: unknown): string {
  return String(v ?? '').trim().toLowerCase();
}

/** Negócio sem proprietário: sem ownerId e sem ownerName. */
export function dealHasNoOwner(deal: DealOwnerRef): boolean {
  return !cleanId(deal.ownerId) && !normalizeOwnerText(deal.ownerName);
}

/** Mesma equivalência de nomes já usada no quadro (variações de Marcelo / Evelyn). */
export function ownerNamesMatch(a: unknown, b: unknown): boolean {
  const x = normalizeOwnerText(a);
  const y = normalizeOwnerText(b);
  if (!x || !y) return false;
  return (
    x === y ||
    (x.includes('marcelo') && y.includes('marcelo')) ||
    (x.includes('evelyn') && y.includes('evelyn'))
  );
}

function userIds(user: OwnerUserRef | null | undefined): string[] {
  if (!user) return [];
  return [cleanId(user.id), cleanId(user.email)].filter(Boolean);
}

/** O negócio pertence a este usuário (por ownerId = id/e-mail, ou pelo nome quando não há ownerId). */
export function dealBelongsToUser(deal: DealOwnerRef, user: OwnerUserRef | null | undefined): boolean {
  if (!user) return false;
  const dealOwnerId = cleanId(deal.ownerId);
  if (dealOwnerId && userIds(user).includes(dealOwnerId)) return true;
  return ownerNamesMatch(deal.ownerName, user.name);
}

function dealBelongsToOwnerOption(
  deal: DealOwnerRef,
  option: { id?: string; name: string; email?: string | null },
  users: OwnerUserRef[]
): boolean {
  const dealOwnerId = cleanId(deal.ownerId);
  if (option.id && dealOwnerId) {
    const ids = [cleanId(option.id), cleanId(option.email)].filter(Boolean);
    if (ids.includes(dealOwnerId)) return true;
  }
  if (ownerNamesMatch(deal.ownerName, option.name)) return true;
  // ownerId gravado sem nome: resolve pelo usuário cadastrado.
  if (dealOwnerId && !normalizeOwnerText(deal.ownerName)) {
    const u = users.find((x) => userIds(x).includes(dealOwnerId));
    if (u && ownerNamesMatch(u.name, option.name)) return true;
  }
  return false;
}

/**
 * Aplica o filtro de proprietário.
 * filter: 'ALL' | '__MINE__' | '__NONE__' | 'id:<userId>' | 'name:<nome>' | <nome> (formato antigo).
 */
export function dealMatchesOwnerFilter(
  deal: DealOwnerRef,
  filter: string | null | undefined,
  ctx: { currentUser?: OwnerUserRef | null; users?: OwnerUserRef[] } = {}
): boolean {
  const f = String(filter ?? OWNER_FILTER_ALL);
  if (!f || f === OWNER_FILTER_ALL) return true;
  if (f === OWNER_FILTER_NONE) return dealHasNoOwner(deal);
  const users = ctx.users || [];
  if (f === OWNER_FILTER_MINE) return dealBelongsToUser(deal, ctx.currentUser);
  if (f.startsWith(OWNER_ID_PREFIX)) {
    const id = f.slice(OWNER_ID_PREFIX.length);
    const user = users.find((u) => cleanId(u.id) === cleanId(id));
    return dealBelongsToOwnerOption(deal, user ? { id: user.id, name: user.name, email: user.email } : { id, name: '' }, users);
  }
  const name = f.startsWith(OWNER_NAME_PREFIX) ? f.slice(OWNER_NAME_PREFIX.length) : f;
  const user = users.find((u) => ownerNamesMatch(u.name, name));
  return dealBelongsToOwnerOption(deal, { id: user?.id, name, email: user?.email }, users);
}

export function filterDealsByOwner<T extends DealOwnerRef>(
  deals: T[],
  filter: string | null | undefined,
  ctx: { currentUser?: OwnerUserRef | null; users?: OwnerUserRef[] } = {}
): T[] {
  return deals.filter((d) => dealMatchesOwnerFilter(d, filter, ctx));
}

/**
 * Opções do filtro: Todos, Meus negócios, cada usuário do sistema (RBAC ativos), proprietários que
 * aparecem nos negócios mas não são usuários (ex.: responsáveis inativos do HubSpot), e Sem proprietário.
 */
export function buildOwnerFilterOptions(opts: {
  users?: OwnerUserRef[];
  deals?: DealOwnerRef[];
  currentUser?: OwnerUserRef | null;
}): OwnerFilterOption[] {
  const users = (opts.users || []).filter((u) => u && String(u.name || '').trim());
  const out: OwnerFilterOption[] = [
    { value: OWNER_FILTER_ALL, label: 'Todos' },
    { value: OWNER_FILTER_MINE, label: 'Meus negócios' },
  ];
  const seenNames: string[] = [];
  const seenIds = new Set<string>();
  const sortedUsers = users
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base' }));
  for (const u of sortedUsers) {
    const id = cleanId(u.id);
    if (id && seenIds.has(id)) continue;
    if (id) seenIds.add(id);
    seenNames.push(u.name);
    out.push({ value: id ? OWNER_ID_PREFIX + u.id : OWNER_NAME_PREFIX + u.name, label: u.name.trim() });
  }
  const me = opts.currentUser;
  if (me && String(me.name || '').trim() && !seenIds.has(cleanId(me.id)) && !seenNames.some((n) => ownerNamesMatch(n, me.name))) {
    seenNames.push(me.name);
    out.push({ value: cleanId(me.id) ? OWNER_ID_PREFIX + me.id : OWNER_NAME_PREFIX + me.name, label: me.name.trim() });
  }
  const extra: string[] = [];
  for (const d of opts.deals || []) {
    const name = String(d.ownerName || '').trim();
    if (name) {
      if (seenNames.some((n) => ownerNamesMatch(n, name)) || extra.some((n) => ownerNamesMatch(n, name))) continue;
      extra.push(name);
      continue;
    }
    const id = String(d.ownerId || '').trim();
    if (!id || seenIds.has(cleanId(id))) continue;
    const u = users.find((x) => userIds(x).includes(cleanId(id)));
    if (u) continue;
    if (me && userIds(me).includes(cleanId(id))) continue;
    if (!extra.includes(OWNER_ID_PREFIX + id)) extra.push(OWNER_ID_PREFIX + id);
  }
  extra.sort((a, b) => a.localeCompare(b, 'pt-BR', { sensitivity: 'base' }));
  for (const e of extra) {
    if (e.startsWith(OWNER_ID_PREFIX)) out.push({ value: e, label: e.slice(OWNER_ID_PREFIX.length) });
    else out.push({ value: OWNER_NAME_PREFIX + e, label: e });
  }
  out.push({ value: OWNER_FILTER_NONE, label: 'Sem proprietário' });
  return out;
}

/** Valor salvo é aceito se for uma das opções conhecidas ou um proprietário por nome/id. */
export function sanitizeOwnerFilterValue(raw: unknown): string {
  const v = String(raw ?? '').trim();
  if (!v) return OWNER_FILTER_ALL;
  if (v.length > 200) return OWNER_FILTER_ALL;
  return v;
}

export function ownerFilterLabel(filter: string, options: OwnerFilterOption[]): string {
  const hit = options.find((o) => o.value === filter);
  if (hit) return hit.label;
  if (filter.startsWith(OWNER_NAME_PREFIX)) return filter.slice(OWNER_NAME_PREFIX.length);
  if (filter.startsWith(OWNER_ID_PREFIX)) return filter.slice(OWNER_ID_PREFIX.length);
  return filter;
}

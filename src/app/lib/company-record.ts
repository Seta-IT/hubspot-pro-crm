// ============================================================================
// STI-hub — página da empresa e lista de empresas (estilo HubSpot): regras puras.
// Rota (?tela=CRM_COMPANY_RECORD&empresa=<id>), contatos/negócios associados, campos
// "Sobre essa Empresa", consulta da lista (visões, busca, filtros, ordenação, paginação
// no servidor) e exportação CSV. Usado pela página, pela lista e pelas rotas
// GET /api/companies/:id/record e GET /api/companies/list.
// Mesmo modelo de contact-record.ts (id, linha do tempo e cards vêm de lá; nada duplicado).
// ============================================================================
import { readAssocIds } from './association-panel';
import { companyDomainHref, companyPhoneRaw, contactDisplayName } from './assoc-record-card';
import { sanitizeContactRecordId } from './contact-record';
import { ASSISTENTE_PERGUNTAR_EVENT } from './assistente-chat-texto';
import { FREE_EMAIL_PROVIDERS } from '../../modules/data-health/validators';
import { getCompanyBase, parseCompanyBaseFilter, type CompanyBase, type CompanyBaseFilter } from '../../modules/crm-base/company-base';

// ----------------------------------------------------------------------------
// Rota
// ----------------------------------------------------------------------------
export const COMPANY_RECORD_TELA = 'CRM_COMPANY_RECORD';
export const COMPANY_RECORD_QUERY_PARAM = 'empresa';

/** Mesma regra de id do contato (uma implementação só). */
export const sanitizeCompanyRecordId = sanitizeContactRecordId;

export function buildCompanyRecordHref(companyId: string): string {
  const id = sanitizeCompanyRecordId(companyId);
  if (!id) return '/?tela=CRM_COMPANIES';
  const params = new URLSearchParams();
  params.set('tela', COMPANY_RECORD_TELA);
  params.set(COMPANY_RECORD_QUERY_PARAM, id);
  return `/?${params.toString()}`;
}

/** Lê ?empresa=<id> (com ou sem ?tela=CRM_COMPANY_RECORD). Id inválido => null. */
export function parseCompanyRecordDeepLink(search: string): string | null {
  const params = new URLSearchParams(String(search || '').replace(/^\?/, ''));
  const tela = String(params.get('tela') || '').trim().toUpperCase();
  const id = sanitizeCompanyRecordId(params.get(COMPANY_RECORD_QUERY_PARAM));
  if (!id) return null;
  if (tela && tela !== COMPANY_RECORD_TELA) return null;
  return id;
}

// ----------------------------------------------------------------------------
// Associações
// ----------------------------------------------------------------------------
type ContactAssocLike = { id: string; companyId?: string | null; customProperties?: Record<string, unknown> | null };
type DealAssocLike = { id: string; companyId?: string | null; customProperties?: Record<string, unknown> | null };

/** Contatos da empresa: empresa principal do contato (Principal) ou associada (associatedCompanyIds). */
export function contactsForCompany<C extends ContactAssocLike>(companyId: string, contacts: C[]): Array<{ contact: C; primary: boolean }> {
  const out: Array<{ contact: C; primary: boolean }> = [];
  for (const c of contacts) {
    if (c.companyId === companyId) out.push({ contact: c, primary: true });
    else if (readAssocIds(c.customProperties, 'companies').includes(companyId)) out.push({ contact: c, primary: false });
  }
  return out;
}

/** Negócios da empresa: empresa principal do negócio ou associada (associatedCompanyIds). */
export function dealsForCompany<D extends DealAssocLike>(companyId: string, deals: D[]): D[] {
  return deals.filter((d) => d.companyId === companyId || readAssocIds(d.customProperties, 'companies').includes(companyId));
}

/**
 * Associa contatos à empresa pelo PATCH /api/contacts/:id: contato sem empresa principal
 * ganha companyId; com outra empresa principal, a empresa entra em associatedCompanyIds.
 */
export function buildCompanyContactAssociationPatch(
  contact: ContactAssocLike,
  companyId: string
): Record<string, unknown> {
  if (!contact.companyId) return { companyId };
  if (contact.companyId === companyId) return {};
  const cp = { ...(contact.customProperties || {}) } as Record<string, unknown>;
  cp.associatedCompanyIds = Array.from(new Set([...readAssocIds(cp, 'companies'), companyId]));
  return { customProperties: cp };
}

// ----------------------------------------------------------------------------
// Contatos sugeridos pelo domínio e cadastros duplicados (18/12)
// Muitos contatos vieram do HubSpot presos a uma empresa secundária (sem CNPJ) ou
// sem empresa, enquanto a empresa do ERP (principal) ficava vazia. A página da
// empresa sugere esses contatos (mesmo domínio de e-mail) e os cadastros duplicados.
// ----------------------------------------------------------------------------
/** Domínios que não identificam uma empresa: provedores gratuitos e a própria Seta. */
const NON_COMPANY_DOMAINS = new Set(['setatelecom.com.br', 'seta.com.br', 'gov.br']);

export function emailDomain(email: string | null | undefined): string {
  const m = String(email || '').trim().toLowerCase().match(/@([a-z0-9.-]+\.[a-z]{2,})$/);
  return m ? m[1] : '';
}

export function isCompanyIdentifyingDomain(domain: string): boolean {
  const d = String(domain || '').trim().toLowerCase();
  return Boolean(d) && !FREE_EMAIL_PROVIDERS.has(d) && !NON_COMPANY_DOMAINS.has(d);
}

function normalizeDomain(raw: unknown): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/[/?#].*$/, '');
}

/** Domínios da empresa: campo domínio + domínio dos e-mails cadastrados (comercial, NF-e...). */
export function companyEmailDomains(c: { domain?: string | null; customProperties?: Record<string, unknown> | null }): string[] {
  const out = new Set<string>();
  const d = normalizeDomain(c.domain);
  if (isCompanyIdentifyingDomain(d)) out.add(d);
  for (const k of EMAIL_KEYS) {
    for (const part of companyProp(c, k).split(/[;,\s]+/)) {
      const ed = emailDomain(part);
      if (isCompanyIdentifyingDomain(ed)) out.add(ed);
    }
  }
  return [...out];
}

type SuggestCompanyLike = { id: string; name: string; cnpj?: string | null; domain?: string | null; customProperties?: Record<string, unknown> | null };
type SuggestContactLike = ContactAssocLike & { email?: string | null };

export interface CompanyContactSuggestion<C> {
  contact: C;
  /** Empresa principal atual do contato (null = sem empresa). */
  currentCompany: { id: string; name: string; base: CompanyBase; hasCnpj: boolean } | null;
}

/**
 * Contatos com e-mail do mesmo domínio da empresa que ainda não estão ligados a ela.
 * Ordem: sem empresa, depois em empresa secundária sem CNPJ, depois os demais.
 */
export function suggestContactsForCompany<C extends SuggestContactLike>(
  company: SuggestCompanyLike,
  contacts: C[],
  companyById: (id: string) => SuggestCompanyLike | undefined,
  limit = 30
): CompanyContactSuggestion<C>[] {
  const domains = new Set(companyEmailDomains(company));
  if (!domains.size) return [];
  const rank = (s: CompanyContactSuggestion<C>): number =>
    !s.currentCompany ? 0 : s.currentCompany.base === 'SECUNDARIA' && !s.currentCompany.hasCnpj ? 1 : 2;
  const out: CompanyContactSuggestion<C>[] = [];
  for (const c of contacts) {
    if (c.companyId === company.id) continue;
    if (readAssocIds(c.customProperties, 'companies').includes(company.id)) continue;
    const d = emailDomain(c.email);
    if (!d || !domains.has(d)) continue;
    const cur = c.companyId ? companyById(c.companyId) : undefined;
    out.push({
      contact: c,
      currentCompany: cur
        ? { id: cur.id, name: cur.name, base: getCompanyBase(cur), hasCnpj: Boolean(String(cur.cnpj || '').replace(/\D/g, '')) }
        : null,
    });
  }
  out.sort((a, b) => rank(a) - rank(b));
  return out.slice(0, limit);
}

export interface CompanyDuplicateHint {
  id: string;
  name: string;
  contactsCount: number;
}

/**
 * Cadastros secundários sem CNPJ que parecem a mesma empresa (mesmo domínio ou já
 * apontados como possível duplicata). Só para empresa principal (ligada ao ERP):
 * na unificação fica sempre a empresa do ERP.
 */
export function duplicateCompaniesForCompany(
  company: SuggestCompanyLike,
  companies: SuggestCompanyLike[],
  contacts: ContactAssocLike[]
): CompanyDuplicateHint[] {
  if (getCompanyBase(company) !== 'PRINCIPAL') return [];
  const domains = new Set(companyEmailDomains(company));
  const hits: SuggestCompanyLike[] = [];
  for (const other of companies) {
    if (other.id === company.id) continue;
    if (String(other.cnpj || '').replace(/\D/g, '')) continue;
    if (getCompanyBase(other) !== 'SECUNDARIA') continue;
    const od = normalizeDomain(other.domain);
    const flagged = Array.isArray(other.customProperties?.possibleDuplicates)
      ? (other.customProperties!.possibleDuplicates as Array<{ companyId?: unknown }>).some((x) => x && x.companyId === company.id)
      : false;
    if (flagged || (od && domains.has(od))) hits.push(other);
  }
  if (!hits.length) return [];
  const counts = new Map<string, number>();
  const ids = new Set(hits.map((h) => h.id));
  for (const c of contacts) if (c.companyId && ids.has(c.companyId)) counts.set(c.companyId, (counts.get(c.companyId) || 0) + 1);
  return hits.map((h) => ({ id: h.id, name: h.name, contactsCount: counts.get(h.id) || 0 }));
}

/**
 * Vincular um contato sugerido: sem empresa, ou preso a uma secundária sem CNPJ quando
 * esta é a principal => esta vira a empresa do contato (a antiga fica associada).
 * Nos demais casos só associa (não troca a empresa principal de ninguém).
 */
export function buildSuggestedContactLinkPatch(
  contact: ContactAssocLike,
  target: SuggestCompanyLike,
  current: { base: CompanyBase; hasCnpj: boolean } | null
): Record<string, unknown> {
  if (!contact.companyId) return { companyId: target.id };
  if (contact.companyId === target.id) return {};
  if (current && current.base === 'SECUNDARIA' && !current.hasCnpj && getCompanyBase(target) === 'PRINCIPAL') {
    const cp = { ...(contact.customProperties || {}) } as Record<string, unknown>;
    cp.associatedCompanyIds = Array.from(new Set([...readAssocIds(cp, 'companies').filter((x) => x !== target.id), contact.companyId]));
    return { companyId: target.id, customProperties: cp };
  }
  return buildCompanyContactAssociationPatch(contact, target.id);
}

// ----------------------------------------------------------------------------
// Campos da empresa
// ----------------------------------------------------------------------------
export type CompanyFieldLike = {
  id: string;
  name: string;
  domain?: string | null;
  cnpj?: string | null;
  industry?: string | null;
  size?: string | null;
  city?: string | null;
  state?: string | null;
  icpTier?: string | null;
  isTargetAccount?: boolean;
  ownerName?: string | null;
  createdAt?: string | null;
  lastActivityAt?: string | null;
  customProperties?: Record<string, unknown> | null;
};

export function companyProp(c: { customProperties?: Record<string, unknown> | null } | null | undefined, key: string): string {
  const v = c?.customProperties?.[key];
  if (v === null || v === undefined) return '';
  if (Array.isArray(v)) return v.map((x) => String(x)).filter(Boolean).join(', ');
  if (typeof v === 'object') return '';
  return String(v).trim();
}

const EMAIL_KEYS = ['emailComercial', 'email', 'emailPrincipal', 'emailFinanceiroNfe'] as const;
const WEBSITE_KEYS = ['website', 'site', 'websiteUrl'] as const;

export function companyPrimaryEmail(c: CompanyFieldLike): string {
  for (const k of EMAIL_KEYS) {
    const v = companyProp(c, k).split(/[;,\s]+/)[0] || '';
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return v.toLowerCase();
  }
  return '';
}

export function companyPhone(c: CompanyFieldLike): string {
  return companyPhoneRaw({ id: c.id, name: c.name, domain: c.domain, customProperties: c.customProperties || null });
}

/** Endereço em uma linha: rua, número, complemento, bairro — cidade/UF. */
export function companyAddress(c: CompanyFieldLike): string {
  const street = [companyProp(c, 'street'), companyProp(c, 'number')].filter(Boolean).join(', ');
  const first = [street, companyProp(c, 'complement'), companyProp(c, 'neighborhood')].filter(Boolean).join(' - ');
  const city = [c.city || companyProp(c, 'city'), c.state || companyProp(c, 'state')].filter(Boolean).join('/');
  return [first, city].filter(Boolean).join(' — ');
}

/** URL do site: propriedade própria ou o domínio (sempre http/https). */
export function companyWebsite(c: CompanyFieldLike): string | null {
  for (const k of WEBSITE_KEYS) {
    const v = companyProp(c, k);
    if (/^https?:\/\/[^\s]+$/i.test(v)) return v;
    if (v && /^[a-z0-9.-]+\.[a-z]{2,}(\/\S*)?$/i.test(v)) return `https://${v}`;
  }
  const href = companyDomainHref({ id: c.id, name: c.name, domain: c.domain });
  return href && /^https?:\/\/[a-z0-9.-]+\.[a-z]{2,}(\/\S*)?$/i.test(href) ? href : null;
}

export function companyOwner(c: CompanyFieldLike): string {
  return String(c.ownerName || companyProp(c, 'ownerName') || companyProp(c, 'accountExecutive') || '').trim();
}

export const ICP_LABEL: Record<string, string> = { TIER_1: 'Tier 1', TIER_2: 'Tier 2', TIER_3: 'Tier 3' };

export function companyIcpLabel(c: CompanyFieldLike): string {
  const t = ICP_LABEL[String(c.icpTier || '')] || '';
  if (c.isTargetAccount) return t ? `${t} · Conta alvo` : 'Conta alvo';
  return t;
}

/** Status do lead da empresa: propriedade própria ou o do contato principal. */
export function companyLeadStatus(c: CompanyFieldLike, primaryContact?: { leadStatus?: string | null } | null): string {
  return companyProp(c, 'leadStatus') || companyProp(c, 'hs_lead_status') || String(primaryContact?.leadStatus || '');
}

export function companyInitials(name: string | null | undefined): string {
  const words = String(name || '').trim().split(/\s+/).filter(Boolean);
  const s = words.length > 1 ? `${words[0][0]}${words[1][0]}` : String(words[0] || 'E').slice(0, 2);
  return s.toUpperCase();
}

// ----------------------------------------------------------------------------
// Lista de empresas: consulta (visões, busca, filtros, ordenação, paginação)
// ----------------------------------------------------------------------------
export type CompanyListView = 'ALL' | 'MINE';
export type CompanyListSort = 'name' | 'createdAt' | 'lastActivityAt' | 'contacts';
export type CompanyDateRange = 'ANY' | '7' | '30' | '90' | '365' | 'NONE';
export const COMPANY_LIST_PAGE_SIZES = [25, 50, 100] as const;
export const COMPANY_LIST_EXPORT_MAX = 5000;

export interface CompanyListQuery {
  view: CompanyListView;
  q: string;
  owner: string;
  created: CompanyDateRange;
  activity: CompanyDateRange;
  leadStatus: string;
  industry: string;
  state: string;
  icp: string;
  /** Base principal (ligada ao ERP) / secundária / todas (15/12/2026). */
  base: CompanyBaseFilter;
  sort: CompanyListSort;
  dir: 'asc' | 'desc';
  page: number;
  perPage: number;
}

const RANGES: CompanyDateRange[] = ['ANY', '7', '30', '90', '365', 'NONE'];
const SORTS: CompanyListSort[] = ['name', 'createdAt', 'lastActivityAt', 'contacts'];

function cleanToken(v: unknown, max = 80): string {
  const s = String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return s.slice(0, max);
}

/** Lê e limpa a query da lista (valores fora do domínio caem no padrão). */
export function parseCompanyListQuery(raw: Record<string, string | undefined>): CompanyListQuery {
  const view = String(raw.view || '').toUpperCase() === 'MINE' ? 'MINE' : 'ALL';
  const created = RANGES.includes(raw.created as CompanyDateRange) ? (raw.created as CompanyDateRange) : 'ANY';
  const activity = RANGES.includes(raw.activity as CompanyDateRange) ? (raw.activity as CompanyDateRange) : 'ANY';
  const sort = SORTS.includes(raw.sort as CompanyListSort) ? (raw.sort as CompanyListSort) : 'name';
  const dir = raw.dir === 'desc' ? 'desc' : raw.dir === 'asc' ? 'asc' : sort === 'name' ? 'asc' : 'desc';
  const per = Number(raw.perPage);
  const perPage = (COMPANY_LIST_PAGE_SIZES as readonly number[]).includes(per) ? per : 25;
  const pageNum = Math.floor(Number(raw.page));
  const page = Number.isFinite(pageNum) && pageNum >= 1 ? Math.min(pageNum, 100000) : 1;
  const icp = ['TIER_1', 'TIER_2', 'TIER_3', 'TARGET', 'NONE'].includes(String(raw.icp)) ? String(raw.icp) : '';
  return {
    view,
    q: cleanToken(raw.q ?? raw.search, 200),
    owner: cleanToken(raw.owner),
    created,
    activity,
    leadStatus: cleanToken(raw.leadStatus, 40),
    industry: cleanToken(raw.industry),
    state: cleanToken(raw.state, 40),
    icp,
    base: parseCompanyBaseFilter(raw.base),
    sort,
    dir,
    page,
    perPage,
  };
}

/** Querystring da lista (só o que difere do padrão). */
export function companyListQueryString(q: Partial<CompanyListQuery>): string {
  const p = new URLSearchParams();
  const def = parseCompanyListQuery({});
  for (const [k, v] of Object.entries(q)) {
    if (v === undefined || v === null || v === '') continue;
    if ((def as unknown as Record<string, unknown>)[k] === v) continue;
    p.set(k, String(v));
  }
  return p.toString();
}

export function normalizeSearch(v: unknown): string {
  return String(v ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export interface CompanyListRow {
  id: string;
  name: string;
  domain: string;
  domainHref: string | null;
  email: string;
  industry: string;
  notes: string;
  phone: string;
  address: string;
  icpTier: string;
  icpLabel: string;
  website: string | null;
  parentCompany: { id: string; name: string } | null;
  contactsCount: number;
  primaryContact: { id: string; name: string } | null;
  dealsCount: number;
  ownerName: string;
  leadStatus: string;
  cnpj: string;
  city: string;
  state: string;
  createdAt: string | null;
  lastActivityAt: string | null;
  /** Base principal (ligada ao ERP) ou secundária; sempre preenchida pelo servidor. */
  base?: CompanyBase;
}

export interface CompanyListFacets {
  owners: string[];
  industries: string[];
  leadStatuses: string[];
  states: string[];
}

export interface CompanyListResult {
  rows: CompanyListRow[];
  total: number;
  page: number;
  perPage: number;
  pages: number;
  view: CompanyListView;
  facets: CompanyListFacets;
}

type ListContact = ContactAssocLike & { firstName?: string | null; lastName?: string | null; email?: string | null; leadStatus?: string | null; createdAt?: string | null };

function timeOf(iso: string | null | undefined): number {
  const t = new Date(String(iso || '')).getTime();
  return Number.isNaN(t) ? NaN : t;
}

function inRange(iso: string | null | undefined, range: CompanyDateRange, now: number): boolean {
  if (range === 'ANY') return true;
  const t = timeOf(iso);
  if (range === 'NONE') return Number.isNaN(t);
  if (Number.isNaN(t)) return false;
  return t >= now - Number(range) * 86_400_000;
}

/**
 * Monta a página da lista no servidor. `visible` = carteira (null = sem restrição); `mine` =
 * empresas do usuário ("Minhas empresas"). Contato principal só aparece se `canSeeContact`.
 */
export function buildCompanyListPage<C extends CompanyFieldLike>(input: {
  companies: C[];
  contacts: ListContact[];
  deals: DealAssocLike[];
  visible: Set<string> | null;
  mine: Set<string>;
  myName?: string | null;
  query: CompanyListQuery;
  canSeeContact?: (contactId: string) => boolean;
  /** Negócio visível ao usuário (permissão + carteira); padrão: todos. */
  canSeeDeal?: (dealId: string) => boolean;
  now?: Date;
  maxRows?: number;
}): CompanyListResult {
  const { query } = input;
  const now = (input.now || new Date()).getTime();
  const canSeeContact = input.canSeeContact || (() => true);
  const canSeeDeal = input.canSeeDeal || (() => true);
  const myName = normalizeSearch(input.myName);
  const base = input.visible ? input.companies.filter((c) => input.visible!.has(c.id)) : input.companies.slice();
  const byId = new Map(input.companies.map((c) => [c.id, c]));

  // Contatos e negócios por empresa em um passe.
  const contactsBy = new Map<string, ListContact[]>();
  for (const c of input.contacts) {
    const ids = new Set<string>([...(c.companyId ? [c.companyId] : []), ...readAssocIds(c.customProperties, 'companies')]);
    for (const id of ids) {
      const arr = contactsBy.get(id) || [];
      if (c.companyId === id) arr.unshift(c);
      else arr.push(c);
      contactsBy.set(id, arr);
    }
  }
  const dealsBy = new Map<string, number>();
  for (const d of input.deals) {
    if (!canSeeDeal(d.id)) continue;
    const ids = new Set<string>([...(d.companyId ? [d.companyId] : []), ...readAssocIds(d.customProperties, 'companies')]);
    for (const id of ids) dealsBy.set(id, (dealsBy.get(id) || 0) + 1);
  }

  const toRow = (c: C): CompanyListRow => {
    const cs = contactsBy.get(c.id) || [];
    // Só conta/mostra contato que o usuário enxerga (permissão + carteira): sem vazar a quantidade de outros donos.
    const visibleCs = cs.filter((x) => canSeeContact(x.id));
    const first = visibleCs[0] || null;
    const parentId = companyProp(c, 'parentCompanyId');
    const parent = parentId && parentId !== c.id ? byId.get(parentId) : undefined;
    const parentVisible = parent && (!input.visible || input.visible.has(parent.id));
    return {
      id: c.id,
      name: String(c.name || ''),
      domain: String(c.domain || ''),
      domainHref: companyDomainHref({ id: c.id, name: c.name, domain: c.domain }),
      email: companyPrimaryEmail(c),
      industry: String(c.industry || ''),
      notes: companyProp(c, 'notes').slice(0, 280),
      phone: companyPhone(c),
      address: companyAddress(c),
      icpTier: String(c.icpTier || ''),
      icpLabel: companyIcpLabel(c),
      website: companyWebsite(c),
      parentCompany: parentVisible ? { id: parent!.id, name: parent!.name } : companyProp(c, 'parentCompanyName') ? { id: '', name: companyProp(c, 'parentCompanyName') } : null,
      contactsCount: visibleCs.length,
      primaryContact: first ? { id: first.id, name: contactDisplayName(first as never) } : null,
      dealsCount: dealsBy.get(c.id) || 0,
      ownerName: companyOwner(c),
      leadStatus: companyLeadStatus(c, first),
      cnpj: String(c.cnpj || ''),
      city: String(c.city || ''),
      state: String(c.state || ''),
      createdAt: c.createdAt || null,
      lastActivityAt: c.lastActivityAt || null,
      base: getCompanyBase(c as unknown as { id: string; cnpj?: string | null; customProperties?: Record<string, unknown> | null }),
    };
  };

  const facets: CompanyListFacets = { owners: [], industries: [], leadStatuses: [], states: [] };
  const fo = new Set<string>();
  const fi = new Set<string>();
  const fl = new Set<string>();
  const fs = new Set<string>();
  const rowsAll = base.map(toRow);
  for (const r of rowsAll) {
    if (r.ownerName) fo.add(r.ownerName);
    if (r.industry) fi.add(r.industry);
    if (r.leadStatus) fl.add(r.leadStatus);
    if (r.state) fs.add(r.state.toUpperCase());
  }
  const sortPt = (a: string, b: string) => a.localeCompare(b, 'pt-BR');
  facets.owners = Array.from(fo).sort(sortPt);
  facets.industries = Array.from(fi).sort(sortPt);
  facets.leadStatuses = Array.from(fl).sort(sortPt);
  facets.states = Array.from(fs).sort(sortPt);

  const q = normalizeSearch(query.q);
  const qDigits = query.q.replace(/\D+/g, '');
  const owner = normalizeSearch(query.owner);
  const industry = normalizeSearch(query.industry);
  const state = normalizeSearch(query.state);

  const filtered = rowsAll.filter((r) => {
    if (query.view === 'MINE' && !input.mine.has(r.id) && !(myName && normalizeSearch(r.ownerName) === myName)) return false;
    if (owner && normalizeSearch(r.ownerName) !== owner) return false;
    if (industry && normalizeSearch(r.industry) !== industry) return false;
    if (state && normalizeSearch(r.state) !== state) return false;
    if (query.leadStatus && r.leadStatus !== query.leadStatus) return false;
    if (query.icp === 'TARGET' && !r.icpLabel.includes('Conta alvo')) return false;
    if (query.icp === 'NONE' && r.icpTier) return false;
    if (query.icp && query.icp.startsWith('TIER_') && r.icpTier !== query.icp) return false;
    if (query.base && query.base !== 'TODAS' && r.base !== query.base) return false;
    if (!inRange(r.createdAt, query.created, now)) return false;
    if (!inRange(r.lastActivityAt, query.activity, now)) return false;
    if (q) {
      const hay = normalizeSearch(`${r.name} ${r.domain} ${r.email} ${r.industry} ${r.city} ${r.state} ${r.cnpj} ${r.ownerName}`);
      const cnpjDigits = r.cnpj.replace(/\D+/g, '');
      if (!hay.includes(q) && !(qDigits.length >= 3 && cnpjDigits.includes(qDigits))) return false;
    }
    return true;
  });

  const dir = query.dir === 'desc' ? -1 : 1;
  filtered.sort((a, b) => {
    let cmp = 0;
    if (query.sort === 'name') cmp = a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base' });
    else if (query.sort === 'contacts') cmp = a.contactsCount - b.contactsCount;
    else {
      const ta = timeOf(query.sort === 'createdAt' ? a.createdAt : a.lastActivityAt);
      const tb = timeOf(query.sort === 'createdAt' ? b.createdAt : b.lastActivityAt);
      // Sem data vai sempre para o fim.
      if (Number.isNaN(ta) && Number.isNaN(tb)) cmp = 0;
      else if (Number.isNaN(ta)) return 1;
      else if (Number.isNaN(tb)) return -1;
      else cmp = ta - tb;
    }
    if (cmp === 0) cmp = a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base' }) || a.id.localeCompare(b.id);
    return cmp * dir;
  });

  const total = filtered.length;
  const perPage = input.maxRows || query.perPage;
  const pages = Math.max(1, Math.ceil(total / perPage));
  const page = input.maxRows ? 1 : Math.min(query.page, pages);
  const rows = filtered.slice((page - 1) * perPage, page * perPage);
  return { rows, total, page, perPage, pages, view: query.view, facets };
}

/** Páginas do rodapé: 1 2 3 … N (com a atual no meio). */
export function paginationItems(page: number, pages: number): Array<number | '…'> {
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
  const set = new Set<number>([1, 2, pages, page - 1, page, page + 1].filter((n) => n >= 1 && n <= pages));
  if (page <= 3) [3, 4].forEach((n) => set.add(n));
  if (page >= pages - 2) [pages - 2, pages - 1].forEach((n) => set.add(n));
  const sorted = Array.from(set).sort((a, b) => a - b);
  const out: Array<number | '…'> = [];
  sorted.forEach((n, i) => {
    if (i > 0 && n - sorted[i - 1] > 1) out.push('…');
    out.push(n);
  });
  return out;
}

export function formatCompanyCount(total: number): string {
  return `${new Intl.NumberFormat('pt-BR').format(total)} ${total === 1 ? 'empresa' : 'empresas'}`;
}

// ----------------------------------------------------------------------------
// Exportação CSV (com proteção contra injeção de fórmula)
// ----------------------------------------------------------------------------
export const COMPANY_CSV_COLUMNS: Array<{ key: keyof CompanyListRow | 'contacts' | 'parent'; label: string }> = [
  { key: 'name', label: 'Nome da empresa' },
  { key: 'cnpj', label: 'CNPJ' },
  { key: 'domain', label: 'Nome de domínio' },
  { key: 'email', label: 'E-mail principal' },
  { key: 'industry', label: 'Setor' },
  { key: 'phone', label: 'Número de telefone' },
  { key: 'address', label: 'Endereço' },
  { key: 'icpLabel', label: 'ICP' },
  { key: 'website', label: 'URL do site' },
  { key: 'parent', label: 'Empresa principal' },
  { key: 'contacts', label: 'Contatos' },
  { key: 'ownerName', label: 'Proprietário da empresa' },
  { key: 'leadStatus', label: 'Status do lead' },
  { key: 'createdAt', label: 'Data de criação' },
  { key: 'lastActivityAt', label: 'Data da última atividade' },
  { key: 'notes', label: 'Notas' },
];

export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v);
  s = s.replace(/\r?\n|\r/g, ' ');
  // Célula que começa com = + - @ (ou tab/CR) vira texto no Excel/Sheets.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[";,]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
}

/** LGPD: CPF (pessoa física no campo de documento) sai mascarado no CSV (***.123.456-**); CNPJ segue completo. */
export function maskCpfForExport(doc: string): string {
  const digits = String(doc || '').replace(/\D+/g, '');
  if (digits.length !== 11) return String(doc || '');
  return `***.${digits.slice(3, 6)}.${digits.slice(6, 9)}-**`;
}

export function companyListCsv(rows: CompanyListRow[]): string {
  const head = COMPANY_CSV_COLUMNS.map((c) => csvCell(c.label)).join(';');
  const lines = rows.map((r) =>
    COMPANY_CSV_COLUMNS.map((c) => {
      if (c.key === 'contacts') return csvCell(r.primaryContact ? (r.contactsCount > 1 ? `${r.primaryContact.name} (+${r.contactsCount - 1})` : r.primaryContact.name) : r.contactsCount ? `${r.contactsCount} registros` : '');
      if (c.key === 'parent') return csvCell(r.parentCompany?.name || '');
      if (c.key === 'cnpj') return csvCell(maskCpfForExport(r.cnpj));
      return csvCell((r as unknown as Record<string, unknown>)[c.key]);
    }).join(';')
  );
  return `\ufeff${[head, ...lines].join('\r\n')}\r\n`;
}

// ----------------------------------------------------------------------------
// Barra "Faça qualquer pergunta": contexto do registro para o assistente de IA
// ----------------------------------------------------------------------------
export { ASSISTENTE_PERGUNTAR_EVENT };
export const ASK_AI_MAX_CHARS = 1500;

export type AskAiContext =
  | { kind: 'company'; id: string; name: string }
  | { kind: 'company_list'; total: number; filters: string[] };

/** Texto que vai ao assistente: contexto curto + a pergunta (limite do chat: 2000). */
export function buildAskAiMessage(ctx: AskAiContext, question: string): string {
  const q = String(question || '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, ASK_AI_MAX_CHARS);
  if (!q) return '';
  const name = (s: string) => String(s ?? '').replace(/[\r\n"\[\]<>`]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, 120);
  const prefix =
    ctx.kind === 'company'
      ? `[Contexto: ficha da empresa "${name(ctx.name)}" (id ${sanitizeCompanyRecordId(ctx.id) || '-'}) no CRM]`
      : `[Contexto: lista de empresas do CRM, ${ctx.total} resultado(s)${ctx.filters.length ? `; filtros: ${ctx.filters.map(name).join(', ').slice(0, 200)}` : ''}]`;
  return `${prefix}\n${q}`;
}

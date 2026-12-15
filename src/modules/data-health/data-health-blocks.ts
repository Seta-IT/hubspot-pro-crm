// ============================================================================
// Data Health em blocos de 500 (Marcéllo, 15/12/2026: "podemos carregar em blocos de 500").
//
// Listas do Data Health do CRM paginadas no servidor (limit + cursor), com linhas enxutas:
//   GET /api/data-health/records?kind=<kind>&limit=500&cursor=<n>
//   GET /api/data-health/records/counts
// A tela nunca monta a lista inteira de uma vez nem calcula pares no navegador.
// ============================================================================
import type { Company, Contact } from '../../db/types';
import { detectProtectedBranchCompanies, type ProtectedBranchPair } from './deduplication';

export const DATA_HEALTH_BLOCK_SIZE = 500;
export const DATA_HEALTH_INCOMPLETE_THRESHOLD = 65;

export const DATA_HEALTH_RECORD_KINDS = ['INCOMPLETE_CONTACTS', 'INCOMPLETE_COMPANIES', 'INVALID_CONTACTS', 'PROTECTED_BRANCHES'] as const;
export type DataHealthRecordKind = (typeof DATA_HEALTH_RECORD_KINDS)[number];

export function isDataHealthRecordKind(v: unknown): v is DataHealthRecordKind {
  return typeof v === 'string' && (DATA_HEALTH_RECORD_KINDS as readonly string[]).includes(v);
}

/** Bloco: padrão 500, teto 500. */
export function dataHealthBlockLimit(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') return DATA_HEALTH_BLOCK_SIZE;
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n) || n < 1) return DATA_HEALTH_BLOCK_SIZE;
  return Math.min(DATA_HEALTH_BLOCK_SIZE, n);
}

/** Cursor = posição (inteiro >= 0, em texto). Inválido => null (a rota responde 400). */
export function decodeDataHealthCursor(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return 0;
  const s = String(raw);
  if (!/^\d{1,9}$/.test(s)) return null;
  return Number(s);
}

export interface DataHealthBlock<T> {
  data: T[];
  total: number;
  limit: number;
  cursor: string;
  nextCursor: string | null;
  hasMore: boolean;
}

export function dataHealthBlock<T>(items: T[], limit: number, start: number): DataHealthBlock<T> {
  const data = items.slice(start, start + limit);
  const end = start + data.length;
  const hasMore = end < items.length;
  return { data, total: items.length, limit, cursor: String(start), nextCursor: hasMore ? String(end) : null, hasMore };
}

export interface DhContactRow {
  id: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  jobTitle: string | null;
  companyId: string | null;
  completenessScore: number;
  isValidEmail: boolean;
  isValidPhone: boolean;
}

export interface DhCompanyRow {
  id: string;
  name: string;
  domain: string | null;
  cnpj: string | null;
  industry: string | null;
  size: string | null;
  completenessScore: number;
}

export interface DhProtectedRow {
  companyA: { id: string; name: string; cnpj: string | null };
  companyB: { id: string; name: string; cnpj: string | null };
  sharedDomainOrGroup: string;
  reason: string;
}

const str = (v: unknown): string | null => (v === undefined || v === null || v === '' ? null : String(v));

export function dhContactRow(c: Contact): DhContactRow {
  const x = c as unknown as Record<string, unknown>;
  return {
    id: c.id,
    firstName: String(x.firstName ?? ''),
    lastName: String(x.lastName ?? ''),
    email: str(x.email),
    phone: str(x.phone),
    jobTitle: str(x.jobTitle),
    companyId: str(x.companyId),
    completenessScore: Number(x.completenessScore ?? 0),
    isValidEmail: Boolean(x.isValidEmail),
    isValidPhone: Boolean(x.isValidPhone),
  };
}

export function dhCompanyRow(c: Company): DhCompanyRow {
  const x = c as unknown as Record<string, unknown>;
  return {
    id: c.id,
    name: String(x.name ?? ''),
    domain: str(x.domain),
    cnpj: str(x.cnpj),
    industry: str(x.industry),
    size: str(x.size),
    completenessScore: Number(x.completenessScore ?? 0),
  };
}

export function dhProtectedRow(p: ProtectedBranchPair): DhProtectedRow {
  return {
    companyA: { id: p.companyA.id, name: p.companyA.name, cnpj: p.companyA.cnpj ?? null },
    companyB: { id: p.companyB.id, name: p.companyB.name, cnpj: p.companyB.cnpj ?? null },
    sharedDomainOrGroup: p.sharedDomainOrGroup,
    reason: p.reason,
  };
}

export const isIncompleteContact = (c: Contact) => Number(c.completenessScore ?? 0) < DATA_HEALTH_INCOMPLETE_THRESHOLD;
export const isIncompleteCompany = (c: Company) => Number(c.completenessScore ?? 0) < DATA_HEALTH_INCOMPLETE_THRESHOLD;
export const isInvalidContact = (c: Contact) => !c.isValidEmail || Boolean(c.phone && !c.isValidPhone);

/** Ordem estável: menor completude primeiro, depois nome e id. */
function byScoreThenName<T extends { id: string; completenessScore?: number }>(name: (x: T) => string) {
  return (a: T, b: T) =>
    Number(a.completenessScore ?? 0) - Number(b.completenessScore ?? 0) ||
    name(a).localeCompare(name(b), 'pt-BR') ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}
const contactName = (c: Contact) => ((c.firstName || '') + ' ' + (c.lastName || '')).trim();

export function dataHealthCounts(contacts: Contact[], companies: Company[]) {
  let incompleteContacts = 0;
  let invalidContacts = 0;
  for (const c of contacts) {
    if (isIncompleteContact(c)) incompleteContacts++;
    if (isInvalidContact(c)) invalidContacts++;
  }
  let incompleteCompanies = 0;
  for (const c of companies) if (isIncompleteCompany(c)) incompleteCompanies++;
  return { incompleteContacts, incompleteCompanies, invalidContacts };
}

/**
 * Cache dos pares matriz/filial: a conta é O(n²) (~1,9 s com 1.674 empresas). Recalcula só quando
 * muda o conjunto de empresas visíveis (id + updatedAt + CNPJ + nome + domínio).
 */
export class ProtectedBranchCache {
  private hit: { key: string; pairs: ProtectedBranchPair[] } | null = null;
  get(companies: Company[]): ProtectedBranchPair[] {
    const key = companies.map((c) => c.id + '@' + (c.updatedAt || '') + '#' + (c.cnpj || '') + '#' + (c.name || '') + '#' + (c.domain || '')).join('|');
    if (this.hit && this.hit.key === key) return this.hit.pairs;
    const pairs = detectProtectedBranchCompanies(companies);
    this.hit = { key, pairs };
    return pairs;
  }
}

export function dataHealthRecords(
  kind: DataHealthRecordKind,
  input: { contacts: Contact[]; companies: Company[]; protectedPairs: () => ProtectedBranchPair[] },
  limit: number,
  start: number
): DataHealthBlock<DhContactRow | DhCompanyRow | DhProtectedRow> {
  if (kind === 'INCOMPLETE_CONTACTS') {
    const list = input.contacts.filter(isIncompleteContact).sort(byScoreThenName(contactName));
    const b = dataHealthBlock(list, limit, start);
    return { ...b, data: b.data.map(dhContactRow) };
  }
  if (kind === 'INVALID_CONTACTS') {
    const list = input.contacts.filter(isInvalidContact).sort(byScoreThenName(contactName));
    const b = dataHealthBlock(list, limit, start);
    return { ...b, data: b.data.map(dhContactRow) };
  }
  if (kind === 'INCOMPLETE_COMPANIES') {
    const list = input.companies.filter(isIncompleteCompany).sort(byScoreThenName((c: Company) => c.name || ''));
    const b = dataHealthBlock(list, limit, start);
    return { ...b, data: b.data.map(dhCompanyRow) };
  }
  const b = dataHealthBlock(input.protectedPairs(), limit, start);
  return { ...b, data: b.data.map(dhProtectedRow) };
}

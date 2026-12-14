// Dados e regras dos cards de associação (contato, empresa, negócio).
// Uma implementação só, usada nas fichas de Negócio, Contato e Empresa.
import { contactEmailForRead, displayContactEmail } from '../../modules/data-health/invented-contact-email';
import { formatPhoneForDisplay } from './phone-format';

export type AssocContactLike = {
  id: string;
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
  phone?: string | null;
  normalizedPhone?: string | null;
  jobTitle?: string | null;
  companyId?: string | null;
  customProperties?: Record<string, unknown> | null;
};

export type AssocCompanyLike = {
  id: string;
  name: string;
  domain?: string | null;
  customProperties?: Record<string, unknown> | null;
};

export type AssocDealLike = {
  id: string;
  title: string;
  value?: number | null;
  expectedCloseDate?: string | null;
  stageName?: string | null;
  stageId?: string | null;
};

export const PHONE_PROP_KEYS = ['phone', 'telefone', 'mobile', 'mobilePhone', 'whatsappPhone'] as const;

function firstNonEmpty(...values: Array<string | null | undefined>): string {
  for (const v of values) {
    const t = String(v || '').trim();
    if (t) return t;
  }
  return '';
}

function propString(cp: Record<string, unknown> | null | undefined, key: string): string {
  const v = cp?.[key];
  if (v === null || v === undefined) return '';
  return String(v).trim();
}

function phoneFromCustomProperties(cp: Record<string, unknown> | null | undefined): string {
  for (const key of PHONE_PROP_KEYS) {
    const v = propString(cp, key);
    if (v) return v;
  }
  return '';
}

/** Primeiro e-mail real (ignora vazio e o padrão inventado). */
export function firstRealEmail(...values: Array<string | null | undefined>): string {
  for (const v of values) {
    const email = contactEmailForRead(v);
    if (email) return email;
  }
  return '';
}

export function contactDisplayName(c: AssocContactLike): string {
  const name = `${c.firstName || ''} ${c.lastName || ''}`.trim();
  return name || displayContactEmail(c.email);
}

export function contactPhoneRaw(c: AssocContactLike): string {
  return firstNonEmpty(c.phone, c.normalizedPhone, phoneFromCustomProperties(c.customProperties));
}

export function displayContactPhone(c: AssocContactLike): string {
  const raw = contactPhoneRaw(c);
  return raw ? formatPhoneForDisplay(raw) || raw : '--';
}

export function companyPhoneRaw(co: AssocCompanyLike): string {
  return phoneFromCustomProperties(co.customProperties);
}

export function displayCompanyPhone(co: AssocCompanyLike): string {
  const raw = companyPhoneRaw(co);
  return raw ? formatPhoneForDisplay(raw) || raw : '--';
}

export function companyDomain(co: AssocCompanyLike): string {
  return String(co.domain || '').trim();
}

export function companyDomainHref(co: AssocCompanyLike): string | null {
  const d = companyDomain(co);
  if (!d) return null;
  if (/^https?:\/\//i.test(d)) return d;
  return `https://${d}`;
}

export function formatAssocDate(iso: string | null | undefined): string {
  if (!iso) return '--';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--';
  return new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' }).format(d);
}

export function dealStageLabel(d: AssocDealLike): string {
  return String(d.stageName || d.stageId || '').trim() || '--';
}

/**
 * Prefere o registro da lista (geralmente completo) e completa e-mail, telefone
 * e cargo com o fallback quando o outro lado vier vazio ou com e-mail inventado.
 */
export function preferRicherContact<T extends AssocContactLike>(listed: T | undefined, fallback: T | undefined): T | undefined {
  if (!listed) return fallback;
  if (!fallback) return listed;
  return {
    ...fallback,
    ...listed,
    email: firstRealEmail(listed.email, fallback.email) || listed.email || fallback.email || '',
    phone: firstNonEmpty(listed.phone, fallback.phone) || listed.phone || fallback.phone || null,
    normalizedPhone:
      firstNonEmpty(listed.normalizedPhone, fallback.normalizedPhone) ||
      listed.normalizedPhone ||
      fallback.normalizedPhone ||
      null,
    jobTitle: firstNonEmpty(listed.jobTitle, fallback.jobTitle) || listed.jobTitle || fallback.jobTitle || null,
    customProperties: { ...(fallback.customProperties || {}), ...(listed.customProperties || {}) },
  };
}

export function collectAssociatedContacts<T extends AssocContactLike>(input: {
  dealContact?: T | null;
  dealContactId?: string | null;
  dealCompanyId?: string | null;
  extraIds?: string[];
  contacts: T[];
}): T[] {
  const list: T[] = [];
  const seen = new Set<string>();
  const byId = new Map(input.contacts.map((c) => [c.id, c]));
  const push = (c: T | null | undefined) => {
    if (!c || seen.has(c.id)) return;
    const richer = preferRicherContact(byId.get(c.id), c);
    if (!richer) return;
    list.push(richer);
    seen.add(c.id);
  };
  push(input.dealContact || undefined);
  if (input.dealContactId) push(byId.get(input.dealContactId));
  const extra = new Set(input.extraIds || []);
  for (const c of input.contacts) {
    if (seen.has(c.id)) continue;
    if (extra.has(c.id) || (input.dealCompanyId && c.companyId === input.dealCompanyId) || c.id === input.dealContactId) {
      push(c);
    }
  }
  return list;
}

export function collectAssociatedCompanies<T extends AssocCompanyLike & { id: string }>(input: {
  dealCompany?: T | null;
  dealCompanyId?: string | null;
  extraIds?: string[];
  companies: T[];
}): T[] {
  const list: T[] = [];
  const seen = new Set<string>();
  const byId = new Map(input.companies.map((c) => [c.id, c]));
  const push = (c: T | null | undefined) => {
    if (!c || seen.has(c.id)) return;
    list.push(byId.get(c.id) || c);
    seen.add(c.id);
  };
  push(input.dealCompany || undefined);
  if (input.dealCompanyId) push(byId.get(input.dealCompanyId));
  const extra = new Set(input.extraIds || []);
  for (const c of input.companies) {
    if (seen.has(c.id)) continue;
    if ((input.dealCompanyId && c.id === input.dealCompanyId) || extra.has(c.id)) push(c);
  }
  return list;
}

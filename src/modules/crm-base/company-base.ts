// ============================================================================
// Base principal x base secundária de empresas (decisão do Marcéllo, 15/12/2026, 13:33 ET):
//   1) "Sim, marcar a base pelo vínculo com o ERP."
// Regra única (usada pela API, pela lista de Empresas, pelo seletor de cliente e pelo merge):
//  - PRINCIPAL: empresa ligada ao ERP (customProperties.gestaoClickClientId ou id comp-gc-N);
//  - customProperties.crmBase é opcional; o vínculo com o ERP SEMPRE vence (um crmBase
//    'SECUNDARIA' numa empresa ligada ao ERP é ignorado);
//  - sem vínculo: crmBase 'PRINCIPAL' marca a mão; qualquer outro caso é SECUNDARIA.
// Nada é gravado nas empresas atuais: a base é derivada na leitura (sem migração).
// Funções puras (sem banco): seguras para o navegador e para o servidor.
// ============================================================================
import { OWN_COMPANY_CNPJS } from '../data-health/hubspot-pending-matching';

export type CompanyBase = 'PRINCIPAL' | 'SECUNDARIA';
export type CompanyBaseFilter = CompanyBase | 'TODAS';

export const COMPANY_BASES: CompanyBase[] = ['PRINCIPAL', 'SECUNDARIA'];
export const COMPANY_BASE_FILTERS: CompanyBaseFilter[] = ['TODAS', 'PRINCIPAL', 'SECUNDARIA'];

export const COMPANY_BASE_LABEL: Record<CompanyBaseFilter, string> = {
  TODAS: 'Todas',
  PRINCIPAL: 'Principal',
  SECUNDARIA: 'Secundária',
};

/** Empresa da própria Seta (STI SOLUCOES EM TI, CNPJ 09.449.088/0001-06): nunca entra em merge. */
export const SETA_COMPANY_ID = 'comp-gc-5125758';

export type CompanyBaseLike = {
  id: string;
  cnpj?: string | null;
  customProperties?: Record<string, unknown> | null;
};

/** Id do cliente no ERP (GestãoClick) ou '' quando a empresa não está ligada ao ERP. */
export function companyErpLinkId(c: CompanyBaseLike | null | undefined): string {
  if (!c) return '';
  const raw = c.customProperties ? c.customProperties.gestaoClickClientId : undefined;
  if (raw !== undefined && raw !== null && String(raw).trim()) return String(raw).trim();
  const m = String(c.id || '').match(/^comp-gc-(.+)$/);
  return m && m[1].trim() ? m[1].trim() : '';
}

export function isErpLinkedCompany(c: CompanyBaseLike | null | undefined): boolean {
  return Boolean(companyErpLinkId(c));
}

/** Base da empresa: PRINCIPAL (ligada ao ERP ou marcada a mão) ou SECUNDARIA. */
export function getCompanyBase(c: CompanyBaseLike | null | undefined): CompanyBase {
  if (!c) return 'SECUNDARIA';
  if (isErpLinkedCompany(c)) return 'PRINCIPAL';
  const marked = c.customProperties ? String(c.customProperties.crmBase ?? '').trim().toUpperCase() : '';
  return marked === 'PRINCIPAL' ? 'PRINCIPAL' : 'SECUNDARIA';
}

/** Lê o filtro "Base" da query/tela (aceita principal/secundaria/secundária/todas; padrão TODAS). */
export function parseCompanyBaseFilter(raw: unknown): CompanyBaseFilter {
  const v = String(raw ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toUpperCase();
  if (v === 'PRINCIPAL') return 'PRINCIPAL';
  if (v === 'SECUNDARIA') return 'SECUNDARIA';
  return 'TODAS';
}

export function matchesCompanyBaseFilter(c: CompanyBaseLike, filter: CompanyBaseFilter): boolean {
  return filter === 'TODAS' || getCompanyBase(c) === filter;
}

export function filterCompaniesByBase<C extends CompanyBaseLike>(companies: C[], filter: CompanyBaseFilter): C[] {
  if (filter === 'TODAS') return companies;
  return companies.filter((c) => getCompanyBase(c) === filter);
}

/** Empresa travada para merge (a própria Seta, por id ou CNPJ). */
export function isMergeLockedCompany(c: CompanyBaseLike | null | undefined): boolean {
  if (!c) return false;
  if (c.id === SETA_COMPANY_ID) return true;
  const digits = String(c.cnpj || '').replace(/\D+/g, '');
  return Boolean(digits) && OWN_COMPANY_CNPJS.has(digits);
}

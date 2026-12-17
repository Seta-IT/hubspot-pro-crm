// ============================================================================
// Mescla manual "de/para" das sugestões marcadas no modal "Empresa do CRM para o negócio do
// orçamento" (ERP). Marcéllo 16/12/2026: "Eu escolho o que juntar, o sistema somente sugere".
// Regras puras da tela; o servidor confere tudo de novo (permissão, sugestões, CNPJs diferentes).
// ============================================================================

export const DE_PARA_FIELDS = ['name', 'cnpj', 'domain', 'industry', 'size', 'annualRevenue', 'city', 'state', 'country', 'ownerName'] as const;
export type DeParaField = (typeof DE_PARA_FIELDS)[number];

export const DE_PARA_LABELS: Record<DeParaField, string> = {
  name: 'Nome',
  cnpj: 'CNPJ',
  domain: 'Domínio',
  industry: 'Segmento',
  size: 'Porte',
  annualRevenue: 'Receita anual',
  city: 'Cidade',
  state: 'UF',
  country: 'País',
  ownerName: 'Proprietário',
};

export const DIFFERENT_CNPJ_WARNING_UI =
  'Atenção: as empresas selecionadas têm CNPJs diferentes (matriz/filial ou empresas distintas). A mescla é definitiva.';

export interface MergeCandidateFields {
  id: string;
  name: string;
  cnpj?: string | null;
  domain?: string | null;
  industry?: string | null;
  size?: string | null;
  annualRevenue?: number | null;
  city?: string | null;
  state?: string | null;
  country?: string | null;
  ownerName?: string | null;
  base?: string | null;
}

export interface MergeSelectedPayload {
  action: 'MERGE_SELECTED';
  companyIds: string[];
  survivorId: string;
  fieldChoices: Partial<Record<DeParaField, string>>;
  confirmDifferentCnpj?: boolean;
}

export const cnpjDigits = (v: unknown): string => String(v ?? '').replace(/\D+/g, '');

/** 2 ou mais CNPJs distintos entre as selecionadas. */
export function hasDifferentCnpjs(companies: Array<{ cnpj?: string | null }>): boolean {
  return new Set(companies.map((c) => cnpjDigits(c.cnpj)).filter(Boolean)).size >= 2;
}

export function canOpenMergeSelected(selectedIds: string[], canMerge?: boolean): boolean {
  return canMerge !== false && new Set(selectedIds).size >= 2;
}

const hasValue = (v: unknown) => v !== null && v !== undefined && String(v).trim() !== '';

/** Escolha inicial: valor da que fica; se vazio, o primeiro preenchido entre as outras. */
export function defaultFieldChoices(companies: MergeCandidateFields[], survivorId: string): Record<DeParaField, string> {
  const out = {} as Record<DeParaField, string>;
  const survivor = companies.find((c) => c.id === survivorId) || companies[0];
  for (const f of DE_PARA_FIELDS) {
    let from = survivor;
    if (survivor && !hasValue(survivor[f])) {
      const filled = companies.find((c) => c.id !== survivor.id && hasValue(c[f]));
      if (filled) from = filled;
    }
    out[f] = from ? from.id : survivorId;
  }
  return out;
}

/** Registro que fica sugerido: o da base principal (ERP) entre as marcadas, senão o primeiro. */
export function defaultSurvivorId(companies: Array<{ id: string; base?: string | null }>): string {
  return (companies.find((c) => c.base === 'PRINCIPAL') || companies[0])?.id || '';
}

export function formatDeParaValue(v: unknown): string {
  if (!hasValue(v)) return '—';
  if (typeof v === 'number') return v.toLocaleString('pt-BR');
  return String(v);
}

export function buildMergeSelectedPayload(
  companyIds: string[],
  survivorId: string,
  fieldChoices: Partial<Record<DeParaField, string>>,
  differentCnpjs: boolean,
  confirmedDifferentCnpj: boolean
): MergeSelectedPayload {
  if (new Set(companyIds).size < 2) throw new Error('Selecione pelo menos 2 empresas.');
  if (!companyIds.includes(survivorId)) throw new Error('Escolha qual registro fica.');
  if (differentCnpjs && !confirmedDifferentCnpj) throw new Error('Confirme a mescla de empresas com CNPJs diferentes.');
  const clean: Partial<Record<DeParaField, string>> = {};
  for (const f of DE_PARA_FIELDS) {
    const v = fieldChoices[f];
    if (v && companyIds.includes(v)) clean[f] = v;
  }
  return {
    action: 'MERGE_SELECTED',
    companyIds: Array.from(new Set(companyIds)),
    survivorId,
    fieldChoices: clean,
    ...(differentCnpjs ? { confirmDifferentCnpj: true } : {}),
  };
}

/** CISO B2 (17/12): mesclar CNPJs diferentes exige a alçada de mesclar. */
export const DIFFERENT_CNPJ_PERMISSION_MESSAGE_UI =
  'Mesclar empresas com CNPJs diferentes exige permissão de mesclar. Peça a um administrador.';

/** Sem a alçada, a mescla com CNPJs diferentes fica desabilitada na tela. */
export function differentCnpjMergeBlockedByPermission(differentCnpjs: boolean, canMergeDifferentCnpj?: boolean): boolean {
  return differentCnpjs && canMergeDifferentCnpj !== true;
}

/** Botão "Mesclar e vincular ao negócio" habilitado? */
export function canConfirmDeParaMerge(opts: {
  busy?: boolean;
  loading?: boolean;
  differentCnpjs: boolean;
  confirmedDifferent: boolean;
  canMergeDifferentCnpj?: boolean;
}): boolean {
  if (opts.busy || opts.loading) return false;
  if (differentCnpjMergeBlockedByPermission(opts.differentCnpjs, opts.canMergeDifferentCnpj)) return false;
  return !opts.differentCnpjs || opts.confirmedDifferent;
}

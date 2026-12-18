import type { Company } from '../../db/types';
import { isMergeLockedCompany } from './company-base';
import { haveConflictingCnpjs, normalizeCnpjDigits } from '../data-health/deduplication';
import type { CompanyMergeBlockInfo } from './company-unification';

// ============================================================================
// Mescla MANUAL "de/para" no modal "Empresa do CRM para o negócio do orçamento" (ERP).
// Marcéllo, 16/12/2026: "Eu escolho o que juntar, o sistema somente sugere" e "nesse caso precisa
// dar a opção de selecionar as empresas e fazer o merge mantendo dos dados escolhendo de para".
//  - fica o registro escolhido pelo usuário (survivorId);
//  - cada campo fica com o valor do registro escolhido no de/para;
//  - CNPJs diferentes (matriz/filial, mesmo grupo) só com confirmação explícita confirmDifferentCnpj;
//  - nada é mesclado automaticamente; sugestões e detecção de duplicadas não mudam.
// ============================================================================

/** Campos comparados no de/para (escalares da empresa). */
export const DE_PARA_COMPANY_FIELDS = [
  'name',
  'cnpj',
  'domain',
  'industry',
  'size',
  'annualRevenue',
  'city',
  'state',
  'country',
  'ownerName',
] as const;
export type DeParaCompanyField = (typeof DE_PARA_COMPANY_FIELDS)[number];

export const DE_PARA_FIELD_LABEL: Record<DeParaCompanyField, string> = {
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

export const DIFFERENT_CNPJ_WARNING =
  'Atenção: as empresas selecionadas têm CNPJs diferentes (matriz/filial ou empresas distintas). A mescla é definitiva.';

export interface SelectedCompanyMergeRequest {
  companyIds: string[];
  survivorId: string;
  /** campo -> id da empresa de onde vem o valor. Campo ausente: valor da que fica (ou o primeiro preenchido). */
  fieldChoices: Partial<Record<DeParaCompanyField, string>>;
  confirmDifferentCnpj: boolean;
}

const ID_RE = /^[A-Za-z0-9._:-]{1,120}$/;

export function parseSelectedCompanyMerge(
  raw: Record<string, unknown>
): { ok: true; value: SelectedCompanyMergeRequest } | { ok: false; error: string } {
  const idsRaw = raw.companyIds;
  if (!Array.isArray(idsRaw)) return { ok: false, error: 'Informe as empresas selecionadas (companyIds).' };
  const ids: string[] = [];
  for (const v of idsRaw) {
    const s = typeof v === 'string' ? v.trim() : '';
    if (!ID_RE.test(s)) return { ok: false, error: 'Identificador de empresa inválido.' };
    if (!ids.includes(s)) ids.push(s);
  }
  if (ids.length < 2) return { ok: false, error: 'Selecione pelo menos 2 empresas para mesclar.' };
  if (ids.length > 10) return { ok: false, error: 'Selecione no máximo 10 empresas por mescla.' };
  const survivorId = typeof raw.survivorId === 'string' ? raw.survivorId.trim() : '';
  if (!survivorId || !ids.includes(survivorId)) {
    return { ok: false, error: 'Escolha qual registro fica (survivorId) entre as empresas selecionadas.' };
  }
  const fieldChoices: Partial<Record<DeParaCompanyField, string>> = {};
  if (raw.fieldChoices !== undefined && raw.fieldChoices !== null) {
    if (typeof raw.fieldChoices !== 'object' || Array.isArray(raw.fieldChoices)) {
      return { ok: false, error: 'fieldChoices inválido.' };
    }
    for (const [k, v] of Object.entries(raw.fieldChoices as Record<string, unknown>)) {
      if (!(DE_PARA_COMPANY_FIELDS as readonly string[]).includes(k)) {
        return { ok: false, error: 'Campo não permitido no de/para: ' + k + '.' };
      }
      const s = typeof v === 'string' ? v.trim() : '';
      if (!ids.includes(s)) return { ok: false, error: 'O valor escolhido para "' + k + '" precisa vir de uma empresa selecionada.' };
      fieldChoices[k as DeParaCompanyField] = s;
    }
  }
  return { ok: true, value: { companyIds: ids, survivorId, fieldChoices, confirmDifferentCnpj: raw.confirmDifferentCnpj === true } };
}

/** CNPJs distintos (só dígitos) entre as empresas. */
export function distinctCnpjs(companies: Array<Pick<Company, 'cnpj'>>): string[] {
  const out: string[] = [];
  for (const c of companies) {
    const d = normalizeCnpjDigits(c.cnpj);
    if (d && !out.includes(d)) out.push(d);
  }
  return out;
}

const hasValue = (v: unknown) => v !== null && v !== undefined && String(v).trim() !== '';

/**
 * Valores finais do de/para. Campo escolhido: valor daquela empresa (mesmo vazio).
 * Campo não escolhido: valor da que fica; se vazio, o primeiro preenchido entre as outras.
 */
export function resolveDeParaFields(
  companies: Company[],
  survivorId: string,
  choices: Partial<Record<DeParaCompanyField, string>>
): { overrides: Record<string, unknown>; chosen: Record<string, { companyId: string; value: unknown }> } {
  const byId = new Map(companies.map((c) => [c.id, c]));
  const survivor = byId.get(survivorId)!;
  const overrides: Record<string, unknown> = {};
  const chosen: Record<string, { companyId: string; value: unknown }> = {};
  for (const f of DE_PARA_COMPANY_FIELDS) {
    let from = choices[f] ? byId.get(choices[f]!) : undefined;
    if (!from) {
      from = survivor;
      if (!hasValue((survivor as unknown as Record<string, unknown>)[f])) {
        const filled = companies.find((c) => c.id !== survivorId && hasValue((c as unknown as Record<string, unknown>)[f]));
        if (filled) from = filled;
      }
    }
    const value = (from as unknown as Record<string, unknown>)[f];
    overrides[f] = value === undefined ? null : value;
    chosen[f] = { companyId: from.id, value: value === undefined ? null : value };
  }
  return { overrides, chosen };
}

/**
 * Orientação da mescla manual: fica requestedPrimary (o registro escolhido). Travas que continuam:
 * mesma empresa e a própria Seta. CNPJs diferentes: permitido só com confirmDifferentCnpj.
 * Dois clientes diferentes do ERP: permitido (escolha manual explícita do usuário).
 */
export function orientManualCompanyMerge(
  requestedPrimary: Company,
  requestedDuplicate: Company,
  confirmDifferentCnpj: boolean
): { ok: true; keep: Company; merge: Company; swapped: boolean } | { ok: false; block: CompanyMergeBlockInfo } {
  if (requestedPrimary.id === requestedDuplicate.id) {
    return { ok: false, block: { status: 400, code: 'SAME_COMPANY_MERGE_BLOCKED', error: 'As duas empresas são a mesma.' } };
  }
  if (isMergeLockedCompany(requestedPrimary) || isMergeLockedCompany(requestedDuplicate)) {
    return {
      ok: false,
      block: {
        status: 422,
        code: 'OWN_COMPANY_MERGE_BLOCKED',
        error: 'A empresa da própria Seta (CNPJ 09.449.088/0001-06) não pode ser mesclada com outra empresa.',
      },
    };
  }
  if (haveConflictingCnpjs(requestedPrimary.cnpj, requestedDuplicate.cnpj) && !confirmDifferentCnpj) {
    return {
      ok: false,
      block: {
        status: 409,
        code: 'CONFLICTING_CNPJ_MERGE_BLOCKED',
        error:
          'As empresas selecionadas têm CNPJs diferentes (matriz/filial ou empresas distintas). Confirme explicitamente para mesclar (confirmDifferentCnpj: true).',
        requiresConfirmation: true,
      },
    };
  }
  return { ok: true, keep: requestedPrimary, merge: requestedDuplicate, swapped: false };
}

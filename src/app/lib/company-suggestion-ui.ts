// ============================================================================
// Base principal x secundária (15/12/2026): regras puras do modal de sugestão de empresa,
// usado nos dois fluxos de criação de negócio (ERP: orçamento; CRM: Kanban). Uma implementação só.
// ============================================================================
import type { CompanyBase } from '../../modules/crm-base/company-base';

export type CompanySuggestionMode = 'UNIFY' | 'LINK';
export type CompanyChoiceAction = 'MERGE' | 'USE' | 'CREATE' | 'NONE';

export interface CompanySuggestionItem {
  companyId: string;
  companyName: string;
  companyCnpj: string | null;
  companyCity?: string | null;
  companyState?: string | null;
  base: CompanyBase;
  score: number;
  band: 'ALTA' | 'MEDIA' | 'BAIXA';
  note: string;
  requiresMissingCnpjConfirmation: boolean;
}

export interface CompanySummaryItem {
  id: string;
  name: string;
  cnpj: string | null;
  base: CompanyBase;
}

export interface CompanyChoicePayload {
  action: CompanyChoiceAction;
  companyId?: string;
  withCompanyId?: string;
  confirmMissingCnpj?: boolean;
}

export const COMPANY_BAND_LABEL: Record<CompanySuggestionItem['band'], string> = { ALTA: 'Alta', MEDIA: 'Média', BAIXA: 'Baixa' };
export const COMPANY_BASE_BADGE: Record<CompanyBase, string> = { PRINCIPAL: 'Base principal (ERP)', SECUNDARIA: 'Base secundária' };

/** Unificar só faz sentido quando já há uma empresa escolhida (modo UNIFY). */
export function canUnify(mode: CompanySuggestionMode, current: CompanySummaryItem | null | undefined): boolean {
  return mode === 'UNIFY' && Boolean(current && current.id);
}

export function noneLabel(mode: CompanySuggestionMode, current: CompanySummaryItem | null | undefined): string {
  if (mode === 'UNIFY' && current) return 'Nenhuma (manter "' + current.name + '")';
  return 'Nenhuma (criar uma nova empresa)';
}

/** Payload da escolha (o servidor confere tudo de novo: CNPJ, Seta, carteira, quem fica). */
export function buildCompanyChoice(
  action: CompanyChoiceAction,
  mode: CompanySuggestionMode,
  current: CompanySummaryItem | null | undefined,
  suggestion?: CompanySuggestionItem | null,
  confirmMissingCnpj = false
): CompanyChoicePayload {
  if (action === 'MERGE') {
    if (!suggestion || !canUnify(mode, current)) throw new Error('Unificar exige a empresa atual e a sugestão.');
    return { action, companyId: suggestion.companyId, withCompanyId: current!.id, ...(confirmMissingCnpj ? { confirmMissingCnpj: true } : {}) };
  }
  if (action === 'USE') {
    if (!suggestion) throw new Error('Escolha a empresa.');
    return { action, companyId: suggestion.companyId };
  }
  if (action === 'NONE' || (mode === 'UNIFY' && current)) return { action: 'NONE' };
  return { action: 'CREATE' };
}

export function missingCnpjConfirmText(s: CompanySuggestionItem): string {
  return 'Uma das empresas não tem CNPJ. Confirma que "' + s.companyName + '" é a mesma empresa e deve ser unificada? A empresa ligada ao ERP é a que fica; dá para desfazer depois na página da empresa.';
}

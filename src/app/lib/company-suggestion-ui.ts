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

/** Nova 15/12 (ALTA): Unificar sempre pede confirmação com este texto. */
export function unifyConfirmText(current: CompanySummaryItem | null | undefined, s: CompanySuggestionItem): string {
  const base = 'Unificar ' + (current?.name || 'a empresa atual') + ' com ' + s.companyName + '? Fica a empresa ligada ao ERP. Dá para desfazer na página da empresa.';
  return s.requiresMissingCnpjConfirmation ? base + ' Atenção: uma das empresas não tem CNPJ.' : base;
}

/** Texto de abertura do modal (neutro no modo UNIFY sem empresa atual). */
export function suggestionIntroText(mode: CompanySuggestionMode, current: CompanySummaryItem | null | undefined): string {
  if (mode === 'UNIFY' && current) {
    return 'Encontramos empresa(s) parecida(s) com "' + current.name + '" na outra base. Unificar junta os registros e fica sempre a empresa ligada ao ERP.';
  }
  if (mode === 'UNIFY') return 'Encontramos empresa(s) parecida(s) no CRM. Escolha uma delas ou siga sem mudar.';
  return 'Nenhuma empresa do CRM tem o mesmo CNPJ. Escolha uma sugestão ou crie uma nova.';
}

/** Botões que o modal mostra (o servidor diz quem pode unificar/criar e confere de novo). */
export function visibleSuggestionActions(
  mode: CompanySuggestionMode,
  current: CompanySummaryItem | null | undefined,
  perms: { canMerge?: boolean; canCreate?: boolean } = {}
): { merge: boolean; none: boolean } {
  const canMerge = perms.canMerge !== false;
  const canCreate = perms.canCreate !== false;
  const keepsCurrent = mode === 'UNIFY' && Boolean(current);
  return { merge: canUnify(mode, current) && canMerge, none: keepsCurrent || canCreate };
}

/** Elementos focáveis do modal (focus trap). */
export const FOCUSABLE_SELECTOR = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Próximo índice do focus trap (Tab / Shift+Tab dão a volta). */
export function nextFocusIndex(current: number, total: number, shift: boolean): number {
  if (total <= 0) return -1;
  if (current < 0) return shift ? total - 1 : 0;
  return shift ? (current - 1 + total) % total : (current + 1) % total;
}

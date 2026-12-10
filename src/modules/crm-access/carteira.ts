// ============================================================================
// STI-hub — carteira do CRM, lote 2 (CISO 10/12): projeções únicas usadas pelas rotas
// GET /api/companies(/:id) e /api/contacts(/:id, /:id/record).
//  - toCompanyCadastro: versão mínima da empresa (só o cadastro) para quem não tem o CRM
//    (ERP/Chamados) ou para empresa fora da carteira de quem também tem o ERP.
//  - filterContactCustomProperties: customProperties do contato só com as propriedades
//    definidas (allowlist), sem chaves internas.
// Funções puras; o router decide quem recebe o quê.
// ============================================================================
import type { Company } from '../../db/types';
import { INITIAL_CUSTOM_FIELDS } from '../../app/lib/rbac';
import { ADDITIONAL_EMAILS_KEY, LEGACY_EMAIL_KEYS } from '../../app/lib/contact-record';
import { DEAL_ASSOC_KEYS } from '../../app/lib/association-panel';
import { PHONE_PROP_KEYS } from '../../app/lib/assoc-record-card';

/** Relações de CRM que NUNCA entram na versão mínima (cadastro) da empresa. */
export const COMPANY_CRM_RELATION_KEYS = [
  'contacts',
  'deals',
  'timeline',
  'tasks',
  'tickets',
  'contactsCount',
  'dealsCount',
  'totalDealValue',
  'completenessDetail',
  'primaryContact',
] as const;

/** Campos de pontuação/atividade do CRM: nunca saem na versão mínima (cadastro). */
export const COMPANY_CRM_SCORING_KEYS = [
  'isTargetAccount',
  'icpTier',
  'completenessScore',
  'lastActivityAt',
  'enrichedAt',
  'enrichmentSource',
  'hubspotOwnerId',
] as const;

/** Dado financeiro do cadastro (limite, banco, condição, retenções, capital): só para quem tem o ERP. */
export const COMPANY_FINANCIAL_CP_KEYS = [
  'creditLimitBrl',
  'defaultPaymentCondition',
  'preferredBank',
  'billingDueDay',
  'taxWithholdingConfig',
  'shareCapital',
  'notes',
] as const;

/**
 * Versão mínima da empresa: dados cadastrais sem contatos, negócios, timeline, tarefas, contadores
 * nem pontuação do CRM. customProperties do cadastro (usadas pelo formulário de clientes do ERP)
 * ficam, menos os ids de associação do CRM; sem o módulo ERP (só Chamados) saem também o
 * faturamento anual e as chaves financeiras do cadastro.
 */
export function toCompanyCadastro<T extends Partial<Company> & Record<string, unknown>>(
  company: T,
  opts: { erp?: boolean } = {}
): T {
  const erp = opts.erp !== false;
  const out = { ...company } as Record<string, unknown>;
  for (const k of COMPANY_CRM_RELATION_KEYS) delete out[k];
  for (const k of COMPANY_CRM_SCORING_KEYS) delete out[k];
  if (!erp) delete out.annualRevenue;
  const cp = out.customProperties;
  if (cp && typeof cp === 'object') {
    const next = { ...(cp as Record<string, unknown>) };
    for (const k of Object.values(DEAL_ASSOC_KEYS)) delete next[k];
    if (!erp) for (const k of COMPANY_FINANCIAL_CP_KEYS) delete next[k];
    out.customProperties = next;
  }
  return out as T;
}

/**
 * Chaves de sistema do contato lidas pela interface (dono, cidade/UF, e-mails extras,
 * associações, telefones, origem de formulário/UTM, enriquecimento, id do cliente no
 * GestãoClick) e campos de negócio do cadastro (dados de exemplo do portal).
 */
export const CONTACT_SYSTEM_CUSTOM_PROPERTY_KEYS: readonly string[] = [
  'ownerName',
  'city',
  'state',
  'cnpj',
  'tags',
  ADDITIONAL_EMAILS_KEY,
  ...LEGACY_EMAIL_KEYS,
  ...Object.values(DEAL_ASSOC_KEYS),
  ...PHONE_PROP_KEYS,
  'phone2', // "Telefone 2" da página do contato
  'gestaoClickClientId',
  'lastFormSubmitted',
  'formSource',
  'inboundSource',
  'lastCampaign',
  'campaignName',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'inferredIndustry',
  'inferredCompanySize',
  'inferredCity',
  'linkedinUrl',
  'preferredChannel',
  'webinarAttended',
  'techStack',
  'crmCurrent',
  'budgetApproved',
  'nps',
];

/** Allowlist = definições de campos do objeto CONTATO (Central de Administração) + chaves de sistema. */
export function contactCustomPropertyAllowlist(
  definitions: ReadonlyArray<{ internalName: string; objectType: string }> = INITIAL_CUSTOM_FIELDS
): Set<string> {
  const out = new Set<string>(CONTACT_SYSTEM_CUSTOM_PROPERTY_KEYS);
  for (const d of definitions) if (d.objectType === 'CONTACT' && d.internalName) out.add(d.internalName);
  return out;
}

const DEFAULT_CONTACT_ALLOWLIST = contactCustomPropertyAllowlist();

/** customProperties só com as chaves permitidas (o que não está definido não sai). */
export function filterContactCustomProperties(
  cp: Record<string, unknown> | null | undefined,
  allow: Set<string> = DEFAULT_CONTACT_ALLOWLIST
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!cp || typeof cp !== 'object') return out;
  for (const [k, v] of Object.entries(cp)) if (allow.has(k)) out[k] = v;
  return out;
}

/** Contato para resposta de API: customProperties filtrado (o resto do registro intacto). */
export function presentContactCustomProperties<T extends { customProperties?: Record<string, unknown> | null }>(
  contact: T,
  allow: Set<string> = DEFAULT_CONTACT_ALLOWLIST
): T {
  if (!contact || typeof contact !== 'object') return contact;
  return { ...contact, customProperties: filterContactCustomProperties(contact.customProperties, allow) };
}

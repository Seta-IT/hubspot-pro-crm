// E-mail de proposta por tipo de orçamento (texto aprovado pelo Marcelo em 17/12/2026).
// Cada tipo (Produtos, Spare Parts, Locação, Serviços, Conjunto) tem assunto e corpo próprios.
// Os 5 textos também ficam em Configurações > Modelos de e-mail (ids fixos abaixo): se a equipe
// editar lá, o compositor usa a versão editada; se o modelo for excluído, volta ao texto daqui.
import type { ErpCommercialProposal } from '../../db/types';
import { renderEmailMergeFields, type EmailMergeValues } from './email-merge-fields';
import { resolveEffectiveProposalBudgetType, resolveProposalSellerContact } from './proposal-share';
import { formatProposalDisplayCode } from './proposal-number';

import {
  PROPOSAL_EMAIL_TEMPLATES,
  type ProposalEmailBudgetType,
} from './proposal-email-template-defs';

export {
  PROPOSAL_EMAIL_TEMPLATES,
  PROPOSAL_EMAIL_TEMPLATE_IDS,
  type ProposalEmailBudgetType,
  type ProposalEmailTemplateDef,
} from './proposal-email-template-defs';

const BUDGET_TYPE_LABEL: Record<ProposalEmailBudgetType, string> = {
  PRODUTOS: 'Produtos',
  SPARE_PARTS: 'Spare Parts',
  LOCACAO: 'Locação',
  SERVICOS: 'Serviços',
  CONJUNTO: 'Conjunto',
};

const brl = (n: number) => n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const money = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? brl(n) : '');

function dateBr(raw: unknown): string {
  const s = String(raw || '').trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : s;
}

export type ProposalEmailSource = Partial<
  Pick<
    ErpCommercialProposal,
    | 'code'
    | 'budgetType'
    | 'serviceType'
    | 'companyName'
    | 'companyCnpj'
    | 'contactName'
    | 'careOf'
    | 'contactEmail'
    | 'sellerName'
    | 'sellerEmail'
    | 'sellerPhone'
    | 'contractMonths'
    | 'validUntil'
    | 'deliveryLeadTime'
    | 'monthlyRecurringTotal'
    | 'oneTimeSetupTotal'
    | 'totalContractValue'
    | 'setupFee'
    | 'items'
    | 'modality'
  >
>;

export function proposalEmailBudgetType(p: ProposalEmailSource): ProposalEmailBudgetType {
  return resolveEffectiveProposalBudgetType(p as Parameters<typeof resolveEffectiveProposalBudgetType>[0]);
}

/** Valores dos campos chave a partir da proposta (e do contato/empresa do registro, se houver). */
export function buildProposalEmailMergeValues(
  p: ProposalEmailSource,
  extra: {
    link?: string;
    contactFirstName?: string | null;
    contactName?: string | null;
    contactEmail?: string | null;
    companyName?: string | null;
    companyCnpj?: string | null;
    dealTitle?: string | null;
    dealValue?: number | null;
  } = {}
): Record<string, string> {
  const bt = proposalEmailBudgetType(p);
  const seller = resolveProposalSellerContact(p as Partial<ErpCommercialProposal>);
  const contactName = String(extra.contactName || p.contactName || p.careOf || '').trim();
  const company = String(extra.companyName || p.companyName || '').trim();
  // Nome igual ao da empresa não é pessoa: a saudação fica "Olá,".
  const isPerson = contactName && contactName.localeCompare(company, 'pt-BR', { sensitivity: 'accent' }) !== 0;
  const firstName = String(extra.contactFirstName || (isPerson ? contactName.split(/\s+/)[0] : '') || '').trim();
  const total = p.totalContractValue || 0;
  const setup = p.oneTimeSetupTotal || p.setupFee || 0;
  return {
    'contact.firstName': firstName,
    'contact.name': isPerson ? contactName : '',
    'contact.email': String(extra.contactEmail || p.contactEmail || ''),
    'company.name': company,
    'company.cnpj': String(extra.companyCnpj || p.companyCnpj || ''),
    'deal.title': String(extra.dealTitle || ''),
    'deal.value': money(extra.dealValue ?? undefined),
    'proposal.code': p.code ? formatProposalDisplayCode(p.code) : '',
    'proposal.link': String(extra.link || ''),
    'proposal.type': BUDGET_TYPE_LABEL[bt],
    'proposal.serviceType': String(p.serviceType || '').trim() || 'serviços',
    'proposal.total': money(total),
    'proposal.monthly': money(p.monthlyRecurringTotal),
    'proposal.setup': money(setup),
    'proposal.contractMonths': p.contractMonths && p.contractMonths > 0 ? String(p.contractMonths) : '',
    'proposal.deliveryLeadTime': String(p.deliveryLeadTime || '').trim(),
    'proposal.validUntil': dateBr(p.validUntil),
    'sender.name': seller.name,
    'sender.email': seller.email,
    'sender.phone': seller.phone,
  };
}

/** Modelo do tipo: o salvo em Modelos de e-mail (mesmo id) ganha do texto padrão. */
export function pickProposalEmailTemplate(
  budgetType: ProposalEmailBudgetType,
  saved: ReadonlyArray<{ id: string; subject: string; body: string }> = []
): { subject: string; body: string } {
  const def = PROPOSAL_EMAIL_TEMPLATES.find((t) => t.budgetType === budgetType) || PROPOSAL_EMAIL_TEMPLATES[0];
  const custom = saved.find((t) => t.id === def.id);
  return custom && custom.body.trim() ? { subject: custom.subject || def.subject, body: custom.body } : def;
}

/** Monta assunto e corpo do e-mail da proposta já com os campos trocados. */
export function renderProposalEmail(
  tpl: { subject: string; body: string },
  values: EmailMergeValues
): { subject: string; body: string } {
  let body = tpl.body;
  if (!String(values['contact.firstName'] || '').trim()) {
    // Sem nome de pessoa: "Olá, {{contact.firstName}}," vira "Olá," em vez de sumir.
    body = body.replace(/Olá,?\s*\{\{\s*contact\.(firstName|name)\s*\}\},?/g, 'Olá,');
  }
  return {
    subject: renderEmailMergeFields(tpl.subject, values).replace(/\s+\|\s*$/, '').trim(),
    body: renderEmailMergeFields(body, values, { dropEmptyLines: true }),
  };
}

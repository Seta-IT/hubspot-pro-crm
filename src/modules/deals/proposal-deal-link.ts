/**
 * Helpers puros do vínculo proposta (ERP) e negócio (CRM).
 * Sem dependência do repositório, para poder ser usado também na interface.
 */
import type { Company, Contact, Deal, ErpCommercialProposal, Pipeline } from '../../db/types';
import { FOLLOWUP_TRIGGER_STAGES } from './proposal-followup-config';

export function normalizeLinkText(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export function wantsCreateCrmDeal(body: unknown): boolean {
  if (!body || typeof body !== 'object') return false;
  const v = (body as Record<string, unknown>).createCrmDeal;
  return v === true || v === 'true' || v === 1 || v === '1';
}

export function documentDigits(value: unknown): string {
  return String(value || '').replace(/\D+/g, '');
}

export function dealLinkedProposalId(
  deal: Pick<Deal, 'customProperties'> & { proposalId?: string | null }
): string | null {
  const direct = typeof deal.proposalId === 'string' ? deal.proposalId.trim() : '';
  if (direct) return direct;
  const raw = deal.customProperties && typeof deal.customProperties.proposalId === 'string'
    ? String(deal.customProperties.proposalId).trim()
    : '';
  return raw || null;
}

/** Empresa da proposta só por id ou CNPJ/CPF idêntico (nunca por nome; ver decisão 15/12). */
export function findCompanyForProposal(
  companies: Company[],
  input: { companyId?: string | null; companyCnpj?: string | null; companyName?: string | null }
): Company | undefined {
  const id = String(input.companyId || '').trim();
  if (id) {
    const byId = companies.find((c) => c.id === id);
    if (byId) return byId;
  }
  const digits = documentDigits(input.companyCnpj);
  if (digits.length === 11 || digits.length === 14) {
    const byDoc = companies.find((c) => documentDigits(c.cnpj) === digits);
    if (byDoc) return byDoc;
  }
  // Decisão 15/12 (3): casar por nome deixou de ser automático. Nome igual vira sugestão com nota
  // de confiança (suggestCompaniesForDeal) e só vale depois da confirmação de quem cria o negócio.
  return undefined;
}

export function findContactForProposal(
  contacts: Contact[],
  input: {
    contactId?: string | null;
    contactEmail?: string | null;
    contactName?: string | null;
    companyId?: string | null;
  }
): Contact | undefined {
  const id = String(input.contactId || '').trim();
  if (id) {
    const byId = contacts.find((c) => c.id === id);
    if (byId) return byId;
  }
  const email = String(input.contactEmail || '').trim().toLowerCase();
  if (email && email.includes('@')) {
    const byEmail = contacts.find((c) => String(c.email || '').trim().toLowerCase() === email);
    if (byEmail) return byEmail;
  }
  const name = normalizeLinkText(input.contactName);
  if (!name) return undefined;
  const sameCompany = input.companyId
    ? contacts.filter((c) => c.companyId === input.companyId)
    : [];
  const pool = input.companyId ? sameCompany : [];
  return pool.find((c) => normalizeLinkText(`${c.firstName} ${c.lastName}`) === name);
}

export function splitPersonName(value: unknown): { firstName: string; lastName: string } {
  const parts = String(value || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return { firstName: 'Contato', lastName: '' };
  if (parts.length === 1) return { firstName: parts[0], lastName: '' };
  return { firstName: parts[0], lastName: parts.slice(1).join(' ') };
}


/** Serviço avulso ou venda pontual: o valor do negócio não deve aparecer como mensalidade. */
export function dealIsOneTimeCharge(deal: {
  mrr?: number | null;
  value?: number | null;
  contractMonths?: number | null;
}): boolean {
  const months = Number(deal.contractMonths || 0);
  const mrr = Number(deal.mrr || 0);
  const value = Number(deal.value || 0);
  if (months === 1 && (mrr <= 0 || Math.abs(mrr - value) < 0.015)) return true;
  return false;
}

export function proposalDealValue(proposal: ErpCommercialProposal): number {
  const explicit = Number(proposal.totalContractValue);
  if (Number.isFinite(explicit) && explicit > 0) return Math.round(explicit * 100) / 100;
  const months = Math.max(1, Number(proposal.contractMonths || 1));
  const mrr = Number(proposal.monthlyRecurringTotal || 0);
  const setup = Number(proposal.oneTimeSetupTotal || proposal.setupFee || 0);
  return Math.round((mrr * months + setup) * 100) / 100;
}

export function resolveDealLinkedProposal(
  deal: Deal,
  proposals: ErpCommercialProposal[]
): ErpCommercialProposal | undefined {
  const pid = dealLinkedProposalId(deal);
  return proposals.find((p) => p.dealId === deal.id || (pid && (p.id === pid || p.code === pid)));
}

export type DealPlacementFallback = 'preferred-stage' | 'pipeline-first-stage' | 'default-pipeline';

export interface DealPlacement {
  pipelineId: string;
  pipelineName: string;
  stageId: string;
  stageName: string;
  usedFallback: DealPlacementFallback;
}

const RENTAL_OR_SERVICE_BUDGET_TYPES = new Set(['LOCACAO', 'SERVICOS']);

/** Destino preferido: PRODUTOS/CONJUNTO (ou sem tipo) = Pipeline 2; LOCACAO/SERVICOS = Pipeline 1. */
export function preferredDealPlacementForBudgetType(
  budgetType?: string | null
): Omit<DealPlacement, 'usedFallback'> {
  const type = String(budgetType || '').trim().toUpperCase();
  const sale = FOLLOWUP_TRIGGER_STAGES.find((s) => s.pipelineId === 'pipe-enterprise-b2b');
  const rental = FOLLOWUP_TRIGGER_STAGES.find((s) => s.pipelineId === 'pipeline-locacao-equipamentos');
  const chosen = RENTAL_OR_SERVICE_BUDGET_TYPES.has(type) ? rental : sale;
  return {
    pipelineId: chosen?.pipelineId || 'pipe-enterprise-b2b',
    pipelineName: chosen?.pipelineName || 'Pipeline 2: Venda de Equipamentos',
    stageId: chosen?.stageId || 'stage-proposal',
    stageName: chosen?.stageName || 'Proposta Enviada',
  };
}

function stagesInOrder(pipeline: Pipeline | undefined) {
  return [...(pipeline?.stages || [])].sort((a, b) => Number(a.order || 0) - Number(b.order || 0));
}

/**
 * Confere o funil e a etapa em listPipelines.
 * Se a etapa não existir, usa a etapa inicial do funil indicado.
 * Se o funil não existir, usa o funil padrão (isDefault ou o primeiro).
 */
export function resolveDealPlacementForProposal(
  pipelines: readonly Pipeline[] | null | undefined,
  budgetType?: string | null
): DealPlacement {
  const preferred = preferredDealPlacementForBudgetType(budgetType);
  const list = Array.isArray(pipelines) ? [...pipelines] : [];
  const preferredPipe = list.find((p) => p.id === preferred.pipelineId);
  if (preferredPipe) {
    const stages = stagesInOrder(preferredPipe);
    const preferredStage = stages.find((s) => s.id === preferred.stageId);
    if (preferredStage) {
      return {
        pipelineId: preferredPipe.id,
        pipelineName: preferredPipe.name || preferred.pipelineName,
        stageId: preferredStage.id,
        stageName: preferredStage.name || preferred.stageName,
        usedFallback: 'preferred-stage',
      };
    }
    const first = stages[0];
    if (first) {
      return {
        pipelineId: preferredPipe.id,
        pipelineName: preferredPipe.name || preferred.pipelineName,
        stageId: first.id,
        stageName: first.name,
        usedFallback: 'pipeline-first-stage',
      };
    }
  }
  const fallbackPipe = list.find((p) => p.isDefault) || list[0];
  const first = stagesInOrder(fallbackPipe)[0];
  return {
    pipelineId: fallbackPipe?.id || preferred.pipelineId,
    pipelineName: fallbackPipe?.name || preferred.pipelineName,
    stageId: first?.id || preferred.stageId,
    stageName: first?.name || preferred.stageName,
    usedFallback: 'default-pipeline',
  };
}

export function funnelLabelForBudgetType(
  budgetType?: string | null,
  pipelines?: readonly Pipeline[] | null
): string {
  const placement =
    pipelines && pipelines.length > 0
      ? resolveDealPlacementForProposal(pipelines, budgetType)
      : preferredDealPlacementForBudgetType(budgetType);
  return `Funil: ${placement.pipelineName}`;
}

// ---------------------------------------------------------------------------
// Vínculos do e-mail de proposta (ERP -> timeline do CRM)
// ---------------------------------------------------------------------------

export type ProposalEmailLinkKind = 'contactId' | 'companyId' | 'dealId';

export interface ProposalEmailLinks {
  contactId: string | null;
  companyId: string | null;
  dealId: string | null;
}

export type ProposalEmailLinkDropReason =
  | 'NOT_FOUND'
  | 'OUTSIDE_CARTEIRA'
  | 'CNPJ_CONFLICT'
  | 'COMPANY_MISMATCH'
  | 'DEAL_PROPOSAL_MISMATCH';

export interface ResolveProposalEmailLinksInput {
  /** Proposta já validada no escopo do chamador; null = só valida os vínculos enviados pelo cliente. */
  proposal: ErpCommercialProposal | null;
  /** Vínculos que o cliente mandou no corpo (nunca confiáveis). */
  clientLinks?: { contactId?: unknown; companyId?: unknown; dealId?: unknown } | null;
  contacts: readonly Contact[];
  companies: readonly Company[];
  deals: readonly Deal[];
  /** Carteira: devolve false para o que o chamador não enxerga. Sem função, tudo visível (interno / TODOS). */
  canSee?: (kind: ProposalEmailLinkKind, id: string) => boolean;
}

export interface ResolveProposalEmailLinksResult {
  links: ProposalEmailLinks;
  /** Candidatos descartados (só para teste/auditoria interna; nunca vai ao usuário). */
  dropped: Array<{ kind: ProposalEmailLinkKind; reason: ProposalEmailLinkDropReason }>;
}

const PLACEHOLDER_PROPOSAL_CNPJ = documentDigits('18.236.120/0001-58');

/** CNPJ/CPF comparável: só dígitos, 11 ou 14, e nunca o CNPJ de preenchimento do orçamento. */
function comparableDocument(value: unknown): string {
  const digits = documentDigits(value);
  if ((digits.length === 11 || digits.length === 14) && digits !== PLACEHOLDER_PROPOSAL_CNPJ) return digits;
  return '';
}

function cleanId(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
}

/**
 * Resolve contato, empresa e negócio do CRM para o e-mail de uma proposta enviada pelo ERP.
 * Função única e pura (sem repositório), para o ERP e o CRM usarem a mesma regra.
 *
 * Ordem de cada tipo: id enviado pelo cliente -> id gravado na proposta -> correspondência exata.
 *  - Empresa: só por id ou por CNPJ/CPF IDÊNTICO (dígitos completos, correspondência única).
 *    NUNCA por nome. Se o CNPJ da proposta e o da empresa são ambos válidos e diferem, a
 *    empresa é descartada (nunca une CNPJs distintos).
 *  - Contato: por id ou por e-mail exato (sem diferença de caixa), só se a correspondência for única.
 *    Contato de outra empresa que a escolhida é descartado.
 *  - Negócio: por id, pelo dealId da proposta ou pelo negócio que aponta para a proposta.
 *    Negócio de outra empresa ou de outra proposta é descartado.
 * Cada candidato precisa existir e estar na carteira (canSee); o que não está é descartado em
 * silêncio, passando ao próximo candidato, e nunca derruba o envio.
 */
export function resolveProposalEmailLinks(input: ResolveProposalEmailLinksInput): ResolveProposalEmailLinksResult {
  const { proposal, contacts, companies, deals } = input;
  const client = input.clientLinks || {};
  const canSee = input.canSee || (() => true);
  const dropped: ResolveProposalEmailLinksResult['dropped'] = [];
  const links: ProposalEmailLinks = { contactId: null, companyId: null, dealId: null };
  const drop = (kind: ProposalEmailLinkKind, reason: ProposalEmailLinkDropReason) => dropped.push({ kind, reason });

  const proposalDoc = proposal ? comparableDocument(proposal.companyCnpj) : '';

  // ---- Empresa
  const companyById = (id: string) => companies.find((c) => c.id === id);
  const companyIds: string[] = [cleanId(client.companyId), cleanId(proposal?.companyId)].filter(Boolean);
  if (proposalDoc) {
    const sameDoc = companies.filter((c) => comparableDocument(c.cnpj) === proposalDoc);
    if (sameDoc.length === 1) companyIds.push(sameDoc[0].id);
  }
  let company: Company | undefined;
  for (const id of [...new Set(companyIds)]) {
    const c = companyById(id);
    if (!c) {
      drop('companyId', 'NOT_FOUND');
      continue;
    }
    const doc = comparableDocument(c.cnpj);
    if (proposalDoc && doc && doc !== proposalDoc) {
      drop('companyId', 'CNPJ_CONFLICT');
      continue;
    }
    if (!canSee('companyId', c.id)) {
      drop('companyId', 'OUTSIDE_CARTEIRA');
      continue;
    }
    company = c;
    break;
  }
  links.companyId = company?.id ?? null;

  // ---- Contato
  const contactFits = (c: Contact): boolean => !company || !c.companyId || c.companyId === company.id;
  const contactIds: string[] = [cleanId(client.contactId), cleanId(proposal?.contactId)].filter(Boolean);
  const email = String(proposal?.contactEmail || '').trim().toLowerCase();
  if (email && email.includes('@')) {
    const sameEmail = contacts.filter((c) => String(c.email || '').trim().toLowerCase() === email && contactFits(c));
    if (sameEmail.length === 1) contactIds.push(sameEmail[0].id);
  }
  for (const id of [...new Set(contactIds)]) {
    const c = contacts.find((x) => x.id === id);
    if (!c) {
      drop('contactId', 'NOT_FOUND');
      continue;
    }
    if (!contactFits(c)) {
      drop('contactId', 'COMPANY_MISMATCH');
      continue;
    }
    if (!canSee('contactId', c.id)) {
      drop('contactId', 'OUTSIDE_CARTEIRA');
      continue;
    }
    links.contactId = c.id;
    break;
  }

  // ---- Negócio
  const dealIds: string[] = [cleanId(client.dealId), cleanId(proposal?.dealId)].filter(Boolean);
  if (proposal) {
    const pointing = deals.filter((d) => dealLinkedProposalId(d) === proposal.id);
    if (pointing.length === 1) dealIds.push(pointing[0].id);
  }
  for (const id of [...new Set(dealIds)]) {
    const d = deals.find((x) => x.id === id);
    if (!d) {
      drop('dealId', 'NOT_FOUND');
      continue;
    }
    const linked = dealLinkedProposalId(d);
    if (proposal && linked && linked !== proposal.id && linked !== proposal.code) {
      drop('dealId', 'DEAL_PROPOSAL_MISMATCH');
      continue;
    }
    if (company && d.companyId && d.companyId !== company.id) {
      drop('dealId', 'COMPANY_MISMATCH');
      continue;
    }
    if (!canSee('dealId', d.id)) {
      drop('dealId', 'OUTSIDE_CARTEIRA');
      continue;
    }
    links.dealId = d.id;
    break;
  }

  return { links, dropped };
}

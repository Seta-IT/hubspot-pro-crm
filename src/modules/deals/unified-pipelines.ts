// STI-hub — Funis unificados (Marcéllo, 11/12/2026).
// 1) Locação (pipeline-locacao-equipamentos) passa a ter o MESMO fluxo de 9 etapas de Vendas
//    (ENTERPRISE_SALES_STAGES), com IDs próprios (stage-loc-*) para não colidir com Vendas.
// 2) Pipeline "Negócios Fechados" (pipeline-negocios-fechados): etapas espelhadas 1:1 do fluxo de
//    negócio ganho (won-workflow/definition.ts). Na primeira ida de um negócio de Vendas ou Locação
//    para a etapa isWon, abre um card aqui (idempotente por sourceDealId), SEM valor/MRR e SEM proposta.
// Puro sobre o estado (sem banco nem rede): usado pelo repositório (arquivo e crm_state_v1) e testes.

import type { CrmDatabaseState, Deal, Pipeline, PipelineStage, TimelineEvent } from '../../db/types';
import {
  ENTERPRISE_SALES_PIPELINE_ID,
  ENTERPRISE_SALES_STAGES,
  STAGE_DISCOVERY,
  STAGE_LOST,
  STAGE_NEGOTIATION,
  STAGE_PROPOSAL,
  STAGE_WON,
  RENTAL_PIPELINE_ID,
  applySalesPipelineStageMigration,
  rentalStageIdFor,
  resolveEnterpriseSalesStageId,
  type StageMigrationResult,
} from './sales-pipeline-stages';
import { WON_WORKFLOW_STAGES, WON_WORKFLOW_STAGE_LABELS, type WonWorkflowStage } from './won-workflow/definition';

// ---------------------------------------------------------------------------
// Locação: 9 etapas de Vendas com IDs próprios
// ---------------------------------------------------------------------------

export { RENTAL_PIPELINE_ID, rentalStageIdFor };
export const RENTAL_PIPELINE_NAME = 'Pipeline 1: Locação & Serviços';


export const RENTAL_STAGE_DISCOVERY = rentalStageIdFor(STAGE_DISCOVERY); // stage-loc-discovery
export const RENTAL_STAGE_PROPOSAL = rentalStageIdFor(STAGE_PROPOSAL); // stage-loc-proposal
export const RENTAL_STAGE_NEGOTIATION = rentalStageIdFor(STAGE_NEGOTIATION); // stage-loc-negotiation
export const RENTAL_STAGE_FUP = rentalStageIdFor('stage-fup');
export const RENTAL_STAGE_FINAL_FUP = rentalStageIdFor('stage-final-fup');
export const RENTAL_STAGE_WON = rentalStageIdFor(STAGE_WON); // stage-loc-won
export const RENTAL_STAGE_LOST = rentalStageIdFor(STAGE_LOST); // stage-loc-lost

const RENTAL_TO_SALES = new Map(ENTERPRISE_SALES_STAGES.map((s) => [rentalStageIdFor(s.id), s.id]));

export function buildRentalSalesStages(): PipelineStage[] {
  return ENTERPRISE_SALES_STAGES.map((s) => ({
    id: rentalStageIdFor(s.id),
    pipelineId: RENTAL_PIPELINE_ID,
    name: s.name,
    order: s.order,
    defaultProbability: s.defaultProbability,
    dealRottingDays: s.dealRottingDays,
    isClosed: s.isClosed,
    isWon: s.isWon,
  }));
}

/** IDs das 6 etapas antigas da Locação (seed até 11/12/2026). */
export const LEGACY_RENTAL_STAGES = {
  LEVANTAMENTO: 'stage-loc-levantamento',
  SIMULACAO: 'stage-loc-simulacao',
  MINUTA: 'stage-loc-minuta',
  REMESSA: 'stage-loc-remessa',
  ATIVA: 'stage-loc-ativa',
  ENCERRADA: 'stage-loc-encerrada',
} as const;

type LegacyRentalKind = keyof typeof LEGACY_RENTAL_STAGES;

const LEGACY_ID_TO_KIND = new Map<string, LegacyRentalKind>(
  (Object.keys(LEGACY_RENTAL_STAGES) as LegacyRentalKind[]).map((k) => [LEGACY_RENTAL_STAGES[k], k])
);

function norm(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Etapa antiga pelo id ou, se o id for desconhecido, pelo nome (ex.: "4. Remessa NF-e (CFOP 5.908) & Ativação"). */
export function legacyRentalStageKind(stageId: string, stageName?: string | null): LegacyRentalKind | null {
  const byId = LEGACY_ID_TO_KIND.get(stageId);
  if (byId) return byId;
  const n = norm(stageName || '');
  if (!n) return null;
  if (n.includes('levantamento')) return 'LEVANTAMENTO';
  if (n.includes('simulacao')) return 'SIMULACAO';
  if (n.includes('minuta')) return 'MINUTA';
  if (n.includes('remessa')) return 'REMESSA';
  if (n.includes('devolucao')) return 'ENCERRADA';
  if (n.includes('locacao ativa')) return 'ATIVA';
  return null;
}

// ---------------------------------------------------------------------------
// Negócios Fechados: etapas = won-workflow
// ---------------------------------------------------------------------------

export const CLOSED_DEALS_PIPELINE_ID = 'pipeline-negocios-fechados';
export const CLOSED_DEALS_PIPELINE_NAME = 'Negócios Fechados';

/** Etapas do funil Negócios Fechados (stage-fech-*), reservadas aos cards do servidor. */
export const CLOSED_STAGE_ID_PREFIX = 'stage-fech-';

export function isClosedPipelineStageId(stageId: unknown): boolean {
  return typeof stageId === 'string' && stageId.trim().toLowerCase().startsWith(CLOSED_STAGE_ID_PREFIX);
}

/**
 * CISO 14/12 (CSR-4): o funil Negócios Fechados só recebe o card aberto pelo servidor no ganho.
 * Um negócio comum (criado ou editado pelo cliente/API/journal) não pode ser criado nele nem movido
 * para ele. Um negócio que já está no funil (card) continua podendo mudar de etapa dentro dele.
 */
export function isClosedPipelineEntryBlocked(
  pipelines: ReadonlyArray<{ id: string; stages?: ReadonlyArray<{ id: string }> | null }>,
  body: Record<string, unknown> | null | undefined,
  existing?: { pipelineId?: string | null } | null
): boolean {
  if (existing && existing.pipelineId === CLOSED_DEALS_PIPELINE_ID) return false;
  const b = body && typeof body === 'object' ? body : {};
  const given = (v: unknown) => v !== undefined && v !== null && !(typeof v === 'string' && v.trim() === '');
  if (given(b.pipelineId) && String(b.pipelineId).trim() === CLOSED_DEALS_PIPELINE_ID) return true;
  if (given(b.stageId)) {
    if (isClosedPipelineStageId(b.stageId)) return true;
    if (!given(b.pipelineId) && !existing) {
      const owner = (pipelines || []).find((p) => p.stages?.some((st) => st.id === b.stageId));
      if (owner?.id === CLOSED_DEALS_PIPELINE_ID) return true;
    }
  }
  return false;
}

/** Funis cujo ganho abre card em Negócios Fechados. */
export const CLOSED_DEAL_SOURCE_PIPELINE_IDS: readonly string[] = [ENTERPRISE_SALES_PIPELINE_ID, RENTAL_PIPELINE_ID];

/** CONTRATO -> stage-fech-contrato; ENTREGA_ACEITE -> stage-fech-entrega-aceite. */
export function closedStageIdForWonWorkflowStage(stage: WonWorkflowStage): string {
  return `stage-fech-${stage.toLowerCase().replace(/_/g, '-')}`;
}

export function wonWorkflowStageForClosedStageId(stageId: string): WonWorkflowStage | null {
  return WON_WORKFLOW_STAGES.find((s) => closedStageIdForWonWorkflowStage(s) === stageId) || null;
}

export const CLOSED_STAGE_CONTRATO = closedStageIdForWonWorkflowStage('CONTRATO');
export const CLOSED_STAGE_EXPEDICAO = closedStageIdForWonWorkflowStage('EXPEDICAO');
export const CLOSED_STAGE_CANCELADO = closedStageIdForWonWorkflowStage('CANCELADO');
export const CLOSED_STAGE_CONCLUIDO = closedStageIdForWonWorkflowStage('CONCLUIDO');

/**
 * Ordem: fluxo (Contrato → Entrega e aceite), Pendências, Pausado, Concluído, Cancelado.
 * Concluído = fechado/ganho (status WON); Cancelado = fechado/não ganho (status LOST).
 * O gatilho de criação ignora este funil (nunca cria card de card).
 */
const CLOSED_ORDER: readonly WonWorkflowStage[] = [
  'CONTRATO',
  'COMPRA',
  'SEPARACAO',
  'FATURAMENTO',
  'EXPEDICAO',
  'ENTREGA_ACEITE',
  'PENDENCIAS',
  'PAUSADO',
  'CONCLUIDO',
  'CANCELADO',
];

export function buildClosedDealsStages(): PipelineStage[] {
  return CLOSED_ORDER.map((stage, idx) => ({
    id: closedStageIdForWonWorkflowStage(stage),
    pipelineId: CLOSED_DEALS_PIPELINE_ID,
    name: WON_WORKFLOW_STAGE_LABELS[stage],
    order: idx + 1,
    defaultProbability: stage === 'CANCELADO' ? 0 : 100,
    dealRottingDays: stage === 'CONCLUIDO' || stage === 'CANCELADO' ? 999 : 7,
    isClosed: stage === 'CONCLUIDO' || stage === 'CANCELADO',
    isWon: stage === 'CONCLUIDO',
  }));
}

// ---------------------------------------------------------------------------
// Upsert de funis (idempotente)
// ---------------------------------------------------------------------------

function stagesMatch(pipe: Pipeline | undefined, expected: PipelineStage[]): boolean {
  if (!pipe || pipe.stages.length !== expected.length) return false;
  return expected.every((e, idx) => {
    const st = pipe.stages[idx];
    return (
      st &&
      st.id === e.id &&
      st.pipelineId === e.pipelineId &&
      st.name === e.name &&
      st.order === e.order &&
      st.defaultProbability === e.defaultProbability &&
      st.dealRottingDays === e.dealRottingDays &&
      Boolean(st.isClosed) === Boolean(e.isClosed) &&
      Boolean(st.isWon) === Boolean(e.isWon)
    );
  });
}

function upsertPipeline(
  state: CrmDatabaseState,
  id: string,
  name: string,
  stages: PipelineStage[],
  nowIso: string
): boolean {
  const existing = state.pipelines.find((p) => p.id === id);
  if (!existing) {
    state.pipelines.push({ id, name, isDefault: false, currency: 'BRL', stages, createdAt: nowIso, updatedAt: nowIso });
    return true;
  }
  if (stagesMatch(existing, stages)) return false;
  existing.stages = stages;
  existing.updatedAt = nowIso;
  return true;
}

// ---------------------------------------------------------------------------
// Heurística "a locação já esteve ativa"
// ---------------------------------------------------------------------------

/** Contrato do ERP que já entrou em vigor (assinado e ativado em algum momento). */
const CONTRACT_STATUSES_THAT_WERE_ACTIVE = new Set(['ATIVO', 'FATURAMENTO', 'RENOVACAO_PROXIMA', 'SUSPENSO', 'ENCERRADO']);

export type RentalActivationEvidence = 'TIMELINE_ATIVA' | 'CONTRATO_ERP' | 'WON_REASON' | null;

/**
 * Um negócio em "Devolução / Perdido" já esteve ativo se QUALQUER um destes for verdadeiro:
 *  1. Timeline: um STAGE_CHANGE do negócio tem fromStageId ou toStageId = stage-loc-ativa
 *     (ou a nova stage-loc-won) — passou por "Locação Ativa".
 *  2. ERP: há contrato de locação com dealId = negócio em status ATIVO, FATURAMENTO,
 *     RENOVACAO_PROXIMA, SUSPENSO ou ENCERRADO (PENDENTE_ASSINATURA/EM_IMPLANTACAO não contam).
 *  3. O negócio tem wonReason preenchido (foi marcado ganho antes de ir para Devolução).
 * "Remessa NF-e & Ativação" sozinha NÃO conta como ativo (é a etapa antes da ativação).
 * Sem evidência => nunca ativou => Perdido.
 */
export function rentalActivationEvidence(state: CrmDatabaseState, deal: Deal): RentalActivationEvidence {
  const activeIds = new Set([LEGACY_RENTAL_STAGES.ATIVA, RENTAL_STAGE_WON]);
  const passedActive = (state.timelineEvents || []).some((e: TimelineEvent) => {
    if (e.dealId !== deal.id || e.type !== 'STAGE_CHANGE') return false;
    const md = (e.metadata || {}) as { fromStageId?: unknown; toStageId?: unknown };
    return activeIds.has(String(md.fromStageId || '')) || activeIds.has(String(md.toStageId || ''));
  });
  if (passedActive) return 'TIMELINE_ATIVA';
  const contracts = state.erp?.rentalContracts || [];
  if (contracts.some((c) => c && c.dealId === deal.id && CONTRACT_STATUSES_THAT_WERE_ACTIVE.has(String(c.status)))) {
    return 'CONTRATO_ERP';
  }
  if (String(deal.wonReason || '').trim()) return 'WON_REASON';
  return null;
}

// ---------------------------------------------------------------------------
// Card em Negócios Fechados
// ---------------------------------------------------------------------------

export type ClosedDealOrigin = 'WON_TRANSITION' | 'MIGRATION_REMESSA' | 'MIGRATION_DEVOLUCAO';

export function closedDealCardIdFor(sourceDealId: string): string {
  return `deal-fechado-${sourceDealId}`;
}

/** Prefixo de id reservado ao servidor: só o ensureClosedDealCard cria ids deste espaço. */
export const CLOSED_CARD_ID_PREFIX = 'deal-fechado-';

/**
 * Chaves de customProperties que só o servidor escreve no card (e o closedDealCardId no negócio de
 * origem). O cliente (PATCH/POST /api/deals e journal do navegador) nunca as define nem as apaga.
 * CISO 14/12: sem isso, um sourceDealId forjado desviava o histórico de outro negócio e um card
 * "pré-registrado" impedia a criação do card verdadeiro.
 */
export const CLOSED_CARD_SERVER_KEYS: readonly string[] = [
  'sourceDealId',
  'sourceDealTitle',
  'sourcePipelineId',
  'sourcePipelineName',
  'closedDealOrigin',
  'closedDealNote',
  'closedDealCardId',
];

/** Card de Negócios Fechados (qualquer um do funil). Fora das contagens de ganho/perda/abertos/rotting. */
export function isClosedDealCard(deal: Pick<Deal, 'pipelineId'> | null | undefined): boolean {
  return deal?.pipelineId === CLOSED_DEALS_PIPELINE_ID;
}

/** Card criado pelo servidor: funil Fechados + id determinístico derivado do sourceDealId. */
export function isSystemClosedDealCard(deal: Pick<Deal, 'id' | 'pipelineId' | 'customProperties'> | null | undefined): boolean {
  if (!deal || deal.pipelineId !== CLOSED_DEALS_PIPELINE_ID) return false;
  const v = deal.customProperties?.sourceDealId;
  return typeof v === 'string' && v.length > 0 && deal.id === closedDealCardIdFor(v);
}

export function findClosedDealCard(state: Pick<CrmDatabaseState, 'deals'>, sourceDealId: string): Deal | undefined {
  const fixedId = closedDealCardIdFor(sourceDealId);
  return (state.deals || []).find((d) => d.pipelineId === CLOSED_DEALS_PIPELINE_ID && d.id === fixedId);
}

/** Negócio de origem do card (histórico por referência), ou null. Só vale para card do servidor. */
export function closedDealSourceId(deal: Pick<Deal, 'id' | 'pipelineId' | 'customProperties'> | null | undefined): string | null {
  if (!isSystemClosedDealCard(deal)) return null;
  return String(deal!.customProperties!.sourceDealId);
}

function pickServerKeys(cp: Record<string, unknown> | undefined | null): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of CLOSED_CARD_SERVER_KEYS) if (cp && Object.prototype.hasOwnProperty.call(cp, k)) out[k] = cp[k];
  return out;
}

/**
 * customProperties vindas do cliente: remove as chaves do servidor e devolve as do registro atual
 * (um PATCH que troca customProperties inteiro não apaga nem forja o vínculo).
 */
export function sanitizeClientDealCustomProperties(
  existing: Pick<Deal, 'customProperties'> | null | undefined,
  incoming: Record<string, unknown> | null | undefined
): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(incoming || {})) {
    if (!CLOSED_CARD_SERVER_KEYS.includes(k)) clean[k] = v;
  }
  return { ...clean, ...pickServerKeys(existing?.customProperties as Record<string, unknown> | undefined) };
}

/**
 * Patch de escrita do cliente sobre um negócio existente: protege vínculo e campos do card do
 * servidor (funil, valor/MRR/TCV sempre 0, sem proposta). Para os demais negócios só protege as
 * chaves reservadas em customProperties.
 */
export function protectClosedDealPatch<T extends Partial<Deal>>(existing: Deal, patch: T): T {
  const out: T = { ...patch };
  if (Object.prototype.hasOwnProperty.call(patch, 'customProperties') || isSystemClosedDealCard(existing)) {
    out.customProperties = sanitizeClientDealCustomProperties(
      existing,
      (patch.customProperties as Record<string, unknown> | undefined) ?? (existing.customProperties as Record<string, unknown> | undefined)
    ) as T['customProperties'];
  }
  if (!isClosedDealCard(existing)) {
    // Negócio comum não entra no funil Negócios Fechados (nem por pipelineId nem por etapa stage-fech-*).
    if (out.pipelineId === CLOSED_DEALS_PIPELINE_ID) {
      out.pipelineId = existing.pipelineId;
      if ('stageId' in out) out.stageId = existing.stageId;
    }
    if ('stageId' in out && isClosedPipelineStageId(out.stageId)) out.stageId = existing.stageId;
  }
  if (isSystemClosedDealCard(existing)) {
    // Card do servidor: não muda de funil (viraria "card de card" ou entraria na receita de Vendas),
    // não ganha valor nem proposta (continuam só no negócio de origem).
    if ('pipelineId' in out) out.pipelineId = existing.pipelineId;
    if ('value' in out) out.value = 0;
    if ('mrr' in out) out.mrr = 0;
    if ('tcv' in out) out.tcv = 0;
    if ('proposalId' in out) out.proposalId = null;
  }
  return out;
}

function idList(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.map((x) => String(x)).filter(Boolean) : [];
}

export interface EnsureClosedDealCardResult {
  card: Deal;
  created: boolean;
}

/**
 * Abre (uma única vez) o card do negócio em Negócios Fechados. Idempotente por sourceDealId:
 * se já existe, devolve o existente sem alterar nada. Nunca copia value/mrr/tcv nem proposalId.
 * Herda dono, empresa e contatos; o histórico fica no negócio de origem (referência sourceDealId).
 */
export function ensureClosedDealCard(
  state: CrmDatabaseState,
  source: Deal,
  options: { stageId?: string; origin?: ClosedDealOrigin; nowIso?: string; reason?: string | null } = {}
): EnsureClosedDealCardResult | null {
  if (!CLOSED_DEAL_SOURCE_PIPELINE_IDS.includes(source.pipelineId)) return null;
  const existing = findClosedDealCard(state, source.id);
  if (existing) return { card: existing, created: false };

  const nowIso = options.nowIso || new Date().toISOString();
  ensureClosedDealsPipeline(state, nowIso);
  const stages = state.pipelines.find((p) => p.id === CLOSED_DEALS_PIPELINE_ID)!.stages;
  const stage = stages.find((s) => s.id === options.stageId) || stages.find((s) => s.id === CLOSED_STAGE_CONTRATO) || stages[0];
  const cancelled = stage.isClosed && !stage.isWon;
  const done = stage.isClosed && stage.isWon;
  const srcCp = (source.customProperties || {}) as Record<string, unknown>;
  const sourcePipe = state.pipelines.find((p) => p.id === source.pipelineId);

  const card: Deal = {
    id: closedDealCardIdFor(source.id),
    title: source.title,
    // Sem valor: a receita/MRR continua só no negócio de origem.
    value: 0,
    currency: source.currency || 'BRL',
    mrr: 0,
    contractMonths: source.contractMonths,
    tcv: 0,
    priority: source.priority,
    dealType: source.dealType,
    pipelineId: CLOSED_DEALS_PIPELINE_ID,
    stageId: stage.id,
    probability: stage.defaultProbability,
    expectedCloseDate: null,
    contactId: source.contactId ?? null,
    companyId: source.companyId ?? null,
    // Sem proposta: o vínculo proposta-negócio é 1:1 e pertence ao negócio de origem.
    proposalId: null,
    ownerId: source.ownerId ?? null,
    ownerName: source.ownerName,
    status: cancelled ? 'LOST' : done ? 'WON' : 'OPEN',
    stageEnteredAt: nowIso,
    lastActivityAt: nowIso,
    closedAt: stage.isClosed ? nowIso : null,
    lostReason: cancelled ? options.reason || 'Locação devolvida após ativação' : null,
    wonReason: null,
    nextBestAction: null,
    customProperties: {
      sourceDealId: source.id,
      sourceDealTitle: source.title,
      sourcePipelineId: source.pipelineId,
      sourcePipelineName: sourcePipe?.name || source.pipelineId,
      closedDealOrigin: options.origin || 'WON_TRANSITION',
      closedDealNote: `Card de pós-venda do negócio "${source.title}" (${source.id}). Valor, MRR e proposta ficam no negócio original.`,
      associatedContactIds: idList(srcCp.associatedContactIds),
      associatedCompanyIds: idList(srcCp.associatedCompanyIds),
      associatedDealIds: [source.id],
    },
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  state.deals.unshift(card);
  source.customProperties = { ...srcCp, closedDealCardId: card.id };
  return { card, created: true };
}

/**
 * Espelha a etapa do fluxo de ganho no card de Negócios Fechados (o card anda junto com o fluxo,
 * como o status do card no ClickUp). Devolve o card alterado ou null quando não há card/etapa.
 */
export function syncClosedDealCardStage(
  state: CrmDatabaseState,
  sourceDealId: string,
  stage: WonWorkflowStage,
  nowIso: string = new Date().toISOString()
): Deal | null {
  const card = findClosedDealCard(state, sourceDealId);
  if (!card) return null;
  const pipe = state.pipelines.find((p) => p.id === CLOSED_DEALS_PIPELINE_ID);
  const st = pipe?.stages.find((s) => s.id === closedStageIdForWonWorkflowStage(stage));
  if (!st || card.stageId === st.id) return null;
  card.stageId = st.id;
  card.probability = st.defaultProbability;
  card.status = st.isClosed ? (st.isWon ? 'WON' : 'LOST') : 'OPEN';
  card.closedAt = st.isClosed ? nowIso : null;
  card.stageEnteredAt = nowIso;
  card.updatedAt = nowIso;
  return card;
}

export function ensureClosedDealsPipeline(state: CrmDatabaseState, nowIso?: string): boolean {
  return upsertPipeline(
    state,
    CLOSED_DEALS_PIPELINE_ID,
    CLOSED_DEALS_PIPELINE_NAME,
    buildClosedDealsStages(),
    nowIso || new Date().toISOString()
  );
}

/** Transição para ganho que abre o card: etapa anterior não-ganha → etapa isWon num funil de origem. */
export function isFirstWonTransition(previous: Deal, next: Deal, pipelines: readonly Pipeline[]): boolean {
  if (!CLOSED_DEAL_SOURCE_PIPELINE_IDS.includes(next.pipelineId)) return false;
  const stageOf = (d: Deal) => pipelines.find((p) => p.id === d.pipelineId)?.stages.find((s) => s.id === d.stageId);
  const nextWon = Boolean(stageOf(next)?.isWon);
  if (!nextWon) return false;
  const prevWon = previous.pipelineId === next.pipelineId && previous.stageId === next.stageId;
  return !prevWon;
}

// ---------------------------------------------------------------------------
// Migração da Locação (idempotente)
// ---------------------------------------------------------------------------

export interface RentalStageChange {
  dealId: string;
  title: string;
  fromStageId: string;
  fromStageName: string;
  toStageId: string;
  closedCard: { id: string; stageId: string } | null;
  activationEvidence?: RentalActivationEvidence;
}

export interface RentalMigrationResult {
  applied: boolean;
  pipelineUpdated: boolean;
  closedPipelineUpdated: boolean;
  dealsMapped: RentalStageChange[];
  unmappedDeals: Array<{ dealId: string; title: string; stageId: string; stageName: string }>;
}

function legacyKindTarget(kind: LegacyRentalKind): string {
  switch (kind) {
    case 'LEVANTAMENTO':
      return RENTAL_STAGE_DISCOVERY;
    case 'SIMULACAO':
      return RENTAL_STAGE_PROPOSAL;
    case 'MINUTA':
      return RENTAL_STAGE_NEGOTIATION;
    case 'REMESSA':
    case 'ATIVA':
      return RENTAL_STAGE_WON;
    case 'ENCERRADA':
      return RENTAL_STAGE_LOST; // ou GANHO + card Cancelado, se já ativou (ver abaixo)
  }
}

const RENTAL_BY_ID = new Map(buildRentalSalesStages().map((s) => [s.id, s]));

export function applyRentalPipelineMigration(state: CrmDatabaseState, options?: { nowIso?: string }): RentalMigrationResult {
  const nowIso = options?.nowIso || new Date().toISOString();
  const before = state.pipelines.find((p) => p.id === RENTAL_PIPELINE_ID);
  const oldStageNames = new Map((before?.stages || []).map((s) => [s.id, s.name]));
  const closedPipelineUpdated = ensureClosedDealsPipeline(state, nowIso);
  const pipelineUpdated = before
    ? upsertPipeline(state, RENTAL_PIPELINE_ID, before.name || RENTAL_PIPELINE_NAME, buildRentalSalesStages(), nowIso)
    : false;
  const dealsMapped: RentalStageChange[] = [];
  const unmappedDeals: RentalMigrationResult['unmappedDeals'] = [];

  for (const deal of [...(state.deals || [])]) {
    if (deal.pipelineId !== RENTAL_PIPELINE_ID) continue;
    if (RENTAL_BY_ID.has(deal.stageId)) continue; // já no fluxo novo
    const fromName = oldStageNames.get(deal.stageId) || deal.stageId;
    const kind = legacyRentalStageKind(deal.stageId, fromName);
    let toId: string | null = null;
    let closedStage: string | null = null;
    let origin: ClosedDealOrigin | undefined;
    let evidence: RentalActivationEvidence | undefined;
    if (kind) {
      toId = legacyKindTarget(kind);
      if (kind === 'REMESSA') {
        closedStage = CLOSED_STAGE_EXPEDICAO;
        origin = 'MIGRATION_REMESSA';
      } else if (kind === 'ENCERRADA') {
        evidence = rentalActivationEvidence(state, deal);
        if (evidence) {
          toId = RENTAL_STAGE_WON;
          closedStage = CLOSED_STAGE_CANCELADO;
          origin = 'MIGRATION_DEVOLUCAO';
        }
      }
    } else {
      // Negócio da Locação com id de Vendas (stage-proposal) ou nome de etapa de Vendas.
      const sales = resolveEnterpriseSalesStageId(deal.stageId, fromName);
      if (sales) toId = rentalStageIdFor(sales);
    }
    if (!toId) {
      unmappedDeals.push({ dealId: deal.id, title: deal.title, stageId: deal.stageId, stageName: fromName });
      continue;
    }
    const target = RENTAL_BY_ID.get(toId)!;
    const fromStageId = deal.stageId;
    deal.stageId = toId;
    if (target.isWon) {
      deal.status = 'WON';
      deal.probability = 100;
      deal.closedAt = deal.closedAt || nowIso;
    } else if (target.isClosed) {
      deal.status = 'LOST';
      deal.probability = 0;
      deal.closedAt = deal.closedAt || nowIso;
    } else {
      deal.status = 'OPEN';
    }
    deal.updatedAt = nowIso;
    let closedCard: RentalStageChange['closedCard'] = null;
    if (closedStage) {
      const r = ensureClosedDealCard(state, deal, {
        stageId: closedStage,
        origin,
        nowIso,
        reason: origin === 'MIGRATION_DEVOLUCAO' ? `Devolução da locação (${fromName})` : null,
      });
      if (r) closedCard = { id: r.card.id, stageId: r.card.stageId };
    }
    dealsMapped.push({
      dealId: deal.id,
      title: deal.title,
      fromStageId,
      fromStageName: fromName,
      toStageId: toId,
      closedCard,
      ...(kind === 'ENCERRADA' ? { activationEvidence: evidence ?? null } : {}),
    });
  }

  return {
    applied: pipelineUpdated || closedPipelineUpdated || dealsMapped.length > 0,
    pipelineUpdated,
    closedPipelineUpdated,
    dealsMapped,
    unmappedDeals,
  };
}

export interface UnifiedPipelinesMigrationResult {
  applied: boolean;
  sales: StageMigrationResult;
  rental: RentalMigrationResult;
}

/**
 * Migração completa (Vendas 9 etapas + Locação 9 etapas + Negócios Fechados). Idempotente.
 * Chamada em todo carregamento de estado do repositório (arquivo local e crm_state_v1 do Postgres).
 */
export function applyUnifiedPipelinesMigration(state: CrmDatabaseState, options?: { nowIso?: string }): UnifiedPipelinesMigrationResult {
  if (!Array.isArray(state.pipelines)) state.pipelines = [];
  if (!Array.isArray(state.deals)) state.deals = [];
  const sales = applySalesPipelineStageMigration(state, options);
  const rental = applyRentalPipelineMigration(state, options);
  return { applied: sales.applied || rental.applied, sales, rental };
}

/** Etapa equivalente de Vendas para uma etapa da Locação (ou a própria, se já for de Vendas). */
export function salesStageIdForRental(stageId: string): string | null {
  return RENTAL_TO_SALES.get(stageId) || null;
}

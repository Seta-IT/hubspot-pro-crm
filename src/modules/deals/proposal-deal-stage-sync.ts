// Regra 5 (Marcéllo, 02/12/2026): aprovação ou recusa da proposta muda a etapa do negócio sozinha.
// APROVADA / CONVERTIDA_CONTRATO -> etapa "ganho" do funil do negócio; RECUSADA -> etapa "perdido".
// Puro sobre uma interface mínima do repositório (sem import do repositório: evita ciclo).
import type { Deal, Pipeline, PipelineStage } from '../../db/types';
import { dealLinkedProposalId } from './proposal-deal-link';

export type ProposalOutcome = 'WON' | 'LOST';

export function proposalOutcomeForStatus(status: unknown): ProposalOutcome | null {
  const s = String(status || '').trim().toUpperCase();
  if (s === 'APROVADA' || s === 'CONVERTIDA_CONTRATO') return 'WON';
  if (s === 'RECUSADA') return 'LOST';
  return null;
}

/** Etapa de ganho/perda do funil: marcada isWon / isClosed&&!isWon; fallback stage-won/stage-lost. */
export function outcomeStageForPipeline(pipeline: Pipeline | undefined, outcome: ProposalOutcome): PipelineStage | undefined {
  const stages = pipeline?.stages || [];
  if (outcome === 'WON') return stages.find((s) => s.isWon) || stages.find((s) => s.id === 'stage-won');
  return stages.find((s) => s.isClosed && !s.isWon) || stages.find((s) => s.id === 'stage-lost');
}

export interface DealStageSyncRepo {
  getDealById(id: string): Deal | undefined | null;
  getPipelineById(id: string): Pipeline | undefined;
  updateDeal(id: string, patch: Partial<Deal>): Deal | null;
}

export interface DealStageSyncResult {
  dealId: string;
  outcome: ProposalOutcome;
  fromStageId: string;
  toStageId: string;
}

/**
 * Move o negócio vinculado para a etapa de ganho/perda. Chamado quando o status da proposta muda;
 * só age num desfecho (aprovada/recusada) e se o negócio ainda não está nessa etapa. Nunca lança: a proposta é a fonte da verdade.
 */
export function syncDealStageForProposalStatus(
  repo: DealStageSyncRepo,
  input: {
    dealId: string | null | undefined;
    proposalCode: string;
    /** CISO 02/12: id da proposta. Com ele, um negócio ligado a OUTRA proposta nunca é movido (dealId forjado). */
    proposalId?: string | null;
    previousStatus: unknown;
    nextStatus: unknown;
    reason?: string | null;
  }
): DealStageSyncResult | null {
  try {
    const outcome = proposalOutcomeForStatus(input.nextStatus);
    if (!outcome || !input.dealId) return null;
    const deal = repo.getDealById(input.dealId);
    if (!deal) return null;
    // CISO 02/12: o negócio só anda pela proposta a que ele pertence (vínculo nos dois sentidos).
    const owner = dealLinkedProposalId(deal);
    if (input.proposalId && owner && owner !== input.proposalId) return null;
    const stage = outcomeStageForPipeline(repo.getPipelineById(deal.pipelineId), outcome);
    if (!stage || stage.id === deal.stageId) return null;
    const reason = String(input.reason || '').trim();
    const updated = repo.updateDeal(deal.id, {
      stageId: stage.id,
      ...(outcome === 'WON'
        ? { wonReason: deal.wonReason || `Proposta ${input.proposalCode} aprovada` }
        : { lostReason: deal.lostReason || reason || `Proposta ${input.proposalCode} recusada` }),
    });
    if (!updated) return null;
    return { dealId: deal.id, outcome, fromStageId: deal.stageId, toStageId: stage.id };
  } catch {
    return null;
  }
}

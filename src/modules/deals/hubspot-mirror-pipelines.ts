// Funis espelho do HubSpot (portal 4369067): 'Vendas' e 'Locações Serviços'.
// Garantidos de forma idempotente na hidratação (arquivo) e na carga do Postgres (crm_state_v1).
// Nunca apaga, renomeia ou altera os funis existentes.
import type { CrmDatabaseState, Pipeline, PipelineStage } from '../../db/types';

export const HUBSPOT_VENDAS_PIPELINE_ID = 'pipe-hubspot-vendas';
export const HUBSPOT_LOCACOES_PIPELINE_ID = 'pipe-hubspot-locacoes-servicos';
export const HUBSPOT_MIRROR_PIPELINE_IDS: readonly string[] = [HUBSPOT_VENDAS_PIPELINE_ID, HUBSPOT_LOCACOES_PIPELINE_ID];

type StageSpec = [name: string, hubspotStageId: string, probability: number, kind?: 'won' | 'lost'];

function buildStages(pipelineId: string, specs: StageSpec[]): PipelineStage[] {
  return specs.map(([name, hubspotStageId, defaultProbability, kind], i) => ({
    id: `stage-hs-${hubspotStageId}`,
    pipelineId,
    name,
    order: i + 1,
    defaultProbability,
    dealRottingDays: 14,
    isClosed: kind === 'won' || kind === 'lost',
    isWon: kind === 'won',
    hubspotStageId,
  }));
}

export function buildHubspotMirrorPipelines(nowIso: string = new Date().toISOString()): Pipeline[] {
  return [
    {
      id: HUBSPOT_VENDAS_PIPELINE_ID,
      name: 'Vendas',
      isDefault: false,
      hubspotPipelineId: 'default',
      currency: 'BRL',
      createdAt: nowIso,
      updatedAt: nowIso,
      stages: buildStages(HUBSPOT_VENDAS_PIPELINE_ID, [
        ['Lead Gerado', 'appointmentscheduled', 10],
        ['Reunião Agendada', '1341580032', 20],
        ['Aguardando Proposta', '20205433', 20],
        ['Proposta Enviada', 'qualifiedtobuy', 30],
        ['Negociação', '10765435', 40],
        ['FUP', '55772800', 10],
        ['Final FuP', '222315381', 20],
        ['Ganho', '20072970', 100, 'won'],
        ['Perdido', '55522584', 0, 'lost'],
      ]),
    },
    {
      id: HUBSPOT_LOCACOES_PIPELINE_ID,
      name: 'Locações Serviços',
      isDefault: false,
      hubspotPipelineId: '9501279',
      currency: 'BRL',
      createdAt: nowIso,
      updatedAt: nowIso,
      stages: buildStages(HUBSPOT_LOCACOES_PIPELINE_ID, [
        ['Lead Gerado', '9501281', 40],
        ['Reunião Agendada', '1374787152', 20],
        ['Aguardando Proposta', '9501282', 60],
        ['Proposta Enviada', '9501283', 80],
        ['Negociação', '14236287', 20],
        ['FUP', '55787052', 10],
        ['Final FuP', '222285129', 20],
        ['Ganho', '14236286', 100, 'won'],
        ['Pós-venda - cross+upsell', '222271749', 50],
        ['Perdido', '55587368', 0, 'lost'],
      ]),
    },
  ];
}

/**
 * Adiciona os funis espelho que faltarem (por id). Se o funil já existe, só completa
 * hubspotPipelineId/hubspotStageId ausentes e etapas ausentes (por id); não renomeia nada.
 * Retorna true se algo mudou.
 */
export function ensureHubspotMirrorPipelines(
  state: { pipelines?: Pipeline[] } | null | undefined,
  options?: { nowIso?: string }
): boolean {
  if (!state) return false;
  if (!Array.isArray(state.pipelines)) state.pipelines = [];
  let changed = false;
  for (const mirror of buildHubspotMirrorPipelines(options?.nowIso)) {
    const existing = state.pipelines.find((p) => p && p.id === mirror.id);
    if (!existing) {
      state.pipelines.push(mirror);
      changed = true;
      continue;
    }
    if (!existing.hubspotPipelineId && mirror.hubspotPipelineId) {
      existing.hubspotPipelineId = mirror.hubspotPipelineId;
      changed = true;
    }
    if (!Array.isArray(existing.stages)) {
      existing.stages = [];
      changed = true;
    }
    for (const ms of mirror.stages) {
      const st = existing.stages.find((s) => s && (s.id === ms.id || s.hubspotStageId === ms.hubspotStageId));
      if (!st) {
        existing.stages.push({ ...ms });
        changed = true;
      } else if (!st.hubspotStageId) {
        st.hubspotStageId = ms.hubspotStageId;
        changed = true;
      }
    }
  }
  return changed;
}

/** Normaliza contactIds de um negócio: strings não vazias, sem duplicatas, com o contactId principal incluído. */
export function normalizeDealContactIds(contactIds: unknown, contactId?: unknown): string[] | undefined {
  if (contactIds === undefined) return undefined;
  if (contactIds !== undefined && !Array.isArray(contactIds)) return undefined;
  const out: string[] = [];
  const primary = typeof contactId === 'string' ? contactId.trim() : '';
  if (primary) out.push(primary);
  for (const v of Array.isArray(contactIds) ? contactIds : []) {
    const id = typeof v === 'string' ? v.trim() : '';
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

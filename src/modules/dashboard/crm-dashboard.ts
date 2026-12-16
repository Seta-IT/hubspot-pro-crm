// ============================================================================
// Painel do CRM (Início, Previsão e Painéis) com dados reais do STI-hub.
// Paridade HubSpot (16/12/2026): substitui os números fixos do OverviewAiCopilotTab.
//  - Tudo é calculado a partir dos negócios, contatos e atividades do estado.
//  - Cards de "Negócios Fechados" (cópias do negócio de origem) ficam de fora para não contar
//    a mesma receita duas vezes.
//  - Previsão no padrão do HubSpot: categoria de previsão por negócio (manual ou derivada da
//    probabilidade) e meta por vendedor por mês.
// ============================================================================
import type { Contact, Deal, Pipeline, SalesGoal, TimelineEvent, DealForecastCategory } from '../../db/types';
import { isSystemClosedDealCard } from '../deals/unified-pipelines';

export const FORECAST_CATEGORIES: { id: DealForecastCategory; label: string }[] = [
  { id: 'PIPELINE', label: 'Pipeline' },
  { id: 'BEST_CASE', label: 'Melhor cenário' },
  { id: 'COMMIT', label: 'Compromisso' },
  { id: 'CLOSED_WON', label: 'Fechado' },
  { id: 'OMIT', label: 'Omitir' },
];

const MONTH_LABELS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];

export const LIFECYCLE_LABELS: Record<string, string> = {
  SUBSCRIBER: 'Assinante',
  LEAD: 'Lead',
  MQL: 'Lead qualificado para marketing (MQL)',
  SQL: 'Lead qualificado para vendas (SQL)',
  OPPORTUNITY: 'Oportunidade',
  CUSTOMER: 'Cliente',
  EVANGELIST: 'Evangelista',
  OTHER: 'Outro',
};

const ACTIVITY_LABELS: Record<string, string> = {
  NOTE: 'Nota',
  EMAIL: 'E-mail',
  CALL: 'Chamada',
  TASK: 'Tarefa',
  MEETING: 'Reunião',
  STAGE_CHANGE: 'Mudança de etapa',
};

export interface DashboardInput {
  deals: Deal[];
  pipelines: Pipeline[];
  contacts: Contact[];
  timelineEvents: TimelineEvent[];
  goals: SalesGoal[];
  now: Date;
  /** Filtro de escopo (vendedor com escopo PROPRIOS/EQUIPE). Ausente = vê tudo. */
  canSeeDeal?: (d: Deal) => boolean;
  canSeeContact?: (c: Contact) => boolean;
  canSeeEvent?: (e: TimelineEvent) => boolean;
  /** Período da previsão e das metas. */
  forecastPeriod?: 'month' | 'quarter';
  /** Mês de referência AAAA-MM (padrão: mês atual em Brasília). */
  forecastRef?: string;
  /** Rótulo do canal de aquisição (valor interno do HubSpot => rótulo da lista). */
  originLabel?: (raw: string) => string;
}

/** Mês AAAA-MM no fuso de Brasília (UTC-3). */
export function brMonthKey(iso: string | Date | null | undefined): string | null {
  if (!iso) return null;
  const t = typeof iso === 'string' ? Date.parse(iso) : iso.getTime();
  if (!Number.isFinite(t)) return null;
  return new Date(t - 3 * 3600000).toISOString().slice(0, 7);
}

export function shiftBrMonth(key: string, delta: number): string {
  const [y, m] = key.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return d.toISOString().slice(0, 7);
}

/** Meses (AAAA-MM) cobertos pelo período da previsão que contém `ref`. */
export function periodMonths(ref: string, period: 'month' | 'quarter'): string[] {
  if (period === 'month') return [ref];
  const [y, m] = ref.split('-').map(Number);
  const qStart = Math.floor((m - 1) / 3) * 3 + 1;
  return [0, 1, 2].map((i) => `${y}-${String(qStart + i).padStart(2, '0')}`);
}

const isForecastCategory = (v: unknown): v is DealForecastCategory =>
  typeof v === 'string' && FORECAST_CATEGORIES.some((c) => c.id === v);

/**
 * Categoria de previsão do negócio, como no HubSpot:
 *  1. ganho => Fechado; perdido => Omitir;
 *  2. categoria manual do negócio;
 *  3. categoria da etapa (configurada no pipeline);
 *  4. derivada da probabilidade: >= 70% Compromisso, >= 40% Melhor cenário, senão Pipeline.
 */
export function dealForecastCategory(deal: Deal, pipelines: Pipeline[]): DealForecastCategory {
  if (deal.status === 'WON') return 'CLOSED_WON';
  if (deal.status === 'LOST') return 'OMIT';
  if (isForecastCategory(deal.forecastCategory)) return deal.forecastCategory;
  const stage = pipelines.find((p) => p.id === deal.pipelineId)?.stages.find((s) => s.id === deal.stageId);
  if (stage && isForecastCategory(stage.forecastCategory)) return stage.forecastCategory;
  const p = Number(deal.probability) || 0;
  if (p >= 70) return 'COMMIT';
  if (p >= 40) return 'BEST_CASE';
  return 'PIPELINE';
}

/** Canal de aquisição do negócio (campo do HubSpot) ou a origem do contato principal. */
function dealOrigin(deal: Deal, contactById: Map<string, Contact>): string {
  const cp = deal.customProperties || {};
  const fromDeal = cp.canal_de_aquisicao ?? cp.canalDeAquisicao ?? cp.leadSource;
  if (typeof fromDeal === 'string' && fromDeal.trim()) return fromDeal.trim();
  const c = deal.contactId ? contactById.get(deal.contactId) : undefined;
  if (c) {
    const ccp = c.customProperties || {};
    const v = c.utmSource || ccp.inboundSource || ccp.formSource || ccp.hs_analytics_source;
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return 'Não informado';
}

const ownerKey = (d: { ownerId?: string | null; ownerName?: string | null }) => d.ownerId || 'sem-dono';

export function buildCrmDashboard(input: DashboardInput) {
  const { pipelines, now } = input;
  const deals = input.deals.filter((d) => !isSystemClosedDealCard(d) && (!input.canSeeDeal || input.canSeeDeal(d)));
  const contacts = input.canSeeContact ? input.contacts.filter(input.canSeeContact) : input.contacts;
  const contactById = new Map(input.contacts.map((c) => [c.id, c] as const));
  const pipelineName = new Map(pipelines.map((p) => [p.id, p.name] as const));
  const currentMonth = brMonthKey(now)!;

  // 1) Evolução mensal (últimos 6 meses): valor criado e valor ganho por mês.
  const months = Array.from({ length: 6 }, (_, i) => shiftBrMonth(currentMonth, i - 5));
  const trend = months.map((m) => ({ month: m, label: MONTH_LABELS[Number(m.slice(5)) - 1], createdValue: 0, createdCount: 0, wonValue: 0, wonCount: 0 }));
  const trendByMonth = new Map(trend.map((t) => [t.month, t] as const));
  for (const d of deals) {
    const c = trendByMonth.get(brMonthKey(d.createdAt) || '');
    if (c) {
      c.createdValue += Number(d.value) || 0;
      c.createdCount += 1;
    }
    if (d.status === 'WON') {
      const w = trendByMonth.get(brMonthKey(d.closedAt || d.updatedAt) || '');
      if (w) {
        w.wonValue += Number(d.value) || 0;
        w.wonCount += 1;
      }
    }
  }

  // 2) Desempenho por pipeline.
  const pipeAgg = new Map<string, { pipelineId: string; name: string; openValue: number; openCount: number; wonValue: number; wonCount: number; lostCount: number }>();
  for (const d of deals) {
    const a =
      pipeAgg.get(d.pipelineId) ||
      { pipelineId: d.pipelineId, name: pipelineName.get(d.pipelineId) || d.pipelineId, openValue: 0, openCount: 0, wonValue: 0, wonCount: 0, lostCount: 0 };
    if (d.status === 'OPEN') {
      a.openValue += Number(d.value) || 0;
      a.openCount += 1;
    } else if (d.status === 'WON') {
      a.wonValue += Number(d.value) || 0;
      a.wonCount += 1;
    } else a.lostCount += 1;
    pipeAgg.set(d.pipelineId, a);
  }
  const pipelinePerformance = [...pipeAgg.values()]
    .map((p) => ({ ...p, winRate: p.wonCount + p.lostCount > 0 ? Math.round((p.wonCount / (p.wonCount + p.lostCount)) * 100) : null }))
    .sort((a, b) => b.openValue - a.openValue);

  // 3) Origem dos negócios (canal de aquisição).
  const originAgg = new Map<string, { origin: string; dealCount: number; wonCount: number; value: number }>();
  for (const d of deals) {
    const raw = dealOrigin(d, contactById);
    const o = input.originLabel && raw !== 'Não informado' ? input.originLabel(raw) || raw : raw;
    const a = originAgg.get(o) || { origin: o, dealCount: 0, wonCount: 0, value: 0 };
    a.dealCount += 1;
    if (d.status === 'WON') a.wonCount += 1;
    a.value += Number(d.value) || 0;
    originAgg.set(o, a);
  }
  const origins = [...originAgg.values()].sort((a, b) => b.dealCount - a.dealCount);

  // 4) Contatos por fase do ciclo de vida.
  const lifeAgg = new Map<string, number>();
  for (const c of contacts) {
    const k = String(c.lifecycleStage || 'OTHER');
    lifeAgg.set(k, (lifeAgg.get(k) || 0) + 1);
  }
  const lifecycle = [...lifeAgg.entries()]
    .map(([stage, count]) => ({ stage, label: LIFECYCLE_LABELS[stage] || stage, count }))
    .sort((a, b) => b.count - a.count);

  // 5) Atividades recentes.
  const events = (input.canSeeEvent ? input.timelineEvents.filter(input.canSeeEvent) : input.timelineEvents)
    .filter((e) => ACTIVITY_LABELS[e.type])
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, 8);
  const dealTitle = new Map(input.deals.map((d) => [d.id, d.title] as const));
  const recentActivities = events.map((e) => {
    const c = e.contactId ? contactById.get(e.contactId) : undefined;
    return {
      id: e.id,
      type: e.type,
      typeLabel: ACTIVITY_LABELS[e.type],
      title: e.title,
      actor: e.actor,
      createdAt: e.createdAt,
      dealId: e.dealId,
      contactId: e.contactId,
      relatedLabel: (e.dealId && dealTitle.get(e.dealId)) || (c ? `${c.firstName || ''} ${c.lastName || ''}`.trim() : null),
    };
  });

  // 6) Previsão e metas por vendedor.
  const forecast = buildForecast(deals, pipelines, input.goals, input.forecastPeriod || 'month', input.forecastRef || currentMonth);

  return {
    generatedAt: now.toISOString(),
    monthlyTrend: trend,
    pipelinePerformance,
    origins,
    lifecycle,
    totalContacts: contacts.length,
    recentActivities,
    forecast,
  };
}

export function buildForecast(deals: Deal[], pipelines: Pipeline[], goals: SalesGoal[], period: 'month' | 'quarter', ref: string) {
  const monthsIn = new Set(periodMonths(ref, period));
  type Row = {
    ownerId: string;
    ownerName: string;
    goal: number | null;
    closedWon: number;
    commit: number;
    bestCase: number;
    pipeline: number;
    dealCount: number;
  };
  const rows = new Map<string, Row>();
  const row = (id: string, name: string) => {
    let r = rows.get(id);
    if (!r) {
      r = { ownerId: id, ownerName: name, goal: null, closedWon: 0, commit: 0, bestCase: 0, pipeline: 0, dealCount: 0 };
      rows.set(id, r);
    }
    if (!r.ownerName && name) r.ownerName = name;
    return r;
  };
  for (const g of goals) {
    if (!monthsIn.has(g.month)) continue;
    const r = row(g.ownerId, g.ownerName || '');
    r.goal = (r.goal || 0) + (Number(g.value) || 0);
  }
  for (const d of deals) {
    const cat = dealForecastCategory(d, pipelines);
    if (cat === 'OMIT') continue;
    const when = d.status === 'WON' ? brMonthKey(d.closedAt || d.updatedAt) : brMonthKey(d.expectedCloseDate);
    if (!when || !monthsIn.has(when)) continue;
    const r = row(ownerKey(d), d.ownerName || (d.ownerId ? '' : 'Sem proprietário'));
    const v = Number(d.value) || 0;
    r.dealCount += 1;
    if (cat === 'CLOSED_WON') r.closedWon += v;
    else if (cat === 'COMMIT') r.commit += v;
    else if (cat === 'BEST_CASE') r.bestCase += v;
    else r.pipeline += v;
  }
  const owners = [...rows.values()]
    .map((r) => ({
      ...r,
      ownerName: r.ownerName || r.ownerId,
      attainmentPct: r.goal && r.goal > 0 ? Math.round((r.closedWon / r.goal) * 100) : null,
      /** Projeção = fechado + compromisso (padrão do HubSpot). */
      projected: r.closedWon + r.commit,
    }))
    .sort((a, b) => b.closedWon + b.commit - (a.closedWon + a.commit));
  const sum = (k: 'closedWon' | 'commit' | 'bestCase' | 'pipeline') => owners.reduce((s, r) => s + r[k], 0);
  const goalTotal = owners.reduce((s, r) => s + (r.goal || 0), 0);
  return {
    period,
    ref,
    months: [...monthsIn],
    categories: FORECAST_CATEGORIES,
    totals: {
      goal: goalTotal || null,
      closedWon: sum('closedWon'),
      commit: sum('commit'),
      bestCase: sum('bestCase'),
      pipeline: sum('pipeline'),
      attainmentPct: goalTotal > 0 ? Math.round((sum('closedWon') / goalTotal) * 100) : null,
    },
    owners,
  };
}

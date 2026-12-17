'use client';

import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  Settings,
  TrendingUp,
  Users,
  Briefcase,
  Target,
  Workflow,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  AiInsightsReport,
  HiddenOpportunityItem,
} from '../../modules/ai-insights/ai-insights-service';
import { formatBRL } from './ui-helpers';

interface OverviewAiCopilotTabProps {
  report: AiInsightsReport | null;
  userName?: string;
  loading: boolean;
  onRefresh: () => void;
  onAskQuestion: (question: string) => Promise<void>;
  askingQuestion: boolean;
  onNavigateToDeals: () => void;
  onNavigateToContacts: (contactId?: string) => void;
  onNavigateToDataHealth: () => void;
  onNavigateToErpSection?: (section: string) => void;
  onNavigateToServiceDesk?: () => void;
  onNavigateToAutomations?: () => void;
  onNavigateToMarketingForms?: () => void;
  onConvertOpportunityToDeal: (opp: HiddenOpportunityItem) => Promise<void>;
  onRegisterQuickFollowUp: (item: {
    dealId: string | null;
    contactId: string | null;
    title: string;
    channel: string;
    message: string;
  }) => Promise<void>;
  contactsCount?: number;
  companiesCount?: number;
  dealsCount?: number;
  formsCount?: number;
  automationsCount?: number;
  healthScore?: number;
  onNavigateToForecast?: () => void;
}

/** Resposta de GET /api/dashboard/crm (src/modules/dashboard/crm-dashboard.ts). */
interface CrmDashboardData {
  monthlyTrend: { month: string; label: string; createdValue: number; createdCount: number; wonValue: number; wonCount: number }[];
  pipelinePerformance: { pipelineId: string; name: string; openValue: number; openCount: number; wonValue: number; wonCount: number; lostCount: number; winRate: number | null }[];
  origins: { origin: string; dealCount: number; wonCount: number; value: number }[];
  lifecycle: { stage: string; label: string; count: number }[];
  totalContacts: number;
  recentActivities: { id: string; type: string; typeLabel: string; title: string; actor: string; createdAt: string; relatedLabel: string | null }[];
  forecast: {
    period: 'month' | 'quarter';
    owners: { ownerId: string; ownerName: string; goal: number | null; closedWon: number; commit: number; attainmentPct: number | null }[];
    totals: { goal: number | null; closedWon: number; commit: number };
  };
}

const CHART_COLORS = ['#0d2b4e', '#0091ae', '#16a34a', '#D9541E', '#7c3aed', '#64748b'];

function EmptyChart({ text }: { text: string }) {
  return <div className="py-8 text-center text-xs text-slate-400">{text}</div>;
}

const CRM_CHART_CATALOG = [
  { id: 'CRM_DEALS_FUNNEL', label: 'Gráfico 1 (CRM): Funil de Negócios por Etapa (Deals Pipeline)' },
  { id: 'CRM_PIPELINE_GROWTH', label: 'Gráfico 2 (CRM): Evolução de Pipeline & Receita Comercial (Sales Hub)' },
  { id: 'CRM_PIPELINES_PERFORMANCE', label: 'Gráfico 3 (CRM): Performance por Pipeline Comercial' },
  { id: 'CRM_MARKETING_ORIGINS', label: 'Gráfico 4 (CRM): Origem dos Negócios (Canal de Aquisição)' },
  { id: 'CRM_LIFECYCLE_DONUT', label: 'Gráfico 5 (CRM): Contatos & Empresas CRM por Ciclo de Vida (MQL / SQL)' },
  { id: 'CRM_DATA_HEALTH', label: 'Gráfico 6 (CRM): Saúde da Base CRM (Data Health Score Exclusivo CRM)' },
  { id: 'CRM_RECENT_ACTIVITIES', label: 'Gráfico 7 (CRM): Atividades & Tarefas Comerciais Recentes (Follow-ups)' },
  { id: 'CRM_QUOTA_ATTAINMENT', label: 'Gráfico 8 (CRM): Metas por Vendedor no Mês (Previsão)' },
];

function greeting(): string {
  const h = new Date().getHours();
  if (h < 12) return 'Bom dia';
  if (h < 18) return 'Boa tarde';
  return 'Boa noite';
}

export default function OverviewAiCopilotTab({
  report,
  userName,
  onNavigateToDeals,
  onNavigateToContacts,
  onNavigateToDataHealth,
  onNavigateToAutomations,
  onNavigateToMarketingForms,
  contactsCount = 0,
  companiesCount = 0,
  dealsCount = 0,
  formsCount = 0,
  automationsCount = 0,
  healthScore,
  onNavigateToForecast,
}: OverviewAiCopilotTabProps) {
  const [dash, setDash] = useState<CrmDashboardData | null>(null);
  const [dashError, setDashError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const r = await fetch('/api/dashboard/crm', { headers: { 'Content-Type': 'application/json' } });
        const j = await r.json().catch(() => ({}));
        if (!alive) return;
        if (!r.ok) setDashError(String(j?.error || `Erro ${r.status}`));
        else setDash(j?.data as CrmDashboardData);
      } catch {
        if (alive) setDashError('Falha de conexão ao carregar o painel.');
      }
    })();
    return () => {
      alive = false;
    };
  }, [report]);
  const loadingText = dashError ? `Não foi possível carregar: ${dashError}` : 'Carregando dados...';
  const [showCustomizer, setShowCustomizer] = useState(false);
  const [enabledCharts, setEnabledCharts] = useState<Record<string, boolean>>(() => {
    const defaults: Record<string, boolean> = {
      CRM_DEALS_FUNNEL: true,
      CRM_PIPELINE_GROWTH: true,
      CRM_PIPELINES_PERFORMANCE: true,
      CRM_MARKETING_ORIGINS: true,
      CRM_LIFECYCLE_DONUT: true,
      CRM_DATA_HEALTH: true,
      CRM_RECENT_ACTIVITIES: true,
      CRM_QUOTA_ATTAINMENT: true,
    };
    if (typeof window !== 'undefined') {
      try {
        const saved = window.localStorage.getItem('sti_hub_crm_only_charts_v3');
        if (saved) return { ...defaults, ...JSON.parse(saved) };
      } catch {
        // ignore
      }
    }
    return defaults;
  });

  const toggleChart = (id: string) => {
    setEnabledCharts((prev) => {
      const next = { ...prev, [id]: !prev[id] };
      if (typeof window !== 'undefined') {
        try {
          window.localStorage.setItem('sti_hub_crm_only_charts_v3', JSON.stringify(next));
        } catch {
          // ignore
        }
      }
      return next;
    });
  };

  const openPipeline = report?.revenueForecast.totalOpenPipelineValue ?? 0;
  const weightedForecast = report?.revenueForecast.weightedPipelineValue ?? 0;
  const wonRevenue = report?.revenueForecast.closedWonValue ?? 0;
  const stages = report?.funnelBottlenecks ?? [];
  const wonTotal = (dash?.pipelinePerformance || []).reduce((s, p) => s + p.wonCount, 0);
  const lostTotal = (dash?.pipelinePerformance || []).reduce((s, p) => s + p.lostCount, 0);
  const winRate = wonTotal + lostTotal > 0 ? Math.round((wonTotal / (wonTotal + lostTotal)) * 100) : null;
  const ticketMedio = wonTotal > 0 ? wonRevenue / wonTotal : null;
  const crmMonthlyTrend = (dash?.monthlyTrend || []).map((m) => ({ month: m.label, pipelineCriado: m.createdValue, dealsGanhos: m.wonValue }));

  // SVG 1: Deals Funnel Horizontal Bars (CRM)
  const renderDealsFunnelSvg = () => {
    const list = stages.slice(0, 5);
    if (list.length === 0) return <EmptyChart text={report ? 'Nenhum negócio aberto.' : 'Carregando dados...'} />;
    const maxVal = Math.max(1, ...list.map((st) => st.totalValue));
    const colors = ['#1e3a6e', '#0091ae', '#0284c7', '#D9541E', '#16a34a'];
    return (
      <div className="space-y-3 py-2">
        {list.map((st, idx) => {
          // Etapa sem valor fica sem barra; as demais têm um mínimo para continuarem visíveis.
          const pct = st.totalValue > 0 ? Math.max(4, Math.round((st.totalValue / maxVal) * 100)) : 0;
          return (
            <div key={st.stageId} className="space-y-1">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-700 truncate">{st.stageName}</span>
                <span className="font-semibold text-slate-900">
                  {formatBRL(st.totalValue)}{' '}
                  <span className="text-slate-400 font-semibold">({st.dealCount} negócios)</span>
                </span>
              </div>
              <div className="w-full h-3.5 bg-slate-100 rounded-full overflow-hidden">
                <div
                  className="h-full rounded-full transition-all"
                  style={{ width: `${pct}%`, backgroundColor: colors[idx % colors.length] }}
                />
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  // SVG 2: Evolução de Pipeline & Receita Comercial (Sales Hub)
  const renderPipelineGrowthSvg = () => {
    if (!dash) return <EmptyChart text={loadingText} />;
    const W = 540;
    const H = 185;
    const pad = 28;
    const maxVal = Math.max(1, ...crmMonthlyTrend.map((d) => d.pipelineCriado)) * 1.1;
    const step = (W - pad * 2) / crmMonthlyTrend.length;
    const scale = (v: number) => (v / maxVal) * (H - 36);
    const base = H - 12;
    const pts = crmMonthlyTrend
      .map((d, i) => `${pad + step * i + step / 2},${base - scale(d.dealsGanhos)}`)
      .join(' ');

    return (
      <svg viewBox={`0 0 ${W} ${H + 22}`} className="w-full h-52">
        <line x1={pad} x2={W - pad} y1={base} y2={base} stroke="#e2e8f0" strokeWidth="1.5" />
        {crmMonthlyTrend.map((d, i) => {
          const x = pad + step * i + step / 2;
          const hPipe = scale(d.pipelineCriado);
          const hWon = scale(d.dealsGanhos);
          return (
            <g key={d.month}>
              <rect x={x - 15} y={base - hPipe} width={13} height={hPipe} fill="#0091ae" rx={2} />
              <rect x={x + 2} y={base - hWon} width={13} height={hWon} fill="#16a34a" rx={2} />
              <text x={x} y={H + 16} textAnchor="middle" fontSize="11" fill="#64748b" fontWeight="600">
                {d.month}
              </text>
            </g>
          );
        })}
        <polyline points={pts} fill="none" stroke="#D9541E" strokeWidth="2.5" />
      </svg>
    );
  };

  // SVG 3: Performance por Pipeline Comercial (CRM) — valor em aberto por pipeline
  const renderPipelinesPerformance = () => {
    if (!dash) return <EmptyChart text={loadingText} />;
    const pipes = dash.pipelinePerformance.filter((p) => p.openCount > 0 || p.wonCount > 0).slice(0, 6);
    if (pipes.length === 0) return <EmptyChart text="Nenhum negócio nos pipelines." />;
    const maxV = Math.max(1, ...pipes.map((p) => p.openValue));
    return (
      <div className="space-y-3 py-2">
        {pipes.map((p, i) => (
          <div key={p.pipelineId} className="space-y-1">
            <div className="flex items-center justify-between text-xs gap-2">
              <span className="font-semibold text-slate-800 truncate">{p.name}</span>
              <span className="font-semibold text-slate-900 shrink-0">
                {formatBRL(p.openValue)} <span className="text-slate-400 font-semibold">({p.openCount} abertos{p.winRate !== null ? ` • ${p.winRate}% de ganho` : ''})</span>
              </span>
            </div>
            <div className="w-full h-3.5 bg-slate-100 rounded-full overflow-hidden">
              <div
                className="h-full rounded-full"
                style={{ width: `${p.openValue > 0 ? Math.max(3, Math.round((p.openValue / maxV) * 100)) : 0}%`, backgroundColor: CHART_COLORS[i % CHART_COLORS.length] }}
              />
            </div>
          </div>
        ))}
      </div>
    );
  };

  // SVG 4: Origem dos negócios (canal de aquisição do HubSpot ou origem do contato)
  const renderMarketingOrigins = () => {
    if (!dash) return <EmptyChart text={loadingText} />;
    const origins = dash.origins.slice(0, 6);
    if (origins.length === 0) return <EmptyChart text="Nenhum negócio registrado." />;
    const maxC = Math.max(1, ...origins.map((o) => o.dealCount));
    return (
      <div className="space-y-3 py-2">
        {origins.map((o, i) => (
          <div key={o.origin} className="space-y-1">
            <div className="flex items-center justify-between text-xs gap-2">
              <span className="font-semibold text-slate-700 truncate">{o.origin}</span>
              <span className="font-semibold text-slate-900 shrink-0">
                {o.dealCount} negócios <span className="text-emerald-700">({o.wonCount} ganhos)</span>
              </span>
            </div>
            <div className="w-full h-3 bg-slate-100 rounded-full overflow-hidden">
              <div className="h-full rounded-full" style={{ width: `${Math.max(3, Math.round((o.dealCount / maxC) * 100))}%`, backgroundColor: CHART_COLORS[i % CHART_COLORS.length] }} />
            </div>
          </div>
        ))}
      </div>
    );
  };

  // SVG 5: Contatos por fase do ciclo de vida (dados reais)
  const renderLifecycleDonut = () => {
    if (!dash) return <EmptyChart text={loadingText} />;
    const total = dash.totalContacts;
    const top = dash.lifecycle.slice(0, 5);
    const rest = dash.lifecycle.slice(5).reduce((s, l) => s + l.count, 0);
    const slices = rest > 0 ? [...top, { stage: 'REST', label: 'Outras fases', count: rest }] : top;
    const C = 2 * Math.PI * 52;
    let offset = 0;
    return (
      <div className="flex items-center justify-around py-3 gap-4">
        <svg width="148" height="148" viewBox="0 0 148 148" className="shrink-0">
          <circle cx="74" cy="74" r="52" fill="none" stroke="#e2e8f0" strokeWidth="18" />
          {total > 0 &&
            slices.map((sl, i) => {
              const len = (sl.count / total) * C;
              const el = (
                <circle
                  key={sl.stage}
                  cx="74"
                  cy="74"
                  r="52"
                  fill="none"
                  stroke={CHART_COLORS[i % CHART_COLORS.length]}
                  strokeWidth="18"
                  strokeDasharray={`${len} ${C}`}
                  strokeDashoffset={-offset}
                  transform="rotate(-90 74 74)"
                />
              );
              offset += len;
              return el;
            })}
          <text x="74" y="70" textAnchor="middle" fontSize="16" fontWeight="600" fill="#0f172a">
            {total.toLocaleString('pt-BR')}
          </text>
          <text x="74" y="86" textAnchor="middle" fontSize="10" fontWeight="600" fill="#64748b">
            Contatos
          </text>
        </svg>

        <div className="space-y-2 text-xs">
          {slices.map((sl, i) => (
            <div key={sl.stage} className="flex items-center justify-between gap-4">
              <span className="flex items-center gap-1.5 text-slate-600">
                <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: CHART_COLORS[i % CHART_COLORS.length] }} /> {sl.label}
              </span>
              <strong className="text-slate-900">{total > 0 ? Math.round((sl.count / total) * 100) : 0}%</strong>
            </div>
          ))}
        </div>
      </div>
    );
  };

  // SVG 6: Saúde da Base CRM (score real do Data Health)
  const renderDataHealthGauge = () => {
    if (healthScore === undefined || healthScore === null) return <EmptyChart text="Carregando dados..." />;
    const score = Math.round(healthScore);
    return (
      <div className="flex items-center justify-around py-3 gap-4">
        <svg width="148" height="148" viewBox="0 0 148 148" className="shrink-0">
          <circle cx="74" cy="74" r="52" fill="none" stroke="#e2e8f0" strokeWidth="16" />
          <circle
            cx="74"
            cy="74"
            r="52"
            fill="none"
            stroke="#00bda5"
            strokeWidth="16"
            strokeDasharray={`${(score / 100) * 327} 327`}
            strokeLinecap="round"
            transform="rotate(-90 74 74)"
          />
          <text x="74" y="72" textAnchor="middle" fontSize="22" fontWeight="600" fill="#0f172a">
            {score}%
          </text>
          <text x="74" y="88" textAnchor="middle" fontSize="10" fontWeight="400" fill="#007a6c">
            SAÚDE DA BASE
          </text>
        </svg>

        <div className="space-y-2 text-xs">
          <div className="text-slate-600">
            Contatos: <strong className="text-slate-900">{contactsCount.toLocaleString('pt-BR')}</strong>
          </div>
          <div className="text-slate-600">
            Empresas: <strong className="text-slate-900">{companiesCount.toLocaleString('pt-BR')}</strong>
          </div>
          <div className="text-slate-600">Duplicatas e pendências no Data Health</div>
        </div>
      </div>
    );
  };

  // Bloco 7: Atividades recentes registradas na linha do tempo
  const renderRecentCrmActivities = () => {
    if (!dash) return <EmptyChart text={loadingText} />;
    if (dash.recentActivities.length === 0) return <EmptyChart text="Nenhuma atividade registrada." />;
    return (
      <div className="divide-y divide-slate-100 text-xs">
        {dash.recentActivities.slice(0, 5).map((a) => (
          <div key={a.id} className="py-2.5 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="font-semibold text-slate-800 truncate">{a.title}</div>
              <div className="text-[11px] text-slate-500 truncate">
                {a.relatedLabel ? `${a.relatedLabel} • ` : ''}
                {a.actor} • {new Date(a.createdAt).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}
              </div>
            </div>
            <span className="px-2 py-0.5 rounded bg-sky-50 text-[#0091ae] border border-sky-200 font-semibold text-[10px] shrink-0">{a.typeLabel}</span>
          </div>
        ))}
      </div>
    );
  };

  // Bloco 8: Metas do mês por vendedor (Previsão)
  const renderQuotaAttainment = () => {
    if (!dash) return <EmptyChart text={loadingText} />;
    const reps = dash.forecast.owners.slice(0, 5);
    if (reps.length === 0) return <EmptyChart text="Nenhum negócio ganho ou previsto para este mês." />;
    return (
      <div className="space-y-3 py-2 text-xs">
        {reps.map((r) => (
          <div key={r.ownerId} className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-slate-800 truncate">{r.ownerName}</span>
              <span className="font-semibold text-emerald-700 shrink-0">
                {formatBRL(r.closedWon)}
                {r.goal ? ` / ${formatBRL(r.goal)} (${r.attainmentPct}%)` : ' • sem meta'}
              </span>
            </div>
            <div className="w-full h-3 bg-slate-100 rounded-full overflow-hidden">
              <div className="h-full bg-emerald-600 rounded-full" style={{ width: `${r.attainmentPct === null ? 0 : Math.min(100, r.attainmentPct)}%` }} />
            </div>
          </div>
        ))}
      </div>
    );
  };

  const chartCardCls =
    'group bg-white rounded-xl border border-slate-200/90 p-5 shadow-2xs hover:border-[#0091ae] hover:shadow-md transition cursor-pointer flex flex-col justify-between';

  return (
    <div className="space-y-5">
      {/* 1. HEADER EXCLUSIVO DO DASHBOARD CRM (Ação + Novo Negócio (Deal) centralizada na barra superior do CRM) */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold text-slate-800">{greeting()}, {(userName || "Colaborador").trim().split(/\s+/)[0]}</h1>
            <span className="px-2.5 py-0.5 rounded-full bg-orange-50 text-accent border border-orange-200 text-[11px] font-semibold">
              Dashboard Exclusivo CRM (Sales Hub &amp; Marketing Hub)
            </span>
          </div>
          <p className="text-xs text-slate-500">
            STI-hub CRM • Indicadores comerciais, funil de vendas, geração de demanda, automações e Data Health do CRM.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowCustomizer((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
          >
            <Settings className="w-3.5 h-3.5 text-[#0091ae]" />
            Personalizar Gráficos CRM ({Object.values(enabledCharts).filter(Boolean).length}/8)
          </button>
        </div>
      </div>

      {/* CUSTOMIZER MODAL / DRAWER */}
      {showCustomizer && (
        <div className="bg-white rounded-xl border border-slate-300 p-4 shadow-sm space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-800">
              Escolha os gráficos exclusivos do CRM exibidos no seu Dashboard Comercial:
            </span>
            <button
              type="button"
              onClick={() => setShowCustomizer(false)}
              className="text-slate-400 hover:text-slate-700 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
            {CRM_CHART_CATALOG.map((c) => {
              const on = Boolean(enabledCharts[c.id]);
              return (
                <label
                  key={c.id}
                  onClick={() => toggleChart(c.id)}
                  className={`p-2.5 rounded-lg border text-xs font-semibold flex items-center gap-2 cursor-pointer transition ${
                    on
                      ? 'border-[#0091ae] bg-sky-50/50 text-[#0d2b4e]'
                      : 'border-slate-200 bg-slate-50 text-slate-400'
                  }`}
                >
                  <input type="checkbox" readOnly checked={on} className="accent-[#0091ae]" />
                  <span className="truncate">{c.label}</span>
                </label>
              );
            })}
          </div>
        </div>
      )}

      {/* 2. TOP 5 KPI FLASHCARDS EXCLUSIVOS DO CRM (ZERO DADOS DE ERP / BANCOS / O.S.) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
        <button
          type="button"
          onClick={onNavigateToDeals}
          className="text-left group bg-white rounded-xl border border-slate-200 p-4 hover:border-[#0091ae] hover:shadow-sm transition cursor-pointer"
        >
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Pipeline Total em Aberto (CRM)</span>
            
          </div>
          <div className="text-lg font-semibold text-slate-900 mt-1.5 group-hover:text-[#0091ae]">
            {formatBRL(openPipeline)}
          </div>
          <div className="text-[11px] text-[#0091ae] font-semibold mt-1 flex items-center justify-between">
            <span>{dealsCount} negócios no CRM</span>
            <ArrowRight className="w-3 h-3" />
          </div>
        </button>

        <button
          type="button"
          onClick={onNavigateToDeals}
          className="text-left group bg-white rounded-xl border border-slate-200 p-4 hover:border-accent hover:shadow-sm transition cursor-pointer"
        >
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Forecast Ponderado (Sales Hub)</span>
            
          </div>
          <div className="text-lg font-semibold text-slate-900 mt-1.5 group-hover:text-accent">
            {formatBRL(weightedForecast)}
          </div>
          <div className="text-[11px] text-accent font-semibold mt-1 flex items-center justify-between">
            <span>Ponderado por etapa do funil</span>
            <ArrowRight className="w-3 h-3" />
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigateToContacts()}
          className="text-left group bg-white rounded-xl border border-slate-200 p-4 hover:border-[#0d2b4e] hover:shadow-sm transition cursor-pointer"
        >
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Contatos &amp; Empresas (CRM)</span>
            
          </div>
          <div className="text-lg font-semibold text-slate-900 mt-1.5 group-hover:text-[#0d2b4e]">
            {contactsCount} Contatos • {companiesCount} Emp.
          </div>
          <div className="text-[11px] text-[#0d2b4e] font-semibold mt-1 flex items-center justify-between">
            <span>Abrir contatos e empresas</span>
            <ArrowRight className="w-3 h-3" />
          </div>
        </button>

        <button
          type="button"
          onClick={onNavigateToDeals}
          className="text-left group bg-white rounded-xl border border-slate-200 p-4 hover:border-emerald-600 hover:shadow-sm transition cursor-pointer"
        >
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Negócios Ganhos &amp; Conversão</span>
            
          </div>
          <div className="text-lg font-semibold text-emerald-700 mt-1.5">
            {formatBRL(wonRevenue)}
          </div>
          <div className="text-[11px] text-emerald-700 font-semibold mt-1 flex items-center justify-between">
            <span>{winRate !== null ? `Taxa de ganho: ${winRate}%` : 'Taxa de ganho: —'}{ticketMedio !== null ? ` • Ticket médio ${formatBRL(ticketMedio)}` : ''}</span>
            <ArrowRight className="w-3 h-3" />
          </div>
        </button>

        <button
          type="button"
          onClick={() => (onNavigateToMarketingForms ? onNavigateToMarketingForms() : onNavigateToAutomations?.())}
          className="text-left group bg-white rounded-xl border border-slate-200 p-4 hover:border-indigo-600 hover:shadow-sm transition cursor-pointer"
        >
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Marketing Hub &amp; Automações</span>
            
          </div>
          <div className="text-lg font-semibold text-slate-900 mt-1.5 group-hover:text-indigo-700">
            {formsCount} Forms • {automationsCount} Fluxos
          </div>
          <div className="text-[11px] text-indigo-700 font-semibold mt-1 flex items-center justify-between">
            <span>Formulários, fluxos e sequências</span>
            <ArrowRight className="w-3 h-3" />
          </div>
        </button>
      </div>

      {/* 3. GRID DE GRÁFICOS E PAINÉIS 100% EXCLUSIVOS DO CRM */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {enabledCharts.CRM_DEALS_FUNNEL && (
          <div onClick={onNavigateToDeals} className={chartCardCls}>
            <div className="flex items-start justify-between gap-2 mb-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-800 group-hover:text-[#0091ae]">
                  Funil de <span className="text-[#0091ae]">negócios por etapa</span> (CRM)
                </h3>
                <p className="text-xs text-slate-500">
                  Pipeline em aberto: <strong className="text-slate-800">{formatBRL(openPipeline)}</strong> • Ponderado: {formatBRL(weightedForecast)}
                </p>
              </div>
              <span className="text-xs font-semibold text-[#0091ae] inline-flex items-center gap-1 shrink-0">
                Abrir Kanban <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition" />
              </span>
            </div>
            {renderDealsFunnelSvg()}
          </div>
        )}

        {enabledCharts.CRM_PIPELINE_GROWTH && (
          <div onClick={onNavigateToForecast || onNavigateToDeals} className={chartCardCls}>
            <div className="flex items-start justify-between gap-2 mb-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-800 group-hover:text-[#0091ae]">
                  Evolução de <span className="text-[#0091ae]">Pipeline &amp; Receita Comercial</span> (Sales Hub)
                </h3>
                <p className="text-xs text-slate-500">
                  Últimos 6 meses: valor criado (azul) e valor ganho (verde)
                </p>
              </div>
              <span className="text-xs font-semibold text-[#0091ae] inline-flex items-center gap-1 shrink-0">
                Abrir Previsão <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition" />
              </span>
            </div>
            {renderPipelineGrowthSvg()}
          </div>
        )}

        {enabledCharts.CRM_PIPELINES_PERFORMANCE && (
          <div onClick={onNavigateToDeals} className={chartCardCls}>
            <div className="flex items-start justify-between gap-2 mb-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-800 group-hover:text-[#0091ae]">
                  Performance por <span className="text-[#0091ae]">Pipeline Comercial</span> (CRM)
                </h3>
                <p className="text-xs text-slate-500">
                  Valor em aberto por pipeline e taxa de ganho
                </p>
              </div>
              <span className="text-xs font-semibold text-[#0091ae] inline-flex items-center gap-1 shrink-0">
                Ver Pipelines <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition" />
              </span>
            </div>
            {renderPipelinesPerformance()}
          </div>
        )}

        {enabledCharts.CRM_MARKETING_ORIGINS && (
          <div
            onClick={() => (onNavigateToMarketingForms ? onNavigateToMarketingForms() : onNavigateToContacts())}
            className={chartCardCls}
          >
            <div className="flex items-start justify-between gap-2 mb-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-800 group-hover:text-accent">
                  Origem dos <span className="text-accent">negócios</span> (canal de aquisição)
                </h3>
                <p className="text-xs text-slate-500">
                  Negócios por canal de aquisição, com os ganhos de cada canal
                </p>
              </div>
              <span className="text-xs font-semibold text-accent inline-flex items-center gap-1 shrink-0">
                Abrir Marketing Hub <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition" />
              </span>
            </div>
            {renderMarketingOrigins()}
          </div>
        )}

        {enabledCharts.CRM_LIFECYCLE_DONUT && (
          <div onClick={() => onNavigateToContacts()} className={chartCardCls}>
            <div className="flex items-start justify-between gap-2 mb-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-800 group-hover:text-[#0091ae]">
                  Contatos &amp; Empresas por <span className="text-[#0091ae]">ciclo de vida</span> (CRM)
                </h3>
                <p className="text-xs text-slate-500">
                  Distribuição dos contatos por fase do ciclo de vida
                </p>
              </div>
              <span className="text-xs font-semibold text-[#0091ae] inline-flex items-center gap-1 shrink-0">
                Abrir Contatos <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition" />
              </span>
            </div>
            {renderLifecycleDonut()}
          </div>
        )}

        {enabledCharts.CRM_DATA_HEALTH && (
          <div onClick={onNavigateToDataHealth} className={chartCardCls}>
            <div className="flex items-start justify-between gap-2 mb-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-800 group-hover:text-teal-700 flex items-center gap-1.5">
                  
                  <span>
                    Saúde da Base <span className="text-teal-700">Data Health (CRM)</span>
                  </span>
                </h3>
                <p className="text-xs text-slate-500">
                  Diagnóstico exclusivo de Contatos, Empresas e Negócios do CRM
                </p>
              </div>
              <span className="text-xs font-semibold text-teal-700 inline-flex items-center gap-1 shrink-0">
                Auditoria CRM <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition" />
              </span>
            </div>
            {renderDataHealthGauge()}
          </div>
        )}

        {enabledCharts.CRM_RECENT_ACTIVITIES && (
          <div onClick={onNavigateToDeals} className={chartCardCls}>
            <div className="flex items-start justify-between gap-2 mb-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-800 group-hover:text-[#0091ae]">
                  Atividades &amp; <span className="text-[#0091ae]">Tarefas Comerciais Recentes</span> (CRM)
                </h3>
                <p className="text-xs text-slate-500">
                  Últimas notas, chamadas, reuniões, e-mails e tarefas registrados
                </p>
              </div>
              <span className="text-xs font-semibold text-[#0091ae] inline-flex items-center gap-1 shrink-0">
                Ver Timeline <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition" />
              </span>
            </div>
            {renderRecentCrmActivities()}
          </div>
        )}

        {enabledCharts.CRM_QUOTA_ATTAINMENT && (
          <div onClick={onNavigateToForecast || onNavigateToDeals} className={chartCardCls}>
            <div className="flex items-start justify-between gap-2 mb-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-800 group-hover:text-emerald-700">
                  Atingimento de <span className="text-emerald-700">metas do mês</span> por vendedor
                </h3>
                <p className="text-xs text-slate-500">
                  Negócios ganhos no mês contra a meta definida na Previsão
                </p>
              </div>
              <span className="text-xs font-semibold text-emerald-700 inline-flex items-center gap-1 shrink-0">
                Abrir Previsão <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition" />
              </span>
            </div>
            {renderQuotaAttainment()}
          </div>
        )}
      </div>
    </div>
  );
}

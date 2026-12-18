'use client';

// ============================================================================
// Previsão (paridade HubSpot, 16/12/2026): metas por vendedor, categorias de previsão
// (Pipeline, Melhor cenário, Compromisso, Fechado, Omitir) e projeção do período.
// Dados: GET /api/forecast; metas: PUT /api/forecast/goals (admin); categoria do negócio:
// PATCH /api/deals/:id { forecastCategory }.
// ============================================================================
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, RefreshCw, Target } from 'lucide-react';
import { formatBRL } from './ui-helpers';

type Category = 'PIPELINE' | 'BEST_CASE' | 'COMMIT' | 'CLOSED_WON' | 'OMIT';

interface OwnerRow {
  ownerId: string;
  ownerName: string;
  goal: number | null;
  closedWon: number;
  commit: number;
  bestCase: number;
  pipeline: number;
  dealCount: number;
  attainmentPct: number | null;
  projected: number;
}

interface ForecastDeal {
  id: string;
  title: string;
  value: number;
  ownerId: string | null;
  ownerName: string | null;
  status: 'OPEN' | 'WON' | 'LOST';
  probability: number;
  expectedCloseDate: string | null;
  pipelineId: string;
  stageId: string;
  forecastCategory: Category;
  manualCategory: Category | null;
}

interface ForecastData {
  period: 'month' | 'quarter';
  ref: string;
  months: string[];
  categories: { id: Category; label: string }[];
  totals: { goal: number | null; closedWon: number; commit: number; bestCase: number; pipeline: number; attainmentPct: number | null };
  owners: OwnerRow[];
  ownersCatalog: { id: string; name: string }[];
  deals: ForecastDeal[];
  goals: { ownerId: string; month: string; value: number }[];
  canEditGoals: boolean;
}

interface ForecastTabProps {
  pipelines: Array<{ id: string; name: string; stages: Array<{ id: string; name: string }> }>;
  onOpenDeal: (dealId: string) => void;
  onShowToast: (msg: string) => void;
}

const CATEGORY_LABEL: Record<Category, string> = {
  PIPELINE: 'Pipeline',
  BEST_CASE: 'Melhor cenário',
  COMMIT: 'Compromisso',
  CLOSED_WON: 'Fechado',
  OMIT: 'Omitir',
};

const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

const currentBrMonth = () => new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 7);

function shift(ref: string, months: number): string {
  const [y, m] = ref.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + months, 1)).toISOString().slice(0, 7);
}

function periodLabel(ref: string, period: 'month' | 'quarter'): string {
  const [y, m] = ref.split('-').map(Number);
  if (period === 'month') return `${MONTHS[m - 1]} de ${y}`;
  return `${Math.floor((m - 1) / 3) + 1}º trimestre de ${y}`;
}

async function api<T>(url: string, init?: RequestInit): Promise<{ ok: boolean; data?: T; error?: string }> {
  try {
    const r = await fetch(url, { ...init, headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, error: String(j?.error || `Erro ${r.status}`) };
    return { ok: true, data: j?.data as T };
  } catch {
    return { ok: false, error: 'Falha de conexão.' };
  }
}

export default function ForecastTab({ pipelines, onOpenDeal, onShowToast }: ForecastTabProps) {
  const [period, setPeriod] = useState<'month' | 'quarter'>('month');
  const [ref, setRef] = useState(currentBrMonth());
  const [data, setData] = useState<ForecastData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ownerFilter, setOwnerFilter] = useState('');
  const [editingGoals, setEditingGoals] = useState(false);
  const [goalDraft, setGoalDraft] = useState<Record<string, string>>({});
  const [savingGoals, setSavingGoals] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const r = await api<ForecastData>(`/api/forecast?period=${period}&ref=${ref}`);
    setLoading(false);
    if (!r.ok || !r.data) {
      setError(r.error || 'Não foi possível carregar a previsão.');
      return;
    }
    setData(r.data);
  }, [period, ref]);

  useEffect(() => {
    void load();
  }, [load]);

  const stageName = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of pipelines) for (const s of p.stages || []) m.set(s.id, s.name);
    return m;
  }, [pipelines]);
  const pipelineName = useMemo(() => new Map(pipelines.map((p) => [p.id, p.name] as const)), [pipelines]);

  const step = period === 'month' ? 1 : 3;
  const deals = (data?.deals || []).filter((d) => !ownerFilter || d.ownerId === ownerFilter);
  const owners = (data?.owners || []).filter((o) => !ownerFilter || o.ownerId === ownerFilter);
  const totals = ownerFilter
    ? owners.reduce(
        (t, o) => ({
          goal: (t.goal || 0) + (o.goal || 0) || null,
          closedWon: t.closedWon + o.closedWon,
          commit: t.commit + o.commit,
          bestCase: t.bestCase + o.bestCase,
          pipeline: t.pipeline + o.pipeline,
          attainmentPct: null as number | null,
        }),
        { goal: null as number | null, closedWon: 0, commit: 0, bestCase: 0, pipeline: 0, attainmentPct: null as number | null }
      )
    : data?.totals;
  const attainment = totals?.goal ? Math.round((totals.closedWon / totals.goal) * 100) : null;

  const changeCategory = async (deal: ForecastDeal, value: string) => {
    const r = await api(`/api/deals/${encodeURIComponent(deal.id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ forecastCategory: value || null }),
    });
    if (!r.ok) {
      onShowToast(r.error || 'Não foi possível alterar a categoria.');
      return;
    }
    onShowToast('Categoria de previsão atualizada.');
    void load();
  };

  const startEditGoals = () => {
    const draft: Record<string, string> = {};
    const goalMonth = data?.months[0] || ref;
    for (const o of data?.ownersCatalog || []) {
      const g = (data?.goals || []).find((x) => x.ownerId === o.id && x.month === goalMonth);
      draft[o.id] = g ? String(g.value) : '';
    }
    setGoalDraft(draft);
    setEditingGoals(true);
  };

  const saveGoals = async () => {
    if (!data) return;
    const goals = data.ownersCatalog.map((o) => {
      const raw = (goalDraft[o.id] || '').replace(/\./g, '').replace(',', '.').trim();
      return { ownerId: o.id, ownerName: o.name, month: data.months[0], value: raw ? Number(raw) : null };
    });
    if (goals.some((g) => g.value !== null && !(Number.isFinite(g.value) && g.value >= 0))) {
      onShowToast('Há uma meta com valor inválido.');
      return;
    }
    setSavingGoals(true);
    const r = await api('/api/forecast/goals', { method: 'PUT', body: JSON.stringify({ goals }) });
    setSavingGoals(false);
    if (!r.ok) {
      onShowToast(r.error || 'Não foi possível salvar as metas.');
      return;
    }
    setEditingGoals(false);
    onShowToast('Metas salvas.');
    void load();
  };

  const card = (label: string, value: number | null, hint?: string, tone = 'text-slate-900') => (
    <div className="bg-white rounded-xl border border-slate-200 p-4">
      <div className="text-xs text-slate-500">{label}</div>
      <div className={`text-lg font-semibold mt-1 ${tone}`}>{value === null ? '—' : formatBRL(value)}</div>
      {hint && <div className="text-[11px] text-slate-500 mt-0.5">{hint}</div>}
    </div>
  );

  return (
    <div className="space-y-5" data-testid="forecast-tab">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-800">Previsão</h1>
          <p className="text-xs text-slate-500">Metas por vendedor e negócios por categoria de previsão, com base na data prevista de fechamento.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={period}
            onChange={(e) => setPeriod(e.target.value === 'quarter' ? 'quarter' : 'month')}
            className="px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700"
            aria-label="Período"
          >
            <option value="month">Mensal</option>
            <option value="quarter">Trimestral</option>
          </select>
          <div className="inline-flex items-center rounded-lg border border-slate-300 bg-white">
            <button type="button" onClick={() => setRef(shift(ref, -step))} className="px-2 py-2 text-slate-600 hover:bg-slate-50" aria-label="Período anterior">
              <ChevronLeft className="w-4 h-4" />
            </button>
            <span className="px-2 text-xs font-semibold text-slate-800 min-w-[150px] text-center">{periodLabel(ref, period)}</span>
            <button type="button" onClick={() => setRef(shift(ref, step))} className="px-2 py-2 text-slate-600 hover:bg-slate-50" aria-label="Próximo período">
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
          <select
            value={ownerFilter}
            onChange={(e) => setOwnerFilter(e.target.value)}
            className="px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700"
            aria-label="Vendedor"
          >
            <option value="">Todos os vendedores</option>
            {(data?.ownersCatalog || []).map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
          <button type="button" onClick={() => void load()} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50">
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Atualizar
          </button>
        </div>
      </div>

      {error && <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{error}</div>}

      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        {card('Meta', totals?.goal ?? null, attainment !== null ? `${attainment}% atingido` : 'Sem meta definida')}
        {card('Fechado', totals?.closedWon ?? 0, 'Negócios ganhos no período', 'text-emerald-700')}
        {card('Compromisso', totals?.commit ?? 0, `Projeção: ${formatBRL((totals?.closedWon ?? 0) + (totals?.commit ?? 0))}`)}
        {card('Melhor cenário', totals?.bestCase ?? 0)}
        {card('Pipeline', totals?.pipeline ?? 0)}
      </div>

      <div className="bg-white rounded-xl border border-slate-200 p-5">
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-sm font-semibold text-slate-800 flex items-center gap-1.5">
            <Target className="w-4 h-4 text-emerald-700" /> Metas por vendedor
          </h3>
          {data?.canEditGoals && !editingGoals && (
            <button type="button" onClick={startEditGoals} className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50" data-testid="forecast-edit-goals">
              Definir metas de {MONTHS[Number((data?.months[0] || ref).slice(5)) - 1]}
            </button>
          )}
        </div>

        {editingGoals ? (
          <div className="space-y-2">
            <p className="text-xs text-slate-500">
              Meta mensal de {periodLabel(data?.months[0] || ref, 'month')}, em reais. Deixe em branco para remover.
            </p>
            {(data?.ownersCatalog || []).map((o) => (
              <label key={o.id} className="flex items-center justify-between gap-3 text-xs">
                <span className="font-semibold text-slate-700">{o.name}</span>
                <input
                  inputMode="decimal"
                  value={goalDraft[o.id] || ''}
                  onChange={(e) => setGoalDraft((d) => ({ ...d, [o.id]: e.target.value }))}
                  className="w-40 px-2 py-1.5 rounded border border-slate-300 text-right"
                  placeholder="0"
                />
              </label>
            ))}
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setEditingGoals(false)} className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700">
                Cancelar
              </button>
              <button type="button" disabled={savingGoals} onClick={() => void saveGoals()} className="px-3 py-1.5 rounded-lg bg-[#0d2b4e] text-white text-xs font-semibold disabled:opacity-60">
                {savingGoals ? 'Salvando...' : 'Salvar metas'}
              </button>
            </div>
          </div>
        ) : owners.length === 0 ? (
          <p className="text-xs text-slate-500">Nenhum negócio com fechamento previsto neste período.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-slate-500 border-b border-slate-200">
                  <th className="py-2 pr-3 font-semibold">Vendedor</th>
                  <th className="py-2 px-3 font-semibold text-right">Meta</th>
                  <th className="py-2 px-3 font-semibold text-right">Fechado</th>
                  <th className="py-2 px-3 font-semibold text-right">Compromisso</th>
                  <th className="py-2 px-3 font-semibold text-right">Melhor cenário</th>
                  <th className="py-2 px-3 font-semibold text-right">Pipeline</th>
                  <th className="py-2 pl-3 font-semibold">Atingimento</th>
                </tr>
              </thead>
              <tbody>
                {owners.map((o) => (
                  <tr key={o.ownerId} className="border-b border-slate-100">
                    <td className="py-2 pr-3 font-semibold text-slate-800">{o.ownerName}</td>
                    <td className="py-2 px-3 text-right">{o.goal ? formatBRL(o.goal) : '—'}</td>
                    <td className="py-2 px-3 text-right text-emerald-700 font-semibold">{formatBRL(o.closedWon)}</td>
                    <td className="py-2 px-3 text-right">{formatBRL(o.commit)}</td>
                    <td className="py-2 px-3 text-right">{formatBRL(o.bestCase)}</td>
                    <td className="py-2 px-3 text-right">{formatBRL(o.pipeline)}</td>
                    <td className="py-2 pl-3 min-w-[140px]">
                      {o.attainmentPct === null ? (
                        <span className="text-slate-400">Sem meta</span>
                      ) : (
                        <div className="flex items-center gap-2">
                          <div className="flex-1 h-2 bg-slate-100 rounded-full overflow-hidden">
                            <div className="h-full bg-emerald-600 rounded-full" style={{ width: `${Math.min(100, o.attainmentPct)}%` }} />
                          </div>
                          <span className="font-semibold text-slate-700">{o.attainmentPct}%</span>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="bg-white rounded-xl border border-slate-200 p-5">
        <h3 className="text-sm font-semibold text-slate-800 mb-1">Negócios do período ({deals.length})</h3>
        <p className="text-xs text-slate-500 mb-3">
          Abertos com fechamento previsto no período e ganhos no período. A categoria segue a probabilidade da etapa até ser definida à mão.
        </p>
        {deals.length === 0 ? (
          <p className="text-xs text-slate-500">Nenhum negócio neste período.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-slate-500 border-b border-slate-200">
                  <th className="py-2 pr-3 font-semibold">Negócio</th>
                  <th className="py-2 px-3 font-semibold">Vendedor</th>
                  <th className="py-2 px-3 font-semibold">Pipeline / etapa</th>
                  <th className="py-2 px-3 font-semibold">Fechamento</th>
                  <th className="py-2 px-3 font-semibold text-right">Valor</th>
                  <th className="py-2 pl-3 font-semibold">Categoria de previsão</th>
                </tr>
              </thead>
              <tbody>
                {deals.map((d) => (
                  <tr key={d.id} className="border-b border-slate-100">
                    <td className="py-2 pr-3">
                      <button type="button" onClick={() => onOpenDeal(d.id)} className="font-semibold text-[#0091ae] hover:underline text-left">
                        {d.title}
                      </button>
                    </td>
                    <td className="py-2 px-3 text-slate-700">{d.ownerName || '—'}</td>
                    <td className="py-2 px-3 text-slate-600">
                      {pipelineName.get(d.pipelineId) || d.pipelineId} • {stageName.get(d.stageId) || d.stageId}
                    </td>
                    <td className="py-2 px-3 text-slate-600">{d.expectedCloseDate ? new Date(d.expectedCloseDate).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '—'}</td>
                    <td className="py-2 px-3 text-right font-semibold">{formatBRL(d.value)}</td>
                    <td className="py-2 pl-3">
                      {d.status === 'WON' ? (
                        <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 font-semibold">Fechado</span>
                      ) : (
                        <select
                          value={d.manualCategory || ''}
                          onChange={(e) => void changeCategory(d, e.target.value)}
                          className="px-2 py-1 rounded border border-slate-300 bg-white text-xs"
                          aria-label={`Categoria de previsão de ${d.title}`}
                        >
                          <option value="">Automática ({CATEGORY_LABEL[d.forecastCategory]})</option>
                          <option value="PIPELINE">Pipeline</option>
                          <option value="BEST_CASE">Melhor cenário</option>
                          <option value="COMMIT">Compromisso</option>
                          <option value="OMIT">Omitir</option>
                        </select>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

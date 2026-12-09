'use client';

/**
 * Insights Comerciais (CRM) — mostra o que está PARADO nas propostas do ERP dos últimos 6 meses.
 * Dados vêm de GET /api/insights/commercial (banco do próprio sistema). SOMENTE LEITURA:
 * nenhuma ação sugerida é executada ou enviada ao cliente; tudo depende de aprovação do Marcéllo.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CalendarClock, CheckCircle2, ClipboardCopy, Copy, RefreshCw, ShieldCheck, TrendingUp } from 'lucide-react';
import { formatBRL } from './ui-helpers';
import type { CommercialInsights, InsightClass, InsightPriority, InsightRow } from '../../modules/insights/commercial-insights-service';

const CLASS_ORDER: InsightClass[] = ['PARADA', 'VENCIDA_SEM_RETORNO', 'EM_NEGOCIACAO', 'NAO_ENVIADA', 'DUPLICADA', 'GANHA', 'PERDIDA'];
const CLASS_LABEL: Record<InsightClass, string> = {
  PARADA: 'Parada',
  VENCIDA_SEM_RETORNO: 'Vencida sem retorno',
  EM_NEGOCIACAO: 'Em negociação',
  NAO_ENVIADA: 'Não enviada',
  DUPLICADA: 'Duplicada',
  GANHA: 'Ganha / convertida',
  PERDIDA: 'Perdida',
};
const CLASS_STYLE: Record<InsightClass, string> = {
  PARADA: 'bg-amber-50 text-amber-800 border-amber-200',
  VENCIDA_SEM_RETORNO: 'bg-rose-50 text-rose-800 border-rose-200',
  EM_NEGOCIACAO: 'bg-sky-50 text-sky-800 border-sky-200',
  NAO_ENVIADA: 'bg-slate-100 text-slate-700 border-slate-200',
  DUPLICADA: 'bg-violet-50 text-violet-800 border-violet-200',
  GANHA: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  PERDIDA: 'bg-zinc-100 text-zinc-600 border-zinc-200',
};
const PRIORITY_STYLE: Record<InsightPriority, string> = {
  ALTA: 'bg-rose-600 text-white',
  MEDIA: 'bg-amber-500 text-white',
  BAIXA: 'bg-slate-300 text-slate-800',
  NENHUMA: 'bg-transparent text-slate-400',
};
const PRIORITY_LABEL: Record<InsightPriority, string> = { ALTA: 'Alta', MEDIA: 'Média', BAIXA: 'Baixa', NENHUMA: '—' };

function fmtDate(ymd: string | null | undefined): string {
  if (!ymd) return '—';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(ymd);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : ymd;
}
const pct = (v: number) => `${(v * 100).toFixed(1).replace('.', ',')}%`;

function Kpi({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone: string }) {
  return (
    <div className={`rounded-2xl border p-4 ${tone}`} data-testid={`kpi-${label}`}>
      <div className="text-[11px] font-semibold uppercase tracking-wide opacity-80">{label}</div>
      <div className="mt-1 text-2xl font-bold tabular-nums">{value}</div>
      {hint ? <div className="mt-1 text-[11px] opacity-80">{hint}</div> : null}
    </div>
  );
}

export default function CommercialInsightsTab() {
  const [data, setData] = useState<CommercialInsights | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<InsightClass | 'TODAS'>('TODAS');
  const [copied, setCopied] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/insights/commercial', { cache: 'no-store' });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || `Erro ${res.status}`);
      setData(json.data as CommercialInsights);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao carregar os insights.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const rows: InsightRow[] = useMemo(() => {
    if (!data) return [];
    return filter === 'TODAS' ? data.rows : data.rows.filter((r) => r.classification === filter);
  }, [data, filter]);

  const copyText = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(id);
      setTimeout(() => setCopied((c) => (c === id ? null : c)), 1500);
    } catch {
      /* clipboard indisponível: ignora */
    }
  };

  if (loading && !data) {
    return <div className="p-6 text-sm text-slate-500" data-testid="insights-loading">Analisando propostas dos últimos 6 meses…</div>;
  }
  if (error && !data) {
    return (
      <div className="p-6">
        <div className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
          {error}{' '}
          <button className="underline font-semibold" onClick={() => void load()}>Tentar de novo</button>
        </div>
      </div>
    );
  }
  if (!data) return null;

  const k = data.kpis;
  const dq = data.dataQuality;

  return (
    <div className="space-y-5 p-4 md:p-6" data-testid="commercial-insights-tab">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900">Insights Comerciais</h2>
          <p className="text-xs text-slate-500">
            Propostas do ERP de {fmtDate(data.windowStart)} a {fmtDate(data.referenceDate)} (últimos {data.windowMonths} meses, inclui as
            importadas do GestãoClick) · {data.totals.inWindow} propostas analisadas de {data.totals.inDatabase} no banco.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-[11px] font-semibold text-emerald-800">
            <ShieldCheck className="w-3.5 h-3.5" /> Somente leitura · nada é enviado ao cliente sem aprovação do Marcéllo
          </span>
          <button
            onClick={() => void load()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Atualizar
          </button>
        </div>
      </div>

      {/* KPIs do funil */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Kpi label="Valor parado" value={formatBRL(k.valorParado)} hint={`${k.countParado} proposta(s) enviadas sem resposta há 8 a 45 dias · +${k.countVencidoSemRetorno} vencidas sem retorno (${formatBRL(k.valorVencidoSemRetorno)})`} tone="bg-amber-50 border-amber-200 text-amber-900" />
        <Kpi label="Valor em negociação" value={formatBRL(k.valorEmNegociacao)} hint={`${k.countEmNegociacao} proposta(s) em andamento`} tone="bg-sky-50 border-sky-200 text-sky-900" />
        <Kpi label="Valor ganho" value={formatBRL(k.valorGanho)} hint={`${k.countGanho} ganha(s)/convertida(s)`} tone="bg-emerald-50 border-emerald-200 text-emerald-900" />
        <Kpi label="Taxa de conversão" value={pct(k.taxaConversaoQtd)} hint={`${k.countGanho} de ${k.propostasEnviadas} enviadas · por valor ${pct(k.taxaConversaoValor)}`} tone="bg-indigo-50 border-indigo-200 text-indigo-900" />
      </div>

      {/* Ações da semana */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4" data-testid="weekly-actions">
        <div className="flex items-center gap-2 mb-3">
          <CalendarClock className="w-4 h-4 text-[#1e3a6e]" />
          <h3 className="text-sm font-bold text-slate-900">Ações da semana</h3>
          <span className="text-[11px] text-slate-500">priorizadas por valor × dias parados · sugestões, não executadas</span>
        </div>
        {data.weeklyActions.length === 0 ? (
          <div className="text-sm text-slate-500 flex items-center gap-2"><CheckCircle2 className="w-4 h-4 text-emerald-600" /> Nenhuma proposta parada no momento.</div>
        ) : (
          <ol className="divide-y divide-slate-100">
            {data.weeklyActions.map((a) => (
              <li key={a.proposalId} className="py-2.5 flex items-start gap-3">
                <span className="mt-0.5 w-6 h-6 shrink-0 rounded-full bg-[#1e3a6e] text-white text-xs font-bold flex items-center justify-center">{a.rank}</span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="font-semibold text-slate-900">#{a.code} · {a.companyName}</span>
                    <span className="tabular-nums text-slate-700">{formatBRL(a.value)}</span>
                    <span className={`px-2 py-0.5 rounded-full border text-[10px] font-semibold ${CLASS_STYLE[a.classification]}`}>{CLASS_LABEL[a.classification]}</span>
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${PRIORITY_STYLE[a.priority]}`}>Prioridade {PRIORITY_LABEL[a.priority]}</span>
                  </div>
                  <div className="text-xs text-slate-600 mt-0.5" title={a.actionLabel}>{a.text}</div>
                </div>
                <button
                  title="Copiar texto sugerido (nada é enviado)"
                  onClick={() => void copyText(a.proposalId, a.text)}
                  className="shrink-0 rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50"
                >
                  {copied === a.proposalId ? <ClipboardCopy className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
                </button>
              </li>
            ))}
          </ol>
        )}
      </section>

      {/* Classificação */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4" data-testid="classification">
        <div className="flex items-center gap-2 mb-3">
          <TrendingUp className="w-4 h-4 text-[#1e3a6e]" />
          <h3 className="text-sm font-bold text-slate-900">Propostas por situação</h3>
        </div>
        <div className="flex flex-wrap gap-2 mb-3">
          <button
            onClick={() => setFilter('TODAS')}
            className={`px-3 py-1.5 rounded-xl border text-xs font-semibold ${filter === 'TODAS' ? 'bg-[#1e3a6e] text-white border-[#1e3a6e]' : 'bg-white text-slate-700 border-slate-200'}`}
          >
            Todas ({data.rows.length})
          </button>
          {CLASS_ORDER.map((c) => (
            <button
              key={c}
              onClick={() => setFilter(c)}
              data-testid={`filter-${c}`}
              className={`px-3 py-1.5 rounded-xl border text-xs font-semibold ${filter === c ? 'ring-2 ring-[#1e3a6e]' : ''} ${CLASS_STYLE[c]}`}
            >
              {CLASS_LABEL[c]} ({data.byClass[c].count}) · {formatBRL(data.byClass[c].value)}
            </button>
          ))}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-[10px] uppercase tracking-wide text-slate-500 border-b border-slate-200">
                <th className="py-2 pr-3">Proposta</th>
                <th className="py-2 pr-3">Cliente</th>
                <th className="py-2 pr-3 text-right">Valor</th>
                <th className="py-2 pr-3">Situação</th>
                <th className="py-2 pr-3 text-right">Dias parados</th>
                <th className="py-2 pr-3">Validade</th>
                <th className="py-2 pr-3">Prioridade</th>
                <th className="py-2">Ação sugerida</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-b border-slate-100 align-top" data-testid="insight-row">
                  <td className="py-2 pr-3 whitespace-nowrap font-semibold text-slate-900">#{r.code}{r.fromGestaoClick ? <span className="ml-1 text-[9px] font-bold text-slate-400">GC</span> : null}</td>
                  <td className="py-2 pr-3 max-w-[220px]">
                    <div className="truncate text-slate-800" title={r.companyName}>{r.companyName}</div>
                    {r.dataIssues.length ? <div className="text-[10px] text-rose-600">{r.dataIssues.map((d) => (d === 'CNPJ_INVALIDO' ? 'CNPJ inválido' : d === 'DUPLICADA' ? 'duplicada' : 'sem registro de envio')).join(' · ')}</div> : null}
                  </td>
                  <td className="py-2 pr-3 text-right tabular-nums whitespace-nowrap">{formatBRL(r.value)}</td>
                  <td className="py-2 pr-3"><span className={`px-2 py-0.5 rounded-full border text-[10px] font-semibold whitespace-nowrap ${CLASS_STYLE[r.classification]}`}>{r.classificationLabel}</span></td>
                  <td className="py-2 pr-3 text-right tabular-nums">{r.daysStalled ?? '—'}</td>
                  <td className="py-2 pr-3 whitespace-nowrap">{fmtDate(r.validUntil)}</td>
                  <td className="py-2 pr-3"><span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${PRIORITY_STYLE[r.priority]}`}>{PRIORITY_LABEL[r.priority]}</span></td>
                  <td className="py-2">{r.suggestedAction === 'NENHUMA' ? <span className="text-slate-400">—</span> : r.suggestedActionLabel}{r.secondaryActions.length ? <span className="text-[10px] text-slate-500"> + corrigir cadastro</span> : null}</td>
                </tr>
              ))}
              {rows.length === 0 ? (
                <tr><td colSpan={8} className="py-6 text-center text-slate-400">Nenhuma proposta nesta situação.</td></tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </section>

      {/* Qualidade de dados */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4" data-testid="data-quality">
        <div className="flex items-center gap-2 mb-3">
          <AlertTriangle className="w-4 h-4 text-amber-600" />
          <h3 className="text-sm font-bold text-slate-900">Qualidade de dados</h3>
        </div>
        <div className="grid md:grid-cols-3 gap-3">
          <div className="rounded-xl border border-slate-200 p-3">
            <div className="text-xs font-bold text-slate-800">Duplicatas <span className="text-violet-700">({dq.counts.duplicates})</span></div>
            <ul className="mt-2 space-y-1 text-[11px] text-slate-600 max-h-48 overflow-auto">
              {dq.duplicates.length === 0 ? <li>Nenhuma duplicata encontrada.</li> : dq.duplicates.map((d) => (
                <li key={d.principalId}>{d.companyName} · {formatBRL(d.value)} — mantém {d.principalId}; duplicadas: {d.duplicateIds.join(', ')}</li>
              ))}
            </ul>
          </div>
          <div className="rounded-xl border border-slate-200 p-3">
            <div className="text-xs font-bold text-slate-800">CNPJ inválido <span className="text-rose-700">({dq.counts.invalidCnpj})</span></div>
            <ul className="mt-2 space-y-1 text-[11px] text-slate-600 max-h-48 overflow-auto">
              {dq.invalidCnpj.length === 0 ? <li>Todos os CNPJs são válidos.</li> : dq.invalidCnpj.map((c) => (
                <li key={c.proposalId}>#{c.code} {c.companyName} — {c.cnpj || '(vazio)'} · {c.reason}</li>
              ))}
            </ul>
          </div>
          <div className="rounded-xl border border-slate-200 p-3">
            <div className="text-xs font-bold text-slate-800">ENVIADA sem registro de envio <span className="text-amber-700">({dq.counts.sentWithoutSendRecord})</span></div>
            <ul className="mt-2 space-y-1 text-[11px] text-slate-600 max-h-48 overflow-auto">
              {dq.sentWithoutSendRecord.length === 0 ? <li>Todas as enviadas têm registro de envio.</li> : dq.sentWithoutSendRecord.map((s) => (
                <li key={s.proposalId}>#{s.code} {s.companyName} · {formatBRL(s.value)} · status desde {fmtDate(s.sentAt)}{s.fromGestaoClick ? ' (GestãoClick)' : ''}</li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      <details className="rounded-2xl border border-slate-200 bg-white p-4 text-xs text-slate-600">
        <summary className="cursor-pointer font-semibold text-slate-800">Regras de classificação</summary>
        <ul className="mt-2 list-disc pl-5 space-y-1">{data.rules.map((r) => <li key={r}>{r}</li>)}</ul>
      </details>
    </div>
  );
}

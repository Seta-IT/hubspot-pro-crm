'use client';

// CCE-5 lote (15/12/2026) — "Aprovar sugestões ≥ 90 em lote" no painel de pendentes de importação.
// Prévia (incluídos e excluídos com motivo) -> motivo + caixa de confirmação -> resultado por item.
// Mensagens da tela sem o nome do CRM de origem (regra da tela).

import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, GitMerge, Loader2, X } from 'lucide-react';
import { formatCnpj, hpRequest, isPermissionError, HP_BASE, type HpApiError } from '../lib/hubspot-pending-ui';

type Fetcher = typeof fetch;
const nf = new Intl.NumberFormat('pt-BR');

export interface BatchRow {
  id: string;
  name: string;
  kind: string;
  cnpj: string | null;
  rowVersion: number;
  score: number;
  secondScore: number | null;
  targetCompanyId: string;
  targetCompanyName: string;
  targetCnpj: string | null;
  requiresMissingCnpjConfirmation: boolean;
  contactsCount: number;
  contactsToLink?: number;
  dealsCount: number;
}
export interface BatchExcluded extends BatchRow {
  reason: string;
  reasonLabel: string;
}
export interface BatchPreviewData {
  criteria: { minScore: number; minGap: number; maxItemsPerCall: number };
  included: BatchRow[];
  excluded: BatchExcluded[];
  counts: {
    evaluated: number;
    included: number;
    excluded: number;
    excludedByReason: Record<string, number>;
    contactsToLink: number;
    dealsAffected: number;
    requiresMissingCnpjConfirmation: number;
    batches: number;
  };
}
export interface BatchItemResult {
  id: string;
  ok: boolean;
  status: 'MESCLADO' | 'JA_APLICADO' | 'FALHOU';
  targetCompanyId: string | null;
  contactsLinked: number;
  code?: string;
  error?: string;
}
export interface BatchApproveData {
  batchId: string;
  counts: { requested: number; merged: number; alreadyApplied: number; failed: number; contactsLinked: number };
  results: BatchItemResult[];
}

export const BATCH_PREVIEW_URL = HP_BASE + '/batch-preview';
export const BATCH_APPROVE_URL = HP_BASE + '/batch-approve';

/** Divide os incluídos em chamadas de até 500 itens. */
export function chunkBatchItems<T>(items: T[], size = 500): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += Math.max(1, size)) out.push(items.slice(i, i + Math.max(1, size)));
  return out;
}

export function batchConfirmReady(reason: string, confirmed: boolean, needMissing: boolean, confirmedMissing: boolean, count: number): boolean {
  const r = reason.trim();
  return count > 0 && confirmed && r.length >= 3 && r.length <= 1000 && (!needMissing || confirmedMissing);
}

const KIND_LABEL: Record<string, string> = { SEM_CNPJ: 'Sem CNPJ', CNPJ_REPETIDO: 'CNPJ repetido', CONFLITO: 'Conflito', CNPJ_INVALIDO: 'CNPJ inválido' };

export default function HubspotPendingBatchModal({ fetcher, onClose, onFinished, onPermissionDenied }: {
  fetcher: Fetcher;
  onClose: () => void;
  onFinished: (msg: string) => void;
  onPermissionDenied: () => void;
}) {
  const [preview, setPreview] = useState<BatchPreviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<HpApiError | string | null>(null);
  const [reason, setReason] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [confirmedMissing, setConfirmedMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [results, setResults] = useState<BatchApproveData[]>([]);

  const loadPreview = useCallback(async () => {
    setLoading(true); setError(null);
    const r = await hpRequest<BatchPreviewData>(BATCH_PREVIEW_URL, {}, fetcher);
    setLoading(false);
    if (!r.ok) { setError(r.error); return; }
    setPreview(r.data);
  }, [fetcher]);

  useEffect(() => { void loadPreview(); }, [loadPreview]);

  const included = preview?.included || [];
  const needMissing = included.some((r) => r.requiresMissingCnpjConfirmation);
  const ready = batchConfirmReady(reason, confirmed, needMissing, confirmedMissing, included.length);
  const names = new Map<string, string>();
  for (const r of included) names.set(r.id, r.name);
  for (const r of preview?.excluded || []) names.set(r.id, r.name);

  const approve = async () => {
    if (!ready || busy) return;
    setBusy(true); setError(null);
    const chunks = chunkBatchItems(included, preview?.criteria.maxItemsPerCall || 500);
    const done: BatchApproveData[] = [];
    for (let i = 0; i < chunks.length; i++) {
      setProgress('Processando lote ' + (i + 1) + ' de ' + chunks.length + '…');
      const r = await hpRequest<BatchApproveData>(BATCH_APPROVE_URL, {
        method: 'POST',
        body: {
          confirm: true,
          ...(needMissing ? { confirmMissingCnpj: confirmedMissing } : {}),
          reason: reason.trim(),
          items: chunks[i].map((it) => ({ id: it.id, expectedRowVersion: it.rowVersion, targetCompanyId: it.targetCompanyId })),
        },
      }, fetcher);
      if (!r.ok) {
        setError(r.error);
        if (isPermissionError(r.error)) onPermissionDenied();
        break;
      }
      done.push(r.data);
    }
    setResults(done);
    setProgress('');
    setBusy(false);
  };

  const totals = results.reduce(
    (a, r) => ({ merged: a.merged + r.counts.merged, already: a.already + r.counts.alreadyApplied, failed: a.failed + r.counts.failed, contacts: a.contacts + r.counts.contactsLinked }),
    { merged: 0, already: 0, failed: 0, contacts: 0 }
  );
  const finished = results.length > 0;
  const msg = error ? (typeof error === 'string' ? error : error.message) : '';
  const code = error && typeof error !== 'string' ? error.code : '';

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/40 p-4" role="dialog" aria-modal="true" aria-label="Aprovar sugestões de 90 pontos ou mais em lote">
      <div data-testid="hp-batch-modal" className="my-6 w-full max-w-5xl space-y-4 rounded-2xl bg-white p-5 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-slate-900">Aprovar sugestões ≥ 90 em lote</h3>
            <p className="mt-1 text-xs text-slate-500">
              Só entram pendentes com a melhor sugestão de 90 pontos ou mais e a segunda pelo menos 10 pontos abaixo.
              Conflitos, CNPJ repetido, CNPJ inválido, destino da própria Seta, CNPJs diferentes e destinos disputados ficam para revisão manual.
            </p>
          </div>
          <button type="button" aria-label="Fechar" disabled={busy} onClick={() => { if (finished) onFinished(''); else onClose(); }} className="rounded p-1 text-slate-500 hover:bg-slate-100"><X className="h-4 w-4" /></button>
        </div>

        {loading ? <p className="flex items-center gap-2 text-xs text-slate-500"><Loader2 className="h-4 w-4 animate-spin" />Montando a prévia…</p> : null}
        {error ? (
          <div data-testid="hp-batch-error" role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
            <p className="font-semibold">{msg}</p>
            {code ? <p className="mt-0.5 text-[10px] text-rose-500">Código: {code}</p> : null}
          </div>
        ) : null}

        {preview && !finished ? (
          <>
            <div data-testid="hp-batch-counts" className="grid grid-cols-2 gap-2 md:grid-cols-5">
              {[
                { l: 'Com sugestão ≥ 90', v: preview.counts.evaluated },
                { l: 'Entram no lote', v: preview.counts.included },
                { l: 'Ficam de fora', v: preview.counts.excluded },
                { l: 'Contatos a ligar', v: preview.counts.contactsToLink },
                { l: 'Negócios afetados', v: preview.counts.dealsAffected },
              ].map((c) => (
                <div key={c.l} className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">{c.l}</p>
                  <p className="text-lg font-semibold text-slate-900">{nf.format(c.v)}</p>
                </div>
              ))}
            </div>

            <div>
              <h4 className="mb-1 text-xs font-semibold text-slate-800">Incluídos ({nf.format(included.length)})</h4>
              <div className="max-h-64 overflow-auto rounded-lg border border-slate-200">
                <table data-testid="hp-batch-included" className="min-w-full text-left text-xs">
                  <thead className="sticky top-0 bg-slate-50 text-[10px] uppercase text-slate-500">
                    <tr><th className="px-2 py-1.5">Pendente</th><th className="px-2 py-1.5">Empresa sugerida</th><th className="px-2 py-1.5">Nota</th><th className="px-2 py-1.5">2ª nota</th><th className="px-2 py-1.5">Contatos a ligar</th><th className="px-2 py-1.5">Negócios</th></tr>
                  </thead>
                  <tbody>
                    {included.length === 0 ? <tr><td colSpan={6} className="px-2 py-4 text-center text-slate-500">Nenhum pendente atende aos critérios do lote.</td></tr> : null}
                    {included.map((r) => (
                      <tr key={r.id} className="border-t border-slate-100">
                        <td className="px-2 py-1.5"><span className="font-medium text-slate-800">{r.name}</span><span className="block text-[10px] text-slate-500">{r.cnpj ? 'CNPJ ' + formatCnpj(r.cnpj) : 'sem CNPJ'}</span></td>
                        <td className="px-2 py-1.5"><span className="text-slate-800">{r.targetCompanyName}</span><span className="block text-[10px] text-slate-500">{r.targetCnpj ? 'CNPJ ' + formatCnpj(r.targetCnpj) : 'sem CNPJ'}</span></td>
                        <td className="px-2 py-1.5 font-semibold">{r.score}</td>
                        <td className="px-2 py-1.5">{r.secondScore ?? '—'}</td>
                        <td className="px-2 py-1.5">{nf.format(r.contactsToLink ?? 0)} de {nf.format(r.contactsCount)}</td>
                        <td className="px-2 py-1.5">{nf.format(r.dealsCount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div>
              <h4 className="mb-1 text-xs font-semibold text-slate-800">Excluídos, para revisão manual ({nf.format(preview.excluded.length)})</h4>
              <div className="max-h-48 overflow-auto rounded-lg border border-slate-200">
                <table data-testid="hp-batch-excluded" className="min-w-full text-left text-xs">
                  <thead className="sticky top-0 bg-slate-50 text-[10px] uppercase text-slate-500">
                    <tr><th className="px-2 py-1.5">Pendente</th><th className="px-2 py-1.5">Tipo</th><th className="px-2 py-1.5">Empresa sugerida</th><th className="px-2 py-1.5">Nota</th><th className="px-2 py-1.5">Motivo</th></tr>
                  </thead>
                  <tbody>
                    {preview.excluded.length === 0 ? <tr><td colSpan={5} className="px-2 py-3 text-center text-slate-500">Nenhum excluído.</td></tr> : null}
                    {preview.excluded.map((r) => (
                      <tr key={r.id} className="border-t border-slate-100">
                        <td className="px-2 py-1.5 font-medium text-slate-800">{r.name}</td>
                        <td className="px-2 py-1.5">{KIND_LABEL[r.kind] || r.kind}</td>
                        <td className="px-2 py-1.5">{r.targetCompanyName}</td>
                        <td className="px-2 py-1.5">{r.score}{r.secondScore !== null ? ' / ' + r.secondScore : ''}</td>
                        <td className="px-2 py-1.5 text-amber-800">{r.reasonLabel}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {included.length > 0 ? (
              <div className="space-y-2 rounded-xl border border-slate-200 p-3">
                <label className="block text-xs font-semibold text-slate-700" htmlFor="hp-batch-reason">Motivo (obrigatório)</label>
                <textarea id="hp-batch-reason" data-testid="hp-batch-reason" value={reason} maxLength={1000} onChange={(e) => setReason(e.target.value)} rows={2} className="w-full rounded-lg border border-slate-300 px-2 py-1.5 text-xs" placeholder="Por que estas sugestões podem ser aprovadas em lote" />
                {needMissing ? (
                  <label className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                    <input data-testid="hp-batch-confirm-missing" type="checkbox" checked={confirmedMissing} onChange={(e) => setConfirmedMissing(e.target.checked)} className="mt-0.5" />
                    <span><AlertTriangle className="mr-1 inline h-3.5 w-3.5" />{nf.format(preview.counts.requiresMissingCnpjConfirmation)} item(ns) têm um dos lados sem CNPJ. Confirmo que conferi e que são a mesma empresa.</span>
                  </label>
                ) : null}
                <label className="flex items-start gap-2 text-xs text-slate-700">
                  <input data-testid="hp-batch-confirm" type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} className="mt-0.5" />
                  <span>Confirmo a aprovação manual dos {nf.format(included.length)} itens incluídos. Cada um é mesclado com as mesmas regras do merge individual e registrado na auditoria.</span>
                </label>
                {preview.counts.batches > 1 ? <p className="text-[11px] text-slate-500">Serão {preview.counts.batches} chamadas de até 500 itens.</p> : null}
              </div>
            ) : null}

            <div className="flex items-center justify-end gap-2">
              {progress ? <span className="mr-auto text-xs text-slate-500">{progress}</span> : null}
              <button type="button" disabled={busy} onClick={onClose} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700">Cancelar</button>
              <button type="button" data-testid="hp-batch-submit" disabled={!ready || busy} onClick={() => void approve()} className="inline-flex items-center gap-1.5 rounded-lg bg-[#1e3a6e] px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-40">
                {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <GitMerge className="h-3.5 w-3.5" />}Aprovar {nf.format(included.length)} em lote
              </button>
            </div>
          </>
        ) : null}

        {finished ? (
          <div data-testid="hp-batch-result" className="space-y-3">
            <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
              {[
                { l: 'Mesclados', v: totals.merged },
                { l: 'Já aplicados', v: totals.already },
                { l: 'Falhas', v: totals.failed },
                { l: 'Contatos ligados', v: totals.contacts },
              ].map((c) => (
                <div key={c.l} className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">{c.l}</p>
                  <p className="text-lg font-semibold text-slate-900">{nf.format(c.v)}</p>
                </div>
              ))}
            </div>
            <p className="text-[11px] text-slate-500">Lote: {results.map((r) => r.batchId).join(', ')}</p>
            <div className="max-h-72 overflow-auto rounded-lg border border-slate-200">
              <table className="min-w-full text-left text-xs">
                <thead className="sticky top-0 bg-slate-50 text-[10px] uppercase text-slate-500"><tr><th className="px-2 py-1.5">Pendente</th><th className="px-2 py-1.5">Resultado</th><th className="px-2 py-1.5">Contatos ligados</th><th className="px-2 py-1.5">Detalhe</th></tr></thead>
                <tbody>
                  {results.flatMap((b) => b.results).map((r) => (
                    <tr key={r.id} className="border-t border-slate-100">
                      <td className="px-2 py-1.5 font-medium text-slate-800">{names.get(r.id) || r.id}</td>
                      <td className={'px-2 py-1.5 font-semibold ' + (r.ok ? 'text-emerald-700' : 'text-rose-700')}>{r.status === 'MESCLADO' ? 'Mesclado' : r.status === 'JA_APLICADO' ? 'Já aplicado' : 'Falhou'}</td>
                      <td className="px-2 py-1.5">{nf.format(r.contactsLinked)}</td>
                      <td className="px-2 py-1.5 text-slate-600">{r.ok ? '' : (r.error || r.code || '')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex justify-end">
              <button type="button" data-testid="hp-batch-close" onClick={() => onFinished(nf.format(totals.merged) + ' item(ns) mesclado(s) em lote; ' + nf.format(totals.failed) + ' falha(s).')} className="rounded-lg bg-[#1e3a6e] px-3 py-1.5 text-xs font-semibold text-white">Fechar e atualizar</button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

'use client';

/**
 * Unificações da empresa (Base principal, 15/12/2026): lista as mesclas em que esta empresa
 * ficou como principal e permite desfazer (POST /api/companies/merge/undo). A permissão é
 * decidida no servidor (canUndo); o botão só aparece quando o servidor libera.
 */
import React, { useCallback, useEffect, useState } from 'react';

export type CompanyMergeRow = {
  id: string;
  status: 'ACTIVE' | 'UNDONE';
  mergedAt: string;
  actorName?: string;
  origin?: string;
  keptId: string;
  keptName: string;
  mergedId: string;
  mergedName: string;
  mergedCnpj?: string | null;
  swapped?: boolean;
  movedCounts?: Record<string, number>;
  undoneAt?: string | null;
  canUndo: boolean;
};

export const MERGE_ORIGIN_LABEL: Record<string, string> = {
  ERP: 'ao criar negócio no ERP',
  CRM: 'ao criar negócio no CRM',
  DATA_HEALTH: 'na Saúde da Base',
  AUTO_CLEAN: 'na limpeza automática',
  API: 'pela API',
};

export function movedSummary(counts: Record<string, number> | undefined): string {
  const total = Object.values(counts || {}).reduce((a, b) => a + (Number(b) || 0), 0);
  return total === 1 ? '1 registro movido' : `${total} registros movidos`;
}

export default function CompanyMergesPanel({
  companyId,
  fetcher,
  onShowToast,
  onChanged,
  confirmFn,
}: {
  companyId: string;
  fetcher?: typeof fetch;
  onShowToast?: (msg: string) => void;
  onChanged?: () => void;
  confirmFn?: (msg: string) => boolean;
}) {
  const [rows, setRows] = useState<CompanyMergeRow[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!fetcher) return;
    try {
      const r = await fetcher(`/api/companies/${encodeURIComponent(companyId)}/merges`, { cache: 'no-store' });
      if (!r.ok) return;
      const j = await r.json().catch(() => null);
      setRows(Array.isArray(j?.data) ? (j.data as CompanyMergeRow[]) : []);
    } catch {
      setRows([]);
    }
  }, [companyId, fetcher]);

  useEffect(() => {
    void load();
  }, [load]);

  const undo = async (row: CompanyMergeRow) => {
    if (!fetcher) return;
    const ask = confirmFn || ((m: string) => (typeof window !== 'undefined' ? window.confirm(m) : false));
    if (!ask(`Desfazer a unificação com "${row.mergedName}"? A empresa volta para a base e os registros movidos retornam a ela.`)) return;
    setBusy(row.id);
    setError(null);
    try {
      const r = await fetcher('/api/companies/merge/undo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mergeId: row.id }),
      });
      const j = await r.json().catch(() => null);
      if (!r.ok) {
        setError((j && typeof j.error === 'string' && j.error) || `Erro ${r.status}.`);
        return;
      }
      onShowToast?.(`Unificação desfeita: ${row.mergedName} voltou para a base.`);
      await load();
      onChanged?.();
    } catch {
      setError('Falha de conexão.');
    } finally {
      setBusy(null);
    }
  };

  if (!rows.length) return null;
  return (
    <div className="border-t border-slate-100 pt-3 space-y-2" data-testid="company-merges-panel">
      <div className="text-[11px] font-semibold text-slate-500">Unificações</div>
      {error ? (
        <p className="text-[11px] text-rose-700" data-testid="company-merges-error">{error}</p>
      ) : null}
      {rows.map((row) => (
        <div key={row.id} className="rounded-md border border-slate-200 p-2 space-y-1 text-xs" data-testid="company-merge-row" data-status={row.status}>
          <div className="font-semibold text-slate-800 break-words">{row.mergedName || row.mergedId}</div>
          <div className="text-[11px] text-slate-500">
            {row.actorName || 'Sistema'} {MERGE_ORIGIN_LABEL[row.origin || ''] || ''} · {new Date(row.mergedAt).toLocaleString('pt-BR')} · {movedSummary(row.movedCounts)}
          </div>
          {row.status === 'UNDONE' ? (
            <div className="text-[11px] text-slate-500">Desfeita{row.undoneAt ? ` em ${new Date(row.undoneAt).toLocaleString('pt-BR')}` : ''}</div>
          ) : row.canUndo ? (
            <button
              type="button"
              disabled={busy === row.id}
              onClick={() => void undo(row)}
              className="text-[11px] font-semibold text-sky-700 hover:underline cursor-pointer disabled:opacity-50"
              data-testid="company-merge-undo"
            >
              {busy === row.id ? 'Desfazendo…' : 'Desfazer'}
            </button>
          ) : null}
        </div>
      ))}
    </div>
  );
}

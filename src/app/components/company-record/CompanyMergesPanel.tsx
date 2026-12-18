'use client';

/**
 * Unificações da empresa (Base principal, 15/12/2026): lista as mesclas em que esta empresa
 * participou e permite desfazer (POST /api/companies/merge/undo). A permissão é decidida no
 * servidor (canUndo); o botão só aparece quando o servidor libera.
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

/** Mensagem de erro do carregamento (403 tem texto próprio, sempre com "Tentar de novo"). */
export function mergesLoadErrorText(status: number | null): string {
  if (status === 403) return 'Seu perfil não pode ver as unificações desta empresa.';
  if (status === null) return 'Falha de conexão ao carregar as unificações.';
  return `Não foi possível carregar as unificações (erro ${status}).`;
}

type LoadState = { kind: 'loading' } | { kind: 'ready' } | { kind: 'error'; message: string };

export default function CompanyMergesPanel({
  companyId,
  kind = 'company',
  fetcher,
  onShowToast,
  onChanged,
  confirmFn,
}: {
  companyId: string;
  /** 18/12: o mesmo painel serve à ficha do contato (mesclagens de contatos). */
  kind?: 'company' | 'contact';
  fetcher?: typeof fetch;
  onShowToast?: (msg: string) => void;
  onChanged?: () => void;
  confirmFn?: (msg: string) => boolean;
}) {
  const [rows, setRows] = useState<CompanyMergeRow[]>([]);
  const [load, setLoad] = useState<LoadState>({ kind: 'loading' });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!fetcher) return;
    setLoad({ kind: 'loading' });
    try {
      const r = await fetcher(`/api/${kind === 'contact' ? 'contacts' : 'companies'}/${encodeURIComponent(companyId)}/merges`, { cache: 'no-store' });
      if (!r.ok) {
        setLoad({ kind: 'error', message: mergesLoadErrorText(r.status) });
        return;
      }
      const j = await r.json().catch(() => null);
      setRows(Array.isArray(j?.data) ? (j.data as CompanyMergeRow[]) : []);
      setLoad({ kind: 'ready' });
    } catch {
      setLoad({ kind: 'error', message: mergesLoadErrorText(null) });
    }
  }, [companyId, fetcher, kind]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const undo = async (row: CompanyMergeRow) => {
    if (!fetcher) return;
    const ask = confirmFn || ((m: string) => (typeof window !== 'undefined' ? window.confirm(m) : false));
    const what = kind === 'contact' ? 'O contato volta para a base e as atividades e negócios movidos retornam a ele.' : 'A empresa volta para a base e os registros movidos retornam a ela.';
    if (!ask(`Desfazer a unificação com "${row.mergedName}"? ${what}`)) return;
    setBusy(row.id);
    setError(null);
    try {
      const r = await fetcher(kind === 'contact' ? '/api/contacts/merge/undo' : '/api/companies/merge/undo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mergeId: row.id }),
      });
      const j = await r.json().catch(() => null);
      if (!r.ok) {
        setError((j && typeof j.error === 'string' && j.error) || `Erro ${r.status}.`);
        // 409: a unificação mudou (já desfeita/empresa mudou) => recarrega a lista.
        if (r.status === 409) await reload();
        return;
      }
      onShowToast?.(`Unificação desfeita: ${row.mergedName} voltou para a base.`);
      await reload();
      onChanged?.();
    } catch {
      setError('Falha de conexão.');
    } finally {
      setBusy(null);
    }
  };

  if (!fetcher) return null;
  if (load.kind === 'ready' && !rows.length && !error) return null;
  return (
    <div className="border-t border-[#cbd6e2] pt-3 space-y-2 text-[#33475b]" data-testid="company-merges-panel" aria-busy={load.kind === 'loading'}>
      <div className="text-[11px] font-semibold text-[#33475b]">Unificações</div>
      {load.kind === 'loading' ? (
        <p className="text-[11px] text-[#516f90]" data-testid="company-merges-loading">Carregando unificações…</p>
      ) : null}
      {load.kind === 'error' ? (
        <div role="alert" className="rounded-[3px] border border-[#cbd6e2] p-2 text-[11px] space-y-1" data-testid="company-merges-load-error">
          <p className="text-rose-700">{load.message}</p>
          <button type="button" onClick={() => void reload()} className="font-semibold text-[#0091ae] hover:underline cursor-pointer" data-testid="company-merges-retry">
            Tentar de novo
          </button>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-[11px] text-rose-700" data-testid="company-merges-error">{error}</p>
      ) : null}
      {load.kind === 'ready' &&
        rows.map((row) => (
          <div key={row.id} className="rounded-[3px] border border-[#cbd6e2] bg-white p-2 space-y-1 text-xs text-[#33475b]" data-testid="company-merge-row" data-status={row.status}>
            <div className="font-semibold break-words">{row.mergedName || row.mergedId}</div>
            <div className="text-[11px] text-[#516f90]">
              {row.actorName || 'Sistema'} {MERGE_ORIGIN_LABEL[row.origin || ''] || ''} · {new Date(row.mergedAt).toLocaleString('pt-BR')}
              {row.movedCounts ? ` · ${movedSummary(row.movedCounts)}` : ''}
            </div>
            {row.status === 'UNDONE' ? (
              <div className="text-[11px] text-[#516f90]">Desfeita{row.undoneAt ? ` em ${new Date(row.undoneAt).toLocaleString('pt-BR')}` : ''}</div>
            ) : row.canUndo ? (
              <button
                type="button"
                disabled={busy === row.id}
                onClick={() => void undo(row)}
                className="text-[11px] font-semibold text-[#0091ae] hover:underline cursor-pointer disabled:opacity-50"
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

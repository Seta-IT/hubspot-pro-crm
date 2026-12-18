'use client';
// ============================================================================
// Data Health > Pendentes de importação: importar o histórico de atividades do HubSpot
// (paridade, item 1). Só administradores. Cada clique importa um lote (até 2.000 registros
// por tipo) e o progresso fica salvo; "Simular" só conta, sem gravar.
// ============================================================================
import React, { useCallback, useEffect, useState } from 'react';

type Cursor = { done: boolean; read: number; imported: number; skipped: number; updatedAt: string } | null;
type Status = { tokenConfigured: boolean; counts: Record<string, number>; cursors: Record<string, Cursor> };

const KINDS: Array<{ id: string; label: string }> = [
  { id: 'CALL', label: 'Chamadas' },
  { id: 'MEETING', label: 'Reuniões' },
  { id: 'NOTE', label: 'Notas' },
  { id: 'TASK', label: 'Tarefas' },
  { id: 'EMAIL', label: 'E-mails' },
];

export default function HubspotHistoryImportPanel() {
  const [status, setStatus] = useState<Status | null>(null);
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/migration/hubspot/activities', { cache: 'no-store' });
      if (r.status === 403 || r.status === 401) return setHidden(true);
      const j = await r.json().catch(() => null);
      if (r.ok && j?.data) setStatus(j.data as Status);
    } catch {
      /* painel some sem rede */
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const run = async (kind: string, dryRun: boolean) => {
    setBusy(kind + (dryRun ? ':dry' : ''));
    setMsg(null);
    try {
      const r = await fetch('/api/migration/hubspot/activities', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind, dryRun, maxPages: 20 }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) setMsg(String(j?.error || `Erro ${r.status}`));
      else {
        const d = j.data || {};
        const label = KINDS.find((k) => k.id === kind)?.label || kind;
        setMsg(
          `${label}: ${d.read || 0} lidos, ${d.imported || 0} ${dryRun ? 'seriam importados' : 'importados'}` +
            `${d.complemented ? `, ${d.complemented} já estavam no STI-hub e ${dryRun ? 'seriam complementadas' : 'foram complementadas'}` : ''}${d.duplicates ? `, ${d.duplicates} já importadas antes` : ''}${d.skippedUnlinked ? `, ${d.skippedUnlinked} sem contato/empresa/negócio no STI-hub` : ''}` +
            `${d.done ? '. Tudo lido.' : '. Ainda há mais: clique de novo para o próximo lote.'}`
        );
      }
    } finally {
      setBusy(null);
      void load();
    }
  };

  if (hidden || !status) return null;
  return (
    <div className="mt-4 bg-white rounded-xl border border-slate-200 p-5 space-y-3 text-xs" data-testid="hubspot-history-import">
      <div>
        <h3 className="text-sm font-semibold text-slate-900">Histórico de atividades do HubSpot</h3>
        <p className="text-[11px] text-slate-500">
          Traz chamadas, reuniões, notas, tarefas e e-mails do HubSpot para as fichas. Fica em tabela própria, sem pesar no CRM. Pode
          repetir: o que já foi importado não duplica.
        </p>
      </div>
      {!status.tokenConfigured ? (
        <div className="p-2 rounded bg-amber-50 border border-amber-200 text-amber-900">
          Falta o token do app privado do HubSpot no servidor (HUBSPOT_PRIVATE_APP_TOKEN).
        </div>
      ) : null}
      <table className="w-full text-left">
        <thead>
          <tr className="text-[11px] uppercase text-slate-500 border-b border-slate-200">
            <th className="py-2 pr-3">Tipo</th>
            <th className="py-2 pr-3 text-right">No STI-hub</th>
            <th className="py-2 pr-3 text-right">Lidos no HubSpot</th>
            <th className="py-2 pr-3">Situação</th>
            <th className="py-2 pr-3" />
          </tr>
        </thead>
        <tbody>
          {KINDS.map((k) => {
            const c = status.cursors[k.id];
            return (
              <tr key={k.id} className="border-b border-slate-100">
                <td className="py-2 pr-3 font-medium text-slate-800">{k.label}</td>
                <td className="py-2 pr-3 text-right">{k.id === 'EMAIL' ? (c?.imported ?? 0) : status.counts[k.id] || 0}</td>
                <td className="py-2 pr-3 text-right">{c?.read ?? 0}</td>
                <td className="py-2 pr-3 text-slate-600">{c?.done ? 'Concluído' : c ? 'Em andamento' : 'Não iniciado'}</td>
                <td className="py-2 pr-3 text-right whitespace-nowrap">
                  <button type="button" disabled={!status.tokenConfigured || !!busy} onClick={() => void run(k.id, true)} className="px-2 py-1 rounded border border-slate-300 cursor-pointer disabled:opacity-40 mr-1">
                    Simular
                  </button>
                  <button type="button" disabled={!status.tokenConfigured || !!busy || !!c?.done} onClick={() => void run(k.id, false)} className="px-2 py-1 rounded bg-[#ff7a59] text-white font-semibold cursor-pointer disabled:opacity-40" data-testid={`hubspot-history-run-${k.id.toLowerCase()}`}>
                    {busy === k.id ? 'Importando...' : 'Importar lote'}
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {msg ? <div className="p-2 rounded bg-slate-50 border border-slate-200 text-slate-800" role="status">{msg}</div> : null}
    </div>
  );
}

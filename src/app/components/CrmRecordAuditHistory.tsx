'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { CrmRecordAuditEntry } from '../../db/types';
import { AUDIT_EMPTY, presentAuditHistory, type AuditDisplayEntry } from '../../modules/crm-audit/audit-display';

/** Lista de entradas já apresentadas (puro: usado pela seção e pela captura de tela). */
export function AuditHistoryList({ entries, loading = false }: { entries: AuditDisplayEntry[]; loading?: boolean }) {
  return (
    <>
      {loading && <p className="text-slate-500">Carregando...</p>}
      {!loading && entries.length === 0 && <p className="text-slate-500">Nenhuma alteração registrada.</p>}
      {entries.map((e) => (
        <div key={e.id} className="border-t border-slate-100 pt-2" data-testid="crm-audit-entry">
          <div className="text-slate-800">
            <strong>{e.authorName}</strong>
            {e.authorEmail ? <span className="text-slate-500"> ({e.authorEmail})</span> : null} {e.actionLabel}
            {e.sourceLabel ? ` · ${e.sourceLabel}` : ''}
          </div>
          <div className="text-slate-500" title={e.whenFull}>{e.when}</div>
          {e.details && <div className="text-slate-600">{e.details}</div>}
          {e.mergeText && <div className="text-slate-600">{e.mergeText}</div>}
          {e.lines.length > 0 && (
            <ul className="mt-1 space-y-0.5">
              {e.lines.map((l) => (
                <li key={l.key} className="text-slate-600" data-testid="crm-audit-line">
                  <span className="font-semibold">{l.label}</span>:{' '}
                  <span className={l.before === AUDIT_EMPTY ? 'text-slate-400' : ''}>{l.before}</span> →{' '}
                  <span className="text-slate-800">{l.after}</span>
                </li>
              ))}
              {e.hiddenLineCount > 0 && <li className="text-slate-400">+ {e.hiddenLineCount} outra(s) alteração(ões)</li>}
            </ul>
          )}
        </div>
      ))}
    </>
  );
}

/** Histórico de auditoria (quem fez, quando e o quê) de um contato ou empresa. */
export default function CrmRecordAuditHistory({
  entityType,
  entityId,
  refreshKey,
}: {
  entityType: 'CONTACT' | 'COMPANY';
  entityId: string;
  refreshKey?: unknown;
}) {
  const [entries, setEntries] = useState<CrmRecordAuditEntry[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  // Entradas sem nenhuma linha visível (só campos internos) não aparecem.
  const visible = useMemo(() => presentAuditHistory(entries), [entries]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ entityType, entityId, limit: '50' });
      const res = await fetch(`/api/data-health/audit?${qs.toString()}`, { cache: 'no-store' });
      if (res.ok) {
        const j = await res.json();
        setEntries(Array.isArray(j.data) ? j.data : []);
      }
    } catch {
      // histórico é best-effort
    } finally {
      setLoading(false);
    }
  }, [entityType, entityId]);

  useEffect(() => {
    if (open) load();
  }, [open, load, refreshKey]);

  return (
    <div className="rounded-xl border border-slate-200 bg-white" data-testid="crm-record-audit-history">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="w-full px-4 py-2.5 flex items-center justify-between text-xs font-semibold uppercase text-slate-700 cursor-pointer"
      >
        <span>Histórico de alterações (auditoria)</span>
        <span className="text-slate-500">{open ? 'Ocultar' : 'Ver'}</span>
      </button>
      {open && (
        <div className="px-4 pb-3 space-y-2 text-xs">
          <AuditHistoryList entries={visible} loading={loading} />
        </div>
      )}
    </div>
  );
}

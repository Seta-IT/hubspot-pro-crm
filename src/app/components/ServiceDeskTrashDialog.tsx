'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { RotateCcw, Trash2, X } from 'lucide-react';
import type { ServiceTicket } from '../../db/types';
import { displayTicketSubject } from '../lib/setadesk-ticket-search';
import { forgetDeletedTicket } from '../lib/durable-storage';
import { TICKET_RESTORE_TOAST, TICKET_TRASH_EMPTY, TICKET_TRASH_SIDEBAR_LABEL } from '../lib/setadesk-trash-copy';

type TrashedTicket = Pick<ServiceTicket, 'id' | 'key' | 'subject' | 'deletedAt' | 'deletedBy' | 'deleteReason'>;

interface Props {
  onClose: () => void;
  /** Chamado apos restaurar, para a tela de Chamados recarregar a fila. */
  onChanged?: () => void | Promise<unknown>;
  onNotify?: (message: string) => void;
}

const fmt = (iso?: string | null): string => {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('pt-BR');
};

/**
 * Lixeira de chamados: lista os chamados enviados para a lixeira e permite restaurar.
 * A alcada e a mesma de excluir (verificada no servidor; sem ela a API devolve 403).
 * A exclusao definitiva existe so na API (administrador + confirmacao pela chave do chamado).
 */
export default function ServiceDeskTrashDialog({ onClose, onChanged, onNotify }: Props) {
  const [items, setItems] = useState<TrashedTicket[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/tickets/trash?limit=200');
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(typeof json?.error === 'string' && json.error ? json.error : 'Não foi possível abrir a lixeira.');
        setItems([]);
      } else {
        setItems(Array.isArray(json.data) ? (json.data as TrashedTicket[]) : []);
      }
    } catch {
      setError('Não foi possível abrir a lixeira.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const restore = async (t: TrashedTicket) => {
    if (busyId) return;
    setBusyId(t.id);
    setError(null);
    try {
      const res = await fetch(`/api/tickets/${encodeURIComponent(t.id)}/restore`, { method: 'POST' });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(typeof json?.error === 'string' && json.error ? json.error : 'Não foi possível restaurar o chamado.');
        return;
      }
      forgetDeletedTicket(t.id, t.key);
      setItems((prev) => prev.filter((x) => x.id !== t.id));
      onNotify?.(TICKET_RESTORE_TOAST);
      await onChanged?.();
    } catch {
      setError('Não foi possível restaurar o chamado.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="setadesk-trash-title"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-[760px] max-h-[85vh] flex flex-col overflow-hidden">
        <div className="p-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
          <h3 id="setadesk-trash-title" className="text-sm font-semibold text-slate-800 inline-flex items-center gap-2">
            <Trash2 className="w-4 h-4 text-slate-500" /> {TICKET_TRASH_SIDEBAR_LABEL}
          </h3>
          <button type="button" onClick={onClose} aria-label="Fechar" className="p-1 rounded-lg text-slate-500 hover:bg-slate-200 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="px-4 py-2 text-[11px] text-slate-600 border-b border-slate-100">
          Chamados enviados para a lixeira não aparecem nas listas, indicadores nem no portal. Restaurar devolve o chamado à fila.
        </div>
        <div className="overflow-y-auto p-3 space-y-2">
          {error && <div role="alert" className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">{error}</div>}
          {loading && <div className="text-xs text-slate-500 px-1 py-3">Carregando…</div>}
          {!loading && !error && items.length === 0 && <div className="text-xs text-slate-500 px-1 py-3">{TICKET_TRASH_EMPTY}</div>}
          {items.map((t) => (
            <div key={t.id} className="border border-slate-200 rounded-lg px-3 py-2 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-slate-800 truncate">
                  <span className="font-mono mr-2">{t.key}</span>
                  {displayTicketSubject(t.subject)}
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5">
                  Enviado em {fmt(t.deletedAt)}
                  {t.deletedBy ? ` por ${t.deletedBy}` : ''}
                  {t.deleteReason ? ` — motivo: ${t.deleteReason}` : ''}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void restore(t)}
                disabled={busyId !== null}
                className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-[11px] font-semibold text-emerald-800 cursor-pointer disabled:opacity-40"
              >
                <RotateCcw className="w-3 h-3" /> Restaurar
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

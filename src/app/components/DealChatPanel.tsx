'use client';

import React, { useCallback, useEffect, useState } from 'react';
import ListRefreshButton from './ListRefreshButton';
import { WonWorkflowBlockedNotice } from './DealWonWorkflowPanel';
import {
  activityTypeLabel,
  DEAL_CHAT_MAX_CHARS,
  DEAL_MESSAGE_ACTIVITY_TYPES,
  filterTimeline,
  formatChatDate,
  validateChatDraft,
  wonWorkflowAccess,
  wonWorkflowApi,
  type DealChatData,
  type TimelineFilter,
} from '../lib/won-workflow-ui';

export interface DealChatPanelProps {
  dealId: string;
  /** RBAC do item crm.deals_kanban (editar). Sem ele só se lê o chat. */
  canEdit: boolean;
  onShowToast?: (msg: string) => void;
}

type ChatState =
  | { kind: 'loading' }
  | { kind: 'ready'; data: DealChatData }
  | { kind: 'blocked'; reason: 'migration_pending' | 'forbidden'; message: string }
  | { kind: 'error'; message: string };

const FILTERS: Array<{ id: TimelineFilter; label: string }> = [
  { id: 'ALL', label: 'Tudo' },
  { id: 'CHAT', label: 'Mensagens' },
  { id: 'EVENTS', label: 'Eventos' },
];

export default function DealChatPanel({ dealId, canEdit, onShowToast }: DealChatPanelProps) {
  const access = wonWorkflowAccess(canEdit);
  const [state, setState] = useState<ChatState>({ kind: 'loading' });
  const [refreshing, setRefreshing] = useState(false);
  const [filter, setFilter] = useState<TimelineFilter>('ALL');
  const [text, setText] = useState('');
  const [activity, setActivity] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  const load = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!opts?.silent) setState({ kind: 'loading' });
      const r = await wonWorkflowApi.loadChat(fetch as never, dealId);
      if (r.ok) setState({ kind: 'ready', data: r.data });
      else if (r.kind === 'migration_pending' || r.kind === 'forbidden') setState({ kind: 'blocked', reason: r.kind, message: r.message });
      else setState({ kind: 'error', message: r.message });
    },
    [dealId]
  );

  useEffect(() => {
    setText('');
    setSendError(null);
    void load();
  }, [load]);

  const send = async () => {
    const v = validateChatDraft(text);
    if (!v.ok) {
      setSendError(v.message);
      return;
    }
    setSending(true);
    setSendError(null);
    try {
      const r = await wonWorkflowApi.postMessage(fetch as never, dealId, v.body, activity || undefined);
      if (r.ok) {
        setText('');
        setActivity('');
        await load({ silent: true });
        onShowToast?.('Mensagem enviada.');
      } else if (r.kind === 'migration_pending' || r.kind === 'forbidden') {
        setState({ kind: 'blocked', reason: r.kind, message: r.message });
      } else {
        setSendError(r.message);
      }
    } finally {
      setSending(false);
    }
  };

  const header = (
    <div className="flex items-center justify-between gap-2">
      <div className="text-xs font-semibold text-slate-800">Chat do negócio</div>
      <ListRefreshButton
        listing="deal-chat"
        loading={refreshing}
        ariaLabel="Atualizar chat do negócio"
        onClick={async () => {
          setRefreshing(true);
          try {
            await load({ silent: true });
          } finally {
            setRefreshing(false);
          }
        }}
      />
    </div>
  );

  if (state.kind === 'loading') {
    return (
      <div className="p-4 text-xs text-slate-500" data-testid="deal-chat-loading">
        Carregando…
      </div>
    );
  }
  if (state.kind === 'blocked') {
    return (
      <div className="p-4 space-y-3" data-testid="deal-chat-panel">
        {header}
        <WonWorkflowBlockedNotice reason={state.reason} message={state.message} />
      </div>
    );
  }
  if (state.kind === 'error') {
    return (
      <div className="p-4 space-y-3" data-testid="deal-chat-panel">
        {header}
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800">
          {state.message}
        </div>
      </div>
    );
  }

  const items = filterTimeline(state.data.timeline, filter);
  return (
    <div className="p-4 space-y-3" data-testid="deal-chat-panel">
      {header}

      {access.canEdit ? (
        <div className="rounded-lg border border-slate-200 p-3 space-y-2" data-testid="deal-chat-composer">
          <label className="block text-[10px] font-semibold text-slate-400" htmlFor="deal-chat-text">
            Nova mensagem
          </label>
          <textarea
            id="deal-chat-text"
            className="w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-800"
            rows={3}
            maxLength={DEAL_CHAT_MAX_CHARS}
            value={text}
            disabled={sending}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') void send();
            }}
          />
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Registrar como atividade"
              className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-700"
              value={activity}
              disabled={sending}
              onChange={(e) => setActivity(e.target.value)}
            >
              <option value="">Mensagem</option>
              {DEAL_MESSAGE_ACTIVITY_TYPES.map((t) => (
                <option key={t} value={t}>
                  Atividade: {activityTypeLabel(t)}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={sending || !text.trim()}
              onClick={() => void send()}
              className="px-3 py-1.5 rounded-md bg-accent text-white text-xs font-semibold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {sending ? 'Enviando…' : 'Enviar'}
            </button>
            <span className="text-[10px] text-slate-400">{text.length}/{DEAL_CHAT_MAX_CHARS}</span>
          </div>
          {sendError && (
            <p role="alert" className="text-xs text-red-700" data-testid="deal-chat-error">
              {sendError}
            </p>
          )}
        </div>
      ) : (
        <p className="text-[11px] text-slate-500" data-testid="deal-chat-readonly">
          {access.readOnlyNotice}
        </p>
      )}

      <div className="flex items-center gap-0 border-b border-slate-100" role="tablist" aria-label="Filtrar linha do tempo">
        {FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            role="tab"
            aria-selected={filter === f.id}
            onClick={() => setFilter(f.id)}
            className={`px-3 py-1.5 text-xs font-semibold border-b-2 cursor-pointer ${
              filter === f.id ? 'border-accent text-accent' : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      {items.length === 0 ? (
        <p className="text-xs text-slate-500" data-testid="deal-chat-empty">
          Nada por aqui ainda.
        </p>
      ) : (
        <ul className="space-y-2" data-testid="deal-chat-timeline">
          {items.map((i) => (
            <li
              key={`${i.source}-${i.id}`}
              data-source={i.source}
              className={`rounded-lg border p-3 text-xs ${i.source === 'CHAT' ? 'border-slate-200 bg-white' : 'border-slate-100 bg-slate-50'}`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                <span className="font-semibold text-slate-700">{i.author}</span>
                <time dateTime={i.createdAt}>{formatChatDate(i.createdAt)}</time>
              </div>
              {i.source !== 'CHAT' && <div className="mt-1 font-semibold text-slate-800">{i.title}</div>}
              {i.source === 'CHAT' && i.kind.startsWith('ACTIVITY_') && (
                <div className="mt-1 text-[10px] font-semibold text-accent">{activityTypeLabel(i.kind.replace('ACTIVITY_', ''))}</div>
              )}
              {i.body && <p className="mt-1 whitespace-pre-wrap text-slate-700">{i.body}</p>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

'use client';
// ============================================================================
// STI-hub — cartão de e-mail da linha do tempo no padrão HubSpot (17/12/2026).
// Fechado: "E-mail - Assunto de Fulano", "para Ciclano", bolinha de status e prévia do texto.
// Aberto: avatar, remetente, "para Nome <e-mail>" (com Cc), Responder / Encaminhar / Excluir
// e o corpo inteiro. Regras puras em lib/email-activity.ts.
// ============================================================================
import React, { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, CornerUpLeft, CornerUpRight, Paperclip, Trash2 } from 'lucide-react';
import type { ActivityItem } from '../../lib/contact-record';
import { displayRecipient, emailInitials, emailStatusLabel, formatEmailActivityDate } from '../../lib/email-activity';

export type EmailActivityActions = {
  onReply?: (it: ActivityItem) => void;
  onForward?: (it: ActivityItem) => void;
  /** Só e-mails da caixa (messageId). Deve pedir confirmação e recarregar a lista. */
  onDelete?: (it: ActivityItem) => void;
};

const TONE_DOT: Record<string, string> = {
  sent: 'bg-emerald-600',
  opened: 'bg-sky-600',
  received: 'bg-slate-400',
};

const ACTION_BTN =
  'inline-flex items-center gap-1.5 px-3 py-1 rounded-full border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer';

export default function EmailActivityCard({
  it,
  collapsed = false,
  testIdPrefix,
  actions,
}: {
  it: ActivityItem;
  /** "Recolher tudo": só a linha do assunto. */
  collapsed?: boolean;
  testIdPrefix: string;
  actions?: EmailActivityActions;
}) {
  const info = it.email!;
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (collapsed) setOpen(false);
  }, [collapsed]);
  const status = emailStatusLabel(info);
  const toNames = info.to.map(displayRecipient).filter(Boolean);
  const fromLabel = info.fromName || info.fromAddress || it.actor || '';
  const date = formatEmailActivityDate(it.at);
  const canDelete = Boolean(actions?.onDelete && info.messageId);

  return (
    <div
      className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm"
      data-testid={`${testIdPrefix}-activity-item`}
      data-kind="EMAIL"
      data-email-open={open ? '1' : '0'}
    >
      <div className="flex items-start gap-2">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="mt-0.5 p-0.5 rounded text-slate-500 hover:bg-slate-100 cursor-pointer"
          aria-label={open ? 'Recolher e-mail' : 'Abrir e-mail'}
          aria-expanded={open}
          data-testid={`${testIdPrefix}-email-toggle`}
        >
          {open ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
        </button>
        <button type="button" onClick={() => setOpen((v) => !v)} className="min-w-0 flex-1 text-left cursor-pointer">
          <div className="text-[13px] text-slate-800 leading-snug">
            <span className="font-semibold">E-mail - {it.title}</span>
            {fromLabel ? <span className="text-slate-600"> de {fromLabel}</span> : null}
          </div>
          {!open && !collapsed && toNames.length ? (
            <div className="text-xs text-slate-600 mt-0.5">
              para <span className="font-semibold text-sky-700">{toNames.join(', ')}</span>
            </div>
          ) : null}
        </button>
        <div className="text-xs text-slate-500 shrink-0 pt-0.5">{date}</div>
      </div>

      {open ? (
        <div className="pl-7 mt-2">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="flex items-start gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-full bg-slate-200 text-slate-700 text-xs font-semibold flex items-center justify-center shrink-0" aria-hidden>
                {emailInitials(fromLabel, info.fromAddress)}
              </div>
              <div className="min-w-0">
                <div className="text-sm font-semibold text-slate-900 truncate">{fromLabel || 'Remetente'}</div>
                {info.to.length ? (
                  <div className="text-xs text-slate-600 break-words">para {info.to.join(', ')}</div>
                ) : null}
                {info.cc.length ? <div className="text-xs text-slate-500 break-words">cc {info.cc.join(', ')}</div> : null}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {actions?.onReply ? (
                <button type="button" className={ACTION_BTN} onClick={() => actions.onReply!(it)} data-testid={`${testIdPrefix}-email-reply`}>
                  <CornerUpLeft className="w-3.5 h-3.5" /> Responder
                </button>
              ) : null}
              {actions?.onForward ? (
                <button type="button" className={ACTION_BTN} onClick={() => actions.onForward!(it)} data-testid={`${testIdPrefix}-email-forward`}>
                  <CornerUpRight className="w-3.5 h-3.5" /> Encaminhar
                </button>
              ) : null}
              {canDelete ? (
                <button type="button" className={ACTION_BTN} onClick={() => actions!.onDelete!(it)} data-testid={`${testIdPrefix}-email-delete`}>
                  <Trash2 className="w-3.5 h-3.5" /> Excluir
                </button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      {!collapsed ? (
        <div className={open ? 'pl-7 mt-2' : 'pl-7 mt-1.5'}>
          <div className="flex items-center gap-1.5 text-xs text-slate-600" data-testid={`${testIdPrefix}-email-status`}>
            <span className={`w-2 h-2 rounded-full ${TONE_DOT[status.tone]}`} aria-hidden />
            {status.label}
          </div>
          {it.body ? (
            <p className={`text-[13px] text-slate-800 mt-1.5 whitespace-pre-line leading-relaxed ${open ? '' : 'line-clamp-3'}`}>{it.body}</p>
          ) : null}
          {open && info.attachmentNames.length ? (
            <ul className="flex flex-wrap gap-1.5 mt-2">
              {info.attachmentNames.map((n) => (
                <li key={n} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 text-[11px] font-semibold text-slate-700">
                  <Paperclip className="w-3 h-3" /> {n}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

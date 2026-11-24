'use client';

/**
 * Barra de atividades da ficha (Observação, E-mail, Chamada, Tarefa, Reunião, Mais),
 * janelas flutuantes e opção "Reordenar botões de atividade" persistida por usuário.
 * Reusada no Negócio, Contato, Empresa e Chamado.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  CalendarDays,
  ChevronDown,
  ChevronUp,
  ListTodo,
  Mail,
  MoreHorizontal,
  Phone,
  StickyNote,
} from 'lucide-react';
import { CrmEmailComposerModal } from './email/CrmEmailComposerModal';
import {
  LogActivityWindow,
  MeetingSchedulerModal,
  MoreActivitiesMenu,
  NoteWindow,
  TaskWindow,
  type AssocCandidate,
  type TaskPayload,
  type TimelinePayload,
} from './ActivityWindows';
import AssociationSidePanel from './AssociationSidePanel';
import { agendaFromSources, type ActivityAssoc, type AgendaItem, type MoreOptionId } from '../lib/activity-composer';
import {
  ACTIVITY_BUTTON_LABELS,
  DEFAULT_ACTIVITY_BUTTON_ORDER,
  normalizeActivityButtonOrder,
  type ActivityButtonId,
} from '../lib/activity-button-order';
import type { ComposerContactInput, ComposerRecordKind } from '../lib/email-composer';
import type { EmailRecordRef } from './email/mailbox-client';

export type RecordActivityOpenCommand = {
  kind: 'NOTE' | 'TASK' | 'LOG' | 'MEETING' | 'EMAIL';
  option?: MoreOptionId;
  seq: number;
};

export interface RecordActivityDockProps {
  recordKind: ComposerRecordKind | 'ticket';
  recordId: string;
  recordLabel: string;
  initialAssoc: ActivityAssoc;
  candidates: AssocCandidate[];
  defaultTo?: string;
  suggestions?: string[];
  contact?: ComposerContactInput | null;
  company?: { id: string; name?: string | null; domain?: string | null } | null;
  deal?: { id: string; title?: string | null; value?: number | null } | null;
  associatedContacts?: ComposerContactInput[];
  emailRecord?: EmailRecordRef;
  canSendEmail?: boolean;
  currentUserName?: string | null;
  ownerOptions?: string[];
  moreExtra?: Array<{ id: string; label: string; onClick: () => void }>;
  /** Abre uma janela a partir da linha do tempo da ficha (ex.: log de e-mail no negócio). */
  command?: RecordActivityOpenCommand | null;
  onCreateTimeline: (payload: TimelinePayload) => Promise<void>;
  onCreateTask: (payload: TaskPayload) => Promise<void>;
  onShowToast?: (message: string) => void;
  className?: string;
}

export default function RecordActivityDock({
  recordKind,
  recordId,
  recordLabel,
  initialAssoc,
  candidates,
  defaultTo = '',
  suggestions = [],
  contact = null,
  company = null,
  deal = null,
  associatedContacts = [],
  emailRecord,
  canSendEmail = false,
  currentUserName = null,
  ownerOptions = [],
  moreExtra,
  command,
  onCreateTimeline,
  onCreateTask,
  onShowToast,
  className,
}: RecordActivityDockProps) {
  const [order, setOrder] = useState<ActivityButtonId[]>(DEFAULT_ACTIVITY_BUTTON_ORDER);
  const [emailOpen, setEmailOpen] = useState(false);
  const [activityWin, setActivityWin] = useState<{ kind: 'NOTE' | 'TASK' | 'LOG' | 'MEETING'; option?: MoreOptionId; seq: number } | null>(
    null
  );
  const [activityMin, setActivityMin] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [reorderOpen, setReorderOpen] = useState(false);
  const [reorderDraft, setReorderDraft] = useState<ActivityButtonId[]>(DEFAULT_ACTIVITY_BUTTON_ORDER);
  const [reorderSaving, setReorderSaving] = useState(false);
  const [activityAssocPick, setActivityAssocPick] = useState<{ kind: 'contacts' | 'companies'; apply: (id: string) => void } | null>(
    null
  );
  const [agenda, setAgenda] = useState<AgendaItem[]>([]);
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);

  useEffect(() => {
    if (activityWin?.kind !== 'MEETING') return;
    let cancelled = false;
    (async () => {
      try {
        const [ev, tk] = await Promise.all([
          fetch('/api/timeline?type=MEETING', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : { data: [] })),
          fetch('/api/tasks', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : { data: [] })),
        ]);
        if (!cancelled) setAgenda(agendaFromSources(ev.data || [], tk.data || [], currentUserName));
      } catch {
        if (!cancelled) setAgenda([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activityWin?.kind, activityWin?.seq, currentUserName]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/me/activity-button-order', { cache: 'no-store' });
        if (!res.ok) return;
        const json = await res.json();
        if (cancelled) return;
        setOrder(normalizeActivityButtonOrder(json?.data?.activityButtonOrder));
      } catch {
        /* mantém a ordem padrão se a sessão não estiver pronta */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!command) return;
    if (command.kind === 'EMAIL') {
      if (canSendEmail) setEmailOpen(true);
      return;
    }
    setActivityWin({ kind: command.kind, option: command.option, seq: command.seq });
    setActivityMin(false);
  }, [command, canSendEmail]);

  const openActivity = (kind: 'NOTE' | 'TASK' | 'LOG' | 'MEETING', option?: MoreOptionId) => {
    setMoreMenuOpen(false);
    setActivityWin({ kind, option, seq: Date.now() });
    setActivityMin(false);
  };

  const openEmail = () => {
    if (!canSendEmail) return;
    setMoreMenuOpen(false);
    setEmailOpen(true);
  };

  const clickById: Record<ActivityButtonId, () => void> = {
    note: () => openActivity('NOTE'),
    email: openEmail,
    call: () => openActivity('LOG', 'CALL'),
    task: () => openActivity('TASK'),
    meeting: () => openActivity('MEETING'),
    more: () => setMoreMenuOpen((v) => !v),
  };

  const icons: Record<ActivityButtonId, React.ReactNode> = {
    note: <StickyNote className="w-4 h-4" />,
    email: <Mail className="w-4 h-4" />,
    call: <Phone className="w-4 h-4" />,
    task: <ListTodo className="w-4 h-4" />,
    meeting: <CalendarDays className="w-4 h-4" />,
    more: <MoreHorizontal className="w-4 h-4" />,
  };

  const composerKind: ComposerRecordKind =
    recordKind === 'ticket' ? (contact?.id ? 'contact' : company?.id ? 'company' : deal?.id ? 'deal' : 'contact') : recordKind;
  const composerRecord: EmailRecordRef = emailRecord || {
    dealId: deal?.id || initialAssoc.dealId || (recordKind === 'deal' ? recordId : null),
    contactId: contact?.id || initialAssoc.contactId || (recordKind === 'contact' ? recordId : null),
    companyId: company?.id || initialAssoc.companyId || (recordKind === 'company' ? recordId : null),
  };

  const moveDraft = (index: number, dir: -1 | 1) => {
    const next = [...reorderDraft];
    const target = index + dir;
    if (target < 0 || target >= next.length) return;
    const tmp = next[index];
    next[index] = next[target];
    next[target] = tmp;
    setReorderDraft(next);
  };

  const saveOrder = async () => {
    const next = normalizeActivityButtonOrder(reorderDraft);
    setReorderSaving(true);
    try {
      const res = await fetch('/api/me/activity-button-order', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ activityButtonOrder: next }),
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        onShowToast?.(json?.error || 'Não foi possível salvar a ordem dos botões.');
        return;
      }
      setOrder(next);
      setReorderOpen(false);
      onShowToast?.('Ordem dos botões de atividade salva.');
    } catch {
      onShowToast?.('Não foi possível salvar a ordem dos botões.');
    } finally {
      setReorderSaving(false);
    }
  };

  const orderedButtons = useMemo(() => normalizeActivityButtonOrder(order), [order]);

  return (
    <>
      <div className={`relative flex items-start justify-between gap-1 pt-1 ${className || ''}`} data-testid="record-activity-dock">
        {moreMenuOpen ? (
          <MoreActivitiesMenu
            onPick={(id) => openActivity('LOG', id)}
            onClose={() => setMoreMenuOpen(false)}
            extra={[
              ...(moreExtra || []),
              {
                id: 'reorder-activity-buttons',
                label: 'Reordenar botões de atividade',
                onClick: () => {
                  setMoreMenuOpen(false);
                  setReorderDraft(orderedButtons);
                  setReorderOpen(true);
                },
              },
            ]}
          />
        ) : null}
        {orderedButtons.map((id) => {
          const disabled = id === 'email' && !canSendEmail;
          const title =
            id === 'email'
              ? canSendEmail
                ? 'Escrever e-mail'
                : 'Seu perfil não tem permissão para enviar e-mail do CRM.'
              : ACTIVITY_BUTTON_LABELS[id];
          return (
            <button
              key={id}
              type="button"
              data-testid={`activity-btn-${id}`}
              onClick={clickById[id]}
              disabled={disabled}
              title={title}
              className="flex flex-col items-center gap-1 flex-1 min-w-0 cursor-pointer group disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <span className="w-9 h-9 rounded-full border border-slate-200 bg-white text-slate-600 flex items-center justify-center group-hover:border-accent group-hover:text-accent">
                {icons[id]}
              </span>
              <span className="text-[10px] font-semibold text-slate-600 text-center leading-tight truncate w-full">
                {ACTIVITY_BUTTON_LABELS[id]}
              </span>
            </button>
          );
        })}
      </div>

      {mounted
        ? createPortal(
            <>
      {reorderOpen ? (
        <div
          className="fixed inset-0 z-[80] bg-slate-900/40 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="reorder-activity-buttons-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setReorderOpen(false);
          }}
        >
          <div className="bg-white rounded-xl shadow-2xl border border-slate-200 w-full max-w-sm p-4 space-y-3" onClick={(e) => e.stopPropagation()}>
            <h3 id="reorder-activity-buttons-title" className="text-sm font-semibold text-slate-900">
              Reordenar botões de atividade
            </h3>
            <p className="text-[11px] text-slate-600">A ordem é salva na sua conta STI HUB e vale para as fichas de Negócio, Contato, Empresa e Chamado.</p>
            <ol className="space-y-1" data-testid="activity-button-reorder-list">
              {reorderDraft.map((id, index) => (
                <li key={id} className="flex items-center justify-between gap-2 rounded-md border border-slate-200 px-2 py-1.5 text-xs font-semibold text-slate-800">
                  <span>{ACTIVITY_BUTTON_LABELS[id]}</span>
                  <span className="flex items-center gap-1">
                    <button
                      type="button"
                      aria-label={`Subir ${ACTIVITY_BUTTON_LABELS[id]}`}
                      disabled={index === 0}
                      onClick={() => moveDraft(index, -1)}
                      className="p-1 rounded hover:bg-slate-100 disabled:opacity-30 cursor-pointer"
                    >
                      <ChevronUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Descer ${ACTIVITY_BUTTON_LABELS[id]}`}
                      disabled={index === reorderDraft.length - 1}
                      onClick={() => moveDraft(index, 1)}
                      className="p-1 rounded hover:bg-slate-100 disabled:opacity-30 cursor-pointer"
                    >
                      <ChevronDown className="w-3.5 h-3.5" />
                    </button>
                  </span>
                </li>
              ))}
            </ol>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setReorderOpen(false)}
                className="px-3 py-1.5 rounded-md border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                data-testid="activity-button-reorder-save"
                disabled={reorderSaving}
                onClick={() => void saveOrder()}
                className="px-3 py-1.5 rounded-md bg-[#ff5c35] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                {reorderSaving ? 'Salvando…' : 'Salvar'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {emailOpen && (
        <CrmEmailComposerModal
          record={composerRecord}
          recordKind={composerKind}
          defaultTo={defaultTo}
          suggestions={suggestions}
          recordLabel={recordLabel}
          contact={contact}
          company={company}
          deal={deal}
          associatedContacts={associatedContacts}
          canSendEmail={canSendEmail}
          onClose={() => setEmailOpen(false)}
          onSent={(result) => {
            if (!result?.fallback) setEmailOpen(false);
          }}
        />
      )}

      {activityAssocPick && (
        <AssociationSidePanel
          kind={activityAssocPick.kind}
          associatedIds={[]}
          canCreate={false}
          currentUserName={currentUserName}
          onSave={async (ids) => {
            if (ids[0]) activityAssocPick.apply(ids[0]);
          }}
          onClose={() => setActivityAssocPick(null)}
          onToast={onShowToast}
        />
      )}

      {activityWin
        ? (() => {
            const common = {
              recordChip: recordLabel,
              candidates,
              initialAssoc,
              minimized: activityMin,
              onMinimize: setActivityMin,
              onClose: () => setActivityWin(null),
              onOpenAssocPanel: (kind: 'contacts' | 'companies', apply: (id: string) => void) =>
                setActivityAssocPick({ kind, apply }),
              currentUserName,
            };
            if (activityWin.kind === 'NOTE') {
              return <NoteWindow key={activityWin.seq} {...common} onCreateNote={onCreateTimeline} onCreateTask={onCreateTask} />;
            }
            if (activityWin.kind === 'TASK') {
              return <TaskWindow key={activityWin.seq} {...common} onCreateTask={onCreateTask} assignees={ownerOptions} />;
            }
            if (activityWin.kind === 'MEETING') {
              return (
                <MeetingSchedulerModal
                  key={activityWin.seq}
                  {...common}
                  agenda={agenda}
                  hosts={ownerOptions}
                  defaultTitle={recordLabel}
                  defaultAttendees={(suggestions.length ? suggestions : defaultTo ? [defaultTo] : []).slice(0, 1)}
                  onSchedule={onCreateTimeline}
                />
              );
            }
            return (
              <LogActivityWindow
                key={activityWin.seq}
                {...common}
                optionId={activityWin.option || 'CALL'}
                onCreateLog={onCreateTimeline}
              />
            );
          })()
        : null}
            </>,
            document.body
          )
        : null}
    </>
  );
}

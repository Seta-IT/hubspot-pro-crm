'use client';
// ============================================================================
// STI-hub — linha do tempo de atividades das páginas de registro (contato e empresa).
// Uma implementação só (contato, empresa e negócio): sub-abas (Todas, Observações, E-mails,
// Chamadas, Tarefas, Reuniões), busca, filtros de tipo e data, "Recolher tudo", "Vencido",
// grupos por mês e o círculo para concluir a tarefa direto na linha do tempo (como no HubSpot).
// Regras puras em lib/contact-record.ts (toActivityItems / buildActivityTimeline).
// ============================================================================
import React, { useMemo, useState } from 'react';
import { Check, Search } from 'lucide-react';
import { ACTIVITY_TABS, activityTypeLabel, buildActivityTimeline, type ActivityDateRange, type ActivityItem, type ActivityTab } from '../../lib/contact-record';
import { formatDateTimeBR } from '../ui-helpers';
import EmailActivityCard, { type EmailActivityActions } from './EmailActivityCard';

export type { EmailActivityActions } from './EmailActivityCard';

/** Marca (true) ou desmarca (false) a tarefa como concluída. Erros já devem ter virado aviso. */
export type ToggleTaskHandler = (taskId: string, done: boolean) => Promise<void>;

/**
 * Concluir = POST /api/tasks/:id/complete (grava completedAt e o evento "Tarefa concluída");
 * reabrir = PATCH /api/tasks/:id { status: NOT_STARTED }. Mesmas rotas da fila de Tarefas.
 */
export async function requestTaskToggle(
  fetcher: typeof fetch,
  taskId: string,
  done: boolean
): Promise<{ ok: true } | { ok: false; error: string }> {
  const id = encodeURIComponent(taskId);
  const res = await fetcher(done ? `/api/tasks/${id}/complete` : `/api/tasks/${id}`, {
    method: done ? 'POST' : 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(done ? {} : { status: 'NOT_STARTED' }),
  });
  if (res.ok) return { ok: true };
  const json = (await res.json().catch(() => ({}))) as { error?: string };
  return { ok: false, error: json.error || (done ? 'Não foi possível concluir a tarefa.' : 'Não foi possível reabrir a tarefa.') };
}

function TaskCheck({ it, onToggleTask, testIdPrefix }: { it: ActivityItem; onToggleTask: ToggleTaskHandler; testIdPrefix: string }) {
  const [pending, setPending] = useState<boolean | null>(null);
  const done = pending ?? Boolean(it.done);
  const label = done ? 'Marcar como não concluída' : 'Marcar como concluída';
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={done}
      aria-label={label}
      title={label}
      disabled={pending !== null}
      onClick={async () => {
        const next = !done;
        setPending(next);
        try {
          await onToggleTask(it.taskId!, next);
        } catch {
          /* o aviso fica com quem chamou; o círculo volta ao estado salvo */
        } finally {
          setPending(null);
        }
      }}
      className={`group mt-0.5 w-4 h-4 shrink-0 rounded-full border flex items-center justify-center cursor-pointer transition-colors disabled:cursor-wait ${
        done
          ? 'bg-emerald-600 border-emerald-600 text-white'
          : it.overdue
            ? 'border-rose-400 text-rose-400 hover:bg-rose-50'
            : 'border-slate-400 text-slate-400 hover:bg-slate-50'
      }`}
      data-testid={`${testIdPrefix}-task-check`}
      data-done={done ? '1' : '0'}
    >
      <Check className={`w-2.5 h-2.5 ${done ? '' : 'opacity-0 group-hover:opacity-100'}`} strokeWidth={3} />
    </button>
  );
}

export function RecordActivityItemCard({
  it,
  collapsed = false,
  testIdPrefix,
  onToggleTask,
  emailActions,
}: {
  it: ActivityItem;
  collapsed?: boolean;
  testIdPrefix: string;
  onToggleTask?: ToggleTaskHandler;
  emailActions?: EmailActivityActions;
}) {
  if (it.email) return <EmailActivityCard it={it} collapsed={collapsed} testIdPrefix={testIdPrefix} actions={emailActions} />;
  const check = it.taskId && onToggleTask ? <TaskCheck it={it} onToggleTask={onToggleTask} testIdPrefix={testIdPrefix} /> : null;
  return (
    <div className={`rounded-lg border bg-white p-3 ${it.overdue ? 'border-rose-200' : 'border-slate-200'}`} data-testid={`${testIdPrefix}-activity-item`} data-kind={it.kind}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
            {activityTypeLabel(it.kind === 'OTHER' ? it.sourceType : it.kind)}
            {it.meta ? ` · ${it.meta}` : ''}
          </div>
          <div className="flex items-start gap-2">
            {check}
            <div className={`text-xs font-semibold ${it.done ? 'text-slate-500 line-through' : 'text-slate-900'}`}>{it.title}</div>
          </div>
          {!collapsed && it.body ? <p className="text-xs text-slate-600 mt-1 whitespace-pre-line">{it.body}</p> : null}
          {!collapsed && it.actor ? <div className="text-[10px] font-semibold text-slate-400 mt-1">{it.actor}</div> : null}
        </div>
        <div className={`text-[11px] font-semibold shrink-0 ${it.overdue ? 'text-rose-600' : 'text-slate-500'}`}>{formatDateTimeBR(it.at)}</div>
      </div>
    </div>
  );
}

/** Últimas N atividades (Visão geral). */
export function RecordRecentActivities({
  items,
  now,
  limit = 3,
  testIdPrefix,
  onToggleTask,
  emailActions,
}: {
  items: ActivityItem[];
  now?: Date;
  limit?: number;
  testIdPrefix: string;
  onToggleTask?: ToggleTaskHandler;
  emailActions?: EmailActivityActions;
}) {
  const recent = useMemo(() => buildActivityTimeline(items, { now }).groups.flatMap((g) => g.items).slice(0, limit), [items, now, limit]);
  if (!items.length) return <p className="text-xs font-semibold text-slate-500">Nenhuma atividade registrada.</p>;
  return <>{recent.map((it) => <RecordActivityItemCard key={it.id} it={it} testIdPrefix={testIdPrefix} onToggleTask={onToggleTask} emailActions={emailActions} />)}</>;
}

export default function RecordActivityFeed({
  items,
  now,
  testIdPrefix,
  onToggleTask,
  toolbar,
  emailActions,
}: {
  items: ActivityItem[];
  now?: Date;
  testIdPrefix: string;
  onToggleTask?: ToggleTaskHandler;
  /** Responder / Encaminhar / Excluir nos cartões de e-mail. */
  emailActions?: EmailActivityActions;
  /** Ações extras abaixo dos filtros (ex.: Registrar e-mail no negócio). */
  toolbar?: React.ReactNode;
}) {
  const [activityTab, setActivityTab] = useState<ActivityTab>('ALL');
  const [activityType, setActivityType] = useState<ActivityTab>('ALL');
  const [activityRange, setActivityRange] = useState<ActivityDateRange>('ANY');
  const [activitySearch, setActivitySearch] = useState('');
  const [collapsed, setCollapsed] = useState(false);
  const timeline = useMemo(
    () => buildActivityTimeline(items, { tab: activityTab, type: activityType, search: activitySearch, range: activityRange, now }),
    [items, activityTab, activityType, activitySearch, activityRange, now]
  );
  const renderItem = (it: ActivityItem) => <RecordActivityItemCard key={it.id} it={it} collapsed={collapsed} testIdPrefix={testIdPrefix} onToggleTask={onToggleTask} emailActions={emailActions} />;

  return (
    <div className="p-3 space-y-3" data-testid={`${testIdPrefix}-record-activities`}>
      <div className="flex flex-wrap items-center gap-0 border-b border-slate-100">
        {ACTIVITY_TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setActivityTab(t.id)}
            className={`px-2.5 py-2 text-[11px] font-semibold border-b-2 cursor-pointer ${
              activityTab === t.id ? 'border-accent text-accent' : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
            data-testid={`${testIdPrefix}-activity-tab-${t.id}`}
          >
            {t.id === 'ALL' ? 'Todas' : t.label}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[180px]">
          <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            value={activitySearch}
            onChange={(e) => setActivitySearch(e.target.value)}
            placeholder="Pesquisar atividades"
            className="w-full pl-8 pr-3 py-1.5 rounded-md border border-slate-200 text-xs"
            data-testid={`${testIdPrefix}-activity-search`}
          />
        </div>
        <select
          value={activityType}
          onChange={(e) => setActivityType(e.target.value as ActivityTab)}
          className="px-2 py-1.5 rounded-md border border-slate-200 text-[11px] text-slate-600"
          aria-label="Tipo de atividade"
        >
          <option value="ALL">Atividade</option>
          <option value="NOTE">Observação</option>
          <option value="EMAIL">E-mail</option>
          <option value="CALL">Chamada</option>
          <option value="TASK">Tarefa</option>
          <option value="MEETING">Reunião</option>
        </select>
        <select
          value={activityRange}
          onChange={(e) => setActivityRange(e.target.value as ActivityDateRange)}
          className="px-2 py-1.5 rounded-md border border-slate-200 text-[11px] text-slate-600"
          aria-label="Data da atividade"
        >
          <option value="ANY">Data da atividade</option>
          <option value="7">Últimos 7 dias</option>
          <option value="30">Últimos 30 dias</option>
          <option value="90">Últimos 90 dias</option>
        </select>
        <button
          type="button"
          onClick={() => setCollapsed((v) => !v)}
          className="text-[11px] font-semibold text-slate-500 hover:text-slate-800 cursor-pointer"
          data-testid={`${testIdPrefix}-activity-collapse`}
        >
          {collapsed ? 'Expandir tudo' : 'Recolher tudo'}
        </button>
      </div>
      {toolbar}
      {timeline.total === 0 ? (
        <p className="text-xs font-semibold text-slate-500">Nenhuma atividade neste filtro.</p>
      ) : (
        <div className="space-y-4">
          {timeline.overdue.length ? (
            <div className="space-y-2" data-testid={`${testIdPrefix}-activity-overdue`}>
              <div className="text-[11px] font-semibold text-rose-600 uppercase tracking-wide">Vencido</div>
              {timeline.overdue.map(renderItem)}
            </div>
          ) : null}
          {timeline.groups.map((g) => (
            <div key={g.key} className="space-y-2" data-testid={`${testIdPrefix}-activity-month`}>
              <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">{g.label}</div>
              {g.items.map(renderItem)}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

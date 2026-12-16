'use client';
// ============================================================================
// STI-hub — linha do tempo de atividades das páginas de registro (contato e empresa).
// Uma implementação só: sub-abas (Todas, Observações, E-mails, Chamadas, Tarefas,
// Reuniões), busca, filtros de tipo e data, "Recolher tudo", "Vencido" e grupos por mês.
// Regras puras em lib/contact-record.ts (toActivityItems / buildActivityTimeline).
// ============================================================================
import React, { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { ACTIVITY_TABS, buildActivityTimeline, type ActivityDateRange, type ActivityItem, type ActivityTab } from '../../lib/contact-record';
import { formatDateTimeBR } from '../ui-helpers';

export function RecordActivityItemCard({ it, collapsed = false, testIdPrefix }: { it: ActivityItem; collapsed?: boolean; testIdPrefix: string }) {
  return (
    <div className={`rounded-lg border bg-white p-3 ${it.overdue ? 'border-rose-200' : 'border-slate-200'}`} data-testid={`${testIdPrefix}-activity-item`} data-kind={it.kind}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
            {ACTIVITY_TABS.find((t) => t.id === it.kind)?.label.replace('Todas as atividades', '') || it.sourceType}
            {it.meta ? ` · ${it.meta}` : ''}
          </div>
          <div className="text-xs font-semibold text-slate-900">{it.title}</div>
          {!collapsed && it.body ? <p className="text-xs text-slate-600 mt-1 whitespace-pre-line">{it.body}</p> : null}
          {!collapsed && it.actor ? <div className="text-[10px] font-semibold text-slate-400 mt-1">{it.actor}</div> : null}
        </div>
        <div className={`text-[11px] font-semibold shrink-0 ${it.overdue ? 'text-rose-600' : 'text-slate-500'}`}>{formatDateTimeBR(it.at)}</div>
      </div>
    </div>
  );
}

/** Últimas N atividades (Visão geral). */
export function RecordRecentActivities({ items, now, limit = 3, testIdPrefix }: { items: ActivityItem[]; now?: Date; limit?: number; testIdPrefix: string }) {
  const recent = useMemo(() => buildActivityTimeline(items, { now }).groups.flatMap((g) => g.items).slice(0, limit), [items, now, limit]);
  if (!items.length) return <p className="text-xs font-semibold text-slate-500">Nenhuma atividade registrada.</p>;
  return <>{recent.map((it) => <RecordActivityItemCard key={it.id} it={it} testIdPrefix={testIdPrefix} />)}</>;
}

export default function RecordActivityFeed({ items, now, testIdPrefix }: { items: ActivityItem[]; now?: Date; testIdPrefix: string }) {
  const [activityTab, setActivityTab] = useState<ActivityTab>('ALL');
  const [activityType, setActivityType] = useState<ActivityTab>('ALL');
  const [activityRange, setActivityRange] = useState<ActivityDateRange>('ANY');
  const [activitySearch, setActivitySearch] = useState('');
  const [collapsed, setCollapsed] = useState(false);
  const timeline = useMemo(
    () => buildActivityTimeline(items, { tab: activityTab, type: activityType, search: activitySearch, range: activityRange, now }),
    [items, activityTab, activityType, activitySearch, activityRange, now]
  );
  const renderItem = (it: ActivityItem) => <RecordActivityItemCard key={it.id} it={it} collapsed={collapsed} testIdPrefix={testIdPrefix} />;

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

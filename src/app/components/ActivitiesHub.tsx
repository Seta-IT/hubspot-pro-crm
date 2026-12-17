'use client';
// ============================================================================
// Chamadas, Reuniões e Calendário (paridade HubSpot, item 5 — 16/12/2026).
// Chamadas/Reuniões: índice das atividades registradas nas fichas (e, para reuniões,
// as da agenda do Outlook quando a sincronização da agenda está ligada).
// Calendário: mês com reuniões e tarefas com vencimento.
// O registro continua na ficha do contato/empresa/negócio (Registrar chamada / Reunião).
// ============================================================================
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, Phone, RefreshCw, Users2 } from 'lucide-react';

export type ActivitiesView = 'CALLS' | 'MEETINGS' | 'CALENDAR';

type ActivityRow = {
  id: string;
  type: 'CALL' | 'MEETING';
  title: string;
  body: string;
  when: string;
  endAt: string | null;
  outcome: string;
  durationMin: number | null;
  location: string;
  source: string;
  actor: string;
  hostName: string;
  contactId: string | null;
  contactName: string;
  companyName: string;
  dealName: string;
};

type TaskRow = { id: string; title: string; dueDate: string; dueTime?: string; status: string; assignedTo?: string; contactId?: string | null };

const PAGE = 50;
const brToday = () => new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
const shiftDays = (ymd: string, days: number) => new Date(Date.parse(`${ymd}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const fmtWhen = (w: string) => {
  const [d, t] = [w.slice(0, 10), w.slice(11, 16)];
  const [y, m, day] = d.split('-');
  return `${day}/${m}/${y} ${t}`;
};
const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const WEEKDAYS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];

async function getJson<T>(url: string, init?: RequestInit): Promise<{ ok: true; body: T } | { ok: false; error: string }> {
  try {
    const r = await fetch(url, { cache: 'no-store', ...init });
    const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    if (!r.ok) return { ok: false, error: String(j?.error || `Erro ${r.status}`) };
    return { ok: true, body: j as T };
  } catch {
    return { ok: false, error: 'Falha de conexão. Tente de novo.' };
  }
}

export default function ActivitiesHub({
  view,
  onChangeView,
  onOpenContact,
  onShowToast,
}: {
  view: ActivitiesView;
  onChangeView: (v: ActivitiesView) => void;
  onOpenContact?: (contactId: string) => void;
  onShowToast?: (msg: string) => void;
}) {
  const [syncing, setSyncing] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);

  const syncCalendar = async () => {
    setSyncing(true);
    const r = await getJson<{ data?: { meetings?: number; calendarNeedsReconnect?: number; accounts?: number } }>('/api/mailbox/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    setSyncing(false);
    if (!r.ok) return onShowToast?.(r.error);
    const d = r.body.data || {};
    if (!d.accounts) onShowToast?.('Nenhuma caixa do Outlook conectada. Conecte em Configurações > E-mail.');
    else if (typeof d.meetings !== 'number' && !d.calendarNeedsReconnect)
      onShowToast?.('E-mails sincronizados. A leitura da agenda ainda não está ligada no servidor.');
    else if (d.calendarNeedsReconnect) onShowToast?.('Para trazer as reuniões da agenda, desconecte e conecte a caixa do Outlook de novo.');
    else onShowToast?.(`${d.meetings} reunião(ões) nova(s) da agenda registrada(s).`);
    setReloadTick((t) => t + 1);
  };

  const tabs: Array<{ id: ActivitiesView; label: string; icon: React.ReactNode }> = [
    { id: 'CALLS', label: 'Chamadas', icon: <Phone className="w-4 h-4" /> },
    { id: 'MEETINGS', label: 'Reuniões', icon: <Users2 className="w-4 h-4" /> },
    { id: 'CALENDAR', label: 'Calendário', icon: <CalendarDays className="w-4 h-4" /> },
  ];

  return (
    <div className="space-y-3 text-xs" data-testid="activities-hub">
      <div className="bg-white rounded-xl border border-slate-200 px-5 py-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => onChangeView(t.id)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md font-semibold cursor-pointer ${view === t.id ? 'bg-[#e5f5f8] text-[#0091ae]' : 'text-slate-600 hover:bg-slate-100'}`}
              data-testid={`activities-tab-${t.id.toLowerCase()}`}
            >
              {t.icon}
              {t.label}
            </button>
          ))}
        </div>
        {view !== 'CALLS' ? (
          <button
            type="button"
            disabled={syncing}
            onClick={() => void syncCalendar()}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded border border-slate-300 font-semibold text-slate-700 cursor-pointer disabled:opacity-50"
            data-testid="activities-sync-calendar"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} /> Sincronizar agenda do Outlook
          </button>
        ) : null}
      </div>
      {view === 'CALENDAR' ? (
        <CalendarMonth key={reloadTick} onOpenContact={onOpenContact} />
      ) : (
        <ActivityIndex key={`${view}-${reloadTick}`} type={view === 'CALLS' ? 'CALL' : 'MEETING'} onOpenContact={onOpenContact} />
      )}
    </div>
  );
}

function ActivityIndex({ type, onOpenContact }: { type: 'CALL' | 'MEETING'; onOpenContact?: (id: string) => void }) {
  const [period, setPeriod] = useState<'7' | '30' | '90' | 'NEXT30' | 'ALL'>(type === 'MEETING' ? '30' : '30');
  const [mine, setMine] = useState(false);
  const [outcome, setOutcome] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [rows, setRows] = useState<ActivityRow[]>([]);
  const [total, setTotal] = useState(0);
  const [outcomes, setOutcomes] = useState<Array<{ outcome: string; count: number }>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const p = new URLSearchParams({ type, limit: String(PAGE), offset: String(page * PAGE) });
    const today = brToday();
    if (period === 'NEXT30') {
      p.set('from', today);
      p.set('to', shiftDays(today, 30));
    } else if (period !== 'ALL') {
      p.set('from', shiftDays(today, -Number(period)));
      p.set('to', type === 'MEETING' ? shiftDays(today, 30) : today);
    }
    if (mine) p.set('mine', '1');
    if (outcome) p.set('outcome', outcome);
    if (search.trim()) p.set('search', search.trim());
    const r = await getJson<{ data: ActivityRow[]; total: number; outcomes: Array<{ outcome: string; count: number }> }>(`/api/activities?${p.toString()}`);
    setLoading(false);
    if (!r.ok) return setError(r.error);
    setError(null);
    setRows(r.body.data || []);
    setTotal(r.body.total || 0);
    if (!outcome) setOutcomes(r.body.outcomes || []);
  }, [type, page, period, mine, outcome, search]);
  useEffect(() => {
    const t = setTimeout(() => void load(), search ? 300 : 0);
    return () => clearTimeout(t);
  }, [load, search]);

  const noun = type === 'CALL' ? { one: 'chamada', many: 'chamadas' } : { one: 'reunião', many: 'reuniões' };
  const reset = () => setPage(0);

  return (
    <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-3" data-testid={`activities-index-${type.toLowerCase()}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-slate-900">{type === 'CALL' ? 'Chamadas' : 'Reuniões'}</h2>
          <p className="text-[11px] text-slate-500">
            {new Intl.NumberFormat('pt-BR').format(total)} {total === 1 ? noun.one : noun.many}. Para registrar, abra a ficha do contato, da empresa ou do negócio.
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <select value={period} onChange={(e) => { reset(); setPeriod(e.target.value as typeof period); }} className="px-2 py-1.5 rounded border border-slate-300" aria-label="Período">
          <option value="7">Últimos 7 dias</option>
          <option value="30">Últimos 30 dias</option>
          <option value="90">Últimos 90 dias</option>
          {type === 'MEETING' ? <option value="NEXT30">Próximos 30 dias</option> : null}
          <option value="ALL">Todo o período</option>
        </select>
        <label className="inline-flex items-center gap-1 cursor-pointer">
          <input type="checkbox" checked={mine} onChange={(e) => { reset(); setMine(e.target.checked); }} /> Só as minhas
        </label>
        <input value={search} onChange={(e) => { reset(); setSearch(e.target.value); }} placeholder="Pesquisar título ou anotação..." className="px-2.5 py-1.5 rounded border border-slate-300 w-64" />
        {outcome ? (
          <button type="button" onClick={() => { reset(); setOutcome(''); }} className="px-2 py-1 rounded-full bg-[#e5f5f8] text-[#0091ae] font-semibold cursor-pointer">
            Resultado: {outcome} ×
          </button>
        ) : null}
      </div>
      {outcomes.length > 0 && !outcome ? (
        <div className="flex flex-wrap gap-2">
          {outcomes.map((o) => (
            <button
              key={o.outcome}
              type="button"
              onClick={() => { if (o.outcome !== 'Sem resultado') { reset(); setOutcome(o.outcome); } }}
              className="px-2.5 py-1 rounded border border-slate-200 bg-slate-50 text-slate-700 cursor-pointer"
            >
              {o.outcome}: <strong>{o.count}</strong>
            </button>
          ))}
        </div>
      ) : null}
      {error ? <div className="p-2 rounded bg-rose-50 text-rose-800">{error}</div> : null}
      <div className="overflow-x-auto">
        <table className="w-full text-left">
          <thead>
            <tr className="text-[11px] uppercase text-slate-500 border-b border-slate-200">
              <th className="py-2 pr-3">Data</th>
              <th className="py-2 pr-3">Título</th>
              <th className="py-2 pr-3">Contato</th>
              <th className="py-2 pr-3">Empresa</th>
              <th className="py-2 pr-3">Negócio</th>
              <th className="py-2 pr-3">Resultado</th>
              <th className="py-2 pr-3 text-right">Duração</th>
              <th className="py-2 pr-3">Responsável</th>
            </tr>
          </thead>
          <tbody>
            {loading && !rows.length ? (
              <tr><td colSpan={8} className="py-4 text-slate-500">Carregando...</td></tr>
            ) : rows.length === 0 ? (
              <tr><td colSpan={8} className="py-4 text-slate-500">Nenhuma {noun.one} neste período.</td></tr>
            ) : (
              rows.map((r) => (
                <tr key={r.id} className="border-b border-slate-100 align-top" data-testid="activities-row">
                  <td className="py-2 pr-3 whitespace-nowrap text-slate-700">{fmtWhen(r.when)}</td>
                  <td className="py-2 pr-3 max-w-xs">
                    <div className="font-medium text-slate-900">{r.title}</div>
                    {r.body ? <div className="text-[10px] text-slate-500 line-clamp-2">{r.body}</div> : null}
                    {r.source === 'OUTLOOK_CALENDAR' ? <span className="text-[10px] text-[#0091ae]">Agenda do Outlook</span> : r.source === 'HUBSPOT_IMPORT' ? <span className="text-[10px] text-[#ff7a59]">Importado do HubSpot</span> : null}
                    {r.location ? <div className="text-[10px] text-slate-500">{r.location}</div> : null}
                  </td>
                  <td className="py-2 pr-3">
                    {r.contactId && onOpenContact ? (
                      <button type="button" onClick={() => onOpenContact(r.contactId!)} className="text-[#0091ae] hover:underline cursor-pointer text-left">{r.contactName || 'Contato'}</button>
                    ) : (
                      r.contactName
                    )}
                  </td>
                  <td className="py-2 pr-3 text-slate-600">{r.companyName}</td>
                  <td className="py-2 pr-3 text-slate-600">{r.dealName}</td>
                  <td className="py-2 pr-3 text-slate-700">{r.outcome}</td>
                  <td className="py-2 pr-3 text-right text-slate-700">{r.durationMin ? `${r.durationMin} min` : ''}</td>
                  <td className="py-2 pr-3 text-slate-600">{r.hostName || r.actor}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {total > PAGE ? (
        <div className="flex items-center justify-end gap-2">
          <span className="text-slate-500">{page * PAGE + 1}–{Math.min((page + 1) * PAGE, total)} de {total}</span>
          <button type="button" disabled={page === 0} onClick={() => setPage((p) => p - 1)} className="px-2 py-1 rounded border border-slate-300 cursor-pointer disabled:opacity-40">Anterior</button>
          <button type="button" disabled={(page + 1) * PAGE >= total} onClick={() => setPage((p) => p + 1)} className="px-2 py-1 rounded border border-slate-300 cursor-pointer disabled:opacity-40">Próxima</button>
        </div>
      ) : null}
    </div>
  );
}

type CalItem = { id: string; date: string; time: string; title: string; kind: 'MEETING' | 'TASK'; contactId?: string | null; done?: boolean };

function CalendarMonth({ onOpenContact }: { onOpenContact?: (id: string) => void }) {
  const [month, setMonth] = useState(() => brToday().slice(0, 7));
  const [items, setItems] = useState<CalItem[]>([]);
  const [mine, setMine] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);

  const [y, m] = month.split('-').map(Number);
  const first = `${month}-01`;
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const last = `${month}-${String(daysInMonth).padStart(2, '0')}`;

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      const p = new URLSearchParams({ type: 'MEETING', from: first, to: last, limit: '1000' });
      if (mine) p.set('mine', '1');
      const [mt, tk] = await Promise.all([
        getJson<{ data: ActivityRow[] }>(`/api/activities?${p.toString()}`),
        getJson<{ data: TaskRow[] }>('/api/tasks'),
      ]);
      if (cancelled) return;
      setLoading(false);
      if (!mt.ok) return setError(mt.error);
      setError(null);
      const out: CalItem[] = (mt.body.data || []).map((r) => ({ id: r.id, date: r.when.slice(0, 10), time: r.when.slice(11, 16), title: r.title, kind: 'MEETING', contactId: r.contactId }));
      if (tk.ok) {
        for (const t of tk.body.data || []) {
          if (!t.dueDate || t.dueDate < first || t.dueDate > last) continue;
          out.push({ id: t.id, date: t.dueDate, time: t.dueTime || '', title: t.title, kind: 'TASK', contactId: t.contactId || null, done: t.status === 'COMPLETED' });
        }
      }
      out.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
      setItems(out);
    })();
    return () => {
      cancelled = true;
    };
  }, [first, last, mine]);

  const byDay = useMemo(() => {
    const map = new Map<string, CalItem[]>();
    for (const it of items) map.set(it.date, [...(map.get(it.date) || []), it]);
    return map;
  }, [items]);

  const startDow = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  const cells: Array<string | null> = [...Array(startDow).fill(null), ...Array.from({ length: daysInMonth }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`)];
  while (cells.length % 7) cells.push(null);
  const today = brToday();
  const moveMonth = (delta: number) => {
    const d = new Date(Date.UTC(y, m - 1 + delta, 1));
    setMonth(d.toISOString().slice(0, 7));
    setSelected(null);
  };
  const dayItems = selected ? byDay.get(selected) || [] : [];

  return (
    <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-3" data-testid="activities-calendar">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => moveMonth(-1)} aria-label="Mês anterior" className="p-1 rounded border border-slate-300 cursor-pointer"><ChevronLeft className="w-4 h-4" /></button>
          <h2 className="text-base font-semibold text-slate-900 w-44 text-center">{MONTHS[m - 1].charAt(0).toUpperCase() + MONTHS[m - 1].slice(1)} de {y}</h2>
          <button type="button" onClick={() => moveMonth(1)} aria-label="Próximo mês" className="p-1 rounded border border-slate-300 cursor-pointer"><ChevronRight className="w-4 h-4" /></button>
          <button type="button" onClick={() => { setMonth(today.slice(0, 7)); setSelected(today); }} className="px-2 py-1 rounded border border-slate-300 cursor-pointer">Hoje</button>
        </div>
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-[#0091ae]" /> Reunião</span>
          <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-[#ff7a59]" /> Tarefa</span>
          <label className="inline-flex items-center gap-1 cursor-pointer">
            <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} /> Só as minhas reuniões
          </label>
        </div>
      </div>
      {error ? <div className="p-2 rounded bg-rose-50 text-rose-800">{error}</div> : null}
      <div className="grid grid-cols-7 border-l border-t border-slate-200">
        {WEEKDAYS.map((d) => (
          <div key={d} className="px-2 py-1 border-r border-b border-slate-200 bg-slate-50 text-[11px] uppercase text-slate-500 font-semibold">{d}</div>
        ))}
        {cells.map((day, i) => {
          const list = day ? byDay.get(day) || [] : [];
          return (
            <button
              type="button"
              key={day || `empty-${i}`}
              disabled={!day}
              onClick={() => day && setSelected(day)}
              className={`min-h-[92px] p-1.5 border-r border-b border-slate-200 text-left align-top ${day ? 'cursor-pointer hover:bg-slate-50' : 'bg-slate-50/50'} ${day && selected === day ? 'ring-2 ring-inset ring-[#0091ae]' : ''}`}
              data-testid={day ? 'calendar-day' : undefined}
            >
              {day ? (
                <>
                  <div className={`text-[11px] font-semibold mb-1 ${day === today ? 'inline-flex items-center justify-center w-5 h-5 rounded-full bg-[#0091ae] text-white' : 'text-slate-700'}`}>{Number(day.slice(8))}</div>
                  <div className="space-y-0.5">
                    {list.slice(0, 3).map((it) => (
                      <div key={it.id} className={`truncate rounded px-1 py-0.5 text-[10px] ${it.kind === 'MEETING' ? 'bg-[#e5f5f8] text-[#006a80]' : 'bg-[#fff1ec] text-[#b2482a]'} ${it.done ? 'line-through opacity-60' : ''}`}>
                        {it.time ? `${it.time} ` : ''}{it.title}
                      </div>
                    ))}
                    {list.length > 3 ? <div className="text-[10px] text-slate-500">+{list.length - 3} mais</div> : null}
                  </div>
                </>
              ) : null}
            </button>
          );
        })}
      </div>
      {loading ? <div className="text-slate-500">Carregando o mês...</div> : null}
      {selected ? (
        <div className="border border-slate-200 rounded-lg p-3 space-y-1.5" data-testid="calendar-day-detail">
          <div className="font-semibold text-slate-900">{fmtWhen(`${selected}T00:00`).slice(0, 10)}</div>
          {dayItems.length === 0 ? <div className="text-slate-500">Nada marcado neste dia.</div> : null}
          {dayItems.map((it) => (
            <div key={it.id} className="flex items-center gap-2">
              <span className={`w-2 h-2 rounded-full ${it.kind === 'MEETING' ? 'bg-[#0091ae]' : 'bg-[#ff7a59]'}`} />
              <span className="w-12 text-slate-500">{it.time || '—'}</span>
              <span className={`flex-1 ${it.done ? 'line-through text-slate-400' : 'text-slate-800'}`}>{it.title}</span>
              <span className="text-[10px] text-slate-500">{it.kind === 'MEETING' ? 'Reunião' : 'Tarefa'}</span>
              {it.contactId && onOpenContact ? (
                <button type="button" onClick={() => onOpenContact(it.contactId!)} className="text-[#0091ae] hover:underline cursor-pointer">Abrir contato</button>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

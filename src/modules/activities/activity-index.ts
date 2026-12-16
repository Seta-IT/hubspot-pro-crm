// ============================================================================
// Índice de chamadas e reuniões (paridade HubSpot: CRM > Chamadas / Reuniões / Calendário).
// Funções puras sobre os eventos da linha do tempo.
// ============================================================================
import type { TimelineEvent } from '../../db/types';

export type ActivityKind = 'CALL' | 'MEETING';

/** Quando a atividade aconteceu (ou vai acontecer), no horário de Brasília AAAA-MM-DDTHH:mm:ss. */
export function activityWhen(ev: Pick<TimelineEvent, 'metadata' | 'createdAt'>): string {
  const m = (ev.metadata || {}) as Record<string, unknown>;
  const pick = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v) ? v.slice(0, 19) : null);
  const local = pick(m.startAt) || pick(m.occurredAt);
  if (local && !/[zZ]$/.test(local)) return local.length === 16 ? `${local}:00` : local;
  const t = new Date(String(m.startAt || m.occurredAt || ev.createdAt)).getTime();
  const base = Number.isFinite(t) ? t : Date.parse(ev.createdAt);
  return new Date(base - 3 * 3600_000).toISOString().slice(0, 19);
}

export function activityOutcome(ev: Pick<TimelineEvent, 'metadata'>): string {
  const m = (ev.metadata || {}) as Record<string, unknown>;
  return typeof m.outcome === 'string' ? m.outcome : typeof m.meetingOutcome === 'string' ? m.meetingOutcome : '';
}

export function activityDurationMin(ev: Pick<TimelineEvent, 'metadata'>): number | null {
  const m = (ev.metadata || {}) as Record<string, unknown>;
  const d = Number(m.durationMin ?? m.durationMinutes);
  if (Number.isFinite(d) && d > 0) return Math.round(d);
  const ms = Number(m.durationMs);
  return Number.isFinite(ms) && ms > 0 ? Math.round(ms / 60000) : null;
}

export interface ActivityQuery {
  type: ActivityKind;
  /** AAAA-MM-DD (inclusive), horário de Brasília */
  from?: string;
  to?: string;
  search?: string;
  /** Só as do usuário (actor = e-mail ou nome). */
  mineOf?: { email: string; name: string } | null;
  outcome?: string;
}

export function filterActivities(events: TimelineEvent[], q: ActivityQuery): Array<TimelineEvent & { when: string }> {
  const search = (q.search || '').trim().toLowerCase();
  const mineEmail = q.mineOf?.email.toLowerCase() || '';
  const mineName = q.mineOf?.name.toLowerCase() || '';
  return events
    .filter((e) => e.type === q.type)
    .map((e) => ({ ...e, when: activityWhen(e) }))
    .filter((e) => (!q.from || e.when.slice(0, 10) >= q.from) && (!q.to || e.when.slice(0, 10) <= q.to))
    .filter((e) => {
      if (!q.mineOf) return true;
      const a = String(e.actor || '').toLowerCase();
      const host = String((e.metadata as Record<string, unknown>)?.hostName || '').toLowerCase();
      const owner = String((e.metadata as Record<string, unknown>)?.mailboxOwner || '').toLowerCase();
      return a === mineEmail || a === mineName || host === mineName || owner === mineEmail;
    })
    .filter((e) => !q.outcome || activityOutcome(e) === q.outcome)
    .filter((e) => !search || `${e.title} ${e.body || ''}`.toLowerCase().includes(search))
    .sort((a, b) => (a.when < b.when ? 1 : a.when > b.when ? -1 : 0));
}

export function outcomeSummary(events: TimelineEvent[]): Array<{ outcome: string; count: number }> {
  const map = new Map<string, number>();
  for (const e of events) {
    const o = activityOutcome(e) || 'Sem resultado';
    map.set(o, (map.get(o) || 0) + 1);
  }
  return Array.from(map.entries())
    .map(([outcome, count]) => ({ outcome, count }))
    .sort((a, b) => b.count - a.count);
}

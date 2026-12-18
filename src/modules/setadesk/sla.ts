// SLA do SetaDesk: janelas por prioridade (P1 1h/4h … P4 8h/48h) e recálculo
// em memória quando a data gravada é a sentinela de 100 anos da importação Jira.
// Não grava no banco; só devolve datas efetivas para API, KPIs e UI.

import type { ServiceTicket, TicketPriority, TicketSlaStatus } from '../../db/types';

export const TICKET_SLA_HOURS: Record<TicketPriority, { firstRespHours: number; resolveHours: number }> = {
  CRITICAL: { firstRespHours: 1, resolveHours: 4 },
  HIGH: { firstRespHours: 2, resolveHours: 8 },
  MEDIUM: { firstRespHours: 4, resolveHours: 24 },
  LOW: { firstRespHours: 8, resolveHours: 48 },
};

/** Acima de 7 dias a partir da abertura, a meta gravada não é uma janela de prioridade válida. */
export const SLA_PLAUSIBLE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export function slaSpecForPriority(priority?: string | null): { firstRespHours: number; resolveHours: number } {
  const key = String(priority || 'MEDIUM') as TicketPriority;
  return TICKET_SLA_HOURS[key] || TICKET_SLA_HOURS.MEDIUM;
}

export function ticketSlaPauseMs(
  ticket: Pick<ServiceTicket, 'totalPausedMinutes' | 'slaPausedAt' | 'status'>,
  nowMs: number
): number {
  let ms = Math.max(0, (ticket.totalPausedMinutes || 0) * 60 * 1000);
  if (ticket.status === 'WAITING_CUSTOMER' && ticket.slaPausedAt) {
    const pausedAt = new Date(ticket.slaPausedAt).getTime();
    if (Number.isFinite(pausedAt) && nowMs > pausedAt) ms += nowMs - pausedAt;
  }
  return ms;
}

export function isImplausibleSlaDue(createdAt: string, dueAt: string | null | undefined): boolean {
  const createdMs = new Date(createdAt).getTime();
  const dueMs = dueAt ? new Date(dueAt).getTime() : NaN;
  if (!Number.isFinite(createdMs) || !Number.isFinite(dueMs)) return true;
  return dueMs - createdMs > SLA_PLAUSIBLE_WINDOW_MS;
}

export function computePrioritySlaDueAt(
  createdAt: string,
  priority: string | null | undefined,
  pauseMs = 0
): { slaFirstResponseDueAt: string; slaResolutionDueAt: string } {
  const createdMs = Date.parse(createdAt);
  const base = Number.isFinite(createdMs) ? createdMs : Date.now();
  const spec = slaSpecForPriority(priority);
  return {
    slaFirstResponseDueAt: new Date(base + spec.firstRespHours * 3600_000 + pauseMs).toISOString(),
    slaResolutionDueAt: new Date(base + spec.resolveHours * 3600_000 + pauseMs).toISOString(),
  };
}

export function effectiveTicketSlaDue(
  ticket: ServiceTicket,
  now: Date = new Date()
): { slaFirstResponseDueAt: string; slaResolutionDueAt: string } {
  const computed = computePrioritySlaDueAt(
    ticket.createdAt,
    ticket.priority,
    ticketSlaPauseMs(ticket, now.getTime())
  );
  return {
    slaFirstResponseDueAt: isImplausibleSlaDue(ticket.createdAt, ticket.slaFirstResponseDueAt)
      ? computed.slaFirstResponseDueAt
      : ticket.slaFirstResponseDueAt,
    slaResolutionDueAt: isImplausibleSlaDue(ticket.createdAt, ticket.slaResolutionDueAt)
      ? computed.slaResolutionDueAt
      : ticket.slaResolutionDueAt,
  };
}

export function computeRealtimeTicketSla(
  ticket: ServiceTicket,
  now: Date = new Date()
): {
  slaStatus: TicketSlaStatus;
  remainingResolutionMinutes: number;
  remainingFirstResponseMinutes: number;
  firstResponseMinutesTaken: number | null;
  resolutionMinutesTaken: number | null;
  slaFirstResponseDueAt: string;
  slaResolutionDueAt: string;
} {
  const nowMs = now.getTime();
  const createdMs = new Date(ticket.createdAt).getTime() || nowMs;
  const effective = effectiveTicketSlaDue(ticket, now);
  const firstRespDueMs = new Date(effective.slaFirstResponseDueAt).getTime() || nowMs;
  const resolveDueMs = new Date(effective.slaResolutionDueAt).getTime() || nowMs;

  const firstResponseMinutesTaken = ticket.firstRespondedAt
    ? Math.max(1, Math.round((new Date(ticket.firstRespondedAt).getTime() - createdMs) / 60000))
    : null;

  const resolutionMinutesTaken = ticket.resolvedAt
    ? Math.max(1, Math.round((new Date(ticket.resolvedAt).getTime() - createdMs) / 60000))
    : null;

  const remainingResolutionMinutes = Math.round((resolveDueMs - nowMs) / 60000);
  const remainingFirstResponseMinutes = Math.round((firstRespDueMs - nowMs) / 60000);

  if (ticket.status === 'RESOLVED' || ticket.status === 'CLOSED') {
    const resolvedMs = ticket.resolvedAt ? new Date(ticket.resolvedAt).getTime() : nowMs;
    const slaStatus: TicketSlaStatus = resolvedMs > resolveDueMs ? 'BREACHED' : 'ON_TRACK';
    return {
      slaStatus,
      remainingResolutionMinutes: Math.round((resolveDueMs - resolvedMs) / 60000),
      remainingFirstResponseMinutes,
      firstResponseMinutesTaken,
      resolutionMinutesTaken,
      slaFirstResponseDueAt: effective.slaFirstResponseDueAt,
      slaResolutionDueAt: effective.slaResolutionDueAt,
    };
  }

  const totalWindowMs = Math.max(1, resolveDueMs - createdMs);
  const remainingMs = resolveDueMs - nowMs;

  let slaStatus: TicketSlaStatus = 'ON_TRACK';
  if (nowMs > resolveDueMs || (!ticket.firstRespondedAt && nowMs > firstRespDueMs)) {
    slaStatus = 'BREACHED';
  } else if (
    remainingMs <= totalWindowMs * 0.25 ||
    remainingMs <= 60 * 60 * 1000 ||
    (!ticket.firstRespondedAt && firstRespDueMs - nowMs <= 30 * 60 * 1000)
  ) {
    slaStatus = 'AT_RISK';
  }

  return {
    slaStatus,
    remainingResolutionMinutes,
    remainingFirstResponseMinutes,
    firstResponseMinutesTaken,
    resolutionMinutesTaken,
    slaFirstResponseDueAt: effective.slaFirstResponseDueAt,
    slaResolutionDueAt: effective.slaResolutionDueAt,
  };
}

export function computeRealtimeTicketsAndKpis(rawTickets: ServiceTicket[], now: Date = new Date()) {
  const evaluated = rawTickets.map((t) => {
    const sla = computeRealtimeTicketSla(t, now);
    t.slaStatus = sla.slaStatus;
    return {
      ...t,
      slaStatus: sla.slaStatus,
      slaFirstResponseDueAt: sla.slaFirstResponseDueAt,
      slaResolutionDueAt: sla.slaResolutionDueAt,
      remainingResolutionMinutes: sla.remainingResolutionMinutes,
      remainingFirstResponseMinutes: sla.remainingFirstResponseMinutes,
      firstResponseMinutesTaken: sla.firstResponseMinutesTaken,
      resolutionMinutesTaken: sla.resolutionMinutesTaken,
    };
  });

  const openCount = evaluated.filter((t) => t.status !== 'RESOLVED' && t.status !== 'CLOSED').length;
  const criticalCount = evaluated.filter(
    (t) => t.priority === 'CRITICAL' && t.status !== 'RESOLVED' && t.status !== 'CLOSED'
  ).length;
  const onTrackCount = evaluated.filter((t) => t.slaStatus === 'ON_TRACK').length;
  const breachedCount = evaluated.filter((t) => t.slaStatus === 'BREACHED').length;
  const atRiskCount = evaluated.filter((t) => t.slaStatus === 'AT_RISK').length;
  const slaComplianceRate =
    evaluated.length > 0
      ? Number((((evaluated.length - breachedCount) / evaluated.length) * 100).toFixed(1))
      : 100;

  const firstRespMins = evaluated
    .map((t) => t.firstResponseMinutesTaken)
    .filter((m): m is number => typeof m === 'number' && m > 0);
  const avgFirstResponseMinutes =
    firstRespMins.length > 0
      ? Math.max(1, Math.round(firstRespMins.reduce((a, b) => a + b, 0) / firstRespMins.length))
      : 0;

  const resMins = evaluated
    .map((t) => t.resolutionMinutesTaken)
    .filter((m): m is number => typeof m === 'number' && m > 0);
  const avgResolutionMinutes =
    resMins.length > 0 ? Math.max(1, Math.round(resMins.reduce((a, b) => a + b, 0) / resMins.length)) : 0;

  const csatScores = evaluated.map((t) => t.csatScore).filter((s): s is number => typeof s === 'number');
  const avgCsat =
    csatScores.length > 0
      ? Number((csatScores.reduce((a, b) => a + b, 0) / csatScores.length).toFixed(2))
      : 0;

  return {
    tickets: evaluated,
    kpis: {
      totalTickets: evaluated.length,
      openCount,
      criticalCount,
      onTrackCount,
      atRiskCount,
      breachedCount,
      slaComplianceRate,
      avgFirstResponseMinutes,
      avgResolutionMinutes,
      avgCsat,
      // Sem amostra, a media fica 0 e a tela mostra "sem dados" (antes caia em 18 min / 120 min / 4,9).
      firstResponseSamples: firstRespMins.length,
      resolutionSamples: resMins.length,
      csatSamples: csatScores.length,
    },
  };
}

// ============================================================================
// Reuniões da agenda do Outlook 365 registradas no CRM (paridade HubSpot, 16/12/2026).
// Um evento vira uma atividade MEETING quando algum participante (ou o organizador)
// é contato do CRM. Eventos cancelados, particulares/confidenciais, de dia inteiro ou
// com participantes na lista "Nunca registrar" ficam de fora. Cada evento entra uma vez
// (metadata.externalId = "graph-event:<id>").
// ============================================================================
import type { GraphCalendarEvent } from './ms-graph';

export const CALENDAR_SYNC_PAST_DAYS = 7;
export const CALENDAR_SYNC_FUTURE_DAYS = 30;

export interface CalendarMeetingPayload {
  type: 'MEETING';
  title: string;
  body: string | null;
  metadata: Record<string, unknown>;
  contactId: string;
  companyId: string | null;
  dealId: null;
  actor: string;
}

export function calendarExternalId(eventId: string): string {
  return `graph-event:${eventId}`;
}

export function buildCalendarMeeting(
  ev: GraphCalendarEvent,
  ownerEmail: string,
  contacts: Map<string, { id: string; companyId: string | null }>,
  shouldLog: (addresses: string[]) => boolean
): CalendarMeetingPayload | null {
  if (ev.isCancelled || ev.isPrivate || ev.isAllDay) return null;
  const owner = ownerEmail.trim().toLowerCase();
  const others = Array.from(new Set([ev.organizer, ...ev.attendees].filter((a) => a && a !== owner)));
  if (!others.length || !shouldLog(others)) return null;
  const matched = others.map((a) => contacts.get(a)).filter((x): x is { id: string; companyId: string | null } => !!x);
  if (!matched.length) return null;
  const first = matched[0];
  return {
    type: 'MEETING',
    title: ev.subject.trim() || 'Reunião',
    body: ev.bodyPreview.trim() || null,
    metadata: {
      source: 'OUTLOOK_CALENDAR',
      externalId: calendarExternalId(ev.id),
      hostName: ev.organizerName || ev.organizer,
      organizer: ev.organizer,
      startAt: ev.startLocal,
      endAt: ev.endLocal,
      durationMin: ev.durationMin,
      attendees: others,
      contactIds: Array.from(new Set(matched.map((m) => m.id))),
      location: ev.location,
      onlineMeetingUrl: ev.onlineMeetingUrl,
      timeZone: 'America/Sao_Paulo',
      mailboxOwner: owner,
    },
    contactId: first.id,
    companyId: first.companyId,
    dealId: null,
    actor: owner,
  };
}

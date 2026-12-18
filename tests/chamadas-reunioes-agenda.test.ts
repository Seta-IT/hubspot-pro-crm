// Item 5 da paridade HubSpot: índice de chamadas/reuniões, reuniões da agenda do Outlook
// e escopos do Microsoft Graph (agenda só com MS_GRAPH_CALENDAR_SYNC=1).
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createInMemoryRepository } from '../src/db/repository';
import { CrmApiRouter } from '../src/api/router';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { activityWhen, filterActivities, outcomeSummary } from '../src/modules/activities/activity-index';
import { buildCalendarMeeting } from '../src/modules/email/calendar-meetings';
import {
  GRAPH_SCOPES,
  graphConnectScopes,
  graphRefreshScopes,
  graphUtcToBrasilia,
  listGraphCalendarView,
  tokenHasCalendarScope,
  type GraphCalendarEvent,
} from '../src/modules/email/ms-graph';
import type { TimelineEvent } from '../src/db/types';

const ev = (over: Partial<TimelineEvent>): TimelineEvent => ({
  id: over.id || 'e' + Math.random(),
  type: 'CALL',
  title: 'Chamada',
  body: null,
  metadata: {},
  contactId: null,
  companyId: null,
  dealId: null,
  actor: 'ana@seta.test',
  createdAt: '2026-12-10T15:00:00.000Z',
  ...over,
});

describe('Índice de chamadas e reuniões', () => {
  it('data local, filtros e resumo por resultado', () => {
    assert.equal(activityWhen(ev({ metadata: { occurredAt: '2026-12-09T10:30:00' } })), '2026-12-09T10:30:00');
    assert.equal(activityWhen(ev({ metadata: {} })), '2026-12-10T12:00:00'); // createdAt UTC -> Brasília
    const list = [
      ev({ id: 'a', metadata: { occurredAt: '2026-12-01T09:00:00', outcome: 'Conectado' } }),
      ev({ id: 'b', metadata: { occurredAt: '2026-12-05T09:00:00', outcome: 'Sem resposta' }, actor: 'bruno@seta.test' }),
      ev({ id: 'c', metadata: { occurredAt: '2026-12-06T09:00:00', outcome: 'Conectado' } }),
      ev({ id: 'm', type: 'MEETING', metadata: { startAt: '2026-12-06T14:00:00' } }),
    ];
    const calls = filterActivities(list, { type: 'CALL', from: '2026-12-02' });
    assert.deepEqual(calls.map((c) => c.id), ['c', 'b']);
    const mine = filterActivities(list, { type: 'CALL', mineOf: { email: 'ana@seta.test', name: 'Ana' } });
    assert.deepEqual(mine.map((c) => c.id), ['c', 'a']);
    assert.deepEqual(outcomeSummary(filterActivities(list, { type: 'CALL' }))[0], { outcome: 'Conectado', count: 2 });
  });

  it('rota /api/activities respeita o tipo e a carteira', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const ALL = { crm: true, erp: true, chamados: true };
    const tok = (email: string, roleId: string, scope: string, admin: boolean) => {
      for (const t0 = Date.now(); Date.now() === t0; );
      repo.upsertRbacUser({ email, name: email.split('@')[0], roleId, scope, enabledModules: ['CRM'], moduleAccess: ALL } as never);
      const u = repo.findRbacUserRecord('', email)!;
      return signStiHubSessionToken({ uid: u.id, email, name: email.split('@')[0], roleId, scope, enabledModules: ['CRM'], moduleAccess: ALL, canManageUsersRbac: admin, mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR', iat: Date.now() - 1000, exp: Date.now() + 3_600_000 } as never);
    };
    const call = (t: string, q: Record<string, string>) =>
      router.dispatch({ method: 'GET', path: '/api/activities', query: { _fromHttpBridge: '1', _sessionToken: t, ...q }, body: {} } as never) as Promise<{ status: number; body: any }>;
    const c = repo.listContacts()[0];
    repo.createTimelineEvent({ type: 'CALL', title: 'Chamada — Conectado', metadata: { occurredAt: '2026-12-01T10:00:00', outcome: 'Conectado' }, contactId: c.id });
    repo.createTimelineEvent({ type: 'MEETING', title: 'Demo', metadata: { startAt: '2026-12-02T15:00:00', durationMin: 45 }, contactId: c.id });
    const admin = tok('admin@seta.test', 'SUPER_ADMIN', 'TODOS', true);
    const calls = await call(admin, { type: 'CALL', search: 'Conectado' });
    assert.equal(calls.status, 200);
    assert.ok(calls.body.data.some((r: any) => r.outcome === 'Conectado' && r.contactName));
    const meetings = await call(admin, { type: 'MEETING', from: '2026-12-02', to: '2026-12-02' });
    assert.equal(meetings.body.data.find((r: any) => r.title === 'Demo')?.durationMin, 45);
    const vend = tok('vend@seta.test', 'VENDEDOR_SALES', 'PROPRIOS', false);
    const vendCalls = await call(vend, { type: 'CALL', search: 'Conectado' });
    assert.equal(vendCalls.status, 200);
    assert.equal(vendCalls.body.data.length, 0); // contato fora da carteira
  });
});

describe('Agenda do Outlook', () => {
  const prev = process.env.MS_GRAPH_CALENDAR_SYNC;
  afterEach(() => {
    if (prev === undefined) delete process.env.MS_GRAPH_CALENDAR_SYNC;
    else process.env.MS_GRAPH_CALENDAR_SYNC = prev;
  });

  it('escopos: agenda só quando ligada; renovação só mantém a agenda já concedida', () => {
    delete process.env.MS_GRAPH_CALENDAR_SYNC;
    assert.deepEqual(graphConnectScopes(), [...GRAPH_SCOPES]);
    process.env.MS_GRAPH_CALENDAR_SYNC = '1';
    assert.ok(graphConnectScopes().includes('Calendars.Read'));
    assert.deepEqual(graphRefreshScopes('openid Mail.Read Mail.Send User.Read'), [...GRAPH_SCOPES]);
    assert.ok(graphRefreshScopes('https://graph.microsoft.com/Calendars.Read Mail.Read').includes('Calendars.Read'));
    assert.equal(tokenHasCalendarScope('Mail.Read'), false);
    assert.equal(tokenHasCalendarScope('Calendars.Read Mail.Read'), true);
  });

  it('converte UTC do Graph para Brasília', () => {
    assert.equal(graphUtcToBrasilia('2026-12-16T13:00:00.0000000'), '2026-12-16T10:00:00');
    assert.equal(graphUtcToBrasilia(''), null);
  });

  it('evento com contato vira reunião; cancelado, particular e sem contato ficam de fora', async () => {
    const base: GraphCalendarEvent = {
      id: 'AAA',
      subject: 'Apresentação Seta',
      bodyPreview: 'Pauta',
      startLocal: '2026-12-17T10:00:00',
      endLocal: '2026-12-17T11:00:00',
      durationMin: 60,
      isAllDay: false,
      isCancelled: false,
      isPrivate: false,
      location: 'Teams',
      organizer: 'vend@seta.test',
      organizerName: 'Vendedor',
      attendees: ['vend@seta.test', 'cliente@acme.com', 'outro@x.com'],
      onlineMeetingUrl: null,
    };
    const contacts = new Map([['cliente@acme.com', { id: 'ct-1', companyId: 'co-1' }]]);
    const all = () => true;
    const m = buildCalendarMeeting(base, 'vend@seta.test', contacts, all)!;
    assert.equal(m.type, 'MEETING');
    assert.equal(m.contactId, 'ct-1');
    assert.equal(m.companyId, 'co-1');
    assert.equal(m.metadata.externalId, 'graph-event:AAA');
    assert.equal(m.metadata.startAt, '2026-12-17T10:00:00');
    assert.deepEqual(m.metadata.attendees, ['cliente@acme.com', 'outro@x.com']);
    assert.equal(buildCalendarMeeting({ ...base, isCancelled: true }, 'vend@seta.test', contacts, all), null);
    assert.equal(buildCalendarMeeting({ ...base, isPrivate: true }, 'vend@seta.test', contacts, all), null);
    assert.equal(buildCalendarMeeting({ ...base, attendees: ['outro@x.com'] }, 'vend@seta.test', contacts, all), null);
    assert.equal(buildCalendarMeeting(base, 'vend@seta.test', contacts, () => false), null); // "Nunca registrar"

    // listGraphCalendarView: paginação e mapeamento (sem rede)
    const pages = [
      { value: [{ id: 'E1', subject: 'X', start: { dateTime: '2026-12-17T13:00:00.0000000' }, end: { dateTime: '2026-12-17T14:30:00.0000000' }, attendees: [{ emailAddress: { address: 'Cliente@Acme.com' } }], organizer: { emailAddress: { address: 'vend@seta.test', name: 'V' } }, sensitivity: 'normal' }], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/calendarView?page=2' },
      { value: [{ id: 'E2', subject: 'Y', start: { dateTime: '2026-12-18T12:00:00' }, end: { dateTime: '2026-12-18T13:00:00' }, sensitivity: 'private' }] },
    ];
    const urls: string[] = [];
    const fetchFn = async (url: string) => {
      urls.push(url);
      const body = pages.shift();
      return { ok: true, status: 200, json: async () => body, text: async () => '' };
    };
    const evs = await listGraphCalendarView(fetchFn, 'tok', '2026-12-10T00:00:00.000Z', '2027-01-10T00:00:00.000Z');
    assert.equal(evs.length, 2);
    assert.equal(evs[0].startLocal, '2026-12-17T10:00:00');
    assert.equal(evs[0].durationMin, 90);
    assert.deepEqual(evs[0].attendees, ['cliente@acme.com']);
    assert.equal(evs[1].isPrivate, true);
    assert.ok(urls[0].includes('/me/calendarView?startDateTime='));
  });
});

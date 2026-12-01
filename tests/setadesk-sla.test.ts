import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computePrioritySlaDueAt,
  computeRealtimeTicketSla,
  computeRealtimeTicketsAndKpis,
  isImplausibleSlaDue,
} from '../src/modules/setadesk/sla';
import type { ServiceTicket } from '../src/db/types';

function ticket(over: Partial<ServiceTicket> & { subject?: string } = {}): ServiceTicket {
  const createdAt = over.createdAt || '2026-09-23T12:34:00.000Z';
  return {
    id: over.id || 'tkt-sla-1',
    key: over.key || 'FIN-977',
    subject: over.subject || 'Autenticação em 2 fatores',
    description: over.description || 'codigo',
    category: over.category || 'BILLING',
    priority: over.priority || 'LOW',
    status: over.status || 'OPEN',
    channel: over.channel || 'EMAIL',
    contactId: null,
    companyId: null,
    dealId: null,
    assignee: over.assignee || '',
    slaPausedAt: over.slaPausedAt ?? null,
    totalPausedMinutes: over.totalPausedMinutes ?? 0,
    resolution: null,
    slaFirstResponseDueAt: over.slaFirstResponseDueAt || createdAt,
    slaResolutionDueAt: over.slaResolutionDueAt || createdAt,
    firstRespondedAt: over.firstRespondedAt ?? null,
    resolvedAt: over.resolvedAt ?? null,
    slaStatus: over.slaStatus || 'ON_TRACK',
    csatScore: null,
    tags: over.tags || ['JIRA'],
    comments: [],
    createdAt,
    updatedAt: over.updatedAt || createdAt,
    pipelineId: over.pipelineId || 'pl-fin',
    ...over,
  };
}

describe('SetaDesk SLA efetivo', () => {
  it('P4 usa janela 8h / 48h a partir da abertura', () => {
    const due = computePrioritySlaDueAt('2026-09-23T12:34:00.000Z', 'LOW');
    assert.equal(due.slaFirstResponseDueAt, '2026-09-23T20:34:00.000Z');
    assert.equal(due.slaResolutionDueAt, '2026-09-25T12:34:00.000Z');
  });

  it('sentinela de 100 anos da importacao Jira e implausivel', () => {
    assert.equal(
      isImplausibleSlaDue('2026-09-23T12:34:00.000Z', '2126-09-24T12:34:00.000Z'),
      true
    );
    assert.equal(
      isImplausibleSlaDue('2026-09-23T12:34:00.000Z', '2026-09-25T12:34:00.000Z'),
      false
    );
  });

  it('chamado antigo P4 com meta em 2126 aparece como vencido, sem reescrever a data usada so na exibicao', () => {
    const createdAt = '2026-09-23T12:34:00.000Z';
    const storedDue = '2126-09-24T12:34:00.000Z';
    const t = ticket({
      createdAt,
      slaFirstResponseDueAt: storedDue,
      slaResolutionDueAt: storedDue,
      priority: 'LOW',
      status: 'OPEN',
    });
    const now = new Date('2026-12-01T22:00:00.000Z');
    const sla = computeRealtimeTicketSla(t, now);
    assert.equal(sla.slaStatus, 'BREACHED');
    assert.equal(sla.slaResolutionDueAt, '2026-09-25T12:34:00.000Z');
    assert.ok(sla.remainingResolutionMinutes < 0);
    // O objeto original nao e gravado: a data persistida permanece a sentinela.
    assert.equal(t.slaResolutionDueAt, storedDue);
  });

  it('chamado novo P4 ainda dentro da janela permanece no prazo', () => {
    const createdAt = '2026-12-01T12:00:00.000Z';
    const t = ticket({
      createdAt,
      slaFirstResponseDueAt: '2026-12-01T20:00:00.000Z',
      slaResolutionDueAt: '2026-12-03T12:00:00.000Z',
      priority: 'LOW',
      status: 'OPEN',
    });
    const sla = computeRealtimeTicketSla(t, new Date('2026-12-01T16:00:00.000Z'));
    assert.equal(sla.slaStatus, 'ON_TRACK');
    assert.equal(sla.slaResolutionDueAt, '2026-12-03T12:00:00.000Z');
  });

  it('KPIs de uma lista so consideram os chamados informados', () => {
    const now = new Date('2026-12-01T22:00:00.000Z');
    const oldOpen = ticket({
      id: 'fin',
      key: 'FIN-1',
      pipelineId: 'pl-fin',
      createdAt: '2026-09-23T12:34:00.000Z',
      slaResolutionDueAt: '2126-09-24T12:34:00.000Z',
      slaFirstResponseDueAt: '2126-09-24T12:34:00.000Z',
      status: 'OPEN',
      priority: 'LOW',
    });
    const freshTec = ticket({
      id: 'tec',
      key: 'TEC-1',
      pipelineId: 'pl-tec',
      createdAt: '2026-12-01T12:00:00.000Z',
      slaFirstResponseDueAt: '2026-12-01T20:00:00.000Z',
      slaResolutionDueAt: '2026-12-03T12:00:00.000Z',
      firstRespondedAt: '2026-12-01T13:00:00.000Z',
      status: 'OPEN',
      priority: 'LOW',
    });
    const fin = computeRealtimeTicketsAndKpis([oldOpen], now);
    assert.equal(fin.kpis.totalTickets, 1);
    assert.equal(fin.kpis.breachedCount, 1);
    const tec = computeRealtimeTicketsAndKpis([freshTec], now);
    assert.equal(tec.kpis.totalTickets, 1);
    assert.equal(tec.kpis.breachedCount, 0);
    assert.equal(tec.kpis.onTrackCount, 1);
  });
});


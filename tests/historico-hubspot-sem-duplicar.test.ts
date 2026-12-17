// Regra do Marcelo (17/12): a importação do histórico do HubSpot não duplica o que já existe
// no STI-hub; completa o registro existente. Sem rede e sem Postgres.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { importHubSpotActivityBatch, MemoryHubSpotActivityStore, type HubSpotActivityRow, type HubSpotObject } from '../src/modules/hubspot-import/activity-history';
import { buildExistingActivities, makeExistingMatcher, normText } from '../src/modules/hubspot-import/existing-match';
import { importHubSpotEmailHistory } from '../src/modules/email/hubspot-email-history';
import { MemoryMailboxStore } from '../src/modules/email/mailbox-store';
import { createInMemoryRepository } from '../src/db/repository';
import type { CrmTask, TimelineEvent } from '../src/db/types';

const ids = { contact: (id: string) => (id === '11' ? 'ct-1' : null), company: (id: string) => (id === '21' ? 'co-1' : null), deal: () => null };

const evt = (p: Partial<TimelineEvent>): TimelineEvent => ({
  id: 'evt-x',
  type: 'NOTE',
  title: '',
  body: null,
  metadata: {},
  contactId: null,
  companyId: null,
  dealId: null,
  actor: 'Ana',
  createdAt: '2026-12-10T13:00:00.000Z',
  ...p,
});
const task = (p: Partial<CrmTask>): CrmTask =>
  ({
    id: 'tsk-x',
    title: 'Teste de FUP',
    notes: '',
    type: 'TODO',
    priority: 'MEDIUM',
    status: 'PENDING',
    queueName: '',
    dueDate: '2026-12-16',
    dueTime: '09:00',
    reminderMinutesBefore: null,
    assignedTo: 'Ana',
    contactId: null,
    companyId: 'co-1',
    dealId: null,
    completedAt: null,
    createdAt: '2026-12-15T10:00:00.000Z',
    updatedAt: '2026-12-15T10:00:00.000Z',
    ...p,
  }) as CrmTask;

const obj = (id: string, props: Record<string, string>, assoc: { contacts?: string[]; companies?: string[] } = {}): HubSpotObject => ({
  id,
  properties: props,
  associations: {
    ...(assoc.contacts ? { contacts: { results: assoc.contacts.map((x) => ({ id: x })) } } : {}),
    ...(assoc.companies ? { companies: { results: assoc.companies.map((x) => ({ id: x })) } } : {}),
  },
});

describe('Importação do HubSpot: complementar em vez de duplicar', () => {
  it('normaliza texto (acento, caixa, pontuação, HTML)', () => {
    assert.equal(normText('  <p>Teste de FUP!</p> Ação  '), 'teste de fup acao');
  });

  it('tarefa com o mesmo título e vencimento na mesma empresa casa com a tarefa do STI-hub', () => {
    const match = makeExistingMatcher(buildExistingActivities([], [task({})]));
    const row = { kind: 'TASK', hubspotId: '900', occurredAt: '2026-12-16T12:00:00.000Z', title: 'Teste de FUP', body: 'Ligar para o comprador', contactId: null, companyId: 'co-1', dealId: null, metadata: {} } as unknown as HubSpotActivityRow;
    assert.equal(match(row)?.id, 'tsk-x');
    // Mesmo título, mas outro dia distante: não casa.
    const other = makeExistingMatcher(buildExistingActivities([], [task({})]));
    assert.equal(other({ ...row, occurredAt: '2026-12-20T12:00:00.000Z' } as HubSpotActivityRow), null);
    // Mesmo título e dia, mas outra empresa: não casa.
    const other2 = makeExistingMatcher(buildExistingActivities([], [task({})]));
    assert.equal(other2({ ...row, companyId: 'co-2' } as HubSpotActivityRow), null);
  });

  it('casa pelo id do HubSpot já gravado na linha do tempo (painel de pendentes)', () => {
    const match = makeExistingMatcher(buildExistingActivities([evt({ id: 'evt-hsp', metadata: { hubspotEngagementId: '777' }, companyId: 'co-1' })], []));
    assert.equal(match({ kind: 'NOTE', hubspotId: '777', occurredAt: '2025-01-01T00:00:00.000Z', title: 'x', body: 'y', contactId: null, companyId: null, dealId: null, metadata: {} } as unknown as HubSpotActivityRow)?.id, 'evt-hsp');
  });

  it('chamada: casa a até 5 min; 30 min depois, com outro título, é outra chamada', () => {
    const ex = [evt({ id: 'evt-call', type: 'CALL', title: 'Ligação', contactId: 'ct-1', createdAt: '2026-12-10T13:00:00.000Z' })];
    const base = { kind: 'CALL', hubspotId: '1', title: 'Chamada', body: '', contactId: 'ct-1', companyId: null, dealId: null, metadata: {} };
    assert.equal(makeExistingMatcher(buildExistingActivities(ex, []))({ ...base, occurredAt: '2026-12-10T13:03:00.000Z' } as unknown as HubSpotActivityRow)?.id, 'evt-call');
    assert.equal(makeExistingMatcher(buildExistingActivities(ex, []))({ ...base, occurredAt: '2026-12-10T13:30:00.000Z' } as unknown as HubSpotActivityRow), null);
  });

  it('um registro do STI-hub complementa só uma atividade do HubSpot', () => {
    const match = makeExistingMatcher(buildExistingActivities([], [task({})]));
    const row = { kind: 'TASK', occurredAt: '2026-12-16T12:00:00.000Z', title: 'Teste de FUP', body: '', contactId: null, companyId: 'co-1', dealId: null, metadata: {} };
    assert.equal(match({ ...row, hubspotId: 'a' } as unknown as HubSpotActivityRow)?.id, 'tsk-x');
    assert.equal(match({ ...row, hubspotId: 'b' } as unknown as HubSpotActivityRow), null);
    assert.equal(match({ ...row, hubspotId: 'a' } as unknown as HubSpotActivityRow)?.id, 'tsk-x');
  });

  it('lote: a tarefa que já existe é complementada (notas) e não vira registro novo; a outra é importada', async () => {
    const repo = createInMemoryRepository();
    const co = repo.createCompany({ name: 'Foxconn' });
    const t = repo.createTask({ title: 'Teste de FUP', dueDate: '2026-12-16', dueTime: '09:00', companyId: co.id, assignedTo: 'Ana' } as never);
    const store = new MemoryHubSpotActivityStore();
    const myIds = { contact: () => null, company: (id: string) => (id === '21' ? co.id : null), deal: () => null };
    const page = {
      results: [
        obj('900', { hs_timestamp: '2026-12-16T12:00:00.000Z', hs_task_subject: 'Teste de FUP', hs_task_body: '<p>Ligar para o comprador</p>', hs_task_status: 'NOT_STARTED' }, { companies: ['21'] }),
        obj('901', { hs_timestamp: '2026-12-18T12:00:00.000Z', hs_task_subject: 'Enviar proposta', hs_task_status: 'NOT_STARTED' }, { companies: ['21'] }),
      ],
      nextAfter: null,
    };
    const run = (dryRun: boolean) =>
      importHubSpotActivityBatch({
        kind: 'TASK',
        store,
        ids: myIds,
        dryRun,
        restart: true,
        fetchPage: async () => page,
        existing: {
          match: makeExistingMatcher(buildExistingActivities(repo.listTimelineEvents(), repo.listTasks())),
          complement: (ex, row) => {
            const cur = repo.listTasks().find((x) => x.id === ex.id)!;
            if (!cur.notes.trim() && row.body) repo.updateTask(cur.id, { notes: row.body });
          },
        },
      });
    const dry = await run(true);
    assert.equal(dry.complemented, 1);
    assert.equal(dry.imported, 1);
    assert.equal(repo.listTasks().find((x) => x.id === t.id)!.notes, '');
    const r = await run(false);
    assert.equal(r.complemented, 1);
    assert.equal(r.imported, 1);
    assert.equal((await store.listForRecord({ companyId: co.id })).length, 1);
    assert.equal(repo.listTasks().find((x) => x.id === t.id)!.notes, 'Ligar para o comprador');
    assert.equal(repo.listTasks().filter((x) => x.title === 'Teste de FUP').length, 1);
    // Rodar de novo não duplica nada.
    const again = await run(false);
    assert.equal(again.imported, 0);
    assert.equal((await store.listForRecord({ companyId: co.id })).length, 1);
  });

  it('nota da linha do tempo: texto vazio é completado e o id do HubSpot fica gravado; texto existente não muda', () => {
    const repo = createInMemoryRepository();
    const e1 = repo.createTimelineEvent({ type: 'CALL', title: 'Ligação', body: '' });
    const e2 = repo.createTimelineEvent({ type: 'NOTE', title: 'Nota', body: 'texto do vendedor' });
    repo.complementTimelineEvent(e1.id, { body: 'resumo do HubSpot', metadata: { hubspotId: '55' } });
    repo.complementTimelineEvent(e2.id, { body: 'outro texto', metadata: { hubspotId: '56' } });
    const all = repo.listTimelineEvents();
    assert.equal(all.find((x) => x.id === e1.id)!.body, 'resumo do HubSpot');
    assert.equal((all.find((x) => x.id === e1.id)!.metadata as any).hubspotId, '55');
    assert.equal(all.find((x) => x.id === e2.id)!.body, 'texto do vendedor');
  });

  it('e-mail que já veio do Outlook (mesmo Message-ID) não é duplicado; só completa o vínculo vazio', async () => {
    const store = new MemoryMailboxStore();
    await store.insertMessage({
      id: 'eml-outlook',
      accountId: 'acc',
      ownerEmail: 'ana@seta.test',
      externalId: 'graph:abc',
      conversationId: null,
      internetMessageId: '<m1@seta>',
      direction: 'ENVIADO',
      source: 'OUTLOOK',
      fromAddress: 'ana@seta.test',
      fromName: 'Ana',
      to: ['cliente@foxconn.com'],
      cc: [],
      subject: 'Proposta',
      bodyPreview: '',
      occurredAt: '2026-12-10T13:00:00.000Z',
      contactId: null,
      companyId: null,
      dealId: null,
      trackingId: null,
      links: [],
      openCount: 0,
      clickCount: 0,
      lastOpenedAt: null,
      lastClickedAt: null,
      createdAt: '2026-12-10T13:00:00.000Z',
    } as never);
    const page = {
      results: [
        obj('e1', { hs_timestamp: '2026-12-10T13:00:00.000Z', hs_email_direction: 'EMAIL', hs_email_message_id: '<m1@seta>', hs_email_from_email: 'ana@seta.test', hs_email_to_email: 'cliente@foxconn.com', hs_email_subject: 'Proposta' }, { contacts: ['11'] }),
        obj('e2', { hs_timestamp: '2026-12-11T13:00:00.000Z', hs_email_direction: 'EMAIL', hs_email_message_id: '<m2@seta>', hs_email_from_email: 'ana@seta.test', hs_email_to_email: 'cliente@foxconn.com', hs_email_subject: 'Follow-up' }, { contacts: ['11'] }),
      ],
      nextAfter: null,
    };
    const r = await importHubSpotEmailHistory({ store, ids, fetchPage: async () => page as never });
    assert.equal(r.complemented, 1);
    assert.equal(r.imported, 1);
    const forContact = await store.listForRecord({ contactId: 'ct-1' });
    assert.equal(forContact.length, 2);
    assert.equal(forContact.filter((m) => m.internetMessageId === '<m1@seta>').length, 1);
    assert.equal(forContact.find((m) => m.internetMessageId === '<m1@seta>')!.source, 'OUTLOOK');
  });
});

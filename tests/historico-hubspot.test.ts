// Item 1 da paridade: importação do histórico do HubSpot em tabela própria (sem rede).
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createInMemoryRepository } from '../src/db/repository';
import { CrmApiRouter } from '../src/api/router';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import {
  htmlToText,
  importHubSpotActivityBatch,
  makeIdResolver,
  mapHubSpotActivity,
  MemoryHubSpotActivityStore,
  type HubSpotFetch,
} from '../src/modules/hubspot-import/activity-history';
import { MemoryMailboxStore } from '../src/modules/email/mailbox-store';

const ids = { contact: (id: string) => (id === '11' ? 'ct-1' : null), company: (id: string) => (id === '21' ? 'co-1' : null), deal: (id: string) => (id === '31' ? 'dl-1' : null) };

describe('Mapeamento das atividades do HubSpot', () => {
  it('chamada, nota, reunião e tarefa', () => {
    const call = mapHubSpotActivity('CALL', {
      id: '900',
      properties: { hs_timestamp: '2025-03-10T13:00:00Z', hs_call_disposition: 'f240bbac-87c9-4f6e-bf70-924b57d47db7', hs_call_duration: '125000', hs_call_body: '<p>Falou com o TI</p>', hubspot_owner_id: '7' },
      associations: { contacts: { results: [{ id: '99' }, { id: '11' }] }, companies: { results: [{ id: '21' }] } },
    }, ids, (id) => (id === '7' ? { name: 'Ana', email: 'ana@seta.test' } : null))!;
    assert.equal(call.id, 'hs-call-900');
    assert.equal(call.outcome, 'Conectado');
    assert.equal(call.durationMin, 2);
    assert.equal(call.body, 'Falou com o TI');
    assert.equal(call.contactId, 'ct-1');
    assert.equal(call.companyId, 'co-1');
    assert.equal(call.ownerName, 'Ana');

    const note = mapHubSpotActivity('NOTE', { id: '1', properties: { hs_timestamp: '1700000000000', hs_note_body: 'Primeira linha<br>segunda &amp; terceira' } }, ids)!;
    assert.equal(note.title, 'Primeira linha');
    assert.equal(note.occurredAt, new Date(1700000000000).toISOString());

    const meet = mapHubSpotActivity('MEETING', { id: '2', properties: { hs_meeting_start_time: '2025-01-01T12:00:00Z', hs_meeting_end_time: '2025-01-01T12:45:00Z', hs_meeting_outcome: 'COMPLETED', hs_meeting_title: 'Kickoff' } }, ids)!;
    assert.equal(meet.durationMin, 45);
    assert.equal(meet.outcome, 'Concluída');

    const task = mapHubSpotActivity('TASK', { id: '3', properties: { hs_timestamp: '2025-02-01T12:00:00Z', hs_task_subject: 'Ligar', hs_task_status: 'COMPLETED' } }, ids)!;
    assert.equal(task.status, 'Concluída');
    assert.equal(mapHubSpotActivity('TASK', { id: '4', properties: {} }, ids), null);
    assert.equal(htmlToText('<div>a</div><div>b</div>'), 'a\nb');
  });

  it('lote retomável, idempotente e ignora atividades sem vínculo', async () => {
    const store = new MemoryHubSpotActivityStore();
    const pages: Record<string, { results: any[]; nextAfter: string | null }> = {
      start: { results: [{ id: 'a', properties: { hs_timestamp: '2025-01-01T00:00:00Z' }, associations: { contacts: { results: [{ id: '11' }] } } }, { id: 'b', properties: { hs_timestamp: '2025-01-02T00:00:00Z' } }], nextAfter: 'p2' },
      p2: { results: [{ id: 'c', properties: { hs_timestamp: '2025-01-03T00:00:00Z' }, associations: { deals: { results: [{ id: '31' }] } } }], nextAfter: null },
    };
    const fetchPage = async (after: string | null) => pages[after || 'start'];
    const r1 = await importHubSpotActivityBatch({ kind: 'NOTE', store, fetchPage, ids, maxPages: 1 });
    assert.equal(r1.imported, 1);
    assert.equal(r1.skippedUnlinked, 1);
    assert.equal(r1.done, false);
    const r2 = await importHubSpotActivityBatch({ kind: 'NOTE', store, fetchPage, ids, maxPages: 5 });
    assert.equal(r2.imported, 1);
    assert.equal(r2.done, true);
    const r3 = await importHubSpotActivityBatch({ kind: 'NOTE', store, fetchPage, ids, restart: true });
    assert.equal(r3.imported, 0);
    assert.equal(r3.duplicates, 2);
    assert.equal((await store.listForRecord({ dealId: 'dl-1' })).length, 1);
    const dry = await importHubSpotActivityBatch({ kind: 'CALL', store, fetchPage, ids, dryRun: true });
    assert.equal(dry.imported, 2);
    assert.equal((await store.countByKind()).CALL, undefined);
  });

  it('resolve ids pelo hs_object_id ou pelo e-mail/domínio/nome, nunca em caso ambíguo', async () => {
    const reads: string[] = [];
    const client = {
      batchRead: async (object: string, list: string[]) => {
        reads.push(object);
        if (object === 'contacts') return list.map((id) => ({ id, properties: { email: id === '5' ? 'Joao@Acme.com' : 'dup@x.com' } }));
        if (object === 'companies') return list.map((id) => ({ id, properties: { domain: 'www.acme.com', name: 'ACME' } }));
        return list.map((id) => ({ id, properties: { dealname: 'Locação Ácme' } }));
      },
    };
    const { resolver, prefetch } = makeIdResolver(
      {
        contacts: [{ id: 'c1', email: 'joao@acme.com' }, { id: 'c2', email: 'dup@x.com' }, { id: 'c3', email: 'dup@x.com' }, { id: 'c4', email: null, customProperties: { hs_object_id: '77' } }],
        companies: [{ id: 'k1', name: 'Acme', domain: 'acme.com' }],
        deals: [{ id: 'd1', title: 'Locacao Acme' }],
      },
      client as never
    );
    await prefetch([{ id: 'x', associations: { contacts: { results: [{ id: '5' }, { id: '6' }, { id: '77' }] }, companies: { results: [{ id: '8' }] }, deals: { results: [{ id: '9' }] } } }]);
    assert.equal(resolver.contact('5'), 'c1');
    assert.equal(resolver.contact('6'), null); // e-mail duplicado no STI-hub
    assert.equal(resolver.contact('77'), 'c4');
    assert.equal(resolver.company('8'), 'k1');
    assert.equal(resolver.deal('9'), 'd1');
    assert.deepEqual(reads, ['contacts', 'companies', 'deals']);
  });
});

describe('Rotas do histórico do HubSpot', () => {
  const prev = process.env.HUBSPOT_PRIVATE_APP_TOKEN;
  afterEach(() => {
    if (prev === undefined) delete process.env.HUBSPOT_PRIVATE_APP_TOKEN;
    else process.env.HUBSPOT_PRIVATE_APP_TOKEN = prev;
  });

  it('só admin, exige token e importa chamadas e e-mails com cursor', async () => {
    const repo = createInMemoryRepository();
    const contact = repo.listContacts().find((c) => c.email)!;
    const calls: string[] = [];
    const fetchFn: HubSpotFetch = async (url, init) => {
      calls.push(`${init?.method || 'GET'} ${url.replace('https://api.hubapi.com', '')}`);
      const json = (() => {
        if (url.includes('/crm/v3/owners')) return { results: [{ id: '7', email: 'ana@seta.test', firstName: 'Ana', lastName: 'Lima' }] };
        if (url.includes('/batch/read')) {
          const inputs = JSON.parse(init!.body!).inputs as Array<{ id: string }>;
          return { results: inputs.map((i) => ({ id: i.id, properties: { email: contact.email } })) };
        }
        if (url.includes('/objects/calls')) return { results: [{ id: '500', properties: { hs_timestamp: '2025-05-05T15:00:00Z', hs_call_title: 'Retorno', hubspot_owner_id: '7' }, associations: { contacts: { results: [{ id: '1001' }] } } }] };
        if (url.includes('/objects/emails')) return { results: [{ id: '600', properties: { hs_timestamp: '2025-05-06T15:00:00Z', hs_email_subject: 'Proposta', hs_email_direction: 'EMAIL', hs_email_from_email: 'ana@seta.test', hs_email_to_email: contact.email }, associations: { contacts: { results: [{ id: '1001' }] } } }] };
        return {};
      })();
      return { ok: true, status: 200, json: async () => json };
    };
    const store = new MemoryHubSpotActivityStore();
    const mailboxStore = new MemoryMailboxStore();
    const router = new CrmApiRouter(repo, { hubspotImport: { store, fetch: fetchFn }, mailboxStore });
    const ALL = { crm: true, erp: true, chamados: true };
    const tok = (email: string, roleId: string, scope: string, admin: boolean) => {
      for (const t0 = Date.now(); Date.now() === t0; );
      repo.upsertRbacUser({ email, name: email.split('@')[0], roleId, scope, enabledModules: ['CRM'], moduleAccess: ALL } as never);
      const u = repo.findRbacUserRecord('', email)!;
      return signStiHubSessionToken({ uid: u.id, email, name: email.split('@')[0], roleId, scope, enabledModules: ['CRM'], moduleAccess: ALL, canManageUsersRbac: admin, mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR', iat: Date.now() - 1000, exp: Date.now() + 3_600_000 } as never);
    };
    const go = (t: string, method: string, path: string, body: Record<string, unknown> = {}, q: Record<string, string> = {}) =>
      router.dispatch({ method, path, query: { _fromHttpBridge: '1', _sessionToken: t, ...q }, body } as never) as Promise<{ status: number; body: any }>;
    const admin = tok('admin@seta.test', 'SUPER_ADMIN', 'TODOS', true);
    const vend = tok('vend@seta.test', 'VENDEDOR_SALES', 'PROPRIOS', false);

    assert.equal((await go(vend, 'GET', '/api/migration/hubspot/activities')).status, 403);
    delete process.env.HUBSPOT_PRIVATE_APP_TOKEN;
    assert.equal((await go(admin, 'POST', '/api/migration/hubspot/activities', { kind: 'CALL' })).status, 503);
    process.env.HUBSPOT_PRIVATE_APP_TOKEN = ['pat', 'na1', 'f'.repeat(8) + '-0000-0000-0000-' + '0'.repeat(12)].join('-'); // falso, montado em tempo de execução
    assert.equal((await go(admin, 'POST', '/api/migration/hubspot/activities', { kind: 'XYZ' })).status, 400);

    const r = await go(admin, 'POST', '/api/migration/hubspot/activities', { kind: 'CALL' });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.imported, 1);
    assert.equal(r.body.data.done, true);
    const row = (await store.listForRecord({ contactId: contact.id }))[0];
    assert.equal(row.ownerName, 'Ana Lima');

    const e = await go(admin, 'POST', '/api/migration/hubspot/activities', { kind: 'EMAIL' });
    assert.equal(e.status, 200);
    assert.equal(e.body.data.imported, 1);

    const st = await go(admin, 'GET', '/api/migration/hubspot/activities');
    assert.equal(st.body.data.tokenConfigured, true);
    assert.equal(st.body.data.counts.CALL, 1);
    assert.equal(st.body.data.cursors.EMAIL.done, true);

    const hist = await go(admin, 'GET', '/api/hubspot-history', {}, { contactId: contact.id });
    assert.equal(hist.body.data.length, 1);
    const acts = await go(admin, 'GET', '/api/activities', {}, { type: 'CALL', search: 'Retorno' });
    assert.ok(acts.body.data.some((a: any) => a.id === 'hs-call-500' && a.hostName === 'Ana Lima'));
    assert.ok(!calls.some((c) => !c.startsWith('GET /crm/v3/') && !c.startsWith('POST /crm/v3/')));
  });
});

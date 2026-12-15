// CISO PR #115: o journal do navegador não grava contactIds/contactId; mantém os valores do servidor.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { createInMemoryRepository } from '../src/db/repository';
import { CrmApiRouter } from '../src/api/router';
import type { Deal } from '../src/db/types';

const HTTP = { _fromHttpBridge: '1' };
const ALL = { crm: true, erp: true, chamados: true };
const EDIT = {
  crmItemPermissions: {
    'crm.deals_kanban': { view: true, edit: true, delete: false },
    'crm.contacts': { view: true, edit: true, delete: false },
  },
};
const future = () => new Date(Date.now() + 3_600_000).toISOString();

function setup() {
  const repo = createInMemoryRepository();
  const router = new CrmApiRouter(repo);
  const email = 'jc.a@setatelecom.com.br';
  repo.upsertRbacUser({ email, name: 'Vend A JC', roleId: 'VENDEDOR_SALES', scope: 'TODOS', enabledModules: ['CRM', 'ERP', 'CHAMADOS'], moduleAccess: ALL, ...EDIT } as never);
  for (const t0 = Date.now(); Date.now() === t0; );
  const u = repo.findRbacUserRecord('', email)!;
  const token = signStiHubSessionToken({
    uid: u.id, email: u.email, name: 'Vend A JC', roleId: 'VENDEDOR_SALES', scope: 'TODOS',
    enabledModules: ['CRM', 'ERP', 'CHAMADOS'], moduleAccess: ALL,
    mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR', iat: Date.now() - 1000, exp: Date.now() + 3_600_000,
  } as Parameters<typeof signStiHubSessionToken>[0]);
  const contacts = repo.listContacts().map((c) => c.id);
  const pipe = repo.listPipelines()[0];
  const call = (method: string, path: string, body: Record<string, unknown> = {}) =>
    router.dispatch({ method, path, query: { ...HTTP, _sessionToken: token }, body } as never);
  const reconcile = (journal: Record<string, unknown>) => call('POST', '/api/state/reconcile', { journal });
  return { repo, u, token, contacts, pipe, call, reconcile };
}

describe('journal do navegador e contactIds/contactId (CISO PR #115)', () => {
  it('(1) journal tentando trocar contactIds/contactId de negócio existente mantém os valores do servidor', async () => {
    const s = setup();
    const [c1, c2, c3] = s.contacts;
    const created = await s.call('POST', '/api/deals', { title: 'Servidor', value: 100, pipelineId: s.pipe.id, stageId: s.pipe.stages[0].id, contactId: c1, contactIds: [c1, c2] });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const deal = (created.body as any).data as Deal;
    s.repo.updateDeal(deal.id, { ownerId: s.u.id });
    const before = s.repo.getDealById(deal.id)!;
    assert.deepEqual(before.contactIds, [c1, c2]);
    const r = await s.reconcile({ upsertedDeals: [{ ...before, title: 'Título via journal', contactId: c3, contactIds: [c3], updatedAt: future() }] });
    assert.equal(r.status, 200);
    const after = s.repo.getDealById(deal.id)!;
    assert.equal(after.contactId, before.contactId);
    assert.deepEqual(after.contactIds, [c1, c2]);
    assert.equal(after.title, 'Título via journal', '(3) outros campos do journal continuam funcionando');
    // também pelo _reconcileJournal de outra rota
    await s.call('POST', '/api/state', { reconcileJournal: { upsertedDeals: [{ ...after, contactId: null, contactIds: [], updatedAt: future() }] } });
    const again = s.repo.getDealById(deal.id)!;
    assert.equal(again.contactId, before.contactId);
    assert.deepEqual(again.contactIds, [c1, c2]);
  });

  it('(2) negócio novo pelo journal não recebe contactIds/contactId do cliente; (3) demais campos gravados', async () => {
    const s = setup();
    const [c1, c2] = s.contacts;
    const novo = {
      id: 'deal-journal-novo-contactids', title: 'Novo via journal', value: 500, pipelineId: s.pipe.id, stageId: s.pipe.stages[0].id,
      contactId: c1, contactIds: [c1, c2], ownerId: s.u.id, status: 'OPEN', updatedAt: future(),
    };
    const r = await s.reconcile({ upsertedDeals: [novo] });
    assert.equal(r.status, 200);
    const stored = s.repo.getDealById('deal-journal-novo-contactids');
    assert.ok(stored, 'negócio novo criado pelo journal');
    assert.equal(stored!.title, 'Novo via journal');
    assert.equal(stored!.contactId ?? null, null);
    assert.ok(!stored!.contactIds || stored!.contactIds.length === 0);
  });
});

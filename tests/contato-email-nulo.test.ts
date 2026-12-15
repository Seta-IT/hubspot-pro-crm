// Auditoria 15/12/2026: contato com e-mail nulo.
//  - PATCH { email: null } (API/integração) gravava o texto "null" como e-mail;
//  - um contato com email null no estado derrubava o bootstrap inteiro (500) em
//    canSendMarketingEmailToContact (c.email.toLowerCase()).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { createInMemoryRepository } from '../src/db/repository';
import { CrmApiRouter } from '../src/api/router';

const ALL = { crm: true, erp: true, chamados: true };

function setup() {
  const repo = createInMemoryRepository();
  const router = new CrmApiRouter(repo);
  const email = 'audit.email.nulo@setatelecom.com.br';
  repo.upsertRbacUser({ email, name: email, roleId: 'SUPER_ADMIN', scope: 'TODOS', enabledModules: ['CRM', 'ERP', 'CHAMADOS'], moduleAccess: ALL } as never);
  for (const t0 = Date.now(); Date.now() === t0; );
  const u = repo.findRbacUserRecord('', email)!;
  const token = signStiHubSessionToken({ uid: u.id, email: u.email, name: email, roleId: 'SUPER_ADMIN', scope: 'TODOS', enabledModules: ['CRM', 'ERP', 'CHAMADOS'], moduleAccess: ALL, mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR', iat: Date.now() - 1000, exp: Date.now() + 3_600_000 } as Parameters<typeof signStiHubSessionToken>[0]);
  const call = (method: string, p: string, body: Record<string, unknown> = {}) =>
    router.dispatch({ method, path: p, query: { _fromHttpBridge: '1', _sessionToken: token }, body } as never) as Promise<{ status: number; body: any }>;
  return { repo, call };
}

describe('Contato com e-mail nulo', () => {
  it('PATCH com email null limpa o e-mail (não grava o texto "null")', async () => {
    const { repo, call } = setup();
    const id = repo.listContacts()[0].id;
    const r = await call('PATCH', '/api/contacts/' + id, { email: null });
    assert.equal(r.status, 200);
    const stored = repo.listContacts().find((c) => c.id === id)!;
    assert.equal(stored.email, '');
  });

  it('PATCH com nome null não grava o texto "null"', async () => {
    const { repo, call } = setup();
    const id = repo.listContacts()[0].id;
    await call('PATCH', '/api/contacts/' + id, { lastName: null });
    assert.equal(repo.listContacts().find((c) => c.id === id)!.lastName, '');
  });

  it('bootstrap continua 200 com um contato de email null no estado', async () => {
    const { repo, call } = setup();
    (repo.getState().contacts[0] as { email: unknown }).email = null;
    const r = await call('GET', '/api/bootstrap');
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
    assert.equal(repo.canSendMarketingEmailToContact(repo.getState().contacts[0].id).allowed, false);
  });
});

describe('Varredura: contatos com email null não derrubam as telas do CRM (item 3, 15/12)', () => {
  it('rotas principais respondem sem 500', async () => {
    const { repo, call } = setup();
    for (const c of repo.getState().contacts.slice(0, 4)) (c as { email: unknown }).email = null;
    const routes = [
      '/api/bootstrap',
      '/api/contacts?limit=50',
      '/api/companies?limit=50',
      '/api/deals',
      '/api/data-health/summary',
      '/api/data-health/duplicates',
      '/api/marketing/segments',
      '/api/marketing/campaigns',
      '/api/ai-insights',
      '/api/tasks',
    ];
    for (const r of routes) {
      const res = await call('GET', r);
      assert.notEqual(res.status, 500, r + ': ' + JSON.stringify(res.body).slice(0, 200));
    }
  });
});

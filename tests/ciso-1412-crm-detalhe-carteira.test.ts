// ============================================================================
// CISO 14/12 (a) e (g): regressao dos portoes de carteira — ja corrigidos na main
//  (a) GET /api/data-health/audit: 04130e1 (01/12) — item do modulo + carteira por registro;
//      consulta ampla so TODOS/admin (codigo atual: router.ts, rota '/api/data-health/audit').
//  (g) GET /api/contacts/:id (guardCrmContactRead, 04130e1) e GET /api/companies/:id
//      (companyReadAccess, 36b4401 de 10/12): permissao de visualizacao + carteira; fora => 404.
// Testes fixam exatamente os achados do parecer (sem mudanca de codigo neste commit).
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { createInMemoryRepository } from '../src/db/repository';
import { CrmApiRouter } from '../src/api/router';

const HTTP = { _fromHttpBridge: '1' };
type Mods = { crm: boolean; erp: boolean; chamados: boolean };
const enabled = (m: Mods) => [m.crm ? 'CRM' : '', m.erp ? 'ERP' : '', m.chamados ? 'CHAMADOS' : ''].filter(Boolean);

function setup() {
  const repo = createInMemoryRepository();
  const router = new CrmApiRouter(repo);
  const mk = (email: string, name: string, roleId: string, scope: string, mods: Mods) => {
    repo.upsertRbacUser({ email, name, roleId, scope, enabledModules: enabled(mods), moduleAccess: mods } as never);
    for (const t0 = Date.now(); Date.now() === t0; );
    const u = repo.findRbacUserRecord('', email)!;
    const token = signStiHubSessionToken({
      uid: u.id, email: u.email, name, roleId, scope, enabledModules: enabled(mods), moduleAccess: mods,
      mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR', iat: Date.now() - 1000, exp: Date.now() + 3_600_000,
    } as Parameters<typeof signStiHubSessionToken>[0]);
    return { u, token };
  };
  const crmOnly = { crm: true, erp: false, chamados: false };
  const A = mk('c1412.a@setatelecom.com.br', 'Vend A 1412', 'VENDEDOR_SALES', 'PROPRIOS', crmOnly);
  const B = mk('c1412.b@setatelecom.com.br', 'Vend B 1412', 'VENDEDOR_SALES', 'PROPRIOS', crmOnly);
  const Erp = mk('c1412.erp@setatelecom.com.br', 'Vend ERP 1412', 'VENDEDOR_SALES', 'PROPRIOS', { crm: true, erp: true, chamados: false });
  const Adm = mk('c1412.adm@setatelecom.com.br', 'Admin 1412', 'SUPER_ADMIN', 'TODOS', { crm: true, erp: true, chamados: true });
  const coA = repo.createCompany({ name: 'EMPRESA DA A', cnpj: '11.222.333/0001-81', icpTier: 'TIER_1' } as never);
  const coB = repo.createCompany({ name: 'EMPRESA SECRETA DA B', cnpj: '44.555.666/0001-02', icpTier: 'TIER_1' } as never);
  const cA = repo.createContact({ firstName: 'Cli', lastName: 'DaA', email: 'cli.a@a.com.br', companyId: coA.id, ownerId: A.u.id } as never);
  const cB = repo.createContact({ firstName: 'Cli', lastName: 'SecretoDaB', email: 'cli.b@b.com.br', companyId: coB.id, ownerId: B.u.id } as never);
  const get = (path: string, token?: string, extra: Record<string, string> = {}) =>
    router.dispatch({ method: 'GET', path, query: { ...HTTP, ...extra, ...(token ? { _sessionToken: token } : {}) }, body: {} } as never);
  const deny = (email: string, perm: 'crm.contacts' | 'crm.companies') => {
    const rec = repo.findRbacUserRecord('', email)!;
    const off = { view: false, edit: false, delete: false };
    rec.crmItemPermissions = { ...(rec.crmItemPermissions || {}), [perm]: off };
    rec.itemPermissions = { ...(rec.itemPermissions || {}), [perm]: off };
  };
  return { repo, A, B, Erp, Adm, coA, coB, cA, cB, get, deny };
}
const leak = (r: { body: unknown }, ...needles: string[]) => needles.filter((n) => JSON.stringify(r.body).includes(n));

describe('CISO 14/12 (a): GET /api/data-health/audit com carteira (ja corrigido na main, 04130e1)', () => {
  it('historico de registro fora da carteira => 404; sem item do modulo => 403; consulta ampla so TODOS/admin', async () => {
    const s = setup();
    for (const [type, id] of [['CONTACT', s.cB.id], ['COMPANY', s.coB.id]] as const) {
      const r = await s.get('/api/data-health/audit', s.A.token, { entityType: type, entityId: id });
      assert.equal(r.status, 404, `${type} fora da carteira`);
    }
    assert.equal((await s.get('/api/data-health/audit', s.A.token, { entityType: 'CONTACT', entityId: s.cA.id })).status, 200);
    for (const q of [{}, { entityType: 'CONTACT' }, { action: 'MERGE' }, { entityId: s.cB.id }, { entityType: 'PROPOSAL', entityId: s.cB.id }]) {
      const r = await s.get('/api/data-health/audit', s.A.token, q as Record<string, string>);
      assert.equal(r.status, 403, `consulta ampla ${JSON.stringify(q)}`);
    }
    s.deny(s.A.u.email, 'crm.contacts');
    assert.equal((await s.get('/api/data-health/audit', s.A.token, { entityType: 'CONTACT', entityId: s.cA.id })).status, 403);
    assert.equal((await s.get('/api/data-health/audit', s.Adm.token)).status, 200);
    assert.equal((await s.get('/api/data-health/audit')).status, 401);
  });
});

describe('CISO 14/12 (g): GET /api/contacts/:id e /api/companies/:id com visualizacao + carteira (ja corrigido na main)', () => {
  it('contato: fora da carteira 404 igual ao inexistente; sem crm.contacts.view 403; o proprio 200', async () => {
    const s = setup();
    const out = await s.get(`/api/contacts/${s.cB.id}`, s.A.token);
    const missing = await s.get('/api/contacts/nao-existe-1412', s.A.token);
    assert.equal(out.status, 404);
    assert.deepEqual(out.body, missing.body);
    assert.deepEqual(leak(out, 'SecretoDaB', 'cli.b@b.com.br', 'SECRETA'), []);
    assert.equal((await s.get(`/api/contacts/${s.cA.id}`, s.A.token)).status, 200);
    s.deny(s.A.u.email, 'crm.contacts');
    const noView = await s.get(`/api/contacts/${s.cA.id}`, s.A.token);
    assert.equal(noView.status, 403);
    assert.equal((noView.body as { code?: string }).code, 'CRM_CONTACTS_FORBIDDEN');
    assert.equal((await s.get(`/api/contacts/${s.cB.id}`)).status, 401);
  });

  it('empresa: fora da carteira 404 (perfil so CRM); sem crm.companies.view 403; a propria 200 sem contatos de outros', async () => {
    const s = setup();
    const out = await s.get(`/api/companies/${s.coB.id}`, s.A.token);
    const missing = await s.get('/api/companies/nao-existe-1412', s.A.token);
    assert.equal(out.status, 404);
    assert.deepEqual(out.body, missing.body);
    assert.deepEqual(leak(out, 'SECRETA', '44.555.666', 'SecretoDaB'), []);
    const mine = await s.get(`/api/companies/${s.coA.id}`, s.A.token);
    assert.equal(mine.status, 200);
    s.deny(s.A.u.email, 'crm.companies');
    const noView = await s.get(`/api/companies/${s.coA.id}`, s.A.token);
    assert.equal(noView.status, 403);
    assert.equal((noView.body as { code?: string }).code, 'CRM_COMPANIES_FORBIDDEN');
  });

  it('empresa fora da carteira para perfil com ERP: so a versao minima de cadastro (decisao CISO 10/12), sem contatos/negocios/pontuacao', async () => {
    const s = setup();
    const r = await s.get(`/api/companies/${s.coB.id}`, s.Erp.token);
    assert.equal(r.status, 200);
    assert.equal((r.body as { access?: string }).access, 'cadastro');
    const d = (r.body as { data: Record<string, unknown> }).data;
    for (const k of ['contacts', 'deals', 'timeline', 'tasks', 'icpTier']) assert.equal(d[k], undefined, k);
    assert.deepEqual(leak(r, 'SecretoDaB', 'cli.b@b.com.br'), []);
  });
});

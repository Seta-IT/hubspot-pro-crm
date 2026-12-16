// CISO PR #115: validação de contactIds/contactId no POST e no PATCH /api/deals + auditoria.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { createInMemoryRepository } from '../src/db/repository';
import { CrmApiRouter } from '../src/api/router';

const HTTP = { _fromHttpBridge: '1' };
const ALL = { crm: true, erp: true, chamados: true };
const enabled = ['CRM', 'ERP', 'CHAMADOS'];
const PERMS = {
  crmItemPermissions: {
    'crm.deals_kanban': { view: true, edit: true, delete: true },
    'crm.contacts': { view: true, edit: true, delete: true },
  },
};

function setup() {
  const repo = createInMemoryRepository();
  const router = new CrmApiRouter(repo);
  const mk = (email: string, name: string, roleId: string, scope: string, extra: Record<string, unknown> = {}) => {
    repo.upsertRbacUser({ email, name, roleId, scope, enabledModules: enabled, moduleAccess: ALL, ...extra } as never);
    for (const t0 = Date.now(); Date.now() === t0; );
    const u = repo.findRbacUserRecord('', email)!;
    const token = signStiHubSessionToken({
      uid: u.id, email: u.email, name, roleId, scope,
      enabledModules: enabled, moduleAccess: ALL,
      mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR', iat: Date.now() - 1000, exp: Date.now() + 3_600_000,
    } as Parameters<typeof signStiHubSessionToken>[0]);
    return { u, token };
  };
  const A = mk('cid.a@setatelecom.com.br', 'Vend A CID', 'VENDEDOR_SALES', 'PROPRIOS', PERMS);
  const B = mk('cid.b@setatelecom.com.br', 'Vend B CID', 'VENDEDOR_SALES', 'PROPRIOS', PERMS);
  const Adm = mk('cid.adm@setatelecom.com.br', 'Admin CID', 'SUPER_ADMIN', 'TODOS');
  const NoContacts = mk('cid.nc@setatelecom.com.br', 'Sem Contatos CID', 'VENDEDOR_SALES', 'TODOS', {
    crmItemPermissions: { 'crm.deals_kanban': { view: true, edit: true, delete: true }, 'crm.contacts': { view: false, edit: false, delete: false } },
  });
  const mkContact = (first: string, ownerId: string) =>
    repo.createContact({ firstName: first, lastName: 'Teste', email: `${first.toLowerCase()}.${Date.now()}@example.com`, ownerId } as never);
  const cA1 = mkContact('CaUm', A.u.id);
  const cA2 = mkContact('CaDois', A.u.id);
  const cB = mkContact('CbUm', B.u.id);
  const pipe = repo.listPipelines()[0];
  const call = (method: string, path: string, token: string, body: Record<string, unknown> = {}) =>
    router.dispatch({ method, path, query: { ...HTTP, _sessionToken: token }, body } as never);
  const auditFor = (dealId: string) =>
    repo.listCrmRecordAudit({ entityType: 'DEAL', entityId: dealId }).data.filter((e) => (e.changes || []).some((c) => c.field === 'contactIds'));
  return { repo, A, B, Adm, NoContacts, cA1, cA2, cB, pipe, call, auditFor };
}

describe('contactIds de negócio: validação, visibilidade e auditoria (POST/PATCH /api/deals)', () => {
  it('caminho feliz no POST: grava contactIds sem duplicados e audita', async () => {
    const s = setup();
    const r = await s.call('POST', '/api/deals', s.A.token, { title: 'Feliz', value: 100, pipelineId: s.pipe.id, contactIds: [s.cA1.id, s.cA2.id, s.cA1.id] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const deal = (r.body as any).data;
    assert.deepEqual(deal.contactIds, [s.cA1.id, s.cA2.id]);
    const stored = s.repo.getDealById(deal.id)!;
    assert.deepEqual(stored.contactIds, [s.cA1.id, s.cA2.id]);
    const au = s.auditFor(deal.id);
    assert.equal(au.length, 1);
    assert.deepEqual(au[0].changes![0].after, [s.cA1.id, s.cA2.id]);
    assert.equal(au[0].actorEmail, 'cid.a@setatelecom.com.br');
  });

  it('PATCH: altera contactIds, deduplica e audita antes/depois com usuário', async () => {
    const s = setup();
    const c = await s.call('POST', '/api/deals', s.A.token, { title: 'Patch', value: 100, pipelineId: s.pipe.id, contactIds: [s.cA1.id] });
    const id = (c.body as any).data.id;
    s.repo.updateDeal(id, { ownerId: s.A.u.id });
    const r = await s.call('PATCH', `/api/deals/${id}`, s.A.token, { contactIds: [s.cA2.id, s.cA2.id] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const after = s.repo.getDealById(id)!.contactIds!;
    assert.ok(after.includes(s.cA2.id));
    assert.equal(new Set(after).size, after.length);
    const au = s.auditFor(id);
    const upd = au.find((e) => e.action === 'UPDATE')!;
    assert.ok(upd, 'evento UPDATE');
    assert.deepEqual(upd.changes![0].before, [s.cA1.id]);
    assert.deepEqual(upd.changes![0].after, after);
    assert.equal(upd.actorEmail, 'cid.a@setatelecom.com.br');
  });

  it('400: formato inválido, tipo errado e contactId principal inválido', async () => {
    const s = setup();
    for (const bad of [['../etc'], [123], 'cont-x', ['a b'], ['x'.repeat(200)]] as unknown[]) {
      const r = await s.call('POST', '/api/deals', s.A.token, { title: 'Ruim', value: 1, contactIds: bad });
      assert.equal(r.status, 400, JSON.stringify(bad));
    }
    const p = await s.call('POST', '/api/deals', s.A.token, { title: 'Ruim', value: 1, contactId: '<script>' });
    assert.equal(p.status, 400);
    const d = s.repo.createDeal({ title: 'Base', value: 1, ownerId: s.A.u.id, ownerName: 'Vend A CID' });
    const q = await s.call('PATCH', `/api/deals/${d.id}`, s.A.token, { contactIds: ['../../x'] });
    assert.equal(q.status, 400);
  });

  it('400: mais de 50 itens; 50 itens passa na checagem de limite', async () => {
    const s = setup();
    const many = Array.from({ length: 51 }, (_, i) => `cont-lim-${i}`);
    const r = await s.call('POST', '/api/deals', s.Adm.token, { title: 'Limite', value: 1, contactIds: many });
    assert.equal(r.status, 400);
    assert.equal((r.body as any).code, 'DEAL_CONTACT_IDS_LIMIT');
    const r50 = await s.call('POST', '/api/deals', s.Adm.token, { title: 'Limite50', value: 1, contactIds: many.slice(0, 50) });
    assert.equal(r50.status, 404, '50 itens não estoura o limite (cai em inexistente)');
  });

  it('404: contato inexistente (lista e principal), no POST e no PATCH', async () => {
    const s = setup();
    const r = await s.call('POST', '/api/deals', s.A.token, { title: 'X', value: 1, contactIds: [s.cA1.id, 'cont-nao-existe'] });
    assert.equal(r.status, 404);
    const r2 = await s.call('POST', '/api/deals', s.A.token, { title: 'X', value: 1, contactId: 'cont-nao-existe' });
    assert.equal(r2.status, 404);
    const d = s.repo.createDeal({ title: 'Base', value: 1, ownerId: s.A.u.id, ownerName: 'Vend A CID' });
    const r3 = await s.call('PATCH', `/api/deals/${d.id}`, s.A.token, { contactIds: ['cont-nao-existe'] });
    assert.equal(r3.status, 404);
    assert.equal(s.repo.getDealById(d.id)!.contactIds, undefined);
  });

  it('404: contato fora da carteira (igual a inexistente); 403: sem permissão de ver contatos', async () => {
    const s = setup();
    const r = await s.call('POST', '/api/deals', s.A.token, { title: 'X', value: 1, contactIds: [s.cA1.id, s.cB.id] });
    assert.equal(r.status, 404, JSON.stringify(r.body));
    const d = s.repo.createDeal({ title: 'Base', value: 1, ownerId: s.A.u.id, ownerName: 'Vend A CID' });
    const r2 = await s.call('PATCH', `/api/deals/${d.id}`, s.A.token, { contactIds: [s.cB.id] });
    assert.equal(r2.status, 404);
    assert.equal((r2.body as any).code, 'DEAL_CONTACT_NOT_FOUND');
    const r3 = await s.call('POST', '/api/deals', s.NoContacts.token, { title: 'X', value: 1, contactIds: [s.cA1.id] });
    assert.equal(r3.status, 403, JSON.stringify(r3.body));
    const ok = await s.call('POST', '/api/deals', s.Adm.token, { title: 'Admin', value: 1, contactIds: [s.cB.id] });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
  });
});

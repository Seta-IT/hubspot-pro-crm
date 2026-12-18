// Listas estáticas de contatos (paridade HubSpot, item 4): criar, incluir/retirar,
// renomear, excluir, escopo da carteira e listas de um contato.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createInMemoryRepository } from '../src/db/repository';
import { CrmApiRouter } from '../src/api/router';
import { signStiHubSessionToken } from '../src/app/lib/auth';

const ALL = { crm: true, erp: true, chamados: true };
function setup() {
  const repo = createInMemoryRepository();
  const router = new CrmApiRouter(repo);
  const token = (email: string, roleId: string, scope: string, admin: boolean) => {
    for (const t0 = Date.now(); Date.now() === t0; );
    repo.upsertRbacUser({ email, name: email.split('@')[0], roleId, scope, enabledModules: ['CRM', 'ERP', 'CHAMADOS'], moduleAccess: ALL } as never);
    const u = repo.findRbacUserRecord('', email)!;
    return signStiHubSessionToken({
      uid: u.id,
      email,
      name: email.split('@')[0],
      roleId,
      scope,
      enabledModules: ['CRM', 'ERP', 'CHAMADOS'],
      moduleAccess: ALL,
      canManageUsersRbac: admin,
      mfaVerified: true,
      mfaMethod: 'TOTP_AUTHENTICATOR',
      iat: Date.now() - 1000,
      exp: Date.now() + 3_600_000,
    } as never);
  };
  const call = (tok: string, method: string, path: string, body: Record<string, unknown> = {}, q: Record<string, string> = {}) =>
    router.dispatch({ method, path, query: { _fromHttpBridge: '1', _sessionToken: tok, ...q }, body } as never) as Promise<{ status: number; body: any }>;
  return { repo, token, call };
}

describe('Listas estáticas de contatos', () => {
  it('cria, inclui, retira, renomeia e exclui', async () => {
    const { repo, token, call } = setup();
    const admin = token('admin@seta.test', 'SUPER_ADMIN', 'TODOS', true);
    const [c1, c2, c3] = repo.listContacts();

    const created = await call(admin, 'POST', '/api/lists', { name: 'Evento dezembro', contactIds: [c1.id, c1.id, 'nao-existe'] });
    assert.equal(created.status, 201);
    assert.equal(created.body.data.type, 'STATIC');
    assert.equal(created.body.data.count, 1);
    assert.equal(created.body.data.canManage, true);
    const id = created.body.data.id;

    const dup = await call(admin, 'POST', '/api/lists', { name: 'evento DEZEMBRO' });
    assert.equal(dup.status, 409);
    assert.equal((await call(admin, 'POST', '/api/lists', { name: '  ' })).status, 400);

    const add = await call(admin, 'POST', `/api/lists/${id}/members`, { contactIds: [c1.id, c2.id, c3.id] });
    assert.equal(add.status, 200);
    assert.equal(add.body.added, 2);
    assert.equal(add.body.data.count, 3);

    const rem = await call(admin, 'DELETE', `/api/lists/${id}/members`, { contactIds: [c2.id] });
    assert.equal(rem.body.removed, 1);

    const detail = await call(admin, 'GET', `/api/lists/${id}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.membersTotal, 2);
    assert.deepEqual(new Set(detail.body.members.map((m: any) => m.id)), new Set([c1.id, c3.id]));

    const ofContact = await call(admin, 'GET', '/api/lists', {}, { contactId: c3.id });
    assert.ok(ofContact.body.data.some((l: any) => l.id === id));
    const ofC2 = await call(admin, 'GET', '/api/lists', {}, { contactId: c2.id, type: 'STATIC' });
    assert.ok(!ofC2.body.data.some((l: any) => l.id === id));

    const ren = await call(admin, 'PATCH', `/api/lists/${id}`, { name: 'Evento dez/26' });
    assert.equal(ren.status, 200);
    assert.equal(ren.body.data.name, 'Evento dez/26');

    // dinâmicas não aceitam inclusão manual
    const dyn = repo.listMarketingSegments().find((s) => s.type === 'DYNAMIC');
    if (dyn) {
      const r = await call(admin, 'POST', `/api/lists/${dyn.id}/members`, { contactIds: [c1.id] });
      assert.equal(r.status, 400);
    }

    const del = await call(admin, 'DELETE', `/api/lists/${id}`);
    assert.equal(del.status, 200);
    assert.equal(repo.getMarketingSegmentRaw(id), null);
    assert.equal((await call(admin, 'GET', `/api/lists/${id}`)).status, 404);
  });

  it('vendedor só inclui contatos da carteira e não altera lista de outro', async () => {
    const { repo, token, call } = setup();
    const admin = token('admin@seta.test', 'SUPER_ADMIN', 'TODOS', true);
    const vend = token('vend@seta.test', 'VENDEDOR_SALES', 'PROPRIOS', false);
    const [c1] = repo.listContacts();

    const mine = await call(vend, 'POST', '/api/lists', { name: 'Minha lista', contactIds: [c1.id] });
    assert.equal(mine.status, 201);
    assert.equal(mine.body.data.count, 0); // contato fora da carteira é ignorado
    const add = await call(vend, 'POST', `/api/lists/${mine.body.data.id}/members`, { contactIds: [c1.id] });
    assert.equal(add.body.added, 0);
    assert.equal(add.body.skipped, 1);

    const adminList = await call(admin, 'POST', '/api/lists', { name: 'Lista do admin', contactIds: [c1.id] });
    const listId = adminList.body.data.id;
    const seen = await call(vend, 'GET', '/api/lists', {}, { type: 'STATIC' });
    const row = seen.body.data.find((l: any) => l.id === listId);
    assert.equal(row.count, 0); // não vê membros fora da carteira
    assert.equal(row.canManage, false);
    assert.equal((await call(vend, 'PATCH', `/api/lists/${listId}`, { name: 'x' })).status, 403);
    assert.equal((await call(vend, 'DELETE', `/api/lists/${listId}`)).status, 403);
    assert.equal((await call(vend, 'GET', '/api/lists', {}, { contactId: c1.id })).status, 404);
  });

  it('excluir a última lista não traz de volta as listas de exemplo', () => {
    const repo = createInMemoryRepository();
    for (const s of repo.listMarketingSegments()) repo.deleteMarketingSegment(s.id);
    assert.equal(repo.listMarketingSegments().length, 0);
  });
});

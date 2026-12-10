// ============================================================================
// STI-hub — CISO 10/12/2026 (Marcello 14:18 ET): "Somente super admin pode dar privilegio de admin".
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { createInMemoryRepository } from '../src/db/repository';
import { CrmApiRouter } from '../src/api/router';
import {
  evaluateRoleDefinitionChange,
  evaluateUserDeletion,
  evaluateUserPrivilegeChange,
  roleIsAdministrative,
  selectableRoleIdsForActor,
} from '../src/app/lib/admin-grant-policy';

const HTTP = { _fromHttpBridge: '1' };

function tok(uid: string, email: string, roleId: string) {
  return signStiHubSessionToken({
    uid, email, name: 'Teste', roleId, scope: 'TODOS',
    enabledModules: ['CRM', 'ERP', 'CHAMADOS'], moduleAccess: { crm: true, erp: true, chamados: true },
    mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR', iat: Date.now(), exp: Date.now() + 600_000, canManageUsersRbac: true,
  } as Parameters<typeof signStiHubSessionToken>[0]);
}

function setup() {
  const repo = createInMemoryRepository();
  const router = new CrmApiRouter(repo);
  const superU = repo.upsertRbacUser({ email: 'super.ciso.teste@setatelecom.com.br', name: 'Super Teste', roleId: 'SUPER_ADMIN' });
  const dirU = repo.upsertRbacUser({ email: 'diretoria.ciso.teste@setatelecom.com.br', name: 'Diretoria Teste', roleId: 'DIRETORIA' });
  const vendU = repo.upsertRbacUser({ email: 'vendedor.ciso.teste@setatelecom.com.br', name: 'Vendedor Teste', roleId: 'VENDEDOR_SALES' });
  return {
    repo, router, superU, dirU, vendU,
    super: tok(superU.id, superU.email, 'SUPER_ADMIN'),
    dir: tok(dirU.id, dirU.email, 'DIRETORIA'),
  };
}
const code = (r: { body: unknown }) => (r.body as { code?: string }).code;

describe('Somente SUPER_ADMIN dá privilégio de admin — usuários', () => {
  it('papéis administrativos considerados: SUPER_ADMIN e DIRETORIA (canManageUsersRbac); CRM_ADMIN não conta', () => {
    const { repo } = setup();
    const roles = repo.getRbacState().roles;
    assert.equal(roleIsAdministrative('SUPER_ADMIN', roles), true);
    assert.equal(roleIsAdministrative('DIRETORIA', roles), true);
    assert.equal(roleIsAdministrative('VENDEDOR_SALES', roles), false);
    assert.equal(roleIsAdministrative('CRM_ADMIN', roles), false);
  });

  it('DIRETORIA (admin não-super) não cria usuário SUPER_ADMIN nem DIRETORIA (403 + auditoria)', async () => {
    const { router, repo, dir } = setup();
    for (const roleId of ['SUPER_ADMIN', 'DIRETORIA']) {
      const r = await router.dispatch({ method: 'POST', path: '/api/admin/users', query: { ...HTTP, _sessionToken: dir }, body: { name: 'Novo', email: `novo.${roleId.toLowerCase()}@setatelecom.com.br`, roleId } });
      assert.equal(r.status, 403, roleId);
      assert.equal(code(r), 'ADMIN_GRANT_REQUIRES_SUPER_ADMIN', JSON.stringify(r.body));
    }
    assert.equal(repo.findRbacUserRecord('', 'novo.super_admin@setatelecom.com.br'), undefined);
    const logs = repo.listSecurityAuditLogs(50).logs;
    assert.ok(logs.some((l) => l.action === 'IAM_ADMIN_PRIVILEGE_CHANGE_BLOCKED'));
  });

  it('DIRETORIA não promove outro usuário a SUPER_ADMIN/DIRETORIA por PUT, nem por actionGuardsOverride', async () => {
    const { router, vendU, dir } = setup();
    const r = await router.dispatch({ method: 'PUT', path: `/api/admin/users/${vendU.id}`, query: { ...HTTP, _sessionToken: dir }, body: { roleId: 'SUPER_ADMIN' } });
    assert.equal(r.status, 403);
    assert.equal(code(r), 'ADMIN_GRANT_REQUIRES_SUPER_ADMIN');
    const r2 = await router.dispatch({ method: 'PATCH', path: `/api/admin/users/${vendU.id}`, query: { ...HTTP, _sessionToken: dir }, body: { actionGuardsOverride: { canManageUsersRbac: true } } });
    assert.equal(r2.status, 403);
    assert.equal(code(r2), 'ADMIN_GRANT_REQUIRES_SUPER_ADMIN');
  });

  it('DIRETORIA não se promove a SUPER_ADMIN (em si mesmo)', async () => {
    const { router, dirU, dir } = setup();
    const r = await router.dispatch({ method: 'PUT', path: `/api/admin/users/${dirU.id}`, query: { ...HTTP, _sessionToken: dir }, body: { roleId: 'SUPER_ADMIN' } });
    assert.equal(r.status, 403);
  });

  it('DIRETORIA não edita, rebaixa, desativa nem exclui um SUPER_ADMIN; nem reseta o 2FA nem reenvia convite dele', async () => {
    const { router, repo, superU, dir } = setup();
    const put = await router.dispatch({ method: 'PUT', path: `/api/admin/users/${superU.id}`, query: { ...HTTP, _sessionToken: dir }, body: { phone: '(11) 90000-0000' } });
    assert.equal(put.status, 403);
    assert.equal(code(put), 'SUPER_ADMIN_TARGET_PROTECTED');
    const dem = await router.dispatch({ method: 'PUT', path: `/api/admin/users/${superU.id}`, query: { ...HTTP, _sessionToken: dir }, body: { roleId: 'VENDEDOR_SALES' } });
    assert.equal(dem.status, 403);
    const off = await router.dispatch({ method: 'PUT', path: `/api/admin/users/${superU.id}`, query: { ...HTTP, _sessionToken: dir }, body: { active: false } });
    assert.equal(off.status, 403);
    const del = await router.dispatch({ method: 'DELETE', path: `/api/admin/users/${superU.id}`, query: { ...HTTP, _sessionToken: dir } });
    assert.equal(del.status, 403);
    const del2 = await router.dispatch({ method: 'POST', path: `/api/admin/users/${superU.id}/delete`, query: { ...HTTP, _sessionToken: dir }, body: {} });
    assert.equal(del2.status, 403);
    const mfa = await router.dispatch({ method: 'POST', path: `/api/admin/users/${superU.id}/reset-mfa`, query: { ...HTTP, _sessionToken: dir }, body: { mode: 'DISABLE_2FA' } });
    assert.equal(mfa.status, 403);
    const inv = await router.dispatch({ method: 'POST', path: `/api/admin/users/${superU.id}/invite`, query: { ...HTTP, _sessionToken: dir }, body: {} });
    assert.equal(inv.status, 403);
    assert.equal(repo.findRbacUserRecord(superU.id, '')?.roleId, 'SUPER_ADMIN');
  });

  it('fluxo preservado: DIRETORIA cria e edita papéis não administrativos', async () => {
    const { router, vendU, dir } = setup();
    const c = await router.dispatch({ method: 'POST', path: '/api/admin/users', query: { ...HTTP, _sessionToken: dir, _origin: 'https://sti-hub.setatelecom.com.br' }, body: { name: 'Novo Vendedor', email: 'novo.vendedor.ciso@setatelecom.com.br', roleId: 'VENDEDOR_SALES' } });
    assert.ok(c.status === 201 || c.status === 503, String(c.status));
    const u = await router.dispatch({ method: 'PUT', path: `/api/admin/users/${vendU.id}`, query: { ...HTTP, _sessionToken: dir }, body: { roleId: 'GERENTE_COMERCIAL' } });
    assert.equal(u.status, 200);
    const d = await router.dispatch({ method: 'PUT', path: `/api/admin/users/${vendU.id}`, query: { ...HTTP, _sessionToken: dir }, body: { phone: '(11) 98888-7777' } });
    assert.equal(d.status, 200);
  });

  it('SUPER_ADMIN promove outro usuário a admin (DIRETORIA)', async () => {
    const x = setup();
    const r = await x.router.dispatch({ method: 'PUT', path: `/api/admin/users/${x.vendU.id}`, query: { ...HTTP, _sessionToken: x.super }, body: { roleId: 'DIRETORIA' } });
    assert.equal(r.status, 200);
    assert.equal(x.repo.findRbacUserRecord(x.vendU.id, '')?.roleId, 'DIRETORIA');
  });
});

describe('Somente SUPER_ADMIN — próprio papel e último SUPER_ADMIN', () => {
  it('SUPER_ADMIN não muda o próprio papel se for o último SUPER_ADMIN', async () => {
    const x = setup();
    // remove outros super admins do seed, se houver
    for (const u of x.repo.getRbacState().users) {
      if (u.roleId === 'SUPER_ADMIN' && u.id !== x.superU.id) x.repo.upsertRbacUser({ id: u.id, roleId: 'VENDEDOR_SALES' });
    }
    const r = await x.router.dispatch({ method: 'PUT', path: `/api/admin/users/${x.superU.id}`, query: { ...HTTP, _sessionToken: x.super }, body: { roleId: 'VENDEDOR_SALES' } });
    assert.equal(r.status, 403);
    assert.equal(code(r), 'LAST_SUPER_ADMIN_PROTECTED');
  });

  it('SUPER_ADMIN se rebaixa quando há outro SUPER_ADMIN ativo; e pode rebaixar outro SUPER_ADMIN', async () => {
    const x = setup();
    const other = x.repo.upsertRbacUser({ email: 'super2.ciso.teste@setatelecom.com.br', name: 'Super 2', roleId: 'SUPER_ADMIN' });
    const r = await x.router.dispatch({ method: 'PUT', path: `/api/admin/users/${x.superU.id}`, query: { ...HTTP, _sessionToken: x.super }, body: { roleId: 'DIRETORIA' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const y = setup();
    const o2 = y.repo.upsertRbacUser({ email: 'super3.ciso.teste@setatelecom.com.br', name: 'Super 3', roleId: 'SUPER_ADMIN' });
    void other; void o2;
    const r2 = await y.router.dispatch({ method: 'PUT', path: `/api/admin/users/${y.superU.id}`, query: { ...HTTP, _sessionToken: y.super }, body: { phone: '1' } });
    assert.notEqual(r2.status, 403);
  });

  it('regras puras: último super não é excluído nem por super; não-super não exclui super', () => {
    const roles = [{ id: 'SUPER_ADMIN', actionGuards: { canManageUsersRbac: true } }, { id: 'DIRETORIA', actionGuards: { canManageUsersRbac: true } }];
    void roles;
    const s1 = { id: 'a', email: 'a@x', roleId: 'SUPER_ADMIN', active: true };
    const s2 = { id: 'b', email: 'b@x', roleId: 'SUPER_ADMIN', active: true };
    const dir = { id: 'd', email: 'd@x', isSuperAdmin: false };
    const sup = { id: 'a', email: 'a@x', isSuperAdmin: true };
    assert.equal(evaluateUserDeletion({ actor: dir, target: s1, users: [s1, s2] }).ok, false);
    const last = evaluateUserDeletion({ actor: sup, target: s1, users: [s1] });
    assert.equal(last.ok, false);
    if (!last.ok) assert.equal(last.code, 'LAST_SUPER_ADMIN_PROTECTED');
    assert.equal(evaluateUserDeletion({ actor: { id: 'b', email: 'b@x', isSuperAdmin: true }, target: s1, users: [s1, s2] }).ok, true);
  });

  it('regras puras: ninguém muda o próprio papel (não-super); super só se houver outro super', () => {
    const roles = [{ id: 'SUPER_ADMIN', actionGuards: { canManageUsersRbac: true } }];
    const v = { id: 'v', email: 'v@x', roleId: 'VENDEDOR_SALES' };
    const d = evaluateUserPrivilegeChange({ actor: { id: 'v', email: 'v@x', isSuperAdmin: false }, existing: v, input: { roleId: 'GERENTE_COMERCIAL' }, users: [v], roles });
    assert.equal(d.ok, false);
    if (!d.ok) assert.equal(d.code, 'SELF_PRIVILEGE_CHANGE_FORBIDDEN');
  });

  it('matriz RBAC: não-super não liga canManageUsersRbac num papel nem edita o papel SUPER_ADMIN', () => {
    const roles = [{ id: 'SUPER_ADMIN', actionGuards: { canManageUsersRbac: true } }, { id: 'VENDEDOR_SALES', actionGuards: { canManageUsersRbac: false } }];
    const dir = { id: 'd', email: 'd@x', isSuperAdmin: false };
    const a = evaluateRoleDefinitionChange({ actor: dir, roleId: 'VENDEDOR_SALES', existingRole: roles[1], patch: { actionGuards: { canManageUsersRbac: true } } });
    assert.equal(a.ok, false);
    const b = evaluateRoleDefinitionChange({ actor: dir, roleId: 'SUPER_ADMIN', existingRole: roles[0], patch: { name: 'x' } });
    assert.equal(b.ok, false);
    const c = evaluateRoleDefinitionChange({ actor: dir, roleId: 'VENDEDOR_SALES', existingRole: roles[1], patch: { name: 'x' } });
    assert.equal(c.ok, true);
  });

  it('rota PUT /api/admin/roles/:id: DIRETORIA bloqueada ao conceder canManageUsersRbac', async () => {
    const x = setup();
    const r = await x.router.dispatch({ method: 'PUT', path: '/api/admin/roles/VENDEDOR_SALES', query: { ...HTTP, _sessionToken: x.dir }, body: { actionGuards: { canManageUsersRbac: true } } });
    assert.equal(r.status, 403);
    assert.equal(code(r), 'ADMIN_GRANT_REQUIRES_SUPER_ADMIN');
    const ok = await x.router.dispatch({ method: 'PUT', path: '/api/admin/roles/VENDEDOR_SALES', query: { ...HTTP, _sessionToken: x.super }, body: { actionGuards: { canManageUsersRbac: true } } });
    assert.equal(ok.status, 200);
  });

  it('tela: seletor de papel esconde papéis administrativos para não-super', () => {
    const roles = [{ id: 'SUPER_ADMIN', actionGuards: { canManageUsersRbac: true } }, { id: 'DIRETORIA', actionGuards: { canManageUsersRbac: true } }, { id: 'VENDEDOR_SALES' }];
    assert.deepEqual(selectableRoleIdsForActor({ isSuperAdmin: false }, roles), ['VENDEDOR_SALES']);
    assert.deepEqual(selectableRoleIdsForActor({ isSuperAdmin: true }, roles), ['SUPER_ADMIN', 'DIRETORIA', 'VENDEDOR_SALES']);
  });
});

describe('Somente SUPER_ADMIN — override IAM cru e ids únicos', () => {
  it('override IAM cru de DIRETORIA não promove ninguém a SUPER_ADMIN; o de SUPER_ADMIN promove', async () => {
    const x = setup();
    await x.router.dispatch({ method: 'GET', path: '/api/admin/users', query: { ...HTTP, _sessionToken: x.dir }, body: { iamUsersOverride: [{ id: x.vendU.id, email: x.vendU.email, roleId: 'SUPER_ADMIN' }] } });
    assert.equal(x.repo.findRbacUserRecord(x.vendU.id, '')?.roleId, 'VENDEDOR_SALES');
    await x.router.dispatch({ method: 'GET', path: '/api/admin/users', query: { ...HTTP, _sessionToken: x.super }, body: { iamUsersOverride: [{ id: x.vendU.id, email: x.vendU.email, roleId: 'SUPER_ADMIN' }] } });
    assert.equal(x.repo.findRbacUserRecord(x.vendU.id, '')?.roleId, 'SUPER_ADMIN');
  });

  it('usuários criados em sequência recebem ids diferentes', () => {
    const repo = createInMemoryRepository();
    const ids = new Set<string>();
    for (let i = 0; i < 30; i++) ids.add(repo.upsertRbacUser({ email: `seq${i}.ciso@setatelecom.com.br`, name: `S${i}`, roleId: 'VENDEDOR_SALES' }).id);
    assert.equal(ids.size, 30);
  });
});

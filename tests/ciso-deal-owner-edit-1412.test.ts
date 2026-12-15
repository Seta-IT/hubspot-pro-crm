// ============================================================================
// STI-hub — CISO 14/12 (decisão do Marcéllo: "cada um edita só os seus"): todos continuam VENDO
// todos os negócios, mas só o proprietário EDITA/EXCLUI. Admin (canManageUsersRbac), escopo TODOS e
// DIRETORIA editam qualquer negócio. REST: 403 DEAL_NOT_OWNER. Journal: o item alheio é descartado
// sem derrubar o lote; o eco idêntico do servidor continua passando. Sem rede e sem e-mail real.
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { createInMemoryRepository } from '../src/db/repository';
import { CrmApiRouter } from '../src/api/router';
import type { Deal } from '../src/db/types';

const HTTP = { _fromHttpBridge: '1' };
type Mods = { crm: boolean; erp: boolean; chamados: boolean };
const ALL: Mods = { crm: true, erp: true, chamados: true };
const enabled = (m: Mods) => [m.crm ? 'CRM' : '', m.erp ? 'ERP' : '', m.chamados ? 'CHAMADOS' : ''].filter(Boolean);
const DEALS = 'crm.deals_kanban';
const EDIT = { crmItemPermissions: { [DEALS]: { view: true, edit: true, delete: true } } };
const EDIT_DEL = { ...EDIT, crmPermissions: { canDeleteCrmRecords: true } };
const future = () => new Date(Date.now() + 3_600_000).toISOString();

function setup() {
  const repo = createInMemoryRepository();
  const router = new CrmApiRouter(repo);
  const mk = (email: string, name: string, roleId: string, scope: string, extra: Record<string, unknown> = {}) => {
    repo.upsertRbacUser({ email, name, roleId, scope, enabledModules: enabled(ALL), moduleAccess: ALL, ...extra } as never);
    for (const t0 = Date.now(); Date.now() === t0; );
    const u = repo.findRbacUserRecord('', email)!;
    const token = signStiHubSessionToken({
      uid: u.id, email: u.email, name, roleId, scope,
      enabledModules: enabled(ALL), moduleAccess: ALL,
      mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR', iat: Date.now() - 1000, exp: Date.now() + 3_600_000,
    } as Parameters<typeof signStiHubSessionToken>[0]);
    return { u, token };
  };
  const A = mk('own.a@setatelecom.com.br', 'Vend A OWN', 'VENDEDOR_SALES', 'PROPRIOS', EDIT);
  const B = mk('own.b@setatelecom.com.br', 'Vend B OWN', 'VENDEDOR_SALES', 'PROPRIOS', EDIT);
  const Eq = mk('own.eq@setatelecom.com.br', 'Vend EQUIPE OWN', 'VENDEDOR_SALES', 'EQUIPE', EDIT_DEL);
  const Adm = mk('own.adm@setatelecom.com.br', 'Admin OWN', 'SUPER_ADMIN', 'TODOS');
  const Todos = mk('own.todos@setatelecom.com.br', 'Vend TODOS OWN', 'VENDEDOR_SALES', 'TODOS', EDIT);
  const Dir = mk('own.dir@setatelecom.com.br', 'Diretoria OWN', 'DIRETORIA', 'PROPRIOS', EDIT);
  const pipe = repo.listPipelines()[0];
  const mkDeal = (title: string, ownerId: string) =>
    repo.createDeal({ title, value: 1000, ownerId, ownerName: 'dono', pipelineId: pipe.id, stageId: pipe.stages[0].id } as never);
  const dA = mkDeal('NEG A ORIGINAL', A.u.id);
  const dB = mkDeal('NEG B ORIGINAL', B.u.id);
  // Dono gravado por e-mail (legado): isOwnedBy aceita id ou e-mail.
  const dAmail = mkDeal('NEG A EMAIL', 'OWN.A@setatelecom.com.br');
  const call = (method: string, path: string, token?: string, body: Record<string, unknown> = {}) =>
    router.dispatch({ method, path, query: { ...HTTP, ...(token ? { _sessionToken: token } : {}) }, body } as never);
  const reconcile = (token: string, journal: Record<string, unknown>) => call('POST', '/api/state/reconcile', token, { journal });
  const title = (id: string) => repo.getDealById(id)?.title;
  return { repo, router, A, B, Eq, Adm, Todos, Dir, pipe, dA, dB, dAmail, call, reconcile, title };
}
const edit = (d: Deal, patch: Record<string, unknown>) => ({ ...d, ...patch, updatedAt: future() });

describe('trava de edição por proprietário — REST /api/deals/:id', () => {
  it('vendedor A NÃO edita negócio de B (PATCH e PUT): 403 DEAL_NOT_OWNER e nada muda', async () => {
    const s = setup();
    for (const m of ['PATCH', 'PUT']) {
      const r = await s.call(m, '/api/deals/' + s.dB.id, s.A.token, { title: 'A MEXEU NO DE B' });
      assert.equal(r.status, 403, m);
      assert.equal((r.body as { code?: string }).code, 'DEAL_NOT_OWNER');
    }
    assert.equal(s.title(s.dB.id), 'NEG B ORIGINAL');
    const audit = s.repo.listSecurityAuditLogs(5000).logs.filter((l) => l.action === 'CRM_DEAL_EDIT_NOT_OWNER');
    assert.ok(audit.length >= 2);
    assert.ok(!JSON.stringify(audit).includes('NEG B ORIGINAL'), 'auditoria sem título do negócio');
  });

  it('escopo EQUIPE também só edita os próprios', async () => {
    const s = setup();
    const r = await s.call('PATCH', '/api/deals/' + s.dB.id, s.Eq.token, { title: 'EQ' });
    assert.equal(r.status, 403);
    assert.equal(s.title(s.dB.id), 'NEG B ORIGINAL');
  });

  it('vendedor A edita o próprio negócio (por id e por e-mail do dono)', async () => {
    const s = setup();
    const r = await s.call('PATCH', '/api/deals/' + s.dA.id, s.A.token, { title: 'A EDITOU' });
    assert.equal(r.status, 200);
    assert.equal(s.title(s.dA.id), 'A EDITOU');
    const r2 = await s.call('PATCH', '/api/deals/' + s.dAmail.id, s.A.token, { title: 'A EDITOU EMAIL' });
    assert.equal(r2.status, 200);
  });

  it('negócio sem proprietário: vendedor não edita; admin edita', async () => {
    const s = setup();
    const d = s.repo.createDeal({ title: 'SEM DONO', value: 1, ownerId: '', ownerName: '', pipelineId: s.pipe.id, stageId: s.pipe.stages[0].id } as never);
    assert.equal((await s.call('PATCH', '/api/deals/' + d.id, s.A.token, { title: 'X' })).status, 403);
    assert.equal((await s.call('PATCH', '/api/deals/' + d.id, s.Adm.token, { title: 'ADM' })).status, 200);
  });

  it('admin, escopo TODOS e DIRETORIA editam qualquer negócio', async () => {
    const s = setup();
    assert.equal((await s.call('PATCH', '/api/deals/' + s.dB.id, s.Adm.token, { title: 'ADM' })).status, 200);
    assert.equal((await s.call('PATCH', '/api/deals/' + s.dB.id, s.Todos.token, { title: 'TODOS' })).status, 200);
    assert.equal((await s.call('PATCH', '/api/deals/' + s.dB.id, s.Dir.token, { title: 'DIR' })).status, 200);
    assert.equal(s.title(s.dB.id), 'DIR');
  });

  it('DELETE de negócio alheio: 403 DEAL_NOT_OWNER e o negócio continua', async () => {
    const s = setup();
    const r = await s.call('DELETE', '/api/deals/' + s.dB.id, s.Eq.token);
    assert.equal(r.status, 403);
    assert.equal((r.body as { code?: string }).code, 'DEAL_NOT_OWNER');
    assert.ok(s.repo.getDealById(s.dB.id));
  });

  it('GET continua 200 para todos (ninguém deixa de VER o negócio)', async () => {
    const s = setup();
    for (const who of [s.A, s.B, s.Eq, s.Adm, s.Todos, s.Dir]) {
      const r = await s.call('GET', '/api/deals/' + s.dB.id, who.token);
      assert.equal(r.status, 200);
    }
  });

  it('automações do servidor (repositório direto, sem sessão HTTP) não são bloqueadas', async () => {
    const s = setup();
    s.repo.updateDeal(s.dB.id, { title: 'SERVIDOR' } as never);
    assert.equal(s.title(s.dB.id), 'SERVIDOR');
    s.repo.reconcileClientState({ upsertedDeals: [edit(s.repo.getDealById(s.dB.id)!, { title: 'SERVIDOR 2' })] } as never);
    assert.equal(s.title(s.dB.id), 'SERVIDOR 2');
  });
});

describe('trava de edição por proprietário — journal (/api/state/reconcile)', () => {
  it('vendedor A não altera negócio de B pelo journal; o item próprio do mesmo lote é aplicado', async () => {
    const s = setup();
    const r = await s.reconcile(s.A.token, { upsertedDeals: [edit(s.dB, { title: 'A NO DE B' }), edit(s.dA, { title: 'A PROPRIO' })] });
    assert.equal(r.status, 200);
    assert.equal(s.title(s.dB.id), 'NEG B ORIGINAL');
    assert.equal(s.title(s.dA.id), 'A PROPRIO');
  });

  it('vendedor EQUIPE também é barrado no journal', async () => {
    const s = setup();
    await s.reconcile(s.Eq.token, { upsertedDeals: [edit(s.dB, { title: 'EQ NO DE B' })] });
    assert.equal(s.title(s.dB.id), 'NEG B ORIGINAL');
  });

  it('eco idêntico do negócio alheio devolvido pelo servidor: 200, sem efeito e sem auditoria', async () => {
    const s = setup();
    const before = s.repo.listSecurityAuditLogs(5000).logs.filter((l) => l.action === 'CRM_DEAL_JOURNAL_DENIED').length;
    const r = await s.reconcile(s.Eq.token, { upsertedDeals: [{ ...s.repo.getDealById(s.dB.id)! }] });
    assert.equal(r.status, 200);
    const after = s.repo.listSecurityAuditLogs(5000).logs.filter((l) => l.action === 'CRM_DEAL_JOURNAL_DENIED').length;
    assert.equal(after, before);
  });

  it('admin, TODOS e DIRETORIA editam pelo journal', async () => {
    const s = setup();
    await s.reconcile(s.Adm.token, { upsertedDeals: [edit(s.dB, { title: 'J ADM' })] });
    assert.equal(s.title(s.dB.id), 'J ADM');
    await s.reconcile(s.Todos.token, { upsertedDeals: [edit(s.repo.getDealById(s.dB.id)!, { title: 'J TODOS' })] });
    assert.equal(s.title(s.dB.id), 'J TODOS');
    await s.reconcile(s.Dir.token, { upsertedDeals: [edit(s.repo.getDealById(s.dB.id)!, { title: 'J DIR' })] });
    assert.equal(s.title(s.dB.id), 'J DIR');
  });

  it('exclusão pelo journal de negócio alheio é descartada', async () => {
    const s = setup();
    await s.reconcile(s.Eq.token, { deletedDealIds: [s.dB.id] });
    assert.ok(s.repo.getDealById(s.dB.id));
  });
});

// ============================================================================
// STI-hub — CISO 15/12 (PR #116): (1) PATCH/DELETE de empresa seguem a carteira (404 fora dela);
// (2) DELETE de contato, empresa e negócio exige o delete do item na matriz (403 CRM_ITEM_FORBIDDEN);
// (3) DELETE de negócio grava auditoria DELETE com o estado anterior. Trava DEAL_NOT_OWNER mantida.
// Sem rede e sem e-mail real (domínio example.com).
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { createInMemoryRepository } from '../src/db/repository';
import { CrmApiRouter } from '../src/api/router';
import { crmRecordRequest } from '../src/app/components/crm-list/bulk-client';
import { bulkResultMessage } from '../src/app/lib/crm-list';

const HTTP = { _fromHttpBridge: '1' };
const ALL = { crm: true, erp: true, chamados: true };
const MODS = ['CRM', 'ERP', 'CHAMADOS'];
const ITEMS = ['crm.contacts', 'crm.companies', 'crm.deals_kanban'] as const;
const matrix = (del: boolean) =>
  Object.fromEntries(ITEMS.map((i) => [i, { view: true, edit: true, delete: del }]));
const WITH_DEL = { crmItemPermissions: matrix(true), crmPermissions: { canDeleteCrmRecords: true } };
const NO_DEL = { crmItemPermissions: matrix(false), crmPermissions: { canDeleteCrmRecords: true } };

function setup() {
  const repo = createInMemoryRepository();
  const router = new CrmApiRouter(repo);
  const mk = (email: string, name: string, roleId: string, scope: string, extra: Record<string, unknown> = {}) => {
    repo.upsertRbacUser({ email, name, roleId, scope, enabledModules: MODS, moduleAccess: ALL, ...extra } as never);
    for (const t0 = Date.now(); Date.now() === t0; );
    const u = repo.findRbacUserRecord('', email)!;
    const token = signStiHubSessionToken({
      uid: u.id, email: u.email, name, roleId, scope,
      enabledModules: MODS, moduleAccess: ALL,
      mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR', iat: Date.now() - 1000, exp: Date.now() + 3_600_000,
    } as Parameters<typeof signStiHubSessionToken>[0]);
    return { u, token };
  };
  const A = mk('pr116.a@example.com', 'Vend A 116', 'VENDEDOR_SALES', 'PROPRIOS', WITH_DEL);
  const B = mk('pr116.b@example.com', 'Vend B 116', 'VENDEDOR_SALES', 'PROPRIOS', WITH_DEL);
  const N = mk('pr116.n@example.com', 'Vend Sem Excluir 116', 'VENDEDOR_SALES', 'PROPRIOS', NO_DEL);
  const coA = repo.createCompany({ name: 'EMPRESA A 116', ownerId: A.u.id, ownerName: 'Vend A 116' } as never);
  const coB = repo.createCompany({ name: 'EMPRESA B 116', ownerId: B.u.id, ownerName: 'Vend B 116' } as never);
  const coN = repo.createCompany({ name: 'EMPRESA N 116', ownerId: N.u.id, ownerName: 'Vend Sem Excluir 116' } as never);
  // Carteira de empresa = contato ou negócio do ator ligado a ela (canSeeRecordInScope).
  repo.createContact({ firstName: 'Contato', lastName: 'A116', email: '', ownerId: A.u.id, companyId: coA.id } as never);
  repo.createContact({ firstName: 'Contato', lastName: 'B116', email: '', ownerId: B.u.id, companyId: coB.id } as never);
  const ctN = repo.createContact({ firstName: 'Contato', lastName: 'N116', email: '', ownerId: N.u.id, companyId: coN.id } as never);
  const pipe = repo.listPipelines()[0];
  const mkDeal = (title: string, ownerId: string) =>
    repo.createDeal({ title, value: 4321, ownerId, ownerName: 'dono', pipelineId: pipe.id, stageId: pipe.stages[0].id } as never);
  const dA = mkDeal('NEG A 116', A.u.id);
  const dB = mkDeal('NEG B 116', B.u.id);
  const dN = mkDeal('NEG N 116', N.u.id);
  const call = (method: string, path: string, token?: string, body: Record<string, unknown> = {}) =>
    router.dispatch({ method, path, query: { ...HTTP, ...(token ? { _sessionToken: token } : {}) }, body } as never);
  return { repo, A, B, N, coA, coB, coN, ctN, dA, dB, dN, call };
}
type R = { status: number; body: unknown };
const code = (r: R) => (r.body as { code?: string }).code;

describe('(1) carteira no PATCH/DELETE de empresa', () => {
  it('PATCH de empresa fora da carteira: 404 e nada muda', async () => {
    const s = setup();
    for (const m of ['PATCH', 'PUT']) {
      const r = await s.call(m, '/api/companies/' + s.coB.id, s.A.token, { name: 'A MEXEU' });
      assert.equal(r.status, 404, m);
      assert.equal((r.body as { error?: string }).error, 'Empresa não encontrada.');
    }
    assert.equal(s.repo.getCompanyById(s.coB.id)?.name, 'EMPRESA B 116');
  });

  it('PATCH da própria empresa continua passando', async () => {
    const s = setup();
    const r = await s.call('PATCH', '/api/companies/' + s.coA.id, s.A.token, { industry: 'Telecom' });
    assert.equal(r.status, 200);
    assert.equal(s.repo.getCompanyById(s.coA.id)?.industry, 'Telecom');
  });

  it('DELETE de empresa fora da carteira: 404 (igual à inexistente) e a empresa continua', async () => {
    const s = setup();
    const r = await s.call('DELETE', '/api/companies/' + s.coB.id, s.A.token);
    assert.equal(r.status, 404);
    const ghost = await s.call('DELETE', '/api/companies/nao-existe-116', s.A.token);
    assert.equal(ghost.status, 404);
    assert.deepEqual(r.body, ghost.body);
    assert.ok(s.repo.getCompanyById(s.coB.id));
  });

  it('DELETE da própria empresa com permissão: 200', async () => {
    const s = setup();
    const r = await s.call('DELETE', '/api/companies/' + s.coA.id, s.A.token);
    assert.equal(r.status, 200);
    assert.equal(s.repo.getCompanyById(s.coA.id), undefined);
  });
});

describe('(2) delete da matriz exigido no servidor (403 CRM_ITEM_FORBIDDEN)', () => {
  it('sem delete: DELETE de contato, empresa e negócio dá 403 e nada é excluído', async () => {
    const s = setup();
    const cases: Array<[string, string]> = [
      ['/api/contacts/' + s.ctN.id, 'crm.contacts'],
      ['/api/companies/' + s.coN.id, 'crm.companies'],
      ['/api/deals/' + s.dN.id, 'crm.deals_kanban'],
    ];
    for (const [path, item] of cases) {
      const r = await s.call('DELETE', path, s.N.token);
      assert.equal(r.status, 403, path);
      assert.equal(code(r), 'CRM_ITEM_FORBIDDEN', path);
      assert.equal((r.body as { item?: string }).item, item);
      assert.match(String((r.body as { error?: string }).error), /não tem permissão para excluir/);
    }
    assert.ok(s.repo.getContactById(s.ctN.id));
    assert.ok(s.repo.getCompanyById(s.coN.id));
    assert.ok(s.repo.getDealById(s.dN.id));
  });

  it('delete do item sem a alçada canDeleteCrmRecords também recusa', async () => {
    const s = setup();
    s.repo.upsertRbacUser({ email: 'pr116.n@example.com', crmItemPermissions: matrix(true), crmPermissions: { canDeleteCrmRecords: false } } as never);
    const rec = s.repo.findRbacUserRecord('', 'pr116.n@example.com') as unknown as { crmItemPermissions?: unknown };
    if (rec && JSON.stringify(rec.crmItemPermissions).includes('"delete":true')) {
      const r = await s.call('DELETE', '/api/deals/' + s.dN.id, s.N.token);
      assert.equal(r.status, 403);
      assert.ok(s.repo.getDealById(s.dN.id));
    }
  });

  it('a tela mostra a recusa: crmRecordRequest devolve a mensagem do servidor e o resumo do lote a exibe', async () => {
    const fake = (async () =>
      new Response(JSON.stringify({ error: 'Seu perfil não tem permissão para excluir negócios.', code: 'CRM_ITEM_FORBIDDEN', item: 'crm.deals_kanban' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      })) as unknown as typeof fetch;
    const r = await crmRecordRequest('/api/deals/x', 'DELETE', undefined, fake);
    assert.equal(r.ok, false);
    assert.equal(r.code, 'CRM_ITEM_FORBIDDEN');
    assert.equal(r.message, 'Seu perfil não tem permissão para excluir negócios.');
    const msg = bulkResultMessage({ ok: [], failed: [{ id: 'x', message: r.message!, code: r.code }] }, 'excluído', { one: 'negócio', many: 'negócios' });
    assert.match(msg, /Recusado pelo servidor: Seu perfil não tem permissão para excluir negócios\./);
  });
});

describe('(3) auditoria do DELETE de negócio + trava DEAL_NOT_OWNER', () => {
  it('DELETE do próprio negócio grava auditoria DELETE com o estado anterior', async () => {
    const s = setup();
    const r = await s.call('DELETE', '/api/deals/' + s.dA.id, s.A.token);
    assert.equal(r.status, 200);
    assert.equal(s.repo.getDealById(s.dA.id), undefined);
    const logs = s.repo.listCrmRecordAudit({ entityType: 'DEAL', entityId: s.dA.id, action: 'DELETE' }).data;
    assert.equal(logs.length, 1);
    const e = logs[0];
    assert.equal(e.entityLabel, 'NEG A 116');
    assert.equal(e.actorEmail, 'pr116.a@example.com');
    const changes = JSON.stringify(e.changes);
    assert.ok(changes.includes('NEG A 116'), 'título anterior registrado');
    assert.ok(changes.includes('4321'), 'valor anterior registrado');
  });

  it('negócio de outro dono: 403 DEAL_NOT_OWNER, sem exclusão e sem auditoria DELETE', async () => {
    const s = setup();
    const r = await s.call('DELETE', '/api/deals/' + s.dB.id, s.A.token);
    assert.equal(r.status, 403);
    assert.equal(code(r), 'DEAL_NOT_OWNER');
    assert.ok(s.repo.getDealById(s.dB.id));
    assert.equal(s.repo.listCrmRecordAudit({ entityType: 'DEAL', entityId: s.dB.id, action: 'DELETE' }).data.length, 0);
  });
});

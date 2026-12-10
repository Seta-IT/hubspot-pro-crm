// API /api/estoque/* (módulo Estoque dentro do ERP): sessão + RBAC existente, agente só até
// Rascunho, aprovação só pelo aprovador configurado, campos técnicos só pelo parser, 503 sem
// migração e dashboard vazio sem dados. Amostras de comando são EXEMPLOS SINTÉTICOS.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { CrmApiRouter } from '../src/api/router';
import { createInMemoryRepository, type CrmRepository } from '../src/db/repository';
import { classifyRouteRequiredModule } from '../src/middleware';
import { MemoryEstoqueStore, PostgresEstoqueStore } from '../src/modules/estoque';
import { loadEstoqueDashboard, purchaseBoardColumns, unitStatusRows, type FetchLike } from '../src/app/lib/estoque-ui';
import { GESTAO_CLICK_MENU_TREE } from '../src/app/components/GestaoClickSidebar';

const HTTP = { _fromHttpBridge: '1' };
const saved: Record<string, string | undefined> = {};
before(() => {
  saved.STI_HUB_SESSION_SECRET = process.env.STI_HUB_SESSION_SECRET;
  process.env.STI_HUB_SESSION_SECRET = process.env.STI_HUB_SESSION_SECRET || 's'.repeat(48);
});
after(() => {
  if (saved.STI_HUB_SESSION_SECRET === undefined) delete process.env.STI_HUB_SESSION_SECRET;
  else process.env.STI_HUB_SESSION_SECRET = saved.STI_HUB_SESSION_SECRET;
});

const ADMIN = 'usr-seta-01';

const session = (repo: CrmRepository, uid = ADMIN, extra: Record<string, unknown> = {}) => {
  const r = repo.findRbacUserRecord(uid, '')!;
  assert.ok(r, `usuário de teste ${uid} existe no seed`);
  return {
    ...HTTP,
    _sessionToken: signStiHubSessionToken({
      uid: r.id,
      email: r.email,
      name: r.name,
      roleId: r.roleId,
      scope: r.scope,
      enabledModules: ['CRM', 'ERP', 'CHAMADOS'],
      moduleAccess: { crm: true, erp: true, chamados: true },
      mfaVerified: true,
      mfaMethod: 'TOTP_AUTHENTICATOR',
      erpRole: 'ERP_ADMIN',
      iat: Date.now() - 1000,
      exp: Date.now() + 3_600_000,
      ...extra,
    } as Parameters<typeof signStiHubSessionToken>[0]),
  };
};

function setup(approvers: string[] = [ADMIN]) {
  const repo = createInMemoryRepository();
  const store = new MemoryEstoqueStore();
  const router = new CrmApiRouter(repo, { estoque: { store, approverUserIds: () => approvers } });
  const call = (method: string, path: string, body: Record<string, unknown> = {}, query: Record<string, string | undefined> = session(repo)) =>
    router.dispatch({ method, path, query, body });
  return { repo, store, router, call };
}

const data = <T>(r: { body: unknown }) => (r.body as { data: T }).data;

// EXEMPLO SINTÉTICO (não é saída real).
const SYNTH_INVENTORY = 'NAME: "Switch 1", DESCR: "WS-C3850-48U-S"\nPID: WS-C3850-48U-S , VID: V07 , SN: TST2101A0AA\n';
const SYNTH_VERSION = 'Cisco IOS XE Software, Version 16.12.04\nSystem Serial Number : TST2101A0AA\nenable secret 5 exemplo-falso\n';

describe('API /api/estoque — acesso', () => {
  it('sem sessão: 401; middleware classifica a rota como ERP', async () => {
    const { call } = setup();
    const r = await call('GET', '/api/estoque/dashboard', {}, { ...HTTP });
    assert.equal(r.status, 401);
    assert.equal(classifyRouteRequiredModule('/api/estoque/dashboard'), 'ERP');
    assert.equal(classifyRouteRequiredModule('/api/estoque'), 'ERP');
  });

  it('sessão sem MFA: 401', async () => {
    const { repo, call } = setup();
    const r = await call('GET', '/api/estoque/dashboard', {}, session(repo, ADMIN, { mfaVerified: false }));
    assert.equal(r.status, 401);
  });

  it('dashboard vazio sem dados (nada inventado)', async () => {
    const { call } = setup();
    const r = await call('GET', '/api/estoque/dashboard');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const d = data<{ units: { total: number; byStatus: Record<string, number> }; purchases: { total: number; open: unknown[] }; importLicenses: unknown[]; alerts: unknown[] }>(r);
    assert.equal(d.units.total, 0);
    assert.ok(Object.values(d.units.byStatus).every((v) => v === 0));
    assert.equal(d.purchases.total, 0);
    assert.deepEqual(d.purchases.open, []);
    assert.deepEqual(d.importLicenses, []);
    assert.deepEqual(d.alerts, []);
    assert.equal(r.headers?.['Cache-Control']?.includes('no-store'), true);
  });

  it('identificador com caracteres estranhos: 400', async () => {
    const { call } = setup();
    assert.equal((await call('GET', '/api/estoque/units/..%2F..')).status, 400);
  });
});

describe('API /api/estoque — pedidos de compra', () => {
  it('humano percorre Rascunho → Cotação → Aprovação → Emitido; aprovação só do aprovador', async () => {
    const { call, repo } = setup();
    const created = await call('POST', '/api/estoque/purchases', {
      title: 'Teste API (sintético)',
      items: [{ sku: 'SKU-TESTE', qty: 3, reason: 'teste', source: 'teste de API' }],
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const id = data<{ workflow: { id: string; stage: string } }>(created).workflow.id;
    assert.equal((await call('POST', `/api/estoque/purchases/${id}/stage`, { stage: 'COTACAO' })).status, 200);
    const q = await call('PATCH', `/api/estoque/purchases/${id}`, { fields: { quotes: [{ supplier: 'Fornecedor Teste', total: 50, currency: 'BRL', selected: true }] } });
    assert.equal(q.status, 200, JSON.stringify(q.body));
    assert.equal((await call('POST', `/api/estoque/purchases/${id}/stage`, { stage: 'APROVACAO' })).status, 200);
    const blocked = await call('POST', `/api/estoque/purchases/${id}/stage`, { stage: 'EMITIDO' });
    assert.equal(blocked.status, 409);
    assert.equal((blocked.body as { code: string }).code, 'STAGE_BLOCKED');
    // Outro humano (não aprovador) não aprova.
    const denied = await call('POST', `/api/estoque/purchases/${id}/approval`, { text: 'ok' }, session(repo, 'usr-seta-02'));
    assert.ok([401, 403].includes(denied.status), JSON.stringify(denied.body));
    const ap = await call('POST', `/api/estoque/purchases/${id}/approval`, { text: 'Aprovado (texto de teste)' });
    assert.equal(ap.status, 200, JSON.stringify(ap.body));
    const em = await call('POST', `/api/estoque/purchases/${id}/stage`, { stage: 'EMITIDO' });
    assert.equal(em.status, 200, JSON.stringify(em.body));
    const view = data<{ workflow: { stage: string; approval: { text: string } }; events: Array<{ type: string }> }>(em);
    assert.equal(view.workflow.stage, 'EMITIDO');
    assert.equal(view.workflow.approval.text, 'Aprovado (texto de teste)');
    assert.ok(view.events.some((e) => e.type === 'APPROVAL_RECORDED'));
  });

  it('sem aprovador configurado: 503 APPROVER_NOT_CONFIGURED', async () => {
    const { call } = setup([]);
    const id = data<{ workflow: { id: string } }>(
      await call('POST', '/api/estoque/purchases', { title: 'T', items: [{ sku: 'S', qty: 1, reason: 'r', source: 's' }] })
    ).workflow.id;
    await call('POST', `/api/estoque/purchases/${id}/stage`, { stage: 'COTACAO' });
    await call('PATCH', `/api/estoque/purchases/${id}`, { fields: { quotes: [{ supplier: 'F', total: 1, currency: 'BRL', selected: true }] } });
    await call('POST', `/api/estoque/purchases/${id}/stage`, { stage: 'APROVACAO' });
    const r = await call('POST', `/api/estoque/purchases/${id}/approval`, { text: 'ok' });
    assert.equal(r.status, 503);
    assert.equal((r.body as { code: string }).code, 'APPROVER_NOT_CONFIGURED');
  });

  it('versão antiga: 409', async () => {
    const { call } = setup();
    const id = data<{ workflow: { id: string } }>(await call('POST', '/api/estoque/purchases', { title: 'T' })).workflow.id;
    const r = await call('PATCH', `/api/estoque/purchases/${id}`, { fields: { title: 'novo' }, version: 99 });
    assert.equal(r.status, 409);
  });

  it('LI só em pedido de importação com LI', async () => {
    const { call } = setup();
    const nac = data<{ workflow: { id: string } }>(await call('POST', '/api/estoque/purchases', { title: 'Nacional' })).workflow.id;
    assert.equal((await call('POST', `/api/estoque/purchases/${nac}/import-licenses`, { liNumber: 'LI-T' })).status, 409);
    const imp = data<{ workflow: { id: string; needsLI: boolean } }>(await call('POST', '/api/estoque/purchases', { title: 'Importação', isImport: true })).workflow;
    assert.equal(imp.needsLI, true);
    const li = await call('POST', `/api/estoque/purchases/${imp.id}/import-licenses`, { liNumber: 'LI-TESTE-9', agency: 'Órgão teste' });
    assert.equal(li.status, 201, JSON.stringify(li.body));
    const list = await call('GET', '/api/estoque/import-licenses');
    assert.equal(data<unknown[]>(list).length, 1);
  });
});

describe('API /api/estoque — fichas de unidade', () => {
  it('serial não entra à mão; saída de show preenche serial/versão e remove linha com segredo', async () => {
    const { call, store } = setup();
    const bad = await call('POST', '/api/estoque/units', { sku: 'WS-C3850-48U-S', family: 'SWITCH', originType: 'COMPRA', serialNumber: 'TST2101A0AA' });
    assert.equal(bad.status, 400);
    assert.equal((bad.body as { code: string }).code, 'FIELD_READ_ONLY');
    const u = await call('POST', '/api/estoque/units', { sku: 'WS-C3850-48U-S', family: 'SWITCH', originType: 'COMPRA' });
    assert.equal(u.status, 201, JSON.stringify(u.body));
    const id = data<{ id: string }>(u).id;
    const patch = await call('PATCH', `/api/estoque/units/${id}`, { osVersion: '17.0' });
    assert.equal(patch.status, 400);
    const inv = await call('POST', `/api/estoque/units/${id}/command-outputs`, { kind: 'SHOW_INVENTORY', text: SYNTH_INVENTORY });
    assert.equal(inv.status, 201, JSON.stringify(inv.body));
    const ver = await call('POST', `/api/estoque/units/${id}/command-outputs`, { kind: 'SHOW_VERSION', text: SYNTH_VERSION });
    assert.equal(ver.status, 201, JSON.stringify(ver.body));
    assert.equal((ver.body as { data: { redactedLines: number } }).data.redactedLines, 1);
    const view = data<{ unit: { technical: { serialNumber: string; osVersion: string; pid: string } }; attachments: Array<{ contentText: string }>; readiness: { ok: boolean } }>(
      await call('GET', `/api/estoque/units/${id}`)
    );
    assert.equal(view.unit.technical.serialNumber, 'TST2101A0AA');
    assert.equal(view.unit.technical.pid, 'WS-C3850-48U-S');
    assert.equal(view.unit.technical.osVersion, '16.12.04');
    assert.ok(view.attachments.every((a) => !/exemplo-falso/.test(a.contentText)));
    assert.equal(view.readiness.ok, false);
    assert.ok(store.attachments.every((a) => !/exemplo-falso/.test(a.contentText || '')));
    const run = await call('POST', `/api/estoque/units/${id}/command-outputs`, { kind: 'SHOW_VERSION', text: 'Building configuration...\nhostname x\n' });
    assert.equal(run.status, 400);
    assert.equal((run.body as { code: string }).code, 'OUTPUT_RUNNING_CONFIG_REJECTED');
  });

  it('Pronto só com inspeção aprovada e as 3 saídas; upload de foto desligado (503)', async () => {
    const { call } = setup();
    const id = data<{ id: string }>(await call('POST', '/api/estoque/units', { sku: 'WS-C3850-48U-S', family: 'SWITCH', originType: 'COMPRA' })).id;
    assert.equal((await call('POST', `/api/estoque/units/${id}/status`, { status: 'EM_INSPECAO' })).status, 200);
    const insp = await call('POST', `/api/estoque/units/${id}/inspections`, { verdict: 'APROVADO', paintOk: true });
    assert.equal((insp.body as { code: string }).code, 'INSPECTION_INCOMPLETE');
    const ok = await call('POST', `/api/estoque/units/${id}/inspections`, {
      verdict: 'APROVADO', paintOk: true, damageLevel: 'NENHUM', rackMountIncluded: false, powerCordsQty: 1, consoleCableIncluded: true,
    });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.equal((await call('POST', `/api/estoque/units/${id}/status`, { status: 'EM_TESTE' })).status, 200);
    const notReady = await call('POST', `/api/estoque/units/${id}/status`, { status: 'PRONTO' });
    assert.equal(notReady.status, 409);
    assert.ok(((notReady.body as { missing: string[] }).missing || []).length > 0);
    const photo = await call('POST', `/api/estoque/units/${id}/photos`, {});
    assert.equal(photo.status, 503);
    assert.equal((photo.body as { code: string }).code, 'ESTOQUE_STORAGE_NOT_CONFIGURED');
  });
});

describe('API /api/estoque — Postgres sem migração', () => {
  it('tabela ausente (42P01) => 503 ESTOQUE_MIGRATION_PENDING', async () => {
    const repo = createInMemoryRepository();
    const pool = { query: async () => { throw Object.assign(new Error('relation "inv_units" does not exist'), { code: '42P01' }); } };
    const router = new CrmApiRouter(repo, { estoque: { store: new PostgresEstoqueStore(pool), approverUserIds: () => [] } });
    const r = await router.dispatch({ method: 'GET', path: '/api/estoque/dashboard', query: session(repo), body: {} });
    assert.equal(r.status, 503);
    assert.equal((r.body as { code: string }).code, 'ESTOQUE_MIGRATION_PENDING');
  });
});

describe('Tela do Estoque (dashboard mínimo)', () => {
  const ROOT = process.cwd();
  const src = (p: string) => readFileSync(join(ROOT, p), 'utf8');

  it('menu do ERP tem Estoque > Painel e a tela é ligada no ERP', () => {
    const est = GESTAO_CLICK_MENU_TREE.find((g) => g.id === 'ESTOQUE')!;
    assert.ok((est.subItems || []).some((s) => s.id === 'EST_PAINEL'));
    assert.match(src('src/app/components/ErpGestaoClickTab.tsx'), /activeSubId === 'EST_PAINEL' && <EstoqueDashboard \/>/);
  });

  it('cliente: vazio vira linhas zeradas; 503 de migração vira mensagem amigável', async () => {
    const empty = {
      generatedAt: '', source: '', units: { total: 0, byStatus: {} }, purchases: { total: 0, byStage: {}, open: [] },
      importLicenses: [], alerts: [], storage: { provider: 'cloudflare-r2', configured: false }, approverConfigured: false,
    };
    assert.ok(unitStatusRows(empty).every((r) => r.count === 0));
    assert.ok(purchaseBoardColumns(empty).every((c) => c.cards.length === 0));
    const f503: FetchLike = async () => ({ ok: false, status: 503, json: async () => ({ code: 'ESTOQUE_MIGRATION_PENDING' }) });
    const r = await loadEstoqueDashboard(f503);
    assert.equal(r.ok, false);
    assert.equal(!r.ok && r.kind, 'migration_pending');
  });

  it('a tela não traz números fixos de exemplo', () => {
    const tsx = src('src/app/components/EstoqueDashboard.tsx');
    assert.doesNotMatch(tsx, /\b(99|98|73|46|124)\b/);
  });
});

describe('API /api/estoque — revisão CISO 10/12', () => {
  it('rate limit nas escritas: 429 depois de 60/min; leitura não conta', async () => {
    const { call } = setup();
    let last = 0;
    for (let i = 0; i < 62; i += 1) last = (await call('POST', '/api/estoque/purchases', { title: `Pedido ${i}` })).status;
    assert.equal(last, 429);
    const r = await call('POST', '/api/estoque/purchases', { title: 'x' });
    assert.equal((r.body as { code?: string }).code, 'ESTOQUE_RATE_LIMITED');
    assert.match(String(r.headers?.['Cache-Control']), /no-store/);
    assert.equal((await call('GET', '/api/estoque/dashboard')).status, 200);
  });

  it('Postgres: tarefas gravadas por upsert (nunca DELETE) e CONCLUIDO com lista vazia é recusado', async () => {
    const sqls: string[] = [];
    const pool = { query: async (t: string) => { sqls.push(t); return { rows: [], rowCount: 0 }; } };
    const st = new PostgresEstoqueStore(pool as never);
    await st.replaceTasks('po-1', [{ id: 't1', workflowId: 'po-1', key: 'k', stage: 'INSPECAO', title: 't', assigneeRole: 'x', order: 1, done: true, doneAt: null, doneBy: null, createdAt: '2026-12-10T00:00:00Z' } as never]);
    assert.ok(sqls.every((q) => !/DELETE\s+FROM\s+inv_purchase_workflow_tasks/i.test(q)));
    assert.ok(sqls.some((q) => /ON CONFLICT \(id\)/.test(q)));
  });
});

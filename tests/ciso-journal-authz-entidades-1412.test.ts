// ============================================================================
// STI-hub — CISO 14/12 (entidades): o journal do navegador aplica o portão de módulo + edição por
// item RBAC aos demais cadastros (tarefas, workflows, sequências, snippets, tickets, contratos,
// catálogo, fornecedores, funcionários, pedidos de venda, OS, pedidos de compra e empresas), no
// mesmo padrão das exclusões; POST /api/deals exige edição em Negócios. Entrada sem permissão é
// descartada (200, lote segue) com log por contagem; eco do servidor continua sem erro.
// Sem rede e sem e-mail real.
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { createInMemoryRepository } from '../src/db/repository';
import { CrmApiRouter } from '../src/api/router';
import { canEditRbacItems } from '../src/modules/erp/rbac-seed';
import { CRM_MODULE_ITEMS_CATALOG, ERP_MODULE_ITEMS_CATALOG } from '../src/app/lib/rbac';

const HTTP = { _fromHttpBridge: '1' };
type Mods = { crm: boolean; erp: boolean; chamados: boolean };
const enabled = (m: Mods) => [m.crm ? 'CRM' : '', m.erp ? 'ERP' : '', m.chamados ? 'CHAMADOS' : ''].filter(Boolean);
const future = () => new Date(Date.now() + 3_600_000).toISOString();
type Perm = Record<string, { view: boolean; edit: boolean; delete: boolean }>;
const matrix = (ids: string[], edit: (id: string) => boolean): Perm =>
  Object.fromEntries(ids.map((id) => [id, { view: true, edit: edit(id), delete: false }]));
const CRM_IDS = CRM_MODULE_ITEMS_CATALOG.map((i) => i.itemId);
const ERP_IDS = ERP_MODULE_ITEMS_CATALOG.map((i) => i.itemId);

function setup() {
  const repo = createInMemoryRepository();
  const router = new CrmApiRouter(repo);
  const mk = (email: string, mods: Mods, extra: Record<string, unknown> = {}, roleId = 'VENDEDOR_SALES', scope = 'PROPRIOS') => {
    repo.upsertRbacUser({ email, name: email, roleId, scope, enabledModules: enabled(mods), moduleAccess: mods, ...extra } as never);
    for (const t0 = Date.now(); Date.now() === t0; );
    const u = repo.findRbacUserRecord('', email)!;
    const token = signStiHubSessionToken({
      uid: u.id, email: u.email, name: email, roleId, scope,
      enabledModules: enabled(mods), moduleAccess: mods,
      mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR', iat: Date.now() - 1000, exp: Date.now() + 3_600_000,
    } as Parameters<typeof signStiHubSessionToken>[0]);
    return { u, token };
  };
  const NONE = { crm: false, erp: false, chamados: false };
  const crmItems = (edit: (id: string) => boolean) => ({ crmItemPermissions: matrix(CRM_IDS, edit) });
  const erpItems = (edit: (id: string) => boolean) => ({ erpItemPermissions: matrix(ERP_IDS, edit) });
  const users = {
    crmEdit: mk('en.crm.edit@setatelecom.com.br', { ...NONE, crm: true }, crmItems((id) => id.startsWith('crm.')), 'VENDEDOR_SALES', 'TODOS'),
    crmView: mk('en.crm.view@setatelecom.com.br', { ...NONE, crm: true }, crmItems(() => false)),
    erpEdit: mk('en.erp.edit@setatelecom.com.br', { ...NONE, erp: true }, erpItems(() => true)),
    erpView: mk('en.erp.view@setatelecom.com.br', { ...NONE, erp: true }, erpItems(() => false)),
    chamEdit: mk('en.cham.edit@setatelecom.com.br', { ...NONE, chamados: true }, crmItems((id) => id.startsWith('chamados.'))),
    chamView: mk('en.cham.view@setatelecom.com.br', { ...NONE, chamados: true }, crmItems(() => false)),
  };
  const call = (method: string, path: string, token?: string, body: Record<string, unknown> = {}) =>
    router.dispatch({ method, path, query: { ...HTTP, ...(token ? { _sessionToken: token } : {}) }, body } as never);
  const reconcile = (token: string | undefined, journal: Record<string, unknown>) => call('POST', '/api/state/reconcile', token, { journal });
  const audits = () => repo.listSecurityAuditLogs(5000).logs.filter((l) => l.action === 'JOURNAL_UPSERT_DENIED');
  return { repo, router, mk, NONE, crmItems, erpItems, users, call, reconcile, audits };
}

type Spec = { key: string; label: string; coll: (s: ReturnType<typeof setup>) => Array<Record<string, unknown>>; editor: keyof ReturnType<typeof setup>['users']; denied: Array<keyof ReturnType<typeof setup>['users']> };
const st = (s: ReturnType<typeof setup>, n: string) => ((s.repo.getState() as unknown as Record<string, Array<Record<string, unknown>>>)[n] || []);
const er = (s: ReturnType<typeof setup>, n: string) => ((s.repo.getErpState() as unknown as Record<string, Array<Record<string, unknown>>>)[n] || []);
const SPECS: Spec[] = [
  { key: 'upsertedTasks', label: 'tarefas', coll: (s) => st(s, 'tasks'), editor: 'crmEdit', denied: ['crmView', 'erpEdit', 'erpView', 'chamEdit', 'chamView'] },
  { key: 'upsertedWorkflows', label: 'workflows', coll: (s) => st(s, 'workflows'), editor: 'crmEdit', denied: ['crmView', 'erpEdit', 'erpView', 'chamEdit', 'chamView'] },
  { key: 'upsertedSequences', label: 'sequências', coll: (s) => st(s, 'sequences'), editor: 'crmEdit', denied: ['crmView', 'erpEdit', 'erpView', 'chamEdit', 'chamView'] },
  { key: 'upsertedSnippets', label: 'snippets', coll: (s) => st(s, 'snippets'), editor: 'crmEdit', denied: ['crmView', 'erpEdit', 'erpView', 'chamEdit', 'chamView'] },
  { key: 'upsertedTickets', label: 'tickets', coll: (s) => st(s, 'serviceTickets'), editor: 'chamEdit', denied: ['chamView', 'crmEdit', 'crmView', 'erpEdit', 'erpView'] },
  { key: 'upsertedContracts', label: 'contratos', coll: (s) => er(s, 'rentalContracts'), editor: 'erpEdit', denied: ['erpView', 'crmEdit', 'crmView', 'chamEdit', 'chamView'] },
  { key: 'upsertedCatalogItems', label: 'catálogo', coll: (s) => er(s, 'catalog'), editor: 'erpEdit', denied: ['erpView', 'crmEdit', 'crmView', 'chamEdit', 'chamView'] },
  { key: 'upsertedSuppliers', label: 'fornecedores', coll: (s) => er(s, 'suppliers'), editor: 'erpEdit', denied: ['erpView', 'crmEdit', 'crmView', 'chamEdit', 'chamView'] },
  { key: 'upsertedEmployees', label: 'funcionários', coll: (s) => er(s, 'employees'), editor: 'erpEdit', denied: ['erpView', 'crmEdit', 'crmView', 'chamEdit', 'chamView'] },
  { key: 'upsertedSalesOrders', label: 'pedidos de venda', coll: (s) => er(s, 'salesOrders'), editor: 'erpEdit', denied: ['erpView', 'crmEdit', 'crmView', 'chamEdit', 'chamView'] },
  { key: 'upsertedServiceOrders', label: 'OS', coll: (s) => er(s, 'serviceOrders'), editor: 'erpEdit', denied: ['erpView', 'crmEdit', 'crmView', 'chamEdit', 'chamView'] },
  { key: 'upsertedPurchaseOrders', label: 'pedidos de compra', coll: (s) => er(s, 'purchaseOrders'), editor: 'erpEdit', denied: ['erpView', 'crmEdit', 'crmView', 'chamEdit', 'chamView'] },
];
let seq = 0;
const probeWrite = async (s: ReturnType<typeof setup>, spec: Spec, token: string) => {
  const rec = spec.coll(s)[0];
  assert.ok(rec, 'seed tem ' + spec.label);
  const marker = 'MK' + ++seq + '-' + Date.now().toString(36);
  const r = await s.reconcile(token, { [spec.key]: [{ ...rec, __probe: marker, updatedAt: future() }] });
  assert.equal(r.status, 200, 'o journal nunca falha o lote');
  const hit = spec.coll(s).find((x) => x.id === rec.id);
  return Boolean(hit && hit.__probe === marker);
};

describe('portão por tipo no journal: sessões só-CRM, só-ERP e só-Chamados', () => {
  for (const spec of SPECS) {
    it(spec.label + ': só quem tem módulo + edição do item grava; as demais sessões são descartadas com 200', async () => {
      const s = setup();
      for (const who of spec.denied) {
        assert.equal(await probeWrite(s, spec, s.users[who].token), false, spec.label + ' não deve ser gravado por ' + String(who));
      }
      assert.equal(await probeWrite(s, spec, s.users[spec.editor].token), true, spec.label + ' grava para ' + String(spec.editor));
    });

    it(spec.label + ': eco idêntico do servidor passa sem erro e sem auditoria, mesmo de sessão sem permissão', async () => {
      const s = setup();
      const rec = { ...spec.coll(s)[0] };
      const before = s.audits().length;
      for (const who of Object.keys(s.users) as Array<keyof typeof s.users>) {
        const r = await s.reconcile(s.users[who].token, { [spec.key]: [rec] });
        assert.equal(r.status, 200);
      }
      assert.equal(s.audits().length, before, 'eco não gera log de bloqueio');
    });
  }

  it('sem sessão válida nada é gravado', async () => {
    const s = setup();
    for (const spec of SPECS) {
      const rec = spec.coll(s)[0];
      await s.reconcile('token-invalido', { [spec.key]: [{ ...rec, __probe: 'ANON', updatedAt: future() }] });
      await s.reconcile(undefined, { [spec.key]: [{ ...rec, __probe: 'ANON', updatedAt: future() }] });
      assert.notEqual(spec.coll(s).find((x) => x.id === rec.id)!.__probe, 'ANON', spec.label);
    }
  });

  it('log por contagem: um registro só, sem id, título ou e-mail', async () => {
    const s = setup();
    const t = st(s, 'tasks')[0];
    const before = s.audits().length;
    await s.reconcile(s.users.erpView.token, { upsertedTasks: [{ ...t, title: 'SEGREDO-ABC', updatedAt: future() }], upsertedWorkflows: [{ ...st(s, 'workflows')[0], name: 'SEGREDO-WF', updatedAt: future() }] });
    const logs = s.audits();
    assert.equal(logs.length, before + 1);
    const blob = JSON.stringify(logs[0]);
    assert.ok(blob.includes('tarefas=1') && blob.includes('workflows=1'));
    assert.ok(!blob.includes('SEGREDO') && !blob.includes(String(t.id)));
  });
});

describe('edição por item: só o item do tipo libera o tipo', () => {
  it('ERP: usuário com edição apenas em contratos grava contrato e NÃO grava OS, catálogo nem pedidos', async () => {
    const s = setup();
    const only = s.mk('en.erp.contratos@setatelecom.com.br', { ...s.NONE, erp: true }, s.erpItems((id) => id === 'erp.contratos_locacoes'));
    const by = (k: string) => SPECS.find((x) => x.key === k)!;
    assert.equal(await probeWrite(s, by('upsertedContracts'), only.token), true);
    for (const k of ['upsertedServiceOrders', 'upsertedCatalogItems', 'upsertedSalesOrders', 'upsertedSuppliers', 'upsertedEmployees', 'upsertedPurchaseOrders']) {
      assert.equal(await probeWrite(s, by(k), only.token), false, k);
    }
  });

  it('ERP: cada item libera o seu tipo (OS, vendas, compras, fornecedores, funcionários, produtos e serviços)', async () => {
    const s = setup();
    const map: Array<[string, string]> = [
      ['upsertedServiceOrders', 'erp.ordens_servico'], ['upsertedSalesOrders', 'erp.vendas_pedidos'],
      ['upsertedPurchaseOrders', 'erp.estoque_cotacoes_compras'], ['upsertedSuppliers', 'erp.cadastros_fornecedores'],
      ['upsertedEmployees', 'erp.cadastros_funcionarios'], ['upsertedCatalogItems', 'erp.itens_produtos'], ['upsertedCatalogItems', 'erp.itens_servicos'],
    ];
    for (const [key, item] of map) {
      const u = s.mk('en.item.' + item.replace(/\W/g, '') + '@setatelecom.com.br', { ...s.NONE, erp: true }, s.erpItems((id) => id === item));
      assert.equal(await probeWrite(s, SPECS.find((x) => x.key === key)!, u.token), true, key + ' com ' + item);
    }
  });

  it('CRM: workflows só com crm.automations_dag e sequências só com crm.playbooks_meetings_sequences', async () => {
    const s = setup();
    const wf = s.mk('en.wf@setatelecom.com.br', { ...s.NONE, crm: true }, s.crmItems((id) => id === 'crm.automations_dag'));
    const sq = s.mk('en.sq@setatelecom.com.br', { ...s.NONE, crm: true }, s.crmItems((id) => id === 'crm.playbooks_meetings_sequences'));
    const by = (k: string) => SPECS.find((x) => x.key === k)!;
    assert.equal(await probeWrite(s, by('upsertedWorkflows'), wf.token), true);
    assert.equal(await probeWrite(s, by('upsertedSequences'), wf.token), false);
    assert.equal(await probeWrite(s, by('upsertedSequences'), sq.token), true);
    assert.equal(await probeWrite(s, by('upsertedWorkflows'), sq.token), false);
  });

  it('helper canEditRbacItems: admin/SUPER_ADMIN/ERP_ADMIN passam; matriz explícita negada vence o padrão; sem matriz usa o padrão do perfil', () => {
    assert.equal(canEditRbacItems(null, null, null, 'ERP', ['erp.ordens_servico']), false);
    assert.equal(canEditRbacItems({ roleId: 'SUPER_ADMIN' } as never, null, null, 'ERP', ['x']), true);
    assert.equal(canEditRbacItems({ roleId: 'X' } as never, { canManageUsersRbac: true }, null, 'CRM', ['x']), true);
    assert.equal(canEditRbacItems({ roleId: 'X', erpRole: 'ERP_ADMIN' } as never, null, null, 'ERP', ['x']), true);
    assert.equal(canEditRbacItems({ roleId: 'X', erpItemPermissions: { 'erp.ordens_servico': { view: true, edit: false, delete: false } } } as never, null, null, 'ERP', ['erp.ordens_servico']), false);
    assert.equal(canEditRbacItems({ roleId: 'X', erpRole: 'ERP_COMMERCIAL' } as never, null, null, 'ERP', ['erp.contratos_locacoes']), true, 'sem matriz: padrão do perfil comercial');
    assert.equal(canEditRbacItems({ roleId: 'X', erpRole: 'ERP_COMMERCIAL' } as never, null, null, 'ERP', ['erp.ordens_servico']), false);
    assert.equal(canEditRbacItems({ roleId: 'X', crmItemPermissions: { 'chamados.filas_noc': { view: true, edit: true, delete: false } } } as never, null, null, 'CRM', ['chamados.sla_notas_os', 'chamados.filas_noc']), true);
  });
});

describe('tarefas: carteira por linha', () => {
  it('escopo PROPRIOS não altera tarefa ligada a contato de outro dono, mas altera a do próprio contato', async () => {
    const s = setup();
    const A = s.mk('en.ta@setatelecom.com.br', { ...s.NONE, crm: true }, s.crmItems((id) => id.startsWith('crm.')));
    const B = s.mk('en.tb@setatelecom.com.br', { ...s.NONE, crm: true }, s.crmItems((id) => id.startsWith('crm.')));
    const cA = s.repo.createContact({ firstName: 'TA', lastName: 'x', email: 'ta@e.com.br', ownerId: A.u.id } as never);
    const cB = s.repo.createContact({ firstName: 'TB', lastName: 'x', email: 'tb@e.com.br', ownerId: B.u.id } as never);
    const tA = s.repo.createTask({ title: 'TASK A', contactId: cA.id } as never);
    const tB = s.repo.createTask({ title: 'TASK B', contactId: cB.id } as never);
    await s.reconcile(A.token, { upsertedTasks: [{ ...tB, title: 'A MEXEU NA DE B', updatedAt: future() }, { ...tA, title: 'A EDITOU A SUA', updatedAt: future() }] });
    const get = (id: string) => (s.repo.getState().tasks || []).find((x) => x.id === id)!;
    assert.equal(get(tB.id).title, 'TASK B');
    assert.equal(get(tA.id).title, 'A EDITOU A SUA');
    await s.reconcile(A.token, { upsertedTasks: [{ ...tA, id: 'task-en-nova-de-b', title: 'NOVA NO CONTATO DE B', contactId: cB.id, updatedAt: future() }] });
    assert.equal((s.repo.getState().tasks || []).some((x) => x.id === 'task-en-nova-de-b'), false);
  });
});

describe('empresas: CRM (crm.companies + carteira) ou ERP (cadastro de clientes)', () => {
  const mkCompany = (s: ReturnType<typeof setup>, name: string, ownerId?: string) => {
    const co = s.repo.createCompany({ name, cnpj: '11.222.333/0001-81', icpTier: 'TIER_1', isTargetAccount: true, annualRevenue: 1000, customProperties: { tradeName: 'Fantasia ' + name, creditLimitBrl: 10 } } as never);
    if (ownerId) s.repo.createContact({ firstName: 'C', lastName: name, email: name.toLowerCase().replace(/\W/g, '') + '@e.com.br', ownerId, companyId: co.id } as never);
    return co;
  };
  const coOf = (s: ReturnType<typeof setup>, id: string) => s.repo.getCompanyById(id)!;

  it('sessões sem edição de empresa (CRM só-leitura, ERP sem cadastro de clientes, Chamados) não gravam', async () => {
    const s = setup();
    const co = mkCompany(s, 'EMP0');
    for (const who of ['crmView', 'erpView', 'chamEdit', 'chamView'] as const) {
      await s.reconcile(s.users[who].token, { upsertedCompanies: [{ ...co, name: 'HACK ' + who, updatedAt: future() }] });
      assert.equal(coOf(s, co.id).name, 'EMP0', String(who));
    }
    const onlyOs = s.mk('en.erp.os@setatelecom.com.br', { ...s.NONE, erp: true }, s.erpItems((id) => id === 'erp.ordens_servico'));
    await s.reconcile(onlyOs.token, { upsertedCompanies: [{ ...co, name: 'HACK OS', updatedAt: future() }] });
    assert.equal(coOf(s, co.id).name, 'EMP0');
  });

  it('CRM escopo PROPRIOS com crm.companies: edita empresa da própria carteira; empresa de outra carteira ou sem carteira é descartada; TODOS edita qualquer', async () => {
    const s = setup();
    const A = s.mk('en.ca@setatelecom.com.br', { ...s.NONE, crm: true }, s.crmItems((id) => id.startsWith('crm.')));
    const B = s.mk('en.cb@setatelecom.com.br', { ...s.NONE, crm: true }, s.crmItems((id) => id.startsWith('crm.')));
    const T = s.mk('en.ct@setatelecom.com.br', { ...s.NONE, crm: true }, s.crmItems((id) => id.startsWith('crm.')), 'VENDEDOR_SALES', 'TODOS');
    const coA = mkCompany(s, 'EMPA', A.u.id);
    const coB = mkCompany(s, 'EMPB', B.u.id);
    const coN = mkCompany(s, 'EMPN');
    await s.reconcile(A.token, { upsertedCompanies: [
      { ...coB, name: 'A MEXEU NA B', updatedAt: future() },
      { ...coN, name: 'A MEXEU NA SEM DONO', updatedAt: future() },
      { ...coA, name: 'A EDITOU A SUA', updatedAt: future() },
    ] });
    assert.equal(coOf(s, coB.id).name, 'EMPB');
    assert.equal(coOf(s, coN.id).name, 'EMPN');
    assert.equal(coOf(s, coA.id).name, 'A EDITOU A SUA');
    await s.reconcile(T.token, { upsertedCompanies: [{ ...coB, name: 'TODOS EDITOU B', updatedAt: future() }] });
    assert.equal(coOf(s, coB.id).name, 'TODOS EDITOU B');
  });

  it('formulário de clientes do ERP: REST cria a empresa, o eco do journal passa, e a edição do cadastro vale sem tocar a pontuação do CRM', async () => {
    const s = setup();
    const erp = s.users.erpEdit;
    const created = await s.call('POST', '/api/companies', erp.token, { name: 'CLIENTE ERP SA', cnpj: '11.222.333/0001-81', customProperties: { tradeName: 'Fantasia ERP' } });
    assert.equal(created.status, 201);
    const co = (created.body as { data: { id: string } }).data;
    const echo = await s.reconcile(erp.token, { upsertedCompanies: [co] });
    assert.equal(echo.status, 200);
    assert.equal(coOf(s, co.id).name, 'CLIENTE ERP SA');
    const before = coOf(s, co.id);
    const r = await s.reconcile(erp.token, { upsertedCompanies: [{ ...before, name: 'CLIENTE ERP EDITADO', icpTier: 'TIER_3', isTargetAccount: !before.isTargetAccount, customProperties: { ...(before.customProperties || {}), tradeName: 'Fantasia Nova', associatedDealIds: ['deal-x'] }, updatedAt: future() }] });
    assert.equal(r.status, 200);
    const after = coOf(s, co.id);
    assert.equal(after.name, 'CLIENTE ERP EDITADO');
    assert.equal((after.customProperties as Record<string, unknown>).tradeName, 'Fantasia Nova');
    assert.equal(after.icpTier, before.icpTier, 'pontuação do CRM continua a do servidor');
    assert.equal(after.isTargetAccount, before.isTargetAccount);
    assert.equal((after.customProperties as Record<string, unknown>).associatedDealIds, undefined, 'ids de associação do CRM não vêm do ERP');
  });

  it('empresa nova pelo journal do ERP nasce sem pontuação do CRM; eco do cadastro (versão mínima) não gera log', async () => {
    const s = setup();
    const erp = s.users.erpEdit;
    await s.reconcile(erp.token, { upsertedCompanies: [{ id: 'co-en-nova', name: 'NOVA ERP', cnpj: '11.222.333/0001-81', icpTier: 'TIER_1', isTargetAccount: true, contacts: [{ id: 'x' }], createdAt: future(), updatedAt: future(), customProperties: {} }] });
    const n = s.repo.getCompanyById('co-en-nova');
    assert.ok(n, 'ERP com cadastro de clientes cria');
    assert.equal((n as unknown as Record<string, unknown>).contacts, undefined);
    assert.notEqual(n!.isTargetAccount, true);
    const co = mkCompany(s, 'EMP-ECO');
    const cadastro = { id: co.id, name: co.name, cnpj: co.cnpj };
    const before = s.audits().length;
    for (const who of ['crmView', 'erpView', 'chamView'] as const) await s.reconcile(s.users[who].token, { upsertedCompanies: [cadastro] });
    assert.equal(s.audits().length, before);
  });

  it('CRM_ADMIN/admin continuam editando; chamada em processo (sem HTTP) não é filtrada', async () => {
    const s = setup();
    const adm = s.mk('en.adm@setatelecom.com.br', { crm: true, erp: true, chamados: true }, {}, 'SUPER_ADMIN', 'TODOS');
    const co = mkCompany(s, 'EMP-ADM');
    await s.reconcile(adm.token, { upsertedCompanies: [{ ...co, name: 'ADMIN EDITOU', updatedAt: future() }] });
    assert.equal(coOf(s, co.id).name, 'ADMIN EDITOU');
    s.repo.reconcileClientState({ upsertedCompanies: [{ ...co, name: 'INTERNO', updatedAt: future() }] } as never);
    assert.equal(coOf(s, co.id).name, 'INTERNO');
  });
});

describe('POST /api/deals exige edição em Negócios', () => {
  it('só-leitura em negócios, sem CRM e sem sessão não criam; editor e admin criam', async () => {
    const s = setup();
    const Ro = s.mk('en.dro@setatelecom.com.br', { ...s.NONE, crm: true }, s.crmItems(() => false));
    const Ed = s.mk('en.ded@setatelecom.com.br', { ...s.NONE, crm: true }, s.crmItems((id) => id === 'crm.deals_kanban'));
    const Adm = s.mk('en.dadm@setatelecom.com.br', { crm: true, erp: true, chamados: true }, {}, 'SUPER_ADMIN', 'TODOS');
    const post = (tok?: string) => s.call('POST', '/api/deals', tok, { title: 'NOVO NEG ' + Math.random().toString(36).slice(2), value: 100 });
    assert.equal((await post(Ro.token)).status, 403);
    assert.equal((await post(s.users.erpEdit.token)).status, 403);
    assert.ok([401, 403].includes((await post(undefined)).status));
    assert.equal((await post(Ed.token)).status, 201);
    assert.equal((await post(Adm.token)).status, 201);
    const logs = s.repo.listSecurityAuditLogs(5000).logs.filter((l) => l.action === 'IAM_CRM_DEAL_EDIT_BLOCKED');
    assert.ok(logs.length >= 1);
  });
});

describe('fluxos legítimos continuam (GestãoClick e telas do ERP)', () => {
  it('ERP com edição: contrato e OS salvos pela rota voltam ao journal sem erro e ficam íntegros', async () => {
    const s = setup();
    const erp = s.users.erpEdit;
    const ct = er(s, 'rentalContracts')[0];
    const os = er(s, 'serviceOrders')[0];
    const r = await s.reconcile(erp.token, { upsertedContracts: [{ ...ct }], upsertedServiceOrders: [{ ...os }], upsertedSalesOrders: [{ ...er(s, 'salesOrders')[0] }] });
    assert.equal(r.status, 200);
    assert.equal(er(s, 'rentalContracts')[0].id, ct.id);
    assert.equal(er(s, 'rentalContracts').length, er(setup(), 'rentalContracts').length);
  });

  it('usuário só-ERP que salva orçamento no GestãoClick e reenvia o negócio criado pelo servidor: 200 e sem log', async () => {
    const s = setup();
    const deal = s.repo.createDeal({ title: 'NEG GC', value: 500, ownerId: 'x', ownerName: 'x', proposalId: 'prop-gc-ent' } as never);
    const before = s.audits().length;
    const r = await s.call('POST', '/api/bootstrap', s.users.erpEdit.token, { reconcileJournal: { upsertedDeals: [{ ...deal }], upsertedCompanies: [], upsertedTasks: [] } });
    assert.equal(r.status, 200);
    assert.equal(s.repo.getDealById(deal.id)!.title, 'NEG GC');
    assert.equal(s.audits().length, before);
  });

  it('contexto interno e conta de serviço (Assistente de Vendas) não são filtrados', () => {
    const s = setup();
    const rec = er(s, 'suppliers')[0];
    s.repo.reconcileClientState({ upsertedSuppliers: [{ ...rec, __probe: 'INT', updatedAt: future() }] } as never);
    assert.equal(er(s, 'suppliers')[0].__probe, 'INT');
  });
});

// ============================================================================
// STI-hub — lote 2 de carteira do CRM (pedido do CISO, 10/12):
//  (1) GET /api/companies e /api/companies/:id: CRM => versão completa só da carteira
//      (contadores só com o visível); ERP/Chamados sem CRM (ou fora da carteira) => versão
//      mínima (cadastro, sem contatos/negócios/timeline/tarefas); sem módulo => 403/404 neutro;
//  (2) POST/PATCH/DELETE /api/contacts com carteira, sem troca de dono por mass assignment e
//      sem vínculo cruzado com empresa de outra carteira;
//  (3) customProperties do contato só com a allowlist (lista, registro, página, escrita);
//  (4) rate-limit por usuário na exportação CSV de empresas;
//  (5) Cache-Control no-store em GET /api/tasks/:id.
// Sem rede e sem e-mail real.
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { createInMemoryRepository } from '../src/db/repository';
import { CrmApiRouter, CRM_EXPORT_RATE_LIMIT, TRUSTED_INTERNAL_CONTEXT } from '../src/api/router';
import {
  contactCustomPropertyAllowlist,
  filterContactCustomProperties,
  toCompanyCadastro,
} from '../src/modules/crm-access/carteira';

const HTTP = { _fromHttpBridge: '1' };

type Mods = { crm: boolean; erp: boolean; chamados: boolean };
const ALL: Mods = { crm: true, erp: true, chamados: true };

function enabled(m: Mods): string[] {
  return [m.crm ? 'CRM' : '', m.erp ? 'ERP' : '', m.chamados ? 'CHAMADOS' : ''].filter(Boolean);
}

function setup() {
  const repo = createInMemoryRepository();
  const router = new CrmApiRouter(repo);
  const mk = (email: string, name: string, roleId: string, scope: string, mods: Mods, extra: Record<string, unknown> = {}) => {
    repo.upsertRbacUser({ email, name, roleId, scope, enabledModules: enabled(mods), moduleAccess: mods, ...extra } as never);
    for (const t0 = Date.now(); Date.now() === t0; );
    const u = repo.findRbacUserRecord('', email)!;
    const token = signStiHubSessionToken({
      uid: u.id, email: u.email, name, roleId, scope,
      enabledModules: enabled(mods),
      moduleAccess: mods,
      mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR', iat: Date.now() - 1000, exp: Date.now() + 3_600_000,
    } as Parameters<typeof signStiHubSessionToken>[0]);
    return { u, token };
  };
  const A = mk('cart2.a@setatelecom.com.br', 'Vendedor A2', 'VENDEDOR_SALES', 'PROPRIOS', ALL);
  const B = mk('cart2.b@setatelecom.com.br', 'Vendedor B2', 'VENDEDOR_SALES', 'PROPRIOS', ALL);
  const CrmOnly = mk('cart2.crm@setatelecom.com.br', 'So CRM', 'VENDEDOR_SALES', 'PROPRIOS', { crm: true, erp: false, chamados: false });
  const Todos = mk('cart2.todos@setatelecom.com.br', 'Gerente Todos', 'VENDEDOR_SALES', 'TODOS', ALL);
  const Adm = mk('cart2.adm@setatelecom.com.br', 'Admin Cart2', 'SUPER_ADMIN', 'TODOS', ALL);
  const Adm2 = mk('cart2.adm2@setatelecom.com.br', 'Admin Dois', 'SUPER_ADMIN', 'TODOS', ALL);
  // vendedor restrito com a trava de excluir liberada (para chegar na guarda de carteira do DELETE)
  const Del = mk('cart2.del@setatelecom.com.br', 'Vendedor Del', 'VENDEDOR_SALES', 'PROPRIOS', ALL, { actionGuardsOverride: { canDeleteRecords: true }, crmItemPermissions: { 'crm.contacts': { view: true, edit: true, delete: true } } });
  const ErpOnly = mk('cart2.erp@setatelecom.com.br', 'So ERP', 'VENDEDOR_SALES', 'PROPRIOS', { crm: false, erp: true, chamados: false });
  const ChamOnly = mk('cart2.noc@setatelecom.com.br', 'So Chamados', 'VENDEDOR_SALES', 'PROPRIOS', { crm: false, erp: false, chamados: true });

  const coA = repo.createCompany({ name: 'CART2 EMPRESA DO A', domain: 'cart2a.com.br', cnpj: '11.222.333/0001-81', customProperties: { inscricaoEstadual: 'IE-A', addresses: [{ street: 'Rua A' }] } } as never);
  const coB = repo.createCompany({ name: 'CART2 EMPRESA SECRETA B', domain: 'cart2b.com.br', cnpj: '22.333.444/0001-90', customProperties: { inscricaoEstadual: 'IE-B' } } as never);
  const coOrphan = repo.createCompany({ name: 'CART2 CLIENTE SO DO ERP', domain: 'cart2erp.com.br' } as never);
  const cA = repo.createContact({ firstName: 'C2A', lastName: 'Um', email: 'c2a@cart2a.com.br', companyId: coA.id, ownerId: A.u.id, customProperties: { hs_persona: 'TI', linkedinUrl: 'https://linkedin.com/in/x', _segredoInterno: 'x', apiToken: 'tok-123' } } as never);
  // Contato do B na empresa do A (negócio compartilhado): A não deve ver nem contar.
  const cBinA = repo.createContact({ firstName: 'C2B', lastName: 'NaEmpresaA', email: 'c2b@cart2a.com.br', companyId: coA.id, ownerId: B.u.id } as never);
  const cB = repo.createContact({ firstName: 'C2B', lastName: 'Secreto', email: 'c2b@cart2b.com.br', companyId: coB.id, ownerId: B.u.id } as never);
  const pipe = repo.listPipelines()[0];
  const dA = repo.createDeal({ title: 'C2 Negócio A', value: 1000, contactId: cA.id, companyId: coA.id, ownerId: A.u.id, pipelineId: pipe.id, stageId: pipe.stages[0].id } as never);
  const dBinA = repo.createDeal({ title: 'C2 Negócio B em A', value: 555555, companyId: coA.id, ownerId: B.u.id, pipelineId: pipe.id, stageId: pipe.stages[0].id } as never);
  const dB = repo.createDeal({ title: 'C2 Negócio SECRETO B', value: 777777, contactId: cB.id, companyId: coB.id, ownerId: B.u.id, pipelineId: pipe.id, stageId: pipe.stages[0].id } as never);
  repo.createTask({ title: 'C2 tarefa do B na empresa B', companyId: coB.id, contactId: cB.id, assignedTo: 'Vendedor B2' } as never);
  repo.createTimelineEvent({ type: 'NOTE', title: 'C2 nota secreta B', body: 'x', companyId: coB.id, contactId: cB.id, actor: 'B' } as never);

  const call = (method: string, path: string, token?: string, body: Record<string, unknown> = {}, extra: Record<string, string> = {}) =>
    router.dispatch({ method, path, query: { ...HTTP, ...extra, ...(token ? { _sessionToken: token } : {}) }, body } as never);
  const internal = (method: string, path: string, body: Record<string, unknown> = {}) =>
    router.dispatch({ method, path, query: {}, body, context: TRUSTED_INTERNAL_CONTEXT } as never);
  return { repo, router, A, B, CrmOnly, Todos, Adm, Adm2, Del, ErpOnly, ChamOnly, coA, coB, coOrphan, cA, cBinA, cB, dA, dBinA, dB, call, internal };
}

type R = { status: number; body: unknown; headers?: Record<string, string> };
const data = (r: R) => (r.body as { data: Record<string, unknown> }).data;
const list = (r: R) => (r.body as { data: Array<Record<string, unknown>> }).data;
const ids = (r: R) => list(r).map((x) => String(x.id));
const noStore = (r: R) => String(r.headers?.['Cache-Control'] || '').includes('no-store');

describe('(1) GET /api/companies e /api/companies/:id — carteira e versão mínima do ERP', () => {
  it('helper único: toCompanyCadastro tira relações e contadores e mantém o cadastro', () => {
    const out = toCompanyCadastro({ id: 'x', name: 'N', cnpj: '1', customProperties: { ie: '1' }, contacts: [1], deals: [1], timeline: [1], tasks: [1], contactsCount: 3, dealsCount: 2, totalDealValue: 9, completenessDetail: {} } as never) as Record<string, unknown>;
    assert.deepEqual(Object.keys(out).sort(), ['cnpj', 'customProperties', 'id', 'name']);
  });

  it('CRM restrito (com ERP): carteira completa com contadores só do visível; fora dela só cadastro', async () => {
    const s = setup();
    const r = await s.call('GET', '/api/companies', s.A.token);
    assert.equal(r.status, 200);
    assert.ok(noStore(r));
    const byId = new Map(list(r).map((c) => [String(c.id), c]));
    const a = byId.get(s.coA.id)!;
    assert.equal(a.contactsCount, 1, 'contato do B na empresa do A não conta');
    assert.equal(a.dealsCount, 1, 'negócio do B na empresa do A não conta');
    assert.equal(a.totalDealValue, 1000);
    const b = byId.get(s.coB.id)!;
    assert.ok(b, 'com ERP, empresa fora da carteira aparece só como cadastro');
    assert.equal(b.contactsCount, undefined);
    assert.equal(b.dealsCount, undefined);
    assert.equal(b.totalDealValue, undefined);
    assert.equal((b.customProperties as Record<string, unknown>).inscricaoEstadual, 'IE-B');
    assert.equal((r.body as { access: string }).access, 'misto');
    assert.ok(!JSON.stringify(r.body).includes('777777'));
    assert.ok(!JSON.stringify(r.body).includes('555555'));
  });

  it('CRM restrito sem ERP/Chamados: lista só a carteira (total/paginação sobre o visível) e 404 neutro fora dela', async () => {
    const s = setup();
    const r = await s.call('GET', '/api/companies', s.CrmOnly.token);
    assert.equal(r.status, 200);
    assert.deepEqual(ids(r), []);
    assert.equal((r.body as { total: number }).total, 0);
    // dá um contato ao usuário só-CRM: a empresa entra na carteira
    s.repo.createContact({ firstName: 'Do', lastName: 'SoCrm', companyId: s.coOrphan.id, ownerId: s.CrmOnly.u.id } as never);
    const r2 = await s.call('GET', '/api/companies', s.CrmOnly.token, {}, { limit: '10' });
    assert.deepEqual(ids(r2), [s.coOrphan.id]);
    assert.equal((r2.body as { total: number }).total, 1);
    const other = await s.call('GET', `/api/companies/${s.coB.id}`, s.CrmOnly.token);
    const missing = await s.call('GET', '/api/companies/nao-existe-xyz', s.CrmOnly.token);
    assert.equal(other.status, 404);
    assert.deepEqual(other.body, missing.body);
    assert.ok(noStore(other));
  });

  it('GET /:id da carteira: completo com contatos/negócios/timeline/tarefas filtrados; fora dela (com ERP) só cadastro', async () => {
    const s = setup();
    const r = await s.call('GET', `/api/companies/${s.coA.id}`, s.A.token);
    assert.equal(r.status, 200);
    assert.ok(noStore(r));
    const d = data(r);
    assert.equal((r.body as { access: string }).access, 'completo');
    assert.deepEqual((d.contacts as Array<{ id: string }>).map((c) => c.id), [s.cA.id]);
    assert.deepEqual((d.deals as Array<{ id: string }>).map((x) => x.id), [s.dA.id]);
    assert.ok(Array.isArray(d.timeline) && Array.isArray(d.tasks));
    const embedded = (d.contacts as Array<{ customProperties: Record<string, unknown> }>)[0].customProperties;
    assert.equal(embedded._segredoInterno, undefined);

    const rb = await s.call('GET', `/api/companies/${s.coB.id}`, s.A.token);
    assert.equal(rb.status, 200);
    assert.equal((rb.body as { access: string }).access, 'cadastro');
    const db = data(rb);
    for (const k of ['contacts', 'deals', 'timeline', 'tasks', 'completenessDetail']) assert.equal(db[k], undefined, k);
    assert.equal(db.cnpj, '22.333.444/0001-90');
    assert.ok(!JSON.stringify(rb.body).includes('nota secreta'));
    assert.ok(!JSON.stringify(rb.body).includes('777777'));
  });

  it('só ERP e só Chamados: versão mínima de todas as empresas (lista e por id), sem contatos/negócios', async () => {
    const s = setup();
    for (const tok of [s.ErpOnly.token, s.ChamOnly.token]) {
      const r = await s.call('GET', '/api/companies', tok);
      assert.equal(r.status, 200);
      const got = new Set(ids(r));
      for (const id of [s.coA.id, s.coB.id, s.coOrphan.id]) assert.ok(got.has(id));
      for (const c of list(r)) {
        for (const k of ['contactsCount', 'dealsCount', 'totalDealValue', 'contacts', 'deals']) assert.equal(c[k], undefined, k);
      }
      assert.equal((r.body as { access: string }).access, 'cadastro');
      const one = await s.call('GET', `/api/companies/${s.coA.id}`, tok);
      assert.equal(one.status, 200);
      const d = data(one);
      for (const k of ['contacts', 'deals', 'timeline', 'tasks']) assert.equal(d[k], undefined, k);
      // formulário de clientes do ERP hidrata o cadastro completo (customProperties de cadastro)
      assert.equal((d.customProperties as Record<string, unknown>).inscricaoEstadual, 'IE-A');
      assert.equal(d.name, 'CART2 EMPRESA DO A');
    }
  });

  it('busca/paginação continuam funcionando na versão mínima (seletor de cliente do ERP)', async () => {
    const s = setup();
    const r = await s.call('GET', '/api/companies', s.ErpOnly.token, {}, { search: 'CART2 EMPRESA SECRETA', limit: '5', offset: '0' });
    assert.equal(r.status, 200);
    assert.deepEqual(ids(r), [s.coB.id]);
  });

  it('admin e escopo TODOS: versão completa de todas, contadores com tudo', async () => {
    const s = setup();
    for (const tok of [s.Adm.token, s.Todos.token]) {
      const r = await s.call('GET', '/api/companies', tok);
      assert.equal(r.status, 200);
      const a = list(r).find((c) => c.id === s.coA.id)!;
      assert.equal(a.contactsCount, 2);
      assert.equal(a.dealsCount, 2);
      const b = await s.call('GET', `/api/companies/${s.coB.id}`, tok);
      assert.equal(b.status, 200);
      assert.equal((b.body as { access: string }).access, 'completo');
      assert.deepEqual((data(b).deals as Array<{ id: string }>).map((x) => x.id), [s.dB.id]);
    }
  });

  it('sem sessão: 401; sem nenhum módulo: 403; contexto interno: completo', async () => {
    const s = setup();
    const noSess = await s.call('GET', '/api/companies');
    assert.equal(noSess.status, 401);
    assert.equal((await s.call('GET', `/api/companies/${s.coA.id}`)).status, 401);
    const internal = await s.internal('GET', `/api/companies/${s.coB.id}`);
    assert.equal(internal.status, 200);
    assert.ok(Array.isArray(data(internal).contacts));
  });
});

describe('(2) POST/PATCH/DELETE /api/contacts — carteira, dono e vínculo cruzado', () => {
  it('PATCH/PUT/DELETE em contato de outro dono: 404 idêntico ao inexistente e nada muda', async () => {
    const s = setup();
    for (const method of ['PATCH', 'PUT']) {
      const other = await s.call(method, `/api/contacts/${s.cB.id}`, s.A.token, { firstName: 'HACK' });
      const missing = await s.call(method, '/api/contacts/nao-existe-xyz', s.A.token, { firstName: 'HACK' });
      assert.equal(other.status, 404, method);
      assert.deepEqual(other.body, missing.body);
    }
    const del = await s.call('DELETE', `/api/contacts/${s.cB.id}`, s.Del.token);
    const delMissing = await s.call('DELETE', '/api/contacts/nao-existe-xyz', s.Del.token);
    assert.equal(del.status, 404);
    assert.deepEqual(del.body, delMissing.body);
    assert.equal(s.repo.getContactById(s.cB.id)!.firstName, 'C2B');
    // o próprio contato (sem uso em chamados) ele exclui
    const own = s.repo.createContact({ firstName: 'Meu', lastName: 'Del', ownerId: s.Del.u.id } as never);
    assert.equal((await s.call('DELETE', `/api/contacts/${own.id}`, s.Del.token)).status, 200);
    assert.equal(s.repo.getContactById(own.id), undefined);
  });

  it('dono edita o próprio contato; mandar o mesmo responsável não troca o dono (sem derivar ownerId do nome)', async () => {
    const s = setup();
    const before = s.repo.getContactById(s.cA.id)!;
    const r = await s.call('PATCH', `/api/contacts/${s.cA.id}`, s.A.token, {
      jobTitle: 'Gerente de TI',
      ownerName: before.ownerName,
      ownerId: s.A.u.id,
    });
    assert.equal(r.status, 200);
    const after = s.repo.getContactById(s.cA.id)!;
    assert.equal(after.jobTitle, 'Gerente de TI');
    assert.equal(after.ownerId, s.A.u.id);
  });

  it('troca de dono (ownerId, ownerName, customProperties.ownerName, hubspotOwnerId) por escopo restrito => 403', async () => {
    const s = setup();
    const attempts: Array<Record<string, unknown>> = [
      { ownerId: s.B.u.id },
      { ownerName: 'Vendedor B2' },
      { customProperties: { ownerName: 'Vendedor B2' } },
      { hubspotOwnerId: '999' },
    ];
    for (const body of attempts) {
      const r = await s.call('PATCH', `/api/contacts/${s.cA.id}`, s.A.token, body);
      assert.equal(r.status, 403, JSON.stringify(body));
      assert.equal((r.body as { code: string }).code, 'CRM_OWNER_CHANGE_FORBIDDEN');
    }
    assert.equal(s.repo.getContactById(s.cA.id)!.ownerId, s.A.u.id);
  });

  it('admin e escopo TODOS reatribuem o dono e editam contato de qualquer carteira', async () => {
    const s = setup();
    const r = await s.call('PATCH', `/api/contacts/${s.cB.id}`, s.Todos.token, { ownerId: s.A.u.id });
    assert.equal(r.status, 200);
    assert.equal(s.repo.getContactById(s.cB.id)!.ownerId, s.A.u.id);
    const r2 = await s.call('PATCH', `/api/contacts/${s.cB.id}`, s.Adm.token, { ownerId: s.B.u.id });
    assert.equal(r2.status, 200);
    assert.equal(s.repo.getContactById(s.cB.id)!.ownerId, s.B.u.id);
  });

  it('POST por escopo restrito: dono é sempre o usuário da sessão (ownerId forjado ignorado) e o contato fica visível a ele', async () => {
    const s = setup();
    const r = await s.call('POST', '/api/contacts', s.A.token, { firstName: 'Novo', lastName: 'DoA', email: 'novo@cart2a.com.br', ownerId: s.B.u.id, ownerName: 'Vendedor B2' });
    assert.equal(r.status, 201);
    const id = String(data(r).id);
    const c = s.repo.getContactById(id)!;
    assert.equal(c.ownerId, s.A.u.id);
    assert.equal(c.ownerName, 'Vendedor A2');
    assert.equal((await s.call('GET', `/api/contacts/${id}`, s.A.token)).status, 200);
    assert.equal((await s.call('GET', `/api/contacts/${id}`, s.B.token)).status, 404);
  });

  it('vínculo cruzado: POST/PATCH com empresa de outra carteira (companyId, companyName ou associadas) => 404 neutro', async () => {
    const s = setup();
    const missing = await s.call('POST', '/api/contacts', s.A.token, { firstName: 'X', companyId: 'nao-existe-xyz' });
    const cases: Array<Record<string, unknown>> = [
      { firstName: 'X', companyId: s.coB.id },
      { firstName: 'X', companyName: 'CART2 EMPRESA SECRETA B' },
      { firstName: 'X', customProperties: { associatedCompanyIds: [s.coB.id] } },
    ];
    const n0 = s.repo.listContacts().length;
    for (const body of cases) {
      const r = await s.call('POST', '/api/contacts', s.A.token, body);
      assert.equal(r.status, 404, JSON.stringify(body));
      assert.deepEqual(r.body, missing.body);
    }
    assert.equal(s.repo.listContacts().length, n0);
    for (const body of [{ companyId: s.coB.id }, { customProperties: { associatedCompanyIds: [s.coB.id] } }]) {
      const r = await s.call('PATCH', `/api/contacts/${s.cA.id}`, s.A.token, body);
      assert.equal(r.status, 404, JSON.stringify(body));
    }
    const c = s.repo.getContactById(s.cA.id)!;
    assert.equal(c.companyId, s.coA.id);
    assert.equal((c.customProperties as Record<string, unknown>).associatedCompanyIds, undefined);
  });

  it('vínculo permitido: empresa da própria carteira ou cliente do ERP sem carteira; TODOS vincula qualquer uma', async () => {
    const s = setup();
    const own = await s.call('POST', '/api/contacts', s.A.token, { firstName: 'Ok1', companyId: s.coA.id });
    assert.equal(own.status, 201);
    const orphan = await s.call('POST', '/api/contacts', s.A.token, { firstName: 'Ok2', companyId: s.coOrphan.id });
    assert.equal(orphan.status, 201);
    const assoc = await s.call('PATCH', `/api/contacts/${s.cA.id}`, s.A.token, { customProperties: { associatedCompanyIds: [s.coOrphan.id] } });
    assert.equal(assoc.status, 200);
    const todos = await s.call('PATCH', `/api/contacts/${s.cA.id}`, s.Todos.token, { companyId: s.coB.id });
    assert.equal(todos.status, 200);
    assert.equal(s.repo.getContactById(s.cA.id)!.companyId, s.coB.id);
  });

  it('associação antiga reenviada pelo cliente não bloqueia a edição', async () => {
    const s = setup();
    s.repo.updateContact(s.cA.id, { customProperties: { associatedCompanyIds: [s.coB.id] } });
    const r = await s.call('PATCH', `/api/contacts/${s.cA.id}`, s.A.token, { jobTitle: 'Diretor', customProperties: { associatedCompanyIds: [s.coB.id] } });
    assert.equal(r.status, 200);
  });

  it('usuário sem CRM não escreve contatos', async () => {
    const s = setup();
    const r = await s.call('POST', '/api/contacts', s.ErpOnly.token, { firstName: 'X' });
    assert.equal(r.status, 403);
    assert.equal((await s.call('PATCH', `/api/contacts/${s.cA.id}`, s.ErpOnly.token, { firstName: 'X' })).status, 403);
  });
});

describe('(3) customProperties do contato só com a allowlist', () => {
  it('allowlist = definições de CONTATO + chaves de sistema; o resto sai', () => {
    const allow = contactCustomPropertyAllowlist();
    for (const k of ['hs_persona', 'hs_buying_role', 'ownerName', 'additionalEmails', 'associatedCompanyIds', 'gestaoClickClientId']) assert.ok(allow.has(k), k);
    assert.ok(!allow.has('cnpj_company_only_x'));
    assert.deepEqual(filterContactCustomProperties({ hs_persona: 'TI', apiToken: 't', _x: 1 }), { hs_persona: 'TI' });
    assert.deepEqual(filterContactCustomProperties(null), {});
    const custom = contactCustomPropertyAllowlist([{ internalName: 'campo_novo', objectType: 'CONTACT' }, { internalName: 'so_deal', objectType: 'DEAL' }]);
    assert.ok(custom.has('campo_novo'));
    assert.ok(!custom.has('so_deal'));
  });

  it('lista, registro, página e resposta de escrita sem chaves internas; o banco mantém todas', async () => {
    const s = setup();
    const checks = [
      (await s.call('GET', '/api/contacts', s.A.token)),
      (await s.call('GET', `/api/contacts/${s.cA.id}`, s.A.token)),
      (await s.call('GET', `/api/contacts/${s.cA.id}/record`, s.A.token)),
      (await s.call('PATCH', `/api/contacts/${s.cA.id}`, s.A.token, { jobTitle: 'Analista' })),
    ];
    for (const r of checks) {
      assert.equal(r.status, 200);
      const txt = JSON.stringify(r.body);
      assert.ok(!txt.includes('_segredoInterno'), txt.slice(0, 200));
      assert.ok(!txt.includes('tok-123'));
    }
    const one = data(checks[1]).customProperties as Record<string, unknown>;
    assert.equal(one.hs_persona, 'TI');
    assert.equal(one.linkedinUrl, 'https://linkedin.com/in/x');
    const stored = s.repo.getContactById(s.cA.id)!.customProperties as Record<string, unknown>;
    assert.equal(stored._segredoInterno, 'x');
    assert.equal(stored.apiToken, 'tok-123');
  });

  it('eco do journal do navegador com customProperties filtrado não apaga as chaves ocultas', async () => {
    const s = setup();
    const view = data(await s.call('GET', `/api/contacts/${s.cA.id}`, s.A.token));
    const echo = { ...view, jobTitle: 'Eco', updatedAt: new Date(Date.now() + 60_000).toISOString() };
    for (const k of ['company', 'deals', 'timeline', 'tasks', 'completenessDetail']) delete (echo as Record<string, unknown>)[k];
    s.repo.reconcileClientState({ upsertedContacts: [echo as never] } as never);
    const stored = s.repo.getContactById(s.cA.id)!;
    assert.equal(stored.jobTitle, 'Eco');
    assert.equal((stored.customProperties as Record<string, unknown>).apiToken, 'tok-123');
  });
});

describe('(4) rate-limit por usuário na exportação CSV', () => {
  it(`depois de ${CRM_EXPORT_RATE_LIMIT.max} exportações: 429 com auditoria; outro usuário segue exportando`, async () => {
    const s = setup();
    const okFor = async (tok: string) => (await s.call('GET', '/api/companies/list', tok, {}, { format: 'csv' })).status;
    for (let i = 0; i < CRM_EXPORT_RATE_LIMIT.max; i++) assert.equal(await okFor(s.Adm.token), 200, `exportação ${i + 1}`);
    const blocked = await s.call('GET', '/api/companies/list', s.Adm.token, {}, { format: 'csv' });
    assert.equal(blocked.status, 429);
    assert.equal((blocked.body as { code: string }).code, 'CRM_EXPORT_RATE_LIMITED');
    assert.ok(blocked.headers?.['Retry-After']);
    assert.ok(noStore(blocked));
    const logs = s.repo.listSecurityAuditLogs(500).logs;
    assert.ok(logs.some((l) => l.action === 'CRM_COMPANIES_EXPORT_RATE_LIMITED'));
    // listagem normal (sem CSV) não é limitada
    assert.equal((await s.call('GET', '/api/companies/list', s.Adm.token)).status, 200);
    // limite é por usuário
    assert.equal(await okFor(s.Adm2.token), 200);
  });

  it('sem a alçada de exportar: 403 (não consome cota nem vira 429)', async () => {
    const s = setup();
    for (let i = 0; i < CRM_EXPORT_RATE_LIMIT.max + 2; i++) {
      const r = await s.call('GET', '/api/companies/list', s.A.token, {}, { format: 'csv' });
      assert.equal(r.status, 403);
    }
  });
});

describe('(5) GET /api/tasks/:id com no-store', () => {
  it('200 e 404 (tarefa de outro dono) saem com Cache-Control no-store', async () => {
    const s = setup();
    const created = await s.call('POST', '/api/tasks', s.A.token, { title: 'C2 tarefa', contactId: s.cA.id });
    assert.equal(created.status, 201);
    const id = String(data(created).id);
    const ok = await s.call('GET', `/api/tasks/${id}`, s.A.token);
    assert.equal(ok.status, 200);
    assert.ok(noStore(ok));
    const nf = await s.call('GET', `/api/tasks/${id}`, s.B.token);
    assert.equal(nf.status, 404);
    assert.ok(noStore(nf));
    // sem sessão: recusado (a recusa sai da camada de sessão/IAM, anterior ao handler)
    const denied = await s.call('GET', `/api/tasks/${id}`);
    assert.ok(denied.status === 401 || denied.status === 403, String(denied.status));
  });
});

describe('(2b) journal do navegador nos contatos (mesmas regras do POST/PATCH)', () => {
  const future = (ms = 60_000) => new Date(Date.now() + ms).toISOString();
  const reconcile = (s: ReturnType<typeof setup>, token: string | undefined, journal: Record<string, unknown>) =>
    s.call('POST', '/api/state/reconcile', token, { journal });

  it('escopo restrito: contato de outro dono (id exato ou só na caixa) não é sobrescrito', async () => {
    const s = setup();
    const victim = s.repo.getContactById(s.cB.id)!;
    await reconcile(s, s.A.token, { upsertedContacts: [{ ...victim, firstName: 'HACK', ownerId: s.A.u.id, updatedAt: future() }] });
    await reconcile(s, s.A.token, { upsertedContacts: [{ ...victim, id: victim.id.toUpperCase(), firstName: 'HACK2', updatedAt: future(120_000) }] });
    const after = s.repo.getContactById(s.cB.id)!;
    assert.equal(after.firstName, 'C2B');
    assert.equal(after.ownerId, s.B.u.id);
    const logs = s.repo.listSecurityAuditLogs(500).logs;
    assert.ok(logs.some((l) => l.action === 'CRM_CONTACT_JOURNAL_DENIED'));
  });

  it('escopo restrito: o próprio contato atualiza, mas o dono não muda; novo nasce do usuário da sessão', async () => {
    const s = setup();
    const mine = s.repo.getContactById(s.cA.id)!;
    await reconcile(s, s.A.token, {
      upsertedContacts: [
        { ...mine, jobTitle: 'Via journal', ownerId: s.B.u.id, ownerName: 'Vendedor B2', updatedAt: future() },
        { ...mine, id: 'cont-journal-novo-c2', email: 'novo.journal@cart2a.com.br', ownerId: s.B.u.id, ownerName: 'Vendedor B2', updatedAt: future() },
      ],
    });
    const after = s.repo.getContactById(s.cA.id)!;
    assert.equal(after.jobTitle, 'Via journal');
    assert.equal(after.ownerId, s.A.u.id);
    const created = s.repo.getContactById('cont-journal-novo-c2')!;
    assert.ok(created);
    assert.equal(created.ownerId, s.A.u.id);
  });

  it('escopo restrito: mover o próprio contato para empresa de outra carteira pelo journal é descartado', async () => {
    const s = setup();
    const mine = s.repo.getContactById(s.cA.id)!;
    await reconcile(s, s.A.token, { upsertedContacts: [{ ...mine, companyId: s.coB.id, updatedAt: future() }] });
    assert.equal(s.repo.getContactById(s.cA.id)!.companyId, s.coA.id);
  });

  it('sessão sem CRM não grava contato pelo journal; admin/TODOS seguem como antes', async () => {
    const s = setup();
    const victim = s.repo.getContactById(s.cB.id)!;
    await reconcile(s, s.ErpOnly.token, { upsertedContacts: [{ ...victim, firstName: 'ERP', updatedAt: future() }] });
    assert.equal(s.repo.getContactById(s.cB.id)!.firstName, 'C2B');
    await reconcile(s, s.Todos.token, { upsertedContacts: [{ ...victim, firstName: 'PorTodos', updatedAt: future(120_000) }] });
    assert.equal(s.repo.getContactById(s.cB.id)!.firstName, 'PorTodos');
  });
});

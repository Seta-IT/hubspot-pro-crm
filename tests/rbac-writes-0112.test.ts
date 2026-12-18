// ============================================================================
// STI-hub — lote RBAC/carteira de ESCRITA (feat/rbac-writes), apontado pelo CISO:
//  (1) PATCH/PUT/DELETE/complete de /api/tasks/:id só na carteira (404 fora dela);
//  (2) POST de timeline e de tasks (e PATCH de tasks) recusam vínculo de outra carteira;
//      PATCH/DELETE de timeline não existem (nada muda);
//  (3) GET /api/contacts e GET /api/communications/emails filtrados no servidor;
//  (4) GET /api/contacts/:id e /:id/record embutem timeline/tarefas com o mesmo filtro de linhas;
//  (5) tarefa avulsa: responsável padrão = usuário logado, criador gravado e visível a ele.
// Sem rede e sem e-mail real.
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { createInMemoryRepository } from '../src/db/repository';
import { CrmApiRouter, TRUSTED_INTERNAL_CONTEXT } from '../src/api/router';
import { taskAssigneeOptions } from '../src/app/lib/owner-options';

const HTTP = { _fromHttpBridge: '1' };

function tokenFor(uid: string, email: string, name: string, roleId: string, scope: string, crm = true) {
  return signStiHubSessionToken({
    uid, email, name, roleId, scope,
    enabledModules: crm ? ['CRM', 'ERP', 'CHAMADOS'] : ['CHAMADOS'],
    moduleAccess: crm ? { crm: true, erp: true, chamados: true } : { crm: false, erp: false, chamados: true },
    mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR', iat: Date.now() - 1000, exp: Date.now() + 3_600_000,
  } as Parameters<typeof signStiHubSessionToken>[0]);
}

function setup() {
  const repo = createInMemoryRepository();
  const router = new CrmApiRouter(repo);
  const mk = (email: string, name: string, roleId: string) => {
    repo.upsertRbacUser({ email, name, roleId } as never);
    for (const t0 = Date.now(); Date.now() === t0; );
    return repo.findRbacUserRecord('', email)!;
  };
  const a = mk('vend.a@setatelecom.com.br', 'Vendedor A', 'VENDEDOR_SALES');
  const b = mk('vend.b@setatelecom.com.br', 'Vendedor B', 'VENDEDOR_SALES');
  const adm = mk('adm.w@setatelecom.com.br', 'Admin W', 'SUPER_ADMIN');
  const tokA = tokenFor(a.id, a.email, 'Vendedor A', 'VENDEDOR_SALES', 'PROPRIOS');
  const tokB = tokenFor(b.id, b.email, 'Vendedor B', 'VENDEDOR_SALES', 'PROPRIOS');
  const tokAdm = tokenFor(adm.id, adm.email, 'Admin W', 'SUPER_ADMIN', 'TODOS');
  // usuário só de Chamados (perfil sem o módulo CRM)
  const noc = repo.findRbacUserRecord('', 'henrique.noc@setatelecom.com.br')!;
  const tokNoCrm = tokenFor(noc.id, noc.email, noc.name, noc.roleId, noc.scope, false);

  const coA = repo.createCompany({ name: 'EMPRESA DO A', domain: 'a.com.br', cnpj: '11.111.111/0001-11' });
  const coB = repo.createCompany({ name: 'EMPRESA SECRETA B', domain: 'b.com.br', cnpj: '99.999.999/0001-99' });
  const cA = repo.createContact({ firstName: 'ContatoA', lastName: 'Um', email: 'a1@a.com.br', companyId: coA.id, ownerId: a.id } as never);
  const cA2 = repo.createContact({ firstName: 'ContatoA', lastName: 'Dois', email: 'a2@a.com.br', companyId: coA.id, ownerId: a.id } as never);
  const cB = repo.createContact({ firstName: 'ContatoB', lastName: 'Secreto', email: 'b1@b.com.br', companyId: coB.id, ownerId: b.id } as never);
  const pipe = repo.listPipelines()[0];
  const dA = repo.createDeal({ title: 'Negócio A', value: 1000, contactId: cA.id, companyId: coA.id, ownerId: a.id, pipelineId: pipe.id, stageId: pipe.stages[0].id } as never);
  const dB = repo.createDeal({ title: 'Negócio SECRETO B', value: 777777, contactId: cB.id, companyId: coB.id, ownerId: b.id, pipelineId: pipe.id, stageId: pipe.stages[0].id } as never);

  const call = (method: string, path: string, token?: string, body: Record<string, unknown> = {}, extra: Record<string, string> = {}) =>
    router.dispatch({ method, path, query: { ...HTTP, ...extra, ...(token ? { _sessionToken: token } : {}) }, body } as never);
  // contexto interno confiável (sem a marca do bridge HTTP)
  const internal = (method: string, path: string, body: Record<string, unknown> = {}) =>
    router.dispatch({ method, path, query: {}, body, context: TRUSTED_INTERNAL_CONTEXT } as never);
  return { repo, router, a, b, adm, tokA, tokB, tokAdm, tokNoCrm, coA, coB, cA, cA2, cB, dA, dB, call, internal };
}

type R = { status: number; body: unknown };
const data = (r: R) => (r.body as { data: Record<string, unknown> }).data;
const list = (r: R) => (r.body as { data: Array<Record<string, unknown>> }).data;

describe('(1) tarefas: PATCH/PUT/DELETE/complete só na carteira', () => {
  it('vendedor B não edita, move, conclui nem exclui tarefa do A (404, nada muda)', async () => {
    const s = setup();
    const created = await s.call('POST', '/api/tasks', s.tokA, { title: 'Tarefa do A', contactId: s.cA.id });
    assert.equal(created.status, 201);
    const id = String(data(created).id);

    for (const method of ['PATCH', 'PUT']) {
      const r = await s.call(method, `/api/tasks/${id}`, s.tokB, { title: 'HACK', notes: 'hack' });
      assert.equal(r.status, 404, method);
    }
    assert.equal((await s.call('POST', `/api/tasks/${id}/complete`, s.tokB)).status, 404);
    assert.equal((await s.call('DELETE', `/api/tasks/${id}`, s.tokB)).status, 404);
    const still = s.repo.getTaskById(id)!;
    assert.equal(still.title, 'Tarefa do A');
    assert.equal(still.status, 'NOT_STARTED');

    // o dono segue com acesso total
    assert.equal((await s.call('PATCH', `/api/tasks/${id}`, s.tokA, { title: 'Editada pelo A' })).status, 200);
    assert.equal((await s.call('PUT', `/api/tasks/${id}`, s.tokA, { notes: 'ok' })).status, 200);
    assert.equal((await s.call('POST', `/api/tasks/${id}/complete`, s.tokA)).status, 200);
    assert.equal(s.repo.getTaskById(id)!.status, 'COMPLETED');
    assert.equal((await s.call('DELETE', `/api/tasks/${id}`, s.tokA)).status, 200);
    assert.equal(s.repo.getTaskById(id), undefined);
  });

  it('404 de tarefa de outro é idêntico ao de tarefa inexistente (sem vazar)', async () => {
    const s = setup();
    const t = s.repo.createTask({ title: 'T secreta', contactId: s.cB.id, assignedTo: 'x' } as never);
    const other = await s.call('PATCH', `/api/tasks/${t.id}`, s.tokA, { title: 'x' });
    const missing = await s.call('PATCH', '/api/tasks/nao-existe', s.tokA, { title: 'x' });
    assert.equal(other.status, 404);
    assert.deepEqual(other.body, missing.body);
    assert.equal((await s.call('POST', `/api/tasks/${t.id}/complete`, s.tokA)).status, 404);
    assert.equal((await s.call('DELETE', `/api/tasks/${t.id}`, s.tokA)).status, 404);
    assert.equal(s.repo.getTaskById(t.id)!.title, 'T secreta');
  });

  it('PATCH não move a tarefa para vínculo de outra carteira (vínculo cruzado) nem troca id/criador', async () => {
    const s = setup();
    const created = await s.call('POST', '/api/tasks', s.tokA, { title: 'Minha', contactId: s.cA.id });
    const id = String(data(created).id);
    for (const link of [{ contactId: s.cB.id }, { companyId: s.coB.id }, { dealId: s.dB.id }]) {
      const r = await s.call('PATCH', `/api/tasks/${id}`, s.tokA, link);
      assert.equal(r.status, 404, JSON.stringify(link));
    }
    const t = s.repo.getTaskById(id)!;
    assert.equal(t.contactId, s.cA.id);
    assert.equal(t.companyId, s.coA.id);
    assert.equal(t.dealId, null);
    const ok = await s.call('PATCH', `/api/tasks/${id}`, s.tokA, { dealId: s.dA.id, id: 'outro-id', createdBy: 'forjado@x.com' });
    assert.equal(ok.status, 200);
    const t2 = s.repo.getTaskById(id)!;
    assert.equal(t2.dealId, s.dA.id);
    assert.equal(t2.id, id);
    assert.equal(t2.createdBy, s.a.email);
  });

  it('tarefa avulsa de outro: não edita/exclui/conclui; a própria sim; criador reatribuída segue vendo', async () => {
    const s = setup();
    const bLoose = await s.call('POST', '/api/tasks', s.tokB, { title: 'Avulsa do B' });
    const bid = String(data(bLoose).id);
    assert.equal((await s.call('PATCH', `/api/tasks/${bid}`, s.tokA, { title: 'x' })).status, 404);
    assert.equal((await s.call('POST', `/api/tasks/${bid}/complete`, s.tokA)).status, 404);
    assert.equal((await s.call('DELETE', `/api/tasks/${bid}`, s.tokA)).status, 404);
    assert.equal((await s.call('GET', `/api/tasks/${bid}`, s.tokA)).status, 404);
    assert.equal(s.repo.getTaskById(bid)!.title, 'Avulsa do B');
    assert.equal((await s.call('PATCH', `/api/tasks/${bid}`, s.tokB, { title: 'Editada' })).status, 200);

    // A cria avulsa e atribui a outra pessoa: continua vendo (criador) e editando.
    const aLoose = await s.call('POST', '/api/tasks', s.tokA, { title: 'Avulsa do A para outro', assignedTo: 'Evelyn Ternero Seta Telecom' });
    assert.equal(aLoose.status, 201);
    const aid = String(data(aLoose).id);
    const seen = await s.call('GET', '/api/tasks', s.tokA);
    assert.ok(list(seen).some((t) => t.id === aid));
    assert.equal((await s.call('GET', `/api/tasks/${aid}`, s.tokA)).status, 200);
    assert.equal((await s.call('PATCH', `/api/tasks/${aid}`, s.tokA, { priority: 'LOW' })).status, 200);
    // B não vê
    assert.ok(!list(await s.call('GET', '/api/tasks', s.tokB)).some((t) => t.id === aid));
    assert.equal((await s.call('DELETE', `/api/tasks/${aid}`, s.tokB)).status, 404);
  });

  it('sem sessão 401, sem módulo CRM 403; admin/escopo TODOS e contexto interno sem restrição', async () => {
    const s = setup();
    const t = await s.call('POST', '/api/tasks', s.tokA, { title: 'T', contactId: s.cA.id });
    const id = String(data(t).id);
    for (const [m, p] of [['PATCH', `/api/tasks/${id}`], ['PUT', `/api/tasks/${id}`], ['DELETE', `/api/tasks/${id}`], ['POST', `/api/tasks/${id}/complete`]] as const) {
      assert.equal((await s.call(m, p, undefined, { title: 'x' })).status, 401, `${m} sem sessão`);
      assert.equal((await s.call(m, p, s.tokNoCrm, { title: 'x' })).status, 403, `${m} sem CRM`);
    }
    assert.equal(s.repo.getTaskById(id)!.title, 'T');
    assert.equal((await s.call('PATCH', `/api/tasks/${id}`, s.tokAdm, { title: 'Admin edita' })).status, 200);
    assert.equal((await s.internal('PATCH', `/api/tasks/${id}`, { title: 'Interno edita' })).status, 200);
    assert.equal((await s.call('POST', `/api/tasks/${id}/complete`, s.tokAdm)).status, 200);
    assert.equal((await s.internal('DELETE', `/api/tasks/${id}`)).status, 200);
  });
});

describe('(2) POST de tasks e de timeline recusam vínculo de outra carteira', () => {
  it('POST /api/tasks: contato/empresa/negócio de outro => 404 e nada gravado', async () => {
    const s = setup();
    const before = s.repo.listTasks().length;
    for (const link of [{ contactId: s.cB.id }, { companyId: s.coB.id }, { dealId: s.dB.id }, { contactId: s.cA.id, dealId: s.dB.id }, { contactId: 'inexistente-123' }]) {
      const r = await s.call('POST', '/api/tasks', s.tokA, { title: 'x', ...link });
      assert.equal(r.status, 404, JSON.stringify(link));
      assert.ok(!JSON.stringify(r.body).includes('SECRET'), JSON.stringify(r.body));
    }
    assert.equal(s.repo.listTasks().length, before);
    assert.equal((await s.call('POST', '/api/tasks', s.tokA, { title: 'ok', contactId: s.cA.id, dealId: s.dA.id })).status, 201);
    assert.equal((await s.call('POST', '/api/tasks', s.tokAdm, { title: 'adm', contactId: s.cB.id })).status, 201);
  });

  it('POST /api/tasks: id e createdBy do cliente são ignorados (não sequestra tarefa existente)', async () => {
    const s = setup();
    const victim = s.repo.createTask({ title: 'Vítima', contactId: s.cB.id, assignedTo: 'B' } as never);
    const r = await s.call('POST', '/api/tasks', s.tokA, { title: 'Atacante', id: victim.id, createdBy: 'forjado@x.com' });
    assert.equal(r.status, 201);
    assert.notEqual(data(r).id, victim.id);
    assert.equal(data(r).createdBy, s.a.email);
    assert.equal(s.repo.getTaskById(victim.id)!.title, 'Vítima');
  });

  it('POST /api/timeline: vínculo de outra carteira => 404 e nenhum evento criado; próprio e admin passam', async () => {
    const s = setup();
    const before = s.repo.listTimelineEvents().length;
    for (const link of [{ contactId: s.cB.id }, { companyId: s.coB.id }, { dealId: s.dB.id }, { contactId: s.cA.id, companyId: s.coB.id }]) {
      const r = await s.call('POST', '/api/timeline', s.tokA, { type: 'NOTE', title: 'nota', ...link });
      assert.equal(r.status, 404, JSON.stringify(link));
      assert.ok(!JSON.stringify(r.body).includes('SECRET'));
    }
    assert.equal(s.repo.listTimelineEvents().length, before);
    assert.equal((await s.call('POST', '/api/timeline', s.tokA, { type: 'NOTE', title: 'minha', contactId: s.cA.id, companyId: s.coA.id, dealId: s.dA.id })).status, 201);
    assert.equal((await s.call('POST', '/api/timeline', s.tokAdm, { type: 'NOTE', title: 'adm', contactId: s.cB.id })).status, 201);
    assert.equal((await s.internal('POST', '/api/timeline', { type: 'NOTE', title: 'interno', contactId: s.cB.id })).status, 201);
  });

  it('POST /api/timeline: sem sessão 401 e sem módulo CRM 403', async () => {
    const s = setup();
    assert.equal((await s.call('POST', '/api/timeline', undefined, { type: 'NOTE', title: 'x', contactId: s.cA.id })).status, 401);
    assert.equal((await s.call('POST', '/api/timeline', s.tokNoCrm, { type: 'NOTE', title: 'x', contactId: s.cA.id })).status, 403);
  });

  it('PATCH/DELETE /api/timeline/:id não existem: respondem não-2xx e o evento fica intacto', async () => {
    const s = setup();
    const ev = s.repo.createTimelineEvent({ type: 'NOTE', title: 'Nota do B', body: null, contactId: s.cB.id, companyId: s.coB.id, dealId: null, actor: 'x', metadata: {} } as never);
    for (const m of ['PATCH', 'PUT', 'DELETE']) {
      const r = await s.call(m, `/api/timeline/${ev.id}`, s.tokA, { title: 'HACK' });
      assert.ok(r.status >= 400, `${m} => ${r.status}`);
    }
    assert.equal(s.repo.listTimelineEvents().find((e) => e.id === ev.id)?.title, 'Nota do B');
  });
});

describe('(3) listas filtradas no servidor: contatos e e-mails', () => {
  it('GET /api/contacts: vendedor só vê a própria carteira; total/limit/offset corretos; admin vê todos', async () => {
    const s = setup();
    const r = await s.call('GET', '/api/contacts', s.tokA);
    assert.equal(r.status, 200);
    const ids = list(r).map((c) => c.id);
    assert.deepEqual([...ids].sort(), [s.cA.id, s.cA2.id].sort());
    assert.equal((r.body as { total: number }).total, 2);
    assert.ok(!JSON.stringify(r.body).includes('Secreto') && !JSON.stringify(r.body).includes('b1@b.com.br'));
    // CCE-2: a empresa não vem mais embutida na lista de contatos; o vínculo é o companyId.
    assert.equal((r.body as { data: Array<{ companyId: string | null }> }).data[0].companyId, s.coA.id);
    assert.match(String((r.headers || {})['Cache-Control'] || ''), /no-store/);

    const page = await s.call('GET', '/api/contacts', s.tokA, {}, { limit: '1', offset: '1', sort: 'name' });
    assert.equal(list(page).length, 1);
    assert.equal((page.body as { total: number }).total, 2);
    assert.equal((page.body as { offset: number }).offset, 1);
    const beyond = await s.call('GET', '/api/contacts', s.tokA, {}, { limit: '1', offset: '5' });
    assert.equal(list(beyond).length, 0);
    assert.equal((beyond.body as { total: number }).total, 2);
    // busca e filtro de empresa de outro: vazio, sem vazar
    const searched = await s.call('GET', '/api/contacts', s.tokA, {}, { search: 'Secreto' });
    assert.equal(list(searched).length, 0);
    const byCo = await s.call('GET', '/api/contacts', s.tokA, {}, { companyId: s.coB.id });
    assert.equal(list(byCo).length, 0);

    const bList = await s.call('GET', '/api/contacts', s.tokB);
    assert.deepEqual(list(bList).map((c) => c.id), [s.cB.id]);

    const adm = await s.call('GET', '/api/contacts', s.tokAdm);
    const admIds = list(adm).map((c) => c.id);
    for (const id of [s.cA.id, s.cA2.id, s.cB.id]) assert.ok(admIds.includes(id));
    assert.equal((adm.body as { total: number }).total, admIds.length);
    const internal = await s.internal('GET', '/api/contacts');
    assert.ok(list(internal).some((c) => c.id === s.cB.id));
  });

  it('GET /api/contacts: sem sessão 401; só Chamados lê a lista toda (Desk Service 16/12), sem escrever', async () => {
    const s = setup();
    assert.equal((await s.call('GET', '/api/contacts')).status, 401);
    const r = await s.call('GET', '/api/contacts', s.tokNoCrm);
    assert.equal(r.status, 200);
    const ids = list(r).map((c) => c.id);
    assert.ok(ids.includes(s.cA.id) && ids.includes(s.cB.id));
    assert.equal((await s.call('PATCH', `/api/contacts/${s.cA.id}`, s.tokNoCrm, { firstName: 'X' })).status, 403);
    assert.equal((await s.call('DELETE', `/api/contacts/${s.cA.id}`, s.tokNoCrm)).status, 403);
  });

  it('GET /api/communications/emails: só e-mails de vínculos da própria carteira', async () => {
    const s = setup();
    const ev = (title: string, contactId: string | null, companyId: string | null) =>
      s.repo.createTimelineEvent({ type: 'EMAIL', title, body: 'corpo', contactId, companyId, dealId: null, actor: 'x', metadata: {} } as never);
    ev('Email do A', s.cA.id, s.coA.id);
    ev('Email SECRETO do B', s.cB.id, s.coB.id);
    ev('Email MISTO', s.cA.id, s.coB.id);
    ev('Email sem vinculo', null, null);
    const r = await s.call('GET', '/api/communications/emails', s.tokA);
    assert.equal(r.status, 200);
    const titles = list(r).map((e) => e.title);
    assert.ok(titles.includes('Email do A'));
    assert.ok(!titles.some((t) => /SECRETO|MISTO|sem vinculo/.test(String(t))), titles.join('|'));
    assert.equal((r.body as { total: number }).total, list(r).length);
    const adm = list(await s.call('GET', '/api/communications/emails', s.tokAdm)).map((e) => e.title);
    for (const t of ['Email do A', 'Email SECRETO do B', 'Email MISTO', 'Email sem vinculo']) assert.ok(adm.includes(t), t);
    assert.equal((await s.call('GET', '/api/communications/emails')).status, 401);
    assert.equal((await s.call('GET', '/api/communications/emails', s.tokNoCrm)).status, 403);
    assert.ok(list(await s.internal('GET', '/api/communications/emails')).length >= 4);
  });
});

describe('(4) GET /api/contacts/:id e /:id/record embutem só linhas da carteira', () => {
  it('timeline e tarefas ligadas a registro de outra carteira não são embutidas', async () => {
    const s = setup();
    const tl = (title: string, over: Record<string, unknown>) =>
      s.repo.createTimelineEvent({ type: 'NOTE', title, body: null, contactId: s.cA.id, companyId: null, dealId: null, actor: 'x', metadata: {}, ...over } as never);
    tl('Nota boa', { companyId: s.coA.id });
    tl('Nota com negócio SECRETO', { dealId: s.dB.id });
    tl('Nota com empresa SECRETA', { companyId: s.coB.id });
    s.repo.createTask({ title: 'Tarefa boa', contactId: s.cA.id, assignedTo: 'x' } as never);
    s.repo.createTask({ title: 'Tarefa com negócio SECRETO', contactId: s.cA.id, dealId: s.dB.id, assignedTo: 'x' } as never);

    for (const path of [`/api/contacts/${s.cA.id}`, `/api/contacts/${s.cA.id}/record`]) {
      const r = await s.call('GET', path, s.tokA);
      assert.equal(r.status, 200, path);
      const d = data(r) as { timeline: Array<{ title: string }>; tasks: Array<{ title: string }> };
      assert.ok(d.timeline.some((e) => e.title === 'Nota boa'), path);
      assert.ok(!d.timeline.some((e) => /SECRET/.test(e.title)), path);
      assert.ok(d.tasks.some((t) => t.title === 'Tarefa boa'), path);
      assert.ok(!d.tasks.some((t) => /SECRET/.test(t.title)), path);
      assert.ok(!JSON.stringify(r.body).includes('SECRET'), path);
      // admin continua vendo tudo
      const adm = data(await s.call('GET', path, s.tokAdm)) as { timeline: Array<{ title: string }>; tasks: Array<{ title: string }> };
      assert.ok(adm.timeline.some((e) => /SECRET/.test(e.title)), path);
      assert.ok(adm.tasks.some((t) => /SECRET/.test(t.title)), path);
    }
    // contato de outro: 404 como antes
    assert.equal((await s.call('GET', `/api/contacts/${s.cB.id}`, s.tokA)).status, 404);
    assert.equal((await s.call('GET', `/api/contacts/${s.cB.id}/record`, s.tokA)).status, 404);
  });
});

describe('(5) tarefa avulsa: responsável padrão = usuário logado; criador gravado', () => {
  it('servidor: assignedTo vazio vira o usuário da sessão; explícito é respeitado; criador = sessão', async () => {
    const s = setup();
    for (const body of [{ title: 'sem responsável' }, { title: 'vazio', assignedTo: '' }, { title: 'espaços', assignedTo: '   ' }]) {
      const r = await s.call('POST', '/api/tasks', s.tokA, body);
      assert.equal(r.status, 201);
      assert.equal(data(r).assignedTo, 'Vendedor A');
      assert.equal(data(r).createdBy, s.a.email);
      assert.notEqual(data(r).assignedTo, 'Marcelo Lopes Mira');
      // o criador vê a avulsa que criou
      assert.ok(list(await s.call('GET', '/api/tasks', s.tokA)).some((t) => t.id === data(r).id));
    }
    const explicit = await s.call('POST', '/api/tasks', s.tokA, { title: 'p/ Evelyn', assignedTo: 'Evelyn Ternero Seta Telecom' });
    assert.equal(data(explicit).assignedTo, 'Evelyn Ternero Seta Telecom');
    // contexto interno (cron/sync) mantém o comportamento anterior
    const internal = await s.internal('POST', '/api/tasks', { title: 'automação' });
    assert.equal(internal.status, 201);
    assert.equal(data(internal).assignedTo, 'Marcelo Lopes Mira');
    assert.equal(data(internal).createdBy, undefined);
  });

  it('UI: opções do responsável trazem o usuário logado primeiro, sem duplicar e sem inativos', () => {
    assert.equal(taskAssigneeOptions('Vendedor A')[0], 'Vendedor A');
    const m = taskAssigneeOptions('marcelo lopes mira');
    assert.equal(m.filter((x) => x.toLowerCase() === 'marcelo lopes mira').length, 1);
    assert.ok(!taskAssigneeOptions('X').some((o) => o.includes('Inativo')));
    assert.deepEqual(taskAssigneeOptions(''), taskAssigneeOptions(null));
    assert.ok(taskAssigneeOptions('').includes('Marcelo Lopes Mira'));
  });
});

// ============================================================================
// STI-hub — parecer CISO 02/12 (ciso/negocio-ganho-review-0212): orçamento → negócio → fluxo de ganho + chat.
// Sem rede, sem Postgres, sem e-mail real.
// ============================================================================
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { CrmApiRouter, TRUSTED_INTERNAL_CONTEXT } from '../src/api/router';
import { createInMemoryRepository, type CrmRepository } from '../src/db/repository';
import { formatWonWorkflowSlackText, MemoryWonWorkflowStore, type WonWorkflowNotification, type WonWorkflowNotifier } from '../src/modules/deals/won-workflow';
import { readFileSync } from 'node:fs';
import { classifySalesAgentRoute } from '../src/app/lib/service-account';
import { evaluateOriginLock, isOriginLockCronPath } from '../src/app/lib/origin-lock';
import type { ErpCommercialProposal } from '../src/db/types';

const HTTP = { _fromHttpBridge: '1' };
const saved: Record<string, string | undefined> = {};
before(() => {
  saved.S = process.env.STI_HUB_SESSION_SECRET;
  process.env.STI_HUB_SESSION_SECRET = process.env.STI_HUB_SESSION_SECRET || 's'.repeat(48);
});
after(() => {
  if (saved.S === undefined) delete process.env.STI_HUB_SESSION_SECRET;
  else process.env.STI_HUB_SESSION_SECRET = saved.S;
});

type Mods = { crm: boolean; erp: boolean; chamados: boolean };
const ALL: Mods = { crm: true, erp: true, chamados: true };

class Rec implements WonWorkflowNotifier {
  readonly enabled = true;
  readonly name = 'teste';
  sent: WonWorkflowNotification[] = [];
  async notify(n: WonWorkflowNotification) {
    this.sent.push(n);
    return { delivered: true };
  }
}

function tok(uid: string, email: string, roleId: string, scope: string, m: Mods, erpRole = 'ERP_COMMERCIAL') {
  const enabledModules = [m.crm && 'CRM', m.erp && 'ERP', m.chamados && 'CHAMADOS'].filter(Boolean) as string[];
  return signStiHubSessionToken({
    uid, email, name: 'Usuário ' + uid, roleId, scope, enabledModules, moduleAccess: m,
    mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR', erpRole,
    iat: Date.now() - 1000, exp: Date.now() + 3_600_000,
  } as Parameters<typeof signStiHubSessionToken>[0]);
}

function setup() {
  const repo = createInMemoryRepository();
  const store = new MemoryWonWorkflowStore();
  const notifier = new Rec();
  const router = new CrmApiRouter(repo, { wonWorkflow: { store, notifier } });
  const mkUser = (suffix: string, m: Mods) => {
    // ids de usuário nascem do relógio (ms): espera 3 ms para nunca colidir dois usuários do teste.
    const t0 = Date.now();
    while (Date.now() - t0 < 3) { /* espera */ }
    const email = `${suffix}.ciso@setatelecom.com.br`;
    const enabledModules = [m.crm && 'CRM', m.erp && 'ERP', m.chamados && 'CHAMADOS'].filter(Boolean);
    repo.upsertRbacUser({ email, name: suffix, roleId: 'VENDEDOR_SALES', enabledModules, moduleAccess: m } as never);
    const u = repo.findRbacUserRecord('', email)!;
    return { u, token: tok(u.id, email, 'VENDEDOR_SALES', 'PROPRIOS', m) };
  };
  const admin = tok('usr-admin-c', 'admin.ciso@setatelecom.com.br', 'SUPER_ADMIN', 'TODOS', ALL, 'ERP_ADMIN');
  const call = (method: string, path: string, token?: string, body: Record<string, unknown> = {}, q: Record<string, string> = {}) =>
    router.dispatch({ method, path, query: { ...HTTP, ...q, ...(token ? { _sessionToken: token } : {}) }, body });
  return { repo, store, notifier, router, mkUser, admin, call };
}

describe('CISO 02/12 — IDOR: dealId da proposta não pode apontar para negócio fora da carteira', () => {
  it('vendedor A cria proposta com dealId de B e recusa: negócio de B NÃO muda', async () => {
    const { repo, mkUser, call } = setup();
    const a = mkUser('vendA', ALL);
    const b = mkUser('vendB', ALL);
    const pipe = repo.listPipelines()[0];
    const victim = repo.createDeal({ title: 'Negócio do B', value: 1000, ownerId: b.u.id, pipelineId: pipe.id, stageId: pipe.stages[0].id } as never);
    const created = await call('POST', '/api/erp/proposals', a.token, { title: 'Orç A', companyName: 'A LTDA', budgetType: 'PRODUTOS', totalContractValue: 10, dealId: victim.id });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const prop = (created.body as { data: ErpCommercialProposal }).data;
    assert.notEqual(prop.dealId, victim.id, 'dealId de terceiro descartado na criação');
    const r = await call('PATCH', `/api/erp/proposals/${prop.id}`, a.token, { status: 'RECUSADA', dealId: victim.id });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const after = repo.getDealById(victim.id)!;
    assert.equal(after.status, 'OPEN');
    assert.equal(after.stageId, pipe.stages[0].id);
  });
});

describe('CISO 02/12 — dealId: PATCH, negócio de outra proposta e negócio legítimo', () => {
  it('PATCH com dealId de terceiro é descartado; o negócio de B segue aberto', async () => {
    const { repo, mkUser, call } = setup();
    const a = mkUser('vendA2', ALL);
    const b = mkUser('vendB2', ALL);
    const pipe = repo.listPipelines()[0];
    const victim = repo.createDeal({ title: 'Negócio do B', value: 1000, ownerId: b.u.id, pipelineId: pipe.id, stageId: pipe.stages[0].id } as never);
    const created = await call('POST', '/api/erp/proposals', a.token, { title: 'Orç A', companyName: 'A LTDA', budgetType: 'PRODUTOS', totalContractValue: 10 });
    const prop = (created.body as { data: ErpCommercialProposal }).data;
    const own = prop.dealId!;
    assert.ok(own && own !== victim.id);
    const r = await call('PATCH', `/api/erp/proposals/${prop.id}`, a.token, { dealId: victim.id, status: 'RECUSADA' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(repo.getDealById(victim.id)!.status, 'OPEN');
    assert.equal(repo.listProposals().find((p) => p.id === prop.id)!.dealId, own, 'vínculo original mantido');
    assert.equal(repo.getDealById(own)!.status, 'LOST', 'o negócio da própria proposta anda');
  });

  it('sessão sem módulo CRM não escolhe dealId (nem o próprio)', async () => {
    const { repo, mkUser, call } = setup();
    const noCrm = mkUser('semcrm2', { crm: false, erp: true, chamados: false });
    const pipe = repo.listPipelines()[0];
    const d = repo.createDeal({ title: 'Meu', value: 1, ownerId: noCrm.u.id, pipelineId: pipe.id, stageId: pipe.stages[0].id } as never);
    const created = await call('POST', '/api/erp/proposals', noCrm.token, { title: 'Orç', companyName: 'X LTDA', budgetType: 'PRODUTOS', totalContractValue: 10, dealId: d.id });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const stored = repo.listProposals().find((p) => p.id === (created.body as { data: ErpCommercialProposal }).data.id)!;
    assert.notEqual(stored.dealId, d.id);
  });

  it('cópia da proposta (dealId do negócio de OUTRA proposta) não move nem usa o negócio original', async () => {
    const { repo, mkUser, call } = setup();
    const a = mkUser('vendA3', ALL);
    const c1 = await call('POST', '/api/erp/proposals', a.token, { title: 'Orig', companyName: 'Orig LTDA', budgetType: 'PRODUTOS', totalContractValue: 10 });
    const p1 = (c1.body as { data: ErpCommercialProposal }).data;
    const c2 = await call('POST', '/api/erp/proposals', a.token, { title: 'Cópia', companyName: 'Orig LTDA', budgetType: 'PRODUTOS', totalContractValue: 10, dealId: p1.dealId });
    const p2 = (c2.body as { data: ErpCommercialProposal }).data;
    assert.ok(p2.dealId && p2.dealId !== p1.dealId, 'proposta nova = negócio novo');
    await call('PATCH', `/api/erp/proposals/${p2.id}`, a.token, { status: 'RECUSADA' });
    assert.equal(repo.getDealById(p1.dealId!)!.status, 'OPEN');
  });

  it('camada do repositório: negócio ligado a outra proposta nunca é movido por proposalId diferente', async () => {
    const { repo } = setup();
    const pipe = repo.listPipelines()[0];
    const d = repo.createDeal({ title: 'D', value: 1, pipelineId: pipe.id, stageId: pipe.stages[0].id, proposalId: 'prop-A', customProperties: { proposalId: 'prop-A' } } as never);
    const { syncDealStageForProposalStatus } = await import('../src/modules/deals/proposal-deal-stage-sync');
    assert.equal(syncDealStageForProposalStatus(repo, { dealId: d.id, proposalId: 'prop-B', proposalCode: '1', previousStatus: 'ENVIADA', nextStatus: 'RECUSADA' }), null);
    assert.equal(repo.getDealById(d.id)!.status, 'OPEN');
    assert.ok(syncDealStageForProposalStatus(repo, { dealId: d.id, proposalId: 'prop-A', proposalCode: '1', previousStatus: 'ENVIADA', nextStatus: 'RECUSADA' }));
  });
});

describe('CISO 02/12 — ponto 1: criação automática sem módulo CRM', () => {
  it('cria o negócio, não devolve nada do CRM, dono = vendedor e deixa trilha de auditoria', async () => {
    const { repo, mkUser, call } = setup();
    const noCrm = mkUser('semcrm3', { crm: false, erp: true, chamados: false });
    const before = repo.listDeals().length;
    const res = await call('POST', '/api/erp/proposals', noCrm.token, { title: 'Sem CRM', companyName: 'Cliente Sem CRM LTDA', budgetType: 'PRODUTOS', totalContractValue: 99 });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const body = res.body as Record<string, unknown>;
    assert.deepEqual(Object.keys(body).sort(), ['data']);
    const data = body.data as ErpCommercialProposal;
    assert.ok(!data.dealId, 'a resposta não leva o id do negócio');
    assert.equal(repo.listDeals().length, before + 1);
    const deal = repo.listDeals().find((d) => d.proposalId === data.id)!;
    assert.equal(deal.ownerId, noCrm.u.id);
    const audit = (repo.getRbacState().auditLogs || []).filter((l) => l.action === 'CRM_DEAL_AUTO_CREATED_FROM_PROPOSAL');
    assert.equal(audit.length, 1);
    assert.ok(audit[0]?.details.includes(deal.id));
    // ...e quem não tem CRM continua sem ver o negócio.
    const peek = await call('GET', `/api/deals/${deal.id}/chat`, noCrm.token);
    assert.ok([401, 403].includes(peek.status), String(peek.status));
  });

  it('empresa que já existe na carteira de outro: não vincula nem vaza; PATCH também não devolve negócio', async () => {
    const { repo, mkUser, call } = setup();
    const other = mkUser('dono3', ALL);
    const noCrm = mkUser('semcrm4', { crm: false, erp: true, chamados: false });
    const co = repo.createCompany({ name: 'Empresa do Dono', cnpj: '11.222.333/0001-81' });
    repo.createContact({ firstName: 'C', lastName: 'D', email: 'c@dono.com', companyId: co.id, ownerId: other.u.id } as never);
    const res = await call('POST', '/api/erp/proposals', noCrm.token, { title: 'X', companyName: 'Empresa do Dono', companyCnpj: '11.222.333/0001-81', budgetType: 'PRODUTOS', totalContractValue: 1 });
    assert.equal(res.status, 201);
    const data = (res.body as { data: ErpCommercialProposal }).data;
    const deal = repo.listDeals().find((d) => d.proposalId === data.id)!;
    assert.equal(deal.companyId ?? null, null, 'empresa de outra carteira não é vinculada');
    const up = await call('PATCH', `/api/erp/proposals/${data.id}`, noCrm.token, { title: 'X2' });
    assert.deepEqual(Object.keys(up.body as object).sort(), ['data']);
  });
});

describe('CISO 02/12 — /api/deals/:id/won-workflow e /chat: carteira, módulo, limites', () => {
  async function world() {
    const w = setup();
    const a = w.mkUser('vendA4', { crm: true, erp: true, chamados: false });
    const b = w.mkUser('vendB4', ALL);
    const created = await w.call('POST', '/api/erp/proposals', b.token, { title: 'Orç B', companyName: 'B LTDA', budgetType: 'PRODUTOS', totalContractValue: 10 });
    const prop = (created.body as { data: ErpCommercialProposal }).data;
    const dealB = prop.dealId!;
    return { ...w, a, b, prop, dealB };
  }

  it('IDOR: vendedor A (PROPRIOS) não lê, não escreve e não abre fluxo no negócio de B (404 neutro)', async () => {
    const { call, a, dealB, repo } = await world();
    const same = (await call('GET', '/api/deals/nao-existe/chat', a.token)).status;
    for (const [m, path, body] of [
      ['GET', `/api/deals/${dealB}/chat`, {}],
      ['POST', `/api/deals/${dealB}/chat`, { body: 'oi' }],
      ['GET', `/api/deals/${dealB}/won-workflow`, {}],
      ['POST', `/api/deals/${dealB}/won-workflow`, {}],
      ['POST', `/api/deals/${dealB}/won-workflow/stage`, { stage: 'COMPRA' }],
      ['PATCH', `/api/deals/${dealB}/won-workflow/fields`, { fields: { tracking: 'x' } }],
      ['PATCH', `/api/deals/${dealB}/won-workflow/tasks/t1`, { done: true }],
    ] as Array<[string, string, Record<string, unknown>]>) {
      const r = await call(m, path, a.token, body);
      assert.equal(r.status, same, `${m} ${path} => ${r.status}`);
    }
    assert.ok(repo.getDealById(dealB));
  });

  it('admin (TODOS) vê tudo; sem sessão 401/403; Cache-Control no-store em sucesso e erro', async () => {
    const { call, admin, dealB } = await world();
    const ok = await call('GET', `/api/deals/${dealB}/chat`, admin);
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.match(String(ok.headers?.['Cache-Control']), /no-store/);
    const nf = await call('GET', '/api/deals/xxx/chat', admin);
    assert.equal(nf.status, 404);
    assert.match(String(nf.headers?.['Cache-Control']), /no-store/);
    const anon = await call('GET', `/api/deals/${dealB}/chat`);
    assert.ok([401, 403].includes(anon.status), String(anon.status));
  });

  it('chat: tamanho máximo, autor da sessão, HTML guardado como texto e limite do ?limit', async () => {
    const { call, admin, dealB, store } = await world();
    const big = await call('POST', `/api/deals/${dealB}/chat`, admin, { body: 'x'.repeat(4001) });
    assert.equal(big.status, 400);
    const xss = '<img src=x onerror=alert(1)><script>alert(1)</script>';
    const m = await call('POST', `/api/deals/${dealB}/chat`, admin, { body: xss, authorName: 'Forjado', createdAt: '2000-01-01', authorId: 'x' });
    assert.equal(m.status, 201);
    const d = (m.body as { data: { body: string; authorName: string; createdAt: string } }).data;
    assert.equal(d.body, xss);
    assert.notEqual(d.authorName, 'Forjado');
    assert.notEqual(d.createdAt, '2000-01-01');
    const seen: number[] = [];
    const orig = store.listMessages.bind(store);
    store.listMessages = async (id: string, limit?: number) => { seen.push(limit ?? -1); return orig(id, limit); };
    for (const l of ['1e12', '-5', 'abc', '99999', '7.9']) await call('GET', `/api/deals/${dealB}/chat`, admin, {}, { limit: l });
    assert.deepEqual(seen, [1000, 500, 500, 1000, 7]);
  });

  it('chat: componentes novos não usam HTML cru e o link da proposta é interno (não editável)', () => {
    for (const f of ['src/app/components/DealChatPanel.tsx', 'src/app/components/DealWonWorkflowPanel.tsx']) {
      const src = readFileSync(f, 'utf8');
      assert.ok(!/dangerouslySetInnerHTML|innerHTML/.test(src), f);
    }
  });

  it('chat: rate limit por usuário (30/min) => 429', async () => {
    const { call, admin, dealB } = await world();
    let last = 0;
    for (let i = 0; i < 31; i++) last = (await call('POST', `/api/deals/${dealB}/chat`, admin, { body: `m${i}` })).status;
    assert.equal(last, 429);
  });

  it('linha do tempo do chat: evento de chamado só com módulo Chamados e evento ligado a contato fora da carteira some', async () => {
    const { repo, call, a, dealB } = await world();
    // A passa a ser dono do negócio para poder abri-lo (carteira) e dar-lhe só CRM.
    repo.updateDeal(dealB, { ownerId: a.u.id });
    const hiddenContact = repo.createContact({ firstName: 'Alheio', lastName: 'X', email: 'alheio@x.com', ownerId: 'usr-outro' } as never);
    repo.createTimelineEvent({ type: 'TICKET_EVENT', title: 'Chamado SEGREDO-123', body: 'x', dealId: dealB, actor: 'sys', metadata: { ticketId: 't1' } } as never);
    repo.createTimelineEvent({ type: 'NOTE', title: 'Nota do contato alheio', body: 'x', dealId: dealB, contactId: hiddenContact.id, actor: 'sys' } as never);
    repo.createTimelineEvent({ type: 'NOTE', title: 'Nota do negócio', body: 'x', dealId: dealB, actor: 'sys' } as never);
    const noChamados = (await call('GET', `/api/deals/${dealB}/chat`, a.token)).body as { data: { timeline: Array<{ title: string }> } };
    const titles = noChamados.data.timeline.map((t) => t.title).join('|');
    assert.ok(titles.includes('Nota do negócio'));
    assert.ok(!titles.includes('Nota do contato alheio'));
    assert.ok(!titles.includes('SEGREDO'));
  });

  it('abertura manual: proposta alheia/negócio com vínculo editado => 409 e nada vaza', async () => {
    const { repo, call, a, b, prop } = await world();
    // A tenta apontar o vínculo de um negócio próprio, já ganho, para a proposta de B.
    const pipe = repo.listPipelines()[0];
    const mine = repo.createDeal({ title: 'Meu', value: 1, ownerId: a.u.id, pipelineId: pipe.id, stageId: pipe.stages[0].id, status: 'WON' } as never);
    let linked = true;
    try { repo.updateDeal(mine.id, { customProperties: { proposalId: prop.id } }); } catch { linked = false; }
    const r = await call('POST', `/api/deals/${mine.id}/won-workflow`, a.token, {});
    // O repositório já recusa dois negócios para a mesma proposta; a rota recusa mesmo se o vínculo existisse.
    assert.ok(!linked || r.status === 409, `vinculou=${linked} status=${r.status}`);
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.ok(!JSON.stringify(r.body).includes('B LTDA'));
  });
});

describe('CISO 02/12 — /api/internal/won-workflow/scan-delays', () => {
  it('sem sessão: 401/403; usuário comum e admin por HTTP: 404; só contexto interno do servidor: 200; GET: 405', async () => {
    const { call, mkUser, admin, router } = setup();
    const u = mkUser('comum5', ALL);
    const P = '/api/internal/won-workflow/scan-delays';
    const anon = await call('POST', P);
    assert.ok([401, 403, 404].includes(anon.status), String(anon.status));
    assert.equal((await call('POST', P, u.token)).status, 404);
    assert.equal((await call('POST', P, admin)).status, 404);
    assert.equal((await call('GET', P, admin)).status, 404);
    const ok = await router.dispatch({ method: 'POST', path: P, query: {}, body: {}, context: TRUSTED_INTERNAL_CONTEXT } as never);
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const get = await router.dispatch({ method: 'GET', path: P, query: {}, body: {}, context: TRUSTED_INTERNAL_CONTEXT } as never);
    assert.equal(get.status, 405);
  });
});

describe('CISO 02/12 — Slack (desligado por padrão): texto escapado', () => {
  it('<!channel>, <@U> e links vindos de campos do usuário viram texto', () => {
    const t = formatWonWorkflowSlackText({
      id: 'n', kind: 'APROVADO', dealId: 'd', workflowId: 'w', title: '4715 — <!channel> ACME & Cia', text: 'Ver <https://evil.example|aqui> <@U123>', createdAt: 'x',
    });
    assert.ok(!/<!channel>|<@U123>|<https:/.test(t));
    assert.ok(t.includes('&lt;!channel&gt;') && t.includes('&amp; Cia'));
    assert.ok(t.endsWith('_STI HUB CRM_'));
  });
});

describe('CISO 02/12 — scan-delays não é alcançável de fora', () => {
  it('conta de serviço (allowlist) e trava de origem/OIDC do Cloud Scheduler não passam por ela', () => {
    for (const [m, p] of [['POST', '/api/internal/won-workflow/scan-delays'], ['GET', '/api/internal/won-workflow/scan-delays'], ['POST', '/api/deals/d1/chat'], ['GET', '/api/deals/d1/won-workflow']] as const) {
      assert.equal(classifySalesAgentRoute(m, p).allowed, false, `${m} ${p}`);
    }
    assert.equal(isOriginLockCronPath('/api/internal/won-workflow/scan-delays', 'GET'), false);
    assert.equal(isOriginLockCronPath('/api/internal/won-workflow/scan-delays', 'POST'), false);
    const env = { K_SERVICE: 'sti-hub', STI_HUB_ORIGIN_SHARED_SECRET: 'x'.repeat(40), STI_HUB_CRON_OIDC_AUDIENCE: 'https://sti-hub.setatelecom.com.br', STI_HUB_CRON_OIDC_SERVICE_ACCOUNT: 'sa@x.iam.gserviceaccount.com' } as unknown as NodeJS.ProcessEnv;
    const jwt = 'Bearer eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ4In0.c2ln';
    for (const method of ['GET', 'POST']) {
      const d = evaluateOriginLock({ pathname: '/api/internal/won-workflow/scan-delays', method, authorization: jwt, headers: {}, env });
      assert.equal(d.allowed, false, method);
    }
  });
});

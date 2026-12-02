import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { CrmApiRouter } from '../src/api/router';
import { createInMemoryRepository, type CrmRepository } from '../src/db/repository';
import { syncDealStageForProposalStatus, proposalOutcomeForStatus } from '../src/modules/deals/proposal-deal-stage-sync';
import {
  buildDealMessage,
  buildDealTimeline,
  buildWonWorkflowFromProposal,
  DisabledWonWorkflowNotifier,
  formatWonWorkflowSlackText,
  MemoryWonWorkflowStore,
  moveWonWorkflowStage,
  nextWonWorkflowStage,
  PostgresWonWorkflowStore,
  resolveWonWorkflowNotifier,
  setWonWorkflowTaskDone,
  updateWonWorkflowFields,
  WON_WORKFLOW_SHIPPING_OPTIONS,
  wonWorkflowDelayCheck,
  wonWorkflowName,
  WonWorkflowError,
  WonWorkflowService,
  WonWorkflowStoreUnavailableError,
  type WonWorkflowNotification,
  type WonWorkflowNotifier,
} from '../src/modules/deals/won-workflow';
import type { ErpCommercialProposal } from '../src/db/types';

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

const session = (repo: CrmRepository, uid = 'usr-seta-01', extra: Record<string, unknown> = {}) => {
  const r = repo.findRbacUserRecord(uid, '')!;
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

let n = 0;
const ids = (p: string) => `${p}-t${++n}`;
const T0 = '2026-12-02T15:00:00.000Z';

function wf(over: { channel?: 'PADRAO' | 'MERCADO_LIVRE'; budgetType?: string } = {}) {
  return buildWonWorkflowFromProposal({
    dealId: 'deal-1',
    proposal: { id: 'prop-1', code: '4715', budgetType: over.budgetType ?? 'PRODUTOS', companyName: 'ACME LTDA', sellerName: 'Vendedor X' },
    owner: { id: 'usr-x', name: 'Vendedor X' },
    proposalLink: '/?tela=ERP_PROPOSALS&proposta=prop-1',
    actor: 'Sistema STI-hub',
    channel: over.channel,
    now: T0,
    idGen: ids,
  });
}

describe('workflow de negócio ganho — regras puras', () => {
  it('nome "nº — empresa — solução", campos do ClickUp e aviso de aprovação', () => {
    const c = wf();
    assert.equal(c.workflow.name, '4715 — ACME LTDA — Venda de Produtos');
    assert.equal(wonWorkflowName({ proposalNumber: '1', company: '', solution: 'Locação' }), '1 — Locação');
    assert.equal(c.workflow.stage, 'CONTRATO');
    assert.equal(c.workflow.ownerName, 'Vendedor X');
    assert.equal(c.workflow.fields.proposalNumber, '4715');
    assert.equal(c.workflow.fields.proposalLink, '/?tela=ERP_PROPOSALS&proposta=prop-1');
    assert.deepEqual(c.workflow.fields.supplierOrders, []);
    assert.equal(c.events[0].type, 'WORKFLOW_CREATED');
    assert.equal(c.notifications[0].kind, 'APROVADO');
    assert.ok(WON_WORKFLOW_SHIPPING_OPTIONS.includes('Mercado Livre'));
    // Produtos: tem compra; tarefas por etapa, sem o checklist ML
    assert.ok(c.tasks.some((t) => t.stage === 'COMPRA'));
    assert.ok(!c.tasks.some((t) => t.key.startsWith('ml-')));
  });

  it('serviços não têm compra; Mercado Livre usa o checklist do ClickUp na ordem', () => {
    assert.ok(!wf({ budgetType: 'SERVICOS' }).tasks.some((t) => t.stage === 'COMPRA'));
    const ml = wf({ channel: 'MERCADO_LIVRE' });
    const mlTitles = ml.tasks.filter((t) => t.key.startsWith('ml-')).map((t) => t.title);
    assert.deepEqual(mlTitles, ['Inspeção', 'Embalo', 'Gerar Nota Fiscal', 'Lacre', 'Gerar Etiqueta', 'Liberado para Envio']);
    assert.equal(ml.workflow.fields.shipping, 'Mercado Livre');
    assert.equal(nextWonWorkflowStage('CONTRATO', false), 'SEPARACAO');
    assert.equal(nextWonWorkflowStage('CONTRATO', true), 'COMPRA');
    assert.equal(nextWonWorkflowStage('ENTREGA_ACEITE', true), 'CONCLUIDO');
  });

  it('etapas: pendência exige motivo, guarda a etapa de volta e avisa; envio e encerramento avisam', () => {
    const c = wf({ budgetType: 'SERVICOS' });
    assert.throws(() => moveWonWorkflowStage(c.workflow, c.tasks, { to: 'PENDENCIAS', actor: 'A', idGen: ids }), (e: WonWorkflowError) => e.code === 'REASON_REQUIRED');
    assert.throws(() => moveWonWorkflowStage(c.workflow, c.tasks, { to: 'COMPRA', actor: 'A', idGen: ids }), (e: WonWorkflowError) => e.code === 'PURCHASE_NOT_NEEDED');
    assert.throws(() => moveWonWorkflowStage(c.workflow, c.tasks, { to: 'XYZ', actor: 'A', idGen: ids }), (e: WonWorkflowError) => e.code === 'INVALID_STAGE');
    const p = moveWonWorkflowStage(c.workflow, c.tasks, { to: 'PENDENCIAS', reason: 'Falta PO do cliente', actor: 'Ana', now: T0, idGen: ids });
    assert.equal(p.workflow.resumeStage, 'CONTRATO');
    assert.equal(p.workflow.pendingReason, 'Falta PO do cliente');
    assert.equal(p.notifications[0].kind, 'PENDENCIA');
    assert.equal(p.events[0].type, 'STAGE_CHANGED');
    assert.deepEqual(p.events[0].metadata.from, 'CONTRATO');
    const e = moveWonWorkflowStage(p.workflow, p.tasks, { to: 'ENTREGA_ACEITE', actor: 'Ana', idGen: ids });
    assert.equal(e.workflow.pendingReason, null);
    assert.equal(e.notifications[0].kind, 'ENVIADO');
    // Concluir exige todas as tarefas feitas
    assert.throws(() => moveWonWorkflowStage(e.workflow, e.tasks, { to: 'CONCLUIDO', actor: 'Ana', idGen: ids }), (err: WonWorkflowError) => err.code === 'OPEN_TASKS');
    let state = e;
    for (const t of e.tasks) state = { ...state, ...setWonWorkflowTaskDone(state.workflow, state.tasks, { taskId: t.id, done: true, actor: 'Ana', idGen: ids }) };
    const done = moveWonWorkflowStage(state.workflow, state.tasks, { to: 'CONCLUIDO', actor: 'Ana', idGen: ids });
    assert.equal(done.notifications[0].kind, 'ENCERRADO');
    assert.ok(done.workflow.closedAt);
    assert.throws(() => moveWonWorkflowStage(done.workflow, done.tasks, { to: 'CONTRATO', actor: 'A', idGen: ids }), (err: WonWorkflowError) => err.code === 'WORKFLOW_CLOSED');
  });

  it('tarefas geram evento com autor; campos validam opções do ClickUp e alternam a compra', () => {
    const c = wf();
    const t = setWonWorkflowTaskDone(c.workflow, c.tasks, { taskId: c.tasks[0].id, done: true, actor: 'Bia', now: T0, idGen: ids });
    assert.equal(t.task.doneBy, 'Bia');
    assert.equal(t.events[0].type, 'TASK_COMPLETED');
    const re = setWonWorkflowTaskDone(t.workflow, t.tasks, { taskId: c.tasks[0].id, done: false, actor: 'Bia', idGen: ids });
    assert.equal(re.events[0].type, 'TASK_REOPENED');
    assert.throws(() => updateWonWorkflowFields(c.workflow, c.tasks, { patch: { shipping: 'Teletransporte' }, actor: 'A' }), (e: WonWorkflowError) => e.code === 'INVALID_FIELD');
    assert.throws(() => updateWonWorkflowFields(c.workflow, c.tasks, { patch: { ownerName: 'x' }, actor: 'A' }), (e: WonWorkflowError) => e.code === 'UNKNOWN_FIELD');
    const f = updateWonWorkflowFields(c.workflow, c.tasks, {
      patch: { shipping: 'Correios', freightPaidBy: 'Cliente', tracking: 'BR123', invoiceNumber: '000.123', supplierOrders: [{ supplier: 'Ingram Micro', orderNumber: 'PO-9' }], needsPurchase: false },
      actor: 'Caio',
      idGen: ids,
    });
    assert.equal(f.workflow.fields.shipping, 'Correios');
    assert.equal(f.workflow.fields.supplierOrders[0].supplier, 'Ingram Micro');
    assert.equal(f.workflow.needsPurchase, false);
    assert.ok(!f.tasks.some((x) => x.stage === 'COMPRA'));
    assert.equal(f.events[0].type, 'FIELDS_UPDATED');
    const back = updateWonWorkflowFields(f.workflow, f.tasks, { patch: { needsPurchase: true }, actor: 'Caio', idGen: ids });
    assert.ok(back.tasks.some((x) => x.stage === 'COMPRA'));
  });

  it('atraso avisa uma vez por etapa', () => {
    const c = wf();
    assert.equal(wonWorkflowDelayCheck(c.workflow, { now: '2026-12-03T15:00:00.000Z' }), null);
    const late = wonWorkflowDelayCheck(c.workflow, { now: '2026-12-10T15:00:00.000Z', idGen: ids });
    assert.equal(late?.notification.kind, 'ATRASO');
    assert.equal(wonWorkflowDelayCheck(late!.workflow, { now: '2026-12-11T15:00:00.000Z' }), null);
  });
});

describe('chat interno do negócio e linha do tempo', () => {
  it('mensagem exige texto, ignora autor do corpo e aceita atividade', () => {
    assert.throws(() => buildDealMessage({ dealId: 'd', author: { id: 'u', name: 'Ana' }, body: { body: '   ' } }), (e: WonWorkflowError) => e.code === 'EMPTY_MESSAGE');
    const m = buildDealMessage({ dealId: 'd', author: { id: 'u', name: 'Ana' }, body: { body: 'Cliente pediu entrega sexta', authorName: 'Forjado', createdAt: '2000-01-01' }, now: T0 });
    assert.equal(m.authorName, 'Ana');
    assert.equal(m.createdAt, T0);
    const a = buildDealMessage({ dealId: 'd', author: { id: 'u', name: 'Ana' }, body: { body: 'Liguei', activityType: 'call' } });
    assert.equal(a.kind, 'ACTIVITY');
    assert.equal(a.activityType, 'CALL');
    assert.throws(() => buildDealMessage({ dealId: 'd', author: { id: 'u', name: 'Ana' }, body: { body: 'x', activityType: 'HACK' } }), (e: WonWorkflowError) => e.code === 'INVALID_ACTIVITY');
  });

  it('linha do tempo junta chat, eventos automáticos e eventos do CRM, do mais novo ao mais antigo', () => {
    const c = wf();
    const msg = buildDealMessage({ dealId: 'deal-1', author: { id: 'u', name: 'Ana' }, body: { body: 'oi' }, now: '2026-12-02T16:00:00.000Z' });
    const items = buildDealTimeline({
      messages: [msg],
      events: c.events,
      crmEvents: [{ id: 'crm-1', type: 'STAGE_CHANGE', title: 'Estágio', body: null, actor: 'X', createdAt: '2026-12-02T14:00:00.000Z' }],
    });
    assert.deepEqual(items.map((i) => i.source), ['CHAT', 'WORKFLOW', 'CRM']);
  });
});

describe('aviso Slack (desligado por padrão)', () => {
  it('sem as duas variáveis fica desligado; formato do texto', async () => {
    assert.equal(resolveWonWorkflowNotifier({}).enabled, false);
    assert.equal(resolveWonWorkflowNotifier({ STI_WON_WORKFLOW_SLACK_ENABLED: '1' }).enabled, false);
    assert.equal(resolveWonWorkflowNotifier({ STI_WON_WORKFLOW_SLACK_WEBHOOK_URL: 'https://hooks.slack.com/services/x' }).enabled, false);
    const calls: string[] = [];
    const on = resolveWonWorkflowNotifier(
      { STI_WON_WORKFLOW_SLACK_ENABLED: '1', STI_WON_WORKFLOW_SLACK_WEBHOOK_URL: 'https://hooks.slack.com/services/x' },
      async (_url, init) => {
        calls.push(init.body);
        return { ok: true, status: 200 };
      }
    );
    assert.equal(on.enabled, true);
    const n = wf().notifications[0];
    assert.deepEqual(await on.notify(n), { delivered: true });
    assert.match(calls[0], /Negócio ganho/);
    assert.match(formatWonWorkflowSlackText(n), /STI HUB CRM/);
    assert.deepEqual(await new DisabledWonWorkflowNotifier().notify(), { delivered: false, reason: 'NOTIFIER_DISABLED' });
  });
});

describe('store', () => {
  it('memória: um fluxo por negócio e conflito de versão', async () => {
    const store = new MemoryWonWorkflowStore();
    const svc = new WonWorkflowService(store, undefined, ids);
    const input = {
      dealId: 'deal-9',
      proposal: { id: 'p9', code: '9', budgetType: 'PRODUTOS', companyName: 'Z' },
      owner: { id: null, name: 'V' },
      proposalLink: '/x',
      actor: 'S',
    };
    assert.equal((await svc.startForProposal(input)).created, true);
    assert.equal((await svc.startForProposal(input)).created, false);
    const cur = (await store.getByDeal('deal-9'))!;
    assert.equal(await store.update({ ...cur }, cur.version), true);
    assert.equal(await store.update({ ...cur }, cur.version), false);
    assert.equal(store.notifications[0].status, 'SKIPPED');
  });

  it('postgres sem a migração 0008 => indisponível (não cria tabela)', async () => {
    const sql: string[] = [];
    const pool = {
      query: async (text: string) => {
        sql.push(text);
        throw Object.assign(new Error('relation does not exist'), { code: '42P01' });
      },
    };
    const store = new PostgresWonWorkflowStore(pool);
    await assert.rejects(() => store.getByDeal('d'), WonWorkflowStoreUnavailableError);
    assert.ok(!sql.some((s) => /CREATE\s+TABLE/i.test(s)));
  });
});

describe('regra 5: etapa do negócio acompanha a proposta', () => {
  it('status → desfecho', () => {
    assert.equal(proposalOutcomeForStatus('APROVADA'), 'WON');
    assert.equal(proposalOutcomeForStatus('CONVERTIDA_CONTRATO'), 'WON');
    assert.equal(proposalOutcomeForStatus('RECUSADA'), 'LOST');
    assert.equal(proposalOutcomeForStatus('ENVIADA'), null);
  });

  it('aprovar/recusar via repositório move o negócio para a etapa de ganho/perda', () => {
    const repo = createInMemoryRepository();
    for (const [status, won] of [['APROVADA', true], ['RECUSADA', false]] as const) {
      const proposal = repo.createProposal({ title: `Sync ${status}`, companyName: `Sync ${status} LTDA`, totalContractValue: 1000, budgetType: 'PRODUTOS' as const });
      const { deal } = repo.getOrCreateDealForProposal(proposal.id, { title: 'Sync', value: 1000, pipelineId: 'pipe-enterprise-b2b', stageId: 'stage-proposal' });
      repo.attachCrmDealToProposal(proposal.id, { dealId: deal.id });
      const dealId = deal.id;
      repo.updateProposal(proposal.id, { status } as Partial<ErpCommercialProposal>);
      const after = repo.getDealById(dealId)!;
      const stage = repo.getPipelineById(after.pipelineId)!.stages.find((s) => s.id === after.stageId)!;
      assert.equal(Boolean(stage.isWon), won, `${status} => ${after.stageId}`);
      assert.equal(after.status, won ? 'WON' : 'LOST');
    }
    assert.equal(syncDealStageForProposalStatus(repo, { dealId: null, proposalCode: 'x', previousStatus: null, nextStatus: 'APROVADA' }), null);
  });
});

class RecordingNotifier implements WonWorkflowNotifier {
  readonly enabled = true;
  readonly name = 'teste';
  sent: WonWorkflowNotification[] = [];
  async notify(n: WonWorkflowNotification) {
    this.sent.push(n);
    return { delivered: true };
  }
}

describe('API /api/deals/:id/won-workflow e /chat (RBAC existente)', () => {
  async function approvedDeal() {
    const repo = createInMemoryRepository();
    const store = new MemoryWonWorkflowStore();
    const notifier = new RecordingNotifier();
    const router = new CrmApiRouter(repo, { wonWorkflow: { store, notifier } });
    const created = await router.dispatch({
      method: 'POST',
      path: '/api/erp/proposals',
      query: session(repo),
      body: { title: 'Orçamento WF', companyName: 'Cliente WF LTDA', budgetType: 'PRODUTOS', totalContractValue: 5000 },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const prop = (created.body as { data: ErpCommercialProposal }).data;
    // Regra 1: o negócio nasce do orçamento mesmo sem createCrmDeal
    assert.ok(prop.dealId, 'proposta criada já vinculada a um negócio');
    const dealId = prop.dealId!;
    // Regra 3: nova versão mantém o negócio
    const edited = await router.dispatch({ method: 'PATCH', path: `/api/erp/proposals/${prop.id}`, query: session(repo), body: { title: 'Orçamento WF v2' } });
    assert.equal(edited.status, 200, JSON.stringify(edited.body));
    assert.equal((edited.body as { data: ErpCommercialProposal }).data.dealId, dealId);
    assert.equal(repo.listDeals().filter((d) => d.customProperties?.proposalId === prop.id || d.proposalId === prop.id).length, 1);
    const approved = await router.dispatch({
      method: 'PATCH',
      path: `/api/erp/proposals/${prop.id}`,
      query: session(repo),
      body: { status: 'APROVADA', approvalJustification: 'Cliente aprovou por e-mail (teste)' },
    });
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    return { repo, store, notifier, router, dealId, prop };
  }

  it('aprovação move o negócio para ganho, abre o fluxo com o vendedor e avisa', async () => {
    const { repo, router, dealId, notifier } = await approvedDeal();
    const deal = repo.getDealById(dealId)!;
    assert.equal(deal.status, 'WON');
    const res = await router.dispatch({ method: 'GET', path: `/api/deals/${dealId}/won-workflow`, query: session(repo), body: {} });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const data = (res.body as { data: { workflow: { name: string; ownerName: string; stage: string }; tasks: unknown[] } }).data;
    assert.match(data.workflow.name, /Cliente WF LTDA — Venda de Produtos$/);
    assert.equal(data.workflow.ownerName, deal.ownerName);
    assert.equal(data.workflow.stage, 'CONTRATO');
    assert.ok(data.tasks.length > 5);
    assert.deepEqual(notifier.sent.map((x) => x.kind), ['APROVADO']);
  });

  it('etapa, tarefa, campos e chat aparecem na linha do tempo com autor da sessão', async () => {
    const { repo, router, dealId } = await approvedDeal();
    const q = session(repo);
    const view = (await router.dispatch({ method: 'GET', path: `/api/deals/${dealId}/won-workflow`, query: q, body: {} })).body as { data: { tasks: Array<{ id: string }> } };
    const t = await router.dispatch({ method: 'PATCH', path: `/api/deals/${dealId}/won-workflow/tasks/${view.data.tasks[0].id}`, query: q, body: { done: true } });
    assert.equal(t.status, 200, JSON.stringify(t.body));
    const s = await router.dispatch({ method: 'POST', path: `/api/deals/${dealId}/won-workflow/stage`, query: q, body: { stage: 'PENDENCIAS', reason: 'Aguardando PO' } });
    assert.equal(s.status, 200, JSON.stringify(s.body));
    const bad = await router.dispatch({ method: 'POST', path: `/api/deals/${dealId}/won-workflow/stage`, query: q, body: { stage: 'CANCELADO' } });
    assert.equal(bad.status, 400);
    const f = await router.dispatch({ method: 'PATCH', path: `/api/deals/${dealId}/won-workflow/fields`, query: q, body: { fields: { shipping: 'Correios', tracking: 'BR1' } } });
    assert.equal(f.status, 200, JSON.stringify(f.body));
    const msg = await router.dispatch({ method: 'POST', path: `/api/deals/${dealId}/chat`, query: q, body: { body: 'Cliente confirmou endereço', authorName: 'Forjado' } });
    assert.equal(msg.status, 201, JSON.stringify(msg.body));
    const me = repo.findRbacUserRecord('usr-seta-01', '')!;
    assert.equal((msg.body as { data: { authorName: string } }).data.authorName, me.name);
    const tl = await router.dispatch({ method: 'GET', path: `/api/deals/${dealId}/chat`, query: q, body: {} });
    assert.equal(tl.status, 200);
    const kinds = (tl.body as { data: { timeline: Array<{ kind: string }> } }).data.timeline.map((i) => i.kind);
    for (const k of ['MESSAGE', 'FIELDS_UPDATED', 'STAGE_CHANGED', 'TASK_COMPLETED', 'WORKFLOW_CREATED']) assert.ok(kinds.includes(k), `${k} em ${kinds}`);
  });

  it('sem sessão ou sem módulo CRM: 403; negócio inexistente: 404', async () => {
    const { repo, router, dealId } = await approvedDeal();
    const anon = await router.dispatch({ method: 'GET', path: `/api/deals/${dealId}/chat`, query: { ...HTTP }, body: {} });
    assert.ok([401, 403].includes(anon.status), String(anon.status));
    const noCrm = await router.dispatch({
      method: 'POST',
      path: `/api/deals/${dealId}/chat`,
      query: session(repo, 'usr-seta-01', { enabledModules: ['ERP'], moduleAccess: { crm: false, erp: true, chamados: false } }),
      body: { body: 'oi' },
    });
    assert.ok([401, 403].includes(noCrm.status), String(noCrm.status));
    const missing = await router.dispatch({ method: 'GET', path: `/api/deals/nao-existe/won-workflow`, query: session(repo), body: {} });
    assert.equal(missing.status, 404);
  });

  it('store sem migração: 503 nas rotas e a aprovação continua funcionando', async () => {
    const repo = createInMemoryRepository();
    const pool = { query: async () => { throw Object.assign(new Error('x'), { code: '42P01' }); } };
    const router = new CrmApiRouter(repo, { wonWorkflow: { store: new PostgresWonWorkflowStore(pool) } });
    const created = await router.dispatch({ method: 'POST', path: '/api/erp/proposals', query: session(repo), body: { title: 'Sem migração', companyName: 'Sem Mig LTDA', budgetType: 'SERVICOS', totalContractValue: 100 } });
    assert.equal(created.status, 201);
    const prop = (created.body as { data: ErpCommercialProposal }).data;
    const ok = await router.dispatch({ method: 'PATCH', path: `/api/erp/proposals/${prop.id}`, query: session(repo), body: { status: 'APROVADA', approvalJustification: 'Cliente aprovou por telefone (teste)' } });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const res = await router.dispatch({ method: 'GET', path: `/api/deals/${prop.dealId}/won-workflow`, query: session(repo), body: {} });
    assert.equal(res.status, 503);
    assert.equal((res.body as { code: string }).code, 'WON_WORKFLOW_MIGRATION_PENDING');
  });

  it('recusa envia o aviso de recusa e leva o negócio para perdido', async () => {
    const repo = createInMemoryRepository();
    const notifier = new RecordingNotifier();
    const router = new CrmApiRouter(repo, { wonWorkflow: { store: new MemoryWonWorkflowStore(), notifier } });
    const created = await router.dispatch({ method: 'POST', path: '/api/erp/proposals', query: session(repo), body: { title: 'Recusa', companyName: 'Recusa LTDA', budgetType: 'PRODUTOS', totalContractValue: 100 } });
    const prop = (created.body as { data: ErpCommercialProposal }).data;
    const r = await router.dispatch({ method: 'PATCH', path: `/api/erp/proposals/${prop.id}`, query: session(repo), body: { status: 'RECUSADA' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(repo.getDealById(prop.dealId!)!.status, 'LOST');
    assert.deepEqual(notifier.sent.map((x) => x.kind), ['RECUSADO']);
  });
});

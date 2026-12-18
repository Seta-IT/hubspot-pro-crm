import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { CrmApiRouter } from '../src/api/router';
import { createInMemoryRepository, type CrmRepository } from '../src/db/repository';
import type { ErpCommercialProposal } from '../src/db/types';
import { MemoryWonWorkflowStore, PostgresWonWorkflowStore } from '../src/modules/deals/won-workflow';
import {
  buildStepper,
  delayIndicator,
  fieldsDraftFrom,
  fieldsPatchFrom,
  filterTimeline,
  formatChatDate,
  groupTasks,
  stageMoveConfirmText,
  stageMoveOptions,
  validateChatDraft,
  wonWorkflowAccess,
  wonWorkflowApi,
  WON_WORKFLOW_MIGRATION_PENDING_MESSAGE,
  type DealTimelineEntry,
  type FetchLike,
  type WonWorkflowViewData,
} from '../src/app/lib/won-workflow-ui';
import { buildWonWorkflowFromProposal, wonWorkflowDelay } from '../src/modules/deals/won-workflow';

const ROOT = process.cwd();
const src = (p: string) => readFileSync(join(ROOT, p), 'utf8');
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

const session = (repo: CrmRepository, extra: Record<string, unknown> = {}) => {
  const r = repo.findRbacUserRecord('usr-seta-01', '')!;
  return {
    ...HTTP,
    _sessionToken: signStiHubSessionToken({
      uid: r.id, email: r.email, name: r.name, roleId: r.roleId, scope: r.scope,
      enabledModules: ['CRM', 'ERP', 'CHAMADOS'], moduleAccess: { crm: true, erp: true, chamados: true },
      mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR', erpRole: 'ERP_ADMIN',
      iat: Date.now() - 1000, exp: Date.now() + 3_600_000, ...extra,
    } as Parameters<typeof signStiHubSessionToken>[0]),
  };
};

/** fetch que fala com o router real em memória (mesmas rotas e RBAC do servidor). */
function routerFetch(router: CrmApiRouter, query: Record<string, string>): FetchLike {
  return async (url, init) => {
    const res = await router.dispatch({ method: (init?.method || 'GET') as 'GET', path: url, query, body: init?.body ? JSON.parse(init.body) : {} });
    return { ok: res.status >= 200 && res.status < 300, status: res.status, json: async () => res.body };
  };
}

const T0 = '2026-12-02T15:00:00.000Z';
function sample(over: Partial<{ channel: 'PADRAO' | 'MERCADO_LIVRE'; budgetType: string }> = {}) {
  const c = buildWonWorkflowFromProposal({
    dealId: 'd1',
    proposal: { id: 'p1', code: '77', budgetType: over.budgetType ?? 'PRODUTOS', companyName: 'ACME' },
    owner: { id: null, name: 'V' },
    proposalLink: '/x',
    actor: 'S',
    channel: over.channel,
    now: T0,
  });
  return c;
}
const viewOf = (c: ReturnType<typeof sample>, now = '2026-12-03T15:00:00.000Z'): WonWorkflowViewData => ({
  workflow: c.workflow,
  tasks: c.tasks,
  delay: wonWorkflowDelay(c.workflow, now),
  stages: [],
});

describe('fluxo de ganho — regras da tela', () => {
  it('barra de etapas: Compra só com aquisição; Pendências marca a etapa de origem; concluído marca tudo', () => {
    const c = sample();
    assert.deepEqual(buildStepper(c.workflow).map((s) => s.state), ['current', 'upcoming', 'upcoming', 'upcoming', 'upcoming', 'upcoming']);
    const svc = sample({ budgetType: 'SERVICOS' });
    assert.ok(!buildStepper(svc.workflow).some((s) => s.id === 'COMPRA'));
    const parked = { ...c.workflow, stage: 'PENDENCIAS' as const, resumeStage: 'SEPARACAO' as const };
    const st = buildStepper(parked);
    assert.equal(st.find((s) => s.state === 'current')?.id, 'SEPARACAO');
    assert.equal(st.filter((s) => s.state === 'done').length, 2);
    assert.ok(buildStepper({ ...c.workflow, stage: 'CONCLUIDO' }).every((s) => s.state === 'done'));
  });

  it('movimentos: avançar, pendência com motivo, voltar de Pendências, nada quando encerrado', () => {
    const c = sample();
    const opts = stageMoveOptions(c.workflow);
    assert.equal(opts[0].to, 'COMPRA');
    assert.equal(opts[0].kind, 'advance');
    assert.equal(opts.find((o) => o.to === 'PENDENCIAS')?.reasonRequired, true);
    assert.equal(opts.find((o) => o.to === 'CANCELADO')?.reasonRequired, true);
    assert.ok(!opts.some((o) => o.to === 'CONTRATO'));
    const parked = stageMoveOptions({ ...c.workflow, stage: 'PENDENCIAS', resumeStage: 'SEPARACAO' });
    assert.equal(parked[0].kind, 'resume');
    assert.equal(parked[0].to, 'SEPARACAO');
    assert.ok(!parked.some((o) => o.to === 'PENDENCIAS'));
    assert.equal(stageMoveOptions({ ...c.workflow, stage: 'CONCLUIDO' }).length, 0);
    assert.equal(stageMoveOptions({ ...c.workflow, stage: 'ENTREGA_ACEITE' })[0].label, 'Concluir negócio');
    assert.equal(stageMoveConfirmText('CONTRATO', 'COMPRA'), 'Confirmar a mudança de "Contrato e documentação" para "Compra e disponibilidade"?');
  });

  it('indicador de atraso: no prazo, atrasado, encerrado', () => {
    const c = sample();
    assert.deepEqual(delayIndicator(viewOf(c, '2026-12-03T15:00:00.000Z')), { tone: 'ok', label: 'No prazo: 1 dia na etapa (prazo 3 dias)' });
    const late = delayIndicator(viewOf(c, '2026-12-10T15:00:00.000Z'));
    assert.equal(late.tone, 'late');
    assert.match(late.label, /^Atrasado: 8 dias na etapa \(prazo 3 dias\)$/);
    assert.equal(delayIndicator({ ...viewOf(c), workflow: { ...c.workflow, stage: 'CANCELADO' } }).tone, 'none');
  });

  it('tarefas por etapa e checklist do Mercado Livre em grupo próprio, na ordem do ClickUp', () => {
    const { groups, ml } = groupTasks(sample().tasks);
    assert.equal(ml, null);
    assert.deepEqual(groups.map((g) => g.stage), ['CONTRATO', 'COMPRA', 'SEPARACAO', 'FATURAMENTO', 'EXPEDICAO', 'ENTREGA_ACEITE']);
    const m = groupTasks(sample({ channel: 'MERCADO_LIVRE' }).tasks);
    assert.deepEqual(m.ml?.tasks.map((t) => t.title), ['Inspeção', 'Embalo', 'Gerar Nota Fiscal', 'Lacre', 'Gerar Etiqueta', 'Liberado para Envio']);
    assert.ok(m.groups.every((g) => g.tasks.every((t) => !t.key.startsWith('ml-'))));
  });

  it('campos: só envia o alterado e limpa com null', () => {
    const c = sample();
    const d = fieldsDraftFrom(c.workflow);
    assert.deepEqual(fieldsPatchFrom(c.workflow, d), {});
    assert.deepEqual(fieldsPatchFrom(c.workflow, { ...d, shipping: 'Correios', tracking: ' BR1 ', supplierOrders: [{ supplier: 'Agis', orderNumber: '9' }, { supplier: '', orderNumber: 'x' }] }), {
      shipping: 'Correios',
      tracking: ' BR1 ',
      supplierOrders: [{ supplier: 'Agis', orderNumber: '9' }],
    });
    const withShip = { ...c.workflow, fields: { ...c.workflow.fields, shipping: 'Correios' } };
    assert.deepEqual(fieldsPatchFrom(withShip, { ...fieldsDraftFrom(withShip), shipping: '' }), { shipping: null });
  });

  it('RBAC da tela: sem editar => só leitura', () => {
    assert.deepEqual(wonWorkflowAccess(true), { canEdit: true, readOnlyNotice: null });
    const ro = wonWorkflowAccess(false);
    assert.equal(ro.canEdit, false);
    assert.match(ro.readOnlyNotice!, /Somente leitura/);
  });

  it('chat: validação, data com fuso de Brasília e filtros', () => {
    assert.equal(validateChatDraft('  ').ok, false);
    assert.equal(validateChatDraft('x'.repeat(4001)).ok, false);
    assert.deepEqual(validateChatDraft(' oi '), { ok: true, body: 'oi' });
    assert.equal(formatChatDate('2026-12-02T15:05:00.000Z'), '02/12/2026 12:05');
    assert.equal(formatChatDate('lixo'), '');
    const mk = (id: string, source: DealTimelineEntry['source']): DealTimelineEntry => ({ id, source, kind: 'K', title: 't', body: null, author: 'a', workflowId: null, metadata: {}, createdAt: T0 });
    const items = [mk('1', 'CHAT'), mk('2', 'WORKFLOW'), mk('3', 'CRM')];
    assert.deepEqual(filterTimeline(items, 'CHAT').map((i) => i.id), ['1']);
    assert.deepEqual(filterTimeline(items, 'EVENTS').map((i) => i.id), ['2', '3']);
    assert.equal(filterTimeline(items, 'ALL').length, 3);
  });
});

describe('cliente HTTP da tela contra o router real', () => {
  async function approved(router: CrmApiRouter, repo: CrmRepository, budgetType = 'PRODUTOS') {
    const created = await router.dispatch({ method: 'POST', path: '/api/erp/proposals', query: session(repo), body: { title: 'UI', companyName: 'UI LTDA', budgetType, totalContractValue: 900 } });
    const prop = (created.body as { data: ErpCommercialProposal }).data;
    const ok = await router.dispatch({ method: 'PATCH', path: `/api/erp/proposals/${prop.id}`, query: session(repo), body: { status: 'APROVADA', approvalJustification: 'Cliente aprovou por telefone (teste)' } });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    return prop.dealId!;
  }

  it('ciclo completo: carregar, tarefa, campos, etapa com motivo, mensagem e linha do tempo', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo, { wonWorkflow: { store: new MemoryWonWorkflowStore() } });
    const dealId = await approved(router, repo);
    const f = routerFetch(router, session(repo));
    const loaded = await wonWorkflowApi.load(f, dealId);
    assert.ok(loaded.ok && loaded.data);
    const view = loaded.ok ? loaded.data! : null!;
    const t = await wonWorkflowApi.setTask(f, dealId, view.tasks[0].id, true);
    assert.ok(t.ok && t.data.tasks[0].done);
    const fl = await wonWorkflowApi.updateFields(f, dealId, { shipping: 'Correios', supplierOrders: [{ supplier: 'Agis', orderNumber: '1' }] });
    assert.ok(fl.ok && fl.data.workflow.fields.shipping === 'Correios');
    const bad = await wonWorkflowApi.moveStage(f, dealId, 'CANCELADO');
    assert.ok(!bad.ok && bad.kind === 'invalid');
    const mv = await wonWorkflowApi.moveStage(f, dealId, 'PENDENCIAS', 'Falta PO');
    assert.ok(mv.ok && mv.data.workflow.stage === 'PENDENCIAS');
    const m = await wonWorkflowApi.postMessage(f, dealId, 'Cliente confirmou', 'CALL');
    assert.ok(m.ok && m.data.kind === 'ACTIVITY');
    const chat = await wonWorkflowApi.loadChat(f, dealId);
    assert.ok(chat.ok);
    if (chat.ok) {
      assert.equal(chat.data.messages.length, 1);
      assert.ok(chat.data.timeline.some((i) => i.source === 'WORKFLOW' && i.kind === 'STAGE_CHANGED'));
      assert.ok(chat.data.timeline.some((i) => i.source === 'CHAT'));
    }
  });

  it('negócio sem fluxo => data null (estado vazio); abrir manualmente exige negócio ganho', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo, { wonWorkflow: { store: new MemoryWonWorkflowStore() } });
    const created = await router.dispatch({ method: 'POST', path: '/api/erp/proposals', query: session(repo), body: { title: 'Sem fluxo', companyName: 'SF LTDA', budgetType: 'PRODUTOS', totalContractValue: 10 } });
    const dealId = (created.body as { data: ErpCommercialProposal }).data.dealId!;
    const f = routerFetch(router, session(repo));
    const r = await wonWorkflowApi.load(f, dealId);
    assert.ok(r.ok && r.data === null);
    const open = await wonWorkflowApi.open(f, dealId);
    assert.ok(!open.ok && open.kind === 'conflict');
  });

  it('503 migração pendente vira estado amigável (fluxo e chat)', async () => {
    const repo = createInMemoryRepository();
    const pool = { query: async () => { throw Object.assign(new Error('x'), { code: '42P01' }); } };
    const router = new CrmApiRouter(repo, { wonWorkflow: { store: new PostgresWonWorkflowStore(pool) } });
    const dealId = await approved(router, repo, 'SERVICOS');
    const f = routerFetch(router, session(repo));
    for (const r of [await wonWorkflowApi.load(f, dealId), await wonWorkflowApi.loadChat(f, dealId)]) {
      assert.ok(!r.ok);
      if (!r.ok) {
        assert.equal(r.kind, 'migration_pending');
        assert.equal(r.message, WON_WORKFLOW_MIGRATION_PENDING_MESSAGE);
        assert.doesNotMatch(r.message, /42P01|crm_won|relation|SQL/i);
      }
    }
  });

  it('sem módulo CRM => forbidden com texto fixo', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo, { wonWorkflow: { store: new MemoryWonWorkflowStore() } });
    const dealId = await approved(router, repo);
    const f = routerFetch(router, session(repo, { enabledModules: ['ERP'], moduleAccess: { crm: false, erp: true, chamados: false } }));
    const r = await wonWorkflowApi.loadChat(f, dealId);
    assert.ok(!r.ok && r.kind === 'forbidden');
    const net = await wonWorkflowApi.load(async () => { throw new Error('rede'); }, dealId);
    assert.ok(!net.ok && net.kind === 'error');
  });
});

describe('telas (fonte): ficha do negócio, Atualizar, RBAC e textos', () => {
  const drawer = src('src/app/components/DealRecordDrawer.tsx');
  const flow = src('src/app/components/DealWonWorkflowPanel.tsx');
  const chat = src('src/app/components/DealChatPanel.tsx');

  it('ficha do negócio tem as abas Fluxo de ganho e Chat, com o RBAC de edição', () => {
    assert.match(drawer, /label: 'Fluxo de ganho'/);
    assert.match(drawer, /label: 'Chat'/);
    assert.match(drawer, /<DealWonWorkflowPanel\s+dealId=\{deal\.id\}\s+canEdit=\{canEdit\}/);
    assert.match(drawer, /<DealChatPanel dealId=\{deal\.id\} canEdit=\{canEdit\}/);
  });

  it('botão Atualizar padrão (ListRefreshButton) nos dois painéis', () => {
    for (const s of [flow, chat]) {
      assert.match(s, /import ListRefreshButton from '\.\/ListRefreshButton'/);
      assert.match(s, /<ListRefreshButton/);
    }
  });

  it('só leitura sem permissão: nada de gravação habilitado fora de `editable`/`canEdit`', () => {
    assert.match(flow, /const editable = access\.canEdit && !closed/);
    assert.match(flow, /disabled=\{!editable \|\| busy\}/);
    assert.match(flow, /emptyFlowState\(\{[^}]*canEdit: access\.canEdit/);
    assert.match(chat, /access\.canEdit \? \(/);
    assert.match(chat, /deal-chat-readonly/);
  });

  it('estado amigável do 503 existe e não expõe detalhes técnicos', () => {
    assert.match(flow, /won-workflow-migration-pending/);
    assert.match(chat, /WonWorkflowBlockedNotice/);
    assert.doesNotMatch(flow + chat, /WON_WORKFLOW_MIGRATION_PENDING|42P01|0008/);
  });

  it('textos visíveis sem marcas de terceiros (ClickUp, Slack) nem nomes antigos', () => {
    const visible = (flow + chat + src('src/app/lib/won-workflow-ui.ts')).split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
    assert.doesNotMatch(visible.replace(/\/\*[\s\S]*?\*\//g, ''), />[^<{]*(ClickUp|Slack|HubSpot)[^<{]*</i);
    assert.doesNotMatch(visible, /'[^']*(ClickUp|Slack|HubSpot)[^']*'/i);
  });

  it('mudança de etapa passa por confirmação antes de gravar', () => {
    assert.match(flow, /won-workflow-confirm/);
    assert.match(flow, /setMoving\(m\)/);
    assert.match(flow, /wonWorkflowApi\.moveStage\(fetch as never, dealId, moving\.to/);
  });
});

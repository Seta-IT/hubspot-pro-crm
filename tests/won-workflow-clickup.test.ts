// Fluxo de ganho no padrão da lista "Negócios Fechados" (18/12/2026): distribuidor, pendências,
// itens pendentes, campos novos, anexos, avisos no sino e no chat, responsáveis por nome.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createInMemoryRepository } from '../src/db/repository';
import { MemoryChatStore } from '../src/modules/chat-interno/store';
import { findClosedDealCard, closedStageIdForWonWorkflowStage } from '../src/modules/deals/unified-pipelines';
import { ENTERPRISE_SALES_PIPELINE_ID, STAGE_WON } from '../src/modules/deals/sales-pipeline-stages';
import {
  addWonWorkflowAttachment,
  buildWonWorkflowFromProposal,
  ChatWonWorkflowNotifier,
  buildWonWorkflowNotifier,
  moveWonWorkflowStage,
  nextWonWorkflowStage,
  removeWonWorkflowAttachment,
  resolveWonWorkflowResponsaveis,
  safePublicLink,
  setWonWorkflowTaskDone,
  SinoWonWorkflowNotifier,
  updateWonWorkflowFields,
  wonWorkflowRecipients,
  WON_WORKFLOW_CHAT_GROUP_TITLE,
  WON_WORKFLOW_CHAT_SENDER,
  type WonWorkflowNotification,
  type WonWorkflowTask,
} from '../src/modules/deals/won-workflow';
import { WON_WORKFLOW_SOLUTION_OPTIONS, wonWorkflowFlowStagesFor } from '../src/modules/deals/won-workflow/definition';
import {
  assigneeLabel,
  emptyFlowState,
  fieldsDraftFrom,
  fieldsPatchFrom,
  openPendingItemsCount,
  shippingEmailDraft,
  WON_WORKFLOW_EMPTY_NOT_WON_MESSAGE,
  WON_WORKFLOW_EMPTY_WON_MESSAGE,
} from '../src/app/lib/won-workflow-ui';

const T0 = '2026-12-18T12:00:00.000Z';
let n = 0;
const ids = (p: string) => `${p}-${++n}`;

function wf(over: { channel?: 'PADRAO' | 'MERCADO_LIVRE' | 'DISTRIBUIDOR'; budgetType?: string } = {}) {
  return buildWonWorkflowFromProposal({
    dealId: 'deal-1',
    proposal: { id: 'prop-1', code: '4754', budgetType: over.budgetType ?? 'PRODUTOS', companyName: 'FOXCONN', sellerName: 'Vendedor X' },
    owner: { id: 'usr-vend', name: 'Vendedor X' },
    proposalLink: '/?tela=ERP_PROPOSALS&proposta=prop-1',
    publicProposalLink: 'https://sti-hub.setatelecom.com.br/p/abc123',
    client: { email: 'Compras@Cliente.com.br', phone: '(11) 99999-0000' },
    actor: 'Vendedor X',
    channel: over.channel,
    now: T0,
    idGen: ids,
  });
}

const USERS = [
  { id: 'usr-vend', name: 'Vendedor X', email: 'vendedor@setatelecom.com.br' },
  { id: 'usr-gus', name: 'Gustavo Galdino', email: 'gustavo.galdino@setatelecom.com.br' },
  { id: 'usr-eve', name: 'Evelyn Ternero', email: 'evelyn.ternero@setatelecom.com.br' },
  { id: 'usr-mar', name: 'Marcelo', email: 'marcelo@setatelecom.com.br' },
];

const doneAll = (tasks: WonWorkflowTask[]) => tasks.map((t) => ({ ...t, done: true }));

describe('fluxo de ganho x Negócios Fechados: regras', () => {
  it('campos novos nascem do negócio: e-mail/telefone do cliente e link público só https', () => {
    const c = wf();
    assert.equal(c.workflow.fields.clientEmail, 'compras@cliente.com.br');
    assert.equal(c.workflow.fields.clientPhone, '(11) 99999-0000');
    assert.equal(c.workflow.fields.publicProposalLink, 'https://sti-hub.setatelecom.com.br/p/abc123');
    assert.deepEqual(c.workflow.fields.pendingItems, []);
    assert.deepEqual(c.workflow.fields.attachments, []);
    assert.equal(safePublicLink('javascript:alert(1)'), null);
    assert.equal(safePublicLink('http://x.com/p/1'), null);
    // Aviso único de negócio fechado vai para todos os papéis e para o chat.
    const ap = c.notifications[0];
    assert.equal(ap.kind, 'APROVADO');
    assert.match(ap.text, /Mais um NEGÓCIO FECHADO/);
    assert.equal(ap.chat, true);
    assert.deepEqual([...(ap.audience || [])].sort(), ['FINANCEIRO', 'GESTAO', 'OPERACAO', 'VENDEDOR']);
  });

  it('via distribuidor: pula Separação e Expedição, sem compra, com tarefa de comissão', () => {
    const c = wf({ channel: 'DISTRIBUIDOR' });
    assert.equal(c.workflow.needsPurchase, false);
    const stages = wonWorkflowFlowStagesFor(c.workflow);
    assert.ok(!stages.includes('SEPARACAO'));
    assert.ok(!stages.includes('EXPEDICAO'));
    assert.equal(nextWonWorkflowStage('CONTRATO', false, 'DISTRIBUIDOR'), 'FATURAMENTO');
    assert.equal(nextWonWorkflowStage('FATURAMENTO', false, 'DISTRIBUIDOR'), 'ENTREGA_ACEITE');
    assert.ok(c.tasks.some((t) => /comiss/i.test(t.title) && t.assigneeRole === 'FINANCEIRO'));
    assert.ok(!c.tasks.some((t) => t.stage === 'SEPARACAO' || t.stage === 'EXPEDICAO'));
    assert.throws(
      () => moveWonWorkflowStage(c.workflow, c.tasks, { to: 'SEPARACAO', actor: 'x', now: T0, idGen: ids }),
      (e: { code?: string }) => e.code === 'STAGE_NOT_IN_CHANNEL'
    );
  });

  it('trocar para distribuidor refaz as tarefas abertas e recusa se a etapa atual some', () => {
    const c = wf();
    const r = updateWonWorkflowFields(c.workflow, c.tasks, { patch: { channel: 'DISTRIBUIDOR' }, actor: 'x', now: T0, idGen: ids });
    assert.equal(r.workflow.channel, 'DISTRIBUIDOR');
    assert.ok(!r.tasks.some((t) => !t.done && (t.stage === 'SEPARACAO' || t.stage === 'EXPEDICAO')));
    assert.ok(r.tasks.some((t) => /comiss/i.test(t.title)));
    const sep = moveWonWorkflowStage(c.workflow, doneAll(c.tasks), { to: 'SEPARACAO', actor: 'x', now: T0, idGen: ids });
    assert.throws(() => updateWonWorkflowFields(sep.workflow, sep.tasks, { patch: { channel: 'DISTRIBUIDOR' }, actor: 'x', now: T0, idGen: ids }));
  });

  it('entrar em Pendências cria a tarefa "Resolver pendência" para a gestão', () => {
    const c = wf();
    const r = moveWonWorkflowStage(c.workflow, c.tasks, { to: 'PENDENCIAS', reason: 'Falta PO do cliente', actor: 'x', now: T0, idGen: ids });
    const t = r.tasks.find((x) => x.key.startsWith('pendencia-'));
    assert.ok(t);
    assert.equal(t!.title, 'Resolver pendência: Falta PO do cliente');
    assert.equal(t!.assigneeRole, 'GESTAO');
    assert.equal(r.tasks.length, c.tasks.length + 1);
    assert.ok(r.notifications.some((x) => x.kind === 'PENDENCIA'));
  });

  it('campo Pendências diferente de "Não" abre uma tarefa (uma por vez) e avisa', () => {
    const c = wf();
    const r = updateWonWorkflowFields(c.workflow, c.tasks, { patch: { pendingFlag: 'Importação' }, actor: 'x', now: T0, idGen: ids });
    assert.equal(r.workflow.fields.pendingFlag, 'Importação');
    const open = r.tasks.filter((t) => t.key.startsWith('pendencia-') && !t.done);
    assert.equal(open.length, 1);
    assert.match(open[0].title, /Tarefas pendentes \(Importação\)/);
    assert.ok(r.notifications.some((x) => x.kind === 'PENDENCIA'));
    const again = updateWonWorkflowFields(r.workflow, r.tasks, { patch: { pendingFlag: 'Sim' }, actor: 'x', now: T0, idGen: ids });
    assert.equal(again.tasks.filter((t) => t.key.startsWith('pendencia-') && !t.done).length, 1);
    const nao = updateWonWorkflowFields(c.workflow, c.tasks, { patch: { pendingFlag: 'Não' }, actor: 'x', now: T0, idGen: ids });
    assert.equal(nao.tasks.length, c.tasks.length);
    assert.throws(() => updateWonWorkflowFields(c.workflow, c.tasks, { patch: { pendingFlag: 'Talvez' }, actor: 'x', now: T0, idGen: ids }));
  });

  it('prioridade, prazo e contato validados', () => {
    const c = wf();
    const r = updateWonWorkflowFields(c.workflow, c.tasks, {
      patch: { priority: 'Urgente', dueDate: '2027-01-15', clientEmail: 'a@b.com', clientPhone: '11 4000-0000' },
      actor: 'x',
      now: T0,
      idGen: ids,
    });
    assert.equal(r.workflow.fields.priority, 'Urgente');
    assert.equal(r.workflow.fields.dueDate, '2027-01-15');
    assert.throws(() => updateWonWorkflowFields(c.workflow, c.tasks, { patch: { dueDate: '15/01/2027' }, actor: 'x', now: T0, idGen: ids }));
    assert.throws(() => updateWonWorkflowFields(c.workflow, c.tasks, { patch: { clientEmail: 'sem-arroba' }, actor: 'x', now: T0, idGen: ids }));
    assert.throws(() => updateWonWorkflowFields(c.workflow, c.tasks, { patch: { priority: 'Máxima' }, actor: 'x', now: T0, idGen: ids }));
  });

  it('itens pendentes de envio/devolução bloqueiam o Concluído até serem resolvidos', () => {
    const c = wf({ channel: 'DISTRIBUIDOR' });
    const withItem = updateWonWorkflowFields(c.workflow, c.tasks, {
      patch: { pendingItems: [{ kind: 'ENVIO', description: 'Fonte 48V', quantity: 2, resolved: false }] },
      actor: 'x',
      now: T0,
      idGen: ids,
    });
    const item = withItem.workflow.fields.pendingItems![0];
    assert.ok(item.id);
    assert.equal(item.quantity, 2);
    let w = withItem.workflow;
    let tasks = doneAll(withItem.tasks);
    for (const to of ['FATURAMENTO', 'ENTREGA_ACEITE'] as const) {
      const m = moveWonWorkflowStage(w, tasks, { to, actor: 'x', now: T0, idGen: ids });
      w = m.workflow;
      tasks = doneAll(m.tasks);
    }
    assert.throws(
      () => moveWonWorkflowStage(w, tasks, { to: 'CONCLUIDO', actor: 'x', now: T0, idGen: ids }),
      (e: { code?: string }) => e.code === 'OPEN_PENDING_ITEMS'
    );
    const resolved = updateWonWorkflowFields(w, tasks, { patch: { pendingItems: [{ ...item, resolved: true }] }, actor: 'x', now: T0, idGen: ids });
    assert.equal(resolved.workflow.fields.pendingItems![0].id, item.id);
    assert.equal(resolved.workflow.fields.pendingItems![0].resolved, true);
    assert.equal(openPendingItemsCount(resolved.workflow), 0);
    const end = moveWonWorkflowStage(resolved.workflow, doneAll(resolved.tasks), { to: 'CONCLUIDO', actor: 'x', now: T0, idGen: ids });
    assert.equal(end.workflow.stage, 'CONCLUIDO');
  });

  it('entrar em Separação avisa a operação com o checklist; enviar avisa o chat', () => {
    const c = wf();
    const sep = moveWonWorkflowStage(c.workflow, doneAll(c.tasks), { to: 'SEPARACAO', actor: 'x', now: T0, idGen: ids });
    const etapa = sep.notifications.find((x) => x.kind === 'ETAPA');
    assert.ok(etapa);
    assert.deepEqual(etapa!.audience, ['OPERACAO']);
    assert.ok(sep.tasks.some((t) => t.stage === 'SEPARACAO' && /PN e SN/.test(t.title)));
    const env = moveWonWorkflowStage(sep.workflow, doneAll(sep.tasks), { to: 'ENTREGA_ACEITE', actor: 'x', now: T0, idGen: ids });
    const enviado = env.notifications.find((x) => x.kind === 'ENVIADO');
    assert.ok(enviado?.chat);
  });

  it('anexos NF/técnico: entra, sai e registra na linha do tempo', () => {
    const c = wf();
    const a = addWonWorkflowAttachment(c.workflow, c.tasks, {
      attachment: { id: 'att-1', kind: 'NOTA_FISCAL', filename: 'nf-123.pdf', sizeBytes: 1000 },
      actor: 'Evelyn',
      now: T0,
      idGen: ids,
    });
    assert.equal(a.workflow.fields.attachments!.length, 1);
    assert.equal(a.events[0].type, 'ATTACHMENT_ADDED');
    const r = removeWonWorkflowAttachment(a.workflow, a.tasks, { attachmentId: 'att-1', actor: 'Evelyn', now: T0, idGen: ids });
    assert.equal(r.workflow.fields.attachments!.length, 0);
    assert.throws(() => removeWonWorkflowAttachment(r.workflow, r.tasks, { attachmentId: 'att-1', actor: 'x', now: T0, idGen: ids }));
  });

  it('tarefas existentes continuam marcáveis', () => {
    const c = wf();
    const t = c.tasks[0];
    const r = setWonWorkflowTaskDone(c.workflow, c.tasks, { taskId: t.id, done: true, actor: 'x', now: T0, idGen: ids });
    assert.ok(r.tasks.find((x) => x.id === t.id)?.done);
  });
});

describe('responsáveis por nome e avisos no sino e no chat', () => {
  it('papéis viram pessoas (Gustavo, Evelyn, Marcelo) e a variável troca', () => {
    const r = resolveWonWorkflowResponsaveis(USERS, { id: 'usr-vend', name: 'Vendedor X' }, {});
    assert.equal(r.OPERACAO.name, 'Gustavo Galdino');
    assert.equal(r.FINANCEIRO.name, 'Evelyn Ternero');
    assert.equal(r.GESTAO.userId, 'usr-mar');
    assert.equal(r.VENDEDOR.userId, 'usr-vend');
    const alt = resolveWonWorkflowResponsaveis(USERS, { id: 'usr-vend', name: 'Vendedor X' }, { STI_WON_WORKFLOW_RESPONSAVEIS: 'OPERACAO=marcelo@setatelecom.com.br' });
    assert.equal(alt.OPERACAO.userId, 'usr-mar');
    assert.match(assigneeLabel('OPERACAO', { OPERACAO: 'Gustavo Galdino' }), /Gustavo Galdino/);
    assert.match(assigneeLabel('FINANCEIRO', {}), /Financeiro/);
  });

  it('sino: avisa o público menos quem fez a ação, com chave única', async () => {
    const c = wf();
    const ap = c.notifications[0] as WonWorkflowNotification;
    assert.deepEqual(wonWorkflowRecipients(ap, USERS, {}).sort(), ['usr-eve', 'usr-gus', 'usr-mar']);
    const calls: unknown[] = [];
    const sino = new SinoWonWorkflowNotifier(() => USERS, async (_u, ev) => {
      calls.push(...ev);
      return ev.length;
    }, {});
    const r = await sino.notify(ap);
    assert.equal(r.delivered, true);
    const ev = calls[0] as { para: string[]; chave: string; link: { tipo: string; id: string } };
    assert.equal(ev.chave, `won-workflow:${ap.id}`);
    assert.deepEqual(ev.link, { tipo: 'negocio', id: 'deal-1' });
  });

  it('chat: cria o grupo "Negócios Fechados" uma vez e posta como STI-hub', async () => {
    const store = new MemoryChatStore();
    const chat = new ChatWonWorkflowNotifier(() => store, () => USERS, {});
    const c = wf();
    const ap = c.notifications[0] as WonWorkflowNotification;
    assert.equal((await chat.notify(ap)).delivered, true);
    assert.equal((await chat.notify({ ...ap, id: 'outro' })).delivered, true);
    const grupos = (await store.listarConversas(WON_WORKFLOW_CHAT_SENDER.uid)).filter((g) => g.titulo === WON_WORKFLOW_CHAT_GROUP_TITLE);
    assert.equal(grupos.length, 1);
    const uids = grupos[0].participantes.map((p) => p.uid).sort();
    assert.deepEqual(uids, ['sti-hub-sistema', 'usr-eve', 'usr-gus', 'usr-mar', 'usr-vend']);
    const msgs = (await store.listarMensagens('usr-gus', grupos[0].id))!;
    assert.equal(msgs.length, 2);
    assert.match(msgs[0].texto, /Mais um NEGÓCIO FECHADO/);
    // Avisos que não são de chat não postam.
    const etapa = { ...ap, kind: 'ETAPA' as const, chat: false };
    assert.equal((await chat.notify(etapa)).delivered, false);
  });

  it('flags desligam sino e chat', () => {
    const base = { usuarios: () => USERS, entregarSino: async () => 0, chat: () => new MemoryChatStore() };
    assert.match(buildWonWorkflowNotifier({ ...base, env: {} }).name, /sino\+chat-interno/);
    assert.equal(buildWonWorkflowNotifier({ ...base, env: { STI_WON_WORKFLOW_SINO: '0', STI_WON_WORKFLOW_CHAT: '0' } }).enabled, false);
  });
});

describe('tela do fluxo (lib)', () => {
  it('estado vazio: uma mensagem só e o atalho certo', () => {
    assert.deepEqual(emptyFlowState({ hasLinkedProposal: true, dealWon: false, canEdit: true, canMarkWon: true }), {
      message: WON_WORKFLOW_EMPTY_NOT_WON_MESSAGE,
      action: 'mark_won',
    });
    assert.equal(emptyFlowState({ hasLinkedProposal: true, dealWon: true, canEdit: true, canMarkWon: true }).action, 'open');
    assert.equal(emptyFlowState({ hasLinkedProposal: true, dealWon: true, canEdit: true, canMarkWon: true }).message, WON_WORKFLOW_EMPTY_WON_MESSAGE);
    assert.equal(emptyFlowState({ hasLinkedProposal: true, dealWon: false, canEdit: false, canMarkWon: true }).action, null);
    assert.equal(emptyFlowState({ hasLinkedProposal: false, dealWon: true, canEdit: true, canMarkWon: true }).action, null);
  });

  it('e-mail de envio para o cliente: escapa HTML e usa o e-mail do cliente', () => {
    const c = wf();
    assert.equal(shippingEmailDraft(c.workflow), null);
    const w = { ...c.workflow, fields: { ...c.workflow.fields, shipping: 'Correios', tracking: '<b>BR123</b>' } };
    const d = shippingEmailDraft(w)!;
    assert.deepEqual(d.to, ['compras@cliente.com.br']);
    assert.match(d.subject, /4754/);
    assert.ok(d.bodyHtml.includes('&lt;b&gt;BR123'));
    assert.ok(!d.bodyHtml.includes('<b>BR123'));
  });

  it('rascunho dos campos manda só o que mudou, incluindo itens pendentes', () => {
    const c = wf();
    const draft = fieldsDraftFrom(c.workflow);
    assert.deepEqual(fieldsPatchFrom(c.workflow, draft), {});
    const patch = fieldsPatchFrom(c.workflow, {
      ...draft,
      priority: 'Alta',
      solution: WON_WORKFLOW_SOLUTION_OPTIONS[0],
      pendingItems: [{ kind: 'DEVOLUCAO', description: 'Rádio com defeito', quantity: 1, resolved: false }],
    });
    assert.equal(patch.priority, 'Alta');
    assert.ok(Array.isArray(patch.pendingItems));
  });
});

describe('card de Negócios Fechados acompanha a etapa do fluxo', () => {
  it('syncClosedDealCardForWorkflow move o card', () => {
    const repo = createInMemoryRepository();
    const won = repo.createDeal({ title: 'Ganho', value: 10, pipelineId: ENTERPRISE_SALES_PIPELINE_ID, stageId: STAGE_WON });
    repo.ensureClosedDealCardForWonDeal(won.id);
    assert.equal(repo.syncClosedDealCardForWorkflow(won.id, 'SEPARACAO'), true);
    assert.equal(findClosedDealCard(repo.getState(), won.id)?.stageId, closedStageIdForWonWorkflowStage('SEPARACAO'));
    assert.equal(repo.syncClosedDealCardForWorkflow(won.id, 'SEPARACAO'), false);
    assert.equal(repo.syncClosedDealCardForWorkflow('nao-existe', 'SEPARACAO'), false);
  });
});

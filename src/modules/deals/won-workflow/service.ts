// Regras puras do workflow de negócio ganho: criar, mover etapa, concluir tarefa, editar campos e
// detectar atraso. Cada operação devolve os eventos automáticos (linha do tempo) e os avisos
// (Slack, desligado por padrão). Nada aqui grava ou chama a rede.
import {
  WON_WORKFLOW_CLOSED_STAGES,
  WON_WORKFLOW_EDITABLE_FIELDS,
  WON_WORKFLOW_FREIGHT_PAID_BY_OPTIONS,
  WON_WORKFLOW_SHIPPING_OPTIONS,
  WON_WORKFLOW_STAGE_LABELS,
  WON_WORKFLOW_SUPPLIER_OPTIONS,
  type WonWorkflowFields,
  type WonWorkflowSaleChannel,
  type WonWorkflowStage,
  type WonWorkflowSupplierOrder,
  isWonWorkflowStage,
  solutionFromBudgetType,
  wonWorkflowName,
  wonWorkflowTaskTemplatesFor,
} from './definition';
import type { DealEvent, WonWorkflow, WonWorkflowNotification, WonWorkflowNotificationKind, WonWorkflowTask } from './types';

export type IdGen = (prefix: string) => string;

let seq = 0;
export const defaultIdGen: IdGen = (prefix) =>
  `${prefix}-${Date.now().toString(36)}-${(++seq).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export class WonWorkflowError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 400,
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
  }
}

export interface WonWorkflowChange {
  workflow: WonWorkflow;
  tasks: WonWorkflowTask[];
  events: DealEvent[];
  notifications: WonWorkflowNotification[];
}

export interface WonWorkflowProposalInput {
  id: string;
  code: string;
  budgetType?: string | null;
  serviceType?: string | null;
  companyName?: string | null;
  sellerName?: string | null;
}

const PURCHASE_DEFAULT_BY_TYPE: Record<string, boolean> = {
  PRODUTOS: true,
  CONJUNTO: true,
  SPARE_PARTS: true,
  LOCACAO: true,
  SERVICOS: false,
};

export function defaultNeedsPurchase(budgetType?: string | null): boolean {
  const k = String(budgetType || '').trim().toUpperCase();
  return k in PURCHASE_DEFAULT_BY_TYPE ? PURCHASE_DEFAULT_BY_TYPE[k] : true;
}

function event(
  idGen: IdGen,
  wf: Pick<WonWorkflow, 'id' | 'dealId'>,
  type: DealEvent['type'],
  title: string,
  actor: string,
  now: string,
  metadata: Record<string, unknown> = {},
  body: string | null = null
): DealEvent {
  return { id: idGen('dev'), dealId: wf.dealId, workflowId: wf.id, type, title, body, actor, metadata, createdAt: now };
}

function notification(
  idGen: IdGen,
  wf: Pick<WonWorkflow, 'id' | 'dealId' | 'name'>,
  kind: WonWorkflowNotificationKind,
  text: string,
  now: string
): WonWorkflowNotification {
  return {
    id: idGen('wfn'),
    kind,
    dealId: wf.dealId,
    workflowId: wf.id,
    title: wf.name,
    text,
    createdAt: now,
  };
}

function buildTasks(wf: WonWorkflow, idGen: IdGen, now: string, onlyStage?: WonWorkflowStage): WonWorkflowTask[] {
  return wonWorkflowTaskTemplatesFor({ channel: wf.channel, needsPurchase: wf.needsPurchase })
    .map((t, i) => ({ t, i }))
    .filter(({ t }) => !onlyStage || t.stage === onlyStage)
    .map(({ t, i }) => ({
      id: idGen('wft'),
      workflowId: wf.id,
      dealId: wf.dealId,
      key: t.key,
      stage: t.stage,
      title: t.title,
      assigneeRole: t.assigneeRole,
      order: i + 1,
      done: false,
      doneAt: null,
      doneBy: null,
      createdAt: now,
    }));
}

/** Cria o fluxo na aprovação da proposta (regra 5). */
export function buildWonWorkflowFromProposal(input: {
  dealId: string;
  proposal: WonWorkflowProposalInput;
  owner: { id: string | null; name: string };
  proposalLink: string;
  actor: string;
  channel?: WonWorkflowSaleChannel;
  needsPurchase?: boolean;
  now?: string;
  idGen?: IdGen;
}): WonWorkflowChange {
  const idGen = input.idGen || defaultIdGen;
  const now = input.now || new Date().toISOString();
  const channel: WonWorkflowSaleChannel = input.channel === 'MERCADO_LIVRE' ? 'MERCADO_LIVRE' : 'PADRAO';
  const needsPurchase = typeof input.needsPurchase === 'boolean' ? input.needsPurchase : defaultNeedsPurchase(input.proposal.budgetType);
  const solution = solutionFromBudgetType(input.proposal.budgetType, input.proposal.serviceType);
  const company = String(input.proposal.companyName || '').trim();
  const proposalNumber = String(input.proposal.code || '').trim();
  const fields: WonWorkflowFields = {
    proposalNumber,
    proposalLink: input.proposalLink,
    solution,
    company,
    shipping: channel === 'MERCADO_LIVRE' ? 'Mercado Livre' : null,
    freightPaidBy: null,
    tracking: null,
    supplierOrders: [],
    invoiceNumber: null,
    itemsSent: null,
    marketplaceOrderNumber: null,
  };
  const workflow: WonWorkflow = {
    id: idGen('wf'),
    dealId: input.dealId,
    proposalId: input.proposal.id,
    proposalCode: proposalNumber,
    name: wonWorkflowName({ proposalNumber, company, solution }),
    stage: 'CONTRATO',
    resumeStage: null,
    stageEnteredAt: now,
    channel,
    needsPurchase,
    ownerId: input.owner.id,
    ownerName: input.owner.name,
    fields,
    pendingReason: null,
    cancelReason: null,
    delayNotifiedStage: null,
    createdBy: input.actor,
    createdAt: now,
    updatedAt: now,
    closedAt: null,
    version: 1,
  };
  const tasks = buildTasks(workflow, idGen, now);
  return {
    workflow,
    tasks,
    events: [
      event(idGen, workflow, 'WORKFLOW_CREATED', `Fluxo de negócio ganho aberto: ${workflow.name}`, input.actor, now, {
        stage: workflow.stage,
        channel,
        needsPurchase,
        taskCount: tasks.length,
      }),
    ],
    notifications: [
      notification(idGen, workflow, 'APROVADO', `Proposta ${proposalNumber} aprovada. Responsável: ${workflow.ownerName}.`, now),
    ],
  };
}

export function isWonWorkflowClosed(wf: Pick<WonWorkflow, 'stage'>): boolean {
  return WON_WORKFLOW_CLOSED_STAGES.includes(wf.stage);
}

function cleanText(v: unknown, max: number): string {
  return String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

/** Move a etapa. Pendências e Cancelado exigem motivo; Concluído exige todas as tarefas feitas. */
export function moveWonWorkflowStage(
  wf: WonWorkflow,
  tasks: WonWorkflowTask[],
  input: { to: unknown; reason?: unknown; actor: string; now?: string; idGen?: IdGen }
): WonWorkflowChange {
  const idGen = input.idGen || defaultIdGen;
  const now = input.now || new Date().toISOString();
  const to = input.to;
  if (!isWonWorkflowStage(to)) throw new WonWorkflowError('INVALID_STAGE', 'Etapa inválida.');
  if (isWonWorkflowClosed(wf)) throw new WonWorkflowError('WORKFLOW_CLOSED', 'O fluxo já foi encerrado.', 409);
  if (to === wf.stage) throw new WonWorkflowError('SAME_STAGE', 'O fluxo já está nesta etapa.', 409);
  if (to === 'COMPRA' && !wf.needsPurchase) {
    throw new WonWorkflowError('PURCHASE_NOT_NEEDED', 'Este negócio não tem etapa de compra. Marque "precisa de compra" antes.');
  }
  const reason = cleanText(input.reason, 1000);
  if ((to === 'PENDENCIAS' || to === 'CANCELADO') && !reason) {
    throw new WonWorkflowError('REASON_REQUIRED', to === 'PENDENCIAS' ? 'Descreva a pendência.' : 'Informe o motivo do cancelamento.');
  }
  if (to === 'CONCLUIDO') {
    const open = tasks.filter((t) => !t.done);
    if (open.length) {
      throw new WonWorkflowError('OPEN_TASKS', 'Conclua as tarefas abertas antes de encerrar.', 409, {
        openTasks: open.map((t) => ({ id: t.id, title: t.title, stage: t.stage })),
      });
    }
  }
  const from = wf.stage;
  const next: WonWorkflow = {
    ...wf,
    stage: to,
    stageEnteredAt: now,
    resumeStage: to === 'PENDENCIAS' || to === 'PAUSADO' ? (from === 'PENDENCIAS' || from === 'PAUSADO' ? wf.resumeStage : from) : null,
    pendingReason: to === 'PENDENCIAS' ? reason : from === 'PENDENCIAS' ? null : wf.pendingReason,
    cancelReason: to === 'CANCELADO' ? reason : wf.cancelReason,
    closedAt: to === 'CONCLUIDO' || to === 'CANCELADO' ? now : null,
    delayNotifiedStage: null,
    updatedAt: now,
  };
  const label = (s: WonWorkflowStage) => WON_WORKFLOW_STAGE_LABELS[s];
  const events = [
    event(idGen, next, 'STAGE_CHANGED', `Etapa: ${label(from)} → ${label(to)}`, input.actor, now, { from, to, ...(reason ? { reason } : {}) }, reason || null),
  ];
  const notifications: WonWorkflowNotification[] = [];
  if (to === 'PENDENCIAS') notifications.push(notification(idGen, next, 'PENDENCIA', `Pendência em ${label(from)}: ${reason}`, now));
  if (to === 'ENTREGA_ACEITE') {
    const tr = next.fields.tracking ? ` Rastreio: ${next.fields.tracking}.` : '';
    notifications.push(notification(idGen, next, 'ENVIADO', `Pedido enviado${next.fields.shipping ? ` via ${next.fields.shipping}` : ''}.${tr}`, now));
  }
  if (to === 'CONCLUIDO') notifications.push(notification(idGen, next, 'ENCERRADO', 'Negócio entregue e encerrado.', now));
  if (to === 'CANCELADO') notifications.push(notification(idGen, next, 'ENCERRADO', `Negócio cancelado: ${reason}`, now));
  return { workflow: next, tasks, events, notifications };
}

/** Marca ou desmarca uma tarefa. Fluxo encerrado não aceita mudança. */
export function setWonWorkflowTaskDone(
  wf: WonWorkflow,
  tasks: WonWorkflowTask[],
  input: { taskId: string; done: unknown; actor: string; now?: string; idGen?: IdGen }
): WonWorkflowChange & { task: WonWorkflowTask } {
  const idGen = input.idGen || defaultIdGen;
  const now = input.now || new Date().toISOString();
  if (typeof input.done !== 'boolean') throw new WonWorkflowError('INVALID_DONE', 'Informe done: true ou false.');
  if (isWonWorkflowClosed(wf)) throw new WonWorkflowError('WORKFLOW_CLOSED', 'O fluxo já foi encerrado.', 409);
  const current = tasks.find((t) => t.id === input.taskId);
  if (!current) throw new WonWorkflowError('TASK_NOT_FOUND', 'Tarefa não encontrada.', 404);
  if (current.done === input.done) return { workflow: wf, tasks, events: [], notifications: [], task: current };
  const task: WonWorkflowTask = {
    ...current,
    done: input.done,
    doneAt: input.done ? now : null,
    doneBy: input.done ? input.actor : null,
  };
  const nextTasks = tasks.map((t) => (t.id === task.id ? task : t));
  const workflow = { ...wf, updatedAt: now };
  const ev = event(
    idGen,
    workflow,
    input.done ? 'TASK_COMPLETED' : 'TASK_REOPENED',
    `${input.done ? 'Tarefa concluída' : 'Tarefa reaberta'}: ${task.title}`,
    input.actor,
    now,
    { taskId: task.id, key: task.key, stage: task.stage }
  );
  return { workflow, tasks: nextTasks, events: [ev], notifications: [], task };
}

function optionalOption(field: string, v: unknown, options: readonly string[]): string | null {
  if (v === null || v === '') return null;
  const s = cleanText(v, 120);
  if (!options.includes(s)) throw new WonWorkflowError('INVALID_FIELD', `Valor inválido para ${field}.`, 400, { field, options });
  return s;
}

function optionalText(v: unknown, max: number): string | null {
  if (v === null || v === undefined) return null;
  const s = cleanText(v, max);
  return s || null;
}

function supplierOrders(v: unknown): WonWorkflowSupplierOrder[] {
  if (!Array.isArray(v)) throw new WonWorkflowError('INVALID_FIELD', 'supplierOrders deve ser uma lista.', 400, { field: 'supplierOrders' });
  if (v.length > 20) throw new WonWorkflowError('INVALID_FIELD', 'Máximo de 20 pedidos de fornecedor.', 400, { field: 'supplierOrders' });
  return v.map((raw) => {
    const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const supplier = optionalOption('supplierOrders.supplier', r.supplier, WON_WORKFLOW_SUPPLIER_OPTIONS);
    if (!supplier) throw new WonWorkflowError('INVALID_FIELD', 'Informe o fornecedor.', 400, { field: 'supplierOrders' });
    return { supplier, orderNumber: cleanText(r.orderNumber, 80) };
  });
}

const FIELD_LABELS: Record<string, string> = {
  shipping: 'Envio',
  freightPaidBy: 'Frete pago por',
  tracking: 'Rastreio',
  supplierOrders: 'Fornecedor e nº do pedido',
  invoiceNumber: 'NF',
  itemsSent: 'Itens enviados',
  marketplaceOrderNumber: 'Nº do pedido (ML)',
  solution: 'Solução',
  needsPurchase: 'Precisa de compra',
};

/** Atualiza os campos do ClickUp; `needsPurchase` cria ou remove as tarefas abertas de Compra. */
export function updateWonWorkflowFields(
  wf: WonWorkflow,
  tasks: WonWorkflowTask[],
  input: { patch: unknown; actor: string; now?: string; idGen?: IdGen }
): WonWorkflowChange {
  const idGen = input.idGen || defaultIdGen;
  const now = input.now || new Date().toISOString();
  if (isWonWorkflowClosed(wf)) throw new WonWorkflowError('WORKFLOW_CLOSED', 'O fluxo já foi encerrado.', 409);
  const patch = (input.patch && typeof input.patch === 'object' ? input.patch : null) as Record<string, unknown> | null;
  if (!patch) throw new WonWorkflowError('INVALID_BODY', 'Envie os campos a alterar.');
  const allowed = new Set<string>([...WON_WORKFLOW_EDITABLE_FIELDS, 'needsPurchase']);
  const unknownKeys = Object.keys(patch).filter((k) => !allowed.has(k));
  if (unknownKeys.length) throw new WonWorkflowError('UNKNOWN_FIELD', 'Campo não editável.', 400, { fields: unknownKeys });
  const fields: WonWorkflowFields = { ...wf.fields };
  const changed: string[] = [];
  const set = <K extends keyof WonWorkflowFields>(k: K, v: WonWorkflowFields[K]) => {
    if (JSON.stringify(fields[k]) !== JSON.stringify(v)) {
      fields[k] = v;
      changed.push(k);
    }
  };
  if ('shipping' in patch) set('shipping', optionalOption('shipping', patch.shipping, WON_WORKFLOW_SHIPPING_OPTIONS));
  if ('freightPaidBy' in patch) set('freightPaidBy', optionalOption('freightPaidBy', patch.freightPaidBy, WON_WORKFLOW_FREIGHT_PAID_BY_OPTIONS));
  if ('tracking' in patch) set('tracking', optionalText(patch.tracking, 200));
  if ('supplierOrders' in patch) set('supplierOrders', supplierOrders(patch.supplierOrders));
  if ('invoiceNumber' in patch) set('invoiceNumber', optionalText(patch.invoiceNumber, 60));
  if ('itemsSent' in patch) set('itemsSent', optionalText(patch.itemsSent, 2000));
  if ('marketplaceOrderNumber' in patch) set('marketplaceOrderNumber', optionalText(patch.marketplaceOrderNumber, 80));
  if ('solution' in patch) {
    const s = cleanText(patch.solution, 120);
    if (!s) throw new WonWorkflowError('INVALID_FIELD', 'Informe a solução.', 400, { field: 'solution' });
    set('solution', s);
  }
  let workflow: WonWorkflow = { ...wf, fields };
  let nextTasks = tasks;
  if ('needsPurchase' in patch) {
    if (typeof patch.needsPurchase !== 'boolean') throw new WonWorkflowError('INVALID_FIELD', 'needsPurchase deve ser true ou false.', 400, { field: 'needsPurchase' });
    if (patch.needsPurchase !== wf.needsPurchase) {
      if (!patch.needsPurchase && wf.stage === 'COMPRA') {
        throw new WonWorkflowError('IN_PURCHASE_STAGE', 'Mova o fluxo para outra etapa antes de remover a compra.', 409);
      }
      workflow = { ...workflow, needsPurchase: patch.needsPurchase };
      changed.push('needsPurchase');
      nextTasks = patch.needsPurchase
        ? [...tasks, ...buildTasks(workflow, idGen, now, 'COMPRA').filter((t) => !tasks.some((x) => x.key === t.key))]
        : tasks.filter((t) => t.stage !== 'COMPRA' || t.done);
    }
  }
  if (!changed.length) return { workflow: wf, tasks, events: [], notifications: [] };
  if (changed.includes('solution')) {
    workflow.name = wonWorkflowName({ proposalNumber: fields.proposalNumber, company: fields.company, solution: fields.solution });
  }
  workflow.updatedAt = now;
  const summary = changed.map((k) => FIELD_LABELS[k] || k).join(', ');
  const ev = event(idGen, workflow, 'FIELDS_UPDATED', `Campos atualizados: ${summary}`, input.actor, now, {
    fields: changed,
    values: Object.fromEntries(changed.map((k) => [k, k === 'needsPurchase' ? workflow.needsPurchase : (fields as unknown as Record<string, unknown>)[k]])),
  });
  return { workflow, tasks: nextTasks, events: [ev], notifications: [] };
}

/** Prazo padrão (dias corridos) por etapa antes do aviso de atraso. Ajustável depois. */
export const WON_WORKFLOW_STAGE_SLA_DAYS: Readonly<Partial<Record<WonWorkflowStage, number>>> = Object.freeze({
  CONTRATO: 3,
  COMPRA: 10,
  SEPARACAO: 3,
  FATURAMENTO: 2,
  EXPEDICAO: 2,
  ENTREGA_ACEITE: 7,
  PENDENCIAS: 3,
});

export function wonWorkflowDelay(wf: WonWorkflow, now: string | Date = new Date()): { delayed: boolean; daysInStage: number; slaDays: number | null } {
  const sla = WON_WORKFLOW_STAGE_SLA_DAYS[wf.stage] ?? null;
  const ms = new Date(now).getTime() - new Date(wf.stageEnteredAt).getTime();
  const daysInStage = Math.max(0, Math.floor(ms / 86_400_000));
  return { delayed: sla !== null && !isWonWorkflowClosed(wf) && daysInStage > sla, daysInStage, slaDays: sla };
}

/** Aviso de atraso (uma vez por etapa). Devolve null quando não há o que avisar. */
export function wonWorkflowDelayCheck(wf: WonWorkflow, input: { now?: string; idGen?: IdGen } = {}): { workflow: WonWorkflow; notification: WonWorkflowNotification } | null {
  const now = input.now || new Date().toISOString();
  const d = wonWorkflowDelay(wf, now);
  if (!d.delayed || wf.delayNotifiedStage === wf.stage) return null;
  const workflow = { ...wf, delayNotifiedStage: wf.stage, updatedAt: now };
  return {
    workflow,
    notification: notification(
      input.idGen || defaultIdGen,
      workflow,
      'ATRASO',
      `Atraso em ${WON_WORKFLOW_STAGE_LABELS[wf.stage]}: ${d.daysInStage} dias na etapa (prazo ${d.slaDays}).`,
      now
    ),
  };
}

/** Aviso de recusa (a proposta recusada não abre fluxo; o aviso vai pelo negócio). */
export function rejectionNotification(input: {
  dealId: string;
  proposalCode: string;
  company?: string | null;
  reason?: string | null;
  now?: string;
  idGen?: IdGen;
}): WonWorkflowNotification {
  const now = input.now || new Date().toISOString();
  const name = wonWorkflowName({ proposalNumber: input.proposalCode, company: input.company });
  const reason = cleanText(input.reason, 500);
  return {
    id: (input.idGen || defaultIdGen)('wfn'),
    kind: 'RECUSADO',
    dealId: input.dealId,
    workflowId: null,
    title: name,
    text: `Proposta ${input.proposalCode} recusada.${reason ? ` Motivo: ${reason}` : ''}`,
    createdAt: now,
  };
}

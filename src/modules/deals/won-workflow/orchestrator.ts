// Orquestra regras puras + store + aviso. Usado pelo router; testável com o store em memória.
import { buildDealMessage, buildDealTimeline, type CrmTimelineEventLike, type DealTimelineItem } from './chat';
import {
  WON_WORKFLOW_STAGE_LABELS,
  WON_WORKFLOW_STAGES,
  wonWorkflowFlowStagesFor,
  type WonWorkflowAssigneeRole,
  type WonWorkflowAttachmentKind,
  type WonWorkflowSaleChannel,
  type WonWorkflowStage,
} from './definition';
import type { WonWorkflowNotifier } from './notifier';
import { DisabledWonWorkflowNotifier } from './notifier';
import {
  addWonWorkflowAttachment,
  removeWonWorkflowAttachment,
  buildWonWorkflowFromProposal,
  defaultIdGen,
  moveWonWorkflowStage,
  rejectionNotification,
  setWonWorkflowTaskDone,
  updateWonWorkflowFields,
  wonWorkflowDelay,
  wonWorkflowDelayCheck,
  WonWorkflowError,
  type IdGen,
  type WonWorkflowChange,
  type WonWorkflowProposalInput,
} from './service';
import type { WonWorkflowStore } from './store';
import type { DealMessage, WonWorkflow, WonWorkflowNotification, WonWorkflowTask } from './types';

/** Cron do Cloud Scheduler: GET /api/cron/won-workflow-delays dispara scanDelays (10/12/2026). */
export const WON_WORKFLOW_DELAYS_CRON_PATH = '/api/cron/won-workflow-delays';

export interface WonWorkflowView {
  workflow: WonWorkflow;
  tasks: WonWorkflowTask[];
  delay: ReturnType<typeof wonWorkflowDelay>;
  stages: Array<{ id: string; label: string }>;
  /** Etapas do fluxo na ordem, para este tipo de entrega e compra. */
  flowStages: WonWorkflowStage[];
  /** Nome de quem responde por cada papel (null = ninguém configurado). */
  responsaveis: Record<WonWorkflowAssigneeRole, string | null>;
}

export interface WonWorkflowHooks {
  /** Nome por papel (vendedor = dono do negócio). */
  responsaveis?: (wf: WonWorkflow) => Partial<Record<WonWorkflowAssigneeRole, string | null>>;
  /** Depois de mudar de etapa (ex.: mover o card do funil Negócios Fechados). Nunca derruba a operação. */
  onStageChanged?: (wf: WonWorkflow) => void | Promise<void>;
}

export class WonWorkflowService {
  constructor(
    private readonly store: WonWorkflowStore,
    private readonly notifier: WonWorkflowNotifier = new DisabledWonWorkflowNotifier(),
    private readonly idGen: IdGen = defaultIdGen,
    private readonly hooks: WonWorkflowHooks = {}
  ) {}

  private async dispatch(notifications: WonWorkflowNotification[]): Promise<void> {
    for (const n of notifications) {
      let status: 'SENT' | 'SKIPPED' | 'FAILED' = 'SKIPPED';
      try {
        if (this.notifier.enabled) status = (await this.notifier.notify(n)).delivered ? 'SENT' : 'FAILED';
      } catch {
        status = 'FAILED';
      }
      try {
        await this.store.recordNotification(n, status);
      } catch {
        // aviso nunca derruba a operação
      }
    }
  }

  private async persist(prev: WonWorkflow, change: WonWorkflowChange, tasksChanged: boolean): Promise<WonWorkflow> {
    if (change.workflow !== prev) {
      const ok = await this.store.update(change.workflow, prev.version);
      if (!ok) throw new WonWorkflowError('VERSION_CONFLICT', 'O fluxo foi alterado por outra pessoa. Recarregue e tente de novo.', 409);
    }
    if (tasksChanged) await this.store.replaceTasks(prev.id, change.tasks);
    if (change.events.length) await this.store.addEvents(change.events);
    await this.dispatch(change.notifications);
    return { ...change.workflow, version: change.workflow !== prev ? prev.version + 1 : prev.version };
  }

  private async load(dealId: string): Promise<{ workflow: WonWorkflow; tasks: WonWorkflowTask[] }> {
    const workflow = await this.store.getByDeal(dealId);
    if (!workflow) throw new WonWorkflowError('WORKFLOW_NOT_FOUND', 'Este negócio ainda não tem fluxo de negócio ganho.', 404);
    return { workflow, tasks: await this.store.listTasks(workflow.id) };
  }

  /** Abre o fluxo (idempotente: um por negócio). */
  async startForProposal(input: {
    dealId: string;
    proposal: WonWorkflowProposalInput;
    owner: { id: string | null; name: string };
    proposalLink: string;
    publicProposalLink?: string | null;
    client?: { email?: string | null; phone?: string | null } | null;
    actor: string;
    channel?: WonWorkflowSaleChannel;
    needsPurchase?: boolean;
  }): Promise<{ workflow: WonWorkflow; created: boolean }> {
    const existing = await this.store.getByDeal(input.dealId);
    if (existing) return { workflow: existing, created: false };
    const change = buildWonWorkflowFromProposal({ ...input, idGen: this.idGen });
    const res = await this.store.insertIfAbsent(change.workflow, change.tasks);
    if (!res.created) return res;
    await this.store.addEvents(change.events);
    await this.dispatch(change.notifications);
    return res;
  }

  async view(dealId: string, now: string = new Date().toISOString()): Promise<WonWorkflowView | null> {
    const workflow = await this.store.getByDeal(dealId);
    if (!workflow) return null;
    let names: Partial<Record<WonWorkflowAssigneeRole, string | null>> = {};
    try {
      names = this.hooks.responsaveis?.(workflow) || {};
    } catch {
      names = {};
    }
    return {
      workflow,
      tasks: await this.store.listTasks(workflow.id),
      delay: wonWorkflowDelay(workflow, now),
      stages: WON_WORKFLOW_STAGES.map((id) => ({ id, label: WON_WORKFLOW_STAGE_LABELS[id] })),
      flowStages: wonWorkflowFlowStagesFor(workflow),
      responsaveis: {
        VENDEDOR: names.VENDEDOR ?? workflow.ownerName ?? null,
        OPERACAO: names.OPERACAO ?? null,
        FINANCEIRO: names.FINANCEIRO ?? null,
        GESTAO: names.GESTAO ?? null,
      },
    };
  }

  async moveStage(dealId: string, to: unknown, reason: unknown, actor: string): Promise<WonWorkflowView> {
    const { workflow, tasks } = await this.load(dealId);
    const change = moveWonWorkflowStage(workflow, tasks, { to, reason, actor, idGen: this.idGen });
    await this.persist(workflow, change, change.tasks !== tasks);
    try {
      await this.hooks.onStageChanged?.(change.workflow);
    } catch {
      // o card do funil é espelho; a etapa do fluxo já foi gravada
    }
    return (await this.view(dealId))!;
  }

  async addAttachment(
    dealId: string,
    attachment: { id: string; kind: WonWorkflowAttachmentKind; filename: string; sizeBytes: number },
    actor: string
  ): Promise<WonWorkflowView> {
    const { workflow, tasks } = await this.load(dealId);
    await this.persist(workflow, addWonWorkflowAttachment(workflow, tasks, { attachment, actor, idGen: this.idGen }), false);
    return (await this.view(dealId))!;
  }

  async removeAttachment(dealId: string, attachmentId: string, actor: string): Promise<WonWorkflowView> {
    const { workflow, tasks } = await this.load(dealId);
    await this.persist(workflow, removeWonWorkflowAttachment(workflow, tasks, { attachmentId, actor, idGen: this.idGen }), false);
    return (await this.view(dealId))!;
  }

  /** Só para conferir se o fluxo existe e está aberto antes de guardar um arquivo. */
  async getWorkflow(dealId: string): Promise<WonWorkflow | null> {
    return this.store.getByDeal(dealId);
  }

  async setTaskDone(dealId: string, taskId: string, done: unknown, actor: string): Promise<WonWorkflowView> {
    const { workflow, tasks } = await this.load(dealId);
    const change = setWonWorkflowTaskDone(workflow, tasks, { taskId, done, actor, idGen: this.idGen });
    await this.persist(workflow, change, change.tasks !== tasks);
    return (await this.view(dealId))!;
  }

  async updateFields(dealId: string, patch: unknown, actor: string): Promise<WonWorkflowView> {
    const { workflow, tasks } = await this.load(dealId);
    const change = updateWonWorkflowFields(workflow, tasks, { patch, actor, idGen: this.idGen });
    await this.persist(workflow, change, change.tasks !== tasks);
    return (await this.view(dealId))!;
  }

  async postMessage(dealId: string, author: { id: string | null; name: string }, body: unknown): Promise<DealMessage> {
    const wf = await this.store.getByDeal(dealId);
    const msg = buildDealMessage({ dealId, workflowId: wf?.id || null, author, body, idGen: this.idGen });
    await this.store.addMessage(msg);
    return msg;
  }

  async timeline(dealId: string, crmEvents: CrmTimelineEventLike[] = [], limit = 500): Promise<{ items: DealTimelineItem[]; messages: DealMessage[] }> {
    const [messages, events] = await Promise.all([this.store.listMessages(dealId, limit), this.store.listEvents(dealId, limit)]);
    return { items: buildDealTimeline({ messages, events, crmEvents, limit }), messages };
  }

  async notifyRejection(input: {
    dealId: string;
    proposalCode: string;
    company?: string | null;
    reason?: string | null;
    owner?: { id: string | null; name: string } | null;
  }): Promise<void> {
    await this.dispatch([rejectionNotification({ ...input, idGen: this.idGen })]);
  }

  /** Varre fluxos ativos e avisa atraso uma vez por etapa. */
  async scanDelays(now: string = new Date().toISOString()): Promise<{ checked: number; notified: number }> {
    const active = await this.store.listActive();
    let notified = 0;
    for (const wf of active) {
      const r = wonWorkflowDelayCheck(wf, { now, idGen: this.idGen });
      if (!r) continue;
      if (!(await this.store.update(r.workflow, wf.version))) continue;
      await this.dispatch([r.notification]);
      notified += 1;
    }
    return { checked: active.length, notified };
  }
}

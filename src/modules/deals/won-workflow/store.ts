// Persistência do workflow de negócio ganho e do chat do negócio.
// Memória (testes/dev) e Postgres. O Postgres NÃO cria tabelas: depende da migração 0008
// aplicada manualmente. Sem ela, as chamadas lançam WonWorkflowStoreUnavailableError (503).
import { getPostgresPool, isPostgresEnabled, type PgQueryable } from '../../../db/postgres';
import type { DealEvent, DealMessage, WonWorkflow, WonWorkflowNotification, WonWorkflowTask } from './types';

export type NotificationStatus = 'SENT' | 'SKIPPED' | 'FAILED';

export interface WonWorkflowStore {
  getByDeal(dealId: string): Promise<WonWorkflow | null>;
  listActive(limit?: number): Promise<WonWorkflow[]>;
  /** Cria se ainda não houver fluxo para o negócio; devolve o existente caso contrário. */
  insertIfAbsent(wf: WonWorkflow, tasks: WonWorkflowTask[]): Promise<{ workflow: WonWorkflow; created: boolean }>;
  /** Grava com versão esperada; false = alguém alterou antes (409). */
  update(wf: WonWorkflow, expectedVersion: number): Promise<boolean>;
  listTasks(workflowId: string): Promise<WonWorkflowTask[]>;
  replaceTasks(workflowId: string, tasks: WonWorkflowTask[]): Promise<void>;
  addEvents(events: DealEvent[]): Promise<void>;
  listEvents(dealId: string, limit?: number): Promise<DealEvent[]>;
  addMessage(m: DealMessage): Promise<void>;
  listMessages(dealId: string, limit?: number): Promise<DealMessage[]>;
  recordNotification(n: WonWorkflowNotification, status: NotificationStatus): Promise<void>;
}

export class WonWorkflowStoreUnavailableError extends Error {
  constructor() {
    super('Migração 0008 pendente: tabelas do workflow de negócio ganho ainda não existem.');
  }
}

const byCreatedDesc = <T extends { createdAt: string }>(a: T, b: T) => (a.createdAt < b.createdAt ? 1 : -1);

export class MemoryWonWorkflowStore implements WonWorkflowStore {
  readonly workflows = new Map<string, WonWorkflow>();
  readonly tasks = new Map<string, WonWorkflowTask[]>();
  readonly events: DealEvent[] = [];
  readonly messages: DealMessage[] = [];
  readonly notifications: Array<{ notification: WonWorkflowNotification; status: NotificationStatus }> = [];
  async getByDeal(dealId: string) {
    const wf = this.workflows.get(dealId);
    return wf ? { ...wf, fields: { ...wf.fields } } : null;
  }
  async listActive(limit = 500) {
    return [...this.workflows.values()].filter((w) => w.stage !== 'CONCLUIDO' && w.stage !== 'CANCELADO').slice(0, limit);
  }
  async insertIfAbsent(wf: WonWorkflow, tasks: WonWorkflowTask[]) {
    const existing = this.workflows.get(wf.dealId);
    if (existing) return { workflow: existing, created: false };
    this.workflows.set(wf.dealId, wf);
    this.tasks.set(wf.id, tasks.map((t) => ({ ...t })));
    return { workflow: wf, created: true };
  }
  async update(wf: WonWorkflow, expectedVersion: number) {
    const cur = this.workflows.get(wf.dealId);
    if (!cur || cur.id !== wf.id || cur.version !== expectedVersion) return false;
    this.workflows.set(wf.dealId, { ...wf, version: expectedVersion + 1 });
    return true;
  }
  async listTasks(workflowId: string) {
    return (this.tasks.get(workflowId) || []).map((t) => ({ ...t })).sort((a, b) => a.order - b.order);
  }
  async replaceTasks(workflowId: string, tasks: WonWorkflowTask[]) {
    this.tasks.set(workflowId, tasks.map((t) => ({ ...t })));
  }
  async addEvents(events: DealEvent[]) {
    this.events.push(...events);
  }
  async listEvents(dealId: string, limit = 500) {
    return this.events.filter((e) => e.dealId === dealId).sort(byCreatedDesc).slice(0, limit);
  }
  async addMessage(m: DealMessage) {
    this.messages.push(m);
  }
  async listMessages(dealId: string, limit = 500) {
    return this.messages.filter((m) => m.dealId === dealId).sort(byCreatedDesc).slice(0, limit);
  }
  async recordNotification(notification: WonWorkflowNotification, status: NotificationStatus) {
    this.notifications.push({ notification, status });
  }
}

function isMissingTable(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && (err as { code?: string }).code === '42P01');
}

export class PostgresWonWorkflowStore implements WonWorkflowStore {
  constructor(private readonly pool: PgQueryable) {}
  private async q(text: string, params?: unknown[]) {
    try {
      return await this.pool.query(text, params);
    } catch (err) {
      if (isMissingTable(err)) throw new WonWorkflowStoreUnavailableError();
      throw err;
    }
  }
  async getByDeal(dealId: string) {
    const r = await this.q(`SELECT data, version FROM crm_won_workflows WHERE deal_id = $1 LIMIT 1`, [dealId]);
    return r.rows[0] ? ({ ...r.rows[0].data, version: Number(r.rows[0].version) } as WonWorkflow) : null;
  }
  async listActive(limit = 500) {
    const r = await this.q(
      `SELECT data, version FROM crm_won_workflows WHERE stage NOT IN ('CONCLUIDO','CANCELADO') ORDER BY updated_at ASC LIMIT $1::int`,
      [limit]
    );
    return r.rows.map((x) => ({ ...x.data, version: Number(x.version) }) as WonWorkflow);
  }
  async insertIfAbsent(wf: WonWorkflow, tasks: WonWorkflowTask[]) {
    const r = await this.q(
      `INSERT INTO crm_won_workflows (id, deal_id, proposal_id, stage, version, data, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5::int, $6::jsonb, $7::timestamptz, $7::timestamptz)
       ON CONFLICT (deal_id) DO NOTHING RETURNING id`,
      [wf.id, wf.dealId, wf.proposalId, wf.stage, wf.version, JSON.stringify(wf), wf.createdAt]
    );
    if (!r.rows.length) {
      const existing = await this.getByDeal(wf.dealId);
      if (!existing) throw new Error('Fluxo concorrente não encontrado.');
      return { workflow: existing, created: false };
    }
    await this.replaceTasks(wf.id, tasks);
    return { workflow: wf, created: true };
  }
  async update(wf: WonWorkflow, expectedVersion: number) {
    const next = { ...wf, version: expectedVersion + 1 };
    const r = await this.q(
      `UPDATE crm_won_workflows SET stage = $3, version = $4::int + 1, data = $5::jsonb, updated_at = now()
       WHERE id = $1 AND deal_id = $2 AND version = $4::int`,
      [wf.id, wf.dealId, wf.stage, expectedVersion, JSON.stringify(next)]
    );
    return Number(r.rowCount || 0) === 1;
  }
  async listTasks(workflowId: string) {
    const r = await this.q(`SELECT data FROM crm_won_workflow_tasks WHERE workflow_id = $1`, [workflowId]);
    return r.rows.map((x) => x.data as WonWorkflowTask).sort((a, b) => a.order - b.order);
  }
  async replaceTasks(workflowId: string, tasks: WonWorkflowTask[]) {
    const ids = tasks.map((t) => t.id);
    await this.q(`DELETE FROM crm_won_workflow_tasks WHERE workflow_id = $1 AND NOT (id = ANY($2::text[]))`, [workflowId, ids]);
    for (const t of tasks) {
      await this.q(
        `INSERT INTO crm_won_workflow_tasks (id, workflow_id, deal_id, data, created_at, updated_at)
         VALUES ($1, $2, $3, $4::jsonb, $5::timestamptz, now())
         ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
        [t.id, workflowId, t.dealId, JSON.stringify(t), t.createdAt]
      );
    }
  }
  async addEvents(events: DealEvent[]) {
    for (const e of events) {
      await this.q(
        `INSERT INTO crm_deal_events (id, deal_id, workflow_id, type, data, created_at) VALUES ($1, $2, $3, $4, $5::jsonb, $6::timestamptz) ON CONFLICT (id) DO NOTHING`,
        [e.id, e.dealId, e.workflowId, e.type, JSON.stringify(e), e.createdAt]
      );
    }
  }
  async listEvents(dealId: string, limit = 500) {
    const r = await this.q(`SELECT data FROM crm_deal_events WHERE deal_id = $1 ORDER BY created_at DESC LIMIT $2::int`, [dealId, limit]);
    return r.rows.map((x) => x.data as DealEvent);
  }
  async addMessage(m: DealMessage) {
    await this.q(
      `INSERT INTO crm_deal_messages (id, deal_id, workflow_id, author_id, author_name, data, created_at) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::timestamptz)`,
      [m.id, m.dealId, m.workflowId, m.authorId, m.authorName, JSON.stringify(m), m.createdAt]
    );
  }
  async listMessages(dealId: string, limit = 500) {
    const r = await this.q(`SELECT data FROM crm_deal_messages WHERE deal_id = $1 ORDER BY created_at DESC LIMIT $2::int`, [dealId, limit]);
    return r.rows.map((x) => x.data as DealMessage);
  }
  async recordNotification(n: WonWorkflowNotification, status: NotificationStatus) {
    await this.q(
      `INSERT INTO crm_won_workflow_notifications (id, deal_id, workflow_id, kind, status, data, created_at, sent_at)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::timestamptz, CASE WHEN $5 = 'SENT' THEN now() ELSE NULL END) ON CONFLICT (id) DO NOTHING`,
      [n.id, n.dealId, n.workflowId, n.kind, status, JSON.stringify(n), n.createdAt]
    );
  }
}

let defaultStore: WonWorkflowStore | null = null;
export function getDefaultWonWorkflowStore(): WonWorkflowStore {
  if (!defaultStore) {
    const pool = isPostgresEnabled() ? getPostgresPool() : null;
    defaultStore = pool ? new PostgresWonWorkflowStore(pool as unknown as PgQueryable) : new MemoryWonWorkflowStore();
  }
  return defaultStore;
}

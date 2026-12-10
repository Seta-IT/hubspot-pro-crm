// Persistência do módulo Estoque (fichas inv_*, pedidos de compra, LIs). Memória (testes/dev) e
// Postgres. O Postgres NÃO cria tabelas: depende da migração 0010 aplicada manualmente. Sem ela, as
// chamadas lançam EstoqueStoreUnavailableError (503).
import { getPostgresPool, isPostgresEnabled, type PgQueryable } from '../../db/postgres';
import type { ParsedFact } from './cisco-parser';
import type { ImportLicense } from './purchase-workflow/import-license';
import type { PurchaseEvent, PurchaseTask, PurchaseWorkflow } from './purchase-workflow/types';
import type { InvStatusLogEntry, InvUnit } from './unit/definition';

export interface InvAttachmentRecord {
  id: string;
  unitId: string | null;
  inspectionId: string | null;
  purchaseWorkflowId: string | null;
  kind: string;
  storageKey: string | null;
  mime: string | null;
  sizeBytes: number | null;
  sha256: string;
  contentText: string | null;
  uploadedBy: string;
  uploadedAt: string;
  parsedAt: string | null;
  parserVersion: string | null;
  parseStatus: string | null;
}

export interface InvParsedFactRecord extends ParsedFact {
  id: string;
  attachmentId: string;
  unitId: string | null;
  createdAt: string;
}

export interface InvInspectionRecord {
  id: string;
  unitId: string;
  inspectedBy: string;
  inspectedAt: string;
  paintOk: boolean | null;
  damageLevel: 'NENHUM' | 'LEVE' | 'GRAVE' | null;
  damageNotes: string | null;
  rackMountIncluded: boolean | null;
  rackMountModel: string | null;
  powerCordsQty: number | null;
  consoleCableIncluded: boolean | null;
  verdict: 'APROVADO' | 'REPROVADO' | 'REPARO' | null;
  notes: string | null;
}

export interface EstoqueStore {
  listUnits(opts?: { status?: string; limit?: number }): Promise<InvUnit[]>;
  getUnit(id: string): Promise<InvUnit | null>;
  insertUnit(unit: InvUnit, log: InvStatusLogEntry): Promise<void>;
  /** Grava com versão esperada; false = alguém alterou antes (409). */
  updateUnit(unit: InvUnit, expectedVersion: number, log?: InvStatusLogEntry): Promise<boolean>;
  listStatusLog(unitId: string): Promise<InvStatusLogEntry[]>;
  addAttachment(a: InvAttachmentRecord, facts: InvParsedFactRecord[]): Promise<void>;
  listAttachments(unitId: string): Promise<InvAttachmentRecord[]>;
  listFacts(unitId: string): Promise<InvParsedFactRecord[]>;
  addInspection(i: InvInspectionRecord): Promise<void>;
  listInspections(unitId: string): Promise<InvInspectionRecord[]>;

  listPurchases(limit?: number): Promise<PurchaseWorkflow[]>;
  getPurchase(id: string): Promise<PurchaseWorkflow | null>;
  insertPurchase(wf: PurchaseWorkflow, tasks: PurchaseTask[]): Promise<void>;
  updatePurchase(wf: PurchaseWorkflow, expectedVersion: number): Promise<boolean>;
  listTasks(workflowId: string): Promise<PurchaseTask[]>;
  replaceTasks(workflowId: string, tasks: PurchaseTask[]): Promise<void>;
  addEvents(events: PurchaseEvent[]): Promise<void>;
  listEvents(workflowId: string, limit?: number): Promise<PurchaseEvent[]>;

  listLicenses(opts?: { workflowId?: string }): Promise<ImportLicense[]>;
  getLicense(id: string): Promise<ImportLicense | null>;
  insertLicense(li: ImportLicense): Promise<void>;
  updateLicense(li: ImportLicense, expectedVersion: number): Promise<boolean>;
}

export class EstoqueStoreUnavailableError extends Error {
  constructor() {
    super('Migração 0010 pendente: tabelas do módulo Estoque ainda não existem.');
  }
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const desc = <T>(key: keyof T) => (a: T, b: T) => (String(a[key]) < String(b[key]) ? 1 : -1);

export class MemoryEstoqueStore implements EstoqueStore {
  readonly units = new Map<string, InvUnit>();
  readonly statusLog: InvStatusLogEntry[] = [];
  readonly attachments: InvAttachmentRecord[] = [];
  readonly facts: InvParsedFactRecord[] = [];
  readonly inspections: InvInspectionRecord[] = [];
  readonly purchases = new Map<string, PurchaseWorkflow>();
  readonly tasks = new Map<string, PurchaseTask[]>();
  readonly events: PurchaseEvent[] = [];
  readonly licenses = new Map<string, ImportLicense>();

  async listUnits(opts: { status?: string; limit?: number } = {}) {
    return [...this.units.values()].filter((u) => !opts.status || u.status === opts.status).sort(desc<InvUnit>('updatedAt')).slice(0, opts.limit ?? 500).map(clone);
  }
  async getUnit(id: string) {
    const u = this.units.get(id);
    return u ? clone(u) : null;
  }
  async insertUnit(unit: InvUnit, log: InvStatusLogEntry) {
    this.units.set(unit.id, clone(unit));
    this.statusLog.push(clone(log));
  }
  async updateUnit(unit: InvUnit, expectedVersion: number, log?: InvStatusLogEntry) {
    const cur = this.units.get(unit.id);
    if (!cur || cur.version !== expectedVersion) return false;
    this.units.set(unit.id, { ...clone(unit), version: expectedVersion + 1 });
    if (log) this.statusLog.push(clone(log));
    return true;
  }
  async listStatusLog(unitId: string) {
    return this.statusLog.filter((l) => l.unitId === unitId).sort(desc<InvStatusLogEntry>('at')).map(clone);
  }
  async addAttachment(a: InvAttachmentRecord, facts: InvParsedFactRecord[]) {
    this.attachments.push(clone(a));
    this.facts.push(...facts.map(clone));
  }
  async listAttachments(unitId: string) {
    return this.attachments.filter((a) => a.unitId === unitId).sort(desc<InvAttachmentRecord>('uploadedAt')).map(clone);
  }
  async listFacts(unitId: string) {
    return this.facts.filter((f) => f.unitId === unitId).map(clone);
  }
  async addInspection(i: InvInspectionRecord) {
    this.inspections.push(clone(i));
  }
  async listInspections(unitId: string) {
    return this.inspections.filter((i) => i.unitId === unitId).sort(desc<InvInspectionRecord>('inspectedAt')).map(clone);
  }
  async listPurchases(limit = 500) {
    return [...this.purchases.values()].sort(desc<PurchaseWorkflow>('updatedAt')).slice(0, limit).map(clone);
  }
  async getPurchase(id: string) {
    const w = this.purchases.get(id);
    return w ? clone(w) : null;
  }
  async insertPurchase(wf: PurchaseWorkflow, tasks: PurchaseTask[]) {
    this.purchases.set(wf.id, clone(wf));
    this.tasks.set(wf.id, tasks.map(clone));
  }
  async updatePurchase(wf: PurchaseWorkflow, expectedVersion: number) {
    const cur = this.purchases.get(wf.id);
    if (!cur || cur.version !== expectedVersion) return false;
    this.purchases.set(wf.id, { ...clone(wf), version: expectedVersion + 1 });
    return true;
  }
  async listTasks(workflowId: string) {
    return (this.tasks.get(workflowId) || []).map(clone).sort((a, b) => a.order - b.order);
  }
  async replaceTasks(workflowId: string, tasks: PurchaseTask[]) {
    this.tasks.set(workflowId, tasks.map(clone));
  }
  async addEvents(events: PurchaseEvent[]) {
    this.events.push(...events.map(clone));
  }
  async listEvents(workflowId: string, limit = 500) {
    return this.events.filter((e) => e.workflowId === workflowId).sort(desc<PurchaseEvent>('createdAt')).slice(0, limit).map(clone);
  }
  async listLicenses(opts: { workflowId?: string } = {}) {
    return [...this.licenses.values()].filter((l) => !opts.workflowId || l.workflowId === opts.workflowId).sort(desc<ImportLicense>('updatedAt')).map(clone);
  }
  async getLicense(id: string) {
    const l = this.licenses.get(id);
    return l ? clone(l) : null;
  }
  async insertLicense(li: ImportLicense) {
    this.licenses.set(li.id, clone(li));
  }
  async updateLicense(li: ImportLicense, expectedVersion: number) {
    const cur = this.licenses.get(li.id);
    if (!cur || cur.version !== expectedVersion) return false;
    this.licenses.set(li.id, { ...clone(li), version: expectedVersion + 1 });
    return true;
  }
}

function isMissingTable(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && (err as { code?: string }).code === '42P01');
}

/** Postgres (Neon SP). Só SQL parametrizado; sem DDL. */
export class PostgresEstoqueStore implements EstoqueStore {
  constructor(private readonly pool: PgQueryable) {}
  private async q(text: string, params?: unknown[]) {
    try {
      return await this.pool.query(text, params);
    } catch (err) {
      if (isMissingTable(err)) throw new EstoqueStoreUnavailableError();
      throw err;
    }
  }
  private withVersion<T>(row: { data: T; version: number | string }): T {
    return { ...(row.data as object), version: Number(row.version) } as T;
  }

  async listUnits(opts: { status?: string; limit?: number } = {}) {
    const limit = Math.min(Math.max(1, opts.limit ?? 500), 2000);
    const r = opts.status
      ? await this.q(`SELECT data, version FROM inv_units WHERE status = $1 ORDER BY updated_at DESC LIMIT $2::int`, [opts.status, limit])
      : await this.q(`SELECT data, version FROM inv_units ORDER BY updated_at DESC LIMIT $1::int`, [limit]);
    return r.rows.map((x) => this.withVersion<InvUnit>(x));
  }
  async getUnit(id: string) {
    const r = await this.q(`SELECT data, version FROM inv_units WHERE id = $1`, [id]);
    return r.rows[0] ? this.withVersion<InvUnit>(r.rows[0]) : null;
  }
  private unitParams(u: InvUnit) {
    return [
      u.id, u.sku, u.family, u.status, u.statusSince, u.originType,
      u.technical.serialNumber, u.technical.pid, u.technical.vid, u.technical.osVersion, u.technical.licenseLevel,
      u.purchaseWorkflowId, u.nfeKey, u.diNumber, u.contractId, u.serviceOrderId, JSON.stringify(u),
    ];
  }
  async insertUnit(unit: InvUnit, log: InvStatusLogEntry) {
    await this.q(
      `INSERT INTO inv_units (id, sku, family, status, status_since, origin_type, serial_number, pid, vid, os_version, license_level,
         purchase_workflow_id, nfe_key, di_number, contract_id, service_order_id, data, version, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5::timestamptz,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::jsonb,1,$5::timestamptz,$5::timestamptz)`,
      this.unitParams(unit)
    );
    await this.insertLog(log);
  }
  private async insertLog(log: InvStatusLogEntry) {
    await this.q(`INSERT INTO inv_status_log (id, unit_id, from_status, to_status, actor, reason, at) VALUES ($1,$2,$3,$4,$5,$6,$7::timestamptz)`, [
      log.id, log.unitId, log.from, log.to, log.actor, log.reason, log.at,
    ]);
  }
  async updateUnit(unit: InvUnit, expectedVersion: number, log?: InvStatusLogEntry) {
    const p = this.unitParams(unit);
    const r = await this.q(
      `UPDATE inv_units SET sku=$2, family=$3, status=$4, status_since=$5::timestamptz, origin_type=$6, serial_number=$7, pid=$8, vid=$9,
         os_version=$10, license_level=$11, purchase_workflow_id=$12, nfe_key=$13, di_number=$14, contract_id=$15, service_order_id=$16,
         data=$17::jsonb, version = version + 1, updated_at = now()
       WHERE id=$1 AND version=$18::int RETURNING id`,
      [...p, expectedVersion]
    );
    if (!r.rows.length) return false;
    if (log) await this.insertLog(log);
    return true;
  }
  async listStatusLog(unitId: string) {
    const r = await this.q(`SELECT id, unit_id, from_status, to_status, actor, reason, at FROM inv_status_log WHERE unit_id=$1 ORDER BY at DESC LIMIT 500`, [unitId]);
    return r.rows.map((x) => ({ id: x.id, unitId: x.unit_id, from: x.from_status, to: x.to_status, actor: x.actor, reason: x.reason, at: new Date(x.at).toISOString() }));
  }
  async addAttachment(a: InvAttachmentRecord, facts: InvParsedFactRecord[]) {
    await this.q(
      `INSERT INTO inv_attachments (id, unit_id, inspection_id, purchase_workflow_id, kind, storage_key, mime, size_bytes, sha256, content_text,
         uploaded_by, uploaded_at, parsed_at, parser_version, parse_status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::timestamptz,$13::timestamptz,$14,$15)`,
      [a.id, a.unitId, a.inspectionId, a.purchaseWorkflowId, a.kind, a.storageKey, a.mime, a.sizeBytes, a.sha256, a.contentText, a.uploadedBy, a.uploadedAt, a.parsedAt, a.parserVersion, a.parseStatus]
    );
    for (const f of facts) {
      await this.q(
        `INSERT INTO inv_parsed_facts (id, attachment_id, unit_id, fact_type, value, raw_line, confidence, data, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::timestamptz)`,
        [f.id, f.attachmentId, f.unitId, f.factType, f.value, f.rawLine, f.confidence, JSON.stringify({ meta: f.meta || {} }), f.createdAt]
      );
    }
  }
  async listAttachments(unitId: string) {
    const r = await this.q(
      `SELECT id, unit_id, inspection_id, purchase_workflow_id, kind, storage_key, mime, size_bytes, sha256, content_text, uploaded_by, uploaded_at,
         parsed_at, parser_version, parse_status FROM inv_attachments WHERE unit_id=$1 ORDER BY uploaded_at DESC LIMIT 200`,
      [unitId]
    );
    return r.rows.map((x) => ({
      id: x.id, unitId: x.unit_id, inspectionId: x.inspection_id, purchaseWorkflowId: x.purchase_workflow_id, kind: x.kind, storageKey: x.storage_key,
      mime: x.mime, sizeBytes: x.size_bytes, sha256: x.sha256, contentText: x.content_text, uploadedBy: x.uploaded_by,
      uploadedAt: new Date(x.uploaded_at).toISOString(), parsedAt: x.parsed_at ? new Date(x.parsed_at).toISOString() : null,
      parserVersion: x.parser_version, parseStatus: x.parse_status,
    }));
  }
  async listFacts(unitId: string) {
    const r = await this.q(`SELECT id, attachment_id, unit_id, fact_type, value, raw_line, confidence, data, created_at FROM inv_parsed_facts WHERE unit_id=$1 ORDER BY created_at DESC LIMIT 2000`, [unitId]);
    return r.rows.map((x) => ({
      id: x.id, attachmentId: x.attachment_id, unitId: x.unit_id, factType: x.fact_type, value: x.value, rawLine: x.raw_line, confidence: x.confidence,
      meta: (x.data && x.data.meta) || {}, createdAt: new Date(x.created_at).toISOString(),
    }));
  }
  async addInspection(i: InvInspectionRecord) {
    await this.q(
      `INSERT INTO inv_inspections (id, unit_id, inspected_by, inspected_at, paint_ok, damage_level, damage_notes, rack_mount_included, rack_mount_model,
         power_cords_qty, console_cable_included, verdict, data)
       VALUES ($1,$2,$3,$4::timestamptz,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb)`,
      [i.id, i.unitId, i.inspectedBy, i.inspectedAt, i.paintOk, i.damageLevel, i.damageNotes, i.rackMountIncluded, i.rackMountModel, i.powerCordsQty, i.consoleCableIncluded, i.verdict, JSON.stringify({ notes: i.notes })]
    );
  }
  async listInspections(unitId: string) {
    const r = await this.q(
      `SELECT id, unit_id, inspected_by, inspected_at, paint_ok, damage_level, damage_notes, rack_mount_included, rack_mount_model, power_cords_qty,
         console_cable_included, verdict, data FROM inv_inspections WHERE unit_id=$1 ORDER BY inspected_at DESC LIMIT 100`,
      [unitId]
    );
    return r.rows.map((x) => ({
      id: x.id, unitId: x.unit_id, inspectedBy: x.inspected_by, inspectedAt: new Date(x.inspected_at).toISOString(), paintOk: x.paint_ok,
      damageLevel: x.damage_level, damageNotes: x.damage_notes, rackMountIncluded: x.rack_mount_included, rackMountModel: x.rack_mount_model,
      powerCordsQty: x.power_cords_qty, consoleCableIncluded: x.console_cable_included, verdict: x.verdict, notes: (x.data && x.data.notes) || null,
    }));
  }

  async listPurchases(limit = 500) {
    const r = await this.q(`SELECT data, version FROM inv_purchase_workflows ORDER BY updated_at DESC LIMIT $1::int`, [Math.min(Math.max(1, limit), 2000)]);
    return r.rows.map((x) => this.withVersion<PurchaseWorkflow>(x));
  }
  async getPurchase(id: string) {
    const r = await this.q(`SELECT data, version FROM inv_purchase_workflows WHERE id=$1`, [id]);
    return r.rows[0] ? this.withVersion<PurchaseWorkflow>(r.rows[0]) : null;
  }
  /** Espelha itens e cotações nas tabelas próprias (relatórios); o objeto completo fica em data. */
  private async syncItemsAndQuotes(wf: PurchaseWorkflow) {
    await this.q(`DELETE FROM inv_purchase_items WHERE workflow_id=$1`, [wf.id]);
    await this.q(`DELETE FROM inv_quotes WHERE workflow_id=$1`, [wf.id]);
    for (const [i, it] of wf.fields.items.entries()) {
      await this.q(`INSERT INTO inv_purchase_items (id, workflow_id, sku, qty, data) VALUES ($1,$2,$3,$4::int,$5::jsonb)`, [`${wf.id}-it${i + 1}`, wf.id, it.sku, it.qty, JSON.stringify(it)]);
    }
    for (const qt of wf.fields.quotes) {
      await this.q(`INSERT INTO inv_quotes (id, workflow_id, supplier, selected, data) VALUES ($1,$2,$3,$4,$5::jsonb)`, [`${wf.id}-${qt.id}`, wf.id, qt.supplier, qt.selected, JSON.stringify(qt)]);
    }
  }
  async insertPurchase(wf: PurchaseWorkflow, tasks: PurchaseTask[]) {
    await this.q(
      `INSERT INTO inv_purchase_workflows (id, code, stage, is_import, needs_li, deal_id, version, data, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,1,$7::jsonb,$8::timestamptz,$8::timestamptz)`,
      [wf.id, wf.code, wf.stage, wf.isImport, wf.needsLI, wf.fields.dealId, JSON.stringify(wf), wf.createdAt]
    );
    await this.replaceTasks(wf.id, tasks);
    await this.syncItemsAndQuotes(wf);
  }
  async updatePurchase(wf: PurchaseWorkflow, expectedVersion: number) {
    const r = await this.q(
      `UPDATE inv_purchase_workflows SET stage=$2, is_import=$3, needs_li=$4, deal_id=$5, data=$6::jsonb, version = version + 1, updated_at = now()
       WHERE id=$1 AND version=$7::int RETURNING id`,
      [wf.id, wf.stage, wf.isImport, wf.needsLI, wf.fields.dealId, JSON.stringify(wf), expectedVersion]
    );
    if (!r.rows.length) return false;
    await this.syncItemsAndQuotes(wf);
    return true;
  }
  async listTasks(workflowId: string) {
    const r = await this.q(`SELECT data FROM inv_purchase_workflow_tasks WHERE workflow_id=$1`, [workflowId]);
    return r.rows.map((x) => x.data as PurchaseTask).sort((a, b) => a.order - b.order);
  }
  async replaceTasks(workflowId: string, tasks: PurchaseTask[]) {
    // Upsert (sem DELETE): nunca há janela com a lista de tarefas vazia, que deixaria o portão
    // "todas as tarefas feitas" passar numa leitura concorrente ou após falha no meio (CISO 10/12).
    for (const t of tasks) {
      await this.q(
        `INSERT INTO inv_purchase_workflow_tasks (id, workflow_id, data) VALUES ($1,$2,$3::jsonb)
         ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data WHERE inv_purchase_workflow_tasks.workflow_id = EXCLUDED.workflow_id`,
        [t.id, workflowId, JSON.stringify(t)]
      );
    }
  }
  async addEvents(events: PurchaseEvent[]) {
    for (const e of events) {
      await this.q(`INSERT INTO inv_purchase_events (id, workflow_id, type, data, created_at) VALUES ($1,$2,$3,$4::jsonb,$5::timestamptz)`, [e.id, e.workflowId, e.type, JSON.stringify(e), e.createdAt]);
    }
  }
  async listEvents(workflowId: string, limit = 500) {
    const r = await this.q(`SELECT data FROM inv_purchase_events WHERE workflow_id=$1 ORDER BY created_at DESC LIMIT $2::int`, [workflowId, Math.min(Math.max(1, limit), 2000)]);
    return r.rows.map((x) => x.data as PurchaseEvent);
  }
  async listLicenses(opts: { workflowId?: string } = {}) {
    const r = opts.workflowId
      ? await this.q(`SELECT data, version FROM inv_import_licenses WHERE workflow_id=$1 ORDER BY updated_at DESC LIMIT 500`, [opts.workflowId])
      : await this.q(`SELECT data, version FROM inv_import_licenses ORDER BY updated_at DESC LIMIT 500`);
    return r.rows.map((x) => this.withVersion<ImportLicense>(x));
  }
  async getLicense(id: string) {
    const r = await this.q(`SELECT data, version FROM inv_import_licenses WHERE id=$1`, [id]);
    return r.rows[0] ? this.withVersion<ImportLicense>(r.rows[0]) : null;
  }
  private liParams(li: ImportLicense) {
    return [li.id, li.workflowId, li.liNumber, li.agency, li.status, li.registeredAt, li.grantedAt, li.validUntil, JSON.stringify(li)];
  }
  async insertLicense(li: ImportLicense) {
    await this.q(
      `INSERT INTO inv_import_licenses (id, workflow_id, li_number, agency, status, registered_at, granted_at, valid_until, data, version)
       VALUES ($1,$2,$3,$4,$5,$6::date,$7::date,$8::date,$9::jsonb,1)`,
      this.liParams(li)
    );
    for (const [i, ncm] of li.ncms.entries()) {
      await this.q(`INSERT INTO inv_import_license_items (id, license_id, ncm) VALUES ($1,$2,$3)`, [`${li.id}-ncm${i + 1}`, li.id, ncm]);
    }
  }
  async updateLicense(li: ImportLicense, expectedVersion: number) {
    const r = await this.q(
      `UPDATE inv_import_licenses SET workflow_id=$2, li_number=$3, agency=$4, status=$5, registered_at=$6::date, granted_at=$7::date, valid_until=$8::date,
         data=$9::jsonb, version = version + 1, updated_at = now() WHERE id=$1 AND version=$10::int RETURNING id`,
      [...this.liParams(li), expectedVersion]
    );
    return r.rows.length > 0;
  }
}

let defaultStore: EstoqueStore | null = null;
export function getDefaultEstoqueStore(): EstoqueStore {
  if (!defaultStore) {
    const pool = isPostgresEnabled() ? getPostgresPool() : null;
    defaultStore = pool ? new PostgresEstoqueStore(pool as unknown as PgQueryable) : new MemoryEstoqueStore();
  }
  return defaultStore;
}

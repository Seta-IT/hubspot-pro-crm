// Orquestra regras puras + persistência do módulo Estoque. Sem rede além do Postgres do store.
import { CiscoParserInputError, isCiscoCommandKind, sanitizeAndParseCiscoOutput } from './cisco-parser';
import { EstoqueError, cleanText, defaultIdGen, type IdGen } from './common';
import {
  PURCHASE_FLOW_STAGES,
  PURCHASE_SIDE_STAGES,
  PURCHASE_STAGE_SLA_DAYS,
  isPurchaseFlowStage,
  nextPurchaseStage,
  purchaseFlowFor,
  type PurchaseStage,
} from './purchase-workflow/definition';
import { buildImportLicense, importLicenseAlert, updateImportLicense, type ImportLicense } from './purchase-workflow/import-license';
import {
  buildPurchaseDraft,
  isPurchaseClosed,
  movePurchaseStage,
  purchaseDelay,
  recordPurchaseApproval,
  setPurchaseTaskDone,
  stageExitBlockers,
  updatePurchaseFields,
  type PurchaseChange,
} from './purchase-workflow/service';
import type { PurchaseActor, PurchaseWorkflow } from './purchase-workflow/types';
import { resolveEstoqueR2Config } from './attachments/storage';
import type { EstoqueStore, InvAttachmentRecord, InvInspectionRecord, InvParsedFactRecord } from './store';
import { INV_UNIT_STATUSES, type InvUnit, type InvUnitStatus } from './unit/definition';
import { applyParsedFactsToUnit, buildNewUnit, moveUnitStatus, unitReadiness, updateUnitFields } from './unit/service';

export const ESTOQUE_APPROVER_ENV = 'ESTOQUE_PURCHASE_APPROVER_USER_IDS';

/** IDs de usuário (cadastro do STI-hub) autorizados a aprovar compra. Sem env = ninguém aprova. */
export function resolveApproverUserIds(env: Record<string, string | undefined> = process.env): string[] {
  return String(env[ESTOQUE_APPROVER_ENV] || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^[A-Za-z0-9_.@-]{1,120}$/.test(s));
}

function isUniqueViolation(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && (err as { code?: string }).code === '23505');
}

export class EstoqueService {
  constructor(
    private readonly store: EstoqueStore,
    private readonly opts: { approverUserIds?: () => string[]; idGen?: IdGen; now?: () => string } = {}
  ) {}

  private now() {
    return this.opts.now ? this.opts.now() : new Date().toISOString();
  }
  private get idGen() {
    return this.opts.idGen || defaultIdGen;
  }
  private approvers() {
    return this.opts.approverUserIds ? this.opts.approverUserIds() : resolveApproverUserIds();
  }

  // ---------------------------------------------------------------- dashboard
  async dashboard() {
    const now = this.now();
    const today = now.slice(0, 10);
    const [units, purchases, licenses] = await Promise.all([this.store.listUnits({ limit: 2000 }), this.store.listPurchases(2000), this.store.listLicenses()]);
    const byStatus = Object.fromEntries(INV_UNIT_STATUSES.map((s) => [s, 0])) as Record<InvUnitStatus, number>;
    for (const u of units) byStatus[u.status] += 1;
    const stages = [...PURCHASE_FLOW_STAGES, ...PURCHASE_SIDE_STAGES] as PurchaseStage[];
    const byStage = Object.fromEntries(stages.map((s) => [s, 0])) as Record<PurchaseStage, number>;
    for (const p of purchases) byStage[p.stage] += 1;
    const open = purchases
      .filter((p) => !isPurchaseClosed(p))
      .map((p) => {
        const sla = isPurchaseFlowStage(p.stage) ? PURCHASE_STAGE_SLA_DAYS[p.stage] : null;
        const d = purchaseDelay(p, sla, now);
        return { id: p.id, code: p.code, title: p.fields.title, stage: p.stage, isImport: p.isImport, needsLI: p.needsLI, daysInStage: d.daysInStage, late: d.late, slaDays: d.slaDays, approved: Boolean(p.approval) };
      });
    const liRows = licenses.map((l) => ({ ...l, alert: importLicenseAlert(l, today) }));
    const alerts = [
      ...liRows.filter((l) => l.alert).map((l) => ({ kind: 'LI_VENCIMENTO', refId: l.id, text: `LI ${l.liNumber || '(sem nº)'}: ${l.alert!.daysLeft < 0 ? 'vencida' : `vence em ${l.alert!.daysLeft} dia(s)`}` })),
      ...units.filter((u) => u.alerts.length).map((u) => ({ kind: 'UNIDADE_ALERTA', refId: u.id, text: `${u.sku}: ${u.alerts[0]}` })),
      ...open.filter((p) => p.late).map((p) => ({ kind: 'COMPRA_ATRASO', refId: p.id, text: `${p.code} atrasado em ${p.stage}` })),
    ];
    return {
      generatedAt: now,
      source: 'Tabelas inv_* (migração 0010). Sem registros, tudo aparece zerado.',
      units: { total: units.length, byStatus },
      purchases: { total: purchases.length, byStage, open },
      importLicenses: liRows,
      alerts,
      storage: resolveEstoqueR2Config().view,
      approverConfigured: this.approvers().length > 0,
    };
  }

  // ---------------------------------------------------------------- unidades
  async listUnits(status?: string) {
    if (status && !(INV_UNIT_STATUSES as readonly string[]).includes(status)) throw new EstoqueError('STATUS_INVALID', 'Status inválido.', 400);
    return this.store.listUnits({ status, limit: 500 });
  }

  private async requireUnit(id: string) {
    const u = await this.store.getUnit(id);
    if (!u) throw new EstoqueError('UNIT_NOT_FOUND', 'Unidade não encontrada.', 404);
    return u;
  }

  private async readinessFor(u: InvUnit) {
    const [inspections, attachments] = await Promise.all([this.store.listInspections(u.id), this.store.listAttachments(u.id)]);
    const parsedKinds = attachments.filter((a) => a.parseStatus && a.parseStatus !== 'PARSE_FALHOU').map((a) => a.kind.replace(/^CMD_/, ''));
    return unitReadiness(u, { inspectionApproved: inspections[0]?.verdict === 'APROVADO', parsedKinds });
  }

  async unitView(id: string) {
    const unit = await this.requireUnit(id);
    const [log, attachments, facts, inspections] = await Promise.all([
      this.store.listStatusLog(id),
      this.store.listAttachments(id),
      this.store.listFacts(id),
      this.store.listInspections(id),
    ]);
    return { unit, log, attachments, facts, inspections, readiness: await this.readinessFor(unit) };
  }

  private checkVersion(cur: { version: number }, expected: unknown) {
    if (expected !== undefined && expected !== null && Number(expected) !== cur.version) {
      throw new EstoqueError('VERSION_CONFLICT', 'Registro alterado por outra pessoa. Recarregue.', 409);
    }
  }

  async createUnit(input: Record<string, unknown>, actor: PurchaseActor) {
    if (actor.kind !== 'HUMANO') throw new EstoqueError('HUMAN_REQUIRED', 'Ficha de unidade é aberta por humano (bancada).', 403);
    if (input.purchaseWorkflowId) {
      const po = await this.store.getPurchase(String(input.purchaseWorkflowId));
      if (!po) throw new EstoqueError('PURCHASE_NOT_FOUND', 'Pedido de compra não encontrado.', 404);
    }
    const { unit, log } = buildNewUnit(input, actor.name, { now: this.now(), idGen: this.idGen });
    await this.store.insertUnit(unit, log);
    return unit;
  }

  private async saveUnit(cur: InvUnit, next: InvUnit, log?: Parameters<EstoqueStore['updateUnit']>[2]) {
    try {
      const ok = await this.store.updateUnit(next, cur.version, log);
      if (!ok) throw new EstoqueError('VERSION_CONFLICT', 'Registro alterado por outra pessoa. Recarregue.', 409);
    } catch (err) {
      if (isUniqueViolation(err)) throw new EstoqueError('SERIAL_DUPLICATE', 'Já existe outra unidade com esse PID e serial.', 409);
      throw err;
    }
    return { ...next, version: cur.version + 1 };
  }

  async patchUnit(id: string, patch: Record<string, unknown>, expectedVersion: unknown, actor: PurchaseActor) {
    if (actor.kind !== 'HUMANO') throw new EstoqueError('HUMAN_REQUIRED', 'Ficha de unidade é editada por humano.', 403);
    const cur = await this.requireUnit(id);
    this.checkVersion(cur, expectedVersion);
    return this.saveUnit(cur, updateUnitFields(cur, patch, this.now()));
  }

  async moveUnit(id: string, to: unknown, reason: unknown, expectedVersion: unknown, actor: PurchaseActor) {
    if (actor.kind !== 'HUMANO') throw new EstoqueError('HUMAN_REQUIRED', 'Status da unidade muda só por humano.', 403);
    const cur = await this.requireUnit(id);
    this.checkVersion(cur, expectedVersion);
    const readiness = to === 'PRONTO' ? await this.readinessFor(cur) : undefined;
    const { unit, log } = moveUnitStatus(cur, to, reason, actor.name, { now: this.now(), idGen: this.idGen, readiness });
    return this.saveUnit(cur, unit, log);
  }

  async addInspection(id: string, input: Record<string, unknown>, actor: PurchaseActor) {
    if (actor.kind !== 'HUMANO') throw new EstoqueError('HUMAN_REQUIRED', 'Inspeção é feita por humano.', 403);
    const unit = await this.requireUnit(id);
    if (unit.status !== 'EM_INSPECAO') throw new EstoqueError('STATUS_INVALID', 'A unidade precisa estar Em inspeção.', 409);
    const bool = (v: unknown, label: string) => {
      if (v === undefined || v === null) return null;
      if (typeof v !== 'boolean') throw new EstoqueError('INSPECTION_INVALID', `${label}: use sim/não.`, 400);
      return v;
    };
    const damage = input.damageLevel ?? null;
    if (damage !== null && damage !== 'NENHUM' && damage !== 'LEVE' && damage !== 'GRAVE') throw new EstoqueError('INSPECTION_INVALID', 'Avarias: NENHUM, LEVE ou GRAVE.', 400);
    const verdict = input.verdict ?? null;
    if (verdict !== null && verdict !== 'APROVADO' && verdict !== 'REPROVADO' && verdict !== 'REPARO') throw new EstoqueError('INSPECTION_INVALID', 'Resultado: APROVADO, REPROVADO ou REPARO.', 400);
    const cords = input.powerCordsQty === undefined || input.powerCordsQty === null ? null : Number(input.powerCordsQty);
    if (cords !== null && (!Number.isInteger(cords) || cords < 0 || cords > 8)) throw new EstoqueError('INSPECTION_INVALID', 'Cabos de força: 0 a 8.', 400);
    const rec: InvInspectionRecord = {
      id: this.idGen('insp'),
      unitId: id,
      inspectedBy: actor.name,
      inspectedAt: this.now(),
      paintOk: bool(input.paintOk, 'Pintura'),
      damageLevel: damage as InvInspectionRecord['damageLevel'],
      damageNotes: cleanText(input.damageNotes, 1000) || null,
      rackMountIncluded: bool(input.rackMountIncluded, 'Rack mount'),
      rackMountModel: cleanText(input.rackMountModel, 120) || null,
      powerCordsQty: cords,
      consoleCableIncluded: bool(input.consoleCableIncluded, 'Cabo console'),
      verdict: verdict as InvInspectionRecord['verdict'],
      notes: cleanText(input.notes, 2000) || null,
    };
    if (rec.verdict === 'APROVADO' && (rec.paintOk === null || rec.damageLevel === null || rec.rackMountIncluded === null || rec.powerCordsQty === null || rec.consoleCableIncluded === null)) {
      throw new EstoqueError('INSPECTION_INCOMPLETE', 'Para aprovar, preencha todo o checklist.', 400);
    }
    await this.store.addInspection(rec);
    return rec;
  }

  /** Recebe o texto de show inventory/version/license, higieniza, parseia e atualiza a ficha. */
  async addCommandOutput(id: string, kind: unknown, text: unknown, actor: PurchaseActor) {
    if (actor.kind !== 'HUMANO') throw new EstoqueError('HUMAN_REQUIRED', 'Saídas de comando são enviadas por humano.', 403);
    if (!isCiscoCommandKind(kind)) throw new EstoqueError('KIND_INVALID', 'Envie SHOW_INVENTORY, SHOW_VERSION ou SHOW_LICENSE.', 400);
    const cur = await this.requireUnit(id);
    if (cur.status === 'BAIXADO' || cur.status === 'LOCADO') throw new EstoqueError('STATUS_INVALID', 'Unidade locada ou baixada não recebe novas saídas.', 409);
    let parsed;
    try {
      parsed = sanitizeAndParseCiscoOutput(kind, text);
    } catch (err) {
      if (err instanceof CiscoParserInputError) throw new EstoqueError(`OUTPUT_${err.code}`, err.message, err.code === 'TOO_LARGE' ? 413 : 400);
      throw err;
    }
    const now = this.now();
    const att: InvAttachmentRecord = {
      id: this.idGen('att'),
      unitId: id,
      inspectionId: null,
      purchaseWorkflowId: null,
      kind: `CMD_${kind}`,
      storageKey: null,
      mime: 'text/plain',
      sizeBytes: parsed.sanitized.sizeBytes,
      sha256: parsed.sanitized.sha256,
      contentText: parsed.sanitized.text,
      uploadedBy: actor.name,
      uploadedAt: now,
      parsedAt: now,
      parserVersion: parsed.result.parserVersion,
      parseStatus: parsed.result.status,
    };
    const facts: InvParsedFactRecord[] = parsed.result.facts.map((f) => ({ ...f, id: this.idGen('fact'), attachmentId: att.id, unitId: id, createdAt: now }));
    await this.store.addAttachment(att, facts);
    let unit = cur;
    let alerts: string[] = [];
    if (parsed.result.status !== 'PARSE_FALHOU') {
      const applied = applyParsedFactsToUnit(cur, parsed.result, att.id, now);
      alerts = applied.alerts;
      unit = await this.saveUnit(cur, applied.unit);
    }
    return { unit, attachment: { ...att, contentText: undefined }, result: parsed.result, redactedLines: parsed.sanitized.redactedLines, alerts };
  }

  // ---------------------------------------------------------------- compras
  async listPurchases() {
    return this.store.listPurchases(500);
  }

  private async requirePurchase(id: string) {
    const wf = await this.store.getPurchase(id);
    if (!wf) throw new EstoqueError('PURCHASE_NOT_FOUND', 'Pedido de compra não encontrado.', 404);
    return wf;
  }

  async purchaseView(id: string) {
    const workflow = await this.requirePurchase(id);
    const [tasks, events, licenses] = await Promise.all([this.store.listTasks(id), this.store.listEvents(id, 200), this.store.listLicenses({ workflowId: id })]);
    const today = this.now().slice(0, 10);
    return {
      workflow,
      tasks,
      events,
      licenses,
      flow: purchaseFlowFor(workflow),
      nextStage: nextPurchaseStage(workflow.stage, workflow),
      blockers: stageExitBlockers(workflow, { licenses, today }),
    };
  }

  private async persist(cur: PurchaseWorkflow, change: PurchaseChange, tasksChanged = false) {
    const ok = await this.store.updatePurchase(change.workflow, cur.version);
    if (!ok) throw new EstoqueError('VERSION_CONFLICT', 'Pedido alterado por outra pessoa. Recarregue.', 409);
    if (tasksChanged) await this.store.replaceTasks(cur.id, change.tasks);
    if (change.events.length) await this.store.addEvents(change.events);
    return this.purchaseView(cur.id);
  }

  async createPurchase(input: Record<string, unknown>, actor: PurchaseActor) {
    const change = buildPurchaseDraft(input, actor, { now: this.now(), idGen: this.idGen });
    await this.store.insertPurchase(change.workflow, change.tasks);
    await this.store.addEvents(change.events);
    return this.purchaseView(change.workflow.id);
  }

  async patchPurchase(id: string, patch: unknown, expectedVersion: unknown, actor: PurchaseActor) {
    const cur = await this.requirePurchase(id);
    this.checkVersion(cur, expectedVersion);
    return this.persist(cur, updatePurchaseFields(cur, patch, actor, { now: this.now(), idGen: this.idGen }));
  }

  async approvePurchase(id: string, text: unknown, expectedVersion: unknown, actor: PurchaseActor) {
    const cur = await this.requirePurchase(id);
    this.checkVersion(cur, expectedVersion);
    return this.persist(cur, recordPurchaseApproval(cur, { text }, actor, this.approvers(), { now: this.now(), idGen: this.idGen }));
  }

  async movePurchase(id: string, to: unknown, reason: unknown, expectedVersion: unknown, actor: PurchaseActor) {
    const cur = await this.requirePurchase(id);
    this.checkVersion(cur, expectedVersion);
    const [tasks, licenses] = await Promise.all([this.store.listTasks(id), this.store.listLicenses({ workflowId: id })]);
    return this.persist(cur, movePurchaseStage(cur, to, reason, actor, { tasks, licenses, now: this.now(), idGen: this.idGen }));
  }

  async setPurchaseTask(id: string, taskId: string, done: unknown, actor: PurchaseActor) {
    const cur = await this.requirePurchase(id);
    const tasks = await this.store.listTasks(id);
    return this.persist(cur, setPurchaseTaskDone(cur, tasks, taskId, done, actor, { now: this.now(), idGen: this.idGen }), true);
  }

  // ---------------------------------------------------------------- LI
  async listLicenses() {
    return this.store.listLicenses();
  }

  async createLicense(workflowId: string, input: Record<string, unknown>, actor: PurchaseActor) {
    if (actor.kind !== 'HUMANO') throw new EstoqueError('HUMAN_REQUIRED', 'LI é registrada por humano.', 403);
    const wf = await this.requirePurchase(workflowId);
    if (!wf.isImport || !wf.needsLI) throw new EstoqueError('LI_NOT_APPLICABLE', 'Este pedido não é importação com LI.', 409);
    if (isPurchaseClosed(wf)) throw new EstoqueError('WORKFLOW_CLOSED', 'Pedido encerrado.', 409);
    const li = buildImportLicense(input, actor.name, { workflowId, now: this.now(), idGen: this.idGen });
    try {
      await this.store.insertLicense(li);
    } catch (err) {
      if (isUniqueViolation(err)) throw new EstoqueError('LI_DUPLICATE', 'Já existe LI com esse número.', 409);
      throw err;
    }
    return li;
  }

  async patchLicense(id: string, patch: Record<string, unknown>, expectedVersion: unknown, actor: PurchaseActor): Promise<ImportLicense> {
    if (actor.kind !== 'HUMANO') throw new EstoqueError('HUMAN_REQUIRED', 'LI é atualizada por humano.', 403);
    const cur = await this.store.getLicense(id);
    if (!cur) throw new EstoqueError('LI_NOT_FOUND', 'LI não encontrada.', 404);
    this.checkVersion(cur, expectedVersion);
    const next = updateImportLicense(cur, patch, this.now());
    try {
      if (!(await this.store.updateLicense(next, cur.version))) throw new EstoqueError('VERSION_CONFLICT', 'LI alterada por outra pessoa. Recarregue.', 409);
    } catch (err) {
      if (isUniqueViolation(err)) throw new EstoqueError('LI_DUPLICATE', 'Já existe LI com esse número.', 409);
      throw err;
    }
    return { ...next, version: cur.version + 1 };
  }
}

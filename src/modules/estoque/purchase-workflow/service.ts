// Regras puras do workflow de compra: criar rascunho, editar campos, registrar aprovação do
// Marcéllo, mover etapa (com portões) e concluir tarefas. Nada aqui grava ou chama a rede.
import { EstoqueError, cleanText, defaultIdGen, type IdGen } from '../common';
import {
  PURCHASE_CLOSED_STAGES,
  PURCHASE_CURRENCIES,
  PURCHASE_EDITABLE_FIELDS,
  PURCHASE_ITEMS_EDITABLE_STAGES,
  PURCHASE_STAGE_LABELS,
  isPurchaseFlowStage,
  isPurchaseStage,
  nextPurchaseStage,
  purchaseFlowFor,
  purchaseTaskTemplatesFor,
  type PurchaseCurrency,
  type PurchaseStage,
} from './definition';
import type { ImportLicense } from './import-license';
import type {
  PurchaseActor,
  PurchaseEvent,
  PurchaseFields,
  PurchaseItem,
  PurchaseQuote,
  PurchaseShipment,
  PurchaseTask,
  PurchaseWorkflow,
} from './types';

export interface PurchaseChange {
  workflow: PurchaseWorkflow;
  tasks: PurchaseTask[];
  events: PurchaseEvent[];
}

const optText = (v: unknown, max = 200) => cleanText(v, max) || null;

function event(idGen: IdGen, wf: Pick<PurchaseWorkflow, 'id'>, type: PurchaseEvent['type'], title: string, actor: string, now: string, metadata: Record<string, unknown> = {}): PurchaseEvent {
  return { id: idGen('pev'), workflowId: wf.id, type, title, actor, metadata, createdAt: now };
}

export function isPurchaseClosed(wf: Pick<PurchaseWorkflow, 'stage'>): boolean {
  return PURCHASE_CLOSED_STAGES.includes(wf.stage);
}

// ---------------------------------------------------------------------------
// Validação de campos
// ---------------------------------------------------------------------------
export function sanitizeItems(v: unknown): PurchaseItem[] {
  if (!Array.isArray(v)) throw new EstoqueError('ITEMS_INVALID', 'Itens devem ser uma lista.', 400);
  if (v.length > 200) throw new EstoqueError('ITEMS_INVALID', 'Máximo de 200 itens por pedido.', 400);
  return v.map((raw, i) => {
    const r = (raw || {}) as Record<string, unknown>;
    const sku = cleanText(r.sku, 80);
    const qty = Number(r.qty);
    const reason = cleanText(r.reason, 300);
    const source = cleanText(r.source, 300);
    if (!sku) throw new EstoqueError('ITEMS_INVALID', `Item ${i + 1}: informe o SKU.`, 400);
    if (!Number.isInteger(qty) || qty <= 0 || qty > 100000) throw new EstoqueError('ITEMS_INVALID', `Item ${i + 1}: quantidade inteira maior que zero.`, 400);
    if (!reason) throw new EstoqueError('ITEMS_INVALID', `Item ${i + 1}: informe o motivo.`, 400);
    if (!source) throw new EstoqueError('ITEMS_INVALID', `Item ${i + 1}: informe a origem do número (regra, consulta ou proposta).`, 400);
    return { sku, qty, reason, source };
  });
}

const isIsoDate = (s: string) => /^\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?$/.test(s) && !Number.isNaN(Date.parse(s));
const optDate = (v: unknown, label: string): string | null => {
  if (v === null || v === undefined || v === '') return null;
  const s = cleanText(v, 40);
  if (!isIsoDate(s)) throw new EstoqueError('FIELDS_INVALID', `${label}: data inválida (AAAA-MM-DD).`, 400);
  return s;
};

export function sanitizeQuotes(v: unknown, idGen: IdGen): PurchaseQuote[] {
  if (!Array.isArray(v)) throw new EstoqueError('QUOTES_INVALID', 'Cotações devem ser uma lista.', 400);
  if (v.length > 20) throw new EstoqueError('QUOTES_INVALID', 'Máximo de 20 cotações.', 400);
  const quotes = v.map((raw, i) => {
    const r = (raw || {}) as Record<string, unknown>;
    const supplier = cleanText(r.supplier, 160);
    const total = Number(r.total);
    const currency = String(r.currency || 'BRL').toUpperCase() as PurchaseCurrency;
    if (!supplier) throw new EstoqueError('QUOTES_INVALID', `Cotação ${i + 1}: informe o fornecedor.`, 400);
    if (!Number.isFinite(total) || total <= 0) throw new EstoqueError('QUOTES_INVALID', `Cotação ${i + 1}: valor total maior que zero.`, 400);
    if (!(PURCHASE_CURRENCIES as readonly string[]).includes(currency)) throw new EstoqueError('QUOTES_INVALID', `Cotação ${i + 1}: moeda inválida.`, 400);
    const lead = r.leadTimeDays === null || r.leadTimeDays === undefined || r.leadTimeDays === '' ? null : Number(r.leadTimeDays);
    if (lead !== null && (!Number.isInteger(lead) || lead < 0 || lead > 730)) throw new EstoqueError('QUOTES_INVALID', `Cotação ${i + 1}: prazo em dias inválido.`, 400);
    return {
      id: cleanText(r.id, 80) || idGen('quote'),
      supplier,
      total: Math.round(total * 100) / 100,
      currency,
      leadTimeDays: lead,
      validUntil: optDate(r.validUntil, `Cotação ${i + 1} validade`),
      notes: optText(r.notes, 500),
      selected: r.selected === true,
    };
  });
  if (quotes.filter((q) => q.selected).length > 1) throw new EstoqueError('QUOTES_INVALID', 'Só uma cotação pode ser a escolhida.', 400);
  return quotes;
}

function sanitizeShipment(v: unknown, cur: PurchaseShipment): PurchaseShipment {
  if (!v || typeof v !== 'object') throw new EstoqueError('FIELDS_INVALID', 'Embarque inválido.', 400);
  const r = v as Record<string, unknown>;
  const pick = <K extends keyof PurchaseShipment>(k: K, f: () => PurchaseShipment[K]) => (Object.prototype.hasOwnProperty.call(r, k) ? f() : cur[k]);
  return {
    carrier: pick('carrier', () => optText(r.carrier, 120)),
    tracking: pick('tracking', () => optText(r.tracking, 120)),
    shippedAt: pick('shippedAt', () => optDate(r.shippedAt, 'Data de embarque')),
    eta: pick('eta', () => optDate(r.eta, 'Previsão de chegada')),
    broker: pick('broker', () => optText(r.broker, 120)),
  };
}

// ---------------------------------------------------------------------------
// Criação (o agente só cria Rascunho)
// ---------------------------------------------------------------------------
function buildTasks(wf: PurchaseWorkflow, idGen: IdGen, now: string): PurchaseTask[] {
  return purchaseTaskTemplatesFor(wf).map((t, i) => ({
    id: idGen('ptk'),
    workflowId: wf.id,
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

export function buildPurchaseDraft(
  input: { title?: unknown; reason?: unknown; isImport?: unknown; needsLI?: unknown; dealId?: unknown; costCenter?: unknown; items?: unknown },
  actor: PurchaseActor,
  opts: { now?: string; idGen?: IdGen } = {}
): PurchaseChange {
  const idGen = opts.idGen || defaultIdGen;
  const now = opts.now || new Date().toISOString();
  const title = cleanText(input.title, 160);
  if (!title) throw new EstoqueError('TITLE_REQUIRED', 'Informe o título do pedido.', 400);
  const isImport = input.isImport === true;
  const needsLI = isImport && input.needsLI !== false;
  const items = input.items === undefined ? [] : sanitizeItems(input.items);
  const id = idGen('po');
  const fields: PurchaseFields = {
    title,
    reason: optText(input.reason, 500),
    dealId: optText(input.dealId, 80),
    costCenter: optText(input.costCenter, 80),
    items,
    quotes: [],
    supplierOrderNumber: null,
    incoterm: null,
    shipment: { carrier: null, tracking: null, shippedAt: null, eta: null, broker: null },
    diNumber: null,
    nfeKey: null,
    receivedAt: null,
    receiptNotes: null,
  };
  const workflow: PurchaseWorkflow = {
    id,
    code: `PC-${now.slice(0, 10).replace(/-/g, '')}-${id.slice(-6).toUpperCase()}`,
    stage: 'RASCUNHO',
    resumeStage: null,
    stageEnteredAt: now,
    isImport,
    needsLI,
    fields,
    approval: null,
    pendingReason: null,
    cancelReason: null,
    createdBy: actor.name,
    createdByKind: actor.kind,
    createdAt: now,
    updatedAt: now,
    closedAt: null,
    version: 1,
  };
  const tasks = buildTasks(workflow, idGen, now);
  return {
    workflow,
    tasks,
    events: [event(idGen, workflow, 'WORKFLOW_CREATED', `Rascunho de compra criado: ${title}`, actor.name, now, { isImport, needsLI, items: items.length, by: actor.kind })],
  };
}

// ---------------------------------------------------------------------------
// Edição de campos
// ---------------------------------------------------------------------------
export function updatePurchaseFields(wf: PurchaseWorkflow, patch: unknown, actor: PurchaseActor, opts: { now?: string; idGen?: IdGen } = {}): PurchaseChange {
  const idGen = opts.idGen || defaultIdGen;
  const now = opts.now || new Date().toISOString();
  if (isPurchaseClosed(wf)) throw new EstoqueError('WORKFLOW_CLOSED', 'Pedido encerrado.', 409);
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new EstoqueError('FIELDS_INVALID', 'Campos inválidos.', 400);
  if (actor.kind === 'AGENTE' && wf.stage !== 'RASCUNHO') {
    throw new EstoqueError('HUMAN_REQUIRED', 'O agente só edita pedidos em Rascunho.', 403);
  }
  const p = patch as Record<string, unknown>;
  const keys = Object.keys(p);
  const bad = keys.filter((k) => !(PURCHASE_EDITABLE_FIELDS as readonly string[]).includes(k));
  if (bad.length) throw new EstoqueError('FIELDS_NOT_EDITABLE', 'Campo não editável.', 400, { fields: bad });
  if (!keys.length) throw new EstoqueError('FIELDS_INVALID', 'Nada para alterar.', 400);
  const effectiveStage = wf.stage === 'PENDENCIAS' || wf.stage === 'PAUSADO' ? wf.resumeStage : wf.stage;
  const locksItems = !effectiveStage || !PURCHASE_ITEMS_EDITABLE_STAGES.includes(effectiveStage);
  if (locksItems && (keys.includes('items') || keys.includes('quotes'))) {
    throw new EstoqueError('ITEMS_LOCKED', 'Itens e cotações ficam travados depois de ir para a aprovação. Volte o pedido para Cotação para mudar.', 409);
  }
  const f: PurchaseFields = { ...wf.fields, shipment: { ...wf.fields.shipment } };
  for (const k of keys) {
    const v = p[k];
    switch (k) {
      case 'title': {
        const t = cleanText(v, 160);
        if (!t) throw new EstoqueError('FIELDS_INVALID', 'Título não pode ficar vazio.', 400);
        f.title = t;
        break;
      }
      case 'items':
        f.items = sanitizeItems(v);
        break;
      case 'quotes':
        f.quotes = sanitizeQuotes(v, idGen);
        break;
      case 'shipment':
        f.shipment = sanitizeShipment(v, f.shipment);
        break;
      case 'receivedAt':
        f.receivedAt = optDate(v, 'Data de recebimento');
        break;
      case 'reason':
      case 'receiptNotes':
        f[k] = optText(v, 1000);
        break;
      default:
        (f as unknown as Record<string, unknown>)[k] = optText(v, 120);
    }
  }
  const next: PurchaseWorkflow = { ...wf, fields: f, updatedAt: now };
  const events = [event(idGen, wf, 'FIELDS_UPDATED', `Campos alterados: ${keys.join(', ')}`, actor.name, now, { fields: keys })];
  return { workflow: next, tasks: [], events };
}

// ---------------------------------------------------------------------------
// Aprovação do Marcéllo (só com as palavras dele)
// ---------------------------------------------------------------------------
export function selectedQuote(wf: Pick<PurchaseWorkflow, 'fields'>): PurchaseQuote | null {
  return wf.fields.quotes.find((q) => q.selected) || null;
}

export function recordPurchaseApproval(
  wf: PurchaseWorkflow,
  input: { text?: unknown },
  actor: PurchaseActor,
  approverUserIds: readonly string[],
  opts: { now?: string; idGen?: IdGen } = {}
): PurchaseChange {
  const idGen = opts.idGen || defaultIdGen;
  const now = opts.now || new Date().toISOString();
  if (actor.kind !== 'HUMANO' || !actor.userId) throw new EstoqueError('HUMAN_REQUIRED', 'Aprovação só por usuário humano logado.', 403);
  if (!approverUserIds.length) throw new EstoqueError('APPROVER_NOT_CONFIGURED', 'Aprovador do Estoque não configurado (ESTOQUE_PURCHASE_APPROVER_USER_IDS).', 503);
  if (!approverUserIds.includes(actor.userId)) throw new EstoqueError('APPROVER_ONLY', 'Só o Marcéllo aprova pedidos de compra.', 403);
  if (wf.stage !== 'APROVACAO') throw new EstoqueError('STAGE_INVALID', 'O pedido precisa estar em Aprovação do Marcéllo.', 409);
  const q = selectedQuote(wf);
  if (!q) throw new EstoqueError('QUOTE_REQUIRED', 'Escolha a cotação antes da aprovação.', 409);
  const text = String(input.text ?? '').trim().slice(0, 2000);
  if (text.length < 2) throw new EstoqueError('APPROVAL_TEXT_REQUIRED', 'Registre a aprovação com as suas palavras.', 400);
  const approval = { text, approvedByUserId: actor.userId, approvedByName: actor.name, approvedAt: now, quoteId: q.id, supplier: q.supplier, total: q.total, currency: q.currency };
  return {
    workflow: { ...wf, approval, updatedAt: now },
    tasks: [],
    events: [event(idGen, wf, 'APPROVAL_RECORDED', `Aprovado por ${actor.name}: ${q.supplier} ${q.currency} ${q.total.toFixed(2)}`, actor.name, now, { text, quoteId: q.id })],
  };
}

/** A aprovação continua valendo só se a cotação escolhida for a mesma (fornecedor e valor). */
export function approvalIsValid(wf: Pick<PurchaseWorkflow, 'approval' | 'fields'>): boolean {
  const a = wf.approval;
  const q = selectedQuote(wf);
  return Boolean(a && q && a.quoteId === q.id && a.supplier === q.supplier && a.total === q.total && a.currency === q.currency);
}

// ---------------------------------------------------------------------------
// Portões de saída de cada etapa (para avançar)
// ---------------------------------------------------------------------------
export function stageExitBlockers(wf: PurchaseWorkflow, ctx: { licenses: ImportLicense[]; today: string }): string[] {
  const f = wf.fields;
  switch (wf.stage) {
    case 'RASCUNHO':
      return f.items.length ? [] : ['Inclua ao menos um item com motivo e origem do número.'];
    case 'COTACAO': {
      const b: string[] = [];
      if (!f.quotes.length) b.push('Registre ao menos uma cotação.');
      if (!selectedQuote(wf)) b.push('Escolha a cotação vencedora.');
      return b;
    }
    case 'APROVACAO':
      return approvalIsValid(wf) ? [] : ['Falta a aprovação do Marcéllo registrada com as palavras dele para a cotação escolhida.'];
    case 'EMITIDO':
      return f.supplierOrderNumber ? [] : ['Registre o nº do pedido no fornecedor.'];
    case 'LI': {
      const ok = ctx.licenses.some((l) => l.status === 'DEFERIDA' && (!l.validUntil || l.validUntil >= ctx.today));
      return ok ? [] : ['É preciso ao menos uma LI deferida e dentro da validade antes do embarque.'];
    }
    case 'EMBARQUE':
      return f.shipment.tracking ? [] : ['Registre o AWB/BL ou código de rastreio.'];
    case 'DESEMBARACO':
      return f.diNumber ? [] : ['Registre o nº da DI/DUIMP.'];
    case 'RECEBIDO':
      return f.receivedAt ? [] : ['Registre a data de recebimento.'];
    default:
      return [];
  }
}

export interface PurchaseMoveOptions {
  tasks: PurchaseTask[];
  licenses: ImportLicense[];
  now?: string;
  idGen?: IdGen;
}

/**
 * Move a etapa. Regras duras:
 *  - agente (conta de serviço) não move etapa: só humano;
 *  - avançar = só para a próxima etapa ativa, e só sem bloqueios do portão;
 *  - voltar para etapa anterior exige motivo; voltar para antes da Aprovação limpa a aprovação;
 *  - Pendências exige descrição e guarda a etapa de volta; Cancelado exige motivo;
 *  - Concluído só depois da Inspeção e com todas as tarefas feitas.
 */
export function movePurchaseStage(wf: PurchaseWorkflow, to: unknown, reason: unknown, actor: PurchaseActor, opts: PurchaseMoveOptions): PurchaseChange {
  const idGen = opts.idGen || defaultIdGen;
  const now = opts.now || new Date().toISOString();
  if (actor.kind !== 'HUMANO') throw new EstoqueError('HUMAN_REQUIRED', 'O agente só cria e edita Rascunho; mudar etapa é com um humano.', 403);
  if (!isPurchaseStage(to)) throw new EstoqueError('STAGE_INVALID', 'Etapa inválida.', 400);
  if (isPurchaseClosed(wf)) throw new EstoqueError('WORKFLOW_CLOSED', 'Pedido encerrado.', 409);
  const from = wf.stage;
  if (from === to) throw new EstoqueError('STAGE_SAME', 'O pedido já está nessa etapa.', 400);
  const why = cleanText(reason, 1000);
  const flow = purchaseFlowFor(wf);
  const next: PurchaseWorkflow = { ...wf, updatedAt: now, stageEnteredAt: now };
  const events: PurchaseEvent[] = [];
  const today = now.slice(0, 10);

  if (to === 'PENDENCIAS' || to === 'PAUSADO') {
    if (to === 'PENDENCIAS' && !why) throw new EstoqueError('REASON_REQUIRED', 'Descreva a pendência.', 400);
    if (from === 'PENDENCIAS' || from === 'PAUSADO') throw new EstoqueError('TRANSITION_NOT_ALLOWED', 'Resolva a etapa atual antes.', 409);
    next.resumeStage = from;
    next.pendingReason = why || null;
  } else if (to === 'CANCELADO') {
    if (!why) throw new EstoqueError('REASON_REQUIRED', 'Informe o motivo do cancelamento.', 400);
    next.cancelReason = why;
    next.closedAt = now;
  } else if (to === 'CONCLUIDO') {
    if (from !== 'INSPECAO') throw new EstoqueError('TRANSITION_NOT_ALLOWED', 'Concluir só depois da Inspeção.', 409);
    // Lista vazia nunca conclui (fail-closed): todo pedido nasce com tarefas.
    if (!opts.tasks.length) throw new EstoqueError('TASKS_PENDING', 'Tarefas do pedido não encontradas; recarregue e tente de novo.', 409, { pending: [] });
    const open = opts.tasks.filter((t) => !t.done);
    if (open.length) throw new EstoqueError('TASKS_PENDING', 'Conclua todas as tarefas antes.', 409, { pending: open.map((t) => t.key) });
    next.closedAt = now;
  } else {
    // Etapa de fluxo.
    if (!isPurchaseFlowStage(to) || !flow.includes(to)) {
      throw new EstoqueError('STAGE_NOT_IN_FLOW', `${PURCHASE_STAGE_LABELS[to]} não se aplica a este pedido.`, 409);
    }
    if (from === 'PENDENCIAS' || from === 'PAUSADO') {
      if (to !== wf.resumeStage) throw new EstoqueError('TRANSITION_NOT_ALLOWED', 'Volte para a etapa de onde o pedido saiu.', 409, { resumeStage: wf.resumeStage });
      next.resumeStage = null;
      next.pendingReason = null;
    } else {
      const fromIdx = flow.indexOf(from as (typeof flow)[number]);
      const toIdx = flow.indexOf(to);
      if (toIdx > fromIdx) {
        if (nextPurchaseStage(from, wf) !== to) throw new EstoqueError('SKIP_NOT_ALLOWED', 'Avance uma etapa por vez.', 409);
        const blockers = stageExitBlockers(wf, { licenses: opts.licenses, today });
        if (blockers.length) throw new EstoqueError('STAGE_BLOCKED', blockers[0], 409, { blockers });
      } else {
        if (!why) throw new EstoqueError('REASON_REQUIRED', 'Informe o motivo para voltar etapa.', 400);
      }
    }
    // Voltou para antes da Aprovação: a aprovação deixa de valer.
    if (wf.approval && flow.indexOf(to) < flow.indexOf('APROVACAO')) {
      next.approval = null;
      events.push(event(idGen, wf, 'APPROVAL_CLEARED', 'Aprovação anterior descartada (pedido voltou antes da aprovação).', actor.name, now));
    }
  }
  next.stage = to;
  events.unshift(event(idGen, wf, 'STAGE_CHANGED', `${PURCHASE_STAGE_LABELS[from]} → ${PURCHASE_STAGE_LABELS[to]}`, actor.name, now, { from, to, reason: why || null }));
  return { workflow: next, tasks: [], events };
}

export function setPurchaseTaskDone(wf: PurchaseWorkflow, tasks: PurchaseTask[], taskId: string, done: unknown, actor: PurchaseActor, opts: { now?: string; idGen?: IdGen } = {}): PurchaseChange {
  const idGen = opts.idGen || defaultIdGen;
  const now = opts.now || new Date().toISOString();
  if (actor.kind !== 'HUMANO') throw new EstoqueError('HUMAN_REQUIRED', 'Tarefas são marcadas por humano.', 403);
  if (isPurchaseClosed(wf)) throw new EstoqueError('WORKFLOW_CLOSED', 'Pedido encerrado.', 409);
  if (typeof done !== 'boolean') throw new EstoqueError('DONE_INVALID', 'Informe done: true/false.', 400);
  const t = tasks.find((x) => x.id === taskId);
  if (!t) throw new EstoqueError('TASK_NOT_FOUND', 'Tarefa não encontrada.', 404);
  if (t.key === 'aprovacao-marcello' && done && !approvalIsValid(wf)) {
    throw new EstoqueError('APPROVAL_REQUIRED', 'Essa tarefa só fecha com a aprovação registrada pelo Marcéllo.', 409);
  }
  const updated = tasks.map((x) => (x.id === taskId ? { ...x, done, doneAt: done ? now : null, doneBy: done ? actor.name : null } : x));
  return {
    workflow: { ...wf, updatedAt: now },
    tasks: updated,
    events: [event(idGen, wf, done ? 'TASK_COMPLETED' : 'TASK_REOPENED', `${done ? 'Concluída' : 'Reaberta'}: ${t.title}`, actor.name, now, { taskKey: t.key })],
  };
}

/** Atraso por etapa: sem SLA definido (R-22) não há atraso. */
export function purchaseDelay(wf: PurchaseWorkflow, slaDays: number | null, now = new Date().toISOString()): { late: boolean; daysInStage: number; slaDays: number | null } {
  const days = Math.floor((Date.parse(now) - Date.parse(wf.stageEnteredAt)) / 86400000);
  return { late: slaDays !== null && !isPurchaseClosed(wf) && days > slaDays, daysInStage: Math.max(0, days), slaDays };
}

export type { PurchaseStage };

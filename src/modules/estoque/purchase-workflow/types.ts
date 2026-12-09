import type { PurchaseAssigneeRole, PurchaseCurrency, PurchaseStage } from './definition';

export interface PurchaseItem {
  sku: string;
  qty: number;
  /** Por que comprar (ex.: "completar kit 3850: fonte redundante"). */
  reason: string;
  /** Origem do número (consulta/regra/proposta) — regra do Marcéllo: citar a origem. */
  source: string;
}

export interface PurchaseQuote {
  id: string;
  supplier: string;
  total: number;
  currency: PurchaseCurrency;
  leadTimeDays: number | null;
  validUntil: string | null;
  notes: string | null;
  selected: boolean;
}

/** Aprovação só vale com as palavras do Marcéllo: texto literal, quem, quando e a cotação aprovada. */
export interface PurchaseApproval {
  text: string;
  approvedByUserId: string;
  approvedByName: string;
  approvedAt: string;
  quoteId: string;
  supplier: string;
  total: number;
  currency: PurchaseCurrency;
}

export interface PurchaseShipment {
  carrier: string | null;
  tracking: string | null;
  shippedAt: string | null;
  eta: string | null;
  broker: string | null;
}

export interface PurchaseFields {
  title: string;
  reason: string | null;
  dealId: string | null;
  costCenter: string | null;
  items: PurchaseItem[];
  quotes: PurchaseQuote[];
  supplierOrderNumber: string | null;
  incoterm: string | null;
  shipment: PurchaseShipment;
  diNumber: string | null;
  nfeKey: string | null;
  receivedAt: string | null;
  receiptNotes: string | null;
}

export interface PurchaseWorkflow {
  id: string;
  code: string;
  stage: PurchaseStage;
  resumeStage: PurchaseStage | null;
  stageEnteredAt: string;
  isImport: boolean;
  needsLI: boolean;
  fields: PurchaseFields;
  approval: PurchaseApproval | null;
  pendingReason: string | null;
  cancelReason: string | null;
  createdBy: string;
  /** AGENTE = criado por conta de serviço (o agente só chega até Rascunho). */
  createdByKind: 'HUMANO' | 'AGENTE';
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  version: number;
}

export interface PurchaseTask {
  id: string;
  workflowId: string;
  key: string;
  stage: PurchaseStage;
  title: string;
  assigneeRole: PurchaseAssigneeRole;
  order: number;
  done: boolean;
  doneAt: string | null;
  doneBy: string | null;
  createdAt: string;
}

export type PurchaseEventType = 'WORKFLOW_CREATED' | 'STAGE_CHANGED' | 'FIELDS_UPDATED' | 'APPROVAL_RECORDED' | 'APPROVAL_CLEARED' | 'TASK_COMPLETED' | 'TASK_REOPENED';

export interface PurchaseEvent {
  id: string;
  workflowId: string;
  type: PurchaseEventType;
  title: string;
  actor: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

/** Quem age: humano logado (sessão com MFA) ou agente/conta de serviço. */
export interface PurchaseActor {
  kind: 'HUMANO' | 'AGENTE';
  userId: string | null;
  name: string;
}

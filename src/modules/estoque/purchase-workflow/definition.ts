// ============================================================================
// STI HUB ERP — Módulo Estoque: workflow de pedido de compra (mesmo padrão do workflow de negócio
// ganho, src/modules/deals/won-workflow/ e ROADMAP-CRM.md §12). Definição pura, sem rede/banco.
// Ordem decidida pelo Marcéllo em 09/12/2026: cotação ANTES da aprovação dele.
// ============================================================================

export const PURCHASE_FLOW_STAGES = [
  'RASCUNHO',
  'COTACAO',
  'APROVACAO',
  'EMITIDO',
  'LI',
  'EMBARQUE',
  'DESEMBARACO',
  'RECEBIDO',
  'INSPECAO',
] as const;

export const PURCHASE_SIDE_STAGES = ['PENDENCIAS', 'PAUSADO', 'CANCELADO', 'CONCLUIDO'] as const;

export type PurchaseFlowStage = (typeof PURCHASE_FLOW_STAGES)[number];
export type PurchaseStage = PurchaseFlowStage | (typeof PURCHASE_SIDE_STAGES)[number];

export const PURCHASE_STAGES: readonly PurchaseStage[] = [...PURCHASE_FLOW_STAGES, ...PURCHASE_SIDE_STAGES];

export const PURCHASE_STAGE_LABELS: Readonly<Record<PurchaseStage, string>> = Object.freeze({
  RASCUNHO: 'Rascunho',
  COTACAO: 'Cotação',
  APROVACAO: 'Aprovação do Marcéllo',
  EMITIDO: 'Emitido',
  LI: 'Licença de Importação (LI)',
  EMBARQUE: 'Embarque',
  DESEMBARACO: 'Desembaraço',
  RECEBIDO: 'Recebido',
  INSPECAO: 'Inspeção',
  PENDENCIAS: 'Pendências',
  PAUSADO: 'Pausado',
  CANCELADO: 'Cancelado',
  CONCLUIDO: 'Concluído',
});

export const PURCHASE_CLOSED_STAGES: readonly PurchaseStage[] = ['CANCELADO', 'CONCLUIDO'];

/**
 * Prazo (SLA) por etapa em dias: TODOS a definir pelo Marcéllo (roadmap R-22). Sem prazo, não há
 * aviso de atraso; nada de prazo inventado.
 */
export const PURCHASE_STAGE_SLA_DAYS: Readonly<Record<PurchaseFlowStage, number | null>> = Object.freeze({
  RASCUNHO: null,
  COTACAO: null,
  APROVACAO: null,
  EMITIDO: null,
  LI: null,
  EMBARQUE: null,
  DESEMBARACO: null,
  RECEBIDO: null,
  INSPECAO: null,
});

export function isPurchaseStage(v: unknown): v is PurchaseStage {
  return typeof v === 'string' && (PURCHASE_STAGES as readonly string[]).includes(v);
}
export function isPurchaseFlowStage(v: unknown): v is PurchaseFlowStage {
  return typeof v === 'string' && (PURCHASE_FLOW_STAGES as readonly string[]).includes(v);
}

export interface PurchaseFlags {
  /** Importação direta: liga Desembaraço (e LI quando needsLI). */
  isImport: boolean;
  /** NCM exige LI (só vale com isImport). */
  needsLI: boolean;
}

/** Etapas ativas para o pedido: LI só em importação com LI; Desembaraço só em importação. */
export function purchaseFlowFor(flags: PurchaseFlags): PurchaseFlowStage[] {
  return PURCHASE_FLOW_STAGES.filter((s) => {
    if (s === 'LI') return flags.isImport && flags.needsLI;
    if (s === 'DESEMBARACO') return flags.isImport;
    return true;
  });
}

/** Próxima etapa da sequência (pula LI/Desembaraço em compra nacional); depois de Inspeção, Concluído. */
export function nextPurchaseStage(stage: PurchaseStage, flags: PurchaseFlags): PurchaseStage | null {
  const flow = purchaseFlowFor(flags);
  const idx = (flow as readonly string[]).indexOf(stage);
  if (idx < 0) return null;
  return idx + 1 < flow.length ? flow[idx + 1] : 'CONCLUIDO';
}

export type PurchaseAssigneeRole = 'ESTOQUE' | 'OPERACAO' | 'FINANCEIRO' | 'MARCELLO';

export interface PurchaseTaskTemplate {
  key: string;
  stage: PurchaseFlowStage;
  title: string;
  assigneeRole: PurchaseAssigneeRole;
  onlyImport?: boolean;
  onlyLI?: boolean;
}

/** Tarefas automáticas por etapa (§14.2 do desenho). Nome real do responsável vem do cadastro. */
export const PURCHASE_TASK_TEMPLATES: readonly PurchaseTaskTemplate[] = Object.freeze([
  { key: 'rascunho-itens', stage: 'RASCUNHO', title: 'Revisar itens e quantidades com a origem de cada número (regra de kit, saldo ou proposta)', assigneeRole: 'ESTOQUE' },
  { key: 'rascunho-saldo', stage: 'RASCUNHO', title: 'Conferir saldo negativo do SKU antes de pedir', assigneeRole: 'ESTOQUE' },
  { key: 'cotacao-fornecedores', stage: 'COTACAO', title: 'Registrar cotações (preço, prazo, validade) e escolher o fornecedor', assigneeRole: 'OPERACAO' },
  { key: 'aprovacao-marcello', stage: 'APROVACAO', title: 'Aprovação do Marcéllo registrada com as palavras dele (valor e fornecedor)', assigneeRole: 'MARCELLO' },
  { key: 'emitido-pedido', stage: 'EMITIDO', title: 'Emitir o pedido ao fornecedor e registrar o nº do pedido', assigneeRole: 'OPERACAO' },
  { key: 'emitido-confirmacao', stage: 'EMITIDO', title: 'Registrar confirmação e previsão do fornecedor', assigneeRole: 'OPERACAO' },
  { key: 'li-registro', stage: 'LI', title: 'Registrar nº da LI, órgão anuente e validade (informados pelo despachante)', assigneeRole: 'OPERACAO', onlyImport: true, onlyLI: true },
  { key: 'li-deferimento', stage: 'LI', title: 'Acompanhar deferimento da LI antes do embarque', assigneeRole: 'OPERACAO', onlyImport: true, onlyLI: true },
  { key: 'embarque-rastreio', stage: 'EMBARQUE', title: 'Registrar AWB/BL ou rastreio, transportadora e previsão de chegada', assigneeRole: 'OPERACAO' },
  { key: 'desembaraco-di', stage: 'DESEMBARACO', title: 'Registrar DI/DUIMP, impostos e liberação', assigneeRole: 'FINANCEIRO', onlyImport: true },
  { key: 'desembaraco-nfe', stage: 'DESEMBARACO', title: 'Importar NF-e de entrada (importador XML existente)', assigneeRole: 'FINANCEIRO', onlyImport: true },
  { key: 'recebido-conferencia', stage: 'RECEBIDO', title: 'Conferir quantidade e PN/modelo x pedido e registrar divergências', assigneeRole: 'OPERACAO' },
  { key: 'inspecao-fichas', stage: 'INSPECAO', title: 'Abrir as fichas das unidades e fazer o checklist com fotos e saídas de show', assigneeRole: 'OPERACAO' },
]);

export function purchaseTaskTemplatesFor(flags: PurchaseFlags): PurchaseTaskTemplate[] {
  return PURCHASE_TASK_TEMPLATES.filter((t) => {
    if (t.onlyImport && !flags.isImport) return false;
    if (t.onlyLI && !(flags.isImport && flags.needsLI)) return false;
    return true;
  });
}

/** Etapas em que itens e cotações ainda podem mudar (depois da aprovação ficam travados). */
export const PURCHASE_ITEMS_EDITABLE_STAGES: readonly PurchaseStage[] = ['RASCUNHO', 'COTACAO'];

export const PURCHASE_EDITABLE_FIELDS = [
  'title',
  'reason',
  'dealId',
  'costCenter',
  'items',
  'quotes',
  'supplierOrderNumber',
  'incoterm',
  'shipment',
  'diNumber',
  'nfeKey',
  'receivedAt',
  'receiptNotes',
] as const;
export type PurchaseEditableField = (typeof PURCHASE_EDITABLE_FIELDS)[number];

export const PURCHASE_CURRENCIES = ['BRL', 'USD', 'EUR'] as const;
export type PurchaseCurrency = (typeof PURCHASE_CURRENCIES)[number];

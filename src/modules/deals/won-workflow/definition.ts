// ============================================================================
// STI HUB CRM — Workflow de negócio ganho (substitui a lista "Negócios Fechados" do ClickUp).
// Definição pura: etapas, tarefas automáticas por etapa, checklist da venda Mercado Livre e
// campos copiados do ClickUp (cópia somente leitura em /workspace/clickup-negocios-ganhos/).
// Sem dependência de repositório ou rede: usado pelo servidor e pelos testes.
// ============================================================================

/** Etapas de execução, na ordem do fluxo aprovado pelo Marcéllo (02/12/2026). */
export const WON_WORKFLOW_FLOW_STAGES = [
  'CONTRATO',
  'COMPRA',
  'SEPARACAO',
  'FATURAMENTO',
  'EXPEDICAO',
  'ENTREGA_ACEITE',
] as const;

/** Etapas fora da sequência: exceção (Pendências) e saídas. */
export const WON_WORKFLOW_SIDE_STAGES = ['PENDENCIAS', 'CANCELADO', 'PAUSADO', 'CONCLUIDO'] as const;

export type WonWorkflowFlowStage = (typeof WON_WORKFLOW_FLOW_STAGES)[number];
export type WonWorkflowStage = WonWorkflowFlowStage | (typeof WON_WORKFLOW_SIDE_STAGES)[number];

export const WON_WORKFLOW_STAGES: readonly WonWorkflowStage[] = [
  ...WON_WORKFLOW_FLOW_STAGES,
  ...WON_WORKFLOW_SIDE_STAGES,
];

export const WON_WORKFLOW_STAGE_LABELS: Readonly<Record<WonWorkflowStage, string>> = Object.freeze({
  CONTRATO: 'Contrato e documentação',
  COMPRA: 'Compra e disponibilidade',
  SEPARACAO: 'Separação e laboratório',
  FATURAMENTO: 'Faturamento',
  EXPEDICAO: 'Expedição',
  ENTREGA_ACEITE: 'Entrega e aceite',
  PENDENCIAS: 'Pendências',
  CANCELADO: 'Negócio cancelado',
  PAUSADO: 'Pausado',
  CONCLUIDO: 'Concluído',
});

/**
 * Status equivalente na lista do ClickUp, só onde a correspondência é direta (referência para a
 * migração e conferência). Compra, Faturamento e Entrega não tinham status próprio no ClickUp.
 */
export const WON_WORKFLOW_CLICKUP_STATUS: Readonly<Partial<Record<WonWorkflowStage, string>>> = Object.freeze({
  CONTRATO: 'contratos pendentes',
  SEPARACAO: 'em separação',
  EXPEDICAO: 'em rota',
  PENDENCIAS: 'pendências',
  CANCELADO: 'negócio cancelado',
  PAUSADO: 'propostas pausadas',
  CONCLUIDO: 'complete',
});

export const WON_WORKFLOW_CLOSED_STAGES: readonly WonWorkflowStage[] = ['CANCELADO', 'CONCLUIDO'];

export function isWonWorkflowStage(v: unknown): v is WonWorkflowStage {
  return typeof v === 'string' && (WON_WORKFLOW_STAGES as readonly string[]).includes(v);
}

/** Canal de venda: o padrão segue o fluxo completo; Mercado Livre usa o checklist da lista ML. */
export type WonWorkflowSaleChannel = 'PADRAO' | 'MERCADO_LIVRE';

/** Papel responsável (o nome real vem do cadastro; nada de e-mail inventado). */
export type WonWorkflowAssigneeRole = 'VENDEDOR' | 'OPERACAO' | 'FINANCEIRO';

export interface WonWorkflowTaskTemplate {
  key: string;
  stage: WonWorkflowStage;
  title: string;
  assigneeRole: WonWorkflowAssigneeRole;
  /** Só entra quando houver compra (etapa Compra) ou só no canal indicado. */
  onlyWhenPurchase?: boolean;
  channel?: WonWorkflowSaleChannel;
}

/** Tarefas automáticas por etapa (SOP 08 "Negócio Ganho → Operação" + colunas do ClickUp). */
export const WON_WORKFLOW_TASK_TEMPLATES: readonly WonWorkflowTaskTemplate[] = Object.freeze([
  // Contrato e documentação
  { key: 'contrato-validar', stage: 'CONTRATO', title: 'Validar contrato ou pedido de compra (versão final, empresa, prazo e valores)', assigneeRole: 'VENDEDOR' },
  { key: 'contrato-assinatura', stage: 'CONTRATO', title: 'Coletar assinatura do contrato ou aceite formal', assigneeRole: 'VENDEDOR' },
  { key: 'contrato-handoff', stage: 'CONTRATO', title: 'Conferir dados do handoff: contato, endereço de entrega, frete, condição de pagamento e prazo prometido', assigneeRole: 'VENDEDOR' },
  // Compra e disponibilidade (só quando houver aquisição)
  { key: 'compra-fornecedor', stage: 'COMPRA', title: 'Confirmar fornecedor, custo e validade da cotação', assigneeRole: 'OPERACAO', onlyWhenPurchase: true },
  { key: 'compra-pedido', stage: 'COMPRA', title: 'Registrar pedido ao fornecedor (fornecedor e nº do pedido)', assigneeRole: 'OPERACAO', onlyWhenPurchase: true },
  { key: 'compra-chegada', stage: 'COMPRA', title: 'Acompanhar previsão de chegada e atrasos', assigneeRole: 'OPERACAO', onlyWhenPurchase: true },
  // Separação e laboratório
  { key: 'separacao-separar', stage: 'SEPARACAO', title: 'Separar equipamentos e conferir quantidade e PN/modelo', assigneeRole: 'OPERACAO', channel: 'PADRAO' },
  { key: 'separacao-testes', stage: 'SEPARACAO', title: 'Testar, configurar e registrar os testes realizados', assigneeRole: 'OPERACAO', channel: 'PADRAO' },
  { key: 'separacao-seriais', stage: 'SEPARACAO', title: 'Registrar part number e serial number', assigneeRole: 'OPERACAO', channel: 'PADRAO' },
  { key: 'separacao-embalagem', stage: 'SEPARACAO', title: 'Incluir acessórios, embalar e identificar', assigneeRole: 'OPERACAO', channel: 'PADRAO' },
  // Checklist da lista "Negócios Fechados - ML" (mesma ordem e responsáveis do ClickUp)
  { key: 'ml-inspecao', stage: 'SEPARACAO', title: 'Inspeção', assigneeRole: 'OPERACAO', channel: 'MERCADO_LIVRE' },
  { key: 'ml-embalo', stage: 'SEPARACAO', title: 'Embalo', assigneeRole: 'OPERACAO', channel: 'MERCADO_LIVRE' },
  { key: 'ml-nota-fiscal', stage: 'FATURAMENTO', title: 'Gerar Nota Fiscal', assigneeRole: 'FINANCEIRO', channel: 'MERCADO_LIVRE' },
  { key: 'ml-lacre', stage: 'EXPEDICAO', title: 'Lacre', assigneeRole: 'OPERACAO', channel: 'MERCADO_LIVRE' },
  { key: 'ml-etiqueta', stage: 'EXPEDICAO', title: 'Gerar Etiqueta', assigneeRole: 'FINANCEIRO', channel: 'MERCADO_LIVRE' },
  { key: 'ml-liberado', stage: 'EXPEDICAO', title: 'Liberado para Envio', assigneeRole: 'OPERACAO', channel: 'MERCADO_LIVRE' },
  // Faturamento (o ERP é a fonte oficial do registro fiscal)
  { key: 'faturamento-conferir', stage: 'FATURAMENTO', title: 'Conferir dados fiscais, natureza da operação, itens, valores e frete', assigneeRole: 'FINANCEIRO', channel: 'PADRAO' },
  { key: 'faturamento-nf', stage: 'FATURAMENTO', title: 'Emitir a NF no ERP e anexar/registrar o número', assigneeRole: 'FINANCEIRO', channel: 'PADRAO' },
  // Expedição
  { key: 'expedicao-envio', stage: 'EXPEDICAO', title: 'Registrar envio, frete pago por, data de coleta e quantidade enviada', assigneeRole: 'OPERACAO', channel: 'PADRAO' },
  { key: 'expedicao-rastreio', stage: 'EXPEDICAO', title: 'Registrar rastreio e previsão de entrega e avisar o cliente', assigneeRole: 'OPERACAO' },
  // Entrega e aceite
  { key: 'entrega-confirmar', stage: 'ENTREGA_ACEITE', title: 'Confirmar entrega (data, recebedor, quantidade, avarias ou divergências)', assigneeRole: 'OPERACAO' },
  { key: 'entrega-encerramento', stage: 'ENTREGA_ACEITE', title: 'Encerramento: itens entregues, faturamento concluído, pendências resolvidas e cliente informado', assigneeRole: 'VENDEDOR' },
]);

/** Opções do campo "Envio" (dropdown do ClickUp, mesma ordem). */
export const WON_WORKFLOW_SHIPPING_OPTIONS = Object.freeze([
  'Correios',
  'Lalamove',
  'Uber',
  'Transportadora',
  'Transportadora contratada pelo cliente.',
  'Via Distribuidor',
  'Motorista dedicado Cliente',
  'Próprio Seta Telecom',
  'Cliente - Retirou',
  'Fedex',
  'Mercado Livre',
] as const);

export const WON_WORKFLOW_FREIGHT_PAID_BY_OPTIONS = Object.freeze(['Cliente', 'Seta Telecom'] as const);

/** Opções do campo "Fornecedor e N. Pedido" (labels do ClickUp). */
export const WON_WORKFLOW_SUPPLIER_OPTIONS = Object.freeze([
  'ScanSource',
  'Ingram Micro',
  'TD Synnex',
  'Importação',
  'Agis',
  'Outros(especificar)',
  'Estoque Seta',
] as const);

export interface WonWorkflowSupplierOrder {
  supplier: string;
  orderNumber: string;
}

/** Campos do ClickUp levados para o fluxo. */
export interface WonWorkflowFields {
  proposalNumber: string;
  proposalLink: string;
  solution: string;
  company: string;
  shipping: string | null;
  freightPaidBy: string | null;
  tracking: string | null;
  supplierOrders: WonWorkflowSupplierOrder[];
  invoiceNumber: string | null;
  itemsSent: string | null;
  /** Nº do pedido no marketplace (só canal Mercado Livre). */
  marketplaceOrderNumber: string | null;
}

export const WON_WORKFLOW_EDITABLE_FIELDS = [
  'shipping',
  'freightPaidBy',
  'tracking',
  'supplierOrders',
  'invoiceNumber',
  'itemsSent',
  'marketplaceOrderNumber',
  'solution',
] as const;

export type WonWorkflowEditableField = (typeof WON_WORKFLOW_EDITABLE_FIELDS)[number];

/** Nome do fluxo: "nº — empresa — solução" (partes vazias saem). */
export function wonWorkflowName(input: { proposalNumber?: unknown; company?: unknown; solution?: unknown }): string {
  const parts = [input.proposalNumber, input.company, input.solution]
    .map((v) => String(v ?? '').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  return parts.join(' — ') || 'Negócio ganho';
}

/** Solução a partir do tipo do orçamento (sem inventar descrição comercial). */
export function solutionFromBudgetType(budgetType?: string | null, serviceType?: string | null): string {
  const svc = String(serviceType || '').trim();
  switch (String(budgetType || '').trim().toUpperCase()) {
    case 'LOCACAO':
      return 'Locação';
    case 'PRODUTOS':
      return 'Venda de Produtos';
    case 'SERVICOS':
      return svc || 'Serviços';
    case 'CONJUNTO':
      return 'Produtos e Serviços';
    case 'SPARE_PARTS':
      return 'Spare Parts';
    default:
      return svc;
  }
}

/** Tarefas que nascem com o fluxo, conforme canal e necessidade de compra. */
export function wonWorkflowTaskTemplatesFor(opts: {
  channel: WonWorkflowSaleChannel;
  needsPurchase: boolean;
}): WonWorkflowTaskTemplate[] {
  return WON_WORKFLOW_TASK_TEMPLATES.filter((t) => {
    if (t.onlyWhenPurchase && !opts.needsPurchase) return false;
    if (t.channel && t.channel !== opts.channel) return false;
    return true;
  });
}

/** Próxima etapa da sequência (pula Compra quando não há aquisição). */
export function nextWonWorkflowStage(stage: WonWorkflowStage, needsPurchase: boolean): WonWorkflowStage | null {
  const flow = WON_WORKFLOW_FLOW_STAGES.filter((s) => needsPurchase || s !== 'COMPRA');
  const idx = (flow as readonly string[]).indexOf(stage);
  if (idx < 0) return null;
  return idx + 1 < flow.length ? flow[idx + 1] : 'CONCLUIDO';
}

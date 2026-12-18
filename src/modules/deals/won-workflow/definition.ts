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

/**
 * Tipo de entrega: o padrão segue o fluxo completo; Mercado Livre usa o checklist da lista ML;
 * Via distribuidor equivale ao status "via distribuidor/comissão" do ClickUp (o distribuidor
 * entrega ao cliente e a Seta confere a comissão): pula Separação e Expedição.
 */
export const WON_WORKFLOW_SALE_CHANNELS = ['PADRAO', 'MERCADO_LIVRE', 'DISTRIBUIDOR'] as const;
export type WonWorkflowSaleChannel = (typeof WON_WORKFLOW_SALE_CHANNELS)[number];

export const WON_WORKFLOW_CHANNEL_LABELS: Readonly<Record<WonWorkflowSaleChannel, string>> = Object.freeze({
  PADRAO: 'Entrega pela Seta',
  MERCADO_LIVRE: 'Mercado Livre',
  DISTRIBUIDOR: 'Via distribuidor/comissão',
});

export function isWonWorkflowSaleChannel(v: unknown): v is WonWorkflowSaleChannel {
  return typeof v === 'string' && (WON_WORKFLOW_SALE_CHANNELS as readonly string[]).includes(v);
}

/** Etapas que cada tipo de entrega pula (além de Compra, quando não há aquisição). */
const CHANNEL_SKIPPED_STAGES: Readonly<Record<WonWorkflowSaleChannel, readonly WonWorkflowStage[]>> = Object.freeze({
  PADRAO: [],
  MERCADO_LIVRE: [],
  DISTRIBUIDOR: ['SEPARACAO', 'EXPEDICAO'],
});

/** Etapas do fluxo na ordem, conforme compra e tipo de entrega. */
export function wonWorkflowFlowStagesFor(opts: { needsPurchase: boolean; channel?: WonWorkflowSaleChannel | null }): WonWorkflowFlowStage[] {
  const skipped = CHANNEL_SKIPPED_STAGES[opts.channel && isWonWorkflowSaleChannel(opts.channel) ? opts.channel : 'PADRAO'];
  return WON_WORKFLOW_FLOW_STAGES.filter((s) => (opts.needsPurchase || s !== 'COMPRA') && !skipped.includes(s));
}

/**
 * Papel responsável. O nome real vem do cadastro de usuários do STI-hub (ver responsaveis.ts):
 * Vendedor = dono do negócio; Operação, Financeiro e Gestão = usuários configurados.
 */
export type WonWorkflowAssigneeRole = 'VENDEDOR' | 'OPERACAO' | 'FINANCEIRO' | 'GESTAO';

export const WON_WORKFLOW_ROLE_LABELS: Readonly<Record<WonWorkflowAssigneeRole, string>> = Object.freeze({
  VENDEDOR: 'Vendedor',
  OPERACAO: 'Operação',
  FINANCEIRO: 'Financeiro',
  GESTAO: 'Gestão',
});

export interface WonWorkflowTaskTemplate {
  key: string;
  stage: WonWorkflowStage;
  title: string;
  assigneeRole: WonWorkflowAssigneeRole;
  /** Só entra quando houver compra (etapa Compra) ou só nos tipos de entrega indicados. */
  onlyWhenPurchase?: boolean;
  channels?: readonly WonWorkflowSaleChannel[];
}

const SETA: readonly WonWorkflowSaleChannel[] = ['PADRAO'];
const ML: readonly WonWorkflowSaleChannel[] = ['MERCADO_LIVRE'];
const DIST: readonly WonWorkflowSaleChannel[] = ['DISTRIBUIDOR'];
const SETA_E_ML: readonly WonWorkflowSaleChannel[] = ['PADRAO', 'MERCADO_LIVRE'];

/**
 * Tarefas automáticas por etapa (SOP 08 "Negócio Ganho → Operação" + colunas e automações do ClickUp).
 * Separação segue o recado da automação "em separação" do ClickUp (estoque, envio parcial ou
 * substituição, relação de PN/SN com acessórios, itens faltantes).
 */
export const WON_WORKFLOW_TASK_TEMPLATES: readonly WonWorkflowTaskTemplate[] = Object.freeze([
  // Contrato e documentação
  { key: 'contrato-validar', stage: 'CONTRATO', title: 'Validar contrato ou pedido de compra (versão final, empresa, prazo e valores)', assigneeRole: 'VENDEDOR' },
  { key: 'contrato-assinatura', stage: 'CONTRATO', title: 'Coletar assinatura do contrato ou aceite formal', assigneeRole: 'VENDEDOR' },
  { key: 'contrato-handoff', stage: 'CONTRATO', title: 'Conferir dados do handoff: contato, endereço de entrega, frete, condição de pagamento e prazo prometido', assigneeRole: 'VENDEDOR' },
  { key: 'distribuidor-pedido', stage: 'CONTRATO', title: 'Registrar o pedido no distribuidor (distribuidor e nº do pedido)', assigneeRole: 'OPERACAO', channels: DIST },
  // Compra e disponibilidade (só quando houver aquisição)
  { key: 'compra-fornecedor', stage: 'COMPRA', title: 'Confirmar fornecedor, custo e validade da cotação', assigneeRole: 'OPERACAO', onlyWhenPurchase: true },
  { key: 'compra-pedido', stage: 'COMPRA', title: 'Registrar pedido ao fornecedor (fornecedor e nº do pedido)', assigneeRole: 'OPERACAO', onlyWhenPurchase: true },
  { key: 'compra-chegada', stage: 'COMPRA', title: 'Acompanhar previsão de chegada e atrasos', assigneeRole: 'OPERACAO', onlyWhenPurchase: true },
  // Separação e laboratório
  { key: 'separacao-estoque', stage: 'SEPARACAO', title: 'Conferir se há em estoque todos os itens necessários para o envio', assigneeRole: 'OPERACAO', channels: SETA },
  { key: 'separacao-parcial', stage: 'SEPARACAO', title: 'Se faltar item: decidir envio parcial ou substituição e lançar os itens faltantes em "Itens pendentes"', assigneeRole: 'OPERACAO', channels: SETA },
  { key: 'separacao-separar', stage: 'SEPARACAO', title: 'Separar equipamentos e conferir quantidade e PN/modelo', assigneeRole: 'OPERACAO', channels: SETA },
  { key: 'separacao-testes', stage: 'SEPARACAO', title: 'Testar, configurar e registrar os testes realizados', assigneeRole: 'OPERACAO', channels: SETA },
  { key: 'separacao-seriais', stage: 'SEPARACAO', title: 'Registrar a relação de TODOS os itens enviados com PN e SN, incluindo acessórios', assigneeRole: 'OPERACAO', channels: SETA },
  { key: 'separacao-embalagem', stage: 'SEPARACAO', title: 'Incluir acessórios, embalar e identificar', assigneeRole: 'OPERACAO', channels: SETA },
  // Checklist da lista "Negócios Fechados - ML" (mesma ordem e responsáveis do ClickUp)
  { key: 'ml-inspecao', stage: 'SEPARACAO', title: 'Inspeção', assigneeRole: 'OPERACAO', channels: ML },
  { key: 'ml-embalo', stage: 'SEPARACAO', title: 'Embalo', assigneeRole: 'OPERACAO', channels: ML },
  { key: 'ml-nota-fiscal', stage: 'FATURAMENTO', title: 'Gerar Nota Fiscal', assigneeRole: 'FINANCEIRO', channels: ML },
  { key: 'ml-lacre', stage: 'EXPEDICAO', title: 'Lacre', assigneeRole: 'OPERACAO', channels: ML },
  { key: 'ml-etiqueta', stage: 'EXPEDICAO', title: 'Gerar Etiqueta', assigneeRole: 'FINANCEIRO', channels: ML },
  { key: 'ml-liberado', stage: 'EXPEDICAO', title: 'Liberado para Envio', assigneeRole: 'OPERACAO', channels: ML },
  // Faturamento (o ERP é a fonte oficial do registro fiscal)
  { key: 'faturamento-conferir', stage: 'FATURAMENTO', title: 'Conferir dados fiscais, natureza da operação, itens, valores e frete', assigneeRole: 'FINANCEIRO', channels: SETA },
  { key: 'faturamento-nf', stage: 'FATURAMENTO', title: 'Emitir a NF no ERP e anexar/registrar o número', assigneeRole: 'FINANCEIRO', channels: SETA },
  { key: 'distribuidor-comissao', stage: 'FATURAMENTO', title: 'Conferir e cobrar a comissão do distribuidor', assigneeRole: 'FINANCEIRO', channels: DIST },
  // Expedição
  { key: 'expedicao-envio', stage: 'EXPEDICAO', title: 'Registrar envio, frete pago por, data de coleta e quantidade enviada', assigneeRole: 'OPERACAO', channels: SETA },
  { key: 'expedicao-rastreio', stage: 'EXPEDICAO', title: 'Registrar rastreio e previsão de entrega e avisar o cliente', assigneeRole: 'OPERACAO', channels: SETA_E_ML },
  // Entrega e aceite
  { key: 'distribuidor-entrega', stage: 'ENTREGA_ACEITE', title: 'Confirmar com o distribuidor e com o cliente a entrega dos itens', assigneeRole: 'OPERACAO', channels: DIST },
  { key: 'entrega-confirmar', stage: 'ENTREGA_ACEITE', title: 'Confirmar entrega (data, recebedor, quantidade, avarias ou divergências)', assigneeRole: 'OPERACAO', channels: SETA_E_ML },
  { key: 'entrega-encerramento', stage: 'ENTREGA_ACEITE', title: 'Encerramento: itens entregues, faturamento concluído, pendências resolvidas e cliente informado', assigneeRole: 'VENDEDOR' },
]);

/** Prefixo das tarefas criadas por pendência (etapa Pendências ou campo Pendências do ClickUp). */
export const WON_WORKFLOW_PENDING_TASK_PREFIX = 'pendencia-';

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

/** Opções do campo "Solução" (dropdown do ClickUp, mesma ordem). */
export const WON_WORKFLOW_SOLUTION_OPTIONS = Object.freeze([
  'Locação de Switches',
  'Locação de Servidores',
  'Locação de Firewalls',
  'Locação de Access Point',
  'Venda de Seminovos',
  'Venda',
  'Venda de Periféricos',
] as const);

/** Campo "Pendências" do ClickUp. Qualquer valor diferente de "Não" abre a tarefa de pendências. */
export const WON_WORKFLOW_PENDING_FLAG_OPTIONS = Object.freeze(['Sim', 'Não', 'Compra de equipamentos', 'Importação'] as const);

/** Prioridade do card no ClickUp. */
export const WON_WORKFLOW_PRIORITY_OPTIONS = Object.freeze(['Urgente', 'Alta', 'Normal', 'Baixa'] as const);

/** Itens pendentes (subtarefas "ITENS PENDENTES DE ENVIO" / "DE DEVOLUÇÃO" do ClickUp). */
export const WON_WORKFLOW_PENDING_ITEM_KINDS = Object.freeze(['ENVIO', 'DEVOLUCAO'] as const);
export type WonWorkflowPendingItemKind = (typeof WON_WORKFLOW_PENDING_ITEM_KINDS)[number];
export const WON_WORKFLOW_PENDING_ITEM_KIND_LABELS: Readonly<Record<WonWorkflowPendingItemKind, string>> = Object.freeze({
  ENVIO: 'Pendente de envio',
  DEVOLUCAO: 'Pendente de devolução',
});

export interface WonWorkflowPendingItem {
  id: string;
  kind: WonWorkflowPendingItemKind;
  description: string;
  quantity: number;
  resolved: boolean;
  resolvedAt: string | null;
  resolvedBy: string | null;
  createdAt: string;
}

/** Anexos do card (campos "Nota Fiscal" e "Anexos Técnicos" do ClickUp). */
export const WON_WORKFLOW_ATTACHMENT_KINDS = Object.freeze(['NOTA_FISCAL', 'TECNICO'] as const);
export type WonWorkflowAttachmentKind = (typeof WON_WORKFLOW_ATTACHMENT_KINDS)[number];
export const WON_WORKFLOW_ATTACHMENT_KIND_LABELS: Readonly<Record<WonWorkflowAttachmentKind, string>> = Object.freeze({
  NOTA_FISCAL: 'Nota fiscal',
  TECNICO: 'Anexo técnico',
});

export interface WonWorkflowAttachment {
  /** Id do arquivo guardado (satt_...): baixado por GET /api/communications/attachments/:id. */
  id: string;
  kind: WonWorkflowAttachmentKind;
  filename: string;
  sizeBytes: number;
  addedBy: string;
  addedAt: string;
}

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
  /** Link público da proposta (/p/...) quando o negócio tem um; o link interno fica em proposalLink. */
  publicProposalLink?: string | null;
  /** "E-mail do Cliente" e "Telefone" do ClickUp (preenchidos pelo contato principal do negócio). */
  clientEmail?: string | null;
  clientPhone?: string | null;
  /** Campo "Pendências" do ClickUp. */
  pendingFlag?: string | null;
  priority?: string | null;
  /** Prazo de entrega prometido (AAAA-MM-DD). */
  dueDate?: string | null;
  pendingItems?: WonWorkflowPendingItem[];
  attachments?: WonWorkflowAttachment[];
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
  'clientEmail',
  'clientPhone',
  'pendingFlag',
  'priority',
  'dueDate',
  'pendingItems',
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

/** Tarefas que nascem com o fluxo, conforme tipo de entrega e necessidade de compra. */
export function wonWorkflowTaskTemplatesFor(opts: {
  channel: WonWorkflowSaleChannel;
  needsPurchase: boolean;
}): WonWorkflowTaskTemplate[] {
  return WON_WORKFLOW_TASK_TEMPLATES.filter((t) => {
    if (t.onlyWhenPurchase && !opts.needsPurchase) return false;
    if (t.channels && !t.channels.includes(opts.channel)) return false;
    return true;
  });
}

/** Próxima etapa da sequência (pula Compra sem aquisição e as etapas que o tipo de entrega não usa). */
export function nextWonWorkflowStage(
  stage: WonWorkflowStage,
  needsPurchase: boolean,
  channel: WonWorkflowSaleChannel = 'PADRAO'
): WonWorkflowStage | null {
  const flow = wonWorkflowFlowStagesFor({ needsPurchase, channel });
  const idx = (flow as readonly string[]).indexOf(stage);
  if (idx < 0) return null;
  return idx + 1 < flow.length ? flow[idx + 1] : 'CONCLUIDO';
}

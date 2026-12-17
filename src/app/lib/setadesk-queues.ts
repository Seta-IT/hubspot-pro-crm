/**
 * Filas de atendimento do Desk Service.
 * 17/12/2026 (pedido do Marcelo): filas do negocio da Seta. O nome da fila e o valor gravado
 * em setadesk_tickets.assignee/queue dos chamados novos. Chamados antigos guardam o nome
 * legado (NOC N1, Field Service...): nada e regravado; SETADESK_LEGACY_QUEUE_ALIASES diz em
 * que fila nova cada um aparece (exibicao e filtro).
 */

export const SETADESK_TEC_QUEUES = [
  'Suporte N1 - RMA',
  'Suporte N2',
  'Instalação e Configuração',
] as const;

export const SETADESK_FIN_QUEUES = [
  'Financeiro Geral',
  '2ª Via de Boleto',
  'Nota Fiscal',
  'Faturamento',
] as const;

export const SETADESK_TEC_DEFAULT_QUEUE = SETADESK_TEC_QUEUES[0];
export const SETADESK_FIN_DEFAULT_QUEUE = SETADESK_FIN_QUEUES[0];

/** Todas as filas oficiais (TEC e depois FIN). Nome antigo mantido por compatibilidade. */
export const SETA_NOC_QUEUES = [...SETADESK_TEC_QUEUES, ...SETADESK_FIN_QUEUES] as const;

/** Nome legado gravado em chamados antigos -> fila nova em que ele aparece. */
export const SETADESK_LEGACY_QUEUE_ALIASES: Record<string, string> = {
  'NOC N1 - Triagem & Monitoramento Zabbix': 'Suporte N1 - RMA',
  'Field Service - RMA & Substituição de Locação': 'Suporte N1 - RMA',
  'NOC N2 - Voz SIP, PABX IP & SD-WAN': 'Suporte N2',
  'NOC N3 - Engenharia Core & Entroncamento E1': 'Suporte N2',
  'Financeiro & Faturamento Telecom': 'Financeiro Geral',
};

/** Fila nova para um valor gravado (legado vira a fila nova; o resto fica como esta). */
export function canonicalQueue(queue: string | null | undefined): string {
  const q = String(queue || '').trim();
  return SETADESK_LEGACY_QUEUE_ALIASES[q] || q;
}

export type SetaDeskTicketQueueFields = {
  pipelineId?: string | null;
  assignee?: string | null;
  queue?: string | null;
};

/** Filas oficiais do pipeline (filtro, colunas, formulario). */
export function queuesForPipeline(pipelineId: string | null | undefined): string[] {
  if (pipelineId === 'pl-fin') return [...SETADESK_FIN_QUEUES];
  if (pipelineId === 'pl-tec') return [...SETADESK_TEC_QUEUES];
  return [...SETADESK_TEC_QUEUES, ...SETADESK_FIN_QUEUES];
}

/** Filas do menu lateral: as mesmas do pipeline. */
export function sidebarQueuesForPipeline(pipelineId: string | null | undefined): string[] {
  return queuesForPipeline(pipelineId);
}

/** Rotulo exibido: o proprio nome da fila (legado aparece com o nome da fila nova). */
export function setaNocQueueLabel(queue: string | null | undefined): string {
  return canonicalQueue(queue);
}

export function sidebarQueueLabel(queue: string): string {
  return setaNocQueueLabel(queue);
}

export function ticketStoredQueue(ticket: SetaDeskTicketQueueFields): string {
  return String(ticket.assignee || ticket.queue || '').trim();
}

/**
 * Fila efetiva so para exibicao e filtro: nao grava nada. Nome legado vira a fila nova.
 * Chamado FIN sem fila cai na fila padrao do pipeline financeiro.
 */
export function ticketEffectiveQueue(ticket: SetaDeskTicketQueueFields): string {
  const stored = canonicalQueue(ticketStoredQueue(ticket));
  if (stored) return stored;
  if (ticket.pipelineId === 'pl-fin') return SETADESK_FIN_DEFAULT_QUEUE;
  return '';
}

export function ticketQueueLabel(ticket: SetaDeskTicketQueueFields): string {
  return setaNocQueueLabel(ticketEffectiveQueue(ticket));
}

export function ticketMatchesQueue(ticket: SetaDeskTicketQueueFields, queueName: string): boolean {
  return ticketEffectiveQueue(ticket) === queueName;
}

/** Filas oficiais do pipeline + valores ja gravados nos chamados visiveis (legado). */
export function visibleQueuesForPipeline<T extends SetaDeskTicketQueueFields>(
  pipelineId: string | null | undefined,
  tickets: T[]
): string[] {
  const official = queuesForPipeline(pipelineId);
  const seen = new Set(official);
  const extras: string[] = [];
  for (const t of tickets) {
    const stored = canonicalQueue(ticketStoredQueue(t));
    if (stored && !seen.has(stored)) {
      seen.add(stored);
      extras.push(stored);
    }
  }
  return [...official, ...extras];
}

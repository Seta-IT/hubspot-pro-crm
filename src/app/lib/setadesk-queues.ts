/**
 * Filas de atendimento do SetaDesk.
 * O valor em SETA_NOC_QUEUES / SETADESK_FIN_DEFAULT_QUEUE e o identificador
 * gravado em setadesk_tickets.queue e nao deve ser renomeado. So o rotulo muda.
 */

export const SETA_NOC_QUEUES = [
  'NOC N1 - Triagem & Monitoramento Zabbix',
  'NOC N2 - Voz SIP, PABX IP & SD-WAN',
  'NOC N3 - Engenharia Core & Entroncamento E1',
  'Field Service - RMA & Substituição de Locação',
  'Financeiro & Faturamento Telecom',
] as const;

export const SETADESK_FIN_DEFAULT_QUEUE = 'Financeiro & Faturamento Telecom';

export const SETADESK_TEC_QUEUES = SETA_NOC_QUEUES.filter(
  (q) => q !== SETADESK_FIN_DEFAULT_QUEUE
);

export type SetaDeskTicketQueueFields = {
  pipelineId?: string | null;
  assignee?: string | null;
  queue?: string | null;
};

/** Filas oficiais do pipeline (filtro, colunas, formulario). */
export function queuesForPipeline(pipelineId: string | null | undefined): string[] {
  if (pipelineId === 'pl-fin') return [SETADESK_FIN_DEFAULT_QUEUE];
  if (pipelineId === 'pl-tec') return [...SETADESK_TEC_QUEUES];
  return [...SETADESK_TEC_QUEUES, SETADESK_FIN_DEFAULT_QUEUE];
}

/**
 * Filas do menu lateral. No TEC, mantem so N1/N2/N3 (Field Service fica no filtro).
 * No FIN, a fila padrao "Financeiro". Em Todos, as duas.
 */
export function sidebarQueuesForPipeline(pipelineId: string | null | undefined): string[] {
  if (pipelineId === 'pl-fin') return [SETADESK_FIN_DEFAULT_QUEUE];
  if (pipelineId === 'pl-tec') {
    return [SETA_NOC_QUEUES[0], SETA_NOC_QUEUES[1], SETA_NOC_QUEUES[2]];
  }
  return [SETA_NOC_QUEUES[0], SETA_NOC_QUEUES[1], SETA_NOC_QUEUES[2], SETADESK_FIN_DEFAULT_QUEUE];
}

/** Rotulo exibido. O identificador gravado nao muda. */
export function setaNocQueueLabel(queue: string | null | undefined): string {
  if (!queue) return '';
  if (queue === SETA_NOC_QUEUES[0]) return 'Suporte N1 - Triagem';
  // 16/12: "NOC" sai dos rotulos visiveis (pedido de 01/12, "remover NOC 24x7").
  if (queue === SETA_NOC_QUEUES[1]) return 'Suporte N2 - PABX/VoIP & SD-WAN';
  if (queue === SETA_NOC_QUEUES[2]) return 'Suporte N3 - Links & SD-WAN Core';
  if (queue === SETA_NOC_QUEUES[3]) return 'Field Service - RMA e troca de equipamento';
  if (queue === SETADESK_FIN_DEFAULT_QUEUE) return 'Financeiro';
  return queue;
}

export function sidebarQueueLabel(queue: string): string {
  if (queue === SETA_NOC_QUEUES[1]) return 'PABX/VoIP & SD-WAN (N2)';
  if (queue === SETA_NOC_QUEUES[2]) return 'Links & SD-WAN Core (N3)';
  return setaNocQueueLabel(queue);
}

export function ticketStoredQueue(ticket: SetaDeskTicketQueueFields): string {
  return String(ticket.assignee || ticket.queue || '').trim();
}

/**
 * Fila efetiva so para exibicao e filtro: nao grava nada.
 * Chamado FIN sem fila cai na fila padrao do pipeline financeiro.
 */
export function ticketEffectiveQueue(ticket: SetaDeskTicketQueueFields): string {
  const stored = ticketStoredQueue(ticket);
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
    const stored = ticketStoredQueue(t);
    if (stored && !seen.has(stored)) {
      seen.add(stored);
      extras.push(stored);
    }
  }
  return [...official, ...extras];
}

// Textos da Lixeira de chamados (soft delete). Centralizados para a UI e para os testes:
// o botao e a confirmacao precisam dizer, sem ambiguidade, que o chamado VAI PARA A LIXEIRA
// (nao e apagado) e que da para restaurar.
export const TICKET_TRASH_BUTTON_LABEL = 'Enviar para a lixeira';
export const TICKET_TRASH_BUTTON_TITLE = 'Enviar chamado para a lixeira (não apaga; dá para restaurar)';
export const TICKET_TRASH_SIDEBAR_LABEL = 'Lixeira de chamados';

export function ticketTrashConfirmText(ticketKey: string): string {
  return (
    `Enviar o chamado ${ticketKey} para a lixeira?\n\n` +
    'Ele some das listas, dos indicadores e do portal, mas NÃO é apagado: dá para restaurar depois em "Lixeira de chamados".\n\n' +
    'Motivo (opcional):'
  );
}

export const TICKET_TRASH_TOAST = 'Chamado enviado para a lixeira. Dá para restaurar em "Lixeira de chamados".';
export const TICKET_TRASH_EMPTY = 'A lixeira está vazia.';
export const TICKET_RESTORE_TOAST = 'Chamado restaurado da lixeira.';

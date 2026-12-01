// ============================================================================
// SetaDesk - Lixeira de chamados (soft delete). Funcoes puras, sem I/O.
// ----------------------------------------------------------------------------
// Regras (CISO 01/12/2026, pedido do Marcello):
//  - "Excluir" um chamado NUNCA apaga: marca deletedAt/deletedBy/deleteReason.
//  - Chamado na lixeira some das listas, do GET por id, dos KPIs, do SLA, do portal,
//    das integracoes e do threading de e-mail. So a Lixeira (listar/restaurar) o enxerga.
//  - Resposta por e-mail a chamado na lixeira NAO reanima o chamado e NAO vira comentario
//    nele: a mensagem e preservada em setadesk_email_messages e abre um chamado NOVO (visivel),
//    sem ligar ao chamado da lixeira.
//  - Exclusao definitiva (purge): so admin, so de chamado que ja esta na lixeira, com
//    confirmacao explicita (digitar a chave do chamado).
// ============================================================================

export const TICKET_TRASH_REASON_MAX = 500;

export function isTicketTrashed(t: { deletedAt?: string | null } | null | undefined): boolean {
  return Boolean(t && typeof t.deletedAt === 'string' && t.deletedAt.trim() !== '');
}

/** Motivo opcional: texto simples, sem caracteres de controle, ate 500 caracteres. */
export function cleanTrashReason(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const s = raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, TICKET_TRASH_REASON_MAX);
  return s || null;
}

/** Confirmacao do purge: o corpo precisa trazer a chave do chamado (TEC-12) exatamente. */
export function purgeConfirmationMatches(confirm: unknown, ticket: { key: string }): boolean {
  return typeof confirm === 'string' && confirm.trim().toUpperCase() === String(ticket.key).trim().toUpperCase();
}

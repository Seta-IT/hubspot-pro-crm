// Desk Service 18/12 (Marcelo): "Enviar E-mail ao Cliente" deve trazer os endereços do chamado.
// Para = contato do chamado + quem abriu (requesterEmail) + quem escreveu ao chamado por e-mail.
// Cc = cópias que vieram no e-mail original (ccEmails).
// As caixas da própria Seta (suporte@, financeiro@, caixas dos pipelines) nunca entram em Para.

export interface TicketRecipientSource {
  requesterEmail?: string | null;
  requesterName?: string | null;
  ccEmails?: string[] | null;
  contact?: { email?: string | null; firstName?: string | null; lastName?: string | null } | null;
  emailMessages?: Array<{ direction?: string | null; fromEmail?: string | null; fromName?: string | null }> | null;
}

export interface TicketEmailRecipients {
  to: string[];
  cc: string[];
  recipientName: string;
}

const EMAIL_RE = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;

function norm(raw: unknown): string {
  const s = String(raw ?? '').trim().toLowerCase();
  const angle = s.match(/<([^>]+)>/);
  const e = (angle ? angle[1] : s).trim();
  return EMAIL_RE.test(e) ? e : '';
}

/** Endereços do chamado para o compositor de e-mail. `ownMailboxes` = caixas da Seta (nunca destinatário). */
export function ticketEmailRecipients(
  ticket: TicketRecipientSource,
  ownMailboxes: Array<string | null | undefined> = []
): TicketEmailRecipients {
  const own = new Set(ownMailboxes.map(norm).filter(Boolean));
  const to: string[] = [];
  const seen = new Set<string>();
  const push = (list: string[], raw: unknown) => {
    const e = norm(raw);
    if (!e || own.has(e) || seen.has(e)) return;
    seen.add(e);
    list.push(e);
  };

  push(to, ticket.contact?.email);
  push(to, ticket.requesterEmail);
  for (const m of ticket.emailMessages || []) {
    if (String(m.direction || '').toUpperCase() === 'INBOUND') push(to, m.fromEmail);
  }

  const cc: string[] = [];
  for (const e of ticket.ccEmails || []) push(cc, e);

  const contactName = ticket.contact
    ? `${ticket.contact.firstName || ''} ${ticket.contact.lastName || ''}`.trim()
    : '';
  const inboundName = (ticket.emailMessages || []).find(
    (m) => String(m.direction || '').toUpperCase() === 'INBOUND' && String(m.fromName || '').trim()
  )?.fromName;
  const recipientName =
    contactName || String(ticket.requesterName || '').trim() || String(inboundName || '').trim() || 'Cliente';

  return { to, cc, recipientName };
}

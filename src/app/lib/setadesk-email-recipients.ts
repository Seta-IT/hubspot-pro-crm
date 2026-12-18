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

/** Nome de pessoa (ignora quando o campo guarda só um e-mail). */
function personName(raw: unknown): string {
  const s = String(raw ?? '').trim();
  if (!s || s.includes('@')) return '';
  return s;
}

/** rafael.dainese@2s.com.br -> "Rafael Dainese". Vazio quando a parte local não parece nome (ex.: suporte, ti01). */
export function nameFromEmail(email: string | undefined): string {
  const local = String(email || '').split('@')[0] || '';
  const parts = local.split(/[._-]+/).filter((p) => /^[a-zà-ÿ]{2,}$/i.test(p));
  if (!parts.length || parts.length !== local.split(/[._-]+/).filter(Boolean).length) return '';
  return parts.map((p) => p.charAt(0).toUpperCase() + p.slice(1).toLowerCase()).join(' ');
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
  // Chamados importados do Jira guardam o e-mail do solicitante em requesterName (requesterEmail vazio).
  push(to, ticket.requesterName);
  for (const m of ticket.emailMessages || []) {
    if (String(m.direction || '').toUpperCase() === 'INBOUND') push(to, m.fromEmail);
  }

  const cc: string[] = [];
  for (const e of ticket.ccEmails || []) push(cc, e);

  const contactName = ticket.contact
    ? `${ticket.contact.firstName || ''} ${ticket.contact.lastName || ''}`.trim()
    : '';
  const inboundName = (ticket.emailMessages || []).find(
    (m) => String(m.direction || '').toUpperCase() === 'INBOUND' && personName(m.fromName)
  )?.fromName;
  const recipientName =
    contactName ||
    personName(ticket.requesterName) ||
    personName(inboundName) ||
    nameFromEmail(to[0]) ||
    'Cliente';

  return { to, cc, recipientName };
}

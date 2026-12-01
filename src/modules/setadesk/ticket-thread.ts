// Monta o historico visivel do chamado: descricao, comentarios e e-mails,
// em ordem cronologica, so para exibicao (nao grava no banco).

export type TicketThreadDirection = 'CUSTOMER' | 'AGENT';
export type TicketThreadSource = 'DESCRIPTION' | 'COMMENT' | 'EMAIL';

export interface TicketThreadComment {
  id: string;
  author: string;
  authorRole?: 'AGENT' | 'CUSTOMER' | null;
  authorEmail?: string | null;
  isInternal?: boolean;
  body?: string | null;
  createdAt: string;
  source?: string | null;
}

export interface TicketThreadEmail {
  id: string;
  direction: 'INBOUND' | 'OUTBOUND';
  fromEmail?: string | null;
  fromName?: string | null;
  subject?: string | null;
  bodyText?: string | null;
  receivedAt?: string | null;
  sentAt?: string | null;
  createdAt?: string | null;
  kind?: string | null;
}

export interface TicketThreadInput {
  id: string;
  key?: string | null;
  description?: string | null;
  requesterName?: string | null;
  requesterEmail?: string | null;
  createdAt: string;
  channel?: string | null;
  source?: string | null;
  comments?: TicketThreadComment[] | null;
}

export interface TicketThreadItem {
  id: string;
  at: string;
  author: string;
  direction: TicketThreadDirection;
  isInternal: boolean;
  body: string;
  source: TicketThreadSource;
  subject?: string | null;
}

const OPENING_COMMENT_WINDOW_MS = 2 * 60 * 1000;

function norm(value: string | null | undefined): string {
  return String(value || '').trim();
}

function sameText(a: string, b: string): boolean {
  return norm(a).replace(/\s+/g, ' ') === norm(b).replace(/\s+/g, ' ');
}

export function buildTicketThread(
  ticket: TicketThreadInput,
  emails: TicketThreadEmail[] = []
): TicketThreadItem[] {
  const items: TicketThreadItem[] = [];
  const description = norm(ticket.description);
  const comments = Array.isArray(ticket.comments) ? [...ticket.comments] : [];
  comments.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));

  const openingAuthor = ticket.requesterName || ticket.requesterEmail || 'Solicitante';
  let usedDescription = false;

  const openingComment = comments.find((c) => {
    const at = Date.parse(c.createdAt);
    const created = Date.parse(ticket.createdAt);
    if (!Number.isFinite(at) || !Number.isFinite(created)) return false;
    return Math.abs(at - created) <= OPENING_COMMENT_WINDOW_MS;
  });

  if (openingComment) {
    const body = norm(openingComment.body) || description;
    if (body) {
      items.push({
        id: openingComment.id,
        at: openingComment.createdAt || ticket.createdAt,
        author: openingComment.author || openingAuthor,
        direction: openingComment.authorRole === 'AGENT' ? 'AGENT' : 'CUSTOMER',
        isInternal: Boolean(openingComment.isInternal) && Boolean(norm(openingComment.body)),
        body,
        source: norm(openingComment.body) ? 'COMMENT' : 'DESCRIPTION',
      });
      usedDescription = !norm(openingComment.body) && Boolean(description);
    }
  } else if (description) {
    items.push({
      id: `${ticket.id}-description`,
      at: ticket.createdAt,
      author: openingAuthor,
      direction: 'CUSTOMER',
      isInternal: false,
      body: description,
      source: 'DESCRIPTION',
    });
    usedDescription = true;
  }

  const openingId = openingComment?.id;
  for (const c of comments) {
    if (c.id === openingId) continue;
    const body = norm(c.body);
    if (!body) continue;
    if (usedDescription && description && sameText(body, description)) continue;
    items.push({
      id: c.id,
      at: c.createdAt,
      author: c.author || (c.authorRole === 'CUSTOMER' ? openingAuthor : 'Equipe'),
      direction: c.authorRole === 'CUSTOMER' ? 'CUSTOMER' : 'AGENT',
      isInternal: Boolean(c.isInternal),
      body,
      source: 'COMMENT',
    });
  }

  for (const email of emails) {
    const body = norm(email.bodyText);
    if (!body && !norm(email.subject)) continue;
    const at = email.receivedAt || email.sentAt || email.createdAt || ticket.createdAt;
    const author = email.fromName || email.fromEmail || (email.direction === 'OUTBOUND' ? 'Equipe' : openingAuthor);
    if (usedDescription && description && body && sameText(body, description)) continue;
    if (items.some((it) => it.body && body && sameText(it.body, body) && Math.abs(Date.parse(it.at) - Date.parse(at)) < 60_000)) {
      continue;
    }
    items.push({
      id: email.id,
      at,
      author,
      direction: email.direction === 'OUTBOUND' ? 'AGENT' : 'CUSTOMER',
      isInternal: false,
      body: body || norm(email.subject),
      source: 'EMAIL',
      subject: email.subject || null,
    });
  }

  items.sort((a, b) => {
    const d = String(a.at).localeCompare(String(b.at));
    return d !== 0 ? d : a.id.localeCompare(b.id);
  });
  return items;
}

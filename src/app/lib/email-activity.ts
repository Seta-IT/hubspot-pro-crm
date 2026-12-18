// ============================================================================
// STI-hub — e-mails na linha do tempo no padrão HubSpot (17/12/2026).
// Regras puras: cabeçalho "E-mail - assunto de Fulano / para Ciclano", status (Enviado,
// Recebido, Aberto), data "13 de dez. de 2026 às 09:41", leitura dos e-mails registrados
// pelo envio de proposta ("[PROPOSAL] ...", "Para: x • Protocolo: y") e o texto citado de
// Responder / Encaminhar. Sem React: testável em node.
// ============================================================================

export type ActivityEmailInfo = {
  /** Id na tabela de e-mails da caixa (crm_email_messages); só esses podem ser excluídos. */
  messageId: string | null;
  direction: 'ENVIADO' | 'RECEBIDO';
  fromName: string;
  fromAddress: string;
  to: string[];
  cc: string[];
  opens: number;
  clicks: number;
  attachmentNames: string[];
};

const MONTHS_SHORT = ['jan.', 'fev.', 'mar.', 'abr.', 'mai.', 'jun.', 'jul.', 'ago.', 'set.', 'out.', 'nov.', 'dez.'];

/** "13 de jan. de 2026 às 09:41" (horário local do navegador, como no HubSpot). */
export function formatEmailActivityDate(iso: string | null | undefined): string {
  const d = new Date(String(iso || ''));
  if (Number.isNaN(d.getTime())) return '';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${d.getDate()} de ${MONTHS_SHORT[d.getMonth()]} de ${d.getFullYear()} às ${hh}:${mm}`;
}

/** Status ao lado da bolinha: Recebido, Enviado, ou Aberto (N) quando houve leitura. */
export function emailStatusLabel(info: Pick<ActivityEmailInfo, 'direction' | 'opens' | 'clicks'>): { label: string; tone: 'sent' | 'opened' | 'received' } {
  if (info.direction === 'RECEBIDO') return { label: 'Recebido', tone: 'received' };
  if (info.clicks > 0) return { label: `Clicado (${info.clicks})`, tone: 'opened' };
  if (info.opens > 0) return { label: info.opens === 1 ? 'Aberto' : `Aberto (${info.opens} vezes)`, tone: 'opened' };
  return { label: 'Enviado', tone: 'sent' };
}

/** "Marcos Moreira <marcos@x.com>" -> { name, email }. Sem nome, o e-mail vira o nome. */
export function splitAddress(raw: string): { name: string; email: string } {
  const s = String(raw || '').trim();
  const m = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(s);
  if (m) return { name: m[1].trim() || m[2].trim(), email: m[2].trim() };
  return { name: s, email: s };
}

/** Nome curto para "para Fulano": tira o domínio quando só há e-mail. */
export function displayRecipient(raw: string): string {
  const { name, email } = splitAddress(raw);
  return name && name !== email ? name : email;
}

export function emailInitials(name: string, email = ''): string {
  const base = String(name || '').trim() || String(email || '').split('@')[0] || '?';
  const parts = base.replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
  const out = parts.length >= 2 ? `${parts[0][0]}${parts[parts.length - 1][0]}` : (parts[0] || '?').slice(0, 2);
  return out.toUpperCase();
}

function splitList(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.flatMap((x) => splitList(x));
  return String(raw ?? '')
    .split(/[;,]/)
    .map((x) => x.trim())
    .filter((x) => x.includes('@'));
}

const DOC_PREFIX = /^\[(PROPOSAL|INVOICE|CONTRACT|SERVICE_ORDER|RECEIPT|QUOTE|ORDER|NFE|NFSE|[A-Z_]{3,20})\]\s*/;
const PARA_LINE = /^Para:\s*([^\n]*?)(?:\s*\|\s*CC:\s*([^\n•]*?))?\s*(?:•\s*Protocolo:\s*[^\n]*)?\s*(?:\n|$)/;

/**
 * E-mail gravado como evento EMAIL da linha do tempo (envio de proposta do ERP, "Registrar e-mail",
 * cópia do compositor): tira o "[PROPOSAL] " do título, lê destinatários de metadata.to/cc ou da
 * primeira linha "Para: ... | CC: ... • Protocolo: ..." e devolve o corpo sem essa linha.
 */
export function parseLoggedEmailEvent(ev: { title?: string | null; body?: string | null; actor?: string | null; metadata?: Record<string, unknown> | null }): {
  subject: string;
  body: string;
  info: ActivityEmailInfo;
} {
  const subject = String(ev.title || '').replace(DOC_PREFIX, '').trim() || '(sem assunto)';
  let body = String(ev.body || '').replace(/\r\n/g, '\n');
  let to: string[] = [];
  let cc: string[] = [];
  const para = PARA_LINE.exec(body);
  if (para) {
    to = splitList(para[1]);
    cc = splitList(para[2] || '');
    body = body.slice(para[0].length).replace(/^\n+/, '');
  }
  const meta = ev.metadata && typeof ev.metadata === 'object' ? ev.metadata : null;
  if (meta) {
    const mt = splitList(meta.to);
    const mc = splitList(meta.cc);
    if (mt.length) to = mt;
    if (mc.length) cc = mc;
  }
  const fromName = String(ev.actor || '').replace(/\s*\((STI-hub Mailer|STI-hub)\)\s*$/i, '').trim();
  return {
    subject,
    body,
    info: { messageId: null, direction: 'ENVIADO', fromName, fromAddress: '', to, cc, opens: 0, clicks: 0, attachmentNames: [] },
  };
}

function normSubject(s: string): string {
  return String(s || '')
    .replace(DOC_PREFIX, '')
    .replace(/^((re|res|enc|fw|fwd|rv)\s*:\s*)+/i, '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** O compositor grava o e-mail na caixa e também um evento EMAIL: é o mesmo e-mail se o assunto bate em até 10 min. */
export function isSameSentEmail(a: { subject: string; at: string }, b: { subject: string; at: string }): boolean {
  if (normSubject(a.subject) !== normSubject(b.subject)) return false;
  const ta = new Date(a.at).getTime();
  const tb = new Date(b.at).getTime();
  if (Number.isNaN(ta) || Number.isNaN(tb)) return false;
  return Math.abs(ta - tb) <= 10 * 60_000;
}

function prefixed(prefix: 'Re' | 'Enc', subject: string): string {
  const base = String(subject || '').replace(DOC_PREFIX, '').trim();
  const re = prefix === 'Re' ? /^(re|res)\s*:/i : /^(enc|fw|fwd)\s*:/i;
  return re.test(base) ? base : `${prefix}: ${base}`;
}
export const replySubject = (s: string) => prefixed('Re', s);
export const forwardSubject = (s: string) => prefixed('Enc', s);

function esc(s: string): string {
  return String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch] || ch));
}

function bodyHtml(text: string): string {
  return esc(String(text || '').replace(/\r\n/g, '\n')).replace(/\n/g, '<br>');
}

/** Corpo inicial de Responder: linha em branco para escrever e a mensagem citada abaixo. */
export function buildReplyHtml(input: { fromName: string; fromAddress: string; at: string; body: string }): string {
  const name = input.fromName || input.fromAddress;
  const who = input.fromAddress && input.fromAddress !== name ? `${esc(name)} &lt;${esc(input.fromAddress)}&gt;` : esc(name);
  const when = formatEmailActivityDate(input.at);
  return `<p><br></p><p><br></p><p>Em ${esc(when)}, ${who} escreveu:</p><blockquote>${bodyHtml(input.body)}</blockquote>`;
}

/** Corpo inicial de Encaminhar: cabeçalho "Mensagem encaminhada" com De/Data/Assunto/Para. */
export function buildForwardHtml(input: { fromName: string; fromAddress: string; at: string; subject: string; to: string[]; body: string }): string {
  const from = input.fromAddress && input.fromAddress !== input.fromName ? `${input.fromName} <${input.fromAddress}>` : input.fromName || input.fromAddress;
  const lines = [
    '---------- Mensagem encaminhada ----------',
    `De: ${from}`,
    `Data: ${formatEmailActivityDate(input.at)}`,
    `Assunto: ${String(input.subject || '').replace(DOC_PREFIX, '')}`,
    `Para: ${input.to.join(', ')}`,
  ];
  return `<p><br></p><p><br></p><p>${lines.map(esc).join('<br>')}</p><p>${bodyHtml(input.body)}</p>`;
}

/** Para quem responder: quem enviou (e-mail recebido) ou os destinatários originais (e-mail enviado). */
export function replyRecipients(info: Pick<ActivityEmailInfo, 'direction' | 'fromAddress' | 'to'>): string[] {
  if (info.direction === 'RECEBIDO' && info.fromAddress.includes('@')) return [info.fromAddress];
  return info.to.map((t) => splitAddress(t).email).filter((e) => e.includes('@'));
}

/** to = null: usa os destinatários padrão da ficha; [] = em branco (Encaminhar). */
export type EmailDraft = { subject: string; bodyHtml: string; to: string[] | null };

/** Rascunho de Responder / Encaminhar a partir do cartão da linha do tempo. */
export function draftFromEmailActivity(
  it: { title: string; body: string; at: string; actor?: string; email?: ActivityEmailInfo },
  mode: 'reply' | 'forward'
): EmailDraft {
  const info: ActivityEmailInfo = it.email || {
    messageId: null,
    direction: 'ENVIADO',
    fromName: String(it.actor || ''),
    fromAddress: '',
    to: [],
    cc: [],
    opens: 0,
    clicks: 0,
    attachmentNames: [],
  };
  const from = { fromName: info.fromName || String(it.actor || ''), fromAddress: info.fromAddress, at: it.at };
  if (mode === 'reply') {
    const to = replyRecipients(info);
    return { subject: replySubject(it.title), bodyHtml: buildReplyHtml({ ...from, body: it.body }), to: to.length ? to : null };
  }
  return { subject: forwardSubject(it.title), bodyHtml: buildForwardHtml({ ...from, subject: it.title, to: info.to, body: it.body }), to: [] };
}

export const DELETE_EMAIL_CONFIRM = 'Excluir este e-mail da linha do tempo do STI-hub? Ele continua na sua caixa do Outlook.';

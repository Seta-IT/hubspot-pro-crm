// ============================================================================
// Desk Service - Resposta publica do atendente tambem por e-mail (16/12/2026).
// Decisao do Marcelo: a resposta "aparece em ambos" (portal e e-mail do cliente).
// Enfileira UM e-mail por comentario (dedupe AGENT_REPLY:<commentId>) na mesma outbox
// dos avisos automaticos; o envio sai no proximo ciclo da leitura das caixas.
// So com a entrada de e-mail ligada; SETADESK_AGENT_REPLY_EMAIL_ENABLED=false desliga.
// ============================================================================

import { isMailboxPermitted, isSetaDeskEmailIntakeEnabled } from './config';
import { newId, type SetaDeskEmailStore } from './store';
import { buildAgentReplyEmail } from './templates';

type Env = Record<string, string | undefined>;

export function isSetaDeskAgentReplyEmailEnabled(env: Env = process.env): boolean {
  if (!isSetaDeskEmailIntakeEnabled(env)) return false;
  const v = String(env.SETADESK_AGENT_REPLY_EMAIL_ENABLED ?? '').trim().toLowerCase();
  return !(v === '0' || v === 'false' || v === 'no' || v === 'off');
}

export interface AgentReplyEmailInput {
  ticketId: string;
  commentId: string;
  body: string;
  authorName?: string | null;
}

export type AgentReplyEmailResult =
  | { queued: true }
  | { queued: false; reason: 'DISABLED' | 'NOT_FOUND' | 'TRASHED' | 'NO_RECIPIENT' | 'NO_MAILBOX' | 'DUPLICATE' };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function enqueueAgentReplyEmail(
  store: SetaDeskEmailStore,
  input: AgentReplyEmailInput,
  opts: { env?: Env; now?: () => Date } = {}
): Promise<AgentReplyEmailResult> {
  const env = opts.env || process.env;
  if (!isSetaDeskAgentReplyEmailEnabled(env)) return { queued: false, reason: 'DISABLED' };
  const nowIso = (opts.now ? opts.now() : new Date()).toISOString();
  return store.withTx(async (tx) => {
    const t = await tx.getTicketById(input.ticketId);
    if (!t) return { queued: false, reason: 'NOT_FOUND' } as const;
    if (t.deletedAt) return { queued: false, reason: 'TRASHED' } as const;
    // Destinatario: quem abriu o chamado (e-mail/portal) ou, sem ele, o contato vinculado.
    const to = String(t.requesterEmail || (await tx.contactEmailOf(t.contactId)) || '').trim().toLowerCase();
    if (!EMAIL_RE.test(to)) return { queued: false, reason: 'NO_RECIPIENT' } as const;
    const original = await tx.originalInboundMessage(t.id);
    const pipeline = await tx.getPipelineById(t.pipelineId);
    const fromMailbox = String(original?.mailbox || pipeline?.mailbox || '').toLowerCase();
    if (!fromMailbox || !isMailboxPermitted(fromMailbox, env)) return { queued: false, reason: 'NO_MAILBOX' } as const;
    const tpl = buildAgentReplyEmail(t.key, input.body, input.authorName);
    const ok = await tx.enqueueOutbox({
      id: newId('obx'),
      ticketId: t.id,
      kind: 'AGENT_REPLY',
      dedupeKey: `AGENT_REPLY:${input.commentId}`,
      to: [to],
      cc: [],
      subject: tpl.subject,
      bodyText: tpl.bodyText,
      bodyHtml: tpl.bodyHtml,
      inReplyTo: original?.messageId || null,
      references: original ? [...original.references, original.messageId].slice(-20) : [],
      fromMailbox,
      replyToProviderMessageId: original?.providerMessageId || null,
      status: 'PENDING',
      attempts: 0,
      nextAttemptAt: nowIso,
      lastError: null,
      sentAt: null,
    });
    return ok ? ({ queued: true } as const) : ({ queued: false, reason: 'DUPLICATE' } as const);
  });
}

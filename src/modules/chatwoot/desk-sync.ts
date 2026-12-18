// ============================================================================
// STI-hub — Chatwoot + Desk Service (17/12/2026): regras da sincronia.
//
//  1. Webhook do Chatwoot só diz QUAL conversa mudou. Tudo o mais (caixa, etiquetas, contato,
//     mensagens) é lido de novo na API do Chatwoot com o token do servidor: um corpo de webhook
//     forjado não consegue inventar mensagem nem escolher fila.
//  2. Conversa sem chamado: abre chamado no pipeline/fila da regra (caixa ou etiqueta) quando o
//     modo automático está ligado e o cliente já escreveu; ou pelo botão "Abrir chamado" do painel.
//  3. Conversa com chamado: cada mensagem nova vira comentário (uma vez só; id da mensagem):
//       cliente -> resposta pública do cliente | agente -> resposta pública do agente
//       nota privada -> nota interna | atividade (atribuição, resolvida...) -> nota interna
//     Cliente escreveu com o chamado "Aguardando cliente" ou "Resolvido": volta para "Em andamento".
//  4. Chamado na lixeira ou fechado: a conversa ganha um chamado NOVO se ainda casar uma regra
//     (mesma regra da entrada de e-mail: a lixeira nunca é reaberta em silêncio).
//  5. Resposta pública do atendente no Desk vai para a conversa (uma vez por comentário); o eco
//     que o Chatwoot devolve pelo webhook é reconhecido e não vira comentário repetido.
//  6. Chamado resolvido/fechado no Desk resolve a conversa no Chatwoot. Resolver só no Chatwoot
//     não fecha o chamado (fica a nota interna da atividade).
// ============================================================================
import type { ChatwootClient, CwContact, CwConversation, CwMessage } from './client';
import { contatoCasa } from './core';
import { routeConversation, type DeskRule, type DeskTarget } from './desk-config';
import { contentHash, newDeskId, type ChatwootDeskStore, type DeskTicketLite } from './desk-store';

export interface DeskSyncDeps {
  cw: ChatwootClient;
  store: ChatwootDeskStore;
  rules: DeskRule[];
  auto: boolean;
  /** Contato/empresa do STI-hub para o contato do Chatwoot (e-mail ou telefone). */
  resolveContact?: (c: CwContact | null) => Promise<{ contactId: string | null; companyId: string | null }>;
  now?: () => Date;
}

export type DeskSyncResult =
  | { action: 'IGNORED'; reason: string }
  | { action: 'SYNCED'; ticketId: string; ticketKey: string; created: boolean; imported: number };

const WEBHOOK_EVENTS = new Set(['conversation_created', 'conversation_updated', 'conversation_status_changed', 'message_created', 'message_updated']);
const REOPEN_ON_CUSTOMER = new Set(['WAITING_CUSTOMER', 'RESOLVED']);
const ECHO_WINDOW_MS = 30 * 60_000;

function idPositivo(v: unknown): number | null {
  const n = typeof v === 'number' ? v : /^\d{1,12}$/.test(String(v ?? '')) ? Number(v) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** Evento e conversa do corpo do webhook (nada mais é usado do corpo). */
export function parseWebhookEvent(body: unknown): { event: string; conversationId: number } | null {
  const b = (body && typeof body === 'object' ? body : null) as Record<string, any> | null;
  if (!b) return null;
  const event = typeof b.event === 'string' ? b.event : '';
  if (!WEBHOOK_EVENTS.has(event)) return null;
  const conversationId = event.startsWith('message_') ? idPositivo(b.conversation?.id) : idPositivo(b.id ?? b.conversation?.id);
  return conversationId ? { event, conversationId } : null;
}

export function deskChannel(channel: string | undefined): 'WHATSAPP' | 'CHAT' | 'EMAIL' {
  const c = String(channel || '').toLowerCase();
  if (c.includes('whatsapp')) return 'WHATSAPP';
  if (c.includes('email')) return 'EMAIL';
  return 'CHAT';
}

const umaLinha = (v: string, max: number) => v.replace(/\s+/g, ' ').trim().slice(0, max);

export function assuntoDoChamado(conv: CwConversation, msgs: CwMessage[]): string {
  const primeira = [...msgs].sort((a, b) => a.id - b.id).find((m) => m.messageType === 0 && !m.privada && m.content.trim());
  const texto = primeira ? umaLinha(primeira.content, 120) : '';
  return texto || `Conversa #${conv.id} do Chatwoot`;
}

/** Texto que vai para o cliente na conversa: a resposta e quem respondeu (com o número do chamado). */
export function textoRespostaChatwoot(body: string, autor: string | null | undefined, ticketKey: string): string {
  const quem = String(autor || '').trim().split(/\s+/)[0] || 'Equipe Seta';
  return `${String(body || '').trim()}\n\n— ${quem}, Seta Telecom (chamado ${ticketKey})`;
}

/** Contato do STI-hub pelo e-mail ou pelos 8 últimos dígitos do telefone (só quando não há dúvida). */
export function resolveChatwootContactLink(
  cw: CwContact | null,
  contacts: ReadonlyArray<{ id: string; email?: unknown; phone?: unknown; normalizedPhone?: unknown; mobilePhone?: unknown; whatsapp?: unknown; companyId?: string | null }>,
  companyExists: (id: string) => boolean
): { contactId: string | null; companyId: string | null } {
  const none = { contactId: null, companyId: null };
  if (!cw) return none;
  const hits = contacts.filter((c) => contatoCasa(cw, c));
  if (!hits.length) return none;
  const empresas = [...new Set(hits.map((c) => c.companyId || null))];
  const valida = (id: string | null) => (id && companyExists(id) ? id : null);
  if (hits.length === 1) return { contactId: hits[0].id, companyId: valida(hits[0].companyId || null) };
  return empresas.length === 1 ? { contactId: null, companyId: valida(empresas[0]) } : none;
}

function precisaChamadoNovo(t: DeskTicketLite | null): boolean {
  return !t || Boolean(t.deletedAt) || t.status === 'CLOSED';
}

/** Lê a conversa no Chatwoot e sincroniza com o Desk (webhook). */
export async function handleChatwootWebhook(body: unknown, deps: DeskSyncDeps): Promise<DeskSyncResult> {
  const ev = parseWebhookEvent(body);
  if (!ev) return { action: 'IGNORED', reason: 'EVENTO' };
  const conv = await deps.cw.getConversation(ev.conversationId);
  const msgs = await deps.cw.listMessages(ev.conversationId);
  return syncConversation(conv, msgs, deps, {});
}

export async function syncConversation(
  conv: CwConversation,
  msgs: CwMessage[],
  deps: DeskSyncDeps,
  opts: { forceTarget?: DeskTarget; actor?: string }
): Promise<DeskSyncResult> {
  const now = deps.now ? deps.now() : new Date();
  const ordenadas = [...msgs].sort((a, b) => a.id - b.id);
  const clienteEscreveu = ordenadas.some((m) => m.messageType === 0 && !m.privada);
  // Contato do STI-hub só quando pode nascer chamado (fora da transação: a leitura é pesada).
  const antes = await deps.store.getLinkByConversation(conv.id);
  const pessoa =
    precisaChamadoNovo(antes ? antes.ticket : null) && deps.resolveContact
      ? await deps.resolveContact(conv.contact).catch(() => ({ contactId: null, companyId: null }))
      : { contactId: null, companyId: null };

  return deps.store.withConversation(conv.id, async (tx) => {
    const link = await tx.getLink(conv.id);
    let ticket: DeskTicketLite | null = link ? link.ticket : null;
    let created = false;

    if (precisaChamadoNovo(ticket)) {
      const target = opts.forceTarget || (deps.auto && clienteEscreveu ? routeConversation(deps.rules, conv) : null);
      if (!target) return { action: 'IGNORED', reason: link ? 'CHAMADO_FECHADO_SEM_REGRA' : 'SEM_REGRA' } as const;
      const key = await tx.nextTicketKey(target.pipelineId);
      const id = newDeskId('tkt-cw');
      const subject = assuntoDoChamado(conv, ordenadas);
      const canal = deskChannel(conv.channel);
      const quem = conv.contact?.name || conv.contact?.phone || conv.contact?.email || 'cliente';
      await tx.insertTicket({
        id,
        key,
        pipelineId: target.pipelineId,
        subject,
        description: `Aberto a partir da conversa #${conv.id} do Chatwoot (${canal === 'WHATSAPP' ? 'WhatsApp' : canal === 'EMAIL' ? 'e-mail' : 'chat'}) com ${quem}.\n\n${subject}`,
        category: target.category,
        queue: target.queue,
        channel: canal,
        requesterEmail: conv.contact?.email || null,
        requesterName: conv.contact?.name || conv.contact?.phone || null,
        contactId: pessoa.contactId,
        companyId: pessoa.companyId,
        createdAt: now.toISOString(),
      });
      await tx.setLink(conv.id, id, conv.inboxId, opts.forceTarget ? 'PAINEL' : 'AUTO');
      await tx.insertNotification('TICKET_CREATED', id, `Novo chamado ${key}`, subject, `TICKET_CREATED:${id}`);
      ticket = { id, key, status: 'OPEN', pipelineId: target.pipelineId, queue: target.queue, subject, deletedAt: null };
      created = true;
    }
    const t = ticket!;

    let imported = 0;
    let clienteNovo = false;
    const desde = new Date(now.getTime() - ECHO_WINDOW_MS).toISOString();
    for (const m of ordenadas) {
      const texto = m.content.trim() || '(mensagem sem texto: anexo ou mídia no Chatwoot)';
      const cliente = m.messageType === 0;
      const agente = m.messageType === 1;
      const atividade = m.messageType === 2;
      if (!cliente && !agente && !atividade) continue;
      if (agente && !m.privada && (await tx.isOwnEcho(conv.id, m.id, contentHash(m.content), desde))) continue;
      const autor = cliente
        ? conv.contact?.name || conv.contact?.phone || 'Cliente'
        : atividade
          ? 'Chatwoot'
          : m.senderName || (m.senderType === 'agent_bot' ? 'Robô do Chatwoot' : 'Atendente (Chatwoot)');
      const ok = await tx.insertComment({
        id: newDeskId('cm-cw'),
        ticketId: t.id,
        author: autor.slice(0, 200),
        authorEmail: cliente ? conv.contact?.email || null : m.senderEmail || null,
        authorRole: cliente ? 'CUSTOMER' : 'AGENT',
        isInternal: atividade || (agente && m.privada),
        body: atividade ? `Chatwoot: ${texto}` : texto,
        externalId: `cw:${conv.id}:${m.id}`,
        createdAt: m.createdAt > 0 ? new Date(m.createdAt * 1000).toISOString() : now.toISOString(),
      });
      if (!ok) continue;
      imported += 1;
      if (cliente && !m.privada) {
        clienteNovo = true;
        if (!created) {
          await tx.insertNotification('TICKET_CHAT_REPLY', t.id, `Mensagem do cliente em ${t.key}`, umaLinha(texto, 140), `TICKET_CHAT_REPLY:cw:${m.id}`);
        }
      }
    }
    if (clienteNovo && !created && REOPEN_ON_CUSTOMER.has(t.status)) {
      await tx.setTicketStatus(t.id, t.status, 'IN_PROGRESS', 'CHATWOOT');
    }
    if (imported) await tx.touchTicket(t.id);
    return { action: 'SYNCED', ticketId: t.id, ticketKey: t.key, created, imported } as const;
  });
}

export type PushResult =
  | { sent: true; cwMessageId: number }
  | { sent: false; reason: 'NOT_LINKED' | 'TRASHED' | 'EMPTY' | 'DUPLICATE' | 'FAILED' };

/** Resposta pública do atendente no Desk -> mensagem na conversa do Chatwoot. */
export async function pushAgentReplyToChatwoot(
  input: { ticketId: string; commentId: string; body: string; authorName?: string | null },
  deps: { cw: ChatwootClient; store: ChatwootDeskStore }
): Promise<PushResult> {
  const body = String(input.body || '').trim();
  if (!body) return { sent: false, reason: 'EMPTY' };
  const link = await deps.store.getConversationOfTicket(input.ticketId);
  if (!link) return { sent: false, reason: 'NOT_LINKED' };
  if (link.ticket.deletedAt) return { sent: false, reason: 'TRASHED' };
  const texto = textoRespostaChatwoot(body, input.authorName, link.ticket.key);
  if (!(await deps.store.claimOutbound(input.commentId, input.ticketId, link.conversationId, contentHash(texto)))) {
    return { sent: false, reason: 'DUPLICATE' };
  }
  try {
    const r = await deps.cw.sendMessage(link.conversationId, texto);
    await deps.store.completeOutbound(input.commentId, { cwMessageId: r.id || null, status: 'SENT' });
    return { sent: true, cwMessageId: r.id };
  } catch (e) {
    await deps.store.completeOutbound(input.commentId, { cwMessageId: null, status: 'FAILED', error: e instanceof Error ? e.message.slice(0, 200) : 'erro' });
    return { sent: false, reason: 'FAILED' };
  }
}

/** Chamado resolvido/fechado no Desk -> conversa resolvida no Chatwoot. */
export async function resolveChatwootConversation(
  ticketId: string,
  newStatus: string,
  deps: { cw: ChatwootClient; store: ChatwootDeskStore }
): Promise<boolean> {
  if (newStatus !== 'RESOLVED' && newStatus !== 'CLOSED') return false;
  if (!deps.cw.toggleStatus) return false;
  const link = await deps.store.getConversationOfTicket(ticketId);
  if (!link) return false;
  await deps.cw.toggleStatus(link.conversationId, 'resolved');
  return true;
}

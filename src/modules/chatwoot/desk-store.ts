// ============================================================================
// STI-hub — Chatwoot + Desk Service (17/12/2026): persistência.
// Escreve direto nas tabelas setadesk_* (como a entrada de e-mail), uma transação por evento,
// com trava por conversa (dois webhooks da mesma conversa nunca abrem dois chamados).
//   setadesk_chatwoot_links     conversa -> chamado
//   setadesk_ticket_comments    mensagem do Chatwoot = comentário (source CHATWOOT, external_id = id
//                               da mensagem; o índice único impede comentário duplicado)
//   setadesk_chatwoot_outbound  resposta do Desk enviada à conversa (para ignorar o eco do webhook)
// ============================================================================
import crypto from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { formatSetaDeskTicketKey } from '../../db/setadesk-schema';

export interface DeskTicketLite {
  id: string;
  key: string;
  status: string;
  pipelineId: string | null;
  queue: string | null;
  subject: string;
  deletedAt: string | null;
}

export interface NewChatwootTicket {
  id: string;
  key: string;
  pipelineId: string;
  subject: string;
  description: string;
  category: 'SUPPORT' | 'BILLING';
  queue: string;
  channel: 'WHATSAPP' | 'CHAT' | 'EMAIL';
  requesterEmail: string | null;
  requesterName: string | null;
  contactId: string | null;
  companyId: string | null;
  createdAt: string;
}

export interface NewChatwootComment {
  id: string;
  ticketId: string;
  author: string;
  authorEmail: string | null;
  authorRole: 'AGENT' | 'CUSTOMER';
  isInternal: boolean;
  body: string;
  /** id da mensagem no Chatwoot (dedupe). */
  externalId: string;
  createdAt: string;
}

export interface ChatwootDeskTx {
  getLink(conversationId: number): Promise<{ ticket: DeskTicketLite } | null>;
  setLink(conversationId: number, ticketId: string, inboxId: number | null, linkedBy: 'AUTO' | 'PAINEL'): Promise<void>;
  nextTicketKey(pipelineId: string): Promise<string>;
  insertTicket(t: NewChatwootTicket): Promise<void>;
  /** false = mensagem já importada. */
  insertComment(c: NewChatwootComment): Promise<boolean>;
  setTicketStatus(id: string, from: string, to: string, actor: string): Promise<void>;
  touchTicket(id: string): Promise<void>;
  insertNotification(type: string, ticketId: string, title: string, body: string, dedupeKey: string): Promise<void>;
  /** A mensagem de saída é eco de uma resposta enviada pelo Desk? (liga o id na primeira vez). */
  isOwnEcho(conversationId: number, cwMessageId: number, contentHash: string, sinceIso: string): Promise<boolean>;
}

export interface ChatwootDeskStore {
  withConversation<T>(conversationId: number, fn: (tx: ChatwootDeskTx) => Promise<T>): Promise<T>;
  getLinkByConversation(conversationId: number): Promise<{ ticket: DeskTicketLite } | null>;
  getConversationOfTicket(ticketId: string): Promise<{ conversationId: number; ticket: DeskTicketLite } | null>;
  /** Reserva o envio da resposta (um por comentário). false = já enviada/reservada. */
  claimOutbound(commentId: string, ticketId: string, conversationId: number, contentHash: string): Promise<boolean>;
  completeOutbound(commentId: string, r: { cwMessageId: number | null; status: 'SENT' | 'FAILED'; error?: string | null }): Promise<void>;
}

export const newDeskId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${crypto.randomBytes(6).toString('hex')}`;

/** Hash do texto da mensagem (só para casar o eco; espaços normalizados). */
export function contentHash(text: string): string {
  return crypto.createHash('sha256').update(String(text || '').replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 32);
}

// ---------------------------------------------------------------------------
// PostgreSQL
// ---------------------------------------------------------------------------
type Q = Pick<PoolClient, 'query'>;
const iso = (v: unknown): string | null => (v == null ? null : v instanceof Date ? v.toISOString() : String(v));

const rowToTicket = (r: Record<string, unknown>): DeskTicketLite => ({
  id: String(r.id),
  key: String(r.key),
  status: String(r.status),
  pipelineId: (r.pipeline_id as string | null) ?? null,
  queue: (r.queue as string | null) ?? null,
  subject: String(r.subject || ''),
  deletedAt: iso(r.deleted_at),
});

/** Chave da trava por conversa (namespace próprio, longe da trava das migrações). */
const lockKey = (conversationId: number) => 7_311_000_000 + (conversationId % 1_000_000_000);

async function linkOf(c: Q, conversationId: number) {
  const r = await c.query(
    `SELECT t.id, t.key, t.status, t.pipeline_id, t.queue, t.subject, t.deleted_at
       FROM setadesk_chatwoot_links l JOIN setadesk_tickets t ON t.id = l.ticket_id
      WHERE l.conversation_id = $1`,
    [conversationId]
  );
  return r.rows[0] ? { ticket: rowToTicket(r.rows[0]) } : null;
}

function makeTx(c: Q): ChatwootDeskTx {
  return {
    getLink: (id) => linkOf(c, id),
    async setLink(conversationId, ticketId, inboxId, linkedBy) {
      await c.query(
        `INSERT INTO setadesk_chatwoot_links (conversation_id, ticket_id, inbox_id, linked_by)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (conversation_id) DO UPDATE SET ticket_id = EXCLUDED.ticket_id, inbox_id = EXCLUDED.inbox_id,
           linked_by = EXCLUDED.linked_by, updated_at = NOW()`,
        [conversationId, ticketId, inboxId, linkedBy]
      );
    },
    async nextTicketKey(pipelineId) {
      const p = await c.query(`SELECT prefix, sequence_name FROM setadesk_pipelines WHERE id = $1`, [pipelineId]);
      const row = p.rows[0];
      if (!row) throw new Error('PIPELINE_NOT_FOUND');
      const seq = String(row.sequence_name || '').replace(/[^a-zA-Z0-9_]/g, '');
      if (!seq) throw new Error('SEQUENCE_INVALID');
      const r = await c.query<{ n: string }>(`SELECT nextval('${seq}')::text AS n`);
      return formatSetaDeskTicketKey(String(row.prefix).toUpperCase().replace(/-$/, ''), r.rows[0].n);
    },
    async insertTicket(t) {
      await c.query(
        `INSERT INTO setadesk_tickets
          (id, key, subject, description, category, priority, status, channel, source, pipeline_id, queue,
           requester_email, requester_name, contact_id, company_id, tags, sla_status,
           sla_first_response_due_at, sla_resolution_due_at, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,'MEDIUM','OPEN',$6,'CHATWOOT',$7,$8,$9,$10,$11,$12,$13,'ON_TRACK',$14,$15,$16,$16)`,
        [
          t.id, t.key, t.subject, t.description, t.category, t.channel, t.pipelineId, t.queue,
          t.requesterEmail ? t.requesterEmail.toLowerCase() : null, t.requesterName, t.contactId, t.companyId,
          [t.category, 'MEDIUM', 'CHATWOOT'],
          new Date(Date.parse(t.createdAt) + 4 * 3600_000).toISOString(),
          new Date(Date.parse(t.createdAt) + 24 * 3600_000).toISOString(),
          t.createdAt,
        ]
      );
    },
    async insertComment(cm) {
      const r = await c.query(
        `INSERT INTO setadesk_ticket_comments
          (id, ticket_id, author, author_email, author_role, is_internal, body, source, external_id, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'CHATWOOT',$8,$9) ON CONFLICT DO NOTHING RETURNING id`,
        [cm.id, cm.ticketId, cm.author, cm.authorEmail, cm.authorRole, cm.isInternal, cm.body, cm.externalId, cm.createdAt]
      );
      return Boolean(r.rowCount);
    },
    async setTicketStatus(id, from, to, actor) {
      const r = await c.query(`UPDATE setadesk_tickets SET status = $3, updated_at = NOW() WHERE id = $1 AND status = $2`, [id, from, to]);
      if (r.rowCount) {
        await c.query(
          `INSERT INTO setadesk_ticket_history (ticket_id, field, old_value, new_value, actor, source)
           VALUES ($1, 'status', $2::jsonb, $3::jsonb, $4, 'CHATWOOT')`,
          [id, JSON.stringify(from), JSON.stringify(to), actor]
        );
      }
    },
    async touchTicket(id) {
      await c.query(`UPDATE setadesk_tickets SET updated_at = NOW() WHERE id = $1`, [id]);
    },
    async insertNotification(type, ticketId, title, body, dedupeKey) {
      await c.query(
        `INSERT INTO setadesk_notifications (type, ticket_id, title, body, dedupe_key) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
        [type, ticketId, title, body, dedupeKey]
      );
    },
    async isOwnEcho(conversationId, cwMessageId, hash, sinceIso) {
      const known = await c.query(`SELECT 1 FROM setadesk_chatwoot_outbound WHERE cw_message_id = $1`, [cwMessageId]);
      if (known.rowCount) return true;
      // O webhook pode chegar antes de o envio devolver o id: casa pelo texto, uma vez só.
      const r = await c.query(
        `UPDATE setadesk_chatwoot_outbound SET cw_message_id = $2
          WHERE comment_id = (
            SELECT comment_id FROM setadesk_chatwoot_outbound
             WHERE conversation_id = $1 AND cw_message_id IS NULL AND content_hash = $3 AND created_at >= $4
             ORDER BY created_at ASC LIMIT 1)
          RETURNING comment_id`,
        [conversationId, cwMessageId, hash, sinceIso]
      );
      return Boolean(r.rowCount);
    },
  };
}

export function createPostgresChatwootDeskStore(pool: Pool): ChatwootDeskStore {
  return {
    async withConversation(conversationId, fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock($1)', [lockKey(conversationId)]);
        const out = await fn(makeTx(client));
        await client.query('COMMIT');
        return out;
      } catch (err) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // conexão perdida
        }
        throw err;
      } finally {
        client.release();
      }
    },
    getLinkByConversation: (id) => linkOf(pool, id),
    async getConversationOfTicket(ticketId) {
      const r = await pool.query(
        `SELECT l.conversation_id, t.id, t.key, t.status, t.pipeline_id, t.queue, t.subject, t.deleted_at
           FROM setadesk_chatwoot_links l JOIN setadesk_tickets t ON t.id = l.ticket_id
          WHERE l.ticket_id = $1 ORDER BY l.updated_at DESC LIMIT 1`,
        [ticketId]
      );
      const row = r.rows[0];
      return row ? { conversationId: Number(row.conversation_id), ticket: rowToTicket(row) } : null;
    },
    async claimOutbound(commentId, ticketId, conversationId, hash) {
      const r = await pool.query(
        `INSERT INTO setadesk_chatwoot_outbound (comment_id, ticket_id, conversation_id, content_hash)
         VALUES ($1,$2,$3,$4) ON CONFLICT (comment_id) DO NOTHING RETURNING comment_id`,
        [commentId, ticketId, conversationId, hash]
      );
      return Boolean(r.rowCount);
    },
    async completeOutbound(commentId, r) {
      // O id pode já ter sido ligado pelo eco (COALESCE); nunca sobrescreve um id gravado.
      await pool.query(
        `UPDATE setadesk_chatwoot_outbound SET cw_message_id = COALESCE(cw_message_id, $2), status = $3, last_error = $4 WHERE comment_id = $1`,
        [commentId, r.cwMessageId, r.status, r.error ?? null]
      );
    },
  };
}

// ---------------------------------------------------------------------------
// Memória (testes)
// ---------------------------------------------------------------------------
export interface MemoryDeskState {
  pipelines: Array<{ id: string; prefix: string }>;
  tickets: Array<DeskTicketLite & Partial<NewChatwootTicket>>;
  comments: NewChatwootComment[];
  links: Map<number, { ticketId: string; inboxId: number | null; linkedBy: string }>;
  outbound: Array<{ commentId: string; ticketId: string; conversationId: number; hash: string; cwMessageId: number | null; status: string; createdAt: string }>;
  notifications: Array<{ type: string; ticketId: string; dedupeKey: string }>;
  history: Array<{ ticketId: string; from: string; to: string; actor: string }>;
  seq: Map<string, number>;
}

export function createMemoryChatwootDeskStore(init?: Partial<MemoryDeskState>): ChatwootDeskStore & { state: MemoryDeskState } {
  const state: MemoryDeskState = {
    pipelines: init?.pipelines || [
      { id: 'pl-tec', prefix: 'TEC' },
      { id: 'pl-fin', prefix: 'FIN' },
    ],
    tickets: init?.tickets || [],
    comments: init?.comments || [],
    links: init?.links || new Map(),
    outbound: init?.outbound || [],
    notifications: init?.notifications || [],
    history: init?.history || [],
    seq: init?.seq || new Map(),
  };
  const ticket = (id: string) => state.tickets.find((t) => t.id === id) || null;
  const link = async (conversationId: number) => {
    const l = state.links.get(conversationId);
    const t = l ? ticket(l.ticketId) : null;
    return t ? { ticket: { ...t } } : null;
  };
  const tx: ChatwootDeskTx = {
    getLink: link,
    async setLink(conversationId, ticketId, inboxId, linkedBy) {
      state.links.set(conversationId, { ticketId, inboxId, linkedBy });
    },
    async nextTicketKey(pipelineId) {
      const p = state.pipelines.find((x) => x.id === pipelineId);
      if (!p) throw new Error('PIPELINE_NOT_FOUND');
      const n = (state.seq.get(p.prefix) || 0) + 1;
      state.seq.set(p.prefix, n);
      return `${p.prefix}-${n}`;
    },
    async insertTicket(t) {
      state.tickets.push({ ...t, status: 'OPEN', deletedAt: null });
    },
    async insertComment(cm) {
      if (state.comments.some((x) => x.externalId === cm.externalId)) return false;
      state.comments.push({ ...cm });
      return true;
    },
    async setTicketStatus(id, from, to, actor) {
      const t = ticket(id);
      if (t && t.status === from) {
        t.status = to;
        state.history.push({ ticketId: id, from, to, actor });
      }
    },
    async touchTicket() {},
    async insertNotification(type, ticketId, _t, _b, dedupeKey) {
      if (!state.notifications.some((n) => n.dedupeKey === dedupeKey)) state.notifications.push({ type, ticketId, dedupeKey });
    },
    async isOwnEcho(conversationId, cwMessageId, hash, sinceIso) {
      if (state.outbound.some((o) => o.cwMessageId === cwMessageId)) return true;
      const o = state.outbound.find((x) => x.conversationId === conversationId && x.cwMessageId === null && x.hash === hash && x.createdAt >= sinceIso);
      if (!o) return false;
      o.cwMessageId = cwMessageId;
      return true;
    },
  };
  return {
    state,
    withConversation: (_id, fn) => fn(tx),
    getLinkByConversation: link,
    async getConversationOfTicket(ticketId) {
      for (const [conversationId, l] of state.links) {
        const t = l.ticketId === ticketId ? ticket(ticketId) : null;
        if (t) return { conversationId, ticket: { ...t } };
      }
      return null;
    },
    async claimOutbound(commentId, ticketId, conversationId, hash) {
      if (state.outbound.some((o) => o.commentId === commentId)) return false;
      state.outbound.push({ commentId, ticketId, conversationId, hash, cwMessageId: null, status: 'SENDING', createdAt: new Date().toISOString() });
      return true;
    },
    async completeOutbound(commentId, r) {
      const o = state.outbound.find((x) => x.commentId === commentId);
      if (!o) return;
      if (o.cwMessageId === null) o.cwMessageId = r.cwMessageId;
      o.status = r.status;
    },
  };
}

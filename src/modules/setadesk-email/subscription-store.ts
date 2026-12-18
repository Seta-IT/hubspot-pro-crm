// ============================================================================
// SetaDesk - Assinaturas do Graph por caixa (tabela setadesk_mail_subscriptions).
// Guarda subscriptionId, validade e o "pendente" do debounce. NUNCA guarda o clientState.
// Implementacao em memoria (testes) e Postgres. Sem I/O fora do que o contrato descreve.
// ============================================================================

import type { Pool } from 'pg';

export interface MailSubscriptionRecord {
  mailbox: string;
  subscriptionId: string;
  expiresAt: string; // ISO
  notificationUrl: string;
  createdAt: string;
  renewedAt: string | null;
  lastNotificationAt: string | null;
  lastErrorCode: string | null;
  runPending: boolean;
}

export interface MailSubscriptionStore {
  getByMailbox(mailbox: string): Promise<MailSubscriptionRecord | null>;
  getBySubscriptionId(subscriptionId: string): Promise<MailSubscriptionRecord | null>;
  /** Cria ou substitui a assinatura da caixa (a anterior, se houver, deixa de valer aqui). */
  upsert(input: { mailbox: string; subscriptionId: string; expiresAt: string; notificationUrl: string }): Promise<void>;
  markRenewed(mailbox: string, expiresAt: string): Promise<void>;
  markError(mailbox: string, code: string | null): Promise<void>;
  /** Venceu ou o Graph removeu: forca recriar na proxima renovacao (nao apaga a linha). */
  expireNow(mailbox: string): Promise<void>;
  touchNotification(mailbox: string): Promise<void>;
  /** Debounce: avisa que chegou notificacao enquanto outro processamento rodava. */
  markPending(mailbox: string): Promise<void>;
  /** true se havia pendente (e limpa, atomicamente). */
  consumePending(mailbox: string): Promise<boolean>;
}

const MAILBOX_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~@-]{3,254}$/;
export function normalizeSubMailbox(mailbox: string): string {
  const m = String(mailbox || '').trim().toLowerCase();
  if (!MAILBOX_RE.test(m)) throw new Error('SUBSCRIPTION_MAILBOX_INVALID');
  return m;
}

export function createMemoryMailSubscriptionStore(now: () => Date = () => new Date()): MailSubscriptionStore & { rows: Map<string, MailSubscriptionRecord> } {
  const rows = new Map<string, MailSubscriptionRecord>();
  const iso = () => now().toISOString();
  return {
    rows,
    async getByMailbox(mailbox) {
      const r = rows.get(normalizeSubMailbox(mailbox));
      return r ? { ...r } : null;
    },
    async getBySubscriptionId(id) {
      for (const r of rows.values()) if (r.subscriptionId === id) return { ...r };
      return null;
    },
    async upsert(input) {
      const mailbox = normalizeSubMailbox(input.mailbox);
      const prev = rows.get(mailbox);
      rows.set(mailbox, {
        mailbox,
        subscriptionId: input.subscriptionId,
        expiresAt: input.expiresAt,
        notificationUrl: input.notificationUrl,
        createdAt: iso(),
        renewedAt: null,
        lastNotificationAt: prev?.lastNotificationAt ?? null,
        lastErrorCode: null,
        runPending: prev?.runPending ?? false,
      });
    },
    async markRenewed(mailbox, expiresAt) {
      const r = rows.get(normalizeSubMailbox(mailbox));
      if (r) Object.assign(r, { expiresAt, renewedAt: iso(), lastErrorCode: null });
    },
    async markError(mailbox, code) {
      const r = rows.get(normalizeSubMailbox(mailbox));
      if (r) r.lastErrorCode = code;
    },
    async expireNow(mailbox) {
      const r = rows.get(normalizeSubMailbox(mailbox));
      if (r) r.expiresAt = new Date(0).toISOString();
    },
    async touchNotification(mailbox) {
      const r = rows.get(normalizeSubMailbox(mailbox));
      if (r) r.lastNotificationAt = iso();
    },
    async markPending(mailbox) {
      const r = rows.get(normalizeSubMailbox(mailbox));
      if (r) r.runPending = true;
    },
    async consumePending(mailbox) {
      const r = rows.get(normalizeSubMailbox(mailbox));
      if (!r || !r.runPending) return false;
      r.runPending = false;
      return true;
    },
  };
}

function mapRow(r: any): MailSubscriptionRecord {
  const d = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
  return {
    mailbox: String(r.mailbox),
    subscriptionId: String(r.subscription_id),
    expiresAt: d(r.expires_at)!,
    notificationUrl: String(r.notification_url),
    createdAt: d(r.created_at)!,
    renewedAt: d(r.renewed_at),
    lastNotificationAt: d(r.last_notification_at),
    lastErrorCode: r.last_error_code ? String(r.last_error_code) : null,
    runPending: Boolean(r.run_pending),
  };
}

export function createPostgresMailSubscriptionStore(pool: Pool): MailSubscriptionStore {
  return {
    async getByMailbox(mailbox) {
      const r = await pool.query(`SELECT * FROM setadesk_mail_subscriptions WHERE mailbox = $1`, [normalizeSubMailbox(mailbox)]);
      return r.rows[0] ? mapRow(r.rows[0]) : null;
    },
    async getBySubscriptionId(id) {
      const r = await pool.query(`SELECT * FROM setadesk_mail_subscriptions WHERE subscription_id = $1 LIMIT 1`, [String(id).slice(0, 200)]);
      return r.rows[0] ? mapRow(r.rows[0]) : null;
    },
    async upsert(input) {
      await pool.query(
        `INSERT INTO setadesk_mail_subscriptions (mailbox, subscription_id, expires_at, notification_url, created_at, renewed_at, last_error_code)
         VALUES ($1, $2, $3, $4, NOW(), NULL, NULL)
         ON CONFLICT (mailbox) DO UPDATE SET
           subscription_id = EXCLUDED.subscription_id,
           expires_at = EXCLUDED.expires_at,
           notification_url = EXCLUDED.notification_url,
           created_at = NOW(), renewed_at = NULL, last_error_code = NULL`,
        [normalizeSubMailbox(input.mailbox), input.subscriptionId, input.expiresAt, input.notificationUrl]
      );
    },
    async markRenewed(mailbox, expiresAt) {
      await pool.query(
        `UPDATE setadesk_mail_subscriptions SET expires_at = $2, renewed_at = NOW(), last_error_code = NULL WHERE mailbox = $1`,
        [normalizeSubMailbox(mailbox), expiresAt]
      );
    },
    async markError(mailbox, code) {
      await pool.query(`UPDATE setadesk_mail_subscriptions SET last_error_code = $2 WHERE mailbox = $1`, [normalizeSubMailbox(mailbox), code]);
    },
    async expireNow(mailbox) {
      await pool.query(`UPDATE setadesk_mail_subscriptions SET expires_at = to_timestamp(0) WHERE mailbox = $1`, [normalizeSubMailbox(mailbox)]);
    },
    async touchNotification(mailbox) {
      await pool.query(`UPDATE setadesk_mail_subscriptions SET last_notification_at = NOW() WHERE mailbox = $1`, [normalizeSubMailbox(mailbox)]);
    },
    async markPending(mailbox) {
      await pool.query(`UPDATE setadesk_mail_subscriptions SET run_pending = TRUE WHERE mailbox = $1`, [normalizeSubMailbox(mailbox)]);
    },
    async consumePending(mailbox) {
      const r = await pool.query(
        `UPDATE setadesk_mail_subscriptions SET run_pending = FALSE WHERE mailbox = $1 AND run_pending RETURNING 1`,
        [normalizeSubMailbox(mailbox)]
      );
      return (r.rows || []).length > 0;
    },
  };
}

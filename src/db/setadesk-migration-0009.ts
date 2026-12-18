// ============================================================================
// SetaDesk 0009 - Webhook de e-mail (Graph change notifications). SQL identica a
// src/db/migrations/0009_setadesk_email_webhook.sql (sem os comentarios; tests/setadesk-email-webhook.test.ts
// garante que as duas nao divergem). Aditiva e idempotente. Aplicada pelo runner de setadesk-schema.ts.
// Renumerada de 0007 para 0008 e depois para 0009 pelo CISO (02/12: a 0008 ficou com o CRM, 0008_crm_won_workflow_and_deal_chat): 0007 e a lixeira de chamados (0007_ticket_trash).
// ============================================================================
export const SETADESK_MIGRATION_0009_EMAIL_WEBHOOK_SQL = `
CREATE TABLE IF NOT EXISTS setadesk_mail_subscriptions (
  mailbox TEXT PRIMARY KEY,
  subscription_id TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  notification_url TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  renewed_at TIMESTAMPTZ,
  last_notification_at TIMESTAMPTZ,
  last_error_code TEXT,
  run_pending BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE UNIQUE INDEX IF NOT EXISTS setadesk_mail_subscriptions_sub_uidx
  ON setadesk_mail_subscriptions (subscription_id);
`;

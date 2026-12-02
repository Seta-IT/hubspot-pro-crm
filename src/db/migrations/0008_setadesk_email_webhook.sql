-- ============================================================================
-- SetaDesk 0008 - Webhook de e-mail do Microsoft Graph (change notifications)
-- ADITIVA e IDEMPOTENTE: so cria uma tabela nova e um indice unico (IF NOT EXISTS).
-- Nao altera nem apaga dados. Nunca guarda o clientState. Reexecutar e seguro.
-- O app aplica esta migracao sozinho no primeiro uso do Postgres (setadesk-schema.ts, id
-- 0008_email_webhook), mesmo com SETADESK_EMAIL_WEBHOOK_ENABLED desligada.
-- ============================================================================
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

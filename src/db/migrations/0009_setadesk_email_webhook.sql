-- ============================================================================
-- SetaDesk 0009 - Webhook de e-mail do Microsoft Graph (change notifications)
-- ADITIVA e IDEMPOTENTE: so cria uma tabela nova e um indice unico (IF NOT EXISTS).
-- Nao altera nem apaga dados. Nunca guarda o clientState. Reexecutar e seguro.
-- CISO 10/12: o runner automatico do app (setadesk-schema.ts, id 0009_email_webhook) so a aplica com
-- SETADESK_EMAIL_WEBHOOK_ENABLED (e a entrada de e-mail) ligadas. Desligada, o app nao toca nesta tabela.
-- Aplicacao manual: npm run db:migrate:setadesk (aplica tambem as migracoes atras de flag).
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

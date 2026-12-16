-- ============================================================================
-- SetaDesk 0007 - Lixeira de chamados (soft delete)
-- ADITIVA e IDEMPOTENTE: so adiciona colunas NULLABLE (sem DEFAULT, sem reescrever a tabela)
-- e um indice parcial. Nao altera nem apaga dados. Reexecutar e seguro.
-- O app aplica esta migracao sozinho no primeiro uso do Postgres (setadesk-schema.ts, id
-- '0007_ticket_trash'); este arquivo e a mesma SQL, para revisao e aplicacao manual opcional.
-- Reversao (manual, so se necessario): DROP INDEX IF EXISTS setadesk_tickets_trash_idx;
--   ALTER TABLE setadesk_tickets DROP COLUMN IF EXISTS deleted_at, DROP COLUMN IF EXISTS deleted_by,
--   DROP COLUMN IF EXISTS delete_reason;  (perde o registro de quem/quando excluiu)
-- ============================================================================
ALTER TABLE IF EXISTS setadesk_tickets
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS deleted_by TEXT,
  ADD COLUMN IF NOT EXISTS delete_reason TEXT;
CREATE INDEX IF NOT EXISTS setadesk_tickets_trash_idx
  ON setadesk_tickets (deleted_at) WHERE deleted_at IS NOT NULL;

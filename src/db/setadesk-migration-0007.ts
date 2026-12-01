// ============================================================================
// SetaDesk 0007 - Lixeira de chamados. SQL identica a src/db/migrations/0007_setadesk_ticket_trash.sql
// (sem os comentarios; tests/setadesk-ticket-trash.test.ts garante que as duas nao divergem).
// Aditiva (colunas nullable) e idempotente. Aplicada pelo runner de setadesk-schema.ts.
// ============================================================================
export const SETADESK_MIGRATION_0007_TICKET_TRASH_SQL = `
ALTER TABLE IF EXISTS setadesk_tickets
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS deleted_by TEXT,
  ADD COLUMN IF NOT EXISTS delete_reason TEXT;
CREATE INDEX IF NOT EXISTS setadesk_tickets_trash_idx
  ON setadesk_tickets (deleted_at) WHERE deleted_at IS NOT NULL;
`;

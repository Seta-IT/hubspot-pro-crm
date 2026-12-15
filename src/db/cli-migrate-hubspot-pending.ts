// ============================================================================
// CCE-5 — Migração dedicada da fila de pendentes do HubSpot (CISO M2, 15/12/2026).
//
//   npm run db:migrate:hubspot-pending
//
// Chama SÓ ensureHubspotPendingSchema (tabela crm_hubspot_pending_companies e índices).
// Não toca no esquema base, ERP, SetaDesk, listas auxiliares, seeds, assistente nem no
// crm_state_v1 (sem loadState). Idempotente. Segredos nunca são impressos.
// ============================================================================
import { closePostgresPool, getPostgresPool, isPostgresEnabled, useDirectDatabaseUrlForMigrations, type PgQueryable } from './postgres';
import { ensureHubspotPendingSchema, hubspotPendingTableExists, HUBSPOT_PENDING_TABLE } from '../modules/data-health/hubspot-pending-store';

/** Núcleo testável: só a DDL da fila (sem nenhuma outra migração). */
export async function runHubspotPendingMigration(executor: PgQueryable, log: (m: string) => void = console.log): Promise<{ existedBefore: boolean }> {
  const existedBefore = await hubspotPendingTableExists(executor);
  await ensureHubspotPendingSchema(executor);
  log(existedBefore
    ? 'Tabela ' + HUBSPOT_PENDING_TABLE + ' já existia; índices verificados.'
    : 'Tabela ' + HUBSPOT_PENDING_TABLE + ' criada (vazia até a carga).');
  return { existedBefore };
}

async function main() {
  useDirectDatabaseUrlForMigrations();
  if (!isPostgresEnabled()) throw new Error('DATABASE_URL não configurada.');
  const pool = getPostgresPool();
  if (!pool) throw new Error('Não foi possível abrir o pool do PostgreSQL.');
  try {
    await runHubspotPendingMigration(pool as unknown as PgQueryable);
  } finally {
    await closePostgresPool();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('Falha na migração da fila de pendentes:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}

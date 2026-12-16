/**
 * CISO 14/12b (ressalva b): lixeira do conector (api_deleted_records).
 *
 * Retencao: padrao 90 dias, configuravel por INTEGRATION_DELETED_RECORDS_RETENTION_DAYS, com piso de
 * 7 e teto de 365 dias (fora da faixa => preso ao limite; valor invalido => padrao). A limpeza dos
 * vencidos e idempotente (DELETE ... WHERE deleted_at < corte) e roda no cron diario que ja existe
 * (GET /api/erp/daily-sync autenticado), sem infra nova.
 *
 * Acesso: leitura (e qualquer restauracao futura) so por SUPER_ADMIN ativo no cadastro vivo, sempre
 * por readConnectorTrash(). Hoje nao ha rota REST nem tool MCP que leia ou restaure a lixeira; o teste
 * estatico (tests/ciso-1412b-lixeira.test.ts) falha se alguem chamar listDeletedRecords fora daqui.
 */
import type { DeletedRecordSnapshot, IntegrationStore } from './store';

export const DELETED_RECORDS_RETENTION_ENV = 'INTEGRATION_DELETED_RECORDS_RETENTION_DAYS';
export const DELETED_RECORDS_RETENTION_DEFAULT_DAYS = 90;
export const DELETED_RECORDS_RETENTION_MIN_DAYS = 7;
export const DELETED_RECORDS_RETENTION_MAX_DAYS = 365;

export function deletedRecordsRetentionDays(env: NodeJS.ProcessEnv = process.env): number {
  const raw = String(env[DELETED_RECORDS_RETENTION_ENV] ?? '').trim();
  if (!/^\d{1,6}$/.test(raw)) return DELETED_RECORDS_RETENTION_DEFAULT_DAYS;
  const n = Number(raw);
  return Math.min(DELETED_RECORDS_RETENTION_MAX_DAYS, Math.max(DELETED_RECORDS_RETENTION_MIN_DAYS, n));
}

export function deletedRecordsCutoff(now: Date, days: number): string {
  return new Date(now.getTime() - days * 86_400_000).toISOString();
}

export type TrashPurgeResult =
  | { status: 'OK'; purged: number; retentionDays: number; cutoff: string }
  | { status: 'MIGRATION_REQUIRED' | 'STORE_UNAVAILABLE' | 'ERROR'; purged: 0; retentionDays: number; cutoff: string };

/** Limpeza idempotente dos registros vencidos. Nunca lanca (o cron segue). */
export async function purgeExpiredDeletedRecords(
  store: IntegrationStore | null | undefined,
  opts: { now?: Date; env?: NodeJS.ProcessEnv } = {}
): Promise<TrashPurgeResult> {
  const retentionDays = deletedRecordsRetentionDays(opts.env);
  const cutoff = deletedRecordsCutoff(opts.now ?? new Date(), retentionDays);
  if (!store) return { status: 'STORE_UNAVAILABLE', purged: 0, retentionDays, cutoff };
  try {
    if (!(await store.manualMigrationReady())) return { status: 'MIGRATION_REQUIRED', purged: 0, retentionDays, cutoff };
    const purged = await store.purgeDeletedRecordsBefore(cutoff);
    return { status: 'OK', purged, retentionDays, cutoff };
  } catch {
    return { status: 'ERROR', purged: 0, retentionDays, cutoff };
  }
}

export class TrashAccessDeniedError extends Error {
  readonly status = 403;
  readonly code = 'TRASH_SUPER_ADMIN_ONLY';
  constructor() {
    super('Somente SUPER_ADMIN le ou restaura a lixeira do conector.');
  }
}

export interface TrashActor {
  id: string;
  roleId?: string | null;
  active?: boolean | null;
}

/** Fail-closed: sem ator, inativo ou papel diferente de SUPER_ADMIN => 403. */
export function assertTrashAccess(actor: TrashActor | null | undefined): asserts actor is TrashActor {
  if (!actor || !actor.id || actor.active !== true || actor.roleId !== 'SUPER_ADMIN') throw new TrashAccessDeniedError();
}

/** Unico ponto de leitura da lixeira (connector ou API): ator = cadastro VIVO do usuario. */
export async function readConnectorTrash(
  store: IntegrationStore,
  actor: TrashActor | null | undefined,
  filter: { entity?: string; recordId?: string } = {}
): Promise<DeletedRecordSnapshot[]> {
  assertTrashAccess(actor);
  return store.listDeletedRecords(filter.entity, filter.recordId);
}

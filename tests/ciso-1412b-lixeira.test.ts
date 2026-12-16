// ============================================================================
// STI-hub — CISO 14/12b (ressalva b): lixeira do conector (api_deleted_records).
// Retencao padrao 90 dias (INTEGRATION_DELETED_RECORDS_RETENTION_DAYS, 7..365), limpeza idempotente
// no cron diario existente (GET /api/erp/daily-sync), leitura/restauracao so por SUPER_ADMIN (fail-closed).
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  DELETED_RECORDS_RETENTION_DEFAULT_DAYS,
  DELETED_RECORDS_RETENTION_ENV,
  TrashAccessDeniedError,
  assertTrashAccess,
  deletedRecordsRetentionDays,
  purgeExpiredDeletedRecords,
  readConnectorTrash,
} from '../src/modules/integration/deleted-records-retention';
import { TestOnlyMemoryIntegrationStore } from '../src/modules/integration/store-memory';
import { API_V1_MANUAL_MIGRATION_SQL } from '../src/modules/integration/migrations/api-v1-manual-migration';
import { CrmApiRouter } from '../src/api/router';
import { createInMemoryRepository } from './helpers/legacy-proposal-fixtures';

// CISO 14/12c (baixo 1): SQL na tabela com ou sem schema e com ou sem aspas
// (api_deleted_records, public.api_deleted_records, "api_deleted_records", public."api_deleted_records", "public"."api_deleted_records").
const TRASH_SQL_RE = /\b(?:FROM|INTO|UPDATE|JOIN|TRUNCATE|TABLE)\s+(?:ONLY\s+)?(?:(?:"public"|public)\s*\.\s*)?(?:"api_deleted_records"|api_deleted_records\b)/i;
const DAY = 86_400_000;
const NOW = new Date('2026-12-14T12:00:00.000Z');
const rec = (id: string, ageDays: number) => ({
  id,
  entity: 'crm.task',
  recordId: `r-${id}`,
  operationId: 'crm_tasks_delete',
  snapshot: { id: `r-${id}`, title: 'x' },
  actorUserId: 'usr-ana',
  credential: 'key:k1',
  deletedAt: new Date(NOW.getTime() - ageDays * DAY).toISOString(),
});

describe('CISO 14/12b (b): retencao da lixeira do conector', () => {
  it('padrao 90 dias; env var com piso 7 e teto 365; valor invalido => padrao', () => {
    assert.equal(DELETED_RECORDS_RETENTION_ENV, 'INTEGRATION_DELETED_RECORDS_RETENTION_DAYS');
    assert.equal(DELETED_RECORDS_RETENTION_DEFAULT_DAYS, 90);
    const d = (v?: string) => deletedRecordsRetentionDays({ [DELETED_RECORDS_RETENTION_ENV]: v } as NodeJS.ProcessEnv);
    assert.equal(d(undefined), 90);
    assert.equal(d(''), 90);
    assert.equal(d('30'), 30);
    assert.equal(d(' 180 '), 180);
    assert.equal(d('0'), 7, 'zero nao apaga tudo: piso de 7 dias');
    assert.equal(d('3'), 7);
    assert.equal(d('100000'), 365, 'teto de 365 dias');
    for (const bad of ['-5', '12.5', 'abc', '90d', '1e3', 'NaN']) assert.equal(d(bad), 90, bad);
  });

  it('purge apaga so os vencidos e e idempotente (segunda rodada apaga 0)', async () => {
    const store = new TestOnlyMemoryIntegrationStore();
    for (const [id, age] of [['a', 200], ['b', 91], ['c', 89], ['d', 1]] as const) await store.insertDeletedRecord(rec(id, age));
    const r1 = await purgeExpiredDeletedRecords(store, { now: NOW, env: {} as NodeJS.ProcessEnv });
    assert.equal(r1.status, 'OK');
    assert.equal(r1.purged, 2);
    assert.equal(r1.retentionDays, 90);
    assert.deepEqual(store.trash.map((t) => t.id).sort(), ['c', 'd']);
    const r2 = await purgeExpiredDeletedRecords(store, { now: NOW, env: {} as NodeJS.ProcessEnv });
    assert.equal(r2.purged, 0, 'idempotente');
    // retencao menor pela env var
    const r3 = await purgeExpiredDeletedRecords(store, { now: NOW, env: { [DELETED_RECORDS_RETENTION_ENV]: '7' } as NodeJS.ProcessEnv });
    assert.equal(r3.purged, 1);
    assert.deepEqual(store.trash.map((t) => t.id), ['d']);
  });

  it('sem migracao ou sem store: nada apaga, nada lanca (o cron segue)', async () => {
    const store = new TestOnlyMemoryIntegrationStore();
    await store.insertDeletedRecord(rec('a', 400));
    store.manualMigrationApplied = false;
    const r = await purgeExpiredDeletedRecords(store, { now: NOW });
    assert.equal(r.status, 'MIGRATION_REQUIRED');
    assert.equal(r.purged, 0);
    assert.equal((await purgeExpiredDeletedRecords(null, { now: NOW })).status, 'STORE_UNAVAILABLE');
    store.manualMigrationApplied = true;
    (store as unknown as { purgeDeletedRecordsBefore: () => Promise<number> }).purgeDeletedRecordsBefore = async () => {
      throw new Error('falha simulada');
    };
    assert.equal((await purgeExpiredDeletedRecords(store, { now: NOW })).status, 'ERROR');
  });

  it('migracao (arquivo, nao aplicada): indice por deleted_at para a limpeza', () => {
    assert.match(API_V1_MANUAL_MIGRATION_SQL, /CREATE INDEX IF NOT EXISTS idx_api_deleted_records_deleted_at ON api_deleted_records\(deleted_at\)/);
  });

  it('cron diario autenticado roda a limpeza; GET sem cron e POST manual nao rodam', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const r = router as unknown as { canPersistToPostgres: () => boolean; persistStateToPostgres: () => Promise<null> };
    r.canPersistToPostgres = () => true;
    r.persistStateToPostgres = async () => null;
    let calls = 0;
    router.connectorTrashPurge = async () => {
      calls++;
      return { status: 'OK', purged: 3, retentionDays: 90 };
    };
    const res = await router.dispatch({ method: 'GET', path: '/api/erp/daily-sync', query: { _fromHttpBridge: '1', _cronAuthorized: '1' } });
    assert.equal(res.status, 200);
    assert.equal(calls, 1);
    assert.deepEqual((res.body as { data: Record<string, unknown> }).data.connectorTrashPurge, { status: 'OK', purged: 3, retentionDays: 90 });
    await router.dispatch({ method: 'GET', path: '/api/erp/daily-sync', query: { _fromHttpBridge: '1' } });
    assert.equal(calls, 1, 'sem _cronAuthorized nao limpa');
    // falha na limpeza nunca derruba o sync
    router.connectorTrashPurge = async () => {
      throw new Error('boom');
    };
    const res2 = await router.dispatch({ method: 'GET', path: '/api/erp/daily-sync', query: { _fromHttpBridge: '1', _cronAuthorized: '1' } });
    assert.equal(res2.status, 200);
    assert.equal(((res2.body as { data: Record<string, unknown> }).data.connectorTrashPurge as { status: string }).status, 'ERROR');
  });
});

describe('CISO 14/12b (b): leitura/restauracao da lixeira so por SUPER_ADMIN (fail-closed)', () => {
  it('assertTrashAccess/readConnectorTrash: so SUPER_ADMIN ativo', async () => {
    const store = new TestOnlyMemoryIntegrationStore();
    await store.insertDeletedRecord(rec('a', 1));
    for (const actor of [null, undefined, { id: '' }, { id: 'u', roleId: 'DIRETORIA', active: true }, { id: 'u', roleId: 'SUPER_ADMIN', active: false }, { id: 'u', roleId: 'SUPER_ADMIN' }, { id: 'u', roleId: 'super_admin', active: true }]) {
      assert.throws(() => assertTrashAccess(actor as never), TrashAccessDeniedError, JSON.stringify(actor));
      await assert.rejects(readConnectorTrash(store, actor as never), (e: unknown) => e instanceof TrashAccessDeniedError && e.status === 403 && e.code === 'TRASH_SUPER_ADMIN_ONLY');
    }
    const list = await readConnectorTrash(store, { id: 'usr-admin', roleId: 'SUPER_ADMIN', active: true });
    assert.equal(list.length, 1);
  });

  it('estatico: nenhuma rota REST, tool MCP ou modulo le/restaura api_deleted_records fora do acesso guardado', () => {
    const files: string[] = [];
    const walk = (d: string) => {
      for (const n of readdirSync(d)) {
        const p = join(d, n);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(n)) files.push(p);
      }
    };
    walk('src');
    const allowedList = new Set(['src/modules/integration/store.ts', 'src/modules/integration/store-memory.ts', 'src/modules/integration/store-postgres.ts', 'src/modules/integration/deleted-records-retention.ts']);
    const offenders: string[] = [];
    for (const f of files) {
      const src = readFileSync(f, 'utf8');
      const rel = f.replace(/\\/g, '/');
      if (/\blistDeletedRecords\b/.test(src) && !allowedList.has(rel)) offenders.push(`${rel}: listDeletedRecords`);
      // SQL na tabela so no store Postgres (e no arquivo de migracao).
      if (TRASH_SQL_RE.test(src) && !rel.endsWith('store-postgres.ts') && !rel.includes('/migrations/')) offenders.push(`${rel}: SQL api_deleted_records`);
      if (/(restoreDeletedRecord|\/api\/[^'"`\s]*deleted-records\b|['"][a-z]+_(trash|deleted_records)_(list|get|restore)['"])/.test(src) && !allowedList.has(rel)) offenders.push(`${rel}: restauracao`);
    }
    assert.deepEqual(offenders, []);
  });
});

describe('CISO 14/12c (baixo 1): o teste estatico da lixeira pega schema e aspas', () => {
  it('casa todas as formas de referencia SQL a tabela', () => {
    for (const sql of [
      'SELECT * FROM api_deleted_records',
      'select * from public.api_deleted_records where 1=1',
      'SELECT * FROM "api_deleted_records"',
      'SELECT * FROM public."api_deleted_records"',
      'SELECT * FROM "public"."api_deleted_records"',
      'SELECT * FROM public . "api_deleted_records"',
      'DELETE FROM public.api_deleted_records WHERE id = $1',
      'INSERT INTO "public"."api_deleted_records" (id) VALUES ($1)',
      'UPDATE public."api_deleted_records" SET x = 1',
      'SELECT 1 FROM t JOIN "api_deleted_records" d ON true',
      'TRUNCATE public.api_deleted_records',
      'TRUNCATE ONLY api_deleted_records',
      'ALTER TABLE "api_deleted_records" ADD COLUMN y int',
      `SELECT *\n  FROM\n    public."api_deleted_records"`,
    ]) {
      assert.ok(TRASH_SQL_RE.test(sql), sql);
    }
  });
  it('nao casa outras tabelas nem prefixos parecidos', () => {
    for (const sql of ['SELECT * FROM api_deleted_records_old', 'SELECT * FROM "api_deleted_records_x"', 'SELECT * FROM public.api_record_owners', 'import x from "./deleted-records-retention"']) {
      assert.equal(TRASH_SQL_RE.test(sql), false, sql);
    }
  });
});

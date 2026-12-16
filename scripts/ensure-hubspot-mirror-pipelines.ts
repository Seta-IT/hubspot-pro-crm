/**
 * Garante os 2 funis espelho do HubSpot ('Vendas' = pipe-hubspot-vendas e
 * 'Locações Serviços' = pipe-hubspot-locacoes-servicos) direto no banco:
 *   - crm_kv_store['crm_state_v1'].pipelines  (fonte que o app de produção lê a cada requisição)
 *   - crm_pipelines                          (espelho relacional para SQL/BI)
 * Idempotente: se os funis já existem e estão completos, não grava nada.
 * Nunca apaga, renomeia ou altera os funis existentes; só ACRESCENTA os espelho que faltarem
 * (e completa hubspotPipelineId/hubspotStageId ausentes ou etapas ausentes nos próprios espelho).
 *
 * Uso (DRY-RUN por padrão; só grava com --apply):
 *   DATABASE_URL=postgres://... node scripts/ensure-hubspot-mirror-pipelines.ts --dry-run
 *   DATABASE_URL=postgres://... node scripts/ensure-hubspot-mirror-pipelines.ts --apply [--backup-dir <dir>] [--expect-branch <br-...>]
 *   (alternativa: --uri-file <arquivo json {"uri": "..."}>)
 *
 * --apply: backup das linhas afetadas (crm_state_v1 inteiro + linhas de crm_pipelines) em --backup-dir
 * (padrão ./backup-funis-espelho-<timestamp>) ANTES de gravar; gravação numa transação com
 * SELECT ... FOR UPDATE e CAS por md5 do payload (se o estado mudar no meio, ROLLBACK).
 * --expect-branch: aborta se current_setting('neon.branch_id') for diferente.
 * Segredos nunca são impressos.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { cliPgPoolOptions } from '../src/db/pg-tls';
import { buildHubspotMirrorPipelines, ensureHubspotMirrorPipelines } from '../src/modules/deals/hubspot-mirror-pipelines';
import type { Pipeline } from '../src/db/types';

const argv = process.argv.slice(2);
const arg = (k: string): string | undefined => {
  const i = argv.indexOf(k);
  return i >= 0 ? argv[i + 1] : undefined;
};
const APPLY = argv.includes('--apply') && !argv.includes('--dry-run');
const EXPECT_BRANCH = arg('--expect-branch');
const BACKUP_DIR =
  arg('--backup-dir') || path.resolve(`backup-funis-espelho-${new Date().toISOString().replace(/[:.]/g, '-')}`);
const MIRROR_IDS = buildHubspotMirrorPipelines().map((p) => p.id);

function readUri(): string {
  const f = arg('--uri-file');
  if (f) return String(JSON.parse(fs.readFileSync(f, 'utf8')).uri || '');
  return String(process.env.DATABASE_URL || '');
}

type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }> };
type Client = Queryable & { release: () => void };
type PoolLike = { connect: () => Promise<Client>; end: () => Promise<void> };

async function openPool(): Promise<PoolLike> {
  const uri = readUri();
  if (!uri) throw new Error('Informe DATABASE_URL ou --uri-file.');
  if (process.env.ENSURE_PIPELINES_DRIVER === 'neon-serverless') {
    // Só para ambientes onde a porta 5432 não responde (ex.: sandbox); usa WebSocket/443.
    const neon: any = await import(process.env.ENSURE_PIPELINES_NEON_MODULE || '@neondatabase/serverless');
    const ws: any = await import(process.env.ENSURE_PIPELINES_WS_MODULE || 'ws');
    neon.neonConfig.webSocketConstructor = ws.default || ws;
    return new neon.Pool({ connectionString: uri, max: 1 });
  }
  const pg: any = await import('pg');
  const Pool = pg.default?.Pool || pg.Pool;
  return new Pool(cliPgPoolOptions(uri));
}

const rowHash = (row: unknown) => crypto.createHash('sha1').update(JSON.stringify(row)).digest('hex');
const summary = (ps: Pipeline[]) => ps.map((p) => ({ id: p.id, name: p.name, stages: (p.stages || []).length }));
const others = (ps: Pipeline[]) => JSON.stringify(ps.filter((p) => !MIRROR_IDS.includes(p.id)));

async function main() {
  const pool = await openPool();
  const c = await pool.connect();
  let inTx = false;
  try {
    const branch = (await c.query("select current_setting('neon.branch_id', true) b")).rows[0]?.b ?? null;
    if (EXPECT_BRANCH && branch !== EXPECT_BRANCH) {
      throw new Error(`branch ${branch} != --expect-branch ${EXPECT_BRANCH}; nada feito`);
    }

    await c.query(APPLY ? 'BEGIN' : 'BEGIN READ ONLY');
    inTx = true;

    const r = await c.query(
      `SELECT payload::text AS p, md5(payload::text) AS m, updated_at::text AS t FROM crm_kv_store WHERE key = 'crm_state_v1'${
        APPLY ? ' FOR UPDATE' : ''
      }`
    );
    if (!r.rows.length) throw new Error('crm_state_v1 inexistente; nada feito');
    const payload = JSON.parse(r.rows[0].p);
    const pipelinesBefore: Pipeline[] = Array.isArray(payload.pipelines) ? payload.pipelines : [];
    const othersBefore = others(pipelinesBefore);

    const nextPipelines: Pipeline[] = JSON.parse(JSON.stringify(pipelinesBefore));
    const kvChanged = ensureHubspotMirrorPipelines({ pipelines: nextPipelines });
    if (othersBefore !== others(nextPipelines)) throw new Error('Os funis existentes mudariam; abortado.');

    // Espelho relacional crm_pipelines
    const mirrorRows = (await c.query(`SELECT id, data FROM crm_pipelines WHERE id = ANY($1::text[])`, [MIRROR_IDS])).rows;
    const mirrorById = new Map<string, any>(mirrorRows.map((x) => [x.id, x.data]));
    const mirrorUpserts: Pipeline[] = [];
    for (const id of MIRROR_IDS) {
      const want = nextPipelines.find((p) => p.id === id)!;
      const have = mirrorById.get(id);
      if (!have) {
        mirrorUpserts.push(want);
        continue;
      }
      // Só este espelho na lista durante o ensure: rode numa cópia que contenha os dois ids,
      // senão o ensure acrescentaria o outro espelho e marcaria mudança falsa.
      const fixed: Pipeline[] = [JSON.parse(JSON.stringify(have)), ...buildHubspotMirrorPipelines().filter((p) => p.id !== id)];
      if (ensureHubspotMirrorPipelines({ pipelines: fixed })) {
        const f = fixed.find((p) => p.id === id);
        if (f) mirrorUpserts.push(f);
      }
    }

    const report: Record<string, unknown> = {
      mode: APPLY ? 'APPLY' : 'DRY-RUN',
      branch,
      stateUpdatedAt: r.rows[0].t,
      pipelinesBefore: summary(pipelinesBefore),
      kvChanged,
      crmPipelinesUpserts: mirrorUpserts.map((p) => p.id),
      pipelinesAfter: summary(nextPipelines),
    };

    if (!APPLY || (!kvChanged && mirrorUpserts.length === 0)) {
      await c.query('ROLLBACK');
      inTx = false;
      report.written = false;
      if (APPLY) report.note = 'Nada a fazer (idempotente).';
      console.log(JSON.stringify(report, null, 2));
      return;
    }

    // Backup das linhas afetadas antes de gravar
    fs.mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o700 });
    const allMirror = (await c.query(`SELECT * FROM crm_pipelines ORDER BY id`)).rows;
    const backupFile = path.join(BACKUP_DIR, 'crm_state_v1-e-crm_pipelines.json');
    fs.writeFileSync(
      backupFile,
      JSON.stringify(
        {
          branch,
          takenAt: new Date().toISOString(),
          kvUpdatedAt: r.rows[0].t,
          kvMd5: r.rows[0].m,
          crm_state_v1: payload,
          crm_pipelines: allMirror,
        },
        null,
        2
      ),
      { mode: 0o600 }
    );
    report.backup = backupFile;

    if (kvChanged) {
      payload.pipelines = nextPipelines;
      const upd = await c.query(
        `UPDATE crm_kv_store SET payload = $1::jsonb, updated_at = NOW() WHERE key = 'crm_state_v1' AND md5(payload::text) = $2`,
        [JSON.stringify(payload), r.rows[0].m]
      );
      if (upd.rowCount !== 1) throw new Error('CAS md5 falhou: o crm_state_v1 mudou durante a execução (nada gravado).');
    }
    for (const p of mirrorUpserts) {
      await c.query(
        `INSERT INTO crm_pipelines (id, name, is_default, currency, data, updated_at, row_hash)
         VALUES ($1, $2, $3, $4, $5::jsonb, NOW(), $6)
         ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, is_default = EXCLUDED.is_default, currency = EXCLUDED.currency,
           data = EXCLUDED.data, updated_at = EXCLUDED.updated_at, row_hash = EXCLUDED.row_hash`,
        [p.id, p.name, Boolean(p.isDefault), p.currency || 'BRL', JSON.stringify(p), rowHash(p)]
      );
    }

    // Verificação dentro da transação
    const chk = await c.query(`SELECT payload->'pipelines' AS pl FROM crm_kv_store WHERE key = 'crm_state_v1'`);
    const after: Pipeline[] = chk.rows[0].pl;
    for (const id of MIRROR_IDS) if (!after.some((p) => p.id === id)) throw new Error(`funil ${id} ausente após gravação; ROLLBACK`);
    if (others(after) !== othersBefore) throw new Error('funis existentes divergiram; ROLLBACK');
    const mchk = await c.query(`SELECT id FROM crm_pipelines WHERE id = ANY($1::text[])`, [MIRROR_IDS]);
    if (mchk.rows.length !== MIRROR_IDS.length) throw new Error('crm_pipelines sem os funis espelho; ROLLBACK');

    await c.query('COMMIT');
    inTx = false;
    report.written = true;
    report.pipelinesAfter = summary(after);
    console.log(JSON.stringify(report, null, 2));
  } catch (err) {
    if (inTx) {
      try {
        await c.query('ROLLBACK');
      } catch {
        /* ignore */
      }
    }
    throw err;
  } finally {
    c.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error('[ensure-hubspot-mirror-pipelines] erro:', err instanceof Error ? err.message : err);
  process.exit(1);
});

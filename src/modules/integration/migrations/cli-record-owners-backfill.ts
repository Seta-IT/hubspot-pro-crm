// CLI da carga inicial de donos (CISO 26/11). Padrao: DRY-RUN (nada gravado).
//   npm run api-v1:backfill-owners                      # dry-run + relatorio
//   npm run api-v1:backfill-owners -- --apply           # grava (so insere; idempotente)
//   --out <dir>   pasta do relatorio (padrao ./backups/api-v1-owners-<data>)
// Exige a migracao manual (db:migrate:api-v1) aplicada. Producao (pelo ambiente OU pelo banco de destino,
// ver production-guard.ts) recusa sem --allow-production.
// Conexao: DATABASE_URL (nunca impressa). Rode primeiro num branch do Neon.
import { cliPgPoolOptions } from '../../../db/pg-tls';
import path from 'node:path';
import { inspectApiV1ManualMigration } from './api-v1-manual-migration';
import { assertBackfillProductionAllowed } from './production-guard';
import { ensurePrivateReportDir, writePrivateReportFile } from './private-report-files';
import { applyRecordOwnerBackfill, loadExistingOwners, planRecordOwnerBackfill } from './record-owners-backfill';

const argv = process.argv.slice(2);
const has = (k: string) => argv.includes(k);
const arg = (k: string) => {
  const i = argv.indexOf(k);
  return i >= 0 ? argv[i + 1] : undefined;
};

async function main() {
  const apply = has('--apply');
  const conn = process.env.DATABASE_URL || process.env.DATABASE_POSTGRES_URL;
  if (!conn) throw new Error('DATABASE_URL ausente');
  // CISO 14/12 (c): producao pelo AMBIENTE (NODE_ENV/Vercel/Cloud Run) OU pelo BANCO de destino; ambos exigem --allow-production.
  const prod = assertBackfillProductionAllowed(argv, process.env, conn);
  if (prod.production) console.error(`[api-v1 backfill-owners] PRODUCAO com --allow-production: ${[...prod.byEnvironment, ...prod.byDatabase].join('; ')}`);
  const out = path.resolve(arg('--out') || `./backups/api-v1-owners-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  // CISO 14/12b (c): pasta 0o700 (se criada agora) e arquivos 0o600, inclusive se ja existirem.
  ensurePrivateReportDir(out);
  const { Pool } = await import('pg');
  // CISO 14/12 (d): TLS verificado (verificacao de certificado sempre ligada); config insegura => erro antes de conectar.
  const pool = new Pool(cliPgPoolOptions(conn, { max: 1 }));
  const client = await pool.connect();
  try {
    const mig = await inspectApiV1ManualMigration(client as never);
    if (mig.missing.length) throw new Error(`migracao manual pendente (${mig.missing.join(', ')}): rode db:migrate:api-v1 -- --apply antes`);
    await client.query('BEGIN');
    const kv = await client.query(`SELECT payload FROM crm_kv_store WHERE key = 'crm_state_v1'`);
    const state = (kv.rows[0]?.payload || {}) as any;
    const erp = state.erp || {};
    const storage = (erp.storage || {}) as Record<string, string>;
    const proposals =
      erp.proposalsStorage === 'table' ? (await client.query(`SELECT data FROM erp_proposals`)).rows.map((r: any) => r.data) : erp.proposals || [];
    const serviceOrders =
      storage.serviceOrders === 'table' ? (await client.query(`SELECT data FROM erp_service_orders`)).rows.map((r: any) => r.data) : erp.serviceOrders || [];
    const plan = planRecordOwnerBackfill(
      {
        users: (state.rbac?.users || []) as never,
        proposals,
        contracts: erp.rentalContracts || [],
        serviceOrders,
        salesOrders: erp.salesOrders || [],
        tasks: state.tasks || [],
      },
      await loadExistingOwners(client as never)
    );
    let result: unknown = { modo: 'dry-run', gravado: 0 };
    if (apply) {
      result = { modo: 'apply', ...(await applyRecordOwnerBackfill(client as never, plan, new Date().toISOString())) };
      await client.query('COMMIT');
    } else {
      await client.query('ROLLBACK');
    }
    const summary = {
      ...(result as object),
      totais: plan.totals,
      jaComDono: plan.alreadyOwned,
      aAtribuir: plan.assign.length,
      ambiguos: plan.ambiguous.length,
      semCorrespondencia: plan.unresolved.length,
    };
    writePrivateReportFile(path.join(out, 'plano.json'), JSON.stringify(plan, null, 2));
    writePrivateReportFile(path.join(out, 'ambiguos-homonimos.json'), JSON.stringify(plan.ambiguous, null, 2));
    writePrivateReportFile(path.join(out, 'resumo.json'), JSON.stringify(summary, null, 2));
    console.log(JSON.stringify({ ...summary, relatorio: out }, null, 2));
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((e) => {
  console.error('[api-v1 backfill-owners] falhou:', e instanceof Error ? e.message : String(e));
  process.exit(1);
});

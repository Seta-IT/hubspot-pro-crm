// ============================================================================
// CCE-5 (15/12/2026) — CLI da fila de pendentes do HubSpot (prévia e carga).
//
//   node dist/src/modules/data-health/cli-hubspot-pending-queue.js --dir <pasta da importação final>
//        [--state-file <crm_state.json>] [--out <relatorio.json>] [--examples <ids,...>]
//        [--apply --backup-confirmed <br-... id do branch de backup no Neon>]
//
// - Fonte HubSpot: <dir>/hubspot_companies.json, hubspot_contacts.json, hubspot_owners.json,
//   import_plan-2026-12-15.json (excludedList/hsDupGroups), assoc/pairs.json e
//   deals-importer/hubspot_deals_*.json + hubspot_deal_associations_*.json.
// - Estado do STI-hub: --state-file, ou DATABASE_URL (leitura em transação READ ONLY de
//   crm_kv_store['crm_state_v1'] -> companies/contacts). Nada é gravado sem --apply.
// - --apply: grava a fila em crm_hubspot_pending_companies (upsert; nunca sobrescreve
//   pendentes já resolvidos). Exige DATABASE_URL, aprovação do Marcéllo e
//   --backup-confirmed <br-...> (CISO M1). Não cria a tabela: sem ela, falha pedindo
//   npm run db:migrate:hubspot-pending (CISO B3).
// - --out grava com permissão 0600, inclusive se o arquivo já existir (CISO B5).
// - Segredos nunca são impressos.
// ============================================================================
import fs from 'node:fs';
import path from 'node:path';
import { Pool } from 'pg';
import { cliPgPoolOptions } from '../../db/pg-tls';
import type { Company, Contact } from '../../db/types';
import { buildHubspotPendingQueue } from './hubspot-pending-queue';
import {
  hubspotPendingTableExists,
  HUBSPOT_PENDING_MIGRATE_SCRIPT,
  HUBSPOT_PENDING_TABLE,
  PostgresHubspotPendingStore,
  type HubspotPendingCompany,
} from './hubspot-pending-store';
import type { PgQueryable } from '../../db/postgres';

type Rec = Record<string, any>;
const argv = process.argv.slice(2);
const arg = (k: string): string | undefined => {
  const i = argv.indexOf(k);
  return i >= 0 ? argv[i + 1] : undefined;
};
const readJson = (p: string): any => JSON.parse(fs.readFileSync(p, 'utf8'));
const firstMatch = (dir: string, re: RegExp): string | null => {
  if (!fs.existsSync(dir)) return null;
  const f = fs.readdirSync(dir).filter((x) => re.test(x)).sort().pop();
  return f ? path.join(dir, f) : null;
};

export function loadExtract(dir: string) {
  const companies = readJson(path.join(dir, 'hubspot_companies.json')).companies as Rec[];
  const contacts = readJson(path.join(dir, 'hubspot_contacts.json')).contacts as Rec[];
  const ownersFile = path.join(dir, 'hubspot_owners.json');
  const owners = fs.existsSync(ownersFile) ? (readJson(ownersFile).owners as Rec[]) : [];
  const planFile = firstMatch(dir, /^import_plan-\d{4}-\d{2}-\d{2}\.json$/) || path.join(dir, 'import_plan.json');
  const plan = readJson(planFile);
  const pairsFile = path.join(dir, 'assoc', 'pairs.json');
  const pairs = fs.existsSync(pairsFile) ? (readJson(pairsFile) as Array<[string, string]>) : [];
  const dealsDir = path.join(dir, 'deals-importer');
  const dealsFile = firstMatch(dealsDir, /^hubspot_deals_.*\.json$/);
  const assocFile = firstMatch(dealsDir, /^hubspot_deal_associations_.*\.json$/);
  return {
    planFile,
    input: {
      companies,
      contacts,
      owners,
      excludedList: plan.excludedList as Record<string, Rec[]>,
      hsDupGroups: plan.hsDupGroups as Record<string, Rec[]>,
      contactCompanyPairs: pairs,
      deals: dealsFile ? (readJson(dealsFile).deals as Rec[]) : [],
      dealAssociations: assocFile ? (readJson(assocFile) as Array<[string, string, string]>) : [],
    },
  };
}

async function loadState(): Promise<{ companies: Company[]; contacts: Contact[]; source: string; updatedAt: string | null }> {
  const stateFile = arg('--state-file');
  if (stateFile) {
    const s = readJson(stateFile);
    return { companies: s.companies || [], contacts: s.contacts || [], source: 'arquivo ' + stateFile, updatedAt: null };
  }
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('Informe --state-file ou DATABASE_URL.');
  const pool = new Pool(cliPgPoolOptions(url));
  const client = await pool.connect();
  try {
    await client.query('BEGIN READ ONLY');
    const r = await client.query(
      "SELECT updated_at, payload->'companies' AS companies, payload->'contacts' AS contacts FROM crm_kv_store WHERE key = 'crm_state_v1'"
    );
    await client.query('ROLLBACK');
    const row = r.rows[0];
    if (!row) throw new Error('crm_state_v1 não encontrado.');
    return { companies: row.companies || [], contacts: row.contacts || [], source: 'Postgres (somente leitura)', updatedAt: new Date(row.updated_at).toISOString() };
  } finally {
    client.release();
    await pool.end();
  }
}

export function summarize(queue: HubspotPendingCompany[], exampleIds: string[] = []) {
  const byKind: Record<string, number> = {};
  const bands: Record<string, Record<string, number>> = {};
  let withSug = 0;
  const sizes = queue.map((p) => Buffer.byteLength(JSON.stringify(p)));
  for (const p of queue) {
    byKind[p.kind] = (byKind[p.kind] || 0) + 1;
    const b = p.suggestions[0]?.band || 'SEM_SUGESTAO';
    bands[p.kind] = bands[p.kind] || { ALTA: 0, MEDIA: 0, BAIXA: 0, SEM_SUGESTAO: 0 };
    bands[p.kind][b]++;
    if (p.suggestions.length) withSug++;
  }
  const totalBands = { ALTA: 0, MEDIA: 0, BAIXA: 0, SEM_SUGESTAO: 0 } as Record<string, number>;
  for (const k of Object.values(bands)) for (const [b, n] of Object.entries(k)) totalBands[b] += n;
  const totalBytes = sizes.reduce((a, b) => a + b, 0);
  const pick = (p: HubspotPendingCompany) => ({
    id: p.id,
    hubspotId: p.hubspotId,
    kind: p.kind,
    name: p.name,
    domain: p.domain,
    cnpj: p.cnpj,
    contacts: p.contactHubspotIds.length,
    deals: p.dealHubspotIds.length,
    summary: p.history.summary,
    suggestions: p.suggestions.map((s) => ({
      companyId: s.companyId,
      companyName: s.companyName,
      companyCnpj: s.companyCnpj,
      score: s.score,
      band: s.band,
      signals: s.signals.map((x) => x.type + ':' + x.points),
    })),
  });
  const examples = exampleIds.map((id) => queue.find((p) => p.hubspotId === id || p.id === id)).filter(Boolean).map((p) => pick(p as HubspotPendingCompany));
  return {
    total: queue.length,
    byKind,
    withSuggestion: withSug,
    bands: totalBands,
    bandsByKind: bands,
    size: {
      totalBytes,
      avgBytes: queue.length ? Math.round(totalBytes / queue.length) : 0,
      maxBytes: sizes.length ? Math.max(...sizes) : 0,
    },
    examples,
    pick,
  };
}

/** CISO M1: --apply só com --backup-confirmed <id do branch Neon, começando com br->. */
export function parseBackupConfirmed(args: string[]): { ok: true; branchId: string } | { ok: false; message: string } {
  const i = args.indexOf('--backup-confirmed');
  const v = i >= 0 ? args[i + 1] : undefined;
  if (!v || v.startsWith('--')) {
    return { ok: false, message: '--apply recusado: informe --backup-confirmed <id do branch de backup no Neon> (ex.: br-xxxx-yyyy-12345678). Faça o backup antes de qualquer escrita em produção.' };
  }
  if (!/^br-[a-z0-9][a-z0-9-]{2,62}$/.test(v)) {
    return { ok: false, message: '--apply recusado: --backup-confirmed precisa ser o id de um branch do Neon, começando com "br-" (recebido um valor inválido).' };
  }
  return { ok: true, branchId: v };
}

/** CISO B5: o relatório pode ter dados de clientes; grava sempre com 0600 (chmod se já existia). */
export function writeOutFileSecure(file: string, contents: string): void {
  fs.writeFileSync(file, contents, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

/**
 * Carga da fila (só com --apply). Não cria a tabela (CISO B3): sem ela, falha pedindo a migração dedicada.
 * Registra o branch de backup no log e em cada item gravado (lastLoad), que é a auditoria da carga.
 */
export async function applyHubspotPendingQueue(
  executor: PgQueryable,
  queue: HubspotPendingCompany[],
  opts: { backupBranchId: string; log?: (m: string) => void; now?: () => Date }
): Promise<{ loadId: string; backupBranchId: string; loadedAt: string; inserted: number; updated: number; preserved: number }> {
  const log = opts.log || console.log;
  if (!/^br-/.test(opts.backupBranchId)) throw new Error('backupBranchId inválido (precisa começar com "br-").');
  if (!(await hubspotPendingTableExists(executor))) {
    throw new Error('A tabela ' + HUBSPOT_PENDING_TABLE + ' não existe. Rode ' + HUBSPOT_PENDING_MIGRATE_SCRIPT + ' antes da carga (o --apply não cria tabelas).');
  }
  const loadedAt = (opts.now ? opts.now() : new Date()).toISOString();
  const loadId = 'hsp-load-' + loadedAt.replace(/[^0-9]/g, '').slice(0, 14);
  const lastLoad = { loadId, backupBranchId: opts.backupBranchId, loadedAt };
  log('[AUDITORIA CARGA] ' + JSON.stringify({ event: 'HUBSPOT_PENDING_LOAD_START', ...lastLoad, items: queue.length }));
  const r = await new PostgresHubspotPendingStore(executor).upsertMany(queue.map((p) => ({ ...p, lastLoad })));
  log('[AUDITORIA CARGA] ' + JSON.stringify({ event: 'HUBSPOT_PENDING_LOAD_DONE', ...lastLoad, ...r }));
  return { ...lastLoad, ...r };
}

async function main() {
  const dir = arg('--dir');
  if (!dir) throw new Error('Informe --dir com a pasta da importação final do HubSpot.');
  const wantsApply = argv.includes('--apply');
  const backup = wantsApply ? parseBackupConfirmed(argv) : null;
  if (backup && !backup.ok) throw new Error(backup.message);
  if (wantsApply && !process.env.DATABASE_URL) throw new Error('--apply exige DATABASE_URL.');
  const { input, planFile } = loadExtract(dir);
  const state = await loadState();
  const t0 = Date.now();
  const queue = buildHubspotPendingQueue(input, { companies: state.companies, contacts: state.contacts });
  const ms = Date.now() - t0;
  const ex = (arg('--examples') || '').split(',').map((s) => s.trim()).filter(Boolean);
  const sum = summarize(queue, ex);
  const { pick, ...report } = sum;
  const out = {
    generatedAt: new Date().toISOString(),
    planFile,
    state: { source: state.source, updatedAt: state.updatedAt, companies: state.companies.length, contacts: state.contacts.length },
    matchingMs: ms,
    ...report,
  };
  const outFile = arg('--out');
  if (outFile) {
    writeOutFileSecure(outFile, JSON.stringify({ ...out, queue: queue.map(pick) }, null, 2));
  }
  console.log(JSON.stringify(out, null, 2));

  if (wantsApply && backup && backup.ok) {
    const url = process.env.DATABASE_URL as string;
    const pool = new Pool(cliPgPoolOptions(url));
    try {
      const r = await applyHubspotPendingQueue(pool as unknown as PgQueryable, queue, { backupBranchId: backup.branchId });
      console.log('Fila gravada:', JSON.stringify(r));
    } finally {
      await pool.end();
    }
  } else {
    console.log('DRY-RUN: nada foi gravado (use --apply com aprovação).');
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('Falha:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}

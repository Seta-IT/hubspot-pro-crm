// ============================================================================
// CCE-5 (15/12/2026) — CLI da fila de pendentes do HubSpot (prévia e carga).
//
//   node dist/src/modules/data-health/cli-hubspot-pending-queue.js --dir <pasta da importação final>
//        [--state-file <crm_state.json>] [--out <relatorio.json>] [--examples <ids,...>] [--apply]
//
// - Fonte HubSpot: <dir>/hubspot_companies.json, hubspot_contacts.json, hubspot_owners.json,
//   import_plan-2026-12-15.json (excludedList/hsDupGroups), assoc/pairs.json e
//   deals-importer/hubspot_deals_*.json + hubspot_deal_associations_*.json.
// - Estado do STI-hub: --state-file, ou DATABASE_URL (leitura em transação READ ONLY de
//   crm_kv_store['crm_state_v1'] -> companies/contacts). Nada é gravado sem --apply.
// - --apply: grava a fila em crm_hubspot_pending_companies (upsert; nunca sobrescreve
//   pendentes já resolvidos). Exige DATABASE_URL e aprovação do Marcéllo.
// - Segredos nunca são impressos.
// ============================================================================
import fs from 'node:fs';
import path from 'node:path';
import { Pool } from 'pg';
import { cliPgPoolOptions } from '../../db/pg-tls';
import type { Company, Contact } from '../../db/types';
import { buildHubspotPendingQueue } from './hubspot-pending-queue';
import { ensureHubspotPendingSchema, PostgresHubspotPendingStore, type HubspotPendingCompany } from './hubspot-pending-store';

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

async function main() {
  const dir = arg('--dir');
  if (!dir) throw new Error('Informe --dir com a pasta da importação final do HubSpot.');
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
    fs.writeFileSync(outFile, JSON.stringify({ ...out, queue: queue.map(pick) }, null, 2));
  }
  console.log(JSON.stringify(out, null, 2));

  if (argv.includes('--apply')) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error('--apply exige DATABASE_URL.');
    const pool = new Pool(cliPgPoolOptions(url));
    try {
      await ensureHubspotPendingSchema(pool);
      const r = await new PostgresHubspotPendingStore(pool).upsertMany(queue);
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

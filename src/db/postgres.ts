// ============================================================================
// HubSpot Pro CRM - PostgreSQL Persistence & Relational BI Sync Layer
// ============================================================================

import { createHash } from 'node:crypto';
import { Pool, PoolClient } from 'pg';
import { CrmDatabaseState, ErpCommercialProposal } from './types';
import { createInitialSeedState } from './seed';
import { assertStateWriteAllowed, CrmStateMissingError, currentStateRequestContext, type KvRecordPrecondition } from './state-request-context';
import { erpRecordVersion } from '../modules/erp/service-order-version';
import { applyProposalDiff, KV_PROPOSALS_GUARD_TRIGGER_DDL, PROPOSALS_TABLE_DDL, insertGcProposalsIfAbsent, isEmptyDiff, PROPOSALS_STORAGE_MARKER, type ProposalDiff } from './proposal-store';
import {
  applyErpTableDiff,
  getErpStorageMode,
  hashErpRecord,
  isEmptyErpDiff,
  reconcileErpTableFromJson,
  stripErpTableResourcesForKv,
  type ErpTableDiff,
  type ErpTableSpec,
} from './erp-table-store';
import { ERP_TABLE_SPECS } from './erp-tables-registry';
import { runGuardedDdl } from './schema-guard';
import { INTEGRATION_SCHEMA_SQL } from '../modules/integration/store-postgres';
import { resolveCliPgConnection } from './pg-tls';

let pgPool: Pool | null = null;
let schemaEnsured = false;
/** DDL em andamento no pool global (chamadas simultaneas esperam a mesma execucao). */
let schemaEnsuring: Promise<void> | null = null;
/** Pools/clientes externos (testes, scripts) que ja receberam o DDL neste processo. */
let ensuredExecutors = new WeakSet<object>();

/** Migracoes/DDL usam a conexao direta do Neon (sem PgBouncer), quando existir. */
let preferDirectDatabaseUrl = false;

/**
 * Chamado so pelos CLIs de migracao: passa a usar DATABASE_URL_UNPOOLED (conexao
 * direta, sem "-pooler") quando definida. O app continua no DATABASE_URL (pooled).
 */
export function useDirectDatabaseUrlForMigrations(): void {
  preferDirectDatabaseUrl = true;
  verifiedTlsForCli = true;
}

/**
 * CISO 14/12 (d): CLIs (migracao, importacao, limpeza) usam TLS VERIFICADO no pool
 * (resolveCliPgConnection: nunca rejectUnauthorized:false; recusa sslmode sem verificacao e
 * NODE_TLS_REJECT_UNAUTHORIZED=0). O runtime do app nao muda.
 */
let verifiedTlsForCli = false;
export function useVerifiedTlsForCli(): void {
  verifiedTlsForCli = true;
}

export function getDatabaseUrl(): string | null {
  const direct = preferDirectDatabaseUrl ? (process.env.DATABASE_URL_UNPOOLED || "").trim() : "";
  if (direct.length > 0) return direct;
  const url = process.env.DATABASE_URL || process.env.DATABASE_POSTGRES_URL || "";
  return url.trim().length > 0 ? url.trim() : null;
}

export function isPostgresEnabled(): boolean {
  return getDatabaseUrl() !== null;
}

export function getPostgresPool(): Pool | null {
  const connStr = getDatabaseUrl();
  if (!connStr) return null;
  if (!pgPool && verifiedTlsForCli) {
    const cli = resolveCliPgConnection(connStr);
    pgPool = new Pool({
      connectionString: cli.connectionString,
      max: Number(process.env.PG_POOL_MAX || 10),
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000,
      ssl: cli.ssl,
    });
  }
  if (!pgPool) {
    pgPool = new Pool({
      connectionString: connStr,
      max: Number(process.env.PG_POOL_MAX || 10),
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000,
      ssl:
        process.env.PGSSLMODE === 'require' ||
        (connStr.includes('sslmode=require'))
          ? { rejectUnauthorized: false }
          : undefined,
    });
  }
  return pgPool;
}

export async function closePostgresPool(): Promise<void> {
  if (pgPool) {
    await pgPool.end();
    pgPool = null;
    schemaEnsured = false;
    schemaEnsuring = null;
    ensuredExecutors = new WeakSet<object>();
  }
}

/**
 * Índice único parcial: no máximo um negócio por proposta do ERP.
 * Só entra em `npm run db:migrate` — nunca em ensurePostgresSchema, para um
 * conflito no espelho não ser criado à revelia em todo persist.
 */
export const CRM_DEALS_PROPOSAL_ID_UNIQUE_INDEX_SQL = `
CREATE UNIQUE INDEX IF NOT EXISTS ux_crm_deals_proposal_id
ON crm_deals ((NULLIF(BTRIM(COALESCE(data->>'proposalId', data->'customProperties'->>'proposalId')), '')))
WHERE NULLIF(BTRIM(COALESCE(data->>'proposalId', data->'customProperties'->>'proposalId')), '') IS NOT NULL
`.trim();

export async function ensureCrmDealProposalUniqueIndex(
  executor: { query: (text: string, params?: unknown[]) => Promise<unknown> }
): Promise<void> {
  await executor.query(CRM_DEALS_PROPOSAL_ID_UNIQUE_INDEX_SQL);
}

export function isPgUniqueViolation(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && (err as { code?: unknown }).code === '23505');
}

/**
 * DDL idempotente do esquema base. Roda UMA vez por processo (18/11/2026): antes o flag nunca
 * valia porque todo chamador passava o pool (`schemaEnsured && !poolOrClient`), e o DDL inteiro
 * rodava em toda leitura/gravacao do estado. Agora:
 *  - pool global (ou sem argumento): uma execucao por processo; chamadas simultaneas esperam a
 *    mesma promessa; falha => tenta de novo na proxima chamada;
 *  - pool/cliente externo: uma execucao por objeto (WeakSet);
 *  - { force: true } (CLI de migracao) roda sempre.
 */
export async function ensurePostgresSchema(poolOrClient?: Pool | PoolClient | PgQueryable, opts?: { force?: boolean }): Promise<void> {
  const globalPool = getPostgresPool();
  const executor = (poolOrClient || globalPool) as (Pool | PoolClient | PgQueryable) | null;
  if (!executor) return;
  const isGlobal = !poolOrClient || (globalPool !== null && (poolOrClient as unknown) === globalPool);
  if (!opts?.force) {
    if (isGlobal && schemaEnsured) return;
    if (!isGlobal && ensuredExecutors.has(executor as object)) return;
    if (isGlobal && schemaEnsuring) return schemaEnsuring;
    // Perf 25/11: falhou ha pouco (ex.: lock_timeout) => nao tenta de novo em toda requisicao.
    if (Date.now() < (schemaRetryAfter.get(executor as object) ?? 0)) return;
  }
  const run = runPostgresSchemaDdl(executor as PgQueryable, { force: Boolean(opts?.force) }).then(
    () => {
      if (isGlobal) schemaEnsured = true;
      ensuredExecutors.add(executor as object);
      schemaRetryAfter.delete(executor as object);
    },
    (err) => {
      // CLI de migracao (force): o erro sobe. Caminho da requisicao: so loga e segue — nunca
      // segura login/sessao/bootstrap esperando DDL (incidente 25/11 17:40 BRT).
      if (opts?.force) throw err;
      schemaRetryAfter.set(executor as object, Date.now() + SCHEMA_RETRY_BACKOFF_MS);
      const code = (err as { code?: string })?.code || 'sem-codigo';
      console.error(`[schema] DDL idempotente adiado (${code}); a requisicao segue sem ele. Proxima tentativa em ${SCHEMA_RETRY_BACKOFF_MS / 1000}s.`);
    }
  );
  if (isGlobal) {
    schemaEnsuring = run.finally(() => {
      schemaEnsuring = null;
    });
    return schemaEnsuring;
  }
  return run;
}

/** Espera minima entre tentativas do DDL depois de uma falha (por executor). */
export const SCHEMA_RETRY_BACKOFF_MS = 60_000;
let schemaRetryAfter = new WeakMap<object, number>();

/** Somente testes: esquece o backoff do DDL. */
export function resetPostgresSchemaBackoff(): void {
  schemaRetryAfter = new WeakMap<object, number>();
}

let postgresSchemaDdlRuns = 0;
/** Quantas vezes o DDL base rodou neste processo (diagnostico/testes). */
export function getPostgresSchemaDdlRuns(): number {
  return postgresSchemaDdlRuns;
}

/**
 * DDL base. Perf 25/11: nada de CREATE INDEX / ALTER TABLE as cegas na 1a requisicao — o
 * runGuardedDdl confere o catalogo (so leitura, sem lock de tabela) e executa so o que falta,
 * com lock_timeout de 2 s (CLI: 15 s). Ver src/db/schema-guard.ts.
 */
export const BASE_SCHEMA_DDL = `
    CREATE TABLE IF NOT EXISTS crm_kv_store (
      key TEXT PRIMARY KEY,
      payload JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS crm_companies (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      domain TEXT,
      cnpj TEXT,
      industry TEXT,
      completeness_score INT NOT NULL DEFAULT 0,
      data JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_crm_companies_domain ON crm_companies(domain);
    CREATE INDEX IF NOT EXISTS idx_crm_companies_cnpj ON crm_companies(cnpj);

    CREATE TABLE IF NOT EXISTS crm_contacts (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL,
      first_name TEXT NOT NULL,
      last_name TEXT NOT NULL,
      company_id TEXT,
      lifecycle_stage TEXT,
      lead_score INT NOT NULL DEFAULT 0,
      completeness_score INT NOT NULL DEFAULT 0,
      data JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_crm_contacts_email ON crm_contacts(email);
    CREATE INDEX IF NOT EXISTS idx_crm_contacts_company_id ON crm_contacts(company_id);
    CREATE INDEX IF NOT EXISTS idx_crm_contacts_lead_score ON crm_contacts(lead_score);

    CREATE TABLE IF NOT EXISTS crm_pipelines (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      is_default BOOLEAN NOT NULL DEFAULT FALSE,
      currency TEXT NOT NULL DEFAULT 'BRL',
      data JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS crm_deals (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      value DOUBLE PRECISION NOT NULL DEFAULT 0,
      pipeline_id TEXT,
      stage_id TEXT,
      status TEXT,
      probability INT NOT NULL DEFAULT 0,
      contact_id TEXT,
      company_id TEXT,
      data JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_crm_deals_stage_id ON crm_deals(stage_id);
    CREATE INDEX IF NOT EXISTS idx_crm_deals_status ON crm_deals(status);
    CREATE INDEX IF NOT EXISTS idx_crm_deals_value ON crm_deals(value);

    CREATE TABLE IF NOT EXISTS crm_timeline_events (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      contact_id TEXT,
      company_id TEXT,
      deal_id TEXT,
      data JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_crm_timeline_contact ON crm_timeline_events(contact_id);
    CREATE INDEX IF NOT EXISTS idx_crm_timeline_deal ON crm_timeline_events(deal_id);

    CREATE TABLE IF NOT EXISTS crm_workflows (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      trigger_type TEXT NOT NULL,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      enrolled_count INT NOT NULL DEFAULT 0,
      data JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS crm_sequences (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      category TEXT,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      enrolled_count INT NOT NULL DEFAULT 0,
      reply_rate DOUBLE PRECISION NOT NULL DEFAULT 0,
      data JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS crm_data_health_issues (
      id TEXT PRIMARY KEY,
      issue_type TEXT NOT NULL,
      severity TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      primary_entity_id TEXT NOT NULL,
      status TEXT NOT NULL,
      confidence_score INT NOT NULL DEFAULT 100,
      data JSONB NOT NULL,
      detected_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_crm_health_status ON crm_data_health_issues(status);

    CREATE TABLE IF NOT EXISTS crm_web_forms (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL,
      name TEXT NOT NULL,
      target_type TEXT NOT NULL,
      submissions_count INT NOT NULL DEFAULT 0,
      conversion_rate DOUBLE PRECISION NOT NULL DEFAULT 0,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      data JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS crm_service_tickets (
      id TEXT PRIMARY KEY,
      key TEXT NOT NULL,
      subject TEXT NOT NULL,
      category TEXT NOT NULL,
      priority TEXT NOT NULL,
      status TEXT NOT NULL,
      sla_status TEXT NOT NULL,
      contact_id TEXT,
      company_id TEXT,
      data JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_crm_tickets_key ON crm_service_tickets(key);
    CREATE INDEX IF NOT EXISTS idx_crm_tickets_status ON crm_service_tickets(status);
    CREATE INDEX IF NOT EXISTS idx_crm_tickets_priority ON crm_service_tickets(priority);
`;

/** Texto completo do DDL idempotente (base + orcamentos + trava do KV + API v1/MCP + row_hash do espelho). */
export function fullSchemaDdl(): string {
  return [
    BASE_SCHEMA_DDL,
    // Tabela propria de orcamentos (idempotente; vazia ate a importacao).
    PROPOSALS_TABLE_DDL,
    // Trava no banco: crm_state_v1 em modo tabela nunca recebe propostas (nem de deploy antigo).
    KV_PROPOSALS_GUARD_TRIGGER_DDL,
    // API v1 + MCP (Fase 1): chaves de integracao, idempotencia, auditoria, rate-limit e OAuth 2.1/DCR.
    INTEGRATION_SCHEMA_SQL,
    // Coluna aditiva usada pela gravação incremental do espelho (idempotente).
    MIRROR_TABLES.map((t) => `ALTER TABLE ${t.table} ADD COLUMN IF NOT EXISTS row_hash TEXT;`).join('\n'),
  ].join(';\n');
}

async function runPostgresSchemaDdl(executor: PgQueryable, opts: { force: boolean }): Promise<void> {
  postgresSchemaDdlRuns++;
  await runGuardedDdl(executor, fullSchemaDdl(), { lockTimeoutMs: opts.force ? 15_000 : 2_000 });
}

// ---------------------------------------------------------------------------
// Espelho relacional (crm_companies, crm_contacts, ...): gravação incremental.
//
// Antes cada save fazia DELETE FROM <tabela> + 1 INSERT por linha (~1.200
// inserts só em crm_companies). Agora, por tabela:
//  1. lê do banco (id, row_hash) — 1 SELECT leve;
//  2. calcula o hash (sha1 do JSON do registro) de cada linha do estado;
//  3. faz upsert multi-linha (INSERT ... ON CONFLICT (id) DO UPDATE) só das
//     linhas novas ou alteradas, em lotes;
//  4. apaga só as linhas explicitamente removidas pelo app: ids que estavam no
//     último snapshot conhecido deste processo (load/save anterior) e não
//     estão mais no estado. Sem snapshot => não apaga nada. Lista atual vazia
//     com snapshot grande => não apaga (proteção contra apagar em massa).
// O snapshot completo continua em crm_kv_store (fonte da verdade).
// ---------------------------------------------------------------------------

export interface PgQueryable {
  query: (text: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }>;
}
export interface PgClientLike extends PgQueryable {
  release: () => void;
}
export interface PgPoolLike extends PgQueryable {
  connect: () => Promise<PgClientLike>;
}

type AnyRow = Record<string, any>;

interface MirrorTableSpec {
  table: string;
  columns: string[]; // sem a coluna row_hash (acrescentada automaticamente)
  casts: Record<string, string>;
  rows: (state: CrmDatabaseState) => AnyRow[];
  values: (r: AnyRow) => unknown[];
}

const nowIso = () => new Date().toISOString();

export const MIRROR_TABLES: MirrorTableSpec[] = [
  {
    table: 'crm_companies',
    columns: ['id', 'name', 'domain', 'cnpj', 'industry', 'completeness_score', 'data', 'updated_at'],
    casts: { data: 'jsonb', updated_at: 'timestamptz' },
    rows: (s) => s.companies || [],
    values: (c) => [c.id, c.name, c.domain, c.cnpj, c.industry, c.completenessScore, JSON.stringify(c), c.updatedAt || nowIso()],
  },
  {
    table: 'crm_contacts',
    columns: ['id', 'email', 'first_name', 'last_name', 'company_id', 'lifecycle_stage', 'lead_score', 'completeness_score', 'data', 'updated_at'],
    casts: { data: 'jsonb', updated_at: 'timestamptz' },
    rows: (s) => s.contacts || [],
    values: (c) => [c.id, c.email, c.firstName, c.lastName, c.companyId, c.lifecycleStage, c.leadScore, c.completenessScore, JSON.stringify(c), c.updatedAt || nowIso()],
  },
  {
    table: 'crm_pipelines',
    columns: ['id', 'name', 'is_default', 'currency', 'data', 'updated_at'],
    casts: { data: 'jsonb', updated_at: 'timestamptz' },
    rows: (s) => s.pipelines || [],
    values: (p) => [p.id, p.name, p.isDefault, p.currency, JSON.stringify(p), p.updatedAt || nowIso()],
  },
  {
    table: 'crm_deals',
    columns: ['id', 'title', 'value', 'pipeline_id', 'stage_id', 'status', 'probability', 'contact_id', 'company_id', 'data', 'updated_at'],
    casts: { data: 'jsonb', updated_at: 'timestamptz' },
    rows: (s) => s.deals || [],
    values: (d) => [d.id, d.title, d.value, d.pipelineId, d.stageId, d.status, d.probability, d.contactId, d.companyId, JSON.stringify(d), d.updatedAt || nowIso()],
  },
  {
    table: 'crm_timeline_events',
    columns: ['id', 'type', 'title', 'contact_id', 'company_id', 'deal_id', 'data', 'created_at'],
    casts: { data: 'jsonb', created_at: 'timestamptz' },
    rows: (s) => s.timelineEvents || [],
    values: (e) => [e.id, e.type, e.title, e.contactId, e.companyId, e.dealId, JSON.stringify(e), e.createdAt || nowIso()],
  },
  {
    table: 'crm_workflows',
    columns: ['id', 'name', 'trigger_type', 'is_active', 'enrolled_count', 'data', 'updated_at'],
    casts: { data: 'jsonb', updated_at: 'timestamptz' },
    rows: (s) => s.workflows || [],
    values: (w) => [w.id, w.name, w.triggerType, w.isActive, w.enrolledCount, JSON.stringify(w), w.updatedAt || nowIso()],
  },
  {
    table: 'crm_sequences',
    columns: ['id', 'name', 'category', 'is_active', 'enrolled_count', 'reply_rate', 'data', 'updated_at'],
    casts: { data: 'jsonb', updated_at: 'timestamptz' },
    rows: (s) => s.sequences || [],
    values: (q) => [q.id, q.name, q.category, q.isActive, q.enrolledCount, q.replyRate, JSON.stringify(q), q.updatedAt || nowIso()],
  },
  {
    table: 'crm_data_health_issues',
    columns: ['id', 'issue_type', 'severity', 'entity_type', 'primary_entity_id', 'status', 'confidence_score', 'data', 'detected_at'],
    casts: { data: 'jsonb', detected_at: 'timestamptz' },
    rows: (s) => s.dataHealthIssues || [],
    values: (i) => [i.id, i.issueType, i.severity, i.entityType, i.primaryEntityId, i.status, i.confidenceScore, JSON.stringify(i), i.detectedAt || nowIso()],
  },
  {
    table: 'crm_web_forms',
    columns: ['id', 'slug', 'name', 'target_type', 'submissions_count', 'conversion_rate', 'is_active', 'data', 'updated_at'],
    casts: { data: 'jsonb', updated_at: 'timestamptz' },
    rows: (s) => s.webForms || [],
    values: (f) => [f.id, f.slug, f.name, f.targetType, f.submissionsCount, f.conversionRate, f.isActive, JSON.stringify(f), f.updatedAt || nowIso()],
  },
  // E1 (18/11): crm_service_tickets deixou de ser alimentado. Os chamados vivem nas tabelas
  // setadesk_* (fonte de verdade). A tabela continua criada e com os dados antigos intactos;
  // remover exige aprovacao (scripts/setadesk-e1/cleanup-legacy-service-tickets.sql).
];

/** Espelhos relacionais que NAO sao mais alimentados (mantidos so para leitura/BI antiga). */
export const RETIRED_MIRROR_TABLES = ['crm_service_tickets'] as const;

/**
 * Chaves do estado que NAO vao mais para o crm_state_v1 (nem sao lidas de la).
 * serviceTickets: fonte nas tabelas setadesk_* (E1, 18/11).
 */
export const KV_STATE_EXCLUDED_KEYS = ['serviceTickets'] as const;

/** Copia rasa do estado sem as chaves que vivem fora do crm_state_v1. */
export function stateForKvPersist(state: CrmDatabaseState): CrmDatabaseState {
  if (!state || typeof state !== 'object') return state;
  const out = { ...(state as unknown as Record<string, unknown>) };
  for (const k of KV_STATE_EXCLUDED_KEYS) delete out[k];
  return out as unknown as CrmDatabaseState;
}

/** Tamanho do lote de upsert multi-linha (≤ 11 colunas => bem abaixo de 65535 params). */
export const MIRROR_UPSERT_BATCH = 250;

/** Tabelas espelho cujas deleções também consideram os tombstones gravados no estado. */
export const MIRROR_TOMBSTONE_COLLECTIONS: Record<string, string> = {
  crm_contacts: 'contacts',
  crm_companies: 'companies',
  crm_deals: 'deals',
};

/** Ids com tombstone (exclusão explícita) da coleção, como estão no estado gravado. */
export function tombstoneIdsFor(state: CrmDatabaseState, key: string): Set<string> {
  const bucket = state && state.recordTombstones ? state.recordTombstones[key] : undefined;
  const out = new Set<string>();
  if (bucket && typeof bucket === 'object') for (const id of Object.keys(bucket)) if (id) out.add(id);
  return out;
}

/** Snapshot (ids conhecidos) por tabela, do último load/save deste processo. */
const mirrorSnapshots = new Map<string, Set<string>>();

export function resetMirrorSnapshots(): void {
  mirrorSnapshots.clear();
}

export function mirrorRowHash(row: AnyRow): string {
  // Hash só do registro (não do updated_at de fallback, que muda a cada save).
  return createHash('sha1').update(JSON.stringify(row)).digest('hex');
}

/** Guarda os ids do estado carregado como snapshot (base das deleções explícitas). */
export function primeMirrorSnapshots(state: CrmDatabaseState): void {
  for (const spec of MIRROR_TABLES) {
    mirrorSnapshots.set(spec.table, new Set(spec.rows(state).map((r) => String(r.id))));
  }
}

export interface MirrorSyncStats {
  table: string;
  upserted: number;
  deleted: number;
  unchanged: number;
  skippedDeletes?: string;
  /** Linhas com conflito de unicidade (ex.: proposalId já em outro deal): o existente permanece. */
  skippedConflicts?: number;
}

async function syncMirrorTable(client: PgQueryable, spec: MirrorTableSpec, state: CrmDatabaseState): Promise<MirrorSyncStats> {
  const rows = spec.rows(state).filter((r) => r && r.id !== undefined && r.id !== null);
  const current = new Map<string, { row: AnyRow; hash: string }>();
  for (const r of rows) current.set(String(r.id), { row: r, hash: mirrorRowHash(r) });

  const dbRes = await client.query(`SELECT id, row_hash FROM ${spec.table}`);
  const dbHash = new Map<string, string | null>();
  for (const r of dbRes.rows || []) dbHash.set(String(r.id), r.row_hash ?? null);

  const changed: Array<{ row: AnyRow; hash: string }> = [];
  for (const [id, entry] of current) {
    if (dbHash.get(id) !== entry.hash) changed.push(entry);
  }

  let skippedConflicts = 0;
  for (let i = 0; i < changed.length; i += MIRROR_UPSERT_BATCH) {
    const batch = changed.slice(i, i + MIRROR_UPSERT_BATCH);
    skippedConflicts += await upsertMirrorBatch(client, spec, batch);
  }

  // Deleções: só o que o app removeu explicitamente (estava no snapshot, saiu do estado).
  // CISO 15/12 (órfã do Victor): o snapshot é deste processo e pode não conter o id (save
  // concorrente, outra instância do Cloud Run, processo sem snapshot). Para contatos, empresas e
  // negócios a decisão vem do BANCO: linhas do espelho que não estão no estado gravado E têm
  // tombstone (exclusão explícita comprovada). Idempotente: a próxima gravação tenta de novo.
  const prev = mirrorSnapshots.get(spec.table);
  const tombKey = MIRROR_TOMBSTONE_COLLECTIONS[spec.table];
  let deleted = 0;
  let skippedDeletes: string | undefined;
  if (tombKey) {
    const tomb = tombstoneIdsFor(state, tombKey);
    const removed = [...dbHash.keys()].filter(
      (id) => !current.has(id) && (tomb.has(id) || (prev ? prev.has(id) : false))
    );
    if (removed.length > 0 && current.size === 0 && removed.length > 10) {
      skippedDeletes = 'lista atual vazia e ' + removed.length + ' linhas a apagar: deleção em massa bloqueada';
      console.warn('[postgres] ' + spec.table + ': ' + skippedDeletes);
    } else if (removed.length > 0) {
      await client.query('DELETE FROM ' + spec.table + ' WHERE id = ANY($1::text[])', [removed]);
      deleted = removed.length;
    }
  } else if (!prev) {
    skippedDeletes = 'sem snapshot carregado neste processo';
  } else {
    const removed = [...prev].filter((id) => !current.has(id) && dbHash.has(id));
    if (removed.length > 0 && current.size === 0 && prev.size > 10) {
      skippedDeletes = `lista atual vazia e snapshot com ${prev.size} linhas: deleção em massa bloqueada`;
      console.warn(`[postgres] ${spec.table}: ${skippedDeletes}`);
    } else if (removed.length > 0) {
      await client.query(`DELETE FROM ${spec.table} WHERE id = ANY($1::text[])`, [removed]);
      deleted = removed.length;
    }
  }

  return {
    table: spec.table,
    upserted: changed.length - skippedConflicts,
    deleted,
    unchanged: current.size - changed.length,
    skippedDeletes,
    ...(skippedConflicts ? { skippedConflicts } : {}),
  };
}

function buildMirrorInsert(
  spec: MirrorTableSpec,
  batch: Array<{ row: AnyRow; hash: string }>
): { text: string; params: unknown[] } {
  const cols = [...spec.columns, 'row_hash'];
  const updateSet = cols.filter((c) => c !== 'id').map((c) => `${c} = EXCLUDED.${c}`).join(', ');
  const params: unknown[] = [];
  const tuples = batch.map(({ row, hash }) => {
    const vals = [...spec.values(row), hash];
    const ph = vals.map((_v, j) => {
      params.push(vals[j]);
      const cast = spec.casts[cols[j]];
      return `$${params.length}${cast ? `::${cast}` : ''}`;
    });
    return `(${ph.join(', ')})`;
  });
  return {
    text: `INSERT INTO ${spec.table} (${cols.join(', ')}) VALUES ${tuples.join(', ')} ON CONFLICT (id) DO UPDATE SET ${updateSet}`,
    params,
  };
}

/**
 * Upsert do espelho: conflito de unicidade que não é o PK (ex.: proposalId em
 * outro deal) não aborta o lote nem a transação — a linha existente permanece
 * e o restante do salvamento segue até o COMMIT.
 */
async function upsertMirrorBatch(
  client: PgQueryable,
  spec: MirrorTableSpec,
  batch: Array<{ row: AnyRow; hash: string }>
): Promise<number> {
  if (batch.length === 0) return 0;
  const ins = buildMirrorInsert(spec, batch);
  // CISO: no Postgres um erro aborta a transacao inteira; o SAVEPOINT permite
  // desfazer so este INSERT e seguir ate o COMMIT (sem ROLLBACK do estado todo).
  await client.query('SAVEPOINT mirror_upsert');
  try {
    await client.query(ins.text, ins.params);
    await client.query('RELEASE SAVEPOINT mirror_upsert');
    return 0;
  } catch (err) {
    await client.query('ROLLBACK TO SAVEPOINT mirror_upsert');
    await client.query('RELEASE SAVEPOINT mirror_upsert');
    if (!isPgUniqueViolation(err)) throw err;
    if (batch.length === 1) return 1;
    let skipped = 0;
    for (const entry of batch) {
      skipped += await upsertMirrorBatch(client, spec, [entry]);
    }
    return skipped;
  }
}

/**
 * Gravacao do crm_kv_store: se o documento salvo OU o que chega estiver em modo tabela
 * (erp.proposalsStorage='table'), SEMPRE zera erp.proposals e mantem o marcador (sync, PUT,
 * journal). Nunca devolve propostas ao JSON. O trigger trg_crm_kv_proposals_table_guard repete
 * a regra no banco para qualquer escritor (inclusive deploys antigos).
 */
export const KV_STATE_UPSERT_SQL = `INSERT INTO crm_kv_store (key, payload, updated_at)
       VALUES ($1, $2::jsonb, NOW())
       ON CONFLICT (key) DO UPDATE
       SET payload = (CASE
             WHEN crm_kv_store.payload->'erp'->>'proposalsStorage' = '${PROPOSALS_STORAGE_MARKER}'
               OR EXCLUDED.payload->'erp'->>'proposalsStorage' = '${PROPOSALS_STORAGE_MARKER}'
             THEN jsonb_set(jsonb_set(EXCLUDED.payload, '{erp,proposals}', '[]'::jsonb), '{erp,proposalsStorage}', '"${PROPOSALS_STORAGE_MARKER}"'::jsonb)
             ELSE EXCLUDED.payload
           END)
           -- E1: o app nao envia mais serviceTickets; a chave antiga fica intacta no banco ate a
           -- limpeza aprovada (scripts/setadesk-e1). Nunca e lida (loadStateFromPostgres a remove).
           || CASE
             WHEN crm_kv_store.payload ? 'serviceTickets' AND NOT (EXCLUDED.payload ? 'serviceTickets')
             THEN jsonb_build_object('serviceTickets', crm_kv_store.payload->'serviceTickets')
             ELSE '{}'::jsonb
           END,
           updated_at = NOW()
       RETURNING updated_at::text AS u, xmin::text AS x, payload`;

/** Leitura do crm_state_v1 sem as chaves que vivem fora dele (menos bytes por requisicao). */
export const KV_STATE_SELECT_SQL = `SELECT payload - 'serviceTickets' AS payload FROM crm_kv_store WHERE key = $1 LIMIT 1`;

/**
 * Texto EXATO que vai para crm_kv_store.payload (mesma transformacao da gravacao): sem as chaves
 * excluidas (serviceTickets...), sem propostas no modo tabela e sem os recursos do ERP em modo 'table'.
 */
export function kvPersistPayloadText(state: CrmDatabaseState, tableMode: boolean): string {
  const kvState = stateForKvPersist(state);
  return JSON.stringify(stripErpTableResourcesForKv(tableMode ? stateForKvTableMode(kvState) : kvState));
}

/**
 * Perf 25/11: impressao digital do documento que seria gravado. Igual a da carga => gravar de novo
 * nao muda nada no banco (o bootstrap e o login regravavam ~4,5 MB a cada abertura).
 */
export function kvPersistFingerprint(state: CrmDatabaseState, tableMode: boolean): string {
  const kvState = stateForKvPersist(state);
  const payload = stripErpTableResourcesForKv(tableMode ? stateForKvTableMode(kvState) : kvState);
  // Forma canonica (chaves ordenadas): o JSONB reordena as chaves ao gravar, entao o texto carregado
  // e o texto em memoria podem diferir so na ordem (ex.: dataHealthIssues[].suggestedMerge).
  return createHash('sha256').update(canonicalJson(payload)).digest('hex');
}

/**
 * Perf 18/12 (regra para o sistema todo): foto barata do documento que seria gravado, uma string
 * JSON por chave de primeiro nivel. Tirada logo depois da carga (mesmos objetos que a rota altera),
 * serve para saber, na hora de gravar, se a rota mudou alguma coisa. JSON.stringify comum (~10x mais
 * barato que a forma canonica): uma diferenca so de ordem de chaves conta como mudanca e grava, que e
 * o lado seguro.
 */
export function kvStateJsonSnapshot(state: CrmDatabaseState, tableMode: boolean): Map<string, string> {
  const kvState = stateForKvPersist(state);
  const payload = stripErpTableResourcesForKv(tableMode ? stateForKvTableMode(kvState) : kvState) as unknown as Record<string, unknown>;
  const out = new Map<string, string>();
  for (const [k, v] of Object.entries(payload)) {
    if (v === undefined || typeof v === 'function') continue;
    out.set(k, JSON.stringify(v) ?? 'null');
  }
  return out;
}

/**
 * true = o documento que seria gravado e igual a foto (nenhuma chave mudou, entrou ou saiu).
 * Perf 18/12/2026 (recarga lenta): quando o texto de uma chave difere, confere so ESSA chave na forma
 * canonica (ordem das chaves ignorada, como o JSONB faz). Assim a abertura/login nao precisa mais da
 * impressao digital canonica do documento inteiro na carga (~0,4 s para 23 MB) e uma rota que so
 * reconstruiu objetos em outra ordem continua sem regravar.
 */
export function kvStateJsonUnchanged(baseline: Map<string, string>, state: CrmDatabaseState, tableMode: boolean): boolean {
  const now = kvStateJsonSnapshot(state, tableMode);
  if (now.size !== baseline.size) return false;
  for (const [k, v] of now) {
    const before = baseline.get(k);
    if (before === v) continue;
    if (before === undefined || before.length !== v.length) return false; // ordem nao muda o tamanho
    if (canonicalJson(JSON.parse(before)) !== canonicalJson(JSON.parse(v))) return false;
  }
  return true;
}

/**
 * JSON com as chaves de todo objeto em ordem — mesma semantica do JSON.stringify (toJSON, undefined/
 * funcoes omitidos em objetos e null em arrays, numeros nao finitos => null). So para comparar.
 */
export function canonicalJson(value: unknown): string {
  const parts: string[] = [];
  const walk = (v: unknown, inArray: boolean): void => {
    if (v !== null && typeof v === 'object' && typeof (v as { toJSON?: unknown }).toJSON === 'function') {
      v = (v as { toJSON: () => unknown }).toJSON();
    }
    if (v === undefined || typeof v === 'function' || typeof v === 'symbol') {
      if (inArray) parts.push('null');
      return;
    }
    if (v === null) {
      parts.push('null');
      return;
    }
    if (typeof v === 'number') {
      parts.push(Number.isFinite(v) ? String(v) : 'null');
      return;
    }
    if (typeof v === 'boolean') {
      parts.push(v ? 'true' : 'false');
      return;
    }
    if (typeof v === 'string') {
      parts.push(JSON.stringify(v));
      return;
    }
    if (typeof v === 'bigint') throw new TypeError('BigInt nao serializa em JSON');
    if (Array.isArray(v)) {
      parts.push('[');
      for (let i = 0; i < v.length; i++) {
        if (i) parts.push(',');
        walk(v[i], true);
      }
      parts.push(']');
      return;
    }
    const obj = v as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    parts.push('{');
    let first = true;
    for (const k of keys) {
      const val = obj[k];
      if (val === undefined || typeof val === 'function' || typeof val === 'symbol') continue;
      if (!first) parts.push(',');
      first = false;
      parts.push(JSON.stringify(k), ':');
      walk(val, false);
    }
    parts.push('}');
  };
  walk(value, false);
  return parts.join('');
}

/** Estado para o JSON em modo tabela: sem propostas (elas vivem em erp_proposals). */
export function stateForKvTableMode(state: CrmDatabaseState): CrmDatabaseState {
  if (!state || !state.erp) return state;
  return { ...state, erp: { ...state.erp, proposals: [], proposalsStorage: PROPOSALS_STORAGE_MARKER } } as CrmDatabaseState;
}

/**
 * Dupla escrita do modo 'dual': hash do ultimo array gravado na tabela por recurso, neste processo.
 * Se o array do JSON nao mudou desde a ultima reconciliacao, nao consulta a tabela.
 */
const dualSyncedHash = new Map<string, string>();

export function resetErpDualSyncMemo(): void {
  dualSyncedHash.clear();
}

/** Recursos em modo 'dual' no estado, com o array atual e o hash (para a dupla escrita). */
function erpDualTargets(state: CrmDatabaseState): Array<{ spec: ErpTableSpec; records: Record<string, any>[]; hash: string }> {
  const out: Array<{ spec: ErpTableSpec; records: Record<string, any>[]; hash: string }> = [];
  const erp = (state as unknown as { erp?: Record<string, unknown> }).erp;
  if (!erp) return out;
  for (const spec of ERP_TABLE_SPECS) {
    if (getErpStorageMode(state, spec.resource) !== 'dual') continue;
    const records = Array.isArray(erp[spec.resource]) ? (erp[spec.resource] as Record<string, any>[]) : [];
    const hash = hashErpRecord(records);
    if (dualSyncedHash.get(spec.resource) === hash) continue;
    out.push({ spec, records, hash });
  }
  return out;
}

/** CISO 26/11 (Lote 2, 3): a versao do registro no banco nao e a esperada (alguem gravou antes). */
export class KvRecordVersionConflictError extends Error {
  constructor(
    readonly collection: string,
    readonly recordId: string,
    readonly currentVersion: string
  ) {
    super(`RECORD_VERSION_CONFLICT: ${collection}/${recordId}`);
    this.name = 'KvRecordVersionConflictError';
  }
}

export const KV_RECORD_PRECONDITION_SQL = `SELECT payload->'erp'->$1 AS arr FROM crm_kv_store WHERE key = 'crm_state_v1' FOR UPDATE`;

/**
 * Compare-and-swap transacional no JSON: trava a linha do crm_kv_store (FOR UPDATE: escritores
 * concorrentes esperam o COMMIT/ROLLBACK desta transacao), le o registro como esta NO BANCO e confere
 * a versao. Diferente/ausente => lanca (o chamador faz ROLLBACK; nada e gravado).
 */
export async function assertKvRecordPreconditions(client: { query: PgQueryable['query'] }, preconditions: KvRecordPrecondition[]): Promise<void> {
  const byCollection = new Map<string, KvRecordPrecondition[]>();
  for (const p of preconditions) byCollection.set(p.collection, [...(byCollection.get(p.collection) || []), p]);
  for (const [collection, list] of byCollection) {
    const res = (await client.query(KV_RECORD_PRECONDITION_SQL, [collection])) as { rows?: Array<{ arr?: unknown }> };
    const arr = Array.isArray(res?.rows?.[0]?.arr) ? (res.rows![0].arr as Array<Record<string, unknown>>) : [];
    for (const p of list) {
      const rec = arr.find((r) => r && typeof r === 'object' && String(r.id) === p.id) || null;
      const current = rec ? erpRecordVersion(p.collection, rec) : '';
      if (current !== p.expectedVersion) throw new KvRecordVersionConflictError(p.collection, p.id, current);
    }
  }
}

export async function syncStateToPostgres(
  state: CrmDatabaseState,
  options?: {
    pool?: PgPoolLike;
    /** CISO 26/11 (Lote 2, 3): versao esperada de registros do JSON, conferida com a linha travada. */
    recordPreconditions?: KvRecordPrecondition[];
    /** Modo tabela: diff das propostas hidratadas, aplicado na MESMA transacao do JSON. */
    proposals?: { diff: ProposalDiff; strictInserts?: boolean; gcInserts?: ErpCommercialProposal[] };
    /** Recursos do ERP em modo 'table' (ex.: OS): diff por linha na MESMA transacao do JSON. */
    erpTables?: Array<{ spec: ErpTableSpec; diff: ErpTableDiff; strictInserts?: boolean }>;
  }
): Promise<MirrorSyncStats[]> {
  // CISO 19/11 (c): requisicao cuja carga do estado falhou nunca grava o fallback local.
  assertStateWriteAllowed();
  const pool: PgPoolLike | null = options?.pool || (getPostgresPool() as unknown as PgPoolLike | null);
  if (!pool) return [];

  await ensurePostgresSchema(pool as unknown as Pool);
  const client = await pool.connect();
  const stats: MirrorSyncStats[] = [];
  let committedKv: { version: string; payload: CrmDatabaseState } | null = null;
  const tableMode = Boolean(options?.proposals);
  const dualTargets = erpDualTargets(state);
  const dualDone: typeof dualTargets = [];

  try {
    await client.query('BEGIN');

    // 00. CISO 26/11: compare-and-swap dos registros do JSON (linha travada ate o COMMIT).
    if (options?.recordPreconditions?.length) {
      await assertKvRecordPreconditions(client as unknown as { query: PgQueryable['query'] }, options.recordPreconditions);
    }

    // 0. Modo tabela: propostas por linha (controle otimista); conflito => ROLLBACK de tudo.
    if (options?.proposals && !isEmptyDiff(options.proposals.diff)) {
      await applyProposalDiff(client, options.proposals.diff, { strictInserts: options.proposals.strictInserts });
    }
    // 0b. Sync do GC no modo tabela: orcamentos GC novos entram por linha (so insercao por id/id GC).
    if (options?.proposals?.gcInserts?.length) {
      await insertGcProposalsIfAbsent(client, options.proposals.gcInserts);
    }
    // 0c. Recursos do ERP em modo 'table': diff por linha (row_version); conflito => ROLLBACK de tudo.
    for (const t of options?.erpTables || []) {
      if (!isEmptyErpDiff(t.diff)) await applyErpTableDiff(client, t.spec, t.diff, { strictInserts: t.strictInserts });
    }

    // 1. Atomic full state snapshot in crm_kv_store (recursos em modo 'table' vao com array vazio)
    // E1: serviceTickets nunca vai para o JSON (fonte: setadesk_*).
    const kvRes = (await client.query(KV_STATE_UPSERT_SQL, ['crm_state_v1', kvPersistPayloadText(state, tableMode)])) as {
      rows?: Array<{ u?: string; x?: string; payload?: CrmDatabaseState }>;
    };
    const kvRow = kvRes?.rows?.[0];
    if (kvRow && kvRow.payload && kvRow.u !== undefined && kvRow.x !== undefined) {
      committedKv = {
        version: kvVersionOf(kvRow.u, kvRow.x),
        payload: { ...kvRow.payload, serviceTickets: [] } as CrmDatabaseState,
      };
    }

    // 1b. Modo 'dual' (JSON = fonte): reconcilia a tabela num SAVEPOINT. Falha da tabela nunca
    // impede a gravacao do JSON; a proxima gravacao tenta de novo.
    for (const d of dualTargets) {
      await client.query('SAVEPOINT erp_dual_sync');
      try {
        await reconcileErpTableFromJson(client, d.spec, d.records);
        await client.query('RELEASE SAVEPOINT erp_dual_sync');
        dualDone.push(d);
      } catch (err) {
        await client.query('ROLLBACK TO SAVEPOINT erp_dual_sync');
        console.error(`[ERP tabelas] dupla escrita de ${d.spec.table} falhou (JSON gravado; tenta de novo na proxima):`, (err as Error)?.message || err);
      }
    }

    // 2. Espelho relacional para SQL/BI: só linhas novas/alteradas/removidas
    for (const spec of MIRROR_TABLES) {
      stats.push(await syncMirrorTable(client, spec, state));
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  // Só depois do COMMIT o estado salvo vira o novo snapshot.
  // Perf 15/12: o cache desta instancia passa a ser o documento gravado, com a versao devolvida
  // pelo proprio UPSERT (RETURNING). Sem linha devolvida, o cache e descartado.
  if (committedKv) storeKvStateCache(committedKv.version, committedKv.payload);
  else kvStateCache = null;
  primeMirrorSnapshots(state);
  for (const d of dualDone) dualSyncedHash.set(d.spec.resource, d.hash);
  return stats;
}


/**
 * Perf 15/12/2026: cache em memoria do crm_state_v1 POR INSTANCIA.
 * Versao = updated_at (texto) + xmin da linha. Toda gravacao do app passa por syncStateToPostgres,
 * que troca updated_at; xmin tambem muda em qualquer UPDATE, inclusive de scripts que nao mexam em
 * updated_at. Antes de usar o cache, a versao e conferida no banco (consulta leve, sem o payload).
 * O cache guarda uma copia propria; cada requisicao recebe um structuredClone (o router altera o
 * objeto carregado, ex.: zera erp.proposals no modo tabela).
 * Nao muda a gravacao: o UPSERT continua igual (sem verificacao de versao do documento), apenas
 * devolve a versao e o payload gravado (RETURNING) para atualizar o cache depois do COMMIT.
 */
export const KV_STATE_VERSION_SQL = `SELECT updated_at::text AS u, xmin::text AS x FROM crm_kv_store WHERE key = $1 LIMIT 1`;

let kvStateCache: { version: string; payload: CrmDatabaseState } | null = null;
const kvStateCacheStats = { hits: 0, misses: 0 };

function kvVersionOf(u: unknown, x: unknown): string {
  return `${String(u)}|${String(x)}`;
}

function storeKvStateCache(version: string, payload: CrmDatabaseState): void {
  kvStateCache = { version, payload: structuredClone({ ...payload, serviceTickets: [] }) as CrmDatabaseState };
}

/** Perf 18/12/2026: versao conferida da carga desta requisicao (cache miss). */
function markLoadedVersion(version: string): void {
  const sctx = currentStateRequestContext();
  if (!sctx) return;
  sctx.kvLoadedVersion = version;
  sctx.perf = { ...(sctx.perf || {}), cacheHit: false };
}

async function readKvStateVersion(pool: Pool): Promise<string | null> {
  const r = await pool.query<{ u: string; x: string }>(KV_STATE_VERSION_SQL, ['crm_state_v1']);
  const row = r.rows[0];
  if (!row) return null;
  return kvVersionOf(row.u, row.x);
}

/** Diagnostico/testes. */
export function getKvStateCacheStats(): { hits: number; misses: number; cached: boolean } {
  return { ...kvStateCacheStats, cached: kvStateCache !== null };
}

/** Testes: limpa o cache da instancia. */
export function resetKvStateCacheForTests(): void {
  kvStateCache = null;
  kvStateCacheStats.hits = 0;
  kvStateCacheStats.misses = 0;
}

export async function loadStateFromPostgres(options?: {
  forceReset?: boolean;
  /**
   * CISO 19/11 (c): so o cli-migrate (instalacao nova) grava o seed quando crm_state_v1 nao existe.
   * Em requisicao, linha ausente/vazia => CrmStateMissingError (nunca sobrescreve com seed).
   */
  allowSeedInit?: boolean;
}): Promise<CrmDatabaseState | null> {
  const pool = getPostgresPool();
  if (!pool) return null;

  await ensurePostgresSchema(pool);

  if (!options?.forceReset) {
    // Perf 15/12: cache por instancia. Confere SO a versao (updated_at + xmin) no banco; se for a
    // mesma do cache, nao le nem transfere os ~15 MB do documento. Versao diferente => rele.
    // A versao e lida ANTES do documento: se alguem gravar entre as duas leituras, o cache fica com
    // a versao antiga e a proxima conferencia rele (nunca serve dado velho como atual).
    let versionBefore: string | null = null;
    const cached = kvStateCache;
    try {
      versionBefore = await readKvStateVersion(pool);
    } catch {
      versionBefore = null; // sem versao confiavel: segue pela leitura completa (como antes)
    }
    if (cached) {
      if (versionBefore !== null && versionBefore === cached.version) {
        kvStateCacheStats.hits++;
        const sctxHit = currentStateRequestContext();
        if (sctxHit) {
          sctxHit.kvLoadedVersion = cached.version;
          sctxHit.perf = { ...(sctxHit.perf || {}), cacheHit: true };
        }
        const payload = structuredClone(cached.payload);
        primeMirrorSnapshots(payload);
        return payload;
      }
    }
    const res = await pool.query<{ payload: CrmDatabaseState }>(KV_STATE_SELECT_SQL, ['crm_state_v1']);
    if (res.rows.length > 0 && res.rows[0].payload) {
      // E1: chamados nao vem do JSON; a lista em memoria comeca vazia (fonte: setadesk_*).
      const payload = { ...res.rows[0].payload, serviceTickets: [] } as CrmDatabaseState;
      kvStateCacheStats.misses++;
      if (cached) {
        // Houve cache e a versao mudou (gravacao desta ou de outra instancia).
        let versionAfter: string | null = null;
        try {
          versionAfter = await readKvStateVersion(pool);
        } catch {
          versionAfter = null;
        }
        // So guarda se a versao nao mudou entre a conferencia e a releitura.
        if (versionBefore !== null && versionAfter !== null && versionAfter === versionBefore) {
          storeKvStateCache(versionAfter, payload);
          markLoadedVersion(versionAfter);
        } else {
          kvStateCache = null;
        }
      } else if (versionBefore !== null) {
        // Sem cache: versionBefore foi lida ANTES do documento. Confere de novo depois: se mudou,
        // houve gravacao no meio e o documento lido pode ser de outra versao => nao guarda.
        try {
          const v = await readKvStateVersion(pool);
          if (v !== null && v === versionBefore) {
            storeKvStateCache(v, payload);
            markLoadedVersion(v);
          }
          else kvStateCache = null;
        } catch {
          kvStateCache = null;
        }
      } else {
        kvStateCache = null;
      }
      primeMirrorSnapshots(payload);
      return structuredClone(payload);
    }
    kvStateCache = null;
  }

  if (!options?.forceReset && !options?.allowSeedInit) {
    throw new CrmStateMissingError();
  }
  const seed = createInitialSeedState();
  await syncStateToPostgres(seed);
  return seed;
}

export async function checkPostgresHealth(): Promise<{
  enabled: boolean;
  connected: boolean;
  mode: 'postgresql' | 'file-json';
  latencyMs?: number;
  error?: string;
}> {
  if (!isPostgresEnabled()) {
    return {
      enabled: false,
      connected: false,
      mode: 'file-json',
    };
  }

  const pool = getPostgresPool();
  if (!pool) {
    return {
      enabled: true,
      connected: false,
      mode: 'file-json',
      error: 'Pool PostgreSQL não inicializado.',
    };
  }

  const start = Date.now();
  try {
    await pool.query('SELECT 1');
    return {
      enabled: true,
      connected: true,
      mode: 'postgresql',
      latencyMs: Date.now() - start,
    };
  } catch (err) {
    return {
      enabled: true,
      connected: false,
      mode: 'file-json',
      latencyMs: Date.now() - start,
      error: err instanceof Error ? err.message : 'Falha na conexão PostgreSQL',
    };
  }
}

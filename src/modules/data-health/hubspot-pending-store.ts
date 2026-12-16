// ============================================================================
// CCE-5 (15/12/2026) — Fila de empresas pendentes do HubSpot (painel de merge manual).
// Tabela própria crm_hubspot_pending_companies (uma linha por empresa do HubSpot, data jsonb),
// fora do crm_state_v1 — mesmo padrão de erp_aux_list_items: sem banco => MemoryHubspotPendingStore.
// A fila guarda o registro COMPLETO do HubSpot (id, nome, domínio, telefone, endereço,
// propriedades), ids dos contatos/negócios associados, resumo do histórico e as sugestões.
// ============================================================================
import { getPostgresPool, isPostgresEnabled, type PgQueryable } from '../../db/postgres';
import { runGuardedDdl } from '../../db/schema-guard';
import type { HubspotPendingSuggestion } from './hubspot-pending-matching';
import { digitsOnly, foldText } from './hubspot-pending-matching';

export const HUBSPOT_PENDING_TABLE = 'crm_hubspot_pending_companies';

export const HUBSPOT_PENDING_KINDS = ['SEM_CNPJ', 'CNPJ_REPETIDO', 'CONFLITO', 'CNPJ_INVALIDO'] as const;
export type HubspotPendingKind = (typeof HUBSPOT_PENDING_KINDS)[number];

export const HUBSPOT_PENDING_STATUSES = ['PENDENTE', 'PULADO', 'REJEITADO', 'MESCLADO', 'CRIADO'] as const;
export type HubspotPendingStatus = (typeof HUBSPOT_PENDING_STATUSES)[number];

export interface HubspotPendingContactRef {
  hubspotId: string;
  email: string | null;
  name: string;
  phone?: string | null;
}

export interface HubspotPendingDealRef {
  hubspotDealId: string;
  name: string;
  amount: number | null;
  currency: string | null;
  pipeline: string | null;
  stage: string | null;
  closeDate: string | null;
  createdAt: string | null;
  ownerName: string | null;
}

/** Nota/atividade do HubSpot (quando o extrato trouxer engagements). */
export interface HubspotPendingEngagement {
  id: string;
  type: 'NOTE' | 'EMAIL' | 'CALL' | 'TASK' | 'MEETING';
  title: string;
  body: string | null;
  createdAt: string;
  actor: string | null;
}

export interface HubspotPendingHistory {
  hubspotCreatedAt: string | null;
  hubspotUpdatedAt: string | null;
  contactsCount: number;
  dealsCount: number;
  dealsAmountTotal: number;
  deals: HubspotPendingDealRef[];
  engagements: HubspotPendingEngagement[];
  summary: string;
}

export interface HubspotPendingResolution {
  action: 'MERGE' | 'CREATE' | 'REJECT' | 'SKIP';
  targetCompanyId: string | null;
  by: { name: string; email: string | null };
  reason: string;
  at: string;
  auditIds: string[];
  contactsLinked?: string[];
  contactsAlreadyLinked?: string[];
  contactsLinkedElsewhere?: string[];
  contactsNotFound?: string[];
  timelineEventIds?: string[];
  filledFields?: string[];
}

export interface HubspotPendingCompany {
  /** hsp-<hubspotId> */
  id: string;
  hubspotId: string;
  kind: HubspotPendingKind;
  /** Motivo original da exclusão no plano de importação. */
  kindReason: string;
  status: HubspotPendingStatus;
  name: string;
  domain: string | null;
  phone: string | null;
  cnpj: string | null;
  address: { street: string | null; city: string | null; state: string | null; zip: string | null; country: string | null };
  hubspotOwnerId: string | null;
  hubspotOwnerName: string | null;
  /** Todas as propriedades do registro no extrato do HubSpot. */
  properties: Record<string, unknown>;
  contacts: HubspotPendingContactRef[];
  contactHubspotIds: string[];
  dealHubspotIds: string[];
  history: HubspotPendingHistory;
  /** CNPJ repetido: os outros registros do HubSpot com o mesmo CNPJ. Conflito: empresas do STI-hub envolvidas. */
  related?: { hubspotIds?: string[]; stiCompanies?: Array<{ id: string; name: string; cnpj: string | null }> };
  suggestions: HubspotPendingSuggestion[];
  bestScore: number;
  suggestionsComputedAt: string | null;
  resolution: HubspotPendingResolution | null;
  /** Última carga do CLI (CISO M1): branch de backup do Neon confirmado e quando. */
  lastLoad?: { loadId: string; backupBranchId: string; loadedAt: string };
  rowVersion: number;
  createdAt: string;
  updatedAt: string;
}

export interface HubspotPendingListFilter {
  kind?: HubspotPendingKind;
  status?: HubspotPendingStatus | 'ALL';
  hasSuggestion?: boolean;
  band?: 'ALTA' | 'MEDIA' | 'BAIXA';
  q?: string;
  sort?: 'score' | 'name' | 'recent';
  limit: number;
  offset: number;
}

export interface HubspotPendingCounts {
  total: number;
  byKind: Record<HubspotPendingKind, number>;
  byStatus: Record<HubspotPendingStatus, number>;
  withSuggestion: number;
}

export interface HubspotPendingStore {
  list(filter: HubspotPendingListFilter): Promise<{ items: HubspotPendingCompany[]; total: number }>;
  get(id: string): Promise<HubspotPendingCompany | null>;
  counts(): Promise<HubspotPendingCounts>;
  /**
   * Atualização condicional (controle otimista): só grava se row_version ainda for expectedVersion.
   * Devolve o registro novo, ou null se outro processo mudou antes (=> 409).
   */
  update(id: string, expectedVersion: number, next: HubspotPendingCompany): Promise<HubspotPendingCompany | null>;
  /** Carga da fila (script). Itens já resolvidos (MESCLADO/CRIADO/REJEITADO) nunca são sobrescritos. */
  upsertMany(items: HubspotPendingCompany[]): Promise<{ inserted: number; updated: number; preserved: number }>;
}

export const PENDING_LIST_DEFAULT_LIMIT = 50;
/** Blocos de 500 (Marcéllo 15/12/2026). */
export const PENDING_LIST_MAX_LIMIT = 500;

/**
 * Lista: só o que pendingListItem usa. Sem properties, contatos, related e o histórico completo
 * (o detalhe /:id traz tudo). Corta ~1,36 MB -> poucas centenas de KB num bloco de 500.
 */
export const PENDING_LIST_DATA_SQL =
  "(data - 'properties' - 'contacts' - 'related' - 'history') || jsonb_build_object('history', jsonb_build_object('summary', data->'history'->'summary'))";
const RESOLVED: HubspotPendingStatus[] = ['MESCLADO', 'CRIADO', 'REJEITADO'];

export function pendingIdFor(hubspotId: string): string {
  return 'hsp-' + String(hubspotId).replace(/[^0-9A-Za-z_-]/g, '');
}

export function isHubspotPendingKind(v: unknown): v is HubspotPendingKind {
  return HUBSPOT_PENDING_KINDS.includes(String(v) as HubspotPendingKind);
}

export function isHubspotPendingStatus(v: unknown): v is HubspotPendingStatus {
  return HUBSPOT_PENDING_STATUSES.includes(String(v) as HubspotPendingStatus);
}

/** Texto de busca sem acento (nome, domínio, CNPJ, cidade, id do HubSpot e e-mails dos contatos). */
export function pendingSearchText(p: HubspotPendingCompany): string {
  return [
    foldText(p.name),
    foldText(p.domain),
    digitsOnly(p.cnpj),
    foldText(p.address?.city),
    p.hubspotId,
    ...p.contacts.map((c) => foldText(c.email) + ' ' + foldText(c.name)),
  ]
    .filter(Boolean)
    .join(' ');
}

/** Sem a lista completa de contatos/negócios/propriedades: o que a listagem precisa. */
export function pendingListItem(p: HubspotPendingCompany) {
  return {
    id: p.id,
    hubspotId: p.hubspotId,
    kind: p.kind,
    kindReason: p.kindReason,
    status: p.status,
    name: p.name,
    domain: p.domain,
    phone: p.phone,
    cnpj: p.cnpj,
    city: p.address?.city ?? null,
    state: p.address?.state ?? null,
    hubspotOwnerName: p.hubspotOwnerName,
    contactsCount: p.contactHubspotIds.length,
    dealsCount: p.dealHubspotIds.length,
    historySummary: p.history?.summary || '',
    bestScore: p.bestScore,
    bestBand: p.suggestions[0]?.band ?? null,
    topSuggestion: p.suggestions[0]
      ? { companyId: p.suggestions[0].companyId, companyName: p.suggestions[0].companyName, score: p.suggestions[0].score, band: p.suggestions[0].band }
      : null,
    suggestionsCount: p.suggestions.length,
    resolution: p.resolution
      ? { action: p.resolution.action, targetCompanyId: p.resolution.targetCompanyId, by: p.resolution.by, at: p.resolution.at }
      : null,
    rowVersion: p.rowVersion,
    updatedAt: p.updatedAt,
  };
}

export function emptyCounts(): HubspotPendingCounts {
  return {
    total: 0,
    byKind: { SEM_CNPJ: 0, CNPJ_REPETIDO: 0, CONFLITO: 0, CNPJ_INVALIDO: 0 },
    byStatus: { PENDENTE: 0, PULADO: 0, REJEITADO: 0, MESCLADO: 0, CRIADO: 0 },
    withSuggestion: 0,
  };
}

function matchesFilter(p: HubspotPendingCompany, f: HubspotPendingListFilter, foldedQ: string, qDigits: string): boolean {
  const status = f.status || 'PENDENTE';
  if (status !== 'ALL' && p.status !== status) return false;
  if (f.kind && p.kind !== f.kind) return false;
  if (f.hasSuggestion === true && !(p.suggestions.length > 0)) return false;
  if (f.hasSuggestion === false && p.suggestions.length > 0) return false;
  if (f.band && p.suggestions[0]?.band !== f.band) return false;
  if (foldedQ) {
    const hay = pendingSearchText(p);
    const tokens = foldedQ.split(' ').filter(Boolean);
    const ok = tokens.every((t) => hay.includes(t)) || (qDigits.length >= 4 && hay.includes(qDigits));
    if (!ok) return false;
  }
  return true;
}

function sortItems(items: HubspotPendingCompany[], sort: HubspotPendingListFilter['sort']): HubspotPendingCompany[] {
  const byName = (a: HubspotPendingCompany, b: HubspotPendingCompany) => foldText(a.name).localeCompare(foldText(b.name)) || a.id.localeCompare(b.id);
  if (sort === 'name') return items.sort(byName);
  if (sort === 'recent') return items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || byName(a, b));
  return items.sort((a, b) => b.bestScore - a.bestScore || byName(a, b));
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

export class MemoryHubspotPendingStore implements HubspotPendingStore {
  private rows = new Map<string, HubspotPendingCompany>();

  constructor(initial: HubspotPendingCompany[] = []) {
    for (const p of initial) this.rows.set(p.id, clone(p));
  }

  async list(f: HubspotPendingListFilter) {
    const q = foldText(f.q);
    const qd = digitsOnly(f.q);
    const all = sortItems([...this.rows.values()].filter((p) => matchesFilter(p, f, q, qd)), f.sort);
    return { items: all.slice(f.offset, f.offset + f.limit).map(clone), total: all.length };
  }

  async get(id: string) {
    const p = this.rows.get(id);
    return p ? clone(p) : null;
  }

  async counts() {
    const c = emptyCounts();
    for (const p of this.rows.values()) {
      c.total++;
      c.byKind[p.kind]++;
      c.byStatus[p.status]++;
      if (p.suggestions.length) c.withSuggestion++;
    }
    return c;
  }

  async update(id: string, expectedVersion: number, next: HubspotPendingCompany) {
    const cur = this.rows.get(id);
    if (!cur || cur.rowVersion !== expectedVersion) return null;
    const saved = { ...clone(next), id, rowVersion: expectedVersion + 1, updatedAt: new Date().toISOString() };
    this.rows.set(id, saved);
    return clone(saved);
  }

  async upsertMany(items: HubspotPendingCompany[]) {
    let inserted = 0, updated = 0, preserved = 0;
    for (const p of items) {
      const cur = this.rows.get(p.id);
      if (!cur) {
        this.rows.set(p.id, clone(p));
        inserted++;
      } else if (RESOLVED.includes(cur.status)) {
        preserved++;
      } else {
        this.rows.set(p.id, { ...clone(p), status: cur.status, resolution: cur.resolution, rowVersion: cur.rowVersion + 1, createdAt: cur.createdAt });
        updated++;
      }
    }
    return { inserted, updated, preserved };
  }
}

export const HUBSPOT_PENDING_SCHEMA_SQL = `
    CREATE TABLE IF NOT EXISTS crm_hubspot_pending_companies (
      id TEXT PRIMARY KEY,
      hubspot_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDENTE',
      name TEXT NOT NULL DEFAULT '',
      search_text TEXT NOT NULL DEFAULT '',
      best_score INT NOT NULL DEFAULT 0,
      best_band TEXT,
      suggestions_count INT NOT NULL DEFAULT 0,
      data JSONB NOT NULL,
      row_version INT NOT NULL DEFAULT 1,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_crm_hubspot_pending_hubspot_id ON crm_hubspot_pending_companies (hubspot_id);
    CREATE INDEX IF NOT EXISTS idx_crm_hubspot_pending_kind_status ON crm_hubspot_pending_companies (kind, status);
    CREATE INDEX IF NOT EXISTS idx_crm_hubspot_pending_status_score ON crm_hubspot_pending_companies (status, best_score DESC);
`;

export async function ensureHubspotPendingSchema(executor: PgQueryable): Promise<void> {
  await runGuardedDdl(executor, HUBSPOT_PENDING_SCHEMA_SQL);
}

function rowValues(p: HubspotPendingCompany): unknown[] {
  return [
    p.id,
    p.hubspotId,
    p.kind,
    p.status,
    p.name || '',
    pendingSearchText(p),
    Math.round(p.bestScore || 0),
    p.suggestions[0]?.band ?? null,
    p.suggestions.length,
    JSON.stringify(p),
    p.rowVersion,
  ];
}

function fromRow(row: { data: unknown; row_version: number; updated_at?: Date | string }): HubspotPendingCompany {
  const data = (typeof row.data === 'string' ? JSON.parse(row.data) : row.data) as HubspotPendingCompany;
  data.rowVersion = Number(row.row_version);
  if (row.updated_at) data.updatedAt = new Date(row.updated_at).toISOString();
  return data;
}

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (m) => '\\' + m);
}

export const HUBSPOT_PENDING_MIGRATE_SCRIPT = 'npm run db:migrate:hubspot-pending';

/**
 * CISO B3 (15/12/2026): a tabela nunca é criada no primeiro acesso nem pela carga.
 * Sem a tabela, o painel responde 503 HUBSPOT_PENDING_TABLE_MISSING e o CLI pede a migração dedicada.
 */
export class HubspotPendingTableMissingError extends Error {
  readonly status = 503;
  readonly code = 'HUBSPOT_PENDING_TABLE_MISSING';
  constructor() {
    super('A tabela ' + HUBSPOT_PENDING_TABLE + ' ainda não existe. Rode ' + HUBSPOT_PENDING_MIGRATE_SCRIPT + ' antes de usar o painel ou a carga.');
    this.name = 'HubspotPendingTableMissingError';
  }
}

/** Postgres 42P01 (undefined_table) citando a tabela da fila. */
export function isHubspotPendingTableMissing(err: unknown): boolean {
  if (err instanceof HubspotPendingTableMissingError) return true;
  const e = err as { code?: string; message?: string } | null;
  return Boolean(e && e.code === '42P01' && (!e.message || e.message.includes(HUBSPOT_PENDING_TABLE)));
}

/** Verificação só de leitura (to_regclass); nunca cria nada. */
export async function hubspotPendingTableExists(executor: PgQueryable): Promise<boolean> {
  const r = await executor.query("SELECT to_regclass('public." + HUBSPOT_PENDING_TABLE + "') AS t", []);
  return Boolean(r.rows[0] && r.rows[0].t);
}

function guardMissingTable(db: PgQueryable): PgQueryable {
  return {
    query: async (text: string, params?: unknown[]) => {
      try {
        return await db.query(text, params);
      } catch (err) {
        if (isHubspotPendingTableMissing(err)) throw new HubspotPendingTableMissingError();
        throw err;
      }
    },
  };
}

export class PostgresHubspotPendingStore implements HubspotPendingStore {
  constructor(private readonly dbOverride?: PgQueryable) {}

  /** Sem DDL aqui: a tabela vem só de npm run db:migrate:hubspot-pending (CISO B3). */
  private async db(): Promise<PgQueryable> {
    if (this.dbOverride) return guardMissingTable(this.dbOverride);
    const pool = getPostgresPool();
    if (!pool) throw new Error('Postgres indisponível para a fila de pendentes do HubSpot');
    return guardMissingTable(pool);
  }

  async list(f: HubspotPendingListFilter) {
    const db = await this.db();
    const where: string[] = [];
    const params: unknown[] = [];
    const status = f.status || 'PENDENTE';
    if (status !== 'ALL') { params.push(status); where.push('status = $' + params.length); }
    if (f.kind) { params.push(f.kind); where.push('kind = $' + params.length); }
    if (f.hasSuggestion === true) where.push('suggestions_count > 0');
    if (f.hasSuggestion === false) where.push('suggestions_count = 0');
    if (f.band) { params.push(f.band); where.push('best_band = $' + params.length); }
    const q = foldText(f.q);
    if (q) {
      const tokenClauses: string[] = [];
      for (const t of q.split(' ').filter(Boolean)) {
        params.push('%' + escapeLike(t) + '%');
        tokenClauses.push("search_text LIKE $" + params.length + " ESCAPE '\\'");
      }
      const qd = digitsOnly(f.q);
      if (qd.length >= 4) {
        params.push('%' + qd + '%');
        where.push('((' + tokenClauses.join(' AND ') + ') OR search_text LIKE $' + params.length + ')');
      } else {
        where.push('(' + tokenClauses.join(' AND ') + ')');
      }
    }
    const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';
    const order = f.sort === 'name' ? 'name ASC, id ASC' : f.sort === 'recent' ? 'updated_at DESC, id ASC' : 'best_score DESC, name ASC, id ASC';
    const total = await db.query('SELECT COUNT(*)::int AS n FROM crm_hubspot_pending_companies ' + whereSql, [...params]);
    params.push(f.limit, f.offset);
    const r = await db.query(
      'SELECT ' + PENDING_LIST_DATA_SQL + ' AS data, row_version, updated_at FROM crm_hubspot_pending_companies ' + whereSql + ' ORDER BY ' + order +
        ' LIMIT $' + (params.length - 1) + ' OFFSET $' + params.length,
      params
    );
    return { items: r.rows.map(fromRow), total: Number(total.rows[0]?.n || 0) };
  }

  async get(id: string) {
    const db = await this.db();
    const r = await db.query('SELECT data, row_version, updated_at FROM crm_hubspot_pending_companies WHERE id = $1', [id]);
    return r.rows[0] ? fromRow(r.rows[0]) : null;
  }

  async counts() {
    const db = await this.db();
    const r = await db.query(
      'SELECT kind, status, COUNT(*)::int AS n, SUM(CASE WHEN suggestions_count > 0 THEN 1 ELSE 0 END)::int AS s FROM crm_hubspot_pending_companies GROUP BY kind, status'
    );
    const c = emptyCounts();
    for (const row of r.rows) {
      const n = Number(row.n || 0);
      c.total += n;
      const kind: string = String(row.kind);
      const status: string = String(row.status);
      if (isHubspotPendingKind(kind)) c.byKind[kind] += n;
      if (isHubspotPendingStatus(status)) c.byStatus[status] += n;
      c.withSuggestion += Number(row.s || 0);
    }
    return c;
  }

  async update(id: string, expectedVersion: number, next: HubspotPendingCompany) {
    const db = await this.db();
    const saved: HubspotPendingCompany = { ...next, id, rowVersion: expectedVersion + 1, updatedAt: new Date().toISOString() };
    const v = rowValues(saved);
    const r = await db.query(
      `UPDATE crm_hubspot_pending_companies
          SET hubspot_id = $2, kind = $3, status = $4, name = $5, search_text = $6, best_score = $7, best_band = $8, suggestions_count = $9,
              data = $10::jsonb, row_version = row_version + 1, updated_at = NOW()
        WHERE id = $1 AND row_version = $11
        RETURNING data, row_version, updated_at`,
      [...v.slice(0, 10), expectedVersion]
    );
    return r.rows[0] ? fromRow(r.rows[0]) : null;
  }

  async upsertMany(items: HubspotPendingCompany[]) {
    const db = await this.db();
    let inserted = 0, updated = 0, preserved = 0;
    for (const p of items) {
      const v = rowValues(p);
      const r = await db.query(
        `INSERT INTO crm_hubspot_pending_companies
            (id, hubspot_id, kind, status, name, search_text, best_score, best_band, suggestions_count, data, row_version)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11)
          ON CONFLICT (id) DO UPDATE SET
            kind = EXCLUDED.kind, name = EXCLUDED.name, search_text = EXCLUDED.search_text,
            best_score = EXCLUDED.best_score, best_band = EXCLUDED.best_band, suggestions_count = EXCLUDED.suggestions_count,
            data = EXCLUDED.data || jsonb_build_object('status', crm_hubspot_pending_companies.status,
                                                       'resolution', crm_hubspot_pending_companies.data->'resolution'),
            row_version = crm_hubspot_pending_companies.row_version + 1, updated_at = NOW()
          WHERE crm_hubspot_pending_companies.status NOT IN ('MESCLADO', 'CRIADO', 'REJEITADO')
          RETURNING (xmax = 0) AS inserted`,
        v
      );
      if (!r.rows[0]) preserved++;
      else if (r.rows[0].inserted) inserted++;
      else updated++;
    }
    return { inserted, updated, preserved };
  }
}

let defaultStore: HubspotPendingStore | null = null;

/** Postgres quando DATABASE_URL existe; senão memória (dev/testes). */
export function getDefaultHubspotPendingStore(): HubspotPendingStore {
  if (!defaultStore) defaultStore = isPostgresEnabled() ? new PostgresHubspotPendingStore() : new MemoryHubspotPendingStore();
  return defaultStore;
}

/** Testes/scripts: troca a fila padrão (null => volta ao padrão). */
export function setDefaultHubspotPendingStore(store: HubspotPendingStore | null): void {
  defaultStore = store;
}

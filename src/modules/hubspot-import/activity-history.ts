// ============================================================================
// STI-hub — Histórico de atividades do HubSpot (paridade, item 1 — 16/12/2026).
// Chamadas, notas, reuniões e tarefas do HubSpot ficam numa tabela própria no Postgres
// (crm_hubspot_activities), fora do crm_state_v1: não pesam no salvamento do CRM nem no
// bootstrap. Os e-mails vão para crm_email_messages (source HUBSPOT), já existente.
// Leitura do HubSpot pelo servidor com HUBSPOT_PRIVATE_APP_TOKEN (chave de serviço ou app privado, só leitura).
// Idempotente: id = hs-<tipo>-<id do HubSpot>; reimportar não duplica.
// Sem DATABASE_URL (testes/local): implementação em memória com o mesmo contrato.
// ============================================================================
import { getPostgresPool, isPostgresEnabled } from '../../db/postgres';
import { runGuardedDdl } from '../../db/schema-guard';
import type { ExistingActivity } from './existing-match';

export type HubSpotActivityKind = 'CALL' | 'NOTE' | 'MEETING' | 'TASK';
export const HUBSPOT_ACTIVITY_KINDS: HubSpotActivityKind[] = ['CALL', 'NOTE', 'MEETING', 'TASK'];

/** Objeto do HubSpot CRM v3 de cada tipo. */
export const HUBSPOT_OBJECT_OF: Record<HubSpotActivityKind | 'EMAIL', string> = {
  CALL: 'calls',
  NOTE: 'notes',
  MEETING: 'meetings',
  TASK: 'tasks',
  EMAIL: 'emails',
};

export const HUBSPOT_ACTIVITY_PROPERTIES: Record<HubSpotActivityKind, string[]> = {
  CALL: ['hs_timestamp', 'hs_call_title', 'hs_call_body', 'hs_call_direction', 'hs_call_disposition', 'hs_call_duration', 'hs_call_status', 'hubspot_owner_id'],
  NOTE: ['hs_timestamp', 'hs_note_body', 'hubspot_owner_id'],
  MEETING: ['hs_timestamp', 'hs_meeting_title', 'hs_meeting_body', 'hs_meeting_start_time', 'hs_meeting_end_time', 'hs_meeting_outcome', 'hs_meeting_location', 'hubspot_owner_id'],
  TASK: ['hs_timestamp', 'hs_task_subject', 'hs_task_body', 'hs_task_status', 'hs_task_priority', 'hs_task_type', 'hs_task_completion_date', 'hubspot_owner_id'],
};

/** Resultados padrão de chamada do HubSpot (hs_call_disposition) -> rótulo do STI-hub. */
export const HUBSPOT_CALL_DISPOSITIONS: Record<string, string> = {
  'f240bbac-87c9-4f6e-bf70-924b57d47db7': 'Conectado',
  '9d9162e7-6cf3-4944-bf63-4dff82258764': 'Ocupado',
  '73a0d17f-1163-4015-bdd5-ec830791da20': 'Sem resposta',
  'b2cf5968-551e-4856-9783-52b3da59a7d0': 'Deixou correio de voz',
  'a4c4c377-d246-4b32-a13b-75a56a4cd0ff': 'Deixou mensagem ao vivo',
  '17b47fee-58de-441e-a44c-c6300d46f273': 'Número errado',
};

export const HUBSPOT_MEETING_OUTCOMES: Record<string, string> = {
  SCHEDULED: 'Agendada',
  COMPLETED: 'Concluída',
  RESCHEDULED: 'Remarcada',
  NO_SHOW: 'Não compareceu',
  CANCELED: 'Cancelada',
};

export const HUBSPOT_TASK_STATUS: Record<string, string> = {
  NOT_STARTED: 'Não iniciada',
  IN_PROGRESS: 'Em andamento',
  WAITING: 'Aguardando',
  DEFERRED: 'Adiada',
  COMPLETED: 'Concluída',
};

export interface HubSpotActivityRow {
  id: string;
  kind: HubSpotActivityKind;
  hubspotId: string;
  occurredAt: string; // ISO UTC
  title: string;
  body: string;
  outcome: string;
  durationMin: number | null;
  status: string;
  ownerName: string;
  ownerEmail: string;
  contactId: string | null;
  companyId: string | null;
  dealId: string | null;
  metadata: Record<string, unknown>;
}

export interface HubSpotObject {
  id: string;
  properties?: Record<string, string | null | undefined>;
  associations?: Record<string, { results?: Array<{ id: string }> }>;
}

export interface HubSpotIdResolver {
  contact(hubspotId: string): string | null;
  company(hubspotId: string): string | null;
  deal(hubspotId: string): string | null;
}

export type OwnerLookup = (hubspotOwnerId: string) => { name: string; email: string } | null;

const BODY_MAX = 4000;

/** Texto puro a partir do HTML das notas/reuniões do HubSpot (sem tags, entidades básicas). */
export function htmlToText(html: string): string {
  return String(html || '')
    .replace(/<\s*(br|\/p|\/div|\/li)\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const assocIds = (o: HubSpotObject, key: string): string[] => (o.associations?.[key]?.results || []).map((r) => String(r.id)).filter(Boolean);
const firstResolved = (ids: string[], fn: (id: string) => string | null): string | null => {
  for (const id of ids) {
    const v = fn(id);
    if (v) return v;
  }
  return null;
};
const isoOf = (v: unknown): string | null => {
  if (v === null || v === undefined || v === '') return null;
  const s = String(v);
  const t = /^\d+$/.test(s) ? Number(s) : Date.parse(s);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};

/** Converte um objeto do HubSpot numa linha do histórico. null = inválido (sem data). */
export function mapHubSpotActivity(
  kind: HubSpotActivityKind,
  o: HubSpotObject,
  ids: HubSpotIdResolver,
  owner: OwnerLookup = () => null
): HubSpotActivityRow | null {
  const p = o.properties || {};
  if (!o.id) return null;
  const occurredAt = isoOf(kind === 'MEETING' ? p.hs_meeting_start_time || p.hs_timestamp : p.hs_timestamp);
  if (!occurredAt) return null;
  const hsContacts = assocIds(o, 'contacts');
  const hsCompanies = assocIds(o, 'companies');
  const hsDeals = assocIds(o, 'deals');
  const contactIds = Array.from(new Set(hsContacts.map((id) => ids.contact(id)).filter((x): x is string => !!x)));
  const ow = p.hubspot_owner_id ? owner(String(p.hubspot_owner_id)) : null;
  let title = '';
  let body = '';
  let outcome = '';
  let durationMin: number | null = null;
  let status = '';
  const metadata: Record<string, unknown> = { source: 'HUBSPOT_IMPORT', hubspotId: o.id, hubspotOwnerId: p.hubspot_owner_id || null };
  if (contactIds.length > 1) metadata.contactIds = contactIds;
  if (kind === 'CALL') {
    outcome = HUBSPOT_CALL_DISPOSITIONS[String(p.hs_call_disposition || '')] || '';
    const ms = Number(p.hs_call_duration);
    durationMin = Number.isFinite(ms) && ms > 0 ? Math.max(1, Math.round(ms / 60000)) : null;
    title = String(p.hs_call_title || '').trim() || `Chamada${outcome ? ` — ${outcome}` : ''}`;
    body = htmlToText(String(p.hs_call_body || ''));
    metadata.direction = p.hs_call_direction || null;
  } else if (kind === 'NOTE') {
    body = htmlToText(String(p.hs_note_body || ''));
    title = body.split('\n')[0].slice(0, 120) || 'Nota';
  } else if (kind === 'MEETING') {
    title = String(p.hs_meeting_title || '').trim() || 'Reunião';
    body = htmlToText(String(p.hs_meeting_body || ''));
    outcome = HUBSPOT_MEETING_OUTCOMES[String(p.hs_meeting_outcome || '').toUpperCase()] || '';
    const end = isoOf(p.hs_meeting_end_time);
    if (end) {
      metadata.endAt = end;
      const d = Math.round((Date.parse(end) - Date.parse(occurredAt)) / 60000);
      if (d > 0 && d < 24 * 60) durationMin = d;
    }
    if (p.hs_meeting_location) metadata.location = String(p.hs_meeting_location).slice(0, 200);
  } else {
    title = String(p.hs_task_subject || '').trim() || 'Tarefa';
    body = htmlToText(String(p.hs_task_body || ''));
    status = HUBSPOT_TASK_STATUS[String(p.hs_task_status || '').toUpperCase()] || String(p.hs_task_status || '');
    metadata.priority = p.hs_task_priority || null;
    metadata.taskType = p.hs_task_type || null;
    const done = isoOf(p.hs_task_completion_date);
    if (done) metadata.completedAt = done;
  }
  return {
    id: `hs-${kind.toLowerCase()}-${o.id}`,
    kind,
    hubspotId: o.id,
    occurredAt,
    title: title.slice(0, 300),
    body: body.slice(0, BODY_MAX),
    outcome,
    durationMin,
    status,
    ownerName: ow?.name || '',
    ownerEmail: ow?.email || '',
    contactId: contactIds[0] || null,
    companyId: firstResolved(hsCompanies, (id) => ids.company(id)),
    dealId: firstResolved(hsDeals, (id) => ids.deal(id)),
    metadata,
  };
}

// ----------------------------------------------------------------------------
// Armazenamento
// ----------------------------------------------------------------------------
export interface ActivityRecordRef {
  contactId?: string | null;
  companyId?: string | null;
  dealId?: string | null;
}

export interface ImportCursor {
  kind: string;
  after: string | null;
  done: boolean;
  read: number;
  imported: number;
  skipped: number;
  updatedAt: string;
}

export interface HubSpotActivityStore {
  insertMany(rows: HubSpotActivityRow[]): Promise<number>;
  listForRecord(ref: ActivityRecordRef, limit?: number): Promise<HubSpotActivityRow[]>;
  listByKind(kind: HubSpotActivityKind, range: { fromIso?: string; toIso?: string }, limit?: number): Promise<HubSpotActivityRow[]>;
  countByKind(): Promise<Record<string, number>>;
  getCursor(kind: string): Promise<ImportCursor | null>;
  saveCursor(c: ImportCursor): Promise<void>;
}

const matchesRef = (r: HubSpotActivityRow, ref: ActivityRecordRef) =>
  (!!ref.contactId && (r.contactId === ref.contactId || (Array.isArray(r.metadata.contactIds) && (r.metadata.contactIds as string[]).includes(ref.contactId)))) ||
  (!!ref.companyId && r.companyId === ref.companyId) ||
  (!!ref.dealId && r.dealId === ref.dealId);

export class MemoryHubSpotActivityStore implements HubSpotActivityStore {
  rows = new Map<string, HubSpotActivityRow>();
  cursors = new Map<string, ImportCursor>();
  async insertMany(rows: HubSpotActivityRow[]) {
    let n = 0;
    for (const r of rows) {
      if (this.rows.has(r.id)) continue;
      this.rows.set(r.id, r);
      n++;
    }
    return n;
  }
  async listForRecord(ref: ActivityRecordRef, limit = 200) {
    return Array.from(this.rows.values())
      .filter((r) => matchesRef(r, ref))
      .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))
      .slice(0, limit);
  }
  async listByKind(kind: HubSpotActivityKind, range: { fromIso?: string; toIso?: string }, limit = 5000) {
    return Array.from(this.rows.values())
      .filter((r) => r.kind === kind && (!range.fromIso || r.occurredAt >= range.fromIso) && (!range.toIso || r.occurredAt <= range.toIso))
      .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))
      .slice(0, limit);
  }
  async countByKind() {
    const out: Record<string, number> = {};
    for (const r of this.rows.values()) out[r.kind] = (out[r.kind] || 0) + 1;
    return out;
  }
  async getCursor(kind: string) {
    return this.cursors.get(kind) || null;
  }
  async saveCursor(c: ImportCursor) {
    this.cursors.set(c.kind, { ...c });
  }
}

export const HUBSPOT_ACTIVITY_DDL = `
CREATE TABLE IF NOT EXISTS crm_hubspot_activities (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  hubspot_id TEXT NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  outcome TEXT NOT NULL DEFAULT '',
  duration_min INTEGER,
  status TEXT NOT NULL DEFAULT '',
  owner_name TEXT NOT NULL DEFAULT '',
  owner_email TEXT NOT NULL DEFAULT '',
  contact_id TEXT,
  company_id TEXT,
  deal_id TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  imported_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_crm_hs_act_contact ON crm_hubspot_activities (contact_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_crm_hs_act_company ON crm_hubspot_activities (company_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_crm_hs_act_deal ON crm_hubspot_activities (deal_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_crm_hs_act_kind ON crm_hubspot_activities (kind, occurred_at DESC);
CREATE TABLE IF NOT EXISTS crm_hubspot_import_cursors (
  kind TEXT PRIMARY KEY,
  after_token TEXT,
  done BOOLEAN NOT NULL DEFAULT FALSE,
  read_count INTEGER NOT NULL DEFAULT 0,
  imported_count INTEGER NOT NULL DEFAULT 0,
  skipped_count INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
`;

type Q = { query: (text: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }> };

function rowToActivity(r: any): HubSpotActivityRow {
  return {
    id: r.id,
    kind: r.kind,
    hubspotId: r.hubspot_id,
    occurredAt: new Date(r.occurred_at).toISOString(),
    title: r.title,
    body: r.body,
    outcome: r.outcome,
    durationMin: r.duration_min === null || r.duration_min === undefined ? null : Number(r.duration_min),
    status: r.status,
    ownerName: r.owner_name,
    ownerEmail: r.owner_email,
    contactId: r.contact_id,
    companyId: r.company_id,
    dealId: r.deal_id,
    metadata: r.metadata || {},
  };
}

export class PostgresHubSpotActivityStore implements HubSpotActivityStore {
  private ready: Promise<void> | null = null;
  constructor(private readonly q: Q | null = getPostgresPool()) {}
  private async db(): Promise<Q> {
    if (!this.q) throw new Error('HUBSPOT_ACTIVITY_STORE_UNAVAILABLE');
    if (!this.ready) {
      this.ready = runGuardedDdl(this.q, HUBSPOT_ACTIVITY_DDL).then(
        () => undefined,
        (e) => {
          this.ready = null;
          throw e;
        }
      );
    }
    await this.ready;
    return this.q;
  }
  async insertMany(rows: HubSpotActivityRow[]) {
    if (!rows.length) return 0;
    const db = await this.db();
    let n = 0;
    for (let i = 0; i < rows.length; i += 100) {
      const chunk = rows.slice(i, i + 100);
      const vals: unknown[] = [];
      const tuples = chunk.map((r) => {
        const base = vals.length;
        vals.push(r.id, r.kind, r.hubspotId, r.occurredAt, r.title, r.body, r.outcome, r.durationMin, r.status, r.ownerName, r.ownerEmail, r.contactId, r.companyId, r.dealId, JSON.stringify(r.metadata));
        return `(${Array.from({ length: 15 }, (_, k) => `$${base + k + 1}${k === 14 ? '::jsonb' : ''}`).join(',')})`;
      });
      const res = await db.query(
        `INSERT INTO crm_hubspot_activities (id, kind, hubspot_id, occurred_at, title, body, outcome, duration_min, status, owner_name, owner_email, contact_id, company_id, deal_id, metadata)
         VALUES ${tuples.join(',')} ON CONFLICT (id) DO NOTHING`,
        vals
      );
      n += res.rowCount || 0;
    }
    return n;
  }
  async listForRecord(ref: ActivityRecordRef, limit = 200) {
    const conds: string[] = [];
    const vals: unknown[] = [];
    if (ref.contactId) {
      vals.push(ref.contactId);
      conds.push(`contact_id = $${vals.length}`);
      conds.push(`metadata->'contactIds' ? $${vals.length}`);
    }
    if (ref.companyId) {
      vals.push(ref.companyId);
      conds.push(`company_id = $${vals.length}`);
    }
    if (ref.dealId) {
      vals.push(ref.dealId);
      conds.push(`deal_id = $${vals.length}`);
    }
    if (!conds.length) return [];
    vals.push(Math.min(Math.max(1, limit), 500));
    const r = await (await this.db()).query(
      `SELECT * FROM crm_hubspot_activities WHERE ${conds.join(' OR ')} ORDER BY occurred_at DESC LIMIT $${vals.length}`,
      vals
    );
    return r.rows.map(rowToActivity);
  }
  async listByKind(kind: HubSpotActivityKind, range: { fromIso?: string; toIso?: string }, limit = 5000) {
    const vals: unknown[] = [kind];
    let where = 'kind = $1';
    if (range.fromIso) {
      vals.push(range.fromIso);
      where += ` AND occurred_at >= $${vals.length}`;
    }
    if (range.toIso) {
      vals.push(range.toIso);
      where += ` AND occurred_at <= $${vals.length}`;
    }
    vals.push(Math.min(Math.max(1, limit), 20000));
    const r = await (await this.db()).query(`SELECT * FROM crm_hubspot_activities WHERE ${where} ORDER BY occurred_at DESC LIMIT $${vals.length}`, vals);
    return r.rows.map(rowToActivity);
  }
  async countByKind() {
    const r = await (await this.db()).query(`SELECT kind, COUNT(*)::int AS n FROM crm_hubspot_activities GROUP BY kind`);
    const out: Record<string, number> = {};
    for (const row of r.rows) out[row.kind] = Number(row.n);
    return out;
  }
  async getCursor(kind: string) {
    const r = await (await this.db()).query(`SELECT * FROM crm_hubspot_import_cursors WHERE kind = $1`, [kind]);
    const row = r.rows[0];
    if (!row) return null;
    return {
      kind: row.kind,
      after: row.after_token,
      done: row.done === true,
      read: Number(row.read_count),
      imported: Number(row.imported_count),
      skipped: Number(row.skipped_count),
      updatedAt: new Date(row.updated_at).toISOString(),
    };
  }
  async saveCursor(c: ImportCursor) {
    await (await this.db()).query(
      `INSERT INTO crm_hubspot_import_cursors (kind, after_token, done, read_count, imported_count, skipped_count, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,NOW())
       ON CONFLICT (kind) DO UPDATE SET after_token = EXCLUDED.after_token, done = EXCLUDED.done, read_count = EXCLUDED.read_count,
         imported_count = EXCLUDED.imported_count, skipped_count = EXCLUDED.skipped_count, updated_at = NOW()`,
      [c.kind, c.after, c.done, c.read, c.imported, c.skipped]
    );
  }
}

let defaultStore: HubSpotActivityStore | null = null;
export function getDefaultHubSpotActivityStore(): HubSpotActivityStore {
  if (!defaultStore) defaultStore = isPostgresEnabled() ? new PostgresHubSpotActivityStore() : new MemoryHubSpotActivityStore();
  return defaultStore;
}
export function setDefaultHubSpotActivityStoreForTests(s: HubSpotActivityStore | null): void {
  defaultStore = s;
}

// ----------------------------------------------------------------------------
// Importação em lotes (retomável pelo cursor)
// ----------------------------------------------------------------------------
export interface HubSpotPage {
  results: HubSpotObject[];
  nextAfter: string | null;
}

export interface ActivityImportBatchResult {
  kind: HubSpotActivityKind;
  pages: number;
  read: number;
  imported: number;
  duplicates: number;
  /** Já existiam no STI-hub: não viraram registro novo, só completaram o existente. */
  complemented: number;
  skippedUnlinked: number;
  invalid: number;
  done: boolean;
  dryRun: boolean;
}

/**
 * Lê até `maxPages` páginas do tipo a partir do cursor salvo e grava as atividades ligadas
 * a algum contato/empresa/negócio do STI-hub. dryRun: só conta, não grava nem move o cursor.
 */
export async function importHubSpotActivityBatch(opts: {
  kind: HubSpotActivityKind;
  store: HubSpotActivityStore;
  fetchPage: (after: string | null) => Promise<HubSpotPage>;
  ids: HubSpotIdResolver;
  owner?: OwnerLookup;
  maxPages?: number;
  dryRun?: boolean;
  restart?: boolean;
  /** Regra 17/12: atividade que já existe no STI-hub é complementada, não duplicada. */
  existing?: {
    match: (row: HubSpotActivityRow) => ExistingActivity | null;
    complement: (ex: ExistingActivity, row: HubSpotActivityRow) => void | Promise<void>;
  };
}): Promise<ActivityImportBatchResult> {
  const dryRun = opts.dryRun === true;
  const cursor = opts.restart ? null : await opts.store.getCursor(opts.kind);
  const res: ActivityImportBatchResult = { kind: opts.kind, pages: 0, read: 0, imported: 0, duplicates: 0, complemented: 0, skippedUnlinked: 0, invalid: 0, done: false, dryRun };
  if (cursor?.done && !opts.restart) return { ...res, done: true };
  let after = cursor?.after || null;
  const maxPages = Math.max(1, Math.min(opts.maxPages ?? 20, 200));
  while (res.pages < maxPages) {
    const page = await opts.fetchPage(after);
    res.pages++;
    const rows: HubSpotActivityRow[] = [];
    for (const o of page.results || []) {
      res.read++;
      const row = mapHubSpotActivity(opts.kind, o, opts.ids, opts.owner);
      if (!row) {
        res.invalid++;
        continue;
      }
      if (!row.contactId && !row.companyId && !row.dealId) {
        res.skippedUnlinked++;
        continue;
      }
      const ex = opts.existing?.match(row) || null;
      if (ex) {
        res.complemented++;
        if (!dryRun) await opts.existing!.complement(ex, row);
        continue;
      }
      rows.push(row);
    }
    if (!dryRun) {
      const n = await opts.store.insertMany(rows);
      res.imported += n;
      res.duplicates += rows.length - n;
    } else res.imported += rows.length;
    after = page.nextAfter;
    if (!after) {
      res.done = true;
      break;
    }
  }
  if (!dryRun) {
    await opts.store.saveCursor({
      kind: opts.kind,
      after,
      done: res.done,
      read: (cursor?.read || 0) + res.read,
      imported: (cursor?.imported || 0) + res.imported,
      skipped: (cursor?.skipped || 0) + res.skippedUnlinked + res.invalid,
      updatedAt: new Date().toISOString(),
    });
  }
  return res;
}

// ----------------------------------------------------------------------------
// Cliente do HubSpot (fetch injetável; testes nunca saem para a rede)
// ----------------------------------------------------------------------------
export type HubSpotFetch = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<any>;
}>;

export const HUBSPOT_API = 'https://api.hubapi.com';

export function hubspotImportToken(): string | null {
  const t = String(process.env.HUBSPOT_PRIVATE_APP_TOKEN || '').trim();
  // Aceita token de app privado (pat-...) e chave de serviço do HubSpot (formato novo): só exige
  // um valor sem espaços e de tamanho plausível; quem valida de fato é a API do HubSpot.
  return /^[A-Za-z0-9._:-]{20,512}$/.test(t) ? t : null;
}

export class HubSpotApiError extends Error {
  constructor(readonly status: number) {
    super(`HUBSPOT_API_${status}`);
  }
}

export function makeHubSpotClient(token: string, fetchFn: HubSpotFetch) {
  const call = async (path: string, init?: { method?: string; body?: unknown }) => {
    const res = await fetchFn(`${HUBSPOT_API}${path}`, {
      method: init?.method || 'GET',
      headers: { Authorization: `Bearer ${token}`, ...(init?.body ? { 'Content-Type': 'application/json' } : {}) },
      body: init?.body ? JSON.stringify(init.body) : undefined,
    });
    if (!res.ok) throw new HubSpotApiError(res.status);
    return res.json();
  };
  return {
    /** Uma página (100) de um objeto de atividade, com associações. */
    async page(object: string, properties: string[], after: string | null): Promise<HubSpotPage> {
      const q = new URLSearchParams({ limit: '100', properties: properties.join(','), associations: 'contacts,companies,deals', archived: 'false' });
      if (after) q.set('after', after);
      const j = await call(`/crm/v3/objects/${object}?${q.toString()}`);
      return { results: Array.isArray(j?.results) ? j.results : [], nextAfter: j?.paging?.next?.after ? String(j.paging.next.after) : null };
    },
    /** Lê propriedades de até 100 registros (contatos/empresas/negócios) de uma vez. */
    async batchRead(object: 'contacts' | 'companies' | 'deals', ids: string[], properties: string[]): Promise<Array<{ id: string; properties: Record<string, string | null> }>> {
      if (!ids.length) return [];
      const j = await call(`/crm/v3/objects/${object}/batch/read`, { method: 'POST', body: { properties, inputs: ids.map((id) => ({ id })) } });
      return Array.isArray(j?.results) ? j.results : [];
    },
    async owners(): Promise<Array<{ id: string; email: string; firstName: string; lastName: string }>> {
      const out: Array<{ id: string; email: string; firstName: string; lastName: string }> = [];
      let after: string | null = null;
      do {
        const q = new URLSearchParams({ limit: '100', archived: 'false' });
        if (after) q.set('after', after);
        const j = await call(`/crm/v3/owners?${q.toString()}`);
        for (const o of Array.isArray(j?.results) ? j.results : []) out.push({ id: String(o.id), email: String(o.email || ''), firstName: String(o.firstName || ''), lastName: String(o.lastName || '') });
        after = j?.paging?.next?.after ? String(j.paging.next.after) : null;
      } while (after);
      return out;
    },
  };
}
export type HubSpotClient = ReturnType<typeof makeHubSpotClient>;

/** Normaliza nome de empresa/negócio para casar sem acento, caixa e pontuação. */
export function normName(s: string): string {
  return String(s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Resolve ids do HubSpot para ids do STI-hub:
 *  - pelo hs_object_id guardado em customProperties (negócios, e onde existir);
 *  - senão, lê o registro no HubSpot (e-mail do contato, domínio/nome da empresa, nome do negócio)
 *    e casa com o STI-hub. Ambíguo (2+ candidatos) = não liga.
 * `prefetch` busca em lote os ids de uma página antes de mapear.
 */
export function makeIdResolver(
  local: {
    contacts: Array<{ id: string; email?: string | null; customProperties?: Record<string, unknown> }>;
    companies: Array<{ id: string; name: string; domain?: string | null; customProperties?: Record<string, unknown> }>;
    deals: Array<{ id: string; title: string; customProperties?: Record<string, unknown> }>;
  },
  client: Pick<HubSpotClient, 'batchRead'>
) {
  const byHs = (rows: Array<{ id: string; customProperties?: Record<string, unknown> }>) => {
    const m = new Map<string, string>();
    for (const r of rows) {
      const hs = r.customProperties?.hs_object_id;
      if (hs !== undefined && hs !== null && String(hs).trim()) m.set(String(hs).trim(), r.id);
    }
    return m;
  };
  const unique = <T>(pairs: Array<[string, T]>) => {
    const m = new Map<string, T | null>();
    for (const [k, v] of pairs) {
      if (!k) continue;
      m.set(k, m.has(k) ? null : v);
    }
    return m;
  };
  const hsContact = byHs(local.contacts);
  const hsCompany = byHs(local.companies);
  const hsDeal = byHs(local.deals);
  const contactByEmail = unique(local.contacts.map((c) => [String(c.email || '').trim().toLowerCase(), c.id] as [string, string]));
  const companyByDomain = unique(local.companies.map((c) => [String(c.domain || '').trim().toLowerCase().replace(/^www\./, ''), c.id] as [string, string]));
  const companyByName = unique(local.companies.map((c) => [normName(c.name), c.id] as [string, string]));
  const dealByName = unique(local.deals.map((d) => [normName(d.title), d.id] as [string, string]));
  const cache = { contacts: new Map<string, string | null>(), companies: new Map<string, string | null>(), deals: new Map<string, string | null>() };

  const resolver: HubSpotIdResolver = {
    contact: (id) => hsContact.get(id) || cache.contacts.get(id) || null,
    company: (id) => hsCompany.get(id) || cache.companies.get(id) || null,
    deal: (id) => hsDeal.get(id) || cache.deals.get(id) || null,
  };

  async function prefetch(objects: HubSpotObject[]): Promise<void> {
    const need = { contacts: new Set<string>(), companies: new Set<string>(), deals: new Set<string>() };
    for (const o of objects) {
      for (const id of assocIds(o, 'contacts')) if (!hsContact.has(id) && !cache.contacts.has(id)) need.contacts.add(id);
      for (const id of assocIds(o, 'companies')) if (!hsCompany.has(id) && !cache.companies.has(id)) need.companies.add(id);
      for (const id of assocIds(o, 'deals')) if (!hsDeal.has(id) && !cache.deals.has(id)) need.deals.add(id);
    }
    const chunks = (s: Set<string>) => {
      const a = Array.from(s);
      const out: string[][] = [];
      for (let i = 0; i < a.length; i += 100) out.push(a.slice(i, i + 100));
      return out;
    };
    for (const ids of chunks(need.contacts)) {
      const rows = await client.batchRead('contacts', ids, ['email']);
      for (const id of ids) cache.contacts.set(id, null);
      for (const r of rows) cache.contacts.set(String(r.id), contactByEmail.get(String(r.properties?.email || '').trim().toLowerCase()) || null);
    }
    for (const ids of chunks(need.companies)) {
      const rows = await client.batchRead('companies', ids, ['domain', 'name']);
      for (const id of ids) cache.companies.set(id, null);
      for (const r of rows) {
        const dom = String(r.properties?.domain || '').trim().toLowerCase().replace(/^www\./, '');
        cache.companies.set(String(r.id), (dom && companyByDomain.get(dom)) || companyByName.get(normName(String(r.properties?.name || ''))) || null);
      }
    }
    for (const ids of chunks(need.deals)) {
      const rows = await client.batchRead('deals', ids, ['dealname']);
      for (const id of ids) cache.deals.set(id, null);
      for (const r of rows) cache.deals.set(String(r.id), dealByName.get(normName(String(r.properties?.dealname || ''))) || null);
    }
  }

  return { resolver, prefetch };
}

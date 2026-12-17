// CISO 15/12/2026: checagem SÓ LEITURA de coerência entre o estado (crm_state_v1) e as tabelas
// espelho (crm_contacts, crm_companies, crm_deals). Não faz limpeza automática.
import type { CrmDatabaseState } from '../../db/types';
import type { PgQueryable } from '../../db/postgres';

export const MIRROR_ORPHAN_TABLES = [
  { table: 'crm_contacts', collection: 'contacts' },
  { table: 'crm_companies', collection: 'companies' },
  { table: 'crm_deals', collection: 'deals' },
] as const;

export const MIRROR_ORPHAN_LIST_LIMIT = 500;

export interface MirrorOrphanTableReport {
  table: string;
  collection: string;
  stateCount: number;
  mirrorCount: number;
  /** Linhas do espelho que não existem no estado (órfãs), até MIRROR_ORPHAN_LIST_LIMIT ids. */
  orphanInMirror: string[];
  orphanInMirrorCount: number;
  /** Dessas órfãs, quantas têm tombstone (serão apagadas pelo próximo save). */
  orphanInMirrorTombstoned: number;
  /** Ids do estado que faltam no espelho, até MIRROR_ORPHAN_LIST_LIMIT ids. */
  missingInMirror: string[];
  missingInMirrorCount: number;
}

export interface MirrorOrphanReport {
  checkedAt: string;
  readOnly: true;
  tables: MirrorOrphanTableReport[];
  totals: { orphanInMirror: number; missingInMirror: number };
}

/** Comparação pura (testável sem banco). */
export function compareMirrorIds(
  stateIds: Iterable<string>,
  mirrorIds: Iterable<string>,
  tombstoneIds: Set<string>,
  limit = MIRROR_ORPHAN_LIST_LIMIT
): Omit<MirrorOrphanTableReport, 'table' | 'collection'> {
  const state = new Set<string>();
  for (const id of stateIds) if (id) state.add(String(id));
  const mirror = new Set<string>();
  for (const id of mirrorIds) if (id) mirror.add(String(id));
  const orphans = [...mirror].filter((id) => !state.has(id)).sort();
  const missing = [...state].filter((id) => !mirror.has(id)).sort();
  return {
    stateCount: state.size,
    mirrorCount: mirror.size,
    orphanInMirror: orphans.slice(0, limit),
    orphanInMirrorCount: orphans.length,
    orphanInMirrorTombstoned: orphans.filter((id) => tombstoneIds.has(id)).length,
    missingInMirror: missing.slice(0, limit),
    missingInMirrorCount: missing.length,
  };
}

function idsOf(arr: unknown): string[] {
  if (!Array.isArray(arr)) return [];
  return arr
    .map((r) => (r && typeof r === 'object' && (r as { id?: unknown }).id != null ? String((r as { id: unknown }).id) : ''))
    .filter(Boolean);
}

/** Lê o estado gravado no banco e os ids de cada espelho. Apenas SELECT. */
export async function checkMirrorOrphans(db: PgQueryable, fallbackState?: CrmDatabaseState): Promise<MirrorOrphanReport> {
  const kv = await db.query('SELECT payload FROM crm_kv_store WHERE key = $1 LIMIT 1', ['crm_state_v1']);
  const state = ((kv.rows && kv.rows[0] && kv.rows[0].payload) || fallbackState || {}) as CrmDatabaseState;
  const tables: MirrorOrphanTableReport[] = [];
  for (const spec of MIRROR_ORPHAN_TABLES) {
    const res = await db.query('SELECT id FROM ' + spec.table);
    const mirrorIds = (res.rows || []).map((r: { id: unknown }) => String(r.id));
    const stateIds = idsOf((state as unknown as Record<string, unknown>)[spec.collection]);
    const bucket = state.recordTombstones ? state.recordTombstones[spec.collection] : undefined;
    const tomb = new Set<string>(bucket && typeof bucket === 'object' ? Object.keys(bucket) : []);
    tables.push({ table: spec.table, collection: spec.collection, ...compareMirrorIds(stateIds, mirrorIds, tomb) });
  }
  return {
    checkedAt: new Date().toISOString(),
    readOnly: true,
    tables,
    totals: {
      orphanInMirror: tables.reduce((a, t) => a + t.orphanInMirrorCount, 0),
      missingInMirror: tables.reduce((a, t) => a + t.missingInMirrorCount, 0),
    },
  };
}

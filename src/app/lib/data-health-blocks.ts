// Data Health em blocos de 500 (tela). Funções puras: montagem de URL e junção de blocos.
export const DH_BLOCK_SIZE = 500;

export type DhRecordKind = 'INCOMPLETE_CONTACTS' | 'INCOMPLETE_COMPANIES' | 'INVALID_CONTACTS' | 'PROTECTED_BRANCHES';

export function dhRecordsUrl(kind: DhRecordKind, cursor?: string | null): string {
  const qs = new URLSearchParams();
  qs.set('kind', kind);
  qs.set('limit', String(DH_BLOCK_SIZE));
  if (cursor) qs.set('cursor', cursor);
  return '/api/data-health/records?' + qs.toString();
}

export const DH_COUNTS_URL = '/api/data-health/records/counts';

/** Primeiro bloco (sem kind) traz os dois tipos; "mais 500" pede um tipo só a partir do cursor. */
export function dhDuplicatesUrl(kind?: 'contact' | 'company', cursor?: string | null): string {
  const qs = new URLSearchParams();
  qs.set('limit', String(DH_BLOCK_SIZE));
  if (kind) qs.set('kind', kind);
  if (cursor) qs.set('cursor', cursor);
  return '/api/data-health/duplicates?' + qs.toString();
}

export type DhBlockStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface DhBlockState<T> {
  status: DhBlockStatus;
  rows: T[];
  total: number;
  nextCursor: string | null;
  /** Erro no "carregar mais": mantém o que já foi carregado. */
  moreError: boolean;
}

export function dhBlockInitial<T>(): DhBlockState<T> {
  return { status: 'idle', rows: [], total: 0, nextCursor: null, moreError: false };
}

/** Junta um bloco novo sem repetir linhas (mesma chave) e sem passar do total informado. */
export function dhAppendBlock<T>(
  prev: DhBlockState<T>,
  resp: { data?: T[]; total?: number; nextCursor?: string | null },
  keyOf: (row: T) => string,
  append: boolean
): DhBlockState<T> {
  const incoming = Array.isArray(resp.data) ? resp.data : [];
  const base = append ? prev.rows : [];
  const seen = new Set(base.map(keyOf));
  const rows = base.slice();
  for (const r of incoming) {
    const k = keyOf(r);
    if (seen.has(k)) continue;
    seen.add(k);
    rows.push(r);
  }
  const total = Math.max(Number(resp.total) || 0, rows.length);
  return { status: 'ready', rows, total, nextCursor: resp.nextCursor ?? null, moreError: false };
}

/** Texto "Mostrando X de Y" (lista parcial nunca parece completa). */
export function dhShownLabel(shown: number, total: number): string {
  const fmt = (n: number) => n.toLocaleString('pt-BR');
  return shown >= total ? 'Mostrando ' + fmt(total) : 'Mostrando ' + fmt(shown) + ' de ' + fmt(total);
}

/** Lista já em memória (ex.: negócios estagnados): quantos mostrar; cresce em blocos de 500. */
export function dhNextVisible(current: number, total: number): number {
  return Math.min(total, current + DH_BLOCK_SIZE);
}

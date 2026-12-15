// Teto do histórico de auditoria e das fotos de merge (15/12/2026, decisões do Marcéllo 14:43 ET).
// Puro (sem I/O de banco): usado pelo repositório, pela rota de auditoria e pelos testes.

/**
 * Novo teto do log de auditoria de registros do CRM (antes 5.000).
 * O log vive no JSON do estado (crm_kv_store / crm_state_v1), regravado inteiro a cada save.
 * Medição em produção (15/12/2026, só leitura): 4.497 registros, ~1,5 KB cada (texto JSON);
 * estado ~25 MB em texto. Com 20.000 o estado vai a ~49 MB; com 50.000, a ~93 MB.
 * 20.000 dá folga de ~15.500 registros (~3 lotes do tamanho do de 15/12) sem dobrar demais o save.
 */
export const CRM_RECORD_AUDIT_MAX = 20000;
/** A partir desta fração do teto o aviso aparece (log do servidor e Data Health). */
export const CRM_RECORD_AUDIT_WARN_RATIO = 0.8;

export type AuditCapacityLevel = 'OK' | 'WARN' | 'FULL';

export interface AuditCapacityStatus {
  count: number;
  max: number;
  warnAt: number;
  remaining: number;
  /** Percentual usado, com uma casa decimal. */
  usedPercent: number;
  level: AuditCapacityLevel;
  /** Texto em português para o admin; null quando está abaixo de 80%. */
  message: string | null;
}

export function auditCapacityStatus(count: number, max: number = CRM_RECORD_AUDIT_MAX): AuditCapacityStatus {
  const warnAt = Math.ceil(max * CRM_RECORD_AUDIT_WARN_RATIO);
  const level: AuditCapacityLevel = count >= max ? 'FULL' : count >= warnAt ? 'WARN' : 'OK';
  const pct = max > 0 ? Math.round((count / max) * 1000) / 10 : 0;
  const fmt = (n: number) => n.toLocaleString('pt-BR');
  let message: string | null = null;
  if (level === 'FULL') {
    message =
      'O histórico de auditoria chegou ao teto de ' + fmt(max) + ' registros (' + fmt(count) +
      '). Nenhum registro é apagado; planeje o arquivamento em tabela própria.';
  } else if (level === 'WARN') {
    message =
      'O histórico de auditoria está com ' + fmt(count) + ' de ' + fmt(max) + ' registros (' + pct +
      '%). Faltam ' + fmt(Math.max(0, max - count)) + ' para o teto. Nenhum registro é apagado.';
  }
  return { count, max, warnAt, remaining: Math.max(0, max - count), usedPercent: pct, level, message };
}

/** Último nível já avisado no log deste processo (evita repetir o aviso a cada gravação). */
let lastLoggedLevel: AuditCapacityLevel = 'OK';

/**
 * Depois de acrescentar ao log (mais recentes primeiro): nunca remove registro. Se passar do teto,
 * o log continua crescendo e o nível fica FULL. Antes, os mais antigos eram cortados em silêncio.
 * Emite console.warn ao entrar em WARN ou FULL (uma vez por mudança de nível no processo).
 */
export function noteAuditCapacityAfterAppend(count: number, max: number = CRM_RECORD_AUDIT_MAX): AuditCapacityStatus {
  const st = auditCapacityStatus(count, max);
  if (st.level !== 'OK' && st.level !== lastLoggedLevel) {
    console.warn('[crm-audit] ' + st.message);
  }
  lastLoggedLevel = st.level;
  return st;
}

/** Só para testes: zera a memória do aviso no log. */
export function __resetAuditCapacityLogMemo(): void {
  lastLoggedLevel = 'OK';
}

/** Fotos de merge guardadas (as mais antigas já desfeitas saem primeiro ao passar do teto). */
export const COMPANY_MERGE_SNAPSHOT_MAX = 2000;

/**
 * Teto das fotos de merge sem perder desfazer: só fotos que não estão ACTIVE (já desfeitas) podem
 * sair, das mais antigas para as mais novas, e só enquanto a lista passar do teto. Fotos ACTIVE
 * (ainda desfazíveis) ficam todas, mesmo acima do teto. A lista está das mais recentes para as mais antigas.
 * Devolve quantas fotos foram removidas.
 */
export function trimMergeSnapshotsPreservingActive<T extends { status?: string }>(
  list: T[],
  max: number = COMPANY_MERGE_SNAPSHOT_MAX
): number {
  let removed = 0;
  for (let i = list.length - 1; i >= 0 && list.length > max; i--) {
    if (list[i] && list[i].status !== 'ACTIVE') {
      list.splice(i, 1);
      removed++;
    }
  }
  return removed;
}

// ============================================================================
// Perf 18/12/2026 — amostras das requisicoes lentas, gravadas no proprio Postgres.
// O Cloud Run so da a latencia por revisao (sem rota) e a conta de deploy nao le os logs; sem isso
// nao da para saber se a demora de uma tela esta na carga do estado, na rota ou na gravacao.
// Fogo-e-esquece: nunca atrasa nem derruba a requisicao. So grava acima do limite (padrao 400 ms;
// PERF_SAMPLE_MIN_MS=0 desliga). Guarda no maximo 7 dias.
// ============================================================================
import type { Pool } from 'pg';
import { runGuardedDdl } from './schema-guard';

export const PERF_SAMPLES_DDL = `
CREATE TABLE IF NOT EXISTS perf_request_samples (
  id BIGSERIAL PRIMARY KEY,
  at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revision TEXT,
  instance TEXT,
  method TEXT NOT NULL,
  route TEXT NOT NULL,
  status INT,
  total_ms INT NOT NULL,
  load_ms INT,
  cache_hit BOOLEAN,
  persist_ms INT,
  inflight INT
);
CREATE INDEX IF NOT EXISTS perf_request_samples_at_idx ON perf_request_samples (at);
`;

export interface PerfSample {
  method: string;
  route: string;
  status: number;
  totalMs: number;
  loadMs?: number;
  cacheHit?: boolean;
  persistMs?: number;
  inflight?: number;
}

const INSTANCE = Math.random().toString(36).slice(2, 10);
let ready: Promise<boolean> | null = null;
let inserts = 0;

export function perfSampleMinMs(): number {
  const raw = process.env.PERF_SAMPLE_MIN_MS;
  if (raw === undefined || raw === '') return 400;
  const n = Number(raw);
  return Number.isFinite(n) ? n : 400;
}

/** Troca ids do caminho por :id (agrupa /api/deals/deal-hs-123 e /api/deals/deal-hs-456). */
export function normalizePerfRoute(path: string): string {
  const clean = String(path || '/').split('?')[0].replace(/\/+$/, '') || '/';
  return clean
    .split('/')
    .map((seg) => (/\d/.test(seg) && seg.length > 3 ? ':id' : seg))
    .join('/')
    .slice(0, 200);
}

export function shouldRecordPerfSample(totalMs: number): boolean {
  const min = perfSampleMinMs();
  return min > 0 && totalMs >= min;
}

export function recordPerfSample(pool: Pool | null, s: PerfSample): void {
  if (!pool || !shouldRecordPerfSample(s.totalMs)) return;
  if (!ready) {
    ready = runGuardedDdl(pool, PERF_SAMPLES_DDL, { lockTimeoutMs: 1000, statementTimeoutMs: 5000 })
      .then(() => true)
      .catch((err) => {
        console.warn('[perf] tabela perf_request_samples indisponivel:', (err as Error)?.message || err);
        return false;
      });
  }
  void ready
    .then(async (ok) => {
      if (!ok) return;
      await pool.query(
        `INSERT INTO perf_request_samples (revision, instance, method, route, status, total_ms, load_ms, cache_hit, persist_ms, inflight)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [
          process.env.K_REVISION || null,
          INSTANCE,
          s.method,
          s.route,
          s.status,
          Math.round(s.totalMs),
          s.loadMs === undefined ? null : Math.round(s.loadMs),
          s.cacheHit === undefined ? null : s.cacheHit,
          s.persistMs === undefined ? null : Math.round(s.persistMs),
          s.inflight === undefined ? null : s.inflight,
        ]
      );
      inserts += 1;
      if (inserts % 200 === 1) {
        await pool.query(`DELETE FROM perf_request_samples WHERE at < NOW() - INTERVAL '7 days'`);
      }
    })
    .catch(() => {
      /* telemetria nunca derruba a requisicao */
    });
}

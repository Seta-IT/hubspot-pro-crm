// ============================================================================
// CISO 14/12 (c): trava de producao da carga de donos (api-v1:backfill-owners).
// Producao e detectada por DOIS caminhos independentes, e QUALQUER um exige --allow-production:
//  1) AMBIENTE de execucao: NODE_ENV=production, VERCEL=1, VERCEL_ENV production/preview,
//     Cloud Run (K_SERVICE, CLOUD_RUN_JOB, K_REVISION, CLOUD_RUN_EXECUTION, TRUSTED_PROXY_MODE=cloudrun)
//     — a mesma regra de plataforma do app (isProductionRuntime) e as variaveis do Cloud Run;
//  2) BANCO de destino: host em STIHUB_PRODUCTION_DATABASE_HOSTS => producao; host remoto que NAO
//     esteja em STIHUB_NONPRODUCTION_DATABASE_HOSTS tambem conta como producao (fail-closed: banco
//     desconhecido nunca e tratado como teste). So loopback e a allowlist de nao-producao passam sem flag.
// URL invalida ou sem host => producao (fail-closed). A senha da URL nunca entra na mensagem.
// ============================================================================
import { isProductionRuntime } from '../../../lib/platform';

export interface ProductionAssessment {
  production: boolean;
  byEnvironment: string[];
  byDatabase: string[];
  allowed: boolean;
}

const hostList = (raw: unknown) =>
  String(raw || '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);

function hostMatches(host: string, list: string[]): boolean {
  return list.some((h) => host === h || (h.startsWith('.') && host.endsWith(h)));
}

export function environmentProductionReasons(env: NodeJS.ProcessEnv): string[] {
  const r: string[] = [];
  const v = (k: string) => String(env[k] ?? '').trim();
  if (v('NODE_ENV') === 'production') r.push('NODE_ENV=production');
  if (v('VERCEL') === '1') r.push('VERCEL=1');
  if (['production', 'preview'].includes(v('VERCEL_ENV'))) r.push(`VERCEL_ENV=${v('VERCEL_ENV')}`);
  for (const k of ['K_SERVICE', 'K_REVISION', 'CLOUD_RUN_JOB', 'CLOUD_RUN_EXECUTION']) if (v(k)) r.push(`${k} definido (Cloud Run)`);
  if (v('TRUSTED_PROXY_MODE') === 'cloudrun') r.push('TRUSTED_PROXY_MODE=cloudrun');
  if (!r.length && isProductionRuntime(env)) r.push('plataforma de producao (isProductionRuntime)');
  return r;
}

export function databaseProductionReasons(connStr: string | undefined, env: NodeJS.ProcessEnv): string[] {
  let host = '';
  try {
    const u = new URL(String(connStr || ''));
    // CISO 14/12 (revisao): o pg usa o ?host= da URL ANTES do hostname; o destino real e o ?host=.
    host = decodeURIComponent(u.searchParams.get('host') || u.hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  } catch {
    return ['DATABASE_URL invalida (tratada como producao)'];
  }
  if (!host) return ['DATABASE_URL sem host (tratada como producao)'];
  const loopback = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.startsWith('/');
  if (hostMatches(host, hostList(env.STIHUB_PRODUCTION_DATABASE_HOSTS))) return [`banco de destino ${host} listado em STIHUB_PRODUCTION_DATABASE_HOSTS`];
  if (loopback) return [];
  if (hostMatches(host, hostList(env.STIHUB_NONPRODUCTION_DATABASE_HOSTS))) return [];
  return [`banco de destino ${host} nao esta em STIHUB_NONPRODUCTION_DATABASE_HOSTS (desconhecido = producao)`];
}

export function assessBackfillProduction(argv: readonly string[], env: NodeJS.ProcessEnv, connStr: string | undefined): ProductionAssessment {
  const byEnvironment = environmentProductionReasons(env);
  const byDatabase = databaseProductionReasons(connStr, env);
  const production = byEnvironment.length > 0 || byDatabase.length > 0;
  return { production, byEnvironment, byDatabase, allowed: !production || argv.includes('--allow-production') };
}

/** Lanca quando e producao (ambiente OU banco) sem --allow-production. */
export function assertBackfillProductionAllowed(argv: readonly string[], env: NodeJS.ProcessEnv, connStr: string | undefined): ProductionAssessment {
  const a = assessBackfillProduction(argv, env, connStr);
  if (!a.allowed) {
    throw new Error(
      `producao detectada (${[...a.byEnvironment, ...a.byDatabase].join('; ')}): rode num branch do Neon listado em STIHUB_NONPRODUCTION_DATABASE_HOSTS, ou passe --allow-production com OK explicito`
    );
  }
  return a;
}

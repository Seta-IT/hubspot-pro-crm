// ============================================================================
// CISO 14/12 (d): TLS VERIFICADO nos CLIs de migracao/backfill/importacao.
// Nenhum CLI pode desligar a verificacao do certificado do Postgres:
//  - NODE_TLS_REJECT_UNAUTHORIZED=0 no ambiente => recusa (antes de conectar);
//  - sslmode/PGSSLMODE disable|allow|prefer|no-verify ou uselibpqcompat => recusa para host remoto
//    (sem TLS ou TLS sem verificacao); so loopback (localhost/127.0.0.1/::1/socket) pode ficar sem TLS;
//  - host remoto => ssl { rejectUnauthorized: true } SEMPRE (com CA de sslrootcert/PGSSLROOTCERT se houver);
//  - os parametros ssl* saem da URL: o pg sobrescreve o objeto ssl com o que vem da URL, entao a
//    politica fica so no objeto explicito (verificacao de certificado sempre ligada).
// O pool do app (runtime) nao muda aqui; so os CLIs (getPostgresPool em modo migracao usa esta regra).
// ============================================================================
import fs from 'node:fs';

export class InsecureDatabaseTlsError extends Error {
  readonly code = 'INSECURE_DB_TLS';
  constructor(message: string) {
    super(message);
    this.name = 'InsecureDatabaseTlsError';
  }
}

const INSECURE_SSLMODES = new Set(['disable', 'allow', 'prefer', 'no-verify']);
const VERIFYING_SSLMODES = new Set(['require', 'verify-ca', 'verify-full']);

export function isLoopbackDatabaseHost(host: string): boolean {
  const h = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return h === '' || h === 'localhost' || h === '127.0.0.1' || h === '::1' || h.startsWith('/');
}

export interface CliPgConnection {
  connectionString: string;
  ssl: { rejectUnauthorized: true; ca?: string } | undefined;
  host: string;
}

function parseConn(connStr: string): URL {
  try {
    return new URL(connStr);
  } catch {
    throw new InsecureDatabaseTlsError('DATABASE_URL invalida (esperado postgres://...)');
  }
}

/**
 * Configuracao de conexao para CLIs com TLS verificado (fail-closed).
 * Lanca InsecureDatabaseTlsError quando a configuracao desligaria a verificacao do certificado.
 */
export function resolveCliPgConnection(connStr: string, env: NodeJS.ProcessEnv = process.env): CliPgConnection {
  if (String(env.NODE_TLS_REJECT_UNAUTHORIZED ?? '').trim() === '0') {
    throw new InsecureDatabaseTlsError('NODE_TLS_REJECT_UNAUTHORIZED=0 desliga a verificacao de certificado: remova antes de rodar o CLI');
  }
  const url = parseConn(connStr);
  if (!/^postgres(ql)?:$/.test(url.protocol)) throw new InsecureDatabaseTlsError('DATABASE_URL invalida (esperado postgres://...)');
  // CISO 14/12 (revisao): o pg da PRIORIDADE ao parametro ?host= da URL sobre o hostname
  // (pg-connection-string sobrescreve). Loopback so quando TODOS os hosts informados sao loopback;
  // senao "postgres://u@localhost/db?host=remoto&sslmode=disable" iria ao remoto sem TLS.
  const hostParam = url.searchParams.get('host') || '';
  const hosts = [decodeURIComponent(url.hostname || ''), decodeURIComponent(hostParam)].filter((h) => h.trim() !== '');
  const host = decodeURIComponent(hostParam || url.hostname || '');
  const loopback = hosts.length === 0 ? isLoopbackDatabaseHost('') : hosts.every((h) => isLoopbackDatabaseHost(h));
  const urlMode = (url.searchParams.get('sslmode') || '').trim().toLowerCase();
  const envMode = String(env.PGSSLMODE || '').trim().toLowerCase();
  const libpq = (url.searchParams.get('uselibpqcompat') || '').trim().toLowerCase() === 'true';
  for (const mode of [urlMode, envMode]) {
    if (mode && !INSECURE_SSLMODES.has(mode) && !VERIFYING_SSLMODES.has(mode)) {
      throw new InsecureDatabaseTlsError(`sslmode desconhecido (${mode.slice(0, 20)}): use sslmode=verify-full`);
    }
  }
  if (!loopback) {
    if (INSECURE_SSLMODES.has(urlMode) || INSECURE_SSLMODES.has(envMode)) {
      throw new InsecureDatabaseTlsError('sslmode sem verificacao de certificado para banco remoto: use sslmode=verify-full');
    }
    if (libpq) throw new InsecureDatabaseTlsError('uselibpqcompat=true pode desligar a verificacao de certificado: remova da DATABASE_URL');
  }
  const rootCertPath = url.searchParams.get('sslrootcert') || String(env.PGSSLROOTCERT || '').trim();
  for (const k of ['sslmode', 'uselibpqcompat', 'sslrootcert', 'sslcert', 'sslkey', 'ssl']) url.searchParams.delete(k);
  const wantsTls = !loopback || VERIFYING_SSLMODES.has(urlMode) || VERIFYING_SSLMODES.has(envMode);
  let ssl: CliPgConnection['ssl'];
  if (wantsTls) {
    ssl = { rejectUnauthorized: true };
    if (rootCertPath && rootCertPath !== 'system') {
      try {
        ssl.ca = fs.readFileSync(rootCertPath, 'utf8');
      } catch {
        throw new InsecureDatabaseTlsError('sslrootcert/PGSSLROOTCERT ilegivel');
      }
    }
  }
  return { connectionString: url.toString(), ssl, host };
}

/** Opcoes de Pool (pg) para CLIs: TLS verificado ou erro. */
export function cliPgPoolOptions(connStr: string, extra: { max?: number } = {}, env: NodeJS.ProcessEnv = process.env) {
  const c = resolveCliPgConnection(connStr, env);
  return { connectionString: c.connectionString, ssl: c.ssl, max: extra.max ?? 1 };
}

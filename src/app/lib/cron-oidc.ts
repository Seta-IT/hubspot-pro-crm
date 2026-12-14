// ============================================================================
// Validacao criptografica do token OIDC do Cloud Scheduler (Node only).
// iss Google, aud configurada, email = service account, email_verified, exp,
// assinatura RS256 contra JWKS publico do Google. Sem dependencias novas.
// Injetar fetchJwks / now nos testes — nunca bate na rede no unitario.
// ============================================================================

import { createPublicKey, timingSafeEqual, verify } from 'node:crypto';
import { isCronOidcConfigured } from './cron-oidc-config';
import { resolveConfiguredPublicOrigin } from '../../lib/platform';

export const GOOGLE_JWKS_URI = 'https://www.googleapis.com/oauth2/v3/certs';
export const GOOGLE_OIDC_ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);

export interface CronOidcConfig {
  audience: string;
  serviceAccount: string;
}

export interface GoogleJwk {
  kty?: string;
  kid?: string;
  alg?: string;
  use?: string;
  n?: string;
  e?: string;
  [k: string]: unknown;
}

export interface CronOidcDeps {
  now?: () => number;
  fetchJwks?: (uri: string) => Promise<{ keys: GoogleJwk[] }>;
  /** Cache do JWKS (TTL + refetch limitado para kid desconhecido). Sem ele e sem fetchJwks, usa o cache do processo. */
  jwksCache?: JwksCache;
}

// ---------------------------------------------------------------------------
// CISO 14/12 (b): JWKS com cache. Sem cache, cada chamada de cron buscava o JWKS do Google
// (latencia, dependencia externa e amplificacao: um JWT com kid aleatorio forcava um fetch).
//  - chaves ficam em memoria por ttlMs (padrao 1 h);
//  - kid desconhecido com cache valido => refetch, mas no maximo 1 a cada minRefetchIntervalMs
//    (padrao 60 s), contando tambem tentativas que falharam; fora disso => kid recusado;
//  - buscas simultaneas compartilham a mesma promessa;
//  - fail-closed: cache vencido e busca falhou => nenhuma chave (nunca usa chave vencida).
// ---------------------------------------------------------------------------
export const JWKS_DEFAULT_TTL_MS = 60 * 60_000;
export const JWKS_MIN_REFETCH_INTERVAL_MS = 60_000;

export interface JwksCacheOptions {
  fetchJwks: (uri: string) => Promise<{ keys: GoogleJwk[] }>;
  now?: () => number;
  ttlMs?: number;
  minRefetchIntervalMs?: number;
  uri?: string;
}

export interface JwksCache {
  getKey(kid: string): Promise<GoogleJwk | null>;
  /** Numero de buscas feitas (diagnostico/testes). */
  readonly fetchCount: number;
}

/** CISO 14/12 (revisao): so chave RSA de assinatura; se a JWK declarar alg/use, tem que ser RS256/sig. */
export function isUsableRs256Jwk(k: unknown): k is GoogleJwk {
  if (!k || typeof k !== 'object') return false;
  const j = k as { kid?: unknown; kty?: unknown; alg?: unknown; use?: unknown };
  if (typeof j.kid !== 'string' || !j.kid || j.kty !== 'RSA') return false;
  if (j.alg !== undefined && j.alg !== 'RS256') return false;
  if (j.use !== undefined && j.use !== 'sig') return false;
  return true;
}

export function createJwksCache(opts: JwksCacheOptions): JwksCache {
  const now = opts.now || Date.now;
  const ttlMs = Math.max(1_000, opts.ttlMs ?? JWKS_DEFAULT_TTL_MS);
  const minGap = Math.max(0, opts.minRefetchIntervalMs ?? JWKS_MIN_REFETCH_INTERVAL_MS);
  const uri = opts.uri || GOOGLE_JWKS_URI;
  let keys: GoogleJwk[] | null = null;
  let fetchedAt = 0;
  let lastAttemptAt = Number.NEGATIVE_INFINITY;
  let inflight: Promise<void> | null = null;
  let fetchCount = 0;

  const refresh = (): Promise<void> => {
    if (inflight) return inflight;
    lastAttemptAt = now();
    fetchCount += 1;
    inflight = (async () => {
      try {
        const body = await opts.fetchJwks(uri);
        const list = Array.isArray(body?.keys) ? body.keys.filter(isUsableRs256Jwk) : null;
        if (list) {
          keys = list;
          fetchedAt = now();
        }
      } catch {
        // mantem o estado anterior; validade continua sendo conferida por fetchedAt (fail-closed)
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  };
  const fresh = () => keys !== null && now() - fetchedAt < ttlMs;
  const find = (kid: string) => (fresh() ? keys!.find((k) => k.kid === kid) || null : null);

  return {
    get fetchCount() {
      return fetchCount;
    },
    async getKey(kid: string) {
      if (!kid) return null;
      if (!fresh()) {
        // cache vazio ou vencido: busca (respeitando o intervalo minimo entre tentativas, inclusive falhas)
        if (inflight || now() - lastAttemptAt >= minGap) await refresh();
        return find(kid);
      }
      const hit = find(kid);
      if (hit) return hit;
      // kid desconhecido com cache valido: rotacao de chave? refetch limitado.
      if (inflight || now() - lastAttemptAt >= minGap) {
        await refresh();
        return find(kid);
      }
      return null;
    },
  };
}

let processJwksCache: JwksCache | null = null;
function defaultJwksCache(): JwksCache {
  if (!processJwksCache) processJwksCache = createJwksCache({ fetchJwks: defaultFetchJwks });
  return processJwksCache;
}

/** So para testes: descarta o cache do processo. */
export function resetCronOidcJwksCacheForTests(): void {
  processJwksCache = null;
}

const CLOCK_SKEW_MS = 60_000;

export function resolveCronOidcConfig(env: NodeJS.ProcessEnv = process.env): CronOidcConfig | null {
  if (!isCronOidcConfigured(env)) return null;
  const serviceAccount = String(env.CRON_OIDC_SERVICE_ACCOUNT || '').trim();
  const audience =
    String(env.CRON_OIDC_AUDIENCE || '').trim() || resolveConfiguredPublicOrigin(env) || '';
  if (!serviceAccount || !audience) return null;
  return { audience, serviceAccount };
}

function b64urlToBuffer(seg: string): Buffer {
  const padded = seg.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (seg.length % 4)) % 4);
  return Buffer.from(padded, 'base64');
}

function safeJson(buf: Buffer): unknown {
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    return null;
  }
}

function safeEqualString(a: string, b: string): boolean {
  const aa = Buffer.from(a);
  const bb = Buffer.from(b);
  if (aa.length !== bb.length) return false;
  return timingSafeEqual(aa, bb);
}

function audienceMatches(aud: unknown, expected: string): boolean {
  if (typeof aud === 'string') return safeEqualString(aud, expected);
  if (Array.isArray(aud)) return aud.some((item) => typeof item === 'string' && safeEqualString(item, expected));
  return false;
}

async function loadJwk(kid: string, deps: CronOidcDeps): Promise<GoogleJwk | null> {
  if (deps.jwksCache) return deps.jwksCache.getKey(kid);
  const fetchJwks = deps.fetchJwks;
  if (!fetchJwks) return null;
  const body = await fetchJwks(GOOGLE_JWKS_URI);
  const keys = Array.isArray(body?.keys) ? body.keys : [];
  return keys.find((k) => isUsableRs256Jwk(k) && k.kid === kid) || null;
}

export async function verifyGoogleOidcToken(
  token: string,
  cfg: CronOidcConfig,
  deps: CronOidcDeps = {}
): Promise<boolean> {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return false;
    const [hSeg, pSeg, sSeg] = parts;
    const header = safeJson(b64urlToBuffer(hSeg)) as { alg?: string; typ?: string; kid?: string } | null;
    const payload = safeJson(b64urlToBuffer(pSeg)) as Record<string, unknown> | null;
    if (!header || !payload) return false;
    if (header.alg !== 'RS256') return false;
    if (!header.kid || typeof header.kid !== 'string') return false;
    if (typeof payload.iss !== 'string' || !GOOGLE_OIDC_ISSUERS.has(payload.iss)) return false;
    if (!audienceMatches(payload.aud, cfg.audience)) return false;
    if (typeof payload.email !== 'string' || !safeEqualString(payload.email, cfg.serviceAccount)) return false;
    if (payload.email_verified !== true && payload.email_verified !== 'true') return false;

    const now = (deps.now || Date.now)();
    const expMs = Number(payload.exp) * 1000;
    const nbfMs = payload.nbf != null ? Number(payload.nbf) * 1000 : undefined;
    const iatMs = payload.iat != null ? Number(payload.iat) * 1000 : undefined;
    if (!Number.isFinite(expMs) || now - CLOCK_SKEW_MS >= expMs) return false;
    if (nbfMs != null && Number.isFinite(nbfMs) && now + CLOCK_SKEW_MS < nbfMs) return false;
    if (iatMs != null && Number.isFinite(iatMs) && iatMs - CLOCK_SKEW_MS > now) return false;

    const jwk = await loadJwk(header.kid, deps);
    if (!jwk || !jwk.n || !jwk.e) return false;
    const key = createPublicKey({ key: jwk as JsonWebKey, format: 'jwk' });
    const sig = b64urlToBuffer(sSeg);
    return verify('RSA-SHA256', Buffer.from(`${hSeg}.${pSeg}`), key, sig);
  } catch {
    return false;
  }
}

/**
 * Aceita Authorization: Bearer <JWT OIDC do Cloud Scheduler> quando
 * CRON_OIDC_SERVICE_ACCOUNT e a audience estiverem configurados.
 * Fail-closed: qualquer erro, config incompleta ou JWKS ausente => false.
 */
export async function isValidCronOidcBearer(
  authorizationHeader: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
  deps: CronOidcDeps = {}
): Promise<boolean> {
  const cfg = resolveCronOidcConfig(env);
  if (!cfg) return false;
  const m = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(
    String(authorizationHeader || '')
  );
  if (!m) return false;
  // Runtime (sem injecao): JWKS publico do Google via cache do processo (TTL + refetch limitado).
  // Testes podem injetar jwksCache ou fetchJwks (este ultimo sem cache, busca por chamada).
  if (deps.jwksCache || deps.fetchJwks) return verifyGoogleOidcToken(m[1], cfg, deps);
  return verifyGoogleOidcToken(m[1], cfg, { ...deps, jwksCache: defaultJwksCache() });
}

/** CISO 14/12 (revisao): busca do JWKS com timeout (sem isso uma busca pendurada segura todos os crons). */
export const JWKS_FETCH_TIMEOUT_MS = 5_000;

async function defaultFetchJwks(uri: string): Promise<{ keys: GoogleJwk[] }> {
  const res = await fetch(uri, { headers: { Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(JWKS_FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error('jwks_unavailable');
  const body = (await res.json()) as { keys?: GoogleJwk[] };
  if (!Array.isArray(body.keys)) throw new Error('jwks_invalid');
  return { keys: body.keys };
}

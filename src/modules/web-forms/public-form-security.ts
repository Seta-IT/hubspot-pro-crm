import { rateLimitIpKey } from '../../api/client-ip';

/** Origens permitidas no CORS do embed/submit público. Sem curinga. */
export const PUBLIC_FORM_CORS_ORIGINS = [
  'https://setatelecom.com.br',
  'https://www.setatelecom.com.br',
] as const;

const DEV_FORM_CORS_ORIGINS = [
  'http://localhost:3000',
  'http://localhost:3001',
  'http://127.0.0.1:3000',
] as const;

export function publicFormAllowedOrigins(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const set = new Set<string>(PUBLIC_FORM_CORS_ORIGINS);
  const configured = String(env.STI_HUB_PUBLIC_ORIGIN || '').trim().replace(/\/+$/, '');
  if (configured.startsWith('https://') || (env.NODE_ENV !== 'production' && configured.startsWith('http://'))) {
    set.add(configured);
  }
  if (env.NODE_ENV !== 'production') {
    for (const o of DEV_FORM_CORS_ORIGINS) set.add(o);
  }
  return set;
}

export function publicFormCorsOrigin(
  requestOrigin: string | undefined,
  env: NodeJS.ProcessEnv = process.env
): string | undefined {
  const origin = String(requestOrigin || '').trim();
  if (!origin) return undefined;
  return publicFormAllowedOrigins(env).has(origin) ? origin : undefined;
}

export const PUBLIC_FORM_SUBMIT_MAX_BODY_BYTES = 32 * 1024;
export const PUBLIC_FORM_HONEYPOT_FIELD = 'company_website';
export const PUBLIC_FORM_SUBMIT_LIMIT = { max: 8, windowMs: 15 * 60 * 1000 };
export const PUBLIC_FORM_READ_LIMIT = { max: 60, windowMs: 60 * 1000 };

type Bucket = number[];
const buckets = new Map<string, Bucket>();

/** Parecer CISO 30/11: teto de chaves em memoria (muitos IPs nao crescem o Map sem limite). */
const MAX_RATE_LIMIT_KEYS = 20000;
function pruneBuckets(now: number): void {
  const maxWindow = Math.max(PUBLIC_FORM_SUBMIT_LIMIT.windowMs, PUBLIC_FORM_READ_LIMIT.windowMs);
  for (const [k, ts] of buckets) {
    if (!ts.length || ts[ts.length - 1] <= now - maxWindow) buckets.delete(k);
  }
  // Ainda acima do teto: descarta as chaves mais antigas (ordem de insercao do Map).
  for (const k of buckets.keys()) {
    if (buckets.size <= MAX_RATE_LIMIT_KEYS) break;
    buckets.delete(k);
  }
}

export function resetPublicFormRateLimit(): void {
  buckets.clear();
}

export function publicFormRateLimitAllow(
  ip: string | null | undefined,
  kind: 'submit' | 'read' = 'submit',
  now = Date.now()
): { allowed: boolean; retryAfterSec: number } {
  const key = `${kind}:${rateLimitIpKey(ip)}`;
  const cfg = kind === 'submit' ? PUBLIC_FORM_SUBMIT_LIMIT : PUBLIC_FORM_READ_LIMIT;
  const windowStart = now - cfg.windowMs;
  if (buckets.size > MAX_RATE_LIMIT_KEYS) pruneBuckets(now);
  const prev = (buckets.get(key) || []).filter((t) => t > windowStart);
  if (prev.length >= cfg.max) {
    const retryAfterSec = Math.max(1, Math.ceil((prev[0] + cfg.windowMs - now) / 1000));
    buckets.set(key, prev);
    return { allowed: false, retryAfterSec };
  }
  prev.push(now);
  buckets.set(key, prev);
  return { allowed: true, retryAfterSec: 0 };
}

/** Se o honeypot veio preenchido, trata como bot (sucesso silencioso, sem gravar). */
export function isPublicFormHoneypotTripped(values: Record<string, unknown> | undefined): boolean {
  if (!values || typeof values !== 'object') return false;
  const raw = values[PUBLIC_FORM_HONEYPOT_FIELD] ?? values.website ?? values._gotcha;
  return String(raw ?? '').trim().length > 0;
}

export const TURNSTILE_DEFAULT_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
/** O segredo so pode ser enviado a este host (anti-SSRF / vazamento por env errada). */
export const TURNSTILE_VERIFY_ALLOWED_HOSTS = ['challenges.cloudflare.com'] as const;
/** Tamanho maximo documentado do token do Turnstile. */
export const TURNSTILE_TOKEN_MAX_LENGTH = 2048;
export const TURNSTILE_VERIFY_TIMEOUT_MS = 5000;

function captchaSecret(env: NodeJS.ProcessEnv): string {
  return String(env.STI_HUB_FORMS_CAPTCHA_SECRET || env.TURNSTILE_SECRET_KEY || '').trim();
}

/** Hostnames de pagina aceitos no token (os mesmos hosts do CORS do embed, sem porta). */
export function allowedCaptchaHostnames(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const set = new Set<string>();
  for (const o of publicFormAllowedOrigins(env)) {
    try {
      set.add(new URL(o).hostname.toLowerCase());
    } catch {
      // origem invalida: ignora
    }
  }
  return set;
}

/** So https para o host fixo da Cloudflare, sem credencial na URL. Qualquer outra coisa e recusada. */
export function isAllowedCaptchaVerifyUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return (
      u.protocol === 'https:' &&
      !u.username &&
      !u.password &&
      (TURNSTILE_VERIFY_ALLOWED_HOSTS as readonly string[]).includes(u.hostname.toLowerCase())
    );
  } catch {
    return false;
  }
}

/**
 * Config inconsistente (sem expor valores): segredo sem sitekey recusa todos os envios (nao ha widget
 * para gerar token); sitekey sem segredo exibe o widget mas o servidor nao verifica nada.
 */
export function captchaConfigIssue(
  env: NodeJS.ProcessEnv = process.env
): 'SECRET_WITHOUT_SITEKEY' | 'SITEKEY_WITHOUT_SECRET' | 'VERIFY_URL_NOT_ALLOWED' | null {
  const hasSecret = Boolean(captchaSecret(env));
  const hasSiteKey = /^[0-9A-Za-z_-]{1,100}$/.test(String(env.STI_HUB_FORMS_TURNSTILE_SITEKEY || '').trim());
  if (hasSecret && !hasSiteKey) return 'SECRET_WITHOUT_SITEKEY';
  if (!hasSecret && hasSiteKey) return 'SITEKEY_WITHOUT_SECRET';
  const url = String(env.STI_HUB_FORMS_CAPTCHA_VERIFY_URL || '').trim();
  if (hasSecret && url && !isAllowedCaptchaVerifyUrl(url)) return 'VERIFY_URL_NOT_ALLOWED';
  return null;
}

let lastConfigWarn = 0;
/** Registra (no maximo a cada 10 min) a config inconsistente. Nunca registra valores. */
export function warnCaptchaConfigOnce(env: NodeJS.ProcessEnv = process.env, now = Date.now()): void {
  const issue = captchaConfigIssue(env);
  if (!issue || now - lastConfigWarn < 10 * 60 * 1000) return;
  lastConfigWarn = now;
  console.warn(`[STI-hub formularios] CAPTCHA config inconsistente: ${issue}`);
}
export function resetCaptchaConfigWarn(): void {
  lastConfigWarn = 0;
}

/**
 * Verificacao do Turnstile (siteverify da Cloudflare).
 * Sem segredo configurado, o captcha e pulado (honeypot e rate limit continuam ativos).
 * Com segredo: falha fechada (sem token, token grande, URL fora do host da Cloudflare, timeout,
 * resposta invalida, success != true ou hostname fora da lista => recusa). O token e de uso unico
 * (a Cloudflare recusa a reutilizacao). Nunca registra o segredo nem o token.
 */
export async function verifyPublicFormCaptcha(input: {
  token?: string | null;
  remoteIp?: string;
  env?: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
}): Promise<{ ok: boolean; skipped: boolean; error?: string }> {
  const env = input.env || process.env;
  const secret = captchaSecret(env);
  if (!secret) return { ok: true, skipped: true };
  const token = typeof input.token === 'string' ? input.token.trim() : '';
  if (!token) return { ok: false, skipped: false, error: 'CAPTCHA_REQUIRED' };
  if (token.length > TURNSTILE_TOKEN_MAX_LENGTH) return { ok: false, skipped: false, error: 'CAPTCHA_FAILED' };
  // Sem STI_HUB_FORMS_CAPTCHA_VERIFY_URL, usa o siteverify oficial do Turnstile (Cloudflare).
  const endpoint = String(env.STI_HUB_FORMS_CAPTCHA_VERIFY_URL || '').trim() || TURNSTILE_DEFAULT_VERIFY_URL;
  if (!isAllowedCaptchaVerifyUrl(endpoint)) return { ok: false, skipped: false, error: 'CAPTCHA_NOT_CONFIGURED' };
  if (typeof input.fetch !== 'function' && env.NODE_ENV === 'test') {
    return { ok: false, skipped: false, error: 'CAPTCHA_VERIFY_UNAVAILABLE' };
  }
  const fetchFn = input.fetch || fetch;
  const ctrl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const body = new URLSearchParams({ secret, response: token });
    if (input.remoteIp) body.set('remoteip', input.remoteIp);
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        ctrl.abort();
        reject(new Error('timeout'));
      }, TURNSTILE_VERIFY_TIMEOUT_MS);
    });
    const run = (async () => {
      const res = await fetchFn(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
        redirect: 'error',
        signal: ctrl.signal,
      });
      return (await res.json()) as { success?: boolean; hostname?: string };
    })();
    run.catch(() => undefined);
    const json = await Promise.race([run, timeout]);
    if (!json || json.success !== true) return { ok: false, skipped: false, error: 'CAPTCHA_FAILED' };
    const hostname = typeof json.hostname === 'string' ? json.hostname.toLowerCase() : '';
    if (!hostname || !allowedCaptchaHostnames(env).has(hostname)) {
      return { ok: false, skipped: false, error: 'CAPTCHA_HOSTNAME_MISMATCH' };
    }
    return { ok: true, skipped: false };
  } catch {
    return { ok: false, skipped: false, error: 'CAPTCHA_VERIFY_FAILED' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

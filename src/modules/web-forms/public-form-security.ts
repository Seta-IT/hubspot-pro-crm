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

/**
 * Ponto de integração para captcha (Turnstile / reCAPTCHA).
 * Sem segredo configurado, o captcha é pulado (o honeypot e o rate limit continuam ativos).
 * Com segredo e sem token, recusa.
 */
export async function verifyPublicFormCaptcha(input: {
  token?: string | null;
  remoteIp?: string;
  env?: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
}): Promise<{ ok: boolean; skipped: boolean; error?: string }> {
  const env = input.env || process.env;
  const secret = String(env.STI_HUB_FORMS_CAPTCHA_SECRET || env.TURNSTILE_SECRET_KEY || '').trim();
  if (!secret) return { ok: true, skipped: true };
  const token = String(input.token || '').trim();
  if (!token) return { ok: false, skipped: false, error: 'CAPTCHA_REQUIRED' };
  // Sem STI_HUB_FORMS_CAPTCHA_VERIFY_URL, usa o siteverify oficial do Turnstile (Cloudflare).
  const endpoint = String(env.STI_HUB_FORMS_CAPTCHA_VERIFY_URL || '').trim() || TURNSTILE_DEFAULT_VERIFY_URL;
  if (typeof input.fetch !== 'function' && env.NODE_ENV === 'test') {
    return { ok: false, skipped: false, error: 'CAPTCHA_VERIFY_UNAVAILABLE' };
  }
  const fetchFn = input.fetch || fetch;
  try {
    const body = new URLSearchParams({ secret, response: token });
    if (input.remoteIp) body.set('remoteip', input.remoteIp);
    const res = await fetchFn(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    const json = (await res.json()) as { success?: boolean };
    return json && json.success === true ? { ok: true, skipped: false } : { ok: false, skipped: false, error: 'CAPTCHA_FAILED' };
  } catch {
    return { ok: false, skipped: false, error: 'CAPTCHA_VERIFY_FAILED' };
  }
}

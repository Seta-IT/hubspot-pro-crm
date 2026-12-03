import type { WebForm } from '../../db/types';
import { buildEmbedRuntimeJs } from './embed-runtime';
import {
  isTruthyConsent,
  missingRequiredFields,
  publicFormDefinition,
  sanitizeFormValues,
} from './form-fields';
import {
  isPublicFormHoneypotTripped,
  PUBLIC_FORM_HONEYPOT_FIELD,
  PUBLIC_FORM_SUBMIT_MAX_BODY_BYTES,
  publicFormCorsOrigin,
  publicFormRateLimitAllow,
  verifyPublicFormCaptcha,
  warnCaptchaConfigOnce,
} from './public-form-security';

/** Chaves que o router aceita fora do schema, mas que o visitante anonimo nao pode definir. */
export const PUBLIC_FORM_INTERNAL_KEYS = ['lgpdLegalBasis', 'estimatedValue', 'campaignId'] as const;

/** So https:// absoluto; qualquer outro esquema (javascript:, data:, http:) vira null. */
export function safePublicRedirectUrl(raw: unknown): string | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  try {
    const u = new URL(s);
    return u.protocol === 'https:' && !u.username && !u.password ? u.toString() : null;
  } catch {
    return null;
  }
}

/** 204/304 exigem corpo nulo: new Response('', { status: 204 }) lança e o preflight vira 500. */
export function publicResponseBody(r: { status: number; body: string }): string | null {
  return r.status === 204 || r.status === 304 ? null : r.body;
}

export interface PlainPublicResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export type TrustedFormSubmit = (payload: {
  formId: string;
  values: Record<string, string>;
  lgpdConsent?: boolean;
  publicSubmission?: boolean;
}) => Promise<{ status: number; body: unknown }>;

export interface PublicFormDeps {
  getForm: (idOrSlug: string) => WebForm | undefined;
  incrementViews?: (id: string) => void;
  submit: TrustedFormSubmit;
  env?: NodeJS.ProcessEnv;
  now?: number;
  fetch?: typeof fetch;
}

const BASE_HEADERS: Record<string, string> = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Robots-Tag': 'noindex, nofollow',
};

function withCors(headers: Record<string, string>, requestOrigin: string | undefined, env?: NodeJS.ProcessEnv): Record<string, string> {
  const allow = publicFormCorsOrigin(requestOrigin, env);
  const out = { ...headers };
  if (allow) {
    out['Access-Control-Allow-Origin'] = allow;
    out['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
    out['Access-Control-Allow-Headers'] = 'Content-Type';
    out['Access-Control-Max-Age'] = '86400';
    out.Vary = 'Origin';
  }
  return out;
}

function json(
  status: number,
  body: unknown,
  requestOrigin: string | undefined,
  env?: NodeJS.ProcessEnv,
  extra?: Record<string, string>
): PlainPublicResponse {
  return {
    status,
    headers: withCors({ ...BASE_HEADERS, 'Content-Type': 'application/json; charset=utf-8', ...(extra || {}) }, requestOrigin, env),
    body: JSON.stringify(body),
  };
}

export function matchPublicFormsPath(pathname: string): {
  kind: 'embed' | 'definition' | 'submit' | 'other';
  id?: string;
} {
  const clean = (pathname || '/').replace(/\/+$/, '') || '/';
  if (clean === '/api/public/forms/embed.js' || clean === '/api/public/forms/embed') return { kind: 'embed' };
  if (clean === '/api/public/forms/submit') return { kind: 'submit' };
  // Parecer CISO 30/11: :id so com [A-Za-z0-9_-] (sem %XX, ponto ou barra), igual ao middleware.
  const def = clean.match(/^\/api\/public\/forms\/([A-Za-z0-9_-]{1,100})$/);
  if (def && def[1] !== 'submit' && def[1] !== 'embed') {
    return { kind: 'definition', id: def[1] };
  }
  const sub = clean.match(/^\/api\/public\/forms\/([A-Za-z0-9_-]{1,100})\/submit$/);
  if (sub && sub[1] !== 'submit' && sub[1] !== 'embed') return { kind: 'submit', id: sub[1] };
  return { kind: 'other' };
}

function parseSubmitBody(text: string): { formId?: string; values: Record<string, unknown>; captchaToken?: string; lgpdConsent?: unknown } | null {
  if (!text) return { values: {} };
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const rawValues = (parsed.values && typeof parsed.values === 'object' ? parsed.values : parsed) as Record<string, unknown>;
    const values = { ...rawValues };
    delete values.formId;
    delete values.values;
    return {
      formId: parsed.formId ? String(parsed.formId) : undefined,
      values,
      captchaToken: parsed.captchaToken ? String(parsed.captchaToken) : undefined,
      lgpdConsent: parsed.lgpdConsent,
    };
  } catch {
    return null;
  }
}

export async function handlePublicFormsRequest(
  input: {
    method: string;
    pathname: string;
    origin?: string;
    ip?: string;
    bodyText?: string;
    bodyBytes?: number;
  },
  deps: PublicFormDeps
): Promise<PlainPublicResponse> {
  const env = deps.env || process.env;
  const method = String(input.method || 'GET').toUpperCase();
  const match = matchPublicFormsPath(input.pathname);

  if (method === 'OPTIONS' && match.kind !== 'other') {
    const allow = publicFormCorsOrigin(input.origin, env);
    return {
      status: allow ? 204 : 403,
      headers: withCors({ ...BASE_HEADERS }, input.origin, env),
      body: '',
    };
  }

  if (match.kind === 'other') {
    return json(404, { error: 'Rota não encontrada.', code: 'NOT_FOUND' }, input.origin, env);
  }

  if (match.kind === 'embed') {
    if (method !== 'GET') return json(405, { error: 'Método não permitido.', code: 'METHOD_NOT_ALLOWED' }, input.origin, env);
    const read = publicFormRateLimitAllow(input.ip, 'read', deps.now);
    if (!read.allowed) {
      return json(429, { error: 'Muitas solicitações. Tente novamente em instantes.', code: 'RATE_LIMITED' }, input.origin, env, {
        'Retry-After': String(read.retryAfterSec),
      });
    }
    return {
      status: 200,
      headers: withCors(
        {
          ...BASE_HEADERS,
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'public, max-age=300',
        },
        input.origin,
        env
      ),
      body: buildEmbedRuntimeJs(),
    };
  }

  if (match.kind === 'definition') {
    if (method !== 'GET') return json(405, { error: 'Método não permitido.', code: 'METHOD_NOT_ALLOWED' }, input.origin, env);
    const read = publicFormRateLimitAllow(input.ip, 'read', deps.now);
    if (!read.allowed) {
      return json(429, { error: 'Muitas solicitações. Tente novamente em instantes.', code: 'RATE_LIMITED' }, input.origin, env, {
        'Retry-After': String(read.retryAfterSec),
      });
    }
    const form = deps.getForm(match.id || '');
    if (!form || !form.isActive) {
      return json(404, { error: 'Formulário não encontrado.', code: 'FORM_NOT_FOUND' }, input.origin, env);
    }
    deps.incrementViews?.(form.id);
    warnCaptchaConfigOnce(env);
    return json(200, { data: publicFormDefinition(form, env) }, input.origin, env);
  }

  // submit
  if (method !== 'POST') return json(405, { error: 'Método não permitido.', code: 'METHOD_NOT_ALLOWED' }, input.origin, env);
  const limited = publicFormRateLimitAllow(input.ip, 'submit', deps.now);
  if (!limited.allowed) {
    return json(429, { error: 'Muitas solicitações. Tente novamente em instantes.', code: 'RATE_LIMITED' }, input.origin, env, {
      'Retry-After': String(limited.retryAfterSec),
    });
  }
  const bytes = input.bodyBytes ?? (input.bodyText ? Buffer.byteLength(input.bodyText) : 0);
  if (bytes > PUBLIC_FORM_SUBMIT_MAX_BODY_BYTES) {
    return json(413, { error: 'Corpo da requisição acima do limite.', code: 'BODY_TOO_LARGE' }, input.origin, env);
  }
  const parsed = parseSubmitBody(input.bodyText || '');
  if (!parsed) return json(400, { error: 'JSON inválido.', code: 'INVALID_JSON' }, input.origin, env);

  if (isPublicFormHoneypotTripped(parsed.values)) {
    return json(201, { data: { accepted: true } }, input.origin, env);
  }

  warnCaptchaConfigOnce(env);
  const captcha = await verifyPublicFormCaptcha({
    token: parsed.captchaToken || (parsed.values.captchaToken as string | undefined),
    remoteIp: input.ip,
    env,
    fetch: deps.fetch,
  });
  if (!captcha.ok) {
    return json(400, { error: 'Falha na verificação anti-spam.', code: captcha.error || 'CAPTCHA_FAILED' }, input.origin, env);
  }

  const formId = String(parsed.formId || match.id || '').trim();
  if (!formId) return json(400, { error: 'Informe o formulário.', code: 'FORM_ID_REQUIRED' }, input.origin, env);
  const form = deps.getForm(formId);
  if (!form || !form.isActive) {
    return json(404, { error: 'Formulário não encontrado.', code: 'FORM_NOT_FOUND' }, input.origin, env);
  }

  const { values } = sanitizeFormValues(form, parsed.values);
  delete values[PUBLIC_FORM_HONEYPOT_FIELD];
  // Parecer CISO 30/11: visitante anonimo nao escolhe base legal, valor de negocio nem campanha
  // (so se o proprio formulario declarar o campo).
  const declared = new Set((form.fields || []).map((f) => f.name));
  for (const k of PUBLIC_FORM_INTERNAL_KEYS) {
    if (!declared.has(k)) delete values[k];
  }
  const missing = missingRequiredFields(form, values);
  if (missing.length > 0) {
    return json(400, { error: 'Preencha os campos obrigatórios.', code: 'REQUIRED_FIELDS', fields: missing }, input.origin, env);
  }

  const requireLgpd = form.requireLgpdConsent !== false;
  const consent = isTruthyConsent(parsed.lgpdConsent !== undefined ? parsed.lgpdConsent : values.lgpdConsent);
  if (requireLgpd && !consent) {
    return json(400, { error: 'É necessário o consentimento LGPD para enviar o formulário.', code: 'LGPD_CONSENT_REQUIRED' }, input.origin, env);
  }

  const result = await deps.submit({ formId: form.id, values, lgpdConsent: consent, publicSubmission: true });
  // Parecer CISO 30/11: o visitante nunca recebe o contato, negocio, chamado, automacoes nem o
  // destino da notificacao (a resposta interna traz o registro completo do CRM). So o aceite.
  if (result.status >= 200 && result.status < 300) {
    return json(201, { data: { accepted: true, redirectUrl: safePublicRedirectUrl(form.redirectUrl) } }, input.origin, env);
  }
  const rb = (result.body && typeof result.body === 'object' ? result.body : {}) as Record<string, unknown>;
  const errBody: Record<string, unknown> = {
    error: typeof rb.error === 'string' ? rb.error : 'Não foi possível enviar o formulário.',
  };
  if (typeof rb.code === 'string') errBody.code = rb.code;
  if (Array.isArray(rb.fields)) errBody.fields = rb.fields.filter((f) => typeof f === 'string');
  const status = result.status >= 400 && result.status < 500 ? result.status : 502;
  return json(status, errBody, input.origin, env);
}

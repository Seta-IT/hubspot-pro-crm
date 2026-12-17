// ============================================================================
// SetaDesk - Webhook de e-mail (Microsoft Graph change notifications): flag e configuracao.
// ----------------------------------------------------------------------------
// TUDO DESLIGADO por padrao. O webhook so existe com SETADESK_EMAIL_WEBHOOK_ENABLED=true E a
// entrada de e-mail ligada (SETADESK_EMAIL_INTAKE_ENABLED). O poll de 10 min continua como reserva.
// Nenhum valor secreto (clientState, tokens) e logado, devolvido ou gravado no banco.
//
// Variaveis (nomes; este codigo nao cria nem altera nenhuma):
//   SETADESK_EMAIL_WEBHOOK_ENABLED           "true" | "1" liga o webhook e as assinaturas (padrao: desligado)
//   SETADESK_EMAIL_WEBHOOK_CLIENT_STATE      SEGREDO. 32 a 128 caracteres [A-Za-z0-9._~-]. Enviado ao Graph
//                                            na criacao da assinatura; toda notificacao precisa devolve-lo
//   SETADESK_EMAIL_WEBHOOK_PUBLIC_ORIGIN     opcional; origem https publica (ex.: https://sti-hub.setatelecom.com.br).
//                                            Padrao: STI_HUB_PUBLIC_ORIGIN
//   SETADESK_EMAIL_WEBHOOK_WAIT_MS           opcional; quanto o webhook espera o processamento antes de
//                                            responder 202 (padrao 1500, maximo 2500; o Graph exige resposta rapida)
// ============================================================================

import crypto from 'node:crypto';
import { isSetaDeskEmailIntakeEnabled } from './config';

type Env = Record<string, string | undefined>;

export const SETADESK_EMAIL_WEBHOOK_PATH = '/api/tickets/email-intake/webhook';
export const SETADESK_EMAIL_SUBSCRIPTIONS_RENEW_PATH = '/api/tickets/email-intake/subscriptions/renew';

export const SETADESK_EMAIL_WEBHOOK_ENV_NAMES = Object.freeze([
  'SETADESK_EMAIL_WEBHOOK_ENABLED',
  'SETADESK_EMAIL_WEBHOOK_CLIENT_STATE',
  'SETADESK_EMAIL_WEBHOOK_PUBLIC_ORIGIN',
  'SETADESK_EMAIL_WEBHOOK_WAIT_MS',
]);

/** Validade das assinaturas (min). O Graph aceita ate 10080 (menos de 7 dias) para mensagens do Outlook. */
export const SUBSCRIPTION_LIFETIME_MINUTES = 8640; // 6 dias
/** Renova quando faltar menos que isto (o job diario sempre pega antes do vencimento). */
export const SUBSCRIPTION_RENEW_WITHIN_MS = 3 * 24 * 60 * 60 * 1000;

const CLIENT_STATE_RE = /^[A-Za-z0-9._~-]{32,128}$/;
export const VALIDATION_TOKEN_MAX_LENGTH = 512;
// O Graph envia texto como "Validation: Testing client application reachability for subscription Request-Id: <guid>".
const VALIDATION_TOKEN_RE = /^[\x20-\x7e]+$/; // ASCII imprimivel (inclui espaco)

function truthy(v: string | undefined): boolean {
  const s = String(v ?? '').trim().toLowerCase();
  return s === '1' || s === 'true' || s === 'yes' || s === 'on';
}

/** Webhook so liga com a flag propria E a entrada de e-mail ligada. */
export function isSetaDeskEmailWebhookEnabled(env: Env = process.env): boolean {
  return truthy(env.SETADESK_EMAIL_WEBHOOK_ENABLED) && isSetaDeskEmailIntakeEnabled(env);
}

/** clientState configurado e bem formado, ou null (fail-closed: sem ele nada e aceito nem criado). */
export function resolveWebhookClientState(env: Env = process.env): string | null {
  const v = String(env.SETADESK_EMAIL_WEBHOOK_CLIENT_STATE || '').trim();
  if (!CLIENT_STATE_RE.test(v)) return null;
  // CISO 01/12: recusa segredo trivial (ex.: 'a' repetido); o esperado e aleatorio (openssl rand -hex 32).
  if (new Set(v).size < 10) return null;
  return v;
}

/** URL publica do webhook (https, sem query), ou null. */
export function resolveWebhookNotificationUrl(env: Env = process.env): string | null {
  const raw = String(env.SETADESK_EMAIL_WEBHOOK_PUBLIC_ORIGIN || env.STI_HUB_PUBLIC_ORIGIN || '').trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.username || u.password || (u.pathname !== '/' && u.pathname !== '') || u.search || u.hash) return null;
    return `${u.origin}${SETADESK_EMAIL_WEBHOOK_PATH}`;
  } catch {
    return null;
  }
}

export function resolveWebhookWaitMs(env: Env = process.env): number {
  const n = Number(env.SETADESK_EMAIL_WEBHOOK_WAIT_MS);
  if (!Number.isFinite(n) || n < 0) return 1500;
  return Math.min(Math.floor(n), 2500);
}

/** Comparacao em tempo constante (SHA-256 dos dois lados: tamanho fixo, sem vazar o comprimento). */
export function constantTimeSecretEqual(provided: unknown, expected: string): boolean {
  if (typeof provided !== 'string' || !expected) return false;
  const a = crypto.createHash('sha256').update(provided).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

/** O validationToken e devolvido em text/plain; aceita so ASCII imprimivel e curto, com nosniff (sem refletir lixo). */
export function isAcceptableValidationToken(token: unknown): token is string {
  return typeof token === 'string' && token.length > 0 && token.length <= VALIDATION_TOKEN_MAX_LENGTH && VALIDATION_TOKEN_RE.test(token);
}

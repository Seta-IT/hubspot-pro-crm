// ============================================================================
// SetaDesk - Webhook de e-mail (Microsoft Graph change notifications). Logica pura/injetavel.
// ----------------------------------------------------------------------------
// POST /api/tickets/email-intake/webhook (rota PUBLICA; a credencial e o clientState):
//   1. Validacao da assinatura: POST ...?validationToken=<texto> => 200 text/plain com o token
//      (o Graph exige a resposta em ate 10 s). So com a flag ligada e token ASCII curto.
//   2. Notificacao: JSON { value: [ { subscriptionId, clientState, changeType, ... } ] }.
//      - corpo invalido => 400; QUALQUER clientState errado/ausente (ou segredo nao configurado)
//        => 401 com corpo fixo, sem eco do payload e sem tocar no banco;
//      - clientState correto => 202 rapido; o processamento (o MESMO delta do poll) roda para a
//        caixa da assinatura (mapeada pelo subscriptionId gravado no banco, nunca pelo payload).
//   3. Idempotencia: a deduplicacao por Message-ID (indice unico) continua valendo; notificacao
//      repetida so reexecuta o delta, que nao acha nada novo.
//   4. Sem paralelismo: trava por caixa (mesma do poll). Se ja ha execucao, marca "pendente" e a
//      execucao em curso (ou esta, na segunda tentativa) faz mais uma rodada.
//   5. Eventos de ciclo de vida (lifecycleNotificationUrl = esta mesma URL): missed => roda o delta;
//      subscriptionRemoved => marca vencida (a renovacao diaria recria); reauthorizationRequired =>
//      renova.
// Logs: so contagens e codigos. Nunca clientState, token, e-mail, assunto ou corpo.
// ============================================================================

import { allowedIntakeMailboxes, isMailboxPermitted } from './config';
import {
  constantTimeSecretEqual,
  isAcceptableValidationToken,
  isSetaDeskEmailWebhookEnabled,
  resolveWebhookClientState,
  resolveWebhookWaitMs,
} from './webhook-config';
import type { MailSubscriptionStore } from './subscription-store';

type Env = Record<string, string | undefined>;

export const WEBHOOK_MAX_NOTIFICATIONS = 100;

export interface WebhookHttpResult {
  status: number;
  headers: Record<string, string>;
  body: string;
  /** Termina quando o processamento disparado por esta chamada acabou (testes e logs; o HTTP nao espera). */
  done: Promise<void>;
}

export type RunMailboxOutcome = 'RAN' | 'LOCKED';

export interface WebhookDeps {
  env?: Env;
  /** Aberto so depois do clientState conferido (chamada invalida nunca toca o banco). */
  subscriptions: () => Promise<MailSubscriptionStore>;
  /** Roda o delta (mesmo codigo do poll) so desta caixa, sob a trava por caixa. */
  runMailbox: (mailbox: string) => Promise<RunMailboxOutcome>;
  /** reauthorizationRequired: renova a assinatura desta caixa. */
  renewMailbox?: (mailbox: string) => Promise<void>;
  log?: (line: string) => void;
  /**
   * CISO 01/12: tenant esperado (GUID do SETADESK_GRAPH_TENANT_ID). Aviso com tenantId diferente e
   * tratado como assinatura desconhecida (defesa em profundidade; a credencial continua o clientState).
   */
  expectedTenantId?: string | null;
}

const BASE_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  // CISO 01/12: a validacao reflete texto do chamador; sem CSP o navegador nao executa nada mesmo com text/plain.
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; sandbox",
};

const result = (status: number, body = '', extra: Record<string, string> = {}): WebhookHttpResult => ({
  status,
  headers: { ...BASE_HEADERS, ...extra },
  body,
  done: Promise.resolve(),
});

const UNAUTHORIZED_BODY = JSON.stringify({ error: 'unauthorized' });
const unauthorized = () => result(401, UNAUTHORIZED_BODY, { 'Content-Type': 'application/json; charset=utf-8' });

interface ParsedEntry {
  subscriptionId: string;
  clientState: string | null;
  lifecycleEvent: string | null;
  changeType: string | null;
  tenantId: string | null;
}

function parseEntries(rawBody: string): ParsedEntry[] | null {
  let j: unknown;
  try {
    j = JSON.parse(rawBody);
  } catch {
    return null;
  }
  const value = j && typeof j === 'object' ? (j as { value?: unknown }).value : null;
  if (!Array.isArray(value) || value.length === 0 || value.length > WEBHOOK_MAX_NOTIFICATIONS) return null;
  const out: ParsedEntry[] = [];
  for (const e of value) {
    if (!e || typeof e !== 'object') return null;
    const o = e as Record<string, unknown>;
    const subscriptionId = typeof o.subscriptionId === 'string' ? o.subscriptionId : '';
    if (!subscriptionId || subscriptionId.length > 200) return null;
    out.push({
      subscriptionId,
      clientState: typeof o.clientState === 'string' ? o.clientState : null,
      lifecycleEvent: typeof o.lifecycleEvent === 'string' ? o.lifecycleEvent : null,
      changeType: typeof o.changeType === 'string' ? o.changeType : null,
      tenantId: typeof o.tenantId === 'string' ? o.tenantId.slice(0, 200) : null,
    });
  }
  return out;
}

/**
 * Debounce por caixa: roda o delta; se ja havia execucao (trava ocupada) marca pendente e tenta uma
 * vez mais; depois de cada execucao propria consome o pendente e roda de novo (max. 3 rodadas).
 * O que escapar (janela de milissegundos) o poll de 10 min recolhe.
 */
export async function processNotifiedMailbox(
  mailbox: string,
  subs: MailSubscriptionStore,
  runMailbox: (mailbox: string) => Promise<RunMailboxOutcome>,
  maxRounds = 3
): Promise<'DONE' | 'COALESCED'> {
  for (let round = 0; round < maxRounds; round += 1) {
    let outcome = await runMailbox(mailbox);
    if (outcome === 'LOCKED') {
      await subs.markPending(mailbox);
      outcome = await runMailbox(mailbox); // o dono pode ter liberado entre as duas chamadas
      if (outcome === 'LOCKED') return 'COALESCED'; // o dono ainda roda: ele consome o pendente
    }
    if (!(await subs.consumePending(mailbox))) return 'DONE';
  }
  return 'DONE';
}

export async function handleSetaDeskEmailWebhook(
  req: { method: string; validationToken?: string | null; rawBody?: string },
  deps: WebhookDeps
): Promise<WebhookHttpResult> {
  const env = deps.env || process.env;
  const log = deps.log || ((line: string) => console.info(line));
  // Flag desligada: a rota nao existe (404 sem corpo), inclusive para a validacao.
  if (!isSetaDeskEmailWebhookEnabled(env)) return result(404);
  if (String(req.method || '').toUpperCase() !== 'POST') return result(405, '', { Allow: 'POST' });

  // 1) Validacao da assinatura (nao carrega clientState; o token e opaco e e devolvido como texto).
  if (req.validationToken !== undefined && req.validationToken !== null) {
    if (!isAcceptableValidationToken(req.validationToken)) return result(400);
    return result(200, req.validationToken, { 'Content-Type': 'text/plain; charset=utf-8' });
  }

  // 2) Notificacao.
  const entries = parseEntries(req.rawBody || '');
  if (!entries) return result(400);
  const expected = resolveWebhookClientState(env);
  if (!expected) {
    log(JSON.stringify({ event: 'SETADESK_EMAIL_WEBHOOK', code: 'WEBHOOK_CLIENT_STATE_NOT_CONFIGURED' }));
    return unauthorized();
  }
  // Sem curto-circuito: confere todas as entradas (tempo nao revela qual falhou).
  let allValid = true;
  for (const e of entries) {
    if (!constantTimeSecretEqual(e.clientState, expected)) allValid = false;
  }
  if (!allValid) {
    log(JSON.stringify({ event: 'SETADESK_EMAIL_WEBHOOK', code: 'WEBHOOK_CLIENT_STATE_REJECTED' }));
    return unauthorized();
  }

  const done = (async () => {
    const subs = await deps.subscriptions();
    const toRun = new Set<string>();
    const toRenew = new Set<string>();
    let unknown = 0;
    const allowedMailboxes = new Set(allowedIntakeMailboxes(env));
    for (const e of entries) {
      const rec = await subs.getBySubscriptionId(e.subscriptionId);
      // Mailbox sempre vem do banco; so caixas ainda autorizadas (lista fixa de producao + env).
      // CISO 01/12: alem da lista fixa de producao, a caixa precisa estar em SETADESK_EMAIL_INTAKE_MAILBOXES
      // (caixa retirada da env deixa de ser processada/renovada pelo webhook na hora) e o tenant precisa bater.
      const tenantOk =
        !deps.expectedTenantId || !e.tenantId || e.tenantId.toLowerCase() === deps.expectedTenantId.toLowerCase();
      if (!rec || !tenantOk || !isMailboxPermitted(rec.mailbox, env) || !allowedMailboxes.has(rec.mailbox.toLowerCase())) {
        unknown += 1;
        continue;
      }
      if (e.lifecycleEvent === 'subscriptionRemoved') {
        await subs.expireNow(rec.mailbox);
        continue;
      }
      if (e.lifecycleEvent === 'reauthorizationRequired') {
        toRenew.add(rec.mailbox);
        continue;
      }
      if (e.lifecycleEvent && e.lifecycleEvent !== 'missed') continue;
      if (!e.lifecycleEvent && e.changeType && e.changeType !== 'created') continue;
      toRun.add(rec.mailbox);
    }
    for (const mailbox of toRun) {
      try {
        await subs.touchNotification(mailbox);
      } catch {
        // so informativo
      }
    }
    const outcomes = await Promise.all(
      [...toRun].map(async (mailbox) => {
        try {
          return await processNotifiedMailbox(mailbox, subs, deps.runMailbox);
        } catch (err) {
          log(JSON.stringify({ event: 'SETADESK_EMAIL_WEBHOOK', code: 'WEBHOOK_RUN_FAILED', errorClass: errorClass(err) }));
          return 'FAILED' as const;
        }
      })
    );
    for (const mailbox of toRenew) {
      try {
        await deps.renewMailbox?.(mailbox);
      } catch (err) {
        log(JSON.stringify({ event: 'SETADESK_EMAIL_WEBHOOK', code: 'WEBHOOK_RENEW_FAILED', errorClass: errorClass(err) }));
      }
    }
    log(
      JSON.stringify({
        event: 'SETADESK_EMAIL_WEBHOOK',
        notifications: entries.length,
        mailboxes: toRun.size,
        done: outcomes.filter((o) => o === 'DONE').length,
        coalesced: outcomes.filter((o) => o === 'COALESCED').length,
        failed: outcomes.filter((o) => o === 'FAILED').length,
        unknownSubscriptions: unknown,
      })
    );
  })().catch((err) => {
    log(JSON.stringify({ event: 'SETADESK_EMAIL_WEBHOOK', code: 'WEBHOOK_FAILED', errorClass: errorClass(err) }));
  });

  // 202 rapido: espera o processamento so ate o orcamento (padrao 1,5 s); o resto continua depois da resposta.
  const waitMs = resolveWebhookWaitMs(env);
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([done, new Promise<void>((r) => { timer = setTimeout(r, waitMs); })]);
  if (timer) clearTimeout(timer);
  return { ...result(202), done };
}

function errorClass(err: unknown): string {
  const n = err && typeof err === 'object' && typeof (err as { name?: unknown }).name === 'string' ? String((err as { name: string }).name) : 'Error';
  return /^[A-Za-z0-9._-]{1,60}$/.test(n) ? n : 'Error';
}

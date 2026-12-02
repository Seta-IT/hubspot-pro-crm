// ============================================================================
// SetaDesk - Webhook de e-mail: ligacao com o mundo real (Postgres, Graph, trava).
// Usado pelas rotas src/app/api/tickets/email-intake/{webhook,subscriptions/renew}/route.ts e,
// quando o webhook esta ligado, pela trava por caixa do poll. Nada aqui roda com a flag desligada.
// ============================================================================

import crypto from 'node:crypto';
import { getPostgresPool, loadStateFromPostgres } from '../../db/postgres';
import { getDefaultLockStore, newLockOwnerId } from '../../db/distributed-lock';
import { ensureSetaDeskSchema, isSetaDeskPostgresEnabled } from '../../db/setadesk-store';
import { allowedIntakeMailboxes, resolveSetaDeskGraphConfig } from './config';
import { createSetaDeskGraphClient, type SetaDeskFetch } from './graph-app-client';
import { runSetaDeskEmailIntake, type MailboxIntakeLock } from './intake';
import { resolveRequesterLink } from './parse';
import { createPostgresSetaDeskEmailStore } from './store-postgres';
import { createPostgresMailSubscriptionStore, type MailSubscriptionStore } from './subscription-store';
import { ensureMailSubscriptions, type SubscriptionRunItem } from './subscriptions';
import {
  isSetaDeskEmailWebhookEnabled,
  resolveWebhookClientState,
  resolveWebhookNotificationUrl,
} from './webhook-config';
import type { RunMailboxOutcome, WebhookDeps } from './webhook';

type Env = Record<string, string | undefined>;

/** Trava por caixa: webhook e poll nunca leem a mesma caixa ao mesmo tempo (cursor delta unico). */
export const MAILBOX_LOCK_TTL_MS = 180_000;

export function createSetaDeskMailboxLock(): MailboxIntakeLock {
  return {
    async acquire(mailbox) {
      const key = `setadesk-email-intake:${crypto.createHash('sha256').update(String(mailbox).toLowerCase()).digest('hex').slice(0, 32)}`;
      const owner = newLockOwnerId('mail');
      const store = getDefaultLockStore();
      if (!(await store.acquire(key, owner, MAILBOX_LOCK_TTL_MS))) return null;
      return () => store.release(key, owner);
    },
  };
}

/** Indice contatos/empresas em memoria por 60 s (evita reler o crm_state_v1 a cada e-mail). */
const REQUESTER_TTL_MS = 60_000;
let requesterCache: { at: number; contacts: Array<{ id: string; email: string | null; companyId: string | null }>; companies: Array<{ id: string; cnpj: string | null }> } | null = null;

async function requesterIndex() {
  if (requesterCache && Date.now() - requesterCache.at < REQUESTER_TTL_MS) return requesterCache;
  const st = await loadStateFromPostgres();
  requesterCache = {
    at: Date.now(),
    contacts: (st?.contacts || []).map((c) => ({ id: c.id, email: c.email ?? null, companyId: c.companyId ?? null })),
    companies: (st?.companies || []).map((c) => ({ id: c.id, cnpj: (c as { cnpj?: string | null }).cnpj ?? null })),
  };
  return requesterCache;
}

/** Somente testes. */
export function resetRequesterIndexCache(): void {
  requesterCache = null;
}

async function openDb() {
  const pool = getPostgresPool();
  if (!pool || !isSetaDeskPostgresEnabled()) return null;
  await ensureSetaDeskSchema(pool);
  return pool;
}

export function buildSetaDeskWebhookDeps(env: Env = process.env): WebhookDeps {
  const fetchFn = fetch as unknown as SetaDeskFetch;
  const subscriptions = async (): Promise<MailSubscriptionStore> => {
    const pool = await openDb();
    if (!pool) throw new Error('NO_DATABASE');
    return createPostgresMailSubscriptionStore(pool);
  };
  const runMailbox = async (mailbox: string): Promise<RunMailboxOutcome> => {
    const pool = await openDb();
    if (!pool) throw new Error('NO_DATABASE');
    const cfg = resolveSetaDeskGraphConfig(env);
    if (!cfg.ok) throw new Error(cfg.code);
    const idx = await requesterIndex();
    const emailById = new Map(idx.contacts.map((c) => [c.id, c.email]));
    const res = await runSetaDeskEmailIntake({
      store: createPostgresSetaDeskEmailStore(pool, { contactEmailOf: (id) => emailById.get(id) || null }),
      graph: createSetaDeskGraphClient({ config: cfg.config, fetch: fetchFn }),
      resolveRequester: (email) => resolveRequesterLink(email, idx.contacts, idx.companies),
      onlyMailboxes: [mailbox],
      mailboxLock: createSetaDeskMailboxLock(),
      env,
    });
    return res.enabled && res.mailboxes.some((m) => m.skippedLocked) ? 'LOCKED' : 'RAN';
  };
  const renewMailbox = async (mailbox: string): Promise<void> => {
    await renewSetaDeskMailSubscriptions(env, [mailbox]);
  };
  // So a env (sem abrir o certificado): este objeto e montado a cada POST, antes do clientState.
  const tenantEnv = String(env.SETADESK_GRAPH_TENANT_ID || '').trim();
  const expectedTenantId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tenantEnv) ? tenantEnv : null;
  return { env, subscriptions, runMailbox, renewMailbox, expectedTenantId };
}

export type RenewResult =
  | { ok: true; items: SubscriptionRunItem[] }
  | { ok: false; status: number; code: string };

/** Cria/renova as assinaturas (rota interna OIDC e reauthorizationRequired). Nao grava nada se a flag estiver desligada. */
export async function renewSetaDeskMailSubscriptions(env: Env = process.env, only?: string[]): Promise<RenewResult> {
  if (!isSetaDeskEmailWebhookEnabled(env)) return { ok: false, status: 200, code: 'WEBHOOK_DISABLED' };
  const clientState = resolveWebhookClientState(env);
  if (!clientState) return { ok: false, status: 503, code: 'WEBHOOK_CLIENT_STATE_MISSING' };
  const notificationUrl = resolveWebhookNotificationUrl(env);
  if (!notificationUrl) return { ok: false, status: 503, code: 'WEBHOOK_PUBLIC_ORIGIN_MISSING' };
  const pool = await openDb();
  if (!pool) return { ok: false, status: 503, code: 'EMAIL_INTAKE_NO_DATABASE' };
  const cfg = resolveSetaDeskGraphConfig(env);
  if (!cfg.ok) return { ok: false, status: 503, code: cfg.code };
  const allow = new Set(allowedIntakeMailboxes(env));
  const onlySet = only ? new Set(only.map((m) => m.toLowerCase())) : null;
  const pipelines = await createPostgresSetaDeskEmailStore(pool).listPipelines();
  const mailboxes = [
    ...new Set(
      pipelines
        .filter((p) => p.isActive && p.mailbox && allow.has(p.mailbox.toLowerCase()) && (!onlySet || onlySet.has(p.mailbox.toLowerCase())))
        .map((p) => p.mailbox!.toLowerCase())
    ),
  ];
  const items = await ensureMailSubscriptions({
    graph: createSetaDeskGraphClient({ config: cfg.config, fetch: fetch as unknown as SetaDeskFetch }),
    store: createPostgresMailSubscriptionStore(pool),
    mailboxes,
    notificationUrl,
    clientState,
  });
  return { ok: true, items };
}

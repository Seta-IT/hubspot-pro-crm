// ============================================================================
// SetaDesk - Criar/renovar as assinaturas do Graph (uma por caixa), idempotente.
// ----------------------------------------------------------------------------
// Chamado pela rota interna (OIDC) todo dia pelo Cloud Scheduler:
//   - sem assinatura gravada, vencida ou com outra URL => cria (POST /subscriptions);
//   - faltando menos de 5 dias => renova (PATCH expirationDateTime para +6 dias);
//   - renovacao 404 (o Graph ja removeu) => cria de novo;
//   - senao nao chama o Graph.
// Validade maxima do Graph para mensagens do Outlook: 10080 min (< 7 dias). Usamos 6 dias.
// So grava subscriptionId e validade; o clientState vem do ambiente e nunca vai ao banco.
// Erros so com codigo (nunca mensagem, token ou clientState).
// ============================================================================

import { SetaDeskGraphError, type SetaDeskGraphSubscriptionsApi } from './graph-app-client';
import type { MailSubscriptionStore } from './subscription-store';
import { SUBSCRIPTION_LIFETIME_MINUTES } from './webhook-config';

/** Renova quando faltar menos que isto: com o job diario, na pratica renova todo dia. */
export const SUBSCRIPTION_RENEW_BELOW_MS = 5 * 24 * 60 * 60 * 1000;

export type SubscriptionAction = 'CREATED' | 'RENEWED' | 'OK' | 'ERROR';

export interface SubscriptionRunItem {
  /** Parte local do endereco (sem dominio) para o log/resposta. */
  label: string;
  action: SubscriptionAction;
  expiresAt: string | null;
  errorCode: string | null;
}

function codeOf(err: unknown): string {
  if (err instanceof SetaDeskGraphError) return `${err.code}:${err.status}${err.graphCode ? `:${err.graphCode}` : ''}`.slice(0, 160);
  return 'SUBSCRIPTION_FAILED';
}

export async function ensureMailSubscriptions(opts: {
  graph: SetaDeskGraphSubscriptionsApi;
  store: MailSubscriptionStore;
  mailboxes: string[];
  notificationUrl: string;
  clientState: string;
  now?: () => Date;
  lifetimeMinutes?: number;
}): Promise<SubscriptionRunItem[]> {
  const now = opts.now || (() => new Date());
  const lifetime = Math.min(Math.max(opts.lifetimeMinutes ?? SUBSCRIPTION_LIFETIME_MINUTES, 60), 10_000);
  const out: SubscriptionRunItem[] = [];
  for (const mailbox of opts.mailboxes) {
    const label = mailbox.split('@')[0] || 'caixa';
    const item: SubscriptionRunItem = { label, action: 'OK', expiresAt: null, errorCode: null };
    out.push(item);
    const newExpiry = () => new Date(now().getTime() + lifetime * 60_000).toISOString();
    const create = async () => {
      const sub = await opts.graph.createSubscription({
        mailbox,
        notificationUrl: opts.notificationUrl,
        lifecycleNotificationUrl: opts.notificationUrl,
        clientState: opts.clientState,
        expirationDateTime: newExpiry(),
      });
      await opts.store.upsert({ mailbox, subscriptionId: sub.id, expiresAt: sub.expirationDateTime, notificationUrl: opts.notificationUrl });
      item.action = 'CREATED';
      item.expiresAt = new Date(sub.expirationDateTime).toISOString();
    };
    try {
      const rec = await opts.store.getByMailbox(mailbox);
      const expMs = rec ? Date.parse(rec.expiresAt) : NaN;
      if (!rec || !Number.isFinite(expMs) || expMs <= now().getTime() || rec.notificationUrl !== opts.notificationUrl) {
        await create();
      } else if (expMs - now().getTime() < SUBSCRIPTION_RENEW_BELOW_MS) {
        try {
          const sub = await opts.graph.renewSubscription(rec.subscriptionId, newExpiry());
          await opts.store.markRenewed(mailbox, sub.expirationDateTime);
          item.action = 'RENEWED';
          item.expiresAt = new Date(sub.expirationDateTime).toISOString();
        } catch (err) {
          if (err instanceof SetaDeskGraphError && err.status === 404) await create();
          else throw err;
        }
      } else {
        item.expiresAt = new Date(expMs).toISOString();
      }
    } catch (err) {
      item.action = 'ERROR';
      item.errorCode = codeOf(err);
      try {
        await opts.store.markError(mailbox, item.errorCode);
      } catch {
        // so informativo
      }
    }
  }
  return out;
}

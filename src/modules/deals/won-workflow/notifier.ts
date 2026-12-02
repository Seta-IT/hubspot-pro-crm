// Avisos do workflow (aprovação, envio, atraso, pendência, encerramento, recusa).
// Interface desacoplada e DESLIGADA por padrão: o canal e o plugin do Slack ainda não existem.
// Nada é instalado; o envio real só acontece com as duas variáveis abaixo configuradas.
import type { WonWorkflowNotification, WonWorkflowNotificationKind } from './types';

export interface WonWorkflowNotifier {
  readonly enabled: boolean;
  readonly name: string;
  notify(n: WonWorkflowNotification): Promise<{ delivered: boolean; reason?: string }>;
}

/** Padrão: não envia nada (o aviso fica registrado na fila do store, se houver). */
export class DisabledWonWorkflowNotifier implements WonWorkflowNotifier {
  readonly enabled = false;
  readonly name = 'desligado';
  async notify(): Promise<{ delivered: boolean; reason?: string }> {
    return { delivered: false, reason: 'NOTIFIER_DISABLED' };
  }
}

const EMOJI: Record<WonWorkflowNotificationKind, string> = {
  APROVADO: ':white_check_mark:',
  ENVIADO: ':truck:',
  ATRASO: ':hourglass:',
  PENDENCIA: ':warning:',
  ENCERRADO: ':checkered_flag:',
  RECUSADO: ':x:',
};

const KIND_LABEL: Record<WonWorkflowNotificationKind, string> = {
  APROVADO: 'Negócio ganho',
  ENVIADO: 'Envio',
  ATRASO: 'Atraso',
  PENDENCIA: 'Pendência',
  ENCERRADO: 'Encerramento',
  RECUSADO: 'Proposta recusada',
};

/** Slack mrkdwn: & < > viram entidades (neutraliza <!channel>, <@U..>, <https://..|texto> vindos de campos do usuário). */
export function escapeSlackText(v: unknown): string {
  return String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Texto do aviso (puro). Marca visível: STI HUB CRM. */
export function formatWonWorkflowSlackText(n: WonWorkflowNotification): string {
  return `${EMOJI[n.kind]} *${KIND_LABEL[n.kind]}* — ${escapeSlackText(n.title)}\n${escapeSlackText(n.text)}\n_STI HUB CRM_`;
}

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; status: number }>;

/** Webhook de entrada do Slack. Só é usado quando habilitado por variável de ambiente. */
export class SlackWebhookWonWorkflowNotifier implements WonWorkflowNotifier {
  readonly enabled = true;
  readonly name = 'slack-webhook';
  constructor(private readonly webhookUrl: string, private readonly fetchImpl: FetchLike) {}
  async notify(n: WonWorkflowNotification): Promise<{ delivered: boolean; reason?: string }> {
    try {
      const res = await this.fetchImpl(this.webhookUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: formatWonWorkflowSlackText(n) }),
      });
      return res.ok ? { delivered: true } : { delivered: false, reason: `HTTP_${res.status}` };
    } catch {
      return { delivered: false, reason: 'NETWORK_ERROR' };
    }
  }
}

/**
 * Liga o Slack só com STI_WON_WORKFLOW_SLACK_ENABLED=1 E STI_WON_WORKFLOW_SLACK_WEBHOOK_URL (https://hooks.slack.com/...).
 * Qualquer outra combinação devolve o notificador desligado. A URL nunca é logada.
 */
export function resolveWonWorkflowNotifier(env: Record<string, string | undefined> = process.env, fetchImpl?: FetchLike): WonWorkflowNotifier {
  const on = String(env.STI_WON_WORKFLOW_SLACK_ENABLED || '').trim() === '1';
  const url = String(env.STI_WON_WORKFLOW_SLACK_WEBHOOK_URL || '').trim();
  const f = fetchImpl || (typeof fetch === 'function' ? (fetch as unknown as FetchLike) : undefined);
  if (!on || !/^https:\/\/hooks\.slack\.com\//.test(url) || !f) return new DisabledWonWorkflowNotifier();
  return new SlackWebhookWonWorkflowNotifier(url, f);
}

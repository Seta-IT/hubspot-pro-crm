// Avisos do workflow (aprovação, envio, atraso, pendência, encerramento, recusa).
// Interface desacoplada e DESLIGADA por padrão: o canal e o plugin do Slack ainda não existem.
// Nada é instalado; o envio real só acontece com as duas variáveis abaixo configuradas.
import type { WonWorkflowNotification, WonWorkflowNotificationKind } from './types';
import { resolveWonWorkflowResponsaveis } from './responsaveis';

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
  ETAPA: ':arrow_forward:',
};

const KIND_LABEL: Record<WonWorkflowNotificationKind, string> = {
  APROVADO: 'Negócio ganho',
  ENVIADO: 'Envio',
  ATRASO: 'Atraso',
  PENDENCIA: 'Pendência',
  ENCERRADO: 'Encerramento',
  RECUSADO: 'Proposta recusada',
  ETAPA: 'Nova etapa',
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

// ---------------------------------------------------------------------------
// Sino e chat interno do STI-hub (18/12/2026): os avisos que no ClickUp vinham pelo chat
// "Negócios Fechados" (Zapier) e pelas automações passam a sair por aqui, sem depender do Slack.
// ---------------------------------------------------------------------------

/** Usuário do STI-hub como o sino o conhece (id, nome, e-mail, ativo). */
export interface WonWorkflowUser {
  id: string;
  name?: string;
  email?: string;
  active?: boolean;
}

const normalize = (s: unknown) =>
  String(s ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

/** Ids dos usuários do público do aviso, sem quem fez a ação. */
export function wonWorkflowRecipients(
  n: WonWorkflowNotification,
  usuarios: WonWorkflowUser[],
  env: Record<string, string | undefined> = process.env
): string[] {
  const audience = n.audience || [];
  if (!audience.length) return [];
  const resp = resolveWonWorkflowResponsaveis(usuarios, n.owner || { id: null, name: '' }, env);
  const actor = normalize(n.actor);
  const actorUser = actor ? usuarios.find((u) => normalize(u.id) === actor || normalize(u.name) === actor || normalize(u.email) === actor) : undefined;
  const ativos = new Set(usuarios.filter((u) => u.active !== false).map((u) => u.id));
  const out = new Set<string>();
  for (const role of audience) {
    const id = resp[role]?.userId;
    if (id && ativos.has(id) && id !== actorUser?.id) out.add(id);
  }
  return [...out];
}

type EntregarSino = (
  usuarios: WonWorkflowUser[],
  eventos: Array<{ para: unknown[]; tipo: 'sistema'; titulo: string; corpo?: string; link?: { tipo: 'negocio'; id: string } | null; ator?: { name?: string | null } | null; chave?: string | null }>
) => Promise<number>;

/** Grava o aviso na caixa de notificações (sino) de cada pessoa do público. */
export class SinoWonWorkflowNotifier implements WonWorkflowNotifier {
  readonly enabled = true;
  readonly name = 'sino';
  constructor(
    private readonly usuarios: () => WonWorkflowUser[],
    private readonly entregar: EntregarSino,
    private readonly env: Record<string, string | undefined> = process.env
  ) {}
  async notify(n: WonWorkflowNotification): Promise<{ delivered: boolean; reason?: string }> {
    const users = this.usuarios();
    const para = wonWorkflowRecipients(n, users, this.env);
    if (!para.length) return { delivered: false, reason: 'NO_RECIPIENTS' };
    const created = await this.entregar(users, [
      {
        para,
        tipo: 'sistema',
        titulo: `${KIND_LABEL[n.kind]}: ${n.title}`,
        corpo: n.text,
        link: { tipo: 'negocio', id: n.dealId },
        ator: n.actor ? { name: n.actor } : null,
        chave: `won-workflow:${n.id}`,
      },
    ]);
    return created > 0 ? { delivered: true } : { delivered: false, reason: 'NOT_SAVED' };
  }
}

/** Remetente das mensagens automáticas no chat interno. */
export const WON_WORKFLOW_CHAT_SENDER = Object.freeze({ uid: 'sti-hub-sistema', nome: 'STI-hub' });
export const WON_WORKFLOW_CHAT_GROUP_TITLE = 'Negócios Fechados';

/** Pedaço do chat interno que o aviso usa (ver modules/chat-interno/store.ts). */
export interface WonWorkflowChatPort {
  listarConversas(uid: string): Promise<Array<{ id: string; tipo: string; titulo: string; participantes: Array<{ uid: string }> }>>;
  criarGrupo(eu: { uid: string; nome: string }, titulo: string, outros: Array<{ uid: string; nome: string }>): Promise<{ id: string }>;
  adicionarAoGrupo(uid: string, conversaId: string, pessoas: Array<{ uid: string; nome: string }>): Promise<unknown>;
  enviarMensagem(eu: { uid: string; nome: string }, conversaId: string, texto: string): Promise<unknown>;
}

const CHAT_KINDS: readonly WonWorkflowNotificationKind[] = ['APROVADO', 'ENVIADO'];

/** Texto do chat (puro). */
export function formatWonWorkflowChatText(n: WonWorkflowNotification): string {
  const head = n.kind === 'APROVADO' ? 'Mais um NEGÓCIO FECHADO! Parabéns!' : n.kind === 'ENVIADO' ? 'Pedido a caminho do cliente' : KIND_LABEL[n.kind];
  const text = n.kind === 'APROVADO' ? n.text.replace(/^Mais um NEGÓCIO FECHADO!\s*/, '') : n.text;
  return `${head}\n${n.title}\n${text}`;
}

/**
 * Posta no grupo "Negócios Fechados" do chat interno (cria o grupo na primeira vez, com o dono do
 * negócio e os responsáveis de Operação, Financeiro e Gestão; quem faltar entra depois).
 */
export class ChatWonWorkflowNotifier implements WonWorkflowNotifier {
  readonly enabled = true;
  readonly name = 'chat-interno';
  constructor(
    private readonly chat: () => WonWorkflowChatPort,
    private readonly usuarios: () => WonWorkflowUser[],
    private readonly env: Record<string, string | undefined> = process.env
  ) {}
  async notify(n: WonWorkflowNotification): Promise<{ delivered: boolean; reason?: string }> {
    if (!n.chat || !CHAT_KINDS.includes(n.kind)) return { delivered: false, reason: 'NOT_FOR_CHAT' };
    const users = this.usuarios();
    const resp = resolveWonWorkflowResponsaveis(users, n.owner || { id: null, name: '' }, this.env);
    const byId = new Map(users.filter((u) => u.active !== false).map((u) => [u.id, u]));
    const members = [...new Set(Object.values(resp).map((r) => r.userId).filter((id): id is string => Boolean(id && byId.has(id))))].map((id) => ({
      uid: id,
      nome: String(byId.get(id)?.name || byId.get(id)?.email || id),
    }));
    const store = this.chat();
    const sender = { ...WON_WORKFLOW_CHAT_SENDER };
    const groups = await store.listarConversas(sender.uid);
    let group = groups.find((g) => g.tipo === 'grupo' && g.titulo === WON_WORKFLOW_CHAT_GROUP_TITLE);
    if (!group) {
      if (!members.length) return { delivered: false, reason: 'NO_RECIPIENTS' };
      const created = await store.criarGrupo(sender, WON_WORKFLOW_CHAT_GROUP_TITLE, members);
      group = { id: created.id, tipo: 'grupo', titulo: WON_WORKFLOW_CHAT_GROUP_TITLE, participantes: [{ uid: sender.uid }, ...members.map((m) => ({ uid: m.uid }))] };
    } else {
      const missing = members.filter((m) => !group!.participantes.some((p) => p.uid === m.uid));
      if (missing.length) await store.adicionarAoGrupo(sender.uid, group.id, missing);
    }
    const sent = await store.enviarMensagem(sender, group.id, formatWonWorkflowChatText(n));
    return sent ? { delivered: true } : { delivered: false, reason: 'NOT_SENT' };
  }
}

/** Envia por todos os canais ligados; conta como entregue se algum entregou. Falha de um não para os outros. */
export class CompositeWonWorkflowNotifier implements WonWorkflowNotifier {
  readonly enabled: boolean;
  readonly name: string;
  constructor(private readonly parts: WonWorkflowNotifier[]) {
    this.enabled = parts.some((p) => p.enabled);
    this.name = parts.filter((p) => p.enabled).map((p) => p.name).join('+') || 'desligado';
  }
  async notify(n: WonWorkflowNotification): Promise<{ delivered: boolean; reason?: string }> {
    let delivered = false;
    const reasons: string[] = [];
    for (const p of this.parts) {
      if (!p.enabled) continue;
      try {
        const r = await p.notify(n);
        if (r.delivered) delivered = true;
        else if (r.reason) reasons.push(`${p.name}:${r.reason}`);
      } catch {
        reasons.push(`${p.name}:ERROR`);
      }
    }
    return delivered ? { delivered: true } : { delivered: false, reason: reasons.join(',') || 'NONE' };
  }
}

/**
 * Notificador do servidor: Slack (se ligado) + sino + chat interno. O sino e o chat podem ser
 * desligados com STI_WON_WORKFLOW_SINO=0 e STI_WON_WORKFLOW_CHAT=0.
 */
export function buildWonWorkflowNotifier(deps: {
  env?: Record<string, string | undefined>;
  usuarios: () => WonWorkflowUser[];
  entregarSino: EntregarSino;
  chat?: () => WonWorkflowChatPort;
  fetchImpl?: FetchLike;
}): WonWorkflowNotifier {
  const env = deps.env || process.env;
  const parts: WonWorkflowNotifier[] = [resolveWonWorkflowNotifier(env, deps.fetchImpl)];
  if (String(env.STI_WON_WORKFLOW_SINO || '').trim() !== '0') parts.push(new SinoWonWorkflowNotifier(deps.usuarios, deps.entregarSino, env));
  if (deps.chat && String(env.STI_WON_WORKFLOW_CHAT || '').trim() !== '0') parts.push(new ChatWonWorkflowNotifier(deps.chat, deps.usuarios, env));
  return new CompositeWonWorkflowNotifier(parts);
}

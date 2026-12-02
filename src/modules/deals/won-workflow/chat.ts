// Chat interno do negócio (como os comentários do ClickUp) e linha do tempo unificada.
// O autor vem SEMPRE da sessão; o corpo da requisição nunca define autor nem data.
import { DEAL_MESSAGE_ACTIVITY_TYPES, type DealEvent, type DealMessage, type DealMessageActivityType } from './types';
import { defaultIdGen, WonWorkflowError, type IdGen } from './service';

export const DEAL_MESSAGE_MAX_CHARS = 4000;

export function buildDealMessage(input: {
  dealId: string;
  workflowId?: string | null;
  author: { id: string | null; name: string };
  body: unknown;
  now?: string;
  idGen?: IdGen;
}): DealMessage {
  const raw = (input.body && typeof input.body === 'object' ? input.body : {}) as Record<string, unknown>;
  const text = String(raw.body ?? raw.text ?? '').replace(/\r\n/g, '\n').trim();
  if (!text) throw new WonWorkflowError('EMPTY_MESSAGE', 'Escreva a mensagem.');
  if (text.length > DEAL_MESSAGE_MAX_CHARS) {
    throw new WonWorkflowError('MESSAGE_TOO_LONG', `A mensagem passa de ${DEAL_MESSAGE_MAX_CHARS} caracteres.`);
  }
  let activityType: DealMessageActivityType | null = null;
  if (raw.activityType !== undefined && raw.activityType !== null && raw.activityType !== '') {
    const a = String(raw.activityType).trim().toUpperCase();
    if (!(DEAL_MESSAGE_ACTIVITY_TYPES as readonly string[]).includes(a)) {
      throw new WonWorkflowError('INVALID_ACTIVITY', 'Tipo de atividade inválido.', 400, { options: DEAL_MESSAGE_ACTIVITY_TYPES });
    }
    activityType = a as DealMessageActivityType;
  }
  return {
    id: (input.idGen || defaultIdGen)('dmsg'),
    dealId: input.dealId,
    workflowId: input.workflowId || null,
    authorId: input.author.id,
    authorName: input.author.name,
    kind: activityType ? 'ACTIVITY' : 'MESSAGE',
    activityType,
    body: text,
    createdAt: input.now || new Date().toISOString(),
  };
}

/** Item da linha do tempo do negócio. */
export interface DealTimelineItem {
  id: string;
  source: 'CHAT' | 'WORKFLOW' | 'CRM';
  kind: string;
  title: string;
  body: string | null;
  author: string;
  workflowId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface CrmTimelineEventLike {
  id: string;
  type: string;
  title: string;
  body: string | null;
  actor: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
}

/** Mensagens + eventos automáticos (etapa, tarefa, campos) + eventos já existentes do CRM, do mais novo ao mais antigo. */
export function buildDealTimeline(input: {
  messages: DealMessage[];
  events: DealEvent[];
  crmEvents?: CrmTimelineEventLike[];
  limit?: number;
}): DealTimelineItem[] {
  const items: DealTimelineItem[] = [
    ...input.messages.map((m) => ({
      id: m.id,
      source: 'CHAT' as const,
      kind: m.kind === 'ACTIVITY' ? `ACTIVITY_${m.activityType}` : 'MESSAGE',
      title: m.kind === 'ACTIVITY' ? `Atividade registrada (${m.activityType})` : 'Mensagem',
      body: m.body,
      author: m.authorName,
      workflowId: m.workflowId,
      metadata: {},
      createdAt: m.createdAt,
    })),
    ...input.events.map((e) => ({
      id: e.id,
      source: 'WORKFLOW' as const,
      kind: e.type,
      title: e.title,
      body: e.body,
      author: e.actor,
      workflowId: e.workflowId,
      metadata: e.metadata,
      createdAt: e.createdAt,
    })),
    ...(input.crmEvents || []).map((e) => ({
      id: e.id,
      source: 'CRM' as const,
      kind: e.type,
      title: e.title,
      body: e.body,
      author: e.actor,
      workflowId: null,
      metadata: e.metadata || {},
      createdAt: e.createdAt,
    })),
  ];
  items.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : a.id < b.id ? 1 : -1));
  const limit = Math.max(1, Math.min(input.limit || 500, 1000));
  return items.slice(0, limit);
}

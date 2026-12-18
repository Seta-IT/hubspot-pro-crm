import type {
  WonWorkflowAssigneeRole,
  WonWorkflowFields,
  WonWorkflowSaleChannel,
  WonWorkflowStage,
} from './definition';

export interface WonWorkflow {
  id: string;
  dealId: string;
  proposalId: string;
  proposalCode: string;
  /** "nº — empresa — solução". */
  name: string;
  stage: WonWorkflowStage;
  /** Etapa de onde saiu para Pendências/Pausado (volta para ela ao resolver). */
  resumeStage: WonWorkflowStage | null;
  stageEnteredAt: string;
  channel: WonWorkflowSaleChannel;
  needsPurchase: boolean;
  /** Responsável = vendedor da proposta (regra 6). */
  ownerId: string | null;
  ownerName: string;
  fields: WonWorkflowFields;
  pendingReason: string | null;
  cancelReason: string | null;
  /** Etapa para a qual o aviso de atraso já saiu (evita repetir). */
  delayNotifiedStage: WonWorkflowStage | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  /** Controle otimista de concorrência. */
  version: number;
}

export interface WonWorkflowTask {
  id: string;
  workflowId: string;
  dealId: string;
  key: string;
  stage: WonWorkflowStage;
  title: string;
  assigneeRole: WonWorkflowAssigneeRole;
  order: number;
  done: boolean;
  doneAt: string | null;
  doneBy: string | null;
  createdAt: string;
}

export type DealEventType =
  | 'WORKFLOW_CREATED'
  | 'STAGE_CHANGED'
  | 'TASK_COMPLETED'
  | 'TASK_REOPENED'
  | 'FIELDS_UPDATED'
  | 'ATTACHMENT_ADDED'
  | 'ATTACHMENT_REMOVED';

/** Evento automático (etapa, tarefa, campos) mostrado na linha do tempo do negócio. */
export interface DealEvent {
  id: string;
  dealId: string;
  workflowId: string | null;
  type: DealEventType;
  title: string;
  body: string | null;
  actor: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export type DealMessageKind = 'MESSAGE' | 'ACTIVITY';
export const DEAL_MESSAGE_ACTIVITY_TYPES = ['NOTE', 'CALL', 'EMAIL', 'MEETING', 'TASK', 'VISIT'] as const;
export type DealMessageActivityType = (typeof DEAL_MESSAGE_ACTIVITY_TYPES)[number];

/** Mensagem do chat interno do negócio (como os comentários do ClickUp). */
export interface DealMessage {
  id: string;
  dealId: string;
  workflowId: string | null;
  authorId: string | null;
  authorName: string;
  kind: DealMessageKind;
  activityType: DealMessageActivityType | null;
  body: string;
  createdAt: string;
}

export type WonWorkflowNotificationKind = 'APROVADO' | 'ENVIADO' | 'ATRASO' | 'PENDENCIA' | 'ENCERRADO' | 'RECUSADO' | 'ETAPA';

/** Quem recebe o aviso no sino: o dono do negócio e/ou papéis da equipe (resolvidos no envio). */
export type WonWorkflowNotificationAudience = 'VENDEDOR' | 'OPERACAO' | 'FINANCEIRO' | 'GESTAO';

export interface WonWorkflowNotification {
  id: string;
  kind: WonWorkflowNotificationKind;
  dealId: string;
  workflowId: string | null;
  title: string;
  text: string;
  createdAt: string;
  /** Papéis que recebem no sino (vazio = só o registro/Slack). */
  audience?: WonWorkflowNotificationAudience[];
  /** Também vai para o grupo "Negócios Fechados" do chat interno (como o aviso do ClickUp). */
  chat?: boolean;
  /** Quem fez a ação (não é avisado do que ele mesmo fez). */
  actor?: string | null;
  /** Dono do negócio no momento do aviso (para resolver o papel Vendedor). */
  owner?: { id: string | null; name: string } | null;
}

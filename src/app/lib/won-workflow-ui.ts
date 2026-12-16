/**
 * Fluxo de ganho e chat do negócio (STI HUB CRM) — regras puras da tela e cliente HTTP.
 * Sem React e sem dependência de servidor: usado por DealWonWorkflowPanel / DealChatPanel e pelos testes.
 * As permissões reais são do servidor (RBAC); aqui só se decide o que mostrar.
 */
import {
  WON_WORKFLOW_FLOW_STAGES,
  WON_WORKFLOW_FREIGHT_PAID_BY_OPTIONS,
  WON_WORKFLOW_SHIPPING_OPTIONS,
  WON_WORKFLOW_STAGE_LABELS,
  WON_WORKFLOW_SUPPLIER_OPTIONS,
  nextWonWorkflowStage,
  type WonWorkflowStage,
} from '../../modules/deals/won-workflow/definition';
import {
  DEAL_MESSAGE_ACTIVITY_TYPES,
  type DealMessage,
  type WonWorkflow,
  type WonWorkflowTask,
} from '../../modules/deals/won-workflow/types';

export { WON_WORKFLOW_FREIGHT_PAID_BY_OPTIONS, WON_WORKFLOW_SHIPPING_OPTIONS, WON_WORKFLOW_SUPPLIER_OPTIONS, DEAL_MESSAGE_ACTIVITY_TYPES };
export const WON_WORKFLOW_STAGE_LABEL = WON_WORKFLOW_STAGE_LABELS;

export type FetchLike = (input: string, init?: { method?: string; headers?: Record<string, string>; body?: string; cache?: 'no-store' }) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

export interface WonWorkflowViewData {
  workflow: WonWorkflow;
  tasks: WonWorkflowTask[];
  delay: { delayed: boolean; daysInStage: number; slaDays: number | null };
  stages: Array<{ id: WonWorkflowStage; label: string }>;
}

export interface DealTimelineEntry {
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

export interface DealChatData {
  messages: DealMessage[];
  timeline: DealTimelineEntry[];
}

export type ApiFailureKind = 'migration_pending' | 'forbidden' | 'not_found' | 'conflict' | 'invalid' | 'error';
export type ApiResult<T> = { ok: true; data: T; extra?: Record<string, unknown> } | { ok: false; kind: ApiFailureKind; message: string; code?: string };

/** Mensagens da tela para cada falha (texto fixo, sem dados do servidor além do erro de validação). */
export const WON_WORKFLOW_MIGRATION_PENDING_MESSAGE =
  'O fluxo de ganho e o chat do negócio ainda não foram ativados neste ambiente. Assim que a atualização do banco for aplicada, esta tela passa a funcionar. Nada se perdeu e as propostas seguem normais.';
export const WON_WORKFLOW_FORBIDDEN_MESSAGE = 'Você não tem permissão para ver o fluxo de ganho e o chat deste negócio.';

async function call<T>(fetchImpl: FetchLike, url: string, init?: { method?: string; body?: unknown }): Promise<ApiResult<T>> {
  try {
    const res = await fetchImpl(url, {
      method: init?.method || 'GET',
      cache: 'no-store',
      ...(init?.body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(init.body) } : {}),
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.ok) {
      const { data, ...extra } = json;
      return { ok: true, data: data as T, extra };
    }
    const code = typeof json.code === 'string' ? json.code : undefined;
    const message = typeof json.error === 'string' ? json.error : 'Não foi possível concluir. Tente novamente.';
    if (res.status === 503 && code === 'WON_WORKFLOW_MIGRATION_PENDING') {
      return { ok: false, kind: 'migration_pending', message: WON_WORKFLOW_MIGRATION_PENDING_MESSAGE, code };
    }
    if (res.status === 401 || res.status === 403) return { ok: false, kind: 'forbidden', message: WON_WORKFLOW_FORBIDDEN_MESSAGE, code };
    if (res.status === 404) return { ok: false, kind: 'not_found', message, code };
    if (res.status === 409) return { ok: false, kind: 'conflict', message, code };
    if (res.status === 400) return { ok: false, kind: 'invalid', message, code };
    return { ok: false, kind: 'error', message, code };
  } catch {
    return { ok: false, kind: 'error', message: 'Sem conexão com o servidor. Tente novamente.' };
  }
}

const base = (dealId: string) => `/api/deals/${encodeURIComponent(dealId)}`;

export const wonWorkflowApi = {
  /** `data` null = o negócio ainda não tem fluxo. */
  load: (f: FetchLike, dealId: string) => call<WonWorkflowViewData | null>(f, `${base(dealId)}/won-workflow`),
  open: (f: FetchLike, dealId: string) => call<WonWorkflowViewData>(f, `${base(dealId)}/won-workflow`, { method: 'POST', body: {} }),
  moveStage: (f: FetchLike, dealId: string, stage: WonWorkflowStage, reason?: string) =>
    call<WonWorkflowViewData>(f, `${base(dealId)}/won-workflow/stage`, { method: 'POST', body: { stage, ...(reason ? { reason } : {}) } }),
  setTask: (f: FetchLike, dealId: string, taskId: string, done: boolean) =>
    call<WonWorkflowViewData>(f, `${base(dealId)}/won-workflow/tasks/${encodeURIComponent(taskId)}`, { method: 'PATCH', body: { done } }),
  updateFields: (f: FetchLike, dealId: string, fields: Record<string, unknown>) =>
    call<WonWorkflowViewData>(f, `${base(dealId)}/won-workflow/fields`, { method: 'PATCH', body: { fields } }),
  loadChat: (f: FetchLike, dealId: string) => call<DealChatData>(f, `${base(dealId)}/chat`),
  postMessage: (f: FetchLike, dealId: string, body: string, activityType?: string) =>
    call<DealMessage>(f, `${base(dealId)}/chat`, { method: 'POST', body: { body, ...(activityType ? { activityType } : {}) } }),
};

// ---------------------------------------------------------------------------
// Abertura manual do fluxo (negócio ganho sem fluxo)
// ---------------------------------------------------------------------------
export interface OpenFlowAvailability {
  /** Botão "Abrir fluxo agora" habilitado. */
  enabled: boolean;
  /** Orientação mostrada quando o botão não pode ser usado (nunca um erro depois do clique). */
  guidance: string | null;
}

export const WON_WORKFLOW_NO_PROPOSAL_GUIDANCE =
  'Este negócio não tem proposta do ERP vinculada. Crie a proposta pelo botão "Criar proposta" (ou vincule uma existente) e aprove-a: o fluxo de ganho abre sozinho.';
export const WON_WORKFLOW_NOT_WON_GUIDANCE =
  'O negócio ainda não está na etapa de ganho. O fluxo de ganho abre sozinho quando a proposta vinculada é aprovada (ou quando o negócio for movido para Ganho).';

/**
 * Espelha as regras de POST /api/deals/:id/won-workflow para a tela não oferecer um botão que não funciona:
 * só abre com proposta do ERP vinculada E negócio em etapa de ganho.
 */
export function openFlowAvailability(input: { hasLinkedProposal: boolean; dealWon: boolean }): OpenFlowAvailability {
  if (!input.hasLinkedProposal) return { enabled: false, guidance: WON_WORKFLOW_NO_PROPOSAL_GUIDANCE };
  if (!input.dealWon) return { enabled: false, guidance: WON_WORKFLOW_NOT_WON_GUIDANCE };
  return { enabled: true, guidance: null };
}

// ---------------------------------------------------------------------------
// Etapas
// ---------------------------------------------------------------------------
export interface StepperStep {
  id: WonWorkflowStage;
  label: string;
  state: 'done' | 'current' | 'upcoming';
}

/** Barra de etapas do fluxo (Compra só aparece quando há aquisição). Fora do fluxo: Pendências/Pausado marcam a etapa de origem. */
export function buildStepper(wf: Pick<WonWorkflow, 'stage' | 'resumeStage' | 'needsPurchase'>): StepperStep[] {
  const flow = WON_WORKFLOW_FLOW_STAGES.filter((s) => wf.needsPurchase || s !== 'COMPRA');
  const anchor: WonWorkflowStage = wf.stage === 'CONCLUIDO' ? 'CONCLUIDO' : flow.includes(wf.stage as never) ? wf.stage : wf.resumeStage || flow[0];
  const anchorIdx = anchor === 'CONCLUIDO' ? flow.length : Math.max(0, flow.indexOf(anchor as never));
  return flow.map((id, i) => ({
    id,
    label: WON_WORKFLOW_STAGE_LABELS[id],
    state: i < anchorIdx ? 'done' : i === anchorIdx ? 'current' : 'upcoming',
  }));
}

export interface StageMoveOption {
  to: WonWorkflowStage;
  label: string;
  kind: 'advance' | 'resume' | 'side';
  reasonRequired: boolean;
}

export function isWorkflowClosed(wf: Pick<WonWorkflow, 'stage'>): boolean {
  return wf.stage === 'CANCELADO' || wf.stage === 'CONCLUIDO';
}

/** Movimentos possíveis a partir da etapa atual (todos pedem confirmação na tela). */
export function stageMoveOptions(wf: Pick<WonWorkflow, 'stage' | 'resumeStage' | 'needsPurchase'>): StageMoveOption[] {
  if (isWorkflowClosed(wf)) return [];
  const out: StageMoveOption[] = [];
  const parked = wf.stage === 'PENDENCIAS' || wf.stage === 'PAUSADO';
  if (parked) {
    const back = wf.resumeStage || 'CONTRATO';
    out.push({ to: back, label: `Voltar para ${WON_WORKFLOW_STAGE_LABELS[back]}`, kind: 'resume', reasonRequired: false });
  } else {
    const next = nextWonWorkflowStage(wf.stage, wf.needsPurchase);
    if (next) {
      out.push({
        to: next,
        label: next === 'CONCLUIDO' ? 'Concluir negócio' : `Avançar para ${WON_WORKFLOW_STAGE_LABELS[next]}`,
        kind: 'advance',
        reasonRequired: false,
      });
    }
  }
  if (wf.stage !== 'PENDENCIAS') out.push({ to: 'PENDENCIAS', label: 'Registrar pendência', kind: 'side', reasonRequired: true });
  if (wf.stage !== 'PAUSADO') out.push({ to: 'PAUSADO', label: 'Pausar', kind: 'side', reasonRequired: false });
  out.push({ to: 'CANCELADO', label: 'Cancelar negócio', kind: 'side', reasonRequired: true });
  // Mover para outra etapa do fluxo (voltar ou pular), exceto a atual e as já oferecidas.
  for (const s of WON_WORKFLOW_FLOW_STAGES) {
    if (s === wf.stage || (s === 'COMPRA' && !wf.needsPurchase) || out.some((o) => o.to === s)) continue;
    out.push({ to: s, label: `Mover para ${WON_WORKFLOW_STAGE_LABELS[s]}`, kind: 'side', reasonRequired: false });
  }
  return out;
}

export function stageMoveConfirmText(from: WonWorkflowStage, to: WonWorkflowStage): string {
  return `Confirmar a mudança de "${WON_WORKFLOW_STAGE_LABELS[from]}" para "${WON_WORKFLOW_STAGE_LABELS[to]}"?`;
}

// ---------------------------------------------------------------------------
// Atraso, tarefas, campos, permissões
// ---------------------------------------------------------------------------
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export interface DelayIndicator {
  tone: 'late' | 'ok' | 'none';
  label: string;
}

export function delayIndicator(view: Pick<WonWorkflowViewData, 'delay' | 'workflow'>): DelayIndicator {
  if (isWorkflowClosed(view.workflow)) return { tone: 'none', label: 'Fluxo encerrado' };
  const { delayed, daysInStage, slaDays } = view.delay;
  if (slaDays === null) return { tone: 'none', label: `${plural(daysInStage, 'dia', 'dias')} na etapa` };
  if (delayed) return { tone: 'late', label: `Atrasado: ${plural(daysInStage, 'dia', 'dias')} na etapa (prazo ${plural(slaDays, 'dia', 'dias')})` };
  return { tone: 'ok', label: `No prazo: ${plural(daysInStage, 'dia', 'dias')} na etapa (prazo ${plural(slaDays, 'dia', 'dias')})` };
}

export interface TaskGroup {
  stage: WonWorkflowStage;
  label: string;
  isChecklistMl: boolean;
  tasks: WonWorkflowTask[];
  done: number;
}

/** Tarefas agrupadas por etapa, na ordem do fluxo; o checklist do Mercado Livre sai em grupo próprio. */
export function groupTasks(tasks: WonWorkflowTask[]): { groups: TaskGroup[]; ml: TaskGroup | null } {
  const sorted = [...tasks].sort((a, b) => a.order - b.order);
  const isMl = (t: WonWorkflowTask) => t.key.startsWith('ml-');
  const mk = (stage: WonWorkflowStage, label: string, list: WonWorkflowTask[], ml: boolean): TaskGroup => ({
    stage,
    label,
    isChecklistMl: ml,
    tasks: list,
    done: list.filter((t) => t.done).length,
  });
  const groups: TaskGroup[] = [];
  for (const stage of WON_WORKFLOW_FLOW_STAGES) {
    const list = sorted.filter((t) => t.stage === stage && !isMl(t));
    if (list.length) groups.push(mk(stage, WON_WORKFLOW_STAGE_LABELS[stage], list, false));
  }
  const mlList = sorted.filter(isMl);
  return { groups, ml: mlList.length ? mk('SEPARACAO', 'Checklist Mercado Livre', mlList, true) : null };
}

export interface WonWorkflowAccess {
  canEdit: boolean;
  readOnlyNotice: string | null;
}

/** Só leitura sem a permissão de editar negócios (o servidor confere de novo). */
export function wonWorkflowAccess(canEditDeal: boolean): WonWorkflowAccess {
  return canEditDeal ? { canEdit: true, readOnlyNotice: null } : { canEdit: false, readOnlyNotice: 'Somente leitura: você não tem permissão para editar negócios.' };
}

export interface FieldsDraft {
  shipping: string;
  freightPaidBy: string;
  tracking: string;
  invoiceNumber: string;
  itemsSent: string;
  marketplaceOrderNumber: string;
  solution: string;
  needsPurchase: boolean;
  supplierOrders: Array<{ supplier: string; orderNumber: string }>;
}

export function fieldsDraftFrom(wf: WonWorkflow): FieldsDraft {
  const f = wf.fields;
  return {
    shipping: f.shipping || '',
    freightPaidBy: f.freightPaidBy || '',
    tracking: f.tracking || '',
    invoiceNumber: f.invoiceNumber || '',
    itemsSent: f.itemsSent || '',
    marketplaceOrderNumber: f.marketplaceOrderNumber || '',
    solution: f.solution || '',
    needsPurchase: wf.needsPurchase,
    supplierOrders: f.supplierOrders.map((s) => ({ ...s })),
  };
}

/** Só envia o que mudou (vazio vira null para limpar o campo). */
export function fieldsPatchFrom(wf: WonWorkflow, draft: FieldsDraft): Record<string, unknown> {
  const before = fieldsDraftFrom(wf);
  const patch: Record<string, unknown> = {};
  for (const k of ['shipping', 'freightPaidBy', 'tracking', 'invoiceNumber', 'itemsSent', 'marketplaceOrderNumber'] as const) {
    if (draft[k] !== before[k]) patch[k] = draft[k].trim() === '' ? null : draft[k];
  }
  if (draft.solution !== before.solution) patch.solution = draft.solution;
  if (draft.needsPurchase !== before.needsPurchase) patch.needsPurchase = draft.needsPurchase;
  const clean = draft.supplierOrders.filter((s) => s.supplier);
  if (JSON.stringify(clean) !== JSON.stringify(before.supplierOrders)) patch.supplierOrders = clean;
  return patch;
}

// ---------------------------------------------------------------------------
// Chat e linha do tempo
// ---------------------------------------------------------------------------
const ACTIVITY_LABEL: Record<string, string> = {
  NOTE: 'Nota',
  CALL: 'Ligação',
  EMAIL: 'E-mail',
  MEETING: 'Reunião',
  TASK: 'Tarefa',
  VISIT: 'Visita',
};
export const activityTypeLabel = (t: string): string => ACTIVITY_LABEL[t] || t;

/** dd/mm/aaaa hh:mm (America/Sao_Paulo), sem depender do locale do navegador. */
export function formatChatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const parts = new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(d);
  const g = (t: string) => parts.find((p) => p.type === t)?.value || '';
  return `${g('day')}/${g('month')}/${g('year')} ${g('hour')}:${g('minute')}`;
}

export type TimelineFilter = 'ALL' | 'CHAT' | 'EVENTS';

export function filterTimeline(items: DealTimelineEntry[], filter: TimelineFilter): DealTimelineEntry[] {
  if (filter === 'CHAT') return items.filter((i) => i.source === 'CHAT');
  if (filter === 'EVENTS') return items.filter((i) => i.source !== 'CHAT');
  return items;
}

export const DEAL_CHAT_MAX_CHARS = 4000;

/** Texto pronto para enviar, ou o motivo de não poder. */
export function validateChatDraft(text: string): { ok: true; body: string } | { ok: false; message: string } {
  const body = String(text || '').trim();
  if (!body) return { ok: false, message: 'Escreva a mensagem.' };
  if (body.length > DEAL_CHAT_MAX_CHARS) return { ok: false, message: `A mensagem passa de ${DEAL_CHAT_MAX_CHARS} caracteres.` };
  return { ok: true, body };
}

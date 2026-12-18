// STI-hub — motor da sequência de follow-up da etapa "Proposta Enviada".
// Funções de agenda, parada e inscrição são puras ou usam o repositório; o envio
// de e-mail passa por deps injetadas (Outlook 365 / Graph no runtime, mock nos testes).

import { resolveConfiguredPublicOrigin } from '../../lib/platform';
import type { CrmRepository } from '../../db/repository';
import { newTrackingId } from '../email/mail-tracking';
import type { Company, Contact, Deal, Pipeline, ProposalFollowupEnrollment, FollowupEnrollmentStatus, FollowupStopReason, FollowupSentStep } from '../../db/types';
export type { ProposalFollowupEnrollment, FollowupEnrollmentStatus, FollowupStopReason, FollowupSentStep };
import {
  FOLLOWUP_BUSINESS_END,
  FOLLOWUP_BUSINESS_START,
  FOLLOWUP_DEFAULT_ADVANTAGE,
  FOLLOWUP_DEFAULT_TEMPLATES,
  FOLLOWUP_LOST_FEEDBACK_TEMPLATE,
  FOLLOWUP_SOLUTION_ADVANTAGES,
  FOLLOWUP_HOLIDAYS,
  FOLLOWUP_MAX_SENDS_PER_RUN,
  FOLLOWUP_SCHEDULE_OFFSET_DAYS,
  FOLLOWUP_STOP_LABEL,
  FOLLOWUP_TEMPLATE_IDS,
  FOLLOWUP_TIMEZONE,
  FOLLOWUP_TRIGGER_STAGES,
  followupOnlyDealIds,
  isProposalFollowupEnabled,
} from './proposal-followup-config';
import { HUBSPOT_SYSTEM_PROPERTIES, optionLabel } from '../properties/property-definitions';
import { isInventedContactEmail } from '../data-health/invented-contact-email';
import { isFollowupContinueStage as isCanonicalFollowupContinueStage } from './sales-pipeline-stages';

/** Passo enviado na resposta de status: sem destinatário nem outros dados pessoais. */
export interface FollowupSentStepView {
  stepIndex: number;
  offsetDays: number;
  templateId: string;
  sentAt: string;
  status: 'sent';
}

export type FollowupEnrollmentView = Omit<ProposalFollowupEnrollment, 'sentSteps'> & {
  sentSteps: FollowupSentStepView[];
};

export interface FollowupStatusView {
  enabled: boolean;
  enrollment: FollowupEnrollmentView | null;
  statusLabel: string;
  nextSendLabel: string | null;
  sentLabel: string;
  stopLabel: string | null;
  canPause: boolean;
  canResume: boolean;
  /** Pode iniciar à mão (proposta enviada fora do STI-hub). */
  canStart?: boolean;
}

export const OWNER_MAILBOX_UNAVAILABLE_DETAIL = 'Dono sem caixa conectada ou não identificado';

export function toPublicSentStep(step: FollowupSentStep): FollowupSentStepView {
  return {
    stepIndex: step.stepIndex,
    offsetDays: step.offsetDays,
    templateId: step.templateId,
    sentAt: step.sentAt,
    status: 'sent',
  };
}

export function toPublicEnrollment(enrollment: ProposalFollowupEnrollment): FollowupEnrollmentView {
  return {
    ...enrollment,
    sentSteps: (enrollment.sentSteps || []).map(toPublicSentStep),
  };
}

function publicEnrollmentOrNull(enrollment: ProposalFollowupEnrollment | null): FollowupEnrollmentView | null {
  return enrollment ? toPublicEnrollment(enrollment) : null;
}

export interface FollowupTemplateVars {
  contato: string;
  empresa: string;
  negocio: string;
  link_proposta: string;
  vendedor: string;
  /** Solução do negócio (rótulo); sem solução, o título do negócio. */
  solucao?: string;
  /** Dia (dd/mm/aaaa) em que a proposta foi enviada. */
  data_envio?: string;
  vantagem?: string;
  vantagem_2?: string;
}

export interface FollowupSendDeps {
  listAccounts(ownerEmail: string): Promise<{ id: string; ownerEmail: string; mailboxAddress: string; displayName?: string; status: string }[]>;
  sendMail(input: {
    ownerEmail: string;
    accountId: string;
    to: string[];
    subject: string;
    html: string;
    text: string;
    dealId: string;
    contactId: string | null;
    companyId: string | null;
    trackingId: string;
  }): Promise<{ id: string; conversationId?: string | null; internetMessageId?: string | null; trackingId?: string | null }>;
  listDealMessages?(dealId: string): Promise<Array<{
    direction: string;
    conversationId?: string | null;
    trackingId?: string | null;
    clickCount?: number;
    dealId?: string | null;
  }>>;
  /** Mensagens ligadas ao contato ou à empresa (resposta em e-mail novo, fora da conversa da sequência). */
  listRecordMessages?(ref: { contactId?: string | null; companyId?: string | null }): Promise<Array<{
    direction: string;
    occurredAt?: string | null;
    fromAddress?: string | null;
  }>>;
  /** Busca respostas e enviados das caixas dos donos antes de decidir os envios do dia. */
  syncOwnerMailboxes?(ownerEmails: string[]): Promise<void>;
}

const TZ = FOLLOWUP_TIMEZONE;

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** Data civil YYYY-MM-DD no fuso de São Paulo. */
export function civilDateInTimezone(at: Date, timeZone = TZ): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(at);
  const g = (t: string) => parts.find((p) => p.type === t)?.value || '00';
  return `${g('year')}-${g('month')}-${g('day')}`;
}

function civilTimeInTimezone(at: Date, timeZone = TZ): { hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  const g = (t: string) => Number(parts.find((p) => p.type === t)?.value || 0);
  return { hour: g('hour'), minute: g('minute') };
}

function weekdayInTimezone(at: Date, timeZone = TZ): number {
  const wd = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }).format(at);
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(wd);
}

/** Instante UTC correspondente a YYYY-MM-DD HH:MM no fuso informado. */
export function zonedCivilToUtc(ymd: string, hm: string, timeZone = TZ): Date {
  const [y, mo, d] = ymd.split('-').map(Number);
  const [h, mi] = hm.split(':').map(Number);
  let utc = Date.UTC(y, mo - 1, d, h, mi, 0);
  for (let i = 0; i < 3; i++) {
    const cur = civilDateInTimezone(new Date(utc), timeZone);
    const tm = civilTimeInTimezone(new Date(utc), timeZone);
    const got = Date.UTC(
      Number(cur.slice(0, 4)),
      Number(cur.slice(5, 7)) - 1,
      Number(cur.slice(8, 10)),
      tm.hour,
      tm.minute,
      0
    );
    const want = Date.UTC(y, mo - 1, d, h, mi, 0);
    utc += want - got;
  }
  return new Date(utc);
}

function addDaysYmd(ymd: string, days: number): string {
  const [y, mo, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, mo - 1, d + days));
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

export function isWeekendOrHoliday(ymd: string, holidays: readonly string[] = FOLLOWUP_HOLIDAYS): boolean {
  const [y, mo, d] = ymd.split('-').map(Number);
  const wd = new Date(Date.UTC(y, mo - 1, d)).getUTCDay(); // civil date as UTC noon-safe
  // weekday of a Y-M-D civil date is the UTC weekday of that Y-M-D (calendar, not timezone)
  // For Brazil this matches because we pass the already-zoned civil date.
  if (wd === 0 || wd === 6) return true;
  return holidays.includes(ymd);
}

/** Empurra para o próximo horário comercial (seg–sex, 08:30–18:00, America/Sao_Paulo). */
export function nextBusinessInstant(at: Date, now?: Date): Date {
  const base = now && at.getTime() < now.getTime() ? now : at;
  let ymd = civilDateInTimezone(base);
  let { hour, minute } = civilTimeInTimezone(base);
  const [endH, endM] = FOLLOWUP_BUSINESS_END.split(':').map(Number);
  const [startH, startM] = FOLLOWUP_BUSINESS_START.split(':').map(Number);
  const minutes = hour * 60 + minute;
  if (isWeekendOrHoliday(ymd) || minutes >= endH * 60 + endM) {
    do {
      ymd = addDaysYmd(ymd, 1);
    } while (isWeekendOrHoliday(ymd));
    return zonedCivilToUtc(ymd, FOLLOWUP_BUSINESS_START);
  }
  if (minutes < startH * 60 + startM) {
    return zonedCivilToUtc(ymd, FOLLOWUP_BUSINESS_START);
  }
  return base;
}

/** Agenda o passo `stepIndex` (0..8) a partir de `enteredAt`, já no horário comercial. */
export function scheduleFollowupStep(enteredAt: Date, stepIndex: number, now?: Date): Date {
  const days = FOLLOWUP_SCHEDULE_OFFSET_DAYS[stepIndex];
  if (days == null) throw new Error(`Passo de follow-up inválido: ${stepIndex}`);
  const enteredYmd = civilDateInTimezone(enteredAt);
  const dueYmd = addDaysYmd(enteredYmd, days);
  const due = zonedCivilToUtc(dueYmd, FOLLOWUP_BUSINESS_START);
  return nextBusinessInstant(due, now);
}

export function isFollowupTriggerStage(
  pipelineId: string | null | undefined,
  stageId: string | null | undefined,
  pipelines?: readonly Pipeline[]
): boolean {
  if (!stageId) return false;
  if (FOLLOWUP_TRIGGER_STAGES.some((s) => s.stageId === stageId && (!pipelineId || s.pipelineId === pipelineId))) {
    return true;
  }
  if (!pipelines) return false;
  const pipe = pipelines.find((p) => p.id === pipelineId) || pipelines.find((p) => p.stages.some((s) => s.id === stageId));
  const st = pipe?.stages.find((s) => s.id === stageId);
  if (!st || st.isClosed || st.isWon) return false;
  const name = st.name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  // Funis customizados: etapa cujo nome evoca proposta enviada / de aditivo, nunca funil de compras.
  if (pipe?.name.toLowerCase().includes('fornecedor') || pipe?.name.toLowerCase().includes('compra')) return false;
  return name.includes('proposta') && (name.includes('enviad') || name.includes('aditivo') || name.includes('simulacao'));
}

/**
 * Etapas em que uma inscrição JÁ ATIVA continua (não para por STAGE_CHANGED):
 * a etapa-gatilho + FUP + Final FuP no funil de venda.
 * A inscrição em si só acontece em isFollowupTriggerStage (Proposta Enviada).
 */
export function isFollowupActiveStage(
  pipelineId: string | null | undefined,
  stageId: string | null | undefined,
  pipelines?: readonly Pipeline[]
): boolean {
  if (isFollowupTriggerStage(pipelineId, stageId, pipelines)) return true;
  if (isCanonicalFollowupContinueStage(pipelineId, stageId)) return true;
  if (!stageId || !pipelines) return false;
  const pipe = pipelines.find((p) => p.id === pipelineId) || pipelines.find((p) => p.stages.some((s) => s.id === stageId));
  const st = pipe?.stages.find((s) => s.id === stageId);
  if (!st || st.isClosed || st.isWon) return false;
  if (pipe?.name.toLowerCase().includes('fornecedor') || pipe?.name.toLowerCase().includes('compra')) return false;
  const name = st.name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  return name === 'fup' || name === 'final fup' || name.replace(/\s+/g, '') === 'finalfup';
}

/** Substitui {var} e {{var}} (e aliases no estilo do painel de modelos). */
export function renderFollowupTemplate(text: string, vars: FollowupTemplateVars): string {
  const solucao = vars.solucao || vars.negocio;
  const withCompany = (t: string | undefined) => String(t || '').replace(/\{\{?\s*empresa\s*\}?\}/g, vars.empresa);
  const aliases: Record<string, string> = {
    solucao,
    'solução': solucao,
    solucão: solucao,
    data_envio: vars.data_envio || '',
    vantagem: withCompany(vars.vantagem),
    vantagem_2: withCompany(vars.vantagem_2),
    contato: vars.contato,
    empresa: vars.empresa,
    negocio: vars.negocio,
    negócio: vars.negocio,
    link_proposta: vars.link_proposta,
    vendedor: vars.vendedor,
    'contact.firstName': vars.contato,
    'company.name': vars.empresa,
    'deal.title': vars.negocio,
    'sender.name': vars.vendedor,
    'proposta.link': vars.link_proposta,
  };
  return String(text || '').replace(/\{\{?\s*([\p{L}0-9_./]+)\s*\}?\}/gu, (raw, key: string) => {
    const v = aliases[key] ?? aliases[key.toLowerCase()];
    return v != null ? v : raw;
  });
}

export function formatFollowupStatus(enrollment: ProposalFollowupEnrollment | null, enabled: boolean): FollowupStatusView {
  const publicEnrollment = publicEnrollmentOrNull(enrollment);
  if (!enabled && !enrollment) {
    return {
      enabled,
      enrollment: null,
      statusLabel: 'Recurso desligado',
      nextSendLabel: null,
      sentLabel: '',
      stopLabel: null,
      canPause: false,
      canResume: false,
    };
  }
  if (!enrollment) {
    return {
      enabled,
      enrollment: null,
      statusLabel: 'Não iniciada',
      nextSendLabel: null,
      sentLabel: '0 de 9 enviados',
      stopLabel: null,
      canPause: false,
      canResume: false,
    };
  }
  const total = FOLLOWUP_SCHEDULE_OFFSET_DAYS.length;
  const sentLabel = `${enrollment.sentCount} de ${total} enviados`;
  if (enrollment.status === 'ACTIVE') {
    return {
      enabled,
      enrollment: publicEnrollment,
      statusLabel: 'Ativa',
      nextSendLabel: enrollment.nextSendAt
        ? new Date(enrollment.nextSendAt).toLocaleString('pt-BR', { timeZone: TZ, dateStyle: 'short', timeStyle: 'short' })
        : null,
      sentLabel,
      stopLabel: null,
      canPause: true,
      canResume: false,
    };
  }
  if (enrollment.status === 'PAUSED') {
    return {
      enabled,
      enrollment: publicEnrollment,
      statusLabel: 'Pausada',
      nextSendLabel: enrollment.nextSendAt
        ? new Date(enrollment.nextSendAt).toLocaleString('pt-BR', { timeZone: TZ, dateStyle: 'short', timeStyle: 'short' })
        : null,
      sentLabel,
      stopLabel: enrollment.stopReason ? FOLLOWUP_STOP_LABEL[enrollment.stopReason] : FOLLOWUP_STOP_LABEL.MANUAL_PAUSE,
      canPause: false,
      canResume: enabled,
    };
  }
  if (enrollment.status === 'COMPLETED') {
    return {
      enabled,
      enrollment: publicEnrollment,
      statusLabel: 'Concluída',
      nextSendLabel: null,
      sentLabel,
      stopLabel: FOLLOWUP_STOP_LABEL.COMPLETED,
      canPause: false,
      canResume: false,
    };
  }
  return {
    enabled,
    enrollment: publicEnrollment,
    statusLabel: 'Parada',
    nextSendLabel: null,
    sentLabel,
    stopLabel: enrollment.stopReason ? FOLLOWUP_STOP_LABEL[enrollment.stopReason] : enrollment.stopDetail,
    canPause: false,
    canResume: false,
  };
}

function newId(): string {
  return `pfu-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function ensureFollowupTemplates(repo: CrmRepository, nowIso = new Date().toISOString()): number {
  let created = 0;
  const existing = new Set(repo.listEmailTemplates().map((t) => t.id));
  for (const tpl of [...FOLLOWUP_DEFAULT_TEMPLATES, FOLLOWUP_LOST_FEEDBACK_TEMPLATE]) {
    if (existing.has(tpl.id)) continue;
    repo.createEmailTemplate({
      id: tpl.id,
      name: tpl.name,
      category: 'FOLLOW_UP',
      subject: tpl.subject,
      body: tpl.body,
      createdBy: 'Sistema',
      usageCount: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    created += 1;
  }
  return created;
}

function resolveTemplate(repo: CrmRepository, stepIndex: number | 'feedback'): { id: string; subject: string; body: string } {
  const id = stepIndex === 'feedback' ? FOLLOWUP_LOST_FEEDBACK_TEMPLATE.id : FOLLOWUP_TEMPLATE_IDS[stepIndex];
  const found = repo.listEmailTemplates().find((t) => t.id === id);
  const fallback = stepIndex === 'feedback' ? FOLLOWUP_LOST_FEEDBACK_TEMPLATE : FOLLOWUP_DEFAULT_TEMPLATES[stepIndex];
  return {
    id,
    subject: found?.subject || fallback.subject,
    body: found?.body || fallback.body,
  };
}

export function resolveDealOwner(repo: CrmRepository, deal: Deal): { email: string; name: string } | null {
  const resolved = repo.resolveDealOwnerUser?.(deal);
  if (resolved?.email?.trim()) return resolved;
  return null;
}

function proposalLinkForDeal(repo: CrmRepository, deal: Deal): string {
  try {
    const list = repo.listProposals?.() || [];
    const prop = list.find((p: { dealId?: string | null }) => p.dealId === deal.id) || list.find((p: { companyId?: string | null }) => deal.companyId && p.companyId === deal.companyId);
    if (!prop) return '';
    const code = (prop as { publicCode?: string; shortCode?: string; code?: string }).publicCode
      || (prop as { shortCode?: string }).shortCode
      || (prop as { code?: string }).code;
    const origin = resolveConfiguredPublicOrigin();
    return origin && code ? `${origin}/p/${code}` : '';
  } catch {
    return '';
  }
}

const SOLUTION_KEYS = ['solucao', 'solutionTag', 'solução'] as const;

function normalizeKey(v: string): string {
  return v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

/** Rótulo da Solução do negócio (propriedade "solucao"); vazio quando não preenchida. */
export function dealSolutionLabel(deal: Pick<Deal, 'customProperties'>, repo?: Pick<CrmRepository, 'listPropertyDefinitions'>): string {
  const props = (deal.customProperties || {}) as Record<string, unknown>;
  const raw = SOLUTION_KEYS.map((k) => props[k]).find((v) => v != null && String(v).trim() !== '');
  if (raw == null) return '';
  const first = String(raw).split(';')[0].trim();
  let defs = HUBSPOT_SYSTEM_PROPERTIES;
  try {
    defs = repo?.listPropertyDefinitions?.() || defs;
  } catch { /* usa as definições do sistema */ }
  const def = defs.find((d) => d.objectType === 'DEAL' && d.name === 'solucao');
  return optionLabel(def, first) || first;
}

export function solutionAdvantages(deal: Pick<Deal, 'customProperties'>, repo?: Pick<CrmRepository, 'listPropertyDefinitions'>): { vantagem: string; vantagem2: string } {
  const props = (deal.customProperties || {}) as Record<string, unknown>;
  const raw = SOLUTION_KEYS.map((k) => props[k]).find((v) => v != null && String(v).trim() !== '');
  const keys = [normalizeKey(String(raw || '').split(';')[0]), normalizeKey(dealSolutionLabel(deal, repo))].filter(Boolean);
  const hit = keys.length ? FOLLOWUP_SOLUTION_ADVANTAGES.find((a) => a.match.some((m) => keys.some((k) => k.includes(m)))) : undefined;
  return hit ? { vantagem: hit.vantagem, vantagem2: hit.vantagem2 } : { ...FOLLOWUP_DEFAULT_ADVANTAGE };
}

function buildVars(
  repo: CrmRepository,
  deal: Deal,
  contact: Contact | null,
  company: Company | null,
  enrollment?: Pick<ProposalFollowupEnrollment, 'enteredAt' | 'proposalSentAt'> | null
): FollowupTemplateVars {
  const owner = resolveDealOwner(repo, deal);
  const contato = contact ? (contact.firstName || '').trim().split(/\s+/)[0] || `${contact.lastName || ''}`.trim() || 'tudo bem' : 'tudo bem';
  const adv = solutionAdvantages(deal, repo);
  const sentIso = enrollment?.proposalSentAt || enrollment?.enteredAt;
  const entered = sentIso ? new Date(sentIso) : null;
  return {
    contato,
    empresa: company?.name || deal.title || 'sua empresa',
    negocio: deal.title || 'nossa proposta',
    link_proposta: proposalLinkForDeal(repo, deal),
    vendedor: owner?.name || deal.ownerName || 'Seta Telecom',
    solucao: dealSolutionLabel(deal, repo) || deal.title || 'nossa proposta',
    data_envio: entered && !Number.isNaN(entered.getTime())
      ? entered.toLocaleDateString('pt-BR', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric' })
      : '',
    vantagem: adv.vantagem,
    vantagem_2: adv.vantagem2,
  };
}

export function isContactEligibleForFollowup(repo: CrmRepository, contact: Contact | null): { ok: boolean; reason?: FollowupStopReason; detail?: string } {
  if (!contact || !contact.email?.trim() || isInventedContactEmail(contact.email)) {
    return { ok: false, reason: 'NO_VALID_EMAIL', detail: 'Negócio sem contato com e-mail.' };
  }
  const check = repo.canSendMarketingEmailToContact(contact.id);
  if (!check.allowed) {
    const unsub = /inscri|lgpd|supress|unsub|consent/i.test(check.reason);
    return { ok: false, reason: unsub ? 'UNSUBSCRIBED' : 'NO_VALID_EMAIL', detail: check.reason };
  }
  if (!contact.isValidEmail || contact.isDisposableEmail) {
    return { ok: false, reason: 'NO_VALID_EMAIL', detail: 'E-mail inválido ou descartável.' };
  }
  return { ok: true };
}

/**
 * Inscreve o negócio na sequência automática se ele já está numa etapa-gatilho
 * e ainda não tem inscrição ativa. Usado no envio da proposta por e-mail.
 * Não deve ser chamado na criação do deal a partir do orçamento (a proposta ainda não foi enviada).
 */
export function enrollProposalFollowupIfNeeded(
  repo: CrmRepository,
  deal: Deal,
  now = new Date()
): ProposalFollowupEnrollment | null {
  if (!isProposalFollowupEnabled()) return null;
  const onlyDeals = followupOnlyDealIds();
  if (onlyDeals && !onlyDeals.has(deal.id)) return null;
  const pipelines = repo.listPipelines?.() || [];
  if (!isFollowupTriggerStage(deal.pipelineId, deal.stageId, pipelines)) return null;
  const existing = repo.getActiveProposalFollowup?.(deal.id) || repo.getLatestProposalFollowup?.(deal.id);
  if (existing && (existing.status === 'ACTIVE' || existing.status === 'PAUSED')) return existing;

  const nowIso = now.toISOString();
  const contact = deal.contactId ? repo.getContactById(deal.contactId) || null : null;
  const eligibility = isContactEligibleForFollowup(repo, contact);
  ensureFollowupTemplates(repo, nowIso);
  const enrollment: ProposalFollowupEnrollment = {
    id: newId(),
    dealId: deal.id,
    contactId: deal.contactId,
    companyId: deal.companyId,
    pipelineId: deal.pipelineId,
    triggerStageId: deal.stageId,
    enteredAt: deal.stageEnteredAt || nowIso,
    status: eligibility.ok ? 'ACTIVE' : 'STOPPED',
    sentCount: 0,
    nextStepIndex: 0,
    nextSendAt: eligibility.ok ? scheduleFollowupStep(new Date(deal.stageEnteredAt || nowIso), 0, now).toISOString() : null,
    stopReason: eligibility.ok ? null : eligibility.reason || 'NO_VALID_EMAIL',
    stopDetail: eligibility.ok ? null : eligibility.detail || null,
    stoppedAt: eligibility.ok ? null : nowIso,
    lastError: null,
    sentSteps: [],
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  repo.saveProposalFollowupEnrollment(enrollment);
  return enrollment;
}

export function syncProposalFollowupOnDealChange(repo: CrmRepository, previous: Deal, updated: Deal, now = new Date()): void {
  const pipelines = repo.listPipelines?.() || [];
  const enteredTrigger = isFollowupTriggerStage(updated.pipelineId, updated.stageId, pipelines);
  const stillActive = isFollowupActiveStage(updated.pipelineId, updated.stageId, pipelines);
  const leftActive =
    previous.stageId !== updated.stageId &&
    isFollowupActiveStage(previous.pipelineId, previous.stageId, pipelines) &&
    !stillActive;
  const won = updated.status === 'WON' && previous.status !== 'WON';
  const lost = updated.status === 'LOST' && previous.status !== 'LOST';

  if (leftActive || won || lost) {
    const reason: FollowupStopReason = won ? 'DEAL_WON' : lost ? 'DEAL_LOST' : 'STAGE_CHANGED';
    const before = repo.getActiveProposalFollowup?.(updated.id) || repo.getLatestProposalFollowup?.(updated.id);
    const wasRunning = !!before && (before.status === 'ACTIVE' || before.status === 'PAUSED');
    const stopped = stopFollowupForDeal(repo, updated.id, reason, undefined, now);
    // Perdido com a sequência em andamento: agenda um único e-mail de feedback para o próximo dia útil.
    if (lost && wasRunning && stopped && !stopped.feedbackSentAt && isProposalFollowupEnabled()) {
      const tomorrow = zonedCivilToUtc(addDaysYmd(civilDateInTimezone(now), 1), FOLLOWUP_BUSINESS_START);
      stopped.feedbackDueAt = nextBusinessInstant(tomorrow, now).toISOString();
      stopped.updatedAt = now.toISOString();
      repo.saveProposalFollowupEnrollment(stopped);
    }
  }

  if (!enteredTrigger) return;
  if (previous.stageId === updated.stageId && previous.status === updated.status) return;
  enrollProposalFollowupIfNeeded(repo, updated, now);
}

export function stopFollowupForDeal(
  repo: CrmRepository,
  dealId: string,
  reason: FollowupStopReason,
  detail?: string,
  now = new Date()
): ProposalFollowupEnrollment | null {
  const enr = repo.getActiveProposalFollowup?.(dealId) || repo.getLatestProposalFollowup?.(dealId);
  if (!enr) return null;
  if (enr.status === 'STOPPED' || enr.status === 'COMPLETED') return enr;
  // Abertura (pixel) nunca para a sequência: quem chama com motivo inválido é ignorado.
  if ((reason as string) === 'EMAIL_OPEN') return enr;
  const nowIso = now.toISOString();
  const pauseOnly = reason === 'MANUAL_PAUSE' || reason === 'OWNER_MAILBOX_UNAVAILABLE';
  enr.status = pauseOnly ? 'PAUSED' : 'STOPPED';
  enr.stopReason = reason;
  enr.stopDetail = detail || FOLLOWUP_STOP_LABEL[reason];
  enr.stoppedAt = nowIso;
  if (!pauseOnly) enr.nextSendAt = null;
  enr.updatedAt = nowIso;
  repo.saveProposalFollowupEnrollment(enr);
  return enr;
}

export function stopFollowupForProposal(
  repo: CrmRepository,
  proposal: { dealId?: string | null; companyId?: string | null; id?: string },
  reason: 'PROPOSAL_VIEW' | 'PROPOSAL_ACCEPT',
  now = new Date()
): void {
  // Decisão de 18/12/2026: abrir o link da proposta não para a sequência; só o aceite para.
  if (reason === 'PROPOSAL_VIEW') return;
  if (proposal.dealId) {
    stopFollowupForDeal(repo, proposal.dealId, reason, undefined, now);
    return;
  }
  if (!proposal.companyId) return;
  for (const enr of repo.listProposalFollowupEnrollments?.() || []) {
    if (enr.companyId === proposal.companyId && (enr.status === 'ACTIVE' || enr.status === 'PAUSED')) {
      stopFollowupForDeal(repo, enr.dealId, reason, undefined, now);
    }
  }
}

export function pauseFollowup(repo: CrmRepository, dealId: string, now = new Date()): ProposalFollowupEnrollment | null {
  return stopFollowupForDeal(repo, dealId, 'MANUAL_PAUSE', undefined, now);
}

export function resumeFollowup(repo: CrmRepository, dealId: string, now = new Date()): ProposalFollowupEnrollment | null {
  if (!isProposalFollowupEnabled()) return repo.getLatestProposalFollowup?.(dealId) || null;
  const enr = repo.getLatestProposalFollowup?.(dealId);
  if (!enr || enr.status !== 'PAUSED') return enr || null;
  const deal = repo.getDealById(dealId);
  if (!deal || !isFollowupActiveStage(deal.pipelineId, deal.stageId, repo.listPipelines?.() || [])) return enr;
  const contact = deal.contactId ? repo.getContactById(deal.contactId) || null : null;
  const eligibility = isContactEligibleForFollowup(repo, contact);
  if (!eligibility.ok) {
    return stopFollowupForDeal(repo, dealId, eligibility.reason || 'NO_VALID_EMAIL', eligibility.detail, now) || enr;
  }
  const nowIso = now.toISOString();
  enr.status = 'ACTIVE';
  enr.stopReason = null;
  enr.stopDetail = null;
  enr.stoppedAt = null;
  if (enr.nextStepIndex >= FOLLOWUP_SCHEDULE_OFFSET_DAYS.length) {
    enr.status = 'COMPLETED';
    enr.stopReason = 'COMPLETED';
    enr.nextSendAt = null;
  } else {
    enr.nextSendAt = scheduleFollowupStep(new Date(enr.enteredAt), enr.nextStepIndex, now).toISOString();
  }
  enr.updatedAt = nowIso;
  repo.saveProposalFollowupEnrollment(enr);
  return enr;
}

export function getFollowupStatus(repo: CrmRepository, dealId: string): FollowupStatusView {
  const view = formatFollowupStatus(repo.getLatestProposalFollowup?.(dealId) || null, isProposalFollowupEnabled());
  const deal = repo.getDealById(dealId);
  return { ...view, canStart: !!deal && manualStartBlocker(repo, deal) === null };
}

/** Motivo que impede o início manual; null = pode iniciar. */
export function manualStartBlocker(repo: CrmRepository, deal: Deal): string | null {
  if (!isProposalFollowupEnabled()) return 'A sequência de follow-up está desligada.';
  const onlyDeals = followupOnlyDealIds();
  if (onlyDeals && !onlyDeals.has(deal.id)) return 'A sequência está liberada só para os negócios de teste.';
  if (deal.status !== 'OPEN') return 'O negócio não está em aberto.';
  if (!isFollowupActiveStage(deal.pipelineId, deal.stageId, repo.listPipelines?.() || [])) {
    return 'O negócio precisa estar em Proposta Enviada (ou FUP).';
  }
  const existing = repo.getActiveProposalFollowup?.(deal.id) || repo.getLatestProposalFollowup?.(deal.id);
  if (existing && (existing.status === 'ACTIVE' || existing.status === 'PAUSED')) return 'A sequência já está em andamento.';
  return null;
}

/**
 * Início manual, para proposta enviada fora do STI-hub. O 1º e-mail fica para agora (horário comercial)
 * e os demais seguem a agenda a partir de hoje; {data_envio} usa o dia informado.
 */
export function startFollowupManually(
  repo: CrmRepository,
  dealId: string,
  proposalSentYmd?: string | null,
  now = new Date()
): { enrollment: ProposalFollowupEnrollment | null; error?: string } {
  const deal = repo.getDealById(dealId);
  if (!deal) return { enrollment: null, error: 'Negócio não encontrado.' };
  const blocker = manualStartBlocker(repo, deal);
  if (blocker) return { enrollment: null, error: blocker };
  const todayYmd = civilDateInTimezone(now);
  let sentYmd = todayYmd;
  if (proposalSentYmd) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(proposalSentYmd) || Number.isNaN(Date.parse(`${proposalSentYmd}T12:00:00Z`))) {
      return { enrollment: null, error: 'Data de envio inválida (use AAAA-MM-DD).' };
    }
    if (proposalSentYmd > todayYmd) return { enrollment: null, error: 'A data de envio não pode ser no futuro.' };
    sentYmd = proposalSentYmd;
  }
  const nowIso = now.toISOString();
  const contact = deal.contactId ? repo.getContactById(deal.contactId) || null : null;
  const eligibility = isContactEligibleForFollowup(repo, contact);
  if (!eligibility.ok) return { enrollment: null, error: eligibility.detail || 'Contato sem e-mail válido.' };
  ensureFollowupTemplates(repo, nowIso);
  // Base da agenda = hoje menos o 1º intervalo, para o 1º e-mail vencer agora.
  const baseYmd = addDaysYmd(todayYmd, -FOLLOWUP_SCHEDULE_OFFSET_DAYS[0]);
  const enteredAt = zonedCivilToUtc(baseYmd, FOLLOWUP_BUSINESS_START);
  const enrollment: ProposalFollowupEnrollment = {
    id: newId(),
    dealId: deal.id,
    contactId: deal.contactId,
    companyId: deal.companyId,
    pipelineId: deal.pipelineId,
    triggerStageId: deal.stageId,
    enteredAt: enteredAt.toISOString(),
    proposalSentAt: zonedCivilToUtc(sentYmd, '12:00').toISOString(),
    startedManually: true,
    status: 'ACTIVE',
    sentCount: 0,
    nextStepIndex: 0,
    nextSendAt: scheduleFollowupStep(enteredAt, 0, now).toISOString(),
    stopReason: null,
    stopDetail: null,
    stoppedAt: null,
    lastError: null,
    sentSteps: [],
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  repo.saveProposalFollowupEnrollment(enrollment);
  return { enrollment };
}

async function detectMailboxStops(repo: CrmRepository, deps: FollowupSendDeps, enr: ProposalFollowupEnrollment, now: Date): Promise<boolean> {
  if (!deps.listDealMessages) return false;
  const msgs = await deps.listDealMessages(enr.dealId);
  const ourConversations = new Set(enr.sentSteps.map((s) => s.conversationId).filter(Boolean) as string[]);
  const ourTracking = new Set(enr.sentSteps.map((s) => s.trackingId).filter(Boolean) as string[]);
  const replied = msgs.some((m) => m.direction === 'RECEBIDO' && m.conversationId && ourConversations.has(m.conversationId));
  if (replied) {
    stopFollowupForDeal(repo, enr.dealId, 'EMAIL_REPLY', undefined, now);
    return true;
  }
  // Resposta em e-mail novo: qualquer e-mail recebido do contato (ou da empresa) depois da inscrição.
  if (deps.listRecordMessages && (enr.contactId || enr.companyId)) {
    const since = Date.parse(enr.enteredAt);
    const refs: Array<{ contactId?: string | null; companyId?: string | null }> = [];
    if (enr.contactId) refs.push({ contactId: enr.contactId });
    if (enr.companyId) refs.push({ companyId: enr.companyId });
    for (const ref of refs) {
      const inbound = (await deps.listRecordMessages(ref)).some(
        (m) => m.direction === 'RECEBIDO' && m.occurredAt && Date.parse(m.occurredAt) >= since
      );
      if (inbound) {
        stopFollowupForDeal(repo, enr.dealId, 'EMAIL_REPLY', 'O cliente escreveu depois do envio da proposta.', now);
        return true;
      }
    }
  }
  const clicked = msgs.some((m) => (m.clickCount || 0) > 0 && m.trackingId && ourTracking.has(m.trackingId));
  if (clicked) {
    stopFollowupForDeal(repo, enr.dealId, 'EMAIL_CLICK', undefined, now);
    return true;
  }
  return false;
}

export type FollowupSkipReason =
  | 'NO_OWNER_EMAIL'
  | 'MAILBOX_NOT_CONNECTED'
  | 'ALREADY_SENT'
  | 'RUN_LIMIT';

export interface FollowupRunResult {
  enabled: boolean;
  scanned: number;
  sent: number;
  skipped: number;
  skippedByReason: Partial<Record<FollowupSkipReason, number>>;
  stopped: number;
  errors: number;
}

function redactEmails(text: string): string {
  return String(text || '').replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[redacted]');
}

function logFollowup(dealId: string, reason: string, detail?: string): void {
  const clean = detail ? redactEmails(detail) : '';
  console.info(`[STI-hub follow-up] deal=${dealId} ${reason}${clean ? `: ${clean}` : ''}`);
}

function bumpSkip(out: FollowupRunResult, reason: FollowupSkipReason): void {
  out.skipped += 1;
  out.skippedByReason[reason] = (out.skippedByReason[reason] || 0) + 1;
}

export async function processDueFollowups(
  repo: CrmRepository,
  deps: FollowupSendDeps,
  now = new Date(),
  maxSends = FOLLOWUP_MAX_SENDS_PER_RUN
): Promise<FollowupRunResult> {
  const out: FollowupRunResult = { enabled: isProposalFollowupEnabled(), scanned: 0, sent: 0, skipped: 0, skippedByReason: {}, stopped: 0, errors: 0 };
  if (!out.enabled) return out;
  ensureFollowupTemplates(repo, now.toISOString());
  // Antes de decidir os envios, busca as respostas nas caixas dos donos (sem isso a parada por resposta não enxerga nada).
  if (deps.syncOwnerMailboxes) {
    const owners = new Set<string>();
    for (const e of repo.listProposalFollowupEnrollments?.() || []) {
      if (e.status !== 'ACTIVE' && !(e.feedbackDueAt && !e.feedbackSentAt)) continue;
      const d = repo.getDealById(e.dealId);
      const o = d ? resolveDealOwner(repo, d) : null;
      if (o?.email) owners.add(o.email.toLowerCase());
    }
    if (owners.size) {
      try {
        await deps.syncOwnerMailboxes([...owners]);
      } catch (err) {
        logFollowup('-', 'MAILBOX_SYNC_FAILED', err instanceof Error ? err.message : 'falha na sincronização');
      }
    }
  }
  const active = (repo.listProposalFollowupEnrollments?.() || []).filter((e) => e.status === 'ACTIVE');
  // Sinais de parada (clique/resposta) são conferidos em toda inscrição ativa, não só nas vencidas.
  for (const enr of active) {
    if (await detectMailboxStops(repo, deps, enr, now)) out.stopped += 1;
  }
  const due = (repo.listProposalFollowupEnrollments?.() || []).filter((e) => e.status === 'ACTIVE' && e.nextSendAt && Date.parse(e.nextSendAt) <= now.getTime());
  out.scanned = due.length;
  for (const enr of due) {
    if (out.sent >= maxSends) {
      bumpSkip(out, 'RUN_LIMIT');
      logFollowup(enr.dealId, 'RUN_LIMIT', 'envio adiado para a próxima execução');
      continue;
    }
    const fresh = repo.getLatestProposalFollowup?.(enr.dealId);
    if (!fresh || fresh.status !== 'ACTIVE') continue;
    if (fresh.sentSteps.some((s) => s.stepIndex === fresh.nextStepIndex)) {
      // Idempotência: esta etapa já foi enviada; avança o ponteiro se ficou inconsistente.
      fresh.nextStepIndex += 1;
      fresh.sentCount = fresh.sentSteps.length;
      if (fresh.nextStepIndex >= FOLLOWUP_SCHEDULE_OFFSET_DAYS.length) {
        fresh.status = 'COMPLETED';
        fresh.stopReason = 'COMPLETED';
        fresh.stopDetail = FOLLOWUP_STOP_LABEL.COMPLETED;
        fresh.stoppedAt = now.toISOString();
        fresh.nextSendAt = null;
      } else {
        fresh.nextSendAt = scheduleFollowupStep(new Date(fresh.enteredAt), fresh.nextStepIndex, now).toISOString();
      }
      fresh.updatedAt = now.toISOString();
      repo.saveProposalFollowupEnrollment(fresh);
      bumpSkip(out, 'ALREADY_SENT');
      logFollowup(fresh.dealId, 'ALREADY_SENT', 'etapa já enviada; ponteiro avançado');
      continue;
    }
    if (await detectMailboxStops(repo, deps, fresh, now)) {
      out.stopped += 1;
      continue;
    }
    const deal = repo.getDealById(fresh.dealId);
    if (!deal) {
      stopFollowupForDeal(repo, fresh.dealId, 'STAGE_CHANGED', 'Negócio não encontrado.', now);
      out.stopped += 1;
      continue;
    }
    if (deal.status === 'WON' || deal.status === 'LOST' || !isFollowupActiveStage(deal.pipelineId, deal.stageId, repo.listPipelines?.() || [])) {
      stopFollowupForDeal(repo, deal.id, deal.status === 'WON' ? 'DEAL_WON' : deal.status === 'LOST' ? 'DEAL_LOST' : 'STAGE_CHANGED', undefined, now);
      out.stopped += 1;
      continue;
    }
    const contact = deal.contactId ? repo.getContactById(deal.contactId) || null : null;
    const eligibility = isContactEligibleForFollowup(repo, contact);
    if (!eligibility.ok) {
      stopFollowupForDeal(repo, deal.id, eligibility.reason || 'NO_VALID_EMAIL', eligibility.detail, now);
      out.stopped += 1;
      continue;
    }
    const owner = resolveDealOwner(repo, deal);
    if (!owner?.email) {
      stopFollowupForDeal(repo, deal.id, 'OWNER_MAILBOX_UNAVAILABLE', OWNER_MAILBOX_UNAVAILABLE_DETAIL, now);
      bumpSkip(out, 'NO_OWNER_EMAIL');
      logFollowup(deal.id, 'NO_OWNER_EMAIL', OWNER_MAILBOX_UNAVAILABLE_DETAIL);
      continue;
    }
    const accounts = (await deps.listAccounts(owner.email)).filter((a) => a.status === 'ATIVADO');
    const account = accounts[0];
    if (!account) {
      stopFollowupForDeal(repo, deal.id, 'OWNER_MAILBOX_UNAVAILABLE', OWNER_MAILBOX_UNAVAILABLE_DETAIL, now);
      bumpSkip(out, 'MAILBOX_NOT_CONNECTED');
      logFollowup(deal.id, 'MAILBOX_NOT_CONNECTED', OWNER_MAILBOX_UNAVAILABLE_DETAIL);
      continue;
    }
    const company = deal.companyId ? repo.getCompanyById(deal.companyId) || null : null;
    const vars = buildVars(repo, deal, contact, company, fresh);
    const tpl = resolveTemplate(repo, fresh.nextStepIndex);
    const subject = renderFollowupTemplate(tpl.subject, vars);
    const text = renderFollowupTemplate(tpl.body, vars);
    const trackingId = newTrackingId();
    try {
      const sent = await deps.sendMail({
        ownerEmail: owner.email,
        accountId: account.id,
        to: [contact!.email],
        subject,
        html: text.replace(/\n/g, '<br/>'),
        text,
        dealId: deal.id,
        contactId: deal.contactId,
        companyId: deal.companyId,
        trackingId,
      });
      const stepIndex = fresh.nextStepIndex;
      fresh.sentSteps.push({
        stepIndex,
        offsetDays: FOLLOWUP_SCHEDULE_OFFSET_DAYS[stepIndex],
        templateId: tpl.id,
        sentAt: now.toISOString(),
        to: contact!.email,
        subject,
        mailboxId: account.id,
        trackingId: sent.trackingId || trackingId,
        conversationId: sent.conversationId || null,
        messageId: sent.id,
      });
      fresh.sentCount = fresh.sentSteps.length;
      fresh.nextStepIndex = stepIndex + 1;
      fresh.lastError = null;
      if (fresh.nextStepIndex >= FOLLOWUP_SCHEDULE_OFFSET_DAYS.length) {
        fresh.status = 'COMPLETED';
        fresh.stopReason = 'COMPLETED';
        fresh.stopDetail = FOLLOWUP_STOP_LABEL.COMPLETED;
        fresh.stoppedAt = now.toISOString();
        fresh.nextSendAt = null;
      } else {
        fresh.nextSendAt = scheduleFollowupStep(new Date(fresh.enteredAt), fresh.nextStepIndex, now).toISOString();
      }
      fresh.updatedAt = now.toISOString();
      repo.saveProposalFollowupEnrollment(fresh);
      repo.createTimelineEvent({
        type: 'EMAIL',
        title: `Follow-up da proposta enviado (${fresh.sentCount}/9)`,
        body: `Assunto: ${subject}\nPara: ${contact!.email}\nEtapa ${stepIndex + 1} da sequência automática (D${FOLLOWUP_SCHEDULE_OFFSET_DAYS[stepIndex]}).`,
        contactId: deal.contactId,
        companyId: deal.companyId,
        dealId: deal.id,
        actor: owner.name,
        metadata: { followup: true, stepIndex, templateId: tpl.id, trackingId: sent.trackingId || trackingId },
      });
      try {
        repo.incrementEmailTemplateUsage?.(tpl.id);
      } catch { /* uso do modelo é informativo */ }
      out.sent += 1;
    } catch (err) {
      const raw = err instanceof Error ? err.message : 'Falha no envio pela caixa Outlook.';
      fresh.lastError = redactEmails(raw) || 'Falha no envio pela caixa Outlook.';
      fresh.updatedAt = now.toISOString();
      repo.saveProposalFollowupEnrollment(fresh);
      out.errors += 1;
      logFollowup(deal.id, 'SEND_FAILED', fresh.lastError);
    }
  }
  await processLostFeedback(repo, deps, now, maxSends, out);
  return out;
}

/** E-mail único de feedback para negócios perdidos com a sequência em andamento. */
async function processLostFeedback(
  repo: CrmRepository,
  deps: FollowupSendDeps,
  now: Date,
  maxSends: number,
  out: FollowupRunResult
): Promise<void> {
  const due = (repo.listProposalFollowupEnrollments?.() || []).filter(
    (e) => e.stopReason === 'DEAL_LOST' && e.feedbackDueAt && !e.feedbackSentAt && Date.parse(e.feedbackDueAt) <= now.getTime()
  );
  for (const enr of due) {
    if (out.sent >= maxSends) {
      bumpSkip(out, 'RUN_LIMIT');
      continue;
    }
    const cancel = (detail: string) => {
      enr.feedbackDueAt = null;
      enr.lastError = detail;
      enr.updatedAt = now.toISOString();
      repo.saveProposalFollowupEnrollment(enr);
      logFollowup(enr.dealId, 'FEEDBACK_SKIPPED', detail);
    };
    const deal = repo.getDealById(enr.dealId);
    if (!deal || deal.status !== 'LOST') {
      cancel('Negócio não está mais perdido; feedback cancelado.');
      continue;
    }
    // Resposta do cliente depois da perda: não pede feedback por cima da conversa.
    if (deps.listRecordMessages && deal.contactId) {
      const lostAt = Date.parse(enr.stoppedAt || enr.updatedAt);
      const inbound = (await deps.listRecordMessages({ contactId: deal.contactId })).some(
        (m) => m.direction === 'RECEBIDO' && m.occurredAt && Date.parse(m.occurredAt) >= lostAt
      );
      if (inbound) {
        cancel('O cliente escreveu depois da perda; feedback não enviado.');
        continue;
      }
    }
    const contact = deal.contactId ? repo.getContactById(deal.contactId) || null : null;
    const eligibility = isContactEligibleForFollowup(repo, contact);
    if (!eligibility.ok) {
      cancel(eligibility.detail || 'Contato sem e-mail válido.');
      continue;
    }
    const owner = resolveDealOwner(repo, deal);
    const account = owner?.email ? (await deps.listAccounts(owner.email)).find((a) => a.status === 'ATIVADO') : undefined;
    if (!owner?.email || !account) {
      bumpSkip(out, owner?.email ? 'MAILBOX_NOT_CONNECTED' : 'NO_OWNER_EMAIL');
      cancel(OWNER_MAILBOX_UNAVAILABLE_DETAIL);
      continue;
    }
    const company = deal.companyId ? repo.getCompanyById(deal.companyId) || null : null;
    const vars = buildVars(repo, deal, contact, company, enr);
    const tpl = resolveTemplate(repo, 'feedback');
    const subject = renderFollowupTemplate(tpl.subject, vars);
    const text = renderFollowupTemplate(tpl.body, vars);
    const trackingId = newTrackingId();
    try {
      const sent = await deps.sendMail({
        ownerEmail: owner.email,
        accountId: account.id,
        to: [contact!.email],
        subject,
        html: text.replace(/\n/g, '<br/>'),
        text,
        dealId: deal.id,
        contactId: deal.contactId,
        companyId: deal.companyId,
        trackingId,
      });
      enr.feedbackSentAt = now.toISOString();
      enr.lastError = null;
      enr.updatedAt = now.toISOString();
      repo.saveProposalFollowupEnrollment(enr);
      repo.createTimelineEvent({
        type: 'EMAIL',
        title: 'Pedido de feedback do negócio perdido enviado',
        body: `Assunto: ${subject}\nPara: ${contact!.email}`,
        contactId: deal.contactId,
        companyId: deal.companyId,
        dealId: deal.id,
        actor: owner.name,
        metadata: { followup: true, feedback: true, templateId: tpl.id, trackingId: sent.trackingId || trackingId },
      });
      out.sent += 1;
    } catch (err) {
      const raw = err instanceof Error ? err.message : 'Falha no envio pela caixa Outlook.';
      enr.lastError = redactEmails(raw) || 'Falha no envio pela caixa Outlook.';
      enr.updatedAt = now.toISOString();
      repo.saveProposalFollowupEnrollment(enr);
      out.errors += 1;
      logFollowup(deal.id, 'FEEDBACK_SEND_FAILED', enr.lastError);
    }
  }
}

// Keep the unused import referenced for typings in some tsconfigs.
void weekdayInTimezone;

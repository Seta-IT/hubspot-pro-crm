// ============================================================================
// STI-hub — página completa do contato (estilo HubSpot): regras puras.
// Rota (?tela=CRM_CONTACT_RECORD&contato=<id>), e-mails do contato (principal +
// adicionais), linha do tempo de atividades (abas, busca, filtros, mês, "Vencido") e
// painéis de empresas/negócios associados. Usado pela página, pelo drawer de negócio,
// pela lista de contatos e pela rota GET /api/contacts/:id/record.
// ============================================================================
import { contactEmailForRead, isInventedContactEmail } from '../../modules/data-health/invented-contact-email';
import { validateEmail } from '../../modules/data-health/validators';
import { DEAL_ASSOC_KEYS, readAssocIds } from './association-panel';
import { isSameSentEmail, parseLoggedEmailEvent, type ActivityEmailInfo } from './email-activity';

// ----------------------------------------------------------------------------
// Rota
// ----------------------------------------------------------------------------
export const CONTACT_RECORD_TELA = 'CRM_CONTACT_RECORD';
export const CONTACT_RECORD_QUERY_PARAM = 'contato';
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/;

export function sanitizeContactRecordId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const t = value.trim();
  return ID_RE.test(t) ? t : null;
}

/** Link próprio da página do contato (F5, compartilhar, voltar). */
export function buildContactRecordHref(contactId: string): string {
  const id = sanitizeContactRecordId(contactId);
  if (!id) return '/?tela=CRM_CONTACTS';
  const params = new URLSearchParams();
  params.set('tela', CONTACT_RECORD_TELA);
  params.set(CONTACT_RECORD_QUERY_PARAM, id);
  return `/?${params.toString()}`;
}

/** Lê ?contato=<id> (com ou sem ?tela=CRM_CONTACT_RECORD). Id inválido => null. */
export function parseContactRecordDeepLink(search: string): string | null {
  const params = new URLSearchParams(String(search || '').replace(/^\?/, ''));
  const tela = String(params.get('tela') || '').trim().toUpperCase();
  const id = sanitizeContactRecordId(params.get(CONTACT_RECORD_QUERY_PARAM));
  if (!id) return null;
  if (tela && tela !== CONTACT_RECORD_TELA) return null;
  return id;
}

// ----------------------------------------------------------------------------
// E-mails do contato: principal (contact.email) + adicionais
// (customProperties.additionalEmails; também lê hs_additional_emails do HubSpot).
// ----------------------------------------------------------------------------
export const ADDITIONAL_EMAILS_KEY = 'additionalEmails';
export const LEGACY_EMAIL_KEYS = ['hs_additional_emails', 'additional_emails', 'emails', 'email2', 'workEmail', 'work_email'] as const;

type EmailContactLike = { email?: string | null; customProperties?: Record<string, unknown> | null };

function splitEmails(raw: unknown): string[] {
  if (raw === null || raw === undefined) return [];
  if (Array.isArray(raw)) return raw.flatMap((x) => splitEmails(x));
  return String(raw)
    .split(/[;,\s]+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

export function normalizeContactEmail(raw: string | null | undefined): string {
  return String(raw || '').trim().toLowerCase();
}

/** Formato válido e não inventado (mesma regra do servidor: validateEmail). */
export function isValidContactEmail(raw: string | null | undefined): boolean {
  const e = normalizeContactEmail(raw);
  if (!e || isInventedContactEmail(e)) return false;
  return validateEmail(e).isValid;
}

/** Todos os e-mails reais do contato, o principal primeiro, sem repetição. */
export function contactEmailList(contact: EmailContactLike | null | undefined): string[] {
  if (!contact) return [];
  const cp = contact.customProperties || {};
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string) => {
    const e = normalizeContactEmail(contactEmailForRead(raw));
    if (!e || seen.has(e) || !isValidContactEmail(e)) return;
    seen.add(e);
    out.push(e);
  };
  push(String(contact.email || ''));
  for (const e of splitEmails(cp[ADDITIONAL_EMAILS_KEY])) push(e);
  for (const k of LEGACY_EMAIL_KEYS) for (const e of splitEmails(cp[k])) push(e);
  return out;
}

export function primaryContactEmail(contact: EmailContactLike | null | undefined): string {
  return contactEmailList(contact)[0] || '';
}

export type EmailListResult = { ok: true; emails: string[] } | { ok: false; error: string; emails: string[] };

export function addContactEmail(emails: string[], raw: string): EmailListResult {
  const e = normalizeContactEmail(raw);
  if (!e) return { ok: false, error: 'Informe um e-mail.', emails };
  if (!isValidContactEmail(e)) return { ok: false, error: 'E-mail em formato inválido.', emails };
  if (emails.map(normalizeContactEmail).includes(e)) return { ok: false, error: 'Este e-mail já está cadastrado.', emails };
  return { ok: true, emails: [...emails, e] };
}

export function removeContactEmail(emails: string[], raw: string): string[] {
  const e = normalizeContactEmail(raw);
  return emails.filter((x) => normalizeContactEmail(x) !== e);
}

export function setPrimaryContactEmail(emails: string[], raw: string): string[] {
  const e = normalizeContactEmail(raw);
  if (!emails.map(normalizeContactEmail).includes(e)) return emails;
  return [e, ...emails.filter((x) => normalizeContactEmail(x) !== e)];
}

/**
 * Patch do PATCH /api/contacts/:id: principal em `email`, demais em
 * customProperties.additionalEmails (mesclado; nada é apagado de outros campos).
 */
export function buildContactEmailsPatch(
  contact: EmailContactLike,
  emails: string[]
): { email: string; customProperties: Record<string, unknown> } {
  const clean: string[] = [];
  for (const e of emails) {
    const n = normalizeContactEmail(e);
    if (n && isValidContactEmail(n) && !clean.includes(n)) clean.push(n);
  }
  return {
    email: clean[0] || '',
    customProperties: { ...(contact.customProperties || {}), [ADDITIONAL_EMAILS_KEY]: clean.slice(1) },
  };
}

// ----------------------------------------------------------------------------
// Detalhe do servidor x registro da lista (o da lista pode estar mais completo, ex.:
// journal local ainda não sincronizado numa instância fria). Nunca perde e-mail real.
// ----------------------------------------------------------------------------
export function mergeContactDetailWithListed<T extends EmailContactLike & { phone?: string | null; jobTitle?: string | null }>(
  detail: T,
  listed: (EmailContactLike & { phone?: string | null; jobTitle?: string | null }) | null | undefined
): T {
  if (!listed) return detail;
  const email = contactEmailForRead(detail.email) || contactEmailForRead(listed.email) || detail.email || '';
  return {
    ...detail,
    email,
    phone: detail.phone || listed.phone || detail.phone || null,
    jobTitle: detail.jobTitle || listed.jobTitle || detail.jobTitle || null,
    customProperties: { ...(listed.customProperties || {}), ...(detail.customProperties || {}) },
  };
}

// ----------------------------------------------------------------------------
// Linha do tempo de atividades
// ----------------------------------------------------------------------------
export type ActivityTab = 'ALL' | 'NOTE' | 'EMAIL' | 'CALL' | 'TASK' | 'MEETING';
export const ACTIVITY_TABS: Array<{ id: ActivityTab; label: string }> = [
  { id: 'ALL', label: 'Todas as atividades' },
  { id: 'NOTE', label: 'Observações' },
  { id: 'EMAIL', label: 'E-mails' },
  { id: 'CALL', label: 'Chamadas' },
  { id: 'TASK', label: 'Tarefas' },
  { id: 'MEETING', label: 'Reuniões' },
];
export type ActivityDateRange = 'ANY' | '7' | '30' | '90';

/**
 * Rótulo em português do tipo de atividade (singular), para o selo de cada item na
 * linha do tempo. Nunca mostrar o código técnico (HEALTH_ALERT, STAGE_CHANGE...) ao usuário.
 */
export const ACTIVITY_TYPE_LABEL: Record<string, string> = {
  NOTE: 'Observação',
  EMAIL: 'E-mail',
  CALL: 'Chamada',
  TASK: 'Tarefa',
  MEETING: 'Reunião',
  STAGE_CHANGE: 'Mudança de etapa',
  ENRICHMENT: 'Enriquecimento',
  HEALTH_ALERT: 'Alerta de qualidade de dados',
  WORKFLOW_ACTION: 'Automação',
  FORM_SUBMITTED: 'Formulário enviado',
  TICKET_EVENT: 'Chamado',
};

export function activityTypeLabel(type: string | null | undefined): string {
  const key = String(type || '').trim().toUpperCase();
  if (!key) return 'Atividade';
  if (ACTIVITY_TYPE_LABEL[key]) return ACTIVITY_TYPE_LABEL[key];
  // Tipo desconhecido: "ALGUM_TIPO" vira "Algum tipo" em vez do código cru.
  const words = key.replace(/[_-]+/g, ' ').toLowerCase().trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export type TimelineEventLike = {
  id: string;
  type: string;
  title: string;
  body?: string | null;
  actor?: string | null;
  createdAt: string;
  /** createTask/completeTask gravam metadata.taskId nos eventos TASK que espelham a tarefa. */
  metadata?: Record<string, unknown> | null;
};
export type TaskLike = {
  id: string;
  title: string;
  notes?: string | null;
  type?: string | null;
  status?: string | null;
  priority?: string | null;
  dueDate?: string | null;
  dueTime?: string | null;
  assignedTo?: string | null;
  completedAt?: string | null;
  createdAt: string;
};
export type EmailLike = {
  id: string;
  direction?: string | null;
  subject?: string | null;
  bodyPreview?: string | null;
  fromName?: string | null;
  fromAddress?: string | null;
  to?: string[] | null;
  occurredAt: string;
  openCount?: number | null;
  clickCount?: number | null;
  cc?: string[] | null;
  attachmentNames?: string[] | null;
};

export type ActivityItem = {
  id: string;
  kind: Exclude<ActivityTab, 'ALL'> | 'OTHER';
  sourceType: string;
  title: string;
  body: string;
  actor: string;
  at: string;
  overdue: boolean;
  meta?: string;
  /** Só em tarefas do STI-hub: id para marcar/desmarcar como concluída na linha do tempo. */
  taskId?: string;
  /** Tarefa concluída (círculo marcado). */
  done?: boolean;
  /** Só em e-mails: remetente, destinatários e status para o cartão no padrão HubSpot. */
  email?: ActivityEmailInfo;
};

export type ActivityGroup = { key: string; label: string; items: ActivityItem[] };
export type ActivityTimeline = { overdue: ActivityItem[]; groups: ActivityGroup[]; total: number };

const KIND_BY_TYPE: Record<string, ActivityItem['kind']> = {
  NOTE: 'NOTE',
  EMAIL: 'EMAIL',
  CALL: 'CALL',
  TASK: 'TASK',
  MEETING: 'MEETING',
};

function timeOf(iso: string | null | undefined): number {
  const t = new Date(String(iso || '')).getTime();
  return Number.isNaN(t) ? NaN : t;
}

/** Vencimento da tarefa (dueDate YYYY-MM-DD + dueTime HH:mm, horário local). */
export function taskDueAt(task: Pick<TaskLike, 'dueDate' | 'dueTime'>): string | null {
  const d = String(task.dueDate || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  const t = /^\d{2}:\d{2}$/.test(String(task.dueTime || '').trim()) ? String(task.dueTime).trim() : '23:59';
  const dt = new Date(`${d}T${t}:00`);
  return Number.isNaN(dt.getTime()) ? null : dt.toISOString();
}

export function isTaskOverdue(task: TaskLike, now: Date): boolean {
  if (String(task.status || '') === 'COMPLETED' || task.completedAt) return false;
  const due = taskDueAt(task);
  if (!due) return false;
  return timeOf(due) < now.getTime();
}

const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

export function monthGroupKey(iso: string): { key: string; label: string } {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return { key: '0000-00', label: 'Sem data' };
  const y = d.getFullYear();
  const m = d.getMonth();
  return { key: `${y}-${String(m + 1).padStart(2, '0')}`, label: `${MONTHS[m]} de ${y}` };
}

const TASK_PRIORITY_LABEL: Record<string, string> = { HIGH: 'Alta', MEDIUM: 'Média', LOW: 'Baixa', NONE: 'Sem prioridade' };

export type HubSpotHistoryLike = {
  id: string;
  kind: string;
  title?: string;
  body?: string;
  outcome?: string;
  status?: string;
  durationMin?: number | null;
  ownerName?: string;
  occurredAt: string;
};

export function toActivityItems(input: {
  timeline?: TimelineEventLike[] | null;
  tasks?: TaskLike[] | null;
  emails?: EmailLike[] | null;
  /** Histórico importado do HubSpot (GET /api/hubspot-history). */
  history?: HubSpotHistoryLike[] | null;
  now?: Date;
}): ActivityItem[] {
  const now = input.now || new Date();
  const items: ActivityItem[] = [];
  const emailIds = new Set<string>();
  for (const e of input.emails || []) {
    emailIds.add(e.id);
    const dir = String(e.direction || '') === 'RECEBIDO' ? 'Recebido' : 'Enviado';
    const opens = Number(e.openCount || 0);
    const clicks = Number(e.clickCount || 0);
    items.push({
      id: `email:${e.id}`,
      kind: 'EMAIL',
      sourceType: 'EMAIL',
      title: String(e.subject || '(sem assunto)'),
      body: String(e.bodyPreview || ''),
      actor: String(e.fromName || e.fromAddress || ''),
      at: e.occurredAt,
      overdue: false,
      meta: `${dir}${opens ? ` · ${opens} abertura(s)` : ''}${clicks ? ` · ${clicks} clique(s)` : ''}`,
      email: {
        messageId: String(e.id),
        direction: String(e.direction || '') === 'RECEBIDO' ? 'RECEBIDO' : 'ENVIADO',
        fromName: String(e.fromName || e.fromAddress || ''),
        fromAddress: String(e.fromAddress || ''),
        to: Array.isArray(e.to) ? e.to.map(String) : [],
        cc: Array.isArray(e.cc) ? e.cc.map(String) : [],
        opens,
        clicks,
        attachmentNames: Array.isArray(e.attachmentNames) ? e.attachmentNames.map(String) : [],
      },
    });
  }
  for (const t of input.tasks || []) {
    const due = taskDueAt(t);
    const overdue = isTaskOverdue(t, now);
    const done = String(t.status || '') === 'COMPLETED' || Boolean(t.completedAt);
    items.push({
      id: `task:${t.id}`,
      kind: 'TASK',
      sourceType: 'TASK',
      title: String(t.title || 'Tarefa'),
      body: String(t.notes || ''),
      actor: String(t.assignedTo || ''),
      at: due || t.createdAt,
      overdue,
      taskId: t.id,
      done,
      meta: `${done ? 'Concluída' : overdue ? 'Vencida' : 'Aberta'}${t.priority ? ` · Prioridade ${TASK_PRIORITY_LABEL[String(t.priority)] || t.priority}` : ''}`,
    });
  }
  for (const h of input.history || []) {
    const kind = KIND_BY_TYPE[String(h.kind || '').toUpperCase()] || 'OTHER';
    const bits = [h.outcome, h.status, h.durationMin ? `${h.durationMin} min` : '', 'Importado do HubSpot'].filter(Boolean);
    items.push({
      id: `hs:${h.id}`,
      kind,
      sourceType: String(h.kind || ''),
      title: String(h.title || ''),
      body: String(h.body || ''),
      actor: String(h.ownerName || ''),
      at: h.occurredAt,
      overdue: false,
      meta: bits.join(' · '),
      ...(kind === 'EMAIL'
        ? {
            email: {
              messageId: null,
              direction: 'ENVIADO' as const,
              fromName: String(h.ownerName || ''),
              fromAddress: '',
              to: [],
              cc: [],
              opens: 0,
              clicks: 0,
              attachmentNames: [],
            },
          }
        : {}),
    });
  }
  const taskIds = new Set((input.tasks || []).map((t) => String(t.id)));
  for (const ev of input.timeline || []) {
    const kind = KIND_BY_TYPE[String(ev.type || '').toUpperCase()] || 'OTHER';
    // "Tarefa agendada [...]" e "Tarefa concluída: ..." espelham uma tarefa que já aparece
    // como card próprio (com o círculo de concluir): não repetir na linha do tempo.
    const mirrorOf = ev.metadata && typeof ev.metadata === 'object' ? String((ev.metadata as Record<string, unknown>).taskId || '') : '';
    if (kind === 'TASK' && mirrorOf && taskIds.has(mirrorOf)) continue;
    if (kind === 'EMAIL') {
      const parsed = parseLoggedEmailEvent({ title: ev.title, body: ev.body, actor: ev.actor, metadata: ev.metadata || null });
      // O compositor grava o mesmo envio na caixa e na linha do tempo: um cartão só, com o corpo
      // mais completo (o da caixa guarda só os 500 primeiros caracteres numa linha).
      const twin = items.find(
        (x) => x.kind === 'EMAIL' && x.email?.messageId && isSameSentEmail({ subject: x.title, at: x.at }, { subject: parsed.subject, at: ev.createdAt })
      );
      if (twin) {
        if (parsed.body.length > twin.body.length) twin.body = parsed.body;
        continue;
      }
      items.push({
        id: `tl:${ev.id}`,
        kind,
        sourceType: String(ev.type || ''),
        title: parsed.subject,
        body: parsed.body,
        actor: String(ev.actor || ''),
        at: ev.createdAt,
        overdue: false,
        email: parsed.info,
      });
      continue;
    }
    items.push({
      id: `tl:${ev.id}`,
      kind,
      sourceType: String(ev.type || ''),
      title: String(ev.title || ''),
      body: String(ev.body || ''),
      actor: String(ev.actor || ''),
      at: ev.createdAt,
      overdue: false,
    });
  }
  return items;
}

/** Abas, busca, tipo e período; agrupa por mês (mais recente primeiro) e separa "Vencido". */
export function buildActivityTimeline(
  items: ActivityItem[],
  opts: { tab?: ActivityTab; type?: ActivityTab; search?: string; range?: ActivityDateRange; now?: Date } = {}
): ActivityTimeline {
  const now = opts.now || new Date();
  const tab = opts.tab || 'ALL';
  const type = opts.type || 'ALL';
  const q = String(opts.search || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
  const days = opts.range && opts.range !== 'ANY' ? Number(opts.range) : null;
  const minTime = days ? now.getTime() - days * 86_400_000 : null;
  const filtered = items.filter((it) => {
    if (tab !== 'ALL' && it.kind !== tab) return false;
    if (type !== 'ALL' && it.kind !== type) return false;
    if (minTime !== null && !it.overdue) {
      const t = timeOf(it.at);
      if (Number.isNaN(t) || t < minTime) return false;
    }
    if (q) {
      const hay = `${it.title} ${it.body} ${it.actor} ${it.meta || ''}`
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  const sorted = filtered.slice().sort((a, b) => (timeOf(b.at) || 0) - (timeOf(a.at) || 0));
  const overdue = sorted.filter((i) => i.overdue).sort((a, b) => (timeOf(a.at) || 0) - (timeOf(b.at) || 0));
  const map = new Map<string, ActivityGroup>();
  for (const it of sorted) {
    if (it.overdue) continue;
    const { key, label } = monthGroupKey(it.at);
    if (!map.has(key)) map.set(key, { key, label, items: [] });
    map.get(key)!.items.push(it);
  }
  const groups = Array.from(map.values()).sort((a, b) => (a.key < b.key ? 1 : a.key > b.key ? -1 : 0));
  return { overdue, groups, total: filtered.length };
}

// ----------------------------------------------------------------------------
// Painéis da direita
// ----------------------------------------------------------------------------
export const CONTACT_COMPANY_ASSOC_KEY = DEAL_ASSOC_KEYS.companies; // 'associatedCompanyIds'

type CompanyLike = { id: string };
type ContactAssocLike = { id: string; companyId?: string | null; customProperties?: Record<string, unknown> | null };
type DealAssocLike = { id: string; contactId?: string | null; customProperties?: Record<string, unknown> | null };

/** Empresas do contato: a principal (companyId, tag Principal) e as adicionais. */
export function contactCompanies<C extends CompanyLike>(
  contact: ContactAssocLike,
  companies: C[]
): Array<{ company: C; primary: boolean }> {
  const byId = new Map(companies.map((c) => [c.id, c]));
  const out: Array<{ company: C; primary: boolean }> = [];
  const seen = new Set<string>();
  const push = (id: string | null | undefined, primary: boolean) => {
    if (!id || seen.has(id)) return;
    const c = byId.get(id);
    if (!c) return;
    seen.add(id);
    out.push({ company: c, primary });
  };
  push(contact.companyId, true);
  for (const id of readAssocIds(contact.customProperties, 'companies')) push(id, false);
  return out;
}

/** Negócios do contato: contato principal do negócio ou associado (associatedContactIds). */
export function dealsForContact<D extends DealAssocLike>(contactId: string, deals: D[]): D[] {
  return deals.filter((d) => d.contactId === contactId || readAssocIds(d.customProperties, 'contacts').includes(contactId));
}

/**
 * Associa empresas ao contato pelo PATCH /api/contacts/:id: sem empresa principal, a
 * primeira vira companyId; as demais vão para customProperties.associatedCompanyIds.
 */
export function buildContactCompanyAssociationPatch(
  contact: ContactAssocLike,
  ids: string[]
): Record<string, unknown> {
  const cp = { ...(contact.customProperties || {}) } as Record<string, unknown>;
  const add = ids.filter(Boolean);
  const patch: Record<string, unknown> = {};
  let rest = add;
  if (!contact.companyId && add.length) {
    patch.companyId = add[0];
    rest = add.slice(1);
  }
  const primary = (patch.companyId as string | undefined) || contact.companyId || null;
  cp[CONTACT_COMPANY_ASSOC_KEY] = Array.from(new Set([...readAssocIds(cp, 'companies'), ...rest])).filter((id) => id !== primary);
  patch.customProperties = cp;
  return patch;
}

export function contactInitials(c: { firstName?: string | null; lastName?: string | null; email?: string | null }): string {
  const a = String(c.firstName || '').trim().charAt(0);
  const b = String(c.lastName || '').trim().charAt(0);
  const s = `${a}${b}`.toUpperCase();
  return s || String(contactEmailForRead(c.email) || 'C').charAt(0).toUpperCase();
}

/** Mensagem do "Enriquecer" (mesma da ficha de contato e da página completa). */
export function enrichmentFeedbackMessage(
  result: { fieldsUpdated: string[]; domain?: string | null; source?: string | null } | null | undefined
): string | null {
  if (!result) return null;
  return result.fieldsUpdated.length > 0
    ? `Enriquecimento concluído via ${result.source || 'Catálogo Corporativo'}! Campos atualizados: ${result.fieldsUpdated.join(', ')}.`
    : `Registro validado no domínio ${result.domain || 'corporativo'} (todos os campos já estavam completos).`;
}

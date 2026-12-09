/**
 * Insights Comerciais — análise PURA das propostas do ERP dos últimos 6 meses.
 *
 * Não é um dashboard: o objetivo é mostrar o que está PARADO e precisa ser movimentado.
 * Serviço sem I/O (recebe propostas + eventos de timeline + data de referência), somente leitura:
 * nunca altera proposta, nunca cria Deal, nunca envia nada ao cliente. As ações sugeridas são
 * apenas texto/recomendação e dependem de aprovação do Marcéllo (`requiresApproval: true`).
 *
 * Regras (documentadas também em tests/commercial-insights.test.ts):
 *  - Janela: data da proposta (proposalDate > createdAt) nos últimos 6 meses.
 *  - GANHA: APROVADA, CONVERTIDA_CONTRATO, FATURAMENTO, CONCRETIZADA (ou convertida em contrato/fatura).
 *  - PERDIDA: RECUSADA (informativa, sem ação).
 *  - NAO_ENVIADA: RASCUNHO.
 *  - VENCIDA_SEM_RETORNO: sem resposta e (a) validade confiável expirada, ou (b) sem movimento há mais de 45 dias
 *    (EM_NEGOCIACAO: 90) — sem visualização recente do cliente.
 *  - PARADA: ENVIADA sem resposta há mais de 7 dias e até 45 dias (dias desde o último registro de contato/envio).
 *  - EM_NEGOCIACAO: status EM_NEGOCIACAO, ou ENVIADA há 7 dias ou menos, ou ENVIADA com o link
 *    aberto pelo cliente nos últimos 7 dias.
 *  - DUPLICADA: mesma proposta cadastrada mais de uma vez (mesma empresa + valor + itens, ou mesmo cliente + valor,
 *    em até 10 dias; ou mesmo cliente + mesmo número de código). A "principal" é a de status mais avançado
 *    (depois registro de envio, cadastro/CNPJ melhor, mais antiga).
 */
import { toLocalYmd, todayInSaoPaulo } from '../erp/dashboard-metrics';
import { addCalendarDays, calendarDaysBetween } from '../../app/lib/br-date';
import { effectiveProposalValidUntil, DEFAULT_PROPOSAL_VALIDITY_DAYS } from '../../app/lib/proposal-validity';
import { validateCnpj, validateCpf } from '../data-health/validators';

export type InsightClass =
  | 'GANHA'
  | 'PARADA'
  | 'EM_NEGOCIACAO'
  | 'NAO_ENVIADA'
  | 'VENCIDA_SEM_RETORNO'
  | 'DUPLICADA'
  | 'PERDIDA';

export type SuggestedAction =
  | 'FOLLOW_UP'
  | 'REVALIDAR'
  | 'REUNIAO'
  | 'ENCERRAR_PERDIDA'
  | 'CORRIGIR_CADASTRO'
  | 'REVISAR_ENVIO'
  | 'NENHUMA';

export type InsightPriority = 'ALTA' | 'MEDIA' | 'BAIXA' | 'NENHUMA';

export type DataIssueCode = 'CNPJ_INVALIDO' | 'DUPLICADA' | 'ENVIADA_SEM_REGISTRO_ENVIO';

export const STALLED_AFTER_DAYS = 7;
export const WINDOW_MONTHS = 6;
export const DUPLICATE_MAX_GAP_DAYS = 10;
/** ENVIADA sem movimento há mais de 45 dias (EM_NEGOCIACAO: 90) sem resposta => vencida/expirada sem retorno. */
export const EXPIRED_AFTER_DAYS = 45;
export const EXPIRED_NEGOTIATION_AFTER_DAYS = 90;
export const MEETING_VALUE_THRESHOLD = 100_000;
export const WEEKLY_ACTIONS_LIMIT = 10;

export const CLASS_LABELS: Record<InsightClass, string> = {
  GANHA: 'Ganha / convertida',
  PARADA: 'Parada',
  EM_NEGOCIACAO: 'Em negociação',
  NAO_ENVIADA: 'Não enviada',
  VENCIDA_SEM_RETORNO: 'Vencida sem retorno',
  DUPLICADA: 'Duplicada',
  PERDIDA: 'Perdida',
};

export const ACTION_LABELS: Record<SuggestedAction, string> = {
  FOLLOW_UP: 'Fazer follow-up',
  REVALIDAR: 'Revalidar proposta',
  REUNIAO: 'Marcar reunião',
  ENCERRAR_PERDIDA: 'Encerrar como perdida',
  CORRIGIR_CADASTRO: 'Corrigir o cadastro',
  REVISAR_ENVIO: 'Revisar e decidir o envio',
  NENHUMA: 'Nenhuma ação',
};

/** Entrada mínima (compatível com ErpCommercialProposal, sem exigir todos os campos). */
export interface InsightProposalInput {
  id: string;
  code?: string;
  title?: string;
  status?: string;
  companyId?: string | null;
  companyName?: string;
  companyCnpj?: string;
  contactName?: string;
  dealId?: string | null;
  sellerName?: string;
  proposalDate?: string;
  createdAt?: string;
  updatedAt?: string;
  validUntil?: string;
  monthlyRecurringTotal?: number;
  oneTimeSetupTotal?: number;
  shippingCost?: number;
  totalContractValue?: number;
  contractMonths?: number;
  items?: Array<{ sku?: string; description?: string }>;
  statusHistory?: Array<{ date?: string; status?: string }>;
  emailHistory?: Array<{ sentAt?: string }>;
  lastEmailSentAt?: string | null;
  firstViewedAt?: string | null;
  lastViewedAt?: string | null;
  viewCount?: number;
  convertedContractId?: string | null;
  convertedInvoiceId?: string | null;
}

/** Evento de timeline do CRM (somente leitura) usado para achar registro de envio. */
export interface InsightTimelineEvent {
  type?: string;
  createdAt?: string;
  dealId?: string | null;
  companyId?: string | null;
  metadata?: Record<string, unknown> | null;
}

export interface InsightRow {
  id: string;
  code: string;
  title: string;
  companyName: string;
  companyCnpj: string;
  contactName: string;
  sellerName: string;
  status: string;
  classification: InsightClass;
  classificationLabel: string;
  value: number;
  monthlyRecurring: number;
  proposalDate: string | null;
  sentAt: string | null;
  lastTouchAt: string | null;
  daysStalled: number | null;
  validUntil: string | null;
  /** false quando a validade é igual/anterior à data da proposta (import GestãoClick): não define vencimento. */
  validityReliable: boolean;
  daysSinceExpiry: number | null;
  viewCount: number;
  lastViewedAt: string | null;
  hasSendRecord: boolean;
  fromGestaoClick: boolean;
  priority: InsightPriority;
  priorityScore: number;
  suggestedAction: SuggestedAction;
  suggestedActionLabel: string;
  suggestedActionText: string;
  secondaryActions: SuggestedAction[];
  dataIssues: DataIssueCode[];
  duplicateOf: string | null;
}

export interface WeeklyAction {
  rank: number;
  proposalId: string;
  code: string;
  companyName: string;
  value: number;
  classification: InsightClass;
  daysStalled: number | null;
  priority: InsightPriority;
  priorityScore: number;
  action: SuggestedAction;
  actionLabel: string;
  text: string;
  /** Sempre true: nada sai ao cliente sem aprovação do Marcéllo. */
  requiresApproval: true;
}

export interface CommercialInsights {
  generatedAt: string;
  referenceDate: string;
  windowStart: string;
  windowMonths: number;
  totals: { inDatabase: number; inWindow: number; outOfWindow: number };
  kpis: {
    /** ENVIADA sem resposta há mais de 7 dias (e até 45 dias sem movimento). */
    valorParado: number;
    valorVencidoSemRetorno: number;
    valorEmRisco: number;
    valorEmNegociacao: number;
    valorGanho: number;
    valorNaoEnviado: number;
    countParado: number;
    countVencidoSemRetorno: number;
    countEmNegociacao: number;
    countGanho: number;
    /** Ganhas / propostas enviadas (exclui rascunhos e duplicadas). 0..1 */
    taxaConversaoQtd: number;
    /** Valor ganho / valor das propostas enviadas. 0..1 */
    taxaConversaoValor: number;
    propostasEnviadas: number;
  };
  byClass: Record<InsightClass, { count: number; value: number }>;
  rows: InsightRow[];
  weeklyActions: WeeklyAction[];
  dataQuality: {
    duplicates: Array<{
      key: string;
      companyName: string;
      value: number;
      principalId: string;
      duplicateIds: string[];
      proposalIds: string[];
    }>;
    invalidCnpj: Array<{ proposalId: string; code: string; companyName: string; cnpj: string; reason: string }>;
    sentWithoutSendRecord: Array<{ proposalId: string; code: string; companyName: string; value: number; sentAt: string | null; fromGestaoClick: boolean }>;
    counts: { duplicates: number; invalidCnpj: number; sentWithoutSendRecord: number };
  };
  rules: string[];
  readOnly: true;
  noAutoSend: true;
}

const WON_STATUSES = new Set(['APROVADA', 'CONVERTIDA_CONTRATO', 'FATURAMENTO', 'CONCRETIZADA']);
const STATUS_RANK: Record<string, number> = {
  CONCRETIZADA: 6,
  FATURAMENTO: 6,
  CONVERTIDA_CONTRATO: 6,
  APROVADA: 5,
  EM_NEGOCIACAO: 4,
  ENVIADA: 3,
  RASCUNHO: 2,
  RECUSADA: 1,
};

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const round2 = (v: number): number => Math.round(v * 100) / 100;

/** Valor da proposta na listagem do ERP: recorrente mensal + implantação + frete. */
export function insightProposalValue(p: InsightProposalInput): number {
  return round2(num(p.monthlyRecurringTotal) + num(p.oneTimeSetupTotal) + num(p.shippingCost));
}

function norm(v: unknown): string {
  return String(v || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function ymd(v: unknown): string | null {
  return toLocalYmd(v);
}

function maxYmd(list: Array<string | null | undefined>): string | null {
  let best: string | null = null;
  for (const x of list) if (x && (!best || x > best)) best = x;
  return best;
}

function daysBetween(from: string | null, to: string): number | null {
  if (!from) return null;
  return calendarDaysBetween(from, to);
}

function isGc(p: InsightProposalInput): boolean {
  return /^prop-gc-/i.test(String(p.id || ''));
}

function proposalRefDate(p: InsightProposalInput): string | null {
  return ymd(p.proposalDate) || ymd(p.createdAt) || null;
}

/** Validade efetiva (YYYY-MM-DD): aceita ISO, DD/MM/AAAA e "N dias" (contado a partir da data da proposta). */
export function resolveValidUntil(p: InsightProposalInput): string | null {
  const raw = String(p.validUntil || '').trim();
  const base = proposalRefDate(p);
  const rel = /^(\d{1,3})\s*dias?$/i.exec(raw);
  if (rel) return base ? addCalendarDays(base, Number(rel[1])) : null;
  const iso = ymd(raw);
  if (!iso && !raw) return base ? addCalendarDays(base, DEFAULT_PROPOSAL_VALIDITY_DAYS) : null;
  if (!iso) return null;
  // Janela invertida/zerada (comum no import do GestãoClick: validade == data) => data + 15 dias.
  return effectiveProposalValidUntil({ proposalDate: base, validUntil: iso }) || iso;
}

/**
 * A validade só é confiável quando existe e é posterior à data da proposta (ou é relativa, "N dias").
 * Propostas importadas do GestãoClick trazem validade == data de criação: nesse caso não vale como vencimento.
 */
export function isValidityReliable(p: InsightProposalInput): boolean {
  const raw = String(p.validUntil || '').trim();
  if (/^\d{1,3}\s*dias?$/i.test(raw)) return true;
  const until = ymd(raw);
  const base = proposalRefDate(p);
  if (!until) return false;
  if (!base) return true;
  return until > base;
}

function sendEvidence(
  p: InsightProposalInput,
  timeline: InsightTimelineEvent[]
): { hasRecord: boolean; lastSend: string | null } {
  const dates: Array<string | null> = [];
  let has = false;
  for (const h of p.emailHistory || []) {
    has = true;
    dates.push(ymd(h?.sentAt));
  }
  if (p.lastEmailSentAt) {
    has = true;
    dates.push(ymd(p.lastEmailSentAt));
  }
  const codes = [norm(p.code), norm(p.id)].filter(Boolean);
  for (const ev of timeline) {
    if (String(ev?.type || '') !== 'EMAIL') continue;
    const md = (ev.metadata || {}) as Record<string, unknown>;
    if (String(md.docType || '').toUpperCase() !== 'PROPOSAL') continue;
    const docCode = norm(md.documentCode);
    const byCode = !!docCode && codes.includes(docCode);
    const byDeal = !!p.dealId && ev.dealId === p.dealId;
    if (byCode || byDeal) {
      has = true;
      dates.push(ymd(ev.createdAt));
    }
  }
  return { hasRecord: has, lastSend: maxYmd(dates) };
}

function sentDateFromHistory(p: InsightProposalInput): string | null {
  const hist = (p.statusHistory || []).filter((h) => h && h.status === 'ENVIADA');
  return maxYmd(hist.map((h) => ymd(h.date)));
}

function lastStatusChange(p: InsightProposalInput): string | null {
  return maxYmd((p.statusHistory || []).map((h) => ymd(h?.date)));
}

function itemsSignature(p: InsightProposalInput): string {
  const items = (p.items || []).map((i) => norm(i.sku) || norm(i.description)).filter(Boolean).sort();
  return items.length ? items.join('|') : norm(p.title).replace(/orcamento \d+\s*/g, '');
}

function companyKey(p: InsightProposalInput): string | null {
  const c = validateCnpj(p.companyCnpj);
  if (c.isValid && c.digits) return `cnpj:${c.digits}`;
  if (p.companyId) return `id:${p.companyId}`;
  const n = norm(p.companyName);
  return n ? `nome:${n}` : null;
}

function cnpjReasonLabel(reason: string | undefined, digits: string | null): string {
  if (/^0{8}/.test(digits || '')) return 'CNPJ zerado (placeholder da importação)';
  switch (reason) {
    case 'EMPTY_CNPJ':
      return 'CNPJ não informado';
    case 'REPEATED_DIGITS':
      return /^0+$/.test(digits || '') ? 'CNPJ zerado (placeholder da importação)' : 'CNPJ com dígitos repetidos';
    case 'INVALID_LENGTH':
      return 'CNPJ com tamanho inválido';
    default:
      return 'CNPJ com dígitos verificadores inválidos';
  }
}

/** CNPJ é considerado ok se for CNPJ válido ou um CPF válido (cliente pessoa física). */
function documentIssue(p: InsightProposalInput): { ok: boolean; reason: string } {
  const c = validateCnpj(p.companyCnpj);
  if (c.isValid) return { ok: true, reason: '' };
  const digits = String(p.companyCnpj || '').replace(/\D/g, '');
  if (digits.length === 11 && validateCpf(p.companyCnpj).isValid) return { ok: true, reason: '' };
  return { ok: false, reason: cnpjReasonLabel(c.reason, c.digits) };
}

interface Work {
  p: InsightProposalInput;
  value: number;
  refDate: string | null;
  evidence: { hasRecord: boolean; lastSend: string | null };
  sentAt: string | null;
  lastTouch: string | null;
  validUntil: string | null;
}

function codeDigits(p: InsightProposalInput): string {
  const m = /(\d{3,})/.exec(String(p.code || ''));
  return m ? String(Number(m[1])) : '';
}

/** Qualidade do cadastro usada como desempate ao escolher a proposta principal de um grupo duplicado. */
function cadastroScore(p: InsightProposalInput): number {
  const digits = String(p.companyCnpj || '').replace(/\D/g, '');
  if (!digits || /^0{8}/.test(digits)) return 0;
  return validateCnpj(p.companyCnpj).isValid ? 2 : 1;
}

/**
 * Duplicadas = mesma proposta cadastrada mais de uma vez. Regras (união dos grupos):
 *  R1: mesma empresa (CNPJ válido, companyId ou nome) + mesmo valor + mesmos itens;
 *  R2: mesmo nome de cliente normalizado + mesmo valor, com até 45 dias entre as datas (encadeado);
 *  R3: mesmo nome de cliente normalizado + mesmo número de código (ex.: import do GestãoClick repetido).
 */
function detectDuplicates(works: Work[]): Map<string, { principal: string; key: string }> {
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(x, r);
    return r;
  };
  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  const byId = new Map<string, Work>();
  const eligible = works.filter((w) => w.value > 0);
  for (const w of eligible) {
    parent.set(w.p.id, w.p.id);
    byId.set(w.p.id, w);
  }
  const bucket = (keyOf: (w: Work) => string | null): Map<string, Work[]> => {
    const m = new Map<string, Work[]>();
    for (const w of eligible) {
      const k = keyOf(w);
      if (!k) continue;
      const arr = m.get(k) || [];
      arr.push(w);
      m.set(k, arr);
    }
    return m;
  };
  const chain = (m: Map<string, Work[]>, maxGap: number | null) => {
    for (const arr of m.values()) {
      if (arr.length < 2) continue;
      const sorted = [...arr].sort((a, b) => String(a.refDate || '').localeCompare(String(b.refDate || '')) || a.p.id.localeCompare(b.p.id));
      for (let i = 1; i < sorted.length; i++) {
        const prev = sorted[i - 1];
        const cur = sorted[i];
        const gap = prev.refDate && cur.refDate ? calendarDaysBetween(prev.refDate, cur.refDate) : 0;
        if (maxGap === null || gap === null || gap <= maxGap) union(prev.p.id, cur.p.id);
      }
    }
  };
  chain(bucket((w) => { const ck = companyKey(w.p); return ck ? `${ck}#${Math.round(w.value)}#${itemsSignature(w.p)}` : null; }), DUPLICATE_MAX_GAP_DAYS);
  chain(bucket((w) => { const n = norm(w.p.companyName); return n ? `${n}#${Math.round(w.value)}` : null; }), DUPLICATE_MAX_GAP_DAYS);
  chain(bucket((w) => { const n = norm(w.p.companyName); const c = codeDigits(w.p); return n && c ? `${n}#code${c}` : null; }), null);

  const clusters = new Map<string, Work[]>();
  for (const w of eligible) {
    const r = find(w.p.id);
    const arr = clusters.get(r) || [];
    arr.push(w);
    clusters.set(r, arr);
  }
  const dup = new Map<string, { principal: string; key: string }>();
  for (const [root, cl] of clusters) {
    if (cl.length < 2) continue;
    const principal = [...cl].sort(
      (a, b) =>
        (STATUS_RANK[b.p.status || ''] || 0) - (STATUS_RANK[a.p.status || ''] || 0) ||
        Number(b.evidence.hasRecord) - Number(a.evidence.hasRecord) ||
        cadastroScore(b.p) - cadastroScore(a.p) ||
        String(a.refDate || '').localeCompare(String(b.refDate || '')) ||
        a.p.id.localeCompare(b.p.id)
    )[0];
    for (const w of cl) if (w !== principal) dup.set(w.p.id, { principal: principal.p.id, key: root });
  }
  return dup;
}

function priorityFrom(cls: InsightClass, value: number, days: number | null): { priority: InsightPriority; score: number } {
  if (cls === 'GANHA' || cls === 'PERDIDA') return { priority: 'NENHUMA', score: 0 };
  const d = Math.min(Math.max(days ?? 0, 0), 90);
  // valor × (dias parados em "meses"), com piso para propostas recém-paradas.
  const factor = cls === 'EM_NEGOCIACAO' ? Math.max(d, 1) / 60 : Math.max(d, 7) / 30;
  const score = round2(value * factor);
  const priority: InsightPriority = score >= 50_000 ? 'ALTA' : score >= 10_000 ? 'MEDIA' : 'BAIXA';
  return { priority, score };
}

function decideAction(
  cls: InsightClass,
  value: number,
  days: number | null,
  daysSinceExpiry: number | null,
  _viewedRecently: boolean
): SuggestedAction {
  const d = days ?? 0;
  switch (cls) {
    case 'GANHA':
    case 'PERDIDA':
      return 'NENHUMA';
    case 'DUPLICADA':
      return 'CORRIGIR_CADASTRO';
    case 'NAO_ENVIADA':
      return d > 45 ? 'ENCERRAR_PERDIDA' : 'REVISAR_ENVIO';
    case 'VENCIDA_SEM_RETORNO':
      return d > 90 || ((daysSinceExpiry ?? 0) > 30 && d > 60) ? 'ENCERRAR_PERDIDA' : 'REVALIDAR';
    case 'PARADA':
      if (d > 14 && value >= MEETING_VALUE_THRESHOLD) return 'REUNIAO';
      return 'FOLLOW_UP';
    case 'EM_NEGOCIACAO':
      if (d > 14) return 'REUNIAO';
      return d >= 4 ? 'FOLLOW_UP' : 'NENHUMA';
  }
}

const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

function actionText(r: Pick<InsightRow, 'code' | 'companyName' | 'value' | 'daysStalled' | 'contactName' | 'validUntil' | 'duplicateOf'>, a: SuggestedAction): string {
  const who = r.contactName ? `${r.contactName} (${r.companyName})` : r.companyName;
  const base = `Proposta #${r.code} · ${brl(r.value)}`;
  const dias = r.daysStalled != null ? `parada há ${r.daysStalled} dia(s)` : 'sem data de envio';
  switch (a) {
    case 'FOLLOW_UP':
      return `Follow-up com ${who}: ${base}, ${dias}. Sugestão de texto para aprovação — nada é enviado automaticamente.`;
    case 'REUNIAO':
      return `Propor reunião com ${who} para destravar ${base} (${dias}).`;
    case 'REVALIDAR':
      return `Revalidar ${base} com ${who}: validade expirada${r.validUntil ? ` em ${r.validUntil}` : ''}; confirmar preços/prazos antes de reenviar.`;
    case 'ENCERRAR_PERDIDA':
      return `Encerrar ${base} (${r.companyName}) como perdida: ${dias}, sem retorno do cliente. Requer ok do Marcéllo.`;
    case 'CORRIGIR_CADASTRO':
      return r.duplicateOf
        ? `Proposta #${r.code} duplica a #${r.duplicateOf}: manter só uma (${r.companyName}, ${brl(r.value)}).`
        : `Corrigir o cadastro da proposta #${r.code} (${r.companyName}).`;
    case 'REVISAR_ENVIO':
      return `Revisar a proposta #${r.code} (${r.companyName}, ${brl(r.value)}) e decidir se será enviada — ainda é rascunho.`;
    default:
      return 'Sem ação necessária.';
  }
}

export interface ComputeInsightsInput {
  proposals: InsightProposalInput[];
  timeline?: InsightTimelineEvent[];
  /** Data/hora de referência (padrão: agora). */
  now?: Date;
  windowMonths?: number;
}

export function computeCommercialInsights(input: ComputeInsightsInput): CommercialInsights {
  const now = input.now || new Date();
  const today = todayInSaoPaulo(now);
  const windowMonths = input.windowMonths || WINDOW_MONTHS;
  const windowStart = shiftMonths(today, -windowMonths);
  const timeline = input.timeline || [];
  const all = Array.isArray(input.proposals) ? input.proposals : [];

  const inWindow: Work[] = [];
  for (const p of all) {
    if (!p || !p.id) continue;
    const refDate = proposalRefDate(p);
    // Sem data conhecida: mantém na análise (melhor aparecer do que sumir).
    if (refDate && refDate < windowStart) continue;
    const evidence = sendEvidence(p, timeline);
    const histSent = sentDateFromHistory(p);
    const sentAt = maxYmd([evidence.lastSend, histSent]) || (p.status === 'ENVIADA' || p.status === 'EM_NEGOCIACAO' ? refDate : null);
    const lastTouch = maxYmd([evidence.lastSend, histSent, lastStatusChange(p)]) || refDate;
    inWindow.push({ p, value: insightProposalValue(p), refDate, evidence, sentAt, lastTouch, validUntil: resolveValidUntil(p) });
  }

  const dups = detectDuplicates(inWindow);
  const rows: InsightRow[] = [];

  for (const w of inWindow) {
    const { p } = w;
    const status = String(p.status || '');
    const converted = !!(p.convertedContractId || p.convertedInvoiceId);
    const dupInfo = dups.get(p.id);
    const lastView = ymd(p.lastViewedAt);
    const daysSinceView = daysBetween(lastView, today);
    const viewedRecently = daysSinceView !== null && daysSinceView <= STALLED_AFTER_DAYS;
    const daysStalled = daysBetween(w.lastTouch, today);
    const validityReliable = isValidityReliable(p);
    const expired = validityReliable && !!w.validUntil && w.validUntil < today;
    const daysSinceExpiry = expired ? daysBetween(w.validUntil, today) : null;

    let cls: InsightClass;
    if (dupInfo) cls = 'DUPLICADA';
    else if (WON_STATUSES.has(status) || converted) cls = 'GANHA';
    else if (status === 'RECUSADA') cls = 'PERDIDA';
    else if (status === 'RASCUNHO') cls = 'NAO_ENVIADA';
    else if (status === 'EM_NEGOCIACAO') cls = (daysStalled ?? 0) > EXPIRED_NEGOTIATION_AFTER_DAYS && !viewedRecently ? 'VENCIDA_SEM_RETORNO' : 'EM_NEGOCIACAO';
    else if (expired && !viewedRecently) cls = 'VENCIDA_SEM_RETORNO';
    else if ((daysStalled ?? 0) > EXPIRED_AFTER_DAYS && !viewedRecently) cls = 'VENCIDA_SEM_RETORNO';
    else if ((daysStalled ?? 0) > STALLED_AFTER_DAYS && !viewedRecently) cls = 'PARADA';
    else cls = 'EM_NEGOCIACAO';

    const stalled = cls === 'NAO_ENVIADA' ? daysBetween(w.refDate, today) : daysStalled;
    const { priority, score } = priorityFrom(cls, w.value, stalled);
    const action = decideAction(cls, w.value, stalled, daysSinceExpiry, viewedRecently);

    const issues: DataIssueCode[] = [];
    const doc = documentIssue(p);
    if (!doc.ok) issues.push('CNPJ_INVALIDO');
    if (dupInfo) issues.push('DUPLICADA');
    if (status === 'ENVIADA' && !w.evidence.hasRecord) issues.push('ENVIADA_SEM_REGISTRO_ENVIO');

    const secondary: SuggestedAction[] = [];
    if (issues.includes('CNPJ_INVALIDO') && cls !== 'GANHA' && cls !== 'PERDIDA' && action !== 'CORRIGIR_CADASTRO') secondary.push('CORRIGIR_CADASTRO');

    const base = {
      code: String(p.code || p.id),
      companyName: String(p.companyName || '—'),
      value: w.value,
      daysStalled: stalled,
      contactName: String(p.contactName || ''),
      validUntil: w.validUntil,
      duplicateOf: dupInfo ? dupInfo.principal : null,
    };
    if (dupInfo) {
      const principal = inWindow.find((x) => x.p.id === dupInfo.principal);
      base.duplicateOf = principal ? String(principal.p.code || principal.p.id) : dupInfo.principal;
    }

    rows.push({
      id: p.id,
      code: base.code,
      title: String(p.title || ''),
      companyName: base.companyName,
      companyCnpj: String(p.companyCnpj || ''),
      contactName: base.contactName,
      sellerName: String(p.sellerName || ''),
      status,
      classification: cls,
      classificationLabel: CLASS_LABELS[cls],
      value: w.value,
      monthlyRecurring: round2(num(p.monthlyRecurringTotal)),
      proposalDate: w.refDate,
      sentAt: w.sentAt,
      lastTouchAt: w.lastTouch,
      daysStalled: stalled,
      validUntil: w.validUntil,
      validityReliable,
      daysSinceExpiry,
      viewCount: num(p.viewCount),
      lastViewedAt: lastView,
      hasSendRecord: w.evidence.hasRecord,
      fromGestaoClick: isGc(p),
      priority,
      priorityScore: score,
      suggestedAction: action,
      suggestedActionLabel: ACTION_LABELS[action],
      suggestedActionText: actionText(base, action),
      secondaryActions: secondary,
      dataIssues: issues,
      duplicateOf: dupInfo ? dupInfo.principal : null,
    });
  }

  rows.sort((a, b) => b.priorityScore - a.priorityScore || b.value - a.value || a.id.localeCompare(b.id));

  const byClass = {} as CommercialInsights['byClass'];
  (Object.keys(CLASS_LABELS) as InsightClass[]).forEach((k) => (byClass[k] = { count: 0, value: 0 }));
  for (const r of rows) {
    byClass[r.classification].count += 1;
    byClass[r.classification].value = round2(byClass[r.classification].value + r.value);
  }

  const sentUniverse = rows.filter((r) => ['GANHA', 'PARADA', 'EM_NEGOCIACAO', 'VENCIDA_SEM_RETORNO', 'PERDIDA'].includes(r.classification));
  const sentValue = round2(sentUniverse.reduce((s, r) => s + r.value, 0));
  const valorParadoNaValidade = byClass.PARADA.value;
  const valorVencido = byClass.VENCIDA_SEM_RETORNO.value;
  // "Parado" = ENVIADA sem resposta há mais de 7 dias e até 45 dias; acima disso (ou validade vencida) é "vencida sem retorno".
  const valorParado = valorParadoNaValidade;

  const weeklyActions: WeeklyAction[] = rows
    .filter((r) => r.suggestedAction !== 'NENHUMA')
    .slice(0, WEEKLY_ACTIONS_LIMIT)
    .map((r, i) => ({
      rank: i + 1,
      proposalId: r.id,
      code: r.code,
      companyName: r.companyName,
      value: r.value,
      classification: r.classification,
      daysStalled: r.daysStalled,
      priority: r.priority,
      priorityScore: r.priorityScore,
      action: r.suggestedAction,
      actionLabel: r.suggestedActionLabel,
      text: r.suggestedActionText,
      requiresApproval: true as const,
    }));

  // Qualidade de dados
  const dupGroups = new Map<string, { principalId: string; ids: string[]; row: InsightRow }>();
  for (const r of rows) {
    if (r.classification !== 'DUPLICADA' || !r.duplicateOf) continue;
    const g = dupGroups.get(r.duplicateOf) || { principalId: r.duplicateOf, ids: [], row: r };
    g.ids.push(r.id);
    dupGroups.set(r.duplicateOf, g);
  }
  const duplicates = [...dupGroups.values()].map((g) => ({
    key: g.principalId,
    companyName: g.row.companyName,
    value: g.row.value,
    principalId: g.principalId,
    duplicateIds: g.ids,
    proposalIds: [g.principalId, ...g.ids],
  }));
  const invalidCnpj = rows
    .filter((r) => r.dataIssues.includes('CNPJ_INVALIDO'))
    .map((r) => {
      const c = validateCnpj(r.companyCnpj);
      return { proposalId: r.id, code: r.code, companyName: r.companyName, cnpj: r.companyCnpj, reason: cnpjReasonLabel(c.reason, c.digits) };
    });
  const sentWithoutSendRecord = rows
    .filter((r) => r.dataIssues.includes('ENVIADA_SEM_REGISTRO_ENVIO'))
    .map((r) => ({ proposalId: r.id, code: r.code, companyName: r.companyName, value: r.value, sentAt: r.sentAt, fromGestaoClick: r.fromGestaoClick }));

  return {
    generatedAt: now.toISOString(),
    referenceDate: today,
    windowStart,
    windowMonths,
    totals: { inDatabase: all.length, inWindow: rows.length, outOfWindow: all.length - rows.length },
    kpis: {
      valorParado,
      valorVencidoSemRetorno: valorVencido,
      valorEmRisco: round2(valorParado + valorVencido),
      valorEmNegociacao: byClass.EM_NEGOCIACAO.value,
      valorGanho: byClass.GANHA.value,
      valorNaoEnviado: byClass.NAO_ENVIADA.value,
      countParado: byClass.PARADA.count,
      countVencidoSemRetorno: byClass.VENCIDA_SEM_RETORNO.count,
      countEmNegociacao: byClass.EM_NEGOCIACAO.count,
      countGanho: byClass.GANHA.count,
      taxaConversaoQtd: sentUniverse.length ? round4(byClass.GANHA.count / sentUniverse.length) : 0,
      taxaConversaoValor: sentValue > 0 ? round4(byClass.GANHA.value / sentValue) : 0,
      propostasEnviadas: sentUniverse.length,
    },
    byClass,
    rows,
    weeklyActions,
    dataQuality: {
      duplicates,
      invalidCnpj,
      sentWithoutSendRecord,
      counts: { duplicates: rows.filter((r) => r.classification === 'DUPLICADA').length, invalidCnpj: invalidCnpj.length, sentWithoutSendRecord: sentWithoutSendRecord.length },
    },
    rules: [
      `Janela: propostas dos últimos ${windowMonths} meses (data da proposta, senão criação).`,
      `Parada: ENVIADA sem resposta há mais de ${STALLED_AFTER_DAYS} dias e até ${EXPIRED_AFTER_DAYS} dias (contados do último registro de envio/status).`,
      'Em negociação: status EM_NEGOCIACAO, ou ENVIADA há até 7 dias, ou link aberto pelo cliente nos últimos 7 dias.',
      `Vencida sem retorno: validade confiável expirada, ou sem movimento há mais de ${EXPIRED_AFTER_DAYS} dias (em negociação: ${EXPIRED_NEGOTIATION_AFTER_DAYS}), sem visualização recente. Validade igual à data da proposta (import GestãoClick) não conta como vencimento.`,
      `Duplicada: mesma proposta cadastrada 2x (mesmo cliente + valor + itens, ou mesmo cliente + valor em até ${DUPLICATE_MAX_GAP_DAYS} dias, ou mesmo cliente + mesmo número); fica a de status mais avançado.`,
      'Prioridade = valor × dias parados (ALTA ≥ R$ 50 mil, MÉDIA ≥ R$ 10 mil de score).',
      'Somente leitura: nenhuma ação é executada nem enviada ao cliente sem aprovação do Marcéllo.',
    ],
    readOnly: true,
    noAutoSend: true,
  };
}

function round4(v: number): number {
  return Math.round(v * 10000) / 10000;
}

/** Soma `months` a uma data YYYY-MM-DD (limita ao último dia do mês destino). */
export function shiftMonths(isoYmd: string, months: number): string {
  const [y, m, d] = isoYmd.split('-').map(Number);
  const idx = y * 12 + (m - 1) + months;
  const ny = Math.floor(idx / 12);
  const nm = (idx % 12) + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  const nd = Math.min(d, last);
  return `${ny}-${String(nm).padStart(2, '0')}-${String(nd).padStart(2, '0')}`;
}

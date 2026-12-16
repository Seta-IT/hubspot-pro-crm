// ============================================================================
// STI-hub — histórico de alterações (auditoria) em linguagem amigável.
// Mapeamento ÚNICO e reutilizável (CRM e ERP): converte as alterações cruas
// (campo/antes/depois) da auditoria de registros em linhas legíveis:
//   - rótulos em português, valores traduzidos (Sim/Não, enums com os rótulos da UI);
//   - objetos (customProperties, nextBestAction) expandidos só nos subcampos que mudaram;
//   - campos internos/derivados ocultos (prefixo "_", normalizedPhone, flags redundantes);
//   - entrada sem nenhuma linha visível some do histórico;
//   - data amigável (Hoje/Ontem + hora, sem segundos).
// Puro (sem React, sem rede): usado por CrmRecordAuditHistory e testado em tests/audit-display.test.ts.
// ============================================================================
import type { CrmRecordAuditAction, CrmRecordAuditEntry, CrmRecordAuditFieldChange } from '../../db/types';
import { getBuyingRoleLabel, getLeadStatusLabel, getLifecycleStageLabel, ICP_TIER_OPTIONS } from '../../app/components/ui-helpers';
import { DEFAULT_PHONE_COUNTRY, parseStoredPhone } from '../../app/lib/phone-format';
import { parsePhoneNumberFromString } from 'libphonenumber-js/min';
import { maskCnpjForAudit } from './audit-redact';

export type AuditEntityType = 'CONTACT' | 'COMPANY' | 'DEAL';

export interface AuditDisplayLine {
  /** Chave estável (campo ou campo.subcampo). */
  key: string;
  label: string;
  before: string;
  after: string;
}

export interface AuditDisplayOptions {
  /** Fuso para datas (padrão: o do navegador/servidor). */
  timeZone?: string;
  /** "Agora" injetável (testes). */
  now?: Date;
  /** Opcional: nome da empresa por id (sem isso, mostra "Vinculada"). */
  resolveCompanyName?: (id: string) => string | null | undefined;
  /** Opcional: nome da etapa/funil por id (sem isso, o campo some). */
  resolveStageName?: (id: string) => string | null | undefined;
  resolvePipelineName?: (id: string) => string | null | undefined;
}

export const AUDIT_EMPTY = '—';
const MAX_VALUE_CHARS = 120;
export const AUDIT_MAX_LINES = 12;

export const AUDIT_ACTION_LABEL: Record<CrmRecordAuditAction | string, string> = {
  CREATE: 'Criou',
  UPDATE: 'Editou',
  DELETE: 'Excluiu',
  MERGE: 'Mesclou',
  MERGED_INTO: 'Mesclado em outro registro',
  REASSIGN_OWNER: 'Reatribuiu o dono',
  CLEANUP: 'Higienizou',
  UNMERGE: 'Desfez a mescla',
};

export function auditActionLabel(action: string): string {
  return AUDIT_ACTION_LABEL[action] || action;
}

export function auditSourceLabel(source: string | null | undefined): string {
  if (!source || source === 'API') return '';
  if (source === 'JOURNAL') return 'journal do navegador';
  return source === 'AUTO_CLEAN' ? 'Auto-Clean' : 'script';
}

// ----------------------------------------------------------------------------
// Rótulos de campos (contato, empresa, negócio) e de subcampos de customProperties
// ----------------------------------------------------------------------------
const COMMON_LABELS: Record<string, string> = {
  ownerName: 'Responsável',
  ownerId: 'Responsável',
  customProperties: 'Campos personalizados',
  nextBestAction: 'Próxima melhor ação',
};

const CONTACT_LABELS: Record<string, string> = {
  email: 'E-mail',
  firstName: 'Nome',
  lastName: 'Sobrenome',
  phone: 'Telefone',
  jobTitle: 'Cargo',
  seniority: 'Senioridade',
  department: 'Área',
  lifecycleStage: 'Estágio do ciclo de vida',
  leadStatus: 'Status do lead',
  leadScore: 'Lead Score',
  buyingRole: 'Papel ABM',
  companyId: 'Empresa',
  isValidEmail: 'E-mail válido',
  isValidPhone: 'Telefone válido',
  isCorporateEmail: 'E-mail corporativo',
  isDisposableEmail: 'E-mail descartável',
  lgpdConsent: 'Consentimento LGPD',
  lgpdConsentAt: 'Data do consentimento LGPD',
  lgpdLegalBasis: 'Base legal LGPD',
  subscriptionStatus: 'Assinatura de e-mails',
  unsubscribedAt: 'Data do cancelamento da assinatura',
  unsubscribeReason: 'Motivo do cancelamento da assinatura',
  communicationCategories: 'Categorias de comunicação',
  utmSource: 'UTM Source',
  utmMedium: 'UTM Medium',
  utmCampaign: 'UTM Campaign',
  utmTerm: 'UTM Term',
  utmContent: 'UTM Content',
};

const COMPANY_LABELS: Record<string, string> = {
  name: 'Nome',
  domain: 'Domínio',
  cnpj: 'CNPJ',
  industry: 'Setor',
  size: 'Porte',
  annualRevenue: 'Receita anual',
  city: 'Cidade',
  state: 'Estado',
  country: 'País',
  isTargetAccount: 'Conta-alvo (ABM)',
  icpTier: 'Perfil ICP',
};

const DEAL_LABELS: Record<string, string> = {
  title: 'Título',
  value: 'Valor',
  mrr: 'Recorrência mensal (MRR)',
  contractMonths: 'Prazo do contrato (meses)',
  tcv: 'Valor total do contrato (TCV)',
  priority: 'Prioridade',
  dealType: 'Tipo de negócio',
  probability: 'Probabilidade',
  expectedCloseDate: 'Previsão de fechamento',
  status: 'Situação',
  lostReason: 'Motivo da perda',
  wonReason: 'Motivo do ganho',
  stageId: 'Etapa',
  pipelineId: 'Funil',
  contactId: 'Contato',
  companyId: 'Empresa',
  currency: 'Moeda',
};

const ENTITY_LABELS: Record<AuditEntityType, Record<string, string>> = {
  CONTACT: CONTACT_LABELS,
  COMPANY: COMPANY_LABELS,
  DEAL: DEAL_LABELS,
};

/** Subcampos conhecidos de customProperties (chave -> rótulo). */
const CUSTOM_LABELS: Record<string, string> = {
  city: 'Cidade',
  state: 'Estado',
  country: 'País',
  ownerName: 'Responsável',
  accountExecutive: 'Executivo de conta',
  mobile: 'Celular',
  phone: 'Telefone',
  workPhone: 'Telefone comercial',
  whatsapp: 'WhatsApp',
  additionalEmails: 'E-mails adicionais',
  associatedCompanyIds: 'Empresas associadas',
  associatedContactIds: 'Contatos associados',
  linkedin: 'LinkedIn',
  website: 'Site',
  address: 'Endereço',
  zipCode: 'CEP',
  cep: 'CEP',
  cnpj: 'CNPJ',
  cpf: 'CPF',
  notes: 'Observações',
  source: 'Origem',
  leadSource: 'Origem do lead',
  department: 'Área',
  jobTitle: 'Cargo',
};

/** Campos internos/derivados: nunca aparecem no histórico. */
const HIDDEN_FIELDS = new Set([
  'normalizedPhone',
  'hubspotOwnerId',
  'isUnworked',
  'enrichedAt',
  'enrichmentSource',
  'completenessScore',
  'lastActivityAt',
  'updatedAt',
  'createdAt',
  'id',
]);

/** Flags derivadas de outro campo: só aparecem quando o campo de origem não mudou junto. */
const REDUNDANT_WITH: Record<string, string[]> = {
  isValidEmail: ['email'],
  isCorporateEmail: ['email'],
  isDisposableEmail: ['email'],
  isValidPhone: ['phone', 'normalizedPhone'],
  ownerId: ['ownerName'],
};

const PHONE_KEYS = new Set(['phone', 'mobile', 'workPhone', 'whatsapp']);
const MONEY_KEYS = new Set(['annualRevenue', 'value', 'mrr', 'tcv']);
const CUSTOM_HIDDEN_PREFIXES = ['_', 'hs_'];

const ENUM_LABELS: Record<string, Record<string, string>> = {
  subscriptionStatus: {
    SUBSCRIBED: 'Inscrito',
    UNSUBSCRIBED_MARKETING: 'Cancelou marketing',
    SUPPRESSED_BOUNCE: 'Suprimido (e-mail inválido)',
    SUPPRESSED_SPAM: 'Suprimido (spam)',
  },
  lgpdLegalBasis: {
    CONSENTIMENTO_OPT_IN: 'Consentimento (opt-in)',
    LEGITIMO_INTERESSE_B2B: 'Legítimo interesse B2B',
    EXECUCAO_CONTRATO: 'Execução de contrato',
    OBRIGACAO_LEGAL: 'Obrigação legal',
  },
  status: { OPEN: 'Aberto', WON: 'Ganho', LOST: 'Perdido' },
  priority: { ALTA: 'Alta', MEDIA: 'Média', BAIXA: 'Baixa' },
  dealType: {
    NEW_BUSINESS: 'Novo negócio',
    LOCACAO_RECORRENTE: 'Locação recorrente',
    UPSELL_RENOVACAO: 'Upsell / renovação',
  },
};

// ----------------------------------------------------------------------------
// Formatação de valores
// ----------------------------------------------------------------------------
export function humanizeKey(key: string): string {
  const spaced = String(key || '')
    .replace(/^_+/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_\-.]+/g, ' ')
    .trim();
  if (!spaced) return String(key || '');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function clip(s: string): string {
  return s.length > MAX_VALUE_CHARS ? `${s.slice(0, MAX_VALUE_CHARS - 1)}…` : s;
}

const isEmpty = (v: unknown): boolean =>
  v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Telefone para o histórico: internacional (+55 11 97709-2262); sem interpretar, mantém o texto. */
export function formatAuditPhone(raw: unknown): string {
  const original = String(raw ?? '').trim();
  if (!original) return AUDIT_EMPTY;
  const parsed = parseStoredPhone(original, DEFAULT_PHONE_COUNTRY);
  if (!parsed.ok || !parsed.e164) return clip(original);
  const p = parsePhoneNumberFromString(parsed.e164);
  if (!p) return clip(original);
  // BR: "+55 11 97709-2262" (hífen no número, como o brasileiro lê); exterior: padrão internacional.
  const base =
    parsed.country === DEFAULT_PHONE_COUNTRY
      ? `+${p.countryCallingCode} ${p.formatNational().replace(/[()]/g, '').replace(/^0/, '').replace(/\s+/g, ' ').trim()}`
      : p.formatInternational();
  return parsed.ext ? `${base} ramal ${parsed.ext}` : base;
}

const BRL = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

function formatIsoDate(raw: string, timeZone?: string): string | null {
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (dateOnly) return `${dateOnly[3]}/${dateOnly[2]}/${dateOnly[1]}`;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(raw)) return null;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    ...(timeZone ? { timeZone } : {}),
  })
    .format(d)
    .replace(',', '');
}

interface FormatCtx {
  entityType: AuditEntityType;
  opts: AuditDisplayOptions;
}

/** Valor escalar/lista amigável. `field` é a chave do campo (topo ou subcampo). */
export function formatAuditValue(field: string, value: unknown, ctx: FormatCtx): string {
  if (isEmpty(value)) return AUDIT_EMPTY;
  if (typeof value === 'boolean') return value ? 'Sim' : 'Não';
  if (PHONE_KEYS.has(field)) return formatAuditPhone(value);
  if (field === 'lifecycleStage') return getLifecycleStageLabel(String(value));
  if (field === 'leadStatus') return getLeadStatusLabel(String(value));
  if (field === 'buyingRole') return getBuyingRoleLabel(String(value));
  if (field === 'icpTier') {
    const o = ICP_TIER_OPTIONS.find((x) => x.value === value);
    return o ? o.label : String(value);
  }
  const enumMap = ENUM_LABELS[field];
  if (enumMap && typeof value === 'string') return enumMap[value] || String(value);
  if (field === 'companyId') {
    const name = ctx.opts.resolveCompanyName?.(String(value));
    return name ? clip(name) : 'Vinculada';
  }
  if (field === 'stageId') return clip(ctx.opts.resolveStageName?.(String(value)) || AUDIT_EMPTY);
  if (field === 'pipelineId') return clip(ctx.opts.resolvePipelineName?.(String(value)) || AUDIT_EMPTY);
  if (typeof value === 'number') {
    if (MONEY_KEYS.has(field)) return BRL.format(value);
    return String(value);
  }
  if (Array.isArray(value)) {
    if (/Ids$/.test(field)) return `${value.length} ${value.length === 1 ? 'registro' : 'registros'}`;
    const parts = value
      .map((x) => (isPlainObject(x) ? '' : String(x ?? '').trim()))
      .filter(Boolean);
    return parts.length ? clip(parts.join(', ')) : `${value.length} ${value.length === 1 ? 'item' : 'itens'}`;
  }
  if (typeof value === 'string') {
    const dt = formatIsoDate(value, ctx.opts.timeZone);
    if (dt) return dt;
    return clip(value.trim());
  }
  return clip(String(value));
}

function nextBestActionTitle(v: unknown): string {
  if (isEmpty(v)) return AUDIT_EMPTY;
  if (isPlainObject(v)) {
    const t = typeof v.title === 'string' ? v.title.trim() : '';
    return t ? clip(t) : AUDIT_EMPTY;
  }
  if (typeof v === 'string') {
    try {
      const parsed = JSON.parse(v);
      if (isPlainObject(parsed)) return nextBestActionTitle(parsed);
    } catch {
      /* texto simples */
    }
    return clip(v);
  }
  return AUDIT_EMPTY;
}

// ----------------------------------------------------------------------------
// Objetos: só os subcampos que mudaram
// ----------------------------------------------------------------------------
function sameValue(a: unknown, b: unknown): boolean {
  if (isEmpty(a) && isEmpty(b)) return true;
  return JSON.stringify(a) === JSON.stringify(b);
}

function isHiddenCustomKey(key: string): boolean {
  return CUSTOM_HIDDEN_PREFIXES.some((p) => key.startsWith(p)) || HIDDEN_FIELDS.has(key);
}

function expandObject(
  parentKey: string,
  parentLabel: string | null,
  before: unknown,
  after: unknown,
  ctx: FormatCtx,
  depth: number
): AuditDisplayLine[] {
  const b = isPlainObject(before) ? before : {};
  const a = isPlainObject(after) ? after : {};
  const lines: AuditDisplayLine[] = [];
  const keys = Array.from(new Set([...Object.keys(b), ...Object.keys(a)]));
  for (const k of keys) {
    if (isHiddenCustomKey(k)) continue;
    const vb = b[k];
    const va = a[k];
    if (sameValue(vb, va)) continue;
    const label = CUSTOM_LABELS[k] || humanizeKey(k);
    const fullLabel = parentLabel ? `${parentLabel} › ${label}` : label;
    const key = `${parentKey}.${k}`;
    if ((isPlainObject(vb) || isPlainObject(va)) && depth < 2) {
      lines.push(...expandObject(key, fullLabel, vb, va, ctx, depth + 1));
      continue;
    }
    if (isPlainObject(vb) || isPlainObject(va)) {
      lines.push({ key, label: fullLabel, before: isEmpty(vb) ? AUDIT_EMPTY : 'Preenchido', after: isEmpty(va) ? AUDIT_EMPTY : 'Atualizado' });
      continue;
    }
    const fb = formatAuditValue(k, vb, ctx);
    const fa = formatAuditValue(k, va, ctx);
    if (fb === fa) continue;
    lines.push({ key, label: fullLabel, before: fb, after: fa });
  }
  return lines;
}

// ----------------------------------------------------------------------------
// Alterações de uma entrada -> linhas amigáveis
// ----------------------------------------------------------------------------
export function presentAuditChanges(
  entityType: AuditEntityType,
  changes: CrmRecordAuditFieldChange[] | undefined | null,
  opts: AuditDisplayOptions = {}
): AuditDisplayLine[] {
  const list = Array.isArray(changes) ? changes : [];
  const ctx: FormatCtx = { entityType, opts };
  const changed = new Set(list.map((c) => c.field));
  const labels = ENTITY_LABELS[entityType] || {};
  const out: AuditDisplayLine[] = [];
  const seenKeys = new Set<string>();
  for (const c of list) {
    const field = String(c.field || '');
    if (!field || field.startsWith('_') || HIDDEN_FIELDS.has(field)) continue;
    const redundantWith = REDUNDANT_WITH[field];
    if (redundantWith && redundantWith.some((src) => changed.has(src))) continue;

    if (field === 'customProperties') {
      for (const l of expandObject('customProperties', null, c.before, c.after, ctx, 0)) {
        if (!seenKeys.has(l.key)) {
          seenKeys.add(l.key);
          out.push(l);
        }
      }
      continue;
    }

    if (field === 'nextBestAction') {
      const fb = nextBestActionTitle(c.before);
      const fa = nextBestActionTitle(c.after);
      if (fb === fa) continue;
      out.push({ key: field, label: COMMON_LABELS.nextBestAction, before: fb, after: fa });
      continue;
    }

    if ((field === 'stageId' && !opts.resolveStageName) || (field === 'pipelineId' && !opts.resolvePipelineName)) continue;

    const label = labels[field] || COMMON_LABELS[field] || humanizeKey(field);
    if (isPlainObject(c.before) || isPlainObject(c.after)) {
      out.push(...expandObject(field, label, c.before, c.after, ctx, 1));
      continue;
    }
    const fb = formatAuditValue(field, c.before, ctx);
    const fa = formatAuditValue(field, c.after, ctx);
    if (fb === fa) continue;
    out.push({ key: field, label, before: fb, after: fa });
  }
  // O mesmo dado costuma estar no campo e em customProperties (ex.: Responsável): mostra uma vez.
  const seen = new Set<string>();
  return out.filter((l) => {
    const k = `${l.label}\u0000${l.before}\u0000${l.after}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// ----------------------------------------------------------------------------
// Data amigável
// ----------------------------------------------------------------------------
function dayKey(d: Date, timeZone?: string): string {
  return new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', ...(timeZone ? { timeZone } : {}) }).format(d);
}

/** "Hoje, 19:37" · "Ontem, 19:37" · "28/11/2026, 19:37" (sem segundos). */
export function formatAuditWhen(iso: string, opts: AuditDisplayOptions = {}): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return AUDIT_EMPTY;
  const now = opts.now || new Date();
  const tz = opts.timeZone;
  const time = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit', ...(tz ? { timeZone: tz } : {}) }).format(d);
  const today = dayKey(now, tz);
  const yesterday = dayKey(new Date(now.getTime() - 86_400_000), tz);
  const day = dayKey(d, tz);
  if (day === today) return `Hoje, ${time}`;
  if (day === yesterday) return `Ontem, ${time}`;
  const date = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', ...(tz ? { timeZone: tz } : {}) }).format(d);
  return `${date}, ${time}`;
}

/** Data completa (tooltip): "01/12/2026 19:37:49". */
export function formatAuditWhenFull(iso: string, opts: AuditDisplayOptions = {}): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    ...(opts.timeZone ? { timeZone: opts.timeZone } : {}),
  })
    .format(d)
    .replace(',', '');
}

// ----------------------------------------------------------------------------
// Entrada completa
// ----------------------------------------------------------------------------
export interface AuditDisplayEntry {
  id: string;
  authorName: string;
  authorEmail: string;
  actionLabel: string;
  sourceLabel: string;
  when: string;
  whenFull: string;
  details: string;
  /** Mesclagem: "id (CNPJ x) → id (CNPJ y)". */
  mergeText: string;
  lines: AuditDisplayLine[];
  hiddenLineCount: number;
}

function mergeSummary(m: Record<string, unknown>): string {
  // CNPJ sempre mascarado (o registro unificado pode ser de outra carteira); já-mascarado passa igual.
  const cnpj = (v: unknown) => (isEmpty(v) ? AUDIT_EMPTY : /\*/.test(String(v)) ? String(v) : String(maskCnpjForAudit(v)));
  const text = `${String(m.duplicateId ?? '')} (CNPJ ${cnpj(m.duplicateCnpj)}) → ${String(m.primaryId ?? '')} (CNPJ ${cnpj(m.primaryCnpj)})`;
  return m.confirmMissingCnpj ? `${text} · confirmado sem CNPJ` : text;
}

const CHANGE_ACTIONS = new Set(['UPDATE', 'CLEANUP', 'REASSIGN_OWNER']);

/** null = entrada sem nada visível (some do histórico). */
export function presentAuditEntry(entry: CrmRecordAuditEntry, opts: AuditDisplayOptions = {}): AuditDisplayEntry | null {
  const isChange = CHANGE_ACTIONS.has(entry.action);
  const all = isChange ? presentAuditChanges(entry.entityType, entry.changes, opts) : [];
  if (isChange && all.length === 0) return null;
  return {
    id: entry.id,
    authorName: String(entry.actorName || 'Sistema'),
    authorEmail: String(entry.actorEmail || ''),
    actionLabel: auditActionLabel(entry.action),
    sourceLabel: auditSourceLabel(entry.source),
    when: formatAuditWhen(entry.timestamp, opts),
    whenFull: formatAuditWhenFull(entry.timestamp, opts),
    details: isChange ? '' : String(entry.details || ''),
    mergeText: (entry.action === 'MERGE' || entry.action === 'MERGED_INTO') && entry.metadata ? mergeSummary(entry.metadata) : '',
    lines: all.slice(0, AUDIT_MAX_LINES),
    hiddenLineCount: Math.max(0, all.length - AUDIT_MAX_LINES),
  };
}

export function presentAuditHistory(entries: CrmRecordAuditEntry[], opts: AuditDisplayOptions = {}): AuditDisplayEntry[] {
  return (entries || []).map((e) => presentAuditEntry(e, opts)).filter((e): e is AuditDisplayEntry => e !== null);
}

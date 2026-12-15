// ============================================================================
// Mescla de contatos sem perder e-mail nem telefone (Marcéllo, 15/12/2026 12:08–12:10 ET)
// - E-mails diferentes: o principal continua em "email"; o do duplicado vai para
//   customProperties.email2 (E-mail 2) e, se o email2 já estiver ocupado, para
//   customProperties.additionalEmails. Nenhum e-mail é descartado nem repetido.
// - Caixa genérica (comercial@, contato@, vendas@...) nunca vira o principal se houver
//   um e-mail pessoal: fica como secundária.
// - Telefones diferentes: vão para customProperties.phone2 (Telefone 2), depois para
//   customProperties.mobile (Celular) e depois para customProperties.additionalPhones.
// - Domínios corporativos diferentes: aviso "E-mails de empresas diferentes"; o companyId
//   do principal só é mantido se já existia (não herda o do duplicado).
// Também usado pela busca de contatos e pelo deduplicador (todos os e-mails/telefones).
// ============================================================================

import { validateEmail, normalizeAndValidatePhone } from './validators';
import { contactEmailForRead } from './invented-contact-email';

export type ContactLike = {
  email?: string | null;
  phone?: string | null;
  normalizedPhone?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  companyId?: string | null;
  customProperties?: Record<string, unknown> | null;
};

export const EMAIL2_KEY = 'email2';
export const ADDITIONAL_EMAILS_KEY = 'additionalEmails';
/** Chaves antigas/legadas que também guardam e-mails (mesma lista da página do contato). */
export const LEGACY_EMAIL_KEYS = ['hs_additional_emails', 'additional_emails', 'emails', 'workEmail', 'work_email'] as const;

export const PHONE2_KEY = 'phone2';
export const MOBILE_KEY = 'mobile';
export const ADDITIONAL_PHONES_KEY = 'additionalPhones';
/** Outras chaves de telefone já usadas no sistema (lidas, nunca apagadas). */
export const OTHER_PHONE_KEYS = ['mobilePhone', 'mobilephone', 'hs_mobile_phone', 'whatsapp', 'whatsappPhone', 'workPhone'] as const;

export const DIFFERENT_COMPANY_EMAILS_WARNING = 'E-mails de empresas diferentes';
export const DIFFERENT_SURNAME_WARNING = 'Sobrenome diferente — podem ser pessoas diferentes';

function splitValues(raw: unknown): string[] {
  if (raw === null || raw === undefined) return [];
  if (Array.isArray(raw)) return raw.flatMap((x) => splitValues(x));
  return String(raw)
    .split(/[;,\n]+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

export function normalizeEmailKey(raw: unknown): string {
  return String(raw || '').trim().toLowerCase();
}

/** Todos os e-mails do contato (principal primeiro), sem repetição. Não filtra inválidos: nada se perde. */
export function allContactEmails(c: ContactLike | null | undefined): string[] {
  if (!c) return [];
  const cp = c.customProperties || {};
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string) => {
    const e = contactEmailForRead(raw).trim();
    const k = normalizeEmailKey(e);
    if (!k || seen.has(k)) return;
    seen.add(k);
    out.push(e);
  };
  push(String(c.email || ''));
  for (const e of splitValues(cp[EMAIL2_KEY])) push(e);
  for (const e of splitValues(cp[ADDITIONAL_EMAILS_KEY])) push(e);
  for (const key of LEGACY_EMAIL_KEYS) for (const e of splitValues(cp[key])) push(e);
  return out;
}

/** Chave de comparação de telefone: E.164 quando válido, senão só dígitos (sem zeros à esquerda). */
export function phoneKey(raw: unknown): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  const v = normalizeAndValidatePhone(s);
  if (v.isValid && v.e164) return v.e164 + (v.extension ? 'x' + v.extension : '');
  const d = s.replace(/\D+/g, '').replace(/^0+/, '');
  return d.length >= 8 ? d : '';
}

/** Todos os telefones do contato (principal primeiro), sem repetição pelo número normalizado. */
export function allContactPhones(c: ContactLike | null | undefined): string[] {
  if (!c) return [];
  const cp = c.customProperties || {};
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (raw: unknown) => {
    for (const v of splitValues(raw)) {
      const k = phoneKey(v);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      out.push(v);
    }
  };
  push(c.phone || '');
  push(cp[PHONE2_KEY]);
  push(cp[MOBILE_KEY]);
  push(cp[ADDITIONAL_PHONES_KEY]);
  for (const key of OTHER_PHONE_KEYS) push(cp[key]);
  return out;
}

const GENERIC_LOCAL_PARTS = new Set([
  'comercial', 'commercial', 'contato', 'contact', 'contactus', 'vendas', 'sales', 'financeiro', 'finance',
  'financial', 'suporte', 'support', 'atendimento', 'adm', 'administrativo', 'administracao', 'administration',
  'admin', 'info', 'informacao', 'informacoes', 'nfe', 'nf', 'nfs', 'nfeletronica', 'notafiscal', 'fiscal',
  'sac', 'faleconosco', 'compras', 'cobranca', 'rh', 'marketing', 'diretoria', 'recepcao', 'secretaria',
  'ti', 'helpdesk', 'help', 'orcamento', 'orcamentos', 'cotacao', 'cotacoes', 'licitacao', 'licitacoes',
  'cadastro', 'geral', 'escritorio', 'office', 'noreply', 'naoresponda', 'contabilidade', 'juridico',
  'logistica', 'expedicao', 'faturamento', 'boletos', 'pagamentos', 'tesouraria', 'compras1',
]);

/** Caixa genérica/departamental: comercial@, contato@, vendas@, financeiro@, suporte@, atendimento@, adm@, info@, nfe@ e parecidas. */
export function isGenericContactEmail(raw: unknown): boolean {
  const e = normalizeEmailKey(raw);
  const at = e.indexOf('@');
  if (at <= 0) return false;
  const local = e
    .slice(0, at)
    .split('+')[0]
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '');
  if (!local) return false;
  if (GENERIC_LOCAL_PARTS.has(local)) return true;
  // "comercial1", "vendas.sp", "financeiro2": prefixo genérico seguido só de dígitos
  const m = local.match(/^([a-z]+)\d+$/);
  return Boolean(m && GENERIC_LOCAL_PARTS.has(m[1]));
}

function emailDomain(raw: unknown): string {
  const e = normalizeEmailKey(raw);
  const at = e.lastIndexOf('@');
  return at >= 0 ? e.slice(at + 1) : '';
}

/** Domínios corporativos (não gratuitos) distintos entre os e-mails dos dois contatos. */
export function differentCorporateEmailDomains(a: ContactLike, b: ContactLike): string[] {
  const doms = new Set<string>();
  for (const e of [...allContactEmails(a), ...allContactEmails(b)]) {
    const v = validateEmail(e);
    if (v.isValid && v.isCorporate && v.domain) doms.add(v.domain);
  }
  return [...doms].sort();
}

export interface ChannelPlacement {
  value: string;
  from: 'PRIMARY' | 'DUPLICATE';
  /** Onde ficou no resultado: email, email2, additionalEmails, phone, phone2, mobile, additionalPhones. */
  to: string;
}

export interface ContactChannelsMerge {
  email: string;
  phone: string | null;
  customProperties: Record<string, unknown>;
  emailPlacements: ChannelPlacement[];
  phonePlacements: ChannelPlacement[];
  warnings: string[];
  differentCompanyEmailDomains: string[];
  /** companyId final quando os domínios são de empresas diferentes (só o do principal, se já existia). */
  keepPrimaryCompanyOnly: boolean;
}

/**
 * Junta e-mails e telefones dos dois contatos. baseCustom = customProperties já combinadas pelo plano.
 */
export function mergeContactChannels(
  primary: ContactLike,
  duplicate: ContactLike,
  baseCustom: Record<string, unknown>,
  chosenPhone: string | null | undefined
): ContactChannelsMerge {
  const cp: Record<string, unknown> = { ...baseCustom };
  const warnings: string[] = [];

  // ---------------- E-mails ----------------
  const pEmails = allContactEmails(primary);
  const dEmails = allContactEmails(duplicate);
  const origin = new Map<string, 'PRIMARY' | 'DUPLICATE'>();
  for (const e of pEmails) origin.set(normalizeEmailKey(e), 'PRIMARY');
  for (const e of dEmails) if (!origin.has(normalizeEmailKey(e))) origin.set(normalizeEmailKey(e), 'DUPLICATE');

  // E-mail principal do resultado: segue a regra atual (principal se tiver; senão o do duplicado).
  let main = pEmails[0] || dEmails[0] || String(primary.email || '');
  // Caixa genérica nunca é o principal se houver um e-mail pessoal.
  const ordered = [...pEmails, ...dEmails.filter((e) => !pEmails.some((p) => normalizeEmailKey(p) === normalizeEmailKey(e)))];
  if (main && isGenericContactEmail(main)) {
    const personal = ordered.find((e) => !isGenericContactEmail(e));
    if (personal) main = personal;
  }
  const mainKey = normalizeEmailKey(main);
  const extras = ordered.filter((e) => normalizeEmailKey(e) !== mainKey);

  const emailPlacements: ChannelPlacement[] = [];
  if (main) emailPlacements.push({ value: main, from: origin.get(mainKey) || 'PRIMARY', to: 'email' });

  // email2 guarda o primeiro secundário; o resto vai para additionalEmails (sem repetir).
  const existingEmail2 = splitValues(cp[EMAIL2_KEY]).filter((e) => contactEmailForRead(e));
  let email2Value: string | null = null;
  const additional: string[] = [];
  const placed = new Set<string>(mainKey ? [mainKey] : []);
  // Mantém um email2 já existente do principal se ele continuar sendo secundário.
  const keptEmail2 = existingEmail2.find((e) => normalizeEmailKey(e) !== mainKey);
  if (keptEmail2 && extras.some((e) => normalizeEmailKey(e) === normalizeEmailKey(keptEmail2))) {
    email2Value = keptEmail2;
  } else if (extras.length > 0) {
    email2Value = extras[0];
  }
  if (email2Value) {
    placed.add(normalizeEmailKey(email2Value));
    emailPlacements.push({ value: email2Value, from: origin.get(normalizeEmailKey(email2Value)) || 'PRIMARY', to: 'email2' });
  }
  for (const e of extras) {
    const k = normalizeEmailKey(e);
    if (placed.has(k)) continue;
    placed.add(k);
    additional.push(e);
    emailPlacements.push({ value: e, from: origin.get(k) || 'PRIMARY', to: 'additionalEmails' });
  }
  // email2 antigo que era igual ao novo principal sai do email2 (não se perde: virou o principal).
  if (email2Value) cp[EMAIL2_KEY] = email2Value;
  else if (existingEmail2.length > 0) cp[EMAIL2_KEY] = null;
  const prevAdditional = splitValues(cp[ADDITIONAL_EMAILS_KEY]);
  if (additional.length > 0 || prevAdditional.length > 0) cp[ADDITIONAL_EMAILS_KEY] = additional;
  // Chaves legadas já foram lidas e redistribuídas acima; mantê-las repetiria e-mails antigos.
  for (const key of LEGACY_EMAIL_KEYS) {
    if (cp[key] !== undefined && cp[key] !== null && splitValues(cp[key]).length > 0) {
      cp[key] = Array.isArray(cp[key]) ? [] : '';
    }
  }

  // ---------------- Telefones ----------------
  const pPhones = allContactPhones(primary);
  const dPhones = allContactPhones(duplicate);
  const pOrigin = new Map<string, 'PRIMARY' | 'DUPLICATE'>();
  for (const p of pPhones) pOrigin.set(phoneKey(p), 'PRIMARY');
  for (const p of dPhones) if (!pOrigin.has(phoneKey(p))) pOrigin.set(phoneKey(p), 'DUPLICATE');
  const allPhones: string[] = [];
  const seenP = new Set<string>();
  for (const p of [...pPhones, ...dPhones]) {
    const k = phoneKey(p);
    if (!k || seenP.has(k)) continue;
    seenP.add(k);
    allPhones.push(p);
  }
  let mainPhone = String(chosenPhone || '').trim() || allPhones[0] || '';
  if (mainPhone && !phoneKey(mainPhone) && allPhones.length) mainPhone = allPhones[0];
  const mainPhoneKey = phoneKey(mainPhone);
  const phoneExtras = allPhones.filter((p) => phoneKey(p) !== mainPhoneKey);
  const phonePlacements: ChannelPlacement[] = [];
  if (mainPhone) phonePlacements.push({ value: mainPhone, from: pOrigin.get(mainPhoneKey) || 'PRIMARY', to: 'phone' });

  const slotValue = (key: string) => splitValues(cp[key])[0] || '';
  const extraPhones: string[] = [];
  const usedSlots = new Set<string>();
  const phone2Cur = slotValue(PHONE2_KEY);
  const mobileCur = slotValue(MOBILE_KEY);
  for (const p of phoneExtras) {
    const k = phoneKey(p);
    if (phone2Cur && phoneKey(phone2Cur) === k && !usedSlots.has('phone2')) {
      usedSlots.add('phone2');
      phonePlacements.push({ value: phone2Cur, from: pOrigin.get(k) || 'PRIMARY', to: 'phone2' });
    } else if (mobileCur && phoneKey(mobileCur) === k && !usedSlots.has('mobile')) {
      usedSlots.add('mobile');
      phonePlacements.push({ value: mobileCur, from: pOrigin.get(k) || 'PRIMARY', to: 'mobile' });
    } else if (!usedSlots.has('phone2') && (!phone2Cur || phoneKey(phone2Cur) === mainPhoneKey)) {
      usedSlots.add('phone2');
      cp[PHONE2_KEY] = p;
      phonePlacements.push({ value: p, from: pOrigin.get(k) || 'PRIMARY', to: 'phone2' });
    } else if (!usedSlots.has('mobile') && (!mobileCur || phoneKey(mobileCur) === mainPhoneKey)) {
      usedSlots.add('mobile');
      cp[MOBILE_KEY] = p;
      phonePlacements.push({ value: p, from: pOrigin.get(k) || 'PRIMARY', to: 'mobile' });
    } else {
      extraPhones.push(p);
      phonePlacements.push({ value: p, from: pOrigin.get(k) || 'PRIMARY', to: 'additionalPhones' });
    }
  }
  // phone2/mobile que repetiam o principal e não foram reaproveitados: limpa a repetição.
  if (phone2Cur && phoneKey(phone2Cur) === mainPhoneKey && !usedSlots.has('phone2')) cp[PHONE2_KEY] = null;
  const prevExtraPhones = splitValues(cp[ADDITIONAL_PHONES_KEY]);
  if (extraPhones.length > 0 || prevExtraPhones.length > 0) cp[ADDITIONAL_PHONES_KEY] = extraPhones;

  // ---------------- Domínios de empresas diferentes ----------------
  const domains = differentCorporateEmailDomains(primary, duplicate);
  const different = domains.length >= 2;
  if (different) warnings.push(DIFFERENT_COMPANY_EMAILS_WARNING);

  return {
    email: main,
    phone: mainPhone || null,
    customProperties: cp,
    emailPlacements,
    phonePlacements,
    warnings,
    differentCompanyEmailDomains: different ? domains : [],
    keepPrimaryCompanyOnly: different,
  };
}

// ----------------------------------------------------------------------------
// Sobrenomes
// ----------------------------------------------------------------------------
function normName(s: unknown): string {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const SURNAME_PARTICLES = new Set(['da', 'de', 'do', 'das', 'dos', 'e', 'di', 'del', 'van', 'von']);

export function contactSurnameTokens(c: ContactLike): string[] {
  let last = normName(c.lastName);
  const first = normName(c.firstName);
  if (!last) {
    // "Claudia" sem sobrenome: nada. Nome completo só no firstName: último termo.
    const parts = first.split(' ').filter(Boolean);
    if (parts.length > 1) last = parts.slice(1).join(' ');
  }
  return last.split(' ').filter((t) => t && !SURNAME_PARTICLES.has(t));
}

/** true só quando os DOIS têm sobrenome e nenhum termo de sobrenome coincide (sem acento). */
export function haveDifferentSurnames(a: ContactLike, b: ContactLike): boolean {
  const sa = contactSurnameTokens(a);
  const sb = contactSurnameTokens(b);
  if (sa.length === 0 || sb.length === 0) return false;
  return !sa.some((t) => sb.includes(t));
}


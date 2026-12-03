import type { WebForm, WebFormField, WebFormFieldType } from '../../db/types';

export const WEB_FORM_FIELD_TYPES: WebFormFieldType[] = [
  'TEXT',
  'EMAIL',
  'PHONE',
  'COMPANY',
  'SELECT',
  'TEXTAREA',
  'DATE',
  'HIDDEN',
  'CHECKBOX',
  'LGPD_CONSENT',
];

export const WEB_FORM_FIELD_PALETTE: Array<{
  type: WebFormFieldType;
  label: string;
  description: string;
}> = [
  { type: 'TEXT', label: 'Texto', description: 'Campo de uma linha' },
  { type: 'EMAIL', label: 'E-mail', description: 'Endereço de e-mail' },
  { type: 'PHONE', label: 'Telefone', description: 'Telefone ou WhatsApp' },
  { type: 'COMPANY', label: 'Empresa', description: 'Nome da empresa' },
  { type: 'SELECT', label: 'Lista de opções', description: 'Seleção única' },
  { type: 'TEXTAREA', label: 'Caixa de texto', description: 'Mensagem longa' },
  { type: 'DATE', label: 'Data', description: 'Seletor de data' },
  { type: 'HIDDEN', label: 'Oculto', description: 'Valor invisível (UTM, origem)' },
  { type: 'CHECKBOX', label: 'Caixa de seleção', description: 'Sim/não' },
  { type: 'LGPD_CONSENT', label: 'Consentimento LGPD', description: 'Opt-in obrigatório de privacidade' },
];

const ALIASES: Record<string, string> = {
  firstname: 'firstName',
  lastname: 'lastName',
  company: 'companyName',
  companyname: 'companyName',
  jobtitle: 'jobTitle',
  nome: 'firstName',
  mensagem: 'message',
  lgpd: 'lgpdConsent',
  lgpd_consent: 'lgpdConsent',
  consent: 'lgpdConsent',
};

export function canonicalFieldName(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  const lower = trimmed.toLowerCase();
  if (ALIASES[lower]) return ALIASES[lower];
  return trimmed;
}

export function isValidFieldName(name: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(name);
}

export function slugifyFieldName(label: string, used: Set<string>): string {
  const base =
    String(label || 'campo')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^A-Za-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40) || 'campo';
  let name = /^[A-Za-z]/.test(base) ? base : `c_${base}`;
  let i = 2;
  const taken = new Set([...used].map((n) => n.toLowerCase()));
  let candidate = name;
  while (taken.has(candidate.toLowerCase())) {
    candidate = `${name}_${i++}`;
  }
  return candidate;
}

export function defaultFieldForType(type: WebFormFieldType, usedNames: string[] = []): WebFormField {
  const used = new Set(usedNames);
  const presets: Record<WebFormFieldType, Pick<WebFormField, 'name' | 'label' | 'placeholder' | 'required' | 'options'>> = {
    TEXT: { name: 'campo', label: 'Texto', placeholder: '', required: false },
    EMAIL: { name: 'email', label: 'E-mail', placeholder: 'voce@empresa.com.br', required: true },
    PHONE: { name: 'phone', label: 'Telefone', placeholder: '(11) 99999-9999', required: false },
    COMPANY: { name: 'companyName', label: 'Empresa', placeholder: 'Nome da empresa', required: false },
    SELECT: { name: 'motivo', label: 'Motivo', required: false, options: ['Opção 1', 'Opção 2'] },
    TEXTAREA: { name: 'message', label: 'Mensagem', placeholder: 'Escreva sua mensagem', required: false },
    DATE: { name: 'date', label: 'Data', required: false },
    HIDDEN: { name: 'hidden', label: 'Campo oculto', required: false },
    CHECKBOX: { name: 'optIn', label: 'Concordo', required: false },
    LGPD_CONSENT: {
      name: 'lgpdConsent',
      label: 'Consentimento LGPD',
      required: true,
    },
  };
  const preset = presets[type];
  const name = used.has(preset.name) ? slugifyFieldName(preset.name, used) : preset.name;
  return { name, label: preset.label, type, required: preset.required, placeholder: preset.placeholder, options: preset.options };
}

export function reorderFields<T>(fields: T[], fromIndex: number, toIndex: number): T[] {
  if (fromIndex < 0 || toIndex < 0 || fromIndex >= fields.length || toIndex >= fields.length) return [...fields];
  const next = [...fields];
  const [item] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, item);
  return next;
}

export const MAX_FIELD_VALUE_CHARS = 2000;
export const MAX_TEXTAREA_CHARS = 8000;
export const MAX_BODY_FIELDS = 40;

export function sanitizeFieldValue(type: WebFormFieldType | undefined, raw: unknown): string {
  const max = type === 'TEXTAREA' ? MAX_TEXTAREA_CHARS : MAX_FIELD_VALUE_CHARS;
  let value = raw === undefined || raw === null ? '' : String(raw);
  value = value.replace(/\u0000/g, '').replace(/[\u0001-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  if (type !== 'TEXTAREA' && type !== 'HIDDEN') {
    value = value.replace(/[\r\n]+/g, ' ');
  }
  return value.trim().slice(0, max);
}

export function sanitizeFormValues(
  form: WebForm,
  raw: Record<string, unknown>
): { values: Record<string, string>; unknownKeys: string[] } {
  const byCanon = new Map<string, WebFormField>();
  for (const field of form.fields || []) {
    byCanon.set(canonicalFieldName(field.name), field);
    byCanon.set(field.name, field);
  }
  const values: Record<string, string> = {};
  const unknownKeys: string[] = [];
  const entries = Object.entries(raw || {}).slice(0, MAX_BODY_FIELDS);
  for (const [key, val] of entries) {
    if (key === 'formId' || key === 'values' || key === 'captchaToken') continue;
    const canon = canonicalFieldName(key);
    const field = byCanon.get(canon) || byCanon.get(key);
    if (!field) {
      // UTMs e campanha são permitidos mesmo fora do schema.
      if (
        /^utm_/i.test(key) ||
        key === 'campaignId' ||
        key === 'lgpdConsent' ||
        key === 'lgpdLegalBasis' ||
        key === 'estimatedValue'
      ) {
        values[canon || key] = sanitizeFieldValue('TEXT', val);
      } else {
        unknownKeys.push(key);
      }
      continue;
    }
    values[field.name] = sanitizeFieldValue(field.type, val);
  }
  return { values, unknownKeys };
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function missingRequiredFields(form: WebForm, values: Record<string, string>): string[] {
  const missing: string[] = [];
  for (const field of form.fields || []) {
    if (field.type === 'HIDDEN') continue;
    if (field.type === 'LGPD_CONSENT') continue; // conferido à parte
    if (!field.required) continue;
    const value = (values[field.name] || values[canonicalFieldName(field.name)] || '').trim();
    if (!value) missing.push(field.name);
    else if (field.type === 'EMAIL' && !EMAIL_RE.test(value.toLowerCase())) missing.push(field.name);
    else if (field.type === 'SELECT' && field.options && field.options.length > 0 && !field.options.includes(value)) {
      missing.push(field.name);
    }
  }
  return missing;
}

export function isTruthyConsent(raw: unknown): boolean {
  if (raw === true) return true;
  const s = String(raw ?? '').trim().toLowerCase();
  return s === 'true' || s === '1' || s === 'on' || s === 'yes' || s === 'sim';
}

/** Parecer CISO 30/11: so https:// absoluto sai para o widget publico. */
function safeHttpsUrl(raw: unknown): string | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  try {
    const u = new URL(s);
    return u.protocol === 'https:' && !u.username && !u.password ? u.toString() : null;
  } catch {
    return null;
  }
}

/**
 * Sitekey PUBLICA do Turnstile (STI_HUB_FORMS_TURNSTILE_SITEKEY). Sem a env (ou com formato invalido)
 * devolve null e o embed continua sem widget. Nunca confundir com o segredo (STI_HUB_FORMS_CAPTCHA_SECRET).
 */
export function publicTurnstileSiteKey(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = String(env.STI_HUB_FORMS_TURNSTILE_SITEKEY || '').trim();
  return /^[0-9A-Za-z_-]{1,100}$/.test(raw) ? raw : null;
}

export function publicFormDefinition(form: WebForm, env: NodeJS.ProcessEnv = process.env) {
  return {
    id: form.id,
    slug: form.slug,
    name: form.name,
    title: form.title,
    description: form.description,
    fields: (form.fields || [])
      .filter((f) => f.type !== 'HIDDEN')
      .map((f) => ({
        name: f.name,
        label: f.label,
        type: f.type,
        required: Boolean(f.required),
        placeholder: f.placeholder || '',
        options: f.options || [],
      })),
    hiddenFields: (form.fields || [])
      .filter((f) => f.type === 'HIDDEN')
      .map((f) => ({ name: f.name, placeholder: f.placeholder || '' })),
    submitButtonText: form.submitButtonText || 'Enviar',
    redirectUrl: safeHttpsUrl(form.redirectUrl),
    requireLgpdConsent: form.requireLgpdConsent !== false,
    turnstileSiteKey: publicTurnstileSiteKey(env),
    lgpdConsentText:
      form.lgpdConsentText ||
      'Autorizo o tratamento dos meus dados pela Seta Telecom LTDA para contato comercial, com direito de descadastro a qualquer momento.',
  };
}

/**
 * Preferências de perfil da Central de Configurações (seção 11.3).
 * Valem só para o próprio usuário; persistidas em /api/me/profile-preferences
 * com sessão MFA e allowlist. Formatos padrão: Brasil.
 */

export const PROFILE_LANGUAGES = ['pt-BR'] as const;
export const PROFILE_DATE_FORMATS = ['DD/MM/YYYY'] as const;
export const PROFILE_TIME_FORMATS = ['HH:mm'] as const;
export const PROFILE_NUMBER_FORMATS = ['1.234,56'] as const;
export const PROFILE_TIME_ZONES = ['America/Sao_Paulo'] as const;
export const PROFILE_WEEK_STARTS = ['monday'] as const;
export const PROFILE_CALL_COUNTRY_CODES = ['+55'] as const;
export const PROFILE_TASK_REMINDERS = ['at', '30m', '1h'] as const;

export type ProfileLanguage = (typeof PROFILE_LANGUAGES)[number];
export type ProfileDateFormat = (typeof PROFILE_DATE_FORMATS)[number];
export type ProfileTimeFormat = (typeof PROFILE_TIME_FORMATS)[number];
export type ProfileNumberFormat = (typeof PROFILE_NUMBER_FORMATS)[number];
export type ProfileTimeZone = (typeof PROFILE_TIME_ZONES)[number];
export type ProfileWeekStart = (typeof PROFILE_WEEK_STARTS)[number];
export type ProfileCallCountryCode = (typeof PROFILE_CALL_COUNTRY_CODES)[number];
export type ProfileTaskReminder = (typeof PROFILE_TASK_REMINDERS)[number];

export interface UserProfilePreferences {
  firstName: string;
  lastName: string;
  phone: string;
  language: ProfileLanguage;
  dateFormat: ProfileDateFormat;
  timeFormat: ProfileTimeFormat;
  numberFormat: ProfileNumberFormat;
  notificationEmailTasks: boolean;
  notificationEmailMeetings: boolean;
  notificationEmailDigest: boolean;
  callsDefaultCountry: ProfileCallCountryCode;
  calendarTimeZone: ProfileTimeZone;
  calendarWeekStartsOn: ProfileWeekStart;
  taskDefaultReminder: ProfileTaskReminder;
  automationDigest: boolean;
}

export const DEFAULT_PROFILE_PREFERENCES: Omit<UserProfilePreferences, 'firstName' | 'lastName' | 'phone'> = {
  language: 'pt-BR',
  dateFormat: 'DD/MM/YYYY',
  timeFormat: 'HH:mm',
  numberFormat: '1.234,56',
  notificationEmailTasks: true,
  notificationEmailMeetings: true,
  notificationEmailDigest: false,
  callsDefaultCountry: '+55',
  calendarTimeZone: 'America/Sao_Paulo',
  calendarWeekStartsOn: 'monday',
  taskDefaultReminder: 'at',
  automationDigest: false,
};

export const PROFILE_PREFERENCE_PATCH_KEYS = [
  'firstName',
  'lastName',
  'phone',
  'language',
  'dateFormat',
  'timeFormat',
  'numberFormat',
  'notificationEmailTasks',
  'notificationEmailMeetings',
  'notificationEmailDigest',
  'callsDefaultCountry',
  'calendarTimeZone',
  'calendarWeekStartsOn',
  'taskDefaultReminder',
  'automationDigest',
] as const;

export type ProfilePreferencePatchKey = (typeof PROFILE_PREFERENCE_PATCH_KEYS)[number];

const KEY_SET = new Set<string>(PROFILE_PREFERENCE_PATCH_KEYS);

function inList<T extends string>(list: readonly T[], value: unknown, fallback: T): T {
  return typeof value === 'string' && (list as readonly string[]).includes(value) ? (value as T) : fallback;
}

function asBool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

// CISO 10/12: mesmas regras de nome do PATCH /api/auth/me (sem controle/invisiveis nem HTML).
// eslint-disable-next-line no-control-regex
const NAME_CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\u202a-\u202e]/;
const NAME_HTML_CHARS = /[<>&"`]/;
export const PROFILE_FULL_NAME_MIN = 2;
export const PROFILE_FULL_NAME_MAX = 120;

export function isSafePersonNamePart(value: string): boolean {
  return !NAME_CONTROL_CHARS.test(value) && !NAME_HTML_CHARS.test(value);
}

function cleanNamePart(value: unknown, max = 80): string {
  return String(value || '')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, max);
}

export function splitPersonName(fullName: string): { firstName: string; lastName: string } {
  const parts = String(fullName || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length <= 1) return { firstName: parts[0] || '', lastName: '' };
  return { firstName: parts[0], lastName: parts.slice(1).join(' ') };
}

export function joinPersonName(firstName: string, lastName: string): string {
  return [firstName, lastName].map((s) => s.trim()).filter(Boolean).join(' ');
}

export function initialsFromName(fullName: string): string {
  const parts = String(fullName || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  return parts
    .slice(0, 2)
    .map((p) => p[0] || '')
    .join('')
    .toUpperCase() || 'U';
}

export function normalizeProfilePreferences(
  raw: unknown,
  identity: { name?: string | null; phone?: string | null } = {}
): UserProfilePreferences {
  const rec = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const fromName = splitPersonName(identity.name || '');
  const firstName = cleanNamePart(rec.firstName) || fromName.firstName;
  const lastName = rec.lastName !== undefined ? cleanNamePart(rec.lastName) : fromName.lastName;
  const phone = rec.phone !== undefined ? cleanNamePart(rec.phone, 20) : String(identity.phone || '').trim();
  return {
    firstName,
    lastName,
    phone,
    language: inList(PROFILE_LANGUAGES, rec.language, DEFAULT_PROFILE_PREFERENCES.language),
    dateFormat: inList(PROFILE_DATE_FORMATS, rec.dateFormat, DEFAULT_PROFILE_PREFERENCES.dateFormat),
    timeFormat: inList(PROFILE_TIME_FORMATS, rec.timeFormat, DEFAULT_PROFILE_PREFERENCES.timeFormat),
    numberFormat: inList(PROFILE_NUMBER_FORMATS, rec.numberFormat, DEFAULT_PROFILE_PREFERENCES.numberFormat),
    notificationEmailTasks: asBool(rec.notificationEmailTasks, DEFAULT_PROFILE_PREFERENCES.notificationEmailTasks),
    notificationEmailMeetings: asBool(rec.notificationEmailMeetings, DEFAULT_PROFILE_PREFERENCES.notificationEmailMeetings),
    notificationEmailDigest: asBool(rec.notificationEmailDigest, DEFAULT_PROFILE_PREFERENCES.notificationEmailDigest),
    callsDefaultCountry: inList(PROFILE_CALL_COUNTRY_CODES, rec.callsDefaultCountry, DEFAULT_PROFILE_PREFERENCES.callsDefaultCountry),
    calendarTimeZone: inList(PROFILE_TIME_ZONES, rec.calendarTimeZone, DEFAULT_PROFILE_PREFERENCES.calendarTimeZone),
    calendarWeekStartsOn: inList(PROFILE_WEEK_STARTS, rec.calendarWeekStartsOn, DEFAULT_PROFILE_PREFERENCES.calendarWeekStartsOn),
    taskDefaultReminder: inList(PROFILE_TASK_REMINDERS, rec.taskDefaultReminder, DEFAULT_PROFILE_PREFERENCES.taskDefaultReminder),
    automationDigest: asBool(rec.automationDigest, DEFAULT_PROFILE_PREFERENCES.automationDigest),
  };
}

export function parseProfilePreferencesPatch(body: unknown):
  | { ok: true; patch: Partial<UserProfilePreferences> }
  | { ok: false; error: string; code: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Informe as preferências do perfil.', code: 'INVALID_PROFILE_PREFERENCES' };
  }
  const rec = { ...(body as Record<string, unknown>) };
  delete rec._sessionToken;
  delete rec._reconcileJournal;
  const keys = Object.keys(rec);
  if (keys.length === 0) {
    return { ok: false, error: 'Nenhum campo para alterar.', code: 'INVALID_PROFILE_PREFERENCES' };
  }
  const unknown = keys.filter((k) => !KEY_SET.has(k));
  if (unknown.length) {
    return {
      ok: false,
      error: `Chaves não permitidas: ${unknown.join(', ')}.`,
      code: 'PROFILE_PREFERENCES_ALLOWLIST',
    };
  }
  if (rec.firstName !== undefined && cleanNamePart(rec.firstName).length < 1) {
    return { ok: false, error: 'Informe o nome.', code: 'INVALID_PROFILE_PREFERENCES' };
  }
  for (const key of ['firstName', 'lastName'] as const) {
    if (rec[key] !== undefined && typeof rec[key] !== 'string') {
      return { ok: false, error: 'Nome inválido.', code: 'INVALID_PROFILE_PREFERENCES' };
    }
    if (typeof rec[key] === 'string' && !isSafePersonNamePart(cleanNamePart(rec[key]))) {
      return { ok: false, error: 'O nome não pode ter caracteres de controle nem HTML.', code: 'INVALID_PROFILE_PREFERENCES' };
    }
  }
  if (rec.phone !== undefined && typeof rec.phone !== 'string') {
    return { ok: false, error: 'Telefone inválido.', code: 'INVALID_PROFILE_PREFERENCES' };
  }
  if (rec.language !== undefined && !PROFILE_LANGUAGES.includes(rec.language as ProfileLanguage)) {
    return { ok: false, error: 'Idioma não permitido. O STI HUB usa Português (Brasil).', code: 'INVALID_PROFILE_PREFERENCES' };
  }
  if (rec.dateFormat !== undefined && !PROFILE_DATE_FORMATS.includes(rec.dateFormat as ProfileDateFormat)) {
    return { ok: false, error: 'Formato de data não permitido. Use DD/MM/YYYY.', code: 'INVALID_PROFILE_PREFERENCES' };
  }
  if (rec.timeFormat !== undefined && !PROFILE_TIME_FORMATS.includes(rec.timeFormat as ProfileTimeFormat)) {
    return { ok: false, error: 'Formato de hora não permitido. Use 24 horas (HH:mm).', code: 'INVALID_PROFILE_PREFERENCES' };
  }
  if (rec.numberFormat !== undefined && !PROFILE_NUMBER_FORMATS.includes(rec.numberFormat as ProfileNumberFormat)) {
    return { ok: false, error: 'Formato de número não permitido. Use o padrão brasileiro 1.234,56.', code: 'INVALID_PROFILE_PREFERENCES' };
  }
  if (rec.calendarTimeZone !== undefined && !PROFILE_TIME_ZONES.includes(rec.calendarTimeZone as ProfileTimeZone)) {
    return { ok: false, error: 'Fuso horário não permitido.', code: 'INVALID_PROFILE_PREFERENCES' };
  }
  if (rec.calendarWeekStartsOn !== undefined && !PROFILE_WEEK_STARTS.includes(rec.calendarWeekStartsOn as ProfileWeekStart)) {
    return { ok: false, error: 'Início da semana não permitido.', code: 'INVALID_PROFILE_PREFERENCES' };
  }
  if (rec.callsDefaultCountry !== undefined && !PROFILE_CALL_COUNTRY_CODES.includes(rec.callsDefaultCountry as ProfileCallCountryCode)) {
    return { ok: false, error: 'Código de país não permitido.', code: 'INVALID_PROFILE_PREFERENCES' };
  }
  if (rec.taskDefaultReminder !== undefined && !PROFILE_TASK_REMINDERS.includes(rec.taskDefaultReminder as ProfileTaskReminder)) {
    return { ok: false, error: 'Lembrete de tarefa não permitido.', code: 'INVALID_PROFILE_PREFERENCES' };
  }
  const boolKeys = [
    'notificationEmailTasks',
    'notificationEmailMeetings',
    'notificationEmailDigest',
    'automationDigest',
  ] as const;
  for (const key of boolKeys) {
    if (rec[key] !== undefined && typeof rec[key] !== 'boolean') {
      return { ok: false, error: `${key} deve ser verdadeiro ou falso.`, code: 'INVALID_PROFILE_PREFERENCES' };
    }
  }
  const patch: Partial<UserProfilePreferences> = {};
  if (rec.firstName !== undefined) patch.firstName = cleanNamePart(rec.firstName);
  if (rec.lastName !== undefined) patch.lastName = cleanNamePart(rec.lastName);
  if (rec.phone !== undefined) patch.phone = cleanNamePart(rec.phone, 20);
  if (rec.language !== undefined) patch.language = rec.language as ProfileLanguage;
  if (rec.dateFormat !== undefined) patch.dateFormat = rec.dateFormat as ProfileDateFormat;
  if (rec.timeFormat !== undefined) patch.timeFormat = rec.timeFormat as ProfileTimeFormat;
  if (rec.numberFormat !== undefined) patch.numberFormat = rec.numberFormat as ProfileNumberFormat;
  if (rec.notificationEmailTasks !== undefined) patch.notificationEmailTasks = rec.notificationEmailTasks as boolean;
  if (rec.notificationEmailMeetings !== undefined) patch.notificationEmailMeetings = rec.notificationEmailMeetings as boolean;
  if (rec.notificationEmailDigest !== undefined) patch.notificationEmailDigest = rec.notificationEmailDigest as boolean;
  if (rec.callsDefaultCountry !== undefined) patch.callsDefaultCountry = rec.callsDefaultCountry as ProfileCallCountryCode;
  if (rec.calendarTimeZone !== undefined) patch.calendarTimeZone = rec.calendarTimeZone as ProfileTimeZone;
  if (rec.calendarWeekStartsOn !== undefined) patch.calendarWeekStartsOn = rec.calendarWeekStartsOn as ProfileWeekStart;
  if (rec.taskDefaultReminder !== undefined) patch.taskDefaultReminder = rec.taskDefaultReminder as ProfileTaskReminder;
  if (rec.automationDigest !== undefined) patch.automationDigest = rec.automationDigest as boolean;
  return { ok: true, patch };
}

export const PROFILE_PHOTO_UNAVAILABLE_REASON =
  'Foto indisponível: o STI HUB ainda não tem armazenamento privado de arquivos (Vercel Blob privado). O upload permanece desabilitado e a ficha usa as iniciais do nome.';

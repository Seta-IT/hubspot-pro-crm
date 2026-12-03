// Evento de conversao do Google Ads (enhanced conversions via GTM) do embed de Formularios Web.
//
// Implementacao UNICA: o codigo abaixo e JavaScript puro (ES5), embutido como texto no embed.js
// (embed-runtime.ts) e tambem avaliado aqui para os testes e para uso em TypeScript. Nao ha
// segunda copia da logica de normalizacao.
//
// Regras:
//  - o push so acontece DEPOIS que o backend confirma o envio (nunca no clique);
//  - dados pessoais vao somente para window.dataLayer (o GTM faz o hash); nada vai a outro lugar.

export const LEAD_EVENT_NAME = 'seta_lead_form';

/** Fonte JS (sem crases nem interpolacao) que define as funcoes usadas pelo embed.js. */
export const LEAD_CONVERSION_RUNTIME_JS = String.raw`
  var LEAD_EVENT = 'seta_lead_form';
  function normalizePhoneBR(raw) {
    var d = String(raw == null ? '' : raw).replace(/\D/g, '');
    if (!d) return '';
    if (d.charAt(0) === '0') d = d.slice(1);
    // 55 so e codigo do pais quando sobra um numero nacional completo (DDD + 8/9 digitos);
    // sem isso, o DDD 55 (RS) seria confundido com o codigo do pais.
    var hasCountry = d.slice(0, 2) === '55' && d.length >= 12;
    if (!hasCountry) d = '55' + d;
    return '+' + d;
  }
  function normalizeEmail(raw) {
    return String(raw == null ? '' : raw).trim().toLowerCase();
  }
  function pickLeadFieldNames(fields) {
    var email = '';
    var phone = '';
    (fields || []).forEach(function (f) {
      if (!f || !f.name) return;
      var n = String(f.name).toLowerCase();
      if (!email && (f.type === 'EMAIL' || /^(e-?mail|email)$/.test(n))) email = f.name;
      if (!phone && (f.type === 'PHONE' || /^(phone|telefone|tel|celular|whatsapp)$/.test(n))) phone = f.name;
    });
    return { email: email, phone: phone };
  }
  function buildLeadEvent(fields, values, pathname) {
    var names = pickLeadFieldNames(fields);
    values = values || {};
    return {
      event: LEAD_EVENT,
      lead_email: names.email ? normalizeEmail(values[names.email]) : '',
      lead_phone: names.phone ? normalizePhoneBR(values[names.phone]) : '',
      lead_page: String(pathname || '')
    };
  }
  function pushLeadEvent(win, fields, values) {
    if (!win) return null;
    var evt = buildLeadEvent(fields, values, win.location && win.location.pathname);
    win.dataLayer = win.dataLayer || [];
    win.dataLayer.push(evt);
    return evt;
  }
`;

export interface LeadFieldRef {
  name: string;
  type?: string;
}

export interface LeadConversionEvent {
  event: 'seta_lead_form';
  lead_email: string;
  lead_phone: string;
  lead_page: string;
}

interface LeadApi {
  normalizePhoneBR: (raw: unknown) => string;
  normalizeEmail: (raw: unknown) => string;
  pickLeadFieldNames: (fields: LeadFieldRef[] | undefined) => { email: string; phone: string };
  buildLeadEvent: (fields: LeadFieldRef[] | undefined, values: Record<string, unknown> | undefined, pathname?: string) => LeadConversionEvent;
  pushLeadEvent: (win: unknown, fields: LeadFieldRef[] | undefined, values: Record<string, unknown> | undefined) => LeadConversionEvent | null;
}

let api: LeadApi | null = null;
function load(): LeadApi {
  if (!api) {
    api = new Function(
      `${LEAD_CONVERSION_RUNTIME_JS}\nreturn { normalizePhoneBR: normalizePhoneBR, normalizeEmail: normalizeEmail, pickLeadFieldNames: pickLeadFieldNames, buildLeadEvent: buildLeadEvent, pushLeadEvent: pushLeadEvent };`
    )() as LeadApi;
  }
  return api;
}

/** +55DDDNUMERO: remove nao-digitos, remove 0 inicial e prefixa 55 se faltar. Vazio se nao houver digitos. */
export function normalizePhoneBR(raw: unknown): string {
  return load().normalizePhoneBR(raw);
}
export function normalizeLeadEmail(raw: unknown): string {
  return load().normalizeEmail(raw);
}
export function pickLeadFieldNames(fields: LeadFieldRef[] | undefined): { email: string; phone: string } {
  return load().pickLeadFieldNames(fields);
}
export function buildLeadEvent(
  fields: LeadFieldRef[] | undefined,
  values: Record<string, unknown> | undefined,
  pathname?: string
): LeadConversionEvent {
  return load().buildLeadEvent(fields, values, pathname);
}

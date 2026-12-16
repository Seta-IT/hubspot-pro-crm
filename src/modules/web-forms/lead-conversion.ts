// Evento de conversao (GTM/dataLayer) do embed de Formularios Web.
//
// Implementacao UNICA: o codigo abaixo e JavaScript puro (ES5), embutido como texto no embed.js
// (embed-runtime.ts) e tambem avaliado aqui para os testes e para uso em TypeScript.
//
// Regras (parecer CISO 03/12, LGPD):
//  - o push so acontece DEPOIS que o backend confirma o envio (nunca no clique);
//  - o evento NAO leva dado pessoal (nome, e-mail, telefone, CPF/CNPJ, mensagem): qualquer tag de
//    terceiros na pagina le o dataLayer. Leva so o id e o nome do formulario, o status e o caminho;
//  - nada vai a gtag nem a outro destino: somente window.dataLayer.

export const LEAD_EVENT_NAME = 'seta_lead_form';

/** Fonte JS (sem crases nem interpolacao) que define as funcoes usadas pelo embed.js. */
export const LEAD_CONVERSION_RUNTIME_JS = String.raw`
  var LEAD_EVENT = 'seta_lead_form';
  function buildLeadEvent(def, pathname) {
    def = def || {};
    return {
      event: LEAD_EVENT,
      form_id: String(def.id == null ? '' : def.id).slice(0, 100),
      form_name: String(def.title == null ? '' : def.title).slice(0, 120),
      lead_status: 'submitted',
      lead_page: String(pathname || '').slice(0, 200)
    };
  }
  function pushLeadEvent(win, def) {
    if (!win) return null;
    var evt = buildLeadEvent(def, win.location && win.location.pathname);
    win.dataLayer = win.dataLayer || [];
    win.dataLayer.push(evt);
    return evt;
  }
`;

export interface LeadFormRef {
  id?: string;
  title?: string;
}

export interface LeadConversionEvent {
  event: 'seta_lead_form';
  form_id: string;
  form_name: string;
  lead_status: 'submitted';
  lead_page: string;
}

interface LeadApi {
  buildLeadEvent: (def: LeadFormRef | undefined, pathname?: string) => LeadConversionEvent;
  pushLeadEvent: (win: unknown, def: LeadFormRef | undefined) => LeadConversionEvent | null;
}

let api: LeadApi | null = null;
function load(): LeadApi {
  if (!api) {
    // Fonte constante deste arquivo (nenhuma entrada externa entra no Function).
    api = new Function(
      `${LEAD_CONVERSION_RUNTIME_JS}\nreturn { buildLeadEvent: buildLeadEvent, pushLeadEvent: pushLeadEvent };`
    )() as LeadApi;
  }
  return api;
}

export function buildLeadEvent(def: LeadFormRef | undefined, pathname?: string): LeadConversionEvent {
  return load().buildLeadEvent(def, pathname);
}

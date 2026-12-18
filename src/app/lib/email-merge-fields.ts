// Campos chave dos modelos de e-mail (18/12/2026, pedido do Marcelo).
// Um único catálogo para: Configurações > Modelos de e-mail, o compositor do CRM e o compositor
// de documentos (proposta, fatura, chamado). O modelo guarda o campo como {{chave}}; ao abrir o
// e-mail, o STI-hub troca pelo valor do registro. Chaves no padrão já usado nos modelos antigos
// (contact.firstName, company.name, deal.title, sender.name), para não quebrar o que já existe.

export type EmailMergeFieldGroupId = 'contact' | 'company' | 'deal' | 'proposal' | 'sender';

export interface EmailMergeField {
  key: string;
  label: string;
}

export interface EmailMergeFieldGroup {
  id: EmailMergeFieldGroupId;
  label: string;
  fields: EmailMergeField[];
}

export const EMAIL_MERGE_FIELD_GROUPS: readonly EmailMergeFieldGroup[] = [
  {
    id: 'contact',
    label: 'Contato',
    fields: [
      { key: 'contact.firstName', label: 'Primeiro nome' },
      { key: 'contact.name', label: 'Nome completo' },
      { key: 'contact.email', label: 'E-mail' },
      { key: 'contact.jobTitle', label: 'Cargo' },
    ],
  },
  {
    id: 'company',
    label: 'Empresa',
    fields: [
      { key: 'company.name', label: 'Nome da empresa' },
      { key: 'company.cnpj', label: 'CNPJ' },
    ],
  },
  {
    id: 'deal',
    label: 'Negócio',
    fields: [
      { key: 'deal.title', label: 'Nome do negócio' },
      { key: 'deal.value', label: 'Valor do negócio' },
    ],
  },
  {
    id: 'proposal',
    label: 'Proposta',
    fields: [
      { key: 'proposal.code', label: 'Número da proposta' },
      { key: 'proposal.link', label: 'Link da proposta (aceite on-line)' },
      { key: 'proposal.type', label: 'Tipo de orçamento' },
      { key: 'proposal.serviceType', label: 'Tipo de serviço' },
      { key: 'proposal.total', label: 'Valor total' },
      { key: 'proposal.monthly', label: 'Mensalidade' },
      { key: 'proposal.setup', label: 'Valor único / implantação' },
      { key: 'proposal.contractMonths', label: 'Prazo do contrato (meses)' },
      { key: 'proposal.deliveryLeadTime', label: 'Prazo de entrega' },
      { key: 'proposal.validUntil', label: 'Validade da proposta' },
    ],
  },
  {
    id: 'sender',
    label: 'Vendedor / remetente',
    fields: [
      { key: 'sender.name', label: 'Nome' },
      { key: 'sender.email', label: 'E-mail' },
      { key: 'sender.phone', label: 'Telefone' },
    ],
  },
];

/** Nomes antigos aceitos nos modelos já gravados (sequências, campanhas, painel antigo). */
export const EMAIL_MERGE_FIELD_ALIASES: Readonly<Record<string, string>> = {
  firstName: 'contact.firstName',
  lastName: 'contact.lastName',
  companyName: 'company.name',
  'deal.name': 'deal.title',
  'contato.nome': 'contact.name',
  'empresa.nome': 'company.name',
  'empresa.razao_social': 'company.name',
  'proposta.link': 'proposal.link',
  'proposta.link_pdf': 'proposal.link',
};

export function emailMergeFieldToken(key: string): string {
  return `{{${key}}}`;
}

export function emailMergeFieldLabel(key: string): string | null {
  for (const g of EMAIL_MERGE_FIELD_GROUPS) {
    const f = g.fields.find((x) => x.key === key);
    if (f) return `${g.label}: ${f.label}`;
  }
  return null;
}

export type EmailMergeValues = Partial<Record<string, string | null | undefined>>;

const TOKEN_RE = /\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g;

function lookup(values: EmailMergeValues, key: string): { known: boolean; value: string } {
  const canonical = EMAIL_MERGE_FIELD_ALIASES[key] || key;
  for (const k of [key, canonical]) {
    if (Object.prototype.hasOwnProperty.call(values, k)) {
      const v = values[k];
      return { known: true, value: v == null ? '' : String(v) };
    }
  }
  return { known: false, value: '' };
}

/**
 * Troca {{chave}} pelos valores. Chave desconhecida fica como está (o vendedor vê e corrige).
 * dropEmptyLines: a linha cujo campo conhecido ficou vazio some inteira (ex.: "• Prazo de entrega:"
 * sem prazo), em vez de sair em branco no e-mail.
 */
export function renderEmailMergeFields(
  text: string,
  values: EmailMergeValues,
  opts: { dropEmptyLines?: boolean } = {}
): string {
  const src = String(text || '');
  if (!opts.dropEmptyLines) {
    return src.replace(TOKEN_RE, (raw, key: string) => {
      const r = lookup(values, key);
      return r.known ? r.value : raw;
    });
  }
  const out: string[] = [];
  for (const line of src.split('\n')) {
    let empty = false;
    const rendered = line.replace(TOKEN_RE, (raw, key: string) => {
      const r = lookup(values, key);
      if (!r.known) return raw;
      if (!r.value.trim()) empty = true;
      return r.value;
    });
    if (!empty) out.push(rendered);
  }
  return out.join('\n');
}

/** Insere o texto na posição do cursor de um input/textarea e devolve o novo valor e o cursor. */
export function insertAtCursor(
  current: string,
  insert: string,
  selectionStart?: number | null,
  selectionEnd?: number | null
): { value: string; cursor: number } {
  const len = current.length;
  const start = selectionStart == null ? len : Math.max(0, Math.min(selectionStart, len));
  const end = selectionEnd == null ? start : Math.max(start, Math.min(selectionEnd, len));
  const value = current.slice(0, start) + insert + current.slice(end);
  return { value, cursor: start + insert.length };
}

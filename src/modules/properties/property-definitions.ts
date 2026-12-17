// ============================================================================
// Propriedades do CRM (paridade HubSpot, 16/12/2026).
//  - Definições com tipo e lista de opções (valor interno + rótulo), como no HubSpot.
//  - As propriedades de negócio do portal 4369067 (motivo de perda/ganho, Solução, Canal de
//    aquisição) vêm de fábrica, com os mesmos valores internos do HubSpot. O administrador pode
//    renomear, ocultar ou acrescentar opções, mas não trocar o nome interno nem o tipo.
//  - Propriedades novas criadas pelo administrador ficam em customProperties do registro.
// ============================================================================
export type CrmPropertyObjectType = 'DEAL' | 'CONTACT' | 'COMPANY';
export type CrmPropertyFieldType = 'ENUMERATION' | 'TEXT' | 'TEXTAREA' | 'NUMBER' | 'DATE' | 'BOOLEAN';

export interface CrmPropertyOption {
  value: string;
  label: string;
  /** Opção oculta: continua válida para registros antigos, mas some dos menus. */
  hidden?: boolean;
}

export interface CrmPropertyDefinition {
  id: string;
  objectType: CrmPropertyObjectType;
  /** Nome interno (chave em customProperties), igual ao do HubSpot quando existir. */
  name: string;
  label: string;
  fieldType: CrmPropertyFieldType;
  options?: CrmPropertyOption[];
  group?: string;
  description?: string;
  /** Propriedade de fábrica: não pode ser excluída nem mudar de nome/tipo. */
  system?: boolean;
  /** Chaves antigas em customProperties que guardam o mesmo dado (lidas como fallback). */
  aliases?: string[];
  archived?: boolean;
  createdAt: string;
  updatedAt: string;
  updatedBy?: string;
}

const T0 = '2026-12-16T00:00:00.000Z';
const opt = (value: string, label: string): CrmPropertyOption => ({ value, label });

/** Propriedades de negócio do HubSpot (portal 4369067), com os valores internos de lá. */
export const HUBSPOT_SYSTEM_PROPERTIES: CrmPropertyDefinition[] = [
  {
    id: 'prop-deal-lost-reason',
    objectType: 'DEAL',
    name: 'deal_lost_reason',
    label: 'Motivo da perda',
    fieldType: 'ENUMERATION',
    group: 'Fechamento',
    description: 'Motivo da perda do negócio (lista do HubSpot). O detalhe vai em "Descrição motivo perda".',
    system: true,
    options: [
      opt('Price', 'Preço'),
      opt('Lead Time', 'Prazo'),
      opt('Project not approved', 'Projeto não Aprovado'),
      opt('Find better supplier', 'Fechou com concorrente'),
      opt('Find better solution', 'Optou por outra solução com a Seta'),
      opt('Optou por outra tecnologia / Concorrente', 'Optou por outra tecnologia / Concorrente'),
      opt('Clinete não responde followup/emails', 'Sem Retorno'),
      opt('ICP não Atende', 'ICP não Atende'),
      opt('SP - Balisamento de Preço', 'SP - Balisamento de Preço'),
      opt('Others', 'Outros'),
    ],
    createdAt: T0,
    updatedAt: T0,
  },
  {
    id: 'prop-deal-won-reason',
    objectType: 'DEAL',
    name: 'deal_won_reason',
    label: 'Motivo do ganho',
    fieldType: 'ENUMERATION',
    group: 'Fechamento',
    description: 'Motivo do ganho do negócio (lista do HubSpot). O detalhe vai em "Descrição motivo ganho".',
    system: true,
    options: [
      opt('Price', 'Preço'),
      opt('Lead Time', 'Prazo de Entrega'),
      opt('Changing Supplier', 'Troca de Fornecedor'),
      opt('Better Technology', 'Melhor Tecnologia'),
      opt('Agilidade', 'Agilidade'),
    ],
    createdAt: T0,
    updatedAt: T0,
  },
  {
    id: 'prop-deal-solucao',
    objectType: 'DEAL',
    name: 'solucao',
    label: 'Solução',
    fieldType: 'ENUMERATION',
    group: 'Informações do negócio',
    system: true,
    aliases: ['solutionTag', 'solução'],
    options: [
      opt('AWS', 'AWS'),
      opt('Cisco', 'Locação de Switch'),
      opt('Locação de Roteadores', 'Locação de Roteador'),
      opt('Locação de Servidores', 'Locação de Servidor'),
      opt('Locação de Notebooks', 'Locação de Notebook'),
      opt('Locação de Cisco Outros', 'Locação de Access Point'),
      opt('Locação de Firewall', 'Locação de Firewall'),
      opt('Locação de Telefonia', 'Locação de Telefonia'),
      opt('Venda de Equipamentos Seminovos (Com 1 Ano de Garantia)', 'Venda de Equipamentos Seminovos'),
      opt('Smartnet', 'Smartnet'),
      opt('Juniper', 'Licenças'),
      opt('Licitacão', 'Licitacão'),
      opt('Garantia Outros Fabricantes', 'Garantia de Outros Fabricantes'),
      opt('Serviços', 'Professional Services'),
      opt('Spare Parts', 'Spare Parts'),
      opt('Venda de Produtos', 'Venda de Produtos'),
      opt('Venda de Switches', 'Venda de Switches'),
      opt('Venda de Equipamentos Novos', 'Venda de Equipamentos Novos'),
      opt('Outros', 'Outros'),
    ],
    createdAt: T0,
    updatedAt: T0,
  },
  {
    id: 'prop-deal-canal-aquisicao',
    objectType: 'DEAL',
    name: 'canal_de_aquisicao',
    label: 'Canal de Aquisição',
    fieldType: 'ENUMERATION',
    group: 'Informações do negócio',
    system: true,
    aliases: ['acquisitionChannel', 'canal_aquisicao'],
    options: [
      opt('Inbound - Site', 'Formulário Site'),
      opt('Inbound - Indicação', 'Google'),
      opt('Indicação', 'Indicacao'),
      opt('Inbound - Outros', 'Inbound - Outros'),
      opt('Outbound - Base antiga', 'Outbound - Base antiga'),
      opt('Outbound - Listas', 'Prospeccao'),
      opt('Outbound - Outros', 'Linkedin'),
      opt('Lista Parceiros Cisco', 'Instagram/Facebook'),
      opt('Medias Sociais', 'Media Sociais'),
      opt('Remarketing', 'Ads Outros'),
      opt('Cliente Recorrente', 'Cliente Recorrente'),
    ],
    createdAt: T0,
    updatedAt: T0,
  },
];

const norm = (s: string) =>
  String(s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .trim()
    .toLowerCase();

/** Junta as definições de fábrica com as gravadas (a gravada vence, mas nome/tipo de fábrica ficam). */
export function mergePropertyDefinitions(stored: CrmPropertyDefinition[] | undefined): CrmPropertyDefinition[] {
  const out: CrmPropertyDefinition[] = [];
  const byKey = new Map((stored || []).map((d) => [`${d.objectType}:${d.name}`, d] as const));
  for (const sys of HUBSPOT_SYSTEM_PROPERTIES) {
    const s = byKey.get(`${sys.objectType}:${sys.name}`);
    out.push(s ? { ...sys, ...s, id: sys.id, name: sys.name, fieldType: sys.fieldType, objectType: sys.objectType, system: true, aliases: sys.aliases } : sys);
    byKey.delete(`${sys.objectType}:${sys.name}`);
  }
  for (const d of byKey.values()) out.push({ ...d, system: false });
  return out;
}

/** Valor interno da opção a partir do valor ou do rótulo (sem acento/caixa). null = não é opção. */
export function resolveOptionValue(def: CrmPropertyDefinition, raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim();
  if (!s) return null;
  const opts = def.options || [];
  const exact = opts.find((o) => o.value === s);
  if (exact) return exact.value;
  const n = norm(s);
  const hit = opts.find((o) => norm(o.value) === n || norm(o.label) === n);
  return hit ? hit.value : null;
}

/** Rótulo para exibir (valores múltiplos do HubSpot separados por ";"). Sem opção => o próprio texto. */
export function optionLabel(def: CrmPropertyDefinition | undefined, raw: unknown): string {
  if (raw === null || raw === undefined || raw === '') return '';
  const s = String(raw);
  if (!def || def.fieldType !== 'ENUMERATION') return s;
  return s
    .split(';')
    .map((part) => {
      const v = resolveOptionValue(def, part);
      return v ? def.options!.find((o) => o.value === v)!.label : part.trim();
    })
    .filter(Boolean)
    .join(', ');
}

const NAME_RE = /^[a-z][a-z0-9_]{1,59}$/;
const FIELD_TYPES: CrmPropertyFieldType[] = ['ENUMERATION', 'TEXT', 'TEXTAREA', 'NUMBER', 'DATE', 'BOOLEAN'];
const OBJECT_TYPES: CrmPropertyObjectType[] = ['DEAL', 'CONTACT', 'COMPANY'];
/** Campos nativos do registro: não podem virar propriedade personalizada com o mesmo nome. */
const RESERVED = new Set(['id', 'title', 'value', 'status', 'stageid', 'pipelineid', 'ownerid', 'email', 'name', 'firstname', 'lastname', 'companyid', 'contactid', 'createdat', 'updatedat']);

export type PropertyValidation = { ok: true; def: Omit<CrmPropertyDefinition, 'id' | 'createdAt' | 'updatedAt'> } | { ok: false; error: string };

function cleanOptions(raw: unknown): CrmPropertyOption[] | string {
  if (!Array.isArray(raw)) return 'Informe as opções da lista.';
  const out: CrmPropertyOption[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const o = (typeof item === 'string' ? { value: item, label: item } : item || {}) as Record<string, unknown>;
    const label = String(o.label ?? o.value ?? '').trim().slice(0, 120);
    const value = String(o.value ?? o.label ?? '').trim().slice(0, 160);
    if (!label || !value) return 'Toda opção precisa de rótulo.';
    if (seen.has(value)) return `Opção repetida: ${label}.`;
    seen.add(value);
    out.push({ value, label, ...(o.hidden === true ? { hidden: true } : {}) });
  }
  if (out.length === 0) return 'A lista precisa de pelo menos uma opção.';
  if (out.length > 300) return 'Máximo de 300 opções.';
  return out;
}

/** Valida o corpo de criação/edição. Em edição de propriedade de fábrica, só rótulo/descrição/opções/grupo mudam. */
export function validatePropertyInput(body: Record<string, unknown>, existing?: CrmPropertyDefinition): PropertyValidation {
  const objectType = (existing?.objectType || String(body.objectType || '').toUpperCase()) as CrmPropertyObjectType;
  if (!OBJECT_TYPES.includes(objectType)) return { ok: false, error: 'Objeto inválido (DEAL, CONTACT ou COMPANY).' };
  const name = existing?.name || String(body.name || '').trim();
  if (!NAME_RE.test(name)) return { ok: false, error: 'Nome interno inválido: use letras minúsculas, números e _ (ex.: segmento_cliente).' };
  if (!existing && RESERVED.has(name.replace(/_/g, ''))) return { ok: false, error: 'Esse nome interno é de um campo nativo.' };
  const fieldType = (existing?.system ? existing.fieldType : String(body.fieldType || existing?.fieldType || '').toUpperCase()) as CrmPropertyFieldType;
  if (!FIELD_TYPES.includes(fieldType)) return { ok: false, error: 'Tipo inválido.' };
  const label = String(body.label ?? existing?.label ?? '').trim().slice(0, 120);
  if (!label) return { ok: false, error: 'Informe o rótulo da propriedade.' };
  let options: CrmPropertyOption[] | undefined;
  if (fieldType === 'ENUMERATION') {
    const o = cleanOptions(body.options !== undefined ? body.options : existing?.options);
    if (typeof o === 'string') return { ok: false, error: o };
    if (existing?.system) {
      // Opções de fábrica (valores do HubSpot) não podem sumir: só ocultar.
      const kept = new Set(o.map((x) => x.value));
      const missing = (existing.options || []).filter((x) => !kept.has(x.value));
      if (missing.length) return { ok: false, error: `As opções do HubSpot não podem ser excluídas, só ocultadas: ${missing.map((m) => m.label).join(', ')}.` };
    }
    options = o;
  }
  return {
    ok: true,
    def: {
      objectType,
      name,
      label,
      fieldType,
      options,
      group: String(body.group ?? existing?.group ?? '').trim().slice(0, 80) || undefined,
      description: String(body.description ?? existing?.description ?? '').trim().slice(0, 500) || undefined,
      system: existing?.system || false,
      archived: body.archived === undefined ? existing?.archived : body.archived === true,
    },
  };
}

/**
 * Normaliza as propriedades de lista de um registro antes de gravar: rótulo => valor interno.
 * Só valida o que mudou (dados antigos do HubSpot fora da lista continuam aceitos).
 */
export function normalizeEnumCustomProperties(
  defs: CrmPropertyDefinition[],
  objectType: CrmPropertyObjectType,
  incoming: Record<string, unknown> | undefined,
  existing: Record<string, unknown> | undefined
): { ok: true; customProperties: Record<string, unknown> | undefined } | { ok: false; error: string } {
  if (!incoming || typeof incoming !== 'object') return { ok: true, customProperties: incoming };
  const out = { ...incoming };
  for (const def of defs) {
    if (def.objectType !== objectType || def.fieldType !== 'ENUMERATION') continue;
    if (!(def.name in out)) continue;
    const v = out[def.name];
    if (v === null || v === undefined || v === '') continue;
    if (existing && existing[def.name] === v) continue;
    const parts = String(v).split(';').map((p) => p.trim()).filter(Boolean);
    const resolved = parts.map((p) => resolveOptionValue(def, p));
    const bad = parts.filter((_, i) => resolved[i] === null);
    if (bad.length) return { ok: false, error: `Valor inválido para ${def.label}: ${bad.join(', ')}.` };
    out[def.name] = resolved.join(';');
  }
  return { ok: true, customProperties: out };
}

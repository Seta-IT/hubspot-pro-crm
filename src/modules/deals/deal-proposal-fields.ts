/**
 * "Número da Proposta" e "Link da Proposta" do negócio são EDITÁVEIS pelo usuário
 * (decisão do Marcéllo em 14/12: "so leitura? deve ser editavel"), com validação no servidor.
 * Helpers puros (sem repositório) usados pelo router em POST/PATCH/PUT /api/deals e pelo
 * repositório no journal do navegador (upsertedDeals).
 *
 * Proteções mantidas da revisão do CISO (14/12):
 * - o vínculo com a proposta (proposalId no topo e em customProperties) não é alterado pelo
 *   usuário num negócio existente; comparação de chaves normalizada (NFKC, invisíveis, espaços,
 *   maiúsculas);
 * - customProperties que não é objeto é descartado (não apaga o gravado);
 * - grafias alternativas (maiúsculas, espaços, invisíveis) das chaves de número/link são descartadas;
 * - link gravado pelo usuário: só http/https (javascript:, data:, vbscript:, //, caminho interno
 *   novo etc. são recusados); número: tamanho e caracteres limitados.
 */

/** Grafias do número da proposta no negócio. */
export const DEAL_PROPOSAL_NUMBER_KEYS: readonly string[] = Object.freeze([
  'proposalNumber',
  'proposalCode',
  'numero_da_proposta',
  'numero_proposta',
]);

/** Grafias do link da proposta no negócio. */
export const DEAL_PROPOSAL_LINK_FIELD_KEYS: readonly string[] = Object.freeze([
  'link_da_proposta',
  'proposalLink',
  'link_proposta',
]);

/** Todas as grafias (HubSpot, legado e atuais) desses dois campos no negócio. */
export const DEAL_PROPOSAL_DERIVED_KEYS: readonly string[] = Object.freeze([
  ...DEAL_PROPOSAL_NUMBER_KEYS,
  ...DEAL_PROPOSAL_LINK_FIELD_KEYS,
]);

/** Vínculo com a proposta: define número/link exibidos quando não há valor gravado. */
export const DEAL_PROPOSAL_LINK_KEYS: readonly string[] = Object.freeze(['proposalId']);

export const DEAL_PROPOSAL_NUMBER_MAX = 64;
export const DEAL_PROPOSAL_LINK_MAX = 2048;

function normalizeKey(key: string): string {
  return key
    .normalize('NFKC')
    .replace(/[\u200B-\u200D\u2060\uFEFF]/g, '')
    .trim()
    .toLowerCase();
}

const DERIVED_NORM = new Set(DEAL_PROPOSAL_DERIVED_KEYS.map(normalizeKey));
const NUMBER_EXACT = new Set(DEAL_PROPOSAL_NUMBER_KEYS);
const LINK_FIELD_EXACT = new Set(DEAL_PROPOSAL_LINK_FIELD_KEYS);
const LINK_NORM = new Set(DEAL_PROPOSAL_LINK_KEYS.map(normalizeKey));

export function isDealProposalDerivedKey(key: string): boolean {
  return DERIVED_NORM.has(normalizeKey(key));
}

function isLinkKey(key: string): boolean {
  return LINK_NORM.has(normalizeKey(key));
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

export interface ProposalFieldCheck {
  ok: boolean;
  /** Valor normalizado a gravar (string; '' limpa o campo). */
  value?: string;
  error?: string;
}

/**
 * Número da Proposta: texto (ou número) de até 64 caracteres, começando por letra/dígito e só com
 * letras, dígitos, espaço e . _ / -. Vazio/null limpa o campo.
 */
export function validateDealProposalNumber(raw: unknown): ProposalFieldCheck {
  if (raw === null || raw === undefined) return { ok: true, value: '' };
  if (typeof raw !== 'string' && typeof raw !== 'number') return { ok: false, error: 'Número da Proposta inválido.' };
  const s = String(raw).trim();
  if (!s) return { ok: true, value: '' };
  if (s.length > DEAL_PROPOSAL_NUMBER_MAX) {
    return { ok: false, error: `Número da Proposta deve ter até ${DEAL_PROPOSAL_NUMBER_MAX} caracteres.` };
  }
  // CISO 14/12: só ASCII (o requisito é [A-Za-z0-9 ._/-]); \p{L}/\p{N} aceitavam letras/dígitos Unicode.
  if (!/^[A-Za-z0-9][A-Za-z0-9 ._\/-]*$/.test(s)) {
    return { ok: false, error: 'Número da Proposta aceita só letras, números, espaço e . _ / -.' };
  }
  return { ok: true, value: s };
}

/**
 * Link da Proposta gravado pelo usuário: só URL absoluta http:// ou https://, sem usuário/senha,
 * sem espaços, barras invertidas ou caracteres de controle, até 2048 caracteres. Vazio/null limpa.
 */
export function validateDealProposalLink(raw: unknown): ProposalFieldCheck {
  if (raw === null || raw === undefined) return { ok: true, value: '' };
  if (typeof raw !== 'string') return { ok: false, error: 'Link da Proposta inválido.' };
  const s = raw.trim();
  if (!s) return { ok: true, value: '' };
  const bad = { ok: false, error: 'Link da Proposta deve ser um endereço http:// ou https:// válido.' };
  if (s.length > DEAL_PROPOSAL_LINK_MAX) return bad;
  // CISO 14/12: além de controles/espaços/barra invertida, recusa controles C1 e caracteres de formatação
  // invisíveis (bidi U+202A-202E/2066-2069, U+200B-200F, U+FEFF), que permitem disfarçar o destino exibido.
  if (/[\u0000-\u001F\u007F-\u009F\s\\]/u.test(s) || /\p{Cf}/u.test(s)) return bad;
  if (!/^https?:\/\//i.test(s)) return bad;
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return bad;
    if (!u.hostname) return bad;
    if (u.username || u.password) return bad;
    return { ok: true, value: s };
  } catch {
    return bad;
  }
}

export interface SanitizedDealWrite {
  /** Corpo seguro para o repositório. */
  body: Record<string, unknown>;
  /** Campos que o usuário tentou gravar e foram ignorados (vazio quando nada mudaria). */
  ignored: string[];
  /** Preenchido quando número/link da proposta enviados são inválidos: a rota responde 400. */
  error?: string;
  code?: 'DEAL_PROPOSAL_NUMBER_INVALID' | 'DEAL_PROPOSAL_LINK_INVALID';
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

type FieldKind = 'number' | 'link' | 'alias' | null;

/** Classifica a chave: grafia exata editável, grafia alternativa (descartada) ou outra. */
function classify(k: string): FieldKind {
  if (NUMBER_EXACT.has(k)) return 'number';
  if (LINK_FIELD_EXACT.has(k)) return 'link';
  if (isDealProposalDerivedKey(k)) return 'alias';
  return null;
}

function checkField(kind: 'number' | 'link', v: unknown): ProposalFieldCheck {
  return kind === 'number' ? validateDealProposalNumber(v) : validateDealProposalLink(v);
}

/**
 * Prepara o corpo de POST/PATCH/PUT /api/deals:
 * - número/link da proposta nas grafias exatas são aceitos se válidos (senão `error`, 400 na rota);
 *   reenviar o mesmo valor já gravado (a tela pode mandar o objeto inteiro) nunca é recusado,
 *   mesmo que seja um caminho interno legado;
 * - grafias alternativas de número/link são descartadas;
 * - num negócio existente (`existing`), o vínculo proposalId é preservado.
 */
export function sanitizeDealWriteBody(
  body: Record<string, unknown> | null | undefined,
  existing?: ({ customProperties?: unknown } & object) | null
): SanitizedDealWrite {
  const src: Record<string, unknown> = isPlainObject(body) ? body : {};
  const out: Record<string, unknown> = { ...src };
  const ignored: string[] = [];
  const existingCp = existing && isPlainObject(existing.customProperties) ? (existing.customProperties as Record<string, unknown>) : {};
  const isUpdate = Boolean(existing);
  let failure: Pick<SanitizedDealWrite, 'error' | 'code'> | null = null;

  const handle = (k: string, v: unknown, cur: unknown, label: string, set: (nv: string) => void, drop: () => void) => {
    const kind = classify(k);
    if (!kind) return false;
    if (kind === 'alias') {
      drop();
      if (!isUpdate || !sameValue(cur, v)) ignored.push(label);
      return true;
    }
    if (isUpdate && sameValue(cur, v)) {
      set(v as string);
      return true;
    }
    const c = checkField(kind, v);
    if (!c.ok) {
      if (!failure) failure = { error: c.error, code: kind === 'number' ? 'DEAL_PROPOSAL_NUMBER_INVALID' : 'DEAL_PROPOSAL_LINK_INVALID' };
      return true;
    }
    set(c.value as string);
    return true;
  };

  const exTop = existing ? (existing as unknown as Record<string, unknown>) : {};
  for (const k of Object.keys(src)) {
    if (k === 'customProperties') continue;
    if (isLinkKey(k)) {
      // CISO 14/12: o vínculo proposalId é do servidor também na CRIAÇÃO (POST /api/deals):
      // antes o cliente podia criar um negócio já vinculado a uma proposta (proposal.dealId vazio).
      delete out[k];
      if (!isUpdate || !sameValue(exTop[k], src[k])) ignored.push(k);
      continue;
    }
    handle(k, src[k], exTop[k], k, (nv) => { out[k] = nv; }, () => { delete out[k]; });
  }
  // Topo: preserva o vínculo gravado no topo (updateDeal faz spread do patch).
  if (isUpdate && existing) {
    for (const k of Object.keys(exTop)) {
      if (isLinkKey(k) && exTop[k] !== undefined) out[k] = exTop[k];
    }
  }

  if ('customProperties' in src) {
    if (!isPlainObject(src.customProperties)) {
      // null/string/array apagaria customProperties inteiro (inclusive número/link/vínculo).
      delete out.customProperties;
      ignored.push('customProperties');
    } else {
      const incoming = src.customProperties;
      const cp: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(incoming)) {
        if (isLinkKey(k)) {
          const had = Object.keys(existingCp).find((e) => normalizeKey(e) === normalizeKey(k));
          if (!isUpdate || !sameValue(had === undefined ? undefined : existingCp[had], v)) ignored.push(`customProperties.${k}`);
          continue;
        }
        const handled = handle(
          k, v, existingCp[k], `customProperties.${k}`,
          (nv) => { cp[k] = nv; },
          () => undefined
        );
        if (!handled) cp[k] = v;
      }
      // Vínculo e grafias alternativas: só o que o servidor já guarda.
      for (const [k, v] of Object.entries(existingCp)) {
        if ((isLinkKey(k) || classify(k) === 'alias') && v !== undefined && !(k in cp)) cp[k] = v;
      }
      out.customProperties = cp;
    }
  }

  const res: SanitizedDealWrite = { body: out, ignored };
  if (failure) Object.assign(res, failure);
  return res;
}

/**
 * Journal do navegador (upsertedDeals): número/link da proposta podem ser editados quando válidos;
 * valor inválido é descartado e o gravado é mantido (o journal não responde 400). O vínculo
 * (proposalId) de um negócio existente nunca muda; negócio novo pelo journal nasce sem vínculo.
 */
export function sanitizeJournalDeal<T extends Record<string, unknown>>(
  incoming: T,
  existing?: (Record<string, unknown> & { customProperties?: Record<string, unknown> | null }) | null
): T {
  const out: Record<string, unknown> = { ...incoming };
  const isExisting = Boolean(existing);
  const ex = (existing || {}) as Record<string, unknown>;

  const applyKey = (target: Record<string, unknown>, k: string, v: unknown, cur: unknown, hadCur: boolean) => {
    const kind = classify(k);
    if (kind === 'alias') {
      if (hadCur) target[k] = cur;
      else delete target[k];
      return true;
    }
    if (!kind) return false;
    if (isExisting && sameValue(cur, v)) {
      target[k] = v;
      return true;
    }
    const c = checkField(kind, v);
    if (c.ok) target[k] = c.value;
    else if (hadCur) target[k] = cur;
    else delete target[k];
    return true;
  };

  for (const k of Object.keys(out)) {
    if (k === 'customProperties') continue;
    if (isLinkKey(k)) {
      delete out[k];
      continue;
    }
    applyKey(out, k, out[k], ex[k], k in ex && ex[k] !== undefined);
  }
  if (isExisting) {
    for (const k of Object.keys(ex)) {
      if (isLinkKey(k) && ex[k] !== undefined) out[k] = ex[k];
      if (classify(k) && ex[k] !== undefined && !(k in incoming)) out[k] = ex[k];
    }
  }
  const existingCp = isExisting && existing && isPlainObject(existing.customProperties) ? existing.customProperties : {};
  if ('customProperties' in out) {
    const base = isPlainObject(out.customProperties) ? out.customProperties : null;
    if (!base) {
      // null/string/array nunca substitui o customProperties gravado.
      delete out.customProperties;
    } else {
      const cp: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(base)) {
        if (isLinkKey(k)) continue;
        if (!applyKey(cp, k, v, (existingCp as Record<string, unknown>)[k], k in (existingCp as Record<string, unknown>))) cp[k] = v;
      }
      for (const [k, v] of Object.entries(existingCp as Record<string, unknown>)) {
        if (isLinkKey(k) && v !== undefined) cp[k] = v;
        // Número/link omitidos pelo journal não são apagados (limpar = mandar '').
        if (classify(k) && v !== undefined && !(k in base)) cp[k] = v;
      }
      out.customProperties = cp;
    }
  }
  return out as T;
}

/**
 * Link da Proposta exibido: caminho interno ("/..."), https ou http (http passou a ser aceito na
 * edição em 14/12). Bloqueia javascript:, data:, protocol-relative ("//"), barras invertidas e
 * caracteres de controle.
 */
export function safeDealProposalHref(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s || s.length > 2048) return null;
  if (/[\u0000-\u001F\u007F-\u009F\s\\]/u.test(s) || /\p{Cf}/u.test(s)) return null;
  if (s.startsWith('/')) {
    if (s.startsWith('//')) return null;
    return s;
  }
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    if (u.username || u.password) return null;
    return u.toString();
  } catch {
    return null;
  }
}

export interface DealPlacementCheck {
  ok: boolean;
  error?: string;
  code?: 'DEAL_PIPELINE_INVALID' | 'DEAL_STAGE_INVALID';
}

/**
 * CISO 14/12 (CSR-9): POST/PATCH/PUT /api/deals só aceitam pipeline existente e etapa que pertença
 * ao pipeline resultante. Antes, pipeline/etapa inexistente ou etapa de outro pipeline eram gravados.
 * Campo ausente, null ou '' = não informado (mantém o comportamento anterior de padrão).
 */
export function checkDealPlacement(
  pipelines: ReadonlyArray<{ id: string; stages?: ReadonlyArray<{ id: string }> | null }>,
  body: Record<string, unknown> | null | undefined,
  existing?: { pipelineId?: string | null; stageId?: string | null } | null
): DealPlacementCheck {
  const b = isPlainObject(body) ? body : {};
  const given = (v: unknown) => v !== undefined && v !== null && !(typeof v === 'string' && v.trim() === '');
  const hasPipe = given(b.pipelineId);
  const hasStage = given(b.stageId);
  if (!hasPipe && !hasStage) return { ok: true };
  const list = Array.isArray(pipelines) ? pipelines : [];
  let pipeId: string | null = null;
  if (hasPipe) {
    if (typeof b.pipelineId !== 'string' || !list.some((p) => p.id === b.pipelineId)) {
      return { ok: false, error: 'Pipeline inválido.', code: 'DEAL_PIPELINE_INVALID' };
    }
    pipeId = b.pipelineId;
  }
  if (hasStage) {
    if (typeof b.stageId !== 'string') return { ok: false, error: 'Etapa inválida.', code: 'DEAL_STAGE_INVALID' };
    const stageId = b.stageId;
    if (pipeId) {
      const pipe = list.find((p) => p.id === pipeId);
      if (!pipe?.stages?.some((st: { id: string }) => st.id === stageId)) {
        return { ok: false, error: 'A etapa não pertence ao pipeline informado.', code: 'DEAL_STAGE_INVALID' };
      }
      return { ok: true };
    }
    if (existing) {
      const cur = list.find((p) => p.id === existing.pipelineId);
      if (cur) {
        if (!cur.stages?.some((st: { id: string }) => st.id === stageId)) {
          return { ok: false, error: 'A etapa não pertence ao pipeline do negócio.', code: 'DEAL_STAGE_INVALID' };
        }
        return { ok: true };
      }
      if (!list.some((p) => p.stages?.some((st: { id: string }) => st.id === stageId))) {
        return { ok: false, error: 'Etapa inválida.', code: 'DEAL_STAGE_INVALID' };
      }
      return { ok: true };
    }
    if (!list.some((p) => p.stages?.some((st: { id: string }) => st.id === stageId))) {
      return { ok: false, error: 'Etapa inválida.', code: 'DEAL_STAGE_INVALID' };
    }
    return { ok: true };
  }
  if (existing && pipeId && pipeId !== existing.pipelineId) {
    const pipe = list.find((p) => p.id === pipeId);
    if (existing.stageId && !pipe?.stages?.some((st: { id: string }) => st.id === existing.stageId)) {
      return { ok: false, error: 'Informe uma etapa do novo pipeline.', code: 'DEAL_STAGE_INVALID' };
    }
  }
  return { ok: true };
}

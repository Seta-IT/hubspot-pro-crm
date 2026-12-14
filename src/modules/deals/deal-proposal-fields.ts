/**
 * "Número da Proposta" e "Link da Proposta" do negócio são somente leitura:
 * só o vínculo com a proposta do ERP os preenche (nunca o usuário, por tela ou por API).
 * Helpers puros (sem repositório) usados pelo router em POST/PATCH/PUT /api/deals e pelo
 * repositório no journal do navegador (upsertedDeals).
 *
 * CISO 14/12: além das 7 grafias, o vínculo (proposalId no topo e em customProperties) também
 * não é alterado pelo usuário num negócio existente, porque o link exibido cai na proposta
 * vinculada quando não há link gravado. Comparação de chaves normalizada (NFKC, invisíveis,
 * espaços, maiúsculas). customProperties que não é objeto é descartado (não apaga o gravado).
 */

/** Todas as grafias (HubSpot, legado e atuais) desses dois campos no negócio. */
export const DEAL_PROPOSAL_DERIVED_KEYS: readonly string[] = Object.freeze([
  'proposalNumber',
  'proposalCode',
  'numero_da_proposta',
  'numero_proposta',
  'link_da_proposta',
  'proposalLink',
  'link_proposta',
]);

/** Vínculo com a proposta: define número/link exibidos quando não há valor gravado. */
export const DEAL_PROPOSAL_LINK_KEYS: readonly string[] = Object.freeze(['proposalId']);

function normalizeKey(key: string): string {
  return key
    .normalize('NFKC')
    .replace(/[\u200B-\u200D\u2060\uFEFF]/g, '')
    .trim()
    .toLowerCase();
}

const DERIVED_NORM = new Set(DEAL_PROPOSAL_DERIVED_KEYS.map(normalizeKey));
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

export interface SanitizedDealWrite {
  /** Corpo seguro para o repositório. */
  body: Record<string, unknown>;
  /** Campos que o usuário tentou gravar e foram ignorados (vazio quando nada mudaria). */
  ignored: string[];
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Remove os campos derivados da proposta vindos do usuário.
 * - Chaves no topo do corpo e dentro de `customProperties` são descartadas.
 * - Como `updateDeal` substitui `customProperties` por inteiro, os valores que o servidor já tem
 *   (gravados pelo vínculo com a proposta ou importados) são preservados.
 * - Reenviar o mesmo valor que já existe (a tela manda o objeto inteiro) não conta como tentativa.
 * - Num negócio existente (`existing`), o vínculo proposalId também é preservado.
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
  const locked = (k: string) => isDealProposalDerivedKey(k) || (isUpdate && isLinkKey(k));

  for (const k of Object.keys(out)) {
    if (k === 'customProperties') continue;
    if (locked(k)) {
      delete out[k];
      const cur = existing ? (existing as unknown as Record<string, unknown>)[k] : undefined;
      if (!isUpdate || !sameValue(cur, src[k])) ignored.push(k);
    }
  }
  // Topo: preserva o vínculo gravado no topo (updateDeal faz spread do patch).
  if (isUpdate && existing) {
    const ex = existing as unknown as Record<string, unknown>;
    for (const k of Object.keys(ex)) {
      if (isLinkKey(k) && ex[k] !== undefined) out[k] = ex[k];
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
        if (locked(k)) {
          const had = Object.keys(existingCp).find((e) => normalizeKey(e) === normalizeKey(k));
          if (!isUpdate || !sameValue(had === undefined ? undefined : existingCp[had], v)) ignored.push(`customProperties.${k}`);
          continue;
        }
        cp[k] = v;
      }
      // Só o que o servidor já guarda (ou nada, na criação), com a grafia original.
      for (const [k, v] of Object.entries(existingCp)) {
        if ((isDealProposalDerivedKey(k) || isLinkKey(k)) && v !== undefined) cp[k] = v;
      }
      out.customProperties = cp;
    }
  }

  return { body: out, ignored };
}

/**
 * Journal do navegador (upsertedDeals): o registro nunca define número/link da proposta nem troca
 * o vínculo de um negócio existente. Negócio novo pelo journal nasce sem número/link/vínculo
 * (quem vincula é o servidor, pelo fluxo da proposta).
 */
export function sanitizeJournalDeal<T extends Record<string, unknown>>(
  incoming: T,
  existing?: (Record<string, unknown> & { customProperties?: Record<string, unknown> | null }) | null
): T {
  const out: Record<string, unknown> = { ...incoming };
  const isExisting = Boolean(existing);
  const locked = (k: string) => isDealProposalDerivedKey(k) || isLinkKey(k);
  for (const k of Object.keys(out)) {
    if (k !== 'customProperties' && locked(k)) delete out[k];
  }
  if (isExisting && existing) {
    const ex = existing as unknown as Record<string, unknown>;
    for (const k of Object.keys(ex)) {
      if (isLinkKey(k) && ex[k] !== undefined) out[k] = ex[k];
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
        if (!locked(k)) cp[k] = v;
      }
      for (const [k, v] of Object.entries(existingCp as Record<string, unknown>)) {
        if (locked(k) && v !== undefined) cp[k] = v;
      }
      out.customProperties = cp;
    }
  }
  return out as T;
}

/**
 * Link da Proposta exibido: só caminho interno ("/...") ou https. Bloqueia javascript:, data:,
 * http, protocol-relative ("//"), barras invertidas e caracteres de controle.
 */
export function safeDealProposalHref(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s || s.length > 2048) return null;
  if (/[\u0000-\u001F\u007F\s\\]/.test(s)) return null;
  if (s.startsWith('/')) {
    if (s.startsWith('//')) return null;
    return s;
  }
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:') return null;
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

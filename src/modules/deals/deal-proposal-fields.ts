/**
 * "Número da Proposta" e "Link da Proposta" do negócio são somente leitura:
 * só o vínculo com a proposta do ERP os preenche (nunca o usuário, por tela ou por API).
 * Helpers puros (sem repositório) usados pelo router em POST/PATCH/PUT /api/deals.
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

const DERIVED = new Set(DEAL_PROPOSAL_DERIVED_KEYS);

export function isDealProposalDerivedKey(key: string): boolean {
  return DERIVED.has(key);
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

/**
 * Remove os campos derivados da proposta vindos do usuário.
 * - Chaves no topo do corpo e dentro de `customProperties` são descartadas.
 * - Como `updateDeal` substitui `customProperties` por inteiro, os valores que o servidor já tem
 *   (gravados pelo vínculo com a proposta ou importados) são preservados.
 * - Reenviar o mesmo valor que já existe (a tela manda o objeto inteiro) não conta como tentativa.
 */
export function sanitizeDealWriteBody(
  body: Record<string, unknown> | null | undefined,
  existing?: { customProperties?: Record<string, unknown> | null } | null
): SanitizedDealWrite {
  const src: Record<string, unknown> = isPlainObject(body) ? body : {};
  const out: Record<string, unknown> = { ...src };
  const ignored: string[] = [];
  const existingCp = isPlainObject(existing?.customProperties) ? (existing!.customProperties as Record<string, unknown>) : {};

  for (const k of DEAL_PROPOSAL_DERIVED_KEYS) {
    if (k in out) {
      delete out[k];
      ignored.push(k);
    }
  }

  if ('customProperties' in src && isPlainObject(src.customProperties)) {
    const incoming = src.customProperties;
    const cp: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(incoming)) {
      if (DERIVED.has(k)) {
        if (!existing || JSON.stringify(existingCp[k]) !== JSON.stringify(v)) ignored.push(`customProperties.${k}`);
        continue;
      }
      cp[k] = v;
    }
    // Só o que o servidor já guarda (ou nada, na criação).
    for (const k of DEAL_PROPOSAL_DERIVED_KEYS) {
      if (existingCp[k] !== undefined) cp[k] = existingCp[k];
    }
    out.customProperties = cp;
  }

  return { body: out, ignored };
}

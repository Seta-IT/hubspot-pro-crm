// ============================================================================
// STI-hub — Busca de endereço por CEP (ViaCEP), para preencher logradouro,
// bairro, cidade, UF e código IBGE. Não preenche número nem complemento.
// ============================================================================

export type CepAddressFields = {
  street: string;
  district: string;
  city: string;
  uf: string;
  cityIbge: string;
};

export type CepLookupResult = CepAddressFields;

const CEP_FIELD_KEYS: (keyof CepAddressFields)[] = ['street', 'district', 'city', 'uf', 'cityIbge'];

export function digitsCep(raw: unknown): string {
  return String(raw ?? '').replace(/\D/g, '').slice(0, 8);
}

/**
 * Preenche só campos vazios ou que ainda têm o valor da busca anterior,
 * para não apagar o que o usuário digitou.
 */
export function applyCepLookup(
  current: CepAddressFields,
  result: CepLookupResult,
  lastAuto: Partial<CepAddressFields> = {}
): { next: CepAddressFields; lastAuto: Partial<CepAddressFields> } {
  const next: CepAddressFields = { ...current };
  const auto: Partial<CepAddressFields> = {};
  for (const key of CEP_FIELD_KEYS) {
    const incoming = String(result[key] ?? '').trim();
    if (!incoming) continue;
    const cur = String(current[key] ?? '').trim();
    const prev = String(lastAuto[key] ?? '').trim();
    if (!cur || cur === prev) {
      next[key] = incoming;
      auto[key] = incoming;
    }
  }
  return { next, lastAuto: auto };
}

export async function fetchCepFromViaCep(
  rawCep: string,
  fetchImpl: typeof fetch = fetch
): Promise<CepLookupResult | null> {
  const clean = digitsCep(rawCep);
  if (clean.length !== 8) return null;
  const res = await fetchImpl(`https://viacep.com.br/ws/${clean}/json/`);
  if (!res.ok) return null;
  const body = (await res.json()) as Record<string, unknown> | null;
  if (!body || body.erro) return null;
  return {
    street: String(body.logradouro ?? '').trim(),
    district: String(body.bairro ?? '').trim(),
    city: String(body.localidade ?? '').trim(),
    uf: String(body.uf ?? '').trim().toUpperCase(),
    cityIbge: String(body.ibge ?? '').replace(/\D/g, '').slice(0, 7),
  };
}

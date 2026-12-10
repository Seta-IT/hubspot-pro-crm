// ============================================================================
// STI-hub — CISO 10/12/2026: escritas de sessao so do proprio site (anti-CSRF).
// Edge-safe. Caminhos EXATOS (sem prefixo amplo). O cookie de sessao e SameSite=Lax; esta
// checagem fecha tambem o caso "same-site" (outro subdominio de setatelecom.com.br).
// Regra: metodo de escrita + Sec-Fetch-Site "cross-site" ou "same-site" => 403. Header ausente
// (cliente que nao e navegador) nao e bloqueado aqui: quem nao tem o cookie cai no 401 normal.
// ============================================================================

/** Escritas de sessao novas do lote 1012: caminho exato (caixa e barra final normalizadas). */
const SAME_ORIGIN_WRITE_EXACT_PATHS = new Set<string>([
  '/api/me/activity-button-order',
  '/api/me/profile-preferences',
  '/api/me/preferences',
]);

const TOMBSTONE_DECIDE_RE = /^\/api\/erp\/sync\/tombstone-decisions\/[^/]+$/;

export function requiresSameOriginWrite(pathname: string, method: string): boolean {
  const m = String(method || 'GET').toUpperCase();
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return false;
  const clean = (String(pathname || '/').replace(/\/+$/, '') || '/').toLowerCase();
  return SAME_ORIGIN_WRITE_EXACT_PATHS.has(clean) || TOMBSTONE_DECIDE_RE.test(clean);
}

export function isCrossSiteFetch(secFetchSite: string | null | undefined): boolean {
  const v = String(secFetchSite || '').trim().toLowerCase();
  return v === 'cross-site' || v === 'same-site';
}

export function evaluateSameOriginWrite(input: {
  pathname: string;
  method: string;
  secFetchSite: string | null | undefined;
}): { allowed: boolean; code?: string } {
  if (requiresSameOriginWrite(input.pathname, input.method) && isCrossSiteFetch(input.secFetchSite)) {
    return { allowed: false, code: 'CROSS_SITE_WRITE_BLOCKED' };
  }
  return { allowed: true };
}

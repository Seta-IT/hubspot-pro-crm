// ============================================================================
// STI-hub — Integração Chatwoot: chamadas ao roteador COMO o vendedor logado.
// Mesmo portão do middleware (sessão MFA + módulo) e lista fixa de rotas: o painel do
// Chatwoot não alcança nada fora do que precisa.
// ============================================================================
import { evaluateStiHubRouteProtection } from '../../middleware';
import type { ApiCall } from './service';

const ID = '[A-Za-z0-9._~:-]+';
const ALLOWED: Array<{ method: 'GET' | 'POST' | 'PATCH'; path: RegExp }> = [
  { method: 'GET', path: /^\/api\/contacts$/ },
  { method: 'POST', path: /^\/api\/contacts$/ },
  { method: 'PATCH', path: new RegExp(`^/api/contacts/${ID}$`) },
  { method: 'GET', path: /^\/api\/companies$/ },
  { method: 'POST', path: /^\/api\/companies$/ },
  { method: 'GET', path: new RegExp(`^/api/companies/${ID}$`) },
  { method: 'GET', path: /^\/api\/erp\/proposals$/ },
  { method: 'GET', path: new RegExp(`^/api/erp/proposals/${ID}$`) },
  { method: 'POST', path: new RegExp(`^/api/erp/proposals/${ID}/public-link$`) },
  { method: 'POST', path: /^\/api\/timeline$/ },
  { method: 'GET', path: /^\/api\/cnpj\/lookup$/ },
];

export function isAllowedChatwootRoute(method: string, path: string): boolean {
  const pathname = String(path || '').split('?')[0];
  if (pathname.includes('..') || pathname.includes('//') || /%2e|%2f/i.test(pathname)) return false;
  return ALLOWED.some((r) => r.method === method && r.path.test(pathname));
}

export function createChatwootApiCaller(sessionToken: string, dispatch: ApiCall): ApiCall {
  return async (req) => {
    if (!isAllowedChatwootRoute(req.method, req.path)) {
      return { status: 403, body: { error: 'Rota fora do escopo do painel do Chatwoot.', code: 'CHATWOOT_ROTA_NEGADA' } };
    }
    const pathname = req.path.split('?')[0];
    const decision = evaluateStiHubRouteProtection({ pathname, method: req.method, sessionToken, enforceStrictLock: true });
    if (!decision.allowed) {
      return {
        status: decision.statusCode === 403 ? 403 : 401,
        body: { error: decision.statusCode === 403 ? 'Acesso negado pela política IAM.' : 'Sessão inválida ou expirada.', code: decision.reason },
      };
    }
    return dispatch(req);
  };
}

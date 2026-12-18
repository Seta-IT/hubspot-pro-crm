// Link interno do orcamento (appUrl do MCP): sem sessao, o /login volta para a MESMA tela com a query.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateStiHubRouteProtection, loginNextTarget } from '../src/middleware';
import { sanitizeLoginNext } from '../src/app/lib/safe-next';

describe('login preserva a query da pagina no next', () => {
  it('pagina protegida sem sessao redireciona com caminho + query', () => {
    const d = evaluateStiHubRouteProtection({ pathname: '/', search: '?tela=ERP_PROPOSALS&acao=editar&proposta=prop-1', method: 'GET', sessionToken: null });
    assert.equal(d.allowed, false);
    const next = new URL(`https://x${d.redirectTo}`).searchParams.get('next');
    assert.equal(next, '/?tela=ERP_PROPOSALS&acao=editar&proposta=prop-1');
    assert.equal(sanitizeLoginNext(next, '/'), '/?tela=ERP_PROPOSALS&acao=editar&proposta=prop-1');
  });
  it('sem query, ou query longa/estranha, fica so o caminho', () => {
    assert.equal(loginNextTarget('/', ''), '/');
    assert.equal(loginNextTarget('/', `?a=${'x'.repeat(600)}`), '/');
    assert.equal(loginNextTarget('/', '?a=b c'), '/');
    assert.equal(loginNextTarget('/erp', '?x=1'), '/erp?x=1');
  });
  it('API continua 401 sem redirect', () => {
    const d = evaluateStiHubRouteProtection({ pathname: '/api/crm/deals', search: '?a=1', method: 'GET', sessionToken: null });
    assert.equal(d.redirectTo, null);
  });
});

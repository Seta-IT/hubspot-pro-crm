// ============================================================================
// STI-hub — parecer CISO 01/12 (ciso/audit-history-rbac-0112):
//  (a) classifyRouteRequiredModule: /api/contacts, /api/timeline e /api/tasks exigem o módulo CRM
//      sem afetar ERP, Chamados, rotas públicas, cron, OAuth/API v1/MCP;
//  (b) MERGE: CNPJ e e-mail do registro unificado saem mascarados (servidor e tela);
//  (c) POST /api/tasks não devolve contato/empresa/negócio fora da carteira.
// Sem rede e sem e-mail real.
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { createInMemoryRepository } from '../src/db/repository';
import { CrmApiRouter } from '../src/api/router';
import {
  classifyRouteRequiredModule,
  evaluateStiHubRouteProtection,
  isPublicStiHubPath,
  isSelfAuthenticatedIntegrationPath,
} from '../src/middleware';
import { maskCnpjForAudit, maskEmailForAuditHistory, redactAuditEntryForDisplay } from '../src/modules/crm-audit/audit-redact';
import { presentAuditEntry } from '../src/modules/crm-audit/audit-display';
import type { CrmRecordAuditEntry } from '../src/db/types';

const HTTP = { _fromHttpBridge: '1' };

function tok(modules: { crm: boolean; erp: boolean; chamados: boolean }, roleId = 'VENDEDOR_SALES') {
  const enabledModules = [modules.crm && 'CRM', modules.erp && 'ERP', modules.chamados && 'CHAMADOS'].filter(Boolean) as string[];
  return signStiHubSessionToken({
    uid: 'u1',
    email: 'u1@setatelecom.com.br',
    name: 'U1',
    roleId,
    scope: 'PROPRIOS',
    enabledModules,
    moduleAccess: modules,
    mfaVerified: true,
    mfaMethod: 'TOTP_AUTHENTICATOR',
    iat: Date.now() - 1000,
    exp: Date.now() + 3_600_000,
  } as Parameters<typeof signStiHubSessionToken>[0]);
}

describe('CISO — classifyRouteRequiredModule (bloco CRM ampliado)', () => {
  it('contatos, timeline e tarefas (e subrotas, qualquer caixa) são CRM', () => {
    for (const p of [
      '/api/contacts', '/api/contacts/abc', '/api/contacts/abc/record', '/api/contacts/import',
      '/api/timeline', '/api/timeline/x',
      '/api/tasks', '/api/tasks/t1', '/api/tasks/t1/complete',
      '/API/Contacts/ABC', '/api/Tasks',
    ]) {
      assert.equal(classifyRouteRequiredModule(p), 'CRM', p);
    }
  });

  it('não confunde prefixos parecidos nem muda os outros módulos', () => {
    for (const p of ['/api/contactsx', '/api/tasksx', '/api/timelinex', '/api/contact', '/api/task']) {
      assert.equal(classifyRouteRequiredModule(p), null, p);
    }
    for (const p of ['/api/erp/tasks', '/api/erp/contacts', '/api/erp/timeline', '/api/erp/proposals/1', '/erp']) {
      assert.equal(classifyRouteRequiredModule(p), 'ERP', p);
    }
    for (const p of ['/api/tickets', '/api/tickets/tasks', '/api/tickets/email-intake/poll', '/chamados', '/chamados/x']) {
      assert.equal(classifyRouteRequiredModule(p), 'CHAMADOS', p);
    }
    for (const p of ['/api/deals', '/api/pipelines', '/api/data-health/audit', '/api/workflows', '/crm']) {
      assert.equal(classifyRouteRequiredModule(p), 'CRM', p);
    }
  });

  it('rotas públicas, cron, OAuth, API v1 e MCP seguem sem módulo exigido e sem login de sessão', () => {
    for (const p of ['/api/p/abc123', '/api/portal/x', '/api/health', '/api/auth/login', '/api/public/forms/f1', '/api/marketing/webhooks/resend']) {
      assert.equal(classifyRouteRequiredModule(p) === null || isPublicStiHubPath(p, 'POST') || isPublicStiHubPath(p, 'GET'), true, p);
    }
    for (const p of ['/api/v1/contacts', '/api/v1/tasks', '/api/mcp', '/api/oauth/token', '/.well-known/oauth-authorization-server']) {
      assert.equal(classifyRouteRequiredModule(p), null, p);
    }
    assert.equal(isSelfAuthenticatedIntegrationPath('/api/v1/contacts'), true);
    assert.equal(isSelfAuthenticatedIntegrationPath('/api/v1/tasks'), true);
    for (const p of ['/api/erp/daily-sync', '/api/crm/proposal-followup', '/api/cron/sequences', '/api/cron/marketing', '/api/cron/workflows']) {
      assert.notEqual(classifyRouteRequiredModule(p), 'CHAMADOS', p);
    }
    // nada de /api/contacts|timeline|tasks virou público
    for (const p of ['/api/contacts', '/api/timeline', '/api/tasks']) {
      assert.equal(isPublicStiHubPath(p, 'GET'), false, p);
      assert.equal(isPublicStiHubPath(p, 'POST'), false, p);
    }
  });

  it('borda: sem módulo CRM => 403; com CRM => passa; ERP e Chamados não mudam; sem sessão => 401', () => {
    const onlyChamados = tok({ crm: false, erp: false, chamados: true });
    const onlyErp = tok({ crm: false, erp: true, chamados: false });
    const crm = tok({ crm: true, erp: false, chamados: false });
    // Desk Service 16/12: quem só tem Chamados LÊ contatos (lista e contato); escrever segue bloqueado.
    for (const p of ['/api/contacts', '/api/contacts/abc']) {
      assert.equal(evaluateStiHubRouteProtection({ pathname: p, method: 'GET', sessionToken: onlyChamados }).allowed, true, p);
      for (const method of ['POST', 'PATCH', 'PUT', 'DELETE']) {
        assert.equal(evaluateStiHubRouteProtection({ pathname: p, method, sessionToken: onlyChamados }).statusCode, 403, `${method} ${p}`);
      }
    }
    assert.equal(evaluateStiHubRouteProtection({ pathname: '/api/contacts/abc/record', method: 'GET', sessionToken: onlyChamados }).statusCode, 403);
    for (const p of ['/api/contacts', '/api/contacts/abc', '/api/timeline', '/api/tasks', '/api/tasks/t1']) {
      if (!p.startsWith('/api/contacts')) {
        const a = evaluateStiHubRouteProtection({ pathname: p, method: 'GET', sessionToken: onlyChamados });
        assert.equal(a.allowed, false, p);
        assert.equal(a.statusCode, 403, p);
        assert.equal(a.reason, 'MODULE_CRM_FORBIDDEN', p);
      }
      const a = evaluateStiHubRouteProtection({ pathname: p, method: 'GET', sessionToken: onlyErp });
      assert.equal(a.allowed, false, p);
      assert.equal(a.statusCode, 403, p);
      assert.equal(a.reason, 'MODULE_CRM_FORBIDDEN', p);
      assert.equal(evaluateStiHubRouteProtection({ pathname: p, method: 'GET', sessionToken: onlyErp }).statusCode, 403, p);
      assert.equal(evaluateStiHubRouteProtection({ pathname: p, method: 'GET', sessionToken: crm }).allowed, true, p);
      assert.equal(evaluateStiHubRouteProtection({ pathname: p, method: 'GET', sessionToken: null }).statusCode, 401, p);
    }
    // ERP e Chamados continuam como antes para quem tem o módulo
    assert.equal(evaluateStiHubRouteProtection({ pathname: '/api/erp/invoices', method: 'GET', sessionToken: onlyErp }).allowed, true);
    assert.equal(evaluateStiHubRouteProtection({ pathname: '/api/tickets', method: 'GET', sessionToken: onlyChamados }).allowed, true);
    assert.equal(evaluateStiHubRouteProtection({ pathname: '/api/erp/invoices', method: 'GET', sessionToken: onlyChamados }).statusCode, 403);
    assert.equal(evaluateStiHubRouteProtection({ pathname: '/api/tickets', method: 'GET', sessionToken: crm }).statusCode, 403);
    // públicas continuam abertas sem sessão
    assert.equal(evaluateStiHubRouteProtection({ pathname: '/api/p/abc123', method: 'GET', sessionToken: null }).allowed, true);
    assert.equal(evaluateStiHubRouteProtection({ pathname: '/api/health', method: 'GET', sessionToken: null }).allowed, true);
  });

  it('roteador: sessão sem CRM em /api/contacts, /api/timeline e /api/tasks => 403 MODULE_CRM_FORBIDDEN', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const t = tok({ crm: false, erp: false, chamados: true });
    const erp = tok({ crm: false, erp: true, chamados: false });
    for (const path of ['/api/contacts', '/api/timeline', '/api/tasks']) {
      const r = await router.dispatch({ method: 'GET', path, query: { ...HTTP, _sessionToken: erp }, body: {} });
      assert.ok(r.status === 403 || r.status === 401, `${path} => ${r.status}`);
    }
    // Desk Service 16/12: só Chamados lê a lista de contatos, mas não timeline/tarefas do CRM.
    for (const path of ['/api/timeline', '/api/tasks']) {
      const r = await router.dispatch({ method: 'GET', path, query: { ...HTTP, _sessionToken: t }, body: {} });
      assert.ok(r.status === 403 || r.status === 401, `${path} => ${r.status}`);
    }
  });
});

describe('CISO — MERGE: CNPJ e e-mail de terceiros mascarados', () => {
  it('maskCnpjForAudit / maskEmailForAuditHistory', () => {
    assert.equal(maskCnpjForAudit('12.345.678/0001-99'), '12.***.***/****-99');
    assert.equal(maskCnpjForAudit('12345678000199'), '12.***.***/****-99');
    assert.equal(maskCnpjForAudit(''), null);
    assert.equal(maskCnpjForAudit(null), null);
    assert.equal(maskCnpjForAudit('lixo'), '***');
    assert.equal(maskEmailForAuditHistory('Fulano@Empresa.com.br'), 'f***@empresa.com.br');
    assert.equal(maskEmailForAuditHistory('semarroba'), '***');
    assert.equal(maskEmailForAuditHistory(undefined), null);
  });

  const merge = (over: Partial<CrmRecordAuditEntry> = {}): CrmRecordAuditEntry => ({
    id: 'a1', timestamp: '2026-12-01T10:00:00.000Z', actorName: 'X', action: 'MERGE', entityType: 'COMPANY', entityId: 'c1',
    metadata: { primaryId: 'c1', duplicateId: 'c2', primaryCnpj: '11.111.111/0001-11', duplicateCnpj: '99.999.999/0001-99', primaryEmail: 'a@x.com', duplicateEmail: 'b@y.com', dealsMoved: 2 },
    ...over,
  } as CrmRecordAuditEntry);

  it('redactAuditEntryForDisplay não muta o original e preserva o restante', () => {
    const e = merge();
    const r = redactAuditEntryForDisplay(e);
    assert.equal((e.metadata as Record<string, unknown>).duplicateCnpj, '99.999.999/0001-99');
    const m = r.metadata as Record<string, unknown>;
    assert.equal(m.duplicateCnpj, '99.***.***/****-99');
    assert.equal(m.primaryCnpj, '11.***.***/****-11');
    assert.equal(m.duplicateEmail, 'b***@y.com');
    assert.equal(m.dealsMoved, 2);
    assert.equal(m.duplicateId, 'c2');
    assert.ok(!JSON.stringify(r).includes('99.999.999'));
  });

  it('tela: mergeText mascarado mesmo se o servidor mandasse o CNPJ cru', () => {
    const p = presentAuditEntry(merge())!;
    assert.ok(!p.mergeText.includes('99.999.999'));
    assert.match(p.mergeText, /99\.\*\*\*\.\*\*\*\/\*\*\*\*-99/);
  });

  it('GET /api/data-health/audit (admin): resposta sem CNPJ/e-mail crus do MERGE e com no-store', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    repo.upsertRbacUser({ email: 'adm.merge@setatelecom.com.br', name: 'Adm', roleId: 'SUPER_ADMIN' } as never);
    const adm = repo.findRbacUserRecord('', 'adm.merge@setatelecom.com.br')!;
    const t = signStiHubSessionToken({
      uid: adm.id, email: adm.email, name: 'Adm', roleId: 'SUPER_ADMIN', scope: 'TODOS',
      enabledModules: ['CRM', 'ERP', 'CHAMADOS'], moduleAccess: { crm: true, erp: true, chamados: true },
      mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR', iat: Date.now() - 1000, exp: Date.now() + 3_600_000,
    } as Parameters<typeof signStiHubSessionToken>[0]);
    repo.appendCrmRecordAudit(merge() as never);
    const r = await router.dispatch({ method: 'GET', path: '/api/data-health/audit', query: { ...HTTP, _sessionToken: t, entityType: 'COMPANY', entityId: 'c1' }, body: {} });
    assert.equal(r.status, 200);
    const raw = JSON.stringify(r.body);
    assert.ok(!raw.includes('99.999.999') && !raw.includes('11.111.111') && !raw.includes('b@y.com'), raw.slice(0, 300));
    assert.match(raw, /\*\*\*/);
    assert.match(String((r.headers || {})['Cache-Control'] || ''), /no-store/);
  });
});

describe('CISO — POST /api/tasks não embute registros fora da carteira', () => {
  it('vendedor cria tarefa apontando contato/empresa/negócio de outro dono: nada embutido', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    repo.upsertRbacUser({ email: 'v.post@setatelecom.com.br', name: 'V', roleId: 'VENDEDOR_SALES' } as never);
    const v = repo.findRbacUserRecord('', 'v.post@setatelecom.com.br')!;
    const otherCo = repo.createCompany({ name: 'EMPRESA SECRETA', domain: 's.com.br', cnpj: '99.999.999/0001-99' });
    const other = repo.createContact({ firstName: 'Outro', lastName: 'Dono', email: 'outro@s.com.br', companyId: otherCo.id, ownerId: 'usr-alguem' } as never);
    const mine = repo.createContact({ firstName: 'Meu', lastName: 'Contato', email: 'meu@m.com.br', ownerId: v.id } as never);
    const t = signStiHubSessionToken({
      uid: v.id, email: v.email, name: 'V', roleId: 'VENDEDOR_SALES', scope: 'PROPRIOS',
      enabledModules: ['CRM'], moduleAccess: { crm: true, erp: false, chamados: false },
      mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR', iat: Date.now() - 1000, exp: Date.now() + 3_600_000,
    } as Parameters<typeof signStiHubSessionToken>[0]);
    const post = (body: Record<string, unknown>) =>
      router.dispatch({ method: 'POST', path: '/api/tasks', query: { ...HTTP, _sessionToken: t }, body });
    const bad = await post({ title: 'x', contactId: other.id, companyId: otherCo.id });
    const raw = JSON.stringify(bad.body);
    assert.ok(!raw.includes('99.999.999') && !raw.includes('outro@s.com.br'), raw.slice(0, 300));
    const ok = await post({ title: 'y', contactId: mine.id });
    assert.equal(ok.status, 201);
    assert.equal((ok.body as { data: { contact: { id: string } | null } }).data.contact?.id, mine.id);
  });
});

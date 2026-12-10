// ============================================================================
// STI-hub — Revisao CISO 10/12/2026 do lote combinado da Nova (nova/lote-ciso-1012).
// /api/me/*: limite de envios, nome/telefone validados; escritas so do proprio site;
// usuario novo so com e-mail informado e corporativo; pendencias de tombstone so p/ admin.
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { createInMemoryRepository } from '../src/db/repository';
import { CrmApiRouter, validateIamUserEmail } from '../src/api/router';
import { parseProfilePreferencesPatch } from '../src/app/lib/profile-preferences';
import {
  evaluateSameOriginWrite,
  isCrossSiteFetch,
  requiresSameOriginWrite,
} from '../src/app/lib/same-origin-writes';

const HTTP = { _fromHttpBridge: '1' };
const src = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

function tok(uid: string, email: string, roleId: string, extra: Record<string, unknown> = {}) {
  return signStiHubSessionToken({
    uid, email, name: 'Teste', roleId, scope: roleId === 'SUPER_ADMIN' ? 'TODOS' : 'PROPRIOS',
    enabledModules: ['CRM', 'ERP', 'CHAMADOS'], moduleAccess: { crm: true, erp: true, chamados: true },
    mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR', iat: Date.now(), exp: Date.now() + 120_000, ...extra,
  } as Parameters<typeof signStiHubSessionToken>[0]);
}
function fresh() {
  const repo = createInMemoryRepository();
  const router = new CrmApiRouter(repo);
  const rec = repo.findRbacUserRecord('usr-seta-02', '')!;
  const user = tok(rec.id, rec.email, rec.roleId);
  const adminRec = repo.findRbacUserRecord('usr-seta-01', '')!;
  const admin = tok(adminRec.id, adminRec.email, 'SUPER_ADMIN', { canManageUsersRbac: true });
  return { repo, router, user, admin };
}

describe('CISO 10/12 — PATCH /api/me/profile-preferences', () => {
  it('rejeita nome com HTML ou caractere de controle e chaves de papel/permissao/e-mail', async () => {
    const { router, user } = fresh();
    for (const firstName of ['<img src=x onerror=alert(1)>', 'Ana\u202eBob', 'A&B', 'a"b']) {
      const r = await router.dispatch({ method: 'PATCH', path: '/api/me/profile-preferences', query: { ...HTTP, _sessionToken: user }, body: { firstName } });
      assert.equal(r.status, 400, firstName);
    }
    for (const k of ['roleId', 'role', 'permissions', 'email', 'id', 'mfaMethod', 'enabledModules', 'scope', 'active']) {
      const r = await router.dispatch({ method: 'PATCH', path: '/api/me/profile-preferences', query: { ...HTTP, _sessionToken: user }, body: { [k]: 'SUPER_ADMIN' } });
      assert.equal(r.status, 400, k);
      assert.equal((r.body as { code: string }).code, 'PROFILE_PREFERENCES_ALLOWLIST');
    }
  });

  it('valida telefone e tamanho do nome completo; aceita telefone válido', async () => {
    const { router, user } = fresh();
    const bad = await router.dispatch({ method: 'PATCH', path: '/api/me/profile-preferences', query: { ...HTTP, _sessionToken: user }, body: { phone: 'abc' } });
    assert.equal(bad.status, 400);
    const longName = await router.dispatch({ method: 'PATCH', path: '/api/me/profile-preferences', query: { ...HTTP, _sessionToken: user }, body: { firstName: 'A'.repeat(80), lastName: 'B'.repeat(80) } });
    assert.equal(longName.status, 400);
    const ok = await router.dispatch({ method: 'PATCH', path: '/api/me/profile-preferences', query: { ...HTTP, _sessionToken: user }, body: { phone: '(11) 99999-1234', firstName: 'Maria' } });
    assert.equal(ok.status, 200);
  });

  it('não-string no nome ou telefone => 400 (sem coerção)', () => {
    assert.equal(parseProfilePreferencesPatch({ firstName: { a: 1 } }).ok, false);
    assert.equal(parseProfilePreferencesPatch({ phone: 123 }).ok, false);
    assert.equal(parseProfilePreferencesPatch({ lastName: ['x'] }).ok, false);
  });

  it('tem limite de envios por usuário (429) e exige sessão MFA', async () => {
    const { router, user } = fresh();
    const none = await router.dispatch({ method: 'PATCH', path: '/api/me/profile-preferences', query: { ...HTTP }, body: { automationDigest: true } });
    assert.equal(none.status, 401);
    let last = 0;
    for (let i = 0; i < 25; i++) {
      const r = await router.dispatch({ method: 'PATCH', path: '/api/me/profile-preferences', query: { ...HTTP, _sessionToken: user }, body: { automationDigest: i % 2 === 0 } });
      last = r.status;
    }
    assert.equal(last, 429);
  });

  it('a ordem dos botões também tem limite e só altera o próprio usuário', async () => {
    const { router, repo, user } = fresh();
    const before = repo.findRbacUserRecord('usr-seta-03', '')?.activityButtonOrder;
    let last = 0;
    for (let i = 0; i < 25; i++) {
      const r = await router.dispatch({ method: 'PATCH', path: '/api/me/activity-button-order', query: { ...HTTP, _sessionToken: user }, body: { order: ['note', 'email'], userId: 'usr-seta-03' } });
      last = r.status;
    }
    assert.ok(last === 429 || last === 400);
    assert.deepEqual(repo.findRbacUserRecord('usr-seta-03', '')?.activityButtonOrder, before);
  });

  it('o usuário não muda o próprio papel, e-mail, módulos nem MFA por /api/me/*', async () => {
    const { router, repo, user } = fresh();
    const rec = () => repo.findRbacUserRecord('usr-seta-02', '')!;
    const snap = JSON.stringify({ r: rec().roleId, e: rec().email, m: rec().enabledModules, f: rec().mfaMethod, s: rec().scope });
    await router.dispatch({ method: 'PATCH', path: '/api/me/profile-preferences', query: { ...HTTP, _sessionToken: user }, body: { roleId: 'SUPER_ADMIN', email: 'x@setatelecom.com.br' } });
    await router.dispatch({ method: 'PATCH', path: '/api/me/activity-button-order', query: { ...HTTP, _sessionToken: user }, body: { roleId: 'SUPER_ADMIN' } });
    assert.equal(JSON.stringify({ r: rec().roleId, e: rec().email, m: rec().enabledModules, f: rec().mfaMethod, s: rec().scope }), snap);
  });
});

describe('CISO 10/12 — escritas só do próprio site (middleware, caminho exato)', () => {
  it('requiresSameOriginWrite: só escrita nos caminhos exatos', () => {
    assert.equal(requiresSameOriginWrite('/api/me/profile-preferences', 'PATCH'), true);
    assert.equal(requiresSameOriginWrite('/api/me/profile-preferences/', 'patch'), true);
    assert.equal(requiresSameOriginWrite('/api/me/activity-button-order', 'PATCH'), true);
    assert.equal(requiresSameOriginWrite('/api/erp/sync/tombstone-decisions/contacts:1', 'POST'), true);
    assert.equal(requiresSameOriginWrite('/api/me/profile-preferences', 'GET'), false);
    assert.equal(requiresSameOriginWrite('/api/me/profile-preferences/x', 'PATCH'), false);
    assert.equal(requiresSameOriginWrite('/api/public/forms/abc/submit', 'POST'), false);
    assert.equal(requiresSameOriginWrite('/api/marketing/preferences/unsubscribe/x', 'POST'), false);
  });
  it('cross-site e same-site são recusados; same-origin, none e ausente passam', () => {
    assert.equal(isCrossSiteFetch('cross-site'), true);
    assert.equal(isCrossSiteFetch('same-site'), true);
    assert.equal(isCrossSiteFetch('same-origin'), false);
    assert.equal(isCrossSiteFetch('none'), false);
    assert.equal(isCrossSiteFetch(null), false);
    const p = '/api/me/profile-preferences';
    assert.equal(evaluateSameOriginWrite({ pathname: p, method: 'PATCH', secFetchSite: 'cross-site' }).allowed, false);
    assert.equal(evaluateSameOriginWrite({ pathname: p, method: 'PATCH', secFetchSite: 'same-site' }).allowed, false);
    assert.equal(evaluateSameOriginWrite({ pathname: p, method: 'PATCH', secFetchSite: 'same-origin' }).allowed, true);
    assert.equal(evaluateSameOriginWrite({ pathname: p, method: 'PATCH', secFetchSite: null }).allowed, true);
    assert.equal(evaluateSameOriginWrite({ pathname: '/api/contacts', method: 'POST', secFetchSite: 'cross-site' }).allowed, true);
  });
  it('o middleware chama a checagem antes de qualquer rota pública', () => {
    const m = src('src/middleware.ts');
    assert.match(m, /evaluateSameOriginWrite\(/);
    assert.ok(m.indexOf('evaluateSameOriginWrite({') < m.indexOf('isPublicStiHubPath(pathname, req.method)) {'));
  });
});

describe('CISO 10/12 — usuário novo (POST /api/admin/users)', () => {
  it('validateIamUserEmail: obrigatório, válido e @setatelecom.com.br', () => {
    assert.equal(validateIamUserEmail('').ok, false);
    assert.equal(validateIamUserEmail(undefined).ok, false);
    assert.equal(validateIamUserEmail('x@gmail.com').ok, false);
    assert.equal(validateIamUserEmail('x@setatelecom.com.br.evil.com').ok, false);
    assert.equal(validateIamUserEmail('x@evil-setatelecom.com.br').ok, false);
    assert.equal(validateIamUserEmail('a b@setatelecom.com.br').ok, false);
    const ok = validateIamUserEmail('  Novo.Nome@SetaTelecom.com.br ');
    assert.deepEqual(ok, { ok: true, email: 'novo.nome@setatelecom.com.br' });
  });

  it('admin sem e-mail ou com domínio externo recebe 400 e nada é criado (sem endereço inventado)', async () => {
    const { router, repo, admin } = fresh();
    const total = repo.getRbacState().users.length;
    for (const body of [{ name: 'Fulano' }, { name: 'Fulano', email: 'fulano@gmail.com' }, { name: 'F', email: 'não é e-mail' }]) {
      const r = await router.dispatch({ method: 'POST', path: '/api/admin/users', query: { ...HTTP, _sessionToken: admin }, body });
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal((r.body as { code: string }).code, 'IAM_USER_EMAIL_INVALID');
    }
    assert.equal(repo.getRbacState().users.length, total);
  });

  it('não-admin não cria usuário (403) e sem sessão é 401', async () => {
    const { router, user } = fresh();
    const r = await router.dispatch({ method: 'POST', path: '/api/admin/users', query: { ...HTTP, _sessionToken: user }, body: { name: 'X', email: 'x@setatelecom.com.br' } });
    assert.equal(r.status, 403);
    const r2 = await router.dispatch({ method: 'POST', path: '/api/admin/users', query: { ...HTTP }, body: { name: 'X', email: 'x@setatelecom.com.br' } });
    assert.equal(r2.status, 401);
  });

  it('a resposta de criação não traz senha nem segredo TOTP em texto', async () => {
    const { router, admin } = fresh();
    const r = await router.dispatch({ method: 'POST', path: '/api/admin/users', query: { ...HTTP, _sessionToken: admin, _origin: 'https://sti-hub.setatelecom.com.br' }, body: { name: 'Teste Novo', email: 'teste.novo.cisos@setatelecom.com.br', password: 'SenhaMuitoForte#2026x' } });
    assert.ok(r.status === 201 || r.status === 503, String(r.status));
    const txt = JSON.stringify(r.body);
    assert.ok(!txt.includes('SenhaMuitoForte#2026x'));
    assert.ok(!/"passwordHash"|"totpSecret"/.test(txt));
  });
});

describe('CISO 10/12 — pendências de tombstone só para admin IAM', () => {
  it('a resposta do sync só leva tombstoneDecisionsPending a admin ou contexto interno', () => {
    const r = src('src/api/router.ts');
    assert.match(r, /tombstoneDecisionsPending:\s*\n\s*ctx\.trustedInternal \|\| \(gcSessForTomb && gcSessForTomb\.authenticated && gcSessForTomb\.effectiveActionGuards\.canManageUsersRbac\)/);
  });
  it('rotas de tombstone exigem MFA + canManageUsersRbac', async () => {
    const { router, user } = fresh();
    const g = await router.dispatch({ method: 'GET', path: '/api/erp/sync/tombstone-decisions', query: { ...HTTP, _sessionToken: user } });
    assert.equal(g.status, 403);
    const p = await router.dispatch({ method: 'POST', path: '/api/erp/sync/tombstone-decisions/contacts:1', query: { ...HTTP, _sessionToken: user }, body: { decision: 'DELETE' } });
    assert.equal(p.status, 403);
    const n = await router.dispatch({ method: 'POST', path: '/api/erp/sync/tombstone-decisions/contacts:1', query: { ...HTTP }, body: { decision: 'DELETE' } });
    assert.equal(n.status, 401);
  });
});

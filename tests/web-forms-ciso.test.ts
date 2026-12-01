// Parecer CISO 30/11: testes adversariais da liberacao publica dos Formularios Web.
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { isPublicStiHubPath, isPublicWebFormsPath, evaluateStiHubRouteProtection } from '../src/middleware';
import { CrmApiRouter, TRUSTED_INTERNAL_CONTEXT } from '../src/api/router';
import { createInMemoryRepository } from '../src/db/repository';
import { handlePublicFormsRequest, matchPublicFormsPath, publicResponseBody, safePublicRedirectUrl } from '../src/modules/web-forms/public-form-routes';
import { publicFormCorsOrigin, resetPublicFormRateLimit } from '../src/modules/web-forms/public-form-security';
import { publicFormDefinition } from '../src/modules/web-forms/form-fields';
import { buildEmbedRuntimeJs } from '../src/modules/web-forms/embed-runtime';
import { SITE_CONTACT_FORM_ID } from '../src/modules/web-forms/site-contact-form';
import { signStiHubSessionToken } from '../src/app/lib/auth';

const P = '/api/public/forms';

describe('CISO 30/11 — middleware: rotas publicas exatas dos Formularios Web', () => {
  it('libera so o que foi pedido, por metodo', () => {
    const allowed: Array<[string, string]> = [
      ['OPTIONS', `${P}/embed.js`], ['OPTIONS', `${P}/embed`], ['OPTIONS', `${P}/submit`],
      ['OPTIONS', `${P}/form-site-contato`], ['OPTIONS', `${P}/form-site-contato/submit`],
      ['GET', `${P}/embed.js`], ['GET', `${P}/embed`], ['GET', `${P}/form-site-contato`], ['GET', `${P}/solicitar-orcamento`],
      ['POST', `${P}/submit`], ['POST', `${P}/form-site-contato/submit`],
      ['get', `${P}/embed.js`], ['post', `${P}/submit`],
    ];
    for (const [m, p] of allowed) {
      assert.equal(isPublicWebFormsPath(p, m), true, `${m} ${p}`);
      assert.equal(isPublicStiHubPath(p, m), true, `${m} ${p}`);
      assert.equal(evaluateStiHubRouteProtection({ pathname: p, method: m, sessionToken: null }).allowed, true, `${m} ${p}`);
    }
  });

  it('nega metodos errados, caminhos extras, encoding, traversal, caixa e o CRUD /api/forms', () => {
    const denied: Array<[string, string]> = [
      ['GET', `${P}/submit`], ['GET', `${P}/x/submit`], ['POST', `${P}/embed.js`], ['POST', `${P}/embed`], ['POST', `${P}/form-1`],
      ['PATCH', `${P}/form-1`], ['DELETE', `${P}/form-1`], ['PUT', `${P}/submit`], ['HEAD', `${P}/embed.js`],
      ['DELETE', `${P}/form-1/submit`], ['PATCH', `${P}/submit`],
      ['GET', `${P}/x/y`], ['POST', `${P}/x/y`], ['OPTIONS', `${P}/x/y`], ['POST', `${P}/x/submit/extra`],
      ['GET', `${P}`], ['GET', `${P}/`], ['OPTIONS', `${P}`], ['GET', '/api/public'], ['GET', '/api/public/'],
      ['GET', '/api/public/outra-coisa'], ['POST', '/api/public/forms-admin/submit'], ['GET', '/api/publicforms/x'],
      ['GET', `${P}/embed.js/`], ['POST', `${P}/submit/`], ['GET', `${P}/form-1/`], ['POST', `${P}/form-1/submit/`],
      ['GET', `${P}/..`], ['GET', `${P}/../forms`], ['POST', `${P}/../../forms/submit`], ['GET', `${P}/form-1/../../../forms`],
      ['GET', `${P}/%2e%2e`], ['GET', `${P}/a%2Fb`], ['POST', `${P}/a%2fb/submit`], ['GET', `${P}/a%5Cb`], ['GET', `${P}/a\\b`],
      ['GET', `${P}/form.1`], ['GET', `${P}/form%20x`], ['GET', `${P}/` + 'a'.repeat(101)],
      ['GET', '/API/PUBLIC/FORMS/embed.js'], ['POST', '/Api/Public/Forms/submit'], ['GET', `${P}/EMBED.JS`.replace('/EMBED.JS', '/Embed.Js')],
      ['OPTIONS', `${P}/submit/submit`], ['POST', `${P}/submit/submit`], ['GET', `${P}/embed/submit`.replace('/submit', '')+ '/x'],
      ['GET', '/api/forms'], ['POST', '/api/forms'], ['PATCH', '/api/forms/form-1'], ['DELETE', '/api/forms/form-1'],
      ['POST', '/api/forms/submit'], ['GET', '/api/forms/form-1'], ['OPTIONS', '/api/forms'],
    ];
    for (const [m, p] of denied) {
      assert.equal(isPublicWebFormsPath(p, m), false, `${m} ${p}`);
      assert.equal(isPublicStiHubPath(p, m), false, `${m} ${p}`);
      const r = evaluateStiHubRouteProtection({ pathname: p, method: m, sessionToken: null });
      assert.equal(r.allowed, false, `${m} ${p}`);
    }
  });

  it('o roteador do handler concorda com o middleware (sem decodificar %XX)', () => {
    assert.equal(matchPublicFormsPath(`${P}/a%2Fb`).kind, 'other');
    assert.equal(matchPublicFormsPath(`${P}/%E0%A4%A`).kind, 'other'); // nao lanca URIError
    assert.equal(matchPublicFormsPath(`${P}/submit/submit`).kind, 'other');
    assert.equal(matchPublicFormsPath(`${P}/x/y`).kind, 'other');
    assert.deepEqual(matchPublicFormsPath(`${P}/form-1/submit`), { kind: 'submit', id: 'form-1' });
    assert.deepEqual(matchPublicFormsPath(`${P}/form-1`), { kind: 'definition', id: 'form-1' });
  });
});

describe('CISO 30/11 — handler publico', () => {
  beforeEach(() => resetPublicFormRateLimit());
  const env = { NODE_ENV: 'production' } as NodeJS.ProcessEnv;

  function deps(repo: ReturnType<typeof createInMemoryRepository>) {
    const router = new CrmApiRouter(repo);
    return {
      getForm: (id: string) => repo.getWebFormById(id),
      submit: async (payload: Record<string, unknown>) => {
        const res = await router.dispatch({ context: TRUSTED_INTERNAL_CONTEXT, method: 'POST', path: '/api/forms/submit', body: payload });
        return { status: res.status, body: res.body };
      },
      env,
    };
  }

  it('CORS so nas 2 origens do site, sem curinga, sem refletir Origin e sem credentials', async () => {
    assert.equal(publicFormCorsOrigin('https://setatelecom.com.br', env), 'https://setatelecom.com.br');
    assert.equal(publicFormCorsOrigin('https://www.setatelecom.com.br', env), 'https://www.setatelecom.com.br');
    for (const o of ['https://evil.com', 'https://setatelecom.com.br.evil.com', 'http://setatelecom.com.br', 'null', '*', 'https://SETATELECOM.com.br', 'http://localhost:3000']) {
      assert.equal(publicFormCorsOrigin(o, env), undefined, o);
    }
    const repo = createInMemoryRepository();
    const pre = await handlePublicFormsRequest({ method: 'OPTIONS', pathname: `${P}/submit`, origin: 'https://evil.com' }, deps(repo));
    assert.equal(pre.status, 403);
    assert.equal(pre.headers['Access-Control-Allow-Origin'], undefined);
    const ok = await handlePublicFormsRequest({ method: 'OPTIONS', pathname: `${P}/submit`, origin: 'https://www.setatelecom.com.br' }, deps(repo));
    assert.equal(ok.status, 204);
    assert.equal(ok.headers['Access-Control-Allow-Origin'], 'https://www.setatelecom.com.br');
    assert.equal(ok.headers['Access-Control-Allow-Credentials'], undefined);
    assert.equal(ok.headers.Vary, 'Origin');
  });

  it('preflight 204 vira Response valida (corpo nulo), sem 500', async () => {
    const repo = createInMemoryRepository();
    for (const p of [`${P}/submit`, `${P}/embed.js`, `${P}/${SITE_CONTACT_FORM_ID}/submit`]) {
      const r = await handlePublicFormsRequest({ method: 'OPTIONS', pathname: p, origin: 'https://setatelecom.com.br' }, deps(repo));
      assert.equal(r.status, 204);
      const res = new Response(publicResponseBody(r), { status: r.status, headers: r.headers });
      assert.equal(res.status, 204);
      assert.equal(res.headers.get('access-control-allow-origin'), 'https://setatelecom.com.br');
    }
  });

  it('formulario inexistente ou inativo => 404 sem dados', async () => {
    const repo = createInMemoryRepository();
    const r1 = await handlePublicFormsRequest({ method: 'GET', pathname: `${P}/nao-existe`, ip: '198.51.100.1' }, deps(repo));
    assert.equal(r1.status, 404);
    repo.updateWebForm(SITE_CONTACT_FORM_ID, { isActive: false });
    const r2 = await handlePublicFormsRequest({ method: 'GET', pathname: `${P}/${SITE_CONTACT_FORM_ID}`, ip: '198.51.100.1' }, deps(repo));
    assert.equal(r2.status, 404);
    assert.doesNotMatch(r2.body, /Solicitar|lgpd|fields/i);
    const r3 = await handlePublicFormsRequest(
      { method: 'POST', pathname: `${P}/submit`, ip: '198.51.100.1', bodyText: JSON.stringify({ formId: SITE_CONTACT_FORM_ID, values: { email: 'a@b.com.br' } }) },
      deps(repo)
    );
    assert.equal(r3.status, 404);
  });

  it('GET do formulario nao expoe campos internos', async () => {
    const repo = createInMemoryRepository();
    const r = await handlePublicFormsRequest({ method: 'GET', pathname: `${P}/${SITE_CONTACT_FORM_ID}`, ip: '198.51.100.2' }, deps(repo));
    assert.equal(r.status, 200);
    const data = (JSON.parse(r.body) as { data: Record<string, unknown> }).data;
    for (const k of ['lifecycleStageOnSubmit', 'autoCreateDeal', 'autoCreateTicket', 'defaultCampaignId', 'externalHubSpotFormId', 'viewsCount', 'submissionsCount', 'conversionRate', 'ownerId', 'createdAt', 'updatedAt']) {
      assert.equal(k in data, false, k);
    }
  });

  it('redirectUrl so https (javascript:, data:, http: viram null) e o widget confere de novo', () => {
    assert.equal(safePublicRedirectUrl('javascript:alert(1)'), null);
    assert.equal(safePublicRedirectUrl('JaVaScRiPt:alert(1)'), null);
    assert.equal(safePublicRedirectUrl('data:text/html,x'), null);
    assert.equal(safePublicRedirectUrl('http://setatelecom.com.br/'), null);
    assert.equal(safePublicRedirectUrl('https://u:p@setatelecom.com.br/'), null);
    assert.equal(safePublicRedirectUrl('/relativo'), null);
    assert.equal(safePublicRedirectUrl('https://setatelecom.com.br/blog/'), 'https://setatelecom.com.br/blog/');
    const repo = createInMemoryRepository();
    const form = repo.updateWebForm(SITE_CONTACT_FORM_ID, { redirectUrl: 'javascript:alert(document.cookie)' });
    assert.equal(publicFormDefinition(form!).redirectUrl, null);
    const js = buildEmbedRuntimeJs();
    assert.ok(js.includes('/^https:\\/\\//i.test('), 'regex https no widget');
    assert.doesNotThrow(() => new Function(js), 'widget JS precisa ser sintaticamente valido');
    const assigns = js.match(/innerHTML\s*=[^;]*/g) || [];
    assert.ok(assigns.length > 0 && assigns.every((a) => /innerHTML\s*=\s*''$/.test(a)), assigns.join(' | ')); // so para limpar
  });

  it('resposta do submit nao vaza o contato existente; envio anonimo nao sobrescreve dados nem reinscreve', async () => {
    const repo = createInMemoryRepository();
    const victim = repo.createContact({
      email: 'diretor@cliente.com.br', firstName: 'Carlos', lastName: 'Real', phone: '(11) 3000-0000', jobTitle: 'Diretor',
      lifecycleStage: 'CUSTOMER', leadStatus: 'OPEN', lgpdConsent: false, lgpdLegalBasis: 'EXECUCAO_CONTRATO',
      subscriptionStatus: 'UNSUBSCRIBED_MARKETING',
    } as Parameters<typeof repo.createContact>[0]);
    const r = await handlePublicFormsRequest(
      {
        method: 'POST', pathname: `${P}/submit`, origin: 'https://setatelecom.com.br', ip: '198.51.100.3',
        bodyText: JSON.stringify({
          formId: SITE_CONTACT_FORM_ID,
          values: {
            firstName: 'Atacante', email: 'DIRETOR@cliente.com.br', phone: '000', motivo: 'Outros', lgpdConsent: 'true',
            lgpdLegalBasis: 'OBRIGACAO_LEGAL', estimatedValue: '999999999', campaignId: 'cmp-1', utm_source: 'evil',
          },
        }),
      },
      deps(repo)
    );
    assert.equal(r.status, 201);
    assert.doesNotMatch(r.body, /Carlos|Real|3000-0000|Diretor|CUSTOMER|comercial@|contact|deal|ticket|workflow/i);
    const after = repo.getContactById(victim.id)!;
    assert.equal(after.firstName, 'Carlos');
    assert.equal(after.lastName, 'Real');
    assert.equal(after.phone, victim.phone);
    assert.notEqual(after.phone, '000');
    assert.equal(after.jobTitle, 'Diretor');
    assert.equal(after.lifecycleStage, 'CUSTOMER');
    assert.equal(after.subscriptionStatus, 'UNSUBSCRIBED_MARKETING');
    assert.equal(after.lgpdLegalBasis, 'EXECUCAO_CONTRATO');
    // O envio fica registrado para o comercial conferir.
    const subs = repo.listFormSubmissions(SITE_CONTACT_FORM_ID);
    assert.ok(subs.length >= 1);
  });

  it('erro interno nao vaza detalhes e corpo acima do limite e recusado', async () => {
    const repo = createInMemoryRepository();
    const d = { ...deps(repo), submit: async () => ({ status: 500, body: { error: 'boom', stack: 'at x', contact: { email: 'x@y' } } }) };
    const r = await handlePublicFormsRequest(
      { method: 'POST', pathname: `${P}/submit`, ip: '198.51.100.4', bodyText: JSON.stringify({ formId: SITE_CONTACT_FORM_ID, values: { firstName: 'A', email: 'a@b.com.br', phone: '1', motivo: 'Outros', lgpdConsent: true } }) },
      d
    );
    assert.equal(r.status, 502);
    assert.doesNotMatch(r.body, /stack|x@y/);
    const big = await handlePublicFormsRequest(
      { method: 'POST', pathname: `${P}/submit`, ip: '198.51.100.5', bodyText: 'x'.repeat(40 * 1024) },
      deps(repo)
    );
    assert.equal(big.status, 413);
  });
});

describe('CISO 30/11 — journal do navegador nao cria/altera formulario publico sem alcada', () => {
  function tok(uid: string, email: string, roleId: string) {
    return signStiHubSessionToken({
      uid, email, name: 'Teste', roleId, scope: 'PROPRIOS',
      enabledModules: ['CRM', 'ERP', 'CHAMADOS'], moduleAccess: { crm: true, erp: true, chamados: true },
      mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR', iat: Date.now() - 1000, exp: Date.now() + 3_600_000,
    } as Parameters<typeof signStiHubSessionToken>[0]);
  }
  it('vendedor sem permissao: upsertedForms descartado; marketing com edit: aplicado', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const base = repo.getWebFormById(SITE_CONTACT_FORM_ID)!;
    const evil = { ...base, redirectUrl: 'https://evil.example/', updatedAt: new Date(Date.now() + 60_000).toISOString() };
    const rogue = { ...base, id: 'form-rogue', slug: 'form-rogue', updatedAt: new Date().toISOString() };
    const seller = tok('usr-seta-03', 'marialuiza@setatelecom.com.br', 'VENDEDOR_SALES');
    await router.dispatch({
      method: 'POST', path: '/api/state/reconcile', query: { _fromHttpBridge: '1', _sessionToken: seller },
      body: { journal: { upsertedForms: [evil, rogue] } },
    });
    assert.equal(repo.getWebFormById(SITE_CONTACT_FORM_ID)?.redirectUrl, 'https://setatelecom.com.br/blog/');
    assert.equal(repo.getWebFormById('form-rogue'), undefined);
    const mkt = tok('usr-seta-08', 'marketing@setatelecom.com.br', 'ANALISTA_MARKETING');
    await router.dispatch({
      method: 'POST', path: '/api/state/reconcile', query: { _fromHttpBridge: '1', _sessionToken: mkt },
      body: { journal: { upsertedForms: [rogue] } },
    });
    assert.ok(repo.getWebFormById('form-rogue'));
  });
});

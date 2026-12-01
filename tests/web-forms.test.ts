import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { CrmApiRouter, TRUSTED_INTERNAL_CONTEXT } from '../src/api/router';
import { createInMemoryRepository } from '../src/db/repository';
import { defaultFieldForType, reorderFields, WEB_FORM_FIELD_PALETTE, isTruthyConsent } from '../src/modules/web-forms/form-fields';
import { buildEmbedRuntimeJs, buildEmbedSnippet } from '../src/modules/web-forms/embed-runtime';
import { handlePublicFormsRequest } from '../src/modules/web-forms/public-form-routes';
import {
  PUBLIC_FORM_HONEYPOT_FIELD,
  PUBLIC_FORM_SUBMIT_LIMIT,
  resetPublicFormRateLimit,
} from '../src/modules/web-forms/public-form-security';
import {
  SITE_CONTACT_FORM_ID,
  SITE_CONTACT_HUBSPOT_FORM_ID,
  SITE_CONTACT_MOTIVO_OPTIONS,
} from '../src/modules/web-forms/site-contact-form';
import { canAccessWebForms, mergeWebFormsActor } from '../src/modules/web-forms/forms-rbac';

const HTTP = { _fromHttpBridge: '1' };

function tokenFor(uid: string, email: string, roleId: string) {
  return signStiHubSessionToken({
    uid,
    email,
    name: 'Teste',
    roleId,
    scope: roleId === 'SUPER_ADMIN' || roleId === 'DIRETORIA' ? 'TODOS' : 'PROPRIOS',
    enabledModules: ['CRM', 'ERP', 'CHAMADOS'],
    moduleAccess: { crm: true, erp: true, chamados: true },
    mfaVerified: true,
    mfaMethod: 'TOTP_AUTHENTICATOR',
    iat: Date.now() - 1000,
    exp: Date.now() + 3_600_000,
  } as Parameters<typeof signStiHubSessionToken>[0]);
}

function publicDeps(router: CrmApiRouter, repo: ReturnType<typeof createInMemoryRepository>) {
  return {
    getForm: (id: string) => repo.getWebFormById(id),
    incrementViews: (id: string) => {
      repo.incrementWebFormViews(id);
    },
    submit: async (payload: { formId: string; values: Record<string, string>; lgpdConsent?: boolean }) => {
      const res = await router.dispatch({
        context: TRUSTED_INTERNAL_CONTEXT,
        method: 'POST',
        path: '/api/forms/submit',
        body: payload,
      });
      return { status: res.status, body: res.body };
    },
    env: { NODE_ENV: 'test' } as NodeJS.ProcessEnv,
  };
}

describe('Formulários Web — editor', () => {
  it('reordena campos e oferece os tipos da paleta (incluindo LGPD, hidden e data)', () => {
    const types = WEB_FORM_FIELD_PALETTE.map((p) => p.type);
    for (const needed of ['LGPD_CONSENT', 'HIDDEN', 'DATE', 'SELECT', 'TEXTAREA'] as const) {
      assert.ok(types.includes(needed), needed);
    }
    const fields = [
      defaultFieldForType('TEXT', []),
      defaultFieldForType('EMAIL', ['campo']),
      defaultFieldForType('DATE', ['campo', 'email']),
    ];
    const moved = reorderFields(fields, 0, 2);
    assert.equal(moved[2].type, 'TEXT');
    assert.equal(moved[0].type, 'EMAIL');
  });
});

describe('Formulários Web — formulário do site e embed', () => {
  it('semeia o formulário equivalente ao HubSpot do site', () => {
    const repo = createInMemoryRepository();
    const form = repo.getWebFormById(SITE_CONTACT_FORM_ID);
    assert.ok(form);
    assert.equal(form?.externalHubSpotFormId, SITE_CONTACT_HUBSPOT_FORM_ID);
    assert.equal(form?.submitButtonText, 'Enviar');
    assert.equal(form?.redirectUrl, 'https://setatelecom.com.br/blog/');
    assert.equal(form?.requireLgpdConsent, true);
    const names = (form?.fields || []).map((f) => f.name);
    assert.deepEqual(
      names.filter((n) => n !== 'lgpdConsent'),
      ['firstName', 'companyName', 'email', 'phone', 'motivo', 'message']
    );
    const motivo = form?.fields.find((f) => f.name === 'motivo');
    assert.deepEqual(motivo?.options, [...SITE_CONTACT_MOTIVO_OPTIONS]);
  });

  it('gera snippet e runtime no estilo hbspt.forms.create', () => {
    const snippet = buildEmbedSnippet({
      origin: 'https://sti-hub.setatelecom.com.br',
      formId: SITE_CONTACT_FORM_ID,
    });
    assert.match(snippet, /StiHubForms\.create/);
    assert.match(snippet, /\/api\/public\/forms\/embed\.js/);
    assert.match(snippet, new RegExp(SITE_CONTACT_FORM_ID));
    const js = buildEmbedRuntimeJs();
    assert.match(js, /StiHubForms/);
    assert.match(js, /\/api\/public\/forms\/submit/);
    assert.match(js, /company_website/);
  });
});

describe('Formulários Web — submit público isolado', () => {
  beforeEach(() => resetPublicFormRateLimit());

  it('aceita o formulário do site, cria contato e não envia e-mail real', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const res = await handlePublicFormsRequest(
      {
        method: 'POST',
        pathname: '/api/public/forms/submit',
        origin: 'https://setatelecom.com.br',
        ip: '203.0.113.10',
        bodyText: JSON.stringify({
          formId: SITE_CONTACT_FORM_ID,
          values: {
            firstname: 'Ana Paula',
            company: 'Empresa Exemplo LTDA',
            email: 'ana.paula@exemplo.com.br',
            phone: '(11) 98888-0000',
            motivo: 'Locação',
            message: 'Preciso de um orçamento de switches.',
            lgpdConsent: 'true',
          },
        }),
      },
      publicDeps(router, repo)
    );
    assert.equal(res.status, 201);
    // Parecer CISO 30/11: a resposta publica traz so o aceite e o redirect (nada do CRM).
    const body = JSON.parse(res.body) as { data: Record<string, unknown> };
    assert.deepEqual(Object.keys(body.data).sort(), ['accepted', 'redirectUrl']);
    assert.equal(body.data.accepted, true);
    assert.equal(body.data.redirectUrl, 'https://setatelecom.com.br/blog/');
    const contact = repo.listContacts().find((c) => c.email === 'ana.paula@exemplo.com.br');
    assert.ok(contact);
    assert.ok(contact?.companyId);
    assert.equal(res.headers['Access-Control-Allow-Origin'], 'https://setatelecom.com.br');
  });

  it('honeypot devolve sucesso silencioso e não cria contato', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const before = repo.listContacts().length;
    const res = await handlePublicFormsRequest(
      {
        method: 'POST',
        pathname: '/api/public/forms/submit',
        origin: 'https://setatelecom.com.br',
        ip: '203.0.113.11',
        bodyText: JSON.stringify({
          formId: SITE_CONTACT_FORM_ID,
          values: {
            firstName: 'Bot',
            email: 'bot@spam.test',
            phone: '11999999999',
            motivo: 'Outros',
            lgpdConsent: 'true',
            [PUBLIC_FORM_HONEYPOT_FIELD]: 'http://spam.example',
          },
        }),
      },
      publicDeps(router, repo)
    );
    assert.equal(res.status, 201);
    assert.equal(repo.listContacts().length, before);
    assert.equal(repo.listContacts().some((c) => c.email === 'bot@spam.test'), false);
  });

  it('recusa formId inexistente ou inativo, sem cair no primeiro formulário', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const missing = await handlePublicFormsRequest(
      {
        method: 'POST',
        pathname: '/api/public/forms/submit',
        origin: 'https://setatelecom.com.br',
        ip: '203.0.113.12',
        bodyText: JSON.stringify({
          formId: 'form-nao-existe',
          values: { email: 'x@y.com', firstName: 'X', lgpdConsent: 'true', phone: '11', motivo: 'Outros' },
        }),
      },
      publicDeps(router, repo)
    );
    assert.equal(missing.status, 404);
    const form = repo.getWebFormById(SITE_CONTACT_FORM_ID)!;
    repo.updateWebForm(form.id, { isActive: false });
    const inactive = await handlePublicFormsRequest(
      {
        method: 'POST',
        pathname: '/api/public/forms/submit',
        origin: 'https://setatelecom.com.br',
        ip: '203.0.113.13',
        bodyText: JSON.stringify({
          formId: SITE_CONTACT_FORM_ID,
          values: { email: 'x@y.com', firstName: 'X', lgpdConsent: 'true', phone: '11', motivo: 'Outros' },
        }),
      },
      publicDeps(router, repo)
    );
    assert.equal(inactive.status, 404);
    const fallback = await router.dispatch({
      context: TRUSTED_INTERNAL_CONTEXT,
      method: 'POST',
      path: '/api/forms/submit',
      body: { values: { email: 'z@y.com', firstName: 'Z', lgpdConsent: 'true' } },
    });
    assert.equal(fallback.status, 400);
    assert.equal((fallback.body as { code?: string }).code, 'FORM_ID_REQUIRED');
  });

  it('exige opt-in LGPD real quando o formulário pede consentimento', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const res = await handlePublicFormsRequest(
      {
        method: 'POST',
        pathname: '/api/public/forms/submit',
        origin: 'https://setatelecom.com.br',
        ip: '203.0.113.14',
        bodyText: JSON.stringify({
          formId: SITE_CONTACT_FORM_ID,
          values: {
            firstName: 'Ana',
            email: 'ana.lgpd@exemplo.com.br',
            phone: '(11) 98888-0000',
            motivo: 'Vendas',
            lgpdConsent: 'false',
          },
        }),
      },
      publicDeps(router, repo)
    );
    assert.equal(res.status, 400);
    assert.equal(JSON.parse(res.body).code, 'LGPD_CONSENT_REQUIRED');
    assert.equal(isTruthyConsent(undefined), false);
  });

  it('aplica rate limit por IP no submit público', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const deps = publicDeps(router, repo);
    let last = 201;
    for (let i = 0; i < PUBLIC_FORM_SUBMIT_LIMIT.max + 1; i++) {
      const res = await handlePublicFormsRequest(
        {
          method: 'POST',
          pathname: '/api/public/forms/submit',
          origin: 'https://setatelecom.com.br',
          ip: '198.51.100.77',
          bodyText: JSON.stringify({
            formId: SITE_CONTACT_FORM_ID,
            values: {
              firstName: 'Rate',
              email: `rate.${i}@exemplo.com.br`,
              phone: '(11) 98888-0000',
              motivo: 'Outros',
              lgpdConsent: 'true',
            },
          }),
        },
        deps
      );
      last = res.status;
    }
    assert.equal(last, 429);
  });

  it('não inventa valor 145000 no auto-deal', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const form = repo.getWebFormById('form-enterprise-demo')!;
    repo.updateWebForm(form.id, { autoCreateDeal: true });
    const res = await router.dispatch({
      context: TRUSTED_INTERNAL_CONTEXT,
      method: 'POST',
      path: '/api/forms/submit',
      body: {
        formId: 'form-enterprise-demo',
        values: {
          firstName: 'Pedro',
          lastName: 'Lima',
          email: 'pedro.lima@novaempresa.com.br',
          phone: '(11) 91111-2222',
          jobTitle: 'Diretor',
          companyName: 'Nova Empresa',
          lgpdConsent: 'true',
        },
      },
    });
    assert.equal(res.status, 201);
    const deal = (res.body as { data: { deal: { value: number } } }).data.deal;
    assert.ok(deal);
    assert.equal(deal.value, 0);
  });
});

describe('Formulários Web — CRUD autenticado e RBAC fail-closed', () => {
  it('marketing pode criar, editar e excluir; vendedor é recusado', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const mkt = tokenFor('usr-seta-08', 'marketing@setatelecom.com.br', 'ANALISTA_MARKETING');
    const seller = tokenFor('usr-seta-03', 'marialuiza@setatelecom.com.br', 'VENDEDOR_SALES');

    const created = await router.dispatch({
      method: 'POST',
      path: '/api/forms',
      query: { ...HTTP, _sessionToken: mkt },
      body: {
        name: 'Form teste RBAC',
        title: 'Teste',
        fields: [{ name: 'email', label: 'E-mail', type: 'EMAIL', required: true }],
        submitButtonText: 'Enviar',
      },
    });
    assert.equal(created.status, 201);
    const id = (created.body as { data: { id: string } }).data.id;

    const patched = await router.dispatch({
      method: 'PATCH',
      path: `/api/forms/${id}`,
      query: { ...HTTP, _sessionToken: mkt },
      body: { submitButtonText: 'Enviar agora' },
    });
    assert.equal(patched.status, 200);
    assert.equal((patched.body as { data: { submitButtonText: string } }).data.submitButtonText, 'Enviar agora');

    const sellerPatch = await router.dispatch({
      method: 'PATCH',
      path: `/api/forms/${id}`,
      query: { ...HTTP, _sessionToken: seller },
      body: { submitButtonText: 'Hack' },
    });
    assert.equal(sellerPatch.status, 403);
    assert.equal((sellerPatch.body as { code?: string }).code, 'WEB_FORMS_FORBIDDEN');

    const sellerDelete = await router.dispatch({
      method: 'DELETE',
      path: `/api/forms/${id}`,
      query: { ...HTTP, _sessionToken: seller },
    });
    assert.equal(sellerDelete.status, 403);

    const deleted = await router.dispatch({
      method: 'DELETE',
      path: `/api/forms/${id}`,
      query: { ...HTTP, _sessionToken: mkt },
    });
    assert.equal(deleted.status, 200);
    assert.equal(repo.getWebFormById(id), undefined);
  });

  it('sem matriz de permissão, o acesso é negado (fail-closed)', () => {
    assert.equal(canAccessWebForms({}, 'view'), false);
    assert.equal(canAccessWebForms(null, 'edit'), false);
    assert.equal(
      canAccessWebForms(
        mergeWebFormsActor(
          {},
          { itemPermissions: { 'crm.marketing_lists_scoring_forms': { view: true, edit: false, delete: false } } }
        ),
        'edit'
      ),
      false
    );
  });
});

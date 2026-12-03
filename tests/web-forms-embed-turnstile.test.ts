// Embed de Formularios Web: Turnstile (sitekey publica + captchaToken) e evento de conversao
// seta_lead_form (so depois do aceite do backend). Sem rede e sem e-mail real: DOM falso + fetch falso.
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { buildEmbedRuntimeJs } from '../src/modules/web-forms/embed-runtime';
import {
  buildLeadEvent,
  normalizeLeadEmail,
  normalizePhoneBR,
  pickLeadFieldNames,
} from '../src/modules/web-forms/lead-conversion';
import { publicFormDefinition, publicTurnstileSiteKey } from '../src/modules/web-forms/form-fields';
import { handlePublicFormsRequest } from '../src/modules/web-forms/public-form-routes';
import {
  resetPublicFormRateLimit,
  TURNSTILE_DEFAULT_VERIFY_URL,
  verifyPublicFormCaptcha,
} from '../src/modules/web-forms/public-form-security';
import { buildSiteContactWebForm } from '../src/modules/web-forms/site-contact-form';

const NOW = '2026-12-03T12:00:00.000Z';
const SITEKEY = '0x4AAAAAAAtestSiteKey_public-1';

// ---------------------------------------------------------------- DOM falso minimo
class FakeEl {
  tag: string;
  attrs: Record<string, string> = {};
  children: FakeEl[] = [];
  style: Record<string, string> = {};
  listeners: Record<string, Array<(ev: unknown) => void>> = {};
  value = '';
  checked = false;
  required = false;
  disabled = false;
  textContent = '';
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(tag: string) {
    this.tag = tag;
  }
  setAttribute(k: string, v: string) {
    this.attrs[k] = v;
    if (k === 'value') this.value = v;
  }
  get name() {
    return this.attrs.name || '';
  }
  get type() {
    return this.attrs.type || '';
  }
  get src() {
    return this.attrs.src || '';
  }
  set src(v: string) {
    this.attrs.src = v;
  }
  set async(_v: boolean) {}
  set defer(_v: boolean) {}
  appendChild(c: FakeEl) {
    this.children.push(c);
    return c;
  }
  set innerHTML(_v: string) {
    this.children = [];
  }
  addEventListener(t: string, fn: (ev: unknown) => void) {
    (this.listeners[t] = this.listeners[t] || []).push(fn);
  }
  all(): FakeEl[] {
    return this.children.flatMap((c) => [c, ...c.all()]);
  }
  querySelectorAll(sel: string): FakeEl[] {
    if (sel === 'input[type=checkbox]') return this.all().filter((e) => e.tag === 'input' && e.type === 'checkbox');
    return [];
  }
  querySelector(sel: string): FakeEl | null {
    if (sel.startsWith('#')) return this.all().find((e) => e.attrs.id === sel.slice(1)) || null;
    return null;
  }
  field(name: string): FakeEl {
    const f = this.all().find((e) => e.name === name);
    assert.ok(f, `campo ${name} existe`);
    return f!;
  }
  text(): string {
    return [this.textContent, ...this.children.map((c) => c.text())].join(' ');
  }
}

interface Harness {
  win: any;
  mount: FakeEl;
  fetchCalls: Array<{ url: string; init?: any }>;
  timeouts: number[];
  scripts: FakeEl[];
  turnstile: { renders: any[]; resets: number };
  form(): FakeEl;
  submit(): Promise<void>;
  tick(): Promise<void>;
  respondSubmit: (r: { ok: boolean; status: number; json: any }) => void;
  pendingSubmit: () => boolean;
}

const tick = () => new Promise<void>((r) => setImmediate(r));

function boot(opts: { definition: any; submitResponse?: { ok: boolean; status: number; json: any }; holdSubmit?: boolean; turnstileLoads?: boolean }): Harness {
  const mount = new FakeEl('div');
  const scripts: FakeEl[] = [];
  const fetchCalls: Array<{ url: string; init?: any }> = [];
  const timeouts: number[] = [];
  const turnstile = { renders: [] as any[], resets: 0 };
  let releaseSubmit: ((r: any) => void) | null = null;
  const win: Record<string, any> = { location: { pathname: '/solicitar-orcamento', origin: 'https://setatelecom.com.br', href: '' } };
  const document = {
    currentScript: null,
    head: {
      appendChild(s: FakeEl) {
        scripts.push(s);
        setImmediate(() => {
          if (opts.turnstileLoads === false) return s.onerror && s.onerror();
          win.turnstile = {
            render(_box: FakeEl, o: any) {
              turnstile.renders.push(o);
              return 'w' + turnstile.renders.length;
            },
            reset() {
              turnstile.resets++;
            },
          };
          s.onload && s.onload();
        });
        return s;
      },
    },
    documentElement: { appendChild() {} },
    getElementsByTagName: () => [],
    createElement: (t: string) => new FakeEl(t),
    querySelector: (sel: string) => (sel === '#stihub-form' ? mount : null),
  };
  const fetchFn = (url: string, init?: any) => {
    fetchCalls.push({ url, init });
    if (!init || !init.method || init.method === 'GET') {
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ data: opts.definition }) });
    }
    const respond = (r: any) => ({ ok: r.ok, status: r.status, json: async () => r.json });
    if (opts.holdSubmit) return new Promise((res) => (releaseSubmit = (r: any) => res(respond(r))));
    return Promise.resolve(respond(opts.submitResponse || { ok: true, status: 201, json: { data: { accepted: true, redirectUrl: null } } }));
  };
  class FakeFormData {
    private entries: Array<[string, string]> = [];
    constructor(form: FakeEl) {
      for (const e of form.all()) {
        if (!e.name || e.tag === 'button') continue;
        if (e.type === 'checkbox' && !e.checked) continue;
        this.entries.push([e.name, e.value]);
      }
    }
    forEach(cb: (v: string, k: string) => void) {
      this.entries.forEach(([k, v]) => cb(v, k));
    }
  }
  win.window = win;
  const ctx = vm.createContext({
    window: win,
    document,
    fetch: fetchFn,
    FormData: FakeFormData,
    URL,
    Promise,
    Object,
    String,
    Array,
    JSON,
    Error,
    setTimeout: (fn: () => void, ms: number) => {
      timeouts.push(ms);
      fn();
    },
  });
  vm.runInContext(buildEmbedRuntimeJs(), ctx);
  win.StiHubForms.create({ formId: 'form-site-contato', portalOrigin: 'https://sti-hub.setatelecom.com.br', target: '#stihub-form' });
  const h: Harness = {
    win,
    mount,
    fetchCalls,
    timeouts,
    scripts,
    turnstile,
    form: () => mount.all().find((e) => e.tag === 'form')!,
    async submit() {
      const ev = { preventDefault() {} };
      for (const fn of h.form().listeners.submit || []) fn(ev);
      await tick();
      await tick();
    },
    tick,
    respondSubmit: (r) => releaseSubmit && releaseSubmit(r),
    pendingSubmit: () => releaseSubmit !== null,
  };
  return h;
}

function fillForm(h: Harness, over: Record<string, string> = {}) {
  const f = h.form();
  const vals: Record<string, string> = {
    firstName: 'Maria Souza',
    email: '  Maria.Souza@Empresa.COM.br ',
    phone: '(11) 98765-4321',
    lgpdConsent: 'true',
    ...over,
  };
  for (const [k, v] of Object.entries(vals)) {
    const el = f.field(k);
    if (el.type === 'checkbox') el.checked = v === 'true';
    else el.value = v;
  }
}

function postedBody(h: Harness): any {
  const post = h.fetchCalls.find((c) => c.init && c.init.method === 'POST');
  return post ? JSON.parse(post.init.body) : null;
}

const siteDef = (env: NodeJS.ProcessEnv = {}) => publicFormDefinition(buildSiteContactWebForm(NOW), env);

// ---------------------------------------------------------------- testes
describe('normalizePhoneBR (implementacao unica do embed)', () => {
  it('remove nao-digitos, remove 0 inicial e prefixa 55', () => {
    assert.equal(normalizePhoneBR('(11) 98765-4321'), '+5511987654321');
    assert.equal(normalizePhoneBR('11 3333-4444'), '+551133334444');
    assert.equal(normalizePhoneBR('011 98765-4321'), '+5511987654321');
    assert.equal(normalizePhoneBR('0 (21) 2222-3333'), '+552122223333');
    assert.equal(normalizePhoneBR('+55 11 98765-4321'), '+5511987654321');
    assert.equal(normalizePhoneBR('5511987654321'), '+5511987654321');
    assert.equal(normalizePhoneBR('55 11 3333-4444'), '+551133334444');
  });
  it('DDD 55 (RS) sem codigo do pais ganha o prefixo; vazio continua vazio', () => {
    assert.equal(normalizePhoneBR('(55) 99999-1234'), '+5555999991234');
    assert.equal(normalizePhoneBR('55 3222-1234'), '+555532221234');
    assert.equal(normalizePhoneBR(''), '');
    assert.equal(normalizePhoneBR(null), '');
    assert.equal(normalizePhoneBR(undefined), '');
    assert.equal(normalizePhoneBR('abc'), '');
  });
  it('e-mail: trim e minusculas', () => {
    assert.equal(normalizeLeadEmail('  Maria.Souza@Empresa.COM.br '), 'maria.souza@empresa.com.br');
    assert.equal(normalizeLeadEmail(undefined), '');
  });
});

describe('campos reais do formulario e deteccao por tipo/nome', () => {
  it('o formulario do site usa email (EMAIL) e phone (PHONE)', () => {
    const def = siteDef();
    assert.deepEqual(pickLeadFieldNames(def.fields), { email: 'email', phone: 'phone' });
  });
  it('detecta por tipo mesmo com nome diferente, e por nome quando o tipo e TEXT', () => {
    assert.deepEqual(
      pickLeadFieldNames([{ name: 'contato_mail', type: 'EMAIL' }, { name: 'whats', type: 'PHONE' }]),
      { email: 'contato_mail', phone: 'whats' }
    );
    assert.deepEqual(
      pickLeadFieldNames([{ name: 'E-mail', type: 'TEXT' }, { name: 'Telefone', type: 'TEXT' }]),
      { email: 'E-mail', phone: 'Telefone' }
    );
    assert.deepEqual(pickLeadFieldNames([{ name: 'tel' }, { name: 'celular' }]), { email: '', phone: 'tel' });
    assert.deepEqual(pickLeadFieldNames(undefined), { email: '', phone: '' });
  });
  it('buildLeadEvent monta o payload exato', () => {
    const evt = buildLeadEvent(siteDef().fields, { email: ' A@B.Com ', phone: '(11) 98765-4321', message: 'x' }, '/contato');
    assert.deepEqual({ ...evt }, {
      event: 'seta_lead_form',
      lead_email: 'a@b.com',
      lead_phone: '+5511987654321',
      lead_page: '/contato',
    });
  });
});

describe('servidor: sitekey publica e verify URL padrao', () => {
  beforeEach(() => resetPublicFormRateLimit());
  it('sem a env a definicao nao traz sitekey (comportamento atual)', () => {
    assert.equal(siteDef({}).turnstileSiteKey, null);
    assert.equal(siteDef({ STI_HUB_FORMS_TURNSTILE_SITEKEY: '   ' }).turnstileSiteKey, null);
  });
  it('com a env a definicao publica traz a sitekey; formato invalido e ignorado', () => {
    assert.equal(siteDef({ STI_HUB_FORMS_TURNSTILE_SITEKEY: ` ${SITEKEY} ` }).turnstileSiteKey, SITEKEY);
    assert.equal(publicTurnstileSiteKey({ STI_HUB_FORMS_TURNSTILE_SITEKEY: 'a b"<script>' }), null);
  });
  it('GET da definicao publica usa a env do handler e nunca devolve o segredo', async () => {
    const form = buildSiteContactWebForm(NOW);
    const env = { STI_HUB_FORMS_TURNSTILE_SITEKEY: SITEKEY, STI_HUB_FORMS_CAPTCHA_SECRET: 'segredo-que-nao-pode-vazar' } as NodeJS.ProcessEnv;
    const r = await handlePublicFormsRequest(
      { method: 'GET', pathname: '/api/public/forms/form-site-contato', ip: '203.0.113.7' },
      { getForm: () => form, env, submit: async () => ({ status: 201, body: {} }) }
    );
    assert.equal(r.status, 200);
    assert.equal(JSON.parse(r.body).data.turnstileSiteKey, SITEKEY);
    assert.ok(!r.body.includes('segredo-que-nao-pode-vazar'));
    const r2 = await handlePublicFormsRequest(
      { method: 'GET', pathname: '/api/public/forms/form-site-contato', ip: '203.0.113.7' },
      { getForm: () => form, env: {} as NodeJS.ProcessEnv, submit: async () => ({ status: 201, body: {} }) }
    );
    assert.equal(JSON.parse(r2.body).data.turnstileSiteKey, null);
  });
  it('com segredo e sem verify URL usa o siteverify da Cloudflare', async () => {
    let endpoint = '';
    const fakeFetch = (async (url: string) => {
      endpoint = url;
      return { json: async () => ({ success: true }) };
    }) as unknown as typeof fetch;
    const r = await verifyPublicFormCaptcha({ token: 'tok', env: { STI_HUB_FORMS_CAPTCHA_SECRET: 's' } as NodeJS.ProcessEnv, fetch: fakeFetch });
    assert.equal(r.ok, true);
    assert.equal(endpoint, TURNSTILE_DEFAULT_VERIFY_URL);
    assert.equal(TURNSTILE_DEFAULT_VERIFY_URL, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
  });
  it('verify URL configurada continua valendo; sem segredo o captcha segue pulado', async () => {
    let endpoint = '';
    const fakeFetch = (async (url: string) => {
      endpoint = url;
      return { json: async () => ({ success: false }) };
    }) as unknown as typeof fetch;
    const r = await verifyPublicFormCaptcha({
      token: 'tok',
      env: { STI_HUB_FORMS_CAPTCHA_SECRET: 's', STI_HUB_FORMS_CAPTCHA_VERIFY_URL: 'https://verify.example.test/x' } as NodeJS.ProcessEnv,
      fetch: fakeFetch,
    });
    assert.equal(r.ok, false);
    assert.equal(endpoint, 'https://verify.example.test/x');
    assert.deepEqual(await verifyPublicFormCaptcha({ env: {} as NodeJS.ProcessEnv }), { ok: true, skipped: true });
  });
});

describe('embed.js: texto servido', () => {
  it('e JS valido, carrega o api.js do Turnstile com render explicito e usa o mesmo codigo de conversao', () => {
    const js = buildEmbedRuntimeJs();
    assert.doesNotThrow(() => new vm.Script(js));
    assert.ok(js.includes('https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'));
    assert.ok(js.includes("'seta_lead_form'"));
    assert.equal(js.split('function normalizePhoneBR').length - 1, 1, 'uma unica definicao da normalizacao');
    assert.ok(!js.includes('gtag('), 'dados pessoais so vao ao dataLayer');
  });
});

describe('embed.js sem sitekey (comportamento atual)', () => {
  it('nao carrega o Turnstile e nao envia captchaToken; o evento so sai depois do aceite', async () => {
    const h = boot({ definition: siteDef({}), holdSubmit: true });
    await h.tick();
    await h.tick();
    assert.equal(h.scripts.length, 0);
    fillForm(h);
    await h.submit(); // clique: o POST fica pendente
    assert.ok(h.pendingSubmit());
    assert.equal(h.win.dataLayer, undefined, 'nada no dataLayer enquanto o backend nao respondeu');
    const body = postedBody(h);
    assert.equal(body.captchaToken, undefined);
    assert.equal('captchaToken' in body, false);
    h.respondSubmit({ ok: true, status: 201, json: { data: { accepted: true, redirectUrl: null } } });
    await h.tick();
    await h.tick();
    assert.equal(h.win.dataLayer.length, 1);
    assert.deepEqual({ ...h.win.dataLayer[0] }, {
      event: 'seta_lead_form',
      lead_email: 'maria.souza@empresa.com.br',
      lead_phone: '+5511987654321',
      lead_page: '/solicitar-orcamento',
    });
    // O formulario do site tem redirectUrl: depois do push o embed navega (com a folga do GTM).
    assert.equal(h.win.location.href, 'https://setatelecom.com.br/blog/');
  });

  it('sem redirectUrl mostra a mensagem de agradecimento depois do push', async () => {
    const h = boot({ definition: { ...siteDef({}), redirectUrl: null } });
    await h.tick();
    await h.tick();
    fillForm(h);
    await h.submit();
    assert.equal(h.win.dataLayer.length, 1);
    assert.match(h.form().text(), /Recebemos o seu pedido/);
  });

  it('erro do backend (400/502) ou de rede: nenhum push e o botao volta', async () => {
    for (const resp of [
      { ok: false, status: 400, json: { error: 'Preencha os campos obrigatórios.', code: 'REQUIRED_FIELDS' } },
      { ok: false, status: 502, json: { error: 'Não foi possível enviar o formulário.' } },
    ]) {
      const h = boot({ definition: siteDef({}), submitResponse: resp });
      await h.tick();
      await h.tick();
      fillForm(h);
      await h.submit();
      assert.equal(h.win.dataLayer, undefined);
      assert.match(h.form().text(), /Preencha|Não foi possível/);
      const btn = h.form().all().find((e) => e.tag === 'button')!;
      assert.equal(btn.disabled, false);
    }
  });

  it('honeypot preenchido (o servidor aceita de proposito): nao conta como lead', async () => {
    const h = boot({ definition: siteDef({}) });
    await h.tick();
    await h.tick();
    fillForm(h);
    h.form().field('company_website').value = 'http://spam.example';
    await h.submit();
    assert.equal(postedBody(h).values.company_website, 'http://spam.example');
    assert.equal(h.win.dataLayer, undefined);
  });

  it('com redirect, o evento sai antes e a navegacao espera uma folga; sem push nao ha espera', async () => {
    const h = boot({
      definition: siteDef({}),
      submitResponse: { ok: true, status: 201, json: { data: { accepted: true, redirectUrl: 'https://setatelecom.com.br/blog/' } } },
    });
    await h.tick();
    await h.tick();
    fillForm(h);
    await h.submit();
    assert.equal(h.win.dataLayer.length, 1);
    assert.deepEqual(h.timeouts, [400]);
    assert.equal(h.win.location.href, 'https://setatelecom.com.br/blog/');
  });

  it('dataLayer ja existente e preservado (push, nao substitui)', async () => {
    const h = boot({ definition: siteDef({}) });
    await h.tick();
    await h.tick();
    h.win.dataLayer = [{ event: 'gtm.js' }];
    fillForm(h);
    await h.submit();
    assert.equal(h.win.dataLayer.length, 2);
    assert.equal(h.win.dataLayer[0].event, 'gtm.js');
    assert.equal(h.win.dataLayer[1].event, 'seta_lead_form');
  });
});

describe('embed.js com sitekey (Turnstile)', () => {
  it('carrega o api.js uma vez, renderiza com a sitekey e envia captchaToken no submit', async () => {
    const h = boot({ definition: siteDef({ STI_HUB_FORMS_TURNSTILE_SITEKEY: SITEKEY }) });
    await h.tick();
    await h.tick();
    await h.tick();
    assert.equal(h.scripts.length, 1);
    assert.equal(h.scripts[0].src, 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit');
    assert.equal(h.turnstile.renders.length, 1);
    assert.equal(h.turnstile.renders[0].sitekey, SITEKEY);
    h.turnstile.renders[0].callback('token-de-teste-1');
    fillForm(h);
    await h.submit();
    assert.equal(postedBody(h).captchaToken, 'token-de-teste-1');
    assert.equal(h.win.dataLayer.length, 1);
    assert.equal(h.win.dataLayer[0].event, 'seta_lead_form');
  });

  it('sem token resolvido nao envia nada nem dispara conversao', async () => {
    const h = boot({ definition: siteDef({ STI_HUB_FORMS_TURNSTILE_SITEKEY: SITEKEY }) });
    await h.tick();
    await h.tick();
    await h.tick();
    fillForm(h);
    await h.submit();
    assert.equal(postedBody(h), null);
    assert.equal(h.win.dataLayer, undefined);
    assert.match(h.form().text(), /verificação anti-spam/);
  });

  it('token expirado volta a exigir verificacao', async () => {
    const h = boot({ definition: siteDef({ STI_HUB_FORMS_TURNSTILE_SITEKEY: SITEKEY }) });
    await h.tick();
    await h.tick();
    await h.tick();
    h.turnstile.renders[0].callback('tok-a');
    h.turnstile.renders[0]['expired-callback']();
    fillForm(h);
    await h.submit();
    assert.equal(postedBody(h), null);
    h.turnstile.renders[0].callback('tok-b');
    await h.submit();
    assert.equal(postedBody(h).captchaToken, 'tok-b');
  });

  it('recusa do servidor (ex.: CAPTCHA_FAILED): sem push, token descartado e widget reiniciado', async () => {
    const h = boot({
      definition: siteDef({ STI_HUB_FORMS_TURNSTILE_SITEKEY: SITEKEY }),
      submitResponse: { ok: false, status: 400, json: { error: 'Falha na verificação anti-spam.', code: 'CAPTCHA_FAILED' } },
    });
    await h.tick();
    await h.tick();
    await h.tick();
    h.turnstile.renders[0].callback('tok-usado');
    fillForm(h);
    await h.submit();
    assert.equal(h.win.dataLayer, undefined);
    assert.equal(h.turnstile.resets, 1);
    assert.match(h.form().text(), /Falha na verificação anti-spam/);
    const before = h.fetchCalls.length;
    await h.submit(); // token foi descartado: nao reenvia o mesmo
    assert.equal(h.fetchCalls.length, before);
  });

  it('error-callback do Turnstile mostra o erro e bloqueia o envio', async () => {
    const h = boot({ definition: siteDef({ STI_HUB_FORMS_TURNSTILE_SITEKEY: SITEKEY }) });
    await h.tick();
    await h.tick();
    await h.tick();
    h.turnstile.renders[0]['error-callback']();
    assert.match(h.form().text(), /verificação anti-spam/);
    fillForm(h);
    await h.submit();
    assert.equal(postedBody(h), null);
    assert.equal(h.win.dataLayer, undefined);
  });

  it('falha ao carregar o api.js: mostra o erro e nao envia', async () => {
    const h = boot({ definition: siteDef({ STI_HUB_FORMS_TURNSTILE_SITEKEY: SITEKEY }), turnstileLoads: false });
    await h.tick();
    await h.tick();
    await h.tick();
    assert.match(h.form().text(), /carregar a verificação anti-spam/);
    fillForm(h);
    await h.submit();
    assert.equal(postedBody(h), null);
    assert.equal(h.win.dataLayer, undefined);
  });
});

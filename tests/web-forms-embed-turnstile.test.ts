// Embed de Formularios Web: Turnstile (sitekey publica + captchaToken) e evento de conversao
// seta_lead_form (so depois do aceite do backend). Sem rede e sem e-mail real: DOM falso + fetch falso.
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { buildEmbedRuntimeJs } from '../src/modules/web-forms/embed-runtime';
import { buildLeadEvent } from '../src/modules/web-forms/lead-conversion';
import { publicFormDefinition, publicTurnstileSiteKey } from '../src/modules/web-forms/form-fields';
import { handlePublicFormsRequest } from '../src/modules/web-forms/public-form-routes';
import {
  captchaConfigIssue,
  resetCaptchaConfigWarn,
  resetPublicFormRateLimit,
  TURNSTILE_DEFAULT_VERIFY_URL,
  verifyPublicFormCaptcha,
  warnCaptchaConfigOnce,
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
describe('evento seta_lead_form: sem dado pessoal (LGPD)', () => {
  it('buildLeadEvent leva so id, nome do formulario, status e caminho', () => {
    const evt = buildLeadEvent({ id: 'form-site-contato', title: 'Fale com a Seta' }, '/contato');
    assert.deepEqual({ ...evt }, {
      event: 'seta_lead_form',
      form_id: 'form-site-contato',
      form_name: 'Fale com a Seta',
      lead_status: 'submitted',
      lead_page: '/contato',
    });
  });
  it('limita o tamanho dos campos e tolera entrada vazia', () => {
    const evt = buildLeadEvent({ id: 'x'.repeat(500), title: 'y'.repeat(500) }, 'z'.repeat(500));
    assert.equal(evt.form_id.length, 100);
    assert.equal(evt.form_name.length, 120);
    assert.equal(evt.lead_page.length, 200);
    assert.deepEqual({ ...buildLeadEvent(undefined) }, { event: 'seta_lead_form', form_id: '', form_name: '', lead_status: 'submitted', lead_page: '' });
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
      return { json: async () => ({ success: true, hostname: 'setatelecom.com.br' }) };
    }) as unknown as typeof fetch;
    const r = await verifyPublicFormCaptcha({ token: 'tok', env: { STI_HUB_FORMS_CAPTCHA_SECRET: 's' } as NodeJS.ProcessEnv, fetch: fakeFetch });
    assert.equal(r.ok, true);
    assert.equal(endpoint, TURNSTILE_DEFAULT_VERIFY_URL);
    assert.equal(TURNSTILE_DEFAULT_VERIFY_URL, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
  });
  it('sem segredo o captcha segue pulado', async () => {
    assert.deepEqual(await verifyPublicFormCaptcha({ env: {} as NodeJS.ProcessEnv }), { ok: true, skipped: true });
  });
});

describe('servidor: siteverify fechado (CISO 03/12)', () => {
  const env = (extra: Record<string, string> = {}) => ({ STI_HUB_FORMS_CAPTCHA_SECRET: 'seg-secreto', ...extra }) as NodeJS.ProcessEnv;
  const fetchOf = (payload: unknown, calls: Array<{ url: string; init: any }> = []) =>
    (async (url: string, init: any) => {
      calls.push({ url, init });
      return { json: async () => payload };
    }) as unknown as typeof fetch;

  it('verify URL por env so vale para https no host da Cloudflare (sem SSRF, segredo nao sai)', async () => {
    for (const bad of [
      'https://verify.example.test/x',
      'http://challenges.cloudflare.com/turnstile/v0/siteverify',
      'https://challenges.cloudflare.com.evil.test/x',
      'https://user:pw@challenges.cloudflare.com/x',
      'http://169.254.169.254/latest/meta-data',
      'file:///etc/passwd',
      'not a url',
    ]) {
      const calls: Array<{ url: string; init: any }> = [];
      const r = await verifyPublicFormCaptcha({
        token: 'tok',
        env: env({ STI_HUB_FORMS_CAPTCHA_VERIFY_URL: bad }),
        fetch: fetchOf({ success: true, hostname: 'setatelecom.com.br' }, calls),
      });
      assert.equal(r.ok, false, bad);
      assert.equal(r.error, 'CAPTCHA_NOT_CONFIGURED', bad);
      assert.equal(calls.length, 0, `nenhuma chamada para ${bad}`);
    }
    const calls: Array<{ url: string; init: any }> = [];
    const ok = await verifyPublicFormCaptcha({
      token: 'tok',
      env: env({ STI_HUB_FORMS_CAPTCHA_VERIFY_URL: 'https://challenges.cloudflare.com/turnstile/v0/siteverify' }),
      fetch: fetchOf({ success: true, hostname: 'www.setatelecom.com.br' }, calls),
    });
    assert.equal(ok.ok, true);
    assert.equal(calls[0].init.redirect, 'error');
    assert.ok(calls[0].init.signal, 'timeout via AbortSignal');
  });

  it('token ausente, nao-string ou acima de 2048 caracteres: recusa sem chamar a Cloudflare', async () => {
    const calls: Array<{ url: string; init: any }> = [];
    const f = fetchOf({ success: true, hostname: 'setatelecom.com.br' }, calls);
    assert.equal((await verifyPublicFormCaptcha({ token: '', env: env(), fetch: f })).error, 'CAPTCHA_REQUIRED');
    assert.equal((await verifyPublicFormCaptcha({ token: { a: 1 } as unknown as string, env: env(), fetch: f })).error, 'CAPTCHA_REQUIRED');
    assert.equal((await verifyPublicFormCaptcha({ token: 'a'.repeat(2049), env: env(), fetch: f })).ok, false);
    assert.equal(calls.length, 0);
    assert.equal((await verifyPublicFormCaptcha({ token: 'a'.repeat(2048), env: env(), fetch: f })).ok, true);
  });

  it('confere o hostname do token: ausente ou fora da lista recusa', async () => {
    const run = (payload: unknown) => verifyPublicFormCaptcha({ token: 't', env: env(), fetch: fetchOf(payload) });
    assert.equal((await run({ success: true, hostname: 'setatelecom.com.br' })).ok, true);
    assert.equal((await run({ success: true, hostname: 'SETATELECOM.com.br' })).ok, true);
    assert.equal((await run({ success: true, hostname: 'evil.example' })).error, 'CAPTCHA_HOSTNAME_MISMATCH');
    assert.equal((await run({ success: true })).error, 'CAPTCHA_HOSTNAME_MISMATCH');
    assert.equal((await run({ success: false, hostname: 'setatelecom.com.br' })).error, 'CAPTCHA_FAILED');
    assert.equal((await run(null)).error, 'CAPTCHA_FAILED');
  });

  it('falha fechada: erro de rede, JSON invalido e timeout', async () => {
    const boom = (async () => { throw new Error('net'); }) as unknown as typeof fetch;
    assert.equal((await verifyPublicFormCaptcha({ token: 't', env: env(), fetch: boom })).error, 'CAPTCHA_VERIFY_FAILED');
    const badJson = (async () => ({ json: async () => { throw new Error('json'); } })) as unknown as typeof fetch;
    assert.equal((await verifyPublicFormCaptcha({ token: 't', env: env(), fetch: badJson })).error, 'CAPTCHA_VERIFY_FAILED');
  });

  it('timeout: fetch que nunca responde e abortado e recusa (5 s)', async () => {
    const realSetTimeout = global.setTimeout;
    let aborted = false;
    (global as any).setTimeout = (fn: () => void, _ms: number) => realSetTimeout(fn, 5);
    try {
      const hang = ((_u: string, init: any) => {
        init.signal.addEventListener('abort', () => { aborted = true; });
        return new Promise(() => {});
      }) as unknown as typeof fetch;
      const r = await verifyPublicFormCaptcha({ token: 't', env: env(), fetch: hang });
      assert.equal(r.ok, false);
      assert.equal(r.error, 'CAPTCHA_VERIFY_FAILED');
      assert.equal(aborted, true);
    } finally {
      global.setTimeout = realSetTimeout;
    }
  });

  it('o segredo nunca vai ao cliente: nem na definicao, nem no erro, nem no embed.js', async () => {
    const form = buildSiteContactWebForm(NOW);
    const e = env({ STI_HUB_FORMS_TURNSTILE_SITEKEY: SITEKEY });
    const calls: Array<{ url: string; init: any }> = [];
    const r = await handlePublicFormsRequest(
      { method: 'POST', pathname: '/api/public/forms/submit', ip: '203.0.113.9', bodyText: JSON.stringify({ formId: form.id, captchaToken: 'tok', values: { email: 'a@b.com' } }) },
      { getForm: () => form, env: e, fetch: fetchOf({ success: false }, calls), submit: async () => ({ status: 201, body: {} }) }
    );
    assert.equal(r.status, 400);
    assert.ok(!r.body.includes('seg-secreto'));
    assert.ok(!buildEmbedRuntimeJs().includes('seg-secreto'));
    assert.ok(String(calls[0].init.body).includes('seg-secreto'), 'o segredo so vai no corpo do POST ao siteverify');
  });
});

describe('servidor: config inconsistente detectada e logada, sem valores', () => {
  beforeEach(() => resetCaptchaConfigWarn());
  it('classifica as combinacoes', () => {
    assert.equal(captchaConfigIssue({} as NodeJS.ProcessEnv), null);
    assert.equal(captchaConfigIssue({ STI_HUB_FORMS_CAPTCHA_SECRET: 's' } as NodeJS.ProcessEnv), 'SECRET_WITHOUT_SITEKEY');
    assert.equal(captchaConfigIssue({ STI_HUB_FORMS_TURNSTILE_SITEKEY: SITEKEY } as NodeJS.ProcessEnv), 'SITEKEY_WITHOUT_SECRET');
    assert.equal(
      captchaConfigIssue({ STI_HUB_FORMS_CAPTCHA_SECRET: 's', STI_HUB_FORMS_TURNSTILE_SITEKEY: SITEKEY } as NodeJS.ProcessEnv),
      null
    );
    assert.equal(
      captchaConfigIssue({ STI_HUB_FORMS_CAPTCHA_SECRET: 's', STI_HUB_FORMS_TURNSTILE_SITEKEY: SITEKEY, STI_HUB_FORMS_CAPTCHA_VERIFY_URL: 'https://x.test/' } as NodeJS.ProcessEnv),
      'VERIFY_URL_NOT_ALLOWED'
    );
  });
  it('loga no maximo 1x a cada 10 min e nunca o valor do segredo', () => {
    const logs: string[] = [];
    const orig = console.warn;
    console.warn = (...a: unknown[]) => { logs.push(a.join(' ')); };
    try {
      const e = { STI_HUB_FORMS_CAPTCHA_SECRET: 'seg-secreto-xyz' } as NodeJS.ProcessEnv;
      warnCaptchaConfigOnce(e, 1_000_000);
      warnCaptchaConfigOnce(e, 1_000_500);
      warnCaptchaConfigOnce(e, 1_000_000 + 11 * 60 * 1000);
      warnCaptchaConfigOnce({} as NodeJS.ProcessEnv, 9_000_000_000);
    } finally {
      console.warn = orig;
    }
    assert.equal(logs.length, 2);
    assert.match(logs[0], /SECRET_WITHOUT_SITEKEY/);
    assert.ok(!logs.join('').includes('seg-secreto-xyz'));
  });
  it('sem nenhuma env (producao hoje): nada e logado e o captcha e pulado', async () => {
    const logs: string[] = [];
    const orig = console.warn;
    console.warn = (...a: unknown[]) => { logs.push(a.join(' ')); };
    try {
      warnCaptchaConfigOnce({} as NodeJS.ProcessEnv);
    } finally {
      console.warn = orig;
    }
    assert.equal(logs.length, 0);
  });
});

describe('embed.js: texto servido', () => {
  it('e JS valido, carrega o api.js do Turnstile com render explicito e usa o mesmo codigo de conversao', () => {
    const js = buildEmbedRuntimeJs();
    assert.doesNotThrow(() => new vm.Script(js));
    assert.ok(js.includes('https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'));
    assert.ok(js.includes("'seta_lead_form'"));
    assert.equal(js.split('function buildLeadEvent').length - 1, 1, 'uma unica definicao do evento');
    assert.ok(!/lead_email|lead_phone|normalizePhone|normalizeEmail/.test(js), 'nenhum dado pessoal no evento');
    const srcs = js.match(/https?:\/\/[a-z0-9.-]+/gi) || [];
    assert.deepEqual([...new Set(srcs)], ['https://challenges.cloudflare.com'], 'unico host externo no embed');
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
    const evt = { ...h.win.dataLayer[0] };
    assert.deepEqual(Object.keys(evt).sort(), ['event', 'form_id', 'form_name', 'lead_page', 'lead_status']);
    assert.equal(evt.event, 'seta_lead_form');
    assert.equal(evt.lead_page, '/solicitar-orcamento');
    const dump = JSON.stringify(h.win.dataLayer);
    assert.ok(!/maria|empresa\.com|98765|4321/i.test(dump), 'nenhum dado pessoal no dataLayer');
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

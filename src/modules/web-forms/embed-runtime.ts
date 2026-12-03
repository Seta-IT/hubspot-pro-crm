import { LEAD_CONVERSION_RUNTIME_JS } from './lead-conversion';

export const STI_HUB_FORMS_GLOBAL = 'StiHubForms';

export function defaultPublicFormsOrigin(env: NodeJS.ProcessEnv = process.env): string {
  const configured = String(env.STI_HUB_PUBLIC_ORIGIN || '').trim().replace(/\/+$/, '');
  if (configured) return configured;
  return '';
}

export function buildEmbedSnippet(input: { origin: string; formId: string; target?: string }): string {
  const origin = String(input.origin || '').replace(/\/+$/, '');
  const formId = String(input.formId || '').replace(/"/g, '');
  const target = input.target || '#stihub-form';
  const targetId = target.startsWith('#') ? target.slice(1) : target;
  return `<!-- STI-hub — Formulário Web -->
<div id="${targetId}"></div>
<script charset="utf-8" src="${origin}/api/public/forms/embed.js"></script>
<script>
  StiHubForms.create({
    portalOrigin: "${origin}",
    formId: "${formId}",
    target: "#${targetId}"
  });
</script>`;
}

/** Runtime público (widget JS, não iframe), no estilo hbspt.forms.create. */
export function buildEmbedRuntimeJs(): string {
  return `(function (root) {
  var GLOBAL = 'StiHubForms';
  var HP = 'company_website';
  var TURNSTILE_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
  var turnstileLoading = null;
${LEAD_CONVERSION_RUNTIME_JS}
  // Carrega o api.js do Turnstile uma unica vez (render explicito). Resolve com o objeto turnstile.
  function loadTurnstile() {
    if (root.turnstile && typeof root.turnstile.render === 'function') return Promise.resolve(root.turnstile);
    if (turnstileLoading) return turnstileLoading;
    turnstileLoading = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = TURNSTILE_SRC;
      s.async = true;
      s.defer = true;
      s.onload = function () {
        if (root.turnstile && typeof root.turnstile.render === 'function') resolve(root.turnstile);
        else { turnstileLoading = null; reject(new Error('turnstile')); }
      };
      s.onerror = function () { turnstileLoading = null; reject(new Error('turnstile')); };
      (document.head || document.documentElement).appendChild(s);
    });
    return turnstileLoading;
  }
  function qs(sel, el) { return (el || document).querySelector(sel); }
  function attr(el, name, val) { el.setAttribute(name, val); }
  function el(tag, attrs, children) {
    var n = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (k === 'style' && typeof attrs[k] === 'object') {
        Object.keys(attrs[k]).forEach(function (sk) { n.style[sk] = attrs[k][sk]; });
      } else if (k === 'text') { n.textContent = attrs[k]; }
      else if (attrs[k] !== undefined && attrs[k] !== null) { attr(n, k, String(attrs[k])); }
    });
    (children || []).forEach(function (c) { if (c) n.appendChild(c); });
    return n;
  }
  function originFrom(scriptSrc, explicit) {
    if (explicit) return String(explicit).replace(/\\/+$/, '');
    try { return new URL(scriptSrc, root.location && root.location.href).origin; } catch (e) { return (root.location && root.location.origin) || ''; }
  }
  function currentScript() {
    if (document.currentScript && document.currentScript.src) return document.currentScript.src;
    var scripts = document.getElementsByTagName('script');
    for (var i = scripts.length - 1; i >= 0; i--) {
      if (scripts[i].src && /\\/api\\/public\\/forms\\/embed\\.js/.test(scripts[i].src)) return scripts[i].src;
    }
    return '';
  }
  function applyBaseStyles(box) {
    box.style.fontFamily = 'Arial, Helvetica, sans-serif';
    box.style.color = '#0f172a';
    box.style.maxWidth = '640px';
  }
  function fieldWrap(field, input) {
    var wrap = el('div', { class: 'stihub-field', style: { marginBottom: '14px' } });
    if (field.type !== 'LGPD_CONSENT' && field.type !== 'CHECKBOX') {
      var lab = el('label', { style: { display: 'block', fontSize: '14px', fontWeight: '600', marginBottom: '6px' } });
      lab.textContent = field.label + (field.required ? ' *' : '');
      wrap.appendChild(lab);
    }
    wrap.appendChild(input);
    return wrap;
  }
  function inputFor(field) {
    var common = { name: field.name, id: 'stihub-' + field.name, 'aria-label': field.label || field.name };
    if (field.placeholder) common.placeholder = field.placeholder;
    if (field.required) common.required = 'required';
    if (field.type === 'TEXTAREA') {
      return el('textarea', Object.assign(common, { rows: '4', style: { width: '100%', padding: '10px 12px', border: '1px solid #cbd5e1', borderRadius: '6px', fontSize: '14px', boxSizing: 'border-box' } }));
    }
    if (field.type === 'SELECT') {
      var sel = el('select', Object.assign(common, { style: { width: '100%', padding: '10px 12px', border: '1px solid #cbd5e1', borderRadius: '6px', fontSize: '14px', boxSizing: 'border-box' } }));
      sel.appendChild(el('option', { value: '', text: field.placeholder || 'Selecione' }));
      (field.options || []).forEach(function (opt) { sel.appendChild(el('option', { value: opt, text: opt })); });
      return sel;
    }
    if (field.type === 'LGPD_CONSENT' || field.type === 'CHECKBOX') {
      var lab = el('label', { style: { display: 'flex', gap: '8px', alignItems: 'flex-start', fontSize: '13px', lineHeight: '1.4' } });
      var box = el('input', { type: 'checkbox', name: field.name, id: 'stihub-' + field.name, value: 'true' });
      if (field.required || field.type === 'LGPD_CONSENT') box.required = true;
      lab.appendChild(box);
      lab.appendChild(el('span', { text: field.label || '' }));
      return lab;
    }
    var type = 'text';
    if (field.type === 'EMAIL') type = 'email';
    else if (field.type === 'PHONE') type = 'tel';
    else if (field.type === 'DATE') type = 'date';
    return el('input', Object.assign(common, { type: type, style: { width: '100%', padding: '10px 12px', border: '1px solid #cbd5e1', borderRadius: '6px', fontSize: '14px', boxSizing: 'border-box' } }));
  }
  function render(def, target, origin) {
    var mount = typeof target === 'string' ? qs(target) : target;
    if (!mount) return;
    mount.innerHTML = '';
    var form = el('form', { class: 'stihub-form', novalidate: 'novalidate' });
    applyBaseStyles(form);
    if (def.title) form.appendChild(el('h3', { text: def.title, style: { margin: '0 0 8px', fontSize: '20px' } }));
    if (def.description) form.appendChild(el('p', { text: def.description, style: { margin: '0 0 16px', fontSize: '14px', color: '#475569' } }));
    (def.fields || []).forEach(function (field) {
      if (field.type === 'LGPD_CONSENT') {
        field = Object.assign({}, field, { label: def.lgpdConsentText || field.label });
      }
      form.appendChild(fieldWrap(field, inputFor(field)));
    });
    (def.hiddenFields || []).forEach(function (hf) {
      form.appendChild(el('input', { type: 'hidden', name: hf.name, value: hf.placeholder || '' }));
    });
    var hp = el('input', { type: 'text', name: HP, tabindex: '-1', autocomplete: 'off', 'aria-hidden': 'true' });
    hp.style.position = 'absolute';
    hp.style.left = '-9999px';
    hp.style.opacity = '0';
    hp.style.height = '0';
    form.appendChild(hp);
    var err = el('div', { class: 'stihub-error', style: { display: 'none', color: '#b91c1c', fontSize: '13px', margin: '0 0 10px' } });
    function showError(msg) { err.textContent = msg; err.style.display = 'block'; }
    form.appendChild(err);
    // Turnstile (so quando o servidor publica a sitekey na definicao do formulario).
    var siteKey = def.turnstileSiteKey ? String(def.turnstileSiteKey) : '';
    var captchaToken = '';
    var captchaWidget = null;
    var captchaFailed = false;
    function captchaReset() {
      captchaToken = '';
      try { if (captchaWidget !== null && root.turnstile) root.turnstile.reset(captchaWidget); } catch (e) {}
    }
    if (siteKey) {
      var captchaBox = el('div', { class: 'stihub-captcha', style: { margin: '0 0 14px' } });
      form.appendChild(captchaBox);
      loadTurnstile().then(function (ts) {
        captchaWidget = ts.render(captchaBox, {
          sitekey: siteKey,
          callback: function (token) { captchaToken = String(token || ''); captchaFailed = false; err.style.display = 'none'; },
          'expired-callback': function () { captchaToken = ''; },
          'timeout-callback': function () { captchaToken = ''; },
          'error-callback': function () {
            captchaToken = '';
            captchaFailed = true;
            showError('Não foi possível concluir a verificação anti-spam. Atualize a página e tente de novo.');
          }
        });
      }).catch(function () {
        captchaFailed = true;
        showError('Não foi possível carregar a verificação anti-spam. Atualize a página e tente de novo.');
      });
    }
    var btn = el('button', { type: 'submit', text: def.submitButtonText || 'Enviar', style: { background: '#37761D', color: '#fff', border: 0, borderRadius: '6px', padding: '12px 24px', fontSize: '14px', fontWeight: '700', cursor: 'pointer' } });
    form.appendChild(btn);
    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      err.style.display = 'none';
      if (siteKey && !captchaToken) {
        showError(captchaFailed
          ? 'Verificação anti-spam indisponível. Atualize a página e tente de novo.'
          : 'Confirme a verificação anti-spam antes de enviar.');
        return;
      }
      var data = {};
      var fd = new FormData(form);
      fd.forEach(function (v, k) { data[k] = String(v); });
      (form.querySelectorAll('input[type=checkbox]') || []).forEach(function (c) {
        data[c.name] = c.checked ? 'true' : 'false';
      });
      btn.disabled = true;
      var url = origin + '/api/public/forms/submit';
      var payload = { formId: def.id, values: data };
      if (siteKey) payload.captchaToken = captchaToken;
      fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        credentials: 'omit',
        mode: 'cors'
      }).then(function (res) { return res.json().then(function (j) { return { ok: res.ok, status: res.status, json: j }; }); })
        .then(function (out) {
          if (!out.ok) {
            // O token do Turnstile e de uso unico: depois de qualquer recusa, pede outro.
            if (siteKey) captchaReset();
            showError((out.json && out.json.error) || 'Não foi possível enviar. Tente de novo.');
            btn.disabled = false;
            return;
          }
          // Sucesso confirmado pelo backend (2xx): unico ponto onde o evento de conversao dispara.
          // Honeypot preenchido (bot): o servidor responde 2xx de proposito, mas nao conta como lead.
          var converted = false;
          if (!String(data[HP] || '').trim()) {
            try { converted = !!pushLeadEvent(root, def.fields, data); } catch (e) {}
          }
          var next = (out.json && out.json.data && out.json.data.redirectUrl) || def.redirectUrl;
          if (next && /^https:\\/\\//i.test(String(next))) {
            // Pequena folga para o GTM despachar a tag antes de sair da pagina.
            if (converted) setTimeout(function () { root.location.href = String(next); }, 400);
            else root.location.href = String(next);
            return;
          }
          form.innerHTML = '';
          form.appendChild(el('p', { text: 'Recebemos o seu pedido. A equipe comercial entra em contato em breve.', style: { fontSize: '15px' } }));
        })
        .catch(function () {
          if (siteKey) captchaReset();
          showError('Não foi possível enviar. Tente de novo.');
          btn.disabled = false;
        });
    });
    mount.appendChild(form);
  }
  function create(opts) {
    opts = opts || {};
    var formId = opts.formId || opts.slug;
    var target = opts.target || '#stihub-form';
    var origin = originFrom(currentScript(), opts.portalOrigin || opts.origin);
    if (!formId) return;
    var url = origin + '/api/public/forms/' + encodeURIComponent(formId);
    fetch(url, { credentials: 'omit', mode: 'cors' })
      .then(function (r) { if (!r.ok) throw new Error('form'); return r.json(); })
      .then(function (json) { render((json && json.data) || json, target, origin); })
      .catch(function () {
        var mount = typeof target === 'string' ? qs(target) : target;
        if (mount) mount.textContent = 'Não foi possível carregar o formulário.';
      });
  }
  root[GLOBAL] = root[GLOBAL] || { create: create };
})(typeof window !== 'undefined' ? window : this);
`;
}

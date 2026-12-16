// CCE-5 (15/12/2026) — Tela "Pendentes de importação": regras puras da tela (CNPJ, payloads,
// erros, paginação/filtros, permissões) e compatibilidade com o backend em memória (sem rede e sem banco).
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  allowedDecisions,
  buildAssignPayload,
  buildCreatePayload,
  buildDecisionPayload,
  buildMergePayload,
  buildPendingListUrl,
  canMergeOrCreate,
  checkCnpjForCreate,
  checkReason,
  clampPageSize,
  companySearchUrl,
  fillPreviewFields,
  formatCnpj,
  hpErrorMessage,
  hpRequest,
  HP_DEFAULT_FILTER,
  isPermissionError,
  isValidCnpjClient,
  needsMissingCnpjConfirmation,
  pageInfo,
  parseHpError,
  patchFilter,
  pendingAccessHint,
  pendingDealUrl,
  pendingUrl,
  resolutionLine,
  searchHint,
  shouldReloadAfter,
  type HpDetail,
  type HpListFilter,
} from '../src/app/lib/hubspot-pending-ui';
import { validateCnpj } from '../src/modules/data-health/validators';
import { parseListFilter } from '../src/api/hubspot-pending-routes';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { createInMemoryRepository } from '../src/db/repository';
import { CrmApiRouter } from '../src/api/router';
import { buildHubspotPendingQueue } from '../src/modules/data-health/hubspot-pending-queue';
import { MemoryHubspotPendingStore, setDefaultHubspotPendingStore } from '../src/modules/data-health/hubspot-pending-store';

const CNPJ_A = '11.222.333/0001-81';
const CNPJ_B = '45.997.418/0001-53';
const CNPJ_NOVO = '33.000.167/0001-01';

const f = (patch: Partial<HpListFilter> = {}): HpListFilter => ({ ...HP_DEFAULT_FILTER, ...patch });
const qsOf = (url: string) => Object.fromEntries(new URL('http://x' + url).searchParams.entries());

describe('CCE-5 tela — CNPJ no cliente', () => {
  it('valida os dígitos verificadores', () => {
    assert.equal(isValidCnpjClient(CNPJ_A), true);
    assert.equal(isValidCnpjClient('11222333000181'), true);
    assert.equal(isValidCnpjClient(CNPJ_NOVO), true);
    assert.equal(isValidCnpjClient('11.222.333/0001-82'), false);
    assert.equal(isValidCnpjClient('11.111.111/1111-11'), false);
    assert.equal(isValidCnpjClient('1448945200019'), false);
    assert.equal(isValidCnpjClient(''), false);
    assert.equal(isValidCnpjClient(null), false);
  });

  it('concorda com o validador do servidor em 2.000 números', () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    let valid = 0;
    for (let i = 0; i < 2000; i++) {
      let d = '';
      for (let k = 0; k < 12; k++) d += String(Math.floor(rnd() * 10));
      // metade com DV certo (calculado pelo servidor), metade aleatória
      const tail = i % 2 === 0 ? String(Math.floor(rnd() * 100)).padStart(2, '0') : '';
      let cand = d + (tail || '00');
      if (!tail) {
        for (let dv = 0; dv < 100; dv++) {
          const t = d + String(dv).padStart(2, '0');
          if (validateCnpj(t).isValid) { cand = t; break; }
        }
      }
      const server = validateCnpj(cand).isValid;
      if (server) valid++;
      assert.equal(isValidCnpjClient(cand), server, cand);
    }
    assert.ok(valid >= 1000);
  });

  it('formata e recusa vazio, tamanho, DV e o CNPJ da Seta para criar', () => {
    assert.equal(formatCnpj('33000167000101'), CNPJ_NOVO);
    assert.deepEqual(checkCnpjForCreate(''), { ok: false, message: 'Informe o CNPJ.' });
    assert.equal(checkCnpjForCreate('123').ok, false);
    const dv = checkCnpjForCreate('11.222.333/0001-82');
    assert.ok(!dv.ok && /verificadores/.test(dv.message));
    const seta = checkCnpjForCreate('09.449.088/0001-06');
    assert.ok(!seta.ok && /própria Seta/.test(seta.message));
    assert.deepEqual(checkCnpjForCreate(CNPJ_NOVO), { ok: true, digits: '33000167000101' });
  });
});

describe('CCE-5 tela — payloads das ações (campos do contrato)', () => {
  it('merge: confirm true, motivo obrigatório, confirmMissingCnpj só quando exigido e expectedRowVersion', () => {
    const base = { targetCompanyId: 'comp-1', confirm: true, confirmMissingCnpj: false, reason: '  mesmo domínio ', rowVersion: 3, requiresMissingCnpj: false };
    assert.deepEqual(buildMergePayload(base), { ok: true, body: { targetCompanyId: 'comp-1', confirm: true, reason: 'mesmo domínio', expectedRowVersion: 3 } });
    assert.equal(buildMergePayload({ ...base, targetCompanyId: ' ' }).ok, false);
    assert.equal(buildMergePayload({ ...base, confirm: false }).ok, false);
    assert.equal(buildMergePayload({ ...base, reason: 'ab' }).ok, false);
    assert.equal(buildMergePayload({ ...base, reason: '' }).ok, false);
    assert.equal(buildMergePayload({ ...base, reason: 'x'.repeat(1001) }).ok, false);
    const miss = buildMergePayload({ ...base, requiresMissingCnpj: true });
    assert.ok(!miss.ok && /sem CNPJ/.test(miss.message));
    const okMiss = buildMergePayload({ ...base, requiresMissingCnpj: true, confirmMissingCnpj: true, rowVersion: null });
    assert.deepEqual(okMiss, { ok: true, body: { targetCompanyId: 'comp-1', confirm: true, confirmMissingCnpj: true, reason: 'mesmo domínio' } });
    // confirmMissingCnpj marcado sem ser exigido não vai no corpo
    const extra = buildMergePayload({ ...base, confirmMissingCnpj: true });
    assert.ok(extra.ok && !('confirmMissingCnpj' in extra.body));
  });

  it('merge: exige confirmação de CNPJ ausente conforme a sugestão (ou a regra do contrato sem o campo)', () => {
    assert.equal(needsMissingCnpjConfirmation({ cnpj: null }, { requiresMissingCnpjConfirmation: false, companyCnpj: null }), false);
    assert.equal(needsMissingCnpjConfirmation({ cnpj: CNPJ_A }, { requiresMissingCnpjConfirmation: true, companyCnpj: CNPJ_A }), true);
    assert.equal(needsMissingCnpjConfirmation({ cnpj: null }, { companyCnpj: CNPJ_A }), true);
    assert.equal(needsMissingCnpjConfirmation({ cnpj: CNPJ_A }, { companyCnpj: null }), true);
    assert.equal(needsMissingCnpjConfirmation({ cnpj: CNPJ_A }, { companyCnpj: CNPJ_A }), false);
  });

  it('criar empresa: CNPJ válido formatado, nome opcional, confirm e motivo', () => {
    assert.deepEqual(buildCreatePayload({ cnpj: '33000167000101', name: ' ', confirm: true, reason: 'Cliente novo', rowVersion: 2 }), {
      ok: true, body: { cnpj: CNPJ_NOVO, confirm: true, reason: 'Cliente novo', expectedRowVersion: 2 },
    });
    const named = buildCreatePayload({ cnpj: CNPJ_NOVO, name: 'Nome Novo', confirm: true, reason: 'Cliente novo' });
    assert.ok(named.ok && named.body.name === 'Nome Novo');
    assert.equal(buildCreatePayload({ cnpj: '11.222.333/0001-82', confirm: true, reason: 'abc' }).ok, false);
    assert.equal(buildCreatePayload({ cnpj: CNPJ_NOVO, confirm: false, reason: 'abc' }).ok, false);
    assert.equal(buildCreatePayload({ cnpj: CNPJ_NOVO, confirm: true, reason: '' }).ok, false);
  });

  it('decisões: transições do contrato e motivo opcional só no pular', () => {
    assert.deepEqual(allowedDecisions('PENDENTE'), ['reject', 'skip']);
    assert.deepEqual(allowedDecisions('PULADO'), ['reject', 'reopen']);
    assert.deepEqual(allowedDecisions('REJEITADO'), ['reopen']);
    assert.deepEqual(allowedDecisions('MESCLADO'), []);
    assert.deepEqual(allowedDecisions('CRIADO'), []);
    assert.equal(canMergeOrCreate('PENDENTE'), true);
    assert.equal(canMergeOrCreate('PULADO'), true);
    assert.equal(canMergeOrCreate('REJEITADO'), false);
    assert.deepEqual(buildDecisionPayload('skip', '', 4), { ok: true, body: { expectedRowVersion: 4 } });
    assert.equal(buildDecisionPayload('reject', '', 4).ok, false);
    assert.equal(buildDecisionPayload('reopen', 'x', 4).ok, false);
    assert.deepEqual(buildDecisionPayload('reject', 'Não é cliente', null), { ok: true, body: { reason: 'Não é cliente' } });
    assert.equal(checkReason('', false), null);
  });

  it('negócio sem empresa: companyId, confirm true e motivo', () => {
    assert.deepEqual(buildAssignPayload('comp-1', true, 'empresa do contato'), { ok: true, body: { companyId: 'comp-1', confirm: true, reason: 'empresa do contato' } });
    assert.equal(buildAssignPayload('', true, 'abc').ok, false);
    assert.equal(buildAssignPayload('comp-1', false, 'abc').ok, false);
    assert.equal(buildAssignPayload('comp-1', true, 'a').ok, false);
  });

  it('URLs das ações', () => {
    assert.equal(pendingUrl('hsp-1'), '/api/data-health/hubspot-pending/hsp-1');
    assert.equal(pendingUrl('hsp-1', 'merge'), '/api/data-health/hubspot-pending/hsp-1/merge');
    assert.equal(pendingUrl('hsp-1', 'create-company'), '/api/data-health/hubspot-pending/hsp-1/create-company');
    assert.equal(pendingUrl('hsp-1', 'reopen'), '/api/data-health/hubspot-pending/hsp-1/reopen');
    assert.equal(pendingDealUrl('deal-hs-1', true), '/api/data-health/hubspot-pending-deals/deal-hs-1/assign-company');
    assert.equal(companySearchUrl('  Alfa  ', 500), '/api/companies?search=Alfa&sort=name_asc&limit=25&offset=0');
  });
});

describe('CCE-5 tela — erros do contrato em pt-BR', () => {
  it('todo código citado no contrato tem mensagem própria', () => {
    const doc = readFileSync(path.resolve(process.cwd(), 'docs/cce5-painel-pendentes-api.md'), 'utf8');
    const codes = new Set<string>();
    for (const m of doc.matchAll(/\x60([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)\x60/g)) codes.add(m[1]);
    const notErrors = new Set(['SEM_CNPJ', 'CNPJ_REPETIDO', 'CNPJ_INVALIDO', 'DOMINIO_SITE', 'DOMINIO_EMAIL', 'FILA_PENDENTES', 'EMPRESA_HUBSPOT_NO_STI', 'EMPRESA_DO_CONTATO', 'EMPRESAS_HUBSPOT_PENDENTES', 'CONTATOS_EM_EMPRESAS_DIVERGENTES', 'HUBSPOT_PENDING']);
    const errs = [...codes].filter((c) => !notErrors.has(c));
    assert.ok(errs.length >= 25, 'poucos códigos lidos: ' + errs.length);
    for (const c of errs) {
      const msg = hpErrorMessage(c, {}, 400, '__fallback__');
      assert.notEqual(msg, '__fallback__', 'sem mensagem: ' + c);
      assert.ok(!/HubSpot/i.test(msg), 'marca HubSpot na mensagem: ' + c);
    }
  });

  it('mensagens das recusas principais', () => {
    assert.match(hpErrorMessage('CONFLICTING_CNPJ_MERGE_BLOCKED'), /CNPJs diferentes não podem ser unidas/);
    assert.match(hpErrorMessage('OWN_COMPANY_MERGE_BLOCKED'), /própria Seta/);
    assert.match(hpErrorMessage('CRM_MERGE_FORBIDDEN'), /Sem permissão/);
    assert.match(hpErrorMessage('CRM_HUBSPOT_PENDING_FORBIDDEN'), /base inteira/);
  });

  it('usa os extras do erro e cai em mensagens por status', () => {
    const e = parseHpError(409, { error: 'x', code: 'CNPJ_ALREADY_EXISTS', existingCompanyId: 'comp-9', existingCompanyName: 'Alfa Exemplo' });
    assert.equal(e.code, 'CNPJ_ALREADY_EXISTS');
    assert.equal(e.extra.existingCompanyId, 'comp-9');
    assert.match(e.message, /Alfa Exemplo/);
    assert.match(parseHpError(422, { code: 'MISSING_CNPJ_CONFIRMATION_REQUIRED', pendingCnpj: null, targetCnpj: CNPJ_A }).message, /destino: 11\.222/);
    assert.match(parseHpError(409, { code: 'HUBSPOT_ALREADY_LINKED_ELSEWHERE', companyId: 'comp-7' }).message, /comp-7/);
    assert.match(parseHpError(500, null).message, /servidor \(500\)/);
    assert.match(parseHpError(401, {}).message, /sessão/);
    assert.equal(parseHpError(418, { error: 'Mensagem do servidor', code: 'NOVO_CODIGO' }).message, 'Mensagem do servidor');
    assert.equal(isPermissionError({ code: 'CRM_MERGE_FORBIDDEN', status: 403 }), true);
    assert.equal(isPermissionError({ code: 'CONFLICTING_CNPJ_MERGE_BLOCKED', status: 422 }), false);
    assert.equal(shouldReloadAfter({ code: 'PENDING_VERSION_CONFLICT' }), true);
    assert.equal(shouldReloadAfter({ code: 'REASON_REQUIRED' }), false);
  });

  it('hpRequest: sucesso, erro do contrato, rede e JSON inválido', async () => {
    const mk = (status: number, body: unknown, raw = false) => (async () => new Response(raw ? String(body) : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch;
    const ok = await hpRequest<{ a: number }>('/x', {}, mk(200, { data: { a: 1 } }));
    assert.ok(ok.ok && ok.data.a === 1);
    const bad = await hpRequest('/x', { method: 'POST', body: {} }, mk(422, { error: 'e', code: 'OWN_COMPANY_MERGE_BLOCKED' }));
    assert.ok(!bad.ok && bad.error.code === 'OWN_COMPANY_MERGE_BLOCKED' && bad.error.status === 422);
    const net = await hpRequest('/x', {}, (async () => { throw new TypeError('fail'); }) as unknown as typeof fetch);
    assert.ok(!net.ok && net.error.status === 0 && /conexão/.test(net.error.message));
    const inv = await hpRequest('/x', {}, mk(200, 'nada', true));
    assert.ok(!inv.ok && inv.error.code === 'INVALID_RESPONSE');
    let sent: RequestInit | undefined;
    await hpRequest('/x', { method: 'POST', body: { confirm: true } }, (async (_u: string, init: RequestInit) => { sent = init; return new Response('{"data":{}}', { status: 200 }); }) as unknown as typeof fetch);
    assert.equal(sent?.method, 'POST');
    assert.equal(sent?.cache, 'no-store');
    assert.equal(sent?.body, '{"confirm":true}');
  });
});

describe('CCE-5 tela — lista paginada e filtros', () => {
  it('monta a URL padrão e com filtros, aceita pelo parser do servidor', () => {
    const u0 = buildPendingListUrl(f());
    assert.equal(u0, '/api/data-health/hubspot-pending?status=PENDENTE&sort=score&limit=500&offset=0');
    const u = buildPendingListUrl(f({ kind: 'CONFLITO', status: 'ALL', band: 'MEDIA', hasSuggestion: 'true', q: '  São  Paulo ', sort: 'name', page: 3, pageSize: 25 }));
    const q = qsOf(u);
    assert.deepEqual(q, { kind: 'CONFLITO', status: 'ALL', band: 'MEDIA', hasSuggestion: 'true', q: 'São  Paulo', sort: 'name', limit: '25', offset: '50' });
    const parsed = parseListFilter(q);
    assert.ok(parsed.ok);
    if (parsed.ok) {
      assert.equal(parsed.filter.kind, 'CONFLITO');
      assert.equal(parsed.filter.band, 'MEDIA');
      assert.equal(parsed.filter.limit, 25);
      assert.equal(parsed.filter.offset, 50);
    }
    for (const kind of ['SEM_CNPJ', 'CNPJ_REPETIDO', 'CONFLITO', 'CNPJ_INVALIDO'] as const) {
      for (const status of ['PENDENTE', 'PULADO', 'REJEITADO', 'MESCLADO', 'CRIADO', 'ALL'] as const) {
        assert.ok(parseListFilter(qsOf(buildPendingListUrl(f({ kind, status, band: 'BAIXA', sort: 'recent' })))).ok, kind + '/' + status);
      }
    }
  });

  it('limita a busca a 120 caracteres e o tamanho da página a 500 (blocos de 500)', () => {
    assert.equal(qsOf(buildPendingListUrl(f({ q: 'a'.repeat(300) }))).q.length, 120);
    assert.equal(qsOf(buildPendingListUrl(f({ pageSize: 9999 }))).limit, '500');
    assert.equal(clampPageSize(0), 500);
    assert.equal(clampPageSize('100'), 100);
    assert.equal(qsOf(buildPendingListUrl(f({ page: 0 }))).offset, '0');
    assert.match(String(searchHint('12')), /4 dígitos/);
    assert.equal(searchHint('1234'), null);
    assert.equal(searchHint('Alfa'), null);
  });

  it('mudar filtro volta à página 1; mudar página mantém filtros', () => {
    const p3 = patchFilter(f({ kind: 'SEM_CNPJ' }), { page: 3 });
    assert.equal(p3.page, 3);
    assert.equal(p3.kind, 'SEM_CNPJ');
    assert.equal(patchFilter(p3, { band: 'ALTA' }).page, 1);
    assert.equal(patchFilter(p3, { q: 'x' }).page, 1);
    assert.equal(patchFilter(p3, { pageSize: 100 }).page, 1);
  });

  it('calcula a faixa e a navegação da página', () => {
    assert.deepEqual(pageInfo(4314, 0, 50, 50), { from: 1, to: 50, total: 4314, page: 1, pages: 87, hasPrev: false, hasNext: true });
    assert.deepEqual(pageInfo(4314, 4300, 50, 14), { from: 4301, to: 4314, total: 4314, page: 87, pages: 87, hasPrev: true, hasNext: false });
    assert.deepEqual(pageInfo(0, 0, 50, 0), { from: 0, to: 0, total: 0, page: 1, pages: 1, hasPrev: false, hasNext: false });
  });

  it('mostra os campos que o merge completa e a última decisão', () => {
    assert.deepEqual(fillPreviewFields({ domain: 'alfa.example.com', city: 'Campinas', phone: '' }), [
      { field: 'Domínio', value: 'alfa.example.com' },
      { field: 'Cidade', value: 'Campinas' },
    ]);
    assert.deepEqual(fillPreviewFields(null), []);
    const line = resolutionLine({ action: 'MERGE', targetCompanyId: 'comp-1', by: { name: 'Ana Exemplo', email: 'ana@example.com' }, reason: 'mesmo domínio', at: '2026-12-15T15:00:00.000Z' });
    assert.equal(line, 'Merge aprovado por Ana Exemplo em 15/12/2026 · empresa comp-1 · motivo: mesmo domínio');
    assert.ok(!line.includes('@'));
  });
});

describe('CCE-5 tela — dica de permissão (o servidor decide)', () => {
  it('admin e carteira TODOS veem; sem alçada de mesclar fica somente leitura', () => {
    assert.deepEqual(pendingAccessHint(null, null), { canView: null, canAct: null });
    assert.deepEqual(pendingAccessHint({ roleId: 'SUPER_ADMIN', crmPermissions: { portfolioScope: 'PROPRIOS', canMergeCrmRecords: false } }, null), { canView: true, canAct: null });
    assert.deepEqual(pendingAccessHint({ roleId: 'VENDEDOR_SALES', crmPermissions: { portfolioScope: 'TODOS', canMergeCrmRecords: true } }, false), { canView: true, canAct: true });
    assert.deepEqual(pendingAccessHint({ roleId: 'VENDEDOR_SALES', crmPermissions: { portfolioScope: 'PROPRIOS', canMergeCrmRecords: false } }, false), { canView: false, canAct: false });
    assert.deepEqual(pendingAccessHint({ roleId: 'VENDEDOR_SALES', scope: 'EQUIPE' }, null), { canView: null, canAct: null });
    assert.deepEqual(pendingAccessHint({ roleId: 'X', crmPermissions: { portfolioScope: 'TODOS', canMergeCrmRecords: false }, actionGuardsOverride: { canMergeRecords: true } }, false), { canView: true, canAct: true });
  });
});

// ---------------------------------------------------------------------------
// Compatibilidade com o backend do agente de Contatos (roteador + fila em memória)
// ---------------------------------------------------------------------------

const HTTP = { _fromHttpBridge: '1' };
const ALL = { crm: true, erp: true, chamados: true };
type R = { status: number; body: any };

function setupBackend() {
  const repo = createInMemoryRepository();
  const router = new CrmApiRouter(repo);
  const mk = (email: string, name: string, roleId: string, scope: string) => {
    repo.upsertRbacUser({ email, name, roleId, scope, enabledModules: ['CRM', 'ERP', 'CHAMADOS'], moduleAccess: ALL } as never);
    for (const t0 = Date.now(); Date.now() === t0; );
    const u = repo.findRbacUserRecord('', email)!;
    return signStiHubSessionToken({
      uid: u.id, email: u.email, name, roleId, scope, enabledModules: ['CRM', 'ERP', 'CHAMADOS'], moduleAccess: ALL,
      mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR', iat: Date.now() - 1000, exp: Date.now() + 3_600_000,
    } as Parameters<typeof signStiHubSessionToken>[0]);
  };
  const admin = mk('admin.tela@example.com', 'Admin Exemplo', 'SUPER_ADMIN', 'TODOS');
  const vendedor = mk('vendedor.tela@example.com', 'Vendedor Exemplo', 'VENDEDOR_SALES', 'PROPRIOS');
  repo.createCompany({ id: 'comp-alfa', name: 'ALFA EXEMPLO EQUIPAMENTOS LTDA', cnpj: CNPJ_A, domain: null, state: 'SP' } as never);
  repo.createCompany({ id: 'comp-beta', name: 'Beta Exemplo Ltda', cnpj: CNPJ_B, domain: 'beta.example.com' } as never);
  repo.createContact({ id: 'cont-hs-c1', firstName: 'Ana', lastName: 'Exemplo', email: 'ana@alfa.example.com', companyId: null, customProperties: { hubspotId: 'c1' } } as never);
  const extract = {
    companies: [
      { hubspotId: '100', name: 'Alfa Exemplo', domain: 'alfa.example.com', phone: '11 4000-0000', city: 'Campinas', state: 'SP', createdate: '2023-06-22T02:00:49.316Z' },
      { hubspotId: '101', name: 'Gama Exemplo', domain: 'gama.example.com', city: 'Recife' },
      { hubspotId: '102', name: 'Conflitante Exemplo', cnpj: CNPJ_B, domain: 'conflitante.example.com' },
    ],
    contacts: [{ hubspotId: 'c1', firstname: 'Ana', lastname: 'Exemplo', email: 'ana@alfa.example.com', associatedcompanyid: '100' }],
    owners: [],
    excludedList: {
      'empresa sem CNPJ': [
        { hubspotId: '100', name: 'Alfa Exemplo', cnpj: null, domain: 'alfa.example.com' },
        { hubspotId: '101', name: 'Gama Exemplo', cnpj: null, domain: 'gama.example.com' },
      ],
      'conflito de CNPJ por dominio/nome': [{ hubspotId: '102', name: 'Conflitante Exemplo', cnpj: CNPJ_B, domain: 'conflitante.example.com', sti: [{ id: 'comp-alfa', name: 'Alfa', cnpj: CNPJ_A }] }],
    },
    hsDupGroups: {},
    contactCompanyPairs: [] as Array<[string, string]>,
    deals: [],
    dealAssociations: [] as Array<[string, string, string]>,
  };
  const queue = buildHubspotPendingQueue(extract as never, { companies: repo.listCompanies(), contacts: repo.listContacts() }, { now: '2026-12-15T12:00:00.000Z' });
  setDefaultHubspotPendingStore(new MemoryHubspotPendingStore(queue));
  const call = (method: string, url: string, token: string, body: Record<string, unknown> = {}): Promise<R> => {
    const u = new URL('http://x' + url);
    return router.dispatch({ method, path: u.pathname, query: { ...HTTP, ...Object.fromEntries(u.searchParams.entries()), _sessionToken: token }, body } as never) as Promise<R>;
  };
  return { admin, vendedor, call };
}

describe('CCE-5 tela — contra o backend em memória', () => {
  afterEach(() => setDefaultHubspotPendingStore(null));

  it('lista, detalhe, merge com o payload da tela e recusas mapeadas', async () => {
    const s = setupBackend();
    const list = await s.call('GET', buildPendingListUrl(f({ pageSize: 25 })), s.admin);
    assert.equal(list.status, 200, JSON.stringify(list.body));
    assert.ok(Array.isArray(list.body.data));
    assert.equal(list.body.limit, 25);
    assert.equal(typeof list.body.counts.withSuggestion, 'number');
    assert.ok(list.body.data.some((x: { id: string }) => x.id === 'hsp-100'));

    const det = await s.call('GET', pendingUrl('hsp-100'), s.admin);
    assert.equal(det.status, 200);
    const d = det.body.data as HpDetail;
    const sug = (d.suggestions || []).find((x) => x.companyId === 'comp-alfa');
    assert.ok(sug, 'sugestão esperada');
    const built = buildMergePayload({ targetCompanyId: sug!.companyId, confirm: true, confirmMissingCnpj: true, reason: 'Mesmo domínio', rowVersion: d.rowVersion, requiresMissingCnpj: needsMissingCnpjConfirmation(d, sug) });
    assert.ok(built.ok);
    // Sem confirmMissingCnpj o servidor recusa com o código que a tela trata
    const noMiss = await s.call('POST', pendingUrl('hsp-100', 'merge'), s.admin, { targetCompanyId: 'comp-alfa', confirm: true, reason: 'Mesmo domínio' });
    assert.equal(noMiss.status, 422);
    assert.equal(noMiss.body.code, 'MISSING_CNPJ_CONFIRMATION_REQUIRED');
    if (built.ok) {
      const m = await s.call('POST', pendingUrl('hsp-100', 'merge'), s.admin, built.body as never);
      assert.equal(m.status, 200, JSON.stringify(m.body));
      assert.equal(m.body.data.alreadyApplied, false);
    }

    const conflict = await s.call('POST', pendingUrl('hsp-102', 'merge'), s.admin, { targetCompanyId: 'comp-alfa', confirm: true, confirmMissingCnpj: true, reason: 'teste de bloqueio' });
    assert.equal(conflict.status, 422);
    assert.match(parseHpError(conflict.status, conflict.body).message, /CNPJs diferentes/);

    const forb = await s.call('GET', buildPendingListUrl(f()), s.vendedor);
    assert.equal(forb.status, 403);
    const fe = parseHpError(forb.status, forb.body);
    assert.equal(isPermissionError(fe), true);
  });

  it('criar empresa, pular sem motivo e reabrir com o payload da tela', async () => {
    const s = setupBackend();
    const det = await s.call('GET', pendingUrl('hsp-101'), s.admin);
    const rv = det.body.data.rowVersion as number;
    const sk = buildDecisionPayload('skip', '', rv);
    assert.ok(sk.ok);
    if (!sk.ok) return;
    const skip = await s.call('POST', pendingUrl('hsp-101', 'skip'), s.admin, sk.body);
    assert.equal(skip.status, 200, JSON.stringify(skip.body));
    assert.equal(skip.body.data.pending.status, 'PULADO');
    const ro = buildDecisionPayload('reopen', 'Revisar de novo', skip.body.data.pending.rowVersion);
    assert.ok(ro.ok);
    if (!ro.ok) return;
    const reopen = await s.call('POST', pendingUrl('hsp-101', 'reopen'), s.admin, ro.body);
    assert.equal(reopen.status, 200, JSON.stringify(reopen.body));
    // versão antiga => conflito tratado pela tela (recarrega)
    const stale = await s.call('POST', pendingUrl('hsp-101', 'skip'), s.admin, { expectedRowVersion: rv });
    assert.equal(stale.status, 409);
    assert.equal(shouldReloadAfter(parseHpError(stale.status, stale.body)), true);
    const cr = buildCreatePayload({ cnpj: '33000167000101', confirm: true, reason: 'Cliente novo', rowVersion: reopen.body.data.pending.rowVersion });
    assert.ok(cr.ok);
    if (!cr.ok) return;
    const created = await s.call('POST', pendingUrl('hsp-101', 'create-company'), s.admin, cr.body as never);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const dup = await s.call('POST', pendingUrl('hsp-100', 'create-company'), s.admin, { cnpj: CNPJ_A, confirm: true, reason: 'teste' });
    assert.equal(dup.status, 409);
    const de = parseHpError(dup.status, dup.body);
    assert.equal(de.code, 'CNPJ_ALREADY_EXISTS');
    assert.ok(de.extra.existingCompanyId);
  });
});

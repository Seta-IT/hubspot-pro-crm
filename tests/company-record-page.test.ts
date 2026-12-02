// ============================================================================
// STI-hub — página da empresa e lista de empresas (estilo HubSpot): rota, regras
// puras, RBAC no servidor (crm.companies + carteira, inclusive casos adversariais),
// lista paginada/filtrada no servidor, exportação, barra de IA e renderização.
// Sem rede e sem e-mail real.
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { createInMemoryRepository } from '../src/db/repository';
import { CrmApiRouter, TRUSTED_INTERNAL_CONTEXT } from '../src/api/router';
import {
  ASSISTENTE_PERGUNTAR_EVENT,
  buildAskAiMessage,
  buildCompanyContactAssociationPatch,
  buildCompanyListPage,
  buildCompanyRecordHref,
  companyAddress,
  companyListCsv,
  companyListQueryString,
  companyPrimaryEmail,
  companyWebsite,
  contactsForCompany,
  csvCell,
  dealsForCompany,
  formatCompanyCount,
  paginationItems,
  parseCompanyListQuery,
  parseCompanyRecordDeepLink,
  type CompanyListRow,
} from '../src/app/lib/company-record';
import { appliedNavFromLocation, locationFromNav, mergeAppLocationHref, parseAppLocation } from '../src/app/lib/app-location';
import CompanyRecordPage, { parseCompanyRecordResponse, type CompanyRecordData } from '../src/app/components/company-record/CompanyRecordPage';
import CompaniesListView, { type CompanyListResponse } from '../src/app/components/company-record/CompaniesListView';
import { evaluateStiHubRouteProtection } from '../src/middleware';

const src = (...parts: string[]) => readFileSync(join(process.cwd(), ...parts), 'utf8');
const HTTP = { _fromHttpBridge: '1' };
const NOW = new Date('2026-12-01T15:00:00.000Z');

function tokenFor(uid: string, email: string, roleId: string, extra: Record<string, unknown> = {}) {
  return signStiHubSessionToken({
    uid,
    email,
    name: 'Vendedor',
    roleId,
    scope: roleId === 'SUPER_ADMIN' ? 'TODOS' : 'PROPRIOS',
    enabledModules: ['CRM', 'ERP', 'CHAMADOS'],
    moduleAccess: { crm: true, erp: true, chamados: true },
    mfaVerified: true,
    mfaMethod: 'TOTP_AUTHENTICATOR',
    iat: Date.now() - 1000,
    exp: Date.now() + 3_600_000,
    ...extra,
  } as Parameters<typeof signStiHubSessionToken>[0]);
}

// ---------------------------------------------------------------------------
describe('Página da empresa — rota própria', () => {
  it('monta e lê ?tela=CRM_COMPANY_RECORD&empresa=<id>; id inválido é recusado', () => {
    const href = buildCompanyRecordHref('comp-bau');
    assert.equal(href, '/?tela=CRM_COMPANY_RECORD&empresa=comp-bau');
    assert.equal(parseCompanyRecordDeepLink(href.slice(1)), 'comp-bau');
    assert.equal(parseCompanyRecordDeepLink('?empresa=<script>'), null);
    assert.equal(parseCompanyRecordDeepLink('?tela=CRM_DEALS&empresa=comp-bau'), null);
    assert.equal(buildCompanyRecordHref('../x y'), '/?tela=CRM_COMPANIES');
  });

  it('URL da SPA: sincroniza a página da empresa e volta para a lista', () => {
    const route = locationFromNav({ module: 'CONTACTS_COMPANIES', contactsSub: 'COMPANIES', companyRecordId: 'comp-bau' });
    assert.deepEqual(route, { tela: 'CRM_COMPANY_RECORD', empresa: 'comp-bau' });
    const href = mergeAppLocationHref('/?tela=CRM_DEALS&deal=d1', route);
    assert.equal(href, '/?deal=d1&tela=CRM_COMPANY_RECORD&empresa=comp-bau');
    const back = mergeAppLocationHref(href, locationFromNav({ module: 'CONTACTS_COMPANIES', contactsSub: 'COMPANIES' }));
    assert.ok(!back.includes('empresa='), back);
    const parsed = parseAppLocation('?tela=CRM_COMPANY_RECORD&empresa=comp-bau');
    assert.deepEqual(parsed, { tela: 'CRM_COMPANY_RECORD', empresa: 'comp-bau' });
    assert.deepEqual(appliedNavFromLocation(parsed!), { kind: 'crm', module: 'CONTACTS_COMPANIES', contactsSub: 'COMPANIES', companyRecordId: 'comp-bau' });
    assert.deepEqual(parseAppLocation('?tela=CRM_COMPANY_RECORD&empresa=%3Cx%3E'), { tela: 'CRM_COMPANIES' });
  });

  it('middleware: GET das rotas novas continua exigindo sessão (não é rota pública)', () => {
    for (const p of ['/api/companies/list', '/api/companies/abc/record']) {
      const r = evaluateStiHubRouteProtection({ pathname: p, method: 'GET', sessionToken: null, enforceStrictLock: true });
      assert.equal(r.allowed, false, p);
      assert.equal(r.isPublicRoute, false, p);
    }
  });
});

// ---------------------------------------------------------------------------
describe('Página da empresa — regras puras', () => {
  it('contatos e negócios da empresa (principal + associados)', () => {
    const contacts = [
      { id: 'c1', companyId: 'co1' },
      { id: 'c2', companyId: 'co2', customProperties: { associatedCompanyIds: ['co1'] } },
      { id: 'c3', companyId: 'co2' },
    ];
    assert.deepEqual(contactsForCompany('co1', contacts).map((x) => [x.contact.id, x.primary]), [['c1', true], ['c2', false]]);
    const deals = [{ id: 'd1', companyId: 'co1' }, { id: 'd2', companyId: null, customProperties: { associatedCompanyIds: ['co1'] } }, { id: 'd3', companyId: 'co2' }];
    assert.deepEqual(dealsForCompany('co1', deals).map((d) => d.id), ['d1', 'd2']);
  });

  it('associar contato nunca troca a empresa principal existente', () => {
    assert.deepEqual(buildCompanyContactAssociationPatch({ id: 'c', companyId: null }, 'co1'), { companyId: 'co1' });
    assert.deepEqual(buildCompanyContactAssociationPatch({ id: 'c', companyId: 'co1' }, 'co1'), {});
    const p = buildCompanyContactAssociationPatch({ id: 'c', companyId: 'co2', customProperties: { x: 1, associatedCompanyIds: ['co3'] } }, 'co1');
    assert.equal((p as { companyId?: string }).companyId, undefined);
    assert.deepEqual((p.customProperties as Record<string, unknown>).associatedCompanyIds, ['co3', 'co1']);
    assert.equal((p.customProperties as Record<string, unknown>).x, 1);
  });

  it('campos: e-mail, endereço e site (só http/https; nada de javascript:)', () => {
    const c = {
      id: 'co', name: 'Baú da Eletrônica', domain: 'baudaeletronica.com.br', city: 'São Paulo', state: 'SP',
      customProperties: { emailComercial: 'vendas@baudaeletronica.com.br', street: 'Rua Vitória', number: '186', neighborhood: 'Santa Ifigênia' },
    };
    assert.equal(companyPrimaryEmail(c), 'vendas@baudaeletronica.com.br');
    assert.equal(companyAddress(c), 'Rua Vitória, 186 - Santa Ifigênia — São Paulo/SP');
    assert.equal(companyWebsite(c), 'https://baudaeletronica.com.br');
    assert.equal(companyWebsite({ id: 'x', name: 'x', domain: 'javascript:alert(1)', customProperties: { website: 'javascript:alert(1)' } }), null);
    assert.equal(companyPrimaryEmail({ id: 'x', name: 'x', customProperties: { emailComercial: 'nao-e-email' } }), '');
  });

  it('query da lista: valores fora do domínio caem no padrão; página e tamanho limitados', () => {
    const q = parseCompanyListQuery({ view: 'mine', sort: 'DROP TABLE', perPage: '1000', page: '-3', created: '9999', icp: '<x>', q: 'a\u0000b' });
    assert.equal(q.view, 'MINE');
    assert.equal(q.sort, 'name');
    assert.equal(q.perPage, 25);
    assert.equal(q.page, 1);
    assert.equal(q.created, 'ANY');
    assert.equal(q.icp, '');
    assert.equal(q.q, 'ab');
    assert.equal(parseCompanyListQuery({ perPage: '50' }).perPage, 50);
    assert.equal(companyListQueryString({ ...parseCompanyListQuery({}), owner: 'Ana', page: 2 }), 'owner=Ana&page=2');
  });

  it('lista: carteira, Minhas, busca (nome/CNPJ), filtros, ordenação e paginação', () => {
    const companies = Array.from({ length: 60 }, (_, i) => ({
      id: `co${i}`,
      name: `Empresa ${String(i).padStart(2, '0')}`,
      domain: `e${i}.com.br`,
      cnpj: i === 7 ? '12.345.678/0001-99' : null,
      industry: i % 2 ? 'Varejo' : 'Indústria',
      state: i % 3 ? 'SP' : 'RJ',
      icpTier: i === 1 ? 'TIER_1' : null,
      ownerName: i < 10 ? 'Ana' : 'Bruno',
      createdAt: new Date(NOW.getTime() - i * 86_400_000).toISOString(),
      lastActivityAt: i === 5 ? NOW.toISOString() : null,
      customProperties: {},
    }));
    const contacts = [{ id: 'c1', firstName: 'Felipe', lastName: 'Ribeiro', companyId: 'co3', leadStatus: 'OPEN' }];
    const base = { companies, contacts, deals: [], mine: new Set(['co3']), now: NOW };
    const all = buildCompanyListPage({ ...base, visible: null, query: parseCompanyListQuery({}) });
    assert.equal(all.total, 60);
    assert.equal(all.rows.length, 25);
    assert.equal(all.pages, 3);
    assert.equal(all.rows[0].name, 'Empresa 00');
    const p3 = buildCompanyListPage({ ...base, visible: null, query: parseCompanyListQuery({ page: '99' }) });
    assert.equal(p3.page, 3);
    assert.equal(p3.rows.length, 10);
    const scoped = buildCompanyListPage({ ...base, visible: new Set(['co3', 'co4']), query: parseCompanyListQuery({ q: 'Empresa' }) });
    assert.deepEqual(scoped.rows.map((r) => r.id), ['co3', 'co4']);
    assert.deepEqual(scoped.facets.owners, ['Ana']);
    const mine = buildCompanyListPage({ ...base, visible: null, query: parseCompanyListQuery({ view: 'MINE' }) });
    assert.deepEqual(mine.rows.map((r) => r.id), ['co3']);
    assert.equal(mine.rows[0].primaryContact?.name, 'Felipe Ribeiro');
    assert.equal(mine.rows[0].leadStatus, 'OPEN');
    const mineByName = buildCompanyListPage({ ...base, visible: null, myName: 'ana', query: parseCompanyListQuery({ view: 'MINE' }) });
    assert.equal(mineByName.total, 10);
    assert.deepEqual(buildCompanyListPage({ ...base, visible: null, query: parseCompanyListQuery({ q: '345678' }) }).rows.map((r) => r.id), ['co7']);
    assert.equal(buildCompanyListPage({ ...base, visible: null, query: parseCompanyListQuery({ owner: 'Ana', industry: 'Varejo', state: 'SP' }) }).total, 3);
    assert.deepEqual(buildCompanyListPage({ ...base, visible: null, query: parseCompanyListQuery({ icp: 'TIER_1' }) }).rows.map((r) => r.id), ['co1']);
    assert.equal(buildCompanyListPage({ ...base, visible: null, query: parseCompanyListQuery({ created: '7' }) }).total, 8);
    assert.deepEqual(buildCompanyListPage({ ...base, visible: null, query: parseCompanyListQuery({ activity: '7' }) }).rows.map((r) => r.id), ['co5']);
    assert.equal(buildCompanyListPage({ ...base, visible: null, query: parseCompanyListQuery({ activity: 'NONE' }) }).total, 59);
    const recent = buildCompanyListPage({ ...base, visible: null, query: parseCompanyListQuery({ sort: 'lastActivityAt', dir: 'desc' }) });
    assert.equal(recent.rows[0].id, 'co5');
    assert.equal(buildCompanyListPage({ ...base, visible: null, query: parseCompanyListQuery({ sort: 'name', dir: 'desc' }) }).rows[0].name, 'Empresa 59');
    // Contato fora da carteira não aparece como contato principal nem entra na contagem (parecer CISO 01/12).
    const hidden = buildCompanyListPage({ ...base, visible: null, canSeeContact: () => false, query: parseCompanyListQuery({ view: 'MINE' }) });
    assert.equal(hidden.rows[0].primaryContact, null);
    assert.equal(hidden.rows[0].contactsCount, 0);
  });

  it('empresa principal fora da carteira não vaza o nome na lista', () => {
    const companies = [
      { id: 'filha', name: 'Filha', customProperties: { parentCompanyId: 'mae' } },
      { id: 'mae', name: 'Mãe Secreta', customProperties: {} },
    ];
    const r = buildCompanyListPage({ companies, contacts: [], deals: [], visible: new Set(['filha']), mine: new Set(), query: parseCompanyListQuery({}) });
    assert.equal(r.rows[0].parentCompany, null);
    assert.ok(!JSON.stringify(r).includes('Mãe Secreta'));
  });

  it('rodapé: contagem pt-BR e paginação 1 2 3 … N', () => {
    assert.equal(formatCompanyCount(4987), '4.987 empresas');
    assert.equal(formatCompanyCount(1), '1 empresa');
    assert.deepEqual(paginationItems(1, 200), [1, 2, 3, 4, '…', 200]);
    assert.deepEqual(paginationItems(100, 200), [1, 2, '…', 99, 100, 101, '…', 200]);
    assert.deepEqual(paginationItems(2, 3), [1, 2, 3]);
  });

  it('CSV: cabeçalho em português, BOM e proteção contra fórmula', () => {
    assert.equal(csvCell('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`);
    assert.equal(csvCell('+5511'), "'+5511");
    assert.equal(csvCell('@SUM(A1)'), "'@SUM(A1)");
    assert.equal(csvCell('a;b'), '"a;b"');
    const row = { id: 'x', name: '-2+3', cnpj: '', domain: 'x.com', domainHref: null, email: '', industry: '', notes: 'linha1\nlinha2', phone: '', address: '', icpTier: '', icpLabel: '', website: null, parentCompany: null, contactsCount: 3, primaryContact: { id: 'c', name: 'Ana' }, dealsCount: 0, ownerName: '', leadStatus: '', city: '', state: '', createdAt: null, lastActivityAt: null } satisfies CompanyListRow;
    const csv = companyListCsv([row]);
    assert.ok(csv.startsWith('\ufeffNome da empresa;CNPJ;Nome de domínio'));
    assert.ok(csv.includes("'-2+3;"));
    assert.ok(csv.includes('Ana (+2)'));
    assert.ok(csv.includes('linha1 linha2'));
  });

  it('barra de IA: contexto do registro + pergunta, com limites', () => {
    const m = buildAskAiMessage({ kind: 'company', id: 'comp-bau', name: 'Baú da "Eletrônica"\n' }, '  Quais negócios abertos?  ');
    assert.equal(m, '[Contexto: ficha da empresa "Baú da Eletrônica" (id comp-bau) no CRM]\nQuais negócios abertos?');
    assert.equal(buildAskAiMessage({ kind: 'company', id: 'x', name: 'x' }, '   '), '');
    assert.ok(buildAskAiMessage({ kind: 'company_list', total: 12, filters: ['Minhas empresas'] }, 'oi').startsWith('[Contexto: lista de empresas do CRM, 12 resultado(s); filtros: Minhas empresas]'));
    assert.ok(buildAskAiMessage({ kind: 'company', id: '../x', name: 'x' }, 'oi').includes('(id -)'));
    assert.ok(buildAskAiMessage({ kind: 'company', id: 'x', name: 'x' }, 'a'.repeat(5000)).length < 2000);
    assert.equal(ASSISTENTE_PERGUNTAR_EVENT, 'stihub:assistente-perguntar');
  });
});

// ---------------------------------------------------------------------------
function setupRouter() {
  const repo = createInMemoryRepository();
  const router = new CrmApiRouter(repo);
  const sellerEmail = 'vendedor.empresa@setatelecom.com.br';
  repo.upsertRbacUser({ email: sellerEmail, name: 'Vendedor', roleId: 'VENDEDOR_SALES' } as never);
  const seller = repo.findRbacUserRecord('', sellerEmail)!;
  const mineCo = repo.createCompany({ name: 'BAU DA ELETRONICA', domain: 'baudaeletronica.com.br', cnpj: '11.222.333/0001-81' });
  const hiddenCo = repo.createCompany({ name: 'CONCORRENTE SECRETO SA', domain: 'secreto.com.br', cnpj: '12.345.678/0001-95' });
  const mineContact = repo.createContact({ firstName: 'Felipe', lastName: 'Ribeiro', email: 'felipe@baudaeletronica.com.br', companyId: mineCo.id, ownerId: seller.id } as never);
  // Contato de outro dono ligado à MESMA empresa visível: não pode aparecer.
  const otherContact = repo.createContact({ firstName: 'Outro', lastName: 'Dono', email: 'outro.dono@baudaeletronica.com.br', companyId: mineCo.id, ownerId: 'usr-alguem' } as never);
  const hiddenContact = repo.createContact({ firstName: 'Segredo', lastName: 'Total', email: 'segredo@secreto.com.br', companyId: hiddenCo.id, ownerId: 'usr-alguem' } as never);
  const pipe = repo.listPipelines()[0];
  const deal = repo.createDeal({ title: 'Locação de Notebooks', value: 30000, contactId: mineContact.id, companyId: mineCo.id, ownerId: seller.id, pipelineId: pipe.id, stageId: pipe.stages[0].id } as never);
  const otherDeal = repo.createDeal({ title: 'Negócio de outro vendedor', value: 99999, contactId: otherContact.id, companyId: mineCo.id, ownerId: 'usr-alguem', pipelineId: pipe.id, stageId: pipe.stages[0].id } as never);
  repo.createTimelineEvent({ type: 'NOTE', title: 'Nota visível da empresa', body: 'ok', companyId: mineCo.id, actor: 'Vendedor' } as never);
  repo.createTimelineEvent({ type: 'NOTE', title: 'Nota privada do outro contato', body: 'x', companyId: mineCo.id, contactId: otherContact.id, actor: 'Outro' } as never);
  const tok = (extra: Record<string, unknown> = {}) => tokenFor(seller.id, sellerEmail, 'VENDEDOR_SALES', extra);
  const adminTok = () => tokenFor('usr-admin', 'admin.empresa@setatelecom.com.br', 'SUPER_ADMIN', { name: 'Admin' });
  const get = (path: string, token?: string, query: Record<string, string> = {}) =>
    router.dispatch({ method: 'GET', path, query: { ...HTTP, ...query, ...(token ? { _sessionToken: token } : {}) }, body: {} });
  const denyCompanies = () => {
    const rec = repo.findRbacUserRecord('', sellerEmail)!;
    const off = { view: false, edit: false, delete: false };
    rec.crmItemPermissions = { ...(rec.crmItemPermissions || {}), 'crm.companies': off };
    rec.itemPermissions = { ...(rec.itemPermissions || {}), 'crm.companies': off };
  };
  return { repo, router, seller, mineCo, hiddenCo, mineContact, otherContact, hiddenContact, deal, otherDeal, tok, adminTok, get, denyCompanies };
}

describe('Página da empresa — RBAC no servidor (GET /api/companies/:id/record)', () => {
  it('sem sessão: 401 sem dados', async () => {
    const { mineCo, get } = setupRouter();
    const r = await get(`/api/companies/${mineCo.id}/record`);
    assert.equal(r.status, 401);
    assert.ok(!JSON.stringify(r.body).includes('BAU DA ELETRONICA'));
  });

  it('dentro da carteira: 200, no-store, só contatos/negócios/atividades da carteira', async () => {
    const { mineCo, mineContact, deal, get, tok } = setupRouter();
    const r = await get(`/api/companies/${mineCo.id}/record`, tok());
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
    assert.match(String(r.headers?.['Cache-Control'] || ''), /no-store/);
    const data = (r.body as { data: CompanyRecordData }).data;
    assert.equal(data.id, mineCo.id);
    assert.deepEqual(data.contacts.map((c) => [c.id, c.primary]), [[mineContact.id, true]]);
    assert.deepEqual(data.deals.map((d) => d.id), [deal.id]);
    assert.ok(typeof data.deals[0].stageName === 'string');
    const body = JSON.stringify(r.body);
    assert.ok(body.includes('Nota visível da empresa'));
    assert.ok(!body.includes('outro.dono@'), 'contato de outro dono não vaza');
    assert.ok(!body.includes('Negócio de outro vendedor'), 'negócio de outro dono não vaza');
    assert.ok(!body.includes('Nota privada do outro contato'), 'atividade ligada a contato fora da carteira não vaza');
    assert.equal(typeof data.permissions.canEdit, 'boolean');
  });

  it('fora da carteira: 404 igual ao inexistente (sem nome nem CNPJ)', async () => {
    const { hiddenCo, get, tok } = setupRouter();
    const r = await get(`/api/companies/${hiddenCo.id}/record`, tok());
    const missing = await get('/api/companies/nao-existe-123/record', tok());
    assert.equal(r.status, 404);
    assert.equal(missing.status, 404);
    assert.deepEqual(r.body, missing.body);
    assert.ok(!JSON.stringify(r.body).includes('CONCORRENTE'));
    assert.ok(!JSON.stringify(r.body).includes('12.345.678'));
  });

  it('id malformado (traversal, script, grande demais, %-inválido): 400', async () => {
    const { get, tok } = setupRouter();
    for (const bad of ['..%2F..%2Fetc', '%3Cscript%3E', 'a'.repeat(200), '%E0%A4%A', '%20']) {
      const r = await get(`/api/companies/${bad}/record`, tok());
      assert.equal(r.status, 400, bad);
      assert.equal((r.body as { code?: string }).code, 'COMPANY_ID_INVALID');
    }
  });

  it('sem crm.companies.view: 403 (fail-closed), mesmo para empresa da carteira', async () => {
    const { mineCo, get, tok, denyCompanies } = setupRouter();
    denyCompanies();
    const r = await get(`/api/companies/${mineCo.id}/record`, tok());
    assert.equal(r.status, 403);
    assert.equal((r.body as { code?: string }).code, 'CRM_COMPANIES_FORBIDDEN');
    assert.ok(!JSON.stringify(r.body).includes('BAU'));
  });

  it('admin (escopo TODOS) abre qualquer empresa', async () => {
    const { hiddenCo, hiddenContact, get, adminTok } = setupRouter();
    const r = await get(`/api/companies/${hiddenCo.id}/record`, adminTok());
    assert.equal(r.status, 200);
    assert.deepEqual((r.body as { data: CompanyRecordData }).data.contacts.map((c) => c.id), [hiddenContact.id]);
  });

  it('empresa principal (matriz) fora da carteira não aparece', async () => {
    const { repo, mineCo, hiddenCo, get, tok } = setupRouter();
    repo.updateCompany(mineCo.id, { customProperties: { parentCompanyId: hiddenCo.id } } as never);
    const r = await get(`/api/companies/${mineCo.id}/record`, tok());
    assert.equal(r.status, 200);
    assert.equal((r.body as { data: CompanyRecordData }).data.parentCompany, null);
    assert.ok(!JSON.stringify(r.body).includes('CONCORRENTE'));
  });
});

describe('Lista de empresas — servidor (GET /api/companies/list)', () => {
  it('sem sessão: 401; sem crm.companies.view: 403', async () => {
    const s = setupRouter();
    assert.equal((await s.get('/api/companies/list')).status, 401);
    s.denyCompanies();
    const r = await s.get('/api/companies/list', s.tok());
    assert.equal(r.status, 403);
    assert.equal((r.body as { code?: string }).code, 'CRM_COMPANIES_FORBIDDEN');
  });

  it('escopo PROPRIOS: só a carteira; busca/total/facetas não revelam empresas de fora', async () => {
    const { mineCo, get, tok } = setupRouter();
    const r = await get('/api/companies/list', tok());
    assert.equal(r.status, 200);
    assert.match(String(r.headers?.['Cache-Control'] || ''), /no-store/);
    const body = r.body as CompanyListResponse;
    assert.deepEqual(body.data.map((x) => x.id), [mineCo.id]);
    assert.equal(body.total, 1);
    assert.ok(!JSON.stringify(body).includes('CONCORRENTE'));
    const search = await get('/api/companies/list', tok(), { q: 'CONCORRENTE' });
    assert.equal((search.body as CompanyListResponse).total, 0);
    const byCnpj = await get('/api/companies/list', tok(), { q: '12345678' });
    assert.equal((byCnpj.body as CompanyListResponse).total, 0);
    // Contato principal exibido é o da carteira (o de outro dono não aparece).
    assert.equal(body.data[0].primaryContact?.name, 'Felipe Ribeiro');
    assert.equal(body.data[0].contactsCount, 1, 'só o contato da carteira entra na contagem');
  });

  it('admin vê todas; "Minhas empresas" filtra pelo dono', async () => {
    const { get, adminTok, tok, mineCo } = setupRouter();
    const all = (await get('/api/companies/list', adminTok(), { perPage: '100' })).body as CompanyListResponse;
    assert.ok(all.total >= 2);
    assert.ok(all.data.some((x) => x.name === 'CONCORRENTE SECRETO SA'));
    const mine = (await get('/api/companies/list', tok(), { view: 'MINE' })).body as CompanyListResponse;
    assert.deepEqual(mine.data.map((x) => x.id), [mineCo.id]);
    const adminMine = (await get('/api/companies/list', adminTok(), { view: 'MINE' })).body as CompanyListResponse;
    assert.ok(!adminMine.data.some((x) => x.name === 'CONCORRENTE SECRETO SA'));
  });

  it('parâmetros hostis não quebram nem ampliam o escopo', async () => {
    const { get, tok } = setupRouter();
    const r = await get('/api/companies/list', tok(), { perPage: '999999', page: 'NaN', sort: '__proto__', view: 'ALL', owner: '<script>', scope: 'TODOS', _sessionScope: 'TODOS' });
    assert.equal(r.status, 200);
    const body = r.body as CompanyListResponse;
    assert.equal(body.perPage, 25);
    assert.equal(body.total, 0);
  });

  it('exportar CSV: só a carteira, com auditoria e proteção de fórmula', async () => {
    const { repo, mineCo, get, tok } = setupRouter();
    repo.updateCompany(mineCo.id, { customProperties: { notes: '=cmd|calc' } } as never);
    // Exportar exige a alçada "Exportar dados" do RBAC (parecer CISO 01/12).
    const rec = repo.findRbacUserRecord('', 'vendedor.empresa@setatelecom.com.br')!;
    rec.crmPermissions = { ...rec.crmPermissions, canExportCrmData: true } as typeof rec.crmPermissions;
    const r = await get('/api/companies/list', tok(), { format: 'csv' });
    assert.equal(r.status, 200);
    const data = (r.body as { data: { csv: string; exported: number; total: number; filename: string } }).data;
    assert.equal(data.filename, 'empresas.csv');
    assert.equal(data.exported, 1);
    assert.ok(data.csv.includes('BAU DA ELETRONICA'));
    assert.ok(!data.csv.includes('CONCORRENTE'));
    assert.ok(data.csv.includes("'=cmd|calc"));
    const logs = JSON.stringify(repo.listSecurityAuditLogs(500));
    assert.ok(logs.includes('CRM_COMPANIES_EXPORT'), 'exportação auditada');
  });
});

describe('Regra anti-merge de CNPJs distintos continua valendo', () => {
  it('POST /api/companies/merge com CNPJs diferentes: 422 CONFLICTING_CNPJ_MERGE_BLOCKED', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const a = repo.createCompany({ name: 'Baú da Eletrônica', domain: 'bau.com.br', cnpj: '11.222.333/0001-81' });
    const b = repo.createCompany({ name: 'Baú da Eletrônica Filial', domain: 'bau.com.br', cnpj: '11.444.777/0001-61' });
    const res = await router.dispatch({ context: TRUSTED_INTERNAL_CONTEXT, method: 'POST', path: '/api/companies/merge', body: { entityType: 'COMPANY', primaryId: a.id, duplicateId: b.id } });
    assert.equal(res.status, 422);
    assert.equal((res.body as { code?: string }).code, 'CONFLICTING_CNPJ_MERGE_BLOCKED');
    assert.ok(repo.getCompanyById(a.id) && repo.getCompanyById(b.id));
  });
});

// ---------------------------------------------------------------------------
const sampleCompany: CompanyRecordData = {
  id: 'comp-bau',
  name: 'Baú da Eletrônica',
  domain: 'baudaeletronica.com.br',
  cnpj: '11.222.333/0001-81',
  industry: 'Varejo',
  size: '51-200',
  annualRevenue: null,
  city: 'São Paulo',
  state: 'SP',
  country: 'BR',
  completenessScore: 72,
  icpTier: 'TIER_1',
  isTargetAccount: true,
  ownerName: 'Marcelo Lopes Mira',
  enrichedAt: null,
  enrichmentSource: null,
  customProperties: { phone: '1133334444', emailComercial: 'vendas@baudaeletronica.com.br', street: 'Rua Vitória', number: '186', taxRegime: 'Lucro Presumido', brands: 'Arduino, Raspberry' },
  lastActivityAt: '2026-11-20T13:00:00.000Z',
  createdAt: '2026-10-01T13:00:00.000Z',
  updatedAt: '2026-11-20T13:00:00.000Z',
  contacts: [
    { id: 'c1', firstName: 'Felipe', lastName: 'Ribeiro', email: 'felipe@baudaeletronica.com.br', phone: '11999990000', companyId: 'comp-bau', primary: true, customProperties: {} } as never,
  ],
  deals: [{ id: 'd1', title: 'Locação de Notebooks', value: 30000, status: 'OPEN', stageName: 'Proposta enviada', expectedCloseDate: '2026-12-20' } as never],
  tickets: [{ id: 't1', key: 'SD-101', subject: 'Notebook sem imagem', status: 'OPEN', createdAt: '2026-11-25T12:00:00.000Z' }],
  timeline: [{ id: 'e1', type: 'NOTE', title: 'Registro enriquecido', body: '', createdAt: '2026-11-10T12:00:00.000Z' } as never],
  tasks: [],
  parentCompany: null,
  permissions: { canEdit: true, canDelete: false, canViewContacts: true, canViewDeals: true, canEditContacts: true, canEditDeals: true, canViewTickets: true },
};

describe('Página da empresa — renderização', () => {
  const render = (p: Partial<React.ComponentProps<typeof CompanyRecordPage>> = {}) =>
    renderToStaticMarkup(
      React.createElement(CompanyRecordPage, {
        companyId: 'comp-bau',
        initialData: sampleCompany,
        initialEmails: [],
        onBack: () => undefined,
        onUpdateCompany: async () => undefined,
        onUpdateContact: async () => undefined,
        onUpdateDeal: async () => undefined,
        onEnrichCompany: async () => null,
        canSendEmail: true,
        now: NOW,
        ...p,
      })
    );

  it('3 colunas: cabeçalho, ações rápidas, Sobre essa Empresa, cards e barra de IA', () => {
    const html = render();
    for (const label of ['Baú da Eletrônica', 'baudaeletronica.com.br', 'Observação', 'E-mail', 'Chamada', 'Tarefa', 'Reunião', 'Mais', 'Sobre essa Empresa', 'CNPJ', 'Telefone', 'E-mail principal', 'Endereço', 'Estado', 'Proprietário da empresa', 'ICP', 'Marcas', 'Nº de funcionários', 'LinkedIn', 'Sobre nós', 'Regime fiscal', 'Visão geral', 'Atividades', 'Inteligência', 'Contatos (1)', 'Negócios (1)', 'Tickets (1)', 'Exibir todos os contatos associados', 'Faça qualquer pergunta', 'Felipe Ribeiro', 'Locação de Notebooks', 'SD-101']) {
      assert.ok(html.includes(label), label);
    }
    assert.ok(html.includes('data-testid="company-record-ask-ai"'));
    assert.ok(html.includes('data-testid="company-record-add-contacts"'));
  });

  it('Atividades: mesma linha do tempo do contato (sub-abas, busca, mês)', () => {
    const html = render({ initialCenterTab: 'ACTIVITIES' });
    for (const label of ['Todas', 'Observações', 'E-mails', 'Chamadas', 'Tarefas', 'Reuniões', 'Pesquisar atividades', 'Recolher tudo', 'novembro de 2026', 'Registro enriquecido']) {
      assert.ok(html.includes(label), label);
    }
    assert.ok(html.includes('data-testid="company-activity-month"'));
  });

  it('RBAC na tela: sem edição some Adicionar/Enriquecer; sem tickets some o card', () => {
    const html = render({
      initialData: { ...sampleCompany, permissions: { canEdit: false, canDelete: false, canViewContacts: true, canViewDeals: false, canEditContacts: false, canEditDeals: false, canViewTickets: false } },
    });
    assert.ok(!html.includes('data-testid="company-record-add-contacts"'));
    assert.ok(!html.includes('data-testid="company-record-enrich"'));
    assert.ok(!html.includes('data-testid="company-record-deals"'));
    assert.ok(!html.includes('data-testid="company-record-tickets"'));
    assert.ok(html.includes('data-testid="company-record-contacts"'));
  });

  it('respostas 403/404 viram estados próprios', () => {
    assert.deepEqual(parseCompanyRecordResponse(403, {}), { state: 'forbidden' });
    assert.deepEqual(parseCompanyRecordResponse(404, {}), { state: 'not_found' });
    assert.equal(parseCompanyRecordResponse(500, { error: 'x' }).state, 'error');
  });
});

describe('Lista de empresas — renderização', () => {
  const rows: CompanyListRow[] = [
    { id: 'co1', name: 'Baú da Eletrônica', domain: 'baudaeletronica.com.br', domainHref: 'https://baudaeletronica.com.br', email: 'vendas@baudaeletronica.com.br', industry: 'Varejo', notes: 'Cliente desde 2019', phone: '1133334444', address: 'Rua Vitória, 186 — São Paulo/SP', icpTier: 'TIER_1', icpLabel: 'Tier 1', website: 'https://baudaeletronica.com.br', parentCompany: null, contactsCount: 1, primaryContact: { id: 'c1', name: 'Felipe Ribeiro' }, dealsCount: 1, ownerName: 'Ana', leadStatus: 'OPEN', cnpj: '', city: 'São Paulo', state: 'SP', createdAt: null, lastActivityAt: null },
    { id: 'co2', name: 'Seta Filial', domain: '', domainHref: null, email: '', industry: '', notes: '', phone: '', address: '', icpTier: '', icpLabel: '', website: null, parentCompany: { id: 'co1', name: 'Baú da Eletrônica' }, contactsCount: 4, primaryContact: { id: 'c2', name: 'X' }, dealsCount: 0, ownerName: '', leadStatus: '', cnpj: '', city: '', state: '', createdAt: null, lastActivityAt: null },
  ];
  const response: CompanyListResponse = { data: rows, total: 4987, page: 1, perPage: 25, pages: 200, facets: { owners: ['Ana'], industries: ['Varejo'], leadStatuses: ['OPEN'], states: ['SP'] } };

  it('visões, filtros rápidos, colunas, rodapé com total, paginação e por página', () => {
    const html = renderToStaticMarkup(React.createElement(CompaniesListView, { onOpenCompany: () => undefined, canViewContacts: true, onOpenContact: () => undefined, canCreateCompany: true, onCreateCompany: () => undefined, initialResponse: response }));
    for (const label of ['Todas as empresas', 'Minhas empresas', 'Proprietário da empresa', 'Data de criação', 'Data da última atividade', 'Status do lead', '+ Filtros avançados', 'Classificar por', 'Editar colunas', 'Exportar', 'Adicionar empresas', 'Nome da empresa', 'Empresa → Contatos', 'Nome de domínio', 'E-mail principal', 'Setor', 'Notas', 'Número de telefone', 'Endereço', 'ICP', 'URL do site', 'Empresa principal', 'Felipe Ribeiro', '4 registros', '4.987 empresas', 'Voltar', 'Próximo', '25 por página', 'Faça qualquer pergunta']) {
      assert.ok(html.includes(label), label);
    }
    assert.ok(html.includes('data-testid="companies-row-name"'));
  });
});

describe('Ligações: navegação, IA e reaproveitamento (sem duplicar)', () => {
  it('nome da empresa (lista, contato, negócio, cards) abre a página com URL própria', () => {
    const page = src('src', 'app', 'page.tsx');
    assert.match(page, /setCompanyRecordId\(id\);[\s\S]{0,400}buildCompanyRecordHref\(id\)[\s\S]{0,200}pushState/);
    assert.match(page, /if \(!canViewCompanyRecord\) \{\s*showToast\('Seu perfil não tem permissão para abrir esta empresa\.'\)/);
    assert.match(page, /<CompanyRecordPage[\s\S]{0,200}companyId=\{companyRecordId\}/);
    assert.match(page, /onOpenCompanyRecord=\{openCompanyRecord\}/);
    assert.match(page, /onOpenCompany=\{openCompanyRecord\}/);
    assert.match(page, /parseCompanyRecordDeepLink\(window\.location\.search\)/);
    const tab = src('src', 'app', 'components', 'ContactsCompaniesTab.tsx');
    assert.match(tab, /<CompaniesListView[\s\S]{0,200}onOpenCompany=\{openCompanyView\}/);
    assert.match(tab, /const openCompanyView = \(id: string\) => \{\s*if \(onOpenCompanyRecord && canViewCompanies\)/);
    assert.match(tab, /data-testid="contacts-row-company"/);
    const deal = src('src', 'app', 'components', 'DealRecordDrawer.tsx');
    assert.match(deal, /kind="company"/);
  });

  it('barra de IA usa o assistente existente (sem backend novo)', () => {
    const panel = src('src', 'app', 'components', 'AssistenteIaPanel.tsx');
    assert.match(panel, /addEventListener\(ASSISTENTE_PERGUNTAR_EVENT/);
    assert.match(panel, /void enviar\(texto\)/);
    const bar = src('src', 'app', 'components', 'record-page', 'RecordAskAiBar.tsx');
    assert.ok(!bar.includes('fetch('), 'a barra não chama API própria');
    assert.match(bar, /dispatchEvent\(new CustomEvent\(ASSISTENTE_PERGUNTAR_EVENT/);
  });

  it('linha do tempo e blocos compartilhados com a página do contato', () => {
    const contact = src('src', 'app', 'components', 'contact-record', 'ContactRecordPage.tsx');
    const company = src('src', 'app', 'components', 'company-record', 'CompanyRecordPage.tsx');
    for (const s of [contact, company]) {
      assert.match(s, /<RecordActivityFeed/);
      assert.match(s, /<AssocRecordCard/);
      assert.match(s, /<CrmRecordAuditHistory/);
      assert.match(s, /<HubSpotRecordTasksSection/);
      assert.match(s, /<AssociationSidePanel/);
    }
    assert.ok(!contact.includes('Pesquisar atividades'), 'feed não duplicado no contato');
    assert.ok(!company.includes('Pesquisar atividades'), 'feed não duplicado na empresa');
    const lib = src('src', 'app', 'lib', 'company-record.ts');
    assert.match(lib, /export const sanitizeCompanyRecordId = sanitizeContactRecordId;/);
  });
});

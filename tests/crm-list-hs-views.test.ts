// ============================================================================
// STI HUB CRM — listas no padrão das telas de referência (Empresas, Contatos,
// Negócios): filtros, paginação, persistência das visualizações por usuário,
// gating do Excluir em massa (RBAC + confirmação + trava DEAL_NOT_OWNER), CSV,
// filtros novos de GET /api/contacts e renderização das três telas.
// Sem rede, sem banco de produção e só com dados fictícios (example.com).
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  activeFilterCount,
  buildContactListParams,
  bulkDeleteGate,
  bulkResultMessage,
  canDeleteCrmItemFromPermissions,
  canExportCrmDataFromUser,
  clampPage,
  cloneCrmView,
  contactMatchesExtraFilters,
  createCrmView,
  crmListStorageKey,
  csvCell,
  defaultCrmViews,
  filterDealsForList,
  isBulkDeleteConfirmed,
  isCrmViewDirty,
  loadCrmListState,
  matchesCloseRange,
  matchesDateRange,
  moveColumn,
  normalizeColumns,
  pageCount,
  pageSlice,
  paginationWindow,
  parseCrmListState,
  partitionDealsByOwnerLock,
  removeCrmView,
  rowsToCsv,
  runBulk,
  sanitizePerPage,
  saveCrmListState,
  sortDealsForList,
  toggleColumn,
  upsertCrmView,
  CRM_LIST_MAX_VIEWS,
  type CrmListView,
} from '../src/app/lib/crm-list';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { createInMemoryRepository } from '../src/db/repository';
import { CrmApiRouter } from '../src/api/router';
import CompaniesListView, { companyQueryFromView, type CompanyListResponse } from '../src/app/components/company-record/CompaniesListView';
import ContactsListView, { type ContactListRow } from '../src/app/components/ContactsListView';
import DealsListView from '../src/app/components/DealsListView';
import type { EnrichedDeal, EnrichedPipeline } from '../src/app/components/DealsKanbanTab';

const NOW = new Date('2026-12-15T12:00:00Z');
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();
const daysAhead = (n: number) => new Date(NOW.getTime() + n * 86_400_000).toISOString();
const src = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

const OPTS = { allowedColumns: ['a', 'b', 'c'], allowedFilters: ['q', 'owner', 'created'], allowedSorts: ['name:asc', 'name:desc'] };
const DEFAULTS = defaultCrmViews(['a', 'b'], { all: 'Todas as empresas', mine: 'Minhas empresas' }, { sort: 'name:asc' });

class MemStorage {
  data = new Map<string, string>();
  getItem(k: string) {
    return this.data.has(k) ? this.data.get(k)! : null;
  }
  setItem(k: string, v: string) {
    this.data.set(k, v);
  }
}

describe('crm-list — filtros', () => {
  it('janela de datas no passado (7/30/90/365), NONE = sem data e vazio = qualquer', () => {
    assert.equal(matchesDateRange(daysAgo(3), '7', NOW), true);
    assert.equal(matchesDateRange(daysAgo(10), '7', NOW), false);
    assert.equal(matchesDateRange(daysAgo(200), '365', NOW), true);
    assert.equal(matchesDateRange(null, '30', NOW), false);
    assert.equal(matchesDateRange(null, 'NONE', NOW), true);
    assert.equal(matchesDateRange(daysAgo(1), 'NONE', NOW), false);
    assert.equal(matchesDateRange(null, '', NOW), true);
    assert.equal(matchesDateRange(daysAhead(2), '7', NOW), false, 'data futura não conta como "últimos dias"');
  });

  it('data de fechamento: atrasados, próximos 30/90, este ano e sem data', () => {
    assert.equal(matchesCloseRange(daysAgo(1), 'OVERDUE', NOW), true);
    assert.equal(matchesCloseRange(daysAhead(10), 'NEXT_30', NOW), true);
    assert.equal(matchesCloseRange(daysAhead(60), 'NEXT_30', NOW), false);
    assert.equal(matchesCloseRange(daysAhead(60), 'NEXT_90', NOW), true);
    assert.equal(matchesCloseRange(null, 'NONE', NOW), true);
    assert.equal(matchesCloseRange('2026-03-01T12:00:00Z', 'THIS_YEAR', NOW), true);
  });

  it('contato: proprietário (nome ou sem proprietário), status do lead e datas', () => {
    const c = { ownerId: 'u1', ownerName: 'Ana Souza', leadStatus: 'CONNECTED', createdAt: daysAgo(2), lastActivityAt: null, customProperties: {} };
    assert.equal(contactMatchesExtraFilters(c, { owner: 'ana souza' }, NOW), true);
    assert.equal(contactMatchesExtraFilters(c, { owner: 'Bruno' }, NOW), false);
    assert.equal(contactMatchesExtraFilters(c, { owner: '__none__' }, NOW), false);
    assert.equal(contactMatchesExtraFilters({ ...c, ownerId: null, ownerName: '' }, { owner: '__none__' }, NOW), true);
    assert.equal(contactMatchesExtraFilters(c, { leadStatus: 'CONNECTED', created: '7' }, NOW), true);
    assert.equal(contactMatchesExtraFilters(c, { leadStatus: 'NEW' }, NOW), false);
    assert.equal(contactMatchesExtraFilters(c, { activity: 'NONE' }, NOW), true);
    assert.equal(contactMatchesExtraFilters(c, { activity: '30' }, NOW), false);
  });

  it('negócios: pipeline, "Meus", proprietário, etapa, fechamento e busca por CNPJ; ordenação', () => {
    const deals = [
      { id: 'd1', title: 'Locação servidores', value: 5000, ownerId: 'u1', ownerName: 'Ana', stageId: 's1', status: 'OPEN', pipelineId: 'p1', createdAt: daysAgo(1), expectedCloseDate: daysAhead(10), company: { name: 'Alfa Ltda', cnpj: '11.222.333/0001-81' } },
      { id: 'd2', title: 'Switches', value: 9000, ownerId: 'u2', ownerName: 'Bruno', stageId: 's2', status: 'WON', pipelineId: 'p1', createdAt: daysAgo(40), expectedCloseDate: daysAgo(5), company: { name: 'Beta SA', cnpj: '' } },
      { id: 'd3', title: 'Firewall', value: 1000, ownerId: null, ownerName: '', stageId: 's9', status: 'OPEN', pipelineId: 'p2', createdAt: daysAgo(400), expectedCloseDate: null, company: null },
    ];
    const ids = (v: Partial<CrmListView>, mine?: { id?: string; email?: string; name?: string }) =>
      filterDealsForList(deals, { filters: {}, ...v } as CrmListView, { mine, now: NOW }).map((d) => d.id);
    assert.deepEqual(ids({ pipelineId: 'p1' }), ['d1', 'd2']);
    assert.deepEqual(ids({ builtin: 'MINE' }, { id: 'u2' }), ['d2']);
    assert.deepEqual(ids({ builtin: 'MINE' }), [], '"Meus" sem usuário não mostra nada (fail-closed)');
    assert.deepEqual(ids({ filters: { owner: 'ana' } }), ['d1']);
    assert.deepEqual(ids({ filters: { owner: '__none__' } }), ['d3']);
    assert.deepEqual(ids({ filters: { stage: 's2' } }), ['d2']);
    assert.deepEqual(ids({ filters: { close: 'OVERDUE' } }), ['d2']);
    assert.deepEqual(ids({ filters: { created: '30' } }), ['d1']);
    assert.deepEqual(ids({ filters: { q: '333000' } }), ['d1'], 'busca por dígitos do CNPJ');
    assert.deepEqual(ids({ filters: { q: 'firew' } }), ['d3']);
    assert.deepEqual(sortDealsForList(deals, 'value:desc').map((d) => d.id), ['d2', 'd1', 'd3']);
    assert.deepEqual(sortDealsForList(deals, 'title:asc').map((d) => d.id), ['d3', 'd1', 'd2']);
    assert.deepEqual(sortDealsForList(deals, 'closeDate:asc').map((d) => d.id), ['d2', 'd1', 'd3'], 'sem data vai para o fim');
    assert.equal(activeFilterCount({ q: 'x', owner: 'a', created: '' }), 1, 'a busca não conta como filtro');
  });

  it('parâmetros de GET /api/contacts: limit/offset pela página, sort válido e filtros', () => {
    const p = buildContactListParams({ filters: { q: 'ana', owner: 'Ana', created: '30', leadStatus: 'NEW' }, sort: 'name_asc', perPage: 50, builtin: 'MINE' }, 3);
    assert.equal(p.get('limit'), '50');
    assert.equal(p.get('offset'), '100');
    assert.equal(p.get('sort'), 'name_asc');
    assert.equal(p.get('search'), 'ana');
    assert.equal(p.get('owner'), 'Ana');
    assert.equal(p.get('created'), '30');
    assert.equal(p.get('leadStatus'), 'NEW');
    assert.equal(p.get('mine'), '1');
    const d = buildContactListParams({ filters: {}, sort: 'drop table', perPage: 999 }, 1);
    assert.equal(d.get('sort'), 'recent');
    assert.equal(d.get('limit'), '25', 'por página fora de 25/50/100 cai em 25');
    assert.equal(d.get('mine'), null);
  });

  it('empresas: visualização -> consulta de GET /api/companies/list', () => {
    const q = companyQueryFromView({ ...DEFAULTS[1], filters: { q: 'alfa', owner: 'Ana', icp: 'TIER_1' }, sort: 'createdAt:desc', perPage: 100 }, 2);
    assert.equal(q.view, 'MINE');
    assert.equal(q.q, 'alfa');
    assert.equal(q.icp, 'TIER_1');
    assert.equal(q.sort, 'createdAt');
    assert.equal(q.dir, 'desc');
    assert.equal(q.page, 2);
    assert.equal(q.perPage, 100);
  });
});

describe('crm-list — paginação', () => {
  it('páginas, limites e janela "1 2 3 … 11"', () => {
    assert.equal(pageCount(0, 25), 1);
    assert.equal(pageCount(8117, 25), 325);
    assert.equal(pageCount(1674, 100), 17);
    assert.equal(clampPage(999, 60, 25), 3);
    assert.equal(clampPage(-2, 60, 25), 1);
    assert.deepEqual(pageSlice([1, 2, 3, 4, 5], 2, 2), [3, 4]);
    assert.deepEqual(pageSlice([1, 2, 3], 9, 2), [3], 'página além do fim cai na última');
    assert.deepEqual(paginationWindow(1, 11), [1, 2, 3, 4, '…', 11]);
    assert.deepEqual(paginationWindow(6, 11), [1, '…', 5, 6, 7, '…', 11]);
    assert.deepEqual(paginationWindow(11, 11), [1, '…', 8, 9, 10, 11]);
    assert.deepEqual(paginationWindow(2, 3), [1, 2, 3]);
    assert.equal(sanitizePerPage(50), 50);
    assert.equal(sanitizePerPage('100'), 100);
    assert.equal(sanitizePerPage(10), 25);
  });
});

describe('crm-list — persistência das visualizações (localStorage por usuário)', () => {
  it('chave por objeto e usuário', () => {
    assert.equal(crmListStorageKey('contacts', 'Ana@Example.com'), 'stihub.crm.list.v1.contacts.ana@example.com');
    assert.equal(crmListStorageKey('deals', null), 'stihub.crm.list.v1.deals.anonimo');
    assert.notEqual(crmListStorageKey('companies', 'u1'), crmListStorageKey('companies', 'u2'));
  });

  it('sem nada salvo: as duas visualizações padrão; JSON quebrado não derruba', () => {
    const s = new MemStorage();
    const st = loadCrmListState(s, 'k', DEFAULTS, OPTS);
    assert.deepEqual(st.views.map((v) => v.builtin), ['ALL', 'MINE']);
    assert.equal(st.activeId, 'all');
    s.setItem('k', '{quebrado');
    assert.equal(loadCrmListState(s, 'k', DEFAULTS, OPTS).views.length, 2);
    assert.equal(loadCrmListState(null, 'k', DEFAULTS, OPTS).views.length, 2);
  });

  it('salva e recarrega visualização nova com filtros, colunas, ordem e por página', () => {
    const s = new MemStorage();
    let st = loadCrmListState(s, 'k', DEFAULTS, OPTS);
    const v = createCrmView({ ...st.views[0], filters: { owner: 'Ana' }, columns: ['c', 'a'], perPage: 50, sort: 'name:desc' }, 'Clientes SP', 'view-1');
    st = upsertCrmView(st, v);
    assert.equal(saveCrmListState(s, 'k', st), true);
    const back = loadCrmListState(s, 'k', DEFAULTS, OPTS);
    const got = back.views.find((x) => x.id === 'view-1')!;
    assert.equal(back.activeId, 'view-1');
    assert.equal(got.name, 'Clientes SP');
    assert.equal(got.builtin, undefined);
    assert.deepEqual(got.columns, ['c', 'a']);
    assert.deepEqual(got.filters, { owner: 'Ana' });
    assert.equal(got.perPage, 50);
    assert.equal(got.sort, 'name:desc');
  });

  it('descarta colunas/filtros/ordenação fora do domínio e mantém nome fixo das padrão', () => {
    const st = parseCrmListState(
      {
        activeId: 'nao-existe',
        views: [
          { id: 'all', name: 'Renomeada', filters: { owner: 'Ana', hack: 'x', created: '' }, columns: ['zzz', 'b', 'b'], sort: '1;drop', perPage: 7, display: 'board' },
          { id: 'v2', name: '\u0007  Minha\u0000 ', columns: [], filters: null },
        ],
      },
      DEFAULTS,
      OPTS
    );
    const all = st.views[0];
    assert.equal(all.name, 'Todas as empresas');
    assert.deepEqual(all.filters, { owner: 'Ana' });
    assert.deepEqual(all.columns, ['b']);
    assert.equal(all.sort, 'name:asc');
    assert.equal(all.perPage, 25);
    assert.equal(all.display, 'board');
    assert.equal(st.views.find((v) => v.id === 'v2')!.name, 'Minha');
    assert.deepEqual(st.views.find((v) => v.id === 'v2')!.columns, ['a', 'b'], 'sem colunas válidas volta ao padrão');
    assert.equal(st.activeId, 'all');
  });

  it('limite de visualizações, clonar, excluir (padrão não exclui) e rascunho sujo', () => {
    let st = parseCrmListState(null, DEFAULTS, OPTS);
    for (let i = 0; i < CRM_LIST_MAX_VIEWS + 5; i++) st = upsertCrmView(st, createCrmView(st.views[0], 'V' + i, 'v' + i));
    assert.equal(st.views.length, CRM_LIST_MAX_VIEWS);
    const c = cloneCrmView({ ...DEFAULTS[0], filters: { owner: 'Ana' } }, 'c1');
    assert.equal(c.name, 'Todas as empresas (cópia)');
    assert.equal(c.builtin, undefined);
    assert.deepEqual(c.filters, { owner: 'Ana' });
    assert.equal(removeCrmView(st, 'all'), st, 'visualização padrão não é excluída');
    const after = removeCrmView({ ...st, activeId: 'v0' }, 'v0');
    assert.ok(!after.views.some((v) => v.id === 'v0'));
    assert.equal(after.activeId, 'all');
    assert.equal(isCrmViewDirty(DEFAULTS[0], { ...DEFAULTS[0] }), false);
    assert.equal(isCrmViewDirty(DEFAULTS[0], { ...DEFAULTS[0], filters: { owner: 'Ana' } }), true);
    assert.equal(isCrmViewDirty(DEFAULTS[0], { ...DEFAULTS[0], filters: { owner: '' } }), false);
  });

  it('colunas: normalizar, ligar/desligar (mínimo 1) e mover', () => {
    assert.deepEqual(normalizeColumns(['b', 'x', 'b', 'a'], ['a', 'b'], ['a']), ['b', 'a']);
    assert.deepEqual(normalizeColumns('x', ['a'], ['a']), ['a']);
    assert.deepEqual(toggleColumn(['a', 'b'], 'a'), ['b']);
    assert.deepEqual(toggleColumn(['a'], 'a'), ['a'], 'a última coluna não sai');
    assert.deepEqual(toggleColumn(['a'], 'c'), ['a', 'c']);
    assert.deepEqual(moveColumn(['a', 'b', 'c'], 'c', -1), ['a', 'c', 'b']);
    assert.deepEqual(moveColumn(['a', 'b'], 'a', -1), ['a', 'b']);
  });
});

describe('crm-list — Excluir em massa (RBAC, confirmação e trava de dono)', () => {
  const perm = (del: boolean, extra: Record<string, unknown> = {}) => ({ crmItemPermissions: { 'crm.contacts': { view: true, edit: true, delete: del } }, ...extra });
  it('permissão de excluir: delete do item e a alçada canDeleteCrmRecords quando informada (fail-closed)', () => {
    assert.equal(canDeleteCrmItemFromPermissions(null, 'crm.contacts'), false);
    assert.equal(canDeleteCrmItemFromPermissions({}, 'crm.contacts'), false);
    assert.equal(canDeleteCrmItemFromPermissions(perm(false), 'crm.contacts'), false);
    assert.equal(canDeleteCrmItemFromPermissions(perm(true), 'crm.contacts'), true);
    assert.equal(canDeleteCrmItemFromPermissions(perm(true), 'crm.companies'), false, 'outro item sem matriz');
    assert.equal(canDeleteCrmItemFromPermissions(perm(true, { crmPermissions: { canDeleteCrmRecords: false } }), 'crm.contacts'), false);
    assert.equal(canDeleteCrmItemFromPermissions(perm(true, { crmPermissions: { canDeleteCrmRecords: true } }), 'crm.contacts'), true);
    assert.equal(canExportCrmDataFromUser({ crmPermissions: { canExportCrmData: true } }), true);
    assert.equal(canExportCrmDataFromUser({}), false);
  });

  it('botão Excluir: some sem permissão; desativado sem seleção ou sem negócio próprio', () => {
    assert.deepEqual(bulkDeleteGate({ canDelete: false, selectedCount: 3 }).visible, false);
    assert.equal(bulkDeleteGate({ canDelete: true, selectedCount: 0 }).enabled, false);
    assert.equal(bulkDeleteGate({ canDelete: true, selectedCount: 2 }).enabled, true);
    const g = bulkDeleteGate({ canDelete: true, selectedCount: 2, deletableCount: 0 });
    assert.equal(g.visible, true);
    assert.equal(g.enabled, false);
    assert.match(g.reason, /dono/);
  });

  it('confirmação digitada: EXCLUIR (sem diferenciar maiúsculas) e contagem > 0', () => {
    assert.equal(isBulkDeleteConfirmed('EXCLUIR', 3), true);
    assert.equal(isBulkDeleteConfirmed('  excluir ', 1), true);
    assert.equal(isBulkDeleteConfirmed('excluir', 0), false);
    assert.equal(isBulkDeleteConfirmed('sim', 3), false);
    assert.equal(isBulkDeleteConfirmed('', 3), false);
  });

  it('negócios: separa os do dono dos bloqueados (DEAL_NOT_OWNER); admin/diretoria/TODOS editam todos', () => {
    const deals = [{ id: 'a', ownerId: 'u1' }, { id: 'b', ownerId: 'u2' }, { id: 'c', ownerId: 'vend@example.com' }];
    const seller = { id: 'u1', email: 'vend@example.com', roleId: 'VENDEDOR_SALES', scope: 'PROPRIOS' };
    const p = partitionDealsByOwnerLock(deals, seller);
    assert.deepEqual(p.allowed.map((d) => d.id), ['a', 'c']);
    assert.deepEqual(p.blocked.map((d) => d.id), ['b']);
    assert.equal(partitionDealsByOwnerLock(deals, { id: 'x', roleId: 'DIRETORIA' }).blocked.length, 0);
    assert.equal(partitionDealsByOwnerLock(deals, { id: 'x', scope: 'TODOS' }).blocked.length, 0);
    assert.equal(partitionDealsByOwnerLock(deals, null).allowed.length, 0, 'sem sessão: nada (fail-closed)');
  });

  it('execução em massa junta sucessos e falhas, com mensagem', async () => {
    const r = await runBulk(['a', 'b', 'c', 'd'], async (id) => (id === 'b' ? { ok: false, message: 'Em uso' } : id === 'd' ? Promise.reject(new Error('rede')) : { ok: true }), 2);
    assert.deepEqual(r.ok.sort(), ['a', 'c']);
    assert.equal(r.failed.length, 2);
    assert.match(bulkResultMessage(r, 'excluído', { one: 'contato', many: 'contatos' }), /^2 contatos excluídos; 2 não puderam/);
    assert.equal(bulkResultMessage({ ok: ['x'], failed: [] }, 'excluída', { one: 'empresa', many: 'empresas' }), '1 empresa excluída.');
  });
});

describe('crm-list — CSV da visualização', () => {
  it('BOM, separador ;, aspas e proteção contra fórmula', () => {
    assert.equal(csvCell('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
    assert.equal(csvCell('+5511'), "'+5511");
    assert.equal(csvCell('a;b'), '"a;b"');
    const csv = rowsToCsv(['Nome', 'E-mail'], [['Ana', 'ana@example.com'], ['-1', '']]);
    assert.ok(csv.startsWith('\uFEFFNome;E-mail\r\n'));
    assert.ok(csv.includes("'-1;"));
  });
});

describe('GET /api/contacts — filtros novos da lista (servidor)', () => {
  const HTTP = { _fromHttpBridge: '1' };
  const tok = (uid: string, email: string, roleId: string) =>
    signStiHubSessionToken({
      uid, email, name: 'Usuário', roleId,
      scope: roleId === 'SUPER_ADMIN' ? 'TODOS' : 'PROPRIOS',
      enabledModules: ['CRM', 'ERP', 'CHAMADOS'], moduleAccess: { crm: true, erp: true, chamados: true },
      mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR',
      iat: Date.now() - 1000, exp: Date.now() + 3_600_000,
    } as Parameters<typeof signStiHubSessionToken>[0]);
  const setup = () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    repo.createContact({ firstName: 'Ana', lastName: 'Teste', email: 'ana.teste@example.com', ownerId: 'usr-admin-l', ownerName: 'Admin Lista', leadStatus: 'CONNECTED' } as never);
    repo.createContact({ firstName: 'Bruno', lastName: 'Teste', email: 'bruno.teste@example.com', ownerId: 'usr-outro', ownerName: 'Outro Dono', leadStatus: 'NEW' } as never);
    const admin = tok('usr-admin-l', 'admin.lista@example.com', 'SUPER_ADMIN');
    const get = (q: Record<string, string>) => router.dispatch({ method: 'GET', path: '/api/contacts', query: { ...HTTP, ...q, _sessionToken: admin }, body: {} });
    const names = async (q: Record<string, string>) => {
      const r = await get({ limit: '50', offset: '0', sort: 'name_asc', ...q });
      assert.equal(r.status, 200);
      return ((r.body as { data: Array<{ firstName: string }> }).data || []).map((c) => c.firstName).filter((n) => n === 'Ana' || n === 'Bruno');
    };
    return { names, get };
  };
  it('proprietário, status do lead, data de criação e "Meus contatos"', async () => {
    const { names } = setup();
    assert.deepEqual(await names({}), ['Ana', 'Bruno']);
    assert.deepEqual(await names({ owner: 'outro dono' }), ['Bruno']);
    assert.deepEqual(await names({ leadStatus: 'CONNECTED' }), ['Ana']);
    assert.deepEqual(await names({ created: '7' }), ['Ana', 'Bruno']);
    assert.deepEqual(await names({ created: 'NONE' }), []);
    assert.deepEqual(await names({ mine: '1' }), ['Ana']);
  });
  it('sem sessão continua 401 (o filtro novo não abre a rota)', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const r = await router.dispatch({ method: 'GET', path: '/api/contacts', query: { _fromHttpBridge: '1', owner: 'x', mine: '1' }, body: {} });
    assert.equal(r.status, 401);
  });
});

describe('Telas — Empresas, Contatos e Negócios no mesmo layout', () => {
  const noHubspot = (html: string) => assert.ok(!/hubspot/i.test(html), 'a interface não escreve o nome do fornecedor antigo');

  it('Empresas: abas, ferramentas, filtros rápidos, colunas e paginação', () => {
    const response: CompanyListResponse = {
      data: [
        { id: 'co1', name: 'Alfa Exemplo Ltda', domain: 'alfa.example.com', domainHref: 'https://alfa.example.com', email: 'contato@alfa.example.com', industry: 'Tecnologia', notes: '', phone: '', address: '', icpTier: '', icpLabel: '', website: null, parentCompany: null, contactsCount: 2, primaryContact: { id: 'c1', name: 'Ana Teste' }, dealsCount: 0, ownerName: '', leadStatus: '', cnpj: '', city: '', state: '', createdAt: null, lastActivityAt: null },
      ],
      total: 1674,
      page: 1,
      perPage: 25,
      pages: 67,
      facets: { owners: ['Ana Teste'], industries: ['Tecnologia'], leadStatuses: [], states: [] },
    };
    const html = renderToStaticMarkup(React.createElement(CompaniesListView, { onOpenCompany: () => undefined, initialResponse: response, canCreateCompany: true, onCreateCompany: () => undefined }));
    for (const label of ['Empresas', 'Todas as empresas', 'Minhas empresas', 'Pesquisar ( / )', 'Filtrar', 'Classificar por', 'Proprietário da empresa', 'Data de criação', 'Data da última atividade', 'Status do lead', 'Todos os filtros', 'Nome da empresa', 'Empresa → Contatos', '2 registros', 'Nome de domínio', 'E-mail principal', 'Setor', 'Notas', 'Número de telefone', 'Endereço', 'ICP', '1.674 empresas', '‹ Voltar', 'Próximo ›', '25 por página', 'Adicionar empresas', 'Exibir configurações', 'Adicionar colunas', '--']) {
      assert.ok(html.includes(label), label);
    }
    noHubspot(html);
  });

  it('Contatos: colunas da referência e contagem do servidor', () => {
    const rows = [
      { id: 'c1', firstName: 'Ana', lastName: 'Teste', email: 'ana.teste@example.com', phone: null, jobTitle: 'Compradora', lifecycleStage: 'LEAD', leadStatus: 'NEW', leadScore: 0, completenessScore: 0, isValidEmail: true, isValidPhone: false, ownerId: null, companyId: 'co1', enrichedAt: null, enrichmentSource: null, nextBestAction: null, customProperties: {}, lastActivityAt: null, createdAt: daysAgo(2), updatedAt: daysAgo(2) },
    ] as unknown as ContactListRow[];
    const companies = [{ id: 'co1', name: 'Alfa Exemplo Ltda' }] as never;
    const html = renderToStaticMarkup(React.createElement(ContactsListView, { companies, onOpenContact: () => undefined, initialRows: rows, initialTotal: 8117, canCreateContact: true, onCreateContact: () => undefined }));
    for (const label of ['Contatos', 'Todos os contatos', 'Meus contatos', 'Proprietário do contato', 'Data de criação', 'Data da última atividade', 'Status do lead', 'Nome', 'Sobrenome', 'E-mail', 'Contato → Empresas', 'Contato → Empresa (principal)', 'Nome da empresa', 'Posição', 'Alfa Exemplo Ltda', 'ana.teste@example.com', '8.117 contatos', 'Adicionar contatos', '325']) {
      assert.ok(html.includes(label), label);
    }
    noHubspot(html);
  });

  it('Negócios em tabela: pipeline, tabela/quadro, filtros e colunas', () => {
    const pipelines = [{ id: 'p1', name: 'Vendas', isDefault: true, currency: 'BRL', stages: [{ id: 's1', pipelineId: 'p1', name: 'Perdido', order: 1, defaultProbability: 0, dealRottingDays: 30, isClosed: true, dealsCount: 1, totalValue: 0, weightedValue: 0, deals: [] }] }] as unknown as EnrichedPipeline[];
    const deals = [{ id: 'd1', title: 'Servidor Exemplo', value: 1500, currency: 'BRL', pipelineId: 'p1', stageId: 's1', stageName: 'Perdido', status: 'LOST', ownerId: null, contactId: null, companyId: null, contact: null, company: null, customProperties: { solutionTag: 'Locação', numero_da_proposta: 'P-001' }, createdAt: daysAgo(3), updatedAt: daysAgo(3), lastActivityAt: null, expectedCloseDate: null, probability: 0, daysInactive: 0, isRotting: false, weightedValue: 0 }] as unknown as EnrichedDeal[];
    const html = renderToStaticMarkup(React.createElement(DealsListView, { deals, pipelines, onOpenDeal: () => undefined }));
    for (const label of ['Negócios', 'Todos os negócios', 'Meus negócios', 'Todos os pipelines', 'Exibir em tabela', 'Exibir em quadro', 'Proprietário do negócio', 'Data de fechamento', 'Nome do negócio', 'Negócio → Contatos', 'Etapa do negócio', 'Perdido (Vendas)', 'Valor', 'Negócio → Empresas', 'Motivo do ganho', 'Link da proposta', 'Pipeline', 'Solução', 'Locação', 'Número', 'P-001', '1 negócio']) {
      assert.ok(html.includes(label), label);
    }
    noHubspot(html);
  });

  it('ligações: Kanban mantém o quadro e usa a tabela nova; Excluir em massa com modal e RBAC', () => {
    const kanban = src('src/app/components/DealsKanbanTab.tsx');
    assert.ok(kanban.includes('<DealsListView'));
    assert.ok(kanban.includes("if (d === 'board') handleSelectViewMode('KANBAN')"));
    assert.ok(kanban.includes('data-testid="deals-kanban-board"'));
    const tab = src('src/app/components/ContactsCompaniesTab.tsx');
    assert.ok(tab.includes('<ContactsListView'));
    assert.ok(tab.includes('canDeleteCompanies={canDeleteCompanies}'));
    const page = src('src/app/page.tsx');
    assert.ok(page.includes("canDeleteCrmItemFromPermissions(activeRbacUser, 'crm.contacts')"));
    assert.ok(page.includes("canDeleteCrmItemFromPermissions(activeRbacUser, 'crm.companies')"));
    for (const f of ['src/app/components/ContactsListView.tsx', 'src/app/components/company-record/CompaniesListView.tsx', 'src/app/components/DealsListView.tsx']) {
      const s = src(f);
      assert.ok(s.includes('bulkDeleteGate('), f + ': Excluir passa pelo gate');
      assert.ok(s.includes('<BulkDeleteModal'), f + ': Excluir com modal de confirmação');
      assert.ok(/kind === 'delete' && canDelete/.test(s), f + ': modal só com permissão');
      assert.ok(s.includes("label: 'Inscrever no fluxo de trabalho', disabled: true, hint: soon"), f + ': fluxo desativado (sem envio)');
      assert.ok(!/sequences\/enroll|SEQUENCES_LIVE_SEND|FOLLOWUP_SEQUENCE_ENABLED/.test(s), f + ': nada de sequência/envio');
    }
    assert.ok(src('src/app/components/DealsListView.tsx').includes('partitionDealsByOwnerLock'));
  });
});

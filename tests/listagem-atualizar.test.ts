import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseListingData, CRM_LISTING_URL, ERP_COLLECTION_URL } from '../src/app/lib/list-refresh';

const src = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('parseListingData', () => {
  it('lê data e total do payload padrão das listagens', () => {
    const parsed = parseListingData({ data: [{ id: '1' }, { id: '2' }], total: 9, kpis: { x: 1 } });
    assert.equal(parsed.data.length, 2);
    assert.equal(parsed.total, 9);
    assert.equal((parsed.raw as { kpis: { x: number } }).kpis.x, 1);
  });

  it('tolera payload vazio ou inválido sem lançar', () => {
    assert.deepEqual(parseListingData(null).data, []);
    assert.equal(parseListingData(undefined).total, 0);
    assert.equal(parseListingData([]).data.length, 0);
    assert.equal(parseListingData({ data: 'x' }).data.length, 0);
    assert.equal(parseListingData({ data: [{ id: 'a' }] }).total, 1);
  });
});

describe('Botão Atualizar nas listagens', () => {
  const button = src('src/app/components/ListRefreshButton.tsx');

  it('é discreto, gira no carregamento, fica disabled e tem aria-label', () => {
    assert.match(button, /data-testid="list-refresh-button"/);
    assert.match(button, /animate-spin/);
    assert.match(button, /disabled=\{busy\}/);
    assert.match(button, /aria-label=\{accessible\}/);
    assert.match(button, /Atualizar listagem/);
    assert.doesNotMatch(button, /window\.location\.reload/);
  });

  it('as telas de listagem do ERP usam o botão e o endpoint da própria lista', () => {
    const erp = src('src/app/components/ErpGestaoClickTab.tsx');
    assert.match(erp, /from '\.\/ListRefreshButton'/);
    assert.match(erp, /listing="proposals"/);
    assert.match(erp, /setProposalsRefreshNonce/);
    assert.match(erp, /listing="invoices"/);
    assert.match(erp, /listing="rentalContracts"/);
    assert.match(erp, /listing="salesOrders"/);
    assert.match(erp, /listing="serviceOrders"/);
    assert.match(erp, /listing="catalog"/);
    assert.match(erp, /refreshErpListing\(\s*cadastrosSubTab === 'CLIENTES'\s*\? 'companies'/);
    assert.match(erp, /ERP_COLLECTION_URL/);
    assert.doesNotMatch(erp, /list-refresh-button[\s\S]{0,200}window\.location\.reload/);
  });

  it('financeiro, estoque, CRM e chamados recarregam só o recorte da tela', () => {
    const fin = src('src/app/components/ErpFinanceiroAndBanksView.tsx');
    assert.match(fin, /listing="financialEntries"/);
    assert.match(fin, /listing="invoices"/);
    assert.match(fin, /listing="bankAccounts"/);
    const stock = src('src/app/components/SetaErpTenPillarsAndPdv.tsx');
    assert.match(stock, /from '\.\/ListRefreshButton'/);
    assert.match(stock, /onRefreshList/);
    const contacts = src('src/app/components/ContactsCompaniesTab.tsx');
    assert.match(contacts, /Atualizar listagem de contatos/);
    assert.match(contacts, /Atualizar listagem de empresas/);
    const deals = src('src/app/components/DealsKanbanTab.tsx');
    assert.match(deals, /listing="deals"/);
    assert.match(deals, /onRefreshDeals/);
    const desk = src('src/app/components/ServiceDeskTab.tsx');
    assert.match(desk, /listing="tickets"/);
    assert.match(desk, /onRefreshTickets/);
    const page = src('src/app/page.tsx');
    assert.match(page, /refreshCrmListing\('companies'\)/);
    assert.match(page, /refreshCrmListing\(sub === 'COMPANIES' \? 'companies' : 'contacts'\)/);
    assert.match(page, /refreshCrmListing\('deals'\)/);
    assert.match(page, /refreshCrmListing\('tickets'\)/);
    assert.match(page, /CRM_LISTING_URL/);
    assert.doesNotMatch(page, /onRefreshDeals=\{async \(\) => \{\s*await fetchAllCrmData\(\)/);
  });

  it('mapeia cada listagem para o sub-endpoint correspondente', () => {
    assert.equal(CRM_LISTING_URL.contacts, '/api/contacts');
    assert.equal(CRM_LISTING_URL.companies, '/api/companies');
    assert.equal(CRM_LISTING_URL.deals, '/api/deals');
    assert.equal(CRM_LISTING_URL.tickets, '/api/tickets');
    const refresh = src('src/app/lib/list-refresh.ts');
    assert.match(refresh, /export async function fetchAllTicketPages/);
    assert.match(refresh, /q\.set\('limit', String\(pageSize\)\)/);
    const page = src('src/app/page.tsx');
    assert.match(page, /fetchAllTicketPages/);
    assert.equal(ERP_COLLECTION_URL.invoices, '/api/erp/invoices');
    assert.equal(ERP_COLLECTION_URL.rentalContracts, '/api/erp/rental-contracts');
    assert.equal(ERP_COLLECTION_URL.catalog, '/api/erp/catalog');
    assert.equal(ERP_COLLECTION_URL.financialEntries, '/api/erp/financial');
    assert.equal(ERP_COLLECTION_URL.serviceOrders, '/api/erp/service-orders?limit=500');
    assert.equal(ERP_COLLECTION_URL.salesOrders, '/api/erp/records/salesOrders');
  });

  it('GET /api/erp/records/:coleção devolve a listagem da coleção', () => {
    const router = src('src/api/router.ts');
    assert.match(router, /if \(method === 'GET' && !recId\) \{/);
    assert.match(router, /const list = \(state\[col\] \|\| \[\]\) as unknown\[\];/);
    assert.match(router, /return \{ status: 200, body: \{ data: list, total: list\.length \} \};/);
  });
});

describe('Texto do botão do autenticador', () => {
  it('passa a exibir Configurar Google Autenticador no lugar do texto antigo', () => {
    const panel = src('src/app/components/StiHubAdminRbacPanel.tsx');
    assert.match(panel, /Configurar Google Autenticador/);
    assert.doesNotMatch(panel, /Parear Google Authenticator \(QR \/ Base32\)/);
    const appSrc = src('src/app/components/StiHubAdminRbacPanel.tsx') + src('src/app/components/AdminSettingsCenterTab.tsx') + src('src/app/components/UserAccountModal.tsx') + src('src/app/login/page.tsx');
    assert.doesNotMatch(appSrc, /Parear Google Authenticator \(QR \/ Base32\)/);
  });
});

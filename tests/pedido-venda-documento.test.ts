// Pedido de venda como documento (aba nova + imprimir + PDF), so com login.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { createInMemoryRepository } from './helpers/legacy-proposal-fixtures';
import { CrmApiRouter } from '../src/api/router';
import { DEFAULT_COMPANY_EMITTER_SETTINGS } from '../src/modules/erp/daily-sync-service';
import { buildSaleOrderDocumentModel, saleOrderDocumentPath, saleOrderPdfFileName } from '../src/app/lib/sale-order-document';
import { buildSaleOrderPdf, buildSaleOrderPrintHtml } from '../src/app/lib/sale-order-pdf';
import { isSensitiveProposalPath } from '../src/app/lib/sensitive-paths';
import { isPublicStiHubPath } from '../src/middleware';
import type { ErpSaleOrder } from '../src/db/types';

const src = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const HTTP = { _fromHttpBridge: '1', _origin: 'https://sti-hub.setatelecom.com.br' };

function token(erp: boolean): string {
  return signStiHubSessionToken({
    uid: 'usr-seta-01',
    email: 'marcelo.mira@setatelecom.com.br',
    name: 'Marcelo Lopes Mira',
    roleId: 'SUPER_ADMIN',
    scope: 'TODOS',
    enabledModules: erp ? ['CRM', 'ERP'] : ['CRM'],
    moduleAccess: { crm: true, erp, chamados: false },
    mfaVerified: true,
    mfaMethod: 'TOTP_AUTHENTICATOR',
    iat: Date.now() - 1000,
    exp: Date.now() + 3_600_000,
  });
}

const SALE: ErpSaleOrder = {
  id: 'sale-doc-1',
  code: '3001',
  companyName: 'Cliente Pedido Ltda',
  companyLegalName: 'Cliente Pedido Comércio Ltda',
  companyCnpj: '03.241.757/0001-65',
  sellerName: 'Marcelo Mira',
  date: '2026-11-30',
  status: 'Concretizada',
  totalAmount: 0,
  itemsSummary: '',
  paymentMethod: 'PIX',
  paymentCondition: '30 dias',
  salesChannel: 'CANAL-INTERNO-X',
  costCenter: 'CC-INTERNO-Y',
  commissionAmount: 777,
  items: [
    { description: 'Switch 48p', code: 'SW48', quantity: 2, unitValue: 1000, unit: 'UN', itemType: 'PRODUCT' },
    { description: 'Cabo UTP', quantity: 10, unitValue: 5, discountPercent: 10, itemType: 'PRODUCT' },
  ],
  serviceItems: [{ description: 'Instalação', quantity: 1, unitValue: 300, itemType: 'SERVICE' }],
  freightValue: 50,
  discountType: 'BRL',
  discountAmount: 100,
  shippingCarrier: 'Transp Rápida',
  deliveryForecast: '5 dias',
  installments: [
    { number: 1, dueDate: '2026-12-30', amount: 1147.5, paymentMethod: 'PIX' },
    { number: 2, dueDate: '2027-01-30', amount: 1147.5, paymentMethod: 'PIX' },
  ],
  notes: 'Entregar na portaria.\nHorário comercial.',
  internalNotes: 'SEGREDO INTERNO NAO MOSTRAR',
  address: { street: 'Rua A', number: '10', district: 'Centro', city: 'Jundiaí', uf: 'SP', cep: '13213-008' },
};

const pdfText = (b: Uint8Array) => Buffer.from(b).toString('latin1');

describe('Pedido de venda: modelo do documento', () => {
  const m = buildSaleOrderDocumentModel({ sale: SALE, issuer: DEFAULT_COMPANY_EMITTER_SETTINGS });
  it('cabeçalho da empresa, itens, totais, pagamento e observações; sem campos internos', () => {
    assert.equal(m.issuer.cnpj, '09.449.088/0001-06');
    assert.equal(m.issuer.legalName, DEFAULT_COMPANY_EMITTER_SETTINGS.legalName);
    assert.equal(m.code, '3001');
    assert.equal(m.dateLabel, '30/11/2026');
    assert.equal(m.client.cnpj, '03.241.757/0001-65');
    assert.equal(m.products.length, 2);
    assert.equal(m.services.length, 1);
    assert.equal(m.products[1].subtotal.replace(/\s/g, ''), 'R$45,00');
    assert.equal(m.totals.total.replace(/\s/g, ''), 'R$2.295,00');
    assert.equal(m.paymentRows.length, 2);
    assert.deepEqual(m.notes, ['Entregar na portaria.', 'Horário comercial.']);
    const json = JSON.stringify(m);
    for (const secret of ['SEGREDO INTERNO', 'CANAL-INTERNO-X', 'CC-INTERNO-Y', '777']) assert.equal(json.includes(secret), false, secret);
    assert.equal(m.fileName, 'Pedido-3001-ClientePedidoLtda.pdf');
  });

  it('Trava Fiscal: CNPJ do cliente igual ao do emissor não é repetido; CNPJ vem do pedido, não é misturado', () => {
    const same = buildSaleOrderDocumentModel({ sale: { ...SALE, companyCnpj: '09449088000106' }, issuer: DEFAULT_COMPANY_EMITTER_SETTINGS });
    assert.equal(same.client.cnpj, 'não informado');
    const own = buildSaleOrderDocumentModel({
      sale: SALE,
      company: { cnpj: '11.111.111/0001-11', city: null, state: null },
      issuer: DEFAULT_COMPANY_EMITTER_SETTINGS,
    });
    assert.equal(own.client.cnpj, '03.241.757/0001-65');
  });

  it('PDF A4 válido, com cabeçalho e sem observação interna; muitas linhas quebram a página', () => {
    const txt = pdfText(buildSaleOrderPdf(m));
    assert.ok(txt.startsWith('%PDF-1.4'));
    assert.ok(txt.includes('/MediaBox [0 0 595.28 841.89]'));
    assert.ok(txt.includes('PEDIDO DE VENDA'));
    assert.ok(txt.includes('09.449.088/0001-06'));
    assert.equal(txt.includes('SEGREDO INTERNO'), false);
    const many = buildSaleOrderDocumentModel({
      sale: { ...SALE, items: Array.from({ length: 120 }, (_, i) => ({ description: `Item ${i} `.repeat(6), quantity: 1, unitValue: 10 + i, itemType: 'PRODUCT' as const })) },
      issuer: DEFAULT_COMPANY_EMITTER_SETTINGS,
    });
    const big = pdfText(buildSaleOrderPdf(many));
    assert.ok(Number((big.match(/\/Count (\d+)/) || [])[1]) >= 2);
    assert.ok(big.includes('%%EOF'));
  });

  it('HTML de impressão usa a cor #1e3a6e e não traz a observação interna', () => {
    const html = buildSaleOrderPrintHtml(m);
    assert.ok(html.includes('#1e3a6e'));
    assert.ok(html.includes('PEDIDO DE VENDA Nº 3001'));
    assert.equal(html.includes('SEGREDO INTERNO'), false);
  });

  it('caminho do documento e nome do arquivo', () => {
    assert.equal(saleOrderDocumentPath('sale x'), '/interno/venda/sale%20x');
    assert.equal(saleOrderPdfFileName('#12', 'A B'), 'Pedido-12-AB.pdf');
  });
});

describe('Pedido de venda: acesso só com login', () => {
  function setup() {
    const repo = createInMemoryRepository();
    repo.upsertErpCollectionRecord('salesOrders', SALE as unknown as Record<string, unknown>);
    return new CrmApiRouter(repo);
  }
  it('sem sessão 401 sem dados; sessão sem ERP 403; sessão ERP 200 sem observação interna; id e código; 404', async () => {
    const router = setup();
    const path = `/api/erp/sales-orders/${SALE.id}/document`;
    const anon = await router.dispatch({ method: 'GET', path, query: { ...HTTP } });
    assert.equal(anon.status, 401);
    assert.equal(JSON.stringify(anon.body).includes('Cliente Pedido'), false);
    const noErp = await router.dispatch({ method: 'GET', path, query: { ...HTTP, _sessionToken: token(false) } });
    assert.equal(noErp.status, 403);
    const ok = await router.dispatch({ method: 'GET', path, query: { ...HTTP, _sessionToken: token(true) } });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(JSON.stringify(ok.body).includes('SEGREDO INTERNO'), false);
    const byCode = await router.dispatch({ method: 'GET', path: '/api/erp/sales-orders/3001/document', query: { ...HTTP, _sessionToken: token(true) } });
    assert.equal(byCode.status, 200);
    const none = await router.dispatch({ method: 'GET', path: '/api/erp/sales-orders/nao-existe/document', query: { ...HTTP, _sessionToken: token(true) } });
    assert.equal(none.status, 404);
  });

  it('a página e a API NÃO são públicas e saem com no-store/no-referrer/noindex', () => {
    assert.equal(isPublicStiHubPath('/interno/venda/sale-doc-1'), false);
    assert.equal(isPublicStiHubPath('/api/erp/sales-orders/sale-doc-1/document'), false);
    assert.equal(isSensitiveProposalPath('/interno/venda/sale-doc-1'), true);
    assert.equal(isSensitiveProposalPath('/api/erp/sales-orders/sale-doc-1/document'), true);
  });
});

describe('Vendas: lupa abre o documento em aba nova', () => {
  it('a lupa é um link para /interno/venda/:id em nova aba; Editar e o modo leitura continuam', () => {
    const tab = src('src/app/components/ErpGestaoClickTab.tsx');
    assert.match(tab, /href=\{`\/interno\/venda\/\$\{encodeURIComponent\(v\.id\)\}`\}\s*target="_blank"/);
    assert.match(tab, /title="Visualizar pedido \(documento em nova aba, com PDF\)"/);
    assert.match(tab, /setViewingSaleOrder\(false\);\s*setEditingSaleOrder\(v\);/);
    const page = src('src/app/interno/venda/[id]/page.tsx');
    assert.match(page, /\/api\/erp\/sales-orders\//);
    assert.match(page, /\/login\?next=/);
    const view = src('src/app/components/SaleOrderDocumentView.tsx');
    assert.match(view, /data-testid="sale-order-print"/);
    assert.match(view, /data-testid="sale-order-download-pdf"/);
    assert.match(view, /#1e3a6e/);
    assert.equal(/internalNotes/.test(view), false);
  });

  it('o menu ⋮ tem "Visualizar pedido" abrindo o documento em aba nova, e a tabela não é cortada no celular', () => {
    const tab = src('src/app/components/ErpGestaoClickTab.tsx');
    const menu = src('src/app/components/SaleEmitFiscalMenu.tsx');
    assert.match(menu, /Visualizar pedido/);
    assert.match(menu, /documentHref/);
    assert.match(menu, /target="_blank"/);
    assert.match(tab, /documentHref=\{\`\/interno\/venda\/\$\{encodeURIComponent\(v\.id\)\}\`\}/);
    // a área principal tem overflow-x-hidden; a listagem de vendas precisa de scroll horizontal
    assert.match(tab, /overflow-x-auto -mx-3 px-3 sm:mx-0 sm:px-0/);
    const salesBlock = tab.slice(tab.indexOf("{activeSection === 'VENDAS' && !saleNfePrefill && !editingSaleOrder"));
    assert.match(salesBlock, /overflow-x-auto -mx-3 px-3 sm:mx-0 sm:px-0/);
    assert.match(salesBlock, /whitespace-nowrap space-x-1/);
  });
});

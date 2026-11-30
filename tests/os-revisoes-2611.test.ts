// OS: revisoes de 26/11 (Marcéllo): tipo de servico e equipamentos locados na OS/PDF, alerta de
// geracao por cliente, envio ao cliente com PDF anexado na hora, itens com part number/qtd/valores
// e mapeamento completo Orcamento -> OS (equipamentos, servicos, SPARE e valores).
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { createInMemoryRepository } from './helpers/legacy-proposal-fixtures';
import { CrmApiRouter } from '../src/api/router';
import { DEFAULT_COMPANY_EMITTER_SETTINGS } from '../src/modules/erp/daily-sync-service';
import { buildServiceOrderDocumentModel, buildServiceOrderPdf, serviceOrderIssuerFromEmitter } from '../src/modules/erp/service-order-document';
import {
  buildServiceOrderFromProposal,
  normalizeServiceOrderItems,
  serviceOrderEquipmentSummary,
  serviceOrderItemsFromRentalContract,
  serviceOrderItemsTotal,
  serviceOrderRecipientEmails,
} from '../src/modules/erp/service-order-items';
import { computeServiceOrderAlerts, serviceOrderCustomerKey } from '../src/modules/erp/service-order-schedule';
import { duplicateServiceOrder } from '../src/modules/erp/service-order-workflow';
import { buildServiceOrderEmailPayload } from '../src/app/lib/service-order-email-payload';
import type { Company, Contact, ErpCommercialProposal, ErpRentalContract, ErpServiceOrder } from '../src/db/types';

const src = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const HTTP = { _fromHttpBridge: '1', _origin: 'https://sti-hub.vercel.app' };
const issuer = serviceOrderIssuerFromEmitter(DEFAULT_COMPANY_EMITTER_SETTINGS);
const pdfText = (bytes: Uint8Array) => Buffer.from(bytes).toString('latin1');

const saved: Record<string, string | undefined> = {};
before(() => {
  saved.STI_HUB_SESSION_SECRET = process.env.STI_HUB_SESSION_SECRET;
  process.env.STI_HUB_SESSION_SECRET = process.env.STI_HUB_SESSION_SECRET || 's'.repeat(48);
});
after(() => {
  if (saved.STI_HUB_SESSION_SECRET === undefined) delete process.env.STI_HUB_SESSION_SECRET;
  else process.env.STI_HUB_SESSION_SECRET = saved.STI_HUB_SESSION_SECRET;
});

function token(): string {
  return signStiHubSessionToken({
    uid: 'usr-seta-01',
    email: 'marcelo.mira@setatelecom.com.br',
    name: 'Marcelo Lopes Mira',
    roleId: 'SUPER_ADMIN',
    scope: 'TODOS',
    enabledModules: ['CRM', 'ERP', 'CHAMADOS'],
    moduleAccess: { crm: true, erp: true, chamados: true },
    mfaVerified: true,
    mfaMethod: 'TOTP_AUTHENTICATOR',
    iat: Date.now() - 1000,
    exp: Date.now() + 3_600_000,
  });
}

// Dados ficticios (CNPJs validos de exemplo, empresas inexistentes).
const CNPJ_A = '11.222.333/0001-81';
const CNPJ_B = '45.723.174/0001-10';

function proposal(over: Partial<ErpCommercialProposal> = {}): ErpCommercialProposal {
  return {
    id: 'prop-os-rev-1',
    code: 'ORC-2026-4801',
    title: 'Locação de switches + spare',
    budgetType: 'LOCACAO',
    serviceType: 'Locação de equipamentos + Spare parts',
    companyId: 'co-os-rev-a',
    companyName: 'Cliente Ficticio A Ltda',
    companyCnpj: CNPJ_A,
    contactId: null,
    contactName: 'Ana Teste',
    contactEmail: 'ana@cliente-a.example',
    dealId: null,
    sellerName: 'Vendedor Teste',
    status: 'APROVADA' as ErpCommercialProposal['status'],
    contractMonths: 12,
    paymentCondition: 'Boleto',
    validUntil: '2026-12-31',
    items: [
      { id: 'i1', sku: 'C9200L-24P-4G', description: 'Switch Cisco Catalyst 9200L 24p PoE', itemType: 'PRODUCT', fiscalNature: 'LOCACAO_BENS_MOVEIS', ncmOrServiceCode: '8517', quantity: 4, unitPrice: 350, discountPercent: 0, isRecurring: true, totalMonthly: 1400 },
      { id: 'i2', sku: 'PWR-C5-125WAC-SPARE', description: 'Fonte reserva (spare)', itemType: 'PRODUCT', fiscalNature: 'LOCACAO_BENS_MOVEIS', ncmOrServiceCode: '8504', quantity: 2, unitPrice: 40, discountPercent: 0, isRecurring: true, totalMonthly: 80 },
      { id: 'i3', sku: 'SRV-NOC-24X7', description: 'Monitoramento NOC 24x7', itemType: 'SERVICE', fiscalNature: 'SERVICO_TECNICO_TI_TELECOM', ncmOrServiceCode: '1.07', quantity: 1, unitPrice: 500, discountPercent: 10, isRecurring: true, totalMonthly: 450 },
      { id: 'i4', sku: 'SPARE-8X5-NBD', description: 'Contrato Spare Parts 8x5 NBD', itemType: 'SERVICE', fiscalNature: 'SERVICO_TECNICO_TI_TELECOM', ncmOrServiceCode: '1.07', quantity: 1, unitPrice: 0, discountPercent: 0, isRecurring: true, totalMonthly: 300, subtotal: 300 },
    ],
    monthlyRecurringTotal: 2230,
    oneTimeSetupTotal: 0,
    totalContractValue: 26760,
    commercialNotes: '',
    technicalClauses: '',
    createdAt: '2026-11-01T12:00:00Z',
    updatedAt: '2026-11-01T12:00:00Z',
    ...over,
  } as ErpCommercialProposal;
}

function baseOs(over: Partial<ErpServiceOrder> = {}): ErpServiceOrder {
  return {
    id: 'os-rev-1',
    code: '7001',
    companyName: 'Cliente Ficticio A Ltda',
    companyId: 'co-os-rev-a',
    companyCnpj: CNPJ_A,
    sellerName: '',
    technicianName: 'Wesley Brito',
    entryDate: '01/11/2026',
    exitDate: '',
    status: 'Em aberto',
    totalAmount: 0,
    description: 'Medição mensal',
    ...over,
  };
}

function contract(over: Partial<ErpRentalContract> = {}): ErpRentalContract {
  return {
    id: 'ctr-os-rev-1',
    contractNumber: 'LOC-2026-900',
    title: 'Locação ficticia',
    companyId: 'co-os-rev-a',
    companyName: 'Cliente Ficticio A Ltda',
    companyCnpj: CNPJ_A,
    contactId: null,
    dealId: null,
    proposalId: 'prop-os-rev-1',
    monthlyValue: 1480,
    dueDay: 10,
    startDate: '2026-01-01',
    endDate: '2026-12-31',
    contractMonths: 12,
    readjustmentIndex: 'IPCA',
    status: 'ATIVO',
    equipments: [
      { id: 'eq1', skuGestaoClick: 'C9200L-24P-4G', description: 'Switch Catalyst 9200L', serialNumber: 'FOC111', ncm: '8517', quantity: 1, unitMonthlyRent: 350, assetValueBrl: 9000, remessaCfop: '5.908', remessaNfeKey: '' },
      { id: 'eq2', skuGestaoClick: 'AIR-AP2802I', description: 'Access point 2802i', serialNumber: 'FGL222', ncm: '8517', quantity: 3, unitMonthlyRent: 90, assetValueBrl: 2500, remessaCfop: '5.908', remessaNfeKey: '' },
    ],
    remessaNfeNumber: '',
    remessaCfop: '5.908',
    legalBasisNote: '',
    lastBilledCompetence: null,
    billingRecipientEmails: ['financeiro@cliente-a.example'],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...over,
  } as ErpRentalContract;
}

describe('Item 1: OS mostra tipo de serviço e equipamentos locados (tela, modal e PDF)', () => {
  it('documento e PDF trazem tipo de serviço, part number, S/N, quantidade e valores', () => {
    const os = baseOs({
      serviceType: 'Locação de equipamentos',
      measurementPeriodStart: '01/11/2026',
      measurementPeriodEnd: '30/11/2026',
      rentalContractNumber: 'LOC-2026-900',
      items: serviceOrderItemsFromRentalContract(contract()),
    });
    const m = buildServiceOrderDocumentModel({ serviceOrder: os, issuer });
    assert.equal(m.serviceType, 'Locação de equipamentos');
    assert.equal(m.measurementPeriod, '01/11/2026 a 30/11/2026');
    assert.equal(m.items?.length, 2);
    assert.equal(m.items?.[0].kindLabel, 'Equipamento locado');
    assert.equal(m.items?.[1].partNumber, 'AIR-AP2802I');
    assert.equal(m.totalAmount, 620);
    assert.ok(m.equipment.includes('C9200L-24P-4G'));
    const pdf = pdfText(buildServiceOrderPdf(m));
    for (const t of ['TIPO DE SERVI', 'Locação de equipamentos', 'C9200L-24P-4G', 'AIR-AP2802I', 'S/N FGL222', 'R$ 270,00', 'Total da O.S.: R$ 620,00', '(Equipamento)', '(locado)']) {
      assert.ok(pdf.includes(Buffer.from(t, 'latin1').toString('latin1')), t);
    }
  });

  it('muitos itens quebram página e repetem o cabeçalho da tabela', () => {
    const items = normalizeServiceOrderItems(
      Array.from({ length: 70 }, (_, i) => ({ kind: 'EQUIPAMENTO_LOCADO', partNumber: `PN-${i}`, description: `Equipamento ${i}`, quantity: 1, unitPrice: 10 }))
    );
    const pdf = pdfText(buildServiceOrderPdf(buildServiceOrderDocumentModel({ serviceOrder: baseOs({ items }), issuer })));
    assert.ok(Number((pdf.match(/\/Count (\d+)/) || [])[1]) >= 2);
    assert.ok((pdf.match(/PART NUMBER/g) || []).length >= 2);
    assert.ok(pdf.includes('PN-69'));
  });

  it('lista, cartão do Painel, editor e página interna mostram tipo de serviço e equipamentos', () => {
    const tab = src('src/app/components/ErpGestaoClickTab.tsx');
    assert.ok(tab.includes('data-testid="os-row-service-type"'));
    assert.ok(tab.includes('data-testid="os-card-service-type"'));
    assert.ok(tab.includes('serviceOrderEquipmentSummary(os)'));
    const modal = src('src/app/components/ServiceOrderModals.tsx');
    assert.ok(modal.includes('data-testid="os-editor-service-type"'));
    assert.ok(modal.includes('data-testid="os-editor-import-contract"'));
    const page = src('src/app/interno/os/[id]/page.tsx');
    assert.ok(page.includes('data-testid="os-interno-itens"'));
    assert.equal(serviceOrderEquipmentSummary({ items: serviceOrderItemsFromRentalContract(contract()), equipmentName: '' }), 'C9200L-24P-4G Switch Catalyst 9200L • 3x AIR-AP2802I Access point 2802i');
  });
});

describe('Item 2: alerta de OS a gerar por cliente', () => {
  const now = new Date(2026, 10, 26); // 26/11/2026
  it('mensal: OS de outubro => A_GERAR (até 01/12); OS de setembro => ATRASADA', () => {
    const a = baseOs({ id: 'a', code: '1', measurementPeriodStart: '01/10/2026', measurementPeriodEnd: '31/10/2026' });
    const b = baseOs({ id: 'b', code: '2', companyName: 'Cliente B', companyId: 'co-b', companyCnpj: CNPJ_B, measurementPeriodStart: '01/09/2026', measurementPeriodEnd: '30/09/2026' });
    const alerts = computeServiceOrderAlerts({ orders: [a, b], now });
    const byCo = Object.fromEntries(alerts.map((x) => [x.companyName, x]));
    assert.equal(byCo['Cliente Ficticio A Ltda'].status, 'A_GERAR');
    assert.equal(byCo['Cliente Ficticio A Ltda'].periodStart, '01/11/2026');
    assert.equal(byCo['Cliente Ficticio A Ltda'].dueDate, '01/12/2026');
    assert.equal(byCo['Cliente Ficticio A Ltda'].daysToDue, 5);
    assert.equal(byCo['Cliente B'].status, 'ATRASADA');
    assert.equal(byCo['Cliente B'].periodStart, '01/10/2026');
    assert.equal(alerts[0].status, 'ATRASADA');
  });

  it('OS já gerada do período, recorrência NENHUMA, cancelada e cliente parado há meses não alertam', () => {
    const nov = baseOs({ id: 'n', measurementPeriodStart: '01/11/2026', measurementPeriodEnd: '30/11/2026' });
    const oct = baseOs({ id: 'o', measurementPeriodStart: '01/10/2026', measurementPeriodEnd: '31/10/2026' });
    assert.equal(computeServiceOrderAlerts({ orders: [oct, nov], now }).length, 0);
    assert.equal(computeServiceOrderAlerts({ orders: [{ ...oct, recurrence: 'NENHUMA' }], now }).length, 0);
    assert.equal(computeServiceOrderAlerts({ orders: [{ ...oct, status: 'Cancelada' }], now }).length, 0);
    const old = baseOs({ measurementPeriodStart: '01/03/2026', measurementPeriodEnd: '31/03/2026' });
    assert.equal(computeServiceOrderAlerts({ orders: [old], now }).length, 0);
    assert.equal(computeServiceOrderAlerts({ orders: [baseOs()], now }).length, 0, 'sem período nem recorrência: avulsa');
  });

  it('trimestral e dia de geração 5', () => {
    const q = baseOs({ recurrence: 'TRIMESTRAL', generationDay: 5, measurementPeriodStart: '01/07/2026', measurementPeriodEnd: '30/09/2026' });
    const [al] = computeServiceOrderAlerts({ orders: [q], now: new Date(2026, 11, 30) });
    assert.equal(al.periodStart, '01/10/2026');
    assert.equal(al.periodEnd, '31/12/2026');
    assert.equal(al.dueDate, '05/01/2027');
    assert.equal(al.status, 'A_GERAR');
  });

  it('Trava Fiscal: mesmo nome com CNPJs diferentes são clientes diferentes; contrato ativo sem OS vira SEM_OS', () => {
    const a = baseOs({ id: 'a', measurementPeriodStart: '01/10/2026', measurementPeriodEnd: '31/10/2026' });
    const b = baseOs({ id: 'b', companyId: 'co-b', companyCnpj: CNPJ_B, measurementPeriodStart: '01/11/2026', measurementPeriodEnd: '30/11/2026' });
    assert.notEqual(serviceOrderCustomerKey(a), serviceOrderCustomerKey(b));
    const alerts = computeServiceOrderAlerts({ orders: [a, b], now });
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].companyCnpj, CNPJ_A);
    const withContract = computeServiceOrderAlerts({ orders: [], contracts: [contract(), contract({ id: 'x', status: 'ENCERRADO', companyCnpj: CNPJ_B })], now });
    assert.equal(withContract.length, 1);
    assert.equal(withContract[0].status, 'SEM_OS');
    assert.equal(withContract[0].contractNumber, 'LOC-2026-900');
  });

  it('duplicar copia periodicidade e itens; Painel/lista têm o aviso', () => {
    const src0 = baseOs({ recurrence: 'MENSAL', generationDay: 3, items: serviceOrderItemsFromRentalContract(contract()), serviceType: 'Locação' });
    const dup = duplicateServiceOrder(src0, { id: 'n', code: '7002', by: 't', entryDate: '01/12/2026', measurementPeriodStart: '01/11/2026', measurementPeriodEnd: '30/11/2026' });
    assert.equal(dup.recurrence, 'MENSAL');
    assert.equal(dup.generationDay, 3);
    assert.equal(dup.items?.length, 2);
    assert.equal(dup.serviceType, 'Locação');
    const tab = src('src/app/components/ErpGestaoClickTab.tsx');
    assert.ok(tab.includes('data-testid="os-alertas"'));
    assert.ok(tab.includes('data-testid="os-alerta-gerar"'));
    assert.ok(src('src/app/components/ServiceOrderModals.tsx').includes('data-testid="os-editor-recurrence"'));
  });
});

describe('Item 3: enviar a OS ao cliente pelo sistema (mock, sem e-mail real)', () => {
  const contacts = [
    { id: 'ct1', email: 'Ana@Cliente-A.example', firstName: 'Ana', lastName: 'Teste', companyId: 'co-os-rev-a', isValidEmail: true },
    { id: 'ct2', email: 'bounce@cliente-a.example', firstName: 'X', lastName: '', companyId: 'co-os-rev-a', isValidEmail: true, subscriptionStatus: 'SUPPRESSED_BOUNCE' },
    { id: 'ct3', email: 'outro@cliente-b.example', firstName: 'Y', lastName: '', companyId: 'co-b', isValidEmail: true },
  ] as unknown as Contact[];

  it('destinatário pré-preenchido: e-mail da OS, cobrança do contrato do MESMO CNPJ e contatos da empresa', () => {
    const os = baseOs({ contactEmail: 'os@cliente-a.example', rentalContractId: 'ctr-os-rev-1' });
    const emails = serviceOrderRecipientEmails(os, { contacts, contracts: [contract(), contract({ id: 'c2', companyCnpj: CNPJ_B, billingRecipientEmails: ['nao@outro.example'] })] });
    assert.deepEqual(emails, ['os@cliente-a.example', 'financeiro@cliente-a.example', 'ana@cliente-a.example']);
    // Contrato vinculado de outro CNPJ (cadastro trocado) nunca entra.
    const wrong = serviceOrderRecipientEmails(baseOs({ rentalContractId: 'c2' }), { contracts: [contract({ id: 'c2', companyCnpj: CNPJ_B, billingRecipientEmails: ['nao@outro.example'] })] });
    assert.equal(wrong.includes('nao@outro.example'), false);
  });

  it('payload do composer anexa a OS (id, sem conteúdo) e traz assunto e corpo', () => {
    const p = buildServiceOrderEmailPayload(baseOs({ serviceType: 'Locação', measurementPeriodStart: '01/11/2026', measurementPeriodEnd: '30/11/2026' }), { contacts, contracts: [contract()] });
    assert.equal(p.serviceOrderId, 'os-rev-1');
    assert.equal(p.recipientEmail, 'financeiro@cliente-a.example, ana@cliente-a.example');
    assert.equal(p.customSubject, 'Ordem de Serviço nº 7001 - Seta Telecom');
    assert.ok(p.customBody?.includes('01/11/2026 a 30/11/2026'));
    assert.equal(JSON.stringify(p).includes('%PDF'), false);
    const tab = src('src/app/components/ErpGestaoClickTab.tsx');
    assert.ok(tab.includes('Enviar ao cliente'));
    assert.ok(tab.includes('buildServiceOrderEmailPayload('));
  });

  it('envio com provedor mockado: PDF gerado na hora vai anexado, histórico ENVIADA, nada de PDF no estado', async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const mockFetch = (async (url: unknown, init?: { body?: string }) => {
      calls.push({ url: String(url), body: JSON.parse(String(init?.body || '{}')) });
      return new Response(JSON.stringify({ id: 'email-mock-1' }), { status: 200 });
    }) as unknown as typeof fetch;
    const prevKey = process.env.RESEND_API_KEY;
    const prevFrom = process.env.RESEND_FROM_EMAIL;
    process.env.RESEND_API_KEY = 're_test_dummy_key_nao_real';
    process.env.RESEND_FROM_EMAIL = 'STI-hub <no-reply@notificacoes.setatelecom.com.br>';
    try {
      const repo = createInMemoryRepository();
      const os = baseOs({ serviceType: 'Locação de equipamentos', items: serviceOrderItemsFromRentalContract(contract()) });
      repo.upsertErpCollectionRecord('serviceOrders', os as unknown as Record<string, unknown>);
      const router = new CrmApiRouter(repo, { mailboxFetch: mockFetch as never });
      const res = await router.dispatch({
        method: 'POST',
        path: '/api/communications/send-email',
        query: { ...HTTP, _sessionToken: token() },
        body: { docType: 'TICKET_REPLY', to: 'financeiro@cliente-a.example', subject: 'Ordem de Serviço nº 7001', body: 'Segue a OS.', attachServiceOrderId: os.id },
      });
      assert.ok(res.status === 200 || res.status === 201, JSON.stringify(res.body));
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, 'https://api.resend.com/emails');
      const att = (calls[0].body.attachments as Array<{ filename: string; content: string }>)[0];
      assert.equal(att.filename, 'OS-7001-ClienteFicticioALtda.pdf');
      const pdf = Buffer.from(att.content, 'base64').toString('latin1');
      assert.ok(pdf.startsWith('%PDF-'));
      assert.ok(pdf.includes('AIR-AP2802I'));
      const h = repo.findServiceOrderByRef(os.id)?.documentHistory || [];
      assert.equal(h.length, 1);
      assert.equal(h[0].kind, 'ENVIADA');
      assert.deepEqual(h[0].sentTo, ['financeiro@cliente-a.example']);
      const state = JSON.stringify(repo.getErpState());
      assert.equal(state.includes(att.content.slice(0, 40)), false);
      assert.equal(state.includes('%PDF'), false);
    } finally {
      if (prevKey === undefined) delete process.env.RESEND_API_KEY; else process.env.RESEND_API_KEY = prevKey;
      if (prevFrom === undefined) delete process.env.RESEND_FROM_EMAIL; else process.env.RESEND_FROM_EMAIL = prevFrom;
    }
  });
});

describe('Item 4: nova OS com part number, quantidade e valores', () => {
  it('itens saneados: total = qtd x unitário - desconto; tipo inválido vira Equipamento; linha vazia sai', () => {
    const items = normalizeServiceOrderItems([
      { kind: 'SERVICO', partNumber: 'SRV-1', description: 'Instalação', quantity: 2, unitPrice: 150.5, total: 99999 },
      { kind: 'XPTO', partNumber: 'PN-2', description: 'Roteador', quantity: 3, unitPrice: 100, discountAmount: 50 },
      { kind: 'SPARE', partNumber: '', description: '', quantity: 1, unitPrice: 1 },
      { kind: 'EQUIPAMENTO', partNumber: 'PN-3', description: 'Neg', quantity: -2, unitPrice: -5 },
    ]);
    assert.equal(items.length, 3);
    assert.equal(items[0].total, 301);
    assert.equal(items[1].kind, 'EQUIPAMENTO');
    assert.equal(items[1].total, 250);
    assert.equal(items[2].quantity, 0);
    assert.equal(items[2].total, 0);
    assert.equal(serviceOrderItemsTotal(items), 551);
  });

  it('POST /api/erp/service-orders grava itens e o valor da OS = soma dos itens', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const res = await router.dispatch({
      method: 'POST',
      path: '/api/erp/service-orders',
      query: { ...HTTP, _sessionToken: token() },
      body: {
        ...baseOs({ id: 'os-nova-items', code: '7100', companyId: undefined, companyCnpj: undefined }),
        totalAmount: 1,
        serviceType: 'Instalação e configuração',
        recurrence: 'MENSAL',
        generationDay: 99,
        items: [
          { kind: 'EQUIPAMENTO', partNumber: 'ISR4331/K9', description: 'Roteador ISR 4331', quantity: 2, unitPrice: 1200 },
          { kind: 'SERVICO', partNumber: 'SRV-INST', description: 'Instalação', quantity: 1, unitPrice: 800 },
        ],
      },
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const savedOs = repo.findServiceOrderByRef('os-nova-items')!;
    assert.equal(savedOs.items?.length, 2);
    assert.equal(savedOs.items?.[0].partNumber, 'ISR4331/K9');
    assert.equal(savedOs.items?.[0].total, 2400);
    assert.equal(savedOs.totalAmount, 3200);
    assert.equal(savedOs.serviceType, 'Instalação e configuração');
    assert.equal(savedOs.generationDay, undefined);
  });

  it('editor tem tabela de itens com part number, quantidade, unitário e total', () => {
    const modal = src('src/app/components/ServiceOrderModals.tsx');
    for (const id of ['os-editor-items', 'os-editor-item-pn', 'os-editor-item-qty', 'os-editor-item-unit', 'os-editor-items-total', 'os-editor-add-EQUIPAMENTO']) {
      assert.ok(modal.includes(`data-testid="${id}"`) || modal.includes(`data-testid={\`os-editor-add-\${k}\`}`), id);
    }
    assert.ok(!/[\u{1F300}-\u{1FAFF}]/u.test(modal), 'sem emojis');
  });
});

describe('Item 5: OS gerada do orçamento traz equipamentos, serviços, SPARE e valores', () => {
  it('mapeamento completo: todos os itens, tipos, part numbers, valores, desconto e total', () => {
    const os = buildServiceOrderFromProposal(proposal(), { id: 'os-x', code: '7200', now: new Date(2026, 10, 26) });
    assert.equal(os.companyName, 'Cliente Ficticio A Ltda');
    assert.equal(os.companyCnpj, CNPJ_A);
    assert.equal(os.companyId, 'co-os-rev-a');
    assert.equal(os.serviceType, 'Locação de equipamentos + Spare parts');
    assert.equal(os.items?.length, 4);
    assert.deepEqual(os.items?.map((i) => i.kind), ['EQUIPAMENTO_LOCADO', 'SPARE', 'SERVICO', 'SPARE']);
    assert.deepEqual(os.items?.map((i) => i.partNumber), ['C9200L-24P-4G', 'PWR-C5-125WAC-SPARE', 'SRV-NOC-24X7', 'SPARE-8X5-NBD']);
    assert.equal(os.items?.[0].quantity, 4);
    assert.equal(os.items?.[0].total, 1400);
    assert.equal(os.items?.[2].discountAmount, 50);
    assert.equal(os.items?.[2].total, 450);
    assert.equal(os.items?.[3].unitPrice, 300, 'sem unitário: sai do subtotal');
    assert.equal(os.totalAmount, 2230);
    assert.equal(os.status, 'Em aberto');
    assert.equal(os.code, '7200');
    assert.equal(os.sourceProposalCode && os.sourceProposalCode.length > 0, true);
    assert.equal(os.contactEmail, 'ana@cliente-a.example');
    assert.equal(os.measurementPeriodStart, '01/11/2026');
    assert.equal(os.recurrence, 'MENSAL');
  });

  it('orçamento SPARE_PARTS: produtos viram SPARE; setup entra como serviço de pagamento único', () => {
    const p = proposal({
      budgetType: 'SPARE_PARTS',
      serviceType: '',
      items: [{ id: 's1', sku: 'C9300-48P', description: 'Switch 9300 48p', itemType: 'PRODUCT', fiscalNature: 'VENDA_EQUIPAMENTO', ncmOrServiceCode: '8517', quantity: 1, unitPrice: 20000, discountPercent: 0, isRecurring: false, totalMonthly: 20000 }],
      monthlyRecurringTotal: 0,
    } as Partial<ErpCommercialProposal>);
    const os = buildServiceOrderFromProposal(p, { id: 'os-y', code: '7201' });
    assert.equal(os.items?.[0].kind, 'SPARE');
    assert.equal(os.serviceType, 'Spare parts / Hard parts');
    const withSetup = buildServiceOrderFromProposal(proposal({ oneTimeSetupTotal: 600, setupFee: 600 }), { id: 'os-z', code: '7202' });
    const setup = withSetup.items?.find((i) => /pagamento único/.test(i.description));
    assert.ok(setup, JSON.stringify(withSetup.items));
    assert.equal(setup?.total, 600);
  });

  it('rota from-proposal grava a OS completa; Trava Fiscal barra CNPJ diferente do cadastro', async () => {
    const repo = createInMemoryRepository();
    const erp = repo.getErpState() as unknown as { proposals: ErpCommercialProposal[]; rentalContracts: ErpRentalContract[] };
    erp.proposals.push(proposal(), proposal({ id: 'prop-os-rev-2', code: 'ORC-2026-4802', companyCnpj: CNPJ_B }));
    erp.rentalContracts.push(contract());
    const state = repo as unknown as { state: { companies: Company[] } };
    state.state.companies.push({ id: 'co-os-rev-a', name: 'Cliente Ficticio A Ltda', cnpj: CNPJ_A } as Company);
    const router = new CrmApiRouter(repo);
    const q = { ...HTTP, _sessionToken: token() };
    const anon = await router.dispatch({ method: 'POST', path: '/api/erp/service-orders/from-proposal/prop-os-rev-1', query: { ...HTTP }, body: {} });
    assert.equal(anon.status, 401);
    const res = await router.dispatch({ method: 'POST', path: '/api/erp/service-orders/from-proposal/prop-os-rev-1', query: q, body: {} });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const created = (res.body as { data: ErpServiceOrder }).data;
    assert.equal(created.items?.length, 4);
    assert.equal(created.totalAmount, 2230);
    assert.equal(created.rentalContractNumber, 'LOC-2026-900');
    assert.ok(/^\d+$/.test(created.code), created.code);
    assert.equal(created.statusHistory?.length, 1);
    assert.ok(repo.findServiceOrderByRef(created.id));
    const fiscal = await router.dispatch({ method: 'POST', path: '/api/erp/service-orders/from-proposal/prop-os-rev-2', query: q, body: {} });
    assert.equal(fiscal.status, 400);
    assert.equal((fiscal.body as { code: string }).code, 'SERVICE_ORDER_CNPJ_INVALID');
    const missing = await router.dispatch({ method: 'POST', path: '/api/erp/service-orders/from-proposal/nao-existe', query: q, body: {} });
    assert.equal(missing.status, 404);
  });

  it('menu Gerar > OS do orçamento usa a rota do servidor (sem o payload antigo incompleto)', () => {
    const tab = src('src/app/components/ErpGestaoClickTab.tsx');
    assert.ok(tab.includes('/api/erp/service-orders/from-proposal/'));
    assert.equal(tab.includes('equipmentSummary: prop.items'), false);
  });
});

describe('Escopo', () => {
  it('Chamados e auth intocados; sem emojis nos arquivos novos', () => {
    const desk = src('src/app/components/ServiceDeskTab.tsx');
    assert.ok(desk.includes("'Gerar O.S. Técnica (STI HUB ERP)'"));
    for (const f of ['src/modules/erp/service-order-items.ts', 'src/modules/erp/service-order-schedule.ts', 'src/app/lib/service-order-email-payload.ts']) {
      assert.ok(!/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(src(f)), f);
    }
  });
});

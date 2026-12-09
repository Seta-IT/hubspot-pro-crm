// ============================================================================
// STI-hub — Insights Comerciais: regras de classificação (serviço puro, somente leitura).
// Data de referência fixa: 09/12/2026 (São Paulo).
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeCommercialInsights,
  insightProposalValue,
  resolveValidUntil,
  shiftMonths,
  type InsightProposalInput,
} from '../src/modules/insights/commercial-insights-service';
import { isAlwaysProtectedApiPath } from '../src/middleware';

const NOW = new Date('2026-12-09T15:00:00-03:00');
const CNPJ_OK = '09.449.088/0001-06';
const CNPJ_OK_2 = '11.222.333/0001-81';

function prop(over: Partial<InsightProposalInput> & { id: string }): InsightProposalInput {
  return {
    code: over.id.replace(/\D/g, '') || over.id,
    title: `Proposta ${over.id}`,
    status: 'ENVIADA',
    companyId: `comp-${over.id}`,
    companyName: `Cliente ${over.id}`,
    companyCnpj: CNPJ_OK,
    contactName: 'Maria',
    sellerName: 'Marcelo',
    createdAt: '2026-11-20T12:00:00.000Z',
    validUntil: '2027-01-30',
    monthlyRecurringTotal: 1000,
    oneTimeSetupTotal: 0,
    items: [{ sku: `SKU-${over.id}` }],
    statusHistory: [
      { date: '2026-11-20T12:00:00.000Z', status: 'RASCUNHO' },
      { date: '2026-11-20T12:00:00.000Z', status: 'ENVIADA' },
    ],
    emailHistory: [{ sentAt: '2026-11-20T12:00:00.000Z' }],
    ...over,
  };
}
const run = (proposals: InsightProposalInput[], timeline: any[] = []) => computeCommercialInsights({ proposals, timeline, now: NOW });
const one = (p: InsightProposalInput, timeline: any[] = []) => run([p], timeline).rows[0];

describe('Insights Comerciais — classificação', () => {
  it('ENVIADA sem resposta há mais de 7 dias => PARADA, com dias parados e follow-up', () => {
    const r = one(prop({ id: 'p1' })); // enviada em 20/11 => 19 dias
    assert.equal(r.classification, 'PARADA');
    assert.equal(r.daysStalled, 19);
    assert.equal(r.suggestedAction, 'FOLLOW_UP');
  });

  it('ENVIADA há 7 dias ou menos => EM_NEGOCIACAO (limite exato de 7 dias não é parada)', () => {
    const at = (d: string) => prop({ id: 'p2', statusHistory: [{ date: d, status: 'ENVIADA' }], emailHistory: [{ sentAt: d }] });
    assert.equal(one(at('2026-12-02T12:00:00.000Z')).classification, 'EM_NEGOCIACAO'); // 7 dias
    assert.equal(one(at('2026-12-01T12:00:00.000Z')).classification, 'PARADA'); // 8 dias
  });

  it('status EM_NEGOCIACAO => EM_NEGOCIACAO; sem movimento há mais de 14 dias sugere reunião', () => {
    const r = one(prop({ id: 'p3', status: 'EM_NEGOCIACAO', statusHistory: [{ date: '2026-11-10T12:00:00Z', status: 'EM_NEGOCIACAO' }], emailHistory: [{ sentAt: '2026-11-10T12:00:00Z' }] }));
    assert.equal(r.classification, 'EM_NEGOCIACAO');
    assert.equal(r.suggestedAction, 'REUNIAO');
  });

  it('ENVIADA com link aberto pelo cliente nos últimos 7 dias não é parada', () => {
    const r = one(prop({ id: 'p4', lastViewedAt: '2026-12-07T12:00:00Z', viewCount: 3 }));
    assert.equal(r.classification, 'EM_NEGOCIACAO');
  });

  it('validade expirada sem retorno => VENCIDA_SEM_RETORNO e sugere revalidar', () => {
    const r = one(prop({ id: 'p5', validUntil: '2026-12-01' }));
    assert.equal(r.classification, 'VENCIDA_SEM_RETORNO');
    assert.equal(r.suggestedAction, 'REVALIDAR');
    assert.equal(r.daysSinceExpiry, 8);
  });

  it('validade "N dias" conta a partir da data da proposta; validade == data (import GC) vira data + 15 dias só para exibição', () => {
    const rel = prop({ id: 'p6', proposalDate: '2026-10-26', validUntil: '7 dias' });
    assert.equal(resolveValidUntil(rel), '2026-11-02');
    const gc = prop({ id: 'prop-gc-1', proposalDate: '2026-11-30', createdAt: '2026-11-30T12:00:00Z', validUntil: '2026-11-30' });
    assert.equal(resolveValidUntil(gc), '2026-12-15');
    assert.equal(resolveValidUntil(prop({ id: 'p6c', proposalDate: '2026-11-01', validUntil: '10/12/2026' })), '2026-12-10');
  });

  it('validade igual à data da proposta (import GestãoClick) não conta como vencimento', () => {
    const gc = prop({ id: 'prop-gc-77', proposalDate: '2026-11-25', createdAt: '2026-11-25T12:00:00Z', validUntil: '2026-11-25', statusHistory: [{ date: '2026-11-25T12:00:00Z', status: 'ENVIADA' }], emailHistory: [{ sentAt: '2026-11-25T12:00:00Z' }] });
    const r = one(gc); // 14 dias: parada, e não vencida só porque a validade importada é igual à data
    assert.equal(r.validityReliable, false);
    assert.equal(r.classification, 'PARADA');
    assert.equal(one(prop({ id: 'real-val', validUntil: '2026-12-01' })).validityReliable, true);
  });

  it('em negociação sem movimento há mais de 90 dias => vencida sem retorno', () => {
    const r = one(prop({ id: 'neg90', status: 'EM_NEGOCIACAO', createdAt: '2026-08-20T12:00:00Z', validUntil: '2027-03-01', statusHistory: [{ date: '2026-08-20T12:00:00Z', status: 'EM_NEGOCIACAO' }], emailHistory: [{ sentAt: '2026-08-20T12:00:00Z' }] }));
    assert.equal(r.classification, 'VENCIDA_SEM_RETORNO');
  });

  it('RASCUNHO => NAO_ENVIADA (revisar envio; encerrar se parado há mais de 45 dias)', () => {
    const r = one(prop({ id: 'p7', status: 'RASCUNHO', statusHistory: [], emailHistory: [], createdAt: '2026-11-25T12:00:00Z' }));
    assert.equal(r.classification, 'NAO_ENVIADA');
    assert.equal(r.suggestedAction, 'REVISAR_ENVIO');
    const old = one(prop({ id: 'p7b', status: 'RASCUNHO', statusHistory: [], emailHistory: [], createdAt: '2026-09-20T12:00:00Z' }));
    assert.equal(old.suggestedAction, 'ENCERRAR_PERDIDA');
  });

  it('APROVADA / CONVERTIDA_CONTRATO / convertida em contrato => GANHA, sem ação', () => {
    for (const status of ['APROVADA', 'CONVERTIDA_CONTRATO', 'FATURAMENTO', 'CONCRETIZADA']) {
      const r = one(prop({ id: `w-${status}`, status }));
      assert.equal(r.classification, 'GANHA', status);
      assert.equal(r.suggestedAction, 'NENHUMA');
      assert.equal(r.priority, 'NENHUMA');
    }
    assert.equal(one(prop({ id: 'wc', status: 'ENVIADA', convertedContractId: 'ctr-1' })).classification, 'GANHA');
  });

  it('RECUSADA => PERDIDA, informativa', () => {
    const r = one(prop({ id: 'p8', status: 'RECUSADA' }));
    assert.equal(r.classification, 'PERDIDA');
    assert.equal(r.suggestedAction, 'NENHUMA');
  });

  it('parada há mais de 14 dias e valor alto => reunião; sem movimento há 46+ dias => vencida sem retorno', () => {
    const big = one(prop({ id: 'p9', monthlyRecurringTotal: 250_000 }));
    assert.equal(big.classification, 'PARADA');
    assert.equal(big.suggestedAction, 'REUNIAO');
    // 46 a 90 dias sem movimento => vencida sem retorno (revalidar); acima de 90 dias => encerrar como perdida.
    const mid = one(prop({ id: 'p9b', createdAt: '2026-10-01T12:00:00Z', validUntil: '2027-03-01', statusHistory: [{ date: '2026-10-01T12:00:00Z', status: 'ENVIADA' }], emailHistory: [{ sentAt: '2026-10-01T12:00:00Z' }] }));
    assert.equal(mid.classification, 'VENCIDA_SEM_RETORNO');
    assert.equal(mid.suggestedAction, 'REVALIDAR');
    const old = one(prop({ id: 'p9c', createdAt: '2026-08-15T12:00:00Z', validUntil: '2027-03-01', statusHistory: [{ date: '2026-08-15T12:00:00Z', status: 'ENVIADA' }], emailHistory: [{ sentAt: '2026-08-15T12:00:00Z' }] }));
    assert.equal(old.classification, 'VENCIDA_SEM_RETORNO');
    assert.equal(old.suggestedAction, 'ENCERRAR_PERDIDA');
  });

  it('duplicadas: mesma empresa, valor e itens; fica a de status mais avançado', () => {
    const a = prop({ id: 'dup-a', companyId: 'c1', items: [{ sku: 'X' }], status: 'ENVIADA' });
    const b = prop({ id: 'dup-b', companyId: 'c1', items: [{ sku: 'X' }], status: 'APROVADA', createdAt: '2026-11-22T12:00:00Z' });
    const c = prop({ id: 'dup-c', companyId: 'c1', items: [{ sku: 'X' }], status: 'ENVIADA', createdAt: '2026-11-21T12:00:00Z' });
    const diff = prop({ id: 'dup-d', companyId: 'c1', items: [{ sku: 'Y' }] });
    const res = run([a, b, c, diff]);
    const byId = Object.fromEntries(res.rows.map((r) => [r.id, r]));
    assert.equal(byId['dup-b'].classification, 'GANHA');
    assert.equal(byId['dup-a'].classification, 'DUPLICADA');
    assert.equal(byId['dup-c'].classification, 'DUPLICADA');
    assert.equal(byId['dup-a'].suggestedAction, 'CORRIGIR_CADASTRO');
    assert.notEqual(byId['dup-d'].classification, 'DUPLICADA');
    assert.equal(res.dataQuality.counts.duplicates, 2);
    assert.deepEqual(res.dataQuality.duplicates[0].duplicateIds.sort(), ['dup-a', 'dup-c']);
    assert.equal(res.dataQuality.duplicates[0].principalId, 'dup-b');
  });

  it('duplicada por reimportação: mesmo cliente + mesmo número de código, mesmo com companyId/itens/CNPJ diferentes', () => {
    const a = prop({ id: 'prop-gc-4695', code: '4695', companyId: 'comp-mundivox', companyName: 'MUNDIVOX COMUNICACOES LTDA', companyCnpj: CNPJ_OK, items: [{ sku: 'SL-44' }], monthlyRecurringTotal: 4320 });
    const b = prop({ id: 'prop-gc-408248511', code: 'GC-ORC-4695', companyId: 'comp-gc-1', companyName: 'Mundivox Comunicações Ltda', companyCnpj: '00.000.000/0001-00', items: [{ sku: 'GC-1' }], monthlyRecurringTotal: 4320 });
    const res = run([b, a]);
    const byId = Object.fromEntries(res.rows.map((r) => [r.id, r]));
    assert.equal(byId['prop-gc-4695'].classification !== 'DUPLICADA', true, 'a principal é a de cadastro melhor (CNPJ válido)');
    assert.equal(byId['prop-gc-408248511'].classification, 'DUPLICADA');
    assert.equal(byId['prop-gc-408248511'].duplicateOf, 'prop-gc-4695');
  });

  it('duplicada: mesmo nome de cliente + mesmo valor com datas próximas, itens diferentes', () => {
    const a = prop({ id: 'n-a', companyId: 'x1', companyName: 'ACME Telecom Ltda', items: [{ sku: 'A' }], monthlyRecurringTotal: 3333 });
    const b = prop({ id: 'n-b', companyId: 'x2', companyName: 'Acme Telecom LTDA.', items: [{ sku: 'B' }], monthlyRecurringTotal: 3333, createdAt: '2026-11-25T12:00:00Z' });
    assert.equal(run([a, b]).dataQuality.counts.duplicates, 1);
  });

  it('não marca duplicata quando as datas estão a mais de 10 dias uma da outra (ex.: renovação)', () => {
    const a = prop({ id: 'far-a', companyId: 'c2', createdAt: '2026-07-20T12:00:00Z' });
    const b = prop({ id: 'far-b', companyId: 'c2', createdAt: '2026-11-20T12:00:00Z' });
    assert.ok(run([a, b]).rows.every((r) => r.classification !== 'DUPLICADA'));
    const c = prop({ id: 'far-c', companyId: 'c2', createdAt: '2026-11-01T12:00:00Z' });
    const d = prop({ id: 'far-d', companyId: 'c2', createdAt: '2026-11-20T12:00:00Z' });
    assert.ok(run([c, d]).rows.every((r) => r.classification !== 'DUPLICADA'), '19 dias de diferença não é duplicata');
  });

  it('janela de 6 meses: propostas mais antigas ficam de fora', () => {
    assert.equal(shiftMonths('2026-12-09', -6), '2026-06-09');
    const res = run([prop({ id: 'in', createdAt: '2026-06-10T12:00:00Z' }), prop({ id: 'out', createdAt: '2026-06-08T12:00:00Z' }), prop({ id: 'out2', proposalDate: '2025-01-05', createdAt: '2026-11-01T12:00:00Z' })]);
    assert.deepEqual(res.rows.map((r) => r.id), ['in']);
    assert.equal(res.totals.outOfWindow, 2);
    assert.equal(res.totals.inDatabase, 3);
  });
});

describe('Insights Comerciais — KPIs, prioridade e ações da semana', () => {
  const set = [
    prop({ id: 'k-parada1', monthlyRecurringTotal: 20_000 }), // parada 19d
    prop({ id: 'k-parada2', monthlyRecurringTotal: 50_000, createdAt: '2026-11-01T12:00:00Z', validUntil: '2027-02-01', statusHistory: [{ date: '2026-11-01T12:00:00Z', status: 'ENVIADA' }], emailHistory: [{ sentAt: '2026-11-01T12:00:00Z' }] }),
    prop({ id: 'k-neg', status: 'EM_NEGOCIACAO', monthlyRecurringTotal: 7_000, statusHistory: [{ date: '2026-12-07T12:00:00Z', status: 'EM_NEGOCIACAO' }] }),
    prop({ id: 'k-ganha', status: 'APROVADA', monthlyRecurringTotal: 20_000 }),
    prop({ id: 'k-perdida', status: 'RECUSADA', monthlyRecurringTotal: 5_000 }),
    prop({ id: 'k-rasc', status: 'RASCUNHO', statusHistory: [], emailHistory: [], monthlyRecurringTotal: 3_000 }),
  ];

  it('calcula valor parado, em negociação, ganho e taxa de conversão', () => {
    const k = run(set).kpis;
    assert.equal(k.valorParado, 70_000);
    assert.equal(k.countParado, 2);
    assert.equal(k.valorEmNegociacao, 7_000);
    assert.equal(k.valorGanho, 20_000);
    assert.equal(k.propostasEnviadas, 5); // exclui rascunho
    assert.equal(k.taxaConversaoQtd, 0.2);
    assert.equal(k.taxaConversaoValor, round4(20_000 / 102_000));
  });

  it('valor parado (8 a 45 dias) fica separado das vencidas sem retorno; valor em risco soma os dois', () => {
    const vencida = prop({ id: 'k2-venc', monthlyRecurringTotal: 4_000, validUntil: '2026-12-01', companyId: 'v1' });
    const parada = prop({ id: 'k2-par', monthlyRecurringTotal: 1_000, companyId: 'v2' });
    const k = run([vencida, parada]).kpis;
    assert.equal(k.valorParado, 1_000);
    assert.equal(k.countParado, 1);
    assert.equal(k.valorVencidoSemRetorno, 4_000);
    assert.equal(k.countVencidoSemRetorno, 1);
    assert.equal(k.valorEmRisco, 5_000);
  });

  it('valor = recorrente + implantação + frete (mesmo critério da listagem do ERP)', () => {
    assert.equal(insightProposalValue({ id: 'v', monthlyRecurringTotal: 100.5, oneTimeSetupTotal: 50, shippingCost: 10 }), 160.5);
  });

  it('ações da semana: ordenadas por valor × dias parados, ignoram ganhas/perdidas e exigem aprovação', () => {
    const res = run(set);
    const ids = res.weeklyActions.map((a) => a.proposalId);
    assert.equal(ids[0], 'k-parada2');
    assert.ok(ids.includes('k-parada1'));
    assert.ok(!ids.includes('k-ganha'));
    assert.ok(!ids.includes('k-perdida'));
    assert.ok(res.weeklyActions.every((a) => a.requiresApproval === true));
    const scores = res.weeklyActions.map((a) => a.priorityScore);
    assert.deepEqual([...scores].sort((x, y) => y - x), scores);
    assert.equal(res.weeklyActions[0].rank, 1);
    assert.ok(res.weeklyActions.length <= 10);
  });

  it('prioridade ALTA/MÉDIA/BAIXA por valor × dias', () => {
    const res = run(set);
    const r = Object.fromEntries(res.rows.map((x) => [x.id, x]));
    assert.equal(r['k-parada2'].priority, 'ALTA');
    assert.equal(r['k-parada1'].priority, 'MEDIA');
    assert.equal(run([prop({ id: 'low', monthlyRecurringTotal: 500 })]).rows[0].priority, 'BAIXA');
  });

  it('é somente leitura: não altera as propostas de entrada e declara noAutoSend', () => {
    const input = JSON.parse(JSON.stringify(set));
    const frozen = JSON.stringify(input);
    const res = computeCommercialInsights({ proposals: input, now: NOW });
    assert.equal(JSON.stringify(input), frozen);
    assert.equal(res.readOnly, true);
    assert.equal(res.noAutoSend, true);
  });
});

describe('Insights Comerciais — qualidade de dados', () => {
  it('CNPJ inválido (zerado, vazio, dígito errado) é apontado; CNPJ e CPF válidos não', () => {
    const res = run([
      prop({ id: 'q-zero', companyCnpj: '00.000.000/0001-00', companyId: 'a' }),
      prop({ id: 'q-vazio', companyCnpj: '', companyId: 'b' }),
      prop({ id: 'q-dv', companyCnpj: '09.449.088/0001-07', companyId: 'c' }),
      prop({ id: 'q-ok', companyCnpj: CNPJ_OK_2, companyId: 'd' }),
      prop({ id: 'q-cpf', companyCnpj: '529.982.247-25', companyId: 'e' }),
    ]);
    const bad = res.dataQuality.invalidCnpj.map((x) => x.proposalId).sort();
    assert.deepEqual(bad, ['q-dv', 'q-vazio', 'q-zero']);
    const zero = res.dataQuality.invalidCnpj.find((x) => x.proposalId === 'q-zero')!;
    assert.match(zero.reason, /zerado/);
    const row = res.rows.find((r) => r.id === 'q-zero')!;
    assert.ok(row.secondaryActions.includes('CORRIGIR_CADASTRO'));
  });

  it('ENVIADA sem registro de envio: sem emailHistory/lastEmailSentAt/timeline entra no bloco; com registro, não', () => {
    const none = prop({ id: 'e-none', emailHistory: [], companyId: 'n1' });
    const withHist = prop({ id: 'e-hist', companyId: 'n2' });
    const withLast = prop({ id: 'e-last', emailHistory: [], lastEmailSentAt: '2026-11-25T12:00:00Z', companyId: 'n3' });
    const viaTimeline = prop({ id: 'e-tl', code: '9001', emailHistory: [], companyId: 'n4' });
    const timeline = [{ type: 'EMAIL', createdAt: '2026-11-26T12:00:00Z', metadata: { docType: 'PROPOSAL', documentCode: '9001' } }];
    const res = run([none, withHist, withLast, viaTimeline], timeline);
    assert.deepEqual(res.dataQuality.sentWithoutSendRecord.map((x) => x.proposalId), ['e-none']);
    const tl = res.rows.find((r) => r.id === 'e-tl')!;
    assert.equal(tl.hasSendRecord, true);
    assert.equal(tl.lastTouchAt, '2026-11-26');
  });

  it('propostas importadas do GestãoClick (prop-gc-*) entram na análise e são marcadas', () => {
    const r = one(prop({ id: 'prop-gc-4695', emailHistory: [] }));
    assert.equal(r.fromGestaoClick, true);
    assert.ok(r.dataIssues.includes('ENVIADA_SEM_REGISTRO_ENVIO'));
  });
});

describe('Insights Comerciais — rota protegida', () => {
  it('GET /api/insights/commercial exige sessão (middleware)', () => {
    assert.equal(isAlwaysProtectedApiPath('/api/insights/commercial', 'GET'), true);
  });
});

function round4(v: number): number {
  return Math.round(v * 10000) / 10000;
}

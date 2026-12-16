// ============================================================================
// Paridade HubSpot (16/12/2026): painel do Início com dados reais e Previsão com metas e
// categorias de previsão.
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createInMemoryRepository } from '../src/db/repository';
import { CrmApiRouter } from '../src/api/router';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { buildCrmDashboard, buildForecast, dealForecastCategory, periodMonths } from '../src/modules/dashboard/crm-dashboard';
import type { Deal, Pipeline } from '../src/db/types';
import { CLOSED_DEALS_PIPELINE_ID, closedDealCardIdFor } from '../src/modules/deals/unified-pipelines';

const PIPE: Pipeline = {
  id: 'p1',
  name: 'Vendas',
  isDefault: true,
  currency: 'BRL',
  stages: [
    { id: 's1', pipelineId: 'p1', name: 'Lead', order: 1, defaultProbability: 10, dealRottingDays: 14 },
    { id: 's2', pipelineId: 'p1', name: 'Negociação', order: 2, defaultProbability: 40, dealRottingDays: 14, forecastCategory: 'COMMIT' },
  ],
} as unknown as Pipeline;

function deal(over: Partial<Deal>): Deal {
  return {
    id: over.id || 'd',
    title: over.title || 'Negócio',
    value: 1000,
    currency: 'BRL',
    pipelineId: 'p1',
    stageId: 's1',
    probability: 10,
    expectedCloseDate: '2026-12-20',
    contactId: null,
    companyId: null,
    ownerId: 'o1',
    ownerName: 'Ana',
    status: 'OPEN',
    stageEnteredAt: '2026-12-01T12:00:00.000Z',
    lastActivityAt: null,
    closedAt: null,
    lostReason: null,
    nextBestAction: null,
    customProperties: {},
    createdAt: '2026-12-01T12:00:00.000Z',
    updatedAt: '2026-12-01T12:00:00.000Z',
    ...over,
  } as Deal;
}

describe('Categoria de previsão (padrão HubSpot)', () => {
  it('ganho = Fechado, perdido = Omitir, manual vence etapa, etapa vence probabilidade', () => {
    assert.equal(dealForecastCategory(deal({ status: 'WON' }), [PIPE]), 'CLOSED_WON');
    assert.equal(dealForecastCategory(deal({ status: 'LOST' }), [PIPE]), 'OMIT');
    assert.equal(dealForecastCategory(deal({ stageId: 's2', forecastCategory: 'BEST_CASE' }), [PIPE]), 'BEST_CASE');
    assert.equal(dealForecastCategory(deal({ stageId: 's2' }), [PIPE]), 'COMMIT');
    assert.equal(dealForecastCategory(deal({ probability: 75 }), [PIPE]), 'COMMIT');
    assert.equal(dealForecastCategory(deal({ probability: 45 }), [PIPE]), 'BEST_CASE');
    assert.equal(dealForecastCategory(deal({ probability: 10 }), [PIPE]), 'PIPELINE');
  });

  it('trimestre cobre os 3 meses', () => {
    assert.deepEqual(periodMonths('2026-11', 'quarter'), ['2026-10', '2026-11', '2026-12']);
    assert.deepEqual(periodMonths('2026-11', 'month'), ['2026-11']);
  });
});

describe('Previsão por vendedor', () => {
  it('soma fechado/compromisso/pipeline no mês e calcula o atingimento da meta', () => {
    const deals = [
      deal({ id: 'a', value: 5000, status: 'WON', closedAt: '2026-12-05T15:00:00.000Z' }),
      deal({ id: 'b', value: 3000, probability: 80 }),
      deal({ id: 'c', value: 2000, probability: 10 }),
      deal({ id: 'd', value: 9999, probability: 80, expectedCloseDate: '2027-01-10' }), // fora do mês
      deal({ id: 'e', value: 7777, status: 'LOST', closedAt: '2026-12-05T15:00:00.000Z' }), // omitido
    ];
    const f = buildForecast(deals, [PIPE], [{ id: 'g', ownerId: 'o1', month: '2026-12', value: 10000, updatedAt: '' }], 'month', '2026-12');
    assert.equal(f.owners.length, 1);
    const o = f.owners[0];
    assert.equal(o.closedWon, 5000);
    assert.equal(o.commit, 3000);
    assert.equal(o.pipeline, 2000);
    assert.equal(o.goal, 10000);
    assert.equal(o.attainmentPct, 50);
    assert.equal(o.projected, 8000);
    assert.equal(f.totals.attainmentPct, 50);
  });
});

describe('Painel do Início com dados reais', () => {
  it('tendência, pipelines, origem, ciclo de vida e atividades vêm do estado', () => {
    const now = new Date('2026-12-16T15:00:00.000Z');
    const d = buildCrmDashboard({
      deals: [
        deal({ id: 'a', value: 5000, status: 'WON', closedAt: '2026-12-05T15:00:00.000Z', customProperties: { canal_de_aquisicao: 'Indicação' } }),
        deal({ id: 'b', value: 3000, createdAt: '2026-10-10T12:00:00.000Z', customProperties: { canal_de_aquisicao: 'Indicação' } }),
        deal({ id: 'c', value: 1000, status: 'LOST' }),
        // card do pipeline Negócios Fechados: não conta duas vezes
        deal({ id: closedDealCardIdFor('a'), value: 5000, status: 'WON', closedAt: '2026-12-05T15:00:00.000Z', pipelineId: CLOSED_DEALS_PIPELINE_ID, customProperties: { sourceDealId: 'a' } }),
      ],
      pipelines: [PIPE],
      contacts: [
        { id: 'c1', lifecycleStage: 'LEAD', firstName: 'Ana', lastName: 'Lima' } as never,
        { id: 'c2', lifecycleStage: 'CUSTOMER' } as never,
        { id: 'c3', lifecycleStage: 'LEAD' } as never,
      ],
      timelineEvents: [
        { id: 'e1', type: 'CALL', title: 'Ligação', body: null, metadata: {}, contactId: 'c1', companyId: null, dealId: null, actor: 'Ana', createdAt: '2026-12-15T12:00:00.000Z' },
        { id: 'e2', type: 'SYSTEM' as never, title: 'interno', body: null, metadata: {}, contactId: null, companyId: null, dealId: null, actor: 'x', createdAt: '2026-12-16T12:00:00.000Z' },
      ],
      goals: [],
      now,
    });
    assert.equal(d.monthlyTrend.length, 6);
    assert.equal(d.monthlyTrend[5].month, '2026-12');
    assert.equal(d.monthlyTrend[5].wonValue, 5000);
    assert.equal(d.monthlyTrend[3].createdValue, 3000);
    const p = d.pipelinePerformance.find((x) => x.pipelineId === 'p1')!;
    assert.equal(p.openValue, 3000);
    assert.equal(p.wonCount, 1);
    assert.equal(p.winRate, 50);
    assert.equal(d.origins[0].origin, 'Indicação');
    assert.equal(d.origins[0].dealCount, 2);
    assert.equal(d.lifecycle[0].stage, 'LEAD');
    assert.equal(d.lifecycle[0].count, 2);
    assert.equal(d.recentActivities.length, 1);
    assert.equal(d.recentActivities[0].relatedLabel, 'Ana Lima');
  });
});

const ALL = { crm: true, erp: true, chamados: true };
function setup() {
  const repo = createInMemoryRepository();
  const router = new CrmApiRouter(repo);
  const token = (email: string, roleId: string, scope: string, admin: boolean) => {
    // ids de usuário usam o relógio: espera 1 ms para dois usuários não colidirem.
    for (const t0 = Date.now(); Date.now() === t0; );
    repo.upsertRbacUser({ email, name: email.split('@')[0], roleId, scope, enabledModules: ['CRM', 'ERP', 'CHAMADOS'], moduleAccess: ALL } as never);
    const u = repo.findRbacUserRecord('', email)!;
    return signStiHubSessionToken({
      uid: u.id,
      email,
      name: email.split('@')[0],
      roleId,
      scope,
      enabledModules: ['CRM', 'ERP', 'CHAMADOS'],
      moduleAccess: ALL,
      canManageUsersRbac: admin,
      mfaVerified: true,
      mfaMethod: 'TOTP_AUTHENTICATOR',
      iat: Date.now() - 1000,
      exp: Date.now() + 3_600_000,
    } as never);
  };
  const call = (tok: string, method: string, path: string, body: Record<string, unknown> = {}, q: Record<string, string> = {}) =>
    router.dispatch({ method, path, query: { _fromHttpBridge: '1', _sessionToken: tok, ...q }, body } as never) as Promise<{ status: number; body: any }>;
  return { repo, router, token, call };
}

describe('Rotas do painel e da Previsão', () => {
  it('admin define metas; vendedor não; painel e previsão respondem com dados reais', async () => {
    const { repo, token, call } = setup();
    const admin = token('admin@seta.test', 'SUPER_ADMIN', 'TODOS', true);
    const vend = token('vend@seta.test', 'VENDEDOR_SALES', 'PROPRIOS', false);
    const anyDeal = repo.listDeals().find((d) => d.status === 'OPEN')!;
    const month = new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 7);

    const denied = await call(vend, 'PUT', '/api/forecast/goals', { goals: [{ ownerId: 'x', month, value: 1 }] });
    assert.equal(denied.status, 403);

    const bad = await call(admin, 'PUT', '/api/forecast/goals', { goals: [{ ownerId: 'o', month: '2026-13', value: 1 }] });
    assert.equal(bad.status, 400);

    const ok = await call(admin, 'PUT', '/api/forecast/goals', { goals: [{ ownerId: anyDeal.ownerId, ownerName: 'Dono', month, value: 50000 }] });
    assert.equal(ok.status, 200);
    assert.equal(repo.listSalesGoals().length, 1);

    const f = await call(admin, 'GET', '/api/forecast', {}, { period: 'month', ref: month });
    assert.equal(f.status, 200);
    assert.equal(f.body.data.canEditGoals, true);
    assert.equal(f.body.data.owners.find((o: any) => o.ownerId === anyDeal.ownerId)?.goal, 50000);

    // remover a meta (valor vazio)
    await call(admin, 'PUT', '/api/forecast/goals', { goals: [{ ownerId: anyDeal.ownerId, month, value: null }] });
    assert.equal(repo.listSalesGoals().length, 0);

    const dash = await call(admin, 'GET', '/api/dashboard/crm');
    assert.equal(dash.status, 200);
    assert.equal(dash.body.data.monthlyTrend.length, 6);
    assert.ok(dash.body.data.totalContacts > 0);

    const vendDash = await call(vend, 'GET', '/api/dashboard/crm');
    assert.equal(vendDash.status, 200);
    assert.equal(vendDash.body.data.scope.restricted, true);
    assert.equal(vendDash.body.data.totalContacts, 0); // vendedor sem carteira não vê contatos dos outros
  });

  it('categoria de previsão no negócio: valida e grava', async () => {
    const { repo, token, call } = setup();
    const admin = token('admin2@seta.test', 'SUPER_ADMIN', 'TODOS', true);
    const d = repo.listDeals().find((x) => x.status === 'OPEN')!;
    const bad = await call(admin, 'PATCH', `/api/deals/${d.id}`, { forecastCategory: 'XYZ' });
    assert.equal(bad.status, 400);
    const ok = await call(admin, 'PATCH', `/api/deals/${d.id}`, { forecastCategory: 'COMMIT' });
    assert.equal(ok.status, 200);
    assert.equal(repo.getDealById(d.id)!.forecastCategory, 'COMMIT');
    const clear = await call(admin, 'PATCH', `/api/deals/${d.id}`, { forecastCategory: '' });
    assert.equal(clear.status, 200);
    assert.equal(repo.getDealById(d.id)!.forecastCategory, null);
  });
});

// ============================================================================
// Item 3: propriedades de lista (motivo de perda/ganho, Solução, Canal) e editor.
// ============================================================================
import { normalizeEnumCustomProperties, optionLabel, resolveOptionValue, HUBSPOT_SYSTEM_PROPERTIES, validatePropertyInput } from '../src/modules/properties/property-definitions';

describe('Propriedades de lista (padrão HubSpot)', () => {
  const lost = HUBSPOT_SYSTEM_PROPERTIES.find((d) => d.name === 'deal_lost_reason')!;
  const sol = HUBSPOT_SYSTEM_PROPERTIES.find((d) => d.name === 'solucao')!;

  it('aceita valor interno ou rótulo (sem acento/caixa) e mostra o rótulo', () => {
    assert.equal(resolveOptionValue(lost, 'Price'), 'Price');
    assert.equal(resolveOptionValue(lost, 'preço'), 'Price');
    assert.equal(resolveOptionValue(lost, 'Sem Retorno'), 'Clinete não responde followup/emails');
    assert.equal(resolveOptionValue(lost, 'qualquer coisa'), null);
    assert.equal(optionLabel(sol, 'Cisco'), 'Locação de Switch');
    assert.equal(optionLabel(sol, 'Cisco;Smartnet'), 'Locação de Switch, Smartnet');
    assert.equal(optionLabel(sol, 'texto antigo'), 'texto antigo');
  });

  it('normaliza só o que mudou e recusa valor fora da lista', () => {
    const defs = HUBSPOT_SYSTEM_PROPERTIES;
    const ok = normalizeEnumCustomProperties(defs, 'DEAL', { deal_lost_reason: 'Preço', solucao: 'legado' }, { solucao: 'legado' });
    assert.ok(ok.ok);
    assert.equal((ok as any).customProperties.deal_lost_reason, 'Price');
    assert.equal((ok as any).customProperties.solucao, 'legado');
    const bad = normalizeEnumCustomProperties(defs, 'DEAL', { canal_de_aquisicao: 'Rádio' }, {});
    assert.equal(bad.ok, false);
  });

  it('opção do HubSpot não pode ser excluída, só ocultada', () => {
    const opts = (lost.options || []).slice(1);
    const r = validatePropertyInput({ label: 'Motivo', options: opts }, lost);
    assert.equal(r.ok, false);
    const hidden = (lost.options || []).map((o, i) => (i === 0 ? { ...o, hidden: true } : o));
    const r2 = validatePropertyInput({ label: 'Motivo da perda (HubSpot)', options: hidden }, lost);
    assert.ok(r2.ok);
  });
});

describe('Rotas de propriedades', () => {
  it('admin cria, edita e arquiva; vendedor só lê; negócio valida a lista', async () => {
    const { repo, token, call } = setup();
    const admin = token('admin3@seta.test', 'SUPER_ADMIN', 'TODOS', true);
    const vend = token('vend3@seta.test', 'VENDEDOR_SALES', 'PROPRIOS', false);

    const list = await call(vend, 'GET', '/api/properties', {}, { objectType: 'DEAL' });
    assert.equal(list.status, 200);
    assert.ok(list.body.data.some((d: any) => d.name === 'deal_lost_reason' && d.system));
    assert.equal(list.body.canEdit, false);

    const denied = await call(vend, 'POST', '/api/properties', { objectType: 'DEAL', name: 'segmento', label: 'Segmento', fieldType: 'TEXT' });
    assert.equal(denied.status, 403);

    const created = await call(admin, 'POST', '/api/properties', {
      objectType: 'DEAL',
      name: 'segmento_cliente',
      label: 'Segmento do cliente',
      fieldType: 'ENUMERATION',
      options: ['Governo', 'Varejo'],
    });
    assert.equal(created.status, 201);
    const dup = await call(admin, 'POST', '/api/properties', { objectType: 'DEAL', name: 'segmento_cliente', label: 'X', fieldType: 'TEXT' });
    assert.equal(dup.status, 409);

    const sysEdit = await call(admin, 'PATCH', '/api/properties/prop-deal-lost-reason', { label: 'Motivo de perda' });
    assert.equal(sysEdit.status, 200);
    assert.equal(sysEdit.body.data.label, 'Motivo de perda');
    assert.equal(sysEdit.body.data.name, 'deal_lost_reason');
    const sysDel = await call(admin, 'DELETE', '/api/properties/prop-deal-lost-reason');
    assert.equal(sysDel.status, 400);

    const d = repo.listDeals().find((x) => x.status === 'OPEN')!;
    const bad = await call(admin, 'PATCH', `/api/deals/${d.id}`, { customProperties: { ...d.customProperties, segmento_cliente: 'Indústria' } });
    assert.equal(bad.status, 400);
    const good = await call(admin, 'PATCH', `/api/deals/${d.id}`, { customProperties: { ...d.customProperties, segmento_cliente: 'governo', deal_lost_reason: 'Prazo' } });
    assert.equal(good.status, 200);
    assert.equal(repo.getDealById(d.id)!.customProperties.segmento_cliente, 'Governo');
    assert.equal(repo.getDealById(d.id)!.customProperties.deal_lost_reason, 'Lead Time');

    const arch = await call(admin, 'DELETE', `/api/properties/${created.body.data.id}`);
    assert.equal(arch.status, 200);
    const after = await call(admin, 'GET', '/api/properties', {}, { objectType: 'DEAL' });
    assert.ok(!after.body.data.some((x: any) => x.name === 'segmento_cliente'));
  });
});

// CISO 14/12 (CSR-4): endurecimento dos cards de Negócios Fechados (vínculo forjado, id reservado,
// campos do card do servidor) e fora das contagens de ganho/perda/abertos/rotting/eventos DEAL_WON.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { CrmApiRouter } from '../src/api/router';
import { createInMemoryRepository } from '../src/db/repository';
import { MemoryWorkflowStore } from '../src/modules/workflows/dag/store';
import { MemoryLockStore } from '../src/db/distributed-lock';
import { DataHealthService } from '../src/modules/data-health/health-service';
import { AiInsightsService } from '../src/modules/ai-insights/ai-insights-service';
import { ENTERPRISE_SALES_PIPELINE_ID, STAGE_PROPOSAL, STAGE_WON } from '../src/modules/deals/sales-pipeline-stages';
import {
  CLOSED_DEALS_PIPELINE_ID,
  CLOSED_STAGE_CONTRATO,
  closedDealCardIdFor,
  closedDealSourceId,
  closedStageIdForWonWorkflowStage,
  findClosedDealCard,
  isClosedDealCard,
} from '../src/modules/deals/unified-pipelines';

const HTTP = { _fromHttpBridge: '1' };
const adminQuery = () => ({
  ...HTTP,
  _sessionToken: signStiHubSessionToken({
    uid: 'usr-seta-01', email: 'marcelo.mira@setatelecom.com.br', name: 'Teste', roleId: 'SUPER_ADMIN', scope: 'TODOS',
    enabledModules: ['CRM', 'ERP', 'CHAMADOS'], moduleAccess: { crm: true, erp: true, chamados: true },
    mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR', canManageUsersRbac: true,
    iat: Date.now() - 1000, exp: Date.now() + 3_600_000,
  } as Parameters<typeof signStiHubSessionToken>[0]),
});

function wonSource(repo: ReturnType<typeof createInMemoryRepository>, title = 'Venda A') {
  const src = repo.createDeal({ title, value: 50000, pipelineId: ENTERPRISE_SALES_PIPELINE_ID, stageId: STAGE_PROPOSAL, ownerId: 'owner-evelyn', ownerName: 'Evelyn', contactId: 'cont-marina', companyId: 'comp-nubank' });
  repo.updateDeal(src.id, { stageId: STAGE_WON });
  return { src: repo.getDealById(src.id)!, card: findClosedDealCard(repo.getState(), src.id)! };
}

describe('CSR-4 CISO: vínculo e id do card são do servidor', () => {
  it('sourceDealId forjado em outro negócio não desvia a timeline de um terceiro', () => {
    const repo = createInMemoryRepository();
    const victim = repo.createDeal({ title: 'Negócio do colega', value: 1, ownerId: 'owner-evelyn', pipelineId: ENTERPRISE_SALES_PIPELINE_ID, stageId: STAGE_PROPOSAL });
    repo.createTimelineEvent({ type: 'NOTE', title: 'Nota privada do colega', dealId: victim.id });
    const mine = repo.createDeal({ title: 'Meu negócio', value: 1, ownerId: 'owner-marcello', customProperties: { sourceDealId: victim.id } });
    assert.equal(mine.customProperties.sourceDealId, undefined, 'POST: chave reservada descartada');
    const patched = repo.updateDeal(mine.id, { customProperties: { sourceDealId: victim.id, nota: 'x' } })!;
    assert.equal(patched.customProperties.sourceDealId, undefined, 'PATCH: chave reservada descartada');
    assert.equal(patched.customProperties.nota, 'x');
    assert.equal(closedDealSourceId(patched), null);
    assert.ok(!repo.listTimelineEvents({ dealId: mine.id }).some((e) => e.title === 'Nota privada do colega'));
    // Mesmo gravado direto no estado, só vale com funil Fechados + id derivado.
    patched.customProperties.sourceDealId = victim.id;
    assert.equal(closedDealSourceId(patched), null);
    assert.equal(closedDealSourceId({ id: 'deal-fechado-outro', pipelineId: CLOSED_DEALS_PIPELINE_ID, customProperties: { sourceDealId: victim.id } }), null);
  });

  it('id deal-fechado-* é reservado: POST e journal não pré-registram o card de outro negócio', () => {
    const repo = createInMemoryRepository();
    const src = repo.createDeal({ title: 'Venda B', value: 10, pipelineId: ENTERPRISE_SALES_PIPELINE_ID, stageId: STAGE_PROPOSAL });
    const squat = closedDealCardIdFor(src.id);
    assert.throws(() => repo.createDeal({ id: squat, title: 'squat', value: 0, pipelineId: CLOSED_DEALS_PIPELINE_ID, customProperties: { sourceDealId: src.id } }), (e: { code?: string }) => e.code === 'DEAL_ID_CONFLICT');
    assert.throws(() => repo.createDeal({ id: squat.toUpperCase(), title: 'squat', value: 0 }), (e: { code?: string }) => e.code === 'DEAL_ID_CONFLICT');
    const before = repo.getState().deals.length;
    repo.reconcileClientState({ upsertedDeals: [{ ...src, id: squat, pipelineId: CLOSED_DEALS_PIPELINE_ID, customProperties: { sourceDealId: src.id } }] } as never);
    assert.equal(repo.getState().deals.length, before, 'journal não cria id reservado');
    // card /atacante em funil Fechados com sourceDealId forjado: não bloqueia o card verdadeiro
    // Negócio comum não nasce no funil Fechados (CISO 14/12); num funil comum, a chave reservada é descartada.
    assert.throws(() => repo.createDeal({ title: 'forjado', value: 0, pipelineId: CLOSED_DEALS_PIPELINE_ID, stageId: CLOSED_STAGE_CONTRATO, customProperties: { sourceDealId: src.id } }), (e: { code?: string }) => e.code === 'DEAL_PIPELINE_RESERVED');
    const forged = repo.createDeal({ title: 'forjado', value: 0, customProperties: { sourceDealId: src.id } });
    assert.equal(forged.customProperties.sourceDealId, undefined);
    repo.updateDeal(src.id, { stageId: STAGE_WON });
    const card = findClosedDealCard(repo.getState(), src.id);
    assert.ok(card, 'card verdadeiro foi criado');
    assert.equal(card!.id, squat);
    assert.equal(closedDealSourceId(card), src.id);
  });

  it('PATCH e journal no card do servidor: vínculo preservado; sem valor, proposta ou troca de funil', () => {
    const repo = createInMemoryRepository();
    const { src, card } = wonSource(repo);
    const upd = repo.updateDeal(card.id, {
      customProperties: {}, pipelineId: ENTERPRISE_SALES_PIPELINE_ID, value: 999999, mrr: 5000, tcv: 7, proposalId: 'prop-x',
      stageId: closedStageIdForWonWorkflowStage('PENDENCIAS'),
    } as never)!;
    assert.equal(upd.customProperties.sourceDealId, src.id);
    assert.equal(upd.pipelineId, CLOSED_DEALS_PIPELINE_ID);
    assert.equal(upd.stageId, closedStageIdForWonWorkflowStage('PENDENCIAS'));
    assert.equal(upd.value, 0); assert.equal(upd.mrr, 0); assert.equal(upd.tcv, 0);
    assert.equal(upd.proposalId, null);
    // card do servidor movido para Vendas/Ganho nunca vira "card de card"
    repo.updateDeal(card.id, { pipelineId: ENTERPRISE_SALES_PIPELINE_ID, stageId: STAGE_WON } as never);
    assert.equal(repo.getState().deals.filter((d) => d.id.startsWith('deal-fechado-deal-fechado')).length, 0);
    // journal
    repo.reconcileClientState({ upsertedDeals: [{ ...repo.getDealById(card.id)!, updatedAt: new Date(Date.now() + 5000).toISOString(), value: 12345, customProperties: {} }] } as never);
    const after = repo.getDealById(card.id)!;
    assert.equal(after.value, 0);
    assert.equal(after.customProperties.sourceDealId, src.id);
    // negócio de origem mantém closedDealCardId mesmo se o cliente trocar customProperties
    const src2 = repo.updateDeal(src.id, { customProperties: { outro: 1 } })!;
    assert.equal(src2.customProperties.closedDealCardId, card.id);
    assert.equal(src2.customProperties.outro, 1);
  });
});

describe('CSR-4 CISO: card de Fechados fora das contagens', () => {
  it('forecast do /api/deals e do bootstrap não conta abertos/ganhos/rotting do card; DEAL_WON não dispara de novo', async () => {
    const repo = createInMemoryRepository();
    const store = new MemoryWorkflowStore();
    const router = new CrmApiRouter(repo, { workflows: { store, env: { WORKFLOWS_LIVE: 'true' }, lock: new MemoryLockStore() } });
    const base = await router.dispatch({ method: 'GET', path: '/api/deals', query: adminQuery() });
    const f0 = (base.body as { forecast: { rottingDealsCount: number } }).forecast;
    const { src, card } = wonSource(repo);
    // envelhece o card em etapa aberta: seria "rotting" (7 dias)
    const old = new Date(Date.now() - 40 * 86400000).toISOString();
    const c = repo.getDealById(card.id)!; c.lastActivityAt = old; c.stageEnteredAt = old;
    const list = await router.dispatch({ method: 'GET', path: '/api/deals', query: adminQuery() });
    const f1 = (list.body as { forecast: { rottingDealsCount: number; closedWonValue: number } }).forecast;
    assert.equal(f1.rottingDealsCount, f0.rottingDealsCount, 'card envelhecido não entra no rotting');
    // vai para Concluído: status WON, mas sem novo evento DEAL_WON
    const before = (await store.listPendingEvents(500)).filter((e) => e.type === 'DEAL_WON').length;
    const r = await router.dispatch({ method: 'PATCH', path: `/api/deals/${card.id}`, query: adminQuery(), body: { stageId: closedStageIdForWonWorkflowStage('CONCLUIDO') } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(repo.getDealById(card.id)!.status, 'WON');
    const afterEv = (await store.listPendingEvents(500)).filter((e) => e.type === 'DEAL_WON').length;
    assert.equal(afterEv, before, 'card Concluído não é novo ganho');
    assert.ok(isClosedDealCard(repo.getDealById(card.id)));
    assert.ok(src.id);
  });

  it('saúde dos dados e insights de IA não contam o card como negócio ganho/aberto/rotting', () => {
    const repo = createInMemoryRepository();
    const { card } = wonSource(repo);
    const c = repo.getDealById(card.id)!;
    const old = new Date(Date.now() - 40 * 86400000).toISOString();
    c.lastActivityAt = old; c.stageEnteredAt = old;
    const health = new DataHealthService().generateHealthSummary(repo) as unknown as { rottingDeals?: Array<{ dealId?: string; id?: string }> };
    const rotting = JSON.stringify(health.rottingDeals || []);
    assert.ok(!rotting.includes(card.id), 'card fora do rotting');
    c.status = 'WON'; c.stageId = closedStageIdForWonWorkflowStage('CONCLUIDO');
    const withCard = new AiInsightsService().generateInsights(repo).revenueForecast;
    repo.getState().deals = repo.getState().deals.filter((d) => d.id !== card.id);
    const withoutCard = new AiInsightsService().generateInsights(repo).revenueForecast;
    assert.equal(withCard.winRate, withoutCard.winRate);
    assert.equal(withCard.averageDealSize, withoutCard.averageDealSize);
  });
});

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { CrmApiRouter } from '../src/api/router';
import { createInMemoryRepository, type CrmRepository } from '../src/db/repository';
import { createInitialSeedState } from '../src/db/seed';
import type { CrmDatabaseState, Deal, ErpCommercialProposal, Pipeline } from '../src/db/types';
import { MemoryWonWorkflowStore } from '../src/modules/deals/won-workflow';
import { WON_WORKFLOW_STAGES } from '../src/modules/deals/won-workflow/definition';
import {
  ENTERPRISE_SALES_PIPELINE_ID,
  ENTERPRISE_SALES_STAGES,
  SEQUENCE_REPLY_ADVANCE_STAGE,
  STAGE_PROPOSAL,
  STAGE_WON,
  isFollowupContinueStage,
  isFollowupEnrollStage,
} from '../src/modules/deals/sales-pipeline-stages';
import { FOLLOWUP_TRIGGER_STAGES } from '../src/modules/deals/proposal-followup-config';
import {
  CLOSED_DEALS_PIPELINE_ID,
  CLOSED_STAGE_CANCELADO,
  CLOSED_STAGE_CONTRATO,
  CLOSED_STAGE_EXPEDICAO,
  RENTAL_PIPELINE_ID,
  RENTAL_STAGE_DISCOVERY,
  RENTAL_STAGE_LOST,
  RENTAL_STAGE_NEGOTIATION,
  RENTAL_STAGE_PROPOSAL,
  RENTAL_STAGE_WON,
  applyUnifiedPipelinesMigration,
  buildClosedDealsStages,
  buildRentalSalesStages,
  closedDealCardIdFor,
  closedStageIdForWonWorkflowStage,
  findClosedDealCard,
  rentalActivationEvidence,
} from '../src/modules/deals/unified-pipelines';

const T = '2026-12-11T12:00:00.000Z';

function legacyRentalPipeline(): Pipeline {
  const st = (id: string, name: string, order: number, p: number, isClosed = false, isWon = false) => ({
    id, pipelineId: RENTAL_PIPELINE_ID, name, order, defaultProbability: p, dealRottingDays: 10, isClosed, isWon,
  });
  return {
    id: RENTAL_PIPELINE_ID,
    name: 'Pipeline 1: Locação & Serviços',
    isDefault: false,
    currency: 'BRL',
    createdAt: T,
    updatedAt: T,
    stages: [
      st('stage-loc-levantamento', '1. Levantamento Técnico & Viabilidade', 1, 20),
      st('stage-loc-simulacao', '2. Proposta & Simulação MRR (ERP)', 2, 45),
      st('stage-loc-minuta', '3. Minuta de Locação & Comodato', 3, 75),
      st('stage-loc-remessa', '4. Remessa NF-e (CFOP 5.908) & Ativação', 4, 90),
      st('stage-loc-ativa', '5. Locação Ativa (Faturamento Mensal)', 5, 100, true, true),
      st('stage-loc-encerrada', '6. Devolução / Perdido', 6, 0, true, false),
    ],
  };
}

function rentalDeal(id: string, stageId: string, over: Partial<Deal> = {}): Deal {
  return {
    id,
    title: `Locação ${id}`,
    value: 120000,
    currency: 'BRL',
    mrr: 5000,
    contractMonths: 24,
    tcv: 120000,
    pipelineId: RENTAL_PIPELINE_ID,
    stageId,
    probability: 50,
    expectedCloseDate: null,
    contactId: 'cont-marina',
    companyId: 'comp-nubank',
    proposalId: `prop-${id}`,
    ownerId: 'owner-evelyn',
    ownerName: 'Evelyn',
    status: stageId === 'stage-loc-ativa' ? 'WON' : stageId === 'stage-loc-encerrada' ? 'LOST' : 'OPEN',
    stageEnteredAt: T,
    lastActivityAt: T,
    closedAt: null,
    lostReason: null,
    wonReason: null,
    nextBestAction: null,
    customProperties: { proposalId: `prop-${id}`, associatedContactIds: ['cont-x'], associatedCompanyIds: ['comp-y'] },
    createdAt: T,
    updatedAt: T,
    ...over,
  };
}

/** Estado como gravado no crm_state_v1 antes da unificação: Locação de 6 etapas, sem Fechados. */
function legacyState(): CrmDatabaseState {
  const state = createInitialSeedState();
  state.pipelines = state.pipelines
    .filter((p) => p.id !== CLOSED_DEALS_PIPELINE_ID)
    .map((p) => (p.id === RENTAL_PIPELINE_ID ? legacyRentalPipeline() : p));
  state.deals = state.deals.filter((d) => d.pipelineId !== RENTAL_PIPELINE_ID);
  state.deals.push(
    rentalDeal('d-lev', 'stage-loc-levantamento'),
    rentalDeal('d-sim', 'stage-loc-simulacao'),
    rentalDeal('d-min', 'stage-loc-minuta'),
    rentalDeal('d-atv', 'stage-loc-ativa', { closedAt: '2026-10-01T00:00:00.000Z' }),
    rentalDeal('d-rem', 'stage-loc-remessa'),
    rentalDeal('d-dev-nunca', 'stage-loc-encerrada'),
    rentalDeal('d-dev-timeline', 'stage-loc-encerrada'),
    rentalDeal('d-dev-contrato', 'stage-loc-encerrada'),
    rentalDeal('d-dev-won', 'stage-loc-encerrada', { wonReason: 'Contrato assinado' })
  );
  state.timelineEvents.push({
    id: 'evt-ativou',
    type: 'STAGE_CHANGE',
    title: 'x',
    body: null,
    metadata: { fromStageId: 'stage-loc-remessa', toStageId: 'stage-loc-ativa' },
    contactId: null,
    companyId: null,
    dealId: 'd-dev-timeline',
    actor: 'teste',
    createdAt: T,
  });
  const base = state.erp!.rentalContracts[0];
  state.erp!.rentalContracts.push({ ...base, id: 'ct-dev', dealId: 'd-dev-contrato', status: 'ENCERRADO' });
  // contrato que nunca entrou em vigor não conta
  state.erp!.rentalContracts.push({ ...base, id: 'ct-pend', dealId: 'd-dev-nunca', status: 'PENDENTE_ASSINATURA' });
  return state;
}

const deal = (s: { deals: Deal[] }, id: string) => s.deals.find((d) => d.id === id)!;

describe('funis unificados — estrutura', () => {
  it('Locação tem as mesmas 9 etapas de Vendas, com IDs distintos', () => {
    const rental = buildRentalSalesStages();
    assert.deepEqual(rental.map((s) => s.name), ENTERPRISE_SALES_STAGES.map((s) => s.name));
    assert.deepEqual(rental.map((s) => s.isWon), ENTERPRISE_SALES_STAGES.map((s) => s.isWon));
    const salesIds = new Set(ENTERPRISE_SALES_STAGES.map((s) => s.id));
    for (const s of rental) {
      assert.equal(salesIds.has(s.id), false, `${s.id} colide com Vendas`);
      assert.equal(s.pipelineId, RENTAL_PIPELINE_ID);
    }
    assert.equal(new Set(rental.map((s) => s.id)).size, 9);
  });

  it('Negócios Fechados espelha as etapas do won-workflow (inclui Expedição e Cancelado)', () => {
    const stages = buildClosedDealsStages();
    assert.equal(stages.length, WON_WORKFLOW_STAGES.length);
    for (const wf of WON_WORKFLOW_STAGES) assert.ok(stages.some((s) => s.id === closedStageIdForWonWorkflowStage(wf)), wf);
    const exp = stages.find((s) => s.id === CLOSED_STAGE_EXPEDICAO)!;
    assert.equal(exp.name, 'Expedição');
    const canc = stages.find((s) => s.id === CLOSED_STAGE_CANCELADO)!;
    assert.equal(canc.isClosed, true);
    assert.equal(canc.isWon, false);
    assert.equal(stages[0].id, CLOSED_STAGE_CONTRATO);
  });

  it('seed já nasce com Locação unificada e Negócios Fechados', () => {
    const seed = createInitialSeedState();
    const rental = seed.pipelines.find((p) => p.id === RENTAL_PIPELINE_ID)!;
    assert.deepEqual(rental.stages.map((s) => s.id), buildRentalSalesStages().map((s) => s.id));
    assert.ok(seed.pipelines.some((p) => p.id === CLOSED_DEALS_PIPELINE_ID));
    for (const d of seed.deals.filter((x) => x.pipelineId === RENTAL_PIPELINE_ID)) {
      assert.ok(rental.stages.some((s) => s.id === d.stageId), d.id);
    }
    assert.equal(applyUnifiedPipelinesMigration(seed).applied, false, 'seed já está canônico');
  });

  it('follow-up e resposta da cadência usam as etapas novas da Locação', () => {
    assert.equal(isFollowupEnrollStage(RENTAL_PIPELINE_ID, RENTAL_STAGE_PROPOSAL), true);
    assert.equal(isFollowupEnrollStage(RENTAL_PIPELINE_ID, 'stage-loc-simulacao'), false);
    assert.equal(isFollowupContinueStage(RENTAL_PIPELINE_ID, 'stage-loc-fup'), true);
    assert.equal(isFollowupContinueStage(RENTAL_PIPELINE_ID, 'stage-loc-final-fup'), true);
    assert.equal(SEQUENCE_REPLY_ADVANCE_STAGE[RENTAL_STAGE_PROPOSAL], RENTAL_STAGE_NEGOTIATION);
    assert.equal(SEQUENCE_REPLY_ADVANCE_STAGE['stage-loc-fup'], RENTAL_STAGE_NEGOTIATION);
    assert.equal(SEQUENCE_REPLY_ADVANCE_STAGE['stage-loc-simulacao'], undefined);
    const rental = FOLLOWUP_TRIGGER_STAGES.find((s) => s.pipelineId === RENTAL_PIPELINE_ID)!;
    assert.equal(rental.stageId, RENTAL_STAGE_PROPOSAL);
    assert.equal(rental.stageName, 'Proposta Enviada');
  });
});

describe('migração da Locação (idempotente)', () => {
  it('mapeia cada etapa antiga e abre os cards certos em Negócios Fechados', () => {
    const state = legacyState();
    const r = applyUnifiedPipelinesMigration(state, { nowIso: T });
    assert.equal(r.applied, true);
    assert.equal(r.rental.unmappedDeals.length, 0);
    assert.equal(deal(state, 'd-lev').stageId, RENTAL_STAGE_DISCOVERY);
    assert.equal(deal(state, 'd-sim').stageId, RENTAL_STAGE_PROPOSAL);
    assert.equal(deal(state, 'd-min').stageId, RENTAL_STAGE_NEGOTIATION);
    assert.equal(deal(state, 'd-atv').stageId, RENTAL_STAGE_WON);
    assert.equal(deal(state, 'd-atv').closedAt, '2026-10-01T00:00:00.000Z');
    assert.equal(findClosedDealCard(state, 'd-atv'), undefined, 'Ativa → Ganho sem card');

    // Remessa → Ganho + card em Expedição
    const rem = deal(state, 'd-rem');
    assert.equal(rem.stageId, RENTAL_STAGE_WON);
    assert.equal(rem.status, 'WON');
    assert.equal(findClosedDealCard(state, 'd-rem')?.stageId, CLOSED_STAGE_EXPEDICAO);

    // Devolução nunca ativou → Perdido, sem card (contrato PENDENTE_ASSINATURA não conta)
    assert.equal(deal(state, 'd-dev-nunca').stageId, RENTAL_STAGE_LOST);
    assert.equal(deal(state, 'd-dev-nunca').status, 'LOST');
    assert.equal(findClosedDealCard(state, 'd-dev-nunca'), undefined);

    // Devolução que já ativou → Ganho + card Cancelado
    for (const id of ['d-dev-timeline', 'd-dev-contrato', 'd-dev-won']) {
      assert.equal(deal(state, id).stageId, RENTAL_STAGE_WON, id);
      const card = findClosedDealCard(state, id)!;
      assert.equal(card.stageId, CLOSED_STAGE_CANCELADO, id);
      assert.equal(card.status, 'LOST');
    }
    const ev = Object.fromEntries(r.rental.dealsMapped.filter((d) => d.activationEvidence !== undefined).map((d) => [d.dealId, d.activationEvidence]));
    assert.deepEqual(ev, { 'd-dev-nunca': null, 'd-dev-timeline': 'TIMELINE_ATIVA', 'd-dev-contrato': 'CONTRATO_ERP', 'd-dev-won': 'WON_REASON' });

    const pipe = state.pipelines.find((p) => p.id === RENTAL_PIPELINE_ID)!;
    assert.deepEqual(pipe.stages.map((s) => s.id), buildRentalSalesStages().map((s) => s.id));

    // 2ª execução: nada muda, nada duplica
    const dealsBefore = state.deals.length;
    const again = applyUnifiedPipelinesMigration(state, { nowIso: '2026-12-12T00:00:00.000Z' });
    assert.equal(again.applied, false);
    assert.equal(state.deals.length, dealsBefore);
  });

  it('heurística: Remessa sozinha não conta como "já ativou"', () => {
    const state = legacyState();
    const d = rentalDeal('d-x', 'stage-loc-encerrada');
    state.timelineEvents.push({ id: 'e', type: 'STAGE_CHANGE', title: 'x', body: null, metadata: { fromStageId: 'stage-loc-minuta', toStageId: 'stage-loc-remessa' }, contactId: null, companyId: null, dealId: 'd-x', actor: 't', createdAt: T });
    assert.equal(rentalActivationEvidence(state, d), null);
  });

  it('roda no caminho crm_state_v1 (repo.loadState) para Vendas e Locação', () => {
    const state = legacyState();
    // Vendas no formato antigo de 7 etapas (sem FUP / Final FuP)
    const sales = state.pipelines.find((p) => p.id === ENTERPRISE_SALES_PIPELINE_ID)!;
    sales.stages = sales.stages.filter((s) => s.id !== 'stage-fup' && s.id !== 'stage-final-fup').map((s) => (s.id === STAGE_PROPOSAL ? { ...s, name: 'Proposta Comercial Enviada' } : s));
    const repo = createInMemoryRepository();
    repo.loadState(state);
    const loaded = repo.getState();
    const salesAfter = loaded.pipelines.find((p) => p.id === ENTERPRISE_SALES_PIPELINE_ID)!;
    assert.equal(salesAfter.stages.length, 9);
    assert.equal(salesAfter.stages.find((s) => s.id === STAGE_PROPOSAL)?.name, 'Proposta Enviada');
    assert.equal(loaded.pipelines.find((p) => p.id === RENTAL_PIPELINE_ID)!.stages.length, 9);
    assert.ok(loaded.pipelines.some((p) => p.id === CLOSED_DEALS_PIPELINE_ID));
    assert.equal(deal(loaded, 'd-rem').stageId, RENTAL_STAGE_WON);
    assert.equal(findClosedDealCard(loaded, 'd-rem')?.stageId, CLOSED_STAGE_EXPEDICAO);
    // nova carga do mesmo documento já migrado: idempotente
    const count = loaded.deals.length;
    repo.loadState(loaded);
    assert.equal(repo.getState().deals.length, count);
  });
});

describe('card em Negócios Fechados na primeira ida para Ganho', () => {
  it('updateDeal (Vendas): cria uma vez, sem valor/MRR/proposta, herda dono/empresa/contatos', () => {
    const repo = createInMemoryRepository();
    const src = repo.createDeal({
      title: 'Venda Switch Core',
      value: 90000,
      mrr: 0,
      pipelineId: ENTERPRISE_SALES_PIPELINE_ID,
      stageId: STAGE_PROPOSAL,
      ownerId: 'owner-evelyn',
      ownerName: 'Evelyn',
      contactId: 'cont-marina',
      companyId: 'comp-nubank',
      proposalId: 'prop-abc',
      customProperties: { associatedContactIds: ['cont-2'], associatedCompanyIds: ['comp-2'] },
    });
    repo.createTimelineEvent({ type: 'NOTE', title: 'Nota antes do ganho', dealId: src.id });
    repo.updateDeal(src.id, { stageId: STAGE_WON });
    const card = findClosedDealCard(repo.getState(), src.id)!;
    assert.ok(card);
    assert.equal(card.id, closedDealCardIdFor(src.id));
    assert.equal(card.pipelineId, CLOSED_DEALS_PIPELINE_ID);
    assert.equal(card.stageId, CLOSED_STAGE_CONTRATO);
    assert.equal(card.value, 0);
    assert.equal(card.mrr, 0);
    assert.equal(card.tcv, 0);
    assert.equal(card.proposalId, null);
    assert.equal(card.customProperties.proposalId, undefined);
    assert.equal(card.ownerId, 'owner-evelyn');
    assert.equal(card.ownerName, 'Evelyn');
    assert.equal(card.companyId, 'comp-nubank');
    assert.equal(card.contactId, 'cont-marina');
    assert.deepEqual(card.customProperties.associatedContactIds, ['cont-2']);
    assert.deepEqual(card.customProperties.associatedCompanyIds, ['comp-2']);
    assert.deepEqual(card.customProperties.associatedDealIds, [src.id]);
    assert.equal(card.customProperties.sourceDealId, src.id);
    assert.equal(repo.getDealById(src.id)!.customProperties.closedDealCardId, card.id);
    // origem mantém valor e proposta
    assert.equal(repo.getDealById(src.id)!.value, 90000);
    assert.equal(repo.getDealById(src.id)!.proposalId, 'prop-abc');

    // histórico por referência: a timeline do card inclui a do negócio original, sem cópia
    const eventsBefore = repo.getState().timelineEvents.length;
    const cardTimeline = repo.listTimelineEvents({ dealId: card.id });
    assert.ok(cardTimeline.some((e) => e.title === 'Nota antes do ganho'));
    assert.equal(repo.getState().timelineEvents.filter((e) => e.title === 'Nota antes do ganho').length, 1);
    assert.equal(repo.getState().timelineEvents.length, eventsBefore);

    // sair e voltar para Ganho não duplica
    repo.updateDeal(src.id, { stageId: 'stage-negotiation' });
    repo.updateDeal(src.id, { stageId: STAGE_WON });
    assert.equal(repo.listDeals().filter((d) => d.customProperties?.sourceDealId === src.id).length, 1);
    // mover o card em Fechados nunca cria card de card
    repo.updateDeal(card.id, { stageId: closedStageIdForWonWorkflowStage('CONCLUIDO') });
    assert.equal(repo.listDeals().filter((d) => d.pipelineId === CLOSED_DEALS_PIPELINE_ID).length, 1);
  });

  it('updateDeal (Locação) cria card; Expansão e Cotações não criam', () => {
    const repo = createInMemoryRepository();
    const loc = repo.createDeal({ title: 'Locação PABX', value: 1000, pipelineId: RENTAL_PIPELINE_ID, stageId: RENTAL_STAGE_PROPOSAL });
    repo.updateDeal(loc.id, { stageId: RENTAL_STAGE_WON });
    assert.ok(findClosedDealCard(repo.getState(), loc.id));
    const exp = repo.createDeal({ title: 'Aditivo', value: 1000, pipelineId: 'pipeline-expansao-renovacao', stageId: 'stage-exp-proposta' });
    repo.updateDeal(exp.id, { stageId: 'stage-exp-ganho' });
    assert.equal(findClosedDealCard(repo.getState(), exp.id), undefined);
  });

  it('ensureClosedDealCardForWonDeal: só para negócio em Ganho e idempotente', () => {
    const repo = createInMemoryRepository();
    const open = repo.createDeal({ title: 'Aberto', value: 10, pipelineId: ENTERPRISE_SALES_PIPELINE_ID, stageId: STAGE_PROPOSAL });
    assert.equal(repo.ensureClosedDealCardForWonDeal(open.id), null);
    const won = repo.createDeal({ title: 'Já ganho', value: 10, pipelineId: ENTERPRISE_SALES_PIPELINE_ID, stageId: STAGE_WON });
    assert.equal(repo.ensureClosedDealCardForWonDeal(won.id)?.created, true);
    assert.equal(repo.ensureClosedDealCardForWonDeal(won.id)?.created, false);
  });
});

describe('afterProposalOutcome (aprovação da proposta) abre o card em Fechados', () => {
  const saved: Record<string, string | undefined> = {};
  before(() => {
    saved.S = process.env.STI_HUB_SESSION_SECRET;
    process.env.STI_HUB_SESSION_SECRET = process.env.STI_HUB_SESSION_SECRET || 's'.repeat(48);
  });
  after(() => {
    if (saved.S === undefined) delete process.env.STI_HUB_SESSION_SECRET;
    else process.env.STI_HUB_SESSION_SECRET = saved.S;
  });
  const session = (repo: CrmRepository) => {
    const r = repo.findRbacUserRecord('usr-seta-01', '')!;
    return {
      _fromHttpBridge: '1',
      _sessionToken: signStiHubSessionToken({
        uid: r.id, email: r.email, name: r.name, roleId: r.roleId, scope: r.scope,
        enabledModules: ['CRM', 'ERP', 'CHAMADOS'], moduleAccess: { crm: true, erp: true, chamados: true },
        mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR', erpRole: 'ERP_ADMIN',
        iat: Date.now() - 1000, exp: Date.now() + 3_600_000,
      } as Parameters<typeof signStiHubSessionToken>[0]),
    };
  };

  for (const budgetType of ['PRODUTOS', 'LOCACAO'] as const) {
    it(`proposta ${budgetType} aprovada: 1 card, sem valor nem proposalId; reaprovar não duplica`, async () => {
      const repo = createInMemoryRepository();
      const router = new CrmApiRouter(repo, { wonWorkflow: { store: new MemoryWonWorkflowStore() } });
      const created = await router.dispatch({ method: 'POST', path: '/api/erp/proposals', query: session(repo), body: { title: `Orç ${budgetType}`, companyName: 'Fechados LTDA', budgetType, totalContractValue: 7000 } });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const prop = (created.body as { data: ErpCommercialProposal }).data;
      const ok = await router.dispatch({ method: 'PATCH', path: `/api/erp/proposals/${prop.id}`, query: session(repo), body: { status: 'APROVADA', approvalJustification: 'Cliente aprovou (teste)' } });
      assert.equal(ok.status, 200, JSON.stringify(ok.body));
      const src = repo.getDealById(prop.dealId!)!;
      assert.equal(src.status, 'WON');
      const cards = repo.listDeals().filter((d) => d.customProperties?.sourceDealId === src.id);
      assert.equal(cards.length, 1);
      assert.equal(cards[0].value, 0);
      assert.equal(cards[0].proposalId, null);
      assert.equal(cards[0].ownerId, src.ownerId);
      assert.notEqual(repo.findDealByProposalId(prop.id)?.id, cards[0].id, 'vínculo da proposta continua no negócio original');
      await router.dispatch({ method: 'PATCH', path: `/api/erp/proposals/${prop.id}`, query: session(repo), body: { status: 'CONVERTIDA_CONTRATO' } });
      assert.equal(repo.listDeals().filter((d) => d.customProperties?.sourceDealId === src.id).length, 1);
    });
  }
});

// CISO 14/12: CSR-4 (Negócios Fechados) + CSR-9 (Número/Link/vínculo da proposta) encadeados.
// Toda gravação de negócio pelo journal do navegador passa por protectClosedDealPatch E por
// sanitizeJournalDeal; e um negócio comum não entra no funil Negócios Fechados (POST, PATCH, journal).
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { CrmApiRouter } from '../src/api/router';
import { createInMemoryRepository } from '../src/db/repository';
import { MemoryWonWorkflowStore } from '../src/modules/deals/won-workflow';
import { ENTERPRISE_SALES_PIPELINE_ID, STAGE_PROPOSAL, STAGE_WON } from '../src/modules/deals/sales-pipeline-stages';
import {
  CLOSED_DEALS_PIPELINE_ID,
  CLOSED_STAGE_CONTRATO,
  closedStageIdForWonWorkflowStage,
  findClosedDealCard,
  isClosedPipelineEntryBlocked,
  protectClosedDealPatch,
} from '../src/modules/deals/unified-pipelines';

const saved: Record<string, string | undefined> = {};
before(() => {
  saved.S = process.env.STI_HUB_SESSION_SECRET;
  process.env.STI_HUB_SESSION_SECRET = process.env.STI_HUB_SESSION_SECRET || 's'.repeat(48);
});
after(() => {
  if (saved.S === undefined) delete process.env.STI_HUB_SESSION_SECRET;
  else process.env.STI_HUB_SESSION_SECRET = saved.S;
});

const fut = (ms = 60_000) => new Date(Date.now() + ms).toISOString();

function setup() {
  const repo = createInMemoryRepository();
  const router = new CrmApiRouter(repo, { wonWorkflow: { store: new MemoryWonWorkflowStore() } });
  const token = signStiHubSessionToken({
    uid: 'usr-admin-enc', email: 'admin.enc@setatelecom.com.br', name: 'Admin', roleId: 'SUPER_ADMIN', scope: 'TODOS',
    enabledModules: ['CRM', 'ERP', 'CHAMADOS'], moduleAccess: { crm: true, erp: true, chamados: true },
    mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR', erpRole: 'ERP_ADMIN', canManageUsersRbac: true,
    iat: Date.now() - 1000, exp: Date.now() + 3_600_000,
  } as Parameters<typeof signStiHubSessionToken>[0]);
  const call = (method: string, path: string, body: Record<string, unknown> = {}) =>
    router.dispatch({ method, path, query: { _fromHttpBridge: '1', _sessionToken: token }, body });
  return { repo, call };
}

describe('CISO 14/12: CSR-4 + CSR-9 encadeados no journal', () => {
  it('negócio comum: journal edita número válido, descarta link malicioso, não troca proposalId NEM move para Negócios Fechados', async () => {
    const { repo, call } = setup();
    const deal = repo.createDeal({
      title: 'Venda', value: 10, pipelineId: ENTERPRISE_SALES_PIPELINE_ID, stageId: STAGE_PROPOSAL, proposalId: 'prop-ok',
      customProperties: { proposalId: 'prop-ok', proposalNumber: '4711', link_da_proposta: '/proposta/p1' },
    } as never);
    const forged = {
      ...deal, updatedAt: fut(), pipelineId: CLOSED_DEALS_PIPELINE_ID, stageId: CLOSED_STAGE_CONTRATO, proposalId: 'prop-alheia',
      customProperties: { proposalId: 'prop-alheia', proposalNumber: '0001', link_da_proposta: 'javascript:alert(1)', sourceDealId: 'deal-x', nota: 'ok' },
    };
    const r = await call('POST', '/api/state/reconcile', { journal: { upsertedDeals: [forged] } });
    assert.equal(r.status, 200);
    const d = repo.getDealById(deal.id)!;
    assert.equal(d.pipelineId, ENTERPRISE_SALES_PIPELINE_ID, 'CSR-4: não entra em Fechados');
    assert.equal(d.stageId, STAGE_PROPOSAL);
    assert.equal(d.proposalId, 'prop-ok', 'CSR-9: vínculo preservado');
    // CSR-9 revisado (Marcéllo 14/12): número/link são editáveis pelo journal quando válidos.
    assert.equal(d.customProperties?.proposalNumber, '0001', 'CSR-9: número válido é aceito');
    assert.equal(d.customProperties?.link_da_proposta, '/proposta/p1', 'CSR-9: link malicioso descartado, legado mantido');
    assert.equal(d.customProperties?.sourceDealId, undefined, 'CSR-4: chave do servidor descartada');
    assert.equal(d.customProperties?.nota, 'ok', 'campo comum continua gravando');
  });

  it('card do servidor: journal preserva vínculo do card (CSR-4) e descarta link inválido (CSR-9) ao mesmo tempo', () => {
    const repo = createInMemoryRepository();
    const src = repo.createDeal({ title: 'Venda A', value: 5000, pipelineId: ENTERPRISE_SALES_PIPELINE_ID, stageId: STAGE_PROPOSAL, proposalId: 'prop-a', customProperties: { proposalNumber: '100', link_da_proposta: '/proposta/a' } } as never);
    repo.updateDeal(src.id, { stageId: STAGE_WON });
    const card = findClosedDealCard(repo.getState(), src.id)!;
    assert.ok(card);
    const before = repo.getDealById(card.id)!;
    repo.reconcileClientState({ upsertedDeals: [{
      ...before, updatedAt: fut(), value: 999, pipelineId: ENTERPRISE_SALES_PIPELINE_ID, proposalId: 'prop-x',
      stageId: closedStageIdForWonWorkflowStage('PENDENCIAS'),
      customProperties: { proposalNumber: '666', link_da_proposta: 'javascript:alert(3)', nota: 'n' },
    }] } as never);
    const a = repo.getDealById(card.id)!;
    assert.equal(a.pipelineId, CLOSED_DEALS_PIPELINE_ID);
    assert.equal(a.stageId, closedStageIdForWonWorkflowStage('PENDENCIAS'), 'card muda de etapa dentro do funil');
    assert.equal(a.value, 0);
    assert.equal(a.proposalId ?? null, null);
    assert.equal(a.customProperties?.sourceDealId, src.id);
    assert.equal(a.customProperties?.proposalNumber, '666', 'CSR-9: número válido é aceito');
    assert.equal(a.customProperties?.link_da_proposta, before.customProperties?.link_da_proposta);
    assert.equal(a.customProperties?.nota, 'n');
  });

  it('journal não cria negócio novo dentro de Negócios Fechados (por funil ou por etapa stage-fech-*)', async () => {
    const { repo, call } = setup();
    const n0 = repo.getState().deals.length;
    await call('POST', '/api/state/reconcile', { journal: { upsertedDeals: [
      { id: 'deal-novo-fech-1', title: 'X', value: 1, updatedAt: fut(), pipelineId: CLOSED_DEALS_PIPELINE_ID, stageId: CLOSED_STAGE_CONTRATO },
      { id: 'deal-novo-fech-2', title: 'Y', value: 1, updatedAt: fut(), stageId: CLOSED_STAGE_CONTRATO },
    ] } });
    assert.equal(repo.getDealById('deal-novo-fech-1'), undefined);
    assert.equal(repo.getDealById('deal-novo-fech-2'), undefined);
    assert.equal(repo.getState().deals.length, n0);
  });
});

describe('CISO 14/12 (CSR-4): negócio comum não entra em Negócios Fechados pela API', () => {
  it('POST /api/deals no funil ou etapa de Fechados -> 400 DEAL_PIPELINE_RESERVED', async () => {
    const { repo, call } = setup();
    const r1 = await call('POST', '/api/deals', { title: 'A', value: 1, pipelineId: CLOSED_DEALS_PIPELINE_ID, stageId: CLOSED_STAGE_CONTRATO });
    assert.equal(r1.status, 400);
    assert.equal((r1.body as { code?: string }).code, 'DEAL_PIPELINE_RESERVED');
    const r2 = await call('POST', '/api/deals', { title: 'B', value: 1, stageId: CLOSED_STAGE_CONTRATO });
    assert.equal(r2.status, 400);
    assert.throws(() => repo.createDeal({ title: 'C', value: 1, pipelineId: CLOSED_DEALS_PIPELINE_ID }), (e: { code?: string }) => e.code === 'DEAL_PIPELINE_RESERVED');
  });

  it('PATCH /api/deals/:id movendo para Fechados -> 400; repo.updateDeal ignora a troca', async () => {
    const { repo, call } = setup();
    const d = repo.createDeal({ title: 'V', value: 1, pipelineId: ENTERPRISE_SALES_PIPELINE_ID, stageId: STAGE_PROPOSAL });
    const r = await call('PATCH', '/api/deals/' + d.id, { pipelineId: CLOSED_DEALS_PIPELINE_ID, stageId: CLOSED_STAGE_CONTRATO });
    assert.equal(r.status, 400);
    assert.equal((r.body as { code?: string }).code, 'DEAL_PIPELINE_RESERVED');
    const u = repo.updateDeal(d.id, { pipelineId: CLOSED_DEALS_PIPELINE_ID, stageId: CLOSED_STAGE_CONTRATO })!;
    assert.equal(u.pipelineId, ENTERPRISE_SALES_PIPELINE_ID);
    assert.equal(u.stageId, STAGE_PROPOSAL);
    const ok = await call('PATCH', '/api/deals/' + d.id, { title: 'V2' });
    assert.equal(ok.status, 200);
  });

  it('card que já está em Fechados continua mudando de etapa dentro do funil', () => {
    const existing = { id: 'deal-fechado-x', pipelineId: CLOSED_DEALS_PIPELINE_ID, stageId: CLOSED_STAGE_CONTRATO, customProperties: {} } as never;
    assert.equal(isClosedPipelineEntryBlocked([], { stageId: closedStageIdForWonWorkflowStage('PENDENCIAS') }, existing), false);
    const p = protectClosedDealPatch(existing, { stageId: closedStageIdForWonWorkflowStage('PENDENCIAS') } as never) as { stageId?: string };
    assert.equal(p.stageId, closedStageIdForWonWorkflowStage('PENDENCIAS'));
    assert.equal(isClosedPipelineEntryBlocked([], { pipelineId: ENTERPRISE_SALES_PIPELINE_ID }, { pipelineId: ENTERPRISE_SALES_PIPELINE_ID }), false);
  });
});

describe('CISO 14/12: CSR-9 editável + revisão de segurança', () => {
  it('journal: número/link válidos gravam; inválidos (javascript:, caminho interno novo, número Unicode) mantêm o gravado', async () => {
    const { repo, call } = setup();
    const deal = repo.createDeal({
      title: 'V', value: 10, pipelineId: ENTERPRISE_SALES_PIPELINE_ID, stageId: STAGE_PROPOSAL,
      customProperties: { proposalNumber: '4711', link_da_proposta: 'https://ok.example/p' },
    } as never);
    await call('POST', '/api/state/reconcile', { journal: { upsertedDeals: [{ ...deal, updatedAt: fut(), customProperties: { proposalNumber: '１２３', link_da_proposta: '/interno/novo' } }] } });
    let d = repo.getDealById(deal.id)!;
    assert.equal(d.customProperties?.proposalNumber, '4711');
    assert.equal(d.customProperties?.link_da_proposta, 'https://ok.example/p');
    await call('POST', '/api/state/reconcile', { journal: { upsertedDeals: [{ ...deal, updatedAt: fut(120_000), customProperties: { proposalNumber: 'GC 99/1', link_da_proposta: 'https://novo.example/p' } }] } });
    d = repo.getDealById(deal.id)!;
    assert.equal(d.customProperties?.proposalNumber, 'GC 99/1');
    assert.equal(d.customProperties?.link_da_proposta, 'https://novo.example/p');
  });

  it('POST /api/deals: o cliente não cria vínculo proposalId (topo, customProperties ou grafia alternativa)', async () => {
    const { repo, call } = setup();
    const r = await call('POST', '/api/deals', { title: 'N', value: 1, proposalId: 'prop-alheia', customProperties: { proposalId: 'prop-alheia', ProposalId: 'prop-x', proposalNumber: '10' } });
    assert.equal(r.status, 201);
    const id = (r.body as { data: { id: string } }).data.id;
    const d = repo.getDealById(id)! as unknown as { proposalId?: string | null; customProperties?: Record<string, unknown> };
    assert.equal(d.proposalId ?? null, null);
    assert.equal(d.customProperties?.proposalId, undefined);
    assert.equal(d.customProperties?.ProposalId, undefined);
    assert.equal(d.customProperties?.proposalNumber, '10', 'número continua editável na criação');
  });

  it('número só ASCII; link recusa bidi/invisíveis; PATCH mantém proposalId', async () => {
    const { validateDealProposalNumber, validateDealProposalLink, safeDealProposalHref } = await import('../src/modules/deals/deal-proposal-fields');
    assert.equal(validateDealProposalNumber('１２３').ok, false);
    assert.equal(validateDealProposalNumber('AÇÃO-1').ok, false);
    assert.equal(validateDealProposalNumber('GC 12/3-a.b_c').ok, true);
    assert.equal(validateDealProposalLink('https://ok.example/\u202Etxt').ok, false);
    assert.equal(validateDealProposalLink('https://ok.example/\u200B').ok, false);
    assert.equal(safeDealProposalHref('https://ok.example/\u202E'), null);
    const { repo, call } = setup();
    const deal = repo.createDeal({ title: 'V', value: 1, proposalId: 'prop-ok', customProperties: { proposalId: 'prop-ok' } } as never);
    const r = await call('PATCH', '/api/deals/' + deal.id, { proposalId: 'outro', customProperties: { proposalId: 'outro', link_da_proposta: 'https://ok.example/a' } });
    assert.equal(r.status, 200);
    const d = repo.getDealById(deal.id)! as unknown as { proposalId?: string | null; customProperties?: Record<string, unknown> };
    assert.equal(d.proposalId, 'prop-ok');
    assert.equal(d.customProperties?.proposalId, 'prop-ok');
    assert.equal(d.customProperties?.link_da_proposta, 'https://ok.example/a');
  });
});

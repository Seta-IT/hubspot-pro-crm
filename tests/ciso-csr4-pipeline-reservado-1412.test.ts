// CISO 14/12 (CSR-4): negócio comum não entra no funil Negócios Fechados (POST, PATCH, updateDeal,
// journal). Só o servidor abre o card no ganho; o card continua mudando de etapa dentro do funil.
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
    uid: 'usr-admin-fech', email: 'admin.fech@setatelecom.com.br', name: 'Admin', roleId: 'SUPER_ADMIN', scope: 'TODOS',
    enabledModules: ['CRM', 'ERP', 'CHAMADOS'], moduleAccess: { crm: true, erp: true, chamados: true },
    mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR', erpRole: 'ERP_ADMIN', canManageUsersRbac: true,
    iat: Date.now() - 1000, exp: Date.now() + 3_600_000,
  } as Parameters<typeof signStiHubSessionToken>[0]);
  const call = (method: string, path: string, body: Record<string, unknown> = {}) =>
    router.dispatch({ method, path, query: { _fromHttpBridge: '1', _sessionToken: token }, body });
  return { repo, call };
}

describe('CISO 14/12 (CSR-4): negócio comum não entra em Negócios Fechados', () => {
  it('POST /api/deals no funil ou na etapa de Fechados -> 400 DEAL_PIPELINE_RESERVED', async () => {
    const { repo, call } = setup();
    const r1 = await call('POST', '/api/deals', { title: 'A', value: 1, pipelineId: CLOSED_DEALS_PIPELINE_ID, stageId: CLOSED_STAGE_CONTRATO });
    assert.equal(r1.status, 400);
    assert.equal((r1.body as { code?: string }).code, 'DEAL_PIPELINE_RESERVED');
    const r2 = await call('POST', '/api/deals', { title: 'B', value: 1, stageId: CLOSED_STAGE_CONTRATO });
    assert.equal(r2.status, 400);
    assert.throws(() => repo.createDeal({ title: 'C', value: 1, pipelineId: CLOSED_DEALS_PIPELINE_ID }), (e: { code?: string }) => e.code === 'DEAL_PIPELINE_RESERVED');
    const ok = await call('POST', '/api/deals', { title: 'D', value: 1, pipelineId: ENTERPRISE_SALES_PIPELINE_ID, stageId: STAGE_PROPOSAL });
    assert.equal(ok.status, 201);
  });

  it('PATCH /api/deals/:id movendo para Fechados -> 400; repo.updateDeal ignora a troca', async () => {
    const { repo, call } = setup();
    const d = repo.createDeal({ title: 'V', value: 1, pipelineId: ENTERPRISE_SALES_PIPELINE_ID, stageId: STAGE_PROPOSAL });
    const r = await call('PATCH', '/api/deals/' + d.id, { pipelineId: CLOSED_DEALS_PIPELINE_ID, stageId: CLOSED_STAGE_CONTRATO });
    assert.equal(r.status, 400);
    assert.equal((r.body as { code?: string }).code, 'DEAL_PIPELINE_RESERVED');
    const r2 = await call('PATCH', '/api/deals/' + d.id, { stageId: CLOSED_STAGE_CONTRATO });
    assert.equal(r2.status, 400);
    const u = repo.updateDeal(d.id, { pipelineId: CLOSED_DEALS_PIPELINE_ID, stageId: CLOSED_STAGE_CONTRATO })!;
    assert.equal(u.pipelineId, ENTERPRISE_SALES_PIPELINE_ID);
    assert.equal(u.stageId, STAGE_PROPOSAL);
    const ok = await call('PATCH', '/api/deals/' + d.id, { title: 'V2' });
    assert.equal(ok.status, 200);
  });

  it('journal: não move negócio comum nem cria negócio novo dentro de Fechados', async () => {
    const { repo, call } = setup();
    const d = repo.createDeal({ title: 'J', value: 1, pipelineId: ENTERPRISE_SALES_PIPELINE_ID, stageId: STAGE_PROPOSAL });
    const n0 = repo.getState().deals.length;
    const r = await call('POST', '/api/state/reconcile', { journal: { upsertedDeals: [
      { ...d, updatedAt: fut(), pipelineId: CLOSED_DEALS_PIPELINE_ID, stageId: CLOSED_STAGE_CONTRATO, title: 'J2' },
      { id: 'deal-novo-fech-1', title: 'X', value: 1, updatedAt: fut(), pipelineId: CLOSED_DEALS_PIPELINE_ID, stageId: CLOSED_STAGE_CONTRATO },
      { id: 'deal-novo-fech-2', title: 'Y', value: 1, updatedAt: fut(), stageId: CLOSED_STAGE_CONTRATO },
    ] } });
    assert.equal(r.status, 200);
    const a = repo.getDealById(d.id)!;
    assert.equal(a.pipelineId, ENTERPRISE_SALES_PIPELINE_ID);
    assert.equal(a.stageId, STAGE_PROPOSAL);
    assert.equal(repo.getDealById('deal-novo-fech-1'), undefined);
    assert.equal(repo.getDealById('deal-novo-fech-2'), undefined);
    assert.equal(repo.getState().deals.length, n0);
  });

  it('card do servidor continua mudando de etapa dentro do funil; vínculo preservado', () => {
    const repo = createInMemoryRepository();
    const src = repo.createDeal({ title: 'Venda A', value: 5000, pipelineId: ENTERPRISE_SALES_PIPELINE_ID, stageId: STAGE_PROPOSAL });
    repo.updateDeal(src.id, { stageId: STAGE_WON });
    const card = findClosedDealCard(repo.getState(), src.id)!;
    assert.ok(card);
    const u = repo.updateDeal(card.id, { stageId: closedStageIdForWonWorkflowStage('PENDENCIAS') })!;
    assert.equal(u.pipelineId, CLOSED_DEALS_PIPELINE_ID);
    assert.equal(u.stageId, closedStageIdForWonWorkflowStage('PENDENCIAS'));
    assert.equal(u.customProperties.sourceDealId, src.id);
    assert.equal(isClosedPipelineEntryBlocked([], { stageId: CLOSED_STAGE_CONTRATO }, card), false);
    const p = protectClosedDealPatch(card, { stageId: CLOSED_STAGE_CONTRATO } as never) as { stageId?: string };
    assert.equal(p.stageId, CLOSED_STAGE_CONTRATO);
  });
});

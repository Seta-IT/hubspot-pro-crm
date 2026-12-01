import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { TRUSTED_INTERNAL_CONTEXT, CrmApiRouter } from '../src/api/router';
import { createInMemoryRepository } from './helpers/legacy-proposal-fixtures';
import {
  PROPOSAL_HAS_SALE_CODE,
  findSalesForProposal,
  parseProposalHasSaleResponse,
  proposalHasSale,
} from '../src/modules/erp/proposal-sale-lock';

type Repo = ReturnType<typeof createInMemoryRepository>;

function mkProposal(repo: Repo, title: string) {
  return repo.createProposal({ title, items: [] } as Parameters<Repo['createProposal']>[0]);
}
function mkSale(repo: Repo, proposalId: string, code: string) {
  repo.upsertErpCollectionRecord('salesOrders', {
    id: `so-${code}`,
    code,
    companyName: 'Cliente',
    sellerName: 'Vendedor',
    date: '01/12/2026',
    status: 'FATURADO',
    totalAmount: 100,
    itemsSummary: 'x',
    proposalId,
  });
}
const del = (router: CrmApiRouter, id: string) =>
  router.dispatch({ context: TRUSTED_INTERNAL_CONTEXT, method: 'DELETE', path: `/api/erp/proposals/${id}`, body: {}, query: {} });

describe('trava: proposta com venda emitida não pode ser excluída', () => {
  it('detecta a venda por proposalId (id ou código da proposta)', () => {
    const sales = [{ id: 's1', code: 'PV-1', proposalId: 'p-1' }, { id: 's2', code: 'PV-2', proposalId: 'ORC-9' }, { id: 's3', code: 'X' }];
    assert.equal(proposalHasSale({ id: 'p-1', code: 'ORC-1' }, sales), true);
    assert.equal(proposalHasSale({ id: 'p-2', code: 'orc-9' }, sales), true);
    assert.equal(proposalHasSale({ id: 'p-3', code: 'ORC-3' }, sales), false);
    assert.equal(findSalesForProposal({}, sales).length, 0);
  });

  it('DELETE responde 409 PROPOSAL_HAS_SALE e mantém a proposta; sem venda exclui', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const withSale = mkProposal(repo, 'Com venda');
    const free = mkProposal(repo, 'Sem venda');
    mkSale(repo, withSale.id, 'PV-TESTE-1');

    const blocked = await del(router, withSale.id);
    assert.equal(blocked.status, 409);
    const body = blocked.body as { code: string; error: string };
    assert.equal(body.code, PROPOSAL_HAS_SALE_CODE);
    assert.match(body.error, /Não é possível excluir a proposta/);
    assert.match(body.error, /PV-TESTE-1/);
    assert.ok(parseProposalHasSaleResponse(blocked.body));
    assert.ok(repo.listProposals().some((p) => p.id === withSale.id));

    const ok = await del(router, free.id);
    assert.equal(ok.status, 200);
    assert.equal(repo.listProposals().some((p) => p.id === free.id), false);
  });

  it('exclusão em lote (journal do navegador) não apaga proposta com venda', async () => {
    const repo = createInMemoryRepository();
    const withSale = mkProposal(repo, 'Com venda lote');
    const free = mkProposal(repo, 'Sem venda lote');
    mkSale(repo, withSale.id, 'PV-TESTE-2');
    repo.reconcileClientState({ deletedProposalIds: [withSale.id, free.id] } as never);
    assert.ok(repo.listProposals().some((p) => p.id === withSale.id), 'com venda permanece');
    assert.equal(repo.listProposals().some((p) => p.id === free.id), false, 'sem venda e removida');
  });

  it('interface mostra a mensagem e desabilita a exclusão', () => {
    const src = readFileSync(path.join(process.cwd(), 'src/app/components/ErpGestaoClickTab.tsx'), 'utf8');
    assert.match(src, /findSalesForProposal\(prop, salesOrders\)/);
    // O DELETE passou a ser central (requestDelete), que trata o 409 PROPOSAL_HAS_SALE.
    const central = readFileSync(path.join(process.cwd(), 'src/app/lib/list-delete-sync.ts'), 'utf8');
    assert.match(central, /parseProposalHasSaleResponse\(json\)/);
    assert.match(src, /requestDelete\(`\/api\/erp\/proposals\//);
    assert.match(src, /setCannotDeleteText\(proposalHasSaleMessage/);
  });
});

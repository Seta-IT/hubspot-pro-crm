// Excluir (orçamento ou qualquer item do ERP) tira a linha da lista na hora; se falhar, a linha fica e o erro aparece.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ErpCommercialProposal } from '../src/db/types';
import {
  dropPendingProposal,
  removeProposalFromListPage,
  removeRowsById,
  requestDelete,
} from '../src/app/lib/list-delete-sync';
import {
  emptyProposalListCounts,
  reconcileProposalListPage,
  type ProposalListSnapshot,
} from '../src/app/lib/proposal-list-sync';

const src = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

function prop(id: string, updatedAt = '2026-12-01T10:00:00.000Z'): ErpCommercialProposal {
  return { id, code: id, title: id, budgetType: 'PRODUTOS', status: 'RASCUNHO', updatedAt, items: [] } as unknown as ErpCommercialProposal;
}
const snapshot = (rows: ErpCommercialProposal[]): ProposalListSnapshot => ({
  data: rows,
  total: rows.length,
  counts: { ...emptyProposalListCounts(), TODOS: rows.length },
});
const query = { status: 'TODOS', type: 'TODOS', search: '', offset: 0, pageSize: 50 };
const res = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status });

describe('requestDelete', () => {
  it('2xx confirma a exclusão', async () => {
    assert.deepEqual(await requestDelete('/x', 'falhou', res(200, { ok: true })), { ok: true });
  });
  it('409 em uso devolve o texto de uso e não confirma', async () => {
    const out = await requestDelete('/x', 'falhou', res(409, { code: 'RECORD_IN_USE', usageText: 'Usado em 2 contratos' }));
    assert.equal(out.ok, false);
    assert.equal(out.ok === false && out.kind, 'in_use');
    assert.equal(out.ok === false && out.message, 'Usado em 2 contratos');
  });
  it('409 PROPOSAL_HAS_SALE (proposta com venda) é recusado com o motivo', async () => {
    const out = await requestDelete('/x', 'falhou', res(409, { code: 'PROPOSAL_HAS_SALE', error: 'Proposta 4700 já tem venda.' }));
    assert.equal(out.ok, false);
    assert.equal(out.ok === false && out.kind, 'in_use');
    assert.equal(out.ok === false && out.message, 'Proposta 4700 já tem venda.');
  });
  it('erro do servidor mostra a mensagem do servidor, ou o texto padrão', async () => {
    const a = await requestDelete('/x', 'padrão', res(409, { error: 'Proposta já tem venda.' }));
    assert.equal(a.ok === false && a.message, 'Proposta já tem venda.');
    const b = await requestDelete('/x', 'padrão', res(500, {}));
    assert.equal(b.ok === false && b.message, 'padrão');
  });
  it('falha de rede não confirma e avisa que nada foi excluído', async () => {
    const out = await requestDelete('/x', 'padrão', async () => {
      throw new Error('offline');
    });
    assert.equal(out.ok, false);
    assert.match(out.ok === false ? out.message : '', /Nada foi excluído/);
  });
});

describe('a linha excluída sai de todas as cópias da lista', () => {
  it('removeRowsById tira em lote e mantém a referência quando nada muda', () => {
    const rows = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    assert.deepEqual(removeRowsById(rows, ['a', 'c']), [{ id: 'b' }]);
    assert.equal(removeRowsById(rows, ['z']), rows);
    assert.equal(removeRowsById(rows, []), rows);
  });

  it('removeProposalFromListPage tira a linha e ajusta total e contagem', () => {
    const page = snapshot([prop('p1'), prop('p2')]);
    const after = removeProposalFromListPage(page, 'p1')!;
    assert.deepEqual(after.data.map((r) => r.id), ['p2']);
    assert.equal(after.total, 1);
    assert.equal(after.counts.TODOS, 1);
    assert.equal(removeProposalFromListPage(page, 'nao-existe'), page);
    assert.equal(removeProposalFromListPage(null, 'p1'), null);
  });

  it('causa raiz: gravação pendente reinjeta a proposta excluída; sem a pendência ela não volta', () => {
    // Proposta salva nesta sessão: o GET ainda não a viu, então ela fica como pendência.
    const saved = prop('p1', '2026-12-01T12:00:00.000Z');
    const pending = [saved];
    // Depois de excluir, o servidor devolve a lista sem ela.
    const serverAfterDelete = snapshot([prop('p2')]);
    const bug = reconcileProposalListPage(serverAfterDelete, pending, query);
    assert.deepEqual(bug.page.data.map((r) => r.id), ['p1', 'p2'], 'sem tratar a pendência, a linha excluída volta');
    const fixed = reconcileProposalListPage(serverAfterDelete, dropPendingProposal(pending, 'p1'), query);
    assert.deepEqual(fixed.page.data.map((r) => r.id), ['p2']);
  });
});

describe('ligação nas telas', () => {
  const erp = src('src/app/components/ErpGestaoClickTab.tsx');

  it('onRefresh central recarrega as listagens atualizadas à mão (erpListOverrides)', () => {
    assert.match(erp, /onRefresh: onRefreshApp/);
    assert.match(erp, /const onRefresh = async \(\) => \{\s+await onRefreshApp\(\);/);
    assert.match(erp, /Object\.keys\(erpListOverridesRef\.current\)/);
  });

  it('todas as exclusões do ERP usam requestDelete e só tiram a linha depois do ok', () => {
    for (const re of [
      /requestDelete\(`\/api\/erp\/proposals\//,
      /requestDelete\(`\/api\/erp\/rental-contracts\//,
      /requestDelete\(`\/api\/erp\/invoices\//,
      /requestDelete\(`\/api\/erp\/records\/\$\{collection\}\//,
      /requestDelete\(`\/api\/erp\/catalog\//,
      /requestDelete\(`\/api\/companies\//,
    ]) assert.match(erp, re);
    assert.doesNotMatch(erp, /method: 'DELETE'/);
    assert.match(erp, /afterRecordsDeleted\('proposals', \[prop\.id\]\)/);
    assert.match(erp, /afterRecordsDeleted\('rentalContracts', \[ctr\.id\]\)/);
    assert.match(erp, /afterRecordsDeleted\('invoices', \[inv\.id\]\)/);
    assert.match(erp, /afterRecordsDeleted\('catalog', \[it\.id\]\)/);
  });

  it('o modal genérico só fecha se a exclusão deu certo', () => {
    assert.match(erp, /if \(deleted\) setGenericModal\(null\)/);
  });

  it('financeiro e NF-e (inclusive em lote) usam a mesma exclusão central', () => {
    const fin = src('src/app/components/ErpFinanceiroAndBanksView.tsx');
    assert.match(fin, /requestDelete\(`\/api\/erp\/financial\//);
    assert.match(fin, /onRowsDeleted\('financialEntries'/);
    const nfe = src('src/app/components/ProductNfeWorkspace.tsx');
    assert.doesNotMatch(nfe, /method: 'DELETE'/);
    assert.match(nfe, /deletedIds/);
    assert.match(nfe, /setSelected\(new Set\(failedIds\)\)/);
    assert.match(nfe, /onRowsDeleted\(deletedIds\)/);
  });
});

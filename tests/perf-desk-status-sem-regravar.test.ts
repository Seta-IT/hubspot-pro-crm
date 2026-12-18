// ============================================================================
// Perf 18/12/2026 — mudar status de chamado nao regrava o crm_state_v1 (~23 MB).
// Chamados vivem nas tabelas setadesk_*; antes cada PATCH regravava o documento inteiro
// (media de 7 s no Neon, em fila com as outras gravacoes) e a troca de status levava 20-30 s.
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createInMemoryRepository } from '../src/db/repository';
import { CrmApiRouter, TRUSTED_INTERNAL_CONTEXT, shouldSkipUnchangedStatePersist } from '../src/api/router';
import { kvPersistPayloadText } from '../src/db/postgres';
import type { CrmDatabaseState } from '../src/db/types';

function storeRouter() {
  const repo = createInMemoryRepository();
  const tickets = structuredClone(repo.getState().serviceTickets || []);
  let stored = kvPersistPayloadText(repo.getState(), false);
  const router = new CrmApiRouter(repo);
  const r = router as unknown as Record<string, unknown>;
  r.isSingletonRepo = true;
  r.stateStoreEnabled = () => true;
  // Sem Postgres do SetaDesk nos testes: os chamados entram junto com o documento carregado.
  r.loadStateFromStore = async () => ({ ...(JSON.parse(stored) as CrmDatabaseState), serviceTickets: structuredClone(tickets) });
  let writes = 0;
  r.writeStateToStore = async (s: CrmDatabaseState) => {
    writes++;
    stored = kvPersistPayloadText(s, false);
  };
  return { router, tickets, writes: () => writes };
}

describe('Perf 18/12: escrita de chamado so grava o estado se ele mudou', () => {
  it('rotas de escrita de chamado usam a impressao digital; leituras e outras rotas nao', () => {
    assert.equal(shouldSkipUnchangedStatePersist('PATCH', '/api/tickets/JSM-101'), true);
    assert.equal(shouldSkipUnchangedStatePersist('POST', '/api/tickets/JSM-101/comments'), true);
    assert.equal(shouldSkipUnchangedStatePersist('POST', '/api/tickets'), true);
    assert.equal(shouldSkipUnchangedStatePersist('DELETE', '/api/tickets/JSM-101'), true);
    assert.equal(shouldSkipUnchangedStatePersist('GET', '/api/tickets/JSM-101'), false);
    assert.equal(shouldSkipUnchangedStatePersist('PATCH', '/api/deals/d1'), false);
    assert.equal(shouldSkipUnchangedStatePersist('POST', '/api/ticketsx'), false);
    assert.equal(shouldSkipUnchangedStatePersist('POST', '/api/bootstrap'), true);
  });

  it('PATCH de status nao regrava o crm_state_v1', async () => {
    const { router, tickets, writes } = storeRouter();
    assert.ok(tickets.length > 0, 'seed tem chamados');
    const t = tickets[0];
    const next = t.status === 'IN_PROGRESS' ? 'WAITING_CUSTOMER' : 'IN_PROGRESS';
    const before = writes();
    const res = await router.dispatch({
      method: 'PATCH',
      path: `/api/tickets/${t.id}`,
      query: {},
      body: { status: next },
      context: TRUSTED_INTERNAL_CONTEXT,
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal((res.body as { data?: { status?: string } }).data?.status, next);
    assert.equal(writes(), before, 'estado igual ao do banco => nao grava');
  });
});

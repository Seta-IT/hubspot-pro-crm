// Chave mestra GC_PROPOSAL_EXPORT_ENABLED: desligada por padrão, nada sai para o GestãoClick.
import assert from 'node:assert/strict';
import test from 'node:test';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { CrmApiRouter } from '../src/api/router';
import { postOrPutGestaoClickOrcamento, gcProposalExportEnabled } from '../src/modules/erp/gestaoclick-orcamento-write';
import {
  drainDueProposalGcExports,
  flushProposalGcExportQueue,
  reprocessProposalGcExports,
  runProposalGcExport,
  setProposalGcExportAutoFlush,
  setProposalGcExportTransport,
  stampProposalGcExportQueue,
  type ProposalGcExportStore,
} from '../src/modules/erp/proposal-gc-export';
import { createInMemoryRepository } from './helpers/legacy-proposal-fixtures';

const FLAG = 'GC_PROPOSAL_EXPORT_ENABLED';

function withEnv<T>(env: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const saved: Record<string, string | undefined> = {};
  for (const k of Object.keys(env)) {
    saved[k] = process.env[k];
    if (env[k] === undefined) delete process.env[k];
    else process.env[k] = env[k];
  }
  return fn().finally(() => {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });
}

const CREDS = { GESTAOCLICK_ACCESS_TOKEN: 'tok-de-teste-a', GESTAOCLICK_SECRET_ACCESS_TOKEN: 'tok-de-teste-b' };

function storeFor(repo: ReturnType<typeof createInMemoryRepository>): ProposalGcExportStore {
  return {
    getProposal: (id) => repo.listProposals().find((p) => p.id === id) || null,
    listProposals: () => repo.listProposals(),
    lookupsFor: () => ({ clienteId: '77', catalog: [] }),
    recordProposalGcExport: (id, state, orcamentoId) => repo.recordProposalGcExport(id, state, orcamentoId),
  };
}

test('a flag só liga com 1 ou true; vazio, 0, false e qualquer outro valor ficam desligados', async () => {
  for (const [value, expected] of [
    [undefined, false], ['', false], ['0', false], ['false', false], ['no', false], ['yes', false], ['on', false],
    ['1', true], ['true', true], [' TRUE ', true],
  ] as const) {
    await withEnv({ [FLAG]: value }, async () => {
      assert.equal(gcProposalExportEnabled(), expected, `valor=${String(value)}`);
    });
  }
});

for (const value of [undefined, '0', 'false']) {
  test(`flag desligada (${String(value)}) mesmo com credenciais: não enfileira, não marca, não chama o GestãoClick, não repete`, async () => {
    await withEnv({ [FLAG]: value, ...CREDS }, async () => {
      let transportCalls = 0;
      let fetchCalls = 0;
      const originalFetch = globalThis.fetch;
      globalThis.fetch = (async () => {
        fetchCalls += 1;
        return new Response('{}', { status: 200 });
      }) as typeof fetch;
      setProposalGcExportAutoFlush(true);
      setProposalGcExportTransport(async () => {
        transportCalls += 1;
        return { ok: true, status: 201, id: '1', message: 'ok' };
      });
      try {
        const repo = createInMemoryRepository();
        const created = repo.createProposal({ title: 'Sem flag', companyName: 'C', companyId: 'comp-gc-77', status: 'RASCUNHO', items: [] } as never);
        assert.equal(created.gestaoClickExport, undefined, 'sem marcador PENDING');
        assert.equal(created.gestaoClickOrcamentoId, undefined);
        const updated = repo.updateProposal(created.id, { title: 'Sem flag 2' });
        assert.equal(updated?.gestaoClickExport, undefined);
        assert.equal(stampProposalGcExportQueue({ ...created } as never), 'unchanged');
        await flushProposalGcExportQueue();

        const store = storeFor(repo);
        assert.equal((await runProposalGcExport(store, created.id, { force: true })).action, 'SKIP');
        assert.equal(await drainDueProposalGcExports(store, 5), 0);
        assert.deepEqual(await reprocessProposalGcExports(store, { force: true }), []);

        const direct = await postOrPutGestaoClickOrcamento({ method: 'POST', path: '/orcamentos', body: { a: 1 } });
        assert.equal(direct.ok, false);
        assert.match(direct.message, /desligada/);
        assert.equal(transportCalls, 0, 'transporte nunca chamado');
        assert.equal(fetchCalls, 0, 'rede nunca chamada');
        assert.equal(repo.listProposals().some((p) => p.gestaoClickExport), false);
      } finally {
        globalThis.fetch = originalFetch;
        setProposalGcExportAutoFlush(null);
        setProposalGcExportTransport(null);
      }
    });
  });
}

for (const value of ['1', 'true']) {
  test(`flag ligada (${value}): enfileira ao salvar, chama o transporte e grava o id`, async () => {
    await withEnv({ [FLAG]: value, ...CREDS }, async () => {
      const calls: Array<{ method: string; path: string }> = [];
      setProposalGcExportAutoFlush(true);
      setProposalGcExportTransport(async (req) => {
        calls.push({ method: req.method, path: req.path });
        return { ok: true, status: 201, id: '88002', message: 'criado' };
      });
      try {
        const repo = createInMemoryRepository();
        const created = repo.createProposal({ title: 'Com flag', companyName: 'C', companyId: 'comp-gc-77', status: 'RASCUNHO', items: [] } as never);
        assert.equal(created.gestaoClickExport?.status, 'PENDING');
        await new Promise((r) => setImmediate(r));
        await flushProposalGcExportQueue();
        assert.equal(calls.length >= 1, true);
        assert.equal(calls[0].method, 'POST');
        assert.equal(calls[0].path, '/orcamentos');
        const saved = repo.listProposals().find((p) => p.id === created.id)!;
        assert.equal(saved.gestaoClickOrcamentoId, '88002');
        assert.equal(saved.gestaoClickExport?.status, 'SYNCED');
      } finally {
        setProposalGcExportAutoFlush(null);
        setProposalGcExportTransport(null);
      }
    });
  });
}

const HTTP = { _fromHttpBridge: '1' };
const sellerToken = signStiHubSessionToken({
  uid: 'usr-seta-03', email: 'marialuiza@setatelecom.com.br', name: 'Teste', roleId: 'VENDEDOR_SALES', scope: 'PROPRIOS',
  enabledModules: ['CRM', 'ERP', 'CHAMADOS'], moduleAccess: { crm: true, erp: true, chamados: true },
  mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR', iat: Date.now() - 1000, exp: Date.now() + 3_600_000,
} as Parameters<typeof signStiHubSessionToken>[0]);

test('journal do navegador não define gestaoClickOrcamentoId, gestaoClickExport nem gcSource (proposta nova ou existente)', async () => {
  const repo = createInMemoryRepository();
  const router = new CrmApiRouter(repo);
  const existing = repo.listProposals().find((p) => p.id === 'prop-fixture-004')!;
  const fut = new Date(Date.now() + 60_000).toISOString();
  const forged = {
    gestaoClickOrcamentoId: '777777',
    gestaoClickExport: { origin: 'STI_HUB', status: 'SYNCED', orcamentoId: '777777', attempts: 0, log: [] },
    gcSource: { id: '777777' },
  };
  const r = await router.dispatch({
    method: 'POST', path: '/api/state/reconcile', query: { ...HTTP, _sessionToken: sellerToken },
    body: { journal: { upsertedProposals: [
      { id: 'jn-forja-novo', code: 'PROP-JN-91', title: 'novo', sellerEmail: 'marialuiza@setatelecom.com.br', updatedAt: fut, ...forged },
      { ...existing, title: 'existente', updatedAt: fut, ...forged },
    ] } },
  });
  assert.equal(r.status, 200);
  for (const id of ['jn-forja-novo', 'prop-fixture-004']) {
    const p = repo.listProposals().find((x) => x.id === id);
    if (!p) continue;
    assert.notEqual(p.gestaoClickOrcamentoId, '777777', id);
    assert.equal(p.gestaoClickExport?.orcamentoId === '777777', false, id);
    assert.notEqual(p.gcSource?.id, '777777', id);
  }
});

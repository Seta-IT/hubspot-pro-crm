// ============================================================================
// Perf 18/12/2026 — "Carregando STI HUB ERP: Propostas, Locação & Contratos..." muito lento.
// A tela do ERP espera o /api/bootstrap. Tres mudancas:
//  - a lista completa de contatos (17 paginas) so comeca depois da carga inicial;
//  - aberturas do mesmo estado reaproveitam duplicados, Data Health e relatorio de IA;
//  - requisicoes lentas viram amostras no Postgres (rota, carga, gravacao) para medir producao.
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createInMemoryRepository } from '../src/db/repository';
import { CrmApiRouter, TRUSTED_INTERNAL_CONTEXT } from '../src/api/router';
import { kvPersistPayloadText } from '../src/db/postgres';
import { currentStateRequestContext } from '../src/db/state-request-context';
import { normalizePerfRoute, perfSampleMinMs, recordPerfSample, shouldRecordPerfSample } from '../src/db/perf-samples';
import type { CrmDatabaseState } from '../src/db/types';

function storeRouter(version: () => string | undefined) {
  const repo = createInMemoryRepository();
  let stored = kvPersistPayloadText(repo.getState(), false);
  const router = new CrmApiRouter(repo);
  const r = router as unknown as Record<string, unknown>;
  r.isSingletonRepo = true;
  r.stateStoreEnabled = () => true;
  r.loadStateFromStore = async () => {
    const v = version();
    const sctx = currentStateRequestContext();
    if (sctx && v) sctx.kvLoadedVersion = v;
    return JSON.parse(stored) as CrmDatabaseState;
  };
  r.writeStateToStore = async (s: CrmDatabaseState) => {
    stored = kvPersistPayloadText(s, false);
  };
  return { router };
}
const boot = (router: CrmApiRouter, extra: Record<string, unknown> = {}) =>
  router.dispatch({ method: 'POST', path: '/api/bootstrap', query: {}, body: { reconcileJournal: {}, ...extra }, context: TRUSTED_INTERNAL_CONTEXT });

function countInsights(router: CrmApiRouter): () => number {
  const svc = (router as unknown as { aiInsightsService: { generateInsights: (...a: unknown[]) => unknown } }).aiInsightsService;
  const orig = svc.generateInsights.bind(svc);
  let n = 0;
  svc.generateInsights = (...a: unknown[]) => {
    n++;
    return orig(...a);
  };
  return () => n;
}

describe('Perf 18/12: abertura reaproveita calculos derivados do mesmo estado', () => {
  it('mesma versao do estado: relatorio de IA calculado uma vez e resposta igual', async () => {
    let v = 'v1';
    const { router } = storeRouter(() => v);
    await boot(router); // 1a abertura pode gravar a normalizacao / aquecer o indice
    await new Promise((r) => setTimeout(r, 50));
    const calls = countInsights(router);
    const a = (await boot(router)).body as { data: any };
    const b = (await boot(router)).body as { data: any };
    assert.ok(calls() <= 1, `generateInsights chamado ${calls()}x`);
    assert.deepEqual(b.data.aiReport.revenueForecast, a.data.aiReport.revenueForecast);
    assert.equal(b.data.duplicates.totalDuplicates, a.data.duplicates.totalDuplicates);
    assert.equal(b.data.healthSummary.issuesTotal, a.data.healthSummary.issuesTotal);
    // Versao nova (alguem gravou) => recalcula.
    v = 'v2';
    const before = calls();
    await boot(router);
    assert.equal(calls(), before + 1);
  });

  it('sem versao conhecida, com pergunta para a IA ou com journal aplicado: recalcula sempre', async () => {
    const { router } = storeRouter(() => undefined);
    await boot(router);
    const calls = countInsights(router);
    await boot(router);
    await boot(router);
    assert.equal(calls(), 2);
    const { router: r2 } = storeRouter(() => 'v1');
    await boot(r2);
    const c2 = countInsights(r2);
    await boot(r2, { question: 'quais negocios estao em risco?' });
    await boot(r2, { question: 'quais negocios estao em risco?' });
    assert.equal(c2(), 2);
  });
});

describe('Perf 18/12: amostras de requisicoes lentas', () => {
  it('rota normalizada sem ids, limite padrao 400 ms e sem banco nao faz nada', () => {
    assert.equal(normalizePerfRoute('/api/deals/deal-hs-13819956863/timeline?x=1'), '/api/deals/:id/timeline');
    assert.equal(normalizePerfRoute('/api/bootstrap'), '/api/bootstrap');
    assert.equal(normalizePerfRoute('/api/erp/proposals/'), '/api/erp/proposals');
    const prev = process.env.PERF_SAMPLE_MIN_MS;
    delete process.env.PERF_SAMPLE_MIN_MS;
    try {
      assert.equal(perfSampleMinMs(), 400);
      assert.equal(shouldRecordPerfSample(399), false);
      assert.equal(shouldRecordPerfSample(400), true);
      process.env.PERF_SAMPLE_MIN_MS = '0';
      assert.equal(shouldRecordPerfSample(10_000), false, '0 desliga');
    } finally {
      if (prev === undefined) delete process.env.PERF_SAMPLE_MIN_MS;
      else process.env.PERF_SAMPLE_MIN_MS = prev;
    }
    assert.doesNotThrow(() => recordPerfSample(null, { method: 'GET', route: '/x', status: 200, totalMs: 5000 }));
  });

  it('falha do banco nunca derruba a requisicao', async () => {
    const pool = { query: async () => { throw new Error('down'); } } as unknown as Parameters<typeof recordPerfSample>[0];
    assert.doesNotThrow(() => recordPerfSample(pool, { method: 'GET', route: '/x', status: 200, totalMs: 5000 }));
    await new Promise((r) => setTimeout(r, 20));
  });
});

describe('Perf 18/12: contatos depois da carga inicial', () => {
  it('a lista completa de contatos espera o fim do /api/bootstrap', () => {
    const src = readFileSync('src/app/page.tsx', 'utf8');
    assert.match(src, /if \(loadingAll \|\| !contactsFullListNeeded \|\| contactsLoadedOnceRef\.current\) return;\s*void loadContactsInBackground\(\);/);
    assert.match(src, /\}, \[contactsFullListNeeded, activeModule, loadingAll\]\);/);
  });
});

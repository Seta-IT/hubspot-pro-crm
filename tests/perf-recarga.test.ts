// ============================================================================
// Perf 18/12/2026 — recarga da pagina ainda lenta (Marcelo).
// Medido com uma base do tamanho da de producao (~23 MB): o POST /api/bootstrap gastava ~2,3 s de CPU
// e devolvia ~20 MB. Dois desperdicios:
//  - impressao digital canonica do documento inteiro na carga (~0,4 s) e de novo na gravacao;
//  - dados repetidos que a tela nao usa: negocios copiados em cada etapa dos funis (~1,9 MB) e as
//    listas completas de negocios em risco / follow-ups do relatorio de IA (~3 MB).
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createInMemoryRepository } from '../src/db/repository';
import { CrmApiRouter, TRUSTED_INTERNAL_CONTEXT } from '../src/api/router';
import * as pg from '../src/db/postgres';
import { kvPersistPayloadText, kvStateJsonSnapshot, kvStateJsonUnchanged } from '../src/db/postgres';
import { BOOTSTRAP_AI_LIST_MAX, DEAL_EMBED_COMPANY_FIELDS, DEAL_EMBED_CONTACT_FIELDS, dealEmbedCompany, dealEmbedContact } from '../src/modules/bootstrap/lean-payload';
import type { CrmDatabaseState } from '../src/db/types';

/** Ordem de chaves do JSONB do Postgres: mais curta primeiro, depois bytes. */
function jsonbOrder(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(jsonbOrder);
  if (v && typeof v === 'object') {
    const keys = Object.keys(v as Record<string, unknown>).sort((a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0));
    const out: Record<string, unknown> = {};
    for (const k of keys) out[k] = jsonbOrder((v as Record<string, unknown>)[k]);
    return out;
  }
  return v;
}

function storeRouter() {
  const repo = createInMemoryRepository();
  let stored = kvPersistPayloadText(repo.getState(), false);
  const router = new CrmApiRouter(repo);
  const r = router as unknown as Record<string, unknown>;
  r.isSingletonRepo = true;
  r.stateStoreEnabled = () => true;
  // Como o Postgres devolve: chaves na ordem do JSONB, nao na ordem em que foram gravadas.
  r.loadStateFromStore = async () => jsonbOrder(JSON.parse(stored)) as CrmDatabaseState;
  let writes = 0;
  r.writeStateToStore = async (s: CrmDatabaseState) => {
    writes++;
    stored = kvPersistPayloadText(s, false);
  };
  return { router, writes: () => writes };
}
const boot = (router: CrmApiRouter) =>
  router.dispatch({ method: 'POST', path: '/api/bootstrap', query: {}, body: { reconcileJournal: {} }, context: TRUSTED_INTERNAL_CONTEXT });

describe('Perf 18/12: recarga sem impressao digital do documento inteiro', () => {
  it('abertura nao calcula a impressao canonica e, com o estado igual, nao regrava (chaves na ordem do JSONB)', async () => {
    const { router, writes } = storeRouter();
    await boot(router); // 1a abertura pode gravar a normalizacao
    const w1 = writes();
    const original = pg.kvPersistFingerprint;
    let fingerprints = 0;
    (pg as { kvPersistFingerprint: typeof original }).kvPersistFingerprint = ((...a: Parameters<typeof original>) => {
      fingerprints++;
      return original(...a);
    }) as typeof original;
    try {
      for (let i = 0; i < 3; i++) assert.equal((await boot(router)).status, 200);
    } finally {
      (pg as { kvPersistFingerprint: typeof original }).kvPersistFingerprint = original;
    }
    assert.equal(writes(), w1, 'nada mudou => nao grava');
    assert.equal(fingerprints, 0, 'sem impressao digital canonica do documento inteiro');
  });

  it('foto JSON: diferenca so de ordem de chaves nao conta como mudanca; valor diferente conta', () => {
    const s = createInMemoryRepository().getState();
    const base = kvStateJsonSnapshot(s, false);
    const reordered = jsonbOrder(structuredClone(s)) as CrmDatabaseState;
    assert.equal(kvStateJsonUnchanged(base, reordered, false), true);
    const changed = structuredClone(reordered);
    changed.deals[0].title = `${changed.deals[0].title} x`;
    assert.equal(kvStateJsonUnchanged(base, changed, false), false);
    const sameLen = structuredClone(s);
    sameLen.deals[0].value = sameLen.deals[0].value === 1 ? 2 : 1; // pode manter o tamanho
    if (String(s.deals[0].value).length === 1) assert.equal(kvStateJsonUnchanged(base, sameLen, false), false);
  });
});

describe('Perf 18/12: bootstrap sem dados repetidos que a tela nao usa', () => {
  it('etapas dos funis levam contagens e valores, sem a copia dos negocios', async () => {
    const { router } = storeRouter();
    const res = await boot(router);
    const data = (res.body as { data: any }).data;
    assert.ok(data.pipelines.length > 0);
    for (const p of data.pipelines) {
      for (const s of p.stages) {
        assert.equal('deals' in s, false, `${p.id}/${s.id} sem deals`);
        assert.equal(typeof s.dealsCount, 'number');
        assert.equal(typeof s.totalValue, 'number');
      }
    }
    const total = data.pipelines.reduce((n: number, p: any) => n + p.stages.reduce((m: number, s: any) => m + s.dealsCount, 0), 0);
    assert.ok(total > 0, 'contagens continuam');
    assert.ok(Array.isArray(data.deals) && data.deals.length > 0, 'lista de negocios continua');
  });

  it('relatorio de IA: negocios em risco e follow-ups limitados, com o total', async () => {
    const { router } = storeRouter();
    const data = ((await boot(router)).body as { data: any }).data;
    assert.ok(data.aiReport.atRiskDeals.length <= BOOTSTRAP_AI_LIST_MAX);
    assert.ok(data.aiReport.priorityFollowUps.length <= BOOTSTRAP_AI_LIST_MAX);
    assert.equal(typeof data.aiReport.atRiskDealsTotal, 'number');
    assert.equal(typeof data.aiReport.priorityFollowUpsTotal, 'number');
    assert.ok(data.aiReport.atRiskDealsTotal >= data.aiReport.atRiskDeals.length);
    assert.ok(data.aiReport.revenueForecast, 'resumo usado pela tela continua');
  });

  it('GET /api/pipelines continua trazendo os negocios de cada etapa', async () => {
    const { router } = storeRouter();
    const res = await router.dispatch({ method: 'GET', path: '/api/pipelines', query: {}, context: TRUSTED_INTERNAL_CONTEXT });
    assert.equal(res.status, 200);
    const pipes = (res.body as { data: any[] }).data;
    assert.ok(pipes.some((p) => p.stages.some((s: any) => Array.isArray(s.deals))));
  });
});

describe('Perf 18/12: negocios do bootstrap com contato e empresa enxutos', () => {
  it('leva so os campos que a tela usa; o cadastro completo segue na lista de empresas', async () => {
    const { router } = storeRouter();
    const data = ((await boot(router)).body as { data: any }).data;
    const withCompany = data.deals.filter((d: any) => d.company);
    const withContact = data.deals.filter((d: any) => d.contact);
    assert.ok(withCompany.length > 0 && withContact.length > 0, 'seed tem negocios com empresa e contato');
    for (const d of withCompany) {
      assert.ok(Object.keys(d.company).every((k) => (DEAL_EMBED_COMPANY_FIELDS as readonly string[]).includes(k)), Object.keys(d.company).join(','));
      assert.equal(d.company.id, d.companyId);
      assert.equal(typeof d.company.name, 'string');
      assert.equal('customProperties' in d.company, false);
      const full = data.companies.find((c: any) => c.id === d.companyId);
      assert.ok(full, 'empresa completa continua na lista');
    }
    for (const d of withContact) {
      assert.ok(Object.keys(d.contact).every((k) => (DEAL_EMBED_CONTACT_FIELDS as readonly string[]).includes(k)));
      assert.equal(d.contact.id, d.contactId);
      assert.equal(typeof d.contact.firstName, 'string');
      assert.ok('email' in d.contact);
    }
  });

  it('negocio sem contato/empresa continua com null', () => {
    assert.equal(dealEmbedContact(null), null);
    assert.equal(dealEmbedCompany(undefined), null);
    assert.deepEqual(dealEmbedCompany({ id: 'c1', name: 'X', cnpj: '1', customProperties: { a: 1 } } as any), { id: 'c1', name: 'X', cnpj: '1' });
  });
});

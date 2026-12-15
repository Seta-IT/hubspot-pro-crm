// Duplicadas sob demanda (perf 15/12/2026): detecção de empresas rápida idêntica à original,
// resultado guardado com recálculo incremental idêntico ao recálculo completo, e bootstrap sem detecção.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createInMemoryRepository } from '../src/db/repository';
import { CrmApiRouter, TRUSTED_INTERNAL_CONTEXT } from '../src/api/router';
import {
  detectDuplicateCompanies,
  detectDuplicateCompaniesNaive,
  detectDuplicateContacts,
} from '../src/modules/data-health/deduplication';
import { DuplicatesStore } from '../src/modules/data-health/duplicates-store';
import { Company, Contact, Deal, TimelineEvent } from '../src/db/types';

const NOW = '2026-12-15T12:00:00.000Z';

function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

const WORDS = ['foxconn', 'tecnologia', 'solucoes', 'comercio', 'industria', 'servicos', 'brasil', 'alfa', 'beta', 'gama', 'delta', 'sistemas', 'engenharia', 'logistica', 'sika', 'stia', 'tv', 'tuve', 'otima', 'tim', 'foxcon', 'mcl', 'clm'];
const SUF = ['', ' Ltda', ' S.A.', ' ME', ' Eireli'];

function company(i: number, r: () => number, over: Partial<Company> = {}): Company {
  const n = 1 + Math.floor(r() * 3);
  const parts: string[] = [];
  for (let k = 0; k < n; k++) parts.push(WORDS[Math.floor(r() * WORDS.length)]);
  const cnpjRoll = r();
  return {
    id: `comp-perf-${i}`,
    name: parts.join(' ') + SUF[Math.floor(r() * SUF.length)],
    domain: r() < 0.5 ? `${parts[0]}-${Math.floor(r() * 12)}.com.br` : null,
    cnpj: cnpjRoll < 0.35 ? `${String(10000000 + Math.floor(r() * 40)).slice(0, 8)}0001${String(10 + Math.floor(r() * 80))}` : null,
    industry: null,
    size: null,
    annualRevenue: null,
    city: null,
    state: null,
    country: null,
    completenessScore: Math.floor(r() * 100),
    isTargetAccount: false,
    icpTier: null,
    ownerName: 'Teste',
    enrichedAt: null,
    enrichmentSource: null,
    customProperties: {},
    lastActivityAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  } as Company;
}

function contact(i: number, r: () => number, companies: Company[], over: Partial<Contact> = {}): Contact {
  const first = ['Ana', 'Bruno', 'Carla', 'Diego', 'Eva', 'Marina'][Math.floor(r() * 6)];
  const last = ['Silva', 'Souza', 'Costa', 'Lima', 'Alves'][Math.floor(r() * 5)];
  return {
    id: `cont-perf-${i}`,
    email: `${first}.${last}${Math.floor(r() * 30)}@${['empresa.com.br', 'gmail.com', 'alfa.com.br', 'beta.com'][Math.floor(r() * 4)]}`.toLowerCase(),
    firstName: first,
    lastName: r() < 0.1 ? `${last}s` : last,
    phone: r() < 0.5 ? `119${String(Math.floor(r() * 1e8)).padStart(8, '0')}` : null,
    normalizedPhone: null,
    jobTitle: null,
    lifecycleStage: 'LEAD',
    leadStatus: 'NEW',
    leadScore: 0,
    completenessScore: Math.floor(r() * 100),
    isValidEmail: true,
    isValidPhone: false,
    ownerId: 'owner-1',
    ownerName: 'Teste',
    companyId: r() < 0.6 ? companies[Math.floor(r() * companies.length)].id : null,
    enrichedAt: null,
    enrichmentSource: null,
    nextBestAction: null,
    customProperties: {},
    lastActivityAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  } as Contact;
}

function dataset(seed: number, nComp: number, nCont: number) {
  const r = rng(seed);
  const companies = Array.from({ length: nComp }, (_, i) => company(i, r));
  // alguns nomes vazios e CNPJs iguais
  if (nComp > 10) {
    companies[3] = { ...companies[3], name: '' };
    companies[4] = { ...companies[4], name: '   ' };
    companies[6] = { ...companies[6], cnpj: companies[5].cnpj };
  }
  const contacts = Array.from({ length: nCont }, (_, i) => contact(i, r, companies));
  const deals = Array.from({ length: Math.floor(nCont / 3) }, (_, i) => ({
    id: `deal-perf-${i}`,
    contactId: contacts[Math.floor(r() * contacts.length)].id,
    companyId: companies[Math.floor(r() * companies.length)].id,
  })) as unknown as Deal[];
  const timeline = Array.from({ length: Math.floor(nCont / 4) }, (_, i) => ({
    id: `tl-perf-${i}`,
    contactId: contacts[Math.floor(r() * contacts.length)].id,
    companyId: companies[Math.floor(r() * companies.length)].id,
    createdAt: NOW,
  })) as unknown as TimelineEvent[];
  return { companies, contacts, deals, timeline };
}

const full = (d: ReturnType<typeof dataset>) => ({
  contactDuplicates: detectDuplicateContacts(d.contacts, d.deals, d.timeline),
  companyDuplicates: detectDuplicateCompanies(d.companies, d.contacts, d.deals, d.timeline),
});

describe('Duplicadas sob demanda (perf 15/12/2026)', () => {
  it('detecção rápida de empresas = versão original (mesmos pares, ordem, motivos e planos)', () => {
    for (const seed of [1, 2, 3, 7, 11]) {
      const d = dataset(seed, 160, 200);
      const fast = detectDuplicateCompanies(d.companies, d.contacts, d.deals, d.timeline);
      const naive = detectDuplicateCompaniesNaive(d.companies, d.contacts, d.deals, d.timeline);
      assert.ok(naive.length > 0, 'fixture precisa ter duplicadas (seed ' + seed + ')');
      assert.deepEqual(fast, naive, 'seed ' + seed);
    }
  });

  it('resultado guardado e recálculo incremental = recálculo completo após edições, inclusões, exclusões e reordenação', () => {
    const store = new DuplicatesStore();
    let d = dataset(5, 140, 220);
    assert.deepEqual(store.get('t', d), full(d));
    assert.deepEqual(store.get('t', d), full(d)); // acerto do cache
    const steps: Array<(x: typeof d) => typeof d> = [
      (x) => ({ ...x, contacts: x.contacts.map((c, i) => (i === 9 ? { ...c, email: x.contacts[10].email } : c)) }),
      (x) => ({ ...x, companies: x.companies.map((c, i) => (i === 12 ? { ...c, name: x.companies[13].name } : c)) }),
      (x) => ({ ...x, companies: x.companies.map((c, i) => (i === 20 ? { ...c, cnpj: null } : c)) }),
      (x) => ({ ...x, deals: x.deals.map((dl, i) => (i === 2 ? { ...dl, contactId: x.contacts[1].id } : dl)) }),
      (x) => ({ ...x, timeline: x.timeline.slice(1) }),
      (x) => ({ ...x, contacts: x.contacts.filter((_, i) => i !== 4) }),
      (x) => ({ ...x, companies: [...x.companies, { ...x.companies[2], id: 'comp-perf-novo' }] }),
      (x) => ({ ...x, contacts: [...x.contacts].reverse() }),
      (x) => ({ ...x, companies: x.companies.map((c, i) => (i % 3 === 0 ? { ...c, name: c.name + ' grupo' } : c)) }),
    ];
    steps.forEach((f, k) => {
      d = f(d);
      assert.deepEqual(store.get('t', d), full(d), 'passo ' + k);
    });
    assert.ok(store.stats.incrementalContactRuns + store.stats.incrementalCompanyRuns > 0, 'houve recálculo incremental');
  });

  it('bootstrap não roda a detecção: devolve pendente sem resultado guardado e o guardado quando vale', async () => {
    const d = dataset(9, 60, 90);
    const base = createInMemoryRepository();
    const state = (base as any).getState();
    const repo = createInMemoryRepository({ ...state, companies: d.companies, contacts: d.contacts, deals: d.deals, timelineEvents: d.timeline });
    const router = new CrmApiRouter(repo);
    const boot = async () => (await router.dispatch({ context: TRUSTED_INTERNAL_CONTEXT, method: 'GET', path: '/api/bootstrap' } as any)).body as any;
    const expected = full({ companies: repo.listCompanies(), contacts: repo.listContacts(), deals: repo.listDeals(), timeline: repo.listTimelineEvents() });
    const b1 = await boot();
    assert.equal(b1.data.duplicates.deferred, true);
    assert.equal(b1.data.duplicates.pending, true);
    assert.equal(b1.data.duplicates.totalDuplicates, null);
    assert.equal(b1.data.healthSummary.duplicatesPending, true);
    const sum = (await router.dispatch({ context: TRUSTED_INTERNAL_CONTEXT, method: 'GET', path: '/api/data-health/summary' } as any)).body as any;
    assert.equal(sum.data.duplicatesPending, undefined);
    assert.equal(sum.data.counts.duplicateContactsCount, expected.contactDuplicates.length);
    assert.equal(sum.data.counts.duplicateCompaniesCount, expected.companyDuplicates.length);
    const b2 = await boot();
    assert.equal(b2.data.duplicates.pending, undefined);
    assert.equal(b2.data.duplicates.contactDuplicatesTotal, expected.contactDuplicates.length);
    assert.equal(b2.data.duplicates.companyDuplicatesTotal, expected.companyDuplicates.length);
    assert.equal(b2.data.healthSummary.duplicatesPending, undefined);
    assert.equal(b2.data.healthSummary.globalHealthScore, sum.data.globalHealthScore);
    assert.deepEqual(b2.data.healthSummary.counts, sum.data.counts);
    const dup = (await router.dispatch({ context: TRUSTED_INTERNAL_CONTEXT, method: 'GET', path: '/api/data-health/duplicates?limit=500' } as any)).body as any;
    assert.equal(dup.data.totalDuplicates, expected.contactDuplicates.length + expected.companyDuplicates.length);
  });
});

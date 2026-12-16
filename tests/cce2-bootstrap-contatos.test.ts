// CCE-2 (14/12/2026): bootstrap sem contatos, /api/contacts paginado sem empresa embutida,
// rota antiga de migração HubSpot travada e busca de duplicados indexada (regras de CNPJ mantidas).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createInMemoryRepository } from '../src/db/repository';
import { CrmApiRouter, TRUSTED_INTERNAL_CONTEXT } from '../src/api/router';
import {
  detectDuplicateCompanies,
  detectDuplicateContacts,
} from '../src/modules/data-health/deduplication';
import { Company, Contact } from '../src/db/types';

const NOW = '2026-12-14T12:00:00.000Z';

function contact(i: number, over: Partial<Contact> = {}): Contact {
  return {
    id: `cont-cce2-${i}`,
    email: `pessoa${i}@empresa${i % 7}.com.br`,
    firstName: `Pessoa${i}`,
    lastName: `Sobrenome${i}`,
    phone: null,
    normalizedPhone: null,
    jobTitle: null,
    lifecycleStage: i % 2 ? 'LEAD' : 'CUSTOMER',
    leadStatus: 'NEW',
    leadScore: (i * 7) % 100,
    completenessScore: 50,
    isValidEmail: true,
    isValidPhone: false,
    ownerId: 'owner-marcello',
    ownerName: 'Marcelo Lopes Mira',
    companyId: null,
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

function company(i: number, over: Partial<Company> = {}): Company {
  return {
    id: `comp-cce2-${i}`,
    name: `Empresa CCE2 ${i}`,
    domain: `empresa-cce2-${i}.com.br`,
    cnpj: null,
    industry: null,
    size: null,
    annualRevenue: null,
    city: null,
    state: null,
    country: null,
    completenessScore: 50,
    isTargetAccount: false,
    icpTier: null,
    ownerName: 'Marcelo Lopes Mira',
    enrichedAt: null,
    enrichmentSource: null,
    customProperties: {},
    lastActivityAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  } as Company;
}

function setup(nContacts = 120) {
  const base = createInMemoryRepository();
  const state = (base as any).getState();
  const comp = company(1, { name: 'Alfa Tecnologia Ltda', domain: 'alfa-tec.com.br', cnpj: '11.222.333/0001-81' });
  const contacts = Array.from({ length: nContacts }, (_, i) =>
    contact(i, i % 3 === 0 ? { companyId: comp.id } : {})
  );
  const repo = createInMemoryRepository({ ...state, companies: [...state.companies, comp], contacts: [...state.contacts, ...contacts] });
  return { repo, router: new CrmApiRouter(repo), comp };
}

const get = (router: CrmApiRouter, path: string) =>
  router.dispatch({ context: TRUSTED_INTERNAL_CONTEXT, method: 'GET', path } as any);

describe('CCE-2: bootstrap sem contatos e /api/contacts paginado', () => {
  it('bootstrap não traz contatos nem pares duplicados, mas informa os totais', async () => {
    const { router, repo } = setup();
    const res = await router.dispatch({ context: TRUSTED_INTERNAL_CONTEXT, method: 'GET', path: '/api/bootstrap' } as any);
    assert.equal(res.status, 200);
    const d = (res.body as any).data;
    assert.deepEqual(d.contacts, []);
    assert.equal(d.contactsIncluded, false);
    assert.equal(d.contactsTotal, repo.listContacts().length);
    assert.deepEqual(d.duplicates.contactDuplicates, []);
    assert.deepEqual(d.duplicates.companyDuplicates, []);
    assert.equal(d.duplicates.deferred, true);
    assert.ok(Array.isArray(d.companies) && d.companies.length > 0);
  });

  it('GET /api/contacts pagina (limit/offset), devolve total e não embute a empresa', async () => {
    const { router, repo, comp } = setup();
    const total = repo.listContacts().length;
    const p1 = await get(router, '/api/contacts?limit=50&offset=0');
    const p2 = await get(router, '/api/contacts?limit=50&offset=50');
    assert.equal(p1.status, 200);
    const b1 = p1.body as any;
    const b2 = p2.body as any;
    assert.equal(b1.total, total);
    assert.equal(b1.data.length, 50);
    assert.equal(b1.limit, 50);
    assert.equal(b2.offset, 50);
    const ids = new Set([...b1.data, ...b2.data].map((c: any) => c.id));
    assert.equal(ids.size, 100);
    for (const c of [...b1.data, ...b2.data]) assert.equal('company' in c, false);
    assert.ok([...b1.data, ...b2.data].some((c: any) => c.companyId === comp.id));
    const last = (await get(router, `/api/contacts?limit=50&offset=${Math.floor((total - 1) / 50) * 50}`)).body as any;
    assert.equal(last.data.length, total - Math.floor((total - 1) / 50) * 50);
  });

  it('GET /api/contacts filtra no servidor por empresa, etapa, busca, buying role e segmento', async () => {
    const { router, repo, comp } = setup();
    const byCompany = (await get(router, `/api/contacts?companyId=${comp.id}&limit=500`)).body as any;
    assert.equal(byCompany.total, repo.listContacts({ companyId: comp.id }).length);
    assert.ok(byCompany.data.every((c: any) => c.companyId === comp.id));
    const leads = (await get(router, '/api/contacts?lifecycleStage=LEAD&limit=500')).body as any;
    assert.ok(leads.data.every((c: any) => c.lifecycleStage === 'LEAD'));
    const search = (await get(router, '/api/contacts?search=pessoa5&limit=500')).body as any;
    assert.ok(search.total >= 1 && search.data.every((c: any) => /pessoa5/i.test(`${c.firstName}`)));
    const marcelo = (await get(router, '/api/contacts?segment=MARCELO&limit=500')).body as any;
    const evelyn = (await get(router, '/api/contacts?segment=EVELYN&limit=500')).body as any;
    assert.ok(marcelo.total >= 120);
    assert.equal(evelyn.total, 2); // 2 contatos da Evelyn no seed
    const sorted = (await get(router, '/api/contacts?sort=name_asc&limit=5')).body as any;
    assert.equal(sorted.data.length, 5);
  });

  it('GET /api/data-health/duplicates aceita paginação dos pares', async () => {
    const { repo } = setup(10);
    const st = (repo as any).getState();
    const dupRepo = createInMemoryRepository({ ...st, contacts: [...st.contacts, contact(999, { email: st.contacts[0].email })] });
    const r = new CrmApiRouter(dupRepo);
    const all = ((await get(r, '/api/data-health/duplicates')).body as any).data;
    assert.ok(all.contactDuplicates.length >= 1);
    const page = ((await get(r, '/api/data-health/duplicates?limit=1&offset=0')).body as any).data;
    assert.equal(page.contactDuplicates.length, 1);
    assert.equal(page.contactDuplicatesTotal, all.contactDuplicates.length);
  });
});

describe('CCE-2: rota antiga POST /api/migration/hubspot travada', () => {
  it('responde 410 para POST/GET/PUT e não altera empresas, contatos nem negócios', async () => {
    const { repo, router } = setup(5);
    const snap = () => JSON.stringify((repo as any).getState());
    const before = snap();
    for (const method of ['POST', 'GET', 'PUT', 'DELETE']) {
      const res = await router.dispatch({ context: TRUSTED_INTERNAL_CONTEXT, method, path: '/api/migration/hubspot', body: {} } as any);
      assert.equal(res.status, 410, method);
    }
    const withData = await router.dispatch({
      context: TRUSTED_INTERNAL_CONTEXT,
      method: 'POST',
      path: '/api/migration/hubspot',
      body: { companies: [{ properties: { name: 'Invasora', domain: 'invasora.com', cnpj: '00.000.000/0001-91' } }] },
    } as any);
    assert.equal(withData.status, 410);
    assert.equal(snap(), before);
  });
});

describe('CCE-2: busca de duplicados indexada mantém as regras', () => {
  it('contatos: acha e-mail idêntico (maiúsculas), telefone igual e nome parecido na mesma empresa', () => {
    const cs = [
      contact(1, { email: 'Ana.Silva@Exemplo.com.br' }),
      contact(2, { email: 'ana.silva@exemplo.com.br' }),
      contact(3, { email: 'x1@a.com.br', phone: '(11) 98888-7777', firstName: 'Bruno', lastName: 'Costa' }),
      contact(4, { email: 'x2@b.com.br', phone: '11988887777', firstName: 'Bruno', lastName: 'Costa' }),
      contact(5, { email: 'c1@c.com.br', firstName: 'Carla', lastName: 'Mendes', companyId: 'comp-x' }),
      contact(6, { email: 'c2outro@d.com.br', firstName: 'Carla', lastName: 'Mendes', companyId: 'comp-x' }),
      contact(7, { email: 'unico@z.com.br', firstName: 'Zeca', lastName: 'Único' }),
    ];
    const pairs = detectDuplicateContacts(cs);
    const has = (a: string, b: string) =>
      pairs.some((p) => [p.primary.id, p.duplicate.id].sort().join('|') === [a, b].sort().join('|'));
    assert.ok(has('cont-cce2-1', 'cont-cce2-2'));
    assert.ok(has('cont-cce2-3', 'cont-cce2-4'));
    assert.ok(has('cont-cce2-5', 'cont-cce2-6'));
    assert.ok(!pairs.some((p) => p.primary.id === 'cont-cce2-7' || p.duplicate.id === 'cont-cce2-7'));
  });

  it('empresas: mesmo CNPJ é duplicado mesclável; CNPJs diferentes nunca viram par, mesmo com mesmo domínio/nome', () => {
    const ks = [
      company(1, { name: 'Beta Serviços Ltda', domain: 'beta.com.br', cnpj: '11.222.333/0001-81' }),
      company(2, { name: 'Beta Servicos', domain: 'beta.com.br', cnpj: '11222333000181' }),
      company(3, { name: 'Beta Serviços Ltda', domain: 'beta.com.br', cnpj: '45.723.174/0001-10' }),
      company(4, { name: 'Gama Filial', domain: 'gama.com.br', cnpj: null }),
      company(5, { name: 'Gama Filial', domain: 'gama.com.br', cnpj: null }),
    ];
    const pairs = detectDuplicateCompanies(ks);
    const find = (a: string, b: string) =>
      pairs.find((p) => [p.primary.id, p.duplicate.id].sort().join('|') === [a, b].sort().join('|'));
    const same = find('comp-cce2-1', 'comp-cce2-2');
    assert.ok(same && !same.mergeBlocked);
    assert.equal(find('comp-cce2-1', 'comp-cce2-3'), undefined);
    assert.equal(find('comp-cce2-2', 'comp-cce2-3'), undefined);
    const noCnpj = find('comp-cce2-4', 'comp-cce2-5');
    assert.ok(noCnpj && noCnpj.mergeBlocked && noCnpj.mergeBlockedCode === 'MISSING_CNPJ_MERGE_BLOCKED');
  });

  it('merge manual de empresas com CNPJs diferentes continua bloqueado (422) e nada muda', async () => {
    const { repo } = setup(1);
    const st = (repo as any).getState();
    const a = company(10, { name: 'Delta Matriz', domain: 'delta.com.br', cnpj: '11.222.333/0001-81' });
    const b = company(11, { name: 'Delta Filial', domain: 'delta.com.br', cnpj: '45.723.174/0001-10' });
    const r2 = createInMemoryRepository({ ...st, companies: [...st.companies, a, b] });
    const router = new CrmApiRouter(r2);
    const res = await router.dispatch({ context: TRUSTED_INTERNAL_CONTEXT, method: 'POST', path: '/api/companies/merge', body: { primaryId: a.id, duplicateId: b.id } } as any);
    assert.equal(res.status, 422);
    assert.equal((res.body as any).code, 'CONFLICTING_CNPJ_MERGE_BLOCKED');
    assert.ok(r2.getCompanyById(a.id) && r2.getCompanyById(b.id));
  });

  it('desempenho: 8 mil contatos são analisados em poucos segundos', () => {
    const cs = Array.from({ length: 8000 }, (_, i) => contact(i, { companyId: `comp-${i % 1500}`, email: `pessoa${i}@empresa${i % 1500}.com.br` }));
    const t = Date.now();
    detectDuplicateContacts(cs);
    assert.ok(Date.now() - t < 20000, `levou ${Date.now() - t} ms`);
  });
});

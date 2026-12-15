// Item 1 da auditoria (Marcéllo, 15/12/2026): detecção de duplicados em segundo plano, recalculando
// só o que mudou. O índice precisa dar exatamente o mesmo resultado da detecção completa.
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { createInMemoryRepository } from '../src/db/repository';
import { CrmApiRouter } from '../src/api/router';
import type { Company, Contact, Deal, TimelineEvent } from '../src/db/types';
import { detectDuplicateCompanies, detectDuplicateContacts } from '../src/modules/data-health/deduplication';
import { DuplicatesIndex } from '../src/modules/data-health/duplicates-index';

function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}
const WORDS = ['Seta', 'Telecom', 'Alfa', 'Beta', 'Comércio', 'Serviços', 'Verde', 'Grupo', 'São', 'Paulo', 'Tech', 'Data', 'Net', 'Ltda', 'S.A.', 'ME', 'Brasil'];
const FIRST = ['Ana', 'Bruno', 'Carla', 'Diego', 'Marina', 'Rafael', 'Rafaela', 'Joao', 'João'];
const LAST = ['Silva', 'Souza', 'Costa', 'Santos', 'Lima', 'Lima ', 'Rocha'];
function cnpjFrom(n: number) {
  return String(n).padStart(14, '0').replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
}
function base(nComp: number, nCont: number, seed: number) {
  const r = rng(seed);
  const pick = <T,>(a: T[]) => a[Math.floor(r() * a.length)];
  const companies: Company[] = [];
  for (let i = 0; i < nComp; i++) {
    let name = Array.from({ length: 1 + Math.floor(r() * 3) }, () => pick(WORDS)).join(' ');
    if (r() < 0.3) name += ' ' + Math.floor(r() * 20);
    companies.push({
      id: 'c' + i,
      name: r() < 0.03 ? '' : name,
      cnpj: r() < 0.6 ? null : cnpjFrom((10000000 + Math.floor(r() * (nComp / 3))) * 1000000 + Math.floor(r() * 3) * 100 + 1),
      domain: r() < 0.4 ? 'empresa' + Math.floor(r() * (nComp / 4)) + '.com.br' : null,
      completenessScore: Math.floor(r() * 4) * 25,
      updatedAt: '2026-12-0' + (1 + Math.floor(r() * 9)) + 'T00:00:00.000Z',
      createdAt: '2026-11-01T00:00:00.000Z',
      customProperties: {},
    } as unknown as Company);
  }
  const contacts: Contact[] = [];
  for (let i = 0; i < nCont; i++) {
    const f = pick(FIRST);
    const l = pick(LAST);
    const dom = r() < 0.2 ? 'gmail.com' : 'empresa' + Math.floor(r() * (nComp / 4)) + '.com.br';
    contacts.push({
      id: 'k' + i,
      firstName: f,
      lastName: l,
      email: r() < 0.1 ? '' : (f + '.' + l).toLowerCase().replace(/\s/g, '') + (r() < 0.5 ? '' : Math.floor(r() * 5)) + '@' + dom,
      phone: r() < 0.3 ? '+55 11 9' + String(1000 + Math.floor(r() * 40)).padStart(4, '0') + '-0000' : null,
      companyId: r() < 0.7 ? 'c' + Math.floor(r() * nComp) : null,
      ownerId: r() < 0.5 ? 'o1' : 'o2',
      completenessScore: Math.floor(r() * 4) * 25,
      updatedAt: '2026-12-0' + (1 + Math.floor(r() * 9)) + 'T00:00:00.000Z',
      createdAt: '2026-11-01T00:00:00.000Z',
      customProperties: {},
    } as unknown as Contact);
  }
  const deals = Array.from({ length: Math.floor(nCont / 4) }, (_, i) => ({ id: 'd' + i, companyId: 'c' + Math.floor(r() * nComp), contactId: 'k' + Math.floor(r() * nCont), value: 1000 }) as unknown as Deal);
  const timeline = Array.from({ length: nCont }, (_, i) => ({ id: 't' + i, contactId: 'k' + Math.floor(r() * nCont), companyId: r() < 0.5 ? 'c' + Math.floor(r() * nComp) : null, createdAt: 'x' }) as unknown as TimelineEvent);
  return { companies, contacts, deals, timeline };
}

function check(idx: DuplicatesIndex, b: ReturnType<typeof base>, label: string) {
  assert.ok(idx.trySyncFresh(b.contacts, b.companies), label + ': sync');
  const got = idx.read(b.contacts, b.companies, b.deals, b.timeline)!;
  assert.deepEqual(got.companyDuplicates, detectDuplicateCompanies(b.companies, b.contacts, b.deals, b.timeline), label + ': empresas');
  assert.deepEqual(got.contactDuplicates, detectDuplicateContacts(b.contacts, b.deals, b.timeline), label + ': contatos');
  return got;
}

const ORIGINAL_SYNC_MAX = DuplicatesIndex.SYNC_BUILD_MAX_RECORDS;
afterEach(() => {
  DuplicatesIndex.SYNC_BUILD_MAX_RECORDS = ORIGINAL_SYNC_MAX;
});

describe('Índice incremental de duplicados = detecção completa', () => {
  it('carga inicial: mesmo resultado em bases variadas', () => {
    for (const [nc, nk, seed] of [[60, 120, 1], [300, 600, 7], [500, 900, 42]] as Array<[number, number, number]>) {
      const b = base(nc, nk, seed);
      const got = check(new DuplicatesIndex(), b, 'n=' + nc);
      assert.ok(got.companyDuplicates.length > 5 && got.contactDuplicates.length > 5, 'a base precisa gerar pares');
    }
  });

  it('depois de editar, criar e apagar registros, recalcula só o que mudou e continua igual', () => {
    const b = base(400, 700, 3);
    const idx = new DuplicatesIndex();
    check(idx, b, 'inicial');
    const r = rng(99);
    for (let round = 0; round < 12; round++) {
      const c = b.companies[Math.floor(r() * b.companies.length)];
      (c as { name: string }).name = round % 3 === 0 ? b.companies[0].name : c.name + ' Ltda';
      if (round % 4 === 1) (c as { cnpj: string | null }).cnpj = b.companies[5].cnpj;
      if (round % 4 === 2) (c as { domain: string | null }).domain = 'empresa1.com.br';
      const k = b.contacts[Math.floor(r() * b.contacts.length)];
      if (round % 2) (k as { email: string }).email = b.contacts[3].email;
      else (k as { companyId: string | null }).companyId = 'c' + Math.floor(r() * 400);
      (k as { lastName: string }).lastName = round % 5 === 0 ? '' : k.lastName;
      if (round === 4) b.companies.unshift({ ...b.companies[10], id: 'novo-' + round } as Company);
      if (round === 6) b.companies.splice(20, 1);
      if (round === 7) b.contacts.unshift({ ...b.contacts[8], id: 'novo-k' + round } as Contact);
      if (round === 8) b.contacts.splice(30, 2);
      check(idx, b, 'rodada ' + round);
      assert.ok(idx.getStats().lastChanged.companies <= 3, 'só os registros alterados');
    }
    assert.equal(idx.getStats().fullBuilds, 1, 'nenhuma carga inteira depois da inicial');
  });

  it('lista da carteira (subconjunto) sai igual à detecção sobre o subconjunto', () => {
    const b = base(300, 600, 5);
    const idx = new DuplicatesIndex();
    check(idx, b, 'inicial');
    const contacts = b.contacts.filter((c) => (c as { ownerId?: string }).ownerId === 'o1');
    const companies = b.companies.filter((_, i) => i % 3 !== 0);
    const deals = b.deals.slice(0, 40);
    const got = idx.read(contacts, companies, deals, b.timeline)!;
    assert.deepEqual(got.companyDuplicates, detectDuplicateCompanies(companies, contacts, deals, b.timeline));
    assert.deepEqual(got.contactDuplicates, detectDuplicateContacts(contacts, deals, b.timeline));
  });

  it('base grande: a carga inicial roda em fatias, sem travar o servidor', async () => {
    DuplicatesIndex.SYNC_BUILD_MAX_RECORDS = 100;
    const b = base(1500, 1500, 11);
    const idx = new DuplicatesIndex();
    assert.equal(idx.trySyncFresh(b.contacts, b.companies), false, 'base grande não carrega na hora');
    let ticks = 0;
    const timer = setInterval(() => ticks++, 5);
    try {
      await idx.ensureFresh(b.contacts, b.companies);
    } finally {
      clearInterval(timer);
    }
    assert.ok(ticks > 0, 'outras tarefas rodaram durante a carga');
    check(idx, b, 'depois da carga em fatias');
  });

  it('ids repetidos na lista: a leitura recusa (o roteador cai na detecção completa)', () => {
    const b = base(50, 50, 2);
    const idx = new DuplicatesIndex();
    idx.trySyncFresh(b.contacts, b.companies);
    assert.equal(idx.read(b.contacts, [...b.companies, b.companies[0]], b.deals, b.timeline), null);
  });
});

describe('Rotas com o índice', () => {
  const ALL = { crm: true, erp: true, chamados: true };
  function setup() {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const email = 'dup.indice@setatelecom.com.br';
    repo.upsertRbacUser({ email, name: email, roleId: 'SUPER_ADMIN', scope: 'TODOS', enabledModules: ['CRM', 'ERP', 'CHAMADOS'], moduleAccess: ALL } as never);
    for (const t0 = Date.now(); Date.now() === t0; );
    const u = repo.findRbacUserRecord('', email)!;
    const token = signStiHubSessionToken({ uid: u.id, email: u.email, name: email, roleId: 'SUPER_ADMIN', scope: 'TODOS', enabledModules: ['CRM', 'ERP', 'CHAMADOS'], moduleAccess: ALL, mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR', iat: Date.now() - 1000, exp: Date.now() + 3_600_000 } as Parameters<typeof signStiHubSessionToken>[0]);
    const call = (method: string, p: string, body: Record<string, unknown> = {}) =>
      router.dispatch({ method, path: p, query: { _fromHttpBridge: '1', _sessionToken: token }, body } as never) as Promise<{ status: number; body: any }>;
    return { repo, router, call };
  }

  it('abrir o CRM não espera a carga inicial; a lista de duplicados espera e vem completa', async () => {
    DuplicatesIndex.SYNC_BUILD_MAX_RECORDS = 0;
    const { repo, router, call } = setup();
    const boot = await call('GET', '/api/bootstrap');
    assert.equal(boot.status, 200);
    assert.equal(boot.body.data.duplicates.pending, true);
    const dup = await call('GET', '/api/data-health/duplicates?limit=500');
    assert.equal(dup.status, 200);
    const expected = detectDuplicateCompanies(repo.listCompanies(), repo.listContacts(), repo.listDeals(), repo.listTimelineEvents());
    assert.equal(dup.body.data.companyDuplicatesTotal, expected.length);
    assert.equal(router.duplicatesIndex.isReady(), true);
    const boot2 = await call('GET', '/api/bootstrap');
    assert.equal(boot2.body.data.duplicates.pending, undefined);
    assert.equal(boot2.body.data.duplicates.companyDuplicatesTotal, expected.length);
  });

  it('editar uma empresa atualiza os pares sem nova carga inteira', async () => {
    const { repo, router, call } = setup();
    await call('GET', '/api/data-health/duplicates');
    const builds = router.duplicatesIndex.getStats().fullBuilds;
    const [a, b] = repo.listCompanies();
    const r = await call('PATCH', '/api/companies/' + b.id, { name: a.name, cnpj: null, domain: null });
    assert.equal(r.status, 200);
    const dup = await call('GET', '/api/data-health/duplicates?limit=500');
    const expected = detectDuplicateCompanies(repo.listCompanies(), repo.listContacts(), repo.listDeals(), repo.listTimelineEvents());
    assert.equal(dup.body.data.companyDuplicatesTotal, expected.length);
    assert.equal(router.duplicatesIndex.getStats().fullBuilds, builds);
    const s = await call('GET', '/api/data-health/summary');
    assert.equal(s.status, 200);
  });
});

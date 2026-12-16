// Data Health em blocos de 500 (Marcéllo 15/12/2026) e correção do travamento ao abrir o Data Health
// (pares matriz/filial O(n²) calculados no navegador a cada renderização).
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { createInMemoryRepository } from '../src/db/repository';
import { CrmApiRouter } from '../src/api/router';
import type { Company } from '../src/db/types';
import { detectProtectedBranchCompanies, detectProtectedBranchCompaniesNaive } from '../src/modules/data-health/deduplication';
import { ProtectedBranchCache, dataHealthBlockLimit, decodeDataHealthCursor } from '../src/modules/data-health/data-health-blocks';
import { DH_BLOCK_SIZE, dhAppendBlock, dhBlockInitial, dhDuplicatesUrl, dhNextVisible, dhRecordsUrl, dhShownLabel } from '../src/app/lib/data-health-blocks';
import {
  PENDING_LIST_DATA_SQL,
  PENDING_LIST_MAX_LIMIT,
  PostgresHubspotPendingStore,
  pendingListItem,
  setDefaultHubspotPendingStore,
} from '../src/modules/data-health/hubspot-pending-store';
import { HP_DEFAULT_FILTER, HP_MAX_LIMIT } from '../src/app/lib/hubspot-pending-ui';

const ALL = { crm: true, erp: true, chamados: true };
const root = path.join(__dirname, '..', '..');

// Gerador determinístico (sem Math.random) para os testes de equivalência.
function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}
function cnpjFrom(n: number) {
  return String(n).padStart(14, '0').replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
}
function syntheticCompanies(count: number, seed: number): Company[] {
  const r = rng(seed);
  const words = ['Seta', 'Telecom', 'Alfa', 'Beta', 'Comércio', 'Serviços', 'Usina', 'Álcool', 'Verde', 'Grupo', 'São', 'Paulo', 'Tech', 'Data', 'Net', 'Ltda', 'S.A.', 'ME', 'Holding', 'Distribuidora'];
  const out: Company[] = [];
  for (let i = 0; i < count; i++) {
    const k = 1 + Math.floor(r() * 4);
    const name = Array.from({ length: k }, () => words[Math.floor(r() * words.length)]).join(' ') + (r() < 0.3 ? ' ' + Math.floor(r() * 50) : '');
    const rootN = 10000000 + Math.floor(r() * (count / 3));
    const cnpj = r() < 0.08 ? null : cnpjFrom(rootN * 1000000 + Math.floor(r() * 9) * 100 + 1);
    const domain = r() < 0.4 ? 'empresa' + Math.floor(r() * (count / 4)) + '.com.br' : r() < 0.1 ? 'gmail.com' : null;
    out.push({ id: 'c' + i, name: r() < 0.03 ? '' : name, cnpj, domain, updatedAt: 'x' } as unknown as Company);
  }
  return out;
}
const key = (p: { companyA: { id: string }; companyB: { id: string }; sharedDomainOrGroup: string; reason: string }) =>
  p.companyA.id + '|' + p.companyB.id + '|' + p.sharedDomainOrGroup + '|' + p.reason;

describe('Pares matriz/filial: versão rápida = versão original', () => {
  it('mesmos pares, mesma ordem e mesmos textos em bases sintéticas variadas', () => {
    for (const [n, seed] of [[60, 1], [250, 7], [400, 42]] as Array<[number, number]>) {
      const comps = syntheticCompanies(n, seed);
      const fast = detectProtectedBranchCompanies(comps).map(key);
      const naive = detectProtectedBranchCompaniesNaive(comps).map(key);
      assert.ok(naive.length > 0, 'a base sintética precisa gerar pares');
      assert.deepEqual(fast, naive, 'n=' + n);
    }
  });

  it('casos de borda: nomes vazios, só sufixo, iguais, acentos e tamanhos muito diferentes', () => {
    const c = (id: string, name: string, cnpj: string, domain: string | null = null) => ({ id, name, cnpj, domain } as unknown as Company);
    const comps = [
      c('a', '', '11.111.111/0001-11'),
      c('b', '', '22.222.222/0001-22'),
      c('c', 'LTDA', '33.333.333/0001-33'),
      c('d', 'Comércio São José', '44.444.444/0001-44'),
      c('e', 'Comercio Sao Jose ME', '55.555.555/0001-55'),
      c('f', 'X', '66.666.666/0001-66'),
      c('g', 'Distribuidora Nacional de Equipamentos Eletrônicos', '77.777.777/0001-77'),
      c('h', 'Distribuidora Nacional de Equipamentos Eletronicos do Brasil', '88.888.888/0001-88'),
      c('i', 'Alfa', '11.111.111/0002-92', 'alfa.com.br'),
      c('j', 'Outra', '99.999.999/0001-99', 'alfa.com.br'),
      c('k', 'Sem CNPJ', ''),
    ];
    assert.deepEqual(detectProtectedBranchCompanies(comps).map(key), detectProtectedBranchCompaniesNaive(comps).map(key));
  });

  it('o cache só recalcula quando muda alguma empresa', () => {
    const cache = new ProtectedBranchCache();
    const comps = syntheticCompanies(80, 3);
    const a = cache.get(comps);
    assert.equal(cache.get(comps.slice()), a, 'mesmo conjunto => mesmo resultado em cache');
    const changed = comps.map((x, i) => (i === 0 ? ({ ...x, cnpj: '12.345.678/0001-95' } as Company) : x));
    assert.notEqual(cache.get(changed), a);
  });
});

describe('A tela do Data Health não calcula nada O(n²) nem monta listas inteiras', () => {
  const dh = fs.readFileSync(path.join(root, 'src/app/components/DataHealthTab.tsx'), 'utf8');
  it('não chama detectProtectedBranchCompanies no navegador (causa do travamento no ERP e no CRM)', () => {
    assert.ok(!dh.includes('detectProtectedBranchCompanies('));
    assert.ok(!/companies\.find\(\(x\) => x\.id === c\.id\)/.test(dh), 'busca de CNPJ por par sem Map');
  });
  it('listas vêm do servidor em blocos de 500, com "Carregar mais"', () => {
    for (const k of ['INCOMPLETE_CONTACTS', 'INCOMPLETE_COMPANIES', 'INVALID_CONTACTS', 'PROTECTED_BRANCHES']) assert.ok(dh.includes("'" + k + "'"), k);
    for (const t of ['dh-more-contact-duplicates', 'dh-more-company-duplicates', 'dh-more-protected', 'dh-more-incomplete-contacts', 'dh-more-incomplete-companies', 'dh-more-invalid', 'dh-more-rotting']) {
      assert.ok(dh.includes('testId="' + t + '"'), t);
    }
    assert.ok(!dh.includes('pages < 500'), 'sem o laço que baixava todos os pares de uma vez');
    assert.ok(dh.includes('summary.rottingDeals.slice(0, rottingVisible)'));
    assert.ok(!/contacts\.filter\(\(c\) => c\.completenessScore < 65\)/.test(dh));
  });
  it('no ERP e em Chamados as listas do CRM não são pedidas', () => {
    assert.ok(dh.includes("const isCrmScope = resolvedScope === 'CRM';"));
    assert.match(dh, /useDhRecords<DhContactRow>\('INCOMPLETE_CONTACTS', isCrmScope && activeIssueTab === 'INCOMPLETE'/);
  });
});

describe('Funções da tela (blocos)', () => {
  it('URLs com limit 500 e cursor', () => {
    assert.equal(DH_BLOCK_SIZE, 500);
    assert.equal(dhRecordsUrl('INVALID_CONTACTS'), '/api/data-health/records?kind=INVALID_CONTACTS&limit=500');
    assert.equal(dhRecordsUrl('PROTECTED_BRANCHES', '500'), '/api/data-health/records?kind=PROTECTED_BRANCHES&limit=500&cursor=500');
    assert.equal(dhDuplicatesUrl(), '/api/data-health/duplicates?limit=500');
    assert.equal(dhDuplicatesUrl('contact', '1000'), '/api/data-health/duplicates?limit=500&kind=contact&cursor=1000');
  });
  it('junta blocos sem repetir e mostra "X de Y"', () => {
    const s1 = dhAppendBlock(dhBlockInitial<{ id: string }>(), { data: [{ id: 'a' }, { id: 'b' }], total: 3, nextCursor: '2' }, (r) => r.id, false);
    assert.deepEqual(s1.rows.map((r) => r.id), ['a', 'b']);
    const s2 = dhAppendBlock(s1, { data: [{ id: 'b' }, { id: 'c' }], total: 3, nextCursor: null }, (r) => r.id, true);
    assert.deepEqual(s2.rows.map((r) => r.id), ['a', 'b', 'c']);
    assert.equal(s2.nextCursor, null);
    assert.equal(dhShownLabel(500, 9648), 'Mostrando 500 de 9.648');
    assert.equal(dhShownLabel(3, 3), 'Mostrando 3');
    assert.equal(dhNextVisible(500, 745), 745);
    assert.equal(dhNextVisible(0, 9648), 500);
  });
  it('limites e cursor no servidor', () => {
    assert.equal(dataHealthBlockLimit(undefined), 500);
    assert.equal(dataHealthBlockLimit('9999'), 500);
    assert.equal(dataHealthBlockLimit('10'), 10);
    assert.equal(dataHealthBlockLimit('-3'), 500);
    assert.equal(decodeDataHealthCursor(''), 0);
    assert.equal(decodeDataHealthCursor('1500'), 1500);
    assert.equal(decodeDataHealthCursor('-1'), null);
    assert.equal(decodeDataHealthCursor('abc'), null);
  });
});

function setup() {
  const repo = createInMemoryRepository();
  const router = new CrmApiRouter(repo);
  const mk = (email: string, roleId: string, scope: string) => {
    repo.upsertRbacUser({ email, name: email, roleId, scope, enabledModules: ['CRM', 'ERP', 'CHAMADOS'], moduleAccess: ALL } as never);
    for (const t0 = Date.now(); Date.now() === t0; );
    const u = repo.findRbacUserRecord('', email)!;
    return {
      id: u.id,
      token: signStiHubSessionToken({ uid: u.id, email: u.email, name: email, roleId, scope, enabledModules: ['CRM', 'ERP', 'CHAMADOS'], moduleAccess: ALL, mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR', iat: Date.now() - 1000, exp: Date.now() + 3_600_000 } as Parameters<typeof signStiHubSessionToken>[0]),
    };
  };
  const admin = mk('dh.blocos.adm@setatelecom.com.br', 'SUPER_ADMIN', 'TODOS');
  const vend = mk('dh.blocos.vend@setatelecom.com.br', 'VENDEDOR_SALES', 'PROPRIOS');
  const call = (p: string, token?: string, extra: Record<string, string> = {}) =>
    router.dispatch({ method: 'GET', path: p, query: { _fromHttpBridge: '1', ...extra, ...(token ? { _sessionToken: token } : {}) }, body: {} } as never) as Promise<{ status: number; body: any }>;
  return { repo, admin, vend, call };
}

describe('API /api/data-health/records (blocos de 500)', () => {
  it('pagina por cursor em blocos de até 500, sem repetição nem buraco, com linhas enxutas', async () => {
    const s = setup();
    const st = s.repo.getState() as any;
    for (let i = 0; i < 1203; i++) {
      st.contacts.push({ id: 'ct-' + i, firstName: 'Pessoa', lastName: String(i).padStart(4, '0'), email: 'p' + i + '@x', phone: null, jobTitle: null, companyId: null, completenessScore: 20 + (i % 40), isValidEmail: i % 3 !== 0, isValidPhone: true, ownerId: 'owner-marcello', customProperties: { segredo: 'nao-vai' } });
    }
    const ids = new Set<string>();
    let cursor: string | null = '';
    let pages = 0;
    while (cursor !== null) {
      const r = await s.call('/api/data-health/records', s.admin.token, { kind: 'INCOMPLETE_CONTACTS', ...(cursor ? { cursor } : {}) });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.ok(r.body.data.length <= 500);
      assert.equal(r.body.limit, 500);
      for (const row of r.body.data) {
        assert.ok(!ids.has(row.id));
        ids.add(row.id);
        assert.equal(row.customProperties, undefined, 'linha enxuta');
      }
      cursor = r.body.nextCursor;
      pages++;
    }
    const incomplete = st.contacts.filter((c: any) => c.completenessScore < 65).length;
    assert.equal(ids.size, incomplete);
    assert.equal(pages, Math.ceil(incomplete / 500));
    const capped = await s.call('/api/data-health/records', s.admin.token, { kind: 'INVALID_CONTACTS', limit: '5000' });
    assert.equal(capped.body.limit, 500);
    const counts = await s.call('/api/data-health/records/counts', s.admin.token);
    assert.equal(counts.status, 200);
    assert.equal(counts.body.data.incompleteContacts, incomplete);
    assert.equal(counts.body.data.invalidContacts, capped.body.total);
  });

  it('kind/cursor inválidos => 400; sem sessão => 401; carteira restrita só vê o que é dela', async () => {
    const s = setup();
    assert.equal((await s.call('/api/data-health/records', s.admin.token, { kind: 'TUDO' })).body.code, 'INVALID_FILTER');
    assert.equal((await s.call('/api/data-health/records', s.admin.token, { kind: 'INVALID_CONTACTS', cursor: '-5' })).body.code, 'INVALID_CURSOR');
    assert.equal((await s.call('/api/data-health/records', undefined, { kind: 'INVALID_CONTACTS' })).status, 401);
    const st = s.repo.getState() as any;
    st.contacts.push({ id: 'ct-meu', firstName: 'Meu', lastName: 'Contato', email: 'x', completenessScore: 10, isValidEmail: false, ownerId: s.vend.id });
    st.contacts.push({ id: 'ct-outro', firstName: 'Outro', lastName: 'Dono', email: 'y', completenessScore: 10, isValidEmail: false, ownerId: 'owner-marcello' });
    const v = await s.call('/api/data-health/records', s.vend.token, { kind: 'INVALID_CONTACTS' });
    assert.equal(v.status, 200, JSON.stringify(v.body));
    const vids = v.body.data.map((r: any) => r.id);
    assert.ok(vids.includes('ct-meu'));
    assert.ok(!vids.includes('ct-outro'));
  });

  it('pares matriz/filial pelo servidor, iguais à regra original', async () => {
    const s = setup();
    const st = s.repo.getState() as any;
    for (const c of syntheticCompanies(120, 11)) st.companies.push(c);
    const r = await s.call('/api/data-health/records', s.admin.token, { kind: 'PROTECTED_BRANCHES' });
    assert.equal(r.status, 200);
    const expected = detectProtectedBranchCompaniesNaive(s.repo.listCompanies());
    assert.equal(r.body.total, expected.length);
    assert.deepEqual(r.body.data.slice(0, 20).map((p: any) => p.companyA.id + '|' + p.companyB.id), expected.slice(0, 20).map((p) => p.companyA.id + '|' + p.companyB.id));
    assert.deepEqual(Object.keys(r.body.data[0].companyA).sort(), ['cnpj', 'id', 'name']);
  });
});

describe('API /api/data-health/duplicates com kind e cursor', () => {
  it('?kind=contact devolve só contatos e informa o próximo cursor; kind inválido => 400', async () => {
    const s = setup();
    const st = s.repo.getState() as any;
    for (let i = 0; i < 12; i++) {
      st.contacts.push({ id: 'dup-a' + i, firstName: 'Fulano' + i, lastName: 'Silva', email: 'fulano' + i + '@empresa.com.br', ownerId: 'owner-marcello', completenessScore: 50, isValidEmail: true });
      st.contacts.push({ id: 'dup-b' + i, firstName: 'Fulano' + i, lastName: 'Silva', email: 'fulano' + i + '@empresa.com.br', ownerId: 'owner-marcello', completenessScore: 50, isValidEmail: true });
    }
    const all = await s.call('/api/data-health/duplicates', s.admin.token, { limit: '500' });
    const total = all.body.data.contactDuplicatesTotal;
    assert.ok(total >= 12, 'pares gerados: ' + total);
    const p1 = await s.call('/api/data-health/duplicates', s.admin.token, { kind: 'contact', limit: '5' });
    assert.equal(p1.body.data.contactDuplicates.length, 5);
    assert.equal(p1.body.data.companyDuplicates.length, 0);
    assert.equal(p1.body.data.contactNextCursor, '5');
    const p2 = await s.call('/api/data-health/duplicates', s.admin.token, { kind: 'contact', limit: '5', cursor: '5' });
    const k = (p: any) => p.primary.id + '|' + p.duplicate.id;
    assert.ok(!p2.body.data.contactDuplicates.some((p: any) => p1.body.data.contactDuplicates.map(k).includes(k(p))));
    assert.equal((await s.call('/api/data-health/duplicates', s.admin.token, { kind: 'x' })).body.code, 'INVALID_FILTER');
  });
});

describe('Pendentes de importação em blocos de 500', () => {
  afterEach(() => setDefaultHubspotPendingStore(null));
  it('teto e padrão de 500, e a lista não traz propriedades, contatos nem histórico completo do banco', async () => {
    assert.equal(PENDING_LIST_MAX_LIMIT, 500);
    assert.equal(HP_MAX_LIMIT, 500);
    assert.equal(HP_DEFAULT_FILTER.pageSize, 500);
    const calls: string[] = [];
    const row = {
      id: 'hsp-1', hubspotId: '1', kind: 'SEM_CNPJ', kindReason: 'x', status: 'PENDENTE', name: 'Alfa', domain: null, phone: null, cnpj: null,
      address: { city: 'SP', state: 'SP' }, hubspotOwnerName: null, contactHubspotIds: ['c1'], dealHubspotIds: [], history: { summary: 'Criada em 2023' },
      suggestions: [], bestScore: 0, resolution: null,
    };
    const store = new PostgresHubspotPendingStore({
      query: async (text: string) => {
        calls.push(text);
        if (/COUNT\(\*\)/.test(text)) return { rows: [{ n: 1 }] };
        return { rows: [{ data: row, row_version: 1, updated_at: new Date() }] };
      },
    });
    const page = await store.list({ limit: 500, offset: 0 });
    const listSql = calls.find((c) => c.includes('ORDER BY'))!;
    assert.ok(listSql.includes(PENDING_LIST_DATA_SQL));
    assert.match(PENDING_LIST_DATA_SQL, /- 'properties' - 'contacts' - 'related' - 'history'/);
    const item = pendingListItem(page.items[0]);
    assert.equal(item.historySummary, 'Criada em 2023');
    assert.equal(item.contactsCount, 1);
  });
});

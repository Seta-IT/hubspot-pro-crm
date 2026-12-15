// CCE-5 (15/12/2026): painel de empresas pendentes do HubSpot — matching, fila, API e regras do merge.
// Sem rede e sem banco (MemoryHubspotPendingStore).
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { createInMemoryRepository } from '../src/db/repository';
import { CrmApiRouter } from '../src/api/router';
import {
  CompanyMatchIndex,
  foldText,
  nameSimilarity,
  normalizeCompanyNameForMatch,
  registrableDomain,
} from '../src/modules/data-health/hubspot-pending-matching';
import { buildHubspotPendingQueue, kindForExclusionReason } from '../src/modules/data-health/hubspot-pending-queue';
import {
  MemoryHubspotPendingStore,
  setDefaultHubspotPendingStore,
  type HubspotPendingCompany,
} from '../src/modules/data-health/hubspot-pending-store';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const HTTP = { _fromHttpBridge: '1' };
type Mods = { crm: boolean; erp: boolean; chamados: boolean };
const ALL: Mods = { crm: true, erp: true, chamados: true };
const enabled = (m: Mods) => [m.crm ? 'CRM' : '', m.erp ? 'ERP' : '', m.chamados ? 'CHAMADOS' : ''].filter(Boolean);
type R = { status: number; body: any; headers?: Record<string, string> };

// CNPJs com dígito verificador válido
const CNPJ_ARK = '11.222.333/0001-81';
const CNPJ_OUTRO = '45.997.418/0001-53';
const CNPJ_NOVO = '33.000.167/0001-01';

function fixtureExtract() {
  return {
    companies: [
      { hubspotId: '16184612419', name: 'Arklok', domain: 'arklok.com.br', phone: '11 4000-0000', city: 'Barueri', state: 'SP', hubspot_owner_id: '31598215', createdate: '2023-06-22T02:00:49.316Z', hs_lastmodifieddate: '2026-07-16T14:53:44.449Z' },
      { hubspotId: '900', name: 'Cirúrgica Fernandes', domain: null, phone: null, city: 'São Paulo', state: 'SP', createdate: '2023-01-10T10:00:00.000Z' },
      { hubspotId: '901', name: 'Empresa Sem Par', domain: 'sempar-unico.com.br', city: 'Curitiba' },
      { hubspotId: '902', name: 'Grupo Repetido A', cnpj: CNPJ_OUTRO, domain: 'repetido.com.br' },
      { hubspotId: '903', name: 'Grupo Repetido B', cnpj: CNPJ_OUTRO, domain: 'repetido.com' },
      { hubspotId: '904', name: 'Conflitante SA', cnpj: CNPJ_OUTRO, domain: 'conflitante.com.br' },
      { hubspotId: '905', name: 'Invalida Ltda', cnpj: '1448945200019', domain: null },
      ...Array.from({ length: 30 }, (_, i) => ({ hubspotId: String(1000 + i), name: 'Lote Paginado ' + i, domain: null })),
    ],
    contacts: [
      { hubspotId: 'c1', firstname: 'Ana', lastname: 'Ark', email: 'ana@arklok.com.br', associatedcompanyid: '16184612419' },
      { hubspotId: 'c2', firstname: 'Bruno', lastname: 'Ark', email: 'bruno@arklok.com.br' },
      { hubspotId: 'c3', firstname: 'Carla', lastname: 'Outra', email: 'carla@outra.com.br' },
      { hubspotId: 'c4', firstname: 'Sem', lastname: 'Cadastro', email: 'sem@arklok.com.br' },
    ],
    owners: [{ ownerId: 31598215, name: 'Marcelo Lopes Mira', isActive: true }],
    excludedList: {
      'empresa sem CNPJ': [
        { hubspotId: '16184612419', name: 'Arklok', cnpj: null, domain: 'arklok.com.br' },
        { hubspotId: '900', name: 'Cirúrgica Fernandes', cnpj: null, domain: null },
        { hubspotId: '901', name: 'Empresa Sem Par', cnpj: null, domain: 'sempar-unico.com.br' },
        ...Array.from({ length: 30 }, (_, i) => ({ hubspotId: String(1000 + i), name: 'Lote Paginado ' + i, cnpj: null, domain: null })),
      ],
      'CNPJ repetido dentro do HubSpot (14 grupos)': [
        { hubspotId: '902', name: 'Grupo Repetido A', cnpj: CNPJ_OUTRO, domain: 'repetido.com.br' },
        { hubspotId: '903', name: 'Grupo Repetido B', cnpj: CNPJ_OUTRO, domain: 'repetido.com' },
      ],
      'conflito de CNPJ por dominio/nome': [
        { hubspotId: '904', name: 'Conflitante SA', cnpj: CNPJ_OUTRO, domain: 'conflitante.com.br', sti: [{ id: 'comp-x', name: 'X', cnpj: CNPJ_ARK }] },
      ],
      'CNPJ com 13 digitos': [{ hubspotId: '905', name: 'Invalida Ltda', cnpj: '1448945200019', domain: null }],
      'contato sem e-mail': [{ hubspotId: 'c9', name: 'Fulano', cnpj: null, domain: null }],
    },
    hsDupGroups: { '45997418000153': [{ hubspotId: '902' }, { hubspotId: '903' }] },
    contactCompanyPairs: [['c2', '16184612419'], ['c3', '16184612419'], ['c4', '16184612419']] as Array<[string, string]>,
    deals: [{ hubspotDealId: 'd1', dealname: 'Locação Arklok', amount: '1500.5', deal_currency_code: 'BRL', pipeline: 'default', dealstage: 'closedwon', createdate: '2024-02-01T12:00:00.000Z', hubspot_owner_id: '31598215' }],
    dealAssociations: [['d1', '16184612419', 'c1'], ['d2', 'Unassigned', 'c3']] as Array<[string, string, string]>,
  };
}

function setup() {
  const repo = createInMemoryRepository();
  const router = new CrmApiRouter(repo);
  const mk = (email: string, name: string, roleId: string, scope: string, extra: Record<string, unknown> = {}) => {
    repo.upsertRbacUser({ email, name, roleId, scope, enabledModules: enabled(ALL), moduleAccess: ALL, ...extra } as never);
    for (const t0 = Date.now(); Date.now() === t0; );
    const u = repo.findRbacUserRecord('', email)!;
    return signStiHubSessionToken({
      uid: u.id, email: u.email, name, roleId, scope, enabledModules: enabled(ALL), moduleAccess: ALL,
      mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR', iat: Date.now() - 1000, exp: Date.now() + 3_600_000,
    } as Parameters<typeof signStiHubSessionToken>[0]);
  };
  const admin = mk('cce5.adm@setatelecom.com.br', 'Admin CCE5', 'SUPER_ADMIN', 'TODOS');
  const vendedor = mk('cce5.vend@setatelecom.com.br', 'Vend CCE5', 'VENDEDOR_SALES', 'PROPRIOS');

  const ark = repo.createCompany({ id: 'comp-gc-13342821', name: 'ARKLOK EQUIPAMENTOS DE INFORMATICA LTDA', cnpj: CNPJ_ARK, domain: null, city: null, state: 'SP', ownerName: 'Evelyn' } as never);
  const outra = repo.createCompany({ id: 'comp-outra', name: 'Outra Empresa Ltda', cnpj: CNPJ_OUTRO, domain: 'outra.com.br' } as never);
  const semCnpj = repo.createCompany({ id: 'comp-sem-cnpj', name: 'CIRURGICA FERNANDES COMERCIO', cnpj: null } as never);
  // contatos importados do HubSpot (customProperties.hubspotId)
  const cAna = repo.createContact({ id: 'cont-hs-c1', firstName: 'Ana', lastName: 'Ark', email: 'ana@arklok.com.br', ownerId: 'owner-evelyn', ownerName: 'Evelyn', companyId: ark.id, customProperties: { hubspotId: 'c1' } } as never);
  const cBruno = repo.createContact({ id: 'cont-hs-c2', firstName: 'Bruno', lastName: 'Ark', email: 'bruno@arklok.com.br', ownerId: 'owner-marcello', ownerName: 'Marcelo Lopes Mira', companyId: null, customProperties: { hubspotId: 'c2' } } as never);
  const cCarla = repo.createContact({ id: 'cont-hs-c3', firstName: 'Carla', lastName: 'Outra', email: 'carla@outra.com.br', ownerId: 'owner-marcello', companyId: outra.id, customProperties: { hubspotId: 'c3' } } as never);

  const queue = buildHubspotPendingQueue(fixtureExtract(), { companies: repo.listCompanies(), contacts: repo.listContacts() }, { now: '2026-12-15T12:00:00.000Z' });
  const store = new MemoryHubspotPendingStore(queue);
  setDefaultHubspotPendingStore(store);
  const call = (method: string, p: string, token?: string, body: Record<string, unknown> = {}, extra: Record<string, string> = {}): Promise<R> =>
    router.dispatch({ method, path: p, query: { ...HTTP, ...extra, ...(token ? { _sessionToken: token } : {}) }, body } as never) as Promise<R>;
  return { repo, router, store, queue, admin, vendedor, ark, outra, semCnpj, cAna, cBruno, cCarla, call };
}

const BASE = '/api/data-health/hubspot-pending';

afterEach(() => setDefaultHubspotPendingStore(null));

describe('CCE-5 matching', () => {
  it('normaliza nome sem acento e sem sufixos societários', () => {
    assert.equal(normalizeCompanyNameForMatch('Cirúrgica Fernandes - Comércio LTDA.'), 'cirurgica fernandes comercio');
    assert.equal(normalizeCompanyNameForMatch('Viterra Bioenergia S/A'), 'viterra bioenergia');
    assert.equal(normalizeCompanyNameForMatch('ACME S.A. EIRELI ME'), 'acme');
    assert.equal(foldText('São Paulo'), 'sao paulo');
    assert.ok(nameSimilarity('arklok', 'arklok equipamentos informatica') >= 0.75);
    assert.equal(registrableDomain('ext.schulergroup.com'), 'schulergroup.com');
    assert.equal(registrableDomain('www.a.b.com.br'), 'b.com.br');
  });

  it('mapeia os motivos do plano para os tipos da fila', () => {
    assert.equal(kindForExclusionReason('empresa sem CNPJ'), 'SEM_CNPJ');
    assert.equal(kindForExclusionReason('CNPJ repetido dentro do HubSpot (14 grupos)'), 'CNPJ_REPETIDO');
    assert.equal(kindForExclusionReason('conflito de CNPJ por dominio/nome'), 'CONFLITO');
    assert.equal(kindForExclusionReason('CNPJ com digito verificador invalido'), 'CNPJ_INVALIDO');
    assert.equal(kindForExclusionReason('CNPJ com 12 digitos'), 'CNPJ_INVALIDO');
    assert.equal(kindForExclusionReason('contato sem e-mail'), null);
  });

  it('Arklok do HubSpot sugere comp-gc-13342821 com nota alta (nome + domínio de e-mail)', () => {
    const s = setup();
    const ark = s.queue.find((p) => p.hubspotId === '16184612419')!;
    assert.equal(ark.kind, 'SEM_CNPJ');
    assert.equal(ark.suggestions[0].companyId, 'comp-gc-13342821');
    assert.equal(ark.suggestions[0].band, 'ALTA');
    assert.ok(ark.suggestions[0].signals.some((x) => x.type === 'DOMINIO_EMAIL'));
    assert.ok(ark.suggestions[0].signals.some((x) => x.type === 'NOME'));
    assert.deepEqual(ark.contactHubspotIds, ['c1', 'c2', 'c3', 'c4']);
    assert.deepEqual(ark.dealHubspotIds, ['d1']);
    assert.match(ark.history.summary, /4 contatos; 1 negócio \(R\$ 1\.500,50\)/);
    assert.equal(ark.hubspotOwnerName, 'Marcelo Lopes Mira');
  });

  it('CNPJ igual é sugerido; CNPJ diferente nunca é sugerido', () => {
    const s = setup();
    const rep = s.queue.find((p) => p.hubspotId === '902')!;
    assert.equal(rep.kind, 'CNPJ_REPETIDO');
    assert.deepEqual(rep.related?.hubspotIds, ['903']);
    assert.equal(rep.suggestions[0].companyId, 'comp-outra');
    assert.equal(rep.suggestions[0].score, 100);
    const idx = new CompanyMatchIndex(s.repo.listCompanies(), s.repo.listContacts());
    const sug = idx.suggest({ name: 'ARKLOK', domain: null, cnpj: CNPJ_NOVO, contactEmails: ['x@arklok.com.br'] });
    assert.ok(!sug.some((x) => x.companyId === 'comp-gc-13342821'), 'empresa com outro CNPJ não aparece');
  });

  it('a própria Seta nunca é sugerida e não recebe merge; nome curto só vale no início', async () => {
    const s = setup();
    s.repo.createCompany({ id: 'comp-gc-5125758', name: 'STI SOLUCOES EM TI COMERCIAL IMPORTADORA E EXPORTADORA LTDA', cnpj: '09.449.088/0001-06' } as never);
    s.repo.createCompany({ id: 'comp-paulo', name: 'Paulo', cnpj: null } as never);
    const idx = new CompanyMatchIndex(s.repo.listCompanies(), s.repo.listContacts());
    assert.equal(idx.suggest({ name: 'Credit Suisse Brasil', domain: null, cnpj: '09449088000106', contactEmails: [] }).length, 0);
    assert.ok(!idx.suggest({ name: 'Universidade de São Paulo', domain: null, cnpj: null, contactEmails: [] }).some((x) => x.companyId === 'comp-paulo'));
    const r = await s.call('POST', BASE + '/hsp-900/merge', s.admin, { targetCompanyId: 'comp-gc-5125758', confirm: true, confirmMissingCnpj: true, reason: 'teste' });
    assert.equal(r.status, 422);
    assert.equal(r.body.code, 'OWN_COMPANY_MERGE_BLOCKED');
  });

  it('limita a 3 sugestões por pendente', () => {
    const companies = Array.from({ length: 8 }, (_, i) => ({ id: 'c' + i, name: 'Alfa Beta Gama ' + i, cnpj: null, domain: null, customProperties: {} })) as never[];
    const idx = new CompanyMatchIndex(companies, []);
    assert.equal(idx.suggest({ name: 'Alfa Beta Gama', domain: null, cnpj: null, contactEmails: [] }).length, 3);
  });
});

describe('CCE-5 API: lista, filtros, paginação e busca sem acento', () => {
  it('pagina com limit/offset, informa total/hasMore e contagens por tipo', async () => {
    const s = setup();
    const p1 = await s.call('GET', BASE, s.admin, {}, { limit: '10', offset: '0' });
    assert.equal(p1.status, 200);
    assert.equal(p1.body.data.length, 10);
    assert.equal(p1.body.total, 37);
    assert.equal(p1.body.hasMore, true);
    assert.deepEqual(p1.body.counts.byKind, { SEM_CNPJ: 33, CNPJ_REPETIDO: 2, CONFLITO: 1, CNPJ_INVALIDO: 1 });
    const p4 = await s.call('GET', BASE, s.admin, {}, { limit: '10', offset: '30' });
    assert.equal(p4.body.data.length, 7);
    assert.equal(p4.body.hasMore, false);
    const ids = new Set<string>();
    for (let off = 0; off < 37; off += 10) {
      const pg = await s.call('GET', BASE, s.admin, {}, { limit: '10', offset: String(off) });
      for (const it of pg.body.data) ids.add(it.id);
    }
    assert.equal(ids.size, 37, 'páginas sem repetição nem buraco');
    const capped = await s.call('GET', BASE, s.admin, {}, { limit: '5000' });
    assert.equal(capped.body.limit, 200);
    // ordenado por nota: a primeira linha tem a maior nota
    assert.ok(p1.body.data[0].bestScore >= p1.body.data[1].bestScore);
  });

  it('filtra por tipo e por "com sugestão"', async () => {
    const s = setup();
    const rep = await s.call('GET', BASE, s.admin, {}, { kind: 'CNPJ_REPETIDO' });
    assert.deepEqual(rep.body.data.map((x: any) => x.hubspotId).sort(), ['902', '903']);
    const com = await s.call('GET', BASE, s.admin, {}, { hasSuggestion: 'true', limit: '200' });
    assert.ok(com.body.data.length > 0 && com.body.data.every((x: any) => x.suggestionsCount > 0));
    const sem = await s.call('GET', BASE, s.admin, {}, { hasSuggestion: 'false', limit: '200' });
    assert.ok(sem.body.data.every((x: any) => x.suggestionsCount === 0));
    assert.equal(com.body.total + sem.body.total, 37);
    const inval = await s.call('GET', BASE, s.admin, {}, { kind: 'XPTO' });
    assert.equal(inval.status, 400);
    assert.equal(inval.body.code, 'INVALID_FILTER');
  });

  it('busca sem acento e sem diferenciar maiúsculas (nome, cidade, domínio, e-mail)', async () => {
    const s = setup();
    const a = await s.call('GET', BASE, s.admin, {}, { q: 'cirurgica' });
    assert.deepEqual(a.body.data.map((x: any) => x.hubspotId), ['900']);
    const b = await s.call('GET', BASE, s.admin, {}, { q: 'CIRÚRGICA fernandes' });
    assert.deepEqual(b.body.data.map((x: any) => x.hubspotId), ['900']);
    const c = await s.call('GET', BASE, s.admin, {}, { q: 'sao paulo' });
    assert.deepEqual(c.body.data.map((x: any) => x.hubspotId), ['900']);
    const d = await s.call('GET', BASE, s.admin, {}, { q: 'bruno@arklok' });
    assert.deepEqual(d.body.data.map((x: any) => x.hubspotId), ['16184612419']);
    const e = await s.call('GET', BASE, s.admin, {}, { q: '14489452' });
    assert.deepEqual(e.body.data.map((x: any) => x.hubspotId), ['905']);
  });

  it('detalhe traz sugestões com prévia dos campos e os contatos do STI-hub', async () => {
    const s = setup();
    const r = await s.call('GET', BASE + '/hsp-16184612419', s.admin);
    assert.equal(r.status, 200);
    const d = r.body.data;
    assert.equal(d.suggestions[0].companyId, 'comp-gc-13342821');
    assert.equal(d.suggestions[0].fillPreview.domain, 'arklok.com.br');
    assert.equal(d.suggestions[0].fillPreview.city, 'Barueri');
    assert.equal(d.suggestions[0].fillPreview.state, undefined, 'estado já preenchido não entra');
    assert.equal(d.stiContacts.find((c: any) => c.hubspotId === 'c4').inStiHub, false);
    assert.equal((await s.call('GET', BASE + '/hsp-999', s.admin)).status, 404);
    assert.ok((await s.call('GET', BASE + '/../x', s.admin)).status >= 400);
  });
});

describe('CCE-5 RBAC', () => {
  it('sem sessão 401; carteira restrita 403; admin 200', async () => {
    const s = setup();
    assert.equal((await s.call('GET', BASE)).status, 401);
    const v = await s.call('GET', BASE, s.vendedor);
    assert.equal(v.status, 403);
    assert.equal(v.body.code, 'CRM_HUBSPOT_PENDING_FORBIDDEN');
    const vm = await s.call('POST', BASE + '/hsp-16184612419/merge', s.vendedor, { targetCompanyId: 'comp-gc-13342821', confirm: true, confirmMissingCnpj: true, reason: 'x y z' });
    assert.ok(vm.status === 403);
    assert.equal(s.repo.getCompanyById('comp-gc-13342821')!.domain, null, 'nada mudou');
    assert.equal((await s.call('GET', BASE, s.admin)).status, 200);
  });
});

describe('CCE-5 merge: regras obrigatórias', () => {
  it('recusa CNPJs diferentes (422) sem alterar nada', async () => {
    const s = setup();
    const r = await s.call('POST', BASE + '/hsp-904/merge', s.admin, { targetCompanyId: 'comp-gc-13342821', confirm: true, confirmMissingCnpj: true, reason: 'teste de bloqueio' });
    assert.equal(r.status, 422);
    assert.equal(r.body.code, 'CONFLICTING_CNPJ_MERGE_BLOCKED');
    assert.equal((await s.store.get('hsp-904'))!.status, 'PENDENTE');
    assert.equal(s.repo.listCrmRecordAudit({ action: 'MERGE' }).total, 0);
    // CNPJ inválido do HubSpot também não casa com CNPJ cadastrado diferente
    const inv = await s.call('POST', BASE + '/hsp-905/merge', s.admin, { targetCompanyId: 'comp-outra', confirm: true, confirmMissingCnpj: true, reason: 'teste' });
    assert.equal(inv.body.code, 'CONFLICTING_CNPJ_MERGE_BLOCKED');
  });

  it('exige confirm, confirmMissingCnpj (sem CNPJ) e motivo', async () => {
    const s = setup();
    const url = BASE + '/hsp-16184612419/merge';
    const a = await s.call('POST', url, s.admin, { targetCompanyId: 'comp-gc-13342821' });
    assert.equal(a.status, 422);
    assert.equal(a.body.code, 'CONFIRMATION_REQUIRED');
    const b = await s.call('POST', url, s.admin, { targetCompanyId: 'comp-gc-13342821', confirm: true });
    assert.equal(b.status, 422);
    assert.equal(b.body.code, 'MISSING_CNPJ_CONFIRMATION_REQUIRED');
    assert.equal(b.body.requiresConfirmation, true);
    const b2 = await s.call('POST', url, s.admin, { targetCompanyId: 'comp-gc-13342821', confirm: 'true', confirmMissingCnpj: 'true', reason: 'abc' });
    assert.equal(b2.body.code, 'CONFIRMATION_REQUIRED', 'string "true" não vale como confirmação');
    const c = await s.call('POST', url, s.admin, { targetCompanyId: 'comp-gc-13342821', confirm: true, confirmMissingCnpj: true, reason: ' ' });
    assert.equal(c.status, 400);
    assert.equal(c.body.code, 'REASON_REQUIRED');
    assert.equal((await s.store.get('hsp-16184612419'))!.status, 'PENDENTE');
    assert.equal(s.repo.getCompanyById('comp-gc-13342821')!.domain, null);
  });

  it('merge da Arklok: completa só vazios, mantém CNPJ, liga contatos sem trocar dono, histórico e auditoria', async () => {
    const s = setup();
    const before = s.repo.getCompanyById('comp-gc-13342821')!;
    const r = await s.call('POST', BASE + '/hsp-16184612419/merge', s.admin, {
      targetCompanyId: 'comp-gc-13342821', confirm: true, confirmMissingCnpj: true, reason: 'Mesma empresa (domínio dos contatos)',
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.alreadyApplied, false);
    const after = s.repo.getCompanyById('comp-gc-13342821')!;
    assert.equal(after.cnpj, before.cnpj, 'CNPJ intocado');
    assert.equal(after.name, before.name, 'nome intocado');
    assert.equal(after.state, 'SP', 'campo preenchido não é sobrescrito');
    assert.equal(after.domain, 'arklok.com.br');
    assert.equal(after.city, 'Barueri');
    assert.equal(after.ownerName, before.ownerName, 'dono da empresa intocado');
    const cp = after.customProperties as any;
    assert.equal(cp.phone, '11 4000-0000');
    assert.equal(cp.hubspotId, '16184612419');
    assert.deepEqual(cp.hubspotMergedIds, ['16184612419']);
    assert.equal(cp.hubspotMergedRecords['16184612419'].name, 'Arklok');
    assert.equal(cp.hubspotMergedRecords['16184612419'].properties.hs_lastmodifieddate, '2026-07-16T14:53:44.449Z');

    // contatos: Bruno (sem empresa) é ligado e mantém o dono; Carla (outra empresa) não é movida; Ana já estava.
    const bruno = s.repo.getContactById('cont-hs-c2')!;
    assert.equal(bruno.companyId, 'comp-gc-13342821');
    assert.equal(bruno.ownerId, 'owner-marcello');
    assert.equal(s.repo.getContactById('cont-hs-c3')!.companyId, 'comp-outra');
    assert.equal(s.repo.getContactById('cont-hs-c1')!.ownerId, 'owner-evelyn');
    const res = r.body.data.pending.resolution;
    assert.deepEqual(res.contactsLinked, ['cont-hs-c2']);
    assert.deepEqual(res.contactsAlreadyLinked, ['cont-hs-c1']);
    assert.deepEqual(res.contactsLinkedElsewhere, ['cont-hs-c3']);
    assert.deepEqual(res.contactsNotFound, ['c4']);

    // histórico HubSpot na timeline
    const evts = s.repo.listTimelineEvents().filter((e) => e.companyId === 'comp-gc-13342821' && (e.metadata as any).source === 'HUBSPOT');
    assert.equal(evts.length, 3, 'criação no HubSpot + negócio + merge');
    const deal = evts.find((e) => (e.metadata as any).hubspotDealId === 'd1')!;
    assert.equal(deal.createdAt, '2024-02-01T12:00:00.000Z');
    assert.equal(s.repo.listDeals().filter((d) => (d.customProperties as any)?.hubspotDealId === 'd1').length, 0, 'não cria negócio');

    // auditoria: quem aprovou, motivo, antes/depois
    const aud = s.repo.listCrmRecordAudit({ action: 'MERGE', entityId: 'comp-gc-13342821' });
    assert.equal(aud.total, 1);
    const e = aud.data[0];
    assert.equal(e.actorEmail, 'cce5.adm@setatelecom.com.br');
    assert.equal(e.actorName, 'Admin CCE5');
    assert.match(e.details || '', /Motivo: Mesma empresa/);
    assert.equal((e.metadata as any).reason, 'Mesma empresa (domínio dos contatos)');
    assert.equal((e.metadata as any).source, 'HUBSPOT_PENDING');
    assert.ok(e.changes!.some((c) => c.field === 'domain' && c.before === null && c.after === 'arklok.com.br'));
    assert.deepEqual((e.metadata as any).contactsLinked, [{ contactId: 'cont-hs-c2', before: null, after: 'comp-gc-13342821' }]);
    assert.equal((await s.store.get('hsp-16184612419'))!.status, 'MESCLADO');
  });

  it('é idempotente: repetir não duplica timeline nem auditoria; outro destino => 409', async () => {
    const s = setup();
    const body = { targetCompanyId: 'comp-gc-13342821', confirm: true, confirmMissingCnpj: true, reason: 'mesma empresa' };
    const url = BASE + '/hsp-16184612419/merge';
    assert.equal((await s.call('POST', url, s.admin, body)).status, 200);
    const nEvt = s.repo.listTimelineEvents().length;
    const nAud = s.repo.listCrmRecordAudit({ limit: 1000 }).total;
    const again = await s.call('POST', url, s.admin, body);
    assert.equal(again.status, 200);
    assert.equal(again.body.data.alreadyApplied, true);
    assert.equal(s.repo.listTimelineEvents().length, nEvt);
    assert.equal(s.repo.listCrmRecordAudit({ limit: 1000 }).total, nAud);
    const other = await s.call('POST', url, s.admin, { ...body, targetCompanyId: 'comp-sem-cnpj' });
    assert.equal(other.status, 409);
    assert.equal(other.body.code, 'PENDING_ALREADY_RESOLVED');
  });

  it('idempotente mesmo se a fila não registrou o resultado (marcador na empresa)', async () => {
    const s = setup();
    const body = { targetCompanyId: 'comp-gc-13342821', confirm: true, confirmMissingCnpj: true, reason: 'mesma empresa' };
    assert.equal((await s.call('POST', BASE + '/hsp-16184612419/merge', s.admin, body)).status, 200);
    // simula a fila perdida (recarga a partir do extrato): o pendente volta como PENDENTE
    const fresh = s.queue.find((p) => p.id === 'hsp-16184612419')!;
    const store2 = new MemoryHubspotPendingStore([fresh]);
    setDefaultHubspotPendingStore(store2);
    const nEvt = s.repo.listTimelineEvents().length;
    const r = await s.call('POST', BASE + '/hsp-16184612419/merge', s.admin, body);
    assert.equal(r.status, 200);
    assert.equal(r.body.data.alreadyApplied, true);
    assert.equal(s.repo.listTimelineEvents().length, nEvt);
    assert.equal((await store2.get('hsp-16184612419'))!.status, 'MESCLADO');
    // e não pode ir para outra empresa
    const store3 = new MemoryHubspotPendingStore([fresh]);
    setDefaultHubspotPendingStore(store3);
    const x = await s.call('POST', BASE + '/hsp-16184612419/merge', s.admin, { ...body, targetCompanyId: 'comp-sem-cnpj' });
    assert.equal(x.status, 409);
    assert.equal(x.body.code, 'HUBSPOT_ALREADY_LINKED_ELSEWHERE');
  });

  it('versão desatualizada => 409 sem gravar', async () => {
    const s = setup();
    const r = await s.call('POST', BASE + '/hsp-16184612419/merge', s.admin, { targetCompanyId: 'comp-gc-13342821', confirm: true, confirmMissingCnpj: true, reason: 'abc', expectedRowVersion: 99 });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'PENDING_VERSION_CONFLICT');
    assert.equal(s.repo.getCompanyById('comp-gc-13342821')!.domain, null);
  });
});

describe('CCE-5 criar empresa, rejeitar, pular e reabrir', () => {
  it('criar exige CNPJ válido e inexistente; cria com histórico e é idempotente', async () => {
    const s = setup();
    const url = BASE + '/hsp-901/create-company';
    const inv = await s.call('POST', url, s.admin, { cnpj: '11.111.111/1111-11', confirm: true, reason: 'nova' });
    assert.equal(inv.status, 422);
    assert.equal(inv.body.code, 'INVALID_CNPJ');
    const dup = await s.call('POST', url, s.admin, { cnpj: CNPJ_ARK, confirm: true, reason: 'nova' });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.code, 'CNPJ_ALREADY_EXISTS');
    assert.equal(dup.body.existingCompanyId, 'comp-gc-13342821');
    const noConf = await s.call('POST', url, s.admin, { cnpj: CNPJ_NOVO, reason: 'nova' });
    assert.equal(noConf.body.code, 'CONFIRMATION_REQUIRED');
    const ok = await s.call('POST', url, s.admin, { cnpj: CNPJ_NOVO, confirm: true, reason: 'Cliente novo confirmado' });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    const c = s.repo.getCompanyById('comp-hs-901')!;
    assert.equal(c.cnpj, '33.000.167/0001-01');
    assert.equal(c.domain, 'sempar-unico.com.br');
    assert.equal((c.customProperties as any).hubspotId, '901');
    assert.equal(s.repo.listCrmRecordAudit({ action: 'CREATE', entityId: 'comp-hs-901' }).total, 1);
    const again = await s.call('POST', url, s.admin, { cnpj: CNPJ_NOVO, confirm: true, reason: 'Cliente novo confirmado' });
    assert.equal(again.status, 200);
    assert.equal(again.body.data.alreadyApplied, true);
    assert.equal(s.repo.listCompanies().filter((x) => x.id === 'comp-hs-901').length, 1);
  });

  it('CNPJ repetido: não aceita CNPJ diferente do válido do HubSpot', async () => {
    const s = setup();
    const r = await s.call('POST', BASE + '/hsp-902/create-company', s.admin, { cnpj: CNPJ_NOVO, confirm: true, reason: 'x y z' });
    assert.equal(r.status, 422);
    assert.equal(r.body.code, 'CNPJ_DIFFERS_FROM_HUBSPOT');
  });

  it('rejeitar exige motivo; pular e reabrir são auditados e idempotentes', async () => {
    const s = setup();
    const url = BASE + '/hsp-900';
    assert.equal((await s.call('POST', url + '/reject', s.admin, {})).body.code, 'REASON_REQUIRED');
    const sk = await s.call('POST', url + '/skip', s.admin, {});
    assert.equal(sk.status, 200);
    assert.equal(sk.body.data.pending.status, 'PULADO');
    assert.equal((await s.call('POST', url + '/skip', s.admin, {})).body.data.alreadyApplied, true);
    const rj = await s.call('POST', url + '/reject', s.admin, { reason: 'Não é cliente' });
    assert.equal(rj.body.data.pending.status, 'REJEITADO');
    const blocked = await s.call('POST', url + '/merge', s.admin, { targetCompanyId: 'comp-sem-cnpj', confirm: true, confirmMissingCnpj: true, reason: 'abc' });
    assert.equal(blocked.status, 409);
    const ro = await s.call('POST', url + '/reopen', s.admin, { reason: 'Revisar de novo' });
    assert.equal(ro.body.data.pending.status, 'PENDENTE');
    const auds = s.repo.listCrmRecordAudit({ entityId: 'hsp-900' });
    assert.equal(auds.total, 3);
    assert.ok(auds.data.every((a) => (a.metadata as any).source === 'HUBSPOT_PENDING' && a.actorEmail === 'cce5.adm@setatelecom.com.br'));
    // lista padrão (PENDENTE) volta a mostrar
    const l = await s.call('GET', BASE, s.admin, {}, { q: 'cirurgica' });
    assert.equal(l.body.total, 1);
  });
});

describe('CCE-5 persistência', () => {
  it('tabela própria na migração e fora do crm_state_v1', () => {
    const migrate = readFileSync(path.join(process.cwd(), 'src/db/cli-migrate.ts'), 'utf8');
    assert.match(migrate, /ensureHubspotPendingSchema/);
  });

  it('carga da fila nunca sobrescreve pendentes já resolvidos', async () => {
    const s = setup();
    await s.call('POST', BASE + '/hsp-900/reject', s.admin, { reason: 'Não é cliente' });
    const r = await s.store.upsertMany(s.queue);
    assert.equal(r.preserved, 1);
    assert.equal((await s.store.get('hsp-900'))!.status, 'REJEITADO');
  });
});

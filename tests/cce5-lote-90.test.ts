// CCE-5 lote (15/12/2026): aprovação em lote das sugestões >= 90 — prévia, filtros, aprovação, auditoria.
// Sem rede e sem banco (MemoryHubspotPendingStore).
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { createInMemoryRepository } from '../src/db/repository';
import { CrmApiRouter } from '../src/api/router';
import { MemoryHubspotPendingStore, setDefaultHubspotPendingStore, type HubspotPendingCompany } from '../src/modules/data-health/hubspot-pending-store';
import type { HubspotPendingSuggestion } from '../src/modules/data-health/hubspot-pending-matching';
import { batchConfirmReady, chunkBatchItems } from '../src/app/components/HubspotPendingBatchModal';

const HTTP = { _fromHttpBridge: '1' };
const ALL = { crm: true, erp: true, chamados: true };
const CNPJ_A = '11.222.333/0001-81';
const CNPJ_B = '45.997.418/0001-53';
const CNPJ_SETA = '09.449.088/0001-06';
const CNPJ_SETA_ANTIGO = '14.806.925/0001-32';
const BASE = '/api/data-health/hubspot-pending';
type R = { status: number; body: any };

function sug(companyId: string, score: number, cnpj: string | null): HubspotPendingSuggestion {
  return { companyId, companyName: companyId, companyCnpj: cnpj, companyDomain: null, companyCity: null, companyState: null, score, band: score >= 85 ? 'ALTA' : 'MEDIA', signals: [], requiresMissingCnpjConfirmation: !cnpj };
}

function pend(id: string, over: Partial<HubspotPendingCompany> & { suggestions: HubspotPendingSuggestion[] }): HubspotPendingCompany {
  const now = '2026-12-15T12:00:00.000Z';
  return {
    id: 'hsp-' + id, hubspotId: id, kind: 'SEM_CNPJ', kindReason: 'empresa sem CNPJ', status: 'PENDENTE',
    name: 'Pendente ' + id, domain: null, phone: null, cnpj: null,
    address: { street: null, city: null, state: null, zip: null, country: null },
    hubspotOwnerId: null, hubspotOwnerName: null, properties: {}, contacts: [], contactHubspotIds: [], dealHubspotIds: [],
    history: { hubspotCreatedAt: null, hubspotUpdatedAt: null, contactsCount: 0, dealsCount: 0, dealsAmountTotal: 0, deals: [], engagements: [], summary: '' },
    bestScore: over.suggestions[0]?.score ?? 0, suggestionsComputedAt: now, resolution: null, rowVersion: 1, createdAt: now, updatedAt: now,
    ...over,
  };
}

function setup(items: HubspotPendingCompany[]) {
  const repo = createInMemoryRepository();
  const router = new CrmApiRouter(repo);
  const mk = (email: string, roleId: string, scope: string) => {
    repo.upsertRbacUser({ email, name: email, roleId, scope, enabledModules: ['CRM', 'ERP', 'CHAMADOS'], moduleAccess: ALL } as never);
    for (const t0 = Date.now(); Date.now() === t0; );
    const u = repo.findRbacUserRecord('', email)!;
    return signStiHubSessionToken({ uid: u.id, email: u.email, name: email, roleId, scope, enabledModules: ['CRM', 'ERP', 'CHAMADOS'], moduleAccess: ALL, mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR', iat: Date.now() - 1000, exp: Date.now() + 3_600_000 } as Parameters<typeof signStiHubSessionToken>[0]);
  };
  const admin = mk('lote.adm@setatelecom.com.br', 'SUPER_ADMIN', 'TODOS');
  const vendedor = mk('lote.vend@setatelecom.com.br', 'VENDEDOR_SALES', 'PROPRIOS');
  const store = new MemoryHubspotPendingStore(items);
  setDefaultHubspotPendingStore(store);
  const call = (method: string, p: string, token?: string, body: Record<string, unknown> = {}): Promise<R> =>
    router.dispatch({ method, path: p, query: { ...HTTP, ...(token ? { _sessionToken: token } : {}) }, body } as never) as Promise<R>;
  return { repo, store, admin, vendedor, call };
}

afterEach(() => setDefaultHubspotPendingStore(null));

function scenario() {
  const s = setup([]);
  const co = (id: string, cnpj: string | null) => s.repo.createCompany({ id, name: 'Empresa ' + id, cnpj } as never);
  co('t-ok', CNPJ_A);
  co('t-gap', CNPJ_A);
  co('t-gap2', CNPJ_A);
  co('t-conf', CNPJ_A);
  co('t-seta', CNPJ_SETA);
  co('t-seta2', CNPJ_SETA_ANTIGO);
  co('t-dif', CNPJ_B);
  co('t-disp', CNPJ_A);
  co('t-89', CNPJ_A);
  co('t-fail', CNPJ_A);
  s.repo.createContact({ id: 'cont-hs-k1', firstName: 'K', lastName: 'Um', email: 'k1@x.com', companyId: null, ownerId: 'o1', customProperties: { hubspotId: 'k1' } } as never);
  const items = [
    pend('ok', { suggestions: [sug('t-ok', 96, CNPJ_A), sug('t-gap2', 80, CNPJ_A)], contactHubspotIds: ['k1'], dealHubspotIds: ['d1', 'd2'] }),
    pend('gap', { suggestions: [sug('t-gap', 92, CNPJ_A), sug('t-gap2', 85, CNPJ_A)] }),
    pend('conf', { kind: 'CONFLITO', suggestions: [sug('t-conf', 99, CNPJ_A)] }),
    pend('rep', { kind: 'CNPJ_REPETIDO', cnpj: CNPJ_A, suggestions: [sug('t-conf', 99, CNPJ_A)] }),
    pend('inv', { kind: 'CNPJ_INVALIDO', suggestions: [sug('t-conf', 95, CNPJ_A)] }),
    pend('seta', { suggestions: [sug('t-seta', 98, CNPJ_SETA)] }),
    pend('seta2', { suggestions: [sug('t-seta2', 97, CNPJ_SETA_ANTIGO)] }),
    pend('dif', { cnpj: CNPJ_A, suggestions: [sug('t-dif', 95, CNPJ_B)] }),
    pend('disp1', { suggestions: [sug('t-disp', 94, CNPJ_A)] }),
    pend('disp2', { suggestions: [sug('t-disp', 91, CNPJ_A)] }),
    pend('baixo', { suggestions: [sug('t-89', 89, CNPJ_A)] }),
    pend('resolvido', { status: 'REJEITADO', suggestions: [sug('t-89', 99, CNPJ_A)] }),
    pend('sumiu', { suggestions: [sug('t-nao-existe', 99, CNPJ_A)] }),
  ];
  return { ...s, itemsP: items, reload: async () => { for (const p of items) await s.store.upsertMany([p]); } };
}

describe('CCE-5 lote: prévia', () => {
  it('inclui só >= 90 com folga de 10 e exclui por tipo, Seta, CNPJ diferente, destino disputado e destino inexistente', async () => {
    const s = scenario();
    await s.reload();
    const r = await s.call('GET', BASE + '/batch-preview', s.admin);
    assert.equal(r.status, 200);
    const d = r.body.data;
    assert.deepEqual(d.included.map((x: any) => x.id), ['hsp-ok']);
    const byId = Object.fromEntries(d.excluded.map((x: any) => [x.id, x.reason]));
    assert.equal(byId['hsp-gap'], 'SEGUNDA_SUGESTAO_PROXIMA');
    assert.equal(byId['hsp-conf'], 'TIPO_NAO_PERMITIDO');
    assert.equal(byId['hsp-rep'], 'TIPO_NAO_PERMITIDO');
    assert.equal(byId['hsp-inv'], 'TIPO_NAO_PERMITIDO');
    assert.equal(byId['hsp-seta'], 'DESTINO_SETA');
    assert.equal(byId['hsp-seta2'], 'DESTINO_SETA');
    assert.equal(byId['hsp-dif'], 'CNPJ_DIFERENTE');
    assert.equal(byId['hsp-disp1'], 'DESTINO_DISPUTADO');
    assert.equal(byId['hsp-disp2'], 'DESTINO_DISPUTADO');
    assert.equal(byId['hsp-sumiu'], 'DESTINO_INEXISTENTE');
    assert.ok(!('hsp-baixo' in byId) && !('hsp-resolvido' in byId), 'abaixo de 90 e resolvidos não entram na avaliação');
    for (const e of d.excluded) assert.ok(typeof e.reasonLabel === 'string' && e.reasonLabel.length > 5);
    assert.equal(d.counts.included, 1);
    assert.equal(d.counts.contactsToLink, 1);
    assert.equal(d.counts.dealsAffected, 2);
    assert.equal(d.included[0].rowVersion, 1);
    assert.equal(d.included[0].requiresMissingCnpjConfirmation, true);
  });

  it('a prévia é só leitura', async () => {
    const s = scenario();
    await s.reload();
    const before = JSON.stringify(await s.store.list({ status: 'ALL', limit: 500, offset: 0 }));
    const aud = s.repo.listCrmRecordAudit({ limit: 1000 }).total;
    await s.call('GET', BASE + '/batch-preview', s.admin);
    assert.equal(JSON.stringify(await s.store.list({ status: 'ALL', limit: 500, offset: 0 })), before);
    assert.equal(s.repo.listCrmRecordAudit({ limit: 1000 }).total, aud);
  });
});

describe('CCE-5 lote: aprovação', () => {
  const approve = (s: ReturnType<typeof scenario>, token: string | undefined, body: Record<string, unknown>) => s.call('POST', BASE + '/batch-approve', token, body);

  it('exige a alçada de mesclar (vendedor 403, sem sessão 401)', async () => {
    const s = scenario();
    await s.reload();
    const body = { confirm: true, confirmMissingCnpj: true, reason: 'lote de teste', items: [{ id: 'hsp-ok', expectedRowVersion: 1 }] };
    assert.equal((await approve(s, undefined, body)).status, 401);
    assert.equal((await approve(s, s.vendedor, body)).status, 403);
    assert.equal((await s.store.get('hsp-ok'))!.status, 'PENDENTE');
    assert.equal((await s.call('GET', BASE + '/batch-preview', s.vendedor)).status, 403);
  });

  it('exige confirm, motivo, lista e expectedRowVersion; recusa mais de 500 e repetidos', async () => {
    const s = scenario();
    await s.reload();
    const items = [{ id: 'hsp-ok', expectedRowVersion: 1 }];
    assert.equal((await approve(s, s.admin, { confirmMissingCnpj: true, reason: 'lote', items })).body.code, 'CONFIRMATION_REQUIRED');
    assert.equal((await approve(s, s.admin, { confirm: true, confirmMissingCnpj: true, items })).body.code, 'REASON_REQUIRED');
    assert.equal((await approve(s, s.admin, { confirm: true, reason: 'lote de teste' })).body.code, 'BATCH_ITEMS_REQUIRED');
    assert.equal((await approve(s, s.admin, { confirm: true, reason: 'lote de teste', items: [{ id: 'hsp-ok' }] })).body.code, 'BATCH_VERSION_REQUIRED');
    const many = Array.from({ length: 501 }, (_, i) => ({ id: 'hsp-x' + i, expectedRowVersion: 1 }));
    const big = await approve(s, s.admin, { confirm: true, reason: 'lote de teste', items: many });
    assert.equal(big.status, 400);
    assert.equal(big.body.code, 'BATCH_TOO_LARGE');
    const dup = await approve(s, s.admin, { confirm: true, reason: 'lote de teste', items: [items[0], items[0]] });
    assert.equal(dup.body.code, 'BATCH_DUPLICATE_ITEM');
    assert.equal((await s.store.get('hsp-ok'))!.status, 'PENDENTE');
  });

  it('mescla pelo caminho individual, liga contato sem trocar dono e audita o lote', async () => {
    const s = scenario();
    await s.reload();
    const r = await approve(s, s.admin, { confirm: true, confirmMissingCnpj: true, reason: 'aprovado pelo Marcéllo', items: [{ id: 'hsp-ok', expectedRowVersion: 1 }] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.counts.merged, 1);
    assert.equal(r.body.data.counts.contactsLinked, 1);
    assert.equal((await s.store.get('hsp-ok'))!.status, 'MESCLADO');
    const c = s.repo.getContactById('cont-hs-k1')!;
    assert.equal(c.companyId, 't-ok');
    assert.equal(c.ownerId, 'o1');
    const list = s.repo.listCrmRecordAudit({ entityId: r.body.data.batchId }).data;
    assert.equal(list.length, 1);
    assert.equal(list[0].metadata?.kind, 'HUBSPOT_PENDING_BATCH');
    assert.equal((list[0].metadata?.counts as { merged: number }).merged, 1);
    assert.match(String(list[0].details), /aprovado pelo Marcéllo/);
    assert.ok(s.repo.listCrmRecordAudit({ action: 'MERGE', entityId: 't-ok' }).total >= 1, 'registro individual do item');
  });

  it('sem confirmMissingCnpj o item sem CNPJ falha como no merge individual', async () => {
    const s = scenario();
    await s.reload();
    const r = await approve(s, s.admin, { confirm: true, reason: 'lote de teste', items: [{ id: 'hsp-ok', expectedRowVersion: 1 }] });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.results[0].code, 'MISSING_CNPJ_CONFIRMATION_REQUIRED');
    assert.equal((await s.store.get('hsp-ok'))!.status, 'PENDENTE');
  });

  it('recusa itens excluídos (Seta, CNPJ diferente, disputado) mesmo se enviados', async () => {
    const s = scenario();
    await s.reload();
    const r = await approve(s, s.admin, { confirm: true, confirmMissingCnpj: true, reason: 'lote de teste', items: ['hsp-seta', 'hsp-seta2', 'hsp-dif', 'hsp-disp1', 'hsp-conf'].map((id) => ({ id, expectedRowVersion: 1 })) });
    assert.equal(r.status, 200);
    for (const x of r.body.data.results) assert.equal(x.code, 'BATCH_ITEM_NOT_ELIGIBLE', x.id);
    for (const id of ['hsp-seta', 'hsp-seta2', 'hsp-dif', 'hsp-disp1', 'hsp-conf']) assert.equal((await s.store.get(id))!.status, 'PENDENTE');
    assert.equal(s.repo.listCrmRecordAudit({ action: 'MERGE', entityId: 't-seta' }).total, 0);
  });

  it('versão desatualizada falha só naquele item; os outros continuam', async () => {
    const s = scenario();
    await s.reload();
    s.repo.createCompany({ id: 't-ok2', name: 'Empresa t-ok2', cnpj: CNPJ_A } as never);
    const extra = pend('ok2', { suggestions: [sug('t-ok2', 93, CNPJ_A)] });
    await s.store.upsertMany([extra]);
    const r = await approve(s, s.admin, { confirm: true, confirmMissingCnpj: true, reason: 'lote de teste', items: [{ id: 'hsp-ok', expectedRowVersion: 7 }, { id: 'hsp-ok2', expectedRowVersion: 1 }] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const res = Object.fromEntries(r.body.data.results.map((x: any) => [x.id, x]));
    assert.equal(res['hsp-ok'].code, 'PENDING_VERSION_CONFLICT');
    assert.equal(res['hsp-ok2'].status, 'MESCLADO');
    assert.equal((await s.store.get('hsp-ok'))!.status, 'PENDENTE');
    assert.equal((await s.store.get('hsp-ok2'))!.status, 'MESCLADO');
    assert.equal(r.body.data.counts.failed, 1);
    assert.equal(r.body.data.counts.merged, 1);
  });
});

describe('CCE-5 lote: regras da tela', () => {
  it('divide em blocos de 500 e só libera com motivo e confirmação', () => {
    assert.deepEqual(chunkBatchItems(Array.from({ length: 1001 }, (_, i) => i)).map((c) => c.length), [500, 500, 1]);
    assert.equal(batchConfirmReady('ok!', true, false, false, 3), true);
    assert.equal(batchConfirmReady('ok!', false, false, false, 3), false);
    assert.equal(batchConfirmReady('x', true, false, false, 3), false);
    assert.equal(batchConfirmReady('ok!', true, true, false, 3), false);
    assert.equal(batchConfirmReady('ok!', true, true, true, 3), true);
    assert.equal(batchConfirmReady('ok!', true, false, false, 0), false);
  });
});

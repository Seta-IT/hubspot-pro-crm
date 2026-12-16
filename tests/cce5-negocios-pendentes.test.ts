// CCE-5 (15/12/2026): negócios do HubSpot sem empresa (pendentePainel / contatosEmpresasDivergentes)
// e consistência dos SQL da fila em Postgres (sem banco: executor falso).
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { createInMemoryRepository } from '../src/db/repository';
import { CrmApiRouter, TRUSTED_INTERNAL_CONTEXT } from '../src/api/router';
import {
  MemoryHubspotPendingStore,
  PostgresHubspotPendingStore,
  setDefaultHubspotPendingStore,
  type HubspotPendingCompany,
} from '../src/modules/data-health/hubspot-pending-store';

const HTTP = { _fromHttpBridge: '1' };
const ALL = { crm: true, erp: true, chamados: true };
type R = { status: number; body: any };
const BASE = '/api/data-health/hubspot-pending-deals';

function pending(hs: string, over: Partial<HubspotPendingCompany> = {}): HubspotPendingCompany {
  return {
    id: 'hsp-' + hs, hubspotId: hs, kind: 'SEM_CNPJ', kindReason: 'empresa sem CNPJ', status: 'PENDENTE', name: 'Usina ' + hs,
    domain: null, phone: null, cnpj: null, address: { street: null, city: null, state: null, zip: null, country: null },
    hubspotOwnerId: null, hubspotOwnerName: null, properties: {}, contacts: [], contactHubspotIds: [], dealHubspotIds: [],
    history: { hubspotCreatedAt: null, hubspotUpdatedAt: null, contactsCount: 0, dealsCount: 0, dealsAmountTotal: 0, deals: [], engagements: [], summary: '' },
    suggestions: [{ companyId: 'comp-a', companyName: 'Usina A', companyCnpj: null, companyDomain: null, companyCity: null, companyState: null, score: 70, band: 'MEDIA', signals: [], requiresMissingCnpjConfirmation: true }],
    bestScore: 70, suggestionsComputedAt: null, resolution: null, rowVersion: 1, createdAt: 'x', updatedAt: 'x', ...over,
  };
}

function setup() {
  const repo = createInMemoryRepository();
  const router = new CrmApiRouter(repo);
  const mk = (email: string, roleId: string, scope: string) => {
    repo.upsertRbacUser({ email, name: email, roleId, scope, enabledModules: ['CRM', 'ERP', 'CHAMADOS'], moduleAccess: ALL } as never);
    for (const t0 = Date.now(); Date.now() === t0; );
    const u = repo.findRbacUserRecord('', email)!;
    return signStiHubSessionToken({ uid: u.id, email: u.email, name: 'Admin Deals', roleId, scope, enabledModules: ['CRM', 'ERP', 'CHAMADOS'], moduleAccess: ALL, mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR', iat: Date.now() - 1000, exp: Date.now() + 3_600_000 } as Parameters<typeof signStiHubSessionToken>[0]);
  };
  const admin = mk('deals.adm@setatelecom.com.br', 'SUPER_ADMIN', 'TODOS');
  const vend = mk('deals.vend@setatelecom.com.br', 'VENDEDOR_SALES', 'PROPRIOS');
  const a = repo.createCompany({ id: 'comp-a', name: 'Usina A', cnpj: null } as never);
  const b = repo.createCompany({ id: 'comp-b', name: 'B Ltda', cnpj: '11.222.333/0001-81', customProperties: { hubspotId: '200' } } as never);
  const cA = repo.createContact({ firstName: 'X', lastName: 'A', email: 'x@a.com.br', companyId: a.id, ownerId: 'owner-marcello' } as never);
  const cB = repo.createContact({ firstName: 'Y', lastName: 'B', email: 'y@b.com.br', companyId: b.id, ownerId: 'owner-marcello' } as never);
  const pipe = repo.listPipelines()[0];
  const d1 = repo.createDeal({ title: 'Prospecção Usina', value: 1000, pipelineId: pipe.id, stageId: pipe.stages[0].id, companyId: null, ownerId: 'owner-marcello', customProperties: { semEmpresa: true, importSource: 'hubspot', hubspotDealId: '1', pendentePainel: true, hubspotCompanyIdsPendentes: ['100', '200'] } } as never);
  const d2 = repo.createDeal({ title: 'Divergente', value: 500, pipelineId: pipe.id, stageId: pipe.stages[0].id, companyId: null, contactId: cA.id, ownerId: 'owner-marcello', customProperties: { semEmpresa: true, hubspotDealId: '2', contatosEmpresasDivergentes: true } } as never);
  (repo.getDealById(d2.id) as any).contactIds = [cA.id, cB.id];
  const d3 = repo.createDeal({ title: 'Normal', value: 1, pipelineId: pipe.id, stageId: pipe.stages[0].id, companyId: null } as never);
  const store = new MemoryHubspotPendingStore([pending('100')]);
  setDefaultHubspotPendingStore(store);
  const call = (method: string, p: string, token?: string, body: Record<string, unknown> = {}, extra: Record<string, string> = {}): Promise<R> =>
    router.dispatch({ method, path: p, query: { ...HTTP, ...extra, ...(token ? { _sessionToken: token } : {}) }, body } as never) as Promise<R>;
  return { repo, router, admin, vend, d1, d2, d3, call };
}

afterEach(() => setDefaultHubspotPendingStore(null));

describe('CCE-5 negócios sem empresa', () => {
  it('lista só os marcados, com candidatas (empresa do HubSpot no STI, fila e empresas dos contatos)', async () => {
    const s = setup();
    const r = await s.call('GET', BASE, s.admin);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.data.map((x: any) => x.title), ['Divergente', 'Prospecção Usina']);
    const p = r.body.data.find((x: any) => x.title === 'Prospecção Usina');
    assert.deepEqual(p.reasons, ['EMPRESAS_HUBSPOT_PENDENTES']);
    assert.ok(p.candidates.some((c: any) => c.source === 'EMPRESA_HUBSPOT_NO_STI' && c.companyId === 'comp-b'));
    assert.ok(p.candidates.some((c: any) => c.source === 'FILA_PENDENTES' && c.pendingId === 'hsp-100' && c.pendingTopSuggestion.companyId === 'comp-a'));
    const dv = r.body.data.find((x: any) => x.title === 'Divergente');
    assert.deepEqual(dv.candidates.map((c: any) => c.companyId).sort(), ['comp-a', 'comp-b']);
    assert.equal((await s.call('GET', BASE, s.vend)).status, 403);
    assert.equal((await s.call('GET', BASE)).status, 401);
  });

  it('escolher a empresa exige confirm e motivo; só muda empresa e marcadores; auditado e idempotente', async () => {
    const s = setup();
    const url = BASE + '/' + s.d1.id + '/assign-company';
    assert.equal((await s.call('POST', url, s.admin, { companyId: 'comp-b' })).body.code, 'CONFIRMATION_REQUIRED');
    assert.equal((await s.call('POST', url, s.admin, { companyId: 'comp-b', confirm: true })).body.code, 'REASON_REQUIRED');
    assert.equal((await s.call('POST', url, s.admin, { companyId: 'nao-existe', confirm: true, reason: 'abc' })).status, 404);
    const before = { ...s.repo.getDealById(s.d1.id)! };
    const ok = await s.call('POST', url, s.admin, { companyId: 'comp-b', confirm: true, reason: 'Empresa certa' });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const after = s.repo.getDealById(s.d1.id)!;
    assert.equal(after.companyId, 'comp-b');
    assert.equal(after.value, before.value);
    assert.equal(after.tcv, before.tcv);
    assert.equal(after.stageId, before.stageId);
    assert.equal(after.status, before.status);
    assert.equal(after.ownerId, before.ownerId);
    const cp = after.customProperties as any;
    assert.equal(cp.pendentePainel, false);
    assert.equal(cp.painelPendentesResolucao.companyId, 'comp-b');
    assert.equal(cp.painelPendentesResolucao.previousFlags.pendentePainel, true);
    assert.deepEqual(cp.hubspotCompanyIdsPendentes, ['100', '200'], 'lista original preservada');
    const aud = s.repo.listCrmRecordAudit({ entityType: 'DEAL', entityId: s.d1.id });
    assert.equal(aud.total, 1);
    assert.equal(aud.data[0].actorEmail, 'deals.adm@setatelecom.com.br');
    assert.ok(aud.data[0].changes!.some((c) => c.field === 'companyId' && c.before === null && c.after === 'comp-b'));
    const again = await s.call('POST', url, s.admin, { companyId: 'comp-b', confirm: true, reason: 'Empresa certa' });
    assert.equal(again.body.data.alreadyApplied, true);
    assert.equal(s.repo.listCrmRecordAudit({ entityType: 'DEAL', entityId: s.d1.id }).total, 1);
    assert.equal((await s.call('POST', url, s.admin, { companyId: 'comp-a', confirm: true, reason: 'troca' })).status, 409);
    // some da lista padrão
    const l = await s.call('GET', BASE, s.admin);
    assert.deepEqual(l.body.data.map((x: any) => x.title), ['Divergente']);
    // negócio sem marcador não entra no painel
    assert.equal((await s.call('POST', BASE + '/' + s.d3.id + '/assign-company', s.admin, { companyId: 'comp-a', confirm: true, reason: 'abc' })).body.code, 'DEAL_NOT_PENDING');
  });
});

describe('CCE-5 fila em Postgres: placeholders e parâmetros batem', () => {
  it('cada consulta usa exatamente os parâmetros enviados', async () => {
    const seen: Array<{ text: string; params: unknown[] }> = [];
    const db = {
      async query(text: string, params: unknown[] = []) {
        seen.push({ text, params: [...params] });
        if (/^SELECT COUNT/.test(text)) return { rows: [{ n: 0 }] };
        if (/RETURNING \(xmax = 0\)/.test(text)) return { rows: [{ inserted: true }] };
        if (/^\s*UPDATE/.test(text)) return { rows: [{ data: params[9], row_version: 2, updated_at: new Date() }] };
        return { rows: [] };
      },
    };
    const st = new PostgresHubspotPendingStore(db);
    const item = pending('100');
    await st.list({ status: 'PENDENTE', kind: 'SEM_CNPJ', hasSuggestion: true, band: 'MEDIA', q: 'São Paulo 1234', sort: 'score', limit: 10, offset: 0 });
    await st.get('hsp-100');
    await st.counts();
    await st.upsertMany([item]);
    const upd = await st.update('hsp-100', 1, { ...item, status: 'PULADO' });
    assert.equal(upd!.rowVersion, 2);
    for (const q of seen) {
      const nums = [...q.text.matchAll(/\$(\d+)/g)].map((m) => Number(m[1]));
      const max = nums.length ? Math.max(...nums) : 0;
      assert.equal(max, q.params.length, 'placeholders x parâmetros: ' + q.text.slice(0, 60));
      for (let i = 1; i <= max; i++) assert.ok(nums.includes(i), 'parâmetro $' + i + ' sem uso: ' + q.text.slice(0, 60));
    }
    const listQ = seen.find((q) => /ORDER BY/.test(q.text))!;
    assert.ok(listQ.params.includes('%sao%') && listQ.params.includes('%paulo%'), 'busca sem acento no SQL');
  });
});


describe('CCE-5 revisão da Nova (viewer, motivo longo, candidata ainda na fila)', () => {
  function semMerge(s: ReturnType<typeof setup>) {
    // Vendedor com carteira TODOS: vê a base inteira, mas o perfil não tem canMergeCrmRecords.
    const email = 'deals.semmerge@setatelecom.com.br';
    s.repo.upsertRbacUser({ email, name: email, roleId: 'VENDEDOR_SALES', scope: 'TODOS', enabledModules: ['CRM', 'ERP', 'CHAMADOS'], moduleAccess: ALL } as never);
    for (const t0 = Date.now(); Date.now() === t0; );
    const u = s.repo.findRbacUserRecord('', email)!;
    return signStiHubSessionToken({ uid: u.id, email: u.email, name: 'Sem Merge', roleId: 'VENDEDOR_SALES', scope: 'TODOS', enabledModules: ['CRM', 'ERP', 'CHAMADOS'], moduleAccess: ALL, mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR', iat: Date.now() - 1000, exp: Date.now() + 3_600_000 } as Parameters<typeof signStiHubSessionToken>[0]);
  }

  it('item 1: listas trazem viewer.canDecide (admin true; sem alçada de mesclar false; interno true)', async () => {
    const s = setup();
    const a1 = await s.call('GET', '/api/data-health/hubspot-pending', s.admin);
    assert.equal(a1.status, 200);
    assert.deepEqual(a1.body.viewer, { canDecide: true });
    const a2 = await s.call('GET', BASE, s.admin);
    assert.deepEqual(a2.body.viewer, { canDecide: true });
    const tok = semMerge(s);
    const n1 = await s.call('GET', '/api/data-health/hubspot-pending', tok);
    assert.equal(n1.status, 200);
    assert.equal(n1.body.viewer.canDecide, false);
    const n2 = await s.call('GET', BASE, tok);
    assert.equal(n2.status, 200);
    assert.equal(n2.body.viewer.canDecide, false);
    // coerente com o servidor: a mesma sessão não consegue decidir
    const deny = await s.call('POST', '/api/data-health/hubspot-pending/hsp-100/skip', tok, { reason: 'sem alçada', confirm: true });
    assert.equal(deny.status, 403);
    assert.equal(deny.body.code, 'CRM_MERGE_FORBIDDEN');
    // chamada interna (sem a ponte HTTP), como os jobs do servidor
    const internal = (await s.router.dispatch({ method: 'GET', path: '/api/data-health/hubspot-pending', query: {}, body: {}, context: TRUSTED_INTERNAL_CONTEXT } as never)) as R;
    assert.equal(internal.status, 200);
    assert.equal(internal.body.viewer.canDecide, true);
  });

  it('item 2: motivo com mais de 1.000 caracteres => 400 REASON_TOO_LONG, sem gravar nada', async () => {
    const s = setup();
    const longo = 'x'.repeat(1001);
    const m = await s.call('POST', '/api/data-health/hubspot-pending/hsp-100/merge', s.admin, { targetCompanyId: 'comp-a', confirm: true, confirmMissingCnpj: true, reason: longo });
    assert.equal(m.status, 400);
    assert.equal(m.body.code, 'REASON_TOO_LONG');
    assert.equal(m.body.maxLength, 1000);
    assert.equal(m.body.length, 1001);
    const det = await s.call('GET', '/api/data-health/hubspot-pending/hsp-100', s.admin);
    assert.equal(det.body.data.status, 'PENDENTE');
    const sk = await s.call('POST', '/api/data-health/hubspot-pending/hsp-100/skip', s.admin, { reason: longo });
    assert.equal(sk.body.code, 'REASON_TOO_LONG');
    const as = await s.call('POST', BASE + '/' + s.d1.id + '/assign-company', s.admin, { companyId: 'comp-b', confirm: true, reason: longo });
    assert.equal(as.status, 400);
    assert.equal(as.body.code, 'REASON_TOO_LONG');
    assert.equal(s.repo.getDealById(s.d1.id)!.companyId ?? null, null);
    // exatamente 1.000 continua aceito
    const ok = await s.call('POST', BASE + '/' + s.d1.id + '/assign-company', s.admin, { companyId: 'comp-b', confirm: true, reason: 'y'.repeat(1000) });
    assert.equal(ok.status, 200);
    assert.equal(s.repo.getDealById(s.d1.id)!.customProperties?.painelPendentesResolucao && (s.repo.getDealById(s.d1.id)!.customProperties as any).painelPendentesResolucao.reason.length, 1000);
  });

  it('item 6: candidata da fila marcada candidateStillPending; assign avisa e não resolve o pendente', async () => {
    const s = setup();
    const v = await s.call('GET', BASE + '/' + s.d1.id, s.admin);
    assert.equal(v.status, 200);
    const fila = v.body.data.candidates.find((c: any) => c.source === 'FILA_PENDENTES');
    assert.equal(fila.candidateStillPending, true);
    assert.equal(v.body.data.hasCandidatesStillPending, true);
    const noSti = v.body.data.candidates.find((c: any) => c.source === 'EMPRESA_HUBSPOT_NO_STI');
    assert.equal(noSti.candidateStillPending, false);
    const r = await s.call('POST', BASE + '/' + s.d1.id + '/assign-company', s.admin, { companyId: 'comp-a', confirm: true, reason: 'usar a sugestão da fila' });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.candidateStillPending, true);
    assert.equal(r.body.data.warnings[0].code, 'CANDIDATE_STILL_PENDING');
    assert.deepEqual(r.body.data.warnings[0].pendingIds, ['hsp-100']);
    const p = await s.call('GET', '/api/data-health/hubspot-pending/hsp-100', s.admin);
    assert.equal(p.body.data.status, 'PENDENTE');
    assert.equal(p.body.data.resolution, null);
    const audit = s.repo.listCrmRecordAudit({ entityType: 'DEAL', limit: 100 }).data;
    const e = audit.find((x: any) => x.metadata?.kind === 'DEAL_COMPANY_ASSIGN') as any;
    assert.ok(e, 'auditoria do vínculo');
    assert.equal(e.metadata.candidateStillPending, true);
    assert.deepEqual(e.metadata.stillPendingIds, ['hsp-100']);
    // empresa que não vem da fila => sem aviso
    const s2 = setup();
    const r2 = await s2.call('POST', BASE + '/' + s2.d1.id + '/assign-company', s2.admin, { companyId: 'comp-b', confirm: true, reason: 'empresa do HubSpot já no STI' });
    assert.equal(r2.body.data.candidateStillPending, false);
    assert.deepEqual(r2.body.data.warnings, []);
  });
});

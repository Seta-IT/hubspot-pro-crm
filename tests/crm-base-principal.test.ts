import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { CrmApiRouter } from '../src/api/router';
import { createInMemoryRepository, type CrmRepository } from '../src/db/repository';
import type { Company, CrmDatabaseState } from '../src/db/types';
import {
  SETA_COMPANY_ID,
  filterCompaniesByBase,
  getCompanyBase,
  isMergeLockedCompany,
  parseCompanyBaseFilter,
} from '../src/modules/crm-base/company-base';
import {
  CompanyMergeBlockedError,
  checkCompanyMerge,
  orientCompanyMerge,
  parseCompanyResolution,
  repointCompanyReferences,
  suggestCompaniesForDeal,
  suggestCounterparts,
} from '../src/modules/crm-base/company-unification';
import { DataHealthService } from '../src/modules/data-health/health-service';
import { findCompanyForProposal, linkProposalToCrmDeal } from '../src/modules/deals/create-deal-from-proposal';
import { mergeGcCompanies } from '../src/modules/erp/gestaoclick-merge';
import { filterCompaniesForPicker } from '../src/app/lib/company-search';
import {
  buildCompanyChoice,
  canUnify,
  nextFocusIndex,
  noneLabel,
  suggestionIntroText,
  unifyConfirmText,
  visibleSuggestionActions,
  type CompanySuggestionItem,
} from '../src/app/lib/company-suggestion-ui';
import { mergesLoadErrorText, movedSummary } from '../src/app/components/company-record/CompanyMergesPanel';
import { getProposalsByCompanyIds, getProposalsByIds, type PgQ } from '../src/db/proposal-store';
import { publicSignal, restoreAssociatedCompanyIds } from '../src/modules/crm-base/company-unification';

const HTTP = { _fromHttpBridge: '1' };
const saved: Record<string, string | undefined> = {};
before(() => {
  saved.S = process.env.STI_HUB_SESSION_SECRET;
  process.env.STI_HUB_SESSION_SECRET = process.env.STI_HUB_SESSION_SECRET || 's'.repeat(48);
});
after(() => {
  if (saved.S === undefined) delete process.env.STI_HUB_SESSION_SECRET;
  else process.env.STI_HUB_SESSION_SECRET = saved.S;
});

const session = (repo: CrmRepository, uid = 'usr-seta-01', extra: Record<string, unknown> = {}) => {
  const r = repo.findRbacUserRecord(uid, '')!;
  return {
    ...HTTP,
    _sessionToken: signStiHubSessionToken({
      uid: r.id,
      email: r.email,
      name: r.name,
      roleId: r.roleId,
      scope: r.scope,
      enabledModules: ['CRM', 'ERP', 'CHAMADOS'],
      moduleAccess: { crm: true, erp: true, chamados: true },
      mfaVerified: true,
      mfaMethod: 'TOTP_AUTHENTICATOR',
      erpRole: uid === 'usr-seta-01' ? 'ERP_ADMIN' : 'ERP_COMMERCIAL',
      iat: Date.now() - 1000,
      exp: Date.now() + 3_600_000,
      ...extra,
    } as Parameters<typeof signStiHubSessionToken>[0]),
  };
};

const call = (router: CrmApiRouter, repo: CrmRepository, method: string, path: string, body?: Record<string, unknown>, q: Record<string, string> = {}, uid = 'usr-seta-01') =>
  router.dispatch({ method, path, body: body || {}, query: { ...session(repo, uid), ...q } } as never);

const gcCompany = (repo: CrmRepository, gcId: string, name: string, cnpj?: string | null) =>
  repo.createCompany({ id: 'comp-gc-' + gcId, name, cnpj: cnpj || undefined, customProperties: { gestaoClickClientId: gcId } });

const stateOf = (repo: CrmRepository) => (repo as unknown as { state: CrmDatabaseState }).state;

describe('Base principal (A): getCompanyBase e filtros', () => {
  it('ligada ao ERP é PRINCIPAL (gestaoClickClientId ou id comp-gc-); crmBase marca a mão; ERP sempre vence', () => {
    assert.equal(getCompanyBase({ id: 'comp-gc-123' }), 'PRINCIPAL');
    assert.equal(getCompanyBase({ id: 'comp-1', customProperties: { gestaoClickClientId: '77' } }), 'PRINCIPAL');
    assert.equal(getCompanyBase({ id: 'comp-1' }), 'SECUNDARIA');
    assert.equal(getCompanyBase({ id: 'comp-1', customProperties: { crmBase: 'PRINCIPAL' } }), 'PRINCIPAL');
    assert.equal(getCompanyBase({ id: 'comp-gc-9', customProperties: { crmBase: 'SECUNDARIA' } }), 'PRINCIPAL');
    assert.equal(getCompanyBase(null), 'SECUNDARIA');
    assert.equal(parseCompanyBaseFilter('secundária'), 'SECUNDARIA');
    assert.equal(parseCompanyBaseFilter('Principal'), 'PRINCIPAL');
    assert.equal(parseCompanyBaseFilter('xyz'), 'TODAS');
    const list = [{ id: 'comp-gc-1' }, { id: 'comp-2' }];
    assert.deepEqual(filterCompaniesByBase(list, 'PRINCIPAL').map((c) => c.id), ['comp-gc-1']);
    assert.deepEqual(filterCompaniesByBase(list, 'SECUNDARIA').map((c) => c.id), ['comp-2']);
    assert.equal(filterCompaniesByBase(list, 'TODAS').length, 2);
  });

  it('a Seta fica travada para merge por id e por CNPJ', () => {
    assert.equal(isMergeLockedCompany({ id: SETA_COMPANY_ID }), true);
    assert.equal(isMergeLockedCompany({ id: 'comp-x', cnpj: '09.449.088/0001-06' }), true);
    assert.equal(isMergeLockedCompany({ id: 'comp-x', cnpj: '11.222.333/0001-81' }), false);
  });

  it('GET /api/companies?base= e /api/companies/list filtram e trazem o campo base; seletor filtra por base', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const p = gcCompany(repo, '880001', 'Base Principal Teste ZZ');
    const s = repo.createCompany({ name: 'Base Secundaria Teste ZZ' });
    const princ = await call(router, repo, 'GET', '/api/companies', undefined, { base: 'principal' });
    assert.equal(princ.status, 200, JSON.stringify(princ.body).slice(0, 300));
    const pr = (princ.body as { data: Array<{ id: string; base: string }> }).data;
    assert.ok(pr.some((c) => c.id === p.id));
    assert.ok(!pr.some((c) => c.id === s.id));
    assert.ok(pr.every((c) => c.base === 'PRINCIPAL'));
    const sec = await call(router, repo, 'GET', '/api/companies', undefined, { base: 'secundaria' });
    const sr = (sec.body as { data: Array<{ id: string }> }).data;
    assert.ok(sr.some((c) => c.id === s.id) && !sr.some((c) => c.id === p.id));
    const list = await call(router, repo, 'GET', '/api/companies/list', undefined, { base: 'SECUNDARIA', pageSize: '200' });
    assert.equal(list.status, 200, JSON.stringify(list.body).slice(0, 300));
    const raw = JSON.stringify(list.body);
    assert.ok(raw.includes(s.id));
    assert.equal(raw.includes(p.id), false);
    const all = repo.listCompanies();
    assert.ok(filterCompaniesForPicker(all, 'Base', 50, 'PRINCIPAL').every((c) => getCompanyBase(c) === 'PRINCIPAL'));
    assert.ok(filterCompaniesForPicker(all, 'Teste ZZ', 50, 'SECUNDARIA').some((c) => c.id === s.id));
    assert.equal(filterCompaniesForPicker(all, 'Teste ZZ', 50).length, 2);
  });
});

describe('Base principal (B): sugestão com confirmação', () => {
  const mk = (id: string, name: string, cnpj?: string, extra: Partial<Company> = {}) =>
    ({ id, name, cnpj: cnpj || null, domain: null, customProperties: {}, ...extra }) as unknown as Company;

  it('nunca sugere CNPJ diferente, domínio sozinho não sugere e a Seta nunca é candidata', () => {
    const companies = [
      mk('comp-a', 'Alfa Redes Ltda', '11.222.333/0001-81'),
      mk('comp-b', 'Alfa Redes Ltda', '04.252.011/0001-10'),
      mk('comp-c', 'Outra Coisa SA', null as unknown as string, { domain: 'alfaredes.com.br' } as Partial<Company>),
      mk(SETA_COMPANY_ID, 'Alfa Redes Ltda', '09.449.088/0001-06'),
    ];
    const s = suggestCompaniesForDeal({ companies, name: 'Alfa Redes Ltda', cnpj: '11.222.333/0001-81', domain: 'alfaredes.com.br' });
    const ids = s.map((x) => x.companyId);
    assert.ok(ids.includes('comp-a'));
    assert.equal(ids.includes('comp-b'), false);
    assert.equal(ids.includes('comp-c'), false);
    assert.equal(ids.includes(SETA_COMPANY_ID), false);
    assert.ok(s[0].note.length > 0);
    const onlyDomain = suggestCompaniesForDeal({ companies, name: 'Nada Parecido', domain: 'alfaredes.com.br' });
    assert.equal(onlyDomain.length, 0);
  });

  it('empresa secundária escolhida => sugere a principal correspondente', () => {
    const sec = mk('comp-sec', 'Gama Fibra Telecom');
    const pri = mk('comp-gc-55', 'Gama Fibra Telecom Ltda', '11.222.333/0001-81', { customProperties: { gestaoClickClientId: '55' } } as Partial<Company>);
    const other = mk('comp-sec2', 'Gama Fibra Telecom');
    const s = suggestCounterparts(sec, [sec, pri, other], []);
    assert.deepEqual(s.map((x) => x.companyId), ['comp-gc-55']);
    assert.equal(s[0].base, 'PRINCIPAL');
    assert.equal(s[0].requiresMissingCnpjConfirmation, true);
  });

  it('proposta sem CNPJ não casa por nome nem cria empresa sozinha; sugere com nota', () => {
    const repo = createInMemoryRepository();
    const existing = repo.createCompany({ name: 'Delta Conectividade Ltda' });
    assert.equal(findCompanyForProposal(repo.listCompanies(), { companyName: 'delta conectividade ltda' }), undefined);
    const before = repo.listCompanies().length;
    const result = linkProposalToCrmDeal(repo, repo.createProposal({ title: 'P', companyName: 'Delta Conectividade Ltda', totalContractValue: 100 }));
    assert.equal(result.company, null);
    assert.equal(result.companyCreated, false);
    assert.equal(repo.listCompanies().length, before);
    assert.equal(result.deal.companyId || null, null);
    const sugg = (result as unknown as { companySuggestions?: Array<{ companyId: string }> }).companySuggestions || [];
    assert.ok(sugg.some((x) => x.companyId === existing.id));
  });

  it('parseCompanyResolution valida ação e ids', () => {
    assert.deepEqual(parseCompanyResolution(undefined), { ok: true, value: null });
    assert.equal(parseCompanyResolution({ action: 'xx' }).ok, false);
    assert.equal(parseCompanyResolution({ action: 'USE' }).ok, false);
    assert.equal(parseCompanyResolution({ action: 'MERGE', companyId: 'a b' }).ok, false);
    const ok = parseCompanyResolution({ action: 'merge', companyId: 'comp-1', withCompanyId: 'comp-2', confirmMissingCnpj: true });
    assert.ok(ok.ok && ok.value?.action === 'MERGE' && ok.value.confirmMissingCnpj === true);
  });

  it('ERP: resolve-company CREATE cria a empresa e o contato só com a confirmação', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const res = await call(router, repo, 'POST', '/api/erp/proposals', {
      title: 'Orçamento novo cliente', companyName: 'Cliente Recém Chegado ZY', contactName: 'Lia Nova', contactEmail: 'lia.nova@clientezy.example', createCrmDeal: true,
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const body = res.body as { data: { id: string; companyId?: string | null }; crmDeal: { id: string; companyId?: string | null } };
    assert.equal(body.crmDeal.companyId || null, null);
    assert.equal(repo.listCompanies().some((c) => c.name === 'Cliente Recém Chegado ZY'), false);
    const s = await call(router, repo, 'GET', '/api/erp/proposals/' + body.data.id + '/company-suggestions');
    assert.equal(s.status, 200);
    assert.equal((s.body as { data: { mode: string } }).data.mode, 'LINK');
    const r = await call(router, repo, 'POST', '/api/erp/proposals/' + body.data.id + '/resolve-company', { action: 'CREATE' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const created = repo.listCompanies().find((c) => c.name === 'Cliente Recém Chegado ZY');
    assert.ok(created);
    const deal = repo.getDealById(body.crmDeal.id)!;
    assert.equal(deal.companyId, created!.id);
    assert.ok(deal.contactId);
  });

  it('ERP: USE com CNPJ diferente do orçamento é recusado; USE válido vincula', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const other = repo.createCompany({ name: 'Empresa CNPJ Diferente', cnpj: '04.252.011/0001-10' });
    const target = repo.createCompany({ name: 'Empresa Sem Doc Destino' });
    const res = await call(router, repo, 'POST', '/api/erp/proposals', {
      title: 'Orçamento com CNPJ novo', companyName: 'Empresa Com Doc', companyCnpj: '11.222.333/0001-81', createCrmDeal: true,
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const pid = (res.body as { data: { id: string } }).data.id;
    const bad = await call(router, repo, 'POST', '/api/erp/proposals/' + pid + '/resolve-company', { action: 'USE', companyId: other.id });
    assert.equal(bad.status, 422, JSON.stringify(bad.body));
    const good = await call(router, repo, 'POST', '/api/erp/proposals/' + pid + '/resolve-company', { action: 'USE', companyId: target.id });
    assert.equal(good.status, 200, JSON.stringify(good.body));
    assert.equal((good.body as { data: { proposal: { companyId: string } } }).data.proposal.companyId, target.id);
  });

  it('CRM Kanban: POST /api/deals com companyResolution MERGE unifica e fica a ligada ao ERP', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const pri = gcCompany(repo, '880010', 'Omega Datacenter Ltda', '53.113.791/0001-22');
    const sec = repo.createCompany({ name: 'Omega Datacenter' });
    const res = await call(router, repo, 'POST', '/api/deals', {
      title: 'Negócio Omega', value: 1000, companyId: sec.id,
      companyResolution: { action: 'MERGE', companyId: pri.id, withCompanyId: sec.id, confirmMissingCnpj: true },
    });
    assert.ok(res.status === 200 || res.status === 201, JSON.stringify(res.body));
    const b = res.body as { data: { companyId: string }; mergeId?: string };
    assert.equal(b.data.companyId, pri.id);
    assert.ok(b.mergeId);
    assert.equal(repo.getCompanyByExactId(sec.id), undefined);
    assert.equal(repo.getCompanyById(sec.id)?.id, pri.id);
  });

  it('CRM Kanban: MERGE sem confirmar a falta de CNPJ devolve 422 e não cria o negócio pela metade', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const pri = gcCompany(repo, '880011', 'Sigma Redes Ltda', '53.113.791/0001-22');
    const sec = repo.createCompany({ name: 'Sigma Redes' });
    const dealsBefore = repo.listDeals().length;
    const res = await call(router, repo, 'POST', '/api/deals', {
      title: 'Negócio Sigma', value: 10, companyId: sec.id, companyResolution: { action: 'MERGE', companyId: pri.id, withCompanyId: sec.id },
    });
    assert.equal(res.status, 422, JSON.stringify(res.body));
    assert.equal((res.body as { code: string }).code, 'MISSING_CNPJ_MERGE_BLOCKED');
    assert.equal(repo.listDeals().length, dealsBefore);
    assert.ok(repo.getCompanyByExactId(sec.id));
  });

  it('sync do GC não casa por nome: cria e marca possibleDuplicateIds', () => {
    const existing = { id: 'comp-crm-1', name: 'Rede Norte Telecom', cnpj: null, customProperties: {} } as unknown as Company;
    const companies: Company[] = [existing];
    const { stats } = mergeGcCompanies(companies, [{ name: 'REDE NORTE TELECOM', gestaoClickClientId: '4242' }], (gc) =>
      ({ id: 'comp-gc-' + gc.gestaoClickClientId, name: gc.name, cnpj: null, customProperties: { gestaoClickClientId: gc.gestaoClickClientId } }) as unknown as Company
    );
    assert.equal(stats.inserted, 1);
    assert.equal(companies.length, 2);
    assert.deepEqual(companies[1].customProperties?.possibleDuplicateIds, ['comp-crm-1']);
    assert.deepEqual(stats.nameMatchesFlagged, [{ gcId: '4242', candidateIds: ['comp-crm-1'] }]);
  });
});

describe('Base principal (C): merge confirmado', () => {
  const mk = (id: string, cnpj: string | null, gc?: string) =>
    ({ id, name: id, cnpj, customProperties: gc ? { gestaoClickClientId: gc } : {} }) as unknown as Company;

  it('orientCompanyMerge: fica a ligada ao ERP; Seta, CNPJ diferente e dois vínculos ERP bloqueados', () => {
    const o = orientCompanyMerge(mk('comp-s', null), mk('comp-gc-1', '11.222.333/0001-81', '1'));
    assert.ok(o.ok && o.keep.id === 'comp-gc-1' && o.swapped === true);
    const seta = orientCompanyMerge(mk('comp-s', null), mk(SETA_COMPANY_ID, '09.449.088/0001-06', '5125758'));
    assert.ok(!seta.ok && seta.block.code === 'OWN_COMPANY_MERGE_BLOCKED' && seta.block.status === 422);
    const fiscal = orientCompanyMerge(mk('a', '11.222.333/0001-81'), mk('b', '04.252.011/0001-10'));
    assert.ok(!fiscal.ok && fiscal.block.code === 'CONFLICTING_CNPJ_MERGE_BLOCKED' && fiscal.block.status === 422);
    const both = orientCompanyMerge(mk('comp-gc-1', null, '1'), mk('comp-gc-2', null, '2'));
    assert.ok(!both.ok && both.block.code === 'BOTH_ERP_LINKED_MERGE_BLOCKED');
    const same = orientCompanyMerge(mk('a', null), mk('a', null));
    assert.ok(!same.ok && same.block.status === 400);
    const missing = checkCompanyMerge(mk('a', '11.222.333/0001-81'), mk('b', null), { confirmMissingCnpj: false } as never);
    assert.ok(!missing.ok);
  });

  it('repointCompanyReferences reaponta propostas, contratos, faturas, vendas, OS e listas de associação', () => {
    const state = {
      contacts: [{ id: 'ct1', companyId: 'dup', customProperties: { associatedCompanyIds: ['dup', 'x'] } }],
      deals: [{ id: 'd1', companyId: 'dup' }, { id: 'd2', companyId: 'other' }],
      timelineEvents: [], serviceTickets: [{ id: 't1', companyId: 'dup' }], tasks: [],
      erp: {
        proposals: [{ id: 'p1', companyId: 'dup' }],
        rentalContracts: [{ id: 'c1', companyId: 'dup' }],
        invoices: [{ id: 'i1', companyId: 'dup' }],
        salesOrders: [{ id: 's1', companyId: 'dup' }],
        serviceOrders: [{ id: 'o1', companyId: 'dup' }],
      },
    } as unknown as CrmDatabaseState;
    const { moved, assocBefore } = repointCompanyReferences(state, 'dup', 'keep');
    assert.deepEqual(moved.proposals, ['p1']);
    assert.deepEqual(moved.contracts, ['c1']);
    assert.deepEqual(moved.invoices, ['i1']);
    assert.deepEqual(moved.salesOrders, ['s1']);
    assert.deepEqual(moved.serviceOrders, ['o1']);
    assert.deepEqual(moved.deals, ['d1']);
    assert.deepEqual(moved.tickets, ['t1']);
    assert.deepEqual(assocBefore.contacts.ct1, ['dup', 'x']);
    const erp = state.erp as unknown as Record<string, Array<{ companyId: string }>>;
    assert.equal(erp.invoices[0].companyId, 'keep');
    assert.equal((state.deals as unknown as Array<{ companyId: string }>)[1].companyId, 'other');
  });

  it('serviço: merge invertido mantém a ligada ao ERP, arquiva alias, grava foto; Seta bloqueada', () => {
    const repo = createInMemoryRepository();
    const pri = gcCompany(repo, '880020', 'Kappa Telecom Ltda', '53.113.791/0001-22');
    const sec = repo.createCompany({ name: 'Kappa Telecom' });
    const prop = repo.createProposal({ title: 'Prop Kappa', companyName: 'Kappa Telecom', companyId: sec.id, totalContractValue: 1 });
    const res = new DataHealthService().mergeRecords(repo, {
      entityType: 'COMPANY', primaryId: sec.id, duplicateId: pri.id, confirmMissingCnpj: true, origin: 'API',
    } as never) as unknown as { primaryId: string; mergeId?: string; swapped?: boolean; movedCounts?: Record<string, number> };
    assert.equal(res.primaryId, pri.id);
    assert.equal(res.swapped, true);
    assert.ok(res.mergeId);
    assert.equal(res.movedCounts?.proposals, 1);
    assert.equal(repo.getCompanyById(sec.id)?.id, pri.id);
    assert.equal(repo.listCompanyAliases().some((a) => a.aliasId === sec.id), true);
    const snap = repo.getCompanyMergeSnapshot(res.mergeId!)!;
    assert.equal(snap.keptId, pri.id);
    assert.equal(snap.mergedId, sec.id);
    assert.deepEqual(snap.moved.proposals, [prop.id]);
    const seta = repo.getCompanyById(SETA_COMPANY_ID) || gcCompany(repo, '5125758', 'Seta Telecom', '09.449.088/0001-06');
    const x = repo.createCompany({ name: 'Qualquer' });
    assert.throws(
      () => new DataHealthService().mergeRecords(repo, { entityType: 'COMPANY', primaryId: seta.id, duplicateId: x.id, confirmMissingCnpj: true }),
      (e: unknown) => e instanceof CompanyMergeBlockedError && e.block.code === 'OWN_COMPANY_MERGE_BLOCKED'
    );
  });

  it('API: CNPJs distintos seguem 422 CONFLICTING_CNPJ_MERGE_BLOCKED; auditoria traz origem, foto e movidos', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const a = repo.createCompany({ name: 'Lambda A', cnpj: '11.222.333/0001-81' });
    const b = repo.createCompany({ name: 'Lambda B', cnpj: '04.252.011/0001-10' });
    const blocked = await call(router, repo, 'POST', '/api/companies/merge', { entityType: 'COMPANY', primaryId: a.id, duplicateId: b.id });
    assert.equal(blocked.status, 422);
    assert.equal((blocked.body as { code: string }).code, 'CONFLICTING_CNPJ_MERGE_BLOCKED');
    const pri = gcCompany(repo, '880030', 'Lambda Principal', '53.113.791/0001-22');
    const sec = repo.createCompany({ name: 'Lambda Principal' });
    const ok = await call(router, repo, 'POST', '/api/companies/merge', { entityType: 'COMPANY', primaryId: sec.id, duplicateId: pri.id, confirmMissingCnpj: true });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const logs = repo.listCrmRecordAudit({ entityType: 'COMPANY', entityId: pri.id } as never).data as unknown as Array<{ action: string; metadata?: Record<string, unknown> }>;
    const entry = logs.find((l) => l.action === 'MERGE');
    assert.ok(entry, 'auditoria do merge na empresa que ficou');
    assert.ok(entry!.metadata?.mergeId);
    assert.equal(entry!.metadata?.origin, 'API');
    assert.equal(entry!.metadata?.swapped, true);
  });
});

describe('Base principal (D): desfazer', () => {
  it('desfaz pela foto: restaura a empresa, devolve os registros, auditoria UNMERGE; segunda vez 409', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const pri = gcCompany(repo, '880040', 'Theta Cloud Ltda', '53.113.791/0001-22');
    const sec = repo.createCompany({ name: 'Theta Cloud' });
    const contact = repo.createContact({ firstName: 'Rui', lastName: 'Theta', email: 'rui@thetacloud.example', companyId: sec.id });
    const prop = repo.createProposal({ title: 'Prop Theta', companyName: 'Theta Cloud', companyId: sec.id, totalContractValue: 1 });
    const m = await call(router, repo, 'POST', '/api/companies/merge', { entityType: 'COMPANY', primaryId: pri.id, duplicateId: sec.id, confirmMissingCnpj: true });
    assert.equal(m.status, 200, JSON.stringify(m.body));
    assert.equal(repo.getContactById(contact.id)?.companyId, pri.id);
    const list = await call(router, repo, 'GET', '/api/companies/' + sec.id + '/merges');
    assert.equal(list.status, 200, JSON.stringify(list.body));
    const rows = (list.body as { data: Array<{ id: string; canUndo: boolean; status: string }> }).data;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].canUndo, true);
    const u = await call(router, repo, 'POST', '/api/companies/merge/undo', { mergeId: rows[0].id });
    assert.equal(u.status, 200, JSON.stringify(u.body));
    assert.equal(repo.getCompanyByExactId(sec.id)?.id, sec.id);
    assert.equal(repo.getCompanyById(sec.id)?.id, sec.id);
    assert.equal(repo.getContactById(contact.id)?.companyId, sec.id);
    const p = repo.listProposals().find((x) => x.id === prop.id);
    assert.equal(p?.companyId, sec.id);
    assert.equal(repo.getCompanyMergeSnapshot(rows[0].id)?.status, 'UNDONE');
    const logs = repo.listCrmRecordAudit({ entityType: 'COMPANY', entityId: pri.id } as never).data as unknown as Array<{ action: string }>;
    assert.ok(logs.some((l) => l.action === 'UNMERGE'));
    const again = await call(router, repo, 'POST', '/api/companies/merge/undo', { mergeId: rows[0].id });
    assert.equal(again.status, 409);
    const missing = await call(router, repo, 'POST', '/api/companies/merge/undo', { mergeId: 'CMERGE-nao-existe' });
    assert.equal(missing.status, 404);
  });

  it('desfazer sem a alçada de mesclar e sem ter feito a unificação é 403', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const pri = gcCompany(repo, '880050', 'Iota Net Ltda', '53.113.791/0001-22');
    const sec = repo.createCompany({ name: 'Iota Net' });
    const m = await call(router, repo, 'POST', '/api/companies/merge', { entityType: 'COMPANY', primaryId: pri.id, duplicateId: sec.id, confirmMissingCnpj: true });
    assert.equal(m.status, 200, JSON.stringify(m.body));
    const mergeId = (repo.listCompanyMergeSnapshots({ companyId: pri.id })[0] || {}).id;
    assert.ok(mergeId);
    const u = await call(router, repo, 'POST', '/api/companies/merge/undo', { mergeId }, {}, 'usr-seta-03');
    assert.ok(u.status === 403 || u.status === 404, JSON.stringify(u.body));
    assert.equal(repo.getCompanyMergeSnapshot(mergeId)?.status, 'ACTIVE');
  });
});

describe('Base principal: helpers puros da UI', () => {
  const sug: CompanySuggestionItem = {
    companyId: 'comp-gc-1', companyName: 'Alfa', companyCnpj: null, base: 'PRINCIPAL', score: 90, band: 'ALTA', note: 'n', requiresMissingCnpjConfirmation: true,
  };
  const cur = { id: 'comp-2', name: 'Alfa sec', cnpj: null, base: 'SECUNDARIA' as const };
  it('buildCompanyChoice, canUnify, noneLabel e movedSummary', () => {
    assert.equal(canUnify('LINK', null), false);
    assert.equal(canUnify('UNIFY', cur), true);
    assert.deepEqual(buildCompanyChoice('MERGE', 'UNIFY', cur, sug, true), { action: 'MERGE', companyId: 'comp-gc-1', withCompanyId: 'comp-2', confirmMissingCnpj: true });
    assert.throws(() => buildCompanyChoice('MERGE', 'LINK', null, sug));
    assert.deepEqual(buildCompanyChoice('USE', 'LINK', null, sug), { action: 'USE', companyId: 'comp-gc-1' });
    assert.deepEqual(buildCompanyChoice('CREATE', 'LINK', null), { action: 'CREATE' });
    assert.deepEqual(buildCompanyChoice('CREATE', 'UNIFY', cur), { action: 'NONE' });
    assert.match(noneLabel('LINK', null), /criar uma nova/);
    assert.match(noneLabel('UNIFY', cur), /manter/);
    assert.equal(movedSummary({ contacts: 1 }), '1 registro movido');
    assert.equal(movedSummary({ contacts: 2, deals: 1 }), '3 registros movidos');
  });
});

// ============================================================================
// Revisão CISO + Nova (15/12/2026)
// ============================================================================
const MARIA = 'Maria Luiza';
/** Empresa na carteira da Maria Luiza (PROPRIOS): contato dela ligado à empresa. */
const own = (repo: CrmRepository, name: string, extra: Partial<Company> = {}) => {
  const c = repo.createCompany({ name, ownerName: MARIA, ...extra, customProperties: { accountExecutive: MARIA, ...(extra.customProperties || {}) } } as Partial<Company> & { name: string });
  repo.createContact({ firstName: 'Ct', lastName: name.slice(0, 10), email: 'ct.' + c.id.replace(/[^a-z0-9]/gi, '') + '@carteira.example', companyId: c.id, ownerId: 'usr-seta-03' } as never);
  return c;
};

describe('Revisão CISO (médio 1): MERGE preso às sugestões', () => {
  it('ataque: vendedor PROPRIOS sem alçada unifica par fora das sugestões via POST /api/deals => 403', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const alpha = own(repo, 'Alpha Logística Integrada Ltda', { id: 'comp-gc-770001', cnpj: '53.113.791/0001-22', customProperties: { gestaoClickClientId: '770001' } });
    const zeta = own(repo, 'Zeta Padarias Artesanais');
    const res = await call(router, repo, 'POST', '/api/deals', {
      title: 'Negócio ataque', value: 10, companyId: zeta.id,
      companyResolution: { action: 'MERGE', companyId: alpha.id, withCompanyId: zeta.id, confirmMissingCnpj: true },
    }, {}, 'usr-seta-03');
    assert.equal(res.status, 403, JSON.stringify(res.body));
    assert.equal((res.body as { code: string }).code, 'CRM_MERGE_NOT_SUGGESTED', JSON.stringify(res.body));
    assert.ok(repo.getCompanyByExactId(zeta.id));
    assert.ok(repo.getCompanyByExactId(alpha.id));
    assert.equal(repo.listCompanyMergeSnapshots({ companyId: alpha.id }).length, 0);
  });

  it('ataque: par fora das sugestões pelo /resolve-company do ERP => 403; admin com alçada passa', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const alpha = own(repo, 'Alpha Logística Integrada Ltda', { id: 'comp-gc-770002', cnpj: '53.113.791/0001-22', customProperties: { gestaoClickClientId: '770002' } });
    const zeta = own(repo, 'Zeta Padarias Artesanais');
    const created = await call(router, repo, 'POST', '/api/erp/proposals', { title: 'Orç Zeta', companyName: 'Zeta Padarias Artesanais', createCrmDeal: true }, {}, 'usr-seta-03');
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const pid = (created.body as { data: { id: string } }).data.id;
    const use = await call(router, repo, 'POST', '/api/erp/proposals/' + pid + '/resolve-company', { action: 'USE', companyId: zeta.id }, {}, 'usr-seta-03');
    assert.equal(use.status, 200, JSON.stringify(use.body));
    const attack = await call(router, repo, 'POST', '/api/erp/proposals/' + pid + '/resolve-company', {
      action: 'MERGE', companyId: alpha.id, withCompanyId: zeta.id, confirmMissingCnpj: true,
    }, {}, 'usr-seta-03');
    assert.equal(attack.status, 403, JSON.stringify(attack.body));
    assert.equal((attack.body as { code: string }).code, 'CRM_MERGE_NOT_SUGGESTED');
    assert.ok(repo.getCompanyByExactId(zeta.id));
    // Mesma escolha por quem tem a alçada de mesclar (admin): permitida (o servidor ainda aplica as travas).
    const admin = await call(router, repo, 'POST', '/api/erp/proposals/' + pid + '/resolve-company', {
      action: 'MERGE', companyId: alpha.id, withCompanyId: zeta.id, confirmMissingCnpj: true,
    });
    assert.equal(admin.status, 200, JSON.stringify(admin.body));
    assert.equal(repo.getCompanyByExactId(zeta.id), undefined);
  });

  it('par sugerido pelo servidor continua liberado para quem cria o negócio (com edição de empresas)', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const pri = gcCompany(repo, '770003', 'Rho Telecomunicações Ltda', '53.113.791/0001-22');
    const sec = repo.createCompany({ name: 'Rho Telecomunicações' });
    const s = await call(router, repo, 'GET', '/api/companies/suggestions', undefined, { companyId: sec.id });
    const data = (s.body as { data: { suggestions: Array<{ companyId: string }>; canMerge: boolean; canCreate: boolean } }).data;
    assert.ok(data.suggestions.some((x) => x.companyId === pri.id));
    assert.equal(data.canMerge, true);
    assert.equal(data.canCreate, true);
  });
});

describe('Revisão CISO (médio 2 e 3): Auto-Clean e mais de 500 propostas', () => {
  it('Auto-Clean entra no carregamento de propostas do modo tabela (candidatas do merge)', () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const a = repo.createCompany({ name: 'Beta Fibra Ótica Ltda', cnpj: '53.113.791/0001-22', domain: 'betafibra.com.br' });
    const b = repo.createCompany({ name: 'Beta Fibra Otica', cnpj: '53.113.791/0001-22', domain: 'betafibra.com.br' });
    const ids = (router as unknown as { companyIdsForMergeRoute: (m: string, p: string, b: Record<string, unknown>, r: unknown[]) => string[] })
      .companyIdsForMergeRoute('POST', '/api/data-health/auto-clean', {}, []);
    assert.ok(ids.includes(a.id) && ids.includes(b.id), JSON.stringify(ids));
  });

  const fakeDb = (rows: Array<{ id: string; company_id: string }>) => {
    const calls: string[] = [];
    const db: PgQ = {
      query: async (sql: string, params?: unknown[]) => {
        calls.push(sql);
        const p = params || [];
        const ids = new Set((p[0] as string[]) || []);
        let out = rows;
        if (/company_id = ANY/.test(sql)) {
          const after = String(p[1] || '');
          out = rows.filter((r) => ids.has(r.company_id) && r.id > after).sort((x, y) => (x.id < y.id ? -1 : 1)).slice(0, Number(p[2]));
        } else {
          out = rows.filter((r) => ids.has(r.id));
        }
        return { rows: out.map((r) => ({ id: r.id, data: { id: r.id, companyId: r.company_id }, row_version: 1 })) };
      },
    };
    return { db, calls };
  };

  it('getProposalsByCompanyIds traz TODAS (1.200 > 500) com paginação; getProposalsByIds também (650)', async () => {
    const rows = Array.from({ length: 1200 }, (_, i) => ({ id: 'prop-' + String(i).padStart(5, '0'), company_id: i % 2 ? 'comp-a' : 'comp-b' }));
    const { db, calls } = fakeDb(rows);
    const all = await getProposalsByCompanyIds(db, ['comp-a', 'comp-b']);
    assert.equal(all.length, 1200);
    assert.equal(new Set(all.map((r) => r.proposal.id)).size, 1200);
    assert.ok(calls.length >= 3);
    assert.ok(calls.every((s) => !/LIMIT 500\b/.test(s)));
    const byIds = await getProposalsByIds(fakeDb(rows).db, rows.slice(0, 650).map((r) => r.id));
    assert.equal(byIds.length, 650);
  });

  it('merge e desfazer com 600 propostas: todas reapontadas e devolvidas; refs do desfazer sem teto', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const pri = gcCompany(repo, '770010', 'Sigma Big Ltda', '53.113.791/0001-22');
    const sec = repo.createCompany({ name: 'Sigma Big' });
    for (let i = 0; i < 600; i++) repo.createProposal({ title: 'P' + i, companyName: 'Sigma Big', companyId: sec.id, totalContractValue: 1 });
    const res = new DataHealthService().mergeRecords(repo, { entityType: 'COMPANY', primaryId: pri.id, duplicateId: sec.id, confirmMissingCnpj: true } as never) as unknown as { mergeId: string };
    assert.equal(repo.listProposals().filter((p) => p.companyId === pri.id).length, 600);
    const refs = (router as unknown as { proposalRefsForMergeUndo: (m: string, p: string, b: Record<string, unknown>) => string[] })
      .proposalRefsForMergeUndo('POST', '/api/companies/merge/undo', { mergeId: res.mergeId });
    assert.equal(refs.length, 600);
    const u = await call(router, repo, 'POST', '/api/companies/merge/undo', { mergeId: res.mergeId });
    assert.equal(u.status, 200, JSON.stringify(u.body));
    assert.equal(repo.listProposals().filter((p) => p.companyId === sec.id).length, 600);
  });
});

describe('Revisão CISO (baixos)', () => {
  it('desfazer preserva mudanças posteriores em associatedCompanyIds', () => {
    // antes: [dup, x]; merge => [keep, x]; depois alguém adicionou y e tirou x => [keep, y]
    assert.deepEqual(restoreAssociatedCompanyIds(['keep', 'y'], ['dup', 'x'], 'dup', 'keep'), ['dup', 'y']);
    // keep já estava antes: fica
    assert.deepEqual(restoreAssociatedCompanyIds(['keep', 'x'], ['dup', 'keep', 'x'], 'dup', 'keep'), ['dup', 'keep', 'x']);
    // nada a mudar
    assert.equal(restoreAssociatedCompanyIds(['dup', 'x'], ['dup', 'x'], 'dup', 'keep'), null);
  });

  it('desfazer pelo router não sobrescreve associação feita depois do merge', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const pri = gcCompany(repo, '770020', 'Tau Redes Ltda', '53.113.791/0001-22');
    const sec = repo.createCompany({ name: 'Tau Redes' });
    const other = repo.createCompany({ name: 'Outra Associada' });
    const ct = repo.createContact({ firstName: 'Ana', lastName: 'Tau', email: 'ana@tau.example', customProperties: { associatedCompanyIds: [sec.id] } } as never);
    const m = await call(router, repo, 'POST', '/api/companies/merge', { entityType: 'COMPANY', primaryId: pri.id, duplicateId: sec.id, confirmMissingCnpj: true });
    assert.equal(m.status, 200, JSON.stringify(m.body));
    const now = repo.getContactById(ct.id)!;
    now.customProperties = { ...(now.customProperties || {}), associatedCompanyIds: [...((now.customProperties?.associatedCompanyIds as string[]) || []), other.id] };
    const mergeId = repo.listCompanyMergeSnapshots({ companyId: pri.id })[0].id;
    const u = await call(router, repo, 'POST', '/api/companies/merge/undo', { mergeId });
    assert.equal(u.status, 200, JSON.stringify(u.body));
    const list = repo.getContactById(ct.id)!.customProperties?.associatedCompanyIds as string[];
    assert.ok(list.includes(sec.id) && list.includes(other.id) && !list.includes(pri.id), JSON.stringify(list));
  });

  it('nota e sinais da sugestão não contam contatos', () => {
    const s = publicSignal({ type: 'DOMINIO_EMAIL', points: 90, detail: '5 contato(s) com e-mail @acme.com.br apontam para esta empresa' } as never);
    assert.equal(s.points, 80);
    assert.equal(/\d+ contato/.test(s.detail), false);
    assert.match(s.detail, /@acme\.com\.br/);
    const companies = [{ id: 'comp-z', name: 'Acme Redes Ltda', cnpj: null, domain: null, customProperties: {} } as unknown as Company];
    const contacts = [1, 2, 3].map((i) => ({ id: 'ct' + i, companyId: 'comp-z', email: 'p' + i + '@acmeredes.com.br' })) as never;
    const out = suggestCompaniesForDeal({ companies, contacts, name: 'Acme Redes Ltda', contactEmails: ['novo@acmeredes.com.br'] });
    assert.ok(out.length);
    assert.equal(/\d+ contato/.test(out[0].note), false, out[0].note);
    assert.equal(out[0].signals.some((x) => /\d+ contato/.test(x.detail)), false);
  });

  it('sugestão aceita no ERP grava audit enxuto na empresa', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const target = repo.createCompany({ name: 'Upsilon Dados Ltda' });
    const created = await call(router, repo, 'POST', '/api/erp/proposals', { title: 'Orç Ups', companyName: 'Upsilon Dados Ltda', createCrmDeal: true });
    const pid = (created.body as { data: { id: string } }).data.id;
    const r = await call(router, repo, 'POST', '/api/erp/proposals/' + pid + '/resolve-company', { action: 'USE', companyId: target.id });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const logs = repo.listCrmRecordAudit({ entityType: 'COMPANY', entityId: target.id } as never).data as unknown as Array<{ action: string; metadata?: Record<string, unknown> }>;
    const e = logs.find((l) => l.metadata?.suggestionAccepted === 'USE');
    assert.ok(e, JSON.stringify(logs));
    assert.equal(e!.metadata?.proposalId, pid);
  });
});

describe('Revisão Nova (UI): helpers', () => {
  const s: CompanySuggestionItem = { companyId: 'comp-gc-1', companyName: 'Alfa ERP', companyCnpj: null, base: 'PRINCIPAL', score: 90, band: 'ALTA', note: 'n', requiresMissingCnpjConfirmation: false };
  const cur = { id: 'comp-2', name: 'Alfa CRM', cnpj: null, base: 'SECUNDARIA' as const };
  it('texto de confirmação do Unificar, introdução neutra e botões por permissão', () => {
    assert.equal(unifyConfirmText(cur, s), 'Unificar Alfa CRM com Alfa ERP? Fica a empresa ligada ao ERP. Dá para desfazer na página da empresa.');
    assert.match(unifyConfirmText(cur, { ...s, requiresMissingCnpjConfirmation: true }), /não tem CNPJ/);
    assert.equal(/Nenhuma empresa do CRM tem o mesmo CNPJ/.test(suggestionIntroText('UNIFY', null)), false);
    assert.match(suggestionIntroText('UNIFY', cur), /Alfa CRM/);
    assert.deepEqual(visibleSuggestionActions('UNIFY', cur, { canMerge: false, canCreate: false }), { merge: false, none: true });
    assert.deepEqual(visibleSuggestionActions('LINK', null, { canMerge: true, canCreate: false }), { merge: false, none: false });
    assert.deepEqual(visibleSuggestionActions('UNIFY', cur, {}), { merge: true, none: true });
  });
  it('focus trap dá a volta e erros do painel de unificações', () => {
    assert.equal(nextFocusIndex(2, 3, false), 0);
    assert.equal(nextFocusIndex(0, 3, true), 2);
    assert.equal(nextFocusIndex(-1, 3, false), 0);
    assert.equal(nextFocusIndex(0, 0, false), -1);
    assert.match(mergesLoadErrorText(403), /não pode ver/);
    assert.match(mergesLoadErrorText(null), /conexão/);
    assert.match(mergesLoadErrorText(500), /500/);
  });
});

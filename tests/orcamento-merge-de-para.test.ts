import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { CrmApiRouter } from '../src/api/router';
import { createInMemoryRepository, type CrmRepository } from '../src/db/repository';
import type { Company } from '../src/db/types';
import { DataHealthService } from '../src/modules/data-health/health-service';
import {
  defaultFieldChoices,
  defaultSurvivorId,
  hasDifferentCnpjs,
  buildMergeSelectedPayload,
  canOpenMergeSelected,
  canConfirmDeParaMerge,
  differentCnpjMergeBlockedByPermission,
  DIFFERENT_CNPJ_PERMISSION_MESSAGE_UI,
} from '../src/app/lib/company-merge-de-para-ui';
import { parseSelectedCompanyMerge, resolveDeParaFields } from '../src/modules/crm-base/company-merge-selection';

// Mescla manual de/para no modal "Empresa do CRM para o negócio do orçamento" (Marcéllo 16/12/2026:
// "Eu escolho o que juntar, o sistema somente sugere"). Dados só em memória.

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

const session = (repo: CrmRepository, uid = 'usr-seta-01') => {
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
    } as Parameters<typeof signStiHubSessionToken>[0]),
  };
};

const call = (router: CrmApiRouter, repo: CrmRepository, method: string, path: string, body?: Record<string, unknown>, uid = 'usr-seta-01') =>
  router.dispatch({ method, path, body: body || {}, query: session(repo, uid) } as never);

type Audit = { action: string; entityType: string; entityId: string; details?: string; metadata?: Record<string, unknown> };
const audits = (repo: CrmRepository): Audit[] => (repo.listCrmRecordAudit({ limit: 1000 }) as unknown as { data: Audit[] }).data;

/** Cenário parecido com o orçamento 4752: 2S sem CNPJ + 2S 0001 + 2S 0002. */
async function scenario(uid = 'usr-seta-01') {
  const repo = createInMemoryRepository();
  // Carteira do vendedor usr-seta-03 (Maria Luiza), para ele enxergar as empresas.
  const ownCp = uid === 'usr-seta-03' ? { ownerName: 'Maria Luiza' } : {};
  const ownAcc = uid === 'usr-seta-03' ? { accountExecutive: 'Maria Luiza' } : {};
  const router = new CrmApiRouter(repo);
  const semCnpj = repo.createCompany({ name: '2S Inovações Tecnológicas', city: 'Vitória', state: 'ES', ...ownCp, customProperties: { ...ownAcc } } as Partial<Company> & { name: string });
  const matriz = repo.createCompany({
    id: 'comp-gc-475201',
    name: '2S INOVACOES TECNOLOGICAS S.A.',
    cnpj: '08.390.006/0001-24',
    domain: '2s.example',
    customProperties: { gestaoClickClientId: '475201', ...ownAcc },
    ...ownCp,
  } as Partial<Company> & { name: string });
  const filial = repo.createCompany({
    id: 'comp-gc-475202',
    name: '2S INOVACOES TECNOLOGICAS S.A.',
    cnpj: '08.390.006/0002-05',
    city: 'Cariacica',
    state: 'ES',
    customProperties: { gestaoClickClientId: '475202', ...ownAcc },
    ...ownCp,
  } as Partial<Company> & { name: string });
  const ctSem = repo.createContact({ firstName: 'Ana', lastName: 'SemCnpj', email: 'ana.2s@example.com', companyId: semCnpj.id } as never);
  const ctFilial = repo.createContact({ firstName: 'Bruno', lastName: 'Filial', email: 'bruno.2s@example.com', companyId: filial.id } as never);
  // Associação secundária (associatedCompanyIds) apontando para a empresa sem CNPJ.
  const assoc = repo.createContact({
    firstName: 'Carla',
    lastName: 'Associada',
    email: 'carla.assoc@example.com',
    customProperties: { associatedCompanyIds: [semCnpj.id] },
  } as never);
  if (uid === 'usr-seta-03') {
    for (const c of [semCnpj, matriz, filial]) {
      repo.createContact({ firstName: 'Cart', lastName: c.id, email: 'cart.' + c.id.replace(/[^a-z0-9]/gi, '') + '@carteira.example', companyId: c.id, ownerId: 'usr-seta-03' } as never);
    }
  }
  const otherDeal = repo.createDeal({ title: 'Negócio antigo da 2S sem CNPJ', value: 10, companyId: semCnpj.id } as never);
  const res = await call(router, repo, 'POST', '/api/erp/proposals', {
    title: 'Orçamento 2S',
    companyName: '2S Inovações Tecnológicas',
    createCrmDeal: true,
  }, uid);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const body = res.body as { data: { id: string }; crmDeal: { id: string; companyId?: string | null } };
  return { repo, router, semCnpj, matriz, filial, ctSem, ctFilial, assoc, otherDeal, pid: body.data.id, dealId: body.crmDeal.id };
}

describe('Orçamento: mescla manual de/para das sugestões (MERGE_SELECTED)', () => {
  it('sem CNPJ + com CNPJ: mescla, leva contatos, negócios e associações, audita e vincula o negócio', async () => {
    const s = await scenario();
    const r = await call(s.router, s.repo, 'POST', '/api/erp/proposals/' + s.pid + '/resolve-company', {
      action: 'MERGE_SELECTED',
      companyIds: [s.semCnpj.id, s.matriz.id],
      survivorId: s.matriz.id,
      fieldChoices: { name: s.semCnpj.id, city: s.semCnpj.id, cnpj: s.matriz.id },
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const kept = s.repo.getCompanyByExactId(s.matriz.id)!;
    assert.ok(kept);
    assert.equal(kept.name, '2S Inovações Tecnológicas', 'nome escolhido no de/para');
    assert.equal(kept.city, 'Vitória');
    assert.equal(kept.cnpj, '08.390.006/0001-24');
    assert.equal(s.repo.getCompanyByExactId(s.semCnpj.id), undefined, 'a sem CNPJ foi absorvida');
    assert.equal(s.repo.getContactById(s.ctSem.id)!.companyId, s.matriz.id, 'contato movido');
    assert.equal(s.repo.getDealById(s.otherDeal.id)!.companyId, s.matriz.id, 'negócio movido');
    const assocIds = ((s.repo.getContactById(s.assoc.id)!.customProperties || {}) as { associatedCompanyIds?: string[] }).associatedCompanyIds || [];
    assert.deepEqual(assocIds, [s.matriz.id], 'associação reapontada');
    assert.equal(s.repo.getDealById(s.dealId)!.companyId, s.matriz.id, 'negócio do orçamento vinculado');
    const data = (r.body as { data: { proposal: { companyId?: string }; dealId: string } }).data;
    assert.equal(data.proposal.companyId, s.matriz.id);
    const log = audits(s.repo).filter((a) => a.entityType === 'COMPANY' && a.entityId === s.matriz.id && a.metadata?.manualSelection === true);
    assert.ok(log.length >= 1, 'auditoria da mescla manual');
    const summary = log.find((a) => Array.isArray(a.metadata?.sourceCompanies))!;
    assert.ok(summary, 'auditoria com as empresas de origem');
    assert.deepEqual(summary.metadata!.sourceCnpjs, [null, '08.390.006/0001-24']);
    assert.equal(summary.metadata!.differentCnpjs, false);
    assert.ok(audits(s.repo).some((a) => a.action === 'MERGED_INTO' && a.entityId === s.semCnpj.id));
    assert.ok(s.repo.listCompanyMergeSnapshots({ companyId: s.matriz.id }).length >= 1, 'foto para desfazer');
  });

  it('CNPJs diferentes sem confirmDifferentCnpj: 409 e nada muda', async () => {
    const s = await scenario();
    const before = s.repo.listCompanies().length;
    const r = await call(s.router, s.repo, 'POST', '/api/erp/proposals/' + s.pid + '/resolve-company', {
      action: 'MERGE_SELECTED',
      companyIds: [s.semCnpj.id, s.matriz.id, s.filial.id],
      survivorId: s.matriz.id,
    });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal((r.body as { code: string }).code, 'DIFFERENT_CNPJ_CONFIRMATION_REQUIRED');
    assert.equal(s.repo.listCompanies().length, before);
    assert.ok(s.repo.getCompanyByExactId(s.filial.id));
    assert.ok(s.repo.getCompanyByExactId(s.semCnpj.id));
    assert.equal(s.repo.getDealById(s.dealId)!.companyId || null, null);
  });

  it('CNPJs diferentes com confirmDifferentCnpj: mescla, fica o CNPJ escolhido no de/para, auditoria registra origens e confirmação', async () => {
    const s = await scenario();
    const r = await call(s.router, s.repo, 'POST', '/api/erp/proposals/' + s.pid + '/resolve-company', {
      action: 'MERGE_SELECTED',
      companyIds: [s.semCnpj.id, s.matriz.id, s.filial.id],
      survivorId: s.matriz.id,
      fieldChoices: { cnpj: s.filial.id, city: s.filial.id },
      confirmDifferentCnpj: true,
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const kept = s.repo.getCompanyByExactId(s.matriz.id)!;
    assert.equal(kept.cnpj, '08.390.006/0002-05', 'CNPJ escolhido pelo usuário no de/para');
    assert.equal(kept.city, 'Cariacica');
    assert.equal(s.repo.getCompanyByExactId(s.filial.id), undefined);
    assert.equal(s.repo.getCompanyByExactId(s.semCnpj.id), undefined);
    assert.equal(s.repo.getContactById(s.ctFilial.id)!.companyId, s.matriz.id);
    assert.equal(s.repo.getContactById(s.ctSem.id)!.companyId, s.matriz.id);
    assert.equal(s.repo.getDealById(s.dealId)!.companyId, s.matriz.id);
    const summary = audits(s.repo).find((a) => a.entityId === s.matriz.id && Array.isArray(a.metadata?.sourceCompanies))!;
    assert.ok(summary);
    assert.equal(summary.metadata!.differentCnpjs, true);
    assert.equal(summary.metadata!.confirmDifferentCnpj, true);
    assert.deepEqual(summary.metadata!.sourceCnpjs, [null, '08.390.006/0001-24', '08.390.006/0002-05']);
    assert.equal(summary.metadata!.resultCnpj, '08.390.006/0002-05');
    assert.match(String(summary.details), /CNPJs diferentes confirmados/);
  });

  it('fica o registro escolhido (survivor sem CNPJ) e validações de entrada', async () => {
    const s = await scenario();
    const bad = await call(s.router, s.repo, 'POST', '/api/erp/proposals/' + s.pid + '/resolve-company', {
      action: 'MERGE_SELECTED', companyIds: [s.matriz.id], survivorId: s.matriz.id,
    });
    assert.equal(bad.status, 400);
    const badChoice = await call(s.router, s.repo, 'POST', '/api/erp/proposals/' + s.pid + '/resolve-company', {
      action: 'MERGE_SELECTED', companyIds: [s.semCnpj.id, s.matriz.id], survivorId: s.matriz.id, fieldChoices: { customProperties: s.matriz.id },
    });
    assert.equal(badChoice.status, 400);
    const r = await call(s.router, s.repo, 'POST', '/api/erp/proposals/' + s.pid + '/resolve-company', {
      action: 'MERGE_SELECTED', companyIds: [s.semCnpj.id, s.matriz.id], survivorId: s.semCnpj.id, fieldChoices: { cnpj: s.matriz.id },
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(s.repo.getCompanyByExactId(s.semCnpj.id), 'fica o registro escolhido');
    assert.equal(s.repo.getCompanyByExactId(s.semCnpj.id)!.cnpj, '08.390.006/0001-24');
    assert.equal(s.repo.getCompanyByExactId(s.matriz.id), undefined);
    assert.equal(s.repo.getDealById(s.dealId)!.companyId, s.semCnpj.id);
  });

  it('MERGE comum, Data Health e Auto-Clean continuam bloqueando CNPJs diferentes', async () => {
    const s = await scenario();
    const r = await call(s.router, s.repo, 'POST', '/api/companies/merge', {
      primaryId: s.matriz.id, duplicateId: s.filial.id, confirmMissingCnpj: true, confirmDifferentCnpj: true,
    });
    assert.equal(r.status, 422, JSON.stringify(r.body));
    assert.throws(() =>
      new DataHealthService().mergeRecords(s.repo, { entityType: 'COMPANY', primaryId: s.matriz.id, duplicateId: s.filial.id, confirmDifferentCnpj: true })
    );
    assert.ok(s.repo.getCompanyByExactId(s.filial.id));
  });

  it('regras puras do de/para', () => {
    assert.equal(parseSelectedCompanyMerge({ companyIds: ['a', 'b'], survivorId: 'c' }).ok, false);
    assert.equal(parseSelectedCompanyMerge({ companyIds: ['a', 'b'], survivorId: 'a', fieldChoices: { id: 'a' } }).ok, false);
    const p = parseSelectedCompanyMerge({ companyIds: ['a', 'b', 'a'], survivorId: 'b', confirmDifferentCnpj: true });
    assert.ok(p.ok && p.value.companyIds.length === 2 && p.value.confirmDifferentCnpj);
    const a = { id: 'a', name: 'A', cnpj: null, city: 'Vitória' } as unknown as Company;
    const b = { id: 'b', name: 'B', cnpj: '08.390.006/0001-24', city: null } as unknown as Company;
    const f = resolveDeParaFields([a, b], 'b', {});
    assert.equal(f.overrides.cnpj, '08.390.006/0001-24');
    assert.equal(f.overrides.city, 'Vitória', 'campo vazio na que fica vem da outra');
    assert.equal(hasDifferentCnpjs([{ cnpj: '08.390.006/0001-24' }, { cnpj: '08390006000205' }]), true);
    assert.equal(hasDifferentCnpjs([{ cnpj: null }, { cnpj: '08390006000205' }]), false);
    assert.equal(canOpenMergeSelected(['a'], true), false);
    assert.equal(canOpenMergeSelected(['a', 'b'], true), true);
    assert.equal(defaultSurvivorId([{ id: 'a', base: 'SECUNDARIA' }, { id: 'b', base: 'PRINCIPAL' }]), 'b');
    const dc = defaultFieldChoices([{ id: 'a', name: 'A', cnpj: null }, { id: 'b', name: 'B', cnpj: '1' }], 'a');
    assert.equal(dc.cnpj, 'b');
    assert.throws(() => buildMergeSelectedPayload(['a', 'b'], 'a', {}, true, false));
    assert.equal(buildMergeSelectedPayload(['a', 'b'], 'a', { cnpj: 'b' }, true, true).confirmDifferentCnpj, true);
  });
});

describe('CISO B2: CNPJs diferentes no MERGE_SELECTED exigem a alçada de mesclar', () => {
  const SEM_ALCADA = 'usr-seta-03';

  it('sem a alçada e com CNPJs diferentes: 403 mesmo com confirmDifferentCnpj, e nada muda', async () => {
    const s = await scenario(SEM_ALCADA);
    const before = s.repo.listCompanies().map((c) => c.id + ':' + (c.cnpj || '')).sort();
    for (const flag of [false, true]) {
      const r = await call(s.router, s.repo, 'POST', '/api/erp/proposals/' + s.pid + '/resolve-company', {
        action: 'MERGE_SELECTED',
        companyIds: [s.semCnpj.id, s.matriz.id, s.filial.id],
        survivorId: s.matriz.id,
        ...(flag ? { confirmDifferentCnpj: true } : {}),
      }, SEM_ALCADA);
      assert.equal(r.status, 403, JSON.stringify(r.body));
      assert.equal((r.body as { code: string }).code, 'MERGE_PERMISSION_REQUIRED_DIFFERENT_CNPJ', JSON.stringify(r.body));
    }
    assert.deepEqual(s.repo.listCompanies().map((c) => c.id + ':' + (c.cnpj || '')).sort(), before);
    assert.equal(s.repo.getDealById(s.dealId)!.companyId || null, null);
    assert.equal(s.repo.listCompanyMergeSnapshots({ companyId: s.matriz.id }).length, 0);
  });

  it('com a alçada e o flag: a mescla com CNPJs diferentes passa', async () => {
    const s = await scenario();
    const r = await call(s.router, s.repo, 'POST', '/api/erp/proposals/' + s.pid + '/resolve-company', {
      action: 'MERGE_SELECTED', companyIds: [s.matriz.id, s.filial.id], survivorId: s.matriz.id, confirmDifferentCnpj: true,
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(s.repo.getCompanyByExactId(s.filial.id), undefined);
  });

  it('sem a alçada e sem CNPJs diferentes (sem CNPJ + CNPJ): continua permitido', async () => {
    const s = await scenario(SEM_ALCADA);
    const r = await call(s.router, s.repo, 'POST', '/api/erp/proposals/' + s.pid + '/resolve-company', {
      action: 'MERGE_SELECTED', companyIds: [s.semCnpj.id, s.matriz.id], survivorId: s.matriz.id,
    }, SEM_ALCADA);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(s.repo.getCompanyByExactId(s.semCnpj.id), undefined);
    assert.equal(s.repo.getDealById(s.dealId)!.companyId, s.matriz.id);
  });

  it('a tela informa a alçada: canMergeAny falso para quem não tem, verdadeiro para admin', async () => {
    const s = await scenario(SEM_ALCADA);
    const a = await call(s.router, s.repo, 'GET', '/api/erp/proposals/' + s.pid + '/company-suggestions', undefined, SEM_ALCADA);
    assert.equal(a.status, 200, JSON.stringify(a.body));
    assert.equal((a.body as { data: { canMergeAny?: boolean } }).data.canMergeAny, false);
    const b = await call(s.router, s.repo, 'GET', '/api/erp/proposals/' + s.pid + '/company-suggestions');
    assert.equal((b.body as { data: { canMergeAny?: boolean } }).data.canMergeAny, true);
  });

  it('regra da tela: sem alçada, CNPJs diferentes desabilitam a mescla; com alçada segue o fluxo de hoje', () => {
    assert.equal(differentCnpjMergeBlockedByPermission(true, false), true);
    assert.equal(differentCnpjMergeBlockedByPermission(true, undefined), true);
    assert.equal(differentCnpjMergeBlockedByPermission(true, true), false);
    assert.equal(differentCnpjMergeBlockedByPermission(false, false), false);
    assert.equal(canConfirmDeParaMerge({ differentCnpjs: true, confirmedDifferent: true, canMergeDifferentCnpj: false }), false);
    assert.equal(canConfirmDeParaMerge({ differentCnpjs: true, confirmedDifferent: false, canMergeDifferentCnpj: true }), false);
    assert.equal(canConfirmDeParaMerge({ differentCnpjs: true, confirmedDifferent: true, canMergeDifferentCnpj: true }), true);
    assert.equal(canConfirmDeParaMerge({ differentCnpjs: false, confirmedDifferent: false, canMergeDifferentCnpj: false }), true);
    assert.match(DIFFERENT_CNPJ_PERMISSION_MESSAGE_UI, /exige permissão de mesclar/);
  });
});

// ============================================================================
// STI-hub — revisão CISO do lote 2 de carteira (10/12): ajustes sobre o 84af8fc.
//  (1) versão mínima da empresa: sem pontuação do CRM nem ids de associação; só Chamados sem
//      dado financeiro do cadastro; ERP mantém o cadastro que o formulário de clientes usa;
//  (2) allowlist do contato inclui phone2 (Telefone 2 da página do contato);
//  (3) crm.contacts.edit no POST/PATCH/PUT de contato e nos contatos do journal;
//  (4) 401/403 da camada IAM com Cache-Control no-store (roteador e middleware);
//  (5) enriquecimento, duplicados, mesclagem, higienização e reatribuição em massa seguem a carteira.
// Sem rede e sem e-mail real.
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { createInMemoryRepository } from '../src/db/repository';
import { CrmApiRouter } from '../src/api/router';
import { applyBaseSecurityHeaders } from '../src/middleware';
import { NextResponse } from 'next/server';
import { contactCustomPropertyAllowlist, toCompanyCadastro } from '../src/modules/crm-access/carteira';
import { canEditCrmContacts } from '../src/modules/erp/rbac-seed';

const HTTP = { _fromHttpBridge: '1' };
type Mods = { crm: boolean; erp: boolean; chamados: boolean };
const ALL: Mods = { crm: true, erp: true, chamados: true };
const enabled = (m: Mods) => [m.crm ? 'CRM' : '', m.erp ? 'ERP' : '', m.chamados ? 'CHAMADOS' : ''].filter(Boolean);

function setup() {
  const repo = createInMemoryRepository();
  const router = new CrmApiRouter(repo);
  const mk = (email: string, name: string, roleId: string, scope: string, mods: Mods, extra: Record<string, unknown> = {}) => {
    repo.upsertRbacUser({ email, name, roleId, scope, enabledModules: enabled(mods), moduleAccess: mods, ...extra } as never);
    for (const t0 = Date.now(); Date.now() === t0; );
    const u = repo.findRbacUserRecord('', email)!;
    const token = signStiHubSessionToken({
      uid: u.id, email: u.email, name, roleId, scope,
      enabledModules: enabled(mods), moduleAccess: mods,
      mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR', iat: Date.now() - 1000, exp: Date.now() + 3_600_000,
    } as Parameters<typeof signStiHubSessionToken>[0]);
    return { u, token };
  };
  const A = mk('cs.a@setatelecom.com.br', 'Vend A CS', 'VENDEDOR_SALES', 'PROPRIOS', ALL);
  const B = mk('cs.b@setatelecom.com.br', 'Vend B CS', 'VENDEDOR_SALES', 'PROPRIOS', ALL);
  const Adm = mk('cs.adm@setatelecom.com.br', 'Admin CS', 'SUPER_ADMIN', 'TODOS', ALL);
  const ErpOnly = mk('cs.erp@setatelecom.com.br', 'So ERP CS', 'VENDEDOR_SALES', 'PROPRIOS', { crm: false, erp: true, chamados: false });
  const ChamOnly = mk('cs.noc@setatelecom.com.br', 'So Chamados CS', 'VENDEDOR_SALES', 'PROPRIOS', { crm: false, erp: false, chamados: true });
  const Noc = mk('cs.nocrm@setatelecom.com.br', 'NOC com CRM', 'VENDEDOR_SALES', 'TODOS', ALL, { crmRole: 'CRM_SERVICE_NOC' });
  const co = repo.createCompany({
    name: 'CS EMPRESA',
    cnpj: '11.222.333/0001-81',
    annualRevenue: 9_999_999,
    isTargetAccount: true,
    icpTier: 'TIER_1',
    customProperties: {
      tradeName: 'CS Fantasia',
      inscricaoEstadual: 'IE-1',
      creditLimitBrl: 55555,
      preferredBank: 'Banco X',
      notes: 'nota fiscal interna',
      associatedDealIds: ['d1'],
      associatedContactIds: ['c1'],
    },
  } as never);
  const cA = repo.createContact({ firstName: 'CSA', lastName: 'Um', email: 'csa@cs.com.br', companyId: co.id, ownerId: A.u.id } as never);
  const cB = repo.createContact({ firstName: 'CSB', lastName: 'Secreto', email: 'csb@cs.com.br', ownerId: B.u.id, customProperties: { phone2: '11999990000' } } as never);
  const call = (method: string, path: string, token?: string, body: Record<string, unknown> = {}, extra: Record<string, string> = {}) =>
    router.dispatch({ method, path, query: { ...HTTP, ...extra, ...(token ? { _sessionToken: token } : {}) }, body } as never);
  return { repo, router, A, B, Adm, ErpOnly, ChamOnly, Noc, co, cA, cB, call };
}
type R = { status: number; body: unknown; headers?: Record<string, string> };
const data = (r: R) => (r.body as { data: Record<string, unknown> }).data;
const noStore = (r: R) => String(r.headers?.['Cache-Control'] || '').includes('no-store');

describe('(1) versão mínima da empresa (cadastro)', () => {
  it('helper: sem pontuação do CRM e sem ids de associação; sem ERP também sem financeiro', () => {
    const base = { id: 'x', name: 'N', annualRevenue: 10, icpTier: 'TIER_1', isTargetAccount: true, completenessScore: 80, lastActivityAt: 'x', enrichedAt: 'y', hubspotOwnerId: 'h', customProperties: { tradeName: 'T', creditLimitBrl: 1, notes: 'n', associatedDealIds: ['1'] } };
    const erp = toCompanyCadastro(base as never) as Record<string, unknown>;
    for (const k of ['icpTier', 'isTargetAccount', 'completenessScore', 'lastActivityAt', 'enrichedAt', 'hubspotOwnerId']) assert.equal(erp[k], undefined, k);
    assert.equal(erp.annualRevenue, 10);
    assert.deepEqual(erp.customProperties, { tradeName: 'T', creditLimitBrl: 1, notes: 'n' });
    const cham = toCompanyCadastro(base as never, { erp: false }) as Record<string, unknown>;
    assert.equal(cham.annualRevenue, undefined);
    assert.deepEqual(cham.customProperties, { tradeName: 'T' });
    assert.equal(base.customProperties.associatedDealIds.length, 1, 'não altera o original');
  });

  it('GET /api/companies/:id e lista: ERP mantém o cadastro financeiro; só Chamados não vê financeiro; ambos sem pontuação', async () => {
    const s = setup();
    const erp = await s.call('GET', `/api/companies/${s.co.id}`, s.ErpOnly.token);
    assert.equal(erp.status, 200);
    const e = data(erp);
    assert.equal(e.annualRevenue, 9_999_999);
    assert.equal((e.customProperties as Record<string, unknown>).creditLimitBrl, 55555);
    assert.equal((e.customProperties as Record<string, unknown>).associatedDealIds, undefined);
    assert.equal(e.icpTier, undefined);
    assert.equal(e.contacts, undefined);
    const cham = await s.call('GET', `/api/companies/${s.co.id}`, s.ChamOnly.token);
    const c = data(cham);
    assert.equal(c.annualRevenue, undefined);
    assert.equal((c.customProperties as Record<string, unknown>).creditLimitBrl, undefined);
    assert.equal((c.customProperties as Record<string, unknown>).preferredBank, undefined);
    assert.equal((c.customProperties as Record<string, unknown>).notes, undefined);
    assert.equal((c.customProperties as Record<string, unknown>).tradeName, 'CS Fantasia', 'identificação segue disponível (Assistente/Chamados)');
    assert.equal(c.cnpj, '11.222.333/0001-81');
    const lista = await s.call('GET', '/api/companies', s.ChamOnly.token);
    assert.ok(!JSON.stringify(lista.body).includes('55555'));
    assert.ok(!JSON.stringify(lista.body).includes('9999999'));
  });
});

describe('(2) allowlist de customProperties do contato', () => {
  it('phone2 (Telefone 2 da página do contato) está na allowlist e aparece na resposta', async () => {
    const s = setup();
    assert.ok(contactCustomPropertyAllowlist().has('phone2'));
    const r = await s.call('GET', `/api/contacts/${s.cB.id}`, s.Adm.token);
    assert.equal((data(r).customProperties as Record<string, unknown>).phone2, '11999990000');
  });
});

describe('(3) crm.contacts.edit na escrita de contato', () => {
  it('helper: admin/SUPER_ADMIN passam; sem a chave recusa; edit=true passa', () => {
    assert.equal(canEditCrmContacts(null), false);
    assert.equal(canEditCrmContacts({ roleId: 'X' } as never), false);
    assert.equal(canEditCrmContacts({ roleId: 'SUPER_ADMIN' } as never), true);
    assert.equal(canEditCrmContacts({ roleId: 'X' } as never, { canManageUsersRbac: true }), true);
    assert.equal(canEditCrmContacts({ roleId: 'X', crmItemPermissions: { 'crm.contacts': { view: true, edit: true, delete: false } } } as never), true);
    assert.equal(canEditCrmContacts({ roleId: 'X', crmItemPermissions: { 'crm.contacts': { view: true, edit: false, delete: false } } } as never), false);
    assert.equal(canEditCrmContacts({ roleId: 'X' } as never, null, { crmItemPermissions: { 'crm.contacts': { edit: true } } }), true);
  });

  it('perfil só-leitura de contatos (NOC): lê, mas POST/PATCH/PUT dão 403 com auditoria; o contato não muda', async () => {
    const s = setup();
    assert.equal((await s.call('GET', `/api/contacts/${s.cA.id}`, s.Noc.token)).status, 200);
    const post = await s.call('POST', '/api/contacts', s.Noc.token, { firstName: 'Novo', lastName: 'NOC', email: 'novo.noc@cs.com.br' });
    assert.equal(post.status, 403);
    assert.equal((post.body as { code: string }).code, 'CRM_CONTACT_EDIT_FORBIDDEN');
    assert.ok(noStore(post));
    for (const m of ['PATCH', 'PUT']) {
      const r = await s.call(m, `/api/contacts/${s.cA.id}`, s.Noc.token, { firstName: 'HACK' });
      assert.equal(r.status, 403, m);
    }
    assert.equal(s.repo.getContactById(s.cA.id)!.firstName, 'CSA');
    assert.ok(s.repo.listSecurityAuditLogs(500).logs.some((l) => l.action === 'IAM_CRM_CONTACT_EDIT_BLOCKED'));
  });

  it('journal: perfil só-leitura não grava contato; vendedor com edição segue gravando o próprio', async () => {
    const s = setup();
    const future = new Date(Date.now() + 60_000).toISOString();
    const mine = s.repo.getContactById(s.cA.id)!;
    await s.call('POST', '/api/state/reconcile', s.Noc.token, { journal: { upsertedContacts: [{ ...mine, firstName: 'HACKJ', updatedAt: future }] } });
    assert.equal(s.repo.getContactById(s.cA.id)!.firstName, 'CSA');
    assert.ok(s.repo.listSecurityAuditLogs(500).logs.some((l) => l.action === 'CRM_CONTACT_JOURNAL_DENIED'));
    await s.call('POST', '/api/state/reconcile', s.A.token, { journal: { upsertedContacts: [{ ...mine, firstName: 'OKJ', updatedAt: future }] } });
    assert.equal(s.repo.getContactById(s.cA.id)!.firstName, 'OKJ');
  });

  it('vendedor e admin continuam editando (sem regressão)', async () => {
    const s = setup();
    assert.equal((await s.call('PATCH', `/api/contacts/${s.cA.id}`, s.A.token, { jobTitle: 'Gerente' })).status, 200);
    assert.equal((await s.call('PATCH', `/api/contacts/${s.cA.id}`, s.Adm.token, { jobTitle: 'Diretor' })).status, 200);
  });
});

describe('(4) no-store nas recusas 401/403', () => {
  it('roteador: sem sessão (401) e sem módulo (403) saem com Cache-Control no-store', async () => {
    const s = setup();
    const r401 = await s.call('GET', '/api/contacts');
    assert.equal(r401.status, 401);
    assert.ok(noStore(r401));
    const r403 = await s.call('GET', '/api/contacts', s.ChamOnly.token);
    assert.equal(r403.status, 403);
    assert.ok(noStore(r403));
    const r403b = await s.call('DELETE', `/api/contacts/${s.cA.id}`, s.ErpOnly.token);
    assert.equal(r403b.status, 403);
    assert.ok(noStore(r403b));
  });

  it('middleware: 401/403 JSON ganham no-store; 200 não é alterado', () => {
    for (const status of [401, 403]) {
      const res = applyBaseSecurityHeaders(NextResponse.json({ error: 'x' }, { status }), 'T', '/api/contacts');
      assert.match(String(res.headers.get('Cache-Control')), /no-store/);
    }
    const ok = applyBaseSecurityHeaders(NextResponse.next(), 'T', '/api/contacts');
    assert.equal(ok.headers.get('Cache-Control'), null);
  });
});

describe('(5) carteira em rotas de massa do Data Health e do enriquecimento', () => {
  it('enrichment/run por contactId: contato de outro dono => 404 igual ao inexistente; o próprio segue', async () => {
    const s = setup();
    const other = await s.call('POST', '/api/enrichment/run', s.A.token, { contactId: s.cB.id });
    const missing = await s.call('POST', '/api/enrichment/run', s.A.token, { contactId: 'nao-existe-zzz' });
    assert.equal(other.status, 404);
    assert.deepEqual(other.body, missing.body);
    assert.ok(!JSON.stringify(other.body).includes('11999990000'));
    assert.equal((await s.call('POST', '/api/enrichment/run', s.A.token, { contactId: s.cA.id })).status, 200);
    assert.equal((await s.call('POST', '/api/enrichment/run', s.Adm.token, { contactId: s.cB.id })).status, 200);
  });

  it('enrichment/run em lote: restrito só varre a própria carteira', async () => {
    const s = setup();
    const r = await s.call('POST', '/api/enrichment/run', s.A.token, {});
    assert.equal(r.status, 200);
    assert.equal((data(r) as { totalScanned: number }).totalScanned, 1);
    const adm = await s.call('POST', '/api/enrichment/run', s.Adm.token, {});
    assert.equal((data(adm) as { totalScanned: number }).totalScanned, s.repo.listContacts().length);
  });

  it('duplicados: restrito não enxerga contatos de outro dono; admin enxerga todos', async () => {
    const s = setup();
    s.repo.createContact({ firstName: 'CSB', lastName: 'Secreto', email: 'csb@cs.com.br', ownerId: s.B.u.id } as never);
    const a = await s.call('GET', '/api/data-health/duplicates', s.A.token);
    assert.equal(a.status, 200);
    assert.ok(!JSON.stringify(a.body).includes('csb@cs.com.br'));
    const adm = await s.call('GET', '/api/data-health/duplicates', s.Adm.token);
    assert.ok(JSON.stringify(adm.body).includes('csb@cs.com.br'));
  });

  it('mesclar, higienizar e reatribuir em massa: restrito é barrado; admin segue', async () => {
    const s = setup();
    const dupB = s.repo.createContact({ firstName: 'CSB', lastName: 'Secreto', email: 'csb2@cs.com.br', ownerId: s.B.u.id } as never);
    // restrito com a alçada de mesclar para chegar na guarda de carteira
    const M = (() => {
      s.repo.upsertRbacUser({ email: 'cs.merge@setatelecom.com.br', name: 'Merge CS', roleId: 'VENDEDOR_SALES', scope: 'PROPRIOS', enabledModules: enabled(ALL), moduleAccess: ALL, actionGuardsOverride: { canMergeRecords: true } } as never);
      for (const t0 = Date.now(); Date.now() === t0; );
      const u = s.repo.findRbacUserRecord('', 'cs.merge@setatelecom.com.br')!;
      return signStiHubSessionToken({ uid: u.id, email: u.email, name: 'Merge CS', roleId: 'VENDEDOR_SALES', scope: 'PROPRIOS', enabledModules: enabled(ALL), moduleAccess: ALL, mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR', iat: Date.now() - 1000, exp: Date.now() + 3_600_000 } as Parameters<typeof signStiHubSessionToken>[0]);
    })();
    const merge = await s.call('POST', '/api/data-health/merge', M, { entityType: 'CONTACT', primaryId: s.cB.id, duplicateId: dupB.id });
    assert.equal(merge.status, 404);
    assert.ok(s.repo.getContactById(s.cB.id) && s.repo.getContactById(dupB.id), 'nada foi mesclado');
    const clean = await s.call('POST', '/api/data-health/auto-clean', M, {});
    assert.equal(clean.status, 403);
    const reassign = await s.call('POST', '/api/data-health/reassign-orphans', s.A.token, { targetOwnerName: 'Marcelo Lopes Mira' });
    assert.equal(reassign.status, 403);
    assert.equal((reassign.body as { code: string }).code, 'CRM_OWNER_CHANGE_FORBIDDEN');
    assert.equal((await s.call('POST', '/api/data-health/reassign-orphans', s.Adm.token, { targetOwnerName: 'Marcelo Lopes Mira' })).status, 200);
    assert.equal((await s.call('POST', '/api/data-health/auto-clean', s.Adm.token, {})).status, 200);
  });
});

describe('(3b) vínculo com empresa sem dono não abre notas/tarefas de outros', () => {
  it('empresa sem contatos/negócios com nota ou tarefa só da empresa escrita por outro usuário: vínculo 404; empresa sem atividade de terceiros continua vinculável', async () => {
    const s = setup();
    const orfa = s.repo.createCompany({ name: 'CS ORFA COM NOTA' } as never);
    s.repo.createTimelineEvent({ type: 'NOTE', title: 'NOTA SECRETA DO B', body: 'x', companyId: orfa.id, actor: 'Vend B CS' } as never);
    s.repo.createTask({ title: 'TAREFA DO B', companyId: orfa.id, assignedTo: 'Vend B CS' } as never);
    const bloqueado = await s.call('POST', '/api/contacts', s.A.token, { firstName: 'L', lastName: 'X', email: 'lx@cs.com.br', companyId: orfa.id });
    assert.equal(bloqueado.status, 404);
    const livre = s.repo.createCompany({ name: 'CS ORFA LIVRE' } as never);
    s.repo.createTimelineEvent({ type: 'NOTE', title: 'evento do sistema', body: 'x', companyId: livre.id, actor: 'Motor Smart Data' } as never);
    s.repo.createTimelineEvent({ type: 'NOTE', title: 'minha nota', body: 'x', companyId: livre.id, actor: 'Vend A CS' } as never);
    const ok = await s.call('POST', '/api/contacts', s.A.token, { firstName: 'L2', lastName: 'X', email: 'l2x@cs.com.br', companyId: livre.id });
    assert.equal(ok.status, 201);
    // admin/TODOS não são afetados
    assert.equal((await s.call('POST', '/api/contacts', s.Adm.token, { firstName: 'L3', lastName: 'X', email: 'l3x@cs.com.br', companyId: orfa.id })).status, 201);
  });
});

describe('(6) exportação: o limite não depende de parâmetro extra', () => {
  it('variações de format/caixa não viram exportação nem contornam a contagem; JSON é paginado', async () => {
    const s = setup();
    for (let i = 0; i < 10; i++) assert.equal((await s.call('GET', '/api/companies/list', s.Adm.token, {}, { format: 'csv' })).status, 200);
    for (const fmt of ['csv', 'csv', 'csv']) assert.equal((await s.call('GET', '/api/companies/list', s.Adm.token, {}, { format: fmt, limit: '1', offset: '5', page: '9' })).status, 429);
    const upper = await s.call('GET', '/api/companies/list', s.Adm.token, {}, { format: 'CSV' });
    assert.equal(upper.status, 200);
    assert.equal(typeof (data(upper) as { csv?: string }).csv, 'undefined', 'format=CSV não exporta arquivo');
  });
});

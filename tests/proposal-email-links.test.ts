// ============================================================================
// STI-hub — vínculos do e-mail de proposta enviado pelo ERP (feat/proposal-email-links).
// POST /api/communications/send-email com docType PROPOSAL + proposalId completa
// contactId/companyId/dealId NO SERVIDOR, a partir da proposta, e descarta o que está fora
// da carteira (o envio já saiu). Regras: contato por id ou e-mail exato; empresa só por id ou
// CNPJ idêntico, NUNCA por nome; nunca une CNPJs distintos. Um único evento EMAIL; nada na
// loja mailbox. Sem rede e sem e-mail real.
// ============================================================================
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { createInMemoryRepository, type CrmRepository } from '../src/db/repository';
import { CrmApiRouter } from '../src/api/router';
import { resolveProposalEmailLinks } from '../src/modules/deals/proposal-deal-link';
import type { Company, Contact, Deal, ErpCommercialProposal } from '../src/db/types';

const HTTP = { _fromHttpBridge: '1' };
const saved: Record<string, string | undefined> = {};

before(() => {
  saved.STI_HUB_SESSION_SECRET = process.env.STI_HUB_SESSION_SECRET;
  process.env.STI_HUB_SESSION_SECRET = process.env.STI_HUB_SESSION_SECRET || 's'.repeat(48);
});
after(() => {
  if (saved.STI_HUB_SESSION_SECRET === undefined) delete process.env.STI_HUB_SESSION_SECRET;
  else process.env.STI_HUB_SESSION_SECRET = saved.STI_HUB_SESSION_SECRET;
});

// ---------------------------------------------------------------------------
// Helper puro
// ---------------------------------------------------------------------------
const co = (id: string, name: string, cnpj: string | null): Company => ({ id, name, cnpj } as unknown as Company);
const ct = (id: string, email: string, companyId: string | null, name = 'Fulano'): Contact =>
  ({ id, firstName: name, lastName: 'Teste', email, companyId } as unknown as Contact);
const dl = (id: string, companyId: string | null, proposalId: string | null = null): Deal =>
  ({ id, title: id, companyId, contactId: null, proposalId, customProperties: {} } as unknown as Deal);
const prop = (over: Partial<ErpCommercialProposal> = {}): ErpCommercialProposal =>
  ({
    id: 'prop-1', code: '5001', title: 'P', companyId: null, companyName: 'ACME LTDA', companyCnpj: '',
    contactId: null, contactName: 'Ana Souza', contactEmail: '', dealId: null, ...over,
  } as unknown as ErpCommercialProposal);

describe('resolveProposalEmailLinks (helper único)', () => {
  const companies = [co('co-1', 'ACME LTDA', '11.222.333/0001-81'), co('co-2', 'OUTRA SA', '44.555.666/0001-02')];
  const contacts = [ct('ct-1', 'ana@acme.example', 'co-1'), ct('ct-2', 'bia@outra.example', 'co-2')];
  const deals = [dl('dl-1', 'co-1', 'prop-1'), dl('dl-2', 'co-2')];

  it('completa contato, empresa e negócio a partir dos ids gravados na proposta', () => {
    const r = resolveProposalEmailLinks({
      proposal: prop({ companyId: 'co-1', contactId: 'ct-1', dealId: 'dl-1' }), contacts, companies, deals,
    });
    assert.deepEqual(r.links, { contactId: 'ct-1', companyId: 'co-1', dealId: 'dl-1' });
    assert.deepEqual(r.dropped, []);
  });

  it('sem ids: empresa por CNPJ idêntico (máscara diferente), contato por e-mail exato (caixa diferente), negócio que aponta para a proposta', () => {
    const r = resolveProposalEmailLinks({
      proposal: prop({ companyCnpj: '11222333000181', contactEmail: '  ANA@Acme.example ' }), contacts, companies, deals,
    });
    assert.deepEqual(r.links, { contactId: 'ct-1', companyId: 'co-1', dealId: 'dl-1' });
  });

  it('NUNCA por nome: mesmo nome de empresa/contato sem CNPJ nem e-mail idênticos não vincula nada', () => {
    const r = resolveProposalEmailLinks({
      proposal: prop({ companyName: 'ACME LTDA', companyCnpj: '', contactName: 'Fulano Teste', contactEmail: '' }),
      contacts, companies, deals: [],
    });
    assert.deepEqual(r.links, { contactId: null, companyId: null, dealId: null });
    // CNPJ diferente com o mesmo nome também não vincula
    const r2 = resolveProposalEmailLinks({
      proposal: prop({ companyName: 'ACME LTDA', companyCnpj: '99.888.777/0001-60', contactEmail: 'ninguem@acme.example' }),
      contacts, companies, deals: [],
    });
    assert.deepEqual(r2.links, { contactId: null, companyId: null, dealId: null });
  });

  it('CNPJ distinto: id da proposta ou do cliente que aponta para outro CNPJ é descartado e o contato dessa empresa também', () => {
    const r = resolveProposalEmailLinks({
      proposal: prop({ companyId: 'co-2', companyCnpj: '11.222.333/0001-81', contactEmail: 'ana@acme.example' }),
      clientLinks: { companyId: 'co-2', contactId: 'ct-2' },
      contacts, companies, deals: [],
    });
    // co-2 tem CNPJ diferente do da proposta: vira co-1 (CNPJ idêntico); ct-2 é de co-2 e é descartado
    assert.equal(r.links.companyId, 'co-1');
    assert.equal(r.links.contactId, 'ct-1');
    assert.ok(r.dropped.some((d) => d.kind === 'companyId' && d.reason === 'CNPJ_CONFLICT'));
    assert.ok(r.dropped.some((d) => d.kind === 'contactId' && d.reason === 'COMPANY_MISMATCH'));
    // sem empresa com o CNPJ da proposta: nenhuma empresa (nunca une CNPJs distintos)
    const r2 = resolveProposalEmailLinks({
      proposal: prop({ companyId: 'co-2', companyCnpj: '99.888.777/0001-60' }), contacts, companies: [companies[1]], deals: [],
    });
    assert.equal(r2.links.companyId, null);
  });

  it('CNPJ de preenchimento do orçamento e correspondência ambígua não vinculam', () => {
    const dupCompanies = [...companies, co('co-3', 'ACME DUPLICADA', '11.222.333/0001-81')];
    const r = resolveProposalEmailLinks({ proposal: prop({ companyCnpj: '11.222.333/0001-81' }), contacts, companies: dupCompanies, deals: [] });
    assert.equal(r.links.companyId, null, 'dois cadastros com o mesmo CNPJ: ambíguo');
    const dupContacts = [...contacts, ct('ct-9', 'ana@acme.example', 'co-1')];
    const r2 = resolveProposalEmailLinks({ proposal: prop({ contactEmail: 'ana@acme.example' }), contacts: dupContacts, companies, deals: [] });
    assert.equal(r2.links.contactId, null, 'dois contatos com o mesmo e-mail: ambíguo');
    const placeholder = co('co-ph', 'MODELO', '18.236.120/0001-58');
    const r3 = resolveProposalEmailLinks({ proposal: prop({ companyCnpj: '18.236.120/0001-58' }), contacts: [], companies: [placeholder], deals: [] });
    assert.equal(r3.links.companyId, null);
  });

  it('carteira: vínculo fora dela é descartado e o próximo candidato válido assume', () => {
    const canSee = (kind: string, id: string) => !['ct-2', 'co-2', 'dl-2'].includes(id) || kind === 'x';
    const r = resolveProposalEmailLinks({
      proposal: prop({ companyId: 'co-1', contactId: 'ct-1', dealId: 'dl-1' }),
      clientLinks: { contactId: 'ct-2', companyId: 'co-2', dealId: 'dl-2' },
      contacts, companies, deals, canSee,
    });
    assert.deepEqual(r.links, { contactId: 'ct-1', companyId: 'co-1', dealId: 'dl-1' });
    const all = resolveProposalEmailLinks({
      proposal: prop({ companyId: 'co-1', contactId: 'ct-1', dealId: 'dl-1' }), contacts, companies, deals, canSee: () => false,
    });
    assert.deepEqual(all.links, { contactId: null, companyId: null, dealId: null });
    assert.ok(all.dropped.every((d) => d.reason === 'OUTSIDE_CARTEIRA'));
  });

  it('negócio de outra empresa ou de outra proposta é descartado; id inexistente do cliente é descartado', () => {
    const r = resolveProposalEmailLinks({
      proposal: prop({ companyId: 'co-1' }), clientLinks: { dealId: 'dl-2', contactId: 'nao-existe' }, contacts, companies, deals: [dl('dl-2', 'co-2'), dl('dl-3', 'co-1', 'prop-outra')],
    });
    assert.equal(r.links.dealId, null);
    assert.equal(r.links.contactId, null);
    const r2 = resolveProposalEmailLinks({ proposal: prop({ companyId: 'co-1', dealId: 'dl-3' }), contacts, companies, deals: [dl('dl-3', 'co-1', 'prop-outra')] });
    assert.equal(r2.links.dealId, null);
    assert.ok(r2.dropped.some((d) => d.reason === 'DEAL_PROPOSAL_MISMATCH'));
  });

  it('sem proposta: só valida os vínculos do cliente (existência, carteira)', () => {
    const r = resolveProposalEmailLinks({ proposal: null, clientLinks: { contactId: 'ct-1', companyId: 'co-1' }, contacts, companies, deals });
    assert.deepEqual(r.links, { contactId: 'ct-1', companyId: 'co-1', dealId: null });
  });
});

// ---------------------------------------------------------------------------
// Rota POST /api/communications/send-email
// ---------------------------------------------------------------------------
function tokenFor(uid: string, email: string, name: string, roleId: string, scope: string, crm = true) {
  return signStiHubSessionToken({
    uid, email, name, roleId, scope,
    enabledModules: crm ? ['CRM', 'ERP'] : ['ERP'],
    moduleAccess: crm ? { crm: true, erp: true, chamados: false } : { crm: false, erp: true, chamados: false },
    mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR', iat: Date.now() - 1000, exp: Date.now() + 3_600_000,
  } as Parameters<typeof signStiHubSessionToken>[0]);
}

function setup() {
  const repo: CrmRepository = createInMemoryRepository();
  const router = new CrmApiRouter(repo);
  const mk = (email: string, name: string, roleId: string, extra: Record<string, unknown> = {}) => {
    repo.upsertRbacUser({ email, name, roleId, ...extra } as never);
    for (const t0 = Date.now(); Date.now() === t0; );
    return repo.findRbacUserRecord('', email)!;
  };
  const a = mk('vend.a@setatelecom.com.br', 'Vendedor A', 'VENDEDOR_SALES');
  const b = mk('vend.b@setatelecom.com.br', 'Vendedor B', 'VENDEDOR_SALES');
  const adm = mk('adm.w@setatelecom.com.br', 'Admin W', 'SUPER_ADMIN');
  const tokA = tokenFor(a.id, a.email, 'Vendedor A', 'VENDEDOR_SALES', 'PROPRIOS');
  const tokAdm = tokenFor(adm.id, adm.email, 'Admin W', 'SUPER_ADMIN', 'TODOS');

  const coA = repo.createCompany({ name: 'EMPRESA DO A', domain: 'a.com.br', cnpj: '11.111.111/0001-11' });
  const coB = repo.createCompany({ name: 'EMPRESA SECRETA B', domain: 'b.com.br', cnpj: '99.999.999/0001-99' });
  const cA = repo.createContact({ firstName: 'ContatoA', lastName: 'Um', email: 'a1@a.com.br', companyId: coA.id, ownerId: a.id } as never);
  const cB = repo.createContact({ firstName: 'ContatoB', lastName: 'Secreto', email: 'b1@b.com.br', companyId: coB.id, ownerId: b.id } as never);
  const pipe = repo.listPipelines()[0];
  const dA = repo.createDeal({ title: 'Negócio A', value: 1000, contactId: cA.id, companyId: coA.id, ownerId: a.id, pipelineId: pipe.id, stageId: pipe.stages[0].id } as never);
  const dB = repo.createDeal({ title: 'Negócio SECRETO B', value: 777777, contactId: cB.id, companyId: coB.id, ownerId: b.id, pipelineId: pipe.id, stageId: pipe.stages[0].id } as never);

  const proposal = (over: Partial<ErpCommercialProposal> = {}) =>
    repo.createProposal(
      {
        title: 'Proposta do A', companyName: coA.name, companyCnpj: coA.cnpj || '', contactName: 'ContatoA Um',
        contactEmail: cA.email, sellerEmail: a.email, sellerName: a.name, companyId: null, contactId: null, dealId: null,
        ...over,
      } as never,
      { sellerUserId: a.id }
    );

  const send = async (token: string | undefined, body: Record<string, unknown>) => {
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = 'test';
    try {
      return await router.dispatch({
        method: 'POST', path: '/api/communications/send-email',
        query: { ...HTTP, ...(token ? { _sessionToken: token } : {}) },
        body: { docType: 'PROPOSAL', to: 'destinatario@teste.example', subject: 'Proposta comercial', body: 'Segue a proposta.', ...body },
      } as never);
    } finally {
      if (prev === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prev;
    }
  };
  const emailEvents = (protocol?: string) =>
    repo.listTimelineEvents({ type: 'EMAIL' }).filter((e) => !protocol || String(e.body || '').includes(protocol));
  return { repo, router, a, b, adm, tokA, tokAdm, coA, coB, cA, cB, dA, dB, proposal, send, emailEvents, mk };
}

const sentData = (r: { body: unknown }) => (r.body as { data: { protocol: string; timelineEventId: string } }).data;

describe('POST /api/communications/send-email (PROPOSAL + proposalId) completa vínculos no servidor', () => {
  it('vínculo completado: só proposalId no corpo -> um evento EMAIL com contato, empresa e negócio da proposta', async () => {
    const s = setup();
    const p = s.proposal({ companyId: s.coA.id, contactId: s.cA.id, dealId: s.dA.id });
    const before = s.emailEvents().length;
    const r = await s.send(s.tokA, { proposalId: p.id });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const d = sentData(r);
    const evs = s.emailEvents(d.protocol);
    assert.equal(evs.length, 1, 'um único evento EMAIL');
    assert.equal(s.emailEvents().length, before + 1);
    assert.equal(evs[0].id, d.timelineEventId);
    assert.equal(evs[0].contactId, s.cA.id);
    assert.equal(evs[0].companyId, s.coA.id);
    assert.equal(evs[0].dealId, s.dA.id);
    // continua gravando o histórico da proposta (ERP) e não cria mensagem na loja mailbox
    assert.equal((s.repo.listProposals().find((x) => x.id === p.id)?.emailHistory || []).length, 1);
    const mb = (s.router as unknown as { mailboxStore: { listForRecord: (ref: object, n: number) => Promise<unknown[]> } }).mailboxStore;
    if (mb) assert.equal((await mb.listForRecord({ contactId: s.cA.id }, 10)).length, 0);
  });

  it('proposta sem ids: empresa por CNPJ idêntico e contato por e-mail exato (nunca por nome)', async () => {
    const s = setup();
    const p = s.proposal();
    const r = await s.send(s.tokA, { proposalId: p.code });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const ev = s.emailEvents(sentData(r).protocol)[0];
    assert.equal(ev.companyId, s.coA.id);
    assert.equal(ev.contactId, s.cA.id);

    // mesmo nome, outro CNPJ e outro e-mail: nada vinculado
    const byName = s.proposal({ companyName: s.coA.name, companyCnpj: '55.555.555/0001-55', contactName: 'ContatoA Um', contactEmail: 'outro@a.com.br' });
    const r2 = await s.send(s.tokA, { proposalId: byName.id });
    assert.equal(r2.status, 200, JSON.stringify(r2.body));
    const ev2 = s.emailEvents(sentData(r2).protocol)[0];
    assert.equal(ev2.companyId, null);
    assert.equal(ev2.contactId, null);
    assert.equal(ev2.dealId, null);
  });

  it('CNPJ distinto: proposta com companyId de outro CNPJ não une as empresas', async () => {
    const s = setup();
    // A enxerga a empresa da carteira dela, mas a proposta cita o CNPJ de outra empresa
    const p = s.proposal({ companyId: s.coA.id, companyCnpj: '77.777.777/0001-77', contactEmail: 'ninguem@a.com.br' });
    const r = await s.send(s.tokA, { proposalId: p.id, companyId: s.coA.id });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const ev = s.emailEvents(sentData(r).protocol)[0];
    assert.equal(ev.companyId, null);
  });

  it('fora da carteira: vínculos do cliente e da proposta de outra carteira são descartados; o envio não falha', async () => {
    const s = setup();
    const p = s.proposal({ companyId: s.coB.id, contactId: s.cB.id, dealId: s.dB.id, companyCnpj: s.coB.cnpj || '', contactEmail: s.cB.email });
    const r = await s.send(s.tokA, { proposalId: p.id, contactId: s.cB.id, companyId: s.coB.id, dealId: s.dB.id });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const ev = s.emailEvents(sentData(r).protocol)[0];
    assert.equal(ev.contactId, null);
    assert.equal(ev.companyId, null);
    assert.equal(ev.dealId, null);
    // histórico da proposta no ERP continua sendo gravado (a proposta é do A)
    assert.equal((s.repo.listProposals().find((x) => x.id === p.id)?.emailHistory || []).length, 1);

    // vínculo do cliente fora da carteira cai no da própria proposta, que está dentro dela
    const own = s.proposal({ companyId: s.coA.id, contactId: s.cA.id, dealId: s.dA.id });
    const r2 = await s.send(s.tokA, { proposalId: own.id, contactId: s.cB.id, dealId: s.dB.id });
    assert.equal(r2.status, 200, JSON.stringify(r2.body));
    const ev2 = s.emailEvents(sentData(r2).protocol)[0];
    assert.equal(ev2.contactId, s.cA.id);
    assert.equal(ev2.companyId, s.coA.id);
    assert.equal(ev2.dealId, s.dA.id);
  });

  it('o evento do A não aparece para o B em /api/communications/emails; o admin vê tudo', async () => {
    const s = setup();
    const p = s.proposal({ companyId: s.coA.id, contactId: s.cA.id, dealId: s.dA.id });
    const r = await s.send(s.tokA, { proposalId: p.id });
    assert.equal(r.status, 200);
    const tokB = tokenFor(s.b.id, s.b.email, 'Vendedor B', 'VENDEDOR_SALES', 'PROPRIOS');
    const get = async (tok: string) =>
      ((await s.router.dispatch({ method: 'GET', path: '/api/communications/emails', query: { ...HTTP, _sessionToken: tok } } as never)).body as { data: Array<{ id: string }> }).data;
    assert.equal((await get(tokB)).some((e) => e.id === sentData(r).timelineEventId), false);
    assert.equal((await get(s.tokA)).some((e) => e.id === sentData(r).timelineEventId), true);
  });

  it('admin (escopo TODOS) completa os vínculos de qualquer proposta', async () => {
    const s = setup();
    const p = s.proposal({ companyId: s.coB.id, contactId: s.cB.id, dealId: s.dB.id, companyCnpj: s.coB.cnpj || '' });
    const r = await s.send(s.tokAdm, { proposalId: p.id });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const ev = s.emailEvents(sentData(r).protocol)[0];
    assert.equal(ev.contactId, s.cB.id);
    assert.equal(ev.companyId, s.coB.id);
    assert.equal(ev.dealId, s.dB.id);
  });

  it('usuário só ERP (sem módulo CRM): carteira não verificável, nenhum vínculo gravado, envio ok', async () => {
    const s = setup();
    const erp = s.mk('erp.only@setatelecom.com.br', 'ERP Only', 'VENDEDOR_SALES', {
      enabledModules: ['ERP'], moduleAccess: { crm: false, erp: true, chamados: false },
    });
    const tok = tokenFor(erp.id, erp.email, 'ERP Only', 'VENDEDOR_SALES', 'TODOS', false);
    const p = s.repo.createProposal(
      { title: 'Proposta ERP', companyName: s.coA.name, companyCnpj: s.coA.cnpj || '', contactEmail: s.cA.email, sellerEmail: erp.email, sellerName: erp.name, companyId: s.coA.id, contactId: s.cA.id } as never,
      { sellerUserId: erp.id }
    );
    const r = await s.send(tok, { proposalId: p.id, contactId: s.cA.id });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const ev = s.emailEvents(sentData(r).protocol)[0];
    assert.equal(ev.contactId, null);
    assert.equal(ev.companyId, null);
    assert.equal(ev.dealId, null);
  });

  it('sem proposalId (CISO CSR-8): vínculos do corpo só valem se existem e estão na carteira', async () => {
    const s = setup();
    // da própria carteira: gravados
    const r = await s.send(s.tokA, { contactId: s.cA.id, companyId: s.coA.id, dealId: s.dA.id });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const ev = s.emailEvents(sentData(r).protocol)[0];
    assert.equal(ev.contactId, s.cA.id);
    assert.equal(ev.companyId, s.coA.id);
    assert.equal(ev.dealId, s.dA.id);
    // omitir o proposalId não contorna a carteira (IDOR): registros do B são descartados
    const rb = await s.send(s.tokA, { contactId: s.cB.id, companyId: s.coB.id, dealId: s.dB.id, createFollowUpTask: true });
    assert.equal(rb.status, 200, JSON.stringify(rb.body));
    const evb = s.emailEvents(sentData(rb).protocol)[0];
    assert.equal(evb.contactId, null);
    assert.equal(evb.companyId, null);
    assert.equal(evb.dealId, null);
    const task = (rb.body as { data: { followUpTask: { contactId: string | null; companyId: string | null; dealId: string | null; createdBy?: string } } }).data.followUpTask;
    assert.equal(task.contactId, null);
    assert.equal(task.companyId, null);
    assert.equal(task.dealId, null);
    assert.equal(String(task.createdBy || '').toLowerCase(), s.a.email.toLowerCase());
    // id inexistente também não é gravado
    const rx = await s.send(s.tokA, { contactId: 'ct-que-nao-existe' });
    assert.equal(s.emailEvents(sentData(rx).protocol)[0].contactId, null);
    // outro docType (com ou sem proposalId) passa pela mesma carteira e não completa nada
    const p = s.proposal({ companyId: s.coA.id, contactId: s.cA.id });
    const r3 = await s.send(s.tokA, { docType: 'BOLETO', proposalId: p.id, contactId: s.cB.id });
    const ev3 = s.emailEvents(sentData(r3).protocol)[0];
    assert.equal(ev3.contactId, null);
    assert.equal(ev3.companyId, null);
    // sem vínculo nenhum: nada
    const r2 = await s.send(s.tokA, {});
    const ev2 = s.emailEvents(sentData(r2).protocol)[0];
    assert.equal(ev2.contactId, null);
    assert.equal(ev2.companyId, null);
    assert.equal(ev2.dealId, null);
  });

  it('usuário só ERP sem proposalId: vínculos do corpo descartados (antes gravava qualquer id)', async () => {
    const s = setup();
    const erp = s.mk('erp.only2@setatelecom.com.br', 'ERP Only2', 'VENDEDOR_SALES', {
      enabledModules: ['ERP'], moduleAccess: { crm: false, erp: true, chamados: false },
    });
    const tok = tokenFor(erp.id, erp.email, 'ERP Only2', 'VENDEDOR_SALES', 'TODOS', false);
    const r = await s.send(tok, { contactId: s.cB.id, companyId: s.coB.id, dealId: s.dB.id });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const ev = s.emailEvents(sentData(r).protocol)[0];
    assert.equal(ev.contactId, null);
    assert.equal(ev.companyId, null);
    assert.equal(ev.dealId, null);
  });

  it('follow-up: type/priority fora da lista voltam ao padrão e o criador vem da sessão', async () => {
    const s = setup();
    const r = await s.send(s.tokA, { contactId: s.cA.id, createFollowUpTask: true, followUpType: '<img src=x onerror=1>', followUpPriority: 'URGENTE', createdBy: 'outro@x.com' });
    const t = (r.body as { data: { followUpTask: { type: string; priority: string; createdBy?: string; contactId: string | null } } }).data.followUpTask;
    assert.equal(t.type, 'EMAIL');
    assert.equal(t.priority, 'HIGH');
    assert.equal(String(t.createdBy || '').toLowerCase(), s.a.email.toLowerCase());
    assert.equal(t.contactId, s.cA.id);
  });
});

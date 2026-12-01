// ============================================================================
// STI-hub — página completa do contato (estilo HubSpot): rota, e-mails, linha do
// tempo, associações, RBAC no servidor (crm.contacts + carteira) e renderização.
// Sem rede e sem e-mail real.
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { createInMemoryRepository } from '../src/db/repository';
import { CrmApiRouter } from '../src/api/router';
import {
  ACTIVITY_TABS,
  addContactEmail,
  buildActivityTimeline,
  buildContactCompanyAssociationPatch,
  buildContactEmailsPatch,
  buildContactRecordHref,
  contactCompanies,
  contactEmailList,
  dealsForContact,
  enrichmentFeedbackMessage,
  isTaskOverdue,
  mergeContactDetailWithListed,
  parseContactRecordDeepLink,
  removeContactEmail,
  setPrimaryContactEmail,
  toActivityItems,
} from '../src/app/lib/contact-record';
import { locationFromNav, mergeAppLocationHref, parseAppLocation, appliedNavFromLocation } from '../src/app/lib/app-location';
import ContactRecordPage, { parseContactRecordResponse, type ContactRecordData } from '../src/app/components/contact-record/ContactRecordPage';
import { evaluateStiHubRouteProtection, isPublicStiHubPath, isPublicWebFormsPath } from '../src/middleware';

const src = (...parts: string[]) => readFileSync(join(process.cwd(), ...parts), 'utf8');
const HTTP = { _fromHttpBridge: '1' };
const NOW = new Date('2026-12-01T15:00:00.000Z');

function tokenFor(uid: string, email: string, roleId: string, extra: Record<string, unknown> = {}) {
  return signStiHubSessionToken({
    uid,
    email,
    name: 'Teste',
    roleId,
    scope: roleId === 'SUPER_ADMIN' ? 'TODOS' : 'PROPRIOS',
    enabledModules: ['CRM', 'ERP', 'CHAMADOS'],
    moduleAccess: { crm: true, erp: true, chamados: true },
    mfaVerified: true,
    mfaMethod: 'TOTP_AUTHENTICATOR',
    iat: Date.now() - 1000,
    exp: Date.now() + 3_600_000,
    ...extra,
  } as Parameters<typeof signStiHubSessionToken>[0]);
}

describe('Página do contato — rota própria', () => {
  it('monta e lê ?tela=CRM_CONTACT_RECORD&contato=<id>; id inválido é recusado', () => {
    const href = buildContactRecordHref('c-paulo');
    assert.equal(href, '/?tela=CRM_CONTACT_RECORD&contato=c-paulo');
    assert.equal(parseContactRecordDeepLink(href.slice(1)), 'c-paulo');
    assert.equal(parseContactRecordDeepLink('?contato=<script>'), null);
    assert.equal(parseContactRecordDeepLink('?tela=CRM_DEALS&contato=c-paulo'), null);
    assert.equal(buildContactRecordHref('../x y'), '/?tela=CRM_CONTACTS');
  });

  it('URL da SPA: sincroniza a página do contato e some ao voltar para a lista', () => {
    const route = locationFromNav({ module: 'CONTACTS_COMPANIES', contactsSub: 'CONTACTS', contactRecordId: 'c-paulo' });
    assert.deepEqual(route, { tela: 'CRM_CONTACT_RECORD', contato: 'c-paulo' });
    const href = mergeAppLocationHref('/?tela=CRM_DEALS&deal=d1', route);
    assert.equal(href, '/?deal=d1&tela=CRM_CONTACT_RECORD&contato=c-paulo');
    const back = mergeAppLocationHref(href, locationFromNav({ module: 'CONTACTS_COMPANIES', contactsSub: 'CONTACTS' }));
    assert.ok(!back.includes('contato='), back);
    const parsed = parseAppLocation('?tela=CRM_CONTACT_RECORD&contato=c-paulo');
    assert.deepEqual(parsed, { tela: 'CRM_CONTACT_RECORD', contato: 'c-paulo' });
    assert.deepEqual(appliedNavFromLocation(parsed!), {
      kind: 'crm',
      module: 'CONTACTS_COMPANIES',
      contactsSub: 'CONTACTS',
      contactRecordId: 'c-paulo',
    });
    assert.deepEqual(parseAppLocation('?tela=CRM_CONTACT_RECORD'), { tela: 'CRM_CONTACTS' });
  });

  it('navegação: nome do contato no negócio e na lista abre a página; e-mail segue no compositor', () => {
    const page = src('src', 'app', 'page.tsx');
    assert.match(page, /onOpenContact=\{openContactRecord\}/);
    assert.match(page, /setContactRecordId\(id\);[\s\S]{0,400}buildContactRecordHref\(id\)[\s\S]{0,200}pushState/);
    assert.match(page, /if \(!canViewContactRecord\) \{\s*showToast\('Seu perfil não tem permissão para abrir este contato\.'\)/);
    assert.match(page, /<ContactRecordPage[\s\S]{0,200}contactId=\{contactRecordId\}/);
    assert.match(page, /onOpenContactRecord=\{openContactRecord\}/);
    assert.match(page, /addEventListener\('popstate'/);
    const tab = src('src', 'app', 'components', 'ContactsCompaniesTab.tsx');
    assert.match(tab, /const openContactView = \(id: string\) => \{\s*if \(onOpenContactRecord && canViewContacts\)/);
    assert.ok((tab.match(/openContactView\(/g) || []).length >= 5);
    // e-mail do contato no card do negócio continua abrindo o compositor flutuante
    const deal = src('src', 'app', 'components', 'DealRecordDrawer.tsx');
    assert.match(deal, /onOpen=\{onOpenContact\}/);
    assert.match(deal, /onEmail=/);
  });
});

describe('Página do contato — e-mails cadastrados', () => {
  it('lista principal + adicionais (inclui hs_additional_emails) e ignora inventado/ inválido', () => {
    const list = contactEmailList({
      email: 'Paulo.Cunha@foxconn.com',
      customProperties: {
        additionalEmails: ['paulo@gmail.com', 'paulo.cunha@foxconn.com', 'xx'],
        hs_additional_emails: 'paulo.ti@foxconn.com;paulo.qyf0@contato.setatelecom.com.br',
      },
    });
    assert.deepEqual(list, ['paulo.cunha@foxconn.com', 'paulo@gmail.com', 'paulo.ti@foxconn.com']);
    assert.deepEqual(contactEmailList({ email: 'paulo.qyf0@contato.setatelecom.com.br' }), []);
  });

  it('adicionar valida formato e duplicado; remover e tornar principal', () => {
    const base = ['a@empresa.com.br'];
    const bad = addContactEmail(base, 'sem-arroba');
    assert.equal(bad.ok, false);
    const dup = addContactEmail(base, 'A@empresa.com.br');
    assert.equal(dup.ok, false);
    const ok = addContactEmail(base, 'b@empresa.com.br');
    assert.equal(ok.ok, true);
    assert.deepEqual(setPrimaryContactEmail(ok.emails, 'b@empresa.com.br'), ['b@empresa.com.br', 'a@empresa.com.br']);
    assert.deepEqual(removeContactEmail(ok.emails, 'a@empresa.com.br'), ['b@empresa.com.br']);
  });

  it('patch: principal em email, demais em customProperties.additionalEmails (mesclado)', () => {
    const patch = buildContactEmailsPatch({ email: 'a@x.com.br', customProperties: { city: 'SP' } }, ['b@x.com.br', 'a@x.com.br']);
    assert.equal(patch.email, 'b@x.com.br');
    assert.deepEqual(patch.customProperties, { city: 'SP', additionalEmails: ['a@x.com.br'] });
  });

  it('detalhe sem e-mail é completado pelo registro da lista (caso Paulo Cunha)', () => {
    const merged = mergeContactDetailWithListed(
      { id: 'c-paulo', email: '', phone: null, jobTitle: null, customProperties: {} },
      { email: 'paulo.cunha@foxconn.com', phone: '11987654321', jobTitle: 'Gerente de TI', customProperties: {} }
    );
    assert.equal(merged.email, 'paulo.cunha@foxconn.com');
    assert.equal(merged.phone, '11987654321');
  });

  it('formulário ABM usa a lista de e-mails e o servidor guarda os adicionais sem apagar nada', () => {
    const sections = src('src', 'app', 'components', 'contact-record', 'ContactRecordSections.tsx');
    assert.match(sections, /<ContactEmailsEditor emails=\{emails\}/);
    assert.match(sections, /\.\.\.buildContactEmailsPatch\(contact, emails\)/);
    const repo = createInMemoryRepository();
    const c = repo.createContact({ firstName: 'Paulo', lastName: 'Cunha', email: 'paulo.cunha@foxconn.com' } as never);
    repo.updateContact(c.id, { ...buildContactEmailsPatch(c, ['paulo.cunha@foxconn.com', 'paulo@gmail.com']) } as never);
    const after = repo.getContactById(c.id)!;
    assert.equal(after.email, 'paulo.cunha@foxconn.com');
    assert.deepEqual(contactEmailList(after), ['paulo.cunha@foxconn.com', 'paulo@gmail.com']);
  });
});

describe('Página do contato — linha do tempo', () => {
  const items = toActivityItems({
    now: NOW,
    timeline: [
      { id: 't1', type: 'NOTE', title: 'Observação de visita', body: 'Cliente quer switches', actor: 'Marcéllo', createdAt: '2026-11-20T13:00:00.000Z' },
      { id: 't2', type: 'CALL', title: 'Ligação', body: '', actor: 'Marcéllo', createdAt: '2026-10-05T13:00:00.000Z' },
      { id: 't3', type: 'STAGE_CHANGE', title: 'Etapa', body: '', actor: 'Sistema', createdAt: '2026-11-21T13:00:00.000Z' },
    ],
    tasks: [
      { id: 'k1', title: 'Enviar proposta', status: 'NOT_STARTED', priority: 'HIGH', dueDate: '2026-11-25', dueTime: '09:00', createdAt: '2026-11-20T10:00:00.000Z' },
      { id: 'k2', title: 'Follow-up', status: 'COMPLETED', dueDate: '2026-11-10', dueTime: '09:00', completedAt: '2026-11-10T12:00:00.000Z', createdAt: '2026-11-01T10:00:00.000Z' },
    ],
    emails: [
      { id: 'e1', direction: 'ENVIADO', subject: 'Proposta Cisco', bodyPreview: 'Segue', fromName: 'Marcéllo', occurredAt: '2026-11-22T13:00:00.000Z', openCount: 2 },
    ],
  });

  it('agrupa por mês (mais recente primeiro) e separa tarefas atrasadas em "Vencido"', () => {
    const tl = buildActivityTimeline(items, { now: NOW });
    assert.equal(tl.total, 6);
    assert.deepEqual(tl.overdue.map((i) => i.id), ['task:k1']);
    assert.deepEqual(tl.groups.map((g) => g.label), ['novembro de 2026', 'outubro de 2026']);
    assert.equal(tl.groups[0].items[0].id, 'email:e1');
    assert.equal(isTaskOverdue({ id: 'x', title: 'x', status: 'NOT_STARTED', dueDate: '2026-12-31', createdAt: '' }, NOW), false);
  });

  it('abas, tipo, busca (sem acento) e período', () => {
    assert.deepEqual(ACTIVITY_TABS.map((t) => t.id), ['ALL', 'NOTE', 'EMAIL', 'CALL', 'TASK', 'MEETING']);
    assert.equal(buildActivityTimeline(items, { tab: 'EMAIL', now: NOW }).total, 1);
    assert.equal(buildActivityTimeline(items, { tab: 'TASK', now: NOW }).total, 2);
    assert.equal(buildActivityTimeline(items, { type: 'CALL', now: NOW }).total, 1);
    assert.equal(buildActivityTimeline(items, { search: 'observacao', now: NOW }).total, 1);
    const last30 = buildActivityTimeline(items, { range: '30', now: NOW });
    assert.ok(!last30.groups.some((g) => g.label.startsWith('outubro')));
    assert.equal(last30.overdue.length, 1);
  });
});

describe('Página do contato — associações', () => {
  it('empresas: principal com tag + adicionais; patch de associação mesclado', () => {
    const companies = [
      { id: 'co1', name: 'FOXCONN' },
      { id: 'co2', name: 'Seta' },
    ];
    const list = contactCompanies({ id: 'c1', companyId: 'co1', customProperties: { associatedCompanyIds: ['co2', 'co1'] } }, companies);
    assert.deepEqual(list.map((x) => [x.company.id, x.primary]), [['co1', true], ['co2', false]]);
    assert.deepEqual(buildContactCompanyAssociationPatch({ id: 'c1', companyId: null, customProperties: { a: 1 } }, ['co1', 'co2']), {
      companyId: 'co1',
      customProperties: { a: 1, associatedCompanyIds: ['co2'] },
    });
  });

  it('negócios: contato principal ou associado (associatedContactIds)', () => {
    const deals = [
      { id: 'd1', contactId: 'c1', customProperties: {} },
      { id: 'd2', contactId: 'c9', customProperties: { associatedContactIds: ['c1'] } },
      { id: 'd3', contactId: 'c9', customProperties: {} },
    ];
    assert.deepEqual(dealsForContact('c1', deals).map((d) => d.id), ['d1', 'd2']);
  });

  it('reaproveita o painel de associação e o PATCH do negócio (sem duplicar)', () => {
    const page = src('src', 'app', 'components', 'contact-record', 'ContactRecordPage.tsx');
    assert.match(page, /<AssociationSidePanel/);
    assert.match(page, /buildDealAssociationPatch\(deal, 'contacts', \[data\.id\]\)/);
    assert.match(page, /buildContactCompanyAssociationPatch\(data, ids\)/);
    assert.match(page, /<HubSpotCardEmailComposer[\s\S]{0,400}whenOutlookReady=\{\s*<CrmEmailComposerModal/);
    assert.match(page, /<NoteWindow/);
    assert.match(page, /<TaskWindow/);
    assert.match(page, /<MeetingSchedulerModal/);
    assert.match(page, /enrichmentFeedbackMessage\(result\)/);
  });
});

describe('Página do contato — RBAC no servidor (GET /api/contacts/:id/record)', () => {
  function setup() {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const sellerEmail = 'vendedor.pagina@setatelecom.com.br';
    repo.upsertRbacUser({ email: sellerEmail, name: 'Vendedor', roleId: 'VENDEDOR_SALES' } as never);
    const seller = repo.findRbacUserRecord('', sellerEmail)!;
    const company = repo.createCompany({ name: 'FOXCONN', domain: 'foxconn.com.br' });
    const mine = repo.createContact({ firstName: 'Paulo', lastName: 'Cunha', email: 'paulo.cunha@foxconn.com', companyId: company.id, ownerId: seller.id } as never);
    const other = repo.createContact({ firstName: 'Outro', lastName: 'Dono', email: 'outro@foxconn.com', ownerId: 'usr-alguem' } as never);
    const pipe = repo.listPipelines()[0];
    const deal = repo.createDeal({ title: 'Venda de Switches Cisco C3850', value: 50000, contactId: mine.id, companyId: company.id, ownerId: seller.id, pipelineId: pipe.id, stageId: pipe.stages[0].id } as never);
    const tok = (extra: Record<string, unknown> = {}) => tokenFor(seller.id, sellerEmail, 'VENDEDOR_SALES', extra);
    const get = (id: string, token?: string) =>
      router.dispatch({ method: 'GET', path: `/api/contacts/${id}/record`, query: { ...HTTP, ...(token ? { _sessionToken: token } : {}) }, body: {} });
    return { repo, router, seller, mine, other, deal, company, tok, get };
  }

  it('sem sessão: 401', async () => {
    const { mine, get } = setup();
    const r = await get(mine.id);
    assert.equal(r.status, 401);
    assert.equal((r.body as { code?: string }).code, 'MFA_AUTH_REQUIRED');
    assert.ok(!JSON.stringify(r.body).includes('paulo.cunha@foxconn.com'));
  });

  it('dentro da carteira: 200 com empresa principal, negócio com etapa, timeline e permissões', async () => {
    const { mine, get, tok, deal, company } = setup();
    const r = await get(mine.id, tok());
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
    const data = (r.body as { data: ContactRecordData }).data;
    assert.equal(data.id, mine.id);
    assert.deepEqual(data.companies.map((c) => [c.id, c.primary]), [[company.id, true]]);
    assert.deepEqual(data.deals.map((d) => d.id), [deal.id]);
    assert.ok(typeof data.deals[0].stageName === 'string' && data.deals[0].stageName.length > 0);
    assert.ok(Array.isArray(data.timeline));
    assert.equal(typeof data.permissions.canEdit, 'boolean');
  });

  it('fora da carteira (escopo PROPRIOS): 404, sem revelar o registro', async () => {
    const { other, get, tok } = setup();
    const r = await get(other.id, tok());
    assert.equal(r.status, 404);
    assert.ok(!JSON.stringify(r.body).includes('outro@foxconn.com'));
  });

  it('sem crm.contacts.view: 403 (fail-closed)', async () => {
    const { repo, seller, mine, get, tok } = setup();
    repo.upsertRbacUser({
      email: seller.email,
      crmItemPermissions: { 'crm.contacts': { view: false, edit: false, delete: false } },
    } as never);
    const rec = repo.findRbacUserRecord('', seller.email)!;
    rec.crmItemPermissions = { ...(rec.crmItemPermissions || {}), 'crm.contacts': { view: false, edit: false, delete: false } };
    rec.itemPermissions = { ...(rec.itemPermissions || {}), 'crm.contacts': { view: false, edit: false, delete: false } };
    const r = await get(mine.id, tok());
    assert.equal(r.status, 403);
    assert.equal((r.body as { code?: string }).code, 'CRM_CONTACTS_FORBIDDEN');
  });

  it('sem crm.deals_kanban.view: página abre, mas sem negócios', async () => {
    const { repo, seller, mine, get, tok } = setup();
    const rec = repo.findRbacUserRecord('', seller.email)!;
    rec.crmItemPermissions = { ...(rec.crmItemPermissions || {}), 'crm.deals_kanban': { view: false, edit: false, delete: false } };
    rec.itemPermissions = { ...(rec.itemPermissions || {}), 'crm.deals_kanban': { view: false, edit: false, delete: false } };
    const r = await get(mine.id, tok());
    assert.equal(r.status, 200);
    const data = (r.body as { data: ContactRecordData }).data;
    assert.deepEqual(data.deals, []);
    assert.equal(data.permissions.canViewDeals, false);
  });

  it('id malformado ou encoding inválido: 400, sem leitura do registro', async () => {
    const { get, tok } = setup();
    const token = tok();
    const bad = ['a'.repeat(200), 'id com espaço', '<script>', '..'];
    for (const id of bad) {
      const r = await get(id, token);
      assert.equal(r.status, 400, `${id} => ${r.status} ${JSON.stringify(r.body)}`);
      assert.equal((r.body as { code?: string }).code, 'CONTACT_ID_INVALID');
    }
    // Barra no id não casa a rota (não atravessa para outro recurso).
    const traversal = await get('../etc', token);
    assert.ok(traversal.status === 400 || traversal.status === 404, String(traversal.status));
    assert.ok(!JSON.stringify(traversal.body).includes('paulo.cunha'));
    const malformed = await get('%E0%A4%A', token);
    assert.equal(malformed.status, 400);
    assert.equal((malformed.body as { code?: string }).code, 'CONTACT_ID_INVALID');
    assert.ok(!JSON.stringify(malformed.body).includes('paulo.cunha'));
  });

  it('empresa associada e negócio fora da carteira não vazam CNPJ nem valor', async () => {
    const { repo, mine, get, tok, company } = setup();
    const hiddenCo = repo.createCompany({ name: 'OUTRA SA', domain: 'outra.com.br', cnpj: '12.345.678/0001-99' });
    repo.updateContact(mine.id, { customProperties: { associatedCompanyIds: [hiddenCo.id] } });
    const pipe = repo.listPipelines()[0];
    repo.createDeal({
      title: 'Segredo do outro dono',
      value: 888888,
      contactId: mine.id,
      companyId: hiddenCo.id,
      ownerId: 'usr-alguem',
      pipelineId: pipe.id,
      stageId: pipe.stages[0].id,
    } as never);
    const r = await get(mine.id, tok());
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
    const raw = JSON.stringify(r.body);
    assert.ok(!raw.includes('12.345.678/0001-99'), raw.slice(0, 500));
    assert.ok(!raw.includes('OUTRA SA'));
    assert.ok(!raw.includes('Segredo do outro dono'));
    assert.ok(!raw.includes('888888'));
    const data = (r.body as { data: ContactRecordData }).data;
    assert.deepEqual(data.companies.map((c) => c.id), [company.id]);
    assert.ok(!data.deals.some((d) => d.title === 'Segredo do outro dono'));
  });

  it('resposta com PII traz Cache-Control no-store e não inclui segredos de credencial', async () => {
    const { mine, get, tok } = setup();
    const r = await get(mine.id, tok());
    assert.equal(r.status, 200);
    const cc = String((r.headers || {})['Cache-Control'] || '');
    assert.match(cc, /no-store/);
    const raw = JSON.stringify(r.body);
    assert.doesNotMatch(raw, /passwordHash|totpSecret|accessToken|refreshToken/i);
  });

  it('GET /api/contacts/:id/record não é rota pública do middleware', () => {
    const paths = [
      '/api/contacts/c-1/record',
      '/api/contacts/form-site-contato/record',
      '/api/public/forms/c-1/record',
    ];
    for (const p of paths) {
      assert.equal(isPublicStiHubPath(p, 'GET'), false, p);
      assert.equal(isPublicWebFormsPath(p, 'GET'), false, p);
      const ev = evaluateStiHubRouteProtection({ pathname: p, method: 'GET', sessionToken: null });
      assert.equal(ev.allowed, false, p);
      assert.ok(ev.statusCode === 401 || ev.redirectTo, p);
    }
  });

  it('resposta 403/404 vira estado de bloqueio na tela', () => {
    assert.equal(parseContactRecordResponse(403, {}).state, 'forbidden');
    assert.equal(parseContactRecordResponse(404, {}).state, 'not_found');
    assert.equal(parseContactRecordResponse(500, { error: 'x' }).state, 'error');
  });
});

describe('Página do contato — renderização e blocos mantidos', () => {
  const data: ContactRecordData = {
    id: 'c-paulo',
    firstName: 'Paulo',
    lastName: 'Cunha',
    email: 'paulo.cunha@foxconn.com',
    phone: '11987654321',
    jobTitle: 'Gerente de TI',
    department: 'TI',
    companyId: 'co-fox',
    lifecycleStage: 'OPPORTUNITY',
    leadStatus: 'IN_PROGRESS',
    buyingRole: 'DECISOR',
    leadScore: 78,
    completenessScore: 83,
    customProperties: { additionalEmails: ['paulo@gmail.com'], mobile: '11999998888' },
    nextBestAction: { title: 'Agendar demonstração', reason: 'Negócio aberto sem reunião há 10 dias', priority: 'ALTA', suggestedDueInDays: 2 },
    company: { id: 'co-fox', name: 'FOXCONN', domain: 'foxconn.com.br', customProperties: { telefone: '1139584929' } },
    companies: [{ id: 'co-fox', name: 'FOXCONN', domain: 'foxconn.com.br', customProperties: { telefone: '1139584929' }, primary: true }],
    deals: [{ id: 'd1', title: 'Venda de Switches Cisco C3850', value: 50000, expectedCloseDate: '2026-12-15', stageId: 's1', stageName: 'Proposta enviada', customProperties: {} }],
    timeline: [{ id: 't1', type: 'NOTE', title: 'Observação de visita', body: 'Cliente quer switches', actor: 'Marcéllo', createdAt: '2026-11-20T13:00:00.000Z', metadata: {}, contactId: 'c-paulo', companyId: null, dealId: null }],
    tasks: [{ id: 'k1', title: 'Enviar proposta', notes: '', type: 'TODO', priority: 'HIGH', status: 'NOT_STARTED', queueName: '', dueDate: '2026-11-25', dueTime: '09:00', reminderMinutesBefore: null, assignedTo: 'Marcéllo', contactId: 'c-paulo', companyId: null, dealId: null, completedAt: null, createdAt: '2026-11-20T10:00:00.000Z', updatedAt: '' }],
    completenessDetail: { score: 83, missingFields: ['LinkedIn'], breakdown: {}, isCriticalIncomplete: false },
    permissions: { canEdit: true, canDelete: true, canViewCompanies: true, canViewDeals: true, canEditDeals: true },
  } as unknown as ContactRecordData;

  const render = (over: Partial<Parameters<typeof ContactRecordPage>[0]> = {}) =>
    renderToStaticMarkup(
      React.createElement(ContactRecordPage, {
        contactId: 'c-paulo',
        initialData: data,
        initialEmails: [],
        onBack: () => {},
        onUpdateContact: async () => {},
        onDeleteContact: async () => {},
        onUpdateDeal: async () => {},
        onEnrichContact: async () => null,
        canSendEmail: true,
        fetcher: (async () => {
          throw new Error('sem rede nos testes');
        }) as unknown as typeof fetch,
        now: NOW,
        ...over,
      })
    );

  it('3 colunas, card do contato, ações rápidas, Sobre, ABM, Smart Data, NBA, Score e Completude', () => {
    const html = render();
    for (const id of ['contact-record-left', 'contact-record-center', 'contact-record-right', 'contact-record-quick-actions', 'contact-record-about', 'contact-record-enrich']) {
      assert.ok(html.includes(`data-testid="${id}"`), id);
    }
    for (const label of ['Observação', 'E-mail', 'Chamada', 'Tarefa', 'Reunião', 'Mais', 'Sobre esse Contato', 'Celular', 'Telefone 2', 'Posição', 'Área', 'Negócios associados']) {
      assert.ok(html.includes(label), label);
    }
    assert.ok(html.includes('Próxima Melhor Ação Recomendada (Next Best Action)'));
    assert.ok(html.includes('Agendar demonstração'));
    assert.ok(html.includes('Lead Score Preditivo'));
    assert.ok(html.includes('78/100'));
    assert.ok(html.includes('Índice de Completude'));
    assert.ok(html.includes('Campos ausentes: LinkedIn'));
    assert.ok(html.includes('Dados Cadastrais, Papel ABM &amp; Smart Data'));
    assert.ok(html.includes('paulo.cunha@foxconn.com'));
    assert.ok(html.includes('paulo@gmail.com'));
    assert.ok(html.includes('data-testid="contact-record-copy-email"'));
    assert.ok(html.includes('Empresas (1)'));
    assert.ok(html.includes('Negócios (1)'));
    assert.ok(html.includes('Principal'));
    assert.ok(html.includes('Venda de Switches Cisco C3850'));
    assert.ok(html.includes('Proposta enviada'));
    assert.ok(html.includes('foxconn.com.br'));
    assert.ok(html.includes('Exibir todos'));
    assert.ok(html.includes('Editar ABM'));
  });

  it('Atividades: sub-abas, busca, filtros, Recolher tudo, Vencido e mês', () => {
    const html = render({ initialCenterTab: 'ACTIVITIES' });
    for (const label of ['Todas', 'Observações', 'E-mails', 'Chamadas', 'Tarefas', 'Reuniões', 'Pesquisar atividades', 'Recolher tudo', 'Vencido', 'novembro de 2026']) {
      assert.ok(html.includes(label), label);
    }
    assert.ok(html.includes('data-testid="contact-activity-overdue"'));
  });

  it('Inteligência: placeholder', () => {
    assert.ok(render({ initialCenterTab: 'INTELLIGENCE' }).includes('data-testid="contact-record-intelligence"'));
  });

  it('RBAC na tela: sem edição some Editar/Adicionar/Enriquecer; sem negócios some o painel', () => {
    const html = render({
      initialData: { ...data, permissions: { canEdit: false, canDelete: false, canViewCompanies: true, canViewDeals: false, canEditDeals: false } },
      canSendEmail: false,
    });
    assert.ok(!html.includes('Editar ABM'));
    assert.ok(!html.includes('data-testid="contact-record-add-company"'));
    assert.ok(!html.includes('data-testid="contact-record-enrich"'));
    assert.ok(!html.includes('data-testid="contact-record-deals"'));
    assert.ok(html.includes('data-testid="contact-record-companies"'));
  });
});

describe('Ficha do contato — blocos únicos e salvar sem travar', () => {
  it('drawer e página usam os mesmos blocos (sem duplicar)', () => {
    const drawer = src('src', 'app', 'components', 'ContactDetailDrawer.tsx');
    assert.match(drawer, /<ContactAbmEditForm/);
    assert.match(drawer, /<ContactInsightCards/);
    assert.match(drawer, /<ContactSmartDataSection/);
    assert.ok(!drawer.includes('Lead Score Preditivo'));
    assert.ok(!drawer.includes('Papel de Compra ABM (Buying Role)'));
    const sections = src('src', 'app', 'components', 'contact-record', 'ContactRecordSections.tsx');
    for (const label of ['Nome *', 'Sobrenome', 'E-mail Corporativo', 'Telefone / WhatsApp', 'Posição', 'Área', 'Empresa Vinculada', 'Papel de Compra ABM (Buying Role)', 'Proprietário da Carteira (Owner Seta)', 'Estágio do Funil (Lifecycle)', 'Status do Lead', 'Cidade', 'UF', 'Lead Intocado (Unworked)', 'Excluir Contato', 'Recálculo automático de Score']) {
      assert.ok(sections.includes(label), label);
    }
    assert.ok((src('src', 'app', 'components', 'ContactsCompaniesTab.tsx').match(/Enriquecimento concluído via/g) || []).length === 0);
    assert.ok(enrichmentFeedbackMessage({ fieldsUpdated: ['cargo'], source: 'X' })!.includes('cargo'));
  });

  it('"Salvando..." não espera a recarga completa e sempre libera o botão', () => {
    const page = src('src', 'app', 'page.tsx');
    assert.match(page, /showToast\('Contato atualizado e persistido com sucesso!'\);\s*\/\/[^\n]*\n\s*void fetchAllCrmData\(\);/);
    const sections = src('src', 'app', 'components', 'contact-record', 'ContactRecordSections.tsx');
    assert.match(sections, /onSaved\?\.\(\);\s*\} catch \{[\s\S]{0,200}\} finally \{\s*setSavingEdit\(false\);/);
  });
});

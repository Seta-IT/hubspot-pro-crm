// ============================================================================
// STI-hub — (1) histórico de alterações amigável (helper único audit-display) e
// (2) RBAC/carteira fail-closed em GET /api/timeline, GET /api/tasks e GET /api/contacts/:id
// (mesmo modelo de GET /api/contacts/:id/record). Sem rede e sem e-mail real.
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AuditHistoryList } from '../src/app/components/CrmRecordAuditHistory';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { createInMemoryRepository } from '../src/db/repository';
import { CrmApiRouter, TRUSTED_INTERNAL_CONTEXT } from '../src/api/router';
import type { CrmRecordAuditEntry } from '../src/db/types';
import {
  AUDIT_MAX_LINES,
  formatAuditWhen,
  presentAuditChanges,
  presentAuditEntry,
  presentAuditHistory,
} from '../src/modules/crm-audit/audit-display';
import { getLifecycleStageLabel } from '../src/app/components/ui-helpers';
import { classifyRouteRequiredModule } from '../src/middleware';

const src = (...parts: string[]) => readFileSync(join(process.cwd(), ...parts), 'utf8');
const HTTP = { _fromHttpBridge: '1' };
const TZ = 'America/Sao_Paulo';
const NOW = new Date('2026-12-02T12:00:00.000Z');

// ----------------------------------------------------------------------------
// 1) Histórico amigável
// ----------------------------------------------------------------------------
function entry(partial: Partial<CrmRecordAuditEntry> & { changes: CrmRecordAuditEntry['changes'] }): CrmRecordAuditEntry {
  return {
    id: 'aud-1',
    timestamp: '2026-12-01T22:37:49.000Z',
    actorName: 'Marcello Mira',
    actorEmail: 'marcello@setatelecom.com.br',
    action: 'UPDATE',
    entityType: 'CONTACT',
    entityId: 'cont-1',
    ...partial,
  } as CrmRecordAuditEntry;
}

describe('Histórico de alterações amigável — mapeamento único', () => {
  const nbaBefore = { actionType: 'CLEAN_DATA', title: 'Corrigir dados de contato inválidos', reason: 'E-mail ou telefone c...', priority: 'HIGH', suggestedDueInDays: 1 };
  const nbaAfter = { actionType: 'EMAIL', title: 'Enviar conteúdo consultivo da cadência', reason: 'Cadência', priority: 'MEDIUM', suggestedDueInDays: 3 };

  it('rótulos em português e valores traduzidos (Sim/Não, enums como a UI)', () => {
    const lines = presentAuditChanges('CONTACT', [
      { field: 'leadScore', before: 60, after: 75 },
      { field: 'isValidEmail', before: false, after: true },
      { field: 'phone', before: null, after: '+5511977092262' },
      { field: 'jobTitle', before: null, after: 'Gerente de TI' },
      { field: 'buyingRole', before: 'DECISOR', after: 'INFLUENCIADOR_TECNICO' },
      { field: 'leadStatus', before: 'NEW', after: 'OPEN_DEAL' },
      { field: 'lifecycleStage', before: 'LEAD', after: 'CUSTOMER' },
    ]);
    const by = Object.fromEntries(lines.map((l) => [l.label, `${l.before} → ${l.after}`]));
    assert.equal(by['Lead Score'], '60 → 75');
    assert.equal(by['E-mail válido'], 'Não → Sim');
    assert.equal(by['Telefone'], '— → +55 11 97709-2262');
    assert.equal(by['Cargo'], '— → Gerente de TI');
    assert.equal(by['Papel ABM'], 'Decisor → Influenciador Técnico');
    assert.equal(by['Status do lead'], 'Novo → Negócio Aberto');
    assert.equal(by['Estágio do ciclo de vida'], 'Lead → Cliente Ativo');
    // mesmos rótulos que a UI usa
    assert.equal(getLifecycleStageLabel('CUSTOMER'), 'Cliente Ativo');
  });

  it('customProperties expande só os subcampos que mudaram (nunca JSON cru)', () => {
    const lines = presentAuditChanges('CONTACT', [
      {
        field: 'customProperties',
        before: { city: 'Jundiaí', state: 'SP', ownerName: 'Marcelo Lopes Mira' },
        after: { city: 'Jundiaí', state: 'SP', ownerName: 'Marcelo Lopes Mira', mobile: '+5511977092262' },
      },
    ]);
    assert.deepEqual(lines.map((l) => [l.label, l.before, l.after]), [['Celular', '—', '+55 11 97709-2262']]);
    const changedCity = presentAuditChanges('CONTACT', [
      { field: 'customProperties', before: { city: 'Jundiaí', state: 'SP' }, after: { city: 'Campinas', state: 'SP' } },
    ]);
    assert.deepEqual(changedCity.map((l) => [l.label, l.before, l.after]), [['Cidade', 'Jundiaí', 'Campinas']]);
    // sem mudança real => nada
    assert.deepEqual(presentAuditChanges('CONTACT', [{ field: 'customProperties', before: { a: 1 }, after: { a: 1 } }]), []);
  });

  it('nextBestAction aparece pelo título; só o motivo mudando não gera linha', () => {
    const lines = presentAuditChanges('CONTACT', [{ field: 'nextBestAction', before: nbaBefore, after: nbaAfter }]);
    assert.deepEqual(lines.map((l) => [l.label, l.before, l.after]), [
      ['Próxima melhor ação', 'Corrigir dados de contato inválidos', 'Enviar conteúdo consultivo da cadência'],
    ]);
    assert.deepEqual(presentAuditChanges('CONTACT', [{ field: 'nextBestAction', before: nbaBefore, after: { ...nbaBefore, reason: 'outro' } }]), []);
  });

  it('oculta internos/derivados (_prefixo, normalizedPhone, flags redundantes)', () => {
    const lines = presentAuditChanges('CONTACT', [
      { field: 'email', before: null, after: 'paulo.cunha@foxconn.com' },
      { field: 'isValidEmail', before: false, after: true },
      { field: 'isCorporateEmail', before: false, after: true },
      { field: 'phone', before: null, after: '+5511977092262' },
      { field: 'normalizedPhone', before: null, after: '5511977092262' },
      { field: 'isValidPhone', before: false, after: true },
      { field: '_reconcileJournal', before: null, after: { upsertedDeals: ['d1'] } },
      { field: '_qualquerCoisa', before: 1, after: 2 },
      { field: 'enrichedAt', before: null, after: '2026-12-01T10:00:00.000Z' },
    ]);
    assert.deepEqual(lines.map((l) => l.label), ['E-mail', 'Telefone']);
    // flag sozinha (sem o campo de origem) continua visível
    const alone = presentAuditChanges('CONTACT', [{ field: 'isValidEmail', before: false, after: true }]);
    assert.deepEqual(alone.map((l) => l.label), ['E-mail válido']);
  });

  it('entrada sem nada visível some; autor e ação são mantidos nas demais', () => {
    const hidden = entry({ changes: [{ field: '_reconcileJournal', before: null, after: { a: 1 } }, { field: 'normalizedPhone', before: null, after: '55' }] });
    const shown = entry({ id: 'aud-2', action: 'CLEANUP', changes: [{ field: 'city', before: null, after: 'Jundiaí' }] });
    assert.equal(presentAuditEntry(hidden, { timeZone: TZ, now: NOW }), null);
    const list = presentAuditHistory([hidden, shown], { timeZone: TZ, now: NOW });
    assert.equal(list.length, 1);
    assert.equal(list[0].authorName, 'Marcello Mira');
    assert.equal(list[0].authorEmail, 'marcello@setatelecom.com.br');
    assert.equal(list[0].actionLabel, 'Higienizou');
  });

  it('data amigável: Hoje/Ontem/data, sem segundos; completa no tooltip', () => {
    assert.equal(formatAuditWhen('2026-12-02T10:30:00.000Z', { timeZone: TZ, now: NOW }), 'Hoje, 07:30');
    assert.equal(formatAuditWhen('2026-12-01T22:37:49.000Z', { timeZone: TZ, now: NOW }), 'Ontem, 19:37');
    assert.equal(formatAuditWhen('2026-11-20T15:00:00.000Z', { timeZone: TZ, now: NOW }), '20/11/2026, 12:00');
    const e = presentAuditEntry(entry({ changes: [{ field: 'city', before: 'A', after: 'B' }] }), { timeZone: TZ, now: NOW })!;
    assert.equal(e.when, 'Ontem, 19:37');
    assert.equal(e.whenFull, '01/12/2026 19:37:49');
  });

  it('caso real: entrada com tudo cru vira linhas legíveis, sem JSON nem chaves internas', () => {
    const e = presentAuditEntry(
      entry({
        changes: [
          { field: 'email', before: null, after: 'paulo.cunha@foxconn.com' },
          { field: 'leadScore', before: 60, after: 75 },
          { field: 'isValidEmail', before: false, after: true },
          { field: 'nextBestAction', before: nbaBefore, after: nbaAfter },
          { field: 'customProperties', before: { city: 'Jundiaí', state: 'SP' }, after: { city: 'Jundiaí', state: 'SP', mobile: '+5511977092262' } },
          { field: 'isCorporateEmail', before: false, after: true },
          { field: '_reconcileJournal', before: null, after: { upsertedDeals: [] } },
          { field: 'jobTitle', before: null, after: 'Gerente' },
          { field: 'buyingRole', before: 'DECISOR', after: 'INFLUENCIADOR_TECNICO' },
          { field: 'leadStatus', before: 'NEW', after: 'OPEN_DEAL' },
          { field: 'lifecycleStage', before: 'LEAD', after: 'CUSTOMER' },
          { field: 'normalizedPhone', before: null, after: '5511977092262' },
        ],
      }),
      { timeZone: TZ, now: NOW }
    )!;
    const text = e.lines.map((l) => `${l.label}: ${l.before} → ${l.after}`).join('\n');
    assert.ok(!/[{}\[\]]|_reconcile|normalizedPhone|isValid|isCorporate|true|false/.test(text), text);
    assert.deepEqual(
      e.lines.map((l) => l.label),
      ['E-mail', 'Lead Score', 'Próxima melhor ação', 'Celular', 'Cargo', 'Papel ABM', 'Status do lead', 'Estágio do ciclo de vida']
    );
  });

  it('empresa (cidade/estado/setor), valores longos truncados e limite de linhas', () => {
    const c = presentAuditChanges('COMPANY', [
      { field: 'city', before: 'Jundiaí', after: 'Campinas' },
      { field: 'state', before: 'SP', after: 'SP' },
      { field: 'industry', before: null, after: 'x'.repeat(300) },
      { field: 'isTargetAccount', before: false, after: true },
      { field: 'annualRevenue', before: null, after: 1500000 },
    ]);
    assert.deepEqual(c.map((l) => l.label), ['Cidade', 'Setor', 'Conta-alvo (ABM)', 'Receita anual']);
    assert.ok(c[1].after.length <= 120);
    assert.equal(c[2].after, 'Sim');
    assert.match(c[3].after, /R\$\s?1\.500\.000,00/);
    const many = entry({ changes: Array.from({ length: 20 }, (_, i) => ({ field: `campo${i}`, before: 'a', after: 'b' })) });
    const e = presentAuditEntry(many, { timeZone: TZ, now: NOW })!;
    assert.equal(e.lines.length, AUDIT_MAX_LINES);
    assert.equal(e.hiddenLineCount, 8);
  });

  it('MERGE e CREATE: sem linhas de alteração, com resumo/detalhes', () => {
    const m = presentAuditEntry(
      entry({ action: 'MERGE', entityType: 'COMPANY', changes: [], metadata: { duplicateId: 'c2', duplicateCnpj: null, primaryId: 'c1', primaryCnpj: '12.345.678/0001-99' } }),
      { timeZone: TZ, now: NOW }
    )!;
    assert.equal(m.mergeText, 'c2 (CNPJ —) → c1 (CNPJ 12.345.678/0001-99)');
    const c = presentAuditEntry(entry({ action: 'CREATE', changes: [{ field: 'email', before: null, after: 'a@b.com' }], details: 'Criado' }), { timeZone: TZ, now: NOW })!;
    assert.equal(c.actionLabel, 'Criou');
    assert.equal(c.lines.length, 0);
  });

  it('renderiza a lista amigável (autor, ação, data, linhas) e esconde entradas só-técnicas', () => {
    const entries = presentAuditHistory(
      [
        entry({ id: 'a1', changes: [{ field: 'leadScore', before: 60, after: 75 }, { field: 'isValidEmail', before: false, after: true }] }),
        entry({ id: 'a2', changes: [{ field: '_reconcileJournal', before: null, after: { upsertedDeals: [] } }] }),
      ],
      { timeZone: TZ, now: NOW }
    );
    const html = renderToStaticMarkup(React.createElement(AuditHistoryList, { entries }));
    assert.match(html, /Marcello Mira/);
    assert.match(html, /Editou/);
    assert.match(html, /Ontem, 19:37/);
    assert.match(html, /Lead Score<\/span>:/);
    assert.match(html, /E-mail válido/);
    assert.match(html, /Não/);
    assert.equal((html.match(/data-testid="crm-audit-entry"/g) || []).length, 1);
    assert.doesNotMatch(html, /_reconcile|upsertedDeals|\{&quot;|true|false/);
  });

  it('tela usa o helper único em contato (página e drawer) e empresa; sem JSON.stringify na UI', () => {
    const ui = src('src/app/components/CrmRecordAuditHistory.tsx');
    assert.match(ui, /presentAuditHistory/);
    assert.doesNotMatch(ui, /JSON\.stringify/);
    assert.match(src('src/app/components/contact-record/ContactRecordPage.tsx'), /CrmRecordAuditHistory/);
    assert.match(src('src/app/components/ContactDetailDrawer.tsx'), /CrmRecordAuditHistory/);
    assert.match(src('src/app/components/ContactsCompaniesTab.tsx'), /CrmRecordAuditHistory/);
  });
});

// ----------------------------------------------------------------------------
// 2) RBAC / carteira
// ----------------------------------------------------------------------------
function tokenFor(uid: string, email: string, roleId: string, scope = 'PROPRIOS', onlyChamados = false) {
  return signStiHubSessionToken({
    uid,
    email,
    name: 'Teste',
    roleId,
    scope,
    enabledModules: onlyChamados ? ['CHAMADOS'] : ['CRM', 'ERP', 'CHAMADOS'],
    moduleAccess: onlyChamados ? { crm: false, erp: false, chamados: true } : { crm: true, erp: true, chamados: true },
    mfaVerified: true,
    mfaMethod: 'TOTP_AUTHENTICATOR',
    iat: Date.now() - 1000,
    exp: Date.now() + 3_600_000,
  } as Parameters<typeof signStiHubSessionToken>[0]);
}

function setup() {
  const repo = createInMemoryRepository();
  const router = new CrmApiRouter(repo);
  const sellerEmail = 'vendedor.carteira@setatelecom.com.br';
  repo.upsertRbacUser({ email: sellerEmail, name: 'Vendedor Carteira', roleId: 'VENDEDOR_SALES' } as never);
  const seller = repo.findRbacUserRecord('', sellerEmail)!;
  // upsertRbacUser gera o id a partir do relógio (ms): espera virar o ms para não colidir ids.
  for (const t0 = Date.now(); Date.now() === t0; );
  const adminEmail = 'admin.carteira@setatelecom.com.br';
  repo.upsertRbacUser({ email: adminEmail, name: 'Admin Carteira', roleId: 'SUPER_ADMIN' } as never);
  const admin = repo.findRbacUserRecord('', adminEmail)!;

  const myCo = repo.createCompany({ name: 'FOXCONN', domain: 'foxconn.com.br', cnpj: '11.111.111/0001-11' });
  const otherCo = repo.createCompany({ name: 'EMPRESA SECRETA', domain: 'secreta.com.br', cnpj: '99.999.999/0001-99' });
  const mine = repo.createContact({ firstName: 'Paulo', lastName: 'Cunha', email: 'paulo.cunha@foxconn.com', companyId: myCo.id, ownerId: seller.id } as never);
  const other = repo.createContact({ firstName: 'Outro', lastName: 'Dono', email: 'outro.dono@secreta.com.br', companyId: otherCo.id, ownerId: 'usr-alguem' } as never);
  const pipe = repo.listPipelines()[0];
  const myDeal = repo.createDeal({ title: 'Meu negócio', value: 50000, contactId: mine.id, companyId: myCo.id, ownerId: seller.id, pipelineId: pipe.id, stageId: pipe.stages[0].id } as never);
  const otherDeal = repo.createDeal({ title: 'Negócio do outro', value: 777777, contactId: other.id, companyId: otherCo.id, ownerId: 'usr-alguem', pipelineId: pipe.id, stageId: pipe.stages[0].id } as never);

  const myMeeting = repo.createTimelineEvent({ type: 'MEETING', title: 'Reunião MINHA', body: null, contactId: mine.id, companyId: myCo.id, dealId: myDeal.id, actor: 'x', metadata: {} } as never);
  const otherMeeting = repo.createTimelineEvent({ type: 'MEETING', title: 'Reunião SECRETA do outro', body: null, contactId: other.id, companyId: otherCo.id, dealId: otherDeal.id, actor: 'x', metadata: {} } as never);
  const orphanMeeting = repo.createTimelineEvent({ type: 'MEETING', title: 'Reunião SEM VÍNCULO', body: null, contactId: null, companyId: null, dealId: null, actor: 'x', metadata: {} } as never);
  const mixedMeeting = repo.createTimelineEvent({ type: 'MEETING', title: 'Reunião MISTA', body: null, contactId: mine.id, companyId: otherCo.id, dealId: null, actor: 'x', metadata: {} } as never);

  const myTask = repo.createTask({ title: 'Tarefa MINHA', contactId: mine.id, companyId: myCo.id, dealId: myDeal.id, assignedTo: seller.email } as never);
  const otherTask = repo.createTask({ title: 'Tarefa SECRETA do outro', contactId: other.id, companyId: otherCo.id, dealId: otherDeal.id, assignedTo: 'outro@setatelecom.com.br' } as never);
  const looseMine = repo.createTask({ title: 'Tarefa avulsa MINHA', assignedTo: seller.email } as never);
  const looseOther = repo.createTask({ title: 'Tarefa avulsa do outro', assignedTo: 'outro@setatelecom.com.br' } as never);

  const sellerTok = tokenFor(seller.id, seller.email, 'VENDEDOR_SALES');
  const adminTok = tokenFor(admin.id, admin.email, 'SUPER_ADMIN', 'TODOS');
  const get = (path: string, token?: string, extra: Record<string, string> = {}) =>
    router.dispatch({ method: 'GET', path, query: { ...HTTP, ...extra, ...(token ? { _sessionToken: token } : {}) }, body: {} });
  const denyItem = (perm: 'crm.contacts' | 'crm.companies' | 'crm.deals_kanban') => {
    const rec = repo.findRbacUserRecord('', seller.email)!;
    const off = { view: false, edit: false, delete: false };
    rec.crmItemPermissions = { ...(rec.crmItemPermissions || {}), [perm]: off };
    rec.itemPermissions = { ...(rec.itemPermissions || {}), [perm]: off };
  };
  return { repo, router, seller, admin, sellerTok, adminTok, get, denyItem, myCo, otherCo, mine, other, myDeal, otherDeal, myMeeting, otherMeeting, orphanMeeting, mixedMeeting, myTask, otherTask, looseMine, looseOther };
}

const titles = (r: { body: unknown }) => ((r.body as { data: Array<{ title: string }> }).data || []).map((x) => x.title);
const SECRETS = ['SECRETA', 'EMPRESA SECRETA', '99.999.999/0001-99', 'outro.dono@secreta.com.br', 'Negócio do outro', '777777', 'Tarefa avulsa do outro'];
const noLeak = (r: { body: unknown }) => {
  const raw = JSON.stringify(r.body);
  for (const s of SECRETS) assert.ok(!raw.includes(s), `vazou "${s}": ${raw.slice(0, 300)}`);
};

describe('RBAC/carteira — GET /api/timeline', () => {
  it('sem sessão: 401 e nada vaza', async () => {
    const { get } = setup();
    const r = await get('/api/timeline', undefined, { type: 'MEETING' });
    assert.equal(r.status, 401);
    noLeak(r);
  });

  it('?type=MEETING: vendedor (PROPRIOS) só vê reuniões da própria carteira', async () => {
    const { get, sellerTok } = setup();
    const r = await get('/api/timeline', sellerTok, { type: 'MEETING' });
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
    assert.deepEqual(titles(r), ['Reunião MINHA']);
    noLeak(r);
    assert.match(String((r.headers || {})['Cache-Control'] || ''), /no-store/);
  });

  it('linha ligada a registro fora da carteira (mista) e sem vínculo não aparecem', async () => {
    const { get, sellerTok } = setup();
    const r = await get('/api/timeline', sellerTok);
    assert.ok(!titles(r).includes('Reunião MISTA'));
    assert.ok(!titles(r).includes('Reunião SEM VÍNCULO'));
    assert.ok(!titles(r).includes('Reunião SECRETA do outro'));
  });

  it('filtro por contato de outra carteira: 404 sem revelar; do próprio: só os dele', async () => {
    const { get, sellerTok, other, mine } = setup();
    const bad = await get('/api/timeline', sellerTok, { contactId: other.id });
    assert.equal(bad.status, 404);
    noLeak(bad);
    const ok = await get('/api/timeline', sellerTok, { contactId: mine.id });
    assert.equal(ok.status, 200);
    assert.ok(titles(ok).includes('Reunião MINHA'));
    noLeak(ok);
    const s2 = setup();
    assert.equal((await s2.get('/api/timeline', s2.sellerTok, { companyId: s2.otherCo.id })).status, 404);
    assert.equal((await s2.get('/api/timeline', s2.sellerTok, { dealId: s2.otherDeal.id })).status, 404);
  });

  it('id malformado no filtro: 400', async () => {
    const { get, sellerTok } = setup();
    for (const v of ['a'.repeat(200), 'id com espaço', '<script>', '../x']) {
      const r = await get('/api/timeline', sellerTok, { contactId: v });
      assert.equal(r.status, 400, v);
      assert.equal((r.body as { code?: string }).code, 'RECORD_ID_INVALID');
    }
  });

  it('sem crm.contacts.view: filtro por contato dá 403', async () => {
    const { get, sellerTok, mine, denyItem } = setup();
    denyItem('crm.contacts');
    const r = await get('/api/timeline', sellerTok, { contactId: mine.id });
    assert.equal(r.status, 403);
    assert.equal((r.body as { code?: string }).code, 'CRM_RECORD_FORBIDDEN');
  });

  it('usuário sem o módulo CRM (só Chamados): 403', async () => {
    const { repo, get } = setup();
    const noc = repo.findRbacUserRecord('', 'henrique.noc@setatelecom.com.br')!;
    const tok = tokenFor(noc.id, noc.email, noc.roleId, noc.scope, true);
    const r = await get('/api/timeline', tok, { type: 'MEETING' });
    assert.ok(r.status === 403, String(r.status));
    noLeak(r);
  });

  it('admin / escopo TODOS continua vendo tudo; contexto interno também', async () => {
    const { get, adminTok, router } = setup();
    const r = await get('/api/timeline', adminTok, { type: 'MEETING' });
    assert.equal(r.status, 200);
    assert.ok(titles(r).includes('Reunião SECRETA do outro') && titles(r).includes('Reunião MINHA') && titles(r).includes('Reunião SEM VÍNCULO'));
    const internal = await router.dispatch({ method: 'GET', path: '/api/timeline', query: { type: 'MEETING' }, body: {}, context: TRUSTED_INTERNAL_CONTEXT });
    assert.equal(internal.status, 200);
    assert.ok(titles(internal).includes('Reunião SECRETA do outro'));
  });
});

describe('RBAC/carteira — GET /api/tasks', () => {
  it('sem sessão: 401', async () => {
    const { get } = setup();
    const r = await get('/api/tasks');
    assert.equal(r.status, 401);
    noLeak(r);
  });

  it('vendedor vê só tarefas da carteira e as avulsas atribuídas a ele; sem CNPJ/negócio alheios', async () => {
    const { get, sellerTok } = setup();
    const r = await get('/api/tasks', sellerTok);
    assert.equal(r.status, 200);
    assert.deepEqual(titles(r).sort(), ['Tarefa MINHA', 'Tarefa avulsa MINHA'].sort());
    noLeak(r);
    const mine = (r.body as { data: Array<{ title: string; company: { cnpj: string } | null; deal: { title: string } | null }> }).data.find((t) => t.title === 'Tarefa MINHA')!;
    assert.equal(mine.company?.cnpj, '11.111.111/0001-11');
    assert.equal(mine.deal?.title, 'Meu negócio');
  });

  it('filtros por contato/empresa/negócio de outra carteira: 404; malformado: 400', async () => {
    const { get, sellerTok, other, otherCo, otherDeal } = setup();
    for (const q of [{ contactId: other.id }, { companyId: otherCo.id }, { dealId: otherDeal.id }] as Array<Record<string, string>>) {
      const r = await get('/api/tasks', sellerTok, q);
      assert.equal(r.status, 404, JSON.stringify(q));
      noLeak(r);
    }
    const bad = await get('/api/tasks', sellerTok, { contactId: '..%2F' });
    assert.equal(bad.status, 400);
  });

  it('?assignedTo=<outro> não fura a carteira', async () => {
    const { get, sellerTok } = setup();
    const r = await get('/api/tasks', sellerTok, { assignedTo: 'outro@setatelecom.com.br' });
    assert.equal(r.status, 200);
    assert.deepEqual(titles(r), []);
    noLeak(r);
  });

  it('sem crm.companies.view / crm.deals_kanban.view: tarefa abre, mas sem CNPJ nem negócio embutidos', async () => {
    const { get, sellerTok, denyItem } = setup();
    denyItem('crm.companies');
    denyItem('crm.deals_kanban');
    const r = await get('/api/tasks', sellerTok);
    assert.equal(r.status, 200);
    const t = (r.body as { data: Array<{ title: string; company: unknown; deal: unknown; contact: unknown }> }).data.find((x) => x.title === 'Tarefa MINHA')!;
    assert.equal(t.company, null);
    assert.equal(t.deal, null);
    assert.ok(t.contact);
    assert.ok(!JSON.stringify(r.body).includes('11.111.111/0001-11'));
  });

  it('GET /api/tasks/:id de outra carteira: 404; da própria: 200', async () => {
    const { get, sellerTok, otherTask, myTask } = setup();
    const bad = await get(`/api/tasks/${otherTask.id}`, sellerTok);
    assert.equal(bad.status, 404);
    noLeak(bad);
    assert.equal((await get(`/api/tasks/${myTask.id}`, sellerTok)).status, 200);
  });

  it('usuário só de Chamados: 403; admin vê tudo', async () => {
    const { repo, get, adminTok } = setup();
    const noc = repo.findRbacUserRecord('', 'henrique.noc@setatelecom.com.br')!;
    const r = await get('/api/tasks', tokenFor(noc.id, noc.email, noc.roleId, noc.scope, true));
    assert.equal(r.status, 403);
    noLeak(r);
    const a = await get('/api/tasks', adminTok);
    assert.equal(a.status, 200);
    assert.ok(titles(a).includes('Tarefa SECRETA do outro'));
  });
});

describe('RBAC/carteira — GET /api/contacts/:id (antigo)', () => {
  it('dentro da carteira: 200 com formato antigo preservado (company, deals, timeline, tasks)', async () => {
    const { get, sellerTok, mine, myCo, myDeal } = setup();
    const r = await get(`/api/contacts/${mine.id}`, sellerTok);
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
    const d = (r.body as { data: { id: string; company: { id: string }; deals: Array<{ id: string }>; timeline: unknown[]; tasks: unknown[]; completenessDetail: unknown } }).data;
    assert.equal(d.id, mine.id);
    assert.equal(d.company.id, myCo.id);
    assert.deepEqual(d.deals.map((x) => x.id), [myDeal.id]);
    assert.ok(Array.isArray(d.timeline) && Array.isArray(d.tasks) && d.completenessDetail);
    assert.match(String((r.headers || {})['Cache-Control'] || ''), /no-store/);
  });

  it('outra carteira: 404 igual ao inexistente, sem vazar', async () => {
    const { get, sellerTok, other } = setup();
    const r = await get(`/api/contacts/${other.id}`, sellerTok);
    const missing = await get('/api/contacts/nao-existe-123', sellerTok);
    assert.equal(r.status, 404);
    assert.deepEqual(r.body, missing.body);
    noLeak(r);
  });

  it('sem crm.contacts.view: 403', async () => {
    const { get, sellerTok, mine, denyItem } = setup();
    denyItem('crm.contacts');
    const r = await get(`/api/contacts/${mine.id}`, sellerTok);
    assert.equal(r.status, 403);
    assert.equal((r.body as { code?: string }).code, 'CRM_CONTACTS_FORBIDDEN');
  });

  it('usuário só de Chamados: 403 (módulo CRM)', async () => {
    const { repo, get, mine } = setup();
    const noc = repo.findRbacUserRecord('', 'henrique.noc@setatelecom.com.br')!;
    const r = await get(`/api/contacts/${mine.id}`, tokenFor(noc.id, noc.email, noc.roleId, noc.scope, true));
    assert.equal(r.status, 403);
  });

  it('id malformado / encoding inválido: 400', async () => {
    const { get, sellerTok } = setup();
    for (const id of ['a'.repeat(200), 'id%20com%20espaco', '%3Cscript%3E', '..', '%E0%A4%A']) {
      const r = await get(`/api/contacts/${id}`, sellerTok);
      assert.equal(r.status, 400, `${id} => ${r.status}`);
      assert.equal((r.body as { code?: string }).code, 'CONTACT_ID_INVALID');
    }
  });

  it('negócio e empresa de outro dono ligados ao meu contato não vazam; sem perfil de negócios, sem deals', async () => {
    const { repo, get, sellerTok, mine, otherCo, denyItem } = setup();
    const pipe = repo.listPipelines()[0];
    repo.createDeal({ title: 'Negócio de outro dono no meu contato', value: 123456, contactId: mine.id, companyId: otherCo.id, ownerId: 'usr-alguem', pipelineId: pipe.id, stageId: pipe.stages[0].id } as never);
    const r = await get(`/api/contacts/${mine.id}`, sellerTok);
    assert.equal(r.status, 200);
    assert.ok(!JSON.stringify(r.body).includes('Negócio de outro dono no meu contato'));
    assert.ok(!JSON.stringify(r.body).includes('123456'));
    denyItem('crm.deals_kanban');
    const r2 = await get(`/api/contacts/${mine.id}`, sellerTok);
    assert.deepEqual((r2.body as { data: { deals: unknown[] } }).data.deals, []);
  });

  it('admin continua abrindo qualquer contato', async () => {
    const { get, adminTok, other } = setup();
    const r = await get(`/api/contacts/${other.id}`, adminTok);
    assert.equal(r.status, 200);
  });
});

describe('RBAC/carteira — GET /api/data-health/audit (histórico do registro)', () => {
  it('histórico de contato fora da carteira: 404; do próprio: 200; consulta ampla: 403 para escopo restrito', async () => {
    const { repo, get, sellerTok, adminTok, mine, other } = setup();
    repo.appendCrmRecordAudit({ action: 'UPDATE', entityType: 'CONTACT', entityId: other.id, changes: [{ field: 'city', before: null, after: 'SEGREDO' }], actorName: 'x' } as never);
    const bad = await get('/api/data-health/audit', sellerTok, { entityType: 'CONTACT', entityId: other.id });
    assert.equal(bad.status, 404);
    assert.ok(!JSON.stringify(bad.body).includes('SEGREDO'));
    assert.equal((await get('/api/data-health/audit', sellerTok, { entityType: 'CONTACT', entityId: mine.id })).status, 200);
    assert.equal((await get('/api/data-health/audit', sellerTok)).status, 403);
    assert.equal((await get('/api/data-health/audit', adminTok)).status, 200);
    assert.equal((await get('/api/data-health/audit', sellerTok, { entityType: 'CONTACT', entityId: '<x>' })).status, 400);
  });
});

describe('Módulo da rota (middleware) e telas que consomem as rotas', () => {
  it('registra a lacuna do middleware: /api/contacts ainda não é classificada (patch sugerido ao CISO)', () => {
    // O gate de módulo está em src/middleware.ts (do CISO, não editado neste lote).
    // As rotas acima fazem o gate por dentro (sessão 2FA + módulo CRM + item + carteira).
    const cls = classifyRouteRequiredModule('/api/contacts/abc');
    assert.ok(cls === null || cls === 'CRM');
  });

  it('telas continuam chamando as mesmas rotas, tolerando 403/404 sem quebrar', () => {
    for (const f of [
      'src/app/components/contact-record/ContactRecordPage.tsx',
      'src/app/components/DealRecordDrawer.tsx',
      'src/app/components/HubSpotTasksQueueView.tsx',
      'src/app/components/HubSpotEmailAndTasksPanel.tsx',
    ]) {
      const t = src(f);
      assert.match(t, /\/api\/(tasks|timeline)/, f);
      assert.match(t, /r\.ok \? r\.json\(\)|res\.ok/, f);
    }
  });
});

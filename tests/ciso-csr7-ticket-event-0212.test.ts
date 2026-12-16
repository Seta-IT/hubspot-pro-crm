// ============================================================================
// STI-hub — CISO CSR-7 (ciso/csr7-review-0212): evento de chamado não vaza
// na timeline do contato nem em GET /api/timeline sem o módulo Chamados.
// Sem rede e sem e-mail real.
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { createInMemoryRepository } from '../src/db/repository';
import { CrmApiRouter } from '../src/api/router';

const HTTP = { _fromHttpBridge: '1' };

function tokenFor(
  uid: string,
  email: string,
  name: string,
  roleId: string,
  scope: string,
  modules: { crm: boolean; erp: boolean; chamados: boolean }
) {
  const enabledModules = [
    modules.crm && 'CRM',
    modules.erp && 'ERP',
    modules.chamados && 'CHAMADOS',
  ].filter(Boolean) as string[];
  return signStiHubSessionToken({
    uid,
    email,
    name,
    roleId,
    scope,
    enabledModules,
    moduleAccess: modules,
    mfaVerified: true,
    mfaMethod: 'TOTP_AUTHENTICATOR',
    iat: Date.now() - 1000,
    exp: Date.now() + 3_600_000,
  } as Parameters<typeof signStiHubSessionToken>[0]);
}

function setup() {
  const repo = createInMemoryRepository();
  const router = new CrmApiRouter(repo);
  const mk = (
    email: string,
    name: string,
    roleId: string,
    modules: { crm: boolean; erp: boolean; chamados: boolean },
    scope = 'PROPRIOS'
  ) => {
    const enabledModules = [
      modules.crm && 'CRM',
      modules.erp && 'ERP',
      modules.chamados && 'CHAMADOS',
    ].filter(Boolean);
    repo.upsertRbacUser({ email, name, roleId, enabledModules, moduleAccess: modules, scope } as never);
    for (const t0 = Date.now(); Date.now() === t0; );
    return repo.findRbacUserRecord('', email)!;
  };
  const crmOnly = mk('crm.only@setatelecom.com.br', 'CRM Only', 'VENDEDOR_SALES', {
    crm: true,
    erp: false,
    chamados: false,
  });
  const crmChamados = mk('crm.chamados@setatelecom.com.br', 'CRM Chamados', 'VENDEDOR_SALES', {
    crm: true,
    erp: false,
    chamados: true,
  });
  const tokCrm = tokenFor(crmOnly.id, crmOnly.email, crmOnly.name, crmOnly.roleId, 'PROPRIOS', {
    crm: true,
    erp: false,
    chamados: false,
  });
  const tokBoth = tokenFor(crmChamados.id, crmChamados.email, crmChamados.name, crmChamados.roleId, 'PROPRIOS', {
    crm: true,
    erp: false,
    chamados: true,
  });

  const co = repo.createCompany({ name: 'EMPRESA CRM', domain: 'crmonly.com.br', cnpj: '11.111.111/0001-11' });
  const c = repo.createContact({
    firstName: 'Contato',
    lastName: 'Carteira',
    email: 'c@crmonly.com.br',
    companyId: co.id,
    ownerId: crmOnly.id,
  } as never);
  // Mesma carteira para o usuário com Chamados (mesmo contato reatribuído não: cria contato próprio na mesma empresa
  // e espelha eventos no contato do CRM-only; o teste lê o contato cujo dono é crmOnly — para tokBoth precisamos
  // que o contato também seja visível. Escopo PROPRIOS: tokBoth não veria o contato do outro. Por isso o contato
  // de teste fica com ownerId de cada um? Melhor: dois ownerIds não cabem. Usamos o mesmo owner para ambos? Não.
  // Solução: criar o contato com ownerId do crmOnly e, para tokBoth, usar um segundo contato do crmChamados
  // com os mesmos eventos, OU dar scope TODOS ao tokBoth só para o "vê com Chamados".
  // Melhor: o contato de verificação do "sem Chamados" é o do crmOnly; o "com Chamados" tem o próprio contato.
  const cBoth = repo.createContact({
    firstName: 'Contato',
    lastName: 'ComChamados',
    email: 'c2@crmonly.com.br',
    companyId: co.id,
    ownerId: crmChamados.id,
  } as never);

  const ev = (over: Record<string, unknown>) =>
    repo.createTimelineEvent({
      type: 'NOTE',
      title: 'Nota comum',
      body: null,
      contactId: c.id,
      companyId: co.id,
      dealId: null,
      actor: 'x',
      metadata: {},
      ...over,
    } as never);

  ev({ title: 'Nota comum' });
  ev({ type: 'TICKET_EVENT', title: 'Chamado confidencial XPTO-8811', metadata: { ticketId: 'tck-1', ticketKey: 'XPTO-8811' } });
  ev({ type: 'NOTE', title: 'Nota com ticketId SECRETO', metadata: { ticketId: 'tck-2' } });
  ev({
    title: 'Nota comum no outro contato',
    contactId: cBoth.id,
  });
  ev({
    type: 'TICKET_EVENT',
    title: 'Chamado confidencial XPTO-8811',
    contactId: cBoth.id,
    metadata: { ticketId: 'tck-1', ticketKey: 'XPTO-8811' },
  });
  ev({
    type: 'NOTE',
    title: 'Nota com ticketId SECRETO',
    contactId: cBoth.id,
    metadata: { ticketId: 'tck-2' },
  });

  const call = (method: string, path: string, token?: string, extra: Record<string, string> = {}) =>
    router.dispatch({ method, path, query: { ...HTTP, ...extra, ...(token ? { _sessionToken: token } : {}) }, body: {} } as never);

  return { repo, call, tokCrm, tokBoth, c, cBoth };
}

type R = { status: number; body: unknown };
const data = (r: R) => (r.body as { data: Record<string, unknown> }).data;
const list = (r: R) => (r.body as { data: Array<Record<string, unknown>> }).data;

describe('CISO CSR-7 — TICKET_EVENT só com o módulo Chamados', () => {
  it('GET /api/contacts/:id e /:id/record: sem Chamados não embute evento/ticket; a nota comum permanece', async () => {
    const s = setup();
    for (const path of [`/api/contacts/${s.c.id}`, `/api/contacts/${s.c.id}/record`]) {
      const r = await s.call('GET', path, s.tokCrm);
      assert.equal(r.status, 200, path);
      const d = data(r) as { timeline: Array<{ title: string; type?: string }> };
      assert.ok(d.timeline.some((e) => e.title === 'Nota comum'), path);
      assert.ok(!d.timeline.some((e) => e.type === 'TICKET_EVENT' || /XPTO-8811|SECRETO/.test(e.title)), path);
      assert.ok(!JSON.stringify(r.body).includes('XPTO-8811'), path);
      assert.ok(!JSON.stringify(r.body).includes('tck-1'), path);
    }
  });

  it('GET /api/contacts/:id e /:id/record: com Chamados o evento do chamado aparece', async () => {
    const s = setup();
    for (const path of [`/api/contacts/${s.cBoth.id}`, `/api/contacts/${s.cBoth.id}/record`]) {
      const r = await s.call('GET', path, s.tokBoth);
      assert.equal(r.status, 200, path);
      const d = data(r) as { timeline: Array<{ title: string; type?: string }> };
      assert.ok(d.timeline.some((e) => e.title === 'Chamado confidencial XPTO-8811'), path);
      assert.ok(d.timeline.some((e) => e.title === 'Nota com ticketId SECRETO'), path);
    }
  });

  it('GET /api/timeline: sem Chamados omite TICKET_EVENT e evento com ticketId; com Chamados mostra', async () => {
    const s = setup();
    const hidden = await s.call('GET', '/api/timeline', s.tokCrm, { contactId: s.c.id });
    assert.equal(hidden.status, 200);
    const titles = list(hidden).map((e) => String(e.title));
    assert.ok(titles.includes('Nota comum'));
    assert.ok(!titles.some((t) => /XPTO-8811|SECRETO/.test(t)), titles.join('|'));
    assert.ok(!JSON.stringify(hidden.body).includes('XPTO-8811'));

    const shown = await s.call('GET', '/api/timeline', s.tokBoth, { contactId: s.cBoth.id });
    assert.equal(shown.status, 200);
    const shownTitles = list(shown).map((e) => String(e.title));
    assert.ok(shownTitles.includes('Chamado confidencial XPTO-8811'));
    assert.ok(shownTitles.includes('Nota com ticketId SECRETO'));
  });
});

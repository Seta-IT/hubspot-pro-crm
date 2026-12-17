// ============================================================================
// SetaDesk - Lixeira de chamados (soft delete). CISO 01/12/2026, pedido do Marcello.
// Cobre: soft delete nao remove; listas/KPIs/GET por id/portal excluem a lixeira; restaurar volta;
// sem permissao 403; auditoria; exclusao definitiva so admin + confirmacao; o poll de e-mail NAO
// reanima; migracao 0007 aditiva/idempotente; textos da UI. O bloco "Postgres real" so roda com
// SETADESK_TEST_DATABASE_URL (banco descartavel).
// ============================================================================
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { createInMemoryRepository, CrmRepository } from '../src/db/repository';
import { CrmApiRouter } from '../src/api/router';
import { SETADESK_MIGRATIONS } from '../src/db/setadesk-schema';
import { SETADESK_MIGRATION_0007_TICKET_TRASH_SQL } from '../src/db/setadesk-migration-0007';
import { cleanTrashReason, isTicketTrashed, purgeConfirmationMatches } from '../src/db/setadesk-trash';
import { isSetaDeskTrashLoadRoute, matchTicketPurgePath, matchTicketRestorePath } from '../src/api/setadesk-route-plan';
import { processInboundEmail } from '../src/modules/setadesk-email/processor';
import { processSetaDeskOutbox } from '../src/modules/setadesk-email/outbox';
import { markSetaDeskTicketViewed } from '../src/modules/setadesk-email/first-view';
import { createMemorySetaDeskEmailStore, type IntakePipeline } from '../src/modules/setadesk-email/store';
import { normalizeGraphMessage } from '../src/modules/setadesk-email/parse';
import type { GraphMessage } from '../src/modules/setadesk-email/graph-app-client';
import {
  TICKET_TRASH_BUTTON_LABEL,
  TICKET_TRASH_BUTTON_TITLE,
  TICKET_TRASH_TOAST,
  ticketTrashConfirmText,
} from '../src/app/lib/setadesk-trash-copy';

const HTTP = { _fromHttpBridge: '1' };
const tok = (uid: string, email: string, roleId: string, scope: string, extra: Record<string, unknown> = {}) =>
  signStiHubSessionToken({
    uid, email, name: 'Teste ' + uid, roleId, scope,
    enabledModules: ['CRM', 'ERP', 'CHAMADOS'], moduleAccess: { crm: true, erp: true, chamados: true },
    mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR', iat: Date.now() - 1000, exp: Date.now() + 3_600_000, ...extra,
  } as Parameters<typeof signStiHubSessionToken>[0]);
const ADMIN = () => ({ ...HTTP, _sessionToken: tok('usr-seta-01', 'marcelo.mira@setatelecom.com.br', 'SUPER_ADMIN', 'TODOS', { canManageUsersRbac: true }) });
const SELLER = () => ({ ...HTTP, _sessionToken: tok('usr-seta-03', 'marialuiza@setatelecom.com.br', 'VENDEDOR_SALES', 'PROPRIOS') });
const DELETER_ID = 'usr-trash-del-01';
const DELETER = () => ({ ...HTTP, _sessionToken: tok(DELETER_ID, 'trash.del@setatelecom.com.br', 'VENDEDOR_SALES', 'PROPRIOS') });

/** Usuario COM alcada de excluir (canDeleteRecords) e modulo Chamados, mas NAO admin. */
function addNonAdminDeleter(repo: CrmRepository) {
  (repo as unknown as { upsertRbacUser: (u: Record<string, unknown>) => unknown }).upsertRbacUser({
    id: DELETER_ID, email: 'trash.del@setatelecom.com.br', name: 'Trash Del', roleId: 'VENDEDOR_SALES', scope: 'PROPRIOS',
    enabledModules: ['CRM', 'CHAMADOS'], moduleAccess: { crm: true, erp: false, chamados: true },
    mfaEnabled: true, mfaMethod: 'TOTP_AUTHENTICATOR', totpConfigured: true, active: true,
    actionGuardsOverride: { canDeleteRecords: true },
  });
  const sess = repo.resolveSessionFromToken(DELETER()._sessionToken);
  assert.ok(sess.authenticated, 'sessao do deleter');
  if (sess.authenticated) {
    assert.ok(sess.crmPermissions.canDeleteCrmRecords || sess.effectiveActionGuards.canDeleteRecords);
    assert.equal(Boolean(sess.effectiveActionGuards.canManageUsersRbac), false, 'nao e admin');
  }
}

const setup = () => {
  const repo = createInMemoryRepository();
  const router = new CrmApiRouter(repo);
  const t = repo.createServiceTicket({ subject: 'Lixeira: chamado alvo', key: 'TEC-7001', id: 'tkt-trash-alvo', requesterEmail: 'cliente@example.com' });
  repo.createServiceTicket({ subject: 'Lixeira: outro chamado', key: 'TEC-7002', id: 'tkt-trash-outro' });
  return { repo, router, t };
};
const call = (router: CrmApiRouter, method: string, path: string, query: Record<string, string | undefined>, body: unknown = {}) =>
  router.dispatch({ method, path, query, body: body as Record<string, unknown> });
type ListBody = { data: Array<{ id: string; key: string }>; total: number; kpis: { totalTickets?: number; total?: number } & Record<string, number> };

describe('Lixeira de chamados - repositorio (soft delete)', () => {
  it('excluir NAO remove: marca deletedAt/deletedBy/motivo e o registro continua no estado', () => {
    const { repo, t } = setup();
    const before = repo.getState().serviceTickets.length;
    assert.equal(repo.deleteServiceTicket(t.id, { by: 'ana@setatelecom.com.br', reason: '  duplicado \n\t do TEC-1  ' }), true);
    assert.equal(repo.getState().serviceTickets.length, before, 'nada foi apagado');
    const row = repo.getState().serviceTickets.find((x) => x.id === t.id)!;
    assert.ok(isTicketTrashed(row));
    assert.equal(row.deletedBy, 'ana@setatelecom.com.br');
    assert.equal(row.deleteReason, 'duplicado do TEC-1');
    assert.ok(Date.parse(row.deletedAt!) > 0);
    assert.equal(repo.deleteServiceTicket(t.id), false, 'ja esta na lixeira');
    assert.equal(repo.deleteServiceTicket('nao-existe'), false);
  });

  it('lista, GET por id, update, comentario e O.S. ignoram o chamado da lixeira; a lixeira o enxerga', () => {
    const { repo, t } = setup();
    repo.deleteServiceTicket(t.id);
    assert.ok(!repo.listServiceTickets().some((x) => x.id === t.id));
    assert.equal(repo.getServiceTicketById(t.id), undefined);
    assert.equal(repo.getServiceTicketById(t.key), undefined);
    assert.equal(repo.updateServiceTicket(t.id, { priority: 'CRITICAL' }), null);
    assert.equal(repo.addTicketComment(t.id, { author: 'x', body: 'oi' }), null);
    assert.equal(repo.createServiceOrderFromTicket(t.id), null);
    assert.deepEqual(repo.listTrashedServiceTickets().map((x) => x.id), [t.id]);
    assert.equal(repo.getTrashedServiceTicket(t.key)?.id, t.id);
  });

  it('restaurar volta o chamado ao estado anterior; so restaura quem esta na lixeira', () => {
    const { repo, t } = setup();
    assert.equal(repo.restoreServiceTicket(t.id), null, 'ativo nao e restaurado');
    repo.deleteServiceTicket(t.id, { reason: 'teste' });
    const back = repo.restoreServiceTicket(t.id)!;
    assert.equal(back.deletedAt, null);
    assert.equal(back.deletedBy, null);
    assert.equal(back.deleteReason, null);
    assert.equal(repo.getServiceTicketById(t.id)?.subject, 'Lixeira: chamado alvo');
    assert.equal(repo.listTrashedServiceTickets().length, 0);
  });

  it('purge so de chamado que ja esta na lixeira (nunca do ativo)', () => {
    const { repo, t } = setup();
    assert.equal(repo.purgeServiceTicket(t.id), null);
    assert.ok(repo.getServiceTicketById(t.id));
    repo.deleteServiceTicket(t.id);
    assert.equal(repo.purgeServiceTicket(t.id)?.id, t.id);
    assert.ok(!repo.getState().serviceTickets.some((x) => x.id === t.id));
  });

  it('exclusao pelo journal do navegador tambem vai para a lixeira (nao apaga)', () => {
    const { repo, t } = setup();
    const n = repo.getState().serviceTickets.length;
    repo.reconcileClientState({ deletedTicketIds: [t.id] } as never);
    assert.equal(repo.getState().serviceTickets.length, n);
    assert.ok(isTicketTrashed(repo.getState().serviceTickets.find((x) => x.id === t.id)));
    assert.equal(repo.getServiceTicketById(t.id), undefined);
  });

  it('PATCH nao consegue mexer em deletedAt (fora da allowlist)', () => {
    const { repo, t } = setup();
    repo.deleteServiceTicket(t.id);
    const t2 = repo.getServiceTicketById('TEC-7002')!;
    repo.updateServiceTicket(t2.id, { deletedAt: new Date().toISOString(), deletedBy: 'x' } as never);
    assert.equal(isTicketTrashed(repo.getState().serviceTickets.find((x) => x.id === t2.id)), false);
  });

  it('helpers: motivo limpo e confirmacao do purge pela chave', () => {
    assert.equal(cleanTrashReason('  a\u0000b\n c '), 'a b c');
    assert.equal(cleanTrashReason(''), null);
    assert.equal(cleanTrashReason(42), null);
    assert.equal(cleanTrashReason('x'.repeat(900))!.length, 500);
    assert.equal(purgeConfirmationMatches(' tec-7001 ', { key: 'TEC-7001' }), true);
    assert.equal(purgeConfirmationMatches('sim', { key: 'TEC-7001' }), false);
    assert.equal(purgeConfirmationMatches(undefined, { key: 'TEC-7001' }), false);
  });
});

describe('Lixeira de chamados - API', () => {
  it('DELETE manda para a lixeira; some da lista, dos KPIs e do GET por id; aparece em /trash', async () => {
    const { router, t } = setup();
    const before = (await call(router, 'GET', '/api/tickets', ADMIN())).body as ListBody;
    assert.ok(before.data.some((x) => x.id === t.id));
    const del = await call(router, 'DELETE', `/api/tickets/${t.id}`, ADMIN(), { reason: 'Aberto por engano' });
    assert.equal(del.status, 200, JSON.stringify(del.body));
    const db = del.body as { success: boolean; trashed: boolean; deletedId: string; key: string };
    assert.equal(db.success, true);
    assert.equal(db.trashed, true);
    assert.equal(db.key, 'TEC-7001');

    const after = (await call(router, 'GET', '/api/tickets', ADMIN())).body as ListBody;
    assert.ok(!after.data.some((x) => x.id === t.id), 'lista exclui a lixeira');
    assert.equal(after.total, before.total - 1);
    const kpiTotal = (k: ListBody['kpis']) => Number(k.totalTickets ?? k.total ?? NaN);
    if (Number.isFinite(kpiTotal(before.kpis))) assert.equal(kpiTotal(after.kpis), kpiTotal(before.kpis) - 1, 'KPIs excluem a lixeira');
    assert.equal((await call(router, 'GET', `/api/tickets/${t.id}`, ADMIN())).status, 404);
    assert.equal((await call(router, 'GET', `/api/tickets/${t.key}`, ADMIN())).status, 404);
    // bootstrap tambem nao traz
    const boot = await call(router, 'GET', '/api/bootstrap', ADMIN());
    // (a trilha de auditoria, que cita o id, nao e o chamado: procura o REGISTRO do chamado)
    assert.ok(!JSON.stringify(boot.body).includes('"id":"tkt-trash-alvo"'), 'bootstrap exclui a lixeira');

    const trash = (await call(router, 'GET', '/api/tickets/trash', ADMIN())).body as { data: Array<Record<string, unknown>>; total: number };
    assert.equal(trash.total, 1);
    assert.equal(trash.data[0].id, t.id);
    assert.equal(trash.data[0].deletedBy, 'marcelo.mira@setatelecom.com.br');
    assert.equal(trash.data[0].deleteReason, 'Aberto por engano');
    assert.ok(trash.data[0].deletedAt);
  });

  it('chamado na lixeira nao recebe PATCH, comentario nem O.S. (404) e o portal nao o encontra', async () => {
    const { repo, router, t } = setup();
    await call(router, 'DELETE', `/api/tickets/${t.id}`, ADMIN());
    assert.equal((await call(router, 'PATCH', `/api/tickets/${t.id}`, ADMIN(), { priority: 'CRITICAL' })).status, 404);
    assert.equal((await call(router, 'POST', `/api/tickets/${t.id}/comments`, ADMIN(), { body: 'oi' })).status, 404);
    assert.equal((await call(router, 'POST', `/api/tickets/${t.id}/create-os`, ADMIN(), {})).status, 404);
    const portal = await router.dispatch({
      method: 'GET', path: '/api/portal/tickets', query: { key: t.key, email: 'cliente@example.com' }, body: {},
    });
    assert.equal(portal.status, 404);
    assert.ok(isTicketTrashed(repo.getState().serviceTickets.find((x) => x.id === t.id)), 'continua na lixeira');
  });

  it('restaurar volta o chamado a lista e GET por id; restaurar quem nao esta na lixeira da 404', async () => {
    const { router, t } = setup();
    await call(router, 'DELETE', `/api/tickets/${t.id}`, ADMIN());
    assert.equal((await call(router, 'POST', `/api/tickets/${t.id}/restore`, ADMIN())).status, 200);
    const list = (await call(router, 'GET', '/api/tickets', ADMIN())).body as ListBody;
    assert.ok(list.data.some((x) => x.id === t.id));
    assert.equal((await call(router, 'GET', `/api/tickets/${t.id}`, ADMIN())).status, 200);
    assert.equal(((await call(router, 'GET', '/api/tickets/trash', ADMIN())).body as { total: number }).total, 0);
    assert.equal((await call(router, 'POST', `/api/tickets/${t.id}/restore`, ADMIN())).status, 404);
  });

  it('sem permissao de excluir: DELETE, listar a lixeira, restaurar e purge dao 403 e nada muda', async () => {
    const { repo, router, t } = setup();
    const seller = SELLER();
    const sess = repo.resolveSessionFromToken(seller._sessionToken);
    assert.ok(sess.authenticated && !sess.crmPermissions.canDeleteCrmRecords && !sess.effectiveActionGuards.canDeleteRecords, 'vendedor nao pode excluir');
    const del = await call(router, 'DELETE', `/api/tickets/${t.id}`, seller);
    assert.equal(del.status, 403);
    assert.equal((del.body as { code?: string }).code, 'CRM_DELETE_FORBIDDEN');
    assert.equal(repo.getServiceTicketById(t.id)?.id, t.id, 'continua ativo');

    // admin manda para a lixeira; o vendedor nao ve nem restaura nem apaga
    await call(router, 'DELETE', `/api/tickets/${t.id}`, ADMIN());
    assert.equal((await call(router, 'GET', '/api/tickets/trash', seller)).status, 403);
    assert.equal((await call(router, 'POST', `/api/tickets/${t.id}/restore`, seller)).status, 403);
    assert.equal((await call(router, 'DELETE', `/api/tickets/${t.id}/purge`, seller, { confirm: t.key })).status, 403);
    assert.ok(isTicketTrashed(repo.getState().serviceTickets.find((x) => x.id === t.id)));
    // sem sessao nenhuma: negado (401 do porteiro global; nunca dados)
    for (const [m, p] of [['GET', '/api/tickets/trash'], ['POST', `/api/tickets/${t.id}/restore`], ['DELETE', `/api/tickets/${t.id}/purge`]] as const) {
      const r = await call(router, m, p, {}, { confirm: t.key });
      assert.ok([401, 403].includes(r.status), `${m} ${p}: ${r.status}`);
      assert.equal((r.body as { data?: unknown }).data, undefined);
    }
  });

  it('auditoria: quem, quando e id em TICKET_TRASHED / TICKET_RESTORED / TICKET_PURGED', async () => {
    const { repo, router, t } = setup();
    await call(router, 'DELETE', `/api/tickets/${t.id}`, ADMIN(), { reason: 'duplicado' });
    await call(router, 'POST', `/api/tickets/${t.id}/restore`, ADMIN());
    await call(router, 'DELETE', `/api/tickets/${t.id}`, ADMIN());
    await call(router, 'DELETE', `/api/tickets/${t.id}/purge`, ADMIN(), { confirm: t.key });
    const logs = repo.listSecurityAuditLogs(10000).logs;
    const by = (a: string) => logs.filter((l) => l.action === a);
    assert.equal(by('TICKET_TRASHED').length, 2);
    assert.equal(by('TICKET_RESTORED').length, 1);
    assert.equal(by('TICKET_PURGED').length, 1);
    const first = by('TICKET_TRASHED').slice(-1)[0];
    assert.equal(first.actorEmail, 'marcelo.mira@setatelecom.com.br');
    assert.equal(first.module, 'CHAMADOS');
    assert.equal(first.status, 'SUCCESS');
    assert.match(first.resource, /TEC-7001/);
    assert.match(first.details, /tkt-trash-alvo/);
    assert.match(first.details, /duplicado/);
    assert.ok(Date.parse(first.timestamp) > 0);
  });

  it('exclusao definitiva: so admin, so da lixeira e com confirmacao explicita pela chave', async () => {
    const { repo, router, t } = setup();
    addNonAdminDeleter(repo);
    // ativo: nao e possivel (404), mesmo admin
    assert.equal((await call(router, 'DELETE', `/api/tickets/${t.id}/purge`, ADMIN(), { confirm: t.key })).status, 404);
    assert.ok(repo.getServiceTicketById(t.id));
    await call(router, 'DELETE', `/api/tickets/${t.id}`, ADMIN());
    // quem pode excluir mas nao e admin: 403 e auditado
    const nonAdmin = await call(router, 'DELETE', `/api/tickets/${t.id}/purge`, DELETER(), { confirm: t.key });
    assert.equal(nonAdmin.status, 403);
    assert.equal((nonAdmin.body as { code?: string }).code, 'TICKET_PURGE_ADMIN_ONLY');
    assert.ok(repo.listSecurityAuditLogs(10000).logs.some((l) => l.action === 'TICKET_PURGE_DENIED' && l.status === 'BLOCKED'));
    // admin sem confirmacao / com confirmacao errada: 400
    for (const body of [{}, { confirm: 'sim' }, { confirm: 'TEC-9999' }, { confirm: true }]) {
      const r = await call(router, 'DELETE', `/api/tickets/${t.id}/purge`, ADMIN(), body);
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal((r.body as { code?: string }).code, 'TICKET_PURGE_CONFIRMATION_REQUIRED');
    }
    assert.ok(repo.getTrashedServiceTicket(t.id), 'continua na lixeira');
    const ok = await call(router, 'DELETE', `/api/tickets/${t.id}/purge`, ADMIN(), { confirm: 'tec-7001' });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.ok(!repo.getState().serviceTickets.some((x) => x.id === t.id), 'agora sim removido');
  });

  it('quem pode excluir (nao admin) lista e restaura a lixeira', async () => {
    const { repo, router, t } = setup();
    addNonAdminDeleter(repo);
    const del = await call(router, 'DELETE', `/api/tickets/${t.id}`, DELETER());
    assert.equal(del.status, 200, JSON.stringify(del.body));
    assert.equal(((await call(router, 'GET', '/api/tickets/trash', DELETER())).body as { total: number }).total, 1);
    assert.equal((await call(router, 'POST', `/api/tickets/${t.id}/restore`, DELETER())).status, 200);
  });

  it('DELETE com id inexistente: 404; rotas da lixeira exigem o modulo Chamados', async () => {
    const { router } = setup();
    assert.equal((await call(router, 'DELETE', '/api/tickets/nao-existe', ADMIN())).status, 404);
    const noMod = {
      ...HTTP,
      _sessionToken: tok('usr-seta-02', 'x@setatelecom.com.br', 'ANALISTA_MARKETING', 'PROPRIOS', {
        enabledModules: ['CRM'], moduleAccess: { crm: true, erp: false, chamados: false },
      }),
    };
    assert.equal((await call(router, 'GET', '/api/tickets/trash', noMod)).status, 403);
  });

  it('plano de carga: so as 3 rotas da lixeira carregam a lixeira; o resto, so ativos', () => {
    assert.equal(isSetaDeskTrashLoadRoute('GET', '/api/tickets/trash'), true);
    assert.equal(isSetaDeskTrashLoadRoute('POST', '/api/tickets/tkt-1/restore'), true);
    assert.equal(isSetaDeskTrashLoadRoute('DELETE', '/api/tickets/tkt-1/purge'), true);
    for (const [m, p] of [['GET', '/api/tickets'], ['GET', '/api/tickets/tkt-1'], ['DELETE', '/api/tickets/tkt-1'], ['POST', '/api/tickets/tkt-1/restore/x'], ['GET', '/api/tickets/tkt-1/restore'], ['POST', '/api/tickets/tkt-1/purge']] as const) {
      assert.equal(isSetaDeskTrashLoadRoute(m, p), false, `${m} ${p}`);
    }
    assert.equal(matchTicketRestorePath('/api/tickets/a%20b/restore'), 'a b');
    assert.equal(matchTicketPurgePath('/api/tickets/%E0%A4%A/purge'), null);
  });
});

// ---------------------------------------------------------------------------
// Poll de e-mail: resposta a chamado na lixeira NAO reanima
// ---------------------------------------------------------------------------
const TEC_BOX = 'suporte@desk.example.com';
const PIPELINES: IntakePipeline[] = [
  { id: 'pl-tec', name: 'Suporte Técnico', prefix: 'TEC', mailbox: TEC_BOX, sequenceName: 'setadesk_ticket_seq_tec', isActive: true },
];
const NOW = new Date('2026-12-01T15:00:00.000Z');
const ctx = () => ({ mailbox: TEC_BOX, pipelines: PIPELINES, now: () => NOW });
let seq = 0;
function graphMsg(over: Partial<GraphMessage> & { headers?: Record<string, string>; from?: string } = {}): GraphMessage {
  seq += 1;
  const headers = { 'Message-ID': `<trash-${seq}@mail.example.com>`, ...(over.headers || {}) };
  const { headers: _h, from, ...rest } = over;
  return {
    id: `AAMk-trash-${seq}`,
    internetMessageId: headers['Message-ID'],
    subject: 'Equipamento sem sinal',
    from: { emailAddress: { address: from || 'cliente@example.com', name: 'Cliente' } },
    toRecipients: [{ emailAddress: { address: TEC_BOX } }],
    ccRecipients: [],
    receivedDateTime: NOW.toISOString(),
    internetMessageHeaders: Object.entries(headers).map(([name, value]) => ({ name, value })),
    body: { contentType: 'text', content: 'Bom dia, ainda sem sinal.' },
    attachments: [],
    ...rest,
  };
}
function memStore() {
  const s = createMemorySetaDeskEmailStore({ pipelines: PIPELINES });
  s.state.sequences.set('setadesk_ticket_seq_tec', 7000);
  return s;
}

describe('Lixeira de chamados - poll de e-mail nao reanima', () => {
  async function openThenTrash() {
    const s = memStore();
    const first = normalizeGraphMessage(graphMsg());
    const created = await processInboundEmail(s, first, ctx());
    assert.equal(created.action, 'CREATED');
    const original = s.state.tickets[0];
    original.status = 'WAITING_CUSTOMER';
    original.deletedAt = NOW.toISOString(); // chamado vai para a lixeira
    return { s, first, original, key: original.key };
  }

  for (const via of ['IN_REPLY_TO', 'REFERENCES', 'SUBJECT_KEY'] as const) {
    it(`resposta por ${via} a chamado na lixeira: nao reanima, nao comenta, nao muda status; abre chamado NOVO visivel`, async () => {
      const { s, first, original, key } = await openThenTrash();
      const commentsBefore = s.state.comments.length;
      const headers: Record<string, string> =
        via === 'IN_REPLY_TO' ? { 'In-Reply-To': first.messageId } : via === 'REFERENCES' ? { References: first.messageId } : {};
      const subject = via === 'SUBJECT_KEY' ? `RE: [${key}] Equipamento sem sinal` : 'RE: Equipamento sem sinal';
      const r = await processInboundEmail(s, normalizeGraphMessage(graphMsg({ subject, headers })), ctx());
      assert.equal(r.action, 'CREATED', 'nunca APPENDED');
      assert.equal(r.action === 'CREATED' && r.threadInTrash, true);
      assert.notEqual(r.action === 'CREATED' && r.ticketId, original.id);
      // chamado da lixeira intacto
      assert.ok(original.deletedAt, 'continua na lixeira');
      assert.equal(original.status, 'WAITING_CUSTOMER', 'status nao mudou');
      assert.equal(s.state.comments.filter((c) => c.ticketId === original.id).length, commentsBefore, 'nenhum comentario novo nele');
      assert.equal((original as { updatedAt?: string }).updatedAt, undefined, 'nem tocado (updated_at)');
      assert.ok(!s.state.history.some((h) => h.ticketId === original.id), 'sem mudanca de status registrada');
      // sem sugestao de relacao com o chamado da lixeira
      assert.ok(!s.state.related.some((x) => x.relatedId === original.id || x.ticketId === original.id));
      // a mensagem foi preservada e ligada so ao chamado novo
      const msg = s.state.emailMessages.find((m) => m.messageId === `<trash-${seq}@mail.example.com>`)!;
      assert.equal(msg.ticketId, r.action === 'CREATED' ? r.ticketId : null);
      assert.equal(msg.processingStatus, 'TICKET_CREATED');
    });
  }

  it('se o chamado for restaurado, a proxima resposta volta a ser comentario nele', async () => {
    const { s, first, original } = await openThenTrash();
    original.deletedAt = null;
    const r = await processInboundEmail(s, normalizeGraphMessage(graphMsg({ headers: { 'In-Reply-To': first.messageId } })), ctx());
    assert.equal(r.action, 'APPENDED');
    assert.equal(r.action === 'APPENDED' && r.ticketId, original.id);
  });

  it('chamado ATIVO continua com o threading normal (regressao)', async () => {
    const s = memStore();
    const first = normalizeGraphMessage(graphMsg());
    await processInboundEmail(s, first, ctx());
    const r = await processInboundEmail(s, normalizeGraphMessage(graphMsg({ headers: { 'In-Reply-To': first.messageId } })), ctx());
    assert.equal(r.action, 'APPENDED');
  });

  it('outbox de chamado na lixeira nao e enviado (fica parado ate restaurar); first-view nao grava', async () => {
    const { s, original } = await openThenTrash();
    assert.ok(s.state.outbox.length >= 1, 'confirmacao enfileirada antes da exclusao');
    const sent: string[] = [];
    const graph = { sendReply: async (m: { to: string[] }) => { sent.push(...m.to); } } as never;
    const r1 = await processSetaDeskOutbox(s, graph, { now: () => NOW });
    assert.equal(r1.sent, 0);
    assert.equal(sent.length, 0);
    assert.equal(s.state.outbox[0].status, 'PENDING');
    assert.equal((await markSetaDeskTicketViewed(s, original.key, 'ana')).recorded, false, 'first-view ignora a lixeira');
    assert.equal(original.firstViewedAt, null);
    original.deletedAt = null; // restaurado
    const prev = process.env.SETADESK_EMAIL_INTAKE_MAILBOXES;
    process.env.SETADESK_EMAIL_INTAKE_MAILBOXES = TEC_BOX;
    try {
      const r2 = await processSetaDeskOutbox(s, graph, { now: () => NOW });
      assert.equal(r2.sent, 1, 'restaurado: a confirmacao segue');
    } finally {
      if (prev === undefined) delete process.env.SETADESK_EMAIL_INTAKE_MAILBOXES;
      else process.env.SETADESK_EMAIL_INTAKE_MAILBOXES = prev;
    }
  });
});

// ---------------------------------------------------------------------------
// Migracao 0007 + invariantes do SQL
// ---------------------------------------------------------------------------
describe('Lixeira de chamados - migracao 0007 e SQL', () => {
  const root = join(__dirname, '..', '..');
  const sqlFile = (() => {
    for (const base of [root, join(__dirname, '..')]) {
      try {
        return readFileSync(join(base, 'src', 'db', 'migrations', '0007_setadesk_ticket_trash.sql'), 'utf8');
      } catch {
        // tenta o proximo
      }
    }
    throw new Error('0007_setadesk_ticket_trash.sql nao encontrado');
  })();
  const src = (rel: string) => {
    for (const base of [root, join(__dirname, '..')]) {
      try {
        return readFileSync(join(base, rel), 'utf8');
      } catch {
        // tenta o proximo
      }
    }
    throw new Error(`${rel} nao encontrado`);
  };

  it('0007 vem logo depois da 0006, em arquivo proprio, aditiva (colunas nullable) e idempotente', () => {
    const idx = SETADESK_MIGRATIONS.findIndex((m) => m.id === '0007_ticket_trash');
    assert.ok(idx > 0);
    assert.equal(SETADESK_MIGRATIONS[idx - 1].id, '0006_email_intake');
    const last = SETADESK_MIGRATIONS[idx];
    assert.equal(last.sql, SETADESK_MIGRATION_0007_TICKET_TRASH_SQL);
    const stripped = sqlFile.split('\n').filter((l) => !l.startsWith('--')).join('\n').trim();
    assert.equal(stripped, SETADESK_MIGRATION_0007_TICKET_TRASH_SQL.trim(), 'arquivo .sql e constante do app nao divergem');
    const sql = SETADESK_MIGRATION_0007_TICKET_TRASH_SQL;
    assert.match(sql, /ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ[,\s]/);
    assert.match(sql, /ADD COLUMN IF NOT EXISTS deleted_by TEXT/);
    assert.match(sql, /ADD COLUMN IF NOT EXISTS delete_reason TEXT/);
    assert.match(sql, /CREATE INDEX IF NOT EXISTS setadesk_tickets_trash_idx/);
    assert.doesNotMatch(sql, /\b(DROP|DELETE|UPDATE|TRUNCATE|DEFAULT|ALTER COLUMN|RENAME)\b|(?<!IS )NOT NULL/i, 'so aditiva, colunas nullable, sem default');
    // so toca setadesk_tickets
    assert.deepEqual([...new Set(sql.match(/setadesk_[a-z_]+/g))].sort(), ['setadesk_tickets', 'setadesk_tickets_trash_idx']);
  });

  it('upsert generico nao toca em deleted_*; DELETE de chamado so de linha na lixeira; cargas filtram', () => {
    const store = src('src/db/setadesk-store.ts');
    const cols = store.slice(store.indexOf('const TICKET_COLUMNS = ['), store.indexOf('] as const;', store.indexOf('const TICKET_COLUMNS = [')));
    assert.doesNotMatch(cols, /deleted_/, 'upsert nunca restaura/exclui da lixeira por acidente');
    assert.match(store, /DELETE FROM setadesk_tickets WHERE id = ANY\(\$1::text\[\]\) AND deleted_at IS NOT NULL/);
    assert.doesNotMatch(store, /DELETE FROM setadesk_tickets WHERE id = ANY\(\$1::text\[\]\)`/, 'nao ha DELETE sem a trava da lixeira');
    assert.match(store, /deleted_at IS NULL/);
    assert.match(store, /WHERE deleted_at IS NULL`/);
    assert.match(store, /SELECT COUNT\(\*\)::text AS n FROM setadesk_tickets WHERE deleted_at IS NULL/);
    const poll = src('src/modules/setadesk-email/store-postgres.ts');
    assert.match(poll, /tt\.deleted_at IS NOT NULL/, 'outbox nao envia para chamado na lixeira');
    assert.ok((poll.match(/deleted_at IS NULL/g) || []).length >= 4, 'first-view, lookup e sugestoes ignoram a lixeira');
  });
});

describe('Lixeira de chamados - textos da UI', () => {
  it('botao, confirmacao e aviso dizem que vai para a lixeira (e que da para restaurar)', () => {
    for (const txt of [TICKET_TRASH_BUTTON_LABEL, TICKET_TRASH_BUTTON_TITLE, ticketTrashConfirmText('TEC-1'), TICKET_TRASH_TOAST]) {
      assert.match(txt, /lixeira/i);
    }
    assert.match(ticketTrashConfirmText('TEC-1'), /TEC-1/);
    assert.match(ticketTrashConfirmText('TEC-1'), /NÃO é apagado/);
    assert.match(ticketTrashConfirmText('TEC-1'), /restaurar/i);
  });

  it('a tela usa os textos da lixeira, pede confirmacao e nao chama mais de "Excluir chamado"', () => {
    const readSrc = (rel: string) => {
      for (const base of [root(), join(__dirname, '..')]) {
        try {
          return readFileSync(join(base, rel), 'utf8');
        } catch {
          // proximo
        }
      }
      throw new Error(rel);
    };
    function root() { return join(__dirname, '..', '..'); }
    const tab = readSrc('src/app/components/ServiceDeskTab.tsx');
    assert.match(tab, /ticketTrashConfirmText\(activeTicket\.key\)/);
    assert.match(tab, /window\.prompt\(/);
    assert.match(tab, /TICKET_TRASH_BUTTON_LABEL/);
    assert.match(tab, /ServiceDeskTrashDialog/);
    assert.doesNotMatch(tab, /title="Excluir chamado"/);
    const page = readSrc('src/app/page.tsx');
    assert.doesNotMatch(page, /recordDeletedTicket\(/, 'excluir nao grava mais no journal do navegador');
    assert.match(page, /TICKET_TRASH_TOAST/);
  });
});

// ---------------------------------------------------------------------------
// Postgres real (descartavel): so com SETADESK_TEST_DATABASE_URL
// ---------------------------------------------------------------------------
const TEST_DB = process.env.SETADESK_TEST_DATABASE_URL;

describe('Lixeira de chamados - Postgres real (descartavel)', { skip: !TEST_DB }, () => {
  let store: typeof import('../src/db/setadesk-store');
  let pg: typeof import('../src/db/postgres');
  const savedUrl = process.env.DATABASE_URL;

  before(async () => {
    process.env.DATABASE_URL = TEST_DB;
    pg = await import('../src/db/postgres');
    store = await import('../src/db/setadesk-store');
    await pg.closePostgresPool();
    store.resetSetaDeskSchemaCache();
    const pool = pg.getPostgresPool()!;
    await pool.query(`DROP TABLE IF EXISTS setadesk_schema_migrations, setadesk_notification_reads, setadesk_notifications,
      setadesk_integration_outbox, setadesk_email_outbox, setadesk_related_tickets, setadesk_ticket_history,
      setadesk_ticket_attachments, setadesk_email_messages, setadesk_ticket_comments, setadesk_tickets,
      setadesk_queues, setadesk_meta, setadesk_mail_sync_state, setadesk_ticket_tombstones CASCADE`);
    await pool.query('DROP SEQUENCE IF EXISTS setadesk_ticket_seq, setadesk_ticket_seq_tec, setadesk_ticket_seq_fin');
    await pool.query('DROP TABLE IF EXISTS setadesk_pipelines CASCADE');
  });
  after(async () => {
    await pg.closePostgresPool();
    if (savedUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = savedUrl;
  });

  it('migracao 0007 e idempotente (reaplicar a SQL nao falha nem altera dados)', async () => {
    await store.ensureSetaDeskSchema();
    const pool = pg.getPostgresPool()!;
    await pool.query(SETADESK_MIGRATION_0007_TICKET_TRASH_SQL);
    await pool.query(SETADESK_MIGRATION_0007_TICKET_TRASH_SQL);
    const cols = await pool.query(
      `SELECT column_name, is_nullable, column_default FROM information_schema.columns
        WHERE table_name = 'setadesk_tickets' AND column_name IN ('deleted_at','deleted_by','delete_reason') ORDER BY 1`
    );
    assert.equal(cols.rows.length, 3);
    for (const c of cols.rows) {
      assert.equal(c.is_nullable, 'YES');
      assert.equal(c.column_default, null);
    }
  });

  it('soft delete grava deleted_*, nao apaga; carga padrao exclui; carga "only" traz; contagem exclui', async () => {
    const base = (await store.loadSetaDeskTickets([]))!;
    const repo = createInMemoryRepository();
    repo.replaceServiceTickets(base.tickets);
    const a = repo.createServiceTicket({ subject: 'PG lixeira A', key: 'TEC-8101', id: 'tkt-pg-trash-a' });
    repo.createServiceTicket({ subject: 'PG lixeira B', key: 'TEC-8102', id: 'tkt-pg-trash-b' });
    await store.syncSetaDeskTickets(repo.getState().serviceTickets, base.baseline, 'ana@setatelecom.com.br');
    const total0 = (await store.countSetaDeskTickets())!;

    const loaded = (await store.loadSetaDeskTickets([]))!;
    const repo2 = createInMemoryRepository();
    repo2.replaceServiceTickets(loaded.tickets);
    repo2.trashServiceTicket(a.id, { by: 'ana@setatelecom.com.br', reason: 'duplicado' });
    const r = await store.syncSetaDeskTickets(repo2.getState().serviceTickets, loaded.baseline, 'ana@setatelecom.com.br');
    assert.equal(r.deleted, 0, 'nada foi apagado');

    const pool = pg.getPostgresPool()!;
    const row = (await pool.query(`SELECT deleted_at, deleted_by, delete_reason FROM setadesk_tickets WHERE id = $1`, [a.id])).rows[0];
    assert.ok(row.deleted_at);
    assert.equal(row.deleted_by, 'ana@setatelecom.com.br');
    assert.equal(row.delete_reason, 'duplicado');
    assert.equal((await pool.query(`SELECT count(*)::int AS n FROM setadesk_tickets WHERE id = $1`, [a.id])).rows[0].n, 1);
    assert.equal(await store.countSetaDeskTickets(), total0 - 1);

    const active = (await store.loadSetaDeskTickets([]))!;
    assert.ok(!active.tickets.some((t) => t.id === a.id));
    const byKey = (await store.loadSetaDeskTickets([], { keys: ['tec-8101'] }))!;
    assert.equal(byKey.tickets.length, 0, 'portal/por chave nao ve a lixeira');
    const only = (await store.loadSetaDeskTickets([], { deleted: 'only' }))!;
    assert.deepEqual(only.tickets.map((t) => t.id), [a.id]);
    assert.equal(only.tickets[0].deletedBy, 'ana@setatelecom.com.br');
    const hist = await pool.query(`SELECT field FROM setadesk_ticket_history WHERE ticket_id = $1 AND field = 'trash'`, [a.id]);
    assert.equal(hist.rows.length, 1, 'historico registra quem/quando');
  });

  it('restaurar (carga "only" + sync) limpa deleted_*; volta para a carga padrao', async () => {
    const only = (await store.loadSetaDeskTickets([], { deleted: 'only' }))!;
    const repo = createInMemoryRepository();
    repo.replaceServiceTickets(only.tickets);
    assert.ok(repo.restoreServiceTicket('tkt-pg-trash-a'));
    await store.syncSetaDeskTickets(repo.getState().serviceTickets, only.baseline, 'ana@setatelecom.com.br');
    const active = (await store.loadSetaDeskTickets([]))!;
    assert.ok(active.tickets.some((t) => t.id === 'tkt-pg-trash-a'));
    assert.equal(active.tickets.find((t) => t.id === 'tkt-pg-trash-a')!.deletedAt, null);
    assert.equal(((await store.loadSetaDeskTickets([], { deleted: 'only' }))!).tickets.length, 0);
  });

  it('chamado ativo que some do estado NAO e apagado do banco; purge so da lixeira', async () => {
    const loaded = (await store.loadSetaDeskTickets([]))!;
    const repo = createInMemoryRepository();
    repo.replaceServiceTickets(loaded.tickets.filter((t) => t.id !== 'tkt-pg-trash-b'));
    const r = await store.syncSetaDeskTickets(repo.getState().serviceTickets, loaded.baseline);
    assert.equal(r.deleted, 0, 'DELETE so vale para linha na lixeira');
    const pool = pg.getPostgresPool()!;
    assert.equal((await pool.query(`SELECT count(*)::int AS n FROM setadesk_tickets WHERE id = 'tkt-pg-trash-b'`)).rows[0].n, 1);

    // purge: lixeira -> some do estado -> DELETE + tombstone
    const l2 = (await store.loadSetaDeskTickets([]))!;
    const repo2 = createInMemoryRepository();
    repo2.replaceServiceTickets(l2.tickets);
    repo2.trashServiceTicket('tkt-pg-trash-b', { by: 'ana' });
    await store.syncSetaDeskTickets(repo2.getState().serviceTickets, l2.baseline);
    const only = (await store.loadSetaDeskTickets([], { deleted: 'only' }))!;
    const repo3 = createInMemoryRepository();
    repo3.replaceServiceTickets(only.tickets);
    assert.ok(repo3.purgeServiceTicket('tkt-pg-trash-b'));
    const p = await store.syncSetaDeskTickets(repo3.getState().serviceTickets, only.baseline, 'admin@setatelecom.com.br');
    assert.equal(p.deleted, 1);
    assert.equal((await pool.query(`SELECT count(*)::int AS n FROM setadesk_tickets WHERE id = 'tkt-pg-trash-b'`)).rows[0].n, 0);
    assert.equal((await pool.query(`SELECT count(*)::int AS n FROM setadesk_ticket_tombstones WHERE id = 'tkt-pg-trash-b'`)).rows[0].n, 1);
  });

  it('upsert fora da linha de base (journal) com id da lixeira NAO restaura nem altera o chamado', async () => {
    const base = (await store.loadSetaDeskTickets([]))!;
    const repo = createInMemoryRepository();
    repo.replaceServiceTickets(base.tickets);
    repo.createServiceTicket({ subject: 'PG para lixeira C', key: 'TEC-8103', id: 'tkt-pg-trash-c' });
    await store.syncSetaDeskTickets(repo.getState().serviceTickets, base.baseline);
    const l2 = (await store.loadSetaDeskTickets([]))!;
    const r2 = createInMemoryRepository();
    r2.replaceServiceTickets(l2.tickets);
    r2.trashServiceTicket('tkt-pg-trash-c', { by: 'ana' });
    await store.syncSetaDeskTickets(r2.getState().serviceTickets, l2.baseline);

    // requisicao posterior carrega so os ativos; o journal injeta um objeto com o mesmo id (sem deletedAt)
    const l3 = (await store.loadSetaDeskTickets([]))!;
    const r3 = createInMemoryRepository();
    r3.replaceServiceTickets(l3.tickets);
    const ghost = { ...l2.tickets.find((t) => t.id === 'tkt-pg-trash-c')!, subject: 'INJETADO', deletedAt: null, deletedBy: null, deleteReason: null };
    r3.getState().serviceTickets.push(ghost);
    await store.syncSetaDeskTickets(r3.getState().serviceTickets, l3.baseline);
    const only = (await store.loadSetaDeskTickets([], { deleted: 'only' }))!;
    const row = only.tickets.find((t) => t.id === 'tkt-pg-trash-c')!;
    assert.ok(row, 'continua na lixeira');
    assert.equal(row.subject, 'PG lixeira C'.replace('lixeira C', 'para lixeira C'));
    assert.ok(!(await store.loadSetaDeskTickets([]))!.tickets.some((t) => t.id === 'tkt-pg-trash-c'));
  });

  it('poll real: resposta a chamado na lixeira abre chamado novo; o da lixeira fica intacto; first-view e outbox ignoram', async () => {
    const { createPostgresSetaDeskEmailStore } = await import('../src/modules/setadesk-email/store-postgres');
    const pool = pg.getPostgresPool()!;
    await pool.query(`UPDATE setadesk_pipelines SET mailbox = $1 WHERE id = 'pl-tec'`, [TEC_BOX]);
    const s = createPostgresSetaDeskEmailStore(pool);
    const pipelines = await s.listPipelines();
    const c2 = { mailbox: TEC_BOX, pipelines, now: () => NOW };
    const first = normalizeGraphMessage(graphMsg({ from: 'pg-trash@example.com' }));
    const created = await processInboundEmail(s, first, c2);
    assert.equal(created.action, 'CREATED');
    const orig = created.action === 'CREATED' ? created : null;
    assert.ok(orig);
    await pool.query(`UPDATE setadesk_tickets SET deleted_at = NOW(), deleted_by = 'ana' WHERE id = $1`, [orig!.ticketId]);
    const before = (await pool.query(`SELECT status, updated_at FROM setadesk_tickets WHERE id = $1`, [orig!.ticketId])).rows[0];
    const reply = await processInboundEmail(s, normalizeGraphMessage(graphMsg({ from: 'pg-trash@example.com', headers: { 'In-Reply-To': first.messageId } })), c2);
    assert.equal(reply.action, 'CREATED');
    assert.equal(reply.action === 'CREATED' && reply.threadInTrash, true);
    const after = (await pool.query(`SELECT status, updated_at, deleted_at FROM setadesk_tickets WHERE id = $1`, [orig!.ticketId])).rows[0];
    assert.equal(after.status, before.status);
    assert.equal(+after.updated_at, +before.updated_at, 'nao tocado');
    assert.ok(after.deleted_at, 'continua na lixeira');
    assert.equal((await pool.query(`SELECT count(*)::int AS n FROM setadesk_ticket_comments WHERE ticket_id = $1 AND source = 'EMAIL'`, [orig!.ticketId])).rows[0].n, 0);
    assert.equal((await s.markFirstViewed(orig!.ticketKey, 'ana', NOW.toISOString())), null);
    assert.equal(await s.getTicketByIdOrKey(orig!.ticketKey), null);
    const claimed = await s.claimDueOutbox(50, new Date(NOW.getTime() + 3600_000).toISOString());
    assert.ok(!claimed.some((o) => o.ticketId === orig!.ticketId), 'outbox do chamado na lixeira nao e reivindicada');
  });
});

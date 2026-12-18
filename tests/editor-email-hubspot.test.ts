// ============================================================================
// STI-hub — e-mail no padrão HubSpot (17/12/2026): cartão da linha do tempo (status, de/para,
// abrir/recolher, Responder / Encaminhar / Excluir), e-mails de proposta registrados, um cartão
// só para o mesmo envio, rascunhos de resposta e a rota DELETE /api/mailbox/messages/:id.
// ============================================================================
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { CrmApiRouter } from '../src/api/router';
import { createInMemoryRepository } from './helpers/legacy-proposal-fixtures';
import { MemoryMailboxStore, type CrmEmailMessage } from '../src/modules/email/mailbox-store';
import { toActivityItems } from '../src/app/lib/contact-record';
import {
  buildForwardHtml,
  buildReplyHtml,
  draftFromEmailActivity,
  emailInitials,
  emailStatusLabel,
  forwardSubject,
  formatEmailActivityDate,
  isSameSentEmail,
  parseLoggedEmailEvent,
  replySubject,
} from '../src/app/lib/email-activity';
import { sanitizeEmailHtml } from '../src/modules/email/email-html';

const SRC = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8');

describe('e-mail na linha do tempo (regras)', () => {
  it('status: Enviado, Aberto, Clicado e Recebido', () => {
    assert.equal(emailStatusLabel({ direction: 'ENVIADO', opens: 0, clicks: 0 }).label, 'Enviado');
    assert.equal(emailStatusLabel({ direction: 'ENVIADO', opens: 1, clicks: 0 }).label, 'Aberto');
    assert.equal(emailStatusLabel({ direction: 'ENVIADO', opens: 3, clicks: 0 }).label, 'Aberto (3 vezes)');
    assert.equal(emailStatusLabel({ direction: 'ENVIADO', opens: 3, clicks: 2 }).label, 'Clicado (2)');
    assert.equal(emailStatusLabel({ direction: 'RECEBIDO', opens: 0, clicks: 0 }).label, 'Recebido');
  });

  it('data no formato do HubSpot e iniciais do avatar', () => {
    const d = new Date(2026, 0, 13, 9, 41);
    assert.equal(formatEmailActivityDate(d.toISOString()), '13 de jan. de 2026 às 09:41');
    assert.equal(formatEmailActivityDate('x'), '');
    assert.equal(emailInitials('Dauana Magnavita'), 'DM');
    assert.equal(emailInitials('', 'paulo.cunha@foxconn.com'), 'PC');
  });

  it('e-mail de proposta registrado: tira [PROPOSAL], lê Para/CC e limpa o corpo', () => {
    const p = parseLoggedEmailEvent({
      title: '[PROPOSAL] Proposta Comercial 4753',
      body: 'Para: paulo@foxconn.com | CC: ana@foxconn.com • Protocolo: P-1\n\nOlá Paulo,\nSegue a proposta.',
      actor: 'Marcelo Lopes Mira (STI-hub Mailer)',
      metadata: null,
    });
    assert.equal(p.subject, 'Proposta Comercial 4753');
    assert.deepEqual(p.info.to, ['paulo@foxconn.com']);
    assert.deepEqual(p.info.cc, ['ana@foxconn.com']);
    assert.equal(p.info.fromName, 'Marcelo Lopes Mira');
    assert.equal(p.body, 'Olá Paulo,\nSegue a proposta.');
    const m = parseLoggedEmailEvent({ title: 'Oi', body: 'texto', actor: '', metadata: { to: 'a@x.com; b@x.com' } });
    assert.deepEqual(m.info.to, ['a@x.com', 'b@x.com']);
    assert.equal(m.body, 'texto');
  });

  it('o mesmo envio (caixa + evento da linha do tempo) vira um cartão só, com o corpo mais completo', () => {
    const at = '2026-12-15T11:54:00.000Z';
    const items = toActivityItems({
      emails: [{ id: 'm1', direction: 'ENVIADO', subject: 'Proposta 4753', bodyPreview: 'Olá Paulo, Obrigado', fromName: 'Marcelo', fromAddress: 'marcelo@seta.com.br', to: ['paulo@foxconn.com'], occurredAt: at, openCount: 2, clickCount: 0 }],
      timeline: [
        { id: 't1', type: 'EMAIL', title: 'Proposta 4753', body: 'Olá Paulo,\nObrigado pela oportunidade.\n\nAtenciosamente', actor: 'Marcelo', createdAt: '2026-12-15T11:54:30.000Z' },
        { id: 't2', type: 'EMAIL', title: 'Outro assunto', body: 'x', actor: 'Marcelo', createdAt: at },
      ],
    });
    const emails = items.filter((i) => i.kind === 'EMAIL');
    assert.equal(emails.length, 2);
    const card = emails.find((i) => i.id === 'email:m1')!;
    assert.match(card.body, /Obrigado pela oportunidade\.\n\nAtenciosamente/);
    assert.equal(card.email?.messageId, 'm1');
    assert.equal(card.email?.opens, 2);
    assert.deepEqual(card.email?.to, ['paulo@foxconn.com']);
    const logged = emails.find((i) => i.id === 'tl:t2')!;
    assert.equal(logged.email?.messageId, null);
    assert.ok(isSameSentEmail({ subject: 'Re: Teste', at }, { subject: 'teste', at }));
    assert.ok(!isSameSentEmail({ subject: 'Teste', at }, { subject: 'Teste', at: '2026-12-15T12:30:00.000Z' }));
  });

  it('Responder e Encaminhar: assunto, destinatários e texto citado (sem HTML do cliente)', () => {
    assert.equal(replySubject('Projetos de TI'), 'Re: Projetos de TI');
    assert.equal(replySubject('RE: Projetos'), 'RE: Projetos');
    assert.equal(forwardSubject('[PROPOSAL] Proposta'), 'Enc: Proposta');
    const it = {
      title: 'Projetos de TI',
      body: 'Olá <b>Marcos</b>!\nTudo bem?',
      at: new Date(2026, 0, 13, 9, 41).toISOString(),
      actor: 'Dauana',
      email: { messageId: 'm1', direction: 'ENVIADO' as const, fromName: 'Dauana Magnavita', fromAddress: 'dauana@seta.com.br', to: ['marcos@clemar.com.br'], cc: [], opens: 0, clicks: 0, attachmentNames: [] },
    };
    const reply = draftFromEmailActivity(it, 'reply');
    assert.equal(reply.subject, 'Re: Projetos de TI');
    assert.deepEqual(reply.to, ['marcos@clemar.com.br']);
    assert.match(reply.bodyHtml, /Em 13 de jan\. de 2026 às 09:41, Dauana Magnavita &lt;dauana@seta\.com\.br&gt; escreveu:/);
    assert.match(reply.bodyHtml, /&lt;b&gt;Marcos&lt;\/b&gt;!<br>Tudo bem\?/);
    assert.equal(sanitizeEmailHtml(reply.bodyHtml).includes('<blockquote>'), true);
    const fwd = draftFromEmailActivity(it, 'forward');
    assert.equal(fwd.subject, 'Enc: Projetos de TI');
    assert.deepEqual(fwd.to, []);
    assert.match(fwd.bodyHtml, /Mensagem encaminhada/);
    const received = draftFromEmailActivity({ ...it, email: { ...it.email, direction: 'RECEBIDO', fromAddress: 'marcos@clemar.com.br', to: ['dauana@seta.com.br'] } }, 'reply');
    assert.deepEqual(received.to, ['marcos@clemar.com.br']);
    const noTo = draftFromEmailActivity({ title: 'x', body: 'y', at: it.at }, 'reply');
    assert.equal(noTo.to, null);
    assert.doesNotMatch(buildReplyHtml({ fromName: '<img src=x onerror=1>', fromAddress: '', at: it.at, body: '' }), /<img/);
    assert.doesNotMatch(buildForwardHtml({ fromName: 'a', fromAddress: '', at: it.at, subject: '<script>', to: [], body: '' }), /<script/);
  });
});

describe('texto com & e < no editor', () => {
  it('o HTML do editor (com &amp; / &lt;) não é escapado duas vezes no envio', () => {
    assert.equal(sanitizeEmailHtml('<p>P&amp;D &lt;teste&gt; &quot;ok&quot;</p>'), '<p>P&amp;D &lt;teste&gt; &quot;ok&quot;</p>');
    assert.equal(sanitizeEmailHtml(sanitizeEmailHtml('<p>a &amp; b</p>')), '<p>a &amp; b</p>');
    assert.equal(sanitizeEmailHtml('R&D &copy2 &naoexiste;'), 'R&amp;D &amp;copy2 &amp;naoexiste;');
    assert.equal(sanitizeEmailHtml('&lt;script&gt;alert(1)&lt;/script&gt;'), '&lt;script&gt;alert(1)&lt;/script&gt;');
  });
});

describe('telas (fonte)', () => {
  it('cartão de e-mail com Responder, Encaminhar, Excluir e status', () => {
    const card = SRC('src/app/components/record-page/EmailActivityCard.tsx');
    for (const t of ['Responder', 'Encaminhar', 'Excluir', 'E-mail - ', ' de ', 'para ', 'email-status', 'aria-expanded']) assert.ok(card.includes(t), t);
    const feed = SRC('src/app/components/record-page/RecordActivityFeed.tsx');
    assert.match(feed, /if \(it\.email\) return <EmailActivityCard/);
    for (const rel of ['src/app/components/DealRecordDrawer.tsx', 'src/app/components/contact-record/ContactRecordPage.tsx', 'src/app/components/company-record/CompanyRecordPage.tsx']) {
      const src = SRC(rel);
      assert.match(src, /emailActions=\{emailActions\}/, rel);
      assert.match(src, /initialSubject=\{emailDraft\?\.subject\}/, rel);
      assert.match(src, /\/messages\/\$\{encodeURIComponent\(id\)\}/, rel);
      assert.match(src, /DELETE_EMAIL_CONFIRM/, rel);
    }
    const deal = SRC('src/app/components/DealRecordDrawer.tsx');
    assert.match(deal, /\/timeline\?dealId=/);
    assert.match(deal, /Criar um e-mail/);
    assert.match(deal, /Registrar um e-mail/);
  });

  it('compositor no padrão HubSpot: cabeçalho claro, Cc/Cco na linha De, assinatura com logo ao lado, associações por caixinha', () => {
    const modal = SRC('src/app/components/email/CrmEmailComposerModal.tsx');
    assert.doesNotMatch(modal, /bg-slate-800 text-white rounded-t-xl/);
    assert.match(modal, /crm-mail-show-cc/);
    assert.match(modal, /crm-mail-signature/);
    assert.match(modal, /crm-mail-assoc-\$\{idKey\}/);
    assert.doesNotMatch(modal, /placeholder="id do negócio"/);
    assert.match(modal, /initialBodyHtml/);
    assert.match(modal, /Reuniões/);
  });
});

// ---------------------------------------------------------------- rota DELETE
const HTTP = { _fromHttpBridge: '1' };
const tok = (uid: string, email: string, roleId: string, extra: Record<string, unknown> = {}) =>
  signStiHubSessionToken({
    uid, email, name: 'Teste', roleId, scope: roleId === 'SUPER_ADMIN' ? 'TODOS' : 'PROPRIOS',
    enabledModules: ['CRM', 'ERP', 'CHAMADOS'], moduleAccess: { crm: true, erp: true, chamados: true },
    mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR', iat: Date.now() - 1000, exp: Date.now() + 3_600_000, ...extra,
  } as Parameters<typeof signStiHubSessionToken>[0]);
const ADMIN = () => ({ ...HTTP, _sessionToken: tok('usr-seta-01', 'marcelo.mira@setatelecom.com.br', 'SUPER_ADMIN', { canManageUsersRbac: true }) });
const SELLER = () => ({ ...HTTP, _sessionToken: tok('usr-seta-03', 'marialuiza@setatelecom.com.br', 'VENDEDOR_SALES') });

const ENV_KEYS = ['MS_CLIENT_ID', 'MS_CLIENT_SECRET', 'MS_TENANT_ID', 'STI_HUB_MAILBOX_ENC_KEY'];
describe('DELETE /api/mailbox/messages/:id', () => {
  beforeEach(() => {
    process.env.MS_CLIENT_ID = '11111111-2222-3333-4444-555555555555';
    process.env.MS_CLIENT_SECRET = 'segredo-de-teste';
    process.env.MS_TENANT_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    process.env.STI_HUB_MAILBOX_ENC_KEY = crypto.randomBytes(32).toString('base64url');
  });
  afterEach(() => {
    for (const k of ENV_KEYS) delete process.env[k];
  });

  function setup() {
    const repo = createInMemoryRepository();
    const store = new MemoryMailboxStore();
    const router = new CrmApiRouter(repo, { mailboxStore: store, mailboxFetch: async () => ({ ok: false, status: 404, json: async () => ({}), text: async () => '' }) as never });
    const contact = repo.listContacts()[0];
    const msg = (id: string, ownerEmail: string): CrmEmailMessage => ({
      id, accountId: null, ownerEmail, externalId: null, conversationId: null, internetMessageId: null, direction: 'ENVIADO', source: 'STI_HUB',
      fromAddress: ownerEmail, fromName: 'X', to: ['c@cliente.com'], cc: [], subject: 'Oi', bodyPreview: 'oi', occurredAt: new Date().toISOString(),
      contactId: contact.id, companyId: null, dealId: null, trackingId: null, links: [], openCount: 0, clickCount: 0, lastOpenedAt: null, lastClickedAt: null, createdAt: new Date().toISOString(),
    });
    return { repo, store, router, contact, msg };
  }

  it('dono exclui o próprio e-mail; some da linha do tempo e fica na auditoria', async () => {
    const { repo, store, router, contact, msg } = setup();
    await store.insertMessage(msg('m-own', 'marcelo.mira@setatelecom.com.br'));
    const del = await router.dispatch({ method: 'DELETE', path: '/api/mailbox/messages/m-own', query: ADMIN(), body: {} });
    assert.equal(del.status, 200, JSON.stringify(del.body));
    const tl = await router.dispatch({ method: 'GET', path: '/api/mailbox/timeline', query: { ...ADMIN(), contactId: contact.id } });
    assert.equal((tl.body as { data: unknown[] }).data.length, 0);
    assert.ok(repo.listSecurityAuditLogs(500).logs.some((l) => l.action === 'EMAIL_DELETED'));
    const again = await router.dispatch({ method: 'DELETE', path: '/api/mailbox/messages/m-own', query: ADMIN(), body: {} });
    assert.equal(again.status, 404);
  });

  it('admin exclui e-mail de outro usuário; vendedor não exclui o de outro', async () => {
    const { repo, store, router, msg } = setup();
    const contact = repo.listContacts()[0];
    // vendedor precisa enxergar a ficha: o contato passa a ser dele
    (contact as { ownerId?: string }).ownerId = 'usr-seta-03';
    await store.insertMessage(msg('m-other', 'outro@setatelecom.com.br'));
    const seller = await router.dispatch({ method: 'DELETE', path: '/api/mailbox/messages/m-other', query: SELLER(), body: {} });
    assert.ok(seller.status === 403 || seller.status === 404, String(seller.status));
    assert.ok(await store.getMessage('m-other'));
    const admin = await router.dispatch({ method: 'DELETE', path: '/api/mailbox/messages/m-other', query: ADMIN(), body: {} });
    assert.equal(admin.status, 200);
    assert.equal(await store.getMessage('m-other'), null);
  });

  it('id inválido ou inexistente: 404', async () => {
    const { router } = setup();
    for (const id of ['nao-existe', '..%2F..', 'a b']) {
      const r = await router.dispatch({ method: 'DELETE', path: `/api/mailbox/messages/${id}`, query: ADMIN(), body: {} });
      assert.equal(r.status, 404, id);
    }
  });
});

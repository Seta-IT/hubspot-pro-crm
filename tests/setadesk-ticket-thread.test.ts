import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CrmApiRouter } from '../src/api/router';
import { createInMemoryRepository } from '../src/db/repository';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { isPublicStiHubPath, isPublicWebFormsPath, evaluateStiHubRouteProtection } from '../src/middleware';
import { maskSensitiveFinanceText } from '../src/app/lib/setadesk-ticket-search';
import {
  buildTicketThread,
  presentTicketEmailMessages,
  ticketEmailBodyAsText,
  TICKET_EMAIL_HISTORY_MAX,
  TICKET_EMAIL_BODY_MAX,
} from '../src/modules/setadesk/ticket-thread';
import { mapJiraComments } from '../src/db/setadesk-jira-map';

describe('SetaDesk historico do chamado', () => {
  it('usa a descricao como corpo quando o comentario importado do Jira veio vazio', () => {
    const thread = buildTicketThread({
      id: 'tkt-jira-22328',
      key: 'FIN-1029',
      description: 'Oi Prezados, boa tarde !\nConfirmo o recebimento.\nObrigada!',
      requesterName: 'talita.soares@2s.com.br',
      requesterEmail: null,
      createdAt: '2026-09-23T20:07:09.018Z',
      channel: 'EMAIL',
      source: 'JIRA',
      comments: [
        {
          id: 'jira-c-20833',
          author: 'talita.soares@2s.com.br',
          authorRole: 'CUSTOMER',
          isInternal: false,
          body: '',
          createdAt: '2026-09-23T20:07:11.067Z',
        },
      ],
    });
    assert.equal(thread.length, 1);
    assert.equal(thread[0].author, 'talita.soares@2s.com.br');
    assert.equal(thread[0].direction, 'CUSTOMER');
    assert.match(thread[0].body, /Confirmo o recebimento/);
    assert.equal(thread[0].source, 'DESCRIPTION');
  });

  it('mantem comentarios com corpo e junta e-mails em ordem cronologica', () => {
    const thread = buildTicketThread(
      {
        id: 'tkt-1',
        key: 'TEC-1',
        description: 'Primeira mensagem do cliente.',
        requesterName: 'Ana',
        createdAt: '2026-12-01T12:00:00.000Z',
        comments: [
          {
            id: 'c1',
            author: 'Ana',
            authorRole: 'CUSTOMER',
            body: 'Primeira mensagem do cliente.',
            createdAt: '2026-12-01T12:00:01.000Z',
          },
          {
            id: 'c2',
            author: 'Agente',
            authorRole: 'AGENT',
            isInternal: false,
            body: 'Resposta da equipe.',
            createdAt: '2026-12-01T13:00:00.000Z',
          },
        ],
      },
      [
        {
          id: 'em-1',
          direction: 'INBOUND',
          fromName: 'Ana',
          fromEmail: 'ana@example.com',
          bodyText: 'Segunda mensagem por e-mail.',
          receivedAt: '2026-12-01T14:00:00.000Z',
        },
      ]
    );
    assert.equal(thread.length, 3);
    assert.equal(thread[0].direction, 'CUSTOMER');
    assert.equal(thread[1].direction, 'AGENT');
    assert.equal(thread[1].body, 'Resposta da equipe.');
    assert.equal(thread[2].source, 'EMAIL');
    assert.equal(thread[2].body, 'Segunda mensagem por e-mail.');
  });

  it('nao cria item vazio e ignora comentario sem corpo quando a descricao ja foi usada', () => {
    const thread = buildTicketThread({
      id: 'tkt-2',
      description: 'Corpo gravado na descricao.',
      requesterName: 'Cliente',
      createdAt: '2026-12-01T12:00:00.000Z',
      comments: [
        { id: 'empty-later', author: 'Cliente', authorRole: 'CUSTOMER', body: '', createdAt: '2026-12-01T18:00:00.000Z' },
      ],
    });
    assert.equal(thread.length, 1);
    assert.equal(thread[0].source, 'DESCRIPTION');
    assert.match(thread[0].body, /Corpo gravado/);
  });

  it('mapJiraComments usa renderedBody quando o ADF vem vazio', () => {
    const comments = mapJiraComments({
      fields: {
        comment: {
          comments: [
            {
              id: '99',
              jsdPublic: true,
              created: '2026-09-23T20:07:11.067-0000',
              author: { displayName: 'Talita', accountType: 'customer' },
              body: { type: 'doc', version: 1, content: [] },
              renderedBody: '<p>Confirmo o recebimento.</p>',
            },
          ],
        },
      },
    });
    assert.equal(comments[0].body, 'Confirmo o recebimento.');
  });
});

const HTTP = { _fromHttpBridge: '1' };

function tokenFor(modules: { crm: boolean; erp: boolean; chamados: boolean }, enabled: string[]) {
  return signStiHubSessionToken({
    uid: 'usr-seta-01',
    email: 'teste.chamados@setatelecom.com.br',
    name: 'Teste',
    roleId: modules.chamados ? 'SUPER_ADMIN' : 'ANALISTA_MARKETING',
    scope: 'PROPRIOS',
    enabledModules: enabled,
    moduleAccess: modules,
    mfaVerified: true,
    mfaMethod: 'TOTP_AUTHENTICATOR',
    iat: Date.now() - 1000,
    exp: Date.now() + 3_600_000,
  } as Parameters<typeof signStiHubSessionToken>[0]);
}

describe('CISO — e-mails no GET /api/tickets/:id', () => {
  it('projeta so campos de leitura: sem cabecalhos, HTML, anexos, to/cc ou token', () => {
    const cnpj = '12.345.678/0001-99';
    const projected = presentTicketEmailMessages(
      [
        {
          id: 'em-1',
          direction: 'INBOUND',
          fromEmail: 'cliente@empresa.com.br',
          fromName: 'Cliente',
          to: ['financeiro@setatelecom.com.br', 'terceiro@evil.com'],
          cc: ['copia@evil.com'],
          subject: `Pagamento ${cnpj}`,
          bodyText: `Segue boleto. CNPJ ${cnpj}. <script>alert(1)</script><img src=x onerror=alert(1)>`,
          bodyHtml: '<html><script>alert(1)</script><p>segredo</p></html>',
          headers: { authorization: 'Bearer tok-secreto', 'x-ms-token': 'abc' },
          attachments: [{ name: 'boleto.pdf', contentBytes: 'AAA' }],
          messageId: '<secret-id@outlook>',
          mailbox: 'financeiro@setatelecom.com.br',
          kind: 'NEW_TICKET',
          receivedAt: '2026-12-01T12:00:00.000Z',
        },
      ],
      maskSensitiveFinanceText
    );
    assert.equal(projected.length, 1);
    const m = projected[0];
    assert.equal(m.id, 'em-1');
    assert.equal(m.fromEmail, 'cliente@empresa.com.br');
    assert.equal(m.direction, 'INBOUND');
    assert.doesNotMatch(m.subject || '', /12\.345\.678\/0001-99/);
    assert.match(m.subject || '', /\*\*\*/);
    assert.doesNotMatch(m.bodyText || '', /<script/i);
    assert.doesNotMatch(m.bodyText || '', /12\.345\.678\/0001-99/);
    const raw = JSON.stringify(m);
    assert.doesNotMatch(raw, /bodyHtml|headers|attachments|"to"|cc-emails|"cc"|tok-secreto|contentBytes|mailbox|messageId|secret-id@outlook|terceiro@evil\.com|copia@evil\.com/i);
  });

  it('HTML vira texto e o teto de quantidade/tamanho e respeitado', () => {
    assert.match(ticketEmailBodyAsText('<p>Oi</p><br>tudo <b>bem</b>'), /Oi\s+tudo bem/);
    const many = Array.from({ length: TICKET_EMAIL_HISTORY_MAX + 20 }, (_, i) => ({
      id: `em-${i}`,
      direction: 'INBOUND',
      bodyText: 'x',
    }));
    assert.equal(presentTicketEmailMessages(many).length, TICKET_EMAIL_HISTORY_MAX);
    const huge = presentTicketEmailMessages([{ id: 'em-big', bodyText: 'A'.repeat(TICKET_EMAIL_BODY_MAX + 500) }]);
    assert.ok((huge[0].bodyText || '').length <= TICKET_EMAIL_BODY_MAX);
  });

  it('sem sessão: 401; sem módulo Chamados: 403; chamado inexistente: 404 sem e-mails', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const existing = repo.listServiceTickets()[0];
    assert.ok(existing, 'repositorio precisa de chamado semente');

    const anon = await router.dispatch({
      method: 'GET',
      path: `/api/tickets/${existing.id}`,
      query: { ...HTTP },
      body: {},
    });
    assert.equal(anon.status, 401);
    assert.ok(!JSON.stringify(anon.body).includes(existing.key));
    assert.equal((anon.body as { data?: unknown }).data, undefined);

    const noMod = await router.dispatch({
      method: 'GET',
      path: `/api/tickets/${existing.id}`,
      query: {
        ...HTTP,
        _sessionToken: tokenFor({ crm: true, erp: false, chamados: false }, ['CRM']),
      },
      body: {},
    });
    assert.equal(noMod.status, 403);
    assert.match(String((noMod.body as { code?: string }).code || ''), /CHAMADOS/);
    assert.ok(!JSON.stringify(noMod.body).toLowerCase().includes('emailmessages'));

    const ok = await router.dispatch({
      method: 'GET',
      path: `/api/tickets/${existing.id}`,
      query: {
        ...HTTP,
        _sessionToken: tokenFor({ crm: true, erp: true, chamados: true }, ['CRM', 'ERP', 'CHAMADOS']),
      },
      body: {},
    });
    assert.equal(ok.status, 200);
    const data = (ok.body as { data: { emailMessages?: unknown } }).data;
    assert.ok(Array.isArray(data.emailMessages));

    const missing = await router.dispatch({
      method: 'GET',
      path: '/api/tickets/nao-existe-tkt',
      query: {
        ...HTTP,
        _sessionToken: tokenFor({ crm: true, erp: true, chamados: true }, ['CRM', 'ERP', 'CHAMADOS']),
      },
      body: {},
    });
    assert.equal(missing.status, 404);
    assert.equal((missing.body as { data?: unknown }).data, undefined);
  });

  it('GET /api/tickets/:id nao e rota publica do middleware', () => {
    for (const p of ['/api/tickets/tkt-1', '/api/tickets/tkt-1/record', '/api/portal/tickets/tkt-1']) {
      if (p.startsWith('/api/portal/')) continue; // portal tem autenticacao propria, nao e esta rota
      assert.equal(isPublicStiHubPath(p, 'GET'), false, p);
      assert.equal(isPublicWebFormsPath(p, 'GET'), false, p);
      const ev = evaluateStiHubRouteProtection({ pathname: p, method: 'GET', sessionToken: null });
      assert.equal(ev.allowed, false, p);
    }
    assert.equal(isPublicStiHubPath('/api/tickets/tkt-1', 'GET'), false);
  });

  it('o historico na tela renderiza o corpo como texto, sem innerHTML cru', () => {
    const src = readFileSync(join(process.cwd(), 'src/app/components/ServiceDeskTab.tsx'), 'utf8');
    assert.match(src, /buildTicketThread/);
    assert.match(src, /displayTicketCommentBody\(c\.body\)/);
    assert.doesNotMatch(src, /dangerouslySetInnerHTML/);
    assert.doesNotMatch(src, /\.innerHTML\s*=/);
  });
});

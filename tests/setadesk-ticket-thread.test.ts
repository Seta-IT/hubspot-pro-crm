import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildTicketThread } from '../src/modules/setadesk/ticket-thread';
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

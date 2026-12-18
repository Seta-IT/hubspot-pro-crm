// ============================================================================
// Desk Service 16/12 - resposta publica do atendente tambem por e-mail ao cliente,
// e leitura de contatos para quem so tem o modulo Chamados. Dados sinteticos (example.com).
// ============================================================================

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createMemorySetaDeskEmailStore, type IntakePipeline } from '../src/modules/setadesk-email/store';
import { enqueueAgentReplyEmail, isSetaDeskAgentReplyEmailEnabled } from '../src/modules/setadesk-email/agent-reply';
import { processSetaDeskOutbox, OUTBOX_MAX_ATTEMPTS } from '../src/modules/setadesk-email/outbox';
import { buildAgentReplyEmail } from '../src/modules/setadesk-email/templates';
import { isChamadosContactsReadRoute } from '../src/middleware';

const TEC_BOX = 'suporte@desk.example.com';
const FIN_BOX = 'financeiro@desk.example.com';
const PIPELINES: IntakePipeline[] = [
  { id: 'pl-tec', name: 'Suporte Técnico', prefix: 'TEC', mailbox: TEC_BOX, sequenceName: 's_tec', isActive: true },
  { id: 'pl-fin', name: 'Financeiro', prefix: 'FIN', mailbox: FIN_BOX, sequenceName: 's_fin', isActive: true },
];
const ON = { SETADESK_EMAIL_INTAKE_ENABLED: 'true', SETADESK_EMAIL_INTAKE_MAILBOXES: `${TEC_BOX},${FIN_BOX}` };
const NOW = new Date('2026-12-16T15:00:00.000Z');

function ticket(over: Record<string, unknown> = {}) {
  return {
    id: 'tk-1', key: 'FIN-5', pipelineId: 'pl-fin', status: 'OPEN', channel: 'PORTAL', source: 'PORTAL',
    subject: 'Boleto', requesterEmail: 'cliente@example.com', ccEmails: [], contactId: null,
    createdAt: NOW.toISOString(), firstViewedAt: null, firstViewedBy: null, deletedAt: null, ...over,
  };
}

function store(t = ticket(), contacts: Array<{ id: string; email: string }> = []) {
  return createMemorySetaDeskEmailStore({ pipelines: PIPELINES, tickets: [t as never], contacts });
}

describe('Desk Service - resposta do atendente por e-mail', () => {
  it('flag: exige a entrada de e-mail ligada e pode ser desligada', () => {
    assert.equal(isSetaDeskAgentReplyEmailEnabled({}), false);
    assert.equal(isSetaDeskAgentReplyEmailEnabled(ON), true);
    assert.equal(isSetaDeskAgentReplyEmailEnabled({ ...ON, SETADESK_AGENT_REPLY_EMAIL_ENABLED: 'false' }), false);
  });

  it('enfileira um e-mail por comentario, da caixa do pipeline, com o numero no assunto', async () => {
    const s = store();
    const r1 = await enqueueAgentReplyEmail(s, { ticketId: 'tk-1', commentId: 'c-1', body: 'Reenviamos o boleto.', authorName: 'Ana' }, { env: ON, now: () => NOW });
    const r2 = await enqueueAgentReplyEmail(s, { ticketId: 'tk-1', commentId: 'c-1', body: 'Reenviamos o boleto.', authorName: 'Ana' }, { env: ON, now: () => NOW });
    assert.deepEqual(r1, { queued: true });
    assert.deepEqual(r2, { queued: false, reason: 'DUPLICATE' });
    assert.equal(s.state.outbox.length, 1);
    const o = s.state.outbox[0];
    assert.equal(o.kind, 'AGENT_REPLY');
    assert.deepEqual(o.to, ['cliente@example.com']);
    assert.equal(o.fromMailbox, FIN_BOX);
    assert.equal(o.subject, '[FIN-5] Atualização do seu chamado');
    assert.match(o.bodyText, /Reenviamos o boleto\./);
  });

  it('sem solicitante usa o e-mail do contato; sem nenhum, nao envia', async () => {
    const s1 = store(ticket({ requesterEmail: null, contactId: 'ct-1' }), [{ id: 'ct-1', email: 'Contato@Example.com' }]);
    assert.deepEqual(await enqueueAgentReplyEmail(s1, { ticketId: 'tk-1', commentId: 'c-2', body: 'Oi' }, { env: ON }), { queued: true });
    assert.deepEqual(s1.state.outbox[0].to, ['contato@example.com']);
    const s2 = store(ticket({ requesterEmail: null }));
    assert.deepEqual(await enqueueAgentReplyEmail(s2, { ticketId: 'tk-1', commentId: 'c-3', body: 'Oi' }, { env: ON }), { queued: false, reason: 'NO_RECIPIENT' });
  });

  it('desligado, na lixeira ou inexistente: nada sai', async () => {
    const s = store(ticket({ deletedAt: NOW.toISOString() }));
    assert.deepEqual(await enqueueAgentReplyEmail(s, { ticketId: 'tk-1', commentId: 'c-4', body: 'Oi' }, { env: {} }), { queued: false, reason: 'DISABLED' });
    assert.deepEqual(await enqueueAgentReplyEmail(s, { ticketId: 'tk-1', commentId: 'c-4', body: 'Oi' }, { env: ON }), { queued: false, reason: 'TRASHED' });
    assert.deepEqual(await enqueueAgentReplyEmail(s, { ticketId: 'nao-existe', commentId: 'c-5', body: 'Oi' }, { env: ON }), { queued: false, reason: 'NOT_FOUND' });
    assert.equal(s.state.outbox.length, 0);
  });

  it('enviado nao duplica a resposta no chamado; falha final deixa nota interna', async () => {
    const s = store();
    await enqueueAgentReplyEmail(s, { ticketId: 'tk-1', commentId: 'c-6', body: 'Oi' }, { env: ON, now: () => NOW });
    const ok = await processSetaDeskOutbox(s, {
      deltaPage: async () => ({ items: [], nextLink: null, deltaLink: null }),
      getMessage: async () => { throw new Error('x'); },
      sendReply: async () => ({ mode: 'SEND' }),
    } as never, { now: () => NOW });
    assert.equal(ok.sent, 1);
    assert.equal(s.state.comments.length, 0);

    const f = store();
    await enqueueAgentReplyEmail(f, { ticketId: 'tk-1', commentId: 'c-7', body: 'Oi' }, { env: ON, now: () => NOW });
    let t = NOW.getTime();
    for (let i = 0; i < OUTBOX_MAX_ATTEMPTS + 2; i += 1) {
      await processSetaDeskOutbox(f, {
        deltaPage: async () => ({ items: [], nextLink: null, deltaLink: null }),
        getMessage: async () => { throw new Error('x'); },
        sendReply: async () => { throw new Error('boom'); },
      } as never, { now: () => new Date(t) });
      t += 7 * 3600_000;
    }
    assert.equal(f.state.outbox[0].status, 'FAILED');
    const notes = f.state.comments.filter((c) => c.isInternal);
    assert.equal(notes.length, 1);
    assert.match(notes[0].body, /portal/i);
  });

  it('modelo: texto do atendente e assinatura da equipe', () => {
    const e = buildAgentReplyEmail('TEC-9', 'Linha 1\n\nLinha 2 <b>x</b>', 'Ana');
    assert.equal(e.subject, '[TEC-9] Atualização do seu chamado');
    assert.match(e.bodyText, /Ana/);
    assert.doesNotMatch(e.bodyHtml, /<b>x<\/b>/);
  });
});

describe('Desk Service - contatos para quem so tem Chamados', () => {
  it('libera so a leitura da lista e do contato', () => {
    assert.equal(isChamadosContactsReadRoute('/api/contacts', 'GET'), true);
    assert.equal(isChamadosContactsReadRoute('/api/contacts/ct-1', 'GET'), true);
    assert.equal(isChamadosContactsReadRoute('/api/contacts/ct-1', 'PATCH'), false);
    assert.equal(isChamadosContactsReadRoute('/api/contacts', 'POST'), false);
    assert.equal(isChamadosContactsReadRoute('/api/contacts/ct-1', 'DELETE'), false);
    assert.equal(isChamadosContactsReadRoute('/api/contacts/ct-1/record', 'GET'), false);
    assert.equal(isChamadosContactsReadRoute('/api/companies', 'GET'), false);
  });
});

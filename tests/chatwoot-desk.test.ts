// ============================================================================
// STI-hub — Chatwoot + Desk Service (17/12/2026): conversa de suporte/financeiro vira chamado,
// mensagens entram no chamado, resposta do Desk volta para a conversa e o eco não duplica.
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ChatwootClient, CwContact, CwConversation, CwMessage } from '../src/modules/chatwoot/client';
import { parseMessage } from '../src/modules/chatwoot/client';
import { deskTarget, parseDeskRoutes, routeConversation, webhookTokenOk, DEFAULT_DESK_ROUTES } from '../src/modules/chatwoot/desk-config';
import { createMemoryChatwootDeskStore } from '../src/modules/chatwoot/desk-store';
import {
  deskChannel,
  handleChatwootWebhook,
  parseWebhookEvent,
  pushAgentReplyToChatwoot,
  resolveChatwootContactLink,
  resolveChatwootConversation,
  syncConversation,
  textoRespostaChatwoot,
  type DeskSyncDeps,
} from '../src/modules/chatwoot/desk-sync';
import { abrirChamado, chamadoDaConversa, type DeskPanelDeps } from '../src/modules/chatwoot/desk-panel';
import { isPublicStiHubPath } from '../src/middleware';

const CONTATO: CwContact = { id: 7, name: 'Maria Souza', email: 'maria@acme.com.br', phone: '+55 11 98888-7777', companyName: 'ACME' };

function fakeCw(conv: Partial<CwConversation>, msgs: CwMessage[]) {
  const enviadas: Array<{ id: number; content: string }> = [];
  const status: Array<{ id: number; status: string }> = [];
  const state = { conv: { id: 10, inboxId: 3, status: 'open', contact: CONTATO, labels: [], channel: 'Channel::Whatsapp', ...conv } as CwConversation, msgs };
  const cw: ChatwootClient = {
    getConversation: async (id) => ({ ...state.conv, id }),
    listMessages: async () => state.msgs,
    getContact: async () => CONTATO,
    listAgentEmails: async () => ['ana@seta.test'],
    sendMessage: async (id, content) => {
      enviadas.push({ id, content });
      return { id: 900 + enviadas.length };
    },
    toggleStatus: async (id, s) => {
      status.push({ id, status: s });
    },
  };
  return { cw, enviadas, status, state };
}

const msg = (id: number, messageType: number, content: string, extra: Partial<CwMessage> = {}): CwMessage => ({
  id,
  messageType,
  privada: false,
  content,
  createdAt: 1_700_000_000 + id,
  ...extra,
});

function deps(cw: ChatwootClient, store = createMemoryChatwootDeskStore(), over: Partial<DeskSyncDeps> = {}): DeskSyncDeps {
  return { cw, store, rules: parseDeskRoutes('inbox:3=TEC; inbox:4=FIN; label:boleto=FIN/2ª Via de Boleto').rules, auto: true, ...over };
}

describe('Chatwoot + Desk: regras de caixa e etiqueta', () => {
  it('lê caixas, etiquetas e fila; etiqueta vence caixa; regra inválida vai para erros', () => {
    const { rules, erros } = parseDeskRoutes('inbox:3=TEC; label:Boleto=FIN/2ª via de boleto; label:x=FIN/Fila Inventada; inbox:abc=TEC; lixo');
    assert.equal(rules.length, 2);
    assert.deepEqual(erros, ['label:x=FIN/Fila Inventada', 'inbox:abc=TEC', 'lixo']);
    assert.equal(routeConversation(rules, { inboxId: 3, labels: [] })?.queue, 'Suporte N1 - RMA');
    const boleto = routeConversation(rules, { inboxId: 3, labels: ['boleto'] });
    assert.equal(boleto?.pipelineId, 'pl-fin');
    assert.equal(boleto?.queue, '2ª Via de Boleto');
    assert.equal(routeConversation(rules, { inboxId: 9, labels: ['vendas'] }), null);
  });

  it('sem configuração: etiquetas suporte e financeiro', () => {
    const { rules } = parseDeskRoutes(undefined);
    assert.equal(DEFAULT_DESK_ROUTES.includes('label:suporte=TEC'), true);
    assert.equal(routeConversation(rules, { inboxId: 1, labels: ['financeiro'] })?.prefix, 'FIN');
    assert.equal(routeConversation(rules, { inboxId: 1, labels: ['suporte'] })?.prefix, 'TEC');
    assert.equal(deskTarget('TEC', 'Fila que não existe'), null);
  });

  it('token do webhook em tempo constante e nunca vazio', () => {
    assert.equal(webhookTokenOk('a'.repeat(30), 'a'.repeat(30)), true);
    assert.equal(webhookTokenOk('b'.repeat(30), 'a'.repeat(30)), false);
    assert.equal(webhookTokenOk('', ''), false);
    assert.equal(webhookTokenOk(null, 'x'), false);
  });

  it('só o webhook POST exato é público', () => {
    assert.equal(isPublicStiHubPath('/api/chatwoot/webhook', 'POST'), true);
    assert.equal(isPublicStiHubPath('/api/chatwoot/webhook', 'GET'), false);
    assert.equal(isPublicStiHubPath('/api/chatwoot/chamado', 'GET'), false);
    assert.equal(isPublicStiHubPath('/api/chatwoot/abrir-chamado', 'POST'), false);
  });

  it('evento do webhook: só evento conhecido e o número da conversa', () => {
    assert.deepEqual(parseWebhookEvent({ event: 'message_created', id: 55, conversation: { id: 10 } }), { event: 'message_created', conversationId: 10 });
    assert.deepEqual(parseWebhookEvent({ event: 'conversation_updated', id: 10 }), { event: 'conversation_updated', conversationId: 10 });
    assert.equal(parseWebhookEvent({ event: 'contact_created', id: 10 }), null);
    assert.equal(parseWebhookEvent({ event: 'message_created', conversation: { id: '1; drop' } }), null);
    assert.equal(deskChannel('Channel::Whatsapp'), 'WHATSAPP');
    assert.equal(deskChannel('Channel::Api'), 'CHAT');
  });

  it('remetente da mensagem vem do payload do Chatwoot', () => {
    const m = parseMessage({ id: 1, message_type: 1, content: 'oi', sender_type: 'User', sender: { name: 'Ana', email: 'ANA@seta.test' } });
    assert.equal(m?.senderType, 'user');
    assert.equal(m?.senderName, 'Ana');
    assert.equal(m?.senderEmail, 'ana@seta.test');
  });
});

describe('Chatwoot + Desk: webhook abre e atualiza o chamado', () => {
  it('conversa na caixa de suporte abre TEC com as mensagens, uma vez só', async () => {
    const { cw } = fakeCw({ inboxId: 3 }, [msg(1, 0, 'Meu PABX parou'), msg(2, 2, 'Conversa atribuída a Ana'), msg(3, 1, 'Nota', { privada: true, senderName: 'Ana' })]);
    const store = createMemoryChatwootDeskStore();
    const d = deps(cw, store, { resolveContact: async () => ({ contactId: 'c1', companyId: 'co1' }) });
    // O corpo do webhook diz só a conversa; caixa e mensagens vêm da API (forjar não muda nada).
    const r = await handleChatwootWebhook({ event: 'message_created', conversation: { id: 10, inbox_id: 4, labels: ['boleto'] }, content: 'forjado' }, d);
    assert.equal(r.action, 'SYNCED');
    assert.equal(store.state.tickets.length, 1);
    const t = store.state.tickets[0];
    assert.equal(t.key, 'TEC-1');
    assert.equal(t.queue, 'Suporte N1 - RMA');
    assert.equal(t.channel, 'WHATSAPP');
    assert.equal(t.subject, 'Meu PABX parou');
    assert.equal(t.contactId, 'c1');
    assert.equal(store.state.comments.length, 3);
    const [c1, c2, c3] = store.state.comments;
    assert.equal(c1.authorRole, 'CUSTOMER');
    assert.equal(c1.isInternal, false);
    assert.equal(c2.isInternal, true);
    assert.match(c2.body, /^Chatwoot: /);
    assert.equal(c3.isInternal, true);
    assert.equal(c3.author, 'Ana');
    // Mesmo evento de novo: nada duplicado.
    await handleChatwootWebhook({ event: 'message_created', conversation: { id: 10 } }, d);
    assert.equal(store.state.tickets.length, 1);
    assert.equal(store.state.comments.length, 3);
  });

  it('etiqueta de boleto abre FIN na fila 2ª Via de Boleto', async () => {
    const { cw } = fakeCw({ inboxId: 3, labels: ['boleto'] }, [msg(1, 0, 'Preciso da segunda via')]);
    const store = createMemoryChatwootDeskStore();
    await handleChatwootWebhook({ event: 'conversation_updated', id: 10 }, deps(cw, store));
    assert.equal(store.state.tickets[0].key, 'FIN-1');
    assert.equal(store.state.tickets[0].queue, '2ª Via de Boleto');
    assert.equal(store.state.tickets[0].category, 'BILLING');
  });

  it('não abre: conversa fora das regras, sem mensagem do cliente, ou modo automático desligado', async () => {
    const fora = fakeCw({ inboxId: 99 }, [msg(1, 0, 'Quero comprar')]);
    const s1 = createMemoryChatwootDeskStore();
    assert.deepEqual(await handleChatwootWebhook({ event: 'message_created', conversation: { id: 10 } }, deps(fora.cw, s1)), { action: 'IGNORED', reason: 'SEM_REGRA' });
    const soAgente = fakeCw({ inboxId: 3 }, [msg(1, 1, 'Campanha de fim de ano')]);
    const s2 = createMemoryChatwootDeskStore();
    await handleChatwootWebhook({ event: 'message_created', conversation: { id: 10 } }, deps(soAgente.cw, s2));
    assert.equal(s2.state.tickets.length, 0);
    const manual = fakeCw({ inboxId: 3 }, [msg(1, 0, 'Oi')]);
    const s3 = createMemoryChatwootDeskStore();
    await handleChatwootWebhook({ event: 'message_created', conversation: { id: 10 } }, deps(manual.cw, s3, { auto: false }));
    assert.equal(s3.state.tickets.length, 0);
  });

  it('cliente responde: entra no chamado e tira de Aguardando cliente/Resolvido', async () => {
    const f = fakeCw({ inboxId: 3 }, [msg(1, 0, 'Sem sinal')]);
    const store = createMemoryChatwootDeskStore();
    const d = deps(f.cw, store);
    await handleChatwootWebhook({ event: 'message_created', conversation: { id: 10 } }, d);
    store.state.tickets[0].status = 'RESOLVED';
    f.state.msgs = [...f.state.msgs, msg(2, 0, 'Voltou a cair')];
    await handleChatwootWebhook({ event: 'message_created', conversation: { id: 10 } }, d);
    assert.equal(store.state.tickets[0].status, 'IN_PROGRESS');
    assert.equal(store.state.comments.length, 2);
    assert.equal(store.state.notifications.filter((n) => n.type === 'TICKET_CHAT_REPLY').length, 1);
  });

  it('chamado fechado ou na lixeira: a conversa ganha chamado novo (a lixeira não é reaberta)', async () => {
    const f = fakeCw({ inboxId: 3 }, [msg(1, 0, 'Primeiro problema')]);
    const store = createMemoryChatwootDeskStore();
    const d = deps(f.cw, store);
    await handleChatwootWebhook({ event: 'message_created', conversation: { id: 10 } }, d);
    store.state.tickets[0].deletedAt = '2026-12-17T00:00:00Z';
    f.state.msgs = [...f.state.msgs, msg(2, 0, 'Outro problema')];
    await handleChatwootWebhook({ event: 'message_created', conversation: { id: 10 } }, d);
    assert.equal(store.state.tickets.length, 2);
    assert.equal(store.state.tickets[1].key, 'TEC-2');
    // A mensagem antiga já estava no primeiro chamado; no novo só entra a nova.
    assert.deepEqual(store.state.comments.filter((c) => c.ticketId === store.state.tickets[1].id).map((c) => c.body), ['Outro problema']);
    assert.equal(store.state.links.get(10)?.ticketId, store.state.tickets[1].id);
  });
});

describe('Chatwoot + Desk: resposta do Desk vai para a conversa', () => {
  it('envia uma vez, assina com o atendente e ignora o eco do webhook', async () => {
    const f = fakeCw({ inboxId: 3 }, [msg(1, 0, 'Sem internet')]);
    const store = createMemoryChatwootDeskStore();
    const d = deps(f.cw, store);
    await handleChatwootWebhook({ event: 'message_created', conversation: { id: 10 } }, d);
    const ticketId = store.state.tickets[0].id;
    const r = await pushAgentReplyToChatwoot({ ticketId, commentId: 'cm-1', body: 'Reiniciamos o equipamento.', authorName: 'Ana Lima' }, { cw: f.cw, store });
    assert.equal(r.sent, true);
    assert.equal(f.enviadas.length, 1);
    assert.equal(f.enviadas[0].content, textoRespostaChatwoot('Reiniciamos o equipamento.', 'Ana Lima', 'TEC-1'));
    assert.match(f.enviadas[0].content, /— Ana, Seta Telecom \(chamado TEC-1\)$/);
    // Repetir o mesmo comentário não reenvia.
    assert.deepEqual(await pushAgentReplyToChatwoot({ ticketId, commentId: 'cm-1', body: 'Reiniciamos o equipamento.' }, { cw: f.cw, store }), { sent: false, reason: 'DUPLICATE' });
    // O Chatwoot devolve a mensagem pelo webhook: não vira comentário repetido.
    f.state.msgs = [...f.state.msgs, msg(901, 1, f.enviadas[0].content)];
    await handleChatwootWebhook({ event: 'message_created', conversation: { id: 10 } }, d);
    assert.equal(store.state.comments.length, 1);
    // Resposta escrita direto no Chatwoot entra como resposta do agente.
    f.state.msgs = [...f.state.msgs, msg(902, 1, 'Pode testar agora?', { senderName: 'Bruno' })];
    await handleChatwootWebhook({ event: 'message_created', conversation: { id: 10 } }, d);
    const ultimo = store.state.comments[store.state.comments.length - 1];
    assert.equal(ultimo.author, 'Bruno');
    assert.equal(ultimo.authorRole, 'AGENT');
    assert.equal(ultimo.isInternal, false);
  });

  it('eco que chega antes do envio terminar também é reconhecido pelo texto', async () => {
    const f = fakeCw({ inboxId: 3 }, [msg(1, 0, 'Oi')]);
    const store = createMemoryChatwootDeskStore();
    const d = deps(f.cw, store);
    await handleChatwootWebhook({ event: 'message_created', conversation: { id: 10 } }, d);
    const ticketId = store.state.tickets[0].id;
    const texto = textoRespostaChatwoot('Já verifico', 'Ana', 'TEC-1');
    const lento: ChatwootClient = {
      ...f.cw,
      sendMessage: async () => {
        f.state.msgs = [...f.state.msgs, msg(950, 1, texto)];
        await handleChatwootWebhook({ event: 'message_created', conversation: { id: 10 } }, d);
        return { id: 950 };
      },
    };
    await pushAgentReplyToChatwoot({ ticketId, commentId: 'cm-2', body: 'Já verifico', authorName: 'Ana' }, { cw: lento, store });
    assert.equal(store.state.comments.length, 1);
    assert.equal(store.state.outbound[0].cwMessageId, 950);
  });

  it('chamado sem conversa não envia; resolvido no Desk resolve a conversa', async () => {
    const f = fakeCw({ inboxId: 3 }, [msg(1, 0, 'Oi')]);
    const store = createMemoryChatwootDeskStore();
    assert.deepEqual(await pushAgentReplyToChatwoot({ ticketId: 'outro', commentId: 'x', body: 'oi' }, { cw: f.cw, store }), { sent: false, reason: 'NOT_LINKED' });
    await handleChatwootWebhook({ event: 'message_created', conversation: { id: 10 } }, deps(f.cw, store));
    const ticketId = store.state.tickets[0].id;
    assert.equal(await resolveChatwootConversation(ticketId, 'IN_PROGRESS', { cw: f.cw, store }), false);
    assert.equal(await resolveChatwootConversation(ticketId, 'RESOLVED', { cw: f.cw, store }), true);
    assert.deepEqual(f.status, [{ id: 10, status: 'resolved' }]);
  });
});

describe('Chatwoot + Desk: painel na conversa', () => {
  const panel = (cw: ChatwootClient, store: ReturnType<typeof createMemoryChatwootDeskStore>, over: Partial<DeskPanelDeps> = {}): DeskPanelDeps => ({
    cw,
    store,
    rules: parseDeskRoutes('label:financeiro=FIN').rules,
    user: { email: 'ana@seta.test', name: 'Ana', chamados: true },
    isAgent: async (e) => e === 'ana@seta.test',
    ...over,
  });

  it('sem chamado: sugere a fila da regra; abrir cria na fila escolhida e não duplica', async () => {
    const f = fakeCw({ inboxId: 3, labels: ['financeiro'] }, [msg(1, 0, 'Nota fiscal errada')]);
    const store = createMemoryChatwootDeskStore();
    const antes = await chamadoDaConversa('10', panel(f.cw, store));
    assert.equal(antes.status, 200);
    assert.deepEqual((antes.body.data as any).sugestao, { pipeline: 'FIN', fila: 'Financeiro Geral' });
    const aberto = await abrirChamado({ conversationId: 10, pipeline: 'FIN', fila: 'Nota Fiscal' }, panel(f.cw, store));
    assert.equal(aberto.status, 201);
    assert.equal((aberto.body.data as any).chamado.key, 'FIN-1');
    assert.equal(store.state.tickets[0].queue, 'Nota Fiscal');
    assert.equal(store.state.links.get(10)?.linkedBy, 'PAINEL');
    const de_novo = await abrirChamado({ conversationId: 10, pipeline: 'TEC' }, panel(f.cw, store));
    assert.equal((de_novo.body.data as any).criado, false);
    assert.equal(store.state.tickets.length, 1);
    const depois = await chamadoDaConversa(10, panel(f.cw, store));
    assert.equal((depois.body.data as any).chamado.url, `/?chamado=${encodeURIComponent(store.state.tickets[0].id)}`);
  });

  it('portão: módulo Chamados, agente do Chatwoot, fila válida e banco', async () => {
    const f = fakeCw({ inboxId: 3 }, [msg(1, 0, 'Oi')]);
    const store = createMemoryChatwootDeskStore();
    assert.equal((await chamadoDaConversa(10, panel(f.cw, store, { user: { email: 'ana@seta.test', name: 'Ana', chamados: false } }))).status, 403);
    assert.equal((await chamadoDaConversa(10, panel(f.cw, store, { user: { email: 'x@seta.test', name: 'X', chamados: true } }))).status, 403);
    assert.equal((await abrirChamado({ conversationId: 10, pipeline: 'FIN', fila: 'Suporte N2' }, panel(f.cw, store))).status, 400);
    assert.equal((await abrirChamado({ conversationId: 10, pipeline: 'XYZ' }, panel(f.cw, store))).status, 400);
    assert.equal((await chamadoDaConversa(10, panel(f.cw, store, { store: null }))).status, 503);
    assert.equal(store.state.tickets.length, 0);
  });

  it('contato do STI-hub por e-mail ou telefone, só sem ambiguidade', () => {
    const existe = (id: string) => id === 'co1';
    assert.deepEqual(resolveChatwootContactLink(CONTATO, [{ id: 'c1', email: 'MARIA@acme.com.br', companyId: 'co1' }], existe), { contactId: 'c1', companyId: 'co1' });
    assert.deepEqual(resolveChatwootContactLink({ ...CONTATO, email: '' }, [{ id: 'c2', phone: '11 98888-7777', companyId: 'co9' }], existe), { contactId: 'c2', companyId: null });
    assert.deepEqual(
      resolveChatwootContactLink(CONTATO, [{ id: 'a', email: 'maria@acme.com.br', companyId: 'co1' }, { id: 'b', email: 'maria@acme.com.br', companyId: 'co1' }], existe),
      { contactId: null, companyId: 'co1' }
    );
    assert.deepEqual(resolveChatwootContactLink(null, [], existe), { contactId: null, companyId: null });
  });

  it('sincronia manual também respeita a fila forçada pelo painel', async () => {
    const f = fakeCw({ inboxId: 99 }, []);
    const store = createMemoryChatwootDeskStore();
    const r = await syncConversation(f.state.conv, [], { cw: f.cw, store, rules: [], auto: false }, { forceTarget: deskTarget('TEC', 'Suporte N2')! });
    assert.equal(r.action, 'SYNCED');
    assert.equal(store.state.tickets[0].queue, 'Suporte N2');
    assert.equal(store.state.tickets[0].subject, 'Conversa #10 do Chatwoot');
  });
});

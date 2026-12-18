// ============================================================================
// STI-hub — Chat interno da equipe (18/12/2026): conversas diretas e em grupo, não lidas,
// isolamento entre usuários e diretório de colegas.
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CHAT_MIGRATIONS, LIMITES_CHAT, MemoryChatStore, limparTexto } from '../src/modules/chat-interno/store';
import { colegasDoCadastro, handleChatApi, type ColegaChat, type UsuarioChat } from '../src/modules/chat-interno/api';

const COLEGAS: ColegaChat[] = colegasDoCadastro([
  { id: 'usr-ana', name: 'Ana Souza', department: 'Comercial', jobTitle: 'Executiva', active: true },
  { id: 'usr-bia', name: 'Bia Lima', department: 'Financeiro', active: true },
  { id: 'usr-caio', name: 'Caio Melo', department: 'Suporte', active: true },
  { id: 'usr-inativo', name: 'Fulano Antigo', active: false },
]);
const ANA: UsuarioChat = { uid: 'usr-ana', name: 'Ana (sessão)' };
const BIA: UsuarioChat = { uid: 'usr-bia', name: 'Bia' };
const CAIO: UsuarioChat = { uid: 'usr-caio', name: 'Caio' };

const api = (store: MemoryChatStore, user: UsuarioChat) => (method: any, segs: string[], body?: unknown, query = '') =>
  handleChatApi({ method, segs, body, query: new URLSearchParams(query) }, user, store, async () => COLEGAS);

describe('chat interno — diretório', () => {
  it('lista só colegas ativos, sem o próprio usuário, em ordem alfabética', async () => {
    const r = await api(new MemoryChatStore(), ANA)('GET', ['diretorio']);
    assert.equal(r.status, 200);
    assert.deepEqual((r.body.data as ColegaChat[]).map((c) => c.id), ['usr-bia', 'usr-caio']);
    assert.equal((r.body.data as ColegaChat[])[0].setor, 'Financeiro');
  });
});

describe('chat interno — conversa direta', () => {
  it('abre uma vez só por par, troca mensagens e conta não lidas', async () => {
    const store = new MemoryChatStore();
    const ana = api(store, ANA);
    const bia = api(store, BIA);
    const c1 = await ana('POST', ['conversas'], { com: 'usr-bia' });
    assert.equal(c1.status, 201);
    const id = (c1.body.data as any).id;
    const c2 = await bia('POST', ['conversas'], { com: 'usr-ana' });
    assert.equal((c2.body.data as any).id, id, 'a mesma conversa para o mesmo par');

    // Conversa direta sem mensagem não aparece na lista.
    assert.equal(((await bia('GET', ['conversas'])).body.data as any[]).length, 0);

    const m = await ana('POST', ['conversas', id, 'mensagens'], { texto: '  Oi Bia, a proposta da 4737 saiu?  ' });
    assert.equal(m.status, 201);
    assert.equal((m.body.data as any).texto, 'Oi Bia, a proposta da 4737 saiu?');
    // Nome do autor vem do cadastro, não da sessão.
    assert.equal((m.body.data as any).autorNome, 'Ana Souza');

    assert.equal(((await bia('GET', ['resumo'])).body.data as any).naoLidas, 1);
    assert.equal(((await ana('GET', ['resumo'])).body.data as any).naoLidas, 0, 'a própria mensagem não conta');
    const lista = (await bia('GET', ['conversas'])).body.data as any[];
    assert.equal(lista.length, 1);
    assert.equal(lista[0].naoLidas, 1);
    assert.equal(lista[0].ultimaMensagem.texto, 'Oi Bia, a proposta da 4737 saiu?');

    const msgs = (await bia('GET', ['conversas', id, 'mensagens'])).body.data as any[];
    assert.equal(msgs.length, 1);
    await bia('POST', ['conversas', id, 'lida'], { ate: msgs[0].seq });
    assert.equal(((await bia('GET', ['resumo'])).body.data as any).naoLidas, 0);

    await bia('POST', ['conversas', id, 'mensagens'], { texto: 'Saiu sim!' });
    const novas = (await ana('GET', ['conversas', id, 'mensagens'], undefined, `depois=${msgs[0].seq}`)).body.data as any[];
    assert.deepEqual(novas.map((x) => x.texto), ['Saiu sim!']);
  });

  it('recusa conversa consigo mesmo, com inativo e com quem não existe', async () => {
    const ana = api(new MemoryChatStore(), ANA);
    assert.equal((await ana('POST', ['conversas'], { com: 'usr-ana' })).status, 400);
    assert.equal((await ana('POST', ['conversas'], { com: 'usr-inativo' })).status, 404);
    assert.equal((await ana('POST', ['conversas'], { com: 'usr-x' })).status, 404);
  });
});

describe('chat interno — grupo e isolamento', () => {
  it('cria grupo, quem não participa não lê nem escreve, e sair do grupo remove o acesso', async () => {
    const store = new MemoryChatStore();
    const ana = api(store, ANA);
    const bia = api(store, BIA);
    const caio = api(store, CAIO);
    const g = await ana('POST', ['conversas'], { participantes: ['usr-bia', 'usr-caio'], titulo: 'Propostas de dezembro' });
    assert.equal(g.status, 201);
    const gid = (g.body.data as any).id;
    assert.equal((g.body.data as any).tipo, 'grupo');
    assert.equal((g.body.data as any).participantes.length, 3);
    // Grupo aparece na lista mesmo sem mensagens.
    assert.equal(((await caio('GET', ['conversas'])).body.data as any[]).length, 1);

    const direta = (await ana('POST', ['conversas'], { com: 'usr-bia' })).body.data as any;
    await ana('POST', ['conversas', direta.id, 'mensagens'], { texto: 'só entre nós' });
    assert.equal((await caio('GET', ['conversas', direta.id, 'mensagens'])).status, 404);
    assert.equal((await caio('POST', ['conversas', direta.id, 'mensagens'], { texto: 'intrometido' })).status, 404);
    assert.equal((await caio('POST', ['conversas', direta.id, 'lida'], { ate: 999 })).status, 404);

    await bia('POST', ['conversas', gid, 'mensagens'], { texto: 'bom dia, time' });
    assert.equal(((await caio('GET', ['resumo'])).body.data as any).naoLidas, 1);
    assert.equal((await caio('POST', ['conversas', gid, 'sair'])).status, 200);
    assert.equal((await caio('GET', ['conversas', gid, 'mensagens'])).status, 404);
    assert.equal(((await caio('GET', ['resumo'])).body.data as any).naoLidas, 0);
    // Conversa direta não tem "sair".
    assert.equal((await ana('POST', ['conversas', direta.id, 'sair'])).status, 404);
  });

  it('grupo sem nome ganha os primeiros nomes; uma pessoa só vira conversa direta', async () => {
    const store = new MemoryChatStore();
    const ana = api(store, ANA);
    const g = (await ana('POST', ['conversas'], { participantes: ['usr-bia', 'usr-caio'] })).body.data as any;
    assert.equal(g.titulo, 'Ana, Bia, Caio');
    const d = (await ana('POST', ['conversas'], { participantes: ['usr-bia'] })).body.data as any;
    assert.equal(d.tipo, 'direta');
  });
});

describe('chat interno — validações', () => {
  it('mensagem vazia, longa demais ou com controle', async () => {
    const store = new MemoryChatStore();
    const ana = api(store, ANA);
    const id = ((await ana('POST', ['conversas'], { com: 'usr-bia' })).body.data as any).id;
    assert.equal((await ana('POST', ['conversas', id, 'mensagens'], { texto: '   ' })).status, 400);
    assert.equal((await ana('POST', ['conversas', id, 'mensagens'], { texto: 'x'.repeat(LIMITES_CHAT.maxTexto + 1) })).status, 400);
    assert.equal(limparTexto('a\u0000b\r\nc\u0007'), 'ab\nc');
    assert.equal((await ana('GET', ['conversas', '../etc', 'mensagens'])).status, 400);
    assert.equal((await ana('GET', ['outra-coisa'])).status, 404);
  });

  it('migração cria as três tabelas', () => {
    const sql = CHAT_MIGRATIONS.map((m) => m.sql).join('\n');
    for (const t of ['chat_conversas', 'chat_participantes', 'chat_mensagens']) assert.match(sql, new RegExp(`CREATE TABLE IF NOT EXISTS ${t}`));
  });
});

describe('chat interno — criar e gerenciar grupos', () => {
  it('grupo com uma pessoa só quando pedido como grupo; renomear e adicionar pessoas', async () => {
    const store = new MemoryChatStore();
    const ana = api(store, ANA);
    const bia = api(store, BIA);
    const caio = api(store, CAIO);
    const g = (await ana('POST', ['conversas'], { tipo: 'grupo', titulo: 'Comercial', participantes: ['usr-bia'] })).body.data as any;
    assert.equal(g.tipo, 'grupo');
    assert.equal(g.titulo, 'Comercial');

    await bia('POST', ['conversas', g.id, 'mensagens'], { texto: 'mensagem antiga' });
    const r = await bia('PATCH', ['conversas', g.id], { titulo: '  Comercial SP  ' });
    assert.equal(r.status, 200);
    assert.equal((r.body.data as any).titulo, 'Comercial SP');
    assert.equal((await bia('PATCH', ['conversas', g.id], { titulo: '   ' })).status, 400);

    // Quem não participa não renomeia nem adiciona.
    assert.equal((await caio('PATCH', ['conversas', g.id], { titulo: 'Invasão' })).status, 404);
    assert.equal((await caio('POST', ['conversas', g.id, 'participantes'], { participantes: ['usr-caio'] })).status, 404);

    const add = await bia('POST', ['conversas', g.id, 'participantes'], { participantes: ['usr-caio', 'usr-ana'] });
    assert.equal(add.status, 200);
    assert.deepEqual((add.body.data as any).participantes.map((p: any) => p.uid).sort(), ['usr-ana', 'usr-bia', 'usr-caio']);
    // Quem entra vê o histórico, mas sem contar as antigas como não lidas.
    assert.equal(((await caio('GET', ['conversas', g.id, 'mensagens'])).body.data as any[]).length, 1);
    assert.equal(((await caio('GET', ['resumo'])).body.data as any).naoLidas, 0);
    await ana('POST', ['conversas', g.id, 'mensagens'], { texto: 'bem-vindo, Caio' });
    assert.equal(((await caio('GET', ['resumo'])).body.data as any).naoLidas, 1);

    assert.equal((await bia('POST', ['conversas', g.id, 'participantes'], { participantes: ['usr-inativo'] })).status, 404);
    // Conversa direta não vira grupo nem é renomeada.
    const d = (await ana('POST', ['conversas'], { com: 'usr-bia' })).body.data as any;
    assert.equal((await ana('PATCH', ['conversas', d.id], { titulo: 'x' })).status, 404);
    assert.equal((await ana('POST', ['conversas', d.id, 'participantes'], { participantes: ['usr-caio'] })).status, 404);
  });
});

describe('chat interno — entregue e lida', () => {
  it('devolve até onde cada participante leu, para o ✓✓', async () => {
    const store = new MemoryChatStore();
    const ana = api(store, ANA);
    const bia = api(store, BIA);
    const id = ((await ana('POST', ['conversas'], { com: 'usr-bia' })).body.data as any).id;
    const m = (await ana('POST', ['conversas', id, 'mensagens'], { texto: 'Oi' })).body.data as any;
    let r = await ana('GET', ['conversas', id, 'mensagens']);
    const lidaBia = () => (r.body.leituras as any[]).find((l) => l.uid === 'usr-bia').lidaAte;
    assert.ok(lidaBia() < m.seq, 'antes de abrir: só entregue');
    await bia('POST', ['conversas', id, 'lida'], { ate: m.seq });
    r = await ana('GET', ['conversas', id, 'mensagens'], undefined, `depois=${m.seq}`);
    assert.equal((r.body.data as any[]).length, 0);
    assert.equal(lidaBia(), m.seq, 'depois de abrir: lida');
    // Quem não participa não vê as leituras.
    assert.equal((await api(store, CAIO)('GET', ['conversas', id, 'mensagens'])).status, 404);
  });
});

describe('chat interno — anexos', () => {
  it('envia arquivo e imagem colada, baixa só quem participa e recusa acima de 10 MB', async () => {
    const store = new MemoryChatStore();
    const ana = api(store, ANA);
    const bia = api(store, BIA);
    const caio = api(store, CAIO);
    const id = ((await ana('POST', ['conversas'], { com: 'usr-bia' })).body.data as any).id;
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    const up = (u: typeof ana, bin: Uint8Array | undefined, q: string) =>
      handleChatApi({ method: 'POST', segs: ['conversas', id, 'anexos'], query: new URLSearchParams(q), bin }, u === ana ? ANA : u === bia ? BIA : CAIO, store, async () => COLEGAS);

    const r = await up(ana, bytes, 'nome=print.png&tipo=image/png');
    assert.equal(r.status, 201);
    const anexo = r.body.data as any;
    assert.equal(anexo.nome, 'print.png');
    assert.equal(anexo.tamanho, 7);

    assert.equal((await up(caio, bytes, 'nome=x.png&tipo=image/png')).status, 404, 'fora da conversa não envia');
    assert.equal((await up(ana, new Uint8Array(LIMITES_CHAT.maxBytesAnexo + 1), 'nome=grande.zip')).status, 413);
    assert.equal((await up(ana, new Uint8Array(0), 'nome=vazio.txt')).status, 400);

    // Mensagem só com o anexo (sem texto).
    const m = await ana('POST', ['conversas', id, 'mensagens'], { texto: '', anexoId: anexo.id });
    assert.equal(m.status, 201);
    assert.equal((m.body.data as any).anexo.id, anexo.id);
    // O mesmo anexo não vai em duas mensagens, e anexo inexistente é recusado.
    assert.equal((await ana('POST', ['conversas', id, 'mensagens'], { texto: 'de novo', anexoId: anexo.id })).status, 400);
    assert.equal((await ana('POST', ['conversas', id, 'mensagens'], { texto: '' })).status, 400);

    const baixa = await bia('GET', ['conversas', id, 'anexos', anexo.id]);
    assert.equal(baixa.status, 200);
    assert.deepEqual(Array.from(baixa.arquivo!.dados), Array.from(bytes));
    assert.equal(baixa.arquivo!.tipo, 'image/png');
    assert.equal((await caio('GET', ['conversas', id, 'anexos', anexo.id])).status, 404);

    const lista = (await bia('GET', ['conversas'])).body.data as any[];
    assert.equal(lista[0].ultimaMensagem.anexo.nome, 'print.png');
  });

  it('limpa nome e tipo do arquivo', async () => {
    const store = new MemoryChatStore();
    const id = ((await api(store, ANA)('POST', ['conversas'], { com: 'usr-bia' })).body.data as any).id;
    const r = await handleChatApi(
      { method: 'POST', segs: ['conversas', id, 'anexos'], query: new URLSearchParams({ nome: '../../etc/pa\u0000sswd<script>.html', tipo: 'text/html; charset=x' }), bin: new Uint8Array([1]) },
      ANA,
      store,
      async () => COLEGAS,
    );
    assert.equal(r.status, 201);
    const a = r.body.data as any;
    assert.ok(!a.nome.includes('/') && !a.nome.includes('\u0000') && !a.nome.includes('<'), a.nome);
    assert.equal(a.tipo, 'text/html');
  });
});

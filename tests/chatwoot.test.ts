// ============================================================================
// STI-hub — Integração Chatwoot (etapa 1, 16/12/2026): painel na conversa, contato criado
// sozinho, empresa vinculada/sugerida com confirmação e envio do link do cliente.
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { NextResponse } from 'next/server';
import { chatwootOriginFrom, readChatwootConfig } from '../src/modules/chatwoot/config';
import { createChatwootClient, parseContact, parseMessage, type ChatwootClient, type CwContact, type CwMessage } from '../src/modules/chatwoot/client';
import {
  candidatosEmpresa,
  chaveTelefone,
  cnpjDaConversa,
  cnpjsNoTexto,
  cnpjValido,
  contatoCasa,
  conversaDoAppContext,
  dominioCorporativo,
  mensagemLinkProposta,
  pedidoRascunhoIa,
  sugestaoEmpresaNova,
} from '../src/modules/chatwoot/core';
import { buscarEmpresa, contexto, criarEmpresa, enviarProposta, origemPermitida, vincularEmpresa, type ApiCall, type ChatwootDeps } from '../src/modules/chatwoot/service';
import { isAllowedChatwootRoute } from '../src/modules/chatwoot/api-caller';
import { applyBaseSecurityHeaders, chatwootIframeRedirectPath, isPublicStiHubPath } from '../src/middleware';
import { buildEditProposalHref, isInternalFlowHref, proposalFlowNavigation } from '../src/app/lib/proposal-validity-return';

const CW_CONTATO: CwContact = { id: 7, name: 'Maria Souza', email: 'maria@acme.com.br', phone: '+55 11 98888-7777', companyName: 'ACME Ltda' };
const MSGS: CwMessage[] = [
  { id: 1, messageType: 0, privada: false, content: 'Oi, preciso de 10 switches de 48 portas', createdAt: 100 },
  { id: 2, messageType: 1, privada: true, content: 'nota interna: cliente grande', createdAt: 101 },
  { id: 3, messageType: 2, privada: false, content: 'Conversa atribuída', createdAt: 102 },
  { id: 4, messageType: 1, privada: false, content: 'Claro! Locação ou compra?', createdAt: 103 },
  { id: 5, messageType: 0, privada: false, content: 'Locação por 36 meses', createdAt: 104 },
];

function fakeCw(over: Partial<ChatwootClient> = {}): ChatwootClient & { enviadas: Array<{ id: number; content: string }> } {
  const enviadas: Array<{ id: number; content: string }> = [];
  return {
    enviadas,
    getConversation: async (id) => ({ id, inboxId: 1, status: 'open', contact: CW_CONTATO }),
    listMessages: async () => MSGS,
    getContact: async () => CW_CONTATO,
    listAgentEmails: async () => ['ana@seta.test'],
    sendMessage: async (id, content) => {
      enviadas.push({ id, content });
      return { id: 99 };
    },
    ...over,
  };
}

type Rota = (body: any, path: string) => { status: number; body: any } | undefined;
function fakeApi(rotas: Record<string, Rota>) {
  const chamadas: Array<{ method: string; path: string; body?: any }> = [];
  const api: ApiCall = async (req) => {
    chamadas.push(req);
    const chave = `${req.method} ${req.path.split('?')[0]}`;
    const r = rotas[chave]?.(req.body, req.path);
    return r || { status: 404, body: { error: 'não encontrado' } };
  };
  return { api, chamadas };
}

const ANA = { uid: 'u1', email: 'ana@seta.test', name: 'Ana', moduleAccess: { crm: true, erp: true } };
const deps = (cw: ChatwootClient, api: ApiCall, user = ANA): ChatwootDeps => ({
  cw,
  api,
  user,
  isAgent: async (e) => (await cw.listAgentEmails()).includes(e),
});

describe('chatwoot — configuração', () => {
  it('só aceita origem https sem caminho e exige as três variáveis', () => {
    assert.equal(chatwootOriginFrom('https://wapp.setatelecom.com.br/'), 'https://wapp.setatelecom.com.br');
    assert.equal(chatwootOriginFrom('http://wapp.setatelecom.com.br'), null);
    assert.equal(chatwootOriginFrom('https://wapp.setatelecom.com.br/app'), null);
    assert.equal(chatwootOriginFrom('https://u:p@wapp.setatelecom.com.br'), null);
    assert.equal(readChatwootConfig({ CHATWOOT_BASE_URL: 'https://wapp.setatelecom.com.br', CHATWOOT_ACCOUNT_ID: '1' }), null);
    const cfg = readChatwootConfig({ CHATWOOT_BASE_URL: 'https://wapp.setatelecom.com.br', CHATWOOT_ACCOUNT_ID: '1', CHATWOOT_API_TOKEN: 'tok-12345678' });
    assert.equal(cfg?.accountId, '1');
  });
});

describe('chatwoot — regras puras', () => {
  it('casa contato por e-mail ou pelos 8 últimos dígitos do telefone', () => {
    assert.equal(chaveTelefone('+55 (11) 98888-7777'), '88887777');
    assert.equal(contatoCasa(CW_CONTATO, { email: 'MARIA@acme.com.br' }), 'email');
    assert.equal(contatoCasa(CW_CONTATO, { email: 'x@y.com', phone: '(11) 8888-7777' }), 'telefone');
    assert.equal(contatoCasa(CW_CONTATO, { email: 'x@y.com', phone: '1111' }), null);
  });

  it('domínio corporativo ignora provedores gratuitos', () => {
    assert.equal(dominioCorporativo('a@gmail.com'), '');
    assert.equal(dominioCorporativo('a@acme.com.br'), 'acme.com.br');
  });

  it('empresa candidata por domínio do site ou nome normalizado (sem Ltda/acentos)', () => {
    const empresas = [
      { id: 'c1', name: 'ACME LTDA.', domain: null },
      { id: 'c2', name: 'Outra', domain: 'https://www.acme.com.br/' },
      { id: 'c3', name: 'Nada a ver', domain: 'xyz.com' },
    ];
    assert.deepEqual(candidatosEmpresa(CW_CONTATO, empresas).map((e) => e.id), ['c1', 'c2']);
    assert.deepEqual(sugestaoEmpresaNova({ email: 'a@gmail.com', companyName: '' }), null);
    assert.deepEqual(sugestaoEmpresaNova({ email: 'a@beta.com.br', companyName: '' }), { nome: 'Beta', dominio: 'beta.com.br' });
  });

  it('pedido à IA usa só mensagens públicas do cliente/agente e cabe no limite', () => {
    const p = pedidoRascunhoIa({ empresa: 'ACME', contato: 'Maria', mensagens: MSGS });
    assert.match(p, /para a empresa ACME/);
    assert.match(p, /Cliente: Oi, preciso de 10 switches/);
    assert.match(p, /Seta: Claro! Locação ou compra\?/);
    assert.doesNotMatch(p, /nota interna|atribuída/);
    const longas = Array.from({ length: 40 }, (_, i) => ({ id: i, messageType: 0, privada: false, content: 'x'.repeat(300), createdAt: i }));
    const p2 = pedidoRascunhoIa({ mensagens: longas });
    assert.ok(p2.length <= 1900);
  });

  it('mensagem com o link do cliente', () => {
    const m = mensagemLinkProposta({ code: '4737', title: 'Locação switches' }, 'https://sti-hub.setatelecom.com.br/p/abcdefghij', 'Maria Souza');
    assert.match(m, /^Olá, Maria!/);
    assert.match(m, /nº 4737 \(Locação switches\)/);
    assert.match(m, /https:\/\/sti-hub\.setatelecom\.com\.br\/p\/abcdefghij/);
  });

  it('appContext do Chatwoot', () => {
    assert.equal(conversaDoAppContext(JSON.stringify({ event: 'appContext', data: { conversation: { id: 42 } } })), 42);
    assert.equal(conversaDoAppContext('chatwoot-dashboard-app:fetch-info'), null);
    assert.equal(conversaDoAppContext({ event: 'outro', data: { conversation: { id: 1 } } }), null);
  });
});

describe('chatwoot — cliente HTTP', () => {
  it('manda o token só no cabeçalho e não vaza em erro', async () => {
    const vistos: any[] = [];
    const cfg = readChatwootConfig({ CHATWOOT_BASE_URL: 'https://wapp.test', CHATWOOT_ACCOUNT_ID: '3', CHATWOOT_API_TOKEN: 'segredo-123456' })!;
    const cli = createChatwootClient(cfg, async (url, init) => {
      vistos.push({ url, init });
      return { ok: false, status: 401, json: async () => ({}) };
    });
    await assert.rejects(cli.listMessages(5), (e: any) => e.code === 'CHATWOOT_TOKEN' && !String(e.message).includes('segredo'));
    assert.equal(vistos[0].url, 'https://wapp.test/api/v1/accounts/3/conversations/5/messages');
    assert.equal(vistos[0].init.headers.api_access_token, 'segredo-123456');
    assert.ok(!vistos[0].url.includes('segredo'));
  });

  it('posta mensagem pública de saída', async () => {
    let corpo: any = null;
    const cfg = readChatwootConfig({ CHATWOOT_BASE_URL: 'https://wapp.test', CHATWOOT_ACCOUNT_ID: '3', CHATWOOT_API_TOKEN: 'segredo-123456' })!;
    const cli = createChatwootClient(cfg, async (_url, init) => {
      corpo = JSON.parse(init.body || '{}');
      return { ok: true, status: 200, json: async () => ({ id: 11 }) };
    });
    assert.deepEqual(await cli.sendMessage(5, 'oi'), { id: 11 });
    assert.deepEqual(corpo, { content: 'oi', message_type: 'outgoing', private: false });
  });

  it('message_type textual vira número', () => {
    assert.equal(parseMessage({ id: 1, message_type: 'incoming', content: 'a' })?.messageType, 0);
    assert.equal(parseMessage({ id: 1, message_type: 1, private: true, content: 'a' })?.privada, true);
  });
});

describe('chatwoot — CNPJ achado sozinho na conversa (18/12)', () => {
  it('acha CNPJ válido com ou sem pontuação e ignora dígito errado e sequência repetida', () => {
    assert.equal(cnpjValido('85.906.329/0001-79'), true);
    assert.equal(cnpjValido('85906329000178'), false);
    assert.equal(cnpjValido('11111111111111'), false);
    assert.deepEqual(cnpjsNoTexto('Nosso CNPJ é 85.906.329/0001-79, e o antigo 85906329000178.'), ['85906329000179']);
    assert.deepEqual(cnpjsNoTexto('cnpj 85 906 329 0001 79'), ['85906329000179']);
    assert.deepEqual(cnpjsNoTexto('pedido 1234567890123456'), []);
  });

  it('prefere o atributo do contato e só lê mensagens do cliente (não as do agente)', () => {
    const msgs: CwMessage[] = [
      { id: 1, messageType: 1, privada: false, content: 'Nosso CNPJ: 11.222.333/0001-81', createdAt: 300 },
      { id: 2, messageType: 0, privada: false, content: 'segue: 85.906.329/0001-79', createdAt: 200 },
    ];
    assert.deepEqual(cnpjDaConversa({ documento: '' }, msgs), { cnpj: '85906329000179', origem: 'mensagem' });
    assert.deepEqual(cnpjDaConversa({ documento: '11222333000181' }, msgs), { cnpj: '11222333000181', origem: 'contato' });
    assert.equal(cnpjDaConversa(null, [msgs[0]]), null);
  });

  it('lê o CNPJ dos atributos do contato do Chatwoot', () => {
    assert.equal(parseContact({ id: 3, custom_attributes: { cnpj: '85.906.329/0001-79' } })?.documento, '85.906.329/0001-79');
    assert.equal(parseContact({ id: 3, additional_attributes: { company_name: 'X' } })?.documento, '');
  });

  it('contexto: CNPJ nas mensagens já traz a sugestão da Receita, uma caixa só e nada gravado', async () => {
    const cw = fakeCw({
      getConversation: async (id) => ({ id, inboxId: 1, status: 'open', contact: { id: 9, name: 'Cesar', email: 'cesar@cvg.ind.br', phone: '+554736461017', companyName: '' } }),
      listMessages: async () => [{ id: 1, messageType: 0, privada: false, content: 'CNPJ 85.906.329/0001-79', createdAt: 100 }],
    });
    const { api, chamadas } = fakeApi({
      'GET /api/contacts': () => ({ status: 200, body: { data: [{ id: 'ct-9', firstName: 'Cesar', phone: '+554736461017', companyId: null }] } }),
      'GET /api/companies': () => ({ status: 200, body: { data: [] } }),
      'GET /api/cnpj/lookup': () => ({ status: 200, body: { data: { razaoSocial: 'C.V.G.CIA VOLTA GRANDE DE PAPEL', cidade: 'RIO NEGRINHO', uf: 'SC', situacaoCadastral: 'ATIVA' } } }),
    });
    const r = await contexto(7, { ...deps(cw, api), empresaPorCnpj: async () => null });
    const d: any = r.body.data;
    assert.equal(d.empresaSugerida, null, 'sem a caixa duplicada pelo domínio');
    assert.equal(d.buscaAutomatica.origem, 'mensagem');
    assert.equal(d.buscaAutomatica.cnpj, '85.906.329/0001-79');
    assert.equal(d.buscaAutomatica.sugestao.nome, 'C.V.G.CIA VOLTA GRANDE DE PAPEL');
    assert.equal(d.buscaAutomatica.sugestao.dominio, 'cvg.ind.br');
    assert.ok(!chamadas.some((c) => c.method !== 'GET'), 'nada é criado ou vinculado sem confirmar');
  });

  it('contexto: CNPJ que já existe aparece para vincular, com a do ERP primeiro', async () => {
    const cw = fakeCw({ listMessages: async () => [{ id: 1, messageType: 0, privada: false, content: 'cnpj 85906329000179', createdAt: 100 }] });
    const { api, chamadas } = fakeApi({
      'GET /api/contacts': () => ({ status: 200, body: { data: [{ id: 'ct-1', firstName: 'Maria', email: 'maria@acme.com.br', companyId: null }] } }),
      'GET /api/companies': (_b, path) =>
        path.includes('85906329000179')
          ? { status: 200, body: { data: [{ id: 'co-sec', name: 'CVG', cnpj: '85.906.329/0001-79' }, { id: 'co-erp', name: 'CVG ERP', cnpj: '85.906.329/0001-79', customProperties: { gestaoClickClientId: '7' } }] } }
          : { status: 200, body: { data: [] } },
    });
    const r = await contexto(5, deps(cw, api));
    const d: any = r.body.data;
    assert.deepEqual(d.buscaAutomatica.empresas.map((e: any) => e.id), ['co-erp', 'co-sec']);
    assert.equal(d.empresa, null);
    assert.ok(!chamadas.some((c) => c.method !== 'GET'));
  });
});

describe('chatwoot — contexto da conversa', () => {
  it('quem não é agente do Chatwoot não lê a conversa', async () => {
    const { api, chamadas } = fakeApi({});
    const r = await contexto('5', deps(fakeCw(), api, { ...ANA, email: 'intruso@seta.test' }));
    assert.equal(r.status, 403);
    assert.equal(r.body.code, 'CHATWOOT_NAO_AGENTE');
    assert.equal(chamadas.length, 0);
  });

  it('conversa inválida → 400', async () => {
    const { api } = fakeApi({});
    assert.equal((await contexto('abc', deps(fakeCw(), api))).status, 400);
  });

  it('contato novo é criado sozinho e ligado à única empresa que já existe', async () => {
    const { api, chamadas } = fakeApi({
      'GET /api/contacts': () => ({ status: 200, body: { data: [] } }),
      'POST /api/contacts': (b) => ({ status: 201, body: { data: { id: 'ct-1', ...b, companyId: null } } }),
      'GET /api/companies': () => ({ status: 200, body: { data: [{ id: 'co-1', name: 'ACME Ltda', domain: 'acme.com.br' }] } }),
      'PATCH /api/contacts/ct-1': (b) => ({ status: 200, body: { data: { id: 'ct-1', companyId: b.companyId } } }),
      'GET /api/erp/proposals': () => ({ status: 200, body: { data: [{ id: 'p1', code: '4737', title: 'Switches', status: 'RASCUNHO', companyId: 'co-1', totalValue: 1000 }, { id: 'p2', companyId: 'co-9' }] } }),
      'POST /api/timeline': () => ({ status: 201, body: { data: {} } }),
    });
    const r = await contexto(5, deps(fakeCw(), api));
    assert.equal(r.status, 200);
    const d: any = r.body.data;
    assert.equal(d.contatoCriado, true);
    assert.equal(d.contato.id, 'ct-1');
    assert.equal(d.empresa.id, 'co-1');
    assert.deepEqual(d.propostas.map((p: any) => p.id), ['p1'], 'só as propostas da empresa');
    assert.equal(d.propostas[0].valor, 1000);
    const criacao = chamadas.find((c) => c.method === 'POST' && c.path === '/api/contacts');
    assert.deepEqual(criacao?.body, { firstName: 'Maria', lastName: 'Souza', email: 'maria@acme.com.br', phone: '+55 11 98888-7777' });
    assert.ok(chamadas.some((c) => c.method === 'PATCH' && c.body.companyId === 'co-1'));
    assert.match(d.pedidoIa, /ACME/);
  });

  it('empresa que não existe vira sugestão (nada é criado sem confirmar)', async () => {
    const { api, chamadas } = fakeApi({
      'GET /api/contacts': () => ({ status: 200, body: { data: [] } }),
      'POST /api/contacts': (b) => ({ status: 201, body: { data: { id: 'ct-1', ...b, companyId: null } } }),
      'GET /api/companies': () => ({ status: 200, body: { data: [] } }),
      'POST /api/timeline': () => ({ status: 201, body: { data: {} } }),
    });
    const d: any = (await contexto(5, deps(fakeCw(), api))).body.data;
    assert.equal(d.empresa, null);
    assert.deepEqual(d.empresaSugerida, { nome: 'ACME Ltda', dominio: 'acme.com.br' });
    assert.ok(!chamadas.some((c) => c.method === 'POST' && c.path === '/api/companies'));
  });

  it('várias empresas possíveis: o vendedor escolhe (não liga sozinho)', async () => {
    const { api, chamadas } = fakeApi({
      'GET /api/contacts': () => ({ status: 200, body: { data: [] } }),
      'POST /api/contacts': (b) => ({ status: 201, body: { data: { id: 'ct-1', ...b, companyId: null } } }),
      'GET /api/companies': () => ({ status: 200, body: { data: [{ id: 'a', name: 'ACME', domain: null }, { id: 'b', name: 'X', domain: 'acme.com.br' }] } }),
      'POST /api/timeline': () => ({ status: 201, body: { data: {} } }),
    });
    const d: any = (await contexto(5, deps(fakeCw(), api))).body.data;
    assert.equal(d.empresasCandidatas.length, 2);
    assert.ok(!chamadas.some((c) => c.method === 'PATCH'));
  });

  it('contato que já existe (pelo telefone) não é recriado', async () => {
    const { api, chamadas } = fakeApi({
      'GET /api/contacts': (_b, path) =>
        path.includes('maria') ? { status: 200, body: { data: [] } } : { status: 200, body: { data: [{ id: 'ct-9', firstName: 'Maria', email: 'outro@acme.com.br', phone: '11 8888-7777', companyId: 'co-1' }] } },
      'GET /api/companies/co-1': () => ({ status: 200, body: { data: { id: 'co-1', name: 'ACME' } } }),
      'GET /api/erp/proposals': () => ({ status: 200, body: { data: [] } }),
    });
    const d: any = (await contexto(5, deps(fakeCw(), api))).body.data;
    assert.equal(d.contato.id, 'ct-9');
    assert.equal(d.contatoCriado, false);
    assert.equal(d.empresa.name, 'ACME');
    assert.ok(!chamadas.some((c) => c.method === 'POST'));
  });

  it('contatos duplicados no STI-hub: não cria outro', async () => {
    const dup = { email: 'maria@acme.com.br' };
    const { api, chamadas } = fakeApi({
      'GET /api/contacts': () => ({ status: 200, body: { data: [{ id: 'a', ...dup }, { id: 'b', ...dup }] } }),
    });
    const d: any = (await contexto(5, deps(fakeCw(), api))).body.data;
    assert.equal(d.contatosAmbiguos.length, 2);
    assert.ok(!chamadas.some((c) => c.method === 'POST'));
  });
});

describe('chatwoot — empresa e envio', () => {
  it('criar empresa exige confirmação explícita', async () => {
    const { api, chamadas } = fakeApi({});
    const r = await criarEmpresa({ contactId: 'ct-1', nome: 'ACME' }, deps(fakeCw(), api));
    assert.equal(r.status, 428);
    assert.equal(chamadas.length, 0);
  });

  it('criar empresa confirmada cria, liga o contato e anota', async () => {
    const { api, chamadas } = fakeApi({
      'POST /api/companies': (b) => ({ status: 201, body: { data: { id: 'co-2', name: b.name, domain: b.domain } } }),
      'PATCH /api/contacts/ct-1': () => ({ status: 200, body: { data: {} } }),
      'POST /api/timeline': () => ({ status: 201, body: { data: {} } }),
    });
    const r = await criarEmpresa({ contactId: 'ct-1', nome: 'ACME', dominio: 'acme.com.br', confirmado: true }, deps(fakeCw(), api));
    assert.equal(r.status, 201);
    assert.deepEqual(chamadas.map((c) => `${c.method} ${c.path}`), ['POST /api/companies', 'PATCH /api/contacts/ct-1', 'POST /api/timeline']);
  });

  it('buscar por CNPJ: acha a empresa pelo CNPJ exato, com a ligada ao ERP primeiro', async () => {
    const { api, chamadas } = fakeApi({
      'GET /api/companies': () => ({
        status: 200,
        body: {
          data: [
            { id: 'co-sec', name: 'Acme (HubSpot)', cnpj: '11.222.333/0001-81' },
            { id: 'co-outra', name: 'Outra', cnpj: '11.222.333/0001-99' },
            { id: 'co-erp', name: 'ACME LTDA', cnpj: '11.222.333/0001-81', customProperties: { gestaoClickClientId: '123' } },
          ],
        },
      }),
    });
    const r = await buscarEmpresa('11.222.333/0001-81', deps(fakeCw(), api));
    assert.equal(r.status, 200);
    const d = (r.body as any).data;
    assert.deepEqual(d.empresas.map((e: any) => e.id), ['co-erp', 'co-sec']);
    assert.equal(d.empresas[0].base, 'PRINCIPAL');
    assert.equal(d.sugestao, null);
    assert.match(chamadas[0].path, /search=11222333000181/);
    assert.ok(!chamadas.some((c) => c.path.startsWith('/api/cnpj')));
  });

  it('buscar por CNPJ que não existe: traz a sugestão da Receita para criar', async () => {
    const { api } = fakeApi({
      'GET /api/companies': () => ({ status: 200, body: { data: [] } }),
      'GET /api/cnpj/lookup': () => ({ status: 200, body: { data: { razaoSocial: 'ACME COMERCIO LTDA', nomeFantasia: 'Acme', cidade: 'Teresina', uf: 'PI', situacaoCadastral: 'ATIVA' } } }),
    });
    const r = await buscarEmpresa('11222333000181', { ...deps(fakeCw(), api), empresaPorCnpj: async () => null });
    const d = (r.body as any).data;
    assert.equal(d.empresas.length, 0);
    assert.deepEqual(d.sugestao, { nome: 'Acme', razaoSocial: 'ACME COMERCIO LTDA', cnpj: '11.222.333/0001-81', cidade: 'Teresina', uf: 'PI', situacao: 'ATIVA' });
  });

  it('buscar por CNPJ fora da carteira: não sugere criar nem mostra o nome', async () => {
    const { api, chamadas } = fakeApi({ 'GET /api/companies': () => ({ status: 200, body: { data: [] } }) });
    const r = await buscarEmpresa('11222333000181', { ...deps(fakeCw(), api), empresaPorCnpj: async () => ({ id: 'co-z' }) });
    const d = (r.body as any).data;
    assert.equal(d.foraDaCarteira, true);
    assert.equal(d.sugestao, null);
    assert.ok(!JSON.stringify(d).includes('co-z'));
    assert.ok(!chamadas.some((c) => c.path.startsWith('/api/cnpj')));
  });

  it('buscar: CNPJ com dígito errado e termo curto são recusados sem chamar nada', async () => {
    const { api, chamadas } = fakeApi({});
    assert.equal((await buscarEmpresa('11.222.333/0001-82', deps(fakeCw(), api))).status, 400);
    assert.equal((await buscarEmpresa('ac', deps(fakeCw(), api))).status, 400);
    assert.equal(chamadas.length, 0);
  });

  it('buscar por nome devolve as empresas que o roteador mostra', async () => {
    const { api } = fakeApi({ 'GET /api/companies': () => ({ status: 200, body: { data: [{ id: 'co-1', name: 'ACME', city: 'Recife', state: 'PE' }] } }) });
    const r = await buscarEmpresa('acme', deps(fakeCw(), api));
    const d = (r.body as any).data;
    assert.equal(d.cnpj, null);
    assert.deepEqual(d.empresas[0], { id: 'co-1', name: 'ACME', domain: null, cnpj: null, base: 'SECUNDARIA', cidade: 'Recife', uf: 'PE' });
  });

  it('criar com CNPJ grava o CNPJ formatado e recusa duplicata da base inteira', async () => {
    const { api, chamadas } = fakeApi({
      'POST /api/companies': (b) => ({ status: 201, body: { data: { id: 'co-3', ...b } } }),
      'PATCH /api/contacts/ct-1': () => ({ status: 200, body: { data: {} } }),
      'POST /api/timeline': () => ({ status: 201, body: { data: {} } }),
    });
    const corpo = { contactId: 'ct-1', nome: 'Acme', cnpj: '11222333000181', cidade: 'Teresina', uf: 'pi', confirmado: true };
    const dup = await criarEmpresa(corpo, { ...deps(fakeCw(), api), empresaPorCnpj: async () => ({ id: 'co-z' }) });
    assert.equal(dup.status, 409);
    assert.equal(chamadas.length, 0);
    const r = await criarEmpresa(corpo, { ...deps(fakeCw(), api), empresaPorCnpj: async () => null });
    assert.equal(r.status, 201);
    assert.deepEqual(chamadas[0].body, { name: 'Acme', domain: null, cnpj: '11.222.333/0001-81', city: 'Teresina', state: 'PI' });
    assert.equal((await criarEmpresa({ ...corpo, cnpj: '123' }, deps(fakeCw(), api))).status, 400);
  });

  it('vincular empresa liga o contato e anota na linha do tempo', async () => {
    const { api, chamadas } = fakeApi({
      'PATCH /api/contacts/ct-1': () => ({ status: 200, body: { data: {} } }),
      'POST /api/timeline': () => ({ status: 201, body: { data: {} } }),
    });
    const r = await vincularEmpresa({ contactId: 'ct-1', companyId: 'co-1' }, deps(fakeCw(), api));
    assert.equal(r.status, 200);
    assert.deepEqual(chamadas.map((c) => `${c.method} ${c.path}`), ['PATCH /api/contacts/ct-1', 'POST /api/timeline']);
  });

  it('vincular empresa repassa a recusa do roteador (carteira)', async () => {
    const { api } = fakeApi({ 'PATCH /api/contacts/ct-1': () => ({ status: 404, body: { error: 'Registro não encontrado.' } }) });
    const r = await vincularEmpresa({ contactId: 'ct-1', companyId: 'co-x' }, deps(fakeCw(), api));
    assert.equal(r.status, 404);
  });

  it('enviar: gera o link do cliente pelo roteador, posta na conversa e anota no negócio', async () => {
    const cw = fakeCw();
    const { api, chamadas } = fakeApi({
      'GET /api/erp/proposals/p1': () => ({ status: 200, body: { data: { id: 'p1', code: '4737', title: 'Switches', status: 'RASCUNHO', dealId: 'd1', companyId: 'co-1', contactId: 'ct-1' } } }),
      'POST /api/erp/proposals/p1/public-link': () => ({ status: 200, body: { data: { shortUrl: 'https://sti-hub.setatelecom.com.br/p/abcdefghij', url: 'https://x/proposta/p1?t=tok', proposalStatus: 'ENVIADA' } } }),
      'POST /api/timeline': () => ({ status: 201, body: { data: {} } }),
    });
    const r = await enviarProposta({ conversationId: 5, proposalId: 'p1' }, deps(cw, api));
    assert.equal(r.status, 200);
    assert.equal((r.body.data as any).proposalStatus, 'ENVIADA');
    assert.equal(cw.enviadas.length, 1);
    assert.match(cw.enviadas[0].content, /\/p\/abcdefghij/);
    assert.doesNotMatch(cw.enviadas[0].content, /\?t=tok/, 'prefere o link curto');
    const n = chamadas.find((c) => c.path === '/api/timeline');
    assert.equal(n?.body.dealId, 'd1');
    assert.doesNotMatch(JSON.stringify(n?.body), /abcdefghij|tok/, 'a timeline não guarda o link');
  });

  it('enviar: sem alçada para o link, nada vai ao Chatwoot', async () => {
    const cw = fakeCw();
    const { api } = fakeApi({
      'GET /api/erp/proposals/p1': () => ({ status: 200, body: { data: { id: 'p1' } } }),
      'POST /api/erp/proposals/p1/public-link': () => ({ status: 403, body: { error: 'Seu perfil não tem permissão.', code: 'PROPOSAL_LINK_FORBIDDEN' } }),
    });
    const r = await enviarProposta({ conversationId: 5, proposalId: 'p1' }, deps(cw, api));
    assert.equal(r.status, 403);
    assert.equal(r.body.code, 'PROPOSAL_LINK_FORBIDDEN');
    assert.equal(cw.enviadas.length, 0);
  });

  it('enviar: sem módulo ERP → 403', async () => {
    const { api } = fakeApi({});
    const r = await enviarProposta({ conversationId: 5, proposalId: 'p1' }, deps(fakeCw(), api, { ...ANA, moduleAccess: { crm: true, erp: false } }));
    assert.equal(r.status, 403);
  });
});

describe('chatwoot — travas de rota e moldura', () => {
  it('lista fixa de rotas internas', () => {
    assert.ok(isAllowedChatwootRoute('POST', '/api/erp/proposals/p1/public-link'));
    assert.ok(isAllowedChatwootRoute('GET', '/api/contacts?search=x'));
    assert.ok(isAllowedChatwootRoute('GET', '/api/cnpj/lookup?cnpj=11222333000181'));
    assert.ok(!isAllowedChatwootRoute('POST', '/api/cnpj/lookup'));
    assert.ok(!isAllowedChatwootRoute('DELETE', '/api/contacts/1'));
    assert.ok(!isAllowedChatwootRoute('POST', '/api/erp/proposals/p1/approve'));
    assert.ok(!isAllowedChatwootRoute('GET', '/api/contacts/../iam/users'));
    assert.ok(!isAllowedChatwootRoute('POST', '/api/data-health/merge'));
  });

  it('só a casca /chatwoot é pública; a API não', () => {
    assert.equal(isPublicStiHubPath('/chatwoot', 'GET'), true);
    assert.equal(isPublicStiHubPath('/chatwoot/', 'GET'), true);
    assert.equal(isPublicStiHubPath('/chatwoot', 'POST'), false);
    assert.equal(isPublicStiHubPath('/chatwoot/x', 'GET'), false);
    assert.equal(isPublicStiHubPath('/api/chatwoot/contexto', 'GET'), false);
  });

  it('/chatwoot pode ser emoldurado só pelo Chatwoot; o resto continua SAMEORIGIN', () => {
    const antes = process.env.CHATWOOT_BASE_URL;
    process.env.CHATWOOT_BASE_URL = 'https://wapp.setatelecom.com.br';
    try {
      const painel = applyBaseSecurityHeaders(NextResponse.next(), 't', '/chatwoot');
      assert.equal(painel.headers.get('X-Frame-Options'), null);
      assert.equal(painel.headers.get('Content-Security-Policy'), "frame-ancestors 'self' https://wapp.setatelecom.com.br");
      const outra = applyBaseSecurityHeaders(NextResponse.next(), 't', '/');
      assert.equal(outra.headers.get('X-Frame-Options'), 'SAMEORIGIN');
      assert.equal(outra.headers.get('Content-Security-Policy'), null);
    } finally {
      if (antes === undefined) delete process.env.CHATWOOT_BASE_URL;
      else process.env.CHATWOOT_BASE_URL = antes;
    }
  });
});

describe('chatwoot — origem do POST', () => {
  it('aceita a origem pública do STI-hub atrás do proxy e recusa as outras', () => {
    const env = { STI_HUB_PUBLIC_ORIGIN: 'https://sti-hub.setatelecom.com.br/' };
    assert.equal(origemPermitida('https://sti-hub.setatelecom.com.br', 'http://0.0.0.0:8080', env), true);
    assert.equal(origemPermitida('http://0.0.0.0:8080', 'http://0.0.0.0:8080', env), true);
    assert.equal(origemPermitida('https://wapp.setatelecom.com.br', 'http://0.0.0.0:8080', env), false);
    assert.equal(origemPermitida(null, 'http://0.0.0.0:8080', env), false);
    assert.equal(origemPermitida('https://sti-hub.setatelecom.com.br', 'http://0.0.0.0:8080', {}), false);
  });
});

describe('chatwoot — abrir o rascunho', () => {
  it('link "Editar" abre a proposta na tela de Orçamentos', () => {
    const href = buildEditProposalHref('prop-123')!;
    assert.equal(href, '/?tela=ERP_PROPOSALS&acao=editar&proposta=prop-123');
    assert.equal(isInternalFlowHref(href), true);
    assert.deepEqual(proposalFlowNavigation(href.slice(1)), { section: 'ORCAMENTOS', target: { type: 'PROPOSAL', id: 'prop-123', query: 'editar' } });
    assert.equal(buildEditProposalHref('../x'), null);
    assert.equal(isInternalFlowHref('/?tela=ERP_PROPOSALS&acao=editar&proposta=p1&foco=validade'), false);
    assert.equal(isInternalFlowHref('/?tela=ERP_PROPOSALS&acao=editar&id=p1'), false);
  });

  it('iframe do Chatwoot em outra página do STI-hub vai para /chatwoot', () => {
    const cw = 'https://wapp.setatelecom.com.br';
    const h = (o: Record<string, string>) => new Headers(o);
    const iframe = h({ 'sec-fetch-dest': 'iframe', 'sec-fetch-site': 'same-site' });
    assert.equal(chatwootIframeRedirectPath('GET', '/', '', iframe, cw), '/chatwoot');
    assert.equal(chatwootIframeRedirectPath('GET', '/login', '?next=%2F', iframe, cw), '/chatwoot?next=%2F');
    assert.equal(chatwootIframeRedirectPath('GET', '/chatwoot', '', iframe, cw), null);
    assert.equal(chatwootIframeRedirectPath('GET', '/api/chatwoot/contexto', '', iframe, cw), null);
    assert.equal(chatwootIframeRedirectPath('GET', '/_next/static/x.js', '', iframe, cw), null);
    assert.equal(chatwootIframeRedirectPath('GET', '/logo.png', '', iframe, cw), null);
    assert.equal(chatwootIframeRedirectPath('POST', '/', '', iframe, cw), null);
    assert.equal(chatwootIframeRedirectPath('GET', '/', '', h({ 'sec-fetch-dest': 'iframe', 'sec-fetch-site': 'same-origin' }), cw), null);
    assert.equal(chatwootIframeRedirectPath('GET', '/', '', h({ 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' }), cw), null);
    assert.equal(chatwootIframeRedirectPath('GET', '/', '', iframe, null), null);
  });
});

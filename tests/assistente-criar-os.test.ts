// ============================================================================
// STI-hub — Assistente: criar ordem de serviço com cartão (sem modelo, sem gravar
// antes do Confirmar). Cobre o caso Arklok (25/11/2026): "Gere uma OS da arklok
// no período X a Y no valor de 256,00" não pode virar busca geral, e "não é
// arlok e sim arklok" retoma a intenção de criar.
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { LlmError, type LlmClient } from '../src/modules/assistente/omniroute-client';
import { getTool, type ApiCaller, type ApiCallRequest, type AssistenteUser } from '../src/modules/assistente/tools';
import { handleChat, handleExecute, type AssistenteDeps, type AssistenteAuditEntry } from '../src/modules/assistente/service';
import { readAssistenteConfig } from '../src/modules/assistente/config';
import {
  correcaoNomeCliente, extrairPedidoOs, pedidoNovaOs, resolverPedidoOs,
} from '../src/modules/assistente/fluxo-os';
import { rotearPergunta } from '../src/modules/assistente/roteador';

const AGORA = Date.parse('2026-11-25T15:55:00-03:00');
const ALL: AssistenteUser = { uid: 'usr-ana', email: 'ana@seta.test', name: 'Ana', roleId: 'SUPER_ADMIN', moduleAccess: { crm: true, erp: true, chamados: true } };
const CRM_ONLY: AssistenteUser = { ...ALL, uid: 'usr-bia', moduleAccess: { crm: true, erp: false, chamados: false } };

const ARKLOK = { id: 'co-ark', name: 'ARKLOK - EQUIPAMENTOS DE INFORMATICA LTDA', tradeName: 'ARKLOK', cnpj: '00.111.222/0001-33' };
const ALFA = { id: 'co1', name: 'Alfa Ltda', cnpj: '11.222.333/0001-81' };
const PEDIDO_ARKLOK = 'Gere uma ordem de serviço da arklok de 11/11/2026 a 10/12/2026 no valor de 256,00';
const PEDIDO_ARKLOK_RS = 'Gere uma ordem de serviço para arklok no periodo de 11/11/2026 a 10/12/2026 no valor de R$256,00';

function fakeApi(over: Record<string, (r: ApiCallRequest) => { status: number; body: any }> = {}) {
  const calls: ApiCallRequest[] = [];
  const routes: Record<string, (r: ApiCallRequest) => { status: number; body: any }> = {
    'GET /api/companies': () => ({ status: 200, body: { data: [ARKLOK, ALFA] } }),
    'GET /api/erp/overview': () => ({ status: 200, body: { data: { serviceOrders: [{ id: 'os-old', code: '1523', companyName: ARKLOK.name }] } } }),
    'POST /api/erp/service-orders': (r) => ({ status: 200, body: { data: r.body } }),
    'GET /api/erp/proposals': () => ({ status: 200, body: { data: [] } }),
    'GET /api/erp/contracts': () => ({ status: 200, body: { data: [] } }),
    'GET /api/erp/invoices': () => ({ status: 200, body: { data: [] } }),
    'GET /api/erp/fiscal-documents': () => ({ status: 200, body: { data: [] } }),
    'GET /api/tickets': () => ({ status: 200, body: { data: [] } }),
    'GET /api/contacts': () => ({ status: 200, body: { data: [] } }),
    'GET /api/erp/catalog': () => ({ status: 200, body: { data: [] } }),
    ...over,
  };
  const api: ApiCaller = async (r) => {
    calls.push(r);
    const h = routes[`${r.method} ${r.path.split('?')[0]}`];
    return h ? h(r) : { status: 404, body: { error: 'nao encontrado' } };
  };
  return { api, calls };
}

function llmTimeout(): LlmClient & { calls: number } {
  const o = {
    calls: 0,
    async complete() {
      o.calls += 1;
      throw new LlmError('LLM_TIMEOUT', 'O provedor de IA demorou demais para responder.');
    },
  };
  return o as any;
}

function deps(over: Partial<AssistenteDeps> = {}): AssistenteDeps & { audits: AssistenteAuditEntry[] } {
  const audits: AssistenteAuditEntry[] = [];
  const nonces = new Set<string>();
  return {
    llm: llmTimeout(),
    api: fakeApi().api,
    user: ALL,
    secret: 'segredo-de-teste-criar-os-0123456789abcdef',
    sid: 's-os',
    now: () => AGORA,
    async rateLimit() {
      return true;
    },
    async consumeNonce(n: string) {
      if (nonces.has(n)) return false;
      nonces.add(n);
      return true;
    },
    async audit(e: AssistenteAuditEntry) {
      audits.push(e);
    },
    audits,
    ...over,
  } as AssistenteDeps & { audits: AssistenteAuditEntry[] };
}

describe('assistente — intenção de criar OS (determinística)', () => {
  it('reconhece pedidos de gerar/abrir OS e rejeita consulta ou OS já numerada', () => {
    assert.equal(pedidoNovaOs(PEDIDO_ARKLOK), true);
    assert.equal(pedidoNovaOs(PEDIDO_ARKLOK_RS), true);
    assert.equal(pedidoNovaOs('Gere uma ordem de serviço da arklok'), true);
    assert.equal(pedidoNovaOs('abra uma OS para a Alfa trocar a fonte'), true);
    assert.equal(pedidoNovaOs('crie uma nova OS para a Arklok'), true);
    assert.equal(pedidoNovaOs('liste as ordens de serviço da arklok'), false);
    assert.equal(pedidoNovaOs('quais as OS da arklok'), false);
    assert.equal(pedidoNovaOs('ordem de serviço 55'), false);
    assert.equal(pedidoNovaOs('status da OS 1523'), false);
    assert.equal(pedidoNovaOs('gere uma proposta para a arklok'), false);
  });

  it('extrai cliente, período de medição e valor no formato brasileiro', () => {
    const a = extrairPedidoOs(PEDIDO_ARKLOK, AGORA);
    assert.equal(a.cliente?.toLowerCase(), 'arklok');
    assert.equal(a.periodo_de, '2026-11-11');
    assert.equal(a.periodo_ate, '2026-12-10');
    assert.equal(a.valor, 256);
    const b = extrairPedidoOs(PEDIDO_ARKLOK_RS, AGORA);
    assert.equal(b.cliente?.toLowerCase(), 'arklok');
    assert.equal(b.periodo_de, '2026-11-11');
    assert.equal(b.periodo_ate, '2026-12-10');
    assert.equal(b.valor, 256);
    const c = extrairPedidoOs('abra uma OS para a Alfa trocar a fonte', AGORA);
    assert.match(c.cliente || '', /Alfa/i);
    assert.match(c.descricao || '', /trocar a fonte/i);
  });

  it('correção de nome retoma o pedido original (período e valor intactos)', () => {
    assert.equal(correcaoNomeCliente('não é arlok e sim arklok'), 'arklok');
    assert.equal(correcaoNomeCliente('nao e arlok, e arklok'), 'arklok');
    assert.equal(correcaoNomeCliente('o correto é Arklok'), 'arklok');
    const r = resolverPedidoOs(
      [
        { papel: 'usuario', texto: PEDIDO_ARKLOK },
        { papel: 'assistente', texto: 'Não encontrei "arlok" em orçamentos, contratos, faturas, notas, OS...' },
        { papel: 'usuario', texto: 'não é arlok e sim arklok' },
      ],
      AGORA,
    );
    assert.ok(r);
    assert.equal(r!.cliente, 'arklok');
    assert.equal(r!.periodo_de, '2026-11-11');
    assert.equal(r!.periodo_ate, '2026-12-10');
    assert.equal(r!.valor, 256);
  });

  it('o roteador de consulta não transforma "gere uma OS" em busca', () => {
    assert.equal(rotearPergunta(PEDIDO_ARKLOK, { agora: AGORA }), null);
    assert.equal(rotearPergunta(PEDIDO_ARKLOK_RS, { agora: AGORA }), null);
  });
});

describe('assistente — cartão de criar OS, sem gravar antes do Confirmar', () => {
  it('"Gere uma OS da arklok ... R$256,00" => cartão abrir_os, só GET de cliente, sem modelo', async () => {
    const { api, calls } = fakeApi();
    const m = llmTimeout();
    const d = deps({ api, llm: m });
    const r = await handleChat({ mensagens: [{ papel: 'usuario', texto: PEDIDO_ARKLOK }] }, d);
    assert.equal(m.calls, 0, 'não deve ir ao provedor de IA');
    assert.equal(r.status, 200);
    assert.equal(r.body.tipo, 'proposta', JSON.stringify(r.body).slice(0, 400));
    const prop = r.body.proposta as any;
    assert.equal(prop.ferramenta, 'abrir_os');
    assert.equal(prop.acao, 'gravacao');
    assert.ok(prop.token);
    assert.match(prop.linhas.join('\n'), /ARKLOK/i);
    assert.match(prop.linhas.join('\n'), /11\/11\/2026/);
    assert.match(prop.linhas.join('\n'), /10\/12\/2026/);
    assert.match(prop.linhas.join('\n'), /256,00/);
    assert.ok(calls.every((c) => c.method === 'GET'), 'nada gravado no chat');
    assert.ok(calls.some((c) => c.path.startsWith('/api/companies')));
    assert.ok(!calls.some((c) => c.path.includes('/service-orders') && c.method === 'POST'));
    assert.ok(!calls.some((c) => c.path.startsWith('/api/erp/proposals') || c.path.startsWith('/api/erp/invoices')));
    assert.equal(d.audits.length, 0);
  });

  it('correção "não é arlok e sim arklok" retoma criar OS (não vira busca geral)', async () => {
    const { api, calls } = fakeApi();
    const m = llmTimeout();
    const d = deps({ api, llm: m });
    const r = await handleChat(
      {
        mensagens: [
          { papel: 'usuario', texto: PEDIDO_ARKLOK },
          { papel: 'assistente', texto: 'Não encontrei "arlok" em orçamentos, contratos, faturas, notas, OS, chamados, clientes, fornecedores e produtos.' },
          { papel: 'usuario', texto: 'não é arlok e sim arklok' },
        ],
      },
      d,
    );
    assert.equal(m.calls, 0);
    assert.equal(r.body.tipo, 'proposta', JSON.stringify(r.body).slice(0, 400));
    const prop = r.body.proposta as any;
    assert.equal(prop.ferramenta, 'abrir_os');
    assert.match(prop.linhas.join('\n'), /ARKLOK/i);
    assert.match(prop.linhas.join('\n'), /11\/11\/2026/);
    assert.match(prop.linhas.join('\n'), /256,00/);
    assert.ok(calls.every((c) => c.method === 'GET'));
    assert.ok(!JSON.stringify(r.body).toLowerCase().includes('38 registros'));
  });

  it('Confirmar grava uma vez com período e valor; Cancelar não grava', async () => {
    const { api, calls } = fakeApi();
    const d = deps({ api });
    const r = await handleChat({ mensagens: [{ papel: 'usuario', texto: PEDIDO_ARKLOK_RS }] }, d);
    const token = (r.body.proposta as any).token as string;
    assert.ok(token);
    const cancel = await handleExecute({ token, confirmar: false }, d);
    assert.equal(cancel.body.cancelado, true);
    assert.ok(!calls.some((c) => c.method === 'POST'));
    const ok = await handleExecute({ token, confirmar: true }, d);
    assert.equal(ok.body.ok, true);
    const posts = calls.filter((c) => c.method === 'POST');
    assert.equal(posts.length, 1);
    assert.equal(posts[0].path, '/api/erp/service-orders');
    assert.equal(posts[0].body?.companyId, 'co-ark');
    assert.equal(posts[0].body?.measurementPeriodStart, '11/11/2026');
    assert.equal(posts[0].body?.measurementPeriodEnd, '10/12/2026');
    assert.equal(posts[0].body?.totalAmount, 256);
    assert.equal(posts[0].body?.status, 'Em aberto');
    assert.notEqual(posts[0].body?.id, 'os-old');
    assert.equal((await handleExecute({ token, confirmar: true }, d)).status, 409);
    assert.equal(d.audits.length, 1);
    assert.equal(d.audits[0].tipo, 'gravacao');
    assert.equal(d.audits[0].ok, true);
  });

  it('sem ERP: recusa em texto, sem chamar rota nem o modelo', async () => {
    const { api, calls } = fakeApi();
    const m = llmTimeout();
    const r = await handleChat({ mensagens: [{ papel: 'usuario', texto: PEDIDO_ARKLOK }] }, deps({ api, llm: m, user: CRM_ONLY }));
    assert.equal(m.calls, 0);
    assert.equal(r.body.tipo, 'texto');
    assert.match(String(r.body.texto), /não tem acesso ao módulo ERP/i);
    assert.equal(calls.length, 0);
  });

  it('listar OS do cliente continua sendo consulta, não criação', async () => {
    const { api } = fakeApi();
    const m = llmTimeout();
    const r = await handleChat({ mensagens: [{ papel: 'usuario', texto: 'liste as ordens de serviço da arklok' }] }, deps({ api, llm: m }));
    assert.notEqual((r.body as any).proposta?.ferramenta, 'abrir_os');
    assert.notEqual(r.body.tipo, 'proposta');
  });

  it('timeout padrão do provedor subiu para 45s (ainda cabe no orçamento de 80s / rota 90s)', () => {
    const c = readAssistenteConfig({ OMNIROUTE_BASE_URL: 'https://x.test/v1', OMNIROUTE_API_KEY: 'k' } as NodeJS.ProcessEnv)!;
    assert.equal(c.timeoutMs, 45_000);
    assert.equal(c.totalBudgetMs, 80_000);
  });

  it('abrir_os aceita período/valor no schema e recusa campo desconhecido', () => {
    const t = getTool('abrir_os')!;
    assert.equal(t.schema.safeParse({ cliente: 'Arklok', periodo_de: '2026-11-11', periodo_ate: '2026-12-10', valor: 256 }).success, true);
    assert.equal(t.schema.safeParse({ cliente: 'Arklok', busca_geral: true }).success, false);
  });
});

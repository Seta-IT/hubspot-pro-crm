// ============================================================================
// STI-hub — Assistente: antes do rascunho, confirmar frete, prazo de entrega e prazo do
// contrato (pedido do Marcéllo, 16/12/2026: "solicitar confirmação de pontos como tempo de
// contrato caso não tenha, valor do frete e prazo de entrega").
// Vale para o fluxo guiado (itens do cadastro) e para o caminho do modelo (itens livres).
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getTool, type ApiCaller, type ApiCallRequest, type AssistenteUser } from '../src/modules/assistente/tools';
import { handleChat, handleExecute, type AssistenteDeps } from '../src/modules/assistente/service';
import { completarEntregaDaConversa, lerResposta, pendentesEntrega } from '../src/modules/assistente/fluxo-proposta';
import { perguntaEntrega, pontosDaPerguntaEntrega } from '../src/modules/assistente/proposta-tipo';
import type { LlmClient } from '../src/modules/assistente/omniroute-client';

const AGORA = Date.parse('2026-12-16T20:00:00-03:00');
const USER: AssistenteUser = { uid: 'usr-ana', email: 'ana@seta.test', name: 'Ana', roleId: 'SUPER_ADMIN', moduleAccess: { crm: true, erp: true, chamados: true } };
const EMPRESA = { id: 'co1', name: 'Alfa Ltda', cnpj: '11222333000181' };

function fakeApi() {
  const calls: ApiCallRequest[] = [];
  const api: ApiCaller = async (r) => {
    calls.push(r);
    const k = `${r.method} ${r.path.split('?')[0]}`;
    if (k === 'GET /api/companies') return { status: 200, body: { data: [EMPRESA] } };
    if (k === 'GET /api/erp/catalog') return { status: 200, body: { data: [] } };
    if (k === 'POST /api/erp/proposals') return { status: 201, body: { data: { id: 'prop-n1', code: '4900', ...(r.body as any) } } };
    return { status: 404, body: { error: 'nao encontrado' } };
  };
  return { api, calls };
}

/** Modelo que sempre monta o mesmo rascunho (esquece frete e prazo de entrega). */
function llm(args: any): LlmClient & { calls: number } {
  const o = { calls: 0, async complete() { o.calls += 1; return { text: '', toolCalls: [{ name: 'criar_rascunho_proposta', args }], model: 't' }; } };
  return o as any;
}

function deps(api: ApiCaller, l: LlmClient): AssistenteDeps {
  const nonces = new Set<string>();
  return {
    llm: l, api, user: USER, secret: 'segredo-de-teste-confirma-entrega-0123456789', sid: 's1', now: () => AGORA,
    async rateLimit() { return true; },
    async consumeNonce(n: string) { if (nonces.has(n)) return false; nonces.add(n); return true; },
    async audit() {},
  } as AssistenteDeps;
}

type M = { papel: 'usuario' | 'assistente'; texto: string };
const u = (texto: string): M => ({ papel: 'usuario', texto });
const a = (texto: string): M => ({ papel: 'assistente', texto });

const PEDIDO_VENDA = 'gere uma proposta de venda para a Alfa de 2 servidores Dell R740 a R$ 30.000,00 cada';
const ARGS_VENDA = { cliente: 'Alfa', tipo_proposta: 'produtos', itens: [{ descricao: 'Servidor Dell R740', quantidade: 2, valor_unitario: 30000 }] };

describe('assistente — confirma frete e prazo de entrega antes do rascunho (caminho do modelo)', () => {
  it('produtos sem frete nem prazo: pergunta os dois, sem cartão e sem gravar', async () => {
    const { api, calls } = fakeApi();
    const r = await handleChat({ mensagens: [u(PEDIDO_VENDA)] }, deps(api, llm(ARGS_VENDA)));
    assert.equal(r.body.tipo, 'texto', JSON.stringify(r.body));
    assert.equal(r.body.texto, perguntaEntrega(['frete', 'prazo']));
    assert.match(String(r.body.texto), /1\. Valor do frete/);
    assert.match(String(r.body.texto), /2\. Prazo de entrega/);
    assert.ok(!calls.some((c) => c.method === 'POST'));
  });

  it('"ok" mantém o padrão mesmo que o modelo esqueça os campos: cartão com frete a definir e entrega conforme disponibilidade', async () => {
    const { api, calls } = fakeApi();
    const d = deps(api, llm(ARGS_VENDA));
    const r = await handleChat({ mensagens: [u(PEDIDO_VENDA), a(perguntaEntrega(['frete', 'prazo'])), u('ok')] }, d);
    assert.equal(r.body.tipo, 'proposta', JSON.stringify(r.body));
    const linhas = (r.body.proposta as any).linhas as string[];
    assert.ok(linhas.includes('Frete: a definir (confirmado)'), linhas.join('\n'));
    assert.ok(linhas.includes('Prazo de entrega: conforme disponibilidade (confirmado)'));
    const ex = await handleExecute({ token: (r.body.proposta as any).token, confirmar: true }, d);
    assert.equal(ex.body.ok, true);
    const body = calls.find((c) => c.method === 'POST')!.body as any;
    assert.equal(body.shippingCost, 0);
    assert.equal(body.deliveryLeadTime, undefined, 'padrão do sistema, sem texto inventado');
  });

  it('resposta com valores ("frete 150 e 10 dias úteis") preenche o cartão e grava', async () => {
    const { api, calls } = fakeApi();
    const d = deps(api, llm(ARGS_VENDA));
    const r = await handleChat({ mensagens: [u(PEDIDO_VENDA), a(perguntaEntrega(['frete', 'prazo'])), u('frete 150 e 10 dias úteis')] }, d);
    assert.equal(r.body.tipo, 'proposta', JSON.stringify(r.body));
    const linhas = (r.body.proposta as any).linhas as string[];
    assert.ok(linhas.some((l) => /^Frete: R\$\s?150,00$/.test(l)), linhas.join('\n'));
    assert.ok(linhas.includes('Prazo de entrega: 10 dias úteis após o aceite'));
    await handleExecute({ token: (r.body.proposta as any).token, confirmar: true }, d);
    const body = calls.find((c) => c.method === 'POST')!.body as any;
    assert.equal(body.shippingCost, 150);
    assert.equal(body.deliveryLeadTime, '10 dias úteis após o aceite');
  });

  it('modelo já trouxe o frete: pergunta só o prazo de entrega', async () => {
    const { api } = fakeApi();
    const r = await handleChat({ mensagens: [u(`${PEDIDO_VENDA}, frete incluso`)] }, deps(api, llm({ ...ARGS_VENDA, frete_incluso: true })));
    assert.equal(r.body.texto, perguntaEntrega(['prazo']));
    assert.match(String(r.body.texto), /confirme o prazo de entrega/);
  });

  it('locação sem prazo do contrato: pede os meses junto com frete e prazo de entrega', async () => {
    const { api } = fakeApi();
    const args = { cliente: 'Alfa', tipo_proposta: 'locacao', itens: [{ descricao: 'Notebook', quantidade: 3, valor_unitario: 250 }] };
    const r = await handleChat({ mensagens: [u('proposta de locação de 3 notebooks para a Alfa a 250 por mês')] }, deps(api, llm(args)));
    assert.equal(r.body.tipo, 'texto');
    assert.match(String(r.body.texto), /Ainda falta: o prazo do contrato em meses, o valor do frete .*, o prazo de entrega/);
  });

  it('serviços não perguntam frete nem prazo de entrega', async () => {
    const { api } = fakeApi();
    const args = { cliente: 'Alfa', tipo_proposta: 'servico_pontual', itens: [{ descricao: 'Configuração de firewall', quantidade: 1, valor_unitario: 2500 }] };
    const r = await handleChat({ mensagens: [u('proposta de serviço pontual de configuração de firewall para a Alfa, 2.500')] }, deps(api, llm(args)));
    assert.equal(r.body.tipo, 'proposta', JSON.stringify(r.body));
    assert.ok(!((r.body.proposta as any).linhas as string[]).some((l) => /Frete|Prazo de entrega/.test(l)));
  });

  it('frete_a_definir não sobrevive a um frete com valor nem a outro tipo', () => {
    const coagir = getTool('criar_rascunho_proposta')!.coagir!;
    assert.equal(coagir({ ...ARGS_VENDA, frete: 100, frete_a_definir: true }).frete_a_definir, undefined);
    assert.equal(coagir({ ...ARGS_VENDA, tipo_proposta: 'servico_mensal', prazo_meses: 12, frete_a_definir: true, prazo_entrega_padrao: true }).frete_a_definir, undefined);
    assert.equal(coagir({ ...ARGS_VENDA, prazo_entrega: '5 dias', prazo_entrega_padrao: true }).prazo_entrega_padrao, undefined);
  });
});

describe('assistente — leitura das respostas de frete e prazo', () => {
  it('pontosDaPerguntaEntrega reconhece a pergunta e a ordem', () => {
    assert.deepEqual(pontosDaPerguntaEntrega(perguntaEntrega(['frete', 'prazo'])), ['frete', 'prazo']);
    assert.deepEqual(pontosDaPerguntaEntrega(perguntaEntrega(['prazo'])), ['prazo']);
    assert.deepEqual(pontosDaPerguntaEntrega(`Anotei: pix.\n${perguntaEntrega(['frete'])}`), ['frete']);
    assert.equal(pontosDaPerguntaEntrega('Qual o prazo de entrega?'), null);
  });

  it('com uma pergunta só, o número solto é desse campo; "a combinar" e "a definir" confirmam o padrão', () => {
    assert.equal(lerResposta('150', { pergunta: ['frete'], etapa: 'entrega', tipo: 'produtos' }).frete, 150);
    assert.equal(lerResposta('0', { pergunta: ['frete'], etapa: 'entrega', tipo: 'produtos' }).freteIncluso, true);
    assert.equal(lerResposta('15', { pergunta: ['prazo'], etapa: 'entrega', tipo: 'produtos' }).prazoEntrega, '15 dias úteis após o aceite');
    assert.equal(lerResposta('a combinar', { pergunta: ['prazo'], etapa: 'entrega', tipo: 'produtos' }).prazoADefinir, true);
    assert.equal(lerResposta('a definir', { pergunta: ['frete'], etapa: 'entrega', tipo: 'produtos' }).freteADefinir, true);
    assert.equal(lerResposta('frete a combinar', { etapa: 'pronto', tipo: 'produtos' }).freteADefinir, true);
    assert.equal(lerResposta('prazo de entrega a combinar', { etapa: 'pronto', tipo: 'produtos' }).prazoADefinir, true);
    const s = lerResposta('1 incluso\n2 ok', { pergunta: ['frete', 'prazo'], etapa: 'entrega', tipo: 'produtos' });
    assert.equal(s.freteIncluso, true);
    assert.deepEqual(s.confirmados, ['prazo']);
    assert.equal(lerResposta('frete 300, 15 dias', { pergunta: ['frete', 'prazo'], etapa: 'entrega', tipo: 'locacao' }).frete, 300);
  });

  it('pendentesEntrega: só Produtos e Locação; confirmado ou preenchido não volta', () => {
    assert.deepEqual(pendentesEntrega({ tipo: 'produtos' }), ['frete', 'prazo']);
    assert.deepEqual(pendentesEntrega({ tipo: 'locacao', freteIncluso: true }), ['prazo']);
    assert.deepEqual(pendentesEntrega({ tipo: 'produtos', confirmados: ['frete', 'prazo'] }), []);
    assert.deepEqual(pendentesEntrega({ tipo: 'servico_mensal' }), []);
  });

  it('completarEntregaDaConversa ignora respostas antes da pergunta e outros tipos', () => {
    const args: any = { ...ARGS_VENDA };
    completarEntregaDaConversa(args, [u('ok'), a('Qual o cliente?'), u('Alfa')]);
    assert.equal(args.frete_a_definir, undefined);
    const serv: any = { ...ARGS_VENDA, tipo_proposta: 'servico_pontual' };
    completarEntregaDaConversa(serv, [u(PEDIDO_VENDA), a(perguntaEntrega(['frete', 'prazo'])), u('ok')]);
    assert.equal(serv.frete_a_definir, undefined);
  });
});

// ============================================================================
// STI-hub — Assistente: conjunto de casos de entendimento (17/12/2026).
//
// Pedido do Marcéllo: "precisamos ter uma IA que funcione perfeitamente e entenda as solicitações".
// Caso real: "Fazer uma proposta para foxconn de 2 switches..." (locação, 5 meses) virou o rascunho
// #4728 com todos os itens "a valor a definir" e mensalidade R$ 0,00, sem a IA perguntar o valor.
// Cada linha de CASOS é um pedido real ou do mesmo jeito que os vendedores escrevem, com o que a IA
// tem de fazer. Rode `npm test` depois de qualquer mudança no assistente: nenhum caso pode regredir.
// O modelo é um dublê que só registra se foi chamado (a decisão aqui é toda determinística).
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ApiCaller, ApiCallRequest, AssistenteUser } from '../src/modules/assistente/tools';
import { handleChat, handleExecute, type AssistenteDeps } from '../src/modules/assistente/service';
import { MemoryAssistenteStore } from '../src/modules/assistente/conversas-store';
import { lerValores, novoFluxo, type FluxoProposta } from '../src/modules/assistente/fluxo-proposta';
import { pedidoNovaProposta } from '../src/modules/assistente/proposta-tipo';
import { ehPerguntaPreco, lpuDoBanco, type ConsultaPrecos } from '../src/modules/assistente/precos';
import { pedidoSobreRegistro } from '../src/modules/assistente/contexto';

const USER: AssistenteUser = { uid: 'u-ent', email: 'm@seta.test', name: 'Marcéllo', roleId: 'SUPER_ADMIN', moduleAccess: { crm: true, erp: true, chamados: true } };
const p = (codigo: string, nome: string, venda = 0, estoque = 0, loc = 0) => ({ id: `p-${codigo}`, gestaoClickCode: codigo, name: nome, saleOrSetupPrice: venda, monthlyRentalPrice: loc, stockAvailable: estoque, isActive: true });
// Itens do print da #4728 (sem preço de locação no cadastro) e vizinhos da família.
const CATALOGO = [
  p('WS-C3850-48T-L', 'WS-C3850-48T-L - Stackable 48 10/100/1000 Ethernet ports.', 0, 6),
  p('WS-C3850-48F-S', 'WS-C3850-48F-S - Stackable 48 10/100/1000 Ethernet PoE+ ports.', 0, 4, 375),
  p('WS-C3850-48P-S', 'WS-C3850-48P-S - Stackable 48 10/100/1000 Ethernet PoE+ ports.', 3596.52, 2),
  p('WS-C3850-24T-S', 'WS-C3850-24T-S - Stackable 24 10/100/1000 Ethernet ports.', 0, 3),
  p('PWR-C1-715WAC', 'PWR-C1-715WAC - 715W AC Config 1 Power Supply', 0, 20),
  p('C3850-NM-4-10G', 'C3850-NM-4-10G - 4 x Gigabit Ethernet/4 x 10 Gigabit Ethernet network module spare', 0, 8),
  p('GLC-SX-MMD', 'GLC-SX-MMD - Cisco GLC-SX-MMD 1000BASE-SX SFP transceiver module, MMF, 850nm, DOM', 0, 10),
  p('C3850-4PT-KIT', 'C3850-4PT-KIT – Rack kit for Cisco 3850', 0, 4),
  p('AIR-AP2802I-Z-K9', 'AIR-AP2802I-Z-K9 - Cisco Aironet 2800 Access Point', 0, 15),
];
const FOXCONN = { id: 'co-fox', name: 'FOXCONN BRASIL INDUSTRIA E COMERCIO LTDA', cnpj: '08.285.374/0001-02' };
const JACUZZI = { id: 'co-jac', name: 'JACUZZI DO BRASIL INDUSTRIA E COMERCIO LTDA', cnpj: '59.105.007/0001-10' };
/** Cliente fictício para os exemplos inventados (Spare Parts, itens livres). */
const ACME = { id: 'co-acme', name: 'ACME COMERCIO DE EXEMPLO LTDA', cnpj: '00.000.000/0001-91' };

/** LPU de teste: mediana de 7 orçamentos para o switch e a fonte. */
const LPU: ConsultaPrecos = async (codigos, modalidade) =>
  new Map(
    codigos
      .filter((c) => /WS-C3850-48T-L|PWR-C1-715WAC/.test(c))
      .map((c) => {
        const loc = c.includes('715') ? 60 : 420;
        if (modalidade === 'SPARE_PARTS') return [c.toUpperCase(), { valor: Math.round(loc * 0.55 * 100) / 100, amostras: 7, ultimaData: '2026-12-03', spare: true }];
        return [c.toUpperCase(), { valor: modalidade === 'VENDA' ? 9000 : loc, amostras: 7, ultimaData: '2026-12-03' }];
      }),
  );

function fakeApi() {
  const calls: ApiCallRequest[] = [];
  const api: ApiCaller = async (r) => {
    calls.push(r);
    const k = `${r.method} ${r.path.split('?')[0]}`;
    if (k === 'GET /api/companies') {
      const q = decodeURIComponent(new URL(`http://x${r.path}`).searchParams.get('search') || '').toLowerCase();
      return { status: 200, body: { data: [FOXCONN, JACUZZI, ACME].filter((e) => !q || e.name.toLowerCase().includes(q.split(' ')[0])) } };
    }
    if (k === 'GET /api/erp/catalog') return { status: 200, body: { data: CATALOGO } };
    if (k === 'POST /api/erp/proposals') return { status: 201, body: { data: { id: 'prop-ent', code: '4900', status: 'RASCUNHO', ...(r.body as any) } } };
    return { status: 200, body: { data: [] } };
  };
  return { api, calls };
}

function deps(api: ApiCaller, precosOuNull: ConsultaPrecos | null = LPU, toolCalls: any[] = []) {
  const store = new MemoryAssistenteStore();
  const llm = { calls: 0, async complete() { llm.calls += 1; return { text: '', toolCalls, model: 't' }; } };
  return {
    llm, api, user: USER, secret: 'segredo-de-teste-entendimento-0123456789', sid: 's', now: () => Date.parse('2026-12-17T12:00:00-03:00'),
    precos: precosOuNull ?? undefined,
    async rateLimit() { return true; }, async consumeNonce() { return true; }, async audit() {},
    aprendizado: { listarMemorias: () => store.listarMemorias(USER.uid), criarMemoria: (m: any) => store.criarMemoria(USER.uid, m), listarRegras: () => store.listarRegras() },
  } as AssistenteDeps & { llm: { calls: number } };
}

type M = { papel: 'usuario' | 'assistente'; texto: string };
function conversa(d: AssistenteDeps) {
  const mensagens: M[] = [];
  let fluxo: FluxoProposta | null = null;
  return {
    get fluxo() { return fluxo; },
    async diz(texto: string, selecao?: unknown) {
      mensagens.push({ papel: 'usuario', texto });
      const r = await handleChat({ mensagens, fluxo, ...(selecao ? { selecao } : {}) }, d);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      fluxo = (r.body.fluxo as FluxoProposta) ?? null;
      mensagens.push({ papel: 'assistente', texto: String(r.body.texto || (r.body as any).proposta?.titulo || r.body.tipo) });
      return r.body as any;
    },
  };
}

describe('caso real #4728 — locação para a Foxconn não sai mais com mensalidade R$ 0,00', () => {
  const PEDIDO = 'Fazer uma proposta para foxconn de 2 switches 3850 48T de locação por 5 meses';
  const ACESSORIOS = { tipo: 'acessorios', itens: [
    { codigo: 'PWR-C1-715WAC', quantidade: 1 }, { codigo: 'C3850-NM-4-10G', quantidade: 1 }, { codigo: 'GLC-SX-MMD', quantidade: 2 }, { codigo: 'C3850-4PT-KIT', quantidade: 1 },
  ] };

  it('pede os valores com a sugestão da LPU; "ok" usa as sugestões e pergunta só o que ficou sem preço', async () => {
    const { api, calls } = fakeApi();
    const d = deps(api);
    const c = conversa(d);
    const r1 = await c.diz(PEDIDO);
    assert.equal(r1.tipo, 'sugestao_acessorios');
    assert.equal(c.fluxo?.itens[0]?.codigo, 'WS-C3850-48T-L');
    const r2 = await c.diz('Acessórios', ACESSORIOS);
    assert.equal(r2.tipo, 'texto');
    assert.match(r2.texto, /Faltam os valores de 5 itens \(mensalidade por unidade\):/);
    assert.match(r2.texto, /1\. 2 x WS-C3850-48T-L: sugestão R\$\s?420,00\/mês \(LPU, 7 orçamentos, último em 03\/12\/2026\)/);
    assert.match(r2.texto, /3\. 1 x C3850-NM-4-10G: sem preço no cadastro nem na LPU/);
    const r3 = await c.diz('ok');
    assert.match(r3.texto, /sugestões da LPU: WS-C3850-48T-L R\$\s?420,00\/mês, PWR-C1-715WAC R\$\s?60,00\/mês/);
    assert.match(r3.texto, /Faltam os valores de 3 itens/);
    const r4 = await c.diz('450, 35, 40');
    assert.match(r4.texto, /Antes de montar o rascunho, confirme/);
    const r5 = await c.diz('ok');
    assert.equal(r5.tipo, 'proposta', JSON.stringify(r5));
    const linhas: string[] = r5.proposta.linhas;
    assert.ok(linhas.includes('Mensalidade: R$ 1.460,00') || linhas.some((l) => /^Mensalidade: R\$\s?1\.460,00$/.test(l)), linhas.join('\n'));
    assert.ok(!linhas.some((l) => /valor a definir|Há itens sem valor/.test(l)), linhas.join('\n'));
    assert.equal(d.llm.calls, 0, 'nada vai ao modelo');
    const ex = await handleExecute({ token: r5.proposta.token, confirmar: true }, d);
    assert.equal(ex.status, 200, JSON.stringify(ex.body));
    const body = calls.find((x) => x.method === 'POST' && x.path === '/api/erp/proposals')?.body as any;
    assert.deepEqual(body.items.map((i: any) => [i.sku, i.quantity, i.unitPrice]), [
      ['WS-C3850-48T-L', 2, 420], ['PWR-C1-715WAC', 1, 60], ['C3850-NM-4-10G', 1, 450], ['GLC-SX-MMD', 2, 35], ['C3850-4PT-KIT', 1, 40],
    ]);
    assert.equal(body.budgetType, 'LOCACAO');
    assert.equal(body.contractMonths, 5);
    // 18/12 (Marcéllo): a IA cria o rascunho e entrega o link do draft.
    const res = ex.body as any;
    assert.match(res.mensagem, /Rascunho de proposta #4900 .*"Abrir o rascunho"/);
    const link = res.acoes.find((a: any) => a.tipo === 'link_rascunho');
    assert.deepEqual(link, { tipo: 'link_rascunho', rotulo: 'Abrir o rascunho', href: '/?tela=ERP_PROPOSALS&acao=editar&proposta=prop-ent' });
  });

  it('"a definir" é escolha explícita: o cartão sai e avisa os itens sem valor', async () => {
    const { api } = fakeApi();
    const c = conversa(deps(api));
    await c.diz(PEDIDO);
    await c.diz('seguir sem acessórios');
    const r = await c.diz('a definir');
    assert.match(r.texto, /valor a definir \(preencher no ERP\)/);
    const card = await c.diz('ok');
    assert.equal(card.tipo, 'proposta');
    assert.ok(card.proposta.linhas.includes('Há itens sem valor: preencha no ERP.'));
  });

  it('sem LPU no ambiente: pergunta o valor mesmo assim (sem sugestão) e aceita os números na ordem', async () => {
    const { api } = fakeApi();
    const c = conversa(deps(api, null));
    await c.diz(PEDIDO);
    const r = await c.diz('seguir sem acessórios');
    assert.match(r.texto, /Falta o valor de 1 item \(mensalidade por unidade\):\n1\. 2 x WS-C3850-48T-L: sem preço no cadastro nem na LPU/);
    assert.doesNotMatch(r.texto, /"ok" para usar as sugestões/);
    const r2 = await c.diz('R$ 450,00 cada');
    assert.match(r2.texto, /valor WS-C3850-48T-L R\$\s?450,00\/mês/);
  });

  it('valor dito no pedido: não pergunta de novo', async () => {
    const { api } = fakeApi();
    const c = conversa(deps(api));
    await c.diz(`${PEDIDO} no valor de 450,00 cada`);
    const r = await c.diz('seguir sem acessórios');
    assert.match(r.texto, /Antes de montar o rascunho, confirme/);
  });
});

describe('Spare Parts segue a LPU (locação menos 45%), no formato de Spare Parts do ERP', () => {
  it('fontes para um cliente fictício (Acme): sugestão spare da LPU, cartão de Spare Parts e gravação SPARE_PARTS com prazo 1', async () => {
    const { api, calls } = fakeApi();
    const d = deps(api);
    const c = conversa(d);
    const r1 = await c.diz('proposta de spare parts de 2 fontes 715W para acme');
    assert.equal(c.fluxo?.tipo, 'spare_parts', JSON.stringify(r1));
    assert.match(r1.texto, /Falta o valor de 1 item \(preço unitário\):\n1\. 2 x PWR-C1-715WAC: sugestão R\$\s?33,00 \(LPU spare = locação −45%, 7 orçamentos/);
    const r2 = await c.diz('ok');
    assert.match(r2.texto, /Antes de montar o rascunho, confirme/);
    const r3 = await c.diz('ok');
    assert.equal(r3.tipo, 'proposta', JSON.stringify(r3));
    const linhas: string[] = r3.proposta.linhas;
    assert.ok(linhas.includes('Tipo: Spare Parts'), linhas.join('\n'));
    assert.ok(linhas.some((l) => /^2 x PWR-C1-715WAC .* a R\$\s?33,00$/.test(l)), linhas.join('\n'));
    assert.ok(linhas.some((l) => /^Total dos itens: R\$\s?66,00$/.test(l)), linhas.join('\n'));
    assert.ok(!linhas.some((l) => /Prazo: \d+ meses|Mensalidade|reajuste/i.test(l)), linhas.join('\n'));
    await handleExecute({ token: r3.proposta.token, confirmar: true }, d);
    const body = calls.find((x) => x.method === 'POST' && x.path === '/api/erp/proposals')?.body as any;
    assert.equal(body.budgetType, 'SPARE_PARTS');
    assert.equal(body.contractMonths, 1);
    assert.equal(body.items[0].unitPrice, 33);
    assert.equal(body.title, 'Proposta de Spare Parts / Hard Parts');
  });

  it('sem LPU: preço de locação do cadastro menos 45%', async () => {
    const { api } = fakeApi();
    const c = conversa(deps(api, null));
    await c.diz('proposta de spare parts de 1 WS-C3850-48F-S para acme');
    assert.equal(c.fluxo?.itens[0]?.valor, 206.25, 'R$ 375,00 x 0,55');
  });
});

describe('caminho do modelo (itens livres): valor também é perguntado antes do cartão', () => {
  const ARGS = { cliente: 'Acme', tipo_proposta: 'locacao', prazo_meses: 12, itens: [{ descricao: 'Notebook Dell Latitude', quantidade: 3 }], frete_a_definir: true, prazo_entrega_padrao: true };
  it('sem valor => pergunta; "a definir" na resposta => cartão; número => valor no item', async () => {
    const { api } = fakeApi();
    const d = deps(api, LPU, [{ name: 'criar_rascunho_proposta', args: ARGS }]);
    const m: M[] = [{ papel: 'usuario', texto: 'proposta de locação de 3 notebooks dell latitude para a Acme por 12 meses' }];
    const r1 = await handleChat({ mensagens: m }, d);
    assert.equal(r1.body.tipo, 'texto', JSON.stringify(r1.body));
    assert.match(String(r1.body.texto), /^Antes do rascunho, informe o valor \(mensalidade por unidade\) de:\n1\. 3 x Notebook Dell Latitude/);
    const comValor = await handleChat({ mensagens: [...m, { papel: 'assistente', texto: String(r1.body.texto) }, { papel: 'usuario', texto: '180' }] }, d);
    assert.equal(comValor.body.tipo, 'proposta', JSON.stringify(comValor.body));
    assert.ok(((comValor.body.proposta as any).linhas as string[]).some((l) => /^3 x Notebook Dell Latitude a R\$\s?180,00\/mês$/.test(l)));
    const aDefinir = await handleChat({ mensagens: [...m, { papel: 'assistente', texto: String(r1.body.texto) }, { papel: 'usuario', texto: 'a definir' }] }, d);
    assert.equal(aDefinir.body.tipo, 'proposta');
  });
});

// ---------------------------------------------------------------------------
// Conjunto de casos: pedido => o que a IA faz
// ---------------------------------------------------------------------------
type Esperado =
  | { rascunho: true; pergunta?: RegExp }                 // segue o rascunho de proposta (nunca busca/consulta)
  | { ferramenta: string; args?: Record<string, unknown> } // leitura direta com essa ferramenta
  | { texto: RegExp; semModelo?: boolean }                 // resposta em texto
  | { modelo: true };                                      // vai ao modelo (ex.: gravação livre)

const CASOS: Array<[string, Esperado]> = [
  // Propostas novas escritas de vários jeitos (antes viravam busca pelo número ou consulta de propostas)
  ['aluguel de 2 switches por 5 meses pra foxconn', { rascunho: true, pergunta: /Qual produto e quantidade/ }],
  ['locação 5 meses foxconn 2x WS-C3850-48T-L 450 cada', { rascunho: true }],
  ['proposta locação 10 APs aironet para a jacuzzi, 36 meses', { rascunho: true }],
  ['proposta de locação pra foxconn', { rascunho: true, pergunta: /Qual produto e quantidade/ }],
  ['faz um orçamento de 3 switches 3850 pra jacuzzi', { rascunho: true, pergunta: /qual é o tipo da proposta/i }],
  ['preciso de uma proposta pra foxconn', { rascunho: true, pergunta: /qual é o tipo da proposta/i }],
  ['proposta de venda de 2 switch 3850 para foxconn', { rascunho: true }],
  ['proposta de spare parts de 2 fontes 715W para acme', { rascunho: true }],
  // Preço de item: cadastro + LPU, sem o modelo (antes: busca pelo número 3850)
  ['qual o preço médio de locação do switch 3850?', { texto: /WS-C3850-48T-L: locação: R\$\s?420,00\/mês na LPU/, semModelo: true }],
  ['quanto custa a locação do WS-C3850-48F-S?', { texto: /WS-C3850-48F-S: locação: R\$\s?375,00\/mês no cadastro/, semModelo: true }],
  ['quanto custa a venda do 3850 48T?', { texto: /WS-C3850-48T-L: venda: R\$\s?9\.000,00 na LPU/, semModelo: true }],
  // Chamado com "link" no assunto: é chamado novo (antes: "Qual proposta ou registro você quer?")
  ['abre um chamado para a foxconn: link caiu', { modelo: true }],
  ['abre um chamado para a jacuzzi: o link de internet caiu', { modelo: true }],
  // Consultas que já funcionavam e não podem regredir
  ['faturas vencidas da foxconn', { ferramenta: 'consultar', args: { entidade: 'faturas', status: 'vencido' } }],
  ['propostas da foxconn', { ferramenta: 'consultar_propostas', args: { busca: 'foxconn' } }],
  ['quanto faturamos este mês?', { ferramenta: 'painel' }],
  ['contratos que vencem este mês', { ferramenta: 'consultar', args: { entidade: 'contratos' } }],
];

describe('conjunto de casos de entendimento', () => {
  for (const [texto, esperado] of CASOS) {
    it(texto, async () => {
      const { api, calls } = fakeApi();
      const d = deps(api);
      const r = await handleChat({ mensagens: [{ papel: 'usuario', texto }] }, d);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const b = r.body as any;
      const resumo = JSON.stringify(b).slice(0, 400);
      if ('rascunho' in esperado) {
        assert.ok(b.fluxo || b.tipo === 'escolha_produto' || b.tipo === 'sugestao_acessorios' || /tipo da proposta/i.test(b.texto || ''), `rascunho: ${resumo}`);
        assert.notEqual(b.tipo, 'resultado', `nunca consulta: ${resumo}`);
        assert.equal(d.llm.calls, 0, `sem modelo: ${resumo}`);
        if (esperado.pergunta) assert.match(String(b.texto), esperado.pergunta);
        assert.ok(!calls.some((c) => /proposals|invoices|contracts|tickets/.test(c.path)), `sem busca: ${calls.map((c) => c.path).join(', ')}`);
      } else if ('ferramenta' in esperado) {
        assert.equal(b.tipo, 'resultado', resumo);
        assert.equal(b.acao.ferramenta, esperado.ferramenta);
      } else if ('texto' in esperado) {
        assert.equal(b.tipo, 'texto', resumo);
        assert.match(String(b.texto), esperado.texto);
        if (esperado.semModelo) assert.equal(d.llm.calls, 0);
      } else {
        assert.equal(d.llm.calls, 1, `vai ao modelo: ${resumo}`);
      }
    });
  }
});

describe('peças do entendimento', () => {
  it('pedido de proposta x consulta', () => {
    for (const t of ['aluguel de 2 switches por 5 meses pra foxconn', 'locação 5 meses foxconn 2x WS-C3850-48T-L', 'proposta locação 10 APs para a MK', 'vender 3 APs para a MK'])
      assert.equal(pedidoNovaProposta(t), true, t);
    for (const t of ['propostas da foxconn', 'locação de 2026 da foxconn', 'locações do mês passado', 'venda de 2 switches no mês passado', 'proposta 4728 muda o valor', 'quantas propostas de locação este mês'])
      assert.equal(pedidoNovaProposta(t), false, t);
  });
  it('pergunta de preço x valor de registro', () => {
    assert.equal(ehPerguntaPreco('quanto custa a locação do 3850?'), true);
    assert.equal(ehPerguntaPreco('qual o valor da proposta 4728?'), false);
    assert.equal(ehPerguntaPreco('quanto faturamos este mês?'), false);
  });
  it('chamado com "link" no assunto não é pedido de link', () => {
    assert.equal(pedidoSobreRegistro('abre um chamado para a foxconn: link caiu'), null);
    assert.equal(pedidoSobreRegistro('traga o link da proposta'), 'link');
  });
  it('leitura dos valores: na ordem, numerados, "ok", "a definir"', () => {
    const base = (): FluxoProposta => ({ ...novoFluxo('locacao'), itens: [{ codigo: 'A', descricao: 'A', quantidade: 1 }, { codigo: 'B', descricao: 'B', quantidade: 2 }], sugestoes: [{ codigo: 'A', valor: 10, origem: 'LPU' }, { codigo: 'B' }] });
    let f = base();
    assert.ok(lerValores('450, 80', f));
    assert.deepEqual(f.itens.map((i) => i.valor), [450, 80]);
    f = base();
    assert.ok(lerValores('2 1.200,50', f));
    assert.deepEqual(f.itens.map((i) => i.valor), [undefined, 1200.5]);
    f = base();
    assert.ok(lerValores('ok', f));
    assert.deepEqual(f.itens.map((i) => i.valor), [10, undefined]);
    f = base();
    assert.ok(lerValores('deixa a definir', f));
    assert.equal(f.valoresADefinir, true);
    f = base();
    assert.equal(lerValores('pix', f), null, 'outra resposta segue o fluxo normal');
  });
  it('LPU do banco: só leitura, por código e modalidade; sem tabela devolve vazio', async () => {
    const sqls: any[] = [];
    const db = { async query(sql: string, params: unknown[]) { sqls.push({ sql, params }); return { rows: [{ part_number: 'WS-C3850-48T-L', preco_referencia: '420.00', ocorrencias: 7, ultima_data: new Date('2026-12-03T00:00:00Z'), poucas_amostras: false }] }; } };
    const m = await lpuDoBanco(db)(['ws-c3850-48t-l '], 'LOCACAO_MENSAL');
    assert.deepEqual(m.get('WS-C3850-48T-L'), { valor: 420, amostras: 7, ultimaData: '2026-12-03', poucasAmostras: false });
    assert.match(sqls[0].sql, /^\s*SELECT .* FROM erp_lpu_items/s);
    assert.deepEqual(sqls[0].params, ['LOCACAO_MENSAL', ['WS-C3850-48T-L']]);
    const spareSql: any[] = [];
    const dbSpare = { async query(sql: string, params: unknown[]) { spareSql.push({ sql, params }); return { rows: [
      { part_number: 'PWR-C1-715WAC', modalidade: 'LOCACAO_MENSAL', preco_referencia: '33.00', ocorrencias: 9, ultima_data: '2026-11-01', poucas_amostras: false },
      { part_number: 'PWR-C1-715WAC', modalidade: 'SPARE_PARTS', preco_referencia: '30.00', ocorrencias: 2, ultima_data: '2026-12-01', poucas_amostras: true },
      { part_number: 'GLC-SX-MMD', modalidade: 'LOCACAO_MENSAL', preco_referencia: '11.00', ocorrencias: 4, ultima_data: '2026-10-01', poucas_amostras: false },
    ] }; } };
    const sp = await lpuDoBanco(dbSpare)(['PWR-C1-715WAC', 'GLC-SX-MMD'], 'SPARE_PARTS');
    assert.match(spareSql[0].sql, /CASE WHEN modalidade = 'SPARE_PARTS' THEN preco_referencia ELSE preco_spare END/);
    assert.equal(sp.get('PWR-C1-715WAC')?.valor, 30, 'a linha SPARE_PARTS da LPU vence a de locação');
    assert.equal(sp.get('GLC-SX-MMD')?.valor, 11, 'sem linha spare: preco_spare da locação');
    assert.equal(sp.get('GLC-SX-MMD')?.spare, true);
    const semTabela = { async query() { throw new Error('relation "erp_lpu_items" does not exist'); } };
    assert.equal((await lpuDoBanco(semTabela)(['X'], 'VENDA')).size, 0);
    assert.equal((await lpuDoBanco(null)(['X'], 'VENDA')).size, 0);
  });
});

describe('pedido do painel do Chatwoot (conversa #83, Cesar, 18/12)', () => {
  const PEDIDO_CHATWOOT = [
    'Monte um rascunho de proposta para a empresa ACME COMERCIO DE EXEMPLO LTDA (contato Cesar) com base nesta conversa do Chatwoot:',
    'Cliente: Bom dia Gostaria de um orçamento para locação de servidor',
    'Cliente: Mais de 36 meses',
    'Seta: Podemos atender com o modelo: Dell PowerEdge R640 2x Gold 6150 128GB RAM 4x 1.92TB SSD',
  ].join('\n');
  it('vai ao modelo pedindo resposta direta (sem raciocínio longo, que estourava o tempo)', async () => {
    const { api } = fakeApi();
    const opcoes: any[] = [];
    const d = deps(api);
    (d as any).llm = { async complete(_m: unknown, _t: unknown, o?: unknown) { opcoes.push(o); return { text: 'ok', toolCalls: [], model: 't' }; } };
    const r = await handleChat({ mensagens: [{ papel: 'usuario', texto: PEDIDO_CHATWOOT }] }, d);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(opcoes, [{ direto: true }]);
  });
});

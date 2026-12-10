// ============================================================================
// STI-hub — Assistente: depois do Confirmar, a resposta traz o link clicável
// da tela de edição do registro criado (proposta, OS, chamado e os demais
// tipos com rota na home). Cancelar não grava e não devolve link.
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { acaoAbrirEdicao, hrefEdicaoRegistro, parseRegistroDeepLink } from '../src/app/lib/registro-deeplink';
import { ASSISTENTE_TOOLS, getTool, type ApiCaller, type ApiCallRequest, type AssistenteUser } from '../src/modules/assistente/tools';
import { handleChat, handleExecute, type AssistenteDeps, type AssistenteAuditEntry } from '../src/modules/assistente/service';
import type { LlmClient } from '../src/modules/assistente/omniroute-client';
import { proposalFlowNavigation } from '../src/app/lib/proposal-validity-return';

const AGORA = Date.parse('2026-11-25T16:20:00-03:00');
const ALL: AssistenteUser = {
  uid: 'usr-ana',
  email: 'ana@seta.test',
  name: 'Ana',
  roleId: 'SUPER_ADMIN',
  moduleAccess: { crm: true, erp: true, chamados: true },
};
const ALFA = { id: 'co1', name: 'Alfa Ltda', cnpj: '11.222.333/0001-81' };
const PROP = {
  id: 'prop-novo-1',
  code: '4801',
  companyName: 'Alfa Ltda',
  status: 'RASCUNHO',
  budgetType: 'SERVICOS',
  items: [{ description: 'Suporte', quantity: 1, unitPrice: 256 }],
  updatedAt: '2026-11-25T19:00:00.000Z',
};

const ROTAS_EDICAO: Array<[string, string, string]> = [
  ['proposta', 'prop-novo-1', '/?tela=ERP_PROPOSALS&proposta=prop-novo-1'],
  ['ordem_servico', 'os-abc-1', '/?tela=ERP_OVERVIEW&secao=ORDENS_SERVICOS&os=os-abc-1'],
  ['chamado', 'tkt-9', '/?tela=CHAMADOS_QUEUE&chamado=tkt-9'],
  ['contrato', 'ctr-1', '/?tela=ERP_CONTRACTS&contrato=ctr-1'],
  ['fatura', 'fat-1', '/?tela=ERP_OVERVIEW&secao=FISCAL&fatura=fat-1'],
  ['nota', 'nf-1', '/?tela=ERP_OVERVIEW&secao=FISCAL&fatura=nf-1'],
  ['cliente', 'co1', '/?tela=ERP_OVERVIEW&secao=CADASTROS&empresa=co1'],
];

function fakeApi(over: Record<string, (r: ApiCallRequest) => { status: number; body: any }> = {}) {
  const calls: ApiCallRequest[] = [];
  const routes: Record<string, (r: ApiCallRequest) => { status: number; body: any }> = {
    'GET /api/companies': () => ({ status: 200, body: { data: [ALFA] } }),
    'GET /api/erp/overview': () => ({ status: 200, body: { data: { serviceOrders: [] } } }),
    'POST /api/erp/service-orders': (r) => ({ status: 200, body: { data: r.body } }),
    'POST /api/erp/proposals': (r) => ({ status: 201, body: { data: { id: 'prop-novo-1', code: '4801', ...r.body } } }),
    'POST /api/tickets': () => ({ status: 201, body: { data: { id: 'tkt-9', key: 'SETA-9' } } }),
    'GET /api/erp/proposals': () => ({ status: 200, body: { data: [PROP], total: 1 } }),
    [`GET /api/erp/proposals/${PROP.id}`]: () => ({ status: 200, body: { data: PROP } }),
    [`PATCH /api/erp/proposals/${PROP.id}`]: (r) => ({ status: 200, body: { data: { ...PROP, ...r.body } } }),
    ...over,
  };
  const api: ApiCaller = async (r) => {
    calls.push(r);
    const h = routes[`${r.method} ${r.path.split('?')[0]}`];
    return h ? h(r) : { status: 404, body: { error: 'nao encontrado' } };
  };
  return { api, calls };
}

function llm(toolCall?: { name: string; args: any }): LlmClient & { calls: number } {
  const o = {
    calls: 0,
    async complete() {
      o.calls += 1;
      return { text: '', toolCalls: toolCall ? [toolCall] : [], model: 't' };
    },
  };
  return o as any;
}

function deps(over: Partial<AssistenteDeps> = {}): AssistenteDeps & { audits: AssistenteAuditEntry[] } {
  const audits: AssistenteAuditEntry[] = [];
  const nonces = new Set<string>();
  return {
    llm: llm(),
    api: fakeApi().api,
    user: ALL,
    secret: 'segredo-de-teste-link-rascunho-0123456789',
    sid: 's-link',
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

function hrefDaResposta(body: Record<string, unknown>): string | undefined {
  const acoes = body.acoes as Array<{ tipo: string; href?: string }> | undefined;
  return acoes?.find((a) => a.tipo === 'abrir')?.href;
}

describe('assistente — rotas de edição (home ?tela=)', () => {
  for (const [tipo, id, href] of ROTAS_EDICAO) {
    it(`${tipo} => ${href}`, () => {
      assert.equal(hrefEdicaoRegistro(tipo, id), href);
      const parsed = parseRegistroDeepLink(href.slice(1));
      assert.ok(parsed, tipo);
      assert.equal(parsed!.target.id, id);
      const acao = acaoAbrirEdicao({ tipo, id });
      assert.ok(acao);
      assert.equal(acao!.href, href);
      assert.match(acao!.rotulo, /STI HUB (ERP|Desk Service)/);
    });
  }

  it('id inseguro ou tipo desconhecido não gera link', () => {
    assert.equal(hrefEdicaoRegistro('proposta', ''), null);
    assert.equal(hrefEdicaoRegistro('proposta', '../etc/passwd'), null);
    assert.equal(hrefEdicaoRegistro('proposta', 'https://evil.test'), null);
    assert.equal(hrefEdicaoRegistro('venda', 'x-1'), null);
    assert.equal(parseRegistroDeepLink('?tela=ERP_PROPOSALS&proposta=../x'), null);
  });

  it('não intercepta o fluxo de validade/e-mail (acao=)', () => {
    const search = '?tela=ERP_PROPOSALS&acao=atualizar-validade&proposta=prop-gc-4695&foco=validade';
    assert.equal(parseRegistroDeepLink(search), null);
    assert.ok(proposalFlowNavigation(search));
  });

  it('a home não deixa o deep link do assistente roubar a página CRM da empresa', () => {
    const page = fs.readFileSync(path.join(process.cwd(), 'src/app/page.tsx'), 'utf8');
    assert.match(page, /crmRecordPage/);
    assert.match(page, /CRM_COMPANY_RECORD/);
    assert.match(page, /systemHasAccess\('CHAMADOS', access\)/);
  });

  it('a home e o painel leem o deep link e renderizam as ações depois do Confirmar', () => {
    const page = fs.readFileSync(path.join(process.cwd(), 'src/app/page.tsx'), 'utf8');
    assert.match(page, /parseRegistroDeepLink\(window\.location\.search\)/);
    const painel = fs.readFileSync(path.join(process.cwd(), 'src/app/components/AssistenteIaPanel.tsx'), 'utf8');
    assert.match(painel, /data-testid="assistente-acoes"/);
    assert.match(painel, /data\?\.acoes/);
  });
});

describe('assistente — link após Confirmar (criação)', () => {
  async function confirmar(texto: string, toolCall: { name: string; args: any }, apiOver?: Parameters<typeof fakeApi>[0]) {
    const { api, calls } = fakeApi(apiOver);
    const d = deps({ api, llm: llm(toolCall) });
    const chat = await handleChat({ mensagens: [{ papel: 'usuario', texto }] }, d);
    assert.equal(chat.body.tipo, 'proposta', JSON.stringify(chat.body).slice(0, 300));
    assert.ok(calls.every((c) => c.method === 'GET'), 'nada gravado antes do Confirmar');
    assert.equal(hrefDaResposta(chat.body), undefined);
    const token = (chat.body.proposta as any).token as string;
    const exec = await handleExecute({ token, confirmar: true }, d);
    return { d, calls, chat, exec };
  }

  it('rascunho de proposta: Confirmar devolve /?tela=ERP_PROPOSALS&proposta=<id>', async () => {
    const { calls, exec } = await confirmar(
      'crie uma proposta de serviço pontual para a Alfa de suporte 256,00, boleto',
      {
        name: 'criar_rascunho_proposta',
        args: {
          cliente: 'Alfa Ltda',
          tipo_proposta: 'servico_pontual',
          itens: [{ descricao: 'Suporte', quantidade: 1, valor_unitario: 256 }],
          forma_pagamento: 'boleto',
        },
      },
    );
    assert.equal(exec.body.ok, true);
    assert.equal(hrefDaResposta(exec.body), '/?tela=ERP_PROPOSALS&proposta=prop-novo-1');
    assert.equal((exec.body.acoes as any)[0].alvo.id, 'prop-novo-1');
    assert.equal(calls.filter((c) => c.method === 'POST' && c.path === '/api/erp/proposals').length, 1);
  });

  it('ordem de serviço: Confirmar devolve /?tela=ERP_OVERVIEW&secao=ORDENS_SERVICOS&os=<id>', async () => {
    const { calls, exec } = await confirmar(
      'Gere uma ordem de serviço da Alfa de 11/11/2026 a 10/12/2026 no valor de 256,00',
      { name: 'abrir_os', args: { cliente: 'Alfa Ltda', descricao: 'Serviços no período' } },
    );
    assert.equal(exec.body.ok, true);
    const href = hrefDaResposta(exec.body) || '';
    assert.match(href, /^\/\?tela=ERP_OVERVIEW&secao=ORDENS_SERVICOS&os=/);
    const id = new URLSearchParams(href.slice(2)).get('os') || '';
    assert.ok(id.startsWith('os-'));
    assert.equal(parseRegistroDeepLink(href.slice(1))?.target.id, id);
    assert.equal(calls.filter((c) => c.method === 'POST' && c.path === '/api/erp/service-orders').length, 1);
  });

  it('chamado: Confirmar devolve /?tela=CHAMADOS_QUEUE&chamado=<id>', async () => {
    const { calls, exec } = await confirmar('abra um chamado: impressora parada', {
      name: 'abrir_chamado',
      args: { assunto: 'Impressora parada' },
    });
    assert.equal(exec.body.ok, true);
    assert.equal(hrefDaResposta(exec.body), '/?tela=CHAMADOS_QUEUE&chamado=tkt-9');
    assert.equal(calls.filter((c) => c.method === 'POST' && c.path === '/api/tickets').length, 1);
  });

  it('editar proposta também traz o link da edição', async () => {
    const { exec } = await confirmar('adicione 2800 de despesas na proposta 4801', {
      name: 'editar_proposta',
      args: { proposta: '4801', adicionar_itens: [{ descricao: 'Despesas', valor_unitario: 2800, tipo: 'despesa', cobranca: 'unica' }] },
    });
    assert.equal(exec.body.ok, true);
    assert.equal(hrefDaResposta(exec.body), '/?tela=ERP_PROPOSALS&proposta=prop-novo-1');
  });

  it('Cancelar não grava e não devolve link', async () => {
    const { api, calls } = fakeApi();
    const d = deps({
      api,
      llm: llm({ name: 'abrir_chamado', args: { assunto: 'Impressora parada' } }),
    });
    const chat = await handleChat({ mensagens: [{ papel: 'usuario', texto: 'abra um chamado' }] }, d);
    const token = (chat.body.proposta as any).token as string;
    const cancel = await handleExecute({ token, confirmar: false }, d);
    assert.equal(cancel.body.cancelado, true);
    assert.equal(cancel.body.acoes, undefined);
    assert.equal(hrefDaResposta(cancel.body), undefined);
    assert.ok(!calls.some((c) => c.method === 'POST'));
    assert.equal(d.audits.length, 0);
  });
});

describe('assistente — catálogo de criação e tipos sem ferramenta', () => {
  it('gravações do catálogo são só proposta, OS, chamado e edição de proposta', () => {
    assert.deepEqual(
      ASSISTENTE_TOOLS.filter((t) => t.tipo === 'gravacao').map((t) => t.name).sort(),
      ['abrir_chamado', 'abrir_os', 'criar_rascunho_proposta', 'editar_proposta'],
    );
    assert.ok(getTool('criar_rascunho_proposta'));
  });
});

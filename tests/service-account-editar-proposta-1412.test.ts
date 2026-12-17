// ============================================================================
// STI-hub — CISO 14/12/2026 (rev. Marcello): conta de servico "Assistente de Vendas" EDITA propostas
// (criadas por ela OU vindas do GestaoClick), muda situacao/aprova pelo MESMO servico da tela, desconto
// ate 10% (acima so com discountAuthorization do Marcello, teto 100%). Sem apagar, sem trocar dono/numero.
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createInMemoryRepository } from '../src/db/repository';
import { CrmApiRouter } from '../src/api/router';
import { evaluateServiceBearerAtEdge, hashServiceToken, SALES_AGENT_ACTOR_NAME, SALES_AGENT_TOKEN_ENV } from '../src/app/lib/service-account';
import { checkSalesAgentDiscount, checkSalesAgentProposalScope, checkSalesAgentStatusChange, sanitizeSalesAgentProposalPatch, salesAgentEditWarnings } from '../src/modules/erp/sales-agent-proposal-edit';

// Isola GC_PROPOSAL_EXPORT_ENABLED: o teste afirma 'exportacao GC desligada' mesmo se o ambiente tiver a chave.
async function withGcExportOff<T>(fn: () => Promise<T> | T): Promise<T> {
  const prev = process.env.GC_PROPOSAL_EXPORT_ENABLED;
  delete process.env.GC_PROPOSAL_EXPORT_ENABLED;
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env.GC_PROPOSAL_EXPORT_ENABLED;
    else process.env.GC_PROPOSAL_EXPORT_ENABLED = prev;
  }
}
const TOKEN = 'stihub_svc_' + randomBytes(32).toString('base64url');
const sha = (t: string) => createHash('sha256').update(t).digest('hex');
function withEnv<T>(value: string | undefined, fn: () => Promise<T> | T): Promise<T> {
  const prev = process.env[SALES_AGENT_TOKEN_ENV];
  if (value === undefined) delete process.env[SALES_AGENT_TOKEN_ENV];
  else process.env[SALES_AGENT_TOKEN_ENV] = value;
  return Promise.resolve().then(fn).finally(() => {
    if (prev === undefined) delete process.env[SALES_AGENT_TOKEN_ENV];
    else process.env[SALES_AGENT_TOKEN_ENV] = prev;
  });
}
const svc = (router: CrmApiRouter, method: string, path: string, body: Record<string, unknown> = {}, token: string | null = TOKEN) =>
  router.dispatch({ method, path, query: { _fromHttpBridge: '1', _svcBearer: '1', _svcTokenSha256: token ? hashServiceToken(token) : '', _clientIp: '200.1.1.1' }, body });
type Prop = Record<string, any>;
const data = (r: { body: unknown }) => (r.body as { data: Prop }).data;
const item = { id: 'it-1', description: 'Servidor Dell R640', quantity: 1, unitPrice: 1000, itemType: 'PRODUCT', fiscalNature: 'LOCACAO_BENS_MOVEIS', isRecurring: true, discountPercent: 0 };

async function criada(router: CrmApiRouter) {
  const r = await svc(router, 'POST', '/api/erp/proposals', { title: 'Proposta do agente', companyName: 'Cliente X', contractMonths: 12, items: [item] });
  assert.equal(r.status, 201);
  return data(r);
}
const stored = (repo: ReturnType<typeof createInMemoryRepository>, id: string) => repo.listProposals().find((p) => p.id === id)!;


const AUTH = { authorizedBy: 'Marcéllo', reason: 'Pedido do Marcello para fechar o negócio' };
const JUST = 'Aprovada pelo Marcello conforme combinado com o cliente.';
function gcProposal(repo: ReturnType<typeof createInMemoryRepository>, extra: Prop = {}) {
  const gc = repo.createProposal({ title: 'Orçamento do GC', companyName: 'Cliente GC', status: 'ENVIADA', items: [{ ...item }] } as never) as Prop;
  gc.gcSource = { id: '4321' };
  Object.assign(gc, extra);
  return gc;
}
const patchOf = (router: CrmApiRouter, repo: ReturnType<typeof createInMemoryRepository>, id: string, extra: Prop) =>
  svc(router, 'PATCH', '/api/erp/proposals/' + id, { expectedUpdatedAt: stored(repo, id).updatedAt, ...extra });
const code = (r: { body: unknown }) => (r.body as { code: string }).code;
const logs = (repo: ReturnType<typeof createInMemoryRepository>, action: string) => repo.listSecurityAuditLogs(50).logs.filter((l) => l.action === action);

describe('edita proposta: escopo (propria + GestaoClick) e auditoria', () => {
  it('edita proposta criada pela conta: dono/numero intactos, versao e auditoria com a conta; marca de origem preservada', async () => {
    await withEnv(sha(TOKEN), async () => {
      const repo = createInMemoryRepository();
      const router = new CrmApiRouter(repo);
      const p = await criada(router);
      const antes = stored(repo, p.id);
      const r = await patchOf(router, repo, p.id, {
        title: 'Locação revisada', paymentCondition: 'Boleto 30 dias', shippingCost: 120, commercialNotes: 'Cliente pediu frete.',
        items: [item, { id: 'it-2', description: 'Despesas de locomoção', quantity: 1, unitPrice: 2800, itemType: 'SERVICE', fiscalNature: 'SERVICO_TECNICO_TI_TELECOM', isRecurring: false }],
      });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const d = stored(repo, p.id);
      assert.equal(d.items.length, 2);
      assert.equal(d.shippingCost, 120);
      assert.equal(d.status, 'RASCUNHO');
      assert.equal(d.code, antes.code);
      assert.equal(d.sellerEmail, antes.sellerEmail);
      assert.equal(d.sellerUserId, antes.sellerUserId);
      assert.match(String(d.commercialNotes), /Criada por Assistente de Vendas \(serviço\)/);
      const ult = d.versionHistory![d.versionHistory!.length - 1];
      assert.equal(ult.savedBy, SALES_AGENT_ACTOR_NAME);
      assert.match(String(ult.changeSummary), /^Via Assistente de Vendas \(serviço\): alterou /);
      assert.equal('versionHistory' in data(r), false);
      const audit = logs(repo, 'SVC_PATCH')[0];
      assert.ok(audit && audit.status === 'SUCCESS' && audit.actorEmail.endsWith('@servico.sti-hub'));
      assert.match(audit.details, new RegExp('atualizado=' + p.id + '; campos=.*title'));
    });
  });

  it('edita proposta vinda do GestaoClick (gcSource) em qualquer situacao; id prop-gc-N tambem vale', async () => {
    await withEnv(sha(TOKEN), async () => {
      const repo = createInMemoryRepository();
      const router = new CrmApiRouter(repo);
      const gc = gcProposal(repo);
      const r = await patchOf(router, repo, String(gc.id), { title: 'Ajuste do GC', paymentCondition: 'PIX' });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(stored(repo, String(gc.id)).title.includes('Ajuste do GC'), true);
      assert.equal(stored(repo, String(gc.id)).status, 'ENVIADA', 'edição de conteúdo não muda situação');
      const sumario = stored(repo, String(gc.id)).versionHistory!.slice(-1)[0];
      assert.equal(sumario.savedBy, SALES_AGENT_ACTOR_NAME);
      const avisos = logs(repo, 'SVC_PATCH')[0].details;
      assert.doesNotMatch(avisos, /ja_exportada/, 'proposta do GC não conta como exportada');
      const gc2 = gcProposal(repo, { id: 'prop-gc-777', gcSource: undefined });
      assert.equal((await patchOf(router, repo, 'prop-gc-777', { title: 'Por id' })).status, 200);
      assert.ok(gc2);
    });
  });

  it('proposta de outra origem (humana/outro vendedor) => 404 neutro, igual a inexistente; nada muda', async () => {
    await withEnv(sha(TOKEN), async () => {
      const repo = createInMemoryRepository();
      const router = new CrmApiRouter(repo);
      const humana = repo.createProposal({ title: 'Humana', companyName: 'C', status: 'RASCUNHO', items: [{ ...item }] } as never);
      const rh = await svc(router, 'PATCH', '/api/erp/proposals/' + humana.id, { expectedUpdatedAt: humana.updatedAt, title: 'Hack' });
      const rs = await svc(router, 'PATCH', '/api/erp/proposals/' + humana.id, { expectedUpdatedAt: humana.updatedAt, status: 'APROVADA', approvalJustification: JUST });
      const inexistente = await svc(router, 'PATCH', '/api/erp/proposals/prop-nao-existe', { expectedUpdatedAt: 'x', title: 'Hack' });
      assert.equal(rh.status, 404);
      assert.equal(rs.status, 404);
      assert.deepEqual(rh.body, inexistente.body);
      assert.equal(stored(repo, humana.id).title, 'Humana');
      assert.equal(stored(repo, humana.id).status, 'RASCUNHO');
    });
  });

  it('controle de versão: expectedUpdatedAt obrigatório (400) e desatualizado (409), sem gravar', async () => {
    await withEnv(sha(TOKEN), async () => {
      const repo = createInMemoryRepository();
      const router = new CrmApiRouter(repo);
      const p = await criada(router);
      const sem = await svc(router, 'PATCH', '/api/erp/proposals/' + p.id, { title: 'X' });
      assert.equal(sem.status, 400);
      assert.equal(code(sem), 'SVC_EXPECTED_VERSION_REQUIRED');
      const velho = await svc(router, 'PATCH', '/api/erp/proposals/' + p.id, { title: 'X', expectedUpdatedAt: '2020-01-01T00:00:00.000Z' });
      assert.equal(velho.status, 409);
      assert.equal(stored(repo, p.id).title.includes('X'), false);
    });
  });

  it('fora de RASCUNHO segue a tela: edita ENVIADA/APROVADA/exportada, com aviso no log (sem travar)', async () => {
    await withEnv(sha(TOKEN), async () => {
      const repo = createInMemoryRepository();
      const router = new CrmApiRouter(repo);
      const p = await criada(router);
      const s = stored(repo, p.id) as Prop;
      s.status = 'ENVIADA';
      s.gestaoClickOrcamentoId = '99';
      const r = await patchOf(router, repo, p.id, { paymentCondition: 'PIX à vista' });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.match(logs(repo, 'SVC_PATCH')[0].details, /aviso=/);
      s.status = 'APROVADA';
      assert.equal((await patchOf(router, repo, p.id, { deliveryLeadTime: '15 dias' })).status, 200);
    });
  });
});

describe('situacao e aprovacao: mesmo servico da tela', () => {
  it('aprova com justificativa: APROVADA, log SVC_STATUS com anterior/novo, versao registra, e NAO cria contrato/OS/fatura', async () => {
    await withGcExportOff(() => withEnv(sha(TOKEN), async () => {
      const repo = createInMemoryRepository();
      const router = new CrmApiRouter(repo);
      const p = await criada(router);
      const contratos = repo.listRentalContracts().length;
      const r = await patchOf(router, repo, p.id, { status: 'APROVADA', approvalJustification: JUST });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const d = stored(repo, p.id);
      assert.equal(d.status, 'APROVADA');
      assert.equal(repo.listRentalContracts().length, contratos, 'aprovar não cria contrato');
      assert.equal(d.convertedContractId ?? null, null);
      assert.match(String(d.versionHistory!.slice(-1)[0].changeSummary), /RASCUNHO -> APROVADA/);
      const st = logs(repo, 'SVC_STATUS')[0];
      assert.ok(st, 'SVC_STATUS gravado');
      assert.match(st.details, /status_anterior=RASCUNHO; status_novo=APROVADA/);
      assert.match(st.details, /exportacao GC desligada/);
      assert.ok(st.actorEmail.endsWith('@servico.sti-hub'));
      const mesmo = logs(repo, 'PROPOSAL_STATUS_CHANGE');
      assert.ok(mesmo.every((l) => l.actorName !== 'Sem sessao'), 'auditoria da tela usa a identidade da conta');
    }));
  });

  it('aprovar sem justificativa (mesma regra da tela) => 4xx e nada muda; outras mudanças: ENVIADA, EM_NEGOCIACAO, RECUSADA', async () => {
    await withEnv(sha(TOKEN), async () => {
      const repo = createInMemoryRepository();
      const router = new CrmApiRouter(repo);
      const p = await criada(router);
      const sem = await patchOf(router, repo, p.id, { status: 'APROVADA' });
      assert.ok(sem.status >= 400 && sem.status < 500, String(sem.status));
      assert.equal(stored(repo, p.id).status, 'RASCUNHO');
      for (const st of ['ENVIADA', 'EM_NEGOCIACAO', 'RECUSADA']) {
        const r = await patchOf(router, repo, p.id, { status: st });
        assert.equal(r.status, 200, st + JSON.stringify(r.body));
        assert.equal(stored(repo, p.id).status, st);
      }
      assert.ok(logs(repo, 'SVC_STATUS').length >= 3);
    });
  });

  it('transição inválida => 409: converter em contrato, status desconhecido, reabrir APROVADA/CONVERTIDA', async () => {
    await withEnv(sha(TOKEN), async () => {
      const repo = createInMemoryRepository();
      const router = new CrmApiRouter(repo);
      const p = await criada(router);
      const conv = await patchOf(router, repo, p.id, { status: 'CONVERTIDA_CONTRATO' });
      assert.equal(conv.status, 409);
      assert.equal(code(conv), 'SVC_STATUS_TRANSITION_INVALID');
      assert.equal((await patchOf(router, repo, p.id, { status: 'XPTO' })).status, 409);
      assert.equal((await patchOf(router, repo, p.id, { status: 'APROVADA', approvalJustification: JUST })).status, 200);
      const reabre = await patchOf(router, repo, p.id, { status: 'RASCUNHO' });
      assert.equal(reabre.status, 409);
      assert.equal(code(reabre), 'SVC_STATUS_TRANSITION_INVALID');
      assert.equal(stored(repo, p.id).status, 'APROVADA');
    });
  });

  it('proposta do GC também aceita mudança de situação', async () => {
    await withEnv(sha(TOKEN), async () => {
      const repo = createInMemoryRepository();
      const router = new CrmApiRouter(repo);
      const gc = gcProposal(repo);
      const r = await patchOf(router, repo, String(gc.id), { status: 'EM_NEGOCIACAO' });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(stored(repo, String(gc.id)).status, 'EM_NEGOCIACAO');
    });
  });
});

describe('desconto: 10% padrão, acima só com autorização do Marcello, teto 100%', () => {
  it('sem autorização: acima de 10% => 403 SVC_DISCOUNT_ABOVE_LIMIT; dentro do limite passa', async () => {
    await withEnv(sha(TOKEN), async () => {
      const repo = createInMemoryRepository();
      const router = new CrmApiRouter(repo);
      const p = await criada(router);
      for (const extra of [
        { items: [{ ...item, unitPrice: 850 }] }, { items: [{ ...item, discountPercent: 25 }] },
        { items: [{ ...item, discountAmount: 300 }] }, { discountPercentGlobal: 15 }, { discountAmount: 500 },
      ]) {
        const r = await patchOf(router, repo, p.id, extra);
        assert.equal(r.status, 403, JSON.stringify(extra));
        assert.equal(code(r), 'SVC_DISCOUNT_ABOVE_LIMIT');
      }
      assert.equal(stored(repo, p.id).items[0].unitPrice, 1000);
      assert.equal(logs(repo, 'SVC_DISCOUNT_OVERRIDE').length, 0);
      assert.equal((await patchOf(router, repo, p.id, { items: [{ ...item, unitPrice: 920 }] })).status, 200);
      assert.equal((await patchOf(router, repo, p.id, { discountPercentGlobal: 10 })).status, 200);
      assert.equal((await patchOf(router, repo, p.id, { items: [{ ...item, unitPrice: 1500 }] })).status, 200);
    });
  });

  it('com discountAuthorization { authorizedBy: Marcéllo, reason }: grava, registra SVC_DISCOUNT_OVERRIDE e a versão', async () => {
    await withEnv(sha(TOKEN), async () => {
      const repo = createInMemoryRepository();
      const router = new CrmApiRouter(repo);
      const p = await criada(router);
      const r = await patchOf(router, repo, p.id, { items: [{ ...item, discountPercent: 25 }], discountAuthorization: AUTH });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(stored(repo, p.id).items[0].discountPercent, 25);
      const ov = logs(repo, 'SVC_DISCOUNT_OVERRIDE')[0];
      assert.ok(ov);
      assert.match(ov.details, /desconto=25\.00%; autor_declarado=Marcéllo; motivo=Pedido do Marcello/);
      assert.match(String(stored(repo, p.id).versionHistory!.slice(-1)[0].changeSummary), /autorizado por Marcéllo: Pedido do Marcello/);
      assert.equal(JSON.stringify(data(r)).includes('discountAuthorization'), false);
      const gc = gcProposal(repo);
      assert.equal((await patchOf(router, repo, String(gc.id), { discountPercentGlobal: 30, discountAuthorization: AUTH })).status, 200);
    });
  });

  it('autorização inválida (outro autor, motivo curto, campo extra) => 400; teto absoluto 100% mesmo autorizado', async () => {
    await withEnv(sha(TOKEN), async () => {
      const repo = createInMemoryRepository();
      const router = new CrmApiRouter(repo);
      const p = await criada(router);
      for (const a of [{ authorizedBy: 'Fulano', reason: 'Pedido do Marcello para fechar' }, { authorizedBy: 'Marcéllo', reason: 'curto' }, { authorizedBy: 'Marcéllo', reason: 'Pedido do Marcello para fechar', extra: 1 }, 'sim']) {
        const r = await patchOf(router, repo, p.id, { discountPercentGlobal: 30, discountAuthorization: a });
        assert.equal(r.status, 400);
        assert.equal(code(r), 'SVC_DISCOUNT_AUTH_INVALID');
      }
      const teto = await patchOf(router, repo, p.id, { items: [{ ...item, unitPrice: 1000, discountAmount: 1500 }], discountAuthorization: AUTH });
      assert.equal(teto.status, 400);
      assert.equal(code(teto), 'SVC_DISCOUNT_ABSOLUTE_CAP');
      assert.equal(stored(repo, p.id).items[0].discountPercent ?? 0, 0);
      assert.equal(logs(repo, 'SVC_DISCOUNT_OVERRIDE').length, 0);
    });
  });
});

describe('o que continua sempre recusado', () => {
  it('dono, vendedor, numero, id, totais, exportacao, historico, empresa => 400 e nada muda', async () => {
    await withEnv(sha(TOKEN), async () => {
      const repo = createInMemoryRepository();
      const router = new CrmApiRouter(repo);
      const p = await criada(router);
      const antes = JSON.stringify(stored(repo, p.id));
      for (const campo of ['sellerEmail', 'sellerName', 'sellerUserId', 'ownerId', 'code', 'id', 'totalContractValue', 'monthlyRecurringTotal', 'gestaoClickOrcamentoId', 'gestaoClickExport', 'createdByServiceAccount', 'convertedContractId', 'digitalSignature', 'versionHistory', 'companyName', 'dealId']) {
        const r = await patchOf(router, repo, p.id, { title: 'ok', [campo]: 'x' });
        assert.equal(r.status, 400, campo);
        assert.equal(code(r), 'SVC_FIELD_FORBIDDEN', campo);
      }
      assert.equal(JSON.stringify(stored(repo, p.id)), antes);
    });
  });

  it('sem apagar nem substituir: DELETE e PUT => 403 (própria e GC); /approve 403; sem credencial/env/token errado => 401', async () => {
    await withEnv(sha(TOKEN), async () => {
      const repo = createInMemoryRepository();
      const router = new CrmApiRouter(repo);
      const p = await criada(router);
      const gc = gcProposal(repo);
      for (const id of [p.id, String(gc.id)]) {
        assert.equal((await svc(router, 'DELETE', '/api/erp/proposals/' + id)).status, 403);
        assert.equal((await svc(router, 'PUT', '/api/erp/proposals/' + id, { title: 'x' })).status, 403);
        assert.equal((await svc(router, 'PATCH', '/api/erp/proposals/' + id + '/approve', { status: 'APROVADA' })).status, 403);
        assert.ok(stored(repo, id));
      }
      const outro = 'stihub_svc_' + randomBytes(32).toString('base64url');
      assert.equal((await svc(router, 'PATCH', '/api/erp/proposals/' + p.id, { expectedUpdatedAt: 'x', title: 'a' }, outro)).status, 401);
    });
    await withEnv(undefined, async () => {
      const router = new CrmApiRouter(createInMemoryRepository());
      assert.equal((await svc(router, 'PATCH', '/api/erp/proposals/x', { expectedUpdatedAt: 'x', title: 'a' })).status, 401);
    });
  });

  it('borda (middleware): PATCH de proposta passa com token válido; DELETE/PUT não', async () => {
    await withEnv(sha(TOKEN), () => {
      assert.equal(evaluateServiceBearerAtEdge({ method: 'PATCH', pathname: '/api/erp/proposals/prop-1', token: TOKEN }).allowed, true);
      assert.equal(evaluateServiceBearerAtEdge({ method: 'DELETE', pathname: '/api/erp/proposals/prop-1', token: TOKEN }).status, 403);
      assert.equal(evaluateServiceBearerAtEdge({ method: 'PUT', pathname: '/api/erp/proposals/prop-1', token: TOKEN }).status, 403);
    });
  });
});

describe('sales-agent-proposal-edit (funções puras)', () => {
  it('sanitize: valida tipos e limites; status/justificativa/autorização aceitos; vazio recusado', () => {
    assert.equal(sanitizeSalesAgentProposalPatch({ expectedUpdatedAt: 'v1', commercialNotes: 'texto' }).ok, true);
    assert.equal(sanitizeSalesAgentProposalPatch({ expectedUpdatedAt: 'v1', status: 'ENVIADA' }).ok, true);
    for (const ruim of [{ contractMonths: 0 }, { contractMonths: 1.5 }, { shippingCost: -1 }, { validUntil: '31/12/2026' }, { items: [] }, { items: [{ description: 'x', quantity: 1, unitPrice: -5 }] }, { title: '' }, { discountPercentGlobal: 101 }]) {
      assert.equal(sanitizeSalesAgentProposalPatch({ expectedUpdatedAt: 'v1', ...ruim }).ok, false, JSON.stringify(ruim));
    }
    assert.equal(sanitizeSalesAgentProposalPatch({ expectedUpdatedAt: 'v1' }).ok, false);
  });
  it('escopo, transição e desconto', () => {
    assert.equal(checkSalesAgentProposalScope(null).ok, false);
    assert.equal(checkSalesAgentProposalScope({ id: 'prop-gc-1', status: 'ENVIADA' }).ok, true);
    assert.equal(checkSalesAgentProposalScope({ createdByServiceAccount: true, status: 'APROVADA' }).ok, true);
    assert.equal(checkSalesAgentProposalScope({ id: 'prop-1', status: 'RASCUNHO' }).ok, false);
    assert.equal(checkSalesAgentStatusChange({ status: 'RASCUNHO' }, 'APROVADA').ok, true);
    assert.equal(checkSalesAgentStatusChange({ status: 'APROVADA' }, 'APROVADA').ok, true);
    assert.equal(checkSalesAgentStatusChange({ status: 'RASCUNHO' }, 'CONVERTIDA_CONTRATO').ok, false);
    assert.equal(checkSalesAgentStatusChange({ status: 'CONVERTIDA_CONTRATO' }, 'ENVIADA').ok, false);
    assert.equal(checkSalesAgentDiscount({ items: [{ id: 'a', quantity: 1, unitPrice: 90 }] }, { items: [{ id: 'a', unitPrice: 100 }] }).ok, true);
    assert.equal(checkSalesAgentDiscount({ items: [{ id: 'a', quantity: 1, unitPrice: 89 }] }, { items: [{ id: 'a', unitPrice: 100 }] }).ok, false);
    assert.equal(checkSalesAgentDiscount({ items: [{ id: 'a', quantity: 1, unitPrice: 50 }] }, { items: [{ id: 'a', unitPrice: 100 }] }, { authorizedBy: 'Marcéllo', reason: 'Pedido do Marcello x' }).ok, true);
    assert.ok(Array.isArray(salesAgentEditWarnings({ status: 'APROVADA' }, false)));
  });
});

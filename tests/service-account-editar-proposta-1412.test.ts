// ============================================================================
// STI-hub — CISO 14/12/2026: conta de servico "Assistente de Vendas" EDITA propostas (PATCH).
// Escopo minimo: so as que ela criou, so RASCUNHO, nunca aceita/convertida/exportada, sem dono/numero/
// situacao, dentro da alcada de desconto, com auditoria da conta de servico. Sem apagar (DELETE/PUT 403).
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createInMemoryRepository } from '../src/db/repository';
import { CrmApiRouter } from '../src/api/router';
import { evaluateServiceBearerAtEdge, hashServiceToken, SALES_AGENT_ACTOR_NAME, SALES_AGENT_TOKEN_ENV } from '../src/app/lib/service-account';
import { checkSalesAgentDiscount, checkSalesAgentProposalEditable, sanitizeSalesAgentProposalPatch } from '../src/modules/erp/sales-agent-proposal-edit';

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

describe('conta de servico edita proposta (PATCH): caminho feliz e auditoria', () => {
  it('edita RASCUNHO criado pela conta: campos permitidos gravados, dono/numero/situacao intactos, versao e auditoria com a conta de servico', async () => {
    await withEnv(sha(TOKEN), async () => {
      const repo = createInMemoryRepository();
      const router = new CrmApiRouter(repo);
      const p = await criada(router);
      const antes = stored(repo, p.id);
      const r = await svc(router, 'PATCH', '/api/erp/proposals/' + p.id, {
        expectedUpdatedAt: antes.updatedAt, title: 'Locação revisada', paymentCondition: 'Boleto 30 dias', shippingCost: 120, commercialNotes: 'Cliente pediu frete.',
        items: [item, { id: 'it-2', description: 'Despesas de locomoção', quantity: 1, unitPrice: 2800, itemType: 'SERVICE', fiscalNature: 'SERVICO_TECNICO_TI_TELECOM', isRecurring: false }],
      });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const d = stored(repo, p.id);
      assert.equal(d.items.length, 2);
      assert.equal(d.title.includes('Locação revisada'), true);
      assert.equal(d.shippingCost, 120);
      assert.equal(d.status, 'RASCUNHO');
      assert.equal(d.code, antes.code);
      assert.equal(d.sellerEmail, antes.sellerEmail);
      assert.equal(d.sellerUserId, antes.sellerUserId);
      assert.equal(d.createdByServiceAccount, true);
      assert.match(String(d.commercialNotes), /Criada por Assistente de Vendas \(serviço\)/, 'marca de origem preservada');
      const ult = d.versionHistory![d.versionHistory!.length - 1];
      assert.equal(ult.savedBy, SALES_AGENT_ACTOR_NAME);
      assert.match(String(ult.changeSummary), /^Via Assistente de Vendas \(serviço\): alterou /);
      const body = r.body as { data: Prop };
      assert.equal('versionHistory' in body.data, false, 'resposta sem histórico/assinatura');
      const audit = repo.listSecurityAuditLogs(10).logs.find((l) => l.action === 'SVC_PATCH');
      assert.ok(audit && audit.status === 'SUCCESS' && audit.actorEmail.endsWith('@servico.sti-hub'));
      assert.match(audit.details, new RegExp('atualizado=' + p.id + '; campos=.*title'));
    });
  });

  it('controle de versão: expectedUpdatedAt obrigatório (400) e desatualizado (409), sem gravar', async () => {
    await withEnv(sha(TOKEN), async () => {
      const repo = createInMemoryRepository();
      const router = new CrmApiRouter(repo);
      const p = await criada(router);
      const sem = await svc(router, 'PATCH', '/api/erp/proposals/' + p.id, { title: 'X' });
      assert.equal(sem.status, 400);
      assert.equal((sem.body as { code: string }).code, 'SVC_EXPECTED_VERSION_REQUIRED');
      const velho = await svc(router, 'PATCH', '/api/erp/proposals/' + p.id, { title: 'X', expectedUpdatedAt: '2020-01-01T00:00:00.000Z' });
      assert.equal(velho.status, 409);
      assert.equal(stored(repo, p.id).title.includes('X'), false);
    });
  });
});

describe('conta de servico edita proposta: o que é sempre recusado', () => {
  it('campos fora da allowlist (dono, número, situação, totais, exportação, id, flags) => 400 e nada muda', async () => {
    await withEnv(sha(TOKEN), async () => {
      const repo = createInMemoryRepository();
      const router = new CrmApiRouter(repo);
      const p = await criada(router);
      const antes = JSON.stringify(stored(repo, p.id));
      for (const campo of ['status', 'sellerEmail', 'sellerName', 'sellerUserId', 'code', 'id', 'totalContractValue', 'monthlyRecurringTotal', 'gestaoClickOrcamentoId', 'gestaoClickExport', 'createdByServiceAccount', 'convertedContractId', 'digitalSignature', 'versionHistory', 'approvalJustification', 'companyName', 'dealId']) {
        const r = await svc(router, 'PATCH', '/api/erp/proposals/' + p.id, { expectedUpdatedAt: stored(repo, p.id).updatedAt, title: 'ok', [campo]: 'x' });
        assert.equal(r.status, 400, campo);
        assert.equal((r.body as { code: string }).code, 'SVC_FIELD_FORBIDDEN', campo);
      }
      assert.equal(JSON.stringify(stored(repo, p.id)), antes);
    });
  });

  it('só propostas criadas pela conta (outras: 404 neutro); só RASCUNHO; aceita, convertida e exportada: 409', async () => {
    await withEnv(sha(TOKEN), async () => {
      const repo = createInMemoryRepository();
      const router = new CrmApiRouter(repo);
      const humana = repo.createProposal({ title: 'Humana', companyName: 'C', status: 'RASCUNHO', items: [{ ...item }] } as never);
      const rh = await svc(router, 'PATCH', '/api/erp/proposals/' + humana.id, { expectedUpdatedAt: humana.updatedAt, title: 'Hack' });
      assert.equal(rh.status, 404);
      const inexistente = await svc(router, 'PATCH', '/api/erp/proposals/prop-nao-existe', { expectedUpdatedAt: 'x', title: 'Hack' });
      assert.equal(inexistente.status, 404);
      assert.deepEqual(rh.body, inexistente.body, 'mesma resposta: não revela existência');
      const casos: Array<[string, Prop, number, string]> = [
        ['ENVIADA', { status: 'ENVIADA' }, 409, 'SVC_PROPOSAL_NOT_DRAFT'],
        ['EM_NEGOCIACAO', { status: 'EM_NEGOCIACAO' }, 409, 'SVC_PROPOSAL_NOT_DRAFT'],
        ['APROVADA', { status: 'APROVADA' }, 409, 'SVC_PROPOSAL_NOT_DRAFT'],
        ['CONVERTIDA', { status: 'CONVERTIDA_CONTRATO' }, 409, 'SVC_PROPOSAL_NOT_DRAFT'],
        ['RECUSADA', { status: 'RECUSADA' }, 409, 'SVC_PROPOSAL_NOT_DRAFT'],
        ['rascunho com contrato', { convertedContractId: 'ctr-1' }, 409, 'SVC_PROPOSAL_LOCKED'],
        ['rascunho com aceite', { digitalSignature: { signedAt: '2026-12-01T00:00:00Z' } }, 409, 'SVC_PROPOSAL_LOCKED'],
        ['exportada (id GC)', { gestaoClickOrcamentoId: '99' }, 409, 'SVC_PROPOSAL_EXPORTED'],
        ['exportada (SYNCED)', { gestaoClickExport: { origin: 'STI_HUB', status: 'SYNCED', orcamentoId: null, attempts: 1, log: [] } }, 409, 'SVC_PROPOSAL_EXPORTED'],
      ];
      for (const [rotulo, extra, status, code] of casos) {
        const p = await criada(router);
        const salva = stored(repo, p.id);
        Object.assign(salva, extra);
        const r = await svc(router, 'PATCH', '/api/erp/proposals/' + p.id, { expectedUpdatedAt: salva.updatedAt, title: 'Hack' });
        assert.equal(r.status, status, rotulo);
        assert.equal((r.body as { code: string }).code, code, rotulo);
        assert.equal(salva.title.includes('Hack'), false, rotulo);
      }
    });
  });

  it('alçada de desconto: reduzir preço/desconto acima de 10% => 403; dentro do limite passa', async () => {
    await withEnv(sha(TOKEN), async () => {
      const repo = createInMemoryRepository();
      const router = new CrmApiRouter(repo);
      const p = await criada(router);
      const patch = (extra: Prop) => svc(router, 'PATCH', '/api/erp/proposals/' + p.id, { expectedUpdatedAt: stored(repo, p.id).updatedAt, ...extra });
      for (const extra of [
        { items: [{ ...item, unitPrice: 850 }] },
        { items: [{ ...item, discountPercent: 25 }] },
        { items: [{ ...item, discountAmount: 300 }] },
        { discountPercentGlobal: 15 },
        { discountAmount: 500 },
      ]) {
        const r = await patch(extra);
        assert.equal(r.status, 403, JSON.stringify(extra));
        assert.equal((r.body as { code: string }).code, 'SVC_DISCOUNT_ABOVE_LIMIT');
      }
      assert.equal(stored(repo, p.id).items[0].unitPrice, 1000);
      assert.equal((await patch({ items: [{ ...item, unitPrice: 920 }] })).status, 200);
      assert.equal((await patch({ discountPercentGlobal: 10 })).status, 200);
      assert.equal((await patch({ items: [{ ...item, unitPrice: 1500 }] })).status, 200, 'aumentar preço não é desconto');
    });
  });

  it('sem apagar nem substituir: DELETE e PUT => 403; sem credencial/env => 401; token errado => 401', async () => {
    await withEnv(sha(TOKEN), async () => {
      const repo = createInMemoryRepository();
      const router = new CrmApiRouter(repo);
      const p = await criada(router);
      assert.equal((await svc(router, 'DELETE', '/api/erp/proposals/' + p.id)).status, 403);
      assert.equal((await svc(router, 'PUT', '/api/erp/proposals/' + p.id, { title: 'x' })).status, 403);
      assert.equal((await svc(router, 'PATCH', '/api/erp/proposals/' + p.id + '/approve', { status: 'APROVADA' })).status, 403);
      assert.ok(stored(repo, p.id));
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
  it('sanitize: valida tipos e limites; mantém a marca de origem nas observações', () => {
    const ok = sanitizeSalesAgentProposalPatch({ expectedUpdatedAt: 'v1', commercialNotes: 'texto' });
    assert.equal(ok.ok, true);
    assert.match(String(ok.ok && ok.patch.commercialNotes), /Criada por Assistente de Vendas/);
    for (const ruim of [{ contractMonths: 0 }, { contractMonths: 1.5 }, { shippingCost: -1 }, { validUntil: '31/12/2026' }, { items: [] }, { items: [{ description: 'x', quantity: 1, unitPrice: -5 }] }, { title: '' }, { discountPercentGlobal: 101 }]) {
      const r = sanitizeSalesAgentProposalPatch({ expectedUpdatedAt: 'v1', ...ruim });
      assert.equal(r.ok, false, JSON.stringify(ruim));
    }
    assert.equal(sanitizeSalesAgentProposalPatch({ expectedUpdatedAt: 'v1' }).ok, false, 'patch vazio');
  });
  it('gate e desconto', () => {
    assert.equal(checkSalesAgentProposalEditable(null).ok, false);
    assert.equal(checkSalesAgentProposalEditable({ createdByServiceAccount: true, status: 'RASCUNHO' }).ok, true);
    assert.equal(checkSalesAgentProposalEditable({ commercialNotes: 'x Criada por Assistente de Vendas (serviço).', status: 'rascunho' }).ok, true);
    assert.equal(checkSalesAgentDiscount({ items: [{ id: 'a', quantity: 1, unitPrice: 90 }] }, { items: [{ id: 'a', unitPrice: 100 }] }).ok, true);
    assert.equal(checkSalesAgentDiscount({ items: [{ id: 'a', quantity: 1, unitPrice: 89 }] }, { items: [{ id: 'a', unitPrice: 100 }] }).ok, false);
  });
});

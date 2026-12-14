// ============================================================================
// STI-hub — "Número da Proposta" e "Link da Proposta" do negócio são somente leitura
// (só o vínculo com a proposta do ERP os preenche) + abertura do fluxo de ganho só com vínculo real.
// Sem rede, sem Postgres, sem e-mail real.
// ============================================================================
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { CrmApiRouter } from '../src/api/router';
import { createInMemoryRepository } from '../src/db/repository';
import { DEAL_PROPOSAL_DERIVED_KEYS, sanitizeDealWriteBody } from '../src/modules/deals/deal-proposal-fields';
import { MemoryWonWorkflowStore } from '../src/modules/deals/won-workflow';
import { openFlowAvailability } from '../src/app/lib/won-workflow-ui';
import { collectAssociatedContacts } from '../src/app/lib/assoc-record-card';
import { buildProposalCopyDraft } from '../src/app/lib/proposal-copy';
import type { ErpCommercialProposal } from '../src/db/types';

const src = (...p: string[]) => readFileSync(join(process.cwd(), ...p), 'utf8');
const saved: Record<string, string | undefined> = {};
before(() => {
  saved.S = process.env.STI_HUB_SESSION_SECRET;
  process.env.STI_HUB_SESSION_SECRET = process.env.STI_HUB_SESSION_SECRET || 's'.repeat(48);
});
after(() => {
  if (saved.S === undefined) delete process.env.STI_HUB_SESSION_SECRET;
  else process.env.STI_HUB_SESSION_SECRET = saved.S;
});

const adminToken = () =>
  signStiHubSessionToken({
    uid: 'usr-admin-ro', email: 'admin.ro@setatelecom.com.br', name: 'Admin', roleId: 'SUPER_ADMIN', scope: 'TODOS',
    enabledModules: ['CRM', 'ERP', 'CHAMADOS'], moduleAccess: { crm: true, erp: true, chamados: true },
    mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR', erpRole: 'ERP_ADMIN',
    iat: Date.now() - 1000, exp: Date.now() + 3_600_000,
  } as Parameters<typeof signStiHubSessionToken>[0]);

function setup() {
  const repo = createInMemoryRepository();
  const router = new CrmApiRouter(repo, { wonWorkflow: { store: new MemoryWonWorkflowStore() } });
  const token = adminToken();
  const call = (method: string, path: string, body: Record<string, unknown> = {}) =>
    router.dispatch({ method, path, query: { _fromHttpBridge: '1', _sessionToken: token }, body });
  return { repo, call };
}

describe('sanitizeDealWriteBody (puro)', () => {
  it('descarta as 7 grafias no topo e em customProperties', () => {
    const body: Record<string, unknown> = { title: 'x' };
    const cp: Record<string, unknown> = { solutionTag: 'PABX' };
    for (const k of DEAL_PROPOSAL_DERIVED_KEYS) {
      body[k] = 'FORJADO';
      cp[k] = 'FORJADO';
    }
    body.customProperties = cp;
    const r = sanitizeDealWriteBody(body, { customProperties: {} });
    for (const k of DEAL_PROPOSAL_DERIVED_KEYS) assert.equal(k in r.body, false, k);
    assert.deepEqual(r.body.customProperties, { solutionTag: 'PABX' });
    assert.equal(r.ignored.length, DEAL_PROPOSAL_DERIVED_KEYS.length * 2);
  });

  it('preserva o valor do servidor (updateDeal substitui customProperties inteiro)', () => {
    const r = sanitizeDealWriteBody(
      { customProperties: { proposalNumber: '9999', link_da_proposta: 'http://evil', outro: 1 } },
      { customProperties: { proposalNumber: '4711', link_da_proposta: '/proposta/p1', outro: 0 } }
    );
    assert.deepEqual(r.body.customProperties, { outro: 1, proposalNumber: '4711', link_da_proposta: '/proposta/p1' });
    assert.deepEqual(r.ignored.sort(), ['customProperties.link_da_proposta', 'customProperties.proposalNumber']);
  });

  it('reenviar o mesmo valor (a tela manda o objeto inteiro) não conta como tentativa', () => {
    const r = sanitizeDealWriteBody(
      { customProperties: { proposalNumber: '4711', x: 2 } },
      { customProperties: { proposalNumber: '4711' } }
    );
    assert.deepEqual(r.ignored, []);
    assert.deepEqual(r.body.customProperties, { proposalNumber: '4711', x: 2 });
  });

  it('corpo sem customProperties não ganha customProperties', () => {
    const r = sanitizeDealWriteBody({ title: 'a' }, { customProperties: { proposalNumber: '1' } });
    assert.equal('customProperties' in r.body, false);
  });
});

describe('API de negócios ignora Número/Link da Proposta vindos do usuário', () => {
  it('POST /api/deals: campos ignorados e não gravados', async () => {
    const { call } = setup();
    const r = await call('POST', '/api/deals', {
      title: 'Novo', value: 100, proposalNumber: '1234', proposalLink: 'https://x',
      customProperties: { numero_da_proposta: '1234', link_da_proposta: 'https://x', solutionTag: 'A' },
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const body = r.body as { data: { id: string; customProperties: Record<string, unknown> } & Record<string, unknown>; ignoredFields?: string[] };
    assert.equal('proposalNumber' in body.data, false);
    assert.equal('proposalLink' in body.data, false);
    assert.equal(body.data.customProperties.numero_da_proposta, undefined);
    assert.equal(body.data.customProperties.link_da_proposta, undefined);
    assert.equal(body.data.customProperties.solutionTag, 'A');
    assert.ok((body.ignoredFields || []).includes('customProperties.link_da_proposta'));
  });

  it('PATCH/PUT /api/deals/:id: valores do servidor preservados, edição de outros campos segue funcionando', async () => {
    const { repo, call } = setup();
    const deal = repo.createDeal({
      title: 'Com vínculo', value: 10,
      customProperties: { proposalNumber: '4711', link_da_proposta: '/proposta/p1', solutionTag: 'A' },
    } as never);
    const patch = await call('PATCH', `/api/deals/${deal.id}`, {
      title: 'Renomeado', proposalNumber: '0001', proposalLink: 'http://evil',
      customProperties: { proposalNumber: '0001', link_da_proposta: 'http://evil', solutionTag: 'B' },
    });
    assert.equal(patch.status, 200, JSON.stringify(patch.body));
    const after1 = repo.getDealById(deal.id)!;
    assert.equal(after1.title, 'Renomeado');
    assert.equal(after1.customProperties?.solutionTag, 'B');
    assert.equal(after1.customProperties?.proposalNumber, '4711');
    assert.equal(after1.customProperties?.link_da_proposta, '/proposta/p1');
    assert.equal('proposalNumber' in (after1 as unknown as Record<string, unknown>), false);
    assert.ok(((patch.body as { ignoredFields?: string[] }).ignoredFields || []).length >= 2);

    const put = await call('PUT', `/api/deals/${deal.id}`, { customProperties: { proposalCode: '7', solutionTag: 'C' } });
    assert.equal(put.status, 200);
    const after2 = repo.getDealById(deal.id)!;
    assert.equal(after2.customProperties?.proposalCode, undefined);
    assert.equal(after2.customProperties?.proposalNumber, '4711');
    assert.equal(after2.customProperties?.solutionTag, 'C');
  });

  it('negócio sem número/link: PATCH não cria os campos', async () => {
    const { repo, call } = setup();
    const deal = repo.createDeal({ title: 'Sem vínculo', value: 10 } as never);
    const r = await call('PATCH', `/api/deals/${deal.id}`, { customProperties: { link_da_proposta: 'http://evil', proposalNumber: '1' } });
    assert.equal(r.status, 200);
    const d = repo.getDealById(deal.id)!;
    assert.equal(d.customProperties?.link_da_proposta, undefined);
    assert.equal(d.customProperties?.proposalNumber, undefined);
  });
});

describe('Fluxo de ganho: vínculo real (proposalId), não número/link exibidos', () => {

  it('negócio com número/link preenchidos mas sem vínculo => 409 NO_PROPOSAL', async () => {
    const { repo, call } = setup();
    const deal = repo.createDeal({
      title: 'Foxconn (Cópia)', value: 11990,
      customProperties: { proposalNumber: '4735', link_da_proposta: 'https://sti-hub.setatelecom.com.br/proposta/prop-x' },
    } as never);
    const r = await call('POST', `/api/deals/${deal.id}/won-workflow`, {});
    assert.equal(r.status, 409);
    assert.equal((r.body as { code?: string }).code, 'NO_PROPOSAL');
  });
});

describe('openFlowAvailability: só oferece abrir com proposta vinculada E etapa de ganho', () => {
  it('sem proposta => desabilitado com orientação de criar/vincular', () => {
    const r = openFlowAvailability({ hasLinkedProposal: false, dealWon: true });
    assert.equal(r.enabled, false);
    assert.match(r.guidance || '', /Criar proposta/);
  });
  it('com proposta mas fora de Ganho => desabilitado', () => {
    const r = openFlowAvailability({ hasLinkedProposal: true, dealWon: false });
    assert.equal(r.enabled, false);
    assert.match(r.guidance || '', /etapa de ganho/);
  });
  it('proposta + Ganho => habilitado', () => {
    assert.deepEqual(openFlowAvailability({ hasLinkedProposal: true, dealWon: true }), { enabled: true, guidance: null });
  });
});

describe('Ficha do negócio (código-fonte)', () => {
  const drawer = src('src', 'app', 'components', 'DealRecordDrawer.tsx');
  it('Número/Link da proposta vêm só da proposta vinculada ao negócio, nunca de proposals[0]', () => {
    assert.equal(/proposals\[0\]/.test(drawer), false);
    assert.match(drawer, /resolveDealLinkedProposal\(deal, proposals\)/);
  });
  it('linhas Número/Link da Proposta são somente leitura', () => {
    const block = drawer.slice(drawer.indexOf('{aboutRowsAll.map'), drawer.indexOf('fieldKey="description"'));
    assert.match(block, /readOnly/);
    assert.doesNotMatch(block, /onSave/);
  });
  it('selects de pipeline e etapa têm title e truncam', () => {
    for (const id of ['deal-pipeline-select', 'deal-stage-select']) {
      const i = drawer.indexOf(`data-testid="${id}"`);
      const chunk = drawer.slice(i, i + 500);
      assert.match(chunk, /title=\{/);
      assert.match(chunk, /truncate/);
    }
  });
  it('painel do fluxo recebe vínculo e etapa de ganho', () => {
    assert.match(drawer, /hasLinkedProposal=/);
    assert.match(drawer, /dealWon=/);
    const panel = src('src', 'app', 'components', 'DealWonWorkflowPanel.tsx');
    assert.match(panel, /disabled=\{busy \|\| !openAvail\.enabled\}/);
  });
});

describe('Cópia de orçamento não herda número/vínculo', () => {
  it('proposalNumber e dealId não são copiados', () => {
    const source = {
      id: 'prop-1', code: '4732', title: 'Orçamento', budgetType: 'PRODUTOS', status: 'ENVIADA', items: [],
      dealId: 'deal-1', proposalNumber: '4732', companyName: 'Foxconn',
    } as unknown as ErpCommercialProposal;
    const copy = buildProposalCopyDraft(source, { nextCode: '4735', now: new Date('2026-12-01T12:00:00Z'), newId: 'prop-copy-1' }) as unknown as Record<string, unknown>;
    assert.equal(copy.dealId, null);
    assert.equal(copy.proposalNumber, undefined);
    assert.equal(copy.code, '4735');
  });
});

describe('Contatos associados: dedupe por id', () => {
  it('o mesmo contato por três caminhos aparece uma vez; dois registros distintos são mantidos (sem merge)', () => {
    const a = { id: 'c1', firstName: 'Paulo', lastName: 'Cunha', email: 'p@x.com', phone: '1', jobTitle: 'Diretor', companyId: 'co1' };
    const stub = { id: 'c2', firstName: 'Paulo', lastName: 'Cunha', companyId: 'co1' };
    const list = collectAssociatedContacts({
      dealContact: a as unknown as { id: string }, dealContactId: 'c1', dealCompanyId: 'co1', extraIds: ['c1'], contacts: [a, stub] as unknown as Array<{ id: string }>,
    });
    assert.deepEqual(list.map((c) => c.id), ['c1', 'c2']);
  });
});

// ---------------------------------------------------------------------------
// CISO 14/12: journal/reconcile, vínculo proposalId, customProperties inválido, link seguro e pipeline/etapa.
// ---------------------------------------------------------------------------
import { safeDealProposalHref, checkDealPlacement } from '../src/modules/deals/deal-proposal-fields';

const fut = () => new Date(Date.now() + 60_000).toISOString();

describe('CISO 14/12: journal do navegador não altera Número/Link/vínculo da proposta', () => {
  it('reconcile: upsertedDeals não troca número/link nem proposalId de negócio existente', async () => {
    const { repo, call } = setup();
    const deal = repo.createDeal({
      title: 'Ganho', value: 10, proposalId: 'prop-ok',
      customProperties: { proposalId: 'prop-ok', proposalNumber: '4711', link_da_proposta: '/proposta/p1' },
    } as never);
    const forged = { ...deal, updatedAt: fut(), proposalId: 'prop-alheia', customProperties: { proposalId: 'prop-alheia', proposalNumber: '0001', link_da_proposta: 'javascript:alert(1)', solutionTag: 'Z' } };
    const r1 = await call('POST', '/api/state/reconcile', { journal: { upsertedDeals: [forged] } });
    assert.equal(r1.status, 200);
    const d1 = repo.getDealById(deal.id)!;
    assert.equal(d1.customProperties?.proposalNumber, '4711');
    assert.equal(d1.customProperties?.link_da_proposta, '/proposta/p1');
    assert.equal(d1.customProperties?.proposalId, 'prop-ok');
    assert.equal(d1.proposalId, 'prop-ok');
    assert.equal(d1.customProperties?.solutionTag, 'Z');
    // Journal levado junto num PATCH (_reconcileJournal) também não passa.
    const r2 = await call('PATCH', `/api/deals/${deal.id}`, { title: 'Ganho 2', _reconcileJournal: { upsertedDeals: [{ ...forged, updatedAt: new Date(Date.now() + 120_000).toISOString() }] } });
    assert.equal(r2.status, 200);
    const d2 = repo.getDealById(deal.id)!;
    assert.equal(d2.customProperties?.link_da_proposta, '/proposta/p1');
    assert.equal(d2.proposalId, 'prop-ok');
  });

  it('journal não cria negócio novo com número/link/vínculo forjados', async () => {
    const { repo, call } = setup();
    const r = await call('POST', '/api/bootstrap', { _reconcileJournal: { upsertedDeals: [{ id: 'deal-novo-journal', title: 'N', value: 1, updatedAt: fut(), proposalId: 'prop-x', customProperties: { proposalId: 'prop-x', link_da_proposta: 'javascript:alert(2)', proposalNumber: '9' } }] } });
    assert.equal(r.status, 200);
    const d = repo.getDealById('deal-novo-journal');
    if (d) {
      assert.equal(d.customProperties?.link_da_proposta, undefined);
      assert.equal(d.customProperties?.proposalNumber, undefined);
      assert.equal(d.customProperties?.proposalId, undefined);
      assert.equal(d.proposalId ?? null, null);
    }
  });

  it('journal com customProperties null não apaga número/link gravados', async () => {
    const { repo, call } = setup();
    const deal = repo.createDeal({ title: 'G', value: 10, customProperties: { proposalNumber: '4711', link_da_proposta: '/proposta/p1' } } as never);
    await call('POST', '/api/state/reconcile', { journal: { upsertedDeals: [{ ...deal, updatedAt: fut(), customProperties: null }] } });
    const d = repo.getDealById(deal.id)!;
    assert.equal(d.customProperties?.proposalNumber, '4711');
    assert.equal(d.customProperties?.link_da_proposta, '/proposta/p1');
  });
});

describe('CISO 14/12: PATCH não contorna o somente leitura', () => {
  it('customProperties null/string/array é descartado e preserva o gravado', async () => {
    for (const cp of [null, 'x', []]) {
      const { repo, call } = setup();
      const deal = repo.createDeal({ title: 'G', value: 10, customProperties: { proposalNumber: '4711', link_da_proposta: '/proposta/p1' } } as never);
      const r = await call('PATCH', `/api/deals/${deal.id}`, { customProperties: cp });
      assert.equal(r.status, 200);
      const d = repo.getDealById(deal.id)!;
      assert.equal(d.customProperties?.proposalNumber, '4711', JSON.stringify(cp));
      assert.equal(d.customProperties?.link_da_proposta, '/proposta/p1', JSON.stringify(cp));
    }
  });

  it('proposalId (vínculo) não é trocado nem removido por PATCH/PUT', async () => {
    const { repo, call } = setup();
    const deal = repo.createDeal({ title: 'V', value: 10, proposalId: 'prop-ok', customProperties: { proposalId: 'prop-ok', solutionTag: 'A' } } as never);
    const r = await call('PATCH', `/api/deals/${deal.id}`, { proposalId: 'prop-alheia', customProperties: { proposalId: 'prop-alheia', solutionTag: 'B' } });
    assert.equal(r.status, 200);
    let d = repo.getDealById(deal.id)!;
    assert.equal(d.proposalId, 'prop-ok');
    assert.equal(d.customProperties?.proposalId, 'prop-ok');
    assert.equal(d.customProperties?.solutionTag, 'B');
    const r2 = await call('PUT', `/api/deals/${deal.id}`, { customProperties: { solutionTag: 'C' } });
    assert.equal(r2.status, 200);
    d = repo.getDealById(deal.id)!;
    assert.equal(d.customProperties?.proposalId, 'prop-ok');
  });

  it('grafias alternativas (maiúsculas/espaços) não gravam número/link', async () => {
    const { repo, call } = setup();
    const deal = repo.createDeal({ title: 'G', value: 10, customProperties: {} } as never);
    const r = await call('PATCH', `/api/deals/${deal.id}`, { ProposalNumber: 'X', customProperties: { ProposalNumber: 'X', 'link_da_proposta ': 'javascript:1', LINK_DA_PROPOSTA: 'javascript:1' } });
    assert.equal(r.status, 200);
    const d = repo.getDealById(deal.id)! as unknown as Record<string, unknown> & { customProperties?: Record<string, unknown> };
    assert.equal(d.ProposalNumber, undefined);
    assert.equal(d.customProperties?.ProposalNumber, undefined);
    assert.equal(d.customProperties?.['link_da_proposta '], undefined);
    assert.equal(d.customProperties?.LINK_DA_PROPOSTA, undefined);
  });
});

describe('CISO 14/12: Link da Proposta só interno ou https', () => {
  it('aceita caminho interno e https; bloqueia javascript:, data:, http e //', () => {
    assert.equal(safeDealProposalHref('/proposta/p1'), '/proposta/p1');
    assert.equal(safeDealProposalHref('https://sti-hub.setatelecom.com.br/proposta/p1'), 'https://sti-hub.setatelecom.com.br/proposta/p1');
    for (const bad of ['javascript:alert(1)', ' javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,<script>1</script>', 'http://exemplo.com/x', '//evil.com/x', '/\\evil.com', 'vbscript:x', '', null, 42]) {
      assert.equal(safeDealProposalHref(bad), null, String(bad));
    }
  });
  it('a ficha usa safeDealProposalHref no href do Link da Proposta', () => {
    assert.match(src('src', 'app', 'components', 'DealRecordDrawer.tsx'), /href: safeDealProposalHref\(proposalLink\)/);
  });
});

describe('CISO 14/12: pipeline/etapa validados no servidor', () => {
  const pipes = [
    { id: 'a', stages: [{ id: 'a1' }, { id: 'a2' }] },
    { id: 'b', stages: [{ id: 'b1' }] },
  ];
  it('puro: inválidos e etapa de outro pipeline são recusados', () => {
    assert.equal(checkDealPlacement(pipes, { pipelineId: 'zz' }, null).ok, false);
    assert.equal(checkDealPlacement(pipes, { stageId: 'zz' }, { pipelineId: 'a', stageId: 'a1' }).ok, false);
    assert.equal(checkDealPlacement(pipes, { stageId: 'b1' }, { pipelineId: 'a', stageId: 'a1' }).ok, false);
    assert.equal(checkDealPlacement(pipes, { pipelineId: 'b' }, { pipelineId: 'a', stageId: 'a1' }).ok, false);
    assert.equal(checkDealPlacement(pipes, { pipelineId: 'b', stageId: 'b1' }, { pipelineId: 'a', stageId: 'a1' }).ok, true);
    assert.equal(checkDealPlacement(pipes, { stageId: 'a2' }, { pipelineId: 'a', stageId: 'a1' }).ok, true);
    assert.equal(checkDealPlacement(pipes, { title: 'x' }, null).ok, true);
  });

  it('API: PATCH/POST recusam pipeline/etapa inválidos e etapa de outro pipeline', async () => {
    const { repo, call } = setup();
    const deal = repo.createDeal({ title: 'P', value: 10 } as never);
    const before = { p: deal.pipelineId, s: deal.stageId };
    for (const body of [
      { pipelineId: 'pipe-inexistente', stageId: 'stage-fantasma' },
      { stageId: 'stage-loc-ativa' },
      { pipelineId: 'pipeline-locacao-equipamentos' },
      { pipelineId: 'pipeline-cotacoes-compras', stageId: 'stage-discovery' },
    ]) {
      const r = await call('PATCH', `/api/deals/${deal.id}`, body);
      assert.equal(r.status, 400, JSON.stringify(body));
      const d = repo.getDealById(deal.id)!;
      assert.equal(d.pipelineId, before.p);
      assert.equal(d.stageId, before.s);
    }
    // Etapa escolhida do próprio pipeline de destino (o CSR-4 renomeia as etapas da Locação).
    const loc = repo.listPipelines().find((p) => p.id === 'pipeline-locacao-equipamentos')!;
    const ok = await call('PATCH', `/api/deals/${deal.id}`, { pipelineId: loc.id, stageId: loc.stages[1].id });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(repo.getDealById(deal.id)!.pipelineId, loc.id);
    assert.equal(repo.getDealById(deal.id)!.stageId, loc.stages[1].id);
    const c = await call('POST', '/api/deals', { title: 'X', pipelineId: 'nao-existe', stageId: 'nada' });
    assert.equal(c.status, 400);
  });
});

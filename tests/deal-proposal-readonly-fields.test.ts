// ============================================================================
// STI-hub — "Número da Proposta" e "Link da Proposta" do negócio são EDITÁVEIS (Marcéllo 14/12:
// "so leitura? deve ser editavel"), com validação no servidor, mantendo as proteções do CISO
// (vínculo proposalId, link só http/https, customProperties inválido, pipeline/etapa)
// + abertura do fluxo de ganho só com vínculo real.
// Sem rede, sem Postgres, sem e-mail real.
// ============================================================================
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { CrmApiRouter } from '../src/api/router';
import { createInMemoryRepository } from '../src/db/repository';
import { DEAL_PROPOSAL_DERIVED_KEYS, sanitizeDealWriteBody, validateDealProposalLink, validateDealProposalNumber } from '../src/modules/deals/deal-proposal-fields';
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

describe('sanitizeDealWriteBody (puro): número/link editáveis e validados', () => {
  it('aceita as 7 grafias exatas no topo e em customProperties quando válidas', () => {
    const body: Record<string, unknown> = { title: 'x' };
    const cp: Record<string, unknown> = { solutionTag: 'PABX' };
    for (const k of DEAL_PROPOSAL_DERIVED_KEYS) {
      const link = /link/i.test(k);
      body[k] = link ? 'https://exemplo.com/p' : '4712';
      cp[k] = link ? 'http://exemplo.com/p' : '4713';
    }
    body.customProperties = cp;
    const r = sanitizeDealWriteBody(body, { customProperties: {} });
    assert.equal(r.error, undefined);
    for (const k of DEAL_PROPOSAL_DERIVED_KEYS) assert.equal(k in r.body, true, k);
    assert.equal((r.body.customProperties as Record<string, unknown>).solutionTag, 'PABX');
    assert.deepEqual(r.ignored, []);
  });

  it('link malicioso é recusado (erro) e número inválido também', () => {
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'vbscript:x', '//evil.com', '/proposta/p9', 'ftp://x.com/a']) {
      const r = sanitizeDealWriteBody({ customProperties: { link_da_proposta: bad } }, { customProperties: {} });
      assert.equal(r.code, 'DEAL_PROPOSAL_LINK_INVALID', bad);
    }
    for (const bad of ['<script>', 'a'.repeat(65), { x: 1 }, 'PROP 1; drop']) {
      const r = sanitizeDealWriteBody({ proposalNumber: bad }, { customProperties: {} });
      assert.equal(r.code, 'DEAL_PROPOSAL_NUMBER_INVALID', JSON.stringify(bad));
    }
  });

  it('reenviar o mesmo valor já gravado (caminho interno legado) não é recusado', () => {
    const r = sanitizeDealWriteBody(
      { customProperties: { proposalNumber: '4711', link_da_proposta: '/proposta/p1', x: 2 } },
      { customProperties: { proposalNumber: '4711', link_da_proposta: '/proposta/p1' } }
    );
    assert.equal(r.error, undefined);
    assert.deepEqual(r.body.customProperties, { proposalNumber: '4711', link_da_proposta: '/proposta/p1', x: 2 });
  });

  it('corpo sem customProperties não ganha customProperties', () => {
    const r = sanitizeDealWriteBody({ title: 'a' }, { customProperties: { proposalNumber: '1' } });
    assert.equal('customProperties' in r.body, false);
  });

  it('validadores puros', () => {
    assert.deepEqual(validateDealProposalNumber(' 4735-A/1 '), { ok: true, value: '4735-A/1' });
    assert.equal(validateDealProposalNumber(4711).value, '4711');
    assert.equal(validateDealProposalNumber('').value, '');
    assert.equal(validateDealProposalLink('https://sti-hub.setatelecom.com.br/proposta/p1').ok, true);
    assert.equal(validateDealProposalLink('http://exemplo.com/x').ok, true);
    assert.equal(validateDealProposalLink('https://user:pw@exemplo.com/x').ok, false);
  });
});

describe('API de negócios: Número/Link da Proposta editáveis, com validação', () => {
  it('POST /api/deals: número/link válidos são gravados; link malicioso => 400', async () => {
    const { call } = setup();
    const r = await call('POST', '/api/deals', {
      title: 'Novo', value: 100, proposalNumber: '1234',
      customProperties: { numero_da_proposta: '1234', link_da_proposta: 'https://x.com/p', solutionTag: 'A' },
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const body = r.body as { data: { customProperties: Record<string, unknown> } & Record<string, unknown> };
    assert.equal(body.data.customProperties.numero_da_proposta, '1234');
    assert.equal(body.data.customProperties.link_da_proposta, 'https://x.com/p');
    const bad = await call('POST', '/api/deals', { title: 'Novo 2', customProperties: { link_da_proposta: 'javascript:alert(1)' } });
    assert.equal(bad.status, 400);
  });

  it('PATCH/PUT /api/deals/:id: edita número/link e os outros campos seguem funcionando', async () => {
    const { repo, call } = setup();
    const deal = repo.createDeal({
      title: 'Com vínculo', value: 10,
      customProperties: { proposalNumber: '4711', link_da_proposta: '/proposta/p1', solutionTag: 'A' },
    } as never);
    const patch = await call('PATCH', `/api/deals/${deal.id}`, {
      title: 'Renomeado',
      customProperties: { proposalNumber: '4712', link_da_proposta: 'https://sti-hub.setatelecom.com.br/proposta/p2', solutionTag: 'B' },
    });
    assert.equal(patch.status, 200, JSON.stringify(patch.body));
    const after1 = repo.getDealById(deal.id)!;
    assert.equal(after1.title, 'Renomeado');
    assert.equal(after1.customProperties?.solutionTag, 'B');
    assert.equal(after1.customProperties?.proposalNumber, '4712');
    assert.equal(after1.customProperties?.link_da_proposta, 'https://sti-hub.setatelecom.com.br/proposta/p2');

    const put = await call('PUT', `/api/deals/${deal.id}`, { customProperties: { ...after1.customProperties, proposalCode: '4713', solutionTag: 'C' } });
    assert.equal(put.status, 200, JSON.stringify(put.body));
    const after2 = repo.getDealById(deal.id)!;
    assert.equal(after2.customProperties?.proposalCode, '4713');
    assert.equal(after2.customProperties?.solutionTag, 'C');
  });

  it('PATCH com link malicioso ou número inválido => 400 e nada é gravado', async () => {
    const { repo, call } = setup();
    const deal = repo.createDeal({ title: 'G', value: 10, customProperties: { proposalNumber: '4711', link_da_proposta: '/proposta/p1' } } as never);
    for (const bad of ['javascript:alert(1)', ' javascript:alert(1)', 'data:text/html,<script>1</script>', 'vbscript:x', '//evil.com/x']) {
      const r = await call('PATCH', `/api/deals/${deal.id}`, { title: 'Mudou', customProperties: { link_da_proposta: bad } });
      assert.equal(r.status, 400, bad);
      assert.equal((r.body as { code?: string }).code, 'DEAL_PROPOSAL_LINK_INVALID', bad);
    }
    const top = await call('PUT', `/api/deals/${deal.id}`, { proposalLink: 'javascript:alert(1)' });
    assert.equal(top.status, 400);
    const num = await call('PATCH', `/api/deals/${deal.id}`, { customProperties: { proposalNumber: '<img src=x>' } });
    assert.equal(num.status, 400);
    assert.equal((num.body as { code?: string }).code, 'DEAL_PROPOSAL_NUMBER_INVALID');
    const d = repo.getDealById(deal.id)!;
    assert.equal(d.title, 'G');
    assert.equal(d.customProperties?.link_da_proposta, '/proposta/p1');
    assert.equal(d.customProperties?.proposalNumber, '4711');
  });

  it('negócio sem número/link: PATCH pode preencher os campos', async () => {
    const { repo, call } = setup();
    const deal = repo.createDeal({ title: 'Sem vínculo', value: 10 } as never);
    const r = await call('PATCH', `/api/deals/${deal.id}`, { customProperties: { link_da_proposta: 'https://exemplo.com/p', proposalNumber: '1' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const d = repo.getDealById(deal.id)!;
    assert.equal(d.customProperties?.link_da_proposta, 'https://exemplo.com/p');
    assert.equal(d.customProperties?.proposalNumber, '1');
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
  it('linhas Número/Link da Proposta são editáveis para quem pode editar o negócio', () => {
    const block = drawer.slice(drawer.indexOf('{aboutRowsAll.map'), drawer.indexOf('fieldKey="description"'));
    assert.match(block, /readOnly=\{!editable\}/);
    assert.match(block, /onSave=/);
    assert.match(block, /saveProposalField/);
    assert.equal(/^\s*readOnly\s*$/m.test(block), false);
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
    assert.match(panel, /empty\.action === 'open'/);
    assert.match(panel, /emptyFlowState\(\{ hasLinkedProposal, dealWon/);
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

describe('Journal do navegador: edita Número/Link válidos, nunca o vínculo da proposta', () => {
  it('reconcile: upsertedDeals pode trocar número (válido), descarta link malicioso e nunca troca proposalId', async () => {
    const { repo, call } = setup();
    const deal = repo.createDeal({
      title: 'Ganho', value: 10, proposalId: 'prop-ok',
      customProperties: { proposalId: 'prop-ok', proposalNumber: '4711', link_da_proposta: '/proposta/p1' },
    } as never);
    const forged = { ...deal, updatedAt: fut(), proposalId: 'prop-alheia', customProperties: { proposalId: 'prop-alheia', proposalNumber: '0001', link_da_proposta: 'javascript:alert(1)', solutionTag: 'Z' } };
    const r1 = await call('POST', '/api/state/reconcile', { journal: { upsertedDeals: [forged] } });
    assert.equal(r1.status, 200);
    const d1 = repo.getDealById(deal.id)!;
    assert.equal(d1.customProperties?.proposalNumber, '0001');
    assert.equal(d1.customProperties?.link_da_proposta, '/proposta/p1');
    assert.equal(d1.customProperties?.proposalId, 'prop-ok');
    assert.equal(d1.proposalId, 'prop-ok');
    assert.equal(d1.customProperties?.solutionTag, 'Z');
    // Journal levado junto num PATCH (_reconcileJournal): link válido entra, vínculo não muda.
    const okLink = { ...forged, customProperties: { ...forged.customProperties, link_da_proposta: 'https://exemplo.com/p3' } };
    const r2 = await call('PATCH', `/api/deals/${deal.id}`, { title: 'Ganho 2', _reconcileJournal: { upsertedDeals: [{ ...okLink, updatedAt: new Date(Date.now() + 120_000).toISOString() }] } });
    assert.equal(r2.status, 200);
    const d2 = repo.getDealById(deal.id)!;
    assert.equal(d2.customProperties?.link_da_proposta, 'https://exemplo.com/p3');
    assert.equal(d2.proposalId, 'prop-ok');
    assert.equal(d2.customProperties?.proposalId, 'prop-ok');
  });

  it('journal não cria negócio novo com link malicioso/vínculo forjados', async () => {
    const { repo, call } = setup();
    const r = await call('POST', '/api/bootstrap', { _reconcileJournal: { upsertedDeals: [{ id: 'deal-novo-journal', title: 'N', value: 1, updatedAt: fut(), proposalId: 'prop-x', customProperties: { proposalId: 'prop-x', link_da_proposta: 'javascript:alert(2)', proposalNumber: '9' } }] } });
    assert.equal(r.status, 200);
    const d = repo.getDealById('deal-novo-journal');
    if (d) {
      assert.equal(d.customProperties?.link_da_proposta, undefined);
      assert.equal(d.customProperties?.proposalNumber, '9');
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

describe('Link da Proposta exibido: interno, https ou http', () => {
  it('aceita caminho interno, https e http; bloqueia javascript:, data: e //', () => {
    assert.equal(safeDealProposalHref('/proposta/p1'), '/proposta/p1');
    assert.equal(safeDealProposalHref('https://sti-hub.setatelecom.com.br/proposta/p1'), 'https://sti-hub.setatelecom.com.br/proposta/p1');
    assert.equal(safeDealProposalHref('http://exemplo.com/x'), 'http://exemplo.com/x');
    for (const bad of ['javascript:alert(1)', ' javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,<script>1</script>', '//evil.com/x', '/\\evil.com', 'vbscript:x', '', null, 42]) {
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

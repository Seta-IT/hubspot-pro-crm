// ============================================================================
// STI-hub — Lote 1 das ressalvas CISO (11.5) e pendências 11.6 (t301u).
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { createInMemoryRepository } from './helpers/legacy-proposal-fixtures';
import { CrmApiRouter, TRUSTED_INTERNAL_CONTEXT } from '../src/api/router';
import {
  filterGlobalSearchEntries,
  searchCategoryAllowedByModule,
  SEARCH_CATEGORY_PILLS,
  type SearchResultEntry,
} from '../src/app/components/GlobalHeaderSearch';
import { decodeProposalFromQueryParam } from '../src/app/lib/proposal-share';

const HTTP = { _fromHttpBridge: '1' };

function sessionFor(
  repo: ReturnType<typeof createInMemoryRepository>,
  uid: string,
  extra: Record<string, unknown> = {}
) {
  const rec = repo.findRbacUserRecord(uid, '');
  assert.ok(rec, `usuario seed ${uid}`);
  return signStiHubSessionToken({
    uid: rec!.id,
    email: rec!.email,
    name: rec!.name,
    roleId: rec!.roleId,
    scope: rec!.scope,
    enabledModules: ['CRM', 'ERP', 'CHAMADOS'],
    moduleAccess: { crm: true, erp: true, chamados: true },
    mfaVerified: true,
    mfaMethod: 'TOTP_AUTHENTICATOR',
    iat: Date.now() - 1000,
    exp: Date.now() + 3_600_000,
    ...extra,
  } as Parameters<typeof signStiHubSessionToken>[0]);
}

async function patchProposal(
  router: CrmApiRouter,
  id: string,
  session: string,
  body: Record<string, unknown>
) {
  return router.dispatch({
    method: 'PATCH',
    path: `/api/erp/proposals/${id}`,
    query: { ...HTTP, _sessionToken: session },
    body,
  });
}

describe('11.5 CISO: PATCH bloqueia campos em Aprovada, Convertida e Recusada', () => {
  it('PROPOSAL_LOCKED_STATUSES inclui RECUSADA, APROVADA e CONVERTIDA_CONTRATO', () => {
    assert.deepEqual(
      [...CrmApiRouter.PROPOSAL_LOCKED_STATUSES].sort(),
      ['APROVADA', 'CONVERTIDA_CONTRATO', 'RECUSADA']
    );
    assert.equal(CrmApiRouter.isProposalFieldsLocked('RECUSADA'), true);
    assert.equal(CrmApiRouter.isProposalFieldsLocked('ENVIADA'), false);
  });

  for (const status of ['APROVADA', 'CONVERTIDA_CONTRATO', 'RECUSADA'] as const) {
    it(`sessao nao edita titulo nem itens em ${status}`, async () => {
      const repo = createInMemoryRepository();
      const router = new CrmApiRouter(repo);
      const admin = sessionFor(repo, 'usr-seta-01');
      const created = repo.createProposal({
        title: 'Original',
        companyName: 'Cliente',
        status,
        items: [{ description: 'Item', quantity: 1, unitPrice: 100, itemType: 'PRODUCT', isRecurring: false }],
      } as never);
      const r = await patchProposal(router, created.id, admin, { title: 'Alterado' });
      assert.equal(r.status, 403);
      assert.equal((r.body as { code: string }).code, 'PROPOSAL_FIELDS_LOCKED');
      assert.equal(repo.listProposals().find((p) => p.id === created.id)!.title, 'Original');
    });
  }

  it('admin ainda pode reabrir APROVADA so com status (sem editar campos)', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const admin = sessionFor(repo, 'usr-seta-01');
    const created = repo.createProposal({ title: 'Original', companyName: 'Cliente', status: 'APROVADA', items: [] } as never);
    const r = await patchProposal(router, created.id, admin, { status: 'EM_NEGOCIACAO' });
    assert.equal(r.status, 200);
    assert.equal((r.body as { data: { status: string; title: string } }).data.status, 'EM_NEGOCIACAO');
    assert.equal((r.body as { data: { title: string } }).data.title, 'Original');
  });
});

describe('11.5 CISO: allowlist do PATCH ignora code, companyCnpj e totais', () => {
  it('PATCH com code, companyCnpj e totais forjados nao altera esses campos; totais saem dos itens', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const admin = sessionFor(repo, 'usr-seta-01');
    const created = repo.createProposal({
      title: 'Base',
      companyName: 'Cliente',
      companyCnpj: '11.222.333/0001-81',
      status: 'RASCUNHO',
      contractMonths: 12,
      items: [
        { description: 'Item', quantity: 2, unitPrice: 100, itemType: 'PRODUCT', isRecurring: false, discountPercent: 0, discountAmount: 0 },
      ],
    } as never);
    const before = repo.listProposals().find((p) => p.id === created.id)!;
    const r = await patchProposal(router, created.id, admin, {
      title: 'Base revisada',
      code: 'FORJADO-999',
      companyCnpj: '00.000.000/0001-91',
      productsSubtotal: 1,
      servicesSubtotal: 1,
      monthlyRecurringTotal: 9999,
      oneTimeSetupTotal: 8888,
      totalContractValue: 7777,
      items: [
        { description: 'Item', quantity: 2, unitPrice: 100, itemType: 'PRODUCT', isRecurring: false, discountPercent: 0, discountAmount: 0 },
      ],
    });
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
    const after = (r.body as { data: typeof before }).data;
    assert.equal(after.title, 'Base revisada');
    assert.equal(after.code, before.code);
    assert.equal(after.companyCnpj, '11.222.333/0001-81');
    assert.equal(after.productsSubtotal, 200);
    assert.equal(after.monthlyRecurringTotal, 0);
    assert.equal(after.oneTimeSetupTotal, 200);
    assert.equal(after.totalContractValue, 200);
  });
});

describe('11.5 CISO: pílulas da busca respeitam moduleAccess', () => {
  it('sem ERP nem Chamados, some a pílula de orçamentos e de tickets; empresas seguem visíveis no CRM', () => {
    const onlyCrm = { crm: true, erp: false, chamados: false };
    assert.equal(searchCategoryAllowedByModule('CONTACTS', onlyCrm), true);
    assert.equal(searchCategoryAllowedByModule('COMPANIES', onlyCrm), true);
    assert.equal(searchCategoryAllowedByModule('PROPOSALS', onlyCrm), false);
    assert.equal(searchCategoryAllowedByModule('TICKETS', onlyCrm), false);
    const entries: SearchResultEntry[] = [
      { id: 'CONTACTS:1', entityId: '1', category: 'CONTACTS', system: 'CRM', title: 'Ana', subtitle: '' },
      { id: 'PROPOSALS:1', entityId: 'p1', category: 'PROPOSALS', system: 'ERP', title: '4709', subtitle: '' },
      { id: 'TICKETS:1', entityId: 't1', category: 'TICKETS', system: 'CHAMADOS', title: 'TK-1', subtitle: '' },
    ];
    const res = filterGlobalSearchEntries({
      allEntries: entries,
      query: '',
      systemFilter: 'ALL',
      selectedCategories: [],
      moduleAccess: onlyCrm,
    });
    assert.deepEqual(res.map((e) => e.category), ['CONTACTS']);
  });

  it('page.tsx passa moduleAccess para a busca global', () => {
    const page = readFileSync(join(process.cwd(), 'src/app/page.tsx'), 'utf8');
    assert.match(page, /moduleAccess=\{userModuleAccess\}/);
    assert.equal(SEARCH_CATEGORY_PILLS.some((p) => p.key === 'TICKETS'), true);
  });
});

describe('11.5 CISO: remanescentes da troca de nomes e SKU ITEM-n', () => {
  it('painel em tempo real do ERP nao exibe o nome GestãoClick', () => {
    const src = readFileSync(join(process.cwd(), 'src/app/components/GestaoClickDashboard.tsx'), 'utf8');
    const withoutComments = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const quoted = [...withoutComments.matchAll(/(['"])([^'"\n]{1,200})\1/g)].map((m) => m[2]);
    assert.deepEqual(
      quoted.filter((t) => /Gest[ãa]o\s*Click/i.test(t)),
      []
    );
    assert.match(src, /Importadas do ERP de origem/);
  });

  it('rótulos visíveis de Contatos & Empresas têm parênteses balanceados', () => {
    const files = [
      'src/app/components/ContactsCompaniesTab.tsx',
      'src/app/page.tsx',
      'src/app/lib/rbac.ts',
    ];
    for (const f of files) {
      const src = readFileSync(join(process.cwd(), f), 'utf8');
      for (const line of src.split('\n')) {
        if (!/Contatos\s*&\s*Empresas/.test(line)) continue;
        const opens = (line.match(/\(/g) || []).length;
        const closes = (line.match(/\)/g) || []).length;
        assert.equal(opens, closes, `${f}: ${line.trim()}`);
      }
    }
  });

  it('proposta pública usa SKU de fallback ITEM-n quando o item nao tem código', () => {
    const compact = Buffer.from(
      JSON.stringify({
        n: '4709',
        t: 'Proposta',
        cn: 'Cliente',
        it: [{ d: 'Servidor sem SKU', q: 1, u: 10, ty: 'PRODUCT', r: 0 }],
      })
    ).toString('base64');
    const decoded = decodeProposalFromQueryParam(compact);
    assert.ok(decoded);
    assert.equal(decoded!.items[0].sku, 'ITEM-1');
    const share = readFileSync(join(process.cwd(), 'src/app/lib/proposal-share.ts'), 'utf8');
    assert.match(share, /sku: it\.k \|\| `ITEM-\$\{idx \+ 1\}`/);
  });
});

describe('11.6: título STI HUB Desk Service e portfolioScope nas listas', () => {
  it('DealRecordDrawer usa STI HUB Desk Service no lugar de Tickets/Chamados', () => {
    const src = readFileSync(join(process.cwd(), 'src/app/components/DealRecordDrawer.tsx'), 'utf8');
    assert.match(src, /title: 'STI HUB Desk Service'/);
    assert.equal(src.includes("title: 'Tickets/Chamados'"), false);
  });

  it('GET /api/contacts e /api/deals da sessao aplicam portfolioScope PROPRIOS', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const maria = repo.findRbacUserRecord('usr-seta-03', '')!;
    const sellerTok = sessionFor(repo, 'usr-seta-03');
    const adminTok = sessionFor(repo, 'usr-seta-01');

    const mine = await router.dispatch({
      context: TRUSTED_INTERNAL_CONTEXT,
      method: 'POST',
      path: '/api/contacts',
      body: { firstName: 'Meu', lastName: 'Contato', email: 'meu.contato@example.test', ownerId: maria.id },
    });
    const other = await router.dispatch({
      context: TRUSTED_INTERNAL_CONTEXT,
      method: 'POST',
      path: '/api/contacts',
      body: { firstName: 'Outro', lastName: 'Contato', email: 'outro.contato@example.test', ownerId: 'usr-seta-01' },
    });
    assert.equal(mine.status, 201);
    assert.equal(other.status, 201);
    const mineId = (mine.body as { data: { id: string } }).data.id;
    const otherId = (other.body as { data: { id: string } }).data.id;

    const dealMine = await router.dispatch({
      context: TRUSTED_INTERNAL_CONTEXT,
      method: 'POST',
      path: '/api/deals',
      body: { title: 'Meu negocio', value: 10, ownerId: maria.id },
    });
    const dealOther = await router.dispatch({
      context: TRUSTED_INTERNAL_CONTEXT,
      method: 'POST',
      path: '/api/deals',
      body: { title: 'Outro negocio', value: 99, ownerId: 'usr-seta-01' },
    });
    assert.equal(dealMine.status, 201);
    assert.equal(dealOther.status, 201);
    const dealMineId = (dealMine.body as { data: { id: string } }).data.id;
    const dealOtherId = (dealOther.body as { data: { id: string } }).data.id;

    const contactsSeller = await router.dispatch({
      method: 'GET',
      path: '/api/contacts',
      query: { ...HTTP, _sessionToken: sellerTok },
    });
    assert.equal(contactsSeller.status, 200);
    const sellerContactIds = ((contactsSeller.body as { data: Array<{ id: string }> }).data).map((c) => c.id);
    assert.ok(sellerContactIds.includes(mineId));
    assert.equal(sellerContactIds.includes(otherId), false);

    const contactsAdmin = await router.dispatch({
      method: 'GET',
      path: '/api/contacts',
      query: { ...HTTP, _sessionToken: adminTok },
    });
    const adminContactIds = ((contactsAdmin.body as { data: Array<{ id: string }> }).data).map((c) => c.id);
    assert.ok(adminContactIds.includes(mineId) && adminContactIds.includes(otherId));

    const dealsSeller = await router.dispatch({
      method: 'GET',
      path: '/api/deals',
      query: { ...HTTP, _sessionToken: sellerTok },
    });
    assert.equal(dealsSeller.status, 200);
    const sellerDealIds = ((dealsSeller.body as { data: Array<{ id: string }> }).data).map((d) => d.id);
    assert.ok(sellerDealIds.includes(dealMineId));
    assert.equal(sellerDealIds.includes(dealOtherId), false);
  });
});

// ============================================================================
// STI-hub — Lote 2 (11.1, 11.2 e pendências 11.6): atividades nas fichas,
// e-mail/chamada flutuantes, ordem dos botões por usuário, busca valmir, anexos.
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { createInMemoryRepository } from './helpers/legacy-proposal-fixtures';
import { CrmApiRouter, TRUSTED_INTERNAL_CONTEXT } from '../src/api/router';
import {
  filterGlobalSearchEntries,
  type SearchResultEntry,
} from '../src/app/components/GlobalHeaderSearch';
import {
  ACTIVITY_ATTACHMENT_UNAVAILABLE_REASON,
  DEFAULT_ACTIVITY_BUTTON_ORDER,
  normalizeActivityButtonOrder,
  parseActivityButtonOrderPatch,
} from '../src/app/lib/activity-button-order';
import { buildOriginAssociationPatch, listAssociatedIds } from '../src/app/lib/association-panel';

const HTTP = { _fromHttpBridge: '1' };
const root = (...p: string[]) => join(process.cwd(), ...p);
const src = (...p: string[]) => readFileSync(root(...p), 'utf8');

function sessionFor(repo: ReturnType<typeof createInMemoryRepository>, uid: string, extra: Record<string, unknown> = {}) {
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

describe('Lote 2: ordem dos botões de atividade por usuário', () => {
  it('normaliza ids, remove desconhecidos e completa os faltantes', () => {
    assert.deepEqual(normalizeActivityButtonOrder(['call', 'note', 'note', 'foo']), [
      'call',
      'note',
      'email',
      'task',
      'meeting',
      'more',
    ]);
    assert.deepEqual(normalizeActivityButtonOrder(null), DEFAULT_ACTIVITY_BUTTON_ORDER);
  });

  it('PATCH só aceita a chave activityButtonOrder com ids válidos', () => {
    const bad = parseActivityButtonOrderPatch({ activityButtonOrder: ['note'], homeScreen: 'crm' });
    assert.equal(bad.ok, false);
    const ok = parseActivityButtonOrderPatch({ activityButtonOrder: ['email', 'note'] });
    assert.equal(ok.ok, true);
    if (ok.ok) assert.equal(ok.order[0], 'email');
  });

  it('GET/PATCH /api/me/activity-button-order exige MFA e persiste por usuário', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const admin = sessionFor(repo, 'usr-seta-01');
    const unauth = await router.dispatch({
      method: 'GET',
      path: '/api/me/activity-button-order',
      query: { ...HTTP },
    });
    assert.equal(unauth.status, 401);

    const got = await router.dispatch({
      method: 'GET',
      path: '/api/me/activity-button-order',
      query: { ...HTTP, _sessionToken: admin },
    });
    assert.equal(got.status, 200);
    assert.deepEqual((got.body as { data: { activityButtonOrder: string[] } }).data.activityButtonOrder, DEFAULT_ACTIVITY_BUTTON_ORDER);

    const saved = await router.dispatch({
      method: 'PATCH',
      path: '/api/me/activity-button-order',
      query: { ...HTTP, _sessionToken: admin },
      body: { activityButtonOrder: ['meeting', 'task', 'email', 'call', 'note', 'more'] },
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.deepEqual((saved.body as { data: { activityButtonOrder: string[] } }).data.activityButtonOrder, [
      'meeting',
      'task',
      'email',
      'call',
      'note',
      'more',
    ]);

    const again = await router.dispatch({
      method: 'GET',
      path: '/api/me/activity-button-order',
      query: { ...HTTP, _sessionToken: admin },
    });
    assert.deepEqual((again.body as { data: { activityButtonOrder: string[] } }).data.activityButtonOrder[0], 'meeting');

    const rejected = await router.dispatch({
      method: 'PATCH',
      path: '/api/me/activity-button-order',
      query: { ...HTTP, _sessionToken: admin },
      body: { activityButtonOrder: ['meeting'], homeScreen: 'erp-dashboard' },
    });
    assert.equal(rejected.status, 400);
  });
});

describe('Lote 2: associações nas fichas de contato, empresa e chamado', () => {
  it('contato guarda empresa principal e extras em customProperties', () => {
    const patch = buildOriginAssociationPatch(
      'contact',
      { id: 'ct-1', companyId: null, customProperties: {} },
      'companies',
      ['co-1', 'co-2']
    );
    assert.equal(patch.companyId, 'co-1');
    assert.deepEqual((patch.customProperties as { associatedCompanyIds: string[] }).associatedCompanyIds, ['co-2']);
  });

  it('chamado só persiste os FKs principais (sem customProperties)', () => {
    const patch = buildOriginAssociationPatch(
      'ticket',
      { id: 'sd-1', contactId: null, companyId: null, dealId: null },
      'contacts',
      ['ct-9', 'ct-8']
    );
    assert.equal(patch.contactId, 'ct-9');
    assert.equal(patch.customProperties, undefined);
    const ids = listAssociatedIds('ticket', { id: 'sd-1', contactId: 'ct-9', companyId: 'co-1', dealId: 'd-1' }, 'companies');
    assert.deepEqual(ids, ['co-1']);
  });
});

describe('Lote 2: busca encontra valmir.deus@la.nec.com (sem acento, inclusive e-mail)', () => {
  it('GET /api/contacts acha o e-mail com e sem acento', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const created = await router.dispatch({
      context: TRUSTED_INTERNAL_CONTEXT,
      method: 'POST',
      path: '/api/contacts',
      body: { firstName: 'Válmir', lastName: 'Deus', email: 'valmir.deus@la.nec.com' },
    });
    assert.ok(created.status < 300, JSON.stringify(created.body));
    for (const q of ['valmir.deus@la.nec.com', 'válmir.deus@la.nec.com', 'VALMIR.DEUS@LA.NEC.COM', 'válmir']) {
      const r = await router.dispatch({
        context: TRUSTED_INTERNAL_CONTEXT,
        method: 'GET',
        path: '/api/contacts',
        query: { search: q },
      });
      assert.equal(r.status, 200);
      const rows = (r.body as { data: Array<{ email: string }> }).data;
      assert.ok(rows.some((x) => x.email === 'valmir.deus@la.nec.com'), q);
    }
  });

  it('busca global casa o e-mail completo e a forma acentuada', () => {
    const entry: SearchResultEntry = {
      id: 'CONTACTS:ct-valmir',
      entityId: 'ct-valmir',
      category: 'CONTACTS',
      system: 'CRM',
      title: 'Válmir Deus',
      subtitle: 'Contato • CRM • valmir.deus@la.nec.com',
      searchHaystack: 'Válmir Deus valmir.deus@la.nec.com',
    };
    for (const query of ['valmir.deus@la.nec.com', 'válmir.deus@la.nec.com', 'valmir']) {
      const hits = filterGlobalSearchEntries({
        allEntries: [entry],
        query,
        systemFilter: 'ALL',
        selectedCategories: [],
        moduleAccess: { crm: true, erp: true, chamados: true },
      });
      assert.equal(hits.length, 1, query);
    }
  });
});

describe('Lote 2: fichas reutilizam o dock e anexos ficam desabilitados sem Blob', () => {
  it('Contact, Company e Ticket passam a usar RecordActivityDock e o painel de associação', () => {
    for (const file of [
      'src/app/components/ContactDetailDrawer.tsx',
      'src/app/components/ContactsCompaniesTab.tsx',
      'src/app/components/ServiceDeskTab.tsx',
      'src/app/components/DealRecordDrawer.tsx',
    ]) {
      const text = src(file);
      assert.match(text, /RecordActivityDock/, file);
      assert.match(text, /RecordAssociationCards|AssociationSidePanel/, file);
    }
    assert.match(src('src/app/components/RecordActivityDock.tsx'), /CrmEmailComposerModal/);
    assert.match(src('src/app/components/RecordActivityDock.tsx'), /openActivity\('LOG', 'CALL'\)|option: 'CALL'|LOG', 'CALL'/);
  });

  it('não há Vercel Blob no repositório e os botões de imagem/anexo explicam o bloqueio', () => {
    const pkg = src('package.json');
    assert.equal(pkg.includes('@vercel/blob'), false);
    const windows = src('src/app/components/ActivityWindows.tsx');
    assert.match(windows, /ACTIVITY_ATTACHMENT_UNAVAILABLE_REASON/);
    assert.match(windows, /activity-image-btn/);
    assert.match(windows, /activity-attachment-btn/);
    assert.match(ACTIVITY_ATTACHMENT_UNAVAILABLE_REASON, /Vercel Blob privado/);
    const storage = src('src/db/setadesk-attachment-storage.ts');
    assert.match(storage, /nao ha uso de Vercel Blob|não há uso de Vercel Blob|Nao cria nem configura armazenamento pago/i);
  });

  it('nenhuma variável BLOB foi introduzida neste lote', () => {
    const envExampleCandidates = ['.env.example', '.env.local.example', 'docs', 'README.md'];
    const router = src('src/api/router.ts');
    assert.equal(router.includes('BLOB_READ_WRITE'), false);
    const dock = src('src/app/lib/activity-button-order.ts');
    assert.equal(dock.includes('process.env'), false);
  });
});

void existsSync;

// ============================================================================
// Marcéllo 24/11: sync do ERP de origem não recria nem apaga sozinha um
// registro em recordTombstones — pergunta ao admin se deve manter ou apagar.
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { createInMemoryRepository } from './helpers/legacy-proposal-fixtures';
import { CrmApiRouter } from '../src/api/router';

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

function tombstonedCompanySnapshot(name = 'Cliente Tombstone LTDA', gcId = '88001') {
  return {
    mappedCompanies: [
      {
        id: `comp-gc-${gcId}`,
        name,
        cnpj: '11.222.333/0001-81',
        gestaoClickClientId: gcId,
        ownerName: 'Maria Luiza',
      },
    ],
  };
}

describe('Sync ERP de origem: tombstone vira pendência (apagar ou manter)', () => {
  it('não recria o registro tombstoned e abre uma pendência com entidade, id e data', () => {
    const repo = createInMemoryRepository();
    const id = 'comp-gc-88001';
    repo.addRecordTombstones('companies', [id]);
    repo.applyFetchedGestaoClickSnapshotForTests(tombstonedCompanySnapshot());
    assert.equal(repo.getState().companies.some((c) => c.id === id), false);
    const pending = repo.listErpSyncTombstoneDecisions({ status: 'PENDING' });
    assert.equal(pending.length, 1);
    assert.equal(pending[0].collection, 'companies');
    assert.equal(pending[0].recordId, id);
    assert.equal(pending[0].entityTypeLabel, 'Empresa');
    assert.equal(pending[0].entityLabel, 'Cliente Tombstone LTDA');
    assert.ok(pending[0].detectedAt);
    assert.equal(Object.prototype.hasOwnProperty.call(pending[0], 'gcPayload'), false);
  });

  it('segunda sync não duplica a pendência nem recria o registro', () => {
    const repo = createInMemoryRepository();
    const id = 'comp-gc-88001';
    repo.addRecordTombstones('companies', [id]);
    repo.applyFetchedGestaoClickSnapshotForTests(tombstonedCompanySnapshot());
    repo.applyFetchedGestaoClickSnapshotForTests(tombstonedCompanySnapshot('Cliente Tombstone Atualizado'));
    const pending = repo.listErpSyncTombstoneDecisions({ status: 'PENDING' });
    assert.equal(pending.length, 1);
    assert.equal(pending[0].entityLabel, 'Cliente Tombstone Atualizado');
    assert.equal(repo.getState().companies.some((c) => c.id === id), false);
  });

  it('KEEP: recria com dados de origem, remove o tombstone e a próxima sync não reabre pendência', () => {
    const repo = createInMemoryRepository();
    const id = 'comp-gc-88001';
    repo.addRecordTombstones('companies', [id]);
    repo.applyFetchedGestaoClickSnapshotForTests(tombstonedCompanySnapshot());
    const pending = repo.listErpSyncTombstoneDecisions({ status: 'PENDING' })[0];
    const result = repo.decideErpSyncTombstone(pending.id, 'KEEP', {
      email: 'marcelo.mira@setatelecom.com.br',
      name: 'Marcelo Lopes Mira',
    });
    assert.equal(result.ok, true);
    assert.equal(repo.isRecordTombstoned('companies', id), false);
    const recreated = repo.getState().companies.find((c) => c.id === id);
    assert.ok(recreated);
    assert.equal(recreated!.name, 'Cliente Tombstone LTDA');
    assert.equal(recreated!.cnpj, '11.222.333/0001-81');
    const before = repo.countPendingErpSyncTombstoneDecisions();
    repo.applyFetchedGestaoClickSnapshotForTests(tombstonedCompanySnapshot());
    assert.equal(repo.countPendingErpSyncTombstoneDecisions(), before);
    assert.equal(repo.getState().companies.filter((c) => c.id === id).length, 1);
  });

  it('DELETE: tombstone permanece e a sync passa a ignorar o registro', () => {
    const repo = createInMemoryRepository();
    const id = 'comp-gc-88001';
    repo.addRecordTombstones('companies', [id]);
    repo.applyFetchedGestaoClickSnapshotForTests(tombstonedCompanySnapshot());
    const pending = repo.listErpSyncTombstoneDecisions({ status: 'PENDING' })[0];
    const result = repo.decideErpSyncTombstone(pending.id, 'DELETE', {
      email: 'marcelo.mira@setatelecom.com.br',
      name: 'Marcelo Lopes Mira',
    });
    assert.equal(result.ok, true);
    assert.equal(repo.isRecordTombstoned('companies', id), true);
    repo.applyFetchedGestaoClickSnapshotForTests(tombstonedCompanySnapshot());
    assert.equal(repo.listErpSyncTombstoneDecisions({ status: 'PENDING' }).length, 0);
    assert.equal(repo.getState().companies.some((c) => c.id === id), false);
  });

  it('contato tombstoned também vira pendência e não é recriado', () => {
    const repo = createInMemoryRepository();
    const id = 'cont-gc-99002';
    repo.addRecordTombstones('contacts', [id]);
    repo.applyFetchedGestaoClickSnapshotForTests({
      mappedContacts: [
        {
          firstName: 'Ana',
          lastName: 'Souza',
          email: 'ana.tombstone@example.com',
          phone: null,
          companyName: 'ACME',
          companyCnpj: null,
          ownerName: 'Maria Luiza',
          gestaoClickClientId: '99002',
        },
      ],
    });
    assert.equal(repo.getState().contacts.some((c) => c.id === id), false);
    const pending = repo.listErpSyncTombstoneDecisions({ status: 'PENDING' });
    assert.equal(pending.length, 1);
    assert.equal(pending[0].collection, 'contacts');
    assert.equal(pending[0].entityLabel, 'Ana Souza');
  });
});

describe('API admin: pendências de sincronização exigem RBAC e auditam a decisão', () => {
  it('GET/POST sem sessão => 401; vendedor => 403; admin lista e decide com auditoria', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const id = 'comp-gc-88001';
    repo.addRecordTombstones('companies', [id]);
    repo.applyFetchedGestaoClickSnapshotForTests(tombstonedCompanySnapshot());
    const pending = repo.listErpSyncTombstoneDecisions({ status: 'PENDING' })[0];

    const anon = await router.dispatch({ method: 'GET', path: '/api/erp/sync/tombstone-decisions', query: { ...HTTP } });
    assert.equal(anon.status, 401);

    const sellerTok = sessionFor(repo, 'usr-seta-03');
    const sellerGet = await router.dispatch({
      method: 'GET',
      path: '/api/erp/sync/tombstone-decisions',
      query: { ...HTTP, _sessionToken: sellerTok },
    });
    assert.equal(sellerGet.status, 403);
    const sellerPost = await router.dispatch({
      method: 'POST',
      path: `/api/erp/sync/tombstone-decisions/${encodeURIComponent(pending.id)}`,
      query: { ...HTTP, _sessionToken: sellerTok },
      body: { decision: 'KEEP' },
    });
    assert.equal(sellerPost.status, 403);
    assert.equal(repo.isRecordTombstoned('companies', id), true);

    const adminTok = sessionFor(repo, 'usr-seta-01');
    const list = await router.dispatch({
      method: 'GET',
      path: '/api/erp/sync/tombstone-decisions',
      query: { ...HTTP, _sessionToken: adminTok },
    });
    assert.equal(list.status, 200);
    const listed = (list.body as { data: { decisions: Array<{ id: string }>; pendingCount: number } }).data;
    assert.equal(listed.pendingCount, 1);
    assert.equal(listed.decisions[0].id, pending.id);

    const bad = await router.dispatch({
      method: 'POST',
      path: `/api/erp/sync/tombstone-decisions/${encodeURIComponent(pending.id)}`,
      query: { ...HTTP, _sessionToken: adminTok },
      body: { decision: 'TALVEZ' },
    });
    assert.equal(bad.status, 400);

    const keep = await router.dispatch({
      method: 'POST',
      path: `/api/erp/sync/tombstone-decisions/${encodeURIComponent(pending.id)}`,
      query: { ...HTTP, _sessionToken: adminTok, _clientIp: '192.0.2.10' },
      body: { decision: 'KEEP' },
    });
    assert.equal(keep.status, 200, JSON.stringify(keep.body));
    assert.equal(repo.isRecordTombstoned('companies', id), false);
    assert.ok(repo.getState().companies.some((c) => c.id === id && c.name === 'Cliente Tombstone LTDA'));
    const audits = repo.listSecurityAuditLogs(20).logs;
    assert.ok(audits.some((e) => e.action === 'ERP_SYNC_TOMBSTONE_KEEP' && e.status === 'SUCCESS' && e.resource === pending.id));
    assert.ok(audits.some((e) => e.action === 'ERP_SYNC_TOMBSTONE_DECIDE_DENIED' && e.status === 'BLOCKED'));
  });
});

describe('Painel do admin lista as pendências no padrão das telas existentes', () => {
  it('GestaoClickDashboard e ErpGestaoClickTab expõem a lista e as ações Manter/Apagar', () => {
    const dash = readFileSync(join(process.cwd(), 'src/app/components/GestaoClickDashboard.tsx'), 'utf8');
    assert.match(dash, /Pendências de sincronização/);
    assert.match(dash, /data-testid="erp-sync-tombstone-pending"/);
    assert.match(dash, /onDecideTombstone\(d\.id, 'KEEP'\)/);
    assert.match(dash, /onDecideTombstone\(d\.id, 'DELETE'\)/);
    assert.equal(/Gest[ãa]o\s*Click/i.test(
      [...dash.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').matchAll(/(['"])([^'"\n]{1,200})\1/g)]
        .map((m) => m[2])
        .join('\n')
    ), false);
    const tab = readFileSync(join(process.cwd(), 'src/app/components/ErpGestaoClickTab.tsx'), 'utf8');
    assert.match(tab, /\/api\/erp\/sync\/tombstone-decisions/);
    assert.match(tab, /isErpAdmin \? handleDecideTombstone/);
  });
});

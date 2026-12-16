// CISO 15/12/2026: órfã do espelho crm_contacts (caso Victor), audit da exclusão pelo journal,
// MERGED_INTO no id absorvido e checagem só leitura de órfãs do espelho no Data Health.
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { createInMemoryRepository, CrmRepository } from '../src/db/repository';
import { CrmApiRouter } from '../src/api/router';
import { PgPoolLike, primeMirrorSnapshots, resetMirrorSnapshots, syncStateToPostgres } from '../src/db/postgres';
import { DataHealthService } from '../src/modules/data-health/health-service';
import { checkMirrorOrphans, compareMirrorIds } from '../src/modules/data-health/mirror-orphans';
import type { Contact, CrmDatabaseState, CrmRecordAuditEntry } from '../src/db/types';

// ---------------------------------------------------------------- fake pool
function createFakePool() {
  const tables = new Map<string, Map<string, { row_hash: string | null }>>();
  const log: Array<{ text: string; params?: unknown[] }> = [];
  const kv: { payload: CrmDatabaseState | null } = { payload: null };
  const tbl = (n: string) => {
    if (!tables.has(n)) tables.set(n, new Map());
    return tables.get(n)!;
  };
  const query = async (text: string, params?: unknown[]) => {
    log.push({ text, params });
    const t = text.trim();
    let m = t.match(/^SELECT id, row_hash FROM (\w+)$/);
    if (m) return { rows: [...tbl(m[1]).entries()].map(([id, r]) => ({ id, row_hash: r.row_hash })) };
    m = t.match(/^SELECT id FROM (\w+)$/);
    if (m) return { rows: [...tbl(m[1]).keys()].map((id) => ({ id })) };
    if (/^SELECT payload FROM crm_kv_store/.test(t)) return { rows: kv.payload ? [{ payload: kv.payload }] : [] };
    if (/^INSERT INTO crm_kv_store/.test(t)) {
      kv.payload = JSON.parse(String(params?.[1]));
      return { rows: [] };
    }
    m = t.match(/^INSERT INTO (crm_\w+) \(([^)]+)\) VALUES [\s\S]+ ON CONFLICT \(id\) DO UPDATE/);
    if (m) {
      const cols = m[2].split(',').map((c) => c.trim());
      const n = cols.length;
      const p = params || [];
      for (let i = 0; i < p.length; i += n) tbl(m[1]).set(String(p[i]), { row_hash: String(p[i + n - 1]) });
      return { rows: [], rowCount: p.length / n };
    }
    m = t.match(/^DELETE FROM (\w+) WHERE id = ANY/);
    if (m) {
      for (const id of (params?.[0] as string[]) || []) tbl(m[1]).delete(String(id));
      return { rows: [] };
    }
    return { rows: [] };
  };
  const pool: PgPoolLike = { query, connect: async () => ({ query, release: () => {} }) };
  return { pool, log, tbl, kv };
}

const mkContact = (id: string): Contact =>
  ({
    id,
    firstName: 'Pessoa',
    lastName: id,
    email: id + '@exemplo.com.br',
    companyId: null,
    lifecycleStage: 'lead',
    leadScore: 0,
    completenessScore: 50,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }) as unknown as Contact;

function mkState(contacts: Contact[], tombstones: Record<string, string> = {}): CrmDatabaseState {
  const base = createInMemoryRepository().getState();
  return {
    ...structuredClone(base),
    contacts: structuredClone(contacts),
    recordTombstones: { contacts: { ...tombstones } },
  } as CrmDatabaseState;
}

describe('Espelho crm_contacts: deleções decididas pelo banco (tombstones)', () => {
  beforeEach(() => resetMirrorSnapshots());

  it('dois processos com snapshots diferentes: a órfã com tombstone é apagada', async () => {
    const { pool, tbl } = createFakePool();
    const all = [mkContact('c-a'), mkContact('c-b'), mkContact('cont-victor')];
    // Instância 1 grava o estado com os 3 contatos.
    await syncStateToPostgres(mkState(all), { pool });
    assert.equal(tbl('crm_contacts').size, 3);

    // Instância 2 (outro processo / snapshot diferente): nunca teve o Victor no snapshot,
    // porque recarregou depois que outra requisição já o tirou da memória.
    resetMirrorSnapshots();
    primeMirrorSnapshots(mkState([mkContact('c-a'), mkContact('c-b')]));
    // A mescla tirou o Victor do estado e gravou o tombstone.
    const merged = mkState([mkContact('c-a'), mkContact('c-b')], { 'cont-victor': '2026-12-15T17:06:44.360Z' });
    const stats = await syncStateToPostgres(merged, { pool });
    assert.ok(!tbl('crm_contacts').has('cont-victor'), 'órfã apagada mesmo sem estar no snapshot deste processo');
    assert.equal(tbl('crm_contacts').size, 2);
    assert.equal(stats.find((s) => s.table === 'crm_contacts')?.deleted, 1);

    // Idempotente: nova gravação não tenta apagar de novo.
    const again = await syncStateToPostgres(merged, { pool });
    assert.equal(again.find((s) => s.table === 'crm_contacts')?.deleted, 0);
  });

  it('processo sem snapshot nenhum também apaga a órfã com tombstone', async () => {
    const { pool, tbl } = createFakePool();
    await syncStateToPostgres(mkState([mkContact('c-a'), mkContact('c-b')]), { pool });
    tbl('crm_contacts').set('cont-orfa', { row_hash: 'x' });
    resetMirrorSnapshots();
    await syncStateToPostgres(mkState([mkContact('c-a'), mkContact('c-b')], { 'cont-orfa': '2026-12-15T00:00:00.000Z' }), { pool });
    assert.ok(!tbl('crm_contacts').has('cont-orfa'));
  });

  it('linha só do banco sem tombstone não é apagada; contato recriado (no estado) com tombstone antigo fica', async () => {
    const { pool, tbl } = createFakePool();
    await syncStateToPostgres(mkState([mkContact('c-a')]), { pool });
    tbl('crm_contacts').set('c-externa', { row_hash: 'x' });
    resetMirrorSnapshots();
    await syncStateToPostgres(mkState([mkContact('c-a'), mkContact('c-volta')], { 'c-volta': '2026-12-01T00:00:00.000Z' }), { pool });
    assert.ok(tbl('crm_contacts').has('c-externa'));
    assert.ok(tbl('crm_contacts').has('c-volta'));
  });

  it('lista atual vazia com muitas órfãs com tombstone: deleção em massa bloqueada', async () => {
    const { pool, tbl } = createFakePool();
    const many = Array.from({ length: 15 }, (_, i) => mkContact('c-' + i));
    await syncStateToPostgres(mkState(many), { pool });
    resetMirrorSnapshots();
    const tombs = Object.fromEntries(many.map((c) => [c.id, '2026-12-15T00:00:00.000Z']));
    const stats = await syncStateToPostgres(mkState([], tombs), { pool });
    assert.equal(tbl('crm_contacts').size, 15);
    assert.match(String(stats.find((s) => s.table === 'crm_contacts')?.skippedDeletes), /massa/);
  });
});

// ---------------------------------------------------------------- audit
const HTTP = { _fromHttpBridge: '1' };
const tok = (uid: string, email: string, roleId: string, scope: string) =>
  signStiHubSessionToken({
    uid, email, name: 'Teste ' + uid, roleId, scope,
    enabledModules: ['CRM', 'ERP', 'CHAMADOS'], moduleAccess: { crm: true, erp: true, chamados: true },
    mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR', iat: Date.now() - 1000, exp: Date.now() + 3_600_000,
  } as Parameters<typeof signStiHubSessionToken>[0]);
const ADMIN = () => ({ ...HTTP, _sessionToken: tok('usr-seta-01', 'marcelo.mira@setatelecom.com.br', 'SUPER_ADMIN', 'TODOS') });
const SELLER = () => ({ ...HTTP, _sessionToken: tok('usr-seta-03', 'marialuiza@setatelecom.com.br', 'VENDEDOR_SALES', 'PROPRIOS') });

function freshContact(repo: CrmRepository, id: string): Contact {
  const base = structuredClone(repo.getState().contacts[0]);
  const c = { ...base, id, email: id + '@exemplo.com.br', companyId: null, ownerId: null, ownerName: '' } as Contact;
  repo.getState().contacts.push(c);
  return c;
}
const audits = (repo: CrmRepository, entityId: string): CrmRecordAuditEntry[] =>
  (repo.getState().crmRecordAuditLogs || []).filter((e) => e.entityId === entityId);

describe('Audit da exclusão de contato no repositório', () => {
  it('journal do navegador: DELETE com origem JOURNAL, ator e rota', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    freshContact(repo, 'ct-journal-1');
    const r = await router.dispatch({
      method: 'POST', path: '/api/state/reconcile', query: ADMIN(),
      body: { journal: { deletedContactIds: ['ct-journal-1'] } },
    });
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
    assert.ok(!repo.getState().contacts.some((c) => c.id === 'ct-journal-1'));
    const a = audits(repo, 'ct-journal-1');
    assert.equal(a.length, 1);
    assert.equal(a[0].action, 'DELETE');
    assert.equal(a[0].source, 'JOURNAL');
    assert.equal(a[0].route, '/api/state/reconcile');
    assert.equal(a[0].actorEmail, 'marcelo.mira@setatelecom.com.br');
    assert.ok(repo.getState().recordTombstones?.contacts?.['ct-journal-1']);
  });

  it('journal repetido com id já apagado não gera novo audit', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    freshContact(repo, 'ct-journal-2');
    for (let i = 0; i < 2; i++) {
      await router.dispatch({ method: 'POST', path: '/api/state/reconcile', query: ADMIN(), body: { journal: { deletedContactIds: ['ct-journal-2'] } } });
    }
    assert.equal(audits(repo, 'ct-journal-2').length, 1);
  });

  it('DELETE /api/contacts/:id grava um único DELETE, com ator e rota', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    freshContact(repo, 'ct-rota-1');
    const r = await router.dispatch({ method: 'DELETE', path: '/api/contacts/ct-rota-1', query: ADMIN(), body: {} });
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
    const a = audits(repo, 'ct-rota-1');
    assert.equal(a.length, 1, 'sem audit duplicado');
    assert.equal(a[0].action, 'DELETE');
    assert.equal(a[0].source, 'API');
    assert.equal(a[0].route, 'DELETE /api/contacts/:id');
    assert.equal(a[0].actorEmail, 'marcelo.mira@setatelecom.com.br');
  });

  it('deleteContact direto (chamada interna) também audita', () => {
    const repo = createInMemoryRepository();
    freshContact(repo, 'ct-direto-1');
    assert.equal(repo.deleteContact('ct-direto-1'), true);
    const a = audits(repo, 'ct-direto-1');
    assert.equal(a.length, 1);
    assert.equal(a[0].action, 'DELETE');
  });
});

describe('Mescla: MERGED_INTO no contato absorvido', () => {
  it('grava MERGE no que ficou e MERGED_INTO no absorvido, sem DELETE', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const p = freshContact(repo, 'ct-fica');
    const d = freshContact(repo, 'ct-absorvido');
    p.email = 'mesmo@evamind.com.br';
    d.email = 'mesmo@evamind.com.br';
    const r = await router.dispatch({
      method: 'POST', path: '/api/data-health/merge', query: ADMIN(),
      body: { entityType: 'CONTACT', primaryId: 'ct-fica', duplicateId: 'ct-absorvido' },
    });
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
    const logs = repo.getState().crmRecordAuditLogs || [];
    const merge = logs.filter((e) => e.action === 'MERGE' && e.entityId === 'ct-fica');
    const into = logs.filter((e) => e.action === 'MERGED_INTO');
    assert.equal(merge.length, 1);
    assert.equal(into.length, 1);
    assert.equal(into[0].entityId, 'ct-absorvido');
    assert.equal(into[0].metadata?.mergedIntoId, 'ct-fica');
    assert.equal(into[0].actorEmail, 'marcelo.mira@setatelecom.com.br');
    assert.equal(logs.filter((e) => e.action === 'DELETE' && e.entityId === 'ct-absorvido').length, 0);
    // Busca do histórico pelo id absorvido encontra a mescla.
    assert.ok(repo.listCrmRecordAudit({ entityId: 'ct-absorvido' }).data.some((e) => e.action === 'MERGED_INTO'));
  });

  it('mescla pelo serviço (Auto-Clean usa o mesmo caminho) também grava MERGED_INTO', () => {
    const repo = createInMemoryRepository();
    const p = freshContact(repo, 'ct-svc-fica');
    const d = freshContact(repo, 'ct-svc-dup');
    p.email = 'svc@exemplo.com.br';
    d.email = 'svc@exemplo.com.br';
    new DataHealthService().mergeRecords(repo, { entityType: 'CONTACT', primaryId: 'ct-svc-fica', duplicateId: 'ct-svc-dup', source: 'AUTO_CLEAN' });
    const into = (repo.getState().crmRecordAuditLogs || []).filter((e) => e.action === 'MERGED_INTO' && e.entityId === 'ct-svc-dup');
    assert.equal(into.length, 1);
    assert.equal(into[0].source, 'AUTO_CLEAN');
  });
});

describe('Data Health: checagem só leitura de órfãs do espelho', () => {
  it('compareMirrorIds lista órfãs e faltantes com contagem', () => {
    const r = compareMirrorIds(['a', 'b', 'c'], ['a', 'b', 'x', 'y'], new Set(['x']));
    assert.deepEqual(r.orphanInMirror, ['x', 'y']);
    assert.equal(r.orphanInMirrorCount, 2);
    assert.equal(r.orphanInMirrorTombstoned, 1);
    assert.deepEqual(r.missingInMirror, ['c']);
    assert.equal(r.missingInMirrorCount, 1);
  });

  it('checkMirrorOrphans lê o estado gravado e o espelho, só com SELECT', async () => {
    const { pool, tbl, kv, log } = createFakePool();
    kv.payload = mkState([mkContact('c-a'), mkContact('c-sem-espelho')], { 'cont-victor': '2026-12-15T17:06:44.360Z' });
    tbl('crm_contacts').set('c-a', { row_hash: null });
    tbl('crm_contacts').set('cont-victor', { row_hash: null });
    const rep = await checkMirrorOrphans(pool);
    const contacts = rep.tables.find((t) => t.table === 'crm_contacts')!;
    assert.deepEqual(contacts.orphanInMirror, ['cont-victor']);
    assert.equal(contacts.orphanInMirrorTombstoned, 1);
    assert.deepEqual(contacts.missingInMirror, ['c-sem-espelho']);
    assert.equal(rep.totals.orphanInMirror, 1);
    assert.equal(rep.readOnly, true);
    assert.ok(log.every((q) => /^\s*SELECT/.test(q.text)), 'nenhuma escrita');
  });

  it('rota GET: sem sessão 401, escopo restrito 403, admin 200 sem PostgreSQL (available=false)', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const call = (query: Record<string, string>) =>
      router.dispatch({ method: 'GET', path: '/api/data-health/mirror-orphans', query, body: {} }) as Promise<{ status: number; body: any }>;
    assert.equal((await call({ ...HTTP })).status, 401);
    assert.equal((await call(SELLER())).status, 403);
    const ok = await call(ADMIN());
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.data.available, false);
  });
});

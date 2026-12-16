import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CrmApiRouter, TRUSTED_INTERNAL_CONTEXT } from '../src/api/router';
import { createInMemoryRepository } from '../src/db/repository';
import type { CrmCompanyMergeSnapshot, CrmRecordAuditEntry } from '../src/db/types';
import {
  COMPANY_MERGE_SNAPSHOT_MAX,
  CRM_RECORD_AUDIT_MAX,
  __resetAuditCapacityLogMemo,
  auditCapacityStatus,
  trimMergeSnapshotsPreservingActive,
} from '../src/modules/crm-audit/audit-capacity';

function seedAudit(repo: ReturnType<typeof createInMemoryRepository>, n: number): string[] {
  const logs: CrmRecordAuditEntry[] = [];
  for (let i = 0; i < n; i++) {
    logs.push({
      id: 'SEED-' + i,
      timestamp: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString(),
      actorName: 'seed',
      action: 'UPDATE',
      entityType: 'COMPANY',
      entityId: 'c-' + i,
    });
  }
  repo.getState().crmRecordAuditLogs = logs;
  return logs.map((e) => e.id);
}

function snap(id: string, status: 'ACTIVE' | 'UNDONE', i: number): CrmCompanyMergeSnapshot {
  return {
    id,
    status,
    mergedAt: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString(),
    actorName: 'seed',
    actorEmail: null,
    origin: 'API',
    keptId: 'k-' + id,
    mergedId: 'm-' + id,
    swapped: false,
    keptBefore: { id: 'k-' + id, name: 'K' },
    mergedBefore: { id: 'm-' + id, name: 'M' },
    keptAfter: { id: 'k-' + id, name: 'K' },
    moved: {},
    assocBefore: { contacts: {}, deals: {} },
    baseBefore: { kept: 'PRINCIPAL', merged: 'SECUNDARIA' },
    suggestion: null,
  } as unknown as CrmCompanyMergeSnapshot;
}

describe('teto do histórico de auditoria (15/12/2026)', () => {
  it('teto novo é 20.000 (antes 5.000) e o aviso começa em 80%', () => {
    assert.equal(CRM_RECORD_AUDIT_MAX, 20000);
    assert.equal(auditCapacityStatus(15999).warnAt, 16000);
    assert.equal(auditCapacityStatus(15999).level, 'OK');
    assert.equal(auditCapacityStatus(16000).level, 'WARN');
    assert.equal(auditCapacityStatus(20000).level, 'FULL');
    assert.match(auditCapacityStatus(16000).message || '', /16\.000 de 20\.000/);
  });

  it('passar do teto antigo de 5.000 não perde nenhum registro', () => {
    const repo = createInMemoryRepository();
    const seeded = seedAudit(repo, 4999);
    for (let i = 0; i < 10; i++) {
      repo.appendCrmRecordAudit({ action: 'CREATE', entityType: 'COMPANY', entityId: 'novo-' + i, actorName: 't' });
    }
    const logs = repo.getState().crmRecordAuditLogs || [];
    assert.equal(logs.length, 5009);
    const ids = new Set(logs.map((e) => e.id));
    for (const id of seeded) assert.ok(ids.has(id), 'registro antigo preservado: ' + id);
    assert.equal(repo.listCrmRecordAudit({ limit: 1000 }).total, 5009);
  });

  it('pushCrmRecordAudit (gravação junto com a alteração) também não corta acima de 5.000', () => {
    const repo = createInMemoryRepository();
    seedAudit(repo, 6000);
    // criação de empresa grava auditoria pelo caminho interno
    repo.createCompany({ name: 'Empresa depois de 6.000' });
    const logs = repo.getState().crmRecordAuditLogs || [];
    assert.ok(logs.length >= 6000, 'nada removido: ' + logs.length);
    assert.ok(logs.some((e) => e.id === 'SEED-5999'), 'o mais antigo continua');
  });

  it('aviso perto do teto: log do servidor ao passar de 80% e situação exposta', () => {
    __resetAuditCapacityLogMemo();
    const repo = createInMemoryRepository();
    seedAudit(repo, 15999);
    const warns: string[] = [];
    const orig = console.warn;
    console.warn = (...a: unknown[]) => {
      warns.push(a.map(String).join(' '));
    };
    try {
      repo.appendCrmRecordAudit({ action: 'UPDATE', entityType: 'COMPANY', entityId: 'x', actorName: 't' });
    } finally {
      console.warn = orig;
    }
    assert.equal(warns.length, 1);
    assert.match(warns[0], /\[crm-audit\].*80/);
    const cap = repo.getCrmRecordAuditCapacity();
    assert.equal(cap.level, 'WARN');
    assert.equal(cap.count, 16000);
  });

  it('acima do teto novo nada é apagado e o nível fica FULL', () => {
    const repo = createInMemoryRepository();
    seedAudit(repo, 20005);
    repo.appendCrmRecordAudit({ action: 'UPDATE', entityType: 'COMPANY', entityId: 'y', actorName: 't' });
    assert.equal((repo.getState().crmRecordAuditLogs || []).length, 20006);
    assert.equal(repo.getCrmRecordAuditCapacity().level, 'FULL');
  });
});

describe('fotos de merge: teto de 2.000 sem perder desfazer (15/12/2026)', () => {
  it('função pura: remove só as já desfeitas, das mais antigas primeiro', () => {
    // mais recentes primeiro: índices altos = mais antigos
    const list = [
      { id: 'n1', status: 'UNDONE' },
      { id: 'n2', status: 'ACTIVE' },
      { id: 'n3', status: 'UNDONE' },
      { id: 'n4', status: 'ACTIVE' },
      { id: 'n5', status: 'UNDONE' },
    ];
    const removed = trimMergeSnapshotsPreservingActive(list, 3);
    assert.equal(removed, 2);
    assert.deepEqual(list.map((s) => s.id), ['n1', 'n2', 'n4']);
  });

  it('função pura: todas ACTIVE acima do teto => nenhuma sai', () => {
    const list = Array.from({ length: 7 }, (_, i) => ({ id: 'a' + i, status: 'ACTIVE' }));
    assert.equal(trimMergeSnapshotsPreservingActive(list, 3), 0);
    assert.equal(list.length, 7);
  });

  it('repositório: fotos ACTIVE acima de 2.000 são todas preservadas', () => {
    const repo = createInMemoryRepository();
    const list: CrmCompanyMergeSnapshot[] = [];
    for (let i = 0; i < COMPANY_MERGE_SNAPSHOT_MAX + 5; i++) list.unshift(snap('act-' + i, 'ACTIVE', i));
    repo.getState().companyMergeSnapshots = list;
    repo.appendCompanyMergeSnapshot(snap('act-new', 'ACTIVE', 99999));
    const all = repo.listCompanyMergeSnapshots();
    assert.equal(all.length, COMPANY_MERGE_SNAPSHOT_MAX + 6);
    assert.ok(repo.getCompanyMergeSnapshot('act-0'), 'a ACTIVE mais antiga continua');
  });

  it('repositório: acima de 2.000 saem só as UNDONE mais antigas; ACTIVE antigas ficam', () => {
    const repo = createInMemoryRepository();
    const list: CrmCompanyMergeSnapshot[] = [];
    // ordem cronológica: 0 = mais antiga (ACTIVE), 1 e 2 = UNDONE antigas, resto ACTIVE
    for (let i = 0; i < COMPANY_MERGE_SNAPSHOT_MAX + 1; i++) {
      const st = i === 1 || i === 2 ? 'UNDONE' : 'ACTIVE';
      list.unshift(snap('s-' + i, st, i));
    }
    repo.getState().companyMergeSnapshots = list;
    repo.appendCompanyMergeSnapshot(snap('s-new', 'ACTIVE', 99999));
    const all = repo.listCompanyMergeSnapshots();
    assert.equal(all.length, COMPANY_MERGE_SNAPSHOT_MAX);
    assert.equal(repo.getCompanyMergeSnapshot('s-1'), undefined);
    assert.equal(repo.getCompanyMergeSnapshot('s-2'), undefined);
    assert.ok(repo.getCompanyMergeSnapshot('s-0'), 'ACTIVE mais antiga preservada');
    assert.ok(repo.getCompanyMergeSnapshot('s-new'));
  });

  it('abaixo do teto nada sai, nem as desfeitas', () => {
    const repo = createInMemoryRepository();
    repo.getState().companyMergeSnapshots = [snap('u-1', 'UNDONE', 1)];
    repo.appendCompanyMergeSnapshot(snap('a-1', 'ACTIVE', 2));
    assert.equal(repo.listCompanyMergeSnapshots().length, 2);
  });
});

describe('rota de auditoria expõe a situação do teto só na consulta ampla', () => {
  it('consulta por registro não traz capacity; consulta ampla traz', async () => {
    const repo = createInMemoryRepository();
    seedAudit(repo, 3);
    const router = new CrmApiRouter(repo);
    const wide = await router.dispatch({ method: 'GET', path: '/api/data-health/audit', query: { limit: '1' }, body: {}, context: TRUSTED_INTERNAL_CONTEXT });
    assert.equal(wide.status, 200);
    assert.equal((wide.body as { capacity?: { count: number } }).capacity?.count, 3);
    const one = await router.dispatch({ method: 'GET', path: '/api/data-health/audit', query: { entityType: 'COMPANY', entityId: 'c-1', limit: '1' }, body: {}, context: TRUSTED_INTERNAL_CONTEXT });
    assert.equal(one.status, 200);
    assert.equal((one.body as { capacity?: unknown }).capacity, undefined);
  });
});

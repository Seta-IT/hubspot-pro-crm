// CCE-5 — condições do CISO para o PR #117 (15/12/2026): M1 (backup confirmado no --apply),
// B3 (tabela nunca criada pelo painel nem pela carga; 503 / falha clara) e B5 (--out com 0600).
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { createInMemoryRepository } from '../src/db/repository';
import { CrmApiRouter } from '../src/api/router';
import { hpErrorMessage } from '../src/app/lib/hubspot-pending-ui';
import {
  PostgresHubspotPendingStore,
  setDefaultHubspotPendingStore,
  type HubspotPendingCompany,
} from '../src/modules/data-health/hubspot-pending-store';
import {
  applyHubspotPendingQueue,
  parseBackupConfirmed,
  writeOutFileSecure,
} from '../src/modules/data-health/cli-hubspot-pending-queue';
import { runHubspotPendingMigration } from '../src/db/cli-migrate-hubspot-pending';

const ALL = { crm: true, erp: true, chamados: true };
const CLI = path.join(__dirname, '..', 'src', 'modules', 'data-health', 'cli-hubspot-pending-queue.js');

function pending(hs: string): HubspotPendingCompany {
  return {
    id: 'hsp-' + hs, hubspotId: hs, kind: 'SEM_CNPJ', kindReason: 'empresa sem CNPJ', status: 'PENDENTE', name: 'Empresa ' + hs,
    domain: null, phone: null, cnpj: null, address: { street: null, city: null, state: null, zip: null, country: null },
    hubspotOwnerId: null, hubspotOwnerName: null, properties: {}, contacts: [], contactHubspotIds: [], dealHubspotIds: [],
    history: { hubspotCreatedAt: null, hubspotUpdatedAt: null, contactsCount: 0, dealsCount: 0, dealsAmountTotal: 0, deals: [], engagements: [], summary: '' },
    suggestions: [], bestScore: 0, suggestionsComputedAt: null, resolution: null, rowVersion: 1, createdAt: 'x', updatedAt: 'x',
  };
}

/** Executor falso: grava as consultas; tabela existe ou não. */
function fakeDb(tableExists: boolean) {
  const calls: Array<{ text: string; params: unknown[] }> = [];
  return {
    calls,
    query: async (text: string, params: unknown[] = []) => {
      calls.push({ text, params: [...params] });
      if (/^SELECT to_regclass\('public\./.test(text)) return { rows: [{ t: tableExists ? 'crm_hubspot_pending_companies' : null }] };
      // catálogo do runGuardedDdl: tudo faltando quando a tabela não existe
      if (/AS missing\s+FROM\s+unnest/.test(text)) return { rows: tableExists ? [] : [{ missing: 'r:crm_hubspot_pending_companies' }] };
      if (!tableExists && /crm_hubspot_pending_companies/.test(text) && !/CREATE/i.test(text)) {
        throw Object.assign(new Error('relation "crm_hubspot_pending_companies" does not exist'), { code: '42P01' });
      }
      if (/INSERT INTO crm_hubspot_pending_companies/.test(text)) return { rows: [{ inserted: true }] };
      if (/count\(/i.test(text)) return { rows: [{ total: 0, kind: null, status: null, n: 0 }] };
      return { rows: [] };
    },
  };
}

afterEach(() => setDefaultHubspotPendingStore(null));

describe('CISO M1 — --apply exige --backup-confirmed <br-...>', () => {
  it('recusa sem o flag, sem valor ou com id que não começa com br-', () => {
    const a = parseBackupConfirmed(['--dir', 'x', '--apply']);
    assert.equal(a.ok, false);
    assert.match((a as { message: string }).message, /--backup-confirmed/);
    assert.equal(parseBackupConfirmed(['--apply', '--backup-confirmed']).ok, false);
    assert.equal(parseBackupConfirmed(['--apply', '--backup-confirmed', '--out', 'x.json']).ok, false);
    assert.equal(parseBackupConfirmed(['--apply', '--backup-confirmed', 'snapshot-1']).ok, false);
    assert.equal(parseBackupConfirmed(['--apply', '--backup-confirmed', 'BR-ABC-123']).ok, false);
    assert.equal(parseBackupConfirmed(['--apply', '--backup-confirmed', 'br-; drop']).ok, false);
    assert.deepEqual(parseBackupConfirmed(['--apply', '--backup-confirmed', 'br-billowing-truth-b6qds7w4']), { ok: true, branchId: 'br-billowing-truth-b6qds7w4' });
  });

  it('o CLI real recusa --apply sem backup antes de ler qualquer dado ou abrir o banco', () => {
    const env = { ...process.env };
    delete env.DATABASE_URL;
    const r = spawnSync(process.execPath, [CLI, '--dir', path.join(os.tmpdir(), 'nao-existe-cce5'), '--apply'], { env, encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /--apply recusado: informe --backup-confirmed/);
    const r2 = spawnSync(process.execPath, [CLI, '--dir', path.join(os.tmpdir(), 'nao-existe-cce5'), '--apply', '--backup-confirmed', 'xyz'], { env, encoding: 'utf8' });
    assert.equal(r2.status, 1);
    assert.match(r2.stderr, /começando com "br-"/);
  });

  it('a carga registra o branch de backup no log e em cada item gravado (auditoria da carga)', async () => {
    const db = fakeDb(true);
    const logs: string[] = [];
    const r = await applyHubspotPendingQueue(db, [pending('1'), pending('2')], { backupBranchId: 'br-cce5-backup-1512', log: (m) => logs.push(m), now: () => new Date('2026-12-15T14:00:00Z') });
    assert.equal(r.backupBranchId, 'br-cce5-backup-1512');
    assert.equal(r.inserted, 2);
    assert.ok(logs.some((l) => l.includes('HUBSPOT_PENDING_LOAD_START') && l.includes('br-cce5-backup-1512')));
    assert.ok(logs.some((l) => l.includes('HUBSPOT_PENDING_LOAD_DONE') && l.includes('br-cce5-backup-1512')));
    const inserts = db.calls.filter((c) => c.text.includes('INSERT INTO crm_hubspot_pending_companies'));
    assert.equal(inserts.length, 2);
    for (const c of inserts) {
      const data = JSON.parse(String(c.params[9]));
      assert.equal(data.lastLoad.backupBranchId, 'br-cce5-backup-1512');
      assert.equal(data.lastLoad.loadedAt, '2026-12-15T14:00:00.000Z');
    }
    assert.ok(!db.calls.some((c) => /CREATE\s+(TABLE|INDEX)/i.test(c.text)), 'a carga não cria tabela');
  });
});

describe('CISO B3 — tabela só pela migração dedicada', () => {
  it('painel sem a tabela => 503 HUBSPOT_PENDING_TABLE_MISSING, sem tentar criar nada', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const email = 'ciso.b3@setatelecom.com.br';
    repo.upsertRbacUser({ email, name: email, roleId: 'SUPER_ADMIN', scope: 'TODOS', enabledModules: ['CRM', 'ERP', 'CHAMADOS'], moduleAccess: ALL } as never);
    for (const t0 = Date.now(); Date.now() === t0; );
    const u = repo.findRbacUserRecord('', email)!;
    const token = signStiHubSessionToken({ uid: u.id, email: u.email, name: 'Admin', roleId: 'SUPER_ADMIN', scope: 'TODOS', enabledModules: ['CRM', 'ERP', 'CHAMADOS'], moduleAccess: ALL, mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR', iat: Date.now() - 1000, exp: Date.now() + 3_600_000 } as Parameters<typeof signStiHubSessionToken>[0]);
    const db = fakeDb(false);
    setDefaultHubspotPendingStore(new PostgresHubspotPendingStore(db));
    const call = (method: string, p: string, body: Record<string, unknown> = {}) =>
      router.dispatch({ method, path: p, query: { _fromHttpBridge: '1', _sessionToken: token }, body } as never) as Promise<{ status: number; body: any }>;
    for (const p of ['/api/data-health/hubspot-pending', '/api/data-health/hubspot-pending/summary', '/api/data-health/hubspot-pending/hsp-1']) {
      const r = await call('GET', p);
      assert.equal(r.status, 503, p);
      assert.equal(r.body.code, 'HUBSPOT_PENDING_TABLE_MISSING', p);
      assert.equal(r.body.migrateScript, 'npm run db:migrate:hubspot-pending');
    }
    const m = await call('POST', '/api/data-health/hubspot-pending/hsp-1/skip', { reason: 'teste da tabela' });
    assert.equal(m.status, 503);
    assert.ok(!db.calls.some((c) => /CREATE\s+(TABLE|INDEX)/i.test(c.text)), 'o painel não cria tabela');
    // a tela mostra mensagem própria, sem "HubSpot"
    const msg = hpErrorMessage('HUBSPOT_PENDING_TABLE_MISSING', {}, 503);
    assert.match(msg, /migração dedicada da fila de pendentes/);
    assert.ok(!/hubspot/i.test(msg));
  });

  it('carga sem a tabela falha pedindo npm run db:migrate:hubspot-pending e não grava nada', async () => {
    const db = fakeDb(false);
    await assert.rejects(
      applyHubspotPendingQueue(db, [pending('1')], { backupBranchId: 'br-cce5-backup', log: () => {} }),
      /npm run db:migrate:hubspot-pending/
    );
    assert.ok(!db.calls.some((c) => /INSERT|CREATE/i.test(c.text)));
  });

  it('a migração dedicada só executa a DDL da fila (nada de base, ERP, SetaDesk, seeds ou estado)', async () => {
    const db = fakeDb(false);
    const r = await runHubspotPendingMigration(db, () => {});
    assert.equal(r.existedBefore, false);
    const ddl = db.calls.filter((c) => !/^SELECT to_regclass/.test(c.text));
    assert.ok(ddl.some((c) => /CREATE TABLE IF NOT EXISTS crm_hubspot_pending_companies/i.test(c.text)));
    for (const c of db.calls) assert.ok(!/crm_kv_store|crm_state|erp_|setadesk|assistente|aux_list/i.test(c.text), c.text.slice(0, 80));
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8'));
    assert.match(pkg.scripts['db:migrate:hubspot-pending'], /cli-migrate-hubspot-pending\.js/);
  });
});

describe('CISO B5 — --out com permissão 0600', () => {
  it('arquivo novo e arquivo já existente ficam com 0600', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cce5-b5-'));
    try {
      const novo = path.join(dir, 'novo.json');
      writeOutFileSecure(novo, '{"a":1}');
      assert.equal(fs.statSync(novo).mode & 0o777, 0o600);
      const velho = path.join(dir, 'velho.json');
      fs.writeFileSync(velho, 'antigo', { mode: 0o644 });
      fs.chmodSync(velho, 0o644);
      writeOutFileSecure(velho, '{"b":2}');
      assert.equal(fs.statSync(velho).mode & 0o777, 0o600);
      assert.equal(fs.readFileSync(velho, 'utf8'), '{"b":2}');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

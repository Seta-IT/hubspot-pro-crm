// ============================================================================
// CISO 14/12 (c): carga de donos trata como producao pelo AMBIENTE e pelo BANCO de destino;
// ambos exigem --allow-production (fail-closed). Sem rede: o CLI recusa antes de conectar.
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { assessBackfillProduction, assertBackfillProductionAllowed } from '../src/modules/integration/migrations/production-guard';

const LOCAL = 'postgres://u:segredo@127.0.0.1:5432/stihub';
const NEON_BRANCH = 'postgres://u:segredo@ep-branch-teste-123.us-east-2.aws.neon.tech/neondb?sslmode=verify-full';
const NEON_PROD = 'postgres://u:segredo@ep-prod-999.us-east-2.aws.neon.tech/neondb?sslmode=verify-full';
const env = (e: Record<string, string>) => e as unknown as NodeJS.ProcessEnv;

describe('CISO 14/12 (c): trava de producao do api-v1:backfill-owners', () => {
  it('ambiente de producao (NODE_ENV, Vercel, Cloud Run service/job) exige --allow-production mesmo com banco local', () => {
    for (const e of <Array<Record<string, string>>>[
      { NODE_ENV: 'production' },
      { VERCEL: '1' },
      { VERCEL_ENV: 'production' },
      { VERCEL_ENV: 'preview' },
      { K_SERVICE: 'sti-hub' },
      { CLOUD_RUN_JOB: 'sti-hub-migrate' },
      { CLOUD_RUN_EXECUTION: 'sti-hub-migrate-abc' },
      { K_REVISION: 'sti-hub-00042' },
      { TRUSTED_PROXY_MODE: 'cloudrun' },
    ]) {
      const a = assessBackfillProduction([], env(e), LOCAL);
      assert.equal(a.production, true, JSON.stringify(e));
      assert.equal(a.allowed, false, JSON.stringify(e));
      assert.ok(a.byEnvironment.length > 0);
      assert.throws(() => assertBackfillProductionAllowed(['--apply'], env(e), LOCAL), /producao detectada/);
      assert.equal(assessBackfillProduction(['--allow-production'], env(e), LOCAL).allowed, true);
    }
  });

  it('banco de destino: listado como producao ou remoto desconhecido => producao, mesmo em ambiente de desenvolvimento', () => {
    const dev = env({ NODE_ENV: 'development', STIHUB_PRODUCTION_DATABASE_HOSTS: 'ep-prod-999.us-east-2.aws.neon.tech' });
    const listed = assessBackfillProduction([], dev, NEON_PROD);
    assert.equal(listed.production, true);
    assert.equal(listed.byEnvironment.length, 0);
    assert.match(listed.byDatabase.join(), /STIHUB_PRODUCTION_DATABASE_HOSTS/);
    const unknown = assessBackfillProduction([], env({ NODE_ENV: 'development' }), NEON_BRANCH);
    assert.equal(unknown.production, true, 'remoto desconhecido = producao (fail-closed)');
    assert.equal(unknown.allowed, false);
    // listado como producao vence a allowlist de nao-producao
    const both = env({ STIHUB_PRODUCTION_DATABASE_HOSTS: 'ep-prod-999.us-east-2.aws.neon.tech', STIHUB_NONPRODUCTION_DATABASE_HOSTS: 'ep-prod-999.us-east-2.aws.neon.tech' });
    assert.equal(assessBackfillProduction([], both, NEON_PROD).production, true);
    // URL invalida / sem host => producao
    assert.equal(assessBackfillProduction([], env({}), 'nao-e-url').production, true);
    assert.equal(assessBackfillProduction([], env({}), undefined).production, true);
    // a senha da URL nunca aparece na mensagem
    assert.throws(() => assertBackfillProductionAllowed([], env({}), NEON_BRANCH), (e: Error) => !e.message.includes('segredo'));
  });

  it('so passa sem flag: banco loopback ou branch na allowlist de nao-producao, fora de ambiente de producao', () => {
    assert.equal(assessBackfillProduction([], env({ NODE_ENV: 'development' }), LOCAL).production, false);
    const allow = env({ NODE_ENV: 'test', STIHUB_NONPRODUCTION_DATABASE_HOSTS: 'ep-branch-teste-123.us-east-2.aws.neon.tech' });
    assert.equal(assessBackfillProduction([], allow, NEON_BRANCH).production, false);
    // ambiente de producao + branch na allowlist => continua producao (ambos os caminhos valem)
    assert.equal(assessBackfillProduction([], env({ CLOUD_RUN_JOB: 'x', STIHUB_NONPRODUCTION_DATABASE_HOSTS: 'ep-branch-teste-123.us-east-2.aws.neon.tech' }), NEON_BRANCH).allowed, false);
  });

  it('CLI real recusa antes de conectar (exit 1) por ambiente e por banco; nada e gravado', () => {
    const cli = path.resolve(__dirname, '../src/modules/integration/migrations/cli-record-owners-backfill.js');
    const run = (e: Record<string, string>, args: string[] = []) =>
      spawnSync(process.execPath, [cli, ...args], { env: { PATH: process.env.PATH || '', ...e }, encoding: 'utf8', timeout: 20_000 });
    const byEnv = run({ CLOUD_RUN_JOB: 'sti-hub-migrate', DATABASE_URL: 'postgres://u:segredo@127.0.0.1:1/x' }, ['--apply', '--out', '/tmp/ciso-1412-nao-deve-existir']);
    assert.equal(byEnv.status, 1);
    assert.match(byEnv.stderr, /producao detectada.*CLOUD_RUN_JOB/);
    assert.ok(!byEnv.stderr.includes('segredo'));
    const byDb = run({ NODE_ENV: 'development', DATABASE_URL: 'postgres://u:segredo@db.exemplo-remoto.invalid:5432/x' }, ['--apply']);
    assert.equal(byDb.status, 1);
    assert.match(byDb.stderr, /producao detectada.*banco de destino db\.exemplo-remoto\.invalid/);
  });
});

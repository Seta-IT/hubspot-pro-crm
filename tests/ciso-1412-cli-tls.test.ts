// ============================================================================
// CISO 14/12 (d): nenhum CLI de migracao/backfill/importacao desliga a verificacao de
// certificado do Postgres (rejectUnauthorized:false, sslmode sem verify, NODE_TLS_REJECT_UNAUTHORIZED=0).
// Sem rede: o Pool do pg e lazy (nao conecta ao ser criado).
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { cliPgPoolOptions, InsecureDatabaseTlsError, resolveCliPgConnection } from '../src/db/pg-tls';
import { closePostgresPool, getPostgresPool, useVerifiedTlsForCli } from '../src/db/postgres';

const REMOTE = 'postgres://u:segredo@ep-x-1.us-east-2.aws.neon.tech/neondb';
const env = (e: Record<string, string> = {}) => e as unknown as NodeJS.ProcessEnv;
const ROOT = path.resolve(__dirname, '../..');

describe('CISO 14/12 (d): TLS verificado nos CLIs', () => {
  it('banco remoto: sempre ssl { rejectUnauthorized: true }; parametros ssl* saem da URL (o pg nao sobrescreve)', () => {
    for (const q of ['', '?sslmode=require', '?sslmode=verify-full', '?sslmode=verify-ca&application_name=x']) {
      const c = resolveCliPgConnection(REMOTE + q, env());
      assert.deepEqual(c.ssl, { rejectUnauthorized: true }, q);
      assert.ok(!/sslmode|uselibpqcompat/.test(c.connectionString), c.connectionString);
    }
    assert.match(resolveCliPgConnection(REMOTE + '?sslmode=require&application_name=x', env()).connectionString, /application_name=x/);
    // o objeto final que o pg usa mantem a verificacao ligada
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const ConnectionParameters = require('pg/lib/connection-parameters');
    const cp = new ConnectionParameters(cliPgPoolOptions(REMOTE + '?sslmode=require', { max: 1 }, env()));
    assert.equal(cp.ssl.rejectUnauthorized, true);
  });

  it('recusa (antes de conectar) qualquer configuracao que desligue a verificacao', () => {
    const bad: Array<[string, Record<string, string>]> = [
      [REMOTE + '?sslmode=no-verify', {}],
      [REMOTE + '?sslmode=disable', {}],
      [REMOTE + '?sslmode=prefer', {}],
      [REMOTE + '?sslmode=allow', {}],
      [REMOTE + '?sslmode=require&uselibpqcompat=true', {}],
      [REMOTE + '?sslmode=qualquer', {}],
      [REMOTE, { PGSSLMODE: 'disable' }],
      [REMOTE, { PGSSLMODE: 'no-verify' }],
      [REMOTE + '?sslmode=verify-full', { NODE_TLS_REJECT_UNAUTHORIZED: '0' }],
      ['postgres://u:p@127.0.0.1/x', { NODE_TLS_REJECT_UNAUTHORIZED: '0' }],
      ['nao-e-url', {}],
    ];
    for (const [url, e] of bad) {
      assert.throws(() => resolveCliPgConnection(url, env(e)), (err: Error) => err instanceof InsecureDatabaseTlsError && !err.message.includes('segredo'), `${url} ${JSON.stringify(e)}`);
    }
  });

  it('loopback pode ficar sem TLS (dev local); com sslmode verificador, TLS verificado', () => {
    assert.equal(resolveCliPgConnection('postgres://u:p@localhost:5432/x', env()).ssl, undefined);
    assert.equal(resolveCliPgConnection('postgres://u:p@127.0.0.1:5432/x?sslmode=disable', env()).ssl, undefined);
    assert.deepEqual(resolveCliPgConnection('postgres://u:p@localhost/x?sslmode=require', env()).ssl, { rejectUnauthorized: true });
  });

  it('getPostgresPool em modo CLI: TLS verificado; config insegura => erro, sem pool', async () => {
    const saved = { url: process.env.DATABASE_URL, mode: process.env.PGSSLMODE };
    try {
      useVerifiedTlsForCli();
      process.env.DATABASE_URL = REMOTE + '?sslmode=no-verify';
      delete process.env.PGSSLMODE;
      assert.throws(() => getPostgresPool(), InsecureDatabaseTlsError);
      process.env.DATABASE_URL = REMOTE;
      process.env.PGSSLMODE = 'require';
      const pool = getPostgresPool() as unknown as { options: { ssl: unknown } };
      assert.deepEqual(pool.options.ssl, { rejectUnauthorized: true });
    } finally {
      await closePostgresPool();
      if (saved.url === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = saved.url;
      if (saved.mode === undefined) delete process.env.PGSSLMODE; else process.env.PGSSLMODE = saved.mode;
    }
  });

  it('varredura: nenhum CLI de migracao/backfill/importacao/limpeza desliga a verificacao; todos usam a regra verificada', () => {
    const walk = (dir: string): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(path.join(dir, d.name)) : d.name.endsWith('.ts') ? [path.join(dir, d.name)] : []));
    const clis = [
      ...fs.readdirSync(path.join(ROOT, 'src/db')).filter((f) => /^(cli-.*|.*-migrate)\.ts$/.test(f)).map((f) => path.join(ROOT, 'src/db', f)),
      ...fs.readdirSync(path.join(ROOT, 'src/modules/integration/migrations')).filter((f) => f.startsWith('cli-')).map((f) => path.join(ROOT, 'src/modules/integration/migrations', f)),
      ...walk(path.join(ROOT, 'scripts')),
    ];
    assert.ok(clis.length >= 8, String(clis.length));
    for (const f of clis) {
      const src = fs.readFileSync(f, 'utf8');
      const rel = path.relative(ROOT, f);
      assert.ok(!/rejectUnauthorized\s*:\s*false/.test(src), `${rel}: rejectUnauthorized:false`);
      assert.ok(!/NODE_TLS_REJECT_UNAUTHORIZED\s*=|\[['"]NODE_TLS_REJECT_UNAUTHORIZED['"]\]\s*=/.test(src), `${rel}: NODE_TLS_REJECT_UNAUTHORIZED`);
      assert.ok(!/sslmode=(no-verify|disable|prefer|allow)/.test(src), `${rel}: sslmode sem verificacao`);
      if (/new Pool\(/.test(src)) assert.match(src, /new Pool\(cliPgPoolOptions\(/, `${rel}: Pool sem cliPgPoolOptions`);
      if (/getPostgresPool\(/.test(src) || /from '\.\/setadesk-store'/.test(src)) {
        assert.match(src, /useVerifiedTlsForCli\(\)|useDirectDatabaseUrlForMigrations\(\)/, `${rel}: pool do CLI sem TLS verificado`);
      }
    }
  });
});

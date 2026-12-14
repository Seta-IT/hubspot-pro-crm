// ============================================================================
// CISO 14/12 (revisao dos lotes 2 e 3): ?host= da URL nao burla o TLS dos CLIs nem a trava de
// producao do backfill; JWKS so aceita chave RS256 de assinatura.
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { InsecureDatabaseTlsError, resolveCliPgConnection } from '../src/db/pg-tls';
import { assessBackfillProduction } from '../src/modules/integration/migrations/production-guard';
import { createJwksCache, isUsableRs256Jwk } from '../src/app/lib/cron-oidc';

const env = (e: Record<string, string> = {}) => e as unknown as NodeJS.ProcessEnv;

describe('CISO 14/12 revisao: ?host= na URL', () => {
  it('pg-tls: hostname loopback + ?host= remoto conta como REMOTO (sslmode sem verificacao recusado)', () => {
    for (const q of ['?host=ep-x.us-east-2.aws.neon.tech&sslmode=disable', '?host=ep-x.us-east-2.aws.neon.tech&sslmode=no-verify', '?sslmode=disable&host=10.0.0.5']) {
      assert.throws(() => resolveCliPgConnection('postgres://u:segredo@localhost/db' + q, env()), (e: Error) => e instanceof InsecureDatabaseTlsError && !e.message.includes('segredo'), q);
    }
    const c = resolveCliPgConnection('postgres://u:p@localhost/db?host=ep-x.us-east-2.aws.neon.tech', env());
    assert.deepEqual(c.ssl, { rejectUnauthorized: true });
    assert.equal(c.host, 'ep-x.us-east-2.aws.neon.tech');
    // so loopback de verdade continua podendo ficar sem TLS
    assert.equal(resolveCliPgConnection('postgres://u:p@localhost/db?host=127.0.0.1&sslmode=disable', env()).ssl, undefined);
  });

  it('trava de producao: ?host= remoto desconhecido = producao mesmo com hostname localhost', () => {
    const a = assessBackfillProduction([], env(), 'postgres://u:segredo@localhost/db?host=ep-prod-999.us-east-2.aws.neon.tech');
    assert.equal(a.production, true);
    assert.equal(a.allowed, false);
    assert.ok(!a.byDatabase.join(' ').includes('segredo'));
    const b = assessBackfillProduction([], env({ STIHUB_NONPRODUCTION_DATABASE_HOSTS: 'ep-branch-1.us-east-2.aws.neon.tech' }), 'postgres://u:p@localhost/db?host=ep-branch-1.us-east-2.aws.neon.tech');
    assert.equal(b.production, false);
  });
});

describe('CISO 14/12 revisao: JWKS', () => {
  it('so chave RSA de assinatura RS256 (alg/use, quando declarados)', () => {
    assert.equal(isUsableRs256Jwk({ kid: 'a', kty: 'RSA', n: 'x', e: 'AQAB' }), true);
    assert.equal(isUsableRs256Jwk({ kid: 'a', kty: 'RSA', alg: 'RS256', use: 'sig', n: 'x', e: 'AQAB' }), true);
    assert.equal(isUsableRs256Jwk({ kid: 'a', kty: 'RSA', alg: 'RS512' }), false);
    assert.equal(isUsableRs256Jwk({ kid: 'a', kty: 'RSA', use: 'enc' }), false);
    assert.equal(isUsableRs256Jwk({ kid: 'a', kty: 'EC' }), false);
    assert.equal(isUsableRs256Jwk({ kty: 'RSA' }), false);
  });

  it('cache descarta chave de criptografia (use=enc) com o mesmo kid', async () => {
    const cache = createJwksCache({ fetchJwks: async () => ({ keys: [{ kid: 'k1', kty: 'RSA', use: 'enc', n: 'x', e: 'AQAB' }] }), now: () => 1_000_000 });
    assert.equal(await cache.getKey('k1'), null);
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SetaDeskGraphError } from '../src/modules/setadesk-email/graph-app-client';
import {
  EMAIL_INTAKE_FAILED_CODE,
  emailIntakeFailureLogPayload,
  logEmailIntakeFailure,
} from '../src/modules/setadesk-email/intake-failure-log';

describe('CISO — log do poll de entrada de e-mail', () => {
  it('cfg.code e SetaDeskGraphError.code entram sozinhos; catch generico traz a classe', () => {
    assert.deepEqual(emailIntakeFailureLogPayload({ cfgCode: 'GRAPH_TENANT_MISSING' }), {
      event: EMAIL_INTAKE_FAILED_CODE,
      code: 'GRAPH_TENANT_MISSING',
    });
    assert.deepEqual(emailIntakeFailureLogPayload({ err: new SetaDeskGraphError('GRAPH_TOKEN_DENIED', 401, 'InvalidAuthenticationToken') }), {
      event: EMAIL_INTAKE_FAILED_CODE,
      code: 'GRAPH_TOKEN_DENIED',
    });
    const generic = emailIntakeFailureLogPayload({ err: new TypeError('boom') });
    assert.deepEqual(generic, {
      event: EMAIL_INTAKE_FAILED_CODE,
      code: EMAIL_INTAKE_FAILED_CODE,
      errorClass: 'TypeError',
    });
  });

  it('o JSON de uma linha nao contém mensagem de exceção nem valores de env', () => {
    const fakeDb = 'postgres://user:supersecreta@db.internal:5432/sti';
    const fakeCert = 'MIIKFAKE_PFX_BASE64_VALUE_NOT_REAL';
    const fakePass = 'pwd-cert-nao-real-987';
    const err = new Error(
      `Falha com DATABASE_URL=${fakeDb} SETADESK_GRAPH_CERT_PFX_BASE64=${fakeCert} SETADESK_GRAPH_CERT_PASSWORD=${fakePass}`
    );
    err.name = 'Error';
    const payload = emailIntakeFailureLogPayload({ err });
    const line = JSON.stringify(payload);
    assert.equal(line.includes('\n'), false);
    assert.deepEqual(payload, { event: EMAIL_INTAKE_FAILED_CODE, code: EMAIL_INTAKE_FAILED_CODE, errorClass: 'Error' });
    assert.doesNotMatch(line, /postgres:\/\//);
    assert.doesNotMatch(line, /supersecreta/);
    assert.doesNotMatch(line, /MIIKFAKE/);
    assert.doesNotMatch(line, /pwd-cert-nao-real/);
    assert.doesNotMatch(line, /DATABASE_URL/);
    assert.doesNotMatch(line, /SETADESK_GRAPH_CERT/);
    // Nem vazam valores reais de env, se estiverem definidos nesta sessao.
    for (const key of [
      'DATABASE_URL',
      'SETADESK_GRAPH_CERT_PASSWORD',
      'SETADESK_GRAPH_CERT_PFX_BASE64',
      'RESEND_API_KEY',
      'CRON_SECRET',
    ]) {
      const val = process.env[key];
      if (val && val.length >= 4) assert.equal(line.includes(val), false, key);
    }
  });

  it('console.error recebe so o JSON, sem mensagem crua', () => {
    const lines: string[] = [];
    const orig = console.error;
    console.error = ((...args: unknown[]) => {
      lines.push(args.map((a) => String(a)).join(' '));
    }) as typeof console.error;
    try {
      logEmailIntakeFailure({
        err: new Error('DATABASE_URL=postgres://x:y@z/db token=abc'),
      });
    } finally {
      console.error = orig;
    }
    assert.equal(lines.length, 1);
    assert.doesNotMatch(lines[0], /postgres:\/\//);
    assert.doesNotMatch(lines[0], /token=abc/);
    assert.deepEqual(JSON.parse(lines[0]), {
      event: EMAIL_INTAKE_FAILED_CODE,
      code: EMAIL_INTAKE_FAILED_CODE,
      errorClass: 'Error',
    });
  });
});

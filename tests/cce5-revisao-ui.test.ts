// CCE-5 revisão: viewer.canDecide e aviso de candidata ainda na fila, na camada de UI.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { viewerReadOnly, assignWarningText, hpErrorMessage, HP_CANDIDATE_STILL_PENDING_TEXT } from '../src/app/lib/hubspot-pending-ui';

describe('CCE-5 UI (revisão)', () => {
  it('viewer.canDecide=false deixa a tela somente leitura; ausente ou true não', () => {
    assert.equal(viewerReadOnly({ viewer: { canDecide: false } }), true);
    assert.equal(viewerReadOnly({ viewer: { canDecide: true } }), false);
    assert.equal(viewerReadOnly({}), false);
    assert.equal(viewerReadOnly(null), false);
  });
  it('aviso de candidata ainda na fila depois de vincular', () => {
    assert.equal(assignWarningText({ candidateStillPending: true, warnings: [] }), HP_CANDIDATE_STILL_PENDING_TEXT);
    assert.equal(assignWarningText({ warnings: [{ code: 'CANDIDATE_STILL_PENDING' }] }), HP_CANDIDATE_STILL_PENDING_TEXT);
    assert.equal(assignWarningText({ candidateStillPending: false, warnings: [] }), '');
    assert.ok(!/hubspot/i.test(HP_CANDIDATE_STILL_PENDING_TEXT));
  });
  it('REASON_TOO_LONG tem mensagem própria', () => {
    const m = hpErrorMessage('REASON_TOO_LONG', { maxLength: 1000, length: 1001 }, 400);
    assert.ok(/1\.000/.test(String(m)), String(m));
  });
});

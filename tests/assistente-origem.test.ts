// 18/12: "perdeu o histórico de IA". No Cloud Run req.url chega como http://0.0.0.0:8080, então o
// POST /api/assistente/conversas sempre voltava 403 (ORIGEM) e nenhuma conversa era gravada.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { origemMutacaoPermitida } from '../src/modules/assistente/origem';

const env = { STI_HUB_PUBLIC_ORIGIN: 'https://sti-hub.setatelecom.com.br' };

describe('origem das mutações do assistente (histórico de conversas)', () => {
  it('aceita a origem pública mesmo com req.url interno do Cloud Run', () => {
    assert.equal(origemMutacaoPermitida('https://sti-hub.setatelecom.com.br', 'http://0.0.0.0:8080', env), true);
  });
  it('aceita a própria origem e pedido sem Origin', () => {
    assert.equal(origemMutacaoPermitida('http://localhost:3000', 'http://localhost:3000', {}), true);
    assert.equal(origemMutacaoPermitida(null, 'http://0.0.0.0:8080', env), true);
  });
  it('recusa outra origem (CSRF), inclusive o Chatwoot', () => {
    assert.equal(origemMutacaoPermitida('https://wapp.setatelecom.com.br', 'http://0.0.0.0:8080', env), false);
    assert.equal(origemMutacaoPermitida('https://evil.example', 'http://0.0.0.0:8080', env), false);
    assert.equal(origemMutacaoPermitida('https://sti-hub.setatelecom.com.br', 'http://0.0.0.0:8080', { STI_HUB_PUBLIC_ORIGIN: 'nao-e-url' }), false);
  });
});

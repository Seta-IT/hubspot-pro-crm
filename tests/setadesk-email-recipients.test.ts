// Desk Service 18/12 - "Enviar E-mail ao Cliente" traz os endereços do chamado. Dados sintéticos (example.com).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ticketEmailRecipients } from '../src/app/lib/setadesk-email-recipients';

const OWN = ['suporte@setatelecom.com.br'];

describe('ticketEmailRecipients', () => {
  it('junta contato, solicitante e quem escreveu ao chamado, sem repetir e sem a caixa da Seta', () => {
    const r = ticketEmailRecipients(
      {
        contact: { email: 'Ana@Example.com', firstName: 'Ana', lastName: 'Lima' },
        requesterEmail: 'ana@example.com',
        ccEmails: ['gestor@example.com', 'suporte@setatelecom.com.br'],
        emailMessages: [
          { direction: 'INBOUND', fromEmail: 'Bruno <bruno@example.com>', fromName: 'Bruno' },
          { direction: 'OUTBOUND', fromEmail: 'suporte@setatelecom.com.br' },
          { direction: 'INBOUND', fromEmail: 'suporte@setatelecom.com.br' },
        ],
      },
      OWN
    );
    assert.deepEqual(r.to, ['ana@example.com', 'bruno@example.com']);
    assert.deepEqual(r.cc, ['gestor@example.com']);
    assert.equal(r.recipientName, 'Ana Lima');
  });

  it('chamado aberto por e-mail sem contato usa o solicitante', () => {
    const r = ticketEmailRecipients(
      { requesterEmail: 'carla@example.com', requesterName: 'Carla Souza', contact: null },
      OWN
    );
    assert.deepEqual(r.to, ['carla@example.com']);
    assert.equal(r.recipientName, 'Carla Souza');
  });

  it('sem nenhum e-mail fica vazio e chama de Cliente', () => {
    const r = ticketEmailRecipients({}, OWN);
    assert.deepEqual(r.to, []);
    assert.deepEqual(r.cc, []);
    assert.equal(r.recipientName, 'Cliente');
  });
});

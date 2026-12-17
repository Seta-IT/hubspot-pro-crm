// Item 3 da auditoria (15/12/2026): grupos enormes de contatos (central telefônica, e-mail genérico)
// estouravam "Set maximum size exceeded" e derrubavam o bootstrap. Agora há limite por grupo,
// e o índice incremental continua igual à detecção completa quando um grupo cruza o limite.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Contact } from '../src/db/types';
import { CONTACT_EXACT_GROUP_MAX, detectDuplicateContacts } from '../src/modules/data-health/deduplication';
import { DuplicatesIndex } from '../src/modules/data-health/duplicates-index';

const mk = (i: number, extra: Partial<Contact> = {}) =>
  ({ id: 'k' + i, firstName: 'Nome' + i, lastName: 'Sobrenome', email: 'n' + i + '@empresa' + i + '.com.br', phone: null, companyId: null, completenessScore: 50, updatedAt: '2026-12-01T00:00:00.000Z', createdAt: 'x', customProperties: {}, ...extra }) as unknown as Contact;

describe('Limite dos grupos de contatos duplicados', () => {
  it('6.500 contatos com a mesma central telefônica não derrubam a detecção', () => {
    const contacts = Array.from({ length: 6500 }, (_, i) => mk(i, { phone: '+55 11 3000-0000' }));
    const t0 = Date.now();
    assert.deepEqual(detectDuplicateContacts(contacts), []);
    assert.ok(Date.now() - t0 < 5000);
  });

  it('grupo pequeno de telefone igual continua gerando pares', () => {
    const contacts = [mk(1, { phone: '+55 11 99999-0000' }), mk(2, { phone: '+55 11 99999-0000' }), mk(3)];
    const r = detectDuplicateContacts(contacts);
    assert.equal(r.length, 1);
    assert.match(r[0].matchReasons.join(' '), /Telefone/);
  });

  it('índice incremental = detecção completa quando o grupo cruza o limite e volta', () => {
    const phone = '+55 11 98888-0000';
    const contacts = Array.from({ length: CONTACT_EXACT_GROUP_MAX }, (_, i) => mk(i, { phone, companyId: i < 4 ? 'c1' : null, firstName: i < 4 ? 'Ana' : 'Nome' + i }));
    const idx = new DuplicatesIndex();
    const same = (label: string) => {
      assert.ok(idx.trySyncFresh(contacts, []), label);
      assert.deepEqual(idx.read(contacts, [], [], [])!.contactDuplicates, detectDuplicateContacts(contacts), label);
    };
    same('no limite');
    assert.ok(detectDuplicateContacts(contacts).length > 1000);
    contacts.push(mk(999, { phone }));
    same('passou do limite');
    assert.ok(detectDuplicateContacts(contacts).length < 10, 'só os pares da mesma empresa');
    contacts.pop();
    same('voltou para o limite');
    (contacts[5] as { phone: string | null }).phone = null;
    contacts.push(mk(1000, { phone }), mk(1001, { phone }));
    same('troca de membros');
  });
});

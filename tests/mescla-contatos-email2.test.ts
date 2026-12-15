// Mescla de contatos sem perder e-mail/telefone (Marcéllo, 15/12/2026): Moacir, Rodrigo, Claudia, Juliano.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createInMemoryRepository } from '../src/db/repository';
import { DataHealthService } from '../src/modules/data-health/health-service';
import { buildContactMergePlan, detectDuplicateContacts } from '../src/modules/data-health/deduplication';
import { isGenericContactEmail, haveDifferentSurnames } from '../src/modules/data-health/contact-merge-channels';
import { contactEmailList } from '../src/app/lib/contact-record';
import type { Contact } from '../src/db/types';

function mk(repo: ReturnType<typeof createInMemoryRepository>, c: Partial<Contact> & { firstName: string; email: string }) {
  const created = repo.createContact({ firstName: c.firstName, lastName: c.lastName || '', email: c.email, phone: c.phone || undefined, companyId: c.companyId || undefined } as never);
  if (c.customProperties) repo.updateContact(created.id, { customProperties: c.customProperties });
  return repo.getContactById(created.id)!;
}
const pairOf = (pairs: ReturnType<typeof detectDuplicateContacts>, a: string, b: string) =>
  pairs.find((p) => [p.primary.id, p.duplicate.id].includes(a) && [p.primary.id, p.duplicate.id].includes(b));

describe('Mescla de contatos: mantém E-mail e E-mail 2', () => {
  it('Moacir: mantém randon e controil; telefone igual não é duplicado', () => {
    const repo = createInMemoryRepository();
    const a = mk(repo, { firstName: 'Moacir', lastName: 'Demoliner', email: 'moacir.demoliner@randon.com.br', phone: '(51) 2111-9410' });
    const b = mk(repo, { firstName: 'Moacir', lastName: 'Demoliner', email: 'moacir.demoliner@controil.com.br', phone: '51-2111-9410' });
    const plan = buildContactMergePlan(a, b, [], 97);
    assert.equal(plan.mergedFields.email, 'moacir.demoliner@randon.com.br');
    assert.equal((plan.mergedFields.customProperties as Record<string, unknown>).email2, 'moacir.demoliner@controil.com.br');
    const res = new DataHealthService().mergeRecords(repo, { entityType: 'CONTACT', primaryId: a.id, duplicateId: b.id });
    const m = repo.getContactById(a.id)!;
    assert.equal(m.email, 'moacir.demoliner@randon.com.br');
    assert.equal(m.customProperties.email2, 'moacir.demoliner@controil.com.br');
    assert.deepEqual(contactEmailList(m), ['moacir.demoliner@randon.com.br', 'moacir.demoliner@controil.com.br']);
    assert.ok(!m.customProperties.phone2, 'telefone igual não vira Telefone 2');
    assert.equal(repo.getContactById(b.id), undefined);
    assert.ok(res.success);
  });

  it('email2 já ocupado: o e-mail do duplicado vai para additionalEmails, sem perder o email2', () => {
    const repo = createInMemoryRepository();
    const a = mk(repo, { firstName: 'Moacir', lastName: 'Demoliner', email: 'moacir.demoliner@randon.com.br', customProperties: { email2: 'moacir@pessoal.example.com' } });
    const b = mk(repo, { firstName: 'Moacir', lastName: 'Demoliner', email: 'MOACIR.DEMOLINER@controil.com.br' });
    new DataHealthService().mergeRecords(repo, { entityType: 'CONTACT', primaryId: a.id, duplicateId: b.id });
    const m = repo.getContactById(a.id)!;
    assert.equal(m.customProperties.email2, 'moacir@pessoal.example.com');
    assert.deepEqual(m.customProperties.additionalEmails, ['moacir.demoliner@controil.com.br']);
  });

  it('e-mail igual (maiúsculas) não é repetido; telefones diferentes vão para phone2', () => {
    const repo = createInMemoryRepository();
    const a = mk(repo, { firstName: 'Ana', lastName: 'Lima', email: 'ana@acme.com.br', phone: '(11) 3333-4444' });
    const b = mk(repo, { firstName: 'Ana', lastName: 'Lima', email: 'ANA@acme.com.br', phone: '(11) 98888-7777', customProperties: { phone2: '(11) 97777-6666' } });
    new DataHealthService().mergeRecords(repo, { entityType: 'CONTACT', primaryId: a.id, duplicateId: b.id });
    const m = repo.getContactById(a.id)!;
    assert.ok(!m.customProperties.email2);
    const phones = [m.customProperties.phone2, m.customProperties.mobile, ...((m.customProperties.additionalPhones as string[]) || [])]
      .filter(Boolean)
      .map((p) => String(p).replace(/\D+/g, '').replace(/^55/, ''));
    assert.ok(phones.includes('11988887777'), JSON.stringify(m.customProperties));
    assert.ok(phones.includes('11977776666'), JSON.stringify(m.customProperties));
  });

  it('audit registra para onde foi cada e-mail e telefone', () => {
    const repo = createInMemoryRepository();
    const a = mk(repo, { firstName: 'Moacir', lastName: 'Demoliner', email: 'moacir.demoliner@randon.com.br', phone: '(51) 2111-9410' });
    const b = mk(repo, { firstName: 'Moacir', lastName: 'Demoliner', email: 'moacir.demoliner@controil.com.br', phone: '(51) 2111-9410' });
    new DataHealthService().mergeRecords(repo, { entityType: 'CONTACT', primaryId: a.id, duplicateId: b.id });
    const log = repo.listCrmRecordAudit({ action: 'MERGE' }).data.find((e) => e.entityId === a.id)!;
    assert.ok(log);
    const ed = log.metadata!.emailDestinations as Array<{ value: string; to: string }>;
    assert.deepEqual(ed.map((x) => [x.value, x.to]), [
      ['moacir.demoliner@randon.com.br', 'email'],
      ['moacir.demoliner@controil.com.br', 'email2'],
    ]);
    const pd = log.metadata!.phoneDestinations as Array<{ to: string }>;
    assert.equal(pd.length, 1);
    assert.equal(pd[0].to, 'phone');
  });

  it('busca de contatos encontra pelo email2, adicionais e telefones adicionais/celular', () => {
    const repo = createInMemoryRepository();
    const a = mk(repo, {
      firstName: 'Moacir', lastName: 'Demoliner', email: 'moacir.demoliner@randon.com.br', phone: '(51) 2111-9410',
      customProperties: { email2: 'moacir.demoliner@controil.com.br', additionalEmails: ['md.outro@example.com'], phone2: '(51) 3222-1111', mobile: '(51) 99123-4567' },
    });
    for (const q of ['controil', 'md.outro', '32221111', '991234567', '(51) 99123-4567']) {
      assert.ok(repo.listContacts({ search: q }).some((c) => c.id === a.id), `busca por ${q}`);
    }
    assert.ok(!repo.listContacts({ search: 'inexistente-xyz' }).some((c) => c.id === a.id));
  });

  it('deduplicador casa pelo email2 e pelo telefone adicional', () => {
    const repo = createInMemoryRepository();
    const a = mk(repo, { firstName: 'Carlos', lastName: 'Souza', email: 'carlos@empresa-a.com.br', customProperties: { email2: 'carlos.souza@empresa-b.com.br' } });
    const b = mk(repo, { firstName: 'Carlos', lastName: 'Souza', email: 'Carlos.Souza@empresa-b.com.br' });
    const p = pairOf(detectDuplicateContacts(repo.listContacts()), a.id, b.id);
    assert.ok(p, 'par pelo email2');
    assert.ok(p!.matchReasons.some((r) => r.startsWith('E-mail idêntico')), JSON.stringify(p!.matchReasons));

    const c = mk(repo, { firstName: 'Bruna', lastName: 'Alves', email: 'bruna@x1.com.br', phone: '(21) 3000-1000', customProperties: { mobile: '(21) 98111-2222' } });
    const d = mk(repo, { firstName: 'Bruna', lastName: 'Alves', email: 'bruna.alves@x2.com.br', phone: '(21) 98111-2222' });
    const p2 = pairOf(detectDuplicateContacts(repo.listContacts()), c.id, d.id);
    assert.ok(p2, 'par pelo celular');
    assert.ok(p2!.matchReasons.some((r) => r.startsWith('Telefone E.164')), JSON.stringify(p2!.matchReasons));
  });
});

describe('Deduplicador: sobrenome diferente e telefone geral', () => {
  it('Rodrigo Santos x Rodrigo Miranda: nota cai bastante e a prévia avisa sobrenome diferente', () => {
    const repo = createInMemoryRepository();
    const comp = repo.createCompany({ name: 'São Camilo' } as never);
    const a = mk(repo, { firstName: 'Rodrigo', lastName: 'Santos', email: 'rodrigo@saocamilo.br', phone: '(11) 3868-5173', companyId: comp.id });
    const b = mk(repo, { firstName: 'Rodrigo', lastName: 'Miranda', email: 'rodrigo.miranda@saocamilo.br', phone: '55 11 3868 5173', companyId: comp.id });
    mk(repo, { firstName: 'Adriano', lastName: 'Cruz', email: 'adriano.cruz@saocamilo.br', phone: '(11) 3868-5173', companyId: comp.id });
    const p = pairOf(detectDuplicateContacts(repo.listContacts()), a.id, b.id);
    assert.ok(p, 'continua listado, com aviso');
    assert.ok(p!.confidenceScore < 60, `nota ${p!.confidenceScore}`);
    assert.equal(p!.differentSurnameWarning, 'Sobrenome diferente — podem ser pessoas diferentes');
    assert.ok(p!.matchReasons.some((r) => r.startsWith('Telefone geral da empresa')));
    assert.equal((p!.suggestedMerge.mergedFields.customProperties as Record<string, unknown>).email2, p!.duplicate.email);
  });

  it('telefone geral não soma como sinal forte, mas mesmo sobrenome mantém a nota do nome', () => {
    const repo = createInMemoryRepository();
    const ids = ['um', 'dois', 'tres'].map(
      (n) => mk(repo, { firstName: 'Contato', lastName: n === 'um' ? 'Um' : n === 'dois' ? 'Dois' : 'Tres', email: `${n}@geral.com.br`, phone: '(11) 4000-1234' }).id
    );
    const stored = repo.getContactById(ids[0])!;
    assert.ok(String(stored.phone || '').includes('4000'), `telefone gravado: ${stored.phone}`);
    const pairs = detectDuplicateContacts(repo.listContacts()).filter(
      (p) => ids.includes(p.primary.id) && ids.includes(p.duplicate.id)
    );
    for (const p of pairs) assert.ok(!p.matchReasons.some((r) => r.startsWith('Telefone E.164')), JSON.stringify(p.matchReasons));
  });

  it('sobrenome ausente ("Claudia") não é sobrenome diferente', () => {
    assert.equal(haveDifferentSurnames({ firstName: 'Claudia', lastName: 'Caltran' }, { firstName: 'Claudia', lastName: '' }), false);
    assert.equal(haveDifferentSurnames({ firstName: 'Rodrigo', lastName: 'Santos' }, { firstName: 'Rodrigo', lastName: 'Miranda' }), true);
    assert.equal(haveDifferentSurnames({ firstName: 'José', lastName: 'Gonçalves' }, { firstName: 'José', lastName: 'Goncalves' }), false);
  });
});

describe('Caixa genérica e empresas diferentes', () => {
  it('Claudia Caltran x Claudia (comercial@): pessoal fica principal, comercial@ vira E-mail 2, sem aviso de sobrenome', () => {
    const repo = createInMemoryRepository();
    const a = mk(repo, { firstName: 'Claudia', lastName: 'Caltran', email: 'claudia.caltran@altistech.com.br', phone: '011 39959233' });
    const b = mk(repo, { firstName: 'Claudia', lastName: '', email: 'comercial@altistech.com.br', phone: '(11) 3995-9233' });
    // Mesmo se a caixa genérica for o principal escolhido, ela não vira o e-mail principal.
    for (const [p, d] of [[a, b], [b, a]] as const) {
      const plan = buildContactMergePlan(p, d, [], 90);
      assert.equal(plan.mergedFields.email, 'claudia.caltran@altistech.com.br');
      assert.equal((plan.mergedFields.customProperties as Record<string, unknown>).email2, 'comercial@altistech.com.br');
      assert.deepEqual(plan.warnings, []);
    }
    const pair = pairOf(detectDuplicateContacts(repo.listContacts()), a.id, b.id);
    assert.ok(pair);
    assert.equal(pair!.differentSurnameWarning, undefined);
    new DataHealthService().mergeRecords(repo, { entityType: 'CONTACT', primaryId: b.id, duplicateId: a.id });
    const m = repo.getContactById(b.id)!;
    assert.equal(m.email, 'claudia.caltran@altistech.com.br');
    assert.equal(m.customProperties.email2, 'comercial@altistech.com.br');
  });

  it('detecta caixas genéricas', () => {
    for (const e of ['comercial@x.com', 'contato@x.com', 'vendas@x.com', 'financeiro@x.com', 'suporte@x.com', 'atendimento@x.com', 'adm@x.com', 'info@x.com', 'nfe@x.com', 'vendas2@x.com'])
      assert.ok(isGenericContactEmail(e), e);
    for (const e of ['claudia.caltran@x.com', 'rodrigo@x.com', 'nfeuser@x.com']) assert.ok(!isGenericContactEmail(e), e);
  });

  it('Juliano: domínios corporativos diferentes mantêm os dois e-mails, avisam e não trocam a empresa', () => {
    const repo = createInMemoryRepository();
    const expressa = repo.createCompany({ name: 'Expressa' } as never);
    const bitebit = repo.createCompany({ name: 'Bitebit' } as never);
    const a = mk(repo, { firstName: 'Juliano', lastName: 'Dalpasqual', email: 'juliano.dalpasqual@expressa.com', phone: '+55 (11) 98640-6075', companyId: expressa.id });
    const b = mk(repo, { firstName: 'Juliano', lastName: 'Dalpasqual', email: 'juliano.dalpasqual@bitebit.com.br', phone: '(11) 986406075', companyId: bitebit.id });
    const pair = pairOf(detectDuplicateContacts(repo.listContacts()), a.id, b.id)!;
    assert.ok(pair);
    assert.deepEqual(pair.suggestedMerge.warnings, ['E-mails de empresas diferentes']);
    assert.equal(pair.differentSurnameWarning, undefined);
    assert.equal(pair.suggestedMerge.mergedFields.companyId, pair.primary.companyId);

    // Principal sem empresa: não herda a empresa do duplicado.
    const c = mk(repo, { firstName: 'Juliano', lastName: 'Dalpasqual', email: 'juliano.dalpasqual@bitebit.com.br', phone: '(11) 986406075', companyId: bitebit.id });
    const d = mk(repo, { firstName: 'Juliano', lastName: 'Dalpasqual', email: 'juliano.d@expressa.com', phone: '(11) 986406075' });
    new DataHealthService().mergeRecords(repo, { entityType: 'CONTACT', primaryId: d.id, duplicateId: c.id, fieldOverrides: { companyId: bitebit.id } });
    const m = repo.getContactById(d.id)!;
    assert.equal(m.companyId ?? null, null);
    assert.deepEqual(contactEmailList(m).sort(), ['juliano.d@expressa.com', 'juliano.dalpasqual@bitebit.com.br']);
    const log = repo.listCrmRecordAudit({ action: 'MERGE' }).data.find((e) => e.entityId === d.id)!;
    assert.deepEqual(log.metadata!.mergeWarnings, ['E-mails de empresas diferentes']);
  });

  it('gmail x empresa não é "empresas diferentes"', () => {
    const repo = createInMemoryRepository();
    const a = mk(repo, { firstName: 'Lia', lastName: 'Reis', email: 'lia.reis@gmail.com' });
    const b = mk(repo, { firstName: 'Lia', lastName: 'Reis', email: 'lia@empresa.com.br' });
    const plan = buildContactMergePlan(a, b, [], 90);
    assert.deepEqual(plan.warnings, []);
  });
});

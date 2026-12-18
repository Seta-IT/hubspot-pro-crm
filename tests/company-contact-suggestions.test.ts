import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSuggestedContactLinkPatch,
  companyEmailDomains,
  duplicateCompaniesForCompany,
  suggestContactsForCompany,
} from '../src/app/lib/company-record';

const erp = {
  id: 'comp-gc-1',
  name: 'LOCAR GUINDASTES',
  cnpj: '43.368.422/0001-27',
  domain: 'locar.com.br',
  customProperties: { gestaoClickClientId: '1', emailFinanceiroNfe: 'dpfiscal@locar.com.br' },
};
const secundaria = {
  id: 'comp-hs-9',
  name: 'Locar',
  cnpj: null,
  domain: 'locar.com.br',
  customProperties: { crmBase: 'SECUNDARIA', semCnpj: true },
};
const outra = { id: 'comp-gc-2', name: 'Outra', cnpj: '11.111.111/0001-11', domain: 'outra.com.br', customProperties: { gestaoClickClientId: '2' } };
const byId = (id: string) => [erp, secundaria, outra].find((c) => c.id === id);

test('domínios da empresa ignoram provedores gratuitos e a Seta', () => {
  assert.deepEqual(companyEmailDomains({ domain: 'https://www.locar.com.br/', customProperties: { email: 'x@gmail.com', emailComercial: 'y@setatelecom.com.br' } }), ['locar.com.br']);
});

test('sugere contatos do mesmo domínio fora da empresa, sem empresa primeiro', () => {
  const contacts = [
    { id: 'a', email: 'moacir@locar.com.br', companyId: 'comp-hs-9' },
    { id: 'b', email: 'novo@locar.com.br', companyId: null },
    { id: 'c', email: 'ja@locar.com.br', companyId: 'comp-gc-1' },
    { id: 'd', email: 'assoc@locar.com.br', companyId: 'comp-gc-2', customProperties: { associatedCompanyIds: ['comp-gc-1'] } },
    { id: 'e', email: 'fulano@gmail.com', companyId: null },
  ];
  const s = suggestContactsForCompany(erp, contacts, byId);
  assert.deepEqual(s.map((x) => x.contact.id), ['b', 'a']);
  assert.equal(s[1].currentCompany?.base, 'SECUNDARIA');
  assert.equal(s[1].currentCompany?.hasCnpj, false);
});

test('vincular: secundária sem CNPJ passa para a empresa do ERP e fica associada', () => {
  const patch = buildSuggestedContactLinkPatch({ id: 'a', companyId: 'comp-hs-9', customProperties: {} }, erp, { base: 'SECUNDARIA', hasCnpj: false });
  assert.equal(patch.companyId, 'comp-gc-1');
  assert.deepEqual((patch.customProperties as Record<string, unknown>).associatedCompanyIds, ['comp-hs-9']);
  assert.deepEqual(buildSuggestedContactLinkPatch({ id: 'b', companyId: null }, erp, null), { companyId: 'comp-gc-1' });
  // Contato de outra empresa com CNPJ: só associa, não troca a principal.
  const p3 = buildSuggestedContactLinkPatch({ id: 'd', companyId: 'comp-gc-2', customProperties: {} }, erp, { base: 'PRINCIPAL', hasCnpj: true });
  assert.equal(p3.companyId, undefined);
  assert.deepEqual((p3.customProperties as Record<string, unknown>).associatedCompanyIds, ['comp-gc-1']);
});

test('cadastro duplicado: só para a empresa principal e só secundárias sem CNPJ', () => {
  const contacts = [
    { id: 'a', companyId: 'comp-hs-9' },
    { id: 'b', companyId: 'comp-hs-9' },
  ];
  assert.deepEqual(duplicateCompaniesForCompany(erp, [erp, secundaria, outra], contacts), [{ id: 'comp-hs-9', name: 'Locar', contactsCount: 2 }]);
  assert.deepEqual(duplicateCompaniesForCompany(secundaria, [erp, secundaria, outra], contacts), []);
});

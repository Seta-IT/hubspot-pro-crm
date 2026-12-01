import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import AssocRecordCard from '../src/app/components/AssocRecordCard';
import {
  collectAssociatedContacts,
  companyDomainHref,
  displayCompanyPhone,
  displayContactPhone,
  firstRealEmail,
  formatAssocDate,
  preferRicherContact,
  type AssocContactLike,
} from '../src/app/lib/assoc-record-card';
import { canViewCrmItemFromPermissions } from '../src/app/lib/deal-sidebar-edit';
import { displayContactEmail } from '../src/modules/data-health/invented-contact-email';

const src = (...parts: string[]) => readFileSync(join(process.cwd(), ...parts), 'utf8');

const slim: AssocContactLike = {
  id: 'c-paulo',
  firstName: 'Paulo',
  lastName: 'Cunha',
  email: '',
  phone: null,
  jobTitle: null,
};

const full: AssocContactLike = {
  id: 'c-paulo',
  firstName: 'Paulo',
  lastName: 'Cunha',
  email: 'paulo.cunha@foxconn.com',
  phone: '11987654321',
  normalizedPhone: '+5511987654321',
  jobTitle: 'Gerente de TI',
  companyId: 'co-fox',
  customProperties: {},
};

describe('Cards de associação (contato, empresa, negócio)', () => {
  it('completa e-mail, telefone e cargo quando o contato do negócio vem incompleto', () => {
    const merged = preferRicherContact(full, slim);
    assert.equal(firstRealEmail(merged?.email), 'paulo.cunha@foxconn.com');
    assert.equal(displayContactPhone(merged!), displayContactPhone(full));
    assert.equal(merged?.jobTitle, 'Gerente de TI');
    const list = collectAssociatedContacts({
      dealContact: slim,
      dealContactId: 'c-paulo',
      dealCompanyId: 'co-fox',
      contacts: [full],
    });
    assert.equal(list.length, 1);
    assert.equal(firstRealEmail(list[0].email), 'paulo.cunha@foxconn.com');
    assert.ok(displayContactPhone(list[0]) !== '--');
  });

  it('mascara e-mail inventado e lê telefone/domínio de customProperties', () => {
    const invented = 'paulo.qyf0@contato.setatelecom.com.br';
    assert.equal(displayContactEmail(invented), '--');
    assert.equal(firstRealEmail(invented, 'paulo.cunha@foxconn.com'), 'paulo.cunha@foxconn.com');
    assert.equal(
      displayContactPhone({
        id: 'c1',
        customProperties: { mobilePhone: '1139584929' },
      }) !== '--',
      true
    );
    assert.equal(
      displayCompanyPhone({ id: 'co1', name: 'FOXCONN', customProperties: { telefone: '1139584929' } }) !== '--',
      true
    );
    assert.equal(companyDomainHref({ id: 'co1', name: 'FOXCONN', domain: 'foxconn.com.br' }), 'https://foxconn.com.br');
    assert.equal(formatAssocDate('2026-12-15T12:00:00.000Z').includes('2026'), true);
  });

  it('o card renderiza nome clicável, e-mail com copiar e dados do negócio', () => {
    const contactHtml = renderToStaticMarkup(
      React.createElement(AssocRecordCard, {
        kind: 'contact',
        contact: full,
        canOpen: true,
        onOpen: () => {},
        canSendEmail: true,
        onEmail: () => {},
      })
    );
    assert.ok(contactHtml.includes('data-testid="assoc-card-contact"'));
    assert.ok(contactHtml.includes('data-testid="assoc-card-name"'));
    assert.ok(contactHtml.includes('paulo.cunha@foxconn.com'));
    assert.ok(contactHtml.includes('data-testid="assoc-card-copy-email"'));
    assert.ok(contactHtml.includes('Gerente de TI'));
    assert.ok(contactHtml.includes('type="button"'));

    const hiddenEmail = renderToStaticMarkup(
      React.createElement(AssocRecordCard, {
        kind: 'contact',
        contact: { ...full, email: 'paulo.qyf0@contato.setatelecom.com.br' },
        canOpen: false,
      })
    );
    assert.ok(hiddenEmail.includes('--'));
    assert.ok(!hiddenEmail.includes('assoc-card-copy-email'));

    const companyHtml = renderToStaticMarkup(
      React.createElement(AssocRecordCard, {
        kind: 'company',
        company: { id: 'co1', name: 'FOXCONN BRASIL', domain: 'foxconn.com.br', customProperties: { phone: '1130000000' } },
        canOpen: true,
        onOpen: () => {},
        isPrimary: true,
      })
    );
    assert.ok(companyHtml.includes('FOXCONN BRASIL'));
    assert.ok(companyHtml.includes('foxconn.com.br'));
    assert.ok(companyHtml.includes('data-testid="assoc-card-copy-domain"'));
    assert.ok(companyHtml.includes('Principal'));

    const dealHtml = renderToStaticMarkup(
      React.createElement(AssocRecordCard, {
        kind: 'deal',
        deal: {
          id: 'd1',
          title: 'Venda de Switches Cisco C3850',
          value: 150000,
          expectedCloseDate: '2026-12-15T12:00:00.000Z',
          stageName: 'Proposta Enviada',
        },
        canOpen: true,
        onOpen: () => {},
      })
    );
    assert.ok(dealHtml.includes('Venda de Switches Cisco C3850'));
    assert.ok(dealHtml.includes('Proposta Enviada'));
    assert.ok(dealHtml.includes('data-testid="assoc-card-deal-value"'));
    assert.ok(dealHtml.includes('data-testid="assoc-card-deal-close"'));
  });

  it('a visualização de contato/empresa/negócio é fail-closed sem view na matriz', () => {
    assert.equal(canViewCrmItemFromPermissions(null, 'crm.contacts'), false);
    assert.equal(canViewCrmItemFromPermissions({}, 'crm.companies'), false);
    assert.equal(canViewCrmItemFromPermissions({ itemPermissions: {} }, 'crm.deals_kanban'), false);
    assert.equal(
      canViewCrmItemFromPermissions({ itemPermissions: { 'crm.contacts': { edit: true } } }, 'crm.contacts'),
      false
    );
    assert.equal(
      canViewCrmItemFromPermissions(
        { crmItemPermissions: { 'crm.contacts': { view: true, edit: false } } },
        'crm.contacts'
      ),
      true
    );
  });

  it('o mesmo componente é usado nas fichas de negócio, contato e empresa, sem duplicar o card', () => {
    const drawer = src('src/app/components/DealRecordDrawer.tsx');
    // Blocos da ficha de contato vivem em contact-record/ContactRecordSections (drawer + página).
    const contact =
      src('src/app/components/ContactDetailDrawer.tsx') + src('src/app/components/contact-record/ContactRecordSections.tsx');
    const companies = src('src/app/components/ContactsCompaniesTab.tsx');
    const page = src('src/app/page.tsx');
    const kanban = src('src/app/components/DealsKanbanTab.tsx');

    assert.match(drawer, /<AssocRecordCard/);
    assert.match(drawer, /kind="contact"/);
    assert.match(drawer, /kind="company"/);
    assert.match(drawer, /kind="deal"/);
    assert.match(drawer, /collectAssociatedContacts/);
    assert.match(drawer, /openComposer/);
    assert.match(drawer, /onOpenContact/);
    assert.match(contact, /<AssocRecordCard/);
    assert.match(contact, /kind="company"/);
    assert.match(contact, /kind="deal"/);
    assert.match(companies, /<AssocRecordCard/);
    assert.match(companies, /kind="contact"/);
    assert.match(companies, /kind="deal"/);
    assert.match(companies, /<CrmEmailComposerModal/);
    assert.match(page, /openContactRecord/);
    assert.match(page, /openCompanyRecord/);
    assert.match(page, /openDealRecord/);
    assert.match(page, /canViewCrmItemFromPermissions/);
    assert.match(kanban, /onOpenContact=\{onOpenContact\}/);
    assert.doesNotMatch(drawer, /displayContactEmail\(c\.email\)/);
  });
});

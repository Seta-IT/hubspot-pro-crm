// 17-18/12/2026: e-mail de proposta por tipo de orçamento e campos chave ("Inserir campo")
// nos Modelos de e-mail e nos compositores.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  EMAIL_MERGE_FIELD_GROUPS,
  insertAtCursor,
  renderEmailMergeFields,
} from '../src/app/lib/email-merge-fields';
import {
  PROPOSAL_EMAIL_TEMPLATES,
  buildProposalEmailMergeValues,
  pickProposalEmailTemplate,
  proposalEmailBudgetType,
  renderProposalEmail,
  type ProposalEmailSource,
} from '../src/app/lib/proposal-email-templates';
import { buildProposalCrmEmailPayload } from '../src/app/lib/proposal-crm-email-payload';
import { createInMemoryRepository } from '../src/db/repository';
import type { ErpCommercialProposal } from '../src/db/types';

const brl = (n: number) => n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

const base: ProposalEmailSource = {
  code: '4737',
  companyName: 'ACME Ltda',
  companyCnpj: '12.345.678/0001-90',
  contactName: 'Ana Souza',
  contactEmail: 'ana@acme.com.br',
  sellerName: 'Dauana Magnavita de Alencar',
  sellerEmail: 'dauana@setatelecom.com.br',
  sellerPhone: '(11) 97777-1234',
  contractMonths: 36,
  validUntil: '2027-01-15',
  deliveryLeadTime: '15 dias úteis',
  monthlyRecurringTotal: 1500,
  oneTimeSetupTotal: 800,
  totalContractValue: 54800,
};

function render(p: ProposalEmailSource, link = 'https://sti-hub.setatelecom.com.br/p/abc') {
  const bt = proposalEmailBudgetType(p);
  const values = { ...buildProposalEmailMergeValues(p), 'proposal.link': link };
  return renderProposalEmail(pickProposalEmailTemplate(bt), values);
}

describe('campos chave do e-mail', () => {
  it('catálogo tem contato, empresa, negócio, proposta e vendedor, sem chave repetida', () => {
    assert.deepEqual(
      EMAIL_MERGE_FIELD_GROUPS.map((g) => g.id),
      ['contact', 'company', 'deal', 'proposal', 'sender']
    );
    const keys = EMAIL_MERGE_FIELD_GROUPS.flatMap((g) => g.fields.map((f) => f.key));
    assert.equal(new Set(keys).size, keys.length);
  });

  it('troca campos e nomes antigos; desconhecido fica como está', () => {
    const out = renderEmailMergeFields('Olá {{ contact.firstName }} da {{companyName}} {{x.y}}', {
      'contact.firstName': 'Ana',
      'company.name': 'ACME',
    });
    assert.equal(out, 'Olá Ana da ACME {{x.y}}');
  });

  it('dropEmptyLines tira só a linha com campo vazio', () => {
    const out = renderEmailMergeFields('a\n• Prazo: {{p}}\n• Valor: {{v}}\nfim', { p: '', v: 'R$ 1' }, { dropEmptyLines: true });
    assert.equal(out, 'a\n• Valor: R$ 1\nfim');
  });

  it('insere no cursor (ou no fim)', () => {
    assert.deepEqual(insertAtCursor('Olá , tudo bem', '{{contact.firstName}}', 4, 4), {
      value: 'Olá {{contact.firstName}}, tudo bem',
      cursor: 25,
    });
    assert.equal(insertAtCursor('abc', 'X').value, 'abcX');
    assert.equal(insertAtCursor('abcdef', 'X', 1, 4).value, 'aXef');
  });
});

describe('e-mail de proposta por tipo de orçamento', () => {
  it('há um modelo por tipo, com id fixo', () => {
    assert.deepEqual(
      PROPOSAL_EMAIL_TEMPLATES.map((t) => t.budgetType).sort(),
      ['CONJUNTO', 'LOCACAO', 'PRODUTOS', 'SERVICOS', 'SPARE_PARTS']
    );
  });

  it('só a locação cita a dispensa de ISS', () => {
    for (const bt of ['PRODUTOS', 'SPARE_PARTS', 'SERVICOS', 'CONJUNTO'] as const) {
      const { body } = render({ ...base, budgetType: bt });
      assert.ok(!/ISS/.test(body), `${bt} não pode citar ISS`);
    }
    assert.match(render({ ...base, budgetType: 'LOCACAO' }).body, /não há incidência de ISS/);
  });

  it('locação mostra mensalidade, implantação e prazo; produtos mostram valor total e entrega', () => {
    const loc = render({ ...base, budgetType: 'LOCACAO' });
    assert.match(loc.subject, /^Proposta Seta Telecom nº 4737: locação de equipamentos \| ACME Ltda$/);
    assert.ok(loc.body.includes(`• Mensalidade: ${brl(1500)}`));
    assert.ok(loc.body.includes(`• Taxa de implantação: ${brl(800)}`));
    assert.ok(loc.body.includes('• Prazo do contrato: 36 meses'));
    assert.ok(loc.body.includes('• Validade da proposta: 15/01/2027'));
    const prod = render({ ...base, budgetType: 'PRODUTOS' });
    assert.ok(prod.body.includes(`• Valor total: ${brl(54800)}`));
    assert.ok(prod.body.includes('• Prazo de entrega: 15 dias úteis'));
    assert.match(prod.body, /NF-e/);
  });

  it('assina com o vendedor da proposta e cumprimenta pelo primeiro nome', () => {
    const { body } = render({ ...base, budgetType: 'SERVICOS', serviceType: 'instalação de rede' });
    assert.match(body, /^Olá, Ana,/);
    assert.ok(body.includes('Segue a proposta de instalação de rede da Seta Telecom para a ACME Ltda.'));
    assert.ok(body.includes('Dauana Magnavita de Alencar\nSeta Telecom | Seta IT\n(11) 97777-1234 | dauana@setatelecom.com.br'));
    assert.ok(!body.includes('Marcelo Lopes Mira'));
    assert.ok(body.includes('https://sti-hub.setatelecom.com.br/p/abc'));
  });

  it('linha sem dado some e sem pessoa a saudação fica "Olá,"', () => {
    const { body } = render({
      ...base,
      budgetType: 'LOCACAO',
      oneTimeSetupTotal: 0,
      contactName: 'ACME Ltda',
    });
    assert.ok(!body.includes('Taxa de implantação'));
    assert.match(body, /^Olá,\n/);
    assert.ok(!body.includes('{{'));
  });

  it('modelo editado em Modelos de e-mail (mesmo id) ganha do texto padrão', () => {
    const saved = [{ id: 'tpl-proposta-locacao', subject: 'Locação {{company.name}}', body: 'Oi {{contact.firstName}}' }];
    const out = renderProposalEmail(pickProposalEmailTemplate('LOCACAO', saved), buildProposalEmailMergeValues(base));
    assert.deepEqual(out, { subject: 'Locação ACME Ltda', body: 'Oi Ana' });
    assert.notEqual(pickProposalEmailTemplate('PRODUTOS', saved).body, 'Oi {{contact.firstName}}');
  });

  it('o envio pelo negócio leva o tipo e os campos da proposta', () => {
    const p = { ...base, id: 'prop-1', budgetType: 'SPARE_PARTS' } as unknown as ErpCommercialProposal;
    const payload = buildProposalCrmEmailPayload({
      proposal: p,
      contact: { id: 'c1', email: 'ana@acme.com.br', firstName: 'Ana', lastName: 'Souza' },
    });
    assert.equal(payload.proposalEmail?.budgetType, 'SPARE_PARTS');
    assert.equal(payload.proposalEmail?.mergeValues['contact.firstName'], 'Ana');
    assert.equal(payload.proposalEmail?.mergeValues['sender.name'], 'Dauana Magnavita de Alencar');
  });
});

describe('modelos de proposta em Configurações > Modelos de e-mail', () => {
  it('grava os 5 uma vez e não recria o que a equipe excluiu', () => {
    const repo = createInMemoryRepository();
    const ids = PROPOSAL_EMAIL_TEMPLATES.map((t) => t.id);
    const listed = repo.listEmailTemplates();
    for (const id of ids) {
      const t = listed.find((x) => x.id === id);
      assert.ok(t, id);
      assert.equal(t!.category, 'PROPOSTA');
    }
    assert.equal(repo.deleteEmailTemplate('tpl-proposta-produtos'), true);
    assert.ok(!repo.listEmailTemplates().some((t) => t.id === 'tpl-proposta-produtos'));
    assert.equal(repo.listEmailTemplates().filter((t) => ids.includes(t.id)).length, 4);
  });
});

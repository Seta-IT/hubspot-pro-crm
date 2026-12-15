// ============================================================================
// STI HUB CRM — acabamento das listas (pedido do Marcéllo, 15/12): sem ícones/avatares ao lado
// do nome, tabela compacta (38px, uma linha por célula com reticências e tooltip, larguras fixas,
// nome+checkbox fixos à esquerda, cabeçalho fixo, rolagem horizontal), sem a faixa de abas
// Contatos/Empresas/Tarefas (cada objeto tem a sua página no menu lateral) e o mesmo componente
// nas três listas. Sem rede, sem banco e só com dados fictícios (example.com).
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import CompaniesListView, { type CompanyListResponse } from '../src/app/components/company-record/CompaniesListView';
import ContactsListView, { type ContactListRow } from '../src/app/components/ContactsListView';
import DealsListView from '../src/app/components/DealsListView';
import type { EnrichedDeal, EnrichedPipeline } from '../src/app/components/DealsKanbanTab';
import { HUBSPOT_NAV_ITEMS } from '../src/app/lib/hubspot-nav';

const src = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const LONG = '- COMPANHIA DE TECNOLOGIA DA INFORMACAO DE CACHOEIRO DE ITAPEMIRIM EXEMPLO SOCIEDADE ANONIMA';
const now = new Date().toISOString();

function companiesHtml() {
  const response: CompanyListResponse = {
    data: [
      { id: 'co1', name: LONG, domain: 'cachoeiro.example.com', domainHref: 'https://cachoeiro.example.com', email: 'contato@cachoeiro.example.com', industry: 'Tecnologia', notes: '', phone: '', address: '', icpTier: '', icpLabel: '', website: null, parentCompany: null, contactsCount: 1, primaryContact: { id: 'c1', name: 'Ana Exemplo' }, dealsCount: 0, ownerName: '', leadStatus: '', cnpj: '', city: '', state: '', createdAt: null, lastActivityAt: null },
    ],
    total: 1674, page: 1, perPage: 25, pages: 67,
    facets: { owners: [], industries: [], leadStatuses: [], states: [] },
  } as never;
  return renderToStaticMarkup(React.createElement(CompaniesListView, { onOpenCompany: () => undefined, onOpenContact: () => undefined, canViewContacts: true, initialResponse: response, headerActions: React.createElement('button', { type: 'button' }, 'Enriquecer Base IA') }));
}
function contactsHtml() {
  const rows = [{ id: 'c1', firstName: 'Maria Aparecida dos Santos Exemplo', lastName: 'de Oliveira Teste Longo', email: 'maria.exemplo@example.com', phone: null, jobTitle: 'Compradora', lifecycleStage: 'LEAD', leadStatus: 'NEW', leadScore: 0, completenessScore: 0, isValidEmail: true, isValidPhone: false, ownerId: null, companyId: 'co1', customProperties: {}, lastActivityAt: null, createdAt: now, updatedAt: now }] as unknown as ContactListRow[];
  return renderToStaticMarkup(React.createElement(ContactsListView, { companies: [{ id: 'co1', name: LONG }] as never, onOpenContact: () => undefined, initialRows: rows, initialTotal: 8117 }));
}
function dealsHtml() {
  const pipelines = [{ id: 'p1', name: 'Vendas', isDefault: true, currency: 'BRL', stages: [{ id: 's1', pipelineId: 'p1', name: 'Proposta', order: 1, defaultProbability: 50, dealRottingDays: 30, isClosed: false, dealsCount: 1, totalValue: 0, weightedValue: 0, deals: [] }] }] as unknown as EnrichedPipeline[];
  const deals = [{ id: 'd1', title: 'Locação de servidores ' + LONG, value: 1500, currency: 'BRL', pipelineId: 'p1', stageId: 's1', stageName: 'Proposta', status: 'OPEN', ownerId: null, contactId: null, companyId: null, contact: null, company: null, customProperties: {}, createdAt: now, updatedAt: now, lastActivityAt: null, expectedCloseDate: null, probability: 50, daysInactive: 0, isRotting: false, weightedValue: 0 }] as unknown as EnrichedDeal[];
  return renderToStaticMarkup(React.createElement(DealsListView, { deals, pipelines, onOpenDeal: () => undefined }));
}
const nameCell = (html: string, testId: string) => {
  const i = html.indexOf('data-testid="' + testId + '-name-cell"');
  assert.ok(i > 0, testId + ': célula do nome');
  const start = html.lastIndexOf('<td', i);
  return html.slice(start, html.indexOf('</td>', i) + 5);
};

describe('listas do CRM — acabamento no padrão de referência', () => {
  const screens: Array<[string, () => string, string]> = [
    ['companies', companiesHtml, LONG],
    ['contacts', contactsHtml, 'Maria Aparecida dos Santos Exemplo de Oliveira Teste Longo'],
    ['deals', dealsHtml, 'Locação de servidores ' + LONG],
  ];

  for (const [id, render, fullName] of screens) {
    it(id + ': nome sem ícone/avatar, em link azul, uma linha com reticências e tooltip com o texto inteiro', () => {
      const html = render();
      const cell = nameCell(html, id);
      assert.ok(!/<svg/.test(cell), 'sem ícone no nome');
      assert.ok(!/rounded-full|w-6 h-6|w-5 h-5/.test(cell), 'sem avatar de iniciais');
      assert.ok(cell.includes('title="' + fullName.replace(/&/g, '&amp;') + '"'), 'tooltip com o nome inteiro');
      assert.ok(/truncate/.test(cell) && /whitespace-nowrap/.test(cell), 'uma linha com reticências');
      assert.ok(cell.includes('text-[#0091ae]'), 'nome em link azul');
      assert.ok(/sticky/.test(cell) && /left:40px/.test(cell.replace(/\s/g, '')), 'nome fixo à esquerda, depois do checkbox');
    });

    it(id + ': tabela compacta (38px), cabeçalho fixo, larguras fixas e rolagem horizontal', () => {
      const html = render();
      assert.ok(html.includes('data-testid="' + id + '-table-scroll"'));
      assert.ok(/overflow-auto/.test(html), 'rolagem');
      assert.ok(/<th class="sticky top-0[^"]*left-0/.test(html), 'checkbox fixo no topo e à esquerda');
      assert.ok((html.match(/<th class="sticky top-0/g) || []).length >= 3, 'cabeçalho fixo');
      assert.ok(html.includes('h-[38px]'), 'altura única de linha');
      assert.ok(/<colgroup>/.test(html) && /width:280px/.test(html.replace(/\s/g, '')), 'nome mais largo (280px)');
      assert.ok(!/uppercase/.test(html.slice(html.indexOf('<thead'), html.indexOf('</thead>'))), 'cabeçalho em caixa normal');
      assert.ok(/text-\[13px\]/.test(html), 'texto 13px');
    });
  }

  it('o mesmo componente (RecordListView) nas três listas, sem avatares em nenhuma coluna', () => {
    for (const f of ['src/app/components/ContactsListView.tsx', 'src/app/components/company-record/CompaniesListView.tsx', 'src/app/components/DealsListView.tsx']) {
      const s = src(f);
      assert.ok(s.includes('<RecordListView<'), f);
      assert.ok(!/initialsOf|contactInitials|<Building2|<Handshake/.test(s), f + ': sem avatar/ícone');
    }
  });

  it('sem a faixa de abas Contatos/Empresas/Tarefas; ações no cabeçalho da lista; menu lateral leva a cada página', () => {
    const tab = src('src/app/components/ContactsCompaniesTab.tsx');
    assert.ok(!tab.includes('Empresas B2B ('), 'aba Empresas B2B removida');
    assert.ok(!tab.includes('Tarefas &amp; Follow-up STI HUB CRM'), 'aba Tarefas removida');
    assert.ok(tab.includes('{!inListMode && ('), 'card antigo some nas listas novas');
    assert.equal((tab.match(/headerActions=\{listHeaderActions\}/g) || []).length, 2, 'Atualizar/Enriquecer no cabeçalho de Contatos e Empresas');
    const companies = companiesHtml();
    assert.ok(companies.includes('Enriquecer Base IA'));
    const byId = new Map(HUBSPOT_NAV_ITEMS.map((i) => [i.id, i]));
    assert.deepEqual(byId.get('contacts')?.target, { type: 'crm', module: 'CONTACTS_COMPANIES', contactsSub: 'CONTACTS' });
    assert.deepEqual(byId.get('companies')?.target, { type: 'crm', module: 'CONTACTS_COMPANIES', contactsSub: 'COMPANIES' });
    assert.deepEqual(byId.get('tasks')?.target, { type: 'crm', module: 'CONTACTS_COMPANIES', contactsSub: 'TASKS' });
    assert.deepEqual(byId.get('deals')?.target, { type: 'crm', module: 'DEALS_KANBAN' });
    assert.ok(tab.includes("{subView === 'TASKS' && ("), 'Tarefas & Follow-up continua na página de Tarefas');
  });
});

// ============================================================================
// Busca global do cabeçalho: clicar num resultado abre o registro, respeitando o módulo atual.
// Bug (produção, 15/12/2026): no CRM, clicar em "Foxconn" não abria nada — a busca mandava
// initialCompanyIdForModal para a aba Contatos/Empresas, que abre o modal antigo de edição e
// nem está montada quando a ficha de contato/empresa está aberta.
// ============================================================================
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { resolveSearchOpenTarget, searchSystemContext } from '../src/app/lib/global-search-open';

const fox = { id: 'COMPANIES:comp-fox', entityId: 'comp-fox', category: 'COMPANIES', title: 'Foxconn' };

describe('destino do resultado da busca global por módulo atual', () => {
  it('classifica o módulo atual', () => {
    for (const m of ['OVERVIEW_AI', 'DEALS_KANBAN', 'CONTACTS_COMPANIES', 'MARKETING_FORMS', 'AUTOMATIONS', 'DATA_HEALTH']) {
      assert.equal(searchSystemContext(m), 'CRM', m);
    }
    assert.equal(searchSystemContext('ERP_GESTAOCLICK'), 'ERP');
    assert.equal(searchSystemContext('SERVICE_DESK'), 'DESK');
    assert.equal(searchSystemContext('SETTINGS_HUB'), 'OTHER');
  });

  it('no CRM, empresa (Foxconn) abre a ficha da empresa no CRM', () => {
    for (const m of ['OVERVIEW_AI', 'DEALS_KANBAN', 'CONTACTS_COMPANIES', 'DATA_HEALTH']) {
      assert.deepEqual(resolveSearchOpenTarget(fox, m), { kind: 'CRM_COMPANY_RECORD', id: 'comp-fox' }, m);
    }
  });

  it('no ERP, empresa abre o cadastro de clientes do ERP', () => {
    assert.deepEqual(resolveSearchOpenTarget(fox, 'ERP_GESTAOCLICK'), {
      kind: 'ERP_ENTITY', erpType: 'CUSTOMER', section: 'CADASTROS', id: 'comp-fox', query: 'Foxconn',
    });
  });

  it('no Desk e em Configurações, empresa cai na ficha da empresa no CRM', () => {
    assert.deepEqual(resolveSearchOpenTarget(fox, 'SERVICE_DESK'), { kind: 'CRM_COMPANY_RECORD', id: 'comp-fox' });
    assert.deepEqual(resolveSearchOpenTarget(fox, 'SETTINGS_HUB'), { kind: 'CRM_COMPANY_RECORD', id: 'comp-fox' });
  });

  it('fornecedor (só existe no ERP) abre o cadastro de fornecedores do ERP em qualquer módulo', () => {
    const sup = { id: 'COMPANIES:sup-s1', entityId: 's1', category: 'COMPANIES', title: 'Fornecedor X' };
    for (const m of ['CONTACTS_COMPANIES', 'ERP_GESTAOCLICK', 'SERVICE_DESK']) {
      assert.equal(resolveSearchOpenTarget(sup, m)?.kind, 'ERP_ENTITY', m);
      assert.equal((resolveSearchOpenTarget(sup, m) as { erpType: string }).erpType, 'SUPPLIER', m);
    }
  });

  it('contato abre a ficha do contato; negócio abre o negócio; chamado abre o chamado', () => {
    for (const m of ['CONTACTS_COMPANIES', 'ERP_GESTAOCLICK', 'SERVICE_DESK']) {
      assert.deepEqual(resolveSearchOpenTarget({ id: 'CONTACTS:c1', entityId: 'c1', category: 'CONTACTS', title: 'C' }, m), { kind: 'CRM_CONTACT_RECORD', id: 'c1' });
      assert.deepEqual(resolveSearchOpenTarget({ id: 'DEALS:d1', entityId: 'd1', category: 'DEALS', title: 'D' }, m), { kind: 'CRM_DEAL', id: 'd1' });
      assert.deepEqual(resolveSearchOpenTarget({ id: 'TICKETS:t1', entityId: 't1', category: 'TICKETS', title: 'T' }, m), { kind: 'DESK_TICKET', id: 't1' });
    }
  });

  it('registros do ERP (orçamento, produto, contrato, nota, OS, venda) abrem no ERP', () => {
    const cases: Array<[string, string, string]> = [
      ['PROPOSALS', 'PROPOSAL', 'ORCAMENTOS'], ['PRODUCTS', 'PRODUCT', 'ITENS'], ['CONTRACTS', 'CONTRACT', 'CONTRATOS'],
      ['INVOICES', 'INVOICE', 'FISCAL'], ['SERVICE_ORDERS', 'SERVICE_ORDER', 'ORDENS_SERVICOS'], ['SALES_ORDERS', 'SALE_ORDER', 'VENDAS'],
    ];
    for (const [category, erpType, section] of cases) {
      const t = resolveSearchOpenTarget({ id: category + ':x', entityId: 'x', category, title: 'X' }, 'DEALS_KANBAN');
      assert.deepEqual(t, { kind: 'ERP_ENTITY', erpType, section, id: 'x', query: 'X' }, category);
    }
  });

  it('page.tsx liga a busca às fichas (empresa -> openCompanyRecord) e não usa mais o modal antigo', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'app', 'page.tsx'), 'utf8');
    const start = src.indexOf('onSelectResult={(entry: SearchResultEntry) => {');
    const end = src.indexOf('onNavigateToCategory={(cat) => {', start);
    assert.ok(start > 0 && end > start);
    const handler = src.slice(start, end);
    assert.match(handler, /resolveSearchOpenTarget\(entry, activeModule\)/);
    assert.match(handler, /openCompanyRecord\(target\.id\)/);
    assert.match(handler, /openContactRecord\(target\.id\)/);
    assert.doesNotMatch(handler, /setInitialCompanyIdForModal/);
    assert.doesNotMatch(handler, /setInitialContactIdForDrawer/);
  });
});

// Clique real no resultado renderizado (jsdom).
let JSDOM: (new (html: string, opts?: Record<string, unknown>) => { window: Window & typeof globalThis }) | null = null;
try {
  JSDOM = (require('jsdom') as { JSDOM: new (html: string, opts?: Record<string, unknown>) => { window: Window & typeof globalThis } }).JSDOM;
} catch {
  JSDOM = null;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let dom: any;
const g = globalThis as unknown as Record<string, unknown>;
const saved: Record<string, unknown> = {};

before(() => {
  if (!JSDOM) {
    if (process.env.CI !== undefined) throw new Error('jsdom não instalado no CI: rode npm ci com as devDependencies');
    return;
  }
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  const w = dom.window as unknown as Record<string, unknown>;
  for (const k of ['window', 'document', 'navigator', 'localStorage', 'HTMLElement', 'HTMLInputElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'getComputedStyle', 'MutationObserver', 'CustomEvent']) {
    saved[k] = g[k];
    try { Object.defineProperty(g, k, { value: w[k], configurable: true, writable: true }); } catch { /* ignora */ }
  }
  g.IS_REACT_ACT_ENVIRONMENT = true;
  g.fetch = async () => new Response(JSON.stringify({ data: null }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  w.fetch = g.fetch;
});

after(() => {
  if (!JSDOM) return;
  for (const [k, v] of Object.entries(saved)) {
    try { Object.defineProperty(g, k, { value: v, configurable: true, writable: true }); } catch { /* ignora */ }
  }
});

describe('clique no resultado da busca global (jsdom)', () => {
  it('clicar em "Foxconn" chama onSelectResult com a empresa; o destino no CRM é a ficha da empresa', async (t) => {
    if (!JSDOM) { t.skip('jsdom ausente'); return; }
    const { createRoot } = await import('react-dom/client');
    const { act } = await import('react');
    const Search = (await import('../src/app/components/GlobalHeaderSearch')).default;
    const got: Array<{ id: string; entityId: string; category: string; title: string }> = [];
    const el = document.createElement('div');
    document.body.appendChild(el);
    const root = createRoot(el);
    await act(async () => {
      root.render(React.createElement(Search as unknown as React.ComponentType<Record<string, unknown>>, {
        contacts: [], companies: [{ id: 'comp-fox', name: 'Foxconn' }], deals: [], proposals: [], catalog: [],
        rentalContracts: [], invoices: [], serviceOrders: [], tickets: [],
        onSelectResult: (e: { id: string; entityId: string; category: string; title: string }) => got.push(e),
      }));
    });
    const input = el.querySelector('input') as HTMLInputElement;
    await act(async () => { input.focus(); });
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => { setter.call(input, 'foxconn'); input.dispatchEvent(new window.Event('input', { bubbles: true })); });
    const btn = Array.from(el.querySelectorAll('button')).find((b) => /Foxconn/.test(b.textContent || ''));
    assert.ok(btn, 'resultado Foxconn aparece');
    await act(async () => {
      btn!.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }));
      btn!.dispatchEvent(new window.MouseEvent('mouseup', { bubbles: true }));
      btn!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    });
    assert.equal(got.length, 1);
    assert.equal(got[0].category, 'COMPANIES');
    assert.deepEqual(resolveSearchOpenTarget(got[0], 'CONTACTS_COMPANIES'), { kind: 'CRM_COMPANY_RECORD', id: 'comp-fox' });
    await act(async () => { root.unmount(); });
  });
});

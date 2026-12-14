// ============================================================================
// STI HUB CRM — comportamento da tela na trava de edição por proprietário (CISO, revisão do c7d38df):
//  - etapa recusada (403 DEAL_NOT_OWNER) não é aplicada na ficha nem no seletor inline (volta à anterior, sem "Salvo");
//  - Kanban: arrastar e mudar etapa desabilitados para quem não é dono E para perfil sem edição de negócios.
// Renderiza os componentes de verdade em jsdom.
// Sem rede: fetch simulado.
// ============================================================================
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { createInMemoryRepository } from '../src/db/repository';
import type { DealEditActor } from '../src/app/lib/deal-owner-edit';

// jsdom é devDependency fixa (24.1.3). Se faltar: no CI (variável CI definida) o teste FALHA; fora do CI é pulado com aviso.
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
  for (const k of ['window', 'document', 'navigator', 'localStorage', 'HTMLElement', 'HTMLSelectElement', 'HTMLInputElement', 'Element', 'Node', 'Event', 'MouseEvent', 'getComputedStyle', 'MutationObserver', 'CustomEvent']) {
    saved[k] = g[k];
    try {
      Object.defineProperty(g, k, { value: w[k], configurable: true, writable: true });
    } catch {
      /* ignora */
    }
  }
  g.IS_REACT_ACT_ENVIRONMENT = true;
  g.fetch = async () => new Response(JSON.stringify({ data: null }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  w.fetch = g.fetch;
});

after(() => {
  if (!JSDOM) return;
  for (const [k, v] of Object.entries(saved)) {
    try {
      Object.defineProperty(g, k, { value: v, configurable: true, writable: true });
    } catch {
      /* ignora */
    }
  }
});

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

function fixture() {
  const repo = createInMemoryRepository();
  const pipe = repo.listPipelines()[0];
  const [s1, s2] = pipe.stages;
  const deal = {
    ...repo.createDeal({ title: 'NEG TESTE', value: 1000, ownerId: 'usr-a', ownerName: 'Vend A', pipelineId: pipe.id, stageId: s1.id } as never),
  } as Record<string, unknown>;
  return { pipe, s1, s2, deal };
}

const owner: DealEditActor = { id: 'usr-a', email: 'a@example.com', roleId: 'VENDEDOR_SALES', scope: 'PROPRIOS', canManageUsersRbac: false };
const other: DealEditActor = { id: 'usr-b', email: 'b@example.com', roleId: 'VENDEDOR_SALES', scope: 'PROPRIOS', canManageUsersRbac: false };

async function mountDrawer(opts: { stageResult: boolean; actor?: DealEditActor; canEditDeal?: boolean }) {
  const { createRoot } = await import('react-dom/client');
  const { act } = await import('react');
  const Drawer = (await import('../src/app/components/DealRecordDrawer')).default;
  const { pipe, s1, s2, deal } = fixture();
  const calls: string[] = [];
  const changes: unknown[] = [];
  function Host() {
    const [d, setD] = React.useState(deal);
    return React.createElement(Drawer as unknown as React.ComponentType<Record<string, unknown>>, {
      deal: d,
      stages: pipe.stages,
      pipelines: [pipe],
      contacts: [],
      companies: [],
      timeline: [],
      proposals: [],
      contracts: [],
      loadingDetail: false,
      generatingProposal: false,
      onClose: () => {},
      onChangeDeal: (next: unknown) => {
        changes.push(next);
        setD(next as Record<string, unknown>);
      },
      onStageChange: async (_id: string, stageId: string) => {
        calls.push(stageId);
        return opts.stageResult;
      },
      onUpdateDeal: async () => {},
      onGenerateProposal: () => {},
      onAddNote: async () => {},
      canEditDeal: opts.canEditDeal ?? true,
      dealEditActor: opts.actor ?? owner,
    });
  }
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(React.createElement(Host));
  });
  await act(async () => {
    await tick();
  });
  const setSelect = async (el: HTMLSelectElement, value: string) => {
    const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(el, value);
      el.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    });
    await act(async () => {
      await tick(40);
    });
  };
  const unmount = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  return { host, s1, s2, calls, changes, setSelect, unmount, act };
}

describe('ficha do negócio: etapa recusada (403) não é aplicada', { skip: JSDOM || process.env.CI !== undefined ? false : 'jsdom não instalado' }, () => {
  it('seletor de etapa do cabeçalho volta para a etapa anterior quando o servidor recusa', async () => {
    const m = await mountDrawer({ stageResult: false });
    const sel = m.host.querySelector('[data-testid="deal-stage-select"]') as HTMLSelectElement;
    assert.ok(sel, 'seletor de etapa do cabeçalho visível para o dono');
    assert.equal(sel.value, m.s1.id);
    await m.setSelect(sel, m.s2.id);
    assert.deepEqual(m.calls, [m.s2.id]);
    assert.equal(m.changes.length, 0, 'ficha não recebe a etapa recusada');
    assert.equal((m.host.querySelector('[data-testid="deal-stage-select"]') as HTMLSelectElement).value, m.s1.id);
    await m.unmount();
  });

  it('seletor de etapa do cabeçalho aplica a etapa quando o servidor aceita', async () => {
    const m = await mountDrawer({ stageResult: true });
    const sel = m.host.querySelector('[data-testid="deal-stage-select"]') as HTMLSelectElement;
    await m.setSelect(sel, m.s2.id);
    assert.equal(m.changes.length, 1);
    assert.equal((m.host.querySelector('[data-testid="deal-stage-select"]') as HTMLSelectElement).value, m.s2.id);
    await m.unmount();
  });

  it('seletor inline "Etapa do negócio" não mostra "Salvo" e volta à etapa anterior quando recusado', async () => {
    const m = await mountDrawer({ stageResult: false });
    const box = m.host.querySelector('[data-testid="deal-inline-dealstage"]') as HTMLElement;
    assert.ok(box, 'campo inline de etapa');
    const btn = box.querySelector('button') as HTMLButtonElement;
    await m.act(async () => {
      btn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    });
    const sel = box.querySelector('select') as HTMLSelectElement;
    assert.ok(sel, 'seletor inline aberto');
    await m.setSelect(sel, m.s2.id);
    assert.deepEqual(m.calls, [m.s2.id]);
    assert.equal(m.changes.length, 0);
    assert.doesNotMatch(box.textContent || '', /Salvo/);
    const afterSel = box.querySelector('select') as HTMLSelectElement | null;
    if (afterSel) assert.equal(afterSel.value, m.s1.id, 'seletor inline volta à etapa anterior');
    else assert.match(box.textContent || '', new RegExp(m.s1.name));
    await m.unmount();
  });

  it('seletor inline "Etapa do negócio" mostra "Salvo" quando aceito', async () => {
    const m = await mountDrawer({ stageResult: true });
    const box = m.host.querySelector('[data-testid="deal-inline-dealstage"]') as HTMLElement;
    await m.act(async () => {
      (box.querySelector('button') as HTMLButtonElement).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    });
    await m.setSelect(box.querySelector('select') as HTMLSelectElement, m.s2.id);
    assert.equal(m.changes.length, 1);
    assert.match(box.textContent || '', /Salvo/);
    await m.unmount();
  });
});

describe('ficha do negócio: edição desabilitada', { skip: JSDOM || process.env.CI !== undefined ? false : 'jsdom não instalado' }, () => {
  it('quem não é dono vê a ficha sem seletores de etapa e com o aviso', async () => {
    const m = await mountDrawer({ stageResult: true, actor: other });
    assert.equal(m.host.querySelector('[data-testid="deal-stage-select"]'), null);
    const inline = m.host.querySelector('[data-testid="deal-inline-dealstage"]');
    assert.equal(inline?.getAttribute('data-readonly'), 'true');
    assert.ok(m.host.querySelector('[data-testid="deal-not-owner-notice"]'));
    assert.match(m.host.textContent || '', /NEG TESTE/);
    await m.unmount();
  });

  it('perfil sem edição de negócios não edita nem o próprio negócio', async () => {
    const m = await mountDrawer({ stageResult: true, actor: owner, canEditDeal: false });
    assert.equal(m.host.querySelector('[data-testid="deal-stage-select"]'), null);
    assert.equal(m.host.querySelector('[data-testid="deal-inline-dealstage"]')?.getAttribute('data-readonly'), 'true');
    await m.unmount();
  });
});

async function mountKanban(opts: { actor: DealEditActor; canEditDeal: boolean; view?: 'KANBAN' | 'LIST' }) {
  const { createRoot } = await import('react-dom/client');
  const { act } = await import('react');
  const Kanban = (await import('../src/app/components/DealsKanbanTab')).default;
  const { pipe, s1, deal } = fixture();
  if (opts.view) dom.window.localStorage.setItem('stihub_deals_view_mode', opts.view);
  else dom.window.localStorage.removeItem('stihub_deals_view_mode');
  const moves: string[] = [];
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(
      React.createElement(Kanban as unknown as React.ComponentType<Record<string, unknown>>, {
        pipelines: [pipe],
        deals: [deal],
        contacts: [],
        companies: [],
        onMoveDealStage: async (id: string) => {
          moves.push(id);
          return true;
        },
        onCreateDeal: async () => {},
        onAddDealNote: async () => {},
        onUpdateDeal: async () => {},
        canEditDeal: opts.canEditDeal,
        dealEditActor: opts.actor,
        selectedPipelineId: pipe.id,
      })
    );
  });
  await act(async () => {
    await tick();
  });
  return {
    host,
    s1,
    moves,
    unmount: async () => {
      await act(async () => root.unmount());
      host.remove();
      dom.window.localStorage.removeItem('stihub_deals_view_mode');
    },
  };
}

describe('Kanban e lista: arrastar e mudar etapa seguem perfil + dono', { skip: JSDOM || process.env.CI !== undefined ? false : 'jsdom não instalado' }, () => {
  it('dono com permissão de edição: cartão arrastável', async () => {
    const k = await mountKanban({ actor: owner, canEditDeal: true });
    const card = k.host.querySelector('[data-testid="deals-kanban-card"]') as HTMLElement;
    assert.ok(card, 'cartão renderizado');
    assert.equal(card.getAttribute('draggable'), 'true');
    await k.unmount();
  });

  it('quem não é dono: cartão não arrasta', async () => {
    const k = await mountKanban({ actor: other, canEditDeal: true });
    const card = k.host.querySelector('[data-testid="deals-kanban-card"]') as HTMLElement;
    assert.ok(card);
    assert.equal(card.getAttribute('draggable'), 'false');
    assert.equal(card.getAttribute('data-owner-locked'), 'true');
    await k.unmount();
  });

  it('perfil sem edição de negócios: cartão do próprio dono não arrasta', async () => {
    const k = await mountKanban({ actor: owner, canEditDeal: false });
    const card = k.host.querySelector('[data-testid="deals-kanban-card"]') as HTMLElement;
    assert.ok(card);
    assert.equal(card.getAttribute('draggable'), 'false');
    await k.unmount();
  });

  it('lista: seletor de etapa desabilitado para não dono e para perfil sem edição; habilitado para o dono', async () => {
    const cases: Array<[DealEditActor, boolean, boolean]> = [
      [owner, true, false],
      [other, true, true],
      [owner, false, true],
    ];
    for (const [actor, canEditDeal, expected] of cases) {
      const k = await mountKanban({ actor, canEditDeal, view: 'LIST' });
      const sel = k.host.querySelector('select[aria-label^="Etapa de "]') as HTMLSelectElement | null;
      assert.ok(sel, 'seletor de etapa da lista');
      assert.equal(sel!.disabled, expected, 'ator=' + actor.id + ' canEditDeal=' + canEditDeal);
      await k.unmount();
    }
  });
});

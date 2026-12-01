import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const src = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('Gerar venda a partir do orçamento', () => {
  it('depois de gerar a venda, abre a tela de Editar venda da venda criada', () => {
    const tab = src('src/app/components/ErpGestaoClickTab.tsx');
    const fnStart = tab.indexOf('const handleGenerateFromProposalMenu =');
    assert.ok(fnStart >= 0, 'handleGenerateFromProposalMenu deve existir');
    const nextFn = tab.indexOf('\n  const ', fnStart + 1);
    const fn = tab.slice(fnStart, nextFn > fnStart ? nextFn : fnStart + 8000);
    const vendaStart = fn.indexOf('if (target === "VENDA")');
    assert.ok(vendaStart >= 0, 'o alvo VENDA deve existir no menu Gerar');
    const vendaEnd = fn.indexOf('if (target === "OS")', vendaStart);
    const venda = fn.slice(vendaStart, vendaEnd > vendaStart ? vendaEnd : vendaStart + 2000);

    assert.match(venda, /saleOrderFromProposal/);
    assert.match(venda, /\/api\/erp\/records\/salesOrders/);
    assert.match(venda, /Pedido de Venda PV-\$\{showCode\(prop\)\} gerado a partir do orçamento!/);
    assert.match(venda, /setActiveSection\("VENDAS"\)/);
    assert.match(venda, /setVendasSearch\(salePayload\.code\)/);
    assert.match(venda, /setEditingSaleOrder\(salePayload\)/);

    assert.match(tab, /onClick=\{\(\) => handleGenerateFromProposalMenu\(prop, "VENDA"\)\}/);
    assert.match(tab, /<SaleEditForm/);
  });
});

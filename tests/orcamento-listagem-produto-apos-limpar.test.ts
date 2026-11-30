import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { shouldCloseCatalogPickerAfterBlur } from '../src/app/components/CatalogItemPicker';
import { findExactCatalogMatch } from '../src/app/lib/catalog-search';
import type { ErpCatalogItem } from '../src/db/types';

const src = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

const catalog: ErpCatalogItem[] = [
  {
    id: 'cat-1',
    gestaoClickCode: 'WS-C3850-48F-S',
    name: 'Switch Catalyst 3850',
    category: 'VENDA_HARDWARE',
    fiscalNature: 'VENDA_EQUIPAMENTO',
    ncmOrLc116: 'NCM 8517.62.59',
    cfopDefault: '5.102',
    stockAvailable: 1,
    stockRentedInClients: 0,
    monthlyRentalPrice: 80,
    saleOrSetupPrice: 2500,
    isActive: true,
  },
  {
    id: 'cat-2',
    gestaoClickCode: 'C9200L-24P-4G-E',
    name: 'Switch Catalyst 9200L',
    category: 'VENDA_HARDWARE',
    fiscalNature: 'VENDA_EQUIPAMENTO',
    ncmOrLc116: 'NCM 8517.62.59',
    cfopDefault: '5.102',
    stockAvailable: 1,
    stockRentedInClients: 0,
    monthlyRentalPrice: 90,
    saleOrSetupPrice: 1800,
    isActive: true,
  },
];

describe('Listagem de produtos após limpar o item na edição da proposta', () => {
  it('o blur atrasado não fecha a lista se o campo voltou a ter foco (limpar e escolher outro)', () => {
    const input = { id: 'picker' };
    assert.equal(shouldCloseCatalogPickerAfterBlur(input, input), false);
    assert.equal(shouldCloseCatalogPickerAfterBlur(input, { id: 'other' }), true);
    assert.equal(shouldCloseCatalogPickerAfterBlur(null, input), true);

    const picker = src('src/app/components/CatalogItemPicker.tsx');
    assert.match(picker, /shouldCloseCatalogPickerAfterBlur\(inputRef\.current, document\.activeElement\)/);
    assert.match(picker, /if \(!\(value \?\? ''\)\.trim\(\)\) \{\s*setQuery\(''\);\s*setOpen\(true\);/s);
    assert.match(picker, /valueRef\.current/);
  });

  it('apagar o texto ou o botão Limpar não reescolhe o produto antigo e abre a listagem', () => {
    const label = 'WS-C3850-48F-S - Switch Catalyst 3850';
    // O texto antigo ainda casa com o catálogo, mas depois de limpar o valor gravado fica vazio.
    assert.ok(findExactCatalogMatch(catalog, label));
    assert.equal(findExactCatalogMatch(catalog, ''), null);

    const grid = src('src/app/components/ProposalItemsGrid.tsx');
    const clearStart = grid.indexOf('title="Limpar produto"');
    const clear = grid.slice(clearStart, grid.indexOf('</button>', clearStart));
    assert.match(clear, /onMouseDown=\{\(e\) => e\.preventDefault\(\)\}/);
    assert.match(clear, /onClick=\{\(\) => clearProduct\(idx, item\)\}/);
    assert.match(clear, /clearProduct/);

    const picker = src('src/app/components/CatalogItemPicker.tsx');
    assert.match(picker, /onChange=\{\(e\) => \{/);
    assert.match(picker, /setOpen\(true\)/);
    assert.match(picker, /onFocus=\{\(\) => \{/);
  });

  it('a listagem abre no portal, acima do overflow da grade e do modal, e serve para produtos e serviços', () => {
    const picker = src('src/app/components/CatalogItemPicker.tsx');
    const grid = src('src/app/components/ProposalItemsGrid.tsx');
    const modal = src('src/app/components/ErpEditModals.tsx');
    assert.match(picker, /FixedPortalMenu/);
    assert.match(picker, /createPortal|FixedPortalMenu/);
    assert.match(picker, /align="stretch"/);
    assert.match(picker, /testId=\{\`\$\{testIdPrefix\}-dropdown\`\}/);
    assert.doesNotMatch(picker, /className="absolute left-0 top-full/);
    assert.match(grid, /overflow-x-auto/);
    assert.match(modal, /overflow-x-hidden|overflow-y-auto/);

    const rowStart = grid.indexOf('rows.map(({ item, idx })');
    const emptyStart = grid.indexOf('{addingRow && (');
    const row = grid.slice(rowStart, emptyStart);
    assert.match(row, /onSelectItem=/);
    assert.match(row, /replaceProposalGridItem/);
    assert.match(row, /Limpar produto/);
    assert.match(grid, /kind="PRODUCT"|kind === 'PRODUCT'|isProduct \? 'produtos' : 'serviços'/);
    assert.match(modal, /kind="PRODUCT"/);
    assert.match(modal, /kind="SERVICE"/);
  });

  it('escolher outro item na listagem continua trocando código, nome e valor da linha', () => {
    const grid = src('src/app/components/ProposalItemsGrid.tsx');
    const picker = src('src/app/components/CatalogItemPicker.tsx');
    assert.match(picker, /if \(found && onSelectItem\) \{/);
    assert.match(picker, /onSelectItem\(found\)/);
    assert.match(grid, /copy\[idx\] = replaceProposalGridItem\(item, found/);
  });
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { computeFixedMenuPosition } from '../src/app/components/FixedPortalMenu';

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8');

describe('Listagem de produtos na linha nova do editor de orçamento', () => {
  it('perto do fim da tela a lista abre para cima colada ao campo (ancorada pela base)', () => {
    // Linha nova no fim da grade: campo a 540px numa janela de 860px.
    const pos = computeFixedMenuPosition(
      { top: 540, bottom: 572, left: 130, right: 322 },
      { width: 192, estimatedHeight: 320, align: 'stretch', viewportWidth: 1440, viewportHeight: 860 }
    );
    assert.equal(pos.openUp, true);
    // Base do menu a 4px do topo do campo, qualquer que seja a altura real (1 item ou 8).
    assert.equal(pos.bottom, 860 - 540 + 4);
  });

  it('abrindo para baixo não usa bottom', () => {
    const pos = computeFixedMenuPosition(
      { top: 100, bottom: 132, left: 10, right: 200 },
      { estimatedHeight: 320, align: 'stretch', viewportWidth: 1440, viewportHeight: 860 }
    );
    assert.equal(pos.openUp, false);
    assert.equal(pos.bottom, undefined);
  });

  it('o menu em portal usa bottom quando abre para cima', () => {
    const src = read('src/app/components/FixedPortalMenu.tsx');
    assert.match(src, /coords\.openUp && coords\.bottom !== undefined \? \{ bottom: coords\.bottom \} : \{ top: coords\.top \}/);
  });

  it('editor da página /proposta/[id] recebe o catálogo (lista de produtos não fica vazia)', () => {
    const src = read('src/app/proposta/[id]/page.tsx');
    assert.match(src, /fetch\('\/api\/erp\/catalog'/);
    assert.match(src, /<ProposalEditModal[\s\S]{0,80}catalog=\{editorCatalog\}/);
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const src = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('Vendas: visualizar pedido sem editar', () => {
  it('a listagem tem o botão de ver o pedido (somente leitura) ao lado de Editar, que continua abrindo a edição', () => {
    const tab = src('src/app/components/ErpGestaoClickTab.tsx');
    assert.match(tab, /title="Ver o pedido nesta tela \(somente leitura\)"/);
    assert.match(tab, /setViewingSaleOrder\(true\);\s*setEditingSaleOrder\(v\);/);
    assert.match(tab, /setViewingSaleOrder\(false\);\s*setEditingSaleOrder\(v\);/);
    assert.match(tab, /readOnly=\{viewingSaleOrder\}/);
    // Gerar venda continua abrindo a edição
    assert.match(tab, /setViewingSaleOrder\(false\);\s*setEditingSaleOrder\(salePayload\)/);
  });

  it('o modo leitura usa o mesmo formulário, bloqueia os campos e não salva', () => {
    const form = src('src/app/components/SaleEditForm.tsx');
    assert.match(form, /readOnly\?: boolean/);
    assert.match(form, /const locked = concretizada \|\| readOnly/);
    assert.match(form, /<fieldset disabled=\{readOnly\}/);
    assert.match(form, /Visualizar venda/);
    assert.match(form, /readOnly \? 'Voltar' : 'Cancelar'/);
    assert.match(form, /readOnly \? null : \(\s*<button[^>]*\s+type="button"\s+data-testid="sale-edit-atualizar"/);
    assert.match(form, /#1e3a6e/);
  });
});

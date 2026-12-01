import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CATALOG_ITEM_EDITOR_FIELDS,
  catalogQuickCreateInitialValues,
  toIntegerStock,
} from '../src/app/components/GenericRecordEditModal';
import { createInMemoryRepository } from '../src/db/repository';

const labels = CATALOG_ITEM_EDITOR_FIELDS.map((f) => f.label);
const keys = CATALOG_ITEM_EDITOR_FIELDS.map((f) => f.key);

describe('Tela Novo Item no Catálogo / Editar Item (t207u)', () => {
  it('rótulos novos e campos removidos da tela', () => {
    assert.ok(labels.includes('Estoque Disponível'));
    assert.ok(labels.includes('Valor de venda'));
    assert.ok(labels.includes('Valor de custo'));
    for (const old of [
      'Estoque Disponível (Almoxarifado Matriz)',
      'Valor de Venda Avulsa / Setup (R$)',
      'Qtd Locada em Clientes (Comodato/Locação)',
      'Natureza Fiscal Padrão',
      'Grupo / Categoria do Item',
    ]) {
      assert.equal(labels.includes(old), false, `ainda aparece: ${old}`);
    }
    for (const k of ['stockRentedInClients', 'fiscalNature', 'category']) assert.equal(keys.includes(k), false);
    assert.equal(CATALOG_ITEM_EDITOR_FIELDS.find((f) => f.key === 'costPrice')?.type, 'number');
  });

  it('estoque só com inteiros', () => {
    assert.equal(CATALOG_ITEM_EDITOR_FIELDS.find((f) => f.key === 'stockAvailable')?.type, 'integer');
    assert.equal(toIntegerStock('0.98'), 1);
    assert.equal(toIntegerStock('3,2'), 3);
    assert.equal(toIntegerStock(''), 0);
    assert.equal(toIntegerStock('abc'), 0);
    assert.equal(toIntegerStock(7), 7);
  });

  it('cadastro sem os campos ocultos continua gravando os padrões e o custo', () => {
    const repo = createInMemoryRepository();
    const prod = repo.createCatalogItem({ ...(catalogQuickCreateInitialValues(false, 'Item X') as any), gestaoClickCode: 'X-1', costPrice: 321.5 });
    assert.equal(prod.category, 'EQUIPAMENTO_LOCACAO');
    assert.equal(prod.fiscalNature, 'LOCACAO_BENS_MOVEIS');
    assert.equal(prod.stockRentedInClients, 0);
    assert.equal(prod.costPrice, 321.5);
    const srv = repo.createCatalogItem({ ...(catalogQuickCreateInitialValues(true, 'Serviço Y') as any), gestaoClickCode: 'Y-1' });
    assert.equal(srv.category, 'SERVICO_TECNICO_LC116');
    assert.equal(srv.fiscalNature, 'SERVICO_TECNICO_TI_TELECOM');
    // edição: valores ocultos já gravados continuam
    const upd = repo.updateCatalogItem(srv.id, { costPrice: 10, stockAvailable: 2 });
    assert.equal(upd?.category, 'SERVICO_TECNICO_LC116');
    assert.equal(upd?.costPrice, 10);
  });
});

describe('Estoque inteiro na tela', () => {
  it('campo inteiro usa step 1 e arredonda ao sair do campo e ao salvar', () => {
    const src = require('node:fs').readFileSync(require('node:path').join(process.cwd(), 'src/app/components/GenericRecordEditModal.tsx'), 'utf8');
    assert.match(src, /f\.type === 'integer' \? '1'/);
    assert.match(src, /onBlur=\{\s*f\.type === 'integer'/);
    assert.match(src, /if \(f\.type === 'integer' && f\.key in toSave\) toSave\[f\.key\] = toIntegerStock/);
  });
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { createCatalogItemFromQuickForm } from '../src/app/components/CatalogItemPicker';
import {
  CATALOG_ITEM_EDITOR_FIELDS,
  CATALOG_QUICK_CREATE_TITLE,
  catalogQuickCreateInitialValues,
} from '../src/app/components/GenericRecordEditModal';

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8');

describe('"+ Adicionar novo" do campo de produtos abre o cadastro rápido da tela Itens', () => {
  it('valores iniciais iguais aos do Cadastro rápido, com o texto digitado no nome', () => {
    const prod = catalogQuickCreateInitialValues(false, 'Switch XYZ');
    assert.equal(prod.name, 'Switch XYZ');
    assert.equal(prod.category, 'EQUIPAMENTO_LOCACAO');
    assert.equal(prod.fiscalNature, 'LOCACAO_BENS_MOVEIS');
    assert.equal(prod.cfopDefault, '5.908');
    const srv = catalogQuickCreateInitialValues(true);
    assert.equal(srv.name, '');
    assert.equal(srv.category, 'SERVICO_TECNICO_LC116');
    assert.equal(srv.cfopDefault, '5.933');
    // mesmos campos do cadastro da tela Itens, sem campo novo
    assert.deepEqual(
      Object.keys(prod).sort(),
      CATALOG_ITEM_EDITOR_FIELDS.map((f) => f.key).sort()
    );
  });

  it('grava por POST /api/erp/catalog e devolve o item criado', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ data: { id: 'cat-1', gestaoClickCode: 'NOVO-1', name: 'Item novo' } }), { status: 201 });
    }) as unknown as typeof fetch;
    const created = await createCatalogItemFromQuickForm({ gestaoClickCode: 'NOVO-1', name: 'Item novo' }, fakeFetch);
    assert.equal(created.gestaoClickCode, 'NOVO-1');
    assert.equal(calls[0].url, '/api/erp/catalog');
    assert.equal(calls[0].init?.method, 'POST');
  });

  it('erro do servidor não seleciona nada (lança a mensagem)', async () => {
    const fakeFetch = (async () =>
      new Response(JSON.stringify({ error: 'O campo "name" do equipamento/serviço é obrigatório.' }), { status: 400 })) as unknown as typeof fetch;
    await assert.rejects(() => createCatalogItemFromQuickForm({}, fakeFetch), /obrigatório/);
  });

  it('botão habilitado com campo vazio, modal em portal acima da lista e item salvo entra na linha', () => {
    const src = read('src/app/components/CatalogItemPicker.tsx');
    assert.equal(src.includes('disabled={!query.trim()}'), false, 'botão não fica desligado com campo vazio');
    assert.match(src, /setQuickCreateName\(query\.trim\(\)\)/);
    assert.match(src, /relative z-\[1100\]/);
    assert.match(src, /onSubmit=\{\(e\) => e\.stopPropagation\(\)\}/);
    assert.match(src, /add\(created, created\.name\)/);
    assert.match(src, /title=\{CATALOG_QUICK_CREATE_TITLE\}/);
    assert.ok(CATALOG_QUICK_CREATE_TITLE.startsWith('Novo Item no Catálogo'));
    const grid = read('src/app/components/ProposalItemsGrid.tsx');
    assert.match(grid, /catalogKind=\{kind\}/);
    const itens = read('src/app/components/ErpGestaoClickTab.tsx');
    assert.match(itens, /catalogQuickCreateInitialValues\(activeSubId === 'ITENS_SERVICOS'\)/);
  });
});

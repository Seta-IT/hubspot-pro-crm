// ============================================================================
// infCpl obrigatório da NF-e: texto literal do Simples Nacional no início,
// sem apagar outras observações (separador " - ") e sem duplicar o aviso legado.
// ============================================================================

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  DEFAULT_NFE_ADDITIONAL_INFO,
  NFE_INF_CONTRIBUINTE_CPL,
  ensureNfeInfContribuinteCpl,
  productNfeComplementaryFromStored,
} from '../src/modules/erp/nfe-inf-cpl';

const ROOT = path.resolve(__dirname, '..', '..');
const REQUIRED =
  'Inf. Contribuinte: Empresa ME ou EPP optante pelo simples nacional, nao gera direito a credito fiscal de ISS e IPI';
const LEGACY = 'Empresa ME ou EPP optante pelo simples nacional, não gera direito a crédito fiscal de ISS e IPI';

describe('ensureNfeInfContribuinteCpl', () => {
  it('devolve o texto literal quando o campo está vazio', () => {
    assert.equal(NFE_INF_CONTRIBUINTE_CPL, REQUIRED);
    assert.equal(DEFAULT_NFE_ADDITIONAL_INFO, REQUIRED);
    assert.equal(ensureNfeInfContribuinteCpl(''), REQUIRED);
    assert.equal(ensureNfeInfContribuinteCpl('   '), REQUIRED);
    assert.equal(ensureNfeInfContribuinteCpl(undefined), REQUIRED);
  });

  it('não altera o literal já correto e não o duplica', () => {
    assert.equal(ensureNfeInfContribuinteCpl(REQUIRED), REQUIRED);
    assert.equal(ensureNfeInfContribuinteCpl(`  ${REQUIRED}  `), REQUIRED);
  });

  it('substitui o aviso legado (com acentos, sem o prefixo) pelo literal, sem duplicar', () => {
    assert.equal(ensureNfeInfContribuinteCpl(LEGACY), REQUIRED);
    assert.equal(
      ensureNfeInfContribuinteCpl('Inf. Contribuinte: Empresa ME ou EPP optante pelo simples nacional, não gera direito a crédito fiscal de ISS e IPI'),
      REQUIRED
    );
  });

  it('mantém outras observações depois de " - "', () => {
    assert.equal(ensureNfeInfContribuinteCpl('Pedido 123 - teste de homologacao.'), `${REQUIRED} - Pedido 123 - teste de homologacao.`);
    assert.equal(ensureNfeInfContribuinteCpl(`${LEGACY} - Pedido 99`), `${REQUIRED} - Pedido 99`);
    assert.equal(ensureNfeInfContribuinteCpl(`${REQUIRED} - Observação do cliente`), `${REQUIRED} - Observação do cliente`);
  });

  it('lê o texto do formulário ou do XML gravado e aplica o literal', () => {
    assert.equal(productNfeComplementaryFromStored({ form: { additionalInfo: { complementary: '' } } }), REQUIRED);
    assert.equal(
      productNfeComplementaryFromStored({
        form: { additionalInfo: { complementary: 'Pedido 1' } },
      }),
      `${REQUIRED} - Pedido 1`
    );
    const xml = `<infAdic><infCpl>${REQUIRED} - Pedido 2</infCpl></infAdic>`;
    assert.equal(productNfeComplementaryFromStored({ xmlContent: xml }), `${REQUIRED} - Pedido 2`);
  });
});

describe('NF-e — o texto entra nas telas de emissão e no espelho', () => {
  it('o formulário e as configurações usam o literal; o espelho mostra Dados adicionais', () => {
    const form = fs.readFileSync(path.join(ROOT, 'src/app/components/ProductNfeForm.tsx'), 'utf8');
    assert.match(form, /NFE_INF_CONTRIBUINTE_CPL/);
    assert.match(form, /ensureNfeInfContribuinteCpl/);
    const settings = fs.readFileSync(path.join(ROOT, 'src/modules/erp/fiscal-settings.ts'), 'utf8');
    assert.match(settings, /DEFAULT_NFE_ADDITIONAL_INFO/);
    assert.match(settings, /ensureNfeInfContribuinteCpl\(settings\.nfe\.additionalInfo\)/);
    const tab = fs.readFileSync(path.join(ROOT, 'src/app/components/ErpGestaoClickTab.tsx'), 'utf8');
    assert.match(tab, /nfe-dados-adicionais/);
    assert.match(tab, /Dados adicionais — Informações complementares/);
    assert.match(tab, /productNfeComplementaryFromStored/);
  });
});

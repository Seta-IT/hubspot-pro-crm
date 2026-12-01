import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { saleOrderFromProposal } from '../src/modules/erp/sale-to-product-nfe';
import { isSaleConcretizada, resolveSaleLineItems, saleEditBreadcrumb } from '../src/app/components/SaleEditForm';

const src = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('Editar venda (layout GestãoClick)', () => {
  it('saleOrderFromProposal leva produtos, serviços e dados do orçamento', () => {
    const built = saleOrderFromProposal(
      {
        id: 'prop-1',
        code: '4701',
        companyId: 'comp-1',
        companyName: 'CLIENTE TESTE INDUSTRIA LTDA',
        companyCnpj: '11.222.333/0001-81',
        sellerName: 'Marcelo Mira',
        paymentCondition: 'Boleto',
        totalContractValue: 2150,
        salesChannel: 'Cliente Recorrente',
        costCenter: 'LOCAÇÃO DE EQUIPAMENTO',
        deliveryLeadTime: '15 dias',
        shippingCarrier: 'Transportadora Exemplo',
        shippingCost: 50,
        commercialNotes: 'Observação do orçamento',
        internalNotes: 'Uso interno',
        items: [
          {
            sku: 'GC-EQ-1',
            description: 'ROTEADOR WI-FI 6',
            ncmOrServiceCode: 'NCM 8517.62.59',
            quantity: 2,
            unitPrice: 750,
            unit: 'UN',
            itemType: 'PRODUCT',
            discountPercent: 0,
            lineDetails: 'Cor preto',
            priceTableName: 'Varejo',
          },
          {
            sku: 'GC-SRV-1',
            description: 'Instalação',
            itemType: 'SERVICE',
            fiscalNature: 'SERVICO_TECNICO_TI_TELECOM',
            quantity: 1,
            unitPrice: 600,
            unit: 'UN',
          },
        ],
      },
      { id: 'so-1', code: 'PV-4701' }
    );
    assert.equal(built.items?.length, 1);
    assert.equal(built.items?.[0].description, 'ROTEADOR WI-FI 6');
    assert.equal(built.items?.[0].details, 'Cor preto');
    assert.equal(built.serviceItems?.length, 1);
    assert.equal(built.serviceItems?.[0].description, 'Instalação');
    assert.equal(built.salesChannel, 'Cliente Recorrente');
    assert.equal(built.costCenter, 'LOCAÇÃO DE EQUIPAMENTO');
    assert.equal(built.deliveryForecast, '15 dias');
    assert.equal(built.shippingCarrier, 'Transportadora Exemplo');
    assert.equal(built.freightValue, 50);
    assert.equal(built.notes, 'Observação do orçamento');
    assert.equal(built.internalNotes, 'Uso interno');
    const split = resolveSaleLineItems(built);
    assert.equal(split.products.length, 1);
    assert.equal(split.services.length, 1);
  });

  it('a faixa amarela só aparece na situação Concretizada', () => {
    assert.equal(isSaleConcretizada('Concretizada'), true);
    assert.equal(isSaleConcretizada('FATURADO'), false);
    assert.equal(isSaleConcretizada('Em aberto'), false);
    assert.equal(saleEditBreadcrumb('PRODUTO'), 'Vendas de produtos');
    assert.equal(saleEditBreadcrumb('SERVICO'), 'Vendas de serviços');
  });

  it('a tela de edição traz o layout e as formas Boleto, Pix e Ted', () => {
    const form = src('src/app/components/SaleEditForm.tsx');
    for (const text of [
      'Editar venda',
      'Início',
      'Informe os dados da venda',
      'Número, cliente, vendedor, situação e datas.',
      'Adicione os produtos da venda',
      'Produto, quantidade, valor e desconto por linha.',
      '+ Adicionar produto',
      'Total de produtos',
      'Adicione os serviços da venda',
      'Nenhum serviço nesta venda',
      '+ Adicionar serviço',
      'Informe o transporte da venda',
      'Valor do frete e a transportadora que faz a entrega.',
      'Digite para buscar',
      'Informar endereço de entrega',
      'Mostre o endereço de entrega no pedido.',
      'Confira o total da venda',
      'Soma dos itens e o desconto sobre o total.',
      'Defina o pagamento da venda',
      'Condição de pagamento, forma e parcelas.',
      'Gerar condições de pagamento',
      'Desmarque para salvar sem parcelas.',
      'Insira as informações de observação e anexos',
      'Observações e arquivos da venda.',
      'Uso interno, não sai na impressão',
      'Adicionar anexo',
      'Cancelar',
      'Atualizar',
      'Algumas informações não poderão ser alteradas, pois esta venda encontra-se com a situação Concretizada.',
    ]) {
      assert.ok(form.includes(text), `faltou o texto: ${text}`);
    }
    assert.match(form, /proposalPaymentMethodOptions/);
    assert.match(form, /#1e3a6e/);
    assert.doesNotMatch(form, /Cartão de Crédito/);
  });
});

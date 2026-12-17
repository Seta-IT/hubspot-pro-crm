// ============================================================================
// STI-hub — LPU (lista de preços unitários), 16/12/2026: cálculo puro e filtro SQL.
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  calcularLpu,
  marcarOutliers,
  mediana,
  modalidadeDaLinha,
  motivoRuido,
  normalizarPartNumber,
  type LpuContratoIn,
  type LpuPropostaIn,
} from '../src/modules/lpu/compute';
import { calculoVencido, montarFiltroSql } from '../src/modules/lpu/store';

const AGORA = new Date('2026-12-16T12:00:00Z');

function prop(code: string, data: string, budgetType: string, items: LpuPropostaIn['items'], extra: Partial<LpuPropostaIn> = {}): LpuPropostaIn {
  return { id: `p-${code}`, code, status: 'ENVIADA', budgetType, data, items, ...extra };
}
const sfp = (unitPrice: number, discountPercent = 0) => ({ sku: 'SFP-10G-SR', description: 'Módulo SFP-10G-SR', quantity: 2, unitPrice, discountPercent });

describe('LPU: estatística', () => {
  it('mediana par e ímpar', () => {
    assert.equal(mediana([3, 1, 2]), 2);
    assert.equal(mediana([4, 1, 3, 2]), 2.5);
    assert.equal(mediana([]), 0);
  });

  it('outlier: acima de 3x a mediana ou fora da cerca IQR', () => {
    const v = [1300, 1250, 1350, 1300, 9492];
    assert.deepEqual(marcarOutliers(v), [false, false, false, false, true]);
    assert.deepEqual(marcarOutliers([100, 120, 110, 900]), [false, false, false, true]);
    assert.deepEqual(marcarOutliers([100]), [false]);
  });
});

describe('LPU: normalização e ruído', () => {
  it('part number genérico cai na descrição', () => {
    assert.equal(normalizarPartNumber(' sfp-10g-sr '), 'SFP-10G-SR');
    assert.equal(normalizarPartNumber('SPARE PART'), '');
    assert.equal(normalizarPartNumber('GC-SRV-3544'), '');
  });

  it('linhas de ruído ficam fora', () => {
    assert.equal(motivoRuido(''), 'descrição vazia');
    assert.equal(motivoRuido('Frete'), 'frete');
    assert.equal(motivoRuido('Pedido nº 4521'), 'nº de contrato/PO/pedido');
    assert.equal(motivoRuido('Switch Catalyst 9300'), null);
  });
});

describe('LPU: modalidade', () => {
  it('por tipo do orçamento, com Spare Parts e equipamento mensal em serviço', () => {
    const it0 = { sku: 'X', description: 'x' };
    assert.equal(modalidadeDaLinha(prop('1', '2026-01-01', 'PRODUTOS', []), it0), 'VENDA');
    assert.equal(modalidadeDaLinha(prop('1', '2026-01-01', 'LOCACAO', []), it0), 'LOCACAO_MENSAL');
    assert.equal(modalidadeDaLinha(prop('1', '2026-01-01', 'LOCACAO', [], { intro: 'Proposta de Spare Parts 12 Meses' }), it0), 'SPARE_PARTS');
    assert.equal(modalidadeDaLinha(prop('1', '2026-01-01', 'SPARE_PARTS', []), it0), 'SPARE_PARTS');
    assert.equal(modalidadeDaLinha(prop('1', '2026-01-01', 'SERVICOS', []), { ...it0, itemType: 'SERVICE' }), 'SERVICO');
    assert.equal(modalidadeDaLinha(prop('1', '2026-01-01', 'SERVICOS', []), { ...it0, itemType: 'PRODUCT', isRecurring: true }), 'LOCACAO_MENSAL');
    assert.equal(modalidadeDaLinha(prop('1', '2026-01-01', '', []), it0), null);
  });
});

describe('LPU: cálculo completo', () => {
  const propostas: LpuPropostaIn[] = [
    prop('4001', '2026-11-01', 'PRODUTOS', [sfp(1300)]),
    prop('4002', '2026-09-01', 'PRODUTOS', [sfp(1250)]),
    prop('4003', '2026-06-01', 'PRODUTOS', [sfp(1500, 10)]), // 1350 com desconto
    prop('4004', '2025-06-01', 'PRODUTOS', [sfp(9492)]), // fora do recorte de 12 meses, outlier
    prop('4005', '2026-10-01', 'PRODUTOS', [sfp(1100)], { status: 'RASCUNHO' }), // rascunho fica fora
    prop('3000', '2024-01-01', 'PRODUTOS', [sfp(50)]), // fora da janela de 24 meses
    prop('4006', '2026-08-01', 'PRODUTOS', [{ sku: 'SFP-10G-SR', description: 'Módulo SFP-10G-SR', quantity: 1, unitPrice: 0 }, { description: 'Frete', unitPrice: 80, quantity: 1 }]),
    prop('4007', '2026-08-01', 'PRODUTOS', [{ sku: 'X', description: 'x', unitPrice: 1000, quantity: 4, discountType: 'BRL', discountAmount: 400 }]),
  ];
  const contratos: LpuContratoIn[] = [
    { id: 'c1', code: 'GC-3544', modality: 'SERVICO', startDate: '2026-10-01', endDate: '2027-09-26', equipments: [{ skuGestaoClick: 'GC-SRV-3544', description: 'Prestação de Serviço — Contrato de origem #3544', quantity: 1, unitMonthlyRent: 1748 }] },
    { id: 'c2', code: 'GC-3545', modality: 'SERVICO', startDate: '2026-10-01', endDate: '2027-09-26', equipments: [{ skuGestaoClick: 'GC-SRV-3545', description: 'Prestação de Serviço — Contrato de origem #3545', quantity: 1, unitMonthlyRent: 690 }] },
    { id: 'c3', code: 'GC-1', modality: 'LOCACAO', startDate: '2023-01-01', endDate: '2024-06-30', equipments: [{ skuGestaoClick: 'WS-C2960', description: 'Switch', quantity: 1, unitMonthlyRent: 200 }] }, // encerrado antes da janela
  ];
  const r = calcularLpu(propostas, contratos, AGORA);

  it('janela e recorte', () => {
    assert.equal(r.janelaInicio, '2024-12-16');
    assert.equal(r.recorteInicio, '2025-12-16');
  });

  it('SFP-10G-SR: mediana, média, outlier e preço de referência dos 12 meses', () => {
    const s = r.itens.find((i) => i.chave === 'pn:SFP-10G-SR' && i.modalidade === 'VENDA');
    assert.ok(s);
    assert.equal(s.ocorrencias, 4);
    assert.equal(s.mediana, 1325);
    assert.equal(s.media, 3348);
    assert.equal(s.outliers, 1);
    assert.equal(s.mediaSemOutliers, 1300);
    assert.equal(s.ocorrencias12m, 3);
    assert.equal(s.mediana12m, 1300);
    assert.equal(s.precoReferencia, 1300);
    assert.equal(s.ultimoPreco, 1300);
    assert.equal(s.ultimaData, '2026-11-01');
    assert.equal(s.poucasAmostras, false);
    assert.equal(s.minimo, 1250);
    assert.equal(s.maximo, 9492);
  });

  it('desconto em reais por linha', () => {
    const x = r.itens.find((i) => i.chave === 'pn:X');
    assert.equal(x?.mediana, 900);
    assert.equal(x?.poucasAmostras, true);
  });

  it('contratos "Prestação de Serviço" viram um item só; contrato encerrado fica fora', () => {
    const ps = r.itens.filter((i) => i.modalidade === 'SERVICO');
    assert.equal(ps.length, 1);
    assert.equal(ps[0].ocorrencias, 2);
    assert.equal(ps[0].nome, 'Prestação de Serviço');
    assert.ok(!r.itens.some((i) => i.chave === 'pn:WS-C2960'));
  });

  it('exclusões contadas', () => {
    assert.equal(r.linhasExcluidas['preço zero'], 1);
    assert.equal(r.linhasExcluidas['ruído: frete'], 1);
    assert.equal(r.linhasUsadas, 7);
  });
});

describe('LPU: Spare Parts = Locação - 45%', () => {
  const propostas: LpuPropostaIn[] = [
    prop('5001', '2026-11-01', 'LOCACAO', [{ sku: 'N9K-C9372PX-E', description: 'Nexus 9372', quantity: 1, unitPrice: 1000 }]),
    prop('5002', '2026-10-01', 'LOCACAO', [{ sku: 'N9K-C9372PX-E', description: 'Nexus 9372', quantity: 1, unitPrice: 1200 }]),
    prop('5003', '2026-09-01', 'LOCACAO', [{ sku: 'N9K-C9372PX-E', description: 'Nexus 9372', quantity: 1, unitPrice: 1100 }]),
    prop('5004', '2026-11-05', 'SPARE_PARTS', [{ sku: 'N9K-C9372PX-E', description: 'Nexus 9372', quantity: 1, unitPrice: 700 }]),
    prop('5005', '2026-11-05', 'SPARE_PARTS', [{ sku: 'GLC-T', description: 'GLC-T', quantity: 1, unitPrice: 40 }]),
  ];
  const r = calcularLpu(propostas, [], AGORA);
  const loc = r.itens.find((i) => i.modalidade === 'LOCACAO_MENSAL' && i.chave === 'pn:N9K-C9372PX-E');
  const spare = r.itens.find((i) => i.modalidade === 'SPARE_PARTS' && i.chave === 'pn:N9K-C9372PX-E');
  const semLoc = r.itens.find((i) => i.modalidade === 'SPARE_PARTS' && i.chave === 'pn:GLC-T');

  it('locação ganha o preço de spare (55% da referência)', () => {
    assert.equal(loc?.precoReferencia, 1100);
    assert.equal(loc?.precoSpare, 605);
    assert.equal(loc?.regra, null);
  });

  it('spare com locação correspondente usa a regra e guarda a mediana observada', () => {
    assert.equal(spare?.precoReferencia, 605);
    assert.equal(spare?.precoObservado, 700);
    assert.equal(spare?.regra, 'SPARE_45_LOCACAO');
    assert.equal(spare?.precoSpare, null);
  });

  it('spare sem locação fica com a mediana observada', () => {
    assert.equal(semLoc?.precoReferencia, 40);
    assert.equal(semLoc?.regra, null);
  });
});

describe('LPU: contrato genérico usa a proposta vinculada', () => {
  const vinc = prop('3974', '2024-06-01', 'LOCACAO', [{ sku: 'WS-C3850-24S-S', description: 'Switch 3850', quantity: 2, unitPrice: 874 }], {
    id: 'prop-gc-3974',
    intro: 'Proposta de Spare Locação 12 Meses Valor Mensal de R$1748.00',
  });
  const naJanela = prop('4506', '2026-05-01', 'LOCACAO', [{ sku: 'AIR-CAP3702E', description: 'AP 3702', quantity: 1, unitPrice: 770 }], {
    id: 'prop-gc-4506',
    intro: 'SPARE PART 12 Meses',
  });
  const generico = (id: string, n: number, proposalId: string | null, valor: number): LpuContratoIn => ({
    id,
    code: `GC-${n}`,
    modality: 'SERVICO',
    startDate: '2026-10-01',
    endDate: '2027-09-30',
    proposalId,
    equipments: [{ skuGestaoClick: `GC-SRV-${n}`, description: `Prestação de Serviço — Contrato de origem #${n}`, quantity: 1, unitMonthlyRent: valor }],
  });
  const r = calcularLpu([vinc, naJanela], [generico('c1', 3544, 'prop-gc-3974', 1748), generico('c2', 3553, '4506', 770), generico('c3', 1, null, 2400)], AGORA);

  it('proposta fora da janela entra pelos itens, com a data do contrato, como Spare Parts', () => {
    const it0 = r.itens.find((i) => i.chave === 'pn:WS-C3850-24S-S');
    assert.equal(it0?.modalidade, 'SPARE_PARTS');
    assert.equal(it0?.mediana, 874);
    assert.equal(it0?.ultimaData, '2026-10-01');
    assert.match(it0?.fontes[0] || '', /contrato GC-3544 \(proposta 3974\)/);
  });

  it('proposta já contada não conta de novo', () => {
    const ap = r.itens.find((i) => i.chave === 'pn:AIR-CAP3702E');
    assert.equal(ap?.ocorrencias, 1);
  });

  it('sem proposta vinculada fica o item genérico', () => {
    const g = r.itens.filter((i) => i.nome === 'Prestação de Serviço');
    assert.equal(g.length, 1);
    assert.equal(g[0].ocorrencias, 1);
    assert.equal(g[0].mediana, 2400);
    assert.equal(r.linhasExcluidas['contrato genérico trocado pela proposta vinculada'], 2);
  });
});

describe('LPU: banco', () => {
  it('filtro SQL parametrizado e limites', () => {
    const f = montarFiltroSql({ q: "50%_'x", modalidade: 'VENDA', somenteConfiaveis: true, limit: 99999, offset: -5 });
    assert.equal(f.where, 'WHERE modalidade = $1 AND search_text LIKE $2 AND NOT poucas_amostras');
    assert.deepEqual(f.params, ['VENDA', "%50\\%\\_'x%"]);
    assert.equal(f.limit, 500);
    assert.equal(f.offset, 0);
    assert.equal(montarFiltroSql({ modalidade: 'DROP' as any }).where, '');
  });

  it('recálculo vence em 7 dias', () => {
    assert.equal(calculoVencido(null, AGORA), true);
    const base = { id: 1, origem: 'auto', janelaInicio: '', recorteInicio: '', linhasUsadas: 0, linhasExcluidas: {}, itens: 0 };
    assert.equal(calculoVencido({ ...base, calculadoEm: '2026-12-10T12:00:00Z' }, AGORA), false);
    assert.equal(calculoVencido({ ...base, calculadoEm: '2026-12-08T12:00:00Z' }, AGORA), true);
  });
});

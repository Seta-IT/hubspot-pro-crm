// ============================================================================
// STI-hub — LPU (lista de preços unitários) da Seta IT — 16/12/2026
// ----------------------------------------------------------------------------
// Cálculo puro (sem banco): recebe as propostas e os contratos e devolve, por modalidade e
// item, as estatísticas de preço. Critérios aprovados pelo Marcéllo (09, 10 e 16/12/2026):
//  - janela de 24 meses, com recorte dos últimos 12 meses;
//  - todas as propostas enviadas (todos os status, menos RASCUNHO) + contratos vigentes;
//  - proposta e contrato contam os dois, sem deduplicar;
//  - média por linha (não ponderada por quantidade);
//  - preço da proposta = unitário com o desconto da linha; contrato = valor mensal unitário;
//  - outliers (fora da cerca IQR 1,5x ou > 3x a mediana) ficam na média principal e a
//    média sem outliers vai à parte;
//  - equipamento com preço mensal em proposta/contrato de serviço vai para Locação mensal;
//  - Spare Parts é modalidade própria;
//  - preço de referência = mediana dos últimos 12 meses (com 3+ amostras), senão a de 24 meses;
//  - Spare Parts vale 45% menos que a Locação mensal do mesmo item (decisão de 17/12/2026):
//    o item de Locação ganha o preço de spare (55% da referência) e o item de Spare Parts com
//    Locação correspondente passa a ter essa referência; sem Locação, fica a mediana observada.
// ============================================================================

export type LpuModalidade = 'VENDA' | 'LOCACAO_MENSAL' | 'SERVICO' | 'SPARE_PARTS';

export const LPU_MODALIDADES: LpuModalidade[] = ['VENDA', 'LOCACAO_MENSAL', 'SERVICO', 'SPARE_PARTS'];

export const LPU_JANELA_MESES = 24;
export const LPU_RECORTE_MESES = 12;
export const LPU_MIN_AMOSTRAS = 3;
/** Spare Parts = Locação mensal com 45% de desconto (Marcéllo, 17/12/2026). */
export const LPU_SPARE_DESCONTO = 0.45;

export interface LpuPropostaItemIn {
  sku?: string | null;
  description?: string | null;
  itemType?: string | null;
  fiscalNature?: string | null;
  quantity?: number | null;
  unitPrice?: number | null;
  discountPercent?: number | null;
  discountAmount?: number | null;
  discountType?: string | null;
  isRecurring?: boolean | null;
}

export interface LpuPropostaIn {
  id: string;
  code?: string | null;
  status?: string | null;
  budgetType?: string | null;
  /** Data da proposta (proposalDate) ou, sem ela, a data de criação. ISO. */
  data: string;
  titulo?: string | null;
  intro?: string | null;
  items: LpuPropostaItemIn[];
}

export interface LpuContratoIn {
  id: string;
  code?: string | null;
  status?: string | null;
  modality?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  /** Proposta vinculada (id ou código), quando registrada no contrato. */
  proposalId?: string | null;
  equipments: Array<{ skuGestaoClick?: string | null; description?: string | null; quantity?: number | null; unitMonthlyRent?: number | null }>;
}

export interface LpuLinha {
  modalidade: LpuModalidade;
  chave: string;
  nome: string;
  partNumber: string;
  preco: number;
  data: string;
  origem: 'proposta' | 'contrato';
  ref: string;
}

export interface LpuItem {
  modalidade: LpuModalidade;
  chave: string;
  nome: string;
  partNumber: string;
  ocorrencias: number;
  media: number;
  mediana: number;
  minimo: number;
  maximo: number;
  mediaSemOutliers: number;
  outliers: number;
  ocorrencias12m: number;
  mediana12m: number | null;
  ultimoPreco: number;
  ultimaData: string;
  precoReferencia: number;
  /** Mediana observada (12m com 3+, senão 24m), antes de qualquer regra. */
  precoObservado: number;
  /** Só em Locação mensal: preço de spare = referência x (1 - 45%). */
  precoSpare: number | null;
  /** 'SPARE_45_LOCACAO' quando a referência veio da regra do spare. */
  regra: string | null;
  poucasAmostras: boolean;
  /** Até 5 origens mais recentes (ex.: "proposta 4715", "contrato GC-3544"). */
  fontes: string[];
}

export interface LpuResultado {
  janelaInicio: string;
  recorteInicio: string;
  calculadoEm: string;
  linhasUsadas: number;
  linhasExcluidas: Record<string, number>;
  itens: LpuItem[];
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function subtrairMeses(ref: Date, meses: number): Date {
  const d = new Date(ref.getTime());
  d.setUTCMonth(d.getUTCMonth() - meses);
  return d;
}

function semAcento(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

/** Part numbers genéricos que não identificam o item (o agrupamento cai na descrição). */
const SKU_GENERICO = /^(SPARE ?PARTS?|SERVICO|SERVICOS|PRODUTO|ITEM|DIVERSOS|GC-SRV-\d+|-+|0+)$/i;

export function normalizarPartNumber(sku: string | null | undefined): string {
  const s = String(sku || '').trim().toUpperCase().replace(/\s+/g, ' ');
  if (!s || SKU_GENERICO.test(semAcento(s))) return '';
  return s;
}

export function normalizarDescricao(desc: string | null | undefined): string {
  return semAcento(String(desc || ''))
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .slice(0, 120);
}

/** Linhas que não são item de preço (nº de contrato/PO, dados bancários, frete...). */
export function motivoRuido(desc: string): string | null {
  const t = semAcento(desc).toLowerCase().trim();
  if (!t) return 'descrição vazia';
  if (/\b(banco|agencia|conta corrente|pix|chave pix)\b/.test(t) && !/\b(switch|servidor|licen)/.test(t)) return 'dados bancários';
  if (/^(frete|transporte)\b/.test(t)) return 'frete';
  if (/^(contrato|pedido|po|ordem de compra|oc)\s*(n[ºo°.]?|numero|#|:)?\s*[\w\-/.]+$/.test(t)) return 'nº de contrato/PO/pedido';
  if (/^(referente|ref\.?)\s+(ao|a)?\s*contrato\b/.test(t)) return 'referência contratual';
  return null;
}

function precoLinha(it: LpuPropostaItemIn): number {
  const unit = Number(it.unitPrice) || 0;
  const qtd = Number(it.quantity) || 0;
  const tipo = String(it.discountType || '').toUpperCase();
  if (tipo === 'BRL' && Number(it.discountAmount) > 0 && qtd > 0) {
    return unit - Number(it.discountAmount) / qtd;
  }
  const pct = Number(it.discountPercent) || 0;
  return unit * (1 - Math.min(Math.max(pct, 0), 100) / 100);
}

const TEXTO_SPARE = /\bspare\b|\bspare ?parts?\b|\bhard ?parts?\b|\brma\b/i;

function ehServico(it: LpuPropostaItemIn): boolean {
  if (String(it.itemType || '').toUpperCase() === 'SERVICE') return true;
  const fn = String(it.fiscalNature || '').toUpperCase();
  return fn.startsWith('SERVICO') || fn.includes('SERVICO');
}

function ehLocacao(it: LpuPropostaItemIn): boolean {
  return String(it.fiscalNature || '').toUpperCase() === 'LOCACAO_BENS_MOVEIS';
}

/** Modalidade de uma linha de proposta. null = indefinida (fica fora). */
export function modalidadeDaLinha(p: LpuPropostaIn, it: LpuPropostaItemIn): LpuModalidade | null {
  const bt = String(p.budgetType || '').toUpperCase();
  if (bt === 'SPARE_PARTS') return 'SPARE_PARTS';
  const textoProposta = `${p.titulo || ''} ${p.intro || ''}`;
  const spare = TEXTO_SPARE.test(textoProposta) || TEXTO_SPARE.test(String(it.sku || ''));
  if (bt === 'PRODUTOS') return 'VENDA';
  if (bt === 'LOCACAO') return spare ? 'SPARE_PARTS' : 'LOCACAO_MENSAL';
  if (bt === 'SERVICOS') {
    if (spare) return 'SPARE_PARTS';
    // Decisão de 09-10/12: equipamento com preço mensal em proposta de serviço = Locação.
    if (it.isRecurring && !ehServico(it)) return 'LOCACAO_MENSAL';
    return 'SERVICO';
  }
  if (bt === 'CONJUNTO') {
    if (spare) return 'SPARE_PARTS';
    if (ehLocacao(it) || it.isRecurring) return ehServico(it) ? 'SERVICO' : 'LOCACAO_MENSAL';
    return ehServico(it) ? 'SERVICO' : 'VENDA';
  }
  return null;
}

/** Modalidade de uma linha de contrato. */
export function modalidadeDoContrato(c: LpuContratoIn, desc: string, sku: string): LpuModalidade {
  if (TEXTO_SPARE.test(desc) || TEXTO_SPARE.test(sku)) return 'SPARE_PARTS';
  return String(c.modality || '').toUpperCase() === 'SERVICO' && /presta[cç][aã]o de servi[cç]o/i.test(desc) ? 'SERVICO' : 'LOCACAO_MENSAL';
}

function chaveDe(pn: string, desc: string): string {
  return pn ? `pn:${pn}` : `tx:${normalizarDescricao(desc)}`;
}

function dataValida(s: string | null | undefined): Date | null {
  if (!s) return null;
  const d = new Date(String(s).length === 10 ? `${s}T12:00:00Z` : String(s));
  return Number.isNaN(d.getTime()) ? null : d;
}

export function extrairLinhas(
  propostas: LpuPropostaIn[],
  contratos: LpuContratoIn[],
  janelaInicio: Date,
  agora: Date
): { linhas: LpuLinha[]; excluidas: Record<string, number> } {
  const linhas: LpuLinha[] = [];
  const excluidas: Record<string, number> = {};
  const excluir = (m: string) => {
    excluidas[m] = (excluidas[m] || 0) + 1;
  };

  const linhasDaProposta = (p: LpuPropostaIn, d: Date, origem: 'proposta' | 'contrato', ref: string) => {
    for (const it of p.items || []) {
      const desc = String(it.description || '').trim();
      const ruido = motivoRuido(desc);
      if (ruido) {
        excluir(`ruído: ${ruido}`);
        continue;
      }
      const preco = precoLinha(it);
      if (!(preco > 0)) {
        excluir('preço zero');
        continue;
      }
      const modalidade = modalidadeDaLinha(p, it);
      if (!modalidade) {
        excluir('modalidade indefinida');
        continue;
      }
      const pn = normalizarPartNumber(it.sku);
      linhas.push({
        modalidade,
        chave: chaveDe(pn, desc),
        nome: desc,
        partNumber: pn,
        preco: round2(preco),
        data: d.toISOString().slice(0, 10),
        origem,
        ref,
      });
    }
  };

  const porId = new Map<string, LpuPropostaIn>();
  for (const p of propostas) {
    porId.set(String(p.id).toLowerCase(), p);
    if (p.code) porId.set(String(p.code).toLowerCase(), p);
  }
  const contadas = new Set<LpuPropostaIn>();

  for (const p of propostas) {
    if (String(p.status || '').toUpperCase() === 'RASCUNHO') continue;
    const d = dataValida(p.data);
    if (!d || d < janelaInicio || d > agora) continue;
    contadas.add(p);
    linhasDaProposta(p, d, 'proposta', `proposta ${p.code || p.id}`);
  }

  for (const c of contratos) {
    // Vigente na janela: terminou depois do início da janela (ou sem fim) e começou até hoje.
    const ini = dataValida(c.startDate);
    const fim = dataValida(c.endDate);
    if (!ini || ini > agora) continue;
    if (fim && fim < janelaInicio) continue;
    // Decisão de 17/12: o contrato com a linha genérica "Prestação de Serviço" usa a proposta
    // vinculada como referência de valor de cada produto. Se essa proposta já entrou nas contas
    // (está na janela), não conta de novo; se não entrou, os itens dela entram com a data do contrato.
    const vinculada = c.proposalId ? porId.get(String(c.proposalId).toLowerCase()) : undefined;
    const ehGenerica = (eq: { description?: string | null }) => /^presta[cç][aã]o de servi[cç]o\b/i.test(String(eq.description || '').trim());
    if (vinculada && (vinculada.items || []).length && (c.equipments || []).some(ehGenerica)) {
      if (!contadas.has(vinculada)) {
        contadas.add(vinculada);
        linhasDaProposta(vinculada, ini, 'contrato', `contrato ${c.code || c.id} (proposta ${vinculada.code || vinculada.id})`);
      }
      for (const eq of c.equipments || []) if (ehGenerica(eq)) excluir('contrato genérico trocado pela proposta vinculada');
    }
    for (const eq of c.equipments || []) {
      if (vinculada && (vinculada.items || []).length && ehGenerica(eq)) continue;
      // "Prestação de Serviço — Contrato de origem #N" vira um item só (item genérico, decisão pendente).
      const desc = String(eq.description || '').trim().replace(/\s*[—–-]\s*contrato de origem\s*#?\s*\d+\s*$/i, '');
      const ruido = motivoRuido(desc);
      if (ruido) {
        excluir(`ruído: ${ruido}`);
        continue;
      }
      const preco = Number(eq.unitMonthlyRent) || 0;
      if (!(preco > 0)) {
        excluir('preço zero');
        continue;
      }
      const sku = String(eq.skuGestaoClick || '');
      const pn = normalizarPartNumber(sku);
      linhas.push({
        modalidade: modalidadeDoContrato(c, desc, sku),
        chave: chaveDe(pn, desc),
        nome: desc,
        partNumber: pn,
        preco: round2(preco),
        data: ini.toISOString().slice(0, 10),
        origem: 'contrato',
        ref: `contrato ${c.code || c.id}`,
      });
    }
  }
  return { linhas, excluidas };
}

export function mediana(valores: number[]): number {
  if (!valores.length) return 0;
  const v = [...valores].sort((a, b) => a - b);
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

function quartil(sorted: number[], q: number): number {
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/** Outlier = fora da cerca IQR (1,5x) ou acima de 3x a mediana. */
export function marcarOutliers(valores: number[]): boolean[] {
  const med = mediana(valores);
  if (valores.length < 2) return valores.map(() => false);
  const s = [...valores].sort((a, b) => a - b);
  const q1 = quartil(s, 0.25);
  const q3 = quartil(s, 0.75);
  const iqr = q3 - q1;
  const lo = q1 - 1.5 * iqr;
  const hi = q3 + 1.5 * iqr;
  return valores.map((v) => (valores.length >= 4 && (v < lo || v > hi)) || (med > 0 && v > 3 * med));
}

const media = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0);

export function agregar(linhas: LpuLinha[], recorteInicio: Date): LpuItem[] {
  const grupos = new Map<string, LpuLinha[]>();
  for (const l of linhas) {
    const k = `${l.modalidade}|${l.chave}`;
    const g = grupos.get(k);
    if (g) g.push(l);
    else grupos.set(k, [l]);
  }
  const recorte = recorteInicio.toISOString().slice(0, 10);
  const itens: LpuItem[] = [];
  for (const g of grupos.values()) {
    g.sort((a, b) => (a.data < b.data ? 1 : a.data > b.data ? -1 : 0));
    const precos = g.map((l) => l.preco);
    const out = marcarOutliers(precos);
    const semOut = precos.filter((_, i) => !out[i]);
    const p12 = g.filter((l) => l.data >= recorte).map((l) => l.preco);
    const nomes = new Map<string, number>();
    for (const l of g) nomes.set(l.nome, (nomes.get(l.nome) || 0) + 1);
    const nome = [...nomes.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
    const med = mediana(precos);
    const med12 = p12.length ? mediana(p12) : null;
    itens.push({
      modalidade: g[0].modalidade,
      chave: g[0].chave,
      nome,
      partNumber: g[0].partNumber,
      ocorrencias: g.length,
      media: round2(media(precos)),
      mediana: round2(med),
      minimo: Math.min(...precos),
      maximo: Math.max(...precos),
      mediaSemOutliers: round2(media(semOut.length ? semOut : precos)),
      outliers: out.filter(Boolean).length,
      ocorrencias12m: p12.length,
      mediana12m: med12 === null ? null : round2(med12),
      ultimoPreco: g[0].preco,
      ultimaData: g[0].data,
      precoReferencia: round2(med12 !== null && p12.length >= LPU_MIN_AMOSTRAS ? med12 : med),
      precoObservado: round2(med12 !== null && p12.length >= LPU_MIN_AMOSTRAS ? med12 : med),
      precoSpare: null,
      regra: null,
      poucasAmostras: g.length < LPU_MIN_AMOSTRAS,
      fontes: [...new Set(g.map((l) => l.ref))].slice(0, 5),
    });
  }
  aplicarRegraSpare(itens);
  itens.sort((a, b) => a.modalidade.localeCompare(b.modalidade) || a.nome.localeCompare(b.nome, 'pt-BR'));
  return itens;
}

/** Spare Parts = Locação mensal do mesmo item com 45% de desconto. Altera os itens no lugar. */
export function aplicarRegraSpare(itens: LpuItem[]): void {
  const locacao = new Map<string, LpuItem>();
  for (const it of itens) {
    if (it.modalidade !== 'LOCACAO_MENSAL') continue;
    it.precoSpare = round2(it.precoReferencia * (1 - LPU_SPARE_DESCONTO));
    locacao.set(it.chave, it);
  }
  for (const it of itens) {
    if (it.modalidade !== 'SPARE_PARTS') continue;
    const loc = locacao.get(it.chave);
    if (!loc || loc.precoSpare === null) continue;
    it.precoReferencia = loc.precoSpare;
    it.regra = 'SPARE_45_LOCACAO';
  }
}

export function calcularLpu(propostas: LpuPropostaIn[], contratos: LpuContratoIn[], agora: Date = new Date()): LpuResultado {
  const janelaInicio = subtrairMeses(agora, LPU_JANELA_MESES);
  const recorteInicio = subtrairMeses(agora, LPU_RECORTE_MESES);
  const { linhas, excluidas } = extrairLinhas(propostas, contratos, janelaInicio, agora);
  return {
    janelaInicio: janelaInicio.toISOString().slice(0, 10),
    recorteInicio: recorteInicio.toISOString().slice(0, 10),
    calculadoEm: agora.toISOString(),
    linhasUsadas: linhas.length,
    linhasExcluidas: excluidas,
    itens: agregar(linhas, recorteInicio),
  };
}

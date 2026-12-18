// ============================================================================
// STI-hub — Assistente: preço de referência dos itens (17/12/2026).
//
// Pedido do Marcéllo ("precisamos ter uma IA que funcione perfeitamente e entenda as
// solicitações"): a proposta de locação de 2 switches para a Foxconn (#4728) saiu com todos
// os itens "a valor a definir" e mensalidade R$ 0,00, sem a IA perguntar nada.
// Agora, antes do cartão, os itens sem valor são listados com a sugestão de preço:
//   1) preço do cadastro de produtos (locação/mês ou venda), quando preenchido;
//   2) senão, a LPU (mediana dos orçamentos, tabela erp_lpu_items), quando existir;
//   3) senão, o vendedor informa o valor ou diz "a definir".
// A LPU é só leitura e nunca é obrigatória: sem a tabela (ou sem banco) a consulta devolve vazio.
// ============================================================================
import { foldTexto } from './identificadores';
import { formatBRL } from './tools';

/** SPARE_PARTS = locação mensal menos 45% (regra da LPU, Marcéllo 17/12/2026). */
export type ModalidadePreco = 'VENDA' | 'LOCACAO_MENSAL' | 'SPARE_PARTS';

export interface RefPreco {
  valor: number;
  /** Quantas linhas de orçamento/contrato entraram na conta. */
  amostras: number;
  /** Última vez que o item apareceu (AAAA-MM-DD). */
  ultimaData?: string;
  /** Menos de 3 amostras: referência fraca, vale conferir. */
  poucasAmostras?: boolean;
  /** Valor de Spare Parts (locação −45%). */
  spare?: boolean;
}

/** Busca a referência de preço por código (chave = código compacto, maiúsculo, sem espaços). */
export type ConsultaPrecos = (codigos: string[], modalidade: ModalidadePreco) => Promise<Map<string, RefPreco>>;

export const chavePreco = (codigo: unknown) => String(codigo ?? '').toUpperCase().replace(/[\s?]+/g, '');

interface PgLike {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[] }>;
}

/**
 * LPU do banco (tabela erp_lpu_items do módulo LPU). Sem a tabela, sem banco ou com erro:
 * mapa vazio (a IA só deixa de sugerir; nunca trava a proposta).
 */
export function lpuDoBanco(db: PgLike | null): ConsultaPrecos {
  return async (codigos, modalidade) => {
    const out = new Map<string, RefPreco>();
    const chaves = [...new Set(codigos.map(chavePreco).filter(Boolean))].slice(0, 40);
    if (!db || !chaves.length) return out;
    try {
      // Spare: a linha SPARE_PARTS da LPU (já com a regra locação −45%) ou, sem ela, o
      // preco_spare da linha de locação do mesmo item.
      const spare = modalidade === 'SPARE_PARTS';
      const r = await db.query(
        spare
          ? `SELECT part_number, modalidade, CASE WHEN modalidade = 'SPARE_PARTS' THEN preco_referencia ELSE preco_spare END AS preco_referencia,
                    ocorrencias, ultima_data, poucas_amostras
               FROM erp_lpu_items
              WHERE modalidade IN ('SPARE_PARTS', 'LOCACAO_MENSAL') AND upper(replace(part_number, ' ', '')) = ANY($1::text[])`
          : `SELECT part_number, preco_referencia, ocorrencias, ultima_data, poucas_amostras
               FROM erp_lpu_items
              WHERE modalidade = $1 AND upper(replace(part_number, ' ', '')) = ANY($2::text[])`,
        spare ? [chaves] : [modalidade, chaves],
      );
      for (const x of r.rows || []) {
        const valor = Number(x.preco_referencia);
        if (!(valor > 0)) continue;
        if (spare && x.modalidade !== 'SPARE_PARTS' && out.has(chavePreco(x.part_number))) continue;
        const data = x.ultima_data instanceof Date ? x.ultima_data.toISOString().slice(0, 10) : x.ultima_data ? String(x.ultima_data).slice(0, 10) : undefined;
        out.set(chavePreco(x.part_number), { ...(spare ? { spare: true } : {}), valor, amostras: Number(x.ocorrencias) || 0, ultimaData: data, poucasAmostras: Boolean(x.poucas_amostras) });
      }
    } catch {
      // Tabela ainda não criada (LPU não publicada) ou banco fora: segue sem sugestão.
    }
    return out;
  };
}

const dataBR = (iso?: string) => (iso && /^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso.split('-').reverse().join('/') : '');

/** "LPU: mediana de 7 orçamentos, último em 03/12/2026" */
export function descreverRef(r: RefPreco): string {
  const n = r.amostras;
  const base = `LPU${r.spare ? ' spare = locação −45%' : ''}, ${n} ${n === 1 ? 'orçamento' : 'orçamentos'}${r.ultimaData ? `, último em ${dataBR(r.ultimaData)}` : ''}`;
  return r.poucasAmostras ? `${base}; poucas amostras, confira` : base;
}

// ---------------------------------------------------------------------------
// Pergunta de preço ("quanto custa a locação do 3850?", "preço médio do GLC-SX-MMD")
// ---------------------------------------------------------------------------
const PERGUNTA_PRECO_RE =
  /\b(quanto custa|quanto (?:sai|fica|e|esta|cobramos|cobra)|qual (?:o |e o )?(?:preco|valor)|preco (?:medio|de referencia|de locacao|de venda|do|da|de)|valor (?:medio|de referencia|de locacao|de venda|da locacao|do aluguel)|lpu (?:do|da|de))\b/;

/** É pergunta de preço de produto (não de proposta/fatura existente)? */
export function ehPerguntaPreco(texto: string): boolean {
  const t = foldTexto(texto);
  if (!PERGUNTA_PRECO_RE.test(t)) return false;
  // Valor de registro existente (proposta 4728, fatura, contrato, faturamento): não é preço de item.
  if (/\b(proposta|orcamento|contrato|fatura|boleto|nota|os|chamado|pedido)s?\s*(?:n[o°º.]*\s*|#\s*)?\d{3,}\b|prop-[a-z0-9]|\b(faturamos|faturamento|faturado|receita|recebemos|vendemos|total do mes|ticket medio)\b/.test(t)) return false;
  return true;
}

/** Modalidade da pergunta: locação quando fala em locação/aluguel/mensal; senão venda. */
export function modalidadeDaPergunta(texto: string): ModalidadePreco | null {
  const t = foldTexto(texto);
  if (/\b(locac(?:ao|oes)|locar|alug\w*|mensal|mensalidade|por mes|ao mes)\b/.test(t)) return 'LOCACAO_MENSAL';
  if (/\b(venda|vender|compra|comprar)\b/.test(t)) return 'VENDA';
  return null;
}

export interface LinhaPreco {
  codigo: string;
  descricao: string;
  cadastroVenda: number;
  cadastroLocacao: number;
  lpuVenda?: RefPreco;
  lpuLocacao?: RefPreco;
}

/** Texto da resposta à pergunta de preço (até 8 modelos). */
export function textoPrecos(linhas: LinhaPreco[], modalidade: ModalidadePreco | null, termo: string, temLpu: boolean): string {
  const mostraLoc = modalidade !== 'VENDA';
  const mostraVenda = modalidade !== 'LOCACAO_MENSAL';
  const out = [`Preços de "${termo}" (${linhas.length} ${linhas.length === 1 ? 'modelo' : 'modelos'} no cadastro):`];
  linhas.slice(0, 8).forEach((l, i) => {
    const partes: string[] = [];
    if (mostraLoc) {
      const cad = l.cadastroLocacao > 0 ? `${formatBRL(l.cadastroLocacao)}/mês no cadastro` : '';
      const lpu = l.lpuLocacao ? `${formatBRL(l.lpuLocacao.valor)}/mês na LPU (${descreverRef(l.lpuLocacao).replace(/^LPU, /, '')})` : '';
      partes.push(`locação: ${[cad, lpu].filter(Boolean).join('; ') || 'sem preço no cadastro nem histórico'}`);
    }
    if (mostraVenda) {
      const cad = l.cadastroVenda > 0 ? `${formatBRL(l.cadastroVenda)} no cadastro` : '';
      const lpu = l.lpuVenda ? `${formatBRL(l.lpuVenda.valor)} na LPU (${descreverRef(l.lpuVenda).replace(/^LPU, /, '')})` : '';
      partes.push(`venda: ${[cad, lpu].filter(Boolean).join('; ') || 'sem preço no cadastro nem histórico'}`);
    }
    out.push(`${i + 1}. ${l.codigo}: ${partes.join(' | ')}`);
  });
  if (linhas.length > 8) out.push(`E mais ${linhas.length - 8}. Diga o código exato para ver só ele.`);
  if (!temLpu) out.push('A LPU (preço médio dos orçamentos) ainda não está disponível neste ambiente; mostrei só o cadastro.');
  out.push('Para montar a proposta, diga por exemplo: "proposta de locação de 2 WS-C3850-48T-L para a Foxconn por 12 meses".');
  return out.join('\n');
}

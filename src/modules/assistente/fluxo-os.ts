// ============================================================================
// STI-hub — Assistente: pedido de CRIAR ordem de serviço (sem o modelo).
//
// "Gere uma OS da Arklok..." ia ao OmniRoute, estourava timeout ou virava busca
// geral (e o modelo ainda trocava "arklok" por "arlok"). O roteador já deixava
// gravação para o modelo; aqui o servidor monta o rascunho (cliente, período,
// valor), identifica o cliente só para preencher o cartão e pede Confirmar.
// Correção de nome no turno seguinte ("não é arlok e sim arklok") retoma a
// mesma intenção, com os dados já ditos.
// ============================================================================
import { normalizarPergunta } from './identificadores';
import { periodoRelativo, type Periodo } from './roteador';
import { formatBRL, parseNumeroBR } from './tools';

export interface PedidoOs {
  cliente?: string;
  descricao?: string;
  /** Início do período de medição (AAAA-MM-DD). */
  periodo_de?: string;
  /** Fim do período de medição (AAAA-MM-DD). */
  periodo_ate?: string;
  valor?: number;
}

type Msg = { papel: 'usuario' | 'assistente'; texto: string };

const VERBO_CRIAR_RE = /\b(ger(?:e|a|ar)|cri(?:e|a|ar)|mont(?:e|a|ar)|abr(?:a|e|ir)|lanc(?:e|a|ar)|fa(?:ca|zer)|elabor(?:e|a|ar)|prepar(?:e|a|ar)|emit(?:a|e|ir)|nov[ao]|rascunho)\b/;
const ENTIDADE_OS_RE = /\b((?:ordem|ordens) de servicos?|o\.s\.?)\b/;
const CONSULTA_RE = /\b(list\w*|quais|quantas|quantos|consult\w*|mostr\w*|ver|veja|busc\w*|procur\w*|localiz\w*|pesquis\w*|relatorio|status|situacao|abertas|fechadas|pendentes|existentes|encontre|encontrar|ache|achar)\b/;
const OS_EXISTENTE_RE = /\b(?:os|o\.s\.?|ordem de servico)\s*(?:n[o°º.]*\s*|#\s*)?\d{2,}\b/i;
const VERBO_DESC_RE = /^(troc\w*|consert\w*|repar\w*|instal\w*|revis\w*|verific\w*|configur\w*|limp\w*|ajust\w*|atend\w*|manutencao|suporte|visita|laudo|preventiva)/;
const SUFIXO_EMPRESA = new Set(['ltda', 'sa', 'me', 'epp', 'eireli', 'mei', 'cia', 'inc', 'corp']);

const STOP_OS = new Set(
  (
    'gere gera gerar crie cria criar monte monta montar abra abre abrir lance lancar faca faz fazer elabore elaborar prepare preparar emita emitir ' +
    'uma um o a as os de do da dos das no na nos nas em para pra pro por com que e ou ' +
    'ordem ordens servico servicos periodo valor rascunho confirmacao aprovacao nova novo novaos ' +
    'cliente empresa favor pf porfavor me preciso quero gostaria'
  ).split(' '),
);

/** Pedido de abrir/gerar uma OS nova (não consulta, não OS já numerada). */
export function pedidoNovaOs(texto: string): boolean {
  const raw = String(texto || '').trim();
  if (!raw) return false;
  const t = normalizarPergunta(raw);
  const temOs =
    ENTIDADE_OS_RE.test(t) ||
    /\bOS\b/.test(raw) ||
    /\bnov[ao] os\b/.test(t) ||
    /\b(?:abrir|abra|abre|gere|gerar|crie|criar)\s+(?:um[a]?\s+)?os\b/.test(t);
  if (!temOs) return false;
  if (OS_EXISTENTE_RE.test(raw) || OS_EXISTENTE_RE.test(t)) return false;
  if (CONSULTA_RE.test(t) && !VERBO_CRIAR_RE.test(t)) return false;
  return VERBO_CRIAR_RE.test(t) || /\bnov[ao] os\b/.test(t);
}

/** "não é X e sim Y", "na verdade é Y", "o correto é Y". Devolve o nome correto. */
export function correcaoNomeCliente(texto: string): string | null {
  const t = normalizarPergunta(texto).replace(/[“”"']/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t) return null;
  const pats: Array<RegExp> = [
    /\bnao e(?: o nome)?\s+.+?\s+(?:e sim|mas sim)\s+(.+)$/,
    /\bnao e(?: o nome)?\s+.+?,\s*(?:e |eh )?(.+)$/,
    /\b(?:o )?(?:nome |correto )?e\s+(.+?),\s*nao\s+.+$/,
    /\b(?:na verdade|o correto|o nome(?: certo| correto)?)\s*(?:e|:)\s+(.+)$/,
  ];
  for (const re of pats) {
    const m = t.match(re);
    const nome = m?.[1] ? limparNome(m[1]) : '';
    if (nome) return nome;
  }
  return null;
}

export function extrairValorOs(texto: string): number | undefined {
  const t = String(texto || '');
  const m =
    t.match(/(?:r\$\s*|\bvalor(?:\s+de)?\s+(?:r\$\s*)?)(\d{1,3}(?:\.\d{3})*,\d{2}|\d+,\d{2}|\d+(?:[.,]\d{1,2})?)/i) ||
    t.match(/\b(\d{1,3}(?:\.\d{3})*,\d{2})\b/);
  if (!m) return undefined;
  const n = parseNumeroBR(m[1]);
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
}

export function extrairPedidoOs(texto: string, agora: number): PedidoOs {
  const periodo = periodoRelativo(texto, agora);
  const valor = extrairValorOs(texto);
  const { cliente, descricaoLivre } = extrairClienteDescricao(texto, periodo);
  const descricao = (descricaoLivre && descricaoLivre.length >= 3 ? descricaoLivre : '') || descricaoPadrao(periodo, valor);
  const out: PedidoOs = {};
  if (cliente) out.cliente = cliente;
  if (descricao) out.descricao = descricao;
  if (periodo?.de) out.periodo_de = periodo.de;
  if (periodo?.ate) out.periodo_ate = periodo.ate;
  if (valor !== undefined) out.valor = valor;
  return out;
}

/** Se a última mensagem cria uma OS, ou corrige o nome de um pedido recente de criar OS. */
export function resolverPedidoOs(mensagens: Msg[], agora: number): PedidoOs | null {
  const last = mensagens[mensagens.length - 1];
  if (!last || last.papel !== 'usuario') return null;
  if (pedidoNovaOs(last.texto)) return extrairPedidoOs(last.texto, agora);
  return retomarPedidoOs(mensagens, agora);
}

export function retomarPedidoOs(mensagens: Msg[], agora: number): PedidoOs | null {
  const last = mensagens[mensagens.length - 1];
  if (!last || last.papel !== 'usuario') return null;
  const novoNome = correcaoNomeCliente(last.texto);
  if (!novoNome) return null;
  for (let i = mensagens.length - 2; i >= 0; i--) {
    const m = mensagens[i];
    if (m.papel === 'usuario' && pedidoNovaOs(m.texto)) {
      return { ...extrairPedidoOs(m.texto, agora), cliente: novoNome };
    }
  }
  return null;
}

function descricaoPadrao(periodo: Periodo | null, valor?: number): string {
  const partes: string[] = [];
  if (periodo?.de && periodo?.ate) partes.push(`período ${br(periodo.de)} a ${br(periodo.ate)}`);
  if (valor !== undefined) partes.push(`valor ${formatBRL(valor)}`);
  return partes.length ? `Serviços no ${partes.join(', ')}.` : 'Ordem de serviço';
}

function br(iso: string): string {
  const [y, m, d] = iso.split('-');
  return y && m && d ? `${d}/${m}/${y}` : iso;
}

function limparNome(s: string): string {
  return s
    .replace(/[?!.,;:()"“”']/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

function extrairClienteDescricao(texto: string, periodo: Periodo | null): { cliente?: string; descricaoLivre?: string } {
  // Normaliza e tira entidade/verbos/período/valor ANTES de achar "da/para",
  // senão o "de" de "ordem de serviço" vira o nome do cliente.
  let t = normalizarPergunta(texto);
  if (periodo?.trecho) t = t.replace(periodo.trecho, ' ');
  t = t
    .replace(/r\$\s*[\d.]+(?:,\d{2})?/g, ' ')
    .replace(/\b(?:no\s+)?valor(?:\s+de)?\s+(?:r\$\s*)?[\d.]+(?:,\d{2})?/g, ' ')
    .replace(/\bno periodo\b/g, ' ')
    .replace(/\bperiodo\b/g, ' ')
    .replace(ENTIDADE_OS_RE, ' ')
    .replace(/\bos\b/g, ' ')
    .replace(VERBO_CRIAR_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const depois = t.match(/\b(?:da|do|de|para a|para o|para|pra|cliente)\s+(.+)$/);
  const bruto = apararStops(depois?.[1] ? depois[1].trim() : sobraTokens(t));
  if (!bruto) return {};
  const toks = bruto.split(/\s+/).filter(Boolean);
  if (!toks.length) return {};
  if (toks.length === 1) return { cliente: tituloNome(toks[0]) };
  if (SUFIXO_EMPRESA.has(toks[1])) {
    return { cliente: tituloNome(toks.slice(0, 2).join(' ')), descricaoLivre: frase(toks.slice(2)) };
  }
  if (VERBO_DESC_RE.test(toks[1])) {
    return { cliente: tituloNome(toks[0]), descricaoLivre: frase(toks.slice(1)) };
  }
  // "Alfa trocar a fonte" já coberto; "ARKLOK EQUIPAMENTOS" (nome composto sem verbo) fica inteiro.
  if (toks.length <= 4 && !toks.some((w) => VERBO_DESC_RE.test(w))) {
    return { cliente: tituloNome(toks.join(' ')) };
  }
  return { cliente: tituloNome(toks[0]), descricaoLivre: frase(toks.slice(1)) };
}

function apararStops(s: string): string {
  const toks = s.split(/\s+/).filter(Boolean);
  while (toks.length && STOP_OS.has(toks[0])) toks.shift();
  while (toks.length && STOP_OS.has(toks[toks.length - 1])) toks.pop();
  return toks.join(' ');
}

function sobraTokens(t: string): string {
  return t
    .split(/\s+/)
    .filter((w) => w && !STOP_OS.has(w) && !ENTIDADE_OS_RE.test(` ${w} `) && !/^\d+$/.test(w))
    .join(' ')
    .trim();
}

function frase(toks: string[]): string | undefined {
  const s = toks.join(' ').trim();
  return s || undefined;
}

function tituloNome(s: string): string {
  return s
    .split(/\s+/)
    .map((w) => (w === w.toLowerCase() && w.length > 2 && !SUFIXO_EMPRESA.has(w) ? w[0].toUpperCase() + w.slice(1) : w))
    .join(' ')
    .trim();
}


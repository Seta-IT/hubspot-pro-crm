// ============================================================================
// STI-hub — Link de edição de um registro (home ?tela= + id).
// ----------------------------------------------------------------------------
// Usado pelo assistente depois do Confirmar (criar proposta, OS, chamado, etc.)
// e pela busca ("Abrir no sistema"). As URLs seguem o padrão já existente da
// home (?tela=ERP_PROPOSALS, ?tela=CHAMADOS_QUEUE, ?deal=) e abrem o editor
// quando a página lê os parâmetros (parseRegistroDeepLink).
// Sem token, sem fragmento, só ids internos allowlisted.
// ============================================================================
import { isSafeRecordId } from './proposal-validity-return';

export type TipoRegistroEdicao =
  | 'proposta'
  | 'ordem_servico'
  | 'chamado'
  | 'contrato'
  | 'fatura'
  | 'nota'
  | 'cliente';

export type AlvoDeepLink = {
  type: 'PROPOSAL' | 'CONTRACT' | 'INVOICE' | 'SERVICE_ORDER' | 'CUSTOMER' | 'TICKET';
  id: string;
  query?: string;
};

interface DefRegistro {
  type: AlvoDeepLink['type'];
  tela: 'ERP_PROPOSALS' | 'ERP_CONTRACTS' | 'ERP_OVERVIEW' | 'CHAMADOS_QUEUE';
  param: 'proposta' | 'contrato' | 'fatura' | 'os' | 'empresa' | 'chamado';
  secao?: 'ORCAMENTOS' | 'CONTRATOS' | 'FISCAL' | 'ORDENS_SERVICOS' | 'CADASTROS';
  rotulo: string;
}

const DEFS: Record<TipoRegistroEdicao, DefRegistro> = {
  proposta: { type: 'PROPOSAL', tela: 'ERP_PROPOSALS', param: 'proposta', secao: 'ORCAMENTOS', rotulo: 'Abrir no STI HUB ERP' },
  contrato: { type: 'CONTRACT', tela: 'ERP_CONTRACTS', param: 'contrato', secao: 'CONTRATOS', rotulo: 'Abrir no STI HUB ERP' },
  fatura: { type: 'INVOICE', tela: 'ERP_OVERVIEW', param: 'fatura', secao: 'FISCAL', rotulo: 'Abrir no STI HUB ERP' },
  nota: { type: 'INVOICE', tela: 'ERP_OVERVIEW', param: 'fatura', secao: 'FISCAL', rotulo: 'Abrir no STI HUB ERP' },
  ordem_servico: { type: 'SERVICE_ORDER', tela: 'ERP_OVERVIEW', param: 'os', secao: 'ORDENS_SERVICOS', rotulo: 'Abrir no STI HUB ERP' },
  cliente: { type: 'CUSTOMER', tela: 'ERP_OVERVIEW', param: 'empresa', secao: 'CADASTROS', rotulo: 'Abrir cadastro no STI HUB ERP' },
  chamado: { type: 'TICKET', tela: 'CHAMADOS_QUEUE', param: 'chamado', rotulo: 'Abrir no STI HUB Desk Service' },
};

const PARAM_TIPO: Record<DefRegistro['param'], TipoRegistroEdicao> = {
  proposta: 'proposta',
  contrato: 'contrato',
  fatura: 'fatura',
  os: 'ordem_servico',
  empresa: 'cliente',
  chamado: 'chamado',
};

export function defRegistroEdicao(tipo: string): DefRegistro | null {
  return (DEFS as Record<string, DefRegistro>)[tipo] || null;
}

/** Caminho relativo da tela de edição (ou null se o tipo/id não forem seguros). */
export function hrefEdicaoRegistro(tipo: string, id: string, _codigo?: string): string | null {
  const def = defRegistroEdicao(tipo);
  const recId = String(id || '').trim();
  if (!def || !isSafeRecordId(recId)) return null;
  const params = new URLSearchParams();
  params.set('tela', def.tela);
  if (def.secao && def.tela === 'ERP_OVERVIEW') params.set('secao', def.secao);
  params.set(def.param, recId);
  return `/?${params.toString()}`;
}

/** Botão "abrir" do chat, com alvo da navegação in-app e href compartilhável. */
export function acaoAbrirEdicao(registro: { tipo: string; id?: string; codigo?: string }): {
  tipo: 'abrir';
  rotulo: string;
  alvo: AlvoDeepLink;
  href: string;
} | null {
  const def = defRegistroEdicao(registro.tipo);
  const recId = String(registro.id || registro.codigo || '').trim();
  const href = def ? hrefEdicaoRegistro(registro.tipo, recId) : null;
  if (!def || !href) return null;
  const query = registro.codigo && registro.codigo !== recId ? String(registro.codigo) : undefined;
  return { tipo: 'abrir', rotulo: def.rotulo, alvo: { type: def.type, id: recId, ...(query ? { query } : {}) }, href };
}

export interface RegistroDeepLink {
  tela: DefRegistro['tela'];
  secao?: DefRegistro['secao'];
  target: AlvoDeepLink;
}

/**
 * Lê a home (?tela=&proposta=&os=&chamado=...).
 * Devolve null quando há `acao=` (fluxo de validade/e-mail, já tratado em
 * proposalFlowNavigation) ou quando o id é inválido.
 */
export function parseRegistroDeepLink(search: string): RegistroDeepLink | null {
  const params = new URLSearchParams(search || '');
  if (params.get('acao')) return null;
  for (const param of ['proposta', 'contrato', 'fatura', 'os', 'empresa', 'chamado'] as const) {
    const raw = params.get(param);
    if (!raw) continue;
    const tipo = PARAM_TIPO[param];
    const def = DEFS[tipo];
    const id = raw.trim();
    if (!def || !isSafeRecordId(id)) return null;
    return { tela: def.tela, secao: def.secao, target: { type: def.type, id } };
  }
  return null;
}

/** Primeiro id utilizável (API ou fallback já conhecido no cliente). */
export function idRegistroCriado(...candidatos: unknown[]): string {
  for (const c of candidatos) {
    const s = String(c || '').trim();
    if (isSafeRecordId(s)) return s;
  }
  return '';
}

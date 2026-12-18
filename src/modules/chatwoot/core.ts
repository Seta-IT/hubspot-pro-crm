// ============================================================================
// STI-hub — Integração Chatwoot (etapa 1): regras puras (sem rede).
// Resumo da conversa para a IA, casamento de contato por e-mail/telefone, candidatos de
// empresa e o texto da mensagem com o link do cliente.
// ============================================================================
import { CHATWOOT_LIMITS } from './config';
import type { CwContact, CwMessage } from './client';

export const soDigitos = (v: unknown) => String(v ?? '').replace(/\D+/g, '');

/** Últimos 8 dígitos (o número sem DDI/DDD/9 extra). Vazio se tiver menos de 8. */
export function chaveTelefone(v: unknown): string {
  const d = soDigitos(v);
  return d.length >= 8 ? d.slice(-8) : '';
}

export function normalizarNome(v: unknown): string {
  return String(v ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\b(ltda|me|eireli|epp|s\/?a|sa|limitada)\b\.?/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const PROVEDORES_GRATUITOS = new Set([
  'gmail.com', 'hotmail.com', 'outlook.com', 'live.com', 'yahoo.com', 'yahoo.com.br', 'uol.com.br', 'bol.com.br',
  'icloud.com', 'terra.com.br', 'ig.com.br', 'msn.com', 'globo.com', 'protonmail.com', 'aol.com', 'hotmail.com.br', 'outlook.com.br',
]);

/** Domínio corporativo do e-mail, ou '' (provedor gratuito / e-mail inválido). */
export function dominioCorporativo(email: string): string {
  const m = /^[^@\s]+@([a-z0-9.-]+\.[a-z]{2,})$/i.exec(String(email || '').trim());
  if (!m) return '';
  const dom = m[1].toLowerCase();
  return PROVEDORES_GRATUITOS.has(dom) ? '' : dom;
}

export function dominioDoSite(v: unknown): string {
  return String(v ?? '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .split(/[/?#]/)[0];
}

export function separarNome(nome: string): { firstName: string; lastName: string } {
  const partes = String(nome || '').trim().split(/\s+/).filter(Boolean);
  if (!partes.length) return { firstName: '', lastName: '' };
  return { firstName: partes[0], lastName: partes.slice(1).join(' ') };
}

/** Contato do Chatwoot casa com o do STI-hub: e-mail igual ou mesmos 8 últimos dígitos. */
export function contatoCasa(cw: Pick<CwContact, 'email' | 'phone'>, c: { email?: unknown; phone?: unknown; normalizedPhone?: unknown; mobilePhone?: unknown; whatsapp?: unknown }): 'email' | 'telefone' | null {
  const e = String(cw.email || '').trim().toLowerCase();
  if (e && String(c.email || '').trim().toLowerCase() === e) return 'email';
  const k = chaveTelefone(cw.phone);
  if (k && [c.phone, c.normalizedPhone, c.mobilePhone, c.whatsapp].some((x) => chaveTelefone(x) === k)) return 'telefone';
  return null;
}

/**
 * Pedido inicial ao assistente: monta o rascunho de proposta a partir do que o cliente
 * escreveu. Só mensagens públicas do cliente e do agente (sem notas privadas nem atividades),
 * das mais recentes, cabendo no limite do assistente.
 */
export function pedidoRascunhoIa(input: { empresa?: string; contato?: string; mensagens: CwMessage[] }, max = CHATWOOT_LIMITS.maxPromptChars): string {
  const quem = [input.empresa ? `para a empresa ${input.empresa}` : '', input.contato ? `(contato ${input.contato})` : ''].filter(Boolean).join(' ');
  const cabeca = `Monte um rascunho de proposta ${quem}`.trim() + ' com base nesta conversa do Chatwoot:';
  const linhas: string[] = [];
  let usado = cabeca.length + 1;
  const publicas = input.mensagens
    .filter((m) => !m.privada && (m.messageType === 0 || m.messageType === 1) && m.content.trim())
    .sort((a, b) => a.createdAt - b.createdAt || a.id - b.id)
    .slice(-CHATWOOT_LIMITS.maxMessages);
  for (let i = publicas.length - 1; i >= 0; i--) {
    const m = publicas[i];
    const texto = m.content.replace(/\s+/g, ' ').trim().slice(0, 400);
    const linha = `${m.messageType === 0 ? 'Cliente' : 'Seta'}: ${texto}`;
    if (usado + linha.length + 1 > max) break;
    linhas.unshift(linha);
    usado += linha.length + 1;
  }
  if (!linhas.length) return `Monte um rascunho de proposta ${quem}`.trim().slice(0, max);
  return [cabeca, ...linhas].join('\n');
}

export interface EmpresaLite {
  id: string;
  name: string;
  domain?: string | null;
  cnpj?: string | null;
}

/** Empresas do STI-hub que casam com o contato: domínio do e-mail ou nome igual (normalizado). */
export function candidatosEmpresa(cw: Pick<CwContact, 'email' | 'companyName'>, empresas: EmpresaLite[]): EmpresaLite[] {
  const dom = dominioCorporativo(cw.email);
  const nome = normalizarNome(cw.companyName);
  const vistos = new Set<string>();
  const out: EmpresaLite[] = [];
  for (const e of empresas) {
    if (!e || !e.id || vistos.has(e.id)) continue;
    const porDominio = !!dom && dominioDoSite(e.domain) === dom;
    const porNome = !!nome && normalizarNome(e.name) === nome;
    if (porDominio || porNome) {
      vistos.add(e.id);
      out.push(e);
    }
  }
  return out;
}

/** Sugestão de empresa nova (quando nenhuma casa): nome do Chatwoot ou o domínio do e-mail. */
export function sugestaoEmpresaNova(cw: Pick<CwContact, 'email' | 'companyName'>): { nome: string; dominio: string } | null {
  const dominio = dominioCorporativo(cw.email);
  const nome = String(cw.companyName || '').trim() || (dominio ? dominio.split('.')[0].replace(/^./, (c) => c.toUpperCase()) : '');
  if (!nome) return null;
  return { nome: nome.slice(0, 200), dominio };
}

/** CNPJ com dígitos verificadores certos (Mod-11); rejeita sequências repetidas. */
export function cnpjValido(v: unknown): boolean {
  const d = soDigitos(v);
  if (d.length !== 14 || /^(\d)\1{13}$/.test(d)) return false;
  const dv = (base: string) => {
    let soma = 0;
    let peso = base.length - 7;
    for (const c of base) {
      soma += Number(c) * peso;
      peso = peso === 2 ? 9 : peso - 1;
    }
    const r = soma % 11;
    return r < 2 ? 0 : 11 - r;
  };
  return dv(d.slice(0, 12)) === Number(d[12]) && dv(d.slice(0, 13)) === Number(d[13]);
}

/** CNPJs válidos num texto (com ou sem pontuação), na ordem em que aparecem, sem repetir. */
export function cnpjsNoTexto(texto: unknown): string[] {
  const out: string[] = [];
  const re = /(?<!\d)(\d{2}[.\s]?\d{3}[.\s]?\d{3}[\/\s]?\d{4}[-\s]?\d{2})(?!\d)/g;
  for (const m of String(texto ?? '').matchAll(re)) {
    const d = soDigitos(m[1]);
    if (cnpjValido(d) && !out.includes(d)) out.push(d);
  }
  return out;
}

/**
 * CNPJ do cliente para buscar a empresa sozinho (18/12): primeiro o atributo do contato no
 * Chatwoot; depois as mensagens do CLIENTE (recebidas, não privadas), da mais nova para a mais
 * antiga. Mensagens do agente ficam de fora (podem trazer o CNPJ da própria Seta).
 */
export function cnpjDaConversa(cw: Pick<CwContact, 'documento'> | null, mensagens: CwMessage[]): { cnpj: string; origem: 'contato' | 'mensagem' } | null {
  const doContato = cnpjsNoTexto(cw?.documento || '')[0];
  if (doContato) return { cnpj: doContato, origem: 'contato' };
  const recebidas = mensagens.filter((m) => m.messageType === 0 && !m.privada).sort((a, b) => b.createdAt - a.createdAt);
  for (const m of recebidas) {
    const achado = cnpjsNoTexto(m.content)[0];
    if (achado) return { cnpj: achado, origem: 'mensagem' };
  }
  return null;
}

/** Mensagem pública na conversa: só o link do cliente (sem token na timeline). */
export function mensagemLinkProposta(p: { code?: string; title?: string }, url: string, contato?: string): string {
  const saud = contato ? `Olá, ${contato.split(/\s+/)[0]}!` : 'Olá!';
  const nome = [p.code ? `nº ${p.code}` : '', p.title ? `(${p.title})` : ''].filter(Boolean).join(' ');
  return `${saud} Segue a proposta${nome ? ` ${nome}` : ''} da Seta Telecom:\n${url}\n\nPelo link você pode ver todos os detalhes e dar o aceite. Qualquer dúvida, é só responder aqui.`;
}

/** Conversa do evento appContext do Chatwoot (Dashboard App; data chega como string JSON). */
export function conversaDoAppContext(data: unknown): number | null {
  let obj: any = data;
  if (typeof data === 'string') {
    try {
      obj = JSON.parse(data);
    } catch {
      return null;
    }
  }
  if (!obj || obj.event !== 'appContext') return null;
  const id = Number(obj.data?.conversation?.id);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

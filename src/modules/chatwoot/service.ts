// ============================================================================
// STI-hub — Integração Chatwoot (etapa 1): casos de uso do painel da conversa.
//
//   contexto       lê a conversa no Chatwoot, acha (ou cria) o contato no STI-hub, liga à
//                  empresa que já existe, lista as propostas e monta o pedido para a IA.
//   vincular       liga o contato a uma empresa existente escolhida pelo vendedor.
//   buscar_empresa busca a empresa por CNPJ ou nome para o vendedor escolher (18/12). CNPJ que
//                  não existe no STI-hub volta com a sugestão da Receita para criar.
//   criar_empresa  cria a empresa sugerida e liga o contato (só depois do "Confirmar").
//   enviar         gera o link do cliente da proposta e posta na conversa do Chatwoot.
//
// Toda leitura/gravação no STI-hub passa pelo mesmo roteador da tela, com a sessão do
// vendedor: carteira, alçada e auditoria continuam as de sempre. O Chatwoot só é lido com o
// token do servidor depois de conferir que o usuário é agente da conta do Chatwoot.
// ============================================================================
import { ChatwootError, type ChatwootClient, type CwContact } from './client';
import {
  candidatosEmpresa,
  cnpjDaConversa,
  contatoCasa,
  chaveTelefone,
  mensagemLinkProposta,
  pedidoRascunhoIa,
  separarNome,
  sugestaoEmpresaNova,
  type EmpresaLite,
} from './core';
import { validateCnpj } from '../data-health/validators';
import { getCompanyBase } from '../crm-base/company-base';

export type ApiCall = (req: { method: 'GET' | 'POST' | 'PATCH'; path: string; body?: unknown }) => Promise<{ status: number; body: any }>;

export interface ChatwootUser {
  uid: string;
  email: string;
  name: string;
  moduleAccess: { crm: boolean; erp: boolean };
}

export interface ChatwootDeps {
  cw: ChatwootClient;
  api: ApiCall;
  user: ChatwootUser;
  /** E-mail do usuário é agente da conta do Chatwoot (com cache). */
  isAgent(email: string): Promise<boolean>;
  /**
   * Empresa com esse CNPJ (14 dígitos) em TODA a base, fora da carteira também. Só para não
   * criar duplicata: o nome não volta ao vendedor quando ele não enxerga a empresa.
   */
  empresaPorCnpj?(digitos: string): Promise<{ id: string } | null>;
}

export interface Resp {
  status: number;
  body: Record<string, unknown>;
}

/**
 * POST do painel só da própria origem. Atrás do proxy do Cloud Run a URL da requisição traz o
 * host interno, então vale também a origem pública do STI-hub (STI_HUB_PUBLIC_ORIGIN).
 */
export function origemPermitida(origin: string | null, origemDaRequisicao: string, env: Record<string, string | undefined> = process.env): boolean {
  if (!origin) return false;
  const permitidas = new Set<string>([origemDaRequisicao]);
  try {
    const pub = String(env.STI_HUB_PUBLIC_ORIGIN || '').trim();
    if (pub) permitidas.add(new URL(pub).origin);
  } catch {
    /* env inválido: só a origem da requisição */
  }
  return permitidas.has(origin);
}

const err = (status: number, code: string, error: string): Resp => ({ status, body: { error, code } });
const ok = (status: number, r: { status: number }) => r.status >= 200 && r.status < 300;
const idOk = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9_.:-]{1,120}$/.test(v);

export function conversaIdValido(v: unknown): number | null {
  const n = typeof v === 'number' ? v : /^\d{1,12}$/.test(String(v ?? '')) ? Number(v) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

async function exigirAgente(deps: ChatwootDeps): Promise<Resp | null> {
  const email = String(deps.user.email || '').trim().toLowerCase();
  if (!email || !(await deps.isAgent(email))) {
    return err(403, 'CHATWOOT_NAO_AGENTE', 'Seu e-mail do STI-hub não é agente no Chatwoot. Peça ao administrador para incluir você na conta.');
  }
  return null;
}

function contatoDto(c: any) {
  if (!c) return null;
  return {
    id: String(c.id),
    nome: `${c.firstName || ''} ${c.lastName || ''}`.trim() || String(c.email || ''),
    email: String(c.email || ''),
    telefone: String(c.phone || ''),
    companyId: c.companyId ? String(c.companyId) : null,
  };
}

const empresaDto = (e: any): EmpresaLite | null => (e && e.id ? { id: String(e.id), name: String(e.name || ''), domain: e.domain ?? null, cnpj: e.cnpj ?? null } : null);
/** Com a base (principal = ligada ao ERP), para a busca mostrar a do ERP primeiro. */
const empresaBuscaDto = (e: any) => {
  const d = empresaDto(e);
  return d ? { ...d, base: getCompanyBase(e), cidade: e.city ? String(e.city) : null, uf: e.state ? String(e.state) : null } : null;
};

/** CNPJ válido (14 dígitos, Mod-11) => dígitos e formatado; senão null. */
function cnpjDoTermo(termo: string): { digitos: string; formatado: string } | null {
  const d = termo.replace(/\D+/g, '');
  if (d.length !== 14) return null;
  const v = validateCnpj(d);
  return v.isValid && v.digits ? { digitos: v.digits, formatado: v.formatted || d } : null;
}

function valorProposta(p: any): number | null {
  for (const k of ['totalContractValue', 'totalValue', 'grandTotal', 'total', 'tcv', 'totalAmount']) {
    const v = Number(p?.[k]);
    if (Number.isFinite(v) && v > 0) return v;
  }
  return null;
}

function propostaDto(p: any) {
  return {
    id: String(p.id),
    code: String(p.code || ''),
    title: String(p.title || '').slice(0, 200),
    status: String(p.status || ''),
    validUntil: p.validUntil ? String(p.validUntil) : null,
    valor: valorProposta(p),
    dealId: p.dealId ? String(p.dealId) : null,
  };
}

async function buscarContato(deps: ChatwootDeps, cw: CwContact): Promise<{ contato: any | null; via: 'email' | 'telefone' | null; ambiguos: any[] }> {
  const termos: string[] = [];
  if (cw.email) termos.push(cw.email);
  const k = chaveTelefone(cw.phone);
  if (k) termos.push(k);
  for (const termo of termos) {
    const r = await deps.api({ method: 'GET', path: `/api/contacts?search=${encodeURIComponent(termo)}&limit=50&offset=0` });
    if (!ok(r.status, r)) continue;
    const lista: any[] = Array.isArray(r.body?.data) ? r.body.data : [];
    const casados = lista.filter((c) => contatoCasa(cw, c));
    if (casados.length === 1) return { contato: casados[0], via: contatoCasa(cw, casados[0]), ambiguos: [] };
    if (casados.length > 1) return { contato: null, via: null, ambiguos: casados.slice(0, 10) };
  }
  return { contato: null, via: null, ambiguos: [] };
}

async function buscarEmpresas(deps: ChatwootDeps, cw: CwContact): Promise<EmpresaLite[]> {
  const termos = new Set<string>();
  const dom = cw.email.includes('@') ? cw.email.split('@')[1] : '';
  if (dom) termos.add(dom);
  if (cw.companyName) termos.add(cw.companyName);
  const todas: EmpresaLite[] = [];
  for (const termo of termos) {
    const r = await deps.api({ method: 'GET', path: `/api/companies?search=${encodeURIComponent(termo)}&limit=50&offset=0` });
    if (!ok(r.status, r)) continue;
    for (const e of Array.isArray(r.body?.data) ? r.body.data : []) {
      const d = empresaDto(e);
      if (d) todas.push(d);
    }
  }
  return candidatosEmpresa(cw, todas);
}

async function lerEmpresa(deps: ChatwootDeps, id: string): Promise<EmpresaLite | null> {
  const r = await deps.api({ method: 'GET', path: `/api/companies/${encodeURIComponent(id)}` });
  if (!ok(r.status, r)) return null;
  return empresaDto(r.body?.data ?? r.body);
}

async function listarPropostas(deps: ChatwootDeps, companyId: string) {
  if (!deps.user.moduleAccess.erp) return [];
  const qs = new URLSearchParams({ companyId, limit: '20', offset: '0', status: 'TODOS', type: 'TODOS' });
  const r = await deps.api({ method: 'GET', path: `/api/erp/proposals?${qs.toString()}` });
  if (!ok(r.status, r)) return [];
  const lista: any[] = Array.isArray(r.body?.data) ? r.body.data : [];
  return lista.filter((p) => !p.companyId || String(p.companyId) === companyId).slice(0, 20).map(propostaDto);
}

async function nota(deps: ChatwootDeps, n: { title: string; body: string; contactId?: string | null; companyId?: string | null; dealId?: string | null }) {
  if (!n.contactId && !n.companyId && !n.dealId) return;
  await deps
    .api({ method: 'POST', path: '/api/timeline', body: { type: 'NOTE', title: n.title, body: n.body, contactId: n.contactId ?? null, companyId: n.companyId ?? null, dealId: n.dealId ?? null, metadata: { origem: 'chatwoot' } } })
    .catch(() => null);
}

async function lerConversa(deps: ChatwootDeps, conversationId: number) {
  const conv = await deps.cw.getConversation(conversationId);
  let contato = conv.contact;
  if (contato && (!contato.email || !contato.phone)) {
    contato = await deps.cw.getContact(contato.id).catch(() => contato);
  }
  return { conv, contato };
}

function erroChatwoot(e: unknown): Resp {
  if (e instanceof ChatwootError) return err(e.status, e.code, e.message);
  return err(500, 'ERRO_INTERNO', 'Erro interno.');
}

export async function contexto(conversationIdRaw: unknown, deps: ChatwootDeps): Promise<Resp> {
  const conversationId = conversaIdValido(conversationIdRaw);
  if (!conversationId) return err(400, 'ENTRADA_INVALIDA', 'Conversa inválida.');
  if (!deps.user.moduleAccess.crm) return err(403, 'MODULO_CRM', 'Seu usuário não tem acesso ao CRM.');
  const negado = await exigirAgente(deps);
  if (negado) return negado;

  let conv, cw: CwContact | null, mensagens;
  try {
    const lido = await lerConversa(deps, conversationId);
    conv = lido.conv;
    cw = lido.contato;
    mensagens = await deps.cw.listMessages(conversationId);
  } catch (e) {
    return erroChatwoot(e);
  }

  const avisos: string[] = [];
  let contato: any = null;
  let criado = false;
  let ambiguos: any[] = [];
  let empresa: EmpresaLite | null = null;
  let candidatos: EmpresaLite[] = [];
  let sugestao: { nome: string; dominio: string } | null = null;
  let buscaAutomatica: ResultadoBuscaEmpresa | null = null;

  if (cw && (cw.email || chaveTelefone(cw.phone))) {
    const achado = await buscarContato(deps, cw);
    contato = achado.contato;
    ambiguos = achado.ambiguos;
    if (!contato && !ambiguos.length) {
      // Pedido do Marcéllo (16/12): contato que não existe entra sozinho.
      const nome = separarNome(cw.name || cw.email || cw.phone);
      const r = await deps.api({
        method: 'POST',
        path: '/api/contacts',
        body: { firstName: nome.firstName || 'Contato', lastName: nome.lastName, email: cw.email || undefined, phone: cw.phone || undefined },
      });
      if (r.status === 201 && r.body?.data?.id) {
        contato = r.body.data;
        criado = true;
        await nota(deps, { title: 'Contato criado pelo Chatwoot', body: `Criado a partir da conversa #${conversationId} do Chatwoot.`, contactId: String(contato.id) });
      } else {
        avisos.push(String(r.body?.error || 'Não consegui criar o contato no STI-hub.'));
      }
    }
  } else {
    avisos.push('O contato do Chatwoot não tem e-mail nem telefone, então não dá para achar no STI-hub.');
  }

  if (contato?.companyId) {
    empresa = await lerEmpresa(deps, String(contato.companyId));
  } else if (contato && cw) {
    candidatos = await buscarEmpresas(deps, cw);
    if (criado && candidatos.length === 1) {
      // Empresa já existe: liga sozinho (só no contato que acabou de nascer).
      const r = await deps.api({ method: 'PATCH', path: `/api/contacts/${encodeURIComponent(String(contato.id))}`, body: { companyId: candidatos[0].id } });
      if (ok(r.status, r)) {
        empresa = candidatos[0];
        contato = { ...contato, companyId: empresa.id };
        candidatos = [];
      }
    }
    // Pedido do Marcéllo (18/12): CNPJ no contato ou nas mensagens do cliente já busca sozinho.
    // Nada é gravado aqui: vincular ou criar continua pedindo o "Confirmar".
    const achado = !empresa ? cnpjDaConversa(cw, mensagens) : null;
    const cnpj = achado ? cnpjDoTermo(achado.cnpj) : null;
    if (achado && cnpj) {
      const out = await resolverBuscaEmpresa(cnpj.formatado, cnpj, deps).catch(() => null);
      if (out && !ehResp(out)) {
        buscaAutomatica = { ...out, origem: achado.origem };
        const dominio = sugestaoEmpresaNova(cw)?.dominio || '';
        if (buscaAutomatica.sugestao && dominio) buscaAutomatica.sugestao.dominio = dominio;
        // Uma caixa só: o resultado pelo CNPJ substitui as pistas por domínio/nome.
        candidatos = [];
      }
    }
    if (!empresa && !candidatos.length && !buscaAutomatica) sugestao = sugestaoEmpresaNova(cw);
  }

  const propostas = empresa ? await listarPropostas(deps, empresa.id) : [];
  const nomeContato = contato ? contatoDto(contato)?.nome : cw?.name;
  return {
    status: 200,
    body: {
      data: {
        conversa: { id: conversationId, status: conv.status },
        chatwoot: cw ? { id: cw.id, nome: cw.name, email: cw.email, telefone: cw.phone, empresa: cw.companyName } : null,
        contato: contatoDto(contato),
        contatoCriado: criado,
        contatosAmbiguos: ambiguos.map(contatoDto),
        empresa,
        empresasCandidatas: candidatos,
        empresaSugerida: sugestao,
        buscaAutomatica,
        propostas,
        pedidoIa: pedidoRascunhoIa({ empresa: empresa?.name || cw?.companyName || '', contato: nomeContato || '', mensagens }),
        avisos,
      },
    },
  };
}

export async function vincularEmpresa(body: any, deps: ChatwootDeps): Promise<Resp> {
  if (!idOk(body?.contactId) || !idOk(body?.companyId)) return err(400, 'ENTRADA_INVALIDA', 'Informe o contato e a empresa.');
  const negado = await exigirAgente(deps);
  if (negado) return negado;
  const r = await deps.api({ method: 'PATCH', path: `/api/contacts/${encodeURIComponent(body.contactId)}`, body: { companyId: body.companyId } });
  if (!ok(r.status, r)) return { status: r.status, body: { error: r.body?.error || 'Não consegui vincular a empresa.', code: r.body?.code || 'VINCULO_FALHOU' } };
  await nota(deps, { title: 'Empresa vinculada pelo Chatwoot', body: `Contato vinculado à empresa a partir do painel do Chatwoot por ${deps.user.name || deps.user.email}.`, companyId: body.companyId, contactId: body.contactId });
  return { status: 200, body: { data: { contactId: body.contactId, companyId: body.companyId } } };
}

export interface ResultadoBuscaEmpresa {
  termo: string;
  cnpj: string | null;
  empresas: Array<NonNullable<ReturnType<typeof empresaBuscaDto>>>;
  sugestao: { nome: string; razaoSocial: string; cnpj: string; cidade: string; uf: string; situacao: string; dominio?: string } | null;
  foraDaCarteira: boolean;
  aviso: string;
  /** Busca feita sozinha pelo CNPJ achado na conversa (18/12). */
  origem?: 'contato' | 'mensagem';
}

/** Busca já validada (termo ok, agente conferido). CNPJ inexistente volta com a Receita. */
async function resolverBuscaEmpresa(termo: string, cnpj: { digitos: string; formatado: string } | null, deps: ChatwootDeps): Promise<Resp | ResultadoBuscaEmpresa> {
  const busca = cnpj ? cnpj.digitos : termo;
  const r = await deps.api({ method: 'GET', path: `/api/companies?search=${encodeURIComponent(busca)}&limit=20&offset=0` });
  if (!ok(r.status, r)) return { status: r.status, body: { error: r.body?.error || 'Não consegui buscar as empresas.', code: r.body?.code || 'BUSCA_FALHOU' } };
  let empresas = (Array.isArray(r.body?.data) ? r.body.data : []).map(empresaBuscaDto).filter(Boolean) as ResultadoBuscaEmpresa['empresas'];
  if (cnpj) empresas = empresas.filter((e) => String(e.cnpj || '').replace(/\D+/g, '') === cnpj.digitos);
  // Regra da base (15/12): a empresa ligada ao ERP vem primeiro.
  empresas.sort((a, b) => (a.base === b.base ? 0 : a.base === 'PRINCIPAL' ? -1 : 1));
  empresas = empresas.slice(0, 10);

  let sugestao: ResultadoBuscaEmpresa['sugestao'] = null;
  let foraDaCarteira = false;
  let aviso = '';
  if (cnpj && !empresas.length) {
    const existente = deps.empresaPorCnpj ? await deps.empresaPorCnpj(cnpj.digitos).catch(() => null) : null;
    if (existente) {
      foraDaCarteira = true;
    } else {
      const rf = await deps.api({ method: 'GET', path: `/api/cnpj/lookup?cnpj=${cnpj.digitos}` });
      const d = ok(rf.status, rf) ? rf.body?.data : null;
      const razao = String(d?.razaoSocial || '').trim();
      const fantasia = String(d?.nomeFantasia || '').trim();
      sugestao = {
        nome: (fantasia || razao).slice(0, 200),
        razaoSocial: razao.slice(0, 200),
        cnpj: cnpj.formatado,
        cidade: String(d?.cidade || '').slice(0, 100),
        uf: String(d?.uf || '').slice(0, 2).toUpperCase(),
        situacao: String(d?.situacaoCadastral || ''),
      };
      if (!d) aviso = 'Não consegui consultar a Receita agora. Informe o nome da empresa para criar.';
    }
  }
  return { termo, cnpj: cnpj?.formatado || null, empresas, sugestao, foraDaCarteira, aviso };
}

const ehResp = (v: Resp | ResultadoBuscaEmpresa): v is Resp => typeof (v as Resp).status === 'number';

export async function buscarEmpresa(termoRaw: unknown, deps: ChatwootDeps): Promise<Resp> {
  const termo = String(termoRaw ?? '').trim().slice(0, 100);
  const digitos = termo.replace(/\D+/g, '');
  const pareceCnpj = digitos.length >= 11 && digitos.length / Math.max(1, termo.replace(/\s+/g, '').length) > 0.7;
  const cnpj = cnpjDoTermo(termo);
  if (pareceCnpj && !cnpj) return err(400, 'CNPJ_INVALIDO', 'CNPJ inválido. Confira os 14 dígitos.');
  if (!cnpj && termo.length < 3) return err(400, 'ENTRADA_INVALIDA', 'Digite o CNPJ ou pelo menos 3 letras do nome.');
  if (!deps.user.moduleAccess.crm) return err(403, 'MODULO_CRM', 'Seu usuário não tem acesso ao CRM.');
  const negado = await exigirAgente(deps);
  if (negado) return negado;
  const out = await resolverBuscaEmpresa(termo, cnpj, deps);
  return ehResp(out) ? out : { status: 200, body: { data: out } };
}

export async function criarEmpresa(body: any, deps: ChatwootDeps): Promise<Resp> {
  const nome = typeof body?.nome === 'string' ? body.nome.trim().slice(0, 200) : '';
  const dominio = typeof body?.dominio === 'string' ? body.dominio.trim().toLowerCase().slice(0, 200) : '';
  const cnpjRaw = typeof body?.cnpj === 'string' ? body.cnpj.trim() : '';
  const cidade = typeof body?.cidade === 'string' ? body.cidade.trim().slice(0, 100) : '';
  const uf = typeof body?.uf === 'string' && /^[A-Za-z]{2}$/.test(body.uf.trim()) ? body.uf.trim().toUpperCase() : '';
  if (!idOk(body?.contactId) || !nome) return err(400, 'ENTRADA_INVALIDA', 'Informe o contato e o nome da empresa.');
  if (dominio && !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(dominio)) return err(400, 'ENTRADA_INVALIDA', 'Domínio inválido.');
  const cnpj = cnpjRaw ? cnpjDoTermo(cnpjRaw) : null;
  if (cnpjRaw && !cnpj) return err(400, 'CNPJ_INVALIDO', 'CNPJ inválido. Confira os 14 dígitos.');
  if (body?.confirmado !== true) return err(428, 'CONFIRMACAO_NECESSARIA', 'Confirme a criação da empresa.');
  const negado = await exigirAgente(deps);
  if (negado) return negado;
  if (cnpj && deps.empresaPorCnpj && (await deps.empresaPorCnpj(cnpj.digitos).catch(() => null))) {
    return err(409, 'EMPRESA_JA_EXISTE', 'Já existe uma empresa com esse CNPJ no STI-hub. Busque pelo CNPJ e vincule a que existe.');
  }
  const nova: Record<string, unknown> = { name: nome, domain: dominio || null };
  if (cnpj) nova.cnpj = cnpj.formatado;
  if (cidade) nova.city = cidade;
  if (uf) nova.state = uf;
  const c = await deps.api({ method: 'POST', path: '/api/companies', body: nova });
  if (c.status !== 201 || !c.body?.data?.id) return { status: c.status || 500, body: { error: c.body?.error || 'Não consegui criar a empresa.', code: 'EMPRESA_FALHOU' } };
  const companyId = String(c.body.data.id);
  const v = await deps.api({ method: 'PATCH', path: `/api/contacts/${encodeURIComponent(body.contactId)}`, body: { companyId } });
  if (!ok(v.status, v)) return { status: v.status, body: { error: 'A empresa foi criada, mas não consegui vincular o contato.', code: 'VINCULO_FALHOU', data: { companyId } } };
  await nota(deps, { title: 'Empresa criada pelo Chatwoot', body: `Criada e vinculada ao contato a partir do painel do Chatwoot por ${deps.user.name || deps.user.email}.`, companyId, contactId: body.contactId });
  return { status: 201, body: { data: { companyId, contactId: body.contactId, empresa: empresaDto(c.body.data) } } };
}

export async function enviarProposta(body: any, deps: ChatwootDeps): Promise<Resp> {
  const conversationId = conversaIdValido(body?.conversationId);
  if (!conversationId || !idOk(body?.proposalId)) return err(400, 'ENTRADA_INVALIDA', 'Informe a conversa e a proposta.');
  if (!deps.user.moduleAccess.erp) return err(403, 'MODULO_ERP', 'Seu usuário não tem acesso às propostas.');
  const negado = await exigirAgente(deps);
  if (negado) return negado;

  const p = await deps.api({ method: 'GET', path: `/api/erp/proposals/${encodeURIComponent(body.proposalId)}` });
  if (!ok(p.status, p)) return { status: p.status === 404 ? 404 : p.status, body: { error: p.body?.error || 'Proposta não encontrada.', code: 'PROPOSTA' } };
  const prop = p.body?.data ?? p.body;

  // Mesmas regras do botão "Link do cliente" da tela (alçada, carteira, validade, RASCUNHO -> ENVIADA).
  const link = await deps.api({ method: 'POST', path: `/api/erp/proposals/${encodeURIComponent(String(prop.id))}/public-link`, body: {} });
  if (!ok(link.status, link)) return { status: link.status, body: { error: link.body?.error || 'Não consegui gerar o link do cliente.', code: link.body?.code || 'LINK_FALHOU' } };
  const url = String(link.body?.data?.shortUrl || link.body?.data?.url || '');
  if (!/^https:\/\//.test(url) && process.env.NODE_ENV === 'production') return err(502, 'LINK_FALHOU', 'O link gerado não é https.');

  let conv;
  try {
    conv = await lerConversa(deps, conversationId);
  } catch (e) {
    return erroChatwoot(e);
  }
  const texto = mensagemLinkProposta({ code: prop.code, title: prop.title }, url, conv.contato?.name || prop.contactName || '');
  let enviada;
  try {
    enviada = await deps.cw.sendMessage(conversationId, texto);
  } catch (e) {
    return erroChatwoot(e);
  }
  await nota(deps, {
    title: `Proposta ${prop.code || ''} enviada pelo Chatwoot`.replace(/\s+/g, ' '),
    body: `Link do cliente enviado na conversa #${conversationId} do Chatwoot por ${deps.user.name || deps.user.email}.`,
    dealId: prop.dealId || null,
    companyId: prop.companyId || null,
    contactId: prop.contactId || null,
  });
  return {
    status: 200,
    body: { data: { mensagemId: enviada.id, proposalId: String(prop.id), proposalStatus: link.body?.data?.proposalStatus || prop.status, expiresAt: link.body?.data?.expiresAt || null } },
  };
}

// ============================================================================
// STI-hub — Chat interno: regras da API /api/chat-interno/* (independente do Next, testável).
//   GET    diretorio                      -> colegas ativos (id, nome, setor, cargo)
//   GET    resumo                         -> { naoLidas } (contador do botão no cabeçalho)
//   GET    conversas                      -> minhas conversas com não lidas e última mensagem
//   POST   conversas { com }              -> abre/reaproveita conversa direta
//   POST   conversas { titulo, participantes[] } -> cria grupo
//   GET    conversas/:id/mensagens?depois=&antes=
//   POST   conversas/:id/mensagens { texto }
//   POST   conversas/:id/anexos?nome=&tipo= (corpo = bytes do arquivo, até 10 MB) -> anexo
//   GET    conversas/:id/anexos/:anexoId -> arquivo (imagem na conversa; o resto baixa)
//   POST   conversas/:id/lida { ate }
//   POST   conversas/:id/sair             -> sai do grupo
//   PATCH  conversas/:id { titulo }       -> renomeia o grupo
//   POST   conversas/:id/participantes { participantes[] } -> adiciona pessoas ao grupo
// Nomes de participantes e do autor vêm do cadastro de usuários, nunca do navegador.
// ============================================================================
import { LIMITES_CHAT, limparTexto, limparTitulo, type AnexoChat, type ChatStore, type PessoaChat } from './store';

export interface UsuarioChat {
  uid: string;
  name: string;
}

export interface ColegaChat {
  id: string;
  nome: string;
  setor: string;
  cargo: string;
}

export type ChatApiReq = { method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'; segs: string[]; query: URLSearchParams; body?: unknown; bin?: Uint8Array };
/** arquivo: resposta binária (download de anexo); a rota devolve os bytes em vez do JSON. */
export type ChatApiRes = { status: number; body: Record<string, unknown>; arquivo?: AnexoChat & { dados: Uint8Array } };

const erro = (status: number, code: string, error: string): ChatApiRes => ({ status, body: { error, code } });
const ok = (data: unknown, status = 200): ChatApiRes => ({ status, body: { data } });

const ID_RE = /^[A-Za-z0-9_.:@-]{1,120}$/;

export async function handleChatApi(req: ChatApiReq, user: UsuarioChat, store: ChatStore, diretorio: () => Promise<ColegaChat[]>): Promise<ChatApiRes> {
  const [recurso, id, sub] = req.segs;
  const body = (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>;

  // Cadastro de colegas só quando a operação precisa de nomes (abrir conversa ficou mais rápido).
  let colegasCache: ColegaChat[] | null = null;
  const colegasDir = async () => (colegasCache ??= await diretorio());
  const quemSouEu = async (): Promise<PessoaChat> => {
    const eu = (await colegasDir()).find((c) => c.id === user.uid);
    return { uid: user.uid, nome: eu?.nome || user.name || 'Usuário' };
  };
  const pessoa = async (uid: string): Promise<PessoaChat | null> => {
    const c = (await colegasDir()).find((x) => x.id === uid);
    return c ? { uid: c.id, nome: c.nome } : null;
  };

  if (recurso === 'diretorio' && req.method === 'GET') {
    return ok((await colegasDir()).filter((c) => c.id !== user.uid));
  }

  if (recurso === 'resumo' && req.method === 'GET') {
    return ok({ naoLidas: await store.totalNaoLidas(user.uid), uid: user.uid });
  }

  if (recurso !== 'conversas') return erro(404, 'NAO_ENCONTRADO', 'Recurso não encontrado.');

  if (!id) {
    if (req.method === 'GET') return ok(await store.listarConversas(user.uid));
    if (req.method !== 'POST') return erro(405, 'METODO', 'Método não permitido.');
    if (typeof body.com === 'string') {
      if (body.com === user.uid) return erro(400, 'ENTRADA_INVALIDA', 'Escolha outra pessoa.');
      const outro = await pessoa(body.com);
      if (!outro) return erro(404, 'USUARIO', 'Usuário não encontrado ou inativo.');
      return ok(await store.abrirDireta((await quemSouEu()), outro), 201);
    }
    const ids = Array.isArray(body.participantes) ? [...new Set(body.participantes.map(String))].filter((x) => x !== user.uid) : [];
    if (ids.length === 0) return erro(400, 'ENTRADA_INVALIDA', 'Escolha ao menos uma pessoa.');
    if (ids.length + 1 > LIMITES_CHAT.maxParticipantes) return erro(400, 'ENTRADA_INVALIDA', `Um grupo tem no máximo ${LIMITES_CHAT.maxParticipantes} pessoas.`);
    const outros = (await Promise.all(ids.map(pessoa)));
    if (outros.some((o) => !o)) return erro(404, 'USUARIO', 'Algum usuário não foi encontrado ou está inativo.');
    if (body.tipo !== 'grupo' && outros.length === 1 && !String(body.titulo || '').trim()) return ok(await store.abrirDireta((await quemSouEu()), outros[0]!), 201);
    const titulo = String(body.titulo || '').trim() || [(await quemSouEu()), ...(outros as PessoaChat[])].map((p) => p.nome.split(' ')[0]).join(', ');
    return ok(await store.criarGrupo((await quemSouEu()), titulo, outros as PessoaChat[]), 201);
  }

  if (!ID_RE.test(id)) return erro(400, 'ENTRADA_INVALIDA', 'Conversa inválida.');

  if (!sub && req.method === 'GET') {
    const c = await store.obterConversa(user.uid, id);
    return c ? ok(c) : erro(404, 'NAO_ENCONTRADO', 'Conversa não encontrada.');
  }

  if (sub === 'mensagens') {
    if (req.method === 'GET') {
      const num = (k: string) => {
        const v = Number(req.query.get(k));
        return Number.isFinite(v) && v > 0 ? Math.floor(v) : undefined;
      };
      const r = await store.listarMensagens(user.uid, id, { depois: num('depois'), antes: num('antes'), limite: num('limite') });
      return r ? { status: 200, body: { data: r.mensagens, leituras: r.leituras } } : erro(404, 'NAO_ENCONTRADO', 'Conversa não encontrada.');
    }
    if (req.method === 'POST') {
      const bruto = String(body.texto ?? '');
      if (bruto.length > LIMITES_CHAT.maxTexto) return erro(400, 'TEXTO_LONGO', `A mensagem passa de ${LIMITES_CHAT.maxTexto} caracteres.`);
      const anexoId = typeof body.anexoId === 'string' && ID_RE.test(body.anexoId) ? body.anexoId : null;
      if (!limparTexto(bruto) && !anexoId) return erro(400, 'ENTRADA_INVALIDA', 'Mensagem vazia.');
      const m = await store.enviarMensagem(await quemSouEu(), id, bruto, anexoId);
      if (m === 'ANEXO_INVALIDO') return erro(400, 'ANEXO_INVALIDO', 'O anexo não está mais disponível. Anexe de novo.');
      return m ? ok(m, 201) : erro(404, 'NAO_ENCONTRADO', 'Conversa não encontrada.');
    }
    return erro(405, 'METODO', 'Método não permitido.');
  }

  if (sub === 'anexos' && req.method === 'POST') {
    const dados = req.bin;
    if (!dados || dados.byteLength === 0) return erro(400, 'ENTRADA_INVALIDA', 'Arquivo vazio.');
    if (dados.byteLength > LIMITES_CHAT.maxBytesAnexo) return erro(413, 'ARQUIVO_GRANDE', 'O arquivo passa de 10 MB.');
    const a = await store.salvarAnexo(await quemSouEu(), id, { nome: req.query.get('nome') || 'arquivo', tipo: req.query.get('tipo') || '', dados });
    return a ? ok(a, 201) : erro(404, 'NAO_ENCONTRADO', 'Conversa não encontrada.');
  }

  if (sub === 'anexos' && req.method === 'GET' && req.segs[3]) {
    if (!ID_RE.test(req.segs[3])) return erro(400, 'ENTRADA_INVALIDA', 'Anexo inválido.');
    const a = await store.obterAnexo(user.uid, id, req.segs[3]);
    return a ? { status: 200, body: {}, arquivo: { ...a.anexo, dados: a.dados } } : erro(404, 'NAO_ENCONTRADO', 'Anexo não encontrado.');
  }

  if (sub === 'lida' && req.method === 'POST') {
    const ate = Number(body.ate);
    if (!Number.isFinite(ate) || ate < 0) return erro(400, 'ENTRADA_INVALIDA', 'Informe até qual mensagem foi lida.');
    return (await store.marcarLida(user.uid, id, ate)) ? ok({ ok: true }) : erro(404, 'NAO_ENCONTRADO', 'Conversa não encontrada.');
  }

  if (!sub && req.method === 'PATCH') {
    if (!limparTitulo(body.titulo)) return erro(400, 'ENTRADA_INVALIDA', 'Dê um nome ao grupo.');
    const c = await store.renomearGrupo(user.uid, id, String(body.titulo));
    return c ? ok(c) : erro(404, 'NAO_ENCONTRADO', 'Grupo não encontrado.');
  }

  if (sub === 'participantes' && req.method === 'POST') {
    const ids = Array.isArray(body.participantes) ? [...new Set(body.participantes.map(String))] : [];
    if (ids.length === 0) return erro(400, 'ENTRADA_INVALIDA', 'Escolha ao menos uma pessoa.');
    const novos = (await Promise.all(ids.map(pessoa)));
    if (novos.some((o) => !o)) return erro(404, 'USUARIO', 'Algum usuário não foi encontrado ou está inativo.');
    const atual = await store.obterConversa(user.uid, id);
    if (!atual || atual.tipo !== 'grupo') return erro(404, 'NAO_ENCONTRADO', 'Grupo não encontrado.');
    const ja = new Set(atual.participantes.map((p) => p.uid));
    const entrar = (novos as PessoaChat[]).filter((p) => !ja.has(p.uid));
    if (ja.size + entrar.length > LIMITES_CHAT.maxParticipantes) return erro(400, 'ENTRADA_INVALIDA', `Um grupo tem no máximo ${LIMITES_CHAT.maxParticipantes} pessoas.`);
    const c = await store.adicionarAoGrupo(user.uid, id, entrar);
    return c ? ok(c) : erro(404, 'NAO_ENCONTRADO', 'Grupo não encontrado.');
  }

  if (sub === 'sair' && req.method === 'POST') {
    return (await store.sairDoGrupo(user.uid, id)) ? ok({ ok: true }) : erro(404, 'NAO_ENCONTRADO', 'Grupo não encontrado.');
  }

  return erro(404, 'NAO_ENCONTRADO', 'Recurso não encontrado.');
}

/** Usuários do cadastro (rbac.users) => colegas ativos, só com o que o chat precisa mostrar. */
export function colegasDoCadastro(users: unknown): ColegaChat[] {
  if (!Array.isArray(users)) return [];
  return users
    .filter((u: any) => u && typeof u === 'object' && u.active !== false && typeof u.id === 'string' && u.id)
    .map((u: any) => ({ id: String(u.id), nome: String(u.name || u.email || 'Usuário').trim(), setor: String(u.department || ''), cargo: String(u.jobTitle || '') }))
    .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
}

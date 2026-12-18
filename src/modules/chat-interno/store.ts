// ============================================================================
// STI-hub — Chat interno da equipe (18/12/2026).
//
// Pedido do Marcéllo: "crie um chat interno no STI Hub do lado direito".
// Conversas diretas (1:1) e em grupo entre usuários do STI-hub, num painel à direita.
// Tabelas próprias (nada no crm_state_v1, para o chat não pesar nas outras telas):
//   chat_conversas, chat_participantes e chat_mensagens.
// Migrações aditivas, versionadas (chat_schema_migrations), sob advisory lock.
// Toda leitura e gravação é filtrada pela participação do usuário na conversa.
// Sem banco: MemoryChatStore (dev e testes).
// ============================================================================
import { randomBytes } from 'node:crypto';
import { getPostgresPool, isPostgresEnabled, type PgPoolLike, type PgQueryable } from '../../db/postgres';

export type TipoConversaChat = 'direta' | 'grupo';

export interface PessoaChat {
  uid: string;
  nome: string;
}

export interface MensagemChat {
  id: string;
  /** Ordem global crescente: serve de cursor para buscar só o que é novo. */
  seq: number;
  conversaId: string;
  autorUid: string;
  autorNome: string;
  texto: string;
  criadaEm: string;
  /** Arquivo ou imagem anexado (os bytes ficam em chat_anexos e só saem para quem participa). */
  anexo: AnexoChat | null;
}

export interface AnexoChat {
  id: string;
  nome: string;
  tipo: string;
  tamanho: number;
}

/** Até qual mensagem (seq) cada participante já leu: base do indicador de lida. */
export interface LeituraChat {
  uid: string;
  lidaAte: number;
}

export interface ConversaChat {
  id: string;
  tipo: TipoConversaChat;
  /** Grupo: nome dado na criação. Direta: vazio (a tela mostra o nome da outra pessoa). */
  titulo: string;
  participantes: PessoaChat[];
  ultimaMensagem: MensagemChat | null;
  naoLidas: number;
  atualizadaEm: string;
}

export const LIMITES_CHAT = {
  maxTexto: 4000,
  maxTitulo: 80,
  maxParticipantes: 50,
  maxConversasListadas: 200,
  maxMensagensPorPagina: 100,
  maxBytesAnexo: 10 * 1024 * 1024,
  maxNomeAnexo: 160,
} as const;

/** Tipos que o navegador pode mostrar na própria conversa. Qualquer outro arquivo só é baixado. */
export const TIPOS_IMAGEM_INLINE = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

export function limparNomeArquivo(nome: unknown): string {
  const n = String(nome ?? '')
    .split(/[\\/]/)
    .pop()!
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f"<>|:*?]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, LIMITES_CHAT.maxNomeAnexo);
  return n || 'arquivo';
}

export function limparTipoArquivo(tipo: unknown): string {
  const t = String(tipo ?? '').toLowerCase().split(';')[0].trim();
  return /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(t) ? t.slice(0, 100) : 'application/octet-stream';
}

export interface ChatStore {
  listarConversas(uid: string): Promise<ConversaChat[]>;
  /** Abre (ou reaproveita) a conversa direta entre os dois. */
  abrirDireta(eu: PessoaChat, outro: PessoaChat): Promise<ConversaChat>;
  criarGrupo(eu: PessoaChat, titulo: string, outros: PessoaChat[]): Promise<ConversaChat>;
  obterConversa(uid: string, id: string): Promise<ConversaChat | null>;
  /** null quando o usuário não participa da conversa. */
  /** Mensagens e até onde cada participante leu. null quando o usuário não participa da conversa. */
  listarMensagens(uid: string, conversaId: string, opts?: { depois?: number; antes?: number; limite?: number }): Promise<{ mensagens: MensagemChat[]; leituras: LeituraChat[] } | null>;
  /** Texto e/ou anexo já enviado por salvarAnexo (do mesmo autor, na mesma conversa, ainda sem mensagem). */
  /** null = conversa não encontrada; ANEXO_INVALIDO = anexo de outra conversa/pessoa ou já usado. */
  enviarMensagem(eu: PessoaChat, conversaId: string, texto: string, anexoId?: string | null): Promise<MensagemChat | null | 'ANEXO_INVALIDO'>;
  salvarAnexo(eu: PessoaChat, conversaId: string, arquivo: { nome: string; tipo: string; dados: Uint8Array }): Promise<AnexoChat | null>;
  obterAnexo(uid: string, conversaId: string, anexoId: string): Promise<{ anexo: AnexoChat; dados: Uint8Array } | null>;
  marcarLida(uid: string, conversaId: string, ateSeq: number): Promise<boolean>;
  totalNaoLidas(uid: string): Promise<number>;
  /** Sair de um grupo (conversa direta não tem saída: apenas some da lista se nunca teve mensagem). */
  sairDoGrupo(uid: string, conversaId: string): Promise<boolean>;
  /** Só quem participa do grupo pode renomear. null = não é grupo do usuário. */
  renomearGrupo(uid: string, conversaId: string, titulo: string): Promise<ConversaChat | null>;
  /** Só quem participa do grupo pode adicionar pessoas. null = não é grupo do usuário. */
  adicionarAoGrupo(uid: string, conversaId: string, pessoas: PessoaChat[]): Promise<ConversaChat | null>;
}

export const novoIdChat = (prefixo: string) => `${prefixo}-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
export const chaveDireta = (a: string, b: string) => [a, b].sort().join('|');

/** Texto da mensagem: sem caracteres de controle (exceto quebra de linha e tab), aparado e limitado. */
export function limparTexto(t: unknown): string {
  return String(t ?? '')
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim()
    .slice(0, LIMITES_CHAT.maxTexto);
}

export function limparTitulo(t: unknown): string {
  // eslint-disable-next-line no-control-regex
  return String(t ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, LIMITES_CHAT.maxTitulo);
}

const agoraIso = () => new Date().toISOString();

// ---------------------------------------------------------------------------
// Memória (dev e testes)
// ---------------------------------------------------------------------------
interface ConversaMem {
  id: string;
  tipo: TipoConversaChat;
  titulo: string;
  chave: string | null;
  participantes: Map<string, { nome: string; lidaAte: number }>;
  atualizadaEm: string;
}

export class MemoryChatStore implements ChatStore {
  conversas = new Map<string, ConversaMem>();
  mensagens: MensagemChat[] = [];
  anexos = new Map<string, { anexo: AnexoChat; conversaId: string; autorUid: string; dados: Uint8Array; usado: boolean }>();
  private seq = 0;

  private resumo(c: ConversaMem, uid: string): ConversaChat {
    const doChat = this.mensagens.filter((m) => m.conversaId === c.id);
    const lidaAte = c.participantes.get(uid)?.lidaAte ?? 0;
    return {
      id: c.id,
      tipo: c.tipo,
      titulo: c.titulo,
      participantes: [...c.participantes.entries()].map(([u, p]) => ({ uid: u, nome: p.nome })),
      ultimaMensagem: doChat.length ? { ...doChat[doChat.length - 1] } : null,
      naoLidas: doChat.filter((m) => m.seq > lidaAte && m.autorUid !== uid).length,
      atualizadaEm: c.atualizadaEm,
    };
  }

  private daPessoa(uid: string, id: string): ConversaMem | null {
    const c = this.conversas.get(id);
    return c && c.participantes.has(uid) ? c : null;
  }

  async listarConversas(uid: string) {
    return [...this.conversas.values()]
      .filter((c) => c.participantes.has(uid))
      .filter((c) => c.tipo === 'grupo' || this.mensagens.some((m) => m.conversaId === c.id))
      .sort((a, b) => b.atualizadaEm.localeCompare(a.atualizadaEm))
      .slice(0, LIMITES_CHAT.maxConversasListadas)
      .map((c) => this.resumo(c, uid));
  }

  async abrirDireta(eu: PessoaChat, outro: PessoaChat) {
    const chave = chaveDireta(eu.uid, outro.uid);
    let c = [...this.conversas.values()].find((x) => x.chave === chave);
    if (!c) {
      c = {
        id: novoIdChat('chat'),
        tipo: 'direta',
        titulo: '',
        chave,
        participantes: new Map([[eu.uid, { nome: eu.nome, lidaAte: 0 }], [outro.uid, { nome: outro.nome, lidaAte: 0 }]]),
        atualizadaEm: agoraIso(),
      };
      this.conversas.set(c.id, c);
    }
    return this.resumo(c, eu.uid);
  }

  async criarGrupo(eu: PessoaChat, titulo: string, outros: PessoaChat[]) {
    const c: ConversaMem = {
      id: novoIdChat('chat'),
      tipo: 'grupo',
      titulo: limparTitulo(titulo) || 'Grupo',
      chave: null,
      participantes: new Map([[eu.uid, { nome: eu.nome, lidaAte: 0 }], ...outros.filter((o) => o.uid !== eu.uid).map((o) => [o.uid, { nome: o.nome, lidaAte: 0 }] as const)]),
      atualizadaEm: agoraIso(),
    };
    this.conversas.set(c.id, c);
    return this.resumo(c, eu.uid);
  }

  async obterConversa(uid: string, id: string) {
    const c = this.daPessoa(uid, id);
    return c ? this.resumo(c, uid) : null;
  }

  async listarMensagens(uid: string, conversaId: string, opts: { depois?: number; antes?: number; limite?: number } = {}) {
    const c = this.daPessoa(uid, conversaId);
    if (!c) return null;
    const leituras = [...c.participantes.entries()].map(([u, p]) => ({ uid: u, lidaAte: p.lidaAte }));
    const limite = Math.max(1, Math.min(LIMITES_CHAT.maxMensagensPorPagina, opts.limite || 50));
    let lista = this.mensagens.filter((m) => m.conversaId === conversaId);
    if (opts.depois) return { mensagens: lista.filter((m) => m.seq > opts.depois!).slice(0, limite).map((m) => ({ ...m })), leituras };
    if (opts.antes) lista = lista.filter((m) => m.seq < opts.antes!);
    return { mensagens: lista.slice(-limite).map((m) => ({ ...m })), leituras };
  }

  async salvarAnexo(eu: PessoaChat, conversaId: string, arquivo: { nome: string; tipo: string; dados: Uint8Array }) {
    if (!this.daPessoa(eu.uid, conversaId) || !arquivo.dados.byteLength || arquivo.dados.byteLength > LIMITES_CHAT.maxBytesAnexo) return null;
    const anexo: AnexoChat = { id: novoIdChat('anx'), nome: limparNomeArquivo(arquivo.nome), tipo: limparTipoArquivo(arquivo.tipo), tamanho: arquivo.dados.byteLength };
    this.anexos.set(anexo.id, { anexo, conversaId, autorUid: eu.uid, dados: arquivo.dados, usado: false });
    return { ...anexo };
  }

  async obterAnexo(uid: string, conversaId: string, anexoId: string) {
    const a = this.anexos.get(anexoId);
    if (!a || a.conversaId !== conversaId || !this.daPessoa(uid, conversaId) || (!a.usado && a.autorUid !== uid)) return null;
    return { anexo: { ...a.anexo }, dados: a.dados };
  }

  async enviarMensagem(eu: PessoaChat, conversaId: string, texto: string, anexoId?: string | null) {
    const c = this.daPessoa(eu.uid, conversaId);
    if (!c) return null;
    const t = limparTexto(texto);
    let anexo: AnexoChat | null = null;
    if (anexoId) {
      const a = this.anexos.get(anexoId);
      if (!a || a.conversaId !== conversaId || a.autorUid !== eu.uid || a.usado) return 'ANEXO_INVALIDO';
      anexo = { ...a.anexo };
      a.usado = true;
    }
    if (!c || (!t && !anexo)) return null;
    const m: MensagemChat = { id: novoIdChat('msg'), seq: ++this.seq, conversaId, autorUid: eu.uid, autorNome: eu.nome, texto: t, criadaEm: agoraIso(), anexo };
    this.mensagens.push(m);
    c.atualizadaEm = m.criadaEm;
    const p = c.participantes.get(eu.uid)!;
    p.lidaAte = m.seq;
    return { ...m };
  }

  async marcarLida(uid: string, conversaId: string, ateSeq: number) {
    const c = this.daPessoa(uid, conversaId);
    if (!c) return false;
    const p = c.participantes.get(uid)!;
    p.lidaAte = Math.max(p.lidaAte, Math.floor(ateSeq) || 0);
    return true;
  }

  async totalNaoLidas(uid: string) {
    return (await this.listarConversas(uid)).reduce((s, c) => s + c.naoLidas, 0);
  }

  async sairDoGrupo(uid: string, conversaId: string) {
    const c = this.daPessoa(uid, conversaId);
    if (!c || c.tipo !== 'grupo') return false;
    c.participantes.delete(uid);
    return true;
  }

  async renomearGrupo(uid: string, conversaId: string, titulo: string) {
    const c = this.daPessoa(uid, conversaId);
    const t = limparTitulo(titulo);
    if (!c || c.tipo !== 'grupo' || !t) return null;
    c.titulo = t;
    return this.resumo(c, uid);
  }

  async adicionarAoGrupo(uid: string, conversaId: string, pessoas: PessoaChat[]) {
    const c = this.daPessoa(uid, conversaId);
    if (!c || c.tipo !== 'grupo') return null;
    // Quem entra agora começa com o histórico já lido.
    for (const p of pessoas) if (!c.participantes.has(p.uid)) c.participantes.set(p.uid, { nome: p.nome, lidaAte: this.seq });
    return this.resumo(c, uid);
  }
}

// ---------------------------------------------------------------------------
// PostgreSQL
// ---------------------------------------------------------------------------
const MIGRATION_LOCK_KEY = 794301120261218;

export const CHAT_MIGRATIONS: Array<{ id: string; description: string; sql: string }> = [
  {
    id: '2026-12-18-001-chat-interno',
    description: 'Chat interno da equipe: conversas, participantes e mensagens',
    sql: `
CREATE TABLE IF NOT EXISTS chat_conversas (
  id TEXT PRIMARY KEY,
  tipo TEXT NOT NULL CHECK (tipo IN ('direta', 'grupo')),
  titulo TEXT NOT NULL DEFAULT '',
  chave_direta TEXT UNIQUE,
  criada_por TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS chat_participantes (
  conversa_id TEXT NOT NULL REFERENCES chat_conversas(id) ON DELETE CASCADE,
  uid TEXT NOT NULL,
  nome TEXT NOT NULL DEFAULT '',
  lida_ate BIGINT NOT NULL DEFAULT 0,
  entrou_em TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (conversa_id, uid)
);
CREATE INDEX IF NOT EXISTS chat_participantes_uid_idx ON chat_participantes (uid);
CREATE TABLE IF NOT EXISTS chat_mensagens (
  seq BIGSERIAL PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  conversa_id TEXT NOT NULL REFERENCES chat_conversas(id) ON DELETE CASCADE,
  autor_uid TEXT NOT NULL,
  autor_nome TEXT NOT NULL DEFAULT '',
  texto TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS chat_mensagens_conversa_seq_idx ON chat_mensagens (conversa_id, seq);
`,
  },
  {
    id: '2026-12-18-002-chat-anexos',
    description: 'Chat interno: anexos (arquivos e imagens coladas)',
    sql: `
ALTER TABLE chat_mensagens ADD COLUMN IF NOT EXISTS anexo JSONB;
CREATE TABLE IF NOT EXISTS chat_anexos (
  id TEXT PRIMARY KEY,
  conversa_id TEXT NOT NULL REFERENCES chat_conversas(id) ON DELETE CASCADE,
  autor_uid TEXT NOT NULL,
  nome TEXT NOT NULL,
  tipo TEXT NOT NULL,
  tamanho INTEGER NOT NULL,
  dados BYTEA NOT NULL,
  usado BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS chat_anexos_conversa_idx ON chat_anexos (conversa_id);
`,
  },
];

export async function applyChatMigrations(pool: PgPoolLike): Promise<string[]> {
  const client = await pool.connect();
  const applied: string[] = [];
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_LOCK_KEY]);
    await client.query(`CREATE TABLE IF NOT EXISTS chat_schema_migrations (
      id TEXT PRIMARY KEY, description TEXT, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
    const done = await client.query('SELECT id FROM chat_schema_migrations');
    const ids = new Set(done.rows.map((r: { id: string }) => r.id));
    for (const m of CHAT_MIGRATIONS) {
      if (ids.has(m.id)) continue;
      await client.query(m.sql);
      await client.query('INSERT INTO chat_schema_migrations (id, description) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING', [m.id, m.description]);
      applied.push(m.id);
    }
    await client.query('COMMIT');
    return applied;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // conexão perdida
    }
    throw err;
  } finally {
    client.release();
  }
}

let schemaPronto: Promise<string[]> | null = null;
async function ensureChatSchema(pool: PgPoolLike): Promise<void> {
  if (!schemaPronto) {
    schemaPronto = applyChatMigrations(pool).catch((e) => {
      schemaPronto = null;
      throw e;
    });
  }
  await schemaPronto;
}

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString());

function rowAnexo(v: unknown): AnexoChat | null {
  const a = (typeof v === 'string' ? JSON.parse(v) : v) as any;
  return a && a.id ? { id: String(a.id), nome: String(a.nome || 'arquivo'), tipo: String(a.tipo || 'application/octet-stream'), tamanho: Number(a.tamanho || 0) } : null;
}

function rowMensagem(r: any): MensagemChat {
  return { id: r.id, seq: Number(r.seq), conversaId: r.conversa_id, autorUid: r.autor_uid, autorNome: r.autor_nome, texto: r.texto, criadaEm: iso(r.created_at), anexo: rowAnexo(r.anexo) };
}

/** Lista as conversas de $1 já com participantes, última mensagem e não lidas. $2 = filtro opcional por id. */
const SELECT_CONVERSAS = `
SELECT c.id, c.tipo, c.titulo, c.updated_at,
  (SELECT COALESCE(json_agg(json_build_object('uid', pp.uid, 'nome', pp.nome) ORDER BY pp.entrou_em), '[]'::json)
     FROM chat_participantes pp WHERE pp.conversa_id = c.id) AS participantes,
  (SELECT COUNT(*) FROM chat_mensagens m WHERE m.conversa_id = c.id AND m.seq > p.lida_ate AND m.autor_uid <> $1) AS nao_lidas,
  u.seq AS u_seq, u.id AS u_id, u.autor_uid AS u_autor_uid, u.autor_nome AS u_autor_nome, u.texto AS u_texto, u.created_at AS u_created_at, u.anexo AS u_anexo
FROM chat_participantes p
JOIN chat_conversas c ON c.id = p.conversa_id
LEFT JOIN LATERAL (SELECT * FROM chat_mensagens m WHERE m.conversa_id = c.id ORDER BY m.seq DESC LIMIT 1) u ON TRUE
WHERE p.uid = $1`;

function rowConversa(r: any): ConversaChat {
  return {
    id: r.id,
    tipo: r.tipo,
    titulo: r.titulo || '',
    participantes: (Array.isArray(r.participantes) ? r.participantes : JSON.parse(r.participantes || '[]')).map((x: any) => ({ uid: String(x.uid), nome: String(x.nome || '') })),
    ultimaMensagem: r.u_id
      ? { id: r.u_id, seq: Number(r.u_seq), conversaId: r.id, autorUid: r.u_autor_uid, autorNome: r.u_autor_nome, texto: r.u_texto, criadaEm: iso(r.u_created_at), anexo: rowAnexo(r.u_anexo) }
      : null,
    naoLidas: Number(r.nao_lidas || 0),
    atualizadaEm: iso(r.updated_at),
  };
}

export class PostgresChatStore implements ChatStore {
  constructor(private readonly pool: PgPoolLike) {}

  private async db(): Promise<PgQueryable> {
    await ensureChatSchema(this.pool);
    return this.pool;
  }

  async listarConversas(uid: string) {
    const db = await this.db();
    const r = await db.query(
      `${SELECT_CONVERSAS} AND (c.tipo = 'grupo' OR u.id IS NOT NULL) ORDER BY c.updated_at DESC LIMIT ${LIMITES_CHAT.maxConversasListadas}`,
      [uid],
    );
    return r.rows.map(rowConversa);
  }

  async obterConversa(uid: string, id: string) {
    const db = await this.db();
    const r = await db.query(`${SELECT_CONVERSAS} AND c.id = $2`, [uid, id]);
    return r.rows[0] ? rowConversa(r.rows[0]) : null;
  }

  async abrirDireta(eu: PessoaChat, outro: PessoaChat) {
    const db = await this.db();
    const chave = chaveDireta(eu.uid, outro.uid);
    const ins = await db.query(
      `INSERT INTO chat_conversas (id, tipo, titulo, chave_direta, criada_por) VALUES ($1, 'direta', '', $2, $3)
       ON CONFLICT (chave_direta) DO UPDATE SET chave_direta = EXCLUDED.chave_direta RETURNING id`,
      [novoIdChat('chat'), chave, eu.uid],
    );
    const id = ins.rows[0].id as string;
    await db.query(
      `INSERT INTO chat_participantes (conversa_id, uid, nome) VALUES ($1, $2, $3), ($1, $4, $5)
       ON CONFLICT (conversa_id, uid) DO UPDATE SET nome = EXCLUDED.nome`,
      [id, eu.uid, eu.nome, outro.uid, outro.nome],
    );
    return (await this.obterConversa(eu.uid, id))!;
  }

  async criarGrupo(eu: PessoaChat, titulo: string, outros: PessoaChat[]) {
    const db = await this.db();
    const id = novoIdChat('chat');
    await db.query(`INSERT INTO chat_conversas (id, tipo, titulo, criada_por) VALUES ($1, 'grupo', $2, $3)`, [id, limparTitulo(titulo) || 'Grupo', eu.uid]);
    const todos = [eu, ...outros.filter((o) => o.uid !== eu.uid)];
    const values: string[] = [];
    const params: unknown[] = [id];
    todos.forEach((p, i) => {
      values.push(`($1, $${i * 2 + 2}, $${i * 2 + 3}, NOW() + make_interval(secs => ${i} * 0.001))`);
      params.push(p.uid, p.nome);
    });
    await db.query(`INSERT INTO chat_participantes (conversa_id, uid, nome, entrou_em) VALUES ${values.join(', ')} ON CONFLICT DO NOTHING`, params);
    return (await this.obterConversa(eu.uid, id))!;
  }

  private async participa(db: PgQueryable, uid: string, conversaId: string): Promise<boolean> {
    const r = await db.query('SELECT 1 FROM chat_participantes WHERE conversa_id = $1 AND uid = $2', [conversaId, uid]);
    return r.rows.length > 0;
  }

  async listarMensagens(uid: string, conversaId: string, opts: { depois?: number; antes?: number; limite?: number } = {}) {
    const db = await this.db();
    // Uma consulta só para conferir a participação e trazer até onde cada um leu.
    const part = await db.query('SELECT uid, lida_ate FROM chat_participantes WHERE conversa_id = $1', [conversaId]);
    if (!part.rows.some((p: any) => p.uid === uid)) return null;
    const leituras = part.rows.map((p: any) => ({ uid: String(p.uid), lidaAte: Number(p.lida_ate) }));
    const limite = Math.max(1, Math.min(LIMITES_CHAT.maxMensagensPorPagina, opts.limite || 50));
    const cols = 'seq, id, conversa_id, autor_uid, autor_nome, texto, created_at, anexo';
    if (opts.depois) {
      const r = await db.query(`SELECT ${cols} FROM chat_mensagens WHERE conversa_id = $1 AND seq > $2 ORDER BY seq ASC LIMIT $3`, [conversaId, opts.depois, limite]);
      return { mensagens: r.rows.map(rowMensagem), leituras };
    }
    const r = opts.antes
      ? await db.query(`SELECT ${cols} FROM chat_mensagens WHERE conversa_id = $1 AND seq < $2 ORDER BY seq DESC LIMIT $3`, [conversaId, opts.antes, limite])
      : await db.query(`SELECT ${cols} FROM chat_mensagens WHERE conversa_id = $1 ORDER BY seq DESC LIMIT $2`, [conversaId, limite]);
    return { mensagens: r.rows.map(rowMensagem).reverse(), leituras };
  }

  async salvarAnexo(eu: PessoaChat, conversaId: string, arquivo: { nome: string; tipo: string; dados: Uint8Array }) {
    const db = await this.db();
    if (!arquivo.dados.byteLength || arquivo.dados.byteLength > LIMITES_CHAT.maxBytesAnexo) return null;
    if (!(await this.participa(db, eu.uid, conversaId))) return null;
    const anexo: AnexoChat = { id: novoIdChat('anx'), nome: limparNomeArquivo(arquivo.nome), tipo: limparTipoArquivo(arquivo.tipo), tamanho: arquivo.dados.byteLength };
    // Arquivo que a pessoa anexou e não chegou a enviar some depois de um dia.
    await db.query(`DELETE FROM chat_anexos WHERE autor_uid = $1 AND usado = FALSE AND created_at < now() - interval '1 day'`, [eu.uid]);
    await db.query(
      'INSERT INTO chat_anexos (id, conversa_id, autor_uid, nome, tipo, tamanho, dados) VALUES ($1, $2, $3, $4, $5, $6, $7)',
      [anexo.id, conversaId, eu.uid, anexo.nome, anexo.tipo, anexo.tamanho, Buffer.from(arquivo.dados)],
    );
    return anexo;
  }

  async obterAnexo(uid: string, conversaId: string, anexoId: string) {
    const db = await this.db();
    const r = await db.query(
      `SELECT a.id, a.nome, a.tipo, a.tamanho, a.dados FROM chat_anexos a
       JOIN chat_participantes p ON p.conversa_id = a.conversa_id AND p.uid = $3
       WHERE a.id = $1 AND a.conversa_id = $2 AND (a.usado OR a.autor_uid = $3)`,
      [anexoId, conversaId, uid],
    );
    const row = r.rows[0];
    if (!row) return null;
    return { anexo: { id: row.id, nome: row.nome, tipo: row.tipo, tamanho: Number(row.tamanho) }, dados: new Uint8Array(row.dados) };
  }

  async enviarMensagem(eu: PessoaChat, conversaId: string, texto: string, anexoId?: string | null) {
    const db = await this.db();
    const t = limparTexto(texto);
    if (!(await this.participa(db, eu.uid, conversaId))) return null;
    let anexo: AnexoChat | null = null;
    if (anexoId) {
      // Marca o anexo como usado na mesma operação: um anexo vai para uma mensagem só.
      const a = await db.query(
        `UPDATE chat_anexos SET usado = TRUE WHERE id = $1 AND conversa_id = $2 AND autor_uid = $3 AND usado = FALSE
         RETURNING id, nome, tipo, tamanho`,
        [anexoId, conversaId, eu.uid],
      );
      if (!a.rows[0]) return 'ANEXO_INVALIDO';
      anexo = { id: a.rows[0].id, nome: a.rows[0].nome, tipo: a.rows[0].tipo, tamanho: Number(a.rows[0].tamanho) };
    }
    if (!t && !anexo) return null;
    const r = await db.query(
      `INSERT INTO chat_mensagens (id, conversa_id, autor_uid, autor_nome, texto, anexo) VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING seq, id, conversa_id, autor_uid, autor_nome, texto, created_at, anexo`,
      [novoIdChat('msg'), conversaId, eu.uid, eu.nome, t, anexo ? JSON.stringify(anexo) : null],
    );
    const m = rowMensagem(r.rows[0]);
    await db.query('UPDATE chat_conversas SET updated_at = $2 WHERE id = $1', [conversaId, m.criadaEm]);
    await db.query('UPDATE chat_participantes SET lida_ate = GREATEST(lida_ate, $3) WHERE conversa_id = $1 AND uid = $2', [conversaId, eu.uid, m.seq]);
    return m;
  }

  async marcarLida(uid: string, conversaId: string, ateSeq: number) {
    const db = await this.db();
    const r = await db.query('UPDATE chat_participantes SET lida_ate = GREATEST(lida_ate, $3) WHERE conversa_id = $1 AND uid = $2', [conversaId, uid, Math.floor(ateSeq) || 0]);
    return (r.rowCount || 0) > 0;
  }

  async totalNaoLidas(uid: string) {
    const db = await this.db();
    const r = await db.query(
      `SELECT COUNT(*) AS n FROM chat_participantes p JOIN chat_mensagens m ON m.conversa_id = p.conversa_id
       WHERE p.uid = $1 AND m.seq > p.lida_ate AND m.autor_uid <> $1`,
      [uid],
    );
    return Number(r.rows[0]?.n || 0);
  }

  async sairDoGrupo(uid: string, conversaId: string) {
    const db = await this.db();
    const r = await db.query(
      `DELETE FROM chat_participantes p USING chat_conversas c
       WHERE p.conversa_id = c.id AND c.tipo = 'grupo' AND p.conversa_id = $1 AND p.uid = $2`,
      [conversaId, uid],
    );
    return (r.rowCount || 0) > 0;
  }

  private async ehGrupoDaPessoa(db: PgQueryable, uid: string, conversaId: string): Promise<boolean> {
    const r = await db.query(
      `SELECT 1 FROM chat_participantes p JOIN chat_conversas c ON c.id = p.conversa_id
       WHERE p.conversa_id = $1 AND p.uid = $2 AND c.tipo = 'grupo'`,
      [conversaId, uid],
    );
    return r.rows.length > 0;
  }

  async renomearGrupo(uid: string, conversaId: string, titulo: string) {
    const db = await this.db();
    const t = limparTitulo(titulo);
    if (!t || !(await this.ehGrupoDaPessoa(db, uid, conversaId))) return null;
    await db.query('UPDATE chat_conversas SET titulo = $2 WHERE id = $1', [conversaId, t]);
    return this.obterConversa(uid, conversaId);
  }

  async adicionarAoGrupo(uid: string, conversaId: string, pessoas: PessoaChat[]) {
    const db = await this.db();
    if (!(await this.ehGrupoDaPessoa(db, uid, conversaId))) return null;
    if (pessoas.length) {
      const values: string[] = [];
      const params: unknown[] = [conversaId];
      pessoas.forEach((p, i) => {
        values.push(`($1, $${i * 2 + 2}, $${i * 2 + 3}, (SELECT COALESCE(MAX(seq), 0) FROM chat_mensagens WHERE conversa_id = $1), NOW() + make_interval(secs => ${i} * 0.001))`);
        params.push(p.uid, p.nome);
      });
      // Quem entra agora começa com o histórico já lido.
      await db.query(`INSERT INTO chat_participantes (conversa_id, uid, nome, lida_ate, entrou_em) VALUES ${values.join(', ')} ON CONFLICT DO NOTHING`, params);
    }
    return this.obterConversa(uid, conversaId);
  }
}

// No globalThis: em dev o Next recompila o módulo e a versão em memória perderia as conversas.
const G = globalThis as typeof globalThis & { __stihubChatStore?: ChatStore };
export function getChatStore(): ChatStore {
  if (!G.__stihubChatStore) {
    const pool = isPostgresEnabled() ? getPostgresPool() : null;
    G.__stihubChatStore = pool ? new PostgresChatStore(pool as unknown as PgPoolLike) : new MemoryChatStore();
  }
  return G.__stihubChatStore;
}

// ============================================================================
// STI-hub — Caixa de notificações: persistência.
// Postgres: tabela crm_notificacoes, criada pela própria aplicação (migração aditiva e
// idempotente sob advisory lock, como o assistente). Sem banco: memória (dev/testes).
// Toda leitura/escrita é filtrada pelo dono (owner_uid): ninguém vê a caixa de outro usuário.
// ============================================================================
import { randomBytes } from 'node:crypto';
import { getPostgresPool, isPostgresEnabled, type PgPoolLike, type PgQueryable } from '../../db/postgres';
import { LIMITES_NOTIFICACAO, sanearNova, type LinkNotificacao, type Notificacao, type NovaNotificacao, type TipoNotificacao } from './tipos';

export type FiltroNotificacao = 'todas' | 'nao_lidas';

export interface ListagemNotificacoes {
  itens: Notificacao[];
  naoLidas: number;
  /** Cursor para a próxima página (criadaEm da última), ou null. */
  proximo: string | null;
}

export interface NotificacoesStore {
  /** Grava as linhas (já saneadas ou não). Devolve quantas foram criadas (chave repetida não conta). */
  inserir(linhas: NovaNotificacao[]): Promise<number>;
  listar(uid: string, opts?: { filtro?: FiltroNotificacao; limite?: number; antesDe?: string | null }): Promise<ListagemNotificacoes>;
  contarNaoLidas(uid: string): Promise<number>;
  /** Marca (ou desmarca) uma como lida. false = não existe ou não é do usuário. */
  marcarLida(uid: string, id: string, lida: boolean): Promise<boolean>;
  marcarTodasLidas(uid: string): Promise<number>;
  apagar(uid: string, id: string): Promise<boolean>;
}

export const novoIdNotificacao = () => `ntf-${Date.now().toString(36)}-${randomBytes(5).toString('hex')}`;
const agora = () => new Date().toISOString();
const limiteValido = (n?: number) => Math.max(1, Math.min(LIMITES_NOTIFICACAO.maxListagem, Math.floor(Number(n) || 30)));
const cursorValido = (c?: string | null) => (c && !Number.isNaN(Date.parse(c)) ? new Date(c).toISOString() : null);

// ---------------------------------------------------------------------------
// Memória
// ---------------------------------------------------------------------------
interface LinhaMem extends Notificacao {
  owner: string;
  chave: string | null;
}

export class MemoryNotificacoesStore implements NotificacoesStore {
  readonly linhas: LinhaMem[] = [];
  async inserir(linhas: NovaNotificacao[]) {
    let criadas = 0;
    for (const bruta of linhas) {
      const n = sanearNova(bruta);
      if (!n) continue;
      if (n.chave && this.linhas.some((l) => l.owner === n.para && l.chave === n.chave)) continue;
      const ts = agora();
      this.linhas.push({
        id: novoIdNotificacao(),
        owner: n.para,
        chave: n.chave || null,
        tipo: n.tipo,
        titulo: n.titulo,
        corpo: n.corpo || '',
        link: n.link || null,
        atorNome: n.atorNome || null,
        criadaEm: ts,
        lidaEm: null,
      });
      criadas++;
      const minhas = this.doUsuario(n.para);
      for (const velha of minhas.slice(LIMITES_NOTIFICACAO.maxPorUsuario)) {
        this.linhas.splice(this.linhas.indexOf(velha), 1);
      }
    }
    return criadas;
  }

  private doUsuario(uid: string) {
    // Mais novas primeiro; empate pela ordem de inserção (a última é a mais nova).
    return this.linhas
      .map((l, i) => ({ l, i }))
      .filter(({ l }) => l.owner === uid)
      .sort((a, b) => (a.l.criadaEm === b.l.criadaEm ? b.i - a.i : a.l.criadaEm < b.l.criadaEm ? 1 : -1))
      .map(({ l }) => l);
  }

  async listar(uid: string, opts: { filtro?: FiltroNotificacao; limite?: number; antesDe?: string | null } = {}) {
    const limite = limiteValido(opts.limite);
    const antes = cursorValido(opts.antesDe);
    let todas = this.doUsuario(uid);
    const naoLidas = todas.filter((l) => !l.lidaEm).length;
    if (opts.filtro === 'nao_lidas') todas = todas.filter((l) => !l.lidaEm);
    if (antes) todas = todas.filter((l) => l.criadaEm < antes);
    const pagina = todas.slice(0, limite);
    const itens = pagina.map(({ owner: _o, chave: _c, ...n }) => ({ ...n }));
    return { itens, naoLidas, proximo: todas.length > limite ? pagina[pagina.length - 1].criadaEm : null };
  }

  async contarNaoLidas(uid: string) {
    return this.linhas.filter((l) => l.owner === uid && !l.lidaEm).length;
  }

  async marcarLida(uid: string, id: string, lida: boolean) {
    const l = this.linhas.find((x) => x.owner === uid && x.id === id);
    if (!l) return false;
    l.lidaEm = lida ? l.lidaEm || agora() : null;
    return true;
  }

  async marcarTodasLidas(uid: string) {
    let n = 0;
    for (const l of this.linhas) {
      if (l.owner === uid && !l.lidaEm) {
        l.lidaEm = agora();
        n++;
      }
    }
    return n;
  }

  async apagar(uid: string, id: string) {
    const i = this.linhas.findIndex((x) => x.owner === uid && x.id === id);
    if (i < 0) return false;
    this.linhas.splice(i, 1);
    return true;
  }
}

// ---------------------------------------------------------------------------
// Postgres
// ---------------------------------------------------------------------------
const MIGRATION_LOCK_KEY = 794301120261218;

export const NOTIFICACOES_MIGRATIONS: Array<{ id: string; description: string; sql: string }> = [
  {
    id: '2026-12-18-001-caixa-notificacoes',
    description: 'Caixa de notificações por usuário',
    sql: `
CREATE TABLE IF NOT EXISTS crm_notificacoes (
  id TEXT PRIMARY KEY,
  owner_uid TEXT NOT NULL,
  tipo TEXT NOT NULL,
  titulo TEXT NOT NULL,
  corpo TEXT NOT NULL DEFAULT '',
  link JSONB,
  ator_uid TEXT,
  ator_nome TEXT,
  chave TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  lida_em TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_crm_notificacoes_owner ON crm_notificacoes (owner_uid, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_crm_notificacoes_nao_lidas ON crm_notificacoes (owner_uid) WHERE lida_em IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uidx_crm_notificacoes_chave ON crm_notificacoes (owner_uid, chave) WHERE chave IS NOT NULL;
`,
  },
];

export async function applyNotificacoesMigrations(pool: PgPoolLike): Promise<string[]> {
  const client = await pool.connect();
  const applied: string[] = [];
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_LOCK_KEY]);
    await client.query(`CREATE TABLE IF NOT EXISTS crm_notificacoes_schema_migrations (
      id TEXT PRIMARY KEY, description TEXT, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
    const done = await client.query('SELECT id FROM crm_notificacoes_schema_migrations');
    const ids = new Set(done.rows.map((r: { id: string }) => r.id));
    for (const m of NOTIFICACOES_MIGRATIONS) {
      if (ids.has(m.id)) continue;
      await client.query(m.sql);
      await client.query('INSERT INTO crm_notificacoes_schema_migrations (id, description) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING', [m.id, m.description]);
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
async function ensureSchema(pool: PgPoolLike): Promise<void> {
  if (!schemaPronto) {
    schemaPronto = applyNotificacoesMigrations(pool).catch((e) => {
      schemaPronto = null;
      throw e;
    });
  }
  await schemaPronto;
}

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? new Date(String(v)).toISOString() : null);

function rowNotificacao(r: any): Notificacao {
  return {
    id: r.id,
    tipo: r.tipo as TipoNotificacao,
    titulo: r.titulo,
    corpo: r.corpo || '',
    link: (r.link as LinkNotificacao | null) || null,
    atorNome: r.ator_nome || null,
    criadaEm: iso(r.created_at)!,
    lidaEm: iso(r.lida_em),
  };
}

const COLUNAS = 'id, tipo, titulo, corpo, link, ator_nome, created_at, lida_em';

export class PostgresNotificacoesStore implements NotificacoesStore {
  constructor(private readonly pool: PgPoolLike) {}

  private async db(): Promise<PgQueryable> {
    await ensureSchema(this.pool);
    return this.pool;
  }

  async inserir(linhas: NovaNotificacao[]) {
    const validas = linhas.map(sanearNova).filter((n): n is NovaNotificacao => Boolean(n));
    if (!validas.length) return 0;
    const db = await this.db();
    let criadas = 0;
    const donos = new Set<string>();
    for (const n of validas) {
      const r = await db.query(
        `INSERT INTO crm_notificacoes (id, owner_uid, tipo, titulo, corpo, link, ator_uid, ator_nome, chave)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9)
         ON CONFLICT (owner_uid, chave) WHERE chave IS NOT NULL DO NOTHING`,
        [novoIdNotificacao(), n.para, n.tipo, n.titulo, n.corpo || '', n.link ? JSON.stringify(n.link) : null, n.atorUid || null, n.atorNome || null, n.chave || null],
      );
      if (Number(r.rowCount || 0) > 0) {
        criadas++;
        donos.add(n.para);
      }
    }
    // Teto por usuário: apaga as mais antigas além do limite (só as do próprio usuário).
    for (const uid of donos) {
      await db.query(
        `DELETE FROM crm_notificacoes WHERE owner_uid = $1 AND id IN (
           SELECT id FROM crm_notificacoes WHERE owner_uid = $1 ORDER BY created_at DESC OFFSET $2)`,
        [uid, LIMITES_NOTIFICACAO.maxPorUsuario],
      );
    }
    return criadas;
  }

  async listar(uid: string, opts: { filtro?: FiltroNotificacao; limite?: number; antesDe?: string | null } = {}) {
    const db = await this.db();
    const limite = limiteValido(opts.limite);
    const antes = cursorValido(opts.antesDe);
    const conds = ['owner_uid = $1'];
    const params: unknown[] = [uid];
    if (opts.filtro === 'nao_lidas') conds.push('lida_em IS NULL');
    if (antes) {
      params.push(antes);
      conds.push(`created_at < $${params.length}::timestamptz`);
    }
    params.push(limite + 1);
    const r = await db.query(
      `SELECT ${COLUNAS} FROM crm_notificacoes WHERE ${conds.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT $${params.length}`,
      params,
    );
    const todas = r.rows.map(rowNotificacao);
    const itens = todas.slice(0, limite);
    return { itens, naoLidas: await this.contarNaoLidas(uid), proximo: todas.length > limite ? itens[itens.length - 1].criadaEm : null };
  }

  async contarNaoLidas(uid: string) {
    const db = await this.db();
    const r = await db.query('SELECT COUNT(*)::int AS n FROM crm_notificacoes WHERE owner_uid = $1 AND lida_em IS NULL', [uid]);
    return Number(r.rows[0]?.n || 0);
  }

  async marcarLida(uid: string, id: string, lida: boolean) {
    const db = await this.db();
    const r = await db.query(
      lida
        ? 'UPDATE crm_notificacoes SET lida_em = COALESCE(lida_em, NOW()) WHERE owner_uid = $1 AND id = $2'
        : 'UPDATE crm_notificacoes SET lida_em = NULL WHERE owner_uid = $1 AND id = $2',
      [uid, id],
    );
    return Number(r.rowCount || 0) > 0;
  }

  async marcarTodasLidas(uid: string) {
    const db = await this.db();
    const r = await db.query('UPDATE crm_notificacoes SET lida_em = NOW() WHERE owner_uid = $1 AND lida_em IS NULL', [uid]);
    return Number(r.rowCount || 0);
  }

  async apagar(uid: string, id: string) {
    const db = await this.db();
    const r = await db.query('DELETE FROM crm_notificacoes WHERE owner_uid = $1 AND id = $2', [uid, id]);
    return Number(r.rowCount || 0) > 0;
  }
}

let padrao: NotificacoesStore | null = null;
/** Store do processo: Postgres quando há DATABASE_URL; memória em dev/testes. */
export function getNotificacoesStore(): NotificacoesStore {
  if (!padrao) {
    const pool = isPostgresEnabled() ? getPostgresPool() : null;
    padrao = pool ? new PostgresNotificacoesStore(pool as unknown as PgPoolLike) : new MemoryNotificacoesStore();
  }
  return padrao;
}

/** Só para testes: troca o store do processo. */
export function setNotificacoesStore(store: NotificacoesStore | null): void {
  padrao = store;
}

// ============================================================================
// STI-hub — LPU: tabela no Postgres e recálculo (16/12/2026)
// ----------------------------------------------------------------------------
// erp_lpu_items guarda o resultado do último cálculo (uma linha por modalidade + item) e
// erp_lpu_runs o histórico de cálculos. O recálculo só LÊ erp_proposals e o crm_state_v1
// (contratos) e troca o conteúdo de erp_lpu_items numa transação, com trava consultiva
// para dois recálculos não rodarem juntos. Nada é gravado nas propostas nem nos contratos.
// O recálculo roda sozinho quando o último tem mais de 7 dias (na primeira leitura da tela).
// ============================================================================
import { runGuardedDdl } from '../../db/schema-guard';
import { calcularLpu, LPU_MODALIDADES, type LpuContratoIn, type LpuItem, type LpuModalidade, type LpuPropostaIn, type LpuResultado } from './compute';

export interface PgQ {
  query: (text: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }>;
}
export interface PgPoolLike extends PgQ {
  connect: () => Promise<PgQ & { release: () => void }>;
}

export const LPU_RECALCULO_DIAS = 7;
const LPU_LOCK_KEY = 0x4c5055; // "LPU"

export const LPU_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS erp_lpu_runs (
  id SERIAL PRIMARY KEY,
  calculado_em TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  origem TEXT NOT NULL DEFAULT 'auto',
  usuario TEXT,
  janela_inicio DATE NOT NULL,
  recorte_inicio DATE NOT NULL,
  linhas_usadas INTEGER NOT NULL DEFAULT 0,
  linhas_excluidas JSONB NOT NULL DEFAULT '{}'::jsonb,
  itens INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS erp_lpu_items (
  modalidade TEXT NOT NULL,
  chave TEXT NOT NULL,
  nome TEXT NOT NULL,
  part_number TEXT NOT NULL DEFAULT '',
  ocorrencias INTEGER NOT NULL,
  media NUMERIC(16,2) NOT NULL,
  mediana NUMERIC(16,2) NOT NULL,
  minimo NUMERIC(16,2) NOT NULL,
  maximo NUMERIC(16,2) NOT NULL,
  media_sem_outliers NUMERIC(16,2) NOT NULL,
  outliers INTEGER NOT NULL DEFAULT 0,
  ocorrencias_12m INTEGER NOT NULL DEFAULT 0,
  mediana_12m NUMERIC(16,2),
  ultimo_preco NUMERIC(16,2) NOT NULL,
  ultima_data DATE NOT NULL,
  preco_referencia NUMERIC(16,2) NOT NULL,
  preco_observado NUMERIC(16,2) NOT NULL,
  preco_spare NUMERIC(16,2),
  regra TEXT,
  poucas_amostras BOOLEAN NOT NULL DEFAULT FALSE,
  fontes JSONB NOT NULL DEFAULT '[]'::jsonb,
  run_id INTEGER NOT NULL,
  search_text TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (modalidade, chave)
);
CREATE INDEX IF NOT EXISTS idx_erp_lpu_items_part_number ON erp_lpu_items (part_number);
`;

export async function ensureLpuTables(db: PgQ): Promise<void> {
  await runGuardedDdl(db as any, LPU_TABLE_DDL);
}

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/** Lê as propostas (só os campos que a LPU usa) e os contratos do crm_state_v1. */
export async function lerFontes(db: PgQ): Promise<{ propostas: LpuPropostaIn[]; contratos: LpuContratoIn[] }> {
  const pr = await db.query(
    `SELECT id, code, status, budget_type, created_at,
            data->>'proposalDate' AS proposal_date, data->>'title' AS titulo,
            left(coalesce(data->>'introductionText', ''), 2000) AS intro, data->'items' AS items
       FROM erp_proposals`
  );
  const propostas: LpuPropostaIn[] = pr.rows.map((r) => ({
    id: String(r.id),
    code: r.code || null,
    status: r.status || null,
    budgetType: r.budget_type || null,
    data: r.proposal_date || (r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at || '')),
    titulo: r.titulo || null,
    intro: r.intro || null,
    items: Array.isArray(r.items) ? r.items : [],
  }));
  const cr = await db.query(`SELECT payload->'erp'->'rentalContracts' AS c FROM crm_kv_store WHERE key = 'crm_state_v1'`);
  const raw = cr.rows[0]?.c;
  const contratos: LpuContratoIn[] = (Array.isArray(raw) ? raw : []).map((c: any) => ({
    id: String(c?.id || ''),
    code: c?.contractNumber || c?.code || null,
    status: c?.status || null,
    modality: c?.modality || null,
    startDate: c?.startDate || null,
    endDate: c?.endDate || null,
    proposalId: c?.proposalId || null,
    equipments: Array.isArray(c?.equipments) ? c.equipments : [],
  }));
  return { propostas, contratos };
}

/** Recalcula e grava. Devolve null se outro recálculo já está rodando. */
export async function recalcularLpu(
  pool: PgPoolLike,
  opts: { origem: 'auto' | 'manual'; usuario?: string | null; agora?: Date } = { origem: 'auto' }
): Promise<LpuResultado | null> {
  await ensureLpuTables(pool);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const lock = await client.query('SELECT pg_try_advisory_xact_lock($1) AS ok', [LPU_LOCK_KEY]);
    if (!lock.rows[0]?.ok) {
      await client.query('ROLLBACK');
      return null;
    }
    const { propostas, contratos } = await lerFontes(client);
    const res = calcularLpu(propostas, contratos, opts.agora || new Date());
    const run = await client.query(
      `INSERT INTO erp_lpu_runs (origem, usuario, janela_inicio, recorte_inicio, linhas_usadas, linhas_excluidas, itens, calculado_em)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8) RETURNING id`,
      [opts.origem, opts.usuario || null, res.janelaInicio, res.recorteInicio, res.linhasUsadas, JSON.stringify(res.linhasExcluidas), res.itens.length, res.calculadoEm]
    );
    const runId = Number(run.rows[0].id);
    // Troca o conteúdo da tabela derivada (só ela) dentro da mesma transação.
    await client.query('TRUNCATE erp_lpu_items');
    const COLS = 23;
    for (let i = 0; i < res.itens.length; i += 200) {
      const lote = res.itens.slice(i, i + 200);
      const params: unknown[] = [];
      const tuplas = lote.map((it, j) => {
        params.push(
          it.modalidade, it.chave, it.nome, it.partNumber, it.ocorrencias, it.media, it.mediana, it.minimo, it.maximo,
          it.mediaSemOutliers, it.outliers, it.ocorrencias12m, it.mediana12m, it.ultimoPreco, it.ultimaData,
          it.precoReferencia, it.precoObservado, it.precoSpare, it.regra, it.poucasAmostras, JSON.stringify(it.fontes), runId, `${it.nome} ${it.partNumber}`.toLowerCase()
        );
        return `(${Array.from({ length: COLS }, (_, k) => `$${j * COLS + k + 1}`).join(', ')})`;
      });
      await client.query(
        `INSERT INTO erp_lpu_items (modalidade, chave, nome, part_number, ocorrencias, media, mediana, minimo, maximo,
           media_sem_outliers, outliers, ocorrencias_12m, mediana_12m, ultimo_preco, ultima_data, preco_referencia,
           preco_observado, preco_spare, regra, poucas_amostras, fontes, run_id, search_text) VALUES ${tuplas.join(', ')}`,
        params
      );
    }
    await client.query('COMMIT');
    return res;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export interface LpuRun {
  id: number;
  calculadoEm: string;
  origem: string;
  janelaInicio: string;
  recorteInicio: string;
  linhasUsadas: number;
  linhasExcluidas: Record<string, number>;
  itens: number;
}

export async function ultimoCalculo(db: PgQ): Promise<LpuRun | null> {
  const r = await db.query(`SELECT * FROM erp_lpu_runs ORDER BY id DESC LIMIT 1`);
  const x = r.rows[0];
  if (!x) return null;
  const d = (v: any) => (v instanceof Date ? v.toISOString() : String(v));
  return {
    id: Number(x.id),
    calculadoEm: d(x.calculado_em),
    origem: x.origem,
    janelaInicio: d(x.janela_inicio).slice(0, 10),
    recorteInicio: d(x.recorte_inicio).slice(0, 10),
    linhasUsadas: Number(x.linhas_usadas),
    linhasExcluidas: x.linhas_excluidas || {},
    itens: Number(x.itens),
  };
}

export function calculoVencido(run: LpuRun | null, agora = new Date()): boolean {
  if (!run) return true;
  return agora.getTime() - new Date(run.calculadoEm).getTime() > LPU_RECALCULO_DIAS * 86_400_000;
}

export interface LpuFiltro {
  q?: string;
  modalidade?: LpuModalidade | '';
  somenteConfiaveis?: boolean;
  limit?: number;
  offset?: number;
}

export function montarFiltroSql(f: LpuFiltro): { where: string; params: unknown[]; limit: number; offset: number } {
  const where: string[] = [];
  const params: unknown[] = [];
  if (f.modalidade && LPU_MODALIDADES.includes(f.modalidade)) {
    params.push(f.modalidade);
    where.push(`modalidade = $${params.length}`);
  }
  const q = String(f.q || '').trim().toLowerCase().slice(0, 100);
  if (q) {
    params.push(`%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    where.push(`search_text LIKE $${params.length}`);
  }
  if (f.somenteConfiaveis) where.push('NOT poucas_amostras');
  return {
    where: where.length ? `WHERE ${where.join(' AND ')}` : '',
    params,
    limit: Math.min(Math.max(Math.trunc(Number(f.limit)) || 100, 1), 500),
    offset: Math.max(Math.trunc(Number(f.offset)) || 0, 0),
  };
}

export async function listarLpu(db: PgQ, f: LpuFiltro): Promise<{ total: number; itens: LpuItem[] }> {
  const { where, params, limit, offset } = montarFiltroSql(f);
  const total = await db.query(`SELECT count(*)::int AS n FROM erp_lpu_items ${where}`, params);
  const r = await db.query(
    `SELECT * FROM erp_lpu_items ${where} ORDER BY ocorrencias DESC, nome ASC LIMIT ${limit} OFFSET ${offset}`,
    params
  );
  return {
    total: Number(total.rows[0]?.n || 0),
    itens: r.rows.map((x) => ({
      modalidade: x.modalidade,
      chave: x.chave,
      nome: x.nome,
      partNumber: x.part_number,
      ocorrencias: Number(x.ocorrencias),
      media: Number(x.media),
      mediana: Number(x.mediana),
      minimo: Number(x.minimo),
      maximo: Number(x.maximo),
      mediaSemOutliers: Number(x.media_sem_outliers),
      outliers: Number(x.outliers),
      ocorrencias12m: Number(x.ocorrencias_12m),
      mediana12m: num(x.mediana_12m),
      ultimoPreco: Number(x.ultimo_preco),
      ultimaData: x.ultima_data instanceof Date ? x.ultima_data.toISOString().slice(0, 10) : String(x.ultima_data),
      precoReferencia: Number(x.preco_referencia),
      precoObservado: Number(x.preco_observado),
      precoSpare: num(x.preco_spare),
      regra: x.regra || null,
      poucasAmostras: Boolean(x.poucas_amostras),
      fontes: Array.isArray(x.fontes) ? x.fontes : [],
    })),
  };
}

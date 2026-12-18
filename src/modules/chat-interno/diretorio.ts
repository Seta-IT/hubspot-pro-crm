// ============================================================================
// STI-hub — Chat interno: diretório de colegas.
// Lê só rbac.users do crm_state_v1 (operador JSON no Postgres, sem carregar os ~23 MB do estado),
// com cache curto por instância. Sem banco (dev/testes): repositório local.
// ============================================================================
import { getPostgresPool, isPostgresEnabled } from '../../db/postgres';
import { colegasDoCadastro, type ColegaChat } from './api';

const FRESCO_MS = 60_000;
const MAX_IDADE_MS = 30 * 60_000;
let cache: { em: number; colegas: ColegaChat[] } | null = null;
let atualizando: Promise<ColegaChat[]> | null = null;

async function lerCadastro(): Promise<ColegaChat[]> {
  let users: unknown = [];
  const pool = isPostgresEnabled() ? getPostgresPool() : null;
  if (pool) {
    const r = await pool.query(`SELECT payload->'rbac'->'users' AS users FROM crm_kv_store WHERE key = 'crm_state_v1' LIMIT 1`);
    users = r.rows[0]?.users ?? [];
  } else {
    const { getRepository } = await import('../../db/repository');
    users = getRepository().getRbacState().users;
  }
  return colegasDoCadastro(users);
}

function atualizar(agora: number): Promise<ColegaChat[]> {
  if (!atualizando) {
    atualizando = lerCadastro()
      .then((colegas) => {
        // Cadastro vazio = leitura estranha: não guarda no cache para tentar de novo na próxima.
        if (colegas.length) cache = { em: agora, colegas };
        return colegas;
      })
      .finally(() => {
        atualizando = null;
      });
  }
  return atualizando;
}

/**
 * Colegas do cadastro. A leitura do JSON do estado é lenta, então: até 1 min usa o cache; depois,
 * devolve o cache na hora e atualiza por trás (até 30 min); sem cache, espera a leitura.
 */
export async function carregarDiretorioChat(agora = Date.now()): Promise<ColegaChat[]> {
  if (cache && agora - cache.em < FRESCO_MS) return cache.colegas;
  if (cache && agora - cache.em < MAX_IDADE_MS) {
    void atualizar(agora).catch(() => undefined);
    return cache.colegas;
  }
  return atualizar(agora);
}

export function limparCacheDiretorioChat(): void {
  cache = null;
}

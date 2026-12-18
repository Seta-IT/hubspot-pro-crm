// ============================================================================
// STI-hub — Chat interno: diretório de colegas.
// Lê só rbac.users do crm_state_v1 (operador JSON no Postgres, sem carregar os ~23 MB do estado),
// com cache curto por instância. Sem banco (dev/testes): repositório local.
// ============================================================================
import { getPostgresPool, isPostgresEnabled } from '../../db/postgres';
import { colegasDoCadastro, type ColegaChat } from './api';

const TTL_MS = 60_000;
let cache: { em: number; colegas: ColegaChat[] } | null = null;

export async function carregarDiretorioChat(agora = Date.now()): Promise<ColegaChat[]> {
  if (cache && agora - cache.em < TTL_MS) return cache.colegas;
  let users: unknown = [];
  const pool = isPostgresEnabled() ? getPostgresPool() : null;
  if (pool) {
    const r = await pool.query(`SELECT payload->'rbac'->'users' AS users FROM crm_kv_store WHERE key = 'crm_state_v1' LIMIT 1`);
    users = r.rows[0]?.users ?? [];
  } else {
    const { getRepository } = await import('../../db/repository');
    users = getRepository().getRbacState().users;
  }
  const colegas = colegasDoCadastro(users);
  // Cadastro vazio = leitura estranha: não guarda no cache para tentar de novo na próxima.
  if (colegas.length) cache = { em: agora, colegas };
  return colegas;
}

export function limparCacheDiretorioChat(): void {
  cache = null;
}

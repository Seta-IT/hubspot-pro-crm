// ============================================================================
// STI-hub — Integração Chatwoot (etapa 1): configuração.
// Segredos só do ambiente (CHATWOOT_API_TOKEN); nunca logados nem enviados ao navegador.
//
//   CHATWOOT_BASE_URL    https://wapp.setatelecom.com.br  (sem barra no fim; só https)
//   CHATWOOT_ACCOUNT_ID  número da conta no Chatwoot (ex.: 1)
//   CHATWOOT_API_TOKEN   token de acesso de um agente/administrador (Perfil > Token de acesso)
//
// Sem as três variáveis a integração fica desligada (503 nas rotas, painel avisa).
// ============================================================================

export interface ChatwootConfig {
  baseUrl: string;
  accountId: string;
  apiToken: string;
  /** Origem (esquema + host) do Chatwoot: frame-ancestors do painel e postMessage. */
  origin: string;
}

/** Origem https válida do Chatwoot, ou null. Sem caminho, sem credenciais, sem porta estranha. */
export function chatwootOriginFrom(raw: string | undefined | null): string | null {
  const v = String(raw || '').trim().replace(/\/+$/, '');
  if (!v) return null;
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:') return null;
  if (u.username || u.password) return null;
  if (u.pathname && u.pathname !== '/') return null;
  if (u.search || u.hash) return null;
  return u.origin;
}

export function readChatwootConfig(env: Record<string, string | undefined> = process.env): ChatwootConfig | null {
  const origin = chatwootOriginFrom(env.CHATWOOT_BASE_URL);
  const accountId = String(env.CHATWOOT_ACCOUNT_ID || '').trim();
  const apiToken = String(env.CHATWOOT_API_TOKEN || '').trim();
  if (!origin || !/^\d{1,10}$/.test(accountId) || apiToken.length < 8) return null;
  return { baseUrl: origin, accountId, apiToken, origin };
}

/** Só a origem (pública, sem segredo): usada pelo middleware e pela página do painel. */
export function chatwootDashboardOrigin(env: Record<string, string | undefined> = process.env): string | null {
  return chatwootOriginFrom(env.CHATWOOT_BASE_URL);
}

export const CHATWOOT_LIMITS = {
  /** Timeout de cada chamada à API do Chatwoot (ms). */
  timeoutMs: 8000,
  /** Mensagens da conversa lidas para o resumo da IA. */
  maxMessages: 40,
  /** Tamanho do pedido inicial ao assistente (o assistente aceita até 2000). */
  maxPromptChars: 1900,
  /** Cache da lista de agentes (quem pode usar o painel). */
  agentsCacheMs: 5 * 60_000,
};

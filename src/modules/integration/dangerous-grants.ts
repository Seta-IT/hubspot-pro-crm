// ============================================================================
// CISO 26/11 (Lote 3, item 2) + CISO 14/12 (e): escopo PERIGOSO via OAuth por INTERSECAO.
// Concessao efetiva = pedido  ∩  escopos registrados do cliente OAuth (oauth_clients.scope, ativo)
//                            ∩  confirmados no IAM para o CLIENTE (verificado: client_verified=true)
//                            ∩  confirmados no IAM para o USUARIO
//   e (ressalva a, 14/12) as duas confirmacoes feitas por SUPER_ADMIN ativo que NAO seja o proprio usuario.
// Nunca uniao: confirmacao do usuario nao amplia o cliente e vice-versa; DCR nao verificado,
// cliente revogado/inexistente, confirmacao ausente/revogada, tabela ausente (migracao manual nao
// aplicada) ou erro => nada liberado (falha fechada).
// Conferido no consentimento E a cada chamada perigosa (revogacao no IAM vale na hora).
// ============================================================================
import { LOTE3_DANGEROUS_SCOPES } from './scopes';
import type { IntegrationStore } from './store';

export interface DangerousGrantInput {
  clientId: string | null | undefined;
  userId: string;
  /** Escopos pedidos (consentimento) ou concedidos no token (execucao). */
  requested: Iterable<string>;
  /**
   * CISO 14/12 (ressalva a): quem confirmou ainda e SUPER_ADMIN ativo? Sem o resolvedor => nega
   * (falha fechada). Confirmacoes feitas pelo proprio usuario (do cliente ou do usuario) nunca valem.
   */
  isActiveSuperAdmin?: (userId: string) => boolean;
}

const parseScopeList = (raw: unknown): Set<string> =>
  new Set(
    String(raw || '')
      .split(/\s+/)
      .map((s) => s.trim())
      .filter(Boolean)
  );

/** Escopos perigosos efetivos (intersecao estrita). */
export async function effectiveDangerousScopes(store: IntegrationStore | null | undefined, input: DangerousGrantInput): Promise<Set<string>> {
  const out = new Set<string>();
  if (!store || !input.clientId || !input.userId) return out;
  try {
    const client = await store.getOAuthClient(input.clientId);
    if (!client || client.revokedAt) return out;
    const registered = parseScopeList(client.scope);
    const c = await store.getDangerousScopeConfirmation('client', input.clientId);
    if (!c || c.revokedAt || !c.clientVerified) return out; // DCR nao verificado => sempre nega
    const u = await store.getDangerousScopeConfirmation('user', input.userId);
    if (!u || u.revokedAt) return out;
    // Ninguem confirma para si mesmo; confirmador precisa continuar SUPER_ADMIN ativo.
    const okConfirmer = (by: string) => Boolean(by) && by !== input.userId && input.isActiveSuperAdmin?.(by) === true;
    if (!okConfirmer(c.confirmedByUserId) || !okConfirmer(u.confirmedByUserId)) return out;
    const clientConfirmed = new Set(c.scopes);
    const userConfirmed = new Set(u.scopes);
    for (const s of new Set(input.requested)) {
      if (LOTE3_DANGEROUS_SCOPES.has(s) && registered.has(s) && clientConfirmed.has(s) && userConfirmed.has(s)) out.add(s);
    }
    return out;
  } catch {
    return new Set();
  }
}

/** Compatibilidade: todos os perigosos que a intersecao cliente ∩ IAM (cliente e usuario) libera. */
export async function iamConfirmedDangerousScopes(
  store: IntegrationStore | null | undefined,
  clientId: string | null | undefined,
  userId: string,
  isActiveSuperAdmin?: (userId: string) => boolean
): Promise<Set<string>> {
  return effectiveDangerousScopes(store, { clientId, userId, requested: LOTE3_DANGEROUS_SCOPES, isActiveSuperAdmin });
}

/** Resolvedor padrao a partir da lista de usuarios (snapshot do app). */
export function superAdminResolver(users: ReadonlyArray<{ id: string; roleId?: string | null; active?: boolean }>): (userId: string) => boolean {
  return (id) => users.some((u) => u.id === id && u.active !== false && u.roleId === 'SUPER_ADMIN');
}

/**
 * CISO 14/12c (medio): chave de API com escopo perigoso conferida NO USO (executor e cada requisicao),
 * como o OAuth confere quem confirmou. Vale so se quem criou a chave e SUPER_ADMIN ativo no cadastro
 * ATUAL e diferente do dono da chave. Criador rebaixado/desativado/removido ou igual ao dono => os
 * escopos perigosos da chave deixam de valer (fail-closed); os demais escopos seguem.
 */
export function apiKeyDangerousGrantorOk(
  key: { createdByUserId: string | null | undefined; ownerUserId: string },
  isActiveSuperAdmin: ((userId: string) => boolean) | null | undefined
): boolean {
  const by = String(key.createdByUserId || '');
  if (!by || by === key.ownerUserId || !isActiveSuperAdmin) return false;
  try {
    return isActiveSuperAdmin(by) === true;
  } catch {
    return false;
  }
}

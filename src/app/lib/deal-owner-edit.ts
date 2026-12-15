// ============================================================================
// STI HUB CRM - trava de edição de negócios por proprietário (tela).
// Espelha a regra do servidor (CISO 14/12, sessionDealEditScope/isOwnedBy em
// src/api/router.ts): todos continuam VENDO todos os negócios, mas só o
// proprietário EDITA/EXCLUI (ownerId do negócio = id ou e-mail do usuário).
// Editam qualquer negócio: admin IAM (canManageUsersRbac), escopo TODOS e
// perfis DIRETORIA/SUPER_ADMIN. É só interface: o servidor revalida cada
// PATCH/PUT/DELETE /api/deals/:id e responde 403 DEAL_NOT_OWNER.
// ============================================================================

export const DEAL_NOT_OWNER_CODE = 'DEAL_NOT_OWNER';

/** Mensagem clara mostrada quando o servidor recusa a edição (403 DEAL_NOT_OWNER). */
export const DEAL_NOT_OWNER_MESSAGE =
  'Só o dono deste negócio pode editá-lo. Fale com o responsável ou com um administrador.';

/** Motivo mostrado no tooltip/aviso quando a edição fica desabilitada. */
/** Motivo mostrado quando o perfil não tem permissão de editar negócios (crm.deals_kanban edit). */
export const DEAL_PROFILE_NO_EDIT_HINT =
  'Somente leitura: seu perfil não tem permissão de editar negócios.';

export const DEAL_NOT_OWNER_HINT =
  'Somente leitura: só o dono deste negócio (ou admin/diretoria) pode editá-lo.';

export interface DealEditActor {
  id?: string | null;
  email?: string | null;
  roleId?: string | null;
  scope?: string | null;
  /** Admin IAM da sessão (effectiveActionGuards.canManageUsersRbac). */
  canManageUsersRbac?: boolean | null;
}

/** Mesmo critério de isOwnedBy (src/api/mailbox-routes.ts): ownerId = id ou e-mail, sem diferenciar maiúsculas. */
export function isDealOwnedByActor(ownerId: unknown, actor: Pick<DealEditActor, 'id' | 'email'> | null | undefined): boolean {
  if (!actor) return false;
  const o = String(ownerId || '').trim().toLowerCase();
  if (!o) return false;
  const id = String(actor.id || '').trim().toLowerCase();
  const email = String(actor.email || '').trim().toLowerCase();
  return (id !== '' && o === id) || (email !== '' && o === email);
}

/** Admin IAM, escopo TODOS ou perfil DIRETORIA/SUPER_ADMIN editam qualquer negócio. */
export function canEditAnyDeal(actor: DealEditActor | null | undefined): boolean {
  if (!actor) return false;
  const roleId = String(actor.roleId || '').toUpperCase();
  const scope = String(actor.scope || 'PROPRIOS').toUpperCase();
  return actor.canManageUsersRbac === true || scope === 'TODOS' || roleId === 'DIRETORIA' || roleId === 'SUPER_ADMIN';
}

/**
 * true se o usuário pode editar/excluir ESTE negócio.
 * actor null (sessão ainda não carregada) => false (fail-closed; o servidor decide de qualquer forma).
 */
export function canEditDealAsOwner(
  deal: { ownerId?: string | null } | null | undefined,
  actor: DealEditActor | null | undefined
): boolean {
  if (!actor || !deal) return false;
  if (canEditAnyDeal(actor)) return true;
  return isDealOwnedByActor(deal.ownerId, actor);
}

/** Monta o ator a partir da resposta de GET /api/auth/session (a sessão real, nunca o usuário ativo trocado na tela). */
export function dealEditActorFromSession(session: unknown): DealEditActor | null {
  const s = session as
    | {
        authenticated?: boolean;
        user?: { id?: string | null; email?: string | null; roleId?: string | null; scope?: string | null } | null;
        effectiveActionGuards?: { canManageUsersRbac?: boolean } | null;
      }
    | null
    | undefined;
  if (!s || s.authenticated !== true || !s.user) return null;
  return {
    id: s.user.id ?? null,
    email: s.user.email ?? null,
    roleId: s.user.roleId ?? null,
    scope: s.user.scope ?? null,
    canManageUsersRbac: s.effectiveActionGuards?.canManageUsersRbac === true,
  };
}

/** true se a resposta de erro da API é o 403 DEAL_NOT_OWNER. */
export function isDealNotOwnerError(status: number, body: unknown): boolean {
  if (status !== 403) return false;
  return Boolean(body && typeof body === 'object' && (body as { code?: unknown }).code === DEAL_NOT_OWNER_CODE);
}

/** Troca a mensagem do servidor pela mensagem clara quando o erro é DEAL_NOT_OWNER; senão devolve a original. */
export function dealSaveErrorMessage(status: number, body: unknown, fallback: string): string {
  if (isDealNotOwnerError(status, body)) return DEAL_NOT_OWNER_MESSAGE;
  const serverMsg = body && typeof body === 'object' ? (body as { error?: unknown }).error : undefined;
  return typeof serverMsg === 'string' && serverMsg.trim() ? serverMsg : fallback;
}

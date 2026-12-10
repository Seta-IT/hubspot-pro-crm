// ============================================================================
// STI-hub — CISO 10/12/2026 (Marcello, 14:18 ET): "Somente super admin pode dar privilegio de admin".
// Regras puras (sem I/O), usadas pelo router e pela tela de usuarios:
//  1. So um SUPER_ADMIN atribui papel administrativo ou concede gestao de usuarios (canManageUsersRbac).
//  2. Quem nao e SUPER_ADMIN nao rebaixa, desativa nem edita um SUPER_ADMIN (nem por convite/2FA).
//  3. Ninguem muda o proprio papel nem as proprias permissoes administrativas.
//  4. O ultimo SUPER_ADMIN ativo nao pode ser rebaixado, desativado nem excluido (nem por ele mesmo).
// Papel administrativo = SUPER_ADMIN, ou qualquer papel cuja definicao tenha canManageUsersRbac=true
// (no seed: DIRETORIA), ou usuario com actionGuardsOverride.canManageUsersRbac=true.
// CRM_ADMIN / ERP_ADMIN / Full Control de modulo NAO dao gestao de usuarios e nao contam.
// ============================================================================

export const ADMIN_GRANT_REQUIRES_SUPER_ADMIN = 'ADMIN_GRANT_REQUIRES_SUPER_ADMIN';
export const SUPER_ADMIN_TARGET_PROTECTED = 'SUPER_ADMIN_TARGET_PROTECTED';
export const SELF_PRIVILEGE_CHANGE_FORBIDDEN = 'SELF_PRIVILEGE_CHANGE_FORBIDDEN';
export const LAST_SUPER_ADMIN_PROTECTED = 'LAST_SUPER_ADMIN_PROTECTED';

export type AdminGrantCode =
  | typeof ADMIN_GRANT_REQUIRES_SUPER_ADMIN
  | typeof SUPER_ADMIN_TARGET_PROTECTED
  | typeof SELF_PRIVILEGE_CHANGE_FORBIDDEN
  | typeof LAST_SUPER_ADMIN_PROTECTED;

type Guards = { canManageUsersRbac?: boolean } | null | undefined;

export interface AdminGrantUserLike {
  id?: string;
  email?: string;
  roleId?: string;
  role?: string;
  active?: boolean;
  actionGuardsOverride?: Guards;
}

export interface AdminGrantRoleLike {
  id?: string;
  actionGuards?: Guards;
}

export interface AdminGrantActor {
  id: string;
  email: string;
  isSuperAdmin: boolean;
}

export type AdminGrantDecision = { ok: true } | { ok: false; code: AdminGrantCode; error: string };

const MESSAGES: Record<AdminGrantCode, string> = {
  ADMIN_GRANT_REQUIRES_SUPER_ADMIN: 'Somente um Super Admin pode atribuir papel administrativo ou conceder gestão de usuários (IAM/RBAC).',
  SUPER_ADMIN_TARGET_PROTECTED: 'Somente um Super Admin pode alterar, rebaixar ou desativar outro Super Admin.',
  SELF_PRIVILEGE_CHANGE_FORBIDDEN: 'Você não pode alterar o próprio papel nem as próprias permissões administrativas.',
  LAST_SUPER_ADMIN_PROTECTED: 'Operação bloqueada: o sistema deve manter ao menos 1 Super Admin ativo.',
};

function deny(code: AdminGrantCode): AdminGrantDecision {
  return { ok: false, code, error: MESSAGES[code] };
}

function norm(v: unknown): string {
  return String(v ?? '').trim().toLowerCase();
}

export function isSuperAdminRoleId(roleId: unknown): boolean {
  return String(roleId ?? '').trim().toUpperCase() === 'SUPER_ADMIN';
}

export function roleIsAdministrative(roleId: unknown, roles: readonly AdminGrantRoleLike[]): boolean {
  if (isSuperAdminRoleId(roleId)) return true;
  const id = String(roleId ?? '').trim();
  if (!id) return false;
  const def = roles.find((r) => String(r.id || '') === id);
  return def?.actionGuards?.canManageUsersRbac === true;
}

export function userIsAdministrative(u: AdminGrantUserLike | null | undefined, roles: readonly AdminGrantRoleLike[]): boolean {
  if (!u) return false;
  if (isSuperAdminRoleId(u.roleId)) return true;
  if (u.actionGuardsOverride?.canManageUsersRbac === true) return true;
  return roleIsAdministrative(u.roleId, roles);
}

export function userIsSuperAdmin(u: AdminGrantUserLike | null | undefined): boolean {
  return Boolean(u) && isSuperAdminRoleId(u!.roleId);
}

export function isSameUser(actor: { id?: string; email?: string }, u: AdminGrantUserLike | null | undefined): boolean {
  if (!u) return false;
  const aid = norm(actor.id);
  const aem = norm(actor.email);
  return Boolean((aid && norm(u.id) === aid) || (aem && norm(u.email) === aem));
}

export function countActiveSuperAdmins(users: readonly AdminGrantUserLike[]): number {
  return users.filter((u) => userIsSuperAdmin(u) && u.active !== false).length;
}

function requestedRole(input: Record<string, unknown>): string | undefined {
  const r = input.roleId ?? input.role;
  return r === undefined || r === null || String(r).trim() === '' ? undefined : String(r).trim();
}

function requestedGuard(input: Record<string, unknown>): boolean | undefined {
  const g = input.actionGuardsOverride;
  if (g && typeof g === 'object' && typeof (g as { canManageUsersRbac?: unknown }).canManageUsersRbac === 'boolean') {
    return (g as { canManageUsersRbac: boolean }).canManageUsersRbac;
  }
  return undefined;
}

/**
 * Criacao ou edicao de usuario (POST /api/admin/users, PUT/PATCH /api/admin/users/:id, override IAM cru).
 * `existing` = registro atual (null na criacao); `input` = corpo enviado; `users` = todos os usuarios (ultimo super).
 */
export function evaluateUserPrivilegeChange(args: {
  actor: AdminGrantActor;
  existing: AdminGrantUserLike | null;
  input: Record<string, unknown>;
  users: readonly AdminGrantUserLike[];
  roles: readonly AdminGrantRoleLike[];
  /** Patch parcial (ex.: reset-mfa) que nao mexe em papel, mas edita o usuario. */
  touchesSecurityCredentials?: boolean;
}): AdminGrantDecision {
  const { actor, existing, input, users, roles } = args;
  const reqRole = requestedRole(input);
  const reqGuard = requestedGuard(input);
  const reqActive = typeof input.active === 'boolean' ? (input.active as boolean) : undefined;

  const beforeRole = existing ? String(existing.roleId || '') : '';
  const roleChanges = Boolean(existing && reqRole !== undefined && reqRole !== beforeRole);
  const beforeGuard = existing?.actionGuardsOverride?.canManageUsersRbac === true;
  const guardChanges = reqGuard !== undefined && reqGuard !== beforeGuard && Boolean(existing);
  const activeChanges = Boolean(existing && reqActive !== undefined && reqActive !== (existing.active !== false));

  const afterRole = reqRole !== undefined ? reqRole : beforeRole || 'VENDEDOR_SALES';
  const afterGuard = reqGuard !== undefined ? reqGuard : existing ? beforeGuard : false;
  const afterAdmin = isSuperAdminRoleId(afterRole) || afterGuard || roleIsAdministrative(afterRole, roles);
  const beforeAdmin = existing ? userIsAdministrative(existing, roles) : false;
  const grantsAdmin = afterAdmin && !beforeAdmin;
  const revokesAdmin = beforeAdmin && !afterAdmin;

  const targetIsSuper = userIsSuperAdmin(existing);
  const self = isSameUser(actor, existing);

  // 4. Ultimo SUPER_ADMIN ativo: nao pode ser rebaixado nem desativado.
  if (targetIsSuper && existing && existing.active !== false) {
    const losesSuper = (roleChanges && !isSuperAdminRoleId(afterRole)) || (activeChanges && reqActive === false);
    if (losesSuper && countActiveSuperAdmins(users) <= 1) return deny(LAST_SUPER_ADMIN_PROTECTED);
  }

  if (!actor.isSuperAdmin) {
    // 2. Alvo SUPER_ADMIN: nenhuma edicao por nao-super (papel, ativo, 2FA, dados).
    if (targetIsSuper) return deny(SUPER_ADMIN_TARGET_PROTECTED);
    // 1. Conceder privilegio administrativo (criar admin ou promover).
    if (grantsAdmin) return deny(ADMIN_GRANT_REQUIRES_SUPER_ADMIN);
    // Retirar privilegio administrativo de admin nao-super (ex.: rebaixar DIRETORIA) tambem e mexer em admin.
    if (revokesAdmin) return deny(ADMIN_GRANT_REQUIRES_SUPER_ADMIN);
  }

  // 3. Ninguem muda o proprio papel nem as proprias permissoes administrativas. Excecao: SUPER_ADMIN
  //    pode se rebaixar se houver outro SUPER_ADMIN ativo (ultimo super ja bloqueado acima).
  if (self && (roleChanges || guardChanges) && !(actor.isSuperAdmin && targetIsSuper)) {
    return deny(SELF_PRIVILEGE_CHANGE_FORBIDDEN);
  }
  if (self && targetIsSuper && activeChanges && reqActive === false) return deny(SELF_PRIVILEGE_CHANGE_FORBIDDEN);

  return { ok: true };
}

/** Exclusao de usuario. */
export function evaluateUserDeletion(args: {
  actor: AdminGrantActor;
  target: AdminGrantUserLike | null;
  users: readonly AdminGrantUserLike[];
}): AdminGrantDecision {
  const { actor, target, users } = args;
  if (!target) return { ok: true };
  if (userIsSuperAdmin(target) && target.active !== false && countActiveSuperAdmins(users) <= 1) {
    return deny(LAST_SUPER_ADMIN_PROTECTED);
  }
  if (!actor.isSuperAdmin && userIsSuperAdmin(target)) return deny(SUPER_ADMIN_TARGET_PROTECTED);
  if (isSameUser(actor, target) && userIsSuperAdmin(target)) return deny(SELF_PRIVILEGE_CHANGE_FORBIDDEN);
  return { ok: true };
}

/** Convite / reset de 2FA sobre um usuario: nao-super nao mexe em SUPER_ADMIN. */
export function evaluateCredentialActionOnUser(args: {
  actor: AdminGrantActor;
  target: AdminGrantUserLike | null;
}): AdminGrantDecision {
  if (!args.actor.isSuperAdmin && userIsSuperAdmin(args.target)) return deny(SUPER_ADMIN_TARGET_PROTECTED);
  return { ok: true };
}

/** PUT/PATCH /api/admin/roles/:id (matriz RBAC): so SUPER_ADMIN mexe em canManageUsersRbac ou no papel SUPER_ADMIN. */
export function evaluateRoleDefinitionChange(args: {
  actor: AdminGrantActor;
  roleId: string;
  existingRole: AdminGrantRoleLike | null;
  patch: Record<string, unknown>;
}): AdminGrantDecision {
  const { actor, roleId, existingRole, patch } = args;
  if (actor.isSuperAdmin) return { ok: true };
  if (isSuperAdminRoleId(roleId)) return deny(SUPER_ADMIN_TARGET_PROTECTED);
  const g = patch.actionGuards;
  if (g && typeof g === 'object' && Object.prototype.hasOwnProperty.call(g, 'canManageUsersRbac')) {
    const next = (g as { canManageUsersRbac?: unknown }).canManageUsersRbac === true;
    const prev = existingRole?.actionGuards?.canManageUsersRbac === true;
    if (next !== prev) return deny(ADMIN_GRANT_REQUIRES_SUPER_ADMIN);
  }
  return { ok: true };
}

/** Tela: opcoes de papel que nao-super pode escolher (esconde as administrativas, mantendo a atual do alvo). */
export function selectableRoleIdsForActor(
  actor: { isSuperAdmin: boolean },
  roles: readonly AdminGrantRoleLike[],
  currentRoleId?: string
): string[] {
  return roles
    .map((r) => String(r.id || ''))
    .filter((id) => actor.isSuperAdmin || !roleIsAdministrative(id, roles) || id === currentRoleId);
}

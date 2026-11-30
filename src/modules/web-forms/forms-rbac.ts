// Permissões de Formulários Web: fail-closed. Sem matriz do item, sem acesso.
import type { CrudPermissionFlags } from '../../app/lib/rbac';

export const WEB_FORMS_ITEM_ID = 'crm.marketing_lists_scoring_forms' as const;

export type WebFormsActor = {
  crmItemPermissions?: Record<string, CrudPermissionFlags>;
  itemPermissions?: Record<string, CrudPermissionFlags>;
  moduleAccess?: { MARKETING_FORMS?: boolean };
} | null | undefined;

type PermSource = {
  crmItemPermissions?: Record<string, CrudPermissionFlags>;
  itemPermissions?: Record<string, CrudPermissionFlags>;
  moduleAccess?: unknown;
} | null | undefined;

function marketingFlag(source: PermSource): boolean | undefined {
  const access = source?.moduleAccess as { MARKETING_FORMS?: boolean } | undefined;
  return access?.MARKETING_FORMS;
}

function itemFlags(user: WebFormsActor): CrudPermissionFlags | undefined {
  return user?.crmItemPermissions?.[WEB_FORMS_ITEM_ID] || user?.itemPermissions?.[WEB_FORMS_ITEM_ID];
}

function moduleAllows(user: WebFormsActor): boolean {
  if (!user) return false;
  if (user.moduleAccess && user.moduleAccess.MARKETING_FORMS === false) return false;
  return true;
}

/** Sem permissão explícita de visualização = negado. */
export function canViewWebForms(user: WebFormsActor): boolean {
  if (!moduleAllows(user)) return false;
  return itemFlags(user)?.view === true;
}

/** Criar e editar (PATCH/POST). Sem edit explícito = negado. */
export function canEditWebForms(user: WebFormsActor): boolean {
  if (!moduleAllows(user)) return false;
  return itemFlags(user)?.edit === true;
}

/** Excluir (DELETE). Sem delete explícito = negado. */
export function canDeleteWebForms(user: WebFormsActor): boolean {
  if (!moduleAllows(user)) return false;
  return itemFlags(user)?.delete === true;
}

export type WebFormsAction = 'view' | 'edit' | 'delete';

export function canAccessWebForms(user: WebFormsActor, action: WebFormsAction): boolean {
  if (action === 'view') return canViewWebForms(user);
  if (action === 'edit') return canEditWebForms(user);
  return canDeleteWebForms(user);
}

export function mergeWebFormsActor(user: PermSource, role?: PermSource): NonNullable<WebFormsActor> {
  return {
    crmItemPermissions: {
      ...(role?.crmItemPermissions || {}),
      ...(role?.itemPermissions || {}),
      ...(user?.crmItemPermissions || {}),
      ...(user?.itemPermissions || {}),
    },
    itemPermissions: {
      ...(role?.itemPermissions || {}),
      ...(user?.itemPermissions || {}),
    },
    moduleAccess: {
      MARKETING_FORMS: marketingFlag(user) ?? marketingFlag(role),
    },
  };
}

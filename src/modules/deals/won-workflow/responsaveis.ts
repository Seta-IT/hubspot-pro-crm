// ============================================================================
// Fluxo de ganho: quem é o responsável de cada papel (18/12/2026).
// No ClickUp, os cards de "Negócios Fechados" saem com a Evelyn (financeiro) e o Gustavo (operação),
// e a automação de Pendências chama o Marcelo (gestão). Aqui o papel vira um usuário do STI-hub:
//   VENDEDOR   = dono do negócio (vendedor da proposta);
//   OPERACAO, FINANCEIRO, GESTAO = e-mail configurado (padrão abaixo, ajustável pela variável
//   STI_WON_WORKFLOW_RESPONSAVEIS="OPERACAO=a@x.com;FINANCEIRO=b@x.com;GESTAO=c@x.com").
// Sem usuário ativo correspondente, o papel fica sem nome e ninguém é avisado por ele.
// ============================================================================
import { resolverUsuario, type UsuarioNotificavel } from '../../notificacoes/destinatarios';
import type { WonWorkflowAssigneeRole } from './definition';

export type WonWorkflowStaffRole = Exclude<WonWorkflowAssigneeRole, 'VENDEDOR'>;

export const WON_WORKFLOW_DEFAULT_STAFF: Readonly<Record<WonWorkflowStaffRole, string>> = Object.freeze({
  OPERACAO: 'gustavo.galdino@setatelecom.com.br',
  FINANCEIRO: 'evelyn.ternero@setatelecom.com.br',
  GESTAO: 'marcelo@setatelecom.com.br',
});

/** Referência (e-mail, id ou nome) de cada papel da equipe, com a variável de ambiente por cima do padrão. */
export function wonWorkflowStaffRefs(env: Record<string, string | undefined> = process.env): Record<WonWorkflowStaffRole, string> {
  const out: Record<WonWorkflowStaffRole, string> = { ...WON_WORKFLOW_DEFAULT_STAFF };
  const raw = String(env.STI_WON_WORKFLOW_RESPONSAVEIS || '').trim();
  if (!raw) return out;
  for (const part of raw.split(/[;\n]/)) {
    const [k, ...rest] = part.split('=');
    const key = String(k || '').trim().toUpperCase() as WonWorkflowStaffRole;
    const value = rest.join('=').trim();
    if ((key === 'OPERACAO' || key === 'FINANCEIRO' || key === 'GESTAO') && value) out[key] = value.slice(0, 200);
  }
  return out;
}

export interface WonWorkflowResponsavel {
  role: WonWorkflowAssigneeRole;
  /** Nome do usuário ativo, ou null quando ninguém corresponde. */
  name: string | null;
  /** Referência usada para avisar (id do usuário). */
  userId: string | null;
}

/** Nome e usuário de cada papel para um fluxo (vendedor = dono do negócio). */
export function resolveWonWorkflowResponsaveis(
  usuarios: UsuarioNotificavel[],
  owner: { id: string | null; name: string },
  env: Record<string, string | undefined> = process.env
): Record<WonWorkflowAssigneeRole, WonWorkflowResponsavel> {
  const refs = wonWorkflowStaffRefs(env);
  const staff = (role: WonWorkflowStaffRole): WonWorkflowResponsavel => {
    const u = resolverUsuario(usuarios, refs[role]);
    return { role, name: u ? String(u.name || u.email || '') || null : null, userId: u ? u.id : null };
  };
  const ownerUser = resolverUsuario(usuarios, owner.id) || resolverUsuario(usuarios, owner.name);
  return {
    VENDEDOR: { role: 'VENDEDOR', name: ownerUser?.name || owner.name || null, userId: ownerUser?.id || owner.id || null },
    OPERACAO: staff('OPERACAO'),
    FINANCEIRO: staff('FINANCEIRO'),
    GESTAO: staff('GESTAO'),
  };
}

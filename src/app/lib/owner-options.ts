/**
 * Responsaveis comerciais oficiais (lista usada pelos seletores do front). Modulo sem React para
 * poder ser usado tambem pelo servidor (Pacote G: validacao de ownerName atribuido).
 */
export const SETA_OWNER_OPTIONS: string[] = [
  'Marcelo Lopes Mira',
  'Evelyn Ternero Seta Telecom',
  'Contato Seta Telecom',
  'Roberto Carquejo (Inativo)',
  '(Inside) Gabriel Lopes (Inativo)',
  'Felipe Seta (Inativo)',
];

/**
 * Opções do seletor "Responsável" de tarefa: o usuário logado sempre aparece (primeiro) e as
 * oficiais ativas vêm depois, sem repetir. Sem usuário carregado, só as oficiais ativas.
 */
export function taskAssigneeOptions(currentUserName?: string | null): string[] {
  const base = SETA_OWNER_OPTIONS.filter((o) => !o.includes('Inativo'));
  const me = String(currentUserName || '').trim();
  if (!me) return base;
  const key = (v: string) => v.trim().toLowerCase();
  return [me, ...base.filter((o) => key(o) !== key(me))];
}

// ============================================================================
// STI-hub — Caixa de notificações: quem recebe.
// Os registros guardam o responsável de jeitos diferentes (id do usuário, e-mail ou nome:
// tarefa.assignedTo, negocio.ownerId, chamado.assignee, proposta.sellerEmail/sellerName).
// Aqui tudo vira o id do usuário ativo do STI-hub. Sem correspondência única, ninguém recebe.
// ============================================================================

export interface UsuarioNotificavel {
  id: string;
  name?: string;
  email?: string;
  active?: boolean;
}

export const normalizarNome = (s: unknown) =>
  String(s ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

/** Usuário ativo para uma referência (id, e-mail ou nome completo). null se não houver ou se for ambígua. */
export function resolverUsuario(usuarios: UsuarioNotificavel[], ref: unknown): UsuarioNotificavel | null {
  const alvo = normalizarNome(ref);
  if (!alvo) return null;
  const ativos = usuarios.filter((u) => u && u.id && u.active !== false);
  const porId = ativos.find((u) => normalizarNome(u.id) === alvo);
  if (porId) return porId;
  const porEmail = ativos.filter((u) => normalizarNome(u.email) === alvo);
  if (porEmail.length === 1) return porEmail[0];
  const porNome = ativos.filter((u) => normalizarNome(u.name) === alvo);
  return porNome.length === 1 ? porNome[0] : null;
}

/** Ids únicos dos usuários para as referências, sem o autor da ação (ninguém é avisado do que fez). */
export function resolverDestinatarios(
  usuarios: UsuarioNotificavel[],
  refs: unknown[],
  ator?: { id?: string | null; email?: string | null; name?: string | null } | null,
): string[] {
  const atorUsuario = ator ? resolverUsuario(usuarios, ator.id) || resolverUsuario(usuarios, ator.email) : null;
  const out = new Set<string>();
  for (const ref of refs) {
    const u = resolverUsuario(usuarios, ref);
    if (u && u.id !== atorUsuario?.id) out.add(u.id);
  }
  return [...out];
}

const BORDA_ANTES = /(^|[^\p{L}\p{N}_.@-])@$/u;

/**
 * Menções num texto livre (nota, comentário interno): "@Nome Sobrenome", "@email@seta..." ou
 * "@Primeiro" quando só um usuário ativo tem esse primeiro nome. Não diferencia acento nem caixa.
 */
export function mencoesNoTexto(usuarios: UsuarioNotificavel[], texto: unknown): string[] {
  const bruto = String(texto ?? '');
  if (!bruto.includes('@')) return [];
  const t = normalizarNome(bruto);
  const ativos = usuarios.filter((u) => u && u.id && u.active !== false);
  const primeiros = new Map<string, number>();
  for (const u of ativos) {
    const p = normalizarNome(u.name).split(' ')[0];
    if (p) primeiros.set(p, (primeiros.get(p) || 0) + 1);
  }
  const achou = (termo: string) => {
    if (!termo) return false;
    let i = t.indexOf(`@${termo}`);
    while (i >= 0) {
      const antes = t.slice(0, i + 1);
      const depois = t.charAt(i + 1 + termo.length);
      if (BORDA_ANTES.test(antes) && !/[\p{L}\p{N}_]/u.test(depois)) return true;
      i = t.indexOf(`@${termo}`, i + 1);
    }
    return false;
  };
  const out = new Set<string>();
  for (const u of ativos) {
    const nome = normalizarNome(u.name);
    const email = normalizarNome(u.email);
    const primeiro = nome.split(' ')[0];
    if (achou(nome) || achou(email) || (primeiro && primeiros.get(primeiro) === 1 && achou(primeiro))) out.add(u.id);
  }
  return [...out];
}

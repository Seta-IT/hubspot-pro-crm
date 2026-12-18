// ============================================================================
// STI-hub — Caixa de notificações por usuário (18/12/2026).
// Pedido do Marcelo: "cria uma caixa de entrada de notificações para cada user".
// Cada usuário recebe só o que é dele: tarefa ou negócio atribuído, chamado atribuído,
// resposta do cliente, proposta aberta ou aceita pelo cliente e menções (@nome).
// Tabela própria (crm_notificacoes), fora do crm_state_v1: ler o sino não carrega o estado.
// ============================================================================

export const TIPOS_NOTIFICACAO = [
  'tarefa_atribuida',
  'negocio_atribuido',
  'chamado_atribuido',
  'chamado_resposta_cliente',
  'proposta_visualizada',
  'proposta_aceita',
  'mencao',
  'chat_mensagem',
  'sistema',
] as const;
export type TipoNotificacao = (typeof TIPOS_NOTIFICACAO)[number];

export const ROTULO_TIPO: Record<TipoNotificacao, string> = {
  tarefa_atribuida: 'Tarefa',
  negocio_atribuido: 'Negócio',
  chamado_atribuido: 'Chamado',
  chamado_resposta_cliente: 'Resposta do cliente',
  proposta_visualizada: 'Proposta aberta',
  proposta_aceita: 'Proposta aceita',
  mencao: 'Menção',
  chat_mensagem: 'Chat',
  sistema: 'Aviso',
};

/** Para onde a notificação leva ao clicar (aberto pelo próprio STI-hub, nunca uma URL livre). */
export type TipoLink = 'negocio' | 'contato' | 'empresa' | 'chamado' | 'proposta' | 'tarefa';
export interface LinkNotificacao {
  tipo: TipoLink;
  id: string;
}

export interface Notificacao {
  id: string;
  tipo: TipoNotificacao;
  titulo: string;
  corpo: string;
  link: LinkNotificacao | null;
  atorNome: string | null;
  criadaEm: string;
  lidaEm: string | null;
}

/** Linha a gravar: `para` já resolvido para o id do usuário do STI-hub. */
export interface NovaNotificacao {
  para: string;
  tipo: TipoNotificacao;
  titulo: string;
  corpo?: string;
  link?: LinkNotificacao | null;
  atorUid?: string | null;
  atorNome?: string | null;
  /** Deduplicação por usuário (ex.: "proposta_aceita:<id>"). Repetir a chave não cria outra. */
  chave?: string | null;
}

export const LIMITES_NOTIFICACAO = {
  maxPorUsuario: 500,
  maxTitulo: 160,
  maxCorpo: 400,
  maxListagem: 100,
} as const;

const TIPOS_LINK: readonly TipoLink[] = ['negocio', 'contato', 'empresa', 'chamado', 'proposta', 'tarefa'];
const ID_SEGURO = /^[A-Za-z0-9_.:@-]{1,120}$/;

export function linkValido(l: unknown): LinkNotificacao | null {
  if (!l || typeof l !== 'object') return null;
  const tipo = (l as { tipo?: unknown }).tipo;
  const id = String((l as { id?: unknown }).id ?? '').trim();
  if (!TIPOS_LINK.includes(tipo as TipoLink) || !ID_SEGURO.test(id)) return null;
  return { tipo: tipo as TipoLink, id };
}

export function tipoValido(t: unknown): t is TipoNotificacao {
  return TIPOS_NOTIFICACAO.includes(t as TipoNotificacao);
}

const corta = (s: unknown, n: number) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** Normaliza textos e link antes de gravar. null = linha inválida (sem destinatário/tipo/título). */
export function sanearNova(n: NovaNotificacao): NovaNotificacao | null {
  const para = String(n.para || '').trim();
  const titulo = corta(n.titulo, LIMITES_NOTIFICACAO.maxTitulo);
  if (!para || !titulo || !tipoValido(n.tipo)) return null;
  return {
    para,
    tipo: n.tipo,
    titulo,
    corpo: corta(n.corpo, LIMITES_NOTIFICACAO.maxCorpo),
    link: linkValido(n.link),
    atorUid: n.atorUid ? String(n.atorUid).slice(0, 120) : null,
    atorNome: n.atorNome ? corta(n.atorNome, 120) : null,
    chave: n.chave ? String(n.chave).slice(0, 200) : null,
  };
}

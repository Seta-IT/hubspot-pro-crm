// ============================================================================
// STI-hub — Caixa de notificações: fila por requisição.
// As rotas do roteador (síncronas na maior parte) só ENFILEIRAM o evento. Ao fim da requisição,
// se a resposta deu certo (2xx/3xx), a fila é entregue de uma vez; se falhou, é descartada
// (nada de "tarefa atribuída" de uma gravação que não aconteceu). Uma falha ao gravar a
// notificação nunca muda a resposta da rota.
// ============================================================================
import { AsyncLocalStorage } from 'node:async_hooks';
import { resolverDestinatarios, type UsuarioNotificavel } from './destinatarios';
import { getNotificacoesStore, type NotificacoesStore } from './store';
import type { LinkNotificacao, NovaNotificacao, TipoNotificacao } from './tipos';

/** Evento antes de resolver os destinatários (refs = id, e-mail ou nome do usuário). */
export interface EventoNotificacao {
  para: unknown[];
  tipo: TipoNotificacao;
  titulo: string;
  corpo?: string;
  link?: LinkNotificacao | null;
  ator?: { id?: string | null; email?: string | null; name?: string | null } | null;
  /** Deduplicação por usuário. */
  chave?: string | null;
}

const fila = new AsyncLocalStorage<EventoNotificacao[]>();

/** Roda `fn` com uma fila própria; entrega o que foi enfileirado se `ok(resultado)`. */
export async function comFilaDeNotificacoes<T>(
  fn: () => Promise<T>,
  ok: (r: T) => boolean,
  entregar: (eventos: EventoNotificacao[]) => Promise<void>,
): Promise<T> {
  const eventos: EventoNotificacao[] = [];
  const r = await fila.run(eventos, fn);
  if (eventos.length && ok(r)) {
    try {
      await entregar(eventos.splice(0));
    } catch (e) {
      console.error('[notificacoes] falha ao entregar', e instanceof Error ? e.message : 'erro');
    }
  }
  return r;
}

/**
 * Enfileira na requisição atual. Fora de uma requisição (cron, script), devolve false e quem
 * chamou decide (ex.: `entregarNotificacoes` direto).
 */
export function enfileirarNotificacao(evento: EventoNotificacao): boolean {
  const atual = fila.getStore();
  if (!atual) return false;
  atual.push(evento);
  return true;
}

/** Resolve destinatários e grava. Nunca lança. Devolve quantas linhas foram criadas. */
export async function entregarNotificacoes(
  usuarios: UsuarioNotificavel[],
  eventos: EventoNotificacao[],
  store: NotificacoesStore = getNotificacoesStore(),
): Promise<number> {
  const linhas: NovaNotificacao[] = [];
  for (const ev of eventos) {
    const atorUid = ev.ator ? resolverDestinatarios(usuarios, [ev.ator.id, ev.ator.email], null)[0] || null : null;
    for (const para of resolverDestinatarios(usuarios, ev.para, ev.ator)) {
      linhas.push({
        para,
        tipo: ev.tipo,
        titulo: ev.titulo,
        corpo: ev.corpo,
        link: ev.link || null,
        atorUid,
        atorNome: ev.ator?.name || null,
        chave: ev.chave || null,
      });
    }
  }
  if (!linhas.length) return 0;
  try {
    return await store.inserir(linhas);
  } catch (e) {
    console.error('[notificacoes] falha ao gravar', e instanceof Error ? e.message : 'erro');
    return 0;
  }
}

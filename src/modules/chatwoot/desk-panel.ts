// ============================================================================
// STI-hub — Chatwoot + Desk Service (17/12/2026): bloco "Chamado" do painel na conversa.
//   chamado       GET  /api/chatwoot/chamado?conversa=<id>   chamado ligado (ou a fila sugerida)
//   abrir-chamado POST /api/chatwoot/abrir-chamado            { conversationId, pipeline, fila }
// Só agente do Chatwoot (mesmo e-mail) com o módulo Chamados no STI-hub.
// ============================================================================
import { ChatwootError, type ChatwootClient } from './client';
import { deskTarget, routeConversation, type DeskRule } from './desk-config';
import type { ChatwootDeskStore, DeskTicketLite } from './desk-store';
import { syncConversation, type DeskSyncDeps } from './desk-sync';
import { SETADESK_FIN_QUEUES, SETADESK_TEC_QUEUES } from '../../app/lib/setadesk-queues';

export interface DeskPanelDeps {
  cw: ChatwootClient;
  /** null = sem banco (o bloco avisa e não abre chamado). */
  store: ChatwootDeskStore | null;
  rules: DeskRule[];
  user: { email: string; name: string; chamados: boolean };
  isAgent(email: string): Promise<boolean>;
  resolveContact?: DeskSyncDeps['resolveContact'];
}

interface Resp {
  status: number;
  body: Record<string, unknown>;
}

const err = (status: number, code: string, error: string): Resp => ({ status, body: { error, code } });

function conversaId(v: unknown): number | null {
  const n = typeof v === 'number' ? v : /^\d{1,12}$/.test(String(v ?? '')) ? Number(v) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

const STATUS_PT: Record<string, string> = {
  OPEN: 'Aberto',
  IN_PROGRESS: 'Em andamento',
  WAITING_CUSTOMER: 'Aguardando cliente',
  RESOLVED: 'Resolvido',
  CLOSED: 'Fechado',
};

function chamadoDto(t: DeskTicketLite) {
  return {
    id: t.id,
    key: t.key,
    assunto: t.subject,
    status: t.status,
    statusTexto: STATUS_PT[t.status] || t.status,
    fila: t.queue,
    pipeline: t.pipelineId === 'pl-fin' ? 'FIN' : 'TEC',
    noLixo: Boolean(t.deletedAt),
    url: `/?chamado=${encodeURIComponent(t.id)}`,
  };
}

async function portao(deps: DeskPanelDeps): Promise<Resp | null> {
  if (!deps.user.chamados) return err(403, 'MODULO_CHAMADOS', 'Seu usuário não tem acesso ao Desk Service.');
  const email = String(deps.user.email || '').trim().toLowerCase();
  if (!email || !(await deps.isAgent(email))) {
    return err(403, 'CHATWOOT_NAO_AGENTE', 'Seu e-mail do STI-hub não é agente no Chatwoot.');
  }
  if (!deps.store) return err(503, 'SEM_BANCO', 'O Desk Service precisa do banco de dados para ligar conversas.');
  return null;
}

const filas = { TEC: [...SETADESK_TEC_QUEUES], FIN: [...SETADESK_FIN_QUEUES] };

export async function chamadoDaConversa(conversaRaw: unknown, deps: DeskPanelDeps): Promise<Resp> {
  const id = conversaId(conversaRaw);
  if (!id) return err(400, 'ENTRADA_INVALIDA', 'Conversa inválida.');
  const negado = await portao(deps);
  if (negado) return negado;
  const link = await deps.store!.getLinkByConversation(id);
  let sugestao = null;
  if (!link || link.ticket.deletedAt || link.ticket.status === 'CLOSED') {
    try {
      const conv = await deps.cw.getConversation(id);
      const alvo = routeConversation(deps.rules, conv);
      sugestao = alvo ? { pipeline: alvo.prefix, fila: alvo.queue } : null;
    } catch (e) {
      if (e instanceof ChatwootError) return err(e.status, e.code, e.message);
      throw e;
    }
  }
  return { status: 200, body: { data: { conversa: id, chamado: link ? chamadoDto(link.ticket) : null, sugestao, filas } } };
}

export async function abrirChamado(body: any, deps: DeskPanelDeps): Promise<Resp> {
  const id = conversaId(body?.conversationId);
  const pipeline = body?.pipeline === 'FIN' ? 'FIN' : body?.pipeline === 'TEC' ? 'TEC' : null;
  if (!id || !pipeline) return err(400, 'ENTRADA_INVALIDA', 'Informe a conversa e o pipeline (TEC ou FIN).');
  const alvo = deskTarget(pipeline, typeof body?.fila === 'string' ? body.fila : null);
  if (!alvo) return err(400, 'FILA_INVALIDA', 'Fila inválida para esse pipeline.');
  const negado = await portao(deps);
  if (negado) return negado;
  const atual = await deps.store!.getLinkByConversation(id);
  if (atual && !atual.ticket.deletedAt && atual.ticket.status !== 'CLOSED') {
    return { status: 200, body: { data: { chamado: chamadoDto(atual.ticket), criado: false } } };
  }
  let conv, msgs;
  try {
    conv = await deps.cw.getConversation(id);
    msgs = await deps.cw.listMessages(id);
  } catch (e) {
    if (e instanceof ChatwootError) return err(e.status, e.code, e.message);
    throw e;
  }
  const r = await syncConversation(conv, msgs, { cw: deps.cw, store: deps.store!, rules: deps.rules, auto: false, resolveContact: deps.resolveContact }, { forceTarget: alvo, actor: deps.user.email });
  if (r.action !== 'SYNCED') return err(409, 'NAO_ABERTO', 'Não consegui abrir o chamado.');
  const link = await deps.store!.getLinkByConversation(id);
  return { status: 201, body: { data: { chamado: link ? chamadoDto(link.ticket) : { id: r.ticketId, key: r.ticketKey }, criado: r.created } } };
}

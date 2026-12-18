// ============================================================================
// STI-hub — Caixa de notificações: API do próprio usuário (/api/notificacoes).
//   GET    /api/notificacoes?filtro=todas|nao_lidas&limite=30&antes=<iso>  lista + não lidas
//   GET    /api/notificacoes/contagem                                     só o número do sino
//   POST   /api/notificacoes/lidas                                        marca todas como lidas
//   PATCH  /api/notificacoes/:id   { lida: boolean }                      marca/desmarca uma
//   DELETE /api/notificacoes/:id                                          apaga uma
// Sempre o dono da sessão: não há parâmetro de usuário.
// ============================================================================
import type { NotificacoesStore } from './store';

export interface ApiNotificacoesReq {
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  segs: string[];
  query: URLSearchParams;
  body?: unknown;
}

export interface ApiNotificacoesRes {
  status: number;
  body: Record<string, unknown>;
}

const ID = /^ntf-[a-z0-9]{1,16}-[a-f0-9]{10}$/;

export async function handleNotificacoesApi(req: ApiNotificacoesReq, uid: string, store: NotificacoesStore): Promise<ApiNotificacoesRes> {
  const [alvo, ...extra] = req.segs.filter(Boolean);

  if (!alvo) {
    if (req.method !== 'GET') return { status: 405, body: { error: 'Método não permitido.' } };
    const filtro = req.query.get('filtro') === 'nao_lidas' ? 'nao_lidas' : 'todas';
    const limite = Number(req.query.get('limite') || 30);
    const r = await store.listar(uid, { filtro, limite, antesDe: req.query.get('antes') });
    return { status: 200, body: { data: r.itens, naoLidas: r.naoLidas, proximo: r.proximo } };
  }

  if (extra.length > 0) return { status: 404, body: { error: 'Rota não encontrada.' } };

  if (alvo === 'contagem') {
    if (req.method !== 'GET') return { status: 405, body: { error: 'Método não permitido.' } };
    return { status: 200, body: { naoLidas: await store.contarNaoLidas(uid) } };
  }

  if (alvo === 'lidas') {
    if (req.method !== 'POST') return { status: 405, body: { error: 'Método não permitido.' } };
    const n = await store.marcarTodasLidas(uid);
    return { status: 200, body: { marcadas: n, naoLidas: 0 } };
  }

  if (!ID.test(alvo) ) return { status: 404, body: { error: 'Notificação não encontrada.' } };
  if (req.method === 'PATCH' || req.method === 'PUT') {
    const lida = (req.body as { lida?: unknown } | undefined)?.lida;
    if (typeof lida !== 'boolean') return { status: 400, body: { error: 'Informe "lida" (true ou false).', code: 'ENTRADA_INVALIDA' } };
    const ok = await store.marcarLida(uid, alvo, lida);
    if (!ok) return { status: 404, body: { error: 'Notificação não encontrada.' } };
    return { status: 200, body: { ok: true, naoLidas: await store.contarNaoLidas(uid) } };
  }
  if (req.method === 'DELETE') {
    const ok = await store.apagar(uid, alvo);
    if (!ok) return { status: 404, body: { error: 'Notificação não encontrada.' } };
    return { status: 200, body: { ok: true, naoLidas: await store.contarNaoLidas(uid) } };
  }
  return { status: 405, body: { error: 'Método não permitido.' } };
}

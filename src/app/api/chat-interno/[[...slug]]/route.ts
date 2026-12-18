// STI-hub — Chat interno da equipe: /api/chat-interno/* (sessão MFA do usuário; regras em modules/chat-interno/api).
import type { NextRequest } from 'next/server';
import { jsonAssistente, sessaoAssistente } from '../../assistente/_sessao';
import { origemMutacaoPermitida } from '../../../../modules/assistente/origem';
import { readBodyWithCap } from '../../../lib/bridge-body-limit';
import { handleChatApi, type ChatApiReq } from '../../../../modules/chat-interno/api';
import { getChatStore } from '../../../../modules/chat-interno/store';
import { carregarDiretorioChat } from '../../../../modules/chat-interno/diretorio';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_BODY = 32_000;

type Ctx = { params: { slug?: string[] } };

async function h(req: NextRequest, ctx: Ctx) {
  const s = sessaoAssistente(req);
  if (!s) return jsonAssistente(401, { error: 'Sessão corporativa STI-hub com MFA obrigatória.', code: 'MFA_AUTH_REQUIRED' });
  const method = req.method.toUpperCase() as ChatApiReq['method'];
  let body: unknown = undefined;
  if (method !== 'GET') {
    if (!origemMutacaoPermitida(req.headers.get('origin'), new URL(req.url).origin)) return jsonAssistente(403, { error: 'Origem não permitida.', code: 'ORIGEM' });
    const capped = await readBodyWithCap(req, MAX_BODY);
    if (!capped.ok) return jsonAssistente(413, { error: 'Mensagem grande demais.', code: 'BODY_TOO_LARGE' });
    try {
      body = capped.text ? JSON.parse(capped.text) : undefined;
    } catch {
      return jsonAssistente(400, { error: 'JSON inválido.', code: 'ENTRADA_INVALIDA' });
    }
  }
  try {
    const out = await handleChatApi(
      { method, segs: ctx.params?.slug || [], query: new URL(req.url).searchParams, body },
      { uid: s.user.uid, name: s.user.name },
      getChatStore(),
      () => carregarDiretorioChat(),
    );
    return jsonAssistente(out.status, out.body);
  } catch (e) {
    console.error('[chat-interno] erro', e instanceof Error ? e.message : 'erro');
    return jsonAssistente(500, { error: 'Erro interno.', code: 'ERRO_INTERNO' });
  }
}

export const GET = h;
export const POST = h;
export const PATCH = h;

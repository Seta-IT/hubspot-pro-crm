// STI-hub — Caixa de notificações do usuário (sessão MFA). Não carrega o crm_state_v1:
// o sino consulta só a tabela crm_notificacoes, filtrada pelo uid da sessão.
import { NextRequest, NextResponse } from 'next/server';
import { verifyStiHubSessionToken } from '../../../lib/auth';
import { isSessionTokenRevoked } from '../../../lib/session-revocation';
import { readBodyWithCap } from '../../../lib/bridge-body-limit';
import { origemMutacaoPermitida } from '../../../../modules/assistente/origem';
import { getNotificacoesStore } from '../../../../modules/notificacoes/store';
import { handleNotificacoesApi, type ApiNotificacoesReq } from '../../../../modules/notificacoes/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
const json = (status: number, body: unknown) => NextResponse.json(body, { status, headers: NO_STORE });

function uidDaSessao(req: NextRequest): string | null {
  const token = req.cookies.get('stihub_session')?.value || req.headers.get('x-stihub-session') || '';
  if (!token || isSessionTokenRevoked(token)) return null;
  const v = verifyStiHubSessionToken(token);
  const c = v?.valid ? v.claims : null;
  return c && c.mfaVerified && c.uid ? String(c.uid) : null;
}

type Ctx = { params: { slug?: string[] } };

async function h(req: NextRequest, ctx: Ctx): Promise<NextResponse> {
  const uid = uidDaSessao(req);
  if (!uid) return json(401, { error: 'Sessão corporativa STI-hub com MFA obrigatória.', code: 'MFA_AUTH_REQUIRED' });
  const method = req.method.toUpperCase() as ApiNotificacoesReq['method'];
  let body: unknown;
  if (method !== 'GET') {
    if (!origemMutacaoPermitida(req.headers.get('origin'), new URL(req.url).origin)) return json(403, { error: 'Origem não permitida.', code: 'ORIGEM' });
    const capped = await readBodyWithCap(req, 4_000);
    if (!capped.ok) return json(413, { error: 'Pedido grande demais.', code: 'BODY_TOO_LARGE' });
    try {
      body = capped.text ? JSON.parse(capped.text) : undefined;
    } catch {
      return json(400, { error: 'JSON inválido.', code: 'ENTRADA_INVALIDA' });
    }
  }
  try {
    const out = await handleNotificacoesApi({ method, segs: [...(ctx.params?.slug || [])], query: new URL(req.url).searchParams, body }, uid, getNotificacoesStore());
    return json(out.status, out.body);
  } catch (e) {
    console.error('[notificacoes] erro na API', e instanceof Error ? e.message : 'erro');
    return json(503, { error: 'Notificações indisponíveis no momento.', code: 'NOTIFICACOES_INDISPONIVEL' });
  }
}

export const GET = h;
export const POST = h;
export const PATCH = h;
export const PUT = h;
export const DELETE = h;

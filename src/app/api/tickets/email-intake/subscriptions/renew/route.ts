// SetaDesk: cria/renova as assinaturas do Graph (uma por caixa). Rota INTERNA do Cloud Scheduler (1x/dia).
// GET /api/tickets/email-intake/subscriptions/renew com Authorization: Bearer <OIDC do Scheduler>.
// A assinatura do JWT e conferida aqui (mesmo verificador do bridge); fail-closed. Flag desligada: 200 { enabled: false }.
import { NextRequest, NextResponse } from 'next/server';
import { isValidCronOidcBearer } from '../../../../../lib/cron-oidc';
import { isSetaDeskEmailWebhookEnabled } from '../../../../../../modules/setadesk-email/webhook-config';
import { renewSetaDeskMailSubscriptions } from '../../../../../../modules/setadesk-email/webhook-runtime';

export const dynamic = 'force-dynamic';
export const revalidate = 0;
export const fetchCache = 'force-no-store';
export const runtime = 'nodejs';

const HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
const json = (body: unknown, status: number) => NextResponse.json(body, { status, headers: HEADERS });

export async function GET(req: NextRequest) {
  if (!(await isValidCronOidcBearer(req.headers.get('authorization')))) {
    return json({ error: 'unauthorized' }, 401);
  }
  if (!isSetaDeskEmailWebhookEnabled()) return json({ data: { enabled: false } }, 200);
  try {
    const r = await renewSetaDeskMailSubscriptions();
    if (!r.ok) return json({ error: 'Assinaturas não atualizadas.', code: r.code }, r.status);
    // 502 se alguma caixa falhou: o Scheduler registra a falha e tenta de novo.
    const failed = r.items.some((i) => i.action === 'ERROR');
    return json({ data: { enabled: true, subscriptions: r.items } }, failed ? 502 : 200);
  } catch {
    return json({ error: 'Falha ao atualizar as assinaturas.', code: 'EMAIL_WEBHOOK_RENEW_FAILED' }, 503);
  }
}

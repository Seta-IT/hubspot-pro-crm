// SetaDesk: webhook do Microsoft Graph (change notifications) da entrada de e-mail.
// POST /api/tickets/email-intake/webhook  (rota PUBLICA: a credencial e o clientState, conferido aqui).
// Atras da flag SETADESK_EMAIL_WEBHOOK_ENABLED (desligada: 404). Logica em src/modules/setadesk-email/webhook.ts.
// Rota propria (e nao o bridge) porque a validacao do Graph exige resposta text/plain.
import { NextRequest, NextResponse } from 'next/server';
import { readBodyWithCap } from '../../../../lib/bridge-body-limit';
import { isSetaDeskEmailWebhookEnabled } from '../../../../../modules/setadesk-email/webhook-config';
import { handleSetaDeskEmailWebhook } from '../../../../../modules/setadesk-email/webhook';
import { buildSetaDeskWebhookDeps } from '../../../../../modules/setadesk-email/webhook-runtime';

export const dynamic = 'force-dynamic';
export const revalidate = 0;
export const fetchCache = 'force-no-store';
export const runtime = 'nodejs';

/** Notificacoes do Graph sao pequenas (lote de ate 100 itens sem corpo de e-mail). */
export const WEBHOOK_MAX_BODY_BYTES = 256 * 1024;

export async function POST(req: NextRequest) {
  // Flag desligada: 404 sem corpo antes de ler o corpo da requisicao (nada e processado).
  if (!isSetaDeskEmailWebhookEnabled()) {
    return new NextResponse(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  }
  const validationToken = new URL(req.url).searchParams.get('validationToken');
  let rawBody = '';
  if (validationToken === null) {
    const capped = await readBodyWithCap(req, WEBHOOK_MAX_BODY_BYTES);
    if (!capped.ok) return new NextResponse(null, { status: 413, headers: { 'Cache-Control': 'no-store' } });
    rawBody = capped.text;
  }
  const r = await handleSetaDeskEmailWebhook({ method: 'POST', validationToken, rawBody }, buildSetaDeskWebhookDeps());
  return new NextResponse(r.body === '' ? null : r.body, { status: r.status, headers: r.headers });
}

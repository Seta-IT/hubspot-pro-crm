// STI-hub — Chatwoot + Desk Service (17/12/2026): webhook do Chatwoot.
//   POST /api/chatwoot/webhook?token=<CHATWOOT_WEBHOOK_TOKEN>
// Público só neste caminho e método (middleware). O token é conferido em tempo constante; sem
// ele configurado a rota responde 503 e não toca no banco. Do corpo só saem o evento e o número
// da conversa: o resto é lido de novo na API do Chatwoot (desk-sync.ts).
import { NextRequest, NextResponse } from 'next/server';
import { readBodyWithCap } from '../../../lib/bridge-body-limit';
import { SlidingWindowRateLimiter } from '../../../../api/password-reset';
import { readChatwootConfig } from '../../../../modules/chatwoot/config';
import { createChatwootClient, ChatwootError } from '../../../../modules/chatwoot/client';
import { isDeskAutoEnabled, parseDeskRoutes, readWebhookToken, webhookTokenOk } from '../../../../modules/chatwoot/desk-config';
import { createPostgresChatwootDeskStore } from '../../../../modules/chatwoot/desk-store';
import { handleChatwootWebhook, resolveChatwootContactLink } from '../../../../modules/chatwoot/desk-sync';
import { getPostgresPool, loadStateFromPostgres } from '../../../../db/postgres';
import { ensureSetaDeskSchema, isSetaDeskPostgresEnabled } from '../../../../db/setadesk-store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
const json = (status: number, body: unknown) => NextResponse.json(body, { status, headers: NO_STORE });
const limiter = new SlidingWindowRateLimiter(300, 60_000);

export async function POST(req: NextRequest) {
  const expected = readWebhookToken();
  if (!expected) return json(503, { error: 'Webhook do Chatwoot desligado.', code: 'WEBHOOK_DESLIGADO' });
  if (!webhookTokenOk(new URL(req.url).searchParams.get('token'), expected)) {
    return json(401, { error: 'Não autorizado.', code: 'WEBHOOK_TOKEN' });
  }
  if (!limiter.hit('chatwoot-webhook')) return json(429, { error: 'Muitos eventos.', code: 'LIMITE' });

  const cfg = readChatwootConfig();
  const pool = getPostgresPool();
  if (!cfg || !pool || !isSetaDeskPostgresEnabled()) {
    return json(503, { error: 'Integração indisponível.', code: 'CHATWOOT_DESK_INDISPONIVEL' });
  }
  const capped = await readBodyWithCap(req, 256_000);
  if (!capped.ok) return json(413, { error: 'Corpo grande demais.', code: 'BODY_TOO_LARGE' });
  let body: unknown;
  try {
    body = capped.text ? JSON.parse(capped.text) : null;
  } catch {
    return json(400, { error: 'JSON inválido.', code: 'ENTRADA_INVALIDA' });
  }

  const { rules, erros } = parseDeskRoutes(process.env.CHATWOOT_DESK_ROUTES);
  if (erros.length) console.warn(`[chatwoot-desk] ${erros.length} regra(s) inválida(s) em CHATWOOT_DESK_ROUTES`);
  try {
    await ensureSetaDeskSchema(pool);
    const r = await handleChatwootWebhook(body, {
      cw: createChatwootClient(cfg),
      store: createPostgresChatwootDeskStore(pool),
      rules,
      auto: isDeskAutoEnabled(),
      resolveContact: async (contato) => {
        const st = await loadStateFromPostgres();
        if (!st) return { contactId: null, companyId: null };
        const empresas = new Set((st.companies || []).map((c) => String(c.id)));
        return resolveChatwootContactLink(contato, (st.contacts || []) as any[], (id) => empresas.has(id));
      },
    });
    if (r.action === 'SYNCED' && (r.created || r.imported)) {
      console.info(`[chatwoot-desk] ${r.ticketKey} ${r.created ? 'criado' : 'atualizado'}, mensagens=${r.imported}`);
    }
    return json(200, { ok: true, action: r.action });
  } catch (e) {
    // Sem detalhes na resposta nem no log (nada de conteúdo da conversa).
    const code = e instanceof ChatwootError ? e.code : 'ERRO_INTERNO';
    console.error(`[chatwoot-desk] falha no webhook: ${code}`);
    return json(e instanceof ChatwootError && e.status === 404 ? 200 : 502, { ok: false, code });
  }
}

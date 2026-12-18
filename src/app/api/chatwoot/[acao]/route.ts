// STI-hub — Integração Chatwoot (etapa 1): rotas do painel dentro da conversa.
//   GET  /api/chatwoot/contexto?conversa=<id>
//   POST /api/chatwoot/vincular       { contactId, companyId }
//   GET  /api/chatwoot/buscar-empresa?q=<CNPJ ou nome>   (18/12)
//   POST /api/chatwoot/criar-empresa  { contactId, nome, dominio?, cnpj?, cidade?, uf?, confirmado: true }
//   POST /api/chatwoot/enviar         { conversationId, proposalId }
//   GET  /api/chatwoot/chamado?conversa=<id>     (Desk Service, 17/12)
//   POST /api/chatwoot/abrir-chamado  { conversationId, pipeline: TEC|FIN, fila? }
// Sessão do vendedor (cookie stihub_session + MFA); as gravações passam pelo roteador da tela.
import { NextRequest, NextResponse } from 'next/server';
import { forwardToCrmRouter } from '../../_bridge';
import { STIHUB_TOTP_ENROLLED_COOKIE, verifyStiHubSessionToken } from '../../../lib/auth';
import { isSessionTokenRevoked } from '../../../lib/session-revocation';
import { readBodyWithCap } from '../../../lib/bridge-body-limit';
import { SlidingWindowRateLimiter } from '../../../../api/password-reset';
import { readChatwootConfig, CHATWOOT_LIMITS } from '../../../../modules/chatwoot/config';
import { createChatwootClient, type ChatwootClient } from '../../../../modules/chatwoot/client';
import { createChatwootApiCaller } from '../../../../modules/chatwoot/api-caller';
import { buscarEmpresa, contexto, criarEmpresa, enviarProposta, origemPermitida, vincularEmpresa, type ChatwootDeps } from '../../../../modules/chatwoot/service';
import { abrirChamado, chamadoDaConversa } from '../../../../modules/chatwoot/desk-panel';
import { parseDeskRoutes } from '../../../../modules/chatwoot/desk-config';
import { createPostgresChatwootDeskStore } from '../../../../modules/chatwoot/desk-store';
import { resolveChatwootContactLink } from '../../../../modules/chatwoot/desk-sync';
import { getPostgresPool, loadStateFromPostgres } from '../../../../db/postgres';
import { ensureSetaDeskSchema, isSetaDeskPostgresEnabled } from '../../../../db/setadesk-store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
const json = (status: number, body: unknown) => NextResponse.json(body, { status, headers: NO_STORE });

const limiter = new SlidingWindowRateLimiter(30, 60_000);
const limiterEnvio = new SlidingWindowRateLimiter(10, 60_000);
let agentes: { at: number; emails: Set<string> } | null = null;

async function isAgent(cw: ChatwootClient, email: string): Promise<boolean> {
  const now = Date.now();
  if (!agentes || now - agentes.at > CHATWOOT_LIMITS.agentsCacheMs) {
    agentes = { at: now, emails: new Set(await cw.listAgentEmails()) };
  }
  return agentes.emails.has(email);
}

async function handle(req: NextRequest, acao: string): Promise<NextResponse> {
  const method = req.method.toUpperCase();
  const rotas: Record<string, string> = {
    contexto: 'GET',
    vincular: 'POST',
    'criar-empresa': 'POST',
    'buscar-empresa': 'GET',
    enviar: 'POST',
    chamado: 'GET',
    'abrir-chamado': 'POST',
  };
  if (rotas[acao] !== method) return json(404, { error: 'Não encontrado.' });

  const sessionToken = req.cookies.get('stihub_session')?.value || '';
  const verified = sessionToken && !isSessionTokenRevoked(sessionToken) ? verifyStiHubSessionToken(sessionToken) : null;
  const claims = verified?.valid ? verified.claims : null;
  if (!claims || !claims.mfaVerified || !claims.uid) {
    return json(401, { error: 'Entre no STI-hub para usar o painel.', code: 'MFA_AUTH_REQUIRED' });
  }
  if (method !== 'GET') {
    if (!origemPermitida(req.headers.get('origin'), new URL(req.url).origin)) return json(403, { error: 'Origem não permitida.', code: 'ORIGEM' });
  }
  const uid = String(claims.uid);
  if (!limiter.hit(`u:${uid}`) || (acao === 'enviar' && !limiterEnvio.hit(`u:${uid}`))) {
    return json(429, { error: 'Muitas ações em pouco tempo. Aguarde um minuto.', code: 'LIMITE' });
  }

  const cfg = readChatwootConfig();
  if (!cfg) return json(503, { error: 'A integração com o Chatwoot ainda não foi configurada.', code: 'CHATWOOT_DESLIGADO' });
  const cw = createChatwootClient(cfg);

  let body: any = null;
  if (method !== 'GET') {
    const capped = await readBodyWithCap(req, 20_000);
    if (!capped.ok) return json(413, { error: 'Pedido grande demais.', code: 'BODY_TOO_LARGE' });
    try {
      body = capped.text ? JSON.parse(capped.text) : {};
    } catch {
      return json(400, { error: 'JSON inválido.', code: 'ENTRADA_INVALIDA' });
    }
  }

  const enabled = Array.isArray(claims.enabledModules) ? claims.enabledModules : [];
  const ma = claims.moduleAccess || { crm: enabled.includes('CRM'), erp: enabled.includes('ERP') };
  const origin = new URL(req.url).origin;
  const enrolled = req.cookies.get(STIHUB_TOTP_ENROLLED_COOKIE)?.value;
  const api = createChatwootApiCaller(sessionToken, async (r) => {
    // Requisição interna idêntica à da tela: mesmo cookie de sessão, mesmo bridge e roteador.
    const headers = new Headers({ 'content-type': 'application/json', accept: 'application/json' });
    headers.set('cookie', `stihub_session=${sessionToken}${enrolled ? `; ${STIHUB_TOTP_ENROLLED_COOKIE}=${enrolled}` : ''}`);
    for (const h of ['x-forwarded-for', 'x-real-ip', 'user-agent']) {
      const v = req.headers.get(h);
      if (v) headers.set(h, v);
    }
    const inner = new NextRequest(new URL(r.path, origin), {
      method: r.method,
      headers,
      body: r.method === 'POST' || r.method === 'PATCH' ? JSON.stringify(r.body || {}) : undefined,
    });
    const res = await forwardToCrmRouter(inner);
    let out: unknown = null;
    try {
      out = await res.json();
    } catch {
      out = null;
    }
    return { status: res.status, body: out };
  });

  if (acao === 'chamado' || acao === 'abrir-chamado') {
    const pool = getPostgresPool();
    const comBanco = Boolean(pool && isSetaDeskPostgresEnabled());
    try {
      if (comBanco) await ensureSetaDeskSchema(pool!);
      const deskDeps = {
        cw,
        store: comBanco ? createPostgresChatwootDeskStore(pool!) : null,
        rules: parseDeskRoutes(process.env.CHATWOOT_DESK_ROUTES).rules,
        user: { email: String(claims.email || ''), name: String(claims.name || ''), chamados: (claims.moduleAccess?.chamados ?? enabled.includes('CHAMADOS')) === true },
        isAgent: (email: string) => isAgent(cw, email).catch(() => false),
        resolveContact: async (contato: Parameters<typeof resolveChatwootContactLink>[0]) => {
          const st = await loadStateFromPostgres();
          if (!st) return { contactId: null, companyId: null };
          const empresas = new Set((st.companies || []).map((c) => String(c.id)));
          return resolveChatwootContactLink(contato, (st.contacts || []) as any[], (id) => empresas.has(id));
        },
      };
      const out = acao === 'chamado' ? await chamadoDaConversa(new URL(req.url).searchParams.get('conversa'), deskDeps) : await abrirChamado(body, deskDeps);
      return json(out.status, out.body);
    } catch (e) {
      console.error('[chatwoot] erro no bloco do chamado', e instanceof Error ? e.name : 'erro');
      return json(500, { error: 'Erro interno.', code: 'ERRO_INTERNO' });
    }
  }

  const deps: ChatwootDeps = {
    cw,
    api,
    user: { uid, email: String(claims.email || ''), name: String(claims.name || ''), moduleAccess: { crm: ma.crm === true, erp: ma.erp === true } },
    isAgent: (email) => isAgent(cw, email).catch(() => false),
    // Duplicata de CNPJ olhando a base inteira (a busca do vendedor só vê a carteira dele).
    empresaPorCnpj: async (digitos) => {
      const st = await loadStateFromPostgres();
      const achada = (st?.companies || []).find((c) => String(c.cnpj || '').replace(/\D+/g, '') === digitos);
      return achada ? { id: String(achada.id) } : null;
    },
  };

  try {
    const out =
      acao === 'contexto'
        ? await contexto(new URL(req.url).searchParams.get('conversa'), deps)
        : acao === 'vincular'
          ? await vincularEmpresa(body, deps)
          : acao === 'criar-empresa'
            ? await criarEmpresa(body, deps)
            : acao === 'buscar-empresa'
              ? await buscarEmpresa(new URL(req.url).searchParams.get('q'), deps)
              : await enviarProposta(body, deps);
    return json(out.status, out.body);
  } catch (e) {
    console.error('[chatwoot] erro no painel', e instanceof Error ? e.name : 'erro');
    return json(500, { error: 'Erro interno.', code: 'ERRO_INTERNO' });
  }
}

export async function GET(req: NextRequest, { params }: { params: { acao: string } }) {
  return handle(req, String(params?.acao || ''));
}

export async function POST(req: NextRequest, { params }: { params: { acao: string } }) {
  return handle(req, String(params?.acao || ''));
}

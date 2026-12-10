import { NextRequest, NextResponse } from 'next/server';
import { resolveTrustedClientIp } from '../../api/client-ip';
import { isSensitiveProposalPath, SENSITIVE_PROPOSAL_HEADERS } from '../lib/sensitive-paths';
import { BRIDGE_RESERVED_KEYS, CrmApiRouter, TRUSTED_INTERNAL_CONTEXT, type ApiResponse } from '../../api/router';
import { STIHUB_TOTP_ENROLLED_COOKIE, verifyStiHubSessionToken } from '../lib/auth';
import {
  BODY_TOO_LARGE_RESPONSE_BODY,
  BRIDGE_LARGE_BODY_BYTES,
  BRIDGE_MAX_BODY_BYTES,
  isLargeBodyRoute,
  parseJsonBodyLenient,
  readBodyWithCap,
} from '../lib/bridge-body-limit';
import { isValidCronBearer, resolveCronSecret } from '../lib/cron-auth';
import { isValidCronOidcBearer } from '../lib/cron-oidc';
import { hashServiceToken, parseServiceBearer, SERVICE_MAX_BODY_BYTES } from '../lib/service-account';
import { isSessionTokenRevoked } from '../lib/session-revocation';

const router = new CrmApiRouter();

/** Remove do corpo do cliente toda chave interna reservada ao bridge (_fromHttpBridge, _cronAuthorized, _sessionToken...). */
export function stripReservedBodyKeys(body: unknown): unknown {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
  const out = { ...(body as Record<string, unknown>) };
  for (const k of BRIDGE_RESERVED_KEYS) delete out[k];
  return out;
}

/** Pacote M (3): teto de corpo do bridge para esta requisicao. */
export function bridgeBodyCapFor(method: string, path: string, sessionToken: string | undefined): number {
  if (!isLargeBodyRoute(method, path) || !sessionToken) return BRIDGE_MAX_BODY_BYTES;
  // Pacote N (D-M2): sessao revogada no logout (lista desta instancia) fica no teto de 1 MiB.
  if (isSessionTokenRevoked(sessionToken)) return BRIDGE_MAX_BODY_BYTES;
  try {
    return verifyStiHubSessionToken(sessionToken).valid ? BRIDGE_LARGE_BODY_BYTES : BRIDGE_MAX_BODY_BYTES;
  } catch {
    return BRIDGE_MAX_BODY_BYTES;
  }
}

export async function forwardToCrmRouter(
  req: NextRequest,
  overridePath?: string
): Promise<NextResponse> {
  const url = new URL(req.url);
  const path = overridePath || url.pathname;
  const query: Record<string, string | undefined> = {};
  url.searchParams.forEach((v, k) => {
    // Contencao 29/10/2026: chaves internas (_sessionToken, _fromHttpBridge, _origin,
    // _enrolledUsers, _clientIp, _cronAuthorized...) NUNCA vem da URL do cliente.
    if (k.startsWith('_')) return;
    query[k] = v;
  });

  const sessionCookie =
    req.cookies.get('stihub_session')?.value ||
    req.headers.get('x-stihub-session') ||
    undefined;
  if (sessionCookie) {
    query._sessionToken = sessionCookie;
  }

  // Conta de servico: Bearer stihub_svc_... sem credencial de sessao. O token bruto nao
  // segue adiante: o router recebe so o SHA-256 e revalida tudo (defesa em profundidade).
  const svcToken = sessionCookie ? null : parseServiceBearer(req.headers.get('authorization'));
  if (svcToken !== null) {
    const declaredLen = Number(req.headers.get('content-length') || '0');
    if (Number.isFinite(declaredLen) && declaredLen > SERVICE_MAX_BODY_BYTES) {
      return NextResponse.json(
        { error: 'Corpo da requisição acima do limite permitido para a conta de serviço.', code: 'SVC_BODY_TOO_LARGE' },
        { status: 413, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    const svcQuery: Record<string, string | undefined> = { ...query };
    delete svcQuery._sessionToken;
    svcQuery._svcBearer = '1';
    svcQuery._svcTokenSha256 = svcToken ? hashServiceToken(svcToken) : '';
    svcQuery._clientIp = resolveTrustedClientIp(req.headers); // Pacote G (5c)
    svcQuery._fromHttpBridge = '1';
    let svcBody: unknown = undefined;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      // Pacote M (3): stream com teto e cancelamento (antes: req.text() inteiro).
      const capped = await readBodyWithCap(req, SERVICE_MAX_BODY_BYTES);
      if (!capped.ok) {
        return NextResponse.json(
          { error: 'Corpo da requisição acima do limite permitido para a conta de serviço.', code: 'SVC_BODY_TOO_LARGE' },
          { status: 413, headers: { 'Cache-Control': 'no-store' } }
        );
      }
      svcBody = parseJsonBodyLenient(capped.text);
    }
    const svcRes = await router.dispatch({ method: req.method, path, query: svcQuery, body: stripReservedBodyKeys(svcBody) });
    const svcHeaders: Record<string, string> = {
      'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0',
      Pragma: 'no-cache',
      Expires: '0',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'SAMEORIGIN',
      'Referrer-Policy': 'no-referrer',
    };
    for (const [k, v] of Object.entries(svcRes.headers || {})) {
      if (k.toLowerCase() !== 'set-cookie') svcHeaders[k] = v; // conta de servico nunca recebe cookie
    }
    return NextResponse.json(svcRes.body, { status: svcRes.status, headers: svcHeaders });
  }
  // Cookie de pareamento da epoca de rotacao atual (o cookie antigo e ignorado).
  const enrolledCookie = req.cookies.get(STIHUB_TOTP_ENROLLED_COOKIE)?.value;
  if (enrolledCookie) {
    query._enrolledUsers = enrolledCookie;
  }
  // IP real do cliente (usado na trilha de auditoria do aceite publico de propostas).
  query._clientIp = resolveTrustedClientIp(req.headers); // Pacote G (5c): IP confiavel da Vercel
  query._userAgent = String(req.headers.get('user-agent') || '').slice(0, 300);
  query._fromHttpBridge = '1';
  query._origin = url.origin;

  // Cloud Scheduler (OIDC) ou compatibilidade Vercel: GET exactos nas rotas de cron
  // com Authorization: Bearer <JWT OIDC> ou Bearer <CRON_SECRET>.
  // CISO 26/11: preferir OIDC (assinatura RS256 + JWKS Google); CRON_SECRET so como
  // compatibilidade da migracao. Fail-closed se nenhum dos dois passar.
  const cronPath = path.replace(/\/+$/, '');
  const isCronGet =
    req.method === 'GET' &&
    (cronPath === '/api/erp/daily-sync' ||
      cronPath === '/api/crm/proposal-followup' ||
      cronPath === '/api/tickets/email-intake/poll' ||
      cronPath === '/api/cron/sequences' ||
      cronPath === '/api/cron/marketing' ||
      cronPath === '/api/cron/workflows' ||
      cronPath === '/api/cron/won-workflow-delays');
  if (isCronGet) {
    const authorization = req.headers.get('authorization');
    const secretOk = isValidCronBearer(authorization, resolveCronSecret());
    const oidcOk = secretOk ? false : await isValidCronOidcBearer(authorization);
    if (secretOk || oidcOk) query._cronAuthorized = '1';
  }

  let body: unknown = undefined;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    // Pacote M (3): 413 BODY_TOO_LARGE acima de 1 MiB, ANTES de ler/interpretar o JSON.
    // Teto maior so nas rotas listadas em BRIDGE_LARGE_BODY_ROUTES e com sessao assinada valida.
    const maxBytes = bridgeBodyCapFor(req.method, path, sessionCookie);
    const capped = await readBodyWithCap(req, maxBytes);
    if (!capped.ok) {
      return NextResponse.json(
        { ...BODY_TOO_LARGE_RESPONSE_BODY, maxBytes },
        {
          status: 413,
          headers: {
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
            ...(isSensitiveProposalPath(req.nextUrl.pathname) ? SENSITIVE_PROPOSAL_HEADERS : {}),
          },
        }
      );
    }
    body = parseJsonBodyLenient(capped.text);
  }

  // Headers x-stihub-iam-* sao apenas um canal alternativo ao corpo: o router so aceita
  // registros selados antes da autenticacao e override cru apenas de admin autenticado.
  const iamUsersHdr = req.headers.get('x-stihub-iam-users');
  const iamDeletedHdr = req.headers.get('x-stihub-iam-deleted');
  if (iamUsersHdr || iamDeletedHdr) {
    if (!body || typeof body !== 'object') body = {};
    const bObj = body as Record<string, unknown>;
    if (iamUsersHdr && !bObj.iamUsersOverride && iamUsersHdr.length < 200_000) {
      try {
        bObj.iamUsersOverride = JSON.parse(decodeURIComponent(iamUsersHdr));
      } catch {}
    }
    if (iamDeletedHdr && !bObj.iamDeletedUsersOverride && iamDeletedHdr.length < 50_000) {
      try {
        bObj.iamDeletedUsersOverride = JSON.parse(decodeURIComponent(iamDeletedHdr));
      } catch {}
    }
  }

  // As chaves internas da query sao SEMPRE definidas aqui (sobrescrevem qualquer valor);
  // _cronAuthorized so existe se o Bearer CRON_SECRET bateu acima.
  if (query._cronAuthorized !== '1') delete query._cronAuthorized;
  const res = await router.dispatch({
    method: req.method,
    path,
    query,
    body: stripReservedBodyKeys(body),
  });

  const responseHeaders: Record<string, string> = {
    'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0',
    Pragma: 'no-cache',
    Expires: '0',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    ...(res.headers || {}),
    // Pacote G: API de propostas => no-referrer, no-store, noindex (prevalece sobre o padrao).
    ...(isSensitiveProposalPath(req.nextUrl.pathname) ? SENSITIVE_PROPOSAL_HEADERS : {}),
  };

  return NextResponse.json(res.body, {
    status: res.status,
    headers: responseHeaders,
  });
}

/**
 * Fase 3: despacho interno confiavel (sem HTTP) para as rotas publicas dedicadas que ja
 * verificaram a credencial propria (token de descadastro / assinatura do webhook). Usa o mesmo
 * router singleton (carrega e grava o estado no Postgres como qualquer mutacao).
 */
export async function dispatchTrustedMarketing(path: '/api/marketing/esp-events' | '/api/marketing/unsubscribe-apply' | '/api/marketing/preferences-state' | '/api/marketing/preferences-apply', body: Record<string, unknown>): Promise<ApiResponse> {
  return router.dispatch({ method: 'POST', path, query: {}, body, context: TRUSTED_INTERNAL_CONTEXT });
}

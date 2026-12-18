import { NextRequest, NextResponse } from 'next/server';
import {
  constantTimeEqual,
  StiHubSignedSessionClaims,
  verifyStiHubSessionToken,
} from './app/lib/auth';
import type { StiHubMacroModule } from './db/types';
import { evaluateServiceBearerAtEdge, parseServiceBearer } from './app/lib/service-account';
import { claimsMayManageIam, isIamAdminRoute, isSelfProfileRoute } from './app/lib/iam-admin-routes';
import { isSensitiveProposalPath, SENSITIVE_PROPOSAL_HEADERS } from './app/lib/sensitive-paths';
import { isCronOidcConfigured, looksLikeBearerJwt } from './app/lib/cron-oidc-config';
import { evaluateOriginLock } from './app/lib/origin-lock';
import { chatwootDashboardOrigin } from './modules/chatwoot/config';

const PUBLIC_PATH_PREFIXES = [
  '/login',
  '/convite',
  '/esqueci-senha',
  '/redefinir-senha',
  '/api/auth',
  '/proposta',
  '/p',
  '/portal',
  '/api/portal',
  '/api/health',
  '/_next',
  '/favicon.ico',
];

const PUBLIC_FORM_ID_RE = /^[A-Za-z0-9_-]{1,100}$/;
const PUBLIC_FORM_RESERVED_IDS = new Set(['submit', 'embed']);

/**
 * Parecer CISO 30/11: rotas publicas dos Formularios Web. Caminho cru (sem barra final, sem
 * toLowerCase, sem decodificar) e metodo explicito:
 * - OPTIONS: embed.js, embed, submit, :id, :id/submit
 * - GET: embed.js, embed, :id
 * - POST: submit, :id/submit
 */
export function isPublicWebFormsPath(pathname: string, method = 'GET'): boolean {
  const raw = String(pathname || '');
  const upper = String(method || 'GET').toUpperCase();
  if (upper !== 'GET' && upper !== 'POST' && upper !== 'OPTIONS') return false;
  const prefix = '/api/public/forms/';
  if (!raw.startsWith(prefix)) return false;
  const rest = raw.slice(prefix.length);
  if (rest === 'embed.js' || rest === 'embed') return upper === 'GET' || upper === 'OPTIONS';
  if (rest === 'submit') return upper === 'POST' || upper === 'OPTIONS';
  const parts = rest.split('/');
  const id = parts[0];
  if (!PUBLIC_FORM_ID_RE.test(id) || PUBLIC_FORM_RESERVED_IDS.has(id)) return false;
  if (parts.length === 1) return upper === 'GET' || upper === 'OPTIONS';
  if (parts.length === 2 && parts[1] === 'submit') return upper === 'POST' || upper === 'OPTIONS';
  return false;
}

export function isPublicStiHubPath(pathname: string, method = 'GET'): boolean {
  const clean = (pathname || '/').replace(/\/+$/, '') || '/';
  // Minha Conta (/api/auth/me, qualquer metodo/caixa/%2F): exige sessao MFA, apesar do prefixo /api/auth.
  if (isSelfProfileRoute(pathname)) return false;
  if (
    PUBLIC_PATH_PREFIXES.some(
      (prefix) => clean === prefix || clean.startsWith(`${prefix}/`)
    )
  ) {
    return true;
  }
  // Chatwoot (16/12): só a casca do painel /chatwoot (GET exato). Não traz dado nenhum; tudo
  // vem de /api/chatwoot/*, que exige sessão MFA. Sem isso o iframe cairia no /login (que não
  // pode ser emoldurado) em vez de mostrar o botão "Entrar no STI-hub".
  if (clean === '/chatwoot' && String(method || 'GET').toUpperCase() === 'GET') return true;
  // Chatwoot + Desk Service (17/12): webhook do Chatwoot. Só POST e só o caminho exato; o token
  // (CHATWOOT_WEBHOOK_TOKEN, tempo constante) é conferido na rota, que relê tudo na API do Chatwoot.
  if (clean === '/api/chatwoot/webhook' && String(method || 'GET').toUpperCase() === 'POST') return true;
  // Parecer CISO 04/11: rastreio do e-mail do CRM. So GET e so o formato exato do caminho
  // assinado (o HMAC e conferido na rota; sem chave a rota nao toca o banco). Nada mais sob
  // /api/email-track e publico.
  if (
    String(method || 'GET').toUpperCase() === 'GET' &&
    (/^\/api\/email-track\/o\/[A-Za-z0-9_-]{22,64}\/[A-Za-z0-9_-]{22}$/.test(clean) ||
      /^\/api\/email-track\/c\/[A-Za-z0-9_-]{22,64}\/\d{1,2}\/[A-Za-z0-9_-]{22}$/.test(clean))
  ) {
    return true;
  }
  // Fase 3 (19/11): descadastro de campanha (token HMAC conferido na rota; GET so mostra a pagina,
  // POST = one-click RFC 8058) e webhook do ESP (assinatura Svix conferida na rota). So o formato exato.
  {
    const upper = String(method || 'GET').toUpperCase();
    if (
      (upper === 'GET' || upper === 'POST') &&
      /^\/api\/marketing\/preferences\/unsubscribe\/[A-Za-z0-9_-]{10,400}\.[A-Za-z0-9_-]{43}$/.test(clean)
    ) {
      return true;
    }
    if (upper === 'POST' && clean === '/api/marketing/webhooks/resend') return true;
    // SetaDesk: webhook do Microsoft Graph (change notifications). Somente POST no caminho exato; a
    // credencial e o clientState (conferido em tempo constante na rota) e a rota so existe com a flag ligada.
    if (upper === 'POST' && clean === '/api/tickets/email-intake/webhook') return true;
  }
  // Parecer CISO 30/11: Formularios Web (widget JS do site). Lista exata por metodo, sem prefixo
  // amplo /api/public. :id = 1..100 de [A-Za-z0-9_-] (sem barra, ponto, %XX ou ..), nunca
  // "submit"/"embed". /api/forms (CRUD) continua exigindo sessao MFA + RBAC no router.
  if (isPublicWebFormsPath(pathname, method)) return true;
  // Public proposal view & external ICP-Brasil client approval link (/proposta/[id]).
  // Restricts public access exclusively to individual proposal routes with a specific :id
  // (GET /api/erp/proposals/:id and POST /api/erp/proposals/:id/approve).
  // Root listing (GET /api/erp/proposals) is NEVER public.
  // t33u: resolucao do short link /p/<codigo> (GET /api/p/<codigo>, um unico segmento).
  if (clean.startsWith('/api/p/') && String(method || 'GET').toUpperCase() === 'GET') {
    const segs = clean.slice('/api/p/'.length).split('/').filter(Boolean);
    if (segs.length === 1) return true;
  }
  if (clean.startsWith('/api/erp/proposals/')) {
    const rest = clean.slice('/api/erp/proposals/'.length).trim();
    if (!rest) return false;
    const segments = rest.split('/').filter(Boolean);
    const upper = String(method || 'GET').toUpperCase();
    // Somente leitura (GET :id) e aceite do cliente (POST :id/approve) sao publicos.
    // PATCH :id (edicao) e POST :id/restore-version exigem sessao MFA + perfil ERP_ADMIN/ERP_COMMERCIAL.
    if (segments.length === 1 && upper === 'GET') {
      return true;
    }
    if (segments.length === 2 && segments[1] === 'approve' && upper === 'POST') {
      return true;
    }
  }
  return false;
}

/**
 * API v1 + MCP (Fase 1): rotas com autenticacao PROPRIA no handler (Bearer de integracao,
 * token OAuth 2.1 ou, no authorize, sessao 2FA com redirect proprio). O middleware nao
 * aplica o redirect HTML de login nem o 401 de sessao nelas, e NUNCA apaga stihub_session.
 * Caminhos com %2F, %5C, \ ou .. NAO entram na excecao (seguem a regra geral).
 * /api/iam/integration-keys* continua sob isIamAdminRoute (sessao 2FA + alcada IAM).
 */
export function isSelfAuthenticatedIntegrationPath(pathname: string): boolean {
  const raw = String(pathname || '');
  if (/%2f|%5c|\\|\.\./i.test(raw)) return false;
  const clean = raw.replace(/\/+$/, '') || '/'; // sem toLowerCase: o roteamento do Next diferencia caixa
  if (clean === '/api/v1' || clean.startsWith('/api/v1/')) return true;
  if (clean === '/api/mcp') return true;
  if (/^\/api\/oauth\/(register|authorize|token|revoke)$/.test(clean)) return true;
  if (/^\/\.well-known\/oauth-(authorization-server|protected-resource)(\/.*)?$/.test(clean)) return true;
  return false;
}

function matchesApiPrefix(clean: string, prefix: string): boolean {
  return clean === prefix || clean.startsWith(`${prefix}/`);
}

/**
 * Rotas de API que SEMPRE exigem sessao autenticada valida (401 sem sessao),
 * independentemente de referer de mesma origem ou de variaveis de ambiente de relaxamento.
 */
export function isAlwaysProtectedApiPath(pathname: string, method = 'GET'): boolean {
  const clean = ((pathname || '/').replace(/\/+$/, '') || '/').toLowerCase();
  if (!clean.startsWith('/api/')) return false;
  if (isPublicStiHubPath(clean, method)) return false;
  if (matchesApiPrefix(clean, '/api/companies')) return true;
  if (matchesApiPrefix(clean, '/api/erp/financial')) return true;
  if (matchesApiPrefix(clean, '/api/erp/dashboard')) return true;
  if (isProposalMutationPath(clean, method)) return true;
  return false;
}

/** PATCH /api/erp/proposals/:id ou POST /api/erp/proposals/:id/restore-version */
export function isProposalMutationPath(pathname: string, method = 'GET'): boolean {
  const clean = (pathname || '/').replace(/\/+$/, '') || '/';
  if (!clean.startsWith('/api/erp/proposals/')) return false;
  const segments = clean.slice('/api/erp/proposals/'.length).split('/').filter(Boolean);
  const upper = String(method || 'GET').toUpperCase();
  if (segments.length === 1 && upper === 'PATCH') return true;
  if (segments.length === 2 && segments[1] === 'restore-version' && upper === 'POST') return true;
  return false;
}

export const PROPOSAL_EDITOR_ERP_ROLES = ['ERP_ADMIN', 'ERP_COMMERCIAL'] as const;

const ERP_ACCOUNT_ROLES = [
  'ERP_ADMIN',
  'ERP_COMMERCIAL',
  'ERP_FINANCE',
  'ERP_STOCK_MANAGER',
  'ERP_CONTRACTS_OS',
  'ERP_PDV_BALCAO',
  'ERP_NONE',
];

// Mapeamento explicito dos perfis legados (roleId) para o tipo de conta ERP.
// Perfis desconhecidos resolvem para ERP_NONE (negar por padrao).
const LEGACY_ROLE_TO_ERP_ROLE: Record<string, string> = {
  SUPER_ADMIN: 'ERP_ADMIN',
  DIRETORIA: 'ERP_ADMIN',
  SALES_MANAGER: 'ERP_COMMERCIAL',
  GERENTE_COMERCIAL: 'ERP_COMMERCIAL',
  SALES_REP: 'ERP_COMMERCIAL',
  VENDEDOR_SALES: 'ERP_COMMERCIAL',
  MARKETING_SPECIALIST: 'ERP_NONE',
  ANALISTA_MARKETING: 'ERP_NONE',
  ERP_FINANCE_FISCAL: 'ERP_FINANCE',
  FINANCEIRO_FATURAMENTO: 'ERP_FINANCE',
  FISCAL_CONTABIL: 'ERP_FINANCE',
  STOCK_MANAGER: 'ERP_STOCK_MANAGER',
  GERENCIA_ESTOQUE: 'ERP_STOCK_MANAGER',
  SUPPORT_NOC_OS: 'ERP_CONTRACTS_OS',
  TECNICO_NOC_OS: 'ERP_CONTRACTS_OS',
  PDV_STOCK_OPERATOR: 'ERP_PDV_BALCAO',
  OPERADOR_PDV_ESTOQUE: 'ERP_PDV_BALCAO',
};

export function resolveErpAccountRoleFromClaims(
  claims: Pick<StiHubSignedSessionClaims, 'roleId' | 'erpPermissions'> & { erpRole?: string } | null | undefined
): string {
  if (!claims) return 'ERP_NONE';
  const explicit = String(claims.erpRole || '').toUpperCase();
  if (ERP_ACCOUNT_ROLES.includes(explicit)) return explicit;
  const fromPerms = String(claims.erpPermissions?.erpRole || '').toUpperCase();
  if (ERP_ACCOUNT_ROLES.includes(fromPerms)) return fromPerms;
  if (fromPerms && LEGACY_ROLE_TO_ERP_ROLE[fromPerms]) return LEGACY_ROLE_TO_ERP_ROLE[fromPerms];
  const legacy = String(claims.roleId || '').toUpperCase();
  return LEGACY_ROLE_TO_ERP_ROLE[legacy] || 'ERP_NONE';
}

/**
 * 16/12 (decisao do Marcelo): quem tem o modulo Chamados ve TODOS os contatos, para vincular o
 * solicitante ao abrir chamado. So leitura (GET da lista e de um contato); editar segue CRM.
 */
export function isChamadosContactsReadRoute(pathname: string, method?: string): boolean {
  if (String(method || 'GET').toUpperCase() !== 'GET') return false;
  const clean = (pathname || '/').toLowerCase().replace(/\/+$/, '');
  return clean === '/api/contacts' || /^\/api\/contacts\/[^/]+$/.test(clean);
}

export function classifyRouteRequiredModule(
  pathname: string
): StiHubMacroModule | null {
  const clean = (pathname || '/').toLowerCase();
  if (
    clean === '/erp' ||
    clean.startsWith('/erp/') ||
    clean.startsWith('/api/erp/')
  ) {
    return 'ERP';
  }
  if (
    clean === '/chamados' ||
    clean.startsWith('/chamados/') ||
    clean === '/api/tickets' ||
    clean.startsWith('/api/tickets/')
  ) {
    return 'CHAMADOS';
  }
  if (
    clean === '/crm' ||
    clean.startsWith('/crm/') ||
    clean === '/api/deals' ||
    clean.startsWith('/api/deals/') ||
    clean === '/api/pipelines' ||
    clean.startsWith('/api/pipelines/') ||
    clean === '/api/workflows' ||
    clean.startsWith('/api/workflows/') ||
    clean === '/api/sequences' ||
    clean.startsWith('/api/sequences/') ||
    clean === '/api/forms' ||
    clean.startsWith('/api/forms/') ||
    clean === '/api/marketing' ||
    clean.startsWith('/api/marketing/') ||
    clean === '/api/contacts' ||
    clean.startsWith('/api/contacts/') ||
    clean === '/api/timeline' ||
    clean.startsWith('/api/timeline/') ||
    clean === '/api/tasks' ||
    clean.startsWith('/api/tasks/') ||
    clean === '/api/data-health' ||
    clean.startsWith('/api/data-health/') ||
    clean === '/api/enrichment' ||
    clean.startsWith('/api/enrichment/') ||
    clean === '/api/migration' ||
    clean.startsWith('/api/migration/') ||
    clean === '/api/analytics' ||
    clean.startsWith('/api/analytics/') ||
    // Página e lista de empresas do CRM. NÃO classifica todo /api/companies: o ERP usa essas
    // rotas para clientes (propostas, OS, GestãoClick). Só as duas rotas novas, exclusivas do CRM.
    clean === '/api/companies/list' ||
    /^\/api\/companies\/[^/]+\/record$/.test(clean)
  ) {
    return 'CRM';
  }
  return null;
}

/** Caminho + query para o next do login; query longa ou estranha e descartada (o /login ainda sanitiza). */
export function loginNextTarget(pathname: string, search?: string | null): string {
  const q = typeof search === 'string' ? search : '';
  if (!q || q === '?' || q.length > 512 || !q.startsWith('?') || /[\s\\]/.test(q)) return pathname;
  return `${pathname}${q}`;
}

export function evaluateStiHubRouteProtection(input: {
  pathname: string;
  /** Query da pagina (ex.: ?tela=ERP_PROPOSALS&acao=editar&proposta=ID) preservada no next do login. */
  search?: string;
  method?: string;
  sessionToken?: string | null;
  enforceStrictLock?: boolean;
}): {
  allowed: boolean;
  isPublicRoute: boolean;
  redirectTo: string | null;
  statusCode: number;
  reason: string;
  requiredModule?: StiHubMacroModule | null;
  claims?: StiHubSignedSessionClaims | null;
} {
  const isPublic = isPublicStiHubPath(input.pathname, input.method);
  if (isPublic) {
    return {
      allowed: true,
      isPublicRoute: true,
      redirectTo: null,
      statusCode: 200,
      reason: 'PUBLIC_ROUTE_ALLOWED',
    };
  }

  // LIMITACAO DOCUMENTADA (HOTFIX 29/10, menor c): a denylist de tokens revogados no logout
  // (router.ts, revokedSessionTokenHashes) vive na MEMORIA de cada instancia Node das funcoes
  // /api. O middleware roda no Edge, em isolate separado, sem acesso a essa memoria e sem
  // armazenamento duravel configurado (KV/Edge Config/Redis). Logo, aqui so validamos assinatura
  // e expiracao: um token revogado AINDA abre as PAGINAS (casca HTML, sem dados) ate expirar.
  // Os dados vem das /api, onde o router trata o token revogado como "sem sessao" (401) — mas
  // tambem por instancia (best-effort): outra instancia fria pode aceita-lo ate o exp do token.
  // O logout apaga o cookie do navegador. Fechar o gap exige armazenamento duravel compartilhado.
  const verified = verifyStiHubSessionToken(input.sessionToken);
  const isApi = input.pathname.startsWith('/api/');
  const requiredModule = classifyRouteRequiredModule(input.pathname);

  if (verified.valid && verified.claims) {
    const claims = verified.claims;
    if (requiredModule) {
      const enabled = Array.isArray(claims.enabledModules)
        ? claims.enabledModules
        : ['CRM', 'ERP', 'CHAMADOS'];
      const modAccess = claims.moduleAccess || {
        crm: enabled.includes('CRM'),
        erp: enabled.includes('ERP'),
        chamados: enabled.includes('CHAMADOS'),
      };
      const hasModule =
        (requiredModule === 'CRM' && modAccess.crm) ||
        (requiredModule === 'ERP' && modAccess.erp) ||
        (requiredModule === 'CHAMADOS' && modAccess.chamados) ||
        (requiredModule === 'CRM' && modAccess.chamados && isChamadosContactsReadRoute(input.pathname, input.method));

      if (!hasModule) {
        return {
          allowed: false,
          isPublicRoute: false,
          redirectTo: isApi ? null : `/?moduleBlocked=${requiredModule}`,
          statusCode: isApi ? 403 : 307,
          reason: `MODULE_${requiredModule}_FORBIDDEN`,
          requiredModule,
          claims,
        };
      }
    }

    if (isProposalMutationPath(input.pathname, input.method)) {
      const erpRole = resolveErpAccountRoleFromClaims(claims);
      if (!(PROPOSAL_EDITOR_ERP_ROLES as readonly string[]).includes(erpRole)) {
        return {
          allowed: false,
          isPublicRoute: false,
          redirectTo: null,
          statusCode: 403,
          reason: 'ERP_PROPOSAL_ROLE_FORBIDDEN',
          requiredModule,
          claims,
        };
      }
    }

    return {
      allowed: true,
      isPublicRoute: false,
      redirectTo: null,
      statusCode: 200,
      reason: 'MFA_SESSION_VERIFIED',
      requiredModule,
      claims,
    };
  }

  // Contencao 29/10/2026: NAO existe mais fallback anonimo (DEFAULT_ADMIN_SESSION_FALLBACK).
  // Sem sessao MFA assinada valida => 401 (API) ou redirect para /login (paginas), sempre.
  // enforceStrictLock e mantido na assinatura apenas por compatibilidade e e ignorado.
  void input.enforceStrictLock;
  return {
    allowed: false,
    isPublicRoute: false,
    redirectTo: isApi ? null : `/login?next=${encodeURIComponent(loginNextTarget(input.pathname, input.search))}`,
    statusCode: isApi ? 401 : 307,
    reason:
      verified.reason === 'MISSING_SESSION_TOKEN'
        ? 'MFA_AUTH_REQUIRED'
        : verified.reason,
    requiredModule,
  };
}

export function isChatwootPanelPath(pathname: string): boolean {
  return ((pathname || '/').replace(/\/+$/, '') || '/') === '/chatwoot';
}

/**
 * O Chatwoot abriu outra página do STI-hub dentro do iframe (ex.: Dashboard App cadastrado com a
 * raiz em vez de /chatwoot). Essas páginas são SAMEORIGIN e o navegador mostraria "refused to
 * connect"; manda para o painel, que é a única página que o Chatwoot pode emoldurar.
 * Só navegação GET de iframe vinda de outra origem; API e arquivos do Next ficam de fora.
 */
export function chatwootIframeRedirectPath(
  method: string,
  pathname: string,
  search: string,
  headers: { get(name: string): string | null },
  chatwootOrigin: string | null = chatwootDashboardOrigin()
): string | null {
  if (!chatwootOrigin) return null;
  if (method !== 'GET' && method !== 'HEAD') return null;
  if ((headers.get('sec-fetch-dest') || '').toLowerCase() !== 'iframe') return null;
  const site = (headers.get('sec-fetch-site') || '').toLowerCase();
  if (!site || site === 'same-origin') return null;
  const p = pathname || '/';
  if (isChatwootPanelPath(p) || p.startsWith('/api/') || p.startsWith('/_next/') || /\.[a-z0-9]{1,8}$/i.test(p)) return null;
  return `/chatwoot${search || ''}`;
}

export function applyBaseSecurityHeaders(res: NextResponse, guardReason: string, pathname = ''): NextResponse {
  res.headers.set('x-stihub-auth-guard', guardReason);
  res.headers.set('X-Content-Type-Options', 'nosniff');
  res.headers.set('X-Frame-Options', 'SAMEORIGIN');
  res.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.headers.set('X-XSS-Protection', '1; mode=block');
  res.headers.set('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
  // Recusas da camada IAM (401/403 JSON) nunca ficam em cache do navegador/proxy (CISO 10/12).
  if ((res.status === 401 || res.status === 403) && !res.headers.get('Cache-Control')) {
    res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    res.headers.set('Pragma', 'no-cache');
  }
  // Painel do Chatwoot: só esta página pode ser emoldurada, e só pelo Chatwoot configurado.
  if (isChatwootPanelPath(pathname)) {
    const cw = chatwootDashboardOrigin();
    res.headers.delete('X-Frame-Options');
    res.headers.set('Content-Security-Policy', `frame-ancestors 'self'${cw ? ` ${cw}` : ''}`);
  }
  if (isSensitiveProposalPath(pathname)) {
    // Pacote G: /proposta/* e /api/erp/proposals/* => no-referrer, no-store, noindex.
    for (const [k, v] of Object.entries(SENSITIVE_PROPOSAL_HEADERS)) res.headers.set(k, v);
  } else {
    res.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  }
  return res;
}

export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const applySecurityHeaders = (res: NextResponse, guardReason: string) =>
    applyBaseSecurityHeaders(res, guardReason, pathname);

  // Trava de origem (Cloud Run): recusa tudo sem X-STI-Origin-Auth valido.
  // Excecao: GET das rotas de cron com Bearer OIDC (forma de JWT); a assinatura
  // e conferida no bridge. Sem o secret no Cloud Run, falha fechado.
  const originLock = evaluateOriginLock({
    pathname,
    method: req.method,
    authorization: req.headers.get('authorization'),
    headers: req.headers,
  });
  if (!originLock.allowed) {
    return applySecurityHeaders(
      NextResponse.json(
        { error: 'Origem da requisicao nao autorizada.', code: originLock.code },
        { status: 403 }
      ),
      originLock.code
    );
  }

  const iframeAlvo = chatwootIframeRedirectPath(req.method, pathname, req.nextUrl.search, req.headers);
  if (iframeAlvo) {
    const destino = req.nextUrl.clone();
    destino.pathname = '/chatwoot';
    return applySecurityHeaders(NextResponse.redirect(destino, 307), 'chatwoot-iframe-redirect');
  }

  // Conta de servico (Assistente de Vendas): Bearer stihub_svc_... SEM cookie/header de sessao.
  // Avaliada antes das rotas publicas: com Bearer de servico nada e "publico" (nem /api/auth/*).
  // Com cookie de sessao junto, o Bearer e ignorado (nunca mistura identidades).
  const svcToken = parseServiceBearer(req.headers.get('authorization'));
  const hasSessionCredential = Boolean(
    req.cookies.get('stihub_session')?.value || req.headers.get('x-stihub-session')
  );
  if (svcToken !== null && !hasSessionCredential) {
    const svc = evaluateServiceBearerAtEdge({ method: req.method, pathname, token: svcToken });
    if (!svc.allowed) {
      return applySecurityHeaders(
        NextResponse.json(
          {
            error:
              svc.status === 403
                ? 'Acesso negado: operação fora do escopo autorizado para a conta de serviço.'
                : 'Credencial de serviço inválida ou não habilitada.',
            code: svc.code,
          },
          { status: svc.status }
        ),
        svc.code
      );
    }
    return applySecurityHeaders(NextResponse.next(), 'service-account-bearer');
  }

  // HOTFIX 29/10/2026: rotas administrativas de IAM (/api/admin|rbac|iam/*, aliases,
  // qualquer caixa/barra/%2F) exigem sessao MFA + alcada IAM, em qualquer metodo. Avaliado
  // antes das rotas publicas porque /api/auth/send-invite ficava sob o prefixo publico /api/auth.
  if (isIamAdminRoute(pathname)) {
    const iamSessionToken =
      req.cookies.get('stihub_session')?.value || req.headers.get('x-stihub-session') || null;
    const v = verifyStiHubSessionToken(iamSessionToken);
    if (!v.valid || !v.claims || !v.claims.mfaVerified) {
      return applySecurityHeaders(
        NextResponse.json(
          { error: 'Acesso não autorizado. Autenticação corporativa STI-hub + MFA 2FA obrigatória.', code: 'MFA_AUTH_REQUIRED' },
          { status: 401 }
        ),
        'IAM_ADMIN_AUTH_REQUIRED'
      );
    }
    if (!claimsMayManageIam(v.claims)) {
      return applySecurityHeaders(
        NextResponse.json(
          {
            error: 'Permissão negada: seu perfil não possui alçada para consultar ou alterar usuários, papéis ou políticas IAM/RBAC.',
            code: 'IAM_ADMIN_FORBIDDEN',
          },
          { status: 403 }
        ),
        'IAM_ADMIN_FORBIDDEN'
      );
    }
  }

  // API v1 / MCP / OAuth / metadata: o handler autentica (nunca redirect HTML de login aqui).
  if (isSelfAuthenticatedIntegrationPath(pathname)) {
    return applySecurityHeaders(NextResponse.next(), 'integration-self-auth');
  }

  if (isPublicStiHubPath(pathname, req.method)) {
    return applySecurityHeaders(NextResponse.next(), 'public-allowed');
  }

  const sessionToken =
    req.cookies.get('stihub_session')?.value ||
    req.headers.get('x-stihub-session') ||
    null;

  const isLoggedOutCookie = req.cookies.get('stihub_logged_out')?.value === '1';

  // Cron (Cloud Scheduler OIDC ou compatibilidade CRON_SECRET): GET exactos nas rotas
  // de cron. O Edge so compara o Bearer CRON_SECRET em tempo constante, ou deixa passar
  // um Bearer em forma de JWT quando o OIDC esta configurado; a assinatura e conferida
  // no bridge (Node) antes de _cronAuthorized.
  const cronSecret = process.env.CRON_SECRET?.trim();
  const isCronGetPath =
    req.method === 'GET' &&
    (pathname === '/api/erp/daily-sync' ||
      pathname === '/api/crm/proposal-followup' ||
      pathname === '/api/tickets/email-intake/poll' ||
      pathname === '/api/tickets/email-intake/subscriptions/renew' ||
      pathname === '/api/cron/sequences' ||
      pathname === '/api/cron/marketing' ||
      pathname === '/api/cron/workflows' ||
      pathname === '/api/cron/won-workflow-delays');
  const authz = req.headers.get('authorization') || '';
  const cronSecretOk =
    Boolean(cronSecret && cronSecret.length >= 16 && constantTimeEqual(authz, `Bearer ${cronSecret}`));
  const cronOidcLooksOk = isCronOidcConfigured() && looksLikeBearerJwt(authz);
  if (isCronGetPath && (cronSecretOk || cronOidcLooksOk)) {
    return applySecurityHeaders(NextResponse.next(), cronSecretOk ? 'cron-secret-allowed' : 'cron-oidc-allowed');
  }

  // Bloqueio estrito em todas as paginas e em todas as rotas /api nao publicas:
  // sem sessao MFA valida (cookie stihub_session ou header x-stihub-session) => 401 JSON.
  // Nao ha mais relaxamento por referer, STI_HUB_STRICT_AUTH ou STI_HUB_STRICT_API_AUTH.
  void isLoggedOutCookie;
  const enforceStrictLock = true;

  const decision = evaluateStiHubRouteProtection({
    pathname,
    search: req.nextUrl.search,
    method: req.method,
    sessionToken,
    enforceStrictLock,
  });

  if (!decision.allowed) {
    if (decision.redirectTo) {
      const redirectRes = NextResponse.redirect(new URL(decision.redirectTo, req.url));
      if (sessionToken && decision.statusCode !== 403) {
        redirectRes.cookies.delete('stihub_session');
      }
      return applySecurityHeaders(redirectRes, decision.reason);
    }
    return applySecurityHeaders(
      NextResponse.json(
        {
          error:
            decision.reason === 'ERP_PROPOSAL_ROLE_FORBIDDEN'
              ? 'Acesso negado: somente perfis ERP Administrador ou ERP Comercial podem editar ou restaurar versões de propostas.'
              : decision.statusCode === 403
                ? `Acesso negado pela política IAM: seu usuário não possui o módulo ${decision.requiredModule} habilitado.`
                : 'Acesso não autorizado. Autenticação corporativa STI-hub + MFA 2FA obrigatória.',
          code: decision.reason,
          requiredModule: decision.requiredModule || undefined,
        },
        { status: decision.statusCode }
      ),
      decision.reason
    );
  }

  return applySecurityHeaders(NextResponse.next(), decision.reason);
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};

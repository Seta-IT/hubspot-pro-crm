// ============================================================================
// Configuracoes > MCP e chaves de API: a tela monta o pedido de criacao de chave e os
// trechos de conexao. Garante que cada preset da tela e aceito pelo servidor para um
// admin, que o segredo volta uma vez e funciona no /api/mcp, que a revogacao corta o
// acesso e que a tela nao oferece escopos perigosos (Lote 3). Sem rede e sem Postgres.
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInMemoryRepository } from '../src/db/repository';
import { CrmApiRouter } from '../src/api/router';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { RouterDataPort } from '../src/modules/integration/data-port';
import { TestOnlyMemoryIntegrationStore } from '../src/modules/integration/store-memory';
import { defaultLimits, type IntegrationDeps } from '../src/modules/integration/runtime';
import type { IntegrationHttpRequest, IntegrationHttpResponse } from '../src/modules/integration/http';
import { handleIamIntegrationKeys } from '../src/modules/integration/iam-keys';
import { handleMcp } from '../src/modules/integration/mcp';
import { LOTE3_DANGEROUS_SCOPES } from '../src/modules/integration/scopes';
import {
  MCP_PRESETS,
  MCP_UI_SCOPES,
  mcpClientSnippets,
  mcpEndpoint,
  moduleAccessForScopes,
} from '../src/app/components/McpIntegrationsPanel';
import { SETTINGS_NAV_ITEMS } from '../src/app/lib/hubspot-nav';
import { appLabel } from '../src/app/components/ConnectedAppsPanel';
import type { TestOnlyMemoryIntegrationStore as MemStore } from '../src/modules/integration/store-memory';

const ADMIN = { uid: 'usr-mcp-admin', email: 'admin.mcp@seta.test', name: 'Admin MCP' };
const ROOT = join(__dirname, '..', '..');

function makeEnv() {
  const repo = createInMemoryRepository();
  const router = new CrmApiRouter(repo);
  repo.upsertRbacUser({ id: ADMIN.uid, email: ADMIN.email, name: ADMIN.name, roleId: 'SUPER_ADMIN' as never, scope: 'TODOS' as never, active: true });
  const r = repo.getRbacState().users.find((x) => x.id === ADMIN.uid)!;
  r.active = true;
  r.moduleAccess = { crm: true, erp: true, chamados: true };
  r.crmPermissions = {
    ...(r.crmPermissions as NonNullable<typeof r.crmPermissions>),
    portfolioScope: 'TODOS' as never,
    contactsAccess: 'FULL',
    companiesAccess: 'FULL',
    dealsFunnelAccess: 'FULL',
    ticketsServiceDeskAccess: 'FULL',
    marketingAutomationAccess: 'FULL',
  };
  r.erpPermissions = {
    ...(r.erpPermissions as NonNullable<typeof r.erpPermissions>),
    financeBanksAccess: 'FULL',
    fiscalIssuanceAccess: 'FULL',
    proposalsQuotesAccess: 'FULL',
    stockOsSalesAccess: 'FULL',
    rentalContractsAccess: 'FULL',
    canViewBankBalances: true,
  } as never;
  const deps: IntegrationDeps = {
    store: new TestOnlyMemoryIntegrationStore(),
    createDataPort: () => new RouterDataPort(router),
    now: () => new Date(),
    limits: { ...defaultLimits(), perCredentialPerMinute: 5000, oauthPerIpPerMinute: 1000 },
  };
  return { deps };
}

const session = () =>
  signStiHubSessionToken({
    uid: ADMIN.uid,
    email: ADMIN.email,
    name: ADMIN.name,
    roleId: 'SUPER_ADMIN',
    scope: 'TODOS',
    enabledModules: ['CRM', 'ERP', 'CHAMADOS'],
    moduleAccess: { crm: true, erp: true, chamados: true },
    canManageUsersRbac: true,
    mfaVerified: true,
    mfaMethod: 'TOTP_AUTHENTICATOR',
    iat: Date.now(),
    exp: Date.now() + 3_600_000,
  } as never);

function req(method: string, path: string, opts: { headers?: Record<string, string>; body?: unknown; session?: string } = {}): IntegrationHttpRequest {
  return {
    method,
    path,
    headers: opts.headers || {},
    query: {},
    body: opts.body,
    cookies: opts.session ? { stihub_session: opts.session } : {},
    ip: '200.10.10.12',
    origin: 'https://stihub.test',
  };
}
const body = (r: IntegrationHttpResponse) => r.body as any;

/** O mesmo corpo que a tela envia ao clicar em "Criar chave". */
function uiCreateBody(name: string, scopes: string[], ttlDays = 90) {
  return {
    name,
    scopes,
    portfolioScope: 'PROPRIOS',
    moduleAccess: moduleAccessForScopes(scopes),
    ownerUserId: ADMIN.uid,
    expiresAt: new Date(Date.now() + ttlDays * 86_400_000 - 60_000).toISOString(),
  };
}

describe('Configuracoes > MCP e chaves de API', () => {
  it('a tela nao oferece escopos perigosos (exclusao, envio, emissao, baixa)', () => {
    assert.ok(MCP_UI_SCOPES.length > 20);
    for (const s of MCP_UI_SCOPES) assert.equal(LOTE3_DANGEROUS_SCOPES.has(s), false, s);
    for (const p of MCP_PRESETS) for (const s of p.scopes) assert.ok(MCP_UI_SCOPES.includes(s), s);
  });

  it('moduleAccess sai dos escopos escolhidos', () => {
    assert.deepEqual(moduleAccessForScopes(['crm:contacts:read']), { crm: true, chamados: false, erp: false });
    assert.deepEqual(moduleAccessForScopes(['tickets:read', 'erp:proposals:read']), { crm: false, chamados: true, erp: true });
    assert.deepEqual(moduleAccessForScopes(['openapi:read']), { crm: false, chamados: false, erp: false });
  });

  it('cada preset da tela, com validade de 365 dias, e aceito pelo servidor', async () => {
    const { deps } = makeEnv();
    for (const p of MCP_PRESETS) {
      const res = await handleIamIntegrationKeys(req('POST', '/api/iam/integration-keys', { session: session(), body: uiCreateBody(p.label, p.scopes, 365) }), deps);
      assert.equal(res.status, 201, `${p.id}: ${JSON.stringify(res.body)}`);
      assert.match(body(res).secret, /^stihub_int_/);
    }
    const list = await handleIamIntegrationKeys(req('GET', '/api/iam/integration-keys', { session: session() }), deps);
    assert.equal(list.status, 200);
    assert.equal(body(list).data.length, MCP_PRESETS.length);
    assert.equal(JSON.stringify(body(list)).includes('keyHash'), false);
  });

  it('o segredo criado pela tela abre o MCP; depois de revogado, para de funcionar', async () => {
    const { deps } = makeEnv();
    const created = await handleIamIntegrationKeys(
      req('POST', '/api/iam/integration-keys', { session: session(), body: uiCreateBody('Claude Code', MCP_PRESETS[0].scopes) }),
      deps
    );
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const secret = body(created).secret as string;
    const keyId = body(created).data.id as string;
    const call = () =>
      handleMcp(
        req('POST', '/api/mcp', {
          headers: { authorization: `Bearer ${secret}`, accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
          body: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
        }),
        deps
      );
    const ok = await call();
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const tools = (body(ok).result.tools as Array<{ name: string }>).map((t) => t.name);
    assert.ok(tools.includes('crm_contacts_list'), tools.join(','));
    assert.equal(tools.some((t) => t.startsWith('erp_')), false);

    const rev = await handleIamIntegrationKeys(req('POST', `/api/iam/integration-keys/${keyId}/revoke`, { session: session() }), deps);
    assert.equal(rev.status, 200);
    assert.equal(body(rev).data.status, 'REVOKED');
    const denied = await call();
    assert.equal(denied.status, 401);
  });

  it('trechos de conexao usam o endereco do STI-hub e o segredo', () => {
    assert.equal(mcpEndpoint('https://sti-hub.setatelecom.com.br/'), 'https://sti-hub.setatelecom.com.br/api/mcp');
    const s = mcpClientSnippets('https://x.test', 'stihub_int_abc');
    assert.match(s.claudeCode, /claude mcp add --transport http sti-hub https:\/\/x\.test\/api\/mcp --header "Authorization: Bearer stihub_int_abc"/);
    assert.equal(JSON.parse(s.jsonConfig).mcpServers['sti-hub'].headers.Authorization, 'Bearer stihub_int_abc');
    assert.match(mcpClientSnippets('https://x.test').claudeCode, /<SUA_CHAVE_stihub_int>/);
  });

  it('item de menu em Configuracoes, so para admin, e aba ligada no painel', () => {
    const item = SETTINGS_NAV_ITEMS.find((i) => i.id === 'account-mcp');
    assert.ok(item);
    assert.equal(item!.adminSubView, 'MCP_INTEGRATIONS');
    assert.equal(item!.requiresAdmin, true);
    const panel = readFileSync(join(ROOT, 'src/app/components/StiHubAdminRbacPanel.tsx'), 'utf8');
    assert.match(panel, /subView === 'MCP_INTEGRATIONS'/);
    assert.match(panel, /<McpIntegrationsPanel/);
  });
});

describe('MCP e chaves de API tambem no menu Configuracoes do ERP', () => {
  it('item CFG_MCP no menu do ERP abre a aba MCP_INTEGRATIONS', () => {
    const sidebar = readFileSync(join(ROOT, 'src/app/components/GestaoClickSidebar.tsx'), 'utf8');
    assert.match(sidebar, /\{ id: 'CFG_MCP', label: 'API e MCP' \}/);
    assert.match(sidebar, /\{ id: 'CFG_APPS', label: 'Aplicativos conectados' \}/);
    const tab = readFileSync(join(ROOT, 'src/app/components/ErpGestaoClickTab.tsx'), 'utf8');
    assert.match(tab, /activeSubId === 'CFG_MCP'\s*\?\s*'MCP_INTEGRATIONS'/);
    assert.match(tab, /activeSubId === 'CFG_APPS'\s*\?\s*'CONNECTED_APPS'/);
  });
});

describe('Configuracoes > Aplicativos conectados', () => {
  const tok = (id: string, clientId: string, userId: string, createdAt: string, extra: Record<string, unknown> = {}) => ({
    id,
    accessTokenHash: `a-${id}`,
    refreshTokenHash: `r-${id}`,
    clientId,
    userId,
    scope: 'crm:contacts:read crm:deals:write',
    portfolioScope: 'PROPRIOS' as const,
    moduleAccess: { crm: true, chamados: false, erp: false },
    teamMemberIds: [],
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    refreshExpiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    revokedAt: null,
    createdAt,
    ...extra,
  });

  it('lista uma linha por app e usuario, so com tokens ativos, e desconecta revogando todos', async () => {
    const { deps } = makeEnv();
    const store = deps.store as MemStore;
    await store.insertOAuthClient({
      clientId: 'stihub_oc_claude',
      clientSecretHash: null,
      clientName: 'Claude',
      redirectUris: ['https://claude.ai/api/mcp/auth_callback'],
      grantTypes: ['authorization_code', 'refresh_token'],
      responseTypes: ['code'],
      scope: 'crm:contacts:read',
      tokenEndpointAuthMethod: 'none',
      createdByIp: null,
      createdAt: '2026-12-01T00:00:00.000Z',
      revokedAt: null,
    });
    await store.insertToken(tok('t1', 'stihub_oc_claude', ADMIN.uid, '2026-12-10T10:00:00.000Z'));
    await store.insertToken(tok('t2', 'stihub_oc_claude', ADMIN.uid, '2026-12-17T10:00:00.000Z'));
    await store.insertToken(tok('t3', 'stihub_oc_claude', ADMIN.uid, '2026-12-05T10:00:00.000Z', { revokedAt: '2026-12-06T00:00:00.000Z' }));
    await store.insertToken(
      tok('t4', 'stihub_oc_claude', 'usr-outro', '2026-12-01T10:00:00.000Z', {
        expiresAt: '2026-12-01T11:00:00.000Z',
        refreshExpiresAt: '2026-12-02T10:00:00.000Z',
      })
    );

    const list = await handleIamIntegrationKeys(req('GET', '/api/iam/integration-keys/connected-apps', { session: session() }), deps);
    assert.equal(list.status, 200, JSON.stringify(list.body));
    const rows = body(list).data;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].clientName, 'Claude');
    assert.deepEqual(rows[0].redirectHosts, ['claude.ai']);
    assert.equal(rows[0].activeTokens, 2);
    assert.equal(rows[0].connectedAt, '2026-12-10T10:00:00.000Z');
    assert.equal(rows[0].lastActivityAt, '2026-12-17T10:00:00.000Z');
    assert.deepEqual(rows[0].scopes, ['crm:contacts:read', 'crm:deals:write']);
    assert.equal(JSON.stringify(rows).includes('Hash'), false);
    assert.equal(appLabel(rows[0]), 'Claude');

    const rev = await handleIamIntegrationKeys(
      req('POST', `/api/iam/integration-keys/connected-apps/stihub_oc_claude/${ADMIN.uid}/revoke`, { session: session() }),
      deps
    );
    assert.equal(rev.status, 200, JSON.stringify(rev.body));
    assert.equal(body(rev).data.revokedTokens, 2);
    const after = await handleIamIntegrationKeys(req('GET', '/api/iam/integration-keys/connected-apps', { session: session() }), deps);
    assert.equal(body(after).data.length, 0);
    const again = await handleIamIntegrationKeys(
      req('POST', `/api/iam/integration-keys/connected-apps/stihub_oc_claude/${ADMIN.uid}/revoke`, { session: session() }),
      deps
    );
    assert.equal(again.status, 404);
  });

  it('sem sessao de admin nao lista nem desconecta', async () => {
    const { deps } = makeEnv();
    const list = await handleIamIntegrationKeys(req('GET', '/api/iam/integration-keys/connected-apps'), deps);
    assert.equal(list.status, 401);
    const rev = await handleIamIntegrationKeys(req('POST', '/api/iam/integration-keys/connected-apps/x/y/revoke'), deps);
    assert.equal(rev.status, 401);
  });

  it('item Aplicativos conectados no menu, so admin, ao lado de API e MCP', () => {
    const apps = SETTINGS_NAV_ITEMS.find((i) => i.id === 'account-connected-apps');
    const mcp = SETTINGS_NAV_ITEMS.find((i) => i.id === 'account-mcp');
    assert.ok(apps && mcp);
    assert.equal(apps!.adminSubView, 'CONNECTED_APPS');
    assert.equal(apps!.requiresAdmin, true);
    assert.equal(mcp!.label, 'API e MCP');
  });
});

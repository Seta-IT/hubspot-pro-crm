// Configurações > Integrações (17/12/2026): painel de conexões com outros apps.
// A antiga tela "Homologação da migração" (lista fixa no código) foi removida.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { CrmApiRouter } from '../src/api/router';
import { createInMemoryRepository } from './helpers/legacy-proposal-fixtures';
import { MemoryMailboxStore } from '../src/modules/email/mailbox-store';
import { buildConnectionsStatus, type ConnectionFacts } from '../src/modules/integration/connections-status';
import { withMcpKeySummary } from '../src/app/components/IntegrationsPanel';
import { SETTINGS_NAV_ITEMS } from '../src/app/lib/hubspot-nav';
import { GESTAO_CLICK_MENU_TREE } from '../src/app/components/GestaoClickSidebar';

const src = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

const HTTP = { _fromHttpBridge: '1' };
const tok = (uid: string, email: string, roleId: string, extra: Record<string, unknown> = {}) =>
  signStiHubSessionToken({
    uid, email, name: 'Teste', roleId, scope: roleId === 'SUPER_ADMIN' ? 'TODOS' : 'PROPRIOS',
    enabledModules: ['CRM', 'ERP', 'CHAMADOS'], moduleAccess: { crm: true, erp: true, chamados: true },
    mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR', iat: Date.now() - 1000, exp: Date.now() + 3_600_000, ...extra,
  } as Parameters<typeof signStiHubSessionToken>[0]);
const ADMIN = () => ({ ...HTTP, _sessionToken: tok('usr-seta-01', 'marcelo.mira@setatelecom.com.br', 'SUPER_ADMIN', { canManageUsersRbac: true }) });
const SELLER = () => ({ ...HTTP, _sessionToken: tok('usr-seta-03', 'marialuiza@setatelecom.com.br', 'VENDEDOR_SALES') });

const BASE: ConnectionFacts = {
  gestaoClick: { credentialsConfigured: true, storeName: 'Matriz', lastSyncAt: '2026-12-17T10:00:00.000Z', proposalExportEnabled: false },
  hubspot: { tokenConfigured: true, importedActivities: 1234 },
  chatwoot: { configured: true, origin: 'https://wapp.setatelecom.com.br' },
  microsoft365: { appConfigured: true, encKeyConfigured: true, calendarSync: false, mailboxesActive: 3, mailboxesReconnect: 0 },
  emailSending: { resendConfigured: true, smtpConfigured: false, fromEmail: 'nao-responda@setatelecom.com.br' },
};

describe('buildConnectionsStatus', () => {
  it('lista as seis conexões na ordem do painel', () => {
    const ids = buildConnectionsStatus(BASE).map((c) => c.id);
    assert.deepEqual(ids, ['GESTAOCLICK', 'HUBSPOT', 'CHATWOOT', 'MICROSOFT_365', 'EMAIL_ENVIO', 'MCP_API']);
  });
  it('estados: conectado, desligado, caixas a reconectar e app sem chave de criptografia', () => {
    const on = buildConnectionsStatus(BASE);
    assert.equal(on.find((c) => c.id === 'GESTAOCLICK')?.state, 'CONECTADO');
    assert.equal(on.find((c) => c.id === 'CHATWOOT')?.details[0]?.value, 'wapp.setatelecom.com.br');
    const off = buildConnectionsStatus({
      ...BASE,
      gestaoClick: { ...BASE.gestaoClick, credentialsConfigured: false },
      hubspot: { tokenConfigured: false },
      chatwoot: { configured: false, origin: null },
      emailSending: { resendConfigured: false, smtpConfigured: false },
    });
    for (const id of ['GESTAOCLICK', 'HUBSPOT', 'CHATWOOT', 'EMAIL_ENVIO']) assert.equal(off.find((c) => c.id === id)?.state, 'DESLIGADO', id);
    const rec = buildConnectionsStatus({ ...BASE, microsoft365: { ...BASE.microsoft365, mailboxesReconnect: 2 } });
    assert.equal(rec.find((c) => c.id === 'MICROSOFT_365')?.state, 'ATENCAO');
    const noKey = buildConnectionsStatus({ ...BASE, microsoft365: { ...BASE.microsoft365, encKeyConfigured: false } });
    assert.equal(noKey.find((c) => c.id === 'MICROSOFT_365')?.summary, 'Falta a chave de criptografia das caixas');
    const none = buildConnectionsStatus({ ...BASE, microsoft365: { ...BASE.microsoft365, mailboxesActive: 0 } });
    assert.equal(none.find((c) => c.id === 'MICROSOFT_365')?.state, 'PARCIAL');
  });
  it('nunca devolve segredo: só textos e contagens', () => {
    const json = JSON.stringify(buildConnectionsStatus(BASE));
    assert.doesNotMatch(json, /token":|secret|re_[A-Za-z0-9]/i);
  });
  it('cartão do MCP usa as chaves reais', () => {
    const list = buildConnectionsStatus(BASE);
    assert.equal(withMcpKeySummary(list, { active: 0, lastUsedAt: null }).find((c) => c.id === 'MCP_API')?.state, 'PARCIAL');
    const two = withMcpKeySummary(list, { active: 2, lastUsedAt: '2026-12-17T12:00:00.000Z' }).find((c) => c.id === 'MCP_API');
    assert.equal(two?.summary, '2 chaves ativas');
    assert.equal(withMcpKeySummary(list, null), list);
    const apps = withMcpKeySummary(list, { active: 0, lastUsedAt: null, connectedApps: 1 }).find((c) => c.id === 'MCP_API');
    assert.equal(apps?.state, 'CONECTADO');
    assert.ok(apps?.details.some((d) => d.label === 'Aplicativos conectados' && d.value === '1'));
  });
});

describe('GET /api/admin/integrations', () => {
  it('admin recebe a lista; vendedor recebe 403', async () => {
    const router = new CrmApiRouter(createInMemoryRepository(), { mailboxStore: new MemoryMailboxStore() });
    const ok = await router.dispatch({ method: 'GET', path: '/api/admin/integrations', query: ADMIN() });
    assert.equal(ok.status, 200);
    const data = (ok.body as { data: Array<{ id: string }> }).data;
    assert.equal(data.length, 6);
    const denied = await router.dispatch({ method: 'GET', path: '/api/admin/integrations', query: SELLER() });
    assert.equal(denied.status, 403);
  });
  it('a rota da homologação fictícia não existe mais', async () => {
    const router = new CrmApiRouter(createInMemoryRepository(), { mailboxStore: new MemoryMailboxStore() });
    const r = await router.dispatch({ method: 'GET', path: '/api/admin/migration-checklist', query: ADMIN() });
    assert.notEqual(r.status, 200);
    const s = await router.dispatch({ method: 'GET', path: '/api/admin/settings', query: ADMIN() });
    assert.equal((s.body as { data: Record<string, unknown> }).data.migrationChecklist, undefined);
  });
});

describe('Navegação', () => {
  it('Integrações abre o painel de conexões, só para admin', () => {
    const item = SETTINGS_NAV_ITEMS.find((i) => i.id === 'account-integrations');
    assert.equal(item?.adminSubView, 'INTEGRATIONS');
    assert.equal(item?.requiresAdmin, true);
    assert.equal(item?.erpConfigSubId, undefined);
  });
  it('Homologação saiu do ERP e da Central', () => {
    const labels = GESTAO_CLICK_MENU_TREE.flatMap((g) => (g.subItems || []).map((x) => x.label));
    assert.ok(!labels.includes('Homologação'));
    assert.doesNotMatch(src('src/modules/erp/daily-sync-service.ts'), /MIGRATION_CHECKLIST|MUNDIVOX COMUNICACOES LTDA \(CNPJ/);
    assert.match(src('src/app/components/SettingsHubPage.tsx'), /onOpenSettingsItem=\{selectItem\}/);
  });
});

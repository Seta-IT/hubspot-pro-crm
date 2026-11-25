// ============================================================================
// STI-hub — Lote 3 (11.3): Central de Configurações pela engrenagem.
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { createInMemoryRepository } from './helpers/legacy-proposal-fixtures';
import { CrmApiRouter } from '../src/api/router';
import {
  SETTINGS_GROUPS,
  SETTINGS_NAV_ITEMS,
  canSeeSettingsItem,
  filterSettingsItems,
  visibleSettingsItems,
  type NavAccessContext,
} from '../src/app/lib/hubspot-nav';
import {
  DEFAULT_PROFILE_PREFERENCES,
  PROFILE_PHOTO_UNAVAILABLE_REASON,
  initialsFromName,
  joinPersonName,
  normalizeProfilePreferences,
  parseProfilePreferencesPatch,
  splitPersonName,
} from '../src/app/lib/profile-preferences';

const HTTP = { _fromHttpBridge: '1' };
const src = (...p: string[]) => readFileSync(join(process.cwd(), ...p), 'utf8');

function sessionFor(repo: ReturnType<typeof createInMemoryRepository>, uid: string, extra: Record<string, unknown> = {}) {
  const rec = repo.findRbacUserRecord(uid, '');
  assert.ok(rec, `usuario seed ${uid}`);
  return signStiHubSessionToken({
    uid: rec!.id,
    email: rec!.email,
    name: rec!.name,
    roleId: rec!.roleId,
    scope: rec!.scope,
    enabledModules: ['CRM', 'ERP', 'CHAMADOS'],
    moduleAccess: { crm: true, erp: true, chamados: true },
    mfaVerified: true,
    mfaMethod: 'TOTP_AUTHENTICATOR',
    iat: Date.now() - 1000,
    exp: Date.now() + 3_600_000,
    ...extra,
  } as Parameters<typeof signStiHubSessionToken>[0]);
}

const ADMIN_ACCESS: NavAccessContext = {
  moduleAccess: { crm: true, erp: true, chamados: true },
  erpConfig: {
    isAdmin: true,
    canViewReports: true,
    canViewAdminConfig: true,
    canReadCertificate: true,
    canSyncGestaoClick: true,
  },
};

const SALES_ACCESS: NavAccessContext = {
  moduleAccess: { crm: true, erp: false, chamados: false },
  erpConfig: {
    isAdmin: false,
    canViewReports: false,
    canViewAdminConfig: false,
    canReadCertificate: false,
    canSyncGestaoClick: false,
  },
};

describe('Lote 3: navegação da Central de Configurações', () => {
  it('grupos Suas preferências e Gerenciamento de conta estão no menu', () => {
    assert.deepEqual(
      SETTINGS_GROUPS.filter((g) => g.id === 'PREFERENCIAS' || g.id === 'CONTA').map((g) => g.label),
      ['Suas preferências', 'Gerenciamento de conta']
    );
    const ids = SETTINGS_NAV_ITEMS.map((i) => i.id);
    for (const id of ['pref-geral', 'pref-notificacoes', 'account-defaults', 'account-users', 'account-audit', 'account-integrations']) {
      assert.ok(ids.includes(id), id);
    }
  });

  it('itens de conta só aparecem para quem tem permissão; preferências pessoais valem para qualquer usuário', () => {
    const sales = visibleSettingsItems(SALES_ACCESS).map((i) => i.id);
    assert.ok(sales.includes('pref-geral'));
    assert.ok(sales.includes('pref-notificacoes'));
    assert.ok(!sales.includes('account-users'));
    assert.ok(!sales.includes('account-defaults'));
    assert.ok(!sales.includes('account-audit'));
    assert.ok(!sales.includes('account-integrations'));
    const admin = visibleSettingsItems(ADMIN_ACCESS).map((i) => i.id);
    for (const id of ['account-defaults', 'account-users', 'account-audit', 'account-integrations']) {
      assert.ok(admin.includes(id), id);
    }
    const usersItem = SETTINGS_NAV_ITEMS.find((i) => i.id === 'account-users');
    assert.equal(canSeeSettingsItem(usersItem!, SALES_ACCESS), false);
    assert.equal(canSeeSettingsItem(usersItem!, ADMIN_ACCESS), true);
  });

  it('busca "Pesquisar configurações" é sem acento e a tela não tem Upgrade', () => {
    const hits = filterSettingsItems(SETTINGS_NAV_ITEMS, 'notificacoes');
    assert.ok(hits.some((i) => i.id === 'pref-notificacoes'));
    const hub = src('src/app/components/SettingsHubPage.tsx');
    assert.match(hub, /Pesquisar configurações/);
    assert.match(hub, /data-testid="settings-search"/);
    assert.match(hub, /data-testid="settings-sidebar"/);
    assert.doesNotMatch(hub, /Upgrade/i);
    assert.doesNotMatch(src('src/app/components/SettingsProfilePanel.tsx'), /Upgrade/i);
    assert.match(hub, /Perfil/);
    assert.match(hub, /E-mail/);
    assert.match(hub, /Chamadas/);
    assert.match(hub, /Calendário/);
    assert.match(hub, /Tarefas/);
    assert.match(hub, /Segurança/);
    assert.match(hub, /Automação/);
    assert.match(hub, /StiHubAdminRbacPanel/);
    assert.match(src('src/app/page.tsx'), /header-settings-gear/);
    assert.match(src('src/app/page.tsx'), /openSettingsHub\('pref-geral'\)/);
  });
});

describe('Lote 3: preferências de perfil por usuário', () => {
  it('divide nome, gera iniciais e aplica formatos do Brasil', () => {
    assert.deepEqual(splitPersonName('Marcéllo Lopes Mira'), { firstName: 'Marcéllo', lastName: 'Lopes Mira' });
    assert.equal(joinPersonName('Ana', 'Silva'), 'Ana Silva');
    assert.equal(initialsFromName('Ana Silva'), 'AS');
    const prefs = normalizeProfilePreferences({}, { name: 'Ana Silva', phone: '11999990000' });
    assert.equal(prefs.language, 'pt-BR');
    assert.equal(prefs.dateFormat, 'DD/MM/YYYY');
    assert.equal(prefs.timeFormat, 'HH:mm');
    assert.equal(prefs.numberFormat, DEFAULT_PROFILE_PREFERENCES.numberFormat);
    assert.equal(prefs.firstName, 'Ana');
    const bad = parseProfilePreferencesPatch({ language: 'en-US' });
    assert.equal(bad.ok, false);
    const extra = parseProfilePreferencesPatch({ language: 'pt-BR', roleId: 'SUPER_ADMIN' });
    assert.equal(extra.ok, false);
    if (extra.ok === false) assert.equal(extra.code, 'PROFILE_PREFERENCES_ALLOWLIST');
  });

  it('GET/PATCH /api/me/profile-preferences exige MFA e grava só no próprio usuário', async () => {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const admin = sessionFor(repo, 'usr-seta-01');
    const unauth = await router.dispatch({
      method: 'GET',
      path: '/api/me/profile-preferences',
      query: { ...HTTP },
    });
    assert.equal(unauth.status, 401);

    const got = await router.dispatch({
      method: 'GET',
      path: '/api/me/profile-preferences',
      query: { ...HTTP, _sessionToken: admin },
    });
    assert.equal(got.status, 200);
    const body = got.body as { data: { preferences: { language: string; firstName: string }; name: string } };
    assert.equal(body.data.preferences.language, 'pt-BR');
    assert.ok(!('passwordHash' in ((got.body as { data: Record<string, unknown> }).data || {})));

    const saved = await router.dispatch({
      method: 'PATCH',
      path: '/api/me/profile-preferences',
      query: { ...HTTP, _sessionToken: admin },
      body: { firstName: 'Marcéllo', lastName: 'Mira', language: 'pt-BR', dateFormat: 'DD/MM/YYYY' },
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const savedBody = saved.body as { data: { name: string; preferences: { firstName: string; lastName: string } } };
    assert.equal(savedBody.data.name, 'Marcéllo Mira');
    assert.equal(savedBody.data.preferences.lastName, 'Mira');

    const rejected = await router.dispatch({
      method: 'PATCH',
      path: '/api/me/profile-preferences',
      query: { ...HTTP, _sessionToken: admin },
      body: { firstName: 'X', roleId: 'SUPER_ADMIN' },
    });
    assert.equal(rejected.status, 400);
  });

  it('foto usa iniciais e permanece desabilitada sem Blob privado', () => {
    const panel = src('src/app/components/SettingsProfilePanel.tsx');
    assert.match(panel, /settings-profile-initials/);
    assert.match(panel, /settings-profile-photo-upload/);
    assert.match(panel, /disabled/);
    assert.match(panel, /PROFILE_PHOTO_UNAVAILABLE_REASON/);
    assert.match(PROFILE_PHOTO_UNAVAILABLE_REASON, /Vercel Blob privado/);
    const pkg = src('package.json');
    assert.equal(pkg.includes('@vercel/blob'), false);
    assert.equal(src('src/api/router.ts').includes('BLOB_READ_WRITE'), false);
  });
});

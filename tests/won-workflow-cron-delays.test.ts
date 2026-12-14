// ============================================================================
// STI-hub — GET /api/cron/won-workflow-delays (cron do scan-delays do fluxo de negócio ganho), 10/12/2026.
// Sem rede, sem Postgres, sem e-mail/Slack real.
// ============================================================================
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { CrmApiRouter, TRUSTED_INTERNAL_CONTEXT, isAuthorizedWonWorkflowDelaysCron } from '../src/api/router';
import { createInMemoryRepository } from '../src/db/repository';
import { evaluateOriginLock, isOriginLockCronPath } from '../src/app/lib/origin-lock';
import {
  buildWonWorkflowFromProposal,
  MemoryWonWorkflowStore,
  WonWorkflowStoreUnavailableError,
  WON_WORKFLOW_DELAYS_CRON_PATH,
  type WonWorkflowNotification,
  type WonWorkflowNotifier,
} from '../src/modules/deals/won-workflow';

const HTTP = { _fromHttpBridge: '1' };
const CRON = { _fromHttpBridge: '1', _cronAuthorized: '1' };
const P = '/api/cron/won-workflow-delays';
const root = path.resolve(__dirname, '..', '..');
const saved: Record<string, string | undefined> = {};
before(() => {
  saved.S = process.env.STI_HUB_SESSION_SECRET;
  process.env.STI_HUB_SESSION_SECRET = process.env.STI_HUB_SESSION_SECRET || 's'.repeat(48);
});
after(() => {
  if (saved.S === undefined) delete process.env.STI_HUB_SESSION_SECRET;
  else process.env.STI_HUB_SESSION_SECRET = saved.S;
});

class Rec implements WonWorkflowNotifier {
  readonly enabled = true;
  readonly name = 'teste';
  sent: WonWorkflowNotification[] = [];
  async notify(n: WonWorkflowNotification) {
    this.sent.push(n);
    return { delivered: true };
  }
}

async function setup() {
  const repo = createInMemoryRepository();
  const store = new MemoryWonWorkflowStore();
  const notifier = new Rec();
  const router = new CrmApiRouter(repo, { wonWorkflow: { store, notifier } });
  // Fluxo aberto há 30 dias na primeira etapa (SLA de CONTRATO = 3 dias) => atrasado.
  const old = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const c = buildWonWorkflowFromProposal({
    dealId: 'deal-cron-1',
    proposal: { id: 'prop-cron-1', code: '4799', budgetType: 'PRODUTOS', companyName: 'EMPRESA SECRETA LTDA', sellerName: 'Vendedor Y' },
    owner: { id: 'usr-y', name: 'Vendedor Y' },
    proposalLink: '/?tela=ERP_PROPOSALS&proposta=prop-cron-1',
    actor: 'Sistema STI-hub',
    now: old,
  });
  await store.insertIfAbsent(c.workflow, c.tasks);
  const admin = signStiHubSessionToken({
    uid: 'usr-admin-cron', email: 'admin.cron@setatelecom.com.br', name: 'Admin', roleId: 'SUPER_ADMIN', scope: 'TODOS',
    enabledModules: ['CRM', 'ERP', 'CHAMADOS'], moduleAccess: { crm: true, erp: true, chamados: true },
    mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR', erpRole: 'ERP_ADMIN',
    iat: Date.now() - 1000, exp: Date.now() + 3_600_000,
  } as Parameters<typeof signStiHubSessionToken>[0]);
  return { repo, store, notifier, router, admin };
}

describe('GET /api/cron/won-workflow-delays', () => {
  it('constante do caminho e helper de autorização (só GET + bridge + flag do cron)', () => {
    assert.equal(WON_WORKFLOW_DELAYS_CRON_PATH, P);
    assert.equal(isAuthorizedWonWorkflowDelaysCron('GET', P, CRON), true);
    assert.equal(isAuthorizedWonWorkflowDelaysCron('POST', P, CRON), false);
    assert.equal(isAuthorizedWonWorkflowDelaysCron('GET', P, HTTP), false);
    assert.equal(isAuthorizedWonWorkflowDelaysCron('GET', P, { _cronAuthorized: '1' }), false);
    assert.equal(isAuthorizedWonWorkflowDelaysCron('GET', '/api/cron/workflows', CRON), false);
  });

  it('handler: 200 só com contagens, no-store, sem PII; idempotente na 2ª execução (via contexto interno)', async () => {
    const { router, notifier } = await setup();
    const TI = { context: TRUSTED_INTERNAL_CONTEXT } as const;
    const r1 = await router.dispatch({ method: 'GET', path: P, query: {}, ...TI } as never);
    assert.equal(r1.status, 200, JSON.stringify(r1.body));
    assert.deepEqual(r1.body, { data: { checked: 1, notified: 1 } });
    assert.match(String(r1.headers?.['Cache-Control'] || ''), /no-store/);
    const txt = JSON.stringify(r1.body);
    for (const leak of ['EMPRESA', 'Vendedor', 'deal-cron-1', 'prop-cron-1', '4799']) assert.ok(!txt.includes(leak), leak);
    const sentAfter1 = notifier.sent.filter((n) => n.kind === 'ATRASO').length;
    assert.equal(sentAfter1, 1);

    const r2 = await router.dispatch({ method: 'GET', path: P, query: {}, ...TI } as never);
    assert.equal(r2.status, 200);
    assert.deepEqual(r2.body, { data: { checked: 1, notified: 0 } });
    assert.equal(notifier.sent.filter((n) => n.kind === 'ATRASO').length, 1, 'não avisa duas vezes a mesma etapa');
  });

  it('CISO 10/12: GET com cron autorizado pelo bridge => 200 só com contagens; anônimo, flag forjada sem bridge e sessão (comum/admin) não executam', async () => {
    const { router, admin, notifier } = await setup();
    const anon = await router.dispatch({ method: 'GET', path: P, query: { ...HTTP } });
    assert.equal(anon.status, 401);
    const forged = await router.dispatch({ method: 'GET', path: P, query: { _cronAuthorized: '1' } });
    assert.equal(forged.status, 401);
    const adm = await router.dispatch({ method: 'GET', path: P, query: { ...HTTP, _sessionToken: admin } });
    assert.equal(adm.status, 404, String(adm.status));
    // sessão de admin + flag de cron só vale se o bridge marcou o cron (a sessão sozinha não)
    const admFlagNoBridge = await router.dispatch({ method: 'GET', path: P, query: { _sessionToken: admin, _cronAuthorized: '1' } });
    assert.equal(admFlagNoBridge.status, 404, String(admFlagNoBridge.status));
    assert.equal(notifier.sent.filter((n) => n.kind === 'ATRASO').length, 0, 'nenhuma varredura sem autorização');

    const cronHttp = await router.dispatch({ method: 'GET', path: P, query: { ...CRON } });
    assert.equal(cronHttp.status, 200, JSON.stringify(cronHttp.body));
    assert.deepEqual(cronHttp.body, { data: { checked: 1, notified: 1 } });
    assert.match(String(cronHttp.headers?.['Cache-Control'] || ''), /no-store/);
    const again = await router.dispatch({ method: 'GET', path: P, query: { ...CRON } });
    assert.deepEqual(again.body, { data: { checked: 1, notified: 0 } });
    assert.equal(notifier.sent.filter((n) => n.kind === 'ATRASO').length, 1);
  });

  it('CISO 10/12: POST/PUT/PATCH/DELETE/HEAD não executam (401 sem sessão; 404 com sessão; 405 só no contexto interno)', async () => {
    const { router, admin, notifier } = await setup();
    for (const m of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']) {
      const cronM = await router.dispatch({ method: m, path: P, query: { ...CRON }, body: {} });
      assert.equal(cronM.status, 401, `${m} cron: ${cronM.status}`);
      const admM = await router.dispatch({ method: m, path: P, query: { ...HTTP, _sessionToken: admin }, body: {} });
      assert.ok([404, 405].includes(admM.status), `${m} admin: ${admM.status}`);
      const intM = await router.dispatch({ method: m, path: P, query: {}, body: {}, context: TRUSTED_INTERNAL_CONTEXT } as never);
      assert.equal(intM.status, 405, `${m} interno: ${intM.status}`);
      assert.equal(intM.headers?.Allow, 'GET');
    }
    assert.equal(notifier.sent.filter((n) => n.kind === 'ATRASO').length, 0, 'nenhuma varredura fora do GET');
  });

  it('CISO 10/12: correspondência exata de caminho nas 4 travas; prefixo, sufixo, caixa e subcaminho não abrem', async () => {
    const variants = [
      '/api/cron/won-workflow-delays/x',
      '/api/cron/won-workflow-delays-extra',
      '/api/cron/won-workflow',
      '/api/cron/won-workflow-delay',
      '/api/cron/WON-WORKFLOW-DELAYS',
      '/api/cron',
    ];
    const mw = fs.readFileSync(path.join(root, 'src/middleware.ts'), 'utf8');
    const br = fs.readFileSync(path.join(root, 'src/app/api/_bridge.ts'), 'utf8');
    const rt = fs.readFileSync(path.join(root, 'src/api/router.ts'), 'utf8');
    assert.ok(mw.includes("pathname === '/api/cron/won-workflow-delays'"));
    assert.ok(br.includes("cronPath === '/api/cron/won-workflow-delays'"));
    assert.ok(rt.includes('cleanPath === WON_WORKFLOW_DELAYS_CRON_PATH);'), 'gate isCronAuthorized lista a constante');
    for (const src of [mw, br]) {
      assert.ok(!/won-workflow-delays'[^\n]*(startsWith|RegExp|\.test\()/.test(src));
      assert.ok(!/(startsWith|RegExp)\([^\n]*won-workflow-delays/.test(src));
    }
    assert.equal(isOriginLockCronPath(P, 'GET'), true);
    for (const m of ['POST', 'HEAD', 'PUT', 'DELETE']) assert.equal(isOriginLockCronPath(P, m), false, m);
    for (const v of variants) {
      assert.equal(isOriginLockCronPath(v, 'GET'), false, v);
      assert.equal(isAuthorizedWonWorkflowDelaysCron('GET', v, CRON), false, v);
    }
    // as 6 rotas anteriores continuam liberadas
    for (const p of ['/api/erp/daily-sync', '/api/crm/proposal-followup', '/api/tickets/email-intake/poll', '/api/cron/sequences', '/api/cron/marketing', '/api/cron/workflows']) {
      assert.equal(isOriginLockCronPath(p, 'GET'), true, p);
    }
    const { router, notifier } = await setup();
    for (const v of variants) {
      const r = await router.dispatch({ method: 'GET', path: v, query: { ...CRON } });
      assert.notEqual(r.status, 200, `${v}: ${r.status}`);
    }
    assert.equal(notifier.sent.filter((n) => n.kind === 'ATRASO').length, 0);
  });

  it('CISO 10/12: trava de origem — GET com Bearer em forma de JWT passa a exceção de cron; sem ele, 403', () => {
    const env = { K_SERVICE: 'sti-hub', STI_HUB_ORIGIN_SHARED_SECRET: 'x'.repeat(40), CRON_OIDC_AUDIENCE: 'https://sti-hub.setatelecom.com.br', CRON_OIDC_SERVICE_ACCOUNT: 'sa@x.iam.gserviceaccount.com' } as unknown as NodeJS.ProcessEnv;
    const jwt = 'Bearer eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ4In0.c2ln';
    assert.equal(evaluateOriginLock({ pathname: P, method: 'GET', authorization: jwt, headers: {}, env }).allowed, true);
    assert.equal(evaluateOriginLock({ pathname: P, method: 'GET', authorization: null, headers: {}, env }).allowed, false);
    assert.equal(evaluateOriginLock({ pathname: P, method: 'POST', authorization: jwt, headers: {}, env }).allowed, false);
    assert.equal(evaluateOriginLock({ pathname: P + '/x', method: 'GET', authorization: jwt, headers: {}, env }).allowed, false);
  });

  it('CISO 10/12: barra final é normalizada como nas outras rotas de cron; query string comum não muda nada', async () => {
    const { router } = await setup();
    const slash = await router.dispatch({ method: 'GET', path: P + '/', query: { ...CRON } });
    assert.equal(slash.status, 200, String(slash.status));
    const qs = await router.dispatch({ method: 'GET', path: P + '?force=1&_cronAuthorized=1', query: { ...HTTP } });
    assert.equal(qs.status, 401, String(qs.status));
  });

  it('CISO 10/12: duas execuções simultâneas (cron + rota interna) avisam cada etapa uma única vez', async () => {
    const { router, notifier } = await setup();
    const [a, b, c] = await Promise.all([
      router.dispatch({ method: 'GET', path: P, query: { ...CRON } }),
      router.dispatch({ method: 'GET', path: P, query: { ...CRON } }),
      router.dispatch({ method: 'POST', path: '/api/internal/won-workflow/scan-delays', query: {}, body: {}, context: TRUSTED_INTERNAL_CONTEXT } as never),
    ]);
    for (const r of [a, b, c]) assert.equal(r.status, 200, JSON.stringify(r.body));
    const total = [a, b, c].reduce((s, r) => s + Number(((r.body as { data?: { notified?: number } }).data || {}).notified || 0), 0);
    assert.equal(total, 1, 'soma dos avisos = 1');
    assert.equal(notifier.sent.filter((n) => n.kind === 'ATRASO').length, 1);
  });

  it('CISO 10/12: migração 0008 pendente => 503 sem detalhe interno', async () => {
    class Down extends MemoryWonWorkflowStore {
      async listActive(): Promise<never> {
        throw new WonWorkflowStoreUnavailableError();
      }
    }
    const router = new CrmApiRouter(createInMemoryRepository(), { wonWorkflow: { store: new Down(), notifier: new Rec() } });
    const r = await router.dispatch({ method: 'GET', path: P, query: { ...CRON } });
    assert.equal(r.status, 503);
    assert.equal((r.body as { code?: string }).code, 'WON_WORKFLOW_MIGRATION_PENDING');
  });

  it('CISO 10/12: jobs.yaml tem o job dos atrasos no padrão OIDC, 1x/dia', () => {
    const yaml = fs.readFileSync(path.join(root, 'deploy/cloud-scheduler/jobs.yaml'), 'utf8');
    assert.match(yaml, /name: sti-hub-cron-won-workflow-delays\n\s+description: [^\n]+\n\s+schedule: "0 11 \* \* \*"\n\s+uriPath: \/api\/cron\/won-workflow-delays/);
    assert.match(yaml, /oidc:\n\s+serviceAccountEmail: \$\{CRON_OIDC_SERVICE_ACCOUNT\}\n\s+audience: \$\{CRON_OIDC_AUDIENCE:-\$\{STI_HUB_PUBLIC_ORIGIN\}\}/);
    assert.doesNotMatch(yaml, /Authorization:\s*Bearer/);
  });

  it('rota interna POST /api/internal/won-workflow/scan-delays continua igual (GET 405)', async () => {
    const { router } = await setup();
    const postInternal = await router.dispatch({ method: 'POST', path: P, query: {}, body: {}, context: TRUSTED_INTERNAL_CONTEXT } as never);
    assert.equal(postInternal.status, 405);
    assert.equal(postInternal.headers?.Allow, 'GET');
    const internalGet = await router.dispatch({ method: 'GET', path: '/api/internal/won-workflow/scan-delays', query: {}, context: TRUSTED_INTERNAL_CONTEXT } as never);
    assert.equal(internalGet.status, 405);
  });
});

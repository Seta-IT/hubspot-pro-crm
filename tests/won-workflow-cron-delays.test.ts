// ============================================================================
// STI-hub — GET /api/cron/won-workflow-delays (cron do scan-delays do fluxo de negócio ganho), 10/12/2026.
// Sem rede, sem Postgres, sem e-mail/Slack real.
// ============================================================================
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { CrmApiRouter, TRUSTED_INTERNAL_CONTEXT, isAuthorizedWonWorkflowDelaysCron } from '../src/api/router';
import { createInMemoryRepository } from '../src/db/repository';
import {
  buildWonWorkflowFromProposal,
  MemoryWonWorkflowStore,
  WON_WORKFLOW_DELAYS_CRON_PATH,
  type WonWorkflowNotification,
  type WonWorkflowNotifier,
} from '../src/modules/deals/won-workflow';

const HTTP = { _fromHttpBridge: '1' };
const CRON = { _fromHttpBridge: '1', _cronAuthorized: '1' };
const P = '/api/cron/won-workflow-delays';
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

  it('estado atual (antes do diff do CISO no gate): flag do cron via bridge ainda 401; anônimo 401; admin 404; POST 401', async () => {
    const { router, admin, notifier } = await setup();
    const cronHttp = await router.dispatch({ method: 'GET', path: P, query: { ...CRON } });
    assert.equal(cronHttp.status, 401, 'gate isCronAuthorized do router ainda não lista o caminho (diff do CISO)');
    const anon = await router.dispatch({ method: 'GET', path: P, query: { ...HTTP } });
    assert.equal(anon.status, 401);
    const adm = await router.dispatch({ method: 'GET', path: P, query: { ...HTTP, _sessionToken: admin } });
    assert.equal(adm.status, 404, String(adm.status));
    const forged = await router.dispatch({ method: 'GET', path: P, query: { _cronAuthorized: '1' } });
    assert.equal(forged.status, 401);
    const post = await router.dispatch({ method: 'POST', path: P, query: { ...CRON }, body: {} });
    assert.equal(post.status, 401, String(post.status));
    assert.equal(notifier.sent.filter((n) => n.kind === 'ATRASO').length, 0, 'nenhuma varredura sem autorização');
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

// ============================================================================
// SetaDesk - Webhook de e-mail (Graph change notifications) + renovacao das assinaturas.
// Sem rede e sem banco: Graph falso, stores em memoria. Dados sinteticos (example.com).
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { NextRequest } from 'next/server';
import { middleware, isPublicStiHubPath } from '../src/middleware';
import { POST as webhookPOST } from '../src/app/api/tickets/email-intake/webhook/route';
import { GET as renewGET } from '../src/app/api/tickets/email-intake/subscriptions/renew/route';
import {
  handleSetaDeskEmailWebhook,
  processNotifiedMailbox,
  type RunMailboxOutcome,
  type WebhookDeps,
} from '../src/modules/setadesk-email/webhook';
import {
  constantTimeSecretEqual,
  isAcceptableValidationToken,
  isSetaDeskEmailWebhookEnabled,
  resolveWebhookClientState,
  resolveWebhookNotificationUrl,
  resolveWebhookWaitMs,
  SUBSCRIPTION_LIFETIME_MINUTES,
} from '../src/modules/setadesk-email/webhook-config';
import { createMemoryMailSubscriptionStore } from '../src/modules/setadesk-email/subscription-store';
import { ensureMailSubscriptions, SUBSCRIPTION_RENEW_BELOW_MS } from '../src/modules/setadesk-email/subscriptions';
import {
  createSetaDeskGraphClient,
  SetaDeskGraphError,
  type GraphMessage,
  type SetaDeskFetch,
  type SetaDeskGraphClient,
  type SetaDeskGraphSubscriptionsApi,
} from '../src/modules/setadesk-email/graph-app-client';
import { runSetaDeskEmailIntake, type MailboxIntakeLock } from '../src/modules/setadesk-email/intake';
import { createMemorySetaDeskEmailStore, type IntakePipeline } from '../src/modules/setadesk-email/store';
import { MemoryLockStore } from '../src/db/distributed-lock';
import { SETADESK_MIGRATIONS } from '../src/db/setadesk-schema';
import { signStiHubSessionToken } from '../src/app/lib/auth';

const TEC = 'suporte@desk.example.com';
const FIN = 'financeiro@desk.example.com';
const CLIENT_STATE = 'estado-do-cliente-de-teste-0123456789-abcdef';
const SUB_TEC = 'sub-aaaa-1111';
const SUB_FIN = 'sub-bbbb-2222';
const ON: Record<string, string> = {
  SETADESK_EMAIL_INTAKE_ENABLED: 'true',
  SETADESK_EMAIL_WEBHOOK_ENABLED: 'true',
  SETADESK_EMAIL_WEBHOOK_CLIENT_STATE: CLIENT_STATE,
  SETADESK_EMAIL_INTAKE_MAILBOXES: `${TEC},${FIN}`,
  SETADESK_EMAIL_WEBHOOK_WAIT_MS: '50',
};
const WEBHOOK_URL = 'https://hub.example.com/api/tickets/email-intake/webhook';
const NOW = new Date('2026-12-01T12:00:00.000Z');

function withEnv(vars: Record<string, string | undefined>, fn: () => Promise<void> | void) {
  const prev: Record<string, string | undefined> = {};
  for (const k of Object.keys(vars)) prev[k] = process.env[k];
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    });
}

async function seedSubs() {
  const subs = createMemoryMailSubscriptionStore(() => NOW);
  await subs.upsert({ mailbox: TEC, subscriptionId: SUB_TEC, expiresAt: '2026-12-07T12:00:00.000Z', notificationUrl: WEBHOOK_URL });
  await subs.upsert({ mailbox: FIN, subscriptionId: SUB_FIN, expiresAt: '2026-12-07T12:00:00.000Z', notificationUrl: WEBHOOK_URL });
  return subs;
}

function notif(over: Record<string, unknown> = {}) {
  return { subscriptionId: SUB_TEC, clientState: CLIENT_STATE, changeType: 'created', resource: 'Users/x/Messages/y', tenantId: 't', ...over };
}
const body = (...v: unknown[]) => JSON.stringify({ value: v });

function deps(over: Partial<WebhookDeps> & { subs?: ReturnType<typeof createMemoryMailSubscriptionStore> } = {}) {
  const calls: string[] = [];
  const logs: string[] = [];
  const subs = over.subs;
  const d: WebhookDeps = {
    env: ON,
    subscriptions: async () => subs!,
    runMailbox: async (m) => {
      calls.push(m);
      return 'RAN';
    },
    log: (l) => logs.push(l),
    ...over,
  };
  return { d, calls, logs };
}

describe('webhook: configuracao e flag (desligado por padrao)', () => {
  it('flag desligada por padrao e exige tambem a entrada de e-mail ligada', () => {
    assert.equal(isSetaDeskEmailWebhookEnabled({}), false);
    assert.equal(isSetaDeskEmailWebhookEnabled({ SETADESK_EMAIL_WEBHOOK_ENABLED: 'true' }), false);
    assert.equal(isSetaDeskEmailWebhookEnabled({ SETADESK_EMAIL_INTAKE_ENABLED: 'true' }), false);
    assert.equal(isSetaDeskEmailWebhookEnabled(ON), true);
  });

  it('clientState: 32 a 128 caracteres seguros; senao ausente (fail-closed)', () => {
    assert.equal(resolveWebhookClientState({ SETADESK_EMAIL_WEBHOOK_CLIENT_STATE: 'curto' }), null);
    assert.equal(resolveWebhookClientState({ SETADESK_EMAIL_WEBHOOK_CLIENT_STATE: 'a'.repeat(129) }), null);
    assert.equal(resolveWebhookClientState({ SETADESK_EMAIL_WEBHOOK_CLIENT_STATE: `${'a'.repeat(31)} ` }), null);
    assert.equal(resolveWebhookClientState({ SETADESK_EMAIL_WEBHOOK_CLIENT_STATE: `${'a'.repeat(31)}"` }), null);
    assert.equal(resolveWebhookClientState(ON), CLIENT_STATE);
  });

  it('URL publica: so https, sem caminho/query; usa STI_HUB_PUBLIC_ORIGIN como padrao', () => {
    assert.equal(resolveWebhookNotificationUrl({ STI_HUB_PUBLIC_ORIGIN: 'https://hub.example.com' }), WEBHOOK_URL);
    assert.equal(resolveWebhookNotificationUrl({ STI_HUB_PUBLIC_ORIGIN: 'https://hub.example.com/' }), WEBHOOK_URL);
    assert.equal(
      resolveWebhookNotificationUrl({ STI_HUB_PUBLIC_ORIGIN: 'https://x.example.com', SETADESK_EMAIL_WEBHOOK_PUBLIC_ORIGIN: 'https://hub.example.com' }),
      WEBHOOK_URL
    );
    for (const bad of ['http://hub.example.com', 'https://hub.example.com/app', 'https://hub.example.com?x=1', 'https://u:p@hub.example.com', 'hub.example.com', '']) {
      assert.equal(resolveWebhookNotificationUrl({ STI_HUB_PUBLIC_ORIGIN: bad }), null, bad);
    }
  });

  it('tempo de espera limitado a 2,5 s; comparacao constante', () => {
    assert.equal(resolveWebhookWaitMs({}), 1500);
    assert.equal(resolveWebhookWaitMs({ SETADESK_EMAIL_WEBHOOK_WAIT_MS: '99999' }), 2500);
    assert.equal(constantTimeSecretEqual(CLIENT_STATE, CLIENT_STATE), true);
    assert.equal(constantTimeSecretEqual(`${CLIENT_STATE}x`, CLIENT_STATE), false);
    assert.equal(constantTimeSecretEqual(undefined, CLIENT_STATE), false);
    assert.equal(constantTimeSecretEqual(CLIENT_STATE, ''), false);
  });
});

describe('webhook: validacao da assinatura (validationToken)', () => {
  const TOKEN = 'Validation: Testing client application reachability for subscription Request-Id: 8f5ac9b5-0000-4d7e-9c3a-123456789abc';

  it('devolve o token em text/plain, 200, sem clientState e sem tocar no banco', async () => {
    const { d, calls } = deps({ subscriptions: async () => { throw new Error('nao deveria abrir o banco'); } });
    const r = await handleSetaDeskEmailWebhook({ method: 'POST', validationToken: TOKEN }, d);
    assert.equal(r.status, 200);
    assert.equal(r.body, TOKEN);
    assert.match(r.headers['Content-Type'], /^text\/plain/);
    assert.equal(r.headers['X-Content-Type-Options'], 'nosniff');
    assert.equal(calls.length, 0);
  });

  it('flag desligada => 404 sem corpo (a rota nao existe); metodo diferente de POST => 405', async () => {
    const off = await handleSetaDeskEmailWebhook({ method: 'POST', validationToken: TOKEN }, deps({ env: {} }).d);
    assert.equal(off.status, 404);
    assert.equal(off.body, '');
    const get = await handleSetaDeskEmailWebhook({ method: 'GET', validationToken: TOKEN }, deps().d);
    assert.equal(get.status, 405);
  });

  it('token vazio, enorme ou com caracteres de controle/HTML nao e refletido => 400', async () => {
    for (const t of ['', 'a'.repeat(513), 'x\r\nSet-Cookie: a=b', '<script>é</script>']) {
      const r = await handleSetaDeskEmailWebhook({ method: 'POST', validationToken: t }, deps().d);
      assert.equal(r.status, 400, JSON.stringify(t).slice(0, 30));
      assert.equal(r.body, '');
    }
    assert.equal(isAcceptableValidationToken(TOKEN), true);
  });

  it('rota real: POST ?validationToken=<codificado> responde text/plain com o token decodificado (flag ligada) e 404 (desligada)', async () => {
    const url = `https://hub.example.com/api/tickets/email-intake/webhook?validationToken=${encodeURIComponent(TOKEN)}`;
    await withEnv(ON, async () => {
      const res = await webhookPOST(new NextRequest(url, { method: 'POST', headers: { 'content-type': 'text/plain' } }));
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type') || '', /^text\/plain/);
      assert.equal(await res.text(), TOKEN);
    });
    await withEnv({ SETADESK_EMAIL_WEBHOOK_ENABLED: undefined, SETADESK_EMAIL_INTAKE_ENABLED: undefined }, async () => {
      const res = await webhookPOST(new NextRequest(url, { method: 'POST' }));
      assert.equal(res.status, 404);
      assert.equal(await res.text(), '');
    });
  });
});

describe('webhook: clientState errado => 401 sem vazar nada e sem processar', () => {
  const secretLikeBodies = [
    ['errado', body(notif({ clientState: `${CLIENT_STATE}x` }))],
    ['ausente', body({ subscriptionId: SUB_TEC, changeType: 'created' })],
    ['nao string', body(notif({ clientState: 123 }))],
    ['lote com uma entrada errada', body(notif(), notif({ subscriptionId: SUB_FIN, clientState: 'outro-estado-qualquer-0123456789-abcdef' }))],
  ] as const;

  for (const [label, raw] of secretLikeBodies) {
    it(`${label}: 401, corpo fixo, nada executado, banco nao aberto, log sem segredo`, async () => {
      const subs = await seedSubs();
      let opened = 0;
      const { d, calls, logs } = deps({ subs, subscriptions: async () => { opened += 1; return subs; } });
      const r = await handleSetaDeskEmailWebhook({ method: 'POST', rawBody: raw }, d);
      assert.equal(r.status, 401);
      assert.equal(r.body, JSON.stringify({ error: 'unauthorized' }));
      assert.equal(calls.length, 0);
      assert.equal(opened, 0);
      const everything = `${r.body}${JSON.stringify(r.headers)}${logs.join('\n')}`;
      for (const leak of [CLIENT_STATE, SUB_TEC, SUB_FIN, TEC, FIN, 'Users/x']) assert.equal(everything.includes(leak), false, leak);
      assert.equal((await subs.getByMailbox(TEC))!.lastNotificationAt, null);
    });
  }

  it('segredo nao configurado => 401 igual (nao revela a configuracao) e nunca aceita', async () => {
    const { d, calls } = deps({ env: { ...ON, SETADESK_EMAIL_WEBHOOK_CLIENT_STATE: undefined } });
    const r = await handleSetaDeskEmailWebhook({ method: 'POST', rawBody: body(notif()) }, d);
    assert.equal(r.status, 401);
    assert.equal(r.body, JSON.stringify({ error: 'unauthorized' }));
    assert.equal(calls.length, 0);
  });

  it('corpo invalido, vazio ou grande demais => 400 sem eco', async () => {
    for (const raw of ['', 'nao-json', '{}', '{"value":[]}', '{"value":[1]}', JSON.stringify({ value: Array.from({ length: 101 }, () => notif()) })]) {
      const r = await handleSetaDeskEmailWebhook({ method: 'POST', rawBody: raw }, deps().d);
      assert.equal(r.status, 400, raw.slice(0, 20));
      assert.equal(r.body, '');
    }
  });

  it('rota real: sem clientState => 401; corpo acima de 256 KiB => 413; nada vaza', async () => {
    await withEnv(ON, async () => {
      const url = 'https://hub.example.com/api/tickets/email-intake/webhook';
      const bad = await webhookPOST(new NextRequest(url, { method: 'POST', body: body(notif({ clientState: 'errado' })), headers: { 'content-type': 'application/json' } }));
      assert.equal(bad.status, 401);
      const text = await bad.text();
      assert.equal(text, JSON.stringify({ error: 'unauthorized' }));
      const big = await webhookPOST(new NextRequest(url, { method: 'POST', body: 'x'.repeat(300 * 1024), headers: { 'content-type': 'application/json' } }));
      assert.equal(big.status, 413);
    });
  });
});

describe('webhook: notificacao valida', () => {
  it('202, caixa vem do banco (nao do payload) e o mesmo processamento do poll e disparado', async () => {
    const subs = await seedSubs();
    const { d, calls } = deps({ subs });
    const r = await handleSetaDeskEmailWebhook({ method: 'POST', rawBody: body(notif({ resource: `Users/${FIN}/Messages/x` })) }, d);
    assert.equal(r.status, 202);
    assert.equal(r.body, '');
    await r.done;
    assert.deepEqual(calls, [TEC]); // o payload apontava para FIN, mas a assinatura e da caixa TEC
    assert.ok((await subs.getByMailbox(TEC))!.lastNotificationAt);
    assert.equal((await subs.getByMailbox(FIN))!.lastNotificationAt, null);
  });

  it('varias notificacoes da mesma caixa no lote => um processamento; caixas diferentes => um por caixa', async () => {
    const subs = await seedSubs();
    const { d, calls } = deps({ subs });
    const r = await handleSetaDeskEmailWebhook({ method: 'POST', rawBody: body(notif(), notif(), notif({ subscriptionId: SUB_FIN })) }, d);
    assert.equal(r.status, 202);
    await r.done;
    assert.deepEqual([...calls].sort(), [FIN, TEC].sort());
  });

  it('assinatura desconhecida ou caixa nao autorizada => 202 e nada roda', async () => {
    const subs = await seedSubs();
    const a = deps({ subs });
    const r1 = await handleSetaDeskEmailWebhook({ method: 'POST', rawBody: body(notif({ subscriptionId: 'sub-desconhecida' })) }, a.d);
    assert.equal(r1.status, 202);
    await r1.done;
    assert.equal(a.calls.length, 0);
    const b = deps({ subs, env: { ...ON, NODE_ENV: 'production' } }); // producao: so as duas caixas reais; as de teste caem fora
    const r2 = await handleSetaDeskEmailWebhook({ method: 'POST', rawBody: body(notif()) }, b.d);
    await r2.done;
    assert.equal(b.calls.length, 0);
  });

  it('responde 202 dentro do orcamento mesmo com processamento lento (continua depois da resposta)', async () => {
    const subs = await seedSubs();
    let finished = false;
    const { d } = deps({
      subs,
      runMailbox: async () => {
        await new Promise((r) => setTimeout(r, 400));
        finished = true;
        return 'RAN';
      },
    });
    const t0 = Date.now();
    const r = await handleSetaDeskEmailWebhook({ method: 'POST', rawBody: body(notif()) }, d);
    assert.equal(r.status, 202);
    assert.ok(Date.now() - t0 < 300, 'nao deveria esperar o processamento inteiro');
    assert.equal(finished, false);
    await r.done;
    assert.equal(finished, true);
  });

  it('falha no processamento nao derruba a resposta (202) e so registra codigo', async () => {
    const subs = await seedSubs();
    const { d, logs } = deps({ subs, runMailbox: async () => { throw new Error(`falha com ${TEC} e ${CLIENT_STATE}`); } });
    const r = await handleSetaDeskEmailWebhook({ method: 'POST', rawBody: body(notif()) }, d);
    assert.equal(r.status, 202);
    await r.done;
    const out = logs.join('\n');
    assert.match(out, /WEBHOOK_RUN_FAILED/);
    assert.equal(out.includes(TEC), false);
    assert.equal(out.includes(CLIENT_STATE), false);
  });

  it('eventos de ciclo de vida: missed roda o delta; subscriptionRemoved vence a assinatura; reauthorizationRequired renova', async () => {
    const subs = await seedSubs();
    const renewed: string[] = [];
    const { d, calls } = deps({ subs, renewMailbox: async (m) => { renewed.push(m); } });
    const r = await handleSetaDeskEmailWebhook(
      {
        method: 'POST',
        rawBody: body(
          { subscriptionId: SUB_TEC, clientState: CLIENT_STATE, lifecycleEvent: 'missed' },
          { subscriptionId: SUB_FIN, clientState: CLIENT_STATE, lifecycleEvent: 'subscriptionRemoved' }
        ),
      },
      d
    );
    await r.done;
    assert.deepEqual(calls, [TEC]);
    assert.equal(Date.parse((await subs.getByMailbox(FIN))!.expiresAt), 0);
    const r2 = await handleSetaDeskEmailWebhook(
      { method: 'POST', rawBody: body({ subscriptionId: SUB_TEC, clientState: CLIENT_STATE, lifecycleEvent: 'reauthorizationRequired' }) },
      d
    );
    await r2.done;
    assert.deepEqual(renewed, [TEC]);
    assert.deepEqual(calls, [TEC]);
  });

  it('changeType diferente de created (ex.: updated) nao dispara nada', async () => {
    const subs = await seedSubs();
    const { d, calls } = deps({ subs });
    const r = await handleSetaDeskEmailWebhook({ method: 'POST', rawBody: body(notif({ changeType: 'updated' })) }, d);
    await r.done;
    assert.equal(calls.length, 0);
  });
});

describe('webhook: debounce e trava por caixa (sem paralelismo)', () => {
  it('processNotifiedMailbox: trava ocupada => marca pendente e nao roda em paralelo; dono consome o pendente', async () => {
    const subs = await seedSubs();
    const lock = new MemoryLockStore();
    let running = 0;
    let maxRunning = 0;
    let runs = 0;
    const run = async (_m: string): Promise<RunMailboxOutcome> => {
      if (!(await lock.acquire('k', 'o', 5000))) return 'LOCKED';
      try {
        running += 1;
        maxRunning = Math.max(maxRunning, running);
        runs += 1;
        await new Promise((r) => setTimeout(r, 30));
      } finally {
        running -= 1;
        await lock.release('k', 'o');
      }
      return 'RAN';
    };
    const [a, b, c] = await Promise.all([
      processNotifiedMailbox(TEC, subs, run),
      processNotifiedMailbox(TEC, subs, run),
      processNotifiedMailbox(TEC, subs, run),
    ]);
    assert.equal(maxRunning, 1);
    assert.ok(runs >= 2 && runs <= 4, `rodadas=${runs}`);
    assert.ok([a, b, c].every((x) => x === 'DONE' || x === 'COALESCED'));
    assert.equal((await subs.getByMailbox(TEC))!.runPending, false);
  });

  it('notificacao durante uma execucao em curso gera mais uma rodada (nao perde o e-mail novo)', async () => {
    const subs = await seedSubs();
    let holding = true;
    let runs = 0;
    const run = async (): Promise<RunMailboxOutcome> => {
      if (holding) {
        holding = false; // o "dono" ja rodava; so a primeira chamada ve a trava ocupada
        return 'LOCKED';
      }
      runs += 1;
      return 'RAN';
    };
    const out = await processNotifiedMailbox(TEC, subs, run);
    assert.equal(out, 'DONE');
    assert.equal(runs, 2); // segunda tentativa rodou; o pendente que ela mesma marcou fez mais uma rodada
    assert.equal((await subs.getByMailbox(TEC))!.runPending, false);
  });

  it('dono ainda ocupado nas duas tentativas => COALESCED e pendente fica marcado para o dono', async () => {
    const subs = await seedSubs();
    const out = await processNotifiedMailbox(TEC, subs, async () => 'LOCKED');
    assert.equal(out, 'COALESCED');
    assert.equal((await subs.getByMailbox(TEC))!.runPending, true);
  });

  it('teto de 3 rodadas por notificacao', async () => {
    const subs = await seedSubs();
    let runs = 0;
    const out = await processNotifiedMailbox(TEC, subs, async () => {
      runs += 1;
      await subs.markPending(TEC); // sempre chega mais um aviso
      return 'RAN';
    });
    assert.equal(out, 'DONE');
    assert.equal(runs, 3);
  });
});

describe('webhook + intake real (Graph falso): notificacao repetida e idempotencia', () => {
  const PIPELINES: IntakePipeline[] = [
    { id: 'pl-tec', name: 'Suporte', prefix: 'TEC', mailbox: TEC, sequenceName: 'seq_tec', isActive: true },
    { id: 'pl-fin', name: 'Financeiro', prefix: 'FIN', mailbox: FIN, sequenceName: 'seq_fin', isActive: true },
  ];
  const msg: GraphMessage = {
    id: 'AAMk-1',
    internetMessageId: '<unico-1@mail.example.com>',
    subject: 'Sem sinal',
    from: { emailAddress: { address: 'cliente@example.com', name: 'Cliente' } },
    toRecipients: [{ emailAddress: { address: TEC } }],
    ccRecipients: [],
    receivedDateTime: '2026-12-01T12:30:00.000Z',
    internetMessageHeaders: [{ name: 'Message-ID', value: '<unico-1@mail.example.com>' }],
    body: { contentType: 'html', content: '<p>Oi</p>' },
    attachments: [],
  };

  function setup(opts: { lock?: MailboxIntakeLock } = {}) {
    const store = createMemorySetaDeskEmailStore({ pipelines: PIPELINES });
    store.state.sequences.set('seq_tec', 10);
    store.state.sequences.set('seq_fin', 20);
    let deltaCalls = 0;
    let replies = 0;
    const graph: SetaDeskGraphClient = {
      async deltaPage() {
        deltaCalls += 1;
        // O Graph real so devolveria a mensagem uma vez; aqui devolvemos SEMPRE, para provar a deduplicacao por Message-ID.
        return { items: [{ id: msg.id, removed: false, receivedDateTime: msg.receivedDateTime! }], nextLink: null, deltaLink: 'https://graph.microsoft.com/v1.0/users/x/mailFolders(\'inbox\')/messages/delta?$deltatoken=t' };
      },
      async getMessage() {
        return msg;
      },
      async sendReply() {
        replies += 1;
        return { mode: 'REPLY' };
      },
    };
    const lock = opts.lock;
    const runMailbox = async (mailbox: string): Promise<RunMailboxOutcome> => {
      const res = await runSetaDeskEmailIntake({
        store, graph, env: { ...ON }, now: () => new Date('2026-12-01T12:31:00.000Z'), log: () => {}, onlyMailboxes: [mailbox], mailboxLock: lock,
      });
      return res.enabled && res.mailboxes.some((m) => m.skippedLocked) ? 'LOCKED' : 'RAN';
    };
    return { store, runMailbox, stats: () => ({ deltaCalls, replies }) };
  }

  it('o mesmo aviso 3 vezes => um unico chamado e uma unica confirmacao', async () => {
    const subs = await seedSubs();
    const s = setup();
    // intake_started_at antes da mensagem
    await s.store.saveSyncState(TEC, { intakeStartedAt: '2026-12-01T12:00:00.000Z' });
    const { d } = deps({ subs, runMailbox: s.runMailbox });
    for (let i = 0; i < 3; i += 1) {
      const r = await handleSetaDeskEmailWebhook({ method: 'POST', rawBody: body(notif()) }, d);
      assert.equal(r.status, 202);
      await r.done;
    }
    assert.equal(s.store.state.tickets.length, 1);
    assert.equal(s.store.state.emailMessages.length, 1);
    assert.equal(s.store.state.outbox.filter((o) => o.kind === 'CONFIRMATION').length, 1);
    assert.equal(s.stats().replies, 1);
    assert.ok(s.stats().deltaCalls >= 3);
  });

  it('onlyMailboxes: so a caixa avisada e lida; outra nao e tocada', async () => {
    const s = setup();
    await s.store.saveSyncState(TEC, { intakeStartedAt: '2026-12-01T12:00:00.000Z' });
    await s.runMailbox(FIN);
    assert.equal(s.store.state.tickets.length, 0);
    assert.equal(s.store.state.sync.get(TEC)?.deltaLink ?? null, null);
  });

  it('intake com trava ocupada: pula a caixa (skippedLocked) sem ler o Graph; libera a trava ao terminar', async () => {
    const locks = new MemoryLockStore();
    const lock: MailboxIntakeLock = {
      async acquire(mailbox) {
        if (!(await locks.acquire(`k:${mailbox}`, 'o', 5000))) return null;
        return () => locks.release(`k:${mailbox}`, 'o');
      },
    };
    const s = setup({ lock });
    await s.store.saveSyncState(TEC, { intakeStartedAt: '2026-12-01T12:00:00.000Z' });
    await locks.acquire(`k:${TEC}`, 'outro', 5000); // webhook/poll ja lendo a caixa
    assert.equal(await s.runMailbox(TEC), 'LOCKED');
    assert.equal(s.stats().deltaCalls, 0);
    await locks.release(`k:${TEC}`, 'outro');
    assert.equal(await s.runMailbox(TEC), 'RAN');
    assert.equal(s.stats().deltaCalls, 1);
    assert.equal(await s.runMailbox(TEC), 'RAN'); // a trava foi liberada pelo ciclo anterior
  });

  it('sem mailboxLock o ciclo e o de sempre (poll sem webhook inalterado)', async () => {
    const s = setup();
    await s.store.saveSyncState(TEC, { intakeStartedAt: '2026-12-01T12:00:00.000Z' });
    const res = await runSetaDeskEmailIntake({ store: s.store, graph: { deltaPage: async () => ({ items: [], nextLink: null, deltaLink: null }), getMessage: async () => msg, sendReply: async () => ({ mode: 'REPLY' }) }, env: { ...ON }, log: () => {} });
    assert.equal(res.enabled, true);
    assert.equal((res as any).mailboxes.length, 2);
    assert.equal((res as any).mailboxes.some((m: any) => 'skippedLocked' in m), false);
  });
});

describe('assinaturas: criar e renovar (Graph falso)', () => {
  function fakeGraph(opts: { renewFails?: 'NOT_FOUND' | 'BOOM'; createFails?: boolean } = {}) {
    const calls: Array<{ op: string; args: any }> = [];
    const g: SetaDeskGraphSubscriptionsApi = {
      async createSubscription(input) {
        calls.push({ op: 'create', args: input });
        if (opts.createFails) throw new SetaDeskGraphError('GRAPH_REQUEST_FAILED', 403, 'ErrorAccessDenied');
        return { id: `new-${calls.length}`, expirationDateTime: input.expirationDateTime };
      },
      async renewSubscription(id, exp) {
        calls.push({ op: 'renew', args: { id, exp } });
        if (opts.renewFails === 'NOT_FOUND') throw new SetaDeskGraphError('GRAPH_REQUEST_FAILED', 404, 'ErrorItemNotFound');
        if (opts.renewFails === 'BOOM') throw new SetaDeskGraphError('GRAPH_REQUEST_FAILED', 503);
        return { id, expirationDateTime: exp };
      },
    };
    return { g, calls };
  }
  const run = (g: SetaDeskGraphSubscriptionsApi, store: ReturnType<typeof createMemoryMailSubscriptionStore>, now = NOW) =>
    ensureMailSubscriptions({ graph: g, store, mailboxes: [TEC, FIN], notificationUrl: WEBHOOK_URL, clientState: CLIENT_STATE, now: () => now });

  it('primeira vez: cria uma por caixa (validade < 7 dias), grava id e validade, nunca o clientState', async () => {
    const store = createMemoryMailSubscriptionStore(() => NOW);
    const { g, calls } = fakeGraph();
    const items = await run(g, store);
    assert.deepEqual(items.map((i) => i.action), ['CREATED', 'CREATED']);
    assert.equal(calls.length, 2);
    for (const c of calls) {
      assert.equal(c.args.lifecycleNotificationUrl, WEBHOOK_URL);
      assert.equal(c.args.notificationUrl, WEBHOOK_URL);
      assert.equal(c.args.clientState, CLIENT_STATE);
      const mins = (Date.parse(c.args.expirationDateTime) - NOW.getTime()) / 60000;
      assert.equal(mins, SUBSCRIPTION_LIFETIME_MINUTES);
      assert.ok(mins < 10080);
    }
    const rec = await store.getByMailbox(TEC);
    assert.equal(rec!.subscriptionId, 'new-1');
    assert.equal(JSON.stringify([...store.rows.values()]).includes(CLIENT_STATE), false);
  });

  it('segunda execucao no mesmo dia: nada a fazer (nao chama o Graph); idempotente', async () => {
    const store = createMemoryMailSubscriptionStore(() => NOW);
    const first = fakeGraph();
    await run(first.g, store);
    const again = fakeGraph();
    const items = await run(again.g, store, new Date(NOW.getTime() + 60 * 60 * 1000));
    assert.deepEqual(items.map((i) => i.action), ['OK', 'OK']);
    assert.equal(again.calls.length, 0);
  });

  it('renovacao diaria: faltando < 5 dias => PATCH para +6 dias, mesmo subscriptionId', async () => {
    const store = createMemoryMailSubscriptionStore(() => NOW);
    await run(fakeGraph().g, store);
    const day2 = new Date(NOW.getTime() + 2 * 24 * 60 * 60 * 1000); // faltam 4 dias
    assert.ok(Date.parse((await store.getByMailbox(TEC))!.expiresAt) - day2.getTime() < SUBSCRIPTION_RENEW_BELOW_MS);
    const { g, calls } = fakeGraph();
    const items = await run(g, store, day2);
    assert.deepEqual(items.map((i) => i.action), ['RENEWED', 'RENEWED']);
    assert.deepEqual(calls.map((c) => c.op), ['renew', 'renew']);
    assert.equal(calls[0].args.id, 'new-1');
    const rec = await store.getByMailbox(TEC);
    assert.equal(rec!.subscriptionId, 'new-1');
    assert.equal(Date.parse(rec!.expiresAt), day2.getTime() + SUBSCRIPTION_LIFETIME_MINUTES * 60000);
    assert.ok(rec!.renewedAt);
  });

  it('assinatura vencida, URL diferente ou removida pelo Graph (404 na renovacao) => cria de novo', async () => {
    const store = createMemoryMailSubscriptionStore(() => NOW);
    await run(fakeGraph().g, store);
    const later = new Date(NOW.getTime() + 8 * 24 * 60 * 60 * 1000);
    const expired = fakeGraph();
    assert.deepEqual((await run(expired.g, store, later)).map((i) => i.action), ['CREATED', 'CREATED']);
    assert.deepEqual(expired.calls.map((c) => c.op), ['create', 'create']);

    const store2 = createMemoryMailSubscriptionStore(() => NOW);
    await run(fakeGraph().g, store2);
    const gone = fakeGraph({ renewFails: 'NOT_FOUND' });
    const items = await run(gone.g, store2, new Date(NOW.getTime() + 2 * 24 * 60 * 60 * 1000));
    assert.deepEqual(items.map((i) => i.action), ['CREATED', 'CREATED']);
    assert.deepEqual(gone.calls.map((c) => c.op), ['renew', 'create', 'renew', 'create']);

    const store3 = createMemoryMailSubscriptionStore(() => NOW);
    await run(fakeGraph().g, store3);
    const moved = fakeGraph();
    const other = await ensureMailSubscriptions({ graph: moved.g, store: store3, mailboxes: [TEC], notificationUrl: 'https://novo.example.com/api/tickets/email-intake/webhook', clientState: CLIENT_STATE, now: () => NOW });
    assert.equal(other[0].action, 'CREATED');
  });

  it('falha no Graph: so codigo, grava erro, nao derruba a outra caixa e nao muda a validade gravada', async () => {
    const store = createMemoryMailSubscriptionStore(() => NOW);
    await run(fakeGraph().g, store);
    const before = (await store.getByMailbox(TEC))!.expiresAt;
    const { g } = fakeGraph({ renewFails: 'BOOM' });
    const items = await run(g, store, new Date(NOW.getTime() + 2 * 24 * 60 * 60 * 1000));
    assert.deepEqual(items.map((i) => i.action), ['ERROR', 'ERROR']);
    assert.match(items[0].errorCode || '', /^GRAPH_REQUEST_FAILED:503$/);
    assert.equal((await store.getByMailbox(TEC))!.expiresAt, before);
    assert.match((await store.getByMailbox(TEC))!.lastErrorCode || '', /GRAPH_REQUEST_FAILED/);
    const denied = await run(fakeGraph({ createFails: true }).g, createMemoryMailSubscriptionStore(() => NOW));
    assert.equal(denied[0].errorCode, 'GRAPH_REQUEST_FAILED:403:ErrorAccessDenied');
  });

  it('cliente Graph real (fetch falso): POST /subscriptions com recurso da inbox, changeType created, clientState; PATCH so com expirationDateTime', async () => {
    const seen: Array<{ url: string; method: string; body: any }> = [];
    const f: SetaDeskFetch = async (url, init) => {
      const json = (b: unknown, status = 200) => ({ ok: status < 400, status, json: async () => b, text: async () => JSON.stringify(b) });
      if (url.startsWith('https://login.microsoftonline.com/')) return json({ access_token: 'tok-teste', expires_in: 3600 });
      const b = init?.body ? JSON.parse(init.body) : null;
      seen.push({ url, method: init?.method || 'GET', body: b });
      if (init?.method === 'POST') return json({ id: 'graph-sub-1', expirationDateTime: b.expirationDateTime }, 201);
      if (init?.method === 'PATCH') return json({ id: 'graph-sub-1', expirationDateTime: b.expirationDateTime });
      return json({ error: { code: 'Unexpected' } }, 400);
    };
    const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const config = { tenantId: '11111111-2222-3333-4444-555555555555', clientId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', thumbprintHeader: { name: 'x5t' as const, value: 'AAAA' }, privateKey };
    const graph = createSetaDeskGraphClient({ config, fetch: f, now: () => NOW.getTime() });
    const exp = new Date(NOW.getTime() + 8640 * 60000).toISOString();
    const sub = await graph.createSubscription({ mailbox: TEC, notificationUrl: WEBHOOK_URL, lifecycleNotificationUrl: WEBHOOK_URL, clientState: CLIENT_STATE, expirationDateTime: exp });
    assert.equal(sub.id, 'graph-sub-1');
    await graph.renewSubscription('graph-sub-1', exp);
    assert.equal(seen[0].url, 'https://graph.microsoft.com/v1.0/subscriptions');
    assert.deepEqual(seen[0].body, {
      changeType: 'created',
      notificationUrl: WEBHOOK_URL,
      lifecycleNotificationUrl: WEBHOOK_URL,
      resource: `users/${TEC}/mailFolders('inbox')/messages`,
      expirationDateTime: exp,
      clientState: CLIENT_STATE,
    });
    assert.equal(seen[1].method, 'PATCH');
    assert.equal(seen[1].url, 'https://graph.microsoft.com/v1.0/subscriptions/graph-sub-1');
    assert.deepEqual(seen[1].body, { expirationDateTime: exp });
  });
});

describe('rota interna de renovacao (OIDC) e liberacoes', () => {
  const JWT = 'Bearer aaaaaaaaaaaaaaaaaaaa.bbbbbbbbbbbbbbbbbbbb.cccccccccccccccccccc';
  const URL_RENEW = 'https://hub.example.com/api/tickets/email-intake/subscriptions/renew';

  it('sem Bearer, Bearer qualquer ou JWT forjado => 401 (fail-closed; sem OIDC configurado nada passa)', async () => {
    for (const env of [{ CRON_OIDC_SERVICE_ACCOUNT: undefined, CRON_OIDC_AUDIENCE: undefined, STI_HUB_PUBLIC_ORIGIN: undefined }, { ...ON, CRON_OIDC_SERVICE_ACCOUNT: 'sa@example.iam.gserviceaccount.com', CRON_OIDC_AUDIENCE: 'https://hub.example.com' }]) {
      await withEnv(env, async () => {
        for (const headers of [{}, { authorization: 'Bearer abc' }, { authorization: JWT }, { authorization: `Bearer ${'x'.repeat(40)}` }] as Array<Record<string, string>>) {
          const res = await renewGET(new NextRequest(URL_RENEW, { headers }));
          assert.equal(res.status, 401, JSON.stringify(headers));
          assert.deepEqual(await res.json(), { error: 'unauthorized' });
        }
      });
    }
  });

  it('middleware atual: sem a liberacao do CISO a rota publica e a de cron continuam fechadas (fail-closed)', () => {
    const webhookPublic = isPublicStiHubPath('/api/tickets/email-intake/webhook', 'POST');
    if (webhookPublic) return; // liberacao ja aplicada: coberto pelos testes seguintes
    const res = middleware(new NextRequest('https://hub.example.com/api/tickets/email-intake/webhook', { method: 'POST', body: '{}' }));
    assert.equal(res.status, 401);
  });

  const applied = isPublicStiHubPath('/api/tickets/email-intake/webhook', 'POST');
  const skip = applied ? false : 'aguardando a liberacao do CISO em src/middleware.ts (ver docs/SETADESK-EMAIL-WEBHOOK.md)';

  it('COM a liberacao: POST do webhook passa pelo middleware sem sessao; GET e caminhos vizinhos nao', { skip }, () => {
    assert.equal(isPublicStiHubPath('/api/tickets/email-intake/webhook', 'POST'), true);
    for (const [path, method] of [
      ['/api/tickets/email-intake/webhook', 'GET'],
      ['/api/tickets/email-intake/webhook', 'PUT'],
      ['/api/tickets/email-intake/webhook/x', 'POST'],
      ['/api/tickets/email-intake/webhook/../poll', 'POST'],
      ['/api/tickets/email-intake/poll', 'POST'],
      ['/api/tickets', 'POST'],
    ] as const) {
      assert.equal(isPublicStiHubPath(path, method), false, `${method} ${path}`);
    }
    const mw = middleware(new NextRequest('https://hub.example.com/api/tickets/email-intake/webhook?validationToken=abc', { method: 'POST' }));
    assert.equal(mw.status, 200);
    assert.equal(mw.headers.get('x-stihub-auth-guard'), 'public-allowed');
    const getMw = middleware(new NextRequest('https://hub.example.com/api/tickets/email-intake/webhook'));
    assert.equal(getMw.status, 401);
  });

  it('COM a liberacao: GET da renovacao com Bearer em forma de JWT passa no Edge (OIDC configurado); sem Bearer, nao', { skip }, async () => {
    await withEnv({ CRON_OIDC_SERVICE_ACCOUNT: 'sa@example.iam.gserviceaccount.com', CRON_OIDC_AUDIENCE: 'https://hub.example.com', CRON_SECRET: undefined }, async () => {
      assert.equal(middleware(new NextRequest(URL_RENEW, { headers: { authorization: JWT } })).status, 200);
      assert.equal(middleware(new NextRequest(URL_RENEW)).status, 401);
      assert.equal(middleware(new NextRequest(URL_RENEW, { method: 'POST', headers: { authorization: JWT } })).status, 401);
    });
  });

  it('rota de renovacao e do webhook nunca aceitam sessao de usuario comum como credencial', async () => {
    const tok = signStiHubSessionToken({
      uid: 'u1', email: 'a@example.com', name: 'A', roleId: 'SUPER_ADMIN', scope: 'TODOS', enabledModules: ['CHAMADOS'], moduleAccess: { chamados: true },
      canManageUsersRbac: true, mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR', iat: Date.now() - 1000, exp: Date.now() + 3_600_000,
    } as Parameters<typeof signStiHubSessionToken>[0]);
    await withEnv(ON, async () => {
      const res = await renewGET(new NextRequest(URL_RENEW, { headers: { cookie: `stihub_session=${tok}` } }));
      assert.equal(res.status, 401);
    });
  });
});

describe('migracao 0007 e segredo fora do banco/logs', () => {
  it('0009_email_webhook e aditiva e idempotente: so CREATE ... IF NOT EXISTS, sem DROP/ALTER/DELETE e sem clientState', () => {
    const m = SETADESK_MIGRATIONS.find((x) => x.id === '0009_email_webhook');
    assert.ok(m);
    // 18/12: a 0010 (Chatwoot) veio depois; a 0009 continua logo após a 0007.
    const idx = SETADESK_MIGRATIONS.findIndex((x) => x.id === '0009_email_webhook');
    assert.equal(SETADESK_MIGRATIONS[idx - 1].id, '0007_ticket_trash');
    for (const stmt of m!.sql.split(';').map((s) => s.trim()).filter(Boolean)) {
      assert.match(stmt, /^CREATE (UNIQUE )?(TABLE|INDEX) IF NOT EXISTS /i);
    }
    assert.doesNotMatch(m!.sql, /\b(DROP|DELETE|TRUNCATE|UPDATE)\b/i);
    assert.doesNotMatch(m!.sql, /client_?state/i);
    assert.match(m!.sql, /setadesk_mail_subscriptions/);
  });

  it('o codigo do webhook nao grava nem loga o clientState', () => {
    for (const f of ['webhook.ts', 'subscriptions.ts', 'subscription-store.ts', 'webhook-runtime.ts']) {
      const src = readFileSync(path.join(__dirname, '..', '..', 'src', 'modules', 'setadesk-email', f), 'utf8').replace(/\/\/.*$/gm, '');
      assert.doesNotMatch(src, /console\.\w+\([^)]*clientState/i, f);
      if (f !== 'subscriptions.ts' && f !== 'webhook-runtime.ts' && f !== 'webhook.ts') assert.doesNotMatch(src, /clientState/i, f);
    }
  });
});

describe('CISO 01/12: endurecimento do webhook e migracao 0009', () => {
  it('clientState trivial (poucos caracteres distintos) e recusado (fail-closed)', () => {
    assert.equal(resolveWebhookClientState({ SETADESK_EMAIL_WEBHOOK_CLIENT_STATE: 'a'.repeat(64) }), null);
    assert.equal(resolveWebhookClientState({ SETADESK_EMAIL_WEBHOOK_CLIENT_STATE: 'ab'.repeat(32) }), null);
    assert.equal(resolveWebhookClientState({ SETADESK_EMAIL_WEBHOOK_CLIENT_STATE: '' }), null);
  });

  it('validacao devolve text/plain com CSP sandbox e nosniff', async () => {
    const r = await handleSetaDeskEmailWebhook({ method: 'POST', validationToken: '<script>alert(1)</script>' }, deps({ subs: await seedSubs() }).d);
    assert.equal(r.status, 200);
    assert.match(r.headers['Content-Type'], /^text\/plain/);
    assert.equal(r.headers['X-Content-Type-Options'], 'nosniff');
    assert.match(r.headers['Content-Security-Policy'], /default-src 'none'.*sandbox/);
    const bad = await handleSetaDeskEmailWebhook({ method: 'POST', validationToken: 'a\r\nSet-Cookie: x=1' }, deps({ subs: await seedSubs() }).d);
    assert.equal(bad.status, 400);
    assert.equal(bad.body, '');
  });

  it('tenantId diferente do esperado: aviso ignorado (nao roda a caixa)', async () => {
    const subs = await seedSubs();
    const { d, calls } = deps({ subs, expectedTenantId: '11111111-2222-3333-4444-555555555555' });
    const r = await handleSetaDeskEmailWebhook({ method: 'POST', rawBody: body(notif({ tenantId: '99999999-2222-3333-4444-555555555555' })) }, d);
    assert.equal(r.status, 202);
    await r.done;
    assert.deepEqual(calls, []);
    const ok = deps({ subs, expectedTenantId: '11111111-2222-3333-4444-555555555555' });
    const r2 = await handleSetaDeskEmailWebhook({ method: 'POST', rawBody: body(notif({ tenantId: '11111111-2222-3333-4444-555555555555' })) }, ok.d);
    await r2.done;
    assert.deepEqual(ok.calls, [TEC]);
  });

  it('caixa fora de SETADESK_EMAIL_INTAKE_MAILBOXES (mas ainda no banco) nao roda nem renova', async () => {
    const subs = await seedSubs();
    const renewed: string[] = [];
    const { d, calls } = deps({
      subs,
      env: { ...ON, SETADESK_EMAIL_INTAKE_MAILBOXES: FIN },
      renewMailbox: async (m) => {
        renewed.push(m);
      },
    });
    const r = await handleSetaDeskEmailWebhook(
      { method: 'POST', rawBody: body(notif(), notif({ lifecycleEvent: 'reauthorizationRequired', changeType: undefined })) },
      d
    );
    await r.done;
    assert.deepEqual(calls, []);
    assert.deepEqual(renewed, []);
  });

  it('0007_ticket_trash e 0009_email_webhook: ids distintos, em ordem, e o .sql da 0009 bate com a constante', () => {
    const ids = SETADESK_MIGRATIONS.map((m) => m.id);
    assert.equal(new Set(ids).size, ids.length);
    assert.equal(new Set(ids.map((i) => i.slice(0, 4))).size, ids.length, 'numero de migracao repetido');
    assert.ok(ids.indexOf('0007_ticket_trash') >= 0 && ids.indexOf('0007_ticket_trash') + 1 === ids.indexOf('0009_email_webhook'));
    const sqlFile = readFileSync(path.join(__dirname, '..', '..', 'src', 'db', 'migrations', '0009_setadesk_email_webhook.sql'), 'utf8');
    const stripped = sqlFile.split('\n').filter((l) => !l.startsWith('--')).join('\n').trim();
    const m = SETADESK_MIGRATIONS.find((x) => x.id === '0009_email_webhook')!;
    assert.equal(stripped, m.sql.trim());
  });
});


describe('0009 atras de flag: o runner automatico nao aplica com o webhook desligado (CISO 10/12)', () => {
  type Q = { sql: string };
  const OFF: Record<string, string | undefined> = { SETADESK_EMAIL_INTAKE_ENABLED: undefined, SETADESK_EMAIL_WEBHOOK_ENABLED: undefined };
  const fakePool = (done: string[] = []) => {
    const queries: Q[] = [];
    const client = {
      query: async (sql: string, _p?: unknown[]) => {
        queries.push({ sql });
        if (/SELECT id FROM setadesk_schema_migrations/.test(sql)) return { rows: done.map((id) => ({ id })), rowCount: done.length };
        return { rows: [], rowCount: 0 };
      },
      release: () => undefined,
    };
    return { pool: { connect: async () => client, query: client.query } as unknown as import('pg').Pool, queries };
  };
  const allButGated = SETADESK_MIGRATIONS.filter((m) => !m.gatedBy).map((m) => m.id);

  it('a 0009 esta marcada como atras de flag', () => {
    assert.equal(typeof SETADESK_MIGRATIONS.find((m) => m.id === '0009_email_webhook')!.gatedBy, 'function');
  });

  for (const [label, env] of [
    ['sem nenhuma env', {}],
    ['so a entrada de e-mail ligada', { SETADESK_EMAIL_INTAKE_ENABLED: 'true' }],
    ['so a flag do webhook (sem a entrada)', { SETADESK_EMAIL_WEBHOOK_ENABLED: 'true' }],
  ] as const) {
    it(`flag desligada (${label}): nao executa nem registra a 0009 nem toca na tabela`, async () => {
      const { applySetaDeskMigrations } = await import('../src/db/setadesk-schema');
      const { pool, queries } = fakePool(allButGated);
      await withEnv({ ...OFF, ...(env as Record<string, string>) }, async () => {
        const applied = await applySetaDeskMigrations(pool);
        assert.deepEqual(applied, []);
      });
      assert.equal(queries.some((q) => /setadesk_mail_subscriptions/.test(q.sql)), false);
      assert.equal(queries.some((q) => /INSERT INTO setadesk_schema_migrations/.test(q.sql)), false);
    });
  }

  it('flag + entrada ligadas: o runner aplica a 0009', async () => {
    const { applySetaDeskMigrations } = await import('../src/db/setadesk-schema');
    const { pool, queries } = fakePool(allButGated);
    await withEnv({ ...OFF, SETADESK_EMAIL_INTAKE_ENABLED: 'true', SETADESK_EMAIL_WEBHOOK_ENABLED: 'true' }, async () => {
      assert.deepEqual(await applySetaDeskMigrations(pool), ['0009_email_webhook']);
    });
    assert.equal(queries.some((q) => /CREATE TABLE IF NOT EXISTS setadesk_mail_subscriptions/.test(q.sql)), true);
  });

  it('pedido explicito (CLI db:migrate:setadesk) aplica mesmo com a flag desligada', async () => {
    const { applySetaDeskMigrations } = await import('../src/db/setadesk-schema');
    const { pool } = fakePool(allButGated);
    await withEnv({ ...OFF }, async () => {
      assert.deepEqual(await applySetaDeskMigrations(pool, { includeGated: true }), ['0009_email_webhook']);
    });
  });
});

import { describe, it, before, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInMemoryRepository } from '../src/db/repository';
import { CrmApiRouter, TRUSTED_INTERNAL_CONTEXT } from '../src/api/router';
import {
  FOLLOWUP_DEFAULT_TEMPLATES,
  FOLLOWUP_MAX_SENDS_PER_RUN,
  FOLLOWUP_SCHEDULE_OFFSET_DAYS,
  FOLLOWUP_TRIGGER_STAGES,
  isProposalFollowupEnabled,
} from '../src/modules/deals/proposal-followup-config';
import {
  civilDateInTimezone,
  formatFollowupStatus,
  getFollowupStatus,
  isFollowupActiveStage,
  isFollowupTriggerStage,
  nextBusinessInstant,
  OWNER_MAILBOX_UNAVAILABLE_DETAIL,
  pauseFollowup,
  processDueFollowups,
  renderFollowupTemplate,
  resumeFollowup,
  scheduleFollowupStep,
  stopFollowupForDeal,
  startFollowupManually,
  stopFollowupForProposal,
  solutionAdvantages,
  type FollowupSendDeps,
} from '../src/modules/deals/proposal-followup-service';

const FLAG = 'FOLLOWUP_SEQUENCE_ENABLED';
const savedFlag = process.env[FLAG];

function setFlag(on: boolean) {
  if (on) process.env[FLAG] = 'true';
  else delete process.env[FLAG];
}

afterEach(() => {
  if (savedFlag === undefined) delete process.env[FLAG];
  else process.env[FLAG] = savedFlag;
});


function enrollDeal(repo: ReturnType<typeof createInMemoryRepository>, dealId: string, enteredAt = new Date('2026-11-02T12:00:00.000Z')) {
  const d = repo.getDealById(dealId)!;
  if (d.stageId === 'stage-proposal') repo.updateDeal(dealId, { stageId: 'stage-discovery' });
  repo.updateDeal(dealId, { stageId: 'stage-proposal' });
  const enr = repo.getActiveProposalFollowup(dealId);
  if (!enr) return undefined;
  enr.enteredAt = enteredAt.toISOString();
  enr.nextSendAt = scheduleFollowupStep(enteredAt, 0, enteredAt).toISOString();
  repo.saveProposalFollowupEnrollment(enr);
  return enr;
}

let testDealSeq = 0;
function createEnrollableDeal(repo: ReturnType<typeof createInMemoryRepository>, enteredAt = new Date('2026-11-02T12:00:00.000Z')) {
  testDealSeq += 1;
  const n = testDealSeq;
  const contact = repo.createContact({
    firstName: 'Contato',
    lastName: `Followup ${n}`,
    email: `followup.teste.${n}@empresa${n}.com.br`,
    companyName: `Empresa Followup ${n}`,
    lgpdConsent: true,
    subscriptionStatus: 'SUBSCRIBED',
  });
  const deal = repo.createDeal({
    title: `Negócio follow-up ${n}`,
    value: 10000,
    pipelineId: 'pipe-enterprise-b2b',
    stageId: 'stage-discovery',
    contactId: contact.id,
    companyId: contact.companyId,
    ownerId: 'owner-marcello',
    ownerName: 'Marcelo Lopes Mira',
    status: 'OPEN',
  });
  const enr = enrollDeal(repo, deal.id, enteredAt);
  if (!enr) throw new Error(`falha ao inscrever negócio sintético ${deal.id}`);
  return { deal, contact, enr };
}

type RecordMsg = { direction: string; occurredAt?: string | null; contactId?: string | null; companyId?: string | null };
function mockSend(): FollowupSendDeps & { sent: Array<{ subject: string; to: string[]; trackingId: string }>; bodies: string[]; recordMessages: RecordMsg[]; synced: string[][]; messages: Array<{ direction: string; conversationId?: string | null; trackingId?: string | null; clickCount?: number }> } {
  const sent: Array<{ subject: string; to: string[]; trackingId: string }> = [];
  const bodies: string[] = [];
  const recordMessages: RecordMsg[] = [];
  const synced: string[][] = [];
  const messages: Array<{ direction: string; conversationId?: string | null; trackingId?: string | null; clickCount?: number }> = [];
  return {
    sent,
    bodies,
    recordMessages,
    synced,
    messages,
    async listRecordMessages(ref) {
      return recordMessages.filter((m) => (ref.contactId && m.contactId === ref.contactId) || (ref.companyId && m.companyId === ref.companyId));
    },
    async syncOwnerMailboxes(emails) {
      synced.push(emails);
    },
    async listAccounts(ownerEmail: string) {
      return [{ id: 'mbx-test', ownerEmail, mailboxAddress: ownerEmail || 'vendas@setatelecom.com.br', status: 'ATIVADO' }];
    },
    async listDealMessages() {
      return messages;
    },
    async sendMail(input) {
      sent.push({ subject: input.subject, to: input.to, trackingId: input.trackingId });
      bodies.push(input.text);
      messages.push({ direction: 'ENVIADO', conversationId: 'conv-1', trackingId: input.trackingId, clickCount: 0 });
      return { id: `eml-${sent.length}`, conversationId: 'conv-1', trackingId: input.trackingId };
    },
  };
}

describe('Sequência de follow-up da proposta enviada', () => {
  it('a agenda tem 9 passos com intervalos crescentes e a flag começa desligada', () => {
    assert.deepEqual([...FOLLOWUP_SCHEDULE_OFFSET_DAYS], [2, 5, 9, 12, 17, 24, 32, 40, 49]);
    delete process.env[FLAG];
    assert.equal(isProposalFollowupEnabled(), false);
    process.env[FLAG] = 'true';
    assert.equal(isProposalFollowupEnabled(), true);
  });

  it('mapeia a etapa equivalente quando o funil não tem "Proposta Enviada"', () => {
    assert.equal(isFollowupTriggerStage('pipe-enterprise-b2b', 'stage-proposal'), true);
    assert.equal(isFollowupTriggerStage('pipeline-locacao-equipamentos', 'stage-loc-proposal'), true);
    assert.equal(isFollowupTriggerStage('pipeline-expansao-renovacao', 'stage-exp-proposta'), true);
    assert.equal(isFollowupTriggerStage('pipeline-cotacoes-compras', 'stage-cot-rfq'), false);
    assert.equal(isFollowupTriggerStage('pipe-enterprise-b2b', 'stage-fup'), false);
    assert.equal(isFollowupActiveStage('pipe-enterprise-b2b', 'stage-proposal'), true);
    assert.equal(isFollowupActiveStage('pipe-enterprise-b2b', 'stage-fup'), true);
    assert.equal(isFollowupActiveStage('pipe-enterprise-b2b', 'stage-final-fup'), true);
    assert.equal(isFollowupActiveStage('pipe-enterprise-b2b', 'stage-negotiation'), false);
    assert.equal(FOLLOWUP_TRIGGER_STAGES.filter((s) => s.match === 'equivalent').map((s) => s.stageId).sort().join(','), 'stage-exp-proposta');
    assert.equal(FOLLOWUP_TRIGGER_STAGES.find((s) => s.stageId === 'stage-proposal')?.stageName, 'Proposta Enviada');
  });

  it('agenda D2 num sábado para a segunda-feira seguinte, às 08:30 em São Paulo', () => {
    // Sexta 6/11/2026 15:00 SP: D2 = domingo 8/11 -> segunda 9/11 08:30 SP.
    const entered = new Date('2026-11-06T18:00:00.000Z'); // 15:00 SP (UTC-3)
    const due = scheduleFollowupStep(entered, 0);
    assert.equal(civilDateInTimezone(due), '2026-11-09');
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(due);
    const g = (t: string) => parts.find((p) => p.type === t)?.value;
    assert.equal(`${g('hour')}:${g('minute')}`, '08:30');
    const holiday = nextBusinessInstant(new Date('2026-04-21T12:00:00.000Z')); // Tiradentes (terça)
    assert.equal(civilDateInTimezone(holiday), '2026-04-22');
  });

  it('substitui {contato}, {empresa}, {negocio}, {link_proposta} e {vendedor}', () => {
    const out = renderFollowupTemplate(
      'Olá, {contato} da {empresa} sobre {negocio}. {link_proposta} — {vendedor}',
      { contato: 'Ana', empresa: 'Totvs', negocio: 'PABX', link_proposta: 'https://sti-hub.vercel.app/p/abc', vendedor: 'Evelyn' }
    );
    assert.equal(out, 'Olá, Ana da Totvs sobre PABX. https://sti-hub.vercel.app/p/abc — Evelyn');
    assert.match(renderFollowupTemplate('Oi {{contact.firstName}} ({{company.name}})', { contato: 'Ana', empresa: 'Totvs', negocio: 'x', link_proposta: '', vendedor: 'E' }), /Oi Ana \(Totvs\)/);
  });

  it('com a flag desligada, mudar de etapa não inscreve e o cron não envia', async () => {
    setFlag(false);
    const repo = createInMemoryRepository();
    const deal = repo.listDeals().find((d) => d.id === 'deal-loggi-discovery');
    assert.ok(deal);
    repo.updateDeal(deal!.id, { stageId: 'stage-proposal' });
    assert.equal(repo.getLatestProposalFollowup(deal!.id), undefined);
    const deps = mockSend();
    const result = await processDueFollowups(repo, deps, new Date());
    assert.equal(result.enabled, false);
    assert.equal(result.sent, 0);
    assert.equal(deps.sent.length, 0);
  });

  it('inscreve ao entrar na etapa, envia no vencimento, é idempotente e respeita o limite por execução', async () => {
    setFlag(true);
    const repo = createInMemoryRepository();
    const deal = repo.listDeals().find((d) => d.id === 'deal-loggi-discovery')!;
    const entered = new Date('2026-11-02T12:00:00.000Z'); // segunda
    const enr = enrollDeal(repo, deal.id, entered);
    assert.ok(enr);
    assert.equal(enr!.status, 'ACTIVE');
    assert.equal(enr!.nextStepIndex, 0);
    const deps = mockSend();
    const beforeDue = await processDueFollowups(repo, deps, new Date('2026-11-03T12:00:00.000Z'));
    assert.equal(beforeDue.sent, 0);
    const first = await processDueFollowups(repo, deps, new Date('2026-11-04T12:00:00.000Z')); // D2
    assert.equal(first.sent, 1);
    assert.equal(deps.sent.length, 1);
    assert.match(deps.sent[0].subject, /Loggi|proposta|Proposta/i);
    const again = await processDueFollowups(repo, deps, new Date('2026-11-04T13:00:00.000Z'));
    assert.equal(again.sent, 0);
    assert.equal(deps.sent.length, 1);
    assert.equal(repo.getLatestProposalFollowup(deal.id)!.sentCount, 1);
    const evts = repo.listTimelineEvents({ dealId: deal.id, type: 'EMAIL' });
    assert.ok(evts.some((e) => /Follow-up da proposta enviado/.test(e.title)));
    // restante da agenda não vence ainda; limite 0 não envia o próximo mesmo se vencido
    const limited = await processDueFollowups(repo, deps, new Date('2026-12-31T12:00:00.000Z'), 0);
    assert.equal(limited.sent, 0);
    assert.equal(limited.skippedByReason.RUN_LIMIT, 1);
    assert.ok(!('messages' in first));
    assert.ok(!JSON.stringify(first).includes('@'));
  });

  it('para na resposta, no clique, no aceite da proposta (a visualização não para), na mudança de etapa, no ganho/perda e na pausa manual — e o pixel de abertura não para', async () => {
    setFlag(true);
    const repo = createInMemoryRepository();
    const nextEnroll = () => createEnrollableDeal(repo);

    const a = nextEnroll();
    stopFollowupForDeal(repo, a.deal.id, 'EMAIL_REPLY');
    assert.equal(repo.getLatestProposalFollowup(a.deal.id)!.stopReason, 'EMAIL_REPLY');

    const b = nextEnroll();
    const deps = mockSend();
    await processDueFollowups(repo, deps, new Date('2026-11-04T12:00:00.000Z'));
    assert.equal(repo.getLatestProposalFollowup(b.deal.id)!.sentCount, 1);
    deps.messages[0].clickCount = 1;
    const afterClick = await processDueFollowups(repo, deps, new Date('2026-11-07T12:00:00.000Z'));
    assert.ok(afterClick.stopped >= 1);
    assert.equal(repo.getLatestProposalFollowup(b.deal.id)!.stopReason, 'EMAIL_CLICK');

    const c = nextEnroll();
    stopFollowupForProposal(repo, { dealId: c.deal.id }, 'PROPOSAL_VIEW');
    // 18/12/2026: abrir o link não para mais a sequência.
    assert.equal(repo.getLatestProposalFollowup(c.deal.id)!.status, 'ACTIVE');
    assert.equal(repo.getLatestProposalFollowup(c.deal.id)!.stopReason, null);
    pauseFollowup(repo, c.deal.id); // fora do restante do teste

    const d = nextEnroll();
    stopFollowupForProposal(repo, { dealId: d.deal.id }, 'PROPOSAL_ACCEPT');
    assert.equal(repo.getLatestProposalFollowup(d.deal.id)!.stopReason, 'PROPOSAL_ACCEPT');

    const e = nextEnroll();
    assert.ok(repo.getActiveProposalFollowup(e.deal.id));
    repo.updateDeal(e.deal.id, { stageId: 'stage-negotiation' });
    assert.equal(repo.getLatestProposalFollowup(e.deal.id)!.stopReason, 'STAGE_CHANGED');

    const f = nextEnroll();
    repo.updateDeal(f.deal.id, { stageId: 'stage-won' });
    assert.equal(repo.getLatestProposalFollowup(f.deal.id)!.stopReason, 'DEAL_WON');

    const g = nextEnroll();
    pauseFollowup(repo, g.deal.id);
    assert.equal(getFollowupStatus(repo, g.deal.id).statusLabel, 'Pausada');
    assert.equal(getFollowupStatus(repo, g.deal.id).canResume, true);
    const deps2 = mockSend();
    await processDueFollowups(repo, deps2, new Date('2026-11-04T12:00:00.000Z'));
    assert.equal(deps2.sent.length, 0);
    resumeFollowup(repo, g.deal.id, new Date('2026-11-04T12:00:00.000Z'));
    assert.equal(getFollowupStatus(repo, g.deal.id).statusLabel, 'Ativa');

    stopFollowupForDeal(repo, g.deal.id, 'EMAIL_OPEN' as 'EMAIL_CLICK');
    assert.equal(repo.getLatestProposalFollowup(g.deal.id)!.status, 'ACTIVE');
    assert.equal(repo.getLatestProposalFollowup(g.deal.id)!.stopReason, null);
  });

  it('continua inscrito ao ir para FUP ou Final FuP e só para ao ir para Negociação', async () => {
    setFlag(true);
    const repo = createInMemoryRepository();
    const deal = repo.listDeals().find((d) => d.id === 'deal-loggi-discovery')!;
    const entered = new Date('2026-11-02T12:00:00.000Z');
    const enr = enrollDeal(repo, deal.id, entered);
    assert.ok(enr);
    assert.equal(enr!.status, 'ACTIVE');

    repo.updateDeal(deal.id, { stageId: 'stage-fup' });
    assert.equal(repo.getActiveProposalFollowup(deal.id)?.status, 'ACTIVE');
    const deps = mockSend();
    const duringFup = await processDueFollowups(repo, deps, new Date('2026-11-04T12:00:00.000Z'));
    assert.equal(duringFup.sent, 1);
    assert.equal(repo.getLatestProposalFollowup(deal.id)!.stopReason, null);

    repo.updateDeal(deal.id, { stageId: 'stage-final-fup' });
    assert.equal(repo.getActiveProposalFollowup(deal.id)?.status, 'ACTIVE');

    repo.updateDeal(deal.id, { stageId: 'stage-negotiation' });
    assert.equal(repo.getLatestProposalFollowup(deal.id)!.status, 'STOPPED');
    assert.equal(repo.getLatestProposalFollowup(deal.id)!.stopReason, 'STAGE_CHANGED');
  });

  it('não envia para contato sem e-mail válido nem para quem cancelou a inscrição ou o consentimento LGPD', () => {
    setFlag(true);
    const repo = createInMemoryRepository();
    const deal = repo.getDealById('deal-loggi-discovery')!;
    const contact = repo.getContactById(deal.contactId!)!;
    repo.updateContact(contact.id, { isValidEmail: false });
    repo.updateDeal(deal.id, { stageId: 'stage-proposal', stageEnteredAt: '2026-11-02T12:00:00.000Z' });
    assert.equal(repo.getLatestProposalFollowup(deal.id)?.stopReason, 'NO_VALID_EMAIL');

    const other = repo.listDeals().find((d) => d.status === 'OPEN' && d.stageId !== 'stage-proposal' && d.contactId && d.id !== deal.id)!;
    const c2 = repo.getContactById(other.contactId!)!;
    repo.updateContact(c2.id, { lgpdConsent: false, subscriptionStatus: 'UNSUBSCRIBED_MARKETING' });
    repo.updateDeal(other.id, { stageId: 'stage-proposal', stageEnteredAt: '2026-11-02T12:00:00.000Z' });
    assert.equal(repo.getLatestProposalFollowup(other.id)?.stopReason, 'UNSUBSCRIBED');
  });

  it('o cron autenticado internamente devolve enabled=false com a flag desligada; pausar e retomar passam no detalhe', async () => {
    setFlag(false);
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const cron = await router.dispatch({
      method: 'GET',
      path: '/api/crm/proposal-followup',
      query: {},
      body: {},
      context: TRUSTED_INTERNAL_CONTEXT,
    });
    assert.equal(cron.status, 200);
    assert.equal((cron.body as { data: { enabled: boolean; sent: number } }).data.enabled, false);
    assert.equal((cron.body as { data: { sent: number } }).data.sent, 0);

    setFlag(true);
    const deal = repo.getDealById('deal-loggi-discovery')!;
    repo.updateDeal(deal.id, { stageId: 'stage-proposal', stageEnteredAt: '2026-11-02T12:00:00.000Z' });
    const paused = await router.dispatch({
      method: 'POST',
      path: `/api/deals/${deal.id}/proposal-followup`,
      query: {},
      body: { action: 'pause' },
      context: TRUSTED_INTERNAL_CONTEXT,
    });
    assert.equal(paused.status, 200);
    assert.equal((paused.body as { data: { statusLabel: string } }).data.statusLabel, 'Pausada');
    const src = readFileSync(join(process.cwd(), 'src/app/components/DealRecordDrawer.tsx'), 'utf8');
    assert.ok(src.includes('data-testid="proposal-followup-status"'));
    assert.ok(src.includes('Pausar'));
    const vw = readFileSync(join(process.cwd(), 'vercel.json'), 'utf8');
    assert.ok(vw.includes('/api/crm/proposal-followup'));
    assert.match(vw, /"schedule"\s*:\s*"0 12 \* \* 1-5"/);
    assert.ok(!vw.includes('11-21'));
    assert.equal(FOLLOWUP_MAX_SENDS_PER_RUN, 50);
    assert.ok(!('messages' in (cron.body as { data: object }).data));
    assert.ok(!JSON.stringify(cron.body).includes('@'));

    const denied = await router.dispatch({
      method: 'GET',
      path: '/api/crm/proposal-followup',
      query: {},
      body: {},
    });
    assert.ok([401, 403].includes(denied.status));
    assert.ok(!JSON.stringify(denied.body).includes('CRON_SECRET'));
    assert.ok(!JSON.stringify(denied.body).includes('FOLLOWUP_CRON_FORBIDDEN'));

    const routerSrc = readFileSync(join(process.cwd(), 'src/api/router.ts'), 'utf8');
    const start = routerSrc.indexOf("cleanPath === '/api/crm/proposal-followup'");
    const end = routerSrc.indexOf('followupMatch', start);
    const block = routerSrc.slice(start, end);
    assert.ok(block.includes("error: 'Forbidden'"));
    assert.ok(!block.includes('CRON_SECRET'));
    assert.ok(!block.includes('FOLLOWUP_CRON_FORBIDDEN'));
  });

  it('a resposta do cron traz só contagens e o pulo por caixa desconectada não inclui e-mail', async () => {
    setFlag(true);
    const repo = createInMemoryRepository();
    enrollDeal(repo, 'deal-loggi-discovery');
    const deps = mockSend();
    deps.listAccounts = async () => [];
    const result = await processDueFollowups(repo, deps, new Date('2026-11-04T12:00:00.000Z'));
    assert.equal(result.sent, 0);
    assert.equal(result.skippedByReason.MAILBOX_NOT_CONNECTED, 1);
    assert.equal(result.skipped, 1);
    const paused = repo.getLatestProposalFollowup('deal-loggi-discovery')!;
    assert.equal(paused.status, 'PAUSED');
    assert.equal(paused.stopReason, 'OWNER_MAILBOX_UNAVAILABLE');
    assert.equal(paused.stopDetail, OWNER_MAILBOX_UNAVAILABLE_DETAIL);
    assert.equal(getFollowupStatus(repo, 'deal-loggi-discovery').stopLabel, OWNER_MAILBOX_UNAVAILABLE_DETAIL);
    assert.ok(!('messages' in result));
    const payload = JSON.stringify(result);
    assert.ok(!payload.includes('@'));
    assert.ok(!payload.includes('setatelecom.com.br'));
  });

  it('getFollowupStatus e as rotas de detalhe não devolvem o e-mail do destinatário', async () => {
    setFlag(true);
    const repo = createInMemoryRepository();
    const { deal, contact } = createEnrollableDeal(repo);
    const deps = mockSend();
    const first = await processDueFollowups(repo, deps, new Date('2026-11-04T12:00:00.000Z'));
    assert.equal(first.sent, 1);
    assert.equal(deps.sent[0].to[0], contact.email);

    const stored = repo.getLatestProposalFollowup(deal.id)!;
    assert.equal(stored.sentSteps[0].to, contact.email);

    const status = getFollowupStatus(repo, deal.id);
    assert.ok(status.enrollment);
    assert.equal(status.enrollment!.sentSteps.length, 1);
    const step = status.enrollment!.sentSteps[0];
    assert.equal('to' in step, false);
    assert.equal(step.stepIndex, 0);
    assert.ok(step.sentAt);
    assert.equal(step.status, 'sent');
    const statusJson = JSON.stringify(status);
    assert.ok(!statusJson.includes(contact.email));
    assert.ok(!/"to"\s*:/.test(statusJson));

    const router = new CrmApiRouter(repo);
    const getStatus = await router.dispatch({
      method: 'GET',
      path: `/api/deals/${deal.id}/proposal-followup`,
      query: {},
      body: {},
      context: TRUSTED_INTERNAL_CONTEXT,
    });
    assert.equal(getStatus.status, 200);
    const statusBody = JSON.stringify((getStatus.body as { data: unknown }).data);
    assert.ok(!statusBody.includes(contact.email));
    assert.ok(!/"to"\s*:/.test(statusBody));

    const getDeal = await router.dispatch({
      method: 'GET',
      path: `/api/deals/${deal.id}`,
      query: {},
      body: {},
      context: TRUSTED_INTERNAL_CONTEXT,
    });
    assert.equal(getDeal.status, 200);
    const followup = (getDeal.body as { data: { proposalFollowup: { enrollment: { sentSteps: object[] } } } }).data.proposalFollowup;
    assert.equal('to' in followup.enrollment.sentSteps[0], false);
    assert.ok(!JSON.stringify(followup).includes(contact.email));

    const paused = await router.dispatch({
      method: 'POST',
      path: `/api/deals/${deal.id}/proposal-followup`,
      query: {},
      body: { action: 'pause' },
      context: TRUSTED_INTERNAL_CONTEXT,
    });
    assert.equal(paused.status, 200);
    const pausedEnr = (paused.body as { enrollment: { sentSteps: object[] } }).enrollment;
    assert.equal('to' in pausedEnr.sentSteps[0], false);
    assert.ok(!JSON.stringify(pausedEnr).includes(contact.email));
  });

  it('retomar com a sequência desligada devolve 409 sem citar variável de ambiente', async () => {
    setFlag(true);
    const repo = createInMemoryRepository();
    const { deal } = createEnrollableDeal(repo);
    const router = new CrmApiRouter(repo);
    await router.dispatch({
      method: 'POST',
      path: `/api/deals/${deal.id}/proposal-followup`,
      query: {},
      body: { action: 'pause' },
      context: TRUSTED_INTERNAL_CONTEXT,
    });
    setFlag(false);
    const resumed = await router.dispatch({
      method: 'POST',
      path: `/api/deals/${deal.id}/proposal-followup`,
      query: {},
      body: { action: 'resume' },
      context: TRUSTED_INTERNAL_CONTEXT,
    });
    assert.equal(resumed.status, 409);
    const body = JSON.stringify(resumed.body);
    assert.match(body, /Sequência de follow-up indisponível/);
    assert.ok(!body.includes(FLAG));
    assert.ok(!body.includes('FOLLOWUP_SEQUENCE'));
    assert.ok(!body.includes('process.env'));
  });

  it('casa o dono só por id ou e-mail exatos; nome aproximado pausa e registra skip, sem enviar', async () => {
    setFlag(true);
    const repo = createInMemoryRepository();

    const byUserId = repo.resolveDealOwnerUser({ ownerId: 'usr-seta-01', ownerName: 'Outro Nome' });
    assert.equal(byUserId?.email, 'marcelo.mira@setatelecom.com.br');

    const byHubspotId = repo.resolveDealOwnerUser({ ownerId: 'owner-marcello' });
    assert.equal(byHubspotId?.email, 'marcelo.mira@setatelecom.com.br');

    const byEmail = repo.resolveDealOwnerUser({ ownerId: 'Marcelo.Mira@SetaTelecom.com.br' });
    assert.equal(byEmail?.email, 'marcelo.mira@setatelecom.com.br');

    const fuzzy = repo.resolveDealOwnerUser({ ownerId: 'desconhecido', ownerName: 'Marcelo' });
    assert.equal(fuzzy, null);
    const exactNameOnly = repo.resolveDealOwnerUser({ ownerId: '', ownerName: 'Marcelo Lopes Mira' });
    assert.equal(exactNameOnly, null);

    const { deal } = createEnrollableDeal(repo);
    repo.updateDeal(deal.id, { ownerId: 'dono-inexistente', ownerName: 'Marcelo' });
    const deps = mockSend();
    const result = await processDueFollowups(repo, deps, new Date('2026-11-04T12:00:00.000Z'));
    assert.equal(result.sent, 0);
    assert.equal(deps.sent.length, 0);
    assert.equal(result.skipped, 1);
    assert.equal(result.skippedByReason.NO_OWNER_EMAIL, 1);
    const enr = repo.getLatestProposalFollowup(deal.id)!;
    assert.equal(enr.status, 'PAUSED');
    assert.equal(enr.stopReason, 'OWNER_MAILBOX_UNAVAILABLE');
    assert.equal(enr.stopDetail, OWNER_MAILBOX_UNAVAILABLE_DETAIL);
    assert.equal(getFollowupStatus(repo, deal.id).stopLabel, OWNER_MAILBOX_UNAVAILABLE_DETAIL);
  });

  it('textos v2: primeiro nome, {solucao}, {data_envio} e a vantagem da Solução do negócio', async () => {
    setFlag(true);
    const repo = createInMemoryRepository();
    const { deal } = createEnrollableDeal(repo);
    repo.updateDeal(deal.id, { customProperties: { ...(repo.getDealById(deal.id)!.customProperties || {}), solucao: 'Cisco' } });
    const deps = mockSend();
    await processDueFollowups(repo, deps, new Date('2026-11-04T12:00:00.000Z'));
    assert.equal(deps.sent.length, 1);
    const body = deps.bodies[0];
    assert.match(body, /^Olá, Contato\. Tudo bem\?/);
    assert.match(body, /Enviei no dia 02\/11\/2026 a proposta comercial da Seta Telecom \| Seta IT referente a Locação de Switch\./);
    assert.ok(!/\{[a-z_]+\}/.test(body), body);
    assert.equal(FOLLOWUP_DEFAULT_TEMPLATES.some((t) => /^Re:/.test(t.subject)), false);
    // D32 traz a vantagem da locação, com o nome da empresa
    const out = renderFollowupTemplate(FOLLOWUP_DEFAULT_TEMPLATES[6].body, {
      contato: 'Ana', empresa: 'Totvs', negocio: 'x', link_proposta: 'L', vendedor: 'V', solucao: 'Locação de Switch',
      ...(() => { const a = solutionAdvantages({ customProperties: { solucao: 'Cisco' } }); return { vantagem: a.vantagem, vantagem_2: a.vantagem2 }; })(),
    });
    assert.match(out, /Na locação, a Totvs tem os equipamentos sem investimento inicial/);
    assert.match(solutionAdvantages({ customProperties: {} }).vantagem, /montada para o cenário/);
    assert.match(solutionAdvantages({ customProperties: { solucao: 'Venda de Equipamentos Seminovos (Com 1 Ano de Garantia)' } }).vantagem, /seminovos/);
    assert.equal(renderFollowupTemplate('{solução}', { contato: '', empresa: '', negocio: 'N', link_proposta: '', vendedor: '' }), 'N');
  });

  it('para quando o cliente responde num e-mail novo, fora da conversa da sequência', async () => {
    setFlag(true);
    const repo = createInMemoryRepository();
    const { deal, contact } = createEnrollableDeal(repo);
    const deps = mockSend();
    await processDueFollowups(repo, deps, new Date('2026-11-04T12:00:00.000Z'));
    assert.equal(deps.sent.length, 1);
    deps.recordMessages.push({ direction: 'RECEBIDO', occurredAt: '2026-11-05T15:00:00.000Z', contactId: contact.id });
    const run = await processDueFollowups(repo, deps, new Date('2026-11-07T12:00:00.000Z'));
    assert.ok(run.stopped >= 1);
    assert.equal(repo.getLatestProposalFollowup(deal.id)!.stopReason, 'EMAIL_REPLY');
    assert.equal(deps.sent.length, 1);
    assert.ok(deps.synced.length >= 1, 'sincroniza a caixa do dono antes de decidir');
  });

  it('com FOLLOWUP_ONLY_DEAL_IDS só os negócios de teste entram na sequência', () => {
    setFlag(true);
    const saved = process.env.FOLLOWUP_ONLY_DEAL_IDS;
    try {
      process.env.FOLLOWUP_ONLY_DEAL_IDS = 'deal-que-nao-existe';
      const repo = createInMemoryRepository();
      assert.throws(() => createEnrollableDeal(repo), /falha ao inscrever/);
      const contact = repo.createContact({ firstName: 'T', lastName: 'Teste', email: 'teste.allow@empresa-allow.com.br', companyName: 'Allow', lgpdConsent: true, subscriptionStatus: 'SUBSCRIBED' });
      const d = repo.createDeal({ title: 'Teste allow', value: 1, pipelineId: 'pipe-enterprise-b2b', stageId: 'stage-discovery', contactId: contact.id, companyId: contact.companyId, ownerId: 'owner-marcello', ownerName: 'Marcelo Lopes Mira', status: 'OPEN' });
      process.env.FOLLOWUP_ONLY_DEAL_IDS = `outro, ${d.id}`;
      repo.updateDeal(d.id, { stageId: 'stage-proposal' });
      assert.equal(repo.getActiveProposalFollowup(d.id)?.status, 'ACTIVE');
    } finally {
      if (saved === undefined) delete process.env.FOLLOWUP_ONLY_DEAL_IDS;
      else process.env.FOLLOWUP_ONLY_DEAL_IDS = saved;
    }
  });

  it('negócio perdido com a sequência em andamento recebe um único e-mail de feedback no dia útil seguinte', async () => {
    setFlag(true);
    const repo = createInMemoryRepository();
    const { deal } = createEnrollableDeal(repo);
    const deps = mockSend();
    await processDueFollowups(repo, deps, new Date('2026-11-04T12:00:00.000Z'));
    assert.equal(deps.sent.length, 1);
    const lostStage = repo.listPipelines().find((p) => p.id === 'pipe-enterprise-b2b')!.stages.find((st) => st.isClosed && !st.isWon)!;
    repo.updateDeal(deal.id, { stageId: lostStage.id, status: 'LOST' }); // sexta 06/11 às 15h UTC? usa o relógio real
    const enr = repo.getLatestProposalFollowup(deal.id)!;
    assert.equal(enr.stopReason, 'DEAL_LOST');
    assert.ok(enr.feedbackDueAt);
    enr.feedbackDueAt = '2026-11-09T11:30:00.000Z';
    repo.saveProposalFollowupEnrollment(enr);
    const early = await processDueFollowups(repo, deps, new Date('2026-11-06T12:00:00.000Z'));
    assert.equal(early.sent, 0);
    const run = await processDueFollowups(repo, deps, new Date('2026-11-09T12:00:00.000Z'));
    assert.equal(run.sent, 1);
    assert.match(deps.sent[1].subject, /Um pedido rápido sobre a proposta/);
    assert.ok(repo.getLatestProposalFollowup(deal.id)!.feedbackSentAt);
    const again = await processDueFollowups(repo, deps, new Date('2026-11-10T12:00:00.000Z'));
    assert.equal(again.sent, 0);
    assert.equal(deps.sent.length, 2);
  });

  it('início manual: proposta enviada fora do STI-hub, 1º e-mail agora e {data_envio} com o dia informado', async () => {
    setFlag(true);
    const repo = createInMemoryRepository();
    const contact = repo.createContact({ firstName: 'Ricardo', lastName: 'Teste', email: 'ricardo.manual@empresa-manual.com.br', companyName: 'Manual', lgpdConsent: true, subscriptionStatus: 'SUBSCRIBED' });
    const d = repo.createDeal({ title: 'Manual', value: 1, pipelineId: 'pipe-enterprise-b2b', stageId: 'stage-discovery', contactId: contact.id, companyId: contact.companyId, ownerId: 'owner-marcello', ownerName: 'Marcelo Lopes Mira', status: 'OPEN' });
    const now = new Date('2026-11-04T15:00:00.000Z'); // quarta, 12h em SP
    // fora da etapa: bloqueado
    assert.match(startFollowupManually(repo, d.id, '2026-11-03', now).error || '', /Proposta Enviada/);
    setFlag(false);
    repo.updateDeal(d.id, { stageId: 'stage-proposal' }); // flag desligada: não inscreve sozinho
    setFlag(true);
    assert.equal(getFollowupStatus(repo, d.id).canStart, true);
    assert.match(startFollowupManually(repo, d.id, '2099-01-01', now).error || '', /futuro/);
    const started = startFollowupManually(repo, d.id, '2026-10-28', now);
    assert.ok(started.enrollment, started.error);
    assert.equal(Date.parse(started.enrollment!.nextSendAt!), now.getTime());
    assert.equal(getFollowupStatus(repo, d.id).canStart, false);
    assert.match(startFollowupManually(repo, d.id, null, now).error || '', /em andamento/);
    const deps = mockSend();
    const run = await processDueFollowups(repo, deps, now);
    assert.equal(run.sent, 1);
    assert.match(deps.bodies[0], /Enviei no dia 28\/10\/2026/);
    const next = repo.getLatestProposalFollowup(d.id)!;
    // D5 da agenda manual = 3 dias depois de hoje (sábado 07/11 => segunda 09/11)
    assert.equal(civilDateInTimezone(new Date(next.nextSendAt!)), '2026-11-09');
  });
});

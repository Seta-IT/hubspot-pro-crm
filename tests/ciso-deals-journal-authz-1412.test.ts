// ============================================================================
// STI-hub — CISO 14/12: o journal do navegador (/api/state/reconcile, _reconcileJournal e
// upsertedDeals do bootstrap) aplica aos NEGÓCIOS as mesmas regras do PATCH/DELETE /api/deals/:id:
// módulo CRM + item crm.deals_kanban (edição), carteira (isOwnedBy; admin/TODOS veem tudo),
// pipeline/etapa válidos e a trava de vínculo negócio<->proposta. Entrada sem permissão é descartada
// em silêncio (200, sem derrubar o lote) com auditoria sem dado pessoal. O eco legítimo (tela do
// GestãoClick devolve ao journal o negócio que o servidor mandou) continua sem erro.
// Sem rede e sem e-mail real.
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { createInMemoryRepository } from '../src/db/repository';
import { CrmApiRouter } from '../src/api/router';
import type { Deal } from '../src/db/types';

const HTTP = { _fromHttpBridge: '1' };
type Mods = { crm: boolean; erp: boolean; chamados: boolean };
const ALL: Mods = { crm: true, erp: true, chamados: true };
const enabled = (m: Mods) => [m.crm ? 'CRM' : '', m.erp ? 'ERP' : '', m.chamados ? 'CHAMADOS' : ''].filter(Boolean);
const DEALS = 'crm.deals_kanban';
const EDIT = { crmItemPermissions: { [DEALS]: { view: true, edit: true, delete: false } } };
const VIEW_ONLY = { crmItemPermissions: { [DEALS]: { view: true, edit: false, delete: false } } };
const future = () => new Date(Date.now() + 3_600_000).toISOString();

function setup() {
  const repo = createInMemoryRepository();
  const router = new CrmApiRouter(repo);
  const mk = (email: string, name: string, roleId: string, scope: string, mods: Mods, extra: Record<string, unknown> = {}) => {
    repo.upsertRbacUser({ email, name, roleId, scope, enabledModules: enabled(mods), moduleAccess: mods, ...extra } as never);
    for (const t0 = Date.now(); Date.now() === t0; );
    const u = repo.findRbacUserRecord('', email)!;
    const token = signStiHubSessionToken({
      uid: u.id, email: u.email, name, roleId, scope,
      enabledModules: enabled(mods), moduleAccess: mods,
      mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR', iat: Date.now() - 1000, exp: Date.now() + 3_600_000,
    } as Parameters<typeof signStiHubSessionToken>[0]);
    return { u, token };
  };
  const A = mk('dj.a@setatelecom.com.br', 'Vend A DJ', 'VENDEDOR_SALES', 'PROPRIOS', ALL, EDIT);
  const B = mk('dj.b@setatelecom.com.br', 'Vend B DJ', 'VENDEDOR_SALES', 'PROPRIOS', ALL, EDIT);
  const Ro = mk('dj.ro@setatelecom.com.br', 'Somente leitura DJ', 'VENDEDOR_SALES', 'TODOS', ALL, VIEW_ONLY);
  const NoCrm = mk('dj.erp@setatelecom.com.br', 'So ERP DJ', 'VENDEDOR_SALES', 'PROPRIOS', { crm: false, erp: true, chamados: false });
  const Adm = mk('dj.adm@setatelecom.com.br', 'Admin DJ', 'SUPER_ADMIN', 'TODOS', ALL);
  const Todos = mk('dj.todos@setatelecom.com.br', 'Vend TODOS DJ', 'VENDEDOR_SALES', 'TODOS', ALL, EDIT);
  const pipe = repo.listPipelines()[0];
  const otherPipe = repo.listPipelines().find((p) => p.id !== pipe.id)!;
  const stage2 = pipe.stages[1];
  const mkDeal = (title: string, ownerId: string) =>
    repo.createDeal({ title, value: 1000, ownerId, ownerName: 'dono', pipelineId: pipe.id, stageId: pipe.stages[0].id } as never);
  const dA = mkDeal('NEG A ORIGINAL', A.u.id);
  const dB = mkDeal('NEG B ORIGINAL', B.u.id);
  const call = (method: string, path: string, token?: string, body: Record<string, unknown> = {}, extra: Record<string, string> = {}) =>
    router.dispatch({ method, path, query: { ...HTTP, ...extra, ...(token ? { _sessionToken: token } : {}) }, body } as never);
  const reconcile = (token: string | undefined, journal: Record<string, unknown>) =>
    call('POST', '/api/state/reconcile', token, { journal });
  const title = (id: string) => repo.getDealById(id)?.title;
  const deniedAudits = () => repo.listSecurityAuditLogs(5000).logs.filter((l) => l.action === 'CRM_DEAL_JOURNAL_DENIED');
  return { repo, router, A, B, Ro, NoCrm, Adm, Todos, pipe, otherPipe, stage2, dA, dB, call, reconcile, title, deniedAudits };
}
const edit = (d: Deal, patch: Record<string, unknown>) => ({ ...d, ...patch, updatedAt: future() });

describe('journal de negócios: módulo CRM e item crm.deals_kanban (edição)', () => {
  it('base: sem o módulo CRM o PATCH responde 403 e o negócio não muda', async () => {
    const s = setup();
    const r = await s.call('PATCH', '/api/deals/' + s.dA.id, s.NoCrm.token, { title: 'HACK REST' });
    assert.equal(r.status, 403);
    assert.equal(s.title(s.dA.id), 'NEG A ORIGINAL');
  });

  it('sessão SEM o módulo CRM: o journal responde 200 mas NÃO altera o título (antes alterava)', async () => {
    const s = setup();
    const r = await s.reconcile(s.NoCrm.token, { upsertedDeals: [edit(s.dA, { title: 'HACK JOURNAL' })] });
    assert.equal(r.status, 200);
    assert.equal(s.title(s.dA.id), 'NEG A ORIGINAL');
  });

  it('o mesmo furo pelo _reconcileJournal de qualquer rota (ex.: POST /api/state) também é fechado', async () => {
    const s = setup();
    const r = await s.call('POST', '/api/state', s.NoCrm.token, { reconcileJournal: { upsertedDeals: [edit(s.dA, { title: 'HACK STATE' })] } });
    assert.equal(r.status, 200);
    assert.equal(s.title(s.dA.id), 'NEG A ORIGINAL');
  });

  it('perfil só-leitura em negócios (view sem edit): journal não altera, não cria e responde 200', async () => {
    const s = setup();
    const novo = { ...s.dA, id: 'deal-ro-novo', title: 'NOVO RO', updatedAt: future() };
    const r = await s.reconcile(s.Ro.token, { upsertedDeals: [edit(s.dA, { title: 'HACK RO' }), novo] });
    assert.equal(r.status, 200);
    assert.equal(s.title(s.dA.id), 'NEG A ORIGINAL');
    assert.equal(s.repo.getDealById('deal-ro-novo'), undefined);
  });

  it('sessão sem token válido: nada é gravado', async () => {
    const s = setup();
    await s.reconcile(undefined, { upsertedDeals: [edit(s.dA, { title: 'ANON' })] });
    assert.equal(s.title(s.dA.id), 'NEG A ORIGINAL');
  });

  it('usuário com edição segue editando (journal) e admin também', async () => {
    const s = setup();
    const r = await s.reconcile(s.A.token, { upsertedDeals: [edit(s.dA, { title: 'A EDITOU' })] });
    assert.equal(r.status, 200);
    assert.equal(s.title(s.dA.id), 'A EDITOU');
    await s.reconcile(s.Adm.token, { upsertedDeals: [edit(s.dB, { title: 'ADMIN EDITOU' })] });
    assert.equal(s.title(s.dB.id), 'ADMIN EDITOU');
  });
});

describe('journal de negócios: carteira (isOwnedBy)', () => {
  it('escopo PROPRIOS: não altera negócio de outro dono (nem com o id em outra caixa), e o lote segue', async () => {
    const s = setup();
    const r = await s.reconcile(s.A.token, {
      upsertedDeals: [
        edit(s.dB, { title: 'A MEXEU NO DE B' }),
        edit(s.dB, { id: s.dB.id.toUpperCase(), title: 'A MEXEU NO DE B (CAIXA)' }),
        edit(s.dA, { title: 'A EDITOU O PROPRIO' }),
      ],
    });
    assert.equal(r.status, 200);
    assert.equal(s.title(s.dB.id), 'NEG B ORIGINAL');
    assert.equal(s.title(s.dA.id), 'A EDITOU O PROPRIO', 'o item permitido do mesmo lote é aplicado');
  });

  it('escopo PROPRIOS: negócio novo nasce na carteira do usuário (dono do corpo é ignorado)', async () => {
    const s = setup();
    await s.reconcile(s.A.token, {
      upsertedDeals: [{ ...s.dA, id: 'deal-dj-novo', title: 'NOVO DE A', ownerId: s.B.u.id, ownerName: 'Vend B DJ', updatedAt: future() }],
    });
    const created = s.repo.getDealById('deal-dj-novo');
    assert.ok(created, 'criação permitida a quem edita');
    assert.equal(created!.ownerId, s.A.u.id);
  });

  it('escopo PROPRIOS: o dono de um negócio existente não muda pelo journal', async () => {
    const s = setup();
    await s.reconcile(s.A.token, { upsertedDeals: [edit(s.dA, { title: 'A2', ownerId: s.B.u.id, ownerName: 'Vend B DJ' })] });
    assert.equal(s.title(s.dA.id), 'A2');
    assert.equal(s.repo.getDealById(s.dA.id)!.ownerId, s.A.u.id);
  });

  it('admin e escopo TODOS (com edição) editam qualquer carteira', async () => {
    const s = setup();
    await s.reconcile(s.Todos.token, { upsertedDeals: [edit(s.dA, { title: 'TODOS EDITOU A' })] });
    assert.equal(s.title(s.dA.id), 'TODOS EDITOU A');
    await s.reconcile(s.Adm.token, { upsertedDeals: [edit(s.dB, { title: 'ADM EDITOU B' })] });
    assert.equal(s.title(s.dB.id), 'ADM EDITOU B');
  });

  it('exclusão: fora da carteira ou sem alçada de exclusão é descartada; o próprio negócio sem alçada também', async () => {
    const s = setup();
    await s.reconcile(s.A.token, { deletedDealIds: [s.dB.id] });
    assert.ok(s.repo.getDealById(s.dB.id), 'fora da carteira: continua existindo');
    await s.reconcile(s.A.token, { deletedDealIds: [s.dA.id] });
    assert.ok(s.repo.getDealById(s.dA.id), 'edit sem delete: o DELETE por rota também recusa');
    await s.reconcile(s.NoCrm.token, { deletedDealIds: [s.dA.id] });
    assert.ok(s.repo.getDealById(s.dA.id));
    await s.reconcile(s.Adm.token, { deletedDealIds: [s.dB.id] });
    assert.equal(s.repo.getDealById(s.dB.id), undefined, 'admin com alçada exclui');
  });
});

describe('journal de negócios: pipeline e etapa válidos', () => {
  it('etapa inexistente, pipeline inexistente e etapa de outro pipeline são descartados; etapa válida passa', async () => {
    const s = setup();
    await s.reconcile(s.Adm.token, { upsertedDeals: [edit(s.dA, { stageId: 'stage-que-nao-existe', title: 'X1' })] });
    assert.equal(s.repo.getDealById(s.dA.id)!.stageId, s.pipe.stages[0].id);
    assert.equal(s.title(s.dA.id), 'NEG A ORIGINAL');
    await s.reconcile(s.Adm.token, { upsertedDeals: [edit(s.dA, { pipelineId: 'pipe-que-nao-existe', title: 'X2' })] });
    assert.equal(s.repo.getDealById(s.dA.id)!.pipelineId, s.pipe.id);
    const foreignStage = s.otherPipe.stages.find((st) => !s.pipe.stages.some((x) => x.id === st.id))!;
    await s.reconcile(s.Adm.token, { upsertedDeals: [edit(s.dA, { stageId: foreignStage.id, title: 'X3' })] });
    assert.equal(s.repo.getDealById(s.dA.id)!.stageId, s.pipe.stages[0].id);
    await s.reconcile(s.Adm.token, { upsertedDeals: [edit(s.dA, { stageId: s.stage2.id, title: 'ETAPA OK' })] });
    assert.equal(s.repo.getDealById(s.dA.id)!.stageId, s.stage2.id);
    assert.equal(s.title(s.dA.id), 'ETAPA OK');
    await s.reconcile(s.Adm.token, { upsertedDeals: [edit(s.dA, { pipelineId: s.otherPipe.id, stageId: s.otherPipe.stages[0].id, title: 'MUDOU DE FUNIL' })] });
    assert.equal(s.repo.getDealById(s.dA.id)!.pipelineId, s.otherPipe.id);
  });

  it('negócio novo com etapa inválida não é criado', async () => {
    const s = setup();
    await s.reconcile(s.Adm.token, { upsertedDeals: [{ ...s.dA, id: 'deal-dj-badstage', stageId: 'zzz', updatedAt: future() }] });
    assert.equal(s.repo.getDealById('deal-dj-badstage'), undefined);
  });
});

describe('journal de negócios: trava de vínculo com a proposta', () => {
  it('não vincula ao negócio uma proposta que já é de outro negócio (mesma regra do repositório: PROPOSAL_DEAL_CONFLICT)', async () => {
    const s = setup();
    s.repo.updateDeal(s.dB.id, { proposalId: 'prop-dj-1' } as never);
    // Regra do repositório (usada por PATCH/PUT): recusa vincular proposta que já é de outro negócio.
    assert.throws(() => s.repo.updateDeal(s.dA.id, { proposalId: 'prop-dj-1' } as never), /vinculada a outro negócio/);
    await s.reconcile(s.Adm.token, { upsertedDeals: [edit(s.dA, { proposalId: 'prop-dj-1', title: 'ROUBOU PROPOSTA' })] });
    assert.notEqual(s.repo.getDealById(s.dA.id)!.proposalId, 'prop-dj-1');
    assert.equal(s.title(s.dA.id), 'NEG A ORIGINAL');
  });
});

describe('journal de negócios: fluxo legítimo (eco do GestãoClick) continua sem erro', () => {
  it('eco idêntico do negócio devolvido pelo servidor: 200, nada muda e nenhuma auditoria de bloqueio, mesmo sem CRM ou fora da carteira', async () => {
    const s = setup();
    const echoA = { ...s.repo.getDealById(s.dA.id)! };
    const before = s.deniedAudits().length;
    for (const tok of [s.NoCrm.token, s.Ro.token, s.B.token, s.A.token, s.Adm.token]) {
      const r = await s.reconcile(tok, { upsertedDeals: [echoA] });
      assert.equal(r.status, 200);
    }
    assert.equal(s.title(s.dA.id), 'NEG A ORIGINAL');
    assert.equal(s.deniedAudits().length, before, 'eco não gera auditoria de bloqueio');
  });

  it('eco com campo extra de apresentação (stageName etc.) de quem tem acesso: aplicado sem erro', async () => {
    const s = setup();
    const echo = { ...s.repo.getDealById(s.dA.id)!, stageName: 'Qualificação', daysInactive: 3, isRotting: false } as unknown as Deal;
    const r = await s.reconcile(s.A.token, { upsertedDeals: [echo] });
    assert.equal(r.status, 200);
    assert.equal(s.title(s.dA.id), 'NEG A ORIGINAL');
  });

  it('usuário só-ERP que salva orçamento e reenvia o negócio criado pelo servidor: sem 4xx/5xx e sem efeito colateral', async () => {
    const s = setup();
    const created = s.repo.createDeal({ title: 'NEG GC', value: 500, ownerId: s.A.u.id, ownerName: 'x', proposalId: 'prop-gc-1' } as never);
    const r = await s.call('POST', '/api/bootstrap', s.NoCrm.token, { reconcileJournal: { upsertedDeals: [{ ...created }], upsertedProposals: [] } });
    assert.equal(r.status, 200);
    assert.equal(s.title(created.id), 'NEG GC');
    assert.equal(s.repo.getDealById(created.id)!.proposalId, 'prop-gc-1');
  });

  it('chamada em processo (sem HTTP) e repositório direto não são filtrados', () => {
    const s = setup();
    s.repo.reconcileClientState({ upsertedDeals: [edit(s.dA, { title: 'INTERNO' })] } as never);
    assert.equal(s.title(s.dA.id), 'INTERNO');
  });
});

describe('journal de negócios: auditoria sem dado pessoal', () => {
  it('registra CRM_DEAL_JOURNAL_DENIED só com contagem (sem título, e-mail ou id do negócio)', async () => {
    const s = setup();
    await s.reconcile(s.NoCrm.token, { upsertedDeals: [edit(s.dA, { title: 'SEGREDO-TITULO-XYZ' })] });
    const logs = s.deniedAudits() as Array<{ details?: string; resource?: string }>;
    assert.ok(logs.length >= 1, 'auditou o bloqueio');
    const blob = JSON.stringify(logs);
    assert.ok(!blob.includes('SEGREDO-TITULO-XYZ'));
    assert.ok(!blob.includes(s.dA.id));
    assert.ok(!blob.includes('NEG A ORIGINAL'));
  });
});

describe('journal: funis (pipelines) só pela administração do CRM', () => {
  it('vendedor/sem CRM não grava funil pelo journal (nem injeta etapa para burlar a validação); admin segue podendo', async () => {
    const s = setup();
    const evil = { ...s.pipe, name: 'FUNIL HACK', stages: [...s.pipe.stages, { ...s.pipe.stages[0], id: 'stage-injetada', name: 'Injetada' }], updatedAt: future() };
    for (const tok of [s.A.token, s.NoCrm.token, s.Ro.token]) {
      const r = await s.reconcile(tok, { upsertedPipelines: [evil] });
      assert.equal(r.status, 200);
    }
    const now = s.repo.getPipelineById(s.pipe.id)!;
    assert.notEqual(now.name, 'FUNIL HACK');
    assert.ok(!now.stages.some((st) => st.id === 'stage-injetada'));
    await s.reconcile(s.A.token, { upsertedDeals: [edit(s.dA, { stageId: 'stage-injetada', title: 'VIA ETAPA INJETADA' })] });
    assert.equal(s.title(s.dA.id), 'NEG A ORIGINAL');
    await s.reconcile(s.Adm.token, { upsertedPipelines: [{ ...s.pipe, name: 'FUNIL RENOMEADO ADMIN', updatedAt: future() }] });
    assert.equal(s.repo.getPipelineById(s.pipe.id)!.name, 'FUNIL RENOMEADO ADMIN');
    const logs = s.repo.listSecurityAuditLogs(5000).logs.filter((l) => l.action === 'CRM_PIPELINE_JOURNAL_DENIED');
    assert.ok(logs.length >= 1);
  });
});

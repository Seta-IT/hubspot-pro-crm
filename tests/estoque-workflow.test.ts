// Máquinas de estado do módulo Estoque: workflow de compra (cotação antes da aprovação do
// Marcéllo), status da unidade, LI e configuração do storage R2. Dados 100% sintéticos de teste.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  EstoqueError,
  INV_UNIT_TRANSITIONS,
  PURCHASE_STAGE_SLA_DAYS,
  applyParsedFactsToUnit,
  approvalIsValid,
  buildAttachmentObjectKey,
  buildImportLicense,
  buildNewUnit,
  buildPurchaseDraft,
  importLicenseAlert,
  moveUnitStatus,
  movePurchaseStage,
  nextPurchaseStage,
  parseCiscoOutput,
  purchaseDelay,
  purchaseFlowFor,
  recordPurchaseApproval,
  resolveApproverUserIds,
  resolveEstoqueR2Config,
  setPurchaseTaskDone,
  unitReadiness,
  updateImportLicense,
  updatePurchaseFields,
  updateUnitFields,
  validateBinaryUpload,
  type ImportLicense,
  type PurchaseActor,
  type PurchaseWorkflow,
} from '../src/modules/estoque';

let n = 0;
const ids = (p: string) => `${p}-t${++n}`;
const T0 = '2026-12-09T15:00:00.000Z';
const HUMANO: PurchaseActor = { kind: 'HUMANO', userId: 'usr-teste-op', name: 'Operador Teste' };
const APROVADOR: PurchaseActor = { kind: 'HUMANO', userId: 'usr-teste-aprovador', name: 'Aprovador Teste' };
const AGENTE: PurchaseActor = { kind: 'AGENTE', userId: null, name: 'Agente' };
const APPROVERS = ['usr-teste-aprovador'];

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof EstoqueError) return e.code;
    throw e;
  }
  return 'OK';
};

function draft(over: { isImport?: boolean; needsLI?: boolean } = {}) {
  return buildPurchaseDraft(
    {
      title: 'Teste — completar kit (sintético)',
      isImport: over.isImport,
      needsLI: over.needsLI,
      items: [{ sku: 'SKU-TESTE-1', qty: 2, reason: 'teste', source: 'teste unitário' }],
    },
    AGENTE,
    { now: T0, idGen: ids }
  );
}

function advance(wf: PurchaseWorkflow, to: string, licenses: ImportLicense[] = [], tasks = [] as Parameters<typeof movePurchaseStage>[4]['tasks']) {
  return movePurchaseStage(wf, to, undefined, HUMANO, { tasks, licenses, now: T0, idGen: ids }).workflow;
}

function toApproval(isImport = false, needsLI?: boolean) {
  let wf = draft({ isImport, needsLI }).workflow;
  wf = advance(wf, 'COTACAO');
  wf = updatePurchaseFields(wf, { quotes: [{ supplier: 'Fornecedor Teste', total: 1000, currency: 'USD', selected: true }] }, HUMANO, { now: T0, idGen: ids }).workflow;
  return advance(wf, 'APROVACAO');
}

describe('workflow de compra — definição', () => {
  it('ordem decidida pelo Marcéllo: cotação antes da aprovação; LI e Desembaraço só em importação', () => {
    assert.deepEqual(purchaseFlowFor({ isImport: false, needsLI: false }), ['RASCUNHO', 'COTACAO', 'APROVACAO', 'EMITIDO', 'EMBARQUE', 'RECEBIDO', 'INSPECAO']);
    assert.deepEqual(purchaseFlowFor({ isImport: true, needsLI: true }), ['RASCUNHO', 'COTACAO', 'APROVACAO', 'EMITIDO', 'LI', 'EMBARQUE', 'DESEMBARACO', 'RECEBIDO', 'INSPECAO']);
    assert.deepEqual(purchaseFlowFor({ isImport: true, needsLI: false }), ['RASCUNHO', 'COTACAO', 'APROVACAO', 'EMITIDO', 'EMBARQUE', 'DESEMBARACO', 'RECEBIDO', 'INSPECAO']);
    assert.equal(nextPurchaseStage('EMITIDO', { isImport: false, needsLI: true }), 'EMBARQUE');
    assert.equal(nextPurchaseStage('INSPECAO', { isImport: false, needsLI: false }), 'CONCLUIDO');
  });

  it('nenhum prazo inventado: SLA de todas as etapas a definir (R-22)', () => {
    assert.ok(Object.values(PURCHASE_STAGE_SLA_DAYS).every((v) => v === null));
    const wf = draft().workflow;
    assert.equal(purchaseDelay(wf, null, '2027-06-01T00:00:00.000Z').late, false);
  });

  it('agente cria rascunho; compra nacional ignora needsLI', () => {
    const c = draft({ isImport: false, needsLI: true });
    assert.equal(c.workflow.stage, 'RASCUNHO');
    assert.equal(c.workflow.createdByKind, 'AGENTE');
    assert.equal(c.workflow.needsLI, false);
    assert.ok(!c.tasks.some((t) => t.stage === 'LI' || t.stage === 'DESEMBARACO'));
    assert.equal(c.events[0].type, 'WORKFLOW_CREATED');
  });

  it('itens exigem motivo e origem do número', () => {
    assert.equal(code(() => buildPurchaseDraft({ title: 'x', items: [{ sku: 'A', qty: 1, reason: 'r' }] }, HUMANO)), 'ITEMS_INVALID');
    assert.equal(code(() => buildPurchaseDraft({ title: 'x', items: [{ sku: 'A', qty: 0, reason: 'r', source: 's' }] }, HUMANO)), 'ITEMS_INVALID');
    assert.equal(code(() => buildPurchaseDraft({ title: '' }, HUMANO)), 'TITLE_REQUIRED');
  });
});

describe('workflow de compra — regras duras', () => {
  it('agente não muda etapa nem edita fora do Rascunho', () => {
    const wf = draft().workflow;
    assert.equal(code(() => movePurchaseStage(wf, 'COTACAO', undefined, AGENTE, { tasks: [], licenses: [] })), 'HUMAN_REQUIRED');
    const cot = advance(wf, 'COTACAO');
    assert.equal(code(() => updatePurchaseFields(cot, { title: 'novo' }, AGENTE)), 'HUMAN_REQUIRED');
    assert.equal(code(() => updatePurchaseFields(wf, { title: 'novo' }, AGENTE)), 'OK');
  });

  it('portões: sem item não sai do rascunho; sem cotação escolhida não vai para aprovação', () => {
    const empty = buildPurchaseDraft({ title: 'vazio' }, HUMANO, { now: T0, idGen: ids }).workflow;
    assert.equal(code(() => advance(empty, 'COTACAO')), 'STAGE_BLOCKED');
    const cot = advance(draft().workflow, 'COTACAO');
    assert.equal(code(() => advance(cot, 'APROVACAO')), 'STAGE_BLOCKED');
    const withQuote = updatePurchaseFields(cot, { quotes: [{ supplier: 'F', total: 10, currency: 'BRL' }] }, HUMANO).workflow;
    assert.equal(code(() => advance(withQuote, 'APROVACAO')), 'STAGE_BLOCKED'); // nenhuma escolhida
  });

  it('não pula etapa e não vai para etapa fora do fluxo', () => {
    const wf = draft().workflow;
    assert.equal(code(() => advance(wf, 'APROVACAO')), 'SKIP_NOT_ALLOWED');
    assert.equal(code(() => advance(wf, 'LI')), 'STAGE_NOT_IN_FLOW');
    assert.equal(code(() => advance(wf, 'XYZ')), 'STAGE_INVALID');
  });

  it('aprovação: só humano na lista de aprovadores, com texto, e só na etapa Aprovação', () => {
    const wf = toApproval();
    assert.equal(code(() => recordPurchaseApproval(wf, { text: 'ok' }, AGENTE, APPROVERS)), 'HUMAN_REQUIRED');
    assert.equal(code(() => recordPurchaseApproval(wf, { text: 'ok' }, HUMANO, APPROVERS)), 'APPROVER_ONLY');
    assert.equal(code(() => recordPurchaseApproval(wf, { text: 'ok' }, APROVADOR, [])), 'APPROVER_NOT_CONFIGURED');
    assert.equal(code(() => recordPurchaseApproval(wf, { text: ' ' }, APROVADOR, APPROVERS)), 'APPROVAL_TEXT_REQUIRED');
    assert.equal(code(() => advance(wf, 'EMITIDO')), 'STAGE_BLOCKED');
    const ap = recordPurchaseApproval(wf, { text: 'Pode comprar (texto de teste)' }, APROVADOR, APPROVERS, { now: T0, idGen: ids });
    assert.equal(ap.workflow.approval!.text, 'Pode comprar (texto de teste)');
    assert.equal(ap.workflow.approval!.supplier, 'Fornecedor Teste');
    assert.ok(approvalIsValid(ap.workflow));
    assert.equal(advance(ap.workflow, 'EMITIDO').stage, 'EMITIDO');
    const early = advance(draft().workflow, 'COTACAO');
    assert.equal(code(() => recordPurchaseApproval(early, { text: 'ok' }, APROVADOR, APPROVERS)), 'STAGE_INVALID');
  });

  it('itens e cotações travam depois da aprovação; voltar para Cotação descarta a aprovação', () => {
    const wf = recordPurchaseApproval(toApproval(), { text: 'ok teste' }, APROVADOR, APPROVERS, { now: T0, idGen: ids }).workflow;
    assert.equal(code(() => updatePurchaseFields(wf, { quotes: [] }, HUMANO)), 'ITEMS_LOCKED');
    assert.equal(code(() => movePurchaseStage(wf, 'COTACAO', '', HUMANO, { tasks: [], licenses: [] })), 'REASON_REQUIRED');
    const back = movePurchaseStage(wf, 'COTACAO', 'fornecedor mudou o preço', HUMANO, { tasks: [], licenses: [], now: T0, idGen: ids });
    assert.equal(back.workflow.approval, null);
    assert.ok(back.events.some((e) => e.type === 'APPROVAL_CLEARED'));
  });

  it('importação com LI: embarque só com LI deferida e válida; desembaraço exige DI', () => {
    let wf = recordPurchaseApproval(toApproval(true), { text: 'ok teste' }, APROVADOR, APPROVERS, { now: T0, idGen: ids }).workflow;
    wf = advance(wf, 'EMITIDO');
    assert.equal(code(() => advance(wf, 'LI')), 'STAGE_BLOCKED'); // falta nº do pedido
    wf = updatePurchaseFields(wf, { supplierOrderNumber: 'PED-TESTE-1' }, HUMANO).workflow;
    wf = advance(wf, 'LI');
    assert.equal(code(() => advance(wf, 'EMBARQUE')), 'STAGE_BLOCKED');
    let li = buildImportLicense({ liNumber: 'LI-TESTE-0001', agency: 'Órgão teste' }, 'Operador', { workflowId: wf.id, now: T0, idGen: ids });
    li = updateImportLicense(li, { status: 'REGISTRADA' });
    li = updateImportLicense(li, { status: 'DEFERIDA', validUntil: '2026-12-01' }); // vencida em T0
    assert.equal(code(() => advance(wf, 'EMBARQUE', [li])), 'STAGE_BLOCKED');
    li = { ...li, validUntil: '2027-01-31' };
    wf = advance(wf, 'EMBARQUE', [li]);
    wf = updatePurchaseFields(wf, { shipment: { tracking: 'AWB-TESTE' } }, HUMANO).workflow;
    wf = advance(wf, 'DESEMBARACO');
    assert.equal(code(() => advance(wf, 'RECEBIDO')), 'STAGE_BLOCKED');
    wf = updatePurchaseFields(wf, { diNumber: 'DI-TESTE' }, HUMANO).workflow;
    wf = advance(wf, 'RECEBIDO');
    assert.equal(wf.stage, 'RECEBIDO');
  });

  it('pendências exige descrição e volta para a etapa de origem; cancelado exige motivo', () => {
    const wf = advance(draft().workflow, 'COTACAO');
    assert.equal(code(() => movePurchaseStage(wf, 'PENDENCIAS', '', HUMANO, { tasks: [], licenses: [] })), 'REASON_REQUIRED');
    const pend = movePurchaseStage(wf, 'PENDENCIAS', 'aguardando fornecedor', HUMANO, { tasks: [], licenses: [], now: T0, idGen: ids }).workflow;
    assert.equal(pend.resumeStage, 'COTACAO');
    assert.equal(code(() => advance(pend, 'RASCUNHO')), 'TRANSITION_NOT_ALLOWED');
    assert.equal(advance(pend, 'COTACAO').stage, 'COTACAO');
    assert.equal(code(() => movePurchaseStage(wf, 'CANCELADO', '', HUMANO, { tasks: [], licenses: [] })), 'REASON_REQUIRED');
    const canc = movePurchaseStage(wf, 'CANCELADO', 'não precisa mais', HUMANO, { tasks: [], licenses: [], now: T0, idGen: ids }).workflow;
    assert.ok(canc.closedAt);
    assert.equal(code(() => advance(canc, 'COTACAO')), 'WORKFLOW_CLOSED');
  });

  it('concluir só após inspeção e com todas as tarefas; tarefa da aprovação só fecha com aprovação', () => {
    const c = draft();
    const apTask = c.tasks.find((t) => t.key === 'aprovacao-marcello')!;
    assert.equal(code(() => setPurchaseTaskDone(c.workflow, c.tasks, apTask.id, true, HUMANO)), 'APPROVAL_REQUIRED');
    assert.equal(code(() => setPurchaseTaskDone(c.workflow, c.tasks, apTask.id, true, AGENTE)), 'HUMAN_REQUIRED');
    const insp = { ...c.workflow, stage: 'INSPECAO' as const };
    assert.equal(code(() => movePurchaseStage(insp, 'CONCLUIDO', undefined, HUMANO, { tasks: c.tasks, licenses: [] })), 'TASKS_PENDING');
    // CISO 10/12: lista de tarefas vazia nunca conclui (fail-closed).
    assert.equal(code(() => movePurchaseStage(insp, 'CONCLUIDO', undefined, HUMANO, { tasks: [], licenses: [] })), 'TASKS_PENDING');
    const done = c.tasks.map((t) => ({ ...t, done: true }));
    assert.equal(movePurchaseStage(insp, 'CONCLUIDO', undefined, HUMANO, { tasks: done, licenses: [] }).workflow.stage, 'CONCLUIDO');
    assert.equal(code(() => movePurchaseStage(c.workflow, 'CONCLUIDO', undefined, HUMANO, { tasks: done, licenses: [] })), 'TRANSITION_NOT_ALLOWED');
  });
});

describe('LI — status e alertas', () => {
  it('transições válidas e nº obrigatório depois de registrada', () => {
    const li = buildImportLicense({}, 'Op', { workflowId: null, now: T0, idGen: ids });
    assert.equal(li.status, 'A_REGISTRAR');
    assert.equal(code(() => updateImportLicense(li, { status: 'REGISTRADA' })), 'LI_NUMBER_REQUIRED');
    assert.equal(code(() => updateImportLicense(li, { status: 'DEFERIDA' })), 'LI_TRANSITION_NOT_ALLOWED');
    const reg = updateImportLicense(li, { status: 'REGISTRADA', liNumber: 'LI-TESTE-2' });
    assert.equal(code(() => updateImportLicense(reg, { status: 'DEFERIDA' })), 'LI_VALIDITY_REQUIRED');
  });

  it('alerta 30/15/7 dias e vencida', () => {
    const base = { ...buildImportLicense({ liNumber: 'X' }, 'Op', { workflowId: null, now: T0, idGen: ids }), status: 'DEFERIDA' as const };
    assert.equal(importLicenseAlert({ ...base, validUntil: '2027-03-01' }, '2026-12-09'), null);
    assert.equal(importLicenseAlert({ ...base, validUntil: '2027-01-05' }, '2026-12-09')!.level, 'D30');
    assert.equal(importLicenseAlert({ ...base, validUntil: '2026-12-20' }, '2026-12-09')!.level, 'D15');
    assert.equal(importLicenseAlert({ ...base, validUntil: '2026-12-12' }, '2026-12-09')!.level, 'D7');
    assert.equal(importLicenseAlert({ ...base, validUntil: '2026-12-01' }, '2026-12-09')!.level, 'VENCIDA');
  });
});

describe('ficha por unidade — status e campos técnicos', () => {
  const newUnit = () => buildNewUnit({ sku: 'WS-C3850-48U-S', family: 'SWITCH', originType: 'COMPRA' }, 'Bancada Teste', { now: T0, idGen: ids }).unit;

  it('nasce RECEBIDO com trilha; devolução exige contrato', () => {
    const { unit, log } = buildNewUnit({ sku: 'X', family: 'SWITCH', originType: 'IMPORTACAO' }, 'Op', { now: T0, idGen: ids });
    assert.equal(unit.status, 'RECEBIDO');
    assert.equal(log.to, 'RECEBIDO');
    assert.equal(code(() => buildNewUnit({ sku: 'X', family: 'SWITCH', originType: 'DEVOLUCAO_CLIENTE' }, 'Op')), 'CONTRACT_REQUIRED');
  });

  it('serial, PID, versão e licença não são editáveis à mão (criação e edição)', () => {
    assert.equal(code(() => buildNewUnit({ sku: 'X', family: 'SWITCH', originType: 'COMPRA', serialNumber: 'TST2101A0AA' }, 'Op')), 'FIELD_READ_ONLY');
    const u = newUnit();
    for (const k of ['serialNumber', 'pid', 'osVersion', 'iosVersion', 'licenseLevel', 'technical']) {
      assert.equal(code(() => updateUnitFields(u, { [k]: 'x' })), 'FIELD_READ_ONLY', k);
    }
    assert.equal(updateUnitFields(u, { location: 'Prateleira teste', conditionGrade: 'A' }).location, 'Prateleira teste');
  });

  it('máquina de estados: ciclo completo e transições proibidas', () => {
    assert.deepEqual(INV_UNIT_TRANSITIONS.BAIXADO, []);
    let u = newUnit();
    assert.equal(code(() => moveUnitStatus(u, 'PRONTO', '', 'Op')), 'TRANSITION_NOT_ALLOWED');
    assert.equal(code(() => moveUnitStatus(u, 'LOCADO', '', 'Op')), 'TRANSITION_NOT_ALLOWED');
    u = moveUnitStatus(u, 'EM_INSPECAO', '', 'Op').unit;
    u = moveUnitStatus(u, 'EM_TESTE', '', 'Op').unit;
    assert.equal(code(() => moveUnitStatus(u, 'PRONTO', '', 'Op', { readiness: { ok: false, missing: ['x'] } })), 'UNIT_NOT_READY');
    assert.equal(code(() => moveUnitStatus(u, 'PRONTO', '', 'Op')), 'UNIT_NOT_READY');
    u = moveUnitStatus(u, 'PRONTO', '', 'Op', { readiness: { ok: true, missing: [] } }).unit;
    u = moveUnitStatus(u, 'LOCADO', '', 'Op').unit;
    assert.equal(code(() => moveUnitStatus(u, 'RECEBIDO', '', 'Op')), 'REASON_REQUIRED');
    const back = moveUnitStatus(u, 'RECEBIDO', 'devolução do contrato teste', 'Op', { now: T0, idGen: ids });
    assert.equal(back.unit.status, 'RECEBIDO');
    assert.equal(back.log.from, 'LOCADO');
    assert.equal(code(() => moveUnitStatus(back.unit, 'BAIXADO', '', 'Op')), 'REASON_REQUIRED');
  });

  it('fatos do parser preenchem a ficha; divergência vira alerta sem sobrescrever', () => {
    const u = newUnit();
    const inv = parseCiscoOutput('SHOW_INVENTORY', 'NAME: "Switch 1", DESCR: "x"\nPID: WS-C3850-48U-S , VID: V07 , SN: TST2101A0AA\n');
    const a = applyParsedFactsToUnit(u, inv, 'att-1', T0);
    assert.equal(a.unit.technical.serialNumber, 'TST2101A0AA');
    assert.equal(a.unit.technical.sourceAttachmentIds.serialNumber, 'att-1');
    assert.deepEqual(a.alerts, []);
    const other = parseCiscoOutput('SHOW_INVENTORY', 'NAME: "Switch 1", DESCR: "x"\nPID: WS-C3850-24P-L , VID: V01 , SN: TST2101B0BB\n');
    const b = applyParsedFactsToUnit(a.unit, other, 'att-2', T0);
    assert.equal(b.unit.technical.serialNumber, 'TST2101A0AA');
    assert.equal(b.unit.technical.pid, 'WS-C3850-48U-S');
    assert.equal(b.alerts.length, 2);
    const ver = parseCiscoOutput('SHOW_VERSION', 'Cisco IOS XE Software, Version 16.12.04\nLicense Level: ipservices\n');
    const c = applyParsedFactsToUnit(a.unit, ver, 'att-3', T0);
    assert.equal(c.unit.technical.osVersion, '16.12.04');
    assert.equal(c.unit.technical.osFamily, 'IOS-XE');
    assert.equal(c.unit.technical.licenseLevel, 'ipservices');
  });

  it('PID diferente do SKU cadastrado gera alerta', () => {
    const u = buildNewUnit({ sku: 'WS-C3850-24P-L', family: 'SWITCH', originType: 'COMPRA' }, 'Op', { now: T0, idGen: ids }).unit;
    const inv = parseCiscoOutput('SHOW_INVENTORY', 'NAME: "Switch 1", DESCR: "x"\nPID: WS-C3850-48U-S , VID: V07 , SN: TST2101A0AA\n');
    const r = applyParsedFactsToUnit(u, inv, 'att-1', T0);
    assert.ok(r.alerts.some((x) => /cadastrada como WS-C3850-24P-L/.test(x)));
    assert.equal(unitReadiness(r.unit, { inspectionApproved: true, parsedKinds: ['SHOW_INVENTORY', 'SHOW_VERSION', 'SHOW_LICENSE'] }).ok, false);
  });
});

describe('storage R2 e aprovadores (config por env, sem segredos)', () => {
  it('sem envs: desligado e sem vazar valores', () => {
    const r = resolveEstoqueR2Config({});
    assert.equal(r.config, null);
    assert.equal(r.view.configured, false);
    assert.equal(r.view.missing.length, 4);
  });

  it('com envs sintéticas válidas: endpoint derivado; a view não carrega chaves', () => {
    const env = {
      ESTOQUE_R2_ACCOUNT_ID: '0'.repeat(32),
      ESTOQUE_R2_BUCKET: 'bucket-teste',
      ESTOQUE_R2_ACCESS_KEY_ID: 'chave-teste-sintetica',
      ESTOQUE_R2_SECRET_ACCESS_KEY: 'segredo-teste-sintetico',
      ESTOQUE_R2_SIGNED_URL_TTL_SECONDS: '9999',
    };
    const r = resolveEstoqueR2Config(env);
    assert.equal(r.view.configured, true);
    assert.equal(r.config!.endpoint, `https://${'0'.repeat(32)}.r2.cloudflarestorage.com`);
    assert.equal(r.view.signedUrlTtlSeconds, 600);
    assert.ok(!JSON.stringify(r.view).includes('teste-sintetic'));
  });

  it('valida upload e monta chave sem nome original', () => {
    assert.deepEqual(validateBinaryUpload({ kind: 'PHOTO_PAINT', mime: 'image/jpeg', sizeBytes: 1000 }), { ok: true, ext: 'jpg' });
    assert.equal(validateBinaryUpload({ kind: 'PHOTO_PAINT', mime: 'application/pdf', sizeBytes: 1000 }).ok, false);
    assert.equal(validateBinaryUpload({ kind: 'CMD_SHOW_VERSION', mime: 'image/png', sizeBytes: 1000 }).ok, false);
    assert.equal(validateBinaryUpload({ kind: 'PHOTO_RACK', mime: 'image/png', sizeBytes: 11 * 1024 * 1024 }).ok, false);
    assert.equal(validateBinaryUpload({ kind: 'PHOTO_RACK', mime: 'image/gif', sizeBytes: 10 }).ok, false);
    assert.equal(buildAttachmentObjectKey({ now: T0, unitId: 'unit-../x', kind: 'PHOTO_RACK', uuid: 'abc', ext: 'jpg' }), 'inventario/2026/unit-x/photo_rack/abc.jpg');
  });

  it('aprovadores vêm só da env (lista vazia = ninguém aprova)', () => {
    assert.deepEqual(resolveApproverUserIds({}), []);
    assert.deepEqual(resolveApproverUserIds({ ESTOQUE_PURCHASE_APPROVER_USER_IDS: ' usr-a , usr-b,;drop ' }), ['usr-a', 'usr-b']);
  });
});

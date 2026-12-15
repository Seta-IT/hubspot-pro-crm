import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { ErpCommercialProposal } from '../src/db/types';
import { gcIdOf, persistProposalGcExportMarker } from '../src/db/proposal-store';
import { postOrPutGestaoClickOrcamento } from '../src/modules/erp/gestaoclick-orcamento-write';
import {
  GC_EXPORT_EMITTER,
  buildGcOrcamentoPayload,
  avisosPagamentoDoPayload,
  validarValoresGc,
  gcHojeSaoPaulo,
  GC_EXPORT_FORMA_BOLETO,
  flushProposalGcExportQueue,
  gcExportBackoffMs,
  mapProposalStatusToGcSituacao,
  mergeImportedGcProposals,
  planInitialGcExport,
  proposalCameFromGestaoClick,
  reprocessProposalGcExports,
  applyGcExportPreview,
  assertGcApiHttps,
  assessGcNumeroConflict,
  buildGcExportPreview,
  createGcExportLookupCache,
  acquireGcExportLock,
  decideGcOrcamentoWrite,
  GcReadIndeterminate,
  openExclusiveNoFollow,
  parseGcExportCliArgs,
  readTrustedProofs,
  readTrustedPending,
  gcProofKey,
  stripStiHubRefs,
  hasExactStiHubRef,
  resolveListedOrcamentoHits,
  sealGcExportResult,
  resolveGcClienteForProposal,
  resolveGcItemForExport,
  resolveGcItemsForProposal,
  runProposalGcExport,
  runProposalGcExportCli,
  sanitizeGcExportMessage,
  writeGcExportResultFile,
  type GcExportDirectory,
  setProposalGcExportAutoFlush,
  type ProposalGcExportStore,
} from '../src/modules/erp/proposal-gc-export';
import { buildProposalCopyDraft } from '../src/app/lib/proposal-copy';
import { createInMemoryRepository } from './helpers/legacy-proposal-fixtures';

// Estes testes cobrem o fluxo ATIVO; a chave mestra fica ligada só neste processo de teste.
process.env.GC_PROPOSAL_EXPORT_ENABLED = '1';

const SECRET = 'nota-interna-nao-vai-na-observacao-publica';

function proposal(partial: Partial<ErpCommercialProposal> & { id: string }): ErpCommercialProposal {
  return {
    id: partial.id,
    code: partial.code || '4745',
    title: partial.title || 'Proposta 4745',
    companyId: partial.companyId ?? 'comp-gc-55',
    companyName: partial.companyName || 'Cliente Exemplo LTDA',
    companyCnpj: partial.companyCnpj || '00.000.000/0001-91',
    contactId: null,
    contactName: partial.contactName || 'Ana',
    careOf: partial.careOf || 'Ana',
    dealId: null,
    sellerName: partial.sellerName || 'Marcelo Mira',
    status: partial.status || 'RASCUNHO',
    contractMonths: partial.contractMonths ?? 12,
    paymentCondition: partial.paymentCondition || '28 dias',
    proposalDate: partial.proposalDate || '2026-12-10',
    validUntil: partial.validUntil || '2026-12-20',
    deliveryLeadTime: partial.deliveryLeadTime || '10 dias',
    deliveryForecast: partial.deliveryForecast || '2026-12-18',
    introductionText: partial.introductionText || 'Introdução comercial',
    commercialNotes: partial.commercialNotes || 'Observação ao cliente',
    technicalClauses: partial.technicalClauses || 'Cláusula técnica',
    internalNotes: partial.internalNotes ?? SECRET,
    shippingCost: partial.shippingCost ?? 80,
    discountAmount: partial.discountAmount ?? 15,
    discountPercentGlobal: partial.discountPercentGlobal ?? 2,
    items: partial.items || [
      {
        id: 'it-1',
        sku: '101',
        description: 'Switch',
        itemType: 'PRODUCT',
        fiscalNature: 'VENDA_EQUIPAMENTO',
        ncmOrServiceCode: '8517.62.59',
        lineDetails: 'porta 24',
        quantity: 2,
        unitPrice: 100,
        discountPercent: 10,
        discountAmount: 5,
        unit: 'UN',
        isRecurring: false,
        totalMonthly: 175,
      },
      {
        id: 'it-2',
        sku: 'srv-9',
        description: 'Instalação',
        itemType: 'SERVICE',
        fiscalNature: 'SERVICO_TECNICO_TI_TELECOM',
        ncmOrServiceCode: '01.07',
        details: 'no térreo',
        quantity: 1,
        unitPrice: 200,
        discountPercent: 0,
        unit: 'SV',
        isRecurring: false,
        totalMonthly: 200,
      },
    ],
    installments: partial.installments || [
      { number: 1, dueDate: '2026-12-28', amount: 227.5, paymentMethod: 'Boleto' },
      { number: 2, dueDate: '2027-01-27', amount: 227.5, paymentMethod: 'Boleto', notes: 'segunda' },
    ],
    monthlyRecurringTotal: partial.monthlyRecurringTotal ?? 0,
    budgetType: partial.budgetType,
    setupFee: partial.setupFee,
    oneTimeSetupTotal: 375,
    totalContractValue: 455,
    createdAt: partial.createdAt || '2026-12-10T12:00:00.000Z',
    updatedAt: partial.updatedAt || '2026-12-10T12:00:00.000Z',
    createdByServiceAccount: partial.createdByServiceAccount,
    gestaoClickOrcamentoId: partial.gestaoClickOrcamentoId,
    gestaoClickExport: partial.gestaoClickExport,
    gcSource: partial.gcSource,
  };
}

test('mapeamento STI-hub → orçamento GC, com nota interna só em observacoes_interna', () => {
  const payload = buildGcOrcamentoPayload(
    proposal({ id: 'prop-sti-4745', status: 'RASCUNHO', createdByServiceAccount: true }),
    {
      clienteId: '55',
      catalog: [{ id: 'cat-1', gestaoClickId: '900', gestaoClickCode: 'srv-9' }],
    }
  );
  assert.equal(payload.cliente_id, '55');
  assert.equal(payload.nome_cliente, 'Cliente Exemplo LTDA');
  assert.equal(payload.nome_vendedor, 'Marcelo Mira');
  assert.equal(payload.nome_situacao, 'Em aberto');
  assert.equal(payload.validade, '10 dias');
  assert.equal(payload.previsao_entrega, '2026-12-18');
  assert.equal(payload.data, '2026-12-10');
  assert.equal(payload.valor_frete, 80);
  assert.equal(payload.desconto_valor, 15);
  assert.equal(payload.desconto_porcentagem, 2);
  // As parcelas do fixture somam 455, mas o total do orçamento é 432,50: cai para à vista sem parcelas, com aviso.
  assert.equal(payload.numero_parcelas, 0);
  assert.equal(payload.intervalo_dias, undefined);
  assert.equal(payload.condicao_pagamento, 'a_vista');
  assert.deepEqual(payload.pagamentos, []);
  assert.match(avisosPagamentoDoPayload(payload).join(' '), /soma_parcelas_diferente_do_total/);
  const coerente = buildGcOrcamentoPayload(
    proposal({
      id: 'prop-sti-4745b',
      status: 'RASCUNHO',
      installments: [
        { number: 1, dueDate: '2026-12-28', amount: 216.25, paymentMethod: 'Boleto' },
        { number: 2, dueDate: '2027-01-27', amount: 216.25, paymentMethod: 'Boleto' },
      ],
    }),
    { clienteId: '55' }
  );
  assert.equal(coerente.numero_parcelas, 2);
  assert.equal(coerente.intervalo_dias, 30);
  assert.equal(coerente.condicao_pagamento, 'parcelado');
  assert.deepEqual(avisosPagamentoDoPayload(coerente), []);
  assert.equal(payload.loja_id, GC_EXPORT_EMITTER.lojaId);
  assert.equal(payload.nome_loja, 'Matriz');
  assert.equal(GC_EXPORT_EMITTER.cnpj, '09.449.088/0001-06');
  assert.match(String(payload.observacoes_interna), /\[STI-hub ref: prop-sti-4745\]/);
  assert.equal(String(payload.observacoes_interna).includes(SECRET), true);
  assert.equal(payload.introducao, 'Introdução comercial');
  assert.match(String(payload.observacoes), /Observação ao cliente/);
  assert.match(String(payload.observacoes), /Cláusula técnica/);
  assert.equal(String(payload.observacoes).includes(SECRET), false);
  assert.equal(String(payload.introducao).includes(SECRET), false);
  const produtos = payload.produtos as Array<{ produto: Record<string, unknown> }>;
  const servicos = payload.servicos as Array<{ servico: Record<string, unknown> }>;
  assert.equal(produtos[0].produto.produto_id, undefined);
  assert.equal(produtos[0].produto.detalhes, 'porta 24');
  assert.equal(produtos[0].produto.nome_produto, 'Switch');
  assert.equal(servicos[0].servico.servico_id, undefined);
  assert.equal(servicos[0].servico.detalhes, 'no térreo');
  assert.equal(JSON.stringify(payload).includes('dealId'), false);
  assert.equal(mapProposalStatusToGcSituacao('CONCRETIZADA'), 'Concretizado');
  assert.equal(mapProposalStatusToGcSituacao('RECUSADA'), 'Cancelado');
  assert.equal(mapProposalStatusToGcSituacao('ENVIADA'), 'Em andamento');
});

test('não reexporta origem GC e a importação casa pelo id do GC', () => {
  const imported = proposal({ id: 'prop-gc-4740', gcSource: { id: '4740' } });
  const exported = proposal({ id: 'prop-sti-1', gestaoClickOrcamentoId: '4746' });
  assert.equal(proposalCameFromGestaoClick(imported), true);
  assert.equal(proposalCameFromGestaoClick(exported), false);
  assert.equal(gcIdOf(exported), '4746');
  assert.equal(gcIdOf(imported), '4740');
  const incoming = proposal({ id: 'prop-gc-4746' });
  const added = mergeImportedGcProposals([exported, imported], [incoming, proposal({ id: 'prop-gc-9999' })]);
  assert.deepEqual(added.map((p) => p.id), ['prop-gc-9999']);
  const plan = planInitialGcExport([
    imported,
    exported,
    proposal({ id: 'prop-sti-2', code: '4747', createdByServiceAccount: true, internalNotes: '' }),
    proposal({ id: 'prop-sti-3', gestaoClickOrcamentoId: '4746' }),
  ]);
  assert.deepEqual(plan.exportable.map((p) => p.id), ['prop-sti-1', 'prop-sti-2']);
  assert.equal(plan.exportable[0].action, 'UPDATE');
  assert.equal(plan.exportable[1].action, 'CREATE');
  assert.ok(plan.skipped.some((s) => s.id === 'prop-gc-4740'));
  assert.ok(plan.skipped.some((s) => s.reason.includes('já visto')));
});

test('criar e salvar enfileira, grava o id e o segundo envio é PUT; falha não derruba o save', async () => {
  setProposalGcExportAutoFlush(false);
  const repo = createInMemoryRepository();
  const created = repo.createProposal({
    title: 'Rascunho do assistente',
    companyName: 'Cliente Novo',
    companyId: 'comp-gc-77',
    status: 'RASCUNHO',
    createdByServiceAccount: true,
    internalNotes: SECRET,
    sellerName: 'Evelyn',
    items: [],
  } as never);
  assert.equal(created.createdByServiceAccount, true);
  assert.equal(created.status, 'RASCUNHO');
  assert.equal(created.gestaoClickExport?.status, 'PENDING');
  assert.equal(created.gestaoClickExport?.origin, 'STI_HUB');

  const calls: Array<{ method: string; path: string }> = [];
  const store: ProposalGcExportStore = {
    getProposal: (id) => repo.listProposals().find((p) => p.id === id) || null,
    listProposals: () => repo.listProposals(),
    lookupsFor: () => ({ clienteId: '77', catalog: [] }),
    recordProposalGcExport: (id, state, orcamentoId) => repo.recordProposalGcExport(id, state, orcamentoId),
  };
  const transport = async (req: { method: 'POST' | 'PUT'; path: string; body: Record<string, unknown> }) => {
    calls.push({ method: req.method, path: req.path });
    assert.match(String(req.body.observacoes_interna), new RegExp(`^${SECRET}\\n\\[STI-hub ref: ${created.id}\\]$`));
    assert.equal(String(req.body.observacoes || '').includes('STI-hub ref'), false);
    assert.equal(String(req.body.observacoes || '').includes(SECRET), false);
    if (req.method === 'POST') return { ok: true, status: 201, id: '88001', message: 'criado' };
    return { ok: true, status: 200, id: '88001', message: 'atualizado' };
  };
  const first = await runProposalGcExport(store, created.id, { transport, force: true });
  assert.equal(first.action, 'SYNCED');
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].path, '/orcamentos');
  const saved = repo.listProposals().find((p) => p.id === created.id)!;
  assert.equal(saved.gestaoClickOrcamentoId, '88001');
  assert.equal(saved.gestaoClickExport?.status, 'SYNCED');
  assert.match(saved.gestaoClickExport?.log.at(-1)?.message || '', /88001/);

  repo.updateProposal(created.id, { title: 'Rascunho revisado', internalNotes: SECRET });
  const second = await runProposalGcExport(store, created.id, { transport, force: true });
  assert.equal(second.action, 'SYNCED');
  assert.equal(calls[1].method, 'PUT');
  assert.equal(calls[1].path, '/orcamentos/88001');
  assert.equal(repo.listProposals().filter((p) => p.gestaoClickOrcamentoId === '88001').length, 1);

  const thrown = repo.createProposal({ title: 'Nao pode falhar', companyName: 'Outra', items: [] } as never);
  const boom = await runProposalGcExport(store, thrown.id, {
    force: true,
    transport: async () => {
      throw new Error('access-token=segredo-super-longo-de-teste');
    },
  });
  assert.equal(boom.action, 'FAILED');
  assert.equal(repo.listProposals().some((p) => p.id === thrown.id), true);
  const failed = repo.listProposals().find((p) => p.id === thrown.id)!;
  assert.equal(failed.gestaoClickExport?.status, 'FAILED');
  assert.equal(JSON.stringify(failed.gestaoClickExport).includes('segredo'), false);
  assert.ok(failed.gestaoClickExport?.nextRetryAt);
  assert.equal(gcExportBackoffMs(1), 5_000);

  const early = await runProposalGcExport(store, thrown.id, {
    transport: async () => {
      throw new Error('nao deveria');
    },
    now: new Date(Date.parse(failed.gestaoClickExport!.nextRetryAt!) - 1000),
  });
  assert.equal(early.action, 'WAIT');
  const retryStore: ProposalGcExportStore = {
    ...store,
    listProposals: () => repo.listProposals().filter((p) => p.id === thrown.id),
  };
  const again = await reprocessProposalGcExports(retryStore, {
    force: true,
    transport: async () => ({ ok: true, status: 201, id: '88002', message: 'ok' }),
  });
  assert.ok(again.some((r) => r.action === 'SYNCED'));
  assert.equal(sanitizeGcExportMessage('secret-access-token=abc123'), 'secret-access-token=[redacted]');
});

test('proposta vinda do GC não entra na fila e o cliente não troca o id', () => {
  const repo = createInMemoryRepository();
  const gc = repo.listProposals().find((p) => String(p.id).startsWith('prop-gc-'));
  assert.ok(gc);
  const updated = repo.updateProposal(gc!.id, { title: 'Editada', gestaoClickOrcamentoId: 'hack', internalNotes: 'sigilo' } as never)!;
  assert.equal(updated.gestaoClickExport?.status, 'SKIPPED');
  assert.equal(updated.gestaoClickExport?.origin, 'GESTAOCLICK');
  assert.notEqual(updated.gestaoClickOrcamentoId, 'hack');
  const copy = buildProposalCopyDraft(updated, { nextCode: '5000', newId: 'prop-copia' });
  assert.equal(copy.gestaoClickOrcamentoId, undefined);
  assert.equal((copy as unknown as { gcSource?: unknown }).gcSource, undefined);
  assert.equal(copy.gestaoClickExport, undefined);
});

test('dry-run não chama transporte nem a rede', async () => {
  let fetchCalls = 0;
  const original = globalThis.fetch;
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
  try {
    const blocked = await postOrPutGestaoClickOrcamento({ method: 'POST', path: '/orcamentos', body: { a: 1 } });
    assert.equal(blocked.ok, false);
    assert.equal(fetchCalls, 0);
    const repo = createInMemoryRepository();
    const created = repo.createProposal({ title: 'Dry', companyName: 'C', items: [] } as never);
    const store: ProposalGcExportStore = {
      getProposal: (id) => repo.listProposals().find((p) => p.id === id) || null,
      listProposals: () => repo.listProposals(),
      lookupsFor: () => ({}),
      recordProposalGcExport: () => {
        throw new Error('dry-run não grava');
      },
    };
    const dry = await runProposalGcExport(store, created.id, {
      dryRun: true,
      force: true,
      transport: async () => {
        throw new Error('dry-run não envia');
      },
    });
    assert.equal(dry.action, 'DRY_RUN');
    assert.equal(dry.payload?.nome_loja, 'Matriz');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-export-'));
    const file = path.join(dir, 'propostas.json');
    fs.writeFileSync(file, JSON.stringify([proposal({ id: 'prop-file-1', code: '4745' }), proposal({ id: 'prop-gc-1' })]));
    const code = await runProposalGcExportCli(['--dry-run', '--file', file]);
    assert.equal(code, 0);
    assert.equal(fetchCalls, 0);
    await flushProposalGcExportQueue();
  } finally {
    globalThis.fetch = original;
    setProposalGcExportAutoFlush(null);
  }
});

test('marcador na tabela só atualiza o JSON da exportação', async () => {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const db = {
    query: async (sql: string, params?: unknown[]) => {
      calls.push({ sql, params: params || [] });
      return { rows: [] };
    },
  };
  await persistProposalGcExportMarker(db, proposal({
    id: 'prop-sti-4745',
    gestaoClickOrcamentoId: '88001',
    gestaoClickExport: {
      origin: 'STI_HUB',
      status: 'SYNCED',
      orcamentoId: '88001',
      attempts: 0,
      log: [{ at: '2026-12-10T12:00:00.000Z', ok: true, action: 'CREATE', message: 'ok' }],
    },
  }));
  assert.match(calls[0].sql, /UPDATE erp_proposals/);
  assert.match(calls[0].sql, /gestaoClickOrcamentoId/);
  assert.equal(calls[0].params[0], 'prop-sti-4745');
  assert.equal(calls[0].params[1], '88001');
  assert.equal(calls[0].sql.includes('DELETE'), false);
});

function directoryFrom(seed: {
  clientes?: Array<{ id: string; nome: string; cnpjDigits?: string }>;
  orcamentos?: Array<{ id: string; codigo: string; clienteId: string | null }>;
  counts?: { getCliente: number; cnpj: number; nome: number; orcamento: number };
}): GcExportDirectory {
  const counts = seed.counts || { getCliente: 0, cnpj: 0, nome: 0, orcamento: 0 };
  seed.counts = counts;
  const clientes = seed.clientes || [];
  return {
    async getCliente(id) {
      counts.getCliente += 1;
      return clientes.find((cliente) => cliente.id === id) ? { id, nome: clientes.find((cliente) => cliente.id === id)!.nome, cnpjDigits: clientes.find((cliente) => cliente.id === id)!.cnpjDigits || '' } : null;
    },
    async findClientesByCnpj(digits) {
      counts.cnpj += 1;
      return clientes.filter((cliente) => cliente.cnpjDigits === digits).map((cliente) => ({ id: cliente.id, nome: cliente.nome, cnpjDigits: cliente.cnpjDigits || '' }));
    },
    async findClientesByNome() {
      counts.nome += 1;
      return clientes.map((cliente) => ({ id: cliente.id, nome: cliente.nome, cnpjDigits: cliente.cnpjDigits || '' }));
    },
    async findOrcamentoByCodigo(codigo) {
      counts.orcamento += 1;
      const found = (seed.orcamentos || []).find((orcamento) => orcamento.codigo === codigo);
      return found ? { id: found.id, codigo: found.codigo, clienteId: found.clienteId } : null;
    },
    async findOrcamentoByCodigoECliente(codigo, clienteId) {
      const found = (seed.orcamentos || []).find((orcamento) => orcamento.codigo === codigo && orcamento.clienteId === clienteId);
      return found ? { id: found.id, codigo: found.codigo, clienteId: found.clienteId } : null;
    },
    async findOrcamentosDaProposta() {
      return [];
    },
    async getOrcamento(id) {
      const found = (seed.orcamentos || []).find((orcamento) => orcamento.id === id);
      return found ? { id: found.id, codigo: found.codigo, clienteId: found.clienteId } : null;
    },
    getProduto: async () => null,
    getServico: async () => null,
    findProdutosByCodigo: async () => [],
    findServicosByCodigo: async () => [],
    findProdutosByCodigoBarra: async () => [],
    findProdutosByNome: async () => [],
    findServicosByNome: async () => [],
  };
}

test('resolvedor de cliente_id: comp-gc confirmado, CNPJ, nome exato, cache e não encontrado', async () => {
  const counts = { getCliente: 0, cnpj: 0, nome: 0, orcamento: 0 };
  const directory = createGcExportLookupCache(directoryFrom({
    counts,
    clientes: [
      { id: '55', nome: 'Cliente Exemplo LTDA', cnpjDigits: '00000000000191' },
      { id: '70', nome: 'Outra Empresa', cnpjDigits: '11222333000181' },
    ],
  }));
  const byCompany = await resolveGcClienteForProposal({ companyId: 'comp-gc-55', companyName: 'Ignorado', companyCnpj: '' }, null, directory);
  assert.deepEqual(byCompany, { clienteId: '55', metodo: 'comp-gc', motivo: null });
  await resolveGcClienteForProposal({ companyId: 'comp-gc-55', companyName: 'Ignorado' }, null, directory);
  assert.equal(counts.getCliente, 1, 'o GET /clientes/55 entra no cache da execução');

  const byCnpj = await resolveGcClienteForProposal(
    { companyId: 'comp-local', companyName: 'Nome diferente', companyCnpj: '11.222.333/0001-81' },
    null,
    directory
  );
  assert.deepEqual(byCnpj, { clienteId: '70', metodo: 'cnpj', motivo: null });
  await resolveGcClienteForProposal({ companyId: null, companyName: 'x', companyCnpj: '11222333000181' }, null, directory);
  assert.equal(counts.cnpj, 1);

  const nomeAntes = counts.nome;
  const unconfirmed = await resolveGcClienteForProposal(
    { companyId: 'comp-gc-999', companyName: 'Cliente Exemplo Ltda', companyCnpj: '' },
    null,
    directory
  );
  assert.equal(unconfirmed.motivo, 'cliente_nao_encontrado');
  assert.equal(counts.nome, nomeAntes, 'comp-gc não confirmado não cai no nome');
  const cnpjDiferente = await resolveGcClienteForProposal(
    { companyId: null, companyName: 'Cliente Exemplo Ltda', companyCnpj: '99.999.999/0001-99' },
    null,
    directory
  );
  assert.equal(cnpjDiferente.motivo, 'cliente_nao_encontrado');
  const byName = await resolveGcClienteForProposal(
    { companyId: null, companyName: 'Cliente Exemplo Ltda', companyCnpj: '' },
    { name: 'Cliente Exemplo LTDA', cnpj: '' },
    directory
  );
  assert.deepEqual(byName, { clienteId: '55', metodo: 'nome', motivo: null });
  const byCompanyRecord = await resolveGcClienteForProposal(
    { companyId: 'comp-local', companyName: 'Nome da proposta', companyCnpj: '' },
    { name: 'Nome da proposta', cnpj: '11.222.333/0001-81' },
    directory
  );
  assert.equal(byCompanyRecord.clienteId, '70');
  assert.equal(byCompanyRecord.metodo, 'cnpj');
  const partial = await resolveGcClienteForProposal({ companyId: null, companyName: 'Cliente Exemplo', companyCnpj: '' }, null, directory);
  assert.equal(partial.motivo, 'cliente_nao_encontrado');
  const missing = await resolveGcClienteForProposal({ companyId: null, companyName: 'Ninguém', companyCnpj: '99.999.999/0001-99' }, null, directory);
  assert.equal(missing.motivo, 'cliente_nao_encontrado');
  assert.equal(missing.clienteId, null);
});

test('conflito de número: outro cliente não força o código e o de/para fica no gestaoClickExport', async () => {
  const directory = directoryFrom({
    clientes: [{ id: '55', nome: 'Cliente Exemplo LTDA', cnpjDigits: '00000000000191' }],
    orcamentos: [{ id: 'gc-old', codigo: '4745', clienteId: '99' }],
  });
  const conflict = await assessGcNumeroConflict('4745', '55', null, directory);
  assert.deepEqual(conflict, { conflito: true, existingId: null });
  const same = await assessGcNumeroConflict('4745', '99', null, directory);
  assert.deepEqual(same, { conflito: false, existingId: 'gc-old' });

  const payload = buildGcOrcamentoPayload(proposal({ id: 'prop-sti-4745', code: '4745' }), { clienteId: '55', omitCodigo: true });
  assert.equal(payload.codigo, undefined);
  assert.equal(payload.cliente_id, '55');
  assert.equal(payload.loja_id, '118887');
  assert.equal(String(payload.observacoes_interna).includes(SECRET), true);
  assert.equal(String(payload.observacoes).includes(SECRET), false);

  const rows = await buildGcExportPreview([proposal({ id: 'prop-sti-4745', code: '4745', companyId: 'comp-gc-55' })], directory);
  assert.equal(rows[0].conflitoNumero, true);
  assert.equal(rows[0].acao, 'CREATE');
  assert.equal(rows[0].clienteId, '55');
  assert.equal(rows[0].metodo, 'comp-gc');
  assert.equal(rows[0].pulada, false);

  const sent: Array<Record<string, unknown>> = [];
  const results = await applyGcExportPreview(rows, [proposal({ id: 'prop-sti-4745', code: '4745', companyId: 'comp-gc-55' })], {
    transport: async (req) => {
      sent.push(req.body);
      return { ok: true, status: 201, id: '88010', codigo: '4750', message: 'criado' };
    },
  });
  assert.equal(results[0].action, 'SYNCED');
  assert.equal(sent[0].codigo, undefined);
  assert.equal(sent[0].cliente_id, '55');
  assert.deepEqual(results[0].state?.codeMap, {
    stiCode: '4745',
    gcCode: '4750',
    gcId: '88010',
    conflitoNumero: true,
  });
});

test('--exclude pula os códigos e o dry-run mostra cliente, método e motivo', async () => {
  const directory = directoryFrom({
    clientes: [{ id: '55', nome: 'Cliente Exemplo LTDA', cnpjDigits: '00000000000191' }],
  });
  const list = [
    proposal({ id: 'p-4726', code: '4726', companyId: 'comp-gc-55' }),
    proposal({ id: 'p-4745', code: '4745', companyId: 'comp-gc-55' }),
    proposal({ id: 'p-gc', code: '4700', companyId: 'comp-gc-55' }),
  ];
  list[2].id = 'prop-gc-4700';
  const rows = await buildGcExportPreview(list, directory, { exclude: new Set(['4726', '4730', '4732', '4720']) });
  const excluded = rows.find((row) => row.code === '4726');
  assert.equal(excluded?.pulada, true);
  assert.equal(excluded?.motivo, 'exclude');
  assert.equal(excluded?.acao, 'SKIP');
  const kept = rows.find((row) => row.code === '4745');
  assert.equal(kept?.pulada, false);
  assert.equal(kept?.clienteId, '55');
  assert.equal(kept?.metodo, 'comp-gc');
  assert.equal(kept?.conflitoNumero, false);
  assert.equal(rows.find((row) => row.id === 'prop-gc-4700')?.motivo, 'origem GestãoClick');

  const only = await buildGcExportPreview(list, directory, { only: new Set(['4745']) });
  assert.equal(only.find((row) => row.code === '4726')?.motivo, 'fora de --only');
  assert.equal(only.find((row) => row.code === '4745')?.pulada, false);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-export-exclude-'));
  const file = path.join(dir, 'propostas.json');
  fs.writeFileSync(file, JSON.stringify(list));
  let fetchCalls = 0;
  const original = globalThis.fetch;
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
  try {
    const code = await runProposalGcExportCli(['--dry-run', '--file', file, '--exclude', '4726,4730,4732,4720'], { directory });
    assert.equal(code, 0);
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = original;
  }
});

test('produto e serviço: id confirmado, código, nome e item sem vínculo', async () => {
  const counts = { produto: 0, servico: 0, codigo: 0 };
  const raw: GcExportDirectory = {
    ...directoryFrom({ clientes: [{ id: '55', nome: 'Cliente Exemplo LTDA', cnpjDigits: '00000000000191' }] }),
    async getProduto(id) {
      counts.produto += 1;
      return id === '900' ? { id: '900', nome: 'Switch', codigo: 'SW-1', codigoBarra: '7891234567895' } : null;
    },
    async getServico(id) {
      counts.servico += 1;
      return id === '44' ? { id: '44', nome: 'Instalação', codigo: 'INST', codigoBarra: '' } : null;
    },
    async findProdutosByCodigo(codigo) {
      counts.codigo += 1;
      return codigo === 'SW-2' ? [{ id: '901', nome: 'Switch 2', codigo: 'SW-2', codigoBarra: '' }] : [];
    },
    async findProdutosByCodigoBarra(codigo) {
      return codigo === '7891234567895' ? [{ id: '902', nome: 'Leitor', codigo: 'LEI', codigoBarra: '7891234567895' }] : [];
    },
    async findProdutosByNome(nome) {
      return nome === 'Patch cord' ? [{ id: '903', nome: 'Patch cord', codigo: 'PC', codigoBarra: '' }] : [];
    },
    async findServicosByNome() {
      return [{ id: '45', nome: 'Visita técnica', codigo: 'VIS', codigoBarra: '' }];
    },
  };
  const directory = createGcExportLookupCache(raw);
  const byId = await resolveGcItemForExport(
    { id: 'it-sw', sku: 'SW-1', description: 'Switch', itemType: 'PRODUCT', fiscalNature: 'VENDA_EQUIPAMENTO', ncmOrServiceCode: '', quantity: 1, unitPrice: 10, discountPercent: 0, isRecurring: false, totalMonthly: 10 },
    [{ id: 'cat-1', gestaoClickId: '900', gestaoClickCode: 'SW-1' }],
    directory
  );
  assert.equal(byId.gcId, '900');
  assert.equal(byId.metodo, 'id');
  await resolveGcItemForExport(
    { id: 'it-sw-2', sku: 'SW-1', description: 'Switch', itemType: 'PRODUCT', fiscalNature: 'VENDA_EQUIPAMENTO', ncmOrServiceCode: '', quantity: 1, unitPrice: 10, discountPercent: 0, isRecurring: false, totalMonthly: 10 },
    [{ id: 'cat-1', gestaoClickId: '900', gestaoClickCode: 'SW-1' }],
    directory
  );
  assert.equal(counts.produto, 1, 'o GET do produto entra no cache');

  const byCode = await resolveGcItemForExport(
    { id: 'it-code', sku: 'SW-2', description: 'Outro', itemType: 'PRODUCT', fiscalNature: 'VENDA_EQUIPAMENTO', ncmOrServiceCode: '', quantity: 1, unitPrice: 10, discountPercent: 0, isRecurring: false, totalMonthly: 10 },
    [{ id: 'cat-2', gestaoClickId: '777', gestaoClickCode: 'SW-2' }],
    directory
  );
  assert.equal(byCode.metodo, 'codigo');
  assert.equal(byCode.gcId, '901');
  assert.notEqual(byCode.gcId, '777');

  const byBarcode = await resolveGcItemForExport(
    { id: 'it-bar', sku: 'SEM-CODIGO', description: 'Leitor', itemType: 'PRODUCT', fiscalNature: 'VENDA_EQUIPAMENTO', ncmOrServiceCode: '', quantity: 1, unitPrice: 10, discountPercent: 0, isRecurring: false, totalMonthly: 10 },
    [{ id: 'cat-3', gestaoClickCode: 'SEM-CODIGO', barcodeEan: '7891234567895' }],
    directory
  );
  assert.equal(byBarcode.metodo, 'codigo_barra');
  assert.equal(byBarcode.gcId, '902');

  const byName = await resolveGcItemForExport(
    { id: 'it-nome', sku: 'nao-existe', description: 'Visita Técnica', itemType: 'SERVICE', fiscalNature: 'SERVICO_TECNICO_TI_TELECOM', ncmOrServiceCode: '', quantity: 1, unitPrice: 10, discountPercent: 0, isRecurring: false, totalMonthly: 10 },
    [],
    directory
  );
  assert.equal(byName.metodo, 'nome');
  assert.equal(byName.gcId, '45');
  assert.equal(byName.tipo, 'servico');

  const missing = await resolveGcItemForExport(
    { id: 'it-miss', sku: '101', description: 'Sem cadastro', itemType: 'PRODUCT', fiscalNature: 'VENDA_EQUIPAMENTO', ncmOrServiceCode: '', quantity: 1, unitPrice: 10, discountPercent: 0, isRecurring: false, totalMonthly: 10 },
    [],
    directory
  );
  assert.equal(missing.motivo, 'item_sem_vinculo');
  assert.equal(missing.gcId, null);

  const payload = buildGcOrcamentoPayload(proposal({ id: 'prop-itens', companyId: 'comp-gc-55' }), {
    clienteId: '55',
    itemLinks: [{ itemId: 'it-1', gcId: null }, { itemId: 'it-2', gcId: '44' }],
  });
  const produtos = payload.produtos as Array<{ produto: Record<string, unknown> }>;
  const servicos = payload.servicos as Array<{ servico: Record<string, unknown> }>;
  assert.equal(produtos[0].produto.produto_id, undefined);
  assert.equal(produtos[0].produto.nome_produto, 'Switch');
  assert.equal(servicos[0].servico.servico_id, '44');

  const preview = await buildGcExportPreview(
    [proposal({ id: 'prop-itens', code: '4748', companyId: 'comp-gc-55' })],
    directory
  );
  assert.ok(preview[0].itens.some((item) => item.motivo === 'item_sem_vinculo' || item.gcId));
  const links = await resolveGcItemsForProposal(proposal({ id: 'prop-itens' }), [], directory);
  assert.ok(links.length >= 1);
});

test('rodar de novo não duplica: PUT só com prova da carga anterior', async () => {
  const created: Array<{ id: string; codigo: string; clienteId: string }> = [];
  const calls: string[] = [];
  const base = directoryFrom({
    clientes: [{ id: '55', nome: 'Cliente Exemplo LTDA', cnpjDigits: '00000000000191' }],
  });
  const directory: GcExportDirectory = {
    ...base,
    async findOrcamentoByCodigoECliente(codigo, clienteId) {
      const found = created.find((orcamento) => orcamento.codigo === codigo && orcamento.clienteId === clienteId);
      return found ? { id: found.id, codigo: found.codigo, clienteId: found.clienteId } : null;
    },
    async getOrcamento(id) {
      const found = created.find((orcamento) => orcamento.id === id);
      return found ? { id: found.id, codigo: found.codigo, clienteId: found.clienteId } : null;
    },
  };
  const source = proposal({ id: 'prop-rerun', code: '4749', companyId: 'comp-gc-55' });
  const rows = await buildGcExportPreview([source], directory);
  assert.equal(rows[0].acao, 'CREATE');
  const first = await applyGcExportPreview(rows, [source], {
    directory,
    proofs: [],
    transport: async (req) => {
      calls.push(req.method);
      assert.equal(req.method, 'POST');
      created.push({ id: '88100', codigo: '4749', clienteId: '55' });
      return { ok: true, status: 201, id: '88100', codigo: '4749', message: 'criado' };
    },
  });
  assert.equal(first[0].action, 'SYNCED');
  const proved = { proposalId: 'prop-rerun', stiCode: '4749', gcId: '88100', clienteId: '55' };
  const second = await applyGcExportPreview(rows, [{ ...source, gestaoClickOrcamentoId: 'do-arquivo' }], {
    directory,
    proofs: [proved],
    transport: async (req) => {
      calls.push(`${req.method} ${req.path}`);
      assert.equal(req.method, 'PUT');
      assert.equal(req.path, '/orcamentos/88100');
      return { ok: true, status: 200, id: '88100', codigo: '4749', message: 'atualizado' };
    },
  });
  assert.equal(second[0].action, 'SYNCED');
  assert.deepEqual(calls, ['POST', 'PUT /orcamentos/88100']);
  const hijack = decideGcOrcamentoWrite({
    provedGcId: null,
    inputOrcamentoId: 'do-arquivo',
    clienteId: '55',
    stiCode: '4749',
    conflitoNumero: false,
    codigoConflito: null,
    proposalId: 'prop-rerun',
    byCodigoCliente: { status: 'ok', value: { id: 'do-arquivo', codigo: '4749', clienteId: '55' } },
    verifiedProof: { status: 'ok', value: { id: 'do-arquivo', codigo: '4749', clienteId: '55' } },
    porReferencia: { status: 'ok', value: [] },
  });
  assert.equal(hijack.action, 'SKIP');
  assert.equal(hijack.motivo, 'orcamento_ja_existe');
});

test('falha de leitura é indeterminada e não vira ausência', async () => {
  const base = directoryFrom({ clientes: [] });
  const directory: GcExportDirectory = {
    ...base,
    async getCliente() {
      throw new GcReadIndeterminate('HTTP 429');
    },
  };
  const rows = await buildGcExportPreview(
    [proposal({ id: 'prop-429', code: '4751', companyId: 'comp-gc-55' })],
    directory
  );
  assert.equal(rows[0].motivo, 'leitura_indeterminada');
  assert.equal(rows[0].pulada, true);
  let called = 0;
  const applied = await applyGcExportPreview(rows, [proposal({ id: 'prop-429', code: '4751', companyId: 'comp-gc-55' })], {
    directory,
    transport: async () => {
      called += 1;
      return { ok: true, status: 201, id: '1', message: 'nao' };
    },
  });
  assert.equal(applied[0].action, 'SKIP');
  assert.equal(called, 0);
  const decision = decideGcOrcamentoWrite({
    provedGcId: null,
    inputOrcamentoId: null,
    clienteId: '55',
    stiCode: '4751',
    conflitoNumero: false,
    codigoConflito: null,
    proposalId: 'prop-429',
    byCodigoCliente: { status: 'indeterminate', value: null },
    verifiedProof: { status: 'ok', value: null },
    porReferencia: { status: 'ok', value: [] },
  });
  assert.equal(decision.motivo, 'leitura_indeterminada');
  assert.throws(() => assertGcApiHttps('http://api.gestaoclick.com/api'), /https/);
});

test('--only e --exclude vazios são recusados e o resultado fica com permissão 600', async () => {
  assert.equal(parseGcExportCliArgs(['--file', 'a.json', '--only']).error, '--only exige uma lista de códigos');
  assert.equal(parseGcExportCliArgs(['--file', 'a.json', '--exclude', '--apply']).error, '--exclude exige uma lista de códigos');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-export-mode-'));
  const file = path.join(dir, 'propostas.json');
  fs.writeFileSync(file, JSON.stringify([proposal({ id: 'prop-mode', code: '4752', companyId: 'comp-gc-55' })]));
  const empty = await runProposalGcExportCli(['--dry-run', '--file', file, '--only']);
  assert.equal(empty, 2);
  const code = await runProposalGcExportCli(['--dry-run', '--file', file, '--exclude', '4726'], {
    directory: directoryFrom({ clientes: [{ id: '55', nome: 'Cliente Exemplo LTDA', cnpjDigits: '00000000000191' }] }),
  });
  assert.equal(code, 0);
  const written = `${file}.gc-export-dry-run.json`;
  assert.equal(fs.statSync(written).mode & 0o777, 0o600);
  const manual = path.join(dir, 'manual.json');
  writeGcExportResultFile(manual, { ok: true });
  assert.equal(fs.statSync(manual).mode & 0o777, 0o600);
});

test('prova forjada com outro cliente não gera PUT', () => {
  const key = 'chave-de-teste';
  const forged = sealGcExportResult({
    proofs: [{ proposalId: 'prop-x', stiCode: '4749', gcId: '88010', clienteId: '55' }],
    results: [],
    propostas: [],
    pending: null,
  }, key) as { hmac?: string };
  forged.hmac = 'ab'.repeat(32);
  assert.deepEqual(readTrustedProofs(forged, key), []);
  const decision = decideGcOrcamentoWrite({
    provedGcId: '88010',
    inputOrcamentoId: null,
    clienteId: '55',
    stiCode: '4749',
    conflitoNumero: false,
    codigoConflito: null,
    proposalId: 'prop-x',
    byCodigoCliente: { status: 'ok', value: null },
    verifiedProof: { status: 'ok', value: { id: '88010', codigo: '4749', clienteId: '99' } },
    porReferencia: { status: 'ok', value: [] },
  });
  assert.notEqual(decision.action, 'PUT');
});

test('timeout depois da criação: a segunda execução acha a referência e não duplica', async () => {
  const gc: Array<{ id: string; codigo: string; clienteId: string; ref: string }> = [];
  const base = directoryFrom({ clientes: [{ id: '55', nome: 'Cliente Exemplo LTDA', cnpjDigits: '00000000000191' }] });
  const directory: GcExportDirectory = {
    ...base,
    async findOrcamentosDaProposta(query) {
      return gc
        .filter((row) => row.ref.includes(query.proposalId) && row.clienteId === query.clienteId)
        .map((row) => ({
          id: row.id,
          codigo: row.codigo,
          clienteId: row.clienteId,
          observacoesInterna: `[STI-hub ref: ${query.proposalId}]`,
        }));
    },
    async getOrcamento(id) {
      const found = gc.find((row) => row.id === id);
      return found ? { id: found.id, codigo: found.codigo, clienteId: found.clienteId } : null;
    },
  };
  const source = proposal({ id: 'prop-timeout', code: '4760', companyId: 'comp-gc-55' });
  const rows = await buildGcExportPreview([source], directory);
  const calls: string[] = [];
  let progressBeforePost = false;
  await applyGcExportPreview(rows, [source], {
    directory,
    onProgress: (snapshot) => {
      if (snapshot.pending.some((item) => item.proposalId === 'prop-timeout')) progressBeforePost = true;
    },
    transport: async () => {
      assert.equal(progressBeforePost, true);
      gc.push({ id: '88200', codigo: '4760', clienteId: '55', ref: '[STI-hub ref: prop-timeout]' });
      throw new Error('timeout');
    },
  });
  const again = await applyGcExportPreview(rows, [source], {
    directory,
    proofs: [],
    transport: async (req) => {
      calls.push(req.method);
      return { ok: true, status: 200, id: '88200', codigo: '4760', message: 'atualizado' };
    },
  });
  assert.deepEqual(calls, ['PUT']);
  assert.equal(again[0].action, 'SYNCED');
});

test('duas propostas com o mesmo código geram um POST só', async () => {
  const directory = directoryFrom({ clientes: [{ id: '55', nome: 'Cliente Exemplo LTDA', cnpjDigits: '00000000000191' }] });
  const a = proposal({ id: 'prop-a', code: '4800', companyId: 'comp-gc-55' });
  const b = proposal({ id: 'prop-b', code: '4800', companyId: 'comp-gc-55' });
  const rows = await buildGcExportPreview([a, b], directory);
  const calls: string[] = [];
  const results = await applyGcExportPreview(rows, [a, b], {
    directory,
    transport: async (req) => {
      calls.push(req.method);
      return { ok: true, status: 201, id: '88300', codigo: '4800', message: 'criado' };
    },
  });
  assert.deepEqual(calls, ['POST']);
  assert.equal(results.filter((row) => row.action === 'SYNCED').length, 1);
  assert.equal(results.some((row) => row.motivo === 'codigo_ja_enviado_nesta_execucao'), true);
});

test('falha no número durante a prévia pula só aquela proposta', async () => {
  const base = directoryFrom({ clientes: [{ id: '55', nome: 'Cliente Exemplo LTDA', cnpjDigits: '00000000000191' }] });
  const directory: GcExportDirectory = {
    ...base,
    async findOrcamentoByCodigo(codigo) {
      if (codigo === '111') throw new GcReadIndeterminate('timeout');
      return null;
    },
  };
  const rows = await buildGcExportPreview([
    proposal({ id: 'prop-111', code: '111', companyId: 'comp-gc-55' }),
    proposal({ id: 'prop-222', code: '222', companyId: 'comp-gc-55' }),
  ], directory);
  assert.equal(rows.find((row) => row.code === '111')?.motivo, 'leitura_indeterminada');
  assert.equal(rows.find((row) => row.code === '222')?.acao, 'CREATE');
});

test('cliente, data e valor iguais, sem referência válida, não gera PUT', async () => {
  const base = directoryFrom({ clientes: [{ id: '55', nome: 'Cliente Exemplo LTDA', cnpjDigits: '00000000000191' }] });
  const directory: GcExportDirectory = {
    ...base,
    async findOrcamentosDaProposta() {
      return [{
        id: 'manual-1',
        codigo: '4860',
        clienteId: '55',
        observacoesInterna: 'Orçamento digitado no GestãoClick',
      }];
    },
  };
  const source = proposal({ id: 'p4860', code: '4860', companyId: 'comp-gc-55', proposalDate: '2026-12-10' });
  const rows = await buildGcExportPreview([source], directory);
  const calls: string[] = [];
  const results = await applyGcExportPreview(rows, [source], {
    directory,
    transport: async (req) => {
      calls.push(req.method);
      return { ok: true, status: 201, id: '1', message: 'nao' };
    },
  });
  assert.deepEqual(calls, []);
  assert.equal(results[0].motivo, 'revisao_manual');
});

test('referência forjada não gera PUT', async () => {
  const base = directoryFrom({ clientes: [{ id: '55', nome: 'Cliente Exemplo LTDA', cnpjDigits: '00000000000191' }] });
  const directory: GcExportDirectory = {
    ...base,
    async findOrcamentosDaProposta() {
      return [{
        id: 'falso',
        codigo: '9999',
        clienteId: '55',
        observacoesInterna: '[STI-hub ref: p4860]',
      }];
    },
  };
  const source = proposal({ id: 'p4860', code: '4860', companyId: 'comp-gc-55' });
  const rows = await buildGcExportPreview([source], directory);
  const calls: string[] = [];
  const results = await applyGcExportPreview(rows, [source], {
    directory,
    transport: async (req) => {
      calls.push(req.method);
      return { ok: true, status: 201, id: '1', message: 'nao' };
    },
  });
  assert.deepEqual(calls, []);
  assert.notEqual(results[0].action, 'SYNCED');
  assert.equal(results[0].motivo, 'revisao_manual');
});

test('listagem sem observacoes_interna exige GET e, sem o campo, pula', async () => {
  const gets: string[] = [];
  await assert.rejects(
    () => resolveListedOrcamentoHits(
      [{ id: '77', cliente_id: '55', codigo: '4861', valor_total: 100 }],
      { proposalId: 'prop-sem-nota', valor: 100 },
      async (id) => {
        gets.push(id);
        return { id, cliente_id: '55', codigo: '4861' };
      }
    ),
    (err: unknown) => err instanceof GcReadIndeterminate
  );
  assert.deepEqual(gets, ['77']);
  const comCampo = await resolveListedOrcamentoHits(
    [{ id: '78', cliente_id: '55', codigo: '4861', valor_total: 100, observacoes_interna: '[STI-hub ref: prop-com-nota]' }],
    { proposalId: 'prop-com-nota', valor: 100 },
    async () => {
      throw new Error('GET não deveria ocorrer');
    }
  );
  assert.equal(comCampo.length, 1);
  assert.equal(comCampo[0].id, '78');
});

test('pending sem desfecho bloqueia novo POST do código até conferência', async () => {
  const key = gcProofKey('access', 'secret');
  const sealed = sealGcExportResult({
    proofs: [],
    results: [],
    propostas: [],
    pending: [{ proposalId: 'prop-pend', ref: '[STI-hub ref: prop-pend]' }],
  }, key);
  assert.equal(readTrustedPending(sealed, key)[0]?.proposalId, 'prop-pend');
  assert.deepEqual(readTrustedPending({ pending: [{ proposalId: 'prop-pend' }] }, key), []);
  const base = directoryFrom({ clientes: [{ id: '55', nome: 'Cliente Exemplo LTDA', cnpjDigits: '00000000000191' }] });
  let searched = false;
  const directory: GcExportDirectory = {
    ...base,
    async findOrcamentosDaProposta() {
      searched = true;
      return [];
    },
  };
  const source = proposal({ id: 'prop-pend', code: '4862', companyId: 'comp-gc-55' });
  const outro = proposal({ id: 'prop-outro', code: '4862', companyId: 'comp-gc-55' });
  const rows = await buildGcExportPreview([source, outro], directory);
  const calls: string[] = [];
  const results = await applyGcExportPreview(rows, [source, outro], {
    directory,
    resultadoAnterior: sealed,
    proofKey: key,
    transport: async (req) => {
      calls.push(req.method);
      return { ok: true, status: 201, id: '1', codigo: '4862', message: 'criado' };
    },
  });
  assert.equal(searched, true);
  assert.deepEqual(calls, []);
  assert.equal(results.every((row) => row.status === 'revisao_manual'), true);
  assert.equal(results.every((row) => row.motivo === 'pending_sem_desfecho'), true);
});

test('pending sem desfecho não bloqueia PUT quando a referência válida aparece', async () => {
  const key = gcProofKey('access', 'secret');
  const sealed = sealGcExportResult({
    proofs: [],
    results: [],
    propostas: [],
    pending: [{ proposalId: 'prop-pend', ref: '[STI-hub ref: prop-pend]' }],
  }, key);
  const base = directoryFrom({ clientes: [{ id: '55', nome: 'Cliente Exemplo LTDA', cnpjDigits: '00000000000191' }] });
  const directory: GcExportDirectory = {
    ...base,
    async findOrcamentosDaProposta(query) {
      return [{
        id: '88220',
        codigo: '4862',
        clienteId: query.clienteId,
        observacoesInterna: `[STI-hub ref: ${query.proposalId}]`,
      }];
    },
  };
  const source = proposal({ id: 'prop-pend', code: '4862', companyId: 'comp-gc-55' });
  const rows = await buildGcExportPreview([source], directory);
  const calls: string[] = [];
  const results = await applyGcExportPreview(rows, [source], {
    directory,
    resultadoAnterior: sealed,
    proofKey: key,
    transport: async (req) => {
      calls.push(req.method);
      return { ok: true, status: 200, id: '88220', codigo: '4862', message: 'atualizado' };
    },
  });
  assert.deepEqual(calls, ['PUT']);
  assert.equal(results[0].action, 'SYNCED');
  assert.notEqual(results[0].motivo, 'pending_sem_desfecho');
});

test('marca colada pelo usuário sai do texto antes do payload', () => {
  const payload = buildGcOrcamentoPayload(proposal({
    id: 'p4860',
    internalNotes: 'nota [STI-hub ref: p4860] interna',
    introductionText: '[STI-hub ref: p4860]',
    commercialNotes: 'comercial [STI-hub ref: outro]',
  }), { clienteId: '55' });
  assert.equal(payload.observacoes_interna, 'nota interna\n[STI-hub ref: p4860]');
  assert.equal(String(payload.introducao).includes('STI-hub ref'), false);
  assert.equal(String(payload.observacoes).includes('STI-hub ref'), false);
});

test('marca disfarçada com colchete fullwidth, espaços e caixa diferente também sai', () => {
  const fullwidth = 'nota \uFF3Bsti-hub   REF:   p4860\uFF3D interna';
  assert.equal(stripStiHubRefs(fullwidth), 'nota interna');
  assert.equal(stripStiHubRefs('antes [STI-hub  ref: outro] depois'), 'antes depois');
  assert.equal(hasExactStiHubRef('\uFF3Bsti-hub   ref:   p4860\uFF3D', 'p4860'), true);
  assert.equal(hasExactStiHubRef('texto [STI-hub ref: p4860] no meio', 'p4860'), false);
  assert.equal(hasExactStiHubRef('[sti-hub ref: P4860]', 'p4860'), false, 'id comparado sem ignorar caixa');
  assert.equal(hasExactStiHubRef('[sti-hub ref: p4860]', 'p4860'), true);
});

test('conflito de número também impede o segundo POST do mesmo código', async () => {
  const directory = directoryFrom({
    clientes: [{ id: '55', nome: 'Cliente Exemplo LTDA', cnpjDigits: '00000000000191' }],
    orcamentos: [{ id: 'old', codigo: '4810', clienteId: '99' }],
  });
  const a = proposal({ id: 'prop-c1', code: '4810', companyId: 'comp-gc-55' });
  const b = proposal({ id: 'prop-c2', code: '4810', companyId: 'comp-gc-55' });
  const rows = await buildGcExportPreview([a, b], directory);
  assert.equal(rows[0].conflitoNumero, true);
  assert.equal(rows[1].conflitoNumero, true);
  const calls: string[] = [];
  const results = await applyGcExportPreview(rows, [a, b], {
    directory,
    transport: async (req) => {
      calls.push(req.method);
      return { ok: true, status: 201, id: '88400', codigo: '4900', message: 'criado' };
    },
  });
  assert.deepEqual(calls, ['POST']);
  assert.equal(results.some((row) => row.motivo === 'codigo_ja_enviado_nesta_execucao'), true);
});

test('trava contra execução simultânea', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-lock-'));
  const lockPath = path.join(dir, 'carga.lock');
  const first = acquireGcExportLock(lockPath);
  const info = fs.readFileSync(lockPath, 'utf8');
  assert.match(info, new RegExp(String(process.pid)));
  assert.match(info, /startedAt/);
  assert.throws(() => acquireGcExportLock(lockPath), (err: NodeJS.ErrnoException) => {
    assert.equal(err.code, 'EEXIST');
    assert.match(String(err.message), /PID não existe/);
    assert.match(String(err.message), /Não há expiração automática/);
    return true;
  });
  first.release();
  const second = acquireGcExportLock(lockPath);
  second.release();
});

test('temporário não segue link simbólico', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-tmp-'));
  const secret = path.join(dir, 'secret.txt');
  fs.writeFileSync(secret, 'original');
  const link = path.join(dir, 'link.tmp');
  fs.symlinkSync(secret, link);
  assert.throws(() => openExclusiveNoFollow(link));
  assert.equal(fs.readFileSync(secret, 'utf8'), 'original');
});

test('GC: condição a_vista/parcelado, situacao_id e parcelas a partir do 1º vencimento (caso 4731)', () => {
  const p = proposal({
    id: 'prop-1795808074691-0035da',
    code: '4731',
    status: 'ENVIADA',
    contractMonths: 24,
    budgetType: 'LOCACAO',
    monthlyRecurringTotal: 45,
    paymentCondition: 'Boleto • 24 mensalidades • 1º vencimento 12/12/2026',
    billingFirstDueDate: '2026-12-12',
    shippingCost: 80,
    discountAmount: 0,
    discountPercentGlobal: 0,
    installments: [],
    internalNotes: '',
    items: [
      {
        id: 'it-4731', sku: 'STACK-T1-1M', description: 'STACK-T1-1M', itemType: 'PRODUCT',
        quantity: 1, unitPrice: 45, subtotal: 45, discountPercent: 0, discountAmount: 0, unit: 'UN',
      } as ErpCommercialProposal['items'][number],
    ],
  });
  const payload = buildGcOrcamentoPayload(p, { clienteId: '41979068' });
  assert.equal(payload.condicao_pagamento, 'parcelado');
  assert.equal(payload.situacao_id, '1406914');
  assert.equal(payload.nome_situacao, 'Em andamento');
  assert.equal(payload.forma_pagamento_id, '6321209');
  assert.equal(payload.numero_parcelas, 24);
  assert.equal(payload.data_primeira_parcela, '2026-12-12');
  const pags = payload.pagamentos as Array<{ pagamento: Record<string, unknown> }>;
  assert.equal(pags.length, 24);
  assert.equal(pags[0].pagamento.data_vencimento, '2026-12-12');
  assert.equal(pags[1].pagamento.data_vencimento, '2027-01-12');
  assert.equal(pags[0].pagamento.forma_pagamento_id, '6321209');
  const soma = pags.reduce((acc, x) => acc + Number(x.pagamento.valor), 0);
  assert.equal(Math.round(soma * 100) / 100, 45 * 24 + 80);
  assert.match(String(payload.observacoes), /Condição de pagamento: Boleto • 24 mensalidades/);
  assert.equal(String(payload.observacoes).includes('STI-hub ref'), false);
  assert.equal(payload.observacoes_interna, '[STI-hub ref: prop-1795808074691-0035da]');
});

test('GC: à vista com vencimento no texto vira uma parcela; sem data e sem recebimento vai sem parcelas (regra b)', () => {
  const a = buildGcOrcamentoPayload(
    proposal({ id: 'prop-4747', code: '4747', status: 'ENVIADA', contractMonths: 1, paymentCondition: 'À Vista (Boleto) — Vencimento 2026-12-25', installments: [] }),
    { clienteId: '55' }
  );
  assert.equal(a.condicao_pagamento, 'a_vista');
  assert.equal(a.numero_parcelas, 1);
  assert.equal((a.pagamentos as Array<{ pagamento: Record<string, unknown> }>)[0].pagamento.data_vencimento, '2026-12-25');
  const b = buildGcOrcamentoPayload(
    proposal({ id: 'prop-4705', code: '4705', status: 'ENVIADA', contractMonths: 1, paymentCondition: '30 dias — PIX ou Boleto', installments: [] }),
    { clienteId: '55', dataGravacao: '2026-12-15' }
  );
  assert.equal(b.condicao_pagamento, 'a_vista');
  assert.equal(b.numero_parcelas, 0);
  assert.deepEqual(b.pagamentos, []);
  assert.equal(b.data_primeira_parcela, undefined);
  assert.match(String(b.observacoes), /1ª parcela 30 dias após o recebimento do equipamento/);
  assert.match(avisosPagamentoDoPayload(b).join(' '), /vencimento_pendente_recebimento/);
  assert.equal(b.forma_pagamento_id, '6321209');
  const c = buildGcOrcamentoPayload(proposal({ id: 'prop-r', status: 'RASCUNHO' }), { clienteId: '55' });
  assert.equal(c.situacao_id, '1406913');
  const d = buildGcOrcamentoPayload(proposal({ id: 'prop-c', status: 'CONVERTIDA_CONTRATO' }), { clienteId: '55' });
  assert.equal(d.situacao_id, '1406915');
});

test('com --only, pendente de proposta fora da execução bloqueia outra com o mesmo código', async () => {
  const key = gcProofKey('access', 'secret');
  const sealed = sealGcExportResult({
    proofs: [],
    results: [],
    propostas: [],
    pending: [{ proposalId: 'prop-pend-fora', ref: '[STI-hub ref: prop-pend-fora]' }],
  }, key);
  const base = directoryFrom({ clientes: [{ id: '55', nome: 'Cliente Exemplo LTDA', cnpjDigits: '00000000000191' }] });
  const directory: GcExportDirectory = { ...base, async findOrcamentosDaProposta() { return []; } };
  const fora = proposal({ id: 'prop-pend-fora', code: '4863', companyId: 'comp-gc-55' });
  const dentro = proposal({ id: 'prop-dentro', code: '4863', companyId: 'comp-gc-55' });
  const rows = await buildGcExportPreview([fora, dentro], directory, { only: new Set(['4863']) });
  // Simula uma execução em que a linha da proposta pendente não está entre as linhas.
  const semFora = rows.filter((row) => row.id !== 'prop-pend-fora');
  const calls: string[] = [];
  const results = await applyGcExportPreview(semFora, [fora, dentro], {
    directory,
    resultadoAnterior: sealed,
    proofKey: key,
    transport: async (req) => {
      calls.push(req.method);
      return { ok: true, status: 201, id: '1', codigo: '4863', message: 'criado' };
    },
  });
  assert.deepEqual(calls, []);
  assert.equal(results.find((row) => row.id === 'prop-dentro')?.motivo, 'pending_sem_desfecho');
});

function proposta4731(extra: Partial<ErpCommercialProposal> = {}): ErpCommercialProposal {
  return proposal({
    id: 'prop-1795808074691-0035da',
    code: '4731',
    status: 'ENVIADA',
    contractMonths: 24,
    budgetType: 'LOCACAO',
    monthlyRecurringTotal: 45,
    paymentCondition: 'Boleto • 24 mensalidades • 1º vencimento 12/12/2026',
    billingFirstDueDate: '2026-12-12',
    shippingCost: 80,
    discountAmount: 0,
    discountPercentGlobal: 0,
    installments: [],
    internalNotes: '',
    items: [
      {
        id: 'it-4731', sku: 'STACK-T1-1M', description: 'STACK-T1-1M', itemType: 'PRODUCT',
        quantity: 1, unitPrice: 45, subtotal: 45, discountPercent: 0, discountAmount: 0, unit: 'UN',
      } as ErpCommercialProposal['items'][number],
    ],
    ...extra,
  });
}

test('CISO 1: parcelas com valor inválido ou soma diferente do total caem para à vista sem pagamentos, com aviso', () => {
  // Desconto global em locação vai para revisao_manual (não é enviado).
  const descontoMaior = buildGcOrcamentoPayload(proposta4731({ discountAmount: 525 }), { clienteId: '41979068' });
  assert.match(validarValoresGc(proposta4731({ discountAmount: 525 })).join(' '), /desconto_global_em_locacao/);
  assert.equal(JSON.stringify(descontoMaior).includes('avisos'), false, 'aviso não vai no payload');
  // Soma das parcelas diferente do total, fora de locação: cai para à vista sem pagamentos.
  const somaDiferente = buildGcOrcamentoPayload(
    proposal({
      id: 'prop-soma', code: '4871', contractMonths: 1, paymentCondition: 'Boleto',
      installments: [
        { number: 1, dueDate: '2026-12-28', amount: 1, paymentMethod: 'Boleto' },
        { number: 2, dueDate: '2027-01-27', amount: 1, paymentMethod: 'Boleto' },
      ],
    }),
    { clienteId: '55' }
  );
  assert.equal(somaDiferente.condicao_pagamento, 'a_vista');
  assert.deepEqual(somaDiferente.pagamentos, []);
  assert.equal(somaDiferente.numero_parcelas, 0);
  assert.match(avisosPagamentoDoPayload(somaDiferente).join(' '), /soma_parcelas_diferente_do_total/);
  assert.equal(JSON.stringify(descontoMaior).includes('avisos'), false, 'aviso não vai no payload');

  const duas = (a: unknown, b: unknown) =>
    buildGcOrcamentoPayload(
      proposta4731({
        installments: [
          { number: 1, dueDate: '2026-12-12', amount: a as number, paymentMethod: 'Boleto' },
          { number: 2, dueDate: '2027-01-12', amount: b as number, paymentMethod: 'Boleto' },
        ],
      }),
      { clienteId: '41979068' }
    );
  for (const ruim of [duas(-5, 130), duas(Number.NaN, 125), duas(Number.POSITIVE_INFINITY, 0), duas('60' as unknown, 65), duas(60, 60)]) {
    assert.equal(ruim.condicao_pagamento, 'a_vista');
    assert.deepEqual(ruim.pagamentos, []);
    assert.ok(avisosPagamentoDoPayload(ruim).length >= 1);
  }
  // Locação com parcelas gravadas: comparadas com o valor do contrato (45 × 24 + 80 = 1160).
  const ok = duas(580, 580);
  assert.equal(ok.condicao_pagamento, 'parcelado');
  assert.equal((ok.pagamentos as unknown[]).length, 2);
  assert.deepEqual(avisosPagamentoDoPayload(ok), []);
  const tolerancia = duas(580, 580.005);
  assert.equal((tolerancia.pagamentos as unknown[]).length, 2);
  const soUmMes = duas(62.5, 62.5);
  assert.equal(soUmMes.condicao_pagamento, 'a_vista');
  assert.match(avisosPagamentoDoPayload(soUmMes).join(' '), /soma_parcelas_diferente_do_total: soma=125.00 total=1160.00/);
});

test('CISO 1: aviso de parcelas aparece no dry-run e não impede a exportação', async () => {
  const directory = directoryFrom({ clientes: [{ id: '55', nome: 'Cliente Exemplo LTDA', cnpjDigits: '00000000000191' }] });
  // Parcelas que não somam o total, mas com valores monetários válidos: aviso, sem bloquear.
  const p = proposal({
    id: 'prop-aviso',
    code: '4870',
    companyId: 'comp-gc-55',
    installments: [
      { number: 1, dueDate: '2026-12-28', amount: 1, paymentMethod: 'Boleto' },
      { number: 2, dueDate: '2027-01-27', amount: 1, paymentMethod: 'Boleto' },
    ],
  });
  const rows = await buildGcExportPreview([p], directory);
  assert.equal(rows[0].pulada, false);
  assert.ok((rows[0].avisos || []).length >= 1);
});

test('CISO 2: gcIsoDate recusa datas inexistentes', () => {
  for (const ruim of ['2026-02-31', '31/02/2026', '2026-13-01', '2026-04-31', '2025-02-29']) {
    const payload = buildGcOrcamentoPayload(
      proposta4731({ billingFirstDueDate: undefined, paymentCondition: `Boleto • 24 mensalidades • 1º vencimento ${ruim}` }),
      { clienteId: '41979068' }
    );
    assert.deepEqual(payload.pagamentos, [], ruim);
    assert.equal(payload.data_primeira_parcela, undefined, ruim);
  }
  const bissexto = buildGcOrcamentoPayload(
    proposta4731({ billingFirstDueDate: undefined, paymentCondition: 'Boleto • 24 mensalidades • 1º vencimento 29/02/2028' }),
    { clienteId: '41979068' }
  );
  assert.equal(bissexto.data_primeira_parcela, '2028-02-29');
  const parcelaRuim = buildGcOrcamentoPayload(
    proposta4731({
      installments: [
        { number: 1, dueDate: '2026-12-12', amount: 62.5, paymentMethod: 'Boleto' },
        { number: 2, dueDate: '2027-02-31', amount: 62.5, paymentMethod: 'Boleto' },
      ],
    }),
    { clienteId: '41979068' }
  );
  assert.deepEqual(parcelaRuim.pagamentos, []);
  assert.match(avisosPagamentoDoPayload(parcelaRuim).join(' '), /vencimento_invalido/);
});

test('CISO 3: mais de 120 parcelas cai para à vista sem pagamentos, com aviso', () => {
  const acima = buildGcOrcamentoPayload(proposta4731({ contractMonths: 121 }), { clienteId: '41979068' });
  assert.equal(acima.condicao_pagamento, 'a_vista');
  assert.deepEqual(acima.pagamentos, []);
  assert.match(avisosPagamentoDoPayload(acima).join(' '), /parcelas_acima_do_teto/);
  const noTeto = buildGcOrcamentoPayload(proposta4731({ contractMonths: 120 }), { clienteId: '41979068' });
  assert.equal((noTeto.pagamentos as unknown[]).length, 120);
});

test('CISO 4: FATURAMENTO vai como Concretizado (situacao_id 1406915)', () => {
  const payload = buildGcOrcamentoPayload(proposal({ id: 'prop-fat', status: 'FATURAMENTO' }), { clienteId: '55' });
  assert.equal(payload.nome_situacao, 'Concretizado');
  assert.equal(payload.situacao_id, '1406915');
});

test('CISO 5: condição de pagamento nas observações públicas sai sem a marca STI-hub', () => {
  const payload = buildGcOrcamentoPayload(
    proposta4731({ paymentCondition: 'Boleto • 24 mensalidades [STI-hub ref: prop-outra] • 1º vencimento 12/12/2026' }),
    { clienteId: '41979068' }
  );
  assert.match(String(payload.observacoes), /Condição de pagamento: Boleto/);
  assert.equal(String(payload.observacoes).includes('STI-hub ref'), false);
});

async function linhaDryRun(p: ErpCommercialProposal) {
  const directory = directoryFrom({ clientes: [{ id: '55', nome: 'Cliente Exemplo LTDA', cnpjDigits: '00000000000191' }] });
  const rows = await buildGcExportPreview([p], directory);
  return rows[0];
}

test('CISO rev2: valores monetários inválidos vão para revisao_manual no dry-run, com motivo', async () => {
  const item = (extra: Record<string, unknown>) =>
    [{
      id: 'it-4731', sku: 'STACK-T1-1M', description: 'STACK-T1-1M', itemType: 'PRODUCT',
      quantity: 1, unitPrice: 45, subtotal: 45, discountPercent: 0, discountAmount: 0, unit: 'UN',
      ...extra,
    }] as unknown as ErpCommercialProposal['items'];
  const casos: Array<[string, ErpCommercialProposal, RegExp]> = [
    ['frete texto', proposta4731({ shippingCost: 'abc' as unknown as number }), /frete_invalido/],
    ['frete -500', proposta4731({ shippingCost: -500 }), /frete_negativo/],
    ['desconto 500 sobre bruto 125', proposta4731({ discountAmount: 500 }), /desconto_maior_que_o_bruto/],
    ['desconto percentual 150', proposta4731({ discountPercentGlobal: 150 }), /desconto_percentual_fora_de_0_a_100/],
    ['desconto -50', proposta4731({ discountAmount: -50 }), /desconto_valor_negativo/],
    ['item preço -100', proposta4731({ items: item({ unitPrice: -100, subtotal: -100 }) }), /preco_invalido|total_invalido/],
    ['subtotal texto', proposta4731({ items: item({ subtotal: 'abc' }) }), /total_invalido/],
    ['quantidade negativa', proposta4731({ items: item({ quantity: -1 }) }), /quantidade_invalida/],
    ['subtotal incoerente', proposta4731({ items: item({ subtotal: 40 }) }), /total_diferente_de_qtd_x_preco/],
    ['frete NaN', proposta4731({ shippingCost: Number.NaN }), /frete_invalido/],
  ];
  for (const [nome, p, motivo] of casos) {
    p.companyId = 'comp-gc-55';
    assert.ok(validarValoresGc(p).length >= 1, nome);
    const row = await linhaDryRun(p);
    assert.equal(row.acao, 'SKIP', nome);
    assert.equal(row.pulada, true, nome);
    assert.match(String(row.motivo), /^revisao_manual: valores_invalidos/, nome);
    assert.match(String(row.motivo), motivo, nome);
  }
  // Também sem data de vencimento.
  const semData = proposta4731({ shippingCost: -500, billingFirstDueDate: undefined, paymentCondition: 'Mensalidade via boleto bancário' });
  semData.companyId = 'comp-gc-55';
  assert.match(String((await linhaDryRun(semData)).motivo), /frete_negativo/);
  // Proposta válida da 4731 continua CREATE.
  const ok = proposta4731();
  ok.companyId = 'comp-gc-55';
  assert.deepEqual(validarValoresGc(ok), []);
  assert.equal((await linhaDryRun(ok)).acao, 'CREATE');
});

test('CISO rev2: valores monetários inválidos não são enviados no --apply e saem como revisao_manual', async () => {
  const directory = directoryFrom({ clientes: [{ id: '55', nome: 'Cliente Exemplo LTDA', cnpjDigits: '00000000000191' }] });
  const p = proposta4731({ shippingCost: -500 });
  p.companyId = 'comp-gc-55';
  // Linha antiga, de antes da validação, ainda marcada CREATE.
  const rows = (await buildGcExportPreview([proposta4731()], directory)).map((row) => ({ ...row, id: p.id }));
  assert.equal(rows[0].acao, 'CREATE');
  const calls: string[] = [];
  const results = await applyGcExportPreview(rows, [p], {
    directory,
    transport: async (req) => {
      calls.push(req.method);
      return { ok: true, status: 201, id: '1', codigo: '4731', message: 'criado' };
    },
  });
  assert.deepEqual(calls, []);
  assert.equal(results[0].action, 'SKIP');
  assert.equal(results[0].status, 'revisao_manual');
  assert.match(String(results[0].motivo), /frete_negativo/);
});

test('CISO rev2: datas inexistentes caem para à vista sem pagamentos, com aviso, mesmo no retorno antecipado', () => {
  const duas = buildGcOrcamentoPayload(
    proposta4731({
      billingFirstDueDate: undefined,
      paymentCondition: 'Boleto parcelado',
      installments: [
        { number: 1, dueDate: '2026-02-31', amount: 62.5, paymentMethod: 'Boleto' },
        { number: 2, dueDate: '2026-03-31', amount: 62.5, paymentMethod: 'Boleto' },
      ],
    }),
    { clienteId: '41979068' }
  );
  assert.equal(duas.condicao_pagamento, 'a_vista');
  assert.deepEqual(duas.pagamentos, []);
  assert.match(avisosPagamentoDoPayload(duas).join(' '), /vencimento_invalido/);

  const uma = buildGcOrcamentoPayload(
    proposta4731({
      billingFirstDueDate: undefined,
      paymentCondition: 'À vista boleto',
      contractMonths: 1,
      installments: [{ number: 1, dueDate: '31/02/2026', amount: 125, paymentMethod: 'Boleto' }],
    }),
    { clienteId: '41979068' }
  );
  assert.equal(uma.condicao_pagamento, 'a_vista');
  assert.deepEqual(uma.pagamentos, []);
  assert.match(avisosPagamentoDoPayload(uma).join(' '), /vencimento_invalido/);

  const semData = buildGcOrcamentoPayload(
    proposta4731({ billingFirstDueDate: undefined, paymentCondition: 'Mensalidade via boleto bancário' }),
    { clienteId: '41979068', dataGravacao: '2026-12-15' }
  );
  assert.match(avisosPagamentoDoPayload(semData).join(' '), /vencimento_pendente_recebimento/);
  assert.equal(semData.data_primeira_parcela, undefined);
  assert.deepEqual(semData.pagamentos, []);
});

test('Marcéllo: locação tem contractMonths parcelas iguais à mensalidade, com frete e setup na 1ª', () => {
  const p = proposta4731({ setupFee: 10 });
  const payload = buildGcOrcamentoPayload(p, { clienteId: '41979068', dataGravacao: '2026-12-15' });
  const pags = payload.pagamentos as Array<{ pagamento: Record<string, unknown> }>;
  assert.equal(payload.condicao_pagamento, 'parcelado');
  assert.equal(pags.length, 24);
  assert.equal(payload.numero_parcelas, 24);
  assert.equal(pags[0].pagamento.data_vencimento, '2026-12-12');
  assert.equal(pags[0].pagamento.valor, 45 + 80 + 10);
  assert.equal(pags[1].pagamento.valor, 45);
  assert.equal(pags[23].pagamento.valor, 45);
  assert.equal(pags[23].pagamento.data_vencimento, '2028-11-12');
  const soma = Math.round(pags.reduce((acc, x) => acc + Number(x.pagamento.valor), 0) * 100) / 100;
  assert.equal(soma, 45 * 24 + 80 + 10);
  assert.deepEqual(avisosPagamentoDoPayload(payload), []);
});

test('Regra b: sem vencimento e sem recebimento, locação vai sem parcelas e não usa a gravação + 30 dias', () => {
  const payload = buildGcOrcamentoPayload(
    proposta4731({ billingFirstDueDate: undefined, paymentCondition: 'Mensalidade via boleto bancário' }),
    { clienteId: '41979068', dataGravacao: '2026-12-15' }
  );
  assert.deepEqual(payload.pagamentos, []);
  assert.equal(payload.numero_parcelas, 0);
  assert.equal(payload.data_primeira_parcela, undefined);
  assert.equal(JSON.stringify(payload).includes('2027-01-14'), false);
  assert.match(String(payload.observacoes), /1ª parcela 30 dias após o recebimento do equipamento/);
  assert.match(avisosPagamentoDoPayload(payload).join(' '), /vencimento_pendente_recebimento/);
});

test('Regra b: sem vencimento e sem forma de pagamento inferida, vai sem parcelas e avisa', () => {
  const payload = buildGcOrcamentoPayload(
    proposal({ id: 'prop-semforma', code: '4790', status: 'ENVIADA', contractMonths: 1, paymentCondition: 'a_vista • Validade 7 dias', installments: [] }),
    { clienteId: '55', dataGravacao: '2026-12-15' }
  );
  assert.deepEqual(payload.pagamentos, []);
  assert.match(avisosPagamentoDoPayload(payload).join(' '), /forma_pagamento_nao_inferida/);
  assert.match(avisosPagamentoDoPayload(payload).join(' '), /vencimento_pendente_recebimento/);
});

test('Marcéllo: locação sem mensalidade válida cai para à vista com aviso; gcHojeSaoPaulo usa o fuso de São Paulo', () => {
  const payload = buildGcOrcamentoPayload(proposta4731({ monthlyRecurringTotal: 0 }), { clienteId: '41979068' });
  assert.equal(payload.condicao_pagamento, 'a_vista');
  assert.deepEqual(payload.pagamentos, []);
  assert.match(avisosPagamentoDoPayload(payload).join(' '), /mensalidade_invalida/);
  assert.equal(gcHojeSaoPaulo(new Date('2026-12-16T01:30:00Z')), '2026-12-15');
});

function proposta4710(extra: Partial<ErpCommercialProposal> = {}): ErpCommercialProposal {
  const prod = (id: string, q: number, unit: number) =>
    ({ id, sku: id, description: id, itemType: 'PRODUCT', quantity: q, unitPrice: unit, subtotal: q * unit, discountPercent: 0, discountAmount: 0, unit: 'UN', isRecurring: true }) as ErpCommercialProposal['items'][number];
  return proposal({
    id: 'prop-fuji-loc-20261105',
    code: '4710',
    status: 'ENVIADA',
    contractMonths: 36,
    budgetType: 'LOCACAO',
    monthlyRecurringTotal: 2720,
    paymentCondition: 'Mensalidade via boleto bancário',
    shippingCost: 0,
    setupFee: 0,
    discountAmount: 0,
    discountPercentGlobal: 0,
    installments: [],
    items: [
      prod('fg-sp', 1, 790), prod('sw-sp', 2, 190), prod('fg-cp', 1, 790), prod('sw-cp', 2, 190), prod('sw-ma', 2, 190),
      { id: 'pi-4710-install', sku: 'STPC-INST', description: 'Instalação e configuração remota', itemType: 'SERVICE', quantity: 2, unitPrice: 790, subtotal: 1580, discountPercent: 0, discountAmount: 0, unit: 'SV', isRecurring: false } as ErpCommercialProposal['items'][number],
    ],
    ...extra,
  });
}

const pagsDe = (payload: Record<string, unknown>) =>
  (payload.pagamentos as Array<{ pagamento: Record<string, unknown> }>).map((x) => x.pagamento);
const totalDoPayload = (payload: Record<string, unknown>) => {
  const soma = (rows: Array<Record<string, Record<string, unknown>>>, k: string) => rows.reduce((a, r) => a + Number(r[k].valor_total || 0), 0);
  const itens = soma(payload.produtos as never, 'produto') + soma(payload.servicos as never, 'servico');
  return Math.round((itens - Number(payload.desconto_valor || 0) - (itens * Number(payload.desconto_porcentagem || 0)) / 100 + Number(payload.valor_frete || 0)) * 100) / 100;
};

test('CISO rev3: parcela gravada sem data ou com data vazia cai para à vista com vencimento_invalido', () => {
  for (const datas of [['2026-12-10', null], [null, '2027-01-10'], ['2026-12-10', ''], ['2026-12-10', undefined]] as Array<Array<string | null | undefined>>) {
    const payload = buildGcOrcamentoPayload(
      proposal({
        id: 'prop-nula', code: '4880', contractMonths: 1, paymentCondition: 'Boleto',
        installments: datas.map((d, i) => ({ number: i + 1, dueDate: d as string, amount: 50, paymentMethod: 'Boleto' })),
      }),
      { clienteId: '55', dataGravacao: '2026-12-15' }
    );
    assert.equal(payload.condicao_pagamento, 'a_vista', JSON.stringify(datas));
    assert.deepEqual(payload.pagamentos, [], JSON.stringify(datas));
    assert.match(avisosPagamentoDoPayload(payload).join(' '), /vencimento_invalido/, JSON.stringify(datas));
    assert.doesNotMatch(avisosPagamentoDoPayload(payload).join(' '), /sem_vencimento_na_proposta|vencimento_pendente_recebimento/);
    assert.equal(JSON.stringify(payload).includes('"data_vencimento":null'), false);
  }
});

test('Marcéllo 12:42: 4710 soma o serviço avulso de R$ 1.580 na 1ª parcela; total no GC = contrato', () => {
  const base4710 = proposta4710();
  base4710.billingFirstDueDate = '2026-12-20';
  const payload = buildGcOrcamentoPayload(base4710, { clienteId: '55' });
  const pags = pagsDe(payload);
  assert.equal(pags.length, 36);
  assert.equal(pags[0].valor, 2720 + 1580);
  assert.equal(pags[1].valor, 2720);
  const soma = Math.round(pags.reduce((a, x) => a + Number(x.valor), 0) * 100) / 100;
  assert.equal(soma, 2720 * 36 + 1580);
  assert.equal(totalDoPayload(payload), soma);
  const produtos = (payload.produtos as Array<{ produto: Record<string, unknown> }>).map((x) => x.produto);
  assert.deepEqual(produtos.map((x) => x.quantidade), [1, 2, 1, 2, 2], 'quantidade dos equipamentos não muda');
  assert.deepEqual(produtos.map((x) => x.valor_total), [790 * 36, 380 * 36, 790 * 36, 380 * 36, 380 * 36]);
  const servicos = (payload.servicos as Array<{ servico: Record<string, unknown> }>).map((x) => x.servico);
  assert.equal(servicos[0].valor_total, 1580, 'serviço avulso não é multiplicado pelos meses');
});

test('Marcéllo 12:42: setup volta para a 1ª parcela da locação e entra no total do contrato', () => {
  const payload = buildGcOrcamentoPayload(proposta4731({ setupFee: 10 }), { clienteId: '41979068' });
  const pags = pagsDe(payload);
  assert.equal(pags[0].valor, 45 + 80 + 10);
  assert.equal(pags[1].valor, 45);
  const soma = Math.round(pags.reduce((a, x) => a + Number(x.valor), 0) * 100) / 100;
  assert.equal(soma, 45 * 24 + 80 + 10);
  assert.equal(totalDoPayload(payload), soma);
  assert.match(validarValoresGc(proposta4731({ setupFee: -1 })).join(' '), /setup_negativo/);
  assert.match(validarValoresGc(proposta4731({ setupFee: 'abc' as unknown as number })).join(' '), /setup_invalido/);
});

test('Regra b: com data de recebimento confiável, 1ª parcela = recebimento + 30 dias e as seguintes mensais', () => {
  const p = proposta4731({ billingFirstDueDate: undefined, paymentCondition: 'Mensalidade via boleto bancário' }) as ErpCommercialProposal & { dataRecebimentoEquipamento?: string };
  p.dataRecebimentoEquipamento = '2026-12-20';
  const payload = buildGcOrcamentoPayload(p, { clienteId: '41979068', dataGravacao: '2026-12-15' });
  const pags = pagsDe(payload);
  assert.equal(pags.length, 24);
  assert.equal(pags[0].data_vencimento, '2027-01-19');
  assert.equal(pags[1].data_vencimento, '2027-02-19');
  assert.match(avisosPagamentoDoPayload(payload).join(' '), /vencimento_pelo_recebimento/);
  assert.equal(String(payload.observacoes).includes('após o recebimento do equipamento'), false);
  const ruim = proposta4731({ billingFirstDueDate: undefined, paymentCondition: 'Mensalidade via boleto bancário' }) as ErpCommercialProposal & { dataRecebimentoEquipamento?: string };
  ruim.dataRecebimentoEquipamento = '10 dias';
  const semData = buildGcOrcamentoPayload(ruim, { clienteId: '41979068' });
  assert.deepEqual(semData.pagamentos, []);
  assert.match(avisosPagamentoDoPayload(semData).join(' '), /vencimento_pendente_recebimento/);
});

test('Vencimento explícito da proposta prevalece sobre a regra do recebimento', () => {
  const payload = buildGcOrcamentoPayload(proposta4731(), { clienteId: '41979068' });
  assert.equal(pagsDe(payload)[0].data_vencimento, '2026-12-12');
  assert.deepEqual(avisosPagamentoDoPayload(payload), []);
});

test('Locação com uma parcela gravada igual à mensalidade usa a data dela e gera o cronograma', () => {
  const payload = buildGcOrcamentoPayload(
    proposta4731({
      billingFirstDueDate: undefined,
      paymentCondition: 'Boleto',
      installments: [{ number: 1, dueDate: '2026-12-26', amount: 45, paymentMethod: 'Boleto' }],
    }),
    { clienteId: '41979068' }
  );
  const pags = pagsDe(payload);
  assert.equal(pags.length, 24);
  assert.equal(pags[0].data_vencimento, '2026-12-26');
  assert.equal(Math.round(pags.reduce((a, x) => a + Number(x.valor), 0) * 100) / 100, 45 * 24 + 80);
});

test('--forma-pagamento: override explícito por código, com validação', () => {
  const ok = parseGcExportCliArgs(['--dry-run', '--forma-pagamento', '4728=boleto,4729=boleto;4735=PIX']);
  assert.equal(ok.error, null);
  assert.equal(ok.formaPagamento.get('4728')?.id, GC_EXPORT_FORMA_BOLETO.id);
  assert.equal(ok.formaPagamento.get('4735')?.id, '6321210');
  assert.match(String(parseGcExportCliArgs(['--forma-pagamento', '4728=cartao']).error), /inválido/);
  assert.match(String(parseGcExportCliArgs(['--forma-pagamento', '4728=boleto,4728=pix']).error), /repetido/);
  assert.ok(parseGcExportCliArgs(['--forma-pagamento']).error);
  const p = proposal({ id: 'prop-4728', code: '4728', contractMonths: 1, paymentCondition: 'À vista', installments: [] });
  const payload = buildGcOrcamentoPayload(p, { clienteId: '55', formaPagamento: GC_EXPORT_FORMA_BOLETO });
  assert.equal(payload.forma_pagamento_id, '6321209');
});

test('Aviso quando a mensalidade difere da soma dos itens recorrentes', () => {
  const payload = buildGcOrcamentoPayload(proposta4731({ monthlyRecurringTotal: 50 }), { clienteId: '41979068' });
  assert.match(avisosPagamentoDoPayload(payload).join(' '), /mensalidade_diferente_dos_itens_recorrentes/);
});

test('--sem-texto-recebimento: omite a frase do recebimento e mantém o aviso de vencimento pendente', () => {
  const args = parseGcExportCliArgs(['--dry-run', '--sem-texto-recebimento', '4738,4739']);
  assert.equal(args.error, null);
  assert.deepEqual([...args.semTextoRecebimento].sort(), ['4738', '4739']);
  assert.ok(parseGcExportCliArgs(['--sem-texto-recebimento']).error);
  const licenca = proposal({
    id: 'prop-4738', code: '4738', status: 'ENVIADA', contractMonths: 1,
    paymentCondition: 'Boleto / PIX Corporativo — Vencimento dia 10', installments: [],
    commercialNotes: 'Licenças', technicalClauses: '',
  });
  const com = buildGcOrcamentoPayload(licenca, { clienteId: '55' });
  assert.match(String(com.observacoes), /1ª parcela 30 dias após o recebimento do equipamento/);
  const sem = buildGcOrcamentoPayload(licenca, { clienteId: '55', omitirTextoRecebimento: true });
  assert.deepEqual(sem.pagamentos, []);
  assert.equal(String(sem.observacoes).includes('recebimento do equipamento'), false);
  assert.match(String(sem.observacoes), /Condição de pagamento: Boleto \/ PIX Corporativo — Vencimento dia 10/);
  assert.match(avisosPagamentoDoPayload(sem).join(' '), /vencimento_pendente_recebimento/);
  assert.match(avisosPagamentoDoPayload(sem).join(' '), /texto_recebimento_omitido/);
  // Com vencimento explícito a opção não muda nada.
  const comData = buildGcOrcamentoPayload(proposta4731(), { clienteId: '41979068', omitirTextoRecebimento: true });
  assert.equal(pagsDe(comData).length, 24);
  assert.deepEqual(avisosPagamentoDoPayload(comData), []);
});

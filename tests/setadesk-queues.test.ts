import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  SETA_NOC_QUEUES,
  SETADESK_FIN_DEFAULT_QUEUE,
  queuesForPipeline,
  setaNocQueueLabel,
  sidebarQueueLabel,
  sidebarQueuesForPipeline,
  ticketEffectiveQueue,
  ticketMatchesQueue,
  ticketQueueLabel,
  visibleQueuesForPipeline,
} from '../src/app/lib/setadesk-queues';

describe('SetaDesk filas por pipeline', () => {
  it('FIN mostra so a fila financeira, nunca as filas tecnicas', () => {
    assert.deepEqual(queuesForPipeline('pl-fin'), [SETADESK_FIN_DEFAULT_QUEUE]);
    assert.deepEqual(sidebarQueuesForPipeline('pl-fin'), [SETADESK_FIN_DEFAULT_QUEUE]);
    assert.equal(sidebarQueuesForPipeline('pl-fin').some((q) => q.startsWith('NOC ')), false);
  });

  it('TEC mantem as filas tecnicas e o menu lateral so com N1/N2/N3', () => {
    const qs = queuesForPipeline('pl-tec');
    assert.ok(qs.includes(SETA_NOC_QUEUES[0]));
    assert.ok(qs.includes(SETA_NOC_QUEUES[3]));
    assert.equal(qs.includes(SETADESK_FIN_DEFAULT_QUEUE), false);
    assert.deepEqual(sidebarQueuesForPipeline('pl-tec'), [
      SETA_NOC_QUEUES[0],
      SETA_NOC_QUEUES[1],
      SETA_NOC_QUEUES[2],
    ]);
  });

  it('rotulos exibidos nao alteram o identificador gravado', () => {
    assert.equal(SETADESK_FIN_DEFAULT_QUEUE, 'Financeiro & Faturamento Telecom');
    assert.equal(setaNocQueueLabel(SETA_NOC_QUEUES[0]), 'Suporte N1 - Triagem');
    assert.equal(setaNocQueueLabel(SETADESK_FIN_DEFAULT_QUEUE), 'Financeiro - Cobrança e Faturamento');
    // 16/12: nenhum rotulo visivel de fila mostra "NOC" (o valor gravado nao muda).
    for (const q of SETA_NOC_QUEUES) assert.doesNotMatch(setaNocQueueLabel(q), /NOC/);
    assert.equal(setaNocQueueLabel(SETA_NOC_QUEUES[1]), 'Telefonia e PABX (N2)');
    assert.equal(setaNocQueueLabel(SETA_NOC_QUEUES[2]), 'Links, Internet e SD-WAN (N3)');
    assert.equal(setaNocQueueLabel(SETA_NOC_QUEUES[3]), 'Equipamentos em Locação - troca e RMA');
    // Menu lateral usa o mesmo nome do chamado.
    for (const q of SETA_NOC_QUEUES) assert.equal(sidebarQueueLabel(q), setaNocQueueLabel(q));
  });

  it('chamado FIN sem fila aparece na fila padrao; valor gravado prevalece', () => {
    const empty = { pipelineId: 'pl-fin', assignee: '', queue: null };
    assert.equal(ticketEffectiveQueue(empty), SETADESK_FIN_DEFAULT_QUEUE);
    assert.equal(ticketQueueLabel(empty), 'Financeiro - Cobrança e Faturamento');
    assert.equal(ticketMatchesQueue(empty, SETADESK_FIN_DEFAULT_QUEUE), true);

    const named = { pipelineId: 'pl-fin', assignee: 'Evelyn Ternero', queue: 'Evelyn Ternero' };
    assert.equal(ticketEffectiveQueue(named), 'Evelyn Ternero');
    assert.equal(ticketQueueLabel(named), 'Evelyn Ternero');
    assert.equal(ticketMatchesQueue(named, SETADESK_FIN_DEFAULT_QUEUE), false);
  });

  it('chamado TEC sem fila nao inventa rotulo', () => {
    const t = { pipelineId: 'pl-tec', assignee: '', queue: null };
    assert.equal(ticketEffectiveQueue(t), '');
    assert.equal(ticketQueueLabel(t), '');
  });

  it('filtro do FIN inclui a fila oficial e valores ja gravados, sem filas tecnicas', () => {
    const tickets = [
      { pipelineId: 'pl-fin', assignee: '', queue: null },
      { pipelineId: 'pl-fin', assignee: 'Evelyn Ternero', queue: 'Evelyn Ternero' },
    ];
    assert.deepEqual(visibleQueuesForPipeline('pl-fin', tickets), [
      SETADESK_FIN_DEFAULT_QUEUE,
      'Evelyn Ternero',
    ]);
  });
});

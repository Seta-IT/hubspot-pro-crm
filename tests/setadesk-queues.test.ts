import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  SETA_NOC_QUEUES,
  SETADESK_FIN_DEFAULT_QUEUE,
  SETADESK_FIN_QUEUES,
  SETADESK_TEC_QUEUES,
  canonicalQueue,
  queuesForPipeline,
  setaNocQueueLabel,
  sidebarQueueLabel,
  sidebarQueuesForPipeline,
  ticketEffectiveQueue,
  ticketMatchesQueue,
  ticketQueueLabel,
  visibleQueuesForPipeline,
} from '../src/app/lib/setadesk-queues';

describe('Desk Service filas por pipeline (17/12)', () => {
  it('filas do negocio: 3 no suporte tecnico e 4 no financeiro', () => {
    assert.deepEqual([...SETADESK_TEC_QUEUES], ['Suporte N1 - RMA', 'Suporte N2', 'Instalação e Configuração']);
    assert.deepEqual([...SETADESK_FIN_QUEUES], ['Financeiro Geral', '2ª Via de Boleto', 'Nota Fiscal', 'Faturamento']);
    assert.equal(SETADESK_FIN_DEFAULT_QUEUE, 'Financeiro Geral');
    assert.equal(SETA_NOC_QUEUES.length, 7);
  });

  it('FIN mostra so filas financeiras; TEC so filas tecnicas; menu igual ao filtro', () => {
    assert.deepEqual(queuesForPipeline('pl-fin'), [...SETADESK_FIN_QUEUES]);
    assert.deepEqual(queuesForPipeline('pl-tec'), [...SETADESK_TEC_QUEUES]);
    assert.deepEqual(queuesForPipeline(null), [...SETADESK_TEC_QUEUES, ...SETADESK_FIN_QUEUES]);
    for (const pl of ['pl-fin', 'pl-tec', null]) assert.deepEqual(sidebarQueuesForPipeline(pl), queuesForPipeline(pl));
  });

  it('chamados antigos aparecem na fila nova, sem regravar', () => {
    const map: Array<[string, string]> = [
      ['NOC N1 - Triagem & Monitoramento Zabbix', 'Suporte N1 - RMA'],
      ['Field Service - RMA & Substituição de Locação', 'Suporte N1 - RMA'],
      ['NOC N2 - Voz SIP, PABX IP & SD-WAN', 'Suporte N2'],
      ['NOC N3 - Engenharia Core & Entroncamento E1', 'Suporte N2'],
      ['Financeiro & Faturamento Telecom', 'Financeiro Geral'],
    ];
    for (const [old, now] of map) {
      assert.equal(canonicalQueue(old), now);
      assert.equal(setaNocQueueLabel(old), now);
      const t = { pipelineId: 'pl-tec', assignee: old, queue: old };
      assert.equal(ticketMatchesQueue(t, now), true);
      assert.equal(t.assignee, old);
    }
    for (const q of SETA_NOC_QUEUES) {
      assert.equal(setaNocQueueLabel(q), q);
      assert.equal(sidebarQueueLabel(q), q);
      assert.doesNotMatch(setaNocQueueLabel(q), /NOC/);
    }
  });

  it('chamado FIN sem fila cai em Financeiro Geral; valor gravado prevalece', () => {
    const empty = { pipelineId: 'pl-fin', assignee: '', queue: null };
    assert.equal(ticketEffectiveQueue(empty), 'Financeiro Geral');
    assert.equal(ticketQueueLabel(empty), 'Financeiro Geral');
    assert.equal(ticketMatchesQueue(empty, SETADESK_FIN_DEFAULT_QUEUE), true);

    const named = { pipelineId: 'pl-fin', assignee: 'Evelyn Ternero', queue: 'Evelyn Ternero' };
    assert.equal(ticketEffectiveQueue(named), 'Evelyn Ternero');
    assert.equal(ticketMatchesQueue(named, SETADESK_FIN_DEFAULT_QUEUE), false);
  });

  it('chamado TEC sem fila nao inventa rotulo', () => {
    const t = { pipelineId: 'pl-tec', assignee: '', queue: null };
    assert.equal(ticketEffectiveQueue(t), '');
    assert.equal(ticketQueueLabel(t), '');
  });

  it('filtro: filas oficiais + nomes de pessoa ja gravados; legado nao vira fila extra', () => {
    const tickets = [
      { pipelineId: 'pl-fin', assignee: '', queue: null },
      { pipelineId: 'pl-fin', assignee: 'Financeiro & Faturamento Telecom', queue: null },
      { pipelineId: 'pl-fin', assignee: 'Evelyn Ternero', queue: 'Evelyn Ternero' },
    ];
    assert.deepEqual(visibleQueuesForPipeline('pl-fin', tickets), [...SETADESK_FIN_QUEUES, 'Evelyn Ternero']);
  });
});

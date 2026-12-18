// Linha do tempo (contato, empresa, negócio): círculo para concluir a tarefa, como no HubSpot,
// e sem o card duplicado "Tarefa agendada [...]" que espelha a mesma tarefa.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { buildActivityTimeline, toActivityItems } from '../src/app/lib/contact-record';
import RecordActivityFeed, { requestTaskToggle } from '../src/app/components/record-page/RecordActivityFeed';

const NOW = new Date('2026-12-17T15:00:00.000Z');
const src = (...parts: string[]) => readFileSync(join(process.cwd(), ...parts), 'utf8');

const tasks = [
  { id: 'k1', title: 'FUP', notes: 'Teste de FUP', status: 'NOT_STARTED', priority: 'MEDIUM', dueDate: '2026-12-21', dueTime: '10:00', assignedTo: 'Marcelo Lopes Mira', createdAt: '2026-12-17T13:19:00.000Z' },
  { id: 'k2', title: 'Acompanhe em 4463', status: 'NOT_STARTED', dueDate: '2026-02-11', dueTime: '08:00', createdAt: '2026-02-01T10:00:00.000Z' },
  { id: 'k3', title: 'Enviar proposta', status: 'COMPLETED', dueDate: '2026-11-10', dueTime: '09:00', completedAt: '2026-11-10T12:00:00.000Z', createdAt: '2026-11-01T10:00:00.000Z' },
];
const timeline = [
  { id: 'e1', type: 'TASK', title: 'Tarefa agendada [TODO • Follow-up Comercial]: FUP', body: 'Vencimento: 2026-12-21', actor: 'Marcelo', createdAt: '2026-12-17T13:19:00.000Z', metadata: { taskId: 'k1' } },
  { id: 'e2', type: 'TASK', title: 'Tarefa concluída: Enviar proposta', body: '', actor: 'Marcelo', createdAt: '2026-11-10T12:00:00.000Z', metadata: { taskId: 'k3', status: 'COMPLETED' } },
  // Evento TASK cuja tarefa não veio (apagada ou fora da carteira): continua na linha do tempo.
  { id: 'e3', type: 'TASK', title: 'Tarefa agendada [TODO • X]: antiga', body: '', actor: 'Marcelo', createdAt: '2026-10-01T12:00:00.000Z', metadata: { taskId: 'gone' } },
  { id: 'e4', type: 'NOTE', title: 'Observação', body: '', actor: 'Marcelo', createdAt: '2026-12-01T12:00:00.000Z' },
];

describe('Linha do tempo — concluir tarefa', () => {
  const items = toActivityItems({ timeline, tasks, now: NOW });

  it('não repete a tarefa: some o evento espelho, fica o card da tarefa', () => {
    const ids = items.map((i) => i.id).sort();
    assert.deepEqual(ids, ['task:k1', 'task:k2', 'task:k3', 'tl:e3', 'tl:e4']);
  });

  it('card da tarefa leva o id e o estado concluído', () => {
    const k1 = items.find((i) => i.id === 'task:k1')!;
    const k3 = items.find((i) => i.id === 'task:k3')!;
    assert.equal(k1.taskId, 'k1');
    assert.equal(k1.done, false);
    assert.equal(k3.done, true);
    assert.equal(items.find((i) => i.id === 'tl:e3')!.taskId, undefined);
  });

  it('vencidas vão para "Vencido"', () => {
    assert.deepEqual(buildActivityTimeline(items, { now: NOW }).overdue.map((i) => i.id), ['task:k2']);
  });

  it('renderiza o círculo só nas tarefas e só com handler', () => {
    const html = renderToStaticMarkup(React.createElement(RecordActivityFeed, { items, now: NOW, testIdPrefix: 'company', onToggleTask: async () => undefined }));
    assert.equal(html.split('data-testid="company-task-check"').length - 1, 3);
    assert.ok(html.includes('aria-label="Marcar como concluída"'));
    assert.ok(html.includes('aria-label="Marcar como não concluída"'));
    assert.ok(html.includes('line-through'));
    assert.ok(!html.includes('Tarefa agendada [TODO • Follow-up Comercial]'));
    const ro = renderToStaticMarkup(React.createElement(RecordActivityFeed, { items, now: NOW, testIdPrefix: 'company' }));
    assert.ok(!ro.includes('task-check'));
  });

  it('concluir usa POST /complete; reabrir usa PATCH status NOT_STARTED', async () => {
    const calls: Array<{ url: string; method?: string; body?: string }> = [];
    const fake = (async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method, body: String(init?.body || '') });
      return new Response(JSON.stringify({ data: {} }), { status: 200 });
    }) as unknown as typeof fetch;
    assert.deepEqual(await requestTaskToggle(fake, 'k1', true), { ok: true });
    assert.deepEqual(await requestTaskToggle(fake, 'k1', false), { ok: true });
    assert.deepEqual(calls, [
      { url: '/api/tasks/k1/complete', method: 'POST', body: '{}' },
      { url: '/api/tasks/k1', method: 'PATCH', body: '{"status":"NOT_STARTED"}' },
    ]);
    const denied = (async () => new Response(JSON.stringify({ error: 'Sem permissão.' }), { status: 403 })) as unknown as typeof fetch;
    assert.deepEqual(await requestTaskToggle(denied, 'k1', true), { ok: false, error: 'Sem permissão.' });
  });

  it('empresa, contato e negócio ligam o círculo', () => {
    for (const f of ['src/app/components/company-record/CompanyRecordPage.tsx', 'src/app/components/contact-record/ContactRecordPage.tsx', 'src/app/components/DealRecordDrawer.tsx']) {
      assert.ok(src(f).includes('onToggleTask={toggleTask}'), f);
    }
  });
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createInMemoryRepository } from '../src/db/repository';
import { DataHealthService } from '../src/modules/data-health/health-service';
import {
  companyMergeBlockText,
  companyMergeCandidates,
  companyMergeKeeper,
  contactMergeCandidates,
} from '../src/app/lib/record-merge';

const erp = { id: 'comp-gc-1', name: 'LOCAR GUINDASTES', cnpj: '43.368.422/0001-27', domain: 'locar.com.br', customProperties: { gestaoClickClientId: '1' } };
const sec = { id: 'comp-hs-9', name: 'Locar', cnpj: null, domain: 'locar.com.br', customProperties: { crmBase: 'SECUNDARIA' } };
const outra = { id: 'comp-gc-2', name: 'Outra Ltda', cnpj: '11.111.111/0001-11', domain: 'outra.com.br', customProperties: { gestaoClickClientId: '2' } };

test('busca do modal de mesclar empresa: nome, domínio e CNPJ, sem a própria', () => {
  assert.deepEqual(companyMergeCandidates('comp-hs-9', [erp, sec, outra], 'locar').map((c) => c.id), ['comp-gc-1']);
  assert.deepEqual(companyMergeCandidates('x', [erp, sec, outra], '43368').map((c) => c.id), ['comp-gc-1']);
  assert.deepEqual(companyMergeCandidates('x', [erp, sec, outra], 'l'), []);
});

test('mesclar empresa: fica a do ERP mesmo abrindo pela secundária; CNPJs diferentes bloqueiam', () => {
  assert.equal(companyMergeKeeper(sec, erp).keep.id, 'comp-gc-1');
  assert.equal(companyMergeKeeper(erp, sec).keep.id, 'comp-gc-1');
  assert.ok(companyMergeBlockText(erp, outra));
  assert.equal(companyMergeBlockText(erp, sec), null);
});

test('busca do modal de mesclar contato: nome ou e-mail', () => {
  const list = [
    { id: 'a', firstName: 'Ricardo', lastName: 'Sacuda', email: 'ricardo.sacuda@locar.com.br' },
    { id: 'b', firstName: 'Ricardo', lastName: 'Sacuda', email: '' },
    { id: 'c', firstName: 'Moacir', lastName: 'Moyses', email: 'moacir@locar.com.br' },
  ];
  assert.deepEqual(contactMergeCandidates('b', list, 'sacuda').map((c) => c.id), ['a']);
  assert.deepEqual(contactMergeCandidates('b', list, 'moacir@').map((c) => c.id), ['c']);
});

test('merge de contatos grava a foto e o desfazer devolve contato, negócio e atividade', () => {
  const repo = createInMemoryRepository();
  const kept = repo.createContact({ firstName: 'Ricardo', lastName: 'Sacuda', email: 'ricardo.sacuda@locar.com.br', jobTitle: null });
  const dup = repo.createContact({ firstName: 'Ricardo', lastName: 'Sacuda', email: 'ricardo2@locar.com.br', jobTitle: 'Gerente de TI' });
  const pipeline = repo.listPipelines()[0];
  const deal = repo.createDeal({ title: 'Negócio do duplicado', value: 10, pipelineId: pipeline.id, stageId: pipeline.stages[0].id, contactId: dup.id } as never);
  const ev = repo.createTimelineEvent({ type: 'NOTE', title: 'nota', body: 'x', contactId: dup.id } as never);
  const svc = new DataHealthService();
  const res = svc.mergeRecords(repo, { entityType: 'CONTACT', primaryId: kept.id, duplicateId: dup.id, actor: { name: 'Teste', email: 't@seta.com.br' } });
  assert.ok(res.mergeId);
  assert.equal(repo.getContactById(dup.id), undefined);
  assert.equal(repo.listDeals().find((d) => d.id === deal.id)?.contactId, kept.id);
  const snaps = repo.listContactMergeSnapshots({ contactId: kept.id });
  assert.equal(snaps.length, 1);
  const undo = repo.undoContactMerge(res.mergeId!, 'Teste');
  assert.equal(undo.ok, true);
  assert.ok(repo.getContactById(dup.id));
  assert.equal(repo.getContactById(kept.id)?.jobTitle ?? null, null);
  assert.equal(repo.listDeals().find((d) => d.id === deal.id)?.contactId, dup.id);
  assert.equal(repo.getState().timelineEvents.find((e) => e.id === ev.id)?.contactId, dup.id);
  const again = repo.undoContactMerge(res.mergeId!, 'Teste');
  assert.equal(again.ok, false);
});

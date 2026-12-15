import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CrmRepository } from '../src/db/repository';
import { createInitialSeedState } from '../src/db/seed';
import { ensureHubspotMirrorPipelines } from '../src/modules/deals/hubspot-mirror-pipelines';
import { collectAssociatedContacts } from '../src/app/lib/assoc-record-card';

const MIRRORS = ['pipe-hubspot-vendas', 'pipe-hubspot-locacoes-servicos'];

describe('Funis espelho do HubSpot + contactIds', () => {
  it('seed traz os 2 funis espelho com hubspotStageId, sem mexer nos existentes', () => {
    const s = createInitialSeedState();
    const v = s.pipelines.find((p) => p.id === MIRRORS[0])!;
    const l = s.pipelines.find((p) => p.id === MIRRORS[1])!;
    assert.equal(v.name, 'Vendas');
    assert.equal(v.hubspotPipelineId, 'default');
    assert.equal(v.stages.length, 9);
    assert.equal(l.name, 'Locações Serviços');
    assert.equal(l.hubspotPipelineId, '9501279');
    assert.equal(l.stages.length, 10);
    assert.ok([...v.stages, ...l.stages].every((st) => !!st.hubspotStageId));
    assert.equal(v.stages.find((st) => st.hubspotStageId === '20072970')?.isWon, true);
    assert.equal(l.stages.find((st) => st.hubspotStageId === '55587368')?.isClosed, true);
    for (const id of ['pipe-enterprise-b2b', 'pipeline-locacao-equipamentos', 'pipeline-expansao-renovacao', 'pipeline-cotacoes-compras', 'pipeline-negocios-fechados']) {
      assert.ok(s.pipelines.some((p) => p.id === id), id);
    }
  });

  it('ensure do script é idempotente e preserva os funis existentes', () => {
    const s = createInitialSeedState();
    s.pipelines = s.pipelines.filter((p) => !MIRRORS.includes(p.id));
    const before = JSON.stringify(s.pipelines);
    assert.equal(ensureHubspotMirrorPipelines(s), true);
    assert.equal(JSON.stringify(s.pipelines.filter((p) => !MIRRORS.includes(p.id))), before);
    assert.equal(ensureHubspotMirrorPipelines(s), false);
  });

  it('hidratação e loadState NÃO injetam os funis espelho (criação só pelo script)', () => {
    const base = createInitialSeedState();
    base.pipelines = base.pipelines.filter((p) => !MIRRORS.includes(p.id));
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'funis-')), 'crm-store.json');
    fs.writeFileSync(file, JSON.stringify(base));
    const a = new CrmRepository({ persistPath: file });
    for (const id of MIRRORS) assert.ok(!a.listPipelines().some((p) => p.id === id), 'arquivo ' + id);

    const b = new CrmRepository({ persistPath: null, autoSeed: false });
    b.loadState(structuredClone(base));
    for (const id of MIRRORS) assert.ok(!b.listPipelines().some((p) => p.id === id), 'postgres ' + id);
    assert.equal(b.listPipelines().length, base.pipelines.length);
  });

  it('contactIds persiste em createDeal/updateDeal e a ficha lista todos', () => {
    const repo = new CrmRepository({ persistPath: null });
    const [c1, c2, c3] = repo.listContacts().map((c) => c.id);
    const d = repo.createDeal({ title: 'Multi contatos', value: 1000, contactIds: [c2, c1, c2] });
    assert.deepEqual(d.contactIds, [c2, c1]);
    assert.equal(d.contactId, c2);
    const u = repo.updateDeal(d.id, { contactIds: [c3] })!;
    assert.deepEqual(u.contactIds, [c2, c3]);
    const stored = repo.getDealById ? repo.getDealById(d.id) : repo.getState().deals.find((x) => x.id === d.id);
    assert.deepEqual(stored?.contactIds, [c2, c3]);
    const contacts = repo.listContacts();
    const list = collectAssociatedContacts({
      dealContact: null,
      dealContactId: c2,
      dealCompanyId: null,
      extraIds: [...(stored?.contactIds || [])],
      contacts: contacts.filter((c) => [c2, c3].includes(c.id)),
    });
    assert.deepEqual(list.map((c) => c.id).sort(), [c2, c3].sort());
  });
});

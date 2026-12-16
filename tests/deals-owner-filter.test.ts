import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  OWNER_FILTER_ALL,
  OWNER_FILTER_MINE,
  OWNER_FILTER_NONE,
  OWNER_FILTER_STORAGE_KEY,
  buildOwnerFilterOptions,
  dealHasNoOwner,
  dealMatchesOwnerFilter,
  filterDealsByOwner,
  ownerFilterLabel,
  sanitizeOwnerFilterValue,
} from '../src/app/lib/deals-owner-filter';

const users = [
  { id: 'user-marcello', name: 'Marcelo Lopes Mira', email: 'marcello@setatelecom.com.br' },
  { id: 'user-evelyn', name: 'Evelyn Ternero Seta Telecom' },
  { id: 'user-ana', name: 'Ana Souza' },
];

const deals = [
  { id: 'd1', pipelineId: 'pipe-vendas', ownerId: 'user-marcello', ownerName: 'Marcelo Lopes Mira' },
  { id: 'd2', pipelineId: 'pipe-locacao', ownerId: null, ownerName: 'Marcelo Mira' },
  { id: 'd3', pipelineId: 'pipe-vendas', ownerId: 'user-evelyn', ownerName: 'Evelyn Ternero Seta Telecom' },
  { id: 'd4', pipelineId: 'pipe-fechados', ownerId: 'user-ana', ownerName: 'Ana Souza' },
  { id: 'd5', pipelineId: 'pipe-locacao', ownerId: null, ownerName: 'Roberto Carquejo (Inativo)' },
  { id: 'd6', pipelineId: 'pipe-vendas', ownerId: null, ownerName: '' },
  { id: 'd7', pipelineId: 'pipe-fechados', ownerId: null },
  { id: 'd8', pipelineId: 'pipe-vendas', ownerId: 'user-ana', ownerName: '' },
];

const ids = (list: Array<{ id: string }>) => list.map((d) => d.id);

describe('Filtro por proprietário do negócio no Kanban', () => {
  it('Todos (padrão) mostra todos os negócios', () => {
    assert.equal(filterDealsByOwner(deals, OWNER_FILTER_ALL).length, deals.length);
    assert.equal(filterDealsByOwner(deals, '').length, deals.length);
    assert.equal(filterDealsByOwner(deals, null).length, deals.length);
  });

  it('Meus negócios usa o usuário logado (por id, e-mail ou nome)', () => {
    const me = { id: 'user-marcello', name: 'Marcelo Lopes Mira', email: 'marcello@setatelecom.com.br' };
    assert.deepEqual(ids(filterDealsByOwner(deals, OWNER_FILTER_MINE, { currentUser: me, users })), ['d1', 'd2']);
    const ana = { id: 'user-ana', name: 'Ana Souza' };
    assert.deepEqual(ids(filterDealsByOwner(deals, OWNER_FILTER_MINE, { currentUser: ana, users })), ['d4', 'd8']);
    const byEmail = [{ id: 'x', ownerId: 'ana@seta', ownerName: '' }];
    assert.equal(dealMatchesOwnerFilter(byEmail[0], OWNER_FILTER_MINE, { currentUser: { id: 'user-ana', name: 'Ana Souza', email: 'ana@seta' } }), true);
    // Sem usuário logado, "Meus negócios" não mostra nada (e não vira "todos").
    assert.equal(filterDealsByOwner(deals, OWNER_FILTER_MINE, { currentUser: null }).length, 0);
  });

  it('filtra por usuário do sistema (id:...) pelo ownerId ou pelo nome', () => {
    assert.deepEqual(ids(filterDealsByOwner(deals, 'id:user-marcello', { users })), ['d1', 'd2']);
    assert.deepEqual(ids(filterDealsByOwner(deals, 'id:user-evelyn', { users })), ['d3']);
    assert.deepEqual(ids(filterDealsByOwner(deals, 'id:user-ana', { users })), ['d4', 'd8']);
  });

  it('filtra por proprietário que só aparece nos negócios (name:...)', () => {
    assert.deepEqual(ids(filterDealsByOwner(deals, 'name:Roberto Carquejo (Inativo)', { users })), ['d5']);
    // formato antigo (só o nome) continua funcionando
    assert.deepEqual(ids(filterDealsByOwner(deals, 'Roberto Carquejo (Inativo)', { users })), ['d5']);
  });

  it('Sem proprietário pega só negócios sem ownerId e sem ownerName', () => {
    assert.deepEqual(ids(filterDealsByOwner(deals, OWNER_FILTER_NONE, { users })), ['d6', 'd7']);
    assert.equal(dealHasNoOwner({ ownerId: 'user-ana', ownerName: '' }), false);
    assert.equal(dealHasNoOwner({ ownerId: null, ownerName: '  ' }), true);
    // negócio sem dono não é mais atribuído ao Marcelo
    assert.equal(dealMatchesOwnerFilter(deals[5], 'id:user-marcello', { users }), false);
  });

  it('vale em todos os pipelines (Vendas, Locação, Negócios Fechados)', () => {
    for (const pipe of ['pipe-vendas', 'pipe-locacao', 'pipe-fechados']) {
      const inPipe = deals.filter((d) => d.pipelineId === pipe);
      const all = filterDealsByOwner(inPipe, OWNER_FILTER_ALL);
      assert.equal(all.length, inPipe.length);
      const none = filterDealsByOwner(inPipe, OWNER_FILTER_NONE);
      assert.ok(none.every((d) => dealHasNoOwner(d)));
    }
    const fechados = deals.filter((d) => d.pipelineId === 'pipe-fechados');
    assert.deepEqual(ids(filterDealsByOwner(fechados, 'id:user-ana', { users })), ['d4']);
  });

  it('monta as opções: Todos, Meus negócios, usuários, outros proprietários, Sem proprietário', () => {
    const opts = buildOwnerFilterOptions({ users, deals, currentUser: users[0] });
    assert.deepEqual(opts[0], { value: 'ALL', label: 'Todos' });
    assert.deepEqual(opts[1], { value: OWNER_FILTER_MINE, label: 'Meus negócios' });
    assert.deepEqual(opts[opts.length - 1], { value: OWNER_FILTER_NONE, label: 'Sem proprietário' });
    const labels = opts.map((o) => o.label);
    for (const u of users) assert.ok(labels.includes(u.name), u.name);
    assert.ok(labels.includes('Roberto Carquejo (Inativo)'));
    // "Marcelo Mira" é variação de "Marcelo Lopes Mira": não duplica
    assert.ok(!labels.includes('Marcelo Mira'));
    assert.equal(new Set(opts.map((o) => o.value)).size, opts.length);
    assert.equal(ownerFilterLabel('id:user-ana', opts), 'Ana Souza');
    assert.equal(ownerFilterLabel(OWNER_FILTER_MINE, opts), 'Meus negócios');
  });

  it('inclui o usuário logado mesmo se não estiver na lista de usuários', () => {
    const opts = buildOwnerFilterOptions({ users: [], deals: [], currentUser: { id: 'user-novo', name: 'Novo Usuário' } });
    assert.ok(opts.some((o) => o.value === 'id:user-novo' && o.label === 'Novo Usuário'));
  });

  it('normaliza o valor persistido', () => {
    assert.equal(sanitizeOwnerFilterValue(null), OWNER_FILTER_ALL);
    assert.equal(sanitizeOwnerFilterValue('  '), OWNER_FILTER_ALL);
    assert.equal(sanitizeOwnerFilterValue(OWNER_FILTER_NONE), OWNER_FILTER_NONE);
    assert.equal(sanitizeOwnerFilterValue('x'.repeat(300)), OWNER_FILTER_ALL);
    assert.equal(OWNER_FILTER_STORAGE_KEY, 'stihub_deals_owner_filter');
  });

  it('o quadro usa o filtro por proprietário sem mexer em permissões', () => {
    const tab = readFileSync(join(process.cwd(), 'src/app/components/DealsKanbanTab.tsx'), 'utf8');
    assert.ok(tab.includes('dealMatchesOwnerFilter(d, filterOwner, ownerFilterCtx)'));
    assert.ok(tab.includes('buildOwnerFilterOptions({ users: ownerOptions, deals, currentUser: currentOwnerUser })'));
    assert.ok(tab.includes('OWNER_FILTER_STORAGE_KEY'));
    assert.ok(tab.includes('Proprietário do negócio'));
    assert.ok(!tab.includes("d.ownerName || 'Marcelo Lopes Mira', filterOwner"));
    const page = readFileSync(join(process.cwd(), 'src/app/page.tsx'), 'utf8');
    assert.ok(page.includes('currentOwnerId={activeRbacUser?.id || null}'));
  });
});

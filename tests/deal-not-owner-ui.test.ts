// ============================================================================
// STI HUB CRM — tela: trava de edição de negócios por proprietário (403 DEAL_NOT_OWNER).
// A tela usa a mesma regra do servidor: só o dono (ownerId = id ou e-mail) edita;
// admin IAM (canManageUsersRbac), escopo TODOS e DIRETORIA/SUPER_ADMIN editam qualquer um.
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  canEditAnyDeal,
  canEditDealAsOwner,
  dealEditActorFromSession,
  dealSaveErrorMessage,
  isDealNotOwnerError,
  DEAL_NOT_OWNER_MESSAGE,
} from '../src/app/lib/deal-owner-edit';
import { requestDelete } from '../src/app/lib/list-delete-sync';

const src = (...parts: string[]) => readFileSync(join(process.cwd(), ...parts), 'utf8');

const vendA = { id: 'usr-a', email: 'vend.a@setatelecom.com.br', roleId: 'VENDEDOR_SALES', scope: 'PROPRIOS', canManageUsersRbac: false };

describe('regra de dono na tela (espelho do servidor)', () => {
  it('vendedor edita o próprio negócio (ownerId = id ou e-mail, sem diferenciar maiúsculas)', () => {
    assert.equal(canEditDealAsOwner({ ownerId: 'usr-a' }, vendA), true);
    assert.equal(canEditDealAsOwner({ ownerId: 'VEND.A@setatelecom.com.br' }, vendA), true);
  });

  it('vendedor NÃO edita negócio de outro dono, nem negócio sem proprietário', () => {
    assert.equal(canEditDealAsOwner({ ownerId: 'usr-b' }, vendA), false);
    assert.equal(canEditDealAsOwner({ ownerId: '' }, vendA), false);
    assert.equal(canEditDealAsOwner({ ownerId: null }, vendA), false);
  });

  it('escopo EQUIPE continua restrito aos próprios (como no servidor)', () => {
    assert.equal(canEditDealAsOwner({ ownerId: 'usr-b' }, { ...vendA, scope: 'EQUIPE' }), false);
  });

  it('exceções: admin IAM, escopo TODOS, DIRETORIA e SUPER_ADMIN editam qualquer negócio', () => {
    assert.equal(canEditDealAsOwner({ ownerId: 'usr-b' }, { ...vendA, canManageUsersRbac: true }), true);
    assert.equal(canEditDealAsOwner({ ownerId: 'usr-b' }, { ...vendA, scope: 'TODOS' }), true);
    assert.equal(canEditDealAsOwner({ ownerId: 'usr-b' }, { ...vendA, roleId: 'DIRETORIA' }), true);
    assert.equal(canEditDealAsOwner({ ownerId: 'usr-b' }, { ...vendA, roleId: 'SUPER_ADMIN' }), true);
    assert.equal(canEditAnyDeal(vendA), false);
  });

  it('sessão ainda não carregada (ator nulo) => edição bloqueada (fail-closed)', () => {
    assert.equal(canEditDealAsOwner({ ownerId: 'usr-a' }, null), false);
  });

  it('ator vem da sessão real (/api/auth/session), com o admin de effectiveActionGuards', () => {
    const actor = dealEditActorFromSession({
      authenticated: true,
      user: { id: 'usr-adm', email: 'adm@setatelecom.com.br', roleId: 'GERENTE', scope: 'PROPRIOS' },
      effectiveActionGuards: { canManageUsersRbac: true },
    });
    assert.deepEqual(actor, { id: 'usr-adm', email: 'adm@setatelecom.com.br', roleId: 'GERENTE', scope: 'PROPRIOS', canManageUsersRbac: true });
    assert.equal(dealEditActorFromSession({ authenticated: false }), null);
    assert.equal(dealEditActorFromSession(null), null);
  });

  it('a regra da tela bate com a do servidor (mesmas exceções e mesmo isOwnedBy)', () => {
    const router = src('src/api/router.ts');
    assert.match(router, /canManageUsersRbac === true \|\| scope === 'TODOS' \|\| roleId === 'DIRETORIA' \|\| roleId === 'SUPER_ADMIN'/);
    const helper = src('src/app/lib/deal-owner-edit.ts');
    assert.match(helper, /canManageUsersRbac === true \|\| scope === 'TODOS' \|\| roleId === 'DIRETORIA' \|\| roleId === 'SUPER_ADMIN'/);
  });
});

describe('tratamento do erro 403 DEAL_NOT_OWNER', () => {
  const body = { error: 'Você pode ver este negócio, mas só o proprietário (ou admin/diretoria) pode editá-lo.', code: 'DEAL_NOT_OWNER' };

  it('reconhece o código e devolve a mensagem clara', () => {
    assert.equal(isDealNotOwnerError(403, body), true);
    assert.equal(dealSaveErrorMessage(403, body, 'x'), DEAL_NOT_OWNER_MESSAGE);
    assert.equal(DEAL_NOT_OWNER_MESSAGE, 'Só o dono deste negócio pode editá-lo. Fale com o responsável ou com um administrador.');
  });

  it('outros erros mantêm a mensagem do servidor', () => {
    assert.equal(isDealNotOwnerError(400, body), false);
    assert.equal(isDealNotOwnerError(403, { code: 'OUTRO' }), false);
    assert.equal(dealSaveErrorMessage(400, { error: 'Etapa inválida.' }, 'x'), 'Etapa inválida.');
    assert.equal(dealSaveErrorMessage(500, {}, 'Falha'), 'Falha');
  });

  it('exclusão: requestDelete expõe o código DEAL_NOT_OWNER', async () => {
    const fake = (async () => new Response(JSON.stringify(body), { status: 403, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch;
    const out = await requestDelete('/api/deals/d1', 'Não foi possível excluir o negócio.', fake as never);
    assert.equal(out.ok, false);
    assert.equal(!out.ok && out.kind === 'error' ? out.code : undefined, 'DEAL_NOT_OWNER');
  });

  it('página: salvar, mudar etapa e excluir mostram a mensagem clara', () => {
    const page = src('src/app/page.tsx');
    assert.match(page, /dealSaveErrorMessage\(res\.status, errJson, res\.statusText \|\| 'Falha ao atualizar o negócio'\)/);
    assert.match(page, /dealSaveErrorMessage\(res\.status, errJson, 'Não foi possível mudar a etapa do negócio\.'\)/);
    assert.match(page, /outcome\.kind === 'error' && outcome\.code === 'DEAL_NOT_OWNER' \? DEAL_NOT_OWNER_MESSAGE/);
    assert.match(page, /dealEditActor=\{dealEditActor\}/);
  });
});

describe('edição desabilitada para quem não é dono', () => {
  it('ficha do negócio: campos, etapa, pipeline, associações e excluir seguem a trava; aviso visível', () => {
    const drawer = src('src/app/components/DealRecordDrawer.tsx');
    assert.match(drawer, /const ownerLocked = !canEditDealAsOwner\(deal, dealEditActor\);/);
    assert.match(drawer, /const canEditRecord = canEdit && !ownerLocked;/);
    assert.match(drawer, /const canDelete = Boolean\(canDeleteDeal && onDelete\) && !ownerLocked;/);
    assert.match(drawer, /data-testid="deal-not-owner-notice"/);
    // Chat e fluxo de negócio ganho não passam por PATCH /api/deals/:id: seguem a permissão do perfil.
    assert.match(drawer, /<DealChatPanel dealId=\{deal\.id\} canEdit=\{canEdit\}/);
  });

  it('Kanban: cartão de negócio alheio não arrasta e os seletores de etapa ficam desabilitados com o motivo', () => {
    const kanban = src('src/app/components/DealsKanbanTab.tsx');
    assert.match(kanban, /draggable=\{canEditThisDeal\(deal\)\}/);
    assert.equal((kanban.match(/disabled=\{!canEditThisDeal\(deal\)\}/g) || []).length, 2);
    assert.equal((kanban.match(/title=\{!canEditThisDeal\(deal\) \? DEAL_NOT_OWNER_HINT : undefined\}/g) || []).length, 2);
    assert.match(kanban, /if \(target && !canEditThisDeal\(target\)\)/);
    assert.match(kanban, /dealEditActor=\{dealEditActor\}/);
  });
});

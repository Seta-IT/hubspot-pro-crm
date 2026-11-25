// ============================================================================
// STI-hub — Formulário de novo usuário: sem atalhos de módulo e sem e-mail
// inventado (pedido do Marcéllo, 25/11/2026).
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const src = readFileSync(join(process.cwd(), 'src/app/components/StiHubAdminRbacPanel.tsx'), 'utf8');

function createUserModalSource(): string {
  const start = src.indexOf('{showNewUserModal && (');
  const end = src.indexOf('{/* Modal: Link de Convite Gerado');
  assert.ok(start >= 0 && end > start, 'bloco do modal de novo usuário não encontrado');
  return src.slice(start, end);
}

describe('Formulário de novo usuário', () => {
  it('remove os atalhos de módulo e mantém só as três caixas de marcação', () => {
    const modal = createUserModalSource();
    assert.match(modal, />\s*Módulos habilitados\s*</);
    assert.doesNotMatch(modal, /Módulos Habilitados para o Novo Usuário \(Individual ou Combinado\)/);
    assert.doesNotMatch(modal, /Apenas CRM/);
    assert.doesNotMatch(modal, /Apenas ERP/);
    assert.doesNotMatch(modal, /Apenas STI HUB Desk Service/);
    assert.doesNotMatch(modal, /CRM \+ ERP \+ STI HUB Desk Service/);
    assert.doesNotMatch(modal, /setNewUserModules\(\['CRM'\]\)/);
    assert.match(modal, /'STI HUB CRM'/);
    assert.match(modal, /'STI HUB ERP'/);
    assert.match(modal, /'STI HUB Desk Service'/);
  });

  it('abre o e-mail corporativo vazio, só com placeholder e sem valor inventado', () => {
    assert.match(src, /const \[newUserEmail, setNewUserEmail\] = useState\(''\);/);
    assert.match(src, /const openNewUserModal = \(\) => \{\s*setNewUserEmail\(''\);\s*setShowNewUserModal\(true\);\s*\};/);
    const modal = createUserModalSource();
    assert.match(modal, /label className="block font-semibold text-slate-700 mb-1">E-mail Corporativo \*</);
    assert.match(modal, /value=\{newUserEmail\}/);
    assert.match(modal, /placeholder="rodrigo@setatelecom.com.br"/);
    assert.match(modal, /autoComplete="off"/);
    assert.doesNotMatch(modal, /value=\{newUserEmail\s*\|\|/);
    assert.doesNotMatch(modal, /novo\.colaborador@setatelecom\.com\.br/);
    assert.doesNotMatch(modal, /user-\$\{Date\.now\(\)\}@setatelecom\.com\.br/);
    assert.doesNotMatch(modal, /novo\.usuario@setatelecom\.com\.br/);
  });
});

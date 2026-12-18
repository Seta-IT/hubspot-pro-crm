// ============================================================================
// STI-hub — fichas de empresa e contato: nenhum hook do React depois dos returns
// de "carregando"/"erro". Um hook ali faz a ficha quebrar ao terminar de carregar
// ("Rendered more hooks than during the previous render" / "Application error").
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const FILES = [
  'src/app/components/company-record/CompanyRecordPage.tsx',
  'src/app/components/contact-record/ContactRecordPage.tsx',
];

describe('fichas de registro: ordem dos hooks', () => {
  for (const rel of FILES) {
    it(`${rel} não chama hooks depois do return de carregamento`, () => {
      const src = readFileSync(join(process.cwd(), rel), 'utf8');
      const start = src.indexOf("if (load.state === 'loading') {");
      assert.ok(start > 0, 'return de carregamento não encontrado');
      const after = src.slice(start);
      // Corpo do componente principal até o JSX final.
      const body = after.slice(0, after.indexOf('\n  return ('));
      const hooks = body.match(/\buse(State|Effect|Memo|Callback|Ref|Reducer|LayoutEffect|Context)\s*[<(]/g) || [];
      assert.deepEqual(hooks, [], `hooks depois do return antecipado: ${hooks.join(', ')}`);
    });
  }
});

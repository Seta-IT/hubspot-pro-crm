// Carga inicial STI-hub → GestãoClick.
// Padrão: dry-run. Não abre o Neon e não chama o GestãoClick.
//
//   npx tsx scripts/export-proposals-to-gestaoclick.ts --dry-run --file propostas.json
//
// --apply existe para o operador, fora dos testes, e usa as credenciais já
// configuradas (GESTAOCLICK_ACCESS_TOKEN / GESTAOCLICK_SECRET_ACCESS_TOKEN).
// Não rode --apply no desenvolvimento.

import { runProposalGcExportCli } from '../src/modules/erp/proposal-gc-export';

runProposalGcExportCli(process.argv.slice(2))
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });

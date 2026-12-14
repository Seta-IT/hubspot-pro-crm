// Carga inicial STI-hub → GestãoClick.
// Padrão: dry-run. Não abre o Neon. O dry-run consulta o GC só para achar
// cliente e número; --apply é que grava orçamento.
//
//   npx tsx scripts/export-proposals-to-gestaoclick.ts --dry-run --file propostas.json
//   npx tsx scripts/export-proposals-to-gestaoclick.ts --dry-run --file propostas.json --exclude 4726,4730,4732,4720
//   npx tsx scripts/export-proposals-to-gestaoclick.ts --dry-run --file propostas.json --only 4745,4746
//
// --apply existe para o operador, fora dos testes, e usa as credenciais já
// configuradas (GESTAOCLICK_ACCESS_TOKEN / GESTAOCLICK_SECRET_ACCESS_TOKEN).
// Não rode --apply sem revisão do CISO.

import { runProposalGcExportCli } from '../src/modules/erp/proposal-gc-export';

runProposalGcExportCli(process.argv.slice(2))
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });

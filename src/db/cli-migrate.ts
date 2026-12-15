// ============================================================================
// HubSpot Pro CRM - PostgreSQL Schema Migration & Seed CLI
// ============================================================================

import {
  checkPostgresHealth,
  closePostgresPool,
  ensureCrmDealProposalUniqueIndex,
  ensurePostgresSchema,
  getPostgresPool,
  isPostgresEnabled,
  loadStateFromPostgres,
  useDirectDatabaseUrlForMigrations,
} from './postgres';
import { getRepository } from './repository';
import { applySetaDeskMigrations } from './setadesk-schema';
import { applyAssistenteMigrations } from '../modules/assistente/conversas-store';
import { ensureErpAuxListsSchema } from '../modules/erp/aux-lists-store';
import { ensureHubspotPendingSchema } from '../modules/data-health/hubspot-pending-store';
import { ensureProposalNoteDefaultsSchema } from '../modules/erp/proposal-note-defaults-store';
import { ensureErpTablesSchema } from './erp-tables-registry';

async function main() {
  useDirectDatabaseUrlForMigrations();
  const args = process.argv.slice(2);
  const forceReset = args.includes('--reset') || args.includes('--seed');

  console.log('==============================================================');
  console.log(' HubSpot Pro CRM - Inicializador de Banco de Dados (Produção)');
  console.log('==============================================================');

  if (!isPostgresEnabled()) {
    console.log(
      '[Aviso] Variável DATABASE_URL não definida. Inicializando/validando banco local JSON (.data/crm-store.json)...'
    );
    const repo = getRepository();
    if (forceReset) {
      repo.resetToSeed();
    }
    const state = repo.getState();
    console.log('[OK] Estado local pronto:', {
      companies: state.companies.length,
      contacts: state.contacts.length,
      pipelines: state.pipelines.length,
      deals: state.deals.length,
      workflows: state.workflows.length,
      sequences: state.sequences.length,
    });
    return;
  }

  const health = await checkPostgresHealth();
  if (!health.connected) {
    console.error('[ERRO] Não foi possível conectar ao PostgreSQL em DATABASE_URL:', health.error);
    process.exitCode = 1;
    await closePostgresPool();
    return;
  }

  console.log(`[1/3] Conectado ao PostgreSQL (${health.latencyMs}ms). Criando/verificando tabelas e índices...`);
  await ensurePostgresSchema(undefined, { force: true });
  const pool = getPostgresPool()!;
  await ensureErpTablesSchema(pool);
  console.log('      Tabelas proprias do ERP (erp_service_orders) e guarda do crm_state_v1: prontas (vazias ate o backfill)');
  const setaDeskApplied = await applySetaDeskMigrations(pool);
  console.log(`      SetaDesk: ${setaDeskApplied.length ? setaDeskApplied.join(', ') : 'esquema ja atualizado'}`);
  await ensureErpAuxListsSchema(pool);
  console.log('      Listas auxiliares (centro de custo e plano de contas): tabela e seed prontos');
  await ensureHubspotPendingSchema(pool);
  console.log('      Fila de pendentes do HubSpot (crm_hubspot_pending_companies, CCE-5): tabela pronta (vazia até a carga)');
  await ensureProposalNoteDefaultsSchema(pool);
  console.log('      Observações padrão da proposta: tabela e seed prontos');
  await ensureCrmDealProposalUniqueIndex(pool);
  console.log('      Índice único de negócio por proposta (ux_crm_deals_proposal_id): pronto');
  const assistenteApplied = await applyAssistenteMigrations(pool as unknown as Parameters<typeof applyAssistenteMigrations>[0]);
  console.log(`      Assistente (conversas, memória, regras de acessórios): ${assistenteApplied.length ? assistenteApplied.join(', ') : 'esquema ja atualizado'}`);

  console.log(
    `[2/3] Sincronizando estado do CRM (${forceReset ? 'redefinindo seed inicial' : 'preservando dados existentes ou aplicando seed inicial'})...`
  );
  const state = await loadStateFromPostgres({ forceReset, allowSeedInit: true });

  if (state) {
    console.log('[3/3] Migração e sincronização PostgreSQL concluídas com sucesso!');
    console.log('Resumo das tabelas populadas:', {
      crm_companies: state.companies.length,
      crm_contacts: state.contacts.length,
      crm_pipelines: state.pipelines.length,
      crm_deals: state.deals.length,
      crm_timeline_events: state.timelineEvents.length,
      crm_workflows: state.workflows.length,
      crm_sequences: state.sequences.length,
      crm_data_health_issues: state.dataHealthIssues.length,
    });
  }

  await closePostgresPool();
}

if (require.main === module) {
  main().catch(async (err) => {
    console.error('[ERRO FATAL na migração PostgreSQL]:', err);
    await closePostgresPool();
    process.exit(1);
  });
}

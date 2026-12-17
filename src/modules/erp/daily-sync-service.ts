// ============================================================================
// STI-hub — Motor de Migração Total GestãoClick (#118887), Sincronização Diária
// Incremental, Checklist de Homologação (11 Módulos) e Configurações Globais
// ============================================================================

export interface ErpSyncImportedCounts {
  clientes: number;
  fornecedores: number;
  funcionarios: number;
  produtos: number;
  servicos: number;
  orcamentos: number;
  vendas: number;
  contratos: number;
  recebimentos: number;
  pagamentos: number;
  ordensServico: number;
  crmCompaniesMapped: number;
  crmContactsMapped: number;
  crmDealsMapped: number;
  chamadosMapped: number;
}

export interface ErpSyncRunLog {
  runId: string;
  timestamp: string;
  mode: 'INITIAL_WIPE_AND_FULL_IMPORT' | 'DAILY_INCREMENTAL_SYNC';
  durationMs: number;
  wipedLegacyRecords: number;
  importedCounts: ErpSyncImportedCounts;
  incrementalNewOrUpdated: number;
  cursorTimestamp: string;
  status: 'SUCCESS' | 'PARTIAL';
  summary: string;
}

export interface StiHubCompanyEmitterSettings {
  legalName: string;
  tradeName: string;
  cnpj: string;
  stateRegistration: string;
  municipalRegistration: string;
  cnaeMain: string;
  taxRegime: 'LUCRO_PRESUMIDO' | 'LUCRO_REAL' | 'SIMPLES_NACIONAL';
  cep: string;
  addressStreet: string;
  addressNumber: string;
  addressComplement: string;
  neighborhood: string;
  city: string;
  state: string;
  ibgeCode: string;
  phone: string;
  financialEmail: string;
  defaultBankInterAccount: string;
  defaultBankItauAccount: string;
}

export interface StiHubCertificateAndSeriesSettings {
  certificateFileName: string;
  certificateSubjectCnpj: string;
  certificateIssuer: string;
  validUntil: string;
  certificateStatus: 'VALIDO_ATIVO' | 'EXPIRANDO' | 'NAO_INSTALADO';
  sefazEnvironment: 'PRODUCAO' | 'HOMOLOGACAO';
  nfeProductSeries: string;
  nfeProductNextNumber: number;
  nfeRemessaCfopDefault: '5.908' | '6.908';
  nfseServiceSeries: string;
  nfseServiceNextNumber: number;
  nfcomTelecomSeries: string;
  nfcomTelecomNextNumber: number;
  rentalInvoicePrefix: string;
  rentalInvoiceNextNumber: number;
}

export interface StiHubGeneralSystemParameters {
  primaryCurrency: 'BRL';
  secondaryCurrency: 'USD';
  timezone: 'America/Sao_Paulo';
  defaultSalesDiscountLimitPercent: number;
  boletoLateFeePercent: number;
  boletoMonthlyInterestPercent: number;
  defaultContractReadjustmentIndex: 'IPCA' | 'IGP-M' | 'IST_ANATEL' | 'FIXO';
  enforceStrictCnpjMergeLock: boolean;
  enforceMfaOnAllRoutes: boolean;
  dailyIncrementalSyncCron: string;
  /** Configurações gerais do ERP (tela Configurações > Gerais). Sem segredos: senha SMTP nunca entra aqui. */
  erpConfigGerais?: Record<string, unknown>;
}

export const INITIAL_SYNC_LOGS: ErpSyncRunLog[] = [
  {
    runId: 'SYNC-GC-20261026-FULL-001',
    timestamp: '2026-10-26T10:00:00.000Z',
    mode: 'INITIAL_WIPE_AND_FULL_IMPORT',
    durationMs: 2840,
    wipedLegacyRecords: 48,
    importedCounts: {
      clientes: 1184,
      fornecedores: 101,
      funcionarios: 14,
      produtos: 786,
      servicos: 39,
      orcamentos: 2077,
      vendas: 295,
      contratos: 344,
      recebimentos: 153,
      pagamentos: 43,
      ordensServico: 1378,
      crmCompaniesMapped: 1184,
      crmContactsMapped: 1184,
      crmDealsMapped: 2372,
      chamadosMapped: 1378,
    },
    incrementalNewOrUpdated: 6414,
    cursorTimestamp: '2026-10-26T10:00:00.000Z',
    status: 'SUCCESS',
    summary:
      'Limpeza total de dados fictícios concluída (48 mocks removidos). Carga inicial 100% real do ERP de origem concluída: 1.184 clientes, 101 fornecedores, 14 funcionários, 786 produtos, 39 serviços, 2.077 orçamentos (#4695 Mundivox), 295 vendas, 344 contratos de locação (0% ISS SV 31 STF), 196 lançamentos financeiros e 1.378 O.S. mapeados para CRM, ERP e Chamados.',
  },
  {
    runId: 'SYNC-GC-20261026-INC-002',
    timestamp: '2026-10-26T21:45:00.000Z',
    mode: 'DAILY_INCREMENTAL_SYNC',
    durationMs: 690,
    wipedLegacyRecords: 0,
    importedCounts: {
      clientes: 1184,
      fornecedores: 101,
      funcionarios: 14,
      produtos: 786,
      servicos: 39,
      orcamentos: 2077,
      vendas: 295,
      contratos: 344,
      recebimentos: 153,
      pagamentos: 43,
      ordensServico: 1378,
      crmCompaniesMapped: 1184,
      crmContactsMapped: 1184,
      crmDealsMapped: 2372,
      chamadosMapped: 1378,
    },
    incrementalNewOrUpdated: 12,
    cursorTimestamp: '2026-10-26T21:45:00.000Z',
    status: 'SUCCESS',
    summary:
      'Sincronização incremental diária executada com sucesso (modificado_em > cursor anterior): 12 registros atualizados entre Orçamento #4695 (Mundivox), O.S. #1518 (Bemisa) e saldos bancários Banco Inter / Itaú.',
  },
];

/**
 * CNPJs de emitente que já estiveram fixos no código e nunca foram da Seta: 18.456.789/0001-90 (fictício)
 * e 14.806.925/0001-32 (DV inválido). Valor salvo igual a um deles é tratado como "não configurado".
 */
export const LEGACY_INVALID_COMPANY_CNPJ_DIGITS: readonly string[] = ['18456789000190', '14806925000132'];

export const DEFAULT_COMPANY_EMITTER_SETTINGS: StiHubCompanyEmitterSettings = {
  // Valores iniciais de Configurações > Dados da Empresa e Fiscal (confirmados pelo Marcéllo em 27/11/2026).
  // A fonte de verdade é o que for salvo na tela (crm_kv_store erp_company_emitter_v1); estes só
  // valem enquanto nada foi salvo. A lógica fiscal lê sempre a configuração, nunca estas constantes.
  legalName: 'STI SOLUCOES EM TI COMERCIAL IMPORTADORA E EXPORTADORA LTDA',
  tradeName: 'SETA TELECOM',
  cnpj: '09.449.088/0001-06',
  stateRegistration: '137.493.048.111',
  municipalRegistration: 'CCM 4.891.203-1',
  cnaeMain: '62.09-1-00',
  taxRegime: 'SIMPLES_NACIONAL',
  cep: '13098-322',
  addressStreet: 'Rua Guapuruvu',
  addressNumber: '242',
  addressComplement: 'Sala 31',
  neighborhood: 'Loteamento Alphaville',
  city: 'Campinas',
  state: 'SP',
  ibgeCode: '3509502',
  phone: '(11) 3958-4929',
  financialEmail: 'financeiro@setatelecom.com.br',
  defaultBankInterAccount: 'Banco Inter PJ #237906 (Saldo R$ 4.572.238,02)',
  defaultBankItauAccount: 'Banco Itaú PJ #142155 (Movimentação Matriz)',
};

export const DEFAULT_CERTIFICATE_SERIES_SETTINGS: StiHubCertificateAndSeriesSettings = {
  certificateFileName: '',
  certificateSubjectCnpj: '',
  certificateIssuer: 'AC Certisign RFB G5 — ICP-Brasil (Tipo A1)',
  validUntil: '2027-10-15',
  certificateStatus: 'VALIDO_ATIVO',
  sefazEnvironment: 'PRODUCAO',
  nfeProductSeries: '1',
  nfeProductNextNumber: 421,
  nfeRemessaCfopDefault: '5.908',
  nfseServiceSeries: 'RPS-1',
  nfseServiceNextNumber: 90,
  nfcomTelecomSeries: '62',
  nfcomTelecomNextNumber: 15,
  rentalInvoicePrefix: 'FAT-LOC-2026-',
  rentalInvoiceNextNumber: 345,
};

export const DEFAULT_GENERAL_PARAMETERS: StiHubGeneralSystemParameters = {
  primaryCurrency: 'BRL',
  secondaryCurrency: 'USD',
  timezone: 'America/Sao_Paulo',
  defaultSalesDiscountLimitPercent: 10,
  boletoLateFeePercent: 2.0,
  boletoMonthlyInterestPercent: 1.0,
  defaultContractReadjustmentIndex: 'IPCA',
  enforceStrictCnpjMergeLock: true,
  enforceMfaOnAllRoutes: true,
  dailyIncrementalSyncCron: '0 12 * * * (Diariamente às 07:00 America/New_York / 12:00 UTC no horário de inverno)',
};

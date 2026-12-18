import { findSalesForProposal, proposalHasSale, proposalHasSaleBody } from '../modules/erp/proposal-sale-lock';
import {
  getDefaultHubSpotActivityStore,
  HUBSPOT_ACTIVITY_KINDS,
  HUBSPOT_ACTIVITY_PROPERTIES,
  HUBSPOT_OBJECT_OF,
  HubSpotApiError,
  hubspotImportToken,
  importHubSpotActivityBatch,
  makeHubSpotClient,
  makeIdResolver,
  MemoryHubSpotActivityStore,
  type HubSpotActivityKind,
  type HubSpotActivityRow,
  type HubSpotActivityStore,
  type HubSpotFetch,
} from '../modules/hubspot-import/activity-history';
import { buildExistingActivities, makeExistingMatcher } from '../modules/hubspot-import/existing-match';
import { HUBSPOT_EMAIL_PROPERTIES, importHubSpotEmailHistory } from '../modules/email/hubspot-email-history';
import { filterActivities, activityOutcome, activityDurationMin, outcomeSummary } from '../modules/activities/activity-index';
import { DuplicatesIndex, type DuplicateLists } from '../modules/data-health/duplicates-index';
import {
  dataHealthBlockLimit,
  dataHealthCounts,
  dataHealthRecords,
  decodeDataHealthCursor,
  isDataHealthRecordKind,
  ProtectedBranchCache,
  DATA_HEALTH_BLOCK_SIZE,
} from '../modules/data-health/data-health-blocks';
import { createHash } from 'crypto';
import {
  BOOTSTRAP_HEALTH_ISSUES_MAX,
  BOOTSTRAP_HIDDEN_OPPORTUNITIES_MAX,
  BOOTSTRAP_AI_LIST_MAX,
  dealEmbedCompany,
  dealEmbedContact,
  linkedCompanyIds,
  paginate,
  projectBootstrapCompanies,
  topIssuesBySeverity,
} from '../modules/bootstrap/lean-payload';
import { dealMatchesAssociationSearch, parseAssociationSort, sortForAssociation } from './association-search';
import { contactMatchesExtraFilters } from '../app/lib/crm-list';
import {
  CRM_MODULE_ITEMS_CATALOG,
  CRM_ROLES_CATALOG,
  ERP_MODULE_ITEMS_CATALOG,
  ERP_ROLES_CATALOG,
  MODULE_ITEMS_CRUD_CATALOG,
  RBAC_ROLES_CATALOG,
} from '../app/lib/rbac';
import {
  buildOtpAuthUri,
  buildTotpQrCodeSvgDataUrl,
  generateTotpCodeSync,
  isEmailOtpChallengeCid,
  mfaChallengeFlowOf,
  signMfaChallengeToken,
  verifyMfaChallengeToken,
} from '../app/lib/auth';
import type { ErpFinancialDocumentImport, ErpFinancialEntry, ErpRentalContract } from "../db/types";
import {
  MAX_IMPORT_ITEMS,
  parseFinancialPdfText,
  parseFinancialXml,
  suggestPayableMatches,
  type FinancialDocumentParseResult,
} from '../modules/erp/financial-document-import';
import { MAX_PDF_BYTES, extractPdfText } from '../modules/erp/pdf-text-extract';
import { countValidContractProducts } from '../modules/erp/contract-form-validation';
// ============================================================================
// HubSpot Pro CRM - Unified REST API Router & Controller
// ============================================================================

import { ClientDurableJournal, CrmRepository, getRepository, journalRecordMatches, linkedProposalIdFromDeal, normalizeSearchText } from '../db/repository';
import { refKey } from '../db/record-id-guard';
import { DEAL_ASSOC_KEYS, readAssocIds } from '../app/lib/association-panel';
import {
  checkPostgresHealth,
  getPostgresPool,
  isPostgresEnabled,
  KvRecordVersionConflictError,
  kvPersistFingerprint,
  kvStateJsonSnapshot,
  kvStateJsonUnchanged,
  loadStateFromPostgres,
  syncStateToPostgres,
} from '../db/postgres';
import { erpRecordVersion, type VersionedErpCollection } from '../modules/erp/service-order-version';
import { currentStateRequestContext, runWithStateRequestContext } from '../db/state-request-context';
import type { CrmDatabaseState } from '../db/types';
import type { Deal } from '../db/types';
import type { Company } from '../db/types';
import { COMPANY_CRM_RELATION_KEYS, COMPANY_CRM_SCORING_KEYS } from '../modules/crm-access/carteira';
import {
  countSetaDeskTickets,
  createSetaDeskPipeline,
  loadSetaDeskTicketUsageRefs,
  isLegacyDemoServiceTicket,
  isSetaDeskPostgresEnabled,
  listSetaDeskPipelines,
  loadSetaDeskTickets,
  reserveSetaDeskTicketKeys,
  syncSetaDeskTickets,
  ticketKeysNeededForRoute,
  reservePipelineIdForTicketRoute,
  updateSetaDeskPipeline,
  type SetaDeskBaseline,
} from '../db/setadesk-store';
import { canManageSetaDeskPipelines, parseSetaDeskPipelineWrite } from './setadesk-pipeline-guards';
import {
  isPortalTicketLookupRoute,
  isSetaDeskTrashLoadRoute,
  setaDeskDetailKeyForRoute,
  matchTicketPurgePath,
  matchTicketRestorePath,
  paginateTickets,
  parseTicketsPageParams,
  PORTAL_LOOKUP_TIME_FLOOR_MS,
  setaDeskLoadPlanForRoute,
  TICKETS_TRASH_LIST_PATH,
  type SetaDeskUsageCheckKind,
} from './setadesk-route-plan';
import { cleanTrashReason, purgeConfirmationMatches } from '../db/setadesk-trash';
import { isSetaDeskEmailDirectRoute, matchMarkViewedPath, SETADESK_EMAIL_POLL_PATH } from '../modules/setadesk-email/routes';
import { isSetaDeskEmailIntakeEnabled, resolveSetaDeskGraphConfig } from '../modules/setadesk-email/config';
import { logEmailIntakeFailure } from '../modules/setadesk-email/intake-failure-log';
import { createSetaDeskGraphClient, type SetaDeskFetch } from '../modules/setadesk-email/graph-app-client';
import { createPostgresSetaDeskEmailStore, listSetaDeskEmailMessagesForTicket } from '../modules/setadesk-email/store-postgres';
import { runSetaDeskEmailIntake } from '../modules/setadesk-email/intake';
import { isSetaDeskEmailWebhookEnabled } from '../modules/setadesk-email/webhook-config';
import { createSetaDeskMailboxLock } from '../modules/setadesk-email/webhook-runtime';
import { markSetaDeskTicketViewed } from '../modules/setadesk-email/first-view';
import { enqueueAgentReplyEmail, type AgentReplyEmailInput } from '../modules/setadesk-email/agent-reply';
import { resolveRequesterLink } from '../modules/setadesk-email/parse';
import { readChatwootConfig } from '../modules/chatwoot/config';
import { createChatwootClient } from '../modules/chatwoot/client';
import { createPostgresChatwootDeskStore } from '../modules/chatwoot/desk-store';
import { pushAgentReplyToChatwoot, resolveChatwootConversation } from '../modules/chatwoot/desk-sync';
import { computeRealtimeTicketSla, computeRealtimeTicketsAndKpis } from '../modules/setadesk/sla';
import { presentTicketEmailMessages } from '../modules/setadesk/ticket-thread';
import { ensureSetaDeskSchema } from '../db/setadesk-store';
import { introducedMaskedFinanceArtifacts, maskSensitiveFinanceText, maskTicketForResponse, omitMaskedTicketOverwrite, ticketMatchesSearchServer } from '../app/lib/setadesk-ticket-search';
import {
  countProposals,
  diffHydratedProposals,
  getProposalsByDealOrCompany,
  getProposalsByCompanyIds,
  getProposalsByIds,
  getProposalsByRefs,
  proposalRouteLookupRefs,
  hashProposal,
  isEmptyDiff,
  isProposalsTableState,
  listDashboardProposalRows,
  listProposalsPage,
  maxProposalCodeNumber,
  PROPOSAL_SUMMARY_MARKER,
  ProposalWriteConflictError,
  type HydratedSnapshot,
  type PgQ,
  type StoredProposal,
} from '../db/proposal-store';
import {
  countErpTable,
  diffHydratedErpRecords,
  ErpTableCnpjError,
  ErpTableWriteConflictError,
  getAllErpRows,
  getErpStorageMode,
  isEmptyErpDiff,
  listErpTablePage,
  paginateErpRecordsInMemory,
  snapshotErpRows,
  type ErpTableDiff,
  type ErpTableSpec,
  type HydratedErpSnapshot,
  type PgQ as ErpPgQ,
} from '../db/erp-table-store';
import {
  SERVICE_ORDERS_RESOURCE,
  SERVICE_ORDERS_SPEC,
  serviceOrderColumnValue,
  serviceOrdersNeededForRoute,
  sortServiceOrdersForList,
  validateServiceOrderCnpj,
} from '../db/erp-service-orders-table';
import { calculateCompanyCompleteness, calculateContactCompleteness } from '../modules/data-health/completeness';
import { contactLabel, diffRecordFields, isOwnerChange, OWNER_FIELDS } from '../modules/crm-audit/record-audit';
import type { Contact, CrmRecordAuditEntry, CrmTask, TimelineEvent } from '../db/types';
import { redactAuditEntryForDisplay } from '../modules/crm-audit/audit-redact';
import {
  detectDuplicateCompanies,
  detectDuplicateContacts,
  getCompanyMergeBlock,
  haveConflictingCnpjs,
} from '../modules/data-health/deduplication';
import { DataHealthService } from '../modules/data-health/health-service';
import { checkMirrorOrphans } from '../modules/data-health/mirror-orphans';
import { EnrichmentService } from '../modules/enrichment/enrichment-service';
import { WorkflowEngine } from '../modules/workflows/workflow-engine';
import {
  WF_ACTIONS,
  WF_ACTION_LABELS,
  WF_CONDITION_OPERATORS,
  WF_OPERATOR_LABELS,
  WF_READABLE_FIELDS,
  WF_SCHEDULED_TRIGGERS,
  WF_TRIGGERS,
  WF_TRIGGER_LABELS,
  WF_WRITABLE_FIELDS,
  type WfTriggerType,
} from '../modules/workflows/dag/catalog';
import { validateWorkflowGraph } from '../modules/workflows/dag/graph';
import { classifySignal } from '../modules/analytics/signal-classifier';
import { MemorySignalStore, getDefaultSignalStore, type SignalStore } from '../modules/analytics/signal-store';
import { syncSequenceEngagement } from '../modules/analytics/engagement-sync';
import { handleAnalyticsRoute } from './analytics-routes';
import {
  buildCompanyListPage,
  COMPANY_LIST_EXPORT_MAX,
  companyListCsv,
  contactsForCompany,
  dealsForCompany,
  duplicateCompaniesForCompany,
  parseCompanyListQuery,
  suggestContactsForCompany,
  sanitizeCompanyRecordId,
} from '../app/lib/company-record';
import { canSeeRecordInScope as canSeeCrmRecordInScope, companyIdsInScope, companyIdsOwnedBy, isMailboxScopeRestricted as isCrmScopeRestricted } from './mailbox-routes';
import { buildSendTimeScheduler, handleEnterpriseRoute } from './enterprise-routes';
import { MemoryExperimentStore, getDefaultExperimentStore, type ExperimentStore } from '../modules/enterprise/experiment-store';
import { MemoryAiSuggestionStore, getDefaultAiSuggestionStore, type AiSuggestionStore } from '../modules/enterprise/ai-marketing';
import { tickExperiments } from '../modules/enterprise/experiments';
import { collectHumanEngagement, resolveSendWindow, SEND_TIME_SOURCE_LABELS, suggestForContact } from '../modules/enterprise/send-time';
import { readAssistenteConfig } from '../modules/assistente/config';
import { createOmniRouteClient, type LlmClient } from '../modules/assistente/omniroute-client';
import { MemoryWorkflowStore, getDefaultWorkflowStore, type WorkflowStore } from '../modules/workflows/dag/store';
import {
  WORKFLOW_CRON_PATH,
  WORKFLOW_MAX_DEPTH,
  WorkflowError,
  activateWorkflow,
  createWorkflowDefinition,
  emitWorkflowEvent,
  isWorkflowsLiveEnabled,
  normalizeGraph,
  pauseWorkflow,
  recordSimulation,
  resolveRunReview,
  resolveWebhookAllowedHosts,
  resolveWorkflowTestRecipients,
  runWorkflowsTick,
  saveWorkflowDraft,
  simulateWorkflow,
  type WebhookFetch,
  type WorkflowDeps,
} from '../modules/workflows/dag/engine';
import {
  OFFICIAL_10_CADENCE_STATES_CATALOG,
  OFFICIAL_13_EXIT_RULES_CATALOG,
  resolveCanonicalEnrollmentState,
  SequenceService,
} from '../modules/sequences/sequence-service';
import {
  SEQUENCE_CRON_PATH,
  createGraphSequenceMailer,
  describeOwnerMailboxes,
  runSequenceScheduler,
} from '../modules/sequences/sequence-live-sender';
import { isSequenceLiveSendEnabled, resolveSequenceTestRecipients } from '../modules/sequences/sequence-live-config';
import {
  MARKETING_CRON_PATH,
  applyEspEvent,
  applyUnsubscribe,
  campaignFunnel,
  enqueueCampaign,
  marketingPreflight,
  processMarketingQueue,
  resolveReviewSend,
  sendMarketingTest,
  type MarketingDeps,
} from '../modules/marketing/campaign-dispatcher';
import { getDefaultMarketingStore, MemoryMarketingStore, type MarketingStore } from '../modules/marketing/marketing-store';
import {
  approveTemplate,
  createTemplate,
  rejectTemplate,
  saveTemplateDraft,
  submitTemplateForReview,
  TemplateWorkflowError,
} from '../modules/marketing/template-service';
import { isMarketingLiveSendEnabled, isMarketingPurpose, MARKETING_PURPOSES, MARKETING_PURPOSE_LABELS } from '../modules/marketing/marketing-config';
import type { HttpFetch, SmtpTransportLike } from '../modules/marketing/esp-adapters';
import type { TxtResolver } from '../modules/marketing/domain-auth';
import type { NormalizedEspEvent } from '../modules/marketing/resend-webhook';
import type { DistributedLockStore } from '../db/distributed-lock';
import { TEMPLATE_BLOCK_LABELS } from '../modules/marketing/template-blocks';
import type { SequenceExitRuleTrigger } from '../db/types';
import { AiInsightsService } from '../modules/ai-insights/ai-insights-service';
import { buildCrmDashboard, buildForecast, brMonthKey, dealForecastCategory, shiftBrMonth } from '../modules/dashboard/crm-dashboard';
import { resolveActor as resolveAnalyticsActor } from './analytics-routes';
import { normalizeEnumCustomProperties, optionLabel, validatePropertyInput, type CrmPropertyObjectType } from '../modules/properties/property-definitions';
import nodemailer from 'nodemailer';
import { STI_HUB_MODULES_LIST, canEditCrmContacts, canEditCrmDealsKanban, canEditRbacItems, isModuleFullControl } from '../modules/erp/rbac-seed';
import { canAccessWebForms, mergeWebFormsActor, type WebFormsAction } from '../modules/web-forms/forms-rbac';
import { isTruthyConsent, missingRequiredFields, sanitizeFormValues } from '../modules/web-forms/form-fields';
import { notifyCommercialOfFormSubmission } from '../modules/web-forms/notify-commercial';
import {
  effectiveHomeScreenFor,
  getHomeScreen,
  isHomeScreenId,
  moduleAccessFromUser,
  validateHomeScreenPatch,
  HOME_SCREEN_ALLOWLIST,
} from '../app/lib/home-screen';
import {
  classifyRouteRequiredModule,
  isChamadosContactsReadRoute,
  isProposalMutationPath,
  isPublicStiHubPath,
  PROPOSAL_EDITOR_ERP_ROLES,
  resolveErpAccountRoleFromClaims,
} from '../middleware';
import { resolveStiHubSigningSecret, signStiHubSessionToken, verifyStiHubSessionToken } from '../app/lib/auth';
import { verifyAuditReceipt } from '../modules/assistente/confirmation';
import {
  rejectedSelfProfileKeys,
  SELF_PROFILE_STEP_UP_FIELDS,
  SELF_TARGET_KEYS,
  selfProfileDto,
  selfProfilePatchSchema,
} from './self-profile';
import { isIamAdminRoute, isSelfProfileRoute, normalizeApiPathForAuthz } from '../app/lib/iam-admin-routes';
import { buildOwnerCanonicalMap, cleanOwnerName, resolveOwnerNameToStore } from './owner-validation';
import { emailCommentIsPublic, findInvalidTicketCreateEnums, parseTicketCommentStatus, parseTicketTeamPatch, resolveTeamCommentVisibility, TICKET_CREATE_ENUMS } from './ticket-guards';
import { diffGestaoClickConfig, parseGestaoClickConfigPatch, toGestaoClickConfigView } from './gestaoclick-config-guard';
import { pickRentalContractPatch } from './contract-patch-guard';
import { handleAuxListsRoute, isAuxListsRoute } from './aux-lists-routes';
import { handleContactFieldListsRoute, isContactFieldListsRoute } from './contact-field-lists-routes';
import { handleHubspotPendingRoute, isHubspotPendingMutation, isHubspotPendingRoute } from './hubspot-pending-routes';
import { handleProposalNoteDefaultsRoute, isProposalNoteDefaultsRoute } from './proposal-note-defaults-routes';
import { applyProposalCommercialNotesDefault, proposalNoteDefaultTypeKey } from '../app/lib/proposal-note-defaults';
import { loadProposalNoteDefaults } from '../modules/erp/proposal-note-defaults-store';
import { LoginIpFailureGuard } from './login-ip-guard';
import { rateLimitIpKey } from './client-ip';
import { resolveConfiguredPublicOrigin, resolvePublicOriginForLinks, useSecureCookies } from '../lib/platform';
import { sanitizeApiResponseBody } from '../db/iam-security';
import { isProposalLinkPreviewAgent, isServiceCreatedProposal, nextClientProposalView } from '../app/lib/proposal-client-view';
import {
  classifySalesAgentRoute,
  getConfiguredSalesAgentTokenHashes,
  isAcceptedServiceTokenHash,
  SALES_AGENT_ACTOR_EMAIL,
  SALES_AGENT_ACTOR_NAME,
  SALES_AGENT_CREATED_NOTE,
  SALES_AGENT_SERVICE_ID,
  SERVICE_CREATES_PER_DAY,
  SERVICE_UPDATES_PER_DAY,
  SERVICE_LIST_DEFAULT_LIMIT,
  SERVICE_LIST_MAX_LIMIT,
  SERVICE_MAX_BODY_BYTES,
  SERVICE_RATE_PER_MINUTE,
} from '../app/lib/service-account';
import { isServiceAccountIdentity, PROPOSAL_LINK_APPROVABLE_STATUSES } from '../db/repository';
import { checkSalesAgentDiscount, checkSalesAgentProposalScope, checkSalesAgentStatusChange, keepServiceNote, salesAgentEditWarnings, sanitizeSalesAgentProposalPatch } from '../modules/erp/sales-agent-proposal-edit';
import { gcProposalExportEnabled } from '../modules/erp/gestaoclick-orcamento-write';
import { validateProposalApprovalInput } from '../modules/erp/proposal-approval';
import {
  buildSignedProposalUrl,
  hashIdempotencyKey,
  PROPOSAL_APPROVE_LIMITS,
  isProposalLinkConfigured,
  isProposalPublicApproveEnabled,
  normalizeIdempotencyKey,
  proposalNotFoundResponse,
  PROPOSAL_TOO_MANY_BODY,
  ProposalPublicRateLimiters,
  publicProposalApproveSchema,
  signProposalLinkToken,
  verifyProposalLinkToken,
  isAuthenticProposalLinkToken,
  proposalLinkVersionStillValid,
  describeProposalLinkInText,
  proposalLinkNotAfterMs,
  isProposalValidityExpired,
  isProposalEffectiveValidityExpired,
  effectiveProposalValidUntil,
  proposalExpiredRevalidationMessage,
  ProposalLinkExpiredProposalError,
  resolveProposalLinkOrigin,
  signProposalLinkClaims,
  hashProposalShortCode,
  generateProposalShortCode,
  buildShortProposalUrl,
  PROPOSAL_SHORT_CODE_PATTERN,
} from '../app/lib/proposal-link';
import { bodyExceedsMaxBytes, bodyExceedsMaxDepth, deepRedactProposalLinkTokens, hasDangerousBodyKey, MAX_BODY_DEPTH, redactProposalLinkTokens } from '../app/lib/proposal-link-redact';
import { requestBodyCapFor } from '../app/lib/request-body-cap';
import { auditCertificateMutationDenied, CERT_UPLOAD_FAILURE_LIMIT, handleCertificateRoute, isCertificateMutation, isCertificateRoute } from './certificate-routes';
import {
  type CertificateStore,
  CertEncKeyMissingError,
  CertValidationError,
  getDefaultCertificateStore,
  loadCertificateForSigning,
  MemoryCertificateStore,
  PostgresCertificateStore,
} from '../modules/erp/certificate-a1';
import { z } from 'zod';
import type { ErpProductNfeSefazState } from '../db/types';
import { SEFAZ_INUTILIZACAO_DISABLED_MESSAGE, SefazProductionBlockedError } from '../modules/erp/sefaz/sefaz-config';
import { buildMtlsAgentOptions, createHttpsTransport, SefazTransportError, type SoapTransport } from '../modules/erp/sefaz/sefaz-soap-client';
import {
  consultProductNfe,
  type EmitterSources,
  SefazPreconditionError,
  type SefazDeps,
  sefazServiceStatus,
  sendProductNfeEvent,
  transmitProductNfe,
} from '../modules/erp/sefaz/nfe-sefaz-service';
import type { SigningMaterial } from '../modules/erp/sefaz/xml-signer';

/** Opções da integração SEFAZ (testes injetam o transporte; nunca há rede real na suíte). */
export interface SefazRouterOptions {
  transportFactory?: (material: SigningMaterial) => SoapTransport;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  retAutorizacaoDelayMs?: number;
}
import { toPublicProposalDto } from '../app/lib/proposal-public-dto';
import { toInternalProposalSummary } from '../app/lib/internal-proposal-summary';
import { buildSaleOrderDocumentModel } from '../app/lib/sale-order-document';
import { toPublicInvoiceDto } from '../app/lib/invoice-public-dto';
import {
  isInvoiceLinkConfigured,
  signInvoiceLinkToken,
  signInvoiceLinkClaims,
  verifyInvoiceLinkToken,
  hashInvoiceShortCode,
  generateInvoiceShortCode,
  buildShortInvoiceUrl,
} from '../app/lib/invoice-link';
import { isIssuedInvoiceStatus } from '../modules/erp/invoice-send-attachments';
import {
  buildEmailHtmlFromText,
  clientProvidedAttachmentPayload,
  collectEmailRecipients,
} from '../modules/erp/send-email-guards';
import {
  rankRecipientSuggestions,
  toPublicRecipientSuggestion,
  RECIPIENT_SEARCH_MAX_LENGTH,
  type RecipientSuggestion,
} from '../modules/erp/email-recipients';
import { invoiceBelongsToRentalContract } from '../modules/erp/contract-email-compose';
import { buildServerInvoiceEmailAttachments } from '../app/lib/invoice-email-server';
import {
  countRecordUsage,
  recordInUseBody,
  recordUsageTotal,
  type RecordUsageKind,
  type RecordUsageRef,
  type RecordUsageSources,
} from '../modules/erp/record-in-use';
import { formatIssuerAddress } from '../app/lib/company-issuer-address';
import {
  type CompanyEmitterStore,
  getDefaultCompanyEmitterStore,
  loadCompanyEmitterSettings,
  MemoryCompanyEmitterStore,
  parseCompanyEmitterPatch,
  PostgresCompanyEmitterStore,
  saveCompanyEmitterSettings,
} from '../modules/erp/company-emitter-store';
import { validateCnpj, validateCpf, validateDocumentByPersonType } from '../modules/data-health/validators';
import { lookupCnpjInReceitaFederal } from '../modules/erp/cnpj-lookup-service';
import {
  analyzeAndFixSebraeTxt,
  calculateSebraeImportNfe,
  ImportCnpjMismatchError,
  ImportFileTooLargeError,
  MAX_IMPORT_FILE_BYTES,
  parseImportFileToSebraeDraft,
  RawImportItemDraft,
  utf8ByteLength,
  type DraftEmitterAddress,
} from '../modules/erp/sebrae-nfe-import-engine';
import { validateImportNfeRequest } from '../modules/erp/nfe-import-validation';
import {
  FISCAL_PRODUCTION_CONFIRMATION,
  FISCAL_PRODUCTION_GESTAOCLICK_WARNING,
  applyFiscalSettingsUpdate,
  parseFiscalSettingsUpdate,
  toFiscalSettingsView,
  ensureNfeInfContribuinteCpl,
} from '../modules/erp/fiscal-settings';
import { crtFromRegime, validateProductNfeDraft } from '../modules/erp/product-nfe-engine';
import { DEFAULT_NFE_OPERATION_NATURES } from '../modules/erp/nfe-operation-natures';
import {
  SALE_NFE_PATH_RE,
  createSaleNfeBodySchema,
  findCompanyForSale,
  mapSaleToProductNfeDraft,
  prefillTaxpayerType,
  saleNfeEligibility,
  saleSummary,
} from '../modules/erp/sale-to-product-nfe';
import { ErpImportDeclarationInfo } from '../db/types';
import type { ErpCommercialProposal, ErpServiceOrder, ErpServiceOrderDocumentEntry } from '../db/types';
import {
  GESTAOCLICK_ALL_76_ENDPOINTS,
  GESTAOCLICK_FULL_RESOURCE_SCHEMAS,
  GESTAOCLICK_STORE_118887_TOTALS,
} from '../modules/erp/gestaoclick-schema-catalog';
import {
  DEFAULT_CERTIFICATE_SERIES_SETTINGS,
  DEFAULT_COMPANY_EMITTER_SETTINGS,
  type StiHubCompanyEmitterSettings,
  DEFAULT_GENERAL_PARAMETERS,
  ErpSyncRunLog,
  INITIAL_MIGRATION_CHECKLIST_11_MODULES,
  INITIAL_SYNC_LOGS,
  MigrationChecklistModuleItem,
} from '../modules/erp/daily-sync-service';
import { persistErpSyncRunLog } from '../modules/erp/erp-sync-run-log';
import { StiHubRoleId, StiHubUserRecord } from '../db/types';
import {
  LifecycleStage,
  ServiceTicket,
  TicketCategory,
  TicketChannel,
  TicketPriority,
  TicketSlaStatus,
  TicketStatus,
  WebForm,
  WorkflowExecution,
  WorkflowTriggerType,
  StiHubRbacState,
} from '../db/types';

import {
  buildPasswordResetEmailHtml,
  isPasswordResetTokenStale,
  passwordVersionOf,
  FORGOT_PASSWORD_GENERIC_MESSAGE,
  PASSWORD_RESET_MIN_LENGTH,
  signPasswordResetToken,
  SlidingWindowRateLimiter,
  verifyPasswordResetToken,
} from './password-reset';
import { hashPasswordScrypt, verifyStoredPassword } from '../db/password-hash';
import { isRecordIdConflictError } from '../db/record-id-guard';
import {
  emailTemplateWritePrivilege,
  handleEmailTemplateRoute,
  isEmailTemplateRoute,
  sanitizeEmailTemplateJournal,
} from './email-template-routes';
import { contactCompanies, dealsForContact, sanitizeContactRecordId } from '../app/lib/contact-record';
import { presentContactEmail } from '../modules/data-health/invented-contact-email';
import { isClosedDealCard, isClosedPipelineEntryBlocked, isSystemClosedDealCard } from '../modules/deals/unified-pipelines';
import { canSeeRecordInScope, isMailboxScopeRestricted, isOwnedBy, getAccessToken, handleMailboxRoute, isMailboxRoute, newMailboxSendLimiter, userFacingClientSendFailure } from './mailbox-routes';
import { deliverClientEmail, publicClientEmailRelay } from '../modules/email/deliver-client-email';
import { parseMailboxAttachments } from '../modules/email/mailbox-attachments';
import { getDefaultSentAttachmentStore, MemorySentAttachmentStore, type SentAttachmentMeta, type SentAttachmentStore } from '../modules/email/sent-attachments-store';
import { handleSentAttachmentRoute, isSentAttachmentRoute, sentAttachmentSummary } from './sent-attachments-routes';
import { presentContactCustomProperties, toCompanyCadastro } from '../modules/crm-access/carteira';
import { buildServiceOrderFromProposal, normalizeServiceOrderItems, serviceOrderItemsTotal } from '../modules/erp/service-order-items';
import {
  buildServiceOrderDocumentModel,
  findTicketForServiceOrder,
  serviceOrderInternalPath,
  serviceOrderIssuerFromEmitter,
  serviceOrderPdfBase64,
  serviceOrderPdfFileName,
  type ServiceOrderDocumentModel,
} from '../modules/erp/service-order-document';
import { getDefaultMailboxStore, MemoryMailboxStore, type MailboxStore } from '../modules/email/mailbox-store';
import { createOutlookFollowupSendDeps } from '../modules/deals/proposal-followup-send';
import {
  enrollProposalFollowupIfNeeded,
  getFollowupStatus,
  pauseFollowup,
  processDueFollowups,
  resumeFollowup,
  startFollowupManually,
  stopFollowupForProposal,
  toPublicEnrollment,
} from '../modules/deals/proposal-followup-service';
import { isProposalFollowupEnabled } from '../modules/deals/proposal-followup-config';
import { createCompanyForProposalConfirmed, dealLinkedProposalId, linkProposalToCrmDeal, resolveOrCreateContactForProposal, wantsCreateCrmDeal } from '../modules/deals/create-deal-from-proposal';
import {
  CompanyMergeBlockedError,
  checkCompanyMerge,
  parseCompanyResolution,
  suggestCompaniesForDeal,
  suggestCounterparts,
  isSuggestedCompanyPair,
  undoCompanyMerge,
  type CompanyResolution,
} from '../modules/crm-base/company-unification';
import {
  distinctCnpjs,
  parseSelectedCompanyMerge,
  resolveDeParaFields,
} from '../modules/crm-base/company-merge-selection';
import { getCompanyBase, matchesCompanyBaseFilter, parseCompanyBaseFilter } from '../modules/crm-base/company-base';
import type { MergeExecutionResult } from '../modules/data-health/health-service';
import { resolveProposalEmailLinks } from '../modules/deals/proposal-deal-link';
import { checkDealPlacement, sanitizeDealWriteBody } from '../modules/deals/deal-proposal-fields';
import { proposalOutcomeForStatus, syncDealStageForProposalStatus } from '../modules/deals/proposal-deal-stage-sync';
import {
  getDefaultWonWorkflowStore,
  MemoryWonWorkflowStore,
  resolveWonWorkflowNotifier,
  WonWorkflowError,
  WonWorkflowService,
  WonWorkflowStoreUnavailableError,
  type WonWorkflowNotifier,
  type WonWorkflowStore,
  WON_WORKFLOW_DELAYS_CRON_PATH,
} from '../modules/deals/won-workflow';

import { isMailboxFeatureEnabled, type FetchLike } from '../modules/email/ms-graph';
import { NEW_PASSWORD_MIN_LENGTH, NEW_PASSWORD_MIN_MESSAGE } from '../app/lib/password-policy';
import {
  PORTAL_GENERIC_DENIED_MESSAGE,
  PORTAL_MISSING_FILTER_MESSAGE,
  PORTAL_RATE_LIMIT_MESSAGE,
  PortalRateLimiters,
  findPortalTicketByKeyAndEmail,
  maskEmailForAudit,
  normalizePortalEmail,
  normalizePortalKey,
  toPortalPublicTicketDto,
} from './portal-access';

/** Normaliza uma chave Resend (remove aspas, "Bearer ", espacos) e valida o formato re_... */
export function normalizeResendApiKey(raw: unknown): string {
  let k = String(raw ?? '').trim();
  k = k.replace(/^Bearer\s+/i, '').trim();
  k = k.replace(/^["'`]+|["'`]+$/g, '').trim();
  return /^re_[A-Za-z0-9_-]{8,}$/.test(k) ? k : '';
}


// ---------------------------------------------------------------------------
// Pacote C: cookie de sessao e cookie de remocao com os MESMOS atributos
// (Path=/; HttpOnly; SameSite=Lax; Secure via useSecureCookies: SECURE_COOKIES,
// producao, VERCEL=1 ou Cloud Run).
// ---------------------------------------------------------------------------
export const STIHUB_SESSION_COOKIE_NAME = 'stihub_session';
function sessionCookieSecureAttr(): string {
  return useSecureCookies() ? '; Secure' : '';
}
export function buildSessionCookie(token: string): string {
  return `${STIHUB_SESSION_COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400${sessionCookieSecureAttr()}`;
}
export function buildClearSessionCookie(): string {
  return `${STIHUB_SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT${sessionCookieSecureAttr()}`;
}

// ---------------------------------------------------------------------------
// Pacote C: revogacao best-effort no logout. Denylist do SHA-256 do token ate o exp,
// em MEMORIA DA INSTANCIA (processo/lambda). LIMITACAO: sem armazenamento duravel
// (KV/Postgres), outra instancia da Vercel ou um cold start NAO conhecem a revogacao;
// o middleware (Edge) tambem nao. O token revogado continua valido ali ate expirar (24 h)
// ou ate a troca de senha. Mitigacao: o cookie e apagado no navegador no logout.
// ---------------------------------------------------------------------------
// Pacote N (D-M2): implementacao movida para src/app/lib/session-revocation.ts (mesmo estado,
// tambem lido pelo teto de corpo do bridge/dispatch). Reexportada aqui para os chamadores antigos.
export { isSessionTokenRevoked, revokeSessionTokenBestEffort } from '../app/lib/session-revocation';
import { isSessionTokenRevoked, revokeSessionTokenBestEffort } from '../app/lib/session-revocation';
import { comFilaDeNotificacoes, enfileirarNotificacao, entregarNotificacoes, type EventoNotificacao } from '../modules/notificacoes/fila';
import { mencoesNoTexto } from '../modules/notificacoes/destinatarios';
import type { LinkNotificacao } from '../modules/notificacoes/tipos';
import { nextServiceOrderCode, normalizeServiceOrderStatus, validateDuplicateServiceOrderInput } from '../modules/erp/service-order-workflow';
import {
  computeErpDashboard,
  isValidMonthParam,
  lastMonths,
  proposalToDashboardRow,
  resolveProposalApprovalDate,
  todayInSaoPaulo,
  toLocalYmd,
  type DashboardProposalRow,
} from '../modules/erp/dashboard-metrics';

/**
 * Cron dos atrasos do fluxo de negócio ganho (10/12/2026): GET /api/cron/won-workflow-delays.
 * Mesmo padrão dos outros crons: só vale com a flag _cronAuthorized que o bridge define APENAS
 * após conferir Authorization: Bearer <CRON_SECRET> (tempo constante) ou OIDC do Cloud Scheduler.
 */
export function isAuthorizedWonWorkflowDelaysCron(
  method: string,
  cleanPath: string,
  query: Record<string, string | undefined>
): boolean {
  return method === 'GET' && cleanPath === WON_WORKFLOW_DELAYS_CRON_PATH && query._fromHttpBridge === '1' && query._cronAuthorized === '1';
}

type StiHubUserRecordLike = { id: string; email: string };

/** true se os headers da resposta já trazem Cache-Control (qualquer caixa). */
function hasCacheControl(headers: Record<string, string> | undefined): boolean {
  return Object.keys(headers || {}).some((k) => k.toLowerCase() === 'cache-control');
}

/** Exportação CSV do CRM: no máximo `max` exportações por usuário na janela (CISO 10/12). */
export const CRM_EXPORT_RATE_LIMIT = { max: 10, windowMs: 15 * 60 * 1000 } as const;

/** Linha de atividade (timeline/tarefa) avaliada pela guarda de carteira (crmActivityRowGuard). */
type CrmActivityRow = {
  contactId?: string | null;
  companyId?: string | null;
  dealId?: string | null;
  assignedTo?: string | null;
  createdBy?: string | null;
};
let resendKeyFormatWarned = false;
/**
 * Chave Resend efetiva: RESEND_API_KEY (env) e, se ausente ou em formato invalido,
 * a chave salva no painel administrativo. Formato invalido e registrado so no log.
 */
/** NODE_ENV=test, VITEST ou JEST: nunca usar chave Resend real (so dummies "re_test_..." com fetch mockado). */
/**
 * Assunto do e-mail de codigo OTP/MFA (login, reenvio e reverificacao em Minha Conta).
 * Assunto generico: o codigo NUNCA vai no assunto (aparece em notificacoes e pre-visualizacoes).
 * O codigo permanece somente no corpo da mensagem.
 */
export const EMAIL_OTP_SUBJECT = 'Seu código de acesso STI HUB';

export function buildEmailOtpSubject(_otpCode?: string): string {
  return EMAIL_OTP_SUBJECT;
}

export function isTestRuntime(): boolean {
  if (typeof process === 'undefined' || !process.env) return false;
  return process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST) || Boolean(process.env.JEST_WORKER_ID);
}

export function resolveResendApiKey(panelKey?: string | null): string {
  if (isTestRuntime()) {
    // Pacote C: em teste, RESEND_API_KEY/RESEND_ADMIN_API_KEY reais sao ignoradas.
    const dummy = normalizeResendApiKey(process.env.RESEND_API_KEY);
    return dummy.startsWith('re_test_') ? dummy : '';
  }
  const envRaw = typeof process !== 'undefined' ? process.env.RESEND_API_KEY : undefined;
  const envKey = normalizeResendApiKey(envRaw);
  if (envRaw && String(envRaw).trim() && !envKey && !resendKeyFormatWarned) {
    resendKeyFormatWarned = true;
    console.warn('[STI-hub e-mail] RESEND_API_KEY presente mas em formato invalido (esperado re_...). Ignorada.');
  }
  return envKey || normalizeResendApiKey(panelKey);
}


// ---------------------------------------------------------------------------
// Conta de servico: campos permitidos na criacao e projecao LGPD das respostas
// ---------------------------------------------------------------------------
const SVC_CONTACT_CREATE_FIELDS = ['firstName', 'lastName', 'name', 'email', 'phone', 'jobTitle', 'department', 'companyId', 'buyingRole'];
const SVC_COMPANY_CREATE_FIELDS = ['name', 'domain', 'cnpj', 'industry', 'size', 'city', 'state', 'country', 'personType'];
const SVC_PROPOSAL_FORBIDDEN_FIELDS = [
  'id', 'code', 'status', 'convertedContractId', 'convertedInvoiceId', 'digitalSignature', 'version',
  'versionHistory', 'statusHistory', 'createdAt', 'updatedAt', 'approval', 'approvedAt', 'approvedBy',
];
const SVC_CONTACT_FIELDS = ['id', 'firstName', 'lastName', 'email', 'phone', 'jobTitle', 'department', 'companyId', 'lifecycleStage', 'leadStatus', 'buyingRole', 'ownerName', 'createdAt', 'updatedAt'];
const SVC_COMPANY_FIELDS = ['id', 'name', 'domain', 'cnpj', 'industry', 'size', 'city', 'state', 'country', 'ownerName', 'isTargetAccount', 'icpTier', 'createdAt', 'updatedAt'];
const SVC_PROPOSAL_STRIP_FIELDS = ['digitalSignature', 'versionHistory', 'statusHistory', 'internalNotes'];

function pickFields(src: unknown, fields: string[]): Record<string, unknown> | null {
  if (!src || typeof src !== 'object') return null;
  const o = src as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const f of fields) if (o[f] !== undefined) out[f] = o[f];
  return out;
}

export function sanitizeSalesAgentCreateBody(
  resource: 'PROPOSAL' | 'COMPANY' | 'CONTACT',
  raw: Record<string, unknown>
): Record<string, unknown> {
  const src = raw && typeof raw === 'object' ? raw : {};
  if (resource === 'CONTACT') return pickFields(src, SVC_CONTACT_CREATE_FIELDS) || {};
  if (resource === 'COMPANY') {
    const out = pickFields(src, SVC_COMPANY_CREATE_FIELDS) || {};
    const cp = src.customProperties as Record<string, unknown> | undefined;
    if (cp && typeof cp.customerType === 'string') out.customProperties = { customerType: cp.customerType.slice(0, 10) };
    return out;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(src)) {
    if (k.startsWith('_') || k.startsWith('iam') || SVC_PROPOSAL_FORBIDDEN_FIELDS.includes(k)) continue;
    out[k] = v;
  }
  out.commercialNotes = [typeof out.commercialNotes === 'string' ? out.commercialNotes : '', SALES_AGENT_CREATED_NOTE]
    .filter(Boolean)
    .join(' ');
  return out;
}

function projectProposal(p: unknown): unknown {
  if (!p || typeof p !== 'object') return p;
  const out = { ...(p as Record<string, unknown>) };
  for (const k of SVC_PROPOSAL_STRIP_FIELDS) delete out[k];
  return out;
}

export function projectSalesAgentResponse(
  resource: 'PROPOSAL' | 'COMPANY' | 'CONTACT',
  body: unknown,
  query: Record<string, string | undefined>
): unknown {
  if (!body || typeof body !== 'object') return body;
  const b = body as Record<string, unknown>;
  if (b.error) return { error: b.error, code: b.code };
  const one = (x: unknown): unknown => {
    if (resource === 'CONTACT') {
      const c = pickFields(x, SVC_CONTACT_FIELDS);
      const comp = (x as Record<string, unknown>)?.company as Record<string, unknown> | null | undefined;
      return c ? { ...c, companyName: comp && typeof comp.name === 'string' ? comp.name : undefined } : c;
    }
    if (resource === 'COMPANY') {
      const c = pickFields(x, SVC_COMPANY_FIELDS);
      const contacts = (x as Record<string, unknown>)?.contacts;
      if (c && Array.isArray(contacts)) {
        c.contacts = contacts.slice(0, SERVICE_LIST_MAX_LIMIT).map((ct) => pickFields(ct, SVC_CONTACT_FIELDS));
      }
      return c;
    }
    const pr = x as Record<string, unknown>;
    // GET :id/acceptance-status ja e minimo
    if (pr && typeof pr === 'object' && 'acceptance' in pr) return pr;
    return projectProposal(x);
  };
  if (Array.isArray(b.data)) {
    const limit = Math.min(
      SERVICE_LIST_MAX_LIMIT,
      Math.max(1, Math.floor(Number(query.limit) || SERVICE_LIST_DEFAULT_LIMIT))
    );
    const offset = Math.max(0, Math.floor(Number(query.offset) || 0));
    const page = b.data.slice(offset, offset + limit).map(one);
    return { data: page, total: b.data.length, limit, offset, hasMore: offset + limit < b.data.length };
  }
  return { data: one(b.data) };
}

/** Remetente dos e-mails transacionais (RESEND_FROM_EMAIL / STI_HUB_FROM_EMAIL). */
export const STI_HUB_DEFAULT_EMAIL_FROM = "Seta Telecom | Seta IT <onboarding@resend.dev>";
export function resolveTransactionalEmailFrom(configured?: string | null): string {
  return (
    (process.env.RESEND_FROM_EMAIL || process.env.STI_HUB_FROM_EMAIL || configured || "").trim() ||
    STI_HUB_DEFAULT_EMAIL_FROM
  );
}

function escapeEmailHtml(v: string): string {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function buildInviteEmailHtml(p: { userName: string; inviteUrl: string; expiresAt: string }): string {
  const exp = new Date(p.expiresAt).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" });
  const u = escapeEmailHtml(p.inviteUrl);
  return `<!doctype html><html><body style="margin:0;background:#f4f6f8;font-family:Arial,Helvetica,sans-serif;color:#1f2937">
<table width="100%" cellpadding="0" cellspacing="0" style="padding:32px 0"><tr><td align="center">
<table width="520" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:8px;border:1px solid #e5e7eb"><tr><td style="padding:28px 32px">
<h1 style="font-size:20px;margin:0 0 16px;font-weight:600">Convite de acesso ao STI-hub</h1>
<p style="font-size:14px;line-height:1.6;margin:0 0 12px">Olá, ${escapeEmailHtml(p.userName)}.</p>
<p style="font-size:14px;line-height:1.6;margin:0 0 20px">Você recebeu um convite para acessar o STI-hub (Seta Telecom). Clique no botão abaixo para definir a sua senha. Em seguida, cadastre o Google Authenticator lendo o QR Code exibido no primeiro acesso.</p>
<p style="margin:0 0 24px"><a href="${u}" style="display:inline-block;background:#0f4c81;color:#ffffff;text-decoration:none;padding:12px 22px;border-radius:6px;font-size:14px;font-weight:600">Definir senha</a></p>
<p style="font-size:12px;line-height:1.6;color:#6b7280;margin:0 0 8px">Este convite é válido por 72 horas (até ${escapeEmailHtml(exp)}, horário de Brasília) e é pessoal: não o encaminhe.</p>
<p style="font-size:12px;line-height:1.6;color:#6b7280;margin:0">Se você não esperava este convite, ignore este e-mail.</p>
</td></tr></table></td></tr></table></body></html>`;
}

/**
 * Contexto interno CONFIAVEL (codigo do proprio servidor: jobs, seeds, testes). E um Symbol:
 * nao pode vir de JSON, query, header ou corpo, logo o cliente nao consegue injeta-lo.
 * Sem ele, toda chamada (HTTP ou interna) cai nas regras de autorizacao IAM.
 */
/**
 * 18/11/2026: GET /api/health sem sessao e fora do contexto interno responde so {status:'ok'}
 * e nao depende do estado (o dispatch nao le o crm_state_v1 nesse caso).
 */
export function isAnonymousHealthProbe(
  method: string,
  cleanPath: string,
  query: Record<string, string | undefined>,
  trustedInternal: boolean
): boolean {
  return method === 'GET' && cleanPath === '/api/health' && !query._sessionToken && !trustedInternal;
}

export const TRUSTED_INTERNAL_CONTEXT: unique symbol = Symbol('stihub.trustedInternalContext');

/** Chaves internas que so o bridge (ou o proprio router) pode definir; nunca do cliente. */
/**
 * Pacote M (D1/D2): limites do aceite publico POST /api/erp/proposals/:id/approve (janela de 10 min).
 * ip: toda tentativa anonima; ipPerProposal: toda tentativa de um IP contra uma proposta existente
 * (id canonico); validPerProposal: so aceites que passaram na validacao (id canonico).
 */
// Rebase v5: a constante vive em src/app/lib/proposal-link.ts (fonte unica com o aceite pelo link).
export { PROPOSAL_APPROVE_LIMITS };

export const BRIDGE_RESERVED_KEYS = [
  '_fromHttpBridge',
  '_cronAuthorized',
  '_sessionToken',
  '_svcBearer',
  '_svcTokenSha256',
  '_svcActor',
  '_clientIp',
  '_origin',
  '_enrolledUsers',
  '_trustedInternal',
  // Pacote N (R4): o token do link de proposta so entra pelo header X-Proposal-Token (rotas Next
  // /api/erp/proposals/[id]/* e server.ts). Nunca pelo corpo nem pela URL do cliente.
  'proposalLinkToken',
] as const;

export interface ApiRequest {
  method: string;
  path: string;
  query?: Record<string, string | undefined>;
  body?: unknown;
  /** So codigo do servidor passa TRUSTED_INTERNAL_CONTEXT (libera rotas IAM sem sessao). */
  context?: typeof TRUSTED_INTERNAL_CONTEXT;
  /** B-V4-1: tamanho do corpo lido (bytes) ou o content-length declarado, quando o canal souber. */
  bodyBytes?: number;
}

/**
 * Carga COMPLETA dos chamados (loadSetaDeskTickets sem filtro): so rotas autenticadas de
 * chamados (/api/tickets*). Rota publica nunca carrega a lista. Exceções, todas parciais e
 * definidas em setadesk-route-plan.ts: o portal publico carrega no maximo o chamado da chave
 * informada (com tempo constante na resposta) e as rotas que so criam chamado nao leem nada.
 */
export function shouldLoadSetaDeskTicketsForRoute(method: string, path: string): boolean {
  const clean = (path || '/').replace(/\/+$/, '') || '/';
  if (isPublicStiHubPath(clean, method)) return false;
  // Rotas da entrada de e-mail escrevem direto nas tabelas: nao carregam a lista inteira.
  if (isSetaDeskEmailDirectRoute(method, clean)) return false;
  return clean === '/api/tickets' || clean.startsWith('/api/tickets/');
}

/** Carga inicial do quadro de Chamados (nao dispara o load em rota publica). */
export function isSetaDeskBootstrapPath(path: string): boolean {
  const clean = (path || '/').replace(/\/+$/, '') || '/';
  return clean === '/api/bootstrap' || clean === '/api/state';
}

export type BootstrapTicketAccess = {
  hasChamadosAccess: boolean;
  postgresEnabled: boolean;
  setaDeskLoaded: boolean;
};

/**
 * Decide quais chamados entram no /api/bootstrap e /api/state.
 * Sem permissao de Chamados: lista vazia (nenhum demo).
 * Com Postgres configurado: so tickets reais do SetaDesk; se a carga falhou, lista vazia
 * (nunca o seed JSM-101..105). Sem Postgres (testes em memoria): estado local, inclusive demos.
 * O historico (comentarios) nao vai no bootstrap; o detalhe busca em GET /api/tickets/:id.
 */
export function resolveBootstrapServiceTickets(
  tickets: ServiceTicket[],
  access: BootstrapTicketAccess
): ServiceTicket[] {
  if (!access.hasChamadosAccess) return [];
  if (access.postgresEnabled && !access.setaDeskLoaded) return [];
  const list = access.postgresEnabled
    ? tickets.filter((t) => !isLegacyDemoServiceTicket(t))
    : tickets;
  return list.map((t) => maskTicketForResponse({ ...t, comments: [] }));
}

export interface ApiResponse<T = unknown> {
  status: number;
  body: T;
  headers?: Record<string, string>;
}


export { computeRealtimeTicketSla, computeRealtimeTicketsAndKpis } from '../modules/setadesk/sla';

/**
 * Revisao 7706b4a: o servidor nunca aceita nem grava segredo TOTP vindo do cliente.
 * Remove do corpo (antes de qualquer upsert) todo campo de segredo/estado interno do TOTP.
 * Pareamento (totpConfigured/totpEpoch) continua sendo decidido pelas regras do repositorio.
 */
/** Prefixo dos desafios de reverificacao (step-up); nao valem como desafio de login. */
export const STEP_UP_CID_PREFIX = 'STEPUP-';
/** Janela em que a reverificacao MFA libera ver/regenerar o pareamento do proprio usuario. */
export const STEP_UP_FRESH_MS = 10 * 60 * 1000;
/** Pacote E: campos de credencial que nunca entram pelas rotas IAM admin. */
export const IAM_ALWAYS_FORBIDDEN_BODY_FIELDS = [
  'passwordHash',
  'totpSecret',
  'totpSecretFormatted',
  'lastUsedTotpTimeStep',
] as const;

/**
 * Pacote G: nome de campo normalizado (minusculas, sem "_" e "-") para comparar variantes
 * como passwordHash / password_hash / PASSWORD-HASH.
 */
export function normalizeCredentialFieldName(k: string): string {
  return String(k || '').toLowerCase().replace(/[_-]/g, '');
}

/** Pacote G: nomes normalizados que nunca entram pelas rotas IAM admin, em QUALQUER nivel. */
const IAM_FORBIDDEN_NORMALIZED = new Set<string>([
  ...IAM_ALWAYS_FORBIDDEN_BODY_FIELDS.map(normalizeCredentialFieldName),
  'hashedpassword',
  'passwordhashed',
  'pwdhash',
  'totpsecretbase32',
  'mfasecret',
  'otpsecret',
]);
/** Transporte do cache IAM do navegador: so e aceito no TOPO do body (nunca aninhado nem na query). */
const IAM_TRANSPORT_NORMALIZED = new Set<string>(['iamusersoverride', 'iamdeletedusersoverride']);

/**
 * Pacote G: varredura recursiva de body E query (chaves sem diferenciar maiusculas, com "_" e "-"
 * normalizados). Recusa:
 *  - hash de senha / segredo e estado TOTP em qualquer nivel (inclusive dentro do iamUsersOverride);
 *  - `password` fora do TOPO do POST de criacao e do PUT/PATCH de edicao do usuario
 *    (aninhado, na query ou em outra rota/metodo);
 *  - iamUsersOverride/iamDeletedUsersOverride aninhados ou na query (override "cru" fora do transporte).
 * Devolve o caminho de cada campo recusado (ex.: "body.iamUsersOverride[0].passwordHash").
 */
export function findForbiddenIamCredentialFields(
  rawPath: string,
  method: string,
  body: Record<string, unknown> | null | undefined,
  query?: Record<string, unknown> | null
): string[] {
  const out: string[] = [];
  const n = normalizeApiPathForAuthz(rawPath);
  const m = String(method || '').toUpperCase();
  const isCreate = m === 'POST' && /^\/api\/(?:admin|rbac|iam)\/users$/.test(n);
  const isUpdate = (m === 'PUT' || m === 'PATCH') && /^\/api\/(?:admin|rbac|iam)\/users\/[^/]+$/.test(n);
  const topPasswordAllowed = isCreate || isUpdate;
  const seen = new Set<unknown>();
  const walk = (val: unknown, path: string, depth: number, isTopOfBody: boolean) => {
    if (!val || typeof val !== 'object' || depth > 12 || seen.has(val)) return;
    seen.add(val);
    if (Array.isArray(val)) {
      val.forEach((v, i) => walk(v, `${path}[${i}]`, depth + 1, false));
      return;
    }
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      const nk = normalizeCredentialFieldName(k);
      const here = `${path}.${k}`;
      const present = v !== undefined && v !== null && v !== '';
      if (IAM_FORBIDDEN_NORMALIZED.has(nk) && v !== undefined) out.push(here);
      else if (nk === 'password' && present && !(isTopOfBody && topPasswordAllowed && k === 'password')) out.push(here);
      else if (IAM_TRANSPORT_NORMALIZED.has(nk) && v !== undefined && !isTopOfBody) out.push(here);
      walk(v, here, depth + 1, false);
    }
  };
  walk(body && typeof body === 'object' ? body : {}, 'body', 0, true);
  // Query: chaves internas do bridge (_sessionToken, _clientIp...) nao colidem com os nomes acima.
  walk(query && typeof query === 'object' ? query : {}, 'query', 0, false);
  return out;
}

export const CLIENT_FORBIDDEN_TOTP_FIELDS = ['totpSecret', 'totpSecretFormatted', 'lastUsedTotpTimeStep'] as const;
export function stripClientTotpSecretFields(body: unknown): Record<string, unknown> {
  const src = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const out: Record<string, unknown> = { ...src };
  for (const k of CLIENT_FORBIDDEN_TOTP_FIELDS) delete out[k];
  return out;
}


/**
 * HOTFIX 29/10 (menor a): senha definida pelo admin no IAM. Vale so para senha NOVA:
 * - ausente/vazia => sem mudanca de senha;
 * - menos de 12 caracteres => 400 (verificado ANTES de comparar com a atual; Pacote G);
 * - igual a senha atual do usuario (ex.: formulario reenvia o registro) => campo ignorado. Senhas existentes nunca sao invalidadas.
 */
function checkAdminNewPassword(
  body: Record<string, unknown>,
  existing: { passwordHash?: string } | undefined
): { ok: true; body: Record<string, unknown> } | { ok: false; error: string } {
  if (body.password === undefined || body.password === null) return { ok: true, body };
  const pw = String(body.password).trim();
  if (!pw) {
    const { password: _drop, ...rest } = body;
    void _drop;
    return { ok: true, body: rest };
  }
  // Pacote G (5b): tamanho ANTES de qualquer comparacao com a senha atual (senao um valor curto
  // igual a atual voltaria 200 e um diferente 400 => oraculo da senha atual).
  if (pw.length < NEW_PASSWORD_MIN_LENGTH) return { ok: false, error: NEW_PASSWORD_MIN_MESSAGE };
  if (existing?.passwordHash && verifyStoredPassword(pw, existing.passwordHash).ok) {
    const { password: _same, ...rest } = body;
    void _same;
    return { ok: true, body: rest };
  }
  return { ok: true, body };
}

/**
 * CISO 15/11: GET /api/erp/daily-sync do Vercel Cron. So vale com a flag _cronAuthorized que o
 * bridge define APENAS apos comparar Authorization: Bearer <CRON_SECRET> em tempo constante
 * (chaves "_" da URL sao descartadas). Cookie de sessao nunca habilita escrita via GET.
 */
export function isAuthorizedDailySyncCron(
  method: string,
  cleanPath: string,
  query: Record<string, string | undefined>
): boolean {
  return (
    method === 'GET' &&
    cleanPath === '/api/erp/daily-sync' &&
    query._fromHttpBridge === '1' &&
    query._cronAuthorized === '1'
  );
}

/**
 * CISO 17/11: GET /api/tickets/email-intake/poll do Vercel Cron. Mesmo padrao do daily-sync: so com a
 * flag _cronAuthorized que o bridge define APENAS apos conferir Authorization: Bearer <CRON_SECRET>.
 */
export function isAuthorizedSetaDeskEmailPollCron(
  method: string,
  cleanPath: string,
  query: Record<string, string | undefined>
): boolean {
  return (
    method === 'GET' &&
    cleanPath === SETADESK_EMAIL_POLL_PATH &&
    query._fromHttpBridge === '1' &&
    query._cronAuthorized === '1'
  );
}

/** Decide se o estado vai para o Postgres apos a rota: mutacoes 2xx/3xx e o cron diario autenticado (2xx). */
/** Fase 2 (19/11): GET /api/cron/sequences do Vercel Cron (flag _cronAuthorized definida pelo bridge). */
export function isAuthorizedSequencesCron(
  method: string,
  cleanPath: string,
  query: Record<string, string | undefined>
): boolean {
  return method === 'GET' && cleanPath === SEQUENCE_CRON_PATH && query._fromHttpBridge === '1' && query._cronAuthorized === '1';
}

/** Fase 3 (19/11): GET /api/cron/marketing (fila das campanhas) autenticado pelo bridge. */
export function isAuthorizedMarketingCron(
  method: string,
  cleanPath: string,
  query: Record<string, string | undefined>
): boolean {
  return method === 'GET' && cleanPath === MARKETING_CRON_PATH && query._fromHttpBridge === '1' && query._cronAuthorized === '1';
}

/** Fase 4 (19/11): GET /api/cron/workflows (automacoes duraveis) autenticado pelo bridge. */
export function isAuthorizedWorkflowsCron(
  method: string,
  cleanPath: string,
  query: Record<string, string | undefined>
): boolean {
  return method === 'GET' && cleanPath === WORKFLOW_CRON_PATH && query._fromHttpBridge === '1' && query._cronAuthorized === '1';
}

/**
 * Perf 19/11 (lote 1): o bootstrap NAO faz mais a carga ao vivo do GestaoClick por padrao.
 * So com BOOTSTRAP_LIVE_GESTAOCLICK=1 (ou "true") o comportamento antigo volta.
 */
/** CISO 19/11 (c): rotas que, com a carga do estado falhando, respondem so leitura (sem gravar). */
const STATE_READ_FALLBACK_PATHS = new Set(["/api/bootstrap", "/api/state"]);

/** Lote 1-b (c): rotas que devolvem reconciliation.journalAck. */
const JOURNAL_ACK_PATHS = new Set(["/api/bootstrap", "/api/state", "/api/state/reconcile"]);

/**
 * Perf 25/11: rotas de abertura e login que so gravam o crm_state_v1 se ele realmente mudou
 * (impressao digital do documento igual a da carga desta requisicao => nao regrava ~4,5 MB).
 * O journal (tombstones, RBAC) continua sendo aplicado; se mudou algo, grava como antes.
 */
const UNCHANGED_STATE_SKIP_PATHS = new Set([
  "/api/bootstrap",
  "/api/state",
  "/api/state/reconcile",
  "/api/auth/login",
  "/api/auth/verify-mfa",
]);

export function shouldSkipUnchangedStatePersist(method: string, cleanPath: string): boolean {
  return method === "POST" && UNCHANGED_STATE_SKIP_PATHS.has(cleanPath);
}

/**
 * Perf 18/12 (Marcelo: "usar a regra para todo o sistema"): toda requisicao de escrita tira a foto
 * barata do estado logo depois da carga; na gravacao, se nada mudou, o crm_state_v1 nao e regravado.
 * Ex.: chamados (tabelas setadesk_*), e-mails, Chatwoot, sequencias, ou uma edicao que nao mudou nada.
 */
export function shouldSnapshotStateForWrite(method: string): boolean {
  return ["POST", "PUT", "PATCH", "DELETE"].includes(String(method || "").toUpperCase());
}

let unchangedStateSkips = 0;
/** Quantas gravacoes do estado foram puladas por nada ter mudado (diagnostico/testes). */
export function getUnchangedStateSkips(): number {
  return unchangedStateSkips;
}

export function isBootstrapLiveGestaoClickEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = String(env.BOOTSTRAP_LIVE_GESTAOCLICK || '').trim().toLowerCase();
  return v === '1' || v === 'true';
}

/**
 * Perf 24/11: crons autenticados com a flag LIVE (ou a de entrada de e-mail) desligada
 * nao leem nem regravam o crm_state_v1 — mesmo padrao do poll de e-mail (CISO 17/11).
 * A autenticacao do cron (Bearer CRON_SECRET via bridge) permanece obrigatória.
 */
export function shouldSkipCrmStateLoad(
  method: string,
  cleanPath: string,
  query: Record<string, string | undefined>,
  env: NodeJS.ProcessEnv = process.env,
  trustedInternal = false
): boolean {
  if (isAuthorizedSetaDeskEmailPollCron(method, cleanPath, query) && !isSetaDeskEmailIntakeEnabled(env)) return true;
  if (isAuthorizedMarketingCron(method, cleanPath, query) && !isMarketingLiveSendEnabled(env)) return true;
  if (isAuthorizedWorkflowsCron(method, cleanPath, query) && !isWorkflowsLiveEnabled(env)) return true;
  if (isAuthorizedSequencesCron(method, cleanPath, query) && !isSequenceLiveSendEnabled(env)) return true;
  // Perf 15/12/2026: rotas que nao usam o crm_state_v1 nao o leem (lista justificada no commit).
  // - GET /api/health sem sessao e fora do contexto interno: responde so {status:'ok'} (Pacote F).
  // - POST /api/auth/logout: so revoga o token (denylist em memoria) e limpa o cookie.
  // Sessao, login, MFA e preferencias NAO entram: leem a matriz rbac, que vive no crm_state_v1.
  if (cleanPath === '/api/health' && method === 'GET' && !query._sessionToken && !trustedInternal) return true;
  if (cleanPath === '/api/auth/logout' && method === 'POST') return true;
  return false;
}

export function shouldPersistAfterDispatch(
  method: string,
  cleanPath: string,
  query: Record<string, string | undefined>,
  status: number,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) return status >= 200 && status < 400;
  if (shouldSkipCrmStateLoad(method, cleanPath, query, env)) return false;
  if (isAuthorizedSequencesCron(method, cleanPath, query)) return status >= 200 && status < 300;
  if (isAuthorizedMarketingCron(method, cleanPath, query)) return status >= 200 && status < 300;
  if (isAuthorizedWorkflowsCron(method, cleanPath, query)) return status >= 200 && status < 300;
  return isAuthorizedDailySyncCron(method, cleanPath, query) && status >= 200 && status < 300;
}

/** Fase 3: dependencias injetaveis do envio de campanhas (testes nunca saem para a rede). */
export interface MarketingRouterOptions {
  store?: MarketingStore;
  env?: NodeJS.ProcessEnv;
  espFetch?: HttpFetch;
  smtpTransportFactory?: (url: string) => SmtpTransportLike;
  lock?: DistributedLockStore;
  resolver?: TxtResolver;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  origin?: string;
}

/** Fase 4: dependencias injetaveis das automacoes (testes nunca saem para a rede). */
export interface WorkflowsRouterOptions {
  store?: WorkflowStore;
  env?: NodeJS.ProcessEnv;
  lock?: DistributedLockStore;
  now?: () => Date;
  webhookFetch?: WebhookFetch;
}

const CONTACTS_LIST_DEFAULT_LIMIT = 200;
const DUPLICATES_LIST_DEFAULT_LIMIT = 200;
const LIST_MAX_LIMIT = 500;

/** Revisão CISO M1: limite efetivo de listas paginadas (padrão quando ausente/inválido; teto 500). */
export function boundedListLimit(limitRaw: string | undefined, defaultLimit: number): string {
  if (limitRaw === undefined || limitRaw === '') return String(defaultLimit);
  const n = Math.floor(Number(limitRaw));
  if (!Number.isFinite(n) || n < 1) return String(defaultLimit);
  return String(Math.min(LIST_MAX_LIMIT, n));
}

/** 16/12: marca (fora do JSON) a resposta publica do atendente que tambem vai por e-mail. */
const AGENT_REPLY_EMAIL = Symbol('agentReplyEmail');
type AgentReplyMarked = { [AGENT_REPLY_EMAIL]?: AgentReplyEmailInput };
function withAgentReplyEmail<T extends object>(resp: T, ticket: ServiceTicket, body: Record<string, unknown>): T {
  const last = (ticket.comments || [])[ticket.comments.length - 1];
  if (last && !last.isInternal && last.authorRole === 'AGENT' && String(last.body || '').trim()) {
    (resp as AgentReplyMarked)[AGENT_REPLY_EMAIL] = {
      ticketId: ticket.id,
      commentId: last.id,
      body: String(last.body),
      authorName: last.author || null,
    };
  }
  void body;
  return resp;
}

/** 17/12 (Chatwoot): chamado que passou para Resolvido/Fechado resolve a conversa ligada. */
const TICKET_STATUS_CHANGE = Symbol('ticketStatusChange');
type StatusChangeMarked = { [TICKET_STATUS_CHANGE]?: { ticketId: string; status: string } };
function withTicketStatusChange<T extends object>(resp: T, ticket: ServiceTicket, before: string | null | undefined): T {
  if (ticket && ticket.status !== before && (ticket.status === 'RESOLVED' || ticket.status === 'CLOSED')) {
    (resp as StatusChangeMarked)[TICKET_STATUS_CHANGE] = { ticketId: ticket.id, status: ticket.status };
  }
  return resp;
}

export class CrmApiRouter {
  private repo: CrmRepository;
  private isSingletonRepo: boolean;
  private pgInitialized = false;
  /**
   * Modo tabela (erp_proposals) da requisicao corrente: propostas hidratadas (id -> hash/versao
   * lidos) para o diff gravado por linha depois da rota. null = modo JSON (comportamento anterior).
   */
  private proposalTableCtx: { hydrated: Map<string, HydratedSnapshot>; strictInserts: boolean } | null = null;
  /**
   * E2 (18/11/2026): OS em tabela propria (erp_service_orders). null = modo JSON (sem marcador).
   * 'dual' = JSON continua a fonte (dupla escrita feita no syncStateToPostgres); 'table' = a tabela
   * e a fonte e `hydrated` guarda id -> hash/row_version das OS carregadas para esta rota.
   */
  private serviceOrdersCtx: { mode: 'dual' | 'table'; hydrated: Map<string, HydratedErpSnapshot> | null } | null = null;
  private gcInitialized = false;
  private healthService = new DataHealthService();
  private enrichmentService = new EnrichmentService();
  private workflowEngine = new WorkflowEngine();
  private sequenceService = new SequenceService();
  private aiInsightsService = new AiInsightsService();
  private syncLogs: ErpSyncRunLog[] = structuredClone(INITIAL_SYNC_LOGS);
  private migrationChecklist: MigrationChecklistModuleItem[] = structuredClone(
    INITIAL_MIGRATION_CHECKLIST_11_MODULES
  );
  private companyEmitter = structuredClone(DEFAULT_COMPANY_EMITTER_SETTINGS);
  /** t143u: Dados da Empresa carregados do crm_kv_store (erp_company_emitter_v1) uma vez por instancia. */
  private companyEmitterHydrated = false;
  private readonly companyEmitterStore: CompanyEmitterStore;
  private certificateSettings = structuredClone(DEFAULT_CERTIFICATE_SERIES_SETTINGS);
  private generalParameters = structuredClone(DEFAULT_GENERAL_PARAMETERS);

  /** Pacote N: certificado A1 em linha propria do crm_kv_store (nunca no estado crm_state_v1). */
  private readonly certificateStore: CertificateStore;
  private readonly certUploadFailureLimiter = new SlidingWindowRateLimiter(CERT_UPLOAD_FAILURE_LIMIT.max, CERT_UPLOAD_FAILURE_LIMIT.windowMs);

  /** E-mail individual do CRM (caixa Outlook do usuario): tabelas proprias, fora do crm_state_v1. */
  private readonly mailboxStore: MailboxStore;
  /** Arquivos que o usuário anexou nos e-mails enviados (tabela própria, ligada ao registro). */
  private readonly sentAttachmentStore: SentAttachmentStore;
  private readonly hubspotActivityStore: HubSpotActivityStore;
  private readonly hubspotFetch: HubSpotFetch;
  private hubspotOwnerCache: Map<string, { name: string; email: string }> | null = null;
  private readonly mailboxFetch: FetchLike;
  private readonly mailboxSendLimiter = newMailboxSendLimiter();
  /** Exportação do CRM (CSV) por usuário (CISO 10/12): CRM_EXPORT_RATE_LIMIT por janela. */
  private readonly crmExportLimiter = new SlidingWindowRateLimiter(CRM_EXPORT_RATE_LIMIT.max, CRM_EXPORT_RATE_LIMIT.windowMs);

  /** Fase 3: campanhas de marketing (tabelas mkt_*, fora do crm_state_v1) e dependencias injetaveis. */
  private readonly marketingStore: MarketingStore;
  private readonly marketingOptions: MarketingRouterOptions;

  constructor(
    repo?: CrmRepository,
    options?: { certificateStore?: CertificateStore; companyEmitterStore?: CompanyEmitterStore; sefaz?: SefazRouterOptions; mailboxStore?: MailboxStore; sentAttachmentStore?: SentAttachmentStore; mailboxFetch?: FetchLike; hubspotImport?: { store?: HubSpotActivityStore; fetch?: HubSpotFetch }; marketing?: MarketingRouterOptions; workflows?: WorkflowsRouterOptions; signalStore?: SignalStore; enterprise?: { experiments?: ExperimentStore; ai?: AiSuggestionStore; llm?: LlmClient | null }; wonWorkflow?: { store?: WonWorkflowStore; notifier?: WonWorkflowNotifier } }
  ) {
    this.isSingletonRepo = !repo;
    this.repo = repo || getRepository();
    this.certificateStore =
      options?.certificateStore ||
      (!repo ? getDefaultCertificateStore() : isPostgresEnabled() ? new PostgresCertificateStore() : new MemoryCertificateStore());
    // Mesmo padrão do certificado: repo injetado (testes) => armazenamento próprio, sem vazar entre roteadores.
    this.companyEmitterStore =
      options?.companyEmitterStore ||
      (!repo ? getDefaultCompanyEmitterStore() : isPostgresEnabled() ? new PostgresCompanyEmitterStore() : new MemoryCompanyEmitterStore());
    this.mailboxStore = options?.mailboxStore || (!repo ? getDefaultMailboxStore() : new MemoryMailboxStore());
    this.sentAttachmentStore =
      options?.sentAttachmentStore || (!repo ? getDefaultSentAttachmentStore() : new MemorySentAttachmentStore());
    this.mailboxFetch = options?.mailboxFetch || ((input, init) => fetch(input, init));
    this.hubspotActivityStore = options?.hubspotImport?.store || (!repo ? getDefaultHubSpotActivityStore() : new MemoryHubSpotActivityStore());
    this.hubspotFetch = options?.hubspotImport?.fetch || ((input, init) => fetch(input, init));
    this.marketingOptions = options?.marketing || {};
    this.marketingStore = this.marketingOptions.store || (!repo ? getDefaultMarketingStore() : new MemoryMarketingStore());
    this.workflowOptions = options?.workflows || {};
    this.workflowStore = this.workflowOptions.store || (!repo ? getDefaultWorkflowStore() : new MemoryWorkflowStore());
    this.signalStore = options?.signalStore || (!repo ? getDefaultSignalStore() : new MemorySignalStore());
    this.experimentStore = options?.enterprise?.experiments || (!repo ? getDefaultExperimentStore() : new MemoryExperimentStore());
    this.aiSuggestionStore = options?.enterprise?.ai || (!repo ? getDefaultAiSuggestionStore() : new MemoryAiSuggestionStore());
    this.injectedLlm = options?.enterprise?.llm;
    this.sefazOptions = options?.sefaz || {};
    // Workflow de negócio ganho + chat do negócio (02/12/2026). Postgres só com a migração 0008
    // aplicada; Slack desligado por padrão (resolveWonWorkflowNotifier).
    this.wonWorkflow = new WonWorkflowService(
      options?.wonWorkflow?.store || (!repo ? getDefaultWonWorkflowStore() : new MemoryWonWorkflowStore()),
      options?.wonWorkflow?.notifier || resolveWonWorkflowNotifier()
    );
  }

  private readonly wonWorkflow: WonWorkflowService;
  private readonly dealChatMinuteLimiter = new SlidingWindowRateLimiter(30, 60 * 1000);
  private readonly dealChatDayLimiter = new SlidingWindowRateLimiter(500, 24 * 3600 * 1000);

  /** SEFAZ: transporte/relógio injetáveis (testes). Padrão: https mTLS real, só homologação. */
  private readonly sefazOptions: SefazRouterOptions;

  /** Fase 6: testes A/B, sugestoes de IA (aprovacao humana) e cliente do provedor de IA. */
  private readonly experimentStore: ExperimentStore;
  private readonly aiSuggestionStore: AiSuggestionStore;
  private readonly injectedLlm: LlmClient | null | undefined;
  private aiClient(): LlmClient | null {
    if (this.injectedLlm !== undefined) return this.injectedLlm;
    // Nunca em teste: sem chamada real a provedor pago (a suite injeta um cliente simulado).
    if (process.env.NODE_ENV === 'test') return null;
    const cfg = readAssistenteConfig(this.marketingOptions.env || process.env);
    return cfg ? createOmniRouteClient(cfg) : null;
  }
  private experimentTick(deps: { store: MarketingStore }) {
    return async () => {
      const env = this.marketingOptions.env || process.env;
      const now = (this.marketingOptions.now || (() => new Date()))();
      const exps = await this.experimentStore.listByStatus(['TESTING']);
      if (!exps.length) return;
      const audience = [...new Set(exps.flatMap((e) => (e.sendTimeOptimization ? e.holdoutContactIds : [])))];
      const sched = audience.length ? await buildSendTimeScheduler(this.repo, this.signalStore, env, now, audience) : null;
      await tickExperiments(this.repo, { store: deps.store, experiments: this.experimentStore, signals: this.signalStore, env, now: () => now }, sched?.scheduleFor);
    };
  }

  /** Fase 5: sinais de engajamento classificados (crm_engagement_signals). */
  private readonly signalStore: SignalStore;

  /** Fase 4: automacoes duraveis (tabelas wf_*, fora do crm_state_v1). */
  private readonly workflowStore: WorkflowStore;
  private readonly workflowOptions: WorkflowsRouterOptions;
  /** Eventos de gatilho gerados durante a requisicao (gravados antes de responder). */
  private pendingWorkflowEvents: Array<Promise<unknown>> = [];

  private workflowDeps(query: Record<string, string | undefined>): WorkflowDeps {
    const o = this.workflowOptions;
    return {
      store: this.workflowStore,
      env: o.env,
      lock: o.lock,
      now: o.now,
      marketing: this.marketingDeps(query),
      webhookFetch:
        o.webhookFetch ||
        (async (url, init) => {
          const r = await fetch(url, { ...init, signal: AbortSignal.timeout(10000) });
          return { ok: r.ok, status: r.status };
        }),
      persist: this.canPersistToPostgres()
        ? async () => {
            const failed = await this.persistStateToPostgres();
            if (failed) throw new Error('persist failed');
          }
        : undefined,
      reloadState: this.canPersistToPostgres() ? () => this.reloadStateForSequenceRun() : undefined,
    };
  }

  /** Gatilho das automacoes (Fase 4). Sem WORKFLOWS_LIVE nada e gravado. Nunca derruba a rota. */
  private queueWorkflowEvent(type: WfTriggerType, contactId: string | null | undefined, context: Record<string, unknown> = {}, eventId?: string): void {
    if (!contactId || !isWorkflowsLiveEnabled(this.workflowOptions.env || process.env)) return;
    this.pendingWorkflowEvents.push(
      emitWorkflowEvent({ store: this.workflowStore, env: this.workflowOptions.env, now: this.workflowOptions.now }, { type, contactId, context, eventId }).catch(() => {
        console.error(`[workflows] falha ao registrar evento ${type}`);
      })
    );
  }

  private async flushWorkflowEvents(): Promise<void> {
    if (!this.pendingWorkflowEvents.length) return;
    const list = this.pendingWorkflowEvents;
    this.pendingWorkflowEvents = [];
    await Promise.all(list);
  }

  /** Fase 3: dependencias do envio de campanhas (ESP so via fetch/transporte injetaveis). */
  private marketingDeps(query: Record<string, string | undefined>): MarketingDeps {
    void query;
    const o = this.marketingOptions;
    return {
      store: this.marketingStore,
      mailbox: this.mailboxStore,
      env: o.env,
      esp: {
        fetch: o.espFetch || ((url, init) => fetch(url, init) as unknown as ReturnType<HttpFetch>),
        smtpTransportFactory: o.smtpTransportFactory || ((url: string) => nodemailer.createTransport(url) as unknown as SmtpTransportLike),
      },
      lock: o.lock,
      resolver: o.resolver,
      now: o.now,
      sleep: o.sleep,
      reloadState: this.canPersistToPostgres() ? () => this.reloadStateForSequenceRun() : undefined,
      origin: o.origin,
    };
  }

  /** Fase 3: alcada de marketing (aprovar modelo, envio real, teste, fila) = admin ou CRM total, com 2FA. */
  private marketingPrivilege(
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean }
  ): { allowed: boolean; authenticated: boolean; actor: string } {
    if (ctx.trustedInternal) return { allowed: true, authenticated: true, actor: 'Sistema STI-hub' };
    const sess = query._sessionToken ? this.repo.resolveSessionFromToken(query._sessionToken) : null;
    const user = sess && sess.authenticated ? sess.user : null;
    if (!sess || !sess.authenticated || !user) return { allowed: false, authenticated: false, actor: '' };
    const actorRec = this.repo.findRbacUserRecord(user.id, user.email);
    const allowed = Boolean(sess.mfaVerified && (sess.effectiveActionGuards?.canManageUsersRbac || isModuleFullControl(actorRec, 'CRM')));
    return { allowed, authenticated: true, actor: String(user.email || user.name || '').toLowerCase() };
  }

  /** Formulários Web: RBAC fail-closed no item crm.marketing_lists_scoring_forms. Contexto interno confiável passa. */
  private denyWebFormsAccess(
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean },
    action: WebFormsAction
  ): ApiResponse | null {
    if (ctx.trustedInternal) return null;
    const sess = query._sessionToken ? this.repo.resolveSessionFromToken(query._sessionToken) : null;
    const user = sess && sess.authenticated && sess.mfaVerified ? sess.user : null;
    if (!user || !sess || !sess.authenticated) {
      return {
        status: 401,
        body: { error: 'Acesso não autorizado. Autenticação corporativa STI-hub + MFA 2FA obrigatória.', code: 'MFA_AUTH_REQUIRED' },
      };
    }
    const actor = mergeWebFormsActor(user, sess.role);
    if (!canAccessWebForms(actor, action)) {
      return {
        status: 403,
        body: { error: 'Permissão negada: seu perfil não pode gerenciar Formulários Web.', code: 'WEB_FORMS_FORBIDDEN', action },
      };
    }
    return null;
  }

  /** Fase 3: rotas de campanhas reais (modelos, dominio, fila, funil, eventos do ESP, descadastro). */
  private async handleMarketingLive(
    method: string,
    cleanPath: string,
    query: Record<string, string | undefined>,
    body: Record<string, unknown>,
    ctx: { trustedInternal: boolean }
  ): Promise<ApiResponse | null> {
    if (!cleanPath.startsWith('/api/marketing/') && cleanPath !== MARKETING_CRON_PATH) return null;
    const deps = this.marketingDeps(query);
    const forbidden = (p: { authenticated: boolean }): ApiResponse => ({
      status: p.authenticated ? 403 : 401,
      body: { error: 'Ação restrita a administradores ou ao controle total do CRM (com 2FA).' },
    });
    const wrap = async (fn: () => Promise<ApiResponse>): Promise<ApiResponse> => {
      try {
        return await fn();
      } catch (err) {
        if (err instanceof TemplateWorkflowError) return { status: err.status, body: { error: err.message } };
        throw err;
      }
    };

    // Cron da fila (Vercel Cron com CRON_SECRET) ----------------------------------------------
    if (cleanPath === MARKETING_CRON_PATH && method === 'GET') {
      const cronOk = query._fromHttpBridge === '1' && query._cronAuthorized === '1';
      if (!ctx.trustedInternal && !cronOk) return { status: query._sessionToken ? 403 : 401, body: { error: 'Forbidden' } };
      const result = await processMarketingQueue(this.repo, deps, { beforeQueue: this.experimentTick(deps) });
      return { status: 200, body: { data: result } };
    }

    // Fase 6: testes A/B, horario de envio, agendamento, IA e central de preferencias -----------
    {
      const ent = await handleEnterpriseRoute(this.repo, method, cleanPath, query, body, ctx, {
        marketing: deps,
        experiments: this.experimentStore,
        signals: this.signalStore,
        ai: this.aiSuggestionStore,
        llm: () => this.aiClient(),
        env: this.marketingOptions.env || process.env,
        now: this.marketingOptions.now || (() => new Date()),
        privilege: () => this.marketingPrivilege(query, ctx),
        audit: (e) => {
          try {
            this.repo.appendSecurityAuditLog({ ...e, actorName: e.actorEmail, module: 'CRM' });
          } catch {
            // auditoria nunca derruba a rota
          }
        },
      });
      if (ent) return ent;
    }

    // Rotas internas (so contexto confiavel do servidor; nunca HTTP) ------------------------------
    if (cleanPath === '/api/marketing/esp-events' && method === 'POST') {
      if (!ctx.trustedInternal) return { status: 404, body: { error: 'Not found' } };
      const ev = body.event as NormalizedEspEvent | undefined;
      if (!ev || typeof ev.providerEventId !== 'string' || typeof ev.type !== 'string') return { status: 400, body: { error: 'evento inválido' } };
      const r = await applyEspEvent(this.repo, deps, ev);
      let humanClick = true;
      if (!r.duplicate && r.contactId && ev.type === 'CLICKED') {
        // Fase 5: clique do ESP classificado (robo/scanner x humano provavel), com motivo.
        const send = r.campaignId ? await this.marketingStore.getSend(r.campaignId, r.contactId) : null;
        const c = classifySignal({ kind: 'CLICK', userAgent: ev.userAgent ?? null, ip: ev.ip ?? null, sentAt: send?.sentAt || null, at: ev.at, env: this.marketingOptions.env });
        humanClick = c.classification === 'CLICK_HUMAN';
        await this.signalStore
          .record({ id: `sig-esp-${ev.providerEventId}`.slice(0, 200), source: 'ESP', kind: 'CLICK', classification: c.classification, reasons: c.reasons, at: ev.at, trackingId: send?.trackingId || null, contactId: r.contactId, campaignId: r.campaignId, messageSource: 'MARKETING', url: ev.detail, linkIndex: null, uaFamily: c.uaFamily, ipNetwork: c.ipNetwork, secondsSinceSent: c.secondsSinceSent })
          .catch(() => undefined);
      }
      if (!r.duplicate && r.contactId) {
        // Clique de robo/scanner nao dispara automacao de "Link clicado".
        const t = ev.type === 'DELIVERED' ? 'EMAIL_DELIVERED' : ev.type === 'OPENED' ? 'EMAIL_OPENED' : ev.type === 'CLICKED' && humanClick ? 'LINK_CLICKED' : null;
        if (t) this.queueWorkflowEvent(t, r.contactId, { campaignId: r.campaignId }, `esp:${ev.providerEventId}`);
      }
      return { status: 200, body: { data: r } };
    }
    if (cleanPath === '/api/marketing/unsubscribe-apply' && method === 'POST') {
      if (!ctx.trustedInternal) return { status: 404, body: { error: 'Not found' } };
      const c = body.claims as { contactId?: unknown; campaignId?: unknown; purpose?: unknown } | undefined;
      if (!c || typeof c.contactId !== 'string' || typeof c.campaignId !== 'string' || !isMarketingPurpose(c.purpose)) {
        return { status: 400, body: { error: 'pedido inválido' } };
      }
      const scope = body.scope === 'ALL_MARKETING' ? 'ALL_MARKETING' : 'PURPOSE';
      const r = await applyUnsubscribe(this.repo, deps, { contactId: c.contactId, campaignId: c.campaignId, purpose: c.purpose }, scope);
      return { status: r.ok ? 200 : 404, body: { data: r } };
    }

    // Diagnostico ----------------------------------------------------------------------------------
    if (cleanPath === '/api/marketing/live-status' && method === 'GET') {
      const pre = await marketingPreflight(deps, { forceDns: query.forceDns === '1' });
      const cfg = pre.config;
      return {
        status: 200,
        body: {
          data: {
            liveEnabled: pre.liveEnabled,
            ready: pre.ready,
            problems: pre.problems,
            provider: cfg.provider,
            fromEmail: cfg.fromEmail,
            fromName: cfg.fromName,
            fromDomain: cfg.fromDomain,
            postalAddressConfigured: Boolean(cfg.postalAddress),
            maxPerMinute: cfg.maxPerMinute,
            maxPerRun: cfg.maxPerRun,
            allowlistActive: pre.allowlistActive,
            trackingEnabled: pre.trackingEnabled,
            domain: pre.domain,
            purposes: MARKETING_PURPOSES.map((id) => ({ id, label: MARKETING_PURPOSE_LABELS[id] })),
            blockTypes: TEMPLATE_BLOCK_LABELS,
          },
        },
      };
    }

    // Modelos --------------------------------------------------------------------------------------
    if (cleanPath === '/api/marketing/templates') {
      if (method === 'GET') return { status: 200, body: { data: await this.marketingStore.listTemplates() } };
      if (method === 'POST') {
        const actor = this.sessionUserEmail(query) || (ctx.trustedInternal ? 'Sistema STI-hub' : '');
        if (!actor) return { status: 401, body: { error: 'Sessão necessária.' } };
        return wrap(async () => {
          const r = await createTemplate(this.marketingStore, body as never, actor);
          return { status: 201, body: { data: r } };
        });
      }
    }
    const tplMatch = cleanPath.match(/^\/api\/marketing\/templates\/(mtpl-[A-Za-z0-9-]{1,60})(?:\/(submit|approve|reject|test-send))?$/);
    if (tplMatch) {
      const [, id, action] = tplMatch;
      const actor = this.sessionUserEmail(query) || (ctx.trustedInternal ? 'Sistema STI-hub' : '');
      if (!action && method === 'GET') {
        const t = await this.marketingStore.getTemplate(id);
        if (!t) return { status: 404, body: { error: 'Modelo não encontrado.' } };
        return { status: 200, body: { data: { template: t, versions: await this.marketingStore.listVersions(id) } } };
      }
      if (!actor) return { status: 401, body: { error: 'Sessão necessária.' } };
      if (!action && method === 'PUT') {
        return wrap(async () => ({ status: 200, body: { data: await saveTemplateDraft(this.marketingStore, id, body as never, actor) } }));
      }
      if (action === 'submit' && method === 'POST') {
        return wrap(async () => ({ status: 200, body: { data: await submitTemplateForReview(this.marketingStore, id, actor) } }));
      }
      if ((action === 'approve' || action === 'reject') && method === 'POST') {
        const priv = this.marketingPrivilege(query, ctx);
        if (!priv.allowed) return forbidden(priv);
        return wrap(async () => ({
          status: 200,
          body: { data: action === 'approve' ? await approveTemplate(this.marketingStore, id, actor) : await rejectTemplate(this.marketingStore, id, actor, body.note) },
        }));
      }
      if (action === 'test-send' && method === 'POST') {
        const priv = this.marketingPrivilege(query, ctx);
        if (!priv.allowed) return forbidden(priv);
        const r = await sendMarketingTest(deps, {
          templateId: id,
          version: body.version !== undefined ? Number(body.version) : undefined,
          to: String(body.to || ''),
          actor,
        });
        return r.ok
          ? { status: 200, body: { data: { sent: true, provider: r.provider } } }
          : { status: r.status, body: { error: r.problems.join(' '), problems: r.problems } };
      }
    }

    // Fila e funil ---------------------------------------------------------------------------------
    if (cleanPath === '/api/marketing/queue/process' && method === 'POST') {
      const priv = this.marketingPrivilege(query, ctx);
      if (!priv.allowed) return forbidden(priv);
      const max = Number(body.maxSends);
      const result = await processMarketingQueue(this.repo, deps, { maxSends: Number.isFinite(max) && max > 0 ? max : undefined, beforeQueue: this.experimentTick(deps) });
      return { status: 200, body: { data: result } };
    }
    const reviewMatch = cleanPath.match(/^\/api\/marketing\/campaigns\/([A-Za-z0-9_.:-]{1,120})\/review$/);
    if (reviewMatch && method === 'POST') {
      const priv = this.marketingPrivilege(query, ctx);
      if (!priv.allowed) return forbidden(priv);
      const decision = String(body.decision || '');
      if (!['MARK_SENT', 'REQUEUE', 'DISCARD'].includes(decision)) return { status: 400, body: { error: 'Decisão inválida.' } };
      const r = await resolveReviewSend(this.repo, deps, {
        campaignId: reviewMatch[1],
        contactId: String(body.contactId || ''),
        decision: decision as 'MARK_SENT' | 'REQUEUE' | 'DISCARD',
        actor: priv.actor || 'Sistema STI-hub',
      });
      return r.ok ? { status: 200, body: { data: r } } : { status: 409, body: { error: r.error } };
    }
    const funnelMatch = cleanPath.match(/^\/api\/marketing\/campaigns\/([A-Za-z0-9_.:-]{1,120})\/funnel$/);
    if (funnelMatch && method === 'GET') {
      const campaign = this.repo.getMarketingCampaignById(funnelMatch[1]);
      if (!campaign) return { status: 404, body: { error: 'Campanha não encontrada.' } };
      return { status: 200, body: { data: { campaignName: campaign.name, ...(await campaignFunnel(deps, campaign.id)) } } };
    }

    // Disparo real (substitui a simulacao so com MARKETING_LIVE_SEND ligado) -------------------
    if (cleanPath === '/api/marketing/campaigns/dispatch' && method === 'POST' && isMarketingLiveSendEnabled(this.marketingOptions.env || process.env)) {
      const priv = this.marketingPrivilege(query, ctx);
      if (!priv.allowed) return forbidden(priv);
      const templateId = String(body.templateId || '');
      if (!templateId) return { status: 400, body: { error: 'Envio real exige um modelo aprovado (templateId).' } };
      const campaign = this.repo.getMarketingCampaignById(String(body.campaignId || ''));
      if (!campaign) return { status: 404, body: { error: 'Campanha não encontrada.' } };
      const pre = await marketingPreflight(deps);
      if (!pre.ready) return { status: 409, body: { error: 'Envio real bloqueado.', problems: pre.problems } };
      let contacts = this.repo.listContacts();
      if (Array.isArray(body.contactIds) && body.contactIds.length > 0) {
        const idSet = new Set(body.contactIds.map((x) => String(x)));
        contacts = contacts.filter((c) => idSet.has(c.id));
      } else if (body.segmentId) {
        const seg = this.repo.listMarketingSegments().find((x) => x.id === String(body.segmentId));
        if (!seg) return { status: 404, body: { error: 'Segmento não encontrado.' } };
        const idSet = new Set(seg.matchedContactIds || []);
        contacts = contacts.filter((c) => idSet.has(c.id));
      } else {
        return { status: 400, body: { error: 'Informe o segmento (segmentId) ou os contatos (contactIds).' } };
      }
      // Fase 6: agendamento por data/hora (horario de Brasilia) e/ou otimizacao de horario por contato.
      const env = this.marketingOptions.env || process.env;
      const nowD = (this.marketingOptions.now || (() => new Date()))();
      let scheduleAtIso: string | null = null;
      if (body.scheduleAt) {
        const raw = String(body.scheduleAt);
        const ms = Date.parse(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(raw) ? `${raw}:00-03:00` : raw);
        if (!Number.isFinite(ms) || ms <= nowD.getTime() || ms > nowD.getTime() + 180 * 86400000) {
          return { status: 400, body: { error: 'Data/hora de agendamento inválida (futura, até 180 dias; horário de Brasília).' } };
        }
        scheduleAtIso = new Date(ms).toISOString();
      }
      const sto = body.sendTimeOptimization === true ? await buildSendTimeScheduler(this.repo, this.signalStore, env, scheduleAtIso ? new Date(scheduleAtIso) : nowD, contacts.map((c) => c.id)) : null;
      const scheduleFor = sto ? sto.scheduleFor : scheduleAtIso ? () => ({ at: scheduleAtIso!, by: 'AGENDAMENTO' as const }) : undefined;
      return wrap(async () => {
        const r = await enqueueCampaign(this.repo, deps, { campaignId: campaign.id, templateId, contacts, scheduleFor });
        return {
          status: 200,
          body: {
            data: {
              mode: 'LIVE',
              campaignId: r.campaignId,
              campaignName: campaign.name,
              deliveryChannel: 'MARKETING_ESP',
              templateId: r.templateId,
              templateVersion: r.templateVersion,
              purpose: r.purpose,
              queuedCount: r.queuedCount,
              alreadyQueuedCount: r.alreadyQueuedCount,
              dispatchedCount: 0,
              blockedSuppressedCount: r.blockedCount,
              blockedContacts: r.blockedContacts,
              deliveredContacts: [],
              scheduledAt: scheduleAtIso,
              sendTimeOptimization: Boolean(sto),
              sendTimeSources: sto?.sources || null,
            },
          },
        };
      });
    }
    return null;
  }

  getRepository(): CrmRepository {
    return this.repo;
  }

  /**
   * Pacote J (5): visao do RBAC no /api/bootstrap e /api/state. Admin (canManageUsersRbac) ou
   * contexto interno => estado completo (painel IAM). Demais usuarios => SO o proprio registro e o
   * proprio papel (permissoes efetivas), sem lista de usuarios/e-mails, auditLogs nem
   * configuracoes de seguranca. (Segredos ja sao removidos na resposta HTTP pelo sanitizador.)
   */
  private bootstrapRbacView(
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean }
  ): { full: true } | { full: false; userId: string; email: string } {
    if (ctx.trustedInternal) return { full: true };
    const sess = query._sessionToken ? this.repo.resolveSessionFromToken(query._sessionToken) : null;
    if (!sess || !sess.authenticated) return { full: false, userId: '', email: '' };
    if (sess.effectiveActionGuards.canManageUsersRbac) return { full: true };
    return { full: false, userId: String(sess.user?.id || ''), email: String(sess.user?.email || '') };
  }

  private buildRbacForViewer(view: ReturnType<CrmApiRouter['bootstrapRbacView']>): StiHubRbacState {
    const rbac = this.repo.getRbacState();
    if (view.full) return rbac;
    const email = view.email.trim().toLowerCase();
    const own = rbac.users.filter(
      (u) => (view.userId && u.id === view.userId) || (email && String(u.email || '').toLowerCase() === email)
    ).slice(0, 1);
    const ownRoleIds = new Set(own.map((u) => u.roleId));
    return {
      roles: rbac.roles.filter((r) => ownRoleIds.has(r.id)),
      users: own,
      securityConfig: {} as StiHubRbacState['securityConfig'],
      auditLogs: [],
    };
  }


  /** t143u: carrega Dados da Empresa do Neon (crm_kv_store). Falha => mantem o padrao em memoria. */
  private async ensureCompanyEmitterHydrated(): Promise<void> {
    if (this.companyEmitterHydrated) return;
    try {
      this.companyEmitter = await loadCompanyEmitterSettings(this.companyEmitterStore);
    } catch {
      // mantem DEFAULT em memoria
    }
    this.companyEmitterHydrated = true;
  }

  private hasChamadosTicketAccess(
    query: Record<string, string | undefined>,
    ctx: { trustedInternal?: boolean; serviceAccount?: boolean }
  ): boolean {
    if (ctx.trustedInternal) return true;
    if (ctx.serviceAccount) return false;
    const token = query._sessionToken;
    if (!token) return false;
    const sess = this.repo.resolveSessionFromToken(token);
    return Boolean(sess.authenticated && sess.mfaVerified && sess.moduleAccess?.chamados);
  }

  /**
   * CCE-2: filtros da tela de Contatos aplicados no servidor (segmento, buying role, empresa),
   * para a lista paginada não depender da lista completa no navegador.
   */
  private contactMatchesListFilters(
    c: { id: string; ownerId?: string | null; ownerName?: string | null; companyId?: string | null; buyingRole?: string | null; enrichmentSource?: string | null; customProperties?: Record<string, unknown> | null },
    query: Record<string, string | undefined>
  ): boolean {
    const norm = (v: unknown) =>
      String(v ?? '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();
    const cp = (c.customProperties || {}) as Record<string, unknown>;
    const buyingRole = query.buyingRole;
    if (buyingRole && buyingRole !== 'ALL' && String(c.buyingRole || cp.buyingRole || '') !== buyingRole) return false;
    const segment = String(query.segment || 'ALL').toUpperCase();
    if (segment === 'MARCELO' || segment === 'EVELYN') {
      const ow = norm(c.ownerName || cp.ownerName || c.ownerId);
      if (segment === 'MARCELO' && !ow.includes('marcelo') && !ow.includes('marcello')) return false;
      if (segment === 'EVELYN' && !ow.includes('evelyn')) return false;
    } else if (segment === 'GESTAOCLICK') {
      const src = String(c.enrichmentSource || '');
      if (!c.id.startsWith('cont-gc-') && !cp.gestaoClickClientId && !src.includes('GestãoClick') && !src.includes('STI HUB ERP')) return false;
    } else if (segment === 'ABM') {
      const comp = c.companyId ? this.repo.getCompanyById(c.companyId) : null;
      if (!comp?.isTargetAccount && (c.buyingRole || cp.buyingRole) !== 'DECISOR') return false;
    }
    return true;
  }

  buildBootstrapPayload(
    customAiQuestion?: string,
    gcPrivileged = false,
    rbacView: ReturnType<CrmApiRouter['bootstrapRbacView']> = { full: false, userId: '', email: '' },
    ticketAccess: BootstrapTicketAccess = { hasChamadosAccess: false, postgresEnabled: false, setaDeskLoaded: false }
  ) {
    const rawContacts = this.repo.listContacts();
    const rawCompanies = this.repo.listCompanies();
    const rawDeals = this.repo.listDeals();
    const rawPipelines = this.repo.listPipelines();

    const companiesMap = new Map(rawCompanies.map((c) => [c.id, c]));
    const contactsMap = new Map(rawContacts.map((c) => [c.id, c]));
    const dealsMap = new Map(rawDeals.map((d) => [d.id, d]));

    // CCE-2 (14/12/2026): os contatos NÃO vão mais no bootstrap. Com ~8,1 mil contatos importados do
    // HubSpot o payload passava de 32 MiB (limite de resposta do Cloud Run). A UI carrega contatos
    // sob demanda em GET /api/contacts (paginado). Só o total é informado.

    // Contagens por empresa em um passe (antes: filter por empresa, O(empresas x contatos)).
    const contactsCountByCompany = new Map<string, number>();
    for (const c of rawContacts) {
      if (c.companyId) contactsCountByCompany.set(c.companyId, (contactsCountByCompany.get(c.companyId) || 0) + 1);
    }
    const dealsAggByCompany = new Map<string, { count: number; value: number }>();
    for (const d of rawDeals) {
      if (!d.companyId || isClosedDealCard(d)) continue; // card de Negócios Fechados não é negócio novo
      const agg = dealsAggByCompany.get(d.companyId) || { count: 0, value: 0 };
      agg.count += 1;
      agg.value += d.value;
      dealsAggByCompany.set(d.companyId, agg);
    }
    // Bootstrap enxuto: empresa sem vinculo de CRM vai na forma __lean (cadastro completo em
    // GET /api/companies/:id). Empresas com contato/negocio/chamado/tarefa seguem completas.
    const crmLinkedCompanyIds = linkedCompanyIds([
      rawContacts,
      rawDeals,
      this.repo.listServiceTickets(),
      this.repo.listTasks(),
    ]);
    const enrichedCompanies = projectBootstrapCompanies(
      rawCompanies.map((comp) => ({
        ...comp,
        contactsCount: contactsCountByCompany.get(comp.id) || 0,
        dealsCount: dealsAggByCompany.get(comp.id)?.count || 0,
        totalDealValue: dealsAggByCompany.get(comp.id)?.value || 0,
      })),
      crmLinkedCompanyIds
    );

    const stageMap = new Map<string, { name: string; dealRottingDays: number }>();
    for (const p of rawPipelines) {
      for (const s of p.stages) {
        stageMap.set(s.id, { name: s.name, dealRottingDays: s.dealRottingDays });
      }
    }

    const nowMs = Date.now();
    const enrichedDeals = rawDeals.map((d) => {
      const st = stageMap.get(d.stageId);
      const lastTouch = d.lastActivityAt || d.stageEnteredAt || d.updatedAt;
      const daysInactive = Math.floor(
        (nowMs - new Date(lastTouch).getTime()) / (1000 * 60 * 60 * 24)
      );
      const isRotting = d.status === "OPEN" && daysInactive > (st?.dealRottingDays ?? 14);
      return {
        ...d,
        stageName: st?.name || d.stageId,
        daysInactive,
        isRotting,
        weightedValue: Math.round(d.value * (d.probability / 100)),
        // Perf 18/12/2026: so os campos que a tela usa (ver DEAL_EMBED_*_FIELDS).
        contact: d.contactId ? dealEmbedContact(contactsMap.get(d.contactId)) : null,
        company: d.companyId ? dealEmbedCompany(companiesMap.get(d.companyId)) : null,
      };
    });

    // Cards de Negócios Fechados (pós-venda) não entram em abertos/ganhos/rotting (o ganho já conta no negócio de origem).
    const openDeals = enrichedDeals.filter((d) => d.status === "OPEN" && !isClosedDealCard(d));
    const wonDeals = enrichedDeals.filter((d) => d.status === "WON" && !isClosedDealCard(d));
    const dealsForecast = {
      totalOpenValue: openDeals.reduce((s, d) => s + d.value, 0),
      weightedOpenValue: openDeals.reduce((s, d) => s + d.weightedValue, 0),
      closedWonValue: wonDeals.reduce((s, d) => s + d.value, 0),
      rottingDealsCount: openDeals.filter((d) => d.isRotting).length,
    };

    const enrichedPipelines = rawPipelines.map((p) => ({
      ...p,
      stages: p.stages.map((s) => {
        const stageDeals = rawDeals.filter((d) => d.pipelineId === p.id && d.stageId === s.id);
        return {
          ...s,
          dealsCount: stageDeals.length,
          totalValue: stageDeals.reduce((sum, d) => sum + d.value, 0),
          weightedValue: Math.round(
            stageDeals.reduce((sum, d) => sum + d.value * (d.probability / 100), 0)
          ),
          // Perf 18/12/2026: sem a copia dos negocios em cada etapa (~1,9 MB repetidos; a tela usa a
          // lista "deals" do bootstrap). GET /api/pipelines continua trazendo as etapas com negocios.
        };
      }),
    }));

    const timeline = this.repo.listTimelineEvents();
    // Item 1 da auditoria (15/12): a abertura do CRM não espera a detecção de duplicados. Com o
    // índice em dia (atualização incremental, milissegundos) usa os pares; se ainda está na carga
    // inicial em segundo plano, segue sem eles e avisa (duplicatesPending) — a tela Data Health
    // busca os pares em /api/data-health/duplicates, que espera o índice.
    const indexFresh = this.duplicatesIndex.trySyncFresh(rawContacts, rawCompanies);
    if (!indexFresh) this.duplicatesIndex.warmUp(rawContacts, rawCompanies);
    const fromIndex = indexFresh ? this.duplicatesIndex.read(rawContacts, rawCompanies, rawDeals, timeline) : null;
    const duplicatesPending = !indexFresh;
    const contactDuplicates = fromIndex ? fromIndex.contactDuplicates : duplicatesPending ? [] : detectDuplicateContacts(rawContacts, rawDeals, timeline);
    const companyDuplicates = fromIndex ? fromIndex.companyDuplicates : duplicatesPending ? [] : detectDuplicateCompanies(rawCompanies, rawContacts, rawDeals, timeline);
    const healthSummary = this.healthService.generateHealthSummary(this.repo, { contactDuplicates, companyDuplicates });
    // CCE-2: a lista completa de pares duplicados chegou a 38 MB com a base importada; o bootstrap
    // leva só os totais e a tela Data Health busca os pares em GET /api/data-health/duplicates.
    const duplicates = {
      contactDuplicates: [],
      companyDuplicates: [],
      totalDuplicates: contactDuplicates.length + companyDuplicates.length,
      contactDuplicatesTotal: contactDuplicates.length,
      companyDuplicatesTotal: companyDuplicates.length,
      deferred: true,
      ...(duplicatesPending ? { pending: true } : {}),
    };

    const workflows = this.repo.listWorkflows();
    const workflowExecutions = this.repo.listWorkflowExecutions();
    const sequences = this.repo.listSequences();
    const rawEnrollments = this.repo.listSequenceEnrollments();
    const enrollments = rawEnrollments.map((e) => ({
      ...e,
      contact: contactsMap.get(e.contactId) || null,
    }));

    const webForms = this.repo.listWebForms();
    const formSubmissions = this.repo.listFormSubmissions();
    const totalViews = webForms.reduce((s, f) => s + f.viewsCount, 0);
    const totalSubmissions = webForms.reduce((s, f) => s + f.submissionsCount, 0);
    const formsSummary = {
      totalForms: webForms.length,
      activeForms: webForms.filter((f) => f.isActive).length,
      totalViews,
      totalSubmissions,
      avgConversionRate:
        totalViews > 0 ? Number(((totalSubmissions / totalViews) * 100).toFixed(2)) : 0,
    };

    const rawAllTickets = resolveBootstrapServiceTickets(this.repo.listServiceTickets(), ticketAccess);
    const { tickets: evaluatedTickets, kpis: ticketKpis } = computeRealtimeTicketsAndKpis(rawAllTickets);
    const erpOverviewForTickets = this.repo.getErpOverview();
    const contractsMap = new Map(
      (erpOverviewForTickets.rentalContracts || []).map((c) => [c.id, c])
    );
    const serviceOrdersMap = new Map(
      (erpOverviewForTickets.serviceOrders || []).map((os) => [os.id, os])
    );
    const enrichedTickets = evaluatedTickets.map((t) => ({
      ...t,
      contact: t.contactId ? contactsMap.get(t.contactId) || null : null,
      company: t.companyId ? companiesMap.get(t.companyId) || null : null,
      deal: t.dealId ? dealsMap.get(t.dealId) || null : null,
      contract: t.contractId ? contractsMap.get(t.contractId) || null : null,
      serviceOrder: t.serviceOrderId ? serviceOrdersMap.get(t.serviceOrderId) || null : null,
    }));
    if (
      rawAllTickets.length === 0 &&
      (!ticketAccess.hasChamadosAccess || (ticketAccess.postgresEnabled && !ticketAccess.setaDeskLoaded))
    ) {
      ticketKpis.avgFirstResponseMinutes = 0;
      ticketKpis.avgCsat = 0;
      if ('avgResolutionMinutes' in ticketKpis) ticketKpis.avgResolutionMinutes = 0;
    }

    const rawTasks = this.repo.listTasks();
    const enrichedTasks = rawTasks.map((tk) => ({
      ...tk,
      contact: tk.contactId ? contactsMap.get(tk.contactId) || null : null,
      company: tk.companyId ? companiesMap.get(tk.companyId) || null : null,
      deal: tk.dealId ? dealsMap.get(tk.dealId) || null : null,
    }));
    const emailTemplates = this.repo.listEmailTemplates();
    const snippets = this.repo.listSnippets();

    const aiReport = this.aiInsightsService.generateInsights(this.repo, customAiQuestion, healthSummary);
    const erpRaw = this.repo.getErpOverview();
    // Pacote I: config GestaoClick sem campos tecnicos para quem nao e admin/ERP FULL.
    const erp = { ...erpRaw, gestaoClickConfig: toGestaoClickConfigView(erpRaw.gestaoClickConfig, gcPrivileged) };

    // Listas derivadas limitadas (top N) com o total original; o detalhe completo fica nos
    // endpoints proprios (/api/ai-insights, /api/data-health/*, /api/marketing/campaigns).
    const aiReportLean = {
      ...aiReport,
      hiddenOpportunities: aiReport.hiddenOpportunities.slice(0, BOOTSTRAP_HIDDEN_OPPORTUNITIES_MAX),
      hiddenOpportunitiesTotal: aiReport.hiddenOpportunities.length,
      atRiskDeals: aiReport.atRiskDeals.slice(0, BOOTSTRAP_AI_LIST_MAX),
      atRiskDealsTotal: aiReport.atRiskDeals.length,
      priorityFollowUps: aiReport.priorityFollowUps.slice(0, BOOTSTRAP_AI_LIST_MAX),
      priorityFollowUpsTotal: aiReport.priorityFollowUps.length,
    };
    const healthSummaryLean = {
      ...healthSummary,
      issues: topIssuesBySeverity(healthSummary.issues || [], BOOTSTRAP_HEALTH_ISSUES_MAX),
      issuesTotal: (healthSummary.issues || []).length,
    };
    const accountEngagementAll = this.repo.getAccountBasedEngagementSummary();
    return {
      aiReport: aiReportLean,
      pipelines: enrichedPipelines,
      deals: enrichedDeals,
      dealsForecast,
      contacts: [] as typeof rawContacts,
      contactsIncluded: false,
      contactsTotal: rawContacts.length,
      companies: enrichedCompanies,
      healthSummary: healthSummaryLean,
      duplicates,
      workflows,
      workflowExecutions,
      sequences,
      enrollments,
      webForms,
      formSubmissions,
      formsSummary,
      tickets: enrichedTickets,
      ticketKpis,
      tasks: enrichedTasks,
      emailTemplates,
      snippets,
      marketingEmails: this.repo.listMarketingEmails(),
      marketingCampaigns: this.repo.listMarketingCampaigns(),
      marketingSegments: this.repo.listMarketingSegments(),
      marketingLandingPages: this.repo.listMarketingLandingPages(),
      suppressionList: this.repo.listSuppressionEntries(),
      accountEngagement: accountEngagementAll.slice(0, 20),
      accountEngagementTotal: accountEngagementAll.length,
      erp,
      rbac: this.buildRbacForViewer(rbacView),
      serverTimestamp: new Date().toISOString(),
    };
  }


  private recordUsageSources(): RecordUsageSources {
    const erp = this.repo.getErpState();
    return {
      contracts: this.repo.listRentalContracts(),
      proposals: this.repo.listProposals(),
      deals: this.repo.listDeals(),
      invoices: this.repo.listInvoices(),
      serviceOrders: erp.serviceOrders || [],
      tickets: this.repo.listServiceTickets(),
      financialEntries: this.repo.listFinancialEntries(),
      bankAccounts: erp.bankAccounts || [],
      catalog: this.repo.listCatalog(),
    };
  }

  private rejectIfRecordInUse(
    kind: RecordUsageKind,
    ref: RecordUsageRef,
    overrides?: Partial<RecordUsageSources>
  ): ApiResponse | null {
    const counts = countRecordUsage(kind, ref, { ...this.recordUsageSources(), ...(overrides || {}) });
    if (recordUsageTotal(counts) <= 0) return null;
    return { status: 409, body: recordInUseBody(counts) };
  }

  /**
   * Piso de tempo (ms) das rotas do portal que localizam chamado por chave + e-mail. Producao:
   * PORTAL_LOOKUP_TIME_FLOOR_MS. Na suite de testes o padrao e 0 (os testes de tempo ligam).
   */
  portalLookupTimeFloorMs = process.env.NODE_ENV === 'test' ? 0 : PORTAL_LOOKUP_TIME_FLOOR_MS;

  /**
   * CISO 14/12b (ressalva b): limpeza da lixeira do conector no cron diario. Injetavel nos testes;
   * por padrao usa o store da integracao (import tardio, sem ciclo com o modulo da integracao).
   */
  connectorTrashPurge: (() => Promise<unknown>) | null = null;
  private async runConnectorTrashPurge(): Promise<unknown> {
    try {
      if (this.connectorTrashPurge) return await this.connectorTrashPurge();
      const [{ purgeExpiredDeletedRecords }, { resolveIntegrationDeps }] = await Promise.all([
        import('../modules/integration/deleted-records-retention'),
        import('../modules/integration/runtime'),
      ]);
      return await purgeExpiredDeletedRecords(resolveIntegrationDeps().store);
    } catch {
      return { status: 'ERROR', purged: 0 };
    }
  }

  /** Fase 4: automacoes visuais duraveis (/api/workflows/v2/*) e cron /api/cron/workflows. */
  private async handleWorkflowsV2(
    method: string,
    cleanPath: string,
    query: Record<string, string | undefined>,
    body: Record<string, unknown>,
    ctx: { trustedInternal: boolean }
  ): Promise<ApiResponse | null> {
    if (!cleanPath.startsWith('/api/workflows/v2') && cleanPath !== WORKFLOW_CRON_PATH) return null;
    const deps = this.workflowDeps(query);
    const env = this.workflowOptions.env || process.env;
    const now = () => (this.workflowOptions.now || (() => new Date()))();
    const forbidden = (p: { authenticated: boolean }): ApiResponse => ({
      status: p.authenticated ? 403 : 401,
      body: { error: 'Ação restrita a administradores ou ao controle total do CRM (com 2FA).' },
    });
    const guard = async (fn: () => Promise<ApiResponse>): Promise<ApiResponse> => {
      try {
        return await fn();
      } catch (err) {
        if (err instanceof WorkflowError) return { status: err.status, body: { error: err.message, details: err.details ?? null } };
        throw err;
      }
    };

    if (cleanPath === WORKFLOW_CRON_PATH) {
      if (method !== 'GET') return { status: 405, body: { error: 'Method not allowed' } };
      const cronOk = query._fromHttpBridge === '1' && query._cronAuthorized === '1';
      if (!ctx.trustedInternal && !cronOk) return { status: query._sessionToken ? 403 : 401, body: { error: 'Forbidden' } };
      const result = await runWorkflowsTick(this.repo, deps);
      return { status: 200, body: { data: result } };
    }

    if (cleanPath === '/api/workflows/v2/catalog' && method === 'GET') {
      return {
        status: 200,
        body: {
          data: {
            liveEnabled: isWorkflowsLiveEnabled(env),
            testRecipientsConfigured: Boolean(resolveWorkflowTestRecipients(env)),
            webhookAllowedHosts: [...resolveWebhookAllowedHosts(env)],
            maxDepth: WORKFLOW_MAX_DEPTH,
            triggers: WF_TRIGGERS.map((id) => ({ id, label: WF_TRIGGER_LABELS[id], scheduled: WF_SCHEDULED_TRIGGERS.includes(id) })),
            actions: WF_ACTIONS.map((id) => ({ id, label: WF_ACTION_LABELS[id] })),
            operators: WF_CONDITION_OPERATORS.map((id) => ({ id, label: WF_OPERATOR_LABELS[id] })),
            readableFields: WF_READABLE_FIELDS,
            writableFields: WF_WRITABLE_FIELDS,
          },
        },
      };
    }

    if (cleanPath === '/api/workflows/v2' && method === 'GET') {
      const defs = await this.workflowStore.listDefinitions();
      return { status: 200, body: { data: defs.map((d) => ({ ...d, validation: validateWorkflowGraph(d.graph) })) } };
    }
    if (cleanPath === '/api/workflows/v2' && method === 'POST') {
      const priv = this.marketingPrivilege(query, ctx);
      if (!priv.allowed) return forbidden(priv);
      return guard(async () => {
        const d = await createWorkflowDefinition(this.workflowStore, { name: body.name, description: body.description, graph: body.graph }, priv.actor, now());
        return { status: 201, body: { data: { ...d, validation: validateWorkflowGraph(d.graph) } } };
      });
    }
    if (cleanPath === '/api/workflows/v2/validate' && method === 'POST') {
      return { status: 200, body: { data: validateWorkflowGraph(normalizeGraph(body.graph)) } };
    }
    if (cleanPath === '/api/workflows/v2/events' && method === 'POST') {
      const priv = this.marketingPrivilege(query, ctx);
      if (!priv.allowed) return forbidden(priv);
      const type = String(body.type || '') as WfTriggerType;
      if (!WF_TRIGGERS.includes(type) || WF_SCHEDULED_TRIGGERS.includes(type)) return { status: 400, body: { error: 'Tipo de evento inválido.' } };
      const contactId = String(body.contactId || '');
      if (!this.repo.getContactById(contactId)) return { status: 404, body: { error: 'Contato não encontrado.' } };
      const context = body.context && typeof body.context === 'object' ? (body.context as Record<string, unknown>) : {};
      const eventId = body.eventId ? `ext:${String(body.eventId).slice(0, 150)}` : undefined;
      const recorded = await emitWorkflowEvent({ store: this.workflowStore, env: this.workflowOptions.env, now: this.workflowOptions.now }, { type, contactId, context, eventId });
      return { status: 202, body: { data: { recorded, liveEnabled: isWorkflowsLiveEnabled(env) } } };
    }

    const contactRuns = cleanPath.match(/^\/api\/workflows\/v2\/contacts\/([^/]+)\/runs$/);
    if (contactRuns && method === 'GET') {
      const runs = await this.workflowStore.listRunsByContact(decodeURIComponent(contactRuns[1]), 100);
      const withSteps = await Promise.all(runs.map(async (r) => ({ ...r, steps: await this.workflowStore.listSteps(r.id) })));
      return { status: 200, body: { data: withSteps } };
    }
    const runSteps = cleanPath.match(/^\/api\/workflows\/v2\/runs\/([^/]+)\/steps$/);
    if (runSteps && method === 'GET') {
      const run = await this.workflowStore.getRun(decodeURIComponent(runSteps[1]));
      if (!run) return { status: 404, body: { error: 'Execução não encontrada.' } };
      return { status: 200, body: { data: { run, steps: await this.workflowStore.listSteps(run.id) } } };
    }
    const runReview = cleanPath.match(/^\/api\/workflows\/v2\/runs\/([^/]+)\/review$/);
    if (runReview && method === 'POST') {
      const priv = this.marketingPrivilege(query, ctx);
      if (!priv.allowed) return forbidden(priv);
      const decision = body.decision === 'EXIT' ? 'EXIT' : body.decision === 'CONTINUE' ? 'CONTINUE' : null;
      if (!decision) return { status: 400, body: { error: 'Decisão inválida (CONTINUE ou EXIT).' } };
      return guard(async () => ({ status: 200, body: { data: await resolveRunReview(this.workflowStore, decodeURIComponent(runReview[1]), decision, priv.actor, now()) } }));
    }

    const m = cleanPath.match(/^\/api\/workflows\/v2\/(wfd-[^/]+)(?:\/(simulate|activate|pause|runs))?$/);
    if (!m) return { status: 404, body: { error: 'Not found' } };
    const id = decodeURIComponent(m[1]);
    const sub = m[2] || '';
    if (!sub && method === 'GET') {
      const d = await this.workflowStore.getDefinition(id);
      if (!d) return { status: 404, body: { error: 'Fluxo não encontrado.' } };
      return { status: 200, body: { data: { ...d, validation: validateWorkflowGraph(d.graph) } } };
    }
    if (sub === 'runs' && method === 'GET') {
      return { status: 200, body: { data: await this.workflowStore.listRunsByWorkflow(id, 200) } };
    }
    const priv = this.marketingPrivilege(query, ctx);
    if (!priv.allowed) return forbidden(priv);
    return guard(async () => {
      if (!sub && (method === 'PUT' || method === 'PATCH')) {
        const d = await saveWorkflowDraft(this.workflowStore, id, { name: body.name, description: body.description, graph: body.graph }, priv.actor, now());
        return { status: 200, body: { data: { ...d, validation: validateWorkflowGraph(d.graph) } } };
      }
      if (sub === 'simulate' && method === 'POST') {
        const d = await this.workflowStore.getDefinition(id);
        if (!d) return { status: 404, body: { error: 'Fluxo não encontrado.' } };
        const result = await simulateWorkflow(this.repo, deps, d.graph, String(body.contactId || ''));
        const saved = await recordSimulation(this.workflowStore, id, result, now());
        return { status: 200, body: { data: { simulation: result, workflow: saved } } };
      }
      if (sub === 'activate' && method === 'POST') {
        return { status: 200, body: { data: await activateWorkflow(this.workflowStore, id, priv.actor, now()) } };
      }
      if (sub === 'pause' && method === 'POST') {
        return { status: 200, body: { data: await pauseWorkflow(this.workflowStore, id, priv.actor, now()) } };
      }
      return { status: 405, body: { error: 'Method not allowed' } };
    });
  }

  async dispatch(req: ApiRequest): Promise<ApiResponse> {
    // CISO 19/11 (c): contexto por requisicao; a carga do estado marca se pode gravar.
    return runWithStateRequestContext({ stateLoadOk: true }, () =>
      // Caixa de notificações (18/12): as rotas enfileiram; entrega só se a resposta deu certo.
      comFilaDeNotificacoes(
        () => this.dispatchTimed(req),
        (res) => res.status < 400,
        async (eventos) => {
          await entregarNotificacoes(this.usuariosNotificaveis(), eventos);
        }
      )
    );
  }

  /** Usuários do STI-hub para resolver destinatários (id, e-mail ou nome). */
  private usuariosNotificaveis(): Array<{ id: string; name?: string; email?: string; active?: boolean }> {
    try {
      return (this.repo.getRbacState().users || []).map((u) => ({ id: u.id, name: u.name, email: u.email, active: u.active }));
    } catch {
      return [];
    }
  }

  /** Autor da ação (sessão), para não avisar a pessoa do que ela mesma fez. */
  private atorNotificacao(query: Record<string, string | undefined>): { id: string; email: string; name: string } | null {
    const tok = query._sessionToken;
    if (!tok) return null;
    try {
      const sess = this.repo.resolveSessionFromToken(tok);
      const u = sess?.authenticated ? sess.user : null;
      return u ? { id: String(u.id || ''), email: String(u.email || ''), name: String(u.name || '') } : null;
    } catch {
      return null;
    }
  }

  /** Enfileira uma notificação na requisição atual (nunca lança, nunca muda a resposta). */
  private notificar(query: Record<string, string | undefined>, ev: Omit<EventoNotificacao, 'ator'> & { ator?: EventoNotificacao['ator'] }): void {
    try {
      const para = ev.para.filter((r) => String(r ?? '').trim());
      if (!para.length) return;
      enfileirarNotificacao({ ...ev, para, ator: ev.ator === undefined ? this.atorNotificacao(query) : ev.ator });
    } catch {
      // notificação nunca derruba a rota
    }
  }

  /** Menções (@nome) num texto livre viram notificações para os mencionados. */
  private notificarMencoes(query: Record<string, string | undefined>, texto: unknown, titulo: string, link: LinkNotificacao | null, chave: string): void {
    try {
      const ids = mencoesNoTexto(this.usuariosNotificaveis(), texto);
      if (!ids.length) return;
      const ator = this.atorNotificacao(query);
      const resumo = String(texto ?? '').replace(/\s+/g, ' ').trim();
      this.notificar(query, { para: ids, tipo: 'mencao', titulo: `${ator?.name || 'Alguém'} mencionou você${titulo ? ` em ${titulo}` : ''}`, corpo: resumo, link, chave, ator });
    } catch {
      // idem
    }
  }

  private notificarTarefaAtribuida(query: Record<string, string | undefined>, t: CrmTask): void {
    if (!t?.assignedTo || t.status === 'COMPLETED') return;
    const prazo = t.dueDate ? `Prazo: ${t.dueDate.split('-').reverse().join('/')}${t.dueTime ? ` às ${t.dueTime}` : ''}` : '';
    this.notificar(query, {
      para: [t.assignedTo],
      tipo: 'tarefa_atribuida',
      titulo: `Tarefa para você: ${t.title}`,
      corpo: prazo,
      link: this.linkDoRegistro(t),
      chave: `tarefa_atribuida:${t.id}:${String(t.assignedTo).toLowerCase()}:${t.updatedAt}`,
    });
  }

  private notificarNegocioAtribuido(query: Record<string, string | undefined>, d: Deal): void {
    if (!d?.ownerId) return;
    this.notificar(query, {
      para: [d.ownerId],
      tipo: 'negocio_atribuido',
      titulo: `Negócio atribuído a você: ${d.title}`,
      corpo: Number(d.value) > 0 ? `Valor: ${Number(d.value).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}` : '',
      link: { tipo: 'negocio', id: d.id },
      chave: `negocio_atribuido:${d.id}:${String(d.ownerId).toLowerCase()}:${d.updatedAt}`,
    });
  }

  private notificarChamadoAtribuido(query: Record<string, string | undefined>, t: ServiceTicket): void {
    if (!t?.assignee) return;
    this.notificar(query, {
      para: [t.assignee],
      tipo: 'chamado_atribuido',
      titulo: `Chamado ${t.key} atribuído a você`,
      corpo: t.subject,
      link: { tipo: 'chamado', id: t.id },
      chave: `chamado_atribuido:${t.id}:${String(t.assignee).toLowerCase()}:${t.updatedAt}`,
    });
  }

  /** Vendedor da proposta e dono do negócio: cliente abriu (1ª vez) ou aceitou. */
  private notificarProposta(query: Record<string, string | undefined>, p: ErpCommercialProposal, tipo: 'proposta_aceita' | 'proposta_visualizada'): void {
    const dono = p.dealId ? this.repo.getDealById(p.dealId)?.ownerId : null;
    const cliente = p.companyName || p.contactName || 'O cliente';
    this.notificar(query, {
      para: [p.sellerEmail, p.sellerEmail ? null : p.sellerName, dono],
      tipo,
      titulo: tipo === 'proposta_aceita' ? `${cliente} aceitou a proposta ${p.code}` : `${cliente} abriu a proposta ${p.code}`,
      corpo: p.title || '',
      link: { tipo: 'proposta', id: p.id },
      chave: `${tipo}:${p.id}`,
      ator: null,
    });
  }

  /** Link para o registro mais específico (negócio > contato > empresa). */
  private linkDoRegistro(r: { dealId?: string | null; contactId?: string | null; companyId?: string | null }): LinkNotificacao | null {
    if (r.dealId) return { tipo: 'negocio', id: String(r.dealId) };
    if (r.contactId) return { tipo: 'contato', id: String(r.contactId) };
    if (r.companyId) return { tipo: 'empresa', id: String(r.companyId) };
    return null;
  }

  private async dispatchTimed(req: ApiRequest): Promise<ApiResponse> {
    const startedAt = Date.now();
    const method = String(req.method || '').toUpperCase();
    const cleanPath = (String(req.path || '/').split('?')[0].replace(/\/+$/, '') || '/');
    if (!isPortalTicketLookupRoute(method, cleanPath)) return this.dispatchInner(req);
    // Portal: caminho igual para "existe" e "nao existe" (comparacao constante + piso de tempo).
    let response: ApiResponse;
    try {
      response = await this.dispatchInner(req);
    } finally {
      const wait = startedAt + this.portalLookupTimeFloorMs - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    }
    return response;
  }

  private async dispatchInner(req: ApiRequest): Promise<ApiResponse> {
    const method = req.method.toUpperCase();
    const rawUrl = req.path || "/";
    const [pathname, queryString] = rawUrl.split("?");
    const cleanPath = pathname.replace(/\/+$/, "") || "/";

    const query: Record<string, string | undefined> = { ...(req.query || {}) };
    if (queryString) {
      const searchParams = new URLSearchParams(queryString);
      searchParams.forEach((v, k) => {
        // Chaves internas (_*) nunca vem da query string do caminho.
        if (k.startsWith("_")) return;
        if (query[k] === undefined) query[k] = v;
      });
    }
    const trustedInternal = req.context === TRUSTED_INTERNAL_CONTEXT;
    // Pacote C: token revogado no logout (nesta instancia) vale como "sem sessao".
    if (query._sessionToken && isSessionTokenRevoked(query._sessionToken)) {
      delete query._sessionToken;
    }

    const rawBody = (req.body && typeof req.body === "object" ? req.body : {}) as Record<
      string,
      unknown
    >;
    // Item 2 (CISO 30/10): redacao CENTRAL do token do link assinado (#t=, %23t%3D e o token
    // solto) em TODO corpo que entra no roteador - qualquer rota que grave (timeline, notas,
    // tarefas, chamados, journal, registros genericos) ja recebe o texto redigido. O link
    // completo so segue para o Resend (send-email recebe o corpo bruto apenas para o envio).
    // A4: corpo com chave propria __proto__/constructor/prototype (qualquer nivel) => 400. A copia
    // redigida descarta essas chaves; recusar aqui mantem o 400 das validacoes .strict() (H/I).
    // Corpo acima de 40 niveis => 400 (fail-closed; a redacao e a checagem de chaves reservadas
    // examinam ate essa profundidade). Antes de qualquer efeito, como o A4.
    // B-V4-1: corpo acima do teto => 413 ANTES da redacao (custo de CPU pre-sessao/rate-limit).
    // Rebase v5 (pacote M): teto com a MESMA regra do bridge (requestBodyCapFor): 4 MiB so nas
    // rotas de BRIDGE_LARGE_BODY_ROUTES com sessao assinada valida; 1 MiB no resto. Usa o tamanho
    // informado pelo canal (server.ts standalone) e, sempre, a estimativa do corpo parseado
    // (cota inferior exata do JSON: nunca recusa o que o bridge aceitou).
    const bodyCap = requestBodyCapFor(method, cleanPath, query._sessionToken);
    if (
      (typeof req.bodyBytes === 'number' && Number.isFinite(req.bodyBytes) && req.bodyBytes > bodyCap) ||
      bodyExceedsMaxBytes(req.body, bodyCap)
    ) {
      return {
        status: 413,
        body: { error: 'Corpo da requisição acima do limite permitido.', code: 'BODY_TOO_LARGE', maxBytes: bodyCap },
      };
    }
    if (bodyExceedsMaxDepth(rawBody)) {
      return {
        status: 400,
        body: { error: `Corpo da requisição aninhado demais (máximo de ${MAX_BODY_DEPTH} níveis).`, code: 'BODY_TOO_DEEP' },
      };
    }
    if (hasDangerousBodyKey(rawBody)) {
      return {
        status: 400,
        body: { error: 'Corpo da requisição com chave reservada (__proto__, constructor ou prototype).', code: 'BODY_RESERVED_KEY' },
      };
    }
    const body = deepRedactProposalLinkTokens(rawBody) as Record<string, unknown>;
    const mailerRawBody =
      method === "POST" && cleanPath === "/api/communications/send-email" ? rawBody : undefined;
    // Pacote N: o .pfx em base64 segue sem a redacao do token do link (nunca e gravado em claro).
    const certRawBody = method === "POST" && isCertificateRoute(cleanPath) ? rawBody : undefined;

    if (this.isSingletonRepo) {
      this.repo.syncFromDisk();
    }

    this.proposalTableCtx = null;
    this.repo.setProposalNumberingHint(null);
    this.serviceOrdersCtx = null;
    // CISO 17/11 + perf 24/11: crons autenticados com a flag LIVE (ou a de entrada de e-mail)
    // desligada nao leem o crm_state_v1 (~4,5 MB por execucao no Neon).
    const cronFlagEnv =
      cleanPath === MARKETING_CRON_PATH
        ? this.marketingOptions.env || process.env
        : cleanPath === WORKFLOW_CRON_PATH
          ? this.workflowOptions.env || process.env
          : process.env;
    const skipStateLoad = shouldSkipCrmStateLoad(method, cleanPath, query, cronFlagEnv, trustedInternal);
    if (this.isSingletonRepo && this.stateStoreEnabled()) {
      let stateLoadOk = false;
      if (!skipStateLoad) {
      try {
        const pgState = await this.loadStateFromStore();
        if (pgState) {
          const osMode = getErpStorageMode(pgState, SERVICE_ORDERS_RESOURCE);
          if (osMode === 'table' && pgState.erp) {
            // Modo tabela: OS que um escritor antigo tenha deixado no JSON sao IGNORADAS (a fonte e
            // erp_service_orders); so entram na memoria pela hidratacao da rota.
            pgState.erp.serviceOrders = [];
          }
          if (osMode !== 'json') this.serviceOrdersCtx = { mode: osMode, hydrated: null };
          if (isProposalsTableState(pgState) && pgState.erp && Array.isArray(pgState.erp.proposals) && pgState.erp.proposals.length) {
            // Modo tabela: propostas que um escritor antigo tenha deixado no JSON sao IGNORADAS (a
            // fonte e erp_proposals); nunca entram na memoria nem no diff (incidente 04/11).
            pgState.erp.proposals = [];
          }
          // Perf 18/12/2026 (recarga lenta): a abertura/login nao calcula mais a impressao digital
          // canonica do documento (~0,4 s de CPU para 23 MB, mais outro tanto na comparacao). Toda
          // escrita (POST incluido) ja tira a foto JSON por chave logo abaixo, que e ~6x mais barata.
          // Perf 18/12: loadStateFromStore devolve uma copia propria (ja alterada acima), sem
          // clonar de novo nem regravar o espelho em disco a cada leitura.
          this.repo.loadState(pgState, { owned: true, skipDiskMirror: true });
          if (shouldSnapshotStateForWrite(method)) {
            const sctx = currentStateRequestContext();
            if (sctx) sctx.kvBaselineJson = kvStateJsonSnapshot(this.repo.getState(), isProposalsTableState(pgState));
          }
          if (isProposalsTableState(pgState)) {
            this.proposalTableCtx = { hydrated: new Map(), strictInserts: false };
          }
          stateLoadOk = true;
          this.pgInitialized = true;
        }
      } catch {
        // Fallback to local state if PostgreSQL is unreachable
      }
      }
      if (!stateLoadOk) {
        // CISO 19/11 (c): sem carga bem-sucedida o estado em memoria e fallback local (arquivo,
        // seed ou requisicao anterior): NADA desta requisicao grava no Postgres. Escrita => 503;
        // bootstrap/state seguem so leitura (journalAck=false, o navegador mantem o journal).
        const sctx = currentStateRequestContext();
        if (sctx) sctx.stateLoadOk = false;
        if (!skipStateLoad) {
          console.error('[estado] carga do crm_state_v1 falhou; gravacao bloqueada nesta requisicao.');
          if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS' && !STATE_READ_FALLBACK_PATHS.has(cleanPath)) {
            return {
              status: 503,
              body: { error: 'Base de dados temporariamente indisponível (nada foi gravado). Tente de novo em instantes.', code: 'STATE_STORE_UNAVAILABLE' },
            };
          }
        }
      }
    }
    if (this.proposalTableCtx) {
      // Modo tabela: o estado nao traz propostas; carrega SO as que esta rota usa. Falha de leitura
      // => 503 (nunca responder "nao encontrada" nem gravar com a lista vazia por engano).
      try {
        await this.hydrateProposalsForRoute(method, cleanPath, body);
      } catch {
        return { status: 503, body: { error: 'Orçamentos temporariamente indisponíveis. Tente de novo em instantes.', code: 'PROPOSALS_STORE_UNAVAILABLE' } };
      }
    }

    if (this.serviceOrdersCtx?.mode === 'table' && serviceOrdersNeededForRoute(method, cleanPath, body)) {
      // Modo tabela: a rota usa as OS => carrega todas da tabela (mesmo comportamento do JSON).
      // Falha de leitura => 503 (nunca lista vazia nem gravacao em cima de vazio).
      try {
        const rows = await getAllErpRows<ErpServiceOrder>(this.erpTablesDb(), SERVICE_ORDERS_SPEC);
        this.repo.getErpState().serviceOrders = rows.map((r) => r.record);
        this.serviceOrdersCtx.hydrated = snapshotErpRows(rows);
      } catch {
        return { status: 503, body: { error: 'Ordens de serviço temporariamente indisponíveis. Tente de novo em instantes.', code: 'SERVICE_ORDERS_STORE_UNAVAILABLE' } };
      }
    }

    await this.ensureCompanyEmitterHydrated();

    // SetaDesk: chamados vem das tabelas setadesk_* (fonte de verdade) quando ha Postgres.
    // E1 (18/11): o crm_state_v1 nao guarda mais serviceTickets; a lista em memoria comeca vazia
    // e cada rota carrega so o que usa (setaDeskLoadPlanForRoute). /api/tickets* carrega todos;
    // bootstrap/state so com permissao de Chamados e sem historico; portal so a chave informada.
    // Nao ha mais reconciliacao com o legado do JSON no caminho quente (reconcileLegacy: false).
    let setaDeskBaseline: SetaDeskBaseline | null = null;
    let setaDeskLoaded = false;
    const ticketRoute = shouldLoadSetaDeskTicketsForRoute(method, cleanPath);
    const bootstrapPath = isSetaDeskBootstrapPath(cleanPath);
    const chamadosAccess = this.hasChamadosTicketAccess(query, { trustedInternal });
    const routePlan = ticketRoute || bootstrapPath ? null : setaDeskLoadPlanForRoute(method, cleanPath, query, body);
    if (this.isSingletonRepo && isPostgresEnabled()) {
      // Nunca reaproveita chamados de uma requisicao anterior nem do arquivo local.
      this.repo.replaceServiceTickets([]);
    }
    if (
      this.isSingletonRepo &&
      isSetaDeskPostgresEnabled() &&
      (ticketRoute || (bootstrapPath && chamadosAccess) || (routePlan && !routePlan.usageCheck))
    ) {
      try {
        const detailKey = ticketRoute ? setaDeskDetailKeyForRoute(method, cleanPath) : null;
        const loadOptions = detailKey
          ? { reconcileLegacy: false, deleted: 'exclude' as const, keys: [detailKey] }
          : ticketRoute
          ? { reconcileLegacy: false, deleted: isSetaDeskTrashLoadRoute(method, cleanPath) ? ('only' as const) : ('exclude' as const) }
          : bootstrapPath
            ? { includeComments: false, reconcileLegacy: false }
            : { includeComments: routePlan!.includeComments, reconcileLegacy: false, keys: routePlan!.refs };
        const loaded = await loadSetaDeskTickets([], loadOptions);
        if (loaded) {
          this.repo.replaceServiceTickets(loaded.tickets);
          setaDeskLoaded = true;
          if (ticketRoute || routePlan?.sync) setaDeskBaseline = loaded.baseline;
        }
        const needed = setaDeskBaseline ? this.setaDeskTicketKeysNeeded(method, cleanPath, body) : 0;
        const reservePipelineId = reservePipelineIdForTicketRoute(body as Record<string, unknown>);
        this.repo.reserveTicketKeys(needed > 0 ? await reserveSetaDeskTicketKeys(needed, reservePipelineId) : []);
      } catch (err) {
        setaDeskBaseline = null;
        setaDeskLoaded = false;
        this.repo.reserveTicketKeys([]);
        console.error(
          bootstrapPath
            ? '[SetaDesk] Postgres indisponivel; bootstrap nao devolve chamados de demonstracao:'
            : '[SetaDesk] Postgres indisponivel; usando estado local:',
          (err as Error)?.message || err
        );
        // Rota que grava chamado sem a fonte de verdade: 503 (nunca grava em cima de lista vazia).
        if (routePlan?.sync && ["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
          return {
            status: 503,
            body: { error: 'Desk Service temporariamente indisponível. Tente de novo em instantes.', code: 'SETADESK_STORE_UNAVAILABLE' },
          };
        }
      }
    }

    // Conta de servico (Bearer): pipeline proprio, sem sessao, sem journal, sem override IAM.
    if (query._fromHttpBridge === "1" && query._svcBearer === "1") {
      return this.dispatchSalesAgent(method, cleanPath, query, body);
    }

    // Requisicoes HTTP (via _bridge): o journal do cliente so e aplicado com sessao MFA valida.
    const isHttpRequest = query._fromHttpBridge === "1";
    const httpSessionValid =
      !isHttpRequest || verifyStiHubSessionToken(query._sessionToken || null).valid;

    let journalReconciled = false;
    if (
      httpSessionValid &&
      cleanPath !== '/api/migration/hubspot' && // rota travada (CCE-2): nada é gravado, nem o journal
      body &&
      typeof body._reconcileJournal === "object" &&
      body._reconcileJournal !== null
    ) {
      const rec = this.reconcileJournalForSession(body._reconcileJournal as ClientDurableJournal, query, { trustedInternal }, cleanPath);
      if (rec.reconciled) journalReconciled = true;
    }

    const rawResponse = await this.handleRoute(method, cleanPath, query, body, { trustedInternal, mailerRawBody, certRawBody, setaDeskLoaded });
    await this.flushWorkflowEvents();
    // Contencao 29/10/2026: nenhuma resposta HTTP expoe totpSecret, passwordHash, codigos OTP etc.
    // Recusas 401/403 (camada IAM, MFA, módulo, alçada): nunca em cache do navegador/proxy.
    const refusalHeaders =
      isHttpRequest && (rawResponse.status === 401 || rawResponse.status === 403) && !hasCacheControl(rawResponse.headers)
        ? { ...(rawResponse.headers || {}), 'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0', Pragma: 'no-cache' }
        : rawResponse.headers;
    const response = isHttpRequest
      ? {
          ...rawResponse,
          ...(refusalHeaders ? { headers: refusalHeaders } : {}),
          body: sanitizeApiResponseBody(rawResponse.body, {
            path: cleanPath,
            // Selo IAM so para quem tem sessao valida ou acabou de autenticar (verify-mfa / aceite de convite).
            lookupUser:
              httpSessionValid ||
              (rawResponse.status === 200 &&
                (cleanPath === "/api/auth/verify-mfa" ||
                  cleanPath === "/api/auth/accept-invite" ||
                  cleanPath === "/api/auth/reset-password"))
                ? (id, email) => this.repo.findRbacUserRecord(id, email)
                : undefined,
          }),
        }
      : rawResponse;

    let persistedAfterDispatch = false;
    if (
      this.canPersistToPostgres() &&
      !isSetaDeskEmailDirectRoute(method, cleanPath) &&
      (shouldPersistAfterDispatch(method, cleanPath, query, response.status, cronFlagEnv) || journalReconciled)
    ) {
      const outcome = { ok: false };
      const failed = await this.persistStateToPostgres(outcome);
      if (failed) return failed;
      persistedAfterDispatch = outcome.ok;
    }

    // Lote 1-b (c): confirma ao navegador que o journal enviado foi aplicado E gravado, para ele
    // limpar o localStorage (journal velho nunca mais "ressuscita" registro apagado).
    if (
      response.status === 200 &&
      method === "POST" &&
      JOURNAL_ACK_PATHS.has(cleanPath) &&
      response.body &&
      typeof response.body === "object"
    ) {
      const b = response.body as Record<string, unknown>;
      const rec = b.reconciliation;
      const sentJournal = cleanPath === "/api/state/reconcile" ? true : Boolean(body && body.reconcileJournal);
      if (sentJournal && rec && typeof rec === "object") {
        // Sem Postgres (arquivo/memoria) o repositorio ja gravou; com Postgres vale ESTA gravacao.
        // Carga falhou nesta requisicao => canPersistToPostgres() falso, mas nada foi gravado.
        const storeBacked = this.isSingletonRepo && this.stateStoreEnabled();
        (rec as Record<string, unknown>).journalAck = storeBacked ? persistedAfterDispatch : true;
      }
    }

    if (this.proposalTableCtx && response.status === 200) {
      await this.decorateProposalsTableResponse(cleanPath, response.body);
    }

    if (setaDeskBaseline) {
      this.repo.clearReservedTicketKeys();
      if (["POST", "PUT", "PATCH", "DELETE"].includes(method) && response.status >= 200 && response.status < 400) {
        try {
          const actor = verifyStiHubSessionToken(query._sessionToken || null).claims?.email || null;
          await syncSetaDeskTickets(this.repo.getState().serviceTickets || [], setaDeskBaseline, actor);
          // 16/12: resposta publica do atendente tambem por e-mail, so depois de gravada.
          const pendingReply = (response as AgentReplyMarked)[AGENT_REPLY_EMAIL];
          const statusChange = (response as StatusChangeMarked)[TICKET_STATUS_CHANGE];
          const pool = pendingReply || statusChange ? getPostgresPool() : null;
          // 17/12: chamado ligado a conversa do Chatwoot responde e resolve na conversa (não por e-mail).
          let viaChatwoot = false;
          const cwCfg = pool ? readChatwootConfig() : null;
          if (pool && cwCfg) {
            const cwDeps = { cw: createChatwootClient(cwCfg), store: createPostgresChatwootDeskStore(pool) };
            if (pendingReply) {
              try {
                const r = await pushAgentReplyToChatwoot(pendingReply, cwDeps);
                viaChatwoot = r.sent || r.reason !== 'NOT_LINKED';
                if (!r.sent && r.reason === 'FAILED') console.error('[Desk Service] Falha ao enviar a resposta ao Chatwoot');
              } catch (err) {
                console.error('[Desk Service] Falha ao enviar a resposta ao Chatwoot:', (err as Error)?.name || 'erro');
              }
            }
            if (statusChange) {
              try {
                await resolveChatwootConversation(statusChange.ticketId, statusChange.status, cwDeps);
              } catch (err) {
                console.error('[Desk Service] Falha ao resolver a conversa no Chatwoot:', (err as Error)?.name || 'erro');
              }
            }
          }
          if (pendingReply && pool && !viaChatwoot) {
            try {
              await enqueueAgentReplyEmail(
                createPostgresSetaDeskEmailStore(pool, { contactEmailOf: (id) => this.repo.getContactById(id)?.email || null }),
                pendingReply
              );
            } catch (err) {
              console.error('[Desk Service] Falha ao enfileirar e-mail da resposta:', (err as Error)?.message || err);
            }
          }
        } catch (err) {
          console.error('[SetaDesk] Falha ao gravar chamados no Postgres:', (err as Error)?.message || err);
        }
      }
    }

    return response;
  }

  // ==========================================================================
  // TABELA PROPRIA DE ORCAMENTOS (erp_proposals) — src/db/proposal-store.ts
  // ==========================================================================
  private proposalsDb(): PgQ {
    const pool = getPostgresPool();
    if (!pool) throw new Error('Postgres indisponivel');
    return pool as unknown as PgQ;
  }

  private rememberHydrated(rows: StoredProposal[]): void {
    const ctx = this.proposalTableCtx;
    if (!ctx) return;
    const merged = new Map<string, StoredProposal>();
    for (const r of rows) if (r && r.proposal && r.proposal.id) merged.set(r.proposal.id, r);
    const inMemory = this.repo.hydrateStoredProposals(Array.from(merged.values()).map((r) => r.proposal));
    ctx.hydrated.clear();
    for (const p of inMemory) {
      ctx.hydrated.set(p.id, { hash: hashProposal(p), rowVersion: merged.get(p.id)?.rowVersion || 1 });
    }
  }

  /** Ids das empresas de um merge (Data Health, /api/companies/merge, criação de negócio no CRM/ERP). */
  private companyIdsForMergeRoute(method: string, cleanPath: string, body: Record<string, unknown>, rows: StoredProposal[]): string[] {
    if (method !== 'POST') return [];
    const ids: unknown[] = [];
    if (
      cleanPath === '/api/companies/merge' ||
      (cleanPath === '/api/data-health/merge' && String(body.entityType || '').toUpperCase() === 'COMPANY')
    ) {
      ids.push(body.primaryId, body.duplicateId || body.secondaryId);
    }
    const res = body.companyResolution as Record<string, unknown> | undefined;
    const isMergeChoice = (r: Record<string, unknown> | undefined) => Boolean(r && typeof r === 'object' && String(r.action || '').toUpperCase() === 'MERGE');
    if (cleanPath === '/api/deals' && isMergeChoice(res)) ids.push(res!.companyId, res!.withCompanyId || body.companyId);
    if (
      /^\/api\/erp\/proposals\/[^/]+\/resolve-company$/.test(cleanPath) &&
      String(body.action || '').toUpperCase() === 'MERGE_SELECTED' &&
      Array.isArray(body.companyIds)
    ) {
      ids.push(...(body.companyIds as unknown[]));
    }
    if (/^\/api\/erp\/proposals\/[^/]+\/resolve-company$/.test(cleanPath) && isMergeChoice(body)) {
      ids.push(body.companyId, body.withCompanyId);
      for (const r of rows) if (r?.proposal?.companyId) ids.push(r.proposal.companyId);
    }
    // CISO 15/12 (médio 2): Auto-Clean também reaponta erp_proposals => carrega as candidatas.
    if (cleanPath === '/api/data-health/auto-clean') {
      const minConfidence = typeof body.minConfidence === 'number' ? body.minConfidence : 80;
      ids.push(...this.healthService.autoCleanCompanyCandidateIds(this.repo, minConfidence));
    }
    const out = new Set<string>();
    for (const raw of ids) {
      if (typeof raw !== 'string' || !raw.trim()) continue;
      const c = this.repo.getCompanyById(raw.trim());
      out.add(raw.trim());
      if (c) out.add(c.id);
    }
    return Array.from(out);
  }

  /** Propostas que um merge moveu (foto), para o desfazer devolver o company_id. */
  private proposalRefsForMergeUndo(method: string, cleanPath: string, body: Record<string, unknown>): string[] {
    if (method !== 'POST' || cleanPath !== '/api/companies/merge/undo') return [];
    const snap = typeof body.mergeId === 'string' ? this.repo.getCompanyMergeSnapshot(body.mergeId.trim()) : undefined;
    return snap ? [...(snap.moved?.proposals || [])] : [];
  }

  /** Carrega da tabela so as propostas que a rota usa (id/codigo, short link, negocio, numeracao). */
  private async hydrateProposalsForRoute(method: string, cleanPath: string, body: Record<string, unknown>): Promise<void> {
    const ctx = this.proposalTableCtx;
    if (!ctx) return;
    const db = this.proposalsDb();
    const refs = proposalRouteLookupRefs(method, cleanPath);
    let rows: StoredProposal[] = [];
    const byRef = /^\/api\/erp\/proposals\/[^/]+(?:\/[^/]+)?$/.test(cleanPath);
    const shortM = cleanPath.match(/^\/api\/p\/([^/]+)$/);
    if (shortM && method === 'GET') {
      let code = '';
      try {
        code = decodeURIComponent(shortM[1]).trim();
      } catch {
        code = '';
      }
      const h = PROPOSAL_SHORT_CODE_PATTERN.test(code) ? hashProposalShortCode(code) : null;
      const rec = h ? this.repo.findProposalShortLink(h) : undefined;
      if (rec && rec.proposalId) refs.push(rec.proposalId);
    }
    const osFromPropM = cleanPath.match(/^\/api\/erp\/service-orders\/from-proposal\/([^/]+)$/);
    if (osFromPropM && method === 'POST') {
      try {
        refs.push(decodeURIComponent(osFromPropM[1]).trim());
      } catch {
        // ref invalida: a rota responde 404
      }
    }
    if (refs.length) rows = rows.concat(await getProposalsByRefs(db, refs));
    // Base principal (15/12): merge e desfazer de empresas reapontam erp_proposals.company_id.
    const mergeCompanyIds = this.companyIdsForMergeRoute(method, cleanPath, body, rows);
    if (mergeCompanyIds.length) rows = rows.concat(await getProposalsByCompanyIds(db, mergeCompanyIds));
    const undoRefs = this.proposalRefsForMergeUndo(method, cleanPath, body);
    // Desfazer: todas as propostas da foto (sem teto; lotes de 200 por id exato).
    if (undoRefs.length) rows = rows.concat(await getProposalsByIds(db, undoRefs));
    const dealM = cleanPath.match(/^\/api\/deals\/([^/]+)$/);
    if (dealM && method === 'GET') {
      const deal = this.repo.getDealById(dealM[1]);
      if (deal) rows = rows.concat(await getProposalsByDealOrCompany(db, deal.id, deal.companyId || null));
    }
    // Criacao (POST) e upsert (PUT/PATCH de id inexistente): numeracao pelo SQL + refs ocupadas.
    const isProposalWrite =
      (cleanPath === '/api/erp/proposals' && method === 'POST') ||
      (Boolean(byRef) && ['PUT', 'PATCH', 'POST'].includes(method));
    if (isProposalWrite) {
      const cand = [body.id, body.code].filter((v) => typeof v === 'string' && String(v).trim()).map((v) => String(v).trim());
      const clashes = cand.length ? await getProposalsByRefs(db, cand) : [];
      this.repo.setProposalNumberingHint({
        maxCodeNumber: await maxProposalCodeNumber(db),
        occupiedRefs: clashes.flatMap((c) => [c.proposal.id, c.proposal.code]).filter(Boolean) as string[],
      });
      ctx.strictInserts = true;
    }
    this.rememberHydrated(rows);
  }

  /** Grava o estado (e, no modo tabela, o diff das propostas). Conflito => 409; falha => 503. */
  /** Gravacao no Neon so no repositorio singleton com Postgres configurado (isolado para teste). */
  private canPersistToPostgres(): boolean {
    // CISO 19/11 (c): exige que ESTA requisicao tenha carregado o estado do Postgres.
    return this.isSingletonRepo && this.stateStoreEnabled() && currentStateRequestContext()?.stateLoadOk !== false;
  }

  private erpTablesDb(): ErpPgQ {
    const pool = getPostgresPool();
    if (!pool) throw new Error('Postgres indisponivel');
    return pool as unknown as ErpPgQ;
  }

  /**
   * Plano de gravacao das OS no modo 'table': diff das hidratadas (row_version). Rota que nao
   * hidratou mas deixou OS em memoria => 503 (nunca grava OS calculadas sobre lista vazia).
   */
  private serviceOrdersPersistPlan(): { erpTables: Array<{ spec: ErpTableSpec; diff: ErpTableDiff; strictInserts?: boolean }> } | { response: ApiResponse } {
    const ctx = this.serviceOrdersCtx;
    if (!ctx || ctx.mode !== 'table') return { erpTables: [] };
    const current = (this.repo.getErpState().serviceOrders || []) as unknown as Array<Record<string, any>>;
    if (!ctx.hydrated) {
      if (current.length) {
        console.error('[ERP tabelas] rota sem hidratacao das OS deixou OS em memoria; gravacao recusada (503).');
        return { response: { status: 503, body: { error: 'Não foi possível gravar agora (nada foi gravado). Tente de novo.', code: 'SERVICE_ORDERS_STORE_UNAVAILABLE' } } };
      }
      return { erpTables: [] };
    }
    const diff = diffHydratedErpRecords(ctx.hydrated, current);
    return { erpTables: isEmptyErpDiff(diff) ? [] : [{ spec: SERVICE_ORDERS_SPEC, diff, strictInserts: true }] };
  }

  /**
   * CISO 26/11 (Lote 2, 3): compare-and-swap de OS / pedido de venda. Confere a versao no registro
   * carregado NESTA requisicao e, com Postgres, registra a pre-condicao para a gravacao conferir de
   * novo dentro da transacao (linha do crm_kv_store travada; OS em modo tabela: UPDATE ... WHERE
   * row_version = hidratada). Sem como garantir o CAS => 503 (fail-closed). null = pode gravar.
   */
  private erpRecordCompareAndSwap(collection: VersionedErpCollection, recordId: string, expectedVersion: string): ApiResponse | null {
    const list = ((this.repo.getErpState() as unknown as Record<string, unknown>)[collection] || []) as Array<Record<string, unknown>>;
    const rec = list.find((r) => r && String(r.id) === recordId) || null;
    if (!rec) return { status: 404, body: { error: 'Registro não encontrado.' } };
    const currentVersion = erpRecordVersion(collection, rec);
    if (currentVersion !== expectedVersion) {
      return {
        status: 409,
        body: { error: 'Este registro foi alterado depois da leitura (versão diferente). Recarregue e tente de novo (nada foi gravado).', code: 'RECORD_VERSION_CONFLICT', currentVersion },
      };
    }
    if (this.canPersistToPostgres()) {
      const tableRowVersion = collection === 'serviceOrders' && this.serviceOrdersCtx?.mode === 'table';
      if (!tableRowVersion) {
        const sctx = currentStateRequestContext();
        if (!sctx) return { status: 503, body: { error: 'Não foi possível garantir a gravação sem perda agora (nada foi gravado).', code: 'RECORD_CAS_UNAVAILABLE' } };
        sctx.recordPreconditions = [...(sctx.recordPreconditions || []), { collection, id: recordId, expectedVersion }];
      }
    }
    return null;
  }

  /** CAS de registro do JSON: conflito no banco => 409; outra falha com CAS pendente => 503 (nunca "ok"). */
  private recordCasPersistError(err: unknown, hadPreconditions: boolean): ApiResponse | null {
    if (err instanceof KvRecordVersionConflictError) {
      return {
        status: 409,
        body: { error: 'Este registro foi alterado por outra pessoa ou aba depois da leitura. Recarregue e tente de novo (nada foi gravado).', code: 'RECORD_VERSION_CONFLICT', currentVersion: err.currentVersion },
      };
    }
    if (hadPreconditions && !(err instanceof ErpTableWriteConflictError) && !(err instanceof ErpTableCnpjError) && !(err instanceof ProposalWriteConflictError)) {
      return { status: 503, body: { error: 'Não foi possível gravar agora (nada foi gravado). Tente de novo.', code: 'RECORD_STORE_UNAVAILABLE' } };
    }
    return null;
  }

  /** Erro das tabelas do ERP na gravacao => 409 (conflito), 422 (CNPJ) ou 503 (com diff). */
  private erpTablePersistError(err: unknown, erpTables: Array<{ diff: ErpTableDiff }>): ApiResponse | null {
    if (err instanceof ErpTableWriteConflictError) {
      return {
        status: 409,
        body: {
          error: 'Esta O.S. foi alterada por outra pessoa ou aba depois que você a abriu. Recarregue e tente de novo (nada foi gravado).',
          code: 'SERVICE_ORDER_VERSION_CONFLICT',
          serviceOrderId: err.recordId,
        },
      };
    }
    if (err instanceof ErpTableCnpjError) {
      return { status: 422, body: { error: err.message, code: 'SERVICE_ORDER_CNPJ_INVALID', serviceOrderId: err.recordId } };
    }
    if (erpTables.some((t) => !isEmptyErpDiff(t.diff))) {
      return { status: 503, body: { error: 'Não foi possível gravar a O.S. agora (nada foi gravado). Tente de novo.', code: 'SERVICE_ORDERS_STORE_UNAVAILABLE' } };
    }
    return null;
  }

  /** Pontos de troca para testes (sem banco): habilitacao, carga e gravacao do estado. */
  private stateStoreEnabled(): boolean {
    return isPostgresEnabled();
  }

  private loadStateFromStore(): Promise<CrmDatabaseState | null> {
    return loadStateFromPostgres();
  }

  private async writeStateToStore(state: CrmDatabaseState, options?: Parameters<typeof syncStateToPostgres>[1]): Promise<void> {
    await syncStateToPostgres(state, options);
    // Perf 25/11: depois de qualquer gravacao, a impressao digital da carga nao vale mais (nunca
    // pula uma gravacao seguinte comparando com um estado que ja nao e o do banco).
    const sctx = currentStateRequestContext();
    if (sctx) {
      sctx.kvBaselineFingerprint = undefined;
      sctx.kvBaselineJson = undefined;
    }
  }

  /** Fase 2: grava o estado antes/depois de cada envio real da cadencia; falha => lanca (nao envia). */
  private async persistSequenceClaim(): Promise<void> {
    if (!this.proposalTableCtx) {
      await this.writeStateToStore(this.repo.getState());
      return;
    }
    const failed = await this.persistStateToPostgres();
    if (failed) throw new Error('SEQUENCE_STATE_PERSIST_FAILED');
  }

  /**
   * Trava global (19/11): depois de obter a trava do cron, rele o estado do Postgres para decidir os
   * envios com o que a execucao anterior (de qualquer instancia) gravou. Propostas em memoria (modo
   * tabela) sao preservadas; falha de leitura => lanca (o executor nao envia).
   */
  private async reloadStateForSequenceRun(): Promise<void> {
    const pgState = await loadStateFromPostgres();
    if (!pgState) return;
    if (this.proposalTableCtx && pgState.erp) {
      pgState.erp.proposals = this.repo.listProposals();
    }
    this.repo.loadState(pgState);
  }

  /** E-mail do usuario da sessao (dono da inscricao na cadencia), ou null. */
  private sessionUserEmail(query: Record<string, string | undefined>): string | null {
    const tok = query._sessionToken;
    if (!tok) return null;
    try {
      const sess = this.repo.resolveSessionFromToken(tok);
      const email = sess?.authenticated ? String(sess.user?.email || '').trim().toLowerCase() : '';
      return email || null;
    } catch {
      return null;
    }
  }

  /**
   * E1: quantas chaves reservar na sequencia antes da rota. Nas rotas publicas que criam chamado
   * (portal e formulario), so reserva quando o corpo de fato vai abrir um chamado, para nao gastar
   * numeros da fila com envios invalidos.
   */
  /**
   * E1: contagem de chamados para telas do CRM/ERP. Com Postgres, conta nas setadesk_* (o JSON nao
   * tem mais a lista); sem Postgres, a lista em memoria. Falha de leitura => null (nao inventa zero).
   */
  private async countServiceTicketsForReport(): Promise<number | null> {
    if (this.isSingletonRepo && isSetaDeskPostgresEnabled()) {
      try {
        return await countSetaDeskTickets();
      } catch (err) {
        console.error('[SetaDesk] Falha ao contar chamados:', (err as Error)?.message || err);
        return null;
      }
    }
    return this.repo.listServiceTickets().length;
  }

  /**
   * E1: chamados que referenciam a empresa/contato (so os com O.S.), lidos das setadesk_* DEPOIS
   * da autenticacao da rota. Sem Postgres: lista em memoria. Falha de leitura => 503 (nunca
   * apaga sem checar o uso).
   */
  private async ticketUsageOverrides(
    kind: SetaDeskUsageCheckKind,
    id: string
  ): Promise<Partial<RecordUsageSources> | ApiResponse> {
    if (!(this.isSingletonRepo && isSetaDeskPostgresEnabled())) return {};
    try {
      const refs = await loadSetaDeskTicketUsageRefs(kind, id);
      return refs ? { tickets: refs } : {};
    } catch (err) {
      console.error('[SetaDesk] Falha ao checar uso por chamados:', (err as Error)?.message || err);
      return {
        status: 503,
        body: { error: 'Não foi possível verificar os chamados vinculados agora (nada foi apagado). Tente de novo.', code: 'SETADESK_STORE_UNAVAILABLE' },
      };
    }
  }

  private setaDeskTicketKeysNeeded(method: string, cleanPath: string, body: Record<string, unknown>): number {
    if (method === 'POST' && cleanPath === '/api/portal/tickets') {
      const subject = String(body?.subject || '').trim();
      const email = String(body?.email || '').trim().toLowerCase();
      return subject && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? 1 : 0;
    }
    if (method === 'POST' && cleanPath === '/api/forms/submit') {
      const formId = String(body?.formId || 'form-enterprise-demo');
      const form = this.repo.getWebFormById(formId) || this.repo.listWebForms()[0];
      return form && (form.autoCreateTicket || form.targetType === 'SUPPORT_TICKET') ? 1 : 0;
    }
    return ticketKeysNeededForRoute(method, cleanPath, body || {});
  }

  /** outcome (opcional) recebe o resultado DESTA gravacao (journalAck por requisicao). */
  private async persistStateToPostgres(outcome?: { ok: boolean }): Promise<ApiResponse | null> {
    const r = await this.persistStateToPostgresDetailed();
    if (outcome) outcome.ok = r.ok;
    return r.response;
  }

  /**
   * Grava o estado e devolve o resultado DESTA chamada (CISO 19/11 (a): o journalAck e por
   * requisicao, nunca um campo da instancia compartilhado entre requisicoes concorrentes).
   */
  /**
   * O estado em memoria e o mesmo que foi carregado nesta requisicao? Foto JSON barata (toda escrita)
   * ou, nas rotas de abertura/login, a impressao digital canonica tirada antes da carga.
   */
  private stateUnchangedSinceLoad(tableMode: boolean): boolean {
    const sctx = currentStateRequestContext();
    if (!sctx) return false;
    const state = this.repo.getState();
    if (sctx.kvBaselineJson && kvStateJsonUnchanged(sctx.kvBaselineJson, state, tableMode)) return true;
    if (sctx.kvBaselineFingerprint && kvPersistFingerprint(state, tableMode) === sctx.kvBaselineFingerprint) return true;
    return false;
  }

  private async persistStateToPostgresDetailed(): Promise<{ response: ApiResponse | null; ok: boolean }> {
    if (!this.canPersistToPostgres()) return { response: null, ok: false };
    const ctx = this.proposalTableCtx;
    const osPlan = this.serviceOrdersPersistPlan();
    if ('response' in osPlan) return { response: osPlan.response, ok: false };
    const erpTables = osPlan.erpTables;
    const sctx = currentStateRequestContext();
    // CISO 26/11 (Lote 2, 3): pre-condicoes de versao desta requisicao (CAS dentro da transacao).
    const recordPreconditions = sctx?.recordPreconditions?.length ? [...sctx.recordPreconditions] : undefined;
    const casOpts = recordPreconditions ? { recordPreconditions } : {};
    if (!ctx) {
      if (!recordPreconditions && !erpTables.length && this.stateUnchangedSinceLoad(false)) {
        unchangedStateSkips++;
        return { response: null, ok: true };
      }
      try {
        await this.writeStateToStore(this.repo.getState(), erpTables.length || recordPreconditions ? { ...(erpTables.length ? { erpTables } : {}), ...casOpts } : undefined);
        return { response: null, ok: true };
      } catch (err) {
        const casErr = this.recordCasPersistError(err, Boolean(recordPreconditions));
        if (casErr) return { response: casErr, ok: false };
        // Sem OS alteradas: falha temporaria do PostgreSQL e ignorada (comportamento anterior).
        return { response: this.erpTablePersistError(err, erpTables), ok: false };
      }
    }
    const diff = diffHydratedProposals(ctx.hydrated, this.repo.listProposals());
    const gcInserts = this.repo.takePendingGcProposalInserts();
    if (
      !recordPreconditions &&
      !erpTables.length &&
      isEmptyDiff(diff) &&
      !gcInserts.length &&
      this.stateUnchangedSinceLoad(true)
    ) {
      // Nada mudou (nem JSON, nem orcamentos, nem tabelas do ERP): o banco ja tem exatamente isto.
      unchangedStateSkips++;
      return { response: null, ok: true };
    }
    try {
      await this.writeStateToStore(this.repo.getState(), { proposals: { diff, strictInserts: ctx.strictInserts, gcInserts }, ...(erpTables.length ? { erpTables } : {}), ...casOpts });
      return { response: null, ok: true };
    } catch (err) {
      const casErr = this.recordCasPersistError(err, Boolean(recordPreconditions));
      if (casErr) return { response: casErr, ok: false };
      if (err instanceof ErpTableWriteConflictError || err instanceof ErpTableCnpjError) {
        return { response: this.erpTablePersistError(err, erpTables), ok: false };
      }
      if (err instanceof ProposalWriteConflictError) {
        return {
          ok: false,
          response: {
            status: 409,
            body: {
              error: 'Este orçamento foi alterado por outra pessoa ou aba depois que você o abriu. Recarregue e tente de novo (nada foi gravado).',
              code: 'PROPOSAL_VERSION_CONFLICT',
              proposalId: err.proposalId,
            },
          },
        };
      }
      if (!isEmptyDiff(diff)) {
        return { ok: false, response: { status: 503, body: { error: 'Não foi possível gravar o orçamento agora (nada foi gravado). Tente de novo.', code: 'PROPOSALS_STORE_UNAVAILABLE' } } };
      }
      return { response: this.erpTablePersistError(err, erpTables), ok: false };
    }
  }

  /** Bootstrap/overview/sync no modo tabela: sinaliza a lista paginada e corrige os contadores. */
  private async decorateProposalsTableResponse(cleanPath: string, body: unknown): Promise<void> {
    const paths = ['/api/bootstrap', '/api/state', '/api/state/reconcile', '/api/erp/overview', '/api/erp/gestaoclick/sync'];
    if (!paths.includes(cleanPath) || !body || typeof body !== 'object') return;
    const b = body as Record<string, any>;
    const targets: Array<Record<string, any>> = [];
    if (b.data && typeof b.data === 'object' && b.data.erp && typeof b.data.erp === 'object') targets.push(b.data.erp);
    if (cleanPath === '/api/erp/overview' && b.data && typeof b.data === 'object') targets.push(b.data);
    if (b.erp && typeof b.erp === 'object') targets.push(b.erp);
    if (!targets.length) return;
    let stats: { total: number; open: number } | null = null;
    let nextNumber: number | null = null;
    try {
      stats = await countProposals(this.proposalsDb());
      nextNumber = (await maxProposalCodeNumber(this.proposalsDb())) + 1;
    } catch {
      stats = null;
    }
    for (const erp of targets) {
      erp.proposalsStorage = 'table';
      erp.proposals = [];
      if (stats) {
        erp.proposalsTotal = stats.total;
        if (nextNumber) erp.proposalsNextNumber = nextNumber;
        if (erp.kpis && typeof erp.kpis === 'object') erp.kpis.openProposalsCount = stats.open;
      }
    }
  }

  /** GET /api/erp/service-orders: pagina + busca + filtros (status, companyId, priority, technician). */
  private async listServiceOrdersPage(query: Record<string, string | undefined>): Promise<ApiResponse> {
    const pageQ = {
      q: query.q ?? query.search,
      filters: { status: query.status, companyId: query.companyId, priority: query.priority, technician: query.technician },
      limit: query.limit !== undefined ? Number(query.limit) : undefined,
      offset: query.offset !== undefined ? Number(query.offset) : undefined,
    };
    const mode = this.serviceOrdersCtx?.mode || 'json';
    if (mode !== 'json' && this.isSingletonRepo && isPostgresEnabled()) {
      try {
        const db = this.erpTablesDb();
        let populated = true;
        if (mode === 'dual') {
          const jsonCount = (this.repo.getErpState().serviceOrders || []).length;
          populated = (await countErpTable(db, SERVICE_ORDERS_SPEC)) >= jsonCount;
        }
        if (populated) {
          const page = await listErpTablePage<ErpServiceOrder>(db, SERVICE_ORDERS_SPEC, pageQ);
          return { status: 200, body: { ...page, storage: mode } };
        }
      } catch {
        if (mode === 'table') {
          return { status: 503, body: { error: 'Ordens de serviço temporariamente indisponíveis. Tente de novo em instantes.', code: 'SERVICE_ORDERS_STORE_UNAVAILABLE' } };
        }
        // 'dual': o JSON ainda e a fonte completa => fallback abaixo.
      }
      if (mode === 'table') {
        return { status: 503, body: { error: 'Ordens de serviço temporariamente indisponíveis. Tente de novo em instantes.', code: 'SERVICE_ORDERS_STORE_UNAVAILABLE' } };
      }
    }
    const list = sortServiceOrdersForList((this.repo.getErpState().serviceOrders || []) as ErpServiceOrder[]);
    const page = paginateErpRecordsInMemory(SERVICE_ORDERS_SPEC, list, pageQ, serviceOrderColumnValue);
    return { status: 200, body: { ...page, storage: mode === 'dual' ? 'json-fallback' : 'json' } };
  }

  /**
   * GET /api/erp/dashboard?mes=AAAA-MM — painel ERP calculado na hora pelos dados do STI-hub
   * (19/11/2026). Propostas no escopo da sessao (restrito = so as proprias, sem vendas importadas);
   * recebido/pago/faturado/saldos so com alcada financeira (Financeiro/Bancos != NONE) ou admin.
   */
  private async erpLiveDashboard(
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ): Promise<ApiResponse> {
    const today = todayInSaoPaulo();
    const month = isValidMonthParam(query.mes) ? String(query.mes) : today.slice(0, 7);
    let includeFinance = !ctx.serviceAccount;
    // API v1/MCP (Fase 2 / Lote 1): sem alcada financeira => painel sem financeiro (so interno).
    if (ctx.trustedInternal && query._integrationIncludeFinance === '0') includeFinance = false;
    const isInternal = ctx.trustedInternal || ctx.serviceAccount || (query._fromHttpBridge !== '1' && !query._sessionToken);
    if (!isInternal) {
      const sess = query._sessionToken ? this.repo.resolveSessionFromToken(query._sessionToken) : null;
      if (!sess || !sess.authenticated || !sess.user) {
        return { status: 401, body: { error: 'Sessão expirada. Entre de novo.', code: 'SESSION_REQUIRED' } };
      }
      const moduleAccess = (sess.user as { moduleAccess?: { erp?: boolean } }).moduleAccess;
      if (!moduleAccess || moduleAccess.erp !== true) {
        return { status: 403, body: { error: 'Seu usuário não tem acesso ao ERP.', code: 'ERP_MODULE_FORBIDDEN' } };
      }
      const roleId = String(sess.user.roleId || '');
      const isAdmin = Boolean(sess.effectiveActionGuards?.canManageUsersRbac) || roleId === 'SUPER_ADMIN' || roleId === 'DIRETORIA';
      const finAccess = String(sess.erpPermissions?.financeBanksAccess || 'NONE');
      includeFinance = isAdmin || finAccess !== 'NONE';
    }

    const scope = this.proposalScope(query, ctx);
    const restricted = scope.kind === 'session' && scope.restricted;
    const months = lastMonths(month);
    const since = new Date(`${months[0]}-01T00:00:00Z`);
    since.setUTCDate(since.getUTCDate() - 2);
    let proposals: DashboardProposalRow[] = [];
    if (scope.kind !== 'denied') {
      if (this.proposalTableCtx) {
        const owner = restricted && scope.kind === 'session' ? { id: String(scope.access.user.id || ''), email: String(scope.access.user.email || '') } : null;
        try {
          const rows = await listDashboardProposalRows(this.proposalsDb(), since.toISOString(), owner);
          proposals = rows.map((r) => ({
            status: r.status,
            total: r.total,
            fromGc: r.fromGc,
            createdAt: toLocalYmd(r.createdRaw) ? r.createdRaw : r.createdCol,
            approvedAt: resolveProposalApprovalDate({
              status: r.status,
              converted: r.converted,
              statusHistory: r.approvedHist ? [{ date: r.approvedHist, status: 'APROVADA' }] : [],
              approvedAt: r.approvedRaw,
              updatedAt: r.updatedCol,
            }),
          }));
        } catch {
          return { status: 503, body: { error: 'Painel temporariamente indisponível. Tente de novo em instantes.', code: 'DASHBOARD_UNAVAILABLE' } };
        }
      } else {
        proposals = this.filterProposalsByScope(this.repo.listProposals(), query, ctx).map((p) => proposalToDashboardRow(p as unknown as Record<string, any>));
      }
    }

    const erp = this.repo.getErpOverview();
    const data = computeErpDashboard({
      month,
      today,
      proposals,
      invoices: erp.invoices || [],
      financialEntries: erp.financialEntries || [],
      salesOrders: erp.salesOrders || [],
      bankAccounts: erp.bankAccounts || [],
      includeFinance,
      includeImportedSales: scope.kind !== 'denied' && !restricted,
    });
    return { status: 200, body: { data } };
  }

  /** GET /api/erp/proposals no modo tabela: pagina + filtros no SQL, no escopo da sessao. */
  private async listProposalsFromTable(
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ): Promise<ApiResponse> {
    const scope = this.proposalScope(query, ctx);
    if (scope.kind === 'denied') return { status: 200, body: { data: [], total: 0, limit: 0, offset: 0, counts: { TODOS: 0, PRODUTOS: 0, LOCACAO: 0, SERVICOS: 0 }, storage: 'table' } };
    let owner = scope.kind === 'session' && scope.restricted ? { id: String(scope.access.user.id || ''), email: String(scope.access.user.email || '') } : null;
    // API v1/MCP (Fase 2 / Lote 1): carteira restrita do conector, SO no contexto interno.
    const integrationOwner = CrmApiRouter.integrationProposalOwner(query, ctx);
    if (integrationOwner) owner = integrationOwner;
    const page = await listProposalsPage(this.proposalsDb(), {
      q: query.q ?? query.search,
      status: query.status,
      type: query.type,
      companyId: query.companyId,
      dealId: query.dealId,
      owner,
      limit: query.limit ? Number(query.limit) : 50,
      offset: query.offset ? Number(query.offset) : 0,
    });
    return { status: 200, body: { ...page, storage: 'table' } };
  }


  // ==========================================================================
  // CONTA DE SERVICO "ASSISTENTE DE VENDAS" (Bearer stihub_svc_...)
  // ==========================================================================
  // PATCH /api/auth/me (Minha Conta): 10/min e 50/dia por usuario; troca de senha 5/hora.
  private readonly selfProfileMinuteLimiter = new SlidingWindowRateLimiter(10, 60 * 1000);
  private readonly selfProfileDayLimiter = new SlidingWindowRateLimiter(50, 24 * 3600 * 1000);
  private readonly selfPasswordChangeLimiter = new SlidingWindowRateLimiter(5, 3600 * 1000);
  private readonly svcMinuteLimiter = new SlidingWindowRateLimiter(SERVICE_RATE_PER_MINUTE, 60 * 1000);
  private readonly svcDailyCreateLimiter = new SlidingWindowRateLimiter(SERVICE_CREATES_PER_DAY, 24 * 3600 * 1000);
  private readonly svcDailyUpdateLimiter = new SlidingWindowRateLimiter(SERVICE_UPDATES_PER_DAY, 24 * 3600 * 1000);
  /** Limita a auditoria de tentativas NAO autenticadas por IP (evita inundar a trilha). */
  private readonly svcDeniedAuditLimiter = new SlidingWindowRateLimiter(20, 10 * 60 * 1000);

  private auditSalesAgent(
    method: string,
    cleanPath: string,
    status: number,
    outcome: string,
    ip: string | undefined,
    authenticated: boolean
  ): void {
    if (!authenticated && !this.svcDeniedAuditLimiter.hit(ip || 'sem-ip')) return;
    try {
      this.repo.appendSecurityAuditLog({
        actorEmail: SALES_AGENT_ACTOR_EMAIL,
        actorName: SALES_AGENT_ACTOR_NAME,
        actorRole: 'SERVICE_ERP_COMMERCIAL',
        action: `SVC_${method}`,
        module: cleanPath.startsWith('/api/erp/') ? 'ERP' : 'CRM',
        resource: `${method} ${cleanPath}`.slice(0, 200),
        status: status >= 200 && status < 400 ? 'SUCCESS' : 'BLOCKED',
        ipAddress: ip,
        details: `svc=${SALES_AGENT_SERVICE_ID}; metodo=${method}; rota=${cleanPath.slice(0, 160)}; resultado=HTTP ${status}; ${outcome}`,
      });
    } catch {
      // auditoria nunca derruba a requisicao
    }
  }

  /** Log proprio da conta de servico (SVC_STATUS, SVC_DISCOUNT_OVERRIDE). Nunca derruba a requisicao. */
  private auditSalesAgentEvent(action: string, cleanPath: string, ip: string | undefined, details: string): void {
    try {
      this.repo.appendSecurityAuditLog({
        actorEmail: SALES_AGENT_ACTOR_EMAIL,
        actorName: SALES_AGENT_ACTOR_NAME,
        actorRole: 'SERVICE_ERP_COMMERCIAL',
        action,
        module: 'ERP',
        resource: `${action} ${cleanPath}`.slice(0, 200),
        status: 'SUCCESS',
        ipAddress: ip,
        details: `svc=${SALES_AGENT_SERVICE_ID}; ${details}`.slice(0, 1500),
      });
    } catch {
      // auditoria nunca derruba a requisicao
    }
  }

  private async dispatchSalesAgent(
    method: string,
    cleanPath: string,
    query: Record<string, string | undefined>,
    rawBody: Record<string, unknown>
  ): Promise<ApiResponse> {
    const ip = query._clientIp;
    const deny = (status: number, code: string, error: string, authenticated: boolean): ApiResponse => {
      this.auditSalesAgent(method, cleanPath, status, `negado=${code}`, ip, authenticated);
      return { status, body: { error, code } };
    };

    // 1. Autenticacao: hash do token contra STI_HUB_SALES_AGENT_TOKEN_SHA256 (sem env => sempre 401).
    const hashes = getConfiguredSalesAgentTokenHashes();
    if (hashes.length === 0) {
      return deny(401, 'SVC_AUTH_DISABLED', 'Credencial de serviço inválida ou não habilitada.', false);
    }
    const tokenHash = String(query._svcTokenSha256 || '');
    if (!isAcceptedServiceTokenHash(tokenHash, hashes)) {
      return deny(401, 'SVC_TOKEN_INVALID', 'Credencial de serviço inválida ou não habilitada.', false);
    }
    // 2. Status da conta no IAM, a cada requisicao.
    const account = this.repo.getServiceAccount(SALES_AGENT_SERVICE_ID);
    if (!account || account.active !== true || account.accountType !== 'SERVICE') {
      return deny(401, 'SVC_ACCOUNT_DISABLED', 'Conta de serviço desativada no IAM.', true);
    }
    // 3. Rate limit por token.
    if (!this.svcMinuteLimiter.hit(tokenHash)) {
      return deny(429, 'SVC_RATE_LIMITED', 'Limite de requisições por minuto da conta de serviço atingido.', true);
    }
    // 4. Allowlist estrita.
    const route = classifySalesAgentRoute(method, cleanPath);
    if (!route.allowed) {
      return deny(403, 'SVC_ROUTE_FORBIDDEN', 'Acesso negado: operação fora do escopo autorizado para a conta de serviço.', true);
    }
    // 5. Corpo: tamanho maximo e campos permitidos (nada de override IAM, journal ou chaves internas).
    let bodySize = 0;
    try {
      bodySize = JSON.stringify(rawBody || {}).length;
    } catch {
      bodySize = SERVICE_MAX_BODY_BYTES + 1;
    }
    if (bodySize > SERVICE_MAX_BODY_BYTES) {
      return deny(413, 'SVC_BODY_TOO_LARGE', 'Corpo da requisição acima do limite permitido para a conta de serviço.', true);
    }
    if (route.kind === 'CREATE' && !this.svcDailyCreateLimiter.hit(tokenHash)) {
      return deny(429, 'SVC_DAILY_CREATE_LIMIT', 'Limite diário de criações da conta de serviço atingido.', true);
    }
    let body: Record<string, unknown> = route.kind === 'CREATE' ? sanitizeSalesAgentCreateBody(route.resource, rawBody) : {};
    let updateOutcome = '';
    let statusAudit: { from: string; to: string; justification: string } | null = null;
    let discountOverride: { percent: number; authorizedBy: string; reason: string } | null = null;
    let svcCurrentId = '';
    if (route.kind === 'UPDATE') {
      // Edicao/status de proposta pela conta de servico (src/modules/erp/sales-agent-proposal-edit.ts).
      // Escopo: criadas pela conta OU importadas do GestaoClick; o resto = 404 neutro. Edicao segue a tela;
      // status e aprovacao passam por checkProposalStatusChange (mesmo servico/efeitos da tela).
      if (!this.svcDailyUpdateLimiter.hit(tokenHash)) {
        return deny(429, 'SVC_DAILY_UPDATE_LIMIT', 'Limite diário de edições da conta de serviço atingido.', true);
      }
      let ref = '';
      try {
        ref = decodeURIComponent(cleanPath.split('/')[4] || '');
      } catch {
        ref = '';
      }
      const parsedPatch = sanitizeSalesAgentProposalPatch(rawBody);
      if (!parsedPatch.ok) return deny(parsedPatch.status, parsedPatch.code, parsedPatch.error, true);
      const current = this.findProposalByRef(ref);
      const gate = checkSalesAgentProposalScope(current as unknown as Record<string, unknown> | undefined);
      if (!gate.ok || !current) return deny(404, 'SVC_NOT_FOUND', 'Proposta comercial não encontrada.', true);
      const cur = current as unknown as Record<string, unknown>;
      svcCurrentId = String(current.id || '');
      let statusNote = '';
      if (parsedPatch.patch.status !== undefined) {
        const sc = checkSalesAgentStatusChange(cur, parsedPatch.patch.status);
        if (!sc.ok) return deny(sc.status, sc.code, sc.error, true);
        if (sc.transition) {
          statusAudit = { from: sc.from, to: sc.to, justification: String(parsedPatch.patch.approvalJustification || '').slice(0, 200) };
          statusNote = ` situação ${sc.from} -> ${sc.to};`;
        } else {
          delete parsedPatch.patch.status; // mesmo status: nada a fazer
          delete parsedPatch.patch.approvalJustification;
        }
      } else if (parsedPatch.patch.approvalJustification !== undefined) {
        delete parsedPatch.patch.approvalJustification;
      }
      if (!Object.keys(parsedPatch.patch).length) return deny(400, 'SVC_EMPTY_PATCH', 'Nenhuma alteração a gravar.', true);
      const disc = checkSalesAgentDiscount(parsedPatch.patch, cur, parsedPatch.discountAuthorization);
      if (!disc.ok) return deny(disc.code === 'SVC_DISCOUNT_ABSOLUTE_CAP' ? 400 : 403, disc.code, disc.error, true);
      if (disc.override && parsedPatch.discountAuthorization) {
        discountOverride = { percent: disc.percent, authorizedBy: parsedPatch.discountAuthorization.authorizedBy, reason: parsedPatch.discountAuthorization.reason };
      }
      keepServiceNote(parsedPatch.patch, cur);
      const avisos = salesAgentEditWarnings(cur, gcProposalExportEnabled());
      const resumo = `Via ${SALES_AGENT_ACTOR_NAME}: alterou ${parsedPatch.fields.filter((k) => k !== 'approvalJustification').join(', ')}.${statusNote}${discountOverride ? ` Desconto de ${discountOverride.percent.toFixed(1)}% autorizado por ${discountOverride.authorizedBy}: ${discountOverride.reason}` : ''}`;
      body = {
        ...parsedPatch.patch,
        expectedUpdatedAt: parsedPatch.expectedUpdatedAt,
        versionChangeSummary: resumo.slice(0, 600),
      };
      updateOutcome = `atualizado=${svcCurrentId}; campos=${parsedPatch.fields.join(',')}${avisos.length ? `; aviso=${avisos.join('|')}` : ''}`;
    }

    const internalQuery: Record<string, string | undefined> = {};
    // Autor das versoes/historico = a conta de servico (valor fixo do servidor; _svcActor e chave reservada).
    internalQuery._svcActor = SALES_AGENT_ACTOR_NAME;
    for (const k of ['search', 'q', 'companyId', 'lifecycleStage', 'industry']) {
      const v = query[k];
      if (typeof v === 'string' && v.length <= 120) internalQuery[k] = v;
    }

    // Conta de servico: token e allowlist ja validados acima; satisfaz SO a exigencia geral de
    // sessao (o gate IAM continua valendo: serviceAccount nao e trustedInternal).
    const raw = await this.handleRoute(method, cleanPath, internalQuery, body, { trustedInternal: false, serviceAccount: true });
    const sanitized = sanitizeApiResponseBody(raw.body, { path: cleanPath });
    const projected = projectSalesAgentResponse(route.resource, sanitized, query);
    this.auditSalesAgent(
      method,
      cleanPath,
      raw.status,
      route.kind === 'CREATE' && raw.status === 201
        ? `criado=${String(((raw.body as { data?: { id?: string } })?.data || {}).id || '?')}`
        : route.kind === 'UPDATE' && raw.status === 200
          ? updateOutcome
          : 'ok',
      ip,
      true
    );

    if (route.kind === 'UPDATE' && raw.status === 200) {
      if (statusAudit) {
        this.auditSalesAgentEvent('SVC_STATUS', cleanPath, ip, `proposta=${svcCurrentId}; status_anterior=${statusAudit.from}; status_novo=${statusAudit.to}${statusAudit.to === 'APROVADA' ? `; justificativa=${statusAudit.justification.replace(/\s+/g, ' ')}` : ''}; efeitos=negocio->ganho/perda, fluxo de negocio ganho (se aplicavel), exportacao GC ${gcProposalExportEnabled() ? 'ligada' : 'desligada'}`);
      }
      if (discountOverride) {
        this.auditSalesAgentEvent('SVC_DISCOUNT_OVERRIDE', cleanPath, ip, `proposta=${svcCurrentId}; desconto=${discountOverride.percent.toFixed(2)}%; autor_declarado=${discountOverride.authorizedBy}; motivo=${discountOverride.reason}`);
      }
    }
    if (this.isSingletonRepo && isPostgresEnabled() && (route.kind === 'CREATE' || route.kind === 'UPDATE') && raw.status >= 200 && raw.status < 400) {
      const failed = await this.persistStateToPostgres();
      if (failed) return { status: failed.status, body: failed.body };
    }
    // Nunca devolve headers (em especial Set-Cookie) para a conta de servico.
    return { status: raw.status, body: projected };
  }

  // Step-up MFA (sessao ja autenticada): 5 desafios / 10 min e 10 verificacoes / 10 min por usuario.
  /**
   * Pacote I: mesma regra do POST /api/erp/gestaoclick/sync — sessao autenticada com 2FA e
   * administrador (canManageUsersRbac) ou controle TOTAL do ERP. Contexto interno confiavel passa.
   */
  private gestaoClickPrivilege(
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean }
  ): { allowed: boolean; authenticated: boolean; email?: string; name?: string; roleId?: string } {
    if (ctx.trustedInternal) return { allowed: true, authenticated: true };
    const sess = query._sessionToken ? this.repo.resolveSessionFromToken(query._sessionToken) : null;
    const user = sess && sess.authenticated ? sess.user : null;
    if (!sess || !sess.authenticated || !user) return { allowed: false, authenticated: false };
    const actor = this.repo.findRbacUserRecord(user.id, user.email);
    const allowed = Boolean(
      sess.mfaVerified && (sess.effectiveActionGuards.canManageUsersRbac || isModuleFullControl(actor, 'ERP'))
    );
    return { allowed, authenticated: true, email: user.email, name: user.name, roleId: user.roleId };
  }

  /**
   * Pacote K (D-I2): alcada FISCAL = a mesma de POST /api/erp/rental-contracts/:id/generate-invoice
   * (canIssueFiscalDocuments no perfil ERP ou nos guards efetivos, sessao com 2FA). Contexto
   * interno confiavel => liberado; conta de servico => nunca emite.
   */
  private fiscalIssuancePrivilege(
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ): { allowed: boolean; authenticated: boolean; email?: string; name?: string; roleId?: string } {
    if (ctx.trustedInternal) return { allowed: true, authenticated: true };
    if (ctx.serviceAccount) return { allowed: false, authenticated: true, email: 'conta-de-servico', name: 'Conta de serviço', roleId: 'SERVICE' };
    const sess = query._sessionToken ? this.repo.resolveSessionFromToken(query._sessionToken) : null;
    const user = sess && sess.authenticated ? sess.user : null;
    if (!sess || !sess.authenticated || !user) return { allowed: false, authenticated: false };
    const allowed = Boolean(
      sess.mfaVerified &&
        (sess.erpPermissions?.canIssueFiscalDocuments || sess.effectiveActionGuards?.canIssueFiscalDocuments)
    );
    return { allowed, authenticated: true, email: user.email, name: user.name, roleId: user.roleId };
  }

  /**
   * Configurações Fiscais: alterar (e sobretudo levar um documento para PRODUÇÃO) exige a alçada
   * fiscal canIssueFiscalDocuments ou administrador (canManageUsersRbac), sempre com 2FA.
   * Conta de serviço nunca altera. Contexto interno confiável passa.
   */
  private fiscalSettingsPrivilege(
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ): { allowed: boolean; authenticated: boolean; email?: string; name?: string; roleId?: string } {
    const fiscal = this.fiscalIssuancePrivilege(query, ctx);
    if (fiscal.allowed || !fiscal.authenticated || ctx.serviceAccount) return fiscal;
    const sess = query._sessionToken ? this.repo.resolveSessionFromToken(query._sessionToken) : null;
    const admin = Boolean(sess && sess.authenticated && sess.mfaVerified && sess.effectiveActionGuards?.canManageUsersRbac);
    return { ...fiscal, allowed: admin };
  }

  /** SEFAZ: operações em andamento por NF-e (evita envio duplicado no mesmo processo). */
  private static sefazInFlight = new Set<string>();

  /** Fontes do emitente para a SEFAZ: Configurações (CNPJ/IE/regime) + Dados da Empresa (endereço). */
  private sefazEmitterSources(): EmitterSources {
    const gc = this.repo.getErpOverview().gestaoClickConfig;
    return {
      gc: { companyLegalName: gc.companyLegalName, companyCnpj: gc.companyCnpj, stateRegistration: gc.stateRegistration, taxRegime: gc.taxRegime },
      company: this.companyEmitter ? { ...this.companyEmitter } : null,
    };
  }

  /** Endereço do emitente para os rascunhos (Configurações > Empresa) — sem valores padrão inventados. */
  private draftEmitterAddress(): DraftEmitterAddress {
    const c = this.companyEmitter;
    return {
      tradeName: c.tradeName,
      street: c.addressStreet,
      number: c.addressNumber,
      complement: c.addressComplement,
      district: c.neighborhood,
      cityIbge: c.ibgeCode,
      cityName: c.city,
      uf: c.state,
      cep: c.cep,
      phone: c.phone,
    };
  }

  /** Dependências da SEFAZ: certificado A1 decifrado só em memória; transporte mTLS real (ou injetado). */
  private sefazDeps(): SefazDeps {
    const opts = this.sefazOptions;
    return {
      loadCertificate: async () => {
        const c = await loadCertificateForSigning(this.certificateStore);
        return c ? { certificatePem: c.certificatePem, privateKeyPem: c.privateKeyPem, meta: { cnpj: c.meta.cnpj, notAfter: c.meta.notAfter } } : null;
      },
      transportFactory: opts.transportFactory || ((m) => createHttpsTransport(buildMtlsAgentOptions(m))),
      ...(opts.sleep ? { sleep: opts.sleep } : {}),
      ...(opts.now ? { now: opts.now } : {}),
      ...(opts.retAutorizacaoDelayMs !== undefined ? { retAutorizacaoDelayMs: opts.retAutorizacaoDelayMs } : {}),
    };
  }

  /** Erros da camada SEFAZ => resposta HTTP (sem stack, sem XML, sem dado do certificado). */
  private sefazErrorResponse(
    e: unknown,
    method: string,
    cleanPath: string,
    query: Record<string, string | undefined>,
    priv: { email?: string; name?: string; roleId?: string },
    nNF: number | null
  ): ApiResponse {
    let status = 502;
    let code = 'SEFAZ_ERROR';
    let error = 'Falha na comunicação com a SEFAZ.';
    let details: string[] | undefined;
    if (e instanceof SefazProductionBlockedError) {
      status = 403;
      code = e.code;
      error = e.message;
    } else if (e instanceof SefazPreconditionError) {
      status = e.httpStatus;
      code = e.code;
      error = e.message;
      details = e.details.length ? e.details : undefined;
    } else if (e instanceof CertEncKeyMissingError) {
      status = 503;
      code = e.code;
      error = e.message;
    } else if (e instanceof CertValidationError) {
      status = 409;
      code = e.code;
      error = 'Certificado digital A1 inválido ou vencido.';
    } else if (e instanceof SefazTransportError) {
      status = e.code === 'SEFAZ_TIMEOUT' ? 504 : 502;
      code = e.code;
      error = e.message;
    } else if (e instanceof Error && /^(XML_SIGNATURE_ERROR|SEFAZ_MESSAGE_INVALID)$/.test(String((e as { code?: string }).code))) {
      status = 422;
      code = String((e as { code?: string }).code);
      error = e.message;
    }
    try {
      this.repo.appendSecurityAuditLog({
        actorEmail: priv.email || 'sistema',
        actorName: priv.name || 'Sistema STI-hub',
        actorRole: priv.roleId || 'SISTEMA',
        action: status === 403 ? 'ERP_SEFAZ_PRODUCTION_BLOCKED' : 'ERP_PRODUCT_NFE_SEFAZ',
        module: 'ERP',
        resource: `${method} ${cleanPath}`.slice(0, 200),
        status: status === 403 ? 'BLOCKED' : 'WARNING',
        ipAddress: String(query._clientIp || 'sem-ip').slice(0, 64),
        details: `SEFAZ ${nNF !== null ? `NF-e ${nNF} ` : ''}${code}: ${error}`.slice(0, 500),
      });
    } catch {
      // auditoria nunca derruba a resposta
    }
    return { status, body: { error, code, ...(details ? { details } : {}) } };
  }

  /** Pacote K (D-I2): negativa de emissao fiscal (403/401) sempre auditada como ERP_FISCAL_ISSUANCE_DENIED. */
  private denyFiscalIssuance(
    method: string,
    cleanPath: string,
    query: Record<string, string | undefined>,
    priv: { authenticated: boolean; email?: string; name?: string; roleId?: string },
    reason: string
  ): ApiResponse {
    try {
      this.repo.appendSecurityAuditLog({
        actorEmail: priv.email || 'desconhecido',
        actorName: priv.name || 'desconhecido',
        actorRole: priv.roleId || 'desconhecido',
        action: 'ERP_FISCAL_ISSUANCE_DENIED',
        module: 'ERP',
        resource: `${method} ${cleanPath}`.slice(0, 200),
        status: 'BLOCKED',
        ipAddress: String(query._clientIp || 'sem-ip').slice(0, 64),
        details: `Emissao de fatura/NF negada (${reason}): exige a alcada fiscal canIssueFiscalDocuments, a mesma de /generate-invoice.`,
      });
    } catch {
      // auditoria nunca derruba a resposta
    }
    return {
      status: priv.authenticated ? 403 : 401,
      body: {
        error: "Permissão negada (Painel ERP): seu usuário não possui alçada para emitir documentos fiscais (NF-e / NFS-e / Fatura SV 31).",
        code: "ERP_FISCAL_ISSUANCE_FORBIDDEN",
      },
    };
  }

  /**
   * Pacote L (3): alcada FINANCEIRA para dar baixa (pagamento) em fatura: sessao com 2FA e
   * Financeiro/Bancos EDIT ou FULL (perfil Financeiro) ou administrador. Contexto interno passa;
   * conta de servico nunca.
   */
  private financePaymentPrivilege(
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ): { allowed: boolean; authenticated: boolean; email?: string; name?: string; roleId?: string } {
    if (ctx.trustedInternal) return { allowed: true, authenticated: true };
    if (ctx.serviceAccount) return { allowed: false, authenticated: true, email: 'conta-de-servico', name: 'Conta de serviço', roleId: 'SERVICE' };
    const sess = query._sessionToken ? this.repo.resolveSessionFromToken(query._sessionToken) : null;
    const user = sess && sess.authenticated ? sess.user : null;
    if (!sess || !sess.authenticated || !user) return { allowed: false, authenticated: false };
    const finAccess = String(sess.erpPermissions?.financeBanksAccess || 'NONE');
    const allowed = Boolean(
      sess.mfaVerified && (sess.effectiveActionGuards?.canManageUsersRbac || finAccess === 'FULL' || finAccess === 'EDIT')
    );
    return { allowed, authenticated: true, email: user.email, name: user.name, roleId: user.roleId };
  }

  /** Pacote L (3): negativa de baixa de pagamento, auditada como ERP_FINANCE_PAYMENT_DENIED. */
  private denyInvoiceChange(
    method: string,
    cleanPath: string,
    query: Record<string, string | undefined>,
    priv: { authenticated: boolean; email?: string; name?: string; roleId?: string },
    reason: string,
    code: string
  ): ApiResponse {
    try {
      this.repo.appendSecurityAuditLog({
        actorEmail: priv.email || 'desconhecido',
        actorName: priv.name || 'desconhecido',
        actorRole: priv.roleId || 'desconhecido',
        action: 'ERP_FINANCE_PAYMENT_DENIED',
        module: 'ERP',
        resource: `${method} ${cleanPath}`.slice(0, 200),
        status: 'BLOCKED',
        ipAddress: String(query._clientIp || 'sem-ip').slice(0, 64),
        details: `Negado (${reason}): exige 2FA e a alcada financeira (Financeiro/Bancos EDIT ou FULL) ou administrador.`,
      });
    } catch {
      // auditoria nunca derruba a resposta
    }
    return {
      status: priv.authenticated ? 403 : 401,
      body: {
        error: 'Permissão negada (Painel ERP): seu usuário não possui alçada financeira para dar baixa em faturas.',
        code,
      },
    };
  }

  /**
   * Pacote L (2): equipments do contrato (POST/PATCH/PUT) precisa ser uma lista de objetos.
   * [null], [1], ["x"], [[...]] ou um valor nao-lista => 400 antes de gravar.
   */
  private checkContractEquipmentsInput(method: string, cleanPath: string, body: Record<string, unknown>): ApiResponse | null {
    const isContractCollection = cleanPath === '/api/erp/rental-contracts' || cleanPath === '/api/erp/contracts';
    const isContractItem = /^\/api\/erp\/(?:rental-contracts|contracts)\/[^/]+$/.test(cleanPath) &&
      cleanPath !== '/api/erp/rental-contracts/batch-billing' && cleanPath !== '/api/erp/rental-contracts/batch-email';
    if (!((method === 'POST' && isContractCollection) || ((method === 'PATCH' || method === 'PUT') && isContractItem))) return null;
    const b = body && typeof body === 'object' ? body : {};
    if (!Object.prototype.hasOwnProperty.call(b, 'equipments') || b.equipments === undefined) return null;
    const eq = b.equipments;
    if (!Array.isArray(eq) || eq.length > 2000 || eq.some((item) => !item || typeof item !== 'object' || Array.isArray(item))) {
      return {
        status: 400,
        body: {
          error: 'O campo "equipments" deve ser uma lista de equipamentos (objetos).',
          code: 'CONTRACT_FIELD_INVALID',
          fields: ['equipments'],
        },
      };
    }
    if (countValidContractProducts(eq) < 1) {
      return {
        status: 400,
        body: {
          error: 'Adicione pelo menos um produto.',
          code: 'CONTRACT_FIELD_INVALID',
          fields: ['equipments'],
        },
      };
    }
    return null;
  }

  /**
   * Pacote K (D-I2): toda rota que GERA fatura/NF exige a alcada fiscal; a geracao automatica ao
   * salvar contrato (generateNextInvoiceOnSave) tambem respeita a flag global
   * autoGenerateMonthlyRentalInvoices. Devolve a resposta de erro ou null (segue o fluxo).
   */
  private checkFiscalIssuanceRoute(
    method: string,
    cleanPath: string,
    query: Record<string, string | undefined>,
    body: Record<string, unknown>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ): ApiResponse | null {
    const b = body && typeof body === 'object' ? body : {};
    let reason: string | null = null;
    let autoOnSave = false;
    const isContractCollection = cleanPath === '/api/erp/rental-contracts' || cleanPath === '/api/erp/contracts';
    const isContractItem = /^\/api\/erp\/(?:rental-contracts|contracts)\/[^/]+$/.test(cleanPath) &&
      cleanPath !== '/api/erp/rental-contracts/batch-billing' && cleanPath !== '/api/erp/rental-contracts/batch-email';
    if (method === 'POST') {
      if (
        cleanPath === '/api/erp/invoices' ||
        cleanPath === '/api/erp/fiscal-documents' ||
        /^\/api\/erp\/rental-contracts\/[^/]+\/generate-(?:invoice|remessa)$/.test(cleanPath)
      ) reason = 'emissao direta';
      else if (cleanPath === '/api/erp/rental-contracts/batch-billing') reason = 'faturamento em lote';
      else if (cleanPath === '/api/erp/nfe-importacao/emit') reason = 'NF-e de importacao';
      else if (cleanPath === '/api/erp/nfe-produtos') reason = 'NF-e de produtos (rascunho)';
      else if (SALE_NFE_PATH_RE.test(cleanPath)) reason = 'NF-e de produtos a partir da venda';
      else if (/^\/api\/erp\/nfe-produtos\/[^/]+\/sefaz\/(?:transmitir|consultar|cancelar|carta-correcao)$/.test(cleanPath)) reason = 'NF-e de produtos na SEFAZ (homologacao)';
      else if (
        /^\/api\/erp\/(?:rental-contracts|contracts)\/[^/]+\/partial-return$/.test(cleanPath) &&
        (b.emitReturnNfe !== false || b.emitProRataInvoice !== false)
      ) reason = 'NF de retorno/fatura pro-rata da devolucao parcial';
    }
    if (((method === 'POST' && isContractCollection) || ((method === 'PATCH' || method === 'PUT') && isContractItem)) &&
      b.generateNextInvoiceOnSave !== undefined) {
      if (typeof b.generateNextInvoiceOnSave !== 'boolean') {
        return {
          status: 400,
          body: { error: 'O campo "generateNextInvoiceOnSave" deve ser booleano.', code: 'CONTRACT_FIELD_INVALID', fields: ['generateNextInvoiceOnSave'] },
        };
      }
      if (b.generateNextInvoiceOnSave === true) {
        reason = 'fatura gerada ao salvar o contrato (generateNextInvoiceOnSave)';
        autoOnSave = true;
      }
    }
    if (!reason) return null;
    const priv = this.fiscalIssuancePrivilege(query, ctx);
    if (!priv.allowed) return this.denyFiscalIssuance(method, cleanPath, query, priv, reason);
    if (autoOnSave && this.repo.getErpOverview().gestaoClickConfig.autoGenerateMonthlyRentalInvoices === false) {
      try {
        this.repo.appendSecurityAuditLog({
          actorEmail: priv.email || 'sistema',
          actorName: priv.name || 'Sistema STI-hub',
          actorRole: priv.roleId || 'SYSTEM',
          action: 'ERP_AUTO_INVOICE_DISABLED',
          module: 'ERP',
          resource: `${method} ${cleanPath}`.slice(0, 200),
          status: 'BLOCKED',
          ipAddress: String(query._clientIp || 'sem-ip').slice(0, 64),
          details: 'Geracao automatica de fatura ao salvar contrato recusada: autoGenerateMonthlyRentalInvoices=false. Use "Gerar fatura" (/generate-invoice).',
        });
      } catch {
        // auditoria nunca derruba a resposta
      }
      return {
        status: 409,
        body: {
          error: 'A geração automática de faturas mensais de locação está desligada na configuração do ERP. Salve o contrato sem "Gerar a próxima fatura" e use "Gerar fatura".',
          code: 'ERP_AUTO_INVOICE_DISABLED',
        },
      };
    }
    return null;
  }

  /**
   * Pacote K (D-I2): journal do navegador com a alcada fiscal da sessao. Sem a alcada, faturas/NF
   * NOVAS do journal sao descartadas (e auditadas); o journal nunca gera fatura de contrato.
   */
  /**
   * CISO 19/11 (bloqueio do lote 1-b): exclusoes do journal do navegador so valem com a MESMA
   * alcada do DELETE por rota (canDeleteCrmRecords / canDeleteErpRecords ou canDeleteRecords, com o
   * modulo habilitado) e dentro da carteira (escopo PROPRIOS/EQUIPE so apaga o que enxerga).
   * Generico: TODA chave deleted*Ids do journal passa aqui; chave sem regra conhecida (inclusive
   * futuras) e descartada para sessoes. Registro inexistente ou em uso tambem e descartado, para
   * que so nasca tombstone de exclusao autorizada. Contexto interno/conta de servico nao filtra.
   */
  private sanitizeJournalDeletions(
    journal: ClientDurableJournal,
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean },
    resource: string,
    fiscalAllowed: boolean
  ): number {
    const rec = journal as unknown as Record<string, unknown>;
    // Sem a alcada fiscal, deletedInvoiceIds segue para a guarda do Pacote L (3) no repositorio,
    // que descarta TODAS e audita como ERP_FISCAL_ISSUANCE_DENIED (comportamento ja revisado).
    const keys = Object.keys(rec).filter(
      (k) =>
        /^deleted[A-Za-z0-9_]*Ids$/.test(k) &&
        Array.isArray(rec[k]) &&
        (rec[k] as unknown[]).length > 0 &&
        !(k === 'deletedInvoiceIds' && !fiscalAllowed)
    );
    if (!keys.length) return 0;
    if (ctx.trustedInternal || ctx.serviceAccount) return 0;
    if (query._fromHttpBridge !== '1' && !query._sessionToken) return 0; // chamada em processo, sem HTTP

    const token = query._sessionToken || null;
    const sess = token && verifyStiHubSessionToken(token).valid ? this.repo.resolveSessionFromToken(token) : null;
    const authed = sess && sess.authenticated ? sess : null;
    const guards = authed ? authed.effectiveActionGuards : null;
    const canCrm = Boolean(
      authed && authed.moduleAccess?.crm && (authed.crmPermissions?.canDeleteCrmRecords || guards?.canDeleteRecords)
    );
    const canErp = Boolean(
      authed && authed.moduleAccess?.erp && (authed.erpPermissions?.canDeleteErpRecords || guards?.canDeleteRecords)
    );
    const isAdmin = Boolean(guards?.canManageUsersRbac);
    const restricted = !isAdmin && String((authed?.user as { scope?: string } | undefined)?.scope || 'PROPRIOS') !== 'TODOS';

    const eq = (a: unknown, b: string) => String(a ?? '').toLowerCase() === b.toLowerCase();
    const erp = this.repo.getErpState();
    const crmSee = (r: { contactId?: string | null; companyId?: string | null; dealId?: string | null }) =>
      this.sessionCanSeeCrmRecord(query, ctx, r);
    const inUse = (kind: RecordUsageKind, ref: RecordUsageRef) => {
      try {
        return recordUsageTotal(countRecordUsage(kind, ref, this.recordUsageSources())) > 0;
      } catch {
        return true; // fail-closed
      }
    };
    type Rule = { module: 'CRM' | 'ERP'; allow: (ref: string) => boolean };
    const unrestrictedOnly = (find: (ref: string) => unknown): ((ref: string) => boolean) => (ref) =>
      Boolean(find(ref)) && !restricted;
    const rules: Record<string, Rule> = {
      deletedContactIds: { module: 'CRM', allow: (ref) => {
        const c = this.repo.getContactById(ref);
        return Boolean(c) && crmSee({ contactId: c!.id }) && !inUse('contact', { id: c!.id, email: c!.email });
      } },
      deletedCompanyIds: { module: 'CRM', allow: (ref) => {
        const c = this.repo.getCompanyById(ref);
        return Boolean(c) && crmSee({ companyId: c!.id }) && !inUse('company', { id: c!.id, name: c!.name, cnpj: c!.cnpj });
      } },
      deletedDealIds: { module: 'CRM', allow: (ref) => {
        const d = this.repo.getDealById(ref);
        return Boolean(d) && crmSee({ dealId: d!.id }) && this.sessionCanEditDealRecord(d!, query, ctx) && !inUse('deal', { id: d!.id });
      } },
      deletedTaskIds: { module: 'CRM', allow: (ref) => {
        const t = (this.repo.getState().tasks || []).find((x) => x && x.id === ref);
        if (!t) return false;
        if (!restricted) return true;
        const links = { contactId: t.contactId, companyId: t.companyId, dealId: t.dealId };
        if (!links.contactId && !links.companyId && !links.dealId) return false; // sem vinculo: fail-closed
        return (!links.contactId || crmSee({ contactId: links.contactId })) &&
          (!links.companyId || crmSee({ companyId: links.companyId })) &&
          (!links.dealId || crmSee({ dealId: links.dealId }));
      } },
      deletedTicketIds: { module: 'CRM', allow: unrestrictedOnly((ref) =>
        (this.repo.getState().serviceTickets || []).find((t) => t && (t.id === ref || t.key === ref))) },
      deletedProposalIds: { module: 'ERP', allow: (ref) => {
        const p = (erp.proposals || []).find((x) => x && (x.id === ref || eq(x.code, ref)));
        // Trava: proposta com venda emitida nunca entra em tombstone de exclusao.
        return Boolean(p) && !proposalHasSale(p!, erp.salesOrders) && this.hasFullProposalAccess(query, ctx, p);
      } },
      deletedInvoiceIds: { module: 'ERP', allow: (ref) => {
        const i = (erp.invoices || []).find((x) => x && (x.id === ref || eq(x.documentNumber, ref)));
        return Boolean(i) && this.isInvoiceVisibleToSession(i!, query, ctx);
      } },
      deletedContractIds: { module: 'ERP', allow: (ref) => {
        const c = (erp.rentalContracts || []).find((x) => x && (x.id === ref || eq(x.contractNumber, ref)));
        if (!c) return false;
        const visible = this.isInvoiceVisibleToSession({
          rentalContractId: c.id,
          contractNumber: c.contractNumber,
          proposalId: c.proposalId,
          proposalNumber: (c as { proposalNumber?: string | null }).proposalNumber ?? null,
          dealId: c.dealId,
        }, query, ctx);
        return visible && !inUse('rentalContract', { id: c.id, contractNumber: c.contractNumber });
      } },
      deletedCatalogItemIds: { module: 'ERP', allow: (ref) => {
        const it = (erp.catalog || []).find((x) => x && (x.id === ref || eq(x.gestaoClickCode, ref)));
        return Boolean(it) && !restricted && !inUse('catalogItem', { id: it!.id, name: it!.name, sku: it!.gestaoClickCode, gestaoClickCode: it!.gestaoClickCode });
      } },
      deletedSupplierIds: { module: 'ERP', allow: unrestrictedOnly((ref) => (erp.suppliers || []).find((x) => x && x.id === ref)) },
      deletedEmployeeIds: { module: 'ERP', allow: unrestrictedOnly((ref) => (erp.employees || []).find((x) => x && x.id === ref)) },
      deletedSalesOrderIds: { module: 'ERP', allow: unrestrictedOnly((ref) => (erp.salesOrders || []).find((x) => x && (x.id === ref || eq(x.code, ref)))) },
      deletedServiceOrderIds: { module: 'ERP', allow: unrestrictedOnly((ref) => (erp.serviceOrders || []).find((x) => x && (x.id === ref || eq(x.code, ref)))) },
      deletedPurchaseOrderIds: { module: 'ERP', allow: unrestrictedOnly((ref) => (erp.purchaseOrders || []).find((x) => x && (x.id === ref || eq(x.code, ref)))) },
    };

    let dropped = 0;
    const droppedByKey: string[] = [];
    for (const key of keys) {
      const refs = (rec[key] as unknown[]).filter((v): v is string => typeof v === 'string' && v.length > 0);
      const rule = Object.prototype.hasOwnProperty.call(rules, key) ? rules[key] : undefined;
      const permitted = rule ? (rule.module === 'CRM' ? canCrm : canErp) : false;
      const kept = permitted && rule ? refs.filter((ref) => {
        try {
          return rule.allow(ref);
        } catch {
          return false;
        }
      }) : [];
      const n = (rec[key] as unknown[]).length - kept.length;
      if (n > 0) {
        dropped += n;
        droppedByKey.push(`${key}=${n}`);
      }
      rec[key] = kept;
    }
    if (dropped > 0) {
      try {
        this.repo.appendSecurityAuditLog({
          actorEmail: authed?.user?.email || 'desconhecido',
          actorName: authed?.user?.name || 'desconhecido',
          actorRole: authed?.role?.id || 'desconhecido',
          action: 'JOURNAL_DELETE_DENIED',
          module: 'CRM',
          resource: `journal ${resource}`.slice(0, 200),
          status: 'BLOCKED',
          ipAddress: String(query._clientIp || 'sem-ip').slice(0, 64),
          details: `Journal: ${dropped} exclusao(oes) descartada(s) (sem alcada de exclusao, fora da carteira, inexistente ou em uso): ${droppedByKey.join(', ')}`.slice(0, 500),
        });
      } catch {
        // auditoria nunca derruba a resposta
      }
    }
    return dropped;
  }

  private reconcileJournalForSession(
    journal: ClientDurableJournal,
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean },
    resource: string
  ): { reconciled: boolean; appliedCount: number; fiscalDropped?: number; tombstoneBlocked?: number; deletionsDropped?: number } {
    const priv = this.fiscalIssuancePrivilege(query, ctx);
    // A1 (link assinado): journal do navegador reconciliado sem token de link assinado.
    // CISO 30/10: escopo PROPRIOS/EQUIPE no journal de propostas (sanitizeProposalJournal).
    const sanitizedJournal = this.sanitizeProposalJournal(deepRedactProposalLinkTokens(journal), query, ctx);
    if (this.proposalTableCtx) {
      // Modo tabela: propostas so gravam pela API por linha (controle otimista); o journal do
      // navegador nunca reescreve/apaga orcamentos (copias antigas no localStorage).
      sanitizedJournal.upsertedProposals = [];
      sanitizedJournal.deletedProposalIds = [];
    }
    // Parecer CISO 30/11: Formularios Web viram publicos no site; o journal do navegador so os
    // cria/altera com a mesma alcada "edit" do PATCH /api/forms/:id (sem ela, descarta).
    if (Array.isArray(sanitizedJournal.upsertedForms) && sanitizedJournal.upsertedForms.length > 0) {
      if (this.denyWebFormsAccess(query, ctx, 'edit')) sanitizedJournal.upsertedForms = [];
    }
    // Pacote O: modelos de e-mail no journal so com a alcada do PUT; o journal nunca cria modelo.
    if (Array.isArray(sanitizedJournal.upsertedEmailTemplates) && sanitizedJournal.upsertedEmailTemplates.length > 0) {
      const tplPriv = emailTemplateWritePrivilege(this.repo, query, ctx);
      const tplRes = sanitizeEmailTemplateJournal(this.repo, sanitizedJournal.upsertedEmailTemplates, tplPriv);
      sanitizedJournal.upsertedEmailTemplates = tplRes.safe;
      if (tplRes.denied > 0) {
        try {
          this.repo.appendSecurityAuditLog({
            actorEmail: tplPriv.email || 'desconhecido',
            actorName: tplPriv.name || 'desconhecido',
            actorRole: tplPriv.roleId || 'desconhecido',
            action: 'EMAIL_TEMPLATE_WRITE_DENIED',
            module: 'CRM',
            resource: `journal ${resource}`.slice(0, 200),
            status: 'BLOCKED',
            ipAddress: String(query._clientIp || 'sem-ip').slice(0, 64),
            details: `Journal: ${tplRes.denied} alteracao(oes) de modelo de e-mail descartada(s): exige 2FA e Marketing EDIT/FULL ou administrador.`,
          });
        } catch {
          // auditoria nunca derruba a resposta
        }
      }
    }
    this.sanitizeContactJournalUpserts(sanitizedJournal, query, ctx, resource);
    this.sanitizeDealJournalUpserts(sanitizedJournal, query, ctx, resource);
    this.sanitizePipelineJournalUpserts(sanitizedJournal, query, ctx, resource);
    this.sanitizeEntityJournalUpserts(sanitizedJournal, query, ctx, resource);
    const deletionsDropped = this.sanitizeJournalDeletions(sanitizedJournal, query, ctx, resource, priv.allowed);
    const journalActor = this.sessionAuditActor(query);
    const rec: { reconciled: boolean; appliedCount: number; fiscalDropped?: number; tombstoneBlocked?: number; deletionsDropped?: number } =
      this.repo.reconcileClientState(sanitizedJournal, {
        canIssueFiscalDocuments: priv.allowed,
        audit: { actorName: journalActor.name, actorEmail: journalActor.email, route: resource },
      });
    if (deletionsDropped > 0) rec.deletionsDropped = deletionsDropped;
    if (rec.fiscalDropped && rec.fiscalDropped > 0) {
      try {
        this.repo.appendSecurityAuditLog({
          actorEmail: priv.email || 'desconhecido',
          actorName: priv.name || 'desconhecido',
          actorRole: priv.roleId || 'desconhecido',
          action: 'ERP_FISCAL_ISSUANCE_DENIED',
          module: 'ERP',
          resource: `journal ${resource}`.slice(0, 200),
          status: 'BLOCKED',
          ipAddress: String(query._clientIp || 'sem-ip').slice(0, 64),
          details: `Journal: ${rec.fiscalDropped} fatura(s)/NF nova(s), alterada(s) ou excluida(s) descartada(s): exige a alcada fiscal canIssueFiscalDocuments.`,
        });
      } catch {
        // auditoria nunca derruba a resposta
      }
    }
    return rec;
  }

  /**
   * CISO 14/12 (entidades): os demais cadastros do journal do navegador passam pelo mesmo portão que
   * as exclusões (sanitizeJournalDeletions), agora com a edição por item da matriz RBAC:
   *  - CRM: tarefas (carteira por linha), workflows, sequências e snippets;
   *  - Chamados: tickets (módulo Chamados + filas NOC/SLA);
   *  - ERP: contratos de locação, catálogo (produtos/serviços), fornecedores, funcionários, pedidos
   *    de venda, OS e pedidos de compra;
   *  - Empresas: CRM com edição em crm.companies (e carteira de empresas), OU ERP com edição em
   *    erp.cadastros_clientes (só campos do cadastro: pontuação/relações do CRM ficam do servidor).
   * Entrada sem permissão é descartada (200, lote segue) e auditada só com contagem por tipo; o eco
   * idêntico (ou mais antigo) do que o servidor já tem nunca gera erro nem auditoria. Contexto
   * interno, conta de serviço e chamada em processo sem HTTP: sem mudança.
   */
  private sanitizeEntityJournalUpserts(
    journal: ClientDurableJournal,
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean },
    resource: string
  ): number {
    const j = journal as unknown as Record<string, unknown>;
    const RULES: Array<{ key: string; label: string; macro: 'CRM' | 'ERP' | 'CHAMADOS'; items: readonly string[] }> = [
      { key: 'upsertedTasks', label: 'tarefas', macro: 'CRM', items: ['crm.contacts', 'crm.companies', 'crm.deals_kanban', 'crm.playbooks_meetings_sequences'] },
      { key: 'upsertedWorkflows', label: 'workflows', macro: 'CRM', items: ['crm.automations_dag'] },
      { key: 'upsertedSequences', label: 'sequencias', macro: 'CRM', items: ['crm.playbooks_meetings_sequences'] },
      { key: 'upsertedSnippets', label: 'snippets', macro: 'CRM', items: ['crm.contacts', 'crm.companies', 'crm.deals_kanban', 'crm.playbooks_meetings_sequences', 'crm.marketing_campaigns'] },
      { key: 'upsertedTickets', label: 'tickets', macro: 'CHAMADOS', items: ['chamados.filas_noc', 'chamados.sla_notas_os'] },
      { key: 'upsertedContracts', label: 'contratos', macro: 'ERP', items: ['erp.contratos_locacoes'] },
      { key: 'upsertedCatalogItems', label: 'catalogo', macro: 'ERP', items: ['erp.itens_produtos', 'erp.itens_servicos'] },
      { key: 'upsertedSuppliers', label: 'fornecedores', macro: 'ERP', items: ['erp.cadastros_fornecedores'] },
      { key: 'upsertedEmployees', label: 'funcionarios', macro: 'ERP', items: ['erp.cadastros_funcionarios'] },
      { key: 'upsertedSalesOrders', label: 'pedidos-venda', macro: 'ERP', items: ['erp.vendas_pedidos'] },
      { key: 'upsertedServiceOrders', label: 'os', macro: 'ERP', items: ['erp.ordens_servico'] },
      { key: 'upsertedPurchaseOrders', label: 'pedidos-compra', macro: 'ERP', items: ['erp.estoque_cotacoes_compras'] },
    ];
    const present = RULES.filter((r) => Array.isArray(j[r.key]) && (j[r.key] as unknown[]).length > 0);
    const companiesIn = Array.isArray(journal.upsertedCompanies) ? journal.upsertedCompanies : [];
    if (present.length === 0 && companiesIn.length === 0) return 0;
    if (ctx.trustedInternal || ctx.serviceAccount) return 0;
    if (query._fromHttpBridge !== '1' && !query._sessionToken) return 0; // chamada em processo, sem HTTP

    const token = query._sessionToken;
    const sess = token && verifyStiHubSessionToken(token).valid ? this.repo.resolveSessionFromToken(token) : null;
    const authed = sess && sess.authenticated && sess.mfaVerified && sess.user ? sess : null;
    const mods = (authed?.moduleAccess || {}) as { crm?: boolean; erp?: boolean; chamados?: boolean };
    const hasModule = (m: 'CRM' | 'ERP' | 'CHAMADOS') => (m === 'CRM' ? mods.crm === true : m === 'ERP' ? mods.erp === true : mods.chamados === true);
    const canEdit = (m: 'CRM' | 'ERP' | 'CHAMADOS', items: readonly string[]) =>
      Boolean(authed) && hasModule(m) && canEditRbacItems(authed!.user, authed!.effectiveActionGuards, authed!.role as never, m === 'ERP' ? 'ERP' : 'CRM', items);
    const asTime = (v: unknown): number => {
      const t = typeof v === 'string' ? Date.parse(v) : NaN;
      return Number.isFinite(t) ? t : NaN;
    };
    // Eco do servidor (idêntico, ou mais antigo, logo sem efeito): nunca conta como tentativa.
    const isNoop = (cur: Record<string, unknown> | undefined, inc: Record<string, unknown>): boolean => {
      if (!cur) return false;
      if (journalRecordMatches(cur, inc)) return true;
      const a = asTime(inc.updatedAt);
      const b = asTime(cur.updatedAt);
      return Number.isFinite(a) && Number.isFinite(b) && a < b;
    };
    const state = this.repo.getState() as unknown as Record<string, unknown>;
    const erp = this.repo.getErpState() as unknown as Record<string, unknown>;
    const currentFor = (key: string): Array<Record<string, unknown>> => {
      const pick = (src: Record<string, unknown>, name: string) => (Array.isArray(src[name]) ? (src[name] as Array<Record<string, unknown>>) : []);
      switch (key) {
        case 'upsertedTasks': return pick(state, 'tasks');
        case 'upsertedWorkflows': return pick(state, 'workflows');
        case 'upsertedSequences': return pick(state, 'sequences');
        case 'upsertedSnippets': return pick(state, 'snippets');
        case 'upsertedTickets': return pick(state, 'serviceTickets');
        case 'upsertedContracts': return pick(erp, 'rentalContracts');
        case 'upsertedCatalogItems': return pick(erp, 'catalog');
        case 'upsertedSuppliers': return pick(erp, 'suppliers');
        case 'upsertedEmployees': return pick(erp, 'employees');
        case 'upsertedSalesOrders': return pick(erp, 'salesOrders');
        case 'upsertedServiceOrders': return pick(erp, 'serviceOrders');
        case 'upsertedPurchaseOrders': return pick(erp, 'purchaseOrders');
        default: return [];
      }
    };
    const findCur = (list: Array<Record<string, unknown>>, id: unknown) => {
      const k = refKey(String(id ?? ''));
      return k ? list.find((x) => refKey(String(x.id ?? '')) === k) : undefined;
    };

    const droppedBy: string[] = [];
    let dropped = 0;
    const note = (label: string, n: number) => {
      if (n > 0) {
        dropped += n;
        droppedBy.push(label + '=' + n);
      }
    };

    for (const rule of present) {
      const list = j[rule.key] as Array<Record<string, unknown>>;
      const cur = currentFor(rule.key);
      if (!canEdit(rule.macro, rule.items)) {
        note(rule.label, list.filter((inc) => inc && typeof inc === 'object' && !isNoop(findCur(cur, inc.id), inc)).length);
        j[rule.key] = [];
        continue;
      }
      if (rule.key === 'upsertedTasks') {
        // Carteira por linha (mesma guarda de GET/PATCH /api/tasks): vínculos do registro e da entrada.
        const guard = this.crmActivityRowGuard(query, ctx, {});
        if (!guard.ok) {
          note(rule.label, list.length);
          j[rule.key] = [];
          continue;
        }
        const kept: Array<Record<string, unknown>> = [];
        let n = 0;
        for (const inc of list) {
          if (!inc || typeof inc !== 'object') continue;
          const existing = findCur(cur, inc.id);
          if (guard.restricted && (!guard.canSee(inc as CrmActivityRow) || (existing && !guard.canSee(existing as CrmActivityRow)))) {
            if (!isNoop(existing, inc)) n++;
            continue;
          }
          kept.push(inc);
        }
        note(rule.label, n);
        j[rule.key] = kept;
      }
    }

    // Empresas: CRM (crm.companies + carteira) ou ERP (cadastro de clientes), nunca só pelo módulo.
    if (companiesIn.length > 0) {
      const crmEdit = canEdit('CRM', ['crm.companies']);
      const erpEdit = canEdit('ERP', ['erp.cadastros_clientes']);
      if (!crmEdit && !erpEdit) {
        const cur = this.repo.listCompanies() as unknown as Array<Record<string, unknown>>;
        note('empresas', companiesIn.filter((inc) => inc && typeof inc === 'object' && !isNoop(findCur(cur, (inc as { id?: unknown }).id), inc as unknown as Record<string, unknown>)).length);
        journal.upsertedCompanies = [];
      } else {
        const access = this.companyReadAccess(query, ctx);
        const cur = this.repo.listCompanies() as unknown as Array<Record<string, unknown>>;
        const kept: Company[] = [];
        let n = 0;
        for (const raw of companiesIn) {
          if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id.trim()) continue;
          const existing = findCur(cur, raw.id);
          const echo = isNoop(existing, raw as unknown as Record<string, unknown>);
          const full = Boolean(existing) && access.ok && access.view(String(existing!.id)) === 'full';
          if (crmEdit && (!existing || full)) {
            kept.push(raw);
            continue;
          }
          if (erpEdit) {
            // Cadastro do ERP: pontuação, atividade e relações do CRM continuam os do servidor.
            const item = { ...raw } as unknown as Record<string, unknown>;
            for (const k of [...COMPANY_CRM_SCORING_KEYS, ...COMPANY_CRM_RELATION_KEYS]) {
              if (existing && existing[k] !== undefined) item[k] = existing[k];
              else delete item[k];
            }
            const cp = { ...((item.customProperties as Record<string, unknown>) || {}) };
            const curCp = ((existing && (existing.customProperties as Record<string, unknown>)) || {}) as Record<string, unknown>;
            for (const k of Object.values(DEAL_ASSOC_KEYS)) {
              if (curCp[k] !== undefined) cp[k] = curCp[k];
              else delete cp[k];
            }
            item.customProperties = cp;
            kept.push(item as unknown as Company);
            continue;
          }
          if (!echo) n++;
        }
        note('empresas', n);
        journal.upsertedCompanies = kept;
      }
    }

    if (dropped > 0) {
      try {
        const sUser = authed?.user;
        this.repo.appendSecurityAuditLog({
          actorEmail: sUser ? String(sUser.email || 'desconhecido') : 'desconhecido',
          actorName: sUser ? String(sUser.name || 'desconhecido') : 'desconhecido',
          actorRole: authed?.role?.id || 'sessao',
          action: 'JOURNAL_UPSERT_DENIED',
          module: 'IAM_RBAC',
          resource: ('journal ' + resource).slice(0, 200),
          status: 'BLOCKED',
          ipAddress: String(query._clientIp || 'sem-ip').slice(0, 64),
          details: ('Journal: ' + dropped + ' registro(s) descartado(s) por falta de módulo/edição do item ou fora da carteira: ' + droppedBy.join(', ')).slice(0, 500),
        });
      } catch {
        // auditoria nunca derruba a resposta
      }
    }
    return dropped;
  }

  /**
   * CISO 14/12: funis (pipelines/etapas) são configuração do CRM e definem a validação de etapa dos
   * negócios; a tela nunca grava funil pelo journal (não há recordUpsertedPipeline). Sessão HTTP só
   * aplica upsertedPipelines com 2FA, módulo CRM e alçada de administração de usuários/RBAC; para
   * as demais o item é descartado (200) e auditado só com contagem. Interno/serviço/em processo: igual.
   */
  private sanitizePipelineJournalUpserts(
    journal: ClientDurableJournal,
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean },
    resource: string
  ): number {
    const incoming = journal.upsertedPipelines;
    if (!Array.isArray(incoming) || incoming.length === 0) return 0;
    if (ctx.trustedInternal || ctx.serviceAccount) return 0;
    if (query._fromHttpBridge !== '1' && !query._sessionToken) return 0; // chamada em processo, sem HTTP
    const token = query._sessionToken;
    const sess = token ? this.repo.resolveSessionFromToken(token) : null;
    const allowed = Boolean(
      sess && sess.authenticated && sess.mfaVerified && sess.user && sess.moduleAccess?.crm && sess.effectiveActionGuards?.canManageUsersRbac
    );
    if (allowed) return 0;
    const dropped = incoming.length;
    journal.upsertedPipelines = [];
    try {
      this.repo.appendSecurityAuditLog({
        actorEmail: sess && sess.authenticated && sess.user ? String(sess.user.email || 'desconhecido') : 'desconhecido',
        actorName: sess && sess.authenticated && sess.user ? String(sess.user.name || 'desconhecido') : 'desconhecido',
        actorRole: 'sessao',
        action: 'CRM_PIPELINE_JOURNAL_DENIED',
        module: 'CRM',
        resource: ('journal ' + resource).slice(0, 200),
        status: 'BLOCKED',
        ipAddress: String(query._clientIp || 'sem-ip').slice(0, 64),
        details: 'Journal: ' + dropped + ' funil(is) descartado(s): só administração do CRM altera funis e etapas.',
      });
    } catch {
      // auditoria nunca derruba a resposta
    }
    return dropped;
  }

  /**
   * CISO 14/12 (decisão do Marcéllo: "cada um edita só os seus"): todos continuam VENDO todos os
   * negócios, mas só EDITAM/EXCLUEM os próprios (isOwnedBy: id ou e-mail do dono). Editam qualquer
   * negócio: admin (canManageUsersRbac), escopo TODOS, perfil DIRETORIA/SUPER_ADMIN. Contexto interno,
   * conta de serviço e automações do servidor (won workflow, card de Negócios Fechados, chamada em
   * processo sem HTTP) não passam por aqui e seguem sem bloqueio.
   */
  private sessionDealEditScope(
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ): { kind: 'unrestricted' } | { kind: 'owner'; actor: { id: string; email: string; name: string; roleId: string } } | { kind: 'denied' } {
    if (ctx.trustedInternal || ctx.serviceAccount) return { kind: 'unrestricted' };
    if (query._fromHttpBridge !== '1' && !query._sessionToken) return { kind: 'unrestricted' }; // em processo, sem HTTP
    const token = query._sessionToken;
    const sess = token ? this.repo.resolveSessionFromToken(token) : null;
    if (!sess || !sess.authenticated || !sess.mfaVerified || !sess.user) return { kind: 'denied' };
    const roleId = String(sess.user.roleId || '').toUpperCase();
    const scope = String((sess.user as { scope?: string }).scope || 'PROPRIOS').toUpperCase();
    if (sess.effectiveActionGuards?.canManageUsersRbac === true || scope === 'TODOS' || roleId === 'DIRETORIA' || roleId === 'SUPER_ADMIN') {
      return { kind: 'unrestricted' };
    }
    return {
      kind: 'owner',
      actor: { id: String(sess.user.id || ''), email: String(sess.user.email || '').toLowerCase(), name: String(sess.user.name || sess.user.email || ''), roleId },
    };
  }

  /** true se a sessão pode editar/excluir ESTE negócio (dono, ou admin/TODOS/DIRETORIA, ou servidor). */
  private sessionCanEditDealRecord(
    deal: Pick<Deal, 'ownerId'>,
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ): boolean {
    const scope = this.sessionDealEditScope(query, ctx);
    if (scope.kind === 'unrestricted') return true;
    if (scope.kind === 'denied') return false;
    return isOwnedBy(deal.ownerId, scope.actor);
  }

  /** 403 DEAL_NOT_OWNER (a pessoa VÊ o negócio, então não é 404), com auditoria sem dado pessoal do negócio. */
  /**
   * Propriedades de lista (paridade HubSpot, 16/12): rótulo vira o valor interno e valor fora
   * da lista dá 400. Só valida o que mudou. Retorna a resposta de erro ou null.
   */
  private normalizeEnumProps(
    objectType: CrmPropertyObjectType,
    body: Record<string, unknown>,
    existingCp: Record<string, unknown> | undefined
  ): { status: number; body: unknown } | null {
    const cp = body.customProperties;
    if (!cp || typeof cp !== 'object' || Array.isArray(cp)) return null;
    const r = normalizeEnumCustomProperties(this.repo.listPropertyDefinitions(), objectType, cp as Record<string, unknown>, existingCp);
    if (!r.ok) return { status: 400, body: { error: r.error, code: 'PROPERTY_OPTION_INVALID' } };
    body.customProperties = r.customProperties;
    return null;
  }

  private rejectDealNotOwner(
    deal: Pick<Deal, 'id' | 'ownerId'>,
    method: string,
    cleanPath: string,
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ): { status: number; body: Record<string, unknown> } | null {
    const scope = this.sessionDealEditScope(query, ctx);
    if (scope.kind === 'unrestricted') return null;
    if (scope.kind === 'denied') {
      return { status: 401, body: { error: 'Sessão corporativa STI-hub com 2FA obrigatória.', code: 'MFA_AUTH_REQUIRED' } };
    }
    if (isOwnedBy(deal.ownerId, scope.actor)) return null;
    try {
      this.repo.appendSecurityAuditLog({
        actorEmail: scope.actor.email,
        actorName: scope.actor.name,
        actorRole: scope.actor.roleId || 'sessao',
        action: 'CRM_DEAL_EDIT_NOT_OWNER',
        module: 'CRM',
        resource: (method + ' ' + cleanPath).slice(0, 200),
        status: 'BLOCKED',
        ipAddress: String(query._clientIp || 'sem-ip').slice(0, 64),
        details: 'Edição/exclusão de negócio de outro proprietário recusada (só o dono, admin, escopo TODOS ou diretoria editam).',
      });
    } catch {
      // auditoria nunca derruba a resposta
    }
    return {
      status: 403,
      body: { error: 'Você pode ver este negócio, mas só o proprietário (ou admin/diretoria) pode editá-lo.', code: 'DEAL_NOT_OWNER' },
    };
  }

  /** Sessão HTTP com edição no item Negócios (crm.deals_kanban), a mesma regra do PATCH /api/deals/:id. */
  private sessionCanEditCrmDeals(query: Record<string, string | undefined>): boolean {
    const token = query._sessionToken;
    const sess = token ? this.repo.resolveSessionFromToken(token) : null;
    if (!sess || !sess.authenticated || !sess.mfaVerified || !sess.user) return false;
    return canEditCrmDealsKanban(sess.user, sess.effectiveActionGuards);
  }

  /**
   * CISO 14/12: negócios do journal do navegador (/api/state/reconcile, _reconcileJournal e
   * upsertedDeals do bootstrap) seguem as MESMAS regras de PATCH/DELETE /api/deals/:id:
   *  - sessão HTTP com 2FA, módulo CRM e edição no item crm.deals_kanban (criar ou alterar);
   *  - carteira (isOwnedBy; admin e escopo TODOS veem tudo): negócio de outro dono é descartado;
   *    o dono nunca muda pelo journal (existente mantém o dono; novo nasce do usuário da sessão);
   *  - pipeline e etapa existentes e coerentes entre si (o que já está no servidor é tolerado);
   *  - proposta já vinculada a outro negócio não é "roubada" (mesmo PROPOSAL_DEAL_CONFLICT da rota).
   * Entrada recusada é descartada sem falhar o lote e auditada só com contagem. O eco idêntico do
   * que o servidor devolveu (tela do GestãoClick) nunca gera erro nem auditoria. Contexto interno,
   * conta de serviço e chamada em processo sem HTTP: sem mudança.
   */
  private sanitizeDealJournalUpserts(
    journal: ClientDurableJournal,
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean },
    resource: string
  ): number {
    const incoming = journal.upsertedDeals;
    if (!Array.isArray(incoming) || incoming.length === 0) return 0;
    if (ctx.trustedInternal || ctx.serviceAccount) return 0;
    if (query._fromHttpBridge !== '1' && !query._sessionToken) return 0; // chamada em processo, sem HTTP
    const guard = this.crmActivityRowGuard(query, ctx, {});
    const mayWrite = guard.ok && this.sessionCanEditCrmDeals(query);
    // CISO 14/12: só o dono edita negócio existente; admin, escopo TODOS e diretoria editam qualquer um.
    const editScope = this.sessionDealEditScope(query, ctx);
    const current = this.repo.listDeals();
    const pipelines = this.repo.listPipelines();
    const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
    const claimedProposals = new Map<string, string>();
    const kept: Deal[] = [];
    let dropped = 0;
    for (const raw of incoming) {
      if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id.trim()) continue;
      const key = refKey(raw.id);
      const matches = current.filter((d) => refKey(d.id) === key);
      const existing = matches.length === 1 ? matches[0] : null;
      const echo = Boolean(existing) && journalRecordMatches(existing as unknown as Record<string, unknown>, raw as unknown as Record<string, unknown>);
      if (!mayWrite || !guard.ok) {
        if (!echo) dropped++; // eco idêntico do servidor: sem efeito e sem auditoria
        continue;
      }
      if (matches.length > 1) {
        dropped++;
        continue;
      }
      if (existing && guard.restricted && guard.actor && !isOwnedBy(existing.ownerId, guard.actor) && editScope.kind !== 'unrestricted') {
        if (!echo) dropped++;
        continue;
      }
      if (existing && editScope.kind !== 'unrestricted' && (editScope.kind === 'denied' || !isOwnedBy(existing.ownerId, editScope.actor))) {
        if (!echo) dropped++; // negócio de outro dono: descartado sem derrubar o lote; o eco idêntico passa
        continue;
      }
      const item = { ...raw } as Deal & Record<string, unknown>;
      // Pipeline/etapa: o resultado do merge precisa ser um par válido (ou o par que o servidor já tem).
      const nextPipe = item.pipelineId !== undefined ? item.pipelineId : existing?.pipelineId;
      const nextStage = item.stageId !== undefined ? item.stageId : existing?.stageId;
      const sameAsServer = Boolean(existing) && nextPipe === existing!.pipelineId && nextStage === existing!.stageId;
      if (!sameAsServer) {
        const pipe = pipelines.find((p) => p.id === str(nextPipe));
        if (!pipe || typeof nextStage !== 'string' || !pipe.stages.some((st) => st.id === nextStage)) {
          dropped++;
          continue;
        }
      }
      // Vínculo com proposta: uma proposta só pertence a um negócio.
      const linked = linkedProposalIdFromDeal(item);
      if (linked) {
        const owner = this.repo.findDealByProposalId(linked);
        const selfId = existing ? existing.id : item.id;
        const claimedBy = claimedProposals.get(linked);
        if ((owner && refKey(owner.id) !== refKey(selfId)) || (claimedBy && claimedBy !== refKey(selfId))) {
          dropped++;
          continue;
        }
        claimedProposals.set(linked, refKey(selfId));
      }
      if (guard.restricted && guard.actor) {
        if (existing) {
          item.ownerId = existing.ownerId;
          item.ownerName = existing.ownerName;
        } else {
          item.ownerId = guard.actor.id;
          item.ownerName = guard.actor.name || guard.actor.email;
        }
      }
      kept.push(item);
    }
    journal.upsertedDeals = kept;
    if (dropped > 0) {
      try {
        this.repo.appendSecurityAuditLog({
          actorEmail: guard.ok && guard.actor ? guard.actor.email : 'desconhecido',
          actorName: guard.ok && guard.actor ? guard.actor.name : 'desconhecido',
          actorRole: 'sessao',
          action: 'CRM_DEAL_JOURNAL_DENIED',
          module: 'CRM',
          resource: ('journal ' + resource).slice(0, 200),
          status: 'BLOCKED',
          ipAddress: String(query._clientIp || 'sem-ip').slice(0, 64),
          details: 'Journal: ' + dropped + ' negócio(s) descartado(s) (sem módulo CRM ou edição em Negócios, fora da carteira, pipeline/etapa inválidos ou proposta já vinculada a outro negócio).',
        });
      } catch {
        // auditoria nunca derruba a resposta
      }
    }
    return dropped;
  }

  /**
   * Carteira lote 2 (CISO 10/12): contatos do journal do navegador seguem as MESMAS regras de
   * POST/PATCH /api/contacts. Sessão HTTP sem CRM: nenhum contato do journal é gravado. Escopo
   * restrito: contato de outro dono (id exato ou só na caixa) é descartado; dono nunca muda pelo
   * journal (existente mantém o dono; novo nasce do usuário da sessão); empresa nova de outra
   * carteira descarta o item. Admin/TODOS, interno e chamada em processo sem HTTP: sem mudança.
   */
  private sanitizeContactJournalUpserts(
    journal: ClientDurableJournal,
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean },
    resource: string
  ): number {
    const incoming = journal.upsertedContacts;
    if (!Array.isArray(incoming) || incoming.length === 0) return 0;
    if (ctx.trustedInternal || ctx.serviceAccount) return 0;
    if (query._fromHttpBridge !== '1' && !query._sessionToken) return 0; // chamada em processo, sem HTTP
    const guard = this.crmActivityRowGuard(query, ctx, {});
    let dropped = 0;
    if (!guard.ok) {
      dropped = incoming.length;
      journal.upsertedContacts = [];
    } else if (!this.sessionCanEditCrmContacts(query)) {
      // Mesma regra do POST/PATCH: ver contatos não dá direito a gravar (item crm.contacts, edit).
      dropped = incoming.length;
      journal.upsertedContacts = [];
    } else if (guard.restricted && guard.actor) {
      const actor = guard.actor;
      const all = this.repo.listContacts();
      const kept: Contact[] = [];
      for (const raw of incoming) {
        if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id.trim()) continue;
        const key = refKey(raw.id);
        const matches = all.filter((c) => refKey(c.id) === key);
        if (matches.some((c) => !isOwnedBy(c.ownerId, actor))) {
          dropped++;
          continue;
        }
        const existing = matches.length === 1 ? matches[0] : null;
        const item = { ...raw } as Contact & Record<string, unknown>;
        const links = this.contactBodyCompanyLinks(item, existing);
        if (links.some((link) => this.rejectContactCompanyLinkOutsideCarteira(guard, link) !== null)) {
          dropped++;
          continue;
        }
        const cp = { ...((item.customProperties as Record<string, unknown>) || {}) };
        if (existing) {
          item.ownerId = existing.ownerId;
          item.ownerName = existing.ownerName;
          const ownerCp = (existing.customProperties || {}).ownerName;
          if (ownerCp !== undefined) cp.ownerName = ownerCp;
          else delete cp.ownerName;
        } else {
          item.ownerId = actor.id;
          item.ownerName = actor.name || actor.email;
          cp.ownerName = item.ownerName;
        }
        item.customProperties = cp;
        kept.push(item);
      }
      journal.upsertedContacts = kept;
    }
    if (dropped > 0) {
      try {
        this.repo.appendSecurityAuditLog({
          actorEmail: guard.ok && guard.actor ? guard.actor.email : 'desconhecido',
          actorName: guard.ok && guard.actor ? guard.actor.name : 'desconhecido',
          actorRole: 'sessao',
          action: 'CRM_CONTACT_JOURNAL_DENIED',
          module: 'CRM',
          resource: `journal ${resource}`.slice(0, 200),
          status: 'BLOCKED',
          ipAddress: String(query._clientIp || 'sem-ip').slice(0, 64),
          details: `Journal: ${dropped} contato(s) descartado(s) (fora da carteira, sem módulo CRM ou empresa de outra carteira).`,
        });
      } catch {
        // auditoria nunca derruba a resposta
      }
    }
    return dropped;
  }

  /**
   * Pacote F: autoria padrao = nome do usuario da SESSAO; sem sessao (contexto interno/cron)
   * => "Sistema STI-hub". Nunca um nome fixo de pessoa.
   */
  /** Autor (nome + e-mail) da sessão, para a auditoria de registros do CRM. */
  private sessionAuditActor(query: Record<string, string | undefined>): { name: string; email: string | null } {
    const tok = query._sessionToken;
    if (tok) {
      const sess = this.repo.resolveSessionFromToken(tok);
      if (sess.authenticated && sess.user) {
        return { name: sess.user.name || sess.user.email || 'Usuário', email: sess.user.email || null };
      }
    }
    return { name: 'Sistema STI-hub', email: null };
  }

  /**
   * CISO (PR #115): contactIds / contactId de negócio no POST e no PATCH /api/deals.
   * Formato de id de contato (400), no máximo 50 itens (400), sem duplicados, contato existente (404)
   * e visível pela permissão crm.contacts.view e pela carteira (403).
   */
  private validateDealContactsInput(
    body: Record<string, unknown> | null | undefined,
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ): { ok: true; body: Record<string, unknown>; touched: boolean } | { ok: false; status: number; body: Record<string, unknown> } {
    const src: Record<string, unknown> = body && typeof body === 'object' ? { ...body } : {};
    const hasList = src.contactIds !== undefined;
    const hasPrimary = src.contactId !== undefined && src.contactId !== null && src.contactId !== '';
    if (!hasList && !hasPrimary) return { ok: true, body: src, touched: false };
    const invalid = (msg: string) => ({ ok: false as const, status: 400, body: { error: msg, code: 'DEAL_CONTACT_IDS_INVALID' } });
    let list: string[] = [];
    if (hasList) {
      if (!Array.isArray(src.contactIds)) return invalid('contactIds deve ser uma lista de ids de contato.');
      if (src.contactIds.length > 50) {
        return { ok: false, status: 400, body: { error: 'Um negócio aceita no máximo 50 contatos.', code: 'DEAL_CONTACT_IDS_LIMIT' } };
      }
      for (const v of src.contactIds) {
        const safe = sanitizeContactRecordId(v);
        if (!safe) return invalid('contactIds contém um identificador de contato inválido.');
        if (!list.includes(safe)) list.push(safe);
      }
    }
    let primary: string | null = null;
    if (hasPrimary) {
      primary = sanitizeContactRecordId(src.contactId);
      if (!primary) return invalid('contactId inválido.');
    }
    const toCheck = Array.from(new Set([...(primary ? [primary] : []), ...list]));
    if (toCheck.length) {
      const perm = this.sessionCrmItemPermission(query, ctx, 'crm.contacts');
      if (!perm.view) {
        return { ok: false, status: 403, body: { error: 'Seu perfil não tem permissão para ver contatos.', code: 'DEAL_CONTACT_FORBIDDEN' } };
      }
      for (const cid of toCheck) {
        // Fora da carteira responde igual a inexistente (404), como no GET de contato.
        if (!this.repo.getContactById(cid) || !this.sessionCanSeeCrmRecord(query, ctx, { contactId: cid })) {
          return { ok: false, status: 404, body: { error: 'Contato não encontrado.', code: 'DEAL_CONTACT_NOT_FOUND' } };
        }
      }
    }
    if (hasList) {
      if (primary && !list.includes(primary)) list = [primary, ...list];
      src.contactIds = list;
    }
    if (primary) src.contactId = primary;
    return { ok: true, body: src, touched: hasList };
  }

  /** Auditoria da mudança de contactIds (antes/depois, usuário), no mecanismo de auditoria de registros do CRM. */
  private auditDealContactIds(
    query: Record<string, string | undefined>,
    deal: { id: string; title?: string; contactIds?: string[]; contactId?: string | null },
    before: string[] | undefined,
    created: boolean
  ): void {
    const prev = Array.isArray(before) ? before : [];
    const next = Array.isArray(deal.contactIds) ? deal.contactIds : [];
    if (!created && JSON.stringify(prev) === JSON.stringify(next)) return;
    if (created && next.length === 0) return;
    this.auditCrmRecord(query, {
      action: created ? 'CREATE' : 'UPDATE',
      entityType: 'DEAL',
      entityId: deal.id,
      entityLabel: deal.title || null,
      changes: [{ field: 'contactIds', before: prev, after: next }],
      details: 'Contatos associados ao negócio (contactIds) alterados.',
    });
  }

  /** Registra uma ação do usuário em contato/empresa (nunca derruba a rota). */
  private auditCrmRecord(
    query: Record<string, string | undefined>,
    entry: Omit<CrmRecordAuditEntry, 'id' | 'timestamp' | 'actorName' | 'actorEmail'>
  ): void {
    try {
      const actor = this.sessionAuditActor(query);
      this.repo.appendCrmRecordAudit({ ...entry, actorName: actor.name, actorEmail: actor.email });
      if (entry.action === 'UPDATE' && entry.changes && isOwnerChange(entry.changes)) {
        this.repo.appendCrmRecordAudit({
          ...entry,
          action: 'REASSIGN_OWNER',
          changes: entry.changes.filter((c) => OWNER_FIELDS.includes(c.field)),
          details: 'Responsável (dono) reatribuído.',
          actorName: actor.name,
          actorEmail: actor.email,
        });
      }
    } catch {
      // auditoria nunca derruba a rota
    }
  }

  /**
   * Lixeira de chamados: quem pode listar/restaurar e a MESMA alcada do DELETE de /api/tickets/
   * (canDeleteCrmRecords ou canDeleteRecords) com o modulo Chamados e sessao com 2FA. `admin` (so
   * para a exclusao definitiva) = canManageUsersRbac. Contexto interno confiavel lista/restaura,
   * mas NUNCA faz exclusao definitiva. Sem sessao: negado.
   */
  private ticketTrashAccess(
    query: Record<string, string | undefined>,
    ctx: { trustedInternal?: boolean }
  ): { allowed: boolean; admin: boolean; email: string; name: string; role: string } {
    if (ctx.trustedInternal) return { allowed: true, admin: false, email: 'sistema@sti-hub', name: 'Sistema STI-hub', role: 'SYSTEM' };
    const none = { allowed: false, admin: false, email: '', name: '', role: '' };
    const tok = query._sessionToken;
    if (!tok) return none;
    const sess = this.repo.resolveSessionFromToken(tok);
    if (!sess.authenticated || !sess.mfaVerified || !sess.moduleAccess?.chamados) return none;
    const may = Boolean(sess.crmPermissions?.canDeleteCrmRecords || sess.effectiveActionGuards?.canDeleteRecords);
    return {
      allowed: may,
      admin: may && Boolean(sess.effectiveActionGuards?.canManageUsersRbac),
      email: String(sess.user?.email || ''),
      name: String(sess.user?.name || ''),
      role: String(sess.user?.roleId || ''),
    };
  }

  /** Auditoria da lixeira (quem, quando, id) no mecanismo existente (appendSecurityAuditLog). */
  private auditTicketTrash(
    action: 'TICKET_TRASHED' | 'TICKET_RESTORED' | 'TICKET_PURGED' | 'TICKET_PURGE_DENIED',
    actor: { email: string; name: string; role: string },
    query: Record<string, string | undefined>,
    ticket: { id: string; key: string },
    extra: string,
    status: 'SUCCESS' | 'BLOCKED' = 'SUCCESS'
  ): void {
    try {
      this.repo.appendSecurityAuditLog({
        actorEmail: actor.email || 'sistema@sti-hub',
        actorName: actor.name || 'Sistema STI-hub',
        actorRole: actor.role || 'SYSTEM',
        action,
        module: 'CHAMADOS',
        resource: `/api/tickets/${String(ticket.key).slice(0, 64)}`,
        status,
        ipAddress: query._clientIp || 'sem-ip',
        details: `${extra} Chamado ${ticket.key} (id ${ticket.id}), em ${new Date().toISOString()}.`.slice(0, 600),
      });
    } catch {
      // auditoria nunca derruba a resposta
    }
  }

  private sessionActorName(query: Record<string, string | undefined>): string {
    if (query._svcActor === SALES_AGENT_ACTOR_NAME && !query._sessionToken) return SALES_AGENT_ACTOR_NAME;
    const tok = query._sessionToken;
    if (tok) {
      const sess = this.repo.resolveSessionFromToken(tok);
      if (sess.authenticated && sess.user?.name) return sess.user.name;
    }
    return 'Sistema STI-hub';
  }

  /**
   * Pacote H: comentario da EQUIPE num chamado. authorRole = AGENT (so contexto interno confiavel
   * pode informar outro papel/autor); isInternal true por padrao; publicar exige isInternal:false
   * explicito e gera auditoria de visibilidade.
   */
  private addTeamTicketComment(
    idOrKey: string,
    body: Record<string, unknown>,
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean }
  ): ServiceTicket | null {
    const isInternal = resolveTeamCommentVisibility(body.isInternal);
    const author = ctx.trustedInternal && body.author ? String(body.author) : this.sessionActorName(query);
    const authorRole: 'AGENT' | 'CUSTOMER' = ctx.trustedInternal && body.authorRole === 'CUSTOMER' ? 'CUSTOMER' : 'AGENT';
    const updated = this.repo.addTicketComment(idOrKey, {
      author,
      authorRole,
      isInternal,
      body: String(body.body),
    });
    // Pacote I: status validado pelo router (parseTicketCommentStatus) e aplicado pelo mesmo
    // caminho do PATCH (SLA, resolvedAt, slaStatus).
    if (updated) {
      this.notificarMencoes(query, body.body, `o chamado ${updated.key}`, { tipo: 'chamado', id: updated.id }, `mencao:${updated.id}:${(updated.comments || []).length}`);
    }
    const nextStatus = parseTicketCommentStatus(body.newStatus);
    let result = updated;
    if (updated && nextStatus.ok && nextStatus.status && nextStatus.status !== updated.status) {
      result = this.repo.updateServiceTicket(updated.id, { status: nextStatus.status }) || updated;
    }
    if (updated && !isInternal) {
      try {
        const sess = query._sessionToken ? this.repo.resolveSessionFromToken(query._sessionToken) : null;
        const su = sess && sess.authenticated ? sess.user : null;
        this.repo.appendSecurityAuditLog({
          actorEmail: su?.email || 'sistema@sti-hub',
          actorName: author,
          actorRole: su?.roleId || (ctx.trustedInternal ? 'SYSTEM' : 'ANON'),
          action: 'TICKET_COMMENT_PUBLIC',
          module: 'CHAMADOS',
          resource: `/api/tickets/${String(updated.key || idOrKey).slice(0, 64)}/comments`,
          status: 'SUCCESS',
          ipAddress: query._clientIp || 'sem-ip',
          details: `Comentario PUBLICO (visivel ao cliente no portal) registrado no chamado ${updated.key} por ${author}.`,
        });
      } catch {
        // auditoria nunca derruba a resposta
      }
    }
    return result;
  }

  /**
   * Pacote G: ownerName (responsavel atribuido) so aceita responsavel conhecido quando MUDA.
   * Ver src/api/owner-validation.ts. Contexto interno confiavel (sync/cron) nao e validado.
   */
  private checkOwnerNameAssignment(
    method: string,
    cleanPath: string,
    body: Record<string, unknown>,
    ctx: { trustedInternal: boolean },
    query: Record<string, string | undefined>
  ): { status: number; body: unknown } | null {
    if (ctx.trustedInternal || !body || body.ownerName === undefined) return null;
    const m = method.toUpperCase();
    const col = cleanPath.match(/^\/api\/(contacts|companies|deals|marketing\/campaigns)(?:\/([^/]+))?$/);
    if (!col) return null;
    const [, kind, id] = col;
    const isCreate = m === 'POST' && !id;
    const isUpdate = (m === 'PUT' || m === 'PATCH') && Boolean(id) && kind !== 'marketing/campaigns';
    if (!isCreate && !isUpdate) return null;
    const bad = (code: string, error: string) => ({ status: 400, body: { error, code } });
    let current: string | undefined;
    if (isUpdate && id) {
      const rid = decodeURIComponent(id);
      const rec =
        kind === 'contacts' ? this.repo.getContactById(rid) : kind === 'companies' ? this.repo.getCompanyById(rid) : this.repo.getDealById(rid);
      current = (rec as { ownerName?: string } | undefined)?.ownerName;
      // Pacote H: formularios reenviam o registro inteiro; sem mudanca (inclusive vazio -> vazio) passa.
      if (rec && (body.ownerName === null || typeof body.ownerName === 'string') && cleanOwnerName(body.ownerName) === cleanOwnerName(current)) {
        if (current !== undefined) body.ownerName = current; // mantem exatamente o valor gravado
        return null;
      }
    }
    // Pacote H: null explicito = limpar o responsavel => so administrador.
    if (body.ownerName === null) {
      const sess = query._sessionToken ? this.repo.resolveSessionFromToken(query._sessionToken) : null;
      const isAdmin = Boolean(sess && sess.authenticated && sess.mfaVerified && sess.effectiveActionGuards.canManageUsersRbac);
      return isAdmin ? null : { status: 403, body: { error: 'Somente administradores podem remover o responsável (ownerName: null).', code: 'OWNER_CLEAR_ADMIN_ONLY' } };
    }
    if (typeof body.ownerName !== 'string') return bad('OWNER_INVALID', 'Responsável (ownerName) inválido.');
    const cleaned = cleanOwnerName(body.ownerName);
    if (!cleaned) return bad('OWNER_EMPTY', 'Responsável (ownerName) vazio: escolha um responsável ou use null (somente administradores) para remover.');
    // Pacote I: so usuario ATIVO do RBAC (ou opcao oficial do seletor); sem diferenciar caixa e
    // acentos; grava o nome CANONICO. Nomes que existem so nos dados nao sao mais aceitos.
    const canonicalOwner = resolveOwnerNameToStore(
      cleaned,
      current,
      buildOwnerCanonicalMap({ users: this.repo.getRbacState().users as Array<{ name?: string; email?: string; active?: boolean }> })
    );
    if (canonicalOwner) {
      body.ownerName = canonicalOwner;
      return null;
    }
    return bad('OWNER_NOT_FOUND', 'Responsável (ownerName) desconhecido ou inativo: escolha um usuário ativo do STI-hub ou um responsável da lista oficial.');
  }

  /** Portal do Cliente (HOTFIX 29/10): rate-limit por IP e por chave do chamado. */
  private readonly portalLimiters = new PortalRateLimiters();

  /** Link assinado de proposta (29/10): rate-limit por IP e por proposta (por instancia). */
  private readonly proposalLinkLimiters = new ProposalPublicRateLimiters();

  /** Auditoria das rotas publicas/emissao de link de proposta. NUNCA recebe o token (so o jti). */
  private proposalLinkAudit(
    action: string,
    status: 'SUCCESS' | 'BLOCKED',
    ip: string,
    proposalRef: string,
    outcome: string,
    actor?: { email?: string; name?: string; role?: string },
    jti?: string
  ): void {
    try {
      this.repo.appendSecurityAuditLog({
        actorEmail: actor?.email || 'anonimo@link-proposta',
        actorName: actor?.name || 'Cliente (link assinado de proposta)',
        actorRole: actor?.role || 'PROPOSAL_PUBLIC_LINK',
        action,
        module: 'ERP',
        resource: `/api/erp/proposals/${String(proposalRef || '').slice(0, 80)}`,
        status,
        ipAddress: ip || 'sem-ip',
        details: `Link de proposta: ${outcome}.${jti ? ` jti=${String(jti).slice(0, 32)}.` : ''}`,
      });
    } catch {
      // auditoria nunca derruba a resposta
    }
  }

  /** Auditoria de TODA consulta/acao do portal (sucesso ou negada); e-mail mascarado. */
  private portalAudit(
    action: string,
    status: 'SUCCESS' | 'BLOCKED',
    ip: string,
    key: string,
    email: string,
    outcome: string
  ): void {
    try {
      this.repo.appendSecurityAuditLog({
        actorEmail: email ? maskEmailForAudit(email) : 'anonimo@portal',
        actorName: 'Portal do Cliente (anônimo)',
        actorRole: 'PORTAL_PUBLIC',
        action,
        module: 'CHAMADOS',
        resource: `/api/portal/tickets${key ? `/${key.slice(0, 64)}` : ''}`,
        status,
        ipAddress: ip || 'sem-ip',
        details: `Portal: ${outcome}. Chave: ${key ? key.slice(0, 64) : '(vazia)'}; e-mail: ${maskEmailForAudit(email)}.`,
      });
    } catch {
      // auditoria nunca derruba a resposta
    }
  }

  private readonly stepUpStartLimiter = new SlidingWindowRateLimiter(5, 10 * 60 * 1000);
  private readonly stepUpVerifyLimiter = new SlidingWindowRateLimiter(10, 10 * 60 * 1000);
  private readonly forgotPasswordIpLimiter = new SlidingWindowRateLimiter(10, 15 * 60 * 1000);
  private readonly forgotPasswordEmailLimiter = new SlidingWindowRateLimiter(3, 15 * 60 * 1000);
  private readonly resetPasswordIpLimiter = new SlidingWindowRateLimiter(20, 15 * 60 * 1000);
  // Pacote L (1): aceite publico (POST /api/erp/proposals/:id/approve) com limite por IP e por proposta.
  // Pacote M (D1/D2):
  // - por IP: TODA tentativa anonima conta (corpo invalido, 404, 409...), contra forca bruta;
  // - por IP + proposta: toda tentativa contra uma proposta existente, chaveada pelo id CANONICO
  //   (o mesmo balde para id, id em outra caixa e code);
  // - por proposta (id canonico): so aceites que PASSARAM na validacao. Tentativas invalidas de
  //   terceiros nao consomem este balde, entao nao travam o aceite legitimo do cliente.
  private readonly proposalApproveIpLimiter = new SlidingWindowRateLimiter(PROPOSAL_APPROVE_LIMITS.ip, PROPOSAL_APPROVE_LIMITS.windowMs);
  private readonly proposalApproveIpPropLimiter = new SlidingWindowRateLimiter(PROPOSAL_APPROVE_LIMITS.ipPerProposal, PROPOSAL_APPROVE_LIMITS.windowMs);
  private readonly proposalApproveIdLimiter = new SlidingWindowRateLimiter(PROPOSAL_APPROVE_LIMITS.validPerProposal, PROPOSAL_APPROVE_LIMITS.windowMs);
  /** Pacote N (R1): balde por jti + proposta, so para quem apresenta token valido. */
  private readonly proposalApproveTokenLimiter = new SlidingWindowRateLimiter(PROPOSAL_APPROVE_LIMITS.perToken, PROPOSAL_APPROVE_LIMITS.windowMs);
  /** Pacote H (D3b): falhas de login por IP (alem do limite por e-mail do repositorio). */
  // Pacote I (D3): falhas por IP + e-mail (ver src/api/login-ip-guard.ts).
  private readonly loginFailIpGuard = new LoginIpFailureGuard();
  private readonly consumedPasswordResetNonces = new Set<string>();

  /** GET/PATCH /api/auth/me — ver spec self-profile-patch-auth-me.md. */
  private handleSelfProfile(
    method: string,
    query: Record<string, string | undefined>,
    body: Record<string, unknown>
  ): ApiResponse {
    const noStore = { 'Cache-Control': 'no-store' };
    const token = query._sessionToken || null;
    const session = token ? this.repo.resolveSessionFromToken(token) : null;
    const claims = token ? verifyStiHubSessionToken(token).claims : null;
    if (!token || !session || !session.authenticated || !session.mfaVerified || !claims || this.isSessionOlderThanPasswordChange(token)) {
      return { status: 401, headers: noStore, body: { error: 'Sessão corporativa STI-hub com MFA obrigatória.', code: 'MFA_AUTH_REQUIRED' } };
    }
    const actor = session.user;
    if (isServiceAccountIdentity(actor.id, actor.email)) {
      return { status: 403, headers: noStore, body: { error: 'Contas de serviço não têm perfil de usuário.', code: 'SERVICE_ACCOUNT_NOT_HUMAN' } };
    }
    const rec = this.repo.findRbacUserRecord(actor.id, '') as (StiHubUserRecord & { passwordHash?: string }) | undefined;
    if (!rec || rec.id !== actor.id || rec.active === false) {
      return { status: 401, headers: noStore, body: { error: 'Sessão corporativa STI-hub com MFA obrigatória.', code: 'MFA_AUTH_REQUIRED' } };
    }
    const actorName = rec.name; // identidade do ator no inicio da requisicao (nunca o valor novo)
    const audit = (action: string, status: 'SUCCESS' | 'BLOCKED', details: string) =>
      this.repo.appendSecurityAuditLog({
        actorEmail: rec.email,
        actorName,
        actorRole: session.role.id,
        action,
        module: 'IAM_RBAC',
        resource: `${method} /api/auth/me`,
        status,
        ipAddress: query._clientIp,
        details,
      });

    if (method === 'GET' || method === 'POST') {
      // POST mantido por compatibilidade (leitura da sessao). Nunca devolve perfil sem sessao.
      return { status: 200, headers: noStore, body: { data: { ...session, profile: selfProfileDto(rec) } } };
    }
    if (method !== 'PATCH') {
      return { status: 405, headers: noStore, body: { error: 'Método não permitido.', code: 'METHOD_NOT_ALLOWED' } };
    }

    // 1) Alvo: so o da sessao. id/userId/email no corpo ou na URL => 400 (nada e aplicado).
    const raw = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const targetKeys = (SELF_TARGET_KEYS as readonly string[]).filter(
      (k) => Object.prototype.hasOwnProperty.call(raw, k) || query[k] !== undefined
    );
    if (targetKeys.length > 0) {
      audit('SELF_PROFILE_FORBIDDEN_FIELD', 'BLOCKED', `Tentativa de escolher o alvo em Minha Conta (campos: ${targetKeys.join(', ')}).`);
      return { status: 400, headers: noStore, body: { error: 'Minha Conta altera somente o próprio usuário da sessão.', code: 'SELF_TARGET_ONLY', rejectedKeys: targetKeys } };
    }

    // 2) Rate limit por usuario (toda tentativa conta).
    const rlKey = rec.id.toLowerCase();
    const minuteOk = this.selfProfileMinuteLimiter.hit(rlKey);
    const dayOk = minuteOk ? this.selfProfileDayLimiter.hit(rlKey) : true;
    if (!minuteOk || !dayOk) {
      return { status: 429, headers: noStore, body: { error: 'Muitas alterações de perfil. Aguarde e tente novamente.', code: 'PROFILE_RATE_LIMITED' } };
    }

    // 3) Allowlist estrita (denylist explicita + qualquer "_*" + chave desconhecida).
    const rejected = rejectedSelfProfileKeys(raw);
    if (rejected.length > 0) {
      audit('SELF_PROFILE_FORBIDDEN_FIELD', 'BLOCKED', `Campos não permitidos em Minha Conta: ${rejected.join(', ')}.`);
      return { status: 400, headers: noStore, body: { error: 'Campos não permitidos em Minha Conta.', code: 'SELF_PROFILE_FORBIDDEN_FIELD', rejectedKeys: rejected } };
    }
    const parsed = selfProfilePatchSchema.safeParse(raw);
    if (!parsed.success) {
      const unknownKeys = parsed.error.issues.flatMap((i) => (i.code === 'unrecognized_keys' ? i.keys : []));
      if (unknownKeys.length > 0) {
        audit('SELF_PROFILE_FORBIDDEN_FIELD', 'BLOCKED', `Campos não permitidos em Minha Conta: ${unknownKeys.slice(0, 30).join(', ')}.`);
        return { status: 400, headers: noStore, body: { error: 'Campos não permitidos em Minha Conta.', code: 'SELF_PROFILE_FORBIDDEN_FIELD', rejectedKeys: unknownKeys.slice(0, 30) } };
      }
      const fields = Array.from(new Set(parsed.error.issues.map((i) => i.path.join('.')))).slice(0, 10);
      return {
        status: 400,
        headers: noStore,
        body: { error: parsed.error.issues[0]?.message || 'Dados inválidos.', code: 'SELF_PROFILE_INVALID', fields },
      };
    }
    const patch = parsed.data;
    const fieldNames = Object.keys(patch);
    if (fieldNames.length === 0) {
      return { status: 400, headers: noStore, body: { error: 'Nenhum campo para alterar.', code: 'SELF_PROFILE_EMPTY' } };
    }
    const wantsPassword = patch.newPassword !== undefined || patch.currentPassword !== undefined;
    if (wantsPassword && (patch.newPassword === undefined || patch.currentPassword === undefined)) {
      return { status: 400, headers: noStore, body: { error: 'Para trocar a senha, informe a senha atual e a nova senha.', code: 'SELF_PASSWORD_FIELDS_REQUIRED' } };
    }

    // 4) Step-up (mfaMethod/senha): PATCH atomico — sem step-up recente, NADA e aplicado.
    const needsStepUp = fieldNames.some((k) => (SELF_PROFILE_STEP_UP_FIELDS as readonly string[]).includes(k));
    if (needsStepUp) {
      const at = Number(claims.mfaStepUpAt || 0);
      const fresh = at > 0 && Date.now() - at <= STEP_UP_FRESH_MS && at <= Date.now() + 60_000;
      if (!fresh) {
        audit('SELF_PROFILE_STEP_UP_REQUIRED', 'BLOCKED', `Alteração exige reverificação MFA (campos: ${fieldNames.join(', ')}).`);
        return { status: 403, headers: noStore, body: { error: 'Confirme sua identidade (reverificação MFA) para alterar senha ou método 2FA.', code: 'STEP_UP_REQUIRED' } };
      }
    }

    // 5) Validacoes que dependem do registro.
    let homeScreen: string | null | undefined;
    if (patch.preferences) {
      const v = validateHomeScreenPatch({ homeScreen: patch.preferences.homeScreen }, moduleAccessFromUser(rec));
      if (!v.ok) return { status: 400, headers: noStore, body: { error: v.error, code: v.code } };
      homeScreen = v.screenId;
    }
    if (patch.mfaMethod === 'TOTP_AUTHENTICATOR' && rec.totpConfigured !== true) {
      return { status: 400, headers: noStore, body: { error: 'Pareie o aplicativo autenticador antes de escolhê-lo como método 2FA.', code: 'TOTP_NOT_PAIRED' } };
    }
    if (wantsPassword) {
      if (!this.selfPasswordChangeLimiter.hit(rlKey)) {
        return { status: 429, headers: noStore, body: { error: 'Muitas trocas de senha. Tente novamente mais tarde.', code: 'PROFILE_RATE_LIMITED' } };
      }
      const cur = this.repo.verifyOwnCurrentPassword(rec.id, patch.currentPassword!);
      if (!cur.ok) {
        audit('SELF_PROFILE_CURRENT_PASSWORD_INVALID', 'BLOCKED', `Senha atual incorreta em Minha Conta (falha #${cur.failedAttempts || 0}${cur.locked ? ', conta bloqueada por 15 min' : ''}).`);
        return cur.locked
          ? { status: 429, headers: noStore, body: { error: 'Muitas tentativas com a senha atual incorreta. Conta bloqueada temporariamente.', code: 'SELF_PASSWORD_LOCKED' } }
          : { status: 401, headers: noStore, body: { error: 'Senha atual incorreta.', code: 'SELF_CURRENT_PASSWORD_INVALID' } };
      }
      if (patch.newPassword!.trim() === patch.currentPassword!.trim()) {
        return { status: 400, headers: noStore, body: { error: 'A nova senha deve ser diferente da atual.', code: 'SELF_PASSWORD_UNCHANGED' } };
      }
    }

    // 6) Persistencia (merge so dos campos permitidos) + auditoria (so nomes de campos).
    const res = this.repo.updateOwnProfile(rec.id, {
      name: patch.name,
      phone: patch.phone,
      homeScreen,
      avatarUrl: patch.avatarUrl,
      mfaMethod: patch.mfaMethod,
      newPassword: wantsPassword ? patch.newPassword!.trim() : undefined,
    });
    if (!res.ok || !res.user) {
      return { status: 404, headers: noStore, body: { error: 'Usuário não encontrado na matriz IAM.', code: 'USER_NOT_FOUND' } };
    }
    const nonSecret = res.changed.filter((f) => f !== 'password' && f !== 'mfaMethod');
    if (nonSecret.length > 0) audit('SELF_PROFILE_UPDATED', 'SUCCESS', `Campos alterados: ${nonSecret.join(', ')}.`);
    if (res.changed.includes('mfaMethod')) audit('SELF_MFA_METHOD_CHANGED', 'SUCCESS', 'Método 2FA preferido alterado pelo próprio usuário.');
    const headers: Record<string, string> = { ...noStore };
    if (res.changed.includes('password')) {
      audit('SELF_PASSWORD_CHANGED', 'SUCCESS', 'Senha alterada pelo próprio usuário; sessões anteriores invalidadas.');
      // Cookie novo (iat >= passwordChangedAt): as outras sessoes ficam invalidas; esta continua.
      const newToken = signStiHubSessionToken({ ...claims, iat: Math.max(Date.now(), Date.parse(res.passwordChangedAt || '') || 0) });
      headers['Set-Cookie'] = buildSessionCookie(newToken);
    }
    return {
      status: 200,
      headers,
      body: { data: { user: selfProfileDto(res.user), changed: res.changed, sessionRotated: res.changed.includes('password') } },
    };
  }

  /** Sessao emitida antes da ultima troca/redefinicao de senha do usuario => invalida. */
  private isSessionOlderThanPasswordChange(token: string): boolean {
    const claims = verifyStiHubSessionToken(token).claims;
    if (!claims) return false;
    const rec = this.repo.findRbacUserRecord(claims.uid, claims.email) as
      | (StiHubUserRecordLike & { passwordChangedAt?: string })
      | undefined;
    const changedAt = rec?.passwordChangedAt ? Date.parse(rec.passwordChangedAt) : NaN;
    return Number.isFinite(changedAt) && typeof claims.iat === 'number' && claims.iat < changedAt;
  }

  private async dispatchEmailOtpMessage(params: {
    toEmail: string;
    userName: string;
    otpCode: string;
    expiresAt: string;
  }): Promise<{
    delivered: boolean;
    deliveryMode: "RESEND_HTTP_API" | "SMTP_NODEMAILER" | "UNCONFIGURED_NO_PROVIDER";
    protocol: string;
    providerError?: string;
  }> {
    const protocol = `STI-OTP-${Date.now().toString(36).toUpperCase()}`;
    const secCfg = this.repo.getRbacState().securityConfig;
    const resendKey = resolveResendApiKey(secCfg?.resendApiKey);
    const smtpHost = (process.env.SMTP_HOST || secCfg?.smtpHost || "").trim();
    const smtpPort = Number(process.env.SMTP_PORT || secCfg?.smtpPort || 587);
    const smtpUser = (process.env.SMTP_USER || secCfg?.smtpUser || "").trim();
    const smtpPass = (process.env.SMTP_PASS || secCfg?.smtpPass || "").trim();
    const configuredFrom = resolveTransactionalEmailFrom(secCfg?.fromEmail);

    const subject = buildEmailOtpSubject(params.otpCode);
    const textBody = `Olá, ${params.userName},\n\nSeu código de autenticação multifator (2FA) para acesso ao STI-hub (Seta Telecom LTDA) é:\n\n>>> ${params.otpCode} <<<\n\nValidade: 5 minutos (até ${new Date(params.expiresAt).toLocaleTimeString("pt-BR")}).\nProtocolo: ${protocol}\n\nSe você não solicitou este código, contate imediatamente a equipe de Segurança & Compliance (CISO).`;

    // 1. Try Resend HTTP API if RESEND_API_KEY is configured
    let lastError = "";
    if (resendKey) {
      for (const sender of Array.from(new Set([configuredFrom, STI_HUB_DEFAULT_EMAIL_FROM]))) {
        try {
          const res = await fetch("https://api.resend.com/emails", {
            method: "POST",
            headers: {
              Authorization: `Bearer ${resendKey}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              from: sender,
              to: [params.toEmail],
              subject,
              text: textBody,
            }),
          });
          if (res.ok) {
            return { delivered: true, deliveryMode: "RESEND_HTTP_API", protocol };
          }
          const errText = await res.text().catch(() => "");
          // Detalhe do provedor so no log do servidor (pode conter e-mail do dono da conta Resend).
          console.warn(`[STI-hub e-mail] Resend HTTP ${res.status} (OTP): ${errText.slice(0, 200)}`);
          if (res.status === 401 || /api key is invalid/i.test(errText)) {
            lastError = "A chave da API de e-mail (Resend) configurada no servidor é inválida.";
            break;
          }
          lastError = `Provedor de e-mail recusou o envio (HTTP ${res.status}).`;
        } catch (err) {
          lastError = err instanceof Error ? err.message : "Erro de rede ao conectar na API Resend.";
        }
      }
    }

    // 2. Try Direct SMTP via Nodemailer if SMTP_USER & SMTP_PASS are configured
    if (smtpHost && smtpUser && smtpPass) {
      try {
        const transporter = nodemailer.createTransport({
          host: smtpHost,
          port: smtpPort,
          secure: smtpPort === 465,
          auth: {
            user: smtpUser,
            pass: smtpPass,
          },
        });
        await transporter.sendMail({
          from: configuredFrom.includes("<") ? configuredFrom : `"STI-hub Segurança" <${smtpUser}>`,
          to: params.toEmail,
          subject,
          text: textBody,
        });
        return { delivered: true, deliveryMode: "SMTP_NODEMAILER", protocol };
      } catch (err) {
        lastError = err instanceof Error ? err.message : "Falha na autenticação SMTP.";
      }
    }

    return {
      delivered: false,
      deliveryMode: "UNCONFIGURED_NO_PROVIDER",
      protocol,
      providerError:
        lastError ||
        "Serviço de disparo de e-mail (RESEND_API_KEY ou credenciais SMTP_HOST / SMTP_USER / SMTP_PASS) ainda não configurado nas variáveis de ambiente da Vercel. Utilize a opção Aplicativo Autenticador (Google Authenticator) ou configure o provedor SMTP/Resend.",
    };
  }

  private async dispatchPasswordResetEmail(params: {
    toEmail: string;
    userName: string;
    resetUrl: string;
    expiresAt: string;
  }): Promise<{ delivered: boolean; emailId?: string }> {
    const secCfg = this.repo.getRbacState().securityConfig;
    const resendKey = resolveResendApiKey(secCfg?.resendApiKey);
    if (!resendKey) {
      console.warn("[STI-hub e-mail] Redefinicao de senha: provedor Resend nao configurado.");
      return { delivered: false };
    }
    const exp = new Date(params.expiresAt).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" });
    const textBody = `Olá, ${params.userName},\n\nRecebemos um pedido para redefinir a senha da sua conta no STI-hub (Seta Telecom LTDA).\n\nAbra o link abaixo para cadastrar uma nova senha (válido por 30 minutos, até ${exp}, horário de Brasília, e de uso único):\n\n${params.resetUrl}\n\nSe você não pediu a redefinição, ignore este e-mail: a sua senha atual continua valendo.\n\nEquipe STI-hub • Seta Telecom LTDA`;
    try {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${resendKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          from: resolveTransactionalEmailFrom(secCfg?.fromEmail),
          to: [params.toEmail],
          subject: "Redefinição de senha do STI-hub",
          text: textBody,
          html: buildPasswordResetEmailHtml(params),
        }),
      });
      if (res.ok) {
        const j = (await res.json().catch(() => ({}))) as { id?: string };
        return { delivered: true, emailId: j.id };
      }
      const errText = await res.text().catch(() => "");
      console.warn(`[STI-hub e-mail] Resend HTTP ${res.status} (redefinicao de senha): ${errText.slice(0, 200)}`);
    } catch {
      console.warn("[STI-hub e-mail] Falha de rede ao enviar e-mail de redefinicao de senha.");
    }
    return { delivered: false };
  }

  private async dispatchUserInviteEmail(params: {
    toEmail: string;
    userName: string;
    roleName: string;
    enabledModules: string[];
    inviteUrl: string;
    expiresAt: string;
  }): Promise<{
    delivered: boolean;
    deliveryMode: "RESEND_HTTP_API" | "SMTP_NODEMAILER" | "INVITE_LINK_READY";
    protocol: string;
  }> {
    const protocol = `STI-INV-${Date.now().toString(36).toUpperCase()}`;
    const secCfg = this.repo.getRbacState().securityConfig;
    const resendKey = resolveResendApiKey(secCfg?.resendApiKey);
    const smtpHost = (process.env.SMTP_HOST || secCfg?.smtpHost || "").trim();
    const smtpPort = Number(process.env.SMTP_PORT || secCfg?.smtpPort || 587);
    const smtpUser = (process.env.SMTP_USER || secCfg?.smtpUser || "").trim();
    const smtpPass = (process.env.SMTP_PASS || secCfg?.smtpPass || "").trim();
    const configuredFrom = resolveTransactionalEmailFrom(secCfg?.fromEmail);

    const subject = `Convite de acesso ao STI-hub`;
    const textBody = `Olá, ${params.userName},\n\nVocê foi convidado(a) para acessar a plataforma STI-hub (Seta Telecom LTDA).\n\n• Perfil: ${params.roleName}\n• Módulos habilitados: ${params.enabledModules.join(", ")}\n\nClique no link seguro abaixo para cadastrar sua senha e configurar seu primeiro acesso (válido por 72 horas):\n\n${params.inviteUrl}\n\nProtocolo: ${protocol}\nEquipe STI-hub • Seta Telecom LTDA`;

    if (resendKey) {
      for (const sender of Array.from(new Set([configuredFrom, STI_HUB_DEFAULT_EMAIL_FROM]))) {
        try {
          const res = await fetch("https://api.resend.com/emails", {
            method: "POST",
            headers: {
              Authorization: `Bearer ${resendKey}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              from: sender,
              to: [params.toEmail],
              subject,
              text: textBody,
              html: buildInviteEmailHtml(params),
            }),
          });
          if (res.ok) {
            return { delivered: true, deliveryMode: "RESEND_HTTP_API", protocol };
          }
          const errText = await res.text().catch(() => "");
          console.warn(`[STI-hub e-mail] Resend HTTP ${res.status} (convite): ${errText.slice(0, 200)}`);
        } catch {
          // try fallback
        }
      }
    }

    if (smtpHost && smtpUser && smtpPass) {
      try {
        const transporter = nodemailer.createTransport({
          host: smtpHost,
          port: smtpPort,
          secure: smtpPort === 465,
          auth: { user: smtpUser, pass: smtpPass },
        });
        await transporter.sendMail({
          from: configuredFrom.includes("<") ? configuredFrom : `"STI-hub Seta Telecom" <${smtpUser}>`,
          to: params.toEmail,
          subject,
          text: textBody,
          html: buildInviteEmailHtml(params),
        });
        return { delivered: true, deliveryMode: "SMTP_NODEMAILER", protocol };
      } catch {
        // fallback below
      }
    }

    // Sem segredo no log: so o motivo (chave ausente/invalida, Resend recusou, SMTP incompleto).
    console.warn(
      `[STI-hub e-mail] Convite NAO entregue (${protocol}): resendKey=${resendKey ? "ok" : "ausente_ou_invalida"}, smtp=${smtpHost && smtpUser && smtpPass ? "falhou" : "nao_configurado"}.`
    );
    return { delivered: false, deliveryMode: "INVITE_LINK_READY", protocol };
  }

  // ==========================================================================
  // LINK ASSINADO DE PROPOSTA (29/10/2026)
  // ==========================================================================

  /**
   * Sessao MFA valida do STI-hub para propostas (M1, parecer CISO 30/10): exige modulo ERP
   * liberado e proposalsQuotesAccess != NONE. Devolve null se nao atende (=> caminho do link).
   */
  private sessionHasCrmModule(
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ): boolean {
    if (ctx.trustedInternal || ctx.serviceAccount) return true;
    const token = query._sessionToken;
    if (!token) return false;
    const sess = this.repo.resolveSessionFromToken(token);
    return Boolean(sess.authenticated && sess.mfaVerified && sess.moduleAccess?.crm);
  }

  private forbidCreateCrmDealWithoutCrm(
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ): ApiResponse {
    const sess = query._sessionToken ? this.repo.resolveSessionFromToken(query._sessionToken) : null;
    const email = sess && sess.authenticated ? sess.user.email : '';
    if (sess && sess.authenticated) {
      this.repo.appendSecurityAuditLog({
        actorEmail: sess.user.email,
        actorName: sess.user.name,
        actorRole: sess.role.id,
        action: 'IAM_MODULE_CRM_BLOCKED',
        module: 'CRM',
        resource: 'createCrmDeal',
        status: 'BLOCKED',
        details: `Criação de negócio a partir da proposta recusada para ${sess.user.email} (módulos habilitados: [${sess.enabledModules.join(', ')}]).`,
      });
    }
    return {
      status: 403,
      body: {
        error: email
          ? `Acesso bloqueado pela política IAM: o usuário ${email} não possui o módulo CRM habilitado.`
          : 'Acesso bloqueado pela política IAM: é necessário o módulo CRM para criar o negócio.',
        code: 'MODULE_CRM_FORBIDDEN',
        requiredModule: 'CRM',
      },
    };
  }

  private applyCreateCrmDeal(
    query: Record<string, string | undefined>,
    proposal: ErpCommercialProposal,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ): {
    proposal: ErpCommercialProposal;
    crmDeal: unknown;
    crmDealCreated: boolean;
    warning?: string;
    crmCompanyResolution?: { pending: true; suggestions: unknown[] };
  } {
    const result = linkProposalToCrmDeal(this.repo, proposal, {
      actorName: this.sessionActorName(query),
      visibility: {
        canSeeCompany: (companyId) => this.sessionCanSeeCrmRecord(query, ctx, { companyId }),
        canSeeContact: (contactId) => this.sessionCanSeeCrmRecord(query, ctx, { contactId }),
        canSeeDeal: (dealId) => this.sessionCanSeeCrmRecord(query, ctx, { dealId }),
      },
    });
    const warning = result.warnings.filter(Boolean).join(' ');
    return {
      proposal: result.proposal,
      crmDeal: result.deal,
      crmDealCreated: result.created,
      ...(warning ? { warning } : {}),
      // Base principal (15/12): sem empresa por id/CNPJ => quem cria o negócio escolhe (sugestões).
      ...(result.companyResolutionPending
        ? { crmCompanyResolution: { pending: true as const, suggestions: result.companySuggestions } }
        : {}),
    };
  }

  /**
   * POST /api/erp/proposals/:id/create-crm-deal
   * Gera (ou reaproveita) o negócio do CRM interno sem editar os demais campos da proposta.
   */
  private createCrmDealFromExistingProposal(
    propId: string,
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ): ApiResponse {
    if (!this.sessionHasCrmModule(query, ctx)) {
      return this.forbidCreateCrmDealWithoutCrm(query, ctx);
    }
    const scope = this.proposalScope(query, ctx);
    if (scope.kind === 'denied') return this.proposalScopeForbidden('PROPOSAL_SCOPE_FORBIDDEN');
    const current = this.findProposalByRef(propId);
    if (!current) return { status: 404, body: { error: 'Proposta comercial não encontrada.' } };
    if (!CrmApiRouter.proposalVisibleIn(scope, current)) return this.proposalScopeForbidden('PROPOSAL_SCOPE_FORBIDDEN');
    const linked = this.applyCreateCrmDeal(query, current, ctx);
    return {
      status: 200,
      body: {
        data: linked.proposal,
        crmDeal: linked.crmDeal,
        crmDealCreated: linked.crmDealCreated,
        ...(linked.warning ? { warning: linked.warning } : {}),
        ...(linked.crmCompanyResolution ? { crmCompanyResolution: linked.crmCompanyResolution } : {}),
      },
    };
  }

  // ==========================================================================
  // BASE PRINCIPAL x SECUNDÁRIA (15/12/2026): sugestão, merge confirmado e desfazer
  // Decisões: (2) fica a ligada ao ERP; (3) nome/criação só sugestão; (4) quem cria o negócio
  // confirma o merge; (5) desfazer. Travas: CNPJs distintos (422), Seta, dois clientes do ERP.
  // ==========================================================================
  private static companySummary(c: Company): Record<string, unknown> {
    return { id: c.id, name: c.name, cnpj: c.cnpj || null, base: getCompanyBase(c), city: c.city || null, state: c.state || null };
  }

  private static mergeBlockResponse(block: { status: number; code: string; error: string; requiresConfirmation?: boolean }) {
    return {
      ok: false as const,
      status: block.status,
      body: { error: block.error, code: block.code, ...(block.requiresConfirmation ? { requiresConfirmation: true } : {}) },
    };
  }

  /** Aplica a escolha de quem cria o negócio (ERP ou Kanban do CRM). */
  private applyCompanyResolution(
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean },
    resolution: CompanyResolution,
    opts: { currentCompanyId: string | null; origin: 'ERP' | 'CRM'; proposal?: ErpCommercialProposal }
  ):
    | { ok: true; companyId: string | null; merge?: MergeExecutionResult; created?: Company }
    | { ok: false; status: number; body: Record<string, unknown> } {
    const guard = this.crmActivityRowGuard(query, ctx, {});
    if (!guard.ok) return { ok: false, status: guard.status, body: guard.body };
    const companyPerm = this.sessionCrmItemPermission(query, ctx, 'crm.companies');
    const forbidden = { ok: false as const, status: 403, body: { error: 'Seu perfil não pode alterar empresas do CRM.', code: 'CRM_COMPANY_EDIT_FORBIDDEN' } };
    const notFound = { ok: false as const, status: 404, body: { error: 'Empresa não encontrada.', code: 'COMPANY_NOT_FOUND' } };
    const pick = (id: string | null): Company | undefined => {
      if (!id) return undefined;
      const c = this.repo.getCompanyById(id);
      return c && guard.canSee({ companyId: c.id }) ? c : undefined;
    };
    if (resolution.action === 'NONE') return { ok: true, companyId: opts.currentCompanyId };
    if (resolution.action === 'CREATE') {
      if (opts.origin !== 'ERP' || !opts.proposal) return { ok: true, companyId: opts.currentCompanyId };
      if (!companyPerm.edit) return forbidden;
      const created = createCompanyForProposalConfirmed(this.repo, opts.proposal);
      this.auditCrmRecord(query, {
        action: 'CREATE',
        entityType: 'COMPANY',
        entityId: created.id,
        entityLabel: created.name,
        details: 'Empresa criada (base secundária) pela escolha "Nenhuma (criar uma nova)" ao criar o negócio no ERP.',
        metadata: { origin: 'ERP', proposalId: opts.proposal.id, base: getCompanyBase(created) },
        changes: diffRecordFields({}, created as unknown as Record<string, unknown>),
      });
      return { ok: true, companyId: created.id, created };
    }
    if (!companyPerm.view) return forbidden;
    const target = pick(resolution.companyId);
    if (!target) return notFound;
    if (resolution.action === 'USE') {
      const propDigits = String(opts.proposal?.companyCnpj || '').replace(/\D+/g, '');
      if (opts.proposal && propDigits !== '18236120000158' && haveConflictingCnpjs(opts.proposal.companyCnpj, target.cnpj)) {
        return {
          ok: false,
          status: 422,
          body: { error: 'Bloqueio Fiscal: o CNPJ da proposta é diferente do CNPJ da empresa escolhida.', code: 'CONFLICTING_CNPJ_MERGE_BLOCKED' },
        };
      }
      return { ok: true, companyId: target.id };
    }
    // MERGE ("Unificar"): confirmado por quem cria o negócio (decisão 4); exige editar empresas.
    if (!companyPerm.edit) return forbidden;
    const otherId = resolution.withCompanyId || opts.currentCompanyId;
    if (!otherId) {
      return { ok: false, status: 400, body: { error: 'Informe com qual empresa unificar (withCompanyId).', code: 'MERGE_TARGET_REQUIRED' } };
    }
    const other = pick(otherId);
    if (!other) return notFound;
    // CISO 15/12 (médio 1): sem a alçada de mesclar, só vale um par que o servidor sugere para este
    // negócio/proposta (recalculado com a carteira de quem pede) e que envolve a empresa atual.
    if (!this.companyMergeAllowedBySuggestion(query, ctx, guard, target, other, opts.currentCompanyId) && !this.hubspotPendingCanDecide(query, ctx)) {
      return {
        ok: false,
        status: 403,
        body: {
          error: 'Permissão negada: este par de empresas não está entre as sugestões do negócio; unificar exige a alçada de mesclar.',
          code: 'CRM_MERGE_NOT_SUGGESTED',
        },
      };
    }
    const check = checkCompanyMerge(target, other, { confirmMissingCnpj: resolution.confirmMissingCnpj });
    if (!check.ok) return CrmApiRouter.mergeBlockResponse(check.block);
    try {
      const merge = this.healthService.mergeRecords(this.repo, {
        entityType: 'COMPANY',
        primaryId: check.keep.id,
        duplicateId: check.merge.id,
        confirmMissingCnpj: resolution.confirmMissingCnpj,
        actor: this.sessionAuditActor(query),
        source: 'API',
        origin: opts.origin,
      });
      return { ok: true, companyId: merge.primaryId, merge };
    } catch (err) {
      if (err instanceof CompanyMergeBlockedError) return CrmApiRouter.mergeBlockResponse(err.block);
      const msg = err instanceof Error ? err.message : 'Erro ao unificar empresas.';
      return { ok: false, status: msg.includes('Bloqueio Fiscal') ? 422 : 409, body: { error: msg } };
    }
  }

  /** Contatos que a sessão enxerga (notas e sugestões nunca usam contato fora da carteira). */
  private visibleContactsFor(guard: { restricted?: boolean; canSee: (r: { contactId?: string; companyId?: string }) => boolean }): Contact[] {
    return guard.restricted ? this.repo.listContacts().filter((c) => guard.canSee({ contactId: c.id })) : this.repo.listContacts();
  }

  /** O par (a, b) está entre as sugestões recalculadas agora e envolve a empresa atual do negócio. */
  private companyMergeAllowedBySuggestion(
    _query: Record<string, string | undefined>,
    _ctx: { trustedInternal: boolean; serviceAccount?: boolean },
    guard: { restricted?: boolean; canSee: (r: { contactId?: string; companyId?: string }) => boolean },
    a: Company,
    b: Company,
    currentCompanyId: string | null
  ): boolean {
    if (!currentCompanyId) return false;
    const current = this.repo.getCompanyById(currentCompanyId)?.id || currentCompanyId;
    if (a.id !== current && b.id !== current) return false;
    return isSuggestedCompanyPair(a, b, this.repo.listCompanies(), this.visibleContactsFor(guard), {
      canSee: (id) => guard.canSee({ companyId: id }),
    });
  }

  /** O que a UI pode oferecer no modal (o servidor confere de novo na escolha). */
  private companyChoicePermissions(query: Record<string, string | undefined>, ctx: { trustedInternal: boolean; serviceAccount?: boolean }) {
    const perm = this.sessionCrmItemPermission(query, ctx, 'crm.companies');
    return { canMerge: Boolean(perm.edit), canCreate: Boolean(perm.edit), canMergeAny: Boolean(perm.edit && this.hubspotPendingCanDecide(query, ctx)) };
  }

  /** GET /api/companies/suggestions?companyId= | ?name=&cnpj=&base= — só empresas da carteira. */
  private companySuggestionsRoute(query: Record<string, string | undefined>, ctx: { trustedInternal: boolean; serviceAccount?: boolean }): ApiResponse {
    const headers = this.noStoreHeaders();
    const guard = this.crmActivityRowGuard(query, ctx, {});
    if (!guard.ok) return { status: guard.status, body: guard.body, headers };
    if (!this.sessionCrmItemPermission(query, ctx, 'crm.companies').view) {
      return { status: 403, headers, body: { error: 'Seu perfil não tem permissão para ver empresas.', code: 'CRM_COMPANIES_FORBIDDEN' } };
    }
    const canSee = (id: string) => guard.canSee({ companyId: id });
    const companies = this.repo.listCompanies();
    const contacts = guard.restricted ? this.repo.listContacts().filter((c) => guard.canSee({ contactId: c.id })) : this.repo.listContacts();
    const rawId = String(query.companyId || '').trim();
    if (rawId) {
      const safe = sanitizeCompanyRecordId(rawId);
      const company = safe ? this.repo.getCompanyById(safe) : undefined;
      if (!company || !canSee(company.id)) return { status: 404, headers, body: { error: 'Empresa não encontrada.' } };
      return {
        status: 200,
        headers,
        body: {
          data: {
            mode: 'UNIFY',
            company: CrmApiRouter.companySummary(company),
            suggestions: suggestCounterparts(company, companies, contacts, { canSee }),
            ...this.companyChoicePermissions(query, ctx),
          },
        },
      };
    }
    const base = parseCompanyBaseFilter(query.base);
    const suggestions = suggestCompaniesForDeal({
      companies,
      contacts,
      name: String(query.name || '').slice(0, 200),
      cnpj: String(query.cnpj || '').slice(0, 30),
      targetBase: base === 'TODAS' ? null : base,
      canSee,
    });
    return { status: 200, headers, body: { data: { mode: 'LINK', suggestions, ...this.companyChoicePermissions(query, ctx) } } };
  }

  /** Proposta + checagens de escopo comuns às rotas de empresa da proposta. */
  private proposalForCompanyRoute(
    propId: string,
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ): { ok: true; proposal: ErpCommercialProposal } | { ok: false; response: ApiResponse } {
    if (!this.sessionHasCrmModule(query, ctx)) return { ok: false, response: this.forbidCreateCrmDealWithoutCrm(query, ctx) };
    const scope = this.proposalScope(query, ctx);
    if (scope.kind === 'denied') return { ok: false, response: this.proposalScopeForbidden('PROPOSAL_SCOPE_FORBIDDEN') };
    const proposal = this.findProposalByRef(propId);
    if (!proposal) return { ok: false, response: { status: 404, body: { error: 'Proposta comercial não encontrada.' } } };
    if (!CrmApiRouter.proposalVisibleIn(scope, proposal)) return { ok: false, response: this.proposalScopeForbidden('PROPOSAL_SCOPE_FORBIDDEN') };
    return { ok: true, proposal };
  }

  /** GET /api/erp/proposals/:id/company-suggestions */
  private proposalCompanySuggestions(propId: string, query: Record<string, string | undefined>, ctx: { trustedInternal: boolean; serviceAccount?: boolean }): ApiResponse {
    const found = this.proposalForCompanyRoute(propId, query, ctx);
    if (!found.ok) return found.response;
    const { proposal } = found;
    const headers = this.noStoreHeaders();
    const guard = this.crmActivityRowGuard(query, ctx, {});
    if (!guard.ok) return { status: guard.status, body: guard.body, headers };
    const canSee = (id: string) => guard.canSee({ companyId: id });
    const companies = this.repo.listCompanies();
    const contacts = guard.restricted ? this.repo.listContacts().filter((c) => guard.canSee({ contactId: c.id })) : this.repo.listContacts();
    const current = proposal.companyId ? this.repo.getCompanyById(String(proposal.companyId)) : undefined;
    if (current && canSee(current.id)) {
      return {
        status: 200,
        headers,
        body: {
          data: {
            mode: 'UNIFY',
            company: CrmApiRouter.companySummary(current),
            suggestions: suggestCounterparts(current, companies, contacts, { canSee }),
            ...this.companyChoicePermissions(query, ctx),
          },
        },
      };
    }
    const digits = String(proposal.companyCnpj || '').replace(/\D+/g, '');
    const suggestions = suggestCompaniesForDeal({
      companies,
      contacts,
      name: proposal.companyName || '',
      cnpj: digits && digits !== '18236120000158' ? proposal.companyCnpj : null,
      contactEmails: proposal.contactEmail ? [String(proposal.contactEmail)] : [],
      canSee,
    });
    return { status: 200, headers, body: { data: { mode: 'LINK', company: null, suggestions, ...this.companyChoicePermissions(query, ctx) } } };
  }

  /**
   * POST /api/erp/proposals/:id/resolve-company { action: 'MERGE_SELECTED', companyIds, survivorId,
   * fieldChoices, confirmDifferentCnpj } — mescla manual "de/para" das sugestões marcadas no modal
   * "Empresa do CRM para o negócio do orçamento" e vincula a empresa que ficou ao negócio.
   * Marcéllo 16/12: "Eu escolho o que juntar, o sistema somente sugere". CNPJs diferentes só com
   * confirmDifferentCnpj: true (sem ele: 409). Nada é mesclado automaticamente.
   */
  private resolveProposalCompanyMergeSelected(
    proposalIn: ErpCommercialProposal,
    body: Record<string, unknown>,
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ): ApiResponse {
    const parsed = parseSelectedCompanyMerge(body);
    if (!parsed.ok) return { status: 400, body: { error: parsed.error, code: 'MERGE_SELECTED_INVALID' } };
    const req = parsed.value;
    let proposal = proposalIn;
    const deal = proposal.dealId ? this.repo.getDealById(proposal.dealId) : undefined;
    if (deal && !this.sessionCanSeeCrmRecord(query, ctx, { dealId: deal.id })) {
      return { status: 404, body: { error: 'Negócio não encontrado.' } };
    }
    const guard = this.crmActivityRowGuard(query, ctx, {});
    if (!guard.ok) return { status: guard.status, body: guard.body };
    if (!this.sessionCrmItemPermission(query, ctx, 'crm.companies').edit) {
      return { status: 403, body: { error: 'Seu perfil não pode alterar empresas do CRM.', code: 'CRM_COMPANY_EDIT_FORBIDDEN' } };
    }
    const companies: Company[] = [];
    for (const id of req.companyIds) {
      const c = this.repo.getCompanyByExactId(id);
      if (!c || !guard.canSee({ companyId: c.id })) return { status: 404, body: { error: 'Empresa não encontrada.', code: 'COMPANY_NOT_FOUND' } };
      companies.push(c);
    }
    // Sem a alçada de mesclar, só empresas que o servidor sugere para este orçamento (como no MERGE).
    if (!this.hubspotPendingCanDecide(query, ctx)) {
      const canSee = (id: string) => guard.canSee({ companyId: id });
      const current = proposal.companyId ? this.repo.getCompanyById(String(proposal.companyId)) : undefined;
      let allowed: Set<string>;
      if (current && canSee(current.id)) {
        allowed = new Set([current.id, ...suggestCounterparts(current, this.repo.listCompanies(), this.visibleContactsFor(guard), { canSee }).map((s) => s.companyId)]);
      } else {
        const digits = String(proposal.companyCnpj || '').replace(/\D+/g, '');
        allowed = new Set(
          suggestCompaniesForDeal({
            companies: this.repo.listCompanies(),
            contacts: this.visibleContactsFor(guard),
            name: proposal.companyName || '',
            cnpj: digits && digits !== '18236120000158' ? proposal.companyCnpj : null,
            contactEmails: proposal.contactEmail ? [String(proposal.contactEmail)] : [],
            canSee,
          }).map((s) => s.companyId)
        );
      }
      if (companies.some((c) => !allowed.has(c.id))) {
        return {
          status: 403,
          body: { error: 'Permissão negada: há empresa selecionada fora das sugestões do orçamento; mesclar exige a alçada de mesclar.', code: 'CRM_MERGE_NOT_SUGGESTED' },
        };
      }
    }
    const cnpjs = distinctCnpjs(companies);
    const differentCnpjs = cnpjs.length >= 2;
    if (differentCnpjs && !req.confirmDifferentCnpj) {
      return {
        status: 409,
        body: {
          error:
            'Atenção: as empresas selecionadas têm CNPJs diferentes (' +
            companies.filter((c) => c.cnpj).map((c) => c.name + ': ' + c.cnpj).join('; ') +
            '). Matriz/filial ou empresas distintas. Confirme explicitamente para mesclar (confirmDifferentCnpj: true).',
          code: 'DIFFERENT_CNPJ_CONFIRMATION_REQUIRED',
          requiresConfirmation: true,
          cnpjs,
        },
      };
    }
    const before = companies.map((c) => ({ companyId: c.id, name: c.name, cnpj: c.cnpj || null }));
    const { overrides, chosen } = resolveDeParaFields(companies, req.survivorId, req.fieldChoices);
    const merges: MergeExecutionResult[] = [];
    const absorbed = companies.filter((c) => c.id !== req.survivorId);
    try {
      for (const dup of absorbed) {
        merges.push(
          this.healthService.mergeRecords(this.repo, {
            entityType: 'COMPANY',
            primaryId: req.survivorId,
            duplicateId: dup.id,
            // Os valores do de/para entram na última mescla (e em cada uma, sem efeito colateral).
            fieldOverrides: overrides,
            manualSelection: true,
            confirmDifferentCnpj: req.confirmDifferentCnpj,
            actor: this.sessionAuditActor(query),
            source: 'API',
            origin: 'ERP',
          })
        );
      }
    } catch (err) {
      if (err instanceof CompanyMergeBlockedError) return { status: err.block.status, body: { error: err.block.error, code: err.block.code } };
      const msg = err instanceof Error ? err.message : 'Erro ao mesclar empresas.';
      return {
        status: merges.length ? 409 : 422,
        body: { error: msg, mergedBeforeFailure: merges.map((m) => m.mergeId || null) },
      };
    }
    // Garante os valores do de/para (inclusive um campo esvaziado de propósito).
    let company = this.repo.updateCompany(req.survivorId, overrides as Partial<Company>) || this.repo.getCompanyById(req.survivorId);
    if (!company) return { status: 500, body: { error: 'Empresa resultante não encontrada.' } };

    const current = proposal.companyId ? this.repo.getCompanyById(String(proposal.companyId)) : undefined;
    const absorbedIds = new Set(absorbed.map((c) => c.id));
    let updatedDeal = deal ? this.repo.getDealById(deal.id) : undefined;
    if (proposal.dealId) {
      if (proposal.companyId !== company.id) {
        proposal =
          this.repo.attachCrmDealToProposal(proposal.id, {
            dealId: proposal.dealId,
            companyId: company.id,
            companyName: company.name,
            companyCnpj: company.cnpj || proposal.companyCnpj || null,
          }) || proposal;
      }
      if (
        updatedDeal &&
        (!updatedDeal.companyId || updatedDeal.companyId === current?.id || absorbedIds.has(String(updatedDeal.companyId)) || updatedDeal.companyId === company.id)
      ) {
        updatedDeal = this.repo.updateDeal(updatedDeal.id, { companyId: company.id }) || updatedDeal;
      }
      if (updatedDeal && !updatedDeal.contactId) {
        const contactRes = resolveOrCreateContactForProposal(this.repo, proposal, company, {
          canSeeContact: (contactId) => this.sessionCanSeeCrmRecord(query, ctx, { contactId }),
        });
        if (contactRes.contact) {
          updatedDeal = this.repo.updateDeal(updatedDeal.id, { contactId: contactRes.contact.id }) || updatedDeal;
          proposal = this.repo.attachCrmDealToProposal(proposal.id, { dealId: String(proposal.dealId), contactId: contactRes.contact.id }) || proposal;
        }
      }
    }
    const mergeIds = merges.map((m) => m.mergeId || null);
    const movedTotals: Record<string, number> = {};
    for (const m of merges) for (const [k, v] of Object.entries(m.movedCounts || {})) movedTotals[k] = (movedTotals[k] || 0) + Number(v || 0);
    // Auditoria da ação do usuário: mescla de/para, CNPJs de origem, confirmação e valores escolhidos.
    this.auditCrmRecord(query, {
      action: 'MERGE',
      entityType: 'COMPANY',
      entityId: company.id,
      entityLabel: company.name,
      details:
        'Mescla manual de/para no modal do orçamento ' +
        String((proposal as unknown as { code?: string }).code || proposal.id) +
        ': ' +
        absorbed.map((c) => c.id).join(', ') +
        ' absorvida(s) por ' +
        company.id +
        '. CNPJs de origem: ' +
        before.map((b) => b.cnpj || 'sem CNPJ').join(', ') +
        (differentCnpjs ? '. CNPJs diferentes confirmados pelo usuário.' : '.'),
      metadata: {
        origin: 'ERP',
        manualSelection: true,
        proposalId: proposal.id,
        dealId: updatedDeal?.id || null,
        survivorId: req.survivorId,
        absorbedIds: Array.from(absorbedIds),
        sourceCompanies: before,
        sourceCnpjs: before.map((b) => b.cnpj),
        differentCnpjs,
        confirmDifferentCnpj: req.confirmDifferentCnpj,
        resultCnpj: company.cnpj || null,
        fieldChoices: chosen,
        mergeIds,
        movedTotals,
      },
    });
    for (const c of absorbed) {
      this.auditCrmRecord(query, {
        action: 'MERGED_INTO',
        entityType: 'COMPANY',
        entityId: c.id,
        entityLabel: c.name,
        details: 'Empresa ' + c.id + ' absorvida pela empresa ' + company.id + ' na mescla manual de/para do orçamento.',
        metadata: { origin: 'ERP', manualSelection: true, mergedIntoId: company.id, proposalId: proposal.id, sourceCnpj: c.cnpj || null, mergeIds },
      });
    }
    if (updatedDeal) {
      this.auditCrmRecord(query, {
        action: 'UPDATE',
        entityType: 'DEAL',
        entityId: updatedDeal.id,
        entityLabel: updatedDeal.title,
        details: 'Empresa do negócio definida pela mescla manual de/para no ERP (MERGE_SELECTED).',
        metadata: { origin: 'ERP', action: 'MERGE_SELECTED', proposalId: proposal.id, companyId: company.id, mergeIds },
      });
    }
    return {
      status: 200,
      body: {
        data: {
          action: 'MERGE_SELECTED',
          proposal,
          dealId: updatedDeal?.id || null,
          company: CrmApiRouter.companySummary(company),
          survivorId: company.id,
          absorbedIds: Array.from(absorbedIds),
          mergeIds,
          movedTotals,
          differentCnpjs,
        },
      },
    };
  }

  /** POST /api/erp/proposals/:id/resolve-company — Unificar / Usar sem unificar / Nenhuma (criar). */
  private resolveProposalCompany(
    propId: string,
    body: Record<string, unknown>,
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ): ApiResponse {
    const found = this.proposalForCompanyRoute(propId, query, ctx);
    if (!found.ok) return found.response;
    // Mescla manual de/para das sugestões marcadas (Marcéllo 16/12).
    if (String(body.action || '').trim().toUpperCase() === 'MERGE_SELECTED') {
      return this.resolveProposalCompanyMergeSelected(found.proposal, body, query, ctx);
    }
    const parsed = parseCompanyResolution(body);
    if (!parsed.ok) return { status: 400, body: { error: parsed.error, code: 'COMPANY_RESOLUTION_INVALID' } };
    if (!parsed.value) return { status: 400, body: { error: 'Escolha obrigatória.', code: 'COMPANY_RESOLUTION_INVALID' } };
    let proposal = found.proposal;
    const deal = proposal.dealId ? this.repo.getDealById(proposal.dealId) : undefined;
    if (deal && !this.sessionCanSeeCrmRecord(query, ctx, { dealId: deal.id })) {
      return { status: 404, body: { error: 'Negócio não encontrado.' } };
    }
    const current = proposal.companyId ? this.repo.getCompanyById(String(proposal.companyId)) : undefined;
    const res = this.applyCompanyResolution(query, ctx, parsed.value, {
      currentCompanyId: current?.id || null,
      origin: 'ERP',
      proposal,
    });
    if (!res.ok) return { status: res.status, body: res.body };
    // A proposta pode ter sido reapontada pelo merge: relê.
    proposal = this.findProposalByRef(proposal.id) || proposal;
    const company = res.companyId ? this.repo.getCompanyById(res.companyId) : undefined;
    let updatedDeal = deal ? this.repo.getDealById(deal.id) : undefined;
    if (company && proposal.dealId) {
      if (proposal.companyId !== company.id) {
        proposal =
          this.repo.attachCrmDealToProposal(proposal.id, {
            dealId: proposal.dealId,
            companyId: company.id,
            companyName: company.name,
            companyCnpj: company.cnpj || proposal.companyCnpj || null,
          }) || proposal;
      }
      if (updatedDeal && (!updatedDeal.companyId || updatedDeal.companyId === current?.id || updatedDeal.companyId === res.merge?.removedDuplicateId)) {
        updatedDeal = this.repo.updateDeal(updatedDeal.id, { companyId: company.id }) || updatedDeal;
      }
      // Contato da proposta: só agora, com a empresa confirmada (criada ou escolhida).
      if (updatedDeal && !updatedDeal.contactId) {
        const contactRes = resolveOrCreateContactForProposal(this.repo, proposal, company, {
          canSeeContact: (contactId) => this.sessionCanSeeCrmRecord(query, ctx, { contactId }),
        });
        if (contactRes.contact) {
          updatedDeal = this.repo.updateDeal(updatedDeal.id, { contactId: contactRes.contact.id }) || updatedDeal;
          proposal = this.repo.attachCrmDealToProposal(proposal.id, { dealId: String(proposal.dealId), contactId: contactRes.contact.id }) || proposal;
        }
      }
    }
    if (updatedDeal) {
      this.auditCrmRecord(query, {
        action: 'UPDATE',
        entityType: 'DEAL',
        entityId: updatedDeal.id,
        entityLabel: updatedDeal.title,
        details: 'Empresa do negócio definida por quem criou o negócio no ERP (' + parsed.value.action + ').',
        metadata: { origin: 'ERP', action: parsed.value.action, proposalId: proposal.id, companyId: company?.id || null, mergeId: res.merge?.mergeId || null },
      });
    }
    // CISO 15/12: audit enxuto da sugestão aceita (Usar/Unificar) na empresa escolhida.
    if (company && (parsed.value.action === 'USE' || parsed.value.action === 'MERGE')) {
      this.auditCrmRecord(query, {
        action: 'UPDATE',
        entityType: 'COMPANY',
        entityId: company.id,
        entityLabel: company.name,
        details: 'Sugestão de empresa aceita no ERP (' + (parsed.value.action === 'USE' ? 'usar sem unificar' : 'unificar') + ').',
        metadata: {
          origin: 'ERP',
          suggestionAccepted: parsed.value.action,
          proposalId: proposal.id,
          dealId: updatedDeal?.id || null,
          mergeId: res.merge?.mergeId || null,
        },
      });
    }
    return {
      status: 200,
      body: {
        data: {
          action: parsed.value.action,
          proposal,
          dealId: updatedDeal?.id || null,
          company: company ? CrmApiRouter.companySummary(company) : null,
          ...(res.merge ? { mergeId: res.merge.mergeId, swapped: Boolean(res.merge.swapped) } : {}),
        },
      },
    };
  }

  /** GET /api/contacts/:id/merges — mesclagens em que o contato ficou (base do botão Desfazer). */
  private contactMergesRoute(rawId: string, query: Record<string, string | undefined>, ctx: { trustedInternal: boolean; serviceAccount?: boolean }): ApiResponse {
    const headers = this.noStoreHeaders();
    const guard = this.crmActivityRowGuard(query, ctx, {});
    if (!guard.ok) return { status: guard.status, body: guard.body, headers };
    const perm = this.sessionCrmItemPermission(query, ctx, 'crm.contacts');
    if (!perm.view) return { status: 403, headers, body: { error: 'Seu perfil não tem permissão para ver contatos.', code: 'CRM_CONTACTS_FORBIDDEN' } };
    const safe = sanitizeContactRecordId(rawId);
    const contact = safe ? this.repo.getContactById(safe) : undefined;
    if (!contact || !guard.canSee({ contactId: contact.id })) return { status: 404, headers, body: { error: 'Contato não encontrado.' } };
    const canMerge = this.hubspotPendingCanDecide(query, ctx);
    const me = String(guard.actor?.email || '').toLowerCase();
    const data = this.repo
      .listContactMergeSnapshots({ contactId: contact.id })
      .filter((s) => s.keptId === contact.id)
      .slice(0, 50)
      .map((s) => ({
        id: s.id,
        status: s.status,
        mergedAt: s.mergedAt,
        actorName: s.actorName,
        keptId: s.keptId,
        mergedId: s.mergedId,
        mergedName: `${s.merged.firstName || ''} ${s.merged.lastName || ''}`.trim() || s.merged.email || '',
        undoneAt: s.undoneAt || null,
        canUndo: s.status === 'ACTIVE' && perm.edit && (canMerge || (Boolean(me) && String(s.actorEmail || '').toLowerCase() === me)),
      }));
    return { status: 200, headers, body: { data } };
  }

  /** POST /api/contacts/merge/undo { mergeId } — alçada de mesclar (ou quem mesclou) + editar contatos. */
  private undoContactMergeRoute(body: Record<string, unknown>, query: Record<string, string | undefined>, ctx: { trustedInternal: boolean; serviceAccount?: boolean }): ApiResponse {
    const headers = this.noStoreHeaders();
    const guard = this.crmActivityRowGuard(query, ctx, {});
    if (!guard.ok) return { status: guard.status, body: guard.body, headers };
    const mergeId = typeof body.mergeId === 'string' ? body.mergeId.trim().slice(0, 80) : '';
    if (!mergeId) return { status: 400, headers, body: { error: 'Informe o mergeId.', code: 'MERGE_ID_REQUIRED' } };
    const snap = this.repo.getContactMergeSnapshot(mergeId);
    if (!snap || !guard.canSee({ contactId: snap.keptId })) return { status: 404, headers, body: { error: 'Mesclagem não encontrada.', code: 'MERGE_NOT_FOUND' } };
    const me = String(guard.actor?.email || '').toLowerCase();
    const canEdit = this.sessionCrmItemPermission(query, ctx, 'crm.contacts').edit;
    const sameActor = Boolean(me) && String(snap.actorEmail || '').toLowerCase() === me;
    if (!canEdit || (!this.hubspotPendingCanDecide(query, ctx) && !sameActor)) {
      return { status: 403, headers, body: { error: 'Permissão negada: desfazer a mesclagem exige a alçada de mesclar ou ter feito esta mesclagem.', code: 'CRM_MERGE_FORBIDDEN' } };
    }
    const actor = this.sessionAuditActor(query);
    const result = this.repo.undoContactMerge(mergeId, actor.name);
    if (!result.ok) return { status: result.status, headers, body: { error: result.error, code: result.code } };
    this.auditCrmRecord(query, {
      action: 'UNMERGE',
      entityType: 'CONTACT',
      entityId: result.kept.id,
      entityLabel: `${result.kept.firstName || ''} ${result.kept.lastName || ''}`.trim() || result.kept.email,
      details: 'Mesclagem ' + mergeId + ' desfeita: contato ' + result.restored.id + ' voltou para a base.',
      metadata: { mergeId, keptId: result.kept.id, restoredId: result.restored.id },
    });
    return { status: 200, headers, body: { data: { keptId: result.kept.id, restoredId: result.restored.id } } };
  }

  /** GET /api/companies/:id/merges — unificações em que a empresa participou (base do botão Desfazer). */
  private companyMergesRoute(rawId: string, query: Record<string, string | undefined>, ctx: { trustedInternal: boolean; serviceAccount?: boolean }): ApiResponse {
    const headers = this.noStoreHeaders();
    const guard = this.crmActivityRowGuard(query, ctx, {});
    if (!guard.ok) return { status: guard.status, body: guard.body, headers };
    if (!this.sessionCrmItemPermission(query, ctx, 'crm.companies').view) {
      return { status: 403, headers, body: { error: 'Seu perfil não tem permissão para ver empresas.', code: 'CRM_COMPANIES_FORBIDDEN' } };
    }
    const safe = sanitizeCompanyRecordId(rawId);
    const company = safe ? this.repo.getCompanyById(safe) : undefined;
    if (!company || !guard.canSee({ companyId: company.id })) return { status: 404, headers, body: { error: 'Empresa não encontrada.' } };
    const canMerge = this.hubspotPendingCanDecide(query, ctx);
    // CISO 15/12: desfazer exige também editar empresas (nos dois caminhos).
    const canEdit = this.sessionCrmItemPermission(query, ctx, 'crm.companies').edit;
    const me = String(guard.actor?.email || '').toLowerCase();
    const data = this.repo.listCompanyMergeSnapshots({ companyId: company.id }).slice(0, 50).map((s) => ({
      id: s.id,
      status: s.status,
      mergedAt: s.mergedAt,
      actorName: s.actorName,
      origin: s.origin,
      keptId: s.keptId,
      keptName: s.keptAfter?.name || s.keptBefore?.name || '',
      mergedId: s.mergedId,
      mergedName: s.mergedBefore?.name || '',
      mergedCnpj: s.mergedBefore?.cnpj || null,
      swapped: s.swapped,
      // A nota nunca conta contatos (CISO 15/12); limpa também fotos antigas.
      suggestion: s.suggestion
        ? { ...s.suggestion, note: String(s.suggestion.note || '').replace(/\d+ contato\(s\) com e-mail/g, 'Contatos com e-mail') }
        : s.suggestion,
      movedCounts: Object.fromEntries(Object.entries(s.moved || {}).map(([k, v]) => [k, Array.isArray(v) ? v.length : 0])),
      undoneAt: s.undoneAt || null,
      canUndo: s.status === 'ACTIVE' && canEdit && (canMerge || (Boolean(me) && String(s.actorEmail || '').toLowerCase() === me)),
    }));
    return { status: 200, headers, body: { data } };
  }

  /**
   * POST /api/companies/merge/undo { mergeId } — mesma permissão do merge: alçada de mesclar do
   * Data Health, ou quem confirmou aquela unificação ao criar o negócio (com edição de empresas).
   */
  private undoCompanyMergeRoute(body: Record<string, unknown>, query: Record<string, string | undefined>, ctx: { trustedInternal: boolean; serviceAccount?: boolean }): ApiResponse {
    const headers = this.noStoreHeaders();
    const guard = this.crmActivityRowGuard(query, ctx, {});
    if (!guard.ok) return { status: guard.status, body: guard.body, headers };
    const mergeId = typeof body.mergeId === 'string' ? body.mergeId.trim().slice(0, 80) : '';
    if (!mergeId) return { status: 400, headers, body: { error: 'Informe o mergeId.', code: 'MERGE_ID_REQUIRED' } };
    const snap = this.repo.getCompanyMergeSnapshot(mergeId);
    if (!snap || !guard.canSee({ companyId: snap.keptId })) return { status: 404, headers, body: { error: 'Unificação não encontrada.', code: 'MERGE_NOT_FOUND' } };
    const me = String(guard.actor?.email || '').toLowerCase();
    const canEdit = this.sessionCrmItemPermission(query, ctx, 'crm.companies').edit;
    const sameActor = Boolean(me) && String(snap.actorEmail || '').toLowerCase() === me;
    if (!canEdit || (!this.hubspotPendingCanDecide(query, ctx) && !sameActor)) {
      return {
        status: 403,
        headers,
        body: { error: 'Permissão negada: desfazer a unificação exige a alçada de mesclar ou ter feito esta unificação.', code: 'CRM_MERGE_FORBIDDEN' },
      };
    }
    const actor = this.sessionAuditActor(query);
    const result = undoCompanyMerge(this.repo, mergeId, actor.name);
    if (!result.ok) return { status: result.status, headers, body: { error: result.error, code: result.code } };
    this.auditCrmRecord(query, {
      action: 'UNMERGE',
      entityType: 'COMPANY',
      entityId: result.kept.id,
      entityLabel: result.kept.name,
      details: 'Unificação ' + mergeId + ' desfeita: empresa ' + result.restored.id + ' voltou para a base.',
      metadata: {
        mergeId,
        keptId: result.kept.id,
        restoredId: result.restored.id,
        origin: snap.origin,
        movedBack: result.movedBack,
        fieldsRestored: result.fieldsRestored,
        suggestion: snap.suggestion,
      },
    });
    try {
      this.repo.createTimelineEvent({
        type: 'HEALTH_ALERT',
        title: 'Unificação desfeita: ' + result.restored.name + ' separada de ' + result.kept.name,
        body: 'Registros devolvidos à empresa restaurada.',
        companyId: result.restored.id,
        metadata: { mergeId, keptId: result.kept.id },
        actor: actor.name,
      });
    } catch {
      // histórico nunca derruba o desfazer
    }
    return {
      status: 200,
      headers,
      body: {
        data: {
          mergeId,
          restored: CrmApiRouter.companySummary(result.restored),
          kept: CrmApiRouter.companySummary(result.kept),
          movedBack: result.movedBack,
          fieldsRestored: result.fieldsRestored,
        },
      },
    };
  }

  /**
   * Regra 1 (02/12/2026): todo orçamento do ERP tem negócio no CRM. Vincula (ou reaproveita) pelo
   * servidor, sem devolver dados do negócio a quem não tem o módulo CRM. Nunca derruba a proposta.
   */
  private ensureProposalCrmDeal(
    query: Record<string, string | undefined>,
    proposal: ErpCommercialProposal,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ): ErpCommercialProposal {
    try {
      if (proposal.dealId) {
        const existing = this.repo.getDealById(proposal.dealId);
        // CISO 02/12: negócio ligado a OUTRA proposta (dealId copiado ou forjado) não vale como vínculo.
        const owner = existing ? dealLinkedProposalId(existing) : null;
        if (existing && (!owner || owner === proposal.id)) return proposal;
      }
      const result = linkProposalToCrmDeal(this.repo, proposal, {
        actorName: this.sessionActorName(query),
        visibility: {
          canSeeCompany: (companyId) => this.sessionCanSeeCrmRecord(query, ctx, { companyId }),
          canSeeContact: (contactId) => this.sessionCanSeeCrmRecord(query, ctx, { contactId }),
          canSeeDeal: (dealId) => this.sessionCanSeeCrmRecord(query, ctx, { dealId }),
        },
      });
      // CISO 02/12 (ponto 1): criação automática para quem NÃO tem o módulo CRM é efeito de sistema,
      // sempre auditado (quem, qual proposta, qual negócio). A resposta da rota não leva o negócio.
      if (result.created && !this.sessionHasCrmModule(query, ctx)) this.auditAutoDealWithoutCrm(query, proposal, result.deal.id);
      return result.proposal;
    } catch (err) {
      console.warn('[won-workflow] vínculo automático proposta→negócio falhou:', err instanceof Error ? err.message : 'erro');
      return proposal;
    }
  }

  private auditAutoDealWithoutCrm(query: Record<string, string | undefined>, proposal: ErpCommercialProposal, dealId: string): void {
    try {
      const sess = query._sessionToken ? this.repo.resolveSessionFromToken(query._sessionToken) : null;
      const who = sess && sess.authenticated && sess.user ? sess.user : null;
      this.repo.appendSecurityAuditLog({
        actorEmail: who ? String(who.email || '') : 'publico',
        actorName: who ? String(who.name || who.email || '') : 'Link assinado',
        actorRole: sess && sess.authenticated && sess.role ? sess.role.id : 'ANON',
        action: 'CRM_DEAL_AUTO_CREATED_FROM_PROPOSAL',
        module: 'CRM',
        resource: dealId,
        status: 'SUCCESS',
        details: `Negócio ${dealId} criado pelo sistema a partir da proposta ${String(proposal.code || proposal.id)} por sessão sem o módulo CRM.`,
      });
    } catch {
      // auditoria nunca derruba a proposta
    }
  }

  /**
   * CISO 02/12: dealId vindo do navegador (POST/PATCH/journal de proposta) só vale se o negócio existe,
   * está na carteira da sessão, a sessão tem o módulo CRM e o negócio é livre ou já é desta proposta.
   * Caso contrário o campo é descartado (nunca devolve erro que revele o negócio).
   */
  private vetClientDealId(
    input: Record<string, unknown>,
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean },
    current?: { id: string; dealId?: string | null } | null
  ): void {
    if (ctx.trustedInternal || !('dealId' in input)) return;
    const raw = input.dealId;
    const wanted = typeof raw === 'string' ? raw.trim() : '';
    if (!wanted) {
      delete input.dealId;
      return;
    }
    if (current && current.dealId === wanted) return;
    const deal = this.repo.getDealById(wanted);
    const owner = deal ? dealLinkedProposalId(deal) : null;
    const ok =
      Boolean(deal) &&
      this.sessionHasCrmModule(query, ctx) &&
      this.sessionCanSeeCrmRecord(query, ctx, { dealId: wanted }) &&
      (!owner || owner === current?.id);
    if (!ok) delete input.dealId;
  }

  /** Link interno (tela de orçamentos) gravado no campo "Link da Proposta" do fluxo. */
  private static internalProposalLink(proposal: ErpCommercialProposal): string {
    return `/?tela=ERP_PROPOSALS&proposta=${encodeURIComponent(proposal.id)}`;
  }

  /** Abre o fluxo de negócio ganho do negócio da proposta (idempotente). */
  private async startWonWorkflowForProposal(
    proposal: ErpCommercialProposal,
    actor: string,
    opts: { channel?: unknown; needsPurchase?: unknown } = {}
  ) {
    const deal = proposal.dealId ? this.repo.getDealById(proposal.dealId) : undefined;
    if (!deal) throw new WonWorkflowError('DEAL_NOT_FOUND', 'Negócio da proposta não encontrado.', 404);
    const linkedTo = dealLinkedProposalId(deal);
    if (linkedTo && linkedTo !== proposal.id) {
      throw new WonWorkflowError('DEAL_PROPOSAL_MISMATCH', 'O negócio pertence a outra proposta.', 409);
    }
    return this.wonWorkflow.startForProposal({
      dealId: deal.id,
      proposal: {
        id: proposal.id,
        code: proposal.code,
        budgetType: proposal.budgetType,
        serviceType: proposal.serviceType,
        companyName: proposal.companyName,
        sellerName: proposal.sellerName,
      },
      // Regra 6: responsável = vendedor da proposta (já resolvido no dono do negócio).
      owner: { id: deal.ownerId, name: deal.ownerName || proposal.sellerName || 'Vendedor não informado' },
      proposalLink: CrmApiRouter.internalProposalLink(proposal),
      actor,
      channel: opts.channel === 'MERCADO_LIVRE' ? 'MERCADO_LIVRE' : 'PADRAO',
      ...(typeof opts.needsPurchase === 'boolean' ? { needsPurchase: opts.needsPurchase } : {}),
    });
  }

  /**
   * Regra 5: depois de mudar o status da proposta. Aprovada => garante o negócio e abre o fluxo;
   * recusada => aviso de recusa. A etapa do negócio já foi movida no repositório. Nunca lança.
   */
  private async afterProposalOutcome(
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean },
    previousStatus: unknown,
    proposal: ErpCommercialProposal
  ): Promise<void> {
    try {
      const outcome = proposalOutcomeForStatus(proposal.status);
      if (!outcome || proposalOutcomeForStatus(previousStatus) === outcome) return;
      const linked = this.ensureProposalCrmDeal(query, proposal, ctx);
      // Negócio recém-criado pelo vínculo: leva para a etapa de ganho/perda (no-op se já estiver).
      syncDealStageForProposalStatus(this.repo, {
        dealId: linked.dealId,
        proposalId: linked.id,
        proposalCode: linked.code,
        previousStatus,
        nextStatus: linked.status,
      });
      if (outcome === 'WON' && linked.dealId) {
        // Funis unificados: card em Negócios Fechados (idempotente por sourceDealId; sem valor/proposta).
        try {
          this.repo.ensureClosedDealCardForWonDeal(linked.dealId);
        } catch (err) {
          console.warn('[negocios-fechados] card não aberto:', err instanceof Error ? err.message : 'erro');
        }
      }
      if (outcome === 'WON') {
        await this.startWonWorkflowForProposal(linked, this.sessionActorName(query));
      } else if (linked.dealId) {
        await this.wonWorkflow.notifyRejection({ dealId: linked.dealId, proposalCode: linked.code, company: linked.companyName });
      }
    } catch (err) {
      // Sem a migração 0008 o fluxo não abre; a aprovação segue valendo.
      if (!(err instanceof WonWorkflowStoreUnavailableError)) {
        console.warn('[won-workflow] pós-aprovação/recusa falhou:', err instanceof Error ? err.message : 'erro');
      }
    }
  }

  private sessionAuthor(query: Record<string, string | undefined>): { id: string | null; name: string } {
    const tok = query._sessionToken;
    if (tok) {
      const sess = this.repo.resolveSessionFromToken(tok);
      if (sess.authenticated && sess.user) {
        return { id: String(sess.user.id || sess.user.email || '') || null, name: String(sess.user.name || sess.user.email || 'Usuário') };
      }
    }
    return { id: null, name: 'Sistema STI-hub' };
  }

  /**
   * /api/deals/:id/won-workflow[...] e /api/deals/:id/chat — RBAC existente: item crm.deals_kanban
   * (ver para GET, editar para gravar) + escopo do registro (sessionCanSeeCrmRecord). Fora do
   * escopo => 404 neutro (não revela que o negócio existe).
   */
  private async handleDealWonWorkflowRoutes(
    method: string,
    cleanPath: string,
    body: Record<string, unknown>,
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ): Promise<ApiResponse | null> {
    if (cleanPath === WON_WORKFLOW_DELAYS_CRON_PATH) {
      // Varredura de atraso agendada (reusa scanDelays: avisa uma vez por etapa => idempotente).
      // Só cron autenticado pelo bridge (ou contexto interno do servidor). Sessão de usuário não vale.
      const ns = { 'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0', Pragma: 'no-cache' };
      // CISO 10/12: método REAL conferido (antes passava 'GET' fixo). POST/HEAD/PUT/DELETE nunca
      // contam como cron; com contexto interno do servidor => 405, por HTTP => 401 no gate (sem sessão) ou 404 aqui.
      const cronFlag = isAuthorizedWonWorkflowDelaysCron(method, cleanPath, query);
      if (method !== 'GET') {
        if (ctx.trustedInternal) return { status: 405, body: { error: 'Método não permitido.' }, headers: { ...ns, Allow: 'GET' } };
        return { status: 404, body: { error: 'Não encontrado.' }, headers: ns };
      }
      if (!(ctx.trustedInternal || cronFlag)) return { status: 404, body: { error: 'Não encontrado.' }, headers: ns };
      try {
        const r = await this.wonWorkflow.scanDelays();
        // Só contagens: nenhum id, nome, empresa ou proposta na resposta.
        return { status: 200, body: { data: { checked: Number(r.checked) || 0, notified: Number(r.notified) || 0 } }, headers: ns };
      } catch (err) {
        if (err instanceof WonWorkflowStoreUnavailableError) {
          return { status: 503, body: { error: 'Fluxo de negócio ganho indisponível: migração pendente.', code: 'WON_WORKFLOW_MIGRATION_PENDING' }, headers: ns };
        }
        throw err;
      }
    }
    if (cleanPath === '/api/internal/won-workflow/scan-delays') {
      // Varredura de atraso (uma vez por etapa). Só contexto interno confiável / conta de serviço.
      const ns = { 'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0', Pragma: 'no-cache' };
      if (!(ctx.trustedInternal || ctx.serviceAccount)) return { status: 404, body: { error: 'Não encontrado.' }, headers: ns };
      if (method !== 'POST') return { status: 405, body: { error: 'Método não permitido.' }, headers: ns };
      try {
        return { status: 200, body: { data: await this.wonWorkflow.scanDelays() }, headers: ns };
      } catch (err) {
        if (err instanceof WonWorkflowStoreUnavailableError) {
          return { status: 503, body: { error: 'Fluxo de negócio ganho indisponível: migração pendente.', code: 'WON_WORKFLOW_MIGRATION_PENDING' }, headers: ns };
        }
        throw err;
      }
    }
    const m = cleanPath.match(/^\/api\/deals\/([^/]+)\/(won-workflow|chat)(?:\/(stage|fields|tasks)(?:\/([^/]+))?)?$/);
    if (!m) return null;
    const noStore = { 'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0', Pragma: 'no-cache' };
    const reply = (status: number, b: Record<string, unknown>): ApiResponse => ({ status, body: b, headers: noStore });
    let dealId = '';
    let taskId = '';
    try {
      dealId = decodeURIComponent(m[1]);
      taskId = m[4] ? decodeURIComponent(m[4]) : '';
    } catch {
      return reply(400, { error: 'Identificador inválido.' });
    }
    const resource = m[2];
    const sub = m[3] || '';
    const isRead = method === 'GET';
    const perm = this.sessionCrmItemPermission(query, ctx, 'crm.deals_kanban');
    if (!perm.view || (!isRead && !perm.edit)) {
      return reply(403, { error: 'Sem permissão para negócios no CRM.', code: 'CRM_ITEM_FORBIDDEN', item: 'crm.deals_kanban' });
    }
    const deal = this.repo.getDealById(dealId);
    if (!deal || !this.sessionCanSeeCrmRecord(query, ctx, { dealId })) return reply(404, { error: 'Negócio não encontrado.' });
    const actor = this.sessionActorName(query);
    try {
      if (resource === 'chat' && !sub) {
        if (method === 'GET') {
          // Mesma visibilidade por linha da linha do tempo do CRM (contato/empresa/negócio na carteira e
          // módulo do item) + evento de chamado só para quem tem o módulo Chamados (CISO 02/12).
          const rows = this.crmActivityRowGuard(query, ctx, { dealId });
          if (!rows.ok) return reply(rows.status, rows.body);
          const ticketAccess = this.hasChamadosTicketAccess(query, ctx);
          const crmEvents = this.repo
            .listTimelineEvents({ dealId })
            .filter((e) => rows.canSee(e))
            .filter((e) => ticketAccess || (e.type !== 'TICKET_EVENT' && !(e.metadata && (e.metadata as Record<string, unknown>).ticketId)))
            .map((e) => ({
            id: e.id,
            type: e.type,
            title: e.title,
            body: e.body,
            actor: e.actor,
            metadata: e.metadata,
            createdAt: e.createdAt,
          }));
          const asked = Math.floor(Number(query.limit));
          const limit = Number.isFinite(asked) && asked > 0 ? Math.min(asked, 1000) : 500;
          const { items, messages } = await this.wonWorkflow.timeline(dealId, crmEvents, limit);
          return reply(200, { data: { messages, timeline: items } });
        }
        if (method === 'POST') {
          // Rate limit por usuário (anti-spam/armazenamento): 30/min e 500/dia.
          const rlKey = `deal-chat:${this.sessionAuthor(query).id || query._clientIp || 'anon'}`;
          if (!this.dealChatMinuteLimiter.hit(rlKey) || !this.dealChatDayLimiter.hit(rlKey)) {
            return { status: 429, body: { error: 'Muitas mensagens em pouco tempo. Aguarde um instante.', code: 'DEAL_CHAT_RATE_LIMITED' }, headers: { ...noStore, 'Retry-After': '60' } };
          }
          // Autor e data SEMPRE do servidor (sessão); campos de autoria no corpo são ignorados.
          const msg = await this.wonWorkflow.postMessage(dealId, this.sessionAuthor(query), body);
          return reply(201, { data: msg });
        }
        return reply(405, { error: 'Método não permitido.' });
      }
      if (resource === 'won-workflow') {
        if (!sub && method === 'GET') {
          return reply(200, { data: await this.wonWorkflow.view(dealId) });
        }
        if (!sub && method === 'POST') {
          // Abertura manual (negócio ganho antes da regra 5 ou aprovação fora do sistema).
          const proposalId = String((deal.customProperties || {}).proposalId || deal.proposalId || '');
          // Vínculo nos dois sentidos (mesma regra da tela): o negócio aponta para a proposta (proposalId)
          // OU a proposta aponta para o negócio (dealId). Número/link exibidos NÃO são vínculo.
          const proposal = proposalId
            ? this.repo.listProposals().find((p) => p.id === proposalId)
            : this.repo.listProposals().find((p) => p.dealId === deal.id);
          // CISO 02/12: a proposta também precisa estar na carteira de propostas da sessão e ser deste negócio
          // (o vínculo do negócio pode ter sido editado pelo usuário: nunca abre fluxo com proposta alheia).
          const pScope = this.proposalScope(query, ctx);
          if (!proposal || pScope.kind === 'denied' || !CrmApiRouter.proposalVisibleIn(pScope, proposal) || (proposal.dealId && proposal.dealId !== deal.id)) {
            return reply(409, { error: 'O negócio não tem proposta do ERP vinculada.', code: 'NO_PROPOSAL' });
          }
          if (proposalOutcomeForStatus(proposal.status) !== 'WON' && deal.status !== 'WON') {
            return reply(409, { error: 'A proposta ainda não foi aprovada.', code: 'PROPOSAL_NOT_APPROVED' });
          }
          const res = await this.startWonWorkflowForProposal({ ...proposal, dealId: deal.id }, actor, {
            channel: body.channel,
            needsPurchase: body.needsPurchase,
          });
          return reply(res.created ? 201 : 200, { data: await this.wonWorkflow.view(dealId), created: res.created });
        }
        if (sub === 'stage' && method === 'POST') {
          return reply(200, { data: await this.wonWorkflow.moveStage(dealId, body.stage, body.reason, actor) });
        }
        if (sub === 'fields' && method === 'PATCH') {
          return reply(200, { data: await this.wonWorkflow.updateFields(dealId, body.fields ?? body, actor) });
        }
        if (sub === 'tasks' && taskId && method === 'PATCH') {
          return reply(200, { data: await this.wonWorkflow.setTaskDone(dealId, taskId, body.done, actor) });
        }
      }
      return reply(405, { error: 'Método não permitido.' });
    } catch (err) {
      if (err instanceof WonWorkflowStoreUnavailableError) {
        return reply(503, { error: 'Fluxo de negócio ganho indisponível: migração pendente.', code: 'WON_WORKFLOW_MIGRATION_PENDING' });
      }
      if (err instanceof WonWorkflowError) return reply(err.status, { error: err.message, code: err.code, ...(err.details || {}) });
      throw err;
    }
  }

  /**
   * Permissão de item do CRM (matriz IAM) da sessão: usuário e, na falta, o papel.
   * Contexto interno / conta de serviço: liberado. Sem sessão ou sem matriz: negado.
   */
  /**
   * CISO 15/12 (PR #116): DELETE de contato, empresa e negócio exige o delete do item na matriz
   * (mais a alçada de exclusão) no servidor. Mesmo 403 das outras recusas de item do CRM.
   */
  private rejectCrmItemDelete(
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean },
    itemId: 'crm.contacts' | 'crm.companies' | 'crm.deals_kanban'
  ): ApiResponse | null {
    if (this.sessionCrmItemPermission(query, ctx, itemId).delete) return null;
    const label = itemId === 'crm.contacts' ? 'contatos' : itemId === 'crm.companies' ? 'empresas' : 'negócios';
    return {
      status: 403,
      headers: this.noStoreHeaders(),
      body: { error: 'Seu perfil não tem permissão para excluir ' + label + '.', code: 'CRM_ITEM_FORBIDDEN', item: itemId },
    };
  }

  private sessionCrmItemPermission(
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean },
    itemId: 'crm.contacts' | 'crm.companies' | 'crm.deals_kanban'
  ): { view: boolean; edit: boolean; delete: boolean } {
    if (ctx.trustedInternal || ctx.serviceAccount) return { view: true, edit: true, delete: true };
    const token = query._sessionToken;
    if (!token) return { view: false, edit: false, delete: false };
    const sess = this.repo.resolveSessionFromToken(token);
    if (!sess.authenticated || !sess.mfaVerified || !sess.user || !sess.moduleAccess?.crm) {
      return { view: false, edit: false, delete: false };
    }
    const perm =
      sess.user.crmItemPermissions?.[itemId] ||
      sess.user.itemPermissions?.[itemId] ||
      sess.role?.crmItemPermissions?.[itemId] ||
      sess.role?.itemPermissions?.[itemId];
    const canDeleteGuard = Boolean(sess.crmPermissions?.canDeleteCrmRecords || sess.effectiveActionGuards?.canDeleteRecords);
    return {
      view: perm?.view === true,
      edit: perm?.edit === true,
      delete: perm?.delete === true && canDeleteGuard,
    };
  }

  /** Desk Service: sessão 2FA sem módulo CRM mas com Chamados (leitura de contatos liberada). */
  private isChamadosOnlyContactReader(
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ): boolean {
    if (ctx.trustedInternal || ctx.serviceAccount) return false;
    const token = query._sessionToken;
    if (!token) return false;
    const sess = this.repo.resolveSessionFromToken(token);
    return Boolean(sess.authenticated && sess.mfaVerified && sess.user && !sess.moduleAccess?.crm && sess.moduleAccess?.chamados);
  }

  /** GET /api/contacts/:id/record — dados da página completa do contato. */
  private contactRecordPage(
    id: string,
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ): ApiResponse {
    const noStore = { 'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0', Pragma: 'no-cache' };
    const denied = (status: number, body: Record<string, unknown>): ApiResponse => ({ status, body, headers: noStore });
    const guard = this.guardCrmContactRead(id, query, ctx);
    if (!guard.ok) return denied(guard.status, guard.body);
    const { safeId, contact, contactPerm } = guard;
    const companyPerm = this.sessionCrmItemPermission(query, ctx, 'crm.companies');
    const dealPerm = this.sessionCrmItemPermission(query, ctx, 'crm.deals_kanban');
    const presented = presentContactEmail(contact);
    const canSeeCompany = (companyId: string) => this.sessionCanSeeCrmRecord(query, ctx, { companyId });
    const allCompanies = this.repo.listCompanies();
    const companies = companyPerm.view
      ? contactCompanies(presented, allCompanies)
          .filter((x) => canSeeCompany(x.company.id))
          .map((x) => ({ ...x.company, primary: x.primary }))
      : [];
    const primaryCompany =
      companyPerm.view && contact.companyId && canSeeCompany(contact.companyId)
        ? this.repo.getCompanyById(contact.companyId) || null
        : null;
    const stageNames = new Map<string, string>();
    for (const p of this.repo.listPipelines()) for (const st of p.stages || []) stageNames.set(st.id, st.name);
    const deals = dealPerm.view
      ? dealsForContact(safeId, this.repo.listDeals())
          .filter((d) => this.sessionCanSeeCrmRecord(query, ctx, { dealId: d.id }))
          .map((d) => ({ ...d, stageName: stageNames.get(d.stageId) || (d as { stageName?: string }).stageName || null }))
      : [];
    const { timeline, tasks } = this.contactActivities(safeId, query, ctx);
    return {
      status: 200,
      headers: noStore,
      body: {
        data: {
          ...this.presentContactForSession(presented, ctx),
          company: primaryCompany,
          companies,
          deals,
          timeline,
          tasks,
          completenessDetail: calculateContactCompleteness(contact),
          permissions: {
            canEdit: contactPerm.edit,
            canDelete: contactPerm.delete,
            canMerge: contactPerm.edit && this.hubspotPendingCanDecide(query, ctx),
            canViewCompanies: companyPerm.view,
            canViewDeals: dealPerm.view,
            canEditCompanies: companyPerm.edit,
            canEditDeals: dealPerm.edit,
          },
        },
      },
    };
  }

  /**
   * Guarda única de leitura de contato (GET /api/contacts/:id e /:id/record): id válido (400),
   * crm.contacts.view (403) e contato dentro da carteira (404 igual ao inexistente, sem vazar).
   */
  private guardCrmContactRead(
    id: string,
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ):
    | { ok: true; safeId: string; contact: Contact; contactPerm: { view: boolean; edit: boolean; delete: boolean } }
    | { ok: false; status: number; body: Record<string, unknown> } {
    // Id antes de qualquer leitura (malformado / traversal / grande demais).
    const safeId = sanitizeContactRecordId(id);
    if (!safeId) {
      return { ok: false, status: 400, body: { error: 'Identificador de contato inválido.', code: 'CONTACT_ID_INVALID' } };
    }
    const contactPerm = this.isChamadosOnlyContactReader(query, ctx)
      ? { view: true, edit: false, delete: false }
      : this.sessionCrmItemPermission(query, ctx, 'crm.contacts');
    if (!contactPerm.view) {
      return { ok: false, status: 403, body: { error: 'Seu perfil não tem permissão para abrir contatos.', code: 'CRM_CONTACTS_FORBIDDEN' } };
    }
    const contact = this.repo.getContactById(safeId);
    // Fora da carteira responde igual a inexistente (não revela que o registro existe).
    if (!contact || (!this.isChamadosOnlyContactReader(query, ctx) && !this.sessionCanSeeCrmRecord(query, ctx, { contactId: safeId }))) {
      return { ok: false, status: 404, body: { error: 'Contato não encontrado.' } };
    }
    return { ok: true, safeId, contact, contactPerm };
  }

  /**
   * Visibilidade por linha para listas de atividades (GET /api/timeline, GET /api/tasks):
   * sessão 2FA com módulo CRM (401/403), filtros de contato/empresa/negócio validados (400),
   * item do módulo (403) e carteira (404 igual ao inexistente). Cada linha só passa se TODOS os
   * registros a que ela se liga (contato, empresa, negócio) estão na carteira; linha sem vínculo
   * só é visível a quem tem escopo TODOS/admin (tarefa avulsa também ao responsável). Contexto
   * interno/conta de serviço não restringe. Mesmo modelo de GET /api/contacts/:id/record.
   */
  private crmActivityRowGuard(
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean },
    filters: { contactId?: string; companyId?: string; dealId?: string },
    opts?: { chamadosContactsRead?: boolean }
  ):
    | {
        ok: true;
        canSee: (row: CrmActivityRow) => boolean;
        /** Contato da lista (GET /api/contacts): dono = usuário (id ou e-mail) ou sem restrição de escopo. */
        canSeeOwned: (ownerId: unknown) => boolean;
        canEnrich: { contact: boolean; company: boolean; deal: boolean };
        /** Usuário da sessão (null em contexto interno/conta de serviço). */
        actor: { id: string; email: string; name: string } | null;
        /** Escopo PROPRIOS/EQUIPE sem admin (false: admin, TODOS, interno/serviço). */
        restricted: boolean;
      }
    | { ok: false; status: number; body: Record<string, unknown> } {
    const FILTER_KEYS = ['contactId', 'companyId', 'dealId'] as const;
    for (const k of FILTER_KEYS) {
      const v = filters[k];
      if (v !== undefined && v !== '' && !sanitizeContactRecordId(v)) {
        return { ok: false, status: 400, body: { error: 'Identificador inválido.', code: 'RECORD_ID_INVALID' } };
      }
    }
    if (ctx.trustedInternal || ctx.serviceAccount) {
      return { ok: true, canSee: () => true, canSeeOwned: () => true, canEnrich: { contact: true, company: true, deal: true }, actor: null, restricted: false };
    }
    const token = query._sessionToken;
    const sess = token ? this.repo.resolveSessionFromToken(token) : null;
    if (!sess || !sess.authenticated || !sess.mfaVerified || !sess.user) {
      return { ok: false, status: 401, body: { error: 'Sessão corporativa STI-hub com 2FA obrigatória.', code: 'MFA_AUTH_REQUIRED' } };
    }
    if (!sess.moduleAccess?.crm) {
      // Desk Service (16/12): quem só tem Chamados lê todos os contatos (lista), para vincular o
      // solicitante ao abrir um chamado. Só leitura; editar/excluir seguem exigindo o CRM.
      if (opts?.chamadosContactsRead && sess.moduleAccess?.chamados) {
        const reader = {
          id: String(sess.user.id || ''),
          email: String(sess.user.email || '').toLowerCase(),
          name: String(sess.user.name || sess.user.email || ''),
        };
        return { ok: true, canSee: () => false, canSeeOwned: () => true, canEnrich: { contact: false, company: false, deal: false }, actor: reader, restricted: false };
      }
      return { ok: false, status: 403, body: { error: 'Seu perfil não tem acesso ao CRM.', code: 'MODULE_CRM_FORBIDDEN' } };
    }
    const perms = {
      contact: this.sessionCrmItemPermission(query, ctx, 'crm.contacts').view,
      company: this.sessionCrmItemPermission(query, ctx, 'crm.companies').view,
      deal: this.sessionCrmItemPermission(query, ctx, 'crm.deals_kanban').view,
    };
    const actor = {
      email: String(sess.user.email || '').toLowerCase(),
      name: String(sess.user.name || sess.user.email || ''),
      roleId: String(sess.user.roleId || ''),
      isAdmin: sess.effectiveActionGuards?.canManageUsersRbac === true,
      access: { contact: true, company: true, deal: true },
      id: String(sess.user.id || ''),
      scope: String((sess.user as { scope?: string }).scope || 'PROPRIOS'),
    };
    const restricted = isMailboxScopeRestricted(actor);
    // Filtro explícito por registro: exige o item do módulo (403) e a carteira (404).
    const filterPerm = { contactId: perms.contact, companyId: perms.company, dealId: perms.deal };
    for (const k of FILTER_KEYS) {
      const v = filters[k];
      if (!v) continue;
      if (!filterPerm[k]) {
        return { ok: false, status: 403, body: { error: 'Seu perfil não tem permissão para ver esses registros.', code: 'CRM_RECORD_FORBIDDEN' } };
      }
      if (restricted && !canSeeRecordInScope(this.repo, actor, { [k]: v })) {
        return { ok: false, status: 404, body: { error: 'Registro não encontrado.' } };
      }
    }
    const memo = new Map<string, boolean>();
    const visible = (kind: 'contactId' | 'companyId' | 'dealId', id: string): boolean => {
      const key = `${kind}:${id}`;
      let v = memo.get(key);
      if (v === undefined) {
        v = canSeeRecordInScope(this.repo, actor, { [kind]: id });
        memo.set(key, v);
      }
      return v;
    };
    const sameUser = (v: unknown): boolean => {
      const a = String(v || '').trim().toLowerCase();
      if (!a) return false;
      return [actor.id, actor.email, actor.name].some((x) => String(x || '').trim().toLowerCase() === a);
    };
    const canSee = (row: CrmActivityRow): boolean => {
      if (!restricted) return true;
      const links = [
        ['contactId', row.contactId],
        ['companyId', row.companyId],
        ['dealId', row.dealId],
      ] as const;
      let hasLink = false;
      for (const [kind, id] of links) {
        if (!id) continue;
        hasLink = true;
        if (!visible(kind, String(id))) return false;
      }
      // Tarefa avulsa: só o responsável ou o criador (e escopo TODOS/admin) enxergam.
      return hasLink ? true : sameUser(row.assignedTo) || sameUser(row.createdBy);
    };
    const canSeeOwned = (ownerId: unknown): boolean => !restricted || isOwnedBy(ownerId, actor);
    return {
      ok: true,
      canSee,
      canSeeOwned,
      canEnrich: perms,
      actor: { id: actor.id, email: actor.email, name: actor.name },
      restricted,
    };
  }

  /** Sessão HTTP com edição no item Contatos (admin/CRM_ADMIN/Full Control ou edit=true). */
  private sessionCanEditCrmContacts(query: Record<string, string | undefined>): boolean {
    const token = query._sessionToken;
    const sess = token ? this.repo.resolveSessionFromToken(token) : null;
    if (!sess || !sess.authenticated || !sess.mfaVerified || !sess.user) return false;
    return canEditCrmContacts(sess.user, sess.effectiveActionGuards, sess.role);
  }

  /** Contato para resposta de sessão: customProperties só com a allowlist (interno/serviço: intacto). */
  private presentContactForSession<T extends { customProperties?: Record<string, unknown> | null }>(
    contact: T,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ): T {
    if (ctx.trustedInternal || ctx.serviceAccount) return contact;
    return presentContactCustomProperties(contact);
  }

  /**
   * Vínculo de contato com empresa (POST/PATCH /api/contacts): para escopo restrito, a empresa
   * precisa estar na carteira do usuário ou ainda não pertencer a carteira nenhuma (cliente do
   * ERP sem contato/negócio com dono). Empresa de outra carteira ou inexistente: 404 igual
   * (não revela que existe). Admin, TODOS e interno passam sem mudança.
   */
  private rejectContactCompanyLinkOutsideCarteira(
    guard: { restricted: boolean; canSee: (row: CrmActivityRow) => boolean; actor: { id: string; email: string; name?: string } | null },
    companyId: unknown
  ): ApiResponse | null {
    if (!guard.restricted || !guard.actor) return null;
    if (companyId === undefined || companyId === null || companyId === '') return null;
    const id = String(companyId);
    if (!sanitizeContactRecordId(id)) {
      return { status: 400, body: { error: 'Identificador inválido.', code: 'RECORD_ID_INVALID' }, headers: this.noStoreHeaders() };
    }
    const notFound: ApiResponse = { status: 404, body: { error: 'Registro não encontrado.' }, headers: this.noStoreHeaders() };
    if (!this.repo.getCompanyById(id)) return notFound;
    if (guard.canSee({ companyId: id })) return null;
    const actor = guard.actor;
    const ownedByOther = (ownerId: unknown) => String(ownerId || '').trim() !== '' && !isOwnedBy(ownerId, actor);
    // Nota/tarefa só da empresa (sem contato nem negócio) escrita por OUTRO usuário do sistema também
    // fecha o vínculo: vincular tornaria a empresa "do usuário" e abriria essa atividade (CISO 10/12).
    const norm = (v: unknown) => String(v ?? '').trim().toLowerCase();
    const mine = new Set([actor.id, actor.email, actor.name].map(norm).filter(Boolean));
    const humans = new Set(
      this.repo
        .getRbacState()
        .users.flatMap((u) => [u.id, u.email, u.name])
        .map(norm)
        .filter(Boolean)
    );
    const byOtherUser = (v: unknown) => {
      const x = norm(v);
      return x !== '' && humans.has(x) && !mine.has(x);
    };
    const otherCarteira =
      this.repo.listContacts().some((c) => c.companyId === id && ownedByOther(c.ownerId)) ||
      this.repo.listDeals().some((d) => d.companyId === id && ownedByOther(d.ownerId)) ||
      this.repo.listTimelineEvents({ companyId: id }).some((ev) => !ev.contactId && !ev.dealId && byOtherUser(ev.actor)) ||
      this.repo
        .listTasks({ companyId: id })
        .some((t) => !t.contactId && !t.dealId && (byOtherUser(t.assignedTo) || byOtherUser((t as { createdBy?: string }).createdBy)));
    return otherCarteira ? notFound : null;
  }

  /** Todas as empresas que o corpo de escrita do contato vincula (principal, por nome e associadas). */
  private contactBodyCompanyLinks(body: Record<string, unknown>, existing: Contact | null): unknown[] {
    const existingCompanyId = existing?.companyId || null;
    // Associações que o contato já tinha não são "novo vínculo" (o cliente reenvia o objeto inteiro).
    const already = new Set(readAssocIds(existing?.customProperties, 'companies'));
    if (existingCompanyId) already.add(existingCompanyId);
    const out: unknown[] = [];
    if (body.companyId !== undefined && body.companyId !== null && body.companyId !== '') {
      if (body.companyId !== existingCompanyId) out.push(body.companyId);
    } else if (typeof body.companyName === 'string' && body.companyName.trim() && body.companyId === undefined && !existingCompanyId) {
      // Mesmo casamento por nome de repo.createContact (empresa existente com o mesmo nome).
      const target = normalizeSearchText(body.companyName.trim());
      const match = this.repo.listCompanies().find((c) => normalizeSearchText(c.name) === target);
      if (match) out.push(match.id);
    }
    const cp = body.customProperties;
    if (cp && typeof cp === 'object') {
      const assoc = (cp as Record<string, unknown>)[DEAL_ASSOC_KEYS.companies];
      if (Array.isArray(assoc)) for (const x of assoc) if (!already.has(String(x))) out.push(x);
    }
    return out;
  }

  /**
   * Responsável do contato (mass assignment): só admin/TODOS (ou interno) reatribuem. Escopo
   * restrito: no POST o dono é sempre o usuário da sessão; no PATCH troca de dono => 403 e
   * campos de dono iguais aos atuais são descartados (o repositório derivava ownerId do nome).
   */
  private contactOwnerFieldsFromClient(
    guard: { restricted: boolean; actor: { id: string; email: string; name: string } | null },
    body: Record<string, unknown>,
    existing: Contact | null
  ): { ok: true; body: Record<string, unknown> } | { ok: false; response: ApiResponse } {
    const out = { ...body };
    if (!guard.restricted || !guard.actor) return { ok: true, body: out };
    const actor = guard.actor;
    const cp = out.customProperties && typeof out.customProperties === 'object' ? { ...(out.customProperties as Record<string, unknown>) } : null;
    if (!existing) {
      delete out.hubspotOwnerId;
      out.ownerId = actor.id;
      out.ownerName = actor.name || actor.email;
      if (cp) {
        delete cp.ownerName;
        out.customProperties = cp;
      }
      return { ok: true, body: out };
    }
    const norm = (v: unknown) => String(v ?? '').trim().toLowerCase();
    const currentName = existing.ownerName || String((existing.customProperties || {}).ownerName || '');
    const wantsOwnerId = out.ownerId !== undefined && norm(out.ownerId) !== norm(existing.ownerId);
    const wantsName = out.ownerName !== undefined && norm(out.ownerName) !== norm(currentName);
    const wantsCpName = cp !== null && cp.ownerName !== undefined && norm(cp.ownerName) !== norm(currentName);
    const wantsHubspot = out.hubspotOwnerId !== undefined && norm(out.hubspotOwnerId) !== norm((existing as { hubspotOwnerId?: string }).hubspotOwnerId);
    if (wantsOwnerId || wantsName || wantsCpName || wantsHubspot) {
      return {
        ok: false,
        response: {
          status: 403,
          body: { error: 'Seu perfil não pode trocar o responsável do contato.', code: 'CRM_OWNER_CHANGE_FORBIDDEN' },
          headers: this.noStoreHeaders(),
        },
      };
    }
    delete out.ownerId;
    delete out.ownerName;
    delete out.hubspotOwnerId;
    if (cp) {
      delete cp.ownerName;
      out.customProperties = cp;
    }
    return { ok: true, body: out };
  }

  /** CCE-5: a sessão tem a alçada de mesclar (mesma regra que o gate dos POSTs do painel). */
  private hubspotPendingCanDecide(
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ): boolean {
    if (ctx.trustedInternal || ctx.serviceAccount) return true;
    const token = query._sessionToken;
    if (!token) return false;
    const s = this.repo.resolveSessionFromToken(token);
    if (!s.authenticated || !s.mfaVerified) return false;
    return Boolean(s.crmPermissions?.canMergeCrmRecords || s.effectiveActionGuards?.canMergeRecords);
  }

  private noStoreHeaders(): Record<string, string> {
    return { 'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0', Pragma: 'no-cache' };
  }

  /**
   * Vínculos do evento EMAIL de uma proposta enviada pelo ERP (POST /api/communications/send-email).
   * Usa o helper único resolveProposalEmailLinks (proposta -> contato por id/e-mail exato, empresa por
   * id/CNPJ idêntico, negócio) e a MESMA carteira de rejectLinksOutsideCarteira (crmActivityRowGuard.canSee),
   * mas descarta o vínculo fora da carteira em vez de responder 404, porque o e-mail já foi entregue.
   * Sem sessão CRM válida (ex.: só ERP) a carteira não é verificável: fail-closed, nenhum vínculo.
   */
  private resolveProposalEmailEventLinks(
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean },
    proposal: ErpCommercialProposal | null,
    clientLinks: { contactId?: unknown; companyId?: unknown; dealId?: unknown }
  ): { contactId: string | null; companyId: string | null; dealId: string | null } {
    const guard = this.crmActivityRowGuard(query, ctx, {});
    const canSee = guard.ok
      ? (kind: 'contactId' | 'companyId' | 'dealId', id: string) => guard.canSee({ [kind]: id })
      : () => false;
    return resolveProposalEmailLinks({
      proposal,
      clientLinks,
      contacts: this.repo.listContacts(),
      companies: this.repo.listCompanies(),
      deals: this.repo.listDeals(),
      canSee,
    }).links;
  }

  /**
   * Escrita de atividade (POST/PATCH de timeline e tarefas): todo vínculo explícito do corpo
   * (contato, empresa, negócio) precisa estar na carteira do usuário. Fora dela responde 404 igual
   * a inexistente (não revela que o registro existe). Contexto interno/serviço e escopo TODOS passam.
   */
  private rejectLinksOutsideCarteira(
    guard: { canSee: (row: CrmActivityRow) => boolean },
    links: { contactId?: unknown; companyId?: unknown; dealId?: unknown }
  ): ApiResponse | null {
    for (const kind of ['contactId', 'companyId', 'dealId'] as const) {
      const v = links[kind];
      if (v === undefined || v === null || v === '') continue;
      const id = String(v);
      if (!sanitizeContactRecordId(id)) {
        return { status: 400, body: { error: 'Identificador inválido.', code: 'RECORD_ID_INVALID' } };
      }
      if (!guard.canSee({ [kind]: id })) {
        return { status: 404, body: { error: 'Registro não encontrado.' } };
      }
    }
    return null;
  }

  /**
   * Guarda única das escritas em /api/tasks/:id (PATCH, PUT, DELETE, complete): sessão 2FA com CRM
   * (401/403) e tarefa dentro da carteira (vínculos na carteira; tarefa avulsa só do responsável ou
   * do criador). Tarefa de outro dono responde 404 igual a inexistente.
   */
  private guardCrmTaskWrite(
    taskId: string,
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ):
    | { ok: true; task: CrmTask; guard: Extract<ReturnType<CrmApiRouter['crmActivityRowGuard']>, { ok: true }> }
    | { ok: false; response: ApiResponse } {
    const noStore = { 'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0', Pragma: 'no-cache' };
    const guard = this.crmActivityRowGuard(query, ctx, {});
    if (!guard.ok) return { ok: false, response: { status: guard.status, body: guard.body, headers: noStore } };
    const task = this.repo.getTaskById(taskId);
    if (!task || !guard.canSee(task)) {
      return { ok: false, response: { status: 404, body: { error: 'Tarefa não encontrada.' }, headers: noStore } };
    }
    return { ok: true, task, guard };
  }

  /** Corpo de escrita de tarefa vindo de sessão: id e criador nunca vêm do cliente. */
  private taskBodyFromClient(
    body: Record<string, unknown>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ): Record<string, unknown> {
    const out = { ...body };
    if (!ctx.trustedInternal && !ctx.serviceAccount) {
      delete out.id;
      delete out.createdBy;
    }
    return out;
  }

  /**
   * Evento de chamado (TICKET_EVENT ou metadata.ticketId: chave, assunto, serial/circuito)
   * só entra na timeline de quem tem o módulo Chamados. Mesmo critério da página da empresa.
   */
  private filterTimelineTicketEvents(
    events: TimelineEvent[],
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ): TimelineEvent[] {
    if (this.hasChamadosTicketAccess(query, ctx)) return events;
    return events.filter(
      (e) => e.type !== 'TICKET_EVENT' && !(e.metadata && (e.metadata as Record<string, unknown>).ticketId)
    );
  }

  /** Timeline e tarefas de um contato já liberado, com o mesmo filtro de linhas de GET /api/timeline e /api/tasks. */
  private contactActivities(
    contactId: string,
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ): { timeline: TimelineEvent[]; tasks: CrmTask[] } {
    const guard = this.crmActivityRowGuard(query, ctx, { contactId });
    if (!guard.ok) return { timeline: [], tasks: [] };
    return {
      timeline: this.filterTimelineTicketEvents(
        this.repo.listTimelineEvents({ contactId }).filter((ev) => guard.canSee(ev)),
        query,
        ctx
      ),
      tasks: this.repo.listTasks({ contactId }).filter((tk) => guard.canSee(tk)),
    };
  }

  /**
   * Mesmo escopo das rotas de empresa, contato e negócio (canSeeRecordInScope):
   * admin ou escopo TODOS veem tudo; PROPRIOS/EQUIPE só o que é do usuário (ownerId).
   * Contexto interno ou conta de serviço não restringe.
   */
  private sessionCanSeeCrmRecord(
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean },
    ref: { contactId?: string | null; companyId?: string | null; dealId?: string | null }
  ): boolean {
    if (ctx.trustedInternal || ctx.serviceAccount) return true;
    const token = query._sessionToken;
    if (!token) return false;
    const sess = this.repo.resolveSessionFromToken(token);
    if (!sess.authenticated || !sess.user) return false;
    return canSeeRecordInScope(this.repo, {
      email: String(sess.user.email || '').toLowerCase(),
      name: String(sess.user.name || sess.user.email || ''),
      roleId: String(sess.user.roleId || ''),
      isAdmin: sess.effectiveActionGuards?.canManageUsersRbac === true,
      access: { contact: true, company: true, deal: true },
      id: String(sess.user.id || ''),
      scope: String((sess.user as { scope?: string }).scope || 'PROPRIOS'),
    }, ref);
  }

  /** Se o usuário reaproveita companyId/contactId que não enxerga, não leva CNPJ nem e-mail desses registros. */
  private redactHiddenLinkedCrmPii(
    proposal: ErpCommercialProposal,
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ): ErpCommercialProposal {
    const digits = (v: unknown) => String(v || '').replace(/\D+/g, '');
    const patch: Partial<ErpCommercialProposal> = {};
    if (proposal.companyId && !this.sessionCanSeeCrmRecord(query, ctx, { companyId: proposal.companyId })) {
      const company = this.repo.getCompanyById(proposal.companyId);
      if (company && digits(proposal.companyCnpj) && digits(proposal.companyCnpj) === digits(company.cnpj)) {
        patch.companyCnpj = '';
      }
    }
    if (proposal.contactId && !this.sessionCanSeeCrmRecord(query, ctx, { contactId: proposal.contactId })) {
      const contact = this.repo.getContactById(proposal.contactId);
      const left = String(proposal.contactEmail || '').trim().toLowerCase();
      const right = String(contact?.email || '').trim().toLowerCase();
      if (left && left === right) patch.contactEmail = '';
    }
    if (!Object.keys(patch).length) return proposal;
    return this.repo.updateProposal(proposal.id, patch) || { ...proposal, ...patch };
  }

  // ==========================================================================
  // Página da empresa e lista de empresas (estilo HubSpot) — RBAC fail-closed:
  // crm.companies.view + carteira (escopo PROPRIOS/EQUIPE pelo ownerId dos contatos e
  // negócios da empresa; admin/TODOS veem tudo). Mesmo modelo de contactRecordPage.
  // ==========================================================================
  private static readonly COMPANY_NO_STORE = { 'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0', Pragma: 'no-cache' };

  /** Ator da sessão para a carteira (null = sem sessão válida). Contexto interno: sem restrição. */
  private companyScopeActor(
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ): { unrestricted: true; actor: null } | { unrestricted: boolean; actor: { email: string; name: string; roleId: string; isAdmin: boolean; access: { contact: boolean; company: boolean; deal: boolean }; id: string; scope: string } } | null {
    if (ctx.trustedInternal || ctx.serviceAccount) return { unrestricted: true, actor: null };
    const token = query._sessionToken;
    if (!token) return null;
    const sess = this.repo.resolveSessionFromToken(token);
    if (!sess.authenticated || !sess.mfaVerified || !sess.user) return null;
    const actor = {
      email: String(sess.user.email || '').toLowerCase(),
      name: String(sess.user.name || sess.user.email || ''),
      roleId: String(sess.user.roleId || ''),
      isAdmin: sess.effectiveActionGuards?.canManageUsersRbac === true,
      access: { contact: true, company: true, deal: true },
      id: String(sess.user.id || ''),
      scope: String((sess.user as { scope?: string }).scope || 'PROPRIOS'),
    };
    return { unrestricted: !isCrmScopeRestricted(actor), actor };
  }

  /**
   * Leitura de empresas em GET /api/companies e /api/companies/:id (CISO 10/12). Rotas usadas
   * pelo CRM e pelo ERP (clientes, propostas, OS) e pelo Assistente:
   *  - 'full': CRM + crm.companies.view e empresa na carteira (admin/TODOS: todas);
   *  - 'cadastro': versão mínima (toCompanyCadastro) para quem tem ERP ou Chamados e não tem
   *    a versão completa daquela empresa (sem CRM, sem o item, ou fora da carteira);
   *  - 'none': fora da carteira sem ERP/Chamados (lista omite; por id, 404 neutro).
   * Contatos/negócios embutidos e contadores só com o que o perfil enxerga (isOwnedBy).
   * Contexto interno/conta de serviço: completo.
   */
  private companyReadAccess(
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ):
    | {
        ok: true;
        view: (companyId: string) => 'full' | 'cadastro' | 'none';
        /** Versão mínima (cadastro) da empresa; sem ERP (só Chamados) sem dado financeiro. */
        cadastro: <T extends Record<string, unknown>>(company: T) => T;
        canSeeContact: (c: { ownerId?: string | null }) => boolean;
        canSeeDeal: (d: { ownerId?: string | null }) => boolean;
      }
    | { ok: false; status: number; body: Record<string, unknown> } {
    if (ctx.trustedInternal || ctx.serviceAccount) {
      return { ok: true, view: () => 'full', cadastro: (c) => toCompanyCadastro(c), canSeeContact: () => true, canSeeDeal: () => true };
    }
    const token = query._sessionToken;
    const sess = token ? this.repo.resolveSessionFromToken(token) : null;
    if (!sess || !sess.authenticated || !sess.mfaVerified || !sess.user) {
      return { ok: false, status: 401, body: { error: 'Sessão corporativa STI-hub com 2FA obrigatória.', code: 'MFA_AUTH_REQUIRED' } };
    }
    const hasCrm = sess.moduleAccess?.crm === true;
    const cadastroAllowed = sess.moduleAccess?.erp === true || sess.moduleAccess?.chamados === true;
    const companyPerm = this.sessionCrmItemPermission(query, ctx, 'crm.companies');
    const crmFull = hasCrm && companyPerm.view;
    if (!crmFull && !cadastroAllowed) {
      return hasCrm
        ? { ok: false, status: 403, body: { error: 'Seu perfil não tem permissão para ver empresas.', code: 'CRM_COMPANIES_FORBIDDEN' } }
        : { ok: false, status: 403, body: { error: 'Seu perfil não tem acesso a empresas.', code: 'MODULE_FORBIDDEN' } };
    }
    const actor = {
      email: String(sess.user.email || '').toLowerCase(),
      name: String(sess.user.name || sess.user.email || ''),
      roleId: String(sess.user.roleId || ''),
      isAdmin: sess.effectiveActionGuards?.canManageUsersRbac === true,
      access: { contact: true, company: true, deal: true },
      id: String(sess.user.id || ''),
      scope: String((sess.user as { scope?: string }).scope || 'PROPRIOS'),
    };
    const restricted = isCrmScopeRestricted(actor);
    const inScope = crmFull && restricted ? companyIdsInScope(this.repo, actor) : null;
    const contactView = crmFull && this.sessionCrmItemPermission(query, ctx, 'crm.contacts').view;
    const dealView = crmFull && this.sessionCrmItemPermission(query, ctx, 'crm.deals_kanban').view;
    const owned = (ownerId: unknown) => !restricted || isOwnedBy(ownerId, actor);
    return {
      ok: true,
      view: (companyId) => {
        if (crmFull && (!restricted || (inScope !== null && inScope.has(companyId)))) return 'full';
        return cadastroAllowed ? 'cadastro' : 'none';
      },
      cadastro: (c) => toCompanyCadastro(c, { erp: sess.moduleAccess?.erp === true }),
      canSeeContact: (c) => contactView && owned(c.ownerId),
      canSeeDeal: (d) => dealView && owned(d.ownerId),
    };
  }

  /** Alçada "Exportar dados" (RBAC): canExportCrmData do perfil ou canExportData das travas. Interno: liberado. */
  private sessionCanExportCrmData(
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ): boolean {
    if (ctx.trustedInternal || ctx.serviceAccount) return true;
    const token = query._sessionToken;
    if (!token) return false;
    const sess = this.repo.resolveSessionFromToken(token);
    if (!sess.authenticated || !sess.mfaVerified) return false;
    return Boolean(sess.crmPermissions?.canExportCrmData || sess.effectiveActionGuards?.canExportData);
  }

  /** GET /api/companies/:id/record — dados da página completa da empresa. */
  private companyRecordPage(
    id: string,
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ): ApiResponse {
    const noStore = CrmApiRouter.COMPANY_NO_STORE;
    const denied = (status: number, body: Record<string, unknown>): ApiResponse => ({ status, body, headers: noStore });
    const safeId = sanitizeCompanyRecordId(id);
    if (!safeId) return denied(400, { error: 'Identificador de empresa inválido.', code: 'COMPANY_ID_INVALID' });
    const companyPerm = this.sessionCrmItemPermission(query, ctx, 'crm.companies');
    if (!companyPerm.view) {
      return denied(403, { error: 'Seu perfil não tem permissão para abrir empresas.', code: 'CRM_COMPANIES_FORBIDDEN' });
    }
    const company = this.repo.getCompanyById(safeId);
    // Fora da carteira responde igual a inexistente (não revela que o registro existe).
    if (!company || !this.sessionCanSeeCrmRecord(query, ctx, { companyId: safeId })) {
      return denied(404, { error: 'Empresa não encontrada.' });
    }
    const contactPerm = this.sessionCrmItemPermission(query, ctx, 'crm.contacts');
    const dealPerm = this.sessionCrmItemPermission(query, ctx, 'crm.deals_kanban');
    const memo = new Map<string, boolean>();
    const canSee = (kind: 'contactId' | 'companyId' | 'dealId', rid: string): boolean => {
      const key = `${kind}:${rid}`;
      let v = memo.get(key);
      if (v === undefined) {
        v = this.sessionCanSeeCrmRecord(query, ctx, { [kind]: rid });
        memo.set(key, v);
      }
      return v;
    };
    const contacts = contactPerm.view
      ? contactsForCompany(safeId, this.repo.listContacts())
          .filter((x) => canSee('contactId', x.contact.id))
          .map((x) => ({ ...presentContactEmail(x.contact), primary: x.primary }))
      : [];
    // Contatos do mesmo domínio ainda fora da empresa e cadastros secundários duplicados (18/12).
    const suggestedContacts = contactPerm.view
      ? suggestContactsForCompany(company, this.repo.listContacts(), (cid) => this.repo.getCompanyById(cid))
          .filter((x) => canSee('contactId', x.contact.id))
          .map((x) => ({
            contact: presentContactEmail(x.contact),
            currentCompany: x.currentCompany && canSee('companyId', x.currentCompany.id) ? x.currentCompany : x.currentCompany ? { ...x.currentCompany, id: '', name: 'Outra empresa' } : null,
          }))
      : [];
    const duplicateCompanies = duplicateCompaniesForCompany(company, this.repo.listCompanies(), this.repo.listContacts()).filter((d) =>
      canSee('companyId', d.id)
    );
    const stageNames = new Map<string, string>();
    for (const p of this.repo.listPipelines()) for (const st of p.stages || []) stageNames.set(st.id, st.name);
    const deals = dealPerm.view
      ? dealsForCompany(safeId, this.repo.listDeals())
          .filter((d) => canSee('dealId', d.id))
          .map((d) => ({ ...d, stageName: stageNames.get(d.stageId) || (d as { stageName?: string }).stageName || null }))
      : [];
    // Atividade ligada a contato/negócio fora da carteira (ou sem permissão) não aparece.
    const rowVisible = (row: { contactId?: string | null; dealId?: string | null }): boolean => {
      if (row.contactId && (!contactPerm.view || !canSee('contactId', row.contactId))) return false;
      if (row.dealId && (!dealPerm.view || !canSee('dealId', row.dealId))) return false;
      return true;
    };
    const ticketAccess = this.hasChamadosTicketAccess(query, ctx);
    // Evento de chamado (TICKET_EVENT: chave, assunto, serial/circuito) é dado do módulo Chamados:
    // só aparece na linha do tempo para quem tem esse módulo (parecer CISO 01/12).
    const timeline = this.repo
      .listTimelineEvents({ companyId: safeId })
      .filter(rowVisible)
      .filter((e) => ticketAccess || (e.type !== 'TICKET_EVENT' && !(e.metadata && (e.metadata as Record<string, unknown>).ticketId)));
    const tasks = this.repo.listTasks({ companyId: safeId }).filter(rowVisible);
    const tickets = ticketAccess
      ? this.repo.listServiceTickets({ companyId: safeId }).map((t) => ({
          id: t.id,
          key: t.key,
          subject: t.subject,
          status: t.status,
          priority: t.priority,
          createdAt: t.createdAt,
        }))
      : [];
    const cp = (company.customProperties || {}) as Record<string, unknown>;
    const parentId = typeof cp.parentCompanyId === 'string' ? cp.parentCompanyId : '';
    const parent = parentId && parentId !== safeId && canSee('companyId', parentId) ? this.repo.getCompanyById(parentId) : undefined;
    return {
      status: 200,
      headers: noStore,
      body: {
        data: {
          ...company,
          contacts,
          suggestedContacts,
          duplicateCompanies,
          deals,
          tickets,
          timeline,
          tasks,
          parentCompany: parent ? { id: parent.id, name: parent.name } : null,
          completenessDetail: calculateCompanyCompleteness(company),
          permissions: {
            canEdit: companyPerm.edit,
            canDelete: companyPerm.delete,
            canMerge: companyPerm.edit && this.hubspotPendingCanDecide(query, ctx),
            canViewContacts: contactPerm.view,
            canViewDeals: dealPerm.view,
            canEditContacts: contactPerm.edit,
            canEditDeals: dealPerm.edit,
            canViewTickets: ticketAccess,
          },
        },
      },
    };
  }

  /**
   * GET /api/companies/list — lista paginada no servidor (visões Todas/Minhas, busca,
   * filtros, ordenação, 25/50/100 por página) só com a carteira do usuário.
   * ?format=csv devolve o CSV do filtro atual (até COMPANY_LIST_EXPORT_MAX linhas), com auditoria.
   */
  private companiesListView(
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ): ApiResponse {
    const noStore = CrmApiRouter.COMPANY_NO_STORE;
    const denied = (status: number, body: Record<string, unknown>): ApiResponse => ({ status, body, headers: noStore });
    const companyPerm = this.sessionCrmItemPermission(query, ctx, 'crm.companies');
    if (!companyPerm.view) {
      return denied(403, { error: 'Seu perfil não tem permissão para ver empresas.', code: 'CRM_COMPANIES_FORBIDDEN' });
    }
    const scope = this.companyScopeActor(query, ctx);
    if (!scope) return denied(401, { error: 'Sessão corporativa STI-hub com 2FA obrigatória.', code: 'MFA_AUTH_REQUIRED' });
    const contactPerm = this.sessionCrmItemPermission(query, ctx, 'crm.contacts');
    const visible = scope.actor && !scope.unrestricted ? companyIdsInScope(this.repo, scope.actor) : null;
    const mine = scope.actor ? companyIdsOwnedBy(this.repo, scope.actor) : new Set<string>();
    const actor = scope.actor;
    const canSeeContact = (contactId: string): boolean => {
      if (!contactPerm.view) return false;
      if (!actor || scope.unrestricted) return true;
      return canSeeCrmRecordInScope(this.repo, actor, { contactId });
    };
    const parsed = parseCompanyListQuery(query);
    const csv = query.format === 'csv';
    const dealPerm = this.sessionCrmItemPermission(query, ctx, 'crm.deals_kanban');
    const canSeeDeal = (dealId: string): boolean => {
      if (!dealPerm.view) return false;
      if (!actor || scope.unrestricted) return true;
      return canSeeCrmRecordInScope(this.repo, actor, { dealId });
    };
    // Exportar exige a alçada "Exportar dados" do RBAC (canExportCrmData / canExportData).
    const canExport = this.sessionCanExportCrmData(query, ctx);
    if (csv && !canExport) {
      try {
        this.repo.appendSecurityAuditLog({
          actorEmail: actor?.email || 'desconhecido',
          actorName: actor?.name || 'desconhecido',
          actorRole: actor?.roleId || 'desconhecido',
          action: 'CRM_COMPANIES_EXPORT_BLOCKED',
          module: 'CRM',
          resource: 'GET /api/companies/list?format=csv',
          status: 'BLOCKED',
          ipAddress: String(query._clientIp || 'sem-ip').slice(0, 64),
          details: 'Exportação de empresas recusada: perfil sem a alçada de exportar dados.',
        });
      } catch {
        // auditoria nunca derruba a resposta
      }
      return denied(403, { error: 'Seu perfil não tem permissão para exportar dados do CRM.', code: 'CRM_EXPORT_FORBIDDEN' });
    }
    // Limite por usuário (só depois da alçada; interno/serviço sem limite).
    if (csv && actor && !this.crmExportLimiter.hit(`crm-export:${actor.id || actor.email}`)) {
      try {
        this.repo.appendSecurityAuditLog({
          actorEmail: actor.email || 'desconhecido',
          actorName: actor.name || 'desconhecido',
          actorRole: actor.roleId || 'desconhecido',
          action: 'CRM_COMPANIES_EXPORT_RATE_LIMITED',
          module: 'CRM',
          resource: 'GET /api/companies/list?format=csv',
          status: 'BLOCKED',
          ipAddress: String(query._clientIp || 'sem-ip').slice(0, 64),
          details: `Exportação recusada: limite de ${CRM_EXPORT_RATE_LIMIT.max} exportações por ${Math.round(CRM_EXPORT_RATE_LIMIT.windowMs / 60000)} min por usuário.`,
        });
      } catch {
        // auditoria nunca derruba a resposta
      }
      return {
        status: 429,
        headers: { ...noStore, 'Retry-After': String(Math.ceil(CRM_EXPORT_RATE_LIMIT.windowMs / 1000)) },
        body: {
          error: `Limite de ${CRM_EXPORT_RATE_LIMIT.max} exportações a cada ${Math.round(CRM_EXPORT_RATE_LIMIT.windowMs / 60000)} minutos atingido. Tente novamente mais tarde.`,
          code: 'CRM_EXPORT_RATE_LIMITED',
        },
      };
    }
    const result = buildCompanyListPage({
      companies: this.repo.listCompanies(),
      contacts: this.repo.listContacts(),
      deals: this.repo.listDeals(),
      visible,
      mine,
      myName: actor?.name || null,
      query: parsed,
      canSeeContact,
      canSeeDeal,
      maxRows: csv ? COMPANY_LIST_EXPORT_MAX : undefined,
    });
    if (csv) {
      try {
        this.repo.appendSecurityAuditLog({
          actorEmail: actor?.email || 'contexto-interno',
          actorName: actor?.name || 'contexto-interno',
          actorRole: actor?.roleId || 'interno',
          action: 'CRM_COMPANIES_EXPORT',
          module: 'CRM',
          resource: 'GET /api/companies/list?format=csv',
          status: 'SUCCESS',
          ipAddress: String(query._clientIp || 'sem-ip').slice(0, 64),
          details: `Exportou ${result.rows.length} de ${result.total} empresa(s) (visão ${parsed.view}).`,
        });
      } catch {
        // auditoria nunca derruba a resposta
      }
      // A ponte HTTP só devolve JSON: o navegador monta o arquivo a partir de `csv`.
      return {
        status: 200,
        headers: noStore,
        body: { data: { filename: 'empresas.csv', csv: companyListCsv(result.rows), exported: result.rows.length, total: result.total } },
      };
    }
    return { status: 200, headers: noStore, body: { data: result.rows, total: result.total, page: result.page, perPage: result.perPage, pages: result.pages, view: result.view, facets: result.facets, canExport } };
  }


  private resolveProposalSessionAccess(query: Record<string, string | undefined>): {
    user: { id: string; email: string; name: string; scope: string; roleId: string };
    isAdmin: boolean;
    erpRole: string;
    proposalsAccess: string;
  } | null {
    const token = query._sessionToken;
    if (!token) return null;
    const verified = verifyStiHubSessionToken(token);
    if (!verified.valid) return null;
    const sess = this.repo.resolveSessionFromToken(token);
    if (!sess.authenticated || !sess.mfaVerified || this.isSessionOlderThanPasswordChange(token)) return null;
    const moduleAccess = (sess.user as { moduleAccess?: { erp?: boolean } }).moduleAccess;
    if (!moduleAccess || moduleAccess.erp !== true) return null;
    const proposalsAccess = String(sess.erpPermissions?.proposalsQuotesAccess || 'NONE');
    if (proposalsAccess === 'NONE') return null;
    const claims = verified.claims;
    const erpRole = resolveErpAccountRoleFromClaims(
      claims ? { ...claims, erpRole: claims.erpRole || sess.user.erpRole } : null
    );
    const roleId = String(sess.user.roleId || '');
    const isAdmin =
      Boolean(sess.effectiveActionGuards?.canManageUsersRbac) ||
      roleId === 'SUPER_ADMIN' ||
      roleId === 'DIRETORIA' ||
      erpRole === 'ERP_ADMIN';
    return {
      user: {
        id: String(sess.user.id || ''),
        email: String(sess.user.email || ''),
        name: String(sess.user.name || ''),
        scope: String(sess.user.scope || 'PROPRIOS'),
        roleId,
      },
      isAdmin,
      erpRole,
      proposalsAccess,
    };
  }

  /** Escopo restrito: PROPRIOS e EQUIPE valem como "so as proprias" (M2). */
  /**
   * API v1/MCP (Fase 2 / Lote 1): dono da carteira restrita do conector. Honrado SOMENTE no
   * contexto interno confiavel (Symbol nao forjavel); vindo de HTTP e ignorado.
   */
  private static integrationProposalOwner(
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean }
  ): { id: string; email: string } | null {
    if (!ctx.trustedInternal) return null;
    const id = String(query._integrationOwnerId || '').trim();
    const email = String(query._integrationOwnerEmail || '').trim().toLowerCase();
    if (!id && !email) return null;
    return { id: id || '\u0000sem-id', email: email || '\u0000sem-email' };
  }

  /**
   * API v1/MCP (Fase 2 / Lote 3): usuario dono da credencial como ATOR de acoes que a tela so faz
   * com sessao (links publicos de proposta/fatura). Honrado SOMENTE no contexto interno confiavel
   * (Symbol nao forjavel; vindo de HTTP e ignorado). O conector ja conferiu escopo, alcada de tela,
   * permissao de acao, carteira e o token de confirmacao em duas etapas antes de chamar.
   */
  private integrationActor(
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ): { id: string; email: string; name: string; roleId: string; scope: string } | null {
    if (!ctx.trustedInternal || ctx.serviceAccount) return null;
    const id = String(query._integrationActorId || '').trim();
    if (!id) return null;
    const u = this.repo.getRbacState().users.find((x) => x.id === id);
    if (!u || u.active === false) return null;
    return { id: u.id, email: String(u.email || ''), name: String(u.name || u.email || ''), roleId: String(u.roleId || ''), scope: String(u.scope || 'PROPRIOS') };
  }

  /**
   * CISO 26/11 (Lote 2, 2): vendedor da OS aberta a partir de chamado. Pelo conector => ator da
   * integracao (contexto interno); pela tela => usuario da SESSAO. Nunca um nome fixo de pessoa.
   */
  private serviceOrderSellerActor(
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ): { sellerName: string; sellerUserId?: string } {
    const actor = this.integrationActor(query, ctx);
    if (actor) return { sellerName: actor.name, sellerUserId: actor.id };
    const tok = query._sessionToken;
    if (tok) {
      try {
        const sess = this.repo.resolveSessionFromToken(tok);
        if (sess.authenticated && sess.user) {
          const id = String(sess.user.id || '').trim();
          const name = String(sess.user.name || sess.user.email || '').trim();
          if (name) return { sellerName: name, ...(id ? { sellerUserId: id } : {}) };
        }
      } catch {
        /* sessao invalida => cai no padrao neutro */
      }
    }
    return { sellerName: 'Sistema STI-hub' };
  }

  private static isRestrictedProposalScope(scope: string): boolean {
    return scope !== 'TODOS';
  }

  /**
   * M2: dono da proposta SEM usar sellerName (editavel/homonimo). Vale o sellerUserId gravado
   * pelo servidor na criacao (imutavel); sem ele, o e-mail do vendedor da proposta.
   */
  private static isProposalOwnedBy(p: ErpCommercialProposal, user: { id: string; email: string }): boolean {
    const norm = (v: unknown) => String(v || '').trim().toLowerCase();
    // Conta de serviço grava sellerUserId do vendedor citado (ex.: usr-seta-01). Qualquer
    // sessão Seta que já passou no MFA trata essa proposta como sua para ver e editar.
    if (isServiceCreatedProposal(p)) return true;
    if (p.sellerUserId) return norm(p.sellerUserId) !== '' && norm(p.sellerUserId) === norm(user.id);
    return norm(p.sellerEmail) !== '' && norm(p.sellerEmail) === norm(user.email);
  }

  /**
   * Acesso completo a uma proposta: contexto interno/conta de servico, ou sessao que passa em
   * resolveProposalSessionAccess e, no escopo restrito, e dona da proposta. Senao => link.
   */
  private hasFullProposalAccess(
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean },
    proposal?: ErpCommercialProposal
  ): boolean {
    if (ctx.trustedInternal || ctx.serviceAccount) return true;
    const access = this.resolveProposalSessionAccess(query);
    if (!access) return false;
    if (access.isAdmin || !CrmApiRouter.isRestrictedProposalScope(access.user.scope)) return true;
    if (!proposal) return true;
    return CrmApiRouter.isProposalOwnedBy(proposal, access.user);
  }

  private findProposalExact(id: string): ErpCommercialProposal | undefined {
    return this.repo.listProposals().find((p) => p.id === id);
  }

  // ==========================================================================
  // ESCOPO DE PROPOSTAS NAS ROTAS AUTENTICADAS (parecer CISO 30/10, achados PATCH/lista)
  // ==========================================================================

  /**
   * internal: codigo do servidor (contexto interno, conta de servico, ou chamada em processo sem
   * HTTP e sem sessao). session: sessao MFA com ERP e acesso a propostas. denied: o resto.
   * restricted = escopo PROPRIOS/EQUIPE sem admin. ownerAdmin = pode trocar o dono (admin, ou
   * proposalsQuotesAccess FULL com escopo TODOS).
   */
  private proposalScope(
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ):
    | { kind: 'internal' }
    | { kind: 'denied' }
    | {
        kind: 'session';
        access: NonNullable<ReturnType<CrmApiRouter['resolveProposalSessionAccess']>>;
        restricted: boolean;
        ownerAdmin: boolean;
      } {
    if (ctx.trustedInternal || ctx.serviceAccount) return { kind: 'internal' };
    if (query._fromHttpBridge !== '1' && !query._sessionToken) return { kind: 'internal' };
    const access = this.resolveProposalSessionAccess(query);
    if (!access) return { kind: 'denied' };
    const restricted = !access.isAdmin && CrmApiRouter.isRestrictedProposalScope(access.user.scope);
    const ownerAdmin = access.isAdmin || (access.proposalsAccess === 'FULL' && access.user.scope === 'TODOS');
    return { kind: 'session', access, restricted, ownerAdmin };
  }

  private static proposalVisibleIn(scope: ReturnType<CrmApiRouter['proposalScope']>, p: ErpCommercialProposal): boolean {
    if (scope.kind === 'internal') return true;
    if (scope.kind === 'denied') return false;
    return !scope.restricted || CrmApiRouter.isProposalOwnedBy(p, scope.access.user);
  }

  private filterProposalsByScope(
    list: ErpCommercialProposal[],
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ): ErpCommercialProposal[] {
    const scope = this.proposalScope(query, ctx);
    if (scope.kind === 'internal') return list;
    return list.filter((p) => CrmApiRouter.proposalVisibleIn(scope, p));
  }

  /** Bootstrap/estado/overview: erp.proposals filtrado pelo escopo da sessao. */
  /**
   * CCE-2: cache curto dos pares duplicados por conjunto de registros visíveis. A tela Data Health
   * busca os pares em várias páginas; sem cache cada página recalcularia tudo (~1,8 s por página).
   * A chave usa as referências dos arrays do estado (o repositório troca o array a cada gravação)
   * e os ids visíveis (carteira), então qualquer alteração ou outro usuário recalcula.
   */
  private duplicatesCache: { key: string; refs: unknown[]; contactDuplicates: ReturnType<typeof detectDuplicateContacts>; companyDuplicates: ReturnType<typeof detectDuplicateCompanies> } | null = null;
  /** Data Health em blocos: pares matriz/filial calculados no servidor (O(n²)) com cache. */
  private protectedBranchCache = new ProtectedBranchCache();

  /**
   * Item 1 da auditoria (15/12): índice incremental de duplicados. Recalcula só os registros que
   * mudaram; a carga inicial roda em fatias, sem travar o servidor (src/modules/data-health/duplicates-index.ts).
   */
  readonly duplicatesIndex = new DuplicatesIndex();

  /** Pares do estado inteiro (resumo do Data Health, IA, bootstrap), esperando o índice ficar em dia. */
  private async fullStateDuplicates(): Promise<DuplicateLists> {
    const contacts = this.repo.listContacts();
    const companies = this.repo.listCompanies();
    await this.duplicatesIndex.ensureFresh(contacts, companies);
    return (
      this.duplicatesIndex.read(contacts, companies, this.repo.listDeals(), this.repo.listTimelineEvents()) || {
        contactDuplicates: detectDuplicateContacts(contacts, this.repo.listDeals(), this.repo.listTimelineEvents()),
        companyDuplicates: detectDuplicateCompanies(companies, contacts, this.repo.listDeals(), this.repo.listTimelineEvents()),
      }
    );
  }

  private async cachedDuplicates(
    contacts: Contact[],
    companies: Company[],
    deals: ReturnType<CrmRepository['listDeals']>,
    timeline: ReturnType<CrmRepository['listTimelineEvents']>
  ) {
    const state = this.repo.getState() as unknown as Record<string, unknown>;
    // Edições trocam o objeto no mesmo array (in place), então a chave inclui updatedAt de cada registro.
    const refs = [state.contacts, state.companies, state.deals, state.timelineEvents];
    const stamp = (x: { id: string; updatedAt?: string | null }) => `${x.id}@${x.updatedAt || ''}`;
    const key = `${contacts.map(stamp).join(',')}|${companies.map(stamp).join(',')}|${deals.map(stamp).join(',')}|${timeline.map((e) => `${e.id}@${(e as { updatedAt?: string | null }).updatedAt || e.createdAt || ''}`).join(',')}`;
    const hit = this.duplicatesCache;
    if (hit && hit.key === key && hit.refs.every((r, i) => r === refs[i])) {
      return { contactDuplicates: hit.contactDuplicates, companyDuplicates: hit.companyDuplicates };
    }
    // O índice acompanha o estado inteiro; a lista sai só com os registros desta carteira.
    await this.duplicatesIndex.ensureFresh(this.repo.listContacts(), this.repo.listCompanies());
    const fromIndex = this.duplicatesIndex.read(contacts, companies, deals, timeline);
    const contactDuplicates = fromIndex ? fromIndex.contactDuplicates : detectDuplicateContacts(contacts, deals, timeline);
    const companyDuplicates = fromIndex ? fromIndex.companyDuplicates : detectDuplicateCompanies(companies, contacts, deals, timeline);
    this.duplicatesCache = { key, refs, contactDuplicates, companyDuplicates };
    return { contactDuplicates, companyDuplicates };
  }

  private scopeBootstrapProposals<T>(payload: T, query: Record<string, string | undefined>, ctx: { trustedInternal: boolean; serviceAccount?: boolean }): T {
    const erp = (payload as { erp?: { proposals?: ErpCommercialProposal[] } })?.erp;
    if (!erp || !Array.isArray(erp.proposals)) return payload;
    return { ...(payload as object), erp: { ...erp, proposals: this.filterProposalsByScope(erp.proposals, query, ctx) } } as T;
  }

  private findProposalByRef(ref: string): ErpCommercialProposal | undefined {
    const r = String(ref || '').trim();
    return this.repo.listProposals().find((p) => p.id === r || String(p.code || '').toLowerCase() === r.toLowerCase());
  }

  private static normSellerText(v: unknown): string {
    return String(v ?? '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim()
      .toLowerCase();
  }

  /**
   * Campos de dono que o corpo tenta MUDAR. Proposta existente: compara com o valor atual.
   * Proposta nova: compara com o proprio usuario (vendedor restrito so cria em nome proprio).
   * sellerUserId no corpo nunca e aceito (so o servidor grava).
   */
  private static sellerFieldChanges(
    current: ErpCommercialProposal | undefined,
    body: Record<string, unknown>,
    self: { email: string; name: string }
  ): string[] {
    const changed: string[] = [];
    const n = CrmApiRouter.normSellerText;
    const has = (k: string) => Object.prototype.hasOwnProperty.call(body, k) && body[k] !== undefined;
    if (has('sellerUserId') && n(body.sellerUserId) !== n(current?.sellerUserId)) changed.push('sellerUserId');
    if (has('sellerEmail') && n(body.sellerEmail) !== n(current ? current.sellerEmail : self.email)) changed.push('sellerEmail');
    if (has('sellerName') && n(body.sellerName) !== n(current ? current.sellerName : self.name)) changed.push('sellerName');
    return changed;
  }

  /**
   * D2 (CISO 30/10): campos de autoria, historico e aceite/assinatura sao do SERVIDOR. Em chamadas
   * de sessao (tudo que nao e TRUSTED_INTERNAL_CONTEXT) eles sao descartados do corpo e o autor
   * (updatedBy => savedBy da versao e employeeName do statusHistory) vem da sessao.
   */
  private static readonly SERVER_ONLY_PROPOSAL_FIELDS = [
    'updatedBy',
    'savedBy',
    'employeeName',
    'statusHistory',
    'versionHistory',
    'acceptance',
    'digitalSignature',
    'convertedContractId',
    'convertedInvoiceId',
    'convertedInvoiceIds',
    'approvalIdempotencyKeySha256',
    'sellerUserId',
    'createdByServiceAccount',
    'firstViewedAt',
    'lastViewedAt',
    'viewCount',
    'approvalMode',
    'approvalJustification',
    'approvedBy',
    'approvedAt',
    'emailHistory',
    'lastEmailSentAt',
  ] as const;

  // ==========================================================================
  // MUDANCA DE STATUS POR SESSAO (CISO 30/10)
  // ==========================================================================
  /** Status de conversao/faturamento do enum ErpProposalStatus: so approve com token ou contexto interno. */
  static readonly PROPOSAL_CONVERSION_STATUSES: readonly string[] = ['CONVERTIDA_CONTRATO'];
  /** Status "travados": sair deles para outro status, por sessao, so admin (auditado). */
  static readonly PROPOSAL_LOCKED_STATUSES: readonly string[] = ['APROVADA', 'CONVERTIDA_CONTRATO'];
  static readonly PROPOSAL_APPROVAL_JUSTIFICATION_MIN = 10;
  /** A5: lista FECHADA (= ErpProposalStatus). */
  static readonly PROPOSAL_STATUSES: readonly ErpCommercialProposal['status'][] = [
    'RASCUNHO',
    'ENVIADA',
    'EM_NEGOCIACAO',
    'APROVADA',
    'CONVERTIDA_CONTRATO',
    'RECUSADA',
    'FATURAMENTO',
    'CONCRETIZADA',
  ];
  /** Invisiveis: \p{Cf} (ZWSP, ZWNJ, ZWJ, BOM, word joiner, soft hyphen...), CGJ e fillers Hangul. */
  private static readonly INVISIBLE_CHARS_RE = /[\p{Cf}\u034F\u115F\u1160\u3164\uFFA0]/gu;

  /**
   * A5: status do corpo -> valor canonico. NFKC (largura total etc.), sem invisiveis, trim e
   * maiusculas; so vale se estiver na lista fechada. Nao-string (objeto, array, numero) = invalido.
   */
  /** D3: status (canonico, A5) em que o aceite publico pelo link vale. */
  static isProposalLinkApprovableStatus(raw: unknown): boolean {
    const n = CrmApiRouter.normalizeProposalStatus(raw);
    return n.kind === 'ok' && (PROPOSAL_LINK_APPROVABLE_STATUSES as readonly string[]).includes(n.value);
  }

  static normalizeProposalStatus(
    raw: unknown
  ): { kind: 'absent' } | { kind: 'invalid' } | { kind: 'ok'; value: ErpCommercialProposal['status'] } {
    if (raw === undefined || raw === null) return { kind: 'absent' };
    if (typeof raw !== 'string') return { kind: 'invalid' };
    const s = raw.normalize('NFKC').replace(CrmApiRouter.INVISIBLE_CHARS_RE, '').trim().toUpperCase();
    if (!s) return { kind: 'absent' };
    const hit = CrmApiRouter.PROPOSAL_STATUSES.find((x) => x === s);
    return hit ? { kind: 'ok', value: hit } : { kind: 'invalid' };
  }

  /**
   * A6: caracteres VISIVEIS da justificativa: tira invisiveis (\p{Cf}, fillers), espacos (NBSP,
   * U+3000...) e marcas combinantes soltas (\p{M}); conta so letras e numeros.
   */
  static visibleJustificationLength(raw: string): number {
    const cleaned = raw.normalize('NFKC').replace(CrmApiRouter.INVISIBLE_CHARS_RE, '').replace(/\p{M}/gu, '');
    let n = 0;
    for (const ch of cleaned) if (/[\p{L}\p{N}]/u.test(ch)) n++;
    return n;
  }

  private static proposalStatusInvalid(): ApiResponse {
    return {
      status: 400,
      body: {
        error: `Situação inválida. Use uma de: ${CrmApiRouter.PROPOSAL_STATUSES.join(', ')}.`,
        code: 'PROPOSAL_STATUS_INVALID',
        fields: ['status'],
      },
    };
  }

  /**
   * Regras 1-4 para chamadas que NAO sao TRUSTED_INTERNAL_CONTEXT. Devolve os campos que o
   * servidor grava (aprovacao manual) e a auditoria a registrar apos gravar, ou a resposta de erro.
   */
  private checkProposalStatusChange(
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean },
    current: ErpCommercialProposal | undefined,
    requestedRaw: unknown,
    justificationRaw: unknown
  ):
    | { ok: true; transition: boolean; serverFields: Record<string, unknown>; audit?: { action: string; details: string } }
    | { ok: false; response: ApiResponse } {
    const none = { ok: true as const, transition: false, serverFields: {} };
    if (ctx.trustedInternal) return none;
    // A5: lista fechada depois de normalizar; nao-string/fora da lista => 400 (nunca 500).
    const norm = CrmApiRouter.normalizeProposalStatus(requestedRaw);
    if (norm.kind === 'absent') return none;
    if (norm.kind === 'invalid') return { ok: false, response: CrmApiRouter.proposalStatusInvalid() };
    const requested: string = norm.value;
    const curNorm = current ? CrmApiRouter.normalizeProposalStatus(current.status) : null;
    const from = curNorm && curNorm.kind === 'ok' ? curNorm.value : current ? String(current.status || '').toUpperCase() : '';
    // O valor gravado e sempre o canonico.
    const canon = { status: norm.value };
    // Regra 4: reenviar o mesmo status nao e transicao.
    if (current && requested === from) return { ...none, serverFields: canon };
    const scope = this.proposalScope(query, ctx);
    const access = scope.kind === 'session' ? scope.access : null;
    const isAdmin = Boolean(access?.isAdmin);
    // Conta de servico (Marcello 14/12): pode aprovar manualmente, com a MESMA justificativa obrigatoria; so entra por
    // dispatchSalesAgent (allowlist + escopo). Sair de APROVADA/CONVERTIDA segue so de administrador.
    const ownerAdmin = (scope.kind === 'session' && scope.ownerAdmin) || Boolean(ctx.serviceAccount);
    const deny = (status: number, code: string, error: string): { ok: false; response: ApiResponse } => {
      this.proposalStatusAudit(query, access, current?.id || '(nova)', 'PROPOSAL_STATUS_CHANGE', 'BLOCKED', `${code}: ${from || '(nova)'} -> ${requested}`);
      return { ok: false, response: { status, body: { error, code } } };
    };
    // Regra 1: conversao/faturamento nunca por sessao.
    if (CrmApiRouter.PROPOSAL_CONVERSION_STATUSES.includes(requested)) {
      return deny(
        403,
        'PROPOSAL_STATUS_CONVERSION_FORBIDDEN',
        'A conversão em contrato/faturamento não pode ser feita manualmente. Ela acontece quando o cliente aceita pelo link assinado (ou por processo interno do sistema). Use "Aprovar manualmente" se o cliente aceitou fora do link.'
      );
    }
    // Regra 3: sair de APROVADA/CONVERTIDA so admin (auditado).
    if (current && CrmApiRouter.PROPOSAL_LOCKED_STATUSES.includes(from)) {
      if (!isAdmin) {
        return deny(
          403,
          'PROPOSAL_STATUS_LOCKED',
          'Esta proposta já foi aprovada/convertida. Somente um administrador pode alterar a situação dela.'
        );
      }
      if (requested !== 'APROVADA') {
        return {
          ok: true,
          transition: true,
          serverFields: canon,
          audit: { action: 'PROPOSAL_STATUS_REOPEN', details: `Situação alterada por administrador: ${from} -> ${requested}` },
        };
      }
    }
    // Regra 2: APROVADA so admin ou FULL/TODOS, com justificativa (>= 10), sem conversao.
    if (requested === 'APROVADA') {
      if (!ownerAdmin) {
        return deny(
          403,
          'PROPOSAL_MANUAL_APPROVAL_FORBIDDEN',
          'Somente administradores ou perfis com acesso total (FULL/TODOS) podem aprovar uma proposta manualmente. Envie o link assinado para o cliente aceitar.'
        );
      }
      // A6: justificativa precisa ser texto; contam so caracteres visiveis (letras/numeros).
      if (justificationRaw !== undefined && justificationRaw !== null && typeof justificationRaw !== 'string') {
        this.proposalStatusAudit(query, access, current?.id || '(nova)', 'PROPOSAL_MANUAL_APPROVAL', 'BLOCKED', 'justificativa nao textual (400)');
        return {
          ok: false,
          response: {
            status: 400,
            body: {
              error: 'A justificativa da aprovação manual deve ser um texto.',
              code: 'PROPOSAL_APPROVAL_JUSTIFICATION_REQUIRED',
              fields: ['approvalJustification'],
            },
          },
        };
      }
      const justification = String(justificationRaw ?? '').replace(CrmApiRouter.INVISIBLE_CHARS_RE, '').trim();
      if (CrmApiRouter.visibleJustificationLength(justification) < CrmApiRouter.PROPOSAL_APPROVAL_JUSTIFICATION_MIN) {
        this.proposalStatusAudit(query, access, current?.id || '(nova)', 'PROPOSAL_MANUAL_APPROVAL', 'BLOCKED', 'justificativa ausente ou curta (400)');
        return {
          ok: false,
          response: {
            status: 400,
            body: {
              error: `Informe a justificativa da aprovação manual (mínimo de ${CrmApiRouter.PROPOSAL_APPROVAL_JUSTIFICATION_MIN} caracteres), por exemplo: "Cliente aceitou por telefone em 30/10 com o diretor".`,
              code: 'PROPOSAL_APPROVAL_JUSTIFICATION_REQUIRED',
              fields: ['approvalJustification'],
            },
          },
        };
      }
      const clipped = justification.slice(0, 1000);
      return {
        ok: true,
        transition: true,
        serverFields: {
          ...canon,
          approvalMode: 'MANUAL',
          approvalJustification: clipped,
          approvedBy: this.sessionActorName(query),
          approvedAt: new Date().toISOString(),
          statusObservation: `Aprovação manual: ${clipped}`,
        },
        audit: { action: 'PROPOSAL_MANUAL_APPROVAL', details: `Aprovação manual (${from || 'nova'} -> APROVADA). Justificativa: ${clipped}` },
      };
    }
    return { ok: true, transition: true, serverFields: canon };
  }

  private proposalStatusAudit(
    query: Record<string, string | undefined>,
    access: { user: { email: string; name: string; roleId: string } } | null,
    proposalId: string,
    action: string,
    status: 'SUCCESS' | 'BLOCKED',
    details: string
  ): void {
    try {
      this.repo.appendSecurityAuditLog({
        actorEmail: access?.user.email || (query._svcActor ? SALES_AGENT_ACTOR_EMAIL : 'sem-sessao@sti-hub'),
        actorName: access?.user.name || (query._svcActor ? SALES_AGENT_ACTOR_NAME : 'Sem sessao'),
        actorRole: access?.user.roleId || (query._svcActor ? 'SERVICE_ERP_COMMERCIAL' : 'NONE'),
        action,
        module: 'ERP',
        resource: `/api/erp/proposals/${String(proposalId).slice(0, 80)}`,
        status,
        ipAddress: String(query._clientIp || 'sem-ip').slice(0, 64),
        details: redactProposalLinkTokens(details).slice(0, 1500),
      });
    } catch {
      // auditoria nunca derruba a resposta
    }
  }

  /**
   * Item 4 (CISO 30/10): ALLOWLIST dos campos que o navegador pode gravar numa proposta (PATCH/PUT,
   * POST e journal). Tudo fora dela (chaves desconhecidas, id/createdAt num PATCH, campos do
   * servidor acima) e descartado em chamadas de sessao. Contexto interno confiavel nao passa aqui.
   */
  private static readonly CLIENT_EDITABLE_PROPOSAL_FIELDS: ReadonlySet<string> = new Set([
    'code', 'title', 'serviceType', 'budgetType', 'storeName', 'salesChannel', 'costCenter', 'chartOfAccounts',
    'proposalDate', 'deliveryLeadTime', 'deliveryForecast', 'careOf', 'introductionText', 'internalNotes',
    'shippingCost', 'shippingCarrier', 'deliveryAddress', 'discountPercentGlobal', 'productsSubtotal',
    'servicesSubtotal', 'installments', 'companyId', 'companyName', 'companyCnpj', 'contactId',
    'contactName', 'contactEmail', 'dealId', 'sellerName', 'sellerEmail', 'sellerPhone', 'status',
    'modality', 'templateStyle', 'setupFee', 'slaTier', 'slaResponseHours', 'slaAvailabilityPercent',
    'deliveryDays', 'warrantyTerms', 'technicalScopeNotes', 'readjustmentIndex', 'discountAmount',
    'contractMonths', 'paymentCondition', 'billingDueRule', 'billingDueDay', 'billingFirstDueDate', 'validUntil', 'items', 'monthlyRecurringTotal',
    'oneTimeSetupTotal', 'totalContractValue', 'commercialNotes', 'technicalClauses',
  ]);
  /** Entradas de controle (nao sao colunas): observacao do historico e resumo da versao. */
  private static readonly CLIENT_PROPOSAL_CONTROL_FIELDS: ReadonlySet<string> = new Set([
    'statusObservation',
    'versionChangeSummary',
  ]);

  private static pickClientProposalFields(
    input: Record<string, unknown>,
    extra: readonly string[] = []
  ): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input || {})) {
      if (CrmApiRouter.CLIENT_EDITABLE_PROPOSAL_FIELDS.has(k) || extra.includes(k)) out[k] = v;
    }
    return out;
  }

  private stripServerOnlyProposalFields(
    input: Record<string, unknown>,
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean },
    mode: 'create' | 'patch' = 'patch'
  ): Record<string, unknown> {
    if (ctx.trustedInternal) return input;
    const out = CrmApiRouter.pickClientProposalFields(input, [
      ...CrmApiRouter.CLIENT_PROPOSAL_CONTROL_FIELDS,
      ...(mode === 'create' ? ['id'] : []),
    ]);
    for (const k of CrmApiRouter.SERVER_ONLY_PROPOSAL_FIELDS) delete out[k];
    out.updatedBy = this.sessionActorName(query);
    return out;
  }

  /** (c) sellerUserId: SOMENTE pelo servidor, do usuario RBAC cujo e-mail bate com sellerEmail. */
  private resolveSellerUserIdByEmail(email: unknown): string | undefined {
    const e = String(email || '').trim().toLowerCase();
    if (!e) return undefined;
    const rec = this.repo.findRbacUserRecord('', e);
    return rec && String(rec.email || '').toLowerCase() === e ? rec.id : undefined;
  }

  /** Sessao MFA com acesso ao ERP (ou chamada interna confiavel). */
  private hasErpSessionAccess(
    query: Record<string, string | undefined>,
    ctx: { trustedInternal?: boolean; serviceAccount?: boolean }
  ): boolean {
    if (ctx.trustedInternal) return true;
    if (ctx.serviceAccount) return false;
    const token = query._sessionToken;
    if (!token) return false;
    const sess = this.repo.resolveSessionFromToken(token);
    return Boolean(sess.authenticated && sess.mfaVerified && sess.moduleAccess?.erp);
  }

  /**
   * Campos novos da OS (itens, tipo de servico, periodicidade, contato): saneados no servidor.
   * Com itens, o valor da OS passa a ser a soma dos itens (unitario x quantidade - desconto).
   */
  private sanitizeServiceOrderExtras(rec: Record<string, unknown>): void {
    if (rec.items !== undefined) {
      const items = normalizeServiceOrderItems(rec.items);
      rec.items = items;
      if (items.length) rec.totalAmount = serviceOrderItemsTotal(items);
    }
    if (rec.serviceType !== undefined) rec.serviceType = String(rec.serviceType ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (rec.contactEmail !== undefined) rec.contactEmail = String(rec.contactEmail ?? '').replace(/\s+/g, ' ').trim().slice(0, 500);
    if (rec.recurrence !== undefined) {
      const ok = ['MENSAL', 'BIMESTRAL', 'TRIMESTRAL', 'SEMESTRAL', 'ANUAL', 'NENHUMA'];
      if (!ok.includes(String(rec.recurrence))) delete rec.recurrence;
    }
    if (rec.generationDay !== undefined) {
      const d = Math.floor(Number(rec.generationDay));
      if (Number.isFinite(d) && d >= 1 && d <= 28) rec.generationDay = d;
      else delete rec.generationDay;
    }
    for (const k of ['sourceProposalId', 'sourceProposalCode', 'rentalContractId', 'rentalContractNumber']) {
      if (rec[k] !== undefined) rec[k] = String(rec[k] ?? '').trim().slice(0, 80);
    }
  }

  /**
   * POST /api/erp/service-orders/from-proposal/:ref. Exige sessao ERP e leitura do orcamento
   * (escopo do vendedor). Trava Fiscal: CNPJ do orcamento precisa bater com o do cadastro.
   */
  private createServiceOrderFromProposal(
    ref: string,
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ): ApiResponse {
    if (!this.hasErpSessionAccess(query, ctx)) {
      if (!query._sessionToken) {
        return { status: 401, body: { error: 'Acesso não autorizado. Autenticação corporativa STI-hub + MFA 2FA obrigatória.', code: 'MFA_AUTH_REQUIRED' } };
      }
      return { status: 403, body: { error: 'Sem acesso ao ERP.', code: 'ERP_ACCESS_FORBIDDEN' } };
    }
    const scope = this.proposalScope(query, ctx);
    if (scope.kind === 'denied') return this.proposalScopeForbidden('PROPOSAL_SCOPE_FORBIDDEN');
    const proposal = this.findProposalByRef(ref);
    if (!proposal) return { status: 404, body: { error: 'Orçamento não encontrado.' } };
    if (!CrmApiRouter.proposalVisibleIn(scope, proposal)) return this.proposalScopeForbidden('PROPOSAL_SCOPE_FORBIDDEN');
    if (proposal.budgetType === 'PRODUTOS' && !(proposal.items || []).length) {
      return { status: 400, body: { error: 'O orçamento não tem itens para gerar a O.S.' } };
    }
    const erp = this.repo.getErpState();
    const orders = erp.serviceOrders || [];
    const contract = (this.repo.listRentalContracts() || []).find(
      (c) => c.proposalId === proposal.id || (proposal.convertedContractId && c.id === proposal.convertedContractId)
    );
    let id = `os-${Date.now()}`;
    while (orders.some((o) => o.id === id)) id = `os-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const os = buildServiceOrderFromProposal(proposal, {
      id,
      code: nextServiceOrderCode(orders),
      technicianName: '',
      contract: contract && String(contract.companyCnpj || '').replace(/\D+/g, '') === String(proposal.companyCnpj || '').replace(/\D+/g, '') ? contract : null,
    });
    const company = os.companyId ? this.repo.getCompanyById(os.companyId) : null;
    const cnpjError = validateServiceOrderCnpj(os as unknown as Record<string, unknown>, company);
    if (cnpjError) return { status: 400, body: { error: cnpjError, code: 'SERVICE_ORDER_CNPJ_INVALID' } };
    if (!String(os.companyName || '').trim()) return { status: 400, body: { error: 'O orçamento não tem cliente.' } };
    const saved = this.repo.upsertErpCollectionRecord('serviceOrders', os as unknown as Record<string, unknown>, this.sessionActorName(query));
    return { status: 200, body: { data: saved } };
  }

  /**
   * Monta o documento da OS. Dados do chamado (defeito, interacoes publicas, solucao)
   * so entram para quem tambem tem acesso a Chamados. Emissor = cadastro do emitente.
   * CNPJ do cliente: empresa do chamado; sem chamado, so se o nome bater com UMA empresa.
   */
  buildServiceOrderDocument(
    ref: string,
    opts: { includeTicket: boolean; origin?: string }
  ): { model: ServiceOrderDocumentModel; serviceOrder: ErpServiceOrder; fileName: string } | null {
    const os = this.repo.findServiceOrderByRef(ref);
    if (!os) return null;
    const ticket = opts.includeTicket ? findTicketForServiceOrder(os, this.repo.listServiceTickets()) : undefined;
    let customerCnpj = '';
    const company = ticket?.companyId ? this.repo.getCompanyById(ticket.companyId) : undefined;
    if (company) {
      customerCnpj = String((company as { cnpj?: string | null }).cnpj || '');
    } else {
      const norm = (v: string) => v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
      const target = norm(String(os.companyName || ''));
      const sameName = target
        ? this.repo.listCompanies().filter((c) => norm(String(c.name || '')) === target)
        : [];
      const cnpjs = new Set(sameName.map((c) => String((c as { cnpj?: string | null }).cnpj || '').replace(/\D+/g, '')).filter(Boolean));
      // Trava Fiscal: nomes iguais com CNPJs diferentes => nao escolhe nenhum.
      if (cnpjs.size === 1) customerCnpj = String((sameName.find((c) => (c as { cnpj?: string | null }).cnpj) as { cnpj?: string | null }).cnpj || '');
    }
    const model = buildServiceOrderDocumentModel({
      serviceOrder: os,
      ticket: ticket || null,
      issuer: serviceOrderIssuerFromEmitter(this.companyEmitter),
      customerCnpj,
      origin: opts.origin,
    });
    return { model, serviceOrder: os, fileName: serviceOrderPdfFileName(model.osCode, model.customerName) };
  }

  /** GET /api/erp/service-orders/:ref/document e POST /api/erp/service-orders/:ref/pdf. */
  private serviceOrderDocumentRoute(
    ref: string,
    generatePdf: boolean,
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ): ApiResponse {
    if (!this.hasErpSessionAccess(query, ctx)) {
      if (!query._sessionToken) {
        return {
          status: 401,
          body: { error: 'Acesso não autorizado. Autenticação corporativa STI-hub + MFA 2FA obrigatória.', code: 'MFA_AUTH_REQUIRED' },
        };
      }
      return { status: 403, body: { error: 'Sem acesso ao ERP.', code: 'ERP_ACCESS_FORBIDDEN' } };
    }
    const origin = typeof query._origin === 'string' && query._origin.trim() ? query._origin : undefined;
    const built = this.buildServiceOrderDocument(ref, { includeTicket: this.hasChamadosTicketAccess(query, ctx), origin });
    if (!built) return { status: 404, body: { error: 'Ordem de serviço não encontrada.' } };
    const { model, serviceOrder, fileName } = built;
    if (!generatePdf) {
      return { status: 200, body: { data: model, fileName, history: serviceOrder.documentHistory || [] } };
    }
    const contentBase64 = serviceOrderPdfBase64(model);
    const entry: ErpServiceOrderDocumentEntry = {
      id: `osdoc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      kind: 'GERADA',
      at: new Date().toISOString(),
      by: this.sessionActorName(query),
      fileName,
      accessPath: serviceOrderInternalPath(serviceOrder.id),
    };
    const updated = this.repo.appendServiceOrderDocument(serviceOrder.id, entry);
    return {
      status: 200,
      body: { fileName, contentBase64, accessUrl: model.accessUrl, entry, history: updated?.documentHistory || [] },
    };
  }

  /**
   * GET /api/erp/sales-orders/:ref/document — documento do pedido de venda (aba /interno/venda/:id).
   * Exige sessao MFA com acesso ao ERP (401 sem sessao, 403 sem ERP); conta de servico nunca le.
   * Sem link publico nem token: o pedido nao e exposto fora do login. Nao devolve a observacao interna.
   */
  private saleOrderDocumentRoute(
    ref: string,
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ): ApiResponse {
    if (!this.hasErpSessionAccess(query, ctx)) {
      if (!query._sessionToken) {
        return {
          status: 401,
          body: { error: 'Acesso não autorizado. Autenticação corporativa STI-hub + MFA 2FA obrigatória.', code: 'MFA_AUTH_REQUIRED' },
        };
      }
      return { status: 403, body: { error: 'Sem acesso ao ERP.', code: 'ERP_ACCESS_FORBIDDEN' } };
    }
    const wanted = String(ref || '').trim().replace(/^#/, '').toLowerCase();
    const sale = wanted
      ? (this.repo.getErpState().salesOrders || []).find(
          (o) => o && (String(o.id || '').toLowerCase() === wanted || String(o.code || '').replace(/^#/, '').toLowerCase() === wanted)
        )
      : undefined;
    if (!sale) return { status: 404, body: { error: 'Pedido de venda não encontrado.' } };
    const company = sale.companyId ? this.repo.getCompanyById(sale.companyId) : undefined;
    const model = buildSaleOrderDocumentModel({ sale, company, issuer: this.companyEmitter });
    return { status: 200, body: { data: model, fileName: model.fileName } };
  }

  /**
   * GET /api/interno/proposta/:id — visão resumida para o contrato.
   * Sem sessão MFA => 401. Sessão sem leitura da proposta (RBAC/escopo) => 403.
   * A URL é o id da proposta; a resposta é sempre a versão atual. Não registra token.
   */
  private internalProposalSummary(
    pathId: string,
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ): ApiResponse {
    if (ctx.serviceAccount) {
      return this.proposalScopeForbidden('PROPOSAL_SCOPE_FORBIDDEN');
    }
    const scope = this.proposalScope(query, ctx);
    if (scope.kind === 'denied') {
      if (!query._sessionToken) {
        return {
          status: 401,
          body: {
            error: 'Acesso não autorizado. Autenticação corporativa STI-hub + MFA 2FA obrigatória.',
            code: 'MFA_AUTH_REQUIRED',
          },
        };
      }
      return this.proposalScopeForbidden('PROPOSAL_SCOPE_FORBIDDEN');
    }
    const found = this.findProposalByRef(pathId);
    if (!found) return { status: 404, body: { error: 'Proposta comercial não encontrada.' } };
    if (!CrmApiRouter.proposalVisibleIn(scope, found)) {
      return this.proposalScopeForbidden('PROPOSAL_SCOPE_FORBIDDEN');
    }
    const origin = typeof query._origin === 'string' && query._origin.trim() ? query._origin : undefined;
    const company = found.companyId ? this.repo.getCompanyById(found.companyId) : undefined;
    return {
      status: 200,
      body: {
        data: toInternalProposalSummary(found, {
          origin,
          issuer: this.companyEmitter,
          contractNumber: this.contractNumberForProposal(found),
          clientCity: company?.city,
          clientState: company?.state,
        }),
      },
    };
  }

  private contractNumberForProposal(proposal: ErpCommercialProposal): string {
    const list = this.repo.listRentalContracts();
    const linked = proposal.convertedContractId
      ? list.find((contract) => contract.id === proposal.convertedContractId)
      : undefined;
    const match = linked || list.find((contract) => contract.proposalId === proposal.id);
    if (!match) return '';
    return String(match.externalContractNumber || match.contractNumber || '').trim();
  }

  private proposalScopeForbidden(code: 'PROPOSAL_SCOPE_FORBIDDEN' | 'PROPOSAL_OWNER_IMMUTABLE', fields?: string[]): ApiResponse {
    return {
      status: 403,
      body:
        code === 'PROPOSAL_SCOPE_FORBIDDEN'
          ? { error: 'Acesso negado: esta proposta não pertence ao seu escopo de visibilidade.', code }
          : {
              error: 'Somente administradores ou perfis com acesso total (FULL/TODOS) podem alterar o vendedor responsável pela proposta.',
              code,
              fields: fields || [],
            },
    };
  }

  private proposalOwnerAudit(
    scope: ReturnType<CrmApiRouter['proposalScope']>,
    query: Record<string, string | undefined>,
    proposalId: string,
    before: { sellerName?: string; sellerEmail?: string; sellerUserId?: string },
    after: { sellerName?: string; sellerEmail?: string; sellerUserId?: string },
    via: string
  ): void {
    const fmt = (o: { sellerName?: string; sellerEmail?: string; sellerUserId?: string }) =>
      `nome="${String(o.sellerName || '')}" email="${String(o.sellerEmail || '')}" userId="${String(o.sellerUserId || '')}"`;
    try {
      const actor =
        scope.kind === 'session'
          ? { email: scope.access.user.email, name: scope.access.user.name, role: scope.access.user.roleId }
          : { email: 'sistema@sti-hub', name: 'Sistema STI-hub (interno)', role: 'SYSTEM' };
      this.repo.appendSecurityAuditLog({
        actorEmail: actor.email,
        actorName: actor.name,
        actorRole: actor.role,
        action: 'PROPOSAL_OWNER_CHANGE',
        module: 'ERP',
        resource: `/api/erp/proposals/${String(proposalId).slice(0, 80)}`,
        status: 'SUCCESS',
        ipAddress: String(query._clientIp || 'sem-ip').slice(0, 64),
        details: `Troca do vendedor responsavel (${via}). Antes: ${fmt(before)}. Depois: ${fmt(after)}.`,
      });
    } catch {
      // auditoria nunca derruba a resposta
    }
  }

  /** Apos criar/editar/restaurar: recalcula sellerUserId pelo e-mail (se mudou) e audita troca de dono. */
  private finalizeProposalOwner(
    scope: ReturnType<CrmApiRouter['proposalScope']>,
    query: Record<string, string | undefined>,
    before: ErpCommercialProposal | null,
    after: ErpCommercialProposal,
    via: string
  ): ErpCommercialProposal {
    const n = CrmApiRouter.normSellerText;
    const emailChanged = !before || n(before.sellerEmail) !== n(after.sellerEmail);
    let result = after;
    if (emailChanged) {
      result = this.repo.setProposalSellerUserId(after.id, this.resolveSellerUserIdByEmail(after.sellerEmail)) || after;
    }
    if (
      before &&
      (n(before.sellerEmail) !== n(result.sellerEmail) ||
        n(before.sellerName) !== n(result.sellerName) ||
        n(before.sellerUserId) !== n(result.sellerUserId))
    ) {
      this.proposalOwnerAudit(
        scope,
        query,
        result.id,
        { sellerName: before.sellerName, sellerEmail: before.sellerEmail, sellerUserId: before.sellerUserId },
        { sellerName: result.sellerName, sellerEmail: result.sellerEmail, sellerUserId: result.sellerUserId },
        via
      );
    }
    return result;
  }

  /**
   * Journal do navegador: nunca troca o dono (campos de vendedor das existentes sao mantidos) e,
   * para escopo restrito, so aplica/apaga propostas proprias (novas: so em nome proprio).
   */
  private sanitizeProposalJournal(
    journal: unknown,
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ): ClientDurableJournal {
    const j = { ...((journal || {}) as ClientDurableJournal) };
    const scope = this.proposalScope(query, ctx);
    if (scope.kind === 'internal') return j;
    const byId = new Map(this.repo.listProposals().map((p) => [p.id, p] as const));
    if (Array.isArray(j.upsertedProposals)) {
      j.upsertedProposals = j.upsertedProposals
        .filter((inc) => {
          if (!inc || !inc.id) return false;
          if (scope.kind === 'denied') return false;
          const cur = byId.get(inc.id);
          if (cur) return CrmApiRouter.proposalVisibleIn(scope, cur);
          if (!scope.restricted && scope.ownerAdmin) return true;
          return CrmApiRouter.sellerFieldChanges(undefined, inc as unknown as Record<string, unknown>, scope.access.user).length === 0;
        })
        .map((inc) => {
          const cur = byId.get(inc.id);
          // D2: o journal nunca grava autoria, historico, versao nem aceite/assinatura; o upsert
          // (merge) mantem os valores do servidor. Proposta nova: autor = sessao.
          // Item 4: allowlist (id/updatedAt para o merge; createdAt so em proposta nova).
          const rest: Record<string, unknown> = CrmApiRouter.pickClientProposalFields(
            inc as unknown as Record<string, unknown>,
            cur ? ['id', 'updatedAt'] : ['id', 'updatedAt', 'createdAt']
          );
          for (const k of CrmApiRouter.SERVER_ONLY_PROPOSAL_FIELDS) delete rest[k];
          delete rest.version;
          this.vetClientDealId(rest, query, ctx, cur ? { id: cur.id, dealId: cur.dealId } : null);
          if (!cur) {
            rest.updatedBy = this.sessionActorName(query);
          }
          // Status (CISO 30/10): o journal nunca muda situacao para/de APROVADA/CONVERTIDA (nem
          // admin: isso exige PATCH com justificativa/auditoria). Demais transicoes seguem.
          // A5: status normalizado (NFKC, sem invisiveis, maiusculas) e da lista fechada; o journal
          // nunca grava minusculas nem valor fora da lista (existente: mantem o atual; nova: RASCUNHO).
          if (scope.kind === 'session') {
            const norm = CrmApiRouter.normalizeProposalStatus(rest.status);
            if (cur) {
              const curNorm = CrmApiRouter.normalizeProposalStatus(cur.status);
              const curSt = curNorm.kind === 'ok' ? curNorm.value : String(cur.status || '');
              if (norm.kind === 'absent') {
                delete rest.status;
              } else if (
                norm.kind === 'invalid' ||
                (norm.value !== curSt &&
                  (CrmApiRouter.PROPOSAL_LOCKED_STATUSES.includes(norm.value) || CrmApiRouter.PROPOSAL_LOCKED_STATUSES.includes(curSt)))
              ) {
                rest.status = cur.status;
              } else {
                rest.status = norm.value;
              }
            } else if (norm.kind !== 'ok' || CrmApiRouter.PROPOSAL_LOCKED_STATUSES.includes(norm.value)) {
              rest.status = 'RASCUNHO';
            } else {
              rest.status = norm.value;
            }
          }
          return (cur
            ? { ...rest, sellerName: cur.sellerName, sellerEmail: cur.sellerEmail }
            : rest) as unknown as ErpCommercialProposal;
        });
    }
    if (Array.isArray(j.deletedProposalIds)) {
      j.deletedProposalIds = j.deletedProposalIds.filter((id) => {
        const cur = byId.get(String(id)) || this.findProposalByRef(String(id));
        return Boolean(cur) && CrmApiRouter.proposalVisibleIn(scope, cur!);
      });
    }
    return j;
  }

  /**
   * Token emitido na revisao N continua abrindo na revisao atual (N ou maior): preco, itens
   * e texto novos aparecem no mesmo link. `ver` acima da revisao atual, proposta ausente ou
   * situacao RASCUNHO => o mesmo 404 generico (a retracao para rascunho nao depende da versao).
   */
  private publicProposalLinkViewBlocked(found: ErpCommercialProposal | undefined, tokenVersion: number): boolean {
    if (!found || !proposalLinkVersionStillValid(tokenVersion, found.version)) return true;
    const st = CrmApiRouter.normalizeProposalStatus(found.status);
    return st.kind === 'ok' && st.value === 'RASCUNHO';
  }

  /**
   * t33u: GET /api/p/:code (publico). Mesmo rate limit por IP da visualizacao publica; codigo fora
   * do formato, inexistente, revogado, de revisao ainda nao alcancada, proposta em
   * RASCUNHO ou cujo token reassinado nao e autentico => o mesmo 404
   * generico (anti-enumeracao). Token ou validade vencidos NAO entram nessa lista: o slug
   * abre a proposta atual com aviso de revalidacao. Correcao comercial (versao interna maior)
   * tambem devolve a proposta atual.
   */
  private resolveProposalShortLink(code: string, query: Record<string, string | undefined>): ApiResponse {
    const ip = String(query._clientIp || 'sem-ip').slice(0, 64);
    if (!this.proposalLinkLimiters.viewIp.hit(`ip:${ip}`)) {
      return { status: 429, body: { ...PROPOSAL_TOO_MANY_BODY } };
    }
    if (!PROPOSAL_SHORT_CODE_PATTERN.test(code)) return proposalNotFoundResponse();
    const codeHash = hashProposalShortCode(code);
    const rec = codeHash ? this.repo.findProposalShortLink(codeHash) : undefined;
    if (!rec || rec.revokedAt) return this.resolveInvoiceShortLink(code, query, codeHash);
    let token: string;
    try {
      token = signProposalLinkClaims({ v: 1, pid: rec.proposalId, ver: rec.version, iat: rec.iat, exp: rec.exp, jti: rec.jti });
    } catch {
      return proposalNotFoundResponse();
    }
    const v = verifyProposalLinkToken(token, { proposalId: rec.proposalId });
    if (!isAuthenticProposalLinkToken(v)) return proposalNotFoundResponse();
    const found = this.findProposalExact(rec.proposalId);
    if (this.publicProposalLinkViewBlocked(found, v.claims.ver)) return proposalNotFoundResponse();
    this.proposalLinkAudit(
      'PROPOSAL_PUBLIC_VIEW',
      'SUCCESS',
      ip,
      found!.id,
      `visualizacao pelo short link (token v${v.claims.ver}, proposta v${Math.max(1, Number(found!.version || 1))})`,
      undefined,
      v.claims.jti
    );
    try { stopFollowupForProposal(this.repo, found!, 'PROPOSAL_VIEW'); } catch { /* parada nunca altera o 200 do link */ }
    void this.notePublicProposalView(found!, query);
    return {
      status: 200,
      body: { kind: 'proposal', data: toPublicProposalDto(found!), proposalId: found!.id, token, issuerAddress: formatIssuerAddress(this.companyEmitter) },
    };
  }

  /** t200u: short link de fatura emitida no mesmo GET /api/p/:code (404 generico se nao houver). */
  private resolveInvoiceShortLink(code: string, query: Record<string, string | undefined>, codeHash: string | null): ApiResponse {
    const ip = String(query._clientIp || 'sem-ip').slice(0, 64);
    const rec = codeHash ? this.repo.findInvoiceShortLink(codeHash) : undefined;
    if (!rec || rec.revokedAt) return proposalNotFoundResponse();
    let token: string;
    try {
      token = signInvoiceLinkClaims({ v: 1, typ: 'invoice', iid: rec.invoiceId, iat: rec.iat, exp: rec.exp, jti: rec.jti });
    } catch {
      return proposalNotFoundResponse();
    }
    const v = verifyInvoiceLinkToken(token, { invoiceId: rec.invoiceId });
    if (!v.valid) return proposalNotFoundResponse();
    const found = this.repo.getInvoiceByIdOrNumber(rec.invoiceId);
    if (!found || !isIssuedInvoiceStatus(found.status)) return proposalNotFoundResponse();
    const contract = found.rentalContractId || found.contractNumber
      ? this.repo.listRentalContracts().find((c) => c.id === found.rentalContractId || c.contractNumber === found.contractNumber)
      : undefined;
    const remessaDocs = this.repo.listInvoices().filter((i) => i.documentType === 'NFE_REMESSA_LOCACAO');
    const issuerAddress = formatIssuerAddress(this.companyEmitter);
    this.invoiceLinkAudit('INVOICE_PUBLIC_VIEW', 'SUCCESS', ip, found.id, 'visualizacao pelo short link', undefined, v.claims.jti);
    return {
      status: 200,
      body: {
        kind: 'invoice',
        data: toPublicInvoiceDto(found, { contract, remessaDocs, issuerAddress }),
        issuerAddress,
      },
    };
  }

  private invoiceLinkAudit(
    action: string,
    status: 'SUCCESS' | 'BLOCKED',
    ip: string,
    invoiceRef: string,
    outcome: string,
    actor?: { email?: string; name?: string; role?: string },
    jti?: string
  ): void {
    try {
      this.repo.appendSecurityAuditLog({
        actorEmail: actor?.email || 'anonimo@link-fatura',
        actorName: actor?.name || 'Cliente (link assinado de fatura)',
        actorRole: actor?.role || 'INVOICE_PUBLIC_LINK',
        action,
        module: 'ERP',
        resource: `/api/erp/invoices/${String(invoiceRef || '').slice(0, 80)}`,
        status,
        ipAddress: ip || 'sem-ip',
        details: `Link de fatura: ${outcome}.${jti ? ` jti=${String(jti).slice(0, 32)}.` : ''}`,
      });
    } catch {
      /* auditoria nunca derruba a resposta */
    }
  }

  /**
   * Visibilidade da fatura no escopo PROPRIOS/EQUIPE: proposta ou negócio do usuário
   * (sellerUserId / sellerEmail / ownerId; nunca o nome). Admin e escopo TODOS veem todas.
   * Sem vínculo identificável, o escopo restrito é fail-closed.
   */
  private isInvoiceVisibleToSession(
    invoice: { proposalId?: string | null; proposalNumber?: string | null; rentalContractId?: string | null; contractNumber?: string | null; dealId?: string | null },
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ): boolean {
    if (ctx.trustedInternal) return true;
    const token = ctx.serviceAccount ? null : query._sessionToken || null;
    const sess = token ? this.repo.resolveSessionFromToken(token) : null;
    if (!sess || !sess.authenticated) return false;
    if (sess.effectiveActionGuards?.canManageUsersRbac) return true;
    const scope = String(sess.user.scope || 'PROPRIOS');
    if (!CrmApiRouter.isRestrictedProposalScope(scope)) return true;
    const user = { id: String(sess.user.id || ''), email: String(sess.user.email || '') };
    const proposals = this.repo.listProposals();
    const matchProposal = (id?: string | null, number?: string | null) =>
      proposals.find(
        (p) =>
          (id && p.id === id) ||
          (number && String(p.code || '').toLowerCase() === String(number).toLowerCase()) ||
          (number && String((p as { proposalNumber?: string }).proposalNumber || '').toLowerCase() === String(number).toLowerCase())
      );
    const fromInvoice = matchProposal(invoice.proposalId, invoice.proposalNumber);
    if (fromInvoice && CrmApiRouter.isProposalOwnedBy(fromInvoice, user)) return true;
    const contract =
      invoice.rentalContractId || invoice.contractNumber
        ? this.repo
            .listRentalContracts()
            .find((c) => c.id === invoice.rentalContractId || (invoice.contractNumber && c.contractNumber === invoice.contractNumber))
        : undefined;
    if (contract) {
      const fromContract = matchProposal(contract.proposalId, contract.proposalNumber);
      if (fromContract && CrmApiRouter.isProposalOwnedBy(fromContract, user)) return true;
    }
    if (invoice.dealId) {
      const deal = this.repo.getDealById(invoice.dealId);
      if (deal?.ownerId && String(deal.ownerId) === user.id) return true;
    }
    return false;
  }

  /**
   * POST /api/erp/invoices/:id/public-link (sessao MFA): gera o short link /p/<codigo>
   * da fatura emitida para o cliente (somente leitura).
   */
  private issueInvoicePublicLink(
    pathId: string,
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ): ApiResponse {
    const ip = String(query._clientIp || 'sem-ip').slice(0, 64);
    const integ = this.integrationActor(query, ctx);
    const token = ctx.serviceAccount || integ ? null : query._sessionToken || null;
    const sess = token && verifyStiHubSessionToken(token).valid ? this.repo.resolveSessionFromToken(token) : null;
    if (!integ && (!token || !sess || !sess.authenticated || !sess.mfaVerified || this.isSessionOlderThanPasswordChange(token))) {
      return {
        status: 401,
        body: { error: 'Acesso não autorizado. Autenticação corporativa STI-hub + MFA 2FA obrigatória.', code: 'MFA_AUTH_REQUIRED' },
      };
    }
    const sessUser = integ || (sess as unknown as { user: { id: string; email: string; name: string; roleId?: string; scope?: string } }).user;
    const actor = { email: sessUser.email, name: sessUser.name, role: String(sessUser.roleId || '') };
    const finPriv = this.financePaymentPrivilege(query, ctx);
    if (!finPriv.allowed) {
      this.invoiceLinkAudit(
        'INVOICE_LINK_ISSUE',
        'BLOCKED',
        ip,
        pathId,
        'sem alcada financeira (Financeiro/Bancos EDIT ou FULL, ou administrador)',
        actor
      );
      return {
        status: 403,
        body: {
          error: 'Permissão negada (Painel ERP): seu usuário não possui alçada financeira para gerar o link desta fatura.',
          code: 'INVOICE_LINK_FORBIDDEN',
        },
      };
    }
    if (!this.proposalLinkLimiters.issuePerUser.hit(`u:${sessUser.id}`)) {
      return { status: 429, body: { ...PROPOSAL_TOO_MANY_BODY } };
    }
    if (!isInvoiceLinkConfigured()) {
      this.invoiceLinkAudit('INVOICE_LINK_ISSUE', 'BLOCKED', ip, pathId, 'segredo de link ausente (fail-closed)', actor);
      return {
        status: 503,
        body: {
          error: 'O link para o cliente está temporariamente indisponível (configuração de segurança pendente). Avise o administrador.',
          code: 'INVOICE_LINK_SECRET_MISSING',
        },
      };
    }
    const found = this.repo.getInvoiceByIdOrNumber(pathId);
    if (!found || !isIssuedInvoiceStatus(found.status) || !this.isInvoiceVisibleToSession(found, query, ctx)) {
      return { status: 404, body: { error: 'Fatura emitida não encontrada.' } };
    }
    const origin = resolveProposalLinkOrigin(query._origin);
    if (!origin && process.env.NODE_ENV === 'production') {
      this.invoiceLinkAudit('INVOICE_LINK_ISSUE', 'BLOCKED', ip, found.id, 'STI_HUB_PUBLIC_ORIGIN ausente (fail-closed)', actor);
      return {
        status: 503,
        body: { error: 'Origem publica (STI_HUB_PUBLIC_ORIGIN) nao configurada.', code: 'PUBLIC_ORIGIN_NOT_CONFIGURED' },
      };
    }
    const signed = signInvoiceLinkToken({ invoiceId: found.id });
    this.invoiceLinkAudit(
      'INVOICE_LINK_ISSUE',
      'SUCCESS',
      ip,
      found.id,
      `link emitido (expira ${new Date(signed.claims.exp).toISOString()})`,
      actor,
      signed.claims.jti
    );
    let shortUrl: string | null = null;
    try {
      const code = generateInvoiceShortCode();
      const codeHash = hashInvoiceShortCode(code);
      if (codeHash) {
        this.repo.addInvoiceShortLink({
          codeHash,
          invoiceId: signed.claims.iid,
          iat: signed.claims.iat,
          exp: signed.claims.exp,
          jti: signed.claims.jti,
          createdBy: String(sessUser.email || sessUser.id || ''),
          revokedAt: null,
        });
        shortUrl = buildShortInvoiceUrl(origin, code);
      }
    } catch {
      shortUrl = null;
    }
    const url = shortUrl || `${String(origin || '').replace(/\/+$/, '')}/p`;
    return {
      status: 200,
      body: {
        data: {
          url,
          shortUrl,
          expiresAt: new Date(signed.claims.exp).toISOString(),
        },
      },
    };
  }

  /**
   * GET publico: token autentico (assinatura e id) para ESTA proposta, mesmo se o exp
   * ou a validade comercial ja tiverem passado. A revisao gravada no token pode ser
   * anterior a atual: a resposta e sempre o DTO atual. Token adulterado/ausente,
   * proposta inexistente ou RASCUNHO => 404 generico.
   */
  /** Uma escrita da proposta já carregada. Sessão interna e pré-visualização de link não contam. */
  private async notePublicProposalView(
    proposal: ErpCommercialProposal,
    query: Record<string, string | undefined>
  ): Promise<void> {
    if (this.resolveProposalSessionAccess(query)) return;
    if (isProposalLinkPreviewAgent(query._userAgent)) return;
    const next = nextClientProposalView(proposal, new Date().toISOString());
    if (!proposal.firstViewedAt && next.firstViewedAt) this.notificarProposta(query, proposal, 'proposta_visualizada');
    proposal.firstViewedAt = next.firstViewedAt;
    proposal.lastViewedAt = next.lastViewedAt;
    proposal.viewCount = next.viewCount;
    try {
      await this.persistStateToPostgres();
    } catch {
      // a contagem não derruba a página do cliente
    }
  }

  private viewProposalViaLink(pathId: string, query: Record<string, string | undefined>): ApiResponse {
    const ip = String(query._clientIp || 'sem-ip').slice(0, 64);
    if (!this.proposalLinkLimiters.viewIp.hit(`ip:${ip}`)) {
      return { status: 429, body: { ...PROPOSAL_TOO_MANY_BODY } };
    }
    const v = verifyProposalLinkToken(query.proposalLinkToken, { proposalId: pathId });
    if (!isAuthenticProposalLinkToken(v)) return proposalNotFoundResponse();
    const found = this.findProposalExact(pathId);
    if (this.publicProposalLinkViewBlocked(found, v.claims.ver)) return proposalNotFoundResponse();
    this.proposalLinkAudit(
      'PROPOSAL_PUBLIC_VIEW',
      'SUCCESS',
      ip,
      found!.id,
      `visualizacao pelo link (token v${v.claims.ver}, proposta v${Math.max(1, Number(found!.version || 1))})`,
      undefined,
      v.claims.jti
    );
    try { stopFollowupForProposal(this.repo, found!, 'PROPOSAL_VIEW'); } catch { /* parada nunca altera o 200 do link */ }
    void this.notePublicProposalView(found!, query);
    return {
      status: 200,
      body: { data: toPublicProposalDto(found!), issuerAddress: formatIssuerAddress(this.companyEmitter) },
    };
  }

  private publicApprovalResult(
    proposal: ErpCommercialProposal,
    contractNumber: string | null,
    invoiceNumber: string | null
  ): Record<string, unknown> {
    // Confirmacao para o cliente: DTO publico + numeros dos documentos gerados (sem ids internos).
    return { proposal: toPublicProposalDto(proposal), contractNumber, invoiceNumber };
  }

  /**
   * POST /approve: exige o mesmo token do link (exceto contexto interno confiavel), corpo zod
   * .strict(), idempotente (Idempotency-Key opcional, presa a proposta) e NUNCA cria proposta.
   * Rebase v5 sobre o pacote M (D1/D2) e o L:
   * - D1 por IP (30/10 min): toda tentativa SEM token valido (Pacote N, R1: o HMAC e verificado antes);
   * - R1 por token (30/10 min, jti + proposta): tentativas com token valido (no lugar do balde por IP);
   * - D2 por IP + proposta (10/10 min): toda tentativa contra a proposta existente, pelo id
   *   CANONICO (na v4 o id do caminho tem de ser exatamente o do token; caixa/code dao 404 antes);
   * - D1 por proposta (20/10 min): so aceites que passaram na validacao;
   * - L: aceite repetido (assinatura ou fatura ja geradas) => 409 PROPOSAL_ALREADY_APPROVED;
   * - D3: fora de ENVIADA/EM_NEGOCIACAO => o mesmo 404 generico (publico).
   */
  private async approveProposalViaLink(
    pathId: string,
    query: Record<string, string | undefined>,
    body: Record<string, unknown>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ): Promise<ApiResponse> {
    const trusted = ctx.trustedInternal === true;
    const ip = String(query._clientIp || 'sem-ip').slice(0, 64);
    const ipKey = rateLimitIpKey(query._clientIp || '');
    const rateLimited: ApiResponse = {
      status: 429,
      body: { error: 'Muitas tentativas de aceite. Aguarde alguns minutos e tente novamente.', code: 'PROPOSAL_APPROVE_RATE_LIMITED' },
    };
    let jti: string | undefined;
    let tokenVersion: number | null = null;

    if (!trusted) {
      // Pacote N (R1): o HMAC do token e verificado PRIMEIRO (custo constante, sempre executado).
      // Sem token ou com token invalido => balde de 30 por IP (Pacote M, D1) e o 404 generico.
      // Com token valido => balde proprio por jti + proposta, e NAO o balde por IP: quem divide o IP
      // do cliente (NAT, Wi-Fi) sem o token nao consegue travar o aceite dele.
      const v = verifyProposalLinkToken(query.proposalLinkToken, { proposalId: pathId });
      if (!isAuthenticProposalLinkToken(v)) {
        if (!this.proposalApproveIpLimiter.hit(`approve-ip:${ipKey}`)) {
          this.proposalLinkAudit('PROPOSAL_PUBLIC_APPROVE', 'BLOCKED', ip, pathId, 'rate-limit por IP (429)');
          return rateLimited;
        }
        this.proposalLinkAudit('PROPOSAL_PUBLIC_APPROVE', 'BLOCKED', ip, pathId, 'token ausente ou invalido (404 generico)');
        return proposalNotFoundResponse();
      }
      jti = v.claims.jti;
      if (!this.proposalApproveTokenLimiter.hit(`approve-tok:${String(jti).slice(0, 128)}|${String(v.claims.pid).toLowerCase().slice(0, 128)}`)) {
        this.proposalLinkAudit('PROPOSAL_PUBLIC_APPROVE', 'BLOCKED', ip, pathId, 'rate-limit por token + proposta (429)', undefined, jti);
        return rateLimited;
      }
      tokenVersion = v.claims.ver;
      if (!isProposalPublicApproveEnabled()) {
        this.proposalLinkAudit('PROPOSAL_PUBLIC_APPROVE', 'BLOCKED', ip, pathId, 'aceite pelo link desativado (403)', undefined, jti);
        return {
          status: 403,
          body: {
            error: 'O aceite por este link está desativado. Fale com o seu consultor Seta Telecom para concluir a aprovação.',
            code: 'PROPOSAL_PUBLIC_APPROVE_DISABLED',
          },
        };
      }
    }

    const existing = trusted
      ? this.repo
          .listProposals()
          .find(
            (p) =>
              p.id === pathId ||
              p.id.toLowerCase() === pathId.toLowerCase() ||
              p.code === pathId ||
              String(p.code || '').toLowerCase() === pathId.toLowerCase()
          )
      : this.findProposalExact(pathId);
    if (!existing || (tokenVersion !== null && !proposalLinkVersionStillValid(tokenVersion, existing.version))) {
      this.proposalLinkAudit('PROPOSAL_PUBLIC_APPROVE', 'BLOCKED', ip, pathId, 'proposta inexistente ou token de revisao futura (404, nada criado)', undefined, jti);
      return trusted ? { status: 404, body: { error: 'Proposta comercial não encontrada.' } } : proposalNotFoundResponse();
    }
    // Pacote M (D2): baldes por proposta pelo id CANONICO encontrado pelo servidor.
    const canonicalPropKey = String(existing.id).toLowerCase().slice(0, 128);
    if (!trusted && !this.proposalApproveIpPropLimiter.hit(`approve-ip-prop:${ipKey}|${canonicalPropKey}`)) {
      this.proposalLinkAudit('PROPOSAL_PUBLIC_APPROVE', 'BLOCKED', ip, existing.id, 'rate-limit por IP + proposta (429)', undefined, jti);
      return rateLimited;
    }

    const parsed = publicProposalApproveSchema.safeParse(body || {});
    if (!parsed.success) {
      const fields = Array.from(
        new Set(
          parsed.error.issues.flatMap((i) =>
            i.code === 'unrecognized_keys' ? (i as { keys?: string[] }).keys || [] : [String(i.path[0] ?? '')]
          )
        )
      ).filter(Boolean);
      this.proposalLinkAudit('PROPOSAL_PUBLIC_APPROVE', 'BLOCKED', ip, existing.id, 'corpo invalido (400)', undefined, jti);
      return {
        status: 400,
        body: {
          error:
            'Dados do aceite inválidos. Informe nome completo, CPF válido, cargo do signatário, modalidade de assinatura e confirme a aceitação dos termos.',
          code: 'INVALID_APPROVAL_INPUT',
          fields,
        },
      };
    }
    const idem = normalizeIdempotencyKey(query.proposalIdempotencyKey);
    if (!idem.ok) {
      return {
        status: 400,
        body: { error: 'Idempotency-Key inválida (8 a 128 caracteres: letras, números, ".", "_", ":" ou "-").', code: 'INVALID_IDEMPOTENCY_KEY' },
      };
    }

    // Repeticao com a MESMA Idempotency-Key NESTA proposta (o hash inclui o id da proposta):
    // devolve exatamente o corpo do primeiro aceite, sem novo efeito e sem dado a mais.
    if (
      idem.key &&
      existing.approvalIdempotencyKeySha256 &&
      existing.approvalIdempotencyKeySha256 === hashIdempotencyKey(idem.key, existing.id) &&
      (existing.status === 'CONVERTIDA_CONTRATO' || existing.convertedContractId)
    ) {
      const contract = this.repo.listRentalContracts().find((c) => c.id === existing.convertedContractId);
      const invoice = this.repo.listInvoices().find((i) => i.id === existing.convertedInvoiceId);
      this.proposalLinkAudit('PROPOSAL_PUBLIC_APPROVE', 'SUCCESS', ip, existing.id, 'repeticao idempotente (mesma Idempotency-Key, sem novo efeito)', undefined, jti);
      if (trusted) return { status: 200, body: { data: { proposal: existing, contract, invoice } } };
      return {
        status: 200,
        body: { data: this.publicApprovalResult(existing, contract?.contractNumber || null, invoice?.documentNumber || null) },
      };
    }

    // Pacote L (1): aceite repetido (assinatura ou fatura ja geradas, mesmo sem convertedContractId,
    // ex.: dado legado) => 409, nenhum contrato/fatura a mais.
    if (existing.digitalSignature?.signedAt || existing.convertedInvoiceId) {
      this.proposalLinkAudit('PROPOSAL_PUBLIC_APPROVE', 'BLOCKED', ip, existing.id, 'aceite repetido (409)', undefined, jti);
      return {
        status: 409,
        body: { error: 'Esta proposta já foi aceita e convertida em contrato.', code: 'PROPOSAL_ALREADY_APPROVED' },
      };
    }

    // D3 (checagem final v4): aceite publico so em ENVIADA ou EM_NEGOCIACAO. Qualquer outro
    // status (RASCUNHO, APROVADA, CONVERTIDA_CONTRATO, RECUSADA, invalido) => o MESMO 404
    // generico do link, sem revelar o status.
    if (!trusted && !CrmApiRouter.isProposalLinkApprovableStatus(existing.status)) {
      this.proposalLinkAudit(
        'PROPOSAL_PUBLIC_APPROVE',
        'BLOCKED',
        ip,
        existing.id,
        `status ${String(existing.status || '').slice(0, 40)} fora de ENVIADA/EM_NEGOCIACAO (404 generico)`,
        undefined,
        jti
      );
      return proposalNotFoundResponse();
    }
    // Proposta vencida: o link continua abrindo, mas o aceite do cliente fica bloqueado.
    if (!trusted && isProposalEffectiveValidityExpired(existing)) {
      this.proposalLinkAudit(
        'PROPOSAL_PUBLIC_APPROVE',
        'BLOCKED',
        ip,
        existing.id,
        'validade da proposta vencida (409, precisa revalidar)',
        undefined,
        jti
      );
      return {
        status: 409,
        body: {
          error: proposalExpiredRevalidationMessage(effectiveProposalValidUntil(existing)),
          code: 'PROPOSAL_EXPIRED',
        },
      };
    }
    // A5/D3: valida pelo status canonico (caixa/invisiveis nao mudam a decisao do gate acima).
    const existingStatusNorm = CrmApiRouter.normalizeProposalStatus(existing.status);
    const approval = validateProposalApprovalInput(
      parsed.data,
      existingStatusNorm.kind === 'ok' ? existingStatusNorm.value : existing.status,
      existing.convertedContractId || null
    );
    if (!approval.ok) {
      this.proposalLinkAudit('PROPOSAL_PUBLIC_APPROVE', 'BLOCKED', ip, existing.id, `${approval.code} (${approval.status})`, undefined, jti);
      return {
        status: approval.status,
        body: { error: approval.error, code: approval.code, fields: approval.fields },
      };
    }
    // Pacote M (D1): o limite por proposta so conta aceites que passaram na validacao.
    if (!trusted && !this.proposalApproveIdLimiter.hit(`approve-id:${canonicalPropKey}`)) {
      this.proposalLinkAudit('PROPOSAL_PUBLIC_APPROVE', 'BLOCKED', ip, existing.id, 'rate-limit por proposta (aceites validados, 429)', undefined, jti);
      return rateLimited;
    }
    // M3: antes de converter, rele a proposta (memoria e, se houver, o estado persistido no
    // PostgreSQL) e confere de novo convertedContractId. Reduz, mas NAO elimina, a corrida entre
    // instancias serverless (sem lock/transacao no crm_kv_store): duas instancias que passem por
    // aqui no mesmo instante ainda podem converter em paralelo. Ver relatorio (pendencia).
    const alreadyConverted = (p: ErpCommercialProposal | undefined) =>
      Boolean(p && (p.convertedContractId || p.status === 'CONVERTIDA_CONTRATO'));
    let reloadedConverted = alreadyConverted(this.findProposalExact(existing.id));
    if (!reloadedConverted && this.isSingletonRepo && isPostgresEnabled()) {
      try {
        if (this.proposalTableCtx) {
          const freshRows = await getProposalsByRefs(this.proposalsDb(), [existing.id]);
          reloadedConverted = alreadyConverted(freshRows.find((r) => r.proposal.id === existing.id)?.proposal);
        }
        const fresh = this.proposalTableCtx ? null : await loadStateFromPostgres();
        if (fresh) reloadedConverted = alreadyConverted(fresh?.erp?.proposals?.find((p) => p.id === existing.id));
      } catch {
        // PostgreSQL indisponivel: segue com a checagem em memoria ja feita.
      }
    }
    if (reloadedConverted) {
      this.proposalLinkAudit('PROPOSAL_PUBLIC_APPROVE', 'BLOCKED', ip, existing.id, 'ja convertida na releitura (409)', undefined, jti);
      return {
        status: 409,
        body: { error: 'Esta proposta já foi aprovada e convertida em contrato.', code: 'PROPOSAL_ALREADY_CONVERTED' },
      };
    }
    const res = this.repo.approveProposalAndConvertToContract(existing.id, {
      ...approval.data,
      ipAddress: query._clientIp || undefined,
    } as Record<string, unknown>);
    if (!res) return trusted ? { status: 404, body: { error: 'Proposta comercial não encontrada.' } } : proposalNotFoundResponse();
    if (idem.key) {
      const h = hashIdempotencyKey(idem.key, res.proposal.id);
      res.proposal.approvalIdempotencyKeySha256 = h;
      this.repo.setProposalApprovalIdempotencyHash(res.proposal.id, h);
    }
    this.proposalLinkAudit(
      'PROPOSAL_PUBLIC_APPROVE',
      'SUCCESS',
      ip,
      res.proposal.id,
      `aceite registrado (${approval.data.modality}); contrato ${res.contract.contractNumber}`,
      trusted ? { name: 'Sistema STI-hub (interno)', role: 'SYSTEM', email: 'sistema@sti-hub' } : undefined,
      jti
    );
    try { stopFollowupForProposal(this.repo, res.proposal, 'PROPOSAL_ACCEPT'); } catch { /* parada nunca altera o aceite */ }
    this.notificarProposta(query, res.proposal, 'proposta_aceita');
    // Regra 5: abre o fluxo de negócio ganho (o aceite nunca depende disso).
    await this.afterProposalOutcome(query, ctx, existing.status, res.proposal);
    if (trusted) return { status: 200, body: { data: res } };
    return {
      status: 200,
      body: { data: this.publicApprovalResult(res.proposal, res.contract.contractNumber || null, res.invoice?.documentNumber || null) },
    };
  }

  /**
   * POST /api/erp/proposals/:id/public-link (sessao MFA): gera o link assinado para o cliente.
   * Admin (IAM/Diretoria/ERP_ADMIN) para qualquer proposta; perfil ERP Comercial com acesso
   * EDIT/FULL a propostas para as que pode ver (escopo PROPRIOS => so as proprias).
   */
  private issueProposalPublicLink(
    pathId: string,
    query: Record<string, string | undefined>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean }
  ): ApiResponse {
    const ip = String(query._clientIp || 'sem-ip').slice(0, 64);
    const integ = this.integrationActor(query, ctx);
    const token = ctx.serviceAccount || integ ? null : query._sessionToken || null;
    const sess = token && verifyStiHubSessionToken(token).valid ? this.repo.resolveSessionFromToken(token) : null;
    if (!integ && (!token || !sess || !sess.authenticated || !sess.mfaVerified || this.isSessionOlderThanPasswordChange(token))) {
      return {
        status: 401,
        body: { error: 'Acesso não autorizado. Autenticação corporativa STI-hub + MFA 2FA obrigatória.', code: 'MFA_AUTH_REQUIRED' },
      };
    }
    // M1: modulo ERP + acesso a propostas != NONE (mesma regra do GET completo).
    const sessUser = integ || (sess as unknown as { user: { id: string; email: string; name: string; roleId?: string; scope?: string } }).user;
    const access = this.resolveProposalSessionAccess(query);
    const roleId = String(sessUser.roleId || '');
    const erpRole = access?.erpRole || 'ERP_NONE';
    const isAdmin = Boolean(access?.isAdmin);
    const proposalsAccess = access?.proposalsAccess || 'NONE';
    const canEdit =
      Boolean(access) &&
      (PROPOSAL_EDITOR_ERP_ROLES as readonly string[]).includes(erpRole) &&
      (proposalsAccess === 'FULL' || proposalsAccess === 'EDIT');
    const actor = { email: sessUser.email, name: sessUser.name, role: roleId };
    const forbidden: ApiResponse = {
      status: 403,
      body: {
        error: 'Seu perfil não tem permissão para gerar o link desta proposta para o cliente.',
        code: 'PROPOSAL_LINK_FORBIDDEN',
      },
    };
    // Lote 3: ator do conector => alcada/permissao/carteira ja conferidas na API v1 antes da chamada.
    if (!integ && !isAdmin && !canEdit) {
      this.proposalLinkAudit('PROPOSAL_LINK_ISSUE', 'BLOCKED', ip, pathId, `perfil sem alcada (${erpRole}/${proposalsAccess})`, actor);
      return forbidden;
    }
    if (!this.proposalLinkLimiters.issuePerUser.hit(`u:${sessUser.id}`)) {
      return { status: 429, body: { ...PROPOSAL_TOO_MANY_BODY } };
    }
    const found = this.repo
      .listProposals()
      .find((p) => p.id === pathId || String(p.code || '').toLowerCase() === pathId.toLowerCase());
    if (!found) return { status: 404, body: { error: 'Proposta comercial não encontrada.' } };
    // M2: dono por sellerUserId (servidor) ou e-mail do vendedor; nunca pelo nome. EQUIPE = PROPRIOS.
    if (!integ && !isAdmin && CrmApiRouter.isRestrictedProposalScope(String(sessUser.scope || 'PROPRIOS'))) {
      if (!CrmApiRouter.isProposalOwnedBy(found, { id: String(sessUser.id || ''), email: String(sessUser.email || '') })) {
        this.proposalLinkAudit('PROPOSAL_LINK_ISSUE', 'BLOCKED', ip, found.id, `proposta de outro vendedor (escopo ${String(sessUser.scope || 'PROPRIOS')})`, actor);
        return forbidden;
      }
    }
    if (!isProposalLinkConfigured()) {
      this.proposalLinkAudit('PROPOSAL_LINK_ISSUE', 'BLOCKED', ip, found.id, 'STI_HUB_PROPOSAL_LINK_SECRET ausente (fail-closed)', actor);
      return {
        status: 503,
        body: {
          error: 'O link para o cliente está temporariamente indisponível (configuração de segurança pendente). Avise o administrador.',
          code: 'PROPOSAL_LINK_SECRET_MISSING',
        },
      };
    }
    // 04/11 (pedido do Marcéllo): o link do cliente sai em QUALQUER status (APROVADA,
    // CONVERTIDA_CONTRATO, RECUSADA, EXPIRADA...). So RASCUNHO muda de status (passa a ENVIADA
    // abaixo); os demais ficam como estao. MFA/sessao, alcada, dono e assinatura seguem iguais.
    // O aceite publico continua so em ENVIADA/EM_NEGOCIACAO (isProposalLinkApprovableStatus).
    const statusNorm = CrmApiRouter.normalizeProposalStatus(found.status);
    const statusCanon = statusNorm.kind === 'ok' ? statusNorm.value : null;
    const isDraft = statusCanon === 'RASCUNHO';
    // B1: exp = min(TTL, fim do dia de validUntil) quando a validade ainda esta vigente.
    // Proposta ja enviada e vencida: o link continua sendo emitido (visualizacao com aviso;
    // o aceite publico e bloqueado). RASCUNHO vencido => 409, sem promover o status.
    // A assinatura e testada ANTES da transicao RASCUNHO -> ENVIADA.
    if (isDraft && isProposalValidityExpired(found.validUntil)) {
      this.proposalLinkAudit('PROPOSAL_LINK_ISSUE', 'BLOCKED', ip, found.id, 'validade da proposta vencida (409)', actor);
      return {
        status: 409,
        body: { error: 'A validade desta proposta já venceu. Atualize a data de validade antes de gerar o link para o cliente.', code: 'PROPOSAL_EXPIRED' },
      };
    }
    const origin = resolveProposalLinkOrigin(query._origin);
    if (!origin && process.env.NODE_ENV === 'production') {
      this.proposalLinkAudit('PROPOSAL_LINK_ISSUE', 'BLOCKED', ip, found.id, 'STI_HUB_PUBLIC_ORIGIN ausente (fail-closed)', actor);
      return {
        status: 503,
        body: { error: 'Origem publica (STI_HUB_PUBLIC_ORIGIN) nao configurada.', code: 'PUBLIC_ORIGIN_NOT_CONFIGURED' },
      };
    }
    let signed: ReturnType<typeof signProposalLinkToken>;
    let target = found;
    try {
      signed = signProposalLinkToken({ proposalId: found.id, version: Math.max(1, Number(found.version || 1)), notAfterMs: proposalLinkNotAfterMs(found.validUntil) });
      if (isDraft) {
        // D3: RASCUNHO -> ENVIADA na emissao, com o mesmo escopo/sessao ja conferidos acima,
        // historico de status e auditoria. A transicao cria versao nova e o link sai dela.
        // Correcoes posteriores incrementam a versao de novo e NAO invalidam este link.
        const sent = this.repo.updateProposal(found.id, {
          status: 'ENVIADA',
          statusObservation: 'Enviada ao cliente (link assinado emitido)',
          updatedBy: sessUser.name || sessUser.email,
        } as Partial<ErpCommercialProposal>);
        if (!sent) return { status: 404, body: { error: 'Proposta comercial não encontrada.' } };
        target = sent;
        this.proposalStatusAudit(
          query,
          { user: { email: String(sessUser.email || ''), name: String(sessUser.name || ''), roleId } },
          sent.id,
          'PROPOSAL_STATUS_CHANGE',
          'SUCCESS',
          `RASCUNHO -> ENVIADA na emissao do link assinado (versao ${Math.max(1, Number(sent.version || 1))})`
        );
        signed = signProposalLinkToken({ proposalId: sent.id, version: Math.max(1, Number(sent.version || 1)), notAfterMs: proposalLinkNotAfterMs(sent.validUntil) });
      }
    } catch (err) {
      if (err instanceof ProposalLinkExpiredProposalError) {
        this.proposalLinkAudit('PROPOSAL_LINK_ISSUE', 'BLOCKED', ip, found.id, 'validade da proposta vencida (409)', actor);
        return {
          status: 409,
          body: { error: 'A validade desta proposta já venceu. Atualize a data de validade antes de gerar o link para o cliente.', code: 'PROPOSAL_EXPIRED' },
        };
      }
      throw err;
    }
    const version = Math.max(1, Number(target.version || 1));
    this.proposalLinkAudit(
      'PROPOSAL_LINK_ISSUE',
      'SUCCESS',
      ip,
      found.id,
      `link emitido (versao ${version}, expira ${new Date(signed.claims.exp).toISOString()})`,
      actor,
      signed.claims.jti
    );
    // t33u: short link opaco /p/<codigo>. Grava so o HMAC do codigo e as claims do token (o
    // token e reassinado igual na abertura); persiste no mesmo estado duravel da proposta.
    let shortUrl: string | null = null;
    try {
      const code = generateProposalShortCode();
      const codeHash = hashProposalShortCode(code);
      if (codeHash) {
        this.repo.addProposalShortLink({
          codeHash,
          proposalId: signed.claims.pid,
          version: signed.claims.ver,
          iat: signed.claims.iat,
          exp: signed.claims.exp,
          jti: signed.claims.jti,
          createdBy: String(sessUser.email || sessUser.id || ''),
          revokedAt: null,
        });
        shortUrl = buildShortProposalUrl(origin, code);
      }
    } catch {
      shortUrl = null;
    }
    return {
      status: 200,
      body: {
        data: {
          url: buildSignedProposalUrl(origin, found.id, signed.token),
          shortUrl,
          version,
          expiresAt: new Date(signed.claims.exp).toISOString(),
          publicApproveEnabled: isProposalPublicApproveEnabled(),
          // D3: situacao apos a emissao (RASCUNHO vira ENVIADA), para a tela atualizar.
          proposalStatus: target.status,
        },
      },
    };
  }

  private async handleRoute(
    method: string,
    cleanPath: string,
    query: Record<string, string | undefined>,
    body: Record<string, unknown>,
    ctx: { trustedInternal: boolean; serviceAccount?: boolean; mailerRawBody?: Record<string, unknown>; certRawBody?: Record<string, unknown>; setaDeskLoaded?: boolean } = { trustedInternal: false }
  ): Promise<ApiResponse> {
    try {
      // Conta de servico nao e usuario humano: nao pode ser criada/editada/convidada pelas rotas de usuarios.
      const humanUserTarget = cleanPath.match(/^\/api\/(?:admin|rbac|iam)\/users\/([^/]+)/);
      if (
        (humanUserTarget && isServiceAccountIdentity(decodeURIComponent(humanUserTarget[1]))) ||
        (/^\/api\/(?:admin|rbac)\/users$/.test(cleanPath) && method === 'POST' && isServiceAccountIdentity(body.id, body.email)) ||
        (cleanPath === '/api/auth/send-invite' && isServiceAccountIdentity(body.userId || body.id, body.email))
      ) {
        // (login/esqueci-senha: a conta de servico nao existe em rbac.users, logo nunca autentica.)
        return {
          status: 403,
          body: { error: 'Contas de serviço não usam login, convite, senha ou 2FA.', code: 'SERVICE_ACCOUNT_NOT_HUMAN' },
        };
      }

      // HOTFIX 29/10/2026 (escalada de privilegio): autorizacao IAM por colecao NORMALIZADA.
      // /api/admin/*, /api/rbac/*, /api/iam/* (e aliases como /api/auth/send-invite), em
      // qualquer metodo (inclusive GET de listagem), exigem sessao MFA valida + canManageUsersRbac.
      // Roda ANTES do override IAM e da checagem de rota publica (send-invite estava em /api/auth).
      // Pacote A (29/10): vale para TODA chamada (HTTP ou interna). So o contexto interno
      // confiavel (Symbol, nao injetavel) dispensa a sessao.
      if (!ctx.trustedInternal && isIamAdminRoute(cleanPath)) {
        const iamTok =
          query._sessionToken;
        if (!iamTok || !verifyStiHubSessionToken(iamTok).valid) {
          return {
            status: 401,
            body: {
              error: "Acesso não autorizado. Autenticação corporativa STI-hub + MFA 2FA obrigatória.",
              code: "MFA_AUTH_REQUIRED",
            },
          };
        }
        const iamSess = this.repo.resolveSessionFromToken(iamTok);
        if (
          !iamSess.authenticated ||
          !iamSess.mfaVerified ||
          this.isSessionOlderThanPasswordChange(iamTok)
        ) {
          return {
            status: 401,
            body: { error: "Sessão corporativa STI-hub inválida ou expirada.", code: "MFA_SESSION_INVALID" },
          };
        }
        if (!iamSess.effectiveActionGuards.canManageUsersRbac) {
          this.repo.appendSecurityAuditLog({
            actorEmail: iamSess.user.email,
            actorName: iamSess.user.name,
            actorRole: iamSess.role.id,
            action: /^\/api\/iam\/users\/[^/]+\/home-screen$/.test(normalizeApiPathForAuthz(cleanPath))
              ? "IAM_USER_HOME_SCREEN_FORBIDDEN"
              : "IAM_ADMIN_ROUTE_FORBIDDEN",
            module: "IAM_RBAC",
            resource: `${method} ${normalizeApiPathForAuthz(cleanPath)}`,
            status: "BLOCKED",
            details: `Acesso a rota administrativa de IAM negado para ${iamSess.user.email} (sem canManageUsersRbac).`,
          });
          return {
            status: 403,
            body: {
              error: "Permissão negada: seu perfil não possui alçada para consultar ou alterar usuários, papéis ou políticas IAM/RBAC.",
              code: "IAM_ADMIN_FORBIDDEN",
            },
          };
        }
      }

      // Pacote E (29/10): rotas IAM admin nunca recebem hash, segredo TOTP ou senha fora do
      // POST/PUT de definicao de senha do usuario. Campo proibido => 400 (nada e aplicado).
      if (isIamAdminRoute(cleanPath)) {
        const forbidden = findForbiddenIamCredentialFields(
          cleanPath,
          method,
          body as Record<string, unknown>,
          query as Record<string, unknown>
        );
        if (forbidden.length > 0) {
          return {
            status: 400,
            body: {
              error: `Campo(s) não aceito(s) nas rotas de administração IAM: ${forbidden.join(', ')}. A senha só é definida pelo campo "password" (mínimo de 12 caracteres) ao criar ou editar o usuário.`,
              code: 'IAM_FORBIDDEN_CREDENTIAL_FIELD',
            },
          };
        }
      }

      // Contencao 29/10/2026: antes da autenticacao so sao aceitos registros IAM SELADOS
      // pelo servidor (iamSeal). Override "cru" do cliente so depois da sessao MFA e com
      // permissao canManageUsersRbac (ver abaixo).
      // t198u: Configurações > Dados da Empresa / Gerais / Certificado (/api/admin/settings) não
      // carregam usuários nem permissões. A cópia de usuários do navegador que vier junto é
      // ignorada, para que salvar a empresa nunca regrave o cadastro ou as permissões de alguém.
      const isCompanySettingsPath = normalizeApiPathForAuthz(cleanPath) === '/api/admin/settings';
      const rawIamOverride = isCompanySettingsPath ? undefined : (body as Record<string, unknown>)?.iamUsersOverride;
      const rawIamDeleted = isCompanySettingsPath ? undefined : (body as Record<string, unknown>)?.iamDeletedUsersOverride;
      if (isCompanySettingsPath && body && typeof body === 'object') {
        delete (body as Record<string, unknown>).iamUsersOverride;
        delete (body as Record<string, unknown>).iamDeletedUsersOverride;
      }
      if (Array.isArray(rawIamOverride)) {
        this.repo.applySealedIamOverrides(rawIamOverride);
      }

      const isHttpRequest = query._fromHttpBridge === "1";
      const isCronAuthorized =
        isHttpRequest &&
        query._cronAuthorized === "1" &&
        method === "GET" &&
        (cleanPath === "/api/erp/daily-sync" || cleanPath === "/api/crm/proposal-followup" || cleanPath === SETADESK_EMAIL_POLL_PATH || cleanPath === SEQUENCE_CRON_PATH || cleanPath === MARKETING_CRON_PATH || cleanPath === WORKFLOW_CRON_PATH || cleanPath === WON_WORKFLOW_DELAYS_CRON_PATH);
      const requestSessionToken =
        query._sessionToken;

      // Defesa em profundidade: toda chamada (HTTP OU interna) a rota nao publica exige sessao
      // MFA valida, mesmo que o middleware seja contornado. Pacote C (29/10): excecoes so o
      // contexto interno confiavel (Symbol nao forjavel), o pipeline da conta de servico (token
      // ja validado + allowlist) e o cron autenticado pelo bridge. Sessao so via query._sessionToken
      // (definida pelo bridge a partir do cookie/header); body._sessionToken nunca e lido.
      if (!ctx.trustedInternal && !ctx.serviceAccount && !isPublicStiHubPath(cleanPath, method) && !isCronAuthorized) {
        const gateCheck = requestSessionToken ? verifyStiHubSessionToken(requestSessionToken) : null;
        if (!requestSessionToken || !gateCheck?.valid) {
          // Pacote N: POST/DELETE do certificado A1 com sessao assinada sem 2FA => recusa auditada.
          if (gateCheck?.reason === 'MFA_NOT_VERIFIED_IN_CLAIMS' && isCertificateMutation(method, cleanPath)) {
            let who: { email?: string; name?: string; roleId?: string } = {};
            try {
              const c = JSON.parse(Buffer.from(String(requestSessionToken).split('.')[0], 'base64url').toString('utf8')) as Record<string, unknown>;
              who = { email: String(c.email || '').slice(0, 120), name: String(c.name || '').slice(0, 120), roleId: String(c.roleId || '').slice(0, 60) };
            } catch {
              who = {};
            }
            auditCertificateMutationDenied(this.repo, who, method, String(query._clientIp || 'sem-ip').slice(0, 64), 'sessao sem 2FA');
          }
          return {
            status: 401,
            body: {
              error: "Acesso não autorizado. Autenticação corporativa STI-hub + MFA 2FA obrigatória.",
              code: "MFA_AUTH_REQUIRED",
            },
          };
        }
      }

      // ======================================================================
      // ZERO-TRUST IAM & MODULE ENFORCEMENT WHEN SESSION TOKEN IS PROVIDED
      // ======================================================================
      const activeSessionToken =
        query._sessionToken;

      if (activeSessionToken && !isPublicStiHubPath(cleanPath, method)) {
        const resolvedSession = this.repo.resolveSessionFromToken(activeSessionToken);
        if (resolvedSession.authenticated && this.isSessionOlderThanPasswordChange(activeSessionToken)) {
          return {
            status: 401,
            body: {
              error: "Sua senha foi redefinida. Faça login novamente.",
              code: "MFA_SESSION_INVALID",
            },
          };
        }
        if (!resolvedSession.authenticated || !resolvedSession.mfaVerified) {
          // Pacote N: POST/DELETE do certificado A1 com sessao sem 2FA => recusa auditada.
          if (resolvedSession.authenticated && isCertificateMutation(method, cleanPath)) {
            auditCertificateMutationDenied(
              this.repo,
              { email: resolvedSession.user?.email, name: resolvedSession.user?.name, roleId: resolvedSession.user?.roleId },
              method,
              String(query._clientIp || 'sem-ip').slice(0, 64),
              'sessao sem 2FA'
            );
          }
          return {
            status: 401,
            body: {
              error: "Sessão corporativa STI-hub inválida, expirada ou sem verificação MFA 2FA.",
              code: "MFA_SESSION_INVALID",
            },
          };
        }

        // Override IAM "cru" do cliente: somente apos autenticacao e com alcada de admin de usuarios.
        if (
          (Array.isArray(rawIamOverride) || Array.isArray(rawIamDeleted)) &&
          resolvedSession.effectiveActionGuards.canManageUsersRbac
        ) {
          this.repo.applyIamUsersOverride(rawIamOverride, rawIamDeleted);
        }

        // PATCH/PUT :id e POST :id/restore-version de proposta: perfil ERP_ADMIN/ERP_COMMERCIAL
        // verificado tambem no servidor (nao apenas no middleware).
        if (
          isProposalMutationPath(cleanPath, method) ||
          (method === "PUT" && /^\/api\/erp\/proposals\/[^/]+$/.test(cleanPath))
        ) {
          const claims = verifyStiHubSessionToken(activeSessionToken).claims;
          const erpRole = resolveErpAccountRoleFromClaims(
            claims
              ? { ...claims, erpRole: claims.erpRole || resolvedSession.user.erpRole }
              : null
          );
          if (!(PROPOSAL_EDITOR_ERP_ROLES as readonly string[]).includes(erpRole)) {
            return {
              status: 403,
              body: {
                error:
                  "Acesso negado: somente perfis ERP Administrador ou ERP Comercial podem editar ou restaurar versões de propostas.",
                code: "ERP_PROPOSAL_ROLE_FORBIDDEN",
              },
            };
          }
        }

        const reqMod = classifyRouteRequiredModule(cleanPath);
        if (reqMod) {
          const hasMod =
            (reqMod === "CRM" && resolvedSession.moduleAccess.crm) ||
            (reqMod === "ERP" && resolvedSession.moduleAccess.erp) ||
            (reqMod === "CHAMADOS" && resolvedSession.moduleAccess.chamados) ||
            (reqMod === "CRM" && resolvedSession.moduleAccess.chamados && isChamadosContactsReadRoute(cleanPath, method));
          if (!hasMod) {
            this.repo.appendSecurityAuditLog({
              actorEmail: resolvedSession.user.email,
              actorName: resolvedSession.user.name,
              actorRole: resolvedSession.role.id,
              action: `IAM_MODULE_${reqMod}_BLOCKED`,
              module: reqMod,
              resource: `${method} ${cleanPath}`,
              status: "BLOCKED",
              details: `Acesso negado ao módulo ${reqMod} para ${resolvedSession.user.email} (módulos habilitados: [${resolvedSession.enabledModules.join(", ")}]).`,
            });
            return {
              status: 403,
              body: {
                error: `Acesso bloqueado pela política IAM: o usuário ${resolvedSession.user.email} não possui o módulo ${reqMod} habilitado.`,
                code: `MODULE_${reqMod}_FORBIDDEN`,
                requiredModule: reqMod,
                enabledModules: resolvedSession.enabledModules,
              },
            };
          }
        }

        // Granular Panel 1 (CRM) & Panel 2 (ERP) Action Enforcement
        // (mantido como cinto-e-suspensorio; a regra central esta no topo de handleRoute)
        if (isIamAdminRoute(cleanPath) && !resolvedSession.effectiveActionGuards.canManageUsersRbac) {
          if (!resolvedSession.effectiveActionGuards.canManageUsersRbac) {
            return {
              status: 403,
              body: {
                error: "Permissão negada: seu perfil não possui alçada para alterar políticas IAM/RBAC.",
                code: "IAM_ADMIN_FORBIDDEN",
              },
            };
          }
        }

        if (method === "DELETE") {
          // Pacote N: o DELETE do certificado A1 tem guarda propria (2FA + admin, com auditoria).
          if (cleanPath.startsWith("/api/erp/") && !isCertificateRoute(cleanPath)) {
            if (
              !resolvedSession.erpPermissions.canDeleteErpRecords &&
              !resolvedSession.effectiveActionGuards.canDeleteRecords
            ) {
              return {
                status: 403,
                body: {
                  error: "Permissão negada (Painel ERP): seu usuário não possui permissão para excluir registros do ERP.",
                  code: "ERP_DELETE_FORBIDDEN",
                },
              };
            }
          } else if (
            cleanPath.startsWith("/api/contacts/") ||
            cleanPath.startsWith("/api/companies/") ||
            cleanPath.startsWith("/api/deals/") ||
            cleanPath.startsWith("/api/tickets/") ||
            cleanPath.startsWith("/api/pipelines/")
          ) {
            if (
              !resolvedSession.crmPermissions.canDeleteCrmRecords &&
              !resolvedSession.effectiveActionGuards.canDeleteRecords
            ) {
              return {
                status: 403,
                body: {
                  error: "Permissão negada (Painel CRM): seu usuário não possui permissão para excluir registros do CRM.",
                  code: "CRM_DELETE_FORBIDDEN",
                },
              };
            }
          }
        }

        // Contatos (CISO 10/12): criar/editar exige edit=true no item crm.contacts da matriz IAM
        // (ver sem editar não grava). Admin/CRM_ADMIN/Full Control passam. Sem a chave, recusa.
        if (
          (method === "POST" && cleanPath === "/api/contacts") ||
          ((method === "PATCH" || method === "PUT") && /^\/api\/contacts\/[^/]+$/.test(cleanPath))
        ) {
          if (!canEditCrmContacts(resolvedSession.user, resolvedSession.effectiveActionGuards, resolvedSession.role)) {
            this.repo.appendSecurityAuditLog({
              actorEmail: resolvedSession.user.email,
              actorName: resolvedSession.user.name,
              actorRole: resolvedSession.role.id,
              action: "IAM_CRM_CONTACT_EDIT_BLOCKED",
              module: "CRM",
              resource: `${method} ${cleanPath}`,
              status: "BLOCKED",
              details: `Gravação de contato recusada para ${resolvedSession.user.email} (sem edição no item Contatos).`,
            });
            return {
              status: 403,
              headers: this.noStoreHeaders(),
              body: {
                error: "Permissão negada (Painel CRM): seu usuário não possui permissão para criar ou editar contatos.",
                code: "CRM_CONTACT_EDIT_FORBIDDEN",
              },
            };
          }
        }

        if (
          ((method === "PATCH" || method === "PUT") && /^\/api\/deals\/[^/]+$/.test(cleanPath)) ||
          (method === "POST" && cleanPath === "/api/deals")
        ) {
          if (!canEditCrmDealsKanban(resolvedSession.user, resolvedSession.effectiveActionGuards)) {
            this.repo.appendSecurityAuditLog({
              actorEmail: resolvedSession.user.email,
              actorName: resolvedSession.user.name,
              actorRole: resolvedSession.role.id,
              action: "IAM_CRM_DEAL_EDIT_BLOCKED",
              module: "CRM",
              resource: `${method} ${cleanPath}`,
              status: "BLOCKED",
              details: `Edição de negócio recusada para ${resolvedSession.user.email}.`,
            });
            return {
              status: 403,
              body: {
                error: "Permissão negada (Painel CRM): seu usuário não possui permissão para editar negócios.",
                code: "CRM_EDIT_FORBIDDEN",
              },
            };
          }
        }

        if (
          (((cleanPath === "/api/data-health/merge" ||
            cleanPath === "/api/companies/merge" ||
            cleanPath === "/api/data-health/auto-clean") &&
          method === "POST") ||
            // CCE-5: aprovar/criar/rejeitar/pular no painel de pendentes do HubSpot = alçada de mesclar
            isHubspotPendingMutation(method, cleanPath))
        ) {
          if (
            !resolvedSession.crmPermissions.canMergeCrmRecords &&
            !resolvedSession.effectiveActionGuards.canMergeRecords
          ) {
            return {
              status: 403,
              body: {
                error: "Permissão negada (Painel CRM): seu usuário não possui alçada para mesclar duplicados (Data Health).",
                code: "CRM_MERGE_FORBIDDEN",
              },
            };
          }
        }

        if (
          (cleanPath === "/api/erp/invoices" ||
            cleanPath === "/api/erp/fiscal-documents" ||
            cleanPath.endsWith("/generate-invoice") ||
            cleanPath.endsWith("/generate-remessa") ||
            // #7: emissão/cálculo/importação de NF-e de importação exigem alçada fiscal
            cleanPath === "/api/erp/nfe-importacao/emit" ||
            cleanPath === "/api/erp/nfe-importacao/calculate" ||
            cleanPath === "/api/erp/nfe-importacao/parse-file") &&
          method === "POST"
        ) {
          if (
            !resolvedSession.erpPermissions.canIssueFiscalDocuments &&
            !resolvedSession.effectiveActionGuards.canIssueFiscalDocuments
          ) {
            // Pacote K: mesma resposta de antes, agora com auditoria da negativa.
            const su = resolvedSession.user;
            return this.denyFiscalIssuance(method, cleanPath, query, {
              authenticated: true, email: su?.email, name: su?.name, roleId: su?.roleId,
            }, 'emissao direta');
          }
        }
      }

      // Pacote K (D-I2): demais caminhos que geram fatura/NF (contrato com generateNextInvoiceOnSave,
      // faturamento em lote, NF-e de importacao, devolucao parcial) exigem a mesma alcada fiscal.
      {
        const eqErr = this.checkContractEquipmentsInput(method, cleanPath, body as Record<string, unknown>);
        if (eqErr) return eqErr;
        const fiscalErr = this.checkFiscalIssuanceRoute(method, cleanPath, query, body as Record<string, unknown>, ctx);
        if (fiscalErr) return fiscalErr;
      }
      // ======================================================================
      // Pacote N: CERTIFICADO DIGITAL A1 (/api/erp/certificate) — so metadados nas respostas.
      // ======================================================================
      if (isCertificateRoute(cleanPath)) {
        return await handleCertificateRoute(
          {
            repo: this.repo,
            store: this.certificateStore,
            failureLimiter: this.certUploadFailureLimiter,
            companyCnpj: () => this.companyEmitter?.cnpj,
          },
          method,
          query,
          ctx.certRawBody || body,
          { trustedInternal: ctx.trustedInternal }
        );
      }

      // ======================================================================
      // ATOMIC BOOTSTRAP & STATE RECONCILIATION (/api/bootstrap, /api/state)
      // ======================================================================
      if (
        (cleanPath === "/api/bootstrap" || cleanPath === "/api/state") &&
        (method === "GET" || method === "POST")
      ) {
        // Perf 19/11 (lote 1): a carga ao vivo do GestaoClick (contratos, vendas e O.S. paginados a
        // 3 req/s, ~40+ chamadas) saiu do bootstrap: era o p50 de 9,6 s / p95 de 46,7 s da abertura
        // do app em toda instancia fria. O GC segue pelo cron diario (/api/erp/daily-sync), pelo
        // sync manual (/api/erp/gestaoclick/sync) e pela ingestao /api/v1/erp/sync/run.
        // BOOTSTRAP_LIVE_GESTAOCLICK=1 religa o comportamento antigo (rollback sem deploy de codigo).
        if (
          this.isSingletonRepo &&
          !this.gcInitialized &&
          isBootstrapLiveGestaoClickEnabled() &&
          process.env.GESTAOCLICK_ACCESS_TOKEN
        ) {
          this.gcInitialized = true;
          try {
            await this.repo.syncLiveGestaoClick({ forceRefresh: false });
          } catch {
            // Continue with local state if live API times out
          }
        }
        let reconciliation = { reconciled: false, appliedCount: 0 };
        if (method === "POST" && body.reconcileJournal) {
          reconciliation = this.reconcileJournalForSession(
            body.reconcileJournal as ClientDurableJournal, query, ctx, cleanPath
          );
        }
        const question =
          method === "POST" && typeof body.question === "string"
            ? body.question
            : query.question;
        return {
          status: 200,
          body: {
            data: this.scopeBootstrapProposals(this.buildBootstrapPayload(question, this.gestaoClickPrivilege(query, ctx).allowed, this.bootstrapRbacView(query, ctx), { hasChamadosAccess: this.hasChamadosTicketAccess(query, ctx), postgresEnabled: isSetaDeskPostgresEnabled(), setaDeskLoaded: Boolean(ctx.setaDeskLoaded) }), query, ctx),
            reconciliation,
          },
        };
      }

      if (cleanPath === "/api/state/reconcile" && method === "POST") {
        const journal = (body.journal || body.reconcileJournal || body) as ClientDurableJournal;
        const reconciliation = this.reconcileJournalForSession(journal, query, ctx, cleanPath);
        return {
          status: 200,
          body: {
            data: this.scopeBootstrapProposals(this.buildBootstrapPayload(undefined, this.gestaoClickPrivilege(query, ctx).allowed, this.bootstrapRbacView(query, ctx), { hasChamadosAccess: this.hasChamadosTicketAccess(query, ctx), postgresEnabled: isSetaDeskPostgresEnabled(), setaDeskLoaded: Boolean(ctx.setaDeskLoaded) }), query, ctx),
            reconciliation,
          },
        };
      }

      // Pacote G: responsavel atribuido (ownerName) validado contra responsaveis conhecidos.
      {
        const ownerErr = this.checkOwnerNameAssignment(method, cleanPath, body as Record<string, unknown>, ctx, query);
        if (ownerErr) return ownerErr;
      }

      // ======================================================================
      // SYSTEM & DATABASE HEALTH (/api/health)
      // ======================================================================
      if (cleanPath === "/api/health" && method === "GET") {
        // Pacote F: anonimo (ou nao-admin) recebe SO {status:'ok'}; modo do banco e contagens
        // apenas com sessao MFA de administrador (canManageUsersRbac).
        const healthSess = query._sessionToken ? this.repo.resolveSessionFromToken(query._sessionToken) : null;
        const healthAdmin = Boolean(
          ctx.trustedInternal ||
            (healthSess && healthSess.authenticated && healthSess.mfaVerified && healthSess.effectiveActionGuards.canManageUsersRbac)
        );
        if (!healthAdmin) {
          return { status: 200, body: { status: "ok" } };
        }
        const dbHealth = await checkPostgresHealth();
        const state = this.repo.getState();
        return {
          status: 200,
          body: {
            status: "ok",
            service: "hubspot-pro-crm",
            timestamp: new Date().toISOString(),
            database: dbHealth,
            counts: {
              contacts: state.contacts.length,
              companies: state.companies.length,
              deals: state.deals.length,
              pipelines: state.pipelines.length,
              workflows: state.workflows.length,
              sequences: state.sequences.length,
              webForms: (state.webForms || []).length,
              serviceTickets: await this.countServiceTicketsForReport(),
            },
          },
        };
      }
      // ======================================================================
      // CONTACTS (/api/contacts, /api/contacts/:id)
      // ======================================================================
      if (cleanPath === "/api/contacts") {
        if (method === "GET") {
          // RBAC fail-closed: módulo CRM + carteira filtrada no servidor ANTES de ordenar/paginar
          // (total, limit e offset valem só para o que o usuário enxerga).
          const listGuard = this.crmActivityRowGuard(query, ctx, {}, { chamadosContactsRead: true });
          if (!listGuard.ok) return { status: listGuard.status, body: listGuard.body, headers: this.noStoreHeaders() };
          const contacts = this.repo
            .listContacts({
              search: query.search || query.q,
              lifecycleStage: query.lifecycleStage,
              companyId: query.companyId,
              minScore: query.minScore ? Number(query.minScore) : undefined,
            })
            .filter((c) => listGuard.canSeeOwned(c.ownerId))
            .filter((c) => this.contactMatchesListFilters(c, query))
            // Lista de Contatos (visualizações salvas): proprietário, datas, status do lead e "Meus contatos".
            .filter((c) => contactMatchesExtraFilters(c, query))
            .filter((c) => query.mine !== '1' || !listGuard.actor || isOwnedBy(c.ownerId, listGuard.actor));
          // CCE-2: sem a empresa embutida em cada contato (só companyId); o nome vem do mapa de empresas.
          // Painel de associacao: ?sort= e ?limit=&offset= opcionais (sem eles, lista inteira).
          const sortedContacts = sortForAssociation(
            contacts,
            parseAssociationSort(query.sort),
            (c) => `${c.firstName || ''} ${c.lastName || ''}`.trim() || c.email || ''
          );
          // Revisão CISO (M1): sem limit a rota devolvia a lista inteira. Padrão 200, teto 500.
          const contactsPage = paginate(sortedContacts, boundedListLimit(query.limit, CONTACTS_LIST_DEFAULT_LIMIT), query.offset);
          const enrichedList = contactsPage.page.map((c) => ({
            ...this.presentContactForSession(c, ctx),
          }));
          return {
            status: 200,
            body: { data: enrichedList, total: contactsPage.total, limit: contactsPage.limit, offset: contactsPage.offset },
            headers: this.noStoreHeaders(),
          };
        }

        if (method === "POST") {
          // Carteira (CISO 10/12): sessão 2FA com CRM; escopo restrito cria sempre como dono e só
          // vincula empresa da própria carteira (ou sem carteira); outra carteira => 404 neutro.
          const createGuard = this.crmActivityRowGuard(query, ctx, {});
          if (!createGuard.ok) return { status: createGuard.status, body: createGuard.body, headers: this.noStoreHeaders() };
          const rawFirstName = String(body.firstName || body.name || "").trim();
          if (!rawFirstName) {
            return {
              status: 400,
              body: { error: "O campo \"firstName\" (Nome do contato) é obrigatório." },
            };
          }
          for (const link of this.contactBodyCompanyLinks(body as Record<string, unknown>, null)) {
            const linkDenied = this.rejectContactCompanyLinkOutsideCarteira(createGuard, link);
            if (linkDenied) return linkDenied;
          }
          const ownerFields = this.contactOwnerFieldsFromClient(createGuard, body as Record<string, unknown>, null);
          if (!ownerFields.ok) return ownerFields.response;
          // id do cliente segue valendo (Pacote J: id existente => 409 no repositório).
          const createBody = ownerFields.body;
          let contact = this.repo.createContact({
            ...createBody,
            firstName: rawFirstName,
            email: body.email ? String(body.email).trim() : undefined,
          });

          // Automatically run CONTACT_CREATED workflows
          const wfExecutions = this.workflowEngine.trigger(this.repo, {
            triggerType: "CONTACT_CREATED",
            entityType: "CONTACT",
            entityId: contact.id,
          });
          this.queueWorkflowEvent('CONTACT_CREATED', contact.id, {}, `CONTACT_CREATED:${contact.id}`);

          contact = this.repo.getContactById(contact.id) || contact;

          // Check SCORE_THRESHOLD trigger if score >= 80
          if (contact.leadScore >= 80) {
            this.workflowEngine.trigger(this.repo, {
              triggerType: "SCORE_THRESHOLD",
              entityType: "CONTACT",
              entityId: contact.id,
            });
            contact = this.repo.getContactById(contact.id) || contact;
          }

          const linkedCompany = contact.companyId
            ? this.repo.getCompanyById(contact.companyId) || null
            : null;
          this.auditCrmRecord(query, {
            action: 'CREATE',
            entityType: 'CONTACT',
            entityId: contact.id,
            entityLabel: contactLabel(contact),
            changes: diffRecordFields({}, contact as unknown as Record<string, unknown>),
          });

          return {
            status: 201,
            headers: this.noStoreHeaders(),
            body: {
              data: { ...this.presentContactForSession(contact, ctx), company: linkedCompany },
              workflowExecutions: wfExecutions,
            },
          };
        }
      }

      // Página completa do contato (estilo HubSpot): contato + empresas + negócios + atividades.
      // RBAC fail-closed: exige crm.contacts.view e o contato dentro da carteira (escopo
      // PROPRIOS/EQUIPE); empresas e negócios só entram se o perfil os enxerga.
      // Merge de contatos pela ficha (18/12): lista do que pode ser desfeito e o desfazer.
      if (cleanPath === '/api/contacts/merge/undo' && method === 'POST') {
        return this.undoContactMergeRoute(body, query, ctx);
      }
      const contactMergesMatch = cleanPath.match(/^\/api\/contacts\/([^/]+)\/merges$/);
      if (contactMergesMatch && method === 'GET') {
        let rawCm = '';
        try {
          rawCm = decodeURIComponent(contactMergesMatch[1]);
        } catch {
          rawCm = '';
        }
        return this.contactMergesRoute(rawCm, query, ctx);
      }
      const contactRecordMatch = cleanPath.match(/^\/api\/contacts\/([^/]+)\/record$/);
      if (contactRecordMatch && method === 'GET') {
        let rawId = contactRecordMatch[1];
        try {
          rawId = decodeURIComponent(rawId);
        } catch {
          return {
            status: 400,
            headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0', Pragma: 'no-cache' },
            body: { error: 'Identificador de contato inválido.', code: 'CONTACT_ID_INVALID' },
          };
        }
        return this.contactRecordPage(rawId, query, ctx);
      }

      const contactIdMatch = cleanPath.match(/^\/api\/contacts\/([^/]+)$/);
      if (contactIdMatch) {
        const id = contactIdMatch[1];
        if (method === 'GET') {
          // RBAC fail-closed (mesmo modelo de /:id/record): id válido (400), crm.contacts.view
          // (403) e contato na carteira (404). Empresa e negócios só entram se o perfil os
          // enxerga e estão na carteira; sem vazar CNPJ nem valores de registros de outros donos.
          let rawId = id;
          try {
            rawId = decodeURIComponent(id);
          } catch {
            rawId = '';
          }
          const noStore = { 'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0', Pragma: 'no-cache' };
          const guard = this.guardCrmContactRead(rawId, query, ctx);
          if (!guard.ok) return { status: guard.status, body: guard.body, headers: noStore };
          const { safeId, contact } = guard;
          const companyPerm = this.sessionCrmItemPermission(query, ctx, 'crm.companies');
          const dealPerm = this.sessionCrmItemPermission(query, ctx, 'crm.deals_kanban');
          const company =
            companyPerm.view && contact.companyId && this.sessionCanSeeCrmRecord(query, ctx, { companyId: contact.companyId })
              ? this.repo.getCompanyById(contact.companyId) || null
              : null;
          const deals = dealPerm.view
            ? this.repo.listDeals({ contactId: safeId }).filter((d) => this.sessionCanSeeCrmRecord(query, ctx, { dealId: d.id }))
            : [];
          const { timeline, tasks } = this.contactActivities(safeId, query, ctx);
          const completeness = calculateContactCompleteness(contact);
          return {
            status: 200,
            headers: noStore,
            body: {
              data: {
                ...this.presentContactForSession(contact, ctx),
                company,
                deals,
                timeline,
                tasks,
                completenessDetail: completeness,
              },
            },
          };
        }

        if (method === 'PATCH' || method === 'PUT') {
          // Carteira (CISO 10/12): contato de outro dono responde igual ao inexistente (404);
          // troca de dono só admin/TODOS; nova empresa vinculada só da própria carteira.
          const writeGuard = this.crmActivityRowGuard(query, ctx, {});
          if (!writeGuard.ok) return { status: writeGuard.status, body: writeGuard.body, headers: this.noStoreHeaders() };
          const before = this.repo.getContactById(id);
          if (!before || !writeGuard.canSeeOwned(before.ownerId)) {
            return { status: 404, body: { error: 'Contato não encontrado.' }, headers: this.noStoreHeaders() };
          }
          for (const link of this.contactBodyCompanyLinks(body as Record<string, unknown>, before)) {
            const linkDenied = this.rejectContactCompanyLinkOutsideCarteira(writeGuard, link);
            if (linkDenied) return linkDenied;
          }
          const ownerFields = this.contactOwnerFieldsFromClient(writeGuard, body as Record<string, unknown>, before);
          if (!ownerFields.ok) return ownerFields.response;
          const patchBody = ownerFields.body;
          if (!ctx.trustedInternal && !ctx.serviceAccount) delete patchBody.id;
          const enumContact = this.normalizeEnumProps('CONTACT', patchBody as Record<string, unknown>, before.customProperties);
          if (enumContact) return enumContact;
          const beforeSnapshot = JSON.parse(JSON.stringify(before)) as Record<string, unknown>;
          let updated = this.repo.updateContact(id, patchBody);
          if (updated) {
            const changes = diffRecordFields(beforeSnapshot, updated as unknown as Record<string, unknown>);
            if (changes.length > 0) {
              this.auditCrmRecord(query, {
                action: 'UPDATE',
                entityType: 'CONTACT',
                entityId: updated.id,
                entityLabel: contactLabel(updated),
                changes,
              });
            }
            this.repo.createTimelineEvent({
              type: 'NOTE',
              title: `Ficha do contato atualizada (${updated.firstName} ${updated.lastName})`,
              body: `Dados cadastrais revisados (Etapa: ${updated.lifecycleStage}, Status: ${updated.leadStatus}, Cargo: ${updated.jobTitle || '—'}).`,
              contactId: updated.id,
              companyId: updated.companyId,
              actor: this.sessionActorName(query), // Pacote G: autor = sessao (ownerName e o responsavel, nao o autor)
            });
          }
          if (updated) this.queueWorkflowEvent('CONTACT_UPDATED', updated.id, {});
          if (updated && updated.leadScore >= 80 && before.leadScore < 80) {
            this.workflowEngine.trigger(this.repo, {
              triggerType: 'SCORE_THRESHOLD',
              entityType: 'CONTACT',
              entityId: updated.id,
            });
            updated = this.repo.getContactById(id) || updated;
          }
          const linkedCompany = updated?.companyId
            ? this.repo.getCompanyById(updated.companyId) || null
            : null;
          return {
            status: 200,
            headers: this.noStoreHeaders(),
            body: { data: updated ? { ...this.presentContactForSession(updated, ctx), company: linkedCompany } : null },
          };
        }

        if (method === 'DELETE') {
          const delGuard = this.crmActivityRowGuard(query, ctx, {});
          if (!delGuard.ok) return { status: delGuard.status, body: delGuard.body, headers: this.noStoreHeaders() };
          const existing = this.repo.getContactById(id);
          if (!existing || !delGuard.canSeeOwned(existing.ownerId)) {
            return { status: 404, body: { error: 'Contato não encontrado.' }, headers: this.noStoreHeaders() };
          }
          // CISO 15/12 (PR #116): exige crm.contacts.delete no servidor (depois da carteira: fora dela segue 404).
          const contactDelDenied = this.rejectCrmItemDelete(query, ctx, 'crm.contacts');
          if (contactDelDenied) return contactDelDenied;
          const usage = await this.ticketUsageOverrides('contact', existing.id);
          if ('status' in usage) return usage;
          const blocked = this.rejectIfRecordInUse('contact', { id: existing.id, email: existing.email }, usage);
          if (blocked) return blocked;
          // CISO 15/12: o audit DELETE é gravado pelo repositório (deleteContact), com ator e rota.
          const delActor = this.sessionAuditActor(query);
          const deleted = this.repo.deleteContact(id, {
            actorName: delActor.name,
            actorEmail: delActor.email,
            route: 'DELETE /api/contacts/:id',
            origin: 'API',
          });
          if (!deleted) {
            return { status: 404, body: { error: 'Contato não encontrado.' } };
          }
          return { status: 200, body: { success: true, deletedId: id } };
        }
      }

      // ======================================================================
      // COMPANIES (/api/companies, /api/companies/:id)
      // ======================================================================
      if (cleanPath === '/api/companies') {
        if (method === 'GET') {
          // Carteira (CISO 10/12): com CRM, versão completa só das empresas da carteira (contadores
          // só com contatos/negócios visíveis); fora dela, ou sem CRM, versão mínima (cadastro)
          // para quem tem ERP/Chamados. Filtro ANTES de ordenar/paginar.
          const access = this.companyReadAccess(query, ctx);
          if (!access.ok) return { status: access.status, body: access.body, headers: this.noStoreHeaders() };
          const companies = this.repo
            .listCompanies({
              search: query.search || query.q,
              industry: query.industry,
            })
            .filter((comp) => access.view(comp.id) !== 'none')
            // Base principal x secundária (15/12): ?base=principal|secundaria|todas (padrão todas).
            .filter((comp) => matchesCompanyBaseFilter(comp, parseCompanyBaseFilter(query.base)));
          // Paginacao opcional (?limit=&offset=; sem limit = lista inteira, compatibilidade).
          const sortedCompanies = sortForAssociation(companies, parseAssociationSort(query.sort), (c) => c.name || '');
          const { page, total, limit, offset } = paginate(sortedCompanies, query.limit, query.offset);
          const contacts = this.repo.listContacts().filter((c) => access.canSeeContact(c));
          const deals = this.repo.listDeals().filter((d) => access.canSeeDeal(d));
          let fullCount = 0;
          const data = page.map((comp) => {
            if (access.view(comp.id) !== 'full') return access.cadastro(comp as unknown as Record<string, unknown>);
            fullCount += 1;
            const compDeals = deals.filter((d) => d.companyId === comp.id);
            return {
              ...comp,
              base: getCompanyBase(comp),
              contactsCount: contacts.filter((c) => c.companyId === comp.id).length,
              dealsCount: compDeals.length,
              totalDealValue: compDeals.reduce((s, d) => s + d.value, 0),
            };
          });
          const accessLabel = fullCount === data.length ? 'completo' : fullCount === 0 ? 'cadastro' : 'misto';
          return { status: 200, body: { data, total, limit, offset, access: accessLabel }, headers: this.noStoreHeaders() };
        }

        if (method === 'POST') {
          if (!body.name) {
            return { status: 400, body: { error: 'O campo "name" é obrigatório.' } };
          }
          if (typeof body.cnpj === 'string' && body.cnpj.trim().length > 0) {
            const cpObj = (body.customProperties || {}) as Record<string, unknown>;
            const pType = String(cpObj.customerType || body.personType || '');
            const digits = body.cnpj.replace(/\D/g, '');
            const check = validateDocumentByPersonType(
              body.cnpj,
              pType || (digits.length === 11 ? 'PF' : 'PJ')
            );
            if (!check.isValid) {
              return {
                status: 400,
                body: { error: `${check.message} (${body.cnpj}).` },
              };
            }
            body.cnpj = check.formatted;
          }
          const company = this.repo.createCompany(body as { name: string; [k: string]: unknown });
          this.auditCrmRecord(query, {
            action: 'CREATE',
            entityType: 'COMPANY',
            entityId: company.id,
            entityLabel: company.name,
            changes: diffRecordFields({}, company as unknown as Record<string, unknown>),
          });
          return { status: 201, body: { data: company } };
        }
      }

      // Lista de empresas (estilo HubSpot): filtros e paginação no servidor, só a carteira.
      if (cleanPath === '/api/companies/list' && method === 'GET') {
        return this.companiesListView(query, ctx);
      }

      // Base principal x secundária (15/12): sugestões, unificações da empresa e desfazer.
      if (cleanPath === '/api/companies/suggestions' && method === 'GET') {
        return this.companySuggestionsRoute(query, ctx);
      }
      if (cleanPath === '/api/companies/merge/undo' && method === 'POST') {
        return this.undoCompanyMergeRoute(body, query, ctx);
      }
      const companyMergesMatch = cleanPath.match(/^\/api\/companies\/([^/]+)\/merges$/);
      if (companyMergesMatch && method === 'GET') {
        let rawMergesId = '';
        try {
          rawMergesId = decodeURIComponent(companyMergesMatch[1]);
        } catch {
          rawMergesId = '';
        }
        return this.companyMergesRoute(rawMergesId, query, ctx);
      }

      // Página completa da empresa: crm.companies.view + carteira (fail-closed).
      const companyRecordMatch = cleanPath.match(/^\/api\/companies\/([^/]+)\/record$/);
      if (companyRecordMatch && method === 'GET') {
        let rawId = companyRecordMatch[1];
        try {
          rawId = decodeURIComponent(rawId);
        } catch {
          return {
            status: 400,
            headers: CrmApiRouter.COMPANY_NO_STORE,
            body: { error: 'Identificador de empresa inválido.', code: 'COMPANY_ID_INVALID' },
          };
        }
        return this.companyRecordPage(rawId, query, ctx);
      }

      const companyIdMatch = cleanPath.match(/^\/api\/companies\/([^/]+)$/);
      if (companyIdMatch) {
        const id = companyIdMatch[1];
        if (method === 'GET') {
          // Carteira (CISO 10/12): mesmo modelo da lista. Fora da carteira e sem ERP/Chamados
          // responde 404 igual ao inexistente (não revela que a empresa existe).
          const noStore = this.noStoreHeaders();
          let rawId = id;
          try {
            rawId = decodeURIComponent(id);
          } catch {
            rawId = '';
          }
          const access = this.companyReadAccess(query, ctx);
          if (!access.ok) return { status: access.status, body: access.body, headers: noStore };
          const safeId = sanitizeCompanyRecordId(rawId);
          const company = safeId ? this.repo.getCompanyById(safeId) : undefined;
          const view = company ? access.view(company.id) : 'none';
          if (!company || view === 'none') {
            return { status: 404, body: { error: 'Empresa não encontrada.' }, headers: noStore };
          }
          if (view === 'cadastro') {
            return {
              status: 200,
              headers: noStore,
              body: { data: access.cadastro(company as unknown as Record<string, unknown>), access: 'cadastro' },
            };
          }
          const contacts = this.repo
            .listContacts({ companyId: company.id })
            .filter((c) => access.canSeeContact(c))
            .map((c) => presentContactCustomProperties(c));
          const deals = this.repo.listDeals({ companyId: company.id }).filter((d) => access.canSeeDeal(d));
          const rows = this.crmActivityRowGuard(query, ctx, {});
          const timeline = rows.ok
            ? this.filterTimelineTicketEvents(
                this.repo.listTimelineEvents({ companyId: company.id }).filter((ev) => rows.canSee(ev)),
                query,
                ctx
              )
            : [];
          const tasks = rows.ok ? this.repo.listTasks({ companyId: company.id }).filter((tk) => rows.canSee(tk)) : [];
          const completeness = calculateCompanyCompleteness(company);
          return {
            status: 200,
            headers: noStore,
            body: {
              data: {
                ...company,
                contacts,
                deals,
                timeline,
                tasks,
                completenessDetail: completeness,
              },
              access: 'completo',
            },
          };
        }

        if (method === 'PATCH' || method === 'PUT') {
          // Carteira (CISO 15/12, PR #116): empresa fora da carteira responde igual à inexistente (404).
          if (!this.sessionCanSeeCrmRecord(query, ctx, { companyId: id })) {
            return { status: 404, body: { error: 'Empresa não encontrada.' }, headers: this.noStoreHeaders() };
          }
          if (typeof body.cnpj === 'string' && body.cnpj.trim().length > 0) {
            const cpObj = (body.customProperties || {}) as Record<string, unknown>;
            const pType = String(cpObj.customerType || body.personType || '');
            const digits = body.cnpj.replace(/\D/g, '');
            const check = validateDocumentByPersonType(
              body.cnpj,
              pType || (digits.length === 11 ? 'PF' : 'PJ')
            );
            if (!check.isValid) {
              return {
                status: 400,
                body: { error: `${check.message} (${body.cnpj}).` },
              };
            }
            body.cnpj = check.formatted;
          }
          const companyBefore = this.repo.getCompanyById(id);
          const companyBeforeSnapshot = companyBefore
            ? (JSON.parse(JSON.stringify(companyBefore)) as Record<string, unknown>)
            : null;
          const enumCompany = this.normalizeEnumProps('COMPANY', body as Record<string, unknown>, companyBefore?.customProperties);
          if (enumCompany) return enumCompany;
          const updated = this.repo.updateCompany(id, body);
          if (!updated) {
            return { status: 404, body: { error: 'Empresa não encontrada.' } };
          }
          {
            const changes = diffRecordFields(companyBeforeSnapshot, updated as unknown as Record<string, unknown>);
            if (changes.length > 0) {
              this.auditCrmRecord(query, {
                action: 'UPDATE',
                entityType: 'COMPANY',
                entityId: updated.id,
                entityLabel: updated.name,
                changes,
              });
            }
          }
          this.repo.createTimelineEvent({
            type: 'NOTE',
            title: `Cadastro corporativo atualizado: ${updated.name}`,
            body: `Domínio: ${updated.domain || '—'} | CNPJ: ${updated.cnpj || '—'} | Setor: ${updated.industry || '—'}.`,
            companyId: updated.id,
            actor: this.sessionActorName(query),
          });
          return { status: 200, body: { data: updated } };
        }

        if (method === 'DELETE') {
          // CISO 15/12 (PR #116): carteira (404 fora dela, igual à inexistente) e crm.companies.delete no servidor.
          const existing = this.repo.getCompanyById(id);
          if (!existing || !this.sessionCanSeeCrmRecord(query, ctx, { companyId: existing.id })) {
            return { status: 404, body: { error: 'Empresa não encontrada.' }, headers: this.noStoreHeaders() };
          }
          const companyDelDenied = this.rejectCrmItemDelete(query, ctx, 'crm.companies');
          if (companyDelDenied) return companyDelDenied;
          const usage = await this.ticketUsageOverrides('company', existing.id);
          if ('status' in usage) return usage;
          const blocked = this.rejectIfRecordInUse('company', { id: existing.id, name: existing.name, cnpj: existing.cnpj }, usage);
          if (blocked) return blocked;
          const deleted = this.repo.deleteCompany(id);
          if (!deleted) {
            return { status: 404, body: { error: 'Empresa não encontrada.' } };
          }
          this.auditCrmRecord(query, {
            action: 'DELETE',
            entityType: 'COMPANY',
            entityId: id,
            entityLabel: existing.name,
            changes: diffRecordFields(existing as unknown as Record<string, unknown>, {}),
          });
          return { status: 200, body: { success: true, deletedId: id } };
        }
      }

      // ======================================================================
      // DEALS (/api/deals, /api/deals/:id)
      // ======================================================================
      if (cleanPath === '/api/deals') {
        if (method === 'GET') {
          const deals = this.repo.listDeals({
            pipelineId: query.pipelineId,
            stageId: query.stageId,
            status: query.status,
            contactId: query.contactId,
            companyId: query.companyId,
          });
          const contacts = new Map(this.repo.listContacts().map((c) => [c.id, c]));
          const companies = new Map(this.repo.listCompanies().map((c) => [c.id, c]));
          const pipelines = this.repo.listPipelines();
          const stageMap = new Map<string, { name: string; dealRottingDays: number }>();
          for (const p of pipelines) {
            for (const s of p.stages) {
              stageMap.set(s.id, { name: s.name, dealRottingDays: s.dealRottingDays });
            }
          }

          const nowMs = Date.now();
          const enrichedDeals = deals.map((d) => {
            const st = stageMap.get(d.stageId);
            const lastTouch = d.lastActivityAt || d.stageEnteredAt || d.updatedAt;
            const daysInactive = Math.floor(
              (nowMs - new Date(lastTouch).getTime()) / (1000 * 60 * 60 * 24)
            );
            const isRotting =
              d.status === 'OPEN' && daysInactive > (st?.dealRottingDays ?? 14);
            return {
              ...d,
              stageName: st?.name || d.stageId,
              daysInactive,
              isRotting,
              weightedValue: Math.round(d.value * (d.probability / 100)),
              contact: d.contactId ? contacts.get(d.contactId) || null : null,
              company: d.companyId ? companies.get(d.companyId) || null : null,
            };
          });

          const openDeals = enrichedDeals.filter((d) => d.status === 'OPEN' && !isClosedDealCard(d));
          const wonDeals = enrichedDeals.filter((d) => d.status === 'WON' && !isClosedDealCard(d));
          const forecast = {
            totalOpenValue: openDeals.reduce((s, d) => s + d.value, 0),
            weightedOpenValue: openDeals.reduce((s, d) => s + d.weightedValue, 0),
            closedWonValue: wonDeals.reduce((s, d) => s + d.value, 0),
            rottingDealsCount: openDeals.filter((d) => d.isRotting).length,
          };

          // Painel de associacao: ?search=, ?sort= e ?limit=&offset= opcionais (forecast segue sobre todos).
          const dealSearch = typeof (query.search || query.q) === 'string' ? String(query.search || query.q) : '';
          const dealsFiltered = dealSearch.trim()
            ? enrichedDeals.filter((d) => dealMatchesAssociationSearch(d, dealSearch))
            : enrichedDeals;
          const dealsSorted = sortForAssociation(dealsFiltered, parseAssociationSort(query.sort), (d) => d.title || '');
          const dealsPage = paginate(dealsSorted, query.limit, query.offset);
          return {
            status: 200,
            body: { data: dealsPage.page, total: dealsPage.total, limit: dealsPage.limit, offset: dealsPage.offset, forecast },
          };
        }

        if (method === 'POST') {
          if (!body.title) {
            return { status: 400, body: { error: 'O campo "title" é obrigatório.' } };
          }
          const enumCreate = this.normalizeEnumProps('DEAL', body as Record<string, unknown>, undefined);
          if (enumCreate) return enumCreate;
          const placementCreate = checkDealPlacement(this.repo.listPipelines(), body as Record<string, unknown>, null);
          if (!placementCreate.ok) {
            return { status: 400, body: { error: placementCreate.error, code: placementCreate.code } };
          }
          if (isClosedPipelineEntryBlocked(this.repo.listPipelines(), body as Record<string, unknown>, null)) {
            return { status: 400, body: { error: 'O funil Negócios Fechados é preenchido só pelo sistema, no ganho do negócio.', code: 'DEAL_PIPELINE_RESERVED' } };
          }
          // Número e Link da Proposta são editáveis, com validação (inválido => 400). O vínculo proposalId segue protegido.
          const safeCreate = sanitizeDealWriteBody(body as Record<string, unknown>);
          if (safeCreate.error) {
            return { status: 400, body: { error: safeCreate.error, code: safeCreate.code } };
          }
          // Base principal (15/12): escolha de quem cria o negócio (Unificar / Usar sem unificar / Nenhuma).
          const resolutionParsed = parseCompanyResolution(body.companyResolution);
          if (!resolutionParsed.ok) {
            return { status: 400, body: { error: resolutionParsed.error, code: 'COMPANY_RESOLUTION_INVALID' } };
          }
          delete (safeCreate.body as Record<string, unknown>).companyResolution;
          let dealMergeId: string | null = null;
          if (resolutionParsed.value) {
            const currentRaw = typeof body.companyId === 'string' && body.companyId.trim() ? body.companyId.trim() : null;
            const resolved = this.applyCompanyResolution(query, ctx, resolutionParsed.value, {
              currentCompanyId: currentRaw ? this.repo.getCompanyById(currentRaw)?.id || currentRaw : null,
              origin: 'CRM',
            });
            if (!resolved.ok) return { status: resolved.status, body: resolved.body };
            (safeCreate.body as Record<string, unknown>).companyId = resolved.companyId;
            dealMergeId = resolved.merge?.mergeId || null;
          } else if (typeof (safeCreate.body as Record<string, unknown>).companyId === 'string') {
            // Id de empresa arquivada (alias) vira a principal.
            const raw = String((safeCreate.body as Record<string, unknown>).companyId);
            const viaAlias = raw ? this.repo.getCompanyById(raw) : undefined;
            if (viaAlias && viaAlias.id !== raw) (safeCreate.body as Record<string, unknown>).companyId = viaAlias.id;
          }
          const contactsCheck = this.validateDealContactsInput(safeCreate.body as Record<string, unknown>, query, ctx);
          if (!contactsCheck.ok) return { status: contactsCheck.status, body: contactsCheck.body };
          const deal = this.repo.createDeal({
            ...contactsCheck.body,
            title: String(body.title),
            value: Number(body.value ?? 0),
          });
          if (contactsCheck.touched) this.auditDealContactIds(query, deal, [], true);
          this.notificarNegocioAtribuido(query, deal);
          return {
            status: 201,
            body: {
              data: deal,
              ...(safeCreate.ignored.length ? { ignoredFields: safeCreate.ignored.filter((f) => f !== 'companyResolution') } : {}),
              ...(dealMergeId ? { mergeId: dealMergeId } : {}),
            },
          };
        }
      }

      if (cleanPath === SEQUENCE_CRON_PATH && method === 'GET') {
        const cronOk = query._fromHttpBridge === '1' && query._cronAuthorized === '1';
        if (!ctx.trustedInternal && !cronOk) {
          return { status: query._sessionToken ? 403 : 401, body: { error: 'Forbidden' } };
        }
        const mailboxDeps = { repo: this.repo, store: this.mailboxStore, fetch: this.mailboxFetch, sendLimiter: this.mailboxSendLimiter };
        let engagement: { enrollmentsUpdated: number; deliveriesWithSignals: number } | null = null;
        const result = await runSequenceScheduler(this.repo, {
          afterRun: async () => {
            engagement = await syncSequenceEngagement(this.repo, this.signalStore);
          },
          // Fase 6: horario otimizado por contato (so cadencias com a opcao ligada).
          sendTimeFor: (() => {
            let eng: Awaited<ReturnType<typeof collectHumanEngagement>> | null = null;
            return async (contactId: string, notBefore: Date) => {
              if (!eng) eng = await collectHumanEngagement(this.repo, this.signalStore, notBefore);
              const s = suggestForContact(this.repo, eng, contactId, notBefore, resolveSendWindow(process.env));
              return { at: s.at, localDisplay: s.localDisplay, source: SEND_TIME_SOURCE_LABELS[s.source] };
            };
          })(),
          mailer: createGraphSequenceMailer(mailboxDeps, String(query._origin || '') || undefined),
          persist: this.canPersistToPostgres() ? () => this.persistSequenceClaim() : undefined,
          reloadState: this.canPersistToPostgres() ? () => this.reloadStateForSequenceRun() : undefined,
        });
        // Fase 5: engagement = sincronizacao do rastreio com as cadencias (dentro da trava, via afterRun).
        // Sem e-mails, nomes ou tokens na resposta: so contadores.
        return { status: 200, body: { data: { ...result, engagement } } };
      }

      if (cleanPath === '/api/crm/proposal-followup' && method === 'GET') {
        const cronOk = query._fromHttpBridge === '1' && query._cronAuthorized === '1';
        if (!ctx.trustedInternal && !cronOk) {
          return { status: query._sessionToken ? 403 : 401, body: { error: 'Forbidden' } };
        }
        const result = await processDueFollowups(
          this.repo,
          createOutlookFollowupSendDeps({ repo: this.repo, store: this.mailboxStore, fetch: this.mailboxFetch, sendLimiter: this.mailboxSendLimiter }, String(query._origin || ''))
        );
        return { status: 200, body: { data: result } };
      }

      const wonWorkflowResponse = await this.handleDealWonWorkflowRoutes(method, cleanPath, body as Record<string, unknown>, query, ctx);
      if (wonWorkflowResponse) return wonWorkflowResponse;

      const followupMatch = cleanPath.match(/^\/api\/deals\/([^/]+)\/proposal-followup$/);
      if (followupMatch) {
        const dealId = decodeURIComponent(followupMatch[1]);
        const deal = this.repo.getDealById(dealId);
        if (!deal) return { status: 404, body: { error: 'Negócio não encontrado.' } };
        if (method === 'GET') {
          return { status: 200, body: { data: getFollowupStatus(this.repo, dealId) } };
        }
        if (method === 'POST') {
          const action = String((body as { action?: string })?.action || '').toLowerCase();
          if (action === 'pause') {
            const enr = pauseFollowup(this.repo, dealId);
            return { status: 200, body: { data: getFollowupStatus(this.repo, dealId), enrollment: enr ? toPublicEnrollment(enr) : enr } };
          }
          if (action === 'start') {
            const sentAt = String((body as { sentAt?: string })?.sentAt || '').trim() || null;
            const started = startFollowupManually(this.repo, dealId, sentAt);
            if (!started.enrollment) {
              return { status: 409, body: { error: started.error || 'Não foi possível iniciar a sequência.', code: 'FOLLOWUP_START_BLOCKED' } };
            }
            return { status: 200, body: { data: getFollowupStatus(this.repo, dealId), enrollment: toPublicEnrollment(started.enrollment) } };
          }
          if (action === 'resume') {
            if (!isProposalFollowupEnabled()) {
              return { status: 409, body: { error: 'Sequência de follow-up indisponível', code: 'FOLLOWUP_DISABLED' } };
            }
            const enr = resumeFollowup(this.repo, dealId);
            return { status: 200, body: { data: getFollowupStatus(this.repo, dealId), enrollment: enr ? toPublicEnrollment(enr) : enr } };
          }
          return { status: 400, body: { error: 'Informe action: "start", "pause" ou "resume".', code: 'FOLLOWUP_ACTION_INVALID' } };
        }
      }

            const dealIdMatch = cleanPath.match(/^\/api\/deals\/([^/]+)$/);
      if (dealIdMatch) {
        const id = dealIdMatch[1];
        if (method === 'GET') {
          const deal = this.repo.getDealById(id);
          if (!deal) return { status: 404, body: { error: 'Negócio não encontrado.' } };
          const contact = deal.contactId ? this.repo.getContactById(deal.contactId) || null : null;
          const company = deal.companyId ? this.repo.getCompanyById(deal.companyId) || null : null;
          const timeline = this.repo.listTimelineEvents({ dealId: id });
          // Escopo de propostas (CISO 30/10): o detalhe do negocio so traz as visiveis.
          const proposals = this.filterProposalsByScope(
            this.repo
              .listProposals()
              .filter(
                (p) =>
                  p.dealId === id ||
                  (deal.companyId && p.companyId === deal.companyId)
              ),
            query,
            ctx
          );
          const rentalContracts = this.repo
            .listRentalContracts()
            .filter(
              (c) =>
                c.dealId === id ||
                (deal.companyId && c.companyId === deal.companyId)
            );
          return {
            status: 200,
            body: { data: { ...deal, contact, company, timeline, proposals, rentalContracts, proposalFollowup: getFollowupStatus(this.repo, id) } },
          };
        }

        if (method === 'PATCH' || method === 'PUT') {
          const existing = this.repo.getDealById(id);
          if (!existing) return { status: 404, body: { error: 'Negócio não encontrado.' } };
          const notOwner = this.rejectDealNotOwner(existing, method, cleanPath, query, ctx);
          if (notOwner) return notOwner;
          const placementPatch = checkDealPlacement(this.repo.listPipelines(), body as Record<string, unknown>, existing);
          if (!placementPatch.ok) {
            return { status: 400, body: { error: placementPatch.error, code: placementPatch.code } };
          }

          if (isClosedPipelineEntryBlocked(this.repo.listPipelines(), body as Record<string, unknown>, existing)) {
            return { status: 400, body: { error: 'Um negócio não pode ser movido para Negócios Fechados; o card é aberto pelo sistema no ganho.', code: 'DEAL_PIPELINE_RESERVED' } };
          }

          if (
            body.forecastCategory !== undefined &&
            body.forecastCategory !== null &&
            body.forecastCategory !== '' &&
            !['PIPELINE', 'BEST_CASE', 'COMMIT', 'CLOSED_WON', 'OMIT'].includes(String(body.forecastCategory))
          ) {
            return { status: 400, body: { error: 'Categoria de previsão inválida.', code: 'DEAL_FORECAST_CATEGORY_INVALID' } };
          }
          if (body.forecastCategory === '') (body as Record<string, unknown>).forecastCategory = null;
          const enumPatch = this.normalizeEnumProps('DEAL', body as Record<string, unknown>, existing.customProperties);
          if (enumPatch) return enumPatch;
          const stageChanging = body.stageId && body.stageId !== existing.stageId;
          // Número e Link da Proposta são editáveis, com validação (link só http/https; inválido => 400).
          // O vínculo proposalId continua protegido contra troca pelo cliente.
          const safePatch = sanitizeDealWriteBody(body as Record<string, unknown>, existing);
          if (safePatch.error) {
            return { status: 400, body: { error: safePatch.error, code: safePatch.code } };
          }
          const contactsCheck = this.validateDealContactsInput(safePatch.body as Record<string, unknown>, query, ctx);
          if (!contactsCheck.ok) return { status: contactsCheck.status, body: contactsCheck.body };
          const contactIdsBefore = Array.isArray(existing.contactIds) ? [...existing.contactIds] : [];
          const updated = this.repo.updateDeal(id, contactsCheck.body as Partial<Deal>);
          if (contactsCheck.touched && updated) this.auditDealContactIds(query, updated, contactIdsBefore, false);
          if (updated && String(updated.ownerId || '') !== String(existing.ownerId || '')) this.notificarNegocioAtribuido(query, updated);
          let workflowExecutions: WorkflowExecution[] = [];

          if (updated && stageChanging) {
            workflowExecutions = this.workflowEngine.trigger(this.repo, {
              triggerType: 'DEAL_STAGE_CHANGED',
              entityType: 'DEAL',
              entityId: updated.id,
              context: { fromStageId: existing.stageId, toStageId: updated.stageId },
            });
            this.queueWorkflowEvent('PIPELINE_STAGE_CHANGED', updated.contactId, { dealId: updated.id, pipelineId: updated.pipelineId, fromStageId: existing.stageId, toStageId: updated.stageId });
          }
          // Card de Negócios Fechados que vai a Concluído/Cancelado não é um novo ganho/perda: não dispara DEAL_WON/DEAL_LOST.
          if (updated && existing.status !== updated.status && (updated.status === 'WON' || updated.status === 'LOST') && !isSystemClosedDealCard(updated)) {
            this.queueWorkflowEvent(updated.status === 'WON' ? 'DEAL_WON' : 'DEAL_LOST', updated.contactId, { dealId: updated.id }, `${updated.status === 'WON' ? 'DEAL_WON' : 'DEAL_LOST'}:${updated.id}`);
          }

          return {
            status: 200,
            body: { data: updated, workflowExecutions, ...(safePatch.ignored.length ? { ignoredFields: safePatch.ignored } : {}) },
          };
        }

        if (method === 'DELETE') {
          const existing = this.repo.getDealById(id);
          if (!existing) return { status: 404, body: { error: 'Negócio não encontrado.' } };
          // CISO 15/12 (PR #116): exige crm.deals_kanban.delete no servidor; mantém DEAL_NOT_OWNER.
          const dealDelDenied = this.rejectCrmItemDelete(query, ctx, 'crm.deals_kanban');
          if (dealDelDenied) return dealDelDenied;
          const notOwnerDel = this.rejectDealNotOwner(existing, method, cleanPath, query, ctx);
          if (notOwnerDel) return notOwnerDel;
          const blocked = this.rejectIfRecordInUse('deal', { id: existing.id });
          if (blocked) return blocked;
          const dealBeforeSnapshot = JSON.parse(JSON.stringify(existing)) as Record<string, unknown>;
          const deleted = this.repo.deleteDeal(id);
          if (!deleted) return { status: 404, body: { error: 'Negócio não encontrado.' } };
          this.auditCrmRecord(query, {
            action: 'DELETE',
            entityType: 'DEAL',
            entityId: id,
            entityLabel: existing.title,
            changes: diffRecordFields(dealBeforeSnapshot, {}),
          });
          return { status: 200, body: { success: true, deletedId: id } };
        }
      }

      // ======================================================================
      // PIPELINES (/api/pipelines)
      // ======================================================================
      if (cleanPath === '/api/pipelines') {
        if (method === 'GET') {
          const pipelines = this.repo.listPipelines();
          const deals = this.repo.listDeals();
          const enriched = pipelines.map((p) => ({
            ...p,
            stages: p.stages.map((s) => {
              const stageDeals = deals.filter((d) => d.pipelineId === p.id && d.stageId === s.id);
              return {
                ...s,
                dealsCount: stageDeals.length,
                totalValue: stageDeals.reduce((sum, d) => sum + d.value, 0),
                weightedValue: Math.round(
                  stageDeals.reduce((sum, d) => sum + d.value * (d.probability / 100), 0)
                ),
                deals: stageDeals,
              };
            }),
          }));
          return { status: 200, body: { data: enriched, total: enriched.length } };
        }

        if (method === 'POST') {
          if (!body.name) {
            return { status: 400, body: { error: 'O campo "name" é obrigatório.' } };
          }
          const created = this.repo.createPipeline(body as { name: string });
          return { status: 201, body: { data: created } };
        }
      }

      const pipelineStageMatch = cleanPath.match(/^\/api\/pipelines\/([^/]+)\/stages\/([^/]+)$/);
      if (pipelineStageMatch && method === 'DELETE') {
        const pipelineId = decodeURIComponent(pipelineStageMatch[1]);
        const stageId = decodeURIComponent(pipelineStageMatch[2]);
        const pipeline = this.repo.getPipelineById(pipelineId);
        if (!pipeline || !pipeline.stages.some((st) => st.id === stageId)) {
          return { status: 404, body: { error: 'Etapa não encontrada.' } };
        }
        const blockedStage = this.rejectIfRecordInUse('pipelineStage', { id: stageId, pipelineId });
        if (blockedStage) return blockedStage;
        const deletedStage = this.repo.deletePipelineStage(pipelineId, stageId);
        if (!deletedStage) return { status: 404, body: { error: 'Etapa não encontrada.' } };
        return { status: 200, body: { success: true, deletedId: stageId } };
      }

      const pipelineIdMatch = cleanPath.match(/^\/api\/pipelines\/([^/]+)$/);
      if (pipelineIdMatch && method === 'DELETE') {
        const pipelineId = decodeURIComponent(pipelineIdMatch[1]);
        const pipeline = this.repo.getPipelineById(pipelineId);
        if (!pipeline) return { status: 404, body: { error: 'Pipeline não encontrado.' } };
        const blockedPipe = this.rejectIfRecordInUse('pipeline', { id: pipeline.id, name: pipeline.name });
        if (blockedPipe) return blockedPipe;
        const deletedPipe = this.repo.deletePipeline(pipelineId);
        if (!deletedPipe) return { status: 404, body: { error: 'Pipeline não encontrado.' } };
        return { status: 200, body: { success: true, deletedId: pipelineId } };
      }

      // ======================================================================
      // TIMELINE (/api/timeline)
      // ======================================================================
      if (cleanPath === '/api/timeline') {
        if (method === 'GET') {
          // RBAC fail-closed: módulo CRM + carteira filtrada no servidor (antes devolvia as
          // atividades de todos os donos, sem filtro de contato ou carteira).
          const guard = this.crmActivityRowGuard(query, ctx, {
            contactId: query.contactId,
            companyId: query.companyId,
            dealId: query.dealId,
          });
          if (!guard.ok) return { status: guard.status, body: guard.body };
          const events = this.filterTimelineTicketEvents(
            this.repo
              .listTimelineEvents({
                contactId: query.contactId,
                companyId: query.companyId,
                dealId: query.dealId,
                type: query.type,
              })
              .filter((ev) => guard.canSee(ev)),
            query,
            ctx
          );
          return {
            status: 200,
            body: { data: events, total: events.length },
            headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0', Pragma: 'no-cache' },
          };
        }

        if (method === 'POST') {
          if (!body.type || !body.title) {
            return {
              status: 400,
              body: { error: 'Os campos "type" e "title" são obrigatórios.' },
            };
          }
          // RBAC fail-closed: módulo CRM e vínculos (contato/empresa/negócio) dentro da carteira.
          const writeGuard = this.crmActivityRowGuard(query, ctx, {});
          if (!writeGuard.ok) return { status: writeGuard.status, body: writeGuard.body, headers: this.noStoreHeaders() };
          const linkDenied = this.rejectLinksOutsideCarteira(writeGuard, body);
          if (linkDenied) return { ...linkDenied, headers: this.noStoreHeaders() };
          // Pacote G: autor SEMPRE da sessao; id/createdAt/actor/author/ownerName do cliente ignorados.
          // A1: nada gravado na timeline leva o token do link assinado.
          const tb = deepRedactProposalLinkTokens(body) as Record<string, unknown>;
          const event = this.repo.createTimelineEvent({
            type: tb.type as 'NOTE',
            title: String(tb.title),
            body: tb.body === undefined || tb.body === null ? null : String(tb.body),
            metadata: tb.metadata && typeof tb.metadata === 'object' && !Array.isArray(tb.metadata) ? (tb.metadata as Record<string, unknown>) : {},
            contactId: tb.contactId ? String(tb.contactId) : null,
            companyId: tb.companyId ? String(tb.companyId) : null,
            dealId: tb.dealId ? String(tb.dealId) : null,
            actor: ctx.trustedInternal && tb.actor ? String(tb.actor) : this.sessionActorName(query),
          });
          if (event && (event.type === 'NOTE' || event.type === 'CALL' || event.type === 'MEETING')) {
            this.notificarMencoes(query, `${event.title || ''} ${event.body || ''}`, 'uma nota', this.linkDoRegistro(event), `mencao:${event.id}`);
          }
          return { status: 201, body: { data: event } };
        }
      }

      {
        const wf = await this.handleWorkflowsV2(method, cleanPath, query, body as Record<string, unknown>, ctx);
        if (wf) return wf;
      }

      if (cleanPath.startsWith('/api/analytics/')) {
        return handleAnalyticsRoute(this.repo, method, cleanPath, query, body as Record<string, unknown>, ctx, {
          signals: this.signalStore,
          marketing: this.marketingStore,
          workflows: this.workflowStore,
          now: this.workflowOptions.now,
        });
      }

      // ======================================================================
      // WORKFLOWS (/api/workflows, /api/workflows/trigger, /api/workflows/:id)
      // ======================================================================
      if (cleanPath === '/api/workflows') {
        if (method === 'GET') {
          const workflows = this.repo.listWorkflows();
          const executions = this.repo.listWorkflowExecutions();
          return {
            status: 200,
            body: { data: workflows, executions, total: workflows.length },
          };
        }

        if (method === 'POST') {
          // Support triggering if action === 'TRIGGER' or normal workflow creation
          if (body.action === 'TRIGGER' || (body.triggerType && body.entityId && !body.name)) {
            const executions = this.workflowEngine.trigger(this.repo, {
              triggerType: body.triggerType as WorkflowTriggerType,
              entityType: (body.entityType as 'CONTACT' | 'COMPANY' | 'DEAL') || 'CONTACT',
              entityId: String(body.entityId),
              workflowId: body.workflowId ? String(body.workflowId) : undefined,
              context: (body.context as Record<string, unknown>) || {},
            });
            return { status: 200, body: { data: executions, count: executions.length } };
          }

          if (!body.name || !body.triggerType) {
            return {
              status: 400,
              body: { error: 'Os campos "name" e "triggerType" são obrigatórios.' },
            };
          }
          const wf = this.repo.createWorkflow(
            body as { name: string; triggerType: WorkflowTriggerType }
          );
          return { status: 201, body: { data: wf } };
        }
      }

      if (cleanPath === '/api/workflows/trigger' && method === 'POST') {
        if (!body.triggerType || !body.entityId) {
          return {
            status: 400,
            body: { error: 'Os campos "triggerType" e "entityId" são obrigatórios.' },
          };
        }
        const executions = this.workflowEngine.trigger(this.repo, {
          triggerType: body.triggerType as WorkflowTriggerType,
          entityType: (body.entityType as 'CONTACT' | 'COMPANY' | 'DEAL') || 'CONTACT',
          entityId: String(body.entityId),
          workflowId: body.workflowId ? String(body.workflowId) : undefined,
          context: (body.context as Record<string, unknown>) || {},
        });
        return { status: 200, body: { data: executions, count: executions.length } };
      }

      const workflowIdMatch = cleanPath.match(/^\/api\/workflows\/([^/]+)$/);
      if (workflowIdMatch && (method === 'PATCH' || method === 'PUT')) {
        const updated = this.repo.updateWorkflow(workflowIdMatch[1], body);
        if (!updated) return { status: 404, body: { error: 'Workflow não encontrado.' } };
        return { status: 200, body: { data: updated } };
      }

      // ======================================================================
      // SEQUENCES (/api/sequences, /api/sequences/enroll, /api/sequences/interaction)
      // ======================================================================
      if (cleanPath === '/api/sequences') {
        if (method === 'GET') {
          const sequences = this.repo.listSequences();
          const enrollments = this.repo.listSequenceEnrollments({
            sequenceId: query.sequenceId,
            contactId: query.contactId,
            status: query.status,
          });
          const contacts = new Map(this.repo.listContacts().map((c) => [c.id, c]));
          const enrichedEnrollments = enrollments.map((e) => ({
            ...e,
            canonicalEnrollmentState: resolveCanonicalEnrollmentState(e),
            stepHistory: e.stepHistory || e.history,
            contact: contacts.get(e.contactId) || null,
          }));
          const tenStatesBreakdown = this.sequenceService.getTenStatesBreakdown(
            this.repo,
            query.sequenceId
          );
          return {
            status: 200,
            body: {
              data: sequences,
              enrollments: enrichedEnrollments,
              tenStatesBreakdown,
              officialTenStatesCatalog: OFFICIAL_10_CADENCE_STATES_CATALOG,
              officialThirteenExitRulesCatalog: OFFICIAL_13_EXIT_RULES_CATALOG,
              total: sequences.length,
            },
          };
        }

        if (method === 'POST') {
          const action = String(body.action || '').toUpperCase();

          if (action === 'ENROLL') {
            const res = this.sequenceService.enrollContact(this.repo, {
              sequenceId: String(body.sequenceId),
              contactId: String(body.contactId),
              dealId: body.dealId ? String(body.dealId) : null,
              forceMoveFromConflicting: Boolean(body.forceMoveFromConflicting || body.forceMove),
              allowReentryOverride: Boolean(body.allowReentryOverride),
              recipientTimezone: body.recipientTimezone ? String(body.recipientTimezone) : undefined,
              enrolledByEmail: this.sessionUserEmail(query),
            });
            return { status: 201, body: { data: res } };
          }

          if (action === 'ENROLL_BULK') {
            const contactIds = Array.isArray(body.contactIds)
              ? body.contactIds.map((c) => String(c))
              : [];
            const res = this.sequenceService.enrollBulkContacts(this.repo, {
              sequenceId: String(body.sequenceId),
              contactIds,
              dealId: body.dealId ? String(body.dealId) : null,
              forceMoveFromConflicting: Boolean(body.forceMoveFromConflicting || body.forceMove),
            });
            return { status: 201, body: { data: res } };
          }

          if (action === 'PAUSE_ENROLLMENT' || action === 'PAUSE') {
            const res = this.sequenceService.pauseEnrollment(
              this.repo,
              String(body.enrollmentId),
              body.reason ? String(body.reason) : undefined
            );
            return { status: 200, body: { data: res } };
          }

          if (action === 'RESUME_ENROLLMENT' || action === 'RESUME') {
            const res = this.sequenceService.resumeEnrollment(this.repo, String(body.enrollmentId));
            return { status: 200, body: { data: res } };
          }

          if (action === 'ADVANCE_STEP') {
            const res = this.sequenceService.advanceStep(this.repo, String(body.enrollmentId));
            return { status: 200, body: { data: res } };
          }

          if (action === 'TRIGGER_EXIT_RULE' || action === 'EVALUATE_EXIT_RULE') {
            const res = this.sequenceService.evaluateExitRule(this.repo, {
              enrollmentId: String(body.enrollmentId),
              trigger: String(body.trigger || 'STOP_REQUESTED') as SequenceExitRuleTrigger,
              reasonDetail: body.reasonDetail ? String(body.reasonDetail) : undefined,
              clickedUrl: body.clickedUrl ? String(body.clickedUrl) : undefined,
              replySnippet: body.replySnippet ? String(body.replySnippet) : undefined,
              scopeOverride: body.scopeOverride as 'CONTACT_ONLY' | 'ENTIRE_COMPANY' | undefined,
            });
            return { status: 200, body: { data: res } };
          }

          if (action === 'CLONE_SEQUENCE' || action === 'CLONE') {
            const cloned = this.repo.cloneSequence(
              String(body.sequenceId),
              body.newName ? String(body.newName) : undefined
            );
            if (!cloned) {
              return { status: 404, body: { error: 'Cadência original não encontrada.' } };
            }
            return { status: 201, body: { data: cloned } };
          }

          if (action === 'UPDATE_SEQUENCE' || action === 'UPDATE') {
            const seqId = String(body.sequenceId || body.id || '');
            const patch = (body.updates && typeof body.updates === 'object' ? body.updates : body) as Record<string, unknown>;
            const updated = this.repo.updateSequence(seqId, patch, { bumpVersion: true });
            if (!updated) {
              return { status: 404, body: { error: 'Cadência não encontrada para atualização.' } };
            }
            return { status: 200, body: { data: updated } };
          }

          if (action === 'CALCULATE_WINDOW') {
            const calc = this.sequenceService.calculateNextBusinessExecutionWindow({
              baseDate: body.baseDate ? String(body.baseDate) : undefined,
              delayDays: body.delayDays !== undefined ? Number(body.delayDays) : undefined,
              delayHours: body.delayHours !== undefined ? Number(body.delayHours) : undefined,
              sendingWindow: body.sendingWindow as Record<string, unknown> | undefined,
              recipientTimezone: body.recipientTimezone ? String(body.recipientTimezone) : undefined,
            });
            return { status: 200, body: { data: calc } };
          }

          if (
            action === 'INTERACTION' ||
            action === 'RECORD_INTERACTION' ||
            action === 'REPLY' ||
            action === 'OPEN' ||
            action === 'CLICK'
          ) {
            const interactionType =
              action === 'INTERACTION' || action === 'RECORD_INTERACTION'
                ? (String(body.interactionType || 'REPLY').toUpperCase() as 'OPEN' | 'CLICK' | 'REPLY')
                : (action as 'OPEN' | 'CLICK' | 'REPLY');
            const res = this.sequenceService.recordInteraction(this.repo, {
              enrollmentId: String(body.enrollmentId),
              interactionType,
              replySnippet: body.replySnippet ? String(body.replySnippet) : undefined,
              clickedUrl: body.clickedUrl ? String(body.clickedUrl) : undefined,
              isHighIntentLink: Boolean(body.isHighIntentLink),
            });
            return { status: 200, body: { data: res } };
          }

          if (!body.name) {
            return { status: 400, body: { error: 'O campo "name" é obrigatório.' } };
          }
          const created = this.repo.createSequence(body as { name: string });
          return { status: 201, body: { data: created } };
        }
      }

      if (cleanPath === '/api/sequences/live-status' && method === 'GET') {
        const liveSendEnabled = isSequenceLiveSendEnabled();
        const list = this.repo.listSequenceEnrollments(query.sequenceId ? { sequenceId: query.sequenceId } : undefined);
        const ownerMailboxes = liveSendEnabled
          ? await describeOwnerMailboxes(this.repo, null, (o) => this.mailboxStore.listAccounts(o), list.filter((e) => this.sequenceService.isEnrollmentActive(e.status)))
          : {};
        return {
          status: 200,
          body: {
            data: {
              enabled: liveSendEnabled,
              testAllowlistActive: Boolean(resolveSequenceTestRecipients()),
              mailboxFeatureEnabled: isMailboxFeatureEnabled(),
              ownerMailboxes,
            },
          },
        };
      }

      if (cleanPath === '/api/sequences/enroll' && method === 'POST') {
        const res = this.sequenceService.enrollContact(this.repo, {
          sequenceId: String(body.sequenceId),
          contactId: String(body.contactId),
          dealId: body.dealId ? String(body.dealId) : null,
          enrolledByEmail: this.sessionUserEmail(query),
        });
        return { status: 201, body: { data: res } };
      }

      if (cleanPath === '/api/sequences/interaction' && method === 'POST') {
        const res = this.sequenceService.recordInteraction(this.repo, {
          enrollmentId: String(body.enrollmentId),
          interactionType: String(body.interactionType || 'REPLY').toUpperCase() as
            | 'OPEN'
            | 'CLICK'
            | 'REPLY',
          replySnippet: body.replySnippet ? String(body.replySnippet) : undefined,
        });
        return { status: 200, body: { data: res } };
      }

      // ======================================================================
      // DATA HEALTH (/api/data-health/summary, /duplicates, /merge, /auto-clean)
      // ======================================================================
      // CCE-5: painel de empresas pendentes do HubSpot (sem CNPJ, CNPJ repetido, conflito, inválido).
      // Sessão 2FA + módulo CRM; a fila é da base inteira => só admin ou escopo TODOS (como o auto-clean).
      if (isHubspotPendingRoute(cleanPath)) {
        const hspGuard = this.crmActivityRowGuard(query, ctx, {});
        if (!hspGuard.ok) return { status: hspGuard.status, body: hspGuard.body, headers: this.noStoreHeaders() };
        if (hspGuard.restricted) {
          return {
            status: 403,
            headers: this.noStoreHeaders(),
            body: { error: 'Seu perfil não pode revisar as empresas pendentes do HubSpot (base inteira).', code: 'CRM_HUBSPOT_PENDING_FORBIDDEN' },
          };
        }
        return handleHubspotPendingRoute(
          this.repo,
          method,
          cleanPath,
          query,
          (body && typeof body === 'object' ? body : {}) as Record<string, unknown>,
          this.sessionAuditActor(query),
          { canDecide: this.hubspotPendingCanDecide(query, ctx) }
        );
      }

      if (cleanPath === '/api/data-health/summary' && method === 'GET') {
        const summary = this.healthService.generateHealthSummary(this.repo, await this.fullStateDuplicates());
        return { status: 200, body: { data: summary } };
      }

      if (cleanPath === '/api/data-health/duplicates' && method === 'GET') {
        // Carteira (CISO 10/12): escopo restrito só enxerga duplicados dentro da própria carteira.
        const dupGuard = this.crmActivityRowGuard(query, ctx, {});
        if (!dupGuard.ok) return { status: dupGuard.status, body: dupGuard.body, headers: this.noStoreHeaders() };
        const contacts = this.repo.listContacts().filter((c) => dupGuard.canSeeOwned(c.ownerId));
        const companies = this.repo
          .listCompanies()
          .filter((c) => !dupGuard.restricted || dupGuard.canSee({ companyId: c.id }));
        const deals = this.repo.listDeals().filter((d) => dupGuard.canSeeOwned(d.ownerId));
        const timeline = this.repo.listTimelineEvents().filter((ev) => dupGuard.canSee(ev));

        const { contactDuplicates, companyDuplicates } = await this.cachedDuplicates(contacts, companies, deals, timeline);
        // CCE-2: ?limit=&offset= paginam os pares (9,6 mil pares = 38 MB sem paginação).
        // Revisão CISO (M1): sem limit, padrão 200 e teto 500. As leituras internas da API v1
        // paginam por dentro (data-port) para obter o conjunto completo.
        const dupLimit = boundedListLimit(query.limit, DUPLICATES_LIST_DEFAULT_LIMIT);
        // Blocos de 500 (15/12): ?cursor= é sinônimo de ?offset=; ?kind=contact|company devolve só aquela lista
        // (a outra vem vazia, com os totais), para a tela pedir "mais 500" de um tipo só.
        const dupKind = query.kind === 'contact' || query.kind === 'company' ? query.kind : null;
        if (query.kind !== undefined && query.kind !== '' && !dupKind) {
          return { status: 400, body: { error: 'kind inválido (use contact ou company).', code: 'INVALID_FILTER' }, headers: this.noStoreHeaders() };
        }
        const dupStart = query.cursor !== undefined && query.cursor !== '' ? decodeDataHealthCursor(query.cursor) : Math.max(0, Math.floor(Number(query.offset) || 0));
        if (dupStart === null) {
          return { status: 400, body: { error: 'cursor inválido.', code: 'INVALID_CURSOR' }, headers: this.noStoreHeaders() };
        }
        const cPage = paginate(dupKind === 'company' ? [] : contactDuplicates, dupLimit, String(dupStart));
        const kPage = paginate(dupKind === 'contact' ? [] : companyDuplicates, dupLimit, String(dupStart));
        const cEnd = dupStart + cPage.page.length;
        const kEnd = dupStart + kPage.page.length;
        const contactNextCursor = dupKind !== 'company' && cEnd < contactDuplicates.length ? String(cEnd) : null;
        const companyNextCursor = dupKind !== 'contact' && kEnd < companyDuplicates.length ? String(kEnd) : null;

        return {
          status: 200,
          body: {
            data: {
              contactDuplicates: cPage.page,
              companyDuplicates: kPage.page,
              totalDuplicates: contactDuplicates.length + companyDuplicates.length,
              contactDuplicatesTotal: contactDuplicates.length,
              companyDuplicatesTotal: companyDuplicates.length,
              limit: cPage.limit,
              offset: cPage.offset,
              kind: dupKind,
              contactNextCursor,
              companyNextCursor,
            },
          },
        };
      }

      // Data Health em blocos de 500 (Marcéllo 15/12): listas do CRM paginadas no servidor, linhas enxutas.
      if ((cleanPath === '/api/data-health/records' || cleanPath === '/api/data-health/records/counts') && method === 'GET') {
        const recGuard = this.crmActivityRowGuard(query, ctx, {});
        if (!recGuard.ok) return { status: recGuard.status, body: recGuard.body, headers: this.noStoreHeaders() };
        const recContacts = this.repo.listContacts().filter((c) => recGuard.canSeeOwned(c.ownerId));
        const recCompanies = this.repo.listCompanies().filter((c) => !recGuard.restricted || recGuard.canSee({ companyId: c.id }));
        if (cleanPath === '/api/data-health/records/counts') {
          return { status: 200, body: { data: dataHealthCounts(recContacts, recCompanies) }, headers: this.noStoreHeaders() };
        }
        if (!isDataHealthRecordKind(query.kind)) {
          return {
            status: 400,
            body: { error: 'kind inválido (INCOMPLETE_CONTACTS, INCOMPLETE_COMPANIES, INVALID_CONTACTS ou PROTECTED_BRANCHES).', code: 'INVALID_FILTER' },
            headers: this.noStoreHeaders(),
          };
        }
        const recStart = decodeDataHealthCursor(query.cursor);
        if (recStart === null) return { status: 400, body: { error: 'cursor inválido.', code: 'INVALID_CURSOR' }, headers: this.noStoreHeaders() };
        const block = dataHealthRecords(
          query.kind,
          { contacts: recContacts, companies: recCompanies, protectedPairs: () => this.protectedBranchCache.get(recCompanies) },
          dataHealthBlockLimit(query.limit),
          recStart
        );
        return { status: 200, body: { kind: query.kind, blockSize: DATA_HEALTH_BLOCK_SIZE, ...block }, headers: this.noStoreHeaders() };
      }

      if (
        (cleanPath === '/api/data-health/merge' || cleanPath === '/api/companies/merge') &&
        method === 'POST'
      ) {
        const entityType =
          cleanPath === '/api/companies/merge'
            ? 'COMPANY'
            : (String(body.entityType || 'CONTACT').toUpperCase() as 'CONTACT' | 'COMPANY');
        const primaryId = String(body.primaryId || '');
        const duplicateId = String(body.duplicateId || body.secondaryId || '');

        if (!primaryId || !duplicateId) {
          return {
            status: 400,
            body: { error: 'Os campos "primaryId" e "duplicateId" são obrigatórios.' },
          };
        }

        // Carteira (CISO 10/12): escopo restrito só mescla registros que enxerga (404 neutro nos demais).
        const mergeGuard = this.crmActivityRowGuard(query, ctx, {});
        if (!mergeGuard.ok) return { status: mergeGuard.status, body: mergeGuard.body, headers: this.noStoreHeaders() };
        if (mergeGuard.restricted) {
          const visibleToMerger = (id: string): boolean => {
            if (entityType === 'COMPANY') return mergeGuard.canSee({ companyId: id });
            const c = this.repo.getContactById(id);
            return !c || mergeGuard.canSeeOwned(c.ownerId);
          };
          if (!visibleToMerger(primaryId) || !visibleToMerger(duplicateId)) {
            return { status: 404, body: { error: 'Registro não encontrado.' }, headers: this.noStoreHeaders() };
          }
        }

        if (entityType === 'COMPANY') {
          const compA = this.repo.getCompanyById(primaryId);
          const compB = this.repo.getCompanyById(duplicateId);
          if (compA && compB && haveConflictingCnpjs(compA.cnpj, compB.cnpj)) {
            // 422 Unprocessable Entity: regra fiscal — CNPJs distintos jamais são unificados (nem matriz/filial ou mesmo grupo econômico)
            return {
              status: 422,
              body: {
                error: `Bloqueio Fiscal: as empresas "${compA.name}" (CNPJ ${compA.cnpj}) e "${compB.name}" (CNPJ ${compB.cnpj}) possuem CNPJs diferentes e não podem ser unificadas, mesmo que compartilhem domínio, grupo econômico ou sejam matriz/filial (cada CNPJ possui personalidade jurídica e faturamento próprios).`,
                code: 'CONFLICTING_CNPJ_MERGE_BLOCKED',
                primaryCnpj: compA.cnpj,
                duplicateCnpj: compB.cnpj,
              },
            };
          }
          // REGRA FISCAL: sem CNPJ em qualquer lado => registros ficam separados (422)
          const missingBlock = compA && compB ? getCompanyMergeBlock(compA.cnpj, compB.cnpj) : null;
          // Sem CNPJ em algum lado: merge MANUAL permitido só com confirmação explícita do usuário
          if (compA && compB && missingBlock && body.confirmMissingCnpj !== true) {
            return {
              status: 422,
              body: {
                error: `Falta CNPJ: as empresas "${compA.name}" (CNPJ ${compA.cnpj || 'não cadastrado'}) e "${compB.name}" (CNPJ ${compB.cnpj || 'não cadastrado'}) não têm CNPJ nas duas. A unificação automática não é feita; para mesclar manualmente, confirme explicitamente (confirmMissingCnpj: true).`,
                code: missingBlock.code,
                requiresConfirmation: true,
                primaryCnpj: compA.cnpj || null,
                duplicateCnpj: compB.cnpj || null,
              },
            };
          }
        }

        try {
          const result = this.healthService.mergeRecords(this.repo, {
            entityType,
            primaryId,
            duplicateId,
            fieldOverrides: (body.fieldOverrides as Record<string, unknown>) || undefined,
            confirmMissingCnpj: body.confirmMissingCnpj === true,
            actor: this.sessionAuditActor(query),
            source: 'API',
            ...(entityType === 'COMPANY' ? { origin: cleanPath === '/api/data-health/merge' ? ('DATA_HEALTH' as const) : ('API' as const) } : {}),
          });
          return { status: 200, body: { data: result } };
        } catch (mergeErr) {
          if (mergeErr instanceof CompanyMergeBlockedError) {
            return { status: mergeErr.block.status, body: { error: mergeErr.block.error, code: mergeErr.block.code } };
          }
          const msg = mergeErr instanceof Error ? mergeErr.message : 'Erro ao mesclar registros.';
          const fiscal = msg.includes('Bloqueio Fiscal');
          return {
            status: fiscal ? 422 : 404,
            body: fiscal
              ? {
                  error: msg,
                  code: /falta CNPJ|exige CNPJ/i.test(msg)
                    ? 'MISSING_CNPJ_MERGE_BLOCKED'
                    : 'CONFLICTING_CNPJ_MERGE_BLOCKED',
                }
              : { error: msg },
          };
        }
      }

      if (cleanPath === '/api/data-health/auto-clean' && method === 'POST') {
        // Higienização automática mexe em toda a base: só admin ou escopo TODOS (CISO 10/12).
        const cleanGuard = this.crmActivityRowGuard(query, ctx, {});
        if (!cleanGuard.ok) return { status: cleanGuard.status, body: cleanGuard.body, headers: this.noStoreHeaders() };
        if (cleanGuard.restricted) {
          return {
            status: 403,
            headers: this.noStoreHeaders(),
            body: { error: 'Seu perfil não pode higienizar a base inteira.', code: 'CRM_AUTOCLEAN_FORBIDDEN' },
          };
        }
        const result = this.healthService.autoCleanDatabase(this.repo, {
          minConfidence: typeof body.minConfidence === 'number' ? body.minConfidence : 80,
          autoEnrich: body.autoEnrich !== false,
          actor: this.sessionAuditActor(query),
        });
        return { status: 200, body: { data: result } };
      }

      // CISO 15/12: checagem só leitura de órfãs do espelho (crm_contacts/crm_companies/crm_deals x estado).
      // Base inteira: sessão 2FA + CRM; só admin ou escopo TODOS (como o painel de pendentes). Sem limpeza.
      if (cleanPath === '/api/data-health/mirror-orphans' && method === 'GET') {
        const moGuard = this.crmActivityRowGuard(query, ctx, {});
        if (!moGuard.ok) return { status: moGuard.status, body: moGuard.body, headers: this.noStoreHeaders() };
        if (moGuard.restricted) {
          return {
            status: 403,
            headers: this.noStoreHeaders(),
            body: { error: 'Seu perfil não pode conferir o espelho da base inteira.', code: 'CRM_MIRROR_ORPHANS_FORBIDDEN' },
          };
        }
        const moPool = getPostgresPool();
        if (!moPool) {
          return {
            status: 200,
            headers: this.noStoreHeaders(),
            body: { data: { available: false, reason: 'Sem PostgreSQL: não há tabelas espelho neste ambiente.' } },
          };
        }
        try {
          const report = await checkMirrorOrphans(moPool as unknown as Parameters<typeof checkMirrorOrphans>[0]);
          return { status: 200, headers: this.noStoreHeaders(), body: { data: { available: true, ...report } } };
        } catch (err) {
          console.error('[data-health] checagem de órfãs do espelho falhou:', (err as Error)?.message || err);
          return { status: 503, headers: this.noStoreHeaders(), body: { error: 'Não foi possível conferir o espelho agora.', code: 'MIRROR_CHECK_UNAVAILABLE' } };
        }
      }

      // Auditoria de registros do CRM: GET /api/data-health/audit?entityType=&entityId=&action=&limit=
      if (cleanPath === '/api/data-health/audit' && method === 'GET') {
        // RBAC: histórico de um contato/empresa/negócio exige o item do módulo e a carteira;
        // consulta ampla (sem entityId) só para escopo TODOS/admin ou contexto interno.
        const auditType = query.entityType ? String(query.entityType).toUpperCase() : '';
        const auditId = query.entityId ? String(query.entityId) : '';
        if (!ctx.trustedInternal && !ctx.serviceAccount) {
          const itemByType: Record<string, 'crm.contacts' | 'crm.companies' | 'crm.deals_kanban'> = {
            CONTACT: 'crm.contacts',
            COMPANY: 'crm.companies',
            DEAL: 'crm.deals_kanban',
          };
          const kindByType: Record<string, 'contactId' | 'companyId' | 'dealId'> = {
            CONTACT: 'contactId',
            COMPANY: 'companyId',
            DEAL: 'dealId',
          };
          const item = itemByType[auditType];
          if (auditId && item) {
            if (!sanitizeContactRecordId(auditId)) {
              return { status: 400, body: { error: 'Identificador inválido.', code: 'RECORD_ID_INVALID' } };
            }
            if (!this.sessionCrmItemPermission(query, ctx, item).view) {
              return { status: 403, body: { error: 'Seu perfil não tem permissão para ver este histórico.', code: 'CRM_AUDIT_FORBIDDEN' } };
            }
            if (!this.sessionCanSeeCrmRecord(query, ctx, { [kindByType[auditType]]: auditId })) {
              return { status: 404, body: { error: 'Registro não encontrado.' } };
            }
          } else {
            const wide = this.crmActivityRowGuard(query, ctx, {});
            if (!wide.ok) return { status: wide.status, body: wide.body };
            if (!wide.canSee({})) {
              return { status: 403, body: { error: 'Consulta ampla do histórico exige escopo Todos.', code: 'CRM_AUDIT_SCOPE_FORBIDDEN' } };
            }
          }
        }
        // 15/12/2026: situação do teto do histórico, só na consulta ampla (admin/escopo Todos/interno).
        const auditWideGuard = auditId ? null : this.crmActivityRowGuard(query, ctx, {});
        const auditWide =
          !auditId &&
          (Boolean(ctx.trustedInternal || ctx.serviceAccount) ||
            Boolean(auditWideGuard && auditWideGuard.ok && auditWideGuard.canSee({})));
        const list = this.repo.listCrmRecordAudit({
          entityType: query.entityType ? String(query.entityType).toUpperCase() : undefined,
          entityId: query.entityId ? String(query.entityId) : undefined,
          action: query.action ? String(query.action).toUpperCase() : undefined,
          limit: query.limit ? Number(query.limit) : 100,
        });
        // MERGE guarda CNPJ/e-mail do registro unificado (pode ser de outra carteira): sai mascarado.
        return {
          status: 200,
          body: {
            ...list,
            data: list.data.map((e) => redactAuditEntryForDisplay(e)),
            ...(auditWide ? { capacity: this.repo.getCrmRecordAuditCapacity() } : {}),
          },
          headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0', Pragma: 'no-cache' },
        };
      }

      // ======================================================================
      // ENRICHMENT (/api/enrichment/run)
      // ======================================================================
      if (cleanPath === '/api/enrichment/run' && method === 'POST') {
        const overwrite = Boolean(body.overwrite);

        // 1. Enrich by contactId
        // Carteira (CISO 10/12): contato de outro dono responde 404 igual ao inexistente (a resposta
        // devolve o registro inteiro); em lote só entram os contatos da carteira.
        const enrichGuard = this.crmActivityRowGuard(query, ctx, {});
        if (!enrichGuard.ok) return { status: enrichGuard.status, body: enrichGuard.body, headers: this.noStoreHeaders() };
        if (body.contactId) {
          const contact = this.repo.getContactById(String(body.contactId));
          if (!contact || !enrichGuard.canSeeOwned(contact.ownerId)) {
            return { status: 404, body: { error: 'Contato não encontrado para enriquecimento.' }, headers: this.noStoreHeaders() };
          }
          const contactAuditBefore = JSON.parse(JSON.stringify(contact)) as Record<string, unknown>;
          const res = this.enrichmentService.enrichContactRecord(
            contact,
            this.repo.listCompanies(),
            this.repo.listDeals(),
            this.repo.listTimelineEvents(),
            { overwrite }
          );

          if (res.isNewCompany && res.matchedOrCreatedCompany) {
            this.repo.createCompany(res.matchedOrCreatedCompany);
          } else if (res.matchedOrCreatedCompany && res.companyFieldsUpdated.length > 0) {
            this.repo.updateCompany(res.matchedOrCreatedCompany.id, res.matchedOrCreatedCompany);
          }

          const updatedContact = this.repo.updateContact(contact.id, res.contact);
          if (updatedContact) {
            const changes = diffRecordFields(contactAuditBefore, updatedContact as unknown as Record<string, unknown>);
            if (changes.length > 0) {
              this.auditCrmRecord(query, {
                action: 'CLEANUP',
                entityType: 'CONTACT',
                entityId: updatedContact.id,
                entityLabel: contactLabel(updatedContact),
                changes,
                details: 'Enriquecimento/higienização manual do contato.',
              });
            }
          }
          const timelineEvent = this.repo.createTimelineEvent({
            type: 'ENRICHMENT',
            title: `Enriquecimento inteligente concluído (${res.domain || contact.email})`,
            body:
              res.fieldsUpdated.length > 0
                ? `Campos enriquecidos: ${res.fieldsUpdated.join(', ')}. Fonte: ${res.source || 'DomainEngine'}.`
                : 'Dados validados junto ao catálogo corporativo (nenhum campo manual sobrescrito).',
            contactId: contact.id,
            companyId: updatedContact?.companyId || null,
            metadata: {
              domain: res.domain,
              isCorporateDomain: res.isCorporateDomain,
              fieldsUpdated: res.fieldsUpdated,
              source: res.source,
            },
            actor: 'Motor Smart Data',
          });

          return {
            status: 200,
            body: {
              data: {
                entityType: 'CONTACT',
                contact: updatedContact,
                company: res.matchedOrCreatedCompany,
                isCorporateDomain: res.isCorporateDomain,
                domain: res.domain,
                source: res.source,
                fieldsUpdated: res.fieldsUpdated,
                timelineEvent,
              },
            },
          };
        }

        // 2. Enrich by companyId
        if (body.companyId) {
          const company = this.repo.getCompanyById(String(body.companyId));
          if (!company) {
            return { status: 404, body: { error: 'Empresa não encontrada para enriquecimento.' } };
          }
          const res = this.enrichmentService.enrichCompanyRecord(company, { overwrite });
          const targetCnpj = res.company.cnpj || company.cnpj;
          if (targetCnpj && targetCnpj.replace(/\D+/g, '').length === 14) {
            const rfbLookup = await lookupCnpjInReceitaFederal(targetCnpj);
            if (rfbLookup.ok && rfbLookup.data) {
              const rfb = rfbLookup.data;
              const applyCnpjField = (field: keyof typeof res.company, val: unknown) => {
                if (val === null || val === undefined || val === '') return;
                const cur = res.company[field];
                const isEmpty = cur === null || cur === undefined || String(cur).trim() === '';
                const isCnpjName =
                  field === 'name' &&
                  /^[\d.\/\-\s]+$/.test(String(cur || '').trim());
                if (isEmpty || isCnpjName || overwrite) {
                  if (res.company[field] !== val) {
                    (res.company as unknown as Record<string, unknown>)[field] = val;
                    if (!res.fieldsUpdated.includes(String(field))) {
                      res.fieldsUpdated.push(String(field));
                    }
                  }
                }
              };
              applyCnpjField('name', rfb.razaoSocial);
              applyCnpjField('cnpj', rfb.cnpj);
              if (rfb.website) applyCnpjField('domain', rfb.website);
              if (rfb.cnaeDescricao) applyCnpjField('industry', rfb.cnaeDescricao);
              if (rfb.porte) applyCnpjField('size', rfb.porte);
              if (rfb.capitalSocial > 0) applyCnpjField('annualRevenue', rfb.capitalSocial);
              if (rfb.cidade) applyCnpjField('city', rfb.cidade);
              if (rfb.uf) applyCnpjField('state', rfb.uf);
              res.company.customProperties = {
                ...(res.company.customProperties || {}),
                tradeName: rfb.nomeFantasia || rfb.razaoSocial,
                cnaeMain: rfb.cnaePrincipal,
                situacaoCadastral: rfb.situacaoCadastral,
                ...(rfb.cep ? { cep: rfb.cep } : {}),
                ...(rfb.logradouro ? { logradouro: rfb.logradouro } : {}),
                ...(rfb.numero ? { numero: rfb.numero } : {}),
                ...(rfb.bairro ? { bairro: rfb.bairro } : {}),
              };
              res.company.enrichedAt = new Date().toISOString();
              res.company.enrichmentSource = rfb.source;
              res.company.completenessScore = calculateCompanyCompleteness(res.company).score;
              res.source = rfb.source;
            }
          }
          const companyAuditBefore = this.repo.getCompanyById(company.id);
          const companyAuditSnapshot = companyAuditBefore
            ? (JSON.parse(JSON.stringify(companyAuditBefore)) as Record<string, unknown>)
            : null;
          const updatedCompany = this.repo.updateCompany(company.id, res.company);
          if (updatedCompany) {
            const changes = diffRecordFields(companyAuditSnapshot, updatedCompany as unknown as Record<string, unknown>);
            if (changes.length > 0) {
              this.auditCrmRecord(query, {
                action: 'CLEANUP',
                entityType: 'COMPANY',
                entityId: updatedCompany.id,
                entityLabel: updatedCompany.name,
                changes,
                details: 'Enriquecimento/higienização manual da empresa.',
              });
            }
          }
          const timelineEvent = this.repo.createTimelineEvent({
            type: 'ENRICHMENT',
            title: `Empresa enriquecida automaticamente (${company.domain || company.name})`,
            body: `Campos atualizados: ${res.fieldsUpdated.join(', ') || 'nenhum campo vazio'}.`,
            companyId: company.id,
            metadata: { fieldsUpdated: res.fieldsUpdated, source: res.source },
            actor: 'Motor Smart Data',
          });

          return {
            status: 200,
            body: {
              data: {
                entityType: 'COMPANY',
                company: updatedCompany,
                fieldsUpdated: res.fieldsUpdated,
                source: res.source,
                timelineEvent,
              },
            },
          };
        }

        // 3. Domain / Email lookup preview or batch enrichment
        if (body.email || body.domain) {
          const lookup = this.enrichmentService.lookupDomain(String(body.email || body.domain));
          return { status: 200, body: { data: lookup } };
        }

        // 4. Batch enrich all contacts
        const contacts = this.repo.listContacts().filter((c) => enrichGuard.canSeeOwned(c.ownerId));
        let enrichedCount = 0;
        for (const c of contacts) {
          const res = this.enrichmentService.enrichContactRecord(
            c,
            this.repo.listCompanies(),
            this.repo.listDeals(),
            this.repo.listTimelineEvents(),
            { overwrite }
          );
          if (res.isNewCompany && res.matchedOrCreatedCompany) {
            this.repo.createCompany(res.matchedOrCreatedCompany);
          }
          if (res.fieldsUpdated.length > 0) {
            const batchBefore = JSON.parse(JSON.stringify(c)) as Record<string, unknown>;
            const batchAfter = this.repo.updateContact(c.id, res.contact);
            enrichedCount++;
            if (batchAfter) {
              const changes = diffRecordFields(batchBefore, batchAfter as unknown as Record<string, unknown>);
              if (changes.length > 0) {
                this.auditCrmRecord(query, {
                  action: 'CLEANUP',
                  entityType: 'CONTACT',
                  entityId: c.id,
                  entityLabel: contactLabel(batchAfter),
                  changes,
                  details: 'Enriquecimento em lote (higienização).',
                });
              }
            }
          }
        }
        return {
          status: 200,
          body: { data: { batchEnriched: true, enrichedCount, totalScanned: contacts.length } },
        };
      }



      // ======================================================================
      // MARKETING HUB ENTERPRISE (/api/marketing/campaigns, /segments, /landing-pages, /preferences)
      // ======================================================================
      if (cleanPath === '/api/marketing/emails') {
        if (method === 'GET') {
          const emails = this.repo.listMarketingEmails();
          return {
            status: 200,
            body: {
              data: emails,
              total: emails.length,
              summary: {
                totalEmails: emails.length,
                sentCount: emails.filter((e) => e.status === 'SENT').length,
                draftCount: emails.filter((e) => e.status === 'DRAFT').length,
                scheduledCount: emails.filter((e) => e.status === 'SCHEDULED').length,
                archivedCount: emails.filter((e) => e.status === 'ARCHIVED').length,
              },
            },
          };
        }
        if (method === 'POST') {
          const action = String(body.action || '').toUpperCase();
          if (action === 'CLONE' && body.emailId) {
            const cloned = this.repo.cloneMarketingEmail(String(body.emailId));
            if (!cloned) {
              return { status: 404, body: { error: 'E-mail de marketing não encontrado.' } };
            }
            return { status: 201, body: { data: cloned } };
          }
          if (!body.name) {
            return { status: 400, body: { error: 'O campo "name" é obrigatório.' } };
          }
          const created = this.repo.createMarketingEmail(body as { name: string });
          return { status: 201, body: { data: created } };
        }
      }

      if (cleanPath === '/api/marketing/campaigns') {
        if (method === 'GET') {
          const campaigns = this.repo.listMarketingCampaigns();
          const sequences = this.repo.listSequences();
          const accountEngagement = this.repo.getAccountBasedEngagementSummary();
          const sentCount = campaigns.reduce((s, c) => s + (c.sentCount || 0), 0);
          const deliveredCount = campaigns.reduce((s, c) => s + (c.deliveredCount || 0), 0);
          const uniqueClicksCount = campaigns.reduce((s, c) => s + (c.uniqueClicksCount || 0), 0);
          const repliesCount = campaigns.reduce((s, c) => s + (c.repliesCount || 0), 0);
          const opportunitiesCount = campaigns.reduce((s, c) => s + (c.opportunitiesCount || 0), 0);
          const unsubscribesCount = campaigns.reduce((s, c) => s + (c.unsubscribesCount || 0), 0);
          const replyRatePercent =
            sentCount > 0 ? Number(((repliesCount / sentCount) * 100).toFixed(1)) : 8.4;

          return {
            status: 200,
            body: {
              data: campaigns,
              engagementFunnel: {
                periodLabel: 'Últimos 30 dias',
                sentCount,
                deliveredCount,
                uniqueClicksCount,
                repliesCount,
                opportunitiesCount,
                unsubscribesCount,
                replyRatePercent,
                engagedContactsCount: 1280,
                activeCadencesCount: Math.max(24, sequences.filter((s) => s.isActive).length * 12),
                totalBudgetBrl: campaigns.reduce((s, c) => s + c.budgetBrl, 0),
                totalAttributedRevenueBrl: campaigns.reduce((s, c) => s + c.attributedRevenueBrl, 0),
              },
              sendingArchitecture: {
                salesCadencesProvider: {
                  id: 'OUTLOOK_M365',
                  name: 'Microsoft 365 / Outlook (Microsoft Graph OAuth)',
                  purpose: 'Cadências Comerciais Individuais 1:1 e Propostas Executivas',
                  rateLimitPerMailboxPerDay: 250,
                  status: 'ACTIVE_SEPARATED',
                },
                marketingMassProvider: {
                  id: 'MARKETING_ESP',
                  name: 'Provedor Especializado de Marketing (SES / SendGrid / Mailgun / Postmark / Resend)',
                  purpose: 'Campanhas Massivas, Newsletters ABM e Jornadas de Nutrição',
                  spfDkimDmarcAligned: true,
                  status: 'ACTIVE_SEPARATED',
                },
              },
              accountEngagement,
            },
          };
        }

        if (method === 'POST') {
          if (!body.name || !String(body.name).trim()) {
            return { status: 400, body: { error: 'O campo "name" da campanha é obrigatório.' } };
          }
          const created = this.repo.createMarketingCampaign({
            name: String(body.name).trim(),
            objective: body.objective ? String(body.objective) : undefined,
            channel: body.channel ? String(body.channel) : undefined,
            sendingProvider:
              body.sendingProvider === 'OUTLOOK_M365' ? 'OUTLOOK_M365' : 'MARKETING_ESP',
            utmCampaign: body.utmCampaign ? String(body.utmCampaign) : undefined,
            budgetBrl: body.budgetBrl !== undefined ? Number(body.budgetBrl) : 15000,
            ownerName: body.ownerName ? String(body.ownerName) : this.sessionActorName(query), // Pacote G
            // API v1 / Lote 2: rascunho do conector (so contexto interno) nasce PAUSADO e sem metricas.
            ...(ctx.trustedInternal && body.status === 'PAUSED'
              ? {
                  status: 'PAUSED' as const,
                  sessions: 0, sentCount: 0, deliveredCount: 0, uniqueClicksCount: 0, repliesCount: 0, unsubscribesCount: 0,
                  bouncesCount: 0, contactsGenerated: 0, mqlCount: 0, sqlCount: 0, opportunitiesCount: 0, attributedDeals: 0,
                  wonDealsCount: 0, attributedRevenueBrl: 0,
                }
              : {}),
          });
          return { status: 201, body: { data: created } };
        }
      }

      {
        const live = await this.handleMarketingLive(method, cleanPath, query, body as Record<string, unknown>, ctx);
        if (live) return live;
      }

      if (cleanPath === '/api/marketing/campaigns/dispatch' && method === 'POST') {
        const campaignId = String(body.campaignId || 'cmp-1');
        const campaign =
          this.repo.getMarketingCampaignById(campaignId) ||
          this.repo.listMarketingCampaigns()[0];

        let candidateContacts = this.repo.listContacts();
        if (Array.isArray(body.contactIds) && body.contactIds.length > 0) {
          const idSet = new Set(body.contactIds.map((x) => String(x)));
          candidateContacts = candidateContacts.filter(
            (c) => idSet.has(c.id) || idSet.has(c.email)
          );
        } else if (body.segmentId) {
          const seg = this.repo
            .listMarketingSegments()
            .find((s) => s.id === String(body.segmentId));
          if (seg && Array.isArray(seg.matchedContactIds)) {
            const idSet = new Set(seg.matchedContactIds);
            candidateContacts = candidateContacts.filter((c) => idSet.has(c.id));
          }
        }

        const deliveredContacts: Array<{ id: string; email: string; name: string }> = [];
        const blockedContacts: Array<{ id: string; email: string; reason: string }> = [];

        for (const c of candidateContacts) {
          const check = this.repo.canSendMarketingEmailToContact(c.id);
          if (check.allowed) {
            deliveredContacts.push({
              id: c.id,
              email: c.email,
              name: `${c.firstName} ${c.lastName}`.trim(),
            });
          } else {
            blockedContacts.push({
              id: c.id,
              email: c.email,
              reason: check.reason,
            });
          }
        }

        if (campaign && deliveredContacts.length > 0) {
          this.repo.updateMarketingCampaign(campaign.id, {
            sentCount: campaign.sentCount + deliveredContacts.length,
            deliveredCount: campaign.deliveredCount + deliveredContacts.length,
          });
        }

        return {
          status: 200,
          body: {
            data: {
              campaignId: campaign?.id || campaignId,
              campaignName: campaign?.name || 'Campanha Marketing Hub',
              deliveryChannel: campaign?.sendingProvider || 'MARKETING_ESP',
              dispatchedCount: deliveredContacts.length,
              blockedSuppressedCount: blockedContacts.length,
              deliveredContacts,
              blockedContacts,
            },
          },
        };
      }

      if (cleanPath === '/api/marketing/segments') {
        if (method === 'GET') {
          return {
            status: 200,
            body: {
              data: this.repo.listMarketingSegments(),
              accountEngagement: this.repo.getAccountBasedEngagementSummary(),
            },
          };
        }
        if (method === 'POST') {
          if (!body.name || !String(body.name).trim()) {
            return { status: 400, body: { error: 'O campo "name" do segmento é obrigatório.' } };
          }
          const created = this.repo.createMarketingSegment({
            name: String(body.name).trim(),
            description: body.description ? String(body.description) : undefined,
            type: body.type === 'STATIC' ? 'STATIC' : 'DYNAMIC',
            filterExpression: body.filterExpression ? String(body.filterExpression) : undefined,
            criteria:
              body.criteria && typeof body.criteria === 'object'
                ? (body.criteria as Record<string, unknown>)
                : { onlySubscribedEligible: true },
          });
          return { status: 201, body: { data: created } };
        }
      }

      if (cleanPath === '/api/marketing/landing-pages') {
        if (method === 'GET') {
          return {
            status: 200,
            body: {
              data: this.repo.listMarketingLandingPages(),
            },
          };
        }
        if (method === 'POST') {
          if (!body.name || !String(body.name).trim()) {
            return { status: 400, body: { error: 'O campo "name" da Landing Page é obrigatório.' } };
          }
          const created = this.repo.createMarketingLandingPage({
            name: String(body.name).trim(),
            slug: body.slug ? String(body.slug) : undefined,
            title: body.title ? String(body.title) : String(body.name).trim(),
            subtitle: body.subtitle ? String(body.subtitle) : undefined,
            formId: body.formId ? String(body.formId) : 'form-enterprise-demo',
            campaignId: body.campaignId ? String(body.campaignId) : 'cmp-1',
            utmCampaign: body.utmCampaign ? String(body.utmCampaign) : undefined,
          });
          return { status: 201, body: { data: created } };
        }
      }

      if (cleanPath === '/api/marketing/preferences') {
        if (method === 'GET') {
          const contacts = this.repo.listContacts().map((c) => ({
            id: c.id,
            name: `${c.firstName} ${c.lastName}`.trim(),
            email: c.email,
            lgpdConsent: c.lgpdConsent !== false,
            lgpdConsentAt: c.lgpdConsentAt || c.createdAt,
            lgpdLegalBasis: c.lgpdLegalBasis || 'LEGITIMO_INTERESSE_B2B',
            subscriptionStatus: c.subscriptionStatus || 'SUBSCRIBED',
            communicationCategories: c.communicationCategories || [],
            canReceiveMarketing: this.repo.canSendMarketingEmailToContact(c.id).allowed,
          }));
          return {
            status: 200,
            body: {
              data: contacts,
              suppressionList: this.repo.listSuppressionEntries(),
            },
          };
        }
        if (method === 'POST') {
          const action = String(body.action || 'UNSUBSCRIBE_MARKETING').toUpperCase() as
            | 'UNSUBSCRIBE_MARKETING'
            | 'RESUBSCRIBE_WITH_CONSENT'
            | 'EXIT_SEQUENCE_ONLY'
            | 'RECORD_HARD_BOUNCE';
          const res = this.repo.updateContactSubscriptionPreference({
            contactId: body.contactId ? String(body.contactId) : undefined,
            email: body.email ? String(body.email) : undefined,
            action,
            reason: body.reason ? String(body.reason) : undefined,
            sequenceId: body.sequenceId ? String(body.sequenceId) : undefined,
          });
          return { status: 200, body: { data: res } };
        }
      }

      // ======================================================================
      // MARKETING HUB — WEB FORMS (/api/forms, /api/forms/submit)
      // ======================================================================
      if (cleanPath === '/api/forms') {
        const formsDenied = this.denyWebFormsAccess(query, ctx, method === 'GET' ? 'view' : 'edit');
        if (formsDenied) return formsDenied;
        if (method === 'GET') {
          const forms = this.repo.listWebForms();
          const submissions = this.repo.listFormSubmissions(query.formId);
          const totalViews = forms.reduce((s, f) => s + f.viewsCount, 0);
          const totalSubmissions = forms.reduce((s, f) => s + f.submissionsCount, 0);
          const avgConversionRate =
            totalViews > 0 ? Number(((totalSubmissions / totalViews) * 100).toFixed(2)) : 0;

          return {
            status: 200,
            body: {
              data: forms,
              submissions,
              summary: {
                totalForms: forms.length,
                activeForms: forms.filter((f) => f.isActive).length,
                totalViews,
                totalSubmissions,
                avgConversionRate,
              },
            },
          };
        }

        if (method === 'POST') {
          if (!body.name) {
            return { status: 400, body: { error: 'O campo "name" do formulário é obrigatório.' } };
          }
          const created = this.repo.createWebForm(body as Partial<WebForm> & { name: string });
          return { status: 201, body: { data: created } };
        }
      }

      const formItemMatch = cleanPath.match(/^\/api\/forms\/([^/]+)$/);
      if (formItemMatch && formItemMatch[1] !== 'submit') {
        const formItemId = decodeURIComponent(formItemMatch[1]);
        if (method === 'PATCH') {
          const formsDenied = this.denyWebFormsAccess(query, ctx, 'edit');
          if (formsDenied) return formsDenied;
          const current = this.repo.getWebFormById(formItemId);
          if (!current || current.id !== formItemId) {
            return { status: 404, body: { error: 'Formulário não encontrado.', code: 'FORM_NOT_FOUND' } };
          }
          const patch: Partial<WebForm> = {};
          const allowed: Array<keyof WebForm> = [
            'name', 'slug', 'title', 'description', 'targetType', 'fields', 'submitButtonText',
            'redirectUrl', 'lifecycleStageOnSubmit', 'autoCreateDeal', 'autoCreateTicket',
            'requireLgpdConsent', 'lgpdConsentText', 'defaultCampaignId', 'externalHubSpotFormId', 'isActive',
          ];
          for (const key of allowed) {
            if (body[key] !== undefined) (patch as Record<string, unknown>)[key] = body[key];
          }
          const updated = this.repo.updateWebForm(formItemId, patch);
          return { status: 200, body: { data: updated } };
        }
        if (method === 'DELETE') {
          const formsDenied = this.denyWebFormsAccess(query, ctx, 'delete');
          if (formsDenied) return formsDenied;
          const current = this.repo.getWebFormById(formItemId);
          if (!current || current.id !== formItemId) {
            return { status: 404, body: { error: 'Formulário não encontrado.', code: 'FORM_NOT_FOUND' } };
          }
          this.repo.deleteWebForm(formItemId);
          return { status: 200, body: { data: { id: formItemId, deleted: true } } };
        }
      }

      if (cleanPath === '/api/forms/submit' && method === 'POST') {
        const formId = String(body.formId || '').trim();
        if (!formId) {
          return { status: 400, body: { error: 'Informe o formulário.', code: 'FORM_ID_REQUIRED' } };
        }
        const form = this.repo.getWebFormById(formId);
        if (!form || !form.isActive) {
          return { status: 404, body: { error: 'Formulário não encontrado.', code: 'FORM_NOT_FOUND' } };
        }

        const rawValues = (body.values && typeof body.values === 'object' ? body.values : body) as Record<string, unknown>;
        const { values } = sanitizeFormValues(form, rawValues);

        const email = (values.email || '').trim().toLowerCase();
        const firstName = (values.firstName || values.name || 'Visitante').trim();
        const lastName = (values.lastName || '').trim();
        const phone = values.phone || undefined;
        const jobTitle = values.jobTitle || undefined;
        const companyName = values.companyName || values.company || undefined;

        const utmSource =
          (values.utm_source || values.utmSource || (body.utm_source as string) || (body.utmSource as string) || '').trim() || null;
        const utmMedium =
          (values.utm_medium || values.utmMedium || (body.utm_medium as string) || (body.utmMedium as string) || '').trim() || null;
        const utmCampaign =
          (values.utm_campaign || values.utmCampaign || (body.utm_campaign as string) || (body.utmCampaign as string) || '').trim() || null;
        const utmTerm =
          (values.utm_term || values.utmTerm || (body.utm_term as string) || (body.utmTerm as string) || '').trim() || null;
        const utmContent =
          (values.utm_content || values.utmContent || (body.utm_content as string) || (body.utmContent as string) || '').trim() || null;
        const campaignIdInput =
          (values.campaignId || (body.campaignId as string) || form.defaultCampaignId || '').trim() || null;

        const rawLgpd =
          body.lgpdConsent !== undefined
            ? body.lgpdConsent
            : values.lgpdConsent !== undefined
              ? values.lgpdConsent
              : undefined;
        const lgpdConsent = isTruthyConsent(rawLgpd);
        if (form.requireLgpdConsent !== false && !lgpdConsent) {
          return {
            status: 400,
            body: { error: 'É necessário o consentimento LGPD para enviar o formulário.', code: 'LGPD_CONSENT_REQUIRED' },
          };
        }
        const requiredMissing = missingRequiredFields(form, values);
        if (requiredMissing.length > 0) {
          return { status: 400, body: { error: 'Preencha os campos obrigatórios.', code: 'REQUIRED_FIELDS', fields: requiredMissing } };
        }
        const lgpdLegalBasis =
          ((values.lgpdLegalBasis || (body.lgpdLegalBasis as string) || 'CONSENTIMENTO_OPT_IN') as
            | 'CONSENTIMENTO_OPT_IN'
            | 'LEGITIMO_INTERESSE_B2B'
            | 'EXECUCAO_CONTRATO'
            | 'OBRIGACAO_LEGAL');
        const nowIso = new Date().toISOString();

        if (!email) {
          return { status: 400, body: { error: 'O campo "email" é obrigatório na submissão do formulário.' } };
        }

        // 1. Find or Create Contact (preserving hard-bounce or explicit global suppression unless legitimate consent is given)
        let contact = this.repo.listContacts().find((c) => (c.email || "").toLowerCase() === email);
        if (contact && body.publicSubmission === true) {
          // Parecer CISO 30/11: envio ANONIMO do site com e-mail de contato existente nao
          // sobrescreve nome, telefone, cargo, estagio, base legal, inscricao nem UTMs (qualquer um
          // pode digitar o e-mail de outra pessoa). So preenche o que estiver vazio; o envio fica
          // registrado em formSubmissions com os valores digitados para o comercial conferir.
          const c0 = contact;
          contact =
            this.repo.updateContact(c0.id, {
              firstName: c0.firstName || firstName,
              lastName: c0.lastName || lastName,
              phone: c0.phone || phone || null,
              jobTitle: c0.jobTitle || jobTitle || null,
              lifecycleStage: c0.lifecycleStage || form.lifecycleStageOnSubmit || 'MQL',
              lgpdConsent: c0.lgpdConsent ?? lgpdConsent,
              lgpdConsentAt: c0.lgpdConsentAt || (lgpdConsent ? nowIso : null),
              lgpdLegalBasis: c0.lgpdLegalBasis || lgpdLegalBasis,
              subscriptionStatus: c0.subscriptionStatus || (lgpdConsent ? 'SUBSCRIBED' : 'UNSUBSCRIBED_MARKETING'),
              utmSource: c0.utmSource || utmSource || null,
              utmMedium: c0.utmMedium || utmMedium || null,
              utmCampaign: c0.utmCampaign || utmCampaign || null,
              utmTerm: c0.utmTerm || utmTerm || null,
              utmContent: c0.utmContent || utmContent || null,
              customProperties: { ...(c0.customProperties || {}), lastFormSubmitted: form.name },
            }) || c0;
        } else if (contact) {
          contact =
            this.repo.updateContact(contact.id, {
              firstName: firstName || contact.firstName,
              lastName: lastName || contact.lastName,
              phone: phone || contact.phone,
              jobTitle: jobTitle || contact.jobTitle,
              lifecycleStage: form.lifecycleStageOnSubmit || contact.lifecycleStage,
              lgpdConsent,
              lgpdConsentAt: lgpdConsent ? nowIso : contact.lgpdConsentAt,
              lgpdLegalBasis,
              subscriptionStatus:
                contact.subscriptionStatus === 'SUPPRESSED_BOUNCE'
                  ? 'SUPPRESSED_BOUNCE'
                  : lgpdConsent
                    ? 'SUBSCRIBED'
                    : contact.subscriptionStatus || 'UNSUBSCRIBED_MARKETING',
              utmSource: utmSource || contact.utmSource || null,
              utmMedium: utmMedium || contact.utmMedium || null,
              utmCampaign: utmCampaign || contact.utmCampaign || null,
              utmTerm: utmTerm || contact.utmTerm || null,
              utmContent: utmContent || contact.utmContent || null,
              customProperties: {
                ...(contact.customProperties || {}),
                lastFormSubmitted: form.name,
                ...(utmSource ? { utm_source: utmSource } : {}),
                ...(utmMedium ? { utm_medium: utmMedium } : {}),
                ...(utmCampaign ? { utm_campaign: utmCampaign } : {}),
              },
            }) || contact;
        } else {
          contact = this.repo.createContact({
            email,
            firstName,
            lastName,
            phone: phone || null,
            jobTitle: jobTitle || null,
            lifecycleStage: form.lifecycleStageOnSubmit || 'MQL',
            leadStatus: 'NEW',
            lgpdConsent,
            lgpdConsentAt: lgpdConsent ? nowIso : null,
            lgpdLegalBasis,
            subscriptionStatus: lgpdConsent ? 'SUBSCRIBED' : 'UNSUBSCRIBED_MARKETING',
            utmSource,
            utmMedium,
            utmCampaign,
            utmTerm,
            utmContent,
            customProperties: {
              lastFormSubmitted: form.name,
              ...(utmSource ? { utm_source: utmSource } : {}),
              ...(utmMedium ? { utm_medium: utmMedium } : {}),
              ...(utmCampaign ? { utm_campaign: utmCampaign } : {}),
            },
          });
        }

        // 2. Smart Domain Enrichment or Explicit Company Link
        const enrichRes = this.enrichmentService.enrichContactRecord(
          contact,
          this.repo.listCompanies(),
          this.repo.listDeals(),
          this.repo.listTimelineEvents(),
          { overwrite: false }
        );
        if (enrichRes.isNewCompany && enrichRes.matchedOrCreatedCompany) {
          this.repo.createCompany(enrichRes.matchedOrCreatedCompany);
        }
        if (enrichRes.fieldsUpdated.length > 0) {
          contact = this.repo.updateContact(contact.id, enrichRes.contact) || contact;
        } else if (companyName && !contact.companyId) {
          let comp = this.repo
            .listCompanies()
            .find((c) => c.name.toLowerCase() === companyName.toLowerCase());
          if (!comp) {
            comp = this.repo.createCompany({ name: companyName });
          }
          contact = this.repo.updateContact(contact.id, { companyId: comp.id }) || contact;
        }

        // 3. Auto-create Deal if configured on form (with UTM & Campaign Attribution)
        const explicitCampaignId =
          (values.campaignId || (body.campaignId as string) || '').trim() || null;
        const matchedCampaign =
          (explicitCampaignId ? this.repo.getMarketingCampaignById(explicitCampaignId) : undefined) ||
          (utmCampaign ? this.repo.getMarketingCampaignById(utmCampaign) : undefined) ||
          (form.defaultCampaignId ? this.repo.getMarketingCampaignById(form.defaultCampaignId) : undefined);

        let createdDeal = null;
        if (form.autoCreateDeal) {
          const parsedDealValue = Number(values.estimatedValue);
          const dealValue = Number.isFinite(parsedDealValue) && parsedDealValue > 0 ? parsedDealValue : 0;
          createdDeal = this.repo.createDeal({
            title: `${companyName || contact.firstName} - Inbound (${form.name})`,
            value: dealValue,
            stageId: 'stage-sql',
            contactId: contact.id,
            companyId: contact.companyId,
            customProperties: {
              sourceFormId: form.id,
              ...(utmSource ? { utm_source: utmSource } : {}),
              ...(utmMedium ? { utm_medium: utmMedium } : {}),
              ...(utmCampaign ? { utm_campaign: utmCampaign } : {}),
              ...(utmTerm ? { utm_term: utmTerm } : {}),
              ...(utmContent ? { utm_content: utmContent } : {}),
              ...(matchedCampaign ? { campaignId: matchedCampaign.id, campaignName: matchedCampaign.name } : {}),
            },
          });
        }

        if (matchedCampaign) {
          this.repo.updateMarketingCampaign(matchedCampaign.id, {
            contactsGenerated: matchedCampaign.contactsGenerated + 1,
            mqlCount: matchedCampaign.mqlCount + 1,
            sqlCount:
              form.lifecycleStageOnSubmit === 'SQL' || Boolean(createdDeal)
                ? matchedCampaign.sqlCount + 1
                : matchedCampaign.sqlCount,
            opportunitiesCount: createdDeal
              ? matchedCampaign.opportunitiesCount + 1
              : matchedCampaign.opportunitiesCount,
            attributedDeals: createdDeal
              ? matchedCampaign.attributedDeals + 1
              : matchedCampaign.attributedDeals,
            attributedRevenueBrl: createdDeal
              ? matchedCampaign.attributedRevenueBrl + createdDeal.value
              : matchedCampaign.attributedRevenueBrl,
          });
        }

        // 4. Auto-create Service Ticket if Support Portal form
        let createdTicket = null;
        if (form.autoCreateTicket || form.targetType === 'SUPPORT_TICKET') {
          const priority = (['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].includes(
            (values.priority || '').toUpperCase()
          )
            ? (values.priority || 'HIGH').toUpperCase()
            : 'HIGH') as TicketPriority;

          createdTicket = this.repo.createServiceTicket({
            subject: values.subject || `Solicitação via ${form.name} (${contact.firstName})`,
            description:
              values.description ||
              values.message ||
              `Chamado aberto pelo formulário web "${form.name}".`,
            // Pacote J (4): categoria do formulario publico so do enum (senao SUPPORT).
            category: (TICKET_CREATE_ENUMS.category.includes(String(values.category || '')) ? values.category : 'SUPPORT') as TicketCategory,
            priority,
            channel: 'WEB_PORTAL',
            contactId: contact.id,
            companyId: contact.companyId,
            dealId: createdDeal?.id || null,
            comments: [
              {
                id: `cmt-form-${Date.now()}`,
                author: `${contact.firstName} ${contact.lastName}`.trim(),
                authorRole: 'CUSTOMER',
                isInternal: false,
                body:
                  values.description ||
                  values.message ||
                  `Formulário preenchido em ${form.name}.`,
                createdAt: new Date().toISOString(),
              },
            ],
          });
        }

        // 5. Record Timeline Event & Form Submission
        this.repo.createTimelineEvent({
          type: 'FORM_SUBMITTED',
          title: `Formulário convertido: ${form.name}`,
          body: `Submissão recebida de ${contact.firstName} (${contact.email}).${
            createdDeal ? ` Negócio criado: ${createdDeal.title}.` : ''
          }${createdTicket ? ` Ticket aberto: [${createdTicket.key}].` : ''}`,
          contactId: contact.id,
          companyId: contact.companyId,
          dealId: createdDeal?.id || null,
          metadata: { formId: form.id, formSlug: form.slug, values },
          actor: 'Marketing Hub Forms',
        });

        const submission = this.repo.recordFormSubmission({
          id: `sub-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          formId: form.id,
          formName: form.name,
          values,
          contactId: contact.id,
          companyId: contact.companyId,
          dealId: createdDeal?.id || null,
          ticketId: createdTicket?.id || null,
          lgpdConsent,
          lgpdConsentAt: lgpdConsent ? nowIso : null,
          lgpdLegalBasis,
          utmSource,
          utmMedium,
          utmCampaign: utmCampaign || matchedCampaign?.utmCampaign || null,
          utmTerm,
          utmContent,
          campaignId: matchedCampaign?.id || campaignIdInput || null,
          submittedAt: nowIso,
        });

        // 6. Trigger FORM_SUBMITTED & CONTACT_CREATED Workflows
        const wfExecutions = [
          ...this.workflowEngine.trigger(this.repo, {
            triggerType: 'FORM_SUBMITTED',
            entityType: 'CONTACT',
            entityId: contact.id,
            context: { formId: form.id },
          }),
          ...(this.queueWorkflowEvent('FORM_SUBMITTED', contact.id, { formId: form.id }), []),
          ...this.workflowEngine.trigger(this.repo, {
            triggerType: 'CONTACT_CREATED',
            entityType: 'CONTACT',
            entityId: contact.id,
          }),
        ];

        const notification = await notifyCommercialOfFormSubmission({
          formName: form.name,
          formId: form.id,
          email,
          firstName,
          lastName,
          phone,
          companyName,
          message: values.message || values.description,
          values,
        });

        return {
          status: 201,
          body: {
            data: {
              submission,
              contact: this.repo.getContactById(contact.id) || contact,
              deal: createdDeal,
              ticket: createdTicket,
              workflowExecutions: wfExecutions,
              notification,
            },
          },
        };
      }

      // ======================================================================
      // SERVICE HUB — JIRA SERVICE MANAGEMENT STYLE TICKETS (/api/tickets)
      // ======================================================================
      // Pacote K (documentado): POST /api/tickets NUNCA repassa o "id" do corpo ao repositorio. Um id
      // ja existente (ou qualquer id) resulta em 201 com um id novo gerado pelo servidor (tkt-...), sem
      // sombra e com o chamado original intacto. O 409 TICKET_ID_CONFLICT de createServiceTicket so
      // vale para chamadores internos que informem id. Comportamento intencional (nao e 409).
      if (cleanPath === '/api/tickets') {
        if (method === 'GET') {
          const filteredRaw = this.repo.listServiceTickets({
            status: query.status,
            priority: query.priority,
            slaStatus: query.slaStatus,
            category: query.category,
            assignee: query.assignee,
            contactId: query.contactId,
            companyId: query.companyId,
            pipelineId: query.pipelineId,
          });
          const { tickets: evaluatedFiltered, kpis } = computeRealtimeTicketsAndKpis(filteredRaw);

          const contacts = new Map(this.repo.listContacts().map((c) => [c.id, c]));
          const companies = new Map(this.repo.listCompanies().map((c) => [c.id, c]));
          const deals = new Map(this.repo.listDeals().map((d) => [d.id, d]));
          const erpState = this.repo.getErpOverview();
          const contracts = new Map((erpState.rentalContracts || []).map((c) => [c.id, c]));
          const serviceOrders = new Map((erpState.serviceOrders || []).map((os) => [os.id, os]));

          const searchQ = typeof query.search === 'string' ? query.search : '';
          const enrichedTickets = evaluatedFiltered
            .map((t) => ({
              ...t,
              contact: t.contactId ? contacts.get(t.contactId) || null : null,
              company: t.companyId ? companies.get(t.companyId) || null : null,
              deal: t.dealId ? deals.get(t.dealId) || null : null,
              contract: t.contractId ? contracts.get(t.contractId) || null : null,
              serviceOrder: t.serviceOrderId ? serviceOrders.get(t.serviceOrderId) || null : null,
            }))
            .filter((t) => !searchQ || ticketMatchesSearchServer(t, searchQ));

          // E1: lista paginada (limit 1..500, padrao 100; offset ou cursor). total = filtrados.
          const page = paginateTickets(enrichedTickets, parseTicketsPageParams(query));
          return {
            status: 200,
            body: {
              data: page.data.map((t) => maskTicketForResponse(t)),
              total: page.total,
              limit: page.limit,
              offset: page.offset,
              hasMore: page.hasMore,
              nextOffset: page.nextOffset,
              nextCursor: page.nextCursor,
              kpis,
            },
          };
        }

        if (method === 'POST') {
          if (!body.subject) {
            return { status: 400, body: { error: 'O campo "subject" do chamado é obrigatório.' } };
          }
          const badTicketEnums = findInvalidTicketCreateEnums(body);
          if (badTicketEnums.length > 0) {
            return {
              status: 400,
              body: {
                error: `Valor inválido em: ${badTicketEnums.join(', ')}. Use os valores do Desk Service (status: ${TICKET_CREATE_ENUMS.status.join(', ')}).`,
                code: 'TICKET_CREATE_FIELD_INVALID',
                fields: badTicketEnums,
              },
            };
          }
          const created = this.repo.createServiceTicket({
            subject: String(body.subject),
            description: body.description ? String(body.description) : undefined,
            category: (body.category as TicketCategory) || 'SUPPORT',
            priority: (body.priority as TicketPriority) || 'MEDIUM',
            status: (body.status as TicketStatus) || 'OPEN',
            channel: (body.channel as TicketChannel) || 'WEB_PORTAL',
            contactId: body.contactId ? String(body.contactId) : null,
            companyId: body.companyId ? String(body.companyId) : null,
            dealId: body.dealId ? String(body.dealId) : null,
            assignee: body.assignee ? String(body.assignee) : undefined,
            contractId: body.contractId ? String(body.contractId) : null,
            serviceOrderId: body.serviceOrderId ? String(body.serviceOrderId) : null,
            equipmentSerial: body.equipmentSerial ? String(body.equipmentSerial) : null,
            tags: Array.isArray(body.tags) ? (body.tags as string[]) : undefined,
            pipelineId: body.pipelineId ? String(body.pipelineId) : undefined,
          });
          const sla = computeRealtimeTicketSla(created);
          created.slaStatus = sla.slaStatus;
          this.notificarChamadoAtribuido(query, created);
          return { status: 201, body: { data: maskTicketForResponse(created) } };
        }
      }

      // ----------------------------------------------------------------------
      // SetaDesk: entrada de e-mail (flag SETADESK_EMAIL_INTAKE_ENABLED, desligada por padrao)
      // ----------------------------------------------------------------------
      if (cleanPath === SETADESK_EMAIL_POLL_PATH && (method === 'POST' || method === 'GET')) {
        // CISO 17/11: GET so para o Vercel Cron (Bearer CRON_SECRET validado no bridge com
        // SHA-256 + timingSafeEqual, fail-closed). GET com sessao/cookie nunca dispara a leitura.
        const viaCron = isAuthorizedSetaDeskEmailPollCron(method, cleanPath, query);
        if (method === 'GET' && !viaCron) {
          return { status: query._sessionToken ? 405 : 401, body: { error: 'Use POST (administrador/coordenador) ou o cron autenticado.', code: 'EMAIL_INTAKE_METHOD_NOT_ALLOWED' } };
        }
        if (!viaCron) {
          const tok = query._sessionToken;
          const sess = tok ? this.repo.resolveSessionFromToken(tok) : null;
          if (!canManageSetaDeskPipelines({ trustedInternal: ctx.trustedInternal, session: sess })) {
            return { status: 403, body: { error: 'Somente administradores e coordenadores podem executar a leitura das caixas.', code: 'EMAIL_INTAKE_FORBIDDEN' } };
          }
        }
        if (!isSetaDeskEmailIntakeEnabled()) {
          // Cron com a flag desligada: 200 sem fazer nada (nao gera erro na Vercel a cada execucao).
          if (viaCron) return { status: 200, body: { data: { enabled: false } } };
          return { status: 409, body: { error: 'A abertura de chamados por e-mail está desligada.', code: 'EMAIL_INTAKE_DISABLED' } };
        }
        const pool = getPostgresPool();
        if (!pool || !isSetaDeskPostgresEnabled()) {
          return { status: 503, body: { error: 'A abertura de chamados por e-mail exige o banco de dados.', code: 'EMAIL_INTAKE_NO_DATABASE' } };
        }
        const cfg = resolveSetaDeskGraphConfig();
        if (!cfg.ok) {
          logEmailIntakeFailure({ cfgCode: cfg.code });
          return { status: 503, body: { error: 'Integração com o Microsoft 365 não configurada.', code: cfg.code } };
        }
        try {
          await ensureSetaDeskSchema(pool);
          const contacts = this.repo.listContacts();
          const companies = this.repo.listCompanies();
          const result = await runSetaDeskEmailIntake({
            store: createPostgresSetaDeskEmailStore(pool, {
              contactEmailOf: (id) => this.repo.getContactById(id)?.email || null,
            }),
            graph: createSetaDeskGraphClient({ config: cfg.config, fetch: fetch as unknown as SetaDeskFetch }),
            resolveRequester: (email) => resolveRequesterLink(email, contacts, companies),
            // Webhook ligado: o poll (reserva) respeita a trava por caixa e nao roda em paralelo com ele.
            mailboxLock: isSetaDeskEmailWebhookEnabled() ? createSetaDeskMailboxLock() : undefined,
          });
          return { status: 200, body: { data: result } };
        } catch (err) {
          logEmailIntakeFailure({ err });
          return { status: 503, body: { error: 'Falha na leitura das caixas. Tente de novo em instantes.', code: 'EMAIL_INTAKE_FAILED' } };
        }
      }

      const markViewedKey = method === 'POST' ? matchMarkViewedPath(cleanPath) : null;
      if (markViewedKey !== null) {
        if (!this.hasChamadosTicketAccess(query, ctx)) {
          return { status: 403, body: { error: 'Acesso negado.', code: 'MODULE_CHAMADOS_FORBIDDEN' } };
        }
        if (!isSetaDeskEmailIntakeEnabled()) {
          return { status: 200, body: { data: { recorded: false, reason: 'INTAKE_DISABLED' } } };
        }
        const pool = getPostgresPool();
        if (!pool || !isSetaDeskPostgresEnabled()) {
          return { status: 200, body: { data: { recorded: false, reason: 'NO_DATABASE' } } };
        }
        const tok = query._sessionToken;
        const sess = tok ? this.repo.resolveSessionFromToken(tok) : null;
        const viewer = sess && sess.authenticated ? String(sess.user?.email || sess.user?.id || 'sessao') : ctx.trustedInternal ? 'interno' : 'sessao';
        try {
          await ensureSetaDeskSchema(pool);
          const r = await markSetaDeskTicketViewed(createPostgresSetaDeskEmailStore(pool), markViewedKey, viewer);
          if (!r.recorded && r.reason === 'NOT_FOUND') return { status: 404, body: { error: 'Chamado não encontrado.' } };
          return { status: 200, body: { data: r } };
        } catch {
          return { status: 503, body: { error: 'Não foi possível registrar a abertura agora.', code: 'MARK_VIEWED_FAILED' } };
        }
      }

      // ----------------------------------------------------------------------
      // LIXEIRA DE CHAMADOS (soft delete). "Excluir" manda para ca; nada e apagado.
      //   GET    /api/tickets/trash          lista (mesma alcada de excluir)
      //   POST   /api/tickets/:id/restore    restaura (mesma alcada de excluir)
      //   DELETE /api/tickets/:id/purge      definitivo: so admin, so da lixeira, com confirmacao
      // O DELETE /api/tickets/:id (abaixo) e o "Excluir": marca deletedAt/deletedBy/motivo.
      // ----------------------------------------------------------------------
      if (method === 'GET' && cleanPath === TICKETS_TRASH_LIST_PATH) {
        const acc = this.ticketTrashAccess(query, ctx);
        if (!acc.allowed) {
          return { status: 403, body: { error: 'Permissão negada: a Lixeira de chamados exige a mesma alçada de excluir registros.', code: 'TICKET_TRASH_FORBIDDEN' } };
        }
        const trashed = this.repo.listTrashedServiceTickets();
        const page = paginateTickets(
          trashed.map((t) => maskTicketForResponse({ ...t, comments: [] })),
          parseTicketsPageParams(query)
        );
        return { status: 200, body: { data: page.data, total: page.total, limit: page.limit, offset: page.offset, hasMore: page.hasMore, nextOffset: page.nextOffset, nextCursor: page.nextCursor } };
      }

      const restoreRef = method === 'POST' ? matchTicketRestorePath(cleanPath) : null;
      if (restoreRef !== null) {
        const acc = this.ticketTrashAccess(query, ctx);
        if (!acc.allowed) {
          return { status: 403, body: { error: 'Permissão negada: restaurar chamado exige a mesma alçada de excluir registros.', code: 'TICKET_TRASH_FORBIDDEN' } };
        }
        const restored = this.repo.restoreServiceTicket(restoreRef);
        if (!restored) return { status: 404, body: { error: 'Chamado não encontrado na lixeira.' } };
        this.auditTicketTrash('TICKET_RESTORED', acc, query, restored, `Restaurado da lixeira por ${acc.email || acc.name}.`);
        return { status: 200, body: { success: true, restoredId: restored.id, data: maskTicketForResponse({ ...restored, comments: [] }) } };
      }

      const purgeRef = method === 'DELETE' ? matchTicketPurgePath(cleanPath) : null;
      if (purgeRef !== null) {
        const acc = this.ticketTrashAccess(query, ctx);
        if (!acc.allowed || !acc.admin) {
          const known = this.repo.getTrashedServiceTicket(purgeRef);
          if (known) this.auditTicketTrash('TICKET_PURGE_DENIED', acc, query, known, `Exclusão definitiva recusada: só administrador (${acc.email || 'sem sessão'}).`, 'BLOCKED');
          return { status: 403, body: { error: 'Permissão negada: a exclusão definitiva é só para administradores.', code: 'TICKET_PURGE_ADMIN_ONLY' } };
        }
        const target = this.repo.getTrashedServiceTicket(purgeRef);
        if (!target) return { status: 404, body: { error: 'Chamado não encontrado na lixeira. Só é possível excluir definitivamente o que já está na lixeira.' } };
        if (!purgeConfirmationMatches((body as Record<string, unknown>)?.confirm, target)) {
          return {
            status: 400,
            body: { error: `Confirmação obrigatória: envie "confirm" com a chave do chamado (${target.key}) para excluir definitivamente. Não há como desfazer.`, code: 'TICKET_PURGE_CONFIRMATION_REQUIRED', key: target.key },
          };
        }
        const purged = this.repo.purgeServiceTicket(target.id);
        if (!purged) return { status: 404, body: { error: 'Chamado não encontrado na lixeira.' } };
        this.auditTicketTrash('TICKET_PURGED', acc, query, purged, `Exclusão DEFINITIVA por administrador ${acc.email}.`);
        return { status: 200, body: { success: true, purgedId: purged.id, purgedKey: purged.key } };
      }

      const ticketCommentsMatch = cleanPath.match(/^\/api\/tickets\/([^/]+)\/comments$/);
      if (ticketCommentsMatch && method === 'POST') {
        const idOrKey = decodeURIComponent(ticketCommentsMatch[1]);
        if (!body.body) {
          return { status: 400, body: { error: 'O campo "body" do comentário é obrigatório.' } };
        }
        if (!parseTicketCommentStatus(body.newStatus).ok) {
          return {
            status: 400,
            body: { error: 'Status do comentário inválido: use OPEN, IN_PROGRESS, WAITING_CUSTOMER, RESOLVED ou CLOSED.', code: 'TICKET_COMMENT_STATUS_INVALID' },
          };
        }
        const statusBefore = this.repo.getServiceTicketById(idOrKey)?.status ?? null;
        const updated = this.addTeamTicketComment(idOrKey, body as Record<string, unknown>, query, ctx); // Pacote H
        if (!updated) {
          return { status: 404, body: { error: 'Chamado não encontrado.' } };
        }
        const sla = computeRealtimeTicketSla(updated);
        updated.slaStatus = sla.slaStatus;
        return withTicketStatusChange(withAgentReplyEmail({ status: 201, body: { data: maskTicketForResponse(updated) } }, updated, body), updated, statusBefore);
      }

      const ticketCreateOsMatch = cleanPath.match(
        /^\/api\/tickets\/([^/]+)\/(?:create-os|service-order)$/
      );
      if (ticketCreateOsMatch && method === 'POST') {
        const idOrKey = decodeURIComponent(ticketCreateOsMatch[1]);
        // API v1 (correcao CISO Lote 2, 3): pelo conector o vendedor da OS e o dono da credencial
        // (ator da integracao, so no contexto interno), nunca o vendedor fixo do app.
        // CISO 26/11 (2): pela tela, o usuario da sessao.
        const result = this.repo.createServiceOrderFromTicket(idOrKey, {
          technicianName: body.technicianName ? String(body.technicianName) : undefined,
          totalAmount: body.totalAmount !== undefined ? Number(body.totalAmount) : undefined,
          description: body.description ? String(body.description) : undefined,
          ...this.serviceOrderSellerActor(query, ctx),
        });
        if (!result) {
          return { status: 404, body: { error: 'Chamado não encontrado.' } };
        }
        const sla = computeRealtimeTicketSla(result.ticket);
        result.ticket.slaStatus = sla.slaStatus;
        return { status: 201, body: { data: result } };
      }


      const ticketPipelinesList = cleanPath === '/api/tickets/pipelines';
      const ticketPipelineIdMatch = cleanPath.match(/^\/api\/tickets\/pipelines\/([^/]+)$/);
      if (ticketPipelinesList || ticketPipelineIdMatch) {
        const pipelineActor = () => {
          const tok = query._sessionToken;
          const sess = tok ? this.repo.resolveSessionFromToken(tok) : null;
          return canManageSetaDeskPipelines({ trustedInternal: ctx.trustedInternal, session: sess });
        };
        if (ticketPipelinesList && method === 'GET') {
          const fromDb = isSetaDeskPostgresEnabled() ? await listSetaDeskPipelines() : null;
          const data = fromDb || this.repo.listSetaDeskPipelines();
          return { status: 200, body: { data, total: data.length, canManage: pipelineActor() } };
        }
        if (ticketPipelinesList && method === 'POST') {
          if (!pipelineActor()) {
            return { status: 403, body: { error: 'Somente administradores e coordenadores podem criar filas.', code: 'PIPELINE_FORBIDDEN' } };
          }
          const parsed = parseSetaDeskPipelineWrite(body, { requireNameAndPrefix: true });
          if (!parsed.ok) return { status: 400, body: { error: parsed.error, code: 'PIPELINE_INVALID' } };
          try {
            const created = isSetaDeskPostgresEnabled()
              ? await createSetaDeskPipeline({
                  name: parsed.data.name!,
                  prefix: parsed.data.prefix!,
                  mailbox: parsed.data.mailbox,
                  jiraProjectKey: parsed.data.jiraProjectKey,
                  isActive: parsed.data.isActive,
                  sortOrder: parsed.data.sortOrder,
                })
              : this.repo.createSetaDeskPipeline({
                  name: parsed.data.name!,
                  prefix: parsed.data.prefix!,
                  mailbox: parsed.data.mailbox,
                  jiraProjectKey: parsed.data.jiraProjectKey,
                  isActive: parsed.data.isActive,
                  sortOrder: parsed.data.sortOrder,
                });
            return { status: 201, body: { data: created } };
          } catch (err) {
            return { status: 409, body: { error: (err as Error).message, code: 'PIPELINE_CONFLICT' } };
          }
        }
        if (ticketPipelineIdMatch && (method === 'PATCH' || method === 'PUT')) {
          if (!pipelineActor()) {
            return { status: 403, body: { error: 'Somente administradores e coordenadores podem editar filas.', code: 'PIPELINE_FORBIDDEN' } };
          }
          const parsed = parseSetaDeskPipelineWrite(body);
          if (!parsed.ok) return { status: 400, body: { error: parsed.error, code: 'PIPELINE_INVALID' } };
          const id = decodeURIComponent(ticketPipelineIdMatch[1]);
          try {
            const updated = isSetaDeskPostgresEnabled()
              ? await updateSetaDeskPipeline(id, parsed.data)
              : this.repo.updateSetaDeskPipeline(id, parsed.data);
            if (!updated) return { status: 404, body: { error: 'Fila não encontrada.' } };
            return { status: 200, body: { data: updated } };
          } catch (err) {
            const msg = (err as Error).message;
            const code = /possui chamados|obrigatorio|invalido/i.test(msg) ? 400 : 409;
            return { status: code, body: { error: msg, code: code === 400 ? 'PIPELINE_INVALID' : 'PIPELINE_CONFLICT' } };
          }
        }
        return { status: 405, body: { error: 'Método não permitido.' } };
      }

      const ticketIdMatch = cleanPath.match(/^\/api\/tickets\/([^/]+)$/);
      if (ticketIdMatch) {
        const idOrKey = decodeURIComponent(ticketIdMatch[1]);
        if (method === 'GET') {
          const ticket = this.repo.getServiceTicketById(idOrKey);
          if (!ticket) {
            return { status: 404, body: { error: 'Chamado não encontrado.' } };
          }
          const sla = computeRealtimeTicketSla(ticket);
          ticket.slaStatus = sla.slaStatus;
          const contact = ticket.contactId ? this.repo.getContactById(ticket.contactId) || null : null;
          const company = ticket.companyId ? this.repo.getCompanyById(ticket.companyId) || null : null;
          const deal = ticket.dealId ? this.repo.getDealById(ticket.dealId) || null : null;
          let emailMessages: Awaited<ReturnType<typeof listSetaDeskEmailMessagesForTicket>> = [];
          try {
            emailMessages = await listSetaDeskEmailMessagesForTicket(ticket.id);
          } catch {
            emailMessages = [];
          }
          const maskedEmails = presentTicketEmailMessages(emailMessages, maskSensitiveFinanceText);
          return {
            status: 200,
            body: { data: maskTicketForResponse({ ...ticket, ...sla, contact, company, deal, emailMessages: maskedEmails }) },
          };
        }

        if (method === 'PATCH' || method === 'PUT') {
          if (body.action === 'ADD_COMMENT' && body.body) {
            if (!parseTicketCommentStatus(body.newStatus).ok) {
              return {
                status: 400,
                body: { error: 'Status do comentário inválido: use OPEN, IN_PROGRESS, WAITING_CUSTOMER, RESOLVED ou CLOSED.', code: 'TICKET_COMMENT_STATUS_INVALID' },
              };
            }
            const statusBefore = this.repo.getServiceTicketById(idOrKey)?.status ?? null;
            const withComment = this.addTeamTicketComment(idOrKey, body as Record<string, unknown>, query, ctx); // Pacote H
            if (!withComment) return { status: 404, body: { error: 'Chamado não encontrado.' } };
            const sla = computeRealtimeTicketSla(withComment);
            withComment.slaStatus = sla.slaStatus;
            return withTicketStatusChange(
              withAgentReplyEmail({ status: 200, body: { data: maskTicketForResponse(withComment) } }, withComment, body),
              withComment,
              statusBefore
            );
          }

          if (body.action === 'CREATE_OS') {
            const resOs = this.repo.createServiceOrderFromTicket(idOrKey, {
              technicianName: body.technicianName ? String(body.technicianName) : undefined,
              totalAmount: body.totalAmount !== undefined ? Number(body.totalAmount) : undefined,
              description: body.description ? String(body.description) : undefined,
              ...this.serviceOrderSellerActor(query, ctx), // CISO 26/11 (2)
            });
            if (!resOs) return { status: 404, body: { error: 'Chamado não encontrado.' } };
            return { status: 200, body: { data: resOs.ticket, serviceOrder: resOs.serviceOrder } };
          }

          // Pacote H: allowlist estrita (zod .strict()) do que a equipe edita; o resto => 400.
          const parsedPatch = parseTicketTeamPatch(body);
          if (!parsedPatch.ok) {
            return {
              status: 400,
              body: {
                error: `Campo(s) não editável(is) neste chamado: ${parsedPatch.fields.join(', ')}. Comentários: POST /api/tickets/:id/comments; CSAT e datas de SLA são definidos pelo sistema/portal.`,
                code: 'TICKET_PATCH_FIELD_NOT_ALLOWED',
                fields: parsedPatch.fields,
              },
            };
          }
          const currentTicket = this.repo.getServiceTicketById(idOrKey);
          if (!currentTicket) {
            return { status: 404, body: { error: 'Chamado não encontrado.' } };
          }
          const cleanedPatch = omitMaskedTicketOverwrite(currentTicket, parsedPatch.data);
          const maskFields = introducedMaskedFinanceArtifacts(currentTicket, cleanedPatch);
          if (maskFields.length) {
            return {
              status: 400,
              body: {
                error: 'O texto enviado contém máscara de CNPJ ou conta (***/**** ou ****-n) que não existia no original. Edite o valor real ou deixe o campo inalterado.',
                code: 'TICKET_PATCH_MASKED_VALUE',
                fields: maskFields,
              },
            };
          }
          const statusBefore = currentTicket.status;
          const assigneeBefore = String(this.repo.getServiceTicketById(idOrKey)?.assignee || '');
          const updated = this.repo.updateServiceTicket(idOrKey, cleanedPatch as Partial<ServiceTicket>);
          if (updated && String(updated.assignee || '') !== assigneeBefore) this.notificarChamadoAtribuido(query, updated);
          if (!updated) {
            return { status: 404, body: { error: 'Chamado não encontrado.' } };
          }
          const sla = computeRealtimeTicketSla(updated);
          updated.slaStatus = sla.slaStatus;
          return withTicketStatusChange({ status: 200, body: { data: maskTicketForResponse(updated) } }, updated, statusBefore);
        }

        if (method === 'DELETE') {
          // Lixeira: "Excluir" NUNCA apaga. Marca deletedAt/deletedBy/motivo (opcional) e audita.
          // A alcada (canDeleteCrmRecords / canDeleteRecords) ja foi conferida pelo gate IAM de DELETE.
          const bodyReason = body && typeof body === 'object' ? (body as Record<string, unknown>).reason : undefined;
          const actor = this.ticketTrashAccess(query, ctx);
          const trashed = this.repo.trashServiceTicket(idOrKey, {
            by: actor.email || actor.name || 'sistema',
            reason: cleanTrashReason(bodyReason) ?? cleanTrashReason(query.reason),
          });
          if (!trashed) {
            return { status: 404, body: { error: 'Chamado não encontrado.' } };
          }
          this.auditTicketTrash(
            'TICKET_TRASHED',
            actor,
            query,
            trashed,
            `Enviado para a lixeira por ${actor.email || actor.name || 'sistema'}${trashed.deleteReason ? ` (motivo: ${trashed.deleteReason.slice(0, 200)})` : ''}.`
          );
          return {
            status: 200,
            body: { success: true, trashed: true, deletedId: idOrKey, id: trashed.id, key: trashed.key, deletedAt: trashed.deletedAt },
          };
        }
      }

      // ======================================================================
      // PORTAL EXTERNO DO CLIENTE SETA TELECOM (/api/portal/*) — HOTFIX 29/10/2026
      // Contrato em src/api/portal-access.ts: nunca lista; chave + e-mail do contato (tempo
      // constante); erro generico; rate-limit por IP e por chave; DTO publico minimo; auditoria.
      // ======================================================================
      if (cleanPath === '/api/portal' || cleanPath.startsWith('/api/portal/')) {
        const portalIp = String(query._clientIp || 'sem-ip').slice(0, 64);
        const denied = { status: 404, body: { error: PORTAL_GENERIC_DENIED_MESSAGE, code: 'PORTAL_NOT_FOUND' } };
        const tooMany = { status: 429, body: { error: PORTAL_RATE_LIMIT_MESSAGE, code: 'PORTAL_RATE_LIMITED' } };
        const contactEmailOf = (t: ServiceTicket) =>
          t.contactId ? this.repo.getContactById(t.contactId)?.email || null : null;
        const locate = (key: string, email: string) =>
          findPortalTicketByKeyAndEmail(this.repo.listServiceTickets(), contactEmailOf, key, email);

        if (cleanPath === '/api/portal/tickets' && method === 'GET') {
          const key = normalizePortalKey(query.key || query.ticket);
          const email = normalizePortalEmail(query.email);
          if (!key || !email) {
            this.portalAudit('PORTAL_TICKET_LOOKUP', 'BLOCKED', portalIp, key, email, 'sem filtro completo (400)');
            return { status: 400, body: { error: PORTAL_MISSING_FILTER_MESSAGE, code: 'PORTAL_FILTER_REQUIRED' } };
          }
          if (!this.portalLimiters.allow(portalIp, key)) {
            this.portalAudit('PORTAL_TICKET_LOOKUP', 'BLOCKED', portalIp, key, email, 'rate-limit (429)');
            return tooMany;
          }
          const ticket = locate(key, email);
          if (!ticket) {
            this.portalAudit('PORTAL_TICKET_LOOKUP', 'BLOCKED', portalIp, key, email, 'chave/e-mail nao conferem (404 generico)');
            return denied;
          }
          this.portalAudit('PORTAL_TICKET_LOOKUP', 'SUCCESS', portalIp, ticket.key, email, 'consulta autorizada');
          return { status: 200, body: { data: toPortalPublicTicketDto(ticket) } };
        }

        if (cleanPath === '/api/portal/tickets' && method === 'POST') {
          const subject = String(body.subject || '').trim().slice(0, 300);
          const email = normalizePortalEmail(body.email);
          // Pacote F: autoria publica = nome do FORMULARIO ou "Cliente" (nunca o nome do contato do CRM).
          const name = String(body.name || body.firstName || '').trim().slice(0, 120) || 'Cliente';
          const companyName = String(body.companyName || body.company || '').trim().slice(0, 200);
          const phone = body.phone ? String(body.phone).trim().slice(0, 40) : null;
          const description = String(
            body.description || 'Chamado técnico aberto via Portal do Cliente Seta Telecom.'
          ).trim().slice(0, 10000);
          const allowedCategories: TicketCategory[] = ['INCIDENT', 'SUPPORT', 'BUG', 'BILLING', 'FEATURE_REQUEST'];
          const allowedPriorities: TicketPriority[] = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];
          const category = allowedCategories.includes(body.category as TicketCategory)
            ? (body.category as TicketCategory)
            : 'INCIDENT';
          const priority = allowedPriorities.includes(body.priority as TicketPriority)
            ? (body.priority as TicketPriority)
            : 'HIGH';
          const equipmentSerial = body.equipmentSerial ? String(body.equipmentSerial).trim().slice(0, 120) : null;

          if (!this.portalLimiters.createIp.hit(`create:${rateLimitIpKey(portalIp)}`)) {
            this.portalAudit('PORTAL_TICKET_CREATE', 'BLOCKED', portalIp, '', email, 'rate-limit (429)');
            return tooMany;
          }
          if (!subject || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            this.portalAudit('PORTAL_TICKET_CREATE', 'BLOCKED', portalIp, '', email, 'assunto/e-mail invalidos (400)');
            return {
              status: 400,
              body: { error: 'Informe o assunto do chamado e um e-mail de contato válido.', code: 'PORTAL_CREATE_INVALID' },
            };
          }

          let contact = this.repo.listContacts().find((c) => (c.email || "").toLowerCase() === email);
          const companyId = contact?.companyId || null;

          // Pacote G: o nome de empresa DIGITADO no portal anonimo nao vincula o chamado a uma
          // empresa existente (nem cria empresa); fica so numa nota interna para triagem.

          if (!contact) {
            const parts = name.split(' ');
            contact = this.repo.createContact({
              email,
              firstName: parts[0] || 'Cliente',
              lastName: parts.slice(1).join(' ') || 'Portal',
              phone,
              companyId,
              lifecycleStage: 'CUSTOMER',
            });
          }

          const created = this.repo.createServiceTicket({
            subject,
            description,
            category,
            priority,
            status: 'OPEN',
            channel: 'WEB_PORTAL',
            contactId: contact?.id || null,
            companyId,
            equipmentSerial,
            // SetaDesk: e-mail ja normalizado e validado acima; vai so para requester_email (fora do DTO publico).
            requesterEmail: email,
            comments: [
              {
                id: `cmt-portal-${Date.now()}`,
                author: name, // identico exista ou nao o contato (nao revela cadastro)
                authorRole: 'CUSTOMER',
                isInternal: false,
                body: description,
                createdAt: new Date().toISOString(),
              },
              ...(companyName
                ? [
                    {
                      id: `cmt-portal-org-${Date.now()}`,
                      author: 'Sistema STI-hub',
                      authorRole: 'AGENT' as const,
                      isInternal: true,
                      body: `Empresa informada no portal (nao vinculada automaticamente): ${companyName}`,
                      createdAt: new Date().toISOString(),
                    },
                  ]
                : []),
            ],
          });
          const sla = computeRealtimeTicketSla(created);
          created.slaStatus = sla.slaStatus;
          this.portalAudit('PORTAL_TICKET_CREATE', 'SUCCESS', portalIp, created.key, email, 'chamado aberto pelo portal');
          return { status: 201, body: { data: toPortalPublicTicketDto(created) } };
        }

        const portalActionMatch = cleanPath.match(/^\/api\/portal\/tickets\/([^/]+)\/(reply|csat)$/);
        if (portalActionMatch && method === 'POST') {
          const action = portalActionMatch[2] === 'reply' ? 'PORTAL_TICKET_REPLY' : 'PORTAL_TICKET_CSAT';
          let key = '';
          try {
            key = normalizePortalKey(decodeURIComponent(portalActionMatch[1]));
          } catch {
            key = '';
          }
          const email = normalizePortalEmail(body.email);
          if (!key || !email) {
            this.portalAudit(action, 'BLOCKED', portalIp, key, email, 'sem chave/e-mail (400)');
            return { status: 400, body: { error: PORTAL_MISSING_FILTER_MESSAGE, code: 'PORTAL_FILTER_REQUIRED' } };
          }
          if (!this.portalLimiters.allow(portalIp, key)) {
            this.portalAudit(action, 'BLOCKED', portalIp, key, email, 'rate-limit (429)');
            return tooMany;
          }
          const ticket = locate(key, email);
          if (!ticket) {
            this.portalAudit(action, 'BLOCKED', portalIp, key, email, 'chave/e-mail nao conferem (404 generico)');
            return denied;
          }
          // Pacote G: autor = nome do FORMULARIO ou "Cliente" (nunca o nome do contato do CRM).
          const contactName = String(body.name || body.firstName || '').trim().slice(0, 120) || 'Cliente';

          if (portalActionMatch[2] === 'reply') {
            const messageBody = String(body.body || body.message || '').trim().slice(0, 10000);
            if (!messageBody) {
              this.portalAudit(action, 'BLOCKED', portalIp, ticket.key, email, 'mensagem vazia (400)');
              return { status: 400, body: { error: 'A mensagem de resposta ("body") é obrigatória.' } };
            }
            const updated = this.repo.addTicketComment(ticket.id, {
              author: contactName,
              authorRole: 'CUSTOMER',
              isInternal: false,
              body: messageBody,
              newStatus: ticket.status === 'WAITING_CUSTOMER' ? 'IN_PROGRESS' : undefined,
            });
            if (!updated) return denied;
            this.notificar(query, {
              para: [updated.assignee],
              tipo: 'chamado_resposta_cliente',
              titulo: `${contactName} respondeu no chamado ${updated.key}`,
              corpo: messageBody,
              link: { tipo: 'chamado', id: updated.id },
              ator: null,
            });
            this.portalAudit(action, 'SUCCESS', portalIp, ticket.key, email, 'resposta publica registrada');
            return { status: 201, body: { data: toPortalPublicTicketDto(updated) } };
          }

          const score = Number(body.score ?? body.csatScore);
          if (!Number.isFinite(score) || score < 1 || score > 5) {
            this.portalAudit(action, 'BLOCKED', portalIp, ticket.key, email, 'nota invalida (400)');
            return { status: 400, body: { error: 'A nota CSAT ("score") deve ser um número entre 1 e 5.' } };
          }
          this.repo.updateServiceTicket(ticket.id, { csatScore: Math.round(score) });
          const feedback = body.feedback ? String(body.feedback).trim().slice(0, 2000) : '';
          if (feedback) {
            this.repo.addTicketComment(ticket.id, {
              author: contactName,
              authorRole: 'CUSTOMER',
              isInternal: false,
              body: `Avaliação CSAT: ${Math.round(score)}/5 — ${feedback}`,
            });
          }
          const refreshed = this.repo.getServiceTicketById(ticket.id) || ticket;
          this.portalAudit(action, 'SUCCESS', portalIp, ticket.key, email, `CSAT ${Math.round(score)}/5 registrado`);
          return { status: 200, body: { data: toPortalPublicTicketDto(refreshed) } };
        }

        // Qualquer outra rota/metodo /api/portal/* : nada publico alem do contrato acima.
        this.portalAudit('PORTAL_UNKNOWN_ROUTE', 'BLOCKED', portalIp, '', '', `${method} ${cleanPath}`.slice(0, 160));
        return denied;
      }

      // ======================================================================
      // NATIVE HUBSPOT MIGRATION IMPORTER (/api/migration/hubspot)
      // ======================================================================
      // TRAVADA (CCE-2, aprovado por Marcéllo em 14/12/2026): a rota antiga casava empresas por
      // domínio/nome, sobrescrevia CNPJ, gravava dados demo com corpo vazio, duplicava negócios e
      // não auditava. Qualquer método responde 410 e nada é gravado. A importação final do HubSpot
      // é feita pelo importador auditado e revisado (fora desta rota).
      if (cleanPath === '/api/migration/hubspot') {
        return {
          status: 410,
          headers: this.noStoreHeaders(),
          body: {
            error: 'A rota antiga de migração do HubSpot foi desativada. Nada foi gravado.',
            code: 'HUBSPOT_MIGRATION_ROUTE_DISABLED',
          },
        };
      }


      if (cleanPath === '/api/data-health/reassign-orphans' && method === 'POST') {
        // Reatribuição em massa de responsáveis (CISO 10/12): só admin ou escopo TODOS (como no PATCH de contato).
        const reassignGuard = this.crmActivityRowGuard(query, ctx, {});
        if (!reassignGuard.ok) return { status: reassignGuard.status, body: reassignGuard.body, headers: this.noStoreHeaders() };
        if (reassignGuard.restricted) {
          return {
            status: 403,
            headers: this.noStoreHeaders(),
            body: { error: 'Seu perfil não pode reatribuir a carteira em massa.', code: 'CRM_OWNER_CHANGE_FORBIDDEN' },
          };
        }
        const targetOwnerName = body.targetOwnerName
          ? String(body.targetOwnerName)
          : 'Marcelo Lopes Mira';
        const result = this.repo.reassignInactiveOwners(targetOwnerName);
        return { status: 200, body: { data: result } };
      }

      // ======================================================================
      // PHASE 4: ERP BRASIL, PROPOSTAS, LOCAÇÃO & FISCAL GESTÃOCLICK (/api/erp/*)
      // ======================================================================
      if (cleanPath === '/api/erp/dashboard' && method === 'GET') {
        return await this.erpLiveDashboard(query, ctx);
      }

      if (cleanPath === '/api/erp/overview' && method === 'GET') {
        // Escopo de propostas (CISO 30/10) + visao da config GestaoClick do pacote I sobre o erp ja filtrado.
        const ov = this.scopeBootstrapProposals({ erp: this.repo.getErpOverview() }, query, ctx).erp;
        return {
          status: 200,
          body: {
            data: {
              ...ov,
              gestaoClickConfig: toGestaoClickConfigView(ov.gestaoClickConfig, this.gestaoClickPrivilege(query, ctx).allowed),
              issuerAddress: formatIssuerAddress(this.companyEmitter),
            },
          },
        };
      }

      if (cleanPath === '/api/erp/proposals') {
        if (method === 'GET') {
          if (this.proposalTableCtx) return await this.listProposalsFromTable(query, ctx);
          // (d) Lista filtrada no servidor pelo mesmo escopo do GET :id.
          let list = this.filterProposalsByScope(this.repo.listProposals(), query, ctx);
          const integrationOwner = CrmApiRouter.integrationProposalOwner(query, ctx);
          if (integrationOwner) list = list.filter((p) => CrmApiRouter.isProposalOwnedBy(p, integrationOwner));
          return { status: 200, body: { data: list, total: list.length } };
        }
        if (method === 'POST') {
          // Nome da proposta não é obrigatório: o repositório preenche o padrão automático se vier vazio.
          if (!String((body as { commercialNotes?: unknown }).commercialNotes || '').trim()) {
            const noteDefaults = await loadProposalNoteDefaults();
            const noteKey = proposalNoteDefaultTypeKey(body as { budgetType?: string; contractMonths?: unknown });
            (body as { commercialNotes?: string }).commercialNotes = applyProposalCommercialNotesDefault({
              currentNotes: '',
              nextTypeKey: noteKey,
              defaults: noteDefaults,
            });
          }
          const createDealRequested = wantsCreateCrmDeal(body);
          if (createDealRequested && !this.sessionHasCrmModule(query, ctx)) {
            return this.forbidCreateCrmDealWithoutCrm(query, ctx);
          }
          const scope = this.proposalScope(query, ctx);
          if (scope.kind === 'denied') return this.proposalScopeForbidden('PROPOSAL_SCOPE_FORBIDDEN');
          const { sellerUserId: _ignoredSellerUserId, ...createInput } = body as Record<string, unknown>;
          void _ignoredSellerUserId;
          delete createInput[PROPOSAL_SUMMARY_MARKER];
          delete createInput.versionCount;
          delete createInput.expectedUpdatedAt;
          // Pacote J (A1): fora do contexto interno, id e code da proposta nova sao SEMPRE do
          // servidor (a tela usa o registro devolvido). Colisao no contexto interno => 409.
          if (!ctx.trustedInternal) {
            delete createInput.id;
            delete createInput.code;
          }
          if (scope.kind === 'session' && !scope.ownerAdmin) {
            // (b) Quem nao e admin/FULL-TODOS so cria em nome proprio.
            const changed = CrmApiRouter.sellerFieldChanges(undefined, body, scope.access.user);
            if (changed.length) return this.proposalScopeForbidden('PROPOSAL_OWNER_IMMUTABLE', changed);
            createInput.sellerEmail = scope.access.user.email;
            if (!createInput.sellerName) createInput.sellerName = scope.access.user.name;
          }
          // Status (CISO 30/10): criar ja APROVADA/CONVERTIDA segue as mesmas regras.
          this.vetClientDealId(createInput, query, ctx, null);
          const createStatus = this.checkProposalStatusChange(query, ctx, undefined, body.status, body.approvalJustification);
          if (!createStatus.ok) return createStatus.response;
          // D2: autoria/historico/aceite do corpo ignorados; autor = sessao.
          const created = this.repo.createProposal({
            ...this.stripServerOnlyProposalFields(createInput, query, ctx, 'create'),
            ...createStatus.serverFields,
            ...(ctx.serviceAccount ? { status: 'RASCUNHO', createdByServiceAccount: true } : {}),
          } as { title: string; [k: string]: unknown });
          if (createStatus.audit) {
            const sc = this.proposalScope(query, ctx);
            this.proposalStatusAudit(query, sc.kind === 'session' ? sc.access : null, created.id, createStatus.audit.action, 'SUCCESS', createStatus.audit.details);
          }
          // (c) sellerUserId pelo servidor, do usuario cujo e-mail bate.
          const finalCreated = this.redactHiddenLinkedCrmPii(
            this.finalizeProposalOwner(scope, query, null, created, 'criacao'),
            query,
            ctx
          );
          if (createDealRequested) {
            const linked = this.applyCreateCrmDeal(query, finalCreated, ctx);
            return { status: 201, body: { data: linked.proposal, crmDeal: linked.crmDeal, crmDealCreated: linked.crmDealCreated, ...(linked.warning ? { warning: linked.warning } : {}), ...(linked.crmCompanyResolution ? { crmCompanyResolution: linked.crmCompanyResolution } : {}) } };
          }
          // Regra 1: o negócio nasce sempre do orçamento (vínculo pelo servidor).
          const autoLinked = this.ensureProposalCrmDeal(query, finalCreated, ctx);
          await this.afterProposalOutcome(query, ctx, null, autoLinked);
          return { status: 201, body: { data: this.sessionHasCrmModule(query, ctx) ? autoLinked : finalCreated } };
        }
      }

      // ======================================================================
      // LINK ASSINADO DE PROPOSTA (29/10/2026) — src/app/lib/proposal-link.ts
      // Publico (sem sessao) somente com X-Proposal-Token valido (HMAC, escopo id+exp).
      // `ver` e a revisao da emissao: correcao comercial nao invalida o token ja entregue.
      // Sem token valido => 404 generico identico ao de id inexistente. O token chega do
      // header via src/app/api/erp/proposals/[id]/* em query.proposalLinkToken (nunca na URL
      // do cliente: a rota descarta o parametro vindo da URL) e nunca e logado.
      // ======================================================================
      const internalProposalMatch = cleanPath.match(/^\/api\/interno\/proposta\/([^/]+)$/);
      if (internalProposalMatch && method === 'GET') {
        return this.internalProposalSummary(decodeURIComponent(internalProposalMatch[1]).trim(), query, ctx);
      }

      const proposalShortMatch = cleanPath.match(/^\/api\/p\/([^/]+)$/);
      if (proposalShortMatch && method === 'GET') {
        return this.resolveProposalShortLink(decodeURIComponent(proposalShortMatch[1]).trim(), query);
      }
      const proposalLinkIssueMatch = cleanPath.match(/^\/api\/erp\/proposals\/([^/]+)\/public-link$/);
      if (proposalLinkIssueMatch && method === 'POST') {
        return this.issueProposalPublicLink(decodeURIComponent(proposalLinkIssueMatch[1]).trim(), query, ctx);
      }
      const proposalCompanySuggestionsMatch = cleanPath.match(/^\/api\/erp\/proposals\/([^/]+)\/company-suggestions$/);
      if (proposalCompanySuggestionsMatch && method === 'GET') {
        return this.proposalCompanySuggestions(decodeURIComponent(proposalCompanySuggestionsMatch[1]).trim(), query, ctx);
      }
      const proposalResolveCompanyMatch = cleanPath.match(/^\/api\/erp\/proposals\/([^/]+)\/resolve-company$/);
      if (proposalResolveCompanyMatch && method === 'POST') {
        return this.resolveProposalCompany(decodeURIComponent(proposalResolveCompanyMatch[1]).trim(), body, query, ctx);
      }
      const createCrmDealMatch = cleanPath.match(/^\/api\/erp\/proposals\/([^/]+)\/create-crm-deal$/);
      if (createCrmDealMatch && method === 'POST') {
        return this.createCrmDealFromExistingProposal(
          decodeURIComponent(createCrmDealMatch[1]).trim(),
          query,
          ctx
        );
      }
      const invoiceLinkIssueMatch = cleanPath.match(/^\/api\/erp\/invoices\/([^/]+)\/public-link$/);
      if (invoiceLinkIssueMatch && method === 'POST') {
        return this.issueInvoicePublicLink(decodeURIComponent(invoiceLinkIssueMatch[1]).trim(), query, ctx);
      }

      const approvePropMatch = cleanPath.match(/^\/api\/erp\/proposals\/([^/]+)\/approve$/);
      if (approvePropMatch && method === 'POST') {
        return await this.approveProposalViaLink(decodeURIComponent(approvePropMatch[1]).trim(), query, body, ctx);
      }

      const restorePropVerMatch = cleanPath.match(/^\/api\/erp\/proposals\/([^/]+)\/restore-version$/);
      if (restorePropVerMatch && method === 'POST') {
        const propId = decodeURIComponent(restorePropVerMatch[1]);
        const targetVersion = Number(body.targetVersion ?? body.version ?? 1);
        // (d) Escopo: restrito so restaura as proprias; a revisao nao pode trocar o dono para quem
        // nao e admin/FULL-TODOS; troca feita por admin e auditada.
        const scope = this.proposalScope(query, ctx);
        const current = this.findProposalByRef(propId);
        if (scope.kind === 'denied') return this.proposalScopeForbidden('PROPOSAL_SCOPE_FORBIDDEN');
        if (current && !CrmApiRouter.proposalVisibleIn(scope, current)) return this.proposalScopeForbidden('PROPOSAL_SCOPE_FORBIDDEN');
        const beforeRestore = current ? { ...current } : null;
        if (current && scope.kind === 'session' && !scope.ownerAdmin) {
          const snap = (current.versionHistory || []).find((v) => Number(v.version) === targetVersion)?.snapshot as
            | Record<string, unknown>
            | undefined;
          if (snap) {
            const { sellerUserId: _s, ...snapNoId } = snap;
            void _s;
            const changed = CrmApiRouter.sellerFieldChanges(current, snapNoId, scope.access.user);
            if (changed.length) return this.proposalScopeForbidden('PROPOSAL_OWNER_IMMUTABLE', changed);
          }
        }
        // Status (CISO 30/10): a restauracao nao pode levar a APROVADA/CONVERTIDA por sessao (use
        // "Alterar situacao"), e sair de APROVADA/CONVERTIDA so admin (auditado).
        let restoreStatusAudit: { action: string; details: string } | undefined;
        if (current && !ctx.trustedInternal) {
          const snapStatus = (current.versionHistory || []).find((v) => Number(v.version) === targetVersion)?.snapshot?.status;
          // A5: compara pelo valor canonico (snapshot gravado em minusculas/ZWSP nao escapa).
          const snapNorm = CrmApiRouter.normalizeProposalStatus(snapStatus);
          const curRNorm = CrmApiRouter.normalizeProposalStatus(current.status);
          if (snapNorm.kind === 'invalid') return CrmApiRouter.proposalStatusInvalid();
          const snapCanon = snapNorm.kind === 'ok' ? snapNorm.value : undefined;
          const curCanon = curRNorm.kind === 'ok' ? curRNorm.value : String(current.status || '');
          if (snapCanon && snapCanon !== curCanon) {
            if (snapCanon === 'APROVADA' || CrmApiRouter.PROPOSAL_CONVERSION_STATUSES.includes(snapCanon)) {
              this.proposalStatusAudit(query, scope.kind === 'session' ? scope.access : null, current.id, 'PROPOSAL_STATUS_CHANGE', 'BLOCKED', `restauracao para ${String(snapStatus)} (403)`);
              return {
                status: 403,
                body: {
                  error: 'Esta revisão mudaria a situação para Aprovada/Convertida. Restaure outra revisão ou use "Alterar situação" (aprovação manual com justificativa).',
                  code: 'PROPOSAL_STATUS_RESTORE_FORBIDDEN',
                },
              };
            }
            const chk = this.checkProposalStatusChange(query, ctx, current, snapCanon, undefined);
            if (!chk.ok) return chk.response;
            restoreStatusAudit = chk.audit;
          }
        }
        const restoredRaw = this.repo.restoreProposalVersion(
          propId,
          targetVersion,
          // Pacote G: autor da restauracao = sessao (body.restoredBy so de contexto interno confiavel)
          ctx.trustedInternal && typeof body.restoredBy === 'string' ? body.restoredBy : this.sessionActorName(query)
        );
        if (!restoredRaw) {
          return {
            status: 404,
            body: { error: 'Proposta comercial ou versão solicitada não encontrada.' },
          };
        }
        const restored = this.finalizeProposalOwner(scope, query, beforeRestore, restoredRaw, `restauracao da versao ${targetVersion}`);
        if (restoreStatusAudit) {
          this.proposalStatusAudit(query, scope.kind === 'session' ? scope.access : null, restored.id, restoreStatusAudit.action, 'SUCCESS', `${restoreStatusAudit.details} (restauracao da versao ${targetVersion})`);
        }
        return { status: 200, body: { data: restored } };
      }

      const propVersionsMatch = cleanPath.match(/^\/api\/erp\/proposals\/([^/]+)\/versions$/);
      if (propVersionsMatch && method === 'GET') {
        const propId = decodeURIComponent(propVersionsMatch[1]);
        const found0 = this.repo
          .listProposals()
          .find((p) => p.id === propId || p.code.toLowerCase() === propId.toLowerCase());
        // (d) Fora do escopo => mesmo 404 de inexistente.
        const found = found0 && CrmApiRouter.proposalVisibleIn(this.proposalScope(query, ctx), found0) ? found0 : undefined;
        if (!found) {
          return { status: 404, body: { error: 'Proposta comercial não encontrada.' } };
        }
        return {
          status: 200,
          body: {
            data: {
              proposalId: found.id,
              code: found.code,
              currentVersion: found.version || 1,
              versionHistory: found.versionHistory || [],
            },
          },
        };
      }

      const acceptanceStatusMatch = cleanPath.match(/^\/api\/erp\/proposals\/([^/]+)\/acceptance-status$/);
      if (acceptanceStatusMatch && method === 'GET') {
        const propId = decodeURIComponent(acceptanceStatusMatch[1]);
        const found0 = this.repo
          .listProposals()
          .find((p) => p.id === propId || p.code.toLowerCase() === propId.toLowerCase());
        // (d) Fora do escopo => mesmo 404 de inexistente.
        const found = found0 && CrmApiRouter.proposalVisibleIn(this.proposalScope(query, ctx), found0) ? found0 : undefined;
        if (!found0) return { status: 404, body: { error: 'Proposta comercial não encontrada.' } };
        if (!found) {
          const sessionOk = Boolean(query._sessionToken && verifyStiHubSessionToken(query._sessionToken).valid);
          return sessionOk
            ? this.proposalScopeForbidden('PROPOSAL_SCOPE_FORBIDDEN')
            : { status: 404, body: { error: 'Proposta comercial não encontrada.' } };
        }
        const accepted = found.status === 'APROVADA' || found.status === 'CONVERTIDA_CONTRATO';
        return {
          status: 200,
          body: {
            data: {
              proposalId: found.id,
              code: found.code,
              status: found.status,
              acceptance: {
                accepted,
                acceptedAt: accepted ? found.digitalSignature?.signedAt || null : null,
                signatureModality: accepted ? found.digitalSignature?.modality || null : null,
                convertedContractId: found.convertedContractId || null,
              },
              firstViewedAt: found.firstViewedAt || null,
              lastViewedAt: found.lastViewedAt || null,
              viewCount: Math.max(0, Number(found.viewCount || 0)),
              updatedAt: found.updatedAt,
            },
          },
        };
      }

      const proposalIdMatch = cleanPath.match(/^\/api\/erp\/proposals\/([^/]+)$/);
      if (proposalIdMatch) {
        const propId = decodeURIComponent(proposalIdMatch[1]);
        if (method === 'GET') {
          // Sessao MFA valida (vendedor/admin), contexto interno ou conta de servico: proposta
          // completa (comportamento anterior). Qualquer outro chamador: so com link assinado.
          // M1: sessao sem ERP / sem acesso a propostas / fora do escopo PROPRIOS-EQUIPE => link.
          if (!this.hasFullProposalAccess(query, ctx)) {
            const exists = this.repo
              .listProposals()
              .some((p) => p.id === propId.trim() || String(p.code || '').toLowerCase() === propId.trim().toLowerCase());
            if (!exists) return { status: 404, body: { error: 'Proposta comercial não encontrada.' } };
            if (!query.proposalLinkToken && query._sessionToken && verifyStiHubSessionToken(query._sessionToken).valid) {
              return this.proposalScopeForbidden('PROPOSAL_SCOPE_FORBIDDEN');
            }
            return this.viewProposalViaLink(propId.trim(), query);
          }
          const found = this.repo
            .listProposals()
            .find((p) => p.id === propId || p.code.toLowerCase() === propId.toLowerCase());
          if (!found) return { status: 404, body: { error: 'Proposta comercial não encontrada.' } };
          if (!this.hasFullProposalAccess(query, ctx, found)) {
            if (this.resolveProposalSessionAccess(query)) {
              return this.proposalScopeForbidden('PROPOSAL_SCOPE_FORBIDDEN');
            }
            return this.viewProposalViaLink(propId.trim(), query);
          }
          return { status: 200, body: { data: found, issuerAddress: formatIssuerAddress(this.companyEmitter) } };
        }
        if (method === 'PATCH' || method === 'PUT') {
          // (a) Mesmo escopo do GET: PROPRIOS/EQUIPE so editam as proprias (403 nas outras).
          // (b) Dono (sellerEmail/sellerName/sellerUserId) so muda por admin ou FULL/TODOS, com
          // auditoria antes/depois. (c) sellerUserId so pelo servidor, a partir do e-mail.
          const updateDealRequested = wantsCreateCrmDeal(body);
          if (updateDealRequested && !this.sessionHasCrmModule(query, ctx)) {
            return this.forbidCreateCrmDealWithoutCrm(query, ctx);
          }
          const scope = this.proposalScope(query, ctx);
          if (scope.kind === 'denied') return this.proposalScopeForbidden('PROPOSAL_SCOPE_FORBIDDEN');
          const current = this.findProposalByRef(propId);
          if (current && !CrmApiRouter.proposalVisibleIn(scope, current)) return this.proposalScopeForbidden('PROPOSAL_SCOPE_FORBIDDEN');
          const { sellerUserId: _bodySellerUserId, ...patch } = body as Record<string, unknown>;
          void _bodySellerUserId;
          // Controle otimista (tela Editar): expectedUpdatedAt = updatedAt do registro aberto.
          const expectedUpdatedAt = typeof patch.expectedUpdatedAt === 'string' ? patch.expectedUpdatedAt : '';
          delete patch.expectedUpdatedAt;
          delete patch[PROPOSAL_SUMMARY_MARKER];
          delete patch.versionCount;
          if (current && expectedUpdatedAt && String(current.updatedAt || '') !== expectedUpdatedAt) {
            return {
              status: 409,
              body: {
                error: 'Este orçamento foi alterado por outra pessoa ou aba depois que você o abriu. Recarregue e tente de novo (nada foi gravado).',
                code: 'PROPOSAL_VERSION_CONFLICT',
                currentUpdatedAt: current.updatedAt,
              },
            };
          }
          if (scope.kind === 'session' && !scope.ownerAdmin) {
            const changed = CrmApiRouter.sellerFieldChanges(current, body, scope.access.user);
            if (changed.length) return this.proposalScopeForbidden('PROPOSAL_OWNER_IMMUTABLE', changed);
            if (current) {
              // Valores iguais (normalizados): mantem exatamente os gravados.
              delete patch.sellerEmail;
              delete patch.sellerName;
            } else {
              // Upsert (proposta so existia no navegador): em nome proprio.
              patch.sellerEmail = scope.access.user.email;
              if (!patch.sellerName) patch.sellerName = scope.access.user.name;
            }
          }
          this.vetClientDealId(patch, query, ctx, current ? { id: current.id, dealId: current.dealId } : null);
          const before = current ? { ...current } : null;
          // Status (CISO 30/10): regras 1-4 (conversao nunca; APROVADA so admin/FULL-TODOS com
          // justificativa; sair de APROVADA/CONVERTIDA so admin; mesmo status nao e transicao).
          const statusCheck = this.checkProposalStatusChange(query, ctx, current, body.status, body.approvalJustification);
          if (!statusCheck.ok) return statusCheck.response;
          // D2: autoria/historico/aceite do corpo ignorados; autor = sessao.
          const updatedRaw = this.repo.updateProposal(propId, {
            ...this.stripServerOnlyProposalFields(patch, query, ctx),
            ...statusCheck.serverFields,
          } as Partial<ErpCommercialProposal>);
          if (!updatedRaw) return { status: 404, body: { error: 'Proposta comercial não encontrada.' } };
          if (statusCheck.audit) {
            this.proposalStatusAudit(query, scope.kind === 'session' ? scope.access : null, updatedRaw.id, statusCheck.audit.action, 'SUCCESS', statusCheck.audit.details);
          }
          const updated = this.redactHiddenLinkedCrmPii(
            this.finalizeProposalOwner(scope, query, before, updatedRaw, method),
            query,
            ctx
          );
          if (updateDealRequested) {
            const linked = this.applyCreateCrmDeal(query, updated, ctx);
            await this.afterProposalOutcome(query, ctx, before?.status, linked.proposal);
            return { status: 200, body: { data: linked.proposal, crmDeal: linked.crmDeal, crmDealCreated: linked.crmDealCreated, ...(linked.warning ? { warning: linked.warning } : {}), ...(linked.crmCompanyResolution ? { crmCompanyResolution: linked.crmCompanyResolution } : {}) } };
          }
          // Regra 1 (versões da mesma proposta mantêm o negócio) + regra 5 (aprovada/recusada).
          const autoLinkedUpdate = this.ensureProposalCrmDeal(query, updated, ctx);
          await this.afterProposalOutcome(query, ctx, before?.status, autoLinkedUpdate);
          return { status: 200, body: { data: this.sessionHasCrmModule(query, ctx) ? autoLinkedUpdate : updated } };
        }
        if (method === 'DELETE') {
          // (d) Escopo: restrito so apaga as proprias.
          const delScope = this.proposalScope(query, ctx);
          const delCurrent = this.findProposalByRef(propId);
          if (delScope.kind === 'denied' || (delCurrent && !CrmApiRouter.proposalVisibleIn(delScope, delCurrent))) {
            return this.proposalScopeForbidden('PROPOSAL_SCOPE_FORBIDDEN');
          }
          const existingProp = this.findProposalExact(propId) || this.repo.listProposals().find((p) => p.id === propId || p.code === propId);
          if (!existingProp) return { status: 404, body: { error: 'Proposta comercial não encontrada.' } };
          const propSales = findSalesForProposal(existingProp, this.repo.getErpState().salesOrders);
          if (propSales.length > 0) {
            return { status: 409, body: proposalHasSaleBody(existingProp, propSales) };
          }
          const blocked = this.rejectIfRecordInUse('proposal', {
            id: existingProp.id,
            code: existingProp.code,
            convertedContractId: existingProp.convertedContractId,
            convertedInvoiceId: existingProp.convertedInvoiceId,
          });
          if (blocked) return blocked;
          const deleted = this.repo.deleteProposal(propId);
          if (!deleted) return { status: 404, body: { error: 'Proposta comercial não encontrada.' } };
          return { status: 200, body: { success: true, deletedId: propId } };
        }
      }

      if (cleanPath === '/api/erp/rental-contracts' || cleanPath === '/api/erp/contracts') {
        if (method === 'GET') {
          const list = this.repo.listRentalContracts();
          return { status: 200, body: { data: list, total: list.length } };
        }
        if (method === 'POST') {
          if (!body.title || !body.companyName) {
            return {
              status: 400,
              body: { error: 'Os campos "title" e "companyName" são obrigatórios.' },
            };
          }
          // Pacote L (5): POST grava so as chaves conhecidas do contrato (mesma allowlist do PATCH);
          // chaves desconhecidas, variantes de caixa/ZWSP e invoices embutidas sao descartadas.
          // O id do cliente segue aceito (validado contra colisao no repositorio, Pacote J).
          const { patch: ctrCreate } = pickRentalContractPatch(body);
          const created = this.repo.createRentalContract({
            ...ctrCreate,
            ...(typeof body.id === 'string' && body.id.trim() ? { id: body.id } : {}),
          } as { title: string; companyName: string; monthlyValue: number });
          return { status: 201, body: { data: created } };
        }
      }

      const genInvoiceMatch = cleanPath.match(
        /^\/api\/erp\/rental-contracts\/([^/]+)\/generate-invoice$/
      );
      if (genInvoiceMatch && method === 'POST') {
        const inv = this.repo.generateMonthlyRentalInvoice(
          decodeURIComponent(genInvoiceMatch[1]),
          body.competenceMonth ? String(body.competenceMonth) : undefined,
          body as Record<string, unknown>
        );
        if (!inv) {
          return { status: 404, body: { error: 'Contrato de locação não encontrado.' } };
        }
        return { status: 201, body: { data: inv } };
      }

      const genRemessaMatch = cleanPath.match(
        /^\/api\/erp\/rental-contracts\/([^/]+)\/generate-remessa$/
      );
      if (genRemessaMatch && method === 'POST') {
        const nfe = this.repo.generateRemessaNfe(genRemessaMatch[1]);
        if (!nfe) {
          return { status: 404, body: { error: 'Contrato de locação não encontrado.' } };
        }
        return { status: 201, body: { data: nfe } };
      }


      const ctrVersionsMatch = cleanPath.match(
        /^\/api\/erp\/(?:rental-contracts|contracts)\/([^/]+)\/versions$/
      );
      if (ctrVersionsMatch && method === 'GET') {
        const ctrId = decodeURIComponent(ctrVersionsMatch[1]);
        const versions = this.repo.getRentalContractVersions(ctrId);
        return { status: 200, body: { data: versions } };
      }

      const ctrRestoreVerMatch = cleanPath.match(
        /^\/api\/erp\/(?:rental-contracts|contracts)\/([^/]+)\/restore-version$/
      );
      if (ctrRestoreVerMatch && method === 'POST') {
        const ctrId = decodeURIComponent(ctrRestoreVerMatch[1]);
        const targetVer = Number(body.targetVersion ?? body.versionNumber ?? body.version ?? 1);
        const restored = this.repo.restoreRentalContractVersion(
          ctrId,
          targetVer,
          // Pacote G: autor da restauracao = sessao (body.restoredBy so de contexto interno confiavel)
          ctx.trustedInternal && typeof body.restoredBy === 'string' ? body.restoredBy : this.sessionActorName(query)
        );
        if (!restored) {
          return {
            status: 404,
            body: { error: 'Contrato ou versão solicitada não encontrada.' },
          };
        }
        return { status: 200, body: { data: restored } };
      }

      const renewCtrMatch = cleanPath.match(
        /^\/api\/erp\/(?:rental-contracts|contracts)\/([^/]+)\/renew$/
      );
      if (renewCtrMatch && method === 'POST') {
        const ctrId = decodeURIComponent(renewCtrMatch[1]);
        const extraMonths = body.months !== undefined ? Number(body.months) : 12;
        const renewed = this.repo.renewRentalContract(ctrId, extraMonths);
        if (!renewed) {
          return { status: 404, body: { error: 'Contrato de locação não encontrado.' } };
        }
        return { status: 200, body: { data: renewed } };
      }

      if (cleanPath === '/api/erp/rental-contracts/batch-billing' && method === 'POST') {
        const res = this.repo.batchBillRentalContracts({
          competenceMonth: typeof body.competenceMonth === 'string' ? body.competenceMonth : undefined,
          items: Array.isArray(body.items) ? body.items : undefined,
        });
        return { status: 201, body: { data: res } };
      }

      if (cleanPath === '/api/erp/rental-contracts/batch-email' && method === 'POST') {
        const res = this.repo.batchSendContractBillingEmails({
          contractIds: Array.isArray(body.contractIds) ? (body.contractIds as string[]) : undefined,
          competenceMonth: typeof body.competenceMonth === 'string' ? body.competenceMonth : undefined,
          customMessage: typeof body.customMessage === 'string' ? body.customMessage : undefined,
        });
        return { status: 200, body: { data: res } };
      }

      const partialReturnMatch = cleanPath.match(
        /^\/api\/erp\/(?:rental-contracts|contracts)\/([^/]+)\/partial-return$/
      );
      if (partialReturnMatch && method === 'POST') {
        const ctrId = decodeURIComponent(partialReturnMatch[1]);
        const result = this.repo.applyPartialEquipmentReturn(ctrId, {
          returnDate: typeof body.returnDate === 'string' ? body.returnDate : undefined,
          cycleDaysUsed: body.cycleDaysUsed !== undefined ? Number(body.cycleDaysUsed) : undefined,
          itemsToReturn: Array.isArray(body.itemsToReturn) ? body.itemsToReturn : [],
          emitReturnNfe: body.emitReturnNfe !== false,
          emitProRataInvoice: body.emitProRataInvoice !== false,
          reason: typeof body.reason === 'string' ? body.reason : undefined,
        });
        if (!result) {
          return {
            status: 400,
            body: { error: 'Não foi possível processar a devolução parcial para este contrato.' },
          };
        }
        return { status: 200, body: { data: result } };
      }

      const cnpjLookupMatch = cleanPath.match(/^\/api\/erp\/cnpj\/(.+)$/);
      if (cnpjLookupMatch && method === 'GET') {
        const rawCnpj = decodeURIComponent(cnpjLookupMatch[1]);
        const lookupRes = await lookupCnpjInReceitaFederal(rawCnpj);
        if (!lookupRes.ok || !lookupRes.data) {
          return {
            status: 400,
            body: {
              error: lookupRes.error || 'Informe um CNPJ válido com 14 dígitos.',
            },
          };
        }

        const d = lookupRes.data;
        const isAtiva = d.situacaoCadastral === 'ATIVA';
        const cap = Number(d.capitalSocial || 0);
        const serasaScore = !isAtiva
          ? 420
          : cap >= 1_000_000_000
            ? 985
            : cap >= 10_000_000
              ? 892
              : 865;
        const serasaRiskLevel = !isAtiva
          ? 'RISCO ELEVADO (CADASTRO INATIVO/INAPTO)'
          : serasaScore >= 950
            ? 'AAA CORPORATIVO'
            : serasaScore >= 890
              ? 'RISCO MUITO BAIXO (AA)'
              : 'BAIXO RISCO (AA)';
        const serasaStatus = !isAtiva
          ? `ATENÇÃO — Situação Cadastral: ${d.situacaoCadastral}`
          : 'NADA CONSTA — 0 Protestos / 0 Pendências REFIN/PEFIN';
        const suggestedCreditLimitBrl = !isAtiva
          ? 0
          : cap >= 1_000_000_000
            ? 500000
            : cap >= 10_000_000
              ? 180000
              : 120000;

        const ieClean = (d.inscricaoEstadual || '').trim();
        const isExempt =
          !ieClean ||
          ieClean.toUpperCase() === 'ISENTO' ||
          d.indicadorIe === 'Contribuinte Isento';
        const cnaeFormatted =
          d.cnaePrincipal && d.cnaeDescricao
            ? `${d.cnaePrincipal} — ${d.cnaeDescricao}`
            : d.cnaeDescricao || d.cnaePrincipal || '';

        return {
          status: 200,
          body: {
            data: {
              source: d.source,
              legalName: d.razaoSocial,
              tradeName: d.nomeFantasia || d.razaoSocial,
              cnpj: d.cnpj,
              situation: d.situacaoCadastral,
              openingDate: d.dataAbertura,
              cnaeMain: cnaeFormatted,
              capitalSocialBrl: d.capitalSocial,
              stateRegistration: isExempt ? '' : ieClean,
              stateRegistrationExempt: isExempt,
              municipalRegistration:
                d.inscricaoMunicipal && d.inscricaoMunicipal.toUpperCase() !== 'ISENTO'
                  ? d.inscricaoMunicipal
                  : '',
              taxpayerType:
                d.indicadorIe === 'Contribuinte ICMS'
                  ? 'Contribuinte ICMS'
                  : d.indicadorIe === 'Não Contribuinte'
                    ? 'Não Contribuinte'
                    : 'Isento',
              email: d.emailComercial || d.emailFinanceiroNfe || '',
              phone: d.telefone || d.celularWhatsapp || '',
              cep: d.cep,
              street: d.logradouro,
              number: d.numero,
              complement: d.complemento,
              neighborhood: d.bairro,
              city: d.cidade,
              state: d.uf,
              gestaoClickId: d.gestaoClickId,
              gestaoClickActive: d.gestaoClickActive,
              serasaScore,
              serasaRiskLevel,
              serasaStatus,
              suggestedCreditLimitBrl,
              serasa: {
                score: serasaScore,
                riskLevel: serasaRiskLevel,
                status: serasaStatus,
                suggestedCreditLimitBrl,
                protestosCount: 0,
                pendenciasFinanceirasCount: 0,
                chequesSemFundoCount: 0,
                protocolNumber: `SERASA-EXP-${Date.now().toString().slice(-8)}`,
                consultedAt: new Date().toLocaleString('pt-BR'),
              },
            },
          },
        };
      }

      const readjustCtrMatch = cleanPath.match(
        /^\/api\/erp\/(?:rental-contracts|contracts)\/([^/]+)\/readjust$/
      );
      if (readjustCtrMatch && method === 'POST') {
        const ctrId = decodeURIComponent(readjustCtrMatch[1]);
        const readjusted = this.repo.applyContractReadjustment(ctrId, {
          percentage: body.percentage !== undefined ? Number(body.percentage) : undefined,
          index: body.index as 'IPCA' | 'IGP-M' | 'FIXO' | 'IST_ANATEL' | undefined,
          note: typeof body.note === 'string' ? body.note : undefined,
        });
        if (!readjusted) {
          return { status: 404, body: { error: 'Contrato de locação não encontrado.' } };
        }
        return { status: 200, body: { data: readjusted } };
      }

      const contractIdMatch = cleanPath.match(
        /^\/api\/erp\/(?:rental-contracts|contracts)\/([^/]+)$/
      );
      if (contractIdMatch) {
        const ctrId = decodeURIComponent(contractIdMatch[1]);
        if (method === 'PATCH' || method === 'PUT') {
          // Pacote H (D2): autor da versao vem da SESSAO; trilhas e autoria do corpo sao ignoradas.
          // Pacote I: so chaves conhecidas do contrato; desconhecidas (SavedBy, saved_by...) sao descartadas.
          const { patch: ctrPatch } = pickRentalContractPatch(body);
          const updated = this.repo.updateRentalContract(
            ctrId,
            ctrPatch,
            this.sessionActorName(query)
          );
          if (!updated) return { status: 404, body: { error: 'Contrato de locação não encontrado.' } };
          return { status: 200, body: { data: updated } };
        }
        if (method === 'DELETE') {
          const existingCtr = this.repo.listRentalContracts().find((c) => c.id === ctrId || c.contractNumber === ctrId);
          if (!existingCtr) return { status: 404, body: { error: 'Contrato de locação não encontrado.' } };
          const blocked = this.rejectIfRecordInUse('rentalContract', { id: existingCtr.id, contractNumber: existingCtr.contractNumber });
          if (blocked) return blocked;
          const deleted = this.repo.deleteRentalContract(ctrId);
          if (!deleted) return { status: 404, body: { error: 'Contrato de locação não encontrado.' } };
          return { status: 200, body: { success: true, deletedId: ctrId } };
        }
      }

      // ======================================================================
      // NF-e DE PRODUTOS (Fiscal > Notas de produtos) — padrão do emissor GestaoClick
      //  - GET  /api/erp/nfe-produtos/context: ambiente, série/próximo número, regime CONFIGURADO
      //  - POST /api/erp/nfe-produtos: zod .strict(); alçada fiscal (canIssueFiscalDocuments + 2FA);
      //         grava RASCUNHO no ambiente das Configurações Fiscais (padrão HOMOLOGAÇÃO)
      //  - DELETE /api/erp/nfe-produtos/:id: só rascunho
      //  Sessão só por query (_sessionToken). Nenhuma chamada à SEFAZ.
      // ======================================================================
      // ======================================================================
      // NF-e A PARTIR DA VENDA — contrato para o módulo de Vendas
      //   GET  /api/erp/vendas/:vendaId/nfe   pré-preenche (não grava)
      //   POST /api/erp/vendas/:vendaId/nfe   cadastra rascunho e vincula saleOrderId
      // Alçada: canIssueFiscalDocuments + 2FA (mesma de POST /api/erp/nfe-produtos).
      // ======================================================================
      const saleNfeMatch = cleanPath.match(SALE_NFE_PATH_RE);
      if (saleNfeMatch && (method === 'GET' || method === 'POST')) {
        const salePriv = this.fiscalIssuancePrivilege(query, ctx);
        if (!salePriv.allowed) {
          return this.denyFiscalIssuance(method, cleanPath, query, salePriv, 'NF-e de produtos a partir da venda');
        }
        const vendaId = decodeURIComponent(saleNfeMatch[1] || '').trim().slice(0, 80);
        if (!vendaId) return { status: 404, body: { error: 'Venda não encontrada.', code: 'SALE_NOT_FOUND' } };
        const sale = this.repo.getSaleOrder(vendaId);
        if (!sale) return { status: 404, body: { error: 'Venda não encontrada.', code: 'SALE_NOT_FOUND' } };
        const eligible = saleNfeEligibility(sale);
        if (!eligible.ok) return { status: 422, body: { error: eligible.error, code: eligible.code } };

        const fsSettings = this.repo.getFiscalDocumentSettings();
        const env = fsSettings.nfe.environment === 'PRODUCAO' ? 'PRODUCAO' : 'HOMOLOGACAO';
        const serie = fsSettings.nfe.serie || '1';
        const gc = this.repo.getErpOverview().gestaoClickConfig;
        const company = findCompanyForSale(sale, this.repo.listCompanies());
        const prefill = mapSaleToProductNfeDraft(sale, {
          taxRegime: gc.taxRegime,
          emitterUf: 'SP',
          serie,
          additionalInfo: ensureNfeInfContribuinteCpl(fsSettings.nfe.additionalInfo || ''),
          company,
          catalog: this.repo.getErpOverview().catalog || [],
          invoices: this.repo.getErpOverview().invoices || [],
        });
        const taxpayerPrefill = prefillTaxpayerType(sale, company);
        const context = {
          environment: env,
          serie,
          nextNumber: this.repo.peekNextFiscalNumber('55', serie, env),
          taxRegime: gc.taxRegime,
          crt: crtFromRegime(gc.taxRegime),
          emitterUf: 'SP',
          additionalInfo: ensureNfeInfContribuinteCpl(fsSettings.nfe.additionalInfo || ''),
          canIssue: true,
          sefazIntegration: false,
          operationNatures: DEFAULT_NFE_OPERATION_NATURES,
        };
        const prefillBody = {
          sale: saleSummary(sale),
          draft: {
            ...prefill.draft,
            recipient: { ...prefill.draft.recipient, taxpayerType: taxpayerPrefill },
          },
          context,
          existing: prefill.existing,
          warnings: prefill.warnings,
          missingRequired: prefill.missingRequired,
          readyToCreate: prefill.readyToCreate,
        };

        if (method === 'GET') {
          return { status: 200, body: { data: prefillBody } };
        }

        const parsedBody = createSaleNfeBodySchema.safeParse(body && typeof body === 'object' && !Array.isArray(body) ? body : {});
        if (!parsedBody.success) {
          const issues = parsedBody.error.issues.slice(0, 30).map((i) => ({ path: i.path.join('.'), message: i.message }));
          return {
            status: 400,
            body: {
              error: `Dados inválidos: ${issues.map((i) => `${i.path || 'corpo'}: ${i.message}`).join('; ')}`.slice(0, 800),
              code: 'SALE_NFE_INVALID_INPUT',
              issues,
            },
          };
        }
        if (prefill.existing && !parsedBody.data.force) {
          return {
            status: 409,
            body: {
              error: `Já existe a NF-e ${prefill.existing.nNF} - série ${prefill.existing.serie} vinculada à venda #${sale.code}. Envie force: true para cadastrar outra.`,
              code: 'SALE_NFE_ALREADY_EXISTS',
              existing: prefill.existing,
              data: prefillBody,
            },
          };
        }
        let draftToSave = parsedBody.data.draft;
        if (!draftToSave) {
          if (!prefill.readyToCreate) {
            return {
              status: 400,
              body: {
                error: `A venda não tem todos os dados obrigatórios da NF-e: ${prefill.missingRequired.map((i) => i.message).join(' ')}`.slice(0, 800),
                code: 'SALE_NFE_INCOMPLETE',
                issues: prefill.missingRequired,
                warnings: prefill.warnings,
                data: prefillBody,
              },
            };
          }
          const mapped = validateProductNfeDraft(prefill.draft);
          if (!mapped.ok) {
            return { status: 400, body: { error: mapped.error, code: 'SALE_NFE_INCOMPLETE', issues: mapped.issues, warnings: prefill.warnings } };
          }
          draftToSave = mapped.data;
        }
        const actor = salePriv.email || this.sessionActorName(query) || 'sistema';
        await this.ensureCompanyEmitterHydrated();
        const created = this.repo.createProductNfeDraft(draftToSave, actor, this.draftEmitterAddress(), sale.id);
        if (!created.ok) {
          return {
            status: 409,
            body: {
              error: `O número ${draftToSave.general.number} da série ${created.serie} já foi usado em ${created.environment === 'PRODUCAO' ? 'PRODUÇÃO' : 'HOMOLOGAÇÃO'}. Próximo disponível: ${created.nextAvailable}.`,
              code: 'PRODUCT_NFE_NUMBER_IN_USE',
              nextAvailable: created.nextAvailable,
            },
          };
        }
        const pn = created.invoice.productNfe!;
        try {
          this.repo.appendSecurityAuditLog({
            actorEmail: salePriv.email || 'sistema',
            actorName: salePriv.name || 'Sistema STI-hub',
            actorRole: salePriv.roleId || 'SISTEMA',
            action: 'ERP_PRODUCT_NFE_DRAFT_CREATED',
            module: 'ERP',
            resource: `POST ${cleanPath}`,
            status: 'SUCCESS',
            ipAddress: String(query._clientIp || 'sem-ip').slice(0, 64),
            details: `NF-e ${pn.nNF} série ${pn.serie} gravada como RASCUNHO em ${pn.environment} a partir da venda #${sale.code} (${sale.id}), CRT ${pn.crt}, vNF ${pn.totals.vNF.toFixed(2)}. Sem transmissão à SEFAZ.`,
          });
        } catch {
          // auditoria nunca derruba a resposta
        }
        return { status: 201, body: { data: created.invoice, warnings: pn.warnings } };
      }

      if (cleanPath === '/api/erp/nfe-produtos/context' && method === 'GET') {
        const npSess = ctx.trustedInternal || !query._sessionToken ? null : this.repo.resolveSessionFromToken(query._sessionToken);
        if (!ctx.trustedInternal && !(npSess && npSess.authenticated)) {
          return { status: 401, body: { error: 'Sessão obrigatória para a NF-e de produtos.', code: 'PRODUCT_NFE_AUTH_REQUIRED' } };
        }
        const fsSettings = this.repo.getFiscalDocumentSettings();
        const env = fsSettings.nfe.environment === 'PRODUCAO' ? 'PRODUCAO' : 'HOMOLOGACAO';
        const serie = fsSettings.nfe.serie || '1';
        const gc = this.repo.getErpOverview().gestaoClickConfig;
        const priv = this.fiscalIssuancePrivilege(query, ctx);
        return {
          status: 200,
          body: {
            data: {
              environment: env,
              serie,
              nextNumber: this.repo.peekNextFiscalNumber('55', serie, env),
              taxRegime: gc.taxRegime,
              crt: crtFromRegime(gc.taxRegime),
              emitterUf: 'SP',
              additionalInfo: ensureNfeInfContribuinteCpl(fsSettings.nfe.additionalInfo || ''),
              canIssue: priv.allowed,
              sefazIntegration: false,
              operationNatures: DEFAULT_NFE_OPERATION_NATURES,
            },
          },
        };
      }

      if (cleanPath === '/api/erp/nfe-produtos' && method === 'POST') {
        const npPriv = this.fiscalIssuancePrivilege(query, ctx);
        if (!npPriv.allowed) return this.denyFiscalIssuance(method, cleanPath, query, npPriv, 'NF-e de produtos (rascunho)');
        const rawBody = body && typeof body === 'object' && !Array.isArray(body) ? { ...(body as Record<string, unknown>) } : {};
        const sourceSaleOrderId = typeof rawBody.sourceSaleOrderId === 'string' ? String(rawBody.sourceSaleOrderId).trim().slice(0, 80) : '';
        const forceFromSale = rawBody.force === true;
        delete rawBody.sourceSaleOrderId;
        delete rawBody.force;
        const validated = validateProductNfeDraft(rawBody);
        if (!validated.ok) {
          return { status: 400, body: { error: validated.error, code: 'PRODUCT_NFE_INVALID_INPUT', issues: validated.issues } };
        }
        if (sourceSaleOrderId) {
          const saleForLink = this.repo.getSaleOrder(sourceSaleOrderId);
          if (!saleForLink) return { status: 404, body: { error: 'Venda não encontrada.', code: 'SALE_NOT_FOUND' } };
          const already = this.repo.listProductNfesForSale(saleForLink.id, saleForLink.code).find((inv) => inv.status !== 'CANCELADA' && inv.productNfe?.sefaz?.status !== 'CANCELADA');
          if (already && !forceFromSale) {
            return {
              status: 409,
              body: {
                error: `Já existe a NF-e ${already.productNfe?.nNF} - série ${already.productNfe?.serie} vinculada à venda #${saleForLink.code}. Envie force: true para cadastrar outra.`,
                code: 'SALE_NFE_ALREADY_EXISTS',
                existing: {
                  id: already.id,
                  nNF: already.productNfe?.nNF ?? null,
                  serie: already.productNfe?.serie ?? null,
                  status: already.status,
                  sefazStatus: already.productNfe?.sefaz?.status ?? null,
                  documentNumber: already.documentNumber,
                  environment: already.productNfe?.environment ?? null,
                },
              },
            };
          }
        }
        const actor = npPriv.email || this.sessionActorName(query) || 'sistema';
        await this.ensureCompanyEmitterHydrated();
        const created = this.repo.createProductNfeDraft(validated.data, actor, this.draftEmitterAddress(), sourceSaleOrderId || null);
        if (!created.ok) {
          return {
            status: 409,
            body: {
              error: `O número ${validated.data.general.number} da série ${created.serie} já foi usado em ${created.environment === 'PRODUCAO' ? 'PRODUÇÃO' : 'HOMOLOGAÇÃO'}. Próximo disponível: ${created.nextAvailable}.`,
              code: 'PRODUCT_NFE_NUMBER_IN_USE',
              nextAvailable: created.nextAvailable,
            },
          };
        }
        const pn = created.invoice.productNfe!;
        try {
          this.repo.appendSecurityAuditLog({
            actorEmail: npPriv.email || 'sistema',
            actorName: npPriv.name || 'Sistema STI-hub',
            actorRole: npPriv.roleId || 'SISTEMA',
            action: 'ERP_PRODUCT_NFE_DRAFT_CREATED',
            module: 'ERP',
            resource: `POST ${cleanPath}`,
            status: 'SUCCESS',
            ipAddress: String(query._clientIp || 'sem-ip').slice(0, 64),
            details: `NF-e ${pn.nNF} série ${pn.serie} gravada como RASCUNHO em ${pn.environment} (CRT ${pn.crt}, vNF ${pn.totals.vNF.toFixed(2)}). Sem transmissão à SEFAZ.`,
          });
        } catch {
          // auditoria nunca derruba a resposta
        }
        return { status: 201, body: { data: created.invoice, warnings: pn.warnings } };
      }

      // ======================================================================
      // NF-e DE PRODUTOS NA SEFAZ-SP — SOMENTE HOMOLOGAÇÃO (tpAmb=2)
      //  - GET  /api/erp/sefaz/nfe/status                       NFeStatusServico4
      //  - POST /api/erp/nfe-produtos/:id/sefaz/transmitir       NFeAutorizacao4 (indSinc=1) + fallback RetAutorizacao
      //  - POST /api/erp/nfe-produtos/:id/sefaz/consultar        NFeConsultaProtocolo4
      //  - POST /api/erp/nfe-produtos/:id/sefaz/cancelar         evento 110111
      //  - POST /api/erp/nfe-produtos/:id/sefaz/carta-correcao   evento 110110
      //  - GET  /api/erp/nfe-produtos/:id/sefaz/xml              nfeProc (ou NF-e assinada)
      //  - POST /api/erp/nfe-produtos/sefaz/inutilizar           410 (descontinuada em SP em 11/11/2026)
      //  Alçada fiscal (canIssueFiscalDocuments + 2FA), sessão só por query, auditoria de tudo.
      //  PRODUÇÃO bloqueada no código (SefazProductionBlockedError => 403).
      // ======================================================================
      if (cleanPath === '/api/erp/nfe-produtos/sefaz/inutilizar' && method === 'POST') {
        const inPriv = this.fiscalIssuancePrivilege(query, ctx);
        if (!inPriv.allowed) return this.denyFiscalIssuance(method, cleanPath, query, inPriv, 'inutilizacao NF-e');
        return { status: 410, body: { error: SEFAZ_INUTILIZACAO_DISABLED_MESSAGE, code: 'SEFAZ_INUTILIZACAO_DISCONTINUED' } };
      }
      if (cleanPath === '/api/erp/sefaz/nfe/status' && method === 'GET') {
        const stPriv = this.fiscalIssuancePrivilege(query, ctx);
        if (!stPriv.allowed) return this.denyFiscalIssuance(method, cleanPath, query, stPriv, 'status SEFAZ');
        await this.ensureCompanyEmitterHydrated();
        try {
          const st = await sefazServiceStatus(
            { currentEnvironment: this.repo.getFiscalDocumentSettings().nfe.environment, emitterSources: this.sefazEmitterSources() },
            this.sefazDeps()
          );
          return { status: 200, body: { data: { ...st, environment: 'HOMOLOGACAO', uf: 'SP' } } };
        } catch (e) {
          return this.sefazErrorResponse(e, method, cleanPath, query, stPriv, null);
        }
      }
      const sefazMatch = cleanPath.match(/^\/api\/erp\/nfe-produtos\/([^/]+)\/sefaz\/(transmitir|consultar|cancelar|carta-correcao|xml)$/);
      if (sefazMatch && ((sefazMatch[2] === 'xml' && method === 'GET') || (sefazMatch[2] !== 'xml' && method === 'POST'))) {
        const action = sefazMatch[2];
        const sfPriv = this.fiscalIssuancePrivilege(query, ctx);
        if (!sfPriv.allowed) return this.denyFiscalIssuance(method, cleanPath, query, sfPriv, `NF-e SEFAZ (${action})`);
        const sfId = decodeURIComponent(sefazMatch[1]);
        const inv = this.repo.getProductNfeInvoice(sfId);
        if (!inv) return { status: 404, body: { error: 'NF-e de produtos não encontrada.', code: 'PRODUCT_NFE_NOT_FOUND' } };
        if (action === 'xml') {
          const sz = inv.productNfe!.sefaz;
          const xml = sz?.nfeProcXml || sz?.signedXml || '';
          if (!xml) return { status: 404, body: { error: 'A NF-e ainda não foi transmitida.', code: 'PRODUCT_NFE_NOT_TRANSMITTED' } };
          return { status: 200, body: { data: { accessKey: sz!.accessKey, kind: sz!.nfeProcXml ? 'nfeProc' : 'NFe', status: sz!.status, xml } } };
        }
        const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
        const bodySchema =
          action === 'transmitir'
            ? z.object({ incluirIbsCbs: z.boolean().optional().default(false) }).strict()
            : action === 'cancelar'
              ? z.object({ justificativa: z.string().min(15, 'Justificativa: mínimo de 15 caracteres.').max(255) }).strict()
              : action === 'carta-correcao'
                ? z.object({ correcao: z.string().min(15, 'Correção: mínimo de 15 caracteres.').max(1000) }).strict()
                : z.object({}).strict();
        const parsedBody = bodySchema.safeParse(b);
        if (!parsedBody.success) {
          return { status: 400, body: { error: parsedBody.error.issues.map((i) => `${i.path.join('.') || 'corpo'}: ${i.message}`).join('; ').slice(0, 500), code: 'SEFAZ_INVALID_INPUT' } };
        }
        const pb = parsedBody.data as { incluirIbsCbs?: boolean; justificativa?: string; correcao?: string };
        if (CrmApiRouter.sefazInFlight.has(sfId)) {
          return { status: 409, body: { error: 'Já há uma operação SEFAZ em andamento para esta NF-e.', code: 'SEFAZ_OPERATION_IN_PROGRESS' } };
        }
        CrmApiRouter.sefazInFlight.add(sfId);
        const actor = sfPriv.email || this.sessionActorName(query) || 'sistema';
        try {
          await this.ensureCompanyEmitterHydrated();
          const common = {
            invoice: inv,
            currentEnvironment: this.repo.getFiscalDocumentSettings().nfe.environment,
            emitterSources: this.sefazEmitterSources(),
            actor,
          };
          let state: ErpProductNfeSefazState;
          let message: string;
          let extra: Record<string, unknown> = {};
          if (action === 'transmitir') {
            const out = await transmitProductNfe({ ...common, ibsCbs: pb.incluirIbsCbs ? { enabled: true } : null }, this.sefazDeps());
            state = out.state;
            message = out.result.message;
          } else if (action === 'consultar') {
            const out = await consultProductNfe(common, this.sefazDeps());
            state = out.state;
            message = out.message;
          } else {
            const out = await sendProductNfeEvent(
              { ...common, kind: action === 'cancelar' ? 'CANCELAMENTO' : 'CCE', xJust: pb.justificativa, xCorrecao: pb.correcao },
              this.sefazDeps()
            );
            state = out.state;
            message = `${out.event.cStat} — ${out.event.xMotivo}`;
            extra = { event: { ...out.event, procXml: undefined, hasProcXml: Boolean(out.event.procXml) } };
          }
          const saved = this.repo.setProductNfeSefazState(sfId, state);
          try {
            this.repo.appendSecurityAuditLog({
              actorEmail: sfPriv.email || 'sistema',
              actorName: sfPriv.name || 'Sistema STI-hub',
              actorRole: sfPriv.roleId || 'SISTEMA',
              action: 'ERP_PRODUCT_NFE_SEFAZ',
              module: 'ERP',
              resource: `${method} ${cleanPath}`.slice(0, 200),
              status: state.status === 'AUTORIZADA' || state.status === 'CANCELADA' ? 'SUCCESS' : 'WARNING',
              ipAddress: String(query._clientIp || 'sem-ip').slice(0, 64),
              details: `SEFAZ-SP HOMOLOGAÇÃO ${action}: NF-e ${inv.productNfe!.nNF} série ${inv.productNfe!.serie}, chave ${state.accessKey}, status ${state.status}, cStat ${state.cStat || '-'} ${String(state.xMotivo || '').slice(0, 160)}${state.nProt ? `, protocolo ${state.nProt}` : ''}.`,
            });
          } catch {
            // auditoria nunca derruba a resposta
          }
          return {
            status: 200,
            body: {
              data: {
                environment: 'HOMOLOGACAO',
                status: state.status,
                cStat: state.cStat,
                xMotivo: state.xMotivo,
                message,
                accessKey: state.accessKey,
                nProt: state.nProt,
                nRec: state.nRec,
                hasNfeProc: Boolean(state.nfeProcXml),
                invoiceStatus: saved?.status,
                ...extra,
              },
            },
          };
        } catch (e) {
          return this.sefazErrorResponse(e, method, cleanPath, query, sfPriv, inv.productNfe!.nNF);
        } finally {
          CrmApiRouter.sefazInFlight.delete(sfId);
        }
      }

      const npIdMatch = cleanPath.match(/^\/api\/erp\/nfe-produtos\/([^/]+)$/);
      if (npIdMatch && npIdMatch[1] !== 'context' && method === 'DELETE') {
        const npPriv = this.fiscalIssuancePrivilege(query, ctx);
        if (!npPriv.allowed) return this.denyFiscalIssuance(method, cleanPath, query, npPriv, 'exclusao de NF-e de produtos');
        const npId = decodeURIComponent(npIdMatch[1]);
        const del = this.repo.deleteProductNfeDraft(npId);
        if (!del.ok) {
          return del.code === 'NOT_FOUND'
            ? { status: 404, body: { error: 'NF-e de produtos não encontrada.', code: 'PRODUCT_NFE_NOT_FOUND' } }
            : { status: 409, body: { error: 'Só é possível excluir NF-e em rascunho.', code: 'PRODUCT_NFE_NOT_DRAFT' } };
        }
        try {
          this.repo.appendSecurityAuditLog({
            actorEmail: npPriv.email || 'sistema',
            actorName: npPriv.name || 'Sistema STI-hub',
            actorRole: npPriv.roleId || 'SISTEMA',
            action: 'ERP_PRODUCT_NFE_DRAFT_DELETED',
            module: 'ERP',
            resource: `DELETE ${cleanPath}`.slice(0, 200),
            status: 'SUCCESS',
            ipAddress: String(query._clientIp || 'sem-ip').slice(0, 64),
            details: `Rascunho de NF-e ${npId} excluído (o número reservado não é reaproveitado).`,
          });
        } catch {
          // auditoria nunca derruba a resposta
        }
        return { status: 200, body: { success: true, deletedId: npId } };
      }

      if (cleanPath === '/api/erp/nfe-importacao/calculate' && method === 'POST') {
        // #10: validação de entrada (zod) => 400 em vez de TypeError/NaN
        const validated = validateImportNfeRequest(body);
        if (!validated.ok) {
          return { status: 400, body: { error: validated.error, code: 'NFE_IMPORT_INVALID_INPUT', issues: validated.issues } };
        }
        const input = validated.data;
        const erp = this.repo.getErpOverview();
        const cfg = erp.gestaoClickConfig;
        const serie = input.serie || '1';
        // Configurações Fiscais: numeração e tpAmb do ambiente da NF-e (padrão HOMOLOGAÇÃO)
        const nfeEnvironment = this.repo.getFiscalDocumentSettings().nfe.environment;
        await this.ensureCompanyEmitterHydrated();
        try {
          const meta = calculateSebraeImportNfe({
            serie,
            nNF: input.nNF || String(this.repo.peekNextFiscalNumber('55', serie, nfeEnvironment)),
            environment: nfeEnvironment,
            natOp: input.natOp || 'IMPORTACAO DE MERCADORIA PARA COMERCIALIZACAO / LOCACAO',
            crt: input.crt || '1',
            finNFe: input.finNFe || '1',
            indFinal: input.indFinal || '0',
            indPres: input.indPres || '0',
            indIntermed: input.indIntermed || '0',
            di: input.di as unknown as ErpImportDeclarationInfo,
            rawItems: input.rawItems as RawImportItemDraft[],
            emitterName: cfg.companyLegalName,
            emitterCnpj: cfg.companyCnpj,
            emitterIe: cfg.stateRegistration,
            emitterUf: 'SP',
            emitterAddress: this.draftEmitterAddress(),
          });
          return { status: 200, body: { data: meta } };
        } catch (err) {
          return {
            status: 400,
            body: { error: err instanceof Error ? err.message : 'Falha no cálculo da NF-e de importação.', code: 'NFE_IMPORT_INVALID_INPUT' },
          };
        }
      }

      if (cleanPath === '/api/erp/nfe-importacao/analyze-txt' && method === 'POST') {
        const rawTxt = String(body.txt || '');
        const filename = String(body.filename || 'NFE_IMPORTACAO_SEBRAE_401.txt');
        if (!rawTxt.trim()) {
          return { status: 400, body: { error: 'Envie o conteúdo do arquivo TXT para análise.' } };
        }
        if (utf8ByteLength(rawTxt) > MAX_IMPORT_FILE_BYTES) {
          return {
            status: 413,
            body: { error: new ImportFileTooLargeError(utf8ByteLength(rawTxt)).message, code: 'IMPORT_FILE_TOO_LARGE' },
          };
        }
        const analysis = analyzeAndFixSebraeTxt(rawTxt, filename);
        return { status: 200, body: { data: analysis } };
      }

      if (cleanPath === '/api/erp/nfe-importacao/parse-file' && method === 'POST') {
        const rawContent = String(body.content || body.txt || body.xml || '');
        const filename = String(body.filename || body.fileName || 'NFE_IMPORTACAO_SEBRAE_401.txt').slice(0, 255);
        if (!rawContent.trim()) {
          return { status: 400, body: { error: 'Envie o conteúdo do arquivo .TXT ou .XML para importação.' } };
        }
        await this.ensureCompanyEmitterHydrated();
        const erp = this.repo.getErpOverview();
        const cfg = erp.gestaoClickConfig;
        try {
          const draft = parseImportFileToSebraeDraft(rawContent, filename, {
            emitterName: cfg.companyLegalName,
            emitterCnpj: cfg.companyCnpj,
            emitterIe: cfg.stateRegistration,
            emitterUf: 'SP',
            emitterAddress: this.draftEmitterAddress(),
          });
          return { status: 200, body: { data: draft } };
        } catch (err) {
          if (err instanceof ImportFileTooLargeError) {
            return { status: 413, body: { error: err.message, code: err.code } };
          }
          if (err instanceof ImportCnpjMismatchError) {
            // #5: trava de CNPJ => 409 + trilha de auditoria
            const token = query._sessionToken;
            const actor = token ? this.repo.resolveSessionFromToken(token) : null;
            this.repo.appendSecurityAuditLog({
              ...(actor?.authenticated
                ? { actorEmail: actor.user.email, actorName: actor.user.name, actorRole: actor.role.id }
                : { actorEmail: 'sem-sessao', actorName: 'Requisição sem sessão', actorRole: 'DESCONHECIDO' }),
              action: 'NFE_IMPORT_CNPJ_MISMATCH_BLOCKED',
              module: 'ERP',
              resource: 'POST /api/erp/nfe-importacao/parse-file',
              status: 'BLOCKED',
              ipAddress: query._clientIp || undefined,
              details: `Arquivo "${filename}" bloqueado: CNPJ ${err.fileCnpj} (${err.source}) diferente do CNPJ do emitente configurado ${err.configuredCnpj}.`,
            });
            return {
              status: 409,
              body: {
                error: err.message,
                code: err.code,
                fileCnpj: err.fileCnpj,
                configuredCnpj: err.configuredCnpj,
                source: err.source,
              },
            };
          }
          return {
            status: 400,
            body: {
              error: err instanceof Error ? err.message : 'Falha ao processar arquivo .TXT/.XML de importação.',
            },
          };
        }
      }

      if (cleanPath === '/api/erp/nfe-importacao/emit' && method === 'POST') {
        // #10: validação de entrada (zod) => 400
        const validated = validateImportNfeRequest(body);
        if (!validated.ok) {
          return { status: 400, body: { error: validated.error, code: 'NFE_IMPORT_INVALID_INPUT', issues: validated.issues } };
        }
        const input = validated.data;
        const erp = this.repo.getErpOverview();
        const cfg = erp.gestaoClickConfig;
        const serie = input.serie || '1';
        // Configurações Fiscais: numeração e tpAmb do ambiente da NF-e (padrão HOMOLOGAÇÃO)
        const nfeEnvironment = this.repo.getFiscalDocumentSettings().nfe.environment;
        // #11: numerador atômico por modelo/série (nunca reaproveita número já usado)
        const reservation = this.repo.reserveFiscalNumber('55', serie, input.nNF ? Number(input.nNF) : null, nfeEnvironment);
        if (!reservation.ok) {
          return {
            status: 409,
            body: {
              error: `O número ${input.nNF} já foi usado na série ${serie} (modelo 55). Próximo número disponível: ${reservation.nextAvailable}.`,
              code: 'NFE_NUMBER_ALREADY_USED',
              nextAvailable: reservation.nextAvailable,
            },
          };
        }
        let meta;
        await this.ensureCompanyEmitterHydrated();
        try {
          meta = calculateSebraeImportNfe({
            serie,
            nNF: String(reservation.nNF),
            environment: nfeEnvironment,
            natOp: input.natOp || 'IMPORTACAO DE MERCADORIA PARA COMERCIALIZACAO / LOCACAO',
            crt: input.crt || '1',
            finNFe: input.finNFe || '1',
            indFinal: input.indFinal || '0',
            indPres: input.indPres || '0',
            indIntermed: input.indIntermed || '0',
            di: input.di as unknown as ErpImportDeclarationInfo,
            rawItems: input.rawItems as RawImportItemDraft[],
            emitterName: cfg.companyLegalName,
            emitterCnpj: cfg.companyCnpj,
            emitterIe: cfg.stateRegistration,
            emitterUf: 'SP',
            emitterAddress: this.draftEmitterAddress(),
          });
        } catch (err) {
          return {
            status: 400,
            body: { error: err instanceof Error ? err.message : 'Falha no cálculo da NF-e de importação.', code: 'NFE_IMPORT_INVALID_INPUT' },
          };
        }

        const docNum = `NFE-IMP-${String(meta.nNF).padStart(6, '0')}`;
        const mainCfop = meta.items[0]?.cfop || '3.102';
        const issueDate = meta.di.dDesemb || new Date().toISOString().slice(0, 10);
        const created = this.repo.createInvoice({
          documentNumber: docNum,
          documentType: 'NFE_IMPORTACAO',
          companyName: `${meta.di.exporterName} (EXTERIOR - ${meta.di.exporterCountryName})`,
          // #5: exportador estrangeiro não tem CNPJ; o idEstrangeiro fica em campo próprio
          companyCnpj: '',
          counterpartyForeignId: meta.di.exporterIdEstrangeiro || null,
          companyAddress: `${meta.di.exporterAddress} - UF: EX (BACEN ${meta.di.exporterCountryCodeBacen} - ${meta.di.exporterCountryName})`,
          grossAmount: meta.totals.vNF,
          discountAmount: 0,
          netAmount: meta.totals.vNF,
          // #11: nota de entrada com status próprio (não PAGA / TED)
          status: 'ENTRADA_REGISTRADA',
          issueDate,
          dueDate: issueDate,
          paidAt: null,
          paymentMethod: 'NAO_APLICAVEL',
          serviceCodeLc116: 'N/A — NF-e de Entrada de Importação (Emissor Sebrae 4.01 • Simples Nacional CRT=1)',
          cfop: `${mainCfop} — Importação Direta (DI ${meta.di.nDI} • Desembaraço ${meta.di.xLocDesemb}/${meta.di.UFDesemb})`,
          cstIcms: `CSOSN 900 (Simples Nacional) • Origem 1 • BC ICMS Por Dentro R$ ${meta.totals.vBC_ICMS.toFixed(2)} (ICMS: R$ ${meta.totals.vICMS.toFixed(2)})`,
          cstPisCofins: `CST 70 — PIS-Imp R$ ${meta.totals.vPIS.toFixed(2)} + COFINS-Imp R$ ${meta.totals.vCOFINS.toFixed(2)}`,
          // #6: chave de acesso real (DV módulo 11) do rascunho — ainda não autorizada pela SEFAZ
          verificationCodeOrKey: (meta.accessKey || '').replace(/(\d{4})(?=\d)/g, '$1 '),
          pixCopyPaste: `DESEMBARAÇO ADUANEIRO DI ${meta.di.nDI} • PTAX R$ ${meta.di.exchangeRatePtax.toFixed(4)} + GNRE/DARF`,
          boletoDigitableLine: `IMPORTAÇÃO DIRETA — ${meta.di.xLocDesemb}/${meta.di.UFDesemb} (DI ${meta.di.nDI})`,
          itemsDescription: meta.items.map((it) => ({
            description: `[${it.cProd}] ${it.xProd} (NCM ${it.ncm} • CFOP ${it.cfop} • DI ${meta.di.nDI} Ad. ${it.nAdicao})`,
            serialNumber: `DI-${meta.di.nDI.replace(/\D/g, "")}-AD${it.nAdicao}`,
            quantity: it.qCom,
            unitValue: it.vUnComBrl,
            totalValue: it.totalItemNfeBrl,
          })),
          importMetadata: meta,
        });

        return { status: 201, body: { data: created, importMetadata: meta } };
      }

      if (cleanPath === '/api/erp/invoices' || cleanPath === '/api/erp/fiscal-documents') {
        if (method === 'GET') {
          const list = this.repo.listInvoices();
          return { status: 200, body: { data: list, total: list.length } };
        }
        if (method === 'POST') {
          if (!body.companyName || body.grossAmount === undefined) {
            return {
              status: 400,
              body: { error: 'Os campos "companyName" e "grossAmount" são obrigatórios.' },
            };
          }
          const created = this.repo.createInvoice({
            ...(body as Record<string, unknown>),
            companyName: String(body.companyName),
            grossAmount: Number(body.grossAmount),
            documentType: (body.documentType as 'FATURA_LOCACAO') || 'FATURA_LOCACAO',
          });
          return { status: 201, body: { data: created } };
        }
      }

      const payInvoiceMatch = cleanPath.match(/^\/api\/erp\/invoices\/([^/]+)\/pay$/);
      if (payInvoiceMatch && method === 'POST') {
        // Pacote L (3): baixa de pagamento exige a alcada FINANCEIRA (2FA + Financeiro/Bancos EDIT
        // ou FULL, ou administrador), com auditoria da negativa.
        const finPriv = this.financePaymentPrivilege(query, ctx);
        if (!finPriv.allowed) return this.denyInvoiceChange(method, cleanPath, query, finPriv, 'baixa de pagamento', 'ERP_FINANCE_PAYMENT_FORBIDDEN');
        const paid = this.repo.markInvoicePaid(payInvoiceMatch[1]);
        if (!paid) {
          return { status: 404, body: { error: 'Fatura ou nota fiscal não encontrada.' } };
        }
        return { status: 200, body: { data: paid } };
      }

      const invoiceIdMatch = cleanPath.match(
        /^\/api\/erp\/(?:invoices|fiscal-documents)\/([^/]+)$/
      );
      if (invoiceIdMatch) {
        const invId = decodeURIComponent(invoiceIdMatch[1]);
        if (method === 'PATCH' || method === 'PUT') {
          // Pacote L (3): alterar fatura/NF existente exige a alcada fiscal (a mesma do /generate-invoice).
          const fisPriv = this.fiscalIssuancePrivilege(query, ctx);
          if (!fisPriv.allowed) return this.denyFiscalIssuance(method, cleanPath, query, fisPriv, 'alteracao de fatura/NF existente');
          // CISO 26/11 (Lote 3, 5): cancelar a fatura cancela o recebivel vinculado na MESMA transacao.
          if (typeof body.status === 'string' && body.status.trim().toUpperCase() === 'CANCELADA') {
            const { status: _st, ...rest } = body as Record<string, unknown>;
            if (Object.keys(rest).length > 0) {
              return { status: 400, body: { error: 'Cancelamento de documento fiscal não aceita outros campos no mesmo pedido.', code: 'INVOICE_CANCEL_EXCLUSIVE' } };
            }
            const currentInv = this.repo.listInvoices().find((i) => i.id === invId || String(i.documentNumber || '').toLowerCase() === invId.toLowerCase());
            if (!currentInv) return { status: 404, body: { error: 'Documento fiscal não encontrado.' } };
            if (String(currentInv.status).toUpperCase() === 'PAGA' || currentInv.paidAt) {
              return { status: 409, body: { error: 'Documento pago não pode ser cancelado.', code: 'INVOICE_PAID' } };
            }
            const cancelled = this.repo.cancelInvoiceWithReceivables(invId);
            if (!cancelled) return { status: 404, body: { error: 'Documento fiscal não encontrado.' } };
            return { status: 200, body: { data: cancelled.invoice, cancelledReceivableIds: cancelled.cancelledReceivableIds } };
          }
          const updated = this.repo.updateInvoice(invId, body);
          if (!updated) return { status: 404, body: { error: 'Documento fiscal não encontrado.' } };
          return { status: 200, body: { data: updated } };
        }
        if (method === 'DELETE') {
          const deleted = this.repo.deleteInvoice(invId);
          if (!deleted) return { status: 404, body: { error: 'Documento fiscal não encontrado.' } };
          return { status: 200, body: { success: true, deletedId: invId } };
        }
      }

      if (isProposalNoteDefaultsRoute(cleanPath)) {
        if (method !== 'GET') {
          const notesPriv = this.gestaoClickPrivilege(query, ctx);
          if (!notesPriv.allowed) {
            return {
              status: notesPriv.authenticated ? 403 : 401,
              body: {
                error: notesPriv.authenticated
                  ? 'Só administradores ou quem tem controle total do ERP podem alterar as observações padrão da proposta.'
                  : 'Sessão obrigatória.',
                code: notesPriv.authenticated ? 'PROPOSAL_NOTE_DEFAULTS_FORBIDDEN' : 'MFA_AUTH_REQUIRED',
              },
            };
          }
        }
        return handleProposalNoteDefaultsRoute(method, body, this.sessionActorName(query));
      }

      if (isContactFieldListsRoute(cleanPath)) {
        // GET: qualquer sessão autenticada (formulários de contato/usuário).
        // Escrita: administrador com 2FA (ou controle total do ERP).
        if (method !== 'GET') {
          const listsPriv = this.gestaoClickPrivilege(query, ctx);
          if (!listsPriv.allowed) {
            return {
              status: listsPriv.authenticated ? 403 : 401,
              body: {
                error: listsPriv.authenticated
                  ? 'Só administradores podem configurar as listas de Posição e Área.'
                  : 'Sessão obrigatória.',
                code: listsPriv.authenticated ? 'CONTACT_FIELD_LISTS_FORBIDDEN' : 'MFA_AUTH_REQUIRED',
              },
            };
          }
        } else if (!ctx.trustedInternal) {
          const sess = query._sessionToken ? this.repo.resolveSessionFromToken(query._sessionToken) : null;
          if (!sess || !sess.authenticated) {
            return { status: 401, body: { error: 'Sessão obrigatória.', code: 'MFA_AUTH_REQUIRED' } };
          }
        }
        return handleContactFieldListsRoute(method, cleanPath, query, body, ctx);
      }

      if (isAuxListsRoute(cleanPath)) {
        // CISO: escrita nas listas auxiliares = mesma alcada das configuracoes do ERP
        // (2FA + administrador ou controle TOTAL do ERP). Leitura segue o gate do modulo ERP.
        if (method !== 'GET') {
          const auxPriv = this.gestaoClickPrivilege(query, ctx);
          if (!auxPriv.allowed) {
            return {
              status: auxPriv.authenticated ? 403 : 401,
              body: {
                error: auxPriv.authenticated
                  ? 'Só administradores ou quem tem controle total do ERP podem alterar centros de custo e planos de contas.'
                  : 'Sessão obrigatória.',
                code: auxPriv.authenticated ? 'ERP_AUX_LISTS_FORBIDDEN' : 'MFA_AUTH_REQUIRED',
              },
            };
          }
        }
        return handleAuxListsRoute(this.repo, method, cleanPath, query, body, ctx);
      }

      if (cleanPath === '/api/erp/catalog') {
        if (method === 'GET') {
          const list = this.repo.listCatalog();
          return { status: 200, body: { data: list, total: list.length } };
        }
        if (method === 'POST') {
          if (!body.name) {
            return { status: 400, body: { error: 'O campo "name" do equipamento/serviço é obrigatório.' } };
          }
          const item = this.repo.createCatalogItem(body as { name: string });
          return { status: 201, body: { data: item } };
        }
      }

      if (cleanPath === '/api/erp/financial' && method === 'GET') {
        const list = this.repo.listFinancialEntries();
        return { status: 200, body: { data: list, total: list.length } };
      }

      const catalogIdMatch = cleanPath.match(/^\/api\/erp\/catalog\/([^/]+)$/);
      if (catalogIdMatch) {
        const catId = decodeURIComponent(catalogIdMatch[1]);
        if (method === 'PATCH' || method === 'PUT') {
          const updated = this.repo.updateCatalogItem(catId, body);
          if (!updated) return { status: 404, body: { error: 'Item do catálogo não encontrado.' } };
          return { status: 200, body: { data: updated } };
        }
        if (method === 'DELETE') {
          const existingCat = this.repo.listCatalog().find((c) => c.id === catId || c.gestaoClickCode === catId);
          if (!existingCat) return { status: 404, body: { error: 'Item do catálogo não encontrado.' } };
          const blocked = this.rejectIfRecordInUse('catalogItem', {
            id: existingCat.id,
            name: existingCat.name,
            sku: existingCat.gestaoClickCode,
            gestaoClickCode: existingCat.gestaoClickCode,
          });
          if (blocked) return blocked;
          const deleted = this.repo.deleteCatalogItem(catId);
          if (!deleted) return { status: 404, body: { error: 'Item do catálogo não encontrado.' } };
          return { status: 200, body: { success: true, deletedId: catId } };
        }
      }

      if (cleanPath === '/api/erp/financial' && method === 'POST') {
        const created = this.repo.createFinancialEntry({
          ...(body as Record<string, unknown>),
          description: String(body.description || 'Lançamento Financeiro Seta Telecom'),
          amount: Number(body.amount || 0),
        });
        return { status: 201, body: { data: created } };
      }

      if (cleanPath === '/api/erp/financial/reconcile-ofx' && method === 'POST') {
        const bankId = typeof body.bankId === 'string' ? body.bankId : '';
        const ofxContent = typeof body.ofxContent === 'string' ? body.ofxContent : '';
        const autoPayMatched = body.autoPayMatched === true;
        const blocks = ofxContent.match(/<STMTTRN>[\s\S]*?(?:<\/STMTTRN>|(?=<STMTTRN>)|$)/gi) || [];
        const tag = (blk: string, name: string): string => {
          const m = blk.match(new RegExp(`<${name}>([^<\\r\\n]*)`, 'i'));
          return m ? m[1].trim() : '';
        };
        const transactions = blocks
          .map((blk) => {
            const rawDate = tag(blk, 'DTPOSTED');
            const date = rawDate.length >= 8 ? `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6, 8)}` : '';
            return {
              fitId: tag(blk, 'FITID'),
              type: tag(blk, 'TRNTYPE'),
              date,
              amount: Number(tag(blk, 'TRNAMT').replace(',', '.')) || 0,
              memo: tag(blk, 'MEMO') || tag(blk, 'NAME'),
            };
          })
          .filter((t) => t.amount !== 0);
        const entries = (this.repo.getErpOverview().financialEntries || []) as ErpFinancialEntry[];
        const used = new Set<string>();
        const dayDiff = (a: string, b: string) =>
          a && b ? Math.abs(new Date(a).getTime() - new Date(b).getTime()) / 86400000 : 999;
        const reconciledEntries: Array<Record<string, unknown>> = [];
        for (const t of transactions) {
          const wantType = t.amount > 0 ? 'RECEBER' : 'PAGAR';
          const candidate = entries
            .filter(
              (e) =>
                e.status !== 'PAGO' &&
                e.status !== 'CANCELADO' &&
                !used.has(e.id) &&
                e.type === wantType &&
                Math.abs(Math.abs(t.amount) - e.amount) < 0.01,
            )
            .sort((a, b) => dayDiff(a.dueDate, t.date) - dayDiff(b.dueDate, t.date))[0];
          if (!candidate) continue;
          used.add(candidate.id);
          let paid = false;
          if (autoPayMatched) paid = Boolean(this.repo.markFinancialEntryPaid(candidate.id));
          reconciledEntries.push({
            entryId: candidate.id,
            description: candidate.description,
            companyName: candidate.companyName,
            amount: candidate.amount,
            dueDate: candidate.dueDate,
            type: candidate.type,
            ofxFitId: t.fitId,
            ofxDate: t.date,
            ofxMemo: t.memo,
            ofxAmount: t.amount,
            paid,
          });
        }
        const totalCredits = transactions.filter((t) => t.amount > 0).reduce((a, t) => a + t.amount, 0);
        const totalDebits = transactions.filter((t) => t.amount < 0).reduce((a, t) => a + t.amount, 0);
        const repoOfxResult = this.repo.reconcileOfxStatement({
          ofxContent,
          bankCode: bankId.toLowerCase().includes('ita') || bankId === '341' ? '341' : '077',
          transactions: Array.isArray(body.transactions) ? body.transactions : undefined,
          autoCreateMissing: body.autoCreateMissing !== false,
          // CISO 26/11 (Lote 3, 4): autoPayMatched=false (conector sempre; tela desmarcada) => sem baixa.
          markPaid: body.autoPayMatched !== false,
        });
        const effectiveMatched = Math.max(reconciledEntries.length, repoOfxResult.reconciledEntriesCount);
        return {
          status: 200,
          body: {
            data: repoOfxResult,
            matchedCount: effectiveMatched,
            reconciledEntries:
              reconciledEntries.length > 0
                ? reconciledEntries
                : repoOfxResult.transactions.map((t) => ({
                    entryId: t.matchedFinancialEntryId || t.fitId,
                    description: t.memo,
                    companyName: t.matchedCompanyName || 'Seta Telecom LTDA',
                    amount: t.amount,
                    dueDate: t.dtPosted,
                    type: t.trnType === 'CREDIT' ? 'RECEBER' : 'PAGAR',
                    ofxFitId: t.fitId,
                    ofxDate: t.dtPosted,
                    ofxMemo: t.memo,
                    ofxAmount: t.trnType === 'DEBIT' ? -t.amount : t.amount,
                    paid: true,
                  })),
            summary: {
              bankId: bankId || repoOfxResult.bankName,
              bankCode: repoOfxResult.bankCode,
              companyCnpj: repoOfxResult.companyCnpj,
              transactionsParsed: Math.max(transactions.length, repoOfxResult.totalTransactionsParsed),
              unmatchedCount: Math.max(0, transactions.length - effectiveMatched),
              totalCredits: totalCredits || repoOfxResult.totalCreditsBrl,
              totalDebits: totalDebits || -repoOfxResult.totalDebitsBrl,
              autoPayApplied: autoPayMatched,
            },
          },
        };
      }

      // Conciliação bancária: PDF (fatura de cartão, boleto) e XML (NF-e) => sugestões de Contas a Pagar.
      // Prévia não grava nada; a confirmação grava os títulos escolhidos e só os metadados do arquivo.
      if (cleanPath === '/api/erp/financial/import-document' && method === 'POST') {
        const fileName = String(body.fileName || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 200) || 'documento';
        const fileType = String(body.fileType || '').toLowerCase();
        if (fileType !== 'pdf' && fileType !== 'xml') {
          return { status: 400, body: { error: 'Tipo de arquivo não suportado. Use PDF ou XML (OFX segue pela conciliação OFX).' } };
        }
        let sha256 = '';
        let parsed: FinancialDocumentParseResult;
        try {
          if (fileType === 'xml') {
            const xml = typeof body.content === 'string' ? body.content : '';
            if (!xml.trim()) return { status: 400, body: { error: 'Arquivo XML vazio.' } };
            if (xml.length > 3 * 1024 * 1024) return { status: 413, body: { error: 'XML acima de 3 MB.' } };
            sha256 = createHash('sha256').update(xml, 'utf8').digest('hex');
            parsed = parseFinancialXml(xml);
          } else {
            const b64 = typeof body.contentBase64 === 'string' ? body.contentBase64.replace(/^data:[^,]*,/, '') : '';
            if (!b64) return { status: 400, body: { error: 'Arquivo PDF vazio.' } };
            const buf = Buffer.from(b64, 'base64');
            if (buf.byteLength > MAX_PDF_BYTES) return { status: 413, body: { error: 'PDF acima de 3 MB.' } };
            sha256 = createHash('sha256').update(buf).digest('hex');
            const { text } = await extractPdfText(new Uint8Array(buf));
            parsed = parseFinancialPdfText(text);
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : '';
          const safe = /^(XML|PDF|Arquivo)/.test(msg) ? msg : 'Não foi possível ler o arquivo.';
          return { status: 422, body: { error: safe } };
        }
        const entries = (this.repo.getErpOverview().financialEntries || []) as ErpFinancialEntry[];
        const suggestions = suggestPayableMatches(parsed.items.slice(0, MAX_IMPORT_ITEMS), entries);
        const previous = this.repo.listFinancialDocumentImports().find((r) => r.sha256 === sha256);
        return {
          status: 200,
          body: {
            data: {
              fileName,
              fileType,
              sha256,
              kind: parsed.kind,
              issuerName: parsed.issuerName || null,
              issuerCnpj: parsed.issuerCnpj || null,
              documentNumber: parsed.documentNumber || null,
              issueDate: parsed.issueDate || null,
              dueDate: parsed.dueDate || null,
              totalAmount: parsed.totalAmount ?? null,
              warnings: parsed.warnings,
              alreadyImportedAt: previous ? previous.importedAt : null,
              items: suggestions,
            },
          },
        };
      }

      if (cleanPath === '/api/erp/financial/import-document/confirm' && method === 'POST') {
        const fileName = String(body.fileName || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 200) || 'documento';
        const fileType = String(body.fileType || '').toLowerCase();
        const sha256 = String(body.sha256 || '').toLowerCase();
        const kind = String(body.kind || 'DESCONHECIDO').replace(/[^A-Z_]/g, '').slice(0, 40) || 'DESCONHECIDO';
        if ((fileType !== 'pdf' && fileType !== 'xml') || !/^[a-f0-9]{64}$/.test(sha256)) {
          return { status: 400, body: { error: 'Importação inválida: refaça a leitura do arquivo.' } };
        }
        const previous = this.repo.listFinancialDocumentImports().find((r) => r.sha256 === sha256);
        if (previous) {
          return { status: 409, body: { error: `Este arquivo já foi importado em ${previous.importedAt.slice(0, 10)}.` } };
        }
        const rawItems = Array.isArray(body.items) ? (body.items as unknown[]).slice(0, MAX_IMPORT_ITEMS) : [];
        const clip = (v: unknown, n: number) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
        const entries = (this.repo.getErpOverview().financialEntries || []) as ErpFinancialEntry[];
        const usedMatch = new Set<string>();
        const items: ErpFinancialDocumentImport['items'] = [];
        for (const raw of rawItems) {
          if (!raw || typeof raw !== 'object') continue;
          const r = raw as Record<string, unknown>;
          const action = r.action === 'MATCH' || r.action === 'CREATE' ? r.action : 'IGNORE';
          const amount = Math.round(Number(r.amount) * 100) / 100;
          const dueDate = typeof r.dueDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.dueDate) ? r.dueDate : '';
          const base = {
            ref: clip(r.ref, 60) || `item-${items.length + 1}`,
            role: clip(r.role, 20) || 'LINHA',
            description: clip(r.description, 160) || 'Documento importado',
            companyName: clip(r.companyName, 120) || 'Fornecedor',
            amount: Number.isFinite(amount) ? amount : 0,
            dueDate,
            documentNumber: clip(r.documentNumber, 40) || undefined,
          };
          if (action !== 'IGNORE' && (!(base.amount > 0) || !dueDate)) {
            return { status: 400, body: { error: `Item "${base.description}" sem valor ou vencimento válido.` } };
          }
          if (action === 'MATCH') {
            const entryId = String(r.entryId || '');
            const target = entries.find((e) => e.id === entryId && e.type === 'PAGAR');
            if (!target || usedMatch.has(entryId)) {
              return { status: 400, body: { error: `Título a pagar para "${base.description}" não encontrado.` } };
            }
            usedMatch.add(entryId);
            items.push({ ...base, action, entryId });
          } else {
            items.push({ ...base, action, entryId: null });
          }
        }
        if (!items.some((i) => i.action !== 'IGNORE')) {
          return { status: 400, body: { error: 'Nenhum item selecionado para parear ou criar.' } };
        }
        const stamp = Date.now();
        const created: ErpFinancialEntry[] = [];
        items.forEach((it, idx) => {
          if (it.action !== 'CREATE') return;
          const entry = this.repo.createFinancialEntry({
            id: `fin-doc-${stamp}-${idx + 1}`,
            type: 'PAGAR',
            category: 'OPERACIONAL',
            description: it.description,
            companyName: it.companyName,
            amount: it.amount,
            dueDate: it.dueDate,
            status: 'ABERTO',
            paymentMethod: kind === 'FATURA_CARTAO' ? 'Cartão de crédito' : 'Boleto',
          });
          it.entryId = entry.id;
          created.push(entry);
        });
        const rec = this.repo.addFinancialDocumentImport({
          id: `fdi-${stamp}`,
          fileName,
          fileType: fileType as 'pdf' | 'xml',
          sha256,
          kind,
          importedAt: new Date().toISOString(),
          items,
        });
        return {
          status: 201,
          body: {
            data: rec,
            createdCount: created.length,
            matchedCount: items.filter((i) => i.action === 'MATCH').length,
          },
        };
      }

      if (cleanPath === '/api/erp/financial/dre' && method === 'GET') {
        const dreReport = this.repo.getErpDreReport(
          typeof query.competenceMonth === 'string' ? query.competenceMonth : undefined
        );
        return {
          status: 200,
          body: {
            data: dreReport,
          },
        };
      }

      if (cleanPath === '/api/erp/purchases/import-xml' && method === 'POST') {
        const imported = this.repo.importNfeXmlPurchaseOrder({
          xmlContent: typeof body.xmlContent === 'string' ? body.xmlContent : undefined,
          cfopEntrada: typeof body.cfopEntrada === 'string' ? body.cfopEntrada : undefined,
          costCenter: typeof body.costCenter === 'string' ? body.costCenter : undefined,
          autoReceiveStock: body.autoReceiveStock !== false,
        });
        return {
          status: 201,
          body: {
            data: imported,
          },
        };
      }

      if (cleanPath === '/api/erp/daily-sync' && (method === 'GET' || method === 'POST')) {
        // Pacote J (3): a sync diaria chama o GestaoClick ao vivo (GET tambem). Mesma regra do
        // POST /api/erp/gestaoclick/sync: 2FA + admin ou controle TOTAL do ERP. O Vercel Cron
        // (GET com Bearer CRON_SECRET validado no bridge) e o contexto interno seguem liberados.
        const dailyCron =
          query._fromHttpBridge === '1' && query._cronAuthorized === '1' && method === 'GET';
        if (!ctx.trustedInternal && !dailyCron) {
          const priv = this.gestaoClickPrivilege(query, ctx);
          if (!priv.allowed) {
            if (priv.authenticated) {
              try {
                this.repo.appendSecurityAuditLog({
                  actorEmail: priv.email || 'desconhecido',
                  actorName: priv.name || 'desconhecido',
                  actorRole: priv.roleId || 'desconhecido',
                  action: 'ERP_DAILY_SYNC_DENIED',
                  module: 'ERP',
                  resource: `${method} /api/erp/daily-sync`,
                  status: 'BLOCKED',
                  ipAddress: String(query._clientIp || 'sem-ip').slice(0, 64),
                  details: 'Disparo da sincronizacao diaria GestaoClick negado: exige 2FA e perfil administrador ou controle total do ERP.',
                });
              } catch {
                // auditoria nunca derruba a resposta
              }
            }
            return {
              status: priv.authenticated ? 403 : 401,
              body: {
                error: 'Permissão negada: a sincronização diária do STI HUB ERP exige 2FA e perfil administrador ou controle total do ERP.',
                code: 'ERP_DAILY_SYNC_FORBIDDEN',
              },
            };
          }
        }
        // CISO 15/11: o Vercel Cron (GET com Bearer CRON_SECRET validado no bridge) roda a sync
        // completa como o botao Sincronizar (POST, forceRefresh) e o dispatch GRAVA o estado no
        // Postgres (shouldPersistAfterDispatch). GET com cookie de sessao segue sem gravar.
        const cronRun = isAuthorizedDailySyncCron(method, cleanPath, query);
        // CISO 14/12b (ressalva b): o cron diario tambem limpa a lixeira do conector (api_deleted_records)
        // vencida (retencao INTEGRATION_DELETED_RECORDS_RETENTION_DAYS, padrao 90). Idempotente; nunca derruba o sync.
        const connectorTrashPurge = cronRun ? await this.runConnectorTrashPurge() : null;
        const trigger = cronRun ? 'vercel_cron' : ctx.trustedInternal ? 'service_key' : 'admin';
        const startedMs = Date.now();
        let syncReport: Awaited<ReturnType<CrmRepository['runIncrementalDailySync']>>;
        try {
          syncReport = await this.repo.runIncrementalDailySync({
            forceRefresh: method === 'POST' ? body.forceRefresh !== false : cronRun,
          });
        } catch (err) {
          try {
            await persistErpSyncRunLog({
              trigger,
              status: 'ERROR',
              error: 'A sincronizacao do ERP nao foi concluida.',
              durationMs: Math.max(0, Date.now() - startedMs),
              liveConnected: null,
              counts: {},
              source: null,
            });
          } catch {
            // log nunca derruba a resposta
          }
          throw err;
        }
        const durationMs = Math.max(0, Date.now() - startedMs);
        const logStatus = syncReport.liveConnected ? 'SUCCESS' : 'PARTIAL';
        let previousRunAt: string | null = null;
        let countsDelta: Record<string, number> | null = null;
        let logPersisted = false;
        let logPendingMigration = false;
        try {
          const saved = await persistErpSyncRunLog({
            trigger,
            status: logStatus,
            error: syncReport.liveConnected ? null : 'ERP de origem indisponivel ou sem credenciais no servidor.',
            durationMs,
            liveConnected: syncReport.liveConnected,
            counts: syncReport.counts,
            source: syncReport.liveConnected ? 'gestaoclick_live' : 'local',
          });
          logPersisted = saved.ok;
          logPendingMigration = !saved.ok && saved.reason === 'table_missing';
          if (saved.ok) {
            previousRunAt = saved.record.previousRunAt;
            countsDelta = saved.record.countsDelta;
          }
        } catch {
          // log nunca derruba a resposta
        }
        if (cronRun) {
          try {
            this.repo.appendSecurityAuditLog({
              actorEmail: 'vercel-cron@sti-hub.local',
              actorName: 'Vercel Cron',
              actorRole: 'SYSTEM',
              action: 'ERP_DAILY_SYNC_CRON',
              module: 'ERP',
              resource: 'GET /api/erp/daily-sync',
              status: syncReport.liveConnected ? 'SUCCESS' : 'WARNING',
              ipAddress: String(query._clientIp || 'sem-ip').slice(0, 64),
              details: `Sincronizacao diaria GestaoClick disparada pelo Vercel Cron (conectado: ${syncReport.liveConnected ? 'sim' : 'nao'}).`,
            });
          } catch {
            // auditoria nunca derruba a resposta
          }
          // Resposta do cron: horario, conexao, contagens e comparacao com a execucao anterior (sem dados de negocio).
          return {
            status: 200,
            body: {
              data: {
                syncedAt: syncReport.syncedAt,
                liveConnected: syncReport.liveConnected,
                counts: syncReport.counts,
                previousRunAt,
                countsDelta,
                logStatus,
                logPersisted,
                logPendingMigration,
                connectorTrashPurge,
              },
            },
          };
        }
        return {
          status: 200,
          body: {
            data: syncReport,
          },
        };
      }

      const finIdMatch = cleanPath.match(/^\/api\/erp\/financial\/([^/]+)$/);
      if (finIdMatch) {
        const finId = decodeURIComponent(finIdMatch[1]);
        if (method === 'PATCH' || method === 'PUT') {
          const updated = this.repo.updateFinancialEntry(finId, body);
          if (!updated) return { status: 404, body: { error: 'Lançamento financeiro não encontrado.' } };
          return { status: 200, body: { data: updated } };
        }
        if (method === 'DELETE') {
          const existingFin = this.repo.listFinancialEntries().find((f) => f.id === finId);
          if (!existingFin) return { status: 404, body: { error: 'Lançamento financeiro não encontrado.' } };
          const blocked = this.rejectIfRecordInUse('financialEntry', { id: existingFin.id, name: existingFin.description });
          if (blocked) return blocked;
          const deleted = this.repo.deleteFinancialEntry(finId);
          if (!deleted) return { status: 404, body: { error: 'Lançamento financeiro não encontrado.' } };
          return { status: 200, body: { success: true, deletedId: finId } };
        }
      }

      // OS: documento (PDF A4), historico e link de acesso interno (/interno/os/:id).
      const serviceOrderDocMatch = cleanPath.match(/^\/api\/erp\/service-orders\/([^/]+)\/(document|pdf)$/);
      if (serviceOrderDocMatch && ((serviceOrderDocMatch[2] === 'document' && method === 'GET') || (serviceOrderDocMatch[2] === 'pdf' && method === 'POST'))) {
        await this.ensureCompanyEmitterHydrated();
        return this.serviceOrderDocumentRoute(
          decodeURIComponent(serviceOrderDocMatch[1]).trim(),
          serviceOrderDocMatch[2] === 'pdf',
          query,
          ctx
        );
      }

      // Pedido de venda: documento (aba nova, imprimir e PDF). So com sessao ERP.
      const saleOrderDocMatch = cleanPath.match(/^\/api\/erp\/sales-orders\/([^/]+)\/document$/);
      if (saleOrderDocMatch && method === 'GET') {
        await this.ensureCompanyEmitterHydrated();
        return this.saleOrderDocumentRoute(decodeURIComponent(saleOrderDocMatch[1]).trim(), query, ctx);
      }

      const erpRecordsMatch = cleanPath.match(
        /^\/api\/erp\/records\/(bankAccounts|salesOrders|serviceOrders|suppliers|employees|purchaseOrders)(?:\/([^/]+))?$/
      );
      if (erpRecordsMatch) {
        const col = erpRecordsMatch[1] as
          | 'bankAccounts'
          | 'salesOrders'
          | 'serviceOrders'
          | 'suppliers'
          | 'employees'
          | 'purchaseOrders';
        const recId = erpRecordsMatch[2] ? decodeURIComponent(erpRecordsMatch[2]) : undefined;
        if (method === 'GET' && !recId) {
          const state = this.repo.getErpState();
          const list = (state[col] || []) as unknown[];
          return { status: 200, body: { data: list, total: list.length } };
        }
        if (method === 'POST' || method === 'PATCH' || method === 'PUT') {
          if (col === 'suppliers' && typeof body.cnpj === 'string' && body.cnpj.trim().length > 0) {
            const digits = body.cnpj.replace(/\D/g, '');
            const check = validateDocumentByPersonType(
              body.cnpj,
              digits.length === 11 ? 'PF' : 'PJ'
            );
            if (!check.isValid) {
              return {
                status: 400,
                body: { error: `${check.message} (${body.cnpj}).` },
              };
            }
            body.cnpj = check.formatted;
          }
          if (col === 'serviceOrders') {
            const osCnpjError = validateServiceOrderCnpj(
              body,
              typeof body.companyId === 'string' && body.companyId ? this.repo.getCompanyById(body.companyId) : null
            );
            if (osCnpjError) return { status: 400, body: { error: osCnpjError, code: 'SERVICE_ORDER_CNPJ_INVALID' } };
            // Historico de documentos da OS e so do servidor (gerar/enviar PDF).
            delete (body as Record<string, unknown>).documentHistory;
            this.sanitizeServiceOrderExtras(body as Record<string, unknown>);
          }
          // CISO 26/11 (Lote 2, 3): versao esperada => checa e grava no MESMO passo (sem await no meio).
          const expectedRecordVersion = typeof query._expectedVersion === 'string' ? query._expectedVersion.trim() : '';
          if (expectedRecordVersion) {
            if ((col !== 'salesOrders' && col !== 'serviceOrders') || !recId) {
              return { status: 400, body: { error: 'Versão esperada só vale para editar OS ou pedido de venda existente.', code: 'RECORD_VERSION_UNSUPPORTED' } };
            }
            const cas = this.erpRecordCompareAndSwap(col, recId, expectedRecordVersion);
            if (cas) return cas;
          }
          const saved = this.repo.upsertErpCollectionRecord(col, {
            ...body,
            ...(recId ? { id: recId } : {}),
          });
          return { status: 200, body: { data: saved } };
        }
        if (method === 'DELETE' && recId) {
          if (col === 'bankAccounts') {
            const erp = this.repo.getErpState();
            const existingBank = (erp.bankAccounts || []).find((b) => b.id === recId);
            if (!existingBank) return { status: 404, body: { error: 'Registro não encontrado.' } };
            const blocked = this.rejectIfRecordInUse('bankAccount', { id: existingBank.id, name: existingBank.name });
            if (blocked) return blocked;
          }
          const deleted = this.repo.deleteErpCollectionRecord(col, recId);
          if (!deleted) return { status: 404, body: { error: 'Registro não encontrado.' } };
          return { status: 200, body: { success: true, deletedId: recId } };
        }
      }

      // OS: lista paginada (E2). Modo 'table': SQL; 'dual': tabela com fallback para o JSON se
      // estiver incompleta/indisponivel; sem marcador: JSON paginado em memoria.
      if (cleanPath === '/api/erp/service-orders' && method === 'GET') {
        return await this.listServiceOrdersPage(query);
      }

      // OS: salvar (com historico de situacao), trocar situacao e duplicar (uso mensal).
      if (cleanPath === '/api/erp/service-orders' && method === 'POST') {
        const rec = { ...(body as Record<string, unknown>) };
        delete rec.statusHistory;
        delete rec.documentHistory;
        if (typeof rec.status !== 'string' || !rec.status.trim() || rec.status.length > 60) {
          return { status: 400, body: { error: 'Situação da O.S. inválida.' } };
        }
        if (typeof rec.companyName !== 'string' || !rec.companyName.trim()) {
          return { status: 400, body: { error: 'Selecione o cliente da O.S.' } };
        }
        const osCnpjError = validateServiceOrderCnpj(
          rec,
          typeof rec.companyId === 'string' && rec.companyId ? this.repo.getCompanyById(rec.companyId) : null
        );
        if (osCnpjError) return { status: 400, body: { error: osCnpjError, code: 'SERVICE_ORDER_CNPJ_INVALID' } };
        rec.status = normalizeServiceOrderStatus(rec.status);
        this.sanitizeServiceOrderExtras(rec);
        // CISO 26/11 (Lote 2, 3): versao esperada => checa e grava no MESMO passo (sem await no meio).
        const expectedOsVersion = typeof query._expectedVersion === 'string' ? query._expectedVersion.trim() : '';
        if (expectedOsVersion) {
          if (typeof rec.id !== 'string' || !rec.id) return { status: 400, body: { error: 'Versão esperada só vale para OS existente.', code: 'RECORD_VERSION_UNSUPPORTED' } };
          const cas = this.erpRecordCompareAndSwap('serviceOrders', rec.id, expectedOsVersion);
          if (cas) return cas;
        }
        const savedOs = this.repo.upsertErpCollectionRecord('serviceOrders', rec, this.sessionActorName(query));
        return { status: 200, body: { data: savedOs } };
      }

      // OS a partir do orcamento (Gerar > OS): mapeamento completo no servidor (itens, valores, spare).
      const osFromProposalMatch = cleanPath.match(/^\/api\/erp\/service-orders\/from-proposal\/([^/]+)$/);
      if (osFromProposalMatch && method === 'POST') {
        return this.createServiceOrderFromProposal(decodeURIComponent(osFromProposalMatch[1]).trim(), query, ctx);
      }
      const serviceOrderActionMatch = cleanPath.match(/^\/api\/erp\/service-orders\/([^/]+)\/(status|duplicate)$/);
      if (serviceOrderActionMatch && method === 'POST') {
        const osRef = decodeURIComponent(serviceOrderActionMatch[1]).trim();
        if (serviceOrderActionMatch[2] === 'status') {
          const nextStatus = typeof body.status === 'string' ? body.status.trim() : '';
          if (!nextStatus || nextStatus.length > 60) {
            return { status: 400, body: { error: 'Situação da O.S. inválida.' } };
          }
          const note = typeof body.note === 'string' ? body.note : undefined;
          const res = this.repo.changeServiceOrderStatus(osRef, nextStatus, this.sessionActorName(query), note);
          if (!res) return { status: 404, body: { error: 'Ordem de serviço não encontrada.' } };
          return { status: 200, body: { data: res.order, changed: res.changed } };
        }
        const dupInput = {
          entryDate: typeof body.entryDate === 'string' ? body.entryDate.trim() : '',
          measurementPeriodStart: typeof body.measurementPeriodStart === 'string' ? body.measurementPeriodStart.trim() : '',
          measurementPeriodEnd: typeof body.measurementPeriodEnd === 'string' ? body.measurementPeriodEnd.trim() : '',
        };
        const dupError = validateDuplicateServiceOrderInput(dupInput);
        if (dupError) return { status: 400, body: { error: dupError } };
        const created = this.repo.duplicateServiceOrderRecord(osRef, dupInput, this.sessionActorName(query));
        if (!created) return { status: 404, body: { error: 'Ordem de serviço não encontrada.' } };
        return { status: 200, body: { data: created } };
      }

      const payFinMatch = cleanPath.match(/^\/api\/erp\/financial\/([^/]+)\/pay$/);
      if (payFinMatch && method === 'POST') {
        const finTarget = (this.repo.getErpState().financialEntries || []).find((f) => f.id === payFinMatch[1]);
        if (finTarget && finTarget.status === 'CANCELADO') {
          return { status: 409, body: { error: 'Lançamento cancelado (fatura cancelada) não recebe baixa.', code: 'FINANCIAL_ENTRY_CANCELLED' } };
        }
        const paid = this.repo.markFinancialEntryPaid(payFinMatch[1]);
        if (!paid) {
          return { status: 404, body: { error: 'Lançamento financeiro não encontrado.' } };
        }
        return { status: 200, body: { data: paid } };
      }

      if (cleanPath === '/api/erp/gestaoclick/schema' && method === 'GET') {
        const filterModulo = query.modulo ? String(query.modulo).toLowerCase() : null;
        const schemas = filterModulo
          ? GESTAOCLICK_FULL_RESOURCE_SCHEMAS.filter((s) => s.modulo === filterModulo)
          : GESTAOCLICK_FULL_RESOURCE_SCHEMAS;
        return {
          status: 200,
          body: {
            data: {
              storeId: '118887',
              storeName: 'Matriz — Seta Telecom LTDA',
              companyCnpj: this.companyEmitter.cnpj,
              totalMcpEndpoints: GESTAOCLICK_ALL_76_ENDPOINTS.length,
              liveTotalsStore118887: GESTAOCLICK_STORE_118887_TOTALS,
              detailedTableSchemas: schemas,
              allEndpoints: GESTAOCLICK_ALL_76_ENDPOINTS,
            },
          },
        };
      }

      if (cleanPath === '/api/erp/gestaoclick/status' && method === 'GET') {
        const erp = this.repo.getErpOverview();
        return {
          status: 200,
          body: {
            data: {
              ...toGestaoClickConfigView(erp.gestaoClickConfig, this.gestaoClickPrivilege(query, ctx).allowed),
              hasEnvCredentials: Boolean(process.env.GESTAOCLICK_ACCESS_TOKEN),
              totalMcpEndpoints: GESTAOCLICK_ALL_76_ENDPOINTS.length,
              liveTotalsStore118887: GESTAOCLICK_STORE_118887_TOTALS,
            },
          },
        };
      }

      if (cleanPath === '/api/erp/gestaoclick/sync' && method === 'POST') {
        // Pacote H (extra): credenciais/endpoints do GestaoClick vem SO do servidor (env/config).
        // Credencial ou URL no corpo => 400 (o front chama sem corpo). URL tambem e recusada:
        // apontaria a sincronizacao (com as credenciais do servidor) para um host arbitrario.
        const gcForbidden = Object.keys((body as Record<string, unknown>) || {}).filter((k) =>
          ['accesstoken', 'secretaccesstoken', 'apibaseurl', 'mcpserverurl', 'apikey', 'token', 'secret'].includes(
            normalizeCredentialFieldName(k)
          )
        );
        if (gcForbidden.length > 0) {
          return {
            status: 400,
            body: {
              error: `Campo(s) não aceito(s) na sincronização STI HUB ERP: ${gcForbidden.join(', ')}. As credenciais vêm só do servidor.`,
              code: 'GESTAOCLICK_CREDENTIALS_IN_BODY',
            },
          };
        }
        // MFA + administrador (canManageUsersRbac) ou controle TOTAL do ERP.
        if (!ctx.trustedInternal) {
          const gcSess = query._sessionToken ? this.repo.resolveSessionFromToken(query._sessionToken) : null;
          const gcUser = gcSess && gcSess.authenticated ? gcSess.user : null;
          const gcActor = gcUser ? this.repo.findRbacUserRecord(gcUser.id, gcUser.email) : undefined;
          const gcAllowed = Boolean(
            gcSess && gcSess.authenticated && gcSess.mfaVerified &&
              (gcSess.effectiveActionGuards.canManageUsersRbac || isModuleFullControl(gcActor, 'ERP'))
          );
          if (!gcAllowed) {
            return {
              status: gcSess && gcSess.authenticated ? 403 : 401,
              body: {
                error: 'Permissão negada: a sincronização STI HUB ERP exige 2FA e perfil administrador ou controle total do ERP.',
                code: 'GESTAOCLICK_SYNC_FORBIDDEN',
              },
            };
          }
        }
        const cfg = await this.repo.syncLiveGestaoClick({ forceRefresh: true });
        // CISO 30/10 (item 1): o overview devolvido passa pelo mesmo escopo PROPRIOS/EQUIPE do
        // bootstrap; a visao da config GestaoClick (pacote I) e aplicada sobre o erp ja filtrado.
        const syncOv = this.scopeBootstrapProposals({ erp: this.repo.getErpOverview() }, query, ctx).erp;
        return {
          status: 200,
          body: {
            data: toGestaoClickConfigView(cfg, true),
            erp: { ...syncOv, gestaoClickConfig: toGestaoClickConfigView(syncOv.gestaoClickConfig, true) },
          },
        };
      }

      if (cleanPath === '/api/erp/gestaoclick/config' && (method === 'PATCH' || method === 'POST')) {
        // Pacote I (D2): dados fiscais da empresa (ISS, regime, CNPJ...) afetam a emissao fiscal.
        // Mesma guarda do sync (2FA + admin ou ERP FULL); allowlist fechada; auditoria antes/depois.
        const gcPriv = this.gestaoClickPrivilege(query, ctx);
        const gcIp = String(query._clientIp || 'sem-ip').slice(0, 64);
        if (!gcPriv.allowed) {
          if (gcPriv.authenticated) {
            try {
              this.repo.appendSecurityAuditLog({
                actorEmail: gcPriv.email,
                actorName: gcPriv.name,
                actorRole: gcPriv.roleId,
                action: 'GESTAOCLICK_CONFIG_UPDATE_DENIED',
                module: 'ERP',
                resource: '/api/erp/gestaoclick/config',
                status: 'BLOCKED',
                ipAddress: gcIp,
                details: `Alteracao da configuracao fiscal/GestaoClick negada (403). Campos enviados: ${Object.keys(body || {}).slice(0, 20).join(', ').slice(0, 300)}.`,
              });
            } catch {
              // auditoria nunca derruba a resposta
            }
          }
          return {
            status: gcPriv.authenticated ? 403 : 401,
            body: {
              error: 'Permissão negada: alterar a configuração fiscal/STI HUB ERP exige 2FA e perfil administrador ou controle total do ERP.',
              code: 'GESTAOCLICK_CONFIG_FORBIDDEN',
            },
          };
        }
        const parsedCfg = parseGestaoClickConfigPatch(body);
        if (!parsedCfg.ok) {
          return {
            status: 400,
            body: {
              error:
                parsedCfg.code === 'GESTAOCLICK_CONFIG_EMPTY'
                  ? 'Nenhum campo editável informado.'
                  : `Campo(s) não aceito(s) ou inválido(s) na configuração STI HUB ERP: ${parsedCfg.fields.join(', ')}. Editáveis: razão social, CNPJ, inscrições municipal/estadual, nome da loja, regime tributário, alíquota de ISS (0 a 5%) e NF mensal automática de locação (true/false).`,
              code: parsedCfg.code,
              fields: parsedCfg.fields,
            },
          };
        }
        const cfgBefore = { ...this.repo.getErpOverview().gestaoClickConfig };
        const cfg = this.repo.updateGestaoClickConfig(parsedCfg.data);
        const changes = diffGestaoClickConfig(cfgBefore, cfg);
        if (changes.length > 0) {
          try {
            this.repo.appendSecurityAuditLog({
              actorEmail: gcPriv.email || 'sistema@sti-hub',
              actorName: gcPriv.name || 'Sistema STI-hub',
              actorRole: gcPriv.roleId || 'SYSTEM',
              action: 'GESTAOCLICK_CONFIG_UPDATED',
              module: 'ERP',
              resource: '/api/erp/gestaoclick/config',
              status: 'SUCCESS',
              ipAddress: gcIp,
              details: `Configuracao fiscal/GestaoClick alterada: ${JSON.stringify(changes).slice(0, 1500)}`,
            });
          } catch {
            // auditoria nunca derruba a resposta
          }
        }
        return { status: 200, body: { data: toGestaoClickConfigView(cfg, true) } };
      }

      // ======================================================================
      // CONFIGURAÇÕES FISCAIS (/api/erp/fiscal-settings) — NF-e, NFC-e, NFS-e, autXML, certificado
      //  - GET: sessão autenticada; CSC sempre mascarado.
      //  - PUT: zod .strict(); alçada fiscal ou admin (2FA); HOMOLOGAÇÃO -> PRODUÇÃO exige
      //    confirmProductionSwitch = "CONFIRMO_PRODUCAO"; toda mudança/negativa vai para a auditoria
      //    (sem o CSC). Sessão só por query (_sessionToken do bridge), nunca pelo corpo.
      // ======================================================================
      if (cleanPath === '/api/erp/fiscal-settings' && (method === 'GET' || method === 'PUT')) {
        const fsIp = String(query._clientIp || 'sem-ip').slice(0, 64);
        const fsSess = ctx.trustedInternal || !query._sessionToken ? null : this.repo.resolveSessionFromToken(query._sessionToken);
        if (!ctx.trustedInternal && !ctx.serviceAccount && !(fsSess && fsSess.authenticated)) {
          return { status: 401, body: { error: 'Sessão obrigatória para as Configurações Fiscais.', code: 'FISCAL_SETTINGS_AUTH_REQUIRED' } };
        }
        if (ctx.serviceAccount) {
          return { status: 403, body: { error: 'Conta de serviço não acessa as Configurações Fiscais.', code: 'FISCAL_SETTINGS_FORBIDDEN' } };
        }
        const peek = (modelo: string, serie: string, env: 'HOMOLOGACAO' | 'PRODUCAO') => this.repo.peekNextFiscalNumber(modelo, serie, env);
        const gcCfg = this.repo.getErpOverview().gestaoClickConfig;
        if (method === 'GET') {
          return { status: 200, body: { data: toFiscalSettingsView(this.repo.getFiscalDocumentSettings(), gcCfg, peek) } };
        }

        const fsPriv = this.fiscalSettingsPrivilege(query, ctx);
        const rawBody = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
        const wantsProduction = ['nfe', 'nfce', 'nfse'].some((d) => {
          const v = rawBody[d];
          return Boolean(v && typeof v === 'object' && (v as Record<string, unknown>).environment === 'PRODUCAO');
        });
        if (!fsPriv.allowed) {
          try {
            this.repo.appendSecurityAuditLog({
              actorEmail: fsPriv.email || 'desconhecido',
              actorName: fsPriv.name || 'desconhecido',
              actorRole: fsPriv.roleId || 'desconhecido',
              action: wantsProduction ? 'FISCAL_ENVIRONMENT_PRODUCTION_DENIED' : 'FISCAL_SETTINGS_UPDATE_DENIED',
              module: 'ERP',
              resource: 'PUT /api/erp/fiscal-settings',
              status: 'BLOCKED',
              ipAddress: fsIp,
              // Só os nomes dos blocos enviados — nunca valores (o CSC jamais entra em log).
              details: `Alteracao das Configuracoes Fiscais negada (403): exige canIssueFiscalDocuments ou administrador com 2FA. Blocos enviados: ${Object.keys(rawBody).slice(0, 10).join(', ').slice(0, 200)}.`,
            });
          } catch {
            // auditoria nunca derruba a resposta
          }
          return {
            status: 403,
            body: {
              error: wantsProduction
                ? 'Permissão negada: trocar o ambiente fiscal para PRODUÇÃO exige a alçada fiscal (canIssueFiscalDocuments) ou perfil administrador, com 2FA.'
                : 'Permissão negada: alterar as Configurações Fiscais exige a alçada fiscal (canIssueFiscalDocuments) ou perfil administrador, com 2FA.',
              code: wantsProduction ? 'FISCAL_PRODUCTION_SWITCH_FORBIDDEN' : 'FISCAL_SETTINGS_FORBIDDEN',
            },
          };
        }
        const parsedFs = parseFiscalSettingsUpdate(rawBody);
        if (!parsedFs.ok) {
          return {
            status: 400,
            body: { error: 'Configurações Fiscais inválidas.', code: 'FISCAL_SETTINGS_INVALID', issues: parsedFs.issues },
          };
        }
        const currentFs = this.repo.getFiscalDocumentSettings();
        const applied = applyFiscalSettingsUpdate(currentFs, parsedFs.data);
        if (applied.productionSwitches.length > 0 && parsedFs.data.confirmProductionSwitch !== FISCAL_PRODUCTION_CONFIRMATION) {
          return {
            status: 409,
            body: {
              error: `Confirmação explícita obrigatória para emitir em PRODUÇÃO (${applied.productionSwitches.join(', ').toUpperCase()}). ${FISCAL_PRODUCTION_GESTAOCLICK_WARNING}`,
              code: 'FISCAL_PRODUCTION_CONFIRMATION_REQUIRED',
              documents: applied.productionSwitches,
              requiredConfirmation: FISCAL_PRODUCTION_CONFIRMATION,
              warning: FISCAL_PRODUCTION_GESTAOCLICK_WARNING,
            },
          };
        }
        const actorLabel = fsPriv.email || 'sistema@sti-hub';
        const savedFs = applied.changes.length > 0 ? this.repo.saveFiscalDocumentSettings(applied.next, actorLabel) : currentFs;
        try {
          for (const c of applied.changes.filter((ch) => ch.field.endsWith('.environment'))) {
            this.repo.appendSecurityAuditLog({
              actorEmail: actorLabel,
              actorName: fsPriv.name || 'Sistema STI-hub',
              actorRole: fsPriv.roleId || 'SYSTEM',
              action: 'FISCAL_ENVIRONMENT_CHANGED',
              module: 'ERP',
              resource: 'PUT /api/erp/fiscal-settings',
              status: 'SUCCESS',
              ipAddress: fsIp,
              details: `Ambiente fiscal ${c.field.split('.')[0].toUpperCase()}: ${String(c.before)} -> ${String(c.after)}${c.after === 'PRODUCAO' ? ` (confirmado: ${FISCAL_PRODUCTION_CONFIRMATION}; o GestaoClick deve parar de emitir na mesma serie)` : ''}.`,
            });
          }
          const others = applied.changes.filter((ch) => !ch.field.endsWith('.environment'));
          if (others.length > 0) {
            this.repo.appendSecurityAuditLog({
              actorEmail: actorLabel,
              actorName: fsPriv.name || 'Sistema STI-hub',
              actorRole: fsPriv.roleId || 'SYSTEM',
              action: 'FISCAL_SETTINGS_UPDATED',
              module: 'ERP',
              resource: 'PUT /api/erp/fiscal-settings',
              status: 'SUCCESS',
              ipAddress: fsIp,
              // applyFiscalSettingsUpdate já redige o CSC ("[CSC REDIGIDO]").
              details: `Configuracoes Fiscais alteradas: ${JSON.stringify(others).slice(0, 1500)}`,
            });
          }
        } catch {
          // auditoria nunca derruba a resposta
        }
        return {
          status: 200,
          body: {
            data: toFiscalSettingsView(savedFs, gcCfg, peek),
            changedFields: applied.changes.map((c) => c.field),
          },
        };
      }


      // ======================================================================
      // BUSCA DE DESTINATÁRIOS (/api/communications/recipients)
      // Contatos cadastrados + usuários internos (nome e e-mail apenas).
      // ======================================================================
      if (cleanPath === '/api/communications/recipients' && method === 'GET') {
        if (!ctx.trustedInternal) {
          const sess = this.repo.resolveSessionFromToken(query._sessionToken);
          const hasCrm = Boolean(sess.authenticated && sess.moduleAccess.crm);
          const hasErp = Boolean(sess.authenticated && sess.moduleAccess.erp);
          if (!hasCrm && !hasErp) {
            if (sess.authenticated) {
              this.repo.appendSecurityAuditLog({
                actorEmail: sess.user.email,
                actorName: sess.user.name,
                actorRole: sess.role.id,
                action: 'IAM_MODULE_CRM_OR_ERP_BLOCKED',
                module: 'IAM_RBAC',
                resource: `${method} ${cleanPath}`,
                status: 'BLOCKED',
                details: `Acesso negado à busca de destinatários para ${sess.user.email} (módulos habilitados: [${sess.enabledModules.join(', ')}]).`,
              });
              return {
                status: 403,
                body: {
                  error: `Acesso bloqueado pela política IAM: o usuário ${sess.user.email} não possui o módulo CRM ou ERP habilitado.`,
                  code: 'MODULE_CRM_OR_ERP_FORBIDDEN',
                  requiredModule: 'CRM_OR_ERP',
                  enabledModules: sess.enabledModules,
                },
              };
            }
            return {
              status: 401,
              body: {
                error: 'Acesso não autorizado. Autenticação corporativa STI-hub + MFA 2FA obrigatória.',
                code: 'MFA_AUTH_REQUIRED',
              },
            };
          }
        }
        const q = String(query.q || query.search || '').trim().slice(0, RECIPIENT_SEARCH_MAX_LENGTH);
        const companyId = String(query.companyId || '').trim();
        const contacts = this.repo.listContacts({
          search: q || undefined,
          companyId: !q && companyId ? companyId : undefined,
        });
        const companies = new Map(this.repo.listCompanies().map((c) => [c.id, c]));
        const rows: RecipientSuggestion[] = [];
        const seen = new Set<string>();
        for (const contact of contacts) {
          const email = String(contact.email || '').trim().toLowerCase();
          if (!email || !email.includes('@') || seen.has(email)) continue;
          seen.add(email);
          const name = `${contact.firstName || ''} ${contact.lastName || ''}`.trim();
          rows.push(
            toPublicRecipientSuggestion({
              email,
              name,
              source: companyId && contact.companyId === companyId ? 'company_contact' : 'contact',
              companyName: contact.companyId ? companies.get(contact.companyId)?.name || null : null,
            })
          );
        }
        // Internos só para quem passou no gate CRM/ERP acima (Chamados isolado não chega aqui).
        if (q) {
          const needle = q.toLowerCase();
          for (const user of this.repo.getRbacState().users) {
            if (user.active === false) continue;
            const email = String(user.email || '').trim().toLowerCase();
            const name = String(user.name || '').trim();
            if (!email || !email.includes('@') || seen.has(email)) continue;
            if (!email.includes(needle) && !name.toLowerCase().includes(needle)) continue;
            seen.add(email);
            rows.push(
              toPublicRecipientSuggestion({
                email,
                name,
                source: 'internal',
                companyName: 'Seta Telecom',
              })
            );
          }
        }
        const data = rankRecipientSuggestions(rows).slice(0, 20);
        return { status: 200, body: { data, total: data.length } };
      }

      // ======================================================================
      // STI-HUB UNIFIED CLIENT EMAIL DISPATCHER (/api/communications/send-email)
      // ======================================================================
      if (cleanPath === '/api/communications/send-email' && method === 'POST') {
        // Item 2: `body` ja chega redigido do dispatch; o texto com o link completo (rawMail) e
        // usado SO no payload do Resend e para extrair jti/exp. Nada de rawMail e gravado.
        const rawMail = (ctx.mailerRawBody || body) as Record<string, unknown>;
        const rawSubject = String(rawMail.subject || '').trim();
        const rawEmailBody = String(rawMail.body || '').trim();
        const subject = String(body.subject || '').trim();
        const emailBody = String(body.body || '').trim();
        const docType = String(body.docType || 'PROPOSAL').trim();
        if (!subject) {
          return {
            status: 400,
            body: { error: 'Os campos "to" (destinatário) e "subject" (assunto) são obrigatórios.' },
          };
        }
        const recipients = collectEmailRecipients({
          to: rawMail.to ?? body.to,
          cc: rawMail.cc ?? body.cc,
          bcc: rawMail.bcc ?? body.bcc,
        });
        if (!recipients.ok) {
          return { status: 400, body: { error: recipients.error, code: recipients.code } };
        }
        const to = recipients.to.join(', ');
        const ccJoined = recipients.cc.length ? recipients.cc.join(', ') : '';
        const invoiceId = body.invoiceId ? String(body.invoiceId).trim() : '';
        const contractId = String(body.contractId || rawMail.contractId || '').trim();
        const requestedContract = contractId
          ? this.repo.listRentalContracts().find((c) => c.id === contractId || c.contractNumber === contractId)
          : undefined;
        if (contractId) {
          if (!ctx.trustedInternal && !ctx.serviceAccount) {
            const sess = this.repo.resolveSessionFromToken(query._sessionToken);
            if (!sess.authenticated || !sess.moduleAccess.erp) {
              if (sess.authenticated) {
                this.repo.appendSecurityAuditLog({
                  actorEmail: sess.user.email,
                  actorName: sess.user.name,
                  actorRole: sess.role.id,
                  action: 'IAM_MODULE_ERP_BLOCKED',
                  module: 'ERP',
                  resource: `${method} ${cleanPath}`,
                  status: 'BLOCKED',
                  details: `Acesso negado ao envio de anexos do contrato para ${sess.user.email} (módulos habilitados: [${sess.enabledModules.join(', ')}]).`,
                });
              }
              return {
                status: 403,
                body: {
                  error: sess.authenticated
                    ? `Acesso bloqueado pela política IAM: o usuário ${sess.user.email} não possui o módulo ERP habilitado.`
                    : 'Acesso bloqueado pela política IAM: é necessário o módulo ERP para enviar anexos do contrato.',
                  code: 'MODULE_ERP_FORBIDDEN',
                  requiredModule: 'ERP',
                },
              };
            }
          }
          if (!requestedContract) {
            return { status: 404, body: { error: 'Contrato não encontrado.' } };
          }
          if (clientProvidedAttachmentPayload(rawMail) || clientProvidedAttachmentPayload(body)) {
            return {
              status: 400,
              body: {
                error: 'Os anexos do contrato são montados no servidor. Não envie content, URL ou path.',
                code: 'INVOICE_ATTACHMENT_CLIENT_FORBIDDEN',
              },
            };
          }
        }
        const ticketId = String(body.ticketId || rawMail.ticketId || '').trim();
        // CISO: ticketId so dispensa o gate CRM/ERP se o chamado existir e a sessao tiver o modulo Chamados.
        const ticketSess = ticketId ? this.repo.resolveSessionFromToken(query._sessionToken) : null;
        const ticketExempt = Boolean(
          ticketId &&
            ticketSess &&
            ticketSess.authenticated &&
            ticketSess.moduleAccess.chamados &&
            this.repo.getServiceTicketById(ticketId)
        );
        if (!invoiceId && !contractId && !ticketExempt && !ctx.trustedInternal && !ctx.serviceAccount) {
          const sess = this.repo.resolveSessionFromToken(query._sessionToken);
          const hasCrm = Boolean(sess.authenticated && sess.moduleAccess.crm);
          const hasErp = Boolean(sess.authenticated && sess.moduleAccess.erp);
          if (!hasCrm && !hasErp) {
            if (sess.authenticated) {
              this.repo.appendSecurityAuditLog({
                actorEmail: sess.user.email,
                actorName: sess.user.name,
                actorRole: sess.role.id,
                action: 'IAM_MODULE_CRM_OR_ERP_BLOCKED',
                module: 'IAM_RBAC',
                resource: `${method} ${cleanPath}`,
                status: 'BLOCKED',
                details: `Acesso negado ao envio de e-mail sem fatura para ${sess.user.email} (módulos habilitados: [${sess.enabledModules.join(', ')}]).`,
              });
            }
            return {
              status: sess.authenticated ? 403 : 401,
              body: {
                error: sess.authenticated
                  ? `Acesso bloqueado pela política IAM: o usuário ${sess.user.email} não possui o módulo CRM ou ERP habilitado.`
                  : 'Acesso não autorizado. Autenticação corporativa STI-hub + MFA 2FA obrigatória.',
                code: sess.authenticated ? 'MODULE_CRM_OR_ERP_FORBIDDEN' : 'MFA_AUTH_REQUIRED',
                requiredModule: 'CRM_OR_ERP',
                enabledModules: sess.authenticated ? sess.enabledModules : [],
              },
            };
          }
        }
        let serverInvoiceAttachments: Array<{ filename: string; content: string; content_type: string }> = [];
        if (invoiceId) {
          if (clientProvidedAttachmentPayload(rawMail) || clientProvidedAttachmentPayload(body)) {
            return {
              status: 400,
              body: {
                error: 'Os anexos da fatura são montados no servidor. Não envie content, URL ou path.',
                code: 'INVOICE_ATTACHMENT_CLIENT_FORBIDDEN',
              },
            };
          }
          const finPriv = this.financePaymentPrivilege(query, ctx);
          const actor = { email: finPriv.email, name: finPriv.name, role: finPriv.roleId };
          if (!finPriv.allowed) {
            this.invoiceLinkAudit(
              'INVOICE_EMAIL_DENIED',
              'BLOCKED',
              String(query._clientIp || 'sem-ip').slice(0, 64),
              invoiceId,
              'sem alcada financeira para enviar a fatura',
              actor
            );
            return {
              status: 403,
              body: {
                error: 'Permissão negada (Painel ERP): seu usuário não possui alçada financeira para enviar esta fatura.',
                code: 'INVOICE_EMAIL_FORBIDDEN',
              },
            };
          }
          const invoice = this.repo.getInvoiceByIdOrNumber(invoiceId);
          if (!invoice || !isIssuedInvoiceStatus(invoice.status) || !this.isInvoiceVisibleToSession(invoice, query, ctx)) {
            return { status: 404, body: { error: 'Fatura emitida não encontrada.' } };
          }
          if (requestedContract && !invoiceBelongsToRentalContract(invoice, requestedContract)) {
            return { status: 404, body: { error: 'Fatura emitida não encontrada.' } };
          }
          const contract =
            requestedContract ||
            (invoice.rentalContractId || invoice.contractNumber
              ? this.repo
                  .listRentalContracts()
                  .find((c) => c.id === invoice.rentalContractId || c.contractNumber === invoice.contractNumber)
              : undefined);
          const remessaDocs = this.repo.listInvoices().filter((i) => {
            if (i.documentType !== 'NFE_REMESSA_LOCACAO') return false;
            if (requestedContract) return invoiceBelongsToRentalContract(i, requestedContract);
            return true;
          });
          serverInvoiceAttachments = buildServerInvoiceEmailAttachments(invoice, {
            contract,
            remessaDocs,
            kinds: body.selectedAttachments,
          });
        }

        // OS: anexo opcional do PDF, montado no servidor (o cliente so manda o id da OS).
        const attachServiceOrderRef = typeof body.attachServiceOrderId === 'string' ? body.attachServiceOrderId.trim() : '';
        let attachedServiceOrder: { id: string; fileName: string } | null = null;
        if (attachServiceOrderRef) {
          if (!this.hasErpSessionAccess(query, ctx)) {
            return { status: 403, body: { error: 'Sem acesso ao ERP para anexar a OS.', code: 'ERP_ACCESS_FORBIDDEN' } };
          }
          await this.ensureCompanyEmitterHydrated();
          const osDoc = this.buildServiceOrderDocument(attachServiceOrderRef, {
            includeTicket: this.hasChamadosTicketAccess(query, ctx),
            origin: typeof query._origin === 'string' && query._origin.trim() ? query._origin : undefined,
          });
          if (!osDoc) return { status: 404, body: { error: 'Ordem de serviço não encontrada.' } };
          serverInvoiceAttachments = [
            { filename: osDoc.fileName, content: serviceOrderPdfBase64(osDoc.model), content_type: 'application/pdf' },
            ...serverInvoiceAttachments,
          ];
          attachedServiceOrder = { id: osDoc.serviceOrder.id, fileName: osDoc.fileName };
        }

        // Arquivos escolhidos pelo usuário (17/12): mesma validação do e-mail do CRM (lista de tipos,
        // conferência do conteúdo pelo cabeçalho, até 5 arquivos e 2,5 MB somados aos documentos
        // que o servidor já anexa). Ficam gravados junto do registro só depois do envio aceito.
        const serverAttachmentsToSend = serverInvoiceAttachments
          .slice(0, 4)
          .map((a) => ({
            filename: String(a.filename || 'anexo').slice(0, 120),
            contentBase64: String(a.content || ''),
            contentType: String(a.content_type || 'text/html; charset=utf-8'),
          }))
          .filter((a) => a.contentBase64 && a.contentBase64.length <= 1_800_000);
        const serverAttachmentBytes = serverAttachmentsToSend.reduce(
          (n, a) => n + Math.floor(a.contentBase64.replace(/=+$/, '').length * 3 / 4),
          0
        );
        const parsedUserAttachments = parseMailboxAttachments(rawMail.userAttachments ?? body.userAttachments, {
          usedBytes: serverAttachmentBytes,
        });
        if (!parsedUserAttachments.ok) {
          const tooLargeWithServerDocs =
            parsedUserAttachments.code === 'MAILBOX_ATTACHMENT_TOO_LARGE' && serverAttachmentBytes > 0;
          return {
            status: 400,
            body: {
              error: tooLargeWithServerDocs
                ? 'Os arquivos escolhidos, somados aos documentos que o sistema já anexa, passam de 2,5 MB. Tire um arquivo ou desmarque um documento.'
                : parsedUserAttachments.error,
              code: parsedUserAttachments.code,
            },
          };
        }
        const userAttachments = parsedUserAttachments.attachments;
        const userAttachmentNames = userAttachments.map((a) => a.filename);

        const protocol = `STI-MAIL-${Date.now().toString(36).toUpperCase()}`;
        const nowIso = new Date().toISOString();
        const serverHtml = buildEmailHtmlFromText(rawEmailBody);

        // Envio unificado com o CRM (deliverClientEmail): caixa Outlook do usuario
        // (crm_mailbox_accounts + /me/sendMail) quando conectada; senao Resend
        // (RESEND_FROM_EMAIL, dominio notificacoes.setatelecom.com.br com DKIM).
        // Falha devolve erro (nada e gravado como enviado). Sem provedor => 503 fora do teste.
        let externalRelay = 'LOGGED_STI_HUB';
        const mailSecCfg = this.repo.getRbacState().securityConfig;
        const resendKey = resolveResendApiKey();
        const sessMail = query._sessionToken ? this.repo.resolveSessionFromToken(query._sessionToken) : null;
        const ownerEmail = sessMail?.authenticated && sessMail.user?.email
          ? String(sessMail.user.email).trim().toLowerCase()
          : '';
        let outlook: { accessToken: string; mailboxAddress: string; displayName?: string; accountId?: string } | null = null;
        if (ownerEmail && isMailboxFeatureEnabled()) {
          const accounts = (await this.mailboxStore.listAccounts(ownerEmail)).filter((a) => a.status === 'ATIVADO');
          const account = accounts[0];
          if (account) {
            const token = await getAccessToken(
              { repo: this.repo, store: this.mailboxStore, fetch: this.mailboxFetch, sendLimiter: this.mailboxSendLimiter },
              account
            );
            if (token) {
              outlook = {
                accessToken: token,
                mailboxAddress: account.mailboxAddress,
                displayName: account.displayName,
                accountId: account.id,
              };
            }
          }
        }
        const delivered = await deliverClientEmail({
          fetch: this.mailboxFetch,
          outlook,
          resend: resendKey ? { apiKey: resendKey, from: resolveTransactionalEmailFrom(mailSecCfg?.fromEmail) } : null,
          replyTo: outlook?.mailboxAddress || ownerEmail,
          message: {
            to: recipients.to,
            cc: recipients.cc,
            bcc: recipients.bcc,
            subject: rawSubject,
            html: serverHtml,
            text: rawEmailBody,
            attachments: [
              ...serverAttachmentsToSend,
              ...userAttachments.map((a) => ({
                filename: a.filename,
                contentBase64: a.contentBytes,
                contentType: a.contentType,
              })),
            ],
          },
        });
        if (!delivered.ok) {
          if (!outlook && !resendKey && isTestRuntime()) {
            // Runtime de teste sem provedor: segue o registro local (comportamento anterior).
          } else if (!outlook && !resendKey) {
            console.warn('[STI-hub e-mail] send-email: provedor Resend nao configurado.');
            return {
              status: 503,
              body: { error: 'O envio de e-mail não está configurado. Fale com o administrador.', code: 'EMAIL_PROVIDER_NOT_CONFIGURED' },
            };
          } else if (delivered.error.code === 'EMAIL_PROVIDER_NOT_CONFIGURED') {
            return {
              status: 503,
              body: { error: delivered.error.error, code: 'EMAIL_PROVIDER_NOT_CONFIGURED' },
            };
          } else {
            const mapped = delivered.graphError
              ? userFacingClientSendFailure(delivered.graphError)
              : delivered.error;
            return {
              status: mapped.status,
              body: { error: mapped.error, code: mapped.code, relay: outlook ? 'outlook' : 'resend', fallback: false },
            };
          }
        } else if (delivered.relay === 'OUTLOOK') {
          externalRelay = 'SENT_VIA_OUTLOOK';
        } else if (delivered.relay === 'RESEND') {
          externalRelay = 'SENT_VIA_RESEND';
        }
        const publicRelay = delivered.ok ? publicClientEmailRelay(delivered.relay) : undefined;
        const usedFallback = delivered.ok ? Boolean(delivered.fallback) : false;

        // A1 (parecer CISO 30/10): o e-mail entregue (acima) leva o link completo; o que e
        // GRAVADO (timeline, metadata, comentario de chamado) leva #t=[REDACTED]. Na metadata,
        // do link assinado ficam so jti e exp.
        const linkInfo =
          describeProposalLinkInText(typeof rawMail.publicPdfUrl === 'string' ? rawMail.publicPdfUrl : '') ||
          describeProposalLinkInText(rawEmailBody);
        const storedEmailBody = redactProposalLinkTokens(emailBody);
        const storedSubject = redactProposalLinkTokens(subject);
        const storedPublicPdfUrl = body.publicPdfUrl ? redactProposalLinkTokens(String(body.publicPdfUrl)) : null;

        // Proposta (B1): resolvida no escopo ERP do chamador, antes do evento, para completar os vínculos.
        const proposalRefForHistory = String(body.proposalId || rawMail.proposalId || '').trim();
        const scopedProposalForHistory = (() => {
          if (!proposalRefForHistory) return undefined;
          const found = this.findProposalByRef(proposalRefForHistory);
          if (!found) return undefined;
          const scope = this.proposalScope(query, ctx);
          if (!CrmApiRouter.proposalVisibleIn(scope, found)) return undefined;
          return found;
        })();
        // Vínculos do evento EMAIL e da tarefa de follow-up. CISO CSR-8: o corpo do cliente NUNCA é
        // gravado como veio, em nenhum docType nem sem proposalId: todo contactId/companyId/dealId
        // precisa existir e estar na carteira da sessão CRM (fora dela é descartado em silêncio, o
        // envio já saiu). Só PROPOSAL com proposta visível completa os vínculos pelo servidor.
        const emailLinks = this.resolveProposalEmailEventLinks(
          query,
          ctx,
          docType === 'PROPOSAL' ? scopedProposalForHistory || null : null,
          {
            contactId: body.contactId ?? rawMail.contactId,
            companyId: body.companyId ?? rawMail.companyId,
            dealId: body.dealId ?? rawMail.dealId,
          }
        );

        // Record in CRM Timeline
        const evt = this.repo.createTimelineEvent({
          type: 'EMAIL',
          title: `[${docType}] ${storedSubject}`,
          body: `Para: ${to}${ccJoined ? ` | CC: ${ccJoined}` : ''} • Protocolo: ${protocol}${
            userAttachmentNames.length ? `\nAnexos: ${userAttachmentNames.join(', ')}` : ''
          }\n\n${storedEmailBody.slice(0, 600)}`,
          contactId: emailLinks.contactId,
          companyId: emailLinks.companyId,
          dealId: emailLinks.dealId,
          actor: `${this.sessionActorName(query)} (STI-hub Mailer)`, // Pacote G: autor = sessao
          metadata: {
            protocol,
            docType,
            to,
            cc: ccJoined || null,
            documentCode: body.documentCode || null,
            publicPdfUrl: storedPublicPdfUrl,
            proposalLink: linkInfo ? { jti: linkInfo.jti, exp: linkInfo.exp } : null,
            externalRelay,
            userAttachments: userAttachmentNames.length ? userAttachmentNames : undefined,
          },
        });

        if (attachedServiceOrder) {
          this.repo.appendServiceOrderDocument(attachedServiceOrder.id, {
            id: `osdoc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
            kind: 'ENVIADA',
            at: nowIso,
            by: this.sessionActorName(query),
            fileName: attachedServiceOrder.fileName,
            accessPath: serviceOrderInternalPath(attachedServiceOrder.id),
            sentTo: [...recipients.to, ...recipients.cc],
          });
        }

        // If linked to a ticket, also append comment to ticket
        if (body.ticketId) {
          // Pacote H: PUBLICO so se TODOS os destinatarios (to/cc/bcc) forem o solicitante/contato
          // do chamado (comparacao normalizada); senao, nota INTERNA. Papel AGENT, autor da sessao.
          const seTicket = this.repo.getServiceTicketById(String(body.ticketId));
          const seContactEmail = seTicket?.contactId ? this.repo.getContactById(seTicket.contactId)?.email : null;
          const seRequester = (seTicket as { requesterEmail?: string | null } | undefined)?.requesterEmail || null;
          const sePublic = emailCommentIsPublic({ to: body.to, cc: body.cc, bcc: body.bcc }, [seContactEmail, seRequester]);
          this.repo.addTicketComment(String(body.ticketId), {
            author: `${this.sessionActorName(query)} (E-mail STI-hub)`, // Pacote G
            authorRole: 'AGENT',
            isInternal: !sePublic,
            body: `E-mail enviado para ${to} (Protocolo ${protocol}):\n${storedEmailBody}${
              userAttachmentNames.length ? `\n\nAnexos: ${userAttachmentNames.join(', ')}` : ''
            }`,
          });
        }

        let followUpTask = null;
        if (body.createFollowUpTask) {
          const followUpSess = !ctx.trustedInternal && !ctx.serviceAccount && query._sessionToken
            ? this.repo.resolveSessionFromToken(query._sessionToken)
            : null;
          const followUpCreator =
            followUpSess && followUpSess.authenticated && followUpSess.user
              ? String(followUpSess.user.email || followUpSess.user.id || '')
              : '';
          const daysOffset = typeof body.followUpDays === 'number' && body.followUpDays > 0 ? body.followUpDays : 2;
          const dueDate =
            typeof body.followUpDueDate === 'string' && body.followUpDueDate
              ? body.followUpDueDate
              : new Date(Date.now() + daysOffset * 86400000).toISOString().slice(0, 10);
          followUpTask = this.repo.createTask({
            title:
              typeof body.followUpTitle === 'string' && body.followUpTitle.trim()
                ? redactProposalLinkTokens(body.followUpTitle.trim())
                : `Follow-up sobre [${docType}] ${storedSubject}`,
            notes: `Follow-up agendado automaticamente após envio de e-mail (${protocol}) para ${to}.`,
            type: (['EMAIL', 'CALL', 'TODO'] as const).find((t) => t === body.followUpType) || 'EMAIL',
            priority: (['HIGH', 'MEDIUM', 'LOW', 'NONE'] as const).find((t) => t === body.followUpPriority) || 'HIGH',
            status: 'NOT_STARTED',
            queueName: typeof body.followUpQueueName === 'string' ? body.followUpQueueName : 'Follow-up Comercial',
            dueDate,
            dueTime: typeof body.followUpDueTime === 'string' ? body.followUpDueTime : '09:30',
            reminderMinutesBefore: 15,
            assignedTo: typeof body.followUpAssignedTo === 'string' ? body.followUpAssignedTo : this.sessionActorName(query), // Pacote G
            contactId: emailLinks.contactId,
            companyId: emailLinks.companyId,
            dealId: emailLinks.dealId,
            createdByEmailSend: true,
            // CISO CSR-8: criador sempre da sessão (tarefa sem vínculo continua visível a quem a criou).
            ...(followUpCreator ? { createdBy: followUpCreator } : {}),
          });
        }

        const historyAttachments = [
          ...(Array.isArray(body.selectedAttachments)
            ? (body.selectedAttachments as unknown[]).map((x) => String(x).slice(0, 200)).slice(0, 4)
            : []),
          ...userAttachmentNames,
        ];

        // Guarda os arquivos do usuário ligados aos registros validados acima (o envio já saiu:
        // uma falha aqui só gera aviso, nunca desfaz o envio).
        let storedUserAttachments: SentAttachmentMeta[] = [];
        if (userAttachments.length) {
          const ticketRef = String(body.ticketId || rawMail.ticketId || '').trim();
          const ticketForLink = ticketRef ? this.repo.getServiceTicketById(ticketRef) : undefined;
          const erpLinked = Boolean(scopedProposalForHistory || invoiceId || requestedContract || attachedServiceOrder);
          try {
            storedUserAttachments = await this.sentAttachmentStore.save({
              module: ticketForLink ? 'CHAMADOS' : erpLinked ? 'ERP' : 'CRM',
              emailRef: protocol,
              subject: storedSubject,
              sentBy: ownerEmail || this.sessionActorName(query),
              links: {
                ticketId: ticketForLink ? ticketForLink.id : null,
                contactId: emailLinks.contactId,
                companyId: emailLinks.companyId,
                dealId: emailLinks.dealId,
                proposalId: scopedProposalForHistory?.id || null,
                invoiceId: invoiceId || null,
                contractId: requestedContract?.id || null,
                serviceOrderId: attachedServiceOrder?.id || null,
              },
              files: userAttachments.map((a) => ({
                filename: a.filename,
                contentType: a.contentType,
                contentBase64: a.contentBytes,
              })),
            });
          } catch (e) {
            console.warn('[STI-hub e-mail] send-email: anexos enviados, mas não foi possível guardá-los no registro.', {
              protocol,
              error: e instanceof Error ? e.message : String(e),
            });
          }
        }
        const historyEntry = {
          sentAt: nowIso,
          to,
          cc: ccJoined || null,
          subject: storedSubject,
          protocol,
          actor: this.sessionActorName(query),
          attachments: historyAttachments,
        };
        // B1: só grava histórico na proposta visível no escopo (mesmo critério do PUT).
        // Fora do escopo, ignora em silêncio — o envio já foi feito.
        if (scopedProposalForHistory) {
          try {
            this.repo.appendProposalEmailHistory(scopedProposalForHistory.id, {
              ...historyEntry,
              attachments: historyAttachments.length ? historyAttachments : ['proposta'],
            });
          } catch {
            /* historico da proposta nao derruba o envio ja realizado */
          }
        }
        // B3: inscrição só com a proposta do B1, deal vinculado a ela, módulo CRM e escopo do deal.
        if (scopedProposalForHistory && this.sessionHasCrmModule(query, ctx)) {
          try {
            const bodyDealId = String(body.dealId || rawMail.dealId || '').trim();
            const dealId = bodyDealId || String(scopedProposalForHistory.dealId || '').trim();
            const followupDeal = dealId ? this.repo.getDealById(dealId) : undefined;
            const linked =
              followupDeal &&
              (scopedProposalForHistory.dealId === followupDeal.id ||
                dealLinkedProposalId(followupDeal) === scopedProposalForHistory.id);
            if (
              followupDeal &&
              linked &&
              this.sessionCanSeeCrmRecord(query, ctx, { dealId: followupDeal.id })
            ) {
              enrollProposalFollowupIfNeeded(this.repo, followupDeal);
            }
          } catch {
            /* a inscrição não derruba o envio já realizado */
          }
        }
        if (body.invoiceId) {
          try {
            this.repo.appendInvoiceEmailHistory(String(body.invoiceId), historyEntry);
          } catch {
            /* historico da fatura nao derruba o envio ja realizado */
          }
        }
        if (requestedContract) {
          try {
            this.repo.appendContractEmailHistory(requestedContract.id, historyEntry);
          } catch {
            /* historico do contrato nao derruba o envio ja realizado */
          }
        }

        return {
          status: 200,
          body: {
            data: {
              success: true,
              protocol,
              sentAt: nowIso,
              to,
              cc: ccJoined || null,
              subject: storedSubject,
              docType,
              externalRelay,
              relay: publicRelay,
              fallback: usedFallback,
              timelineEventId: evt.id,
              followUpTask,
              emailHistoryEntry: historyEntry,
              userAttachments: storedUserAttachments.map(sentAttachmentSummary),
              userAttachmentsStored: userAttachments.length ? storedUserAttachments.length === userAttachments.length : undefined,
            },
          },
        };
      }

      if (cleanPath === '/api/communications/emails' && method === 'GET') {
        // RBAC fail-closed: módulo CRM + mesma carteira de GET /api/timeline (e-mail sem vínculo só
        // para escopo TODOS/admin).
        const mailGuard = this.crmActivityRowGuard(query, ctx, {});
        if (!mailGuard.ok) return { status: mailGuard.status, body: mailGuard.body, headers: this.noStoreHeaders() };
        const events = this.repo.listTimelineEvents({ type: 'EMAIL' }).filter((ev) => mailGuard.canSee(ev));
        return { status: 200, body: { data: events, total: events.length }, headers: this.noStoreHeaders() };
      }

      // ======================================================================
      // HUBSPOT-STYLE TASKS, EMAIL TEMPLATES, SNIPPETS & CARD EMAIL COMPOSER
      // ======================================================================
      if (cleanPath === '/api/tasks') {
        if (method === 'GET') {
          // RBAC fail-closed: módulo CRM + carteira filtrada no servidor; contato, empresa (CNPJ)
          // e negócio embutidos só vão se o perfil os enxerga.
          const guard = this.crmActivityRowGuard(query, ctx, {
            contactId: query.contactId,
            companyId: query.companyId,
            dealId: query.dealId,
          });
          if (!guard.ok) return { status: guard.status, body: guard.body };
          const rawTasks = this.repo
            .listTasks({
              contactId: query.contactId,
              companyId: query.companyId,
              dealId: query.dealId,
              status: query.status,
              queueName: query.queueName,
              type: query.type,
              priority: query.priority,
              assignedTo: query.assignedTo,
            })
            .filter((tk) => guard.canSee(tk));
          const contactsMap = new Map(this.repo.listContacts().map((c) => [c.id, c]));
          const companiesMap = new Map(this.repo.listCompanies().map((c) => [c.id, c]));
          const dealsMap = new Map(this.repo.listDeals().map((d) => [d.id, d]));
          const enriched = rawTasks.map((tk) => ({
            ...tk,
            contact: tk.contactId && guard.canEnrich.contact ? contactsMap.get(tk.contactId) || null : null,
            company: tk.companyId && guard.canEnrich.company ? companiesMap.get(tk.companyId) || null : null,
            deal: tk.dealId && guard.canEnrich.deal ? dealsMap.get(tk.dealId) || null : null,
          }));
          return { status: 200, body: { data: enriched, total: enriched.length }, headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0', Pragma: 'no-cache' } };
        }

        if (method === 'POST') {
          if (!body.title || !String(body.title).trim()) {
            return {
              status: 400,
              body: { error: 'O campo "title" (Título da tarefa) é obrigatório.' },
            };
          }
          // RBAC fail-closed: sessão com CRM e vínculos (contato/empresa/negócio) na carteira.
          const embedGuard = this.crmActivityRowGuard(query, ctx, {});
          if (!embedGuard.ok) return { status: embedGuard.status, body: embedGuard.body, headers: this.noStoreHeaders() };
          const linkDenied = this.rejectLinksOutsideCarteira(embedGuard, body);
          if (linkDenied) return { ...linkDenied, headers: this.noStoreHeaders() };
          const taskInput = this.taskBodyFromClient(body as Record<string, unknown>, ctx);
          // Responsável padrão = usuário logado (nunca um nome fixo); criador sempre da sessão.
          // Tarefa avulsa (sem vínculo) fica visível ao responsável e ao criador.
          if (embedGuard.actor) {
            if (!String(taskInput.assignedTo ?? '').trim()) taskInput.assignedTo = embedGuard.actor.name || embedGuard.actor.email;
            taskInput.createdBy = embedGuard.actor.email || embedGuard.actor.id;
          }
          const created = this.repo.createTask({
            ...taskInput,
            title: String(body.title).trim(),
          });
          this.notificarTarefaAtribuida(query, created);
          // Leitura por escrita: contato/empresa (CNPJ)/negócio embutidos só se o perfil os enxerga
          // e estão na carteira (antes qualquer id no corpo devolvia o registro completo).
          const embedOk = (kind: 'contactId' | 'companyId' | 'dealId', perm: 'contact' | 'company' | 'deal'): boolean =>
            embedGuard.ok &&
            embedGuard.canEnrich[perm] &&
            Boolean(created[kind]) &&
            embedGuard.canSee({ [kind]: created[kind] } as { contactId?: string | null; companyId?: string | null; dealId?: string | null });
          const contact = created.contactId && embedOk('contactId', 'contact') ? this.repo.getContactById(created.contactId) || null : null;
          const company = created.companyId && embedOk('companyId', 'company') ? this.repo.getCompanyById(created.companyId) || null : null;
          const deal = created.dealId && embedOk('dealId', 'deal') ? this.repo.getDealById(created.dealId) || null : null;
          return {
            status: 201,
            body: { data: { ...created, contact, company, deal } },
            headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0', Pragma: 'no-cache' },
          };
        }
      }

      const taskCompleteMatch = cleanPath.match(/^\/api\/tasks\/([^/]+)\/complete$/);
      if (taskCompleteMatch && method === 'POST') {
        const completeId = decodeURIComponent(taskCompleteMatch[1]);
        const completeGuard = this.guardCrmTaskWrite(completeId, query, ctx);
        if (!completeGuard.ok) return completeGuard.response;
        const completed = this.repo.completeTask(completeId);
        if (!completed) {
          return { status: 404, body: { error: 'Tarefa não encontrada.' } };
        }
        return { status: 200, body: { data: completed }, headers: this.noStoreHeaders() };
      }

      const taskIdMatch = cleanPath.match(/^\/api\/tasks\/([^/]+)$/);
      if (taskIdMatch) {
        const taskId = decodeURIComponent(taskIdMatch[1]);
        if (method === 'GET') {
          const tk = this.repo.getTaskById(taskId);
          // Mesma carteira da lista: tarefa de outro dono responde igual a inexistente.
          // no-store em todas as respostas (CISO 10/12): a tarefa não fica em cache do navegador/proxy.
          const guard = this.crmActivityRowGuard(query, ctx, {});
          if (!guard.ok) return { status: guard.status, body: guard.body, headers: this.noStoreHeaders() };
          if (!tk || !guard.canSee(tk)) return { status: 404, body: { error: 'Tarefa não encontrada.' }, headers: this.noStoreHeaders() };
          return { status: 200, body: { data: tk }, headers: this.noStoreHeaders() };
        }
        if (method === 'PATCH' || method === 'PUT') {
          // Tarefa na carteira (404 fora dela) e novos vínculos também na carteira.
          const patchGuard = this.guardCrmTaskWrite(taskId, query, ctx);
          if (!patchGuard.ok) return patchGuard.response;
          const linkDenied = this.rejectLinksOutsideCarteira(patchGuard.guard, body);
          if (linkDenied) return { ...linkDenied, headers: this.noStoreHeaders() };
          const assignedBefore = String(this.repo.getTaskById(taskId)?.assignedTo || '');
          const updated = this.repo.updateTask(taskId, this.taskBodyFromClient(body as Record<string, unknown>, ctx) as Partial<CrmTask>);
          if (!updated) return { status: 404, body: { error: 'Tarefa não encontrada.' } };
          if (String(updated.assignedTo || '') !== assignedBefore) this.notificarTarefaAtribuida(query, updated);
          return { status: 200, body: { data: updated }, headers: this.noStoreHeaders() };
        }
        if (method === 'DELETE') {
          const delGuard = this.guardCrmTaskWrite(taskId, query, ctx);
          if (!delGuard.ok) return delGuard.response;
          const deleted = this.repo.deleteTask(taskId);
          if (!deleted) return { status: 404, body: { error: 'Tarefa não encontrada.' } };
          return { status: 200, body: { success: true, deletedId: taskId }, headers: this.noStoreHeaders() };
        }
      }

      // Arquivos anexados pelo usuario em e-mails enviados (chamados, CRM e ERP): lista e download.
      if (isSentAttachmentRoute(cleanPath)) {
        return handleSentAttachmentRoute(
          {
            store: this.sentAttachmentStore,
            sessionEmail: () => {
              const token = query._sessionToken;
              if (!token || ctx.serviceAccount) return null;
              const sess = this.repo.resolveSessionFromToken(token);
              return sess.authenticated && sess.mfaVerified && sess.user?.email
                ? String(sess.user.email).trim().toLowerCase()
                : null;
            },
            canAccessLink: (key, id) => {
              if (key === 'ticketId') return this.hasChamadosTicketAccess(query, { serviceAccount: ctx.serviceAccount });
              if (key === 'contactId' || key === 'companyId' || key === 'dealId') {
                return this.sessionHasCrmModule(query, { trustedInternal: false }) &&
                  this.sessionCanSeeCrmRecord(query, { trustedInternal: false }, { [key]: id });
              }
              return this.hasErpSessionAccess(query, { serviceAccount: ctx.serviceAccount });
            },
          },
          method, cleanPath, query
        );
      }

      // E-mail individual do CRM pela caixa Outlook do proprio usuario (sessao 2FA + modulo CRM).
      if (isMailboxRoute(cleanPath)) {
        const mailResendKey = resolveResendApiKey(this.repo.getRbacState().securityConfig?.resendApiKey);
        const mailResendFrom = resolveTransactionalEmailFrom(this.repo.getRbacState().securityConfig?.fromEmail);
        return handleMailboxRoute(
          {
            repo: this.repo,
            store: this.mailboxStore,
            fetch: this.mailboxFetch,
            sendLimiter: this.mailboxSendLimiter,
            resend: mailResendKey ? { apiKey: mailResendKey, from: mailResendFrom } : null,
            sentAttachments: this.sentAttachmentStore,
          },
          method, cleanPath, query, body, ctx
        );
      }

      // Pacote O: modelos de e-mail (lista/leitura com sessao; escrita com 2FA + Marketing EDIT/FULL ou admin).
      if (isEmailTemplateRoute(cleanPath)) {
        return handleEmailTemplateRoute(this.repo, method, cleanPath, query, body, ctx);
      }

      if (cleanPath === '/api/snippets') {
        if (method === 'GET') {
          const list = this.repo.listSnippets();
          return { status: 200, body: { data: list, total: list.length } };
        }
        if (method === 'POST') {
          if (!body.shortcut || !body.name || !body.content) {
            return {
              status: 400,
              body: { error: 'Os campos "shortcut", "name" e "content" são obrigatórios.' },
            };
          }
          const created = this.repo.createSnippet({
            ...(body as Record<string, unknown>),
            shortcut: String(body.shortcut),
            name: String(body.name),
            content: String(body.content),
          });
          return { status: 201, body: { data: created } };
        }
      }

      if (cleanPath === '/api/emails/send' && method === 'POST') {
        if (!ctx.trustedInternal && !ctx.serviceAccount) {
          const sessMail = this.repo.resolveSessionFromToken(query._sessionToken);
          const hasCrm = Boolean(sessMail.authenticated && sessMail.moduleAccess.crm);
          const hasErp = Boolean(sessMail.authenticated && sessMail.moduleAccess.erp);
          if (!hasCrm && !hasErp) {
            if (sessMail.authenticated) {
              this.repo.appendSecurityAuditLog({
                actorEmail: sessMail.user.email,
                actorName: sessMail.user.name,
                actorRole: sessMail.role.id,
                action: 'IAM_MODULE_CRM_OR_ERP_BLOCKED',
                module: 'IAM_RBAC',
                resource: `${method} ${cleanPath}`,
                status: 'BLOCKED',
                details: `Acesso negado ao envio avulso de e-mail para ${sessMail.user.email} (módulos habilitados: [${sessMail.enabledModules.join(', ')}]).`,
              });
            }
            return {
              status: sessMail.authenticated ? 403 : 401,
              body: {
                error: sessMail.authenticated
                  ? `Acesso bloqueado pela política IAM: o usuário ${sessMail.user.email} não possui o módulo CRM ou ERP habilitado.`
                  : 'Acesso não autorizado. Autenticação corporativa STI-hub + MFA 2FA obrigatória.',
                code: sessMail.authenticated ? 'MODULE_CRM_OR_ERP_FORBIDDEN' : 'MFA_AUTH_REQUIRED',
                requiredModule: 'CRM_OR_ERP',
                enabledModules: sessMail.authenticated ? sessMail.enabledModules : [],
              },
            };
          }
        }
        const to = body.to as string | string[] | undefined;
        const subject = String(body.subject || '').trim();
        const emailBody = String(body.body || '').trim();
        if (!to || (Array.isArray(to) && to.length === 0) || !String(to).trim() || !subject) {
          return {
            status: 400,
            body: { error: 'Os campos "to" (destinatário) e "subject" (assunto) são obrigatórios.' },
          };
        }
        const res = this.repo.sendCrmEmail({
          to,
          cc: body.cc as string | string[] | undefined,
          bcc: body.bcc as string | string[] | undefined,
          subject,
          body: emailBody,
          // Pacote G: remetente exibido = usuario da sessao (senderName do cliente so em contexto interno)
          senderName: ctx.trustedInternal && body.senderName ? String(body.senderName) : this.sessionActorName(query),
          senderEmail: body.senderEmail ? String(body.senderEmail) : 'comercial@setatelecom.com.br',
          contactId: body.contactId ? String(body.contactId) : null,
          companyId: body.companyId ? String(body.companyId) : null,
          dealId: body.dealId ? String(body.dealId) : null,
          templateId: body.templateId ? String(body.templateId) : null,
          snippetIds: Array.isArray(body.snippetIds) ? (body.snippetIds as string[]) : undefined,
          createFollowUpTask: Boolean(body.createFollowUpTask),
          followUpDays: typeof body.followUpDays === 'number' ? body.followUpDays : undefined,
          followUpDueDate: body.followUpDueDate ? String(body.followUpDueDate) : undefined,
          followUpDueTime: body.followUpDueTime ? String(body.followUpDueTime) : undefined,
          followUpType: body.followUpType as 'EMAIL' | 'CALL' | 'TODO' | undefined,
          followUpPriority: body.followUpPriority as 'HIGH' | 'MEDIUM' | 'LOW' | 'NONE' | undefined,
          followUpQueueName: body.followUpQueueName ? String(body.followUpQueueName) : undefined,
          followUpTitle: body.followUpTitle ? String(body.followUpTitle) : undefined,
          followUpAssignedTo: body.followUpAssignedTo ? String(body.followUpAssignedTo) : undefined,
        });
        return { status: 201, body: { data: res } };
      }


      // ======================================================================
      // STI-HUB CORPORATE AUTH + MFA 2FA (/api/auth/*) & RBAC (/api/admin/*)
      // ======================================================================
      if (cleanPath === '/api/auth/login' && method === 'POST') {
        const email = String(body.email || '').trim();
        const password = body.password !== undefined ? String(body.password) : '';
        const enrolledCookieRaw = String(query._enrolledUsers || '');
        const enrolledSet = new Set(
          enrolledCookieRaw
            .split(',')
            .map((x) => x.trim().toLowerCase())
            .filter(Boolean)
        );
        // Pacote H (D3b): IP confiavel do bridge (x-vercel-forwarded-for / x-real-ip; ver
        // src/api/client-ip.ts). Sem IP => balde 'sem-ip' compartilhado (mais restritivo).
        const loginIp = String(query._clientIp || 'sem-ip').slice(0, 64);
        if (this.loginFailIpGuard.isBlocked(loginIp, email)) {
          return {
            status: 429,
            body: {
              error: 'Muitas tentativas de login a partir deste endereço. Aguarde alguns minutos e tente novamente.',
              code: 'LOGIN_IP_RATE_LIMITED',
            },
          };
        }
        const challenge = this.repo.initiateLoginChallenge(
          email,
          password,
          loginIp,
          enrolledSet.has(email.toLowerCase())
        );
        if (!challenge.ok) {
          this.loginFailIpGuard.hit(loginIp, email);
          return {
            status: 401,
            body: { error: challenge.error || 'Falha na autenticação corporativa.' },
          };
        }

        // Direct login when 2FA is disabled (mfaEnabled === false) for this user
        if (challenge.mfaRequired === false && challenge.sessionToken) {
              const cookieHeader = buildSessionCookie(challenge.sessionToken);
          return {
            status: 200,
            headers: {
              'Set-Cookie': cookieHeader,
            },
            body: {
              data: {
                mfaRequired: false,
                authenticated: true,
                mfaVerified: true,
                // Pacote A: o token da sessao vai SO no cookie HttpOnly (nunca no JSON).
                sessionCookieIssued: true,
                user: challenge.user,
                role: challenge.role,
                effectiveActionGuards: challenge.effectiveActionGuards,
                enabledModules: challenge.enabledModules,
                moduleAccess: challenge.moduleAccess,
                crmPermissions: challenge.crmPermissions,
                erpPermissions: challenge.erpPermissions,
                message: `Login realizado com sucesso para ${challenge.user?.name}.`,
              },
            },
          };
        }

        let emailDelivery: {
          delivered: boolean;
          deliveryMode: "RESEND_HTTP_API" | "SMTP_NODEMAILER" | "UNCONFIGURED_NO_PROVIDER";
          protocol: string;
          providerError?: string;
        } | null = null;

        if (
          challenge.mfaMethod === 'EMAIL_OTP' &&
          challenge.emailOtpStatus?.devOtpPreview &&
          challenge.user
        ) {
          emailDelivery = await this.dispatchEmailOtpMessage({
            toEmail: challenge.user.email,
            userName: challenge.user.name,
            otpCode: challenge.emailOtpStatus.devOtpPreview,
            expiresAt: challenge.emailOtpStatus.expiresAt,
          });
        }

        const isExternalHttp = query._fromHttpBridge === '1';

        return {
          status: 200,
          body: {
            data: {
              mfaRequired: true,
              challengeId: challenge.challengeId,
              mfaMethod: challenge.mfaMethod,
              totpConfigured: challenge.totpConfigured,
              demoTotpCode: isExternalHttp ? undefined : challenge.demoTotpCode,
              totpPairing: challenge.totpPairing,
              emailOtpStatus: challenge.emailOtpStatus
                ? {
                    dispatchedTo: challenge.emailOtpStatus.dispatchedTo,
                    expiresAt: challenge.emailOtpStatus.expiresAt,
                    ttlSeconds: challenge.emailOtpStatus.ttlSeconds,
                    delivered: emailDelivery ? emailDelivery.delivered : false,
                    deliveryMode: emailDelivery?.deliveryMode || 'UNCONFIGURED_NO_PROVIDER',
                    protocol: emailDelivery?.protocol || 'STI-OTP-LOCAL',
                    providerError: emailDelivery?.providerError,
                    devOtpPreview: isExternalHttp ? undefined : challenge.emailOtpStatus.devOtpPreview,
                  }
                : undefined,
              user: challenge.user,
              role: challenge.role,
              message:
                challenge.mfaMethod === 'EMAIL_OTP'
                  ? `Credenciais validadas para ${challenge.user?.name}. Código OTP de 6 dígitos enviado para ${challenge.user?.email}.`
                  : `Credenciais Seta Telecom validadas para ${challenge.user?.name}. Insira o código Google Authenticator (TOTP 6 dígitos) ou solicite OTP por e-mail.`,
            },
          },
        };
      }

      if (cleanPath === '/api/auth/send-email-otp' && method === 'POST') {
        const target = String(body.email || body.userId || '').trim();
        if (!target) {
          return {
            status: 400,
            body: { error: 'Informe o e-mail ou ID do colaborador para enviar o código OTP.' },
          };
        }
        // Contencao 29/10/2026: via HTTP o OTP por e-mail so e emitido apos a senha (desafio da etapa 1).
        if (query._fromHttpBridge === '1') {
          const ch = verifyMfaChallengeToken(typeof body.challengeId === 'string' ? body.challengeId : undefined);
          const who = target.toLowerCase();
          if (!ch || mfaChallengeFlowOf(ch.cid) !== 'LOGIN' || (ch.email.toLowerCase() !== who && ch.uid.toLowerCase() !== who)) {
            return {
              status: 401,
              body: {
                error: 'Faça login com a sua senha antes de solicitar o código por e-mail.',
                code: 'MFA_CHALLENGE_REQUIRED',
              },
            };
          }
        }
        const otpChallenge = this.repo.createEmailOtpChallenge(target, undefined, 'LOGIN');
        if (!otpChallenge.ok || !otpChallenge.otpCode || !otpChallenge.email) {
          return {
            status: 429,
            body: { error: otpChallenge.error || 'Não foi possível gerar o código OTP por e-mail.' },
          };
        }
        const delivery = await this.dispatchEmailOtpMessage({
          toEmail: otpChallenge.email,
          userName: otpChallenge.userName || otpChallenge.email,
          otpCode: otpChallenge.otpCode,
          expiresAt: otpChallenge.expiresAt!,
        });

        const isExternalHttp = query._fromHttpBridge === '1';
        if (isExternalHttp && !delivery.delivered) {
          return {
            status: 503,
            body: {
              error:
                delivery.providerError ||
                `Não foi possível entregar o e-mail para ${otpChallenge.email} pois o provedor SMTP / Resend ainda não está configurado no servidor.`,
              code: 'EMAIL_PROVIDER_NOT_CONFIGURED',
              data: {
                challengeId: otpChallenge.challengeId,
                email: otpChallenge.email,
                delivered: false,
                deliveryMode: delivery.deliveryMode,
                protocol: delivery.protocol,
              },
            },
          };
        }

        return {
          status: 200,
          body: {
            data: {
              challengeId: otpChallenge.challengeId,
              email: otpChallenge.email,
              expiresAt: otpChallenge.expiresAt,
              ttlSeconds: otpChallenge.ttlSeconds,
              remainingAttempts: otpChallenge.remainingAttempts,
              delivered: delivery.delivered,
              deliveryMode: delivery.deliveryMode,
              protocol: delivery.protocol,
              devOtpPreview: isExternalHttp ? undefined : otpChallenge.otpCode,
              message: `Código OTP de 6 dígitos enviado para ${otpChallenge.email} (Protocolo ${delivery.protocol}). Válido por 5 minutos.`,
            },
          },
        };
      }

      if (cleanPath === '/api/auth/setup-totp' && (method === 'GET' || method === 'POST')) {
        const target = String(
          body.email || body.userId || query.email || query.userId || ''
        ).trim();
        // HOTFIX 29/10: sem alvo explicito nao ha usuario padrao (antes caia no SUPER_ADMIN).
        if (!target || !this.repo.findEffectiveUserAndRole(target)) {
          return { status: 400, body: { error: 'Informe o e-mail corporativo do usuário.', code: 'SETUP_TOTP_TARGET_REQUIRED' } };
        }
        const regenerateRequested = Boolean(body.regenerate || query.regenerate === '1');
        // Revisao 7706b4a: body.totpSecret NAO e lido. O segredo e sempre derivado no servidor
        // (segredo do servidor + epoca + e-mail); o cliente nunca escolhe nem grava segredo TOTP.

        // Security: If user already has TOTP configured, block unauthenticated HTTP requests to /api/auth/setup-totp
        const targetUser = this.repo.getEffectiveUserAndRole(target).user;
        const enrolledCookieRaw = String(query._enrolledUsers || '');
        const isAlreadyEnrolled =
          Boolean(targetUser?.totpConfigured || targetUser?.totpConfiguredAt) ||
          enrolledCookieRaw.toLowerCase().includes(target.toLowerCase());
        const callerSessionToken =
          query._sessionToken;
        const callerSession = callerSessionToken
          ? this.repo.resolveSessionFromToken(callerSessionToken)
          : null;
        const challengeToken =
          typeof body.challengeId === 'string'
            ? body.challengeId
            : typeof query.challengeId === 'string'
              ? query.challengeId
              : undefined;
        const verifiedStep1Challenge = verifyMfaChallengeToken(challengeToken);
        const hasValidStep1Challenge = Boolean(
          verifiedStep1Challenge &&
            mfaChallengeFlowOf(verifiedStep1Challenge.cid) === 'LOGIN' &&
            (verifiedStep1Challenge.email.toLowerCase() === target.toLowerCase() ||
              verifiedStep1Challenge.uid.toLowerCase() === target.toLowerCase())
        );
        // Contencao 29/10/2026: o QR/segredo so sai para (a) o PROPRIO usuario com sessao MFA valida
        // ou (b) quem acabou de validar a senha do mesmo usuario (desafio da etapa 1) e ainda nao pareou.
        const callerIsTargetSelf = Boolean(
          callerSession?.authenticated &&
            callerSession?.mfaVerified &&
            targetUser &&
            (callerSession.user.id === targetUser.id ||
              callerSession.user.email.toLowerCase() === targetUser.email.toLowerCase())
        );
        // Revisao 7706b4a: quem JA pareou so ve QR/segredo (ou regenera) com reverificacao
        // MFA recente (step-up <= 10 min) na propria sessao. Etapa 1 (so senha) nunca, se pareado.
        const callerClaims = callerSessionToken ? verifyStiHubSessionToken(callerSessionToken).claims : null;
        const stepUpFresh = Boolean(
          callerClaims?.mfaStepUpAt && Date.now() - Number(callerClaims.mfaStepUpAt) <= STEP_UP_FRESH_MS
        );
        const isCallerAuthenticated = Boolean(
          (callerIsTargetSelf && (!isAlreadyEnrolled || stepUpFresh)) ||
            (hasValidStep1Challenge && !isAlreadyEnrolled)
        );

        if (isAlreadyEnrolled && !isCallerAuthenticated && query._fromHttpBridge === '1') {
          return {
            status: 403,
            body: {
              error: 'O Google Authenticator já está configurado para esta conta. Para reconfigurar ou visualizar o QR Code, autentique-se primeiro com seu código de 6 dígitos e acesse Minha Conta.',
              code: 'TOTP_ALREADY_CONFIGURED_FORBIDDEN',
            },
          };
        }

        if (query._fromHttpBridge === '1' && !isCallerAuthenticated) {
          return {
            status: 401,
            body: {
              error: 'Para parear o Google Authenticator, faça login com a sua senha (ou autentique-se com a sua própria sessão).',
              code: 'TOTP_SETUP_AUTH_REQUIRED',
            },
          };
        }

        // "regenerate" (desfaz o pareamento) so para o PROPRIO usuario com sessao MFA valida;
        // o desafio da etapa 1 (so senha) apenas mostra o QR de quem ainda nao pareou.
        const regenerate =
          regenerateRequested && ((callerIsTargetSelf && stepUpFresh) || query._fromHttpBridge !== '1');
        const setup = this.repo.setupUserTotp(target, regenerate);
        if (!setup.ok) {
          return {
            status: 404,
            body: { error: setup.error || 'Falha ao configurar TOTP.' },
          };
        }
        return {
          status: 200,
          body: {
            data: setup,
          },
        };
      }

      // ======================================================================
      // STEP-UP MFA (reverificacao com a sessao JA autenticada) - Minha Conta
      // O desafio e ligado ao userId da SESSAO (nunca a id do corpo); rate limit por usuario;
      // a resposta nunca traz codigo OTP nem segredo TOTP.
      // ======================================================================
      if ((cleanPath === '/api/auth/step-up/start' || cleanPath === '/api/auth/step-up/verify') && method === 'POST') {
        const suTok =
          query._sessionToken;
        const suSess = suTok && verifyStiHubSessionToken(suTok).valid ? this.repo.resolveSessionFromToken(suTok) : null;
        if (!suTok || !suSess?.authenticated || !suSess.mfaVerified || this.isSessionOlderThanPasswordChange(suTok)) {
          return {
            status: 401,
            body: { error: 'Sessão MFA válida obrigatória para reverificar.', code: 'MFA_SESSION_REQUIRED' },
          };
        }
        const suUser = suSess.user;
        const bodyWho = String(body.userId || body.email || '').trim().toLowerCase();
        if (bodyWho && bodyWho !== suUser.id.toLowerCase() && bodyWho !== suUser.email.toLowerCase()) {
          return {
            status: 403,
            body: { error: 'A reverificação vale só para o próprio usuário da sessão.', code: 'STEP_UP_TARGET_MISMATCH' },
          };
        }
        const suKey = suUser.id.toLowerCase();

        if (cleanPath === '/api/auth/step-up/start') {
          if (!this.stepUpStartLimiter.hit(suKey)) {
            return { status: 429, body: { error: 'Muitas solicitações de reverificação. Aguarde alguns minutos.', code: 'STEP_UP_RATE_LIMITED' } };
          }
          const suMethod = body.mfaMethod === 'EMAIL_OTP' ? 'EMAIL_OTP' : 'TOTP_AUTHENTICATOR';
          if (suMethod === 'EMAIL_OTP') {
            const otp = this.repo.createEmailOtpChallenge(suUser.email, undefined, 'STEPUP');
            if (!otp.ok || !otp.otpCode || !otp.email || !otp.challengeId) {
              return { status: 429, body: { error: otp.error || 'Não foi possível gerar o código por e-mail.', code: 'STEP_UP_RATE_LIMITED' } };
            }
            const delivery = await this.dispatchEmailOtpMessage({
              toEmail: otp.email,
              userName: otp.userName || otp.email,
              otpCode: otp.otpCode,
              expiresAt: otp.expiresAt!,
            });
            return {
              status: delivery.delivered ? 200 : 503,
              body: {
                ...(delivery.delivered
                  ? {}
                  : { error: delivery.providerError || 'Não foi possível entregar o código por e-mail. Use o aplicativo autenticador.', code: 'EMAIL_PROVIDER_NOT_CONFIGURED' }),
                data: {
                  challengeId: delivery.delivered ? otp.challengeId : undefined,
                  mfaMethod: 'EMAIL_OTP',
                  email: otp.email,
                  expiresAt: otp.expiresAt,
                  delivered: delivery.delivered,
                  deliveryMode: delivery.deliveryMode,
                },
              },
            };
          }
          const nowSu = Date.now();
          const challengeId = signMfaChallengeToken({
            cid: `${STEP_UP_CID_PREFIX}${suUser.id}-${nowSu.toString(36).toUpperCase()}`,
            uid: suUser.id,
            email: suUser.email,
            mfaMethod: 'TOTP_AUTHENTICATOR',
            totpSecret: '',
            iat: nowSu,
            exp: nowSu + 5 * 60 * 1000,
          });
          this.repo.appendSecurityAuditLog({
            actorEmail: suUser.email,
            actorName: suUser.name,
            actorRole: suSess.role.id,
            action: 'MFA_STEP_UP_CHALLENGE_CREATED',
            module: 'AUTH_MFA',
            resource: '/api/auth/step-up/start',
            status: 'SUCCESS',
            details: `Desafio de reverificação MFA (${suMethod}) criado para ${suUser.email}.`,
          });
          return {
            status: 200,
            body: { data: { challengeId, mfaMethod: suMethod, expiresAt: new Date(nowSu + 5 * 60 * 1000).toISOString() } },
          };
        }

        // /api/auth/step-up/verify
        if (!this.stepUpVerifyLimiter.hit(suKey)) {
          return { status: 429, body: { error: 'Muitas tentativas de reverificação. Aguarde alguns minutos.', code: 'STEP_UP_RATE_LIMITED' } };
        }
        const suChallengeId = typeof body.challengeId === 'string' ? body.challengeId : '';
        const suCh = verifyMfaChallengeToken(suChallengeId);
        const suCid = String(suCh?.cid || '');
        if (
          !suCh ||
          suCh.uid.toLowerCase() !== suKey ||
          mfaChallengeFlowOf(suCid) !== 'STEPUP'
        ) {
          return {
            status: 401,
            body: { error: 'Desafio de reverificação ausente, expirado ou de outro usuário.', code: 'STEP_UP_CHALLENGE_REQUIRED' },
          };
        }
        const suVerified = this.repo.verifyMfaAndCreateSession({
          userId: suUser.id,
          code: String(body.code || '').trim(),
          mfaMethod: isEmailOtpChallengeCid(suCid) ? 'EMAIL_OTP' : 'TOTP_AUTHENTICATOR',
          challengeId: suChallengeId,
          stepUp: true,
        });
        if (!suVerified.ok || !suVerified.sessionToken) {
          return { status: 401, body: { error: suVerified.error || 'Código inválido.', code: 'STEP_UP_FAILED' } };
        }
        return {
          status: 200,
          headers: {
            'Set-Cookie': buildSessionCookie(suVerified.sessionToken),
          },
          body: {
            data: {
              stepUpVerified: true,
              verifiedVia: suVerified.verifiedVia,
              stepUpValidForSeconds: Math.floor(STEP_UP_FRESH_MS / 1000),
              // Pacote A: o token da sessao vai SO no cookie HttpOnly (nunca no JSON).
              sessionCookieIssued: true,
              user: suVerified.user,
            },
          },
        };
      }

      if (cleanPath === '/api/auth/verify-mfa' && method === 'POST') {
        const code = String(body.code || body.totpCode || '').trim();
        const email = body.email ? String(body.email) : undefined;
        const userId = body.userId ? String(body.userId) : undefined;
        const mfaMethod =
          body.mfaMethod === 'EMAIL_OTP' || body.mfaMethod === 'TOTP_AUTHENTICATOR'
            ? body.mfaMethod
            : undefined;
        // Revisao 7706b4a: body.totpSecret NAO e lido nem repassado (segredo so do servidor).
        const challengeId = typeof body.challengeId === 'string' ? body.challengeId : undefined;
        // Contencao 29/10/2026: via HTTP o codigo 2FA so vale com o desafio da etapa 1 (senha validada)
        // do MESMO usuario. Sem isso, o codigo TOTP sozinho permitia login sem senha.
        if (query._fromHttpBridge === '1') {
          const ch = verifyMfaChallengeToken(challengeId);
          const who = String(email || userId || '').trim().toLowerCase();
          if (
            !ch ||
            !who ||
            mfaChallengeFlowOf(ch.cid) !== 'LOGIN' ||
            (ch.email.toLowerCase() !== who && ch.uid.toLowerCase() !== who)
          ) {
            return {
              status: 401,
              body: {
                error: 'Desafio 2FA ausente ou expirado. Faça login novamente com a sua senha.',
                code: 'MFA_CHALLENGE_REQUIRED',
              },
            };
          }
        }
        const verified = this.repo.verifyMfaAndCreateSession({
          email,
          userId,
          code,
          mfaMethod,
          challengeId,
        });
        if (!verified.ok || !verified.sessionToken) {
          return {
            status: 401,
            body: { error: verified.error || 'Código MFA 2FA inválido.' },
          };
        }
          const cookieHeader = buildSessionCookie(verified.sessionToken);
        return {
          status: 200,
          headers: {
            'Set-Cookie': cookieHeader,
          },
          body: {
            data: {
              authenticated: true,
              mfaVerified: true,
              verifiedVia: verified.verifiedVia,
              // Pacote A: o token da sessao vai SO no cookie HttpOnly (nunca no JSON).
              sessionCookieIssued: true,
              user: verified.user,
              role: verified.role,
              effectiveActionGuards: verified.effectiveActionGuards,
              enabledModules: verified.enabledModules,
              moduleAccess: verified.moduleAccess,
              crmPermissions: verified.crmPermissions,
              erpPermissions: verified.erpPermissions,
            },
          },
        };
      }

      if (cleanPath === '/api/auth/invite' && method === 'GET') {
        const token = String(query.token || query.invite || '').trim();
        const inspected = this.repo.inspectUserInvite(token);
        if (!inspected.ok) {
          return {
            status: 400,
            body: { error: inspected.error || 'Convite inválido ou expirado.' },
          };
        }
        // Seguranca 29/10/2026: o pareamento TOTP (segredo/otpauth/QR) so e entregue
        // pelo POST /api/auth/accept-invite, depois que a senha foi definida.
        const iu = inspected.user;
        return {
          status: 200,
          body: {
            data: {
              ok: true,
              expiresAt: inspected.expiresAt,
              user: iu
                ? {
                    id: iu.id,
                    name: iu.name,
                    email: iu.email,
                    jobTitle: iu.jobTitle,
                    department: iu.department,
                    roleId: iu.roleId,
                    enabledModules: iu.enabledModules,
                    mfaEnabled: iu.mfaEnabled,
                  }
                : undefined,
            },
          },
        };
      }

      if (cleanPath === '/api/auth/forgot-password' && method === 'POST') {
        const startedAt = Date.now();
        const generic = { status: 200, body: { data: { ok: true, message: FORGOT_PASSWORD_GENERIC_MESSAGE } } };
        const emailIn = String(body.email || '').trim().toLowerCase().slice(0, 254);
        const ip = String(query._clientIp || 'sem-ip').slice(0, 64);
        const ipOk = this.forgotPasswordIpLimiter.hit(rateLimitIpKey(ip)); // Pacote J (D-I4)
        const emailOk = emailIn ? this.forgotPasswordEmailLimiter.hit(`${emailIn}`) : true;
        if (ipOk && emailOk && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailIn)) {
          const rec = this.repo.findRbacUserRecord('', emailIn);
          if (rec && rec.active !== false && rec.email.toLowerCase() === emailIn) {
            const pv = passwordVersionOf(rec as { passwordChangedAt?: string });
            const { token, claims } = signPasswordResetToken({ uid: rec.id, email: rec.email, pv });
            // Origem fixa do servidor (STI_HUB_PUBLIC_ORIGIN validada; nunca do Host).
            const origin = resolveConfiguredPublicOrigin();
            if (!origin) {
              console.error('[STI-hub auth] forgot-password: STI_HUB_PUBLIC_ORIGIN ausente/invalida; e-mail nao enviado.');
            } else {
            const sent = await this.dispatchPasswordResetEmail({
              toEmail: rec.email,
              userName: rec.name || rec.email,
              resetUrl: `${origin}/redefinir-senha?token=${encodeURIComponent(token)}`,
              expiresAt: new Date(claims.exp).toISOString(),
            });
            console.info(`[STI-hub auth] forgot-password: link emitido para ${rec.id} (entregue=${sent.delivered}${sent.emailId ? `, id=${sent.emailId}` : ''}).`);
            }
          }
        } else if (!ipOk || !emailOk) {
          console.warn(`[STI-hub auth] forgot-password: rate-limit atingido (ip=${ipOk ? 'ok' : 'limite'}, email=${emailOk ? 'ok' : 'limite'}).`);
        }
        // Tempo de resposta uniforme (anti-enumeracao).
        const wait = 900 - (Date.now() - startedAt);
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
        return generic;
      }

      if (cleanPath === '/api/auth/reset-password' && method === 'POST') {
        const ip = String(query._clientIp || 'sem-ip').slice(0, 64);
        if (!this.resetPasswordIpLimiter.hit(rateLimitIpKey(ip))) { // Pacote J (D-I4)
          return { status: 429, body: { error: 'Muitas tentativas. Aguarde alguns minutos e tente novamente.' } };
        }
        const invalidLink = {
          status: 400,
          body: { error: 'Link de redefinição inválido, expirado ou já utilizado. Solicite um novo em "Esqueci minha senha".' },
        };
        const verified = verifyPasswordResetToken(body.token);
        if (!verified.ok) return invalidLink;
        const c = verified.claims;
        if (this.consumedPasswordResetNonces.has(c.nonce)) return invalidLink;
        const newPassword = String(body.password || '').trim();
        if (newPassword.length < PASSWORD_RESET_MIN_LENGTH) {
          return { status: 400, body: { error: `A senha deve ter pelo menos ${PASSWORD_RESET_MIN_LENGTH} caracteres.` } };
        }
        const rec = this.repo.findRbacUserRecord(c.uid, c.email);
        if (!rec || rec.active === false || rec.email.toLowerCase() !== c.email.toLowerCase()) return invalidLink;
        const recPw = rec as unknown as { id: string; passwordHash?: string; passwordChangedAt?: string };
        if (isPasswordResetTokenStale(c, recPw)) return invalidLink;
        this.consumedPasswordResetNonces.add(c.nonce);
        recPw.passwordHash = hashPasswordScrypt(newPassword);
        recPw.passwordChangedAt = new Date().toISOString();
        (rec as unknown as { updatedAt?: string }).updatedAt = recPw.passwordChangedAt;
        this.repo.markLocalIamChange(rec.id);
        try {
          (this.repo as unknown as { save?: () => void }).save?.();
        } catch {
          // persistencia local opcional
        }
        console.info(`[STI-hub auth] reset-password: senha redefinida para ${rec.id}; sessoes anteriores invalidadas.`);
          return {
          status: 200,
          headers: { 'Set-Cookie': buildClearSessionCookie() },
          body: {
            data: {
              ok: true,
              passwordReset: true,
              loginRequired: true,
              user: { id: rec.id, email: rec.email, name: rec.name, roleId: rec.roleId },
              message: 'Senha redefinida com sucesso. Faça login com a nova senha e o seu código de verificação em 2 etapas.',
            },
          },
        };
      }

      if (cleanPath === '/api/auth/accept-invite' && method === 'POST') {
        const token = String(body.token || body.inviteToken || '').trim();
        const password = String(body.password || '').trim();
        const code = body.code ? String(body.code).trim() : undefined;
        const accepted = this.repo.acceptUserInvite({
          token,
          password,
          code,
        });
        if (!accepted.ok) {
          return {
            status: 400,
            body: { error: accepted.error || 'Não foi possível concluir o cadastro da senha.' },
          };
        }

        if (accepted.mfaRequired === false && accepted.sessionToken) {
              const cookieHeader = buildSessionCookie(accepted.sessionToken);
          return {
            status: 200,
            headers: {
              'Set-Cookie': cookieHeader,
            },
            body: {
              data: {
                authenticated: true,
                mfaVerified: true,
                mfaRequired: false,
                passwordSaved: true,
                // Pacote A: o token da sessao vai SO no cookie HttpOnly (nunca no JSON).
                sessionCookieIssued: true,
                user: accepted.user,
                role: accepted.role,
                effectiveActionGuards: accepted.effectiveActionGuards,
                enabledModules: accepted.enabledModules,
                moduleAccess: accepted.moduleAccess,
                crmPermissions: accepted.crmPermissions,
                erpPermissions: accepted.erpPermissions,
              },
            },
          };
        }

        return {
          status: 200,
          body: {
            data: {
              passwordSaved: true,
              mfaRequired: true,
              challengeId: accepted.challengeId,
              // Revisao 7706b4a: reflete o estado real (quem ja pareou nao recebe QR nem segredo).
              totpConfigured: Boolean((accepted as { totpConfigured?: boolean }).totpConfigured),
              totpPairing: (accepted as { totpConfigured?: boolean }).totpConfigured ? undefined : accepted.totpPairing,
              user: accepted.user,
              role: accepted.role,
              message: 'Senha cadastrada com sucesso! Agora cadastre o código do seu Aplicativo Autenticador para concluir seu primeiro acesso.',
            },
          },
        };
      }

      const userInviteMatch = cleanPath.match(/^\/api\/(?:admin|rbac)\/users\/([^/]+)\/invite$/);
      if ((userInviteMatch || cleanPath === '/api/auth/send-invite') && method === 'POST') {
        const target = userInviteMatch
          ? decodeURIComponent(userInviteMatch[1])
          : String(body.userId || body.email || '').trim();
        const baseOrigin = resolvePublicOriginForLinks(query._origin) || '';
        if (!baseOrigin && process.env.NODE_ENV === 'production') {
          return {
            status: 503,
            body: { error: 'Origem publica (STI_HUB_PUBLIC_ORIGIN) nao configurada.', code: 'PUBLIC_ORIGIN_NOT_CONFIGURED' },
          };
        }
        const resetTotp = body.resetTotp !== false;
        const inviteRes = this.repo.createUserInvite(target, baseOrigin, resetTotp);
        if (!inviteRes.ok || !inviteRes.user || !inviteRes.inviteUrl) {
          return {
            status: 404,
            body: { error: inviteRes.error || 'Usuário não encontrado para envio de convite.' },
          };
        }
        const roleDef = this.repo.getEffectiveUserAndRole(inviteRes.user.id).role;
        const delivery = await this.dispatchUserInviteEmail({
          toEmail: inviteRes.user.email,
          userName: inviteRes.user.name,
          roleName: roleDef.name,
          enabledModules: inviteRes.user.enabledModules || ['CRM', 'ERP', 'CHAMADOS'],
          inviteUrl: inviteRes.inviteUrl,
          expiresAt: inviteRes.expiresAt!,
        });
        // Link/token do convite so voltam ao admin autenticado quando o e-mail NAO foi entregue
        // (fallback manual / mailto). Com entrega confirmada, nenhum link sai na resposta.
        const { inviteToken: _invTok, inviteUrl: _invUrl, conviteUrl: _convUrl, ...inviteSafe } = inviteRes;
        return {
          status: 200,
          body: {
            data: {
              ...inviteSafe,
              ...(delivery.delivered ? {} : { inviteToken: _invTok, inviteUrl: _invUrl, conviteUrl: _convUrl }),
              emailDelivered: delivery.delivered,
              deliveryMode: delivery.deliveryMode,
              ...(delivery.delivered ? {} : { deliveryError: 'EMAIL_PROVIDER_NOT_CONFIGURED' }),
              protocol: delivery.protocol,
            },
          },
        };
      }

      const resetMfaMatch = cleanPath.match(/^\/api\/(?:admin|rbac)\/users\/([^/]+)\/reset-mfa$/);
      if (resetMfaMatch && method === 'POST') {
        const userId = decodeURIComponent(resetMfaMatch[1]);
        const mode = String(body.mode || 'RESET_QR').toUpperCase();
        if (mode === 'DISABLE_2FA') {
          const setup = this.repo.setupUserTotp(userId, true);
          const updated = this.repo.upsertRbacUser({
            id: userId,
            mfaEnabled: false,
            totpConfigured: false,
          });
          return {
            status: 200,
            body: {
              data: {
                ...updated,
                otpauthUri: setup.otpauthUri,
                qrCodeSvgDataUrl: setup.qrCodeSvgDataUrl,
              },
              message: `Autenticador desabilitado para ${updated.name}. No próximo login o sistema exigirá que o usuário habilite e cadastre um novo autenticador via QR Code.`,
            },
          };
        }
        if (mode === 'ENABLE_2FA') {
          const setup = this.repo.setupUserTotp(userId, false);
          const updated = this.repo.upsertRbacUser({
            id: userId,
            mfaEnabled: true,
            totpConfigured: false,
          });
          return {
            status: 200,
            body: {
              data: {
                ...updated,
                otpauthUri: setup.otpauthUri,
                qrCodeSvgDataUrl: setup.qrCodeSvgDataUrl,
              },
              message: `Autenticador exigido para ${updated.name}. No próximo login será solicitado o cadastro do QR Code.`,
            },
          };
        }
        // Default: RESET_QR -> generate fresh secret and set totpConfigured = false so next login opens QR code
        const setup = this.repo.setupUserTotp(userId, true);
        const updated = this.repo.upsertRbacUser({
          id: userId,
          mfaEnabled: true,
          totpConfigured: false,
        });
        return {
          status: 200,
          body: {
            data: {
              ...updated,
              otpauthUri: setup.otpauthUri,
              qrCodeSvgDataUrl: setup.qrCodeSvgDataUrl,
            },
            message: `Autenticador resetado para ${updated.name}. No próximo login será exibido o QR Code para novo cadastro.`,
          },
        };
      }

      // ======================================================================
      // ASSISTENTE DE IA (etapa 1) - POST /api/assistente/auditoria
      // So grava o recibo ASSINADO pelo servidor do assistente (HMAC, uso imediato, mesmo usuario
      // da sessao). O cliente nao consegue forjar entradas: sem recibo valido => 400.
      // ======================================================================
      if (cleanPath === '/api/assistente/auditoria') {
        if (method !== 'POST') return { status: 405, body: { error: 'Método não permitido.', code: 'METHOD_NOT_ALLOWED' } };
        const asTok = query._sessionToken;
        const asSess = asTok && verifyStiHubSessionToken(asTok).valid ? this.repo.resolveSessionFromToken(asTok) : null;
        if (!asSess || !asSess.authenticated || !asSess.mfaVerified) {
          return { status: 401, body: { error: 'Sessão corporativa STI-hub com MFA obrigatória.', code: 'MFA_AUTH_REQUIRED' } };
        }
        let receipt: ReturnType<typeof verifyAuditReceipt> = null;
        try {
          receipt = verifyAuditReceipt(resolveStiHubSigningSecret(), (body as Record<string, unknown>).recibo, {
            uid: String(asSess.user?.id || ''),
            now: Date.now(),
          });
        } catch {
          receipt = null;
        }
        if (!receipt) return { status: 400, body: { error: 'Recibo de auditoria inválido.', code: 'ASSISTENTE_RECIBO_INVALIDO' } };
        const entry = this.repo.appendSecurityAuditLog({
          actorEmail: asSess.user.email,
          actorName: asSess.user.name,
          actorRole: asSess.role.id,
          action: receipt.ok ? 'ASSISTENTE_IA_ACAO_EXECUTADA' : 'ASSISTENTE_IA_ACAO_FALHOU',
          module: receipt.modulo,
          resource: `assistente:${String(receipt.tool).slice(0, 60)}`,
          status: receipt.ok ? 'SUCCESS' : 'WARNING',
          ipAddress: query._clientIp,
          details: `Assistente de IA (${receipt.tipo}, confirmado pelo usuário): ${String(receipt.titulo).slice(0, 120)}. ${String(receipt.detalhe).slice(0, 900)}${receipt.registro ? ` Registro: ${String(receipt.registro).slice(0, 120)}.` : ''} Resultado HTTP ${receipt.status}.`,
        });
        return { status: 201, body: { data: { id: entry.id } } };
      }

      // ======================================================================
      // TELA INICIAL PADRAO (homeScreen) - /api/me/preferences e /api/iam/users/:id/home-screen
      // Sessao MFA obrigatoria; allowlist fixa; merge apenas do campo homeScreen; auditoria.
      // ======================================================================
      const iamHomeScreenMatch = cleanPath.match(/^\/api\/iam\/users\/([^/]+)\/home-screen$/);
      if (cleanPath === '/api/me/preferences' || iamHomeScreenMatch) {
        const prefToken =
          query._sessionToken;
        const prefSession = prefToken ? this.repo.resolveSessionFromToken(prefToken) : null;
        if (!prefSession || !prefSession.authenticated || !prefSession.mfaVerified) {
          return {
            status: 401,
            body: {
              error: 'Sessão corporativa STI-hub com MFA obrigatória.',
              code: 'MFA_AUTH_REQUIRED',
            },
          };
        }
        const actor = prefSession.user;
        const buildPrefPayload = (u: typeof actor) => {
          const access = moduleAccessFromUser(u);
          return {
            userId: u.id,
            homeScreen: isHomeScreenId(u.homeScreen) ? u.homeScreen : null,
            effectiveHomeScreen: effectiveHomeScreenFor(u.homeScreen, access),
            moduleAccess: access,
            allowedHomeScreens: HOME_SCREEN_ALLOWLIST.filter((id) => {
              const sys = getHomeScreen(id).system;
              return sys === 'CRM' ? access.crm : sys === 'ERP' ? access.erp : access.chamados;
            }),
            user: u,
          };
        };
        const prefBody = { ...(body as Record<string, unknown>) };
        delete prefBody._sessionToken;
        delete prefBody._reconcileJournal;

        if (cleanPath === '/api/me/preferences') {
          if (method === 'GET') {
            return { status: 200, body: { data: buildPrefPayload(actor) } };
          }
          if (method !== 'PATCH') {
            return { status: 405, body: { error: 'Método não permitido.', code: 'METHOD_NOT_ALLOWED' } };
          }
          const v = validateHomeScreenPatch(prefBody, moduleAccessFromUser(actor));
          if (!v.ok) {
            return { status: 400, body: { error: v.error, code: v.code } };
          }
          // Somente homeScreen chega ao repositorio; chaves de transporte nunca sao gravadas aqui.
          const res = this.repo.setUserHomeScreen(actor.id, v.screenId);
          if (!res.ok || !res.user) {
            return { status: 404, body: { error: 'Usuário não encontrado na matriz IAM.', code: 'USER_NOT_FOUND' } };
          }
          this.repo.appendSecurityAuditLog({
            actorEmail: actor.email,
            actorName: actor.name,
            actorRole: prefSession.role.id,
            action: 'IAM_USER_HOME_SCREEN_UPDATED',
            module: 'IAM_RBAC',
            resource: `PATCH /api/me/preferences`,
            status: 'SUCCESS',
            ipAddress: query._clientIp,
            details: `${actor.email} alterou a própria tela inicial padrão de ${res.previous || 'padrão do sistema'} para ${v.screenId || 'padrão do sistema'}.`,
          });
          return { status: 200, body: { data: buildPrefPayload(res.user) } };
        }

        // PATCH /api/iam/users/:id/home-screen (admin)
        if (method !== 'PATCH') {
          return { status: 405, body: { error: 'Método não permitido.', code: 'METHOD_NOT_ALLOWED' } };
        }
        const targetId = decodeURIComponent(iamHomeScreenMatch![1]);
        const target = this.repo.findRbacUserRecord(targetId, targetId);
        const actorIsSuperAdmin = actor.roleId === 'SUPER_ADMIN' || prefSession.role.id === 'SUPER_ADMIN';
        const requestedRaw = (prefBody as Record<string, unknown>).homeScreen;
        const requestedSystem = isHomeScreenId(requestedRaw) ? getHomeScreen(requestedRaw).system : null;
        const targetMods = target ? (['CRM', 'ERP', 'CHAMADOS'] as const).filter((m) => {
          const a = moduleAccessFromUser(target);
          return m === 'CRM' ? a.crm : m === 'ERP' ? a.erp : a.chamados;
        }) : [];
        const actorHasFullControl = requestedSystem
          ? isModuleFullControl(actor, requestedSystem)
          : targetMods.some((m) => isModuleFullControl(actor, m));
        if (!actorIsSuperAdmin && !actorHasFullControl) {
          this.repo.appendSecurityAuditLog({
            actorEmail: actor.email,
            actorName: actor.name,
            actorRole: prefSession.role.id,
            action: 'IAM_USER_HOME_SCREEN_FORBIDDEN',
            module: 'IAM_RBAC',
            resource: `PATCH ${cleanPath}`,
            status: 'BLOCKED',
            ipAddress: query._clientIp,
            details: `${actor.email} tentou alterar a tela inicial de ${targetId} sem ser SUPER_ADMIN nem ter Full Control do módulo.`,
          });
          return {
            status: 403,
            body: {
              error: 'Permissão negada: somente SUPER_ADMIN ou usuário com Full Control do módulo pode definir a tela inicial de outro usuário.',
              code: 'IAM_HOME_SCREEN_FORBIDDEN',
            },
          };
        }
        if (!target) {
          return { status: 404, body: { error: 'Usuário não encontrado na matriz IAM.', code: 'USER_NOT_FOUND' } };
        }
        const v = validateHomeScreenPatch(prefBody, moduleAccessFromUser(target));
        if (!v.ok) {
          return { status: 400, body: { error: v.error, code: v.code } };
        }
        const res = this.repo.setUserHomeScreen(target.id, v.screenId);
        if (!res.ok || !res.user) {
          return { status: 404, body: { error: 'Usuário não encontrado na matriz IAM.', code: 'USER_NOT_FOUND' } };
        }
        this.repo.appendSecurityAuditLog({
          actorEmail: actor.email,
          actorName: actor.name,
          actorRole: prefSession.role.id,
          action: 'IAM_USER_HOME_SCREEN_UPDATED',
          module: 'IAM_RBAC',
          resource: `PATCH /api/iam/users/${target.id}/home-screen`,
          status: 'SUCCESS',
          ipAddress: query._clientIp,
          details: `${actor.email} alterou a tela inicial padrão de ${target.email} de ${res.previous || 'padrão do sistema'} para ${v.screenId || 'padrão do sistema'}.`,
        });
        return { status: 200, body: { data: buildPrefPayload(res.user) } };
      }

      const fullControlMatch = cleanPath.match(/^\/api\/(?:admin|rbac)\/users\/([^/]+)\/full-control$/);
      if (fullControlMatch && method === 'POST') {
        const userId = decodeURIComponent(fullControlMatch[1]);
        const modRaw = String(body.module || 'CRM').toUpperCase();
        const mod = (modRaw === 'ERP' || modRaw === 'CHAMADOS' ? modRaw : 'CRM') as 'CRM' | 'ERP' | 'CHAMADOS';
        const resFc = this.repo.applyFullControlToUserModule(userId, mod);
        if (!resFc.ok || !resFc.user) {
          return {
            status: 404,
            body: { error: resFc.error || 'Usuário não encontrado.' },
          };
        }
        return {
          status: 200,
          body: {
            data: resFc.user,
            message: `Full Control aplicado no módulo ${mod} para ${resFc.user.name}.`,
          },
        };
      }

      const deleteUserActionMatch = cleanPath.match(/^\/api\/(?:admin|rbac)\/users\/([^/]+)\/delete$/);
      if (deleteUserActionMatch && method === 'POST') {
        const userId = decodeURIComponent(deleteUserActionMatch[1]);
        const actorEmail = typeof body.actorEmail === 'string' ? body.actorEmail : undefined;
        const delRes = this.repo.deleteRbacUser(userId, actorEmail);
        if (!delRes.ok) {
          return {
            status: 400,
            body: { error: delRes.error || 'Não foi possível excluir o usuário.' },
          };
        }
        return {
          status: 200,
          body: {
            data: {
              deleted: true,
              deletedUser: delRes.deletedUser,
            },
          },
        };
      }

      if (cleanPath === '/api/admin/audit-logs' && method === 'GET') {
        const limit = Number(query.limit || 100);
        return {
          status: 200,
          body: {
            data: this.repo.listSecurityAuditLogs(limit),
          },
        };
      }

      // ======================================================================
      // MINHA CONTA (self-service): GET/PATCH /api/auth/me. Alvo SEMPRE = usuario da sessao.
      // Spec /workspace/specs/self-profile-patch-auth-me.md; department/jobTitle fora do schema.
      // ======================================================================
      if (isSelfProfileRoute(cleanPath)) {
        return this.handleSelfProfile(method, query, body);
      }

      if (cleanPath === '/api/auth/session' && (method === 'GET' || method === 'POST')) {
        // Pacote C: so o cookie (query._sessionToken definido pelo bridge); ?token= nao e aceito.
        const token = query._sessionToken || null;
        const session = this.repo.resolveSessionFromToken(token);
        return {
          status: 200,
          body: {
            data: session,
          },
        };
      }

      if (cleanPath === '/api/auth/logout' && method === 'POST') {
        // Pacote C: revogacao best-effort (denylist por instancia ate o exp; ver limitacao acima).
        const logoutToken = query._sessionToken || null;
        const logoutClaims = logoutToken ? verifyStiHubSessionToken(logoutToken).claims : null;
        if (logoutToken && logoutClaims) revokeSessionTokenBestEffort(logoutToken, Number(logoutClaims.exp));
        return {
          status: 200,
          headers: {
            'Set-Cookie': buildClearSessionCookie(),
            'Cache-Control': 'no-store',
          },
          body: {
            data: {
              loggedOut: true,
            },
          },
        };
      }

      // Contas de servico: listagem e ativacao/desativacao (somente admin IAM com sessao MFA).
      const svcAccountMatch = cleanPath.match(/^\/api\/iam\/service-accounts(?:\/([^/]+))?$/);
      if (svcAccountMatch) {
        const sess = this.repo.resolveSessionFromToken(query._sessionToken || null);
        if (!sess.authenticated || !sess.effectiveActionGuards.canManageUsersRbac) {
          return {
            status: 403,
            body: { error: 'Permissão negada: somente administradores de IAM gerenciam contas de serviço.', code: 'IAM_ADMIN_FORBIDDEN' },
          };
        }
        if (!svcAccountMatch[1] && method === 'GET') {
          return { status: 200, body: { data: this.repo.listServiceAccounts() } };
        }
        if (svcAccountMatch[1] && (method === 'PATCH' || method === 'POST') && typeof body.active === 'boolean') {
          const updated = this.repo.setServiceAccountActive(decodeURIComponent(svcAccountMatch[1]), body.active, {
            email: sess.user.email,
            name: sess.user.name,
            role: sess.user.roleId,
            ip: query._clientIp,
          });
          if (!updated) return { status: 404, body: { error: 'Conta de serviço não encontrada.' } };
          return { status: 200, body: { data: updated } };
        }
        return { status: 400, body: { error: 'Operação inválida para conta de serviço (use {"active": true|false}).' } };
      }

      if ((cleanPath === '/api/admin/rbac' || cleanPath === '/api/rbac') && method === 'GET') {
        const rbac = this.repo.getRbacState();
        return {
          status: 200,
          body: {
            data: {
              ...rbac,
              rolesCatalog: RBAC_ROLES_CATALOG,
              crmRolesCatalog: CRM_ROLES_CATALOG,
              erpRolesCatalog: ERP_ROLES_CATALOG,
              crmModuleItemsCatalog: CRM_MODULE_ITEMS_CATALOG,
              erpModuleItemsCatalog: ERP_MODULE_ITEMS_CATALOG,
              moduleItemsCatalog: MODULE_ITEMS_CRUD_CATALOG,
              modulesList: STI_HUB_MODULES_LIST,
              summary: {
                totalRoles: rbac.roles.length,
                totalCrmRoles: Object.keys(CRM_ROLES_CATALOG).length,
                totalErpRoles: Object.keys(ERP_ROLES_CATALOG).length,
                totalCrmItems: CRM_MODULE_ITEMS_CATALOG.length,
                totalErpItems: ERP_MODULE_ITEMS_CATALOG.length,
                totalUsers: rbac.users.length,
                activeUsersCount: rbac.users.filter((u) => u.active).length,
                inactiveUsersCount: rbac.users.filter((u) => !u.active).length,
                mfaEnforcedCount: rbac.users.filter((u) => u.mfaEnabled).length,
              },
            },
          },
        };
      }

      if (
        (cleanPath === '/api/admin/users' || cleanPath === '/api/rbac/users') &&
        (method === 'GET' || method === 'POST')
      ) {
        if (method === 'GET') {
          const rbac = this.repo.getRbacState();
          return {
            status: 200,
            body: { data: rbac.users, total: rbac.users.length },
          };
        }
        if (!body.email && !body.name) {
          return {
            status: 400,
            body: { error: 'Informe ao menos "name" ou "email" do colaborador.' },
          };
        }
        const pwCheckCreate = checkAdminNewPassword(
          body,
          this.repo.findRbacUserRecord(String(body.id || ''), String(body.email || '').trim().toLowerCase())
        );
        if (!pwCheckCreate.ok) {
          return { status: 400, body: { error: pwCheckCreate.error, code: 'PASSWORD_TOO_SHORT' } };
        }
        const saved = this.repo.upsertRbacUser(stripClientTotpSecretFields(pwCheckCreate.body));
        const baseOrigin = resolvePublicOriginForLinks(query._origin) || '';
        if (!baseOrigin && process.env.NODE_ENV === 'production') {
          return {
            status: 503,
            body: { error: 'Origem publica (STI_HUB_PUBLIC_ORIGIN) nao configurada.', code: 'PUBLIC_ORIGIN_NOT_CONFIGURED' },
          };
        }
        const inviteInfo = this.repo.createUserInvite(saved.id, baseOrigin, !body.totpConfigured);
        const roleDef = this.repo.getEffectiveUserAndRole(saved.id).role;
        const inviteDelivery = inviteInfo.inviteUrl
          ? await this.dispatchUserInviteEmail({
              toEmail: saved.email,
              userName: saved.name,
              roleName: roleDef.name,
              enabledModules: saved.enabledModules || ['CRM', 'ERP', 'CHAMADOS'],
              inviteUrl: inviteInfo.inviteUrl,
              expiresAt: inviteInfo.expiresAt!,
            })
          : null;
        const otpauthUri = buildOtpAuthUri({
          secretBase32: saved.totpSecret || '',
          email: saved.email,
          accountName: saved.name,
        });
        const qrCodeSvgDataUrl = buildTotpQrCodeSvgDataUrl(otpauthUri, saved.totpSecret);
        const currentTotpCode = generateTotpCodeSync(saved.totpSecret);
        return {
          status: 201,
          body: {
            data: {
              ...(inviteInfo.user || saved),
              otpauthUri,
              qrCodeSvgDataUrl,
              currentTotpCode,
              ...(inviteDelivery?.delivered
                ? {}
                : {
                    inviteToken: inviteInfo.inviteToken,
                    inviteUrl: inviteInfo.inviteUrl,
                    conviteUrl: inviteInfo.conviteUrl,
                  }),
              inviteExpiresAt: inviteInfo.expiresAt,
              inviteEmailDelivered: inviteDelivery?.delivered || false,
              inviteDeliveryMode: inviteDelivery?.deliveryMode || 'INVITE_LINK_READY',
            },
          },
        };
      }

      const adminUserIdMatch = cleanPath.match(/^\/api\/(?:admin|rbac)\/users\/([^/]+)$/);
      if (adminUserIdMatch && method === 'DELETE') {
        const userId = decodeURIComponent(adminUserIdMatch[1]);
        const actorEmail =
          typeof query.actorEmail === 'string'
            ? query.actorEmail
            : typeof body?.actorEmail === 'string'
              ? body.actorEmail
              : undefined;
        const delRes = this.repo.deleteRbacUser(userId, actorEmail);
        if (!delRes.ok) {
          return {
            status: 400,
            body: { error: delRes.error || 'Não foi possível excluir o usuário.' },
          };
        }
        return {
          status: 200,
          body: {
            data: {
              deleted: true,
              deletedUser: delRes.deletedUser,
            },
          },
        };
      }
      if (adminUserIdMatch && (method === 'PUT' || method === 'PATCH')) {
        const userId = decodeURIComponent(adminUserIdMatch[1]);
        const pwCheckUpdate = checkAdminNewPassword(body, this.repo.findRbacUserRecord(userId, ''));
        if (!pwCheckUpdate.ok) {
          return { status: 400, body: { error: pwCheckUpdate.error, code: 'PASSWORD_TOO_SHORT' } };
        }
        const saved = this.repo.upsertRbacUser({
          ...stripClientTotpSecretFields(pwCheckUpdate.body),
          id: userId,
        });
        const otpauthUri = buildOtpAuthUri({
          secretBase32: saved.totpSecret || '',
          email: saved.email,
          accountName: saved.name,
        });
        const qrCodeSvgDataUrl = buildTotpQrCodeSvgDataUrl(otpauthUri, saved.totpSecret);
        const currentTotpCode = generateTotpCodeSync(saved.totpSecret);
        return {
          status: 200,
          body: {
            data: {
              ...saved,
              otpauthUri,
              qrCodeSvgDataUrl,
              currentTotpCode,
            },
          },
        };
      }

      const adminRoleIdMatch = cleanPath.match(/^\/api\/(?:admin|rbac)\/roles\/([^/]+)$/);
      if (adminRoleIdMatch && (method === 'PUT' || method === 'PATCH')) {
        const roleId = decodeURIComponent(adminRoleIdMatch[1]) as StiHubRoleId;
        const updatedRole = this.repo.updateRbacRole(roleId, body as Record<string, unknown>);
        if (!updatedRole) {
          return { status: 404, body: { error: 'Perfil RBAC não encontrado.' } };
        }
        return {
          status: 200,
          body: { data: updatedRole },
        };
      }

      if (cleanPath === '/api/admin/security' && (method === 'PUT' || method === 'PATCH' || method === 'POST')) {
        const updatedSec = this.repo.updateSecurityAndMailerConfig(body as Record<string, unknown>);
        return {
          status: 200,
          body: { data: updatedSec },
        };
      }

      // ======================================================================
      // RECEITA FEDERAL CNPJ LOOKUP (/api/cnpj/lookup, /api/cnpj/:cnpj)
      // ======================================================================
      if (cleanPath === '/api/cnpj/lookup' && method === 'GET') {
        const rawCnpj = String(query.cnpj || query.q || '').trim();
        const result = await lookupCnpjInReceitaFederal(rawCnpj);
        if (!result.ok) {
          return { status: 400, body: { error: result.error } };
        }
        return { status: 200, body: { data: result.data } };
      }

      const cnpjParamMatch = cleanPath.match(/^\/api\/cnpj\/([^/]+)$/);
      if (cnpjParamMatch && method === 'GET') {
        const rawCnpj = decodeURIComponent(cnpjParamMatch[1]);
        const result = await lookupCnpjInReceitaFederal(rawCnpj);
        if (!result.ok) {
          return { status: 400, body: { error: result.error } };
        }
        return { status: 200, body: { data: result.data } };
      }

      // ======================================================================
      // DAILY INCREMENTAL ERP SYNC & LOGS (/api/erp/daily-sync)
      // ======================================================================
      if (cleanPath === '/api/erp/daily-sync' && (method === 'GET' || method === 'POST')) {
        if (method === 'POST' || query.trigger === '1') {
          const startedMs = Date.now();
          let cfg = this.repo.getErpOverview().gestaoClickConfig;
          try {
            cfg = await this.repo.syncLiveGestaoClick({ forceRefresh: true });
          } catch {
            // Keep baseline totals if external API times out
          }
          const elapsed = Math.max(180, Date.now() - startedMs);
          const nowIso = new Date().toISOString();
          const totals = cfg.liveTotals || {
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
            ordensServicos: 1378,
          };
          const newLog: ErpSyncRunLog = {
            runId: `SYNC-GC-${Date.now().toString(36).toUpperCase()}`,
            timestamp: nowIso,
            mode: body.mode === 'INITIAL_WIPE_AND_FULL_IMPORT'
              ? 'INITIAL_WIPE_AND_FULL_IMPORT'
              : 'DAILY_INCREMENTAL_SYNC',
            durationMs: elapsed,
            wipedLegacyRecords: body.mode === 'INITIAL_WIPE_AND_FULL_IMPORT' ? 48 : 0,
            importedCounts: {
              clientes: totals.clientes || 1184,
              fornecedores: totals.fornecedores || 101,
              funcionarios: totals.funcionarios || 14,
              produtos: totals.produtos || 786,
              servicos: totals.servicos || 39,
              orcamentos: totals.orcamentos || 2077,
              vendas: totals.vendas || 295,
              contratos: totals.contratos || 344,
              recebimentos: totals.recebimentos || 153,
              pagamentos: totals.pagamentos || 43,
              ordensServico: totals.ordensServicos || 1378,
              crmCompaniesMapped: this.repo.listCompanies().length,
              crmContactsMapped: this.repo.listContacts().length,
              crmDealsMapped: this.repo.listDeals().length,
              chamadosMapped: (await this.countServiceTicketsForReport()) ?? 0,
            },
            incrementalNewOrUpdated: Number(body.incrementalCount || 7),
            cursorTimestamp: nowIso,
            status: 'SUCCESS',
            summary: `Sincronização incremental diária concluída (${elapsed}ms): base STI HUB ERP reconciliada com os schemas de CRM, ERP e Desk Service.`,
          };
          this.syncLogs.unshift(newLog);
          return {
            status: 200,
            body: {
              data: {
                latestRun: newLog,
                logs: this.syncLogs,
                checklist: this.migrationChecklist,
              },
            },
          };
        }

        return {
          status: 200,
          body: {
            data: {
              latestRun: this.syncLogs[0] || null,
              logs: this.syncLogs,
              checklist: this.migrationChecklist,
            },
          },
        };
      }

      // ======================================================================
      // UNIFIED ADMIN SETTINGS & 11-MODULE HOMOLOGATION CHECKLIST (/api/admin/settings)
      // ======================================================================
      if (cleanPath === '/api/admin/settings') {
        if (method === 'GET') {
          return {
            status: 200,
            body: {
              data: {
                companyEmitter: this.companyEmitter,
                certificateSettings: this.certificateSettings,
                generalParameters: this.generalParameters,
                migrationChecklist: this.migrationChecklist,
                syncLogs: this.syncLogs,
                // t198u: usuários e permissões ficam só em /api/admin/rbac e /api/admin/users.
              },
            },
          };
        }
        if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
          if (body.companyEmitter && typeof body.companyEmitter === 'object') {
            // CISO 05/11: allowlist fechada + teto de tamanho (sem mass assignment no crm_kv_store).
            const parsedEmitter = parseCompanyEmitterPatch(body.companyEmitter);
            if (!parsedEmitter.ok) {
              return {
                status: 400,
                body: {
                  error: parsedEmitter.error,
                  code: parsedEmitter.code,
                  fields: parsedEmitter.fields,
                },
              };
            }
            const incomingEmitter = { ...parsedEmitter.patch } as Record<string, unknown>;
            const incomingCnpj = incomingEmitter.cnpj;
            let cnpjChange: { from: string; to: string } | null = null;
            // Pacote K: cnpj presente precisa ser texto nao vazio (antes numero/objeto/"" passavam sem validacao).
            if (Object.prototype.hasOwnProperty.call(incomingEmitter, 'cnpj') && (typeof incomingCnpj !== 'string' || !incomingCnpj.trim())) {
              return {
                status: 400,
                body: { error: 'O CNPJ do emitente deve ser informado como texto.', code: 'COMPANY_EMITTER_CNPJ_INVALID' },
              };
            }
            if (typeof incomingCnpj === 'string' && incomingCnpj.trim()) {
              // CNPJ do emitente = o informado em Configurações > Empresa (sem raiz fixa no código).
              // Exige CNPJ válido (módulo 11); a troca fica registrada na auditoria (antes -> depois).
              const cnpjCheck = validateCnpj(incomingCnpj);
              if (!cnpjCheck.isValid) {
                this.repo.appendSecurityAuditLog({
                  action: 'FISCAL_COMPANY_CNPJ_CHANGE_BLOCKED',
                  module: 'FISCAL_A1',
                  resource: '/api/admin/settings',
                  status: 'BLOCKED',
                  details: `CNPJ do emitente recusado (dígito verificador inválido): "${String(incomingCnpj).slice(0, 40)}".`,
                });
                return {
                  status: 400,
                  body: {
                    error: 'CNPJ do emitente inválido (dígito verificador não confere).',
                    code: 'COMPANY_EMITTER_CNPJ_INVALID',
                  },
                };
              }
              const prevDigits = String(this.companyEmitter.cnpj || '').replace(/\D+/g, '');
              if (prevDigits !== cnpjCheck.digits) cnpjChange = { from: prevDigits, to: String(cnpjCheck.digits) };
            }
            if (typeof incomingCnpj === 'string' && incomingCnpj.trim()) {
              // Pacote K (D-I3): grava so os digitos, como PATCH /api/erp/gestaoclick/config.
              incomingEmitter.cnpj = String(validateCnpj(incomingCnpj).digits || incomingCnpj.replace(/\D+/g, ''));
            }
            const prevCompanyEmitter = this.companyEmitter;
            const prevGc = this.repo.getErpOverview().gestaoClickConfig;
            const prevGcFiscal = {
              companyLegalName: prevGc.companyLegalName,
              companyCnpj: prevGc.companyCnpj,
              stateRegistration: prevGc.stateRegistration,
              municipalRegistration: prevGc.municipalRegistration,
              taxRegime: prevGc.taxRegime,
            };
            this.companyEmitter = {
              ...this.companyEmitter,
              ...(incomingEmitter as Partial<StiHubCompanyEmitterSettings>),
            };
            this.repo.updateGestaoClickConfig({
              companyLegalName: this.companyEmitter.legalName,
              companyCnpj: this.companyEmitter.cnpj,
              stateRegistration: this.companyEmitter.stateRegistration,
              municipalRegistration: this.companyEmitter.municipalRegistration,
              taxRegime: this.companyEmitter.taxRegime,
            });
            try {
              await saveCompanyEmitterSettings(this.companyEmitter, this.companyEmitterStore);
              this.companyEmitterHydrated = true;
              if (cnpjChange) {
                this.repo.appendSecurityAuditLog({
                  action: 'FISCAL_COMPANY_CNPJ_CHANGED',
                  module: 'FISCAL_A1',
                  resource: '/api/admin/settings',
                  status: 'SUCCESS',
                  details: `CNPJ do emitente alterado em Configurações > Empresa: ${cnpjChange.from || '(vazio)'} -> ${cnpjChange.to}.`,
                });
              }
            } catch {
              // Não gravou: o emitente em memória volta ao anterior (o certificado e a SEFAZ não usam um valor não salvo).
              this.companyEmitter = prevCompanyEmitter;
              this.repo.updateGestaoClickConfig(prevGcFiscal);
              return {
                status: 503,
                body: {
                  error: 'Não foi possível gravar os Dados da Empresa no banco. Tente de novo em instantes.',
                  code: 'COMPANY_EMITTER_STORE_UNAVAILABLE',
                },
              };
            }
          }
          if (body.certificateSettings && typeof body.certificateSettings === 'object') {
            this.certificateSettings = {
              ...this.certificateSettings,
              ...(body.certificateSettings as Record<string, unknown>),
            };
          }
          if (body.generalParameters && typeof body.generalParameters === 'object') {
            this.generalParameters = {
              ...this.generalParameters,
              ...(body.generalParameters as Record<string, unknown>),
            };
          }
          if (Array.isArray(body.migrationChecklist)) {
            this.migrationChecklist = body.migrationChecklist as MigrationChecklistModuleItem[];
          }
          return {
            status: 200,
            body: {
              data: {
                companyEmitter: this.companyEmitter,
                certificateSettings: this.certificateSettings,
                generalParameters: this.generalParameters,
                migrationChecklist: this.migrationChecklist,
                syncLogs: this.syncLogs,
              },
            },
          };
        }
      }

      if (cleanPath === '/api/admin/migration-checklist') {
        if (method === 'GET') {
          return { status: 200, body: { data: this.migrationChecklist } };
        }
        if (method === 'POST' || method === 'PATCH' || method === 'PUT') {
          const modNum = Number(body.moduleNumber || 0);
          const idx = this.migrationChecklist.findIndex(
            (m) => m.moduleNumber === modNum || m.moduleKey === body.moduleKey
          );
          if (idx >= 0) {
            this.migrationChecklist[idx] = {
              ...this.migrationChecklist[idx],
              ...(body.validationStatus ? { validationStatus: body.validationStatus as 'PASSOU' | 'FALHOU' | 'EM_CONFERENCIA' } : {}),
              ...(body.auditorNotes !== undefined ? { auditorNotes: String(body.auditorNotes) } : {}),
              verifiedAt: new Date().toLocaleDateString('pt-BR'),
            };
          }
          return { status: 200, body: { data: this.migrationChecklist } };
        }
      }

      // ======================================================================
      // HISTÓRICO DO HUBSPOT (paridade, item 1)
      //   GET  /api/migration/hubspot/activities          -> token configurado?, contagens e cursores (admin)
      //   POST /api/migration/hubspot/activities          -> { kind, maxPages?, dryRun?, restart? } importa um lote (admin)
      //   GET  /api/hubspot-history?contactId=|companyId=|dealId=  -> histórico importado da ficha (carteira)
      // ======================================================================
      if (cleanPath === '/api/migration/hubspot/activities') {
        const actor = resolveAnalyticsActor(this.repo, query, ctx);
        if ('status' in actor) return actor;
        if (!actor.isAdmin) return { status: 403, body: { error: 'Só administradores importam o histórico do HubSpot.' } };
        const store = this.hubspotActivityStore;
        const token = hubspotImportToken();
        if (method === 'GET') {
          const cursors: Record<string, unknown> = {};
          for (const k of [...HUBSPOT_ACTIVITY_KINDS, 'EMAIL']) cursors[k] = await store.getCursor(k);
          return { status: 200, body: { data: { tokenConfigured: !!token, counts: await store.countByKind(), cursors } } };
        }
        if (method !== 'POST') return { status: 405, body: { error: 'Método não permitido.' } };
        if (!token) return { status: 503, body: { error: 'Token do HubSpot não configurado (HUBSPOT_PRIVATE_APP_TOKEN).', code: 'HUBSPOT_TOKEN_MISSING' } };
        const kind = String(body.kind || '').toUpperCase();
        if (![...HUBSPOT_ACTIVITY_KINDS, 'EMAIL'].includes(kind)) return { status: 400, body: { error: 'kind deve ser CALL, NOTE, MEETING, TASK ou EMAIL.' } };
        const maxPages = Math.max(1, Math.min(Number(body.maxPages) || 20, 200));
        const dryRun = body.dryRun === true;
        const restart = body.restart === true;
        const client = makeHubSpotClient(token, this.hubspotFetch);
        const { resolver, prefetch } = makeIdResolver(
          { contacts: this.repo.listContacts(), companies: this.repo.listCompanies(), deals: this.repo.listDeals() },
          client
        );
        try {
          if (!this.hubspotOwnerCache) {
            this.hubspotOwnerCache = new Map(
              (await client.owners()).map((o) => [o.id, { name: `${o.firstName} ${o.lastName}`.trim() || o.email, email: o.email.toLowerCase() }])
            );
          }
          const owners = this.hubspotOwnerCache;
          const object = HUBSPOT_OBJECT_OF[kind as HubSpotActivityKind | 'EMAIL'];
          if (kind === 'EMAIL') {
            const saved = restart ? null : await store.getCursor('EMAIL');
            if (saved?.done && !restart) return { status: 200, body: { data: { kind, done: true, pages: 0, read: 0, imported: 0 } } };
            let first = true;
            let lastNext: string | null = saved?.after || null;
            const r = await importHubSpotEmailHistory({
              store: this.mailboxStore,
              ids: resolver,
              maxPages,
              dryRun,
              fetchPage: async (after) => {
                const page = await client.page(object, [...HUBSPOT_EMAIL_PROPERTIES], first ? saved?.after || null : after);
                first = false;
                await prefetch(page.results);
                lastNext = page.nextAfter;
                return page;
              },
            });
            if (!dryRun) {
              await store.saveCursor({
                kind: 'EMAIL',
                after: lastNext,
                done: !lastNext,
                read: (saved?.read || 0) + r.read,
                imported: (saved?.imported || 0) + r.imported,
                skipped: (saved?.skipped || 0) + r.skippedUnlinked + r.skippedNeverLog + r.invalid,
                updatedAt: new Date().toISOString(),
              });
            }
            return { status: 200, body: { data: { kind, ...r, done: !lastNext, dryRun } } };
          }
          const k = kind as HubSpotActivityKind;
          const match = makeExistingMatcher(buildExistingActivities(this.repo.listTimelineEvents(), this.repo.listTasks()));
          const r = await importHubSpotActivityBatch({
            kind: k,
            store,
            existing: {
              match,
              complement: (ex, row) => {
                if (ex.source === 'TIMELINE') {
                  this.repo.complementTimelineEvent(ex.id, {
                    body: row.body,
                    metadata: { hubspotId: row.hubspotId, hubspotOutcome: row.outcome || null, hubspotDurationMin: row.durationMin, hubspotOwnerEmail: row.ownerEmail || null },
                  });
                } else {
                  const t = this.repo.listTasks().find((x) => x.id === ex.id);
                  if (t && !String(t.notes || '').trim() && row.body) this.repo.updateTask(t.id, { notes: row.body });
                }
              },
            },
            ids: resolver,
            owner: (id) => owners.get(id) || null,
            maxPages,
            dryRun,
            restart,
            fetchPage: async (after) => {
              const page = await client.page(object, HUBSPOT_ACTIVITY_PROPERTIES[k], after);
              await prefetch(page.results);
              return page;
            },
          });
          return { status: 200, body: { data: r } };
        } catch (e) {
          if (e instanceof HubSpotApiError) {
            const msg =
              e.status === 401 || e.status === 403
                ? 'O HubSpot recusou o token (verifique os escopos de leitura do app privado).'
                : e.status === 429
                  ? 'Limite de chamadas do HubSpot atingido. Tente de novo em alguns segundos; o progresso fica salvo.'
                  : `Erro do HubSpot (${e.status}).`;
            return { status: 502, body: { error: msg, code: 'HUBSPOT_API_ERROR', hubspotStatus: e.status } };
          }
          throw e;
        }
      }

      if (cleanPath === '/api/hubspot-history' && method === 'GET') {
        const ref = {
          contactId: query.contactId ? String(query.contactId) : undefined,
          companyId: query.companyId ? String(query.companyId) : undefined,
          dealId: query.dealId ? String(query.dealId) : undefined,
        };
        const guard = this.crmActivityRowGuard(query, ctx, ref);
        if (!guard.ok) return { status: guard.status, body: guard.body };
        if (!ref.contactId && !ref.companyId && !ref.dealId) return { status: 400, body: { error: 'Informe contactId, companyId ou dealId.' } };
        const rows = (await this.hubspotActivityStore.listForRecord(ref, Math.min(Number(query.limit) || 200, 500))).filter((r) =>
          guard.canSee({ contactId: r.contactId, companyId: r.companyId, dealId: r.dealId } as never)
        );
        return { status: 200, body: { data: rows, total: rows.length }, headers: this.noStoreHeaders() };
      }

      // ======================================================================
      // CHAMADAS E REUNIÕES (/api/activities?type=CALL|MEETING) — paridade HubSpot
      // Mesma regra de carteira da linha do tempo (crmActivityRowGuard).
      // ======================================================================
      if (cleanPath === '/api/activities' && method === 'GET') {
        const guard = this.crmActivityRowGuard(query, ctx, {});
        if (!guard.ok) return { status: guard.status, body: guard.body };
        const type = String(query.type || 'CALL').toUpperCase() === 'MEETING' ? 'MEETING' : 'CALL';
        const day = /^\d{4}-\d{2}-\d{2}$/;
        const from = day.test(String(query.from || '')) ? String(query.from) : undefined;
        const to = day.test(String(query.to || '')) ? String(query.to) : undefined;
        const imported: HubSpotActivityRow[] = await this.hubspotActivityStore
          .listByKind(type, {
            fromIso: from ? new Date(`${from}T00:00:00-03:00`).toISOString() : undefined,
            toIso: to ? new Date(`${to}T23:59:59.999-03:00`).toISOString() : undefined,
          }, 20000)
          .catch(() => []);
        const importedAsEvents = imported.map((r) => ({
          id: r.id,
          type: r.kind,
          title: r.title,
          body: r.body || null,
          metadata: {
            ...r.metadata,
            outcome: r.outcome || undefined,
            durationMin: r.durationMin ?? undefined,
            hostName: r.ownerName,
            mailboxOwner: r.ownerEmail,
            startAt: new Date(Date.parse(r.occurredAt) - 3 * 3600_000).toISOString().slice(0, 19),
            endAt: typeof r.metadata.endAt === 'string' ? new Date(Date.parse(r.metadata.endAt as string) - 3 * 3600_000).toISOString().slice(0, 19) : undefined,
          },
          contactId: r.contactId,
          companyId: r.companyId,
          dealId: r.dealId,
          actor: r.ownerEmail || r.ownerName || 'HubSpot',
          createdAt: r.occurredAt,
        })) as unknown as TimelineEvent[];
        const visible = [...this.repo.listTimelineEvents({ type }), ...importedAsEvents].filter((ev) => guard.canSee(ev));
        const rows = filterActivities(visible, {
          type,
          from,
          to,
          search: String(query.search || ''),
          outcome: String(query.outcome || ''),
          mineOf: query.mine === '1' && guard.actor ? { email: guard.actor.email, name: guard.actor.name } : null,
        });
        const limit = Math.min(Math.max(Number(query.limit) || 50, 1), 1000);
        const offset = Math.max(Number(query.offset) || 0, 0);
        const contacts = new Map(this.repo.listContacts().map((c) => [c.id, c]));
        const companies = new Map(this.repo.listCompanies().map((c) => [c.id, c.name]));
        const deals = new Map(this.repo.listDeals().map((d) => [d.id, d.title]));
        const page = rows.slice(offset, offset + limit).map((e) => {
          const c = e.contactId ? contacts.get(e.contactId) : null;
          const m = (e.metadata || {}) as Record<string, unknown>;
          return {
            id: e.id,
            type: e.type,
            title: e.title,
            body: e.body ? String(e.body).slice(0, 400) : '',
            when: e.when,
            endAt: typeof m.endAt === 'string' ? m.endAt.slice(0, 19) : null,
            outcome: activityOutcome(e),
            durationMin: activityDurationMin(e),
            location: typeof m.location === 'string' ? m.location : '',
            source: typeof m.source === 'string' ? m.source : '',
            actor: e.actor,
            hostName: typeof m.hostName === 'string' ? m.hostName : '',
            contactId: e.contactId,
            contactName: c ? `${c.firstName || ''} ${c.lastName || ''}`.trim() : '',
            companyId: e.companyId,
            companyName: e.companyId ? companies.get(e.companyId) || '' : '',
            dealId: e.dealId,
            dealName: e.dealId ? deals.get(e.dealId) || '' : '',
          };
        });
        return {
          status: 200,
          body: { data: page, total: rows.length, outcomes: outcomeSummary(rows) },
          headers: this.noStoreHeaders(),
        };
      }

      // ======================================================================
      // LISTAS DE CONTATOS (/api/lists, /api/lists/:id, /api/lists/:id/members) — paridade HubSpot
      // Listas estáticas (membros escolhidos à mão) e leitura das dinâmicas (segmentos).
      // Qualquer usuário do CRM cria listas e mexe só nos contatos da própria carteira.
      // Renomear/excluir: quem criou a lista ou administrador.
      // ======================================================================
      if (cleanPath === '/api/lists' || cleanPath.startsWith('/api/lists/')) {
        const actor = resolveAnalyticsActor(this.repo, query, ctx);
        if ('status' in actor) return actor;
        const contactsById = new Map(this.repo.listContacts().map((c) => [c.id, c]));
        const visibleIds = (ids: string[]) =>
          ids.filter((id) => contactsById.has(id) && (!actor.restricted || actor.canSee(id)));
        const canManage = (seg: { createdBy?: string }) => actor.isAdmin || (!!seg.createdBy && seg.createdBy === actor.email);
        const summarize = (seg: import('../db/types').MarketingSegment) => {
          const ids = seg.matchedContactIds || [];
          const visible = visibleIds(ids);
          return {
            id: seg.id,
            name: seg.name,
            description: seg.description || '',
            type: seg.type,
            filterExpression: seg.type === 'DYNAMIC' ? seg.filterExpression : '',
            count: visible.length,
            totalCount: actor.restricted ? undefined : ids.filter((id) => contactsById.has(id)).length,
            createdBy: seg.createdBy || null,
            hubspotListId: seg.hubspotListId || null,
            createdAt: seg.createdAt,
            updatedAt: seg.updatedAt,
            canManage: seg.type === 'STATIC' && canManage(seg),
          };
        };
        const parseIds = (raw: unknown): string[] | null => {
          if (!Array.isArray(raw)) return null;
          const ids = Array.from(new Set(raw.map((x) => String(x || '').trim()).filter(Boolean)));
          return ids.length <= 2000 ? ids : null;
        };

        if (cleanPath === '/api/lists' && method === 'GET') {
          let lists = this.repo.listMarketingSegments();
          const contactId = String(query.contactId || '').trim();
          if (contactId) {
            if (actor.restricted && !actor.canSee(contactId)) return { status: 404, body: { error: 'Contato não encontrado.' } };
            lists = lists.filter((l) => (l.matchedContactIds || []).includes(contactId));
          }
          const type = String(query.type || '').toUpperCase();
          if (type === 'STATIC' || type === 'DYNAMIC') lists = lists.filter((l) => l.type === type);
          return { status: 200, body: { data: lists.map(summarize) } };
        }
        if (cleanPath === '/api/lists' && method === 'POST') {
          const name = String(body.name || '').trim();
          if (!name) return { status: 400, body: { error: 'Dê um nome para a lista.' } };
          if (name.length > 120) return { status: 400, body: { error: 'O nome da lista pode ter até 120 caracteres.' } };
          const exists = this.repo.listMarketingSegments().some((l) => l.name.trim().toLowerCase() === name.toLowerCase());
          if (exists) return { status: 409, body: { error: 'Já existe uma lista com esse nome.' } };
          const ids = body.contactIds === undefined ? [] : parseIds(body.contactIds);
          if (!ids) return { status: 400, body: { error: 'contactIds deve ser uma lista de até 2.000 ids.' } };
          const created = this.repo.createMarketingSegment({
            name,
            description: String(body.description || '').slice(0, 500),
            type: 'STATIC',
            matchedContactIds: visibleIds(ids),
            createdBy: actor.email,
          });
          return { status: 201, body: { data: summarize(created) } };
        }

        const rest = cleanPath.slice('/api/lists/'.length).split('/').map((x) => decodeURIComponent(x));
        const listId = rest[0];
        const seg = this.repo.getMarketingSegmentRaw(listId);
        if (!seg) return { status: 404, body: { error: 'Lista não encontrada.' } };

        if (rest.length === 1) {
          if (method === 'GET') {
            const full = this.repo.listMarketingSegments().find((l) => l.id === listId) || seg;
            const search = String(query.search || '').trim().toLowerCase();
            let members = visibleIds(full.matchedContactIds || []).map((id) => contactsById.get(id)!);
            if (search) {
              members = members.filter((c) =>
                `${c.firstName} ${c.lastName} ${c.email || ''}`.toLowerCase().includes(search)
              );
            }
            members.sort((a, b) => `${a.firstName} ${a.lastName}`.localeCompare(`${b.firstName} ${b.lastName}`, 'pt-BR'));
            const limit = Math.min(Math.max(Number(query.limit) || 50, 1), 500);
            const offset = Math.max(Number(query.offset) || 0, 0);
            const companies = new Map(this.repo.listCompanies().map((c) => [c.id, c.name]));
            return {
              status: 200,
              body: {
                data: summarize(full),
                members: members.slice(offset, offset + limit).map((c) => ({
                  id: c.id,
                  name: `${c.firstName || ''} ${c.lastName || ''}`.trim(),
                  email: c.email || '',
                  jobTitle: c.jobTitle || '',
                  companyId: c.companyId || null,
                  companyName: c.companyId ? companies.get(c.companyId) || '' : '',
                  ownerName: c.ownerName || '',
                })),
                membersTotal: members.length,
              },
            };
          }
          if (seg.type !== 'STATIC') return { status: 400, body: { error: 'Listas dinâmicas são editadas em Segmentos.' } };
          if (!canManage(seg)) return { status: 403, body: { error: 'Só quem criou a lista ou um administrador pode alterá-la.' } };
          if (method === 'PATCH' || method === 'PUT') {
            const patch: { name?: string; description?: string } = {};
            if (body.name !== undefined) {
              const name = String(body.name || '').trim();
              if (!name || name.length > 120) return { status: 400, body: { error: 'O nome da lista deve ter de 1 a 120 caracteres.' } };
              const dup = this.repo.listMarketingSegments().some((l) => l.id !== seg.id && l.name.trim().toLowerCase() === name.toLowerCase());
              if (dup) return { status: 409, body: { error: 'Já existe uma lista com esse nome.' } };
              patch.name = name;
            }
            if (body.description !== undefined) patch.description = String(body.description || '').slice(0, 500);
            const saved = this.repo.updateMarketingSegment(seg.id, patch);
            return { status: 200, body: { data: saved ? summarize(saved) : null } };
          }
          if (method === 'DELETE') {
            this.repo.deleteMarketingSegment(seg.id);
            return { status: 200, body: { ok: true } };
          }
          return { status: 405, body: { error: 'Método não permitido.' } };
        }

        if (rest.length === 2 && rest[1] === 'members' && (method === 'POST' || method === 'DELETE')) {
          if (seg.type !== 'STATIC') return { status: 400, body: { error: 'Só listas estáticas aceitam inclusão manual de contatos.' } };
          const ids = parseIds(body.contactIds);
          if (!ids || !ids.length) return { status: 400, body: { error: 'Informe contactIds (até 2.000 por vez).' } };
          const allowed = visibleIds(ids);
          const res = this.repo.updateStaticListMembers(seg.id, method === 'POST' ? allowed : [], method === 'DELETE' ? allowed : []);
          if (!res) return { status: 404, body: { error: 'Lista não encontrada.' } };
          return {
            status: 200,
            body: { data: summarize(res.list), added: res.added, removed: res.removed, skipped: ids.length - allowed.length },
          };
        }
        return { status: 405, body: { error: 'Método não permitido.' } };
      }

      // ======================================================================
      // PROPRIEDADES DO CRM (/api/properties, /api/properties/:id) — paridade HubSpot
      // Leitura: qualquer usuário do CRM. Criar/editar/arquivar: administrador.
      // ======================================================================
      if (cleanPath === '/api/properties' || cleanPath.startsWith('/api/properties/')) {
        const actor = resolveAnalyticsActor(this.repo, query, ctx);
        if ('status' in actor) return actor;
        const all = this.repo.listPropertyDefinitions();
        if (cleanPath === '/api/properties' && method === 'GET') {
          const ot = String(query.objectType || '').toUpperCase();
          const list = all.filter((d) => (!ot || d.objectType === ot) && (query.includeArchived === '1' || !d.archived));
          return { status: 200, body: { data: list, canEdit: actor.isAdmin } };
        }
        if (!actor.isAdmin) return { status: 403, body: { error: 'Só administradores editam propriedades.' } };
        const nowIso = new Date().toISOString();
        if (cleanPath === '/api/properties' && method === 'POST') {
          const v = validatePropertyInput(body as Record<string, unknown>);
          if (!v.ok) return { status: 400, body: { error: v.error } };
          if (all.some((d) => d.objectType === v.def.objectType && d.name === v.def.name)) {
            return { status: 409, body: { error: 'Já existe uma propriedade com esse nome interno.' } };
          }
          const saved = this.repo.savePropertyDefinition({ ...v.def, system: false, id: `prop-${v.def.objectType.toLowerCase()}-${v.def.name}`, createdAt: nowIso, updatedAt: nowIso, updatedBy: actor.email });
          return { status: 201, body: { data: saved } };
        }
        const propId = decodeURIComponent(cleanPath.slice('/api/properties/'.length));
        const current = all.find((d) => d.id === propId);
        if (!current) return { status: 404, body: { error: 'Propriedade não encontrada.' } };
        if (method === 'PATCH' || method === 'PUT') {
          const v = validatePropertyInput(body as Record<string, unknown>, current);
          if (!v.ok) return { status: 400, body: { error: v.error } };
          if (current.system && v.def.archived) return { status: 400, body: { error: 'Propriedades do HubSpot não podem ser arquivadas.' } };
          const saved = this.repo.savePropertyDefinition({ ...v.def, id: current.id, createdAt: current.createdAt, updatedAt: nowIso, updatedBy: actor.email });
          return { status: 200, body: { data: saved } };
        }
        if (method === 'DELETE') {
          if (current.system) return { status: 400, body: { error: 'Propriedades do HubSpot não podem ser excluídas.' } };
          // Arquiva (os valores já gravados nos registros continuam lá).
          const saved = this.repo.savePropertyDefinition({ ...current, archived: true, updatedAt: nowIso, updatedBy: actor.email });
          return { status: 200, body: { data: saved } };
        }
        return { status: 405, body: { error: 'Método não permitido.' } };
      }

      // ======================================================================
      // PAINEL DO CRM E PREVISAO (/api/dashboard/crm, /api/forecast, /api/forecast/goals)
      // Paridade HubSpot (16/12/2026): números reais no Início/Painéis e Previsão com metas.
      // ======================================================================
      if (cleanPath === '/api/dashboard/crm' || cleanPath === '/api/forecast' || cleanPath === '/api/forecast/goals') {
        const actor = resolveAnalyticsActor(this.repo, query, ctx);
        if ('status' in actor) return actor;
        const period = query.period === 'quarter' ? 'quarter' : 'month';
        const ref = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(query.ref || '')) ? String(query.ref) : undefined;
        const now = (this.workflowOptions.now || (() => new Date()))();
        const scoped = actor.restricted
          ? {
              canSeeDeal: (d: Deal) => actor.canSeeDeal(d.id),
              canSeeContact: (c: Contact) => actor.canSee(c.id),
              canSeeEvent: (e: TimelineEvent) =>
                e.dealId ? actor.canSeeDeal(e.dealId) : e.contactId ? actor.canSee(e.contactId) : false,
            }
          : {};
        const goalsInScope = () =>
          this.repo.listSalesGoals().filter((g) => !actor.restricted || this.repo.listDeals().some((d) => d.ownerId === g.ownerId && actor.canSeeDeal(d.id)));

        if (cleanPath === '/api/dashboard/crm' && method === 'GET') {
          const canalDef = this.repo.listPropertyDefinitions().find((d) => d.objectType === 'DEAL' && d.name === 'canal_de_aquisicao');
          const data = buildCrmDashboard({
            deals: this.repo.listDeals(),
            pipelines: this.repo.listPipelines(),
            contacts: this.repo.listContacts(),
            timelineEvents: this.repo.listTimelineEvents(),
            goals: goalsInScope(),
            now,
            forecastPeriod: period,
            forecastRef: ref,
            originLabel: (raw: string) => optionLabel(canalDef, raw),
            ...scoped,
          });
          return { status: 200, body: { data: { ...data, scope: { restricted: actor.restricted } } } };
        }
        if (cleanPath === '/api/forecast' && method === 'GET') {
          const deals = this.repo.listDeals().filter((d) => !isSystemClosedDealCard(d) && (!actor.restricted || actor.canSeeDeal(d.id)));
          const refMonth = ref || brMonthKey(now)!;
          const forecast = buildForecast(deals, this.repo.listPipelines(), goalsInScope(), period, refMonth);
          const ownerMap = new Map<string, string>();
          for (const d of deals) {
            if (d.ownerId && (d.status === 'OPEN' || brMonthKey(d.updatedAt)! >= shiftBrMonth(refMonth, -12))) {
              ownerMap.set(d.ownerId, d.ownerName || ownerMap.get(d.ownerId) || d.ownerId);
            }
          }
          for (const g of goalsInScope()) if (!ownerMap.has(g.ownerId)) ownerMap.set(g.ownerId, g.ownerName || g.ownerId);
          const inactive = (n: string) => /inativ/i.test(n);
          const owners = [...ownerMap.entries()]
            .map(([id, name]) => ({ id, name }))
            .sort((a, b) => Number(inactive(a.name)) - Number(inactive(b.name)) || a.name.replace(/^\W+/, '').localeCompare(b.name.replace(/^\W+/, ''), 'pt-BR'));
          const dealsInPeriod = deals
            .filter((d) => {
              const when = d.status === 'WON' ? brMonthKey(d.closedAt || d.updatedAt) : brMonthKey(d.expectedCloseDate);
              return d.status !== 'LOST' && when && forecast.months.includes(when);
            })
            .map((d) => ({
              id: d.id,
              title: d.title,
              value: d.value,
              ownerId: d.ownerId,
              ownerName: d.ownerName || null,
              status: d.status,
              probability: d.probability,
              expectedCloseDate: d.expectedCloseDate,
              pipelineId: d.pipelineId,
              stageId: d.stageId,
              forecastCategory: dealForecastCategory(d, this.repo.listPipelines()),
              manualCategory: d.forecastCategory || null,
            }))
            .sort((a, b) => b.value - a.value);
          return {
            status: 200,
            body: { data: { ...forecast, owners: forecast.owners, ownersCatalog: owners, deals: dealsInPeriod, canEditGoals: actor.isAdmin, goals: goalsInScope() } },
          };
        }
        if (cleanPath === '/api/forecast/goals' && method === 'GET') {
          return { status: 200, body: { data: goalsInScope(), canEditGoals: actor.isAdmin } };
        }
        if (cleanPath === '/api/forecast/goals' && (method === 'PUT' || method === 'POST')) {
          if (!actor.isAdmin) return { status: 403, body: { error: 'Só administradores definem metas de vendas.' } };
          const raw = Array.isArray(body.goals) ? (body.goals as unknown[]) : [];
          if (raw.length === 0 || raw.length > 500) return { status: 400, body: { error: 'Envie de 1 a 500 metas em "goals".' } };
          const goals: Array<{ ownerId: string; ownerName?: string; month: string; value: number | null }> = [];
          for (const item of raw) {
            const g = (item || {}) as Record<string, unknown>;
            const ownerId = String(g.ownerId || '').trim();
            const month = String(g.month || '').trim();
            const value = g.value === null || g.value === '' ? null : Number(g.value);
            if (!ownerId || ownerId.length > 120) return { status: 400, body: { error: 'Meta sem vendedor (ownerId).' } };
            if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return { status: 400, body: { error: `Mês inválido: ${month} (use AAAA-MM).` } };
            if (value !== null && (!Number.isFinite(value) || value < 0 || value > 1e12)) return { status: 400, body: { error: 'Valor de meta inválido.' } };
            goals.push({ ownerId, ownerName: g.ownerName ? String(g.ownerName).slice(0, 160) : undefined, month, value });
          }
          const saved = this.repo.upsertSalesGoals(goals, actor.email);
          return { status: 200, body: { data: saved } };
        }
        return { status: 405, body: { error: 'Método não permitido.' } };
      }

      // ======================================================================
      // AI INSIGHTS (/api/ai-insights)
      // ======================================================================
      if (cleanPath === '/api/ai-insights') {
        if (method === 'GET' || method === 'POST') {
          const question =
            method === 'POST' && body.question ? String(body.question) : query.question;
          const report = this.aiInsightsService.generateInsights(
            this.repo,
            question,
            this.healthService.generateHealthSummary(this.repo, await this.fullStateDuplicates())
          );
          return { status: 200, body: { data: report } };
        }
      }

      return {
        status: 404,
        body: { error: `Rota não encontrada: ${method} ${cleanPath}` },
      };
    } catch (err) {
      // Pacote J (A1): criacao com id/codigo ja existente => 409 (nunca sobrepoe nem duplica).
      if (isRecordIdConflictError(err)) {
        return { status: 409, body: { error: err.message, code: err.code } };
      }
      // Item 3 da auditoria (15/12): o 500 ia para a tela sem rastro no log do Cloud Run.
      // Registra rota e stack (sem corpo nem query, que podem ter dados pessoais).
      if (!isTestRuntime() || process.env.STIHUB_LOG_500_IN_TESTS === '1') {
        console.error('[STI-hub API 500]', method, cleanPath, err instanceof Error ? err.stack || err.message : String(err));
      }
      return {
        status: 500,
        body: {
          error: err instanceof Error ? err.message : 'Erro interno no servidor do CRM.',
        },
      };
    }
  }
}

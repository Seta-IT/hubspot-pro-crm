'use client';

import { requestDelete } from './lib/list-delete-sync';
import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  Sparkles,
  Kanban,
  Users,
  ShieldCheck,
  Workflow as WorkflowIcon,
  FileCode2,
  Ticket,
  Search,
  RefreshCw,
  CheckCircle2,
  Database,
  ChevronRight,
  Receipt,
  Home,
} from 'lucide-react';

import OverviewAiCopilotTab from './components/OverviewAiCopilotTab';
import ForecastTab from './components/ForecastTab';
import ActivitiesHub from './components/ActivitiesHub';
import DealsKanbanTab, { EnrichedDeal, EnrichedPipeline } from './components/DealsKanbanTab';
import { formatPipelineDisplayName } from './lib/pipeline-display';
import ContactRecordPage from './components/contact-record/ContactRecordPage';
import { buildContactRecordHref, parseContactRecordDeepLink } from './lib/contact-record';
import CompanyRecordPage from './components/company-record/CompanyRecordPage';
import { buildCompanyRecordHref, parseCompanyRecordDeepLink } from './lib/company-record';
import ContactsCompaniesTab, {
  EnrichedCompanyItem,
  EnrichedContactItem,
} from './components/ContactsCompaniesTab';
import {
  countRecordUsage,
  formatRecordUsageText,
  parseRecordInUseResponse,
  recordUsageTotal,
} from '../modules/erp/record-in-use';
import DataHealthTab, { DuplicatesPayload } from './components/DataHealthTab';
import AutomationsSequencesTab from './components/AutomationsSequencesTab';
import FormsBuilderTab, { FormsSummary, HubSpotMigrationReport } from './components/FormsBuilderTab';
import ServiceDeskTab, { EnrichedServiceTicket, ServiceDeskKpis } from './components/ServiceDeskTab';
import ErpGestaoClickTab, { ErpOverviewPayload, GestaoClickMenuSection } from './components/ErpGestaoClickTab';
import { EnrichedEnrollment } from './components/SequencesSection';
import StiHubAdminRbacPanel from './components/StiHubAdminRbacPanel';
import { useErpConfigAccess } from './components/useErpConfigAccess';
import { pendingAccessHint } from './lib/hubspot-pending-ui';
import UserAccountModal from './components/UserAccountModal';
import HomeScreenPreferenceModal from './components/HomeScreenPreferenceModal';
import {
  HomeScreenId,
  getHomeScreen,
  isHomeScreenId,
  loadHomeScreenPreference,
  parseCrmDealDeepLink,
  parseHomeDeepLink,
  resolveInitialHomeScreen,
  saveHomeScreenPreference,
  shouldOfferHomeScreenChoice,
  systemHasAccess,
} from './lib/home-screen';
import { proposalFlowNavigation } from './lib/proposal-validity-return';
import {
  appliedNavFromLocation,
  canSyncAppLocation,
  locationFromNav,
  mergeAppLocationHref,
  parseAppLocation,
  type AppLocationRoute,
} from './lib/app-location';
import { loadClientIamUsersOverride, migrateClientIamStorage } from './lib/auth';
import { saveClientIamUserOverrideIfNewer } from './lib/iam-seal-cache';
import CrmSidebar, { CrmModuleId } from './components/CrmSidebar';
import SettingsHubPage from './components/SettingsHubPage';
import type { NavAccessContext, NavTarget } from './lib/hubspot-nav';
import { resolveActiveRbacUser, resolveNavModuleAccess, readSavedSessionUserId } from './lib/nav-access';
import type { MarketingHubSubView } from './components/MarketingAndSalesHubSuites';
import GlobalHeaderSearch, { SearchResultEntry } from './components/GlobalHeaderSearch';
import { resolveSearchOpenTarget } from './lib/global-search-open';
import { CrmEmailTemplate, StiHubRbacState, StiHubUserRecord } from '../db/types';
import { Settings, Menu, User, LogOut } from 'lucide-react';
import NotificationBell, { type NotificationLinkTarget } from './components/NotificationBell';
import { formatBRL } from './components/ui-helpers';
import { dealEditActorFromSession, dealSaveErrorMessage, DEAL_NOT_OWNER_MESSAGE, type DealEditActor } from './lib/deal-owner-edit';
import { canDeleteDealsFromPermissions, canEditCrmItemFromPermissions, canEditDealsFromPermissions, canViewCrmItemFromPermissions } from './lib/deal-sidebar-edit';
import { canDeleteCrmItemFromPermissions, canExportCrmDataFromUser } from './lib/crm-list';
import { canSendCrmEmailFromPermissions } from './lib/email-composer';
import ClientEmailComposerModal, { ClientEmailInitialPayload } from './components/ClientEmailComposerModal';
import AssistenteIaPanel from './components/AssistenteIaPanel';
import ChatInternoPanel from './components/ChatInternoPanel';
import { ALVO_SECAO_ERP } from './lib/assistente-chat-texto';
import {
  CRM_LISTING_URL,
  fetchAllTicketPages,
  fetchListingData,
  type CrmListingKey,
} from './lib/list-refresh';
import {
  loadDurableJournal,
  acknowledgeDurableJournal,
  stripEmojisDeep,
  mergeCompaniesWithJournal,
  mergeContactsWithJournal,
  mergeDealsWithJournal,
  mergeTicketsWithJournal,
  recordDeletedCompany,
  recordDeletedContact,
  recordDeletedDeal,
  recordTimelineEvent,
  recordUpsertedCompany,
  recordUpsertedContact,
  recordUpsertedDeal,
  recordUpsertedForm,
  recordUpsertedSequence,
  recordUpsertedTicket,
  recordUpsertedWorkflow,
} from './lib/durable-storage';
import { attachCompaniesToContacts, fetchAllContactPages } from './lib/contacts-pages';
import { TICKET_TRASH_TOAST } from './lib/setadesk-trash-copy';

import {
  AiInsightsReport,
  HiddenOpportunityItem,
} from '../modules/ai-insights/ai-insights-service';
import {
  AutoCleanResult,
  DataHealthSummaryReport,
} from '../modules/data-health/health-service';
import {
  EmailSequence,
  FormSubmission,
  LifecycleStage,
  SequenceStep,
  ServiceTicket,
  TicketCategory,
  TicketChannel,
  TicketPriority,
  TicketStatus,
  WebForm,
  WebFormField,
  WebFormTargetType,
  Workflow,
  WorkflowExecution,
  WorkflowStep,
  WorkflowTriggerType,
} from '../db/types';

type ActiveModule =
  | 'OVERVIEW_AI'
  | 'DEALS_KANBAN'
  | 'CONTACTS_COMPANIES'
  | 'SERVICE_DESK'
  | 'MARKETING_FORMS'
  | 'ERP_GESTAOCLICK'
  | 'DATA_HEALTH'
  | 'AUTOMATIONS'
  | 'ADMIN_RBAC'
  | 'SETTINGS_HUB';

export default function HubSpotProCrmApp() {
  const [activeModule, setActiveModule] = useState<ActiveModule>('OVERVIEW_AI');
  const activeModuleRef = useRef<ActiveModule>('OVERVIEW_AI');
  activeModuleRef.current = activeModule;
  const [loadingAll, setLoadingAll] = useState(true);
  const [askingAi, setAskingAi] = useState(false);
  const [globalSearch, setGlobalSearch] = useState('');
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [initialContactIdForDrawer, setInitialContactIdForDrawer] = useState<string | null>(null);
  /** Página completa do contato (URL própria: ?tela=CRM_CONTACT_RECORD&contato=<id>). */
  const [contactRecordId, setContactRecordId] = useState<string | null>(null);
  /** Página completa da empresa (URL própria: ?tela=CRM_COMPANY_RECORD&empresa=<id>). */
  const [companyRecordId, setCompanyRecordId] = useState<string | null>(null);
  const [initialCompanyIdForModal, setInitialCompanyIdForModal] = useState<string | null>(null);
  const [initialCompanyDetailId, setInitialCompanyDetailId] = useState<string | null>(null);
  const [initialDealIdForDrawer, setInitialDealIdForDrawer] = useState<string | null>(null);
  const [initialTicketIdForDrawer, setInitialTicketIdForDrawer] = useState<string | null>(null);
  const [contactsNavTrigger, setContactsNavTrigger] = useState<number>(0);
  const [erpNavigationTrigger, setErpNavigationTrigger] = useState<number>(0);
  const [erpTargetEntity, setErpTargetEntity] = useState<{ type: string; id: string; query?: string } | null>(null);
  const [selectedPipelineId, setSelectedPipelineId] = useState<string>('pipe-enterprise-b2b');
  const [erpData, setErpData] = useState<ErpOverviewPayload | null>(null);
  const [erpInitialSection, setErpInitialSection] = useState<GestaoClickMenuSection>('INICIO');
  const [autoOpenNewProposalTrigger, setAutoOpenNewProposalTrigger] = useState<number>(0);
  const [prefillProposalDeal, setPrefillProposalDeal] = useState<EnrichedDeal | null>(null);
  const [contactsInitialSubView, setContactsInitialSubView] = useState<'CONTACTS' | 'COMPANIES' | 'TASKS'>('CONTACTS');
  /** Paridade HubSpot (16/12): Início ou Previsão dentro do módulo OVERVIEW_AI. */
  const [overviewSubView, setOverviewSubView] = useState<'HOME' | 'FORECAST' | 'CALLS' | 'MEETINGS' | 'CALENDAR'>('HOME');
  const [marketingSubView, setMarketingSubView] = useState<MarketingHubSubView>('CAMPAIGNS_ROI');
  const [marketingEmailsCount, setMarketingEmailsCount] = useState<number>(0);
  const [dataHealthScope, setDataHealthScope] = useState<'CRM' | 'ERP'>('CRM');
  const [lastCrmSubModule, setLastCrmSubModule] = useState<CrmModuleId>('DEALS_KANBAN');
  const [crmMobileDrawerOpen, setCrmMobileDrawerOpen] = useState(false);
  const [crmSidebarCollapsed, setCrmSidebarCollapsed] = useState(false);
  const [serviceDeskInitialTab, setServiceDeskInitialTab] = useState<"OPERATIONS" | "DASHBOARD_CHAMADOS" | "DATA_HEALTH_CHAMADOS">("OPERATIONS");
  const [serviceDeskNavTrigger, setServiceDeskNavTrigger] = useState<number>(0);
  const [openNewTicketTrigger, setOpenNewTicketTrigger] = useState<number>(0);
  const [openNewDealTrigger, setOpenNewDealTrigger] = useState<number>(0);
  const [adminInitialSubView, setAdminInitialSubView] = useState<'USERS_RBAC' | 'COMPANY_EMITTER' | 'CERTIFICATE_A1' | 'ERP_GENERAL_SETTINGS' | 'CERTIFICATE_SERIES' | 'EMAIL_TEMPLATES' | 'EMAIL_MAILBOXES' | 'CUSTOM_PROPERTIES' | 'DAILY_SYNC_LOGS' | 'MIGRATION_CHECKLIST' | 'SUBDOMAIN_SECURITY'>('USERS_RBAC');
  const [globalEmailModal, setGlobalEmailModal] = useState<ClientEmailInitialPayload | null>(null);
  const [rbacState, setRbacState] = useState<StiHubRbacState | null>(null);
  const [emailTemplatesState, setEmailTemplatesState] = useState<CrmEmailTemplate[]>([]);
  const [activeRbacUser, setActiveRbacUser] = useState<StiHubUserRecord | null>(null);
  const [authSession, setAuthSession] = useState<{
    resolved: boolean;
    data: {
      authenticated: boolean;
      moduleAccess?: { crm?: boolean; erp?: boolean; chamados?: boolean } | null;
      enabledModules?: string[] | null;
      user?: StiHubUserRecord | null;
    } | null;
  }>({ resolved: false, data: null });
  // Central de Administração: só admin com 2FA (sessão do servidor + matriz rbac.ts). null = carregando => oculto.
  const adminCentralAccess = useErpConfigAccess(activeRbacUser?.id ?? null);
  const canOpenAdminCentralUi = adminCentralAccess?.isAdmin === true;
  // CCE-5: dica de RBAC para o painel de pendentes de importação (o servidor sempre decide).
  const hubspotPendingAccess = useMemo(
    () => pendingAccessHint(activeRbacUser, adminCentralAccess ? adminCentralAccess.isAdmin === true : null),
    [activeRbacUser, adminCentralAccess]
  );
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [showUserAccountModal, setShowUserAccountModal] = useState(false);
  const [showHomeScreenModal, setShowHomeScreenModal] = useState(false);
  const [homeScreenPreference, setHomeScreenPreference] = useState<HomeScreenId | null>(null);
  const homeScreenAppliedForUserRef = useRef<string | null>(null);
  const [homeScreenResolved, setHomeScreenResolved] = useState(false);
  const [erpCurrentSection, setErpCurrentSection] = useState<GestaoClickMenuSection>('INICIO');
  const [serviceDeskCurrentTab, setServiceDeskCurrentTab] = useState<'OPERATIONS' | 'DASHBOARD_CHAMADOS' | 'DATA_HEALTH_CHAMADOS'>('OPERATIONS');
  const [erpInitialSubId, setErpInitialSubId] = useState<string>('INICIO');
  const [erpCurrentSubId, setErpCurrentSubId] = useState<string>('INICIO');
  const [settingsItemId, setSettingsItemId] = useState<string>('pref-geral');
  const [settingsReturnModule, setSettingsReturnModule] = useState<ActiveModule>('OVERVIEW_AI');
  const [erpListSearch, setErpListSearch] = useState<string>('');
  const [erpListStatus, setErpListStatus] = useState<string>('TODOS');

  // Real-Time API States
  const [aiReport, setAiReport] = useState<AiInsightsReport | null>(null);
  const [pipelines, setPipelines] = useState<EnrichedPipeline[]>([]);
  const [deals, setDeals] = useState<EnrichedDeal[]>([]);
  const [dealsForecast, setDealsForecast] = useState({
    totalOpenValue: 0,
    weightedOpenValue: 0,
    closedWonValue: 0,
    rottingDealsCount: 0,
  });
  const [contacts, setContacts] = useState<EnrichedContactItem[]>([]);
  // Revisão Nova: contadores usam o total informado pelo bootstrap até os contatos carregarem.
  const [contactsTotal, setContactsTotal] = useState<number | null>(null);
  const [contactsLoadedOnce, setContactsLoadedOnce] = useState(false);
  const [contactsLoadWarning, setContactsLoadWarning] = useState<string | null>(null);
  const [companies, setCompanies] = useState<EnrichedCompanyItem[]>([]);
  const companiesRef = useRef<EnrichedCompanyItem[]>([]);
  companiesRef.current = companies;
  const [healthSummary, setHealthSummary] = useState<DataHealthSummaryReport | null>(null);
  const [duplicates, setDuplicates] = useState<DuplicatesPayload | null>(null);
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [workflowExecutions, setWorkflowExecutions] = useState<WorkflowExecution[]>([]);
  const [sequences, setSequences] = useState<EmailSequence[]>([]);
  const [enrollments, setEnrollments] = useState<EnrichedEnrollment[]>([]);

  // Phase 3 States: Web Forms & Service Desk Tickets
  const [webForms, setWebForms] = useState<WebForm[]>([]);
  const [formSubmissions, setFormSubmissions] = useState<FormSubmission[]>([]);
  const [formsSummary, setFormsSummary] = useState<FormsSummary>({
    totalForms: 0,
    activeForms: 0,
    totalViews: 0,
    totalSubmissions: 0,
    avgConversionRate: 0,
  });
  const [tickets, setTickets] = useState<EnrichedServiceTicket[]>([]);
  const [ticketKpis, setTicketKpis] = useState<ServiceDeskKpis>({
    totalTickets: 0,
    openCount: 0,
    criticalCount: 0,
    onTrackCount: 0,
    atRiskCount: 0,
    breachedCount: 0,
    slaComplianceRate: 100,
    avgFirstResponseMinutes: 0,
    avgCsat: 0,
  });

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage((prev) => (prev === msg ? null : prev));
    }, 4500);
  };

  const fetchAllCrmData = useCallback(async (customAiQuestion?: string) => {
    try {
      const reconcileJournal = loadDurableJournal();
      const res = await fetch('/api/bootstrap', {
        method: 'POST',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reconcileJournal,
          question: customAiQuestion,
        }),
      });

      if (res.ok) {
        const json = await res.json();
        // Lote 1-b (c): servidor confirmou que gravou o journal => limpa o que foi enviado.
        if (json?.reconciliation?.journalAck === true) acknowledgeDurableJournal(reconcileJournal);
        const d = stripEmojisDeep(json.data);
        if (d) {
          if (d.aiReport) setAiReport(d.aiReport);
          if (d.pipelines) setPipelines(d.pipelines);
          const mergedCompanies = mergeCompaniesWithJournal(d.companies || []);
          // CCE-2: o bootstrap não traz mais contatos; carrega em páginas de GET /api/contacts.
          // Perf 15/12: não baixa mais os ~8,1 mil contatos em segundo plano. A lista de Contatos já
          // é paginada no servidor; a lista completa só é carregada quando uma tela que a usa abre
          // (ver efeito abaixo).
          if (typeof d.contactsTotal === 'number') setContactsTotal(d.contactsTotal);
          const mergedDeals = mergeDealsWithJournal(d.deals || []);
          const mergedTickets = mergeTicketsWithJournal(d.tickets || []);

          setCompanies(mergedCompanies);
          setDeals(mergedDeals);
          if (d.dealsForecast) setDealsForecast(d.dealsForecast);
          if (d.healthSummary) setHealthSummary(d.healthSummary);
          if (d.duplicates) setDuplicates(d.duplicates);
          if (d.workflows) setWorkflows(d.workflows);
          if (d.workflowExecutions) setWorkflowExecutions(d.workflowExecutions);
          if (d.sequences) setSequences(d.sequences);
          if (d.enrollments) setEnrollments(d.enrollments);
          if (d.webForms) setWebForms(d.webForms);
          if (d.formSubmissions) setFormSubmissions(d.formSubmissions);
          if (d.formsSummary) setFormsSummary(d.formsSummary);
          if (Array.isArray(d.marketingEmails)) setMarketingEmailsCount(d.marketingEmails.length);
          setTickets(mergedTickets);
          if (d.ticketKpis) setTicketKpis(d.ticketKpis);
          if (d.erp) setErpData(d.erp);
          if (d.emailTemplates) setEmailTemplatesState(d.emailTemplates);
          if (d.rbac) {
            setRbacState(d.rbac);
            // HOTFIX 29/10: o usuario ativo vem da SESSAO real (cookie HttpOnly), nunca de users[0].
            let sessionPayload: (typeof authSession)['data'] = null;
            try {
              const sr = await fetch('/api/auth/session', { credentials: 'same-origin', cache: 'no-store' });
              const sj = sr.ok ? await sr.json() : null;
              if (sj?.data?.authenticated === true) {
                sessionPayload = sj.data;
              } else if (sj?.data) {
                sessionPayload = { authenticated: false };
              }
            } catch {
              sessionPayload = null;
            }
            if (sessionPayload) {
              setAuthSession({ resolved: true, data: sessionPayload });
              setDealEditActor(dealEditActorFromSession(sessionPayload));
            } else {
              setAuthSession((prev) => (prev.resolved ? prev : { resolved: true, data: null }));
            }
            const sessionUser = sessionPayload?.authenticated ? (sessionPayload.user ?? null) : null;
            setActiveRbacUser((prev) =>
              resolveActiveRbacUser({
                users: d.rbac.users,
                sessionUserId: sessionUser?.id || null,
                sessionEmail: sessionUser?.email || null,
                sessionUser,
                prev,
                savedUserId: readSavedSessionUserId(),
              })
            );
          }
        }
      }
    } finally {
      setLoadingAll(false);
    }
  }, []);

  // Revisão CISO M2 + Nova: falha (403, rede, lista parcial) mantém os contatos já carregados e mostra aviso.
  // Revisão CISO N1: contador de sequência; só a chamada mais recente aplica o resultado.
  const contactsLoadSeq = useRef(0);
  const contactsLoadedOnceRef = useRef(false);
  const [contactsRevision, setContactsRevision] = useState(0);
  // Perf 15/12: telas que ainda usam a lista completa de contatos em memoria (seletores, busca
  // global, saúde dos dados). A lista de Contatos em si e paginada no servidor.
  const contactsFullListNeeded =
    activeModule === 'DEALS_KANBAN' ||
    activeModule === 'SERVICE_DESK' ||
    activeModule === 'ERP_GESTAOCLICK' ||
    activeModule === 'AUTOMATIONS' ||
    activeModule === 'DATA_HEALTH' ||
    (activeModule === 'CONTACTS_COMPANIES' && (contactsInitialSubView === 'TASKS' || Boolean(contactRecordId) || Boolean(companyRecordId)));
  useEffect(() => {
    // Perf 18/12/2026: a lista completa (~8 mil contatos, 17 páginas) só começa depois da carga
    // inicial. Antes as páginas disputavam o servidor com o /api/bootstrap e a tela (ex.: ERP,
    // "Carregando STI HUB ERP...") esperava mais.
    if (loadingAll || !contactsFullListNeeded || contactsLoadedOnceRef.current) return;
    void loadContactsInBackground();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contactsFullListNeeded, activeModule, loadingAll]);
  const loadContactsInBackground = useCallback(async (): Promise<boolean> => {
    const my = ++contactsLoadSeq.current;
    let pages: Awaited<ReturnType<typeof fetchAllContactPages>>;
    try {
      pages = await fetchAllContactPages();
    } catch {
      pages = { ok: false, status: 0, data: [], total: 0 };
    }
    if (my !== contactsLoadSeq.current) return false; // resposta fora de ordem: há uma carga mais recente
    if (!pages.ok) {
      // 16/12: no Desk Service, quem nao tem permissao de contatos (ex.: tecnico so com Chamados)
      // nao precisa de aviso amarelo; a fila funciona sem a lista completa de contatos.
      if (pages.status === 403 && activeModuleRef.current === 'SERVICE_DESK') return false;
      // Revisão CISO N4: na primeira carga não existe lista anterior.
      const mantido = contactsLoadedOnceRef.current ? 'A lista anterior foi mantida' : 'Os contatos ainda não foram carregados';
      setContactsLoadWarning(
        pages.status === 403
          ? `Não foi possível carregar os contatos (sem permissão). ${mantido}.`
          : `Não foi possível carregar todos os contatos. ${mantido}; tente atualizar.`
      );
      return false;
    }
    setContacts(
      mergeContactsWithJournal(
        attachCompaniesToContacts(pages.data, companiesRef.current) as EnrichedContactItem[],
        companiesRef.current
      )
    );
    setContactsTotal(pages.total);
    contactsLoadedOnceRef.current = true;
    setContactsLoadedOnce(true);
    setContactsLoadWarning(null);
    return true;
  }, []);

  const refreshCrmListing = useCallback(async (key: CrmListingKey): Promise<boolean> => {
    if (key === 'tickets') {
      const full = await fetchAllTicketPages<EnrichedServiceTicket>();
      if (!full.ok) return false;
      setTickets(mergeTicketsWithJournal(full.data));
      if (full.raw && full.raw.kpis) {
        setTicketKpis(full.raw.kpis as ServiceDeskKpis);
      }
      return true;
    }
    if (key === 'contacts') {
      // Perf 15/12: a lista paginada no servidor recarrega pelo refreshKey; a lista completa em
      // memoria so e recarregada se alguma tela ja a pediu.
      setContactsRevision((n) => n + 1);
      if (!contactsLoadedOnceRef.current) return true;
      return loadContactsInBackground();
    }
    const result = await fetchListingData(CRM_LISTING_URL[key]);
    if (!result.ok) return false;
    if (key === 'companies') {
      setCompanies(mergeCompaniesWithJournal(result.data as EnrichedCompanyItem[]));
      return true;
    }
    if (key === 'deals') {
      setDeals(mergeDealsWithJournal(result.data as EnrichedDeal[]));
      if (result.raw && result.raw.forecast) {
        setDealsForecast(result.raw.forecast as typeof dealsForecast);
      }
      return true;
    }
    return false;
  }, []);

  useEffect(() => {
    // Pacote E: migracao transparente do cache IAM (sem senha/hash em texto no navegador).
    migrateClientIamStorage();
    fetchAllCrmData();
  }, [fetchAllCrmData]);

  // Resolve a sessão cedo para o menu não ficar vazio à espera do /api/bootstrap.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const sr = await fetch('/api/auth/session', { credentials: 'same-origin', cache: 'no-store' });
        const sj = sr.ok ? await sr.json() : null;
        if (cancelled) return;
        const data = sj?.data ?? null;
        if (data?.authenticated === true && data.user) {
          setAuthSession({ resolved: true, data });
          setDealEditActor((prev) => prev ?? dealEditActorFromSession(data));
          setActiveRbacUser((prev) => prev ?? data.user);
        } else if (sr.ok) {
          setAuthSession({ resolved: true, data: { authenticated: false } });
        }
        // Resposta não-OK: mantém pending; o bootstrap ainda pode resolver a sessão.
      } catch {
        // Mantém pending: o bootstrap ainda pode resolver a sessão.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // ==========================================================================
  // API ACTION HANDLERS (WITH DURABLE JOURNAL & OPTIMISTIC STATE)
  // ==========================================================================

  const handleAskAiQuestion = async (question: string) => {
    setAskingAi(true);
    try {
      const res = await fetch('/api/ai-insights', {
        method: 'POST',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question, _reconcileJournal: loadDurableJournal() }),
      });
      if (res.ok) {
        const json = await res.json();
        setAiReport(json.data);
      }
    } finally {
      setAskingAi(false);
    }
  };

  const handleConvertOpportunityToDeal = async (opp: HiddenOpportunityItem) => {
    const payload = {
      title: `${opp.companyName || opp.name} - Expansão Comercial Enterprise`,
      value: opp.estimatedDealValue || 185000,
      stageId: 'stage-sql',
      contactId: opp.entityType === 'CONTACT' ? opp.entityId : null,
      companyId: opp.entityType === 'COMPANY' ? opp.entityId : null,
    };
    const res = await fetch('/api/deals', {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, _reconcileJournal: loadDurableJournal() }),
    });
    if (res.ok) {
      const json = await res.json();
      if (json.data) recordUpsertedDeal(json.data);
      showToast(`Oportunidade "${payload.title}" convertida em negócio ativo no Kanban!`);
      await fetchAllCrmData();
      setActiveModule('DEALS_KANBAN');
    }
  };

  const handleRegisterQuickFollowUp = async (item: {
    dealId: string | null;
    contactId: string | null;
    title: string;
    channel: string;
    message: string;
  }) => {
    const type = item.channel === 'CALL' ? 'CALL' : item.channel === 'MEETING' ? 'MEETING' : 'EMAIL';
    const res = await fetch('/api/timeline', {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type,
        title: item.title,
        body: item.message,
        dealId: item.dealId,
        contactId: item.contactId,
      }),
    });
    if (res.ok) {
      const json = await res.json();
      if (json.data) recordTimelineEvent(json.data);
      showToast('Follow-up registrado na Timeline e SLA do negócio atualizado!');
      await fetchAllCrmData();
    }
  };

  const handleMoveDealStage = async (dealId: string, newStageId: string) => {
    const res = await fetch(`/api/deals/${dealId}`, {
      method: 'PATCH',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stageId: newStageId, _reconcileJournal: loadDurableJournal() }),
    });
    if (!res.ok) {
      const errJson = await res.json().catch(() => ({}));
      showToast(dealSaveErrorMessage(res.status, errJson, 'Não foi possível mudar a etapa do negócio.'));
      await fetchAllCrmData();
      return false; // recusado (ex.: 403 DEAL_NOT_OWNER): a tela não aplica a etapa nova
    }
    if (res.ok) {
      const json = await res.json();
      if (json.data) recordUpsertedDeal(json.data);
      const wfCount = json.workflowExecutions?.length || 0;
      showToast(
        wfCount > 0
          ? `Estágio atualizado e ${wfCount} workflow(s) automático(s) executado(s)!`
          : 'Estágio e forecast atualizados em tempo real!'
      );
      await fetchAllCrmData();
    }
    return true;
  };

  const handleCreateDeal = async (payload: {
    title: string;
    value: number;
    stageId: string;
    pipelineId?: string;
    mrr?: number;
    contractMonths?: number;
    priority?: "ALTA" | "MEDIA" | "BAIXA";
    dealType?: "NEW_BUSINESS" | "LOCACAO_RECORRENTE" | "UPSELL_RENOVACAO";
    ownerName?: string;
    contactId?: string | null;
    companyId?: string | null;
    expectedCloseDate?: string | null;
    companyResolution?: { action: string; companyId?: string; withCompanyId?: string; confirmMissingCnpj?: boolean };
  }) => {
    const res = await fetch('/api/deals', {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, _reconcileJournal: loadDurableJournal() }),
    });
    if (!res.ok) {
      const errJson = await res.json().catch(() => ({}));
      // Com escolha de empresa (modal de sugestão), o erro aparece só no modal: sem toast duplicado.
      if (!payload.companyResolution) showToast(`Erro ao criar negócio: ${errJson.error || res.statusText}`);
      throw new Error(errJson.error || 'Falha ao criar negócio');
    }
    const json = await res.json();
    if (json.data) recordUpsertedDeal(json.data);
    showToast(`Novo negócio "${payload.title}" adicionado ao funil!`);
    await fetchAllCrmData();
  };

  const handleUpdateDeal = async (
    dealId: string,
    patch: Record<string, unknown>,
    options?: { silent?: boolean }
  ) => {
    const res = await fetch(`/api/deals/${dealId}`, {
      method: 'PATCH',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...patch, _reconcileJournal: loadDurableJournal() }),
    });
    if (!res.ok) {
      const errJson = await res.json().catch(() => ({}));
      const msg = dealSaveErrorMessage(res.status, errJson, res.statusText || 'Falha ao atualizar o negócio');
      if (!options?.silent) showToast(msg === DEAL_NOT_OWNER_MESSAGE ? msg : `Erro ao atualizar negócio: ${msg}`);
      throw new Error(msg);
    }
    const json = await res.json();
    if (json.data) recordUpsertedDeal(json.data);
    if (!options?.silent) showToast('Negócio atualizado com sucesso!');
    await fetchAllCrmData();
  };

  const handleDeleteDeal = async (dealId: string) => {
    const outcome = await requestDelete(`/api/deals/${dealId}`, 'Não foi possível excluir o negócio.');
    if (!outcome.ok) {
      // Falhou: o negócio continua na lista e o motivo aparece.
      showToast(outcome.kind === 'error' && outcome.code === 'DEAL_NOT_OWNER' ? DEAL_NOT_OWNER_MESSAGE : outcome.message);
      return;
    }
    recordDeletedDeal(dealId);
    setDeals((prev) => prev.filter((d) => d.id !== dealId));
    showToast('Negócio excluído do funil!');
    await fetchAllCrmData();
  };

  const handleAddDealNote = async (
    dealId: string,
    title: string,
    body: string,
    activityType: 'NOTE' | 'CALL' | 'MEETING' | 'EMAIL' | 'TASK' = 'NOTE'
  ) => {
    const res = await fetch('/api/timeline', {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: activityType || 'NOTE',
        title,
        body,
        dealId,
      }),
    });
    if (res.ok) {
      const json = await res.json();
      if (json.data) recordTimelineEvent(json.data);
      showToast('Atividade registrada na timeline do negócio!');
      await fetchAllCrmData();
    }
  };

  const handleCreateContact = async (payload: {
    email?: string;
    firstName: string;
    lastName?: string;
    phone?: string;
    jobTitle?: string;
    department?: string;
    lifecycleStage?: LifecycleStage;
    buyingRole?: string;
    ownerName?: string;
    isUnworked?: boolean;
    companyId?: string;
    companyName?: string;
  }): Promise<EnrichedContactItem> => {
    const res = await fetch('/api/contacts', {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...payload,
        _reconcileJournal: loadDurableJournal(),
      }),
    });
    if (!res.ok) {
      const errJson = await res.json().catch(() => ({}));
      const msg = errJson.error || 'Erro ao salvar contato.';
      showToast(`Alerta: ${msg}`);
      throw new Error(msg);
    }

    const json = await res.json();
    const created: EnrichedContactItem = json.data;
    recordUpsertedContact(created);
    if (created.company) {
      recordUpsertedCompany(created.company);
    }

    // Immediate optimistic update so the new contact is at index 0 right away
    setContacts((prev) => [created, ...prev.filter((c) => c.id !== created.id)]);

    const wfCount = json.workflowExecutions?.length || 0;
    showToast(
      `Contato "${`${created.firstName} ${created.lastName || ''}`.trim()}" salvo com sucesso e disponível na busca (${wfCount} workflow(s) disparado(s))!`
    );
    await fetchAllCrmData();
    return created;
  };

  const handleUpdateContact = async (contactId: string, patch: Record<string, unknown>) => {
    const res = await fetch(`/api/contacts/${contactId}`, {
      method: 'PATCH',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...patch, _reconcileJournal: loadDurableJournal() }),
    });
    if (!res.ok) {
      const errJson = await res.json().catch(() => ({}));
      showToast(`Alerta: ${errJson.error || 'Erro ao atualizar contato.'}`);
      throw new Error(errJson.error || 'Erro ao atualizar contato');
    }
    const json = await res.json();
    if (json.data) {
      recordUpsertedContact(json.data);
      setContacts((prev) =>
        prev.map((c) => (c.id === contactId ? { ...c, ...json.data } : c))
      );
    }
    showToast('Contato atualizado e persistido com sucesso!');
    // Recarga completa em segundo plano: o "Salvando..." não espera o /api/bootstrap inteiro.
    void fetchAllCrmData();
  };

  const handleDeleteContact = async (contactId: string) => {
    const res = await fetch(`/api/contacts/${contactId}`, {
      method: 'DELETE',
      cache: 'no-store',
    });
    const json = await res.json().catch(() => null);
    const blocked = parseRecordInUseResponse(json);
    if (blocked) {
      showToast(blocked.usageText);
      throw new Error(blocked.usageText);
    }
    if (!res.ok) {
      showToast((json && json.error) || 'Não foi possível excluir o contato.');
      throw new Error('delete contact failed');
    }
    recordDeletedContact(contactId);
    setContacts((prev) => prev.filter((c) => c.id !== contactId));
    showToast('Contato excluído com sucesso!');
    await fetchAllCrmData();
  };

  const handleCreateCompany = async (payload: {
    name: string;
    domain?: string;
    cnpj?: string;
    industry?: string;
    size?: string;
    annualRevenue?: number;
    city?: string;
    state?: string;
    isTargetAccount?: boolean;
    icpTier?: "TIER_1" | "TIER_2" | "TIER_3" | null;
    ownerName?: string;
  }) => {
    const res = await fetch('/api/companies', {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, _reconcileJournal: loadDurableJournal() }),
    });
    if (!res.ok) {
      const errJson = await res.json().catch(() => ({}));
      showToast(`Alerta: ${errJson.error || 'Erro ao cadastrar empresa.'}`);
      throw new Error(errJson.error || 'Erro ao cadastrar empresa');
    }
    const json = await res.json();
    if (json.data) {
      recordUpsertedCompany(json.data);
      setCompanies((prev) => [json.data, ...prev.filter((c) => c.id !== json.data.id)]);
    }
    showToast(`Empresa "${payload.name}" cadastrada e persistida com sucesso!`);
    await fetchAllCrmData();
  };

  /** PATCH da empresa (uma implementação: lista, modal e página da empresa). Erro volta em `error`. */
  const patchCompany = async (companyId: string, patch: Record<string, unknown>): Promise<{ ok: boolean; error?: string }> => {
    const res = await fetch(`/api/companies/${encodeURIComponent(companyId)}`, {
      method: 'PATCH',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...patch, _reconcileJournal: loadDurableJournal() }),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) return { ok: false, error: (json && typeof json.error === 'string' && json.error) || 'Não foi possível salvar a empresa.' };
    if (json?.data) {
      recordUpsertedCompany(json.data);
      setCompanies((prev) =>
        prev.map((c) => (c.id === companyId ? { ...c, ...json.data } : c))
      );
    }
    showToast('Empresa atualizada com sucesso!');
    await fetchAllCrmData();
    return { ok: true };
  };
  const handleUpdateCompany = async (companyId: string, patch: Record<string, unknown>) => {
    await patchCompany(companyId, patch);
  };
  /** Página da empresa: mesma gravação, mas o erro (ex.: CNPJ inválido) aparece no campo. */
  const updateCompanyFromRecord = async (companyId: string, patch: Record<string, unknown>) => {
    const r = await patchCompany(companyId, patch);
    if (!r.ok) throw new Error(r.error);
  };

  const handleDeleteCompany = async (companyId: string) => {
    const res = await fetch(`/api/companies/${companyId}`, {
      method: 'DELETE',
      cache: 'no-store',
    });
    const json = await res.json().catch(() => null);
    const blocked = parseRecordInUseResponse(json);
    if (blocked) {
      showToast(blocked.usageText);
      throw new Error(blocked.usageText);
    }
    if (!res.ok) {
      showToast((json && json.error) || 'Não foi possível excluir a empresa.');
      throw new Error('delete company failed');
    }
    recordDeletedCompany(companyId);
    setCompanies((prev) => prev.filter((c) => c.id !== companyId));
    showToast('Empresa excluída com sucesso!');
    await fetchAllCrmData();
  };

  const handleEnrichContact = async (contactId: string) => {
    const res = await fetch('/api/enrichment/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contactId }),
    });
    if (res.ok) {
      const json = await res.json();
      await fetchAllCrmData();
      return {
        fieldsUpdated: json.data?.fieldsUpdated || [],
        domain: json.data?.domain || null,
        source: json.data?.source || null,
      };
    }
    return null;
  };

  const handleEnrichCompany = async (companyId: string) => {
    const res = await fetch('/api/enrichment/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ companyId }),
    });
    if (res.ok) {
      const json = await res.json();
      await fetchAllCrmData();
      return {
        fieldsUpdated: json.data?.fieldsUpdated || [],
        source: json.data?.source || null,
      };
    }
    return null;
  };

  const handleBatchEnrichAll = async () => {
    const res = await fetch('/api/enrichment/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    if (res.ok) {
      const json = await res.json();
      await fetchAllCrmData();
      return {
        enrichedCount: json.data?.enrichedCount ?? 0,
        totalScanned: json.data?.totalScanned ?? 0,
      };
    }
    return null;
  };

  const handleAddContactActivity = async (payload: {
    contactId: string;
    companyId?: string | null;
    type: 'NOTE' | 'CALL' | 'EMAIL' | 'MEETING' | 'TASK';
    title: string;
    body?: string;
  }) => {
    const res = await fetch('/api/timeline', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...payload,
      }),
    });
    if (res.ok) {
      showToast('Atividade registrada na Timeline do contato!');
      await fetchAllCrmData();
    }
  };

  const handleMergeDuplicate = async (params: {
    entityType: 'CONTACT' | 'COMPANY';
    primaryId: string;
    duplicateId: string;
    confirmMissingCnpj?: boolean;
  }) => {
    const res = await fetch('/api/data-health/merge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    if (res.ok) {
      showToast('Registros duplicados mesclados com sucesso sem perda de histórico!');
      await fetchAllCrmData();
    } else {
      const j = await res.json().catch(() => null);
      if (j?.error) showToast(String(j.error));
    }
  };

  const handleAutoClean = async (): Promise<AutoCleanResult | null> => {
    const res = await fetch('/api/data-health/auto-clean', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ minConfidence: 80, autoEnrich: true }),
    });
    if (res.ok) {
      const json = await res.json();
      showToast(
        `Higienização Automática concluída! Score Global subiu para ${json.data?.newHealthScore}/100!`
      );
      await fetchAllCrmData();
      return json.data as AutoCleanResult;
    }
    return null;
  };

  const handleToggleWorkflow = async (workflowId: string, isActive: boolean) => {
    const res = await fetch(`/api/workflows/${workflowId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isActive }),
    });
    if (res.ok) {
      const json = await res.json();
      if (json.data) recordUpsertedWorkflow(json.data);
      showToast(`Workflow ${isActive ? 'ativado' : 'pausado'} com sucesso!`);
      await fetchAllCrmData();
    }
  };

  const handleTriggerWorkflowTest = async (payload: {
    workflowId?: string;
    triggerType: WorkflowTriggerType;
    entityType: 'CONTACT' | 'COMPANY' | 'DEAL';
    entityId: string;
  }): Promise<WorkflowExecution[]> => {
    const res = await fetch('/api/workflows/trigger', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.ok) {
      const json = await res.json();
      showToast('Disparo de teste do Workflow executado com sucesso!');
      await fetchAllCrmData();
      return json.data || [];
    }
    return [];
  };

  const handleCreateWorkflow = async (payload: {
    name: string;
    description: string;
    triggerType: WorkflowTriggerType;
    steps: WorkflowStep[];
  }) => {
    const res = await fetch('/api/workflows', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.ok) {
      const json = await res.json();
      if (json.data) recordUpsertedWorkflow(json.data);
      showToast(`Novo workflow "${payload.name}" criado e ativado!`);
      await fetchAllCrmData();
    }
  };

  const handleEnrollContactSequence = async (payload: {
    sequenceId: string;
    contactId: string;
    dealId?: string | null;
  }) => {
    const res = await fetch('/api/sequences', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'ENROLL', ...payload }),
    });
    if (res.ok) {
      showToast('Contato inscrito na cadência e Passo 1 enviado!');
      await fetchAllCrmData();
    }
  };

  const handleAdvanceSequenceStep = async (enrollmentId: string) => {
    const res = await fetch('/api/sequences', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'ADVANCE_STEP', enrollmentId }),
    });
    if (res.ok) {
      showToast('Cadência avançada para o próximo passo!');
      await fetchAllCrmData();
    }
  };

  const handleSequenceInteraction = async (payload: {
    enrollmentId: string;
    action: 'OPEN' | 'CLICK' | 'REPLY';
    replySnippet?: string;
  }) => {
    const res = await fetch('/api/sequences', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.ok) {
      const json = await res.json();
      if (payload.action === 'REPLY') {
        showToast('Lead respondeu! Cadência pausada automaticamente (PAUSED_ON_REPLY)!');
      } else {
        showToast(`Evento ${payload.action} contabilizado nas métricas da cadência!`);
      }
      await fetchAllCrmData();
      return { autoPaused: Boolean(json.data?.autoPaused) };
    }
    return null;
  };

  const handleCreateSequence = async (payload: {
    name: string;
    description: string;
    category: 'OUTBOUND' | 'INBOUND_NURTURE' | 'FOLLOW_UP' | 'REENGAGEMENT';
    steps: SequenceStep[];
  }) => {
    const res = await fetch('/api/sequences', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.ok) {
      const json = await res.json();
      if (json.data) recordUpsertedSequence(json.data);
      showToast(`Cadência "${payload.name}" criada com sucesso!`);
      await fetchAllCrmData();
    }
  };

  // Phase 3 Handlers: Web Forms, Service Desk Tickets & HubSpot Migration
  const handleSubmitForm = async (payload: {
    formId: string;
    values: Record<string, string>;
  }) => {
    const res = await fetch('/api/forms/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.ok) {
      const json = await res.json();
      const contact = json.data?.contact;
      const deal = json.data?.deal;
      const ticket = json.data?.ticket;
      if (contact) recordUpsertedContact(contact);
      if (deal) recordUpsertedDeal(deal);
      if (ticket) recordUpsertedTicket(ticket);
      showToast(
        ticket
          ? `Formulário convertido! Chamado [${ticket.key}] aberto automaticamente no Desk Service!`
          : deal
            ? `Formulário convertido! Lead enriquecido e negócio "${deal.title}" aberto!`
            : `Formulário convertido! Lead ${contact?.firstName || ''} criado e enriquecido!`
      );
      await fetchAllCrmData();
      return {
        contactName: contact ? `${contact.firstName} ${contact.lastName}`.trim() : 'Lead',
        dealTitle: deal?.title || null,
        ticketKey: ticket?.key || null,
      };
    }
    return null;
  };

  const handleCreateForm = async (payload: {
    name: string;
    title: string;
    description: string;
    targetType: WebFormTargetType;
    lifecycleStageOnSubmit: LifecycleStage;
    autoCreateDeal: boolean;
    autoCreateTicket: boolean;
    submitButtonText: string;
    fields: WebFormField[];
    redirectUrl?: string;
    requireLgpdConsent?: boolean;
    lgpdConsentText?: string;
    isActive?: boolean;
  }) => {
    const res = await fetch('/api/forms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, redirectUrl: payload.redirectUrl || null }),
    });
    if (res.ok) {
      const json = await res.json();
      if (json.data) recordUpsertedForm(json.data);
      showToast(`Formulário "${payload.name}" publicado com código embed pronto!`);
      await fetchAllCrmData();
    }
  };

  const handleUpdateForm = async (id: string, payload: Parameters<typeof handleCreateForm>[0]) => {
    const res = await fetch(`/api/forms/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, redirectUrl: payload.redirectUrl || null }),
    });
    if (res.ok) {
      const json = await res.json();
      if (json.data) recordUpsertedForm(json.data);
      showToast(`Formulário "${payload.name}" atualizado.`);
      await fetchAllCrmData();
    }
  };

  const handleDeleteForm = async (id: string) => {
    const outcome = await requestDelete(`/api/forms/${encodeURIComponent(id)}`, 'Não foi possível excluir o formulário.');
    if (!outcome.ok) {
      showToast(outcome.message);
      return;
    }
    showToast('Formulário excluído.');
    await fetchAllCrmData();
  };

  const handleRunHubSpotMigration = async (_payload: {
    accessToken?: string;
    autoClean?: boolean;
  }): Promise<HubSpotMigrationReport | null> => {
    // CCE-2 (14/12/2026): rota antiga POST /api/migration/hubspot travada no servidor (410). Não chama mais.
    showToast('A migração antiga do CRM de origem foi desativada. Nada foi gravado.');
    return null;
  };

  // Perf 18/12 (Desk Service lento): depois de criar/alterar/responder um chamado, a tela mostra o
  // chamado devolvido pelo servidor na hora e recarrega SÓ a lista de chamados em segundo plano.
  // Antes esperava o /api/bootstrap inteiro (empresas, negócios, IA, Data Health...) a cada ação.
  const applyServerTicket = useCallback((ticket: ServiceTicket | null | undefined) => {
    if (!ticket || !ticket.id) return;
    setTickets((prev) => {
      const idx = prev.findIndex((t) => t.id === ticket.id);
      if (idx === -1) return [{ ...ticket, contact: null, company: null, deal: null } as EnrichedServiceTicket, ...prev];
      const next = prev.slice();
      next[idx] = { ...prev[idx], ...ticket } as EnrichedServiceTicket;
      return next;
    });
  }, []);
  // Várias mudanças seguidas (ex.: arrastar status no kanban) viram UM recarregamento da lista,
  // 1,5 s depois da última: antes cada mudança disparava o seu e eles disputavam o servidor.
  const ticketsRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refreshTicketsInBackground = useCallback(() => {
    if (ticketsRefreshTimerRef.current) clearTimeout(ticketsRefreshTimerRef.current);
    ticketsRefreshTimerRef.current = setTimeout(() => {
      ticketsRefreshTimerRef.current = null;
      void refreshCrmListing('tickets').catch(() => undefined);
    }, 1500);
  }, [refreshCrmListing]);

  const handleCreateTicket = async (payload: {
    subject: string;
    description: string;
    category: TicketCategory;
    priority: TicketPriority;
    channel: TicketChannel;
    contactId?: string | null;
    companyId?: string | null;
    assignee?: string;
    contractId?: string | null;
    equipmentSerial?: string | null;
    pipelineId?: string | null;
  }) => {
    const res = await fetch('/api/tickets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.ok) {
      const json = await res.json();
      if (json.data) recordUpsertedTicket(json.data);
      applyServerTicket(json.data);
      showToast(`Chamado [${json.data?.key}] aberto no Desk Service com SLA ativo!`);
      refreshTicketsInBackground();
    }
  };

  const handleUpdateTicket = async (
    ticketIdOrKey: string,
    patch: Partial<ServiceTicket>
  ) => {
    // Perf 18/12 (Marcelo: mudar status ainda demorava): a tela muda na hora (status, fila,
    // prioridade) e a gravação segue por trás. Se o servidor recusar, volta ao que era e avisa.
    let previous: EnrichedServiceTicket | null = null;
    setTickets((prev) => {
      const idx = prev.findIndex((t) => t.id === ticketIdOrKey || t.key === ticketIdOrKey);
      if (idx === -1) return prev;
      previous = prev[idx];
      const next = prev.slice();
      next[idx] = { ...prev[idx], ...patch, updatedAt: new Date().toISOString() } as EnrichedServiceTicket;
      return next;
    });
    const revert = (message: string) => {
      const before = previous as EnrichedServiceTicket | null;
      if (before) {
        setTickets((prev) => prev.map((t) => (t.id === before.id ? before : t)));
      }
      showToast(message);
    };
    let res: Response;
    try {
      res = await fetch(`/api/tickets/${ticketIdOrKey}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
    } catch {
      revert('Não foi possível atualizar o chamado (sem conexão). Nada foi alterado.');
      return;
    }
    if (res.ok) {
      const json = await res.json();
      if (json.data) recordUpsertedTicket(json.data);
      applyServerTicket(json.data);
      showToast(
        patch.status
          ? `Status do chamado atualizado para ${patch.status}!`
          : patch.assignee
            ? `Fila atualizada para ${patch.assignee}!`
            : patch.priority
              ? `Prioridade e SLA recalculados (${patch.priority})!`
              : 'Chamado atualizado com sucesso!'
      );
      refreshTicketsInBackground();
    } else {
      const err = await res.json().catch(() => null);
      revert((err && typeof err.error === 'string' && err.error) || 'Não foi possível atualizar o chamado. Nada foi alterado.');
    }
  };

  // "Excluir" chamado = enviar para a LIXEIRA (soft delete no servidor; nada e apagado). Nao grava no
  // journal do navegador (deletedTicketIds): a lixeira e a fonte de verdade e o chamado pode ser restaurado.
  const handleDeleteTicket = async (ticketIdOrKey: string, reason?: string) => {
    const res = await fetch(`/api/tickets/${encodeURIComponent(ticketIdOrKey)}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(reason ? { reason } : {}),
    });
    if (!res.ok) {
      let message = 'Não foi possível enviar o chamado para a lixeira.';
      try {
        const json = await res.json();
        if (json && typeof json.error === 'string' && json.error.trim()) message = json.error.trim();
      } catch {
        // mantém a mensagem padrão
      }
      throw new Error(message);
    }
    setTickets((prev) => prev.filter((t) => t.id !== ticketIdOrKey && t.key !== ticketIdOrKey));
    showToast(TICKET_TRASH_TOAST);
    await refreshCrmListing('tickets');
  };

  const handleCreateOsFromTicket = async (
    ticketIdOrKey: string,
    payload?: { technicianName?: string; description?: string }
  ) => {
    const res = await fetch(`/api/tickets/${ticketIdOrKey}/create-os`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload || {}),
    });
    if (res.ok) {
      const json = await res.json();
      if (json.data?.ticket) recordUpsertedTicket(json.data.ticket);
      const osCode = json.data?.serviceOrder?.code || 'ERP';
      showToast(`O.S. Técnica #${osCode} gerada no STI HUB ERP e vinculada ao chamado!`);
      await fetchAllCrmData();
    }
  };

  const handleAddTicketComment = async (
    ticketIdOrKey: string,
    payload: {
      author: string;
      authorRole: 'AGENT' | 'CUSTOMER';
      isInternal: boolean;
      body: string;
      newStatus?: TicketStatus;
    }
  ) => {
    const res = await fetch(`/api/tickets/${ticketIdOrKey}/comments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => null);
      throw new Error(
        (err && (err.error || err.message)) || 'Não foi possível registrar a resposta. Tente de novo.'
      );
    }
    const json = await res.json();
    if (json.data) recordUpsertedTicket(json.data);
    applyServerTicket(json.data);
    showToast(
      payload.isInternal
        ? 'Nota interna registrada na fila técnica!'
        : payload.newStatus === 'RESOLVED'
          ? 'Resposta enviada e chamado resolvido!'
          : 'Resposta enviada ao cliente e SLA atualizado!'
    );
    // 18/12: o recarregamento roda em segundo plano para a janela não ficar presa em "enviando".
    refreshTicketsInBackground();
  };

  // Global quick search results (accent-insensitive across all contact & company fields)
  const normalizeText = (v: unknown) =>
    String(v ?? '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim();

  const quickSearchContacts = globalSearch.trim()
    ? contacts
        .filter((c) => {
          const q = normalizeText(globalSearch);
          const qDigits = globalSearch.replace(/\D+/g, '');
          const haystack = normalizeText(
            `${c.firstName} ${c.lastName} ${c.email} ${c.phone || ''} ${c.jobTitle || ''} ${c.company?.name || ''} ${c.company?.domain || ''}`
          );
          const phoneDigits = String(c.phone || c.normalizedPhone || '').replace(/\D+/g, '');
          return (
            haystack.includes(q) ||
            (qDigits.length >= 3 && phoneDigits.includes(qDigits))
          );
        })
        .slice(0, 8)
    : [];

  const userEnabledModules = activeRbacUser?.enabledModules || [
    'CRM',
    'ERP',
    'CHAMADOS',
  ];
  const userModuleAccess = activeRbacUser?.moduleAccess || {
    crm: userEnabledModules.includes('CRM'),
    erp: userEnabledModules.includes('ERP'),
    chamados: userEnabledModules.includes('CHAMADOS'),
  };

  const erpFinancePerm =
    activeRbacUser?.erpItemPermissions?.['erp.financeiro_pagar_receber'] ||
    activeRbacUser?.itemPermissions?.['erp.financeiro_pagar_receber'];
  const canViewFinanceDealDrawer = Boolean(
    userModuleAccess.erp && (erpFinancePerm ? erpFinancePerm.view : true)
  );
  const canViewChamadosDealDrawer = Boolean(userModuleAccess.chamados);
  const canEditDealDrawer = canEditDealsFromPermissions(activeRbacUser);
  // Trava por proprietário (CISO 14/12): ator da sessão real para decidir quem edita cada negócio.
  const [dealEditActor, setDealEditActor] = useState<DealEditActor | null>(null);
  const canCreateContactInPanel = canEditCrmItemFromPermissions(activeRbacUser, 'crm.contacts');
  const canCreateCompanyInPanel = canEditCrmItemFromPermissions(activeRbacUser, 'crm.companies');
  const canViewContactRecord = canViewCrmItemFromPermissions(activeRbacUser, 'crm.contacts');
  const canViewCompanyRecord = canViewCrmItemFromPermissions(activeRbacUser, 'crm.companies');
  const canViewDealRecord = canViewCrmItemFromPermissions(activeRbacUser, 'crm.deals_kanban');
  const openContactRecord = (id: string) => {
    if (!canViewContactRecord) {
      showToast('Seu perfil não tem permissão para abrir este contato.');
      return;
    }
    // Abre a página completa do contato (estilo HubSpot), com URL própria e "Voltar" do navegador.
    setCompanyRecordId(null);
    setContactRecordId(id);
    setContactsInitialSubView('CONTACTS');
    setLastCrmSubModule('CONTACTS_COMPANIES');
    setActiveModule('CONTACTS_COMPANIES');
    if (typeof window !== 'undefined') {
      const href = buildContactRecordHref(id);
      const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      if (href !== current) window.history.pushState(null, '', href);
    }
  };
  const openCompanyRecord = (id: string) => {
    if (!canViewCompanyRecord) {
      showToast('Seu perfil não tem permissão para abrir esta empresa.');
      return;
    }
    // Abre a página completa da empresa (estilo HubSpot), com URL própria e "Voltar" do navegador.
    setContactRecordId(null);
    setCompanyRecordId(id);
    setContactsInitialSubView('COMPANIES');
    setLastCrmSubModule('CONTACTS_COMPANIES');
    setActiveModule('CONTACTS_COMPANIES');
    if (typeof window !== 'undefined') {
      const href = buildCompanyRecordHref(id);
      const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      if (href !== current) window.history.pushState(null, '', href);
    }
  };
  const openDealRecord = (id: string) => {
    if (!canViewDealRecord) {
      showToast('Seu perfil não tem permissão para abrir este negócio.');
      return;
    }
    const dealObj = deals.find((d) => d.id === id);
    if (dealObj?.pipelineId) setSelectedPipelineId(dealObj.pipelineId);
    setInitialDealIdForDrawer(id);
    setLastCrmSubModule('DEALS_KANBAN');
    setActiveModule('DEALS_KANBAN');
  };
  /** Caixa de notificações (18/12): abre o registro da notificação no próprio STI-hub. */
  const openNotificationLink = (link: NotificationLinkTarget) => {
    if (link.tipo === 'negocio') openDealRecord(link.id);
    else if (link.tipo === 'contato') openContactRecord(link.id);
    else if (link.tipo === 'empresa') openCompanyRecord(link.id);
    else if (link.tipo === 'chamado') {
      setInitialTicketIdForDrawer(link.id);
      setActiveModule('SERVICE_DESK');
    } else if (link.tipo === 'proposta') {
      setErpInitialSection('ORCAMENTOS' as GestaoClickMenuSection);
      setErpTargetEntity({ type: 'PROPOSAL', id: link.id });
      setErpNavigationTrigger((n) => n + 1);
      setActiveModule('ERP_GESTAOCLICK');
    }
  };
  const canDeleteDealDrawer = canDeleteDealsFromPermissions(activeRbacUser);
  // Listas do CRM (ações em massa): Excluir só com delete do item + alçada de excluir; Exportar com a alçada.
  const canDeleteContactsInList = canDeleteCrmItemFromPermissions(activeRbacUser, 'crm.contacts');
  const canDeleteCompaniesInList = canDeleteCrmItemFromPermissions(activeRbacUser, 'crm.companies');
  const canExportCrmList = canExportCrmDataFromUser(activeRbacUser);
  const canSendDealEmail = canSendCrmEmailFromPermissions(activeRbacUser, 'deal');
  const canSendContactEmail = canSendCrmEmailFromPermissions(activeRbacUser, 'contact');
  const canSendCompanyEmail = canSendCrmEmailFromPermissions(activeRbacUser, 'company');
  const dealOwnerOptions = (rbacState?.users || [])
    .filter((u) => u.active)
    .map((u) => ({ id: u.id, name: u.name }));

  const isCrmActive =
    activeModule === 'OVERVIEW_AI' ||
    activeModule === 'DEALS_KANBAN' ||
    activeModule === 'CONTACTS_COMPANIES' ||
    activeModule === 'MARKETING_FORMS' ||
    activeModule === 'AUTOMATIONS' ||
    activeModule === 'DATA_HEALTH' ||
    activeModule === 'ADMIN_RBAC';

  // Cabecalho por sistema: CRM laranja, Chamados verde, ERP azul-marinho (tokens em globals.css).
  const headerSystem: 'crm' | 'erp' | 'service' =
    activeModule === 'SETTINGS_HUB'
      ? (settingsReturnModule === 'SERVICE_DESK' ? 'service' : settingsReturnModule === 'ERP_GESTAOCLICK' ? 'erp' : 'crm')
      : activeModule === 'SERVICE_DESK' ? 'service' : isCrmActive ? 'crm' : 'erp';

  useEffect(() => {
    if (!activeRbacUser) return;
    if (activeModule === 'ADMIN_RBAC' || activeModule === 'SETTINGS_HUB') return;
    if (isCrmActive && !userModuleAccess.crm) {
      if (userModuleAccess.erp) {
        setActiveModule('ERP_GESTAOCLICK');
      } else if (userModuleAccess.chamados) {
        setActiveModule('SERVICE_DESK');
      }
    } else if (activeModule === 'ERP_GESTAOCLICK' && !userModuleAccess.erp) {
      if (userModuleAccess.crm) {
        setActiveModule('DEALS_KANBAN');
      } else if (userModuleAccess.chamados) {
        setActiveModule('SERVICE_DESK');
      }
    } else if (activeModule === 'SERVICE_DESK' && !userModuleAccess.chamados) {
      if (userModuleAccess.crm) {
        setActiveModule('DEALS_KANBAN');
      } else if (userModuleAccess.erp) {
        setActiveModule('ERP_GESTAOCLICK');
      }
    }
  }, [activeRbacUser, activeModule, isCrmActive, userModuleAccess.crm, userModuleAccess.erp, userModuleAccess.chamados]);

  // ==========================================================================
  // TELA INICIAL PADRAO POR USUARIO (CRM | ERP | CHAMADOS)
  // ==========================================================================
  const openHomeScreen = useCallback((screenId: HomeScreenId) => {
    switch (screenId) {
      case 'CRM_OVERVIEW':
        setLastCrmSubModule('OVERVIEW_AI');
        (setOverviewSubView('HOME'), setActiveModule('OVERVIEW_AI'));
        break;
      case 'CRM_DEALS':
        setLastCrmSubModule('DEALS_KANBAN');
        setActiveModule('DEALS_KANBAN');
        break;
      case 'CRM_CONTACTS':
        setContactsInitialSubView('CONTACTS');
        setContactsNavTrigger((n) => n + 1);
        setLastCrmSubModule('CONTACTS_COMPANIES');
        setActiveModule('CONTACTS_COMPANIES');
        break;
      case 'ERP_OVERVIEW':
      case 'ERP_PROPOSALS':
      case 'ERP_CONTRACTS':
        setErpInitialSection(
          screenId === 'ERP_PROPOSALS' ? 'ORCAMENTOS' : screenId === 'ERP_CONTRACTS' ? 'CONTRATOS' : 'INICIO'
        );
        setErpNavigationTrigger((n) => n + 1);
        setActiveModule('ERP_GESTAOCLICK');
        break;
      case 'CHAMADOS_OVERVIEW':
      case 'CHAMADOS_QUEUE':
        setServiceDeskInitialTab(screenId === 'CHAMADOS_QUEUE' ? 'OPERATIONS' : 'DASHBOARD_CHAMADOS');
        setServiceDeskNavTrigger((n) => n + 1);
        setActiveModule('SERVICE_DESK');
        break;
    }
  }, []);

  const applyAppLocation = useCallback((route: AppLocationRoute) => {
    const applied = appliedNavFromLocation(route);
    if (!applied) return;
    if (route.q) setErpListSearch(route.q);
    if (route.status) setErpListStatus(route.status);
    if (applied.kind === 'erp') {
      setErpInitialSection(applied.section as GestaoClickMenuSection);
      if (applied.subId) setErpInitialSubId(applied.subId);
      setErpNavigationTrigger((n) => n + 1);
      setActiveModule('ERP_GESTAOCLICK');
      return;
    }
    if (applied.kind === 'service') {
      setServiceDeskInitialTab(applied.tab);
      setServiceDeskNavTrigger((n) => n + 1);
      setActiveModule('SERVICE_DESK');
      return;
    }
    if (applied.kind === 'settings') {
      setSettingsItemId(applied.itemId || 'pref-geral');
      setActiveModule('SETTINGS_HUB');
      return;
    }
    if (applied.contactsSub) {
      setContactsInitialSubView(applied.contactsSub);
      setContactsNavTrigger((n) => n + 1);
    }
    if (applied.module === 'OVERVIEW_AI') setOverviewSubView(applied.overviewSub || 'HOME');
    setContactRecordId(applied.contactRecordId || null);
    setCompanyRecordId(applied.companyRecordId || null);
    if (applied.marketingSub) {
      setMarketingSubView(applied.marketingSub as MarketingHubSubView);
    }
    if (applied.dataHealthScope) setDataHealthScope(applied.dataHealthScope);
    setLastCrmSubModule(applied.module as CrmModuleId);
    setActiveModule(applied.module as ActiveModule);
  }, []);

  /** Registro selado do proprio usuario (cache IAM do navegador), enviado para nao perder configuracoes em instancia fria. */
  const ownSealedIamRecords = (userId: string, email?: string) =>
    loadClientIamUsersOverride().filter(
      (u) =>
        String(u.id || '') === userId ||
        (!!email && String(u.email || '').toLowerCase() === email.toLowerCase())
    );

  useEffect(() => {
    if (!activeRbacUser?.id) return;
    if (homeScreenAppliedForUserRef.current === activeRbacUser.id) return;
    homeScreenAppliedForUserRef.current = activeRbacUser.id;
    const userId = activeRbacUser.id;
    const access = userModuleAccess;
    const deepLink =
      typeof window !== 'undefined'
        ? parseHomeDeepLink(window.location.search, window.location.hash)
        : { hasDeepLink: false, screenId: null };
    const crmDealId = typeof window !== 'undefined' ? parseCrmDealDeepLink(window.location.search) : null;
    if (crmDealId) {
      setInitialDealIdForDrawer(crmDealId);
      setLastCrmSubModule('DEALS_KANBAN');
      setActiveModule('DEALS_KANBAN');
    }
    // Atualizar validade / voltar ao envio: a URL manda (não a tela inicial salva).
    const flowNav =
      typeof window !== 'undefined' && systemHasAccess('ERP', access)
        ? proposalFlowNavigation(window.location.search)
        : null;
    if (flowNav) {
      setErpInitialSection(flowNav.section);
      setErpTargetEntity(flowNav.target);
      setErpNavigationTrigger((n) => n + 1);
      setActiveModule('ERP_GESTAOCLICK');
    }
    const appLoc = typeof window !== 'undefined' ? parseAppLocation(window.location.search) : null;
    if (!flowNav && appLoc) {
      applyAppLocation(appLoc);
    }
    // Chatwoot + Desk Service (17/12): ?chamado=<id> abre o chamado (link do painel do Chatwoot).
    const chamadoId =
      typeof window !== 'undefined' && !flowNav && !appLoc && !crmDealId
        ? (() => {
            const v = new URLSearchParams(window.location.search).get('chamado') || '';
            return /^[A-Za-z0-9_.:-]{1,120}$/.test(v) ? v : null;
          })()
        : null;
    if (chamadoId) {
      setInitialTicketIdForDrawer(chamadoId);
      setActiveModule('SERVICE_DESK');
    }
    const locationAlreadyApplied = Boolean(flowNav || appLoc || chamadoId);
    const apply = (saved: HomeScreenId | null) => {
      setHomeScreenPreference(saved);
      const resolution = resolveInitialHomeScreen({ saved, access, deepLink });
      if (resolution.screenId && !locationAlreadyApplied) openHomeScreen(resolution.screenId);
      setHomeScreenResolved(true);
    };
    const cached = loadHomeScreenPreference(userId);
    if (deepLink.hasDeepLink && !deepLink.screenId && !appLoc) {
      // Link direto: abre o destino sem esperar a preferencia do servidor.
      setHomeScreenPreference(cached);
      setHomeScreenResolved(true);
    }
    let cancelled = false;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeout = setTimeout(() => controller?.abort(), 5000);
    (async () => {
      try {
        const own = ownSealedIamRecords(userId, activeRbacUser.email);
        const res = await fetch('/api/me/preferences', {
          method: 'GET',
          cache: 'no-store',
          headers: own.length > 0 ? { 'x-stihub-iam-users': encodeURIComponent(JSON.stringify(own)) } : {},
          signal: controller?.signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        if (cancelled) return;
        const serverValue: unknown = json?.data?.homeScreen;
        const serverScreen = isHomeScreenId(serverValue) ? serverValue : null;
        if (json?.data?.user) saveClientIamUserOverrideIfNewer(json.data.user);
        saveHomeScreenPreference(userId, serverScreen);
        if (deepLink.hasDeepLink && !deepLink.screenId) {
          setHomeScreenPreference(serverScreen);
          return;
        }
        apply(serverScreen);
      } catch {
        if (cancelled) return;
        // API indisponivel: usa o cache local como fallback.
        if (deepLink.hasDeepLink && !deepLink.screenId) return;
        apply(cached);
      } finally {
        clearTimeout(timeout);
      }
    })();
    return () => {
      cancelled = true;
      clearTimeout(timeout);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeRbacUser?.id, openHomeScreen, applyAppLocation]);

  // Sem usuario resolvido apos o carregamento, libera a tela para nao travar o carregamento.
  useEffect(() => {
    if (!loadingAll && !activeRbacUser) setHomeScreenResolved(true);
  }, [loadingAll, activeRbacUser]);
  useEffect(() => {
    const t = setTimeout(() => setHomeScreenResolved(true), 8000);
    return () => clearTimeout(t);
  }, []);

  const currentHomeScreenId: HomeScreenId | null =
    activeModule === 'OVERVIEW_AI'
      ? 'CRM_OVERVIEW'
      : activeModule === 'DEALS_KANBAN'
        ? 'CRM_DEALS'
        : activeModule === 'CONTACTS_COMPANIES' && contactsInitialSubView === 'CONTACTS'
          ? 'CRM_CONTACTS'
          : activeModule === 'ERP_GESTAOCLICK'
            ? erpCurrentSection === 'INICIO'
              ? 'ERP_OVERVIEW'
              : erpCurrentSection === 'ORCAMENTOS'
                ? 'ERP_PROPOSALS'
                : erpCurrentSection === 'CONTRATOS'
                  ? 'ERP_CONTRACTS'
                  : null
            : activeModule === 'SERVICE_DESK'
              ? serviceDeskCurrentTab === 'OPERATIONS'
                ? 'CHAMADOS_QUEUE'
                : serviceDeskCurrentTab === 'DASHBOARD_CHAMADOS'
                  ? 'CHAMADOS_OVERVIEW'
                  : null
              : null;
  const canChooseHomeScreen = shouldOfferHomeScreenChoice(userModuleAccess);

  const navAccess: NavAccessContext = useMemo(() => {
    const resolved = resolveNavModuleAccess({
      user: activeRbacUser,
      session: authSession.data,
      sessionResolved: authSession.resolved,
    });
    return {
      moduleAccess: resolved.access,
      permissionsPending: resolved.pending,
      erpConfig: adminCentralAccess,
      itemView: {
        ...(activeRbacUser?.crmItemPermissions || {}),
        ...(activeRbacUser?.itemPermissions || {}),
        ...(activeRbacUser?.erpItemPermissions || {}),
      },
    };
  }, [userModuleAccess, adminCentralAccess, activeRbacUser, authSession]);

  const openSettingsHub = useCallback(
    (itemId?: string) => {
      setSettingsReturnModule((current) => (activeModule === 'SETTINGS_HUB' ? current : activeModule));
      setSettingsItemId(itemId || 'pref-geral');
      setActiveModule('SETTINGS_HUB');
      setUserMenuOpen(false);
    },
    [activeModule]
  );

  const handleNavTarget = useCallback(
    (target: NavTarget) => {
      setContactRecordId(null);
      setCompanyRecordId(null);
      if (target.type === 'external') {
        if (typeof window !== 'undefined') window.open(target.href, '_blank', 'noopener,noreferrer');
        return;
      }
      if (target.type === 'settings') {
        openSettingsHub(target.itemId);
        return;
      }
      if (target.type === 'service') {
        setServiceDeskInitialTab(target.tab);
        setServiceDeskNavTrigger((n) => n + 1);
        setActiveModule('SERVICE_DESK');
        return;
      }
      if (target.type === 'erp') {
        setErpInitialSection(target.section as GestaoClickMenuSection);
        setErpInitialSubId(target.subId);
        setErpNavigationTrigger((n) => n + 1);
        setActiveModule('ERP_GESTAOCLICK');
        return;
      }
      if (target.type !== 'crm') return;
      if (target.module === 'OVERVIEW_AI') setOverviewSubView(target.overviewSub || 'HOME');
      if (target.contactsSub) {
        setContactsInitialSubView(target.contactsSub);
        setContactsNavTrigger((n) => n + 1);
      }
      if (target.marketingSub) setMarketingSubView(target.marketingSub);
      if (target.dataHealthScope) setDataHealthScope(target.dataHealthScope);
      if (target.module === 'ADMIN_RBAC') {
        openSettingsHub('account-users');
        return;
      }
      setLastCrmSubModule(target.module as CrmModuleId);
      setActiveModule(target.module);
    },
    [openSettingsHub]
  );

  const navLocation = {
    module: activeModule,
    contactsSub: contactsInitialSubView,
    overviewSub: overviewSubView,
    marketingSub: marketingSubView as import("./lib/hubspot-nav").MarketingHubSubView,
    dataHealthScope,
    erpSection: erpCurrentSection,
    erpSubId: erpCurrentSubId,
    serviceTab: serviceDeskCurrentTab,
    settingsItemId,
  };

  useEffect(() => {
    if (!homeScreenResolved) return;
    if (typeof window === 'undefined') return;
    if (!canSyncAppLocation(window.location.pathname)) return;
    const route = locationFromNav({
      module: activeModule,
      contactsSub: contactsInitialSubView,
      overviewSub: overviewSubView,
      marketingSub: marketingSubView,
      dataHealthScope,
      erpSection: erpCurrentSection,
      erpSubId: erpCurrentSubId,
      serviceTab: serviceDeskCurrentTab,
      settingsItemId,
      q: erpListSearch,
      status: erpListStatus,
      contactRecordId,
      companyRecordId,
    });
    if (!route) return;
    const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    const next = mergeAppLocationHref(current, route);
    if (next !== current) window.history.replaceState(null, '', next);
  }, [
    homeScreenResolved,
    activeModule,
    contactsInitialSubView,
    overviewSubView,
    marketingSubView,
    dataHealthScope,
    erpCurrentSection,
    erpCurrentSubId,
    serviceDeskCurrentTab,
    settingsItemId,
    erpListSearch,
    erpListStatus,
    contactRecordId,
    companyRecordId,
  ]);

  // Página do contato só vive dentro de Contatos; sair do módulo fecha a página.
  useEffect(() => {
    if (activeModule !== 'CONTACTS_COMPANIES' && contactRecordId) setContactRecordId(null);
    if (activeModule !== 'CONTACTS_COMPANIES' && companyRecordId) setCompanyRecordId(null);
  }, [activeModule, contactRecordId, companyRecordId]);

  // Voltar/avançar do navegador entre a lista e a página do contato.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPop = () => {
      const id = parseContactRecordDeepLink(window.location.search);
      const companyId = parseCompanyRecordDeepLink(window.location.search);
      if (id) {
        if (!canViewContactRecord) return;
        setCompanyRecordId(null);
        setContactRecordId(id);
        setContactsInitialSubView('CONTACTS');
        setActiveModule('CONTACTS_COMPANIES');
      } else if (companyId) {
        if (!canViewCompanyRecord) return;
        setContactRecordId(null);
        setCompanyRecordId(companyId);
        setContactsInitialSubView('COMPANIES');
        setActiveModule('CONTACTS_COMPANIES');
      } else {
        setContactRecordId(null);
        setCompanyRecordId(null);
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [canViewContactRecord, canViewCompanyRecord]);


  const handleSaveHomeScreen = async (screenId: HomeScreenId | null) => {
    if (!activeRbacUser?.id) return;
    if (screenId && !systemHasAccess(getHomeScreen(screenId).system, userModuleAccess)) return;
    const userId = activeRbacUser.id;
    // Cache local imediato (fallback se a API falhar).
    saveHomeScreenPreference(userId, screenId);
    setHomeScreenPreference(screenId);
    setShowHomeScreenModal(false);
    const label = screenId
      ? `${getHomeScreen(screenId).system === 'CHAMADOS' ? 'Desk Service' : getHomeScreen(screenId).system} - ${getHomeScreen(screenId).label}`
      : 'Visão Geral do primeiro sistema permitido';
    try {
      const res = await fetch('/api/me/preferences', {
        method: 'PATCH',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          homeScreen: screenId,
          iamUsersOverride: ownSealedIamRecords(userId, activeRbacUser.email),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(`Tela inicial salva apenas neste navegador: ${json?.error || 'o servidor recusou a alteração.'}`);
        return;
      }
      if (json?.data?.user) saveClientIamUserOverrideIfNewer(json.data.user);
      showToast(screenId ? `Tela inicial padrão definida: ${label}.` : `Tela inicial padrão restaurada: ${label}.`);
    } catch {
      showToast(`Tela inicial salva apenas neste navegador (servidor indisponível): ${label}.`);
    }
  };

  const macroNavItems: Array<{
    id: string;
    label: string;
    shortLabel: string;
    icon: React.ComponentType<{ className?: string }>;
    badge?: string | number;
    isActive: boolean;
    onClick: () => void;
  }> = [
    ...(userModuleAccess.crm
      ? [
          {
            id: 'CRM',
            label: 'CRM',
            shortLabel: 'CRM',
            icon: Kanban,
            isActive: isCrmActive,
            onClick: () => {
              setActiveModule(lastCrmSubModule || 'DEALS_KANBAN');
            },
          },
        ]
      : []),
    ...(userModuleAccess.erp
      ? [
          {
            id: 'ERP',
            label: 'ERP',
            shortLabel: 'ERP',
            icon: Receipt,
            isActive: activeModule === 'ERP_GESTAOCLICK',
            onClick: () => {
              setActiveModule('ERP_GESTAOCLICK');
            },
          },
        ]
      : []),
    ...(userModuleAccess.chamados
      ? [
          {
            id: 'SERVICE_DESK',
            label: 'Desk Service',
            shortLabel: 'Desk Service',
            icon: Ticket,
            isActive: activeModule === 'SERVICE_DESK',
            onClick: () => {
              setActiveModule('SERVICE_DESK');
            },
          },
        ]
      : []),
  ];

  const activeSectionLabel =
    activeModule === 'ERP_GESTAOCLICK'
      ? 'ERP'
      : isCrmActive
        ? 'CRM'
        : activeModule === 'SERVICE_DESK'
          ? 'Desk Service'
          : activeModule === 'SETTINGS_HUB'
            ? 'Configurações'
            : 'Visão Geral';

  const activeSubModuleBreadcrumbLabel =
    activeModule === 'ERP_GESTAOCLICK'
      ? erpInitialSection
      : activeModule === 'SERVICE_DESK'
        ? serviceDeskInitialTab === 'DASHBOARD_CHAMADOS'
          ? 'Dashboard de Chamados & SLA'
          : serviceDeskInitialTab === 'DATA_HEALTH_CHAMADOS'
            ? 'Data Health (Chamados)'
            : 'Fila de Chamados'
        : activeModule === 'OVERVIEW_AI'
          ? 'Início'
          : activeModule === 'DEALS_KANBAN'
            ? 'Negócios'
            : activeModule === 'CONTACTS_COMPANIES'
              ? contactsInitialSubView === 'COMPANIES'
                ? 'Empresas'
                : contactsInitialSubView === 'TASKS'
                  ? 'Tarefas'
                  : 'Contatos'
              : activeModule === 'MARKETING_FORMS'
                ? 'Formulários & Leads'
                : activeModule === 'AUTOMATIONS'
                  ? 'Fluxos de Automação'
                  : activeModule === 'DATA_HEALTH'
                    ? 'Data Health'
                    : 'Políticas IAM & Perfis';

  const recordUsageSources = {
    contracts: erpData?.rentalContracts || [],
    proposals: erpData?.proposals || [],
    deals,
    invoices: erpData?.invoices || [],
    serviceOrders: erpData?.serviceOrders || [],
    tickets,
    financialEntries: erpData?.financialEntries || [],
    bankAccounts: erpData?.bankAccounts || [],
    catalog: erpData?.catalog || [],
  };
  const companyUsage = (company: { id: string; name?: string; cnpj?: string }) => {
    const counts = countRecordUsage('company', company, recordUsageSources);
    return { inUse: recordUsageTotal(counts) > 0, usageText: formatRecordUsageText(counts) };
  };
  const contactUsage = (contact: { id: string }) => {
    const counts = countRecordUsage('contact', contact, recordUsageSources);
    return { inUse: recordUsageTotal(counts) > 0, usageText: formatRecordUsageText(counts) };
  };

  return (
    <div data-system={headerSystem} data-testid="sti-shell" className="min-h-screen flex flex-col bg-[#f5f8fa] text-[#33475b] overflow-x-hidden">
      {/* ====================================================================
          OFFICIAL STI-HUB (SETA TELECOM CRM & ERP) TOP GLOBAL NAVIGATION BAR (#213343)
      ==================================================================== */}
      <header data-testid="sti-header" data-system={headerSystem} style={{ backgroundImage: `var(--sti-header-${headerSystem})` }} className="sticky top-0 z-40 text-white border-b border-white/10 shadow-sm select-none">
        {/* Top Primary Bar */}
        <div className="max-w-[1680px] mx-auto px-3 sm:px-5 h-13 flex items-center justify-between gap-3 py-2">
          {/* Brand + Portal Switcher */}
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => (setOverviewSubView('HOME'), setActiveModule("OVERVIEW_AI"))}
              className="flex items-center gap-2.5 group cursor-pointer shrink-0"
            >
              <div className="px-2 h-8 rounded-[6px] bg-white group-hover:bg-slate-100 transition flex items-center justify-center gap-1 shadow-xs">
                <span className="font-semibold text-[#0d2b4e] text-xs tracking-tight">SETA</span>
                <span className="w-[1.5px] h-3.5 bg-[#f26522] inline-block" />
                <span className="font-semibold text-[#f26522] text-xs tracking-tight">IT</span>
              </div>
              <div className="text-left">
                <div className="flex items-center gap-1.5">
                  <span className="font-semibold text-white text-sm tracking-tight">
                    STI-hub
                  </span>
                  <span className="hidden sm:inline-block px-1.5 py-0.5 rounded-[3px] text-[9px] font-semibold uppercase tracking-wider bg-white/15 text-white border border-white/20">
                    CRM &amp; ERP
                  </span>
                </div>
                <span className="hidden sm:block text-[10px] text-white/70 leading-none">
                  Seta Telecom • CRM, ERP e Desk Service
                </span>
              </div>
            </button>

            <div className="hidden lg:flex items-center gap-1.5 pl-3 border-l border-white/15 text-[11px] text-white/85">
              <span className="w-2 h-2 rounded-full bg-[#5fd4c3]" />
              <span className="font-semibold text-white">STI HUB ERP</span>
              <span className="text-white/70">(Online)</span>
            </div>
          </div>

          {/* Global HubSpot-Style Header Search (Todos os Sistemas | CRM | ERP | Chamados + Pílulas de Categoria) */}
          <GlobalHeaderSearch
            contacts={contacts}
            companies={companies}
            suppliers={erpData?.suppliers || []}
            deals={deals}
            proposals={erpData?.proposals || []}
            catalog={erpData?.catalog || []}
            rentalContracts={erpData?.rentalContracts || []}
            invoices={erpData?.invoices || []}
            serviceOrders={erpData?.serviceOrders || []}
            salesOrders={erpData?.salesOrders || []}
            proposalsServerSearch={erpData?.proposalsStorage === 'table'}
            contactsServerSearch={!contactsLoadedOnce}
            tickets={tickets}
            onSelectResult={(entry: SearchResultEntry) => {
              // Respeita o módulo atual: empresa no CRM abre a ficha da empresa no CRM;
              // no ERP abre o cadastro do ERP. Tipos que não existem no módulo atual
              // caem no módulo dono do registro.
              const target = resolveSearchOpenTarget(entry, activeModule);
              if (!target) return;
              if (target.kind === 'CRM_COMPANY_RECORD') {
                openCompanyRecord(target.id);
              } else if (target.kind === 'CRM_CONTACT_RECORD') {
                openContactRecord(target.id);
              } else if (target.kind === 'CRM_DEAL') {
                openDealRecord(target.id);
              } else if (target.kind === 'DESK_TICKET') {
                setInitialTicketIdForDrawer(target.id);
                setActiveModule('SERVICE_DESK');
              } else {
                setErpInitialSection(target.section as GestaoClickMenuSection);
                setErpTargetEntity({ type: target.erpType, id: target.id, query: target.query });
                setErpNavigationTrigger((n) => n + 1);
                setActiveModule('ERP_GESTAOCLICK');
              }
            }}
            onNavigateToCategory={(cat) => {
              if (cat === 'CONTACTS') {
                setContactsInitialSubView('CONTACTS');
                setContactsNavTrigger((n) => n + 1);
                setLastCrmSubModule('CONTACTS_COMPANIES');
                setActiveModule('CONTACTS_COMPANIES');
              } else if (cat === 'COMPANIES') {
                setContactsInitialSubView('COMPANIES');
                setContactsNavTrigger((n) => n + 1);
                setLastCrmSubModule('CONTACTS_COMPANIES');
                setActiveModule('CONTACTS_COMPANIES');
              } else if (cat === 'DEALS') {
                setLastCrmSubModule('DEALS_KANBAN');
                setActiveModule('DEALS_KANBAN');
              } else if (cat === 'PROPOSALS') {
                setErpInitialSection('ORCAMENTOS');
                setErpNavigationTrigger((n) => n + 1);
                setActiveModule('ERP_GESTAOCLICK');
              } else if (cat === 'PRODUCTS') {
                setErpInitialSection('ITENS');
                setErpNavigationTrigger((n) => n + 1);
                setActiveModule('ERP_GESTAOCLICK');
              } else if (cat === 'CONTRACTS') {
                setErpInitialSection('CONTRATOS');
                setErpNavigationTrigger((n) => n + 1);
                setActiveModule('ERP_GESTAOCLICK');
              } else if (cat === 'INVOICES') {
                setErpInitialSection('FISCAL');
                setErpNavigationTrigger((n) => n + 1);
                setActiveModule('ERP_GESTAOCLICK');
              } else if (cat === 'SERVICE_ORDERS') {
                setErpInitialSection('ORDENS_SERVICOS');
                setErpNavigationTrigger((n) => n + 1);
                setActiveModule('ERP_GESTAOCLICK');
              } else if (cat === 'SALES_ORDERS') {
                setErpInitialSection('VENDAS');
                setErpNavigationTrigger((n) => n + 1);
                setActiveModule('ERP_GESTAOCLICK');
              } else if (cat === 'TICKETS') {
                setActiveModule('SERVICE_DESK');
              }
            }}
          />

          {/* Right Status & Profile Controls */}
          <div className="flex items-center gap-2 shrink-0">
            <AssistenteIaPanel
              system={headerSystem}
              userName={activeRbacUser?.name}
              onAbrirRegistro={(alvo) => {
                if (alvo.type === 'TICKET') {
                  setInitialTicketIdForDrawer(alvo.id);
                  setActiveModule('SERVICE_DESK');
                  return;
                }
                const secao = ALVO_SECAO_ERP[alvo.type];
                if (!secao) return;
                setErpInitialSection(secao as GestaoClickMenuSection);
                setErpTargetEntity({ type: alvo.type, id: alvo.id, query: alvo.query });
                setErpNavigationTrigger((n) => n + 1);
                setActiveModule('ERP_GESTAOCLICK');
              }}
            />
            {/* Forecast e Saúde do CRM ficam no Início e no Data Health (limpeza visual 17/12). */}

            {activeModule === "ERP_GESTAOCLICK" && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setErpInitialSection("CONTRATOS");
                    setErpNavigationTrigger((n) => n + 1);
                    setActiveModule("ERP_GESTAOCLICK");
                  }}
                  className="hidden md:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[4px] bg-white/10 hover:bg-white/15 text-[11px] font-semibold text-white border border-white/20 transition cursor-pointer"
                >
                  <Receipt className="w-3.5 h-3.5 text-[#7fe3d4]" />
                  <span>Valor mensal:</span>
                  <strong className="text-[#7fe3d4]">{formatBRL(erpData?.kpis?.monthlyRentalMrr ?? 0)}</strong>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setErpInitialSection("DATA_HEALTH_ERP");
                    setErpNavigationTrigger((n) => n + 1);
                    setActiveModule("ERP_GESTAOCLICK");
                  }}
                  className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[4px] bg-white/10 hover:bg-white/15 text-[11px] font-semibold text-white border border-white/20 transition cursor-pointer"
                >
                  <Database className="w-3.5 h-3.5 text-[#c9dafa]" />
                  <span>Saúde ERP:</span>
                  <strong>{healthSummary?.globalHealthScore ?? 96}%</strong>
                </button>
              </>
            )}

            {activeModule === "SERVICE_DESK" && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setServiceDeskInitialTab("DASHBOARD_CHAMADOS");
                    setServiceDeskNavTrigger((n) => n + 1);
                    setActiveModule("SERVICE_DESK");
                  }}
                  className="hidden md:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[4px] bg-white/10 hover:bg-white/15 text-[11px] font-semibold text-white border border-white/20 transition cursor-pointer"
                >
                  <Ticket className="w-3.5 h-3.5 text-[#7fe3d4]" />
                  <span>SLA no Prazo:</span>
                  <strong className="text-[#7fe3d4]">{ticketKpis.slaComplianceRate}%</strong>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setServiceDeskInitialTab("DATA_HEALTH_CHAMADOS");
                    setServiceDeskNavTrigger((n) => n + 1);
                    setActiveModule("SERVICE_DESK");
                  }}
                  className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[4px] bg-white/10 hover:bg-white/15 text-[11px] font-semibold text-white border border-white/20 transition cursor-pointer"
                >
                  <Database className="w-3.5 h-3.5 text-[#c9dafa]" />
                  <span>Saúde Chamados:</span>
                  <strong>
                    {tickets.length
                      ? Math.round(
                          (tickets.filter((t) => t.companyId && (t.contactId || t.requesterEmail) && (t.assignee || t.queue || t.pipelineId === 'pl-fin')).length /
                            tickets.length) *
                            100
                        )
                      : 100}
                    %
                  </strong>
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => fetchAllCrmData()}
              title="Sincronizar dados com o Servidor & STI HUB ERP"
              className="p-1.5 rounded-[4px] bg-white/10 hover:bg-white/15 border border-white/20 text-white transition cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingAll ? "animate-spin text-[#c9dafa]" : ""}`} />
            </button>

            <NotificationBell onOpenLink={openNotificationLink} />

            <div className="relative">
              <button
                type="button"
                onClick={() => setUserMenuOpen((v) => !v)}
                title="Abrir menu da conta"
                className="flex items-center gap-2 pl-2 pr-2.5 py-1 rounded-[4px] bg-white/10 hover:bg-white/15 border border-white/20 transition cursor-pointer"
              >
                <div className="w-7 h-7 rounded-full bg-white/20 ring-1 ring-white/30 text-white font-semibold text-[11px] flex items-center justify-center">
                  {(activeRbacUser?.name || "Marcéllo Mira")
                    .split(" ")
                    .slice(0, 2)
                    .map((p) => p[0])
                    .join("")
                    .toUpperCase()}
                </div>
                <div className="hidden xl:block leading-tight text-left">
                  <div className="text-[11px] font-semibold text-white truncate max-w-[140px]">
                    {activeRbacUser?.name || "Marcéllo Mira"}
                  </div>
                </div>
              </button>

              {userMenuOpen && (
                <div className="absolute right-0 mt-1.5 w-72 rounded-xl bg-white text-slate-800 border border-slate-200 shadow-2xl z-50 overflow-hidden text-xs">
                  <div className="px-3.5 py-3 flex items-center gap-3 border-b border-slate-100">
                    <div className="w-9 h-9 rounded-full bg-slate-100 text-slate-700 font-semibold text-[12px] flex items-center justify-center ring-1 ring-slate-200 shrink-0">
                      {(activeRbacUser?.name || "Marcéllo Mira")
                        .split(" ")
                        .slice(0, 2)
                        .map((p) => p[0])
                        .join("")
                        .toUpperCase()}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="font-semibold text-slate-900 truncate text-[13px]">
                        {activeRbacUser?.name || "—"}
                      </div>
                      <div className="text-[11px] text-slate-500 truncate">
                        {activeRbacUser?.email || ""}
                      </div>
                    </div>
                  </div>
                  <div className="p-1.5 space-y-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        setUserMenuOpen(false);
                        openSettingsHub('pref-geral');
                      }}
                      className="w-full text-left px-3 py-2 rounded-lg hover:bg-slate-50 font-semibold text-slate-700 flex items-center gap-2.5 cursor-pointer"
                    >
                      <User className="w-4 h-4 text-slate-500 shrink-0" />
                      <span>Minha conta</span>
                    </button>
                    {canOpenAdminCentralUi && (
                    <button
                      type="button"
                      onClick={() => {
                        setUserMenuOpen(false);
                        openSettingsHub('account-users');
                      }}
                      className="w-full text-left px-3 py-2 rounded-lg hover:bg-slate-50 font-semibold text-slate-700 flex items-center gap-2.5 cursor-pointer"
                    >
                      <Settings className="w-4 h-4 text-slate-500 shrink-0" />
                      <span>Configurações</span>
                    </button>
                    )}
                    <div className="my-1 border-t border-slate-100" />
                    <button
                      type="button"
                      onClick={async () => {
                        setUserMenuOpen(false);
                        document.cookie = 'stihub_session=; path=/; max-age=0; SameSite=Lax';
                        document.cookie = 'stihub_logged_out=1; path=/; max-age=86400; SameSite=Lax';
                        try {
                          window.localStorage.removeItem('stihub_active_session_v1');
                        } catch {}
                        await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
                        window.location.href = '/login';
                      }}
                      className="w-full text-left px-3 py-2 rounded-lg hover:bg-slate-50 font-semibold text-slate-700 flex items-center gap-2.5 cursor-pointer"
                    >
                      <LogOut className="w-4 h-4 text-slate-500 shrink-0" />
                      <span>Sair</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={async () => {
                document.cookie = 'stihub_session=; path=/; max-age=0; SameSite=Lax';
                document.cookie = 'stihub_logged_out=1; path=/; max-age=86400; SameSite=Lax';
                try {
                  window.localStorage.removeItem('stihub_active_session_v1');
                } catch {}
                await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
                window.location.href = '/login';
              }}
              title="Encerrar sessão MFA e bloquear rotas"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-[4px] bg-[#b5525c]/30 hover:bg-[#b5525c]/45 border border-[#e8a3aa]/40 text-[10px] font-semibold text-[#fde8ea] cursor-pointer"
            >
              Sair
            </button>
          </div>
        </div>

        {/* HubSpot Primary Module Tabs Bar (100% Visible on Mobile & Desktop) */}
        <div data-testid="sti-system-menu" className="bg-transparent border-t border-white/10 px-3 sm:px-5">
          <div className="max-w-[1680px] mx-auto flex flex-wrap items-center gap-1.5 py-1">
            {macroNavItems.map((item) => {
              const Icon = item.icon;
              const isActive = item.isActive;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={item.onClick}
                  className={`relative flex-1 sm:flex-initial min-h-[40px] inline-flex items-center justify-center sm:justify-start gap-2 px-3 sm:px-4 py-2 rounded-[4px] text-xs font-semibold transition cursor-pointer ${
                    isActive
                      ? "bg-white/15 text-white"
                      : "text-white/80 hover:bg-white/10 hover:text-white"
                  }`}
                >
                  <Icon className={`w-4 h-4 ${isActive ? "text-white" : "text-white/70"}`} />
                  <span>{item.shortLabel}</span>
                  {item.badge !== undefined && (
                    <span
                      className={`px-1.5 py-0.2 rounded-[3px] text-[10px] font-semibold ${
                        isActive
                          ? "bg-white/20 text-white"
                          : "bg-white/10 text-white/85"
                      }`}
                    >
                      {item.badge}
                    </span>
                  )}
                  {isActive && (
                    <span className="absolute bottom-0 left-3 right-3 h-[2px] bg-white/70 rounded-t" />
                  )}
                </button>
              );
            })}
            {canChooseHomeScreen && currentHomeScreenId && (
              <button
                type="button"
                onClick={() => handleSaveHomeScreen(currentHomeScreenId)}
                disabled={homeScreenPreference === currentHomeScreenId}
                title="Definir a tela atual como tela inicial padrão ao entrar no STI-hub"
                className="ml-auto hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[4px] text-[11px] font-semibold text-white/80 hover:text-white hover:bg-white/10 disabled:opacity-70 disabled:hover:bg-transparent disabled:cursor-default transition cursor-pointer"
              >
                <Home className="w-3.5 h-3.5" />
                <span>
                  {homeScreenPreference === currentHomeScreenId ? 'Tela inicial padrão' : 'Definir como padrão'}
                </span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* ====================================================================
          STI-HUB CLEAN CONTEXTUAL SUB-HEADER (ISOLADO POR SISTEMA: CRM | ERP | CHAMADOS)
      ==================================================================== */}
      <div className="bg-white border-b border-[#cbd6e2] px-3 sm:px-6 py-2 shadow-2xs">
        <div className="max-w-[1680px] mx-auto flex flex-col lg:flex-row lg:items-center justify-between gap-2 xl:min-h-[32px]">
          {/* Left Breadcrumb & Strictly Scoped Clickable Badges.
              A partir de 1280px fica numa linha só: a altura do cabeçalho não muda entre as telas. */}
          <div className="flex flex-wrap xl:flex-nowrap items-center gap-2 min-w-0 xl:overflow-hidden [&>*]:shrink-0 [&>*]:whitespace-nowrap">
            <div className="flex items-center gap-1.5 text-xs text-[#516f90] font-semibold mr-1">
              <button
                type="button"
                onClick={() => (setOverviewSubView('HOME'), setActiveModule("OVERVIEW_AI"))}
                className="font-semibold text-[#0d2b4e] hover:underline cursor-pointer"
              >
                STI-hub
              </button>
              <ChevronRight className="w-3.5 h-3.5 text-[#99acc2]" />
              <span className="font-semibold text-[#33475b] text-sm">
                {activeSectionLabel}
              </span>
              <ChevronRight className="w-3.5 h-3.5 text-[#99acc2]" />
              <span className="font-semibold text-accent text-xs">
                {activeSubModuleBreadcrumbLabel}
              </span>
            </div>

            {/* CRM: sem selos de contagem na barra (os números estão no Início e no Data Health). */}

            {/* BADGES EXCLUSIVOS QUANDO NO SISTEMA 2: ERP */}
            {activeModule === "ERP_GESTAOCLICK" && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setErpInitialSection("CADASTROS");
                    setErpNavigationTrigger((n) => n + 1);
                    setActiveModule("ERP_GESTAOCLICK");
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-[4px] bg-accent-soft hover:opacity-90 text-accent border border-[#cbd6e2] text-[11px] font-semibold cursor-pointer transition"
                >
                  {erpData?.gestaoClickConfig?.liveTotals?.clientes ?? 1184} Clientes ERP
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setErpInitialSection("ORCAMENTOS");
                    setErpNavigationTrigger((n) => n + 1);
                    setActiveModule("ERP_GESTAOCLICK");
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-[4px] bg-accent-soft hover:opacity-90 text-accent border border-[#cbd6e2] text-[11px] font-semibold cursor-pointer transition"
                >
                  {erpData?.gestaoClickConfig?.liveTotals?.orcamentos ?? 2077} Orçamentos
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setErpInitialSection("CONTRATOS");
                    setErpNavigationTrigger((n) => n + 1);
                    setActiveModule("ERP_GESTAOCLICK");
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-[4px] bg-accent-soft hover:opacity-90 text-accent border border-[#cbd6e2] text-[11px] font-semibold cursor-pointer transition"
                >
                  Contratos de Locação
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setErpInitialSection("ORDENS_SERVICOS");
                    setErpNavigationTrigger((n) => n + 1);
                    setActiveModule("ERP_GESTAOCLICK");
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-[4px] bg-accent-soft hover:opacity-90 text-accent border border-[#cbd6e2] text-[11px] font-semibold cursor-pointer transition"
                >
                  {erpData?.gestaoClickConfig?.liveTotals?.ordensServicos ?? 1378} O.S.
                </button>
              </>
            )}

            {/* BADGES EXCLUSIVOS QUANDO NO SISTEMA 3: CHAMADOS */}
            {activeModule === "SERVICE_DESK" && (
              <>
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-[4px] bg-indigo-50 text-indigo-800 border border-indigo-200 text-[11px] font-semibold">
                  {ticketKpis.openCount} Chamados Abertos
                </span>
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-[4px] bg-emerald-50 text-emerald-800 border border-emerald-200 text-[11px] font-semibold">
                  SLA {ticketKpis.slaComplianceRate}% no Prazo
                </span>
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-[4px] bg-slate-100 text-slate-800 border border-slate-300 text-[11px] font-semibold">
                  Fila de Chamados
                </span>
              </>
            )}
          </div>

          {/* Right Action Bar Strictly Scoped to the Active System */}
          <div className="flex flex-wrap xl:flex-nowrap items-center gap-2 xl:shrink-0 [&>*]:whitespace-nowrap">
            {isCrmActive && (
              <>
                {/* Pipeline e e-mail ao cliente ficam dentro de Negócios e dos registros. */}

                {activeModule !== "DEALS_KANBAN" && (
                  <button
                    type="button"
                    onClick={() => {
                      setLastCrmSubModule("DEALS_KANBAN");
                      setActiveModule("DEALS_KANBAN");
                      setOpenNewDealTrigger((n) => n + 1);
                    }}
                    className="px-3.5 py-1.5 rounded-[4px] bg-accent hover:bg-accent-hover text-white text-xs font-semibold shadow-2xs transition cursor-pointer"
                  >
                    + Novo negócio
                  </button>
                )}
              </>
            )}

            {activeModule === "ERP_GESTAOCLICK" && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setPrefillProposalDeal(null);
                    setErpInitialSection("ORCAMENTOS");
                    setAutoOpenNewProposalTrigger((n) => n + 1);
                    setActiveModule("ERP_GESTAOCLICK");
                  }}
                  className="px-3.5 py-1.5 rounded-[4px] bg-accent hover:bg-accent-hover text-white text-xs font-semibold shadow-2xs transition cursor-pointer"
                >
                  + Novo Orçamento / Proposta PDF
                </button>
              </>
            )}

            {activeModule === "SERVICE_DESK" && (
              <button
                type="button"
                onClick={() => {
                  setServiceDeskInitialTab("OPERATIONS");
                  setOpenNewTicketTrigger((n) => n + 1);
                  setActiveModule("SERVICE_DESK");
                }}
                className="px-3.5 py-1.5 rounded-[4px] bg-accent hover:bg-accent-hover text-white text-xs font-semibold shadow-2xs transition cursor-pointer"
              >
                + Novo Chamado
              </button>
            )}
          </div>
        </div>
      </div>

      {/* ====================================================================
          MAIN WORKSPACE BODY
      ==================================================================== */}
      <div className="flex-1 flex flex-col min-w-0">
        {globalEmailModal && (
          <ClientEmailComposerModal
            payload={globalEmailModal}
            onClose={() => setGlobalEmailModal(null)}
            onSentSuccess={(msg) => {
              showToast(msg);
              void fetchAllCrmData();
            }}
          />
        )}
        {/* Chat interno da equipe: balão flutuante no canto inferior direito (18/12). */}
        <ChatInternoPanel system={headerSystem} />

        {/* TOAST NOTIFICATION (acima do balão do chat) */}
        {toastMessage && (
          <div className="fixed bottom-[88px] right-5 z-50 bg-[#213343] text-white px-4 py-3 rounded-[6px] shadow-2xl border-l-4 border-[#00bda5] flex items-center gap-2.5 text-xs font-semibold">
            <CheckCircle2 className="w-4 h-4 text-[#00bda5] shrink-0" />
            <span>{toastMessage}</span>
          </div>
        )}

        {contactsLoadWarning && (
          <div role="alert" data-testid="contacts-load-warning" className="mx-4 mt-3 rounded-[6px] border border-amber-300 bg-amber-50 px-4 py-2 text-xs font-semibold text-amber-800">
            {contactsLoadWarning}
          </div>
        )}

        {/* MODULE VIEWPORT */}
        <main className="flex-1 p-4 sm:p-6 max-w-[1680px] w-full mx-auto">
          {!homeScreenResolved && (
            <div className="min-h-[60vh] flex flex-col items-center justify-center gap-3 text-slate-500">
              <RefreshCw className="w-6 h-6 animate-spin text-accent" />
              <span className="text-sm font-semibold text-[#33475b]">Carregando sua tela inicial...</span>
            </div>
          )}
          {homeScreenResolved && (<>
          {activeModule === 'SETTINGS_HUB' && activeRbacUser && (
            <SettingsHubPage
              access={navAccess}
              user={activeRbacUser}
              rbacState={rbacState}
              emailTemplates={emailTemplatesState}
              initialItemId={settingsItemId}
              homeScreenLabel={
                homeScreenPreference && systemHasAccess(getHomeScreen(homeScreenPreference).system, userModuleAccess)
                  ? `${getHomeScreen(homeScreenPreference).system === 'CHAMADOS' ? 'Desk Service' : getHomeScreen(homeScreenPreference).system} - ${getHomeScreen(homeScreenPreference).label}`
                  : canChooseHomeScreen
                    ? 'Não definida (Visão Geral do primeiro sistema)'
                    : 'Apenas um sistema disponível'
              }
              canChooseHomeScreen={canChooseHomeScreen}
              onOpenHomeScreenPreference={() => setShowHomeScreenModal(true)}
              onBack={() => {
                const back = settingsReturnModule === 'SETTINGS_HUB' ? 'OVERVIEW_AI' : settingsReturnModule;
                setActiveModule(back);
              }}
              onUserUpdated={async (updated) => {
                setActiveRbacUser(updated);
                await fetchAllCrmData();
              }}
              onSelectActiveUser={(u) => setActiveRbacUser(u)}
              onRefresh={async () => {
                await fetchAllCrmData();
              }}
              onShowToast={showToast}
              onLogout={async () => {
                document.cookie = 'stihub_session=; path=/; max-age=0; SameSite=Lax';
                document.cookie = 'stihub_logged_out=1; path=/; max-age=86400; SameSite=Lax';
                try {
                  window.localStorage.removeItem('stihub_active_session_v1');
                } catch {}
                await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
                window.location.href = '/login';
              }}
              onItemChange={setSettingsItemId}
            />
          )}

          {activeModule === 'ERP_GESTAOCLICK' && (
            <ErpGestaoClickTab
              erpData={erpData}
              companies={companies}
              contacts={contacts}
              deals={deals}
              rbacState={rbacState}
              emailTemplates={emailTemplatesState}
              activeUser={activeRbacUser}
              onSelectActiveUser={(u) => setActiveRbacUser(u)}
              onRefresh={async () => {
                await fetchAllCrmData();
              }}
              onRefreshCompanies={async () => refreshCrmListing('companies')}
              onShowToast={showToast}
              initialSection={erpInitialSection}
              initialSubId={erpInitialSubId}
              navigationTrigger={erpNavigationTrigger}
              onSectionChange={setErpCurrentSection}
              onSubIdChange={setErpCurrentSubId}
              initialListSearch={erpListSearch}
              initialListStatus={erpListStatus}
              onListFiltersChange={({ search, status }) => {
                setErpListSearch(search);
                setErpListStatus(status);
              }}
              targetEntity={erpTargetEntity}
              onClearTargetEntity={() => setErpTargetEntity(null)}
              autoOpenNewProposalTrigger={autoOpenNewProposalTrigger}
              prefillProposalFromDeal={prefillProposalDeal}
              canAccessCrm={Boolean(userModuleAccess.crm)}
              onOpenLinkedDeal={(dealId) => {
                setActiveModule('DEALS_KANBAN');
                setInitialDealIdForDrawer(dealId);
              }}
            />
          )}

          {activeModule === 'SERVICE_DESK' && (
            <ServiceDeskTab
              tickets={tickets}
              initialSelectedTicketId={initialTicketIdForDrawer}
              onClearInitialTicket={() => setInitialTicketIdForDrawer(null)}
              onOpenSettings={() => openSettingsHub(canOpenAdminCentralUi ? 'account-users' : 'pref-geral')}
              initialMacroTab={serviceDeskInitialTab}
              navigationTrigger={serviceDeskNavTrigger}
              onMacroTabChange={setServiceDeskCurrentTab}
              openNewTicketTrigger={openNewTicketTrigger}
              kpis={ticketKpis}
              contacts={contacts}
              companies={companies}
              rentalContracts={erpData?.rentalContracts || []}
              serviceOrders={erpData?.serviceOrders || []}
              onCreateTicket={handleCreateTicket}
              onUpdateTicket={handleUpdateTicket}
              onDeleteTicket={handleDeleteTicket}
              onCreateOsFromTicket={handleCreateOsFromTicket}
              onAddTicketComment={handleAddTicketComment}
              onRefreshTickets={async () => refreshCrmListing('tickets')}
            />
          )}

          {isCrmActive && (
            <div data-crm-workspace className="rounded-lg overflow-hidden border border-[#e5e8ed] bg-[#f5f8fa] flex flex-col md:flex-row min-h-[780px]">
              {/* MOBILE CRM NAVIGATION BAR (DRAWER TRIGGER + 1-TAP HORIZONTAL PILLS) */}
              <div className="md:hidden bg-[#213343] text-white px-3 py-2.5 border-b border-[#33475b] space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setCrmMobileDrawerOpen(true)}
                    className="inline-flex items-center gap-2 px-3 py-1.5 rounded-md bg-accent text-white text-xs font-semibold shadow-xs cursor-pointer"
                  >
                    <Menu className="w-4 h-4" />
                    <span>Menu CRM</span>
                  </button>
                  <span className="text-[11px] font-semibold text-[#cbd6e2] truncate">
                    {activeModule === 'OVERVIEW_AI'
                      ? 'Início'
                      : activeModule === 'CONTACTS_COMPANIES'
                        ? contactsInitialSubView === 'COMPANIES'
                          ? 'Empresas'
                          : 'Contatos'
                        : activeModule === 'DEALS_KANBAN'
                          ? 'Negócios'
                          : activeModule === 'MARKETING_FORMS'
                            ? 'Marketing'
                            : activeModule === 'AUTOMATIONS'
                              ? 'Automações'
                              : activeModule === 'DATA_HEALTH'
                                ? 'Data Health'
                                : 'Administração & Config.'}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
                  {[
                    {
                      id: 'OVERVIEW_AI',
                      label: 'Visão Geral & IA',
                      active: activeModule === 'OVERVIEW_AI',
                      onClick: () => {
                        setLastCrmSubModule('OVERVIEW_AI');
                        (setOverviewSubView('HOME'), setActiveModule('OVERVIEW_AI'));
                      },
                    },
                    {
                      id: 'CONTACTS',
                      label: `Contatos (${(contactsLoadedOnce ? contacts.length : contactsTotal ?? contacts.length)})`,
                      active: activeModule === 'CONTACTS_COMPANIES' && contactsInitialSubView === 'CONTACTS',
                      onClick: () => {
                        setContactsInitialSubView('CONTACTS');
                        setLastCrmSubModule('CONTACTS_COMPANIES');
                        setActiveModule('CONTACTS_COMPANIES');
                      },
                    },
                    {
                      id: 'COMPANIES',
                      label: `Empresas (${companies.length})`,
                      active: activeModule === 'CONTACTS_COMPANIES' && contactsInitialSubView === 'COMPANIES',
                      onClick: () => {
                        setContactsInitialSubView('COMPANIES');
                        setLastCrmSubModule('CONTACTS_COMPANIES');
                        setActiveModule('CONTACTS_COMPANIES');
                      },
                    },
                    {
                      id: 'DEALS_KANBAN',
                      label: `Sales Hub (${deals.length})`,
                      active: activeModule === 'DEALS_KANBAN',
                      onClick: () => {
                        setLastCrmSubModule('DEALS_KANBAN');
                        setActiveModule('DEALS_KANBAN');
                      },
                    },
                    {
                      id: 'MARKETING_FORMS',
                      label: 'Marketing Hub',
                      active: activeModule === 'MARKETING_FORMS',
                      onClick: () => {
                        setLastCrmSubModule('MARKETING_FORMS');
                        setActiveModule('MARKETING_FORMS');
                      },
                    },
                    {
                      id: 'AUTOMATIONS',
                      label: 'Automações',
                      active: activeModule === 'AUTOMATIONS',
                      onClick: () => {
                        setLastCrmSubModule('AUTOMATIONS');
                        setActiveModule('AUTOMATIONS');
                      },
                    },
                    {
                      id: 'DATA_HEALTH',
                      label: 'Data Health',
                      active: activeModule === 'DATA_HEALTH',
                      onClick: () => {
                        setLastCrmSubModule('DATA_HEALTH');
                        setActiveModule('DATA_HEALTH');
                      },
                    },
                    {
                      id: 'ADMIN_RBAC',
                      label: 'Admin & Config.',
                      active: activeModule === 'ADMIN_RBAC',
                      onClick: () => {
                        openSettingsHub('account-users');
                      },
                    },
                  ].filter((pill) => pill.id !== 'ADMIN_RBAC' || canOpenAdminCentralUi).filter(() => isCrmActive && Boolean(userModuleAccess.crm)).map((pill) => (
                    <button
                      key={pill.id}
                      type="button"
                      onClick={pill.onClick}
                      className={`shrink-0 px-2.5 py-1.5 rounded text-[11px] font-semibold transition cursor-pointer ${
                        pill.active
                          ? 'bg-white text-[#0d2b4e] shadow-2xs'
                          : 'bg-[#33475b] text-[#cbd6e2] hover:text-white'
                      }`}
                    >
                      {pill.label}
                    </button>
                  ))}
                </div>
              </div>

              {!crmSidebarCollapsed && (
                <CrmSidebar
                  activeModule={activeModule as CrmModuleId}
                  onToggleCollapse={() => setCrmSidebarCollapsed((v) => !v)}
                  mobileDrawerOpen={crmMobileDrawerOpen}
                  onCloseMobileDrawer={() => setCrmMobileDrawerOpen(false)}
                pipelines={pipelines}
                selectedPipelineId={selectedPipelineId}
                contactsSubView={contactsInitialSubView}
                dataHealthScope={dataHealthScope}
                contactsCount={(contactsLoadedOnce ? contacts.length : contactsTotal ?? contacts.length)}
                companiesCount={companies.length}
                dealsCount={deals.length}
                formsCount={webForms.length}
                marketingEmailsCount={marketingEmailsCount}
                activeMarketingSubView={marketingSubView}
                onSelectMarketingSubView={(view) => {
                  setMarketingSubView(view);
                  setLastCrmSubModule('MARKETING_FORMS');
                  setActiveModule('MARKETING_FORMS');
                }}
                automationsCount={workflows.length + sequences.length}
                healthScore={healthSummary?.globalHealthScore ?? 0}
                onSelectOverview={() => {
                  setLastCrmSubModule('OVERVIEW_AI');
                  (setOverviewSubView('HOME'), setActiveModule('OVERVIEW_AI'));
                }}
                onSelectPipeline={(pipeId) => {
                  setSelectedPipelineId(pipeId);
                  setLastCrmSubModule('DEALS_KANBAN');
                  setActiveModule('DEALS_KANBAN');
                }}
                onSelectContactsSubView={(sub) => {
                  setContactsInitialSubView(sub);
                  setLastCrmSubModule('CONTACTS_COMPANIES');
                  setActiveModule('CONTACTS_COMPANIES');
                }}
                onSelectForms={() => {
                  setLastCrmSubModule('MARKETING_FORMS');
                  setActiveModule('MARKETING_FORMS');
                }}
                onSelectAutomations={() => {
                  setLastCrmSubModule('AUTOMATIONS');
                  setActiveModule('AUTOMATIONS');
                }}
                onSelectDataHealth={(scope) => {
                  setDataHealthScope(scope);
                  setLastCrmSubModule('DATA_HEALTH');
                  setActiveModule('DATA_HEALTH');
                }}
                activeAdminSubView={adminInitialSubView}
                onSelectAdminRbac={canOpenAdminCentralUi ? (sub) => {
                  if (sub) setAdminInitialSubView(sub as typeof adminInitialSubView);
                  else setAdminInitialSubView('USERS_RBAC');
                  openSettingsHub('account-users');
                } : undefined}
                nav={{
                  userId: activeRbacUser?.id,
                  access: navAccess,
                  location: navLocation,
                  onNavigate: handleNavTarget,
                  onOpenSettings: () => openSettingsHub(canOpenAdminCentralUi ? 'account-users' : 'pref-geral'),
                }}
                />
              )}

              <div className="flex-1 p-4 sm:p-6 overflow-x-hidden">
                {crmSidebarCollapsed && (
                  <div className="hidden md:flex items-center gap-2 mb-3">
                    <button
                      type="button"
                      onClick={() => setCrmSidebarCollapsed(false)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-[#0d2b4e] cursor-pointer shadow-2xs"
                      title="Expandir menu lateral do CRM"
                    >
                      <Menu className="w-3.5 h-3.5 text-accent" />
                      <span>Expandir Menu CRM</span>
                    </button>
                  </div>
                )}
                {activeModule === 'OVERVIEW_AI' && overviewSubView === 'FORECAST' && (
                  <ForecastTab
                    pipelines={pipelines}
                    onOpenDeal={() => {
                      setLastCrmSubModule('DEALS_KANBAN');
                      setActiveModule('DEALS_KANBAN');
                    }}
                    onShowToast={showToast}
                  />
                )}
                {activeModule === 'OVERVIEW_AI' && (overviewSubView === 'CALLS' || overviewSubView === 'MEETINGS' || overviewSubView === 'CALENDAR') && (
                  <ActivitiesHub
                    view={overviewSubView}
                    onChangeView={(v) => setOverviewSubView(v)}
                    onOpenContact={openContactRecord}
                    onShowToast={showToast}
                  />
                )}
                {activeModule === 'OVERVIEW_AI' && overviewSubView === 'HOME' && (
                  <OverviewAiCopilotTab
                    report={aiReport}
                    userName={activeRbacUser?.name || undefined}
                    loading={loadingAll}
                    contactsCount={(contactsLoadedOnce ? contacts.length : contactsTotal ?? contacts.length)}
                    companiesCount={companies.length}
                    dealsCount={deals.length}
                    formsCount={webForms.length}
                    automationsCount={workflows.length + sequences.length}
                    healthScore={healthSummary?.globalHealthScore}
                    onNavigateToForecast={() => setOverviewSubView('FORECAST')}
                    onNavigateToMarketingForms={() => {
                      setLastCrmSubModule('MARKETING_FORMS');
                      setActiveModule('MARKETING_FORMS');
                    }}
                    onRefresh={() => fetchAllCrmData()}
                    onAskQuestion={handleAskAiQuestion}
                    askingQuestion={askingAi}
                    onNavigateToDeals={() => {
                      setLastCrmSubModule('DEALS_KANBAN');
                      setActiveModule('DEALS_KANBAN');
                    }}
                    onNavigateToContacts={(contactId) => {
                      if (contactId) setInitialContactIdForDrawer(contactId);
                      setLastCrmSubModule('CONTACTS_COMPANIES');
                      setActiveModule('CONTACTS_COMPANIES');
                    }}
                    onNavigateToDataHealth={() => {
                      setLastCrmSubModule('DATA_HEALTH');
                      setActiveModule('DATA_HEALTH');
                    }}
                    onNavigateToErpSection={(sec) => {
                      setErpInitialSection((sec as GestaoClickMenuSection) || 'INICIO');
                      setActiveModule('ERP_GESTAOCLICK');
                    }}
                    onNavigateToServiceDesk={() => setActiveModule('SERVICE_DESK')}
                    onNavigateToAutomations={() => {
                      setLastCrmSubModule('AUTOMATIONS');
                      setActiveModule('AUTOMATIONS');
                    }}
                    onConvertOpportunityToDeal={handleConvertOpportunityToDeal}
                    onRegisterQuickFollowUp={handleRegisterQuickFollowUp}
                  />
                )}

                {activeModule === 'ADMIN_RBAC' && (
                  <StiHubAdminRbacPanel
                    access={adminCentralAccess}
                    rbacState={rbacState}
                    emailTemplates={emailTemplatesState}
                    initialSubView={adminInitialSubView}
                    activeUser={activeRbacUser}
                    onSelectActiveUser={(u) => setActiveRbacUser(u)}
                    onRefresh={async () => {
                      await fetchAllCrmData();
                    }}
                    onShowToast={showToast}
                  />
                )}
                {activeModule === 'DEALS_KANBAN' && (
                  <DealsKanbanTab
                    pipelines={pipelines}
                    deals={deals}
                    forecast={dealsForecast}
                    contacts={contacts}
                    companies={companies}
                    proposals={erpData?.proposals || []}
                    rentalContracts={erpData?.rentalContracts || []}
                    tickets={tickets}
                    invoices={erpData?.invoices || []}
                    financialEntries={erpData?.financialEntries || []}
                    canViewChamados={canViewChamadosDealDrawer}
                    canViewFinance={canViewFinanceDealDrawer}
                    onMoveDealStage={handleMoveDealStage}
                    onCreateDeal={handleCreateDeal}
                    onAddDealNote={handleAddDealNote}
                    selectedPipelineId={selectedPipelineId}
                    onSelectPipeline={(id) => setSelectedPipelineId(id)}
                    initialSelectedDealId={initialDealIdForDrawer}
                    onClearInitialDeal={() => setInitialDealIdForDrawer(null)}
                    openNewDealTrigger={openNewDealTrigger}
                    onUpdateDeal={handleUpdateDeal}
                    onDeleteDeal={handleDeleteDeal}
                    canEditDeal={canEditDealDrawer}
                    dealEditActor={dealEditActor}
                    canDeleteDeal={canDeleteDealDrawer}
                    canSendEmail={canSendDealEmail}
                    ownerOptions={dealOwnerOptions}
                    onNavigateToErp={() => {
                      setErpInitialSection('INICIO');
                      setActiveModule('ERP_GESTAOCLICK');
                    }}
                    onShowToast={showToast}
                    onRefreshAll={async () => {
                      await fetchAllCrmData();
                    }}
                    onRefreshDeals={async () => refreshCrmListing('deals')}
                    currentOwnerName={activeRbacUser?.name || null}
                    currentOwnerId={activeRbacUser?.id || null}
                    currentOwnerEmail={activeRbacUser?.email || null}
                    canCreateContact={canCreateContactInPanel}
                    canCreateCompany={canCreateCompanyInPanel}
                    onOpenContact={openContactRecord}
                    onOpenCompany={openCompanyRecord}
                    onOpenDeal={openDealRecord}
                    canViewContacts={canViewContactRecord}
                    canViewCompanies={canViewCompanyRecord}
                    canViewDeals={canViewDealRecord}
                    canExportDeals={canExportCrmList}
                    listUserKey={activeRbacUser?.id || activeRbacUser?.email || null}
                  />
                )}

                {activeModule === 'CONTACTS_COMPANIES' && contactRecordId && (
                  <ContactRecordPage
                    key={contactRecordId}
                    contactId={contactRecordId}
                    contacts={contacts}
                    companies={companies}
                    currentUserName={activeRbacUser?.name || null}
                    ownerOptions={dealOwnerOptions.map((o) => o.name).filter(Boolean)}
                    canSendEmail={canSendContactEmail}
                    canCreateCompany={canCreateCompanyInPanel}
                    onBack={() => setContactRecordId(null)}
                    onOpenCompany={openCompanyRecord}
                    onOpenDeal={openDealRecord}
                    onUpdateContact={handleUpdateContact}
                    onDeleteContact={async (id) => {
                      await handleDeleteContact(id);
                      setContactRecordId(null);
                    }}
                    onUpdateDeal={handleUpdateDeal}
                    onEnrichContact={handleEnrichContact}
                    contactUsage={contactUsage}
                    onShowToast={showToast}
                  />
                )}

                {activeModule === 'CONTACTS_COMPANIES' && !contactRecordId && companyRecordId && (
                  <CompanyRecordPage
                    key={companyRecordId}
                    companyId={companyRecordId}
                    contacts={contacts}
                    companies={companies}
                    deals={deals}
                    currentUserName={activeRbacUser?.name || null}
                    ownerOptions={dealOwnerOptions.map((o) => o.name).filter(Boolean)}
                    canSendEmail={canSendCompanyEmail}
                    canCreateContact={canCreateContactInPanel}
                    onBack={() => setCompanyRecordId(null)}
                    onOpenContact={openContactRecord}
                    onOpenCompany={openCompanyRecord}
                    onOpenDeal={openDealRecord}
                    onOpenTicket={(id) => {
                      setInitialTicketIdForDrawer(id);
                      setActiveModule('SERVICE_DESK');
                    }}
                    onUpdateCompany={updateCompanyFromRecord}
                    onUpdateContact={handleUpdateContact}
                    onUpdateDeal={handleUpdateDeal}
                    onEnrichCompany={handleEnrichCompany}
                    onShowToast={showToast}
                  />
                )}

                {activeModule === 'CONTACTS_COMPANIES' && !contactRecordId && !companyRecordId && (
                  <ContactsCompaniesTab
                    onOpenContactRecord={openContactRecord}
                    onOpenCompanyRecord={openCompanyRecord}
                    contacts={contacts}
                    companies={companies}
                    initialSelectedContactId={initialContactIdForDrawer}
                    onClearInitialContact={() => setInitialContactIdForDrawer(null)}
                    initialSelectedCompanyId={initialCompanyIdForModal}
                    onClearInitialCompany={() => setInitialCompanyIdForModal(null)}
                    initialCompanyDetailId={initialCompanyDetailId}
                    onClearInitialCompanyDetail={() => setInitialCompanyDetailId(null)}
                    onOpenDeal={openDealRecord}
                    canViewContacts={canViewContactRecord}
                    canViewCompanies={canViewCompanyRecord}
                    canViewDeals={canViewDealRecord}
                    onShowToast={showToast}
                    initialSubView={contactsInitialSubView}
                    onSubViewChange={(sub) => setContactsInitialSubView(sub)}
                    navigationTrigger={contactsNavTrigger}
                    onCreateContact={handleCreateContact}
                    onUpdateContact={handleUpdateContact}
                    onDeleteContact={handleDeleteContact}
                    companyUsage={companyUsage}
                    contactUsage={contactUsage}
                    onCreateCompany={handleCreateCompany}
                    onUpdateCompany={handleUpdateCompany}
                    onDeleteCompany={handleDeleteCompany}
                    onEnrichContact={handleEnrichContact}
                    onEnrichCompany={handleEnrichCompany}
                    onBatchEnrichAll={handleBatchEnrichAll}
                    onAddContactActivity={handleAddContactActivity}
                    canSendContactEmail={canSendContactEmail}
                    canSendCompanyEmail={canSendCompanyEmail}
                    onRefreshList={async (sub) => refreshCrmListing(sub === 'COMPANIES' ? 'companies' : 'contacts')}
                    contactsRefreshKey={`${contacts.length}:${contactsRevision}`}
                    canEditContacts={canCreateContactInPanel}
                    canDeleteContacts={canDeleteContactsInList}
                    canEditCompanies={canCreateCompanyInPanel}
                    canDeleteCompanies={canDeleteCompaniesInList}
                    canExportCrm={canExportCrmList}
                    ownerOptions={dealOwnerOptions}
                    listUserKey={activeRbacUser?.id || activeRbacUser?.email || null}
                  />
                )}

                {activeModule === 'MARKETING_FORMS' && (
                  <FormsBuilderTab
                    marketingView={marketingSubView}
                    onMarketingViewChange={setMarketingSubView}
                    onMarketingEmailsCountChange={setMarketingEmailsCount}
                    forms={webForms}
                    submissions={formSubmissions}
                    summary={formsSummary}
                    onSubmitForm={handleSubmitForm}
                    onCreateForm={handleCreateForm}
                    onUpdateForm={handleUpdateForm}
                    onDeleteForm={handleDeleteForm}
                    onRunHubSpotMigration={handleRunHubSpotMigration}
                    onNavigateToServiceDesk={() => setActiveModule('SERVICE_DESK')}
                    onNavigateToDeals={() => {
                      setLastCrmSubModule('DEALS_KANBAN');
                      setActiveModule('DEALS_KANBAN');
                    }}
                  />
                )}

                {activeModule === 'AUTOMATIONS' && (
                  <AutomationsSequencesTab
                    workflows={workflows}
                    executions={workflowExecutions}
                    sequences={sequences}
                    enrollments={enrollments}
                    contacts={contacts}
                    deals={deals}
                    onToggleWorkflow={handleToggleWorkflow}
                    onTriggerWorkflowTest={handleTriggerWorkflowTest}
                    onCreateWorkflow={handleCreateWorkflow}
                    onEnrollContact={handleEnrollContactSequence}
                    onAdvanceStep={handleAdvanceSequenceStep}
                    onRecordInteraction={handleSequenceInteraction}
                    onCreateSequence={handleCreateSequence}
                    onSequencesChanged={() => fetchAllCrmData()}
                  />
                )}

                {activeModule === 'DATA_HEALTH' && (
                  <DataHealthTab
                    systemScope="crm"
                    hubspotPendingAccess={hubspotPendingAccess}
                    summary={healthSummary}
                    duplicates={duplicates}
                    contacts={contacts}
                    companies={companies}
                    erpData={erpData}
                    initialScope={dataHealthScope}
                    onNavigateToErpSection={(sec, subId) => {
                      setErpInitialSection((sec as GestaoClickMenuSection) || 'INICIO');
                      setActiveModule('ERP_GESTAOCLICK');
                    }}
                    loading={loadingAll}
                    onRefresh={() => fetchAllCrmData()}
                    onMergeDuplicate={handleMergeDuplicate}
                    onAutoClean={handleAutoClean}
                    onEnrichEntity={async (entityType, entityId) => {
                      if (entityType === 'CONTACT') {
                        await handleEnrichContact(entityId);
                      } else {
                        await handleEnrichCompany(entityId);
                      }
                    }}
                    onNavigateToContact={(contactId) => {
                      setInitialContactIdForDrawer(contactId);
                      setLastCrmSubModule('CONTACTS_COMPANIES');
                      setActiveModule('CONTACTS_COMPANIES');
                    }}
                  />
                )}
              </div>
            </div>
          )}
          </>)}
        </main>
      </div>

      {showHomeScreenModal && activeRbacUser && (
        <HomeScreenPreferenceModal
          userName={(activeRbacUser.name || '').split(' ')[0] || 'usuário'}
          access={userModuleAccess}
          savedScreenId={homeScreenPreference}
          onSave={handleSaveHomeScreen}
          onClose={() => setShowHomeScreenModal(false)}
        />
      )}

      {showUserAccountModal && activeRbacUser && (
        <UserAccountModal
          user={activeRbacUser}
          onClose={() => setShowUserAccountModal(false)}
          onUserUpdated={async (updated) => {
            setActiveRbacUser(updated);
            await fetchAllCrmData();
          }}
          onOpenAdminIam={canOpenAdminCentralUi ? () => setActiveModule("ADMIN_RBAC") : undefined}
          homeScreenLabel={
            homeScreenPreference && systemHasAccess(getHomeScreen(homeScreenPreference).system, userModuleAccess)
              ? `${getHomeScreen(homeScreenPreference).system === 'CHAMADOS' ? 'Desk Service' : getHomeScreen(homeScreenPreference).system} - ${getHomeScreen(homeScreenPreference).label}`
              : canChooseHomeScreen
                ? 'Não definida (Visão Geral do primeiro sistema)'
                : 'Apenas um sistema disponível'
          }
          canChooseHomeScreen={canChooseHomeScreen}
          onOpenHomeScreenPreference={() => {
            setShowUserAccountModal(false);
            setShowHomeScreenModal(true);
          }}
          onLogout={async () => {
            document.cookie = "stihub_session=; path=/; max-age=0; SameSite=Lax";
            document.cookie = "stihub_logged_out=1; path=/; max-age=86400; SameSite=Lax";
            try {
              window.localStorage.removeItem("stihub_active_session_v1");
            } catch {}
            await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
            window.location.href = "/login";
          }}
          onShowToast={showToast}
        />
      )}
    </div>
  );
}

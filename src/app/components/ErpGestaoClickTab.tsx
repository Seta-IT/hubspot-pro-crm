'use client';
import { findSalesForProposal, proposalHasSaleMessage } from '../../modules/erp/proposal-sale-lock';
import { CATALOG_QUICK_CREATE_TITLE, catalogQuickCreateInitialValues } from './GenericRecordEditModal';

import React, { useMemo, useRef, useState } from 'react';
import { RowKebabMenu } from './FixedPortalMenu';
import ListRefreshButton from './ListRefreshButton';
import {
  ERP_COLLECTION_URL,
  fetchListingData,
  type ErpCollectionKey,
} from '../lib/list-refresh';
import { ServiceOrderDuplicateModal, ServiceOrderEditorModal } from './ServiceOrderModals';
import {
  SERVICE_ORDER_STATUSES,
  groupServiceOrdersByColumn,
  kanbanQuickAction,
  mergeServiceOrderOverrides,
  nextServiceOrderCode,
  normalizeServiceOrderStatus,
  serviceOrderStatusOptions,
  todayBr,
} from '../../modules/erp/service-order-workflow';
import {
  FileText,
  FileCheck2,
  Receipt,
  Package,
  RefreshCw,
  Plus,
  CheckCircle2,
  Printer,
  Copy,
  ShieldCheck,
  Building2,
  Boxes,
  ArrowUpRight,
  ArrowDownRight,
  Scale,
  X,
  Truck,
  Home,
  Users,
  ShoppingCart,
  Wrench,
  Wallet,
  Headphones,
  BarChart3,
  Settings,
  RotateCcw,
  Eye,
  EyeOff,
  ChevronRight,
  Calendar,
  ExternalLink,
  Search,
  Bell,
  HelpCircle,
  Menu,
  Trash2,
  TrendingUp,
  AlertTriangle,
  History,
  Pencil,
  Briefcase,
} from 'lucide-react';
import {
  Company,
  Contact,
  Deal,
  ErpAssetStatus,
  ErpBankAccount,
  ErpCatalogItem,
  ErpCommercialProposal,
  ErpContractModality,
  ErpRentalEquipmentItem,
  ErpDashboardSummary,
  ErpEmployeeRecord,
  ErpFiscalDocumentType,
  ErpFiscalInvoice,
  ErpFiscalNature,
  ErpFinancialEntry,
  ErpProposalItem,
  ErpProposalVersionEntry,
  ErpPurchaseOrder,
  ErpRentalContract,
  ErpSaleOrder,
  ErpServiceOrder,
  ErpSupplierRecord,
  ErpTaxRegime,
  GestaoClickConfig,
} from '../../db/types';
import { formatBRL } from './ui-helpers';
import { dropPendingProposal, removeProposalFromListPage, removeRowsById, requestDelete } from '../lib/list-delete-sync';
import ErpFinanceiroAndBanksView from './ErpFinanceiroAndBanksView';
import {
  recordDeletedCatalogItem,
  recordDeletedCompany,
  recordDeletedContract,
  recordDeletedEmployee,
  recordDeletedInvoice,
  recordDeletedProposal,
  recordDeletedPurchaseOrder,
  recordDeletedSaleOrder,
  recordDeletedServiceOrder,
  recordDeletedSupplier,
  recordUpsertedCatalogItem,
  recordUpsertedCompany,
  recordUpsertedContract,
  recordUpsertedEmployee,
  recordUpsertedInvoice,
  recordUpsertedProposal,
  recordUpsertedPurchaseOrder,
  recordUpsertedSaleOrder,
  recordUpsertedServiceOrder,
  recordUpsertedSupplier,
  recordUpsertedDeal,
} from '../lib/durable-storage';
import { buildProposalDisplayCodeMap, formatProposalDisplayCode, nextGcProposalNumber } from '../lib/proposal-number';
import { appendClientProposalVersion, buildProposalVersionShortUrl, buildInternalProposalUrl, buildSnapshotFromProposal, proposalFromVersionSnapshot, proposalSetupFeeLabel, resolveProposalAmountDisplay } from '../lib/proposal-share';
import { displayProposalTitle } from '../lib/proposal-title';
import { displayProposalVersionSummary } from '../lib/proposal-version-summary';
import { buildProposalCopyDraft, proposalCopyCreatedToast } from '../lib/proposal-copy';
import {
  proposalMatchesStatusFilter,
  proposalStatusBadge,
  proposalStatusChoices,
  proposalStatusFamilyForListTab,
  proposalStatusOptions,
} from '../lib/proposal-status';
import {
  applyProposalSaveToListPage,
  emptyProposalListCounts,
  reconcileProposalListPage,
  type ProposalListSnapshot,
} from '../lib/proposal-list-sync';
import { buildDefaultTechnicalSupportClauses, displayProposalTechnicalClauses, isTechnicalSupportProposal } from '../lib/proposal-technical-clauses';
import { addCalendarDays, isoToBrDate, localIsoDate } from '../lib/br-date';
import { DEFAULT_PROPOSAL_VALIDITY_DAYS } from '../lib/proposal-validity';
import GestaoClickDashboard from './GestaoClickDashboard';
import type { ErpLiveDashboard } from '../../modules/erp/dashboard-metrics';
import { ProposalTemplateSelect } from './ProposalTemplateSelect';
import {
  CONTRACT_DOCUMENT_TEMPLATES,
  buildStandaloneContractA4Html,
  downloadInvoicePdfOnDemand,
  buildStandaloneInvoiceHtml,
  loadReceiptTemplateStyle,
  saveReceiptTemplateStyle,
  matchInvoicesForContract,
  printOrDownloadContractA4,
  receiptInvoiceReferenceLabel,
  receiptItemDescription,
} from '../lib/contract-billing-utils';
import {
  ContractAuxOptionsManager,
  ContractBillingHistoryPanel,
  ContractVersionHistoryPanel,
  ReceiptDraftPreviewModal,
} from './ContractBillingPanels';
import GestaoClickSidebar, { GESTAO_CLICK_MENU_TREE, erpReportTitle } from './GestaoClickSidebar';
import SebraeImportNfeWorkspace from './SebraeImportNfeWorkspace';
import ImportFilePicker from './ImportFilePicker';
import FiscalSettingsPanel from './FiscalSettingsPanel';
import ProposalNoteDefaultsPage from './ProposalNoteDefaultsPage';
import ProductNfeWorkspace from './ProductNfeWorkspace';
import ProductNfeForm from './ProductNfeForm';
import SaleEmitFiscalMenu, { nfeLabelForSale } from './SaleEmitFiscalMenu';
import SaleEditForm from './SaleEditForm';
import type { ProductNfeDraftInput } from '../../modules/erp/product-nfe-engine';
import { saleOrderFromProposal } from '../../modules/erp/sale-to-product-nfe';
import { decodeImportFileBytes, MAX_IMPORT_FILE_BYTES } from '../../modules/erp/sebrae-nfe-import-engine';
import { defaultIssuerAddressLine } from '../lib/company-issuer-address';
import StiHubAdminRbacPanel from './StiHubAdminRbacPanel';
import { lastNumberFromCodes } from '../lib/erp-general-settings';

/** Fiscal: nome curto de cada subtela (mesmos rótulos da sidebar, sem CFOP nem legislação). */
const FISCAL_SUBSCREEN_TITLES: Record<string, string> = {
  FIS_TODAS: 'Todas as notas e faturas',
  FIS_PRODUTOS: 'Notas de produtos',
  FIS_SERVICOS: 'Notas de serviços',
  FIS_CONSUMIDOR: 'Notas do consumidor',
  FIS_IMPORTACAO: 'NF-e de importação',
  FIS_COMPRAS: 'Notas de compras',
  FIS_AUXILIARES: 'Opções auxiliares',
};
import {
  filterErpMenuTree,
  firstVisibleErpConfigItem,
  gestaoClickDeniedMessage,
  isErpConfigItemVisible,
} from '../lib/erp-config-access';
import { useErpConfigAccess } from './useErpConfigAccess';
import GestaoClickCompanyModal from './GestaoClickCompanyModal';
import { planOpenErpCustomer } from '../lib/open-erp-customer';
import DataHealthTab from './DataHealthTab';
import CompanySuggestionModal from './CompanySuggestionModal';
import type { MergeSelectedPayload } from '../lib/company-merge-de-para-ui';
import type { CompanyChoicePayload, CompanySuggestionItem, CompanySuggestionMode, CompanySummaryItem } from '../lib/company-suggestion-ui';
import { CrmEmailTemplate, StiHubRbacState, StiHubUserRecord } from '../../db/types';
import {
  CATALOG_ITEM_EDITOR_FIELDS,
  ContractEditModal,
  GenericFieldSpec,
  GenericRecordEditModal,
  InvoiceEditModal,
  ProposalEditModal,
  SERVICE_ORDER_EDITOR_FIELDS,
} from './ErpEditModals';
import { Edit3, Mail } from 'lucide-react';
import ClientEmailComposerModal, { ClientEmailInitialPayload } from './ClientEmailComposerModal';
import { withoutEmailHistoryBccList } from '../lib/email-send-history';
import { buildProposalCrmEmailPayload } from '../lib/proposal-crm-email-payload';
import { copySignedProposalLink, copySignedProposalVersionLink, openSignedProposalLink, openWithSignedProposalLink } from '../lib/proposal-link-client';
import { copyInternalProposalLink, openInternalProposalLink } from '../lib/internal-proposal-summary';
import { downloadServiceOrderPdfFromModel, fetchServiceOrderDocument } from '../lib/service-order-pdf-client';
import { buildServiceOrderEmailPayload } from '../lib/service-order-email-payload';
import { serviceOrderEquipmentSummary, serviceOrderItemsFromRentalContract } from '../../modules/erp/service-order-items';
import { computeServiceOrderAlerts, SERVICE_ORDER_RECURRENCE_LABEL, type ServiceOrderAlert } from '../../modules/erp/service-order-schedule';
import { copySignedInvoiceLink } from '../lib/invoice-link-client';
import { buildIssuedInvoiceEmailPayload, findLinkedRentalContract } from '../lib/invoice-email-payload';
import { buildContractEmailPayload } from '../lib/contract-email-payload';
import { assignInternalFlowHref, hrefAfterProposalSave, stripConsumedSendParams } from '../lib/proposal-validity-return';
import { isIssuedInvoiceStatus } from '../../modules/erp/invoice-send-attachments';
import { productNfeComplementaryFromStored } from '../../modules/erp/nfe-inf-cpl';
import {
  countRecordUsage,
  formatRecordUsageText,
  parseRecordInUseResponse,
  recordUsageTotal,
  type RecordUsageKind,
  type RecordUsageRef,
  type RecordUsageSources,
} from '../../modules/erp/record-in-use';
import { CannotDeleteModal } from './CannotDeleteModal';
import { SetaErpTenPillarsMatrix, SetaErpPdvPosView, SetaErpStockAndPurchasesSubbar } from './SetaErpTenPillarsAndPdv';
import {
  BatchRentalBillingAndEmailModal,
  GestaoClickCustomerEditModal,
  GestaoClickProductEditModal,
  PartialEquipmentReturnProRataModal,
} from './GestaoClickEnrichedModals';

import { formatPhoneForDisplay } from '../lib/phone-format';
import LpuPanel from './LpuPanel';
export interface ErpOverviewPayload {
  kpis: {
    monthlyRentalMrr: number;
    totalContractedTcv: number;
    activeContractsCount: number;
    totalRentedEquipments: number;
    openProposalsCount: number;
    totalInvoicesCount: number;
    totalRentalBilled: number;
    issSavedBySv31Stf: number;
    totalReceivablesOpen: number;
    totalReceivablesPaid: number;
    totalPayables: number;
  };
  proposals: ErpCommercialProposal[];
  /** 04/11/2026: 'table' => orcamentos na tabela erp_proposals (lista paginada pela API). */
  proposalsStorage?: 'table';
  proposalsTotal?: number;
  proposalsNextNumber?: number;
  rentalContracts: ErpRentalContract[];
  invoices: ErpFiscalInvoice[];
  catalog: ErpCatalogItem[];
  financialEntries: ErpFinancialEntry[];
  gestaoClickConfig: GestaoClickConfig;
  bankAccounts?: ErpBankAccount[];
  dashboardSummary?: ErpDashboardSummary;
  salesOrders?: ErpSaleOrder[];
  serviceOrders?: ErpServiceOrder[];
  suppliers?: ErpSupplierRecord[];
  employees?: ErpEmployeeRecord[];
  purchaseOrders?: ErpPurchaseOrder[];
}

interface ErpGestaoClickTabProps {
  erpData: ErpOverviewPayload | null;
  companies: Company[];
  contacts: Contact[];
  deals: Deal[];
  onRefresh: () => Promise<void>;
  /** Recarrega só a listagem de clientes (GET /api/companies), sem o bootstrap inteiro. */
  onRefreshCompanies?: () => Promise<boolean>;
  onShowToast: (msg: string) => void;
  initialSection?: GestaoClickMenuSection;
  initialSubId?: string;
  navigationTrigger?: number;
  /** Quando o menu único do sti-hub está visível, esconde a sidebar própria do ERP. */
  hideSidebar?: boolean;
  /** Notifica a secao ativa (usado para "Definir como padrao" no header). */
  onSectionChange?: (section: GestaoClickMenuSection) => void;
  onSubIdChange?: (subId: string) => void;
  targetEntity?: { type: string; id: string; query?: string } | null;
  onClearTargetEntity?: () => void;
  autoOpenNewProposalTrigger?: number;
  prefillProposalFromDeal?: Deal | null;
  rbacState?: StiHubRbacState | null;
  emailTemplates?: CrmEmailTemplate[];
  activeUser?: StiHubUserRecord | null;
  onSelectActiveUser?: (user: StiHubUserRecord) => void;
  canAccessCrm?: boolean;
  onOpenLinkedDeal?: (dealId: string) => void;
  /** Busca e situação restauradas da URL (F5 na lista de orçamentos/contratos). */
  initialListSearch?: string;
  initialListStatus?: string;
  onListFiltersChange?: (filters: { search: string; status: string }) => void;
}

export type GestaoClickMenuSection =
  | 'INICIO'
  | 'CADASTROS'
  | 'ITENS'
  | 'ORCAMENTOS'
  | 'VENDAS'
  | 'ORDENS_SERVICOS'
  | 'ESTOQUE'
  | 'FINANCEIRO'
  | 'FISCAL'
  | 'CONTRATOS'
  | 'ATENDIMENTOS'
  | 'RELATORIOS'
  | 'DATA_HEALTH_ERP'
  | 'CONFIGURACOES';


export function inferContractModality(ctr: ErpRentalContract): ErpContractModality {
  if (ctr.modality) return ctr.modality;
  const titleLower = (ctr.title || "").toLowerCase();
  if (
    titleLower.includes("assinatura") ||
    titleLower.includes("scm") ||
    titleLower.includes("link dedicado") ||
    titleLower.includes("fibra")
  ) {
    return "ASSINATURA";
  }
  if (
    (titleLower.includes("serviço") || titleLower.includes("servico") || titleLower.includes("noc") || titleLower.includes("manutenção")) &&
    !titleLower.includes("locação") &&
    !titleLower.includes("locacao")
  ) {
    return "SERVICO";
  }
  if (
    (titleLower.includes("locação") || titleLower.includes("locacao")) &&
    (titleLower.includes("serviço") || titleLower.includes("noc") || titleLower.includes("híbrido") || titleLower.includes("voz ip"))
  ) {
    return "HIBRIDO";
  }
  return "LOCACAO";
}

/** Pacote I: mensagem de erro do PATCH /api/erp/gestaoclick/config (403 sem permissao, 400 campo invalido). */
async function gcConfigErrorMessage(res: Response): Promise<string> {
  const j = (await res.json().catch(() => null)) as { error?: string } | null;
  const denied = gestaoClickDeniedMessage(res.status, 'config');
  if (denied) return denied;
  return j?.error || 'Não foi possível salvar a configuração fiscal.';
}

function getModalityBadgeMeta(modality: ErpContractModality) {
  switch (modality) {
    case "SERVICO":
      return {
        label: "Serviços Técnicos (LC 116 01.07)",
        cls: "bg-indigo-100 text-indigo-800 border border-indigo-200",
      };
    case "ASSINATURA":
      return {
        label: "Assinatura / Telecom SCM (Mod. 62)",
        cls: "bg-purple-100 text-purple-800 border border-purple-200",
      };
    case "HIBRIDO":
      return {
        label: "Híbrido (Locação SV 31 + NOC LC 116)",
        cls: "bg-cyan-100 text-cyan-900 border border-cyan-200",
      };
    default:
      return {
        label: "Locação (0% ISS — SV 31 STF)",
        cls: "bg-emerald-50 text-emerald-800 border border-emerald-200",
      };
  }
}

function getContractStatusBadgeMeta(status: ErpRentalContract["status"]) {
  switch (status) {
    case "ATIVO":
      return { label: "ATIVO", cls: "bg-emerald-100 text-emerald-800 border border-emerald-300" };
    case "EM_IMPLANTACAO":
      return { label: "EM IMPLANTAÇÃO", cls: "bg-blue-100 text-blue-800 border border-blue-300" };
    case "RENOVACAO_PROXIMA":
      return { label: "RENOVAÇÃO PRÓXIMA", cls: "bg-amber-100 text-amber-800 border border-amber-300" };
    case "ENCERRADO":
      return { label: "ENCERRADO", cls: "bg-slate-200 text-slate-700 border border-slate-300" };
    default:
      return { label: status, cls: "bg-slate-100 text-slate-700 border border-slate-200" };
  }
}

function computeContractValidityInfo(endDateStr: string, status: ErpRentalContract["status"]) {
  if (!endDateStr) {
    return { daysRemaining: 365, label: "Vigência ativa", cls: "bg-slate-100 text-slate-700", isWarning: false };
  }
  const endMs = new Date(`${endDateStr.slice(0, 10)}T23:59:59Z`).getTime();
  if (Number.isNaN(endMs)) {
    return { daysRemaining: 365, label: `Até ${endDateStr}`, cls: "bg-slate-100 text-slate-700", isWarning: false };
  }
  const diffDays = Math.ceil((endMs - Date.now()) / 86400000);
  if (status === "ENCERRADO") {
    return { daysRemaining: diffDays, label: "Contrato Encerrado", cls: "bg-slate-200 text-slate-700", isWarning: false };
  }
  if (diffDays < 0) {
    return {
      daysRemaining: diffDays,
      label: `Vencido há ${Math.abs(diffDays)} dia(s)`,
      cls: "bg-rose-100 text-rose-800 border border-rose-300",
      isWarning: true,
    };
  }
  if (diffDays <= 60) {
    return {
      daysRemaining: diffDays,
      label: `Vence em ${diffDays} dia(s) (Janela de Renovação)`,
      cls: "bg-amber-100 text-amber-900 border border-amber-300",
      isWarning: true,
    };
  }
  return {
    daysRemaining: diffDays,
    label: `Faltam ${diffDays} dias`,
    cls: "bg-emerald-50 text-emerald-800 border border-emerald-200",
    isWarning: false,
  };
}

export default function ErpGestaoClickTab({
  erpData,
  companies,
  contacts,
  deals,
  onRefresh: onRefreshApp,
  onRefreshCompanies,
  onShowToast,
  initialSection,
  initialSubId,
  navigationTrigger,
  hideSidebar = false,
  onSectionChange,
  onSubIdChange,
  targetEntity,
  onClearTargetEntity,
  autoOpenNewProposalTrigger,
  prefillProposalFromDeal,
  rbacState,
  emailTemplates = [],
  activeUser,
  onSelectActiveUser,
  canAccessCrm = false,
  onOpenLinkedDeal,
  initialListSearch,
  initialListStatus,
  onListFiltersChange,
}: ErpGestaoClickTabProps) {
  const [activeSection, setActiveSection] = useState<GestaoClickMenuSection>(
    initialSection || "INICIO"
  );
  const [activeSubId, setActiveSubId] = useState<string>("INICIO");
  // Telas dedicadas de Configurações (padrão GestãoClick): sem o cabeçalho genérico, o banner e as abas da Central.
  const isDedicatedCfgScreen = activeSection === 'CONFIGURACOES' && (activeSubId === 'CFG_CERTIFICADO' || activeSubId === 'CFG_GERAIS' || activeSubId === 'CFG_ORCAMENTO_OBS' || activeSubId === 'CFG_MCP' || activeSubId === 'CFG_APPS');
  // B2: Configurações por permissão (sessão do servidor + matriz rbac.ts). null = carregando (fail closed).
  const erpConfigAccess = useErpConfigAccess(activeUser?.id ?? null);
  // Sync GestãoClick e regime/parâmetros fiscais: mesma regra do gestaoClickPrivilege do servidor (2FA + admin ou ERP FULL).
  const canSyncGestaoClick = erpConfigAccess?.canSyncGestaoClick === true;
  const visibleMenuTree = useMemo(() => filterErpMenuTree(GESTAO_CLICK_MENU_TREE, erpConfigAccess), [erpConfigAccess]);
  const cfgScreenAllowed = activeSection !== 'CONFIGURACOES' || isErpConfigItemVisible(erpConfigAccess, activeSubId);
  // Relatórios: indicadores para quem tem 'erp.relatorios_logs' na matriz; administração (empresa, regime,
  // sincronização e a Central) só para admin com 2FA.
  const reportsScreenAllowed = activeSection !== 'RELATORIOS' || erpConfigAccess?.canViewReports === true;
  // Limpeza visual 02/11 (Marcéllo): Configurações sem cabeçalho, KPIs, banner nem ações repetidas;
  // Relatórios só com o título. A Central abre só em Configurações (admin com 2FA, regra B2).
  React.useEffect(() => {
    if (!erpConfigAccess || activeSection !== 'RELATORIOS' || erpConfigAccess.canViewReports) return;
    setActiveSection('INICIO');
    setActiveSubId('INICIO');
  }, [erpConfigAccess, activeSection]);
  // Aberto pela URL/estado sem permissão: vai para o primeiro item permitido ou para o Início.
  React.useEffect(() => {
    if (!erpConfigAccess || activeSection !== 'CONFIGURACOES') return;
    if (isErpConfigItemVisible(erpConfigAccess, activeSubId)) return;
    const cfgGroup = GESTAO_CLICK_MENU_TREE.find((g) => g.id === 'CONFIGURACOES');
    const fallback = firstVisibleErpConfigItem(erpConfigAccess, (cfgGroup?.subItems || []).map((x) => x.id));
    if (fallback) {
      setActiveSubId(fallback);
    } else {
      setActiveSection('INICIO');
      setActiveSubId('INICIO');
    }
  }, [erpConfigAccess, activeSection, activeSubId]);
  // Numerações: último número real a partir dos registros carregados; sem base => vazio.
  const erpNumberingBase = useMemo<Record<string, number | null>>(
    () => ({
      orcamentos:
        erpData?.proposalsStorage === 'table'
          ? erpData.proposalsNextNumber
            ? erpData.proposalsNextNumber - 1
            : null
          : lastNumberFromCodes((erpData?.proposals || []).map((p) => p.code)),
      vendas: lastNumberFromCodes((erpData?.salesOrders || []).map((o) => o.code)),
      ordensServico: lastNumberFromCodes((erpData?.serviceOrders || []).map((o) => o.code)),
      locacoes: lastNumberFromCodes((erpData?.rentalContracts || []).map((c) => c.contractNumber)),
      compras: lastNumberFromCodes((erpData?.purchaseOrders || []).map((o) => o.code)),
    }),
    [erpData]
  );
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [erpMobileDrawerOpen, setErpMobileDrawerOpen] = useState(false);
  const [editingProposal, setEditingProposalRaw] = useState<ErpCommercialProposal | null>(null);
  const [proposalEditorFocus, setProposalEditorFocus] = useState<'validUntil' | null>(null);
  // Modo tabela (erp_proposals): a lista traz resumos (__summary, sem historico/textos longos);
  // Editar sempre abre o registro completo vindo de GET /api/erp/proposals/:id.
  const proposalsTableMode = erpData?.proposalsStorage === 'table';
  const setEditingProposal = (p: ErpCommercialProposal | null, opts?: { focus?: 'validUntil' }) => {
    setProposalEditorFocus(opts?.focus ?? null);
    if (!p || !(p as unknown as Record<string, unknown>).__summary) {
      setEditingProposalRaw(p);
      return;
    }
    fetch(`/api/erp/proposals/${encodeURIComponent(p.id)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        const full = j && j.data && !Array.isArray(j.data) ? (j.data as ErpCommercialProposal) : null;
        if (full) setEditingProposalRaw(full);
        else onShowToast('Não foi possível abrir o orçamento completo. Tente de novo.');
      })
      .catch(() => onShowToast('Não foi possível abrir o orçamento completo. Tente de novo.'));
  };
  const [isCreatingProposalModal, setIsCreatingProposalModal] = useState<boolean>(false);
  const [proposalsSearch, setProposalsSearch] = useState<string>(initialSection === "ORCAMENTOS" ? (initialListSearch || "") : "");
  const [proposalsStatusFilter, setProposalsStatusFilter] = useState<string>(initialSection === "ORCAMENTOS" && initialListStatus && initialListStatus !== "TODOS" ? initialListStatus : "TODOS");
  const [proposalsViewMode, setProposalsViewMode] = useState<"CARDS" | "TABLE">("TABLE");
  // Modo tabela: pagina corrente da lista (busca/situacao/tipo filtrados no servidor).
  const PROPOSALS_PAGE_SIZE = 50;
  const [proposalsOffset, setProposalsOffset] = useState<number>(0);
  const [proposalsPage, setProposalsPage] = useState<{
    data: ErpCommercialProposal[];
    total: number;
    counts: { TODOS: number; PRODUTOS: number; LOCACAO: number; SERVICOS: number };
  } | null>(null);
  const [proposalsPageLoading, setProposalsPageLoading] = useState<boolean>(false);
  // Gravações ainda não vistas num GET da lista. O journal local não alimenta esta tabela.
  const proposalListOverridesRef = useRef<ErpCommercialProposal[]>([]);
  const proposalsSearchInputRef = useRef<HTMLInputElement>(null);
  const [proposalListOverrides, setProposalListOverrides] = useState<ErpCommercialProposal[]>([]);
  const [proposalsRefreshNonce, setProposalsRefreshNonce] = useState(0);
  const [erpListOverrides, setErpListOverrides] = useState<Partial<Record<ErpCollectionKey, unknown[]>>>({});
  const [refreshingListing, setRefreshingListing] = useState<string | null>(null);
  const proposalListEpochRef = useRef(0);
  // Exclusão/recarga central das listagens. Toda tela (e os filhos) chama este onRefresh:
  // além de recarregar o app, recarrega as listagens que o usuário atualizou à mão
  // (erpListOverrides tem prioridade sobre erpData e ficava com a linha excluída).
  const erpListOverridesRef = useRef(erpListOverrides);
  erpListOverridesRef.current = erpListOverrides;
  const onRefresh = async () => {
    await onRefreshApp();
    const keys = Object.keys(erpListOverridesRef.current) as ErpCollectionKey[];
    if (!keys.length) return;
    await Promise.all(
      keys.map(async (key) => {
        const result = await fetchListingData(ERP_COLLECTION_URL[key]).catch(() => null);
        if (result?.ok) setErpListOverrides((prev) => (key in prev ? { ...prev, [key]: result.data } : prev));
      })
    );
  };
  /**
   * Chamar SÓ depois que o servidor confirmou a exclusão. Tira a linha de todas as cópias da lista
   * (página do servidor, pendências de gravação, listagem atualizada à mão) e recarrega.
   */
  const afterRecordsDeleted = async (key: ErpCollectionKey | 'proposals', ids: string[]) => {
    if (!ids.length) return;
    if (key === 'proposals') {
      proposalListEpochRef.current += 1; // descarta GET que saiu antes da exclusão
      let pending = proposalListOverridesRef.current;
      for (const id of ids) pending = dropPendingProposal(pending, id);
      proposalListOverridesRef.current = pending;
      setProposalListOverrides(pending);
      setProposalsPage((prev) => ids.reduce((page, id) => removeProposalFromListPage(page, id), prev));
      setSelectedProposalId((cur) => (cur && ids.includes(cur) ? null : cur));
      setProposalsRefreshNonce((n) => n + 1);
    } else {
      setErpListOverrides((prev) => {
        const cur = prev[key] as Array<{ id: string }> | undefined;
        if (!cur) return prev;
        const next = removeRowsById(cur, ids);
        return next === cur ? prev : { ...prev, [key]: next };
      });
    }
    await onRefresh();
  };
  const rememberProposalOnList = (saved: ErpCommercialProposal, isNew: boolean) => {
    proposalListEpochRef.current += 1;
    const next = [saved, ...proposalListOverridesRef.current.filter((row) => row.id !== saved.id)];
    proposalListOverridesRef.current = next;
    setProposalListOverrides(next);
    if (!proposalsTableMode) return;
    const query = {
      isNew,
      status: proposalsStatusFilter,
      type: proposalsTypeParam,
      search: proposalsSearch,
      offset: isNew ? 0 : proposalsOffset,
      pageSize: PROPOSALS_PAGE_SIZE,
    };
    if (isNew && proposalsOffset !== 0) setProposalsOffset(0);
    setProposalsPage((prev) => applyProposalSaveToListPage(prev, saved, query));
  };
  const proposalsTypeParam =
    activeSubId === 'ORC_PRODUTOS' ? 'PRODUTOS' : activeSubId === 'ORC_LOCACAO' ? 'LOCACAO' : activeSubId === 'ORC_SERVICOS' ? 'SERVICOS' : activeSubId === 'ORC_SPARE_PARTS' ? 'SPARE_PARTS' : 'TODOS';
  React.useEffect(() => {
    setProposalsOffset(0);
  }, [proposalsSearch, proposalsStatusFilter, proposalsTypeParam]);
  React.useEffect(() => {
    if (proposalsStatusFilter === 'TODOS') return;
    const allowed = proposalStatusOptions(proposalStatusFamilyForListTab(activeSubId)).map((o) => o.value as string);
    if (!allowed.includes(proposalsStatusFilter)) setProposalsStatusFilter('TODOS');
  }, [activeSubId, proposalsStatusFilter]);
  React.useEffect(() => {
    if (!proposalsTableMode) return;
    let alive = true;
    const t = setTimeout(() => {
      const qs = new URLSearchParams({
        limit: String(PROPOSALS_PAGE_SIZE),
        offset: String(proposalsOffset),
        status: proposalsStatusFilter,
        type: proposalsTypeParam,
      });
      if (proposalsSearch.trim()) qs.set('q', proposalsSearch.trim());
      setProposalsPageLoading(true);
      const epoch = proposalListEpochRef.current;
      // cache: 'no-store': o GET é sempre a mesma URL; sem isso o navegador pode
      // devolver a lista de antes do POST e a linha nova só aparece no refresh.
      fetch(`/api/erp/proposals?${qs.toString()}`, { cache: 'no-store', credentials: 'same-origin' })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          if (!alive || !j || epoch !== proposalListEpochRef.current) return;
          const serverPage: ProposalListSnapshot = {
            data: Array.isArray(j.data) ? j.data : [],
            total: Number(j.total) || 0,
            counts: j.counts || emptyProposalListCounts(),
          };
          const reconciled = reconcileProposalListPage(serverPage, proposalListOverridesRef.current, {
            status: proposalsStatusFilter,
            type: proposalsTypeParam,
            search: proposalsSearch,
            offset: proposalsOffset,
            pageSize: PROPOSALS_PAGE_SIZE,
          });
          proposalListOverridesRef.current = reconciled.pending;
          setProposalListOverrides(reconciled.pending);
          setProposalsPage(reconciled.page);
        })
        .catch(() => null)
        .finally(() => {
          if (alive) {
            setProposalsPageLoading(false);
            setRefreshingListing((cur: string | null) => (cur === 'proposals' ? null : cur));
          }
        });
    }, proposalsSearch.trim() ? 300 : 0);
    return () => {
      alive = false;
      clearTimeout(t);
    };
    // erpData muda a cada onRefresh() => recarrega a pagina depois de salvar/excluir.
    // proposalsRefreshNonce: recarga só desta listagem, sem perder filtros/página.
  }, [proposalsTableMode, proposalsOffset, proposalsSearch, proposalsStatusFilter, proposalsTypeParam, erpData, proposalsRefreshNonce]);
  // Painel em tempo real (19/11/2026): Início e fluxo de caixa calculados pelo servidor com os
  // dados do STI-hub (GET /api/erp/dashboard). Nunca usa o dashboardSummary congelado do seed.
  const [liveDashboard, setLiveDashboard] = useState<ErpLiveDashboard | null>(null);
  const [liveDashboardLoading, setLiveDashboardLoading] = useState(false);
  const [liveDashboardError, setLiveDashboardError] = useState<string | null>(null);
  const [liveDashboardNonce, setLiveDashboardNonce] = useState(0);
  const needsLiveDashboard = activeSection === 'INICIO' || activeSection === 'FINANCEIRO';
  React.useEffect(() => {
    if (!needsLiveDashboard) return;
    let alive = true;
    setLiveDashboardLoading(true);
    fetch('/api/erp/dashboard', { cache: 'no-store' })
      .then(async (r) => {
        if (!alive) return;
        if (!r.ok) {
          setLiveDashboardError(r.status === 401 || r.status === 403 ? 'Sem permissão para ver o painel.' : 'Não foi possível calcular o painel agora.');
          return;
        }
        const j = await r.json().catch(() => null);
        if (!alive) return;
        if (j && j.data) {
          setLiveDashboard(j.data as ErpLiveDashboard);
          setLiveDashboardError(null);
        } else {
          setLiveDashboardError('Não foi possível calcular o painel agora.');
        }
      })
      .catch(() => {
        if (alive) setLiveDashboardError('Não foi possível calcular o painel agora.');
      })
      .finally(() => {
        if (alive) setLiveDashboardLoading(false);
      });
    return () => {
      alive = false;
    };
    // erpData muda a cada onRefresh() => recalcula depois de gerar/faturar/baixar.
  }, [needsLiveDashboard, erpData, liveDashboardNonce]);
  const [defaultProposalTemplateStyle, setDefaultProposalTemplateStyle] = useState<NonNullable<ErpCommercialProposal["templateStyle"]>>("CLEAN_CORPORATE_LIGHT");
  const [selectedProposalId, setSelectedProposalId] = useState<string | null>(null);
  const [openProposalMenuId, setOpenProposalMenuId] = useState<string | null>(null);
  const [creatingCrmDealProposalId, setCreatingCrmDealProposalId] = useState<string | null>(null);
  // Base principal (15/12): sugestão de empresa do CRM para o negócio do orçamento (nunca automática).
  const [proposalCompanyChoice, setProposalCompanyChoice] = useState<null | {
    proposalId: string;
    code: string;
    mode: CompanySuggestionMode;
    current: CompanySummaryItem | null;
    suggestions: CompanySuggestionItem[];
    canMerge: boolean;
    canCreate: boolean;
    busy: boolean;
    error: string | null;
  }>(null);

  /** Grava a escolha (modal ou confirmação simples) em POST /resolve-company. */
  const postProposalCompanyChoice = async (proposalId: string, choice: CompanyChoicePayload | MergeSelectedPayload): Promise<{ ok: true; proposal?: ErpCommercialProposal } | { ok: false; error: string }> => {
    const res = await fetch(`/api/erp/proposals/${encodeURIComponent(proposalId)}/resolve-company`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(choice),
    }).catch(() => null);
    const j = res ? await res.json().catch(() => null) : null;
    if (!res || !res.ok) return { ok: false, error: (j && typeof j.error === 'string' && j.error) || (!res ? 'Falha de conexão.' : `Erro ${res.status}.`) };
    return { ok: true, proposal: j?.data?.proposal as ErpCommercialProposal | undefined };
  };

  const pendingCompanyNotice = (code: string) =>
    onShowToast(`Empresa do CRM pendente no orçamento ${code}. Para decidir depois, use "Definir empresa do CRM" no menu do orçamento.`);

  /** Depois de salvar/gerar o negócio: sem empresa => sugere; orçamento novo => sugere unificar. */
  const offerProposalCompanyChoice = async (saved: ErpCommercialProposal, isNew: boolean) => {
    if (!saved || !saved.id || !saved.dealId) return;
    if (saved.companyId && !isNew) return;
    try {
      const res = await fetch(`/api/erp/proposals/${encodeURIComponent(saved.id)}/company-suggestions`, { cache: 'no-store' });
      if (!res.ok) return;
      const j = await res.json().catch(() => null);
      const data = j?.data;
      if (!data) return;
      const suggestions = (data.suggestions || []) as CompanySuggestionItem[];
      const mode = (data.mode === 'UNIFY' ? 'UNIFY' : 'LINK') as CompanySuggestionMode;
      if (mode === 'UNIFY' && !suggestions.length) return;
      const code = showCode(saved);
      const canCreate = data.canCreate !== false;
      if (mode === 'LINK' && !suggestions.length) {
        // Nova 15/12: sem sugestões não abre o modal; criação direta com confirmação simples.
        if (!canCreate) {
          pendingCompanyNotice(code);
          return;
        }
        const ok =
          typeof window !== 'undefined' &&
          window.confirm(`Nenhuma empresa do CRM parecida com "${saved.companyName || 'o cliente'}". Criar esta empresa no CRM para o negócio do orçamento ${code}?`);
        if (!ok) {
          pendingCompanyNotice(code);
          return;
        }
        const r = await postProposalCompanyChoice(saved.id, { action: 'CREATE' });
        if (!r.ok) {
          onShowToast(`Não foi possível criar a empresa: ${r.error}`);
          return;
        }
        if (r.proposal) recordUpsertedProposal(r.proposal);
        onShowToast(`Empresa criada no negócio do orçamento ${code}.`);
        await onRefresh();
        return;
      }
      setProposalCompanyChoice({
        proposalId: saved.id,
        code,
        mode,
        current: (data.company || null) as CompanySummaryItem | null,
        suggestions,
        canMerge: data.canMerge !== false,
        canCreate,
        busy: false,
        error: null,
      });
    } catch {
      // sugestão é opcional: o orçamento e o negócio já foram salvos
    }
  };

  const submitProposalCompanyChoice = async (choice: CompanyChoicePayload | MergeSelectedPayload) => {
    const cur = proposalCompanyChoice;
    if (!cur) return;
    setProposalCompanyChoice({ ...cur, busy: true, error: null });
    const r = await postProposalCompanyChoice(cur.proposalId, choice);
    if (!r.ok) {
      setProposalCompanyChoice({ ...cur, busy: false, error: r.error });
      return;
    }
    if (r.proposal) recordUpsertedProposal(r.proposal);
    setProposalCompanyChoice(null);
    const label =
      choice.action === 'MERGE' || choice.action === 'MERGE_SELECTED' ? 'Empresas mescladas' : choice.action === 'USE' ? 'Empresa vinculada' : choice.action === 'CREATE' ? 'Empresa criada' : 'Empresa mantida';
    onShowToast(`${label} no negócio do orçamento ${cur.code}.`);
    await onRefresh();
  };
  const [expandedProposalSubmenu, setExpandedProposalSubmenu] = useState<"IMPRIMIR" | "COMPARTILHAR" | "GERAR" | null>(null);
  const [statusModalProposal, setStatusModalProposal] = useState<ErpCommercialProposal | null>(null);
  const [statusModalSelectedStatus, setStatusModalSelectedStatus] = useState<ErpCommercialProposal["status"]>("RASCUNHO");
  const [statusModalObservation, setStatusModalObservation] = useState<string>("");
  const [statusModalJustification, setStatusModalJustification] = useState<string>("");
  const [statusModalError, setStatusModalError] = useState<string | null>(null);
  const [statusModalHistoryOpen, setStatusModalHistoryOpen] = useState<boolean>(true);
  const [statusModalVersionsOpen, setStatusModalVersionsOpen] = useState<boolean>(true);
  const [savingProposalStatus, setSavingProposalStatus] = useState<boolean>(false);
  const [selectedCadastroId, setSelectedCadastroId] = useState<string | null>(null);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [editingContract, setEditingContract] = useState<ErpRentalContract | null>(null);
  const [editingContractTab, setEditingContractTab] = useState<
    'DADOS_GERAIS' | 'RENOVAR_VIGENCIA' | 'FATURAMENTO_RECIBOS' | 'REAJUSTE_ADITIVOS' | 'PRODUTOS' | 'EQUIPAMENTOS_PATRIMONIO' | 'DOCUMENTO_HISTORICO'
  >('DADOS_GERAIS');
  const [editingContractReadOnly, setEditingContractReadOnly] = useState<boolean>(false);
  const [editingInvoice, setEditingInvoice] = useState<ErpFiscalInvoice | null>(null);
  const [emailModalPayload, setEmailModalPayload] = useState<ClientEmailInitialPayload | null>(null);
  const [genericModal, setGenericModal] = useState<{
    title: string;
    initialValues: Record<string, unknown>;
    fields: GenericFieldSpec[];
    readOnly?: boolean;
    onSave: (values: Record<string, unknown>) => Promise<void>;
    onDelete?: () => Promise<void>;
    deleteInUse?: boolean;
    deleteUsageText?: string;
  } | null>(null);
  const [hideBalances, setHideBalances] = useState(false);
  const [cadastrosSubTab, setCadastrosSubTab] = useState<
    "CLIENTES" | "FORNECEDORES" | "FUNCIONARIOS" | "TRANSPORTADORAS" | "AUXILIARES"
  >("CLIENTES");
  const [cadastrosSearch, setCadastrosSearch] = useState<string>("");
  const [itensSearch, setItensSearch] = useState<string>("");
  const [vendasSearch, setVendasSearch] = useState<string>("");
  const [saleNfePrefill, setSaleNfePrefill] = useState<{
    saleId: string;
    saleCode: string;
    draft: ProductNfeDraftInput;
    warnings: string[];
    force: boolean;
  } | null>(null);
  const [editingSaleOrder, setEditingSaleOrder] = useState<ErpSaleOrder | null>(null);
  const [viewingSaleOrder, setViewingSaleOrder] = useState(false);
  const [pdvCustomerName, setPdvCustomerName] = useState<string>(
    companies[0]?.name || "CONSUMIDOR FINAL / BALCÃO SETA TELECOM"
  );
  const [pdvSellerName, setPdvSellerName] = useState<string>("Marcelo Mira");
  const [pdvPaymentMethod, setPdvPaymentMethod] = useState<string>("PIX Corporativo");
  const [pdvSelectedSku, setPdvSelectedSku] = useState<string>("GC-EQ-00101");
  const [pdvSelectedQty, setPdvSelectedQty] = useState<string>("1");
  const [pdvCart, setPdvCart] = useState<
    Array<{ sku: string; name: string; quantity: number; unitPrice: number }>
  >([]);
  const [osViewMode, setOsViewMode] = useState<"LISTA" | "PAINEL">("LISTA");
  const [osSearch, setOsSearch] = useState<string>("");
  const [osHistoryOpenId, setOsHistoryOpenId] = useState<string | null>(null);
  const [osTechFilter, setOsTechFilter] = useState<string>("TODOS");
  const [osStatusFilter, setOsStatusFilter] = useState<string>("TODOS");
  const [kardexFilter, setKardexFilter] = useState<"TODOS" | "ENTRADA" | "REMESSA" | "SAIDA">("TODOS");
  const [contractsSubFilter, setContractsSubFilter] = useState<
    "TODOS" | "CTR_LOCACOES" | "CTR_SERVICOS" | "CTR_ASSINATURAS" | "CTR_AUXILIARES"
  >("TODOS");
  const [highlightedContractId, setHighlightedContractId] = useState<string | null>(null);
  const [expandedContractHistoryId, setExpandedContractHistoryId] = useState<string | null>('ctr-loc-101');
  const [highlightedInvoiceId, setHighlightedInvoiceId] = useState<string | null>(null);
  const [contractRowMenuId, setContractRowMenuId] = useState<string | null>(null);
  const [contractStatusPickerFor, setContractStatusPickerFor] = useState<ErpRentalContract | null>(null);
  const [contractReturnFor, setContractReturnFor] = useState<ErpRentalContract | null>(null);
  const [showContractReturnsPanel, setShowContractReturnsPanel] = useState(false);
  const [showContractMoreActions, setShowContractMoreActions] = useState(false);
  const [contractsViewMode, setContractsViewMode] = useState<"LISTA" | "GRADE">("LISTA");
  const [contractsPeriodFilter, setContractsPeriodFilter] = useState<string>("TODOS");
  const [contractMinutaDrafts, setContractMinutaDrafts] = useState<Record<"LOCACAO" | "SERVICO" | "ASSINATURA", string>>(() => {
    const defaults = {
      LOCACAO: CONTRACT_DOCUMENT_TEMPLATES.LOCACAO.clauses.join("\n\n"),
      SERVICO: CONTRACT_DOCUMENT_TEMPLATES.SERVICO.clauses.join("\n\n"),
      ASSINATURA: CONTRACT_DOCUMENT_TEMPLATES.ASSINATURA.clauses.join("\n\n"),
    };
    if (typeof window !== "undefined") {
      try {
        const saved = window.localStorage.getItem("stihub_contract_minutas_v1");
        if (saved) return { ...defaults, ...JSON.parse(saved) };
      } catch {
        // ignore
      }
    }
    return defaults;
  });
  const [contractMinutaPreviewKey, setContractMinutaPreviewKey] = useState<"LOCACAO" | "SERVICO" | "ASSINATURA">("LOCACAO");
  const [contractA4PreviewModal, setContractA4PreviewModal] = useState<{
    contract: ErpRentalContract;
    modality: ErpContractModality;
    html: string;
  } | null>(null);
  const [highlightedProposalId, setHighlightedProposalId] = useState<string | null>(null);
  const [assetSearchQuery, setAssetSearchQuery] = useState<string>("");
  const [assetStatusFilter, setAssetStatusFilter] = useState<"TODOS" | ErpAssetStatus>("TODOS");
  const [readjustModal, setReadjustModal] = useState<{
    contract: ErpRentalContract;
    index: "IPCA" | "IGP-M" | "FIXO" | "IST_ANATEL" | "IST_ANATEL";
    percentage: string;
    note: string;
  } | null>(null);
  const [rmaModal, setRmaModal] = useState<{
    contract: ErpRentalContract;
    equipmentIdx: number;
    newSerialNumber: string;
    newAssetTag: string;
    newStatus: ErpAssetStatus;
  } | null>(null);
  const [partialReturnModalContract, setPartialReturnModalContract] = useState<ErpRentalContract | null>(null);
  const [showBatchBillingModal, setShowBatchBillingModal] = useState<boolean>(false);
  const [selectedContractIdsForBatch, setSelectedContractIdsForBatch] = useState<string[]>([]);
  const [editingCustomerModal, setEditingCustomerModal] = useState<{
    company: Partial<Company> | null;
    isNew: boolean;
    readOnly?: boolean;
  } | null>(null);
  const [editingProductModal, setEditingProductModal] = useState<{
    item: Partial<ErpCatalogItem>;
    isNew: boolean;
  } | null>(null);
  const [customerSearchQuery, setCustomerSearchQuery] = useState<string>("");
  // OS: editor (cliente por combobox), duplicacao e gravacoes locais recentes (Painel/lista).
  const [osEditor, setOsEditor] = useState<{ order: ErpServiceOrder; isNew: boolean } | null>(null);
  const [osDuplicateSource, setOsDuplicateSource] = useState<ErpServiceOrder | null>(null);
  const [osOverrides, setOsOverrides] = useState<Record<string, ErpServiceOrder>>({});
  const [osAlertsShowNoOs, setOsAlertsShowNoOs] = useState(false);
  const [osDragId, setOsDragId] = useState<string | null>(null);
  const [osDragOverCol, setOsDragOverCol] = useState<string | null>(null);
  const [customerStatusFilter, setCustomerStatusFilter] = useState<string>("TODOS");
  const [contractsSearchQuery, setContractsSearchQuery] = useState<string>(initialSection === "CONTRATOS" ? (initialListSearch || "") : "");
  const [contractsStatusFilter, setContractsStatusFilter] = useState<string>(initialSection === "CONTRATOS" && initialListStatus && initialListStatus !== "TODOS" ? initialListStatus : "TODOS");
  const [invoicesSearchQuery, setInvoicesSearchQuery] = useState<string>("");
  const [invoicesStatusFilter, setInvoicesStatusFilter] = useState<string>("TODOS");
  const [syncingGc, setSyncingGc] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Modelo da folha do Recibo de Locação: mesmos modelos da proposta (padrão Clean Corporate Light).
  const [invoiceSheetTemplate, setInvoiceSheetTemplate] = useState(() => loadReceiptTemplateStyle());
  const [selectedInvoiceForPrint, setSelectedInvoiceForPrint] =
    useState<ErpFiscalInvoice | null>(null);
  const [selectedPurchaseForPrint, setSelectedPurchaseForPrint] =
    useState<ErpPurchaseOrder | null>(null);
  const [servicosSubFilter, setServicosSubFilter] = useState<"TODOS" | "FATURA_LOCACAO" | "NFSE_SERVICO">("TODOS");
  // Fiscal: menu único "+ Emitir nota ▾" (só UI; as ações são as mesmas dos antigos botões)
  const [fiscalEmitMenuOpen, setFiscalEmitMenuOpen] = useState(false);
  const [globalUploadedImportFile, setGlobalUploadedImportFile] = useState<{
    content: string;
    fileName: string;
    trigger: number;
  } | null>(null);

  const handleGlobalImportFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      onShowToast(`Arquivo "${file.name}" excede o limite de ${(MAX_IMPORT_FILE_BYTES / 1024 / 1024).toFixed(0)} MB para importação.`);
      e.target.value = "";
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      // #25: detecta UTF-8 x ISO-8859-1 (TXT do Emissor Sebrae)
      const buf = reader.result instanceof ArrayBuffer ? new Uint8Array(reader.result) : new Uint8Array();
      const content = decodeImportFileBytes(buf).text;
      setActiveSection("FISCAL");
      setActiveSubId("FIS_IMPORTACAO");
      setGlobalUploadedImportFile({
        content,
        fileName: file.name,
        trigger: Date.now(),
      });
    };
    reader.readAsArrayBuffer(file);
    e.target.value = "";
  };
  const [produtosSubFilter, setProdutosSubFilter] = useState<"TODOS" | "NFE_VENDA_PRODUTO" | "NFE_REMESSA_LOCACAO" | "NFE_RETORNO_LOCACAO" | "NFCOM_TELECOM">("TODOS");
  const [selectedProposalForPrint, setSelectedProposalForPrint] =
    useState<ErpCommercialProposal | null>(null);
  const [showNewProposalModal, setShowNewProposalModal] = useState(false);
  const [showNewInvoiceModal, setShowNewInvoiceModal] = useState(false);
  const [createdProposalBanner, setCreatedProposalBanner] = useState<{
    proposal: ErpCommercialProposal;
    publicUrl: string;
    printUrl: string;
    crmDeal?: Deal | null;
    crmDealWarning?: string;
  } | null>(null);

  const [propTitle, setPropTitle] = useState("");
  const [propCompanyId, setPropCompanyId] = useState("");
  const [propCustomCompanyName, setPropCustomCompanyName] = useState("");
  const [propCustomCnpj, setPropCustomCnpj] = useState("");
  const [propCustomContactName, setPropCustomContactName] = useState("");
  const [propContactId] = useState("");
  const [propDealId, setPropDealId] = useState("");
  const [propSeller, setPropSeller] = useState(activeUser?.name || ""); // Pacote G
  const [propMonths, setPropMonths] = useState("24");
  const [propReadjustmentIndex, setPropReadjustmentIndex] = useState<"IPCA" | "IGP-M" | "FIXO" | "IST_ANATEL" | "IST_ANATEL">("IPCA");
  const [propModality, setPropModality] = useState<"RENTAL" | "SERVICE" | "HYBRID">("RENTAL");
  const [propSerialNumber, setPropSerialNumber] = useState("");
  const [propPaymentCondition, setPropPaymentCondition] = useState("");
  const [propDeliveryForecast, setPropDeliveryForecast] = useState("10 dias úteis após o aceite");
  const [propSlaTier, setPropSlaTier] = useState("CORPORATIVO_8X5_NBD");
  const [propSku, setPropSku] = useState("");
  const [propQty, setPropQty] = useState("1");
  const [propUnitPrice, setPropUnitPrice] = useState("");
  const [propExtraItems, setPropExtraItems] = useState<
    Array<{
      sku: string;
      description: string;
      fiscalNature: ErpFiscalNature;
      quantity: number;
      unitPrice: number;
    }>
  >([]);

  React.useEffect(() => {
    if (initialSection) {
      setActiveSection(initialSection);
    }
    if (initialSubId) {
      setActiveSubId(initialSubId);
    }
  }, [initialSection, initialSubId, navigationTrigger]);

  React.useEffect(() => {
    if (!onListFiltersChange) return;
    if (activeSection === 'ORCAMENTOS') {
      onListFiltersChange({ search: proposalsSearch, status: proposalsStatusFilter });
    } else if (activeSection === 'CONTRATOS') {
      onListFiltersChange({ search: contractsSearchQuery, status: contractsStatusFilter });
    } else {
      onListFiltersChange({ search: '', status: 'TODOS' });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSection, proposalsSearch, proposalsStatusFilter, contractsSearchQuery, contractsStatusFilter]);

  React.useEffect(() => {
    onSectionChange?.(activeSection);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSection]);

  React.useEffect(() => {
    if (!editingContract) return;
    const id = editingContract.id;
    const fresh = (erpData?.rentalContracts || []).find((c) => c.id === id);
    if (!fresh) return;
    setEditingContract((prev) => {
      if (!prev || prev.id !== id) return prev;
      if (
        prev.lastEmailSentAt === fresh.lastEmailSentAt &&
        prev.lastEmailRecipient === fresh.lastEmailRecipient &&
        JSON.stringify(prev.emailHistory || []) === JSON.stringify(withoutEmailHistoryBccList(fresh.emailHistory))
      ) {
        return prev;
      }
      return {
        ...prev,
        lastEmailSentAt: fresh.lastEmailSentAt,
        lastEmailRecipient: fresh.lastEmailRecipient,
        emailHistory: withoutEmailHistoryBccList(fresh.emailHistory),
      };
    });
  }, [erpData?.rentalContracts, editingContract?.id]);

  React.useEffect(() => {
    onSubIdChange?.(activeSubId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSubId]);

  React.useEffect(() => {
    if (!targetEntity || !erpData) return;
    const { type, id, query } = targetEntity;
    const forgetSendReturn = () => {
      if (typeof window === 'undefined') return;
      const next = stripConsumedSendParams(`${window.location.pathname}${window.location.search}${window.location.hash}`);
      const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      if (next !== current) window.history.replaceState(null, '', next);
    };
    const openProposalEmail = (prop: ErpCommercialProposal) => {
      setEmailModalPayload({
        docType: 'PROPOSAL',
        recipientName: prop.careOf || prop.contactName || prop.companyName,
        recipientEmail: prop.contactEmail || '',
        companyName: prop.companyName,
        companyCnpj: prop.companyCnpj,
        companyId: prop.companyId,
        contactId: prop.contactId,
        documentCode: prop.code,
        amountBrl: prop.monthlyRecurringTotal,
        proposalId: prop.id,
        customSubject: `Proposta Comercial ${prop.code} — Seta Telecom (${prop.companyName})`,
      });
      forgetSendReturn();
    };
    if (type === 'PROPOSAL') {
      setActiveSection('ORCAMENTOS');
      const focus = query === 'validade' ? 'validUntil' as const : undefined;
      const found = erpData.proposals.find((p) => p.id === id || p.code === id);
      if (found) {
        setHighlightedProposalId(found.id);
        setIsCreatingProposalModal(false);
        setEditingProposal(found, focus ? { focus } : undefined);
      } else if ((erpData.proposalsStorage === 'table' || query === 'validade' || query === 'editar') && id) {
        setIsCreatingProposalModal(false);
        setEditingProposal({ id, __summary: true } as unknown as ErpCommercialProposal, focus ? { focus } : undefined);
      }
    } else if (type === 'CONTRACT_EMAIL') {
      setActiveSection('CONTRATOS');
      const ctr = erpData.rentalContracts.find((c) => c.id === id || c.contractNumber === id);
      if (ctr) {
        const contact = ctr.contactId ? contacts.find((c) => c.id === ctr.contactId) : undefined;
        const recipientName = contact ? `${contact.firstName || ''} ${contact.lastName || ''}`.trim() : undefined;
        setEmailModalPayload(buildContractEmailPayload(ctr, {
          invoices: erpData.invoices,
          remessaDocs: erpData.invoices,
          proposals: erpData.proposals,
          recipientName: recipientName || undefined,
        }));
      } else {
        onShowToast('Não foi possível reabrir o envio do e-mail deste contrato.');
      }
      forgetSendReturn();
    } else if (type === 'PROPOSAL_EMAIL') {
      setActiveSection('ORCAMENTOS');
      const prop = erpData.proposals.find((p) => p.id === id || p.code === id);
      if (prop && !(prop as unknown as Record<string, unknown>).__summary) {
        openProposalEmail(prop);
      } else if (id) {
        fetch(`/api/erp/proposals/${encodeURIComponent(id)}`)
          .then((r) => (r.ok ? r.json() : null))
          .then((j) => {
            const full = j && j.data && !Array.isArray(j.data) ? (j.data as ErpCommercialProposal) : null;
            if (full) openProposalEmail(full);
            else onShowToast('Não foi possível reabrir o envio do e-mail desta proposta.');
          })
          .catch(() => onShowToast('Não foi possível reabrir o envio do e-mail desta proposta.'));
        forgetSendReturn();
      } else {
        forgetSendReturn();
      }
    } else if (type === 'CONTRACT') {
      setActiveSection('CONTRATOS');
      const found = erpData.rentalContracts.find((c) => c.id === id || c.contractNumber === id);
      if (found) {
        setHighlightedContractId(found.id);
        setEditingContractReadOnly(false);
        setEditingContractTab('DADOS_GERAIS');
        setEditingContract(found);
      }
    } else if (type === 'PRODUCT') {
      setActiveSection('ITENS');
      const found = erpData.catalog.find((it) => it.id === id || it.gestaoClickCode === id);
      if (found) {
        setSelectedItemId(found.id);
        setEditingProductModal({ item: found, isNew: false });
      }
    } else if (type === 'INVOICE') {
      setActiveSection('FISCAL');
      const found = erpData.invoices.find((inv) => inv.id === id || inv.documentNumber === id);
      if (found) {
        setEditingInvoice(found);
      }
    } else if (type === 'SERVICE_ORDER') {
      setActiveSection('ORDENS_SERVICOS');
      const found = (erpData.serviceOrders || []).find((os) => os.id === id || os.code === id);
      if (found) {
        setOsSearch(found.code);
      } else if (query) {
        setOsSearch(query);
      }
    } else if (type === 'SALE_ORDER') {
      setActiveSection('VENDAS');
      const found = (erpData.salesOrders || []).find((so) => so.id === id || so.code === id);
      setVendasSearch(found ? found.code : query || '');
    } else if (type === 'CUSTOMER') {
      setActiveSection('CADASTROS');
      setCadastrosSubTab('CLIENTES');
      const found = companies.find((c) => c.id === id);
      if (found) {
        setSelectedCadastroId(found.id);
        setEditingCustomerModal({ company: found, isNew: false, readOnly: false });
      }
    } else if (type === 'SUPPLIER') {
      setActiveSection('CADASTROS');
      setCadastrosSubTab('FORNECEDORES');
      if (query) setCustomerSearchQuery(query);
    }
    onClearTargetEntity?.();
  }, [targetEntity, navigationTrigger, erpData, companies]);

  React.useEffect(() => {
    if (autoOpenNewProposalTrigger && autoOpenNewProposalTrigger > 0) {
      setActiveSection("ORCAMENTOS");
      if (prefillProposalFromDeal) {
        setPropTitle(`Proposta Comercial — ${prefillProposalFromDeal.title}`);
        if (prefillProposalFromDeal.companyId) {
          setPropCompanyId(prefillProposalFromDeal.companyId);
        }
        setPropDealId(prefillProposalFromDeal.id);
        const m = prefillProposalFromDeal.contractMonths || 24;
        setPropMonths(String(m));
        const mrr =
          prefillProposalFromDeal.mrr ||
          Math.max(850, Math.round(prefillProposalFromDeal.value / m));
        setPropQty("1");
        setPropUnitPrice(String(mrr));
        setShowNewProposalModal(true);
      } else {
        openFullNewProposalModal("LOCACAO");
      }
    }
  }, [autoOpenNewProposalTrigger, prefillProposalFromDeal]);

  const [invDocType, setInvDocType] = useState<ErpFiscalDocumentType>("FATURA_LOCACAO");
  const [invCfop, setInvCfop] = useState<string>("N/A (Fatura de Locação vinculada à NF-e Remessa CFOP 5.908)");
  const [invCompanyName, setInvCompanyName] = useState("");
  const [invCompanyCnpj, setInvCompanyCnpj] = useState("");
  const [invGrossAmount, setInvGrossAmount] = useState("");
  const [invCompetence, setInvCompetence] = useState(new Date().toISOString().slice(0, 7).split("-").reverse().join("/"));
  const [invDescription, setInvDescription] = useState("");
  // Deve ficar ANTES do early return !erpData (Rules of Hooks). Em dominio novo / bootstrap
  // frio o ERP monta com erpData=null e, ao chegar o payload, um useState depois do return
  // estoura "Application error: a client-side exception has occurred".
  const [rowBillingPreviewContract, setRowBillingPreviewContract] = useState<ErpRentalContract | null>(null);
  const [cannotDeleteText, setCannotDeleteText] = useState<string | null>(null);

  if (!erpData) {
    return (
      <div className="bg-white rounded-[6px] border border-[#cbd6e2] p-8 text-center text-sm text-[#516f90]">
        Carregando STI HUB ERP: Propostas, Locação &amp; Contratos...
      </div>
    );
  }

  const {
    kpis,
    proposals: bootstrapProposals,
    rentalContracts: rentalContractsFromServer,
    invoices: invoicesFromServer,
    catalog: catalogFromServer,
    financialEntries: financialEntriesFromServer,
    gestaoClickConfig,
    bankAccounts: bankAccountsFromServer = [],
    salesOrders: salesOrdersFromServer = [],
    serviceOrders: serviceOrdersFromServer = [],
    suppliers: suppliersFromServer = [],
    employees: employeesFromServer = [],
    purchaseOrders: purchaseOrdersFromServer = [],
  } = erpData;
  const rentalContracts = (erpListOverrides.rentalContracts as ErpRentalContract[] | undefined) ?? rentalContractsFromServer;
  const invoices = (erpListOverrides.invoices as ErpFiscalInvoice[] | undefined) ?? invoicesFromServer;
  const catalog = (erpListOverrides.catalog as ErpCatalogItem[] | undefined) ?? catalogFromServer;
  const financialEntries = (erpListOverrides.financialEntries as ErpFinancialEntry[] | undefined) ?? financialEntriesFromServer;
  const bankAccounts = (erpListOverrides.bankAccounts as ErpBankAccount[] | undefined) ?? bankAccountsFromServer;
  const salesOrders = (erpListOverrides.salesOrders as ErpSaleOrder[] | undefined) ?? salesOrdersFromServer;
  const suppliers = (erpListOverrides.suppliers as ErpSupplierRecord[] | undefined) ?? suppliersFromServer;
  const employees = (erpListOverrides.employees as ErpEmployeeRecord[] | undefined) ?? employeesFromServer;
  const purchaseOrders = (erpListOverrides.purchaseOrders as ErpPurchaseOrder[] | undefined) ?? purchaseOrdersFromServer;
  const serviceOrders: ErpServiceOrder[] = mergeServiceOrderOverrides(
    (erpListOverrides.serviceOrders as ErpServiceOrder[] | undefined) ?? serviceOrdersFromServer,
    osOverrides
  );
  const refreshErpListing = async (key: ErpCollectionKey | 'proposals' | 'companies') => {
    if (refreshingListing) return;
    setRefreshingListing(key);
    try {
      if (key === 'proposals') {
        if (!proposalsTableMode) return;
        setProposalsRefreshNonce((n) => n + 1);
        return;
      }
      if (key === 'companies') {
        const ok = await onRefreshCompanies?.();
        if (ok === false) onShowToast('Não foi possível atualizar a listagem de clientes.');
        if (onRefreshCompanies == null) onShowToast('Não foi possível atualizar a listagem de clientes.');
        return;
      }
      const result = await fetchListingData(ERP_COLLECTION_URL[key]);
      if (!result.ok) {
        onShowToast('Não foi possível atualizar a listagem.');
        return;
      }
      setErpListOverrides((prev) => ({ ...prev, [key]: result.data }));
    } finally {
      if (key !== 'proposals') setRefreshingListing(null);
    }
  };

  // Modo tabela: a lista e a pagina vinda do servidor; senao, as do bootstrap (como antes).
  const proposals: ErpCommercialProposal[] = proposalsTableMode
    ? proposalsPage?.data || []
    : reconcileProposalListPage(
        { data: bootstrapProposals, total: bootstrapProposals.length, counts: emptyProposalListCounts() },
        proposalListOverrides,
        {
          status: proposalsStatusFilter,
          type: proposalsTypeParam,
          search: proposalsSearch,
          offset: 0,
          pageSize: Math.max(1, bootstrapProposals.length + proposalListOverrides.length),
        }
      ).page.data;

  const auxUsageSources = {
    contracts: rentalContracts,
    proposals,
    invoices,
    financialEntries,
    purchaseOrders,
  };

  const openIssuedInvoiceEmail = (inv: (typeof invoices)[number]) => {
    const contract = findLinkedRentalContract(inv, rentalContracts);
    setEmailModalPayload(buildIssuedInvoiceEmailPayload(inv, { contract, remessaDocs: invoices }));
  };

  const handleEmitNfeFromSale = async (sale: ErpSaleOrder) => {
    try {
      const res = await fetch(`/api/erp/vendas/${encodeURIComponent(sale.id)}/nfe`, { cache: 'no-store' });
      const j = (await res.json().catch(() => null)) as {
        error?: string;
        data?: {
          draft: ProductNfeDraftInput;
          warnings?: string[];
          existing?: { nNF?: number | null; serie?: string | null } | null;
        };
      } | null;
      if (res.status === 401 || res.status === 403) {
        onShowToast(j?.error || 'Você precisa da alçada fiscal e do 2FA para emitir NF-e.');
        return;
      }
      if (!res.ok || !j?.data) {
        onShowToast(j?.error || `Não foi possível preparar a NF-e desta venda (${res.status}).`);
        return;
      }
      if (j.data.existing) {
        const ok = window.confirm(
          `Já existe a NF-e #${j.data.existing.nNF} série ${j.data.existing.serie} para a venda #${sale.code}. Deseja cadastrar outra?`
        );
        if (!ok) {
          setActiveSection('FISCAL');
          setActiveSubId('FIS_PRODUTOS');
          return;
        }
      }
      setSaleNfePrefill({
        saleId: sale.id,
        saleCode: sale.code,
        draft: j.data.draft,
        warnings: j.data.warnings || [],
        force: Boolean(j.data.existing),
      });
    } catch (e) {
      onShowToast(e instanceof Error ? e.message : 'Falha ao preparar a NF-e da venda.');
    }
  };

  const handleGenerateInvoiceLink = async (inv: (typeof invoices)[number]) => {
    const r = await copySignedInvoiceLink(inv.id);
    onShowToast(r.ok ? `Link do cliente copiado: ${r.url}` : r.error);
  };

  const recordUsageSources: RecordUsageSources = {
    contracts: rentalContracts,
    proposals,
    deals,
    invoices,
    serviceOrders,
    financialEntries,
    bankAccounts,
    catalog,
  };

  const isRecordInUse = (kind: RecordUsageKind, ref: RecordUsageRef) =>
    recordUsageTotal(countRecordUsage(kind, ref, recordUsageSources)) > 0;

  const usageTextFor = (kind: RecordUsageKind, ref: RecordUsageRef) =>
    formatRecordUsageText(countRecordUsage(kind, ref, recordUsageSources));

  const blockDeleteIfUsed = (kind: RecordUsageKind, ref: RecordUsageRef): boolean => {
    if (!isRecordInUse(kind, ref)) return false;
    setCannotDeleteText(usageTextFor(kind, ref));
    return true;
  };
  const nextProposalCodeHint = (): string =>
    proposalsTableMode
      ? String(erpData.proposalsNextNumber || '')
      : String(nextGcProposalNumber(proposals.map((p) => showCode(p))));

  const handleSyncGestaoClick = async () => {
    setSyncingGc(true);
    try {
      const res = await fetch('/api/erp/gestaoclick/sync', { method: 'POST' });
      if (res.ok) {
        onShowToast('Sincronização do STI HUB ERP concluída!');
        await onRefresh();
      } else {
        onShowToast(gestaoClickDeniedMessage(res.status, 'sync') || 'Não foi possível sincronizar o STI HUB ERP agora.');
      }
    } catch {
      onShowToast('Não foi possível sincronizar o STI HUB ERP agora.');
    } finally {
      setSyncingGc(false);
    }
  };

  const handleChangeTaxRegime = async (taxRegime: ErpTaxRegime) => {
    const res = await fetch('/api/erp/gestaoclick/config', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ taxRegime }),
    });
    if (res.ok) {
      onShowToast(`Regime tributário do ERP alterado para ${taxRegime}!`);
      await onRefresh();
    } else {
      onShowToast(await gcConfigErrorMessage(res)); // Pacote I
    }
  };

  // CISO 30/10: "Gerar contrato/locação" nao converte mais por sessao (o /approve exige o token do
  // link assinado). Abre "Alterar situação" ja em "Aprovado manualmente" (justificativa obrigatoria,
  // sem gerar contrato/fatura); a conversao acontece quando o cliente aceita pelo link.
  const handleApproveProposal = async (proposalId: string) => {
    const localProp = proposals.find((p) => p.id === proposalId || p.code === proposalId);
    if (!localProp) return;
    if (localProp.status === 'CONVERTIDA_CONTRATO' || localProp.convertedContractId) {
      onShowToast(`O orçamento ${localProp.code} já está em contrato/faturamento.`);
      return;
    }
    openProposalStatusModal(localProp, false);
    if (localProp.status !== 'APROVADA') setStatusModalSelectedStatus('APROVADA');
    onShowToast(
      'Contrato e fatura são gerados quando o cliente aceita pelo link assinado ("Copiar link para o cliente"). Aqui você pode registrar uma aprovação manual com justificativa.'
    );
  };

  const handleRenewContract = async (ctr: ErpRentalContract, extraMonths = 12) => {
    setBusyId(`renew-${ctr.id}`);
    try {
      const res = await fetch(
        `/api/erp/rental-contracts/${encodeURIComponent(ctr.id)}/renew`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ months: extraMonths }),
        }
      );
      if (res.ok) {
        const j = await res.json();
        if (j.data) recordUpsertedContract(j.data);
        onShowToast(
          `Vigência do contrato ${ctr.contractNumber} renovada por +${extraMonths} meses (até ${j.data?.endDate})!`
        );
        await onRefresh();
      } else {
        // Fallback client-side renewal
        const parsedEnd = ctr.endDate ? new Date(`${ctr.endDate}T12:00:00Z`) : new Date();
        const base = !Number.isNaN(parsedEnd.getTime()) && parsedEnd.getTime() > Date.now() ? parsedEnd : new Date();
        base.setUTCMonth(base.getUTCMonth() + extraMonths);
        const nextEnd = base.toISOString().slice(0, 10);
        const updated: ErpRentalContract = {
          ...ctr,
          endDate: nextEnd,
          contractMonths: Number(ctr.contractMonths || 24) + extraMonths,
          status: 'ATIVO',
          updatedAt: new Date().toISOString(),
        };
        const saved = await handleSaveEditedContract(updated);
        if (saved) onShowToast(`Vigência do contrato ${ctr.contractNumber} renovada por +${extraMonths} meses (até ${nextEnd})!`);
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleApplyReadjustmentSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!readjustModal) return;
    const { contract, index, percentage, note } = readjustModal;
    const pctNum = Number(percentage);
    if (Number.isNaN(pctNum)) return;
    setBusyId(`readj-${contract.id}`);
    try {
      const res = await fetch(
        `/api/erp/rental-contracts/${encodeURIComponent(contract.id)}/readjust`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            index,
            percentage: pctNum,
            note: note.trim() || undefined,
          }),
        }
      );
      if (res.ok) {
        const j = await res.json();
        if (j.data) recordUpsertedContract(j.data);
        onShowToast(
          `Reajuste anual (${index} +${pctNum.toFixed(2)}%) aplicado ao contrato ${contract.contractNumber}! Novo valor: ${formatBRL(j.data?.monthlyValue || 0)}/mês.`
        );
        setReadjustModal(null);
        await onRefresh();
      } else {
        const factor = 1 + pctNum / 100;
        const prevVal = Number(contract.monthlyValue || 0);
        const newVal = Math.round((prevVal * factor + Number.EPSILON) * 100) / 100;
        const appliedAt = new Date().toISOString().slice(0, 10);
        const updated: ErpRentalContract = {
          ...contract,
          readjustmentIndex: index,
          monthlyValue: newVal,
          equipments: contract.equipments.map((eq) => ({
            ...eq,
            unitMonthlyRent: Math.round((eq.unitMonthlyRent * factor + Number.EPSILON) * 100) / 100,
          })),
          lastReadjustmentDate: appliedAt,
          lastReadjustmentPercent: pctNum,
          readjustmentHistory: [
            {
              id: `readj-${Date.now()}`,
              appliedAt,
              index,
              percentage: pctNum,
              previousMonthlyValue: prevVal,
              newMonthlyValue: newVal,
              note: note.trim() || `Reajuste anual ${index} (+${pctNum.toFixed(2)}%)`,
            },
            ...(contract.readjustmentHistory || []),
          ],
          updatedAt: new Date().toISOString(),
        };
        const saved = await handleSaveEditedContract(updated);
        if (!saved) return;
        setReadjustModal(null);
        onShowToast(
          `Reajuste anual (${index} +${pctNum.toFixed(2)}%) aplicado ao contrato ${contract.contractNumber}!`
        );
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveRmaSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rmaModal) return;
    const { contract, equipmentIdx, newSerialNumber, newAssetTag, newStatus } = rmaModal;
    const nextEquipments = [...contract.equipments];
    if (!nextEquipments[equipmentIdx]) return;
    nextEquipments[equipmentIdx] = {
      ...nextEquipments[equipmentIdx],
      serialNumber: newSerialNumber.trim() || nextEquipments[equipmentIdx].serialNumber,
      assetTag: newAssetTag.trim() || nextEquipments[equipmentIdx].assetTag,
      assetStatus: newStatus,
    };
    const updated: ErpRentalContract = {
      ...contract,
      equipments: nextEquipments,
      updatedAt: new Date().toISOString(),
    };
    const saved = await handleSaveEditedContract(updated);
    if (!saved) return;
    setRmaModal(null);
    onShowToast(
      `Patrimônio / S/N atualizado para ${newSerialNumber.trim()} (${newStatus}) no contrato ${contract.contractNumber}!`
    );
  };

  const handleGenerateContractInvoice = async (contractId: string, options?: Record<string, unknown>) => {
    setBusyId(contractId);
    try {
      const localCtr = rentalContracts.find((c) => c.id === contractId || c.contractNumber === contractId);
      const res = await fetch(`/api/erp/rental-contracts/${encodeURIComponent(contractId)}/generate-invoice`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          competenceMonth: '11/2026',
          ...(localCtr ? { contractSnapshot: localCtr } : {}),
          ...(options || {}),
        }),
      });
      if (res.ok) {
        const j = await res.json();
        if (j.data) {
          recordUpsertedInvoice(j.data);
          setExpandedContractHistoryId(localCtr?.id || contractId);
          setHighlightedInvoiceId(j.data.id);
        }
        onShowToast(
          `Fatura/Recibo de Locação ${j.data?.documentNumber} emitida (0% ISS — Súmula Vinculante 31 STF) e registrada no Histórico do Contrato!`
        );
        await onRefresh();
        if (j.data) setSelectedInvoiceForPrint(j.data);
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleGenerateRentalInvoice = handleGenerateContractInvoice;

  const handleRestoreContractVersion = async (contractId: string, targetVersion: number) => {
    setBusyId(`ver-${contractId}`);
    try {
      const res = await fetch(`/api/erp/rental-contracts/${encodeURIComponent(contractId)}/restore-version`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetVersion,
          restoredBy: activeUser?.name || 'Sistema STI-hub',
        }),
      });
      if (res.ok) {
        const j = await res.json();
        if (j.data) {
          recordUpsertedContract(j.data);
          setEditingContract(j.data);
        }
        onShowToast(`Versão v${targetVersion}.0 restaurada com sucesso no contrato!`);
        await onRefresh();
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleGenerateRemessaNfe = async (contractId: string) => {
    setBusyId(`rem-${contractId}`);
    try {
      const res = await fetch(`/api/erp/rental-contracts/${contractId}/generate-remessa`, {
        method: 'POST',
      });
      if (res.ok) {
        const j = await res.json();
        if (j.data) recordUpsertedInvoice(j.data);
        onShowToast(
          `NF-e de Remessa em Locação ${j.data?.documentNumber} (CFOP 5.908) emitida sem incidência de ICMS/IPI!`
        );
        await onRefresh();
        if (j.data) setSelectedInvoiceForPrint(j.data);
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleMarkInvoicePaid = async (invoiceId: string) => {
    setBusyId(invoiceId);
    try {
      const res = await fetch(`/api/erp/invoices/${invoiceId}/pay`, { method: 'POST' });
      if (res.ok) {
        const j = await res.json();
        if (j.data) recordUpsertedInvoice(j.data);
        onShowToast('Pagamento conciliado! Fatura e lançamento financeiro baixados.');
        await onRefresh();
        if (selectedInvoiceForPrint?.id === invoiceId) {
          setSelectedInvoiceForPrint({ ...selectedInvoiceForPrint, status: 'PAGA' });
        }
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleCreateProposalSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const comp = companies.find((c) => c.id === propCompanyId);
    const cont = contacts.find((c) => c.id === propContactId);
    const catItem = catalog.find((c) => c.gestaoClickCode === propSku) || catalog[0];
    const qty = Math.max(1, Number(propQty) || 1);
    const unitPrice = Number(propUnitPrice) || catItem?.monthlyRentalPrice || 2500;
    const mainItem: ErpProposalItem = {
      id: `pi-${Date.now()}-1`,
      sku: catItem?.gestaoClickCode || "GC-EQ-00101",
      description: catItem?.name || "Locação de Equipamento Telecom Seta",
      fiscalNature: catItem?.fiscalNature || "LOCACAO_BENS_MOVEIS",
      ncmOrServiceCode: catItem?.ncmOrLc116 || "NCM 8517.62.14",
      serialNumber: propSerialNumber.trim() || undefined,
      quantity: qty,
      unitPrice,
      discountPercent: 0,
      isRecurring: true,
      totalMonthly: qty * unitPrice,
    };
    const additionalItems: ErpProposalItem[] = propExtraItems.map((ext, i) => ({
      id: `pi-${Date.now()}-${i + 2}`,
      sku: ext.sku || `GC-ITEM-${i + 2}`,
      description: ext.description || "Item Adicional",
      fiscalNature: ext.fiscalNature,
      ncmOrServiceCode:
        ext.fiscalNature === "LOCACAO_BENS_MOVEIS"
          ? "NCM 8517.62.59 (0% ISS — SV 31 STF)"
          : "LC 116/03 Item 01.07",
      quantity: Math.max(1, Number(ext.quantity) || 1),
      unitPrice: Number(ext.unitPrice) || 0,
      discountPercent: 0,
      isRecurring: true,
      totalMonthly: Math.max(1, Number(ext.quantity) || 1) * (Number(ext.unitPrice) || 0),
    }));
    const allItems = [mainItem, ...additionalItems];
    const monthlyTotal = allItems.reduce((acc, it) => acc + it.totalMonthly, 0);

    const finalCompanyName =
      propCustomCompanyName.trim() || comp?.name || "Empresa Cliente B2B";
    const finalCompanyCnpj =
      propCustomCnpj.trim() || comp?.cnpj || "18.236.120/0001-58";
    const finalContactName =
      propCustomContactName.trim() ||
      (cont ? `${cont.firstName} ${cont.lastName}` : "Decisor Comercial");

    const res = await fetch("/api/erp/proposals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: propTitle.trim(),
        companyId: propCustomCompanyName.trim() ? null : comp?.id || null,
        companyName: finalCompanyName,
        companyCnpj: finalCompanyCnpj,
        contactId: cont?.id || null,
        contactName: finalContactName,
        dealId: propDealId || null,
        sellerName: propSeller,
        modality: propModality,
        readjustmentIndex: propReadjustmentIndex,
        contractMonths: Number(propMonths) || 24,
        paymentCondition: propPaymentCondition,
        deliveryLeadTime: propDeliveryForecast.trim(),
        deliveryForecast: propDeliveryForecast.trim(),
        slaTier: propSlaTier,
        monthlyRecurringTotal: monthlyTotal,
        items: allItems,
      }),
    });

    if (res.ok) {
      const j = await res.json();
      if (j.data) {
        recordUpsertedProposal(j.data);
        const publicUrl = buildInternalProposalUrl(j.data);
        const printUrl = buildInternalProposalUrl(j.data, { autoPrint: true });
        setCreatedProposalBanner({
          proposal: j.data,
          publicUrl,
          printUrl,
        });
      }
      onShowToast("Proposta Comercial criada! Para enviar ao cliente use \"Copiar link para o cliente\" (link assinado).");
      setShowNewProposalModal(false);
      setPropTitle("");
      setPropCustomCompanyName("");
      setPropCustomCnpj("");
      setPropCustomContactName("");
      setPropSerialNumber("");
      setPropExtraItems([]);
      setActiveSection("ORCAMENTOS");
      await onRefresh();
    }
  };

  const openNewInvoiceWithPreset = (docType: ErpFiscalDocumentType, customCfop?: string) => {
    setInvDocType(docType);
    setInvCompanyName("");
    setInvCompanyCnpj("");
    setInvGrossAmount("");
    setInvDescription("");
    if (docType === "FATURA_LOCACAO") {
      setInvCfop(customCfop || "N/A (Fatura de Locação vinculada à NF-e Remessa CFOP 5.908)");
    } else if (docType === "NFSE_SERVICO") {
      setInvCfop(customCfop || "5.933 — Prestação de serviço tributado pelo ISSQN");
    } else if (docType === "NFE_REMESSA_LOCACAO") {
      setInvCfop(customCfop || "5.908 — Remessa de bem por conta de contrato de locação");
    } else if (docType === "NFE_VENDA_PRODUTO") {
      setInvCfop(customCfop || "5.102 — Venda de mercadoria adquirida ou recebida de terceiros");
    } else if (docType === "NFCE_CONSUMIDOR") {
      setInvCfop(customCfop || "5.102 — Venda de mercadoria a consumidor final (PDV / Balcão)");
    } else {
      setInvCfop(customCfop || "5.303 — Prestação de serviço de comunicação Multimídia (SCM Anatel)");
    }
    setShowNewInvoiceModal(true);
  };

  const handleCreateInvoiceSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await fetch('/api/erp/invoices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        documentType: invDocType,
        companyName: invCompanyName,
        companyCnpj: invCompanyCnpj,
        cfop: invCfop,
        grossAmount: Number(invGrossAmount) || 0,
        competenceMonth: invCompetence,
        itemsDescription: [
          {
            description: invDescription,
            quantity: 1,
            unitValue: Number(invGrossAmount) || 0,
            totalValue: Number(invGrossAmount) || 0,
          },
        ],
      }),
    });
    if (res.ok) {
      const j = await res.json();
      if (j.data) recordUpsertedInvoice(j.data);
      onShowToast(`Documento fiscal ${j.data?.documentNumber} emitido com cálculo tributário automático!`);
      setShowNewInvoiceModal(false);
      await onRefresh();
      if (j.data) setSelectedInvoiceForPrint(j.data);
    }
  };

  const handleSaveEditedProposal = async (
    updated: ErpCommercialProposal,
    options?: { createCrmDeal?: boolean }
  ) => {
    // Modo tabela: a pagina nao tem todas as propostas; "novo" = so o fluxo de criacao.
    const isNew = proposalsTableMode
      ? isCreatingProposalModal
      : isCreatingProposalModal || !proposals.some((p) => p.id === updated.id);
    const res = await fetch(
      isNew ? '/api/erp/proposals' : `/api/erp/proposals/${encodeURIComponent(updated.id)}`,
      {
        method: isNew ? 'POST' : 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        // Controle otimista: o servidor recusa (409) se o orcamento mudou depois de aberto.
        body: JSON.stringify({
          ...(!isNew && proposalsTableMode && editingProposal?.updatedAt
            ? { ...updated, expectedUpdatedAt: editingProposal.updatedAt }
            : updated),
          ...(options?.createCrmDeal ? { createCrmDeal: true } : {}),
        }),
      }
    ).catch(() => null);
    if (!res || !res.ok) {
      // CISO 30/10: erro do servidor (400/403/409) aparece claro e nada e gravado localmente.
      const j = res ? await res.json().catch(() => null) : null;
      const msg =
        (j && typeof j.error === "string" && j.error) ||
        (!res ? "Falha de conexão." : `Erro ${res.status} ao salvar.`);
      onShowToast(`Orçamento não salvo: ${msg}`);
      return;
    }
    const payload = (await res.json().catch(() => null)) || {};
    const saved: ErpCommercialProposal = payload.data || updated;
    const crmDeal = (payload.crmDeal || null) as Deal | null;
    const crmDealWarning =
      typeof (payload as { warning?: unknown }).warning === 'string'
        ? String((payload as { warning: string }).warning).trim()
        : '';
    recordUpsertedProposal(saved);
    // A lista em modo tabela não lê o journal: sem isto o POST só aparece depois do refresh.
    rememberProposalOnList(saved, isNew);
    if (crmDeal) recordUpsertedDeal(crmDeal);
    void offerProposalCompanyChoice(saved, isNew);
    const publicUrl = buildInternalProposalUrl(saved);
    const printUrl = buildInternalProposalUrl(saved, { autoPrint: true });
    setCreatedProposalBanner({
      proposal: saved,
      publicUrl,
      printUrl,
      crmDeal,
      ...(crmDealWarning ? { crmDealWarning } : {}),
    });
    setEditingProposal(null);
    setIsCreatingProposalModal(false);
    setActiveSection('ORCAMENTOS');
    const verNum = saved.version || 1;
    const revCount = Array.isArray(saved.versionHistory) ? saved.versionHistory.length : 1;
    onShowToast(
      isNew
        ? `Orçamento ${saved.code} criado na Versão v${verNum}.0 ! Para o cliente, use o link assinado.`
        : `Orçamento ${saved.code} salvo na Versão v${verNum}.0 (${revCount} revisão(ões) registradas no histórico)!`
    );
    await onRefresh();
    const backHref =
      typeof window !== 'undefined'
        ? hrefAfterProposalSave(window.location.search, String(saved.id || updated.id || ''))
        : null;
    if (backHref) assignInternalFlowHref(backHref);
  };

  const openProposalStatusModal = (prop: ErpCommercialProposal, expandVersions = true) => {
    setOpenProposalMenuId(null);
    setExpandedProposalSubmenu(null);
    setStatusModalProposal(prop);
    setStatusModalSelectedStatus(prop.status);
    setStatusModalObservation("");
    setStatusModalJustification("");
    setStatusModalError(null);
    setStatusModalHistoryOpen(true);
    setStatusModalVersionsOpen(expandVersions);
  };

  const getGestaoClickSituationSpec = (status: ErpCommercialProposal["status"]) => {
    const badge = proposalStatusBadge(status);
    return { label: badge.label, dotClass: "bg-slate-500", badgeClass: badge.cls };
  };

  const isRentalProposal = (prop: ErpCommercialProposal): boolean => {
    if (prop.budgetType === "LOCACAO" || prop.modality === "RENTAL" || prop.modality === "HYBRID") {
      return true;
    }
    return (prop.items || []).some(
      (i) => i.fiscalNature === "LOCACAO_BENS_MOVEIS" || i.isRecurring !== false
    );
  };

  const handleConfirmChangeProposalStatus = async () => {
    if (!statusModalProposal) return;
    const prop = statusModalProposal;
    const obs = statusModalObservation.trim();
    const target = statusModalSelectedStatus;
    const manualApproval = target === "APROVADA" && prop.status !== "APROVADA";
    const justification = statusModalJustification.trim();
    setStatusModalError(null);
    // CISO 30/10: conversao em contrato/faturamento nao e mais manual (so aceite pelo link
    // assinado ou processo interno). Aprovar manualmente exige justificativa (>= 10).
    if (target === "CONVERTIDA_CONTRATO" && prop.status !== "CONVERTIDA_CONTRATO") {
      setStatusModalError(
        "A conversão em contrato/faturamento não é mais manual. Ela acontece quando o cliente aceita pelo link assinado. Use \"Aprovado manualmente\"."
      );
      return;
    }
    if (manualApproval && justification.length < 10) {
      setStatusModalError(
        "Informe a justificativa da aprovação manual (mínimo de 10 caracteres). Ex.: \"Cliente aceitou por telefone com o diretor em 30/10\"."
      );
      return;
    }
    if (target === prop.status && !obs) {
      setStatusModalProposal(null);
      return;
    }
    setSavingProposalStatus(true);
    try {
      const res = await fetch(`/api/erp/proposals/${encodeURIComponent(prop.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: target,
          statusObservation:
            obs || `Situação alterada para ${getGestaoClickSituationSpec(target).label}`,
          ...(manualApproval ? { approvalJustification: justification } : {}),
        }),
      }).catch(() => null);
      if (!res || !res.ok) {
        const j = res ? await res.json().catch(() => null) : null;
        const msg =
          (j && typeof j.error === "string" && j.error) ||
          (!res
            ? "Falha de conexão. A situação não foi alterada."
            : res.status === 403
              ? "Você não tem permissão para esta mudança de situação."
              : res.status === 400
                ? "Dados inválidos para a mudança de situação."
                : `Não foi possível alterar a situação (erro ${res.status}).`);
        setStatusModalError(msg);
        onShowToast(`Situação não alterada: ${msg}`);
        return;
      }
      const j = await res.json().catch(() => null);
      const saved: ErpCommercialProposal = j?.data || { ...prop, status: target };
      recordUpsertedProposal(saved);
      onShowToast(
        manualApproval
          ? `Orçamento ${showCode(prop)} aprovado manualmente (sem gerar contrato/fatura).`
          : `Situação do orçamento ${showCode(prop)} alterada para ${getGestaoClickSituationSpec(target).label}!`
      );
      setStatusModalProposal(saved);
      setStatusModalObservation("");
      setStatusModalJustification("");
      await onRefresh();
    } finally {
      setSavingProposalStatus(false);
    }
  };

  // Numeracao GestaoClick exibida (PROP-AAAA-NNN / GC-ORC-N legados => numero sequencial GC).
  // Sem hook: este trecho fica depois do retorno antecipado (!erpData) do componente.
  const proposalDisplayCodes = buildProposalDisplayCodeMap(proposals);
  const showCode = (p: Pick<ErpCommercialProposal, 'id' | 'code'>): string =>
    proposalDisplayCodes.get(p.id) || formatProposalDisplayCode(p.code);

  const handleDuplicateProposal = async (propIn: ErpCommercialProposal) => {
    setOpenProposalMenuId(null);
    setExpandedProposalSubmenu(null);
    // Modo tabela: a copia parte do registro completo (o resumo da lista nao tem os textos).
    let prop = propIn;
    if ((propIn as unknown as Record<string, unknown>).__summary) {
      const full = await fetch(`/api/erp/proposals/${encodeURIComponent(propIn.id)}`)
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null);
      if (!full || !full.data || Array.isArray(full.data)) {
        onShowToast('Não foi possível copiar o orçamento agora. Tente de novo.');
        return;
      }
      prop = full.data as ErpCommercialProposal;
    }
    // Igual ao "Novo orçamento": abre o formulário pré-preenchido e só grava ao salvar,
    // evitando orçamento numerado órfão se a cópia for descartada.
    const draft = buildProposalCopyDraft(prop, { nextCode: nextProposalCodeHint() });
    setIsCreatingProposalModal(true);
    setEditingProposal(draft);
    onShowToast(proposalCopyCreatedToast(showCode(prop) || prop.code));
  };

  const handleGenerateFromProposalMenu = async (
    prop: ErpCommercialProposal,
    target: "E_ASSINATURA" | "COPIA" | "VENDA" | "OS" | "CONTRATO" | "LOCACAO" | "PRODUCAO"
  ) => {
    setOpenProposalMenuId(null);
    setExpandedProposalSubmenu(null);

    if (target === "E_ASSINATURA") {
      // Checagem final v4: a e-Assinatura e feita pelo cliente no link ASSINADO (o link interno
      // sem token nao abre para o cliente). Abre o link assinado e o copia para enviar.
      const r = await openWithSignedProposalLink(prop.id, (signedUrl) => signedUrl);
      onShowToast(
        r.ok
          ? `Link assinado da proposta ${showCode(prop)} aberto e copiado para a e-Assinatura do cliente (ICP-Brasil).`
          : `Não foi possível gerar o link assinado: ${r.error}`
      );
      return;
    }
    if (target === "COPIA") {
      await handleDuplicateProposal(prop);
      return;
    }
    if (target === "CONTRATO" || target === "LOCACAO") {
      if (prop.budgetType === "PRODUTOS") {
        onShowToast("Orçamentos de produtos não geram contrato. Use Gerar > Venda.");
        return;
      }
      await handleApproveProposal(prop.id);
      return;
    }
    if (target === "VENDA") {
      const salePayload = saleOrderFromProposal(prop, {
        id: `so-from-${prop.id}-${Date.now()}`,
        code: `PV-${showCode(prop)}`,
        sellerName: prop.sellerName || activeUser?.name || "",
        date: new Date().toLocaleDateString("pt-BR"),
        status: "FATURADO",
      });
      await fetch("/api/erp/records/salesOrders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(salePayload),
      }).catch(() => null);
      onShowToast(`Pedido de Venda PV-${showCode(prop)} gerado a partir do orçamento!`);
      setActiveSection("VENDAS");
      setActiveSubId(salePayload.saleType === "SERVICO" ? "VENDAS_SERVICOS" : "VENDAS_PRODUTOS");
      setVendasSearch(salePayload.code);
      setSaleNfePrefill(null);
      setViewingSaleOrder(false);
      setEditingSaleOrder(salePayload);
      await onRefresh();
      return;
    }
    if (target === "OS") {
      // Mapeamento completo no servidor: equipamentos (part number), servicos, spare, quantidades e valores.
      const res = await fetch(`/api/erp/service-orders/from-proposal/${encodeURIComponent(prop.id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }).catch(() => null);
      const json = res ? await res.json().catch(() => null) : null;
      if (!res || !res.ok || !json?.data) {
        onShowToast(`O.S. não gerada: ${(json && json.error) || "falha de conexão."}`);
        return;
      }
      const created = json.data as ErpServiceOrder;
      setOsOverrides((prev) => ({ ...prev, [created.id]: created }));
      recordUpsertedServiceOrder(created);
      onShowToast(`O.S. #${created.code} gerada a partir do orçamento ${showCode(prop)} com ${(created.items || []).length} itens.`);
      await onRefresh();
      return;
    }
    if (target === "PRODUCAO") {
      await fetch(`/api/erp/proposals/${encodeURIComponent(prop.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: prop.status === "RASCUNHO" ? "EM_NEGOCIACAO" : prop.status,
          statusObservation: "Enviado para Produção / Separação Técnica de Hardware e Bancada",
        }),
      }).catch(() => null);
      onShowToast(`Orçamento ${showCode(prop)} encaminhado para Produção / Bancada Técnica!`);
      await onRefresh();
    }
  };

  const openProposalInCrm = (prop: ErpCommercialProposal) => {
    setOpenProposalMenuId(null);
    if (!canAccessCrm) {
      onShowToast('Sem acesso ao CRM.');
      return;
    }
    const linkedDealId =
      prop.dealId ||
      deals.find((d) => d.proposalId === prop.id || d.proposalId === prop.code)?.id ||
      null;
    if (linkedDealId && onOpenLinkedDeal) {
      onOpenLinkedDeal(linkedDealId);
      return;
    }
    onShowToast('Este orçamento ainda não tem negócio no CRM. Use "Gerar negócio no CRM".');
  };

  const generateProposalCrmDeal = async (prop: ErpCommercialProposal) => {
    setOpenProposalMenuId(null);
    if (!canAccessCrm) {
      onShowToast('Sem acesso ao CRM.');
      return;
    }
    const existingDealId =
      prop.dealId ||
      deals.find((d) => d.proposalId === prop.id || d.proposalId === prop.code)?.id ||
      null;
    if (existingDealId) {
      onShowToast(`Já existe um negócio vinculado ao orçamento ${showCode(prop)}.`);
      if (onOpenLinkedDeal) onOpenLinkedDeal(existingDealId);
      return;
    }
    if (creatingCrmDealProposalId) return;
    setCreatingCrmDealProposalId(prop.id);
    try {
      const res = await fetch(`/api/erp/proposals/${encodeURIComponent(prop.id)}/create-crm-deal`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      }).catch(() => null);
      const payload = res ? await res.json().catch(() => null) : null;
      if (!res || !res.ok) {
        const msg =
          (payload && typeof payload.error === 'string' && payload.error) ||
          (!res ? 'Falha de conexão.' : `Erro ${res.status} ao gerar o negócio.`);
        onShowToast(`Negócio não gerado: ${msg}`);
        return;
      }
      const saved = ((payload && payload.data) || prop) as ErpCommercialProposal;
      const crmDeal = (payload && payload.crmDeal ? payload.crmDeal : null) as Deal | null;
      const created = Boolean(payload && payload.crmDealCreated);
      const warning =
        payload && typeof payload.warning === 'string' ? String(payload.warning).trim() : '';
      recordUpsertedProposal(saved);
      if (crmDeal) recordUpsertedDeal(crmDeal);
      if (!created) {
        onShowToast(
          warning || `Já existe um negócio vinculado ao orçamento ${showCode(saved)}.`
        );
        const dealId = saved.dealId || crmDeal?.id || null;
        if (dealId && onOpenLinkedDeal) onOpenLinkedDeal(dealId);
        return;
      }
      onShowToast(
        warning
          ? `Negócio gerado no CRM para o orçamento ${showCode(saved)}. ${warning}`
          : `Negócio gerado no CRM para o orçamento ${showCode(saved)}.`
      );
      void offerProposalCompanyChoice(saved, true);
    } finally {
      setCreatingCrmDealProposalId(null);
    }
  };

  const renderProposalGestaoClickActions = (
    prop: ErpCommercialProposal,
    publicUrl: string,
    printUrl: string
  ) => {
    const isMenuOpen = openProposalMenuId === prop.id;
    return (
      <div className="relative inline-flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
        {/* 1. Botão Lupa (Visualizar proposta diretamente) */}
        <a
          href={publicUrl}
          target="_blank"
          rel="noreferrer"
          title="Visualizar proposta"
          className="w-8 h-8 rounded border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 inline-flex items-center justify-center transition cursor-pointer shadow-2xs"
        >
          <Search className="w-3.5 h-3.5" />
        </a>

        {/* 2. Botão Lápis (Editar orçamento) */}
        <button
          type="button"
          onClick={() => {
            setOpenProposalMenuId(null);
            setIsCreatingProposalModal(false);
            setEditingProposal(prop);
          }}
          title="Editar orçamento"
          className="w-8 h-8 rounded border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 inline-flex items-center justify-center transition cursor-pointer shadow-2xs"
        >
          <Pencil className="w-3.5 h-3.5" />
        </button>

        <RowKebabMenu
          open={isMenuOpen}
          onOpenChange={(next) => {
            if (next) {
              setOpenProposalMenuId(prop.id);
              setExpandedProposalSubmenu(null);
            } else {
              setOpenProposalMenuId(null);
              setExpandedProposalSubmenu(null);
            }
          }}
          width={280}
          estimatedHeight={500}
          className="max-h-[70vh]"
          testId="proposal-gestao-click-menu"
          title="Mais opções do orçamento (STI HUB ERP)"
          renderTrigger={({ ref, open, toggle }) => (
            <button
              ref={ref}
              type="button"
              onClick={toggle}
              title="Mais opções do orçamento (STI HUB ERP)"
              aria-label="Mais opções do orçamento (STI HUB ERP)"
              aria-expanded={open}
              aria-haspopup="menu"
              className={`w-8 h-8 rounded border inline-flex items-center justify-center transition cursor-pointer shadow-2xs ${
                open
                  ? "bg-[#1b2559] text-white border-[#1b2559]"
                  : "border-slate-200 bg-white text-slate-700 hover:bg-[#1b2559] hover:text-white hover:border-[#1b2559]"
              }`}
            >
              <span className="font-semibold text-sm leading-none select-none">&#8942;</span>
            </button>
          )}
        >
            <div className="flex items-center gap-0.5 pr-1">
              <button
                type="button"
                data-testid="menu-open-client-link"
                title="Abre o link curto do cliente em uma nova aba"
                onClick={async () => {
                  setOpenProposalMenuId(null);
                  const r = await openSignedProposalLink(prop.id);
                  if (!r.ok) onShowToast(r.error);
                }}
                className="min-w-0 flex-1 px-3.5 py-2 hover:bg-slate-50 flex items-center gap-2.5 text-[#1e3a6e] font-semibold cursor-pointer text-left text-xs"
              >
                <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                <span>Abrir Link do cliente</span>
              </button>
              <button
                type="button"
                data-testid="menu-copy-client-link"
                title="Copiar link do cliente"
                aria-label="Copiar link do cliente"
                onClick={async () => {
                  setOpenProposalMenuId(null);
                  const r = await copySignedProposalLink(prop.id);
                  onShowToast(r.ok ? "Link do cliente copiado." : r.error);
                }}
                className="p-1.5 rounded hover:bg-slate-100 text-[#1e3a6e] cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="flex items-center gap-0.5 pr-1">
              <button
                type="button"
                data-testid="menu-open-internal-link"
                title="Abre a Versão contrato desta proposta em uma nova aba"
                onClick={() => {
                  setOpenProposalMenuId(null);
                  openInternalProposalLink(prop.id);
                }}
                className="min-w-0 flex-1 px-3.5 py-2 hover:bg-slate-50 flex items-center gap-2.5 text-[#1e3a6e] font-semibold cursor-pointer text-left text-xs"
              >
                <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                <span>Abrir Versão contrato</span>
              </button>
              <button
                type="button"
                data-testid="menu-copy-internal-link"
                title="Copiar Versão contrato"
                aria-label="Copiar Versão contrato"
                onClick={async () => {
                  setOpenProposalMenuId(null);
                  const url = await copyInternalProposalLink(prop.id);
                  onShowToast(`Versão contrato copiada: ${url}`);
                }}
                className="p-1.5 rounded hover:bg-slate-100 text-[#1e3a6e] cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" />
              </button>
            </div>

            {canAccessCrm && (
              <button
                type="button"
                data-testid="menu-abrir-no-crm"
                title={prop.dealId ? "Abre o negócio vinculado no CRM" : "Abre o CRM; este orçamento ainda pode não ter negócio vinculado"}
                onClick={() => openProposalInCrm(prop)}
                className="w-full px-3.5 py-2 hover:bg-slate-50 flex items-center gap-2.5 text-[#1e3a6e] font-semibold cursor-pointer text-left text-xs"
              >
                <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                <span>Abrir no CRM</span>
              </button>
            )}

            {canAccessCrm && (
              <button
                type="button"
                data-testid="menu-gerar-negocio-crm"
                title={
                  prop.dealId || creatingCrmDealProposalId === prop.id
                    ? prop.dealId
                      ? "Já existe um negócio vinculado; abre o existente no CRM"
                      : "Gerando negócio no CRM"
                    : "Gera um negócio no CRM interno ligado a este orçamento"
                }
                disabled={creatingCrmDealProposalId === prop.id}
                onClick={() => void generateProposalCrmDeal(prop)}
                className="w-full px-3.5 py-2 hover:bg-slate-50 flex items-center gap-2.5 text-[#1e3a6e] font-semibold cursor-pointer text-left text-xs disabled:opacity-60 disabled:cursor-wait"
              >
                <Briefcase className="w-3.5 h-3.5 shrink-0" />
                <span>Gerar negócio no CRM</span>
              </button>
            )}

            {/* Base principal (15/12): sugestão pendente ("Decidir depois") — volta à decisão. */}
            {canAccessCrm && prop.dealId && !prop.companyId && (
              <button
                type="button"
                data-testid="menu-definir-empresa-crm"
                title="O negócio deste orçamento está sem empresa do CRM: escolha uma sugestão ou crie uma nova"
                onClick={() => {
                  setOpenProposalMenuId(null);
                  void offerProposalCompanyChoice(prop, false);
                }}
                className="w-full px-3.5 py-2 hover:bg-amber-50 flex items-center gap-2.5 text-amber-800 font-semibold cursor-pointer text-left text-xs"
              >
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>Definir empresa do CRM (pendente)</span>
              </button>
            )}

            {/* Ver proposta */}
            <a
              href={publicUrl}
              target="_blank"
              rel="noreferrer"
              onClick={() => setOpenProposalMenuId(null)}
              className="w-full px-3.5 py-2 hover:bg-slate-50 flex items-center gap-2.5 text-slate-700 font-semibold"
            >
              <FileText className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              <span>Ver proposta</span>
            </a>

            {/* Alterar situação */}
            <button
              type="button"
              onClick={() => openProposalStatusModal(prop, true)}
              className="w-full px-3.5 py-2 hover:bg-slate-50 flex items-center gap-2.5 text-slate-700 font-semibold cursor-pointer text-left"
            >
              <CheckCircle2 className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              <span>Alterar situação</span>
            </button>

            {/* Imprimir > */}
            <div>
              <button
                type="button"
                onClick={() =>
                  setExpandedProposalSubmenu((prev) => (prev === "IMPRIMIR" ? null : "IMPRIMIR"))
                }
                className="w-full px-3.5 py-2 hover:bg-slate-50 flex items-center justify-between text-slate-700 font-semibold cursor-pointer text-left"
              >
                <span className="inline-flex items-center gap-2.5">
                  <Printer className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                  <span>Imprimir</span>
                </span>
                <ChevronRight
                  className={`w-3.5 h-3.5 text-slate-400 transition-transform ${
                    expandedProposalSubmenu === "IMPRIMIR" ? "rotate-90" : ""
                  }`}
                />
              </button>
              {expandedProposalSubmenu === "IMPRIMIR" && (
                <div className="border-l border-slate-200 ml-5 pl-3 py-1 space-y-0.5 bg-slate-50/50">
                  <a
                    href={printUrl}
                    target="_blank"
                    rel="noreferrer"
                    onClick={() => setOpenProposalMenuId(null)}
                    className="block py-1.5 px-2 rounded hover:bg-slate-100 text-slate-700"
                  >
                    Formato A4
                  </a>
                  <a
                    href={`${printUrl}&format=cupom`}
                    target="_blank"
                    rel="noreferrer"
                    onClick={() => setOpenProposalMenuId(null)}
                    className="block py-1.5 px-2 rounded hover:bg-slate-100 text-slate-700"
                  >
                    Cupom
                  </a>
                </div>
              )}
            </div>

            {/* Compartilhar > */}
            <div>
              <button
                type="button"
                onClick={() =>
                  setExpandedProposalSubmenu((prev) =>
                    prev === "COMPARTILHAR" ? null : "COMPARTILHAR"
                  )
                }
                className="w-full px-3.5 py-2 hover:bg-slate-50 flex items-center justify-between text-slate-700 font-semibold cursor-pointer text-left"
              >
                <span className="inline-flex items-center gap-2.5">
                  <ExternalLink className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                  <span>Compartilhar</span>
                </span>
                <ChevronRight
                  className={`w-3.5 h-3.5 text-slate-400 transition-transform ${
                    expandedProposalSubmenu === "COMPARTILHAR" ? "rotate-90" : ""
                  }`}
                />
              </button>
              {expandedProposalSubmenu === "COMPARTILHAR" && (
                <div className="border-l border-slate-200 ml-5 pl-3 py-1 space-y-0.5 bg-slate-50/50">
                  <button
                    type="button"
                    data-testid="menu-share-email"
                    onClick={async () => {
                      // Link assinado (29/10): o cliente so abre a proposta com o link gerado no servidor.
                      setOpenProposalMenuId(null);
                              const signed = await copySignedProposalLink(prop.id);
                      if (!signed.ok) {
                        onShowToast(signed.error);
                        return;
                      }
                      setEmailModalPayload({
                        docType: "PROPOSAL",
                        recipientName: prop.careOf || prop.contactName || prop.companyName,
                        recipientEmail: prop.contactEmail || "",
                        companyName: prop.companyName,
                        companyCnpj: prop.companyCnpj,
                        companyId: prop.companyId,
                        documentCode: prop.code,
                        amountBrl: prop.monthlyRecurringTotal,
                        publicPdfUrl: signed.url,
                        proposalId: prop.id,
                        customSubject: `Proposta Comercial ${showCode(prop)} — Seta Telecom (${prop.companyName})`,
                      });
                      onShowToast(`Link assinado de ${showCode(prop)} copiado para envio por e-mail!`);
                    }}
                    className="w-full text-left py-1.5 px-2 rounded hover:bg-slate-100 text-slate-700 cursor-pointer"
                  >
                    Por e-mail
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      setOpenProposalMenuId(null);
                      const r = await openWithSignedProposalLink(prop.id, (url) =>
                        `https://wa.me/?text=${encodeURIComponent(
                          `Olá! Segue o link da Proposta Comercial ${showCode(prop)} da Seta Telecom (${prop.companyName}): ${url}`
                        )}`
                      );
                      if (!r.ok) onShowToast(r.error);
                    }}
                    className="w-full text-left block py-1.5 px-2 rounded hover:bg-slate-100 text-slate-700 cursor-pointer"
                  >
                    Por WhatsApp
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      setOpenProposalMenuId(null);
                      const r = await openWithSignedProposalLink(
                        prop.id,
                        (url) => `sms:?&body=${encodeURIComponent(`Seta Telecom - Proposta Comercial ${showCode(prop)}: ${url}`)}`,
                        true
                      );
                      onShowToast(r.ok ? `Link assinado copiado para envio por SMS!` : r.error);
                    }}
                    className="w-full text-left block py-1.5 px-2 rounded hover:bg-slate-100 text-slate-700 cursor-pointer"
                  >
                    Por SMS
                  </button>
                </div>
              )}
            </div>

            {/* Gerar > */}
            <div>
              <button
                type="button"
                onClick={() =>
                  setExpandedProposalSubmenu((prev) => (prev === "GERAR" ? null : "GERAR"))
                }
                className="w-full px-3.5 py-2 hover:bg-slate-50 flex items-center justify-between text-slate-700 font-semibold cursor-pointer text-left"
              >
                <span className="inline-flex items-center gap-2.5">
                  <RefreshCw className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                  <span>Gerar</span>
                </span>
                <ChevronRight
                  className={`w-3.5 h-3.5 text-slate-400 transition-transform ${
                    expandedProposalSubmenu === "GERAR" ? "rotate-90" : ""
                  }`}
                />
              </button>
              {expandedProposalSubmenu === "GERAR" && (
                <div className="border-l border-slate-200 ml-5 pl-3 py-1 space-y-0.5 bg-slate-50/50">
                  <button
                    type="button"
                    onClick={() => handleGenerateFromProposalMenu(prop, "E_ASSINATURA")}
                    className="w-full text-left py-1.5 px-2 rounded hover:bg-slate-100 text-slate-700 cursor-pointer"
                  >
                    e-Assinatura
                  </button>
                  <button
                    type="button"
                    data-testid="menu-gerar-copia"
                    onClick={() => handleGenerateFromProposalMenu(prop, "COPIA")}
                    className="w-full text-left py-1.5 px-2 rounded hover:bg-slate-100 text-slate-700 cursor-pointer"
                  >
                    Cópia
                  </button>
                  <button
                    type="button"
                    onClick={() => handleGenerateFromProposalMenu(prop, "VENDA")}
                    className="w-full text-left py-1.5 px-2 rounded hover:bg-slate-100 text-slate-700 cursor-pointer"
                  >
                    Venda
                  </button>
                  <button
                    type="button"
                    onClick={() => handleGenerateFromProposalMenu(prop, "OS")}
                    className="w-full text-left py-1.5 px-2 rounded hover:bg-slate-100 text-slate-700 cursor-pointer"
                  >
                    Ordem de serviço
                  </button>
                  {prop.budgetType !== "PRODUTOS" && (
                    <>
                      <button
                        type="button"
                        data-testid="menu-gerar-contrato"
                        onClick={() => handleGenerateFromProposalMenu(prop, "CONTRATO")}
                        className="w-full text-left py-1.5 px-2 rounded hover:bg-slate-100 text-slate-700 font-semibold text-slate-800 cursor-pointer"
                      >
                        Contrato
                      </button>
                      <button
                        type="button"
                        data-testid="menu-gerar-locacao"
                        onClick={() => handleGenerateFromProposalMenu(prop, "LOCACAO")}
                        className="w-full text-left py-1.5 px-2 rounded hover:bg-slate-100 text-slate-700 font-semibold text-[#1e3a6e] cursor-pointer"
                      >
                        Locação
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => handleGenerateFromProposalMenu(prop, "PRODUCAO")}
                    className="w-full text-left py-1.5 px-2 rounded hover:bg-slate-100 text-slate-700 cursor-pointer"
                  >
                    Produção
                  </button>
                </div>
              )}
            </div>

            <div className="my-1 border-t border-slate-100" />

            {/* Excluir */}
            {(() => {
              const propSales = findSalesForProposal(prop, salesOrders);
              const hasSale = propSales.length > 0;
              const inUse = hasSale || isRecordInUse('proposal', { id: prop.id, code: prop.code, convertedContractId: prop.convertedContractId, convertedInvoiceId: prop.convertedInvoiceId });
              return (
                <button
                  type="button"
                  title={hasSale ? proposalHasSaleMessage(prop, propSales) : inUse ? 'Em uso' : 'Excluir'}
                  aria-disabled={inUse}
                  onClick={() => {
                    setOpenProposalMenuId(null);
                    void handleDeleteProposal(prop);
                  }}
                  className={`w-full px-3.5 py-2 flex items-center gap-2.5 font-semibold text-left ${inUse ? 'text-slate-400 cursor-not-allowed' : 'hover:bg-rose-50 text-rose-600 cursor-pointer'}`}
                >
                  <Trash2 className="w-3.5 h-3.5 shrink-0" />
                  <span>Excluir</span>
                </button>
              );
            })()}
        </RowKebabMenu>
      </div>
    );
  };

  const handleRestoreProposalVersionFromModal = async (
    prop: ErpCommercialProposal,
    entry: ErpProposalVersionEntry
  ) => {
    setSavingProposalStatus(true);
    try {
      const snapProp = proposalFromVersionSnapshot(prop, entry);
      let restoredProposal = appendClientProposalVersion(
        prop,
        snapProp,
        `Restaurada a partir da Versão ${entry.version}`
      );

      const res = await fetch(
        `/api/erp/proposals/${encodeURIComponent(prop.id)}/restore-version`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            targetVersion: entry.version,
            restoredBy: activeUser?.name || "Sistema STI-hub",
          }),
        }
      ).catch(() => null);

      if (res && res.ok) {
        const j = await res.json().catch(() => null);
        if (j?.data) {
          restoredProposal = j.data;
        }
      }

      recordUpsertedProposal(restoredProposal);
      setStatusModalProposal(restoredProposal);
      onShowToast(`Versão ${entry.version} restaurada com sucesso no orçamento ${showCode(prop)}!`);
      await onRefresh();
    } finally {
      setSavingProposalStatus(false);
    }
  };

  const handleDeleteProposal = async (prop: ErpCommercialProposal) => {
    const ref = { id: prop.id, code: prop.code, convertedContractId: prop.convertedContractId, convertedInvoiceId: prop.convertedInvoiceId };
    const propSales = findSalesForProposal(prop, salesOrders);
    if (propSales.length > 0) {
      setCannotDeleteText(proposalHasSaleMessage(prop, propSales));
      return;
    }
    if (blockDeleteIfUsed('proposal', ref)) return;
    if (typeof window !== 'undefined' && !window.confirm(`Excluir a proposta ${showCode(prop)}?`)) return;
    const outcome = await requestDelete(`/api/erp/proposals/${encodeURIComponent(prop.id)}`, 'Não foi possível excluir a proposta.');
    if (!outcome.ok) {
      if (outcome.kind === 'in_use') setCannotDeleteText(outcome.message);
      else onShowToast(outcome.message);
      return;
    }
    recordDeletedProposal(prop.id);
    onShowToast(`Proposta ${showCode(prop)} excluída.`);
    await afterRecordsDeleted('proposals', [prop.id]);
  };

  const handleSaveEditedContract = async (updated: ErpRentalContract): Promise<boolean> => {
    const isNew = !rentalContracts.some((c) => c.id === updated.id);
    let res: Response;
    try {
      res = await fetch(
        isNew ? '/api/erp/rental-contracts' : `/api/erp/rental-contracts/${encodeURIComponent(updated.id)}`,
        {
          method: isNew ? 'POST' : 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(updated),
        }
      );
    } catch {
      onShowToast('Não foi possível salvar o contrato. Tente de novo.');
      return false;
    }
    const json = (await res.json().catch(() => null)) as { data?: ErpRentalContract; error?: string } | null;
    if (!res.ok) {
      const serverError = typeof json?.error === 'string' ? json.error.trim() : '';
      onShowToast(serverError || 'Não foi possível salvar o contrato. Tente de novo.');
      return false;
    }
    const saved: ErpRentalContract = json?.data || updated;
    recordUpsertedContract(saved);
    setEditingContract(null);
    onShowToast(`Contrato ${saved.contractNumber} salvo com sucesso!`);
    await onRefresh();
    return true;
  };

  const handleDeleteContract = async (ctr: ErpRentalContract, opts?: { alreadyConfirmed?: boolean }) => {
    const ref = { id: ctr.id, contractNumber: ctr.contractNumber };
    if (blockDeleteIfUsed('rentalContract', ref)) return;
    if (!opts?.alreadyConfirmed && typeof window !== 'undefined' && !window.confirm(`Excluir o contrato ${ctr.contractNumber}?`)) return;
    const outcome = await requestDelete(`/api/erp/rental-contracts/${encodeURIComponent(ctr.id)}`, 'Não foi possível excluir o contrato.');
    if (!outcome.ok) {
      if (outcome.kind === 'in_use') setCannotDeleteText(outcome.message);
      else onShowToast(outcome.message);
      return;
    }
    recordDeletedContract(ctr.id);
    onShowToast(`Contrato ${ctr.contractNumber} excluído.`);
    await afterRecordsDeleted('rentalContracts', [ctr.id]);
  };

  const handleSaveEditedInvoice = async (updated: ErpFiscalInvoice) => {
    const res = await fetch(`/api/erp/invoices/${encodeURIComponent(updated.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(updated),
    });
    const saved: ErpFiscalInvoice = res.ok ? (await res.json())?.data || updated : updated;
    recordUpsertedInvoice(saved);
    setEditingInvoice(null);
    onShowToast(`Documento fiscal ${saved.documentNumber} atualizado!`);
    await onRefresh();
  };

  const handleDeleteInvoice = async (inv: ErpFiscalInvoice) => {
    const outcome = await requestDelete(`/api/erp/invoices/${encodeURIComponent(inv.id)}`, 'Não foi possível excluir o documento fiscal.');
    if (!outcome.ok) {
      if (outcome.kind === 'in_use') setCannotDeleteText(outcome.message);
      else onShowToast(outcome.message);
      return;
    }
    recordDeletedInvoice(inv.id);
    onShowToast(`Documento fiscal ${inv.documentNumber} excluído.`);
    await afterRecordsDeleted('invoices', [inv.id]);
  };

  const openCollectionEditor = (
    collection: 'bankAccounts' | 'salesOrders' | 'serviceOrders' | 'suppliers' | 'employees' | 'purchaseOrders',
    title: string,
    initialValues: Record<string, unknown>,
    fields: GenericFieldSpec[],
    options?: { readOnly?: boolean; deleteId?: string; deleteLabel?: string }
  ) => {
    setGenericModal({
      title,
      initialValues,
      fields,
      readOnly: options?.readOnly,
      deleteInUse:
        collection === 'bankAccounts' && options?.deleteId
          ? isRecordInUse('bankAccount', { id: options.deleteId, name: options.deleteLabel || String(initialValues.name || '') })
          : false,
      deleteUsageText:
        collection === 'bankAccounts' && options?.deleteId
          ? usageTextFor('bankAccount', { id: options.deleteId, name: options.deleteLabel || String(initialValues.name || '') })
          : undefined,
      onDelete: options?.deleteId
        ? async () => {
            const deleted = await handleDeleteCollectionRecord(
              collection,
              options.deleteId!,
              options.deleteLabel || title,
              { name: options.deleteLabel || String(initialValues.name || '') }
            );
            // Falhou (409/erro): o modal fica aberto e o aviso já foi mostrado.
            if (deleted) setGenericModal(null);
          }
        : undefined,
      onSave: async (values) => {
        const payload = { ...initialValues, ...values };
        const res = await fetch(`/api/erp/records/${collection}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const saved = res.ok ? (await res.json())?.data || payload : payload;
        if (saved) {
          if (collection === 'purchaseOrders') recordUpsertedPurchaseOrder(saved as ErpPurchaseOrder);
          if (collection === 'suppliers') recordUpsertedSupplier(saved as ErpSupplierRecord);
          if (collection === 'employees') recordUpsertedEmployee(saved as ErpEmployeeRecord);
          if (collection === 'salesOrders') recordUpsertedSaleOrder(saved as ErpSaleOrder);
          if (collection === 'serviceOrders') recordUpsertedServiceOrder(saved as ErpServiceOrder);
        }
        setGenericModal(null);
        onShowToast(`${title} salvo com sucesso!`);
        await onRefresh();
      },
    });
  };

  const handleDeleteCollectionRecord = async (
    collection: 'bankAccounts' | 'salesOrders' | 'serviceOrders' | 'suppliers' | 'employees' | 'purchaseOrders',
    id: string,
    label: string,
    extra?: { name?: string }
  ): Promise<boolean> => {
    if (collection === 'bankAccounts' && blockDeleteIfUsed('bankAccount', { id, name: extra?.name })) return false;
    const outcome = await requestDelete(`/api/erp/records/${collection}/${encodeURIComponent(id)}`, 'Não foi possível excluir o registro.');
    if (!outcome.ok) {
      if (outcome.kind === 'in_use') setCannotDeleteText(outcome.message);
      else onShowToast(outcome.message);
      return false;
    }
    if (collection === 'purchaseOrders') recordDeletedPurchaseOrder(id);
    if (collection === 'suppliers') recordDeletedSupplier(id);
    if (collection === 'employees') recordDeletedEmployee(id);
    if (collection === 'salesOrders') recordDeletedSaleOrder(id);
    if (collection === 'serviceOrders') recordDeletedServiceOrder(id);
    onShowToast(`${label} removido.`);
    await afterRecordsDeleted(collection === 'bankAccounts' ? 'bankAccounts' : collection, [id]);
    return true;
  };

  const menuItems: Array<{ id: GestaoClickMenuSection; label: string; icon: React.ComponentType<{ className?: string }>; count?: number; hot?: boolean }> = [
    { id: 'INICIO', label: 'Início', icon: Home },
    { id: 'CADASTROS', label: 'Cadastros', icon: Users, count: companies.length + suppliers.length + employees.length },
    { id: 'ITENS', label: 'Itens', icon: Package, count: catalog.length },
    { id: 'ORCAMENTOS', label: 'Orçamentos / Propostas', icon: FileText, count: proposalsTableMode ? Number(erpData.proposalsTotal ?? proposalsPage?.counts.TODOS ?? 0) : proposals.length, hot: true },
    { id: 'VENDAS', label: 'Vendas', icon: ShoppingCart, count: salesOrders.length },
    { id: 'ORDENS_SERVICOS', label: 'Ordens de serviços', icon: Wrench, count: serviceOrders.length },
    { id: 'ESTOQUE', label: 'Estoque', icon: Boxes, count: catalog.length + purchaseOrders.length },
    { id: 'FINANCEIRO', label: 'Financeiro', icon: Wallet, count: financialEntries.length },
    { id: 'FISCAL', label: 'Fiscal (LC 116 / SV 31)', icon: Receipt, count: invoices.length },
    { id: 'CONTRATOS', label: 'Contratos', icon: FileCheck2, count: rentalContracts.length },
    { id: 'ATENDIMENTOS', label: 'Atendimentos', icon: Headphones, count: serviceOrders.length },
    { id: 'RELATORIOS', label: 'Relatórios', icon: BarChart3 },
    { id: 'CONFIGURACOES', label: 'Configurações', icon: Settings },
  ];

  const openGenerateContractFromProposal = (prop: ErpCommercialProposal) => {
    if (prop.budgetType === "PRODUTOS") {
      onShowToast("Orçamentos de produtos não geram contrato. Use Gerar > Venda.");
      return;
    }
    const startDate = new Date().toISOString().slice(0, 10);
    const months = Math.max(1, Number(prop.contractMonths) || 24);
    const endDate = new Date(Date.now() + months * 30 * 86400000).toISOString().slice(0, 10);
    const nextNum = 100 + rentalContracts.length + 1;
    const equipments: ErpRentalEquipmentItem[] = (prop.items || []).map((it, idx) => ({
      id: `eq-${Date.now()}-${idx}`,
      skuGestaoClick: it.sku || `GC-EQ-00${idx + 101}`,
      description: it.description || prop.title,
      serialNumber: it.serialNumber || `SN-SETA-${10000 + idx}`,
      assetTag: `PAT-SETA-00${nextNum}-${idx + 1}`,
      assetStatus: 'EM_CLIENTE',
      ncm: it.ncmOrServiceCode || '8517.62.59',
      quantity: Math.max(1, Number(it.quantity) || 1),
      unitMonthlyRent: Number(it.unitPrice) || 0,
      assetValueBrl: (Number(it.unitPrice) || 0) * 6,
      remessaCfop: '5.908',
      remessaNfeKey: '',
    }));

    setEditingProposal(null);
    setIsCreatingProposalModal(false);
    setEditingContractReadOnly(false);
    setEditingContractTab('RENOVAR_VIGENCIA');
    setEditingContract({
      id: `ctr-${Date.now()}`,
      contractNumber: `LOC-2026-${nextNum}`,
      title: prop.title || `Contrato de Locação — ${prop.companyName}`,
      modality: prop.modality === 'SERVICE' ? 'SERVICO' : prop.modality === 'HYBRID' ? 'HIBRIDO' : 'LOCACAO',
      costCenter: prop.costCenter || '',
      chartOfAccounts: prop.chartOfAccounts || '',
      companyId: prop.companyId || null,
      companyName: prop.companyName || '',
      companyCnpj: prop.companyCnpj || '',
      contactId: prop.contactId || null,
      dealId: prop.dealId || null,
      proposalId: prop.id,
      monthlyValue: prop.monthlyRecurringTotal || prop.totalContractValue || 0,
      dueDay: 10,
      startDate,
      endDate,
      contractMonths: months,
      readjustmentIndex: prop.readjustmentIndex || 'IPCA',
      status: 'ATIVO',
      remessaNfeNumber: `000.420.${nextNum}`,
      remessaCfop: '5.908',
      legalBasisNote:
        'Locação de Bens Móveis (Não incidência de ISSQN — LC 116/2003 e Súmula Vinculante 31 STF).',
      lastBilledCompetence: new Date().toISOString().slice(0, 7).split('-').reverse().join('/'),
      equipments,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
  };

  const openNewContractPreset = (modality: ErpContractModality) => {
    const startDate = new Date().toISOString().slice(0, 10);
    const endDate = new Date(Date.now() + 24 * 30 * 86400000).toISOString().slice(0, 10);
    const nextNum = 100 + rentalContracts.length + 1;
    const prefix = modality === "SERVICO" ? "SRV" : modality === "ASSINATURA" ? "SCM" : modality === "HIBRIDO" ? "HIB" : "LOC";

    setEditingContract({
      id: `ctr-${Date.now()}`,
      contractNumber: `${prefix}-2026-${nextNum}`,
      title: "",
      modality,
      companyId: null,
      companyName: "",
      companyCnpj: "",
      contactId: null,
      dealId: null,
      proposalId: null,
      monthlyValue: 0,
      dueDay: 10,
      startDate,
      endDate,
      contractMonths: 24,
      readjustmentIndex: "IPCA",
      status: "ATIVO",
      remessaNfeNumber: "",
      remessaCfop: "5.908",
      legalBasisNote: "",
      lastBilledCompetence: new Date().toISOString().slice(0, 7).split("-").reverse().join("/"),
      equipments: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
  };

  const openFullNewProposalModal = (
    presetBudgetType?: 'PRODUTOS' | 'SERVICOS' | 'CONJUNTO' | 'LOCACAO' | 'SPARE_PARTS',
    templateOverrides?: Partial<ErpCommercialProposal>
  ) => {
    const inferredType = presetBudgetType || (activeSubId === 'ORC_SERVICOS' ? 'SERVICOS' : activeSubId === 'ORC_PRODUTOS' ? 'PRODUTOS' : activeSubId === 'ORC_SPARE_PARTS' ? 'SPARE_PARTS' : 'LOCACAO');
    const draftNew: ErpCommercialProposal = {
      id: `prop-${Date.now()}`,
      code: nextProposalCodeHint(),
      title: '',
      budgetType: inferredType,
      storeName: gestaoClickConfig.storeName || 'Matriz',
      salesChannel: '',
      costCenter: '',
      chartOfAccounts: '',
      proposalDate: localIsoDate(),
      deliveryLeadTime: '',
      deliveryForecast: '',
      careOf: '',
      introductionText: '',
      internalNotes: '',
      shippingCost: 0,
      setupFee: 0,
      shippingCarrier: '',
      deliveryAddress: '',
      discountAmount: 0,
      discountPercentGlobal: 0,
      companyId: null,
      companyName: '',
      companyCnpj: '',
      contactId: null,
      contactName: '',
      contactEmail: undefined,
      dealId: null,
      sellerName: activeUser?.name || '',
      sellerEmail: activeUser?.email || '',
      sellerPhone: activeUser?.phone || '(11) 99999-4929',
      status: 'RASCUNHO',
      modality: inferredType === 'SERVICOS' ? 'SERVICE' : inferredType === 'CONJUNTO' ? 'HYBRID' : 'RENTAL',
      templateStyle: defaultProposalTemplateStyle,
      serviceType:
        inferredType === "SERVICOS" || inferredType === "CONJUNTO"
          ? "Suporte Técnico, Configuração e Instalação"
          : undefined,
      slaTier: inferredType === "PRODUTOS" || inferredType === "SPARE_PARTS" ? "SEM_SLA_ESPECIFICO" : "CORPORATIVO_8X5_NBD",
      slaAvailabilityPercent: inferredType === "PRODUTOS" || inferredType === "SPARE_PARTS" ? "" : "99,50%",
      slaResponseHours: inferredType === "PRODUTOS" || inferredType === "SPARE_PARTS" ? 0 : 4,
      readjustmentIndex: "IPCA",
      contractMonths: inferredType === "PRODUTOS" || inferredType === "SPARE_PARTS" ? 1 : 24,
      paymentCondition: '',
      validUntil: addCalendarDays(localIsoDate(), DEFAULT_PROPOSAL_VALIDITY_DAYS),
      items: [],
      installments: [],
      monthlyRecurringTotal: 0,
      oneTimeSetupTotal: 0,
      totalContractValue: 0,
      commercialNotes: '',
      technicalClauses: '',
      convertedContractId: null,
      convertedInvoiceId: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      ...templateOverrides,
    };
    if (!String(draftNew.technicalClauses || '').trim() && isTechnicalSupportProposal(draftNew)) {
      draftNew.technicalClauses = buildDefaultTechnicalSupportClauses(draftNew);
    }

    setIsCreatingProposalModal(true);
    setEditingProposal(draftNew);
  };


  const handleOpenErpCustomerByCompany = (companyId?: string | null, companyName?: string, companyCnpj?: string) => {
    const plan = planOpenErpCustomer(companies, { companyId, companyName, companyCnpj });
    if (plan.action === 'open-edit') {
      setEditingCustomerModal({ company: plan.company, isNew: false, readOnly: false });
      return;
    }
    if (plan.action === 'hydrate-edit') {
      setEditingCustomerModal({ company: plan.stub, isNew: false, readOnly: false });
      return;
    }
    onShowToast(plan.toast);
  };

  const handleNavigateToContractFromDoc = (contractIdOrNumber?: string | null, companyName?: string) => {
    const matched = rentalContracts.find(
      (c) =>
        (contractIdOrNumber && (c.id === contractIdOrNumber || c.contractNumber === contractIdOrNumber)) ||
        (companyName && c.companyName.toLowerCase() === companyName.toLowerCase())
    );
    setContractsSubFilter("TODOS");
    setActiveSubId("CTR_TODOS");
    if (matched) {
      setHighlightedContractId(matched.id);
      setContractsSearchQuery(matched.contractNumber);
    } else if (contractIdOrNumber) {
      setContractsSearchQuery(contractIdOrNumber);
    } else if (companyName) {
      setContractsSearchQuery(companyName);
    }
    setActiveSection("CONTRATOS");
  };

  const handleNavigateToFiscalFromContract = (nfeNumberOrQuery: string) => {
    setActiveSubId("FIS_TODAS");
    setInvoicesStatusFilter("TODOS");
    setInvoicesSearchQuery(nfeNumberOrQuery);
    setActiveSection("FISCAL");
  };

  const renderProposalsList = () => {
    const effectiveOrcTab:
      | "TODOS"
      | "ORC_PRODUTOS"
      | "ORC_LOCACAO"
      | "ORC_SERVICOS"
      | "ORC_SPARE_PARTS"
      | "ORC_AUXILIARES" =
      activeSubId === "ORC_PRODUTOS" ||
      activeSubId === "ORC_LOCACAO" ||
      activeSubId === "ORC_SERVICOS" ||
      activeSubId === "ORC_SPARE_PARTS" ||
      activeSubId === "ORC_AUXILIARES"
        ? (activeSubId as "ORC_PRODUTOS" | "ORC_LOCACAO" | "ORC_SERVICOS" | "ORC_SPARE_PARTS" | "ORC_AUXILIARES")
        : "TODOS";

    const isProductsOnlyProp = (p: ErpCommercialProposal) => p.budgetType === "PRODUTOS";

    const isRentalProp = (p: ErpCommercialProposal) => {
      if (p.budgetType === "PRODUTOS" || p.budgetType === "SERVICOS" || p.budgetType === "SPARE_PARTS") return false;
      if (p.budgetType === "LOCACAO" || p.budgetType === "CONJUNTO") return true;
      return p.items.some((i) => i.fiscalNature === "LOCACAO_BENS_MOVEIS");
    };

    const hasProductItem = (p: ErpCommercialProposal) =>
      isProductsOnlyProp(p) || isRentalProp(p);

    const hasServiceItem = (p: ErpCommercialProposal) => {
      if (p.budgetType === "PRODUTOS" || p.budgetType === "LOCACAO" || p.budgetType === "SPARE_PARTS") return false;
      if (p.budgetType === "SERVICOS" || p.budgetType === "CONJUNTO") return true;
      return p.items.some(
        (i) =>
          i.itemType === "SERVICE" ||
          i.fiscalNature === "SERVICO_TECNICO_TI_TELECOM" ||
          i.fiscalNature === "SERVICO_COMUNICACAO_SCM_SVA"
      );
    };

    const tabFiltered =
      effectiveOrcTab === "ORC_PRODUTOS"
        ? proposals.filter(isProductsOnlyProp)
        : effectiveOrcTab === "ORC_LOCACAO"
          ? proposals.filter(isRentalProp)
          : effectiveOrcTab === "ORC_SERVICOS"
            ? proposals.filter(hasServiceItem)
            : effectiveOrcTab === "ORC_SPARE_PARTS"
              ? proposals.filter((p) => p.budgetType === "SPARE_PARTS")
            : proposals;

    const normErp = (v: unknown) =>
      String(v ?? '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim();

    const statusFilterOptions = proposalStatusOptions(proposalStatusFamilyForListTab(effectiveOrcTab));
    const filteredProposals = tabFiltered.filter((p) => {
      if (!proposalMatchesStatusFilter(p, proposalsStatusFilter)) return false;
      if (!proposalsSearch.trim()) return true;
      const q = normErp(proposalsSearch);
      const qDigits = proposalsSearch.replace(/\D+/g, '');
      const hay = normErp(
        `${p.code} ${showCode(p)} ${displayProposalTitle(p)} ${p.title} ${p.companyName} ${p.companyCnpj || ''} ${p.sellerName || ''} ${p.contactName || ''} ${p.careOf || ''}`
      );
      const digitsHay = `${showCode(p)} ${p.companyCnpj || ''}`.replace(/\D+/g, '');
      return hay.includes(q) || (qDigits.length >= 2 && digitsHay.includes(qDigits));
    });

    const getStatusBadge = (p: ErpCommercialProposal) => proposalStatusBadge(p.status);

    const getBudgetTypeLabel = (p: ErpCommercialProposal) => {
      if (p.budgetType === 'SPARE_PARTS') return 'Spare Parts / Hard Parts';
      if (p.budgetType === 'SERVICOS') return 'Serviços (LC 116)';
      if (p.budgetType === 'PRODUTOS') return 'Produtos / Hardware';
      if (p.budgetType === 'CONJUNTO') return 'Conjunto (Prod + Serv)';
      if (hasProductItem(p) && hasServiceItem(p)) return 'Conjunto (Prod + Serv)';
      if (hasServiceItem(p) && !hasProductItem(p)) return 'Serviços (LC 116)';
      return 'Locação & Produtos';
    };

    return (
      <div className="space-y-4">
        {/* CABEÇALHO E NAVEGAÇÃO DE SUB-MENUS DE ORÇAMENTOS (GESTÃOCLICK) */}
        <div className="bg-white rounded-md border border-slate-200 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base font-semibold text-slate-900">
              {effectiveOrcTab === 'ORC_PRODUTOS'
                ? 'Orçamentos de produtos'
                : effectiveOrcTab === 'ORC_LOCACAO'
                  ? 'Orçamentos de locação'
                  : effectiveOrcTab === 'ORC_SERVICOS'
                    ? 'Orçamentos de serviços'
                    : effectiveOrcTab === 'ORC_SPARE_PARTS'
                      ? 'Orçamentos de Spare Parts / Hard Parts'
                    : effectiveOrcTab === 'ORC_AUXILIARES'
                      ? 'Opções auxiliares'
                      : 'Orçamentos'}
            </h2>

            <div className="flex flex-wrap items-center gap-2">
              {effectiveOrcTab !== 'ORC_AUXILIARES' && (
              <div className="inline-flex rounded-md border border-slate-200 bg-white p-0.5 text-xs" role="group" aria-label="Modo de visualização">
                <button
                  type="button"
                  onClick={() => setProposalsViewMode('CARDS')}
                  aria-pressed={proposalsViewMode === 'CARDS'}
                  className={`px-2.5 py-1 rounded font-semibold cursor-pointer ${
                    proposalsViewMode === 'CARDS'
                      ? 'bg-slate-100 text-[#1e3a6e]'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Cards
                </button>
                <button
                  type="button"
                  onClick={() => setProposalsViewMode('TABLE')}
                  aria-pressed={proposalsViewMode === 'TABLE'}
                  className={`px-2.5 py-1 rounded font-semibold cursor-pointer ${
                    proposalsViewMode === 'TABLE'
                      ? 'bg-slate-100 text-[#1e3a6e]'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Tabela
                </button>
              </div>
              )}

              {effectiveOrcTab !== 'ORC_AUXILIARES' && (
                <ListRefreshButton
                  listing="proposals"
                  loading={refreshingListing === 'proposals' || proposalsPageLoading}
                  ariaLabel="Atualizar listagem de orçamentos"
                  onClick={() => void refreshErpListing('proposals')}
                />
              )}
              <button
                type="button"
                onClick={() =>
                  openFullNewProposalModal(
                    effectiveOrcTab === 'ORC_SERVICOS'
                      ? 'SERVICOS'
                      : effectiveOrcTab === 'ORC_PRODUTOS'
                        ? 'PRODUTOS'
                        : effectiveOrcTab === 'ORC_SPARE_PARTS'
                          ? 'SPARE_PARTS'
                        : 'LOCACAO'
                  )
                }
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#1e3a6e] hover:bg-accent-hover text-white text-xs font-semibold cursor-pointer"
              >
                <Plus className="w-4 h-4" /> Novo orçamento
              </button>
            </div>
          </div>

          {/* FILTROS (submódulos ficam só na sidebar, sem barra de abas) */}
          {effectiveOrcTab !== 'ORC_AUXILIARES' && (
          <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-slate-100">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
                  <input
                    ref={proposalsSearchInputRef}
                    type="text"
                    value={proposalsSearch}
                    onChange={(e) => setProposalsSearch(e.target.value)}
                    placeholder="Buscar cliente, código, CNPJ, vendedor..."
                    className={`pl-8 ${proposalsSearch ? 'pr-7' : 'pr-3'} py-1.5 rounded border border-slate-300 text-xs w-64`}
                  />
                  {proposalsSearch !== '' && (
                    <button
                      type="button"
                      aria-label="Limpar busca"
                      title="Limpar busca"
                      onClick={() => {
                        setProposalsSearch('');
                        proposalsSearchInputRef.current?.focus();
                      }}
                      className="absolute right-1.5 top-1.5 p-0.5 rounded text-slate-400 hover:text-slate-700 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
                <select
                  aria-label="Filtrar Orçamentos por Situação"
                  value={proposalsStatusFilter}
                  onChange={(e) => setProposalsStatusFilter(e.target.value)}
                  className="px-2.5 py-1.5 rounded border border-slate-300 bg-white text-xs text-slate-700"
                >
                  <option value="TODOS">Situação: Todas{proposalsTableMode ? '' : ` (${tabFiltered.length})`}</option>
                  {statusFilterOptions.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                      {proposalsTableMode ? '' : ` (${tabFiltered.filter((p) => proposalMatchesStatusFilter(p, opt.value)).length})`}
                    </option>
                  ))}
                </select>
                {(proposalsSearch.trim() !== '' || proposalsStatusFilter !== 'TODOS' || effectiveOrcTab !== 'TODOS') && (
                  <button
                    type="button"
                    onClick={() => {
                      setProposalsSearch('');
                      setProposalsStatusFilter('TODOS');
                      setActiveSubId('ORC_TODOS');
                    }}
                    className="px-1 py-1.5 text-xs text-slate-500 hover:text-slate-800 hover:underline cursor-pointer"
                  >
                    Limpar filtros
                  </button>
                )}
                {proposalsTableMode && (
                  <div className="flex items-center gap-2 text-xs text-slate-600" aria-live="polite">
                    <span>
                      {proposalsPageLoading
                        ? 'Carregando…'
                        : (proposalsPage?.total || 0) === 0
                          ? 'Nenhum orçamento'
                          : `${proposalsOffset + 1}–${Math.min(proposalsOffset + PROPOSALS_PAGE_SIZE, proposalsPage?.total || 0)} de ${proposalsPage?.total || 0}`}
                    </span>
                    <button
                      type="button"
                      disabled={proposalsOffset === 0 || proposalsPageLoading}
                      onClick={() => setProposalsOffset((o) => Math.max(0, o - PROPOSALS_PAGE_SIZE))}
                      className="px-2 py-1 rounded border border-slate-300 bg-white disabled:opacity-40 cursor-pointer"
                    >
                      Anterior
                    </button>
                    <button
                      type="button"
                      disabled={proposalsPageLoading || proposalsOffset + PROPOSALS_PAGE_SIZE >= (proposalsPage?.total || 0)}
                      onClick={() => setProposalsOffset((o) => o + PROPOSALS_PAGE_SIZE)}
                      className="px-2 py-1 rounded border border-slate-300 bg-white disabled:opacity-40 cursor-pointer"
                    >
                      Próxima
                    </button>
                  </div>
                )}
              </div>
          </div>
          )}
        </div>

        {/* PAINEL DE OPÇÕES AUXILIARES DE ORÇAMENTOS (ORC_AUXILIARES) */}
        {effectiveOrcTab === 'ORC_AUXILIARES' && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="bg-white rounded-md border border-slate-200 p-5 space-y-3">
              <h3 className="text-sm font-semibold text-slate-900">
                Situações e canais de venda
              </h3>
              <div className="text-xs">
                {proposalStatusOptions('locacao_servico').map((st) => (
                  <div key={st.value} className="flex items-center justify-between py-2 border-b border-slate-100 last:border-b-0">
                    <span className="text-slate-800">{st.label}</span>
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${proposalStatusBadge(st.value).cls}`}>
                      {proposals.filter((p) => proposalMatchesStatusFilter(p, st.value)).length} orçamento(s)
                    </span>
                  </div>
                ))}
              </div>
              <div className="pt-2 border-t border-slate-200">
                <span className="text-[11px] font-semibold text-slate-700 block mb-1.5">
                  Canais de venda habilitados
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {[
                    'Comercial B2B / Consultivo',
                    'Presencial',
                    'Telefone / Inside Sales',
                    'WhatsApp Corporativo',
                    'Cliente Recorrente (Upsell)',
                    'E-commerce / Portal',
                  ].map((ch) => (
                    <span key={ch} className="px-2.5 py-1 rounded-full bg-white text-slate-700 border border-slate-200 text-[11px] font-semibold">
                      {ch}
                    </span>
                  ))}
                </div>
              </div>
            </div>

            <div className="bg-white rounded-md border border-slate-200 p-5 space-y-3">
              <h3 className="text-sm font-semibold text-slate-900">Modelos de proposta</h3>
              <div className="text-xs border border-slate-200 rounded-md divide-y divide-slate-100">
                {([
                  {
                    id: "CLEAN_CORPORATE_LIGHT",
                    label: "Clean Corporate Light",
                    exampleHref: "/proposta/prop-gc-4695",
                    budgetType: "LOCACAO",
                    preset: {
                      title: "Proposta Comercial — Locação de Equipamentos de TI (HaaS), Redes & NOC 24/7",
                      templateStyle: "CLEAN_CORPORATE_LIGHT",
                      slaTier: "CORPORATIVO_8X5_NBD",
                      slaAvailabilityPercent: "99,50%",
                      slaResponseHours: 4,
                      deliveryLeadTime: "7 dias úteis após o aceite",
                      deliveryForecast: "7 dias úteis após o aceite",
                      contractMonths: 24,
                      introductionText:
                        "Apresentamos nossa proposta comercial para fornecimento em regime de Locação de Equipamentos de TI (HaaS — CAPEX Zero / OPEX) com cobertura de Spare Parts e suporte Seta Telecom.",
                    },
                  },
                  {
                    id: "MINIMAL_SWISS_PAPER",
                    label: "Minimal Swiss Paper",
                    exampleHref: "/proposta/prop-gc-4695",
                    budgetType: "PRODUTOS",
                    preset: {
                      title: "Orçamento Comercial — Switching Corporativo, Firewalls NGFW & Wi-Fi 6",
                      templateStyle: "MINIMAL_SWISS_PAPER",
                      slaTier: "SEM_SLA_ESPECIFICO",
                      deliveryLeadTime: "7 dias úteis após o aceite",
                      deliveryForecast: "7 dias úteis após o aceite",
                      contractMonths: 24,
                      introductionText:
                        "Apresentamos a folha de orçamento comercial com especificações técnicas, valores mensais e condições de fornecimento Seta Telecom.",
                    },
                  },
                  {
                    id: "EXECUTIVE_SOFT_INDIGO",
                    label: "Executive Soft Indigo",
                    exampleHref: "/proposta/prop-gc-4695",
                    budgetType: "CONJUNTO",
                    preset: {
                      title: "Proposta Executiva — Servidores, Cybersecurity NGFW, Backup Imutável & NOC 24/7",
                      templateStyle: "EXECUTIVE_SOFT_INDIGO",
                      slaTier: "PADRAO_COMERCIAL_8H",
                      slaAvailabilityPercent: "99,00%",
                      slaResponseHours: 8,
                      deliveryLeadTime: "10 dias úteis após o aceite",
                      deliveryForecast: "10 dias úteis após o aceite",
                      contractMonths: 24,
                      introductionText:
                        "Proposta técnico-consultiva contemplando infraestrutura de redes, segurança multi-vendor, suporte NOC 24/7 e locação HaaS.",
                    },
                  },
                ] as const).map((tpl, idx) => {
                  const isActive = defaultProposalTemplateStyle === tpl.id;
                  const tplStyle = tpl.id as NonNullable<ErpCommercialProposal["templateStyle"]>;
                  return (
                    <div key={tpl.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-slate-900">
                          {idx + 1}. {tpl.label}
                        </span>
                        {isActive && (
                          <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 text-[10px] font-semibold">
                            Padrão
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-3">
                        {!isActive && (
                          <button
                            type="button"
                            onClick={() => {
                              setDefaultProposalTemplateStyle(tplStyle);
                              if (typeof window !== "undefined") {
                                try {
                                  window.localStorage.setItem("stihub_default_proposal_template", tpl.id);
                                } catch {
                                  // ignore
                                }
                              }
                              onShowToast(`Modelo padrão alterado para: ${tpl.label}`);
                            }}
                            className="text-[#1e3a6e] hover:underline cursor-pointer"
                          >
                            Definir como padrão
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setDefaultProposalTemplateStyle(tplStyle);
                            openFullNewProposalModal(tpl.budgetType, { ...tpl.preset });
                          }}
                          className="text-[#1e3a6e] hover:underline cursor-pointer"
                        >
                          Novo com este modelo
                        </button>
                        <a
                          href={tpl.exampleHref}
                          target="_blank"
                          rel="noreferrer"
                          className="px-2.5 py-1 rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                        >
                          Ver exemplo
                        </a>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
            </div>
          )}

        {/* VISÃO TABELA GESTÃOCLICK */}
        {effectiveOrcTab !== "ORC_AUXILIARES" && proposalsViewMode === "TABLE" && (
          <div className="bg-white rounded-md border border-slate-200 shadow-xs overflow-visible">
            <div className="overflow-x-auto overflow-y-visible">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#1e3a6e] text-white uppercase text-[10px]">
                  <tr>
                    <th className="py-2.5 px-3 w-8">
                      <input
                        type="checkbox"
                        checked={Boolean(
                          selectedProposalId &&
                            filteredProposals.some((p) => p.id === selectedProposalId)
                        )}
                        onChange={() =>
                          setSelectedProposalId((prev) =>
                            prev ? null : (filteredProposals[0]?.id ?? null)
                          )
                        }
                        title={
                          selectedProposalId
                            ? "Desmarcar orçamento selecionado"
                            : "Selecionar primeiro orçamento"
                        }
                        className="w-4 h-4 accent-[#1e3a6e] cursor-pointer"
                      />
                    </th>
                    <th className="py-2.5 px-3">Cód.</th>
                    <th className="py-2.5 px-3">Cliente</th>
                    <th className="py-2.5 px-3">Data / Validade</th>
                    <th className="py-2.5 px-3">Vendedor</th>
                    <th className="py-2.5 px-3">Situação</th>
                    <th className="py-2.5 px-3 text-right">Valor</th>
                    <th className="py-2.5 px-3 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {filteredProposals.map((prop) => {
                    const isConverted =
                      prop.status === "CONVERTIDA_CONTRATO" || Boolean(prop.convertedContractId);
                    const publicUrl = buildInternalProposalUrl(prop);
                    const printUrl = buildInternalProposalUrl(prop, { autoPrint: true });
                    const stBadge = getStatusBadge(prop);
                    return (
                      <tr
                        key={prop.id}
                        onClick={() =>
                          setSelectedProposalId((prev) => (prev === prop.id ? null : prop.id))
                        }
                        className={`cursor-pointer transition ${
                          selectedProposalId === prop.id
                            ? "bg-blue-50/80 hover:bg-blue-100/60"
                            : "hover:bg-slate-50"
                        }`}
                      >
                        <td className="py-2.5 px-3" onClick={(e) => e.stopPropagation()}>
                          <input
                            type="checkbox"
                            checked={selectedProposalId === prop.id}
                            onChange={() =>
                              setSelectedProposalId((prev) => (prev === prop.id ? null : prop.id))
                            }
                            className="w-4 h-4 accent-[#1e3a6e] cursor-pointer"
                          />
                        </td>
                        <td
                          onClick={(e) => {
                            e.stopPropagation();
                            setIsCreatingProposalModal(false);
                            setEditingProposal(prop);
                          }}
                          className="py-2.5 px-3 whitespace-nowrap"
                        >
                          <div className="font-mono font-semibold text-[#1e3a6e] underline">
                            {showCode(prop)}
                          </div>
                        </td>
                        <td className="py-2.5 px-3" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            onClick={() =>
                              handleOpenErpCustomerByCompany(
                                prop.companyId,
                                prop.companyName,
                                prop.companyCnpj
                              )
                            }
                            className="font-semibold text-[#1e3a6e] hover:underline text-left cursor-pointer block"
                            title="Abrir cadastro do cliente (Navegação Cruzada)"
                          >
                            {prop.companyName}
                          </button>
                          <div className="text-[10px] text-slate-500 flex flex-wrap items-center gap-1.5">
                            <span>
                              CNPJ: {prop.companyCnpj} • A/C: {prop.careOf || prop.contactName}
                            </span>
                            {canAccessCrm && prop.dealId && !prop.companyId && (
                              <button
                                type="button"
                                data-testid="proposta-empresa-crm-pendente"
                                onClick={() => void offerProposalCompanyChoice(prop, false)}
                                className="px-1.5 py-0.5 rounded border border-amber-300 bg-amber-50 text-amber-800 font-semibold cursor-pointer"
                                title="Sugestão de empresa pendente: clique para escolher a empresa do CRM deste negócio"
                              >
                                Empresa do CRM pendente
                              </button>
                            )}
                            {prop.serviceType && (
                              <span className="text-slate-800 font-semibold">
                                • {prop.serviceType}
                              </span>
                            )}
                            {isConverted && (
                              <button
                                type="button"
                                onClick={() =>
                                  handleNavigateToContractFromDoc(
                                    prop.convertedContractId,
                                    prop.companyName
                                  )
                                }
                                className="px-1.5 py-0.2 rounded bg-slate-50 text-slate-800 border border-slate-200 font-mono text-[9px] font-semibold hover:bg-slate-50 cursor-pointer"
                                title="Ir direto para o Contrato vinculado"
                              >
                                Contrato &rarr;
                              </button>
                            )}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-[11px] whitespace-nowrap">
                          <div>
                            Emissão:{" "}
                            {isoToBrDate(prop.proposalDate) ||
                              isoToBrDate(prop.createdAt) ||
                              "26/10/2026"}
                          </div>
                          <div className="text-slate-500">
                            Val: {isoToBrDate(prop.validUntil) || "15 dias"}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-[11px]">
                          <div className="font-semibold text-slate-800">{prop.sellerName}</div>
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            onClick={() => openProposalStatusModal(prop, true)}
                            title="Clique para alterar a situação ou consultar o histórico da proposta"
                            className={`px-2.5 py-0.5 rounded-full text-[10px] font-semibold cursor-pointer hover:opacity-85 transition ${stBadge.cls}`}
                          >
                            {stBadge.label}
                          </button>
                        </td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap">
                          {(() => {
                            const amount = resolveProposalAmountDisplay(prop);
                            return (
                              <div>
                                <span className="font-semibold text-slate-900">
                                  {formatBRL(amount.amount)}{amount.suffix}
                                </span>
                                {amount.showSetup && !amount.oneTime && (
                                  <div className="text-[10px] font-medium text-slate-500">
                                    {proposalSetupFeeLabel(prop)}: {formatBRL(amount.setupAmount)}
                                  </div>
                                )}
                              </div>
                            );
                          })()}
                        </td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                          {renderProposalGestaoClickActions(prop, publicUrl, printUrl)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* VISÃO CARDS EXECUTIVOS */}
        {effectiveOrcTab !== 'ORC_AUXILIARES' &&
          proposalsViewMode === 'CARDS' &&
          filteredProposals.map((prop) => {
            const isConverted =
              prop.status === 'CONVERTIDA_CONTRATO' || Boolean(prop.convertedContractId);
            const linkedContract = rentalContracts.find(
              (c) =>
                (prop.convertedContractId && c.id === prop.convertedContractId) ||
                c.proposalId === prop.id ||
                c.proposalId === prop.code
            );
            const isHighlighted =
              highlightedProposalId === prop.id || highlightedProposalId === prop.code;
            const publicUrl = buildInternalProposalUrl(prop);
            const printUrl = buildInternalProposalUrl(prop, { autoPrint: true });
            const stBadge = getStatusBadge(prop);

            return (
              <div
                key={prop.id}
                className={`bg-white rounded-md border p-5 shadow-xs space-y-4 transition ${
                  isHighlighted
                    ? 'border border-[#1e3a6e] ring-2 ring-[#1e3a6e]/15'
                    : 'border-slate-200'
                }`}
              >
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="px-2.5 py-0.5 rounded text-xs font-semibold bg-[#1e3a6e] text-white">
                        {showCode(prop)}
                      </span>
                      <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${stBadge.cls}`}>
                        {stBadge.label}
                      </span>
                      <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-slate-50 text-[#1e3a6e] border border-slate-200">
                        {getBudgetTypeLabel(prop)}
                      </span>
                      <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-slate-50 text-slate-800 border border-slate-200">
                        Reajuste: {prop.readjustmentIndex || 'IPCA'}
                      </span>
                      <span className="text-xs text-slate-500">
                        Vendedor: <strong>{prop.sellerName}</strong> • Prazo:{' '}
                        <strong>
                          {resolveProposalAmountDisplay(prop).oneTime
                            ? 'Pagamento único'
                            : `${prop.contractMonths} meses`}
                        </strong>
                      </span>
                    </div>
                    <h3 className="text-base font-semibold text-slate-900 mt-1.5">{displayProposalTitle(prop)}</h3>
                    <div className="text-xs text-slate-500 mt-0.5">
                      Cliente: <strong>{prop.companyName}</strong> (CNPJ: {prop.companyCnpj}) • Aos cuidados de:{' '}
                      <strong>{prop.careOf || prop.contactName}</strong>
                      {prop.deliveryForecast && (
                        <>
                          {' '}
                          • Entrega: <strong>{prop.deliveryForecast}</strong>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="text-right bg-slate-50 px-3.5 py-2 rounded border border-slate-200">
                      {(() => {
                        const amount = resolveProposalAmountDisplay(prop);
                        return (
                          <>
                            <span className="text-[10px] uppercase font-semibold text-slate-400 block">
                              {amount.label}
                            </span>
                            <span className="text-base font-semibold text-slate-800">
                              {formatBRL(amount.amount)}{amount.suffix}
                            </span>
                            {amount.showSetup && !amount.oneTime && (
                              <span className="text-[11px] text-slate-500 block">
                                {proposalSetupFeeLabel(prop)}: {formatBRL(amount.setupAmount)}
                              </span>
                            )}
                            <span className="text-[11px] text-slate-500 block">
                              {amount.oneTime
                                ? amount.label
                                : `${amount.termLabel}: ${formatBRL(amount.totalAmount)}`}
                            </span>
                          </>
                        );
                      })()}
                    </div>

                    {renderProposalGestaoClickActions(prop, publicUrl, printUrl)}
                  </div>
                </div>

                <div className="p-2.5 rounded bg-slate-50 border border-slate-200 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <span className="text-slate-800 truncate max-w-2xl">
                    <strong>Visualização interna (exige login; para o cliente use o link assinado):</strong>{' '}
                    <a
                      href={publicUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="underline font-mono text-[#1e3a6e]"
                    >
                      {publicUrl.slice(0, 90)}...
                    </a>
                  </span>
                  <span className="text-slate-800 font-semibold">
                    {Array.isArray(prop.installments) && prop.installments.length > 0
                      ? `${prop.installments.length} parcela(s) configurada(s)`
                      : 'Pronto para enviar por WhatsApp / E-mail'}
                  </span>
                </div>

                <div className="overflow-x-auto border border-slate-200 rounded">
                  <table className="w-full min-w-[680px] text-left text-xs">
                    <thead className="bg-slate-50 text-slate-500 uppercase text-[10px] border-b border-slate-200">
                      <tr>
                        <th className="py-2 px-3">SKU</th>
                        <th className="py-2 px-3">Item / Equipamento / Serviço</th>
                        <th className="py-2 px-3">Tipo</th>
                        <th className="py-2 px-3 text-right">Quantidade</th>
                        <th className="py-2 px-3 text-right">Unitário</th>
                        <th className="py-2 px-3 text-right">Desc.</th>
                        <th className="py-2 px-3 text-right">Subtotal Líquido</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {prop.items.map((item) => {
                        const isSrv =
                          item.itemType === 'SERVICE' ||
                          item.fiscalNature === 'SERVICO_TECNICO_TI_TELECOM' ||
                          item.fiscalNature === 'SERVICO_COMUNICACAO_SCM_SVA';
                        return (
                          <tr key={item.id}>
                            <td className="py-2 px-3 font-mono font-semibold">{item.sku}</td>
                            <td className="py-2 px-3 font-semibold">{item.description}</td>
                            <td className="py-2 px-3">
                              <span
                                className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                                  isSrv
                                    ? 'bg-slate-50 text-slate-800'
                                    : 'bg-slate-100 text-slate-800'
                                }`}
                              >
                                {isSrv ? 'Serviço' : 'Produto'}
                              </span>
                            </td>
                            <td className="py-2 px-3 text-right font-semibold">{item.quantity} un</td>
                            <td className="py-2 px-3 text-right">{formatBRL(item.unitPrice)}</td>
                            <td className="py-2 px-3 text-right text-rose-600">
                              {(item.discountPercent || 0) > 0
                                ? `${item.discountPercent}%`
                                : (item.discountAmount || 0) > 0
                                  ? formatBRL(item.discountAmount || 0)
                                  : '—'}
                            </td>
                            <td className="py-2 px-3 text-right font-semibold">
                              {formatBRL(item.subtotal ?? item.totalMonthly)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })}
      </div>
    );
  };


  const renderContractsList = () => {
    function tabModalityOf(): ErpContractModality {
      return effectiveTab === "CTR_SERVICOS" ? "SERVICO" : effectiveTab === "CTR_ASSINATURAS" ? "ASSINATURA" : "LOCACAO";
    }
    function contractTypeLabel(m: ErpContractModality): string {
      return m === "SERVICO" ? "Serviço" : m === "ASSINATURA" ? "Assinatura" : "Aluguel";
    }
    function fmtBrDate(d?: string | null): string {
      if (!d) return "—";
      const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d);
      return m ? `${m[3]}/${m[2]}/${m[1]}` : d;
    }
    function exportContractsCsv(list: ErpRentalContract[]) {
      const rows = [["Nº", "Tipo", "Cliente", "Data", "Próximo vencimento", "Periodicidade", "Situação", "Valor"], ...list.map((c) => [c.contractNumber, contractTypeLabel(inferContractModality(c)), c.companyName, fmtBrDate(c.startDate), fmtBrDate(c.nextDueDate), c.periodicityLabel || "A cada 1 mês", c.status, String(c.monthlyValue)])];
      const csv = rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(";")).join("\n");
      const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
      const a = document.createElement("a"); a.href = url; a.download = "contratos.csv"; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    }
    function contractChargeLink(c: ErpRentalContract): string {
      return c.paymentLinkUrl || `${typeof window !== "undefined" ? window.location.origin : ""}/cobranca/contrato/${encodeURIComponent(c.id)}`;
    }
    function contractSignLink(c: ErpRentalContract): string {
      return `${typeof window !== "undefined" ? window.location.origin : ""}/assinatura/contrato/${encodeURIComponent(c.id)}`;
    }
    async function copyText(t: string) { try { await navigator.clipboard?.writeText(t); } catch { /* ignore */ } }
    function getCustomClausesForModality(modality: ErpContractModality): string | undefined {
      const k = modality === "SERVICO" ? "SERVICO" : modality === "ASSINATURA" ? "ASSINATURA" : "LOCACAO";
      const original = CONTRACT_DOCUMENT_TEMPLATES[k].clauses.join("\n\n");
      const draft = contractMinutaDrafts[k];
      return draft && draft !== original ? draft : undefined;
    }
    function handleOpenContractA4(ctr: ErpRentalContract, modality: ErpContractModality) {
      const custom = getCustomClausesForModality(modality);
      const html = buildStandaloneContractA4Html(ctr, modality, custom);
      setContractA4PreviewModal({ contract: ctr, modality, html });
      if (custom) { printOrDownloadContractA4(ctr, modality, custom); } else { printOrDownloadContractA4(ctr, modality); }
    }
    function openContractBilling(ctr: ErpRentalContract) {
      setEditingContractReadOnly(false);
      setEditingContractTab('FATURAMENTO_RECIBOS');
      setEditingContract(ctr);
    }
    function buildContractRowActions(ctr: ErpRentalContract, modality: ErpContractModality) {
      const renewLabel = modality === "SERVICO" ? "Renovar locação / contrato" : modality === "ASSINATURA" ? "Renovar locação / assinatura" : "Renovar locação";
      return [
        { key: "VISUALIZAR", label: "Visualizar", icon: Search, run: () => { setEditingContractReadOnly(true); setEditingContractTab('DADOS_GERAIS'); setEditingContract(ctr); } },
        { key: "EDITAR", label: "Editar", icon: Pencil, run: () => { setEditingContractReadOnly(false); setEditingContractTab('DADOS_GERAIS'); setEditingContract(ctr); } },
        { key: "LINK_COBRANCA", label: "Link de cobrança", icon: ExternalLink, run: async () => { const l = contractChargeLink(ctr); await copyText(l); onShowToast(`Link de cobrança do contrato ${ctr.contractNumber} copiado: ${l}`); } },
        { key: "IMPRIMIR_A4", label: "Imprimir A4", icon: Printer, run: () => handleOpenContractA4(ctr, modality) },
        { key: "ALTERAR_SITUACAO", label: "Alterar situação", icon: CheckCircle2, run: () => setContractStatusPickerFor(ctr) },
        { key: "ENVIAR_EMAIL", label: "Enviar por e-mail", icon: Mail, run: () => {
          const contact = ctr.contactId ? contacts.find((c) => c.id === ctr.contactId) : undefined;
          const recipientName = contact ? `${contact.firstName || ""} ${contact.lastName || ""}`.trim() : undefined;
          setEmailModalPayload(buildContractEmailPayload(ctr, {
            invoices,
            remessaDocs: invoices,
            proposals,
            recipientName: recipientName || undefined,
          }));
        } },
        { key: "ENVIAR_WHATSAPP", label: "Enviar por WhatsApp", icon: ArrowUpRight, run: () => { const txt = `Contrato ${ctr.contractNumber} - ${ctr.companyName}\nValor: ${formatBRL(ctr.monthlyValue)}/mês\nPróximo vencimento: ${fmtBrDate(ctr.nextDueDate)}\nCobrança: ${contractChargeLink(ctr)}\nAssinatura: ${contractSignLink(ctr)}`; window.open(`https://wa.me/?text=${encodeURIComponent(txt)}`, "_blank"); } },
        { key: "FATURAMENTO_CONTRATO", label: "Faturamento do Contrato", icon: Receipt, run: () => openContractBilling(ctr) },
        { key: "GERAR_FATURA", label: "Gerar próxima fatura", icon: Receipt, run: () => openContractBilling(ctr) },
        { key: "DEVOLUCAO", label: "Devolução de produtos", icon: RotateCcw, run: () => setContractReturnFor(ctr) },
        { key: "RENOVAR", label: renewLabel, icon: RefreshCw, run: () => handleRenewContract(ctr, 12) },
        { key: "AGENDAR", label: "Agendar compromisso", icon: Calendar, run: () => { onShowToast(`Compromisso técnico-comercial agendado para o contrato ${ctr.contractNumber} (${ctr.companyName}). Veja em Ordens de Serviços.`); setActiveSection("ORDENS_SERVICOS"); } },
        { key: "VER_FINANCEIRO", label: "Ver no financeiro", icon: Wallet, run: () => { setActiveSection("FINANCEIRO" as GestaoClickMenuSection); onShowToast(`Financeiro filtrado por ${ctr.companyName} / contrato ${ctr.contractNumber}.`); } },
        { key: "SOLICITAR_ASSINATURA", label: "Solicitar assinatura", icon: FileCheck2, run: async () => { const l = contractSignLink(ctr); await copyText(l); onShowToast(`Solicitação de assinatura digital ICP-Brasil registrada. Link copiado: ${l}`); } },
        { key: "EXCLUIR", label: "Excluir", icon: Trash2, danger: true, disabled: isRecordInUse('rentalContract', { id: ctr.id, contractNumber: ctr.contractNumber }), title: isRecordInUse('rentalContract', { id: ctr.id, contractNumber: ctr.contractNumber }) ? 'Em uso' : 'Excluir', run: () => {
          const ref = { id: ctr.id, contractNumber: ctr.contractNumber };
          if (blockDeleteIfUsed('rentalContract', ref)) return;
          if (typeof window === "undefined" || window.confirm(`Excluir o contrato ${ctr.contractNumber}?`)) void handleDeleteContract(ctr, { alreadyConfirmed: true });
        } },
      ] as { key: string; label: string; icon: React.ComponentType<{ className?: string }>; danger?: boolean; disabled?: boolean; title?: string; run: () => unknown }[];
    }
    const effectiveTab: "TODOS" | "CTR_LOCACOES" | "CTR_SERVICOS" | "CTR_ASSINATURAS" | "CTR_AUXILIARES" =
      activeSubId === "CTR_TODOS"
        ? "TODOS"
        : activeSubId === "CTR_SERVICOS" ||
            activeSubId === "CTR_ASSINATURAS" ||
            activeSubId === "CTR_AUXILIARES" ||
            activeSubId === "CTR_LOCACOES"
          ? (activeSubId as "CTR_LOCACOES" | "CTR_SERVICOS" | "CTR_ASSINATURAS" | "CTR_AUXILIARES")
          : contractsSubFilter !== "TODOS"
            ? contractsSubFilter
            : "CTR_LOCACOES";

    const locacoesList = rentalContracts.filter((c) => {
      const m = inferContractModality(c);
      return m === "LOCACAO" || m === "HIBRIDO";
    });
    const servicosList = rentalContracts.filter((c) => {
      const m = inferContractModality(c);
      return (
        m === "SERVICO" ||
        m === "HIBRIDO" ||
        c.equipments.some((e) => e.skuGestaoClick.includes("SV"))
      );
    });
    const assinaturasList = rentalContracts.filter((c) => {
      const m = inferContractModality(c);
      return (
        m === "ASSINATURA" ||
        c.equipments.some(
          (e) =>
            e.skuGestaoClick.includes("TL") ||
            e.description.toLowerCase().includes("sd-wan") ||
            e.description.toLowerCase().includes("cloud") ||
            e.description.toLowerCase().includes("sip")
        )
      );
    });

    const baseTabContracts =
      effectiveTab === "CTR_LOCACOES"
        ? locacoesList
        : effectiveTab === "CTR_SERVICOS"
          ? servicosList
          : effectiveTab === "CTR_ASSINATURAS"
            ? assinaturasList
            : rentalContracts;

    const displayedContracts = baseTabContracts.filter((ctr) => {
      if (contractsPeriodFilter !== "TODOS" && !(ctr.startDate || "").startsWith(contractsPeriodFilter)) return false;
      if (contractsStatusFilter !== "TODOS") {
        if (contractsStatusFilter === "VENCENDO") {
          const vInfo = computeContractValidityInfo(ctr.endDate, ctr.status);
          if (!vInfo.isWarning && ctr.status !== "RENOVACAO_PROXIMA") return false;
        } else if (ctr.status !== contractsStatusFilter) {
          return false;
        }
      }
      if (!contractsSearchQuery.trim()) return true;
      const q = contractsSearchQuery
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .trim();
      const qDigits = contractsSearchQuery.replace(/\D+/g, "");
      const eqText = ctr.equipments
        .map((e) => `${e.skuGestaoClick} ${e.description} ${e.serialNumber}`)
        .join(" ");
      const hay = `${ctr.contractNumber} ${ctr.title} ${ctr.companyName} ${ctr.companyCnpj || ""} ${ctr.readjustmentIndex} ${eqText}`
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase();
      const cnpjDigits = `${ctr.contractNumber} ${ctr.companyCnpj || ""}`.replace(/\D+/g, "");
      return hay.includes(q) || (qDigits.length >= 2 && cnpjDigits.includes(qDigits));
    });

    const allAllocatedAssets = rentalContracts.flatMap((ctr) =>
      ctr.equipments.map((eq, eqIdx) => ({
        contract: ctr,
        equipment: eq,
        equipmentIdx: eqIdx,
        assetStatus: (eq.assetStatus || "EM_CLIENTE") as ErpAssetStatus,
        assetTag: eq.assetTag || `PAT-${ctr.contractNumber.replace(/[^0-9]/g, "")}-${eqIdx + 1}`,
      }))
    );

    const filteredAssets = allAllocatedAssets.filter((row) => {
      if (assetStatusFilter !== "TODOS" && row.assetStatus !== assetStatusFilter) {
        return false;
      }
      if (!assetSearchQuery.trim()) return true;
      const q = assetSearchQuery.toLowerCase();
      return (
        row.equipment.serialNumber.toLowerCase().includes(q) ||
        row.assetTag.toLowerCase().includes(q) ||
        row.equipment.skuGestaoClick.toLowerCase().includes(q) ||
        row.equipment.description.toLowerCase().includes(q) ||
        row.equipment.ncm.toLowerCase().includes(q) ||
        row.contract.companyName.toLowerCase().includes(q) ||
        row.contract.contractNumber.toLowerCase().includes(q)
      );
    });

    const totalPatrimonyBrl = allAllocatedAssets.reduce(
      (sum, r) => sum + Number(r.equipment.assetValueBrl || 0),
      0
    );
    const totalActiveUnits = allAllocatedAssets.reduce(
      (sum, r) => sum + Number(r.equipment.quantity || 1),
      0
    );
    const totalRemessaContracts = rentalContracts.filter((c) => Boolean(c.remessaNfeNumber)).length;
    const ipcaContractsCount = rentalContracts.filter((c) => c.readjustmentIndex === "IPCA").length;
    const igpmContractsCount = rentalContracts.filter((c) => c.readjustmentIndex === "IGP-M").length;

    // Seletor de período: mês corrente e os 11 anteriores + o próximo (sem mês fixo no código).
    const contractsPeriodOptions = (() => {
      const now = new Date();
      const out: Array<{ value: string; label: string }> = [];
      for (let offset = 1; offset >= -11; offset--) {
        const d = new Date(now.getFullYear(), now.getMonth() + offset, 1);
        const value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
        const month = d.toLocaleDateString("pt-BR", { month: "long" });
        out.push({ value, label: `${month.charAt(0).toUpperCase()}${month.slice(1)} de ${d.getFullYear()}` });
      }
      return out;
    })();

    const sectionTitleLabel =
      effectiveTab === "CTR_LOCACOES"
        ? "Locações"
        : effectiveTab === "CTR_SERVICOS"
          ? "Serviços"
          : effectiveTab === "CTR_ASSINATURAS"
            ? "Assinaturas"
            : effectiveTab === "CTR_AUXILIARES"
              ? "Opções auxiliares"
              : "Todos os contratos";

    return (
      <div className="space-y-3">
        {/* CABEÇALHO LIMPO PADRÃO GESTÃOCLICK (TÍTULO À ESQUERDA + BREADCRUMB À DIREITA; SUBMÓDULOS SÓ NA SIDEBAR) */}
        <div className="bg-white rounded-md border border-slate-200 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-lg font-semibold text-slate-900">{sectionTitleLabel}</h2>
          </div>
          <div className="text-xs text-slate-500 font-semibold flex items-center gap-1.5">
            <span>Início</span>
            <span>&gt;</span>
            <span>Contratos</span>
            <span>&gt;</span>
            <span className="text-slate-800 font-semibold">Listar</span>
          </div>
        </div>

        {/* BARRA DE AÇÕES PADRÃO GESTÃOCLICK (+ ADICIONAR | DEVOLUÇÕES | MAIS AÇÕES | FILTROS) */}
        {effectiveTab !== "CTR_AUXILIARES" && (
          <div data-testid="contracts-gc-toolbar" className="font-semibold flex flex-wrap items-center justify-between gap-2 bg-white border border-slate-200 rounded-md px-3.5 py-2.5 text-xs shadow-2xs">
            <div className="flex flex-wrap items-center gap-2 relative">
              <button
                type="button"
                onClick={() => openNewContractPreset(tabModalityOf())}
                className="inline-flex items-center gap-1 px-3.5 py-2 rounded bg-[#1e3a6e] hover:bg-[#162d56] text-white font-semibold cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> + Adicionar
              </button>
              <button
                type="button"
                onClick={() => setShowContractReturnsPanel((v) => !v)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded bg-slate-100 hover:bg-slate-200 border border-slate-300 font-semibold text-slate-700 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Devoluções</span>
              </button>
              <button
                type="button"
                onClick={() => setShowContractMoreActions((v) => !v)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded bg-slate-100 hover:bg-slate-200 border border-slate-300 font-semibold text-slate-700 cursor-pointer"
              >
                <Settings className="w-3.5 h-3.5" />
                <span>Mais ações ▾</span>
              </button>
              {showContractMoreActions && (
                <div className="absolute left-40 top-10 z-40 w-64 bg-white border border-slate-200 rounded-md shadow-xl py-1.5">
                  {[
                    { label: "Faturamento em Massa & E-mails", run: () => setShowBatchBillingModal(true) },
                    { label: "Gerar Contrato de Proposta Aprovada", run: () => setActiveSection("ORCAMENTOS") },
                    { label: "Gerar Faturas da Listagem Atual", run: async () => { for (const c of displayedContracts) await handleGenerateContractInvoice(c.id); } },
                    { label: "Exportar CSV", run: () => exportContractsCsv(displayedContracts) },
                    { label: "Reajuste Anual (IPCA / IGP-M)", run: () => onShowToast(`Reajuste anual: ${displayedContracts.length} contrato(s) elegíveis conforme índice (IGP-M/IPCA/IST). Abra o contrato para aplicar.`) },
                    { label: "Minutas de Contrato (Locação / Serviço / Assinatura)", run: () => { setContractsSubFilter("CTR_AUXILIARES"); setActiveSubId("CTR_AUXILIARES"); } },
                    { label: "Ver Parque S/N", run: () => { setContractsSubFilter("CTR_AUXILIARES"); setActiveSubId("CTR_AUXILIARES"); } },
                  ].map((a) => (
                    <button key={a.label} type="button" onClick={() => { setShowContractMoreActions(false); void a.run(); }} className="block w-full text-left px-3.5 py-2 hover:bg-slate-50 font-semibold text-slate-700 cursor-pointer">{a.label}</button>
                  ))}
                </div>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                title="Alternar grade/lista"
                onClick={() => setContractsViewMode((m) => (m === "LISTA" ? "GRADE" : "LISTA"))}
                className="px-2.5 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-50 font-semibold text-slate-700 cursor-pointer"
              >
                {contractsViewMode === "LISTA" ? "Grade" : "Lista"}
              </button>
              <select
                aria-label="Período dos contratos"
                value={contractsPeriodFilter}
                onChange={(e) => setContractsPeriodFilter(e.target.value)}
                className="px-2.5 py-1.5 rounded border border-slate-300 bg-white text-slate-700"
              >
                <option value="TODOS">Todos os períodos</option>
                {contractsPeriodOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
              <select
                aria-label="Filtrar Contratos por Situação"
                value={contractsStatusFilter}
                onChange={(e) => setContractsStatusFilter(e.target.value)}
                className="px-2.5 py-1.5 rounded border border-slate-300 bg-white text-xs text-slate-700"
              >
                <option value="TODOS">Situação: Todos ({baseTabContracts.length})</option>
                <option value="ATIVO">Ativo ({baseTabContracts.filter((c) => c.status === "ATIVO").length})</option>
                <option value="FATURAMENTO">Faturamento ({baseTabContracts.filter((c) => c.status === "FATURAMENTO").length})</option>
                <option value="EM_IMPLANTACAO">Em Implantação ({baseTabContracts.filter((c) => c.status === "EM_IMPLANTACAO").length})</option>
                <option value="VENCENDO">Renovação Próxima ({baseTabContracts.filter((c) => c.status === "RENOVACAO_PROXIMA" || computeContractValidityInfo(c.endDate, c.status).isWarning).length})</option>
                <option value="ENCERRADO">Encerrado ({baseTabContracts.filter((c) => c.status === "ENCERRADO").length})</option>
              </select>
              <div className="relative inline-flex items-center">
                <input
                  type="text"
                  value={contractsSearchQuery}
                  onChange={(e) => setContractsSearchQuery(e.target.value)}
                  placeholder="Buscar Nº, cliente, CNPJ, S/N..."
                  className="pl-3 pr-8 py-1.5 rounded border border-slate-300 bg-white text-xs w-56"
                />
                <Search className="w-3.5 h-3.5 text-slate-500 absolute right-2.5 pointer-events-none" />
              </div>
              <ListRefreshButton
                listing="rentalContracts"
                loading={refreshingListing === 'rentalContracts'}
                ariaLabel="Atualizar listagem de contratos"
                onClick={() => void refreshErpListing('rentalContracts')}
              />
              {(contractsSearchQuery.trim() !== "" || contractsStatusFilter !== "TODOS" || contractsPeriodFilter !== "TODOS") && (
                <button
                  type="button"
                  onClick={() => {
                    setContractsSearchQuery("");
                    setContractsStatusFilter("TODOS");
                    setContractsPeriodFilter("TODOS");
                  }}
                  className="px-1.5 py-1.5 text-xs text-slate-500 hover:text-slate-700 underline cursor-pointer"
                >
                  Limpar filtros
                </button>
              )}
            </div>
          </div>
        )}

        {showContractReturnsPanel && effectiveTab !== "CTR_AUXILIARES" && (
          <div className="bg-slate-50 border border-slate-200 rounded-md p-3 text-xs space-y-1">
            <div className="font-semibold text-slate-800">Devoluções de Produtos / Equipamentos de Contratos</div>
            {displayedContracts.flatMap((c) => c.equipments.filter((e) => e.assetStatus === "DEVOLVIDO").map((e) => (
              <div key={`${c.id}-${e.id}`}>Contrato {c.contractNumber} — {c.companyName}: {e.description} (S/N {e.serialNumber})</div>
            )))}
            <div className="text-slate-800">Use <strong>⋮ &gt; Devolução de produtos</strong> no final do contrato para registrar uma nova devolução.</div>
          </div>
        )}

        {contractStatusPickerFor && (
          <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center" onClick={() => setContractStatusPickerFor(null)}>
            <div className="bg-white rounded-md p-4 w-80 space-y-2 text-xs shadow-2xl" onClick={(e) => e.stopPropagation()}>
              <div className="font-semibold text-slate-900">Alterar situação — Contrato {contractStatusPickerFor.contractNumber}</div>
              {(["ATIVO", "FATURAMENTO", "EM_IMPLANTACAO", "RENOVACAO_PROXIMA", "SUSPENSO", "ENCERRADO"] as const).map((st) => (
                <button key={st} type="button" onClick={async () => { const c = contractStatusPickerFor; setContractStatusPickerFor(null); const saved = await handleSaveEditedContract({ ...c, status: st, updatedAt: new Date().toISOString() } as ErpRentalContract); if (saved) onShowToast(`Situação do contrato ${c.contractNumber} alterada para ${getContractStatusBadgeMeta(st).label}.`); }} className={`block w-full text-left px-3 py-1.5 rounded border cursor-pointer ${contractStatusPickerFor.status === st ? "bg-blue-50 border-blue-300 font-semibold" : "border-slate-200 hover:bg-slate-50"}`}>• {getContractStatusBadgeMeta(st).label}</button>
              ))}
            </div>
          </div>
        )}

        {contractReturnFor && (
          <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center" onClick={() => setContractReturnFor(null)}>
            <div className="bg-white rounded-md p-4 w-[28rem] space-y-2 text-xs shadow-2xl" onClick={(e) => e.stopPropagation()}>
              <div className="font-semibold text-slate-900">Devolução de produtos — Contrato {contractReturnFor.contractNumber}</div>
              {contractReturnFor.equipments.length === 0 && <div>Nenhum equipamento vinculado.</div>}
              {contractReturnFor.equipments.map((e) => (
                <div key={e.id} className="flex items-center justify-between gap-2 border border-slate-200 rounded px-2 py-1">
                  <span>{e.description} (S/N {e.serialNumber}) — {e.assetStatus || "ALOCADO"}</span>
                  <button type="button" disabled={e.assetStatus === "DEVOLVIDO"} onClick={async () => { const c = contractReturnFor; const updated = { ...c, equipments: c.equipments.map((x) => (x.id === e.id ? { ...x, assetStatus: "DEVOLVIDO" as const } : x)), updatedAt: new Date().toISOString() } as ErpRentalContract; setContractReturnFor(updated); const saved = await handleSaveEditedContract(updated); if (saved) onShowToast(`Equipamento S/N ${e.serialNumber} devolvido (contrato ${c.contractNumber}).`); }} className="px-2 py-1 rounded font-semibold disabled:opacity-40 cursor-pointer bg-white border border-slate-300 text-slate-700 hover:bg-slate-50">Devolver</button>
                </div>
              ))}
              <button type="button" onClick={() => setContractReturnFor(null)} className="px-3 py-1.5 rounded border border-slate-300 font-semibold cursor-pointer">Fechar</button>
            </div>
          </div>
        )}

        {contractA4PreviewModal && (
          <div data-testid="contract-a4-preview-modal" className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4" onClick={() => setContractA4PreviewModal(null)}>
            <div className="bg-white rounded-lg border border-slate-300 shadow-md w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden" onClick={(e) => e.stopPropagation()}>
              <div className="px-4 py-3 bg-white border-b border-slate-200 text-slate-900 flex items-center justify-between gap-3">
                <div>
                  <div className="text-xs text-slate-500">
                    Minuta Contratual A4 — {contractTypeLabel(contractA4PreviewModal.modality)}
                  </div>
                  <div className="text-sm font-semibold">
                    Contrato Nº {contractA4PreviewModal.contract.contractNumber} — {contractA4PreviewModal.contract.companyName}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => printOrDownloadContractA4(contractA4PreviewModal.contract, contractA4PreviewModal.modality, getCustomClausesForModality(contractA4PreviewModal.modality))}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#1e3a6e] hover:bg-[#162d56] text-white text-xs font-semibold cursor-pointer"
                  >
                    <Printer className="w-3.5 h-3.5" /> Imprimir PDF
                  </button>
                  <button
                    type="button"
                    onClick={() => setContractA4PreviewModal(null)}
                    className="px-2.5 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
                  >
                    Fechar
                  </button>
                </div>
              </div>
              <iframe
                title={`Minuta A4 Contrato ${contractA4PreviewModal.contract.contractNumber}`}
                srcDoc={contractA4PreviewModal.html}
                className="w-full h-[72vh] bg-white border-0"
              />
            </div>
          </div>
        )}

        {effectiveTab === "CTR_AUXILIARES" ? (
          <div className="space-y-4">
            <div data-testid="contract-minutas-panel" className="bg-white p-4 rounded-md border border-slate-200 shadow-2xs space-y-3">
              <div className="font-semibold text-slate-900 text-sm">Modelos &amp; Minutas de Contrato por Tipo</div>
              <p className="text-xs text-slate-500">Cada tipo de contrato usa a própria minuta ao imprimir em A4.</p>
              <div className="flex flex-wrap gap-2">
                {(["LOCACAO", "SERVICO", "ASSINATURA"] as const).map((k) => (
                  <button key={k} type="button" onClick={() => setContractMinutaPreviewKey(k)} className={`px-3 py-1.5 rounded text-xs font-semibold border cursor-pointer ${contractMinutaPreviewKey === k ? "bg-[#1e3a6e] text-white border-[#1e3a6e]" : "bg-white border-slate-300 text-slate-700"}`}>
                    {k === "LOCACAO" ? "Contrato de Locação de Equipamentos" : k === "SERVICO" ? "Contrato de Prestação de Serviços" : "Termo de Assinatura Recorrente"}
                  </button>
                ))}
              </div>
              <div className="text-xs font-semibold text-slate-700">{CONTRACT_DOCUMENT_TEMPLATES[contractMinutaPreviewKey].title}</div>
              <div className="text-[11px] italic text-slate-500">Fundamento legal: {CONTRACT_DOCUMENT_TEMPLATES[contractMinutaPreviewKey].legalBasis}</div>
              <textarea
                aria-label="Editar minuta"
                value={contractMinutaDrafts[contractMinutaPreviewKey]}
                onChange={(e) => {
                  const next = { ...contractMinutaDrafts, [contractMinutaPreviewKey]: e.target.value };
                  setContractMinutaDrafts(next);
                  if (typeof window !== "undefined") {
                    try { window.localStorage.setItem("stihub_contract_minutas_v1", JSON.stringify(next)); } catch { /* ignore */ }
                  }
                }}
                rows={8}
                className="w-full border border-slate-300 rounded p-2 text-xs font-mono"
              />
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    if (typeof window !== "undefined") {
                      try { window.localStorage.setItem("stihub_contract_minutas_v1", JSON.stringify(contractMinutaDrafts)); } catch { /* ignore */ }
                    }
                    onShowToast(`Minuta de ${CONTRACT_DOCUMENT_TEMPLATES[contractMinutaPreviewKey].title} salva com sucesso!`);
                  }}
                  className="px-3 py-1.5 rounded bg-[#1e3a6e] hover:bg-[#162d56] text-white text-xs font-semibold cursor-pointer"
                >
                  Salvar Modelo de Minuta
                </button>
                <button type="button" onClick={() => {
                  const sample = rentalContracts.find((c) => inferContractModality(c) === contractMinutaPreviewKey) || rentalContracts[0];
                  if (!sample) { onShowToast("Cadastre um contrato para testar a impressão A4."); return; }
                  handleOpenContractA4(sample, contractMinutaPreviewKey);
                }} className="px-3 py-1.5 rounded border border-[#1e3a6e] text-[#1e3a6e] hover:bg-slate-50 text-xs font-semibold cursor-pointer">Testar Imprimir A4</button>
                <button type="button" onClick={() => {
                  const next = { ...contractMinutaDrafts, [contractMinutaPreviewKey]: CONTRACT_DOCUMENT_TEMPLATES[contractMinutaPreviewKey].clauses.join("\n\n") };
                  setContractMinutaDrafts(next);
                  if (typeof window !== "undefined") {
                    try { window.localStorage.setItem("stihub_contract_minutas_v1", JSON.stringify(next)); } catch { /* ignore */ }
                  }
                  onShowToast("Minuta restaurada para o texto jurídico padrão.");
                }} className="px-3 py-1.5 rounded border border-slate-300 text-xs font-semibold cursor-pointer">Restaurar padrão</button>
                <span className="text-[11px] text-slate-500">Periodicidades disponíveis: A cada 1 mês • A cada 3 meses • A cada 6 meses • A cada 12 meses</span>
              </div>
            </div>
            <ContractAuxOptionsManager onShowToast={onShowToast} usageSources={auxUsageSources} />
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
              <div className="bg-white p-4 rounded-md border border-slate-200 shadow-2xs">
                <span className="text-[10px] font-semibold uppercase text-slate-400 block">
                  Total Patrimônio Alocado em Clientes
                </span>
                <strong className="text-lg font-semibold text-slate-900">
                  {formatBRL(totalPatrimonyBrl)}
                </strong>
                <span className="text-[11px] text-slate-800 font-semibold block">
                  Ativo Imobilizado Seta Telecom em Locação
                </span>
              </div>
              <div className="bg-white p-4 rounded-md border border-slate-200 shadow-2xs">
                <span className="text-[10px] font-semibold uppercase text-slate-400 block">
                  Equipamentos &amp; S/N Rastreáveis
                </span>
                <strong className="text-lg font-semibold text-slate-800">
                  {allAllocatedAssets.length} lotes S/N ({totalActiveUnits} un.)
                </strong>
                <span className="text-[11px] text-slate-500 block">
                  {allAllocatedAssets.filter((a) => a.assetStatus === "EM_CLIENTE").length} em cliente •{" "}
                  {allAllocatedAssets.filter((a) => a.assetStatus === "MANUTENCAO_RMA").length} em RMA
                </span>
              </div>
              <div className="bg-white p-4 rounded-md border border-slate-200 shadow-2xs">
                <span className="text-[10px] font-semibold uppercase text-slate-400 block">
                  Cobertura NF-e de Remessa
                </span>
                <strong className="text-lg font-semibold text-slate-800">
                  {totalRemessaContracts} / {rentalContracts.length} contratos
                </strong>
                <span className="text-[11px] text-slate-500 block">
                  CFOP 5.908 (Estadual) &amp; 6.908 (Interestadual)
                </span>
              </div>
              <div className="bg-white p-4 rounded-md border border-slate-200 shadow-2xs">
                <span className="text-[10px] font-semibold uppercase text-slate-400 block">
                  Indexadores de Reajuste Anual
                </span>
                <strong className="text-lg font-semibold text-[#1e3a6e]">
                  IPCA ({ipcaContractsCount}) • IGP-M ({igpmContractsCount})
                </strong>
                <span className="text-[11px] text-slate-500 block">
                  Cláusula de correção monetária 12m
                </span>
              </div>
            </div>

            <div className="bg-white rounded-md border border-slate-200 p-5 space-y-4">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    Parque instalado (S/N)
                  </h3>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={assetSearchQuery}
                      onChange={(e) => setAssetSearchQuery(e.target.value)}
                      placeholder="Buscar por S/N, Patrimônio, Cliente, SKU..."
                      className="pl-8 pr-3 py-1.5 rounded border border-slate-300 text-xs w-64"
                    />
                  </div>
                  {(["TODOS", "EM_CLIENTE", "MANUTENCAO_RMA", "DEVOLVIDO"] as const).map((st) => (
                    <button
                      key={st}
                      type="button"
                      onClick={() => setAssetStatusFilter(st)}
                      className={`px-2.5 py-1.5 rounded text-[11px] font-semibold cursor-pointer ${
                        assetStatusFilter === st
                          ? "bg-[#1e3a6e] text-white"
                          : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                      }`}
                    >
                      {st === "TODOS"
                        ? "Todos S/N"
                        : st === "EM_CLIENTE"
                          ? "Em Cliente"
                          : st === "MANUTENCAO_RMA"
                            ? "Em RMA"
                            : "Devolvidos"}
                    </button>
                  ))}
                </div>
              </div>

              <div className="overflow-x-auto border border-slate-200 rounded">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-900 text-white uppercase text-[10px]">
                    <tr>
                      <th className="py-2.5 px-3">Patrimônio / S/N</th>
                      <th className="py-2.5 px-3">SKU &amp; Equipamento</th>
                      <th className="py-2.5 px-3">NCM / CFOP</th>
                      <th className="py-2.5 px-3">Cliente &amp; Contrato</th>
                      <th className="py-2.5 px-3">Status Físico</th>
                      <th className="py-2.5 px-3 text-right">Patrimônio (R$)</th>
                      <th className="py-2.5 px-3 text-right">Locação Mensal</th>
                      <th className="py-2.5 px-3 text-right">Ações S/N</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {filteredAssets.map((row) => (
                      <tr key={`${row.contract.id}-${row.equipment.id}`} className="hover:bg-slate-50">
                        <td className="py-2.5 px-3">
                          <div className="font-mono font-semibold text-slate-800">
                            {row.equipment.serialNumber}
                          </div>
                          <div className="font-mono text-[10px] text-slate-500">
                            Tag: {row.assetTag}
                          </div>
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="font-semibold text-slate-900">
                            {row.equipment.description}
                          </div>
                          <div className="font-mono text-[10px] text-slate-500">
                            SKU: {row.equipment.skuGestaoClick} • Qtd: {row.equipment.quantity}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[11px]">
                          <div>NCM {row.equipment.ncm}</div>
                          <div className="text-[10px] text-slate-500">
                            CFOP {row.equipment.remessaCfop} (NF {row.contract.remessaNfeNumber})
                          </div>
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="font-semibold text-slate-900">{row.contract.companyName}</div>
                          <div className="font-mono text-[11px] text-[#1e3a6e]">
                            {row.contract.contractNumber} • Reajuste {row.contract.readjustmentIndex}
                          </div>
                        </td>
                        <td className="py-2.5 px-3">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                              row.assetStatus === "EM_CLIENTE"
                                ? "bg-emerald-100 text-emerald-800"
                                : row.assetStatus === "MANUTENCAO_RMA"
                                  ? "bg-amber-100 text-amber-800"
                                  : "bg-slate-200 text-slate-700"
                            }`}
                          >
                            {row.assetStatus === "EM_CLIENTE"
                              ? "EM CLIENTE"
                              : row.assetStatus === "MANUTENCAO_RMA"
                                ? "MANUTENÇÃO / RMA"
                                : "DEVOLVIDO"}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-right font-semibold text-slate-800">
                          {formatBRL(row.equipment.assetValueBrl)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-semibold text-slate-800">
                          {formatBRL(row.equipment.quantity * row.equipment.unitMonthlyRent)}
                        </td>
                        <td className="py-2.5 px-3 text-right space-x-1">
                          <button
                            type="button"
                            onClick={() =>
                              setRmaModal({
                                contract: row.contract,
                                equipmentIdx: row.equipmentIdx,
                                newSerialNumber: row.equipment.serialNumber,
                                newAssetTag: row.assetTag,
                                newStatus: row.assetStatus,
                              })
                            }
                            className="px-2.5 py-1 rounded bg-[#1e3a6e] hover:bg-[#162d56] text-white text-[11px] font-semibold cursor-pointer"
                          >
                            Substituir S/N (RMA)
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingContract(row.contract)}
                            className="px-2.5 py-1 rounded text-[11px] font-semibold cursor-pointer bg-white border border-slate-300 text-slate-700 hover:bg-slate-50"
                          >
                            Contrato
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        ) : (
          <div className="bg-white rounded-md border border-slate-200 shadow-xs">
            <div className="overflow-x-auto overflow-y-visible max-w-full">
              <table className="w-full table-fixed text-left text-xs min-w-[960px]">
                <colgroup>
                  <col className="w-8" />
                  <col className="w-[9%]" />
                  <col className="w-[8%]" />
                  <col className="w-[22%]" />
                  <col className="w-[7%]" />
                  <col className="w-[10%]" />
                  <col className="w-[9%]" />
                  <col className="w-[9%]" />
                  <col className="w-[8%]" />
                  <col className="w-[170px]" />
                </colgroup>
                <thead className="bg-slate-100 text-slate-800 border-b border-slate-200 font-semibold text-[11px]">
                  <tr>
                    <th className="py-2 px-2 w-8">
                      <input
                        type="checkbox"
                        checked={displayedContracts.length > 0 && displayedContracts.every((c) => selectedContractIdsForBatch.includes(c.id))}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setSelectedContractIdsForBatch(displayedContracts.map((c) => c.id));
                          } else {
                            setSelectedContractIdsForBatch([]);
                          }
                        }}
                        className="w-4 h-4 accent-[#1e3a6e] cursor-pointer"
                      />
                    </th>
                    <th className="py-2 px-2">Nº</th>
                    <th className="py-2 px-2">Tipo</th>
                    <th className="py-2 px-2">Cliente</th>
                    <th className="py-2 px-2">Data</th>
                    <th className="py-2 px-2">Vencimento</th>
                    <th className="py-2 px-2">Periodicidade</th>
                    <th className="py-2 px-2">Situação</th>
                    <th className="py-2 px-2 text-right">Valor</th>
                    <th className="py-2 px-2 text-right sticky right-0 bg-slate-100 z-10 shadow-[-4px_0_8px_-6px_rgba(0,0,0,0.15)]">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {displayedContracts.map((ctr) => {
                    const modality = inferContractModality(ctr);
                    const statusMeta = getContractStatusBadgeMeta(ctr.status);
                    const isChecked = selectedContractIdsForBatch.includes(ctr.id);

                    return (
                      <React.Fragment key={ctr.id}>
                      <tr
                        onClick={() => {
                          setEditingContractReadOnly(false);
                          setEditingContractTab('DADOS_GERAIS');
                          setEditingContract(ctr);
                        }}
                        className={`cursor-pointer transition ${
                          isChecked ? 'bg-slate-50 hover:bg-slate-50' : 'hover:bg-slate-50'
                        }`}
                      >
                        <td className="py-2.5 px-3" onClick={(e) => e.stopPropagation()}>
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={(e) => {
                              if (e.target.checked) {
                                setSelectedContractIdsForBatch((prev) => [...prev, ctr.id]);
                              } else {
                                setSelectedContractIdsForBatch((prev) =>
                                  prev.filter((id) => id !== ctr.id)
                                );
                              }
                            }}
                            className="w-4 h-4 accent-[#1e3a6e] cursor-pointer"
                          />
                        </td>
                        <td className="py-2 px-2 font-mono font-semibold text-slate-800">
                          <div className="truncate" title={ctr.gestaoClickCode || ctr.contractNumber}>{ctr.gestaoClickCode || ctr.contractNumber}</div>
                          <span className="inline-block mt-0.5 px-1 py-0.5 rounded bg-slate-50 text-slate-700 border border-slate-200 text-[9px] font-semibold">
                            {ctr.versionLabel || `v${ctr.version || 1}.0`}
                          </span>
                        </td>
                        <td className="py-2 px-2 font-semibold text-slate-700">
                          <span className="truncate block" title={contractTypeLabel(modality)}>{contractTypeLabel(modality)}</span>
                        </td>
                        <td className="py-2 px-2" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            onClick={() => handleOpenErpCustomerByCompany(ctr.companyId, ctr.companyName, ctr.companyCnpj)}
                            className="font-semibold text-slate-800 hover:underline text-left cursor-pointer block max-w-full"
                            title={ctr.companyName}
                          >
                            <span className="truncate block">{ctr.companyName}</span>
                          </button>
                          <div className="font-mono text-[10px] text-slate-500 truncate mt-0.5" title={[ctr.companyCnpj, ctr.remessaNfeNumber ? `NF ${ctr.remessaNfeNumber}` : ''].filter(Boolean).join(' · ')}>
                            {ctr.companyCnpj || '—'}
                            {ctr.remessaNfeNumber ? (
                              <>
                                {' · '}
                                <button
                                  type="button"
                                  onClick={() => handleNavigateToFiscalFromContract(ctr.remessaNfeNumber || ctr.companyName)}
                                  className="text-[#1e3a6e] font-semibold hover:underline cursor-pointer"
                                  title="Ir para Nota Fiscal de Remessa / Fatura no módulo Fiscal"
                                >
                                  NF {ctr.remessaNfeNumber}
                                </button>
                              </>
                            ) : null}
                          </div>
                        </td>
                        <td className="py-2 px-2 text-[11px] text-slate-700 whitespace-nowrap" title={fmtBrDate(ctr.startDate)}>
                          {fmtBrDate(ctr.startDate)}
                        </td>
                        <td className="py-2 px-2 text-[11px] text-slate-700">
                          <div className="truncate whitespace-nowrap" title={fmtBrDate(ctr.nextBillingDate || ctr.nextDueDate)}>{fmtBrDate(ctr.nextBillingDate || ctr.nextDueDate)}</div>
                          {ctr.customDueRuleEnabled && ctr.customDueRuleLabel && (<div className="text-[9px] text-slate-500 truncate" title={ctr.customDueRuleLabel}>{ctr.customDueRuleLabel}</div>)}
                        </td>
                        <td className="py-2 px-2 text-[11px] text-slate-700">
                          <span className="truncate block" title={ctr.periodicityLabel || "A cada 1 mês"}>{ctr.periodicityLabel || "A cada 1 mês"}</span>
                        </td>
                        <td className="py-2 px-2" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            onClick={() => openContractBilling(ctr)}
                            title="Abrir Faturamento do Contrato"
                            className={`px-2 py-0.5 rounded-full text-[10px] font-semibold cursor-pointer max-w-full truncate ${statusMeta.cls}`}
                          >
                            {statusMeta.label}
                          </button>
                        </td>
                        <td className="py-2 px-2 text-right font-semibold text-slate-900 whitespace-nowrap tabular-nums">
                          {(Number(ctr.monthlyValue) || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </td>
                        <td className="py-2 px-2 text-right whitespace-nowrap sticky right-0 bg-white z-[1] shadow-[-4px_0_8px_-6px_rgba(0,0,0,0.12)]" onClick={(e) => e.stopPropagation()}>
                          <div className="inline-flex items-center justify-end gap-1">
                            <button
                              type="button"
                              title="Ver Histórico de Faturamentos e Gerar Nova Fatura deste Contrato"
                              onClick={() =>
                                setExpandedContractHistoryId((prev) => (prev === ctr.id ? null : ctr.id))
                              }
                              className="px-1.5 py-1 rounded border border-slate-300 text-slate-700 bg-white hover:bg-slate-50 text-[10px] font-semibold cursor-pointer"
                            >
                              Faturas ({matchInvoicesForContract(ctr, invoices).length})
                            </button>
                            <button
                              type="button"
                              title="Visualizar o recibo (rascunho) e então finalizar a Fatura de Locação do Mês"
                              onClick={() => setRowBillingPreviewContract(ctr)}
                              className="px-1.5 py-1 rounded bg-[#1e3a6e] hover:bg-[#162d56] text-white text-[10px] font-semibold cursor-pointer"
                            >
                              + Faturar
                            </button>
                            <RowKebabMenu
                              open={contractRowMenuId === ctr.id}
                              onOpenChange={(next) => setContractRowMenuId(next ? ctr.id : null)}
                              width={240}
                              estimatedHeight={360}
                              testId="contract-row-actions-menu"
                              title="Mais ações do contrato"
                              ariaLabel="Mais ações do contrato"
                            >
                              {buildContractRowActions(ctr, modality).map((act) => {
                                const ActIcon = act.icon;
                                return (
                                  <button
                                    key={act.key}
                                    type="button"
                                    role="menuitem"
                                    onClick={() => { setContractRowMenuId(null); if (act.disabled) return; void act.run(); }}
                                    title={act.title}
                                    aria-disabled={Boolean(act.disabled)}
                                    className={`w-full px-3.5 py-2 flex items-center gap-2.5 text-left text-xs font-semibold ${act.disabled ? "text-slate-400 cursor-not-allowed" : "cursor-pointer"} ${act.danger && !act.disabled ? "text-rose-600 hover:bg-rose-50 font-semibold border-t border-slate-100 mt-1 pt-2" : act.danger ? "border-t border-slate-100 mt-1 pt-2" : "text-slate-700 hover:bg-slate-50"}`}
                                  >
                                    <ActIcon className={`w-3.5 h-3.5 shrink-0 ${act.danger ? "text-rose-600" : "text-slate-500"}`} />
                                    <span>{act.label}</span>
                                  </button>
                                );
                              })}
                            </RowKebabMenu>
                          </div>
                        </td>
                      </tr>
                      {expandedContractHistoryId === ctr.id && (
                        <tr onClick={(e) => e.stopPropagation()} className="bg-slate-50/90">
                          <td colSpan={10} className="p-3 space-y-2">
                            <ContractBillingHistoryPanel
                              contract={ctr}
                              invoices={invoices}
                              highlightInvoiceId={highlightedInvoiceId}
                              onGenerateNew={() => handleGenerateContractInvoice(ctr.id)}
                              onGenerateCustom={(opts) => handleGenerateContractInvoice(ctr.id, opts)}
                              onView={(inv) => setSelectedInvoiceForPrint(inv)}
                              onEdit={(inv) => setEditingInvoice(inv)}
                              onEmail={(inv) => openIssuedInvoiceEmail(inv)}
                              onGenerateLink={(inv) => { void handleGenerateInvoiceLink(inv); }}
                              onGoFiscal={(inv) => {
                                setInvoicesSearchQuery(inv.documentNumber);
                                setActiveSection('FISCAL');
                              }}
                              onGoReceivables={() => {
                                setActiveSection('FINANCEIRO');
                                setActiveSubId('FIN_RECEBER');
                              }}
                            />
                            <ContractVersionHistoryPanel
                              contract={ctr}
                              onRestore={(entry) => handleRestoreContractVersion(ctr.id, entry.versionNumber)}
                            />
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    );
  };

  const purchaseOrderEditorFields: GenericFieldSpec[] = [
    { key: "code", label: "Código da Compra (#)" },
    { key: "nfeNumber", label: "Nº da NF-e de Entrada *" },
    { key: "supplierName", label: "Fornecedor / Fabricante *" },
    { key: "supplierCnpj", label: "CNPJ do Fornecedor" },
    {
      key: "cfopEntrada",
      label: "CFOP de Entrada / Enquadramento",
      type: "select",
      options: [
        "1.551 — Compra de bem para o Ativo Imobilizado (Parque de Locação)",
        "2.551 — Compra interestadual de bem para o Ativo Imobilizado",
        "1.102 — Compra para comercialização / revenda de hardware",
        "2.102 — Compra interestadual para comercialização",
        "1.556 — Compra de material para uso ou consumo operacional",
      ],
    },
    { key: "itemsSummary", label: "Equipamentos / Mercadorias Adquiridas" },
    { key: "costCenter", label: "Centro de Custo" },
    { key: "issueDate", label: "Data de Emissão (DD/MM/AAAA)" },
    {
      key: "status",
      label: "Situação Fiscal",
      type: "select",
      options: ["Confirmada", "Escriturada SPED", "Em conferência", "Cancelada"],
    },
    { key: "icmsCreditAmount", label: "Crédito ICMS Destacado (R$)", type: "number" },
    { key: "pisCofinsCreditAmount", label: "Crédito PIS/COFINS (R$)", type: "number" },
    { key: "totalAmount", label: "Valor Total da NF-e (R$) *", type: "number" },
    { key: "nfeAccessKey", label: "Chave de Acesso NF-e (44 dígitos)" },
  ];

  const renderPurchasesTable = (breadcrumbLabel: string, context: "FISCAL" | "ESTOQUE" = "ESTOQUE") => {
    const isFiscalContext = context === "FISCAL";
    const totalComprasVal = purchaseOrders.reduce((s, p) => s + Number(p.totalAmount || 0), 0);
    const totalIcmsCred = purchaseOrders.reduce(
      (s, p) => s + Number(p.icmsCreditAmount ?? Math.round(Number(p.totalAmount || 0) * 0.18 * 100) / 100),
      0
    );
    const totalPisCofinsCred = purchaseOrders.reduce(
      (s, p) => s + Number(p.pisCofinsCreditAmount ?? Math.round(Number(p.totalAmount || 0) * 0.0365 * 100) / 100),
      0
    );

    // Em Estoque > Compras a tela mostra só a lista de notas de compra; o upload de TXT/XML,
    // a descrição de escrituração e os cards fiscais (Ativo Imobilizado, CIAP, PIS/COFINS)
    // ficam apenas em Fiscal > Notas de compras.
    const isEstoqueContext = breadcrumbLabel.startsWith('Estoque');

    return (
      <div className="bg-white rounded-md border border-slate-200 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {isEstoqueContext ? (
            <div>
              <h2 className="text-base font-semibold text-slate-900">Notas de compras</h2>
            </div>
          ) : (
          <div>
            {/* No Fiscal o título já está no cabeçalho; o breadcrumb fica só na barra global */}
            <h2 className="text-sm font-semibold text-slate-900" title={breadcrumbLabel}>
              {isFiscalContext ? `${purchaseOrders.length} notas de compra` : "Notas de compras"}
            </h2>
          </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {/* Fiscal > Notas de compras: o envio de TXT/XML fica aqui (o cabeçalho do Fiscal esconde o dele nesta subtela); em Estoque não aparece */}
            {!isEstoqueContext && (
              <ImportFilePicker
                testId="upload-nfe-importacao-compras"
                onFileSelected={handleGlobalImportFileUpload}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
              >
                Importar XML
              </ImportFilePicker>
            )}
            <button
              type="button"
              onClick={() =>
                openCollectionEditor(
                  "purchaseOrders",
                "Nova Nota Fiscal de Compra / Entrada (NF-e)",
                {
                  id: `po-${Date.now()}`,
                  code: String(38 + purchaseOrders.length),
                  nfeNumber: `000.010.${100 + purchaseOrders.length}`,
                  supplierName: "",
                  supplierCnpj: "",
                  cfopEntrada: "1.551 — Compra de bem para o Ativo Imobilizado (Parque de Locação)",
                  fiscalNature: "",
                  itemsSummary: "",
                  costCenter: "",
                  issueDate: new Date().toLocaleDateString("pt-BR"),
                  status: "Em cotação",
                  icmsCreditAmount: 0,
                  pisCofinsCreditAmount: 0,
                  totalAmount: 0,
                  nfeAccessKey: "",
                },
                purchaseOrderEditorFields
              )
            }
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded bg-[#1e3a6e] hover:bg-accent-hover text-white text-xs font-semibold cursor-pointer"
          >
            <Plus className="w-4 h-4" /> Nova nota de compra
            </button>
          </div>
        </div>

        {/* Totais de crédito (imobilizado / ICMS / PIS-COFINS) só em Fiscal > Notas de compras */}
        {!isEstoqueContext && (
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            <div className="p-3 rounded border border-slate-200 bg-white">
              <span className="text-[11px] text-slate-500 block">Total de compras</span>
              <strong className="text-sm font-semibold text-slate-900">{formatBRL(totalComprasVal)}</strong>
              <span className="text-[11px] text-slate-500 block">{purchaseOrders.length} notas</span>
            </div>
            <div className="p-3 rounded border border-slate-200 bg-white">
              <span className="text-[11px] text-slate-500 block">Ativo imobilizado</span>
              <strong className="text-sm font-semibold text-slate-900">CFOP 1.551 / 2.551</strong>
            </div>
            <div className="p-3 rounded border border-slate-200 bg-white">
              <span className="text-[11px] text-slate-500 block">ICMS nas entradas</span>
              <strong className="text-sm font-semibold text-slate-900">{formatBRL(totalIcmsCred)}</strong>
              <span className="text-[11px] text-slate-500 block">CIAP / crédito de ICMS</span>
            </div>
            <div className="p-3 rounded border border-slate-200 bg-white">
              <span className="text-[11px] text-slate-500 block">PIS/COFINS nas aquisições</span>
              <strong className="text-sm font-semibold text-slate-900">{formatBRL(totalPisCofinsCred)}</strong>
            </div>
          </div>
        )}

        <div className="overflow-x-auto border border-slate-200 rounded">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-500 uppercase text-[10px] border-b">
              <tr>
                <th className="py-2.5 px-3">Compra / NF-e</th>
                <th className="py-2.5 px-3">Fornecedor &amp; CNPJ</th>
                <th className="py-2.5 px-3">CFOP de Entrada &amp; Centro de Custo</th>
                <th className="py-2.5 px-3">Itens / Equipamentos Adquiridos</th>
                <th className="py-2.5 px-3 text-right">ICMS / PIS-COFINS</th>
                <th className="py-2.5 px-3 text-right">Valor Total</th>
                <th className="py-2.5 px-3">Situação</th>
                <th className="py-2.5 px-3 text-right">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {purchaseOrders.map((po) => {
                const icmsVal = po.icmsCreditAmount ?? Math.round(Number(po.totalAmount || 0) * 0.18 * 100) / 100;
                const pisCofinsVal = po.pisCofinsCreditAmount ?? Math.round(Number(po.totalAmount || 0) * 0.0365 * 100) / 100;
                return (
                  <tr key={po.id} className="hover:bg-slate-50">
                    <td className="py-2.5 px-3">
                      <div className="font-mono font-semibold text-[#1e3a6e]">#{po.code}</div>
                      <div className="font-mono text-[11px] text-slate-600">NF-e {po.nfeNumber}</div>
                      <div className="text-[10px] text-slate-400">{po.issueDate}</div>
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="font-semibold text-slate-900">{po.supplierName}</div>
                      <div className="font-mono text-[11px] text-slate-500">CNPJ: {po.supplierCnpj || "68.993.641/0008-02"}</div>
                    </td>
                    <td className="py-2.5 px-3">
                      <span className="inline-block px-2 py-0.5 rounded bg-slate-50 text-slate-800 border border-slate-200 font-mono text-[10px] font-semibold">
                        {po.cfopEntrada || "1.551 — Ativo Imobilizado (Locação)"}
                      </span>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        {po.costCenter || "CC-201 • CAPEX Ativos para Locação"}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 max-w-xs">
                      <div className="font-semibold text-slate-800">
                        {po.itemsSummary || "Equipamentos de Telecomunicações, PABX IP & Terminais Gigabit"}
                      </div>
                      {po.nfeAccessKey && (
                        <div className="font-mono text-[10px] text-slate-400 truncate" title={po.nfeAccessKey}>
                          Chave: {po.nfeAccessKey}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono text-[11px]">
                      <div className="text-slate-800 font-semibold">ICMS: {formatBRL(icmsVal)}</div>
                      <div className="text-slate-500">PIS/COF: {formatBRL(pisCofinsVal)}</div>
                    </td>
                    <td className="py-2.5 px-3 text-right font-semibold text-slate-900">
                      {formatBRL(po.totalAmount)}
                    </td>
                    <td className="py-2.5 px-3">
                      <span className="px-2 py-0.5 rounded bg-slate-50 text-slate-800 text-[10px] font-semibold">
                        {po.status}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-right whitespace-nowrap space-x-1">
                      <button
                        type="button"
                        onClick={async () => {
                          const targetCat = catalog[0];
                          if (targetCat) {
                            const updatedStock = Number(targetCat.stockAvailable || 0) + 5;
                            const catRes = await fetch(`/api/erp/catalog/${encodeURIComponent(targetCat.id)}`, {
                              method: "PATCH",
                              headers: { "Content-Type": "application/json" },
                              body: JSON.stringify({ stockAvailable: updatedStock }),
                            });
                            if (catRes.ok) {
                              const catData = (await catRes.json())?.data;
                              if (catData) recordUpsertedCatalogItem(catData);
                            }
                          }
                          const updatedPo: ErpPurchaseOrder = {
                            ...po,
                            status: "NF-e Recebida no Estoque",
                          };
                          const poRes = await fetch("/api/erp/records/purchaseOrders", {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify(updatedPo),
                          });
                          if (poRes.ok) {
                            const savedPo = (await poRes.json())?.data || updatedPo;
                            recordUpsertedPurchaseOrder(savedPo);
                          }
                          onShowToast(`NF-e ${po.nfeNumber} (#${po.code}) recebida no Almoxarifado! Saldo de estoque atualizado (+5 un).`);
                          await onRefresh();
                        }}
                        className="px-2.5 py-1 rounded text-[11px] font-semibold cursor-pointer bg-white border border-slate-300 text-slate-700 hover:bg-slate-50"
                        title="Confirmar recebimento físico da NF-e e incrementar saldo no catálogo"
                      >
                        Receber no Estoque
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedPurchaseForPrint(po)}
                        className="px-2.5 py-1 rounded bg-slate-900 text-white text-[11px] font-semibold cursor-pointer"
                        title="Visualizar Espelho da NF-e de Entrada"
                      >
                        <Printer className="w-3 h-3 inline mr-1" /> Espelho
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          openCollectionEditor(
                            "purchaseOrders",
                            `Editar Nota de Compra #${po.code} (NF-e ${po.nfeNumber})`,
                            po as unknown as Record<string, unknown>,
                            purchaseOrderEditorFields
                          )
                        }
                        className="px-2.5 py-1 rounded text-[11px] font-semibold cursor-pointer bg-slate-100 text-slate-700"
                      >
                        Editar
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          handleDeleteCollectionRecord("purchaseOrders", po.id, `Nota de Compra #${po.code}`)
                        }
                        className="px-2 py-1 rounded bg-rose-50 text-rose-700 border border-rose-200 text-[11px] font-semibold cursor-pointer"
                      >
                        Excluir
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    );
  };

  const getDocTypeBadge = (docType: ErpFiscalDocumentType) => {
    // Só rótulo curto e pílula neutra; a base legal fica em Fiscal > Opções auxiliares.
    switch (docType) {
      case "FATURA_LOCACAO":
        return {
          label: "Fatura de locação",
          className: "bg-slate-100 text-slate-700 border border-slate-200",
        };
      case "NFSE_SERVICO":
        return {
          label: "NFS-e",
          className: "bg-slate-100 text-slate-700 border border-slate-200",
        };
      case "NFE_REMESSA_LOCACAO":
        return {
          label: "NF-e remessa de locação",
          className: "bg-slate-100 text-slate-700 border border-slate-200",
        };
      case "NFE_VENDA_PRODUTO":
        return {
          label: "NF-e venda",
          className: "bg-slate-100 text-slate-700 border border-slate-200",
        };
      case "NFCE_CONSUMIDOR":
        return {
          label: "NFC-e",
          className: "bg-slate-100 text-slate-700 border border-slate-200",
        };
      case "NFCOM_TELECOM":
        return {
          label: "NFCom",
          className: "bg-slate-100 text-slate-700 border border-slate-200",
        };
      case "NFE_IMPORTACAO":
        return {
          label: "NF-e importação",
          className: "bg-slate-100 text-slate-700 border border-slate-200",
        };
      case "NFE_RETORNO_LOCACAO":
        return {
          label: "NF-e retorno de locação",
          className: "bg-slate-100 text-slate-700 border border-slate-200",
        };
      default:
        return {
          label: "Documento fiscal",
          className: "bg-slate-100 text-slate-900 border border-slate-300",
        };
    }
  };

  /** Configurações > Certificado digital (tela própria do certificado A1). */
  const openErpCertificateScreen = () => {
    setActiveSection('CONFIGURACOES');
    setActiveSubId('CFG_CERTIFICADO');
  };

  const renderInvoicesList = () => {
    // Fiscal > Configurações fiscais (NF-e / NFC-e / NFS-e / autXML / certificado)
    if (activeSubId === "FIS_CONFIGURACOES") {
      return <FiscalSettingsPanel onShowToast={onShowToast} onOpenCertificate={openErpCertificateScreen} />;
    }
    // Fiscal > Notas de produtos: lista "NF-e" + "Adicionar NF-e" no padrão do emissor GestaoClick
    if (activeSubId === "FIS_PRODUTOS") {
      return (
        <ProductNfeWorkspace
          invoices={invoices}
          companies={companies}
          suppliers={suppliers}
          catalog={catalog}
          onRefresh={onRefresh}
          onRowsDeleted={(ids) => afterRecordsDeleted('invoices', ids)}
          onShowToast={onShowToast}
          onOpenCertificate={openErpCertificateScreen}
          onPrintInvoice={(inv) => setSelectedInvoiceForPrint(inv)}
        />
      );
    }
    const effectiveFiscalTab =
      activeSubId === "FIS_PRODUTOS" ||
      activeSubId === "FIS_SERVICOS" ||
      activeSubId === "FIS_CONSUMIDOR" ||
      activeSubId === "FIS_IMPORTACAO" ||
      activeSubId === "FIS_COMPRAS" ||
      activeSubId === "FIS_AUXILIARES"
        ? activeSubId
        : "FIS_TODAS";

    let filteredInvoices = invoices;
    if (effectiveFiscalTab === "FIS_PRODUTOS") {
      filteredInvoices = invoices.filter((i) => {
        if (!["NFE_VENDA_PRODUTO", "NFE_REMESSA_LOCACAO", "NFE_RETORNO_LOCACAO", "NFCOM_TELECOM"].includes(i.documentType)) {
          return false;
        }
        if (produtosSubFilter !== "TODOS" && i.documentType !== produtosSubFilter) {
          return false;
        }
        return true;
      });
    } else if (effectiveFiscalTab === "FIS_SERVICOS") {
      filteredInvoices = invoices.filter((i) => {
        if (!["NFSE_SERVICO", "FATURA_LOCACAO"].includes(i.documentType)) {
          return false;
        }
        if (servicosSubFilter !== "TODOS" && i.documentType !== servicosSubFilter) {
          return false;
        }
        return true;
      });
    } else if (effectiveFiscalTab === "FIS_CONSUMIDOR") {
      filteredInvoices = invoices.filter((i) => i.documentType === "NFCE_CONSUMIDOR");
    }

    if (invoicesStatusFilter !== "TODOS") {
      filteredInvoices = filteredInvoices.filter((i) => i.status === invoicesStatusFilter);
    }
    if (invoicesSearchQuery.trim()) {
      const q = invoicesSearchQuery
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .trim();
      const qDigits = invoicesSearchQuery.replace(/\D+/g, "");
      filteredInvoices = filteredInvoices.filter((i) => {
        const hay = `${i.documentNumber} ${i.companyName} ${i.companyCnpj || ""} ${i.cfop || ""} ${i.documentType}`
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .toLowerCase();
        const digits = `${i.documentNumber} ${i.companyCnpj || ""}`.replace(/\D+/g, "");
        return hay.includes(q) || (qDigits.length >= 2 && digits.includes(qDigits));
      });
    }

    const totalLocacaoGross = invoices
      .filter((i) => i.documentType === "FATURA_LOCACAO")
      .reduce((s, i) => s + i.grossAmount, 0);
    const totalNfseGross = invoices
      .filter((i) => i.documentType === "NFSE_SERVICO")
      .reduce((s, i) => s + i.grossAmount, 0);
    const totalIrrfWithheld = invoices
      .filter((i) => i.documentType === "NFSE_SERVICO")
      .reduce((s, i) => s + (i.taxBreakdown.irrfWithheldAmount || 0), 0);
    const totalCsrfWithheld = invoices
      .filter((i) => i.documentType === "NFSE_SERVICO")
      .reduce((s, i) => s + (i.taxBreakdown.csrfWithheldAmount || 0), 0);

    return (
      <div className="space-y-4">
        {/* CABEÇALHO DO FISCAL: título curto + um único "+ Emitir nota ▾" e "Importar XML" */}
        <div className="bg-white rounded-md border border-slate-200 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Fiscal <span className="text-slate-400 font-normal">/</span> {FISCAL_SUBSCREEN_TITLES[effectiveFiscalTab] || "Todas as notas e faturas"}
              </h2>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {effectiveFiscalTab !== "FIS_COMPRAS" && (
                <ImportFilePicker
                  testId="upload-nfe-importacao-fiscal"
                  onFileSelected={handleGlobalImportFileUpload}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
                >
                  Importar XML
                </ImportFilePicker>
              )}
              <div className="relative">
                <button
                  type="button"
                  aria-haspopup="menu"
                  aria-expanded={fiscalEmitMenuOpen}
                  data-testid="fiscal-emitir-nota"
                  onClick={() => setFiscalEmitMenuOpen((v) => !v)}
                  className="inline-flex items-center gap-1 px-3 py-2 rounded bg-[#1e3a6e] hover:bg-accent-hover text-white text-xs font-semibold cursor-pointer"
                >
                  + Emitir nota <span aria-hidden="true">▾</span>
                </button>
                {fiscalEmitMenuOpen && (
                  <>
                    <button
                      type="button"
                      aria-label="Fechar menu"
                      className="fixed inset-0 z-30 cursor-default"
                      onClick={() => setFiscalEmitMenuOpen(false)}
                    />
                    <div role="menu" className="absolute right-0 z-40 mt-1 w-56 rounded-md border border-slate-200 bg-white py-1 text-xs shadow-sm">
                      {[
                        { label: "NF-e de venda", run: () => openNewInvoiceWithPreset("NFE_VENDA_PRODUTO") },
                        { label: "NF-e de remessa de locação", run: () => openNewInvoiceWithPreset("NFE_REMESSA_LOCACAO") },
                        { label: "NFS-e", run: () => openNewInvoiceWithPreset("NFSE_SERVICO") },
                        { label: "Fatura de locação", run: () => openNewInvoiceWithPreset("FATURA_LOCACAO") },
                        { label: "NFC-e", run: () => openNewInvoiceWithPreset("NFCE_CONSUMIDOR") },
                        { label: "NF-e de importação", run: () => setActiveSubId("FIS_IMPORTACAO") },
                      ].map((item) => (
                        <button
                          key={item.label}
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setFiscalEmitMenuOpen(false);
                            item.run();
                          }}
                          className="block w-full px-3 py-2 text-left text-slate-700 hover:bg-slate-50 hover:text-[#1e3a6e] cursor-pointer"
                        >
                          {item.label}
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* #22: a navegação entre sub-abas do Fiscal fica somente na sidebar (sem abas duplicadas nem contadores) */}
        </div>

        {/* SUB-ABA 1: NOTAS DE PRODUTOS — só o filtro por espécie; emissão pelo "+ Emitir nota ▾" */}
        {effectiveFiscalTab === "FIS_PRODUTOS" && (
          <div className="bg-white rounded-md border border-slate-200 p-3 flex flex-wrap items-center gap-1.5">
            {[
              { id: "TODOS", label: "Todas" },
              { id: "NFE_VENDA_PRODUTO", label: "Venda" },
              { id: "NFE_REMESSA_LOCACAO", label: "Remessa de locação" },
              { id: "NFE_RETORNO_LOCACAO", label: "Retorno de locação" },
              { id: "NFCOM_TELECOM", label: "NFCom" },
            ].map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setProdutosSubFilter(f.id as typeof produtosSubFilter)}
                className={`px-2.5 py-1 rounded text-[11px] font-semibold cursor-pointer ${
                  produtosSubFilter === f.id
                    ? "bg-[#1e3a6e] text-white"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                }`}
              >
                {f.label}
              </button>
            ))}
            <span
              className="ml-auto inline-flex items-center text-slate-400"
              title="Venda: CFOP 5.102/6.102 (ICMS e PIS/COFINS destacados). Remessa de locação: CFOP 5.908/6.908, ICMS CST 041 e PIS/COFINS CST 08. Retorno: CFOP 1.909/2.909. NFCom: modelo 62, CFOP 5.303. Detalhes em Opções auxiliares."
            >
              <HelpCircle className="w-4 h-4" aria-label="Regras fiscais das notas de produtos" />
            </span>
          </div>
        )}

        {/* SUB-ABA 2: NOTAS DE SERVIÇOS & FATURAS DE LOCAÇÃO — totais em cartões brancos + filtro */}
        {effectiveFiscalTab === "FIS_SERVICOS" && (
          <div className="bg-white rounded-md border border-slate-200 p-4 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
              <div className="p-3 rounded border border-slate-200 bg-white">
                <span className="text-[11px] text-slate-500 block">Faturas de locação</span>
                <strong className="text-sm font-semibold text-slate-900">{formatBRL(totalLocacaoGross)}</strong>
              </div>
              <div className="p-3 rounded border border-slate-200 bg-white">
                <span className="text-[11px] text-slate-500 block">NFS-e de serviços</span>
                <strong className="text-sm font-semibold text-slate-900">{formatBRL(totalNfseGross)}</strong>
                <span className="text-[11px] text-slate-500 block">ISS {gestaoClickConfig.defaultIssRatePercent}%</span>
              </div>
              <div className="p-3 rounded border border-slate-200 bg-white">
                <span className="text-[11px] text-slate-500 block">Retenções federais</span>
                <strong className="text-sm font-semibold text-slate-900">
                  {formatBRL(totalIrrfWithheld + totalCsrfWithheld)}
                </strong>
                <span className="text-[11px] text-slate-500 block">
                  IRRF {formatBRL(totalIrrfWithheld)} · CSRF {formatBRL(totalCsrfWithheld)}
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {[
                { id: "TODOS", label: "Todos" },
                { id: "FATURA_LOCACAO", label: "Faturas de locação" },
                { id: "NFSE_SERVICO", label: "NFS-e" },
              ].map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setServicosSubFilter(f.id as typeof servicosSubFilter)}
                  className={`px-2.5 py-1 rounded text-[11px] font-semibold cursor-pointer ${
                    servicosSubFilter === f.id
                      ? "bg-[#1e3a6e] text-white"
                      : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                  }`}
                >
                  {f.label}
                </button>
              ))}
              <span
                className="ml-auto inline-flex items-center text-slate-400"
                title="Locação de bens móveis: sem ISSQN (veto ao item 3.01 da LC 116/2003 e Súmula Vinculante 31 do STF). NFS-e de serviços técnicos (LC 116, item 01.07): retenção de IRRF 1,5% e CSRF 4,65% (PIS 0,65% + COFINS 3% + CSLL 1%). Detalhes em Opções auxiliares."
              >
                <HelpCircle className="w-4 h-4" aria-label="Regras fiscais das notas de serviços" />
              </span>
            </div>
          </div>
        )}

        {/* SUB-ABA 3: NOTAS DO CONSUMIDOR (NFC-e) — emissão pelo "+ Emitir nota ▾"; só a lista abaixo */}

        {/* SUB-ABA: NF-E DE IMPORTAÇÃO (SIMPLES NACIONAL — EMISSOR SEBRAE 4.01 & FIREWALL FISCAL) */}
        {effectiveFiscalTab === "FIS_IMPORTACAO" && (
          <SebraeImportNfeWorkspace
            config={gestaoClickConfig}
            importInvoices={invoices.filter((i) => i.documentType === "NFE_IMPORTACAO")}
            initialUploadedFile={globalUploadedImportFile}
            onInvoiceCreated={async (created) => {
              recordUpsertedInvoice(created);
              await onRefresh();
            }}
            onPrintInvoice={(inv) => setSelectedInvoiceForPrint(inv)}
            onEditInvoice={(inv) => setEditingInvoice(inv)}
            onDeleteInvoice={handleDeleteInvoice}
            onShowToast={onShowToast}
          />
        )}

        {/* SUB-ABA 4: NOTAS DE COMPRAS / ENTRADA */}
        {effectiveFiscalTab === "FIS_COMPRAS" && renderPurchasesTable("Fiscal > Notas de Compras / Entrada", "FISCAL")}

        {/* SUB-ABA 5: OPÇÕES AUXILIARES & PARÂMETROS TRIBUTÁRIOS */}
        {effectiveFiscalTab === "FIS_AUXILIARES" && (
          <div className="bg-white rounded-md border border-slate-200 p-5 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Parâmetros fiscais — {gestaoClickConfig.companyLegalName}
                </h3>
                <p className="text-xs text-slate-500">
                  CNPJ: {gestaoClickConfig.companyCnpj} • IM: {gestaoClickConfig.municipalRegistration} • IE: {gestaoClickConfig.stateRegistration}
                </p>
              </div>
              {canSyncGestaoClick ? (
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={gestaoClickConfig.taxRegime}
                  onChange={(e) => handleChangeTaxRegime(e.target.value as ErpTaxRegime)}
                  className="px-3 py-2 rounded border border-slate-300 text-xs bg-white"
                >
                  <option value="LUCRO_PRESUMIDO">Regime: Lucro Presumido (Padrão Seta Telecom)</option>
                  <option value="LUCRO_REAL">Regime: Lucro Real (Não-Cumulativo)</option>
                  <option value="SIMPLES_NACIONAL">Regime: Simples Nacional</option>
                </select>
                <button
                  type="button"
                  onClick={() =>
                    setGenericModal({
                      title: "Configurar Parâmetros Fiscais & Tributários — Seta Telecom",
                      initialValues: {
                        companyLegalName: gestaoClickConfig.companyLegalName,
                        companyCnpj: gestaoClickConfig.companyCnpj,
                        municipalRegistration: gestaoClickConfig.municipalRegistration,
                        stateRegistration: gestaoClickConfig.stateRegistration,
                        defaultIssRatePercent: gestaoClickConfig.defaultIssRatePercent,
                      },
                      fields: [
                        { key: "companyLegalName", label: "Razão Social" },
                        { key: "companyCnpj", label: "CNPJ Matriz" },
                        { key: "municipalRegistration", label: "Inscrição Municipal (CCM)" },
                        { key: "stateRegistration", label: "Inscrição Estadual (IE)" },
                        { key: "defaultIssRatePercent", label: "Alíquota ISSQN Padrão (%) - Serviços LC 116", type: "number" },
                      ],
                      onSave: async (vals) => {
                        const res = await fetch("/api/erp/gestaoclick/config", {
                          method: "PATCH",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify(vals),
                        });
                        if (!res.ok) {
                          onShowToast(await gcConfigErrorMessage(res)); // Pacote I
                          return;
                        }
                        setGenericModal(null);
                        onShowToast("Parâmetros fiscais e alíquota de ISS atualizados!");
                        await onRefresh();
                      },
                    })
                  }
                  className="px-3 py-2 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
                >
                  Editar Parâmetros Fiscais
                </button>
              </div>
              ) : (
                <span data-testid="regime-somente-leitura" className="px-3 py-2 rounded border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                  Regime: {gestaoClickConfig.taxRegime}
                </span>
              )}
            </div>

            {/* Base legal e tabela CFOP: só aqui em Opções auxiliares, recolhidas */}
            <details className="group border border-slate-200 rounded-md">
              <summary className="cursor-pointer select-none px-4 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                Base legal e tabela de CFOP
              </summary>
              <div className="p-4 pt-2 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
              <div className="p-4 rounded border border-slate-200 bg-white space-y-1">
                <div className="font-semibold text-slate-900 text-xs">
                  1. Locação de Bens Móveis (0% ISS)
                </div>
                <p className="text-slate-700">
                  <strong>Base Legal:</strong> Veto Presidencial ao item 3.01 da LC 116/2003 + Súmula Vinculante nº 31 do STF + Lei 8.846/1994 art. 1º.
                </p>
                <p className="text-slate-600 text-[11px]">
                  • ISSQN: <strong>0,00% (Não Incidência)</strong><br />
                  • Retenção IRRF / CSRF: <strong>0,00% (IN RFB 1.234/12)</strong><br />
                  • PIS (0,65%) + COFINS (3,00%) Cumulativo
                </p>
              </div>

              <div className="p-4 rounded border border-slate-200 bg-white space-y-1">
                <div className="font-semibold text-slate-900 text-xs">
                  2. Serviços Técnicos TI / NOC (NFS-e)
                </div>
                <p className="text-slate-700">
                  <strong>Base Legal:</strong> LC 116/2003 Item 01.07 (Suporte técnico, instalação, configuração e manutenção) e Art. 30/31 da Lei 10.833/2003.
                </p>
                <p className="text-slate-600 text-[11px]">
                  • ISSQN Municipal: <strong>{gestaoClickConfig.defaultIssRatePercent}%</strong><br />
                  • IRRF Retido na Fonte: <strong>1,50%</strong> (dispensa &lt; R$ 10,00)<br />
                  • CSRF Retida na Fonte: <strong>4,65%</strong> (PIS 0,65% + COFINS 3% + CSLL 1% p/ NF &gt; R$ 215,05)
                </p>
              </div>

              <div className="p-4 rounded border border-slate-200 bg-white space-y-1">
                <div className="font-semibold text-slate-900 text-xs">
                  3. Circulação de Equipamentos (NF-e Mod. 55)
                </div>
                <p className="text-slate-700">
                  <strong>Base Legal:</strong> Art. 7º, IX do RICMS/SP (Remessa de Locação) e Tributação Comercial de Revenda.
                </p>
                <p className="text-slate-600 text-[11px]">
                  • Remessa Locação: <strong>CFOP 5.908 / 6.908</strong> (CST ICMS 041 / PIS-COFINS 08 — R$ 0 impostos)<br />
                  • Venda Equipamento: <strong>CFOP 5.102 / 6.102</strong> (ICMS 18% SP, IRPJ 1,20%, CSLL 1,08%)
                </p>
              </div>
            </div>

            <div className="border border-slate-200 rounded overflow-hidden">
              <div className="bg-slate-50 text-slate-700 border-b border-slate-200 px-4 py-2.5 text-xs font-semibold">
                CFOPs e naturezas de operação
              </div>
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-500 uppercase text-[10px] border-b">
                  <tr>
                    <th className="py-2 px-3">CFOP</th>
                    <th className="py-2 px-3">Espécie</th>
                    <th className="py-2 px-3">Natureza da Operação</th>
                    <th className="py-2 px-3">CST ICMS / ISS</th>
                    <th className="py-2 px-3">CST PIS/COFINS</th>
                    <th className="py-2 px-3">Impacto Financeiro</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  <tr>
                    <td className="py-2 px-3 font-mono font-semibold text-slate-800">5.908 / 6.908</td>
                    <td className="py-2 px-3 font-semibold">NF-e Mod. 55</td>
                    <td className="py-2 px-3">Remessa de bem por conta de contrato de locação</td>
                    <td className="py-2 px-3">CST 041 (Não tributada)</td>
                    <td className="py-2 px-3">CST 08 (Sem incidência)</td>
                    <td className="py-2 px-3 text-slate-600">Transporte Patrimonial (Sem cobrança)</td>
                  </tr>
                  <tr>
                    <td className="py-2 px-3 font-mono font-semibold text-slate-800">N/A (SV 31 STF)</td>
                    <td className="py-2 px-3 font-semibold">Fatura Locação</td>
                    <td className="py-2 px-3">Locação de bens móveis (Dispensa NFS-e — LC 116/03)</td>
                    <td className="py-2 px-3">0% ISSQN (SV 31 STF)</td>
                    <td className="py-2 px-3">CST 01 (0,65% / 3,00%)</td>
                    <td className="py-2 px-3 text-slate-700">Gera contas a receber (valor líquido)</td>
                  </tr>
                  <tr>
                    <td className="py-2 px-3 font-mono font-semibold text-slate-800">5.933 / 6.933</td>
                    <td className="py-2 px-3 font-semibold">NFS-e Nacional</td>
                    <td className="py-2 px-3">Prestação de serviço técnico TI/Telecom (LC 116 Item 01.07)</td>
                    <td className="py-2 px-3">ISS {gestaoClickConfig.defaultIssRatePercent}%</td>
                    <td className="py-2 px-3">Ret. IRRF 1,5% + CSRF 4,65%</td>
                    <td className="py-2 px-3 text-slate-700">Gera Recebível Líquido (Bruto - 6,15%)</td>
                  </tr>
                  <tr>
                    <td className="py-2 px-3 font-mono font-semibold text-slate-800">5.102 / 6.102</td>
                    <td className="py-2 px-3 font-semibold">NF-e / NFC-e</td>
                    <td className="py-2 px-3">Venda de mercadoria/equipamento adquirido de terceiros</td>
                    <td className="py-2 px-3">CST 000 (ICMS 18% / 12%)</td>
                    <td className="py-2 px-3">CST 01 (0,65% / 3,00%)</td>
                    <td className="py-2 px-3 text-slate-700">Gera Contas a Receber Venda</td>
                  </tr>
                  <tr>
                    <td className="py-2 px-3 font-mono font-semibold text-slate-800">1.551 / 2.551</td>
                    <td className="py-2 px-3 font-semibold">NF-e Entrada</td>
                    <td className="py-2 px-3">Compra de bem para o Ativo Imobilizado (Parque de Locação)</td>
                    <td className="py-2 px-3">Crédito CIAP / ICMS</td>
                    <td className="py-2 px-3">CST 50 / 70 Entrada</td>
                    <td className="py-2 px-3 text-slate-700">CAPEX Contas a Pagar Fornecedor</td>
                  </tr>
                  <tr>
                    <td className="py-2 px-3 font-mono font-semibold text-slate-800">1.102 / 2.102</td>
                    <td className="py-2 px-3 font-semibold">NF-e Entrada</td>
                    <td className="py-2 px-3">Compra de mercadoria para comercialização / revenda</td>
                    <td className="py-2 px-3">Crédito ICMS 18%</td>
                    <td className="py-2 px-3">CST 50 / 70 Entrada</td>
                    <td className="py-2 px-3 text-slate-700">Estoque Comercialização</td>
                  </tr>
                </tbody>
              </table>
            </div>
              </div>
            </details>
          </div>
        )}

        {/* BARRA DE BUSCA E FILTRO DE STATUS FISCAL */}
        {effectiveFiscalTab !== "FIS_COMPRAS" && effectiveFiscalTab !== "FIS_AUXILIARES" && (
          <div className="bg-white rounded-md border border-slate-200 p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-slate-600">
              {filteredInvoices.length} de {invoices.length} documentos
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={invoicesSearchQuery}
                onChange={(e) => setInvoicesSearchQuery(e.target.value)}
                placeholder="Buscar por Nº NF, cliente, CNPJ ou CFOP..."
                className="px-3 py-1.5 rounded border border-slate-300 bg-white text-xs w-64"
              />
              <ListRefreshButton
                listing="invoices"
                loading={refreshingListing === 'invoices'}
                ariaLabel="Atualizar listagem de notas fiscais"
                onClick={() => void refreshErpListing('invoices')}
              />
              <select
                aria-label="Filtrar Notas Fiscais por Status"
                value={invoicesStatusFilter}
                onChange={(e) => setInvoicesStatusFilter(e.target.value)}
                className="px-2.5 py-1.5 rounded border border-slate-300 bg-white text-xs text-slate-700"
              >
                <option value="TODOS">Status: Todos ({invoices.length})</option>
                <option value="EMITIDA">Emitidas / Em Aberto ({invoices.filter((i) => i.status === "EMITIDA").length})</option>
                <option value="PAGA">Pagas / Liquidadas ({invoices.filter((i) => i.status === "PAGA").length})</option>
                <option value="VENCIDA">Vencidas ({invoices.filter((i) => i.status === "VENCIDA").length})</option>
                <option value="ENTRADA_REGISTRADA">Notas de entrada registradas ({invoices.filter((i) => i.status === "ENTRADA_REGISTRADA").length})</option>
              </select>
              {(invoicesSearchQuery.trim() !== "" || invoicesStatusFilter !== "TODOS" || effectiveFiscalTab !== "FIS_TODAS") && (
                <button
                  type="button"
                  onClick={() => {
                    setInvoicesSearchQuery("");
                    setInvoicesStatusFilter("TODOS");
                    setActiveSubId("FIS_TODAS");
                  }}
                  className="px-1.5 py-1.5 text-xs text-slate-500 hover:text-slate-700 hover:underline cursor-pointer"
                >
                  Limpar filtros
                </button>
              )}
            </div>
          </div>
        )}

        {/* LISTA DE DOCUMENTOS FISCAIS (PARA FIS_PRODUTOS, FIS_SERVICOS, FIS_CONSUMIDOR, FIS_TODAS) */}
        {effectiveFiscalTab !== "FIS_COMPRAS" &&
          effectiveFiscalTab !== "FIS_IMPORTACAO" &&
          effectiveFiscalTab !== "FIS_AUXILIARES" &&
          filteredInvoices.map((inv) => {
            const tb = inv.taxBreakdown;
            const isPaid = inv.status === "PAGA";
            const badge = getDocTypeBadge(inv.documentType);
            return (
              <div
                key={inv.id}
                className="bg-white rounded-md border border-slate-200 p-4 space-y-3"
              >
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-slate-900 font-mono">
                        {inv.documentNumber}
                      </span>
                      <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${badge.className}`}>
                        {badge.label}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                          isPaid
                            ? "bg-emerald-100 text-emerald-800"
                            : inv.status === "ENTRADA_REGISTRADA"
                              ? "bg-slate-200 text-slate-800"
                              : "bg-amber-100 text-amber-800"
                        }`}
                      >
                        {inv.status === "ENTRADA_REGISTRADA" ? "ENTRADA REGISTRADA" : inv.status}
                      </span>
                    </div>
                    <h3 className="text-sm font-semibold text-slate-900 flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleOpenErpCustomerByCompany(inv.companyId, inv.companyName, inv.companyCnpj)}
                        className="text-[#1e3a6e] hover:underline cursor-pointer text-left"
                        title="Abrir cadastro do cliente"
                      >
                        {inv.companyName}
                      </button>
                      <span>—</span>
                      <span className="font-mono text-xs font-normal text-slate-500">CNPJ {inv.companyCnpj}</span>
                    </h3>
                    <div className="text-xs text-slate-500 flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span>Competência: <strong>{inv.competenceMonth}</strong></span>
                      <span>Emissão: <strong>{inv.issueDate}</strong></span>
                      <span>Vencimento: <strong>{inv.dueDate}</strong></span>
                      {inv.cfop && <span>CFOP: <strong className="font-mono text-slate-700">{inv.cfop}</strong></span>}
                      {(() => {
                        const linkedCtr = rentalContracts.find(
                          (c) =>
                            (inv.rentalContractId && c.id === inv.rentalContractId) ||
                            (inv.companyCnpj && c.companyCnpj && c.companyCnpj.replace(/\D+/g, "") === inv.companyCnpj.replace(/\D+/g, "")) ||
                            c.companyName.toLowerCase() === inv.companyName.toLowerCase()
                        );
                        return linkedCtr ? (
                          <button
                            type="button"
                            onClick={() => handleNavigateToContractFromDoc(linkedCtr.id, linkedCtr.companyName)}
                            className="inline-flex items-center gap-1 text-[#1e3a6e] hover:underline font-mono text-[11px] font-semibold cursor-pointer"
                            title="Abrir Contrato vinculado (Navegação Cruzada)"
                          >
                            Contrato {linkedCtr.contractNumber} &rarr;
                          </button>
                        ) : null;
                      })()}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="text-right px-2 py-1">
                      <span className="text-[10px] text-slate-500 block">
                        Bruto: <strong>{formatBRL(inv.grossAmount)}</strong> | ISS: {tb.issRatePercent}% | ICMS: {tb.icmsRatePercent}%
                      </span>
                      {tb.totalWithheld > 0 && (
                        <span className="text-[10px] text-slate-800 font-semibold block">
                          Retenções: IRRF {formatBRL(tb.irrfWithheldAmount)} + CSRF {formatBRL(tb.csrfWithheldAmount)}
                        </span>
                      )}
                      <strong className="text-sm font-semibold text-slate-900">
                        Líquido: {formatBRL(inv.netAmount)}
                      </strong>
                    </div>
                    {!isIssuedInvoiceStatus(inv.status) && (
                    <button
                      type="button"
                      onClick={() => setEditingInvoice(inv)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
                    >
                      <Edit3 className="w-3.5 h-3.5" /> Editar
                    </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setSelectedInvoiceForPrint(inv)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
                    >
                      Visualizar
                    </button>
                    <button
                      type="button"
                      onClick={() => openIssuedInvoiceEmail(inv)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
                    >
                      <Mail className="w-3.5 h-3.5" /> Enviar
                    </button>
                    {isIssuedInvoiceStatus(inv.status) && (
                    <button
                      type="button"
                      onClick={() => { void handleGenerateInvoiceLink(inv); }}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
                    >
                      Gerar link
                    </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleDeleteInvoice(inv)}
                      title="Excluir Documento Fiscal"
                      className="p-1.5 rounded border border-slate-300 bg-white hover:bg-rose-50 text-slate-500 hover:text-rose-700 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedInvoiceForPrint(inv)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
                    >
                      <Printer className="w-3.5 h-3.5" /> Imprimir
                    </button>
                    {!isPaid && inv.status !== "ENTRADA_REGISTRADA" && inv.documentType !== "NFE_REMESSA_LOCACAO" && inv.documentType !== "NFE_RETORNO_LOCACAO" && (
                      <button
                        type="button"
                        onClick={() => handleMarkInvoicePaid(inv.id)}
                        className="px-2.5 py-1.5 rounded bg-[#1e3a6e] hover:bg-accent-hover text-white text-xs font-semibold cursor-pointer"
                      >
                        Confirmar recebimento
                      </button>
                    )}
                  </div>
                </div>

                {/* RESUMO DE ENQUADRAMENTO E ITENS DO DOCUMENTO FISCAL */}
                <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
                  <div className="truncate max-w-3xl">
                    <strong>Item Principal:</strong>{' '}
                    {inv.documentType === 'FATURA_LOCACAO'
                      ? (receiptInvoiceReferenceLabel(inv.contractNumber, inv.itemsDescription[0]?.description) || receiptItemDescription(inv.itemsDescription[0]?.description) || '—')
                      : (inv.itemsDescription[0]?.description || '—')}
                    {inv.itemsDescription.length > 1 && ` (+${inv.itemsDescription.length - 1} itens)`}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 font-mono text-[10px]">
                    {inv.cstIcms && (
                      <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700">
                        CST ICMS: {inv.cstIcms}
                      </span>
                    )}
                    <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700">
                      PIS/COFINS: {formatBRL(tb.pisAmount + tb.cofinsAmount)}
                    </span>
                  </div>
                </div>
              </div>
            );
          })}
      </div>
    );
  };

  return (
    <div className="rounded-lg overflow-hidden border border-slate-200 bg-[#f3f5f8]">
      {/* BARRA DE CONTEXTO ULTRACOMPACTA E BREADCRUMB VIVO DO ERP (SEM DUPLICAÇÃO DE TOPO) */}
      <div className="bg-white border-b border-slate-200 px-3 sm:px-4 py-1.5 flex flex-wrap items-center justify-between gap-2 select-none">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setErpMobileDrawerOpen(true)}
            className={`md:hidden inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-[#1e3a6e] hover:bg-[#162d57] text-white text-xs font-semibold cursor-pointer ${hideSidebar ? 'hidden' : ''}`}
            title="Abrir Menu ERP Mobile"
          >
            <Menu className="w-4 h-4" />
            <span>Menu ERP</span>
          </button>
          <button
            type="button"
            onClick={() => setSidebarCollapsed((v) => !v)}
            className={`hidden md:inline-flex p-1.5 rounded border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 cursor-pointer ${hideSidebar ? 'hidden' : ''}`}
            title="Recolher/Expandir menu lateral"
          >
            <Menu className="w-4 h-4" />
          </button>
          <div className="flex items-center gap-1.5 text-xs">
            <button
              type="button"
              onClick={() => {
                setActiveSection('INICIO');
                setActiveSubId('INICIO');
              }}
              className="font-semibold text-[#1e3a6e] hover:underline cursor-pointer"
            >
              ERP
            </button>
            <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
            <span className="font-semibold text-slate-800">
              {GESTAO_CLICK_MENU_TREE.find((g) => g.id === activeSection)?.label || activeSection}
            </span>
            {(() => {
              const activeGrp = GESTAO_CLICK_MENU_TREE.find((g) => g.id === activeSection);
              const subObj = activeGrp?.subItems?.find((s) => s.id === activeSubId);
              return subObj ? (
                <>
                  <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                  <span className="font-semibold text-[#1e3a6e]">{subObj.label}</span>
                </>
              ) : null;
            })()}
          </div>
        </div>

      </div>

      {/* BARRA RÁPIDA MOBILE DO ERP (PERMITE ABRIR QUALQUER MÓDULO E SUBMÓDULO COM 1 TOQUE NO CELULAR) */}
      <div className={`md:hidden bg-white border-b border-slate-200 px-3 py-2 space-y-1.5 ${hideSidebar ? 'hidden' : ''}`}>
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          {visibleMenuTree.map((grp) => {
            const isAct = activeSection === grp.id;
            return (
              <button
                key={grp.id}
                type="button"
                onClick={() => {
                  setActiveSection(grp.id);
                  const firstSub = grp.subItems?.[0]?.id || grp.id;
                  setActiveSubId(firstSub);
                  if (firstSub === 'CAD_CLIENTES') setCadastrosSubTab('CLIENTES');
                }}
                className={`shrink-0 px-2.5 py-1.5 rounded text-[11px] font-semibold transition cursor-pointer ${
                  isAct
                    ? 'bg-[#1e3a6e] text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {grp.label}
              </button>
            );
          })}
        </div>
        {(() => {
          const activeGrp = visibleMenuTree.find((g) => g.id === activeSection);
          if (!activeGrp?.subItems || activeGrp.subItems.length === 0) return null;
          return (
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pt-1 border-t border-slate-100">
              {activeGrp.subItems.map((sub) => {
                const isSubAct = activeSubId === sub.id;
                return (
                  <button
                    key={sub.id}
                    type="button"
                    onClick={() => {
                      setActiveSubId(sub.id);
                      if (sub.id === 'CAD_CLIENTES') setCadastrosSubTab('CLIENTES');
                      if (sub.id === 'CAD_FORNECEDORES') setCadastrosSubTab('FORNECEDORES');
                      if (sub.id === 'CAD_FUNCIONARIOS') setCadastrosSubTab('FUNCIONARIOS');
                      if (sub.id === 'CAD_TRANSPORTADORAS') setCadastrosSubTab('TRANSPORTADORAS');
                      if (sub.id === 'CAD_AUXILIARES') setCadastrosSubTab('AUXILIARES');
                      if (sub.id === 'OS_PAINEL') setOsViewMode('PAINEL');
                      if (sub.id === 'OS_GERENCIAR') setOsViewMode('LISTA');
                      if (sub.id === 'CTR_TODOS') {
                        setContractsSubFilter('TODOS');
                      } else if (
                        sub.id === 'CTR_LOCACOES' ||
                        sub.id === 'CTR_SERVICOS' ||
                        sub.id === 'CTR_ASSINATURAS' ||
                        sub.id === 'CTR_AUXILIARES'
                      ) {
                        setContractsSubFilter(sub.id);
                      }
                    }}
                    className={`shrink-0 px-2.5 py-1 rounded text-[11px] font-semibold transition cursor-pointer border ${
                      isSubAct
                        ? 'bg-white text-[#1e3a6e] border-[#1e3a6e]'
                        : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {sub.label}
                  </button>
                );
              })}
            </div>
          );
        })()}
      </div>

      {/* BODY: SIDEBAR ESQUERDA FIXA + ÁREA PRINCIPAL */}
      <div className="flex flex-col md:flex-row min-h-[780px]">
        {!hideSidebar && !sidebarCollapsed && (
          <GestaoClickSidebar
            menuTree={visibleMenuTree}
            activeSection={activeSection}
            activeSubId={activeSubId}
            onToggleCollapse={() => setSidebarCollapsed((v) => !v)}
            mobileDrawerOpen={erpMobileDrawerOpen}
            onCloseMobileDrawer={() => setErpMobileDrawerOpen(false)}
            onSelect={(sec, subId) => {
              setActiveSection(sec);
              if (subId) {
                setActiveSubId(subId);
                if (subId === 'CAD_CLIENTES') setCadastrosSubTab('CLIENTES');
                if (subId === 'CAD_FORNECEDORES') setCadastrosSubTab('FORNECEDORES');
                if (subId === 'CAD_FUNCIONARIOS') setCadastrosSubTab('FUNCIONARIOS');
                if (subId === 'CAD_TRANSPORTADORAS') setCadastrosSubTab('TRANSPORTADORAS');
                if (subId === 'CAD_AUXILIARES') setCadastrosSubTab('AUXILIARES');
                if (subId === 'OS_PAINEL') setOsViewMode('PAINEL');
                if (subId === 'OS_GERENCIAR') setOsViewMode('LISTA');
                if (subId === 'CTR_TODOS') {
                  setContractsSubFilter('TODOS');
                } else if (subId === 'CTR_LOCACOES' || subId === 'CTR_SERVICOS' || subId === 'CTR_ASSINATURAS' || subId === 'CTR_AUXILIARES') {
                  setContractsSubFilter(subId);
                }
              }
            }}
            onNewProposal={() => {
              setActiveSection('ORCAMENTOS');
              setActiveSubId('ORC_PRODUTOS');
              openFullNewProposalModal('PRODUTOS');
            }}
            companyCnpj={gestaoClickConfig.companyCnpj}
            taxRegime={gestaoClickConfig.taxRegime}
          />
        )}

        {/* CONTEÚDO PRINCIPAL */}
        <div className="flex-1 p-4 sm:p-6 space-y-5 overflow-x-hidden">

          {/* BANNER DE PROPOSTA RECÉM-CRIADA (visualização interna + link assinado p/ o cliente) */}
          {proposalCompanyChoice && (
        <CompanySuggestionModal
          mode={proposalCompanyChoice.mode}
          title={`Empresa do CRM para o negócio do orçamento ${proposalCompanyChoice.code}`}
          current={proposalCompanyChoice.current}
          suggestions={proposalCompanyChoice.suggestions}
          busy={proposalCompanyChoice.busy}
          error={proposalCompanyChoice.error}
          canMerge={proposalCompanyChoice.canMerge}
          canCreate={proposalCompanyChoice.canCreate}
          allowMergeSelected
          onChoose={(choice) => void submitProposalCompanyChoice(choice)}
          onClose={() => {
            const pending = proposalCompanyChoice;
            setProposalCompanyChoice(null);
            if (pending && pending.mode === 'LINK') pendingCompanyNotice(pending.code);
          }}
        />
      )}
      {createdProposalBanner && (
            <div
              role="status"
              className="font-semibold bg-white text-slate-700 rounded-md px-3 py-2 border border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs"
            >
              <span className="min-w-0 truncate">
                Orçamento <strong className="font-semibold text-slate-900">{showCode(createdProposalBanner.proposal)}</strong> salvo
                {' — '}
                {createdProposalBanner.proposal.companyName}. O link para o cliente está pronto.
              </span>
              {createdProposalBanner.crmDealWarning ? (
                <span className="basis-full font-semibold text-slate-700" data-testid="banner-crm-deal-warning">
                  {createdProposalBanner.crmDealWarning}
                </span>
              ) : null}
              <div className="flex flex-wrap items-center gap-3 shrink-0">
                <button
                  type="button"
                  onClick={async () => {
                    const r = await copySignedProposalLink(createdProposalBanner.proposal.id);
                    onShowToast(r.ok ? 'Link assinado para o cliente copiado para a área de transferência!' : r.error);
                  }}
                  className="inline-flex items-center gap-1 text-[#1e3a6e] font-semibold hover:underline cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" /> Copiar link para o cliente
                </button>
                <button
                  type="button"
                  data-testid="banner-copy-internal-link"
                  onClick={async () => {
                    const url = await copyInternalProposalLink(createdProposalBanner.proposal.id);
                    onShowToast(`Versão contrato copiada: ${url}`);
                  }}
                  className="inline-flex items-center gap-1 text-[#1e3a6e] font-semibold hover:underline cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" /> Copiar Versão contrato
                </button>
                <a href={createdProposalBanner.publicUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[#1e3a6e] hover:underline">
                  <ExternalLink className="w-3.5 h-3.5" /> Abrir
                </a>
                <a href={createdProposalBanner.printUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[#1e3a6e] hover:underline">
                  <Printer className="w-3.5 h-3.5" /> Imprimir
                </a>
                {createdProposalBanner.crmDeal && createdProposalBanner.proposal.dealId && (
                  <button
                    type="button"
                    data-testid="banner-send-proposal-crm-email"
                    onClick={() =>
                      setEmailModalPayload(
                        buildProposalCrmEmailPayload({
                          proposal: createdProposalBanner.proposal,
                          deal: createdProposalBanner.crmDeal,
                        })
                      )
                    }
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-accent hover:bg-accent-hover text-white font-semibold cursor-pointer"
                  >
                    <Mail className="w-3.5 h-3.5" /> Enviar por e-mail pelo CRM
                  </button>
                )}
                <button type="button" onClick={() => setCreatedProposalBanner(null)} aria-label="Fechar aviso" className="text-slate-400 hover:text-slate-700 cursor-pointer">
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          {activeSection === 'INICIO' && (
            <GestaoClickDashboard
              userName={activeUser?.name}
              live={liveDashboard}
              liveLoading={liveDashboardLoading}
              liveError={liveDashboardError}
              onReloadLive={() => setLiveDashboardNonce((n) => n + 1)}
              bankAccounts={bankAccounts}
              hideBalances={hideBalances}
              onToggleHide={() => setHideBalances((v) => !v)}
              onOpenSection={(sec, subId) => {
                setActiveSection(sec as GestaoClickMenuSection);
                if (subId) {
                  setActiveSubId(subId);
                  if (subId === 'CAD_CLIENTES') setCadastrosSubTab('CLIENTES');
                  if (subId === 'CAD_FORNECEDORES') setCadastrosSubTab('FORNECEDORES');
                  if (subId === 'CAD_FUNCIONARIOS') setCadastrosSubTab('FUNCIONARIOS');
                }
              }}
              onNewProposal={() => {
                setActiveSection('ORCAMENTOS');
                openFullNewProposalModal('LOCACAO');
              }}
              onSync={canSyncGestaoClick ? handleSyncGestaoClick : undefined}
              syncing={syncingGc}
              config={gestaoClickConfig}
              serviceOrdersUpcoming={serviceOrders}
            />
          )}

          {activeSection === 'ORCAMENTOS' && (activeSubId === 'ORC_LPU' ? <LpuPanel /> : renderProposalsList())}
          {activeSection === 'CONTRATOS' && renderContractsList()}
          {activeSection === 'FISCAL' && renderInvoicesList()}

          {activeSection === 'CADASTROS' && (
            <div className="bg-white rounded-md border border-slate-200 p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">
                    {cadastrosSubTab === 'CLIENTES'
                      ? 'Clientes'
                      : cadastrosSubTab === 'FORNECEDORES'
                        ? 'Fornecedores'
                        : cadastrosSubTab === 'FUNCIONARIOS'
                          ? 'Funcionários'
                          : cadastrosSubTab === 'TRANSPORTADORAS'
                            ? 'Transportadoras'
                            : 'Opções auxiliares'}
                  </h2>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {cadastrosSubTab !== 'AUXILIARES' && (
                    <ListRefreshButton
                      listing={cadastrosSubTab === 'CLIENTES' ? 'companies' : cadastrosSubTab === 'FUNCIONARIOS' ? 'employees' : 'suppliers'}
                      loading={
                        refreshingListing ===
                        (cadastrosSubTab === 'CLIENTES' ? 'companies' : cadastrosSubTab === 'FUNCIONARIOS' ? 'employees' : 'suppliers')
                      }
                      ariaLabel={
                        cadastrosSubTab === 'CLIENTES'
                          ? 'Atualizar listagem de clientes'
                          : cadastrosSubTab === 'FORNECEDORES'
                            ? 'Atualizar listagem de fornecedores'
                            : cadastrosSubTab === 'FUNCIONARIOS'
                              ? 'Atualizar listagem de funcionários'
                              : 'Atualizar listagem de transportadoras'
                      }
                      onClick={() =>
                        void refreshErpListing(
                          cadastrosSubTab === 'CLIENTES'
                            ? 'companies'
                            : cadastrosSubTab === 'FUNCIONARIOS'
                              ? 'employees'
                              : 'suppliers'
                        )
                      }
                    />
                  )}
                  {cadastrosSubTab === 'CLIENTES' && (() => {
                    const selComp = companies.find((c) => c.id === selectedCadastroId) || null;
                    return selComp ? (
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          title={`Consultar / Visualizar Cadastro (${selComp.name})`}
                          aria-label="Consultar Cadastro Selecionado"
                          onClick={() =>
                            setEditingCustomerModal({ company: selComp, isNew: false, readOnly: true })
                          }
                          className="inline-flex items-center justify-center p-2 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-900 border border-slate-300 shadow-2xs cursor-pointer"
                        >
                          <Search className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          title={`Editar Cadastro (${selComp.name})`}
                          aria-label="Editar Cadastro Selecionado"
                          onClick={() =>
                            setEditingCustomerModal({ company: selComp, isNew: false, readOnly: false })
                          }
                          className="inline-flex items-center justify-center p-2 rounded-md hover:bg-[#1e3a6e] cursor-pointer bg-white border border-slate-300 text-slate-700 hover:bg-slate-50"
                        >
                          <Pencil className="w-3.5 h-3.5 text-white" />
                        </button>
                      </div>
                    ) : null;
                  })()}
                  {cadastrosSubTab === 'CLIENTES' && (
                    <button
                      type="button"
                      onClick={() =>
                        setEditingCustomerModal({
                          company: null,
                          isNew: true,
                        })
                      }
                      className="px-3.5 py-1.5 rounded bg-[#1e3a6e] hover:bg-accent-hover text-white text-xs font-semibold cursor-pointer"
                    >
                      + Adicionar
                    </button>
                  )}
                  {cadastrosSubTab === 'FORNECEDORES' && (
                    <button
                      type="button"
                      onClick={() =>
                        openCollectionEditor(
                          'suppliers',
                          'Novo Fornecedor / Transportadora',
                          { id: `sup-${Date.now()}`, name: '', cnpj: '', phone: '', email: '', active: true },
                          [
                            { key: 'name', label: 'Nome / Razão Social *' },
                            { key: 'cnpj', label: 'CNPJ' },
                            { key: 'phone', label: 'Telefone' },
                            { key: 'email', label: 'E-mail' },
                          ]
                        )
                      }
                      className="px-3.5 py-1.5 rounded bg-[#1e3a6e] hover:bg-accent-hover text-white text-xs font-semibold cursor-pointer"
                    >
                      + Adicionar
                    </button>
                  )}
                  {cadastrosSubTab === 'FUNCIONARIOS' && (
                    <button
                      type="button"
                      onClick={() =>
                        openCollectionEditor(
                          'employees',
                          'Novo Funcionário / Colaborador',
                          { id: `emp-${Date.now()}`, name: '', role: '', email: '', phone: '', active: true },
                          [
                            { key: 'name', label: 'Nome Completo *' },
                            { key: 'role', label: 'Cargo / Função' },
                            { key: 'email', label: 'E-mail' },
                            { key: 'phone', label: 'Telefone' },
                          ]
                        )
                      }
                      className="px-3.5 py-1.5 rounded bg-[#1e3a6e] hover:bg-accent-hover text-white text-xs font-semibold cursor-pointer"
                    >
                      + Adicionar
                    </button>
                  )}
                  {cadastrosSubTab === 'TRANSPORTADORAS' && (
                    <button
                      type="button"
                      onClick={() =>
                        openCollectionEditor(
                          'suppliers',
                          'Nova Transportadora',
                          { id: `trp-${Date.now()}`, name: '', cnpj: '', phone: '', email: '', supplierType: 'TRANSPORTADORA', modalFrete: '', cityState: '', active: true },
                          [
                            { key: 'name', label: 'Razão Social / Transportadora *' },
                            { key: 'cnpj', label: 'CNPJ' },
                            { key: 'modalFrete', label: 'Modal / Registro ANTT' },
                            { key: 'cityState', label: 'Cidade / UF' },
                            { key: 'phone', label: 'Telefone' },
                            { key: 'email', label: 'E-mail' },
                          ]
                        )
                      }
                      className="px-3.5 py-1.5 rounded bg-[#1e3a6e] hover:bg-accent-hover text-white text-xs font-semibold cursor-pointer"
                    >
                      + Adicionar
                    </button>
                  )}
                </div>
              </div>

              {cadastrosSubTab === 'CLIENTES' && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100">
                    <div />
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        value={customerSearchQuery}
                        onChange={(e) => setCustomerSearchQuery(e.target.value)}
                        placeholder="Buscar por nome, razão social, CNPJ ou cidade..."
                        className="px-3 py-1.5 rounded border border-slate-300 text-xs w-64"
                      />
                      <select
                        aria-label="Filtrar Clientes por Situação"
                        value={customerStatusFilter}
                        onChange={(e) => setCustomerStatusFilter(e.target.value)}
                        className="px-2.5 py-1.5 rounded border border-slate-300 bg-white text-xs text-slate-700"
                      >
                        <option value="TODOS">Situação: Todos ({companies.length})</option>
                        <option value="ATIVO">Ativos / Em dia</option>
                        <option value="NOVO">Novos</option>
                        <option value="INATIVO">Inativos</option>
                      </select>
                      {(customerSearchQuery.trim() !== '' || customerStatusFilter !== 'TODOS') && (
                        <button
                          type="button"
                          onClick={() => {
                            setCustomerSearchQuery('');
                            setCustomerStatusFilter('TODOS');
                          }}
                          className="px-1 py-1.5 text-slate-500 hover:text-slate-800 underline text-xs font-semibold cursor-pointer"
                        >
                          Limpar filtros
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="overflow-x-auto -mx-3 px-3 sm:mx-0 sm:px-0"><table className="w-full min-w-[640px] text-left text-xs">
                    <thead className="bg-slate-50 text-slate-700 font-semibold border-b">
                      <tr>
                        <th className="py-2.5 px-3 w-8">Sel.</th>
                        <th className="py-2.5 px-3">Nome / Razão Social (Clique p/ Selecionar ou Editar)</th>
                        <th className="py-2.5 px-3">Documento</th>
                        <th className="py-2.5 px-3">Situação</th>
                        <th className="py-2.5 px-3">Telefone</th>
                        <th className="py-2.5 px-3 text-right">Ações</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {companies
                        .filter((c) => {
                          const cp = (c.customProperties || {}) as Record<string, unknown>;
                          const sit = String(
                            cp.situation || (c.completenessScore >= 95 ? 'Em dia' : 'Novo')
                          ).toLowerCase();
                          if (customerStatusFilter === 'ATIVO') {
                            if (!sit.includes('ativo') && !sit.includes('dia')) return false;
                          } else if (customerStatusFilter === 'NOVO') {
                            if (!sit.includes('novo')) return false;
                          } else if (customerStatusFilter === 'INATIVO') {
                            if (!sit.includes('inativo') && !sit.includes('bloq')) return false;
                          }
                          if (!customerSearchQuery.trim()) return true;
                          const q = customerSearchQuery
                            .normalize('NFD')
                            .replace(/[\u0300-\u036f]/g, '')
                            .toLowerCase()
                            .trim();
                          const qDigits = customerSearchQuery.replace(/\D+/g, '');
                          const hay = `${c.name} ${cp.tradeName || ''} ${c.cnpj || ''} ${c.city || ''} ${c.state || ''}`
                            .normalize('NFD')
                            .replace(/[\u0300-\u036f]/g, '')
                            .toLowerCase();
                          const cnpjDigits = String(c.cnpj || '').replace(/\D+/g, '');
                          return (
                            hay.includes(q) ||
                            (qDigits.length >= 2 && cnpjDigits.includes(qDigits))
                          );
                        })
                        .map((c) => {
                          const cp = (c.customProperties || {}) as Record<string, unknown>;
                          const tradeName = String(cp.tradeName || c.cnpj || c.domain || c.name);
                          const sit = String(cp.situation || (c.completenessScore >= 95 ? 'Em dia' : 'Novo'));
                          const phone = String(cp.phone || cp.commercialPhone || '(11) 3305-1200');
                          return (
                            <tr
                              key={c.id}
                              onClick={() =>
                                setSelectedCadastroId((prev) => (prev === c.id ? null : c.id))
                              }
                              className={`cursor-pointer transition ${
                                selectedCadastroId === c.id
                                  ? 'bg-slate-50 hover:bg-slate-50'
                                  : 'hover:bg-slate-50'
                              }`}
                            >
                              <td className="py-2.5 px-3" onClick={(e) => e.stopPropagation()}>
                                <input
                                  type="checkbox"
                                  checked={selectedCadastroId === c.id}
                                  onChange={() =>
                                    setSelectedCadastroId((prev) => (prev === c.id ? null : c.id))
                                  }
                                  className="w-4 h-4 accent-[#1e3a6e] cursor-pointer"
                                />
                              </td>
                              <td
                                onClick={() => setEditingCustomerModal({ company: c, isNew: false })}
                                className="py-2.5 px-3"
                              >
                                <div className="font-semibold text-[#1e3a6e] hover:underline">{c.name}</div>
                                <div className="italic text-[11px] text-slate-400">({tradeName})</div>
                              </td>
                              <td className="py-2.5 px-3 font-mono text-slate-700">{c.cnpj || '—'}</td>
                              <td className="py-2.5 px-3">
                                <span
                                  className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                                    sit === 'Em dia' || sit === 'Ativo'
                                      ? 'bg-slate-100 text-slate-700'
                                      : 'bg-slate-200 text-slate-700'
                                  }`}
                                >
                                  {sit}
                                </span>
                              </td>
                              <td className="py-2.5 px-3 text-slate-600">{phone}</td>
                              <td className="py-2.5 px-3 text-right" onClick={(e) => e.stopPropagation()}>
                                <div className="inline-flex items-center justify-end gap-1.5">
                                  <button
                                    type="button"
                                    title="Consultar / Visualizar Cadastro"
                                    aria-label="Consultar Cadastro"
                                    onClick={() =>
                                      setEditingCustomerModal({ company: c, isNew: false, readOnly: true })
                                    }
                                    className="inline-flex items-center justify-center p-2 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-900 border border-slate-300 transition shadow-2xs cursor-pointer"
                                  >
                                    <Search className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    title="Editar Cadastro"
                                    aria-label="Editar Cadastro"
                                    onClick={() =>
                                      setEditingCustomerModal({ company: c, isNew: false, readOnly: false })
                                    }
                                    className="inline-flex items-center justify-center p-2 rounded-md hover:bg-[#1e3a6e] transition cursor-pointer bg-white border border-slate-300 text-slate-700 hover:bg-slate-50"
                                  >
                                    <Pencil className="w-3.5 h-3.5 text-white" />
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                    </tbody>
                  </table></div>
                </div>
              )}

              {cadastrosSubTab === 'FORNECEDORES' && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-100">
                    <span className="text-xs text-slate-500">Fornecedores homologados Seta Telecom</span>
                    <input
                      type="text"
                      value={customerSearchQuery}
                      onChange={(e) => setCustomerSearchQuery(e.target.value)}
                      placeholder="Buscar fornecedor por nome, CNPJ ou e-mail..."
                      className="px-3 py-1.5 rounded border border-slate-300 text-xs w-64"
                    />
                  </div>
                  <div className="overflow-x-auto -mx-3 px-3 sm:mx-0 sm:px-0"><table className="w-full min-w-[640px] text-left text-xs">
                  <thead className="bg-slate-50 text-slate-500 uppercase text-[10px] border-b">
                    <tr><th className="py-2 px-3">Fornecedor</th><th className="py-2 px-3">CNPJ</th><th className="py-2 px-3">Telefone</th><th className="py-2 px-3">E-mail</th><th className="py-2 px-3 text-right">Ações</th></tr>
                  </thead>
                  <tbody className="divide-y">
                    {suppliers
                      .filter((sup) => {
                        if (!customerSearchQuery.trim()) return true;
                        const q = customerSearchQuery
                          .normalize('NFD')
                          .replace(/[\u0300-\u036f]/g, '')
                          .toLowerCase()
                          .trim();
                        const hay = `${sup.name} ${sup.cnpj || ''} ${sup.email || ''} ${sup.phone || ''}`
                          .normalize('NFD')
                          .replace(/[\u0300-\u036f]/g, '')
                          .toLowerCase();
                        return hay.includes(q);
                      })
                      .map((sup) => (
                      <tr
                        key={sup.id}
                        onClick={() =>
                          openCollectionEditor('suppliers', `Editar Fornecedor — ${sup.name}`, sup as unknown as Record<string, unknown>, [
                            { key: 'name', label: 'Nome / Razão Social' },
                            { key: 'cnpj', label: 'CNPJ' },
                            { key: 'phone', label: 'Telefone' },
                            { key: 'email', label: 'E-mail' },
                          ])
                        }
                        className="hover:bg-slate-50 cursor-pointer transition"
                      >
                        <td className="py-2 px-3 font-semibold text-[#1e3a6e] underline">{sup.name}</td>
                        <td className="py-2 px-3 font-mono">{sup.cnpj}</td>
                        <td className="py-2 px-3">{formatPhoneForDisplay(sup.phone)}</td>
                        <td className="py-2 px-3">{sup.email}</td>
                        <td className="py-2 px-3 text-right" onClick={(e) => e.stopPropagation()}>
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              title="Consultar / Visualizar Cadastro"
                              aria-label="Consultar Cadastro"
                              onClick={() =>
                                openCollectionEditor(
                                  'suppliers',
                                  `Consultar Fornecedor — ${sup.name}`,
                                  sup as unknown as Record<string, unknown>,
                                  [
                                    { key: 'name', label: 'Nome / Razão Social' },
                                    { key: 'cnpj', label: 'CNPJ' },
                                    { key: 'phone', label: 'Telefone' },
                                    { key: 'email', label: 'E-mail' },
                                  ],
                                  { readOnly: true, deleteId: sup.id, deleteLabel: sup.name }
                                )
                              }
                              className="inline-flex items-center justify-center p-2 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-900 border border-slate-300 transition cursor-pointer"
                            >
                              <Search className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              title="Editar Cadastro"
                              aria-label="Editar Cadastro"
                              onClick={() =>
                                openCollectionEditor(
                                  'suppliers',
                                  `Editar Fornecedor — ${sup.name}`,
                                  sup as unknown as Record<string, unknown>,
                                  [
                                    { key: 'name', label: 'Nome / Razão Social' },
                                    { key: 'cnpj', label: 'CNPJ' },
                                    { key: 'phone', label: 'Telefone' },
                                    { key: 'email', label: 'E-mail' },
                                  ],
                                  { readOnly: false, deleteId: sup.id, deleteLabel: sup.name }
                                )
                              }
                              className="inline-flex items-center justify-center p-2 rounded-md hover:bg-[#1e3a6e] transition cursor-pointer bg-slate-100 text-slate-700"
                            >
                              <Pencil className="w-3.5 h-3.5 text-white" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table></div>
                </div>
              )}

              {cadastrosSubTab === 'FUNCIONARIOS' && (
                <div className="overflow-x-auto -mx-3 px-3 sm:mx-0 sm:px-0"><table className="w-full min-w-[640px] text-left text-xs">
                  <thead className="bg-slate-50 text-slate-500 uppercase text-[10px] border-b">
                    <tr><th className="py-2 px-3">Nome</th><th className="py-2 px-3">Cargo / Função</th><th className="py-2 px-3">E-mail</th><th className="py-2 px-3">Telefone</th><th className="py-2 px-3 text-right">Ações</th></tr>
                  </thead>
                  <tbody className="divide-y">
                    {employees.map((emp) => (
                      <tr
                        key={emp.id}
                        onClick={() =>
                          openCollectionEditor('employees', `Editar Funcionário — ${emp.name}`, emp as unknown as Record<string, unknown>, [
                            { key: 'name', label: 'Nome Completo' },
                            { key: 'role', label: 'Cargo / Função' },
                            { key: 'email', label: 'E-mail' },
                            { key: 'phone', label: 'Telefone' },
                          ])
                        }
                        className="hover:bg-slate-50 cursor-pointer transition"
                      >
                        <td className="py-2 px-3 font-semibold text-[#1e3a6e] underline">{emp.name}</td>
                        <td className="py-2 px-3">{emp.role}</td>
                        <td className="py-2 px-3">{emp.email}</td>
                        <td className="py-2 px-3">{formatPhoneForDisplay(emp.phone)}</td>
                        <td className="py-2 px-3 text-right" onClick={(e) => e.stopPropagation()}>
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              title="Consultar / Visualizar Cadastro"
                              aria-label="Consultar Cadastro"
                              onClick={() =>
                                openCollectionEditor(
                                  'employees',
                                  `Consultar Funcionário — ${emp.name}`,
                                  emp as unknown as Record<string, unknown>,
                                  [
                                    { key: 'name', label: 'Nome Completo' },
                                    { key: 'role', label: 'Cargo / Função' },
                                    { key: 'email', label: 'E-mail' },
                                    { key: 'phone', label: 'Telefone' },
                                  ],
                                  { readOnly: true, deleteId: emp.id, deleteLabel: emp.name }
                                )
                              }
                              className="inline-flex items-center justify-center p-2 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-900 border border-slate-300 transition cursor-pointer"
                            >
                              <Search className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              title="Editar Cadastro"
                              aria-label="Editar Cadastro"
                              onClick={() =>
                                openCollectionEditor(
                                  'employees',
                                  `Editar Funcionário — ${emp.name}`,
                                  emp as unknown as Record<string, unknown>,
                                  [
                                    { key: 'name', label: 'Nome Completo' },
                                    { key: 'role', label: 'Cargo / Função' },
                                    { key: 'email', label: 'E-mail' },
                                    { key: 'phone', label: 'Telefone' },
                                  ],
                                  { readOnly: false, deleteId: emp.id, deleteLabel: emp.name }
                                )
                              }
                              className="inline-flex items-center justify-center p-2 rounded-md hover:bg-[#1e3a6e] transition cursor-pointer bg-slate-100 text-slate-700"
                            >
                              <Pencil className="w-3.5 h-3.5 text-white" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table></div>
              )}
              {cadastrosSubTab === 'TRANSPORTADORAS' && (
                <div className="space-y-3">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-slate-500 uppercase text-[10px] border-b">
                      <tr><th className="py-2 px-3">Transportadora</th><th className="py-2 px-3">CNPJ</th><th className="py-2 px-3">Modal / ANTT</th><th className="py-2 px-3">Cidade/UF</th><th className="py-2 px-3">Contato</th><th className="py-2 px-3 text-right">Ações</th></tr>
                    </thead>
                    <tbody className="divide-y">
                      {(suppliers.filter((sp) => sp.supplierType === 'TRANSPORTADORA' || /transp|log|expresso|correios|jadlog/i.test(sp.name)).length > 0
                        ? suppliers.filter((sp) => sp.supplierType === 'TRANSPORTADORA' || /transp|log|expresso|correios|jadlog/i.test(sp.name))
                        : suppliers
                      ).map((trp) => (
                        <tr key={trp.id} className="hover:bg-slate-50">
                          <td className="py-2 px-3 font-semibold">{trp.name}</td>
                          <td className="py-2 px-3 font-mono">{trp.cnpj}</td>
                          <td className="py-2 px-3">{trp.modalFrete || 'Rodoviário / Aéreo B2B (ANTT)'}</td>
                          <td className="py-2 px-3">{trp.cityState || 'São Paulo/SP'}</td>
                          <td className="py-2 px-3">{trp.phone ? formatPhoneForDisplay(trp.phone) : trp.email}</td>
                          <td className="py-2 px-3 text-right" onClick={(e) => e.stopPropagation()}>
                            <div className="inline-flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                title="Consultar / Visualizar Cadastro"
                                aria-label="Consultar Cadastro"
                                onClick={() =>
                                  openCollectionEditor(
                                    'suppliers',
                                    `Consultar Transportadora — ${trp.name}`,
                                    { ...trp, supplierType: 'TRANSPORTADORA' } as unknown as Record<string, unknown>,
                                    [
                                      { key: 'name', label: 'Razão Social / Transportadora' },
                                      { key: 'cnpj', label: 'CNPJ' },
                                      { key: 'modalFrete', label: 'Modal / Registro ANTT' },
                                      { key: 'cityState', label: 'Cidade / UF' },
                                      { key: 'phone', label: 'Telefone' },
                                      { key: 'email', label: 'E-mail' },
                                    ],
                                    { readOnly: true, deleteId: trp.id, deleteLabel: trp.name }
                                  )
                                }
                                className="inline-flex items-center justify-center p-2 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-900 border border-slate-300 transition cursor-pointer"
                              >
                                <Search className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                title="Editar Cadastro"
                                aria-label="Editar Cadastro"
                                onClick={() =>
                                  openCollectionEditor(
                                    'suppliers',
                                    `Editar Transportadora — ${trp.name}`,
                                    { ...trp, supplierType: 'TRANSPORTADORA' } as unknown as Record<string, unknown>,
                                    [
                                      { key: 'name', label: 'Razão Social / Transportadora' },
                                      { key: 'cnpj', label: 'CNPJ' },
                                      { key: 'modalFrete', label: 'Modal / Registro ANTT' },
                                      { key: 'cityState', label: 'Cidade / UF' },
                                      { key: 'phone', label: 'Telefone' },
                                      { key: 'email', label: 'E-mail' },
                                    ],
                                    { readOnly: false, deleteId: trp.id, deleteLabel: trp.name }
                                  )
                                }
                                className="inline-flex items-center justify-center p-2 rounded-md hover:bg-[#1e3a6e] transition cursor-pointer bg-slate-100 text-slate-700"
                              >
                                <Pencil className="w-3.5 h-3.5 text-white" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {cadastrosSubTab === 'AUXILIARES' && (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                  <div className="p-4 rounded border border-slate-200 bg-slate-50 space-y-1.5">
                    <div className="font-semibold text-[#1e3a6e] text-[11px]">Grupos de Clientes B2B</div>
                    <div>• Contas Enterprise Locação</div>
                    <div>• Indústria, Logística &amp; Varejo</div>
                    <div>• Call Centers &amp; Operações Voz IP</div>
                  </div>
                  <div className="p-4 rounded border border-slate-200 bg-slate-50 space-y-1.5">
                    <div className="font-semibold text-[#1e3a6e] text-[11px]">Cargos &amp; Equipes Seta Telecom</div>
                    <div>• Diretoria &amp; Comercial: <strong>Marcelo Mira</strong></div>
                    <div>• Liderança Bancada / O.S.: <strong>Michelle da Rocha</strong></div>
                    <div>• Engenharia &amp; Contratos: <strong>Evelyn Ternero / Wesley Brito</strong></div>
                  </div>
                  <div className="p-4 rounded border border-slate-200 bg-slate-50 space-y-1.5">
                    <div className="font-semibold text-[#1e3a6e] text-[11px]">Parâmetros Cadastrais</div>
                    <div>• Consulta Receita Federal (CNPJ/CNAE): <strong className="text-slate-800">ATIVA</strong></div>
                    <div>• Score Serasa Experian B2B: <strong className="text-slate-800">INTEGRADO</strong></div>
                  </div>
                </div>
              )}
            </div>
          )}

          {(activeSection === 'ITENS' || activeSection === 'ESTOQUE') && (() => {
            const isServiceCatItem = (it: ErpCatalogItem) =>
              it.category === 'SERVICO_TECNICO_LC116' ||
              it.category === 'TELECOM_SCM_SVA' ||
              it.fiscalNature === 'SERVICO_TECNICO_TI_TELECOM' ||
              it.fiscalNature === 'SERVICO_COMUNICACAO_SCM_SVA' ||
              /LC\s*116|SCM|SVA|SERVI/i.test(it.ncmOrLc116 || '');
            const filteredCatalogItems = catalog.filter((it) => {
              if (activeSection === 'ITENS') {
                if (activeSubId === 'ITENS_PRODUTOS' && isServiceCatItem(it)) return false;
                if (activeSubId === 'ITENS_SERVICOS' && !isServiceCatItem(it)) return false;
              }
              if (itensSearch.trim()) {
                const q = itensSearch.toLowerCase();
                return (
                  it.name.toLowerCase().includes(q) ||
                  it.gestaoClickCode.toLowerCase().includes(q) ||
                  (it.ncmOrLc116 || '').toLowerCase().includes(q) ||
                  (it.cfopDefault || '').toLowerCase().includes(q)
                );
              }
              return true;
            });
            return (
              <div className="space-y-4">
                {activeSection === 'ESTOQUE' && (
                  <SetaErpStockAndPurchasesSubbar
                    activeSubId={activeSubId}
                    onSelectSubId={(sub) => setActiveSubId(sub)}
                    catalogCount={catalog.length}
                    purchasesCount={purchaseOrders.length}
                    suppliers={suppliers}
                    onRefresh={onRefresh}
                    onRefreshList={() =>
                      void refreshErpListing(activeSubId === 'EST_COMPRAS' || activeSubId === 'EST_COTACOES' ? 'purchaseOrders' : 'catalog')
                    }
                    refreshingList={
                      refreshingListing ===
                      (activeSubId === 'EST_COMPRAS' || activeSubId === 'EST_COTACOES' ? 'purchaseOrders' : 'catalog')
                    }
                    onShowToast={onShowToast}
                    onCreateStockTransfer={() =>
                      setGenericModal({
                        title: 'Registrar Ajuste de Inventário / Transferência Matriz #118887',
                        initialValues: {
                          sku: catalog[0]?.gestaoClickCode || 'SL-44-SEC-K9',
                          movementType: 'ENTRADA_COMPRA',
                          quantity: 2,
                          destination: 'Almoxarifado Matriz #118887 — Corredor Telecom',
                          notes: 'Conferência de Número de Série (S/N)',
                        },
                        fields: [
                          { key: 'sku', label: 'SKU do Produto' },
                          {
                            key: 'movementType',
                            label: 'Tipo de Movimentação',
                            type: 'select',
                            options: ['ENTRADA_COMPRA', 'TRANSFERENCIA_CLIENTE', 'RETORNO_LOCACAO', 'AJUSTE_INVENTARIO'],
                          },
                          { key: 'quantity', label: 'Quantidade', type: 'number' },
                          { key: 'destination', label: 'Origem / Destino' },
                          { key: 'notes', label: 'Observação / S/N' },
                        ],
                        onSave: async (vals) => {
                          const targetItem = catalog.find((c) => c.gestaoClickCode === vals.sku) || catalog[0];
                          if (targetItem) {
                            const delta =
                              vals.movementType === 'TRANSFERENCIA_CLIENTE'
                                ? -Math.abs(Number(vals.quantity) || 1)
                                : Math.abs(Number(vals.quantity) || 1);
                            await fetch(`/api/erp/catalog/${encodeURIComponent(targetItem.id)}`, {
                              method: 'PATCH',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({
                                stockAvailable: Math.max(0, targetItem.stockAvailable + delta),
                              }),
                            });
                          }
                          setGenericModal(null);
                          onShowToast(`Movimentação de estoque (${vals.sku}) registrada com sucesso!`);
                          await onRefresh();
                        },
                      })
                    }
                    onCreatePurchaseOrder={() =>
                      openCollectionEditor(
                        'purchaseOrders',
                        'Nova Cotação / Ordem de Compra (OC)',
                        {
                          id: `oc-${Date.now()}`,
                          code: String(37 + purchaseOrders.length),
                          supplierName: '',
                          issueDate: new Date().toLocaleDateString('pt-BR'),
                          status: 'Em cotação',
                          nfeNumber: '',
                          totalAmount: 0,
                        },
                        [
                          { key: 'code', label: 'Nº da Cotação / OC' },
                          { key: 'supplierName', label: 'Fornecedor Homologado Seta' },
                          { key: 'issueDate', label: 'Data de Emissão' },
                          {
                            key: 'status',
                            label: 'Situação',
                            type: 'select',
                            options: ['Em cotação', 'Aprovada', 'Confirmada', 'NF-e Recebida no Estoque'],
                          },
                          { key: 'nfeNumber', label: 'Nº NF-e de Entrada' },
                          { key: 'totalAmount', label: 'Valor Total da Compra (R$)', type: 'number' },
                        ]
                      )
                    }
                  />
                )}

                {activeSection === 'ESTOQUE' && activeSubId === 'EST_COMPRAS' && (
                  <div>
                    {renderPurchasesTable('Estoque > Compras (NF-e Entrada & Recebimento no Estoque)')}
                  </div>
                )}

                {activeSection === 'ITENS' && (
                <div className="bg-white rounded-md border border-slate-200 p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="text-base font-semibold text-slate-900">
                        {activeSubId === 'ITENS_PRODUTOS'
                          ? 'Produtos'
                          : activeSubId === 'ITENS_SERVICOS'
                            ? 'Serviços'
                            : activeSubId === 'ITENS_AUXILIARES'
                              ? 'Opções auxiliares'
                              : 'Itens'}
                      </h2>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          setGenericModal({
                            title: CATALOG_QUICK_CREATE_TITLE,
                            initialValues: catalogQuickCreateInitialValues(activeSubId === 'ITENS_SERVICOS'),
                            fields: CATALOG_ITEM_EDITOR_FIELDS,
                            onSave: async (vals) => {
                              const res = await fetch('/api/erp/catalog', {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify(vals),
                              });
                              if (res.ok) {
                                const j = await res.json();
                                if (j.data) recordUpsertedCatalogItem(j.data);
                              }
                              setGenericModal(null);
                              onShowToast('Item adicionado ao catálogo!');
                              await onRefresh();
                            },
                          })
                        }
                        className="px-3 py-2 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold cursor-pointer"
                      >
                        Cadastro rápido
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setEditingProductModal({
                            item: {},
                            isNew: true,
                          })
                        }
                        className="px-3.5 py-2 rounded bg-[#1e3a6e] hover:bg-accent-hover text-white text-xs font-semibold cursor-pointer"
                      >
                        + Adicionar
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
                    <div className="flex flex-wrap items-center gap-2">
                      {(() => {
                        const selItem =
                          filteredCatalogItems.find((i) => i.id === selectedItemId) || null;
                        return selItem ? (
                          <button
                            type="button"
                            onClick={() => setEditingProductModal({ item: selItem, isNew: false })}
                            className="px-3.5 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold cursor-pointer"
                          >
                            Editar Item Selecionado ({selItem.gestaoClickCode})
                          </button>
                        ) : null;
                      })()}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <ListRefreshButton
                        listing="catalog"
                        loading={refreshingListing === 'catalog'}
                        ariaLabel="Atualizar listagem de produtos e serviços"
                        onClick={() => void refreshErpListing('catalog')}
                      />
                      <input
                        type="text"
                        value={itensSearch}
                        onChange={(e) => setItensSearch(e.target.value)}
                        placeholder="Buscar por SKU, descrição, NCM ou CFOP..."
                        className="px-3 py-1.5 rounded border border-slate-300 text-xs w-64"
                      />
                      {(itensSearch.trim() !== '' || activeSubId === 'ITENS_PRODUTOS' || activeSubId === 'ITENS_SERVICOS') && (
                        <button
                          type="button"
                          onClick={() => {
                            setItensSearch('');
                            setActiveSubId('ITENS_TODOS');
                          }}
                          className="px-1 py-1.5 text-slate-500 hover:text-slate-800 underline text-xs font-semibold cursor-pointer"
                        >
                          Limpar filtros
                        </button>
                      )}
                    </div>
                  </div>

                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-slate-500 uppercase text-[10px] border-b">
                      <tr><th className="py-2 px-3 w-8">Sel.</th><th className="py-2 px-3">SKU</th><th className="py-2 px-3">Descrição (Clique p/ Editar)</th><th className="py-2 px-3">NCM/CFOP</th><th className="py-2 px-3 text-right">Disp.</th><th className="py-2 px-3 text-right">Locados</th><th className="py-2 px-3 text-right">Locação/mês</th><th className="py-2 px-3 text-right">Venda/Setup</th><th className="py-2 px-3 text-right">Ações</th></tr>
                    </thead>
                    <tbody className="divide-y">
                      {filteredCatalogItems.map((it) => (
                        <tr
                          key={it.id}
                          onClick={() =>
                            setSelectedItemId((prev) => (prev === it.id ? null : it.id))
                          }
                          className={`cursor-pointer transition ${
                            selectedItemId === it.id
                              ? 'bg-slate-50 hover:bg-slate-50'
                              : 'hover:bg-slate-50'
                          }`}
                        >
                          <td className="py-2 px-3" onClick={(e) => e.stopPropagation()}>
                            <input
                              type="checkbox"
                              checked={selectedItemId === it.id}
                              onChange={() =>
                                setSelectedItemId((prev) => (prev === it.id ? null : it.id))
                              }
                              className="w-4 h-4 accent-[#1e3a6e] cursor-pointer"
                            />
                          </td>
                          <td
                            onClick={() => setEditingProductModal({ item: it, isNew: false })}
                            className="py-2 px-3 font-mono font-semibold text-[#1e3a6e] underline"
                          >
                            {it.gestaoClickCode}
                          </td>
                          <td
                            onClick={() => setEditingProductModal({ item: it, isNew: false })}
                            className="py-2 px-3 font-semibold text-slate-900 hover:text-[#1e3a6e]"
                          >
                            {it.name}
                          </td>
                          <td className="py-2 px-3">
                            <div>{it.ncmOrLc116}</div>
                            <span className="font-mono text-[10px] text-slate-500">CFOP: {it.cfopDefault || '5.908'}</span>
                          </td>
                          <td className="py-2 px-3 text-right font-semibold">{it.stockAvailable}</td>
                          <td className="py-2 px-3 text-right font-semibold text-slate-700">{it.stockRentedInClients}</td>
                          <td className="py-2 px-3 text-right font-semibold text-slate-900">{formatBRL(it.monthlyRentalPrice)}</td>
                          <td className="py-2 px-3 text-right font-semibold text-slate-700">{formatBRL(it.saleOrSetupPrice || 0)}</td>
                          <td className="py-2 px-3 text-right space-x-1">
                            <button
                              type="button"
                              onClick={() =>
                                setGenericModal({
                                  title: `Editar Item — ${it.gestaoClickCode}`,
                                  initialValues: it as unknown as Record<string, unknown>,
                                  fields: CATALOG_ITEM_EDITOR_FIELDS,
                                  onSave: async (vals) => {
                                    const res = await fetch(`/api/erp/catalog/${encodeURIComponent(it.id)}`, {
                                      method: 'PATCH',
                                      headers: { 'Content-Type': 'application/json' },
                                      body: JSON.stringify(vals),
                                    });
                                    if (res.ok) {
                                      const j = await res.json();
                                      if (j.data) recordUpsertedCatalogItem(j.data);
                                    }
                                    setGenericModal(null);
                                    onShowToast(`Item ${it.gestaoClickCode} atualizado!`);
                                    await onRefresh();
                                  },
                                })
                              }
                              className="px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-semibold cursor-pointer"
                            >
                              Rápido
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingProductModal({ item: it, isNew: false })}
                              className="px-2.5 py-1 rounded bg-[#1e3a6e] hover:bg-accent-hover text-white text-[11px] font-semibold cursor-pointer"
                            >
                              Editar
                            </button>
                            <button
                              type="button"
                              title={isRecordInUse('catalogItem', { id: it.id, name: it.name, sku: it.gestaoClickCode, gestaoClickCode: it.gestaoClickCode }) ? 'Em uso' : 'Excluir'}
                              aria-disabled={isRecordInUse('catalogItem', { id: it.id, name: it.name, sku: it.gestaoClickCode, gestaoClickCode: it.gestaoClickCode })}
                              onClick={async () => {
                                const ref = { id: it.id, name: it.name, sku: it.gestaoClickCode, gestaoClickCode: it.gestaoClickCode };
                                if (blockDeleteIfUsed('catalogItem', ref)) return;
                                if (typeof window !== 'undefined' && !window.confirm(`Excluir o item ${it.gestaoClickCode}?`)) return;
                                const outcome = await requestDelete(`/api/erp/catalog/${encodeURIComponent(it.id)}`, 'Não foi possível excluir o item.');
                                if (!outcome.ok) {
                                  if (outcome.kind === 'in_use') setCannotDeleteText(outcome.message);
                                  else onShowToast(outcome.message);
                                  return;
                                }
                                recordDeletedCatalogItem(it.id);
                                onShowToast(`Item ${it.gestaoClickCode} excluído.`);
                                await afterRecordsDeleted('catalog', [it.id]);
                              }}
                              className={`px-2 py-1 rounded border text-[11px] font-semibold ${isRecordInUse('catalogItem', { id: it.id, name: it.name, sku: it.gestaoClickCode, gestaoClickCode: it.gestaoClickCode }) ? 'bg-slate-50 text-slate-400 border-slate-200 cursor-not-allowed' : 'bg-rose-50 text-rose-700 border-rose-200 cursor-pointer'}`}
                            >
                              Excluir
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                )}
              </div>
            );
          })()}

          {activeSection === 'VENDAS' && saleNfePrefill && (
            <ProductNfeForm
              companies={companies}
              suppliers={suppliers}
              catalog={catalog}
              initialDraft={saleNfePrefill.draft}
              sourceSaleOrderId={saleNfePrefill.saleId}
              forceDuplicate={saleNfePrefill.force}
              mappingWarnings={saleNfePrefill.warnings}
              onCancel={() => setSaleNfePrefill(null)}
              onShowToast={onShowToast}
              onCreated={async () => {
                setSaleNfePrefill(null);
                await onRefresh();
              }}
            />
          )}

          {activeSection === 'VENDAS' && !saleNfePrefill && editingSaleOrder && (
            <SaleEditForm
              key={`${editingSaleOrder.id}-${viewingSaleOrder ? 'ver' : 'editar'}`}
              sale={editingSaleOrder}
              readOnly={viewingSaleOrder}
              companies={companies}
              employees={employees}
              suppliers={suppliers}
              catalog={catalog}
              channelOptions={Array.from(new Set([
                ...(proposals || []).map((p) => p.salesChannel || ''),
                ...salesOrders.map((s) => s.salesChannel || ''),
              ].filter(Boolean)))}
              onCancel={() => { setEditingSaleOrder(null); setViewingSaleOrder(false); }}
              onSaved={(saved) => {
                recordUpsertedSaleOrder(saved);
                setEditingSaleOrder(null);
                setViewingSaleOrder(false);
                void onRefresh();
              }}
              onShowToast={onShowToast}
            />
          )}

          {activeSection === 'VENDAS' && !saleNfePrefill && !editingSaleOrder && (() => {
            const isReturnOrder = (v: ErpSaleOrder) =>
              v.saleType === 'DEVOLUCAO' || /cancelad|devol|estorn/i.test(v.status || '');
            const isServiceSale = (v: ErpSaleOrder) =>
              v.saleType === 'SERVICO' || /servi|instala|manuten|noc|suporte|lc\s*116/i.test(v.itemsSummary || '');
            const filteredSales = salesOrders.filter((v) => {
              if (activeSubId === 'VENDAS_DEVOLUCOES') return isReturnOrder(v);
              if (activeSubId === 'VENDAS_SERVICOS') {
                const srvMatches = salesOrders.filter(isServiceSale);
                if (srvMatches.length > 0 && !isServiceSale(v)) return false;
              }
              if (activeSubId === 'VENDAS_PRODUTOS' && (isReturnOrder(v) || isServiceSale(v))) return false;
              if (activeSubId !== 'VENDAS_DEVOLUCOES' && isReturnOrder(v)) return false;
              if (vendasSearch.trim()) {
                const q = vendasSearch
                  .normalize('NFD')
                  .replace(/[\u0300-\u036f]/g, '')
                  .toLowerCase()
                  .trim();
                const hay = `${v.companyName} ${v.code} ${v.sellerName || ''} ${v.itemsSummary || ''} ${v.status || ''}`
                  .normalize('NFD')
                  .replace(/[\u0300-\u036f]/g, '')
                  .toLowerCase();
                return hay.includes(q);
              }
              return true;
            });
            return (
              <div className="space-y-4">
                {activeSubId !== 'VENDAS_BALCAO' && (
                  <div className="bg-white rounded-md border border-slate-200 p-3.5 flex flex-wrap items-center justify-end gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <ListRefreshButton
                        listing="salesOrders"
                        loading={refreshingListing === 'salesOrders'}
                        ariaLabel="Atualizar listagem de vendas"
                        onClick={() => void refreshErpListing('salesOrders')}
                      />
                      <input
                        type="text"
                        value={vendasSearch}
                        onChange={(e) => setVendasSearch(e.target.value)}
                        placeholder="Buscar por cliente, código ou vendedor..."
                        className="px-3 py-1.5 rounded border border-slate-300 text-xs w-64"
                      />
                      {(vendasSearch.trim() !== '' || activeSubId === 'VENDAS_PRODUTOS' || activeSubId === 'VENDAS_SERVICOS' || activeSubId === 'VENDAS_DEVOLUCOES') && (
                        <button
                          type="button"
                          onClick={() => {
                            setVendasSearch('');
                            setActiveSubId('VENDAS_TODAS');
                          }}
                          className="px-1 py-1.5 text-slate-500 hover:text-slate-800 underline text-xs font-semibold cursor-pointer"
                        >
                          Limpar filtros
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {activeSubId === 'VENDAS_BALCAO' ? (
                  <SetaErpPdvPosView
                    catalog={catalog}
                    companies={companies}
                    salesOrders={salesOrders}
                    onRefresh={onRefresh}
                    onShowToast={onShowToast}
                    onOpenEmailModal={(p) => setEmailModalPayload(p)}
                  />
                ) : (
                  <div className="bg-white rounded-md border border-slate-200 p-5 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h2 className="text-base font-semibold text-slate-900">
                          {activeSubId === 'VENDAS_DEVOLUCOES'
                            ? 'Devoluções'
                            : activeSubId === 'VENDAS_SERVICOS'
                              ? 'Vendas de serviços'
                              : activeSubId === 'VENDAS_PRODUTOS'
                                ? 'Vendas de produtos'
                                : 'Vendas'}
                        </h2>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            openCollectionEditor(
                              'salesOrders',
                              'Registrar Devolução / Estorno de Venda',
                              {
                                id: `dev-${Date.now()}`,
                                code: `DEV-${2937 + salesOrders.length}`,
                                companyName: '',
                                sellerName: '',
                                date: new Date().toLocaleDateString('pt-BR'),
                                status: 'Devolvida / Estornada',
                                saleType: 'DEVOLUCAO',
                                itemsSummary: '',
                                totalAmount: 0,
                              },
                              [
                                { key: 'code', label: 'Código da Devolução' },
                                { key: 'companyName', label: 'Cliente' },
                                { key: 'sellerName', label: 'Responsável' },
                                { key: 'date', label: 'Data' },
                                { key: 'status', label: 'Situação', type: 'select', options: ['Devolvida / Estornada', 'Cancelada'] },
                                { key: 'itemsSummary', label: 'Motivo / Item Devolvido' },
                                { key: 'totalAmount', label: 'Valor Estornado (R$)', type: 'number' },
                              ]
                            )
                          }
                          className="px-3 py-2 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold cursor-pointer"
                        >
                          + Registrar Devolução
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            openCollectionEditor(
                              'salesOrders',
                              'Novo Pedido de Venda',
                              {
                                id: `vnd-${Date.now()}`,
                                code: String(2937 + salesOrders.length),
                                companyName: '',
                                sellerName: '',
                                date: new Date().toLocaleDateString('pt-BR'),
                                status: 'Em aberto',
                                saleType: activeSubId === 'VENDAS_SERVICOS' ? 'SERVICO' : 'PRODUTO',
                                itemsSummary: '',
                                totalAmount: 0,
                              },
                              [
                                { key: 'code', label: 'Código da Venda' },
                                { key: 'companyName', label: 'Cliente' },
                                { key: 'sellerName', label: 'Vendedor' },
                                { key: 'date', label: 'Data' },
                                { key: 'saleType', label: 'Modalidade', type: 'select', options: ['PRODUTO', 'SERVICO', 'BALCAO', 'DEVOLUCAO'] },
                                { key: 'status', label: 'Situação', type: 'select', options: ['Concretizada', 'Em aberto', 'Devolvida / Estornada', 'Cancelada'] },
                                { key: 'itemsSummary', label: 'Itens / Escopo' },
                                { key: 'totalAmount', label: 'Valor Total (R$)', type: 'number' },
                              ]
                            )
                          }
                          className="px-3.5 py-2 rounded bg-[#1e3a6e] hover:bg-accent-hover text-white text-xs font-semibold cursor-pointer"
                        >
                          + Nova Venda
                        </button>
                      </div>
                    </div>
                    <div className="overflow-x-auto -mx-3 px-3 sm:mx-0 sm:px-0">
                    <table className="w-full min-w-[860px] text-left text-xs">
                      <thead className="bg-slate-50 text-slate-500 uppercase text-[10px] border-b">
                        <tr><th className="py-2 px-3">Código</th><th className="py-2 px-3">Cliente</th><th className="py-2 px-3">Vendedor</th><th className="py-2 px-3">Data</th><th className="py-2 px-3">Situação</th><th className="py-2 px-3">NF-e</th><th className="py-2 px-3 text-right">Valor Total</th><th className="py-2 px-3 text-right whitespace-nowrap">Ações</th></tr>
                      </thead>
                      <tbody className="divide-y">
                        {filteredSales.map((v) => (
                          <tr key={v.id} className="hover:bg-slate-50">
                            <td className="py-2 px-3 font-mono font-semibold">#{v.code}</td>
                            <td className="py-2 px-3 font-semibold">{v.companyName}</td>
                            <td className="py-2 px-3">{v.sellerName}</td>
                            <td className="py-2 px-3">{v.date}</td>
                            <td className="py-2 px-3"><span className={`px-2 py-0.5 rounded text-[10px] font-semibold ${isReturnOrder(v) ? 'bg-rose-100 text-rose-800' : 'bg-slate-50 text-slate-800'}`}>{v.status}</span></td>
                            <td className="py-2 px-3">
                              {(() => {
                                const linked = nfeLabelForSale(invoices, v);
                                if (!linked) return <span className="text-slate-400">—</span>;
                                return (
                                  <button
                                    type="button"
                                    className="font-semibold text-[#1e3a6e] underline cursor-pointer"
                                    onClick={() => {
                                      setActiveSection('FISCAL');
                                      setActiveSubId('FIS_PRODUTOS');
                                    }}
                                  >
                                    {linked.label}
                                  </button>
                                );
                              })()}
                            </td>
                            <td className="py-2 px-3 text-right font-semibold">{formatBRL(v.totalAmount)}</td>
                            <td className="py-2 px-3 text-right whitespace-nowrap space-x-1">
                              <SaleEmitFiscalMenu
                                sale={v}
                                invoices={invoices}
                                documentHref={`/interno/venda/${encodeURIComponent(v.id)}`}
                                onEmitNfe={(s) => void handleEmitNfeFromSale(s)}
                                onSoon={(kind) => onShowToast(kind === 'NFCE' ? 'Emissão de NFC-e: em breve.' : 'Emissão de NFS-e: em breve.')}
                              />
                              <a
                                href={`/interno/venda/${encodeURIComponent(v.id)}`}
                                target="_blank"
                                rel="noreferrer"
                                data-testid={`sale-doc-${v.id}`}
                                title="Visualizar pedido (documento em nova aba, com PDF)"
                                aria-label={`Abrir o pedido #${v.code} como documento`}
                                className="w-7 h-7 rounded border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 inline-flex items-center justify-center align-middle cursor-pointer"
                              >
                                <Search className="w-3.5 h-3.5" />
                              </a>
                              <button
                                type="button"
                                data-testid={`sale-view-${v.id}`}
                                title="Ver o pedido nesta tela (somente leitura)"
                                aria-label={`Ver o pedido #${v.code} nesta tela`}
                                onClick={() => {
                                  setSaleNfePrefill(null);
                                  setViewingSaleOrder(true);
                                  setEditingSaleOrder(v);
                                }}
                                className="w-7 h-7 rounded border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 inline-flex items-center justify-center align-middle cursor-pointer"
                              >
                                <Eye className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setSaleNfePrefill(null);
                                  setViewingSaleOrder(false);
                                  setEditingSaleOrder(v);
                                }}
                                className="px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-semibold cursor-pointer"
                              >
                                Editar
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteCollectionRecord('salesOrders', v.id, `Venda #${v.code}`)}
                                className="px-2 py-1 rounded bg-rose-50 text-rose-700 border border-rose-200 text-[11px] font-semibold cursor-pointer"
                              >
                                Excluir
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    </div>
                  </div>
                )}
              </div>
            );
          })()}

          {(activeSection === 'ORDENS_SERVICOS' || activeSection === 'ATENDIMENTOS') && (() => {
            const isKanban = osViewMode === 'PAINEL' || activeSubId === 'OS_PAINEL';
            const filteredOs = serviceOrders.filter((os) => {
              if (osTechFilter !== 'TODOS' && !(os.technicianName || '').toLowerCase().includes(osTechFilter.toLowerCase())) {
                return false;
              }
              if (osStatusFilter !== 'TODOS' && normalizeServiceOrderStatus(os.status) !== osStatusFilter) {
                return false;
              }
              if (osSearch.trim()) {
                const q = osSearch
                  .normalize('NFD')
                  .replace(/[\u0300-\u036f]/g, '')
                  .toLowerCase()
                  .trim();
                const hay = `${os.companyName} ${os.code} ${os.equipmentName || ''} ${os.serialNumber || ''} ${os.description || ''} ${os.technicianName || ''}`
                  .normalize('NFD')
                  .replace(/[\u0300-\u036f]/g, '')
                  .toLowerCase();
                return hay.includes(q);
              }
              return true;
            });

            const techLoads = [
              { label: 'Michelle da Rocha', key: 'Michelle', role: 'Líder Bancada & PABX IP' },
              { label: 'Evelyn Ternero', key: 'Evelyn', role: 'Engenharia & SLA Telecom' },
              { label: 'Wesley Brito', key: 'Wesley', role: 'Campo, Fibra & RMA' },
            ].map((t) => {
              const all = serviceOrders.filter((o) => (o.technicianName || '').toLowerCase().includes(t.key.toLowerCase()));
              const active = all.filter((o) => o.status !== 'Concluída' && o.status !== 'Cancelada').length;
              return { ...t, total: all.length, active };
            });

            // OS: situacao (lista, Painel e editor), salvar com historico, duplicar (uso mensal).
            const osStatusOptions = serviceOrderStatusOptions(serviceOrders);
            const rememberServiceOrder = (saved: ErpServiceOrder) => {
              setOsOverrides((prev) => ({ ...prev, [saved.id]: saved }));
              recordUpsertedServiceOrder(saved);
            };
            const postServiceOrder = async (
              url: string,
              payload: unknown
            ): Promise<{ ok: true; data: ErpServiceOrder } | { ok: false; error: string }> => {
              const res = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
              }).catch(() => null);
              const json = res ? await res.json().catch(() => null) : null;
              if (!res || !res.ok || !json?.data) {
                return { ok: false, error: (json && json.error) || 'Não foi possível gravar a O.S. Tente de novo.' };
              }
              return { ok: true, data: json.data as ErpServiceOrder };
            };
            const handleChangeServiceOrderStatus = async (os: ErpServiceOrder, status: string) => {
              if (!status || os.status === status) return;
              const r = await postServiceOrder(`/api/erp/service-orders/${encodeURIComponent(os.id)}/status`, { status });
              if (!r.ok) {
                onShowToast(r.error);
                return;
              }
              rememberServiceOrder(r.data);
              onShowToast(`O.S. #${os.code}: situação alterada para ${r.data.status}.`);
              await onRefresh();
            };
            const handleSaveServiceOrder = async (values: ErpServiceOrder, isNew: boolean): Promise<string | null> => {
              const r = await postServiceOrder('/api/erp/service-orders', values);
              if (!r.ok) return r.error;
              rememberServiceOrder(r.data);
              setOsEditor(null);
              onShowToast(isNew ? `O.S. #${r.data.code} criada.` : `O.S. #${r.data.code} salva.`);
              await onRefresh();
              return null;
            };
            const handleDuplicateServiceOrder = async (
              source: ErpServiceOrder,
              input: { entryDate: string; measurementPeriodStart: string; measurementPeriodEnd: string }
            ): Promise<string | null> => {
              const r = await postServiceOrder(`/api/erp/service-orders/${encodeURIComponent(source.id)}/duplicate`, input);
              if (!r.ok) return r.error;
              rememberServiceOrder(r.data);
              setOsDuplicateSource(null);
              onShowToast(`O.S. #${r.data.code} criada a partir da O.S. #${source.code}.`);
              await onRefresh();
              return null;
            };
            const openNewServiceOrder = () =>
              setOsEditor({
                isNew: true,
                order: {
                  id: `os-${Date.now()}`,
                  code: nextServiceOrderCode(serviceOrders),
                  companyName: '',
                  sellerName: '',
                  technicianName: '',
                  equipmentName: '',
                  serialNumber: '',
                  priority: 'NORMAL',
                  entryDate: todayBr(),
                  exitDate: '',
                  status: 'Em aberto',
                  totalAmount: 0,
                  description: '',
                  technicalReport: '',
                },
              });
            const openEditServiceOrder = (os: ErpServiceOrder) => setOsEditor({ isNew: false, order: os });
            const osColumns = groupServiceOrdersByColumn(filteredOs);

            const kanbanCols: Array<{
              status: (typeof SERVICE_ORDER_STATUSES)[number];
              title: string;
            }> = [
              { status: 'Em aberto', title: 'Em aberto' },
              { status: 'Em andamento', title: 'Em andamento' },
              { status: 'Aguardando peça', title: 'Aguardando peça' },
              { status: 'Concluída', title: 'Concluída' },
              { status: 'Cancelada', title: 'Cancelada' },
            ];

            // OS: PDF (guardado no historico), link de acesso interno e envio ao cliente com anexo.
            const serviceOrderAccessUrl = (os: ErpServiceOrder) =>
              `${typeof window !== 'undefined' ? window.location.origin : ''}/interno/os/${encodeURIComponent(os.id)}`;
            const handleServiceOrderPdf = async (os: ErpServiceOrder) => {
              const res = await fetch(`/api/erp/service-orders/${encodeURIComponent(os.id)}/pdf`, { method: 'POST' }).catch(() => null);
              const json = res ? await res.json().catch(() => null) : null;
              if (!res || !res.ok || !json?.contentBase64) {
                onShowToast(json?.error || 'Não foi possível gerar o PDF da OS.');
                return;
              }
              const bin = atob(String(json.contentBase64));
              const bytes = new Uint8Array(bin.length);
              for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
              const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
              const a = document.createElement('a');
              a.href = url;
              a.download = String(json.fileName || `OS-${os.code}.pdf`);
              a.click();
              setTimeout(() => URL.revokeObjectURL(url), 2000);
              recordUpsertedServiceOrder({ ...os, documentHistory: Array.isArray(json.history) ? json.history : os.documentHistory });
              onShowToast(`PDF da OS ${os.code} gerado e guardado no histórico.`);
            };
            const handleCopyServiceOrderLink = async (os: ErpServiceOrder) => {
              const url = serviceOrderAccessUrl(os);
              try {
                await navigator.clipboard.writeText(url);
                onShowToast(`Link da OS ${os.code} copiado: ${url}`);
              } catch {
                onShowToast(`Link da OS ${os.code}: ${url}`);
              }
            };
            const handleEmailServiceOrder = (os: ErpServiceOrder) =>
              setEmailModalPayload(
                buildServiceOrderEmailPayload(os, { contacts, contracts: rentalContracts, companies, senderName: activeUser?.name })
              );
            // Alerta: OS a gerar / atrasadas por cliente (periodicidade da ultima OS ou contrato ativo).
            const osAlerts = computeServiceOrderAlerts({ orders: serviceOrders, contracts: rentalContracts });
            const osAlertsMain = osAlerts.filter((a) => a.status !== 'SEM_OS');
            const osAlertsNoOs = osAlerts.filter((a) => a.status === 'SEM_OS');
            const handleGenerateFromAlert = (a: ServiceOrderAlert) => {
              const last = a.lastOrderId ? serviceOrders.find((o) => o.id === a.lastOrderId) : undefined;
              if (last) {
                setOsDuplicateSource(last);
                return;
              }
              const contract = a.contractId ? rentalContracts.find((c) => c.id === a.contractId) : undefined;
              setOsEditor({
                isNew: true,
                order: {
                  id: `os-${Date.now()}`,
                  code: nextServiceOrderCode(serviceOrders),
                  companyName: a.companyName,
                  companyId: a.companyId,
                  companyCnpj: a.companyCnpj || undefined,
                  sellerName: contract?.sellerName || '',
                  technicianName: '',
                  priority: 'NORMAL',
                  entryDate: todayBr(),
                  exitDate: '',
                  status: 'Em aberto',
                  totalAmount: 0,
                  description: '',
                  technicalReport: '',
                  serviceType: 'Locação de equipamentos',
                  measurementPeriodStart: a.periodStart,
                  measurementPeriodEnd: a.periodEnd,
                  recurrence: 'MENSAL',
                  rentalContractId: contract?.id,
                  rentalContractNumber: contract?.contractNumber,
                  items: contract ? serviceOrderItemsFromRentalContract(contract) : [],
                  contactEmail: (contract?.billingRecipientEmails || []).join(', ') || undefined,
                },
              });
            };

            const osEditorFields: GenericFieldSpec[] = [
              { key: 'code', label: 'Nº da O.S.' },
              { key: 'companyName', label: 'Cliente' },
              { key: 'technicianName', label: 'Técnico Responsável' },
              { key: 'equipmentName', label: 'Equipamento / Modelo' },
              { key: 'serialNumber', label: 'Nº de Série / S/N' },
              { key: 'priority', label: 'Prioridade / SLA', type: 'select', options: ['NORMAL', 'ALTA', 'CRITICA', 'BAIXA'] },
              { key: 'entryDate', label: 'Data de Entrada' },
              { key: 'status', label: 'Situação', type: 'select', options: ['Em andamento', 'Aguardando peça', 'Concluída', 'Cancelada'] },
              { key: 'totalAmount', label: 'Valor (R$)', type: 'number' },
              { key: 'description', label: 'Defeito Relatado / Descrição', type: 'textarea' },
              { key: 'technicalReport', label: 'Laudo Técnico / Diagnóstico', type: 'textarea' },
            ];

            return (
              <div className="bg-white rounded-md border border-slate-200 p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-base font-semibold text-slate-900">
                      {activeSection === 'ATENDIMENTOS' ? 'Atendimentos' : 'Ordens de serviço'}
                    </h2>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setOsViewMode('LISTA');
                        setActiveSubId('OS_GERENCIAR');
                      }}
                      className={`px-3 py-1.5 rounded text-xs font-semibold cursor-pointer transition ${
                        !isKanban ? 'bg-[#1e3a6e] text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                      }`}
                    >
                      Lista
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setOsViewMode('PAINEL');
                        setActiveSubId('OS_PAINEL');
                      }}
                      className={`px-3 py-1.5 rounded text-xs font-semibold cursor-pointer transition ${
                        isKanban ? 'bg-[#1e3a6e] text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                      }`}
                    >
                      Painel
                    </button>
                    <ListRefreshButton
                      listing="serviceOrders"
                      loading={refreshingListing === 'serviceOrders'}
                      ariaLabel="Atualizar listagem de ordens de serviço"
                      onClick={() => void refreshErpListing('serviceOrders')}
                    />
                    <button
                      type="button"
                      data-testid="os-nova"
                      onClick={openNewServiceOrder}
                      className="px-3.5 py-2 rounded bg-[#1e3a6e] hover:bg-accent-hover text-white text-xs font-semibold cursor-pointer"
                    >
                      + Nova O.S.
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
                    <input
                      type="text"
                      value={osSearch}
                      onChange={(e) => setOsSearch(e.target.value)}
                      placeholder="Buscar O.S., cliente, equipamento ou S/N..."
                      className="px-3 py-1.5 rounded border border-slate-300 bg-white text-xs w-64"
                    />
                    <select
                      aria-label="Filtrar O.S. por Técnico"
                      value={osTechFilter}
                      onChange={(e) => setOsTechFilter(e.target.value)}
                      className="px-2.5 py-1.5 rounded border border-slate-300 bg-white text-xs text-slate-700"
                    >
                      <option value="TODOS">Técnico: Todos</option>
                      {techLoads.map((t) => (
                        <option key={t.key} value={t.key}>
                          {t.label}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label="Filtrar O.S. por Situação"
                      value={osStatusFilter}
                      onChange={(e) => setOsStatusFilter(e.target.value)}
                      className="px-2.5 py-1.5 rounded border border-slate-300 bg-white text-xs text-slate-700"
                    >
                      <option value="TODOS">Situação: Todas</option>
                      {osStatusOptions.map((st) => (
                        <option key={st} value={st}>
                          {st}
                        </option>
                      ))}
                    </select>
                    {(osSearch.trim() !== '' || osStatusFilter !== 'TODOS' || osTechFilter !== 'TODOS') && (
                      <button
                        type="button"
                        onClick={() => {
                          setOsSearch('');
                          setOsStatusFilter('TODOS');
                          setOsTechFilter('TODOS');
                        }}
                        className="px-1 py-1.5 text-slate-500 hover:text-slate-800 underline text-xs font-semibold cursor-pointer"
                      >
                        Limpar filtros
                      </button>
                    )}
                </div>

                {(osAlertsMain.length > 0 || osAlertsNoOs.length > 0) && (
                  <div className="rounded-md border border-amber-200 bg-amber-50 p-3 space-y-2" data-testid="os-alertas">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-amber-900">
                        O.S. a gerar: {osAlertsMain.filter((a) => a.status === 'ATRASADA').length} atrasada(s), {osAlertsMain.filter((a) => a.status === 'A_GERAR').length} nos próximos 7 dias
                        {osAlertsNoOs.length > 0 ? ` • ${osAlertsNoOs.length} contrato(s) ativo(s) sem O.S.` : ''}
                      </span>
                      {osAlertsNoOs.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setOsAlertsShowNoOs((v) => !v)}
                          className="text-[11px] font-semibold text-amber-900 underline cursor-pointer"
                        >
                          {osAlertsShowNoOs ? 'Ocultar contratos sem O.S.' : 'Ver contratos sem O.S.'}
                        </button>
                      )}
                    </div>
                    <ul className="space-y-1">
                      {[...osAlertsMain, ...(osAlertsShowNoOs ? osAlertsNoOs : [])].slice(0, 30).map((a) => (
                        <li key={`${a.key}-${a.status}`} className="flex flex-wrap items-center gap-2 text-[11px] text-slate-800 bg-white rounded border border-amber-100 px-2 py-1" data-testid={`os-alerta-${a.status}`}>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                              a.status === 'ATRASADA' ? 'bg-rose-100 text-rose-800' : a.status === 'A_GERAR' ? 'bg-amber-100 text-amber-900' : 'bg-slate-100 text-slate-700'
                            }`}
                          >
                            {a.status === 'ATRASADA' ? `Atrasada ${Math.abs(a.daysToDue)} dia(s)` : a.status === 'A_GERAR' ? (a.daysToDue === 0 ? 'Gerar hoje' : `Gerar em ${a.daysToDue} dia(s)`) : 'Sem O.S.'}
                          </span>
                          <span className="font-semibold">{a.companyName}</span>
                          {a.companyCnpj && <span className="font-mono text-slate-500">{a.companyCnpj}</span>}
                          <span className="text-slate-600">
                            Período {a.periodStart} a {a.periodEnd} • gerar até {a.dueDate} • {SERVICE_ORDER_RECURRENCE_LABEL[a.recurrence]}
                            {a.lastOrderCode ? ` • última O.S. #${a.lastOrderCode}` : ''}
                            {a.contractNumber ? ` • contrato ${a.contractNumber}` : ''}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleGenerateFromAlert(a)}
                            data-testid="os-alerta-gerar"
                            className="ml-auto px-2 py-0.5 rounded bg-[#1e3a6e] hover:bg-accent-hover text-white text-[10px] font-semibold cursor-pointer"
                          >
                            {a.lastOrderId ? 'Gerar (duplicar última)' : 'Gerar O.S.'}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {isKanban ? (
                  <div className="grid grid-cols-1 md:grid-cols-3 xl:grid-cols-5 gap-3" data-testid="os-kanban">
                    {kanbanCols.map((col) => {
                      const cards = osColumns[col.status];
                      return (
                        <div
                          key={col.status}
                          data-testid={`os-kanban-col-${col.status}`}
                          onDragOver={(e) => {
                            if (!osDragId) return;
                            e.preventDefault();
                            if (osDragOverCol !== col.status) setOsDragOverCol(col.status);
                          }}
                          onDragLeave={() => setOsDragOverCol((c) => (c === col.status ? null : c))}
                          onDrop={(e) => {
                            e.preventDefault();
                            const id = osDragId || e.dataTransfer.getData('text/plain');
                            setOsDragId(null);
                            setOsDragOverCol(null);
                            const dragged = serviceOrders.find((o) => o.id === id);
                            if (dragged && normalizeServiceOrderStatus(dragged.status) !== col.status) {
                              void handleChangeServiceOrderStatus(dragged, col.status);
                            }
                          }}
                          className={`rounded-md border p-3 space-y-2.5 ${
                            osDragOverCol === col.status ? 'border-[#1e3a6e] bg-blue-50' : 'border-slate-200 bg-slate-50'
                          }`}
                        >
                          <div className="flex items-center justify-between pb-2 border-b border-slate-200">
                            <span className="text-xs font-semibold text-slate-900">{col.title}</span>
                            <span className="px-2 py-0.5 rounded bg-white border text-[10px] font-semibold text-slate-700">
                              {cards.length}
                            </span>
                          </div>
                          <div className="space-y-2.5 min-h-[40px]">
                            {cards.map((os) => {
                              const quick = kanbanQuickAction(os.status);
                              return (
                              <div
                                key={os.id}
                                draggable
                                data-testid={`os-card-${os.code}`}
                                onDragStart={(e) => {
                                  setOsDragId(os.id);
                                  e.dataTransfer.setData('text/plain', os.id);
                                  e.dataTransfer.effectAllowed = 'move';
                                }}
                                onDragEnd={() => {
                                  setOsDragId(null);
                                  setOsDragOverCol(null);
                                }}
                                className="bg-white rounded border border-slate-200 p-3 shadow-2xs space-y-2 text-xs cursor-grab"
                              >
                                <div className="flex items-center justify-between">
                                  <span className="font-mono font-semibold text-[#1e3a6e]">O.S. #{os.code}</span>
                                  <span className="text-[10px] text-slate-500">
                                    SLA {os.priority || 'NORMAL'}
                                  </span>
                                </div>
                                <div className="font-semibold text-slate-900">{os.companyName}</div>
                                <div className="p-2 rounded bg-slate-50 border border-slate-100 text-[11px] space-y-0.5">
                                  {os.serviceType && (
                                    <div className="text-[10px] font-semibold uppercase text-[#1e3a6e]" data-testid="os-card-service-type">{os.serviceType}</div>
                                  )}
                                  <div className="font-semibold text-slate-800">
                                    {serviceOrderEquipmentSummary(os) || '—'}
                                  </div>
                                  <div className="font-mono text-[10px] text-slate-500">
                                    S/N: {os.serialNumber || '—'}
                                  </div>
                                  <div className="text-slate-600">{os.description}</div>
                                  {os.technicalReport && (
                                    <div className="text-slate-700 font-semibold pt-0.5">
                                      Laudo: {os.technicalReport}
                                    </div>
                                  )}
                                </div>
                                <div className="flex items-center justify-between text-[11px] text-slate-600">
                                  <span>Técnico: {os.technicianName}</span>
                                  <strong className="text-slate-900">{formatBRL(os.totalAmount)}</strong>
                                </div>
                                <select
                                  aria-label={`Situação da O.S. ${os.code}`}
                                  data-testid={`os-card-status-${os.code}`}
                                  value={normalizeServiceOrderStatus(os.status)}
                                  onChange={(e) => void handleChangeServiceOrderStatus(os, e.target.value)}
                                  className="w-full px-2 py-1 rounded border border-slate-300 bg-white text-[11px] text-slate-700"
                                >
                                  {osStatusOptions.map((st) => (
                                    <option key={st} value={st}>
                                      {st}
                                    </option>
                                  ))}
                                </select>
                                <div className="flex items-center justify-between gap-1 pt-1 border-t border-slate-100">
                                  {quick ? (
                                    <button
                                      type="button"
                                      data-testid={`os-card-quick-${os.code}`}
                                      onClick={() => void handleChangeServiceOrderStatus(os, quick.nextStatus)}
                                      className="px-2 py-1 rounded bg-[#1e3a6e] hover:bg-accent-hover text-white text-[10px] font-semibold cursor-pointer"
                                    >
                                      {quick.label}
                                    </button>
                                  ) : (
                                    <span className="text-[10px] text-slate-400">Entrada: {os.entryDate}</span>
                                  )}
                                  <div className="flex items-center gap-1">
                                    <button
                                      type="button"
                                      data-testid={`os-card-enviar-${os.code}`}
                                      onClick={() => handleEmailServiceOrder(os)}
                                      className="px-2 py-1 rounded border border-[#1e3a6e] bg-white hover:bg-blue-50 text-[#1e3a6e] text-[10px] font-semibold cursor-pointer"
                                    >
                                      Enviar
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setOsDuplicateSource(os)}
                                      className="px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-[10px] font-semibold cursor-pointer"
                                    >
                                      Duplicar
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => openEditServiceOrder(os)}
                                      className="px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-[10px] font-semibold cursor-pointer"
                                    >
                                      Editar
                                    </button>
                                  </div>
                                </div>
                              </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-slate-500 uppercase text-[10px] border-b">
                      <tr><th className="py-2 px-3">OS Nº</th><th className="py-2 px-3">Cliente</th><th className="py-2 px-3">Serviço / Equipamentos</th><th className="py-2 px-3">Técnico</th><th className="py-2 px-3">Entrada</th><th className="py-2 px-3">Situação</th><th className="py-2 px-3 text-right">Valor</th><th className="py-2 px-3 text-right">Ações</th></tr>
                    </thead>
                    <tbody className="divide-y">
                      {filteredOs.map((os) => (
                        <React.Fragment key={os.id}>
                        <tr className="hover:bg-slate-50">
                          <td className="py-2 px-3 font-mono font-semibold">#{os.code}</td>
                          <td className="py-2 px-3 font-semibold">{os.companyName}</td>
                          <td className="py-2 px-3">
                            {os.serviceType && <div className="text-[10px] font-semibold uppercase text-[#1e3a6e]" data-testid="os-row-service-type">{os.serviceType}</div>}
                            <div className="font-semibold text-slate-800">{serviceOrderEquipmentSummary(os) || os.description || '—'}</div>
                            <div className="font-mono text-[10px] text-slate-500">
                              S/N: {os.serialNumber || '—'}
                              {(os.items || []).length > 0 ? ` • ${(os.items || []).length} item(ns)` : ''}
                            </div>
                          </td>
                          <td className="py-2 px-3">{os.technicianName}</td>
                          <td className="py-2 px-3">{os.entryDate}</td>
                          <td className="py-2 px-3">
                            <select
                              aria-label={`Situação da O.S. ${os.code}`}
                              data-testid={`os-row-status-${os.code}`}
                              value={normalizeServiceOrderStatus(os.status)}
                              onChange={(e) => void handleChangeServiceOrderStatus(os, e.target.value)}
                              className="px-2 py-0.5 rounded border border-slate-300 bg-white text-slate-800 text-[11px] font-semibold"
                            >
                              {osStatusOptions.map((st) => (
                                <option key={st} value={st}>
                                  {st}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="py-2 px-3 text-right font-semibold">{formatBRL(os.totalAmount)}</td>
                          <td className="py-2 px-3 text-right space-x-1">
                            <button
                              type="button"
                              data-testid={`os-row-duplicar-${os.code}`}
                              onClick={() => setOsDuplicateSource(os)}
                              className="px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-semibold cursor-pointer"
                            >
                              Duplicar
                            </button>
                            <button
                              type="button"
                              onClick={() => openEditServiceOrder(os)}
                              className="px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-semibold cursor-pointer"
                            >
                              Editar
                            </button>
                            <button
                              type="button"
                              data-testid="os-pdf"
                              onClick={() => handleServiceOrderPdf(os)}
                              className="px-2.5 py-1 rounded bg-[#1e3a6e] hover:bg-accent-hover text-white text-[11px] font-semibold cursor-pointer"
                            >
                              PDF
                            </button>
                            <button
                              type="button"
                              data-testid="os-link"
                              onClick={() => handleCopyServiceOrderLink(os)}
                              className="px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-semibold cursor-pointer"
                            >
                              Link
                            </button>
                            <button
                              type="button"
                              data-testid="os-email"
                              onClick={() => handleEmailServiceOrder(os)}
                              title="Gera o PDF na hora, anexa e envia ao cliente; fica registrado no histórico"
                              className="px-2.5 py-1 rounded border border-[#1e3a6e] bg-white hover:bg-blue-50 text-[#1e3a6e] text-[11px] font-semibold cursor-pointer"
                            >
                              Enviar ao cliente
                            </button>
                            <button
                              type="button"
                              data-testid="os-historico"
                              onClick={() => setOsHistoryOpenId(osHistoryOpenId === os.id ? null : os.id)}
                              className="px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-semibold cursor-pointer"
                            >
                              Histórico ({(os.documentHistory || []).length})
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteCollectionRecord('serviceOrders', os.id, `O.S. #${os.code}`)}
                              className="px-2 py-1 rounded bg-rose-50 text-rose-700 border border-rose-200 text-[11px] font-semibold cursor-pointer"
                            >
                              Excluir
                            </button>
                          </td>
                        </tr>
                        {osHistoryOpenId === os.id && (
                          <tr data-testid="os-historico-linhas" className="bg-slate-50">
                            <td colSpan={8} className="py-2 px-3">
                              {(os.documentHistory || []).length === 0 ? (
                                <span className="text-[11px] text-slate-500">Nenhum PDF gerado ainda. Use o botão PDF para gerar e guardar no histórico.</span>
                              ) : (
                                <ul className="space-y-1">
                                  {[...(os.documentHistory || [])].reverse().map((h) => (
                                    <li key={h.id} className="flex flex-wrap items-center gap-2 text-[11px] text-slate-700">
                                      <span className="font-semibold text-[#1e3a6e]">{h.kind === 'ENVIADA' ? 'Enviada ao cliente' : 'Gerada'}</span>
                                      <span>{new Date(h.at).toLocaleString('pt-BR')}</span>
                                      <span>por {h.by}</span>
                                      {h.sentTo && h.sentTo.length > 0 && <span>para {h.sentTo.join(', ')}</span>}
                                      <button
                                        type="button"
                                        onClick={async () => {
                                          const doc = await fetchServiceOrderDocument(os.id);
                                          if (!doc.ok) {
                                            onShowToast(doc.error);
                                            return;
                                          }
                                          downloadServiceOrderPdfFromModel(doc.model, doc.fileName);
                                        }}
                                        className="underline font-semibold text-[#1e3a6e] cursor-pointer"
                                      >
                                        Baixar {h.fileName}
                                      </button>
                                      <a href={h.accessPath} target="_blank" rel="noreferrer" className="underline font-semibold text-[#1e3a6e]">
                                        Link de acesso
                                      </a>
                                    </li>
                                  ))}
                                </ul>
                              )}
                            </td>
                          </tr>
                        )}
                        </React.Fragment>
                      ))}
                    </tbody>
                  </table>
                )}
                {osEditor && (
                  <ServiceOrderEditorModal
                    key={osEditor.order.id}
                    title={osEditor.isNew ? 'Nova Ordem de Serviço (O.S.)' : `Editar O.S. #${osEditor.order.code}`}
                    order={osEditor.order}
                    isNew={osEditor.isNew}
                    companies={companies}
                    statusOptions={osStatusOptions}
                    contracts={rentalContracts}
                    onClose={() => setOsEditor(null)}
                    onSave={(values) => handleSaveServiceOrder(values, osEditor.isNew)}
                  />
                )}
                {osDuplicateSource && (
                  <ServiceOrderDuplicateModal
                    key={osDuplicateSource.id}
                    source={osDuplicateSource}
                    onClose={() => setOsDuplicateSource(null)}
                    onConfirm={(input) => handleDuplicateServiceOrder(osDuplicateSource, input)}
                  />
                )}
              </div>
            );
          })()}

          {activeSection === 'FINANCEIRO' && (
            <ErpFinanceiroAndBanksView
              activeSubId={activeSubId}
              onSelectSubId={(sub) => setActiveSubId(sub)}
              bankAccounts={bankAccounts}
              financialEntries={financialEntries}
              invoices={invoices}
              dashboardSummary={liveDashboard?.summary}
              companies={companies.map((c) => ({ id: c.id, name: c.name, cnpj: (c as unknown as { cnpj?: string | null }).cnpj ?? undefined }))}
              hideBalances={hideBalances}
              onRefresh={onRefresh}
              onRowsDeleted={afterRecordsDeleted}
              onRefreshFinancial={() => refreshErpListing('financialEntries')}
              refreshingFinancial={refreshingListing === 'financialEntries'}
              onRefreshBanks={() => refreshErpListing('bankAccounts')}
              refreshingBanks={refreshingListing === 'bankAccounts'}
              onRefreshInvoices={() => refreshErpListing('invoices')}
              refreshingInvoices={refreshingListing === 'invoices'}
              onShowToast={onShowToast}
              openCollectionEditor={openCollectionEditor as any}
              setGenericModal={setGenericModal}
              setEmailModalPayload={setEmailModalPayload}
              setSelectedInvoiceForPrint={setSelectedInvoiceForPrint}
              setShowNewInvoiceModal={setShowNewInvoiceModal}
            />
          )}

          {activeSection === 'DATA_HEALTH_ERP' && (
            <DataHealthTab

              contacts={contacts}
              companies={companies}
              erpData={erpData}
              systemScope="erp"
              initialScope="ERP"
              loading={false}
              onRefresh={onRefresh}
              onMergeDuplicate={async () => {}}
              onAutoClean={async () => null}
              onEnrichEntity={async () => {}}
              onNavigateToContact={() => {}}
              onNavigateToErpSection={(sec, subId) => {
                setActiveSection((sec as GestaoClickMenuSection) || 'CADASTROS');
                if (subId) setActiveSubId(subId);
              }}
            />
          )}

          {/* Relatórios: só o título até existirem relatórios (decisão do Marcéllo 02/11). Sem KPIs, sem administração. */}
          {activeSection === 'RELATORIOS' && reportsScreenAllowed && erpConfigAccess && (
            <div data-testid="relatorios-somente-titulo" className="bg-white rounded-md border border-slate-200 p-5">
              <h2 className="text-base font-semibold text-slate-900">
                {erpReportTitle(activeSubId)}
              </h2>
            </div>
          )}

          {/* Configurações: cada aba mostra só o próprio conteúdo (sem cabeçalho, KPIs nem banner repetidos). */}
          {activeSection === 'CONFIGURACOES' && cfgScreenAllowed && (
            <div className="bg-white rounded-md border border-slate-200 p-5 space-y-4">
              {activeSubId === 'CFG_LOGS' && (
                <p data-testid="status-integracao-gestaoclick" className="text-xs font-semibold text-slate-600">
                  Integração STI HUB ERP: loja {gestaoClickConfig.storeName || 'Matriz'} • {gestaoClickConfig.mcpStatus === 'OFFLINE' ? 'desconectada' : gestaoClickConfig.mcpStatus === 'NOT_CONFIGURED' ? 'não configurada' : 'conectada'}
                </p>
              )}
              {activeSubId === 'CFG_ORCAMENTO_OBS' ? (
                <ProposalNoteDefaultsPage onShowToast={onShowToast} />
              ) : rbacState && (
                <div>
                  <StiHubAdminRbacPanel
                    access={erpConfigAccess}
                    hideTopBanner
                    rbacState={rbacState}
                    emailTemplates={emailTemplates}
                    initialSubView={
                      activeSubId === 'CFG_EMPRESA' || activeSubId === 'CFG_LOJAS' || activeSubId === 'CFG_MARCA'
                        ? 'COMPANY_EMITTER'
                        : activeSubId === 'CFG_CERTIFICADO'
                          ? 'CERTIFICATE_A1'
                        : activeSubId === 'CFG_GERAIS'
                          ? 'ERP_GENERAL_SETTINGS'
                        : activeSubId === 'CFG_PLANO'
                          ? 'CERTIFICATE_SERIES'
                          : activeSubId === 'CFG_EMAILS' || activeSubId === 'CFG_AVISOS'
                            ? 'EMAIL_TEMPLATES'
                            : activeSubId === 'CFG_CHECKLIST'
                              ? 'MIGRATION_CHECKLIST'
                              : activeSubId === 'CFG_LOGS'
                                ? 'DAILY_SYNC_LOGS'
                                : activeSubId === 'CFG_MCP'
                                  ? 'MCP_INTEGRATIONS'
                                  : activeSubId === 'CFG_APPS'
                                    ? 'CONNECTED_APPS'
                                    : 'USERS_RBAC'
                    }
                    activeUser={activeUser}
                    onSelectActiveUser={onSelectActiveUser}
                    onRefresh={onRefresh}
                    onShowToast={onShowToast}
                    singleView={isDedicatedCfgScreen}
                    numberingBase={erpNumberingBase}
                    onOpenErpCertificate={() => setActiveSubId('CFG_CERTIFICADO')}
                  />
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {cannotDeleteText && (
        <CannotDeleteModal text={cannotDeleteText} onClose={() => setCannotDeleteText(null)} />
      )}
      {emailModalPayload && (
        <ClientEmailComposerModal
          payload={emailModalPayload}
          onClose={() => setEmailModalPayload(null)}
          onSentSuccess={(msg) => {
            onShowToast(msg);
            void onRefresh();
          }}
        />
      )}
      {editingProposal && (
        <ProposalEditModal
          key={editingProposal.id}
          proposal={editingProposal}
          onClose={() => {
            setEditingProposal(null);
            setIsCreatingProposalModal(false);
          }}
          onSave={handleSaveEditedProposal}
          canAccessCrm={canAccessCrm}
          onOpenLinkedDeal={onOpenLinkedDeal}
          onCustomerCreated={async (created) => {
            recordUpsertedCompany(created);
            await onRefresh();
          }}
          onGenerateContract={(prop) => openGenerateContractFromProposal(prop)}
          onShowToast={onShowToast}
          catalog={catalog}
          companies={companies}
          contacts={contacts}
          deals={deals}
          isNew={isCreatingProposalModal}
          focusField={proposalEditorFocus}
          onGenerateCopy={isCreatingProposalModal ? undefined : (current) => { void handleDuplicateProposal(current); }}
        />
      )}
      {rowBillingPreviewContract && (
        <ReceiptDraftPreviewModal
          contract={rowBillingPreviewContract}
          options={{ competenceMonth: '11/2026' }}
          existingInvoicesCount={invoices.length}
          onClose={() => setRowBillingPreviewContract(null)}
          onFinalize={() => handleGenerateContractInvoice(rowBillingPreviewContract.id)}
          finalizeLabel="Finalizar faturamento (emitir fatura / recibo)"
        />
      )}
      {editingContract && (
        <ContractEditModal
          key={editingContract.id}
          contract={editingContract}
          catalog={catalog}
          invoices={invoices}
          initialTab={editingContractTab}
          readOnly={editingContractReadOnly}
          onClose={() => setEditingContract(null)}
          onSave={async (updated) => { await handleSaveEditedContract(updated); }}
          onDelete={(ctr) => handleDeleteContract(ctr, { alreadyConfirmed: true })}
          deleteInUse={isRecordInUse('rentalContract', { id: editingContract.id, contractNumber: editingContract.contractNumber })}
          deleteUsageText={usageTextFor('rentalContract', { id: editingContract.id, contractNumber: editingContract.contractNumber })}
          onGenerateInvoice={handleGenerateContractInvoice}
          onGenerateRemessaNfe={handleGenerateRemessaNfe}
          onOpenPartialReturn={(ctr) => setPartialReturnModalContract(ctr)}
          onShowToast={onShowToast}
        />
      )}
      {editingInvoice && (
        <InvoiceEditModal
          invoice={editingInvoice}
          onClose={() => setEditingInvoice(null)}
          onSave={handleSaveEditedInvoice}
        />
      )}
      {genericModal && (
        <GenericRecordEditModal
          title={genericModal.title}
          initialValues={genericModal.initialValues}
          fields={genericModal.fields}
          readOnly={genericModal.readOnly}
          onClose={() => setGenericModal(null)}
          onSave={genericModal.onSave}
          onDelete={genericModal.onDelete}
          deleteInUse={genericModal.deleteInUse}
          deleteUsageText={genericModal.deleteUsageText}
        />
      )}

      {editingCustomerModal && (
        <GestaoClickCompanyModal
          key={editingCustomerModal.isNew ? 'new-erp-customer' : (editingCustomerModal.company?.id || 'edit-erp-customer')}
          company={editingCustomerModal.company}
          isNew={editingCustomerModal.isNew}
          readOnly={editingCustomerModal.readOnly}
          onClose={() => setEditingCustomerModal(null)}
          onSave={async (payload) => {
            const compId = editingCustomerModal.company?.id;
            const res = await fetch(
              compId && !editingCustomerModal.isNew
                ? `/api/companies/${encodeURIComponent(compId)}`
                : '/api/companies',
              {
                method: compId && !editingCustomerModal.isNew ? 'PATCH' : 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
              }
            );
            if (res.ok) {
              const j = await res.json();
              if (j.data) recordUpsertedCompany(j.data);
            }
            setEditingCustomerModal(null);
            onShowToast(
              editingCustomerModal.isNew
                ? `Cliente ${payload.name} cadastrado com sucesso!`
                : `Cliente ${payload.name} atualizado com sucesso!`
            );
            await onRefresh();
          }}
          deleteInUse={
            editingCustomerModal.company
              ? isRecordInUse('company', { id: editingCustomerModal.company.id, name: editingCustomerModal.company.name, cnpj: editingCustomerModal.company.cnpj })
              : false
          }
          deleteUsageText={
            editingCustomerModal.company
              ? usageTextFor('company', { id: editingCustomerModal.company.id, name: editingCustomerModal.company.name, cnpj: editingCustomerModal.company.cnpj })
              : undefined
          }
          onDelete={
            editingCustomerModal.company?.id && !editingCustomerModal.isNew
              ? async (companyId: string) => {
                  const company = editingCustomerModal.company;
                  const ref = { id: companyId, name: company?.name, cnpj: company?.cnpj };
                  if (blockDeleteIfUsed('company', ref)) return;
                  const outcome = await requestDelete(`/api/companies/${encodeURIComponent(companyId)}`, 'Não foi possível excluir o cliente.');
                  if (!outcome.ok) {
                    if (outcome.kind === 'in_use') setCannotDeleteText(outcome.message);
                    else onShowToast(outcome.message);
                    throw new Error(outcome.message);
                  }
                  recordDeletedCompany(companyId);
                  setEditingCustomerModal(null);
                  onShowToast(`Cliente ${editingCustomerModal.company?.name || ''} excluído após confirmação.`);
                  await onRefresh();
                  await onRefreshCompanies?.();
                }
              : undefined
          }
        />
      )}

      {editingProductModal && (
        <GestaoClickProductEditModal
          item={editingProductModal.item}
          isNew={editingProductModal.isNew}
          suppliers={suppliers}
          onClose={() => setEditingProductModal(null)}
          onShowToast={onShowToast}
          onSave={async (payload) => {
            const itemId = editingProductModal.item.id;
            const res = await fetch(
              itemId && !editingProductModal.isNew
                ? `/api/erp/catalog/${encodeURIComponent(itemId)}`
                : '/api/erp/catalog',
              {
                method: itemId && !editingProductModal.isNew ? 'PATCH' : 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
              }
            );
            if (res.ok) {
              const j = await res.json();
              if (j.data) recordUpsertedCatalogItem(j.data);
            }
            setEditingProductModal(null);
            onShowToast(
              editingProductModal.isNew
                ? `Produto ${payload.gestaoClickCode} cadastrado no catálogo!`
                : `Produto ${payload.gestaoClickCode} atualizado com sucesso!`
            );
            await onRefresh();
          }}
        />
      )}

      {partialReturnModalContract && (
        <PartialEquipmentReturnProRataModal
          contract={partialReturnModalContract}
          onClose={() => setPartialReturnModalContract(null)}
          onShowToast={onShowToast}
          onSuccess={async ({ contract: updatedCtr, returnNfe, proRataInvoice }) => {
            recordUpsertedContract(updatedCtr);
            if (returnNfe) recordUpsertedInvoice(returnNfe);
            if (proRataInvoice) recordUpsertedInvoice(proRataInvoice);
            setPartialReturnModalContract(null);
            onShowToast(
              `Devolução parcial e Rateio Pro-Rata aplicados ao contrato ${updatedCtr.contractNumber} (mantido ATIVO)! Novo valor mensal: ${formatBRL(updatedCtr.monthlyValue)}/mês.`
            );
            await onRefresh();
            if (proRataInvoice) {
              setSelectedInvoiceForPrint(proRataInvoice);
            }
          }}
        />
      )}

      {showBatchBillingModal && (
        <BatchRentalBillingAndEmailModal
          contracts={rentalContracts}
          initialSelectedIds={selectedContractIdsForBatch}
          onClose={() => setShowBatchBillingModal(false)}
          onShowToast={onShowToast}
          onSuccess={async ({ invoices: createdInvs, contracts: updatedCtrs, summaryText }) => {
            for (const inv of createdInvs) recordUpsertedInvoice(inv);
            for (const ctr of updatedCtrs) recordUpsertedContract(ctr);
            setShowBatchBillingModal(false);
            onShowToast(summaryText);
            await onRefresh();
          }}
        />
      )}

      {readjustModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-lg border border-slate-300 shadow-2xl max-w-lg w-full overflow-hidden">
            <div className="px-6 py-4 bg-accent text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <TrendingUp className="w-5 h-5 text-slate-200" />
                <div>
                  <span className="text-[10px] font-semibold uppercase text-slate-200 block">
                    Motor de Correção Monetária Anual — Seta Telecom
                  </span>
                  <h3 className="text-sm font-semibold">
                    Reajustar Contrato {readjustModal.contract.contractNumber}
                  </h3>
                </div>
              </div>
              <button type="button" onClick={() => setReadjustModal(null)} className="text-slate-300 hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleApplyReadjustmentSubmit} className="p-6 space-y-4 text-xs">
              <div className="p-3 rounded bg-slate-50 border border-slate-200 space-y-1">
                <div className="font-semibold text-slate-900">{readjustModal.contract.title}</div>
                <div className="text-slate-500">
                  Cliente: <strong>{readjustModal.contract.companyName}</strong> • Valor mensal atual:{" "}
                  <strong className="text-slate-900">{formatBRL(readjustModal.contract.monthlyValue)}/mês</strong>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Índice Econômico</label>
                  <select
                    value={readjustModal.index}
                    onChange={(e) => {
                      const nextIdx = e.target.value as "IPCA" | "IGP-M" | "FIXO" | "IST_ANATEL" | "IST_ANATEL";
                      const defaultPct = nextIdx === "IGP-M" ? "3.80" : nextIdx === "FIXO" ? "0.00" : "4.50";
                      setReadjustModal({ ...readjustModal, index: nextIdx, percentage: defaultPct });
                    }}
                    className="w-full px-3 py-2 rounded border border-slate-300 bg-white"
                  >
                    <option value="IPCA">IPCA (IBGE)</option>
                    <option value="IGP-M">IGP-M (FGV)</option>
                    <option value="FIXO">FIXO / Negociado</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Percentual Acumulado (%)</label>
                  <input
                    type="number"
                    step="0.01"
                    required
                    value={readjustModal.percentage}
                    onChange={(e) => setReadjustModal({ ...readjustModal, percentage: e.target.value })}
                    className="w-full px-3 py-2 rounded border border-slate-300 font-semibold text-slate-800"
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Observação / Memória de Cálculo</label>
                <input
                  type="text"
                  value={readjustModal.note}
                  onChange={(e) => setReadjustModal({ ...readjustModal, note: e.target.value })}
                  className="w-full px-3 py-2 rounded border border-slate-300"
                />
              </div>
              <div className="p-3.5 rounded bg-slate-50 border border-slate-200 flex items-center justify-between">
                <div>
                  <span className="text-[10px] font-semibold uppercase text-slate-800 block">
                    Novo valor mensal após reajuste (+{Number(readjustModal.percentage || 0).toFixed(2)}%)
                  </span>
                  <strong className="text-base font-semibold text-slate-800">
                    {formatBRL(Math.round(readjustModal.contract.monthlyValue * (1 + (Number(readjustModal.percentage) || 0) / 100) * 100) / 100)}/mês
                  </strong>
                </div>
                <div className="text-right text-[11px] text-slate-800">
                  <div>Anterior: {formatBRL(readjustModal.contract.monthlyValue)}</div>
                  <div>{readjustModal.contract.equipments.length} equipamento(s) reajustado(s)</div>
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t">
                <button type="button" onClick={() => setReadjustModal(null)} className="px-4 py-2 rounded border font-semibold cursor-pointer">
                  Cancelar
                </button>
                <button type="submit" className="px-5 py-2 rounded bg-[#1e3a6e] hover:bg-[#162d57] text-white font-semibold cursor-pointer">
                  Confirmar &amp; Aplicar Reajuste
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {rmaModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-lg border border-slate-300 shadow-2xl max-w-md w-full overflow-hidden">
            <div className="px-6 py-4 bg-[#1e3a6e] text-white flex items-center justify-between">
              <div>
                <span className="text-[10px] font-semibold uppercase text-slate-200 block">
                  Controle de Patrimônio &amp; Advance Replacement (RMA)
                </span>
                <h3 className="text-sm font-semibold">
                  Atualizar S/N — {rmaModal.contract.contractNumber}
                </h3>
              </div>
              <button type="button" onClick={() => setRmaModal(null)} className="text-slate-300 hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveRmaSubmit} className="p-6 space-y-3.5 text-xs">
              <div className="p-3 rounded bg-slate-50 border border-slate-200">
                <div className="font-semibold text-slate-900">
                  {rmaModal.contract.equipments[rmaModal.equipmentIdx]?.description}
                </div>
                <div className="text-slate-500">Cliente: {rmaModal.contract.companyName}</div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Número de Série (S/N) *</label>
                <input
                  type="text"
                  required
                  value={rmaModal.newSerialNumber}
                  onChange={(e) => setRmaModal({ ...rmaModal, newSerialNumber: e.target.value })}
                  className="w-full px-3 py-2 rounded border border-slate-300 font-mono text-slate-800"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Tag de Patrimônio Seta Telecom</label>
                <input
                  type="text"
                  value={rmaModal.newAssetTag}
                  onChange={(e) => setRmaModal({ ...rmaModal, newAssetTag: e.target.value })}
                  className="w-full px-3 py-2 rounded border border-slate-300 font-mono"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Status Físico do Equipamento</label>
                <select
                  value={rmaModal.newStatus}
                  onChange={(e) => setRmaModal({ ...rmaModal, newStatus: e.target.value as ErpAssetStatus })}
                  className="w-full px-3 py-2 rounded border border-slate-300 bg-white"
                >
                  <option value="EM_CLIENTE">EM CLIENTE (Ativo em Produção)</option>
                  <option value="MANUTENCAO_RMA">MANUTENÇÃO / RMA (Laboratório NOC)</option>
                  <option value="DEVOLVIDO">DEVOLVIDO (Retorno de Locação CFOP 5.909)</option>
                </select>
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t">
                <button type="button" onClick={() => setRmaModal(null)} className="px-4 py-2 rounded border font-semibold cursor-pointer">
                  Cancelar
                </button>
                <button type="submit" className="px-5 py-2 rounded bg-[#1e3a6e] hover:bg-[#162d57] text-white font-semibold cursor-pointer">
                  Salvar S/N
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: IMPRESSÃO / VISUALIZAÇÃO DE FATURA / RECIBO DE LOCAÇÃO OFICIAL */}
      {selectedInvoiceForPrint && (
        <div className="fixed inset-0 z-50 bg-slate-900/70 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-[6px] border border-[#cbd6e2] shadow-2xl max-w-3xl w-full overflow-hidden my-8">
            <div className="px-5 py-3 bg-white text-slate-800 border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-[#1e3a6e]" />
                <span className="font-semibold text-sm text-slate-900">
                  Espelho · {selectedInvoiceForPrint.documentNumber}
                </span>
              </div>
              <div className="flex items-center gap-2">
                {selectedInvoiceForPrint.documentType === 'FATURA_LOCACAO' && (
                  <>
                    <ProposalTemplateSelect
                      value={invoiceSheetTemplate}
                      onChange={(id) => {
                        setInvoiceSheetTemplate(id);
                        saveReceiptTemplateStyle(id);
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(selectedInvoiceForPrint.pixCopyPaste);
                        onShowToast('Código PIX Copia-e-Cola copiado!');
                      }}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
                    >
                      <Copy className="w-3.5 h-3.5" /> Copiar PIX
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => {
                    const linkedCtr = rentalContracts.find(
                      (c) =>
                        c.id === selectedInvoiceForPrint.rentalContractId ||
                        c.contractNumber === selectedInvoiceForPrint.contractNumber
                    );
                    downloadInvoicePdfOnDemand(selectedInvoiceForPrint, linkedCtr, 'PRINT', invoiceSheetTemplate);
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#1e3a6e] hover:bg-[#162b54] text-white text-xs font-semibold cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Imprimir
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const linkedCtr = rentalContracts.find(
                      (c) =>
                        c.id === selectedInvoiceForPrint.rentalContractId ||
                        c.contractNumber === selectedInvoiceForPrint.contractNumber
                    );
                    downloadInvoicePdfOnDemand(selectedInvoiceForPrint, linkedCtr, 'DOWNLOAD', invoiceSheetTemplate);
                  }}
                  className="px-3 py-1.5 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
                >
                  Baixar PDF
                </button>
                <button
                  type="button"
                  onClick={() => openIssuedInvoiceEmail(selectedInvoiceForPrint)}
                  className="px-3 py-1.5 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
                >
                  Enviar
                </button>
                {isIssuedInvoiceStatus(selectedInvoiceForPrint.status) && (
                <button
                  type="button"
                  onClick={() => { void handleGenerateInvoiceLink(selectedInvoiceForPrint); }}
                  className="px-3 py-1.5 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
                >
                  Gerar link
                </button>
                )}
                {!isIssuedInvoiceStatus(selectedInvoiceForPrint.status) && (
                <button
                  type="button"
                  onClick={() => {
                    const inv = selectedInvoiceForPrint;
                    setSelectedInvoiceForPrint(null);
                    setEditingInvoice(inv);
                  }}
                  className="px-3 py-1.5 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
                >
                  Editar
                </button>
                )}
                <button
                  type="button"
                  onClick={() => setSelectedInvoiceForPrint(null)}
                  className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {selectedInvoiceForPrint.documentType === 'FATURA_LOCACAO' ? (
              <div className="bg-slate-100 p-3">
                <iframe
                  title="Fatura / Recibo de Locação A4"
                  data-testid="rental-invoice-sheet-preview"
                  srcDoc={buildStandaloneInvoiceHtml(
                    selectedInvoiceForPrint,
                    rentalContracts.find(
                      (c) =>
                        c.id === selectedInvoiceForPrint.rentalContractId ||
                        c.contractNumber === selectedInvoiceForPrint.contractNumber
                    ),
                    { templateStyle: invoiceSheetTemplate, embedded: true }
                  )}
                  className="w-full bg-white block border-0 rounded"
                  style={{ height: '78vh' }}
                />
              </div>
            ) : (
            <div className="p-6 space-y-5 text-xs text-slate-800">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-3 pb-4 border-t-4 border-t-[#1e3a6e] border-b border-slate-200">
                <div>
                  <div className="text-base font-semibold text-[#0d2b4e]">
                    {gestaoClickConfig.companyLegalName}
                  </div>
                  <div>CNPJ: {gestaoClickConfig.companyCnpj}</div>
                  <div data-testid="doc-issuer-address">{defaultIssuerAddressLine()}</div>
                  <div>
                    Inscrição Municipal: {gestaoClickConfig.municipalRegistration} • IE:{' '}
                    {gestaoClickConfig.stateRegistration}
                  </div>
                  <div className="text-slate-500">
                    Regime Tributário: {selectedInvoiceForPrint.taxBreakdown.taxRegime}
                  </div>
                </div>
                <div className="text-right">
                  <div className="inline-block px-2 py-0.5 rounded bg-blue-50 border border-blue-200 text-[10px] font-semibold uppercase text-[#1e3a6e]">
                    {(selectedInvoiceForPrint.documentType as string) === 'FATURA_LOCACAO'
                      ? 'FATURA / RECIBO DE LOCAÇÃO'
                      : selectedInvoiceForPrint.documentType === 'NFSE_SERVICO'
                        ? 'NOTA FISCAL DE SERVIÇOS ELETRÔNICA (NFS-e PADRÃO NACIONAL)'
                        : selectedInvoiceForPrint.documentType === 'NFE_VENDA_PRODUTO'
                          ? 'DANFE — NF-e DE VENDA DE MERCADORIA / EQUIPAMENTO (MOD. 55)'
                          : selectedInvoiceForPrint.documentType === 'NFCE_CONSUMIDOR'
                            ? 'DANFE NFC-e — NOTA FISCAL DE CONSUMIDOR ELETRÔNICA (MOD. 65)'
                            : selectedInvoiceForPrint.documentType === 'NFCOM_TELECOM'
                              ? 'NFCom MODELO 62 — SERVIÇOS DE COMUNICAÇÃO MULTIMÍDIA (SCM)'
                              : selectedInvoiceForPrint.documentType === 'NFE_IMPORTACAO'
                                ? 'DANFE — NF-e DE ENTRADA DE IMPORTAÇÃO (SEBRAE 4.01 • SIMPLES NACIONAL CSOSN 900)'
                                : 'DANFE — NF-e DE REMESSA EM LOCAÇÃO (MOD. 55 • CFOP 5.908)'}
                  </div>
                  <div className="text-lg font-semibold text-[#0d2b4e]">
                    Nº {selectedInvoiceForPrint.documentNumber}
                  </div>
                  <div>
                    Emissão: <strong>{selectedInvoiceForPrint.issueDate}</strong> • Vencimento:{' '}
                    <strong>{selectedInvoiceForPrint.dueDate}</strong>
                  </div>
                </div>
              </div>

              <div className="p-3.5 rounded-[4px] bg-white border border-slate-200 grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                  <span className="text-[10px] uppercase font-semibold text-slate-400 block">
                    Locatário / Tomador
                  </span>
                  <strong className="text-sm text-slate-900">
                    {selectedInvoiceForPrint.companyName}
                  </strong>
                  <div>CNPJ: {selectedInvoiceForPrint.companyCnpj}</div>
                </div>
                <div>
                  <span className="text-[10px] uppercase font-semibold text-slate-400 block">
                    Endereço &amp; Competência
                  </span>
                  <div>{selectedInvoiceForPrint.companyAddress}</div>
                  <div>
                    Competência: <strong>{selectedInvoiceForPrint.competenceMonth}</strong>
                  </div>
                  {selectedInvoiceForPrint.customDueRuleLabel && (
                    <div className="text-[11px] text-slate-500">
                      Regra de Vencimento: {selectedInvoiceForPrint.customDueRuleLabel}
                    </div>
                  )}
                </div>
              </div>

              <div className="p-3 rounded-[4px] bg-white border border-slate-200 grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                <div><span className="text-[10px] uppercase text-slate-400 font-semibold block">Contrato / Proposta</span><strong>{selectedInvoiceForPrint.contractNumber || '—'}</strong> • Prop: <strong>{selectedInvoiceForPrint.proposalNumber || '—'}</strong></div>
                <div><span className="text-[10px] uppercase text-slate-400 font-semibold block">NF Remessa / Prazo</span><strong>{selectedInvoiceForPrint.remessaNfeNumber || '—'}</strong> • {selectedInvoiceForPrint.contractTermLabel || '24 meses'}</div>
                <div><span className="text-[10px] uppercase text-slate-400 font-semibold block">Pedido do Cliente (PO)</span><strong>{selectedInvoiceForPrint.customerPurchaseOrderNumber || '—'}</strong></div>
                <div><span className="text-[10px] uppercase text-slate-400 font-semibold block">Boletim de Medição (BM)</span><strong>{selectedInvoiceForPrint.measurementNumber || '—'}</strong> ({selectedInvoiceForPrint.measurementPeriod || selectedInvoiceForPrint.competenceMonth})</div>
                <div><span className="text-[10px] uppercase text-slate-400 font-semibold block">Vendedor / Forma Pagto</span><strong>{selectedInvoiceForPrint.sellerName || 'Marcelo Mira'}</strong> • {selectedInvoiceForPrint.paymentMethodLabel || 'Boleto Inter'}</div>
                <div><span className="text-[10px] uppercase text-slate-400 font-semibold block">Centro de Custo</span><strong>{selectedInvoiceForPrint.costCenter || 'LOCAÇÃO DE EQUIPAMENTO'}</strong></div>
                <div><span className="text-[10px] uppercase text-slate-400 font-semibold block">Plano de Contas</span><strong>{selectedInvoiceForPrint.chartOfAccounts || 'Locação de equipamento'}</strong></div>
                <div><span className="text-[10px] uppercase text-slate-400 font-semibold block">Frete / Cidade Entrega</span><strong>{formatBRL(selectedInvoiceForPrint.freightValueBrl || 0)}</strong> ({selectedInvoiceForPrint.deliveryCity || 'São Paulo'})</div>
              </div>

              <div className="border border-slate-300 rounded-[4px] overflow-hidden">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-600 border-b border-slate-200 text-[10px] uppercase">
                    <tr>
                      <th className="py-2 px-3 font-semibold">Equipamento</th>
                      <th className="py-2 px-3 font-semibold">Nº de Série</th>
                      <th className="py-2 px-3 text-right font-semibold">Qtd.</th>
                      <th className="py-2 px-3 text-right font-semibold">Vlr. Unitário</th>
                      <th className="py-2 px-3 text-right font-semibold">Subtotal</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {selectedInvoiceForPrint.itemsDescription.map((it, idx) => (
                      <tr key={idx}>
                        <td className="py-2.5 px-3 font-semibold">{selectedInvoiceForPrint.documentType === 'FATURA_LOCACAO' ? receiptItemDescription(it.description) : it.description}</td>
                        <td className="py-2.5 px-3 font-mono">{it.serialNumber || '—'}</td>
                        <td className="py-2.5 px-3 text-right">{it.quantity}</td>
                        <td className="py-2.5 px-3 text-right">{formatBRL(it.unitValue)}</td>
                        <td className="py-2.5 px-3 text-right font-semibold">
                          {formatBRL(it.totalValue)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="p-3 rounded-[4px] bg-white border border-slate-200 space-y-1.5">
                <div className="font-semibold text-[#1e3a6e] uppercase text-[10px] tracking-wide">
                  Enquadramento tributário
                </div>
                <p className="text-slate-600 text-[11px] leading-snug">
                  {selectedInvoiceForPrint.taxBreakdown.legalExemptionNotice}
                </p>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 pt-1.5 border-t border-slate-200 text-[11px]">
                  <div>
                    ISSQN:{' '}
                    <strong>{formatBRL(selectedInvoiceForPrint.taxBreakdown.issAmount)}</strong> (
                    {selectedInvoiceForPrint.taxBreakdown.issRatePercent}%)
                  </div>
                  <div>
                    ICMS:{' '}
                    <strong>{formatBRL(selectedInvoiceForPrint.taxBreakdown.icmsAmount)}</strong> (
                    {selectedInvoiceForPrint.taxBreakdown.icmsRatePercent}%)
                  </div>
                  <div>
                    PIS/COFINS:{' '}
                    <strong>
                      {formatBRL(
                        selectedInvoiceForPrint.taxBreakdown.pisAmount +
                          selectedInvoiceForPrint.taxBreakdown.cofinsAmount
                      )}
                    </strong>
                  </div>
                  <div>
                    Ret. IRRF / CSRF:{' '}
                    <strong>
                      {formatBRL(selectedInvoiceForPrint.taxBreakdown.totalWithheld)}
                    </strong>
                  </div>
                  <div>
                    Valor Líquido:{' '}
                    <strong className="text-sm text-[#0d2b4e]">
                      {formatBRL(selectedInvoiceForPrint.netAmount)}
                    </strong>
                  </div>
                </div>
                <div className="text-[10px] text-slate-600 font-mono flex flex-wrap gap-3">
                  <span>CFOP: <strong>{selectedInvoiceForPrint.cfop || "N/A"}</strong></span>
                  <span>CST ICMS: <strong>{selectedInvoiceForPrint.cstIcms || "N/A"}</strong></span>
                  <span>CST PIS/COFINS: <strong>{selectedInvoiceForPrint.cstPisCofins || "01"}</strong></span>
                </div>
              </div>

              {selectedInvoiceForPrint.productNfe && (
                  <div className="p-3 rounded-[4px] bg-white border border-slate-200 space-y-1.5" data-testid="nfe-dados-adicionais">
                    <div className="font-semibold text-[#1e3a6e] uppercase text-[10px] tracking-wide">
                      Dados adicionais — Informações complementares
                    </div>
                    <p className="text-[11px] text-slate-700 leading-snug whitespace-pre-wrap">
                      {productNfeComplementaryFromStored(selectedInvoiceForPrint.productNfe)}
                    </p>
                  </div>
              )}

              <div className="p-3 rounded-[4px] bg-white border border-slate-200 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[#1e3a6e] uppercase text-[10px] tracking-wide">
                    Pagamento — Boleto e Pix
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(selectedInvoiceForPrint.pixCopyPaste);
                      onShowToast('Código PIX Copia-e-Cola copiado!');
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-semibold cursor-pointer"
                  >
                    <Copy className="w-3 h-3" /> Copiar PIX
                  </button>
                </div>
                <div className="font-mono text-xs bg-slate-50 p-2 rounded border border-slate-200">
                  <strong>Linha Digitável Boleto:</strong>{' '}
                  {selectedInvoiceForPrint.boletoDigitableLine}
                </div>
                <div className="font-mono text-[11px] bg-slate-50 p-2 rounded border border-slate-200 break-all">
                  <strong>PIX Copia e Cola:</strong> {selectedInvoiceForPrint.pixCopyPaste}
                </div>
              </div>
            </div>
            )}
          </div>
        </div>
      )}

      {/* MODAL: ESPELHO DA NOTA FISCAL DE COMPRA / ENTRADA (CFOP 1.551 / 1.102) */}
      {selectedPurchaseForPrint && (
        <div className="fixed inset-0 z-50 bg-slate-900/70 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-[6px] border border-[#cbd6e2] shadow-2xl max-w-2xl w-full overflow-hidden my-8">
            <div className="px-6 py-4 bg-accent text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Receipt className="w-5 h-5 text-slate-600" />
                <span className="font-semibold text-sm">
                  Espelho de Escrituração — NF-e de Entrada Nº {selectedPurchaseForPrint.nfeNumber} (Compra #{selectedPurchaseForPrint.code})
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="px-3 py-1.5 rounded bg-[#1e3a6e] text-white text-xs font-semibold cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5 inline mr-1" /> Imprimir Espelho
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedPurchaseForPrint(null)}
                  className="p-1 text-slate-300 hover:text-white cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>
            <div className="p-6 space-y-4 text-xs text-slate-800">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3.5 rounded bg-slate-50 border border-slate-200">
                <div>
                  <span className="text-[10px] uppercase font-semibold text-slate-400 block">Fornecedor Emitente</span>
                  <strong className="text-sm text-slate-900">{selectedPurchaseForPrint.supplierName}</strong>
                  <div className="font-mono">CNPJ: {selectedPurchaseForPrint.supplierCnpj || "68.993.641/0008-02"}</div>
                </div>
                <div>
                  <span className="text-[10px] uppercase font-semibold text-slate-400 block">Destinatário (Entrada Seta Telecom)</span>
                  <strong className="text-sm text-slate-900">{gestaoClickConfig.companyLegalName}</strong>
                  <div className="font-mono">CNPJ: {gestaoClickConfig.companyCnpj} • IE: {gestaoClickConfig.stateRegistration}</div>
                </div>
              </div>

              <div className="p-3.5 rounded bg-slate-50 border border-slate-200 space-y-1">
                <div className="font-semibold text-slate-800 uppercase text-[11px]">
                  Classificação Fiscal de Entrada &amp; Crédito Tributário
                </div>
                <div>
                  <strong>CFOP de Entrada:</strong>{" "}
                  <span className="font-mono">{selectedPurchaseForPrint.cfopEntrada || "1.551 — Compra de bem para o Ativo Imobilizado (Locação)"}</span>
                </div>
                <div>
                  <strong>Centro de Custo:</strong> {selectedPurchaseForPrint.costCenter || "CC-201 • CAPEX Ativos para Locação"}
                </div>
                <div>
                  <strong>Chave de Acesso NF-e:</strong>{" "}
                  <span className="font-mono">{selectedPurchaseForPrint.nfeAccessKey || "3526 1068 9936 4100 0802 5500 1000 0097 5910 0097 5904"}</span>
                </div>
              </div>

              <div className="p-3.5 rounded border border-slate-200 bg-white">
                <span className="text-[10px] uppercase font-semibold text-slate-400 block mb-1">
                  Mercadorias / Ativos Imobilizados Escriturados
                </span>
                <p className="font-semibold text-slate-900">
                  {selectedPurchaseForPrint.itemsSummary || "Equipamentos de Telecomunicações, PABX IP e Terminais Gigabit para Parque de Locação"}
                </p>
              </div>

              <div className="grid grid-cols-3 gap-3 p-3.5 rounded bg-slate-50 border border-slate-200">
                <div>
                  <span className="text-[10px] uppercase font-semibold text-slate-800 block">Crédito ICMS</span>
                  <strong className="text-sm font-semibold text-slate-800">
                    {formatBRL(selectedPurchaseForPrint.icmsCreditAmount ?? Math.round(selectedPurchaseForPrint.totalAmount * 0.18 * 100) / 100)}
                  </strong>
                </div>
                <div>
                  <span className="text-[10px] uppercase font-semibold text-slate-800 block">Crédito PIS/COFINS</span>
                  <strong className="text-sm font-semibold text-slate-800">
                    {formatBRL(selectedPurchaseForPrint.pisCofinsCreditAmount ?? Math.round(selectedPurchaseForPrint.totalAmount * 0.0365 * 100) / 100)}
                  </strong>
                </div>
                <div className="text-right">
                  <span className="text-[10px] uppercase font-semibold text-slate-800 block">Total da NF-e de Entrada</span>
                  <strong className="text-base font-semibold text-slate-800">
                    {formatBRL(selectedPurchaseForPrint.totalAmount)}
                  </strong>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL GESTÃOCLICK: ALTERAR SITUAÇÃO + HISTÓRICO DE SITUAÇÕES E VERSÕES DA PROPOSTA */}
      {statusModalProposal && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto"
          onClick={() => setStatusModalProposal(null)}
        >
          <div
            className="bg-white rounded-lg border border-slate-200 shadow-2xl max-w-2xl w-full overflow-hidden my-8"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <h3 className="text-base font-semibold text-slate-900">Alterar situação</h3>
                <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-mono text-xs font-semibold">
                  Orçamento #{showCode(statusModalProposal)}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setStatusModalProposal(null)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer p-1"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Body */}
            <div className="p-6 space-y-5 text-xs text-slate-700 max-h-[78vh] overflow-y-auto">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#c7d2e8] bg-[#eef2fa] px-3 py-2">
                <span className="text-[#1e3a6e]">Link curto assinado da versão atual, para enviar ao cliente.</span>
                <button
                  type="button"
                  data-testid="status-modal-copy-client-link"
                  onClick={async () => {
                    const r = await copySignedProposalLink(statusModalProposal.id);
                    onShowToast(r.ok ? `Link do cliente copiado: ${r.url}` : r.error);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#1e3a6e] hover:bg-[#162b54] text-white text-xs font-semibold cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" />
                  Copiar link do cliente
                </button>
                <button
                  type="button"
                  data-testid="status-modal-copy-internal-link"
                  onClick={async () => {
                    const url = await copyInternalProposalLink(statusModalProposal.id);
                    onShowToast(`Versão contrato copiada: ${url}`);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#1e3a6e] bg-white text-[#1e3a6e] text-xs font-semibold cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" />
                  Copiar Versão contrato
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-800 mb-1.5">
                    Situação<span className="text-rose-600">*</span>
                  </label>
                  <select
                    value={statusModalSelectedStatus}
                    onChange={(e) => {
                      setStatusModalError(null);
                      setStatusModalSelectedStatus(
                        e.target.value as ErpCommercialProposal["status"]
                      );
                    }}
                    className="w-full px-3 py-2 rounded-md border border-slate-300 bg-white text-slate-900 focus:outline-none focus:border-slate-200"
                  >
                    {proposalStatusChoices(statusModalProposal.budgetType, statusModalSelectedStatus).map((opt) => (
                      <option
                        key={opt.value}
                        value={opt.value}
                        disabled={opt.value === 'CONVERTIDA_CONTRATO' && statusModalProposal.status !== 'CONVERTIDA_CONTRATO'}
                      >
                        {opt.value === 'CONVERTIDA_CONTRATO'
                          ? 'Convertida em contrato (só pelo aceite do cliente)'
                          : opt.value === 'APROVADA' && statusModalProposal.status !== 'APROVADA'
                            ? 'Aprovada (exige justificativa)'
                            : opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-800 mb-1.5">
                    Observação
                  </label>
                  <input
                    type="text"
                    value={statusModalObservation}
                    onChange={(e) => setStatusModalObservation(e.target.value)}
                    placeholder="Opcional: fica no histórico"
                    className="w-full px-3 py-2 rounded-md border border-slate-300 bg-white text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-slate-200"
                  />
                </div>
              </div>

              {statusModalSelectedStatus === "APROVADA" &&
                statusModalProposal.status !== "APROVADA" && (
                  <div className="space-y-2">
                    <label className="block text-xs font-semibold text-slate-800">
                      Justificativa da aprovação manual<span className="text-rose-600">*</span>
                      <span className="ml-1 font-normal text-slate-500">(mínimo de 10 caracteres)</span>
                    </label>
                    <textarea
                      value={statusModalJustification}
                      onChange={(e) => {
                        setStatusModalError(null);
                        setStatusModalJustification(e.target.value);
                      }}
                      rows={2}
                      maxLength={1000}
                      placeholder="Ex.: Cliente aceitou por telefone com o diretor em 30/10"
                      className="w-full px-3 py-2 rounded-md border border-slate-300 bg-white text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-slate-200"
                    />
                    <div className="p-3 rounded-md bg-slate-50 border border-slate-200 text-slate-800 flex items-center gap-2 text-[11px] font-semibold">
                      <CheckCircle2 className="w-4 h-4 text-slate-600 shrink-0" />
                      <span>
                        <strong>Aprovação manual</strong> (ex.: cliente aceitou por telefone): fica registrada com o seu
                        nome e a justificativa, mas <strong>não gera Contrato nem Fatura</strong>. A conversão em
                        contrato/faturamento acontece quando o cliente aceita pelo <strong>link assinado</strong> da
                        proposta{isRentalProposal(statusModalProposal) ? " (inclusive para locação)" : ""}. Só
                        administradores ou perfis com acesso total podem aprovar manualmente.
                      </span>
                    </div>
                  </div>
                )}

              {(statusModalProposal.status === "APROVADA" ||
                statusModalProposal.status === "CONVERTIDA_CONTRATO") &&
                statusModalSelectedStatus !== statusModalProposal.status && (
                  <div className="p-3 rounded-md bg-slate-50 border border-slate-200 text-slate-800 text-[11px] font-semibold">
                    Esta proposta já está aprovada/convertida: só um <strong>administrador</strong> pode mudar a
                    situação, e a mudança fica registrada na auditoria.
                  </div>
                )}

              {statusModalError && (
                <div
                  role="alert"
                  className="p-3 rounded-md bg-rose-50 border border-rose-200 text-rose-900 text-[11px] font-semibold"
                >
                  {statusModalError}
                </div>
              )}

              {/* Acordeão 1: Histórico de situações */}
              {(() => {
                const statusEntries =
                  Array.isArray(statusModalProposal.statusHistory) &&
                  statusModalProposal.statusHistory.length > 0
                    ? statusModalProposal.statusHistory
                    : [
                        {
                          id: "sh-fallback-1",
                          date: statusModalProposal.createdAt || new Date().toISOString(),
                          notes: "Orçamento cadastrado",
                          status: statusModalProposal.status,
                          statusLabel: getGestaoClickSituationSpec(statusModalProposal.status).label,
                          employeeName: statusModalProposal.sellerName || activeUser?.name || "Sistema STI-hub",
                        },
                      ];
                return (
                  <div className="border-t border-slate-200 pt-3">
                    <button
                      type="button"
                      onClick={() => setStatusModalHistoryOpen((prev) => !prev)}
                      className="w-full flex items-center justify-between py-1.5 text-left font-semibold text-slate-800 cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-2">
                        <History className="w-4 h-4 text-slate-600" />
                        <span>Histórico de situações</span>
                        <span className="px-1.5 py-0.5 rounded bg-slate-200 text-slate-800 text-[10px] font-semibold">
                          {statusEntries.length}
                        </span>
                      </span>
                      <ChevronRight
                        className={`w-4 h-4 text-slate-500 transition-transform ${
                          statusModalHistoryOpen ? "-rotate-90" : "rotate-90"
                        }`}
                      />
                    </button>

                    {statusModalHistoryOpen && (
                      <div className="mt-2 border border-slate-200 rounded-md overflow-hidden">
                        <table className="w-full text-left text-xs">
                          <thead className="bg-slate-100 text-slate-700 font-semibold border-b border-slate-200">
                            <tr>
                              <th className="py-2 px-3">Data</th>
                              <th className="py-2 px-3">Observação</th>
                              <th className="py-2 px-3">Situação</th>
                              <th className="py-2 px-3">Funcionário</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {statusEntries.map((entry) => {
                              const spec = getGestaoClickSituationSpec(entry.status);
                              const dateFormatted = entry.date.includes("T")
                                ? new Date(entry.date).toLocaleString("pt-BR")
                                : entry.date;
                              return (
                                <tr key={entry.id} className="hover:bg-slate-50/70">
                                  <td className="py-2.5 px-3 font-mono text-[11px] text-slate-700">
                                    {dateFormatted}
                                  </td>
                                  <td className="py-2.5 px-3 text-slate-700">{entry.notes}</td>
                                  <td className="py-2.5 px-3">
                                    <span
                                      className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded text-[11px] font-semibold ${spec.badgeClass}`}
                                    >
                                      <span className={`w-2 h-2 rounded-full ${spec.dotClass}`} />
                                      {entry.statusLabel || spec.label}
                                    </span>
                                  </td>
                                  <td className="py-2.5 px-3 text-slate-800 font-semibold">
                                    {entry.employeeName}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Acordeão 2: Versões anteriores */}
              {(() => {
                const versions: ErpProposalVersionEntry[] =
                  Array.isArray(statusModalProposal.versionHistory) &&
                  statusModalProposal.versionHistory.length > 0
                    ? [...statusModalProposal.versionHistory].sort((a, b) => b.version - a.version)
                    : [
                        {
                          version: statusModalProposal.version || 1,
                          versionLabel: `v${statusModalProposal.version || 1}.0`,
                          savedAt:
                            statusModalProposal.updatedAt ||
                            statusModalProposal.createdAt ||
                            new Date().toISOString(),
                          savedBy: activeUser?.name || "Sistema STI-hub",
                          changedFields: ["Versão Atual"],
                          changeSummary: "Versão atual da proposta comercial",
                          snapshot: buildSnapshotFromProposal(statusModalProposal),
                        },
                      ];
                const latestVer = versions[0]?.version || statusModalProposal.version || 1;

                return (
                  <div className="border-t border-slate-200 pt-3">
                    <button
                      type="button"
                      onClick={() => setStatusModalVersionsOpen((prev) => !prev)}
                      className="w-full flex items-center justify-between py-1.5 text-left font-semibold text-slate-800 cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-2">
                        <FileText className="w-4 h-4 text-[#1e3a6e]" />
                        <span>Versões anteriores</span>
                        <span className="px-2 py-0.5 rounded bg-slate-50 text-slate-800 border border-slate-200 text-[10px] font-semibold">
                          Versão Atual: Versão {latestVer} ({versions.length}{" "}
                          {versions.length === 1 ? "versão" : "versões"})
                        </span>
                      </span>
                      <ChevronRight
                        className={`w-4 h-4 text-slate-500 transition-transform ${
                          statusModalVersionsOpen ? "-rotate-90" : "rotate-90"
                        }`}
                      />
                    </button>

                    {statusModalVersionsOpen && (
                      <div className="mt-2 border border-slate-200 rounded-md overflow-hidden">
                        <table className="w-full text-left text-xs">
                          <thead className="bg-slate-100 text-slate-700 font-semibold border-b border-slate-200">
                            <tr>
                              <th className="py-2 px-3 w-32">Versão</th>
                              <th className="py-2 px-3 w-40">Data e responsável</th>
                              <th className="py-2 px-3">Valor</th>
                              <th className="py-2 px-3 text-right">Ações</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {versions.map((ver) => {
                              const isLatest = ver.version === latestVer;
                              const screenUrl = buildProposalVersionShortUrl(statusModalProposal.id, ver.version);
                              const pdfUrl = buildProposalVersionShortUrl(statusModalProposal.id, ver.version, {
                                autoPrint: true,
                              });
                              const snapProp = {
                                ...statusModalProposal,
                                ...(ver.snapshot || {}),
                              };
                              const amount = resolveProposalAmountDisplay(snapProp);
                              const itemsCount = (
                                ver.snapshot?.items ||
                                statusModalProposal.items ||
                                []
                              ).length;

                              return (
                                <tr
                                  key={`${ver.version}-${ver.savedAt}`}
                                  className={
                                    isLatest ? "bg-emerald-50/40" : "hover:bg-slate-50/70"
                                  }
                                >
                                  <td className="py-2.5 px-3">
                                    <div className="flex items-center gap-1.5">
                                      <span className="font-semibold text-[#1e3a6e]">
                                        Versão {ver.version}
                                      </span>
                                      {isLatest ? (
                                        <span className="px-1.5 py-0.5 rounded text-[9px] font-semibold bg-slate-100 text-slate-700">
                                          ATUAL
                                        </span>
                                      ) : (
                                        <span className="px-1.5 py-0.5 rounded bg-slate-200 text-slate-700 text-[9px] font-semibold">
                                          ANTERIOR
                                        </span>
                                      )}
                                    </div>
                                  </td>
                                  <td className="py-2.5 px-3 text-[11px] text-slate-600">
                                    <div className="font-semibold text-slate-800">
                                      {ver.savedAt
                                        ? new Date(ver.savedAt).toLocaleString("pt-BR")
                                        : "—"}
                                    </div>
                                    <div className="text-[10px] text-slate-500">
                                      {ver.savedBy || statusModalProposal.sellerName}
                                    </div>
                                  </td>
                                  <td className="py-2.5 px-3">
                                    <div className="font-semibold text-slate-800">
                                      {formatBRL(amount.amount)}{amount.suffix}
                                      {amount.showSetup && !amount.oneTime
                                        ? ` • ${proposalSetupFeeLabel(snapProp)}: ${formatBRL(amount.setupAmount)}`
                                        : ''}{" "}
                                      • {itemsCount} {itemsCount === 1 ? "item" : "itens"}
                                      {amount.oneTime ? "" : ` • ${snapProp.contractMonths ?? statusModalProposal.contractMonths}m`}
                                    </div>
                                    {displayProposalVersionSummary(ver.changeSummary) ? (
                                    <div className="text-[11px] text-slate-600">
                                      {displayProposalVersionSummary(ver.changeSummary)}
                                    </div>
                                    ) : null}
                                  </td>
                                  <td className="py-2.5 px-3 text-right">
                                    <div className="inline-flex flex-wrap items-center justify-end gap-1">
                                      <a
                                        href={screenUrl}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-[10px] font-semibold"
                                      >
                                        <ExternalLink className="w-3 h-3" />
                                        <span>Abrir</span>
                                      </a>
                                      <a
                                        href={pdfUrl}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-[10px] font-semibold"
                                      >
                                        <Printer className="w-3 h-3" />
                                        <span>Gerar PDF</span>
                                      </a>
                                      {!isLatest ? (
                                        <button
                                          type="button"
                                          disabled={savingProposalStatus}
                                          onClick={() =>
                                            handleRestoreProposalVersionFromModal(
                                              statusModalProposal,
                                              ver
                                            )
                                          }
                                          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-[10px] font-semibold cursor-pointer disabled:opacity-50"
                                        >
                                          <RefreshCw className="w-3 h-3" />
                                          <span>Restaurar</span>
                                        </button>
                                      ) : (
                                        <>
                                          <button
                                            type="button"
                                            data-testid="version-signed-link"
                                            title="Copia o short link assinado desta versão para o cliente (abre sem login)"
                                            onClick={async () => {
                                              const r = await copySignedProposalVersionLink(statusModalProposal.id, ver.version);
                                              onShowToast(r.ok ? `Link assinado da Versão ${ver.version} copiado (abre sem login).` : r.error);
                                            }}
                                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 text-[10px] font-semibold cursor-pointer"
                                          >
                                            <Copy className="w-3 h-3" />
                                            <span>Link cliente</span>
                                          </button>
                                          <span className="px-2 py-1 rounded bg-slate-50 text-slate-800 text-[10px] font-semibold">
                                            Ativa
                                          </span>
                                        </>
                                      )}
                                    </div>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                );
              })()}
            </div>

            {/* Footer idêntico ao GestãoClick */}
            <div className="px-6 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => setStatusModalProposal(null)}
                className="px-4 py-2 rounded-md border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold cursor-pointer"
              >
                Cancelar
              </button>

              <div className="flex items-center gap-2">
                <a
                  href={buildInternalProposalUrl(statusModalProposal)}
                  target="_blank"
                  rel="noreferrer"
                  className="px-3.5 py-2 rounded-md border border-slate-300 bg-white hover:bg-slate-100 text-[#1e3a6e] text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  Ver Proposta A4
                </a>
                <button
                  type="button"
                  disabled={savingProposalStatus}
                  onClick={handleConfirmChangeProposalStatus}
                  className="px-5 py-2 rounded-md hover:bg-[#11183b] text-xs font-semibold cursor-pointer disabled:opacity-50 bg-white border border-slate-300 text-slate-700 hover:bg-slate-50"
                >
                  {savingProposalStatus
                    ? "Salvando..."
                    : statusModalSelectedStatus === "APROVADA" && statusModalProposal.status !== "APROVADA"
                      ? "Aprovar manualmente"
                      : "Alterar"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: IMPRESSÃO DE PROPOSTA COMERCIAL */}
      {selectedProposalForPrint && (
        <div className="fixed inset-0 z-50 bg-slate-900/70 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-[6px] border border-[#cbd6e2] shadow-2xl max-w-3xl w-full overflow-hidden my-8">
            <div className="px-6 py-4 bg-[#1e293b] text-white flex items-center justify-between">
              <span className="font-semibold text-sm">
                Proposta Comercial Executiva — {selectedProposalForPrint.code}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="px-3 py-1.5 rounded-lg bg-[#1e3a6e] text-white text-xs font-semibold cursor-pointer"
                >
                  Imprimir PDF
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedProposalForPrint(null)}
                  className="p-1 text-slate-400 hover:text-white cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>
            <div className="p-6 space-y-4 text-xs text-slate-800">
              <div className="flex justify-between border-b pb-3">
                <div>
                  <h3 className="text-base font-semibold text-[#33475b]">SETA TELECOM LTDA</h3>
                  <p className="text-[11px] text-slate-500" data-testid="doc-issuer-address">{defaultIssuerAddressLine()}</p>
                  <p>CNPJ {gestaoClickConfig.companyCnpj}</p>
                  <p>Responsável Comercial: {selectedProposalForPrint.sellerName}</p>
                </div>
                <div className="text-right">
                  <div className="text-sm font-semibold">{selectedProposalForPrint.code}</div>
                  <div>Cliente: {selectedProposalForPrint.companyName}</div>
                  <div>CNPJ: {selectedProposalForPrint.companyCnpj}</div>
                </div>
              </div>
              <h4 className="text-sm font-semibold text-[#33475b]">
                {selectedProposalForPrint.title}
              </h4>
              <p className="text-[#516f90]">{selectedProposalForPrint.commercialNotes}</p>
              <p className="text-[#516f90]">
                <strong>Cláusulas técnicas e SLA:</strong>{' '}
                {displayProposalTechnicalClauses(selectedProposalForPrint)}
              </p>
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-[4px] flex justify-between items-center">
                {(() => {
                  const amount = resolveProposalAmountDisplay(selectedProposalForPrint);
                  return (
                    <>
                      <span className="font-semibold text-slate-800">
                        {amount.label}: {formatBRL(amount.amount)}{amount.suffix}
                        {amount.showSetup && !amount.oneTime
                          ? ` • ${proposalSetupFeeLabel(selectedProposalForPrint)}: ${formatBRL(amount.setupAmount)}`
                          : ''}
                      </span>
                      <span className="font-semibold text-slate-800 text-sm">
                        {amount.oneTime
                          ? `Total: ${formatBRL(amount.totalAmount)}`
                          : `Valor total (${selectedProposalForPrint.contractMonths} meses): ${formatBRL(amount.totalAmount)}`}
                      </span>
                    </>
                  );
                })()}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: NOVA PROPOSTA COMERCIAL */}
      {showNewProposalModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-[6px] border border-[#cbd6e2] shadow-2xl max-w-2xl w-full overflow-hidden my-8">
            <div className="px-6 py-4 bg-[#1e3a6e] text-white flex items-center justify-between">
              <div>
                <span className="text-[10px] font-semibold uppercase text-slate-200 block">
                  Seta Telecom • Orçamentos &amp; Propostas Comerciais
                </span>
                <h3 className="text-sm font-semibold">
                  Nova proposta comercial
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowNewProposalModal(false)}
                className="text-slate-300 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleCreateProposalSubmit} className="p-6 space-y-3.5 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-[#33475b] mb-1">
                    Cliente
                  </label>
                  <select
                    value={propCompanyId}
                    onChange={(e) => setPropCompanyId(e.target.value)}
                    className="w-full px-3 py-2 rounded-[4px] border border-[#cbd6e2] bg-white"
                  >
                    <option value="">-- Selecione um cliente cadastrado --</option>
                    {companies.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} {c.cnpj ? `(${c.cnpj})` : ''}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-[#33475b] mb-1">
                    Ou Digitar Nome / Razão Social Livremente
                  </label>
                  <input
                    type="text"
                    value={propCustomCompanyName}
                    onChange={(e) => setPropCustomCompanyName(e.target.value)}
                    placeholder="Opcional: digite se for cliente novo..."
                    className="w-full px-3 py-2 rounded-[4px] border border-[#cbd6e2]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold text-[#33475b] mb-1">CNPJ ou CPF do Cliente</label>
                  <input
                    type="text"
                    value={propCustomCnpj}
                    onChange={(e) => setPropCustomCnpj(e.target.value)}
                    placeholder="Ex: 18.236.120/0001-58"
                    className="w-full px-3 py-2 rounded-[4px] border border-[#cbd6e2]"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[#33475b] mb-1">Contato / Decisor</label>
                  <input
                    type="text"
                    value={propCustomContactName}
                    onChange={(e) => setPropCustomContactName(e.target.value)}
                    placeholder="Ex: Diretor de TI / Compras"
                    className="w-full px-3 py-2 rounded-[4px] border border-[#cbd6e2]"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[#33475b] mb-1">Executivo Seta Telecom</label>
                  <select
                    value={propSeller}
                    onChange={(e) => setPropSeller(e.target.value)}
                    className="w-full px-3 py-2 rounded-[4px] border border-[#cbd6e2] bg-white"
                  >
                    <option value="Marcelo Lopes Mira">Marcelo Lopes Mira</option>
                    <option value="Evelyn Ternero Seta Telecom">Evelyn Ternero Seta Telecom</option>
                    <option value="Michelle da Rocha">Michelle da Rocha</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-[#33475b] mb-1">
                    Produto ou serviço
                  </label>
                  <select
                    value={propSku}
                    onChange={(e) => {
                      setPropSku(e.target.value);
                      const found = catalog.find((c) => c.gestaoClickCode === e.target.value);
                      if (found) setPropUnitPrice(String(found.monthlyRentalPrice));
                    }}
                    className="w-full px-3 py-2 rounded-[4px] border border-[#cbd6e2] bg-white"
                  >
                    <option value="">-- Selecione um produto/serviço do catálogo --</option>
                    {catalog.map((c) => (
                      <option key={c.id} value={c.gestaoClickCode}>
                        {c.gestaoClickCode} — {c.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="block font-semibold text-[#33475b] mb-1">Qtd</label>
                    <input
                      type="number"
                      min={1}
                      value={propQty}
                      onChange={(e) => setPropQty(e.target.value)}
                      className="w-full px-2.5 py-2 rounded-[4px] border border-[#cbd6e2]"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-[#33475b] mb-1">Unitário (R$)</label>
                    <input
                      type="number"
                      min={0}
                      value={propUnitPrice}
                      onChange={(e) => setPropUnitPrice(e.target.value)}
                      className="w-full px-2.5 py-2 rounded-[4px] border border-[#cbd6e2]"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-[#33475b] mb-1">Prazo</label>
                    <select
                      value={propMonths}
                      onChange={(e) => setPropMonths(e.target.value)}
                      className="w-full px-2 py-2 rounded-[4px] border border-[#cbd6e2] bg-white"
                    >
                      <option value="12">12m</option>
                      <option value="24">24m</option>
                      <option value="36">36m</option>
                      <option value="48">48m</option>
                    </select>
                  </div>
                </div>
              </div>

              {/* Extra Items */}
              <div className="space-y-2 pt-2 border-t border-slate-200">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[#33475b]">Itens Adicionais da Proposta ({propExtraItems.length})</span>
                  <button
                    type="button"
                    onClick={() =>
                      setPropExtraItems((prev) => [
                        ...prev,
                        {
                          sku: `GC-ADD-${prev.length + 2}`,
                          description: 'Licença / Ramal Adicional ou Suporte NOC',
                          fiscalNature: 'LOCACAO_BENS_MOVEIS',
                          quantity: 1,
                          unitPrice: 850,
                        },
                      ])
                    }
                    className="px-2.5 py-1 rounded bg-slate-100 hover:bg-slate-200 text-xs font-semibold text-[#1e3a6e] cursor-pointer"
                  >
                    + Adicionar Outro Item
                  </button>
                </div>
                {propExtraItems.map((ext, i) => (
                  <div key={i} className="grid grid-cols-12 gap-2 items-center bg-slate-50 p-2 rounded border">
                    <input
                      type="text"
                      value={ext.description}
                      onChange={(e) => {
                        const copy = [...propExtraItems];
                        copy[i].description = e.target.value;
                        setPropExtraItems(copy);
                      }}
                      placeholder="Descrição do item"
                      className="col-span-6 px-2 py-1 rounded border bg-white"
                    />
                    <input
                      type="number"
                      min={1}
                      value={ext.quantity}
                      onChange={(e) => {
                        const copy = [...propExtraItems];
                        copy[i].quantity = Number(e.target.value) || 1;
                        setPropExtraItems(copy);
                      }}
                      className="col-span-2 px-2 py-1 rounded border bg-white"
                    />
                    <input
                      type="number"
                      min={0}
                      value={ext.unitPrice}
                      onChange={(e) => {
                        const copy = [...propExtraItems];
                        copy[i].unitPrice = Number(e.target.value) || 0;
                        setPropExtraItems(copy);
                      }}
                      className="col-span-3 px-2 py-1 rounded border bg-white"
                    />
                    <button
                      type="button"
                      onClick={() => setPropExtraItems((prev) => prev.filter((_, idx) => idx !== i))}
                      className="col-span-1 text-rose-600 hover:text-rose-800 flex justify-center cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold text-[#33475b] mb-1">Modalidade da Proposta</label>
                  <select
                    value={propModality}
                    onChange={(e) => setPropModality(e.target.value as "RENTAL" | "SERVICE" | "HYBRID")}
                    className="w-full px-3 py-2 rounded-[4px] border border-[#cbd6e2] bg-white"
                  >
                    <option value="RENTAL">Locação de Bens Móveis (0% ISS)</option>
                    <option value="SERVICE">Serviços Técnicos (LC 116)</option>
                    <option value="HYBRID">Híbrido (Locação + NOC)</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-[#33475b] mb-1">Índice Reajuste Anual</label>
                  <select
                    value={propReadjustmentIndex}
                    onChange={(e) => setPropReadjustmentIndex(e.target.value as "IPCA" | "IGP-M" | "FIXO" | "IST_ANATEL" | "IST_ANATEL")}
                    className="w-full px-3 py-2 rounded-[4px] border border-[#cbd6e2] bg-white"
                  >
                    <option value="IPCA">IPCA (IBGE)</option>
                    <option value="IGP-M">IGP-M (FGV)</option>
                    <option value="FIXO">FIXO</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-[#33475b] mb-1">S/N Pré-Alocado (Opcional)</label>
                  <input
                    type="text"
                    value={propSerialNumber}
                    onChange={(e) => setPropSerialNumber(e.target.value)}
                    placeholder="Ex: SN-SETA-99812A"
                    className="w-full px-3 py-2 rounded-[4px] border border-[#cbd6e2] font-mono"
                  />
                </div>
              </div>

              <div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-3">
                  <div>
                    <label className="block font-semibold text-[#33475b] mb-1">Prazo de Entrega</label>
                    <input
                      type="text"
                      value={propDeliveryForecast}
                      onChange={(e) => setPropDeliveryForecast(e.target.value)}
                      placeholder="Ex: 10 dias úteis após o aceite"
                      className="w-full px-3 py-2 rounded-[4px] border border-[#cbd6e2]"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-[#33475b] mb-1">SLA (Nível de Serviço)</label>
                    <select
                      value={propSlaTier}
                      onChange={(e) => setPropSlaTier(e.target.value)}
                      className="w-full px-3 py-2 rounded-[4px] border border-[#cbd6e2] bg-white text-[#1e3a6e]"
                    >
                      <option value="CORPORATIVO_8X5_NBD">SLA 8x5 NBD</option>
                      <option value="SLA_ESTENDIDO_6H">SLA Estendido 8x5 (Atend. até 6h úteis)</option>
                      <option value="SLA_PRIORITARIO_4H">SLA Prioritário (Atend. até 4h)</option>
                      <option value="NOC_24X7_CRITICO_2H">SLA Missão Crítica 24x7 (Atend. até 2h)</option>
                      <option value="SEM_SLA_AVULSO">Garantia Padrão (Sob Demanda)</option>
                      <option value="SEM_SLA_ESPECIFICO">Sem SLA específico</option>
                    </select>
                  </div>
                  <div>
                    <label className="block font-semibold text-[#33475b] mb-1">Condição de Pagamento &amp; Validade</label>
                <input
                  type="text"
                  value={propPaymentCondition}
                      onChange={(e) => setPropPaymentCondition(e.target.value)}
                      className="w-full px-3 py-2 rounded-[4px] border border-[#cbd6e2]"
                    />
                  </div>
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t">
                <button
                  type="button"
                  onClick={() => setShowNewProposalModal(false)}
                  className="px-4 py-2 rounded-[4px] border border-[#cbd6e2] font-semibold cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-[4px] bg-emerald-600 hover:bg-emerald-500 text-white font-semibold cursor-pointer"
                >
                  Criar proposta
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: EMITIR FATURA DE LOCAÇÃO / NFS-E / NF-E REMESSA */}
      {showNewInvoiceModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-[6px] border border-[#cbd6e2] shadow-2xl max-w-lg w-full overflow-hidden">
            <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between">
              <h3 className="text-sm font-semibold">
                Emitir Fatura de Locação / NFS-e / NF-e Remessa
              </h3>
              <button
                type="button"
                onClick={() => setShowNewInvoiceModal(false)}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleCreateInvoiceSubmit} className="p-6 space-y-3.5 text-xs">
              <div>
                <label className="block font-semibold text-[#33475b] mb-1">
                  Espécie de Documento Fiscal Brasileiro
                </label>
                <select
                  value={invDocType}
                  onChange={(e) => {
                    const dt = e.target.value as ErpFiscalDocumentType;
                    openNewInvoiceWithPreset(dt);
                  }}
                  className="w-full px-3 py-2 rounded-[4px] border border-[#cbd6e2] bg-white"
                >
                  <option value="FATURA_LOCACAO">
                    Fatura / Recibo de Locação de Bens Móveis (0% ISS — Súmula Vinculante 31 STF)
                  </option>
                  <option value="NFSE_SERVICO">
                    NFS-e Serviço Técnico TI/Telecom (LC 116 Item 01.07 + Ret. IRRF 1,5% / CSRF 4,65%)
                  </option>
                  <option value="NFE_REMESSA_LOCACAO">
                    NF-e Remessa de Bem p/ Contrato de Locação (CFOP 5.908 / 6.908)
                  </option>
                  <option value="NFE_VENDA_PRODUTO">
                    NF-e Venda de Mercadoria / Equipamento (Modelo 55 • CFOP 5.102 / 6.102)
                  </option>
                  <option value="NFCE_CONSUMIDOR">
                    NFC-e Nota Fiscal de Consumidor Final Balcão (Modelo 65 • CFOP 5.102)
                  </option>
                  <option value="NFCOM_TELECOM">
                    NFCom Modelo 62 — Serviço de Comunicação Multimídia (SCM Anatel • CFOP 5.303)
                  </option>
                </select>
              </div>

              <div>
                <label className="block font-semibold text-[#33475b] mb-1">
                  CFOP / Enquadramento da Operação
                </label>
                <input
                  type="text"
                  value={invCfop}
                  onChange={(e) => setInvCfop(e.target.value)}
                  className="w-full px-3 py-2 rounded-[4px] border border-[#cbd6e2] font-mono text-xs"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-[#33475b] mb-1">Razão Social Tomador</label>
                  <input
                    type="text"
                    required
                    value={invCompanyName}
                    onChange={(e) => setInvCompanyName(e.target.value)}
                    className="w-full px-3 py-2 rounded-[4px] border border-[#cbd6e2]"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[#33475b] mb-1">CNPJ</label>
                  <input
                    type="text"
                    required
                    value={invCompanyCnpj}
                    onChange={(e) => setInvCompanyCnpj(e.target.value)}
                    className="w-full px-3 py-2 rounded-[4px] border border-[#cbd6e2]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-[#33475b] mb-1">Valor Bruto (R$)</label>
                  <input
                    type="number"
                    required
                    min={1}
                    value={invGrossAmount}
                    onChange={(e) => setInvGrossAmount(e.target.value)}
                    className="w-full px-3 py-2 rounded-[4px] border border-[#cbd6e2]"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[#33475b] mb-1">Competência (MM/AAAA)</label>
                  <input
                    type="text"
                    value={invCompetence}
                    onChange={(e) => setInvCompetence(e.target.value)}
                    className="w-full px-3 py-2 rounded-[4px] border border-[#cbd6e2]"
                  />
                </div>
              </div>

              <div>
                <label className="block font-semibold text-[#33475b] mb-1">
                  Discriminação dos Equipamentos Locados / Serviços
                </label>
                <textarea
                  rows={2}
                  value={invDescription}
                  onChange={(e) => setInvDescription(e.target.value)}
                  className="w-full px-3 py-2 rounded-[4px] border border-[#cbd6e2]"
                />
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t">
                <button
                  type="button"
                  onClick={() => setShowNewInvoiceModal(false)}
                  className="px-4 py-2 rounded-[4px] border border-[#cbd6e2] font-semibold"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-[4px] bg-[#1e3a6e] text-white font-semibold"
                >
                  Emitir Documento Fiscal
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

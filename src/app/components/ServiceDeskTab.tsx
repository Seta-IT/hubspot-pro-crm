'use client';

import ListRefreshButton from './ListRefreshButton';
import { isSetaDeskFinancePipeline } from '../../db/setadesk-attachment-storage';
import {
  SETA_NOC_QUEUES,
  SETADESK_FIN_DEFAULT_QUEUE,
  queuesForPipeline,
  setaNocQueueLabel,
  sidebarQueueLabel,
  sidebarQueuesForPipeline,
  ticketMatchesQueue,
  ticketEffectiveQueue,
  ticketQueueLabel,
  visibleQueuesForPipeline,
} from '../lib/setadesk-queues';
import { computeRealtimeTicketSla, computeRealtimeTicketsAndKpis } from '../../modules/setadesk/sla';
import { buildTicketThread, type TicketThreadEmail } from '../../modules/setadesk/ticket-thread';
import { contactEmailForRead, displayContactEmail } from '../../modules/data-health/invented-contact-email';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Ticket,
  AlertTriangle,
  Clock,
  CheckCircle2,
  Plus,
  MessageSquare,
  Lock,
  Send,
  Search,
  LayoutGrid,
  List,
  Building2,
  User,
  ShieldAlert,
  Star,
  X,
  Wrench,
  Cpu,
  FileSignature,
  ExternalLink,
  Trash2,
  Timer,
  Radio,
  Menu,
  ChevronDown,
  ChevronRight,
  PanelLeftClose,
  LayoutDashboard,
} from 'lucide-react';
import {
  Company,
  Contact,
  Deal,
  ErpRentalContract,
  ErpServiceOrder,
  SetaDeskPipeline,
  ServiceTicket,
  TicketCategory,
  TicketChannel,
  TicketPriority,
  TicketSlaStatus,
  TicketStatus,
} from '../../db/types';
import { formatDateTimeBR, formatRelativeDays } from './ui-helpers';
import { displayTicketCommentBody, displayTicketCompanyCnpj, displayTicketDescription, displayTicketSubject, looksLikeCnpjOrAccountQuery, ticketMatchesSearch } from '../lib/setadesk-ticket-search';

/** E1: tamanho da pagina das listas de chamados na tela. */
const TICKET_LIST_PAGE_SIZE = 50;
import ClientEmailComposerModal, { ClientEmailInitialPayload } from './ClientEmailComposerModal';
import { ticketEmailRecipients } from '../lib/setadesk-email-recipients';

/** Caixas da Seta que nunca entram em "Para" ao responder um chamado. */
const SETA_OWN_MAILBOXES = [
  'suporte@setatelecom.com.br',
  'financeiro@setatelecom.com.br',
  'faturamento@setatelecom.com.br',
  'fiscal@setatelecom.com.br',
  'comercial@setatelecom.com.br',
];
import SentEmailAttachmentsList from './email/SentEmailAttachmentsList';
import DataHealthTab from './DataHealthTab';
import ServiceDeskTrashDialog from './ServiceDeskTrashDialog';
import {
  TICKET_TRASH_BUTTON_LABEL,
  TICKET_TRASH_BUTTON_TITLE,
  TICKET_TRASH_SIDEBAR_LABEL,
  ticketTrashConfirmText,
} from '../lib/setadesk-trash-copy';
import { ShieldCheck, Settings, Layers } from 'lucide-react';

export type TicketsViewMode =
  | 'KANBAN'
  | 'LIST'
  | 'COMPACT_GRID'
  | 'SLA_TIMELINE'
  | 'BY_QUEUE_TECH';

export const TICKETS_VIEW_MODES: Array<{ id: TicketsViewMode; label: string; shortLabel: string }> = [
  { id: 'KANBAN', label: 'Kanban', shortLabel: 'Kanban' },
  { id: 'LIST', label: 'Lista', shortLabel: 'Lista' },
  { id: 'COMPACT_GRID', label: 'Grade Compacta', shortLabel: 'Grade' },
  { id: 'SLA_TIMELINE', label: 'Linha do Tempo SLA (Urgência)', shortLabel: 'Linha SLA' },
  { id: 'BY_QUEUE_TECH', label: 'Por Fila / Responsável', shortLabel: 'Por Fila' },
];

export interface EnrichedServiceTicket extends ServiceTicket {
  contact?: Contact | null;
  company?: Company | null;
  deal?: Deal | null;
  contract?: ErpRentalContract | null;
  serviceOrder?: ErpServiceOrder | null;
  remainingResolutionMinutes?: number;
  remainingFirstResponseMinutes?: number;
  firstResponseMinutesTaken?: number | null;
  resolutionMinutesTaken?: number | null;
  emailMessages?: TicketThreadEmail[] | null;
}

export interface ServiceDeskKpis {
  totalTickets: number;
  openCount: number;
  criticalCount: number;
  onTrackCount: number;
  atRiskCount: number;
  breachedCount: number;
  slaComplianceRate: number;
  avgFirstResponseMinutes: number;
  avgResolutionMinutes?: number;
  avgCsat: number;
  firstResponseSamples?: number;
  resolutionSamples?: number;
  csatSamples?: number;
}

export { SETA_NOC_QUEUES, SETADESK_FIN_DEFAULT_QUEUE, setaNocQueueLabel } from '../lib/setadesk-queues';

interface ServiceDeskTabProps {
  tickets: EnrichedServiceTicket[];
  kpis: ServiceDeskKpis;
  contacts: Contact[];
  companies: Company[];
  rentalContracts?: ErpRentalContract[];
  serviceOrders?: ErpServiceOrder[];
  initialSelectedTicketId?: string | null;
  onClearInitialTicket?: () => void;
  /** 18/12 (Marcelo): item Configurações no menu lateral do Desk (mesmo destino do menu do CRM). */
  onOpenSettings?: () => void;
  initialMacroTab?: 'OPERATIONS' | 'DASHBOARD_CHAMADOS' | 'DATA_HEALTH_CHAMADOS';
  navigationTrigger?: number;
  /** Notifica a aba macro ativa (usado para "Definir como padrao" no header). */
  onMacroTabChange?: (tab: 'OPERATIONS' | 'DASHBOARD_CHAMADOS' | 'DATA_HEALTH_CHAMADOS') => void;
  openNewTicketTrigger?: number;
  onCreateTicket: (payload: {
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
  }) => Promise<void>;
  onUpdateTicket: (
    ticketIdOrKey: string,
    patch: Partial<ServiceTicket>
  ) => Promise<void>;
  /** Manda o chamado para a lixeira (soft delete; reason opcional). Nao apaga. */
  onDeleteTicket?: (ticketIdOrKey: string, reason?: string) => Promise<void>;
  onCreateOsFromTicket?: (
    ticketIdOrKey: string,
    payload?: { technicianName?: string; description?: string }
  ) => Promise<void>;
  onAddTicketComment: (
    ticketIdOrKey: string,
    payload: {
      author: string;
      authorRole: 'AGENT' | 'CUSTOMER';
      isInternal: boolean;
      body: string;
      newStatus?: TicketStatus;
    }
  ) => Promise<void>;
  onRefreshTickets?: () => Promise<boolean | void> | void;
}

const STATUS_COLUMNS: Array<{ id: TicketStatus; label: string; color: string }> = [
  { id: 'OPEN', label: 'Aberto', color: 'border-blue-400 bg-blue-50/40' },
  { id: 'IN_PROGRESS', label: 'Em Atendimento / Campo', color: 'border-amber-400 bg-amber-50/40' },
  {
    id: 'WAITING_CUSTOMER',
    label: 'Aguardando Cliente (SLA Pausado)',
    color: 'border-purple-400 bg-purple-50/40',
  },
  { id: 'RESOLVED', label: 'Resolvido / Concluído', color: 'border-emerald-400 bg-emerald-50/40' },
];

/** 17/12: no Financeiro/ADM as etapas falam de solicitação, não de atendimento em campo. */
const FIN_STATUS_COLUMNS: Array<{ id: TicketStatus; label: string; color: string }> = [
  { id: 'OPEN', label: 'Novas solicitações', color: 'border-blue-400 bg-blue-50/40' },
  { id: 'IN_PROGRESS', label: 'Em análise', color: 'border-amber-400 bg-amber-50/40' },
  { id: 'WAITING_CUSTOMER', label: 'Aguardando cliente', color: 'border-purple-400 bg-purple-50/40' },
  { id: 'RESOLVED', label: 'Concluídas', color: 'border-emerald-400 bg-emerald-50/40' },
];

/** Minutos em texto curto: "45 min", "3 h 20 min", "2 d 4 h". */
export function formatKpiMinutes(total: number): string {
  const m = Math.max(0, Math.round(total || 0));
  if (m < 60) return `${m} min`;
  if (m < 24 * 60) {
    const h = Math.floor(m / 60);
    const r = m % 60;
    return r ? `${h} h ${r} min` : `${h} h`;
  }
  const d = Math.floor(m / (24 * 60));
  const h = Math.floor((m % (24 * 60)) / 60);
  return h ? `${d} d ${h} h` : `${d} d`;
}

const PRIORITY_RANK: Record<string, number> = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };

/** Rotulo do status do chamado (o valor gravado continua o enum). */
export const TICKET_STATUS_LABEL: Record<string, string> = {
  OPEN: 'Aberto',
  IN_PROGRESS: 'Em atendimento',
  WAITING_CUSTOMER: 'Aguardando cliente',
  RESOLVED: 'Resolvido',
  CLOSED: 'Encerrado',
};

function computeLiveSlaCountdown(
  ticket: EnrichedServiceTicket,
  nowMs: number
): {
  slaStatus: TicketSlaStatus;
  label: string;
  shortLabel: string;
  badgeCls: string;
  slaResolutionDueAt: string;
  slaFirstResponseDueAt: string;
} {
  const sla = computeRealtimeTicketSla(ticket, new Date(nowMs));
  const formatDuration = (mins: number) => {
    const abs = Math.abs(Math.round(mins));
    const h = Math.floor(abs / 60);
    const m = abs % 60;
    if (h >= 48) {
      const d = Math.floor(h / 24);
      return `${d}d ${h % 24}h`;
    }
    if (h > 0) return `${h}h ${m}m`;
    return `${m}m`;
  };

  if (ticket.status === 'RESOLVED' || ticket.status === 'CLOSED') {
    const takenMins = sla.resolutionMinutesTaken || 1;
    const breached = sla.slaStatus === 'BREACHED';
    return {
      slaStatus: sla.slaStatus,
      label: breached
        ? `Resolvido fora do SLA (${formatDuration(takenMins)})`
        : `Cumprido em ${formatDuration(takenMins)}`,
      shortLabel: breached ? `Violado (${formatDuration(takenMins)})` : `SLA OK (${formatDuration(takenMins)})`,
      badgeCls: breached
        ? 'bg-rose-100 text-rose-700 border-rose-300'
        : 'bg-emerald-50 text-emerald-700 border-emerald-200',
      slaResolutionDueAt: sla.slaResolutionDueAt,
      slaFirstResponseDueAt: sla.slaFirstResponseDueAt,
    };
  }

  const remainingMins = sla.remainingResolutionMinutes;
  if (sla.slaStatus === 'BREACHED') {
    return {
      slaStatus: 'BREACHED',
      label: `Prazo vencido há ${formatDuration(remainingMins)}`,
      shortLabel: `Prazo vencido há ${formatDuration(remainingMins)}`,
      badgeCls: 'bg-rose-100 text-rose-700 border-rose-300',
      slaResolutionDueAt: sla.slaResolutionDueAt,
      slaFirstResponseDueAt: sla.slaFirstResponseDueAt,
    };
  }

  if (sla.slaStatus === 'AT_RISK') {
    return {
      slaStatus: 'AT_RISK',
      label: `SLA em Risco • ${formatDuration(remainingMins)} restantes`,
      shortLabel: `${formatDuration(remainingMins)} restantes`,
      badgeCls: 'bg-amber-100 text-amber-800 border-amber-300',
      slaResolutionDueAt: sla.slaResolutionDueAt,
      slaFirstResponseDueAt: sla.slaFirstResponseDueAt,
    };
  }

  return {
    slaStatus: 'ON_TRACK',
    label: `No Prazo • ${formatDuration(remainingMins)} restantes`,
    shortLabel: `${formatDuration(remainingMins)} restantes`,
    badgeCls: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    slaResolutionDueAt: sla.slaResolutionDueAt,
    slaFirstResponseDueAt: sla.slaFirstResponseDueAt,
  };
}

/** O cartão da lista é mais novo que o detalhe carregado (ex.: status alterado agora na tela). */
function isNewerTicket(a: { updatedAt?: string | null }, b: { updatedAt?: string | null }): boolean {
  const ta = a.updatedAt ? new Date(a.updatedAt).getTime() : 0;
  const tb = b.updatedAt ? new Date(b.updatedAt).getTime() : 0;
  return Number.isFinite(ta) && ta > tb;
}

export default function ServiceDeskTab({
  tickets,
  kpis: _kpis,
  contacts,
  companies,
  rentalContracts = [],
  serviceOrders = [],
  initialSelectedTicketId,
  onClearInitialTicket,
  onOpenSettings,
  initialMacroTab,
  navigationTrigger,
  onMacroTabChange,
  openNewTicketTrigger,
  onCreateTicket,
  onUpdateTicket,
  onDeleteTicket,
  onCreateOsFromTicket,
  onAddTicketComment,
  onRefreshTickets,
}: ServiceDeskTabProps) {
  const [viewMode, setViewMode] = useState<TicketsViewMode>(() => {
    if (typeof window !== 'undefined') {
      const saved = window.localStorage.getItem('stihub_tickets_view_mode') as TicketsViewMode | null;
      if (
        saved &&
        ['KANBAN', 'LIST', 'COMPACT_GRID', 'SLA_TIMELINE', 'BY_QUEUE_TECH'].includes(saved)
      ) {
        return saved;
      }
    }
    return 'KANBAN';
  });
  const [mobileStatusFilter, setMobileStatusFilter] = useState<string>('ALL');
  // 18/12: o kanban desenha só os primeiros cartões de cada coluna (612 de uma vez travava a tela).
  const [kanbanVisible, setKanbanVisible] = useState<Record<string, number>>({});
  const [chamadosMacroTab, setChamadosMacroTab] = useState<
    'OPERATIONS' | 'DASHBOARD_CHAMADOS' | 'DATA_HEALTH_CHAMADOS'
  >(initialMacroTab || 'OPERATIONS');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [chamadosMobileDrawerOpen, setChamadosMobileDrawerOpen] = useState(false);
  const [linkedOsOnlyFilter, setLinkedOsOnlyFilter] = useState(false);
  const [trashOpen, setTrashOpen] = useState(false);
  const [queuesAccordionOpen, setQueuesAccordionOpen] = useState(true);

  useEffect(() => {
    if (initialMacroTab) {
      setChamadosMacroTab(initialMacroTab);
    }
  }, [initialMacroTab, navigationTrigger]);

  useEffect(() => {
    onMacroTabChange?.(chamadosMacroTab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chamadosMacroTab]);

  useEffect(() => {
    if (openNewTicketTrigger && openNewTicketTrigger > 0) {
      setShowNewModal(true);
    }
  }, [openNewTicketTrigger]);

  const handleSelectTicketViewMode = (mode: TicketsViewMode) => {
    setViewMode(mode);
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem('stihub_tickets_view_mode', mode);
      } catch {}
    }
  };
  const [searchQuery, setSearchQuery] = useState('');
  const [refreshingTickets, setRefreshingTickets] = useState(false);
  const [ticketsListRefreshNonce, setTicketsListRefreshNonce] = useState(0);
  const [serverSearchHits, setServerSearchHits] = useState<EnrichedServiceTicket[] | null>(null);
  const [serverSearchPending, setServerSearchPending] = useState(false);
  const [priorityFilter, setPriorityFilter] = useState<string>('ALL');
  const [slaFilter, setSlaFilter] = useState<string>('ALL');
  const [queueFilter, setQueueFilter] = useState<string>('ALL');
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [pipelineFilter, setPipelineFilter] = useState<string>('pl-tec');
  const [pipelines, setPipelines] = useState<SetaDeskPipeline[]>([]);
  const [canManagePipelines, setCanManagePipelines] = useState(false);
  const [showPipelinesModal, setShowPipelinesModal] = useState(false);
  const [pipelineForm, setPipelineForm] = useState({
    id: '',
    name: '',
    prefix: '',
    mailbox: '',
    isActive: true,
  });
  const [pipelineFormError, setPipelineFormError] = useState('');
  const [newPipelineId, setNewPipelineId] = useState<string>('pl-tec');
  const [selectedTicketId, setSelectedTicketId] = useState<string | null>(
    initialSelectedTicketId || null
  );
  const ticketDialogRef = useRef<HTMLDivElement>(null);
  const emailModalOpenRef = useRef(false);
  const closeTicketDialog = () => {
    setSelectedTicketId(null);
    setTicketDetail(null);
    setTicketActionError(null);
    setDeletingTicket(false);
  };
  const [ticketDetail, setTicketDetail] = useState<EnrichedServiceTicket | null>(null);
  const [ticketActionError, setTicketActionError] = useState<string | null>(null);
  // 17/12 (Marcelo): "Excluir" no seletor de status do card/lista. Vai para a lixeira (restaurável).
  const [listTrashError, setListTrashError] = useState<string | null>(null);
  const [deletingTicket, setDeletingTicket] = useState(false);

  useEffect(() => {
    if (initialSelectedTicketId) {
      setChamadosMacroTab('OPERATIONS');
      setSelectedTicketId(initialSelectedTicketId);
      onClearInitialTicket?.();
    }
  }, [initialSelectedTicketId]);

  // Realtime clock for SLA countdowns (updates every 15 seconds)
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  useEffect(() => {
    const interval = setInterval(() => setNowMs(Date.now()), 15000);
    return () => clearInterval(interval);
  }, []);

  // Comment composer inside Drawer
  const [commentBody, setCommentBody] = useState('');
  const [isInternalNote, setIsInternalNote] = useState(false);
  const [sendingComment, setSendingComment] = useState(false);
  const [creatingOs, setCreatingOs] = useState(false);
  const [serialDraft, setSerialDraft] = useState('');
  const [editingSerialForId, setEditingSerialForId] = useState<string | null>(null);

  // Create Ticket Modal
  const [showNewModal, setShowNewModal] = useState(false);
  const [emailModalPayload, setEmailModalPayload] = useState<ClientEmailInitialPayload | null>(null);
  /** Sobe a cada e-mail enviado do chamado, para recarregar os arquivos anexados. */
  const [sentEmailCount, setSentEmailCount] = useState(0);
  const [newSubject, setNewSubject] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newCategory, setNewCategory] = useState<TicketCategory>('INCIDENT');
  const [newPriority, setNewPriority] = useState<TicketPriority>('HIGH');
  const [newChannel, setNewChannel] = useState<TicketChannel>('WEB_PORTAL');
  const [newContactId, setNewContactId] = useState<string>('');
  const [newAssignee, setNewAssignee] = useState<string>(SETA_NOC_QUEUES[0]);
  const [newContractId, setNewContractId] = useState<string>('');
  const [newEquipmentSerial, setNewEquipmentSerial] = useState<string>('');

  emailModalOpenRef.current = Boolean(emailModalPayload);

  useEffect(() => {
    if (!selectedTicketId) return;
    const dialog = ticketDialogRef.current;
    if (!dialog) return;
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog.focus();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const focusableSelector =
      'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
    const getFocusable = () =>
      Array.from(dialog.querySelectorAll<HTMLElement>(focusableSelector)).filter(
        (el) => !el.hasAttribute('disabled') && el.getAttribute('aria-hidden') !== 'true'
      );

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (emailModalOpenRef.current) {
          setEmailModalPayload(null);
          return;
        }
        closeTicketDialog();
        return;
      }
      if (event.key !== 'Tab' || emailModalOpenRef.current) return;
      const focusable = getFocusable();
      if (focusable.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (event.shiftKey) {
        if (active === first || !dialog.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !dialog.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      document.body.style.overflow = previousOverflow;
      previouslyFocused?.focus?.();
    };
  }, [selectedTicketId]);



  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/tickets/pipelines');
        if (!res.ok) return;
        const json = (await res.json()) as { data?: SetaDeskPipeline[]; canManage?: boolean };
        if (cancelled) return;
        const list = Array.isArray(json.data) ? json.data.filter((p) => p.isActive !== false) : [];
        const all = Array.isArray(json.data) ? json.data : [];
        setPipelines(all);
        setCanManagePipelines(Boolean(json.canManage));
        if (list[0] && !newPipelineId) setNewPipelineId(list[0].id);
        setPipelineFilter((current) => {
          if (current === 'ALL') return current;
          if (all.some((p) => p.id === current)) return current;
          const preferred = all.find((p) => p.id === 'pl-tec') || list[0];
          return preferred ? preferred.id : current;
        });
      } catch {
        // lista local vazia: o filtro simplesmente nao aparece
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (pipelineFilter !== 'ALL') setNewPipelineId(pipelineFilter);
  }, [pipelineFilter]);


  const pipelineTickets = useMemo(
    () => (pipelineFilter === 'ALL' ? tickets : tickets.filter((t) => t.pipelineId === pipelineFilter)),
    [tickets, pipelineFilter]
  );
  const scopedKpis = useMemo(
    () => computeRealtimeTicketsAndKpis(pipelineTickets, new Date(nowMs)).kpis,
    [pipelineTickets, nowMs]
  );
  const allQueues = useMemo(
    () => visibleQueuesForPipeline(pipelineFilter, pipelineTickets),
    [pipelineFilter, pipelineTickets]
  );
  const formQueues = useMemo(() => {
    const official = queuesForPipeline(newPipelineId || (pipelineFilter !== 'ALL' ? pipelineFilter : 'pl-tec'));
    if (official.length === 0) return [SETADESK_FIN_DEFAULT_QUEUE];
    return official;
  }, [newPipelineId, pipelineFilter]);

  useEffect(() => {
    if (queueFilter === 'ALL') return;
    if (!allQueues.includes(queueFilter)) setQueueFilter('ALL');
  }, [pipelineFilter, allQueues, queueFilter]);

  useEffect(() => {
    if (!formQueues.includes(newAssignee)) setNewAssignee(formQueues[0]);
  }, [formQueues, newAssignee]);

  useEffect(() => {
    const finForm = (newPipelineId || pipelineFilter) === 'pl-fin';
    if (finForm && newCategory !== 'BILLING') setNewCategory('BILLING');
    if (!finForm && newCategory === 'BILLING') setNewCategory('INCIDENT');
  }, [newPipelineId, pipelineFilter, newCategory]);

  const sensitiveSearch = looksLikeCnpjOrAccountQuery(searchQuery);
  const ticketsForSearch = sensitiveSearch && serverSearchHits ? serverSearchHits : tickets;
  const filteredTickets = ticketsForSearch.filter((t) => {

    if (linkedOsOnlyFilter && !t.serviceOrderId && !t.serviceOrder) return false;
    const liveSla = computeLiveSlaCountdown(t, nowMs);
    if (priorityFilter !== 'ALL' && t.priority !== priorityFilter) return false;
    if (slaFilter !== 'ALL' && liveSla.slaStatus !== slaFilter) return false;
    if (queueFilter !== 'ALL' && !ticketMatchesQueue(t, queueFilter)) {
      return false;
    }
    if (categoryFilter !== 'ALL' && t.category !== categoryFilter) return false;
    if (pipelineFilter !== 'ALL' && t.pipelineId !== pipelineFilter) return false;
    if (searchQuery.trim()) {
      if (sensitiveSearch) {
        if (!serverSearchHits) return false;
      } else if (!ticketMatchesSearch(t, searchQuery)) {
        return false;
      }
    }
    return true;
  });

  // E1: a lista e a grade mostram os chamados em paginas (50 por vez), com "Carregar mais".
  const [listPageLimit, setListPageLimit] = useState(TICKET_LIST_PAGE_SIZE);
  useEffect(() => {
    setListPageLimit(TICKET_LIST_PAGE_SIZE);
    setKanbanVisible({});
  }, [searchQuery, priorityFilter, slaFilter, queueFilter, categoryFilter, pipelineFilter, linkedOsOnlyFilter, viewMode]);
  const pagedTickets = filteredTickets.slice(0, listPageLimit);
  const ticketsPageFooter =
    filteredTickets.length > TICKET_LIST_PAGE_SIZE ? (
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-3 border-t border-slate-200 bg-slate-50 text-xs">
        <span className="font-semibold text-slate-600">
          Mostrando {pagedTickets.length} de {filteredTickets.length} chamados
        </span>
        {pagedTickets.length < filteredTickets.length && (
          <button
            type="button"
            onClick={() => setListPageLimit((n) => n + TICKET_LIST_PAGE_SIZE)}
            className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 font-semibold cursor-pointer"
          >
            Carregar mais
          </button>
        )}
      </div>
    ) : null;

  const listedTicket =
    tickets.find((t) => t.id === selectedTicketId || t.key === selectedTicketId) || null;
  // 17/12 (Marcelo): visão do pipeline Financeiro/ADM sem termos de suporte técnico.
  const isFinView = pipelineFilter === 'pl-fin';
  const statusColumns = isFinView ? FIN_STATUS_COLUMNS : STATUS_COLUMNS;
  const isFinForm = (newPipelineId || pipelineFilter) === 'pl-fin';
  const activeTicket =
    ticketDetail &&
    selectedTicketId &&
    (ticketDetail.id === selectedTicketId || ticketDetail.key === selectedTicketId)
      ? {
          ...(listedTicket || ticketDetail),
          ...ticketDetail,
          // Perf 18/12: mudança feita na tela (status, fila, prioridade) vale na hora, sem esperar
          // o detalhe ser buscado de novo: o cartão da lista mais novo prevalece nos campos dele.
          ...(listedTicket && isNewerTicket(listedTicket, ticketDetail) ? listedTicket : {}),
          comments: ticketDetail.comments || listedTicket?.comments || [],
          emailMessages: ticketDetail.emailMessages || listedTicket?.emailMessages || [],
        }
      : listedTicket;

  const ticketThread = useMemo(
    () =>
      activeTicket
        ? buildTicketThread(activeTicket, activeTicket.emailMessages || [])
        : [],
    [activeTicket]
  );

  // SetaDesk: registra a primeira abertura do chamado (aviso "estamos analisando" nos chamados
  // abertos por e-mail). POST explicito ao abrir o modal, uma vez por chamado nesta sessao da tela;
  // o servidor garante o "uma unica vez" e ignora quando a flag da entrada de e-mail esta desligada.
  const markedViewedRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!selectedTicketId || markedViewedRef.current.has(selectedTicketId)) return;
    markedViewedRef.current.add(selectedTicketId);
    fetch(`/api/tickets/${encodeURIComponent(selectedTicketId)}/mark-viewed`, { method: 'POST' }).catch(() => {
      // sem efeito visivel: e apenas registro
    });
  }, [selectedTicketId]);

  useEffect(() => {
    if (!selectedTicketId) {
      setTicketDetail(null);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/tickets/${encodeURIComponent(selectedTicketId)}`);
        if (!res.ok) return;
        const json = (await res.json()) as { data?: EnrichedServiceTicket };
        if (!cancelled && json.data) setTicketDetail(json.data);
      } catch {
        // mantem os dados do cartao da lista ate o detalhe ficar disponivel
      }
    })();
    return () => {
      cancelled = true;
    };
    // Perf 18/12: rebusca o detalhe quando ESTE chamado muda na lista (updatedAt), não a cada
    // mudança de qualquer chamado (antes cada troca de status no kanban rebuscava o detalhe aberto).
  }, [selectedTicketId, listedTicket?.updatedAt]);

  useEffect(() => {
    const q = searchQuery.trim();
    if (!looksLikeCnpjOrAccountQuery(q)) {
      setServerSearchHits(null);
      setServerSearchPending(false);
      return;
    }
    const ac = new AbortController();
    setServerSearchPending(true);
    fetch(`/api/tickets?search=${encodeURIComponent(q)}`, { signal: ac.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error('search failed');
        const json = (await res.json()) as { data?: EnrichedServiceTicket[] };
        if (!ac.signal.aborted) setServerSearchHits(Array.isArray(json.data) ? json.data : []);
      })
      .catch((err) => {
        if (err?.name === 'AbortError') return;
        if (!ac.signal.aborted) setServerSearchHits([]);
      })
      .finally(() => {
        if (!ac.signal.aborted) setServerSearchPending(false);
      });
    return () => ac.abort();
  }, [searchQuery, ticketsListRefreshNonce]);

  useEffect(() => {
    if (activeTicket && editingSerialForId !== activeTicket.id) {
      setSerialDraft(activeTicket.equipmentSerial || '');
      setEditingSerialForId(activeTicket.id);
    }
  }, [activeTicket, editingSerialForId]);

  const getPriorityBadge = (p: TicketPriority) => {
    const map: Record<TicketPriority, { label: string; cls: string }> = {
      CRITICAL: {
        label: 'P1 • Crítica',
        cls: 'bg-rose-100 text-rose-800 border-rose-300',
      },
      HIGH: {
        label: 'P2 • Alta',
        cls: 'bg-orange-100 text-[#e05835] border-orange-300',
      },
      MEDIUM: {
        label: 'P3 • Média',
        cls: 'bg-amber-50 text-amber-800 border-amber-200',
      },
      LOW: {
        label: 'P4 • Baixa',
        cls: 'bg-slate-100 text-slate-700 border-slate-200',
      },
    };
    const item = map[p] || map.MEDIUM;
    return (
      <span className={`inline-block whitespace-nowrap px-2 py-0.5 rounded-md text-[10px] font-semibold border ${item.cls}`}>
        {item.label}
      </span>
    );
  };

  const getCategoryLabel = (cat: TicketCategory) => {
    const map: Record<TicketCategory, string> = {
      INCIDENT: 'Incidente / Link / Voz',
      SUPPORT: 'Suporte Técnico / RMA Locação',
      BUG: 'Falha Core / Entroncamento E1',
      BILLING: 'Financeiro / Faturamento',
      FEATURE_REQUEST: 'Expansão / Mudança de Parque',
    };
    return map[cat] || cat;
  };

  const renderRealtimeSlaBadge = (t: EnrichedServiceTicket, compact = false) => {
    const info = computeLiveSlaCountdown(t, nowMs);
    return (
      <span
        className={`inline-flex items-center gap-1 whitespace-nowrap px-2 py-0.5 rounded-full text-[10px] font-semibold border ${info.badgeCls}`}
      >
        {info.slaStatus === 'BREACHED' ? (
          <AlertTriangle className="w-3 h-3 shrink-0" />
        ) : info.slaStatus === 'AT_RISK' ? (
          <Timer className="w-3 h-3 shrink-0" />
        ) : (
          <CheckCircle2 className="w-3 h-3 shrink-0" />
        )}
        <span>{compact ? info.shortLabel : info.label}</span>
      </span>
    );
  };

  const handleSendComment = async (newStatusAfterComment?: TicketStatus) => {
    if (!activeTicket || !commentBody.trim()) return;
    setSendingComment(true);
    setTicketActionError(null);
    try {
      await onAddTicketComment(activeTicket.id, {
        author: '', // Pacote H: o servidor define o autor (sessao)
        authorRole: 'AGENT',
        isInternal: isInternalNote,
        body: commentBody.trim(),
        newStatus: newStatusAfterComment,
      });
      setCommentBody('');
      // 18/12 (Marcelo): "Enviar & Marcar Resolvido" fecha a janela do chamado.
      if (newStatusAfterComment === 'RESOLVED') closeTicketDialog();
    } catch (err) {
      setTicketActionError(err instanceof Error ? err.message : 'Não foi possível enviar a resposta.');
    } finally {
      setSendingComment(false);
    }
  };

  const handleGenerateOs = async () => {
    if (!activeTicket || !onCreateOsFromTicket) return;
    setCreatingOs(true);
    try {
      await onCreateOsFromTicket(activeTicket.id, {
        technicianName: activeTicket.assignee,
      });
    } finally {
      setCreatingOs(false);
    }
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSubject.trim()) return;
    const contactObj = contacts.find((c) => c.id === newContactId);
    const contractObj = rentalContracts.find((c) => c.id === newContractId);
    await onCreateTicket({
      subject: newSubject.trim(),
      description: newDesc.trim() || 'Chamado registrado via Desk Service.',
      category: newCategory,
      priority: newPriority,
      channel: newChannel,
      contactId: newContactId || contractObj?.contactId || null,
      companyId: contactObj?.companyId || contractObj?.companyId || null,
      assignee: newAssignee,
      contractId: newContractId || null,
      equipmentSerial: newEquipmentSerial.trim() || null,
      pipelineId: newPipelineId || null,
    });
    setNewSubject('');
    setNewDesc('');
    setNewContractId('');
    setNewEquipmentSerial('');
    setShowNewModal(false);
  };

  const linkedContract = activeTicket
    ? activeTicket.contract ||
      rentalContracts.find((c) => c.id === activeTicket.contractId) ||
      null
    : null;

  const linkedServiceOrder = activeTicket
    ? activeTicket.serviceOrder ||
      serviceOrders.find(
        (os) => os.id === activeTicket.serviceOrderId || os.code === activeTicket.serviceOrderId
      ) ||
      null
    : null;

  const isFinanceTicket = Boolean(
    activeTicket && isSetaDeskFinancePipeline({ pipelineId: activeTicket.pipelineId })
  );
  const activeTicketSla = activeTicket ? computeLiveSlaCountdown(activeTicket, nowMs) : null;

  const handleDeleteActiveTicket = async () => {
    if (!onDeleteTicket || !activeTicket || deletingTicket) return;
    // Lixeira: confirmacao explicita; o texto diz que o chamado vai para a lixeira (nao e apagado).
    // window.prompt: OK = confirma (com motivo opcional); Cancelar = aborta.
    const reason = window.prompt(ticketTrashConfirmText(activeTicket.key), '');
    if (reason === null) return;
    setTicketActionError(null);
    setDeletingTicket(true);
    try {
      await onDeleteTicket(activeTicket.id, reason.trim() || undefined);
      closeTicketDialog();
    } catch (err) {
      setTicketActionError(
        err instanceof Error && err.message ? err.message : 'Não foi possível enviar o chamado para a lixeira.'
      );
    } finally {
      setDeletingTicket(false);
    }
  };

  const TRASH_OPTION = '__TRASH__';
  const handleStatusSelect = async (t: { id: string; key: string }, value: string) => {
    if (value !== TRASH_OPTION) {
      onUpdateTicket(t.id, { status: value as TicketStatus });
      return;
    }
    if (!onDeleteTicket) return;
    const reason = window.prompt(ticketTrashConfirmText(t.key), '');
    if (reason === null) return;
    setListTrashError(null);
    try {
      await onDeleteTicket(t.id, reason.trim() || undefined);
    } catch (err) {
      setListTrashError(
        err instanceof Error && err.message ? err.message : 'Não foi possível enviar o chamado para a lixeira.'
      );
    }
  };

  const renderChamadosSidebarInner = (isMobileDrawer = false) => {
    const closeMobile = () => setChamadosMobileDrawerOpen(false);
    return (
      <>
        <div>
          <div className="px-3 py-2.5 bg-white border-b border-slate-200 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => {
                setChamadosMacroTab('OPERATIONS');
                setLinkedOsOnlyFilter(false);
                closeMobile();
              }}
              className="text-left min-w-0 cursor-pointer group"
            >
              <span className="text-[10px] font-semibold uppercase tracking-wider text-accent group-hover:text-accent transition block truncate">
                MÓDULO • DESK SERVICE
              </span>
              <span className="text-[10px] text-slate-500 font-semibold block truncate">
                Suporte Técnico e Financeiro
              </span>
            </button>
            {isMobileDrawer ? (
              <button
                type="button"
                onClick={closeMobile}
                aria-label="Fechar Menu Desk Service"
                className="p-1.5 rounded-md bg-slate-100 text-slate-700 hover:bg-slate-200 cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setSidebarCollapsed((v) => !v)}
                title="Recolher menu lateral do Desk Service"
                aria-label="Recolher menu lateral do Desk Service"
                className="p-1.5 rounded-md text-slate-500 hover:text-accent hover:bg-slate-100 transition cursor-pointer shrink-0"
              >
                <PanelLeftClose className="w-4 h-4" />
              </button>
            )}
          </div>

          <nav className="px-2 py-2.5 space-y-3">
            {/* BLOCO 1: VISÃO GERAL */}
            <div className="space-y-0.5">
              <div className="px-2.5 pb-1 text-[9px] font-semibold uppercase tracking-wider text-slate-400">
                VISÃO GERAL
              </div>
              <button
                type="button"
                onClick={() => {
                  setChamadosMacroTab('DASHBOARD_CHAMADOS');
                  setLinkedOsOnlyFilter(false);
                  closeMobile();
                }}
                className={`w-full px-2.5 py-2 rounded-md flex items-center justify-between text-[12px] transition cursor-pointer ${
                  chamadosMacroTab === 'DASHBOARD_CHAMADOS'
                    ? 'bg-accent text-white font-semibold shadow-xs'
                    : 'text-accent hover:bg-white font-semibold'
                }`}
              >
                <span className="flex items-center gap-2 truncate">
                  <LayoutDashboard
                    className={`w-4 h-4 shrink-0 ${
                      chamadosMacroTab === 'DASHBOARD_CHAMADOS' ? 'text-white' : 'text-accent'
                    }`}
                  />
                  <span className="truncate">Painel de Chamados e SLA</span>
                </span>
              </button>
            </div>

            {/* BLOCO 2: ATENDIMENTO E FILAS */}
            <div className="space-y-0.5">
              <div className="px-2.5 pb-1 text-[9px] font-semibold uppercase tracking-wider text-slate-400">
                ATENDIMENTO E FILAS
              </div>
              <div className="rounded-md">
                <button
                  type="button"
                  onClick={() => {
                    if (chamadosMacroTab === 'OPERATIONS' && !linkedOsOnlyFilter) {
                      setQueuesAccordionOpen((v) => !v);
                    } else {
                      setChamadosMacroTab('OPERATIONS');
                      setLinkedOsOnlyFilter(false);
                      setQueuesAccordionOpen(true);
                    }
                  }}
                  className={`w-full px-2.5 py-2 rounded-md flex items-center justify-between text-[12px] transition cursor-pointer ${
                    chamadosMacroTab === 'OPERATIONS' && !linkedOsOnlyFilter
                      ? 'bg-accent text-white font-semibold shadow-xs'
                      : 'text-accent hover:bg-white font-semibold'
                  }`}
                >
                  <span className="flex items-center gap-2 truncate">
                    <Ticket
                      className={`w-4 h-4 shrink-0 ${
                        chamadosMacroTab === 'OPERATIONS' && !linkedOsOnlyFilter
                          ? 'text-white'
                          : 'text-accent'
                      }`}
                    />
                    <span className="truncate">Fila de Chamados</span>
                  </span>
                  <span className="flex items-center gap-1 shrink-0">
                    <span
                      className={`px-1.5 py-0.2 rounded text-[10px] font-semibold ${
                        chamadosMacroTab === 'OPERATIONS' && !linkedOsOnlyFilter
                          ? 'bg-white/20 text-white'
                          : 'bg-slate-200/80 text-slate-600'
                      }`}
                    >
                      {pipelineTickets.length}
                    </span>
                    {queuesAccordionOpen ? (
                      <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5 shrink-0" />
                    )}
                  </span>
                </button>

                {queuesAccordionOpen && (
                  <div className="ml-3.5 pl-2.5 my-1 border-l-2 border-accent/25 space-y-0.5">
                    {[
                      {
                        id: 'ALL',
                        label: 'Todos os Chamados',
                        active:
                          chamadosMacroTab === 'OPERATIONS' &&
                          !linkedOsOnlyFilter &&
                          queueFilter === 'ALL' &&
                          priorityFilter === 'ALL',
                        onClick: () => {
                          setChamadosMacroTab('OPERATIONS');
                          setLinkedOsOnlyFilter(false);
                          setQueueFilter('ALL');
                          setPriorityFilter('ALL');
                          closeMobile();
                        },
                      },
                      ...sidebarQueuesForPipeline(pipelineFilter).map((q) => ({
                        id: q,
                        label: sidebarQueueLabel(q),
                        active: chamadosMacroTab === 'OPERATIONS' && queueFilter === q,
                        onClick: () => {
                          setChamadosMacroTab('OPERATIONS');
                          setLinkedOsOnlyFilter(false);
                          setQueueFilter(q);
                          setPriorityFilter('ALL');
                          closeMobile();
                        },
                      })),
                      {
                        id: 'CRITICOS_SLA',
                        label: isFinView ? 'Urgentes (P1)' : 'Críticos / SLA (P1)',
                        active:
                          chamadosMacroTab === 'OPERATIONS' &&
                          priorityFilter === 'CRITICAL',
                        onClick: () => {
                          setChamadosMacroTab('OPERATIONS');
                          setLinkedOsOnlyFilter(false);
                          setQueueFilter('ALL');
                          setPriorityFilter('CRITICAL');
                          closeMobile();
                        },
                      },
                                        ].map((sub) => (
                      <button
                        key={sub.id}
                        type="button"
                        onClick={sub.onClick}
                        className={`w-full px-2.5 py-1.5 rounded flex items-center justify-between text-xs transition cursor-pointer ${
                          sub.active
                            ? 'bg-orange-50 text-accent font-semibold border-l-2 border-accent'
                            : 'text-slate-600 hover:text-accent hover:bg-white font-semibold'
                        }`}
                      >
                        <span className="truncate">{sub.label}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {!isFinView && (
              <button
                type="button"
                onClick={() => {
                  setChamadosMacroTab('OPERATIONS');
                  setLinkedOsOnlyFilter(true);
                  setQueueFilter('ALL');
                  setPriorityFilter('ALL');
                  closeMobile();
                }}
                className={`w-full px-2.5 py-2 rounded-md flex items-center justify-between text-[12px] transition cursor-pointer ${
                  chamadosMacroTab === 'OPERATIONS' && linkedOsOnlyFilter
                    ? 'bg-accent text-white font-semibold shadow-xs'
                    : 'text-accent hover:bg-white font-semibold'
                }`}
              >
                <span className="flex items-center gap-2 truncate">
                  <Wrench
                    className={`w-4 h-4 shrink-0 ${
                      chamadosMacroTab === 'OPERATIONS' && linkedOsOnlyFilter
                        ? 'text-white'
                        : 'text-accent'
                    }`}
                  />
                  <span className="truncate">Chamados com O.S.</span>
                </span>
                <span
                  className={`px-1.5 py-0.2 rounded text-[10px] font-semibold ${
                    chamadosMacroTab === 'OPERATIONS' && linkedOsOnlyFilter
                      ? 'bg-white/20 text-white'
                      : 'bg-slate-200/80 text-slate-600'
                  }`}
                >
                  {pipelineTickets.filter((t) => t.serviceOrderId || t.serviceOrder).length}
                </span>
              </button>
              )}
            </div>

            {/* BLOCO 3: QUALIDADE & AUDITORIA */}
            <div className="space-y-0.5">
              <div className="px-2.5 pb-1 text-[9px] font-semibold uppercase tracking-wider text-slate-400">
                QUALIDADE &amp; AUDITORIA
              </div>
              <button
                type="button"
                onClick={() => {
                  setChamadosMacroTab('DATA_HEALTH_CHAMADOS');
                  setLinkedOsOnlyFilter(false);
                  closeMobile();
                }}
                className={`w-full px-2.5 py-2 rounded-md flex items-center justify-between text-[12px] transition cursor-pointer ${
                  chamadosMacroTab === 'DATA_HEALTH_CHAMADOS'
                    ? 'bg-accent text-white font-semibold shadow-xs'
                    : 'text-accent hover:bg-white font-semibold'
                }`}
              >
                <span className="flex items-center gap-2 truncate">
                  <ShieldCheck
                    className={`w-4 h-4 shrink-0 ${
                      chamadosMacroTab === 'DATA_HEALTH_CHAMADOS' ? 'text-white' : 'text-emerald-600'
                    }`}
                  />
                  <span className="truncate">Data Health</span>
                </span>
              </button>
              {onDeleteTicket && (
                <button
                  type="button"
                  onClick={() => {
                    setTrashOpen(true);
                    closeMobile();
                  }}
                  className="w-full px-2.5 py-2 rounded-md flex items-center justify-between text-[12px] transition cursor-pointer text-slate-600 hover:bg-white font-semibold"
                >
                  <span className="flex items-center gap-2 truncate">
                    <Trash2 className="w-4 h-4 shrink-0 text-slate-500" />
                    <span className="truncate">{TICKET_TRASH_SIDEBAR_LABEL}</span>
                  </span>
                </button>
              )}
            </div>

            {/* BLOCO 4: CONFIGURAÇÕES (18/12, Marcelo) */}
            {(canManagePipelines || onOpenSettings) && (
              <div className="space-y-0.5">
                <div className="px-2.5 pb-1 text-[9px] font-semibold uppercase tracking-wider text-slate-400">
                  CONFIGURAÇÕES
                </div>
                {canManagePipelines && (
                  <button
                    type="button"
                    onClick={() => {
                      setPipelineFormError('');
                      setPipelineForm({ id: '', name: '', prefix: '', mailbox: '', isActive: true });
                      setShowPipelinesModal(true);
                      closeMobile();
                    }}
                    className="w-full px-2.5 py-2 rounded-md flex items-center justify-between text-[12px] transition cursor-pointer text-slate-600 hover:bg-white font-semibold"
                    data-testid="desk-nav-pipelines"
                  >
                    <span className="flex items-center gap-2 truncate">
                      <Layers className="w-4 h-4 shrink-0 text-slate-500" />
                      <span className="truncate">Pipelines e caixas de e-mail</span>
                    </span>
                  </button>
                )}
                {onOpenSettings && (
                  <button
                    type="button"
                    onClick={() => {
                      onOpenSettings();
                      closeMobile();
                    }}
                    className="w-full px-2.5 py-2 rounded-md flex items-center justify-between text-[12px] transition cursor-pointer text-slate-600 hover:bg-white font-semibold"
                    data-testid="desk-nav-settings"
                  >
                    <span className="flex items-center gap-2 truncate">
                      <Settings className="w-4 h-4 shrink-0 text-slate-500" />
                      <span className="truncate">Configurações</span>
                    </span>
                  </button>
                )}
              </div>
            )}
          </nav>
        </div>

        <div className="p-2.5 border-t border-slate-200 bg-white text-[10px] text-slate-500 space-y-0.5">
          <div className="font-semibold text-accent">DESK SERVICE</div>
          <div>SLA no Prazo: {scopedKpis.slaComplianceRate}%</div>
          <div>{allQueues.length} fila(s) neste pipeline</div>
        </div>
      </>
    );
  };

  return (
    <div className="rounded-lg overflow-hidden border border-slate-300 shadow-md bg-[#f3f5f8]">
      {/* BARRA CONTEXTUAL COMPACTA DO SISTEMA 3: CHAMADOS (SEM DUPLICAÇÃO DE TOPO) */}
      <div className="bg-white border-b border-slate-200 px-3 sm:px-4 py-2 flex flex-wrap items-center justify-between gap-2 select-none">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setChamadosMobileDrawerOpen(true)}
            className="md:hidden inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-accent text-white text-xs font-semibold shadow-xs cursor-pointer"
          >
            <Menu className="w-4 h-4" />
            <span>Menu Desk Service</span>
          </button>
          <button
            type="button"
            onClick={() => setSidebarCollapsed((v) => !v)}
            className="hidden md:inline-flex p-1.5 rounded border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 cursor-pointer"
            title="Recolher/Expandir menu lateral do Desk Service"
          >
            <Menu className="w-4 h-4" />
          </button>
          <div className="flex items-center gap-1.5 text-xs">
            <button
              type="button"
              onClick={() => {
                setChamadosMacroTab('OPERATIONS');
                setLinkedOsOnlyFilter(false);
              }}
              className="font-semibold text-accent hover:underline cursor-pointer"
            >
              Desk Service
            </button>
            <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
            <span className="font-semibold text-slate-700">
              {chamadosMacroTab === 'DASHBOARD_CHAMADOS'
                ? 'Painel'
                : chamadosMacroTab === 'DATA_HEALTH_CHAMADOS'
                  ? 'Data Health'
                  : linkedOsOnlyFilter
                    ? 'Chamados com O.S.'
                    : 'Fila de Chamados'}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {[
            {
              id: 'OPERATIONS' as const,
              label: `Fila de Chamados (${pipelineTickets.length})`,
            },
            {
              id: 'DASHBOARD_CHAMADOS' as const,
              label: 'Painel',
            },
            {
              id: 'DATA_HEALTH_CHAMADOS' as const,
              label: 'Data Health',
            },
          ].map((tab) => {
            const act = chamadosMacroTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setChamadosMacroTab(tab.id);
                  setLinkedOsOnlyFilter(false);
                }}
                className={`px-2.5 py-1.5 rounded-md text-xs font-semibold transition cursor-pointer ${
                  act
                    ? 'bg-accent text-white shadow-2xs'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {tab.label}
              </button>
            );
          })}

          <a
            href={activeTicket ? `/portal?ticket=${activeTicket.key}` : '/portal'}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-slate-100 hover:bg-slate-200 text-accent text-xs font-semibold border border-slate-300 transition"
          >
            <ExternalLink className="w-3.5 h-3.5 text-accent" />
            <span>Portal do Cliente</span>
          </a>

          <button
            type="button"
            onClick={() => setShowNewModal(true)}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md bg-accent hover:bg-accent-hover text-white text-xs font-semibold shadow-2xs transition cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Novo Chamado</span>
          </button>
        </div>
      </div>

      {chamadosMobileDrawerOpen && (
        <div className="fixed inset-0 z-50 md:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs"
            onClick={() => setChamadosMobileDrawerOpen(false)}
          />
          <aside className="relative z-10 w-72 max-w-[86vw] bg-[#f8f9fb] h-full overflow-y-auto flex flex-col justify-between shadow-2xl select-none">
            {renderChamadosSidebarInner(true)}
          </aside>
        </div>
      )}

      <div className="flex flex-col md:flex-row min-h-[760px]">
        {!sidebarCollapsed && (
          <aside className="hidden md:flex w-60 bg-[#f8f9fb] border-r border-slate-200 shrink-0 flex-col justify-between select-none">
            {renderChamadosSidebarInner(false)}
          </aside>
        )}

        <div className="flex-1 p-4 sm:p-5 space-y-5 overflow-x-hidden">

      {chamadosMacroTab === 'DATA_HEALTH_CHAMADOS' && (
        <DataHealthTab

          contacts={contacts}
          companies={companies}
          tickets={tickets}
          systemScope="chamados"
          initialScope="CHAMADOS"
          loading={false}
          onRefresh={() => {}}
          onMergeDuplicate={async () => {}}
          onAutoClean={async () => null}
          onEnrichEntity={async () => {}}
          onNavigateToContact={() => {}}
        />
      )}

      {chamadosMacroTab === 'DASHBOARD_CHAMADOS' && (
        <div className="space-y-5">
          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div>
                <span className="text-[10px] font-semibold uppercase tracking-wider text-indigo-700 block">
                  DESK SERVICE • PAINEL
                </span>
                <h3 className="text-base font-semibold text-slate-900">
                  Atendimento, SLA e carga por fila
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setChamadosMacroTab('OPERATIONS')}
                className="px-3.5 py-2 rounded-xl bg-accent text-white text-xs font-semibold cursor-pointer"
              >
                Ir para a fila de chamados &rarr;
              </button>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 text-xs">
              <div className="p-4 rounded-xl border border-slate-200 bg-slate-50/60 space-y-3">
                <h4 className="text-sm font-semibold text-slate-900">
                  Volume de Chamados por Fila de Atendimento
                </h4>
                <div className="space-y-2.5">
                  {allQueues.map((q) => {
                    const cnt = pipelineTickets.filter((t) => ticketMatchesQueue(t, q)).length;
                    const pct = Math.round((cnt / Math.max(1, pipelineTickets.length)) * 100);
                    return (
                      <div key={q} className="space-y-1">
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-slate-800">{setaNocQueueLabel(q)}</span>
                          <strong className="text-slate-900">{cnt} protocolo(s) ({pct}%)</strong>
                        </div>
                        <div className="w-full h-3 bg-slate-200 rounded-full overflow-hidden">
                          <div
                            className="h-full bg-accent rounded-full"
                            style={{ width: cnt > 0 ? `max(${pct}%, 6px)` : '0%' }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="p-4 rounded-xl border border-slate-200 bg-slate-50/60 space-y-3">
                <h4 className="text-sm font-semibold text-slate-900">
                  Distribuição por Severidade / Prioridade SLA
                </h4>
                <div className="space-y-2.5">
                  {[
                    { key: 'CRITICAL', label: 'P1 • Crítica (SLA 1h / 4h)', color: 'bg-rose-600' },
                    { key: 'HIGH', label: 'P2 • Alta (SLA 2h / 8h)', color: 'bg-orange-500' },
                    { key: 'MEDIUM', label: 'P3 • Média (SLA 4h / 24h)', color: 'bg-amber-500' },
                    { key: 'LOW', label: 'P4 • Baixa (SLA 8h / 48h)', color: 'bg-emerald-600' },
                  ].map((pr) => {
                    const cnt = pipelineTickets.filter((t) => t.priority === pr.key).length;
                    const pct = Math.round((cnt / Math.max(1, pipelineTickets.length)) * 100);
                    return (
                      <div key={pr.key} className="space-y-1">
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-slate-800">{pr.label}</span>
                          <strong className="text-slate-900">{cnt} chamado(s)</strong>
                        </div>
                        <div className="w-full h-3 bg-slate-200 rounded-full overflow-hidden">
                          <div
                            className={`h-full rounded-full ${pr.color}`}
                            style={{ width: cnt > 0 ? `max(${pct}%, 6px)` : '0%' }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {chamadosMacroTab !== 'DATA_HEALTH_CHAMADOS' && (
        <div className="space-y-6">
      {listTrashError && (
        <div role="alert" className="flex items-center justify-between gap-3 px-4 py-2.5 rounded-xl border border-rose-200 bg-rose-50 text-xs text-rose-700">
          <span>{listTrashError}</span>
          <button type="button" onClick={() => setListTrashError(null)} className="font-semibold cursor-pointer">Fechar</button>
        </div>
      )}
      {/* STI-HUB SERVICE MANAGEMENT KPI FLASHCARDS (CLICÁVEIS) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm">
          <span className="text-xs font-semibold text-slate-500">{isFinView ? 'Solicitações em aberto' : 'Chamados em Aberto'}</span>
          <div className="text-2xl font-extrabold text-slate-900 mt-1">{scopedKpis.openCount}</div>
          <span className="text-[11px] text-slate-500">
            Total histórico: {scopedKpis.totalTickets} {isFinView ? 'solicitações' : 'protocolos'}
          </span>
        </div>

        <div className="bg-white rounded-2xl border border-rose-200 p-4 shadow-sm">
          <span className="text-xs font-semibold text-rose-700 flex items-center gap-1">
            {isFinView ? 'Urgentes (P1)' : 'Incidentes Críticos (P1)'}
          </span>
          <div className="text-2xl font-extrabold text-rose-600 mt-1">{scopedKpis.criticalCount}</div>
          <span className="text-[11px] text-rose-700 font-semibold">
            {scopedKpis.atRiskCount} perto do prazo • {scopedKpis.breachedCount} fora do prazo
          </span>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm">
          <span className="text-xs font-semibold text-slate-500">{isFinView ? 'Respondidas no prazo' : 'Cumprimento de SLA'}</span>
          <div className="text-2xl font-extrabold text-emerald-600 mt-1">
            {scopedKpis.slaComplianceRate}%
          </div>
          <span className="text-[11px] text-emerald-700 font-semibold">
            Meta: 95% ou mais
          </span>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm">
          <span className="text-xs font-semibold text-slate-500">Tempo médio de 1ª resposta</span>
          <div className="text-2xl font-extrabold text-slate-900 mt-1">
            {scopedKpis.firstResponseSamples ? formatKpiMinutes(scopedKpis.avgFirstResponseMinutes) : '—'}
          </div>
          <span className="text-[11px] text-slate-500">
            {isFinView ? 'Conclusão média' : 'Resolução média'}:{' '}
            {scopedKpis.resolutionSamples ? formatKpiMinutes(scopedKpis.avgResolutionMinutes ?? 0) : isFinView ? 'nenhuma concluída ainda' : 'sem chamados resolvidos'}
          </span>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm">
          <span className="text-xs font-semibold text-slate-500 flex items-center gap-1">
            Satisfação do cliente
          </span>
          <div className="text-2xl font-extrabold text-slate-900 mt-1">
            {scopedKpis.csatSamples ? `${scopedKpis.avgCsat.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} / 5` : '—'}
          </div>
          <span className="text-[11px] text-emerald-700 font-semibold">
            {scopedKpis.csatSamples ? `${scopedKpis.csatSamples} avaliação(ões) no portal` : 'Nota de 1 a 5 dada pelo cliente no portal; ainda sem avaliações'}
          </span>
        </div>
      </div>

      {/* FILTER & VIEW MODE TOOLBAR */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-60">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={isFinView ? 'Buscar FIN-45, empresa, assunto...' : 'Buscar TEC-123, FIN-45, S/N, empresa...'}
              aria-busy={serverSearchPending}
              className="w-full pl-8 pr-3 py-1.5 rounded-xl border border-slate-200 text-xs bg-slate-50 focus:bg-white focus:outline-none focus:border-accent"
            />
          </div>
          {onRefreshTickets && (
            <ListRefreshButton
              listing="tickets"
              loading={refreshingTickets || serverSearchPending}
              ariaLabel="Atualizar listagem de chamados"
              onClick={async () => {
                setRefreshingTickets(true);
                try {
                  setTicketsListRefreshNonce((n) => n + 1);
                  await onRefreshTickets();
                } finally {
                  setRefreshingTickets(false);
                }
              }}
            />
          )}

          <select
            value={pipelineFilter}
            onChange={(e) => setPipelineFilter(e.target.value)}
            className="px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold bg-white text-slate-700"
          >
            <option value="ALL">Todos os pipelines</option>
            {pipelines.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.prefix}-)
              </option>
            ))}
          </select>

          {canManagePipelines && (
            <button
              type="button"
              onClick={() => {
                setPipelineFormError('');
                setPipelineForm({ id: '', name: '', prefix: '', mailbox: '', isActive: true });
                setShowPipelinesModal(true);
              }}
              className="px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold bg-white text-slate-700 cursor-pointer hover:bg-slate-50"
            >
              Pipelines
            </button>
          )}

          <select
            value={queueFilter}
            onChange={(e) => setQueueFilter(e.target.value)}
            className="px-3 py-1.5 rounded-xl border border-slate-200 text-xs bg-white text-slate-700"
          >
            <option value="ALL">Todas as Filas</option>
            {allQueues.map((q) => (
              <option key={q} value={q}>
                {setaNocQueueLabel(q)}
              </option>
            ))}
          </select>

          {!isFinView && (
          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="px-3 py-1.5 rounded-xl border border-slate-200 text-xs bg-white text-slate-700"
          >
            <option value="ALL">Todas as Categorias</option>
            <option value="INCIDENT">Incidente / Link / Voz</option>
            <option value="SUPPORT">Suporte / RMA Locação</option>
            <option value="BUG">Engenharia Core / E1</option>
            <option value="BILLING">Faturamento &amp; Contratos</option>
            <option value="FEATURE_REQUEST">Expansão / Mudança</option>
          </select>
          )}

          <select
            value={priorityFilter}
            onChange={(e) => setPriorityFilter(e.target.value)}
            className="px-3 py-1.5 rounded-xl border border-slate-200 text-xs bg-white text-slate-700"
          >
            <option value="ALL">Todas as Prioridades</option>
            <option value="CRITICAL">P1 • Crítica (1h / 4h)</option>
            <option value="HIGH">P2 • Alta (2h / 8h)</option>
            <option value="MEDIUM">P3 • Média (4h / 24h)</option>
            <option value="LOW">P4 • Baixa (8h / 48h)</option>
          </select>

          <select
            value={slaFilter}
            onChange={(e) => setSlaFilter(e.target.value)}
            className="px-3 py-1.5 rounded-xl border border-slate-200 text-xs bg-white text-slate-700"
          >
            <option value="ALL">Todos os Status de SLA</option>
            <option value="ON_TRACK">No Prazo (ON_TRACK)</option>
            <option value="AT_RISK">Em Risco (AT_RISK)</option>
            <option value="BREACHED">Violado (BREACHED)</option>
          </select>
        </div>

        {/* BARRA CORPORATIVA DE 5 MODOS DE VISUALIZAÇÃO */}
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar w-full lg:w-auto pb-0.5">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mr-1 shrink-0">
            Visualização:
          </span>
          {TICKETS_VIEW_MODES.map((vm) => {
            const active = viewMode === vm.id;
            return (
              <button
                key={vm.id}
                type="button"
                onClick={() => handleSelectTicketViewMode(vm.id)}
                className={`shrink-0 px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer border ${
                  active
                    ? 'bg-accent text-white border-accent shadow-2xs'
                    : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                }`}
              >
                <span className="hidden sm:inline">{vm.label}</span>
                <span className="sm:hidden">{vm.shortLabel}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* MAIN WORKSPACE: 5 VIEW MODES (detalhe do chamado abre em janela flutuante) */}
      <div>
        <div>
          {/* MODO 1: KANBAN POR STATUS DO CHAMADO */}
          {viewMode === 'KANBAN' && (
            <div className="space-y-3">
              {/* Filtro rápido de etapa para celular (< md) */}
              <div className="md:hidden flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1">
                <button
                  type="button"
                  onClick={() => setMobileStatusFilter('ALL')}
                  className={`shrink-0 px-2.5 py-1.5 rounded text-[11px] font-semibold cursor-pointer ${
                    mobileStatusFilter === 'ALL'
                      ? 'bg-accent text-white'
                      : 'bg-white border border-slate-200 text-slate-700'
                  }`}
                >
                  Todos ({filteredTickets.length})
                </button>
                {statusColumns.map((col) => {
                  const cnt = filteredTickets.filter((t) =>
                    col.id === 'RESOLVED'
                      ? t.status === 'RESOLVED' || t.status === 'CLOSED'
                      : t.status === col.id
                  ).length;
                  return (
                    <button
                      key={col.id}
                      type="button"
                      onClick={() => setMobileStatusFilter(col.id)}
                      className={`shrink-0 px-2.5 py-1.5 rounded text-[11px] font-semibold cursor-pointer ${
                        mobileStatusFilter === col.id
                          ? 'bg-accent text-white'
                          : 'bg-white border border-slate-200 text-slate-700'
                      }`}
                    >
                      {col.label.split('(')[0].trim()} ({cnt})
                    </button>
                  );
                })}
              </div>

              {/* 18/12: colunas com largura mínima (rolagem lateral quando a tela é estreita)
                  e rolagem própria, no padrão do quadro do HubSpot. */}
              <div className="grid grid-cols-1 md:grid-cols-none md:grid-flow-col md:auto-cols-[minmax(240px,1fr)] gap-4 md:overflow-x-auto md:pb-2 items-start">
                {statusColumns.filter(
                  (col) => mobileStatusFilter === 'ALL' || col.id === mobileStatusFilter
                ).map((col) => {
                  const colTickets = filteredTickets.filter((t) =>
                    col.id === 'RESOLVED'
                      ? t.status === 'RESOLVED' || t.status === 'CLOSED'
                      : t.status === col.id
                  );
                  // Colunas em andamento: P1 primeiro e, na mesma prioridade, o mais antigo
                  // (prazo de SLA mais perto). Resolvidos seguem do mais recente para o mais antigo.
                  if (col.id !== 'RESOLVED') {
                    colTickets.sort(
                      (a, b) =>
                        (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9) ||
                        String(a.createdAt || '').localeCompare(String(b.createdAt || ''))
                    );
                  }
                  const visibleCount = kanbanVisible[col.id] ?? TICKET_LIST_PAGE_SIZE;
                  const shownTickets = colTickets.slice(0, visibleCount);
                  const hiddenCount = colTickets.length - shownTickets.length;
                  return (
                    <div
                      key={col.id}
                      className={`min-w-0 flex flex-col rounded-2xl border-t-4 border border-slate-200 bg-white shadow-sm md:max-h-[calc(100vh-220px)] ${col.color}`}
                    >
                      <div className="flex items-center justify-between gap-2 px-4 pt-3 pb-2 shrink-0">
                        <span className="text-xs font-semibold text-slate-800 truncate">{col.label}</span>
                        <span className="shrink-0 px-2 py-0.5 rounded-full bg-slate-900 text-white text-[10px] font-semibold">
                          {colTickets.length}
                        </span>
                      </div>

                      <div className="space-y-2.5 px-3 pb-3 md:overflow-y-auto min-h-0">
                        {shownTickets.map((t) => {
                          const isSelected = activeTicket?.id === t.id;
                          return (
                            <div
                              key={t.id}
                              onClick={() => setSelectedTicketId(t.id)}
                              className={`min-w-0 p-3.5 rounded-xl border bg-white cursor-pointer transition space-y-2 ${
                                isSelected
                                  ? 'border-accent ring-2 ring-accent/20 shadow-md'
                                  : 'border-slate-200 hover:border-slate-300 shadow-sm'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-1">
                                <span className="shrink-0 font-mono text-[11px] font-semibold text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded">
                                  {t.key}
                                </span>
                                {getPriorityBadge(t.priority)}
                              </div>

                              <h4 className="text-xs font-semibold text-slate-900 leading-snug break-words line-clamp-3">
                                {displayTicketSubject(t.subject)}
                              </h4>

                              {t.company && (
                                <div className="flex items-center gap-1.5 text-[11px] text-slate-600 font-semibold">
                                  <Building2 className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                  <span className="truncate">{t.company.name}</span>
                                </div>
                              )}

                              {ticketQueueLabel(t) ? (
                              <div className="text-[10px] font-semibold text-slate-500 truncate">
                                Fila: {ticketQueueLabel(t)}
                              </div>
                              ) : null}

                              {t.equipmentSerial && (
                                <div className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-mono text-[10px]">
                                  <Cpu className="w-3 h-3 text-slate-500" />
                                  <span className="truncate max-w-[160px]">{t.equipmentSerial}</span>
                                </div>
                              )}

                              <div className="flex flex-wrap items-center justify-between pt-2 border-t border-slate-100 gap-1.5">
                                {renderRealtimeSlaBadge(t, true)}
                                <select
                                  aria-label={`Mudar status de ${t.key}`}
                                  value={t.status}
                                  onClick={(e) => e.stopPropagation()}
                                  onChange={(e) => {
                                    e.stopPropagation();
                                    void handleStatusSelect(t, e.target.value);
                                  }}
                                  className="ml-auto max-w-full min-w-0 px-1.5 py-0.5 rounded border border-slate-200 bg-slate-50 text-[10px] text-slate-700 cursor-pointer"
                                >
                                  <option value="OPEN">Aberto</option>
                                  <option value="IN_PROGRESS">Atendimento</option>
                                  <option value="WAITING_CUSTOMER">Aguardando</option>
                                  <option value="RESOLVED">Resolvido</option>
                                  {onDeleteTicket && <option value={TRASH_OPTION}>Excluir (lixeira)</option>}
                                </select>
                              </div>
                            </div>
                          );
                        })}

                        {hiddenCount > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              setKanbanVisible((prev) => ({ ...prev, [col.id]: visibleCount + TICKET_LIST_PAGE_SIZE }))
                            }
                            className="w-full py-2 rounded-lg border border-dashed border-slate-300 text-[11px] font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
                          >
                            Mostrar mais {Math.min(TICKET_LIST_PAGE_SIZE, hiddenCount)} (faltam {hiddenCount})
                          </button>
                        )}

                        {colTickets.length === 0 && (
                          <div className="py-8 text-center text-xs text-slate-400">
                            Nenhum chamado nesta etapa
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* MODO 2: LISTA CORPORATIVA DENSA (TABELA COM FILA, SLA EM TEMPO REAL E AÇÕES RÁPIDAS) */}
          {viewMode === 'LIST' && (
            <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-sm">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[780px] text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-900 text-[10px] font-semibold uppercase text-white">
                      <th className="py-3 px-3">Protocolo</th>
                      <th className="py-3 px-3">Cliente / CNPJ</th>
                      <th className="py-3 px-3">Assunto &amp; Circuito S/N</th>
                      <th className="py-3 px-3">Prioridade</th>
                      <th className="py-3 px-3">Cronômetro SLA</th>
                      <th className="py-3 px-3">Fila / Técnico</th>
                      <th className="py-3 px-3">Status</th>
                      <th className="py-3 px-3 text-right">Ações</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {pagedTickets.map((t) => (
                      <tr
                        key={t.id}
                        onClick={() => setSelectedTicketId(t.id)}
                        className={`cursor-pointer transition ${
                          activeTicket?.id === t.id ? 'bg-orange-50/70' : 'hover:bg-slate-50'
                        }`}
                      >
                        <td className="py-3 px-3 font-mono font-semibold text-indigo-700">
                          {t.key}
                        </td>
                        <td className="py-3 px-3">
                          <div className="font-semibold text-slate-900">
                            {t.company?.name || 'Cliente Seta Telecom'}
                          </div>
                          <div className="text-[10px] font-mono text-slate-500">
                            {displayTicketCompanyCnpj(t.company?.cnpj)}
                          </div>
                        </td>
                        <td className="py-3 px-3">
                          <div className="font-semibold text-slate-900">{displayTicketSubject(t.subject)}</div>
                          {t.equipmentSerial && (
                            <span className="inline-block mt-0.5 px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-mono text-[10px]">
                              S/N: {t.equipmentSerial}
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-3">{getPriorityBadge(t.priority)}</td>
                        <td className="py-3 px-3">{renderRealtimeSlaBadge(t)}</td>
                        <td className="py-3 px-3 font-semibold text-slate-700">{ticketQueueLabel(t)}</td>
                        <td className="py-3 px-3" onClick={(e) => e.stopPropagation()}>
                          <select
                            value={t.status}
                            onChange={(e) => void handleStatusSelect(t, e.target.value)}
                            className="px-2 py-1 rounded border border-slate-300 bg-white text-[11px] text-slate-800"
                          >
                            <option value="OPEN">Aberto</option>
                            <option value="IN_PROGRESS">Em atendimento</option>
                            <option value="WAITING_CUSTOMER">Aguardando cliente</option>
                            <option value="RESOLVED">Resolvido</option>
                            {onDeleteTicket && <option value={TRASH_OPTION}>Excluir (lixeira)</option>}
                          </select>
                        </td>
                        <td className="py-3 px-3 text-right" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            onClick={() => setSelectedTicketId(t.id)}
                            className="px-2.5 py-1 rounded bg-accent hover:bg-accent-hover text-white font-semibold text-[11px] cursor-pointer"
                          >
                            Atender
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {ticketsPageFooter}
            </div>
          )}

          {/* MODO 3: GRADE COMPACTA (CARDS OTIMIZADOS PARA CELULAR & FIELD SERVICE) */}
          {viewMode === 'COMPACT_GRID' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
              {pagedTickets.map((t) => (
                <div
                  key={t.id}
                  onClick={() => setSelectedTicketId(t.id)}
                  className={`bg-white rounded-xl border p-4 shadow-2xs cursor-pointer transition flex flex-col justify-between gap-3 ${
                    activeTicket?.id === t.id
                      ? 'border-accent ring-2 ring-accent/20'
                      : 'border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded">
                        {t.key}
                      </span>
                      {getPriorityBadge(t.priority)}
                    </div>
                    <h4 className="text-xs font-semibold text-slate-900">{displayTicketSubject(t.subject)}</h4>
                    <div className="text-[11px] text-slate-600 font-semibold">
                      {t.company?.name || 'Cliente Seta Telecom'}
                      {t.equipmentSerial ? ` • S/N ${t.equipmentSerial}` : ''}
                    </div>
                    <div>{renderRealtimeSlaBadge(t)}</div>
                  </div>
                  <div className="pt-2 border-t border-slate-100 flex items-center justify-between gap-2 text-[11px]">
                    <span className="text-slate-500 truncate">{ticketQueueLabel(t)}</span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedTicketId(t.id);
                      }}
                      className="px-2.5 py-1 rounded bg-accent text-white font-semibold cursor-pointer shrink-0"
                    >
                      Abrir / O.S.
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
          {viewMode === 'COMPACT_GRID' && ticketsPageFooter && (
            <div className="mt-3 bg-white rounded-xl border border-slate-200 overflow-hidden">{ticketsPageFooter}</div>
          )}

          {/* MODO 4: LINHA DO TEMPO SLA (AGRUPADO POR URGÊNCIA E VENCIMENTO DO SLA) */}
          {viewMode === 'SLA_TIMELINE' && (
            <div className="space-y-4">
              {[
                {
                  key: 'CRITICAL_SLA',
                  title: '1. SLA Crítico — Violado ou Prestes a Vencer (Ação Imediata)',
                  accent: 'border-l-4 border-l-rose-600',
                  items: filteredTickets.filter((t) => {
                    const sla = computeLiveSlaCountdown(t, nowMs);
                    return (
                      t.status !== 'RESOLVED' &&
                      t.status !== 'CLOSED' &&
                      (sla.slaStatus === 'BREACHED' || sla.slaStatus === 'AT_RISK' || t.priority === 'CRITICAL')
                    );
                  }),
                },
                {
                  key: 'NORMAL_SLA',
                  title: '2. Dentro do Prazo SLA — Operação Normal (N1 / N2 / Campo)',
                  accent: 'border-l-4 border-l-amber-500',
                  items: filteredTickets.filter((t) => {
                    const sla = computeLiveSlaCountdown(t, nowMs);
                    return (
                      t.status !== 'RESOLVED' &&
                      t.status !== 'CLOSED' &&
                      sla.slaStatus === 'ON_TRACK' &&
                      t.priority !== 'CRITICAL'
                    );
                  }),
                },
                {
                  key: 'COMPLETED_SLA',
                  title: '3. Chamados Resolvidos / Concluídos no SLA',
                  accent: 'border-l-4 border-l-emerald-600',
                  items: filteredTickets.filter(
                    (t) => t.status === 'RESOLVED' || t.status === 'CLOSED'
                  ),
                },
              ].map((bucket) => (
                <div
                  key={bucket.key}
                  className={`bg-white rounded-xl border border-slate-200 p-4 shadow-2xs space-y-3 ${bucket.accent}`}
                >
                  <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                    <h3 className="text-sm font-semibold text-slate-900">{bucket.title}</h3>
                    <span className="px-2.5 py-0.5 rounded-full bg-slate-900 text-white text-xs font-semibold">
                      {bucket.items.length} chamado(s)
                    </span>
                  </div>
                  <div className="divide-y divide-slate-100 text-xs">
                    {bucket.items.map((t) => (
                      <div
                        key={t.id}
                        onClick={() => setSelectedTicketId(t.id)}
                        className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 cursor-pointer hover:bg-slate-50 px-2 rounded"
                      >
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-mono font-semibold text-indigo-700">{t.key}</span>
                            {getPriorityBadge(t.priority)}
                            <strong className="text-slate-900">{displayTicketSubject(t.subject)}</strong>
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            {t.company?.name || 'Cliente Seta'}{ticketQueueLabel(t) ? ` • Fila: ${ticketQueueLabel(t)}` : ''}
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          {renderRealtimeSlaBadge(t)}
                          <button
                            type="button"
                            onClick={() => setSelectedTicketId(t.id)}
                            className="px-2.5 py-1 rounded bg-accent text-white font-semibold text-[11px]"
                          >
                            Atender
                          </button>
                        </div>
                      </div>
                    ))}
                    {bucket.items.length === 0 && (
                      <div className="py-4 text-center text-slate-400">
                        Nenhum chamado nesta faixa de SLA.
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* MODO 5: POR FILA DE ATENDIMENTO (N1 / N2 / N3 / CAMPO) E TÉCNICO */}
          {viewMode === 'BY_QUEUE_TECH' && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {allQueues.map((queueName) => {
                const qTickets = filteredTickets.filter((t) => ticketMatchesQueue(t, queueName));
                const openCnt = qTickets.filter(
                  (t) => t.status !== 'RESOLVED' && t.status !== 'CLOSED'
                ).length;
                const critCnt = qTickets.filter((t) => t.priority === 'CRITICAL').length;
                return (
                  <div
                    key={queueName}
                    className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs space-y-3 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
                      <div>
                        <h4 className="text-sm font-semibold text-accent">{setaNocQueueLabel(queueName)}</h4>
                        <span className="text-[11px] text-slate-500">
                          {qTickets.length} protocolo(s) • <strong>{openCnt} em aberto</strong>
                        </span>
                      </div>
                      {critCnt > 0 && (
                        <span className="px-2 py-0.5 rounded bg-rose-100 text-rose-800 font-semibold text-[10px]">
                          {critCnt} P1 Crítico
                        </span>
                      )}
                    </div>
                    <div className="divide-y divide-slate-100 max-h-64 overflow-y-auto">
                      {qTickets.map((t) => (
                        <div
                          key={t.id}
                          onClick={() => setSelectedTicketId(t.id)}
                          className="py-2 flex items-center justify-between gap-2 cursor-pointer hover:bg-slate-50 px-1 rounded"
                        >
                          <div className="min-w-0">
                            <div className="font-semibold text-slate-900 truncate">
                              <span className="font-mono text-indigo-700 mr-1.5">{t.key}</span>
                              {displayTicketSubject(t.subject)}
                            </div>
                            <span className="text-[10px] text-slate-500">
                              {t.company?.name || 'Cliente Seta Telecom'} • {TICKET_STATUS_LABEL[t.status] || t.status}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {renderRealtimeSlaBadge(t, true)}
                          </div>
                        </div>
                      ))}
                      {qTickets.length === 0 && (
                        <div className="py-4 text-center text-slate-400">
                          Sem chamados ativos nesta fila.
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

      {trashOpen && onDeleteTicket && (
        <ServiceDeskTrashDialog
          onClose={() => setTrashOpen(false)}
          onChanged={() => onRefreshTickets?.()}
        />
      )}

      {/* Detalhe do chamado: janela flutuante sobre o quadro */}
      {activeTicket && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="setadesk-ticket-dialog-title"
          onClick={(event) => {
            if (event.target === event.currentTarget) closeTicketDialog();
          }}
        >
          <div
            ref={ticketDialogRef}
            tabIndex={-1}
            className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-[960px] max-h-[90vh] flex flex-col overflow-hidden outline-none"
            onClick={(event) => event.stopPropagation()}
          >
            {/* Ticket Header */}
            <div className="p-5 bg-slate-50 border-b border-slate-200 text-slate-800 space-y-3 shrink-0">
              <div className="flex items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="px-2.5 py-1 rounded-lg bg-accent text-white font-mono text-xs font-semibold">
                    {activeTicket.key}
                  </span>
                  {activeTicket.channel === 'EMAIL' && (
                    <span className="px-2 py-0.5 rounded-md border border-sky-200 bg-sky-50 text-sky-700 text-xs font-semibold">
                      E-mail
                    </span>
                  )}
                  {getPriorityBadge(activeTicket.priority)}
                  {renderRealtimeSlaBadge(activeTicket)}
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      // 18/12 (Marcelo): traz os e-mails do chamado (contato, solicitante, quem escreveu e cópias).
                      const rcpt = ticketEmailRecipients(activeTicket, [
                        ...pipelines.map((p) => p.mailbox),
                        ...SETA_OWN_MAILBOXES,
                      ]);
                      setEmailModalPayload({
                        docType: 'TICKET_REPLY',
                        recipientEmail: rcpt.to.join(', '),
                        ccEmails: rcpt.cc,
                        recipientName: rcpt.recipientName,
                        companyName: activeTicket.company?.name || 'Cliente Seta Telecom',
                        companyId: activeTicket.companyId || activeTicket.company?.id || null,
                        contactId: activeTicket.contactId || activeTicket.contact?.id || null,
                        documentCode: activeTicket.key,
                        ticketId: activeTicket.id,
                      });
                    }}
                    className="px-2.5 py-1 rounded-lg bg-sky-600 hover:bg-sky-500 text-[10px] font-semibold text-white inline-flex items-center gap-1 cursor-pointer"
                  >
                    Enviar E-mail ao Cliente
                  </button>
                  <a
                    href={`/portal?ticket=${activeTicket.key}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="Abrir link público do protocolo no Portal do Cliente"
                    className="px-2 py-1 rounded-lg bg-white border border-slate-200 hover:bg-emerald-50 text-[10px] font-semibold text-emerald-800 inline-flex items-center gap-1"
                  >
                    <ExternalLink className="w-3 h-3" /> Portal
                  </a>
                  {onDeleteTicket && (
                    <button
                      type="button"
                      onClick={() => void handleDeleteActiveTicket()}
                      disabled={deletingTicket}
                      title={TICKET_TRASH_BUTTON_TITLE}
                      className="px-2 py-1 rounded-lg bg-white border border-slate-200 text-[10px] font-semibold text-slate-600 hover:text-rose-700 hover:bg-rose-50 cursor-pointer disabled:opacity-40 inline-flex items-center gap-1"
                    >
                      <Trash2 className="w-3 h-3" /> {TICKET_TRASH_BUTTON_LABEL}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={closeTicketDialog}
                    aria-label="Fechar"
                    className="p-1 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-200 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <h3 id="setadesk-ticket-dialog-title" className="text-base font-semibold leading-snug">{displayTicketSubject(activeTicket.subject)}</h3>

              <div className="flex flex-wrap items-center gap-3 text-xs font-semibold text-slate-700 pt-1">
                {activeTicket.company && (
                  <span className="inline-flex items-center gap-1">
                    <Building2 className="w-3.5 h-3.5 text-[#ff987f]" />
                    {activeTicket.company.name}
                  </span>
                )}
                {activeTicket.contact && (
                  <span className="inline-flex items-center gap-1">
                    <User className="w-3.5 h-3.5 text-emerald-700" />
                    {activeTicket.contact.firstName} {activeTicket.contact.lastName} (
                    {displayContactEmail(activeTicket.contact.email)})
                  </span>
                )}
              </div>

              {/* Quick Stage Transition Buttons */}
              <div className="pt-2 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-slate-600">
                  Categoria: <strong className="text-slate-800">{getCategoryLabel(activeTicket.category)}</strong>
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {(['OPEN', 'IN_PROGRESS', 'WAITING_CUSTOMER', 'RESOLVED'] as TicketStatus[]).map(
                    (st) => (
                      <button
                        key={st}
                        type="button"
                        onClick={() => onUpdateTicket(activeTicket.id, { status: st })}
                        className={`px-2.5 py-1 rounded-lg text-[10px] font-semibold transition cursor-pointer ${
                          activeTicket.status === st
                            ? 'bg-emerald-700 text-white'
                            : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        {st === 'OPEN'
                          ? 'Aberto'
                          : st === 'IN_PROGRESS'
                            ? 'Em Atendimento'
                            : st === 'WAITING_CUSTOMER'
                              ? 'Aguardar Cliente'
                              : 'Resolver'}
                      </button>
                    )
                  )}
                </div>
              </div>
            </div>

            {/* Roteamento, prioridade e integração ERP */}
            <div className="flex-1 min-h-0 overflow-y-auto">
            <div className="p-4 bg-slate-50 border-b border-slate-200 space-y-3 text-xs">
              {ticketActionError && (
                <div className="px-3 py-2 rounded-lg border border-rose-200 bg-rose-50 text-xs font-semibold text-rose-800">
                  {ticketActionError}
                </div>
              )}
              <p className="text-slate-700 leading-relaxed whitespace-pre-wrap break-words">
                {displayTicketDescription(activeTicket.description)}
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                {!isFinanceTicket && (
                <div>
                  <label className="block text-[10px] font-semibold uppercase text-slate-500 mb-1">
                    Fila / Especialista
                  </label>
                  <select
                    value={ticketEffectiveQueue(activeTicket)}
                    onChange={(e) =>
                      onUpdateTicket(activeTicket.id, { assignee: e.target.value })
                    }
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-800"
                  >
                    {allQueues.map((q) => (
                      <option key={q} value={q}>
                        {setaNocQueueLabel(q)}
                      </option>
                    ))}
                  </select>
                </div>
                )}

                <div>
                  <label className="block text-[10px] font-semibold uppercase text-slate-500 mb-1">
                    Severidade / Prioridade (Recalcula SLA)
                  </label>
                  <select
                    value={activeTicket.priority}
                    onChange={(e) =>
                      onUpdateTicket(activeTicket.id, {
                        priority: e.target.value as TicketPriority,
                      })
                    }
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-800"
                  >
                    <option value="CRITICAL">P1 • Crítica (SLA 1h / 4h)</option>
                    <option value="HIGH">P2 • Alta (SLA 2h / 8h)</option>
                    <option value="MEDIUM">P3 • Média (SLA 4h / 24h)</option>
                    <option value="LOW">P4 • Baixa (SLA 8h / 48h)</option>
                  </select>
                </div>
              </div>

              {!isFinanceTicket && (
              <>
              {/* Equipment Serial & Contract Link */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[10px] font-semibold uppercase text-slate-500 mb-1">
                    Serial Number / Circuito Telecom
                  </label>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={serialDraft}
                      onChange={(e) => setSerialDraft(e.target.value)}
                      placeholder="Ex: SN-FGT100F-BR77410"
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-mono text-slate-800"
                    />
                    {serialDraft !== (activeTicket.equipmentSerial || '') && (
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateTicket(activeTicket.id, {
                            equipmentSerial: serialDraft.trim() || null,
                          })
                        }
                        className="px-2.5 py-1.5 rounded-lg bg-slate-900 text-white text-[10px] font-semibold shrink-0 cursor-pointer"
                      >
                        Salvar
                      </button>
                    )}
                  </div>
                </div>

                <div>
                  <label className="block text-[10px] font-semibold uppercase text-slate-500 mb-1">
                    Contrato de Locação ERP (SV 31)
                  </label>
                  <select
                    value={activeTicket.contractId || ''}
                    onChange={(e) =>
                      onUpdateTicket(activeTicket.id, {
                        contractId: e.target.value || null,
                      })
                    }
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-800"
                  >
                    <option value="">Sem contrato vinculado</option>
                    {rentalContracts.map((ctr) => (
                      <option key={ctr.id} value={ctr.id}>
                        {ctr.contractNumber} — {ctr.companyName}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Linked ERP Service Order (O.S.) or Action Button to Generate O.S. */}
              <div className="pt-2 border-t border-slate-200/80 flex flex-wrap items-center justify-between gap-2">
                {linkedServiceOrder ? (
                  <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-900 text-xs font-semibold">
                    <Wrench className="w-3.5 h-3.5 text-indigo-600" />
                    <span>
                      O.S. STI HUB ERP Vinculada: <strong>#{linkedServiceOrder.code}</strong> ({linkedServiceOrder.status})
                    </span>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={creatingOs}
                    onClick={handleGenerateOs}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-accent hover:bg-accent-hover text-white text-xs font-semibold shadow-xs transition cursor-pointer disabled:opacity-50"
                  >
                    <Wrench className="w-3.5 h-3.5 text-accent" />
                    {creatingOs ? 'Gerando O.S. no ERP...' : 'Gerar O.S. Técnica (STI HUB ERP)'}
                  </button>
                )}

                {linkedContract && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-lg">
                    <FileSignature className="w-3.5 h-3.5 text-emerald-600" />
                    {linkedContract.contractNumber}
                  </span>
                )}
              </div>
              </>
              )}

              {/* SLA Timestamps & CSAT Rating for Resolved Tickets */}
              <div className="flex flex-wrap items-center justify-between text-[11px] text-slate-500 pt-1">
                <span>
                  Meta Resolução SLA: <strong>{formatDateTimeBR(activeTicketSla?.slaResolutionDueAt || activeTicket.slaResolutionDueAt)}</strong>
                </span>
                <span>Aberto {formatRelativeDays(activeTicket.createdAt)}</span>
              </div>

              {(activeTicket.status === 'RESOLVED' || activeTicket.status === 'CLOSED') && (
                <div className="p-2.5 rounded-xl bg-emerald-50/90 border border-emerald-200 flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-emerald-900 flex items-center gap-1.5">
                    <Star className="w-3.5 h-3.5 text-amber-500 fill-amber-400" />
                    Avaliação CSAT do Cliente:
                  </span>
                  <div className="flex items-center gap-1">
                    {[1, 2, 3, 4, 5].map((star) => (
                      // Pacote H: CSAT e do CLIENTE (portal); a equipe so visualiza.
                      <span
                        key={star}
                        title={activeTicket.csatScore ? `Nota do cliente: ${activeTicket.csatScore}/5` : 'Aguardando avaliação do cliente no portal'}
                        className={`px-2 py-0.5 rounded text-xs font-semibold ${
                          (activeTicket.csatScore || 0) >= star
                            ? 'bg-amber-400 text-slate-950'
                            : 'bg-white border border-slate-200 text-slate-400'
                        }`}
                      >
                        {star}/5
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Thread of Public Customer Replies & Internal Team Notes */}
            <div className="p-4 space-y-3">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Histórico de Atendimento &amp; Notas Internas ({ticketThread.length})
              </div>

              {ticketThread.length === 0 && (
                <p className="text-xs font-semibold text-slate-500">Nenhuma mensagem neste chamado ainda.</p>
              )}

              <SentEmailAttachmentsList linkKey="ticketId" linkId={activeTicket.id} refreshKey={sentEmailCount} />

              {ticketThread.map((c) => (
                <div
                  key={c.id}
                  className={`p-3.5 rounded-xl border text-xs space-y-1 ${
                    c.isInternal
                      ? 'bg-amber-50/90 border-amber-300 text-amber-950'
                      : c.direction === 'CUSTOMER'
                        ? 'bg-slate-100 border-slate-200 text-slate-900'
                        : 'bg-indigo-50/70 border-indigo-200 text-slate-900'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold flex items-center gap-1.5">
                      {c.isInternal && <Lock className="w-3.5 h-3.5 text-amber-700" />}
                      {c.author}
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                          c.isInternal
                            ? 'bg-amber-200/80 text-amber-900'
                            : c.direction === 'CUSTOMER'
                              ? 'bg-slate-200 text-slate-700'
                              : 'bg-indigo-100 text-indigo-800'
                        }`}
                      >
                        {c.isInternal ? 'Nota Interna' : c.direction === 'CUSTOMER' ? 'Cliente' : 'Equipe'}
                      </span>
                    </span>
                    <span className="text-[10px] text-slate-500">{formatDateTimeBR(c.at)}</span>
                  </div>
                  {c.subject && (
                    <div className="font-semibold text-slate-700">{displayTicketSubject(c.subject)}</div>
                  )}
                  <p className="leading-relaxed whitespace-pre-wrap break-words">
                    {displayTicketCommentBody(c.body)}
                  </p>
                </div>
              ))}
            </div>

            {/* Agent Composer: Public Reply vs Internal Note */}
            </div>
            <div className="p-4 border-t border-slate-200 bg-white space-y-3 shrink-0">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setIsInternalNote(false)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                    !isInternalNote
                      ? 'bg-indigo-600 text-white'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  <MessageSquare className="w-3.5 h-3.5" />
                  Responder ao cliente (aparece no Portal)
                </button>
                <button
                  type="button"
                  onClick={() => setIsInternalNote(true)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                    isInternalNote
                      ? 'bg-amber-500 text-white'
                      : 'bg-amber-50 text-amber-800 hover:bg-amber-100'
                  }`}
                >
                  <Lock className="w-3.5 h-3.5" />
                  Nota Interna
                </button>
              </div>

              <textarea
                rows={3}
                value={commentBody}
                onChange={(e) => setCommentBody(e.target.value)}
                placeholder={
                  isInternalNote
                    ? 'Escreva uma nota interna (o cliente não vê)...'
                    : 'Escreva a resposta para o cliente. Ela aparece no Portal do Cliente e conta como 1ª resposta do SLA.'
                }
                className={`w-full px-3 py-2 rounded-xl border text-xs focus:outline-none ${
                  isInternalNote
                    ? 'bg-amber-50/40 border-amber-300 focus:border-amber-500'
                    : 'bg-white border-slate-200 focus:border-indigo-500'
                }`}
              />

              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  disabled={sendingComment || !commentBody.trim()}
                  onClick={() => handleSendComment('RESOLVED')}
                  className="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition disabled:opacity-40 cursor-pointer"
                >
                  Enviar &amp; Marcar Resolvido
                </button>

                <button
                  type="button"
                  disabled={sendingComment || !commentBody.trim()}
                  onClick={() => handleSendComment()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-accent hover:bg-accent-hover text-white text-xs font-semibold transition disabled:opacity-40 cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" />
                  {isInternalNote ? 'Salvar Nota Interna' : 'Enviar Resposta'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      </div>

        </div>
      )}

        </div>
      </div>

      {emailModalPayload && (
        <ClientEmailComposerModal
          payload={emailModalPayload}
          onClose={() => setEmailModalPayload(null)}
          onSentSuccess={() => setSentEmailCount((n) => n + 1)}
        />
      )}

      {/* NEW TICKET MODAL */}
      {showNewModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-lg w-full p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900 flex items-center gap-2">
                <Ticket className="w-4 h-4 text-accent" />
                Abrir Novo Chamado no Desk Service
              </h3>
              <button
                type="button"
                onClick={() => setShowNewModal(false)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateSubmit} className="space-y-3.5">
              {pipelines.length > 0 && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Pipeline</label>
                  <select
                    value={newPipelineId}
                    onChange={(e) => setNewPipelineId(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs font-semibold bg-white"
                  >
                    {pipelines.filter((p) => p.isActive !== false).map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.prefix}-)
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  {isFinForm ? 'Assunto da solicitação *' : 'Assunto do Chamado / Incidente Telecom *'}
                </label>
                <input
                  type="text"
                  required
                  value={newSubject}
                  onChange={(e) => setNewSubject(e.target.value)}
                  placeholder={isFinForm ? 'Ex: 2ª via do boleto de dezembro' : 'Ex: Queda de Tronco SIP / RMA de Gateway PABX IP em Locação'}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Categoria</label>
                  <select
                    value={newCategory}
                    onChange={(e) => setNewCategory(e.target.value as TicketCategory)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs bg-white"
                  >
                    {isFinForm ? (
                      <option value="BILLING">Financeiro / Administrativo</option>
                    ) : (
                      <>
                        <option value="INCIDENT">Incidente / Link / Voz</option>
                        <option value="SUPPORT">Suporte Técnico / RMA Locação</option>
                        <option value="BUG">Falha Core / Entroncamento E1</option>
                        <option value="BILLING">Faturamento &amp; Contratos</option>
                        <option value="FEATURE_REQUEST">Expansão / Mudança de Parque</option>
                      </>
                    )}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Prioridade (Define SLA)
                  </label>
                  <select
                    value={newPriority}
                    onChange={(e) => setNewPriority(e.target.value as TicketPriority)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs bg-white"
                  >
                    <option value="CRITICAL">P1 • Crítica (SLA 1h / 4h)</option>
                    <option value="HIGH">P2 • Alta (SLA 2h / 8h)</option>
                    <option value="MEDIUM">P3 • Média (SLA 4h / 24h)</option>
                    <option value="LOW">P4 • Baixa (SLA 8h / 48h)</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Cliente / Contato Solicitante
                  </label>
                  <select
                    value={newContactId}
                    onChange={(e) => setNewContactId(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs bg-white"
                  >
                    <option value="">Selecionar contato...</option>
                    {contacts.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.firstName} {c.lastName} ({c.email})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Canal de Entrada
                  </label>
                  <select
                    value={newChannel}
                    onChange={(e) => setNewChannel(e.target.value as TicketChannel)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs bg-white"
                  >
                    <option value="WEB_PORTAL">Portal do Cliente (Web)</option>
                    <option value="WHATSAPP">WhatsApp Enterprise</option>
                    <option value="EMAIL">E-mail Suporte</option>
                    <option value="CHAT">Chat In-App</option>
                    <option value="PHONE">Telefone Plantão 0800</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Fila Operacional
                </label>
                <select
                  value={newAssignee}
                  onChange={(e) => setNewAssignee(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs bg-white"
                >
                  {formQueues.map((q) => (
                    <option key={q} value={q}>
                      {setaNocQueueLabel(q)}
                    </option>
                  ))}
                </select>
              </div>

              {!isFinForm && (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Contrato de Locação (Opcional)
                  </label>
                  <select
                    value={newContractId}
                    onChange={(e) => setNewContractId(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs bg-white"
                  >
                    <option value="">Nenhum contrato selecionado</option>
                    {rentalContracts.map((ctr) => (
                      <option key={ctr.id} value={ctr.id}>
                        {ctr.contractNumber} — {ctr.companyName}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Serial Number / Circuito
                  </label>
                  <input
                    type="text"
                    value={newEquipmentSerial}
                    onChange={(e) => setNewEquipmentSerial(e.target.value)}
                    placeholder="Ex: SN-SETA-PABX-99812A"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs font-mono"
                  />
                </div>
              </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  {isFinForm ? 'Descrição' : 'Descrição Técnica Detalhada'}
                </label>
                <textarea
                  rows={3}
                  value={newDesc}
                  onChange={(e) => setNewDesc(e.target.value)}
                  placeholder={isFinForm ? 'Descreva o pedido: boleto, nota fiscal, valor, vencimento...' : 'Descreva os sintomas, alarmes Zabbix, logs SIP ou solicitação de RMA...'}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowNewModal(false)}
                  className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-accent text-white text-xs font-semibold cursor-pointer"
                >
                  Registrar Chamado com SLA
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showPipelinesModal && canManagePipelines && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-2xl w-full p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Pipelines do Desk Service</h3>
              <button
                type="button"
                onClick={() => setShowPipelinesModal(false)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs font-semibold text-slate-500">
              Cada pipeline tem nome, prefixo, caixa de e-mail e sequencia propria. Novas filas podem ser criadas aqui.
            </p>
            <div className="border border-slate-200 rounded-xl divide-y divide-slate-100">
              {pipelines.map((p) => (
                <div key={p.id} className="flex items-center justify-between gap-3 px-3 py-2">
                  <div>
                    <div className="text-sm font-semibold text-slate-900">
                      {p.name} <span className="font-semibold text-slate-500">{p.prefix}-</span>
                    </div>
                    <div className="text-xs font-semibold text-slate-500">
                      {p.mailbox || 'sem caixa'} {p.isActive === false ? '· inativa' : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 cursor-pointer"
                    onClick={() => {
                      setPipelineFormError('');
                      setPipelineForm({
                        id: p.id,
                        name: p.name,
                        prefix: p.prefix,
                        mailbox: p.mailbox || '',
                        isActive: p.isActive !== false,
                      });
                    }}
                  >
                    Editar
                  </button>
                </div>
              ))}
            </div>
            <form
              className="space-y-3 pt-2 border-t border-slate-100"
              onSubmit={async (e) => {
                e.preventDefault();
                setPipelineFormError('');
                try {
                  const payload = {
                    name: pipelineForm.name.trim(),
                    prefix: pipelineForm.prefix.trim(),
                    mailbox: pipelineForm.mailbox.trim() || null,
                    isActive: pipelineForm.isActive,
                  };
                  const res = await fetch(
                    pipelineForm.id ? `/api/tickets/pipelines/${pipelineForm.id}` : '/api/tickets/pipelines',
                    {
                      method: pipelineForm.id ? 'PATCH' : 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify(payload),
                    }
                  );
                  const json = await res.json().catch(() => ({}));
                  if (!res.ok) {
                    setPipelineFormError(String(json.error || 'Nao foi possivel salvar a fila.'));
                    return;
                  }
                  const saved = json.data as SetaDeskPipeline;
                  setPipelines((prev) => {
                    const others = prev.filter((x) => x.id !== saved.id);
                    return [...others, saved].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
                  });
                  setPipelineForm({ id: '', name: '', prefix: '', mailbox: '', isActive: true });
                } catch {
                  setPipelineFormError('Nao foi possivel salvar a fila.');
                }
              }}
            >
              <h4 className="text-sm font-semibold text-slate-900">
                {pipelineForm.id ? 'Editar pipeline' : 'Criar novo pipeline'}
              </h4>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Nome</label>
                  <input
                    required
                    value={pipelineForm.name}
                    onChange={(e) => setPipelineForm((s) => ({ ...s, name: e.target.value }))}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs font-semibold"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Prefixo</label>
                  <input
                    required
                    value={pipelineForm.prefix}
                    onChange={(e) => setPipelineForm((s) => ({ ...s, prefix: e.target.value.toUpperCase() }))}
                    placeholder="TEC"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs font-semibold"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Caixa de e-mail</label>
                <input
                  type="email"
                  value={pipelineForm.mailbox}
                  onChange={(e) => setPipelineForm((s) => ({ ...s, mailbox: e.target.value }))}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs font-semibold"
                />
              </div>
              {pipelineFormError && (
                <p className="text-xs font-semibold text-rose-700">{pipelineFormError}</p>
              )}
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setPipelineForm({ id: '', name: '', prefix: '', mailbox: '', isActive: true })}
                  className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 cursor-pointer"
                >
                  Limpar
                </button>
                <button type="submit" className="px-4 py-2 rounded-xl bg-accent text-white text-xs font-semibold cursor-pointer">
                  {pipelineForm.id ? 'Salvar alteracoes' : 'Criar pipeline'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

    </div>
  );
}

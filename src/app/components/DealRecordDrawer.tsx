'use client';

import { contactEmailForRead } from '../../modules/data-health/invented-contact-email';
import AssocRecordCard from './AssocRecordCard';
import DealWonWorkflowPanel from './DealWonWorkflowPanel';
import DealChatPanel from './DealChatPanel';
import {
  collectAssociatedCompanies,
  collectAssociatedContacts,
} from '../lib/assoc-record-card';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { FollowupStatusView } from '../../modules/deals/proposal-followup-service';
import { dealLinkedProposalId, resolveDealLinkedProposal } from '../../modules/deals/proposal-deal-link';
import { safeDealProposalHref } from '../../modules/deals/deal-proposal-fields';
import {
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  Handshake,
  ListTodo,
  Mail,
  MoreHorizontal,
  Phone,
  Search,
  Settings,
  StickyNote,
  Trash2,
  X,
} from 'lucide-react';
import {
  Company,
  Contact,
  ErpCommercialProposal,
  ErpFinancialEntry,
  ErpFiscalInvoice,
  ErpRentalContract,
  PipelineStage,
  ServiceTicket,
  TimelineEvent,
} from '../../db/types';
import AssociationSidePanel from './AssociationSidePanel';
import AssociatedRecordsListPanel, { type AssociatedListItem } from './AssociatedRecordsListPanel';
import {
  LogActivityWindow,
  MeetingSchedulerModal,
  MoreActivitiesMenu,
  NoteWindow,
  TaskWindow,
  type AssocCandidate,
  type TaskPayload,
  type TimelinePayload,
} from './ActivityWindows';
import { agendaFromSources, type ActivityAssoc, type AgendaItem, type MoreOptionId } from '../lib/activity-composer';
import RecordActivityFeed, { requestTaskToggle } from './record-page/RecordActivityFeed';
import { toActivityItems, type ActivityItem, type EmailLike, type TaskLike } from '../lib/contact-record';
import { DELETE_EMAIL_CONFIRM, draftFromEmailActivity, type EmailDraft } from '../lib/email-activity';
import { mailboxApi } from './email/mailbox-client';
import { buildDealAssociationPatch, readAssocIds, type AssociationKind } from '../lib/association-panel';
import {
  buildPipelineChangePatch,
  pipelineNameOf,
  stagesForPipeline,
  type PipelineRef,
} from '../lib/deal-record-actions';
import { formatBRL, formatDateTimeBR } from './ui-helpers';
import { buildInternalProposalUrl } from '../lib/proposal-share';
import { copySignedProposalLink } from '../lib/proposal-link-client';
import { CrmEmailComposerModal } from './email/CrmRecordEmailSection';
import type { EnrichedDeal } from './DealsKanbanTab';
import DealInlineProperty from './DealInlineProperty';
import { findProperty, propertyDisplay, propertyRawValue, selectOptions, useCrmProperties } from '../lib/crm-properties-client';
import { resolveOptionValue } from '../../modules/properties/property-definitions';
import { canEditDealAsOwner, DEAL_NOT_OWNER_HINT, DEAL_NOT_OWNER_MESSAGE, type DealEditActor } from '../lib/deal-owner-edit';
import {
  buildDealFieldPatch,
  distinctLastContactAt,
  shouldShowLostReason,
  shouldShowWonReason,
  toDateInputValue,
  buildDealProposalFieldPatch,
  type DealFieldKey,
  type DealOwnerOption,
} from '../lib/deal-sidebar-edit';

function dash(v: unknown): string {
  if (v === null || v === undefined || v === '') return '--';
  if (typeof v === 'boolean') return v ? 'Verdadeiro' : 'Falso';
  return String(v);
}

/** Datas no padrão HubSpot local: 08/09/2026 16:18 */
function formatPropDateTime(iso: string | null | undefined): string {
  if (!iso) return '--';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '--';
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const yyyy = d.getFullYear();
    const hh = String(d.getHours()).padStart(2, '0');
    const mi = String(d.getMinutes()).padStart(2, '0');
    return `${dd}/${mm}/${yyyy} ${hh}:${mi}`;
  } catch {
    return '--';
  }
}

function formatDateBR(iso: string | null | undefined): string {
  return formatPropDateTime(iso) === '--' ? '--' : formatPropDateTime(iso).slice(0, 10);
}

function propVal(deal: EnrichedDeal, key: string): unknown {
  const cp = deal.customProperties || {};
  return cp[key];
}

function firstProp(deal: EnrichedDeal, keys: string[]): unknown {
  const cp = deal.customProperties || {};
  for (const k of keys) {
    if (cp[k] !== undefined && cp[k] !== null && cp[k] !== '') return cp[k];
  }
  return undefined;
}

function humanizePropKey(key: string): string {
  const known: Record<string, string> = {
    proposalNumber: 'Número da Proposta',
    proposalCode: 'Número da Proposta',
    numero_da_proposta: 'Número da Proposta',
    link_da_proposta: 'Link da Proposta',
    proposalLink: 'Link da Proposta',
    description: 'Descrição do negócio',
    descricao_do_negocio: 'Descrição do negócio',
    deal_description: 'Descrição do negócio',
    solutionTag: 'Solução',
    solucao: 'Solução',
    acquisitionChannel: 'Canal de Aquisição',
    canal_de_aquisicao: 'Canal de Aquisição',
    canal_aquisicao: 'Canal de Aquisição',
    seats: 'Assentos ou ramais',
    contractMonths: 'Meses de contrato',
    contractNumber: 'Número do contrato',
    currentContract: 'Contrato atual',
    legalReviewPending: 'Revisão jurídica pendente',
    paymentTerms: 'Condição de pagamento',
    pocApproved: 'POC aprovada',
    proposalVersion: 'Versão da proposta',
    supplierName: 'Fornecedor',
    ocCode: 'Código OC',
    cfopRemessa: 'CFOP remessa',
    seta_deal_modality: 'Modalidade comercial',
    hs_mrr_brl: 'Valor mensal',
  };
  if (known[key]) return known[key];
  return key
    .replace(/^hs_/, '')
    .replace(/_/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function isInternalCustomKey(key: string): boolean {
  const k = key.toLowerCase();
  if (k === 'hs_object_id' || k === 'objectid' || k === 'portalid') return true;
  if (/^hs_.*(_timestamp|_id|_ids)$/.test(k)) return true;
  if (k.endsWith('_timestamp') || k.endsWith('timestamp')) return true;
  if (k === 'id' || k === 'dealid' || k === 'hubspot_owner_id') return true;
  if (k.startsWith('hs_analytics_') || k.startsWith('hs_date_entered') || k.startsWith('hs_time_in')) return true;
  if (k.startsWith('hs_v2_') || k === 'hs_all_assigned_business_unit_ids') return true;
  return false;
}

const CANONICAL_CUSTOM_KEYS = new Set([
  'proposalNumber',
  'proposalCode',
  'numero_da_proposta',
  'numero_proposta',
  'link_da_proposta',
  'proposalLink',
  'link_proposta',
  'description',
  'descricao_do_negocio',
  'deal_description',
  'descricao',
  'solutionTag',
  'solucao',
  'solução',
  'acquisitionChannel',
  'canal_de_aquisicao',
  'canal_aquisicao',
  'deal_lost_reason',
  'deal_won_reason',
  'last_meeting_scheduled',
  'data_da_ultima_reuniao_agendada',
  'hs_last_meeting_date',
  'notes_last_contacted',
  'ultimo_contato',
  'hs_mrr_brl',
  'amount',
  'dealname',
  'closedate',
  'dealstage',
  'pipeline',
  'hs_is_closed',
  'hubspot_owner_id',
  'seta_deal_modality',
]);

type AboutRow = {
  label: string;
  value: string;
  href?: string | null;
  tags?: string[];
  key: string;
};

function formatCustomValue(v: unknown): string {
  if (v === null || v === undefined || v === '') return '--';
  if (typeof v === 'boolean') return v ? 'Verdadeiro' : 'Falso';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '--';
  if (typeof v === 'string') {
    // ISO date-ish
    if (/^\d{4}-\d{2}-\d{2}T/.test(v) || /^\d{4}-\d{2}-\d{2}$/.test(v)) {
      const f = formatPropDateTime(v);
      return f;
    }
    return v;
  }
  if (Array.isArray(v)) return v.map((x) => dash(x)).join(', ') || '--';
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

export interface DealRecordDrawerProps {
  deal: EnrichedDeal;
  stages: PipelineStage[];
  pipelineName?: string;
  contacts: Contact[];
  companies: Company[];
  /** Outros negócios (mesmo store) — filtrados por empresa no drawer. */
  deals?: EnrichedDeal[];
  timeline: TimelineEvent[];
  proposals: ErpCommercialProposal[];
  contracts: ErpRentalContract[];
  tickets?: ServiceTicket[];
  invoices?: ErpFiscalInvoice[];
  financialEntries?: ErpFinancialEntry[];
  canViewChamados?: boolean;
  canViewFinance?: boolean;
  loadingDetail: boolean;
  generatingProposal: boolean;
  onClose: () => void;
  onChangeDeal: (next: EnrichedDeal) => void;
  /** Devolve false quando a etapa não foi gravada (ex.: 403 DEAL_NOT_OWNER); a ficha mantém a etapa anterior. */
  onStageChange: (dealId: string, stageId: string) => Promise<boolean | void>;
  onUpdateDeal?: (dealId: string, patch: Record<string, unknown>, options?: { silent?: boolean }) => Promise<void>;
  onDelete?: () => Promise<void>;
  canEditDeal?: boolean;
  /** Ator da sessão real: trava por proprietário (só o dono, admin, escopo TODOS ou diretoria editam). */
  dealEditActor?: DealEditActor | null;
  canDeleteDeal?: boolean;
  canSendEmail?: boolean;
  ownerOptions?: DealOwnerOption[];
  onGenerateProposal: () => void;
  onOpenProposalEmail?: (proposal: ErpCommercialProposal) => void;
  onAddNote: (title: string, body: string, type: 'NOTE' | 'CALL' | 'MEETING' | 'EMAIL' | 'TASK') => Promise<void>;
  onShowToast?: (msg: string) => void;
  onNavigateToErp?: () => void;
  /** Funis completos, para o seletor de pipeline e o filtro de etapas. */
  pipelines?: PipelineRef[];
  onSelectPipeline?: (pipelineId: string) => void;
  onCreateRelatedDeal?: (payload: {
    title: string;
    companyId: string | null;
    contactId: string | null;
    pipelineId: string;
    stageId: string;
  }) => Promise<void>;
  onRefreshAll?: () => Promise<void>;
  /** Grava uma atividade completa (POST /api/timeline com metadata/contato/empresa). */
  onCreateActivity?: (payload: TimelinePayload) => Promise<void>;
  /** Usuario logado: "Atribuído a", host da reuniao, proprietario no Criar novo. */
  currentUserName?: string | null;
  /** RBAC do item (crm.contacts / crm.companies edit): libera "Criar novo" no painel. */
  canCreateContact?: boolean;
  canCreateCompany?: boolean;
  /** Abrir a ficha existente (módulo Contatos/Empresas/Negócios). */
  onOpenContact?: (id: string) => void;
  onOpenCompany?: (id: string) => void;
  onOpenDeal?: (id: string) => void;
  canViewContacts?: boolean;
  canViewCompanies?: boolean;
  canViewDeals?: boolean;
}

export default function DealRecordDrawer({
  deal,
  stages,
  pipelineName,
  contacts,
  companies,
  deals = [],
  timeline,
  proposals,
  contracts,
  tickets = [],
  invoices = [],
  financialEntries = [],
  canViewChamados = false,
  canViewFinance = false,
  loadingDetail,
  generatingProposal,
  onClose,
  onChangeDeal,
  onStageChange,
  onUpdateDeal,
  onDelete,
  canEditDeal = false,
  dealEditActor = null,
  canDeleteDeal = false,
  canSendEmail = false,
  ownerOptions = [],
  onGenerateProposal,
  onOpenProposalEmail,
  onAddNote,
  onShowToast,
  onNavigateToErp,
  pipelines = [],
  onSelectPipeline,
  onCreateRelatedDeal,
  onRefreshAll,
  onCreateActivity,
  currentUserName = null,
  canCreateContact = false,
  canCreateCompany = false,
  onOpenContact,
  onOpenCompany,
  onOpenDeal,
  canViewContacts = false,
  canViewCompanies = false,
  canViewDeals = false,
}: DealRecordDrawerProps) {
  const dealPropDefs = useCrmProperties('DEAL');
  const [centerTab, setCenterTab] = useState<'OVERVIEW' | 'ACTIVITIES' | 'FLOW' | 'CHAT'>('ACTIVITIES');
  // Tarefas do negócio: viram cards com o círculo de concluir na linha do tempo.
  const [dealTasks, setDealTasks] = useState<TaskLike[]>([]);
  const [aboutOpen, setAboutOpen] = useState(true);
  const [collapsedCards, setCollapsedCards] = useState<Record<string, boolean>>({});
  const [emailOpen, setEmailOpen] = useState(false);
  const [emailTarget, setEmailTarget] = useState<Contact | null>(null);
  const [emailDraft, setEmailDraft] = useState<EmailDraft | null>(null);
  // E-mails da caixa (enviados pelo compositor e sincronizados do Outlook) ligados a este negócio.
  const [dealEmails, setDealEmails] = useState<EmailLike[]>([]);
  const [showAllAbout, setShowAllAbout] = useState(false);
  const [viewAllKind, setViewAllKind] = useState<
    'contacts' | 'companies' | 'tickets' | 'deals' | 'proposals' | 'contracts' | 'payments' | null
  >(null);
  const [actionsOpen, setActionsOpen] = useState(false);
  const actionsRef = useRef<HTMLDivElement | null>(null);
  const [assocPicker, setAssocPicker] = useState<'contacts' | 'companies' | 'tickets' | 'deals' | null>(null);
  // Janela de atividade (uma por vez) + painel de associacao.
  const [activityWin, setActivityWin] = useState<{ kind: 'NOTE' | 'TASK' | 'LOG' | 'MEETING'; option?: MoreOptionId; seq: number } | null>(null);
  const [activityMin, setActivityMin] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [activityAssocPick, setActivityAssocPick] = useState<{ kind: 'contacts' | 'companies'; apply: (id: string) => void } | null>(null);
  const [agenda, setAgenda] = useState<AgendaItem[]>([]);

  const [followup, setFollowup] = useState<FollowupStatusView | null>(null);
  const [followupBusy, setFollowupBusy] = useState(false);
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch(`/api/deals/${deal.id}/proposal-followup`);
        if (!res.ok) return;
        const json = await res.json();
        if (!cancelled) setFollowup(json.data || null);
      } catch {
        if (!cancelled) setFollowup(null);
      }
    };
    void load();
    return () => { cancelled = true; };
  }, [deal.id, deal.stageId, deal.status]);
  const [followupSentAt, setFollowupSentAt] = useState('');
  const runFollowupAction = async (action: 'pause' | 'resume' | 'start') => {
    setFollowupBusy(true);
    try {
      const res = await fetch(`/api/deals/${deal.id}/proposal-followup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(action === 'start' ? { action, sentAt: followupSentAt || undefined } : { action }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok) {
        setFollowup(json.data || null);
        if (action === 'start') onShowToast?.('Sequência de follow-up iniciada.');
      }
      else onShowToast?.(json.error || 'Não foi possível atualizar a sequência.');
    } finally {
      setFollowupBusy(false);
    }
  };



  useEffect(() => {
    if (!actionsOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (actionsRef.current && !actionsRef.current.contains(e.target as Node)) {
        setActionsOpen(false);
      }
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [actionsOpen]);

  // Trava por proprietário (CISO 14/12): quem não é dono (nem admin/TODOS/diretoria) vê tudo, mas não edita.
  const ownerLocked = !canEditDealAsOwner(deal, dealEditActor);
  const canEdit = Boolean(canEditDeal);
  // Campos, etapa, pipeline, associações e exclusão do negócio: perfil E regra de dono.
  const canEditRecord = canEdit && !ownerLocked;
  const stageOptions = (() => {
    const fromPipe = stagesForPipeline(pipelines, deal.pipelineId);
    return fromPipe.length ? fromPipe : stages;
  })();
  const stageName = stageOptions.find((s) => s.id === deal.stageId)?.name || deal.stageName || '--';
  const currentStage = stageOptions.find((s) => s.id === deal.stageId);
  const resolvedPipelineName = pipelineNameOf(pipelines, deal.pipelineId, pipelineName);
  const canDelete = Boolean(canDeleteDeal && onDelete) && !ownerLocked;
  const monthly = deal.mrr ?? null;
  const total = deal.value ?? null;

  const loadDealTasks = React.useCallback(async () => {
    try {
      const res = await fetch(`/api/tasks?dealId=${encodeURIComponent(deal.id)}`, { cache: 'no-store' });
      const json = res.ok ? await res.json() : { data: [] };
      setDealTasks(Array.isArray(json.data) ? json.data.filter((t: { dealId?: string | null }) => t.dealId === deal.id) : []);
    } catch {
      setDealTasks([]);
    }
  }, [deal.id]);
  const loadDealEmails = React.useCallback(async () => {
    const r = await mailboxApi<EmailLike[]>(`/timeline?dealId=${encodeURIComponent(deal.id)}`);
    setDealEmails(r.ok && Array.isArray(r.data) ? r.data : []);
  }, [deal.id]);
  // Tarefas e e-mails do negócio: carregam na abertura (junto com o detalhe, não depois dele).
  useEffect(() => {
    void loadDealTasks();
    void loadDealEmails();
  }, [loadDealTasks, loadDealEmails]);
  // Recarrega também quando a linha do tempo muda (nova atividade/tarefa registrada pelo pai).
  // Perf 18/12: a chegada do detalhe na abertura (fim de "Carregando atividades...") não conta
  // como mudança; antes ela pedia tarefas e e-mails uma segunda vez, disputando o servidor.
  const timelineSeenRef = useRef<{ timeline: unknown; loading: boolean }>({ timeline, loading: loadingDetail });
  useEffect(() => {
    const prev = timelineSeenRef.current;
    timelineSeenRef.current = { timeline, loading: loadingDetail };
    if (prev.timeline === timeline || prev.loading || loadingDetail) return;
    void loadDealTasks();
    void loadDealEmails();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeline, loadingDetail]);

  const activityItems = useMemo(() => toActivityItems({ timeline, tasks: dealTasks, emails: dealEmails }), [timeline, dealTasks, dealEmails]);

  const emailActions = {
    onReply: canSendEmail
      ? (it: ActivityItem) => {
          setEmailTarget(null);
          setEmailDraft(draftFromEmailActivity(it, 'reply'));
          setEmailOpen(true);
        }
      : undefined,
    onForward: canSendEmail
      ? (it: ActivityItem) => {
          setEmailTarget(null);
          setEmailDraft(draftFromEmailActivity(it, 'forward'));
          setEmailOpen(true);
        }
      : undefined,
    onDelete: async (it: ActivityItem) => {
      const id = it.email?.messageId;
      if (!id || !window.confirm(DELETE_EMAIL_CONFIRM)) return;
      const r = await mailboxApi(`/messages/${encodeURIComponent(id)}`, { method: 'DELETE' });
      onShowToast?.(r.ok ? 'E-mail excluído da linha do tempo.' : r.error || 'Não foi possível excluir o e-mail.');
      if (r.ok) await loadDealEmails();
    },
  };

  const toggleTask = async (taskId: string, done: boolean) => {
    const r = await requestTaskToggle(fetch, taskId, done);
    if (!r.ok) {
      onShowToast?.(r.error);
      throw new Error(r.error);
    }
    onShowToast?.(done ? 'Tarefa concluída.' : 'Tarefa reaberta.');
    await loadDealTasks();
  };

  // Número/Link da Proposta são editáveis; quando vazios, mostram o valor da proposta do ERP vinculada a ESTE negócio
  // (`proposals` também traz propostas da mesma empresa: nunca tratar a primeira da lista como se fosse do negócio).
  const linkedProposal = resolveDealLinkedProposal(deal, proposals);
  const proposalLinkRaw =
    firstProp(deal, ['link_da_proposta', 'proposalLink', 'link_proposta']) ||
    (linkedProposal ? buildInternalProposalUrl(linkedProposal) : null);
  const proposalLink = proposalLinkRaw ? String(proposalLinkRaw) : null;

  const lastMeetingFromTimeline = timeline
    .filter((e) => e.type === 'MEETING')
    .map((e) => e.createdAt)
    .sort((a, b) => +new Date(b) - +new Date(a))[0];
  const lastMeeting =
    firstProp(deal, ['last_meeting_scheduled', 'data_da_ultima_reuniao_agendada', 'hs_last_meeting_date']) ||
    lastMeetingFromTimeline ||
    null;

  const lastContact = distinctLastContactAt(deal);

  const description =
    firstProp(deal, ['description', 'descricao_do_negocio', 'deal_description', 'descricao']) || null;

  const aboutRowsAll: AboutRow[] = [
    {
      key: 'proposal_number',
      label: 'Número da Proposta',
      value: dash(
        firstProp(deal, ['proposalNumber', 'proposalCode', 'numero_da_proposta', 'numero_proposta']) ||
          linkedProposal?.code
      ),
    },
    {
      key: 'proposal_link',
      label: 'Link da Proposta',
      value: proposalLink || '--',
      href: safeDealProposalHref(proposalLink),
    },
  ];

  const customExtra: AboutRow[] = Object.entries(deal.customProperties || {})
    .filter(([k]) => !isInternalCustomKey(k) && !CANONICAL_CUSTOM_KEYS.has(k))
    .sort(([a], [b]) => a.localeCompare(b, 'pt-BR'))
    .map(([k, v]) => ({
      key: `cp:${k}`,
      label: humanizePropKey(k),
      value: formatCustomValue(v),
      // CISO 14/12: grafias alternativas de número/link (ex.: 'ProposalLink') caem aqui; mesma sanitização do Link da Proposta.
      href: typeof v === 'string' && /^https?:\/\//i.test(v) ? safeDealProposalHref(v) ?? undefined : undefined,
    }));

  const ABOUT_PREVIEW_LIMIT = 30;
  const aboutExtras = showAllAbout || customExtra.length <= ABOUT_PREVIEW_LIMIT
    ? customExtra
    : customExtra.slice(0, ABOUT_PREVIEW_LIMIT);
  const aboutHasMore = customExtra.length > ABOUT_PREVIEW_LIMIT && !showAllAbout;

  // Paridade HubSpot (16/12): Solução, Canal e motivos são listas com o valor interno do HubSpot.
  const solucaoDef = findProperty(dealPropDefs, 'solucao');
  const canalDef = findProperty(dealPropDefs, 'canal_de_aquisicao');
  const lostDef = findProperty(dealPropDefs, 'deal_lost_reason');
  const wonDef = findProperty(dealPropDefs, 'deal_won_reason');
  const solucaoRaw = propertyRawValue(solucaoDef, 'solucao', deal.customProperties) ?? firstProp(deal, ['solutionTag', 'solucao', 'solução']);
  const canalRaw = propertyRawValue(canalDef, 'canal_de_aquisicao', deal.customProperties) ?? firstProp(deal, ['acquisitionChannel', 'canal_de_aquisicao', 'canal_aquisicao']);
  const lostOptRaw = propertyRawValue(lostDef, 'deal_lost_reason', deal.customProperties);
  const wonOptRaw = propertyRawValue(wonDef, 'deal_won_reason', deal.customProperties);
  const enumEditValue = (def: typeof solucaoDef, raw: unknown) => {
    if (raw === undefined || raw === null || raw === '') return '';
    const s = String(raw).split(';')[0];
    return (def && resolveOptionValue(def, s)) || '';
  };
  const solutionValue = dash(propertyDisplay(solucaoDef, solucaoRaw) || undefined);
  const solutionEditTags: string[] = [];
  const solutionOnlyRaw = firstProp(deal, ['solutionTag', 'solucao', 'solução']);
  if (Array.isArray(solutionOnlyRaw)) {
    for (const s of solutionOnlyRaw) if (s) solutionEditTags.push(String(s));
  } else if (typeof solutionOnlyRaw === 'string' && solutionOnlyRaw.trim()) {
    solutionEditTags.push(...solutionOnlyRaw.split(/[,;|]/).map((s) => s.trim()).filter(Boolean));
  }

  const saveDealField = async (field: DealFieldKey, raw: string) => {
    if (!canEditRecord || !onUpdateDeal) return;
    const patch = buildDealFieldPatch(field, raw, deal, { ownerOptions });
    await onUpdateDeal(deal.id, patch, { silent: true });
    onChangeDeal({
      ...deal,
      ...patch,
      customProperties: patch.customProperties
        ? (patch.customProperties as EnrichedDeal['customProperties'])
        : deal.customProperties,
      nextBestAction:
        patch.nextBestAction !== undefined
          ? (patch.nextBestAction as EnrichedDeal['nextBestAction'])
          : deal.nextBestAction,
    });
  };

  const saveProposalField = async (kind: 'number' | 'link', raw: string) => {
    if (!canEditRecord || !onUpdateDeal) return;
    const patch = buildDealProposalFieldPatch(kind, raw, deal);
    await onUpdateDeal(deal.id, patch, { silent: true });
    onChangeDeal({
      ...deal,
      customProperties: patch.customProperties as EnrichedDeal['customProperties'],
    });
  };

  const saveStage = async (stageId: string) => {
    if (!canEditRecord || stageId === deal.stageId) return;
    const st = stageOptions.find((s) => s.id === stageId);
    if (!st) return;
    const moved = await onStageChange(deal.id, st.id);
    if (moved === false) {
      // Recusado pelo servidor: não aplica a etapa nova; o seletor inline mostra o texto de dono e volta à etapa anterior.
      throw new Error(DEAL_NOT_OWNER_MESSAGE);
    }
    onChangeDeal({
      ...deal,
      stageId: st.id,
      stageName: st.name,
      probability: st.defaultProbability,
      status: st.isWon ? 'WON' : st.isClosed ? 'LOST' : 'OPEN',
    });
  };

  const savePipeline = async (pipelineId: string) => {
    if (!canEditRecord || !onUpdateDeal) return;
    const patch = buildPipelineChangePatch(pipelines, deal, pipelineId);
    if (!patch) return;
    const st = stagesForPipeline(pipelines, patch.pipelineId).find((s) => s.id === patch.stageId);
    await onUpdateDeal(deal.id, patch);
    onChangeDeal({
      ...deal,
      pipelineId: patch.pipelineId,
      stageId: patch.stageId,
      stageName: st?.name || deal.stageName,
      probability: st?.defaultProbability ?? deal.probability,
      status: st?.isWon ? 'WON' : st?.isClosed ? 'LOST' : 'OPEN',
    });
    onSelectPipeline?.(patch.pipelineId);
  };

  const openAssocPicker = (kind: 'contacts' | 'companies' | 'tickets' | 'deals') => {
    setAssocPicker(kind);
  };

  /** Salvar do painel: grava as associacoes novas no negocio (PATCH /api/deals/:id existente). */
  const saveDealAssociations = async (kind: AssociationKind, ids: string[]) => {
    if (!ids.length) return;
    if (!canEditRecord || !onUpdateDeal) throw new Error('Seu perfil não pode editar este negócio.');
    const patch = buildDealAssociationPatch(deal, kind, ids);
    await onUpdateDeal(deal.id, patch, { silent: true });
    const nextContactId = (patch.contactId as string | undefined) || deal.contactId;
    const nextCompanyId = (patch.companyId as string | undefined) || deal.companyId;
    onChangeDeal({
      ...deal,
      contactId: nextContactId,
      companyId: nextCompanyId,
      contact: patch.contactId ? contacts.find((c) => c.id === patch.contactId) || deal.contact : deal.contact,
      company: patch.companyId ? companies.find((c) => c.id === patch.companyId) || deal.company : deal.company,
      customProperties: patch.customProperties as EnrichedDeal['customProperties'],
    });
    const word = kind === 'contacts' ? 'Contato' : kind === 'companies' ? 'Empresa' : kind === 'tickets' ? 'Desk Service' : 'Negócio';
    onShowToast?.(ids.length > 1 ? `${ids.length} registros associados ao negócio.` : `${word} associado(a) ao negócio.`);
    if (onRefreshAll) await onRefreshAll();
  };

  const openActivity = (kind: 'NOTE' | 'TASK' | 'LOG' | 'MEETING', option?: MoreOptionId) => {
    setMoreMenuOpen(false);
    setActivityMin(false);
    setActivityWin({ kind, option, seq: Date.now() });
    setCenterTab('ACTIVITIES');
  };

  const createTimelineActivity = async (payload: TimelinePayload) => {
    if (onCreateActivity) await onCreateActivity(payload);
    else await onAddNote(payload.title, payload.body, payload.type);
  };

  const createTask = async (payload: TaskPayload) => {
    const res = await fetch('/api/tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const json = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) {
      const msg = json.error || 'Não foi possível criar a tarefa.';
      onShowToast?.(msg);
      throw new Error(msg);
    }
    onShowToast?.('Tarefa criada.');
    await loadDealTasks();
  };

  // Agenda da semana (reunioes registradas + tarefas do usuario) para a Programacao.
  useEffect(() => {
    if (activityWin?.kind !== 'MEETING') return;
    let cancelled = false;
    (async () => {
      try {
        const [ev, tk] = await Promise.all([
          fetch('/api/timeline?type=MEETING', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : { data: [] })),
          fetch('/api/tasks', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : { data: [] })),
        ]);
        if (!cancelled) setAgenda(agendaFromSources(ev.data || [], tk.data || [], currentUserName));
      } catch {
        if (!cancelled) setAgenda([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activityWin?.kind, activityWin?.seq, currentUserName]);

  const associatedContacts = useMemo(
    () =>
      collectAssociatedContacts({
        dealContact: deal.contact,
        dealContactId: deal.contactId,
        dealCompanyId: deal.companyId,
        extraIds: [
          ...readAssocIds(deal.customProperties, 'contacts'),
          ...(Array.isArray(deal.contactIds) ? deal.contactIds : []),
        ],
        contacts,
      }),
    [contacts, deal.contact, deal.contactId, deal.contactIds, deal.companyId, deal.customProperties]
  );

  const associatedCompanies = useMemo(
    () =>
      collectAssociatedCompanies({
        dealCompany: deal.company,
        dealCompanyId: deal.companyId,
        extraIds: readAssocIds(deal.customProperties, 'companies'),
        companies,
      }),
    [companies, deal.company, deal.companyId, deal.customProperties]
  );

  const associatedTickets = useMemo(() => {
    if (!canViewChamados) return [] as ServiceTicket[];
    const extraTicketIds = new Set(readAssocIds(deal.customProperties, 'tickets'));
    return tickets.filter(
      (t) =>
        t.dealId === deal.id ||
        extraTicketIds.has(t.id) ||
        (deal.companyId && t.companyId === deal.companyId) ||
        (deal.contactId && t.contactId === deal.contactId)
    );
  }, [tickets, canViewChamados, deal.id, deal.companyId, deal.contactId, deal.customProperties]);

  const relatedDeals = useMemo(() => {
    const extraDealIds = new Set(readAssocIds(deal.customProperties, 'deals'));
    return deals.filter(
      (d) => d.id !== deal.id && ((deal.companyId && d.companyId === deal.companyId) || extraDealIds.has(d.id))
    );
  }, [deals, deal.companyId, deal.id, deal.customProperties]);

  const companyCnpjDigits = String(deal.company?.cnpj || '').replace(/\D+/g, '');
  const companyNameNorm = String(deal.company?.name || '').trim().toLowerCase();

  const associatedFinance = useMemo(() => {
    if (!canViewFinance) return { invoices: [] as ErpFiscalInvoice[], entries: [] as ErpFinancialEntry[] };
    const inv = invoices.filter(
      (i) =>
        i.dealId === deal.id ||
        (deal.companyId && i.companyId === deal.companyId) ||
        (companyCnpjDigits && String(i.companyCnpj || '').replace(/\D+/g, '') === companyCnpjDigits)
    );
    const ent = financialEntries.filter((e) => {
      if (e.type !== 'RECEBER' && e.type !== 'PAGAR') return false;
      const n = String(e.companyName || '').trim().toLowerCase();
      return Boolean(companyNameNorm && n && (n === companyNameNorm || n.includes(companyNameNorm) || companyNameNorm.includes(n)));
    });
    return { invoices: inv, entries: ent };
  }, [canViewFinance, invoices, financialEntries, deal.id, deal.companyId, companyCnpjDigits, companyNameNorm]);

  const toggleCard = (id: string) =>
    setCollapsedCards((prev) => ({ ...prev, [id]: !prev[id] }));

  const openComposer = (contact?: Contact | null) => {
    if (!canSendEmail) return;
    setEmailDraft(null);
    setEmailTarget(contact || null);
    setEmailOpen(true);
    setCenterTab('ACTIVITIES');
  };

  const actionButtons: Array<{
    id: string;
    label: string;
    icon: React.ReactNode;
    onClick: () => void;
    disabled?: boolean;
    title?: string;
  }> = [
    {
      id: 'note',
      label: 'Observação',
      icon: <StickyNote className="w-4 h-4" />,
      onClick: () => openActivity('NOTE'),
    },
    {
      id: 'email',
      label: 'E-mail',
      icon: <Mail className="w-4 h-4" />,
      disabled: !canSendEmail,
      title: canSendEmail ? 'Escrever e-mail' : 'Seu perfil não tem permissão para enviar e-mail do CRM.',
      onClick: () => {
        openComposer(deal.contact || associatedContacts.find((c) => contactEmailForRead(c.email)) || null);
      },
    },
    {
      id: 'call',
      label: 'Chamada',
      icon: <Phone className="w-4 h-4" />,
      onClick: () => openActivity('LOG', 'CALL'),
    },
    {
      id: 'task',
      label: 'Tarefa',
      icon: <ListTodo className="w-4 h-4" />,
      onClick: () => openActivity('TASK'),
    },
    {
      id: 'meeting',
      label: 'Reunião',
      icon: <CalendarDays className="w-4 h-4" />,
      onClick: () => openActivity('MEETING'),
    },
    {
      id: 'more',
      label: 'Mais',
      icon: <MoreHorizontal className="w-4 h-4" />,
      onClick: () => setMoreMenuOpen((v) => !v),
    },
  ];

  const viewAllPanel = useMemo(() => {
    if (!viewAllKind) return null;
    const meta: Record<
      NonNullable<typeof viewAllKind>,
      { title: string; placeholder: string; countLabel: (n: number) => string }
    > = {
      contacts: {
        title: 'Contatos associados',
        placeholder: 'Buscar contato',
        countLabel: (n) => `${n} ${n === 1 ? 'contato associado' : 'contatos associados'}`,
      },
      companies: {
        title: 'Empresas associadas',
        placeholder: 'Buscar empresa',
        countLabel: (n) => `${n} ${n === 1 ? 'empresa associada' : 'empresas associadas'}`,
      },
      tickets: {
        title: 'Chamados do Desk Service associados',
        placeholder: 'Buscar ticket',
        countLabel: (n) => `${n} ${n === 1 ? 'ticket associado' : 'tickets associados'}`,
      },
      deals: {
        title: 'Negócios associados',
        placeholder: 'Buscar negócio',
        countLabel: (n) => `${n} ${n === 1 ? 'negócio associado' : 'negócios associados'}`,
      },
      proposals: {
        title: 'Propostas associadas',
        placeholder: 'Buscar proposta',
        countLabel: (n) => `${n} ${n === 1 ? 'proposta associada' : 'propostas associadas'}`,
      },
      contracts: {
        title: 'Contratos associados',
        placeholder: 'Buscar contrato',
        countLabel: (n) => `${n} ${n === 1 ? 'contrato associado' : 'contratos associados'}`,
      },
      payments: {
        title: 'Pagamentos associados',
        placeholder: 'Buscar pagamento',
        countLabel: (n) => `${n} ${n === 1 ? 'pagamento associado' : 'pagamentos associados'}`,
      },
    };
    const m = meta[viewAllKind];
    let items: AssociatedListItem[] = [];
    if (viewAllKind === 'contacts') {
      items = associatedContacts.map((c) => {
        const name = `${c.firstName || ''} ${c.lastName || ''}`.trim() || contactEmailForRead(c.email) || c.id;
        return {
          id: c.id,
          searchText: [name, contactEmailForRead(c.email), c.jobTitle, c.phone, c.normalizedPhone].filter(Boolean).join(' '),
          content: (
            <AssocRecordCard
              kind="contact"
              contact={c}
              canOpen={canViewContacts}
              onOpen={onOpenContact}
              canSendEmail={canSendEmail}
              onEmail={(email, ct) => openComposer(ct as Contact)}
              onCopied={(msg) => onShowToast?.(msg)}
            />
          ),
        };
      });
    } else if (viewAllKind === 'companies') {
      items = associatedCompanies.map((co, idx) => {
        return {
          id: co.id,
          searchText: [co.name, co.domain].filter(Boolean).join(' '),
          content: (
            <AssocRecordCard
              kind="company"
              company={co}
              isPrimary={idx === 0 || co.id === deal.companyId}
              canOpen={canViewCompanies}
              onOpen={onOpenCompany}
              onCopied={(msg) => onShowToast?.(msg)}
            />
          ),
        };
      });
    } else if (viewAllKind === 'tickets') {
      items = associatedTickets.map((tk) => ({
        id: tk.id,
        searchText: [tk.key, tk.subject, tk.status, tk.priority, tk.assignee].join(' '),
        content: (
          <div className="text-xs space-y-0.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[10px] font-semibold text-slate-500">{tk.key}</span>
              <span className="text-[9px] font-semibold text-slate-500">{tk.status}</span>
            </div>
            <div className="font-semibold text-slate-900">{tk.subject}</div>
            <div className="text-[10px] text-slate-500 font-semibold">
              {tk.priority} · {tk.assignee}
            </div>
          </div>
        ),
      }));
    } else if (viewAllKind === 'deals') {
      items = relatedDeals.map((d) => ({
        id: d.id,
        searchText: [d.title, d.stageName, d.stageId].filter(Boolean).join(' '),
        content: (
          <AssocRecordCard
            kind="deal"
            deal={d}
            canOpen={canViewDeals}
            onOpen={onOpenDeal}
          />
        ),
      }));
    } else if (viewAllKind === 'proposals') {
      items = proposals.map((prop) => ({
        id: prop.id,
        searchText: [prop.code, prop.title, prop.status].join(' '),
        content: (
          <div className="text-xs space-y-1">
            <div className="flex items-center justify-between gap-1">
              <span className="font-mono text-[11px] font-semibold text-accent">{prop.code}</span>
              <span className="text-[9px] font-semibold text-slate-500">{prop.status}</span>
            </div>
            <div className="font-semibold text-slate-800">{prop.title}</div>
            <div className="text-[10px] text-slate-500 font-semibold flex justify-between gap-2">
              <span>Mensal: {formatBRL(prop.monthlyRecurringTotal)}</span>
              <span>Total: {formatBRL(prop.totalContractValue)}</span>
            </div>
            <div className="flex gap-1 pt-1">
              <a
                href={buildInternalProposalUrl(prop)}
                target="_blank"
                rel="noreferrer"
                className="flex-1 py-1 rounded bg-slate-100 text-[10px] font-semibold text-center inline-flex items-center justify-center gap-1"
              >
                <ExternalLink className="w-3 h-3" /> Abrir
              </a>
              <button
                type="button"
                onClick={async () => {
                  const r = await copySignedProposalLink(prop.id);
                  onShowToast?.(r.ok ? `Link da proposta ${prop.code} copiado.` : r.error);
                }}
                className="p-1 rounded border border-slate-200 cursor-pointer"
                title="Copiar link"
              >
                <Copy className="w-3 h-3" />
              </button>
            </div>
          </div>
        ),
      }));
    } else if (viewAllKind === 'contracts') {
      items = contracts.map((ctr) => ({
        id: ctr.id,
        searchText: [ctr.contractNumber, ctr.title, ctr.status].join(' '),
        content: (
          <div className="text-xs space-y-0.5">
            <div className="font-semibold text-slate-900">{ctr.contractNumber}</div>
            <div className="text-slate-500 font-semibold">{ctr.title}</div>
            <div className="text-[10px] text-slate-500">
              {formatBRL(ctr.monthlyValue)}/mês · {ctr.status}
            </div>
          </div>
        ),
      }));
    } else if (viewAllKind === 'payments') {
      items = [
        ...associatedFinance.invoices.map((inv) => ({
          id: inv.id,
          searchText: [inv.documentNumber, inv.status, inv.documentType].join(' '),
          content: (
            <div className="text-xs space-y-0.5">
              <div className="flex justify-between gap-2">
                <span className="font-semibold text-slate-900">{inv.documentNumber}</span>
                <span className="text-[9px] font-semibold text-slate-500">{inv.status}</span>
              </div>
              <div className="text-slate-500 font-semibold">{inv.documentType}</div>
              <div className="text-[10px] text-slate-500 font-semibold">
                {formatBRL(inv.netAmount)} · venc. {formatPropDateTime(inv.dueDate).slice(0, 10)}
              </div>
            </div>
          ),
        })),
        ...associatedFinance.entries.map((en) => ({
          id: en.id,
          searchText: [en.type, en.status, en.description].join(' '),
          content: (
            <div className="text-xs space-y-0.5">
              <div className="flex justify-between gap-2">
                <span className="font-semibold text-slate-900">{en.type === 'RECEBER' ? 'Receber' : 'Pagar'}</span>
                <span className="text-[9px] font-semibold text-slate-500">{en.status}</span>
              </div>
              <div className="text-slate-600 font-semibold">{en.description}</div>
              <div className="text-[10px] text-slate-500 font-semibold">
                {formatBRL(en.amount)} · venc. {formatPropDateTime(en.dueDate).slice(0, 10)}
              </div>
            </div>
          ),
        })),
      ];
    }
    return { ...m, countLabel: m.countLabel(items.length), items, testId: `deal-assoc-view-all-panel-${viewAllKind}` };
  }, [
    viewAllKind,
    associatedContacts,
    associatedCompanies,
    associatedTickets,
    relatedDeals,
    proposals,
    contracts,
    associatedFinance,
    deal.companyId,
    onShowToast,
    canViewContacts,
    onOpenContact,
    canSendEmail,
    canViewCompanies,
    onOpenCompany,
    canViewDeals,
    onOpenDeal,
  ]);


  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 flex justify-end">
      <div className="bg-slate-50 w-full max-w-[1440px] h-full shadow-2xl border-l border-slate-200 flex flex-col overflow-hidden">
        {/* Top bar */}
        <div className="px-4 py-2.5 bg-white border-b border-slate-200 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={onClose}
              className="inline-flex items-center gap-1 text-xs font-semibold text-slate-600 hover:text-accent cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" /> Negócios
            </button>
            <div className="relative" ref={actionsRef} data-testid="deal-actions-menu">
              <button
                type="button"
                onClick={() => setActionsOpen((v) => !v)}
                className="px-2.5 py-1 rounded-md border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                aria-haspopup="menu"
                aria-expanded={actionsOpen}
              >
                Ações
              </button>
              {actionsOpen && (
                <div
                  role="menu"
                  className="absolute left-0 top-full mt-1 z-20 min-w-[160px] rounded-md border border-slate-200 bg-white shadow-lg py-1"
                >
                  {canDelete ? (
                    <button
                      type="button"
                      role="menuitem"
                      data-testid="deal-action-delete"
                      onClick={() => {
                        setActionsOpen(false);
                        if (window.confirm('Excluir este negócio? Esta ação não pode ser desfeita.')) {
                          void onDelete?.();
                        }
                      }}
                      className="w-full px-3 py-1.5 text-left text-xs font-semibold text-rose-700 hover:bg-rose-50 cursor-pointer inline-flex items-center gap-1.5"
                    >
                      <Trash2 className="w-3.5 h-3.5" /> Excluir
                    </button>
                  ) : (
                    <div className="px-3 py-1.5 text-xs text-slate-400">Nenhuma ação disponível</div>
                  )}
                </div>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2">
            {onNavigateToErp && (
              <button
                type="button"
                onClick={onNavigateToErp}
                className="px-2.5 py-1 rounded-md border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Abrir ERP
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-md hover:bg-slate-100 text-slate-500 cursor-pointer"
              aria-label="Fechar"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-hidden grid grid-cols-1 lg:grid-cols-12">
          {/* LEFT */}
          <aside className="lg:col-span-3 border-r border-slate-200 bg-white overflow-y-auto p-4 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-full bg-slate-100 text-slate-600 flex items-center justify-center shrink-0 ring-1 ring-slate-200">
                <Handshake className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h2 className="text-base font-semibold text-slate-900 leading-snug break-words">
                  {deal.title || '--'}
                </h2>
                {typeof deal.customProperties?.sourceDealId === 'string' && (
                  <p className="mt-1 text-[11px] text-slate-500 break-words">
                    Card de Negócios Fechados. Negócio original: {String(deal.customProperties?.sourceDealTitle || deal.customProperties.sourceDealId)} ({String(deal.customProperties.sourceDealId)}). Valor, MRR e proposta ficam no negócio original; o histórico abaixo inclui o dele.
                  </p>
                )}
              </div>
            </div>

            {canEdit && ownerLocked && (
              <div
                role="note"
                data-testid="deal-not-owner-notice"
                title={DEAL_NOT_OWNER_HINT}
                className="rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-800"
              >
                {DEAL_NOT_OWNER_HINT}
              </div>
            )}

            <div className="space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500 font-semibold">Valor</span>
                <span className="font-semibold text-slate-900">
                  {total != null ? formatBRL(total) : '--'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500 font-semibold">Data de fechamento</span>
                <span className="font-semibold text-slate-900">{formatDateBR(deal.expectedCloseDate)}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500 font-semibold shrink-0">Pipeline</span>
                {canEditRecord && pipelines.length > 0 ? (
                  <select
                    data-testid="deal-pipeline-select"
                    value={deal.pipelineId}
                    title={dash(resolvedPipelineName)}
                    onChange={(e) => void savePipeline(e.target.value)}
                    className="min-w-0 max-w-[70%] truncate px-2 py-1 rounded-md border border-slate-200 bg-white text-slate-800 text-[11px]"
                  >
                    {pipelines.map((pipe) => (
                      <option key={pipe.id} value={pipe.id}>
                        {pipe.name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="min-w-0 font-semibold text-slate-900 truncate" title={dash(resolvedPipelineName)}>{dash(resolvedPipelineName)}</span>
                )}
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500 font-semibold shrink-0">Etapa do negócio</span>
                {canEditRecord ? (
                  <select
                    data-testid="deal-stage-select"
                    value={deal.stageId}
                    title={dash(stageName)}
                    onChange={(e) => {
                      // Falha já avisada (toast); o seletor é controlado por deal.stageId e volta à etapa anterior.
                      saveStage(e.target.value).catch(() => undefined);
                    }}
                    className="min-w-0 max-w-[60%] truncate px-2 py-1 rounded-md border border-slate-200 bg-white text-slate-800 text-[11px]"
                  >
                    {stageOptions.map((st) => (
                      <option key={st.id} value={st.id}>
                        {st.name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="min-w-0 font-semibold text-slate-900 truncate" title={dash(stageName)}>{dash(stageName)}</span>
                )}
              </div>
            </div>

            {followup && (followup.enrollment || followup.canPause || followup.canResume || followup.canStart || followup.statusLabel === 'Ativa') && (
              <section data-testid="proposal-followup-status" className="rounded-lg border border-slate-200 p-3 space-y-1.5">
                <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Sequência de follow-up</div>
                <div className="text-xs font-semibold text-slate-900">{followup.statusLabel}</div>
                {followup.sentLabel && <div className="text-[11px] text-slate-600">{followup.sentLabel}</div>}
                {followup.statusLabel === 'Ativa' && followup.nextSendLabel && (
                  <div className="text-[11px] text-slate-600">Próximo envio: {followup.nextSendLabel}</div>
                )}
                {followup.stopLabel && (
                  <div className="text-[11px] text-slate-600">Motivo: {followup.stopLabel}</div>
                )}
                {(followup.canPause || followup.canResume) && (
                  <button
                    type="button"
                    disabled={followupBusy}
                    onClick={() => runFollowupAction(followup.canPause ? 'pause' : 'resume')}
                    className="mt-1 px-2.5 py-1 rounded-md border border-slate-200 bg-white text-[11px] font-semibold text-slate-800 hover:border-accent cursor-pointer disabled:opacity-50"
                  >
                    {followupBusy ? 'Salvando...' : followup.canPause ? 'Pausar' : 'Retomar'}
                  </button>
                )}
                {followup.canStart && (
                  <div data-testid="proposal-followup-start" className="mt-1 space-y-1">
                    <div className="text-[11px] text-slate-600">Proposta enviada fora do STI-hub? Informe o dia do envio e inicie. O 1º e-mail sai agora, em horário comercial.</div>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="date"
                        aria-label="Dia do envio da proposta"
                        value={followupSentAt}
                        max={new Date().toISOString().slice(0, 10)}
                        onChange={(e) => setFollowupSentAt(e.target.value)}
                        className="px-2 py-1 rounded-md border border-slate-200 text-[11px] text-slate-800"
                      />
                      <button
                        type="button"
                        disabled={followupBusy}
                        onClick={() => runFollowupAction('start')}
                        className="px-2.5 py-1 rounded-md border border-slate-200 bg-white text-[11px] font-semibold text-slate-800 hover:border-accent cursor-pointer disabled:opacity-50"
                      >
                        {followupBusy ? 'Salvando...' : 'Iniciar cadência'}
                      </button>
                    </div>
                  </div>
                )}
              </section>
            )}

            <div className="relative flex items-start justify-between gap-1 pt-1">
              {moreMenuOpen ? (
                <MoreActivitiesMenu
                  onPick={(id) => openActivity('LOG', id)}
                  onClose={() => setMoreMenuOpen(false)}
                  extra={[{ id: 'proposal', label: 'Gerar proposta', onClick: () => { setMoreMenuOpen(false); onGenerateProposal(); } }]}
                />
              ) : null}
              {actionButtons.map((btn) => (
                <button
                  key={btn.id}
                  type="button"
                  onClick={btn.onClick}
                  disabled={btn.disabled}
                  title={btn.title}
                  className="flex flex-col items-center gap-1 flex-1 min-w-0 cursor-pointer group disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <span className="w-9 h-9 rounded-full border border-slate-200 bg-white text-slate-600 flex items-center justify-center group-hover:border-accent group-hover:text-accent">
                    {btn.icon}
                  </span>
                  <span className="text-[10px] font-semibold text-slate-600 text-center leading-tight truncate w-full">
                    {btn.label}
                  </span>
                </button>
              ))}
            </div>
            {(() => {
              if (!linkedProposal || !onOpenProposalEmail) return null;
              return (
                <button
                  type="button"
                  data-testid="deal-send-proposal-email"
                  disabled={!canSendEmail}
                  title={canSendEmail ? 'Enviar a proposta vinculada por e-mail' : 'Sem permissão para enviar e-mail do CRM.'}
                  onClick={() => onOpenProposalEmail(linkedProposal)}
                  className="w-full mt-2 px-3 py-2 rounded-md bg-accent hover:bg-accent-hover text-white text-xs font-semibold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Enviar proposta por e-mail
                </button>
              );
            })()}

            <div className="rounded-lg border border-slate-200 overflow-hidden">
              <button
                type="button"
                onClick={() => setAboutOpen((v) => !v)}
                className="w-full px-3 py-2.5 flex items-center justify-between bg-slate-50 hover:bg-slate-100 cursor-pointer"
              >
                <span className="text-xs font-semibold text-slate-800">Sobre esse Negócio</span>
                {aboutOpen ? <ChevronDown className="w-4 h-4 text-slate-500" /> : <ChevronRight className="w-4 h-4 text-slate-500" />}
              </button>
              {aboutOpen && (
                <div className="p-3 space-y-3" data-testid="deal-about-panel">
                  <DealInlineProperty
                    fieldKey="dealname"
                    label="Nome do negócio"
                    displayValue={dash(deal.title)}
                    editValue={deal.title || ''}
                    readOnly={!canEditRecord}
                    onSave={(raw) => saveDealField('title', raw)}
                  />
                  {aboutRowsAll.map((row) => {
                    // Número/Link da Proposta são editáveis (Marcéllo 14/12); o servidor valida
                    // (link só http/https) e o vínculo com a proposta continua protegido.
                    const isNumber = row.key === 'proposal_number';
                    const editable = Boolean(canEdit && onUpdateDeal && !ownerLocked);
                    return (
                      <DealInlineProperty
                        key={row.key}
                        fieldKey={row.key}
                        label={row.label}
                        displayValue={row.value}
                        editValue={row.value === '--' ? '' : row.value}
                        readOnly={!editable}
                        href={editable ? undefined : row.href}
                        onSave={editable ? (raw) => saveProposalField(isNumber ? 'number' : 'link', raw) : undefined}
                      />
                    );
                  })}
                  <DealInlineProperty
                    fieldKey="description"
                    label="Descrição do negócio"
                    displayValue={dash(description)}
                    editValue={description ? String(description) : ''}
                    kind="textarea"
                    readOnly={!canEditRecord}
                    onSave={(raw) => saveDealField('description', raw)}
                  />
                  <DealInlineProperty
                    fieldKey="mrr"
                    label="Valor mensal"
                    displayValue={monthly != null ? formatBRL(monthly) : '--'}
                    editValue={monthly != null ? String(monthly) : ''}
                    kind="currency"
                    readOnly={!canEditRecord}
                    onSave={(raw) => saveDealField('mrr', raw)}
                  />
                  <DealInlineProperty
                    fieldKey="amount"
                    label="Valor total"
                    displayValue={total != null ? formatBRL(total) : '--'}
                    editValue={total != null ? String(total) : ''}
                    kind="currency"
                    readOnly={!canEditRecord}
                    onSave={(raw) => saveDealField('value', raw)}
                  />
                  <DealInlineProperty
                    fieldKey="pipeline"
                    label="Pipeline"
                    displayValue={dash(resolvedPipelineName)}
                    editValue={deal.pipelineId}
                    kind="select"
                    options={pipelines.map((pipe) => ({ value: pipe.id, label: pipe.name }))}
                    readOnly={!canEditRecord || pipelines.length === 0}
                    onSave={(raw) => savePipeline(raw)}
                  />
                  <DealInlineProperty
                    fieldKey="dealstage"
                    label="Etapa do negócio"
                    displayValue={dash(stageName)}
                    editValue={deal.stageId}
                    kind="select"
                    options={stageOptions.map((st) => ({ value: st.id, label: st.name }))}
                    readOnly={!canEditRecord}
                    onSave={(raw) => saveStage(raw)}
                  />
                  <DealInlineProperty
                    fieldKey="solution"
                    label="Solução"
                    displayValue={solutionValue}
                    editValue={enumEditValue(solucaoDef, solucaoRaw)}
                    kind={solucaoDef ? 'select' : 'text'}
                    options={[{ value: '', label: '—' }, ...selectOptions(solucaoDef, enumEditValue(solucaoDef, solucaoRaw))]}
                    readOnly={!canEditRecord}
                    onSave={(raw) => saveDealField('solution', raw)}
                  />
                  <DealInlineProperty
                    fieldKey="acquisition"
                    label="Canal de Aquisição"
                    displayValue={dash(propertyDisplay(canalDef, canalRaw) || undefined)}
                    editValue={enumEditValue(canalDef, canalRaw)}
                    kind={canalDef ? 'select' : 'text'}
                    options={[{ value: '', label: '—' }, ...selectOptions(canalDef, enumEditValue(canalDef, canalRaw))]}
                    readOnly={!canEditRecord}
                    onSave={(raw) => saveDealField('acquisition', raw)}
                  />
                  {shouldShowWonReason(currentStage) && wonDef && (
                    <DealInlineProperty
                      fieldKey="won_reason_option"
                      label="Motivo do ganho"
                      displayValue={dash(propertyDisplay(wonDef, wonOptRaw) || undefined)}
                      editValue={enumEditValue(wonDef, wonOptRaw)}
                      kind="select"
                      options={[{ value: '', label: '—' }, ...selectOptions(wonDef, enumEditValue(wonDef, wonOptRaw))]}
                      readOnly={!canEditRecord}
                      onSave={(raw) => saveDealField('wonReasonOption', raw)}
                    />
                  )}
                  {shouldShowWonReason(currentStage) && (
                    <DealInlineProperty
                      fieldKey="won_reason"
                      label="Descrição Motivo Ganho"
                      displayValue={dash(deal.wonReason)}
                      editValue={deal.wonReason || ''}
                      kind="textarea"
                      readOnly={!canEditRecord}
                      onSave={(raw) => saveDealField('wonReason', raw)}
                    />
                  )}
                  {shouldShowLostReason(currentStage) && lostDef && (
                    <DealInlineProperty
                      fieldKey="lost_reason_option"
                      label="Motivo da perda"
                      displayValue={dash(propertyDisplay(lostDef, lostOptRaw) || undefined)}
                      editValue={enumEditValue(lostDef, lostOptRaw)}
                      kind="select"
                      options={[{ value: '', label: '—' }, ...selectOptions(lostDef, enumEditValue(lostDef, lostOptRaw))]}
                      readOnly={!canEditRecord}
                      onSave={(raw) => saveDealField('lostReasonOption', raw)}
                    />
                  )}
                  {shouldShowLostReason(currentStage) && (
                    <DealInlineProperty
                      fieldKey="lost_reason"
                      label="Descrição Motivo Perda"
                      displayValue={dash(deal.lostReason)}
                      editValue={deal.lostReason || ''}
                      kind="textarea"
                      readOnly={!canEditRecord}
                      onSave={(raw) => saveDealField('lostReason', raw)}
                    />
                  )}
                  <DealInlineProperty
                    fieldKey="createdate"
                    label="Data de criação"
                    displayValue={formatPropDateTime(deal.createdAt)}
                    editValue={deal.createdAt || ''}
                    system
                  />
                  <DealInlineProperty
                    fieldKey="next_step"
                    label="Próxima etapa"
                    displayValue={dash(deal.nextBestAction?.title)}
                    editValue={deal.nextBestAction?.title || ''}
                    readOnly={!canEditRecord}
                    onSave={(raw) => saveDealField('nextStep', raw)}
                  />
                  <DealInlineProperty
                    fieldKey="closedate"
                    label="Data de fechamento"
                    displayValue={formatDateBR(deal.expectedCloseDate)}
                    editValue={toDateInputValue(deal.expectedCloseDate)}
                    kind="date"
                    readOnly={!canEditRecord}
                    onSave={(raw) => saveDealField('closedate', raw)}
                  />
                  <DealInlineProperty
                    fieldKey="hs_lastmodifieddate"
                    label="Data da última modificação"
                    displayValue={formatPropDateTime(deal.updatedAt)}
                    editValue={deal.updatedAt || ''}
                    system
                  />
                  <DealInlineProperty
                    fieldKey="notes_last_updated"
                    label="Data da última atividade"
                    displayValue={formatPropDateTime(deal.lastActivityAt)}
                    editValue={deal.lastActivityAt || ''}
                    system
                  />
                  <DealInlineProperty
                    fieldKey="hubspot_owner_id"
                    label="Proprietário do negócio"
                    displayValue={dash(deal.ownerName)}
                    editValue={deal.ownerId || deal.ownerName || ''}
                    kind="select"
                    options={(ownerOptions.length
                      ? ownerOptions
                      : deal.ownerName
                        ? [{ id: deal.ownerId || deal.ownerName, name: deal.ownerName }]
                        : []
                    ).map((o) => ({ value: o.id, label: o.name }))}
                    readOnly={!canEditRecord}
                    onSave={(raw) => saveDealField('owner', raw)}
                  />
                  <DealInlineProperty
                    fieldKey="hs_deal_stage_probability"
                    label="Probabilidade da fase de negócios (%)"
                    displayValue={deal.probability != null ? `${deal.probability}%` : '--'}
                    editValue={deal.probability != null ? String(deal.probability) : ''}
                    system
                  />
                  {lastContact && (
                    <DealInlineProperty
                      fieldKey="notes_last_contacted"
                      label="Último contato"
                      displayValue={formatPropDateTime(lastContact)}
                      editValue={lastContact}
                      system
                    />
                  )}
                  <DealInlineProperty
                    fieldKey="last_meeting"
                    label="Data da última reunião agendada"
                    displayValue={formatPropDateTime(lastMeeting as string | null)}
                    editValue={typeof lastMeeting === 'string' ? lastMeeting : ''}
                    system
                  />
                  {aboutExtras.map((row) => (
                    <DealInlineProperty
                      key={row.key}
                      fieldKey={row.key}
                      label={row.label}
                      displayValue={row.value}
                      editValue={row.value === '--' ? '' : row.value}
                      readOnly
                      href={row.href}
                    />
                  ))}
                  {aboutHasMore && (
                    <button
                      type="button"
                      onClick={() => setShowAllAbout(true)}
                      className="text-[11px] font-semibold text-accent hover:underline cursor-pointer"
                    >
                      Ver todas as propriedades ({customExtra.length})
                    </button>
                  )}
                </div>
              )}
            </div>
          </aside>

          {/* CENTER */}
          <section className="lg:col-span-6 overflow-y-auto p-4 space-y-3">
            <div className="bg-white rounded-lg border border-slate-200">
              <div className="flex items-center gap-1 px-3 pt-2 border-b border-slate-100">
                {(
                  [
                    { id: 'OVERVIEW', label: 'Visão geral' },
                    { id: 'ACTIVITIES', label: 'Atividades' },
                    { id: 'FLOW', label: 'Fluxo de ganho' },
                    { id: 'CHAT', label: 'Chat' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setCenterTab(tab.id)}
                    className={`px-3 py-2 text-xs font-semibold border-b-2 cursor-pointer ${
                      centerTab === tab.id
                        ? 'border-accent text-accent'
                        : 'border-transparent text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {centerTab === 'FLOW' ? (
                <DealWonWorkflowPanel
                  dealId={deal.id}
                  canEdit={canEdit}
                  hasLinkedProposal={Boolean(linkedProposal || dealLinkedProposalId(deal))}
                  dealWon={Boolean(currentStage?.isWon) || deal.status === 'WON'}
                  onMarkWon={
                    canEditRecord && stageOptions.some((s) => s.isWon)
                      ? async () => {
                          const won = stageOptions.find((s) => s.isWon);
                          if (!won) return false;
                          try {
                            await saveStage(won.id);
                            return true;
                          } catch {
                            return false;
                          }
                        }
                      : undefined
                  }
                  onComposeEmail={
                    canSendEmail
                      ? (draft) => {
                          setEmailDraft(draft);
                          setEmailTarget(null);
                          setEmailOpen(true);
                          setCenterTab('ACTIVITIES');
                        }
                      : undefined
                  }
                  onShowToast={onShowToast}
                />
              ) : centerTab === 'CHAT' ? (
                <DealChatPanel dealId={deal.id} canEdit={canEdit} onShowToast={onShowToast} />
              ) : centerTab === 'OVERVIEW' ? (
                <div className="p-4 space-y-3 text-xs">
                  <div className="rounded-lg border border-slate-200 p-3">
                    <div className="font-semibold text-slate-800 mb-1">Resumo</div>
                    <p className="text-slate-600">
                      {deal.title} · {stageName} · Probabilidade {deal.probability}%
                    </p>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="rounded-lg border border-slate-200 p-3">
                      <div className="text-[10px] font-semibold text-slate-400">Valor mensal</div>
                      <div className="font-semibold text-slate-900">
                        {monthly != null ? formatBRL(monthly) : '--'}
                      </div>
                    </div>
                    <div className="rounded-lg border border-slate-200 p-3">
                      <div className="text-[10px] font-semibold text-slate-400">Valor total</div>
                      <div className="font-semibold text-slate-900">
                        {total != null ? formatBRL(total) : '--'}
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                loadingDetail ? (
                  <p className="p-3 text-xs font-semibold text-slate-500">Carregando atividades...</p>
                ) : (
                  <RecordActivityFeed
                    items={activityItems}
                    testIdPrefix="deal"
                    onToggleTask={toggleTask}
                    emailActions={emailActions}
                    toolbar={
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => openActivity('LOG', 'EMAIL')}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                        >
                          Registrar um e-mail
                        </button>
                        <button
                          type="button"
                          onClick={() => { setEmailDraft(null); setEmailOpen(true); }}
                          disabled={!canSendEmail}
                          title={canSendEmail ? undefined : 'Seu perfil não tem permissão para enviar e-mails.'}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                          data-testid="deal-create-email"
                        >
                          Criar um e-mail
                        </button>
                      </div>
                    }
                  />
                )
              )}
            </div>
          </section>

          {/* RIGHT — cartões de associação */}
          <aside className="lg:col-span-3 border-l border-slate-200 bg-white overflow-y-auto p-3 space-y-3">
            {(() => {
              type CardDef = {
                id: string;
                title: string;
                count: number;
                visible: boolean;
                emptyHint: string;
                body: React.ReactNode;
                onAdd?: () => void;
                /** Sem fluxo real: botão + Adicionar desabilitado com tooltip Em breve */
                addSoon?: boolean;
                onViewAll?: () => void;
                viewAllLabel?: string;
              };

              const contactLimit = 3;
              const companyLimit = 3;
              const financeCount = associatedFinance.invoices.length + associatedFinance.entries.length;

              const cards: CardDef[] = [
                {
                  id: 'contacts',
                  title: 'Contatos',
                  count: associatedContacts.length,
                  visible: true,
                  emptyHint: 'Veja as pessoas associadas a este registro.',
                  addSoon: !canEditRecord || !onUpdateDeal,
                  onAdd: canEditRecord && onUpdateDeal ? () => openAssocPicker('contacts') : undefined,
                  onViewAll: associatedContacts.length > 0 ? () => setViewAllKind('contacts') : undefined,
                  viewAllLabel: 'Exibir todos os contatos associados',
                  body: associatedContacts.length === 0 ? null : (
                    <div className="space-y-3">
                      {associatedContacts.slice(0, contactLimit).map((c) => (
                        <AssocRecordCard
                          key={c.id}
                          kind="contact"
                          contact={c}
                          canOpen={canViewContacts}
                          onOpen={onOpenContact}
                          canSendEmail={canSendEmail}
                          onEmail={(email, ct) => openComposer(ct as Contact)}
                          onCopied={(msg) => onShowToast?.(msg)}
                        />
                      ))}
                    </div>
                  ),
                },
                {
                  id: 'companies',
                  title: 'Empresas',
                  count: associatedCompanies.length,
                  visible: true,
                  emptyHint: 'Veja as empresas associadas a este registro.',
                  addSoon: !canEditRecord || !onUpdateDeal,
                  onAdd: canEditRecord && onUpdateDeal ? () => openAssocPicker('companies') : undefined,
                  onViewAll: associatedCompanies.length > 0 ? () => setViewAllKind('companies') : undefined,
                  viewAllLabel: 'Exibir todas as empresas associadas',
                  body: associatedCompanies.length === 0 ? null : (
                    <div className="space-y-3">
                      {associatedCompanies.slice(0, companyLimit).map((co, idx) => (
                        <AssocRecordCard
                          key={co.id}
                          kind="company"
                          company={co}
                          isPrimary={idx === 0 || co.id === deal.companyId}
                          canOpen={canViewCompanies}
                          onOpen={onOpenCompany}
                          onCopied={(msg) => onShowToast?.(msg)}
                        />
                      ))}
                    </div>
                  ),
                },
                {
                  id: 'tickets',
                  title: 'Desk Service',
                  count: canViewChamados ? associatedTickets.length : 0,
                  visible: true,
                  emptyHint: 'Acompanhe as solicitações dos clientes associadas a este registro.',
                  addSoon: !canViewChamados,
                  onAdd: canViewChamados ? () => openAssocPicker('tickets') : undefined,
                  onViewAll: canViewChamados && associatedTickets.length > 0 ? () => setViewAllKind('tickets') : undefined,
                  viewAllLabel: 'Exibir todos os tickets associados',
                  body:
                    !canViewChamados || associatedTickets.length === 0 ? null : (
                      <div className="space-y-2">
                        {associatedTickets.slice(0, 5).map((tk) => (
                          <div key={tk.id} className="rounded-md border border-slate-200 p-2 text-xs space-y-0.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono text-[10px] font-semibold text-slate-500">{tk.key}</span>
                              <span className="text-[9px] font-semibold text-slate-500">{tk.status}</span>
                            </div>
                            <div className="font-semibold text-slate-900 line-clamp-2">{tk.subject}</div>
                            <div className="text-[10px] text-slate-500 font-semibold">
                              {tk.priority} · {tk.assignee}
                            </div>
                          </div>
                        ))}
                      </div>
                    ),
                },
                {
                  id: 'deals',
                  title: 'Negócios',
                  count: relatedDeals.length,
                  visible: true,
                  emptyHint: 'Acompanhe as oportunidades de receita associadas a este registro.',
                  addSoon: !onCreateRelatedDeal,
                  onAdd: onCreateRelatedDeal ? () => openAssocPicker('deals') : undefined,
                  onViewAll: relatedDeals.length > 0 ? () => setViewAllKind('deals') : undefined,
                  viewAllLabel: 'Exibir todos os negócios associados',
                  body: relatedDeals.length === 0 ? null : (
                    <div className="space-y-2">
                      {relatedDeals.slice(0, 6).map((d) => (
                        <AssocRecordCard
                          key={d.id}
                          kind="deal"
                          deal={d}
                          canOpen={canViewDeals}
                          onOpen={onOpenDeal}
                        />
                      ))}
                    </div>
                  ),
                },
                {
                  id: 'proposals',
                  title: 'Propostas',
                  count: proposals.length,
                  visible: true,
                  emptyHint: 'Nenhuma proposta vinculada a este negócio.',
                  onAdd: onGenerateProposal,
                  onViewAll: proposals.length > 0 ? () => setViewAllKind('proposals') : undefined,
                  viewAllLabel: 'Exibir todas as propostas associadas',
                  body: (
                    <div className="space-y-2">
                      {proposals.length === 0 ? null : (
                        proposals.slice(0, 3).map((prop) => (
                          <div key={prop.id} className="rounded-md border border-slate-200 p-2 space-y-1">
                            <div className="flex items-center justify-between gap-1">
                              <span className="font-mono text-[11px] font-semibold text-accent">{prop.code}</span>
                              <span className="text-[9px] font-semibold text-slate-500">{prop.status}</span>
                            </div>
                            <div className="text-xs font-semibold text-slate-800 truncate">{prop.title}</div>
                            <div className="text-[10px] text-slate-500 font-semibold flex justify-between">
                              <span>Mensal: {formatBRL(prop.monthlyRecurringTotal)}</span>
                              <span>Total: {formatBRL(prop.totalContractValue)}</span>
                            </div>
                            <div className="flex gap-1 pt-1">
                              <a
                                href={buildInternalProposalUrl(prop)}
                                target="_blank"
                                rel="noreferrer"
                                className="flex-1 py-1 rounded bg-slate-100 text-[10px] font-semibold text-center inline-flex items-center justify-center gap-1"
                              >
                                <ExternalLink className="w-3 h-3" /> Abrir
                              </a>
                              <button
                                type="button"
                                onClick={async () => {
                                  const r = await copySignedProposalLink(prop.id);
                                  onShowToast?.(r.ok ? `Link da proposta ${prop.code} copiado.` : r.error);
                                }}
                                className="p-1 rounded border border-slate-200 cursor-pointer"
                                title="Copiar link"
                              >
                                <Copy className="w-3 h-3" />
                              </button>
                            </div>
                          </div>
                        ))
                      )}
                      <button
                        type="button"
                        disabled={generatingProposal}
                        onClick={onGenerateProposal}
                        className="w-full py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                      >
                        {generatingProposal ? 'Gerando...' : 'Criar proposta'}
                      </button>
                    </div>
                  ),
                },
                {
                  id: 'contracts',
                  title: 'Contratos/Pagamentos',
                  count: contracts.length,
                  visible: true,
                  emptyHint: 'Nenhum contrato associado a esta empresa.',
                  addSoon: !onNavigateToErp,
                  onAdd: onNavigateToErp,
                  onViewAll: contracts.length > 0 ? () => setViewAllKind('contracts') : undefined,
                  viewAllLabel: 'Exibir todos os contratos associados',
                  body: contracts.length === 0 ? null : (
                    <div className="space-y-2">
                      {contracts.slice(0, 3).map((ctr) => (
                        <div key={ctr.id} className="rounded-md border border-slate-200 p-2 text-xs space-y-0.5">
                          <div className="font-semibold text-slate-900">{ctr.contractNumber}</div>
                          <div className="text-slate-500 font-semibold truncate">{ctr.title}</div>
                          <div className="text-[10px] text-slate-500">
                            {formatBRL(ctr.monthlyValue)}/mês · {ctr.status}
                          </div>
                        </div>
                      ))}
                      {onNavigateToErp ? (
                        <button
                          type="button"
                          onClick={onNavigateToErp}
                          className="text-[11px] font-semibold text-sky-700 hover:underline cursor-pointer"
                        >
                          Abrir no ERP
                        </button>
                      ) : null}
                    </div>
                  ),
                },
                {
                  id: 'payment_links',
                  title: 'Links de pagamento',
                  count: 0,
                  visible: true,
                  emptyHint:
                    'Adicione um link de pagamento para aceitar um pagamento e associá-lo a este registro.',
                  addSoon: true,
                  body: null,
                },
                {
                  id: 'subscriptions',
                  title: 'Assinaturas',
                  count: 0,
                  visible: true,
                  emptyHint: 'Automatize o gerenciamento de assinaturas e a cobrança recorrente a partir deste registro.',
                  addSoon: true,
                  body: null,
                },
                {
                  id: 'payments',
                  title: 'Pagamentos',
                  count: canViewFinance ? financeCount : 0,
                  visible: canViewFinance,
                  emptyHint: 'Acompanhe os pagamentos associados a este registro.',
                  addSoon: true,
                  onViewAll: canViewFinance && financeCount > 0 ? () => setViewAllKind('payments') : undefined,
                  viewAllLabel: 'Exibir todos os pagamentos associados',
                  body:
                    !canViewFinance || financeCount === 0 ? null : (
                      <div className="space-y-2">
                        {associatedFinance.invoices.slice(0, 5).map((inv) => (
                          <div key={inv.id} className="rounded-md border border-slate-200 p-2 text-xs space-y-0.5">
                            <div className="flex justify-between gap-2">
                              <span className="font-semibold text-slate-900">{inv.documentNumber}</span>
                              <span className="text-[9px] font-semibold text-slate-500">{inv.status}</span>
                            </div>
                            <div className="text-slate-500 font-semibold">{inv.documentType}</div>
                            <div className="text-[10px] text-slate-500 font-semibold">
                              {formatBRL(inv.netAmount)} · venc. {formatPropDateTime(inv.dueDate).slice(0, 10)}
                            </div>
                          </div>
                        ))}
                        {associatedFinance.entries.slice(0, 5).map((en) => (
                          <div key={en.id} className="rounded-md border border-slate-200 p-2 text-xs space-y-0.5">
                            <div className="flex justify-between gap-2">
                              <span className="font-semibold text-slate-900">
                                {en.type === 'RECEBER' ? 'Receber' : 'Pagar'}
                              </span>
                              <span className="text-[9px] font-semibold text-slate-500">{en.status}</span>
                            </div>
                            <div className="text-slate-600 font-semibold line-clamp-2">{en.description}</div>
                            <div className="text-[10px] text-slate-500 font-semibold">
                              {formatBRL(en.amount)} · venc. {formatPropDateTime(en.dueDate).slice(0, 10)}
                            </div>
                          </div>
                        ))}
                      </div>
                    ),
                },
              ];

              return cards
                .filter((c) => c.visible)

                .map((card) => {
                  const open = !collapsedCards[card.id];
                  return (
                    <div key={card.id} className="rounded-lg border border-slate-200 overflow-hidden">
                      <div className="w-full px-3 py-2 flex items-center gap-2 bg-slate-50 border-b border-slate-100">
                        <button
                          type="button"
                          onClick={() => toggleCard(card.id)}
                          className="flex items-center gap-1.5 min-w-0 flex-1 text-left cursor-pointer"
                        >
                          {open ? (
                            <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />
                          ) : (
                            <ChevronRight className="w-4 h-4 text-slate-500 shrink-0" />
                          )}
                          <span className="text-xs font-semibold text-slate-800 truncate">
                            {card.title} ({card.count})
                          </span>
                        </button>
                        {card.addSoon || !card.onAdd ? (
                          <span
                            title={card.addSoon && !card.onAdd ? 'Em breve' : 'Sem permissão para adicionar.'}
                            data-testid={`deal-assoc-add-${card.id}`}
                            className="text-[11px] font-semibold text-slate-300 cursor-not-allowed shrink-0 select-none"
                          >
                            + Adicionar
                          </span>
                        ) : (
                          <button
                            type="button"
                            data-testid={`deal-assoc-add-${card.id}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              card.onAdd?.();
                            }}
                            className="text-[11px] font-semibold text-accent hover:underline cursor-pointer shrink-0"
                          >
                            + Adicionar
                          </button>
                        )}
                        <button
                          type="button"
                          title="Configurações do cartão"
                          className="p-1 rounded text-slate-400 hover:text-slate-600 hover:bg-slate-100 cursor-pointer shrink-0"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <Settings className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      {open && (
                        <div className="p-3 space-y-3">
                          {card.body ? (
                            card.body
                          ) : (
                            <p className="text-xs font-semibold text-slate-400">{card.emptyHint}</p>
                          )}
                          {card.onViewAll && card.count > 0 ? (
                            <button
                              type="button"
                              data-testid={`deal-assoc-view-all-${card.id}`}
                              onClick={card.onViewAll}
                              className="text-[11px] font-semibold text-sky-700 hover:underline cursor-pointer"
                            >
                              {card.viewAllLabel}
                            </button>
                          ) : null}
                        </div>
                      )}
                    </div>
                  );
                });
            })()}
          </aside>
        </div>
      </div>
      {emailOpen && (
        <CrmEmailComposerModal
          key={emailDraft ? `${emailDraft.subject}:${emailDraft.bodyHtml.length}` : 'novo'}
          record={{ dealId: deal.id, contactId: deal.contactId, companyId: deal.companyId }}
          recordKind="deal"
          defaultTo={contactEmailForRead((emailTarget || deal.contact)?.email)}
          suggestions={associatedContacts.map((c) => contactEmailForRead(c.email)).filter(Boolean)}
          recordLabel={deal.title}
          contact={
            (emailTarget || deal.contact)
              ? {
                  id: (emailTarget || deal.contact)!.id,
                  email: (emailTarget || deal.contact)!.email,
                  firstName: (emailTarget || deal.contact)!.firstName,
                  lastName: (emailTarget || deal.contact)!.lastName,
                  companyId: (emailTarget || deal.contact)!.companyId,
                }
              : null
          }
          company={deal.company ? { id: deal.company.id, name: deal.company.name, domain: deal.company.domain } : companies.find((c) => c.id === deal.companyId) || null}
          deal={{ id: deal.id, title: deal.title, value: deal.value }}
          associatedContacts={associatedContacts}
          canSendEmail={canSendEmail}
          initialSubject={emailDraft?.subject}
          initialBodyHtml={emailDraft?.bodyHtml}
          initialTo={emailDraft?.to ?? undefined}
          onClose={() => { setEmailOpen(false); setEmailTarget(null); setEmailDraft(null); }}
          onSent={(result) => {
            void loadDealEmails();
            if (!result?.fallback) { setEmailOpen(false); setEmailTarget(null); setEmailDraft(null); }
          }}
        />
      )}
      {assocPicker && (
        <AssociationSidePanel
          key={assocPicker}
          kind={assocPicker}
          associatedIds={
            assocPicker === 'contacts'
              ? associatedContacts.map((c) => c.id)
              : assocPicker === 'companies'
                ? associatedCompanies.map((c) => c.id)
                : assocPicker === 'tickets'
                  ? associatedTickets.map((t) => t.id)
                  : [deal.id, ...relatedDeals.map((d) => d.id)]
          }
          canCreate={
            assocPicker === 'contacts'
              ? canCreateContact && canEditRecord
              : assocPicker === 'companies'
                ? canCreateCompany && canEditRecord
                : assocPicker === 'tickets'
                  ? canViewChamados && canEditRecord
                  : Boolean(onCreateRelatedDeal) && canEditRecord
          }
          createDefaults={
            assocPicker === 'tickets'
              ? { dealId: deal.id, companyId: deal.companyId, contactId: deal.contactId, description: `Aberto a partir do negócio ${deal.title}` }
              : assocPicker === 'deals'
                ? { companyId: deal.companyId, contactId: deal.contactId, pipelineId: deal.pipelineId, stageId: stageOptions[0]?.id || deal.stageId }
                : assocPicker === 'contacts' && deal.companyId
                  ? { companyId: deal.companyId }
                  : undefined
          }
          currentUserName={currentUserName}
          onSave={(ids) => saveDealAssociations(assocPicker, ids)}
          onClose={() => setAssocPicker(null)}
          onToast={onShowToast}
          companies={companies}
        />
      )}
      {activityAssocPick && (
        <AssociationSidePanel
          kind={activityAssocPick.kind}
          associatedIds={[]}
          canCreate={false}
          currentUserName={currentUserName}
          onSave={async (ids) => {
            if (ids[0]) activityAssocPick.apply(ids[0]);
          }}
          onClose={() => setActivityAssocPick(null)}
          companies={companies}
          onToast={onShowToast}
        />
      )}
      {activityWin && (() => {
        const candidates: AssocCandidate[] = [
          { kind: 'deal', id: deal.id, label: deal.title },
          ...associatedContacts.map((c) => ({ kind: 'contact' as const, id: c.id, label: `${c.firstName || ''} ${c.lastName || ''}`.trim() || contactEmailForRead(c.email) || c.id })),
          ...associatedCompanies.map((c) => ({ kind: 'company' as const, id: c.id, label: c.name })),
        ];
        const initialAssoc: ActivityAssoc = { dealId: deal.id, contactId: null, companyId: null };
        const common = {
          recordChip: deal.title,
          candidates,
          initialAssoc,
          minimized: activityMin,
          onMinimize: setActivityMin,
          onClose: () => setActivityWin(null),
          onOpenAssocPanel: (kind: 'contacts' | 'companies', apply: (id: string) => void) => setActivityAssocPick({ kind, apply }),
          currentUserName,
        };
        const owners = ownerOptions.map((o) => o.name).filter(Boolean);
        if (activityWin.kind === 'NOTE') return <NoteWindow key={activityWin.seq} {...common} onCreateNote={createTimelineActivity} onCreateTask={createTask} />;
        if (activityWin.kind === 'TASK') return <TaskWindow key={activityWin.seq} {...common} onCreateTask={createTask} assignees={owners} />;
        if (activityWin.kind === 'MEETING')
          return (
            <MeetingSchedulerModal
              key={activityWin.seq}
              {...common}
              agenda={agenda}
              hosts={owners}
              defaultTitle={deal.title}
              defaultAttendees={associatedContacts.map((c) => contactEmailForRead(c.email)).filter(Boolean).slice(0, 1)}
              onSchedule={createTimelineActivity}
            />
          );
        return <LogActivityWindow key={activityWin.seq} {...common} optionId={activityWin.option || 'CALL'} onCreateLog={createTimelineActivity} />;
      })()}
      {viewAllPanel ? (
        <AssociatedRecordsListPanel
          title={viewAllPanel.title}
          countLabel={viewAllPanel.countLabel}
          testId={viewAllPanel.testId}
          items={viewAllPanel.items}
          searchPlaceholder={viewAllPanel.placeholder}
          onClose={() => setViewAllKind(null)}
        />
      ) : null}
    </div>
  );
}

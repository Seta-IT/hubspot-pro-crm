'use client';
// ============================================================================
// STI-hub — página completa da empresa (estilo HubSpot), 3 colunas:
//  esquerda: logo, nome, domínio (link + copiar), ações rápidas (Observação, E-mail,
//            Chamada, Tarefa, Reunião, Mais), Enriquecer e "Sobre essa Empresa" (inline);
//  centro:   Visão geral (resumo, completude, atividades recentes, tarefas, histórico) /
//            Atividades (mesma linha do tempo do contato) / Inteligência;
//  direita:  Contatos (N), Negócios (N) e Tickets (N) com "+ Adicionar" e "Exibir todos";
//  rodapé:   barra "Faça qualquer pergunta" (abre o Assistente de IA com o contexto).
// Dados: GET /api/companies/:id/record (RBAC crm.companies + carteira no servidor).
// Reaproveita os blocos da página do contato (cards, janelas de atividade, compositor,
// painel de associação, tarefas, histórico) — nada duplicado.
// ============================================================================
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  CalendarDays,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Mail,
  MoreHorizontal,
  Phone,
  Sparkles,
  StickyNote,
} from 'lucide-react';
import type { Company, Contact, CrmTask, Deal, TimelineEvent } from '../../../db/types';
import AssocRecordCard, { CopyButton } from '../AssocRecordCard';
import AssociationSidePanel from '../AssociationSidePanel';
import AssociatedRecordsListPanel from '../AssociatedRecordsListPanel';
import DealInlineProperty from '../DealInlineProperty';
import CrmRecordAuditHistory from '../CrmRecordAuditHistory';
import CompanyMergesPanel from './CompanyMergesPanel';
import { MergeRecordModal, RecordActionsMenu } from '../record-page/RecordActionsMenu';
import { HubSpotCardEmailComposer, HubSpotRecordTasksSection } from '../HubSpotEmailAndTasksPanel';
import { CrmEmailComposerModal } from '../email/CrmEmailComposerModal';
import { mailboxApi, type TimelineEmailView } from '../email/mailbox-client';
import {
  LogActivityWindow,
  MeetingSchedulerModal,
  MoreActivitiesMenu,
  NoteWindow,
  TaskWindow,
  type AssocCandidate,
  type TaskPayload,
  type TimelinePayload,
} from '../ActivityWindows';
import { InlinePhoneField } from '../contact-record/ContactRecordSections';
import RecordActivityFeed, { RecordRecentActivities, requestTaskToggle, type EmailActivityActions } from '../record-page/RecordActivityFeed';
import { DELETE_EMAIL_CONFIRM, draftFromEmailActivity, type EmailDraft } from '../../lib/email-activity';
import RecordAskAiBar, { askAssistant } from '../record-page/RecordAskAiBar';
import { agendaFromSources, type AgendaItem, type MoreOptionId } from '../../lib/activity-composer';
import { buildDealAssociationPatch, type AssociationKind } from '../../lib/association-panel';
import { companyDomainHref } from '../../lib/assoc-record-card';
import { contactEmailList, enrichmentFeedbackMessage, toActivityItems, type ActivityItem, type HubSpotHistoryLike } from '../../lib/contact-record';
import {
  buildCompanyContactAssociationPatch,
  buildSuggestedContactLinkPatch,
  companyAddress,
  companyInitials,
  companyOwner,
  companyPrimaryEmail,
  companyProp,
  companyWebsite,
  ICP_LABEL,
  type CompanyContactSuggestion,
  type CompanyDuplicateHint,
} from '../../lib/company-record';
import { formatBRL, formatDateTimeBR, getIcpTierBadge } from '../ui-helpers';

export type CompanyRecordContact = Contact & { primary?: boolean };
export type CompanyRecordDeal = Deal & { stageName?: string | null };
export type CompanyRecordTicket = { id: string; key: string; subject: string; status: string; priority?: string; createdAt: string };

export interface CompanyRecordPermissions {
  canEdit: boolean;
  canDelete: boolean;
  /** Alçada de mesclar + editar empresas (servidor). */
  canMerge?: boolean;
  canViewContacts: boolean;
  canViewDeals: boolean;
  canEditContacts?: boolean;
  canEditDeals?: boolean;
  canViewTickets?: boolean;
}

export interface CompanyRecordData extends Company {
  contacts: CompanyRecordContact[];
  /** Contatos do mesmo domínio de e-mail que ainda não estão ligados à empresa. */
  suggestedContacts?: CompanyContactSuggestion<Contact>[];
  /** Cadastros secundários sem CNPJ que parecem a mesma empresa (só para empresa principal). */
  duplicateCompanies?: CompanyDuplicateHint[];
  deals: CompanyRecordDeal[];
  tickets?: CompanyRecordTicket[];
  timeline?: TimelineEvent[];
  tasks?: CrmTask[];
  parentCompany?: { id: string; name: string } | null;
  completenessDetail?: { score?: number; missingFields?: string[] } | null;
  permissions: CompanyRecordPermissions;
}

export type CompanyRecordLoad =
  | { state: 'loading' }
  | { state: 'ready'; data: CompanyRecordData }
  | { state: 'forbidden' }
  | { state: 'not_found' }
  | { state: 'error'; message: string };

/** Lê a resposta de GET /api/companies/:id/record (403/404 viram estados próprios). */
export function parseCompanyRecordResponse(status: number, json: unknown): CompanyRecordLoad {
  if (status === 403) return { state: 'forbidden' };
  if (status === 404) return { state: 'not_found' };
  const data = (json as { data?: CompanyRecordData } | null)?.data;
  if (status >= 200 && status < 300 && data && typeof data.id === 'string') return { state: 'ready', data };
  const err = (json as { error?: string } | null)?.error;
  return { state: 'error', message: err || 'Não foi possível carregar a empresa.' };
}

const TICKET_STATUS_LABEL: Record<string, string> = {
  OPEN: 'Aberto',
  IN_PROGRESS: 'Em atendimento',
  WAITING_CUSTOMER: 'Aguardando cliente',
  RESOLVED: 'Resolvido',
  CLOSED: 'Fechado',
};

export interface CompanyRecordPageProps {
  companyId: string;
  contacts?: Contact[];
  deals?: Deal[];
  /** Empresas ja carregadas no app: nome da empresa na dica do painel de associacao de contatos. */
  companies?: Company[];
  currentUserName?: string | null;
  ownerOptions?: string[];
  canSendEmail?: boolean;
  canCreateContact?: boolean;
  onBack: () => void;
  onOpenContact?: (id: string) => void;
  onOpenCompany?: (id: string) => void;
  onOpenDeal?: (id: string) => void;
  onOpenTicket?: (id: string) => void;
  onUpdateCompany: (companyId: string, patch: Record<string, unknown>) => Promise<void>;
  /** Excluir pela ficha (Ações > Excluir); sem ele o item não aparece. */
  onDeleteCompany?: (companyId: string) => Promise<void>;
  onUpdateContact?: (contactId: string, patch: Record<string, unknown>) => Promise<void>;
  onUpdateDeal?: (dealId: string, patch: Record<string, unknown>, options?: { silent?: boolean }) => Promise<void>;
  onEnrichCompany?: (companyId: string) => Promise<{ fieldsUpdated: string[]; domain?: string | null; source: string | null } | null>;
  onShowToast?: (msg: string) => void;
  /** Testes / screenshot: dados prontos e fetch injetável (sem rede). */
  initialData?: CompanyRecordData;
  initialCenterTab?: CenterTab;
  initialEmails?: TimelineEmailView[];
  fetcher?: typeof fetch;
  now?: Date;
}

type CenterTab = 'OVERVIEW' | 'ACTIVITIES' | 'INTELLIGENCE';
type ActivityWin = { kind: 'NOTE' | 'TASK' | 'LOG' | 'MEETING'; option?: MoreOptionId; seq: number };

const PANEL = 'bg-white rounded-lg border border-slate-200';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function CompanyRecordPage(props: CompanyRecordPageProps) {
  const {
    companyId,
    contacts = [],
    deals: knownDeals = [],
    companies,
    currentUserName,
    ownerOptions = [],
    canSendEmail = false,
    canCreateContact = false,
    onBack,
    onOpenContact,
    onOpenCompany,
    onOpenDeal,
    onOpenTicket,
    onUpdateCompany,
    onDeleteCompany,
    onUpdateContact,
    onUpdateDeal,
    onEnrichCompany,
    onShowToast,
    initialData,
    initialCenterTab = 'OVERVIEW',
    initialEmails,
    fetcher,
  } = props;
  const now = props.now;
  const f = useMemo(
    () => fetcher || (typeof fetch !== 'undefined' ? ((i: RequestInfo | URL, init?: RequestInit) => fetch(i, init)) as typeof fetch : undefined),
    [fetcher]
  );
  const [load, setLoad] = useState<CompanyRecordLoad>(initialData ? { state: 'ready', data: initialData } : { state: 'loading' });
  const [emails, setEmails] = useState<TimelineEmailView[]>(initialEmails || []);
  const [centerTab, setCenterTab] = useState<CenterTab>(initialCenterTab);
  const [aboutOpen, setAboutOpen] = useState(true);
  const [emailTo, setEmailTo] = useState<{ contact: Contact | null } | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [activityWin, setActivityWin] = useState<ActivityWin | null>(null);
  const [activityMin, setActivityMin] = useState(false);
  const [agenda, setAgenda] = useState<AgendaItem[]>([]);
  const [assocPicker, setAssocPicker] = useState<AssociationKind | null>(null);
  const [viewAll, setViewAll] = useState<'contacts' | 'deals' | 'tickets' | null>(null);
  const [enriching, setEnriching] = useState(false);
  const [enrichFeedback, setEnrichFeedback] = useState<string | null>(null);
  const [linkingIds, setLinkingIds] = useState<string[]>([]);
  const [mergeOpen, setMergeOpen] = useState(false);

  const reload = useCallback(async () => {
    if (!f) return;
    try {
      const res = await f(`/api/companies/${encodeURIComponent(companyId)}/record`, { cache: 'no-store' });
      const json = await res.json().catch(() => null);
      setLoad(parseCompanyRecordResponse(res.status, json));
    } catch {
      setLoad({ state: 'error', message: 'Não foi possível carregar a empresa.' });
    }
  }, [f, companyId]);

  const loadEmails = useCallback(async () => {
    const r = await mailboxApi<TimelineEmailView[]>(`/timeline?companyId=${encodeURIComponent(companyId)}`);
    if (r.ok) setEmails(r.data || []);
  }, [companyId]);
  const [hubspotHistory, setHubspotHistory] = useState<HubSpotHistoryLike[]>([]);
  const loadHubspotHistory = useCallback(async () => {
    try {
      const r = await fetch(`/api/hubspot-history?companyId=${encodeURIComponent(companyId)}`, { cache: 'no-store' });
      const j = r.ok ? await r.json() : null;
      setHubspotHistory(Array.isArray(j?.data) ? j.data : []);
    } catch {
      setHubspotHistory([]);
    }
  }, [companyId]);
  useEffect(() => {
    void loadHubspotHistory();
  }, [loadHubspotHistory]);

  useEffect(() => {
    if (initialData) return;
    setLoad({ state: 'loading' });
    void reload();
    void loadEmails();
  }, [initialData, reload, loadEmails]);

  // Agenda da semana para a Reunião (mesma fonte da ficha do negócio e do contato).
  useEffect(() => {
    if (activityWin?.kind !== 'MEETING' || !f) return;
    let cancelled = false;
    (async () => {
      try {
        const [ev, tk] = await Promise.all([
          f('/api/timeline?type=MEETING', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : { data: [] })),
          f('/api/tasks', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : { data: [] })),
        ]);
        if (!cancelled) setAgenda(agendaFromSources(ev.data || [], tk.data || [], currentUserName || null));
      } catch {
        if (!cancelled) setAgenda([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activityWin?.kind, activityWin?.seq, currentUserName, f]);

  const data = load.state === 'ready' ? load.data : null;
  // Antes dos returns de carregando/erro: hook depois deles quebra a ficha ("Rendered more hooks").
  const [emailDraft, setEmailDraft] = useState<EmailDraft | null>(null);
  const activityItems: ActivityItem[] = useMemo(
    () => (data ? toActivityItems({ timeline: data.timeline || [], tasks: data.tasks || [], emails, history: hubspotHistory, now }) : []),
    [data, emails, now, hubspotHistory]
  );

  if (load.state === 'loading') {
    return (
      <div className="p-6 space-y-4 animate-pulse" data-testid="company-record-loading">
        <div className="h-8 w-64 bg-slate-100 rounded" />
        <div className="grid grid-cols-12 gap-4">
          <div className="col-span-3 h-96 bg-slate-100 rounded-lg" />
          <div className="col-span-6 h-96 bg-slate-100 rounded-lg" />
          <div className="col-span-3 h-96 bg-slate-100 rounded-lg" />
        </div>
      </div>
    );
  }
  if (load.state !== 'ready' || !data) {
    const msg =
      load.state === 'forbidden'
        ? 'Seu perfil não tem permissão para abrir esta empresa.'
        : load.state === 'not_found'
          ? 'Empresa não encontrada ou fora da sua carteira.'
          : load.state === 'error'
            ? load.message
            : '';
    return (
      <div className="p-6" data-testid="company-record-blocked" data-state={load.state}>
        <button type="button" onClick={onBack} className="inline-flex items-center gap-1 text-xs font-semibold text-sky-700 hover:underline cursor-pointer">
          <ArrowLeft className="w-3.5 h-3.5" /> Empresas
        </button>
        <p className="mt-4 text-sm font-semibold text-slate-700">{msg}</p>
      </div>
    );
  }

  const perms = data.permissions;
  const canEdit = perms.canEdit;
  const name = data.name || 'Empresa';
  const domain = String(data.domain || '').trim();
  const domainHref = companyDomainHref(data);
  const companyEmail = companyPrimaryEmail(data);
  const primaryContact = data.contacts.find((c) => c.primary) || data.contacts[0] || null;
  const tickets = data.tickets || [];
  const openDeals = data.deals.filter((d) => d.status === 'OPEN');
  const openValue = openDeals.reduce((s, d) => s + Number(d.value || 0), 0);
  const cp = (data.customProperties || {}) as Record<string, unknown>;

  const saveField = async (patch: Record<string, unknown>) => {
    if (!canEdit) throw new Error('Seu perfil não pode editar esta empresa.');
    await onUpdateCompany(data.id, patch);
    await reload();
  };
  const saveCustom = (key: string, validate?: (v: string) => string | null) => async (next: string) => {
    const v = next.trim();
    const err = validate ? validate(v) : null;
    if (err) throw new Error(err);
    await saveField({ customProperties: { ...cp, [key]: v || null } });
  };

  const openActivity = (kind: ActivityWin['kind'], option?: MoreOptionId) => {
    setMoreOpen(false);
    setActivityMin(false);
    setActivityWin({ kind, option, seq: Date.now() });
    setCenterTab('ACTIVITIES');
  };

  const postJson = async (url: string, body: unknown, fallback: string) => {
    if (!f) throw new Error(fallback);
    const res = await f(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const json = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) {
      const msg = json.error || fallback;
      onShowToast?.(msg);
      throw new Error(msg);
    }
  };
  const createTimelineActivity = async (payload: TimelinePayload) => {
    await postJson('/api/timeline', { ...payload, companyId: payload.companyId || data.id }, 'Não foi possível registrar a atividade.');
    onShowToast?.('Atividade registrada na linha do tempo da empresa.');
    await reload();
  };
  const createTask = async (payload: TaskPayload) => {
    await postJson('/api/tasks', { ...payload, companyId: payload.companyId || data.id }, 'Não foi possível criar a tarefa.');
    onShowToast?.('Tarefa criada.');
    await reload();
  };

  const emailActions: EmailActivityActions = {
    onReply: canSendEmail
      ? (it) => {
          setEmailDraft(draftFromEmailActivity(it, 'reply'));
          setEmailTo({ contact: null });
        }
      : undefined,
    onForward: canSendEmail
      ? (it) => {
          setEmailDraft(draftFromEmailActivity(it, 'forward'));
          setEmailTo({ contact: null });
        }
      : undefined,
    onDelete: async (it) => {
      const id = it.email?.messageId;
      if (!id || !window.confirm(DELETE_EMAIL_CONFIRM)) return;
      const r = await mailboxApi(`/messages/${encodeURIComponent(id)}`, { method: 'DELETE' });
      onShowToast?.(r.ok ? 'E-mail excluído da linha do tempo.' : r.error || 'Não foi possível excluir o e-mail.');
      if (r.ok) await loadEmails();
    },
  };

  const toggleTask = async (taskId: string, done: boolean) => {
    if (!f) return;
    const r = await requestTaskToggle(f, taskId, done);
    if (!r.ok) {
      onShowToast?.(r.error);
      throw new Error(r.error);
    }
    onShowToast?.(done ? 'Tarefa concluída.' : 'Tarefa reaberta.');
    await reload();
  };

  const saveAssociations = async (kind: AssociationKind, ids: string[]) => {
    if (!ids.length) return;
    let done = 0;
    if (kind === 'contacts') {
      if (!onUpdateContact || !perms.canEditContacts) throw new Error('Seu perfil não pode editar contatos.');
      for (const id of ids) {
        const contact = data.contacts.find((c) => c.id === id) || contacts.find((c) => c.id === id);
        // Sem o registro completo não dá para saber a empresa principal atual: não sobrescreve.
        if (!contact) continue;
        const patch = buildCompanyContactAssociationPatch(contact, data.id);
        if (!Object.keys(patch).length) continue;
        await onUpdateContact(id, patch);
      }
      // Contato criado agora pelo painel já nasce com a empresa (createDefaults): nada a gravar.
      onShowToast?.(ids.length > 1 ? `${ids.length} contatos associados à empresa.` : 'Contato associado à empresa.');
    } else if (kind === 'deals') {
      if (!onUpdateDeal || !perms.canEditDeals) throw new Error('Seu perfil não pode editar negócios.');
      for (const dealId of ids) {
        const deal = data.deals.find((d) => d.id === dealId) || knownDeals.find((d) => d.id === dealId);
        if (!deal) continue;
        await onUpdateDeal(dealId, buildDealAssociationPatch(deal, 'companies', [data.id]), { silent: true });
        done++;
      }
      onShowToast?.(done > 1 ? `${done} negócios associados à empresa.` : done ? 'Negócio associado à empresa.' : 'Nenhum negócio novo para associar.');
    }
    await reload();
  };

  const handleEnrich = async () => {
    if (!onEnrichCompany) return;
    setEnriching(true);
    setEnrichFeedback(null);
    try {
      const result = await onEnrichCompany(data.id);
      setEnrichFeedback(enrichmentFeedbackMessage(result ? { ...result, domain: result.domain ?? domain } : null));
      await reload();
    } finally {
      setEnriching(false);
    }
  };

  const candidates: AssocCandidate[] = [
    { kind: 'company', id: data.id, label: name },
    ...data.contacts.map((c) => ({ kind: 'contact' as const, id: c.id, label: `${c.firstName || ''} ${c.lastName || ''}`.trim() || c.email })),
    ...data.deals.map((d) => ({ kind: 'deal' as const, id: d.id, label: d.title })),
  ];

  const quickActions: Array<{ id: string; label: string; icon: React.ReactNode; onClick: () => void; disabled?: boolean; title?: string }> = [
    { id: 'note', label: 'Observação', icon: <StickyNote className="w-4 h-4" />, onClick: () => openActivity('NOTE') },
    {
      id: 'email',
      label: 'E-mail',
      icon: <Mail className="w-4 h-4" />,
      onClick: () => setEmailTo({ contact: primaryContact }),
      disabled: !canSendEmail,
      title: canSendEmail ? 'Escrever e-mail' : 'Seu perfil não tem permissão para enviar e-mail do CRM.',
    },
    { id: 'call', label: 'Chamada', icon: <Phone className="w-4 h-4" />, onClick: () => openActivity('LOG', 'CALL') },
    { id: 'task', label: 'Tarefa', icon: <CheckSquare className="w-4 h-4" />, onClick: () => openActivity('TASK') },
    { id: 'meeting', label: 'Reunião', icon: <CalendarDays className="w-4 h-4" />, onClick: () => openActivity('MEETING') },
    { id: 'more', label: 'Mais', icon: <MoreHorizontal className="w-4 h-4" />, onClick: () => setMoreOpen((v) => !v) },
  ];

  const contactCard = (c: CompanyRecordContact) => (
    <div key={c.id} className="rounded-lg border border-slate-200 bg-white p-3 space-y-2 shadow-sm">
      <AssocRecordCard
        kind="contact"
        contact={c}
        canOpen={perms.canViewContacts}
        onOpen={onOpenContact}
        onEmail={() => setEmailTo({ contact: c })}
        canSendEmail={canSendEmail}
        onCopied={onShowToast}
      />
      <span
        className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-semibold border ${c.primary ? 'bg-slate-50 text-slate-700 border-slate-200' : 'bg-white text-slate-500 border-slate-200'}`}
        data-testid={c.primary ? 'company-record-contact-primary' : 'company-record-contact-associated'}
      >
        {c.primary ? 'Contato com empresa principal' : 'Contato associado'}
      </span>
    </div>
  );

  const mergeCompanies = async (keepId: string, mergeId: string) => {
    if (!f) throw new Error('Sem conexão.');
    const res = await f('/api/companies/merge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ primaryId: keepId, duplicateId: mergeId, confirmMissingCnpj: true }),
    });
    const json = (await res.json().catch(() => ({}))) as { error?: string; data?: { primaryId?: string } };
    if (!res.ok) throw new Error(json.error || 'Não foi possível mesclar as empresas.');
    const keptId = json.data?.primaryId || keepId;
    onShowToast?.('Empresas mescladas. Dá para desfazer em Unificações.');
    if (keptId !== data.id && onOpenCompany) onOpenCompany(keptId);
    else await reload();
  };
  const deleteCompany = async () => {
    if (!onDeleteCompany) return;
    const n = data.contacts.length;
    const d = data.deals.length;
    const extra = n || d ? `\n\nEla tem ${n} contato(s) e ${d} negócio(s) associados.` : '';
    if (!window.confirm(`Excluir a empresa "${name}"? Esta ação não pode ser desfeita.${extra}`)) return;
    try {
      await onDeleteCompany(data.id);
      onBack();
    } catch {
      /* a mensagem já saiu no aviso */
    }
  };

  const suggestions = data.suggestedContacts || [];
  const duplicates = data.duplicateCompanies || [];
  const canLink = Boolean(perms.canEditContacts && onUpdateContact);
  const linkSuggested = async (items: CompanyContactSuggestion<Contact>[]) => {
    if (!onUpdateContact || !items.length) return;
    setLinkingIds(items.map((x) => x.contact.id));
    let done = 0;
    try {
      for (const it of items) {
        const patch = buildSuggestedContactLinkPatch(it.contact, data, it.currentCompany);
        if (!Object.keys(patch).length) continue;
        await onUpdateContact(it.contact.id, patch);
        done++;
      }
      onShowToast?.(done > 1 ? `${done} contatos vinculados à empresa.` : done ? 'Contato vinculado à empresa.' : 'Nada a vincular.');
    } catch (err) {
      onShowToast?.(err instanceof Error ? err.message : 'Não foi possível vincular o contato.');
    } finally {
      setLinkingIds([]);
      await reload();
    }
  };
  const mergeDuplicate = async (dup: CompanyDuplicateHint) => {
    const ok = window.confirm(
      `Unificar "${dup.name}" nesta empresa?\n\nFica "${name}" (ligada ao ERP). Os ${dup.contactsCount} contato(s), negócios e atividades de "${dup.name}" passam para cá. Dá para desfazer depois.`
    );
    if (!ok) return;
    try {
      await postJson('/api/companies/merge', { primaryId: data.id, duplicateId: dup.id, confirmMissingCnpj: true }, 'Não foi possível unificar as empresas.');
      onShowToast?.(`"${dup.name}" unificada nesta empresa.`);
    } finally {
      await reload();
    }
  };
  const suggestionLabel = (it: CompanyContactSuggestion<Contact>): string => {
    if (!it.currentCompany) return 'Sem empresa';
    return `Hoje em: ${it.currentCompany.name}${it.currentCompany.base === 'SECUNDARIA' && !it.currentCompany.hasCnpj ? ' (sem CNPJ)' : ''}`;
  };
  const suggestionsPanel =
    perms.canViewContacts && (suggestions.length || duplicates.length) ? (
      <div className="rounded-lg border border-amber-200 bg-amber-50/50 p-3 space-y-2" data-testid="company-record-suggestions">
        <div className="text-xs font-semibold text-slate-800">Contatos que podem ser desta empresa</div>
        {duplicates.map((dup) => (
          <div key={dup.id} className="rounded-lg border border-amber-200 bg-white p-2.5 space-y-1.5" data-testid="company-record-duplicate">
            <div className="text-[11px] text-slate-700">
              Cadastro duplicado sem CNPJ:{' '}
              {onOpenCompany ? (
                <button type="button" onClick={() => onOpenCompany(dup.id)} className="font-semibold text-sky-700 hover:underline cursor-pointer">
                  {dup.name}
                </button>
              ) : (
                <span className="font-semibold">{dup.name}</span>
              )}{' '}
              · {dup.contactsCount} contato(s)
            </div>
            {canEdit ? (
              <button
                type="button"
                onClick={() => void mergeDuplicate(dup)}
                className="text-[11px] font-semibold px-2 py-1 rounded-md bg-[#2D3E50] text-white hover:bg-[#213343] cursor-pointer"
                data-testid="company-record-merge-duplicate"
              >
                Unificar nesta empresa
              </button>
            ) : null}
          </div>
        ))}
        {suggestions.length ? (
          <>
            <p className="text-[11px] text-slate-500">Mesmo domínio de e-mail, ainda não ligados a esta empresa.</p>
            <ul className="space-y-1.5">
              {suggestions.slice(0, 8).map((it) => (
                <li key={it.contact.id} className="rounded-lg border border-slate-200 bg-white p-2 flex items-start justify-between gap-2" data-testid="company-record-suggested-contact">
                  <div className="min-w-0 text-[11px]">
                    {perms.canViewContacts && onOpenContact ? (
                      <button type="button" onClick={() => onOpenContact(it.contact.id)} className="font-semibold text-sky-700 hover:underline text-left cursor-pointer truncate block max-w-full">
                        {`${it.contact.firstName || ''} ${it.contact.lastName || ''}`.trim() || it.contact.email}
                      </button>
                    ) : (
                      <span className="font-semibold text-slate-800">{`${it.contact.firstName || ''} ${it.contact.lastName || ''}`.trim() || it.contact.email}</span>
                    )}
                    <div className="text-slate-500 truncate">{it.contact.email}</div>
                    <div className="text-slate-400 truncate">{suggestionLabel(it)}</div>
                  </div>
                  {canLink ? (
                    <button
                      type="button"
                      disabled={linkingIds.length > 0}
                      onClick={() => void linkSuggested([it])}
                      className="shrink-0 text-[11px] font-semibold px-2 py-1 rounded-md border border-slate-300 text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
                      data-testid="company-record-link-contact"
                    >
                      {linkingIds.includes(it.contact.id) ? 'Vinculando...' : 'Vincular'}
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
            {canLink && suggestions.length > 1 ? (
              <button
                type="button"
                disabled={linkingIds.length > 0}
                onClick={() => {
                  if (window.confirm(`Vincular ${suggestions.length} contato(s) a "${name}"?`)) void linkSuggested(suggestions);
                }}
                className="text-[11px] font-semibold text-sky-700 hover:underline cursor-pointer disabled:opacity-50"
                data-testid="company-record-link-all"
              >
                Vincular todos ({suggestions.length})
              </button>
            ) : null}
          </>
        ) : null}
      </div>
    ) : null;
  const dealCard = (d: CompanyRecordDeal) => <AssocRecordCard key={d.id} kind="deal" deal={d} canOpen={perms.canViewDeals} onOpen={onOpenDeal} />;
  const ticketCard = (t: CompanyRecordTicket) => (
    <div key={t.id} className="rounded-md border border-slate-200 p-2 space-y-0.5" data-testid="company-record-ticket">
      {onOpenTicket ? (
        <button type="button" onClick={() => onOpenTicket(t.id)} className="text-xs font-semibold text-sky-700 hover:underline text-left cursor-pointer break-words">
          {t.key} · {t.subject}
        </button>
      ) : (
        <div className="text-xs font-semibold text-slate-800 break-words">
          {t.key} · {t.subject}
        </div>
      )}
      <div className="text-[11px] text-slate-500">
        {TICKET_STATUS_LABEL[t.status] || t.status} · {formatDateTimeBR(t.createdAt)}
      </div>
    </div>
  );

  const assocSection = (opts: {
    id: 'contacts' | 'deals' | 'tickets';
    title: string;
    count: number;
    empty: string;
    canAdd: boolean;
    onAdd?: () => void;
    children: React.ReactNode;
    viewAllLabel: string;
  }) => (
    <div className={`${PANEL} p-3 space-y-2`} data-testid={`company-record-${opts.id}`}>
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold text-slate-800">
          {opts.title} ({opts.count})
        </span>
        {opts.canAdd && opts.onAdd ? (
          <button type="button" onClick={opts.onAdd} className="text-[11px] font-semibold text-accent hover:underline cursor-pointer" data-testid={`company-record-add-${opts.id}`}>
            + Adicionar
          </button>
        ) : null}
      </div>
      {opts.count === 0 ? <p className="text-[11px] text-slate-500">{opts.empty}</p> : opts.children}
      {opts.count > 0 ? (
        <button type="button" onClick={() => setViewAll(opts.id)} className="text-[11px] font-semibold text-sky-700 hover:underline cursor-pointer">
          {opts.viewAllLabel}
        </button>
      ) : null}
    </div>
  );

  const ownerSelectOptions = Array.from(new Set([companyOwner(data), ...ownerOptions].filter(Boolean))).map((o) => ({ value: o, label: o }));
  const streetLine = [[companyProp(data, 'street'), companyProp(data, 'number')].filter(Boolean).join(', '), companyProp(data, 'complement'), companyProp(data, 'neighborhood')]
    .filter(Boolean)
    .join(' - ');
  const linkedin = companyProp(data, 'linkedin') || companyProp(data, 'linkedinUrl');
  const linkedinHref = /^https:\/\/([a-z]{2,3}\.)?linkedin\.com\//i.test(linkedin) ? linkedin : null;
  const website = companyWebsite(data);
  const emailContact = emailTo?.contact || null;
  const emailContactList = emailContact ? contactEmailList(emailContact) : [];
  const defaultTo = emailContactList[0] || companyEmail || '';

  return (
    <div className="flex flex-col h-full min-h-[calc(100vh-56px)] bg-[#f5f8fa] pb-20" data-testid="company-record-page" data-company-id={data.id}>
      <div className="flex items-center justify-between gap-2 px-4 py-2 border-b border-slate-200 bg-white">
        <button type="button" onClick={onBack} className="inline-flex items-center gap-1 text-xs font-semibold text-sky-700 hover:underline cursor-pointer" data-testid="company-record-back">
          <ArrowLeft className="w-3.5 h-3.5" /> Empresas
        </button>
        <div className="flex items-center gap-2 min-w-0">
          <div className="text-xs font-semibold text-slate-500 truncate">{name}</div>
          <RecordActionsMenu
            testId="company-record-actions"
            canMerge={Boolean(perms.canMerge)}
            canDelete={Boolean(perms.canDelete && onDeleteCompany)}
            onMerge={() => setMergeOpen(true)}
            onDelete={() => void deleteCompany()}
          />
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 flex-1 min-h-0">
        {/* ESQUERDA */}
        <aside className="lg:col-span-3 border-r border-slate-200 bg-white overflow-y-auto p-4 space-y-4" data-testid="company-record-left">
          <div className="space-y-2">
            <div className="flex items-start gap-3">
              <div className="w-12 h-12 rounded-lg bg-[#1e293b] text-white font-semibold flex items-center justify-center text-sm shrink-0" aria-hidden="true">
                {companyInitials(name)}
              </div>
              <div className="min-w-0">
                <h1 className="text-base font-semibold text-slate-900 break-words" data-testid="company-record-name">
                  {name}
                </h1>
                <div className="flex items-center gap-1.5 mt-0.5 min-w-0">
                  {domain && domainHref ? (
                    <>
                      <a href={domainHref} target="_blank" rel="noopener noreferrer" className="text-xs font-semibold text-sky-700 hover:underline break-all inline-flex items-center gap-1" data-testid="company-record-domain">
                        {domain}
                        <ExternalLink className="w-3 h-3" />
                      </a>
                      <CopyButton value={domain} title="Copiar domínio" testId="company-record-copy-domain" onCopied={onShowToast} successMessage="Domínio copiado." />
                    </>
                  ) : (
                    <span className="text-xs font-semibold text-slate-400" data-testid="company-record-domain">
                      Sem domínio
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap gap-1 mt-1.5">
                  {data.icpTier ? getIcpTierBadge(data.icpTier) : null}
                  {data.isTargetAccount ? (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-orange-50 text-accent border border-orange-200">Conta alvo ABM</span>
                  ) : null}
                </div>
              </div>
            </div>

            <div className="relative grid grid-cols-6 gap-1 pt-2" data-testid="company-record-quick-actions">
              {quickActions.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  onClick={a.onClick}
                  disabled={a.disabled}
                  title={a.title || a.label}
                  className="flex flex-col items-center gap-1 text-[10px] font-semibold text-slate-600 hover:text-slate-900 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  data-testid={`company-quick-${a.id}`}
                >
                  <span className="w-8 h-8 rounded-full border border-slate-300 bg-white flex items-center justify-center">{a.icon}</span>
                  {a.label}
                </button>
              ))}
              {moreOpen ? (
                <MoreActivitiesMenu
                  stretch
                  onPick={(id) => (id === 'MEETING' ? openActivity('MEETING') : openActivity('LOG', id))}
                  onClose={() => setMoreOpen(false)}
                  extra={[
                    ...(onEnrichCompany && canEdit ? [{ id: 'enrich', label: 'Enriquecer (Smart Data)', onClick: () => { setMoreOpen(false); void handleEnrich(); } }] : []),
                  ]}
                />
              ) : null}
            </div>

            {onEnrichCompany && canEdit ? (
              <button
                type="button"
                onClick={() => void handleEnrich()}
                disabled={enriching}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-accent hover:bg-accent-hover text-white text-xs font-semibold transition disabled:opacity-50 cursor-pointer"
                data-testid="company-record-enrich"
              >
                <Sparkles className="w-3.5 h-3.5" />
                {enriching ? 'Enriquecendo...' : 'Enriquecer'}
              </button>
            ) : null}
            {enrichFeedback ? (
              <div className="p-2 rounded-lg bg-emerald-50 border border-emerald-200 text-[11px] text-emerald-800 font-semibold">{enrichFeedback}</div>
            ) : null}
          </div>

          <div className="border-t border-slate-100 pt-3 space-y-2" data-testid="company-record-about">
            <button type="button" onClick={() => setAboutOpen((v) => !v)} className="inline-flex items-center gap-1 text-xs font-semibold text-slate-800 cursor-pointer">
              {aboutOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
              Sobre essa Empresa
            </button>
            {aboutOpen ? (
              <div className="space-y-2">
                <DealInlineProperty fieldKey="name" label="Nome da empresa" displayValue={data.name || '--'} editValue={data.name || ''} readOnly={!canEdit} onSave={(v) => saveField({ name: v.trim() || data.name })} />
                <DealInlineProperty fieldKey="cnpj" label="CNPJ" displayValue={data.cnpj || '--'} editValue={data.cnpj || ''} readOnly={!canEdit} onSave={(v) => saveField({ cnpj: v.trim() || null })} />
                <DealInlineProperty fieldKey="domain" label="Nome de domínio" displayValue={domain || '--'} editValue={domain} readOnly={!canEdit} onSave={(v) => saveField({ domain: v.trim().toLowerCase() || null })} />
                <InlinePhoneField label="Telefone" testId="company-record-phone" value={companyProp(data, 'phone')} readOnly={!canEdit} onSave={saveCustom('phone')} />
                <DealInlineProperty
                  fieldKey="emailComercial"
                  label="E-mail principal"
                  displayValue={companyEmail || '--'}
                  editValue={companyProp(data, 'emailComercial') || companyEmail}
                  readOnly={!canEdit}
                  onSave={saveCustom('emailComercial', (v) => (v && !EMAIL_RE.test(v) ? 'E-mail em formato inválido.' : null))}
                />
                <DealInlineProperty fieldKey="street" label="Endereço" displayValue={streetLine || '--'} editValue={companyProp(data, 'street')} readOnly={!canEdit} onSave={saveCustom('street')} />
                <DealInlineProperty fieldKey="city" label="Cidade" displayValue={data.city || '--'} editValue={data.city || ''} readOnly={!canEdit} onSave={(v) => saveField({ city: v.trim() || null })} />
                <DealInlineProperty fieldKey="state" label="Estado" displayValue={data.state || '--'} editValue={data.state || ''} readOnly={!canEdit} onSave={(v) => saveField({ state: v.trim().toUpperCase().slice(0, 2) || null })} />
                <DealInlineProperty
                  fieldKey="ownerName"
                  label="Proprietário da empresa"
                  displayValue={companyOwner(data) || '--'}
                  editValue={companyOwner(data)}
                  kind={ownerSelectOptions.length ? 'select' : 'text'}
                  options={ownerSelectOptions}
                  readOnly={!canEdit}
                  onSave={(v) => saveField({ ownerName: v.trim() })}
                />
                <DealInlineProperty
                  fieldKey="icpTier"
                  label="ICP"
                  displayValue={ICP_LABEL[String(data.icpTier || '')] || '--'}
                  editValue={String(data.icpTier || '')}
                  kind="select"
                  options={[{ value: '', label: 'Sem ICP' }, ...Object.entries(ICP_LABEL).map(([value, label]) => ({ value, label }))]}
                  readOnly={!canEdit}
                  onSave={(v) => saveField({ icpTier: v || null })}
                />
                <DealInlineProperty fieldKey="industry" label="Setor" displayValue={data.industry || '--'} editValue={data.industry || ''} readOnly={!canEdit} onSave={(v) => saveField({ industry: v.trim() || null })} />
                <DealInlineProperty fieldKey="brands" label="Marcas" displayValue={companyProp(data, 'brands') || '--'} editValue={companyProp(data, 'brands')} readOnly={!canEdit} onSave={saveCustom('brands')} />
                <DealInlineProperty fieldKey="size" label="Nº de funcionários" displayValue={data.size || '--'} editValue={data.size || ''} readOnly={!canEdit} onSave={(v) => saveField({ size: v.trim() || null })} />
                <DealInlineProperty
                  fieldKey="linkedin"
                  label="Página da empresa no LinkedIn"
                  displayValue={linkedin || '--'}
                  editValue={linkedin}
                  href={linkedinHref}
                  readOnly={!canEdit}
                  onSave={saveCustom('linkedin', (v) => (v && !/^https:\/\/([a-z]{2,3}\.)?linkedin\.com\//i.test(v) ? 'Use o endereço https://linkedin.com/... da empresa.' : null))}
                />
                <DealInlineProperty fieldKey="website" label="URL do site" displayValue={website || '--'} editValue={companyProp(data, 'website')} href={website} readOnly={!canEdit} onSave={saveCustom('website', (v) => (v && !/^(https?:\/\/)?[a-z0-9.-]+\.[a-z]{2,}(\/\S*)?$/i.test(v) ? 'Endereço de site inválido.' : null))} />
                <DealInlineProperty fieldKey="description" label="Sobre nós" kind="textarea" displayValue={companyProp(data, 'description') || '--'} editValue={companyProp(data, 'description')} readOnly={!canEdit} onSave={saveCustom('description')} />
                <DealInlineProperty fieldKey="taxRegime" label="Regime fiscal" displayValue={companyProp(data, 'taxRegime') || '--'} editValue={companyProp(data, 'taxRegime')} readOnly={!canEdit} onSave={saveCustom('taxRegime')} />
                {data.parentCompany ? (
                  <div>
                    <div className="text-[11px] font-semibold text-slate-500">Empresa principal</div>
                    <button type="button" onClick={() => onOpenCompany?.(data.parentCompany!.id)} className="text-xs font-semibold text-sky-700 hover:underline cursor-pointer" data-testid="company-record-parent">
                      {data.parentCompany.name}
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
          <CompanyMergesPanel companyId={data.id} fetcher={f} onShowToast={onShowToast} onChanged={() => void reload()} />
        </aside>

        {/* CENTRO */}
        <section className="lg:col-span-6 overflow-y-auto p-4 space-y-3" data-testid="company-record-center">
          <div className={PANEL}>
            <div className="flex items-center gap-1 px-3 pt-2 border-b border-slate-100">
              {(
                [
                  { id: 'OVERVIEW', label: 'Visão geral' },
                  { id: 'ACTIVITIES', label: 'Atividades' },
                  { id: 'INTELLIGENCE', label: 'Inteligência' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setCenterTab(tab.id)}
                  className={`px-3 py-2 text-xs font-semibold border-b-2 cursor-pointer ${
                    centerTab === tab.id ? 'border-accent text-accent' : 'border-transparent text-slate-500 hover:text-slate-800'
                  }`}
                  data-testid={`company-center-tab-${tab.id}`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {centerTab === 'OVERVIEW' ? (
              <div className="p-4 space-y-4" data-testid="company-record-overview">
                <div className="grid grid-cols-2 md:grid-cols-4 gap-2" data-testid="company-record-summary">
                  {[
                    { label: 'Contatos', value: String(data.contacts.length) },
                    { label: 'Negócios abertos', value: `${openDeals.length} · ${formatBRL(openValue)}` },
                    { label: 'Completude', value: `${data.completenessScore ?? 0}%` },
                    { label: 'Última atividade', value: data.lastActivityAt ? formatDateTimeBR(data.lastActivityAt) : '--' },
                  ].map((k) => (
                    <div key={k.label} className="rounded-lg border border-slate-200 p-2.5">
                      <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">{k.label}</div>
                      <div className="text-xs font-semibold text-slate-900 mt-0.5">{k.value}</div>
                    </div>
                  ))}
                </div>
                {data.completenessDetail?.missingFields?.length ? (
                  <p className="text-[11px] text-slate-500" data-testid="company-record-missing">
                    Falta preencher: {data.completenessDetail.missingFields.slice(0, 6).join(', ')}.
                  </p>
                ) : null}
                <div className="rounded-lg border border-slate-200 p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-800">Atividades recentes</span>
                    <button type="button" onClick={() => setCenterTab('ACTIVITIES')} className="text-[11px] font-semibold text-sky-700 hover:underline cursor-pointer">
                      Ver todas
                    </button>
                  </div>
                  <RecordRecentActivities items={activityItems} now={now} testIdPrefix="company" onToggleTask={toggleTask} emailActions={emailActions} />
                </div>
                <HubSpotRecordTasksSection
                  companyId={data.id}
                  contactId={primaryContact?.id}
                  defaultAssignee={companyOwner(data) || currentUserName || 'Marcelo Lopes Mira'}
                  initialTasks={data.tasks}
                  onTasksChanged={() => void reload()}
                />
                <CrmRecordAuditHistory entityType="COMPANY" entityId={data.id} refreshKey={data} />
              </div>
            ) : centerTab === 'ACTIVITIES' ? (
              <RecordActivityFeed items={activityItems} now={now} testIdPrefix="company" onToggleTask={toggleTask} emailActions={emailActions} />
            ) : (
              <div className="p-4 space-y-3 text-xs" data-testid="company-record-intelligence">
                <p className="font-semibold text-slate-700">Inteligência da empresa</p>
                <p className="text-slate-500">
                  {data.contacts.length} contato(s) · {data.deals.length} negócio(s), {openDeals.length} aberto(s) ({formatBRL(openValue)}) · Completude {data.completenessScore ?? 0}%
                  {data.enrichedAt ? ` · Enriquecida em ${formatDateTimeBR(data.enrichedAt)}` : ''}.
                </p>
                <button
                  type="button"
                  onClick={() => askAssistant({ kind: 'company', id: data.id, name }, 'Resuma o relacionamento com esta empresa: contatos, negócios abertos, últimas atividades e a próxima ação recomendada.')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                  data-testid="company-record-ask-summary"
                >
                  <Sparkles className="w-3.5 h-3.5 text-accent" /> Resumir com o Assistente de IA
                </button>
              </div>
            )}
          </div>
        </section>

        {/* DIREITA */}
        <aside className="lg:col-span-3 min-w-0 border-l border-slate-200 bg-white overflow-y-auto p-3 space-y-3" data-testid="company-record-right">
          {perms.canViewContacts
            ? assocSection({
                id: 'contacts',
                title: 'Contatos',
                count: data.contacts.length,
                empty: 'Nenhum contato associado.',
                canAdd: Boolean(perms.canEditContacts && onUpdateContact),
                onAdd: () => setAssocPicker('contacts'),
                viewAllLabel: 'Exibir todos os contatos associados',
                children: data.contacts.slice(0, 3).map(contactCard),
              })
            : null}
          {suggestionsPanel}
          {perms.canViewDeals
            ? assocSection({
                id: 'deals',
                title: 'Negócios',
                count: data.deals.length,
                empty: 'Nenhum negócio associado.',
                canAdd: Boolean(perms.canEditDeals && onUpdateDeal),
                onAdd: () => setAssocPicker('deals'),
                viewAllLabel: 'Exibir todos os negócios',
                children: data.deals.slice(0, 3).map(dealCard),
              })
            : null}
          {perms.canViewTickets
            ? assocSection({
                id: 'tickets',
                title: 'Tickets',
                count: tickets.length,
                empty: 'Nenhum ticket desta empresa.',
                canAdd: false,
                viewAllLabel: 'Exibir todos os tickets',
                children: tickets.slice(0, 3).map(ticketCard),
              })
            : null}
        </aside>
      </div>

      <RecordAskAiBar context={{ kind: 'company', id: data.id, name }} testId="company-record-ask-ai" />

      {emailTo ? (
        <div className="fixed inset-0 z-[70] bg-slate-900/40 flex items-start justify-center overflow-y-auto p-4" data-testid="company-record-email-composer">
          <div className="w-full max-w-3xl bg-white rounded-2xl shadow-2xl p-3 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-700">E-mail para {emailContact ? `${emailContact.firstName || ''} ${emailContact.lastName || ''}`.trim() || defaultTo : name}</span>
              <button type="button" onClick={() => setEmailTo(null)} className="text-xs font-semibold text-slate-500 hover:text-slate-900 cursor-pointer">
                Fechar
              </button>
            </div>
            <HubSpotCardEmailComposer
              primaryContact={emailContact}
              company={data}
              linkedContacts={data.contacts}
              allContacts={contacts}
              onSent={() => {
                void reload();
                void loadEmails();
              }}
              whenOutlookReady={
                <CrmEmailComposerModal
                  record={{ companyId: data.id, contactId: emailContact?.id || null }}
                  recordKind="company"
                  defaultTo={defaultTo}
                  suggestions={[...emailContactList.slice(1), ...(companyEmail && companyEmail !== defaultTo ? [companyEmail] : [])]}
                  recordLabel={name}
                  contact={emailContact ? { id: emailContact.id, email: emailContactList[0] || '', firstName: emailContact.firstName, lastName: emailContact.lastName, companyId: emailContact.companyId } : null}
                  company={{ id: data.id, name: data.name, domain: data.domain }}
                  associatedContacts={data.contacts}
                  canSendEmail={canSendEmail}
                  initialSubject={emailDraft?.subject}
                  initialBodyHtml={emailDraft?.bodyHtml}
                  initialTo={emailDraft?.to ?? undefined}
                  onClose={() => { setEmailTo(null); setEmailDraft(null); }}
                  onSent={(result) => {
                    void loadEmails();
                    if (!result?.fallback) { setEmailTo(null); setEmailDraft(null); }
                  }}
                />
              }
            />
          </div>
        </div>
      ) : null}

      {mergeOpen ? (
        <MergeRecordModal kind="company" current={data} candidates={companies || []} onConfirm={mergeCompanies} onClose={() => setMergeOpen(false)} />
      ) : null}

      {assocPicker ? (
        <AssociationSidePanel
          key={assocPicker}
          kind={assocPicker}
          associatedIds={assocPicker === 'contacts' ? data.contacts.map((c) => c.id) : data.deals.map((d) => d.id)}
          canCreate={assocPicker === 'contacts' ? canCreateContact && Boolean(perms.canEditContacts) : false}
          createDefaults={assocPicker === 'contacts' ? { companyId: data.id } : undefined}
          currentUserName={currentUserName}
          onSave={(ids) => saveAssociations(assocPicker, ids)}
          onClose={() => setAssocPicker(null)}
          onToast={onShowToast}
          fetcher={fetcher}
          companies={companies}
        />
      ) : null}

      {viewAll ? (
        <AssociatedRecordsListPanel
          title={viewAll === 'contacts' ? 'Contatos associados' : viewAll === 'deals' ? 'Negócios associados' : 'Tickets da empresa'}
          countLabel={viewAll === 'contacts' ? `${data.contacts.length} contato(s)` : viewAll === 'deals' ? `${data.deals.length} negócio(s)` : `${tickets.length} ticket(s)`}
          testId={`company-record-viewall-${viewAll}`}
          items={
            viewAll === 'contacts'
              ? data.contacts.map((c) => ({ id: c.id, searchText: `${c.firstName || ''} ${c.lastName || ''} ${c.email || ''}`, content: contactCard(c) }))
              : viewAll === 'deals'
                ? data.deals.map((d) => ({ id: d.id, searchText: d.title, content: dealCard(d) }))
                : tickets.map((t) => ({ id: t.id, searchText: `${t.key} ${t.subject}`, content: ticketCard(t) }))
          }
          onClose={() => setViewAll(null)}
        />
      ) : null}

      {activityWin
        ? (() => {
            const common = {
              recordChip: name,
              candidates,
              initialAssoc: { contactId: primaryContact?.id || null, companyId: data.id, dealId: null },
              minimized: activityMin,
              onMinimize: setActivityMin,
              onClose: () => setActivityWin(null),
              currentUserName,
              now,
            };
            if (activityWin.kind === 'NOTE') return <NoteWindow key={activityWin.seq} {...common} onCreateNote={createTimelineActivity} onCreateTask={createTask} />;
            if (activityWin.kind === 'TASK') return <TaskWindow key={activityWin.seq} {...common} onCreateTask={createTask} assignees={ownerOptions} />;
            if (activityWin.kind === 'MEETING')
              return (
                <MeetingSchedulerModal
                  key={activityWin.seq}
                  {...common}
                  agenda={agenda}
                  hosts={ownerOptions}
                  defaultTitle={`Reunião com ${name}`}
                  defaultAttendees={primaryContact ? contactEmailList(primaryContact).slice(0, 1) : []}
                  onSchedule={createTimelineActivity}
                />
              );
            return <LogActivityWindow key={activityWin.seq} {...common} optionId={activityWin.option || 'CALL'} onCreateLog={createTimelineActivity} />;
          })()
        : null}
    </div>
  );
}

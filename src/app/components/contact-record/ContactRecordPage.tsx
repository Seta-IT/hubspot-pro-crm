'use client';
// ============================================================================
// STI-hub — página completa do contato (estilo HubSpot), 3 colunas:
//  esquerda: card do contato, ações rápidas, Enriquecer, "Sobre esse Contato" (edição
//            inline + formulário ABM completo) e "Dados Cadastrais, Papel ABM & Smart Data";
//  centro:   Visão geral (Next Best Action, Lead Score, Completude) / Atividades
//            (abas, busca, filtros, mês, "Vencido") / Inteligência;
//  direita:  Empresas (N) e Negócios (N) com "+ Adicionar" e "Exibir todos".
// Dados: GET /api/contacts/:id/record (RBAC crm.contacts + carteira no servidor).
// ============================================================================
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  CalendarDays,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Mail,
  MoreHorizontal,
  Pencil,
  Phone,
  Search,
  Sparkles,
  StickyNote,
} from 'lucide-react';
import type { Company, Contact, CrmTask, Deal } from '../../../db/types';
import AssocRecordCard, { CopyButton } from '../AssocRecordCard';
import AssociationSidePanel from '../AssociationSidePanel';
import AssociatedRecordsListPanel from '../AssociatedRecordsListPanel';
import DealInlineProperty from '../DealInlineProperty';
import CrmRecordAuditHistory from '../CrmRecordAuditHistory';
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
import { agendaFromSources, type AgendaItem, type MoreOptionId } from '../../lib/activity-composer';
import { buildDealAssociationPatch, type AssociationKind } from '../../lib/association-panel';
import {
  ACTIVITY_TABS,
  buildActivityTimeline,
  buildContactCompanyAssociationPatch,
  buildContactEmailsPatch,
  contactEmailList,
  contactInitials,
  enrichmentFeedbackMessage,
  mergeContactDetailWithListed,
  toActivityItems,
  type ActivityDateRange,
  type ActivityItem,
  type ActivityTab,
} from '../../lib/contact-record';
import { formatDateTimeBR, getBuyingRoleBadge, getLifecycleBadge } from '../ui-helpers';
import {
  ContactAbmEditForm,
  ContactEmailsEditor,
  ContactInsightCards,
  ContactSmartDataSection,
  InlinePhoneField,
  type DetailedContactResponse,
} from './ContactRecordSections';

export type ContactRecordCompany = Company & { primary?: boolean };
export type ContactRecordDeal = Deal & { stageName?: string | null };

export interface ContactRecordPermissions {
  canEdit: boolean;
  canDelete: boolean;
  canViewCompanies: boolean;
  canViewDeals: boolean;
  canEditCompanies?: boolean;
  canEditDeals?: boolean;
}

export interface ContactRecordData extends DetailedContactResponse {
  companies: ContactRecordCompany[];
  deals: ContactRecordDeal[];
  tasks?: CrmTask[];
  permissions: ContactRecordPermissions;
}

export type ContactRecordLoad =
  | { state: 'loading' }
  | { state: 'ready'; data: ContactRecordData }
  | { state: 'forbidden' }
  | { state: 'not_found' }
  | { state: 'error'; message: string };

/** Lê a resposta de GET /api/contacts/:id/record (403/404 viram estados próprios). */
export function parseContactRecordResponse(status: number, json: unknown): ContactRecordLoad {
  if (status === 403) return { state: 'forbidden' };
  if (status === 404) return { state: 'not_found' };
  const data = (json as { data?: ContactRecordData } | null)?.data;
  if (status >= 200 && status < 300 && data && typeof data.id === 'string') return { state: 'ready', data };
  const err = (json as { error?: string } | null)?.error;
  return { state: 'error', message: err || 'Não foi possível carregar o contato.' };
}

export interface ContactRecordPageProps {
  contactId: string;
  contacts?: Contact[];
  companies?: Company[];
  currentUserName?: string | null;
  ownerOptions?: string[];
  canSendEmail?: boolean;
  canCreateCompany?: boolean;
  onBack: () => void;
  onOpenCompany?: (id: string) => void;
  onOpenDeal?: (id: string) => void;
  onUpdateContact: (contactId: string, patch: Record<string, unknown>) => Promise<void>;
  onDeleteContact: (contactId: string) => Promise<void>;
  onUpdateDeal?: (dealId: string, patch: Record<string, unknown>, options?: { silent?: boolean }) => Promise<void>;
  onEnrichContact?: (contactId: string) => Promise<{ fieldsUpdated: string[]; domain: string | null; source: string | null } | null>;
  contactUsage?: (contact: { id: string }) => { inUse: boolean; usageText: string };
  onShowToast?: (msg: string) => void;
  /** Testes / screenshot: dados prontos e fetch injetável (sem rede). */
  initialData?: ContactRecordData;
  initialCenterTab?: CenterTab;
  initialEmails?: TimelineEmailView[];
  fetcher?: typeof fetch;
  now?: Date;
}

type CenterTab = 'OVERVIEW' | 'ACTIVITIES' | 'INTELLIGENCE';
type ActivityWin = { kind: 'NOTE' | 'TASK' | 'LOG' | 'MEETING'; option?: MoreOptionId; seq: number };

const PANEL = 'bg-white rounded-lg border border-slate-200';

function propStr(cp: Record<string, unknown> | null | undefined, key: string): string {
  const v = cp?.[key];
  return v === null || v === undefined ? '' : String(v);
}

export default function ContactRecordPage(props: ContactRecordPageProps) {
  const {
    contactId,
    contacts = [],
    companies = [],
    currentUserName,
    ownerOptions = [],
    canSendEmail = false,
    canCreateCompany = false,
    onBack,
    onOpenCompany,
    onOpenDeal,
    onUpdateContact,
    onDeleteContact,
    onUpdateDeal,
    onEnrichContact,
    contactUsage,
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
  const [load, setLoad] = useState<ContactRecordLoad>(initialData ? { state: 'ready', data: initialData } : { state: 'loading' });
  const [emails, setEmails] = useState<TimelineEmailView[]>(initialEmails || []);
  const [centerTab, setCenterTab] = useState<CenterTab>(initialCenterTab);
  const [activityTab, setActivityTab] = useState<ActivityTab>('ALL');
  const [activityType, setActivityType] = useState<ActivityTab>('ALL');
  const [activityRange, setActivityRange] = useState<ActivityDateRange>('ANY');
  const [activitySearch, setActivitySearch] = useState('');
  const [collapsed, setCollapsed] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(true);
  const [abmEditing, setAbmEditing] = useState(false);
  const [emailOpen, setEmailOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [activityWin, setActivityWin] = useState<ActivityWin | null>(null);
  const [activityMin, setActivityMin] = useState(false);
  const [agenda, setAgenda] = useState<AgendaItem[]>([]);
  const [assocPicker, setAssocPicker] = useState<AssociationKind | null>(null);
  const [viewAll, setViewAll] = useState<'companies' | 'deals' | null>(null);
  const [enriching, setEnriching] = useState(false);
  const [enrichFeedback, setEnrichFeedback] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!f) return;
    try {
      const res = await f(`/api/contacts/${encodeURIComponent(contactId)}/record`, { cache: 'no-store' });
      const json = await res.json().catch(() => null);
      setLoad(parseContactRecordResponse(res.status, json));
    } catch {
      setLoad({ state: 'error', message: 'Não foi possível carregar o contato.' });
    }
  }, [f, contactId]);

  const loadEmails = useCallback(async () => {
    const r = await mailboxApi<TimelineEmailView[]>(`/timeline?contactId=${encodeURIComponent(contactId)}`);
    if (r.ok) setEmails(r.data || []);
  }, [contactId]);

  useEffect(() => {
    if (initialData) return;
    setLoad({ state: 'loading' });
    void reload();
    void loadEmails();
  }, [initialData, reload, loadEmails]);

  // Agenda da semana para a Reunião (mesma fonte da ficha do negócio).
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

  const listed = useMemo(() => contacts.find((c) => c.id === contactId) || null, [contacts, contactId]);
  const data: ContactRecordData | null = useMemo(() => {
    if (load.state !== 'ready') return null;
    return mergeContactDetailWithListed(load.data, listed);
  }, [load, listed]);

  const activityItems: ActivityItem[] = useMemo(
    () => (data ? toActivityItems({ timeline: data.timeline, tasks: data.tasks, emails, now }) : []),
    [data, emails, now]
  );
  const timeline = useMemo(
    () => buildActivityTimeline(activityItems, { tab: activityTab, type: activityType, search: activitySearch, range: activityRange, now }),
    [activityItems, activityTab, activityType, activitySearch, activityRange, now]
  );

  if (load.state === 'loading') {
    return (
      <div className="p-6 space-y-4 animate-pulse" data-testid="contact-record-loading">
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
        ? 'Seu perfil não tem permissão para abrir este contato.'
        : load.state === 'not_found'
          ? 'Contato não encontrado ou fora da sua carteira.'
          : load.state === 'error'
            ? load.message
            : '';
    return (
      <div className="p-6" data-testid="contact-record-blocked" data-state={load.state}>
        <button type="button" onClick={onBack} className="inline-flex items-center gap-1 text-xs font-semibold text-sky-700 hover:underline cursor-pointer">
          <ArrowLeft className="w-3.5 h-3.5" /> Contatos
        </button>
        <p className="mt-4 text-sm font-semibold text-slate-700">{msg}</p>
      </div>
    );
  }

  const perms = data.permissions;
  const canEdit = perms.canEdit;
  const name = `${data.firstName || ''} ${data.lastName || ''}`.trim() || 'Contato';
  const emailList = contactEmailList(data);
  const primaryEmail = emailList[0] || '';
  const primaryCompany = data.companies.find((c) => c.primary) || data.company || null;
  const usage = contactUsage ? contactUsage(data) : { inUse: false, usageText: '' };
  const presentedContact: Contact = { ...data, email: primaryEmail };
  const linkedContacts = data.companyId ? contacts.filter((c) => c.companyId === data.companyId && c.id !== data.id) : [];

  const saveField = async (patch: Record<string, unknown>) => {
    if (!canEdit) throw new Error('Seu perfil não pode editar este contato.');
    await onUpdateContact(data.id, patch);
    await reload();
  };
  const saveCustom = (key: string) => async (next: string) =>
    saveField({ customProperties: { ...(data.customProperties || {}), [key]: next.trim() || null } });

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
    await postJson('/api/timeline', { ...payload, contactId: payload.contactId || data.id }, 'Não foi possível registrar a atividade.');
    onShowToast?.('Atividade registrada na linha do tempo do contato.');
    await reload();
  };
  const createTask = async (payload: TaskPayload) => {
    await postJson('/api/tasks', { ...payload, contactId: payload.contactId || data.id }, 'Não foi possível criar a tarefa.');
    onShowToast?.('Tarefa criada.');
    await reload();
  };

  const saveAssociations = async (kind: AssociationKind, ids: string[]) => {
    if (!ids.length) return;
    if (kind === 'companies') {
      if (!canEdit) throw new Error('Seu perfil não pode editar este contato.');
      await onUpdateContact(data.id, buildContactCompanyAssociationPatch(data, ids));
      onShowToast?.(ids.length > 1 ? `${ids.length} empresas associadas ao contato.` : 'Empresa associada ao contato.');
    } else if (kind === 'deals') {
      if (!onUpdateDeal || !perms.canEditDeals) throw new Error('Seu perfil não pode editar negócios.');
      for (const dealId of ids) {
        const deal = data.deals.find((d) => d.id === dealId) || ({ id: dealId, contactId: null, customProperties: {} } as unknown as Deal);
        await onUpdateDeal(dealId, buildDealAssociationPatch(deal, 'contacts', [data.id]), { silent: true });
      }
      onShowToast?.(ids.length > 1 ? `${ids.length} negócios associados ao contato.` : 'Negócio associado ao contato.');
    }
    await reload();
  };

  const handleEnrich = async () => {
    if (!onEnrichContact) return;
    setEnriching(true);
    setEnrichFeedback(null);
    try {
      const result = await onEnrichContact(data.id);
      setEnrichFeedback(enrichmentFeedbackMessage(result));
      await reload();
    } finally {
      setEnriching(false);
    }
  };

  const candidates: AssocCandidate[] = [
    { kind: 'contact', id: data.id, label: name },
    ...data.companies.map((c) => ({ kind: 'company' as const, id: c.id, label: c.name })),
    ...data.deals.map((d) => ({ kind: 'deal' as const, id: d.id, label: d.title })),
  ];

  const quickActions: Array<{ id: string; label: string; icon: React.ReactNode; onClick: () => void; disabled?: boolean; title?: string }> = [
    { id: 'note', label: 'Observação', icon: <StickyNote className="w-4 h-4" />, onClick: () => openActivity('NOTE') },
    {
      id: 'email',
      label: 'E-mail',
      icon: <Mail className="w-4 h-4" />,
      onClick: () => setEmailOpen(true),
      disabled: !canSendEmail,
      title: canSendEmail ? 'Escrever e-mail' : 'Seu perfil não tem permissão para enviar e-mail do CRM.',
    },
    { id: 'call', label: 'Chamada', icon: <Phone className="w-4 h-4" />, onClick: () => openActivity('LOG', 'CALL') },
    { id: 'task', label: 'Tarefa', icon: <CheckSquare className="w-4 h-4" />, onClick: () => openActivity('TASK') },
    { id: 'meeting', label: 'Reunião', icon: <CalendarDays className="w-4 h-4" />, onClick: () => openActivity('MEETING') },
    { id: 'more', label: 'Mais', icon: <MoreHorizontal className="w-4 h-4" />, onClick: () => setMoreOpen((v) => !v) },
  ];

  const companyCard = (c: ContactRecordCompany) => (
    <div key={c.id} className="rounded-md border border-slate-200 p-2 space-y-1">
      {c.primary ? (
        <span className="inline-block px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px] font-semibold" data-testid="contact-record-company-primary">
          Principal
        </span>
      ) : null}
      <AssocRecordCard kind="company" company={c} canOpen={perms.canViewCompanies} onOpen={onOpenCompany} isPrimary={c.primary} onCopied={onShowToast} />
    </div>
  );
  const dealCard = (d: ContactRecordDeal) => (
    <AssocRecordCard key={d.id} kind="deal" deal={d} canOpen={perms.canViewDeals} onOpen={onOpenDeal} />
  );

  const renderItem = (it: ActivityItem) => (
    <div key={it.id} className={`rounded-lg border bg-white p-3 ${it.overdue ? 'border-rose-200' : 'border-slate-200'}`} data-testid="contact-activity-item" data-kind={it.kind}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
            {ACTIVITY_TABS.find((t) => t.id === it.kind)?.label.replace('Todas as atividades', '') || it.sourceType}
            {it.meta ? ` · ${it.meta}` : ''}
          </div>
          <div className="text-xs font-semibold text-slate-900">{it.title}</div>
          {!collapsed && it.body ? <p className="text-xs text-slate-600 mt-1 whitespace-pre-line">{it.body}</p> : null}
          {!collapsed && it.actor ? <div className="text-[10px] font-semibold text-slate-400 mt-1">{it.actor}</div> : null}
        </div>
        <div className={`text-[11px] font-semibold shrink-0 ${it.overdue ? 'text-rose-600' : 'text-slate-500'}`}>{formatDateTimeBR(it.at)}</div>
      </div>
    </div>
  );

  return (
    <div className="flex flex-col h-full min-h-[calc(100vh-56px)] bg-[#f5f8fa]" data-testid="contact-record-page" data-contact-id={data.id}>
      <div className="flex items-center justify-between gap-2 px-4 py-2 border-b border-slate-200 bg-white">
        <button type="button" onClick={onBack} className="inline-flex items-center gap-1 text-xs font-semibold text-sky-700 hover:underline cursor-pointer" data-testid="contact-record-back">
          <ArrowLeft className="w-3.5 h-3.5" /> Contatos
        </button>
        <div className="text-xs font-semibold text-slate-500 truncate">{name}</div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 flex-1 min-h-0">
        {/* ESQUERDA */}
        <aside className="lg:col-span-3 border-r border-slate-200 bg-white overflow-y-auto p-4 space-y-4" data-testid="contact-record-left">
          <div className="space-y-2">
            <div className="flex items-start gap-3">
              <div className="w-12 h-12 rounded-full bg-[#1e293b] text-white font-semibold flex items-center justify-center text-sm shrink-0">
                {contactInitials(data)}
              </div>
              <div className="min-w-0">
                <h1 className="text-base font-semibold text-slate-900 break-words" data-testid="contact-record-name">
                  {name}
                </h1>
                <p className="text-xs text-slate-500 font-semibold">
                  {[data.jobTitle, primaryCompany?.name].filter(Boolean).join(' · ') || 'Cargo não informado'}
                </p>
                <div className="flex items-center gap-1.5 mt-1 min-w-0">
                  {primaryEmail ? (
                    <>
                      <button
                        type="button"
                        onClick={() => canSendEmail && setEmailOpen(true)}
                        disabled={!canSendEmail}
                        className="text-xs font-semibold text-sky-700 hover:underline break-all text-left cursor-pointer disabled:text-slate-600 disabled:no-underline disabled:cursor-default"
                        data-testid="contact-record-email"
                        title={canSendEmail ? 'Enviar e-mail' : primaryEmail}
                      >
                        {primaryEmail}
                      </button>
                      <CopyButton value={primaryEmail} title="Copiar e-mail" testId="contact-record-copy-email" onCopied={onShowToast} successMessage="E-mail copiado." />
                    </>
                  ) : (
                    <span className="text-xs font-semibold text-slate-400" data-testid="contact-record-email">--</span>
                  )}
                </div>
                <div className="flex flex-wrap gap-1 mt-1.5">
                  {getLifecycleBadge(data.lifecycleStage)}
                  {data.buyingRole ? getBuyingRoleBadge(data.buyingRole) : null}
                </div>
              </div>
            </div>

            <div className="relative grid grid-cols-6 gap-1 pt-2" data-testid="contact-record-quick-actions">
              {quickActions.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  onClick={a.onClick}
                  disabled={a.disabled}
                  title={a.title || a.label}
                  className="flex flex-col items-center gap-1 text-[10px] font-semibold text-slate-600 hover:text-slate-900 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  data-testid={`contact-quick-${a.id}`}
                >
                  <span className="w-8 h-8 rounded-full border border-slate-300 bg-white flex items-center justify-center">{a.icon}</span>
                  {a.label}
                </button>
              ))}
              {moreOpen ? (
                <MoreActivitiesMenu
                  onPick={(id) => (id === 'MEETING' ? openActivity('MEETING') : openActivity('LOG', id))}
                  onClose={() => setMoreOpen(false)}
                  extra={[
                    ...(onEnrichContact && canEdit ? [{ id: 'enrich', label: 'Enriquecer (Smart Data)', onClick: () => { setMoreOpen(false); void handleEnrich(); } }] : []),
                    ...(canEdit ? [{ id: 'edit-abm', label: 'Editar dados & Papel ABM', onClick: () => { setMoreOpen(false); setAboutOpen(true); setAbmEditing(true); } }] : []),
                  ]}
                />
              ) : null}
            </div>

            {onEnrichContact && canEdit ? (
              <button
                type="button"
                onClick={() => void handleEnrich()}
                disabled={enriching}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-accent hover:bg-accent-hover text-white text-xs font-semibold transition disabled:opacity-50 cursor-pointer"
                data-testid="contact-record-enrich"
              >
                <Sparkles className="w-3.5 h-3.5" />
                {enriching ? 'Enriquecendo...' : 'Enriquecer'}
              </button>
            ) : null}
            {enrichFeedback ? (
              <div className="p-2 rounded-lg bg-emerald-50 border border-emerald-200 text-[11px] text-emerald-800 font-semibold">{enrichFeedback}</div>
            ) : null}
          </div>

          <div className="border-t border-slate-100 pt-3 space-y-2" data-testid="contact-record-about">
            <div className="flex items-center justify-between">
              <button type="button" onClick={() => setAboutOpen((v) => !v)} className="inline-flex items-center gap-1 text-xs font-semibold text-slate-800 cursor-pointer">
                {aboutOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                Sobre esse Contato
              </button>
              {canEdit && !abmEditing ? (
                <button
                  type="button"
                  onClick={() => {
                    setAboutOpen(true);
                    setAbmEditing(true);
                  }}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-accent hover:underline cursor-pointer"
                  data-testid="contact-record-edit-abm"
                >
                  <Pencil className="w-3 h-3" /> Editar ABM
                </button>
              ) : null}
            </div>
            {aboutOpen ? (
              abmEditing && canEdit ? (
                <ContactAbmEditForm
                  contact={{ ...data, email: primaryEmail }}
                  companies={companies}
                  onUpdateContact={async (id, patch) => {
                    await onUpdateContact(id, patch);
                    await reload();
                  }}
                  onDeleteContact={onDeleteContact}
                  canDelete={perms.canDelete}
                  deleteInUse={usage.inUse}
                  deleteUsageText={usage.usageText}
                  onCancel={() => setAbmEditing(false)}
                  onSaved={() => setAbmEditing(false)}
                  onDeleted={onBack}
                />
              ) : (
                <div className="space-y-2">
                  <DealInlineProperty fieldKey="firstName" label="Nome" displayValue={data.firstName || '--'} editValue={data.firstName || ''} readOnly={!canEdit} onSave={(v) => saveField({ firstName: v.trim() || data.firstName })} />
                  <DealInlineProperty fieldKey="lastName" label="Sobrenome" displayValue={data.lastName || '--'} editValue={data.lastName || ''} readOnly={!canEdit} onSave={(v) => saveField({ lastName: v.trim() })} />
                  <div>
                    <div className="text-[11px] font-semibold text-slate-500 mb-1">E-mail</div>
                    <ContactEmailsEditor
                      emails={emailList}
                      readOnly={!canEdit}
                      testId="contact-record-emails"
                      onChange={(next) => {
                        void saveField(buildContactEmailsPatch(data, next)).catch(() => undefined);
                      }}
                    />
                  </div>
                  <InlinePhoneField label="Celular" kind="mobile" testId="contact-record-mobile" value={propStr(data.customProperties, 'mobile')} readOnly={!canEdit} onSave={saveCustom('mobile')} />
                  <InlinePhoneField label="Telefone" testId="contact-record-phone" value={data.phone || ''} readOnly={!canEdit} onSave={(v) => saveField({ phone: v.trim() || null })} />
                  <InlinePhoneField label="Telefone 2" testId="contact-record-phone2" value={propStr(data.customProperties, 'phone2')} readOnly={!canEdit} onSave={saveCustom('phone2')} />
                  <DealInlineProperty fieldKey="jobTitle" label="Posição" displayValue={data.jobTitle || '--'} editValue={data.jobTitle || ''} readOnly={!canEdit} onSave={(v) => saveField({ jobTitle: v.trim() || null })} />
                  <DealInlineProperty fieldKey="department" label="Área" displayValue={data.department || '--'} editValue={data.department || ''} readOnly={!canEdit} onSave={(v) => saveField({ department: v.trim() || null })} />
                  <div>
                    <div className="text-[11px] font-semibold text-slate-500">Negócios associados</div>
                    <div className="text-xs font-semibold text-slate-800" data-testid="contact-record-about-deals">
                      {data.deals.length ? data.deals.map((d) => d.title).join(', ') : '--'}
                    </div>
                  </div>
                </div>
              )
            ) : null}
          </div>

          <ContactSmartDataSection
            contact={data}
            compact
            isEditing={abmEditing}
            canEdit={canEdit}
            onEdit={() => {
              setAboutOpen(true);
              setAbmEditing(true);
            }}
            canViewCompanies={perms.canViewCompanies}
            onOpenCompany={onOpenCompany}
            onShowToast={onShowToast}
          />
        </aside>

        {/* CENTRO */}
        <section className="lg:col-span-6 overflow-y-auto p-4 space-y-3" data-testid="contact-record-center">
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
                  data-testid={`contact-center-tab-${tab.id}`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {centerTab === 'OVERVIEW' ? (
              <div className="p-4 space-y-4" data-testid="contact-record-overview">
                <ContactInsightCards contact={data} />
                <div className="rounded-lg border border-slate-200 p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-800">Atividades recentes</span>
                    <button type="button" onClick={() => setCenterTab('ACTIVITIES')} className="text-[11px] font-semibold text-sky-700 hover:underline cursor-pointer">
                      Ver todas
                    </button>
                  </div>
                  {activityItems.length === 0 ? (
                    <p className="text-xs font-semibold text-slate-500">Nenhuma atividade registrada.</p>
                  ) : (
                    buildActivityTimeline(activityItems, { now }).groups.flatMap((g) => g.items).slice(0, 3).map(renderItem)
                  )}
                </div>
                <HubSpotRecordTasksSection
                  contactId={data.id}
                  companyId={data.companyId}
                  defaultAssignee={data.ownerName || currentUserName || 'Marcelo Lopes Mira'}
                  initialTasks={data.tasks}
                  onTasksChanged={() => void reload()}
                />
                <CrmRecordAuditHistory entityType="CONTACT" entityId={data.id} refreshKey={data} />
              </div>
            ) : centerTab === 'ACTIVITIES' ? (
              <div className="p-3 space-y-3" data-testid="contact-record-activities">
                <div className="flex flex-wrap items-center gap-0 border-b border-slate-100">
                  {ACTIVITY_TABS.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setActivityTab(t.id)}
                      className={`px-2.5 py-2 text-[11px] font-semibold border-b-2 cursor-pointer ${
                        activityTab === t.id ? 'border-accent text-accent' : 'border-transparent text-slate-500 hover:text-slate-800'
                      }`}
                      data-testid={`contact-activity-tab-${t.id}`}
                    >
                      {t.id === 'ALL' ? 'Todas' : t.label}
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative flex-1 min-w-[180px]">
                    <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                    <input
                      type="search"
                      value={activitySearch}
                      onChange={(e) => setActivitySearch(e.target.value)}
                      placeholder="Pesquisar atividades"
                      className="w-full pl-8 pr-3 py-1.5 rounded-md border border-slate-200 text-xs"
                      data-testid="contact-activity-search"
                    />
                  </div>
                  <select
                    value={activityType}
                    onChange={(e) => setActivityType(e.target.value as ActivityTab)}
                    className="px-2 py-1.5 rounded-md border border-slate-200 text-[11px] text-slate-600"
                    aria-label="Tipo de atividade"
                  >
                    <option value="ALL">Atividade</option>
                    <option value="NOTE">Observação</option>
                    <option value="EMAIL">E-mail</option>
                    <option value="CALL">Chamada</option>
                    <option value="TASK">Tarefa</option>
                    <option value="MEETING">Reunião</option>
                  </select>
                  <select
                    value={activityRange}
                    onChange={(e) => setActivityRange(e.target.value as ActivityDateRange)}
                    className="px-2 py-1.5 rounded-md border border-slate-200 text-[11px] text-slate-600"
                    aria-label="Data da atividade"
                  >
                    <option value="ANY">Data da atividade</option>
                    <option value="7">Últimos 7 dias</option>
                    <option value="30">Últimos 30 dias</option>
                    <option value="90">Últimos 90 dias</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => setCollapsed((v) => !v)}
                    className="text-[11px] font-semibold text-slate-500 hover:text-slate-800 cursor-pointer"
                    data-testid="contact-activity-collapse"
                  >
                    {collapsed ? 'Expandir tudo' : 'Recolher tudo'}
                  </button>
                </div>
                {timeline.total === 0 ? (
                  <p className="text-xs font-semibold text-slate-500">Nenhuma atividade neste filtro.</p>
                ) : (
                  <div className="space-y-4">
                    {timeline.overdue.length ? (
                      <div className="space-y-2" data-testid="contact-activity-overdue">
                        <div className="text-[11px] font-semibold text-rose-600 uppercase tracking-wide">Vencido</div>
                        {timeline.overdue.map(renderItem)}
                      </div>
                    ) : null}
                    {timeline.groups.map((g) => (
                      <div key={g.key} className="space-y-2" data-testid="contact-activity-month">
                        <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">{g.label}</div>
                        {g.items.map(renderItem)}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="p-4 space-y-3 text-xs" data-testid="contact-record-intelligence">
                <p className="font-semibold text-slate-700">Inteligência do contato</p>
                <p className="text-slate-500">
                  Lead Score {data.leadScore}/100 · Completude {data.completenessScore}%
                  {data.nextBestAction ? ` · Próxima ação: ${data.nextBestAction.title}` : ''}.
                </p>
                <p className="text-slate-400">Resumo por IA e sinais de intenção chegam em breve.</p>
              </div>
            )}
          </div>
        </section>

        {/* DIREITA */}
        <aside className="lg:col-span-3 border-l border-slate-200 bg-white overflow-y-auto p-3 space-y-3" data-testid="contact-record-right">
          {perms.canViewCompanies ? (
            <div className={`${PANEL} p-3 space-y-2`} data-testid="contact-record-companies">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-800">Empresas ({data.companies.length})</span>
                {canEdit ? (
                  <button type="button" onClick={() => setAssocPicker('companies')} className="text-[11px] font-semibold text-accent hover:underline cursor-pointer" data-testid="contact-record-add-company">
                    + Adicionar
                  </button>
                ) : null}
              </div>
              {data.companies.length === 0 ? <p className="text-[11px] text-slate-500">Nenhuma empresa associada.</p> : data.companies.slice(0, 3).map(companyCard)}
              {data.companies.length > 0 ? (
                <button type="button" onClick={() => setViewAll('companies')} className="text-[11px] font-semibold text-sky-700 hover:underline cursor-pointer">
                  Exibir todos
                </button>
              ) : null}
            </div>
          ) : null}
          {perms.canViewDeals ? (
            <div className={`${PANEL} p-3 space-y-2`} data-testid="contact-record-deals">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-800">Negócios ({data.deals.length})</span>
                {perms.canEditDeals && onUpdateDeal ? (
                  <button type="button" onClick={() => setAssocPicker('deals')} className="text-[11px] font-semibold text-accent hover:underline cursor-pointer" data-testid="contact-record-add-deal">
                    + Adicionar
                  </button>
                ) : null}
              </div>
              {data.deals.length === 0 ? <p className="text-[11px] text-slate-500">Nenhum negócio associado.</p> : data.deals.slice(0, 3).map(dealCard)}
              {data.deals.length > 0 ? (
                <button type="button" onClick={() => setViewAll('deals')} className="text-[11px] font-semibold text-sky-700 hover:underline cursor-pointer">
                  Exibir todos
                </button>
              ) : null}
            </div>
          ) : null}
        </aside>
      </div>

      {emailOpen ? (
        <div className="fixed inset-0 z-[70] bg-slate-900/40 flex items-start justify-center overflow-y-auto p-4" data-testid="contact-record-email-composer">
          <div className="w-full max-w-3xl bg-white rounded-2xl shadow-2xl p-3 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-700">E-mail para {name}</span>
              <button type="button" onClick={() => setEmailOpen(false)} className="text-xs font-semibold text-slate-500 hover:text-slate-900 cursor-pointer">
                Fechar
              </button>
            </div>
            <HubSpotCardEmailComposer
              primaryContact={presentedContact}
              company={primaryCompany}
              linkedContacts={linkedContacts}
              allContacts={contacts}
              onSent={() => {
                void reload();
                void loadEmails();
              }}
              whenOutlookReady={
                <CrmEmailComposerModal
                  record={{ contactId: data.id }}
                  recordKind="contact"
                  defaultTo={primaryEmail}
                  suggestions={emailList.slice(1)}
                  recordLabel={name}
                  contact={{ id: data.id, email: primaryEmail, firstName: data.firstName, lastName: data.lastName, companyId: data.companyId }}
                  company={primaryCompany ? { id: primaryCompany.id, name: primaryCompany.name, domain: primaryCompany.domain } : null}
                  associatedContacts={linkedContacts}
                  canSendEmail={canSendEmail}
                  onClose={() => setEmailOpen(false)}
                  onSent={(result) => {
                    void loadEmails();
                    if (!result?.fallback) setEmailOpen(false);
                  }}
                />
              }
            />
          </div>
        </div>
      ) : null}

      {assocPicker ? (
        <AssociationSidePanel
          key={assocPicker}
          kind={assocPicker}
          associatedIds={assocPicker === 'companies' ? data.companies.map((c) => c.id) : data.deals.map((d) => d.id)}
          canCreate={assocPicker === 'companies' ? canCreateCompany && canEdit : false}
          currentUserName={currentUserName}
          onSave={(ids) => saveAssociations(assocPicker, ids)}
          onClose={() => setAssocPicker(null)}
          onToast={onShowToast}
          fetcher={fetcher}
        />
      ) : null}

      {viewAll ? (
        <AssociatedRecordsListPanel
          title={viewAll === 'companies' ? 'Empresas associadas' : 'Negócios associados'}
          countLabel={viewAll === 'companies' ? `${data.companies.length} empresa(s)` : `${data.deals.length} negócio(s)`}
          testId={`contact-record-viewall-${viewAll}`}
          items={
            viewAll === 'companies'
              ? data.companies.map((c) => ({ id: c.id, searchText: `${c.name} ${c.domain || ''}`, content: companyCard(c) }))
              : data.deals.map((d) => ({ id: d.id, searchText: d.title, content: dealCard(d) }))
          }
          onClose={() => setViewAll(null)}
        />
      ) : null}

      {activityWin
        ? (() => {
            const common = {
              recordChip: name,
              candidates,
              initialAssoc: { contactId: data.id, companyId: data.companyId || null, dealId: null },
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
                  defaultAttendees={primaryEmail ? [primaryEmail] : []}
                  onSchedule={createTimelineActivity}
                />
              );
            return <LogActivityWindow key={activityWin.seq} {...common} optionId={activityWin.option || 'CALL'} onCreateLog={createTimelineActivity} />;
          })()
        : null}
    </div>
  );
}

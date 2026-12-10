'use client';

import React, { useMemo, useState, useEffect } from 'react';
import { Sparkles, CheckCircle2, X, Pencil } from 'lucide-react';
import { Company, Contact, Deal, ServiceTicket } from '../../db/types';
import RecordActivityDock from './RecordActivityDock';
import RecordAssociationCards from './RecordAssociationCards';
import { buildOriginAssociationPatch, listAssociatedIds, type AssociationKind } from '../lib/association-panel';
import type { TaskPayload, TimelinePayload } from './ActivityWindows';
import { HubSpotCardEmailComposer, HubSpotRecordTasksSection } from './HubSpotEmailAndTasksPanel';
import CrmRecordAuditHistory from './CrmRecordAuditHistory';
import CrmRecordEmailSection from './email/CrmRecordEmailSection';
import AssocRecordCard from './AssocRecordCard';
import { contactEmailForRead } from '../../modules/data-health/invented-contact-email';
import { formatDateTimeBR, getBuyingRoleBadge, getLifecycleBadge, SETA_OWNER_OPTIONS } from './ui-helpers';
import {
  ContactAbmEditForm,
  ContactInsightCards,
  ContactSmartDataSection,
  type DetailedContactResponse,
} from './contact-record/ContactRecordSections';

export type { DetailedContactResponse } from './contact-record/ContactRecordSections';

interface ContactDetailDrawerProps {
  contactDetail: DetailedContactResponse | null;
  companies: Company[];
  allContacts?: Contact[];
  allDeals?: Deal[];
  allTickets?: ServiceTicket[];
  currentUserName?: string | null;
  onRefreshContact?: () => Promise<void> | void;
  loadingDetail: boolean;
  enrichingId: string | null;
  enrichmentFeedback: string | null;
  initialEditMode?: boolean;
  onClose: () => void;
  onSingleEnrich: (contactId: string) => Promise<void>;
  onUpdateContact: (contactId: string, patch: Record<string, unknown>) => Promise<void>;
  onDeleteContact: (contactId: string) => Promise<void>;
  deleteInUse?: boolean;
  deleteUsageText?: string;
  /** RBAC: excluir contato (padrão: liberado, o servidor confere). */
  canDeleteContact?: boolean;
  onAddContactActivity: (payload: {
    contactId: string;
    companyId?: string | null;
    type: 'NOTE' | 'CALL' | 'EMAIL' | 'MEETING' | 'TASK';
    title: string;
    body?: string;
  }) => Promise<void>;
  canSendEmail?: boolean;
  onOpenCompany?: (id: string) => void;
  onOpenDeal?: (id: string) => void;
  canViewCompanies?: boolean;
  canViewDeals?: boolean;
  onShowToast?: (msg: string) => void;
}

export default function ContactDetailDrawer({
  contactDetail,
  companies,
  allContacts = [],
  allDeals = [],
  allTickets = [],
  currentUserName = null,
  onRefreshContact,
  loadingDetail,
  enrichingId,
  enrichmentFeedback,
  initialEditMode = false,
  onClose,
  onSingleEnrich,
  onUpdateContact,
  onDeleteContact,
  deleteInUse = false,
  deleteUsageText,
  canDeleteContact = true,
  onAddContactActivity,
  canSendEmail = false,
  onOpenCompany,
  onOpenDeal,
  canViewCompanies = false,
  canViewDeals = false,
  onShowToast,
}: ContactDetailDrawerProps) {
  const [isEditing, setIsEditing] = useState(initialEditMode);

  const [actType, setActType] = useState<'NOTE' | 'CALL' | 'EMAIL' | 'MEETING' | 'TASK'>('NOTE');
  const [actTitle, setActTitle] = useState('');
  const [actBody, setActBody] = useState('');
  const [savingActivity, setSavingActivity] = useState(false);

  useEffect(() => {
    setIsEditing(initialEditMode);
  }, [initialEditMode, contactDetail?.id]);

  const handleAddActivitySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!contactDetail || !actTitle.trim()) return;
    setSavingActivity(true);
    try {
      await onAddContactActivity({
        contactId: contactDetail.id,
        companyId: contactDetail.companyId,
        type: actType,
        title: actTitle.trim(),
        body: actBody.trim() || undefined,
      });
      setActTitle('');
      setActBody('');
    } finally {
      setSavingActivity(false);
    }
  };


  const associatedCompanies = useMemo(() => {
    if (!contactDetail) return [] as Company[];
    const ids = listAssociatedIds('contact', contactDetail, 'companies');
    const byId = new Map(companies.map((c) => [c.id, c]));
    if (contactDetail.company) byId.set(contactDetail.company.id, contactDetail.company);
    return ids.map((id) => byId.get(id)).filter(Boolean) as Company[];
  }, [contactDetail, companies]);

  const associatedDeals = useMemo(() => {
    if (!contactDetail) return [] as Deal[];
    const fromDetail = contactDetail.deals || [];
    const ids = new Set([...fromDetail.map((d) => d.id), ...listAssociatedIds('contact', contactDetail, 'deals')]);
    const byId = new Map([...allDeals, ...fromDetail].map((d) => [d.id, d]));
    return [...ids].map((id) => byId.get(id)).filter(Boolean) as Deal[];
  }, [contactDetail, allDeals]);

  const associatedTickets = useMemo(() => {
    if (!contactDetail) return [] as ServiceTicket[];
    const ids = new Set([
      ...listAssociatedIds('contact', contactDetail, 'tickets'),
      ...allTickets.filter((t) => t.contactId === contactDetail.id).map((t) => t.id),
    ]);
    const byId = new Map(allTickets.map((t) => [t.id, t]));
    return [...ids].map((id) => byId.get(id)).filter(Boolean) as ServiceTicket[];
  }, [contactDetail, allTickets]);

  const createTimeline = async (payload: TimelinePayload) => {
    const res = await fetch('/api/timeline', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const json = await res.json().catch(() => ({}));
      throw new Error(json.error || 'Não foi possível registrar a atividade.');
    }
    await onRefreshContact?.();
  };

  const createTask = async (payload: TaskPayload) => {
    const res = await fetch('/api/tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const json = await res.json().catch(() => ({}));
      throw new Error(json.error || 'Não foi possível criar a tarefa.');
    }
    await onRefreshContact?.();
  };

  const saveAssociations = async (kind: AssociationKind, ids: string[]) => {
    if (!contactDetail) return;
    const patch = buildOriginAssociationPatch('contact', contactDetail, kind, ids);
    await onUpdateContact(contactDetail.id, patch);
    await onRefreshContact?.();
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex justify-end">
      <div className="bg-white w-full max-w-2xl h-full shadow-2xl border-l border-slate-200 flex flex-col overflow-hidden">
        <div className="px-4 sm:px-6 py-4 bg-[#1e293b] text-white flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-full bg-accent text-white font-semibold flex items-center justify-center text-sm shrink-0">
              {contactDetail?.firstName?.charAt(0) || 'C'}
              {contactDetail?.lastName?.charAt(0) || ''}
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-base font-semibold text-white truncate">
                  {contactDetail
                    ? `${contactDetail.firstName} ${contactDetail.lastName}`
                    : 'Carregando contato...'}
                </h3>
                {contactDetail && getLifecycleBadge(contactDetail.lifecycleStage)}
                {contactDetail?.buyingRole && getBuyingRoleBadge(contactDetail.buyingRole)}
                {contactDetail?.isUnworked && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-400 text-slate-950">
                    Lead Intocado
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-300 mt-0.5 truncate">
                {contactDetail?.jobTitle || 'Cargo não informado'}{' '}
                {contactDetail?.company ? `• ${contactDetail.company.name}` : ''}
                {contactDetail?.ownerName ? ` • Carteira: ${contactDetail.ownerName}` : ''}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 self-end sm:self-auto">
            {contactDetail && (
              <>
                <button
                  type="button"
                  onClick={() => setIsEditing((v) => !v)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
                    isEditing
                      ? 'bg-amber-500 text-white'
                      : 'bg-white text-slate-900 hover:bg-slate-100'
                  }`}
                >
                  <Pencil className="w-3.5 h-3.5" />
                  {isEditing ? 'Fechar Edição' : 'Editar Contato'}
                </button>
                <button
                  type="button"
                  disabled={enrichingId === contactDetail.id}
                  onClick={() => onSingleEnrich(contactDetail.id)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-accent hover:bg-accent-hover text-white text-xs font-semibold transition disabled:opacity-50"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  {enrichingId === contactDetail.id ? 'Enriquecendo...' : 'Enriquecer'}
                </button>
              </>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg bg-slate-800 text-slate-300 hover:text-white"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="p-4 sm:p-6 overflow-y-auto flex-1 space-y-6">
          {loadingDetail || !contactDetail ? (
            <div className="space-y-4 animate-pulse">
              <div className="h-24 bg-slate-100 rounded-xl" />
              <div className="h-32 bg-slate-100 rounded-xl" />
              <div className="h-48 bg-slate-100 rounded-xl" />
            </div>
          ) : (
            <>
              {enrichmentFeedback && (
                <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 font-medium flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>{enrichmentFeedback}</span>
                </div>
              )}

              <RecordActivityDock
                recordKind="contact"
                recordId={contactDetail.id}
                recordLabel={`${contactDetail.firstName || ''} ${contactDetail.lastName || ''}`.trim() || contactEmailForRead(contactDetail.email) || contactDetail.id}
                initialAssoc={{ dealId: associatedDeals[0]?.id || null, contactId: contactDetail.id, companyId: contactDetail.companyId || null }}
                candidates={[
                  { kind: 'contact', id: contactDetail.id, label: `${contactDetail.firstName || ''} ${contactDetail.lastName || ''}`.trim() || contactEmailForRead(contactDetail.email) || contactDetail.id },
                  ...associatedCompanies.map((c) => ({ kind: 'company' as const, id: c.id, label: c.name })),
                  ...associatedDeals.map((d) => ({ kind: 'deal' as const, id: d.id, label: d.title })),
                ]}
                defaultTo={contactEmailForRead(contactDetail.email)}
                suggestions={[contactEmailForRead(contactDetail.email)].filter(Boolean) as string[]}
                contact={{ id: contactDetail.id, email: contactDetail.email, firstName: contactDetail.firstName, lastName: contactDetail.lastName, companyId: contactDetail.companyId }}
                company={contactDetail.company ? { id: contactDetail.company.id, name: contactDetail.company.name, domain: contactDetail.company.domain } : associatedCompanies[0] ? { id: associatedCompanies[0].id, name: associatedCompanies[0].name, domain: associatedCompanies[0].domain } : null}
                deal={associatedDeals[0] ? { id: associatedDeals[0].id, title: associatedDeals[0].title, value: associatedDeals[0].value } : null}
                associatedContacts={[{ id: contactDetail.id, email: contactDetail.email, firstName: contactDetail.firstName, lastName: contactDetail.lastName, companyId: contactDetail.companyId }]}
                canSendEmail={canSendEmail}
                currentUserName={currentUserName}
                ownerOptions={SETA_OWNER_OPTIONS}
                onCreateTimeline={createTimeline}
                onCreateTask={createTask}
              />

              <RecordAssociationCards
                origin="contact"
                associated={{ companies: associatedCompanies, deals: associatedDeals, tickets: associatedTickets }}
                hiddenKinds={['contacts', ...(canViewCompanies ? [] : ['companies' as const]), ...(canViewDeals ? [] : ['deals' as const])]}
                canEdit
                canCreate={{ companies: true, deals: true, tickets: true }}
                createDefaults={{
                  companies: {},
                  deals: { contactId: contactDetail.id, companyId: contactDetail.companyId },
                  tickets: { contactId: contactDetail.id, companyId: contactDetail.companyId, description: `Aberto a partir do contato ${contactDetail.firstName} ${contactDetail.lastName}` },
                }}
                currentUserName={currentUserName}
                onSave={saveAssociations}
              />

              {/* EDIT FORM MODE */}
              {isEditing && (
                <ContactAbmEditForm
                  contact={contactDetail}
                  companies={companies}
                  onUpdateContact={onUpdateContact}
                  onDeleteContact={onDeleteContact}
                  canDelete={canDeleteContact}
                  deleteInUse={deleteInUse}
                  deleteUsageText={deleteUsageText}
                  onCancel={() => setIsEditing(false)}
                  onSaved={() => setIsEditing(false)}
                  onDeleted={onClose}
                />
              )}

              <ContactInsightCards contact={contactDetail} />

              <ContactSmartDataSection
                contact={contactDetail}
                isEditing={isEditing}
                onEdit={() => setIsEditing(true)}
                canViewCompanies={canViewCompanies}
                onOpenCompany={onOpenCompany}
                onShowToast={onShowToast}
              />

              <div className="space-y-2">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Negócios Vinculados ({contactDetail.deals?.length || 0})
                </h4>
                {contactDetail.deals?.length === 0 ? (
                  <p className="text-xs text-slate-400">Nenhum negócio vinculado a este contato.</p>
                ) : (
                  <div className="space-y-2">
                    {contactDetail.deals.map((d) => (
                      <AssocRecordCard
                        key={d.id}
                        kind="deal"
                        deal={d}
                        canOpen={canViewDeals}
                        onOpen={onOpenDeal}
                      />
                    ))}
                  </div>
                )}
              </div>

              {/* HUBSPOT EMAIL COMPOSER (WITH TEMPLATES, SNIPPETS & FOLLOW-UP TASK) */}
              <HubSpotCardEmailComposer
                primaryContact={contactDetail}
                company={contactDetail.company}
                linkedContacts={
                  contactDetail.companyId
                    ? allContacts.filter((c) => c.companyId === contactDetail.companyId)
                    : []
                }
                allContacts={allContacts}
                onSent={() => {
                  onRefreshContact?.();
                }}
              />

              {/* E-MAILS DA CAIXA OUTLOOK DO USUARIO (ENVIO, RESPOSTAS, ABERTURAS E CLIQUES) */}
              <CrmRecordEmailSection
                record={{ contactId: contactDetail.id, companyId: contactDetail.companyId || null }}
                recordKind="contact"
                defaultTo={contactEmailForRead(contactDetail.email)}
                recordLabel={`${contactDetail.firstName || ''} ${contactDetail.lastName || ''}`.trim() || contactDetail.email}
                suggestions={
                  contactDetail.companyId
                    ? allContacts.filter((c) => c.companyId === contactDetail.companyId).map((c) => c.email)
                    : []
                }
                contact={{
                  id: contactDetail.id,
                  email: contactDetail.email,
                  firstName: contactDetail.firstName,
                  lastName: contactDetail.lastName,
                  companyId: contactDetail.companyId,
                }}
                company={contactDetail.company ? { id: contactDetail.company.id, name: contactDetail.company.name, domain: contactDetail.company.domain } : null}
                associatedContacts={
                  contactDetail.companyId
                    ? allContacts.filter((c) => c.companyId === contactDetail.companyId)
                    : []
                }
                canSendEmail={canSendEmail}
              />

              {/* HUBSPOT TASKS & FOLLOW-UP SECTION FOR THIS CONTACT */}
              <HubSpotRecordTasksSection
                contactId={contactDetail.id}
                companyId={contactDetail.companyId}
                defaultAssignee={contactDetail.ownerName || undefined}
                initialTasks={contactDetail.tasks}
                onTasksChanged={() => {
                  onRefreshContact?.();
                }}
              />

              <CrmRecordAuditHistory entityType="CONTACT" entityId={contactDetail.id} refreshKey={contactDetail} />

              <form
                onSubmit={handleAddActivitySubmit}
                className="p-4 rounded-xl border border-slate-200 bg-slate-50/50 space-y-3"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase text-slate-700">
                    Registrar Interação na Timeline
                  </span>
                  <select
                    value={actType}
                    onChange={(e) =>
                      setActType(e.target.value as 'NOTE' | 'CALL' | 'EMAIL' | 'MEETING' | 'TASK')
                    }
                    className="px-2.5 py-1 rounded-lg border border-slate-300 bg-white text-xs text-slate-700"
                  >
                    <option value="NOTE">Nota</option>
                    <option value="CALL">Ligação</option>
                    <option value="EMAIL">E-mail</option>
                    <option value="MEETING">Reunião</option>
                    <option value="TASK">Tarefa</option>
                  </select>
                </div>
                <input
                  type="text"
                  required
                  value={actTitle}
                  onChange={(e) => setActTitle(e.target.value)}
                  placeholder="Resumo da atividade..."
                  className="w-full px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-800"
                />
                <textarea
                  rows={2}
                  value={actBody}
                  onChange={(e) => setActBody(e.target.value)}
                  placeholder="Observações detalhadas..."
                  className="w-full px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-800"
                />
                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={savingActivity}
                    className="px-4 py-1.5 rounded-lg bg-accent hover:bg-accent-hover text-white text-xs font-semibold transition"
                  >
                    {savingActivity ? 'Salvando...' : 'Adicionar à Timeline'}
                  </button>
                </div>
              </form>

              <div className="space-y-2.5">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Timeline Unificada de Interações ({contactDetail.timeline?.length || 0})
                </h4>
                {contactDetail.timeline?.map((evt) => (
                  <div
                    key={evt.id}
                    className="p-3.5 rounded-xl border border-slate-200 bg-white space-y-1"
                  >
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-semibold">
                        {evt.type}
                      </span>
                      <span className="text-slate-400">{formatDateTimeBR(evt.createdAt)}</span>
                    </div>
                    <div className="text-xs font-semibold text-slate-900">{evt.title}</div>
                    {evt.body && <p className="text-xs text-slate-600">{evt.body}</p>}
                    <div className="text-[11px] text-slate-400">Registrado por: {evt.actor}</div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

'use client';
// Blocos da ficha de contato usados no drawer (ContactDetailDrawer) e na página completa
// do contato (ContactRecordPage). Uma implementação só: formulário "Editar Dados do Contato
// & Papel ABM", Lead Score / Completude / Next Best Action e "Dados Cadastrais, Papel ABM &
// Smart Data".
import React, { useEffect, useState } from 'react';
import { Pencil, Plus, Save, Star, Trash2, X, Zap } from 'lucide-react';
import { CannotDeleteModal } from '../CannotDeleteModal';
import ContactFieldSelect from '../ContactFieldSelect';
import PhoneInput from '../PhoneInput';
import AssocRecordCard from '../AssocRecordCard';
import { CONTACT_DEPARTMENT_KIND, CONTACT_POSITION_KIND } from '../../lib/contact-field-lists';
import { formatPhoneForDisplay } from '../../lib/phone-format';
import { displayContactEmail } from '../../../modules/data-health/invented-contact-email';
import {
  ADDITIONAL_EMAILS_KEY,
  addContactEmail,
  buildContactEmailsPatch,
  contactEmailList,
  removeContactEmail,
  setPrimaryContactEmail,
} from '../../lib/contact-record';
import type { CompletenessResult } from '../../../modules/data-health/completeness';
import type {
  BuyingRoleType,
  Company,
  Contact,
  CrmTask,
  Deal,
  LeadStatus,
  LifecycleStage,
  TimelineEvent,
} from '../../../db/types';
import {
  BUYING_ROLE_OPTIONS,
  SETA_OWNER_OPTIONS,
  formatRelativeDays,
  getBuyingRoleBadge,
  getBuyingRoleLabel,
  getIcpTierBadge,
} from '../ui-helpers';

export interface DetailedContactResponse extends Contact {
  company: Company | null;
  deals: Deal[];
  timeline: TimelineEvent[];
  tasks?: CrmTask[];
  completenessDetail: CompletenessResult;
}

export interface ContactAbmEditFormProps {
  contact: DetailedContactResponse;
  companies: Company[];
  onUpdateContact: (contactId: string, patch: Record<string, unknown>) => Promise<void>;
  onDeleteContact: (contactId: string) => Promise<void>;
  /** RBAC: sem permissão de exclusão o botão não aparece. */
  canDelete?: boolean;
  deleteInUse?: boolean;
  deleteUsageText?: string;
  onCancel: () => void;
  onSaved?: () => void;
  onDeleted?: () => void;
}

/** Formulário "Editar Dados do Contato & Papel ABM" (todos os campos ABM, salvar e excluir). */
export function ContactAbmEditForm({
  contact,
  companies,
  onUpdateContact,
  onDeleteContact,
  canDelete = true,
  deleteInUse = false,
  deleteUsageText,
  onCancel,
  onSaved,
  onDeleted,
}: ContactAbmEditFormProps) {
  const [savingEdit, setSavingEdit] = useState(false);
  const [showInUseModal, setShowInUseModal] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // Edit form fields
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [emails, setEmails] = useState<string[]>([]);
  const [phone, setPhone] = useState('');
  const [jobTitle, setJobTitle] = useState('');
  const [department, setDepartment] = useState('');
  const [companyId, setCompanyId] = useState('');
  const [lifecycleStage, setLifecycleStage] = useState<LifecycleStage>('LEAD');
  const [leadStatus, setLeadStatus] = useState<LeadStatus>('NEW');
  const [buyingRole, setBuyingRole] = useState<BuyingRoleType>('DECISOR');
  const [isUnworked, setIsUnworked] = useState<boolean>(false);
  const [ownerName, setOwnerName] = useState('Marcelo Lopes Mira');
  const [initialOwnerName, setInitialOwnerName] = useState(''); // Pacote I: so envia se mudou
  const [city, setCity] = useState('');
  const [stateUf, setStateUf] = useState('');

  useEffect(() => {
    setConfirmDelete(false);
  }, [contact?.id]);

  useEffect(() => {
    if (contact) {
      setFirstName(contact.firstName || '');
      setLastName(contact.lastName || '');
      setEmails(contactEmailList(contact));
      setPhone(contact.phone || '');
      setJobTitle(contact.jobTitle || '');
      setDepartment(contact.department || '');
      setCompanyId(contact.companyId || '');
      setLifecycleStage(contact.lifecycleStage || 'LEAD');
      setLeadStatus(contact.leadStatus || 'NEW');
      setBuyingRole(contact.buyingRole || 'DECISOR');
      setIsUnworked(Boolean(contact.isUnworked));
      const props = contact.customProperties || {};
      const loadedOwner = String(
        contact.ownerName ||
          props.ownerName ||
          contact.ownerId ||
          'Marcelo Lopes Mira'
      );
      setOwnerName(loadedOwner);
      setInitialOwnerName(loadedOwner);
      setCity(String(props.city || contact.company?.city || ''));
      setStateUf(String(props.state || contact.company?.state || ''));
    }
  }, [contact]);

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!contact || !firstName.trim()) return;
    setSavingEdit(true);
    try {
      // Pacote I: campo vazio ou sem mudanca => ownerName omitido (o servidor mantem o atual).
      const cleanOwner = ownerName.trim();
      const ownerChanged = cleanOwner !== '' && cleanOwner !== initialOwnerName.trim();
      await onUpdateContact(contact.id, {
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        // Principal em `email`; adicionais em customProperties.additionalEmails (mesclado).
        ...buildContactEmailsPatch(contact, emails),
        phone: phone.trim() || null,
        jobTitle: jobTitle.trim() || null,
        department: department.trim() || null,
        companyId: companyId || null,
        lifecycleStage,
        leadStatus,
        buyingRole,
        isUnworked,
        ...(ownerChanged
          ? {
              ownerId: cleanOwner.toLowerCase().includes('evelyn') ? 'owner-evelyn' : 'owner-marcello',
              ownerName: cleanOwner,
            }
          : {}),
        city: city.trim() || undefined,
        state: stateUf.trim() || undefined,
      });
      onSaved?.();
    } catch {
      // O erro já aparece no aviso (toast) de quem salvou; o botão volta a ficar livre.
    } finally {
      setSavingEdit(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!contact) return;
    setDeleting(true);
    try {
      await onDeleteContact(contact.id);
      onDeleted?.();
    } catch {
      // Aviso já exibido por quem excluiu (em uso / sem permissão).
    } finally {
      setDeleting(false);
    }
  };

  return (
    <>
      {showInUseModal && (
        <CannotDeleteModal text={deleteUsageText || 'Este registro está em uso.'} onClose={() => setShowInUseModal(false)} />
      )}
      <form
        onSubmit={handleSaveEdit}
        className="p-5 rounded-2xl border-2 border-accent bg-orange-50/30 space-y-4 shadow-sm"
      >
        <div className="flex items-center justify-between border-b border-orange-200/70 pb-3">
          <div className="flex items-center gap-2">
            <Pencil className="w-4 h-4 text-accent" />
            <h4 className="text-sm font-semibold text-slate-900">
              Editar Dados do Contato &amp; Papel ABM
            </h4>
          </div>
          <span className="text-[11px] font-semibold text-slate-500">
            Recálculo automático de Score &amp; Completude
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div>
            <label className="block text-[11px] font-semibold uppercase text-slate-600 mb-1">
              Nome *
            </label>
            <input
              type="text"
              required
              value={firstName}
              onChange={(e) => setFirstName(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs text-slate-900 focus:outline-none focus:border-accent"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold uppercase text-slate-600 mb-1">
              Sobrenome
            </label>
            <input
              type="text"
              value={lastName}
              onChange={(e) => setLastName(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs text-slate-900 focus:outline-none focus:border-accent"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div>
            <label className="block text-[11px] font-semibold uppercase text-slate-600 mb-1">
              E-mail Corporativo
            </label>
            <ContactEmailsEditor emails={emails} onChange={setEmails} testId="contact-edit-emails" />
          </div>
          <div>
            <label className="block text-[11px] font-semibold uppercase text-slate-600 mb-1">
              Telefone / WhatsApp
            </label>
            <PhoneInput
              kind="phone"
              value={phone}
              onChange={(v) => setPhone(v)}
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div>
            <label className="block text-[11px] font-semibold uppercase text-slate-600 mb-1">
              Posição
            </label>
            <ContactFieldSelect
              kind={CONTACT_POSITION_KIND}
              value={jobTitle}
              onChange={setJobTitle}
              ariaLabel="Posição"
              testId="contact-edit-position"
              className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs text-slate-900"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold uppercase text-slate-600 mb-1">
              Área
            </label>
            <ContactFieldSelect
              kind={CONTACT_DEPARTMENT_KIND}
              value={department}
              onChange={setDepartment}
              ariaLabel="Área"
              testId="contact-edit-department"
              className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs text-slate-900"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div>
            <label className="block text-[11px] font-semibold uppercase text-slate-600 mb-1">
              Empresa Vinculada
            </label>
            <select
              value={companyId}
              onChange={(e) => setCompanyId(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs text-slate-900 focus:outline-none focus:border-accent"
            >
              <option value="">Sem empresa vinculada</option>
              {companies.map((comp) => (
                <option key={comp.id} value={comp.id}>
                  {comp.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div>
            <label className="block text-[11px] font-semibold uppercase text-slate-600 mb-1">
              Papel de Compra ABM (Buying Role)
            </label>
            <select
              value={buyingRole}
              onChange={(e) => setBuyingRole(e.target.value as BuyingRoleType)}
              className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs text-slate-900 focus:outline-none focus:border-accent"
            >
              {BUYING_ROLE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-semibold uppercase text-slate-600 mb-1">
              Proprietário da Carteira (Owner Seta)
            </label>
            <input
              type="text"
              list="seta-owners-drawer-list"
              value={ownerName}
              onChange={(e) => setOwnerName(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs text-slate-900 focus:outline-none focus:border-accent"
            />
            <datalist id="seta-owners-drawer-list">
              {SETA_OWNER_OPTIONS.map((ow) => (
                <option key={ow} value={ow} />
              ))}
            </datalist>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div>
            <label className="block text-[11px] font-semibold uppercase text-slate-600 mb-1">
              Estágio do Funil (Lifecycle)
            </label>
            <select
              value={lifecycleStage}
              onChange={(e) => setLifecycleStage(e.target.value as LifecycleStage)}
              className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs text-slate-900 focus:outline-none focus:border-accent"
            >
              <option value="SUBSCRIBER">Assinante</option>
              <option value="LEAD">Lead</option>
              <option value="MQL">MQL</option>
              <option value="SQL">SQL Qualificado</option>
              <option value="OPPORTUNITY">Oportunidade</option>
              <option value="CUSTOMER">Cliente Ativo</option>
              <option value="EVANGELIST">Promotor</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-semibold uppercase text-slate-600 mb-1">
              Status do Lead
            </label>
            <select
              value={leadStatus}
              onChange={(e) => setLeadStatus(e.target.value as LeadStatus)}
              className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs text-slate-900 focus:outline-none focus:border-accent"
            >
              <option value="NEW">Novo</option>
              <option value="OPEN">Aberto</option>
              <option value="IN_PROGRESS">Em Andamento</option>
              <option value="OPEN_DEAL">Negócio Aberto</option>
              <option value="ATTEMPTED_TO_CONTACT">Tentativa de Contato</option>
              <option value="CONNECTED">Conectado</option>
              <option value="BAD_TIMING">Timing Futuro</option>
              <option value="UNQUALIFIED">Desqualificado</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5 items-end">
          <div>
            <label className="block text-[11px] font-semibold uppercase text-slate-600 mb-1">
              Cidade
            </label>
            <input
              type="text"
              value={city}
              onChange={(e) => setCity(e.target.value)}
              placeholder="São Paulo"
              className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs text-slate-900 focus:outline-none focus:border-accent"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold uppercase text-slate-600 mb-1">
              UF
            </label>
            <input
              type="text"
              value={stateUf}
              onChange={(e) => setStateUf(e.target.value)}
              placeholder="SP"
              className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs text-slate-900 focus:outline-none focus:border-accent"
            />
          </div>
          <label className="flex items-center gap-2 px-3 py-2 rounded-xl border border-amber-300 bg-amber-50/70 text-xs font-semibold text-amber-950 cursor-pointer">
            <input
              type="checkbox"
              checked={isUnworked}
              onChange={(e) => setIsUnworked(e.target.checked)}
              className="rounded border-amber-400 text-accent focus:ring-accent"
            />
            <span>Lead Intocado (Unworked)</span>
          </label>
        </div>

        <div className="pt-3 border-t border-orange-200/70 flex flex-wrap items-center justify-between gap-2">
          {!canDelete ? (
            <span />
          ) : deleteInUse ? (
            <button
              type="button"
              title="Em uso"
              aria-disabled
              onClick={() => setShowInUseModal(true)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-slate-400 cursor-not-allowed text-xs font-semibold"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Excluir Contato
            </button>
          ) : !confirmDelete ? (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-rose-700 hover:bg-rose-100 text-xs font-semibold transition"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Excluir Contato
            </button>
          ) : (
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-rose-700">Confirmar exclusão?</span>
              <button
                type="button"
                disabled={deleting}
                onClick={handleConfirmDelete}
                className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold"
              >
                {deleting ? 'Excluindo...' : 'Sim, Excluir'}
              </button>
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 bg-white"
              >
                Não
              </button>
            </div>
          )}

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={savingEdit}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-accent hover:bg-accent-hover text-white text-xs font-semibold shadow-sm transition disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              {savingEdit ? 'Salvando...' : 'Salvar Alterações'}
            </button>
          </div>
        </div>
      </form>
    </>
  );
}

/** Lead Score Preditivo, Índice de Completude e Próxima Melhor Ação (Next Best Action). */
export function ContactInsightCards({ contact }: { contact: DetailedContactResponse }) {
  return (
    <>
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
      <div className="p-4 rounded-xl border border-slate-200 bg-slate-50/60 space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold uppercase text-slate-500">
            Lead Score Preditivo
          </span>
          <span className="text-lg font-semibold text-emerald-600">
            {contact.leadScore}/100
          </span>
        </div>
        <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden">
          <div
            className="h-full bg-emerald-500 rounded-full"
            style={{ width: `${contact.leadScore}%` }}
          />
        </div>
        <p className="text-[11px] text-slate-500">
          Combina senioridade ({contact.seniority || 'ANALYST'}), fit corporativo, completude e engajamento em negócios.
        </p>
      </div>

      <div className="p-4 rounded-xl border border-slate-200 bg-slate-50/60 space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold uppercase text-slate-500">
            Índice de Completude
          </span>
          <span className="text-lg font-semibold text-indigo-600">
            {contact.completenessScore}%
          </span>
        </div>
        <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden">
          <div
            className="h-full bg-indigo-600 rounded-full"
            style={{ width: `${contact.completenessScore}%` }}
          />
        </div>
        {contact.completenessDetail?.missingFields?.length > 0 ? (
          <p className="text-[11px] text-amber-700 font-medium">
            Campos ausentes: {contact.completenessDetail.missingFields.join(', ')}
          </p>
        ) : (
          <p className="text-[11px] text-emerald-700 font-medium">
            Todos os 6 critérios ponderados estão 100% preenchidos e validados!
          </p>
        )}
      </div>
    </div>

    {contact.nextBestAction && (
      <div className="p-4 rounded-xl bg-gradient-to-r from-orange-50 via-amber-50/60 to-white border border-orange-200 flex items-start gap-3">
        <div className="p-2 rounded-lg bg-accent text-white shrink-0">
          <Zap className="w-4 h-4" />
        </div>
        <div className="space-y-1 flex-1">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-accent">
              Próxima Melhor Ação Recomendada (Next Best Action)
            </span>
            <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-orange-100 text-accent">
              Prioridade {contact.nextBestAction.priority} • Prazo:{' '}
              {contact.nextBestAction.suggestedDueInDays}d
            </span>
          </div>
          <h4 className="text-sm font-semibold text-slate-900">
            {contact.nextBestAction.title}
          </h4>
          <p className="text-xs text-slate-600">{contact.nextBestAction.reason}</p>
        </div>
      </div>
    )}
    </>
  );
}

export interface ContactSmartDataSectionProps {
  contact: DetailedContactResponse;
  isEditing: boolean;
  onEdit: () => void;
  canEdit?: boolean;
  canViewCompanies?: boolean;
  onOpenCompany?: (id: string) => void;
  onShowToast?: (msg: string) => void;
  /** Coluna estreita (página do contato): grade em 2 colunas. */
  compact?: boolean;
}

/** Seção "Dados Cadastrais, Papel ABM & Smart Data". */
export function ContactSmartDataSection({
  contact,
  isEditing,
  onEdit,
  canEdit = true,
  canViewCompanies = false,
  onOpenCompany,
  onShowToast,
  compact = false,
}: ContactSmartDataSectionProps) {
  // additionalEmails já aparece na lista de e-mails acima.
  const customEntries = Object.entries(contact.customProperties || {}).filter(([k]) => k !== ADDITIONAL_EMAILS_KEY);
  return (
    <div className="p-4 rounded-xl border border-slate-200 bg-white space-y-3">
      <div className="flex items-center justify-between">
        <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
          Dados Cadastrais, Papel ABM &amp; Smart Data
        </h4>
        {!isEditing && canEdit && (
          <button
            type="button"
            onClick={onEdit}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-orange-50 hover:bg-orange-100 text-accent border border-orange-200 text-xs font-semibold transition"
          >
            <Pencil className="w-3 h-3" />
            Editar Campos
          </button>
        )}
      </div>
      <div className={`grid grid-cols-2 ${compact ? '' : 'sm:grid-cols-3'} gap-3 text-xs`}>
        <div>
          <span className="text-slate-400 block">E-mail</span>
          <span className="font-semibold text-slate-800 break-all">
            {displayContactEmail(contactEmailList(contact)[0] || contact.email)}
          </span>
          {contactEmailList(contact).slice(1).map((extra) => (
            <span key={extra} className="block text-[11px] font-medium text-slate-600 break-all">
              {extra}
            </span>
          ))}
          <span
            className={`inline-block mt-0.5 text-[10px] font-semibold ${
              contact.isValidEmail ? 'text-emerald-600' : 'text-rose-600'
            }`}
          >
            {contact.isValidEmail
              ? contact.isCorporateEmail
                ? 'Corporativo Válido'
                : 'Pessoal Válido'
              : 'E-mail Inválido/Descartável'}
          </span>
        </div>

        <div>
          <span className="text-slate-400 block">Telefone (Padrão E.164)</span>
          <span className="font-semibold text-slate-800">
            {contact.phone ? formatPhoneForDisplay(contact.phone) : 'Não informado'}
          </span>
          {contact.normalizedPhone && (
            <span className="block text-[10px] text-emerald-600 font-medium">
              E.164: {contact.normalizedPhone}
            </span>
          )}
        </div>

        <div>
          <span className="text-slate-400 block">Cargo / Senioridade</span>
          <span className="font-semibold text-slate-800">
            {contact.jobTitle || '—'}
          </span>
          <span className="block text-[10px] text-slate-500">
            {contact.seniority || '—'} • Dept: {contact.department || '—'}
          </span>
        </div>

        <div>
          <span className="text-slate-400 block">Papel de Compra (ABM)</span>
          <div className="mt-0.5 flex flex-wrap items-center gap-1">
            {contact.buyingRole
              ? getBuyingRoleBadge(contact.buyingRole)
              : <span className="font-semibold text-slate-700">{getBuyingRoleLabel(contact.buyingRole)}</span>}
            {contact.isUnworked && (
              <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300 text-[10px] font-semibold">
                Intocado
              </span>
            )}
          </div>
        </div>

        <div>
          <span className="text-slate-400 block">Proprietário da Carteira</span>
          <span className="font-semibold text-slate-800">
            {contact.ownerName ||
              (contact.customProperties?.ownerName as string) ||
              'Marcelo Lopes Mira'}
          </span>
        </div>

        <div>
          <span className="text-slate-400 block">Empresa Vinculada</span>
          {contact.company ? (
            <div className="mt-1 space-y-1">
              <AssocRecordCard
                kind="company"
                company={contact.company}
                canOpen={canViewCompanies}
                onOpen={onOpenCompany}
                onCopied={(msg) => onShowToast?.(msg)}
              />
              <div className="flex flex-wrap items-center gap-1">
                {contact.company.isTargetAccount && (
                  <span className="px-1.5 py-0.5 rounded bg-orange-50 text-accent border border-orange-200 text-[10px] font-semibold">
                    Conta Alvo ABM
                  </span>
                )}
                {contact.company.icpTier && getIcpTierBadge(contact.company.icpTier)}
              </div>
            </div>
          ) : (
            <span className="font-semibold text-slate-800 block">Não vinculada</span>
          )}
        </div>

        <div>
          <span className="text-slate-400 block">Fonte de Enriquecimento</span>
          <span className="font-semibold text-indigo-700">
            {contact.enrichmentSource || 'Manual / Não enriquecido'}
          </span>
        </div>

        <div>
          <span className="text-slate-400 block">Última Interação</span>
          <span className="font-semibold text-slate-800">
            {formatRelativeDays(contact.lastActivityAt)}
          </span>
        </div>
      </div>

      {customEntries.length > 0 && (
        <div className="pt-3 border-t border-slate-100">
          <span className="text-[11px] font-semibold text-slate-500 block mb-1.5">
            Propriedades Customizadas &amp; Inferidas:
          </span>
          <div className="flex flex-wrap gap-1.5">
            {customEntries.map(([k, v]) => (
              <span
                key={k}
                className="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 text-[11px] font-semibold"
              >
                <strong>{k}:</strong> {String(v)}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export interface ContactEmailsEditorProps {
  emails: string[];
  onChange: (next: string[]) => void;
  readOnly?: boolean;
  testId?: string;
}

/**
 * E-mails do contato: lista o principal e os adicionais; escolher principal, adicionar
 * (com validação de formato) e remover. O compositor usa o primeiro (principal).
 */
export function ContactEmailsEditor({ emails, onChange, readOnly = false, testId = 'contact-emails' }: ContactEmailsEditorProps) {
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const add = () => {
    const r = addContactEmail(emails, draft);
    if (!r.ok) {
      setError(r.error);
      return;
    }
    setError(null);
    setDraft('');
    onChange(r.emails);
  };
  return (
    <div className="space-y-1.5" data-testid={testId}>
      {emails.length === 0 ? (
        <p className="text-[11px] font-semibold text-slate-400">Nenhum e-mail cadastrado.</p>
      ) : (
        <ul className="space-y-1">
          {emails.map((e, i) => (
            <li
              key={e}
              className="flex items-center gap-1.5 px-2 py-1 rounded-lg border border-slate-200 bg-white text-xs"
              data-testid={`${testId}-item`}
              data-primary={i === 0 ? 'true' : 'false'}
            >
              <span className="flex-1 min-w-0 truncate font-semibold text-slate-800">{e}</span>
              {i === 0 ? (
                <span className="px-1.5 py-0.5 rounded bg-orange-50 text-accent border border-orange-200 text-[10px] font-semibold">
                  Principal
                </span>
              ) : (
                <>
                {i === 1 && (
                  <span
                    className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200 text-[10px] font-semibold"
                    data-testid={`${testId}-email2-label`}
                  >
                    E-mail 2
                  </span>
                )}
                {!readOnly && (
                  <button
                    type="button"
                    title="Tornar principal"
                    onClick={() => onChange(setPrimaryContactEmail(emails, e))}
                    className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-slate-500 hover:text-accent cursor-pointer"
                    data-testid={`${testId}-make-primary`}
                  >
                    <Star className="w-3 h-3" /> Tornar principal
                  </button>
                )}
                </>
              )}
              {!readOnly && (
                <button
                  type="button"
                  title="Remover e-mail"
                  aria-label={`Remover ${e}`}
                  onClick={() => onChange(removeContactEmail(emails, e))}
                  className="p-0.5 rounded text-slate-400 hover:text-rose-600 cursor-pointer"
                  data-testid={`${testId}-remove`}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {!readOnly && (
        <div className="flex items-center gap-1.5">
          <input
            type="email"
            value={draft}
            onChange={(ev) => {
              setDraft(ev.target.value);
              if (error) setError(null);
            }}
            onKeyDown={(ev) => {
              if (ev.key === 'Enter') {
                ev.preventDefault();
                add();
              }
            }}
            placeholder="Adicionar e-mail"
            aria-label="Adicionar e-mail"
            className="flex-1 min-w-0 px-3 py-1.5 rounded-xl border border-slate-300 bg-white text-xs text-slate-900 focus:outline-none focus:border-accent"
            data-testid={`${testId}-input`}
          />
          <button
            type="button"
            onClick={add}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            data-testid={`${testId}-add`}
          >
            <Plus className="w-3.5 h-3.5" /> Adicionar
          </button>
        </div>
      )}
      {error && (
        <p className="text-[11px] font-semibold text-rose-600" role="alert" data-testid={`${testId}-error`}>
          {error}
        </p>
      )}
    </div>
  );
}

export interface InlinePhoneFieldProps {
  label: string;
  value: string;
  kind?: 'phone' | 'mobile';
  readOnly?: boolean;
  testId?: string;
  onSave: (stored: string) => Promise<void>;
}

/** Telefone editável inline na página do contato (mesmo PhoneInput dos formulários). */
export function InlinePhoneField({ label, value, kind = 'phone', readOnly = false, testId, onSave }: InlinePhoneFieldProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!editing) setDraft(value);
  }, [value, editing]);
  const commit = async () => {
    if (draft === value) {
      setEditing(false);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSave(draft);
      setEditing(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Não foi possível salvar.');
    } finally {
      setSaving(false);
    }
  };
  return (
    <div data-testid={testId}>
      <div className="text-[11px] font-semibold text-slate-500">{label}</div>
      {editing ? (
        <div className="space-y-1">
          <PhoneInput kind={kind} value={draft} onChange={setDraft} aria-label={label} />
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={saving}
              onClick={() => void commit()}
              className="px-2.5 py-1 rounded-md bg-accent text-white text-[11px] font-semibold cursor-pointer disabled:opacity-50"
            >
              {saving ? 'Salvando...' : 'Salvar'}
            </button>
            <button
              type="button"
              onClick={() => {
                setDraft(value);
                setEditing(false);
              }}
              className="px-2.5 py-1 rounded-md border border-slate-300 text-[11px] font-semibold text-slate-700 cursor-pointer"
            >
              Cancelar
            </button>
          </div>
          {error ? <p className="text-[11px] font-semibold text-rose-600">{error}</p> : null}
        </div>
      ) : (
        <button
          type="button"
          disabled={readOnly}
          onClick={() => setEditing(true)}
          className="w-full text-left text-xs font-semibold text-slate-800 rounded px-1 -mx-1 hover:bg-slate-50 disabled:hover:bg-transparent cursor-pointer disabled:cursor-default"
        >
          {value ? formatPhoneForDisplay(value) || value : '--'}
        </button>
      )}
    </div>
  );
}

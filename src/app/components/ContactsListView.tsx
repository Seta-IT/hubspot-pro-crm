'use client';
// ============================================================================
// STI HUB CRM — lista de Contatos no padrão das telas de referência (componentes
// de ./crm-list). Paginação, busca, filtros e ordenação no servidor
// (GET /api/contacts com limit/offset/sort/search e filtros), só com a carteira do
// usuário. A empresa vem do mapa de empresas (o servidor manda só o companyId).
// ============================================================================
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Company, Contact } from '../../db/types';
import {
  buildContactListParams,
  bulkDeleteGate,
  bulkResultMessage,
  CONTACT_LIST_FILTERS,
  CONTACT_LIST_SORTS,
  CRM_DATE_RANGE_LABELS,
  defaultCrmViews,
  rowsToCsv,
  runBulk,
} from '../lib/crm-list';
import { formatPhoneForDisplay } from '../lib/phone-format';
import { displayContactEmail } from '../../modules/data-health/invented-contact-email';
import { getLeadStatusLabel } from './ui-helpers';
import RecordListView from './crm-list/RecordListView';
import { useCrmListViews } from './crm-list/useCrmListViews';
import { BulkAssignModal, BulkDeleteModal, BulkEditModal, type BulkEditField } from './crm-list/BulkModals';
import { crmRecordRequest, downloadTextFile } from './crm-list/bulk-client';
import type { CrmBulkAction, CrmColumnDef, CrmFilterDef } from './crm-list/types';

export type ContactListRow = Contact & { company?: Company | null };

export const CONTACT_LIST_COLUMNS: Array<{ id: string; label: string; defaultOn: boolean }> = [
  { id: 'lastName', label: 'Sobrenome', defaultOn: true },
  { id: 'email', label: 'E-mail', defaultOn: true },
  { id: 'createdAt', label: 'Data de criação', defaultOn: true },
  { id: 'companies', label: 'Contato → Empresas', defaultOn: true },
  { id: 'primaryCompany', label: 'Contato → Empresa (principal)', defaultOn: true },
  { id: 'companyName', label: 'Nome da empresa', defaultOn: true },
  { id: 'jobTitle', label: 'Posição', defaultOn: true },
  { id: 'phone', label: 'Número de telefone', defaultOn: false },
  { id: 'owner', label: 'Proprietário do contato', defaultOn: false },
  { id: 'leadStatus', label: 'Status do lead', defaultOn: false },
  { id: 'lifecycleStage', label: 'Estágio do ciclo de vida', defaultOn: false },
  { id: 'lastActivityAt', label: 'Data da última atividade', defaultOn: false },
];
const DEFAULT_COLUMNS = CONTACT_LIST_COLUMNS.filter((c) => c.defaultOn).map((c) => c.id);
const ALLOWED_COLUMNS = CONTACT_LIST_COLUMNS.map((c) => c.id);
const SORT_OPTIONS = [
  { value: 'recent', label: 'Data de criação (mais recente)' },
  { value: 'oldest', label: 'Data de criação (mais antiga)' },
  { value: 'name_asc', label: 'Nome (A-Z)' },
  { value: 'name_desc', label: 'Nome (Z-A)' },
];
const DATE_OPTIONS = ['7', '30', '90', '365'].map((v) => ({ value: v, label: CRM_DATE_RANGE_LABELS[v] }));
const LEAD_STATUSES = ['NEW', 'OPEN', 'IN_PROGRESS', 'OPEN_DEAL', 'UNQUALIFIED', 'ATTEMPTED_TO_CONTACT', 'CONNECTED', 'BAD_TIMING'];
export const LIFECYCLE_LABELS: Record<string, string> = {
  SUBSCRIBER: 'Assinante',
  LEAD: 'Lead',
  MQL: 'Lead qualificado para marketing',
  SQL: 'Lead qualificado para vendas',
  OPPORTUNITY: 'Oportunidade',
  CUSTOMER: 'Cliente',
  EVANGELIST: 'Evangelista',
  OTHER: 'Outro',
};
const BUYING_ROLE_LABELS: Record<string, string> = {
  DECISOR: 'Decisor',
  COMPRADOR_ECONOMICO: 'Comprador econômico',
  INFLUENCIADOR_TECNICO: 'Influenciador técnico',
  CAMPEAO: 'Campeão',
  BLOQUEADOR: 'Bloqueador',
  OPERACIONAL: 'Operacional',
};
export const CONTACT_EXPORT_MAX = 5000;

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('pt-BR');
}

function readAssocCompanyIds(c: Contact): string[] {
  const raw = (c.customProperties || {}).associatedCompanyIds;
  return Array.isArray(raw) ? raw.map(String).filter(Boolean) : [];
}

function contactInitials(c: { firstName?: string | null; lastName?: string | null }): string {
  const a = String(c.firstName || '').trim().charAt(0);
  const b = String(c.lastName || '').trim().charAt(0);
  return (a + b).toUpperCase() || '?';
}

const DASH = <span className="text-[#7c98b6]">--</span>;
const txt = (v: unknown) => (String(v ?? '').trim() ? <span>{String(v)}</span> : DASH);

export interface ContactsListViewProps {
  companies: Company[];
  onOpenContact: (id: string) => void;
  onOpenCompany?: (id: string) => void;
  canViewCompanies?: boolean;
  onCreateContact?: () => void;
  canCreateContact?: boolean;
  canEditContacts?: boolean;
  canDeleteContacts?: boolean;
  canExport?: boolean;
  ownerOptions?: Array<{ id: string; name: string }>;
  userKey?: string | null;
  refreshKey?: unknown;
  onBulkChanged?: () => void;
  onShowToast?: (msg: string) => void;
  headerActions?: React.ReactNode;
  /** Testes / screenshot: resposta pronta e fetch injetável. */
  initialRows?: ContactListRow[];
  initialTotal?: number;
  fetcher?: typeof fetch;
}

export default function ContactsListView(props: ContactsListViewProps) {
  const { companies, onOpenContact, onOpenCompany, canViewCompanies = false, onShowToast } = props;
  const canEdit = props.canEditContacts === true;
  const canDelete = props.canDeleteContacts === true;
  const canExport = props.canExport === true;
  const f = useMemo(
    () => props.fetcher || (typeof fetch !== 'undefined' ? (((i: RequestInfo | URL, init?: RequestInit) => fetch(i, init)) as typeof fetch) : undefined),
    [props.fetcher]
  );
  const defaults = useMemo(() => defaultCrmViews(DEFAULT_COLUMNS, { all: 'Todos os contatos', mine: 'Meus contatos' }, { sort: 'recent' }), []);
  const api = useCrmListViews({ object: 'contacts', userKey: props.userKey, defaults, allowedColumns: ALLOWED_COLUMNS, allowedFilters: CONTACT_LIST_FILTERS, allowedSorts: CONTACT_LIST_SORTS });
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ rows: ContactListRow[]; total: number } | null>(props.initialRows ? { rows: props.initialRows, total: props.initialTotal ?? props.initialRows.length } : null);
  const [loading, setLoading] = useState(!props.initialRows);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [modal, setModal] = useState<null | { kind: 'assign' | 'edit' | 'delete'; rows: ContactListRow[]; clear: () => void }>(null);
  const [tick, setTick] = useState(0);
  const seq = useRef(0);
  const skipFirst = useRef(Boolean(props.initialRows));
  const companyMap = useMemo(() => new Map(companies.map((c) => [c.id, c])), [companies]);
  const params = buildContactListParams(api.draft, page).toString();

  const load = useCallback(async () => {
    if (!f) return;
    const my = ++seq.current;
    setLoading(true);
    try {
      const res = await f('/api/contacts?' + params, { cache: 'no-store' });
      const json = (await res.json().catch(() => null)) as { data?: ContactListRow[]; total?: number; error?: string } | null;
      if (my !== seq.current) return;
      if (!res.ok || !json || !Array.isArray(json.data)) {
        setError(res.status === 403 ? 'Seu perfil não tem permissão para ver contatos.' : json?.error || 'Não foi possível carregar os contatos. Tente atualizar.');
        return;
      }
      setData({ rows: json.data, total: typeof json.total === 'number' ? json.total : json.data.length });
      setError(null);
    } catch {
      if (my === seq.current) setError('Não foi possível carregar os contatos. Tente atualizar.');
    } finally {
      if (my === seq.current) setLoading(false);
    }
  }, [f, params]);

  useEffect(() => {
    if (skipFirst.current) {
      skipFirst.current = false;
      return;
    }
    const t = setTimeout(() => void load(), 150);
    return () => clearTimeout(t);
  }, [load, props.refreshKey, tick]);

  const rows = useMemo(
    () => (data?.rows || []).map((c) => (c.company !== undefined && c.company !== null ? c : { ...c, company: c.companyId ? companyMap.get(c.companyId) || null : null })),
    [data, companyMap]
  );
  const total = data?.total || 0;

  const ownerOpts = [{ value: '__none__', label: 'Sem proprietário' }, ...(props.ownerOptions || []).map((o) => ({ value: o.name, label: o.name }))];
  const quickFilters: CrmFilterDef[] = [
    { id: 'owner', label: 'Proprietário do contato', options: ownerOpts },
    { id: 'created', label: 'Data de criação', options: DATE_OPTIONS },
    { id: 'activity', label: 'Data da última atividade', options: [...DATE_OPTIONS, { value: 'NONE', label: 'Sem atividade' }] },
    { id: 'leadStatus', label: 'Status do lead', options: LEAD_STATUSES.map((s) => ({ value: s, label: getLeadStatusLabel(s) })) },
  ];
  const extraFilters: CrmFilterDef[] = [
    { id: 'lifecycleStage', label: 'Estágio do ciclo de vida', options: Object.entries(LIFECYCLE_LABELS).map(([value, label]) => ({ value, label })) },
    { id: 'buyingRole', label: 'Papel na compra', options: Object.entries(BUYING_ROLE_LABELS).map(([value, label]) => ({ value, label })) },
  ];

  const companyLink = (co: Company | null | undefined) =>
    co ? (
      canViewCompanies && onOpenCompany ? (
        <button type="button" onClick={() => onOpenCompany(co.id)} className="text-[#0091ae] font-semibold hover:underline cursor-pointer" data-testid="contacts-row-company">
          {co.name}
        </button>
      ) : (
        <span>{co.name}</span>
      )
    ) : (
      DASH
    );
  const allCompanyIds = (c: ContactListRow) => Array.from(new Set([c.companyId, ...readAssocCompanyIds(c)].filter((x): x is string => Boolean(x))));

  const columns: CrmColumnDef<ContactListRow>[] = [
    { id: 'lastName', label: 'Sobrenome', defaultOn: true, width: 130, render: (c) => txt(c.lastName), csv: (c) => c.lastName || '' },
    { id: 'email', label: 'E-mail', defaultOn: true, width: 210, render: (c) => txt(displayContactEmail(c.email) === '--' ? '' : displayContactEmail(c.email)), csv: (c) => (displayContactEmail(c.email) === '--' ? '' : displayContactEmail(c.email)) },
    { id: 'createdAt', label: 'Data de criação', defaultOn: true, width: 130, render: (c) => txt(fmtDate(c.createdAt)), csv: (c) => fmtDate(c.createdAt) },
    {
      id: 'companies',
      label: 'Contato → Empresas',
      defaultOn: true,
      width: 190,
      render: (c) => {
        const ids = allCompanyIds(c);
        if (!ids.length) return DASH;
        if (ids.length > 1) return <span className="font-semibold">{ids.length} registros</span>;
        return companyLink(companyMap.get(ids[0]) || c.company);
      },
      csv: (c) => allCompanyIds(c).map((id) => companyMap.get(id)?.name || '').filter(Boolean).join(', '),
    },
    { id: 'primaryCompany', label: 'Contato → Empresa (principal)', defaultOn: true, width: 210, render: (c) => companyLink(c.company), csv: (c) => c.company?.name || '' },
    { id: 'companyName', label: 'Nome da empresa', defaultOn: true, render: (c) => txt(c.company?.name || (c.customProperties || {}).companyName), csv: (c) => String(c.company?.name || (c.customProperties || {}).companyName || '') },
    { id: 'jobTitle', label: 'Posição', defaultOn: true, render: (c) => txt(c.jobTitle), csv: (c) => c.jobTitle || '' },
    { id: 'phone', label: 'Número de telefone', defaultOn: false, render: (c) => txt(c.phone ? formatPhoneForDisplay(c.phone) : ''), csv: (c) => c.phone || '' },
    { id: 'owner', label: 'Proprietário do contato', defaultOn: false, render: (c) => txt(c.ownerName || (c.customProperties || {}).ownerName), csv: (c) => String(c.ownerName || (c.customProperties || {}).ownerName || '') },
    { id: 'leadStatus', label: 'Status do lead', defaultOn: false, render: (c) => txt(c.leadStatus ? getLeadStatusLabel(c.leadStatus) : ''), csv: (c) => (c.leadStatus ? getLeadStatusLabel(c.leadStatus) : '') },
    { id: 'lifecycleStage', label: 'Estágio do ciclo de vida', defaultOn: false, render: (c) => txt(LIFECYCLE_LABELS[c.lifecycleStage] || c.lifecycleStage), csv: (c) => LIFECYCLE_LABELS[c.lifecycleStage] || c.lifecycleStage || '' },
    { id: 'lastActivityAt', label: 'Data da última atividade', defaultOn: false, render: (c) => txt(fmtDate(c.lastActivityAt)), csv: (c) => fmtDate(c.lastActivityAt) },
  ];

  const fullName = (c: ContactListRow) => (String(c.firstName || '') + ' ' + String(c.lastName || '')).trim() || 'Contato sem nome';

  const exportView = async (visible: CrmColumnDef<ContactListRow>[]) => {
    if (!f || !canExport) return;
    setExporting(true);
    try {
      const out: ContactListRow[] = [];
      let totalAll = 0;
      for (let offset = 0; offset < CONTACT_EXPORT_MAX; offset += 500) {
        const p = buildContactListParams(api.draft, 1);
        p.set('limit', '500');
        p.set('offset', String(offset));
        const res = await f('/api/contacts?' + p.toString(), { cache: 'no-store' });
        const json = (await res.json().catch(() => null)) as { data?: ContactListRow[]; total?: number } | null;
        if (!res.ok || !json || !Array.isArray(json.data)) {
          onShowToast?.('Não foi possível exportar os contatos.');
          return;
        }
        totalAll = json.total ?? 0;
        out.push(...json.data.map((c) => ({ ...c, company: c.companyId ? companyMap.get(c.companyId) || null : null })));
        if (out.length >= totalAll || !json.data.length) break;
      }
      const limited = out.slice(0, CONTACT_EXPORT_MAX);
      downloadTextFile('contatos.csv', rowsToCsv(['Nome', ...visible.map((c) => c.label)], limited.map((r) => [fullName(r), ...visible.map((c) => c.csv(r))])));
      onShowToast?.(limited.length < totalAll ? 'Exportados ' + limited.length + ' de ' + totalAll + ' contatos (limite por arquivo).' : limited.length + ' contato(s) exportado(s).');
    } finally {
      setExporting(false);
    }
  };

  const afterBulk = (msg: string, clear: () => void) => {
    onShowToast?.(msg);
    clear();
    setModal(null);
    setTick((t) => t + 1);
    props.onBulkChanged?.();
  };
  const runPatch = async (sel: ContactListRow[], body: Record<string, unknown>, clear: () => void) => {
    if (!f) return;
    setBusy(true);
    try {
      const r = await runBulk(sel.map((x) => x.id), (id) => crmRecordRequest('/api/contacts/' + encodeURIComponent(id), 'PATCH', body, f));
      afterBulk(bulkResultMessage(r, 'atualizado', { one: 'contato', many: 'contatos' }), clear);
    } finally {
      setBusy(false);
    }
  };
  const runDelete = async (sel: ContactListRow[], clear: () => void) => {
    if (!f || !canDelete) return;
    setBusy(true);
    try {
      const r = await runBulk(sel.map((x) => x.id), (id) => crmRecordRequest('/api/contacts/' + encodeURIComponent(id), 'DELETE', undefined, f), 2);
      afterBulk(bulkResultMessage(r, 'excluído', { one: 'contato', many: 'contatos' }), clear);
    } finally {
      setBusy(false);
    }
  };

  const editFields: BulkEditField[] = [
    { id: 'jobTitle', label: 'Posição', maxLength: 120 },
    { id: 'department', label: 'Departamento', maxLength: 120 },
    { id: 'leadStatus', label: 'Status do lead', required: true, options: LEAD_STATUSES.map((s) => ({ value: s, label: getLeadStatusLabel(s) })) },
    { id: 'lifecycleStage', label: 'Estágio do ciclo de vida', required: true, options: Object.entries(LIFECYCLE_LABELS).map(([value, label]) => ({ value, label })) },
  ];

  const soon = 'Em breve';
  const bulkActions = (sel: ContactListRow[], clear: () => void): CrmBulkAction[] => {
    const gate = bulkDeleteGate({ canDelete, selectedCount: sel.length });
    const noEdit = 'Seu perfil não tem permissão de editar contatos.';
    const list: CrmBulkAction[] = [
      { id: 'assign', label: 'Atribuir', disabled: !canEdit, hint: canEdit ? undefined : noEdit, onClick: () => setModal({ kind: 'assign', rows: sel, clear }) },
      { id: 'edit', label: 'Editar', disabled: !canEdit, hint: canEdit ? undefined : noEdit, onClick: () => setModal({ kind: 'edit', rows: sel, clear }) },
    ];
    if (gate.visible) list.push({ id: 'delete', label: 'Excluir', danger: true, disabled: !gate.enabled, hint: gate.reason || undefined, onClick: () => setModal({ kind: 'delete', rows: sel, clear }) });
    list.push(
      { id: 'review-assoc', label: 'Revisar associações', disabled: true, hint: soon },
      { id: 'tasks', label: 'Criar tarefas', disabled: true, hint: soon },
      { id: 'segment', label: 'Adicionar ao segmento estático', disabled: true, hint: soon },
      { id: 'workflow', label: 'Inscrever no fluxo de trabalho', disabled: true, hint: soon },
      { id: 'dialer', label: 'Adicionar ao discador', disabled: true, hint: soon, overflow: true },
      {
        id: 'export-selected',
        label: 'Exportar selecionados',
        overflow: true,
        disabled: !canExport,
        hint: canExport ? undefined : 'Seu perfil não tem a alçada "Exportar dados".',
        onClick: () => downloadTextFile('contatos-selecionados.csv', rowsToCsv(['Nome', ...columns.map((c) => c.label)], sel.map((r) => [fullName(r), ...columns.map((c) => c.csv(r))]))),
      }
    );
    return list;
  };

  return (
    <>
      <RecordListView<ContactListRow>
        testId="contacts"
        title="Contatos"
        totalLabel={new Intl.NumberFormat('pt-BR').format(total) + (total === 1 ? ' contato' : ' contatos')}
        noun={{ one: 'contato', many: 'contatos', selected: (n) => n + (n === 1 ? ' contato selecionado' : ' contatos selecionados') }}
        addLabel={props.canCreateContact && props.onCreateContact ? 'Adicionar contatos' : undefined}
        onAdd={props.canCreateContact ? props.onCreateContact : undefined}
        headerActions={props.headerActions}
        api={api}
        defaultColumns={DEFAULT_COLUMNS}
        searchPlaceholder="Pesquisar nome, e-mail, telefone..."
        quickFilters={quickFilters}
        extraFilters={extraFilters}
        sortOptions={SORT_OPTIONS}
        columns={columns}
        nameColumn={{
          label: 'Nome',
          width: 220,
          render: (c) => (
            <span className="inline-flex items-center gap-2 min-w-0">
              <span className="w-6 h-6 rounded-full bg-[#eaf0f6] text-[#516f90] text-[9px] font-semibold flex items-center justify-center shrink-0" aria-hidden>
                {contactInitials(c)}
              </span>
              <button type="button" onClick={() => onOpenContact(c.id)} className="text-[#0091ae] font-semibold hover:underline truncate max-w-[180px] cursor-pointer text-left" data-testid="contacts-row-name">
                {fullName(c)}
              </button>
            </span>
          ),
        }}
        rows={rows}
        rowId={(c) => c.id}
        onOpenRow={(c) => onOpenContact(c.id)}
        loading={loading}
        error={error}
        emptyText="Nenhum contato encontrado com estes filtros."
        total={total}
        page={page}
        onPage={setPage}
        bulkActions={bulkActions}
        canExport={canExport}
        exporting={exporting}
        onExport={(v) => void exportView(v)}
      />
      {modal?.kind === 'assign' ? (
        <BulkAssignModal count={modal.rows.length} noun={modal.rows.length === 1 ? 'contato' : 'contatos'} owners={props.ownerOptions || []} busy={busy} onClose={() => setModal(null)} onConfirm={(o) => void runPatch(modal.rows, { ownerId: o.id, ownerName: o.name }, modal.clear)} testId="contacts" />
      ) : null}
      {modal?.kind === 'edit' ? (
        <BulkEditModal count={modal.rows.length} noun={modal.rows.length === 1 ? 'contato' : 'contatos'} fields={editFields} busy={busy} onClose={() => setModal(null)} onConfirm={(field, value) => void runPatch(modal.rows, { [field]: value || null }, modal.clear)} testId="contacts" />
      ) : null}
      {modal?.kind === 'delete' && canDelete ? (
        <BulkDeleteModal count={modal.rows.length} noun={modal.rows.length === 1 ? 'contato' : 'contatos'} busy={busy} onClose={() => setModal(null)} onConfirm={() => void runDelete(modal.rows, modal.clear)} testId="contacts" />
      ) : null}
    </>
  );
}

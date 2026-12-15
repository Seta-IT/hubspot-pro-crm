'use client';
// ============================================================================
// STI HUB CRM — lista de Empresas no padrão das telas de referência (componentes
// reutilizáveis de ../crm-list): visualizações salvas por usuário, pesquisa,
// filtros rápidos (Proprietário, Data de criação, Data da última atividade, Status
// do lead) + Setor/Estado/ICP, Classificar por, colunas configuráveis, ações em
// massa (Atribuir, Editar, Excluir com confirmação e RBAC) e paginação 25/50/100.
// Filtros, ordenação e paginação rodam no servidor (GET /api/companies/list), só
// com a carteira do usuário. Clicar no nome abre a página da empresa.
// ============================================================================
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Building2, ExternalLink } from 'lucide-react';
import {
  companyListCsv,
  companyListQueryString,
  formatCompanyCount,
  parseCompanyListQuery,
  type CompanyListFacets,
  type CompanyListQuery,
  type CompanyListRow,
} from '../../lib/company-record';
import { bulkDeleteGate, bulkResultMessage, CRM_DATE_RANGE_LABELS, defaultCrmViews, runBulk, type CrmListView } from '../../lib/crm-list';
import { formatPhoneForDisplay } from '../../lib/phone-format';
import { getLeadStatusLabel } from '../ui-helpers';
import RecordAskAiBar from '../record-page/RecordAskAiBar';
import RecordListView from '../crm-list/RecordListView';
import { useCrmListViews } from '../crm-list/useCrmListViews';
import { BulkAssignModal, BulkDeleteModal, BulkEditModal, type BulkEditField } from '../crm-list/BulkModals';
import { crmRecordRequest, downloadTextFile } from '../crm-list/bulk-client';
import type { CrmBulkAction, CrmColumnDef, CrmFilterDef } from '../crm-list/types';

export type CompanyColumnId = 'contacts' | 'domain' | 'email' | 'industry' | 'notes' | 'phone' | 'address' | 'icp' | 'website' | 'parent' | 'owner' | 'leadStatus' | 'cnpj' | 'city' | 'state' | 'deals';

export const COMPANY_LIST_COLUMNS: Array<{ id: CompanyColumnId; label: string; defaultOn: boolean }> = [
  { id: 'contacts', label: 'Empresa → Contatos', defaultOn: true },
  { id: 'domain', label: 'Nome de domínio', defaultOn: true },
  { id: 'email', label: 'E-mail principal', defaultOn: true },
  { id: 'industry', label: 'Setor', defaultOn: true },
  { id: 'notes', label: 'Notas', defaultOn: true },
  { id: 'phone', label: 'Número de telefone', defaultOn: true },
  { id: 'address', label: 'Endereço', defaultOn: true },
  { id: 'icp', label: 'ICP', defaultOn: true },
  { id: 'website', label: 'URL do site', defaultOn: true },
  { id: 'parent', label: 'Empresa principal', defaultOn: true },
  { id: 'owner', label: 'Proprietário da empresa', defaultOn: false },
  { id: 'leadStatus', label: 'Status do lead', defaultOn: false },
  { id: 'cnpj', label: 'CNPJ', defaultOn: false },
  { id: 'city', label: 'Cidade', defaultOn: false },
  { id: 'state', label: 'Estado', defaultOn: false },
  { id: 'deals', label: 'Empresa → Negócios', defaultOn: false },
];

const DEFAULT_COLUMNS = COMPANY_LIST_COLUMNS.filter((c) => c.defaultOn).map((c) => c.id as string);
const ALLOWED_COLUMNS = COMPANY_LIST_COLUMNS.map((c) => c.id as string);
const COMPANY_FILTERS = ['q', 'owner', 'created', 'activity', 'leadStatus', 'industry', 'state', 'icp'] as const;
const SORT_OPTIONS = [
  { value: 'name:asc', label: 'Nome (A-Z)' },
  { value: 'name:desc', label: 'Nome (Z-A)' },
  { value: 'createdAt:desc', label: 'Data de criação (mais recente)' },
  { value: 'createdAt:asc', label: 'Data de criação (mais antiga)' },
  { value: 'lastActivityAt:desc', label: 'Última atividade (mais recente)' },
  { value: 'contacts:desc', label: 'Mais contatos' },
];
const SORTS = SORT_OPTIONS.map((s) => s.value);
const DATE_OPTIONS = ['7', '30', '90', '365'].map((v) => ({ value: v, label: CRM_DATE_RANGE_LABELS[v] }));
const ICP_OPTIONS = [
  { value: 'TIER_1', label: 'Tier 1' },
  { value: 'TIER_2', label: 'Tier 2' },
  { value: 'TIER_3', label: 'Tier 3' },
  { value: 'TARGET', label: 'Conta alvo ABM' },
  { value: 'NONE', label: 'Sem ICP' },
];

export interface CompanyListResponse {
  data: CompanyListRow[];
  total: number;
  page: number;
  perPage: number;
  pages: number;
  facets: CompanyListFacets;
  /** Alçada "Exportar dados" do perfil (o servidor recusa o CSV sem ela). */
  canExport?: boolean;
}

type ListLoad = { state: 'loading' } | { state: 'ready'; res: CompanyListResponse } | { state: 'forbidden' } | { state: 'error'; message: string };

export interface CompaniesListViewProps {
  onOpenCompany: (id: string) => void;
  onOpenContact?: (id: string) => void;
  canViewContacts?: boolean;
  onCreateCompany?: () => void;
  canCreateCompany?: boolean;
  /** RBAC crm.companies: edit (Atribuir/Editar em massa) e delete (Excluir em massa). */
  canEditCompanies?: boolean;
  canDeleteCompanies?: boolean;
  /** Usuários ativos (Atribuir proprietário). */
  ownerOptions?: Array<{ id: string; name: string }>;
  /** Id/e-mail da sessão: as visualizações ficam salvas por usuário. */
  userKey?: string | null;
  /** Depois de ações em massa (recarrega a base de empresas da tela). */
  onBulkChanged?: () => void;
  /** Muda quando a base de empresas muda (recarrega a página atual). */
  refreshKey?: unknown;
  onShowToast?: (msg: string) => void;
  /** Testes / screenshot: resposta pronta e fetch injetável (sem rede). */
  initialResponse?: CompanyListResponse;
  initialQuery?: Partial<CompanyListQuery>;
  fetcher?: typeof fetch;
}

/** Visualização salva -> consulta do servidor (GET /api/companies/list). */
export function companyQueryFromView(view: CrmListView, page: number): CompanyListQuery {
  const f = view.filters;
  const [sort, dir] = (view.sort || 'name:asc').split(':');
  return parseCompanyListQuery({
    view: view.builtin === 'MINE' ? 'MINE' : 'ALL',
    q: f.q,
    owner: f.owner,
    created: f.created,
    activity: f.activity,
    leadStatus: f.leadStatus,
    industry: f.industry,
    state: f.state,
    icp: f.icp,
    sort,
    dir,
    page: String(page),
    perPage: String(view.perPage),
  });
}

function initialsOf(name: string): string {
  const w = String(name || '').trim().split(/\s+/).filter(Boolean);
  return (w.length > 1 ? w[0][0] + w[1][0] : String(w[0] || 'E').slice(0, 2)).toUpperCase();
}

const DASH = <span className="text-[#7c98b6]">--</span>;
const txt = (v: unknown) => (String(v ?? '').trim() ? <span>{String(v)}</span> : DASH);

export default function CompaniesListView(props: CompaniesListViewProps) {
  const { onOpenCompany, onOpenContact, canViewContacts = false, onCreateCompany, canCreateCompany = false, refreshKey, onShowToast, initialResponse, fetcher } = props;
  const canEdit = props.canEditCompanies === true;
  const canDelete = props.canDeleteCompanies === true;
  const f = useMemo(
    () => fetcher || (typeof fetch !== 'undefined' ? (((i: RequestInfo | URL, init?: RequestInit) => fetch(i, init)) as typeof fetch) : undefined),
    [fetcher]
  );
  const defaults = useMemo(() => {
    const d = defaultCrmViews(DEFAULT_COLUMNS, { all: 'Todas as empresas', mine: 'Minhas empresas' }, { sort: 'name:asc' });
    if (props.initialQuery?.view === 'MINE') return [d[1], d[0]];
    return d;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const api = useCrmListViews({ object: 'companies', userKey: props.userKey, defaults, allowedColumns: ALLOWED_COLUMNS, allowedFilters: COMPANY_FILTERS, allowedSorts: SORTS });
  const [page, setPage] = useState(props.initialQuery?.page || 1);
  const [load, setLoad] = useState<ListLoad>(initialResponse ? { state: 'ready', res: initialResponse } : { state: 'loading' });
  const [exporting, setExporting] = useState(false);
  const [modal, setModal] = useState<null | { kind: 'assign' | 'edit' | 'delete'; rows: CompanyListRow[]; clear: () => void }>(null);
  const [busy, setBusy] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const seq = useRef(0);
  const skipFirst = useRef(Boolean(initialResponse));
  const query = useMemo(() => companyQueryFromView(api.draft, page), [api.draft, page]);
  const qs = companyListQueryString(query);

  const fetchPage = useCallback(async () => {
    if (!f) return;
    const my = ++seq.current;
    setLoad((l) => (l.state === 'ready' ? l : { state: 'loading' }));
    try {
      const res = await f('/api/companies/list' + (qs ? '?' + qs : ''), { cache: 'no-store' });
      const json = (await res.json().catch(() => null)) as (CompanyListResponse & { error?: string }) | null;
      if (my !== seq.current) return;
      if (res.status === 403) setLoad({ state: 'forbidden' });
      else if (!res.ok || !json || !Array.isArray(json.data)) setLoad({ state: 'error', message: json?.error || 'Não foi possível carregar as empresas.' });
      else setLoad({ state: 'ready', res: json });
    } catch {
      if (my === seq.current) setLoad({ state: 'error', message: 'Não foi possível carregar as empresas.' });
    }
  }, [f, qs]);

  useEffect(() => {
    if (skipFirst.current) {
      skipFirst.current = false;
      return;
    }
    void fetchPage();
  }, [fetchPage, refreshKey, reloadTick]);

  const res = load.state === 'ready' ? load.res : null;
  const rows = res?.data || [];
  const facets = res?.facets || { owners: [], industries: [], leadStatuses: [], states: [] };
  const total = res?.total || 0;

  const quickFilters: CrmFilterDef[] = [
    { id: 'owner', label: 'Proprietário da empresa', options: facets.owners.map((o) => ({ value: o, label: o })) },
    { id: 'created', label: 'Data de criação', options: DATE_OPTIONS },
    { id: 'activity', label: 'Data da última atividade', options: [...DATE_OPTIONS, { value: 'NONE', label: 'Sem atividade' }] },
    { id: 'leadStatus', label: 'Status do lead', options: facets.leadStatuses.map((s) => ({ value: s, label: getLeadStatusLabel(s) })) },
  ];
  const extraFilters: CrmFilterDef[] = [
    { id: 'industry', label: 'Setor', options: facets.industries.map((s) => ({ value: s, label: s })) },
    { id: 'state', label: 'Estado', options: facets.states.map((s) => ({ value: s, label: s })) },
    { id: 'icp', label: 'ICP', options: ICP_OPTIONS },
  ];

  const contactsCell = (r: CompanyListRow) => {
    if (!r.contactsCount) return DASH;
    if (r.contactsCount > 1 || !r.primaryContact) return <span className="font-semibold">{r.contactsCount} registros</span>;
    const c = r.primaryContact;
    return (
      <span className="inline-flex items-center gap-1.5 min-w-0">
        <span className="w-5 h-5 rounded-full bg-[#eaf0f6] text-[#516f90] text-[9px] font-semibold flex items-center justify-center shrink-0">{initialsOf(c.name)}</span>
        {canViewContacts && onOpenContact ? (
          <button type="button" onClick={() => onOpenContact(c.id)} className="text-[#0091ae] font-semibold hover:underline truncate cursor-pointer">
            {c.name}
          </button>
        ) : (
          <span className="truncate">{c.name}</span>
        )}
      </span>
    );
  };

  const columns: CrmColumnDef<CompanyListRow>[] = [
    { id: 'contacts', label: 'Empresa → Contatos', defaultOn: true, width: 190, render: contactsCell, csv: (r) => r.primaryContact?.name || (r.contactsCount ? r.contactsCount + ' registros' : '') },
    {
      id: 'domain',
      label: 'Nome de domínio',
      defaultOn: true,
      render: (r) =>
        r.domain ? (
          <span className="inline-flex items-center gap-1">
            {r.domain}
            {r.domainHref ? (
              <a href={r.domainHref} target="_blank" rel="noopener noreferrer" aria-label={'Abrir ' + r.domain} className="text-[#0091ae]">
                <ExternalLink className="w-3 h-3" />
              </a>
            ) : null}
          </span>
        ) : (
          DASH
        ),
      csv: (r) => r.domain,
    },
    { id: 'email', label: 'E-mail principal', defaultOn: true, render: (r) => txt(r.email), csv: (r) => r.email },
    { id: 'industry', label: 'Setor', defaultOn: true, render: (r) => txt(r.industry), csv: (r) => r.industry },
    { id: 'notes', label: 'Notas', defaultOn: true, width: 200, render: (r) => txt(r.notes), csv: (r) => r.notes },
    { id: 'phone', label: 'Número de telefone', defaultOn: true, render: (r) => txt(r.phone ? formatPhoneForDisplay(r.phone) : ''), csv: (r) => r.phone },
    { id: 'address', label: 'Endereço', defaultOn: true, width: 220, render: (r) => txt(r.address), csv: (r) => r.address },
    { id: 'icp', label: 'ICP', defaultOn: true, width: 100, render: (r) => txt(r.icpLabel), csv: (r) => r.icpLabel },
    { id: 'website', label: 'URL do site', defaultOn: true, render: (r) => txt(r.website), csv: (r) => r.website || '' },
    {
      id: 'parent',
      label: 'Empresa principal',
      defaultOn: true,
      render: (r) =>
        r.parentCompany ? (
          <button type="button" onClick={() => onOpenCompany(r.parentCompany!.id)} className="text-[#0091ae] font-semibold hover:underline cursor-pointer">
            {r.parentCompany.name}
          </button>
        ) : (
          DASH
        ),
      csv: (r) => r.parentCompany?.name || '',
    },
    { id: 'owner', label: 'Proprietário da empresa', defaultOn: false, render: (r) => txt(r.ownerName), csv: (r) => r.ownerName },
    { id: 'leadStatus', label: 'Status do lead', defaultOn: false, render: (r) => txt(r.leadStatus ? getLeadStatusLabel(r.leadStatus) : ''), csv: (r) => r.leadStatus },
    { id: 'cnpj', label: 'CNPJ', defaultOn: false, render: (r) => txt(r.cnpj), csv: (r) => r.cnpj },
    { id: 'city', label: 'Cidade', defaultOn: false, render: (r) => txt(r.city), csv: (r) => r.city },
    { id: 'state', label: 'Estado', defaultOn: false, width: 90, render: (r) => txt(r.state), csv: (r) => r.state },
    { id: 'deals', label: 'Empresa → Negócios', defaultOn: false, render: (r) => (r.dealsCount ? <span>{r.dealsCount} registros</span> : DASH), csv: (r) => String(r.dealsCount || '') },
  ];

  const exportAll = async () => {
    if (!f) return;
    setExporting(true);
    try {
      const q = companyListQueryString({ ...query, page: 1 });
      const r = await f('/api/companies/list?' + (q ? q + '&' : '') + 'format=csv', { cache: 'no-store' });
      const json = (await r.json().catch(() => null)) as { data?: { csv?: string; exported?: number; total?: number }; error?: string } | null;
      if (!r.ok || !json?.data?.csv) {
        onShowToast?.(json?.error || 'Não foi possível exportar as empresas.');
        return;
      }
      downloadTextFile('empresas.csv', json.data.csv);
      const { exported = 0, total: t = 0 } = json.data;
      onShowToast?.(exported < t ? 'Exportadas ' + exported + ' de ' + t + ' empresas (limite por arquivo).' : exported + ' empresa(s) exportada(s).');
    } finally {
      setExporting(false);
    }
  };

  const afterBulk = (msg: string, clear: () => void) => {
    onShowToast?.(msg);
    clear();
    setModal(null);
    setReloadTick((t) => t + 1);
    props.onBulkChanged?.();
  };
  const runPatch = async (rows: CompanyListRow[], body: Record<string, unknown>, clear: () => void) => {
    if (!f) return;
    setBusy(true);
    try {
      const r = await runBulk(rows.map((x) => x.id), (id) => crmRecordRequest('/api/companies/' + encodeURIComponent(id), 'PATCH', body, f));
      afterBulk(bulkResultMessage(r, 'atualizada', { one: 'empresa', many: 'empresas' }), clear);
    } finally {
      setBusy(false);
    }
  };
  const runDelete = async (rows: CompanyListRow[], clear: () => void) => {
    if (!f || !canDelete) return;
    setBusy(true);
    try {
      const r = await runBulk(rows.map((x) => x.id), (id) => crmRecordRequest('/api/companies/' + encodeURIComponent(id), 'DELETE', undefined, f), 2);
      afterBulk(bulkResultMessage(r, 'excluída', { one: 'empresa', many: 'empresas' }), clear);
    } finally {
      setBusy(false);
    }
  };

  const editFields: BulkEditField[] = [
    { id: 'industry', label: 'Setor', maxLength: 80 },
    { id: 'city', label: 'Cidade', maxLength: 80 },
    { id: 'state', label: 'Estado (UF)', maxLength: 2 },
    { id: 'icpTier', label: 'ICP', options: ICP_OPTIONS.slice(0, 3) },
  ];

  const soon = 'Em breve';
  const bulkActions = (sel: CompanyListRow[], clear: () => void): CrmBulkAction[] => {
    const gate = bulkDeleteGate({ canDelete, selectedCount: sel.length });
    const noEdit = 'Seu perfil não tem permissão de editar empresas.';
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
      { id: 'export-selected', label: 'Exportar selecionadas', overflow: true, disabled: res?.canExport === false, hint: res?.canExport === false ? 'Seu perfil não tem a alçada "Exportar dados".' : undefined, onClick: () => downloadTextFile('empresas-selecionadas.csv', companyListCsv(sel)) }
    );
    return list;
  };

  const filterLabels = Object.entries(api.draft.filters).filter(([, v]) => v).map(([k, v]) => k + ': ' + v);

  return (
    <>
      {load.state === 'forbidden' ? (
        <div className="rounded-lg border border-[#cbd6e2] bg-white p-6 text-center text-sm text-[#516f90]" data-testid="companies-forbidden">
          Seu perfil não tem permissão para ver empresas.
        </div>
      ) : (
        <RecordListView<CompanyListRow>
          testId="companies"
          title="Empresas"
          totalLabel={formatCompanyCount(total)}
          noun={{ one: 'empresa', many: 'empresas', selected: (n) => n + (n === 1 ? ' empresa selecionada' : ' empresas selecionadas') }}
          addLabel={canCreateCompany && onCreateCompany ? 'Adicionar empresas' : undefined}
          onAdd={canCreateCompany ? onCreateCompany : undefined}
          api={api}
          defaultColumns={DEFAULT_COLUMNS}
          searchPlaceholder="Pesquisar nome, domínio, CNPJ..."
          quickFilters={quickFilters}
          extraFilters={extraFilters}
          sortOptions={SORT_OPTIONS}
          columns={columns}
          nameColumn={{
            label: 'Nome da empresa',
            render: (r) => (
              <span className="inline-flex items-center gap-2 min-w-0">
                <span className="w-6 h-6 rounded bg-[#eaf0f6] text-[#516f90] flex items-center justify-center shrink-0" aria-hidden>
                  <Building2 className="w-3.5 h-3.5" />
                </span>
                <button type="button" onClick={() => onOpenCompany(r.id)} className="text-[#0091ae] font-semibold hover:underline truncate max-w-[200px] cursor-pointer text-left" data-testid="companies-row-name">
                  {r.name || 'Empresa sem nome'}
                </button>
              </span>
            ),
          }}
          rows={rows}
          rowId={(r) => r.id}
          onOpenRow={(r) => onOpenCompany(r.id)}
          loading={load.state === 'loading'}
          error={load.state === 'error' ? load.message : null}
          emptyText="Nenhuma empresa encontrada com estes filtros."
          total={total}
          page={res?.page || page}
          onPage={setPage}
          bulkActions={bulkActions}
          canExport={res?.canExport !== false}
          exporting={exporting}
          onExport={() => void exportAll()}
          footer={<RecordAskAiBar context={{ kind: 'company_list', total, filters: [api.saved.name, ...filterLabels] }} testId="companies-ask-ai" />}
        />
      )}
      {modal?.kind === 'assign' ? (
        <BulkAssignModal count={modal.rows.length} noun={modal.rows.length === 1 ? 'empresa' : 'empresas'} owners={props.ownerOptions || []} busy={busy} onClose={() => setModal(null)} onConfirm={(o) => void runPatch(modal.rows, { ownerName: o.name }, modal.clear)} testId="companies" />
      ) : null}
      {modal?.kind === 'edit' ? (
        <BulkEditModal
          count={modal.rows.length}
          noun={modal.rows.length === 1 ? 'empresa' : 'empresas'}
          fields={editFields}
          busy={busy}
          onClose={() => setModal(null)}
          onConfirm={(field, value) => void runPatch(modal.rows, { [field]: field === 'icpTier' ? value || null : field === 'state' ? value.toUpperCase() : value }, modal.clear)}
          testId="companies"
        />
      ) : null}
      {modal?.kind === 'delete' && canDelete ? (
        <BulkDeleteModal count={modal.rows.length} noun={modal.rows.length === 1 ? 'empresa' : 'empresas'} busy={busy} onClose={() => setModal(null)} onConfirm={() => void runDelete(modal.rows, modal.clear)} testId="companies" />
      ) : null}
    </>
  );
}


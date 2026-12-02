'use client';
// ============================================================================
// STI-hub — lista de Empresas (estilo HubSpot): visões "Todas as empresas" / "Minhas
// empresas", busca, filtros rápidos (Proprietário, Data de criação, Data da última
// atividade, Status do lead) + filtros avançados (Setor, Estado, ICP), Classificar por,
// editar colunas, exportar, seleção, rodapé com total, paginação e "N por página".
// Filtros, ordenação e paginação rodam no servidor (GET /api/companies/list), só com a
// carteira do usuário. Clicar no nome abre a página da empresa.
// ============================================================================
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Columns3, Download, ExternalLink, Plus, Search, SlidersHorizontal, X } from 'lucide-react';
import {
  COMPANY_LIST_PAGE_SIZES,
  companyListCsv,
  companyListQueryString,
  formatCompanyCount,
  paginationItems,
  parseCompanyListQuery,
  type CompanyListFacets,
  type CompanyListQuery,
  type CompanyListRow,
} from '../../lib/company-record';
import { formatPhoneForDisplay } from '../../lib/phone-format';
import { getLeadStatusLabel } from '../ui-helpers';
import RecordAskAiBar from '../record-page/RecordAskAiBar';

export type CompanyColumnId = 'contacts' | 'domain' | 'email' | 'industry' | 'notes' | 'phone' | 'address' | 'icp' | 'website' | 'parent' | 'owner' | 'leadStatus';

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
];

const COLUMNS_STORAGE_KEY = 'stihub.crm.companies.columns.v1';

const RANGE_OPTIONS: Array<{ value: CompanyListQuery['created']; label: string }> = [
  { value: 'ANY', label: 'Qualquer data' },
  { value: '7', label: 'Últimos 7 dias' },
  { value: '30', label: 'Últimos 30 dias' },
  { value: '90', label: 'Últimos 90 dias' },
  { value: '365', label: 'Últimos 12 meses' },
];

const SORT_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'name:asc', label: 'Nome (A-Z)' },
  { value: 'name:desc', label: 'Nome (Z-A)' },
  { value: 'createdAt:desc', label: 'Data de criação (mais recente)' },
  { value: 'createdAt:asc', label: 'Data de criação (mais antiga)' },
  { value: 'lastActivityAt:desc', label: 'Última atividade (mais recente)' },
  { value: 'contacts:desc', label: 'Mais contatos' },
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
  /** Muda quando a base de empresas muda (recarrega a página atual). */
  refreshKey?: unknown;
  onShowToast?: (msg: string) => void;
  /** Testes / screenshot: resposta pronta e fetch injetável (sem rede). */
  initialResponse?: CompanyListResponse;
  initialQuery?: Partial<CompanyListQuery>;
  fetcher?: typeof fetch;
}

function readColumns(): CompanyColumnId[] {
  const def = COMPANY_LIST_COLUMNS.filter((c) => c.defaultOn).map((c) => c.id);
  if (typeof window === 'undefined') return def;
  try {
    const raw = JSON.parse(window.localStorage.getItem(COLUMNS_STORAGE_KEY) || 'null');
    if (!Array.isArray(raw)) return def;
    const ok = raw.filter((x): x is CompanyColumnId => COMPANY_LIST_COLUMNS.some((c) => c.id === x));
    return ok.length ? ok : def;
  } catch {
    return def;
  }
}

function initialsOf(name: string): string {
  const w = String(name || '').trim().split(/\s+/).filter(Boolean);
  return (w.length > 1 ? `${w[0][0]}${w[1][0]}` : String(w[0] || 'E').slice(0, 2)).toUpperCase();
}

function downloadCsv(filename: string, csv: string) {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const SELECT = 'px-2 py-1.5 rounded-md border border-[#cbd6e2] bg-white text-[11px] font-semibold text-[#33475b] cursor-pointer';
const CELL = 'py-2.5 px-3 text-xs text-[#33475b] align-top';

export default function CompaniesListView(props: CompaniesListViewProps) {
  const { onOpenCompany, onOpenContact, canViewContacts = false, onCreateCompany, canCreateCompany = false, refreshKey, onShowToast, initialResponse, fetcher } = props;
  const f = useMemo(
    () => fetcher || (typeof fetch !== 'undefined' ? ((i: RequestInfo | URL, init?: RequestInit) => fetch(i, init)) as typeof fetch : undefined),
    [fetcher]
  );
  const [query, setQuery] = useState<CompanyListQuery>(() => ({ ...parseCompanyListQuery({}), ...(props.initialQuery || {}) }));
  const [searchDraft, setSearchDraft] = useState(query.q);
  const [load, setLoad] = useState<ListLoad>(initialResponse ? { state: 'ready', res: initialResponse } : { state: 'loading' });
  const [advanced, setAdvanced] = useState(Boolean(query.industry || query.state || query.icp));
  const [columns, setColumns] = useState<CompanyColumnId[]>(() => COMPANY_LIST_COLUMNS.filter((c) => c.defaultOn).map((c) => c.id));
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [selected, setSelected] = useState<Record<string, CompanyListRow>>({});
  const [exporting, setExporting] = useState(false);
  const seq = useRef(0);
  const skipFirst = useRef(Boolean(initialResponse));

  useEffect(() => setColumns(readColumns()), []);
  const saveColumns = (next: CompanyColumnId[]) => {
    setColumns(next);
    try {
      window.localStorage.setItem(COLUMNS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // preferência local; sem armazenamento segue a padrão
    }
  };

  const fetchPage = useCallback(async () => {
    if (!f) return;
    const my = ++seq.current;
    try {
      const qs = companyListQueryString(query);
      const res = await f(`/api/companies/list${qs ? `?${qs}` : ''}`, { cache: 'no-store' });
      const json = (await res.json().catch(() => null)) as (CompanyListResponse & { error?: string }) | null;
      if (my !== seq.current) return;
      if (res.status === 403) setLoad({ state: 'forbidden' });
      else if (!res.ok || !json || !Array.isArray(json.data)) setLoad({ state: 'error', message: json?.error || 'Não foi possível carregar as empresas.' });
      else setLoad({ state: 'ready', res: json });
    } catch {
      if (my === seq.current) setLoad({ state: 'error', message: 'Não foi possível carregar as empresas.' });
    }
  }, [f, query]);

  useEffect(() => {
    if (skipFirst.current) {
      skipFirst.current = false;
      return;
    }
    void fetchPage();
  }, [fetchPage, refreshKey]);

  // Busca com espera curta (não dispara a cada tecla).
  useEffect(() => {
    if (searchDraft === query.q) return;
    const t = setTimeout(() => setQuery((q) => ({ ...q, q: searchDraft.trim(), page: 1 })), 300);
    return () => clearTimeout(t);
  }, [searchDraft, query.q]);

  const set = (patch: Partial<CompanyListQuery>) => setQuery((q) => ({ ...q, ...patch, page: patch.page ?? 1 }));
  const res = load.state === 'ready' ? load.res : null;
  const rows = res?.data || [];
  const facets = res?.facets || { owners: [], industries: [], leadStatuses: [], states: [] };
  const activeFilters = [
    query.owner && `Proprietário: ${query.owner}`,
    query.created !== 'ANY' && `Criação: ${RANGE_OPTIONS.find((o) => o.value === query.created)?.label}`,
    query.activity !== 'ANY' && `Última atividade: ${query.activity === 'NONE' ? 'Sem atividade' : RANGE_OPTIONS.find((o) => o.value === query.activity)?.label}`,
    query.leadStatus && `Status do lead: ${getLeadStatusLabel(query.leadStatus)}`,
    query.industry && `Setor: ${query.industry}`,
    query.state && `Estado: ${query.state}`,
    query.icp && `ICP: ${query.icp}`,
    query.q && `Busca: ${query.q}`,
  ].filter(Boolean) as string[];
  const selectedRows = Object.values(selected);
  const allOnPage = rows.length > 0 && rows.every((r) => selected[r.id]);
  const show = (id: CompanyColumnId) => columns.includes(id);

  const exportAll = async () => {
    if (!f) return;
    setExporting(true);
    try {
      const qs = companyListQueryString({ ...query, page: 1 });
      const r = await f(`/api/companies/list?${qs ? `${qs}&` : ''}format=csv`, { cache: 'no-store' });
      const json = (await r.json().catch(() => null)) as { data?: { csv?: string; filename?: string; exported?: number; total?: number }; error?: string } | null;
      if (!r.ok || !json?.data?.csv) {
        onShowToast?.(json?.error || 'Não foi possível exportar as empresas.');
        return;
      }
      downloadCsv('empresas.csv', json.data.csv);
      const { exported = 0, total = 0 } = json.data;
      onShowToast?.(exported < total ? `Exportadas ${exported} de ${total} empresas (limite por arquivo).` : `${exported} empresa(s) exportada(s).`);
    } finally {
      setExporting(false);
    }
  };

  const contactsCell = (r: CompanyListRow) => {
    if (!r.contactsCount) return <span className="text-[#7c98b6]">--</span>;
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

  return (
    <div className="space-y-3 pb-20" data-testid="companies-list">
      {/* Visões */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#cbd6e2]">
        <div className="flex items-center gap-1">
          {(
            [
              { id: 'ALL', label: 'Todas as empresas' },
              { id: 'MINE', label: 'Minhas empresas' },
            ] as const
          ).map((v) => (
            <button
              key={v.id}
              type="button"
              onClick={() => set({ view: v.id })}
              className={`relative px-3.5 py-2.5 text-xs font-semibold cursor-pointer ${query.view === v.id ? 'text-[#0091ae]' : 'text-[#516f90] hover:text-[#33475b]'}`}
              data-testid={`companies-view-${v.id}`}
            >
              {v.label}
              {query.view === v.id ? <span className="absolute bottom-0 left-0 right-0 h-[3px] bg-[#0091ae]" /> : null}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2 pb-1.5">
          {res?.canExport === false ? null : <button type="button" onClick={() => void exportAll()} disabled={exporting || !res?.total} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[4px] border border-[#cbd6e2] bg-white text-[#33475b] text-xs font-semibold hover:bg-[#f5f8fa] disabled:opacity-50 cursor-pointer" data-testid="companies-export">
            <Download className="w-3.5 h-3.5" /> {exporting ? 'Exportando...' : 'Exportar'}
          </button>}
          {canCreateCompany && onCreateCompany ? (
            <button type="button" onClick={onCreateCompany} className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-[4px] bg-accent hover:bg-accent-hover text-white text-xs font-semibold cursor-pointer" data-testid="companies-add">
              <Plus className="w-3.5 h-3.5" /> Adicionar empresas
            </button>
          ) : null}
        </div>
      </div>

      {/* Busca + filtros rápidos */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-64">
          <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[#7c98b6]" />
          <input
            type="search"
            value={searchDraft}
            onChange={(e) => setSearchDraft(e.target.value)}
            placeholder="Pesquisar nome, domínio, CNPJ..."
            aria-label="Pesquisar empresas"
            className="w-full pl-8 pr-3 py-1.5 rounded-md border border-[#cbd6e2] text-xs"
            data-testid="companies-search"
          />
        </div>
        <select value={query.owner} onChange={(e) => set({ owner: e.target.value })} className={SELECT} aria-label="Proprietário da empresa" data-testid="companies-filter-owner">
          <option value="">Proprietário da empresa</option>
          {facets.owners.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
        <select value={query.created} onChange={(e) => set({ created: e.target.value as CompanyListQuery['created'] })} className={SELECT} aria-label="Data de criação" data-testid="companies-filter-created">
          {RANGE_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.value === 'ANY' ? 'Data de criação' : o.label}
            </option>
          ))}
        </select>
        <select value={query.activity} onChange={(e) => set({ activity: e.target.value as CompanyListQuery['activity'] })} className={SELECT} aria-label="Data da última atividade" data-testid="companies-filter-activity">
          {RANGE_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.value === 'ANY' ? 'Data da última atividade' : o.label}
            </option>
          ))}
          <option value="NONE">Sem atividade</option>
        </select>
        <select value={query.leadStatus} onChange={(e) => set({ leadStatus: e.target.value })} className={SELECT} aria-label="Status do lead" data-testid="companies-filter-lead">
          <option value="">Status do lead</option>
          {facets.leadStatuses.map((s) => (
            <option key={s} value={s}>
              {getLeadStatusLabel(s)}
            </option>
          ))}
        </select>
        <button type="button" onClick={() => setAdvanced((v) => !v)} className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0091ae] hover:underline cursor-pointer" data-testid="companies-advanced">
          <SlidersHorizontal className="w-3.5 h-3.5" /> {advanced ? 'Ocultar filtros avançados' : '+ Filtros avançados'}
        </button>
        <div className="ml-auto flex items-center gap-2">
          <select
            value={`${query.sort}:${query.dir}`}
            onChange={(e) => {
              const [sort, dir] = e.target.value.split(':') as [CompanyListQuery['sort'], CompanyListQuery['dir']];
              set({ sort, dir });
            }}
            className={SELECT}
            aria-label="Classificar por"
            data-testid="companies-sort"
          >
            {SORT_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                Classificar por: {o.label}
              </option>
            ))}
          </select>
          <div className="relative">
            <button type="button" onClick={() => setColumnsOpen((v) => !v)} className="inline-flex items-center gap-1 px-2 py-1.5 rounded-md border border-[#cbd6e2] bg-white text-[11px] font-semibold text-[#33475b] cursor-pointer" data-testid="companies-columns">
              <Columns3 className="w-3.5 h-3.5" /> Editar colunas
            </button>
            {columnsOpen ? (
              <div className="absolute right-0 mt-1 z-30 w-56 rounded-lg border border-[#cbd6e2] bg-white shadow-lg p-2 space-y-1" data-testid="companies-columns-menu">
                {COMPANY_LIST_COLUMNS.map((c) => (
                  <label key={c.id} className="flex items-center gap-2 text-xs text-[#33475b] cursor-pointer">
                    <input type="checkbox" checked={show(c.id)} onChange={(e) => saveColumns(e.target.checked ? [...columns, c.id] : columns.filter((x) => x !== c.id))} />
                    {c.label}
                  </label>
                ))}
                <button type="button" onClick={() => setColumnsOpen(false)} className="w-full mt-1 text-[11px] font-semibold text-[#0091ae] hover:underline cursor-pointer">
                  Fechar
                </button>
              </div>
            ) : null}
          </div>
        </div>
      </div>
      {advanced ? (
        <div className="flex flex-wrap items-center gap-2" data-testid="companies-advanced-row">
          <select value={query.industry} onChange={(e) => set({ industry: e.target.value })} className={SELECT} aria-label="Setor">
            <option value="">Setor</option>
            {facets.industries.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          <select value={query.state} onChange={(e) => set({ state: e.target.value })} className={SELECT} aria-label="Estado">
            <option value="">Estado</option>
            {facets.states.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          <select value={query.icp} onChange={(e) => set({ icp: e.target.value })} className={SELECT} aria-label="ICP">
            <option value="">ICP</option>
            <option value="TIER_1">Tier 1</option>
            <option value="TIER_2">Tier 2</option>
            <option value="TIER_3">Tier 3</option>
            <option value="TARGET">Conta alvo ABM</option>
            <option value="NONE">Sem ICP</option>
          </select>
        </div>
      ) : null}
      {activeFilters.length ? (
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]" data-testid="companies-active-filters">
          {activeFilters.map((t) => (
            <span key={t} className="px-2 py-0.5 rounded-full bg-[#eaf0f6] text-[#33475b] font-semibold">
              {t}
            </span>
          ))}
          <button
            type="button"
            onClick={() => {
              setSearchDraft('');
              setQuery((q) => ({ ...parseCompanyListQuery({}), view: q.view, sort: q.sort, dir: q.dir, perPage: q.perPage }));
            }}
            className="inline-flex items-center gap-0.5 font-semibold text-[#0091ae] hover:underline cursor-pointer"
          >
            <X className="w-3 h-3" /> Limpar filtros
          </button>
        </div>
      ) : null}

      {selectedRows.length ? (
        <div className="flex items-center gap-3 text-xs font-semibold text-[#33475b]" data-testid="companies-selection">
          {selectedRows.length} selecionada(s)
          <button type="button" onClick={() => downloadCsv('empresas-selecionadas.csv', companyListCsv(selectedRows))} className="text-[#0091ae] hover:underline cursor-pointer">
            Exportar selecionadas
          </button>
          <button type="button" onClick={() => setSelected({})} className="text-[#516f90] hover:underline cursor-pointer">
            Limpar seleção
          </button>
        </div>
      ) : null}

      {/* Tabela */}
      <div className="bg-white rounded-[6px] border border-[#cbd6e2] shadow-2xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[900px]">
            <thead>
              <tr className="border-b border-[#cbd6e2] bg-[#f5f8fa] text-[11px] font-semibold uppercase tracking-wider text-[#516f90]">
                <th className="py-2.5 px-3 w-8">
                  <input
                    type="checkbox"
                    aria-label="Selecionar todas da página"
                    checked={allOnPage}
                    onChange={(e) =>
                      setSelected((cur) => {
                        const next = { ...cur };
                        for (const r of rows) {
                          if (e.target.checked) next[r.id] = r;
                          else delete next[r.id];
                        }
                        return next;
                      })
                    }
                  />
                </th>
                <th className="py-2.5 px-3">Nome da empresa</th>
                {COMPANY_LIST_COLUMNS.filter((c) => show(c.id)).map((c) => (
                  <th key={c.id} className="py-2.5 px-3 whitespace-nowrap">
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {load.state === 'loading' ? (
                <tr>
                  <td colSpan={2 + columns.length} className="p-6 text-center text-xs font-semibold text-[#516f90]" data-testid="companies-loading">
                    Carregando empresas...
                  </td>
                </tr>
              ) : load.state === 'forbidden' ? (
                <tr>
                  <td colSpan={2 + columns.length} className="p-6 text-center text-xs font-semibold text-[#516f90]">
                    Seu perfil não tem permissão para ver empresas.
                  </td>
                </tr>
              ) : load.state === 'error' ? (
                <tr>
                  <td colSpan={2 + columns.length} className="p-6 text-center text-xs font-semibold text-rose-700">
                    {load.message}
                  </td>
                </tr>
              ) : rows.length === 0 ? (
                <tr>
                  <td colSpan={2 + columns.length} className="p-6 text-center text-xs font-semibold text-[#516f90]" data-testid="companies-empty">
                    Nenhuma empresa encontrada com esses filtros.
                  </td>
                </tr>
              ) : (
                rows.map((r) => (
                  <tr key={r.id} className="border-b border-[#eaf0f6] hover:bg-[#f5f8fa]/70" data-testid="companies-row">
                    <td className={CELL}>
                      <input
                        type="checkbox"
                        aria-label={`Selecionar ${r.name}`}
                        checked={Boolean(selected[r.id])}
                        onChange={(e) =>
                          setSelected((cur) => {
                            const next = { ...cur };
                            if (e.target.checked) next[r.id] = r;
                            else delete next[r.id];
                            return next;
                          })
                        }
                      />
                    </td>
                    <td className={`${CELL} min-w-[200px]`}>
                      <span className="inline-flex items-center gap-2">
                        <span className="w-7 h-7 rounded-md bg-[#1e293b] text-white text-[10px] font-semibold flex items-center justify-center shrink-0" aria-hidden="true">
                          {initialsOf(r.name)}
                        </span>
                        <button type="button" onClick={() => onOpenCompany(r.id)} className="text-[#0091ae] font-semibold hover:underline text-left cursor-pointer" data-testid="companies-row-name">
                          {r.name || '(sem nome)'}
                        </button>
                      </span>
                    </td>
                    {show('contacts') ? <td className={`${CELL} min-w-[150px]`}>{contactsCell(r)}</td> : null}
                    {show('domain') ? (
                      <td className={CELL}>
                        {r.domain && r.domainHref ? (
                          <a href={r.domainHref} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[#0091ae] hover:underline">
                            {r.domain}
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        ) : (
                          <span className="text-[#7c98b6]">--</span>
                        )}
                      </td>
                    ) : null}
                    {show('email') ? <td className={CELL}>{r.email || <span className="text-[#7c98b6]">--</span>}</td> : null}
                    {show('industry') ? <td className={CELL}>{r.industry || <span className="text-[#7c98b6]">--</span>}</td> : null}
                    {show('notes') ? (
                      <td className={`${CELL} max-w-[220px]`}>
                        <span className="line-clamp-2" title={r.notes}>
                          {r.notes || <span className="text-[#7c98b6]">--</span>}
                        </span>
                      </td>
                    ) : null}
                    {show('phone') ? <td className={`${CELL} whitespace-nowrap`}>{r.phone ? formatPhoneForDisplay(r.phone) || r.phone : <span className="text-[#7c98b6]">--</span>}</td> : null}
                    {show('address') ? <td className={`${CELL} min-w-[200px]`}>{r.address || <span className="text-[#7c98b6]">--</span>}</td> : null}
                    {show('icp') ? <td className={`${CELL} whitespace-nowrap`}>{r.icpLabel || <span className="text-[#7c98b6]">--</span>}</td> : null}
                    {show('website') ? (
                      <td className={CELL}>
                        {r.website ? (
                          <a href={r.website} target="_blank" rel="noopener noreferrer" className="text-[#0091ae] hover:underline break-all">
                            {r.website.replace(/^https?:\/\//i, '')}
                          </a>
                        ) : (
                          <span className="text-[#7c98b6]">--</span>
                        )}
                      </td>
                    ) : null}
                    {show('parent') ? (
                      <td className={CELL}>
                        {r.parentCompany?.id ? (
                          <button type="button" onClick={() => onOpenCompany(r.parentCompany!.id)} className="text-[#0091ae] font-semibold hover:underline cursor-pointer">
                            {r.parentCompany.name}
                          </button>
                        ) : r.parentCompany?.name ? (
                          r.parentCompany.name
                        ) : (
                          <span className="text-[#7c98b6]">--</span>
                        )}
                      </td>
                    ) : null}
                    {show('owner') ? <td className={CELL}>{r.ownerName || <span className="text-[#7c98b6]">--</span>}</td> : null}
                    {show('leadStatus') ? <td className={CELL}>{r.leadStatus ? getLeadStatusLabel(r.leadStatus) : <span className="text-[#7c98b6]">--</span>}</td> : null}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Rodapé: total, paginação e N por página */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 border-t border-[#cbd6e2] bg-white text-xs text-[#33475b]" data-testid="companies-footer">
          <span className="font-semibold" data-testid="companies-total">
            {res ? formatCompanyCount(res.total) : ''}
          </span>
          {res && res.pages > 1 ? (
            <nav className="flex items-center gap-1" aria-label="Paginação">
              <button type="button" disabled={res.page <= 1} onClick={() => set({ page: res.page - 1 })} className="px-2 py-1 font-semibold text-[#0091ae] disabled:text-[#7c98b6] cursor-pointer disabled:cursor-default">
                Voltar
              </button>
              {paginationItems(res.page, res.pages).map((p, i) =>
                p === '…' ? (
                  <span key={`e${i}`} className="px-1 text-[#7c98b6]">
                    …
                  </span>
                ) : (
                  <button
                    key={p}
                    type="button"
                    onClick={() => set({ page: p })}
                    aria-current={p === res.page ? 'page' : undefined}
                    className={`min-w-[26px] px-1.5 py-1 rounded font-semibold cursor-pointer ${p === res.page ? 'bg-[#eaf0f6] text-[#33475b]' : 'text-[#0091ae] hover:bg-[#f5f8fa]'}`}
                  >
                    {p}
                  </button>
                )
              )}
              <button type="button" disabled={res.page >= res.pages} onClick={() => set({ page: res.page + 1 })} className="px-2 py-1 font-semibold text-[#0091ae] disabled:text-[#7c98b6] cursor-pointer disabled:cursor-default">
                Próximo
              </button>
            </nav>
          ) : (
            <span />
          )}
          <select value={query.perPage} onChange={(e) => set({ perPage: Number(e.target.value) })} className={SELECT} aria-label="Empresas por página" data-testid="companies-per-page">
            {COMPANY_LIST_PAGE_SIZES.map((n) => (
              <option key={n} value={n}>
                {n} por página
              </option>
            ))}
          </select>
        </div>
      </div>

      <RecordAskAiBar context={{ kind: 'company_list', total: res?.total || 0, filters: [query.view === 'MINE' ? 'Minhas empresas' : 'Todas as empresas', ...activeFilters] }} testId="companies-ask-ai" />
    </div>
  );
}

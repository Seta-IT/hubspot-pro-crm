'use client';
// ============================================================================
// STI HUB CRM — lista de registros reutilizável (Empresas, Contatos, Negócios):
// cabeçalho com título e "Adicionar", abas de visualização, pesquisa, Filtrar,
// Classificar por, pipeline, tabela/quadro, colunas, engrenagem (Exibir
// configurações), filtros rápidos, barra de ações em massa, tabela com rolagem
// horizontal e paginação 25/50/100. Os dados vêm de fora (servidor ou cliente).
// ============================================================================
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Columns3, Kanban, MoreVertical, Plus, Search, Settings, SlidersHorizontal, Table2 } from 'lucide-react';
import { activeFilterCount, type CrmListDisplay } from '../../lib/crm-list';
import type { CrmListViewsApi } from './useCrmListViews';
import type { CrmBulkAction, CrmColumnDef, CrmFilterDef, CrmSortOption } from './types';
import ViewTabs from './ViewTabs';
import QuickFilters from './QuickFilters';
import FiltersPanel from './FiltersPanel';
import BulkActionBar from './BulkActionBar';
import ColumnPicker from './ColumnPicker';
import ViewSettingsPanel from './ViewSettingsPanel';
import Pagination from './Pagination';

export interface RecordListViewProps<Row> {
  testId: string;
  title: string;
  totalLabel: string;
  noun: { one: string; many: string; selected: (n: number) => string };
  addLabel?: string;
  onAdd?: () => void;
  headerActions?: React.ReactNode;
  api: CrmListViewsApi;
  defaultColumns: string[];
  searchPlaceholder: string;
  quickFilters: CrmFilterDef[];
  extraFilters?: CrmFilterDef[];
  sortOptions: CrmSortOption[];
  pipelines?: Array<{ id: string; name: string }>;
  canBoard?: boolean;
  onDisplayChange?: (d: CrmListDisplay) => void;
  columns: CrmColumnDef<Row>[];
  /** Coluna do nome: fixa à esquerda, sem ícone/avatar; text = texto inteiro do tooltip. */
  nameColumn: { label: string; render: (row: Row) => React.ReactNode; text: (row: Row) => string; width?: number };
  rows: Row[];
  rowId: (row: Row) => string;
  onOpenRow?: (row: Row) => void;
  loading: boolean;
  error?: string | null;
  emptyText: string;
  total: number;
  page: number;
  onPage: (page: number) => void;
  bulkActions: (selected: Row[], clear: () => void) => CrmBulkAction[];
  canExport: boolean;
  exporting?: boolean;
  onExport: (visible: CrmColumnDef<Row>[]) => void;
  footer?: React.ReactNode;
}

/** Larguras fixas (px): checkbox, nome (mais larga) e padrão das demais colunas. */
const CHECK_W = 40;
const NAME_W = 280;
const COL_W = 180;
const TH = 'sticky top-0 bg-[#f5f8fa] px-3 py-0 h-[38px] align-middle whitespace-nowrap font-semibold border-b border-[#dfe3eb]';
const TD = 'px-3 py-0 h-[38px] align-middle whitespace-nowrap overflow-hidden border-b border-[#eaf0f6]';
const colW = (c: { width?: number }) => c.width || COL_W;
/** Tooltip com o texto inteiro da célula (mesmo texto do CSV); vazio não gera tooltip. */
function cellTitle<Row>(c: CrmColumnDef<Row>, r: Row): string | undefined {
  try {
    const t = String(c.csv(r) ?? '').trim();
    return t || undefined;
  } catch {
    return undefined;
  }
}

const BTN = 'inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[4px] border border-[#cbd6e2] bg-white text-xs font-semibold text-[#33475b] hover:bg-[#f5f8fa] cursor-pointer';

export default function RecordListView<Row>(props: RecordListViewProps<Row>) {
  const { api, testId, columns, rows, rowId } = props;
  const view = api.draft;
  const [searchDraft, setSearchDraft] = useState(view.filters.q || '');
  const [selected, setSelected] = useState<Record<string, Row>>({});
  const [panel, setPanel] = useState<null | 'filters' | 'columns' | 'settings'>(null);
  const [menu, setMenu] = useState<null | 'actions' | 'kebab'>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  // Troca de visualização: busca acompanha o rascunho e a seleção é limpa.
  useEffect(() => {
    setSearchDraft(api.draft.filters.q || '');
    setSelected({});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api.activeId]);

  useEffect(() => {
    if ((view.filters.q || '') === searchDraft.trim()) return;
    const t = setTimeout(() => {
      api.setFilter('q', searchDraft.trim());
      props.onPage(1);
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchDraft]);

  // Atalho "/" foca a pesquisa (como na referência).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.key !== '/' || !el || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable) return;
      e.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const visibleColumns = useMemo(
    () => view.columns.map((id) => columns.find((c) => c.id === id)).filter((c): c is CrmColumnDef<Row> => Boolean(c)),
    [view.columns, columns]
  );
  const allFilters = [...props.quickFilters, ...(props.extraFilters || [])];
  const filterCount = activeFilterCount(view.filters);
  const filterSummary = allFilters
    .filter((f) => view.filters[f.id])
    .map((f) => f.label + ': ' + (f.options.find((o) => o.value === view.filters[f.id])?.label || view.filters[f.id]));
  const selectedRows = Object.values(selected);
  const clear = () => setSelected({});
  const allOnPage = rows.length > 0 && rows.every((r) => selected[rowId(r)]);
  const setFilter = (id: string, value: string) => {
    api.setFilter(id, value);
    props.onPage(1);
  };
  const clearFilters = () => {
    setSearchDraft('');
    api.clearFilters(false);
    props.onPage(1);
  };
  const toggleAll = () => {
    setSelected((s) => {
      const next = { ...s };
      if (allOnPage) rows.forEach((r) => delete next[rowId(r)]);
      else rows.forEach((r) => (next[rowId(r)] = r));
      return next;
    });
  };
  const setDisplay = (d: CrmListDisplay) => {
    api.patch({ display: d });
    props.onDisplayChange?.(d);
  };
  const colSpan = visibleColumns.length + 3;
  const nameW = props.nameColumn.width || NAME_W;

  return (
    <div className="space-y-3 pb-16" data-testid={testId + '-list'}>
      {/* Cabeçalho */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-baseline gap-3 min-w-0">
          <h1 className="inline-flex items-center gap-1 text-[22px] leading-none font-semibold text-[#33475b]" data-testid={testId + '-title'}>
            {props.title} <ChevronDown className="w-4 h-4 text-[#516f90]" aria-hidden />
          </h1>
          <span className="text-xs text-[#516f90]" data-testid={testId + '-total'}>
            {props.totalLabel}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {props.headerActions}
          <div className="relative">
            <button type="button" aria-label="Mais opções" title="Mais opções" onClick={() => setMenu(menu === 'kebab' ? null : 'kebab')} className={BTN + ' px-1.5'}>
              <MoreVertical className="w-4 h-4" />
            </button>
            {menu === 'kebab' ? (
              <div className="absolute right-0 z-30 mt-1 w-52 rounded-[4px] border border-[#cbd6e2] bg-white shadow-lg py-1 text-xs">
                <button type="button" className="w-full text-left px-3 py-1.5 hover:bg-[#f5f8fa] cursor-pointer" onClick={() => { setMenu(null); setPanel('settings'); }}>
                  Exibir configurações
                </button>
                <button type="button" className="w-full text-left px-3 py-1.5 hover:bg-[#f5f8fa] cursor-pointer" onClick={() => { setMenu(null); setPanel('columns'); }}>
                  Editar colunas
                </button>
              </div>
            ) : null}
          </div>
          <div className="relative">
            <button type="button" onClick={() => setMenu(menu === 'actions' ? null : 'actions')} aria-expanded={menu === 'actions'} className={BTN} data-testid={testId + '-actions'}>
              Ações <ChevronDown className="w-3.5 h-3.5" />
            </button>
            {menu === 'actions' ? (
              <div className="absolute right-0 z-30 mt-1 w-52 rounded-[4px] border border-[#cbd6e2] bg-white shadow-lg py-1 text-xs">
                <button type="button" disabled={!props.canExport || props.exporting} title={props.canExport ? undefined : 'Seu perfil não tem a alçada "Exportar dados".'} className="w-full text-left px-3 py-1.5 hover:bg-[#f5f8fa] cursor-pointer disabled:opacity-45" onClick={() => { setMenu(null); props.onExport(visibleColumns); }} data-testid={testId + '-export'}>
                  {props.exporting ? 'Exportando...' : 'Exportar'}
                </button>
                <button type="button" className="w-full text-left px-3 py-1.5 hover:bg-[#f5f8fa] cursor-pointer" onClick={() => { setMenu(null); setPanel('columns'); }}>
                  Editar colunas
                </button>
              </div>
            ) : null}
          </div>
          {props.onAdd && props.addLabel ? (
            <button type="button" onClick={props.onAdd} className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-[4px] bg-[#ff7a59] hover:bg-[#ff8f73] text-white text-xs font-semibold cursor-pointer" data-testid={testId + '-add'}>
              {props.addLabel} <ChevronDown className="w-3.5 h-3.5" />
            </button>
          ) : null}
        </div>
      </div>

      <ViewTabs views={api.views} activeId={api.activeId} onSelect={(id) => { api.select(id); props.onPage(1); }} onCreate={(n) => { api.create(n); props.onPage(1); }} onRemove={api.remove} canAdd={api.canAdd} testId={testId} />

      {/* Ferramentas */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-60">
          <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[#7c98b6]" />
          <input
            ref={searchRef}
            type="search"
            value={searchDraft}
            onChange={(e) => setSearchDraft(e.target.value)}
            placeholder="Pesquisar ( / )"
            title={props.searchPlaceholder}
            aria-label={props.searchPlaceholder}
            className="w-full pl-8 pr-3 py-1.5 rounded-[4px] border border-[#cbd6e2] text-xs"
            data-testid={testId + '-search'}
          />
        </div>
        <button type="button" onClick={() => setPanel('filters')} className={BTN} data-testid={testId + '-filter-btn'}>
          <SlidersHorizontal className="w-3.5 h-3.5" /> Filtrar{filterCount ? ' (' + filterCount + ')' : ''}
        </button>
        <label className={BTN + ' relative pr-1'}>
          <span>Classificar por</span>
          <select value={view.sort} onChange={(e) => { api.patch({ sort: e.target.value }); props.onPage(1); }} aria-label="Classificar por" className="bg-transparent text-[#0091ae] font-semibold cursor-pointer max-w-[240px]" data-testid={testId + '-sort'}>
            {props.sortOptions.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <div className="ml-auto flex items-center gap-2">
          {props.pipelines && props.pipelines.length ? (
            <select value={view.pipelineId || ''} onChange={(e) => { api.patch({ pipelineId: e.target.value }); props.onPage(1); }} aria-label="Pipeline" className={BTN} data-testid={testId + '-pipeline'}>
              {props.pipelines.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          ) : null}
          {props.canBoard ? (
            <div className="inline-flex rounded-[4px] border border-[#cbd6e2] overflow-hidden">
              <button type="button" aria-pressed={view.display === 'table'} aria-label="Exibir em tabela" onClick={() => setDisplay('table')} className={'p-1.5 cursor-pointer ' + (view.display === 'table' ? 'bg-[#eaf0f6]' : 'bg-white')} data-testid={testId + '-display-table'}>
                <Table2 className="w-4 h-4" />
              </button>
              <button type="button" aria-pressed={view.display === 'board'} aria-label="Exibir em quadro" onClick={() => setDisplay('board')} className={'p-1.5 border-l border-[#cbd6e2] cursor-pointer ' + (view.display === 'board' ? 'bg-[#eaf0f6]' : 'bg-white')} data-testid={testId + '-display-board'}>
                <Kanban className="w-4 h-4" />
              </button>
            </div>
          ) : null}
          <button type="button" onClick={() => setPanel('columns')} aria-label="Editar colunas" title="Editar colunas" className={BTN + ' px-1.5'} data-testid={testId + '-columns'}>
            <Columns3 className="w-4 h-4" />
          </button>
          <button type="button" onClick={() => setPanel('settings')} aria-label="Exibir configurações" title="Exibir configurações" className={BTN + ' px-1.5'} data-testid={testId + '-settings'}>
            <Settings className="w-4 h-4" />
          </button>
        </div>
      </div>

      <QuickFilters filters={props.quickFilters} values={view.filters} onChange={setFilter} onOpenAll={() => setPanel('filters')} onClear={clearFilters} activeCount={filterCount} testId={testId} />

      {selectedRows.length ? <BulkActionBar label={props.noun.selected(selectedRows.length)} actions={props.bulkActions(selectedRows, clear)} onClear={clear} testId={testId} /> : null}

      {api.dirty ? (
        <div className="flex items-center gap-2 text-[11px] text-[#516f90]" data-testid={testId + '-unsaved'}>
          Alterações não salvas nesta visualização.
          <button type="button" onClick={api.save} className="font-semibold text-[#0091ae] hover:underline cursor-pointer">Salvar</button>
          <button type="button" onClick={api.restore} className="font-semibold text-[#0091ae] hover:underline cursor-pointer">Restaurar</button>
        </div>
      ) : null}

      {/* Tabela — padrão das listas do CRM: linhas compactas (38px), uma linha por célula com
          reticências + tooltip, larguras fixas, nome e checkbox fixos à esquerda, cabeçalho fixo e
          rolagem horizontal. Sem ícones/avatares ao lado do nome. */}
      <div className="rounded-[3px] border border-[#dfe3eb] bg-white overflow-auto max-h-[calc(100vh-240px)] min-h-[200px]" data-testid={testId + '-table-scroll'}>
        <table className="min-w-max text-left border-separate border-spacing-0 table-fixed" data-testid={testId + '-table'}>
          <colgroup>
            <col style={{ width: CHECK_W }} />
            <col style={{ width: nameW }} />
            {visibleColumns.map((c) => (
              <col key={c.id} style={{ width: colW(c) }} />
            ))}
            <col style={{ width: 44 }} />
          </colgroup>
          <thead className="text-[13px] font-semibold text-[#33475b]">
            <tr className="h-[38px]">
              <th className={TH + ' left-0 z-30'} style={{ width: CHECK_W, minWidth: CHECK_W, maxWidth: CHECK_W }}>
                <input type="checkbox" checked={allOnPage} onChange={toggleAll} aria-label="Selecionar todos desta página" data-testid={testId + '-select-all'} />
              </th>
              <th className={TH + ' z-30 border-r'} style={{ left: CHECK_W, width: nameW, minWidth: nameW, maxWidth: nameW }} title={props.nameColumn.label}>
                <span className="block truncate">{props.nameColumn.label}</span>
              </th>
              {visibleColumns.map((c) => (
                <th key={c.id} className={TH + ' z-20'} style={{ width: colW(c), minWidth: colW(c), maxWidth: colW(c) }} title={c.label}>
                  <span className="block truncate">{c.label}</span>
                </th>
              ))}
              <th className={TH + ' z-20 px-2'} style={{ width: 44 }}>
                <button type="button" onClick={() => setPanel('columns')} aria-label="Adicionar colunas" title="Adicionar colunas" className="p-0.5 rounded text-[#0091ae] hover:bg-[#eaf0f6] cursor-pointer">
                  <Plus className="w-4 h-4" />
                </button>
              </th>
            </tr>
          </thead>
          <tbody className="text-[13px] text-[#33475b]">
            {props.loading && !rows.length ? (
              <tr>
                <td colSpan={colSpan} className="px-4 py-8 text-center text-[#516f90]" data-testid={testId + '-loading'}>
                  Carregando...
                </td>
              </tr>
            ) : props.error ? (
              <tr>
                <td colSpan={colSpan} role="alert" className="px-4 py-8 text-center font-semibold text-rose-700" data-testid={testId + '-error'}>
                  {props.error}
                </td>
              </tr>
            ) : !rows.length ? (
              <tr>
                <td colSpan={colSpan} className="px-4 py-8 text-center text-[#516f90]" data-testid={testId + '-empty'}>
                  {props.emptyText}
                </td>
              </tr>
            ) : (
              rows.map((r) => {
                const id = rowId(r);
                const isSel = Boolean(selected[id]);
                const bg = isSel ? 'bg-[#e5f5f8]' : 'bg-white group-hover:bg-[#f5f8fa]';
                return (
                  <tr key={id} className="group h-[38px]" data-testid={testId + '-row'}>
                    <td className={TD + ' sticky left-0 z-[2] ' + bg} style={{ width: CHECK_W, minWidth: CHECK_W, maxWidth: CHECK_W }}>
                      <input
                        type="checkbox"
                        checked={isSel}
                        onChange={() =>
                          setSelected((s) => {
                            const next = { ...s };
                            if (next[id]) delete next[id];
                            else next[id] = r;
                            return next;
                          })
                        }
                        aria-label="Selecionar registro"
                      />
                    </td>
                    <td className={TD + ' sticky z-[2] border-r ' + bg} style={{ left: CHECK_W, width: nameW, minWidth: nameW, maxWidth: nameW }} title={props.nameColumn.text(r)} data-testid={testId + '-name-cell'}>
                      <div className="truncate">{props.nameColumn.render(r)}</div>
                    </td>
                    {visibleColumns.map((c) => (
                      <td key={c.id} className={TD + ' ' + bg} style={{ width: colW(c), minWidth: colW(c), maxWidth: colW(c) }} title={cellTitle(c, r)}>
                        <div className="truncate">{c.render(r)}</div>
                      </td>
                    ))}
                    <td className={TD + ' ' + bg} />
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <Pagination page={props.page} total={props.total} perPage={view.perPage} onPage={props.onPage} onPerPage={(n) => { api.patch({ perPage: n }); props.onPage(1); }} testId={testId} />

      {props.footer}

      {panel === 'filters' ? <FiltersPanel filters={allFilters} values={view.filters} onChange={setFilter} onClear={clearFilters} onClose={() => setPanel(null)} testId={testId} /> : null}
      {panel === 'columns' ? (
        <ColumnPicker
          available={columns.map((c) => ({ id: c.id, label: c.label }))}
          selected={view.columns}
          onSave={(ids) => {
            api.patch({ columns: ids });
            setPanel(null);
          }}
          onReset={() => {
            api.patch({ columns: props.defaultColumns });
            setPanel(null);
          }}
          onClose={() => setPanel(null)}
          testId={testId}
        />
      ) : null}
      {panel === 'settings' ? (
        <ViewSettingsPanel
          view={view}
          dirty={api.dirty}
          canBoard={Boolean(props.canBoard)}
          pipelines={props.pipelines}
          filterSummary={filterSummary}
          sortOptions={props.sortOptions}
          columnsLabel={visibleColumns.length + ' colunas'}
          canExport={props.canExport}
          exporting={props.exporting}
          canClone={api.canAdd}
          onRename={api.rename}
          onDisplay={setDisplay}
          onPipeline={props.pipelines ? (id) => api.patch({ pipelineId: id }) : undefined}
          onSort={(s) => api.patch({ sort: s })}
          onOpenColumns={() => setPanel('columns')}
          onOpenFilters={() => setPanel('filters')}
          onExport={() => props.onExport(visibleColumns)}
          onSave={api.save}
          onRestore={api.restore}
          onClone={api.clone}
          onClose={() => setPanel(null)}
          testId={testId}
        />
      ) : null}
    </div>
  );
}

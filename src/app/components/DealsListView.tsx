'use client';
// ============================================================================
// STI HUB CRM — Negócios em tabela (ao lado do Kanban): visualizações salvas por
// usuário, filtros rápidos (Proprietário, Data de criação, Data da última
// atividade, Data de fechamento), colunas configuráveis, ações em massa e
// paginação 25/50/100. Os negócios já estão carregados na tela (filtragem no
// cliente). Ações em massa respeitam o RBAC (crm.deals_kanban) e a trava
// DEAL_NOT_OWNER (só o dono, admin, escopo TODOS ou diretoria editam/excluem);
// o servidor revalida cada PATCH/DELETE.
// ============================================================================
import React, { useMemo, useState } from 'react';
import { findProperty, propertyDisplay, propertyRawValue, useCrmProperties } from '../lib/crm-properties-client';
import {
  bulkDeleteGate,
  bulkResultMessage,
  CRM_CLOSE_RANGE_LABELS,
  CRM_DATE_RANGE_LABELS,
  DEAL_LIST_FILTERS,
  DEAL_LIST_SORTS,
  defaultCrmViews,
  filterDealsForList,
  pageCount,
  pageSlice,
  partitionDealsByOwnerLock,
  rowsToCsv,
  runBulk,
  sortDealsForList,
  type BulkResult,
  type CrmListDisplay,
} from '../lib/crm-list';
import { buildDealFieldPatch, firstDefinedProperty, type DealFieldKey } from '../lib/deal-sidebar-edit';
import { DEAL_NOT_OWNER_MESSAGE, DEAL_PROFILE_NO_EDIT_HINT, type DealEditActor } from '../lib/deal-owner-edit';
import { formatPipelineDisplayName } from '../lib/pipeline-display';
import RecordListView from './crm-list/RecordListView';
import { useCrmListViews } from './crm-list/useCrmListViews';
import { BulkAssignModal, BulkDeleteModal, BulkEditModal, type BulkEditField } from './crm-list/BulkModals';
import { crmRecordRequest, downloadTextFile } from './crm-list/bulk-client';
import type { CrmBulkAction, CrmColumnDef, CrmFilterDef } from './crm-list/types';
import type { EnrichedDeal, EnrichedPipeline } from './DealsKanbanTab';

export const DEAL_LIST_COLUMNS: Array<{ id: string; label: string; defaultOn: boolean }> = [
  { id: 'contacts', label: 'Negócio → Contatos', defaultOn: true },
  { id: 'stage', label: 'Etapa do negócio', defaultOn: true },
  { id: 'value', label: 'Valor', defaultOn: true },
  { id: 'companies', label: 'Negócio → Empresas', defaultOn: true },
  { id: 'wonReason', label: 'Motivo do ganho', defaultOn: true },
  { id: 'proposalLink', label: 'Link da proposta', defaultOn: true },
  { id: 'pipeline', label: 'Pipeline', defaultOn: true },
  { id: 'solution', label: 'Solução', defaultOn: true },
  { id: 'number', label: 'Número', defaultOn: true },
  { id: 'owner', label: 'Proprietário do negócio', defaultOn: false },
  { id: 'closeDate', label: 'Data de fechamento', defaultOn: false },
  { id: 'createdAt', label: 'Data de criação', defaultOn: false },
  { id: 'lastActivityAt', label: 'Data da última atividade', defaultOn: false },
  { id: 'mrr', label: 'Valor mensal', defaultOn: false },
  { id: 'lostReason', label: 'Motivo da perda', defaultOn: false },
];
const DEFAULT_COLUMNS = DEAL_LIST_COLUMNS.filter((c) => c.defaultOn).map((c) => c.id);
const ALLOWED_COLUMNS = DEAL_LIST_COLUMNS.map((c) => c.id);
const SORT_OPTIONS = [
  { value: 'createdAt:desc', label: 'Data de criação (mais recente)' },
  { value: 'createdAt:asc', label: 'Data de criação (mais antiga)' },
  { value: 'title:asc', label: 'Nome (A-Z)' },
  { value: 'title:desc', label: 'Nome (Z-A)' },
  { value: 'value:desc', label: 'Maior valor' },
  { value: 'value:asc', label: 'Menor valor' },
  { value: 'closeDate:asc', label: 'Data de fechamento (mais próxima)' },
  { value: 'lastActivityAt:desc', label: 'Última atividade (mais recente)' },
];
const DATE_OPTIONS = ['7', '30', '90', '365'].map((v) => ({ value: v, label: CRM_DATE_RANGE_LABELS[v] }));
const PROPOSAL_NUMBER_KEYS = ['proposalNumber', 'proposalCode', 'numero_da_proposta', 'numero_proposta'];
const PROPOSAL_LINK_KEYS = ['link_da_proposta', 'proposalLink', 'link_proposta'];
const SOLUTION_KEYS = ['solutionTag', 'solucao', 'solução'];

const DASH = <span className="text-[#7c98b6]">--</span>;
const txt = (v: unknown) => (String(v ?? '').trim() ? <span>{String(v)}</span> : DASH);

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('pt-BR');
}

export function formatDealMoney(value: number, currency?: string): string {
  const cur = String(currency || 'BRL').toUpperCase() === 'USD' ? 'USD' : 'BRL';
  return new Intl.NumberFormat(cur === 'USD' ? 'en-US' : 'pt-BR', { style: 'currency', currency: cur, maximumFractionDigits: 2 }).format(Number(value) || 0);
}

function safeHttpUrl(v: unknown): string | null {
  const s = String(v ?? '').trim();
  return /^https?:\/\//i.test(s) ? s : null;
}

export interface DealsListViewProps {
  deals: EnrichedDeal[];
  pipelines: EnrichedPipeline[];
  onOpenDeal: (deal: EnrichedDeal) => void;
  onOpenContact?: (id: string) => void;
  onOpenCompany?: (id: string) => void;
  canViewContacts?: boolean;
  canViewCompanies?: boolean;
  onSelectPipeline?: (id: string) => void;
  /** Escolher "Quadro" volta para o Kanban atual. */
  onDisplayChange?: (d: CrmListDisplay) => void;
  onCreateDeal?: () => void;
  canEditDeal?: boolean;
  canDeleteDeal?: boolean;
  canExport?: boolean;
  dealEditActor?: DealEditActor | null;
  ownerOptions?: Array<{ id: string; name: string }>;
  currentUser?: { id?: string | null; email?: string | null; name?: string | null } | null;
  userKey?: string | null;
  onBulkChanged?: () => void | Promise<unknown>;
  onShowToast?: (msg: string) => void;
  headerActions?: React.ReactNode;
  /** Célula de etapa editável (seletor com a trava de dono, vindo do Kanban). */
  renderStageCell?: (deal: EnrichedDeal) => React.ReactNode;
  /** Valor mensal com a regra do Kanban (avulso sem "/mês"). */
  renderMonthlyCell?: (deal: EnrichedDeal) => React.ReactNode;
  fetcher?: typeof fetch;
}

export default function DealsListView(props: DealsListViewProps) {
  const dealPropDefs = useCrmProperties('DEAL');
  const { deals, pipelines, onOpenDeal, onShowToast } = props;
  const canEdit = props.canEditDeal === true;
  const canDelete = props.canDeleteDeal === true;
  const canExport = props.canExport === true;
  const f = useMemo(
    () => props.fetcher || (typeof fetch !== 'undefined' ? (((i: RequestInfo | URL, init?: RequestInit) => fetch(i, init)) as typeof fetch) : undefined),
    [props.fetcher]
  );
  const defaults = useMemo(() => defaultCrmViews(DEFAULT_COLUMNS, { all: 'Todos os negócios', mine: 'Meus negócios' }, { sort: 'createdAt:desc' }), []);
  const api = useCrmListViews({ object: 'deals', userKey: props.userKey, defaults, allowedColumns: ALLOWED_COLUMNS, allowedFilters: DEAL_LIST_FILTERS, allowedSorts: DEAL_LIST_SORTS });
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState(false);
  const [modal, setModal] = useState<null | { kind: 'assign' | 'edit' | 'delete'; rows: EnrichedDeal[]; clear: () => void }>(null);

  const pipelineMap = useMemo(() => new Map(pipelines.map((p) => [p.id, p])), [pipelines]);
  const stageMap = useMemo(() => {
    const m = new Map<string, { name: string; pipelineName: string }>();
    pipelines.forEach((p) => p.stages.forEach((s) => m.set(s.id, { name: s.name, pipelineName: formatPipelineDisplayName(p.name) })));
    return m;
  }, [pipelines]);

  const filtered = useMemo(
    () => sortDealsForList(filterDealsForList(deals, api.draft, { mine: props.currentUser || null }), api.draft.sort),
    [deals, api.draft, props.currentUser]
  );
  const safePage = Math.min(page, pageCount(filtered.length, api.draft.perPage));
  const rows = pageSlice(filtered, safePage, api.draft.perPage);

  const ownerNames = Array.from(new Set([...(props.ownerOptions || []).map((o) => o.name), ...deals.map((d) => d.ownerName || '')].filter(Boolean))).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  const stagesForFilter = api.draft.pipelineId ? pipelineMap.get(api.draft.pipelineId)?.stages || [] : pipelines.flatMap((p) => p.stages);
  const quickFilters: CrmFilterDef[] = [
    { id: 'owner', label: 'Proprietário do negócio', options: [{ value: '__none__', label: 'Sem proprietário' }, ...ownerNames.map((n) => ({ value: n, label: n }))] },
    { id: 'created', label: 'Data de criação', options: DATE_OPTIONS },
    { id: 'activity', label: 'Data da última atividade', options: [...DATE_OPTIONS, { value: 'NONE', label: 'Sem atividade' }] },
    { id: 'close', label: 'Data de fechamento', options: Object.entries(CRM_CLOSE_RANGE_LABELS).map(([value, label]) => ({ value, label })) },
  ];
  const extraFilters: CrmFilterDef[] = [
    { id: 'stage', label: 'Etapa do negócio', options: stagesForFilter.map((s) => ({ value: s.id, label: s.name + (api.draft.pipelineId ? '' : ' (' + (stageMap.get(s.id)?.pipelineName || '') + ')') })) },
    {
      id: 'status',
      label: 'Status',
      options: [
        { value: 'OPEN', label: 'Em aberto' },
        { value: 'WON', label: 'Ganho' },
        { value: 'LOST', label: 'Perdido' },
      ],
    },
  ];

  const stageLabel = (d: EnrichedDeal) => {
    const s = stageMap.get(d.stageId);
    return s ? s.name + ' (' + s.pipelineName + ')' : d.stageName || '';
  };
  // Paridade HubSpot (16/12): listas mostram o rótulo; o motivo (lista) vem antes da descrição.
  const solucaoDef = findProperty(dealPropDefs, 'solucao');
  const wonDef = findProperty(dealPropDefs, 'deal_won_reason');
  const lostDef = findProperty(dealPropDefs, 'deal_lost_reason');
  const solutionText = (d: EnrichedDeal) =>
    propertyDisplay(solucaoDef, propertyRawValue(solucaoDef, 'solucao', d.customProperties) ?? firstDefinedProperty(d.customProperties, SOLUTION_KEYS));
  const reasonText = (def: typeof wonDef, name: string, cp: Record<string, unknown> | undefined, desc: string | null | undefined) =>
    [propertyDisplay(def, propertyRawValue(def, name, cp)), (desc || '').trim()].filter(Boolean).join(' • ');
  const columns: CrmColumnDef<EnrichedDeal>[] = [
    {
      id: 'contacts',
      label: 'Negócio → Contatos',
      defaultOn: true,
      width: 180,
      render: (d) => {
        if (!d.contact) return DASH;
        const name = (String(d.contact.firstName || '') + ' ' + String(d.contact.lastName || '')).trim() || 'Contato';
        return props.canViewContacts && props.onOpenContact ? (
          <button type="button" onClick={() => props.onOpenContact?.(d.contact!.id)} className="inline-block max-w-full truncate align-middle text-left text-[#0091ae] font-medium hover:underline cursor-pointer">
            {name}
          </button>
        ) : (
          <span>{name}</span>
        );
      },
      csv: (d) => (d.contact ? (String(d.contact.firstName || '') + ' ' + String(d.contact.lastName || '')).trim() : ''),
    },
    { id: 'stage', label: 'Etapa do negócio', defaultOn: true, width: 230, render: (d) => (props.renderStageCell ? props.renderStageCell(d) : txt(stageLabel(d))), csv: stageLabel },
    { id: 'value', label: 'Valor', defaultOn: true, width: 130, render: (d) => <span>{formatDealMoney(d.value, d.currency)}</span>, csv: (d) => String(d.value ?? '') },
    {
      id: 'companies',
      label: 'Negócio → Empresas',
      defaultOn: true,
      width: 190,
      render: (d) =>
        !d.company ? (
          DASH
        ) : props.canViewCompanies && props.onOpenCompany ? (
          <button type="button" onClick={() => props.onOpenCompany?.(d.company!.id)} className="inline-block max-w-full truncate align-middle text-left text-[#0091ae] font-medium hover:underline cursor-pointer">
            {d.company.name}
          </button>
        ) : (
          <span>{d.company.name}</span>
        ),
      csv: (d) => d.company?.name || '',
    },
    { id: 'wonReason', label: 'Motivo do ganho', defaultOn: true, render: (d) => txt(reasonText(wonDef, 'deal_won_reason', d.customProperties, d.wonReason)), csv: (d) => reasonText(wonDef, 'deal_won_reason', d.customProperties, d.wonReason) },
    {
      id: 'proposalLink',
      label: 'Link da proposta',
      defaultOn: true,
      render: (d) => {
        const url = safeHttpUrl(firstDefinedProperty(d.customProperties, PROPOSAL_LINK_KEYS));
        return url ? (
          <a href={url} target="_blank" rel="noopener noreferrer" className="text-[#0091ae] hover:underline">
            Abrir proposta
          </a>
        ) : (
          DASH
        );
      },
      csv: (d) => String(firstDefinedProperty(d.customProperties, PROPOSAL_LINK_KEYS) ?? ''),
    },
    { id: 'pipeline', label: 'Pipeline', defaultOn: true, render: (d) => txt(formatPipelineDisplayName(pipelineMap.get(d.pipelineId)?.name)), csv: (d) => formatPipelineDisplayName(pipelineMap.get(d.pipelineId)?.name) },
    { id: 'solution', label: 'Solução', defaultOn: true, render: (d) => txt(solutionText(d)), csv: (d) => solutionText(d) },
    { id: 'number', label: 'Número', defaultOn: true, width: 110, render: (d) => txt(firstDefinedProperty(d.customProperties, PROPOSAL_NUMBER_KEYS)), csv: (d) => String(firstDefinedProperty(d.customProperties, PROPOSAL_NUMBER_KEYS) ?? '') },
    { id: 'owner', label: 'Proprietário do negócio', defaultOn: false, render: (d) => txt(d.ownerName), csv: (d) => d.ownerName || '' },
    { id: 'closeDate', label: 'Data de fechamento', defaultOn: false, render: (d) => txt(fmtDate(d.expectedCloseDate)), csv: (d) => fmtDate(d.expectedCloseDate) },
    { id: 'createdAt', label: 'Data de criação', defaultOn: false, render: (d) => txt(fmtDate(d.createdAt)), csv: (d) => fmtDate(d.createdAt) },
    { id: 'lastActivityAt', label: 'Data da última atividade', defaultOn: false, render: (d) => txt(fmtDate(d.lastActivityAt)), csv: (d) => fmtDate(d.lastActivityAt) },
    { id: 'mrr', label: 'Valor mensal', defaultOn: false, render: (d) => (props.renderMonthlyCell ? props.renderMonthlyCell(d) : d.mrr ? <span>{formatDealMoney(d.mrr, d.currency)}</span> : DASH), csv: (d) => String(d.mrr ?? '') },
    { id: 'lostReason', label: 'Motivo da perda', defaultOn: false, render: (d) => txt(reasonText(lostDef, 'deal_lost_reason', d.customProperties, d.lostReason)), csv: (d) => reasonText(lostDef, 'deal_lost_reason', d.customProperties, d.lostReason) },
  ];

  const exportView = (visible: CrmColumnDef<EnrichedDeal>[]) => {
    if (!canExport) return;
    downloadTextFile('negocios.csv', rowsToCsv(['Nome do negócio', ...visible.map((c) => c.label)], filtered.map((d) => [d.title, ...visible.map((c) => c.csv(d))])));
    onShowToast?.(filtered.length + ' negócio(s) exportado(s).');
  };

  const finish = async (r: BulkResult, verb: string, clear: () => void) => {
    onShowToast?.(bulkResultMessage(r, verb, { one: 'negócio', many: 'negócios' }));
    clear();
    setModal(null);
    await props.onBulkChanged?.();
  };
  /** Bloqueados pela trava de dono entram como falha (sem chamar o servidor). */
  const withLock = (sel: EnrichedDeal[]) => partitionDealsByOwnerLock(sel, props.dealEditActor);
  const runPatch = async (sel: EnrichedDeal[], build: (d: EnrichedDeal) => Record<string, unknown>, clear: () => void) => {
    if (!f || !canEdit) return;
    setBusy(true);
    try {
      const { allowed, blocked } = withLock(sel);
      const byId = new Map(allowed.map((d) => [d.id, d]));
      const r = await runBulk(allowed.map((d) => d.id), async (id) => {
        let body: Record<string, unknown>;
        try {
          body = build(byId.get(id)!);
        } catch (e) {
          return { ok: false, message: e instanceof Error ? e.message : 'Valor inválido.' };
        }
        return crmRecordRequest('/api/deals/' + encodeURIComponent(id), 'PATCH', body, f);
      });
      r.failed.push(...blocked.map((d) => ({ id: d.id, message: DEAL_NOT_OWNER_MESSAGE, code: 'DEAL_NOT_OWNER' })));
      await finish(r, 'atualizado', clear);
    } finally {
      setBusy(false);
    }
  };
  const runDelete = async (sel: EnrichedDeal[], clear: () => void) => {
    if (!f || !canDelete) return;
    setBusy(true);
    try {
      const { allowed, blocked } = withLock(sel);
      const r = await runBulk(allowed.map((d) => d.id), (id) => crmRecordRequest('/api/deals/' + encodeURIComponent(id), 'DELETE', undefined, f), 2);
      r.failed.push(...blocked.map((d) => ({ id: d.id, message: DEAL_NOT_OWNER_MESSAGE, code: 'DEAL_NOT_OWNER' })));
      await finish(r, 'excluído', clear);
    } finally {
      setBusy(false);
    }
  };

  const editFields: BulkEditField[] = [
    { id: 'closedate', label: 'Data de fechamento (dd/mm/aaaa)', maxLength: 10 },
    { id: 'solution', label: 'Solução', maxLength: 120 },
    { id: 'acquisition', label: 'Canal de aquisição', maxLength: 120 },
    { id: 'nextStep', label: 'Próximo passo', maxLength: 160 },
  ];

  const soon = 'Em breve';
  const bulkActions = (sel: EnrichedDeal[], clear: () => void): CrmBulkAction[] => {
    const { allowed } = withLock(sel);
    const gate = bulkDeleteGate({ canDelete, selectedCount: sel.length, deletableCount: allowed.length });
    const editHint = !canEdit ? DEAL_PROFILE_NO_EDIT_HINT : !allowed.length ? 'Só o dono destes negócios (ou admin/diretoria) pode editá-los.' : undefined;
    const list: CrmBulkAction[] = [
      { id: 'assign', label: 'Atribuir', disabled: Boolean(editHint), hint: editHint, onClick: () => setModal({ kind: 'assign', rows: sel, clear }) },
      { id: 'edit', label: 'Editar', disabled: Boolean(editHint), hint: editHint, onClick: () => setModal({ kind: 'edit', rows: sel, clear }) },
    ];
    if (gate.visible) list.push({ id: 'delete', label: 'Excluir', danger: true, disabled: !gate.enabled, hint: gate.reason || undefined, onClick: () => setModal({ kind: 'delete', rows: sel, clear }) });
    list.push(
      { id: 'review-assoc', label: 'Revisar associações', disabled: true, hint: soon },
      { id: 'tasks', label: 'Criar tarefas', disabled: true, hint: soon },
      { id: 'segment', label: 'Adicionar ao segmento estático', disabled: true, hint: soon },
      { id: 'workflow', label: 'Inscrever no fluxo de trabalho', disabled: true, hint: soon },
      {
        id: 'export-selected',
        label: 'Exportar selecionados',
        overflow: true,
        disabled: !canExport,
        hint: canExport ? undefined : 'Seu perfil não tem a alçada "Exportar dados".',
        onClick: () => downloadTextFile('negocios-selecionados.csv', rowsToCsv(['Nome do negócio', ...columns.map((c) => c.label)], sel.map((d) => [d.title, ...columns.map((c) => c.csv(d))]))),
      }
    );
    return list;
  };

  const blockedInModal = modal ? withLock(modal.rows).blocked.length : 0;

  return (
    <>
      <RecordListView<EnrichedDeal>
        testId="deals"
        title="Negócios"
        totalLabel={new Intl.NumberFormat('pt-BR').format(filtered.length) + (filtered.length === 1 ? ' negócio' : ' negócios')}
        noun={{ one: 'negócio', many: 'negócios', selected: (n) => n + (n === 1 ? ' negócio selecionado' : ' negócios selecionados') }}
        addLabel={props.onCreateDeal ? 'Adicionar negócios' : undefined}
        onAdd={props.onCreateDeal}
        headerActions={props.headerActions}
        api={{
          ...api,
          patch: (p) => {
            api.patch(p);
            if (p.pipelineId) props.onSelectPipeline?.(p.pipelineId);
          },
        }}
        defaultColumns={DEFAULT_COLUMNS}
        searchPlaceholder="Pesquisar negócio, empresa, CNPJ, contato..."
        quickFilters={quickFilters}
        extraFilters={extraFilters}
        sortOptions={SORT_OPTIONS}
        pipelines={[{ id: '', name: 'Todos os pipelines' }, ...pipelines.map((p) => ({ id: p.id, name: formatPipelineDisplayName(p.name) }))]}
        canBoard
        onDisplayChange={props.onDisplayChange}
        columns={columns}
        nameColumn={{
          label: 'Nome do negócio',
          text: (d) => d.title || 'Negócio sem nome',
          render: (d) => (
            <button type="button" onClick={() => onOpenDeal(d)} className="inline-block max-w-full truncate align-middle text-left text-[#0091ae] font-medium hover:underline cursor-pointer" data-testid="deals-row-name">
              {d.title || 'Negócio sem nome'}
            </button>
          ),
        }}
        rows={rows}
        rowId={(d) => d.id}
        onOpenRow={onOpenDeal}
        loading={false}
        emptyText="Nenhum negócio encontrado com estes filtros."
        total={filtered.length}
        page={safePage}
        onPage={setPage}
        bulkActions={bulkActions}
        canExport={canExport}
        onExport={exportView}
      />
      {modal?.kind === 'assign' ? (
        <BulkAssignModal
          count={modal.rows.length - blockedInModal}
          noun="negócio(s)"
          owners={props.ownerOptions || []}
          busy={busy}
          onClose={() => setModal(null)}
          onConfirm={(o) => void runPatch(modal.rows, (d) => buildDealFieldPatch('owner', o.id, d, { ownerOptions: props.ownerOptions }), modal.clear)}
          testId="deals"
        />
      ) : null}
      {modal?.kind === 'edit' ? (
        <BulkEditModal
          count={modal.rows.length - blockedInModal}
          noun="negócio(s)"
          fields={editFields}
          busy={busy}
          onClose={() => setModal(null)}
          onConfirm={(field, value) => void runPatch(modal.rows, (d) => buildDealFieldPatch(field as DealFieldKey, value, d), modal.clear)}
          testId="deals"
        />
      ) : null}
      {modal?.kind === 'delete' && canDelete ? (
        <BulkDeleteModal
          count={modal.rows.length - blockedInModal}
          noun="negócio(s)"
          blockedCount={blockedInModal}
          blockedReason="só o dono (ou admin/diretoria) pode excluí-los."
          busy={busy}
          onClose={() => setModal(null)}
          onConfirm={() => void runDelete(modal.rows, modal.clear)}
          testId="deals"
        />
      ) : null}
    </>
  );
}

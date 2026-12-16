'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Check } from 'lucide-react';
import ListRefreshButton from './ListRefreshButton';
import {
  buildStepper,
  delayIndicator,
  fieldsDraftFrom,
  fieldsPatchFrom,
  groupTasks,
  isWorkflowClosed,
  openFlowAvailability,
  stageMoveConfirmText,
  stageMoveOptions,
  WON_WORKFLOW_FREIGHT_PAID_BY_OPTIONS,
  WON_WORKFLOW_SHIPPING_OPTIONS,
  WON_WORKFLOW_STAGE_LABEL,
  WON_WORKFLOW_SUPPLIER_OPTIONS,
  wonWorkflowAccess,
  wonWorkflowApi,
  type ApiFailureKind,
  type FieldsDraft,
  type StageMoveOption,
  type TaskGroup,
  type WonWorkflowViewData,
} from '../lib/won-workflow-ui';

export interface DealWonWorkflowPanelProps {
  dealId: string;
  /** RBAC do item crm.deals_kanban (editar). Sem ele a tela é só leitura. */
  canEdit: boolean;
  /** O negócio tem proposta do ERP vinculada (sem ela o fluxo não pode ser aberto). */
  hasLinkedProposal?: boolean;
  /** O negócio já está na etapa de ganho. */
  dealWon?: boolean;
  onShowToast?: (msg: string) => void;
}

type LoadState =
  | { kind: 'loading' }
  | { kind: 'ready'; view: WonWorkflowViewData }
  | { kind: 'empty' }
  | { kind: 'blocked'; reason: Extract<ApiFailureKind, 'migration_pending' | 'forbidden'>; message: string }
  | { kind: 'error'; message: string };

const inputCls = 'w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-800 disabled:bg-slate-50 disabled:text-slate-500';
const labelCls = 'block text-[10px] font-semibold text-slate-400 mb-1';

/** Estado amigável do 503 (migração pendente) e do 403; usado também pelo chat. */
export function WonWorkflowBlockedNotice({ reason, message }: { reason: 'migration_pending' | 'forbidden'; message: string }) {
  return (
    <div
      role="status"
      data-testid={reason === 'migration_pending' ? 'won-workflow-migration-pending' : 'won-workflow-forbidden'}
      className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900"
    >
      <div className="font-semibold mb-1">{reason === 'migration_pending' ? 'Recurso ainda não ativado' : 'Acesso restrito'}</div>
      <p>{message}</p>
    </div>
  );
}

export default function DealWonWorkflowPanel({
  dealId,
  canEdit,
  hasLinkedProposal = true,
  dealWon = true,
  onShowToast,
}: DealWonWorkflowPanelProps) {
  const access = wonWorkflowAccess(canEdit);
  const openAvail = openFlowAvailability({ hasLinkedProposal, dealWon });
  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [moving, setMoving] = useState<StageMoveOption | null>(null);
  const [reason, setReason] = useState('');
  const [draft, setDraft] = useState<FieldsDraft | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const apply = useCallback((view: WonWorkflowViewData) => {
    setState({ kind: 'ready', view });
    setDraft(fieldsDraftFrom(view.workflow));
  }, []);

  const load = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!opts?.silent) setState({ kind: 'loading' });
      const r = await wonWorkflowApi.load(fetch as never, dealId);
      if (r.ok) {
        if (r.data) apply(r.data);
        else setState({ kind: 'empty' });
      } else if (r.kind === 'migration_pending' || r.kind === 'forbidden') {
        setState({ kind: 'blocked', reason: r.kind, message: r.message });
      } else {
        setState({ kind: 'error', message: r.message });
      }
    },
    [dealId, apply]
  );

  useEffect(() => {
    setMoving(null);
    setReason('');
    setFormError(null);
    void load();
  }, [load]);

  const run = async (fn: () => ReturnType<typeof wonWorkflowApi.moveStage>, okMsg?: string): Promise<boolean> => {
    setBusy(true);
    setFormError(null);
    try {
      const r = await fn();
      if (r.ok) {
        apply(r.data);
        if (okMsg) onShowToast?.(okMsg);
        return true;
      }
      if (r.kind === 'migration_pending' || r.kind === 'forbidden') setState({ kind: 'blocked', reason: r.kind, message: r.message });
      else setFormError(r.message);
      if (r.kind === 'conflict') void load({ silent: true });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const header = (
    <div className="flex items-center justify-between gap-2 px-1 pb-2">
      <div className="text-xs font-semibold text-slate-800">Fluxo de ganho</div>
      <ListRefreshButton
        listing="won-workflow"
        loading={refreshing}
        ariaLabel="Atualizar fluxo de ganho"
        onClick={async () => {
          setRefreshing(true);
          try {
            await load({ silent: true });
          } finally {
            setRefreshing(false);
          }
        }}
      />
    </div>
  );

  if (state.kind === 'loading') {
    return (
      <div className="p-4 text-xs text-slate-500" data-testid="won-workflow-loading">
        Carregando…
      </div>
    );
  }
  if (state.kind === 'blocked') {
    return (
      <div className="p-4 space-y-3" data-testid="won-workflow-panel">
        {header}
        <WonWorkflowBlockedNotice reason={state.reason} message={state.message} />
      </div>
    );
  }
  if (state.kind === 'error') {
    return (
      <div className="p-4 space-y-3" data-testid="won-workflow-panel">
        {header}
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800">
          {state.message}
        </div>
      </div>
    );
  }
  if (state.kind === 'empty') {
    return (
      <div className="p-4 space-y-3" data-testid="won-workflow-panel">
        {header}
        <div className="rounded-lg border border-slate-200 p-4 text-xs text-slate-600" data-testid="won-workflow-empty">
          Este negócio ainda não tem fluxo de ganho. Ele é aberto automaticamente quando a proposta é aprovada.
          {openAvail.guidance && (
            <p className="mt-2 text-amber-800" data-testid="won-workflow-open-guidance">
              {openAvail.guidance}
            </p>
          )}
          {access.canEdit && (
            <div className="mt-3">
              <button
                type="button"
                disabled={busy || !openAvail.enabled}
                title={openAvail.guidance || undefined}
                onClick={() => void run(() => wonWorkflowApi.open(fetch as never, dealId), 'Fluxo de ganho aberto.')}
                className="px-3 py-1.5 rounded-md bg-accent text-white text-xs font-semibold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Abrir fluxo agora
              </button>
              {formError && <p className="mt-2 text-red-700">{formError}</p>}
            </div>
          )}
        </div>
        {access.readOnlyNotice && <p className="text-[11px] text-slate-500">{access.readOnlyNotice}</p>}
      </div>
    );
  }

  const { view } = state;
  const wf = view.workflow;
  const closed = isWorkflowClosed(wf);
  const editable = access.canEdit && !closed;
  const steps = buildStepper(wf);
  const delay = delayIndicator(view);
  const { groups, ml } = groupTasks(view.tasks);
  const moves = editable ? stageMoveOptions(wf) : [];
  const fieldsPatch = draft ? fieldsPatchFrom(wf, draft) : {};
  const dirty = Object.keys(fieldsPatch).length > 0;
  const setD = (p: Partial<FieldsDraft>) => setDraft((d) => (d ? { ...d, ...p } : d));

  const confirmMove = async () => {
    if (!moving) return;
    if (moving.reasonRequired && !reason.trim()) {
      setFormError(moving.to === 'CANCELADO' ? 'Informe o motivo do cancelamento.' : 'Descreva a pendência.');
      return;
    }
    const ok = await run(() => wonWorkflowApi.moveStage(fetch as never, dealId, moving.to, reason.trim() || undefined), 'Etapa atualizada.');
    if (ok) {
      setMoving(null);
      setReason('');
    }
  };

  const renderTasks = (g: TaskGroup) => (
    <div key={g.isChecklistMl ? 'ml' : g.stage} className="rounded-lg border border-slate-200" data-testid={g.isChecklistMl ? 'won-workflow-ml-checklist' : undefined}>
      <div className="flex items-center justify-between px-3 py-2 border-b border-slate-100 bg-slate-50 rounded-t-lg">
        <span className="text-xs font-semibold text-slate-800">{g.label}</span>
        <span className="text-[11px] text-slate-500">
          {g.done}/{g.tasks.length}
        </span>
      </div>
      <ul className="divide-y divide-slate-100">
        {g.tasks.map((t) => (
          <li key={t.id} className="flex items-start gap-2 px-3 py-2 text-xs">
            <input
              type="checkbox"
              className="mt-0.5 cursor-pointer disabled:cursor-not-allowed"
              checked={t.done}
              disabled={!editable || busy}
              aria-label={t.title}
              onChange={(e) => void run(() => wonWorkflowApi.setTask(fetch as never, dealId, t.id, e.target.checked))}
            />
            <div className="min-w-0">
              <div className={t.done ? 'text-slate-400 line-through' : 'text-slate-800'}>{t.title}</div>
              {t.done && t.doneBy && (
                <div className="text-[10px] text-slate-400">
                  {t.doneBy}
                </div>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );

  return (
    <div className="p-4 space-y-4" data-testid="won-workflow-panel">
      {header}

      <div className="rounded-lg border border-slate-200 p-3 space-y-2">
        <div className="text-sm font-semibold text-slate-900" data-testid="won-workflow-name">
          {wf.name}
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500">
          <span>Responsável: {wf.ownerName}</span>
          <span>Etapa: {WON_WORKFLOW_STAGE_LABEL[wf.stage]}</span>
          <span
            data-testid="won-workflow-delay"
            data-tone={delay.tone}
            className={
              delay.tone === 'late'
                ? 'rounded-full bg-red-50 text-red-700 border border-red-200 px-2 py-0.5 font-semibold'
                : delay.tone === 'ok'
                  ? 'rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 px-2 py-0.5 font-semibold'
                  : ''
            }
          >
            {delay.label}
          </span>
        </div>
        {wf.stage === 'PENDENCIAS' && wf.pendingReason && (
          <p className="text-xs rounded-md bg-amber-50 border border-amber-200 text-amber-900 p-2">Pendência: {wf.pendingReason}</p>
        )}
        {wf.stage === 'CANCELADO' && wf.cancelReason && (
          <p className="text-xs rounded-md bg-red-50 border border-red-200 text-red-800 p-2">Cancelado: {wf.cancelReason}</p>
        )}
        <ol className="flex flex-wrap gap-1 pt-1" aria-label="Etapas do fluxo">
          {steps.map((s) => (
            <li
              key={s.id}
              data-state={s.state}
              className={`flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-semibold ${
                s.state === 'current'
                  ? 'border-accent text-accent bg-white'
                  : s.state === 'done'
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                    : 'border-slate-200 text-slate-400'
              }`}
            >
              {s.state === 'done' && <Check className="w-3 h-3" aria-hidden="true" />}
              {s.label}
            </li>
          ))}
        </ol>

        {editable && moves.length > 0 && !moving && (
          <div className="flex flex-wrap gap-2 pt-1" data-testid="won-workflow-moves">
            {moves.map((m) => (
              <button
                key={m.to}
                type="button"
                disabled={busy}
                onClick={() => {
                  setMoving(m);
                  setReason('');
                  setFormError(null);
                }}
                className={`px-2.5 py-1.5 rounded-md text-xs font-semibold cursor-pointer disabled:opacity-50 ${
                  m.kind === 'advance' ? 'bg-accent text-white' : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
        )}
        {moving && (
          <div className="rounded-md border border-slate-300 bg-slate-50 p-3 space-y-2" role="alertdialog" aria-label="Confirmar mudança de etapa" data-testid="won-workflow-confirm">
            <p className="text-xs text-slate-800">{stageMoveConfirmText(wf.stage, moving.to)}</p>
            {(moving.reasonRequired || moving.to === 'PAUSADO') && (
              <div>
                <label className={labelCls} htmlFor="won-wf-reason">
                  {moving.to === 'CANCELADO' ? 'Motivo do cancelamento' : moving.to === 'PENDENCIAS' ? 'Descrição da pendência' : 'Observação (opcional)'}
                </label>
                <textarea id="won-wf-reason" className={inputCls} rows={2} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} />
              </div>
            )}
            <div className="flex gap-2">
              <button type="button" disabled={busy} onClick={() => void confirmMove()} className="px-3 py-1.5 rounded-md bg-accent text-white text-xs font-semibold cursor-pointer disabled:opacity-50">
                Confirmar
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setMoving(null);
                  setFormError(null);
                }}
                className="px-3 py-1.5 rounded-md border border-slate-300 bg-white text-xs font-semibold text-slate-700 cursor-pointer"
              >
                Voltar
              </button>
            </div>
          </div>
        )}
        {formError && (
          <p role="alert" className="text-xs text-red-700" data-testid="won-workflow-error">
            {formError}
          </p>
        )}
        {access.readOnlyNotice && (
          <p className="text-[11px] text-slate-500" data-testid="won-workflow-readonly">
            {access.readOnlyNotice}
          </p>
        )}
        {closed && <p className="text-[11px] text-slate-500">Fluxo encerrado: não aceita mais alterações.</p>}
      </div>

      <section className="space-y-2" aria-label="Tarefas">
        <div className="text-xs font-semibold text-slate-800">Tarefas</div>
        {groups.map(renderTasks)}
        {ml && renderTasks(ml)}
      </section>

      {draft && (
        <section className="rounded-lg border border-slate-200 p-3 space-y-3" aria-label="Campos do fluxo" data-testid="won-workflow-fields">
          <div className="text-xs font-semibold text-slate-800">Campos do fluxo</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <span className={labelCls}>Proposta nº</span>
              <div className="text-xs text-slate-800">{wf.fields.proposalNumber || '--'}</div>
            </div>
            <div>
              <span className={labelCls}>Link da proposta</span>
              {wf.fields.proposalLink ? (
                <a className="text-xs text-accent underline" href={wf.fields.proposalLink}>
                  Abrir proposta
                </a>
              ) : (
                <div className="text-xs text-slate-800">--</div>
              )}
            </div>
            <div>
              <span className={labelCls}>Empresa</span>
              <div className="text-xs text-slate-800">{wf.fields.company || '--'}</div>
            </div>
            <div>
              <label className={labelCls} htmlFor="won-wf-solution">
                Solução
              </label>
              <input id="won-wf-solution" className={inputCls} disabled={!editable} value={draft.solution} onChange={(e) => setD({ solution: e.target.value })} />
            </div>
            <div>
              <label className={labelCls} htmlFor="won-wf-shipping">
                Envio
              </label>
              <select id="won-wf-shipping" className={inputCls} disabled={!editable} value={draft.shipping} onChange={(e) => setD({ shipping: e.target.value })}>
                <option value="">--</option>
                {WON_WORKFLOW_SHIPPING_OPTIONS.map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls} htmlFor="won-wf-freight">
                Frete pago por
              </label>
              <select id="won-wf-freight" className={inputCls} disabled={!editable} value={draft.freightPaidBy} onChange={(e) => setD({ freightPaidBy: e.target.value })}>
                <option value="">--</option>
                {WON_WORKFLOW_FREIGHT_PAID_BY_OPTIONS.map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls} htmlFor="won-wf-tracking">
                Rastreio
              </label>
              <input id="won-wf-tracking" className={inputCls} disabled={!editable} maxLength={200} value={draft.tracking} onChange={(e) => setD({ tracking: e.target.value })} />
            </div>
            <div>
              <label className={labelCls} htmlFor="won-wf-invoice">
                Nota fiscal (nº)
              </label>
              <input id="won-wf-invoice" className={inputCls} disabled={!editable} maxLength={60} value={draft.invoiceNumber} onChange={(e) => setD({ invoiceNumber: e.target.value })} />
            </div>
            {wf.channel === 'MERCADO_LIVRE' && (
              <div>
                <label className={labelCls} htmlFor="won-wf-ml-order">
                  Nº do pedido (Mercado Livre)
                </label>
                <input id="won-wf-ml-order" className={inputCls} disabled={!editable} maxLength={80} value={draft.marketplaceOrderNumber} onChange={(e) => setD({ marketplaceOrderNumber: e.target.value })} />
              </div>
            )}
            <div className="sm:col-span-2">
              <label className={labelCls} htmlFor="won-wf-items">
                Itens enviados
              </label>
              <textarea id="won-wf-items" className={inputCls} rows={2} maxLength={2000} disabled={!editable} value={draft.itemsSent} onChange={(e) => setD({ itemsSent: e.target.value })} />
            </div>
            <div className="sm:col-span-2">
              <label className="flex items-center gap-2 text-xs text-slate-800">
                <input type="checkbox" disabled={!editable || busy} checked={draft.needsPurchase} onChange={(e) => setD({ needsPurchase: e.target.checked })} />
                Precisa de compra
              </label>
            </div>
            <div className="sm:col-span-2 space-y-2">
              <span className={labelCls}>Fornecedor e nº do pedido</span>
              {draft.supplierOrders.length === 0 && <div className="text-xs text-slate-500">--</div>}
              {draft.supplierOrders.map((s, i) => (
                <div key={i} className="flex gap-2">
                  <select
                    aria-label="Fornecedor"
                    className={inputCls}
                    disabled={!editable}
                    value={s.supplier}
                    onChange={(e) => setD({ supplierOrders: draft.supplierOrders.map((x, j) => (j === i ? { ...x, supplier: e.target.value } : x)) })}
                  >
                    <option value="">Escolha o fornecedor</option>
                    {WON_WORKFLOW_SUPPLIER_OPTIONS.map((o) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                  </select>
                  <input
                    aria-label="Nº do pedido"
                    className={inputCls}
                    disabled={!editable}
                    maxLength={80}
                    value={s.orderNumber}
                    onChange={(e) => setD({ supplierOrders: draft.supplierOrders.map((x, j) => (j === i ? { ...x, orderNumber: e.target.value } : x)) })}
                  />
                  {editable && (
                    <button
                      type="button"
                      aria-label="Remover fornecedor"
                      onClick={() => setD({ supplierOrders: draft.supplierOrders.filter((_, j) => j !== i) })}
                      className="px-2 text-xs text-slate-500 hover:text-red-700 cursor-pointer"
                    >
                      Remover
                    </button>
                  )}
                </div>
              ))}
              {editable && draft.supplierOrders.length < 20 && (
                <button
                  type="button"
                  onClick={() => setD({ supplierOrders: [...draft.supplierOrders, { supplier: '', orderNumber: '' }] })}
                  className="text-xs font-semibold text-accent cursor-pointer"
                >
                  Adicionar fornecedor
                </button>
              )}
            </div>
          </div>
          {editable && (
            <div className="flex gap-2">
              <button
                type="button"
                disabled={!dirty || busy}
                onClick={() => void run(() => wonWorkflowApi.updateFields(fetch as never, dealId, fieldsPatch), 'Campos salvos.')}
                className="px-3 py-1.5 rounded-md bg-accent text-white text-xs font-semibold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Salvar campos
              </button>
              {dirty && (
                <button type="button" onClick={() => setDraft(fieldsDraftFrom(wf))} className="px-3 py-1.5 rounded-md border border-slate-300 bg-white text-xs font-semibold text-slate-700 cursor-pointer">
                  Descartar
                </button>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
}

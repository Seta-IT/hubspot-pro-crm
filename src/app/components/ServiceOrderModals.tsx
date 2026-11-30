'use client';

import React, { useState } from 'react';
import { Copy, Edit3, Plus, Trash2, X } from 'lucide-react';
import type { Company, ErpRentalContract, ErpServiceOrder, ErpServiceOrderItem, ErpServiceOrderItemKind, ErpServiceOrderRecurrence } from '../../db/types';
import { CompanyComboboxPicker } from './CompanyComboboxPicker';
import { serviceOrderCustomerFields } from '../lib/company-search';
import {
  normalizeServiceOrderStatus,
  suggestNextMeasurementPeriod,
  todayBr,
  validateDuplicateServiceOrderInput,
} from '../../modules/erp/service-order-workflow';
import { formatBRL } from './ui-helpers';
import {
  SERVICE_ORDER_ITEM_KIND_LABEL,
  SERVICE_ORDER_ITEM_KINDS,
  SERVICE_ORDER_SERVICE_TYPES,
  serviceOrderItemLineTotal,
  serviceOrderItemsFromRentalContract,
  serviceOrderItemsTotal,
} from '../../modules/erp/service-order-items';
import { recurrenceMonths, SERVICE_ORDER_RECURRENCE_LABEL } from '../../modules/erp/service-order-schedule';

const INPUT = 'w-full px-3 py-2 rounded border border-slate-300 bg-white text-xs';
const LABEL = 'block font-semibold text-slate-700 mb-1';

export const SERVICE_ORDER_TECHNICIANS = [
  'Michelle da Rocha',
  'Evelyn Olivia de Rosa Ternero',
  'Wesley Brito',
  'Marcelo Mira',
];

function ModalShell({
  title,
  icon,
  onClose,
  children,
  testId,
}: {
  title: string;
  icon: React.ReactNode;
  onClose: () => void;
  children: React.ReactNode;
  testId: string;
}) {
  return (
    <div className="fixed inset-0 z-50 bg-slate-900/70 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto" data-testid={testId}>
      <div className="bg-white rounded-lg border border-slate-300 shadow-2xl max-w-4xl w-full overflow-visible my-8">
        <div className="px-6 py-4 bg-[#1e3a6e] text-white flex items-center justify-between rounded-t-lg">
          <div className="flex items-center gap-2">
            {icon}
            <h3 className="text-sm font-semibold">{title}</h3>
          </div>
          <button type="button" onClick={onClose} className="text-slate-300 hover:text-white cursor-pointer" aria-label="Fechar">
            <X className="w-5 h-5" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** Nova O.S. / Editar O.S.: cliente pelo combobox de clientes cadastrados, situacao e historico. */
export function ServiceOrderEditorModal({
  title,
  order,
  isNew,
  companies,
  statusOptions,
  contracts = [],
  onClose,
  onSave,
}: {
  title: string;
  order: ErpServiceOrder;
  isNew: boolean;
  companies: Company[];
  statusOptions: string[];
  contracts?: ErpRentalContract[];
  onClose: () => void;
  onSave: (values: ErpServiceOrder) => Promise<string | null>;
}) {
  const [values, setValues] = useState<ErpServiceOrder>(() => ({
    ...order,
    status: normalizeServiceOrderStatus(order.status),
    priority: order.priority || 'NORMAL',
  }));
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const set = (patch: Partial<ErpServiceOrder>) => setValues((v) => ({ ...v, ...patch }));
  const statuses = statusOptions.includes(values.status) ? statusOptions : [...statusOptions, values.status];
  const technicians = values.technicianName && !SERVICE_ORDER_TECHNICIANS.includes(values.technicianName)
    ? [values.technicianName, ...SERVICE_ORDER_TECHNICIANS]
    : SERVICE_ORDER_TECHNICIANS;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!String(values.companyName || '').trim()) {
      setErrorMsg('Selecione o cliente da O.S. na lista de clientes cadastrados.');
      return;
    }
    setErrorMsg(null);
    setSaving(true);
    try {
      const items = (values.items || []).filter((i) => String(i.description || '').trim() || String(i.partNumber || '').trim());
      const totalAmount = items.length ? serviceOrderItemsTotal(items) : Number(values.totalAmount) || 0;
      const err = await onSave({ ...values, items, totalAmount });
      if (err) setErrorMsg(err);
    } finally {
      setSaving(false);
    }
  };

  const history = [...(order.statusHistory || [])].reverse();
  const items = values.items || [];
  const itemsTotal = serviceOrderItemsTotal(items);
  // Atualizacoes funcionais: varias edicoes seguidas nunca usam uma lista de itens antiga.
  const updateItems = (fn: (list: ErpServiceOrderItem[]) => ErpServiceOrderItem[]) =>
    setValues((v) => ({ ...v, items: fn(v.items || []) }));
  const setItem = (idx: number, patch: Partial<ErpServiceOrderItem>) =>
    updateItems((list) =>
      list.map((it, i) => {
        if (i !== idx) return it;
        const next = { ...it, ...patch };
        return { ...next, total: serviceOrderItemLineTotal(next) };
      })
    );
  const addItem = (kind: ErpServiceOrderItemKind) =>
    updateItems((list) => [
      ...list,
      { id: `osit-${Date.now().toString(36)}-${list.length}-${Math.random().toString(36).slice(2, 5)}`, kind, partNumber: '', description: '', quantity: 1, unitPrice: 0, total: 0 },
    ]);
  const removeItem = (idx: number) => updateItems((list) => list.filter((_, i) => i !== idx));
  const digitsOf = (v: unknown) => String(v || '').replace(/\D+/g, '');
  // Trava Fiscal: so contratos do MESMO CNPJ do cliente da OS.
  const clientContracts = contracts.filter(
    (c) =>
      (values.companyId && c.companyId === values.companyId) ||
      (digitsOf(values.companyCnpj) && digitsOf(c.companyCnpj) === digitsOf(values.companyCnpj))
  ).filter((c) => !digitsOf(values.companyCnpj) || !digitsOf(c.companyCnpj) || digitsOf(c.companyCnpj) === digitsOf(values.companyCnpj));
  const importContract = (contractId: string) => {
    const c = clientContracts.find((x) => x.id === contractId);
    if (!c) return;
    const fromContract = serviceOrderItemsFromRentalContract(c);
    setValues((v) => {
      const list = v.items || [];
      const known = new Set(list.map((i) => `${i.partNumber}|${i.serialNumber || ''}|${i.description}`));
      return {
        ...v,
        rentalContractId: c.id,
        rentalContractNumber: c.contractNumber,
        serviceType: v.serviceType || 'Locação de equipamentos',
        items: [...list, ...fromContract.filter((i) => !known.has(`${i.partNumber}|${i.serialNumber || ''}|${i.description}`))],
      };
    });
  };

  return (
    <ModalShell title={title} icon={<Edit3 className="w-4 h-4 text-slate-200" />} onClose={onClose} testId="os-editor-modal">
      <form onSubmit={submit} className="p-6 space-y-3 text-xs max-h-[82vh] overflow-y-auto">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className={LABEL}>Nº da O.S.</label>
            <input className={`${INPUT} bg-slate-50`} value={values.code} readOnly data-testid="os-editor-code" />
          </div>
          <div>
            <label className={LABEL}>Situação</label>
            <select className={INPUT} value={values.status} onChange={(e) => set({ status: e.target.value })} data-testid="os-editor-status">
              {statuses.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </div>
          <div className="sm:col-span-2">
            <label className={LABEL}>Cliente *</label>
            <CompanyComboboxPicker
              companies={companies}
              value={values.companyName}
              testIdPrefix="os-editor-cliente"
              invalid={Boolean(errorMsg) && !values.companyName}
              onSelect={(c) => set(serviceOrderCustomerFields(c))}
            />
            <div className="mt-1 text-[10.5px] text-slate-500" data-testid="os-editor-cliente-info">
              {values.companyId
                ? `Cliente cadastrado${values.companyCnpj ? ` • CNPJ/CPF ${values.companyCnpj}` : ''}`
                : values.companyName
                  ? 'Cliente digitado em O.S. antiga: escolha o cadastro na lista para vincular.'
                  : 'Digite nome, nome fantasia ou CNPJ e escolha o cliente cadastrado.'}
            </div>
          </div>
          <div>
            <label className={LABEL}>Tipo de serviço executado</label>
            <input
              className={INPUT}
              list="os-service-types"
              value={values.serviceType || ''}
              placeholder="Ex.: Locação de equipamentos, Spare parts, Manutenção"
              onChange={(e) => set({ serviceType: e.target.value })}
              data-testid="os-editor-service-type"
            />
            <datalist id="os-service-types">
              {SERVICE_ORDER_SERVICE_TYPES.map((t) => (
                <option key={t} value={t} />
              ))}
            </datalist>
          </div>
          <div>
            <label className={LABEL}>E-mail do cliente para envio da O.S.</label>
            <input
              className={INPUT}
              value={values.contactEmail || ''}
              placeholder="contato@cliente.com.br (vários separados por vírgula)"
              onChange={(e) => set({ contactEmail: e.target.value })}
              data-testid="os-editor-contact-email"
            />
          </div>
          <div>
            <label className={LABEL}>Técnico Responsável</label>
            <select className={INPUT} value={values.technicianName || ''} onChange={(e) => set({ technicianName: e.target.value })}>
              <option value="">Selecione</option>
              {technicians.map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
          </div>
          <div>
            <label className={LABEL}>Vendedor</label>
            <input className={INPUT} value={values.sellerName || ''} onChange={(e) => set({ sellerName: e.target.value })} />
          </div>
          <div>
            <label className={LABEL}>Equipamento / Modelo</label>
            <input className={INPUT} value={values.equipmentName || ''} onChange={(e) => set({ equipmentName: e.target.value })} />
          </div>
          <div>
            <label className={LABEL}>Nº de Série / S/N</label>
            <input className={INPUT} value={values.serialNumber || ''} onChange={(e) => set({ serialNumber: e.target.value })} />
          </div>
          <div>
            <label className={LABEL}>Prioridade / SLA</label>
            <select
              className={INPUT}
              value={values.priority || 'NORMAL'}
              onChange={(e) => set({ priority: e.target.value as ErpServiceOrder['priority'] })}
            >
              {['NORMAL', 'ALTA', 'CRITICA', 'BAIXA'].map((p) => (
                <option key={p} value={p}>{p}</option>
              ))}
            </select>
          </div>
          <div>
            <label className={LABEL}>Valor (R$){items.length ? ' (soma dos itens)' : ''}</label>
            <input
              type="number"
              step="0.01"
              className={`${INPUT} ${items.length ? 'bg-slate-50' : ''}`}
              readOnly={items.length > 0}
              value={String(items.length ? itemsTotal : values.totalAmount ?? 0)}
              onChange={(e) => set({ totalAmount: Number(e.target.value) })}
              data-testid="os-editor-total"
            />
          </div>
          <div>
            <label className={LABEL}>Data de emissão / entrada</label>
            <input className={INPUT} placeholder="DD/MM/AAAA" value={values.entryDate || ''} onChange={(e) => set({ entryDate: e.target.value })} />
          </div>
          <div>
            <label className={LABEL}>Data de saída / conclusão</label>
            <input className={INPUT} placeholder="DD/MM/AAAA" value={values.exitDate === '—' ? '' : values.exitDate || ''} onChange={(e) => set({ exitDate: e.target.value })} />
          </div>
          <div>
            <label className={LABEL}>Período da medição: início</label>
            <input className={INPUT} placeholder="DD/MM/AAAA" value={values.measurementPeriodStart || ''} onChange={(e) => set({ measurementPeriodStart: e.target.value })} />
          </div>
          <div>
            <label className={LABEL}>Período da medição: fim</label>
            <input className={INPUT} placeholder="DD/MM/AAAA" value={values.measurementPeriodEnd || ''} onChange={(e) => set({ measurementPeriodEnd: e.target.value })} />
          </div>
          <div>
            <label className={LABEL}>Gerar O.S. deste cliente (alerta)</label>
            <select
              className={INPUT}
              value={values.recurrence || (values.measurementPeriodStart && values.measurementPeriodEnd ? 'MENSAL' : 'NENHUMA')}
              onChange={(e) => set({ recurrence: e.target.value as ErpServiceOrderRecurrence })}
              data-testid="os-editor-recurrence"
            >
              {(Object.keys(SERVICE_ORDER_RECURRENCE_LABEL) as ErpServiceOrderRecurrence[]).map((r) => (
                <option key={r} value={r}>{SERVICE_ORDER_RECURRENCE_LABEL[r]}</option>
              ))}
            </select>
          </div>
          <div>
            <label className={LABEL}>Dia de gerar (mês seguinte ao período)</label>
            <input
              type="number"
              min={1}
              max={28}
              className={INPUT}
              value={String(values.generationDay ?? 1)}
              onChange={(e) => set({ generationDay: Math.max(1, Math.min(28, Number(e.target.value) || 1)) })}
              data-testid="os-editor-generation-day"
            />
          </div>
          <div className="sm:col-span-2 pt-2 border-t border-slate-100" data-testid="os-editor-items">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
              <span className="font-semibold text-slate-700">Equipamentos, serviços e valores</span>
              <div className="flex flex-wrap items-center gap-1">
                {clientContracts.length > 0 && (
                  <select
                    className="px-2 py-1 rounded border border-slate-300 bg-white text-[11px]"
                    value=""
                    onChange={(e) => importContract(e.target.value)}
                    data-testid="os-editor-import-contract"
                    aria-label="Trazer equipamentos locados do contrato"
                  >
                    <option value="">Trazer equipamentos do contrato...</option>
                    {clientContracts.map((c) => (
                      <option key={c.id} value={c.id}>{c.contractNumber} - {(c.equipments || []).length} equip.</option>
                    ))}
                  </select>
                )}
                {SERVICE_ORDER_ITEM_KINDS.map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => addItem(k)}
                    data-testid={`os-editor-add-${k}`}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-[11px] font-semibold text-slate-700 cursor-pointer"
                  >
                    <Plus className="w-3 h-3" /> {SERVICE_ORDER_ITEM_KIND_LABEL[k]}
                  </button>
                ))}
              </div>
            </div>
            {items.length === 0 ? (
              <div className="text-[11px] text-slate-500">Nenhum item. Adicione equipamentos (com part number), serviços ou spare.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-[11px]">
                  <thead className="text-[10px] uppercase text-slate-500">
                    <tr>
                      <th className="text-left py-1 pr-1">Tipo</th>
                      <th className="text-left py-1 pr-1">Part number</th>
                      <th className="text-left py-1 pr-1">Descrição</th>
                      <th className="text-left py-1 pr-1">S/N</th>
                      <th className="text-right py-1 pr-1">Qtd</th>
                      <th className="text-right py-1 pr-1">Unitário (R$)</th>
                      <th className="text-right py-1 pr-1">Total</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((it, idx) => (
                      <tr key={it.id} className="border-t border-slate-100" data-testid="os-editor-item-row">
                        <td className="py-1 pr-1">
                          <select className="px-1 py-1 rounded border border-slate-300 bg-white" value={it.kind} onChange={(e) => setItem(idx, { kind: e.target.value as ErpServiceOrderItemKind })}>
                            {SERVICE_ORDER_ITEM_KINDS.map((k) => (
                              <option key={k} value={k}>{SERVICE_ORDER_ITEM_KIND_LABEL[k]}</option>
                            ))}
                          </select>
                        </td>
                        <td className="py-1 pr-1">
                          <input className="w-28 px-1 py-1 rounded border border-slate-300 font-mono" value={it.partNumber} onChange={(e) => setItem(idx, { partNumber: e.target.value })} data-testid="os-editor-item-pn" aria-label="Part number" />
                        </td>
                        <td className="py-1 pr-1">
                          <input className="w-full min-w-[140px] px-1 py-1 rounded border border-slate-300" value={it.description} onChange={(e) => setItem(idx, { description: e.target.value })} aria-label="Descrição" />
                        </td>
                        <td className="py-1 pr-1">
                          <input className="w-24 px-1 py-1 rounded border border-slate-300 font-mono" value={it.serialNumber || ''} onChange={(e) => setItem(idx, { serialNumber: e.target.value })} aria-label="Nº de série" />
                        </td>
                        <td className="py-1 pr-1">
                          <input type="number" min={0} step="1" className="w-14 px-1 py-1 rounded border border-slate-300 text-right" value={String(it.quantity)} onChange={(e) => setItem(idx, { quantity: Number(e.target.value) })} data-testid="os-editor-item-qty" aria-label="Quantidade" />
                        </td>
                        <td className="py-1 pr-1">
                          <input type="number" min={0} step="0.01" className="w-24 px-1 py-1 rounded border border-slate-300 text-right" value={String(it.unitPrice)} onChange={(e) => setItem(idx, { unitPrice: Number(e.target.value) })} data-testid="os-editor-item-unit" aria-label="Valor unitário" />
                        </td>
                        <td className="py-1 pr-1 text-right font-semibold whitespace-nowrap">{formatBRL(serviceOrderItemLineTotal(it))}</td>
                        <td className="py-1">
                          <button type="button" onClick={() => removeItem(idx)} className="text-rose-600 cursor-pointer" aria-label="Remover item">
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t border-slate-200">
                      <td colSpan={6} className="py-1 pr-1 text-right font-semibold text-slate-700">Total da O.S.</td>
                      <td className="py-1 pr-1 text-right font-semibold text-[#1e3a6e]" data-testid="os-editor-items-total">{formatBRL(itemsTotal)}</td>
                      <td />
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </div>
          <div className="sm:col-span-2">
            <label className={LABEL}>Defeito relatado / Descrição / Observações</label>
            <textarea rows={2} className={INPUT} value={values.description || ''} onChange={(e) => set({ description: e.target.value })} />
          </div>
          <div className="sm:col-span-2">
            <label className={LABEL}>Laudo técnico / Diagnóstico</label>
            <textarea rows={2} className={INPUT} value={values.technicalReport || ''} onChange={(e) => set({ technicalReport: e.target.value })} />
          </div>
        </div>

        {!isNew && (
          <div className="pt-2 border-t border-slate-100" data-testid="os-status-history">
            <div className="font-semibold text-slate-700 mb-1">Histórico de situação</div>
            {history.length === 0 ? (
              <div className="text-[11px] text-slate-500">Nenhuma troca de situação registrada.</div>
            ) : (
              <ul className="space-y-0.5 max-h-32 overflow-y-auto">
                {history.map((h) => (
                  <li key={h.id} className="text-[11px] text-slate-700">
                    <span className="font-semibold text-[#1e3a6e]">{h.from ? `${h.from} → ${h.to}` : h.to}</span>
                    {' • '}
                    {new Date(h.at).toLocaleString('pt-BR')}
                    {' • por '}
                    {h.by}
                    {h.note ? ` • ${h.note}` : ''}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {errorMsg && <div className="p-2 rounded bg-rose-50 border border-rose-200 text-rose-700 font-semibold">{errorMsg}</div>}
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="px-3 py-2 rounded border border-slate-300 bg-white text-slate-700 font-semibold cursor-pointer">
            Cancelar
          </button>
          <button
            type="submit"
            disabled={saving}
            data-testid="os-editor-save"
            className="px-4 py-2 rounded bg-[#1e3a6e] hover:bg-accent-hover text-white font-semibold cursor-pointer disabled:opacity-60"
          >
            {saving ? 'Salvando...' : 'Salvar O.S.'}
          </button>
        </div>
      </form>
    </ModalShell>
  );
}

/** Duplicar O.S.: copia tudo e pede so a data de emissao e o periodo da medicao. */
export function ServiceOrderDuplicateModal({
  source,
  onClose,
  onConfirm,
}: {
  source: ErpServiceOrder;
  onClose: () => void;
  onConfirm: (input: { entryDate: string; measurementPeriodStart: string; measurementPeriodEnd: string }) => Promise<string | null>;
}) {
  const suggested = suggestNextMeasurementPeriod(source, new Date(), recurrenceMonths(source.recurrence));
  const [entryDate, setEntryDate] = useState(todayBr());
  const [start, setStart] = useState(suggested.start);
  const [end, setEnd] = useState(suggested.end);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const input = { entryDate: entryDate.trim(), measurementPeriodStart: start.trim(), measurementPeriodEnd: end.trim() };
    const invalid = validateDuplicateServiceOrderInput(input);
    if (invalid) {
      setErrorMsg(invalid);
      return;
    }
    setErrorMsg(null);
    setSaving(true);
    try {
      const err = await onConfirm(input);
      if (err) setErrorMsg(err);
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalShell title={`Duplicar O.S. #${source.code}`} icon={<Copy className="w-4 h-4 text-slate-200" />} onClose={onClose} testId="os-duplicate-modal">
      <form onSubmit={submit} className="p-6 space-y-3 text-xs">
        <div className="p-3 rounded bg-slate-50 border border-slate-200 space-y-0.5">
          <div className="font-semibold text-slate-900">{source.companyName}</div>
          <div className="text-slate-600">{source.equipmentName || source.description || '—'}</div>
          <div className="text-slate-600">
            Valor {formatBRL(Number(source.totalAmount) || 0)}
            {source.measurementPeriodStart ? ` • Medição anterior ${source.measurementPeriodStart} a ${source.measurementPeriodEnd || '—'}` : ''}
          </div>
          <div className="text-[10.5px] text-slate-500 pt-1">
            A nova O.S. copia cliente, itens, serviços, valores e observações; recebe número novo, situação Em aberto e não leva o histórico.
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className={LABEL}>Data de emissão *</label>
            <input className={INPUT} placeholder="DD/MM/AAAA" value={entryDate} onChange={(e) => setEntryDate(e.target.value)} data-testid="os-dup-entry-date" />
          </div>
          <div>
            <label className={LABEL}>Medição: início</label>
            <input className={INPUT} placeholder="DD/MM/AAAA" value={start} onChange={(e) => setStart(e.target.value)} data-testid="os-dup-period-start" />
          </div>
          <div>
            <label className={LABEL}>Medição: fim</label>
            <input className={INPUT} placeholder="DD/MM/AAAA" value={end} onChange={(e) => setEnd(e.target.value)} data-testid="os-dup-period-end" />
          </div>
        </div>
        {errorMsg && <div className="p-2 rounded bg-rose-50 border border-rose-200 text-rose-700 font-semibold">{errorMsg}</div>}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className="px-3 py-2 rounded border border-slate-300 bg-white text-slate-700 font-semibold cursor-pointer">
            Cancelar
          </button>
          <button
            type="submit"
            disabled={saving}
            data-testid="os-dup-confirm"
            className="px-4 py-2 rounded bg-[#1e3a6e] hover:bg-accent-hover text-white font-semibold cursor-pointer disabled:opacity-60"
          >
            {saving ? 'Duplicando...' : 'Duplicar O.S.'}
          </button>
        </div>
      </form>
    </ModalShell>
  );
}

'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Paperclip, Pencil, Trash2 } from 'lucide-react';
import type {
  Company,
  ErpCatalogItem,
  ErpEmployeeRecord,
  ErpSaleOrder,
  ErpSaleOrderAttachment,
  ErpSaleOrderItem,
  ErpSupplierRecord,
} from '../../db/types';
import { CompanyComboboxPicker } from './CompanyComboboxPicker';
import { CatalogItemPicker, CATALOG_GRID_INPUT } from './CatalogItemPicker';
import { formatBRL } from './ui-helpers';
import { useContractAuxiliaryOptions } from '../lib/use-contract-aux-options';
import {
  catalogPriceTables,
  formatPtBrDecimal,
  lineNetAmount,
  parsePtBrDecimal,
  PRICE_TABLE_VAREJO,
} from '../lib/proposal-item-grid';
import { isServiceCatalogItem } from '../lib/catalog-search';
import {
  proposalPaymentMethodOptions,
} from '../lib/proposal-payment-method';

const INPUT =
  'w-full h-9 px-2.5 rounded border border-slate-300 bg-white text-xs text-slate-800 focus:outline-none focus:border-[#1e3a6e] disabled:bg-slate-100 disabled:text-slate-500';
const LABEL = 'block text-[11px] font-semibold text-slate-600 mb-1';
const SALE_STATUS_OPTIONS = ['Concretizada', 'Em aberto', 'Devolvida / Estornada', 'Cancelada'];

export function isSaleConcretizada(status: string | undefined): boolean {
  return /concretizada/i.test(String(status || '').trim());
}

export function saleEditBreadcrumb(saleType?: ErpSaleOrder['saleType']): string {
  if (saleType === 'SERVICO') return 'Vendas de serviços';
  if (saleType === 'DEVOLUCAO') return 'Devoluções';
  if (saleType === 'BALCAO') return 'Balcão (PDV)';
  return 'Vendas de produtos';
}

function emptyLine(kind: 'PRODUCT' | 'SERVICE'): ErpSaleOrderItem {
  return {
    catalogItemId: null,
    code: '',
    description: '',
    quantity: 1,
    unitValue: 0,
    discountPercent: 0,
    discountAmount: 0,
    priceTableId: PRICE_TABLE_VAREJO,
    priceTableName: 'Varejo',
    itemType: kind,
  };
}

function withLineDefaults(it: ErpSaleOrderItem, kind: 'PRODUCT' | 'SERVICE'): ErpSaleOrderItem {
  return {
    ...it,
    quantity: Number(it.quantity) > 0 ? Number(it.quantity) : 1,
    unitValue: Number(it.unitValue) || 0,
    discountPercent: Number(it.discountPercent) || 0,
    discountAmount: Number(it.discountAmount) || 0,
    priceTableId: it.priceTableId || PRICE_TABLE_VAREJO,
    priceTableName: it.priceTableName || 'Varejo',
    itemType: it.itemType || kind,
  };
}

function lineSubtotal(it: ErpSaleOrderItem): number {
  return lineNetAmount({
    quantity: it.quantity,
    unitPrice: it.unitValue,
    discountPercent: it.discountPercent,
    discountAmount: it.discountType === 'BRL' ? it.discountAmount : 0,
  });
}

function itemsTotal(list: ErpSaleOrderItem[]): number {
  return Math.round(list.reduce((sum, it) => sum + lineSubtotal(it), 0) * 100) / 100;
}

function saleTotals(draft: ErpSaleOrder): { products: number; services: number; discount: number; total: number } {
  const products = itemsTotal(draft.items || []);
  const services = itemsTotal(draft.serviceItems || []);
  const freight = Number(draft.freightValue) || 0;
  const base = products + services + freight;
  let discount = Number(draft.discountAmount) || 0;
  if ((draft.discountType || 'BRL') === 'PERCENT') {
    discount = Math.round(base * (Number(draft.discountPercent) || 0) / 100 * 100) / 100;
  }
  const total = Math.max(0, Math.round((base - discount) * 100) / 100);
  return { products, services, discount, total };
}

function summaryFrom(draft: ErpSaleOrder): string {
  return [...(draft.items || []), ...(draft.serviceItems || [])]
    .filter((it) => String(it.description || '').trim())
    .map((it) => `${it.quantity}x ${it.description}`)
    .join(', ');
}

export function resolveSaleLineItems(sale: ErpSaleOrder): { products: ErpSaleOrderItem[]; services: ErpSaleOrderItem[] } {
  const rawItems = Array.isArray(sale.items) ? sale.items : [];
  const rawServices = Array.isArray(sale.serviceItems) ? sale.serviceItems : [];
  if (rawServices.length > 0 || rawItems.some((it) => it.itemType === 'SERVICE' || it.itemType === 'PRODUCT')) {
    const products = rawItems.filter((it) => it.itemType !== 'SERVICE').map((it) => withLineDefaults(it, 'PRODUCT'));
    const fromItems = rawItems.filter((it) => it.itemType === 'SERVICE').map((it) => withLineDefaults(it, 'SERVICE'));
    const services = (rawServices.length ? rawServices : fromItems).map((it) => withLineDefaults(it, 'SERVICE'));
    return { products, services };
  }
  if (sale.saleType === 'SERVICO') {
    return { products: [], services: rawItems.map((it) => withLineDefaults(it, 'SERVICE')) };
  }
  return { products: rawItems.map((it) => withLineDefaults(it, 'PRODUCT')), services: [] };
}

type SaleEditFormProps = {
  sale: ErpSaleOrder;
  companies: Company[];
  employees: ErpEmployeeRecord[];
  suppliers: ErpSupplierRecord[];
  catalog: ErpCatalogItem[];
  channelOptions?: string[];
  /** Visualização do pedido: mesmos blocos da edição, só leitura, sem salvar. */
  readOnly?: boolean;
  onCancel: () => void;
  onSaved: (saved: ErpSaleOrder) => void;
  onShowToast: (msg: string) => void;
};

export default function SaleEditForm({
  sale,
  companies,
  employees,
  suppliers,
  catalog,
  channelOptions = [],
  readOnly = false,
  onCancel,
  onSaved,
  onShowToast,
}: SaleEditFormProps) {
  const { aux: auxOptions } = useContractAuxiliaryOptions();
  const [draft, setDraft] = useState<ErpSaleOrder>(() => initializeDraft(sale));
  const [codeEditable, setCodeEditable] = useState(false);
  const [saving, setSaving] = useState(false);
  const attachRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setDraft(initializeDraft(sale));
    setCodeEditable(false);
  }, [sale.id]);

  const concretizada = isSaleConcretizada(draft.status);
  const locked = concretizada || readOnly;
  const totals = saleTotals(draft);
  const statusOptions = SALE_STATUS_OPTIONS.includes(draft.status)
    ? SALE_STATUS_OPTIONS
    : [draft.status, ...SALE_STATUS_OPTIONS];
  const channels = useMemo(() => {
    const list = [...channelOptions, draft.salesChannel || ''].map((v) => String(v).trim()).filter(Boolean);
    return Array.from(new Set(list));
  }, [channelOptions, draft.salesChannel]);
  const carriers = useMemo(
    () => suppliers.filter((s) => s.supplierType === 'TRANSPORTADORA' && s.active !== false),
    [suppliers]
  );
  const productCatalog = useMemo(() => catalog.filter((i) => !isServiceCatalogItem(i)), [catalog]);
  const serviceCatalog = useMemo(() => catalog.filter((i) => isServiceCatalogItem(i)), [catalog]);
  const paymentOptions = proposalPaymentMethodOptions({ currentValue: draft.paymentMethod });

  const patch = (partial: Partial<ErpSaleOrder>) => setDraft((prev) => ({ ...prev, ...partial }));

  const updateProduct = (index: number, partial: Partial<ErpSaleOrderItem>) => {
    const items = [...(draft.items || [])];
    items[index] = { ...items[index], ...partial };
    patch({ items });
  };
  const updateService = (index: number, partial: Partial<ErpSaleOrderItem>) => {
    const serviceItems = [...(draft.serviceItems || [])];
    serviceItems[index] = { ...serviceItems[index], ...partial };
    patch({ serviceItems });
  };

  const applyCatalogItem = (
    kind: 'PRODUCT' | 'SERVICE',
    index: number | 'new',
    item: ErpCatalogItem | null,
    freeText: string
  ) => {
    const tables = catalogPriceTables(item, false);
    const table = tables.find((t) => t.id === PRICE_TABLE_VAREJO) || tables[0];
    const next: ErpSaleOrderItem = withLineDefaults(
      {
        catalogItemId: item?.id || item?.gestaoClickCode || null,
        code: String(item?.gestaoClickCode || ''),
        description: item ? String(item.name || item.gestaoClickCode || '').trim() : String(freeText || '').trim(),
        ncm: item?.ncmOrLc116 || undefined,
        unit: item?.unitOfMeasure || 'UN',
        quantity: 1,
        unitValue: table?.price || 0,
        priceTableId: table?.id || PRICE_TABLE_VAREJO,
        priceTableName: table?.name || 'Varejo',
        itemType: kind,
      },
      kind
    );
    if (kind === 'PRODUCT') {
      if (index === 'new') patch({ items: [...(draft.items || []), next] });
      else updateProduct(index, next);
    } else if (index === 'new') patch({ serviceItems: [...(draft.serviceItems || []), next] });
    else updateService(index, next);
  };

  const handleSave = async () => {
    if (!String(draft.companyName || '').trim() || !String(draft.status || '').trim() || !String(draft.date || '').trim() || !String(draft.salesChannel || '').trim()) {
      onShowToast('Preencha os campos obrigatórios.');
      return;
    }
    const products = (draft.items || []).filter((it) => String(it.description || '').trim());
    const services = (draft.serviceItems || []).filter((it) => String(it.description || '').trim());
    if (products.some((it) => !(Number(it.quantity) > 0) || !String(it.priceTableName || it.priceTableId || '').trim()) ) {
      onShowToast('Preencha os campos obrigatórios.');
      return;
    }
    const computed = saleTotals({ ...draft, items: products, serviceItems: services });
    const payload: ErpSaleOrder = {
      ...draft,
      items: products,
      serviceItems: services,
      productsSubtotal: computed.products,
      servicesSubtotal: computed.services,
      totalAmount: computed.total,
      itemsSummary: summaryFrom({ ...draft, items: products, serviceItems: services }),
      saleType: products.length > 0 || services.length === 0 ? draft.saleType || 'PRODUTO' : 'SERVICO',
    };
    setSaving(true);
    try {
      const res = await fetch('/api/erp/records/salesOrders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        onShowToast((json && json.error) || 'Não foi possível atualizar a venda.');
        return;
      }
      const saved = (json?.data || payload) as ErpSaleOrder;
      onShowToast(`Venda #${saved.code} atualizada.`);
      onSaved(saved);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4" data-testid={readOnly ? 'sale-view-form' : 'sale-edit-form'}>
      <div>
        <div className="text-[11px] text-slate-500">Início &gt; {saleEditBreadcrumb(draft.saleType)} &gt; {readOnly ? 'Visualizar' : 'Editar'}</div>
        <h2 className="text-base font-semibold text-slate-900 mt-1">{readOnly ? 'Visualizar venda' : 'Editar venda'}</h2>
      </div>

      {concretizada && !readOnly && (
        <div
          className="rounded-md border border-amber-200 bg-amber-50 text-amber-900 text-xs px-3 py-2"
          data-testid="sale-edit-concretizada-banner"
        >
          Algumas informações não poderão ser alteradas, pois esta venda encontra-se com a situação Concretizada.
        </div>
      )}

      <fieldset disabled={readOnly} className="m-0 min-w-0 space-y-4 border-0 p-0" data-testid="sale-form-fields">
      <SectionCard title="Informe os dados da venda" subtitle="Número, cliente, vendedor, situação e datas.">
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
          <div>
            <label className={LABEL}>Número</label>
            <div className="flex items-center gap-1">
              <input
                className={INPUT}
                value={draft.code}
                readOnly={!codeEditable || locked}
                onChange={(e) => patch({ code: e.target.value })}
              />
              <button
                type="button"
                title="Editar número"
                disabled={locked}
                onClick={() => setCodeEditable(true)}
                className="h-9 w-9 inline-flex items-center justify-center rounded border border-slate-300 bg-white text-slate-600 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
              >
                <Pencil className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
          <div>
            <label className={LABEL}>Cliente*</label>
            <div className="flex items-center gap-1">
              <div className="flex-1 min-w-0">
                <CompanyComboboxPicker
                  companies={companies}
                  value={draft.companyName || ''}
                  disabled={locked}
                  testIdPrefix="sale-edit-client"
                  placeholder="Digite para buscar"
                  onSelect={(c) =>
                    patch({
                      companyId: c.id,
                      companyName: c.name,
                      companyCnpj: c.cnpj || draft.companyCnpj,
                    })
                  }
                />
              </div>
              <IconClear disabled={locked} onClick={() => patch({ companyId: undefined, companyName: '', companyCnpj: undefined })} />
            </div>
          </div>
          <div>
            <label className={LABEL}>Situação*</label>
            <select
              className={INPUT}
              value={draft.status}
              disabled={locked}
              onChange={(e) => patch({ status: e.target.value })}
            >
              {statusOptions.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </div>
          <div>
            <label className={LABEL}>Vendedor</label>
            <div className="flex items-center gap-1">
              <input
                className={INPUT}
                list="sale-edit-sellers"
                value={draft.sellerName || ''}
                disabled={locked}
                onChange={(e) => patch({ sellerName: e.target.value })}
              />
              <datalist id="sale-edit-sellers">
                {employees.map((e) => (
                  <option key={e.id} value={e.name} />
                ))}
              </datalist>
              <IconClear disabled={locked} onClick={() => patch({ sellerName: '' })} />
            </div>
          </div>
          <div>
            <label className={LABEL}>Data*</label>
            <input className={INPUT} value={draft.date || ''} disabled={locked} onChange={(e) => patch({ date: e.target.value })} />
          </div>
          <div>
            <label className={LABEL}>Prazo de entrega</label>
            <input
              className={INPUT}
              value={draft.deliveryForecast || ''}
              disabled={locked}
              onChange={(e) => patch({ deliveryForecast: e.target.value })}
            />
          </div>
          <div>
            <label className={LABEL}>Canal de venda*</label>
            <input
              className={INPUT}
              list="sale-edit-channels"
              value={draft.salesChannel || ''}
              disabled={locked}
              onChange={(e) => patch({ salesChannel: e.target.value })}
            />
            <datalist id="sale-edit-channels">
              {channels.map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
          </div>
          <div>
            <label className={LABEL}>Centro de custo</label>
            <div className="flex items-center gap-1">
              <input
                className={INPUT}
                list="sale-edit-cost-centers"
                value={draft.costCenter || ''}
                disabled={locked}
                onChange={(e) => patch({ costCenter: e.target.value })}
              />
              <datalist id="sale-edit-cost-centers">
                {auxOptions.costCenters.map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
              <IconClear disabled={locked} onClick={() => patch({ costCenter: '' })} />
            </div>
          </div>
        </div>
      </SectionCard>

      <SectionCard title="Adicione os produtos da venda" subtitle="Produto, quantidade, valor e desconto por linha.">
        <SaleItemsTable
          kind="PRODUCT"
          items={draft.items || []}
          catalog={productCatalog}
          locked={locked}
          testIdPrefix="sale-edit-products"
          onChange={updateProduct}
          onRemove={(i) => patch({ items: (draft.items || []).filter((_, idx) => idx !== i) })}
          onAddFromCatalog={(item, text) => applyCatalogItem('PRODUCT', 'new', item, text)}
          emptyText="Nenhum produto nesta venda"
          addLabel="+ Adicionar produto"
        />
        <div className="text-right text-xs font-semibold text-slate-800">Total de produtos {formatBRL(totals.products)}</div>
      </SectionCard>

      <SectionCard title="Adicione os serviços da venda" subtitle="Serviço, quantidade, valor e desconto por linha.">
        <SaleItemsTable
          kind="SERVICE"
          items={draft.serviceItems || []}
          catalog={serviceCatalog}
          locked={locked}
          testIdPrefix="sale-edit-services"
          onChange={updateService}
          onRemove={(i) => patch({ serviceItems: (draft.serviceItems || []).filter((_, idx) => idx !== i) })}
          onAddFromCatalog={(item, text) => applyCatalogItem('SERVICE', 'new', item, text)}
          emptyText="Nenhum serviço nesta venda"
          addLabel="+ Adicionar serviço"
        />
      </SectionCard>

      <SectionCard title="Informe o transporte da venda" subtitle="Valor do frete e a transportadora que faz a entrega.">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label className={LABEL}>Transportadora</label>
            <input
              className={INPUT}
              list="sale-edit-carriers"
              placeholder="Digite para buscar"
              value={draft.shippingCarrier || ''}
              disabled={locked}
              onChange={(e) => patch({ shippingCarrier: e.target.value })}
            />
            <datalist id="sale-edit-carriers">
              {carriers.map((c) => (
                <option key={c.id} value={c.name} />
              ))}
            </datalist>
          </div>
          <div>
            <label className={LABEL}>Valor do frete</label>
            <MoneyInput
              value={Number(draft.freightValue) || 0}
              disabled={locked}
              onChange={(n) => patch({ freightValue: n })}
            />
          </div>
        </div>
      </SectionCard>

      <label className="flex items-start gap-2 text-xs text-slate-700 cursor-pointer">
        <input
          type="checkbox"
          className="mt-0.5 accent-[#1e3a6e]"
          checked={Boolean(draft.showDeliveryAddress)}
          disabled={locked}
          onChange={(e) => patch({ showDeliveryAddress: e.target.checked })}
        />
        <span>
          <span className="font-semibold text-slate-800">Informar endereço de entrega</span>
          <span className="block text-slate-500">Mostre o endereço de entrega no pedido.</span>
        </span>
      </label>
      {draft.showDeliveryAddress && (
        <div className="bg-white rounded-md border border-slate-200 p-4">
          <label className={LABEL}>Endereço de entrega</label>
          <input
            className={INPUT}
            value={draft.deliveryAddress?.street || ''}
            disabled={locked}
            onChange={(e) => patch({ deliveryAddress: { ...(draft.deliveryAddress || {}), street: e.target.value } })}
          />
        </div>
      )}

      <SectionCard title="Confira o total da venda" subtitle="Soma dos itens e o desconto sobre o total.">
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
          <div>
            <label className={LABEL}>Produtos</label>
            <div className={`${INPUT} flex items-center bg-slate-50`}>{formatBRL(totals.products)}</div>
          </div>
          <div>
            <label className={LABEL}>Serviços</label>
            <div className={`${INPUT} flex items-center bg-slate-50`}>{formatBRL(totals.services)}</div>
          </div>
          <div>
            <label className={LABEL}>Desconto</label>
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={locked}
                onClick={() => patch({ discountType: (draft.discountType || 'BRL') === 'PERCENT' ? 'BRL' : 'PERCENT' })}
                className="h-9 px-2 rounded border border-slate-300 bg-white text-[11px] font-semibold text-slate-700 cursor-pointer disabled:opacity-50"
              >
                {(draft.discountType || 'BRL') === 'PERCENT' ? '%' : 'R$'}
              </button>
              {(draft.discountType || 'BRL') === 'PERCENT' ? (
                <input
                  className={INPUT}
                  value={formatPtBrDecimal(Number(draft.discountPercent) || 0)}
                  disabled={locked}
                  onChange={(e) => patch({ discountPercent: parsePtBrDecimal(e.target.value) })}
                />
              ) : (
                <MoneyInput
                  value={Number(draft.discountAmount) || 0}
                  disabled={locked}
                  onChange={(n) => patch({ discountAmount: n })}
                />
              )}
            </div>
          </div>
          <div>
            <label className={LABEL}>Valor total*</label>
            <div className={`${INPUT} flex items-center font-semibold text-slate-900 bg-slate-50`}>{formatBRL(totals.total)}</div>
          </div>
        </div>
      </SectionCard>

      <SectionCard title="Defina o pagamento da venda" subtitle="Condição de pagamento, forma e parcelas.">
        <label className="flex items-start gap-2 text-xs text-slate-700 cursor-pointer mb-3">
          <input
            type="checkbox"
            className="mt-0.5 accent-[#1e3a6e]"
            checked={Boolean(draft.generatePaymentConditions)}
            disabled={locked}
            onChange={(e) => patch({ generatePaymentConditions: e.target.checked })}
          />
          <span>
            <span className="font-semibold text-slate-800">Gerar condições de pagamento</span>
            <span className="block text-slate-500">Desmarque para salvar sem parcelas.</span>
          </span>
        </label>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label className={LABEL}>Forma de pagamento</label>
            <select
              className={INPUT}
              value={draft.paymentMethod || ''}
              disabled={locked}
              onChange={(e) => patch({ paymentMethod: e.target.value, paymentCondition: e.target.value })}
            >
              <option value="">Selecione</option>
              {paymentOptions.map((o) => (
                <option key={o.value} value={o.value} disabled={o.disabled}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
        </div>
        {draft.generatePaymentConditions && (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-500 uppercase text-[10px] border-b">
                <tr>
                  <th className="py-2 px-2">Parcela</th>
                  <th className="py-2 px-2">Vencimento</th>
                  <th className="py-2 px-2">Forma</th>
                  <th className="py-2 px-2 text-right">Valor</th>
                </tr>
              </thead>
              <tbody>
                {(draft.installments || []).map((inst, i) => (
                  <tr key={i} className="border-b border-slate-100">
                    <td className="py-1.5 px-2">{inst.number}</td>
                    <td className="py-1.5 px-2">
                      <input
                        className={INPUT}
                        value={inst.dueDate || ''}
                        disabled={locked}
                        onChange={(e) => {
                          const installments = [...(draft.installments || [])];
                          installments[i] = { ...inst, dueDate: e.target.value };
                          patch({ installments });
                        }}
                      />
                    </td>
                    <td className="py-1.5 px-2">
                      <select
                        className={INPUT}
                        value={inst.paymentMethod || draft.paymentMethod || ''}
                        disabled={locked}
                        onChange={(e) => {
                          const installments = [...(draft.installments || [])];
                          installments[i] = { ...inst, paymentMethod: e.target.value };
                          patch({ installments });
                        }}
                      >
                        {paymentOptions.map((o) => (
                          <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>
                        ))}
                      </select>
                    </td>
                    <td className="py-1.5 px-2 text-right font-semibold">{formatBRL(inst.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {(draft.installments || []).length === 0 && (
              <p className="text-[11px] text-slate-500 mt-2">Nenhuma parcela gerada ainda.</p>
            )}
          </div>
        )}
      </SectionCard>

      <SectionCard title="Insira as informações de observação e anexos" subtitle="Observações e arquivos da venda.">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label className={LABEL}>Observação</label>
            <textarea
              rows={4}
              className="w-full px-2.5 py-2 rounded border border-slate-300 text-xs"
              value={draft.notes || ''}
              onChange={(e) => patch({ notes: e.target.value })}
            />
          </div>
          <div>
            <label className={LABEL}>Observação interna</label>
            <textarea
              rows={4}
              className="w-full px-2.5 py-2 rounded border border-slate-300 text-xs"
              value={draft.internalNotes || ''}
              placeholder="Uso interno, não sai na impressão"
              onChange={(e) => patch({ internalNotes: e.target.value })}
            />
          </div>
        </div>
        <div className="mt-3 space-y-1.5">
          <input
            ref={attachRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              const files = Array.from(e.target.files || []);
              if (!files.length) return;
              const attachments: ErpSaleOrderAttachment[] = [
                ...(draft.attachments || []),
                ...files.map((f) => ({
                  id: `att-${Date.now()}-${f.name}`,
                  fileName: f.name,
                  fileType: f.type || 'arquivo',
                  addedAt: new Date().toISOString(),
                })),
              ];
              patch({ attachments });
              e.target.value = '';
            }}
          />
          {readOnly ? null : <button
            type="button"
            onClick={() => attachRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
          >
            <Paperclip className="w-3.5 h-3.5" />
            Adicionar anexo
          </button>}
          {(draft.attachments || []).map((a) => (
            <div key={a.id} className="flex items-center justify-between text-[11px] border border-slate-200 rounded px-2 py-1">
              <span>{a.fileName}</span>
              {readOnly ? null : <button
                type="button"
                onClick={() => patch({ attachments: (draft.attachments || []).filter((x) => x.id !== a.id) })}
                className="text-rose-600 font-semibold cursor-pointer"
              >
                Remover
              </button>}
            </div>
          ))}
        </div>
      </SectionCard>

      </fieldset>

      <div className="bg-white rounded-md border border-slate-200 p-4 flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onCancel}
          className="px-4 py-2 rounded border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
        >
          {readOnly ? 'Voltar' : 'Cancelar'}
        </button>
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-xs font-semibold text-slate-800">Valor total {formatBRL(totals.total)}</span>
          {readOnly ? null : (
          <button
            type="button"
            data-testid="sale-edit-atualizar"
            disabled={saving}
            onClick={() => void handleSave()}
            className="px-5 py-2 rounded bg-[#1e3a6e] hover:bg-[#18305c] text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
          >
            {saving ? 'Atualizando...' : 'Atualizar'}
          </button>
          )}
        </div>
      </div>
    </div>
  );
}

function initializeDraft(sale: ErpSaleOrder): ErpSaleOrder {
  const { products, services } = resolveSaleLineItems(sale);
  return {
    ...sale,
    items: products,
    serviceItems: services,
    discountType: sale.discountType || (Number(sale.discountPercent) > 0 ? 'PERCENT' : 'BRL'),
    generatePaymentConditions: sale.generatePaymentConditions ?? (Array.isArray(sale.installments) && sale.installments.length > 0),
    freightValue: Number(sale.freightValue) || 0,
  };
}

function SectionCard({ title, subtitle, children }: { title: string; subtitle: string; children: React.ReactNode }) {
  return (
    <div className="bg-white rounded-md border border-slate-200 p-4 space-y-3">
      <div>
        <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
        <p className="text-xs text-slate-500">{subtitle}</p>
      </div>
      {children}
    </div>
  );
}

function IconClear({ disabled, onClick }: { disabled?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      title="Limpar"
      disabled={disabled}
      onClick={onClick}
      className="h-9 w-9 inline-flex items-center justify-center rounded border border-slate-300 bg-white text-slate-500 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
    >
      <Trash2 className="w-3.5 h-3.5" />
    </button>
  );
}

function MoneyInput({ value, onChange, disabled }: { value: number; onChange: (n: number) => void; disabled?: boolean }) {
  const [raw, setRaw] = useState(formatPtBrDecimal(value));
  useEffect(() => {
    setRaw(formatPtBrDecimal(value));
  }, [value]);
  return (
    <div className="relative">
      <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[11px] text-slate-500">R$</span>
      <input
        className={`${INPUT} pl-8`}
        value={raw}
        disabled={disabled}
        onChange={(e) => setRaw(e.target.value)}
        onBlur={() => onChange(parsePtBrDecimal(raw))}
      />
    </div>
  );
}

function SaleItemsTable({
  kind,
  items,
  catalog,
  locked,
  testIdPrefix,
  onChange,
  onRemove,
  onAddFromCatalog,
  emptyText,
  addLabel,
}: {
  kind: 'PRODUCT' | 'SERVICE';
  items: ErpSaleOrderItem[];
  catalog: ErpCatalogItem[];
  locked: boolean;
  testIdPrefix: string;
  onChange: (index: number, partial: Partial<ErpSaleOrderItem>) => void;
  onRemove: (index: number) => void;
  onAddFromCatalog: (item: ErpCatalogItem | null, freeText: string) => void;
  emptyText: string;
  addLabel: string;
}) {
  const nameLabel = kind === 'PRODUCT' ? 'Produto*' : 'Serviço*';
  return (
    <div className="space-y-3">
      {items.length === 0 ? (
        <p className="text-xs text-slate-500">{emptyText}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[860px] text-left text-xs">
            <thead className="bg-slate-50 text-slate-500 uppercase text-[10px] border-b border-slate-200">
              <tr>
                <th className="py-2 px-2">{nameLabel}</th>
                <th className="py-2 px-2">Detalhes</th>
                <th className="py-2 px-2 w-24">Quant.*</th>
                <th className="py-2 px-2 w-36">Tipo*</th>
                <th className="py-2 px-2 w-32">Valor*</th>
                <th className="py-2 px-2 w-28">Desconto</th>
                <th className="py-2 px-2 w-28 text-right">Subtotal</th>
                <th className="py-2 px-2 w-20 text-right">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((it, index) => {
                const found = catalog.find((c) => c.id === it.catalogItemId || c.gestaoClickCode === it.code || c.gestaoClickCode === it.catalogItemId || c.gestaoClickId === it.catalogItemId) || null;
                const tables = catalogPriceTables(found, false);
                const typeOptions = tables.length ? tables : [{ id: it.priceTableId || PRICE_TABLE_VAREJO, name: it.priceTableName || 'Varejo', price: it.unitValue }];
                return (
                  <tr key={`${it.catalogItemId || it.code || 'row'}-${index}`}>
                    <td className="py-1.5 px-2 min-w-[200px]">
                      <CatalogItemPicker
                        catalog={catalog}
                        value={it.description}
                        disabled={locked}
                        testIdPrefix={`${testIdPrefix}-${index}`}
                        catalogKind={kind}
                        inputClassName={CATALOG_GRID_INPUT}
                        priceFor={(item) => catalogPriceTables(item, false)[0]?.price || 0}
                        onSelectItem={(item) => onChange(index, {
                          catalogItemId: item.id || item.gestaoClickCode || null,
                          code: String(item.gestaoClickCode || ''),
                          description: String(item.name || item.gestaoClickCode || '').trim(),
                          ncm: item.ncmOrLc116 || undefined,
                          unit: item.unitOfMeasure || 'UN',
                          unitValue: catalogPriceTables(item, false)[0]?.price || it.unitValue,
                          priceTableId: catalogPriceTables(item, false)[0]?.id,
                          priceTableName: catalogPriceTables(item, false)[0]?.name,
                        })}
                        onAdd={(item, text) => {
                          if (item) onChange(index, {
                            catalogItemId: item.id || item.gestaoClickCode || null,
                            code: String(item.gestaoClickCode || ''),
                            description: String(item.name || item.gestaoClickCode || '').trim(),
                            ncm: item.ncmOrLc116 || undefined,
                            unit: item.unitOfMeasure || 'UN',
                            unitValue: catalogPriceTables(item, false)[0]?.price || it.unitValue,
                            priceTableId: catalogPriceTables(item, false)[0]?.id,
                            priceTableName: catalogPriceTables(item, false)[0]?.name,
                          });
                          else if (text) onChange(index, { description: text });
                        }}
                      />
                    </td>
                    <td className="py-1.5 px-2">
                      <input
                        className={CATALOG_GRID_INPUT}
                        value={it.details || ''}
                        disabled={locked}
                        onChange={(e) => onChange(index, { details: e.target.value })}
                      />
                    </td>
                    <td className="py-1.5 px-2">
                      <input
                        className={CATALOG_GRID_INPUT}
                        value={String(it.quantity ?? '')}
                        disabled={locked}
                        onChange={(e) => onChange(index, { quantity: parsePtBrDecimal(e.target.value) })}
                      />
                    </td>
                    <td className="py-1.5 px-2">
                      <select
                        className={CATALOG_GRID_INPUT}
                        value={it.priceTableId || typeOptions[0]?.id || PRICE_TABLE_VAREJO}
                        disabled={locked}
                        onChange={(e) => {
                          const table = typeOptions.find((t) => t.id === e.target.value);
                          onChange(index, {
                            priceTableId: e.target.value,
                            priceTableName: table?.name || e.target.value,
                            unitValue: table ? table.price : it.unitValue,
                          });
                        }}
                      >
                        {typeOptions.map((t) => (
                          <option key={t.id} value={t.id}>{t.name}</option>
                        ))}
                      </select>
                    </td>
                    <td className="py-1.5 px-2">
                      <input
                        className={CATALOG_GRID_INPUT}
                        value={formatPtBrDecimal(it.unitValue)}
                        disabled={locked}
                        onBlur={(e) => onChange(index, { unitValue: parsePtBrDecimal(e.target.value) })}
                        onChange={(e) => onChange(index, { unitValue: parsePtBrDecimal(e.target.value) })}
                      />
                    </td>
                    <td className="py-1.5 px-2">
                      <div className="flex items-center gap-1">
                        <input
                          className={CATALOG_GRID_INPUT}
                          value={formatPtBrDecimal(it.discountPercent || 0)}
                          disabled={locked}
                          onChange={(e) => onChange(index, { discountPercent: parsePtBrDecimal(e.target.value), discountType: 'PERCENT' })}
                        />
                        <span className="text-[11px] text-slate-500">%</span>
                      </div>
                    </td>
                    <td className="py-1.5 px-2 text-right font-semibold whitespace-nowrap">{formatBRL(lineSubtotal(it))}</td>
                    <td className="py-1.5 px-2 text-right whitespace-nowrap">
                      <button
                        type="button"
                        disabled={locked}
                        title="Editar"
                        className="inline-flex p-1 text-slate-600 hover:text-slate-900 cursor-pointer disabled:opacity-50"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={locked}
                        title="Excluir"
                        onClick={() => onRemove(index)}
                        className="inline-flex p-1 text-rose-600 hover:text-rose-800 cursor-pointer disabled:opacity-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <div className={items.length === 0 ? '' : ''}>
        {locked ? null : (
          <div className="max-w-md">
            <CatalogItemPicker
              catalog={catalog}
              testIdPrefix={`${testIdPrefix}-add`}
              catalogKind={kind}
              placeholder={kind === 'PRODUCT' ? 'Buscar produto' : 'Buscar serviço'}
              priceFor={(item) => catalogPriceTables(item, false)[0]?.price || 0}
              onAdd={(item, text) => onAddFromCatalog(item, text)}
            />
            <button
              type="button"
              onClick={() => onAddFromCatalog(null, '')}
              className="mt-2 px-3 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
            >
              {addLabel}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

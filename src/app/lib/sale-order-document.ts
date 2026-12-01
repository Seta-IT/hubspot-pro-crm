// ============================================================================
// STI-hub - Documento do Pedido de Venda (aba nova, imprimir e PDF).
// Mesmo padrao da folha interna da proposta (cabecalho da empresa, faixa do numero,
// DADOS DO CLIENTE, itens, totais, pagamento e observacoes).
// So entra o que o pedido tem. A observacao interna (internalNotes), o canal de venda,
// o centro de custo e a comissao NUNCA entram no documento.
// Trava Fiscal: o emissor vem sempre do cadastro da empresa (Dados da Empresa); o CNPJ do
// cliente e o do proprio pedido e nunca se mistura com o do emissor.
// ============================================================================
import type { Company, ErpSaleOrder, ErpSaleOrderAddress, ErpSaleOrderItem } from '../../db/types';
import { resolveInternalIssuer, type InternalProposalIssuerInput } from './internal-proposal-sheet';
import { SETA_INTERNAL_BRAND_TITLE } from './internal-proposal-copy';
import { lineNetAmount } from './proposal-item-grid';
import { proposalPaymentMethodLabel } from './proposal-payment-method';

export const SALE_ORDER_DOCUMENT_PATH_PREFIX = '/interno/venda';
export const SALE_FIELD_BLANK = 'não informado';

export function saleOrderDocumentPath(saleId: string): string {
  return `${SALE_ORDER_DOCUMENT_PATH_PREFIX}/${encodeURIComponent(String(saleId || '').trim())}`;
}

export interface SaleOrderDocumentLine {
  index: number;
  code: string;
  name: string;
  detail: string;
  unit: string;
  qty: string;
  unitPrice: string;
  discount: string;
  subtotal: string;
}

export interface SaleOrderDocumentModel {
  brandTitle: string;
  issuer: { legalName: string; cnpj: string; street: string; city: string; phone: string };
  sellerName: string;
  code: string;
  dateLabel: string;
  statusLabel: string;
  /** Linhas do quadro de condicoes (so campos que o pedido tem). */
  summaryRows: Array<{ label: string; value: string }>;
  client: {
    name: string;
    legalName: string;
    cnpj: string;
    ie: string;
    address: string;
    cep: string;
    cityUf: string;
    phone: string;
    email: string;
  };
  deliveryAddress: string;
  products: SaleOrderDocumentLine[];
  services: SaleOrderDocumentLine[];
  totals: {
    products: string;
    services: string;
    freight: string;
    showFreight: boolean;
    discount: string;
    showDiscount: boolean;
    total: string;
  };
  paymentMethod: string;
  paymentCondition: string;
  paymentRows: Array<{ number: string; due: string; amount: string; method: string }>;
  notes: string[];
  fileName: string;
}

const clean = (v: unknown): string => String(v ?? '').replace(/\s+/g, ' ').trim();
const digits = (v: unknown): string => String(v ?? '').replace(/\D+/g, '');
const shown = (v: unknown): string => clean(v) || SALE_FIELD_BLANK;

export function formatSaleMoney(value: number): string {
  const n = Math.round((Number(value) || 0) * 100) / 100;
  const [int, dec] = Math.abs(n).toFixed(2).split('.');
  return `${n < 0 ? '-' : ''}R$ ${int.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${dec}`;
}

function formatQty(q: number): string {
  const n = Number(q) || 0;
  return Number.isInteger(n) ? String(n) : n.toFixed(3).replace(/0+$/, '').replace('.', ',');
}

function formatDateBr(value: unknown): string {
  const raw = clean(value);
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : raw;
}

function addressLine(a: ErpSaleOrderAddress | undefined): string {
  if (!a) return '';
  const street = [clean(a.street), clean(a.number)].filter(Boolean).join(', ');
  return [street, clean(a.complement), clean(a.district)].filter(Boolean).join(' - ');
}

function lineSubtotal(it: ErpSaleOrderItem): number {
  return lineNetAmount({
    quantity: it.quantity,
    unitPrice: it.unitValue,
    discountPercent: it.discountPercent,
    discountAmount: it.discountType === 'BRL' ? it.discountAmount : 0,
  });
}

/** Mesma separacao produtos x servicos da tela de edicao da venda. */
export function splitSaleLineItems(sale: ErpSaleOrder): { products: ErpSaleOrderItem[]; services: ErpSaleOrderItem[] } {
  const rawItems = Array.isArray(sale.items) ? sale.items : [];
  const rawServices = Array.isArray(sale.serviceItems) ? sale.serviceItems : [];
  if (rawServices.length > 0 || rawItems.some((it) => it.itemType === 'SERVICE' || it.itemType === 'PRODUCT')) {
    const products = rawItems.filter((it) => it.itemType !== 'SERVICE');
    const fromItems = rawItems.filter((it) => it.itemType === 'SERVICE');
    return { products, services: rawServices.length ? rawServices : fromItems };
  }
  if (sale.saleType === 'SERVICO') return { products: [], services: rawItems };
  return { products: rawItems, services: [] };
}

function toLines(list: ErpSaleOrderItem[]): SaleOrderDocumentLine[] {
  return list
    .filter((it) => clean(it.description))
    .map((it, i) => {
      const pct = Number(it.discountPercent) || 0;
      const amt = it.discountType === 'BRL' ? Number(it.discountAmount) || 0 : 0;
      const discount = pct > 0 ? `${String(pct).replace('.', ',')}%` : amt > 0 ? formatSaleMoney(amt) : '';
      return {
        index: i + 1,
        code: clean(it.code),
        name: clean(it.description),
        detail: clean(it.details),
        unit: clean(it.unit) || 'UN',
        qty: formatQty(it.quantity),
        unitPrice: formatSaleMoney(Number(it.unitValue) || 0),
        discount,
        subtotal: formatSaleMoney(lineSubtotal(it)),
      };
    });
}

export function saleOrderPdfFileName(code: string, customerName: string): string {
  const safeCode = String(code || '').replace(/^#/, '').trim().replace(/[^\w.-]+/g, '') || 'sem-numero';
  const client = String(customerName || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '');
  return `Pedido-${safeCode}-${client || 'Cliente'}.pdf`;
}

export function buildSaleOrderDocumentModel(input: {
  sale: ErpSaleOrder;
  company?: Pick<Company, 'cnpj' | 'city' | 'state'> | null;
  issuer?: InternalProposalIssuerInput | null;
}): SaleOrderDocumentModel {
  const sale = input.sale;
  const company = input.company || null;
  const issuerBase = resolveInternalIssuer(input.issuer);

  // Trava Fiscal: CNPJ do cliente = o do proprio pedido; so cai no cadastro quando o pedido nao tem.
  // Se coincidir com o do emissor (cadastro trocado), nao repete o do emissor como se fosse do cliente.
  let cnpj = clean(sale.companyCnpj) || clean(company?.cnpj);
  if (cnpj && digits(cnpj) === digits(issuerBase.cnpj)) cnpj = '';

  const { products, services } = splitSaleLineItems(sale);
  const productLines = toLines(products);
  const serviceLines = toLines(services);
  const productsTotal = Math.round(products.filter((it) => clean(it.description)).reduce((s, it) => s + lineSubtotal(it), 0) * 100) / 100;
  const servicesTotal = Math.round(services.filter((it) => clean(it.description)).reduce((s, it) => s + lineSubtotal(it), 0) * 100) / 100;
  const freight = Number(sale.freightValue) || 0;
  const base = productsTotal + servicesTotal + freight;
  let discount = Number(sale.discountAmount) || 0;
  if ((sale.discountType || 'BRL') === 'PERCENT') {
    discount = Math.round(((base * (Number(sale.discountPercent) || 0)) / 100) * 100) / 100;
  }
  let total = Math.max(0, Math.round((base - discount) * 100) / 100);
  // Venda antiga sem itens: mantem o valor total gravado no pedido.
  if (!productLines.length && !serviceLines.length && Number(sale.totalAmount) > 0) total = Number(sale.totalAmount);

  const addr = sale.address;
  const cityUf = [clean(addr?.city), clean(addr?.uf)].filter(Boolean).join('/')
    || [clean(company?.city), clean(company?.state)].filter(Boolean).join('/');
  const showDelivery = Boolean(sale.showDeliveryAddress);
  const deliveryAddress = showDelivery
    ? [addressLine(sale.deliveryAddress), [clean(sale.deliveryAddress?.city), clean(sale.deliveryAddress?.uf)].filter(Boolean).join('/'), clean(sale.deliveryAddress?.cep) ? `CEP ${clean(sale.deliveryAddress?.cep)}` : '']
        .filter(Boolean)
        .join(' - ')
    : '';

  const summaryRows: Array<{ label: string; value: string }> = [{ label: 'Situação', value: shown(sale.status) }];
  if (clean(sale.deliveryForecast)) summaryRows.push({ label: 'Prazo de entrega', value: clean(sale.deliveryForecast) });
  if (clean(sale.shippingCarrier)) summaryRows.push({ label: 'Transportadora', value: clean(sale.shippingCarrier) });
  if (deliveryAddress) summaryRows.push({ label: 'Endereço de entrega', value: deliveryAddress });

  const method = proposalPaymentMethodLabel(sale.paymentMethod);
  const paymentRows = (sale.installments || []).map((inst, i) => ({
    number: String(inst.number || i + 1),
    due: formatDateBr(inst.dueDate) || SALE_FIELD_BLANK,
    amount: formatSaleMoney(Number(inst.amount) || 0),
    method: proposalPaymentMethodLabel(inst.paymentMethod || sale.paymentMethod) || SALE_FIELD_BLANK,
  }));

  const notes = String(sale.notes || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const code = clean(sale.code).replace(/^#/, '');
  return {
    brandTitle: SETA_INTERNAL_BRAND_TITLE,
    issuer: {
      legalName: issuerBase.legalName,
      cnpj: issuerBase.cnpj,
      street: issuerBase.street,
      city: issuerBase.city,
      phone: issuerBase.phone,
    },
    sellerName: clean(sale.sellerName),
    code,
    dateLabel: formatDateBr(sale.date) || SALE_FIELD_BLANK,
    statusLabel: shown(sale.status),
    summaryRows,
    client: {
      name: shown(sale.companyName),
      legalName: shown(sale.companyLegalName || sale.companyName),
      cnpj: shown(cnpj),
      ie: shown(sale.ie),
      address: shown([addressLine(addr)].filter(Boolean).join('')),
      cep: shown(addr?.cep),
      cityUf: shown(cityUf),
      phone: shown(sale.phone),
      email: shown(sale.email),
    },
    deliveryAddress,
    products: productLines,
    services: serviceLines,
    totals: {
      products: formatSaleMoney(productsTotal),
      services: formatSaleMoney(servicesTotal),
      freight: formatSaleMoney(freight),
      showFreight: freight > 0,
      discount: formatSaleMoney(discount),
      showDiscount: discount > 0,
      total: formatSaleMoney(total),
    },
    paymentMethod: method || SALE_FIELD_BLANK,
    paymentCondition: clean(sale.paymentCondition),
    paymentRows,
    notes,
    fileName: saleOrderPdfFileName(code, clean(sale.companyName)),
  };
}

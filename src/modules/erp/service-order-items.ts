/**
 * Itens da OS (equipamentos locados, equipamentos, servicos e spare) com part number, quantidade e
 * valores; tipo de servico executado; e o mapeamento Orcamento (proposta) -> OS completo.
 * Funcoes puras, usadas no servidor e na tela.
 */
import type {
  Company,
  Contact,
  ErpCommercialProposal,
  ErpProposalItem,
  ErpRentalContract,
  ErpServiceOrder,
  ErpServiceOrderItem,
  ErpServiceOrderItemKind,
} from '../../db/types';
import {
  inferProposalItemType,
  resolveEffectiveProposalBudgetType,
  resolveProposalCommercialPresentation,
} from '../../app/lib/proposal-share';
import { formatProposalDisplayCode } from '../../app/lib/proposal-number';

export const SERVICE_ORDER_ITEM_KINDS: ErpServiceOrderItemKind[] = ['EQUIPAMENTO_LOCADO', 'EQUIPAMENTO', 'SERVICO', 'SPARE'];

export const SERVICE_ORDER_ITEM_KIND_LABEL: Record<ErpServiceOrderItemKind, string> = {
  EQUIPAMENTO_LOCADO: 'Equipamento locado',
  EQUIPAMENTO: 'Equipamento',
  SERVICO: 'Serviço',
  SPARE: 'Spare',
};

/** Tipos de servico sugeridos no editor (texto livre continua aceito). */
export const SERVICE_ORDER_SERVICE_TYPES = [
  'Locação de equipamentos',
  'Spare parts / Hard parts',
  'Instalação e configuração',
  'Manutenção corretiva',
  'Manutenção preventiva',
  'Suporte técnico',
  'Implantação / ativação',
  'Medição mensal',
];

export const SERVICE_ORDER_ITEMS_MAX = 200;

const money = (v: number) => Math.round((Number.isFinite(v) ? v : 0) * 100) / 100;
const str = (v: unknown, max: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

function itemId(seed: string, i: number): string {
  return `osit-${seed}-${i}-${Math.random().toString(36).slice(2, 6)}`;
}

/** Total da linha: quantidade x unitario - desconto (nunca negativo). */
export function serviceOrderItemLineTotal(it: Pick<ErpServiceOrderItem, 'quantity' | 'unitPrice' | 'discountAmount'>): number {
  const qty = Math.max(0, Number(it.quantity) || 0);
  const unit = Math.max(0, Number(it.unitPrice) || 0);
  const disc = Math.max(0, Number(it.discountAmount) || 0);
  return Math.max(0, money(qty * unit - disc));
}

/** Saneia os itens vindos da tela/servidor: tipo valido, textos curtos, numeros >= 0, total recalculado. */
export function normalizeServiceOrderItems(raw: unknown): ErpServiceOrderItem[] {
  if (!Array.isArray(raw)) return [];
  const out: ErpServiceOrderItem[] = [];
  raw.slice(0, SERVICE_ORDER_ITEMS_MAX).forEach((r, i) => {
    if (!r || typeof r !== 'object') return;
    const o = r as Record<string, unknown>;
    const kind = (SERVICE_ORDER_ITEM_KINDS as string[]).includes(String(o.kind)) ? (o.kind as ErpServiceOrderItemKind) : 'EQUIPAMENTO';
    const description = str(o.description, 300);
    const partNumber = str(o.partNumber, 80);
    if (!description && !partNumber) return;
    const quantity = Math.max(0, Math.round((Number(o.quantity) || 0) * 1000) / 1000);
    const unitPrice = Math.max(0, money(Number(o.unitPrice) || 0));
    const discountAmount = Math.max(0, money(Number(o.discountAmount) || 0));
    const item: ErpServiceOrderItem = {
      id: str(o.id, 64) || itemId('n', i),
      kind,
      partNumber,
      description,
      quantity,
      unitPrice,
      total: 0,
    };
    if (discountAmount > 0) item.discountAmount = discountAmount;
    const serial = str(o.serialNumber, 120);
    if (serial) item.serialNumber = serial;
    const unit = str(o.unit, 10);
    if (unit) item.unit = unit;
    if (o.recurring === true) item.recurring = true;
    const src = str(o.sourceProposalItemId, 64);
    if (src) item.sourceProposalItemId = src;
    item.total = serviceOrderItemLineTotal(item);
    out.push(item);
  });
  return out;
}

export function serviceOrderItemsTotal(items: ErpServiceOrderItem[] | undefined): number {
  return money((items || []).reduce((s, it) => s + serviceOrderItemLineTotal(it), 0));
}

/** Equipamentos (locados ou nao) e spare da OS. */
export function serviceOrderEquipmentItems(items: ErpServiceOrderItem[] | undefined): ErpServiceOrderItem[] {
  return (items || []).filter((i) => i.kind !== 'SERVICO');
}

/** Resumo curto dos equipamentos para lista/cartao (compatibilidade com equipmentName). */
export function serviceOrderEquipmentSummary(os: Pick<ErpServiceOrder, 'items' | 'equipmentName'>, max = 3): string {
  const eq = serviceOrderEquipmentItems(os.items);
  if (!eq.length) return String(os.equipmentName || '').trim();
  const parts = eq.slice(0, max).map((i) => `${i.quantity > 1 ? `${i.quantity}x ` : ''}${i.partNumber ? `${i.partNumber} ` : ''}${i.description}`.trim());
  return eq.length > max ? `${parts.join(' • ')} • +${eq.length - max}` : parts.join(' • ');
}

const SPARE_RE = /\bspare\b|hard\s*parts?/i;

function proposalItemKind(item: ErpProposalItem, budget: string, spareProposal: boolean): ErpServiceOrderItemKind {
  const text = `${item.sku || ''} ${item.description || ''}`;
  const type = inferProposalItemType(item);
  if (type === 'SERVICE') return SPARE_RE.test(text) ? 'SPARE' : 'SERVICO';
  if (spareProposal || SPARE_RE.test(text)) return 'SPARE';
  if (item.fiscalNature === 'LOCACAO_BENS_MOVEIS' || budget === 'LOCACAO' || (budget === 'CONJUNTO' && item.isRecurring)) {
    return 'EQUIPAMENTO_LOCADO';
  }
  return 'EQUIPAMENTO';
}

function proposalItemNet(it: ErpProposalItem): number {
  const stored = Number(it.subtotal ?? it.totalMonthly);
  if (Number.isFinite(stored) && stored > 0) return money(stored);
  const qty = Math.max(1, Number(it.quantity || 1));
  const unit = Math.max(0, Number(it.unitPrice || 0));
  const pct = Math.max(0, Math.min(100, Number(it.discountPercent || 0)));
  const disc = Math.max(0, Number(it.discountAmount || 0));
  return Math.max(0, money(qty * unit * (1 - pct / 100) - disc));
}

function isSpareServiceType(serviceType: string | undefined): boolean {
  return /spare\s*parts|hard\s*parts/i.test(String(serviceType || ''));
}

/** Tipo de servico exibido na OS gerada pelo orcamento. */
export function serviceTypeFromProposal(p: Pick<ErpCommercialProposal, 'serviceType' | 'budgetType' | 'modality' | 'items'>): string {
  const st = str(p.serviceType, 120);
  if (st) return st;
  switch (resolveEffectiveProposalBudgetType(p)) {
    case 'LOCACAO':
      return 'Locação de equipamentos';
    case 'SPARE_PARTS':
      return 'Spare parts / Hard parts';
    case 'CONJUNTO':
      return 'Locação de equipamentos e serviços';
    case 'PRODUTOS':
      return 'Fornecimento de equipamentos';
    default:
      return 'Serviços técnicos';
  }
}

/** Itens da OS a partir de TODOS os itens do orcamento (equipamentos, servicos, spare) + setup. */
export function serviceOrderItemsFromProposal(p: ErpCommercialProposal): ErpServiceOrderItem[] {
  const budget = resolveEffectiveProposalBudgetType(p);
  const spareProposal = budget === 'SPARE_PARTS';
  const items: ErpServiceOrderItem[] = (p.items || []).map((it, i) => {
    const quantity = Math.max(0, Number(it.quantity) || 0) || 1;
    const unitPrice = Math.max(0, money(Number(it.unitPrice) || 0));
    const net = proposalItemNet(it);
    const gross = money(quantity * unitPrice);
    const discountAmount = gross > net ? money(gross - net) : 0;
    const row: ErpServiceOrderItem = {
      id: itemId('p', i),
      kind: proposalItemKind(it, budget, spareProposal),
      partNumber: str(it.sku, 80),
      description: str(it.description, 300),
      quantity,
      // Linha sem unitario mas com subtotal: o unitario sai do subtotal (nunca perde o valor).
      unitPrice: unitPrice > 0 ? unitPrice : money(net / quantity),
      total: 0,
      sourceProposalItemId: str(it.id, 64) || undefined,
    };
    if (unitPrice > 0 && discountAmount > 0) row.discountAmount = discountAmount;
    if (it.serialNumber) row.serialNumber = str(it.serialNumber, 120);
    if (it.unit) row.unit = str(it.unit, 10);
    if (it.isRecurring) row.recurring = true;
    if (!row.sourceProposalItemId) delete row.sourceProposalItemId;
    row.total = serviceOrderItemLineTotal(row);
    return row;
  });
  try {
    const view = resolveProposalCommercialPresentation(p as never);
    if (view.showSetupInTotals && view.displaySetupAmount > 0) {
      items.push({
        id: itemId('p', items.length),
        kind: 'SERVICO',
        partNumber: '',
        description: view.setupFeeLabel ? `${view.setupFeeLabel.replace(/[:(].*$/, '').trim()} (pagamento único)` : 'Setup / implantação (pagamento único)',
        quantity: 1,
        unitPrice: money(view.displaySetupAmount),
        total: money(view.displaySetupAmount),
      });
    }
  } catch {
    // Sem apresentacao comercial (orcamento antigo/incompleto): segue so com os itens.
  }
  return items.filter((i) => i.description || i.partNumber);
}

function monthPeriod(now: Date): { start: string; end: string } {
  const pad = (n: number) => String(n).padStart(2, '0');
  const last = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const mm = pad(now.getMonth() + 1);
  return { start: `01/${mm}/${now.getFullYear()}`, end: `${pad(last)}/${mm}/${now.getFullYear()}` };
}

function todayBrLocal(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(now.getDate())}/${pad(now.getMonth() + 1)}/${now.getFullYear()}`;
}

/**
 * OS completa a partir do orcamento: cliente (id, nome, CNPJ do orcamento), tipo de servico,
 * todos os itens (equipamentos com part number, servicos e spare) com quantidade e valores,
 * total = soma dos itens, contato para envio e, para locacao/servico mensal, periodo de medicao
 * do mes corrente e periodicidade mensal.
 */
export function buildServiceOrderFromProposal(
  p: ErpCommercialProposal,
  opts: { id: string; code: string; now?: Date; technicianName?: string; contract?: ErpRentalContract | null }
): ErpServiceOrder {
  const now = opts.now || new Date();
  const items = serviceOrderItemsFromProposal(p);
  const budget = resolveEffectiveProposalBudgetType(p);
  const recurringBudget = (budget === 'LOCACAO' || budget === 'CONJUNTO' || budget === 'SERVICOS' || budget === 'SPARE_PARTS') &&
    items.some((i) => i.recurring) &&
    Number(p.contractMonths || 0) > 1;
  const code = formatProposalDisplayCode(p.code) || p.code;
  const eq = serviceOrderEquipmentItems(items);
  const serials = eq.map((i) => i.serialNumber).filter(Boolean) as string[];
  const os: ErpServiceOrder = {
    id: opts.id,
    code: opts.code,
    companyId: p.companyId || undefined,
    companyName: str(p.companyName, 200),
    companyCnpj: str(p.companyCnpj, 20) || undefined,
    sellerName: str(p.sellerName, 120),
    technicianName: opts.technicianName || '',
    entryDate: todayBrLocal(now),
    exitDate: '',
    status: 'Em aberto',
    priority: 'NORMAL',
    serviceType: serviceTypeFromProposal(p),
    items,
    totalAmount: serviceOrderItemsTotal(items),
    equipmentName: serviceOrderEquipmentSummary({ items, equipmentName: '' }),
    serialNumber: serials.slice(0, 5).join(', '),
    description: `Gerada a partir do Orçamento ${code}${p.title ? ` (${str(p.title, 160)})` : ''}.`,
    technicalReport: '',
    sourceProposalId: p.id,
    sourceProposalCode: code,
    contactEmail: str(p.contactEmail, 254) || undefined,
  };
  if (opts.contract) {
    os.rentalContractId = opts.contract.id;
    os.rentalContractNumber = opts.contract.contractNumber;
  }
  if (recurringBudget) {
    const period = monthPeriod(now);
    os.measurementPeriodStart = period.start;
    os.measurementPeriodEnd = period.end;
    os.recurrence = 'MENSAL';
  }
  for (const k of Object.keys(os) as Array<keyof ErpServiceOrder>) {
    if (os[k] === undefined) delete os[k];
  }
  return os;
}

/** Equipamentos locados do contrato como itens da OS (part number = SKU GestaoClick). */
export function serviceOrderItemsFromRentalContract(c: Pick<ErpRentalContract, 'equipments'>): ErpServiceOrderItem[] {
  return normalizeServiceOrderItems(
    (c.equipments || []).map((e, i) => ({
      id: `osit-c-${i}-${String(e.id || '').slice(0, 20)}`,
      kind: 'EQUIPAMENTO_LOCADO',
      partNumber: e.skuGestaoClick,
      description: [e.description, e.variationDetails].filter(Boolean).join(' - '),
      serialNumber: e.serialNumber,
      quantity: Number(e.quantity) || 1,
      unitPrice: Number(e.unitMonthlyRent) || 0,
      recurring: true,
    }))
  );
}

const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;

/**
 * Destinatarios sugeridos para enviar a OS: e-mail gravado na OS, depois os de cobranca do
 * contrato vinculado (ou contrato ativo do MESMO CNPJ), depois contatos da empresa cadastrada.
 * Trava Fiscal: contrato de outro CNPJ nunca entra.
 */
export function serviceOrderRecipientEmails(
  os: Pick<ErpServiceOrder, 'contactEmail' | 'companyId' | 'companyCnpj' | 'rentalContractId'>,
  ctx: { contacts?: Contact[]; contracts?: ErpRentalContract[]; companies?: Company[] } = {}
): string[] {
  const out: string[] = [];
  const add = (v: unknown) => {
    for (const part of String(v || '').split(/[,;\s]+/)) {
      const e = part.trim().toLowerCase();
      if (e && EMAIL_RE.test(e) && !out.includes(e)) out.push(e);
    }
  };
  add(os.contactEmail);
  const digits = (v: unknown) => String(v || '').replace(/\D+/g, '');
  const cnpj = digits(os.companyCnpj);
  const contracts = ctx.contracts || [];
  const linked = os.rentalContractId ? contracts.find((c) => c.id === os.rentalContractId) : undefined;
  const sameDoc = (c: ErpRentalContract) => !cnpj || !digits(c.companyCnpj) || digits(c.companyCnpj) === cnpj;
  const candidates = linked && sameDoc(linked)
    ? [linked]
    : contracts.filter((c) => cnpj && digits(c.companyCnpj) === cnpj && c.status !== 'ENCERRADO');
  for (const c of candidates) for (const e of c.billingRecipientEmails || []) add(e);
  if (os.companyId) {
    const contacts = (ctx.contacts || []).filter(
      (c) => c.companyId === os.companyId && c.email && c.isValidEmail !== false && c.subscriptionStatus !== 'SUPPRESSED_BOUNCE'
    );
    for (const c of contacts.slice(0, 3)) add(c.email);
  }
  return out.slice(0, 10);
}

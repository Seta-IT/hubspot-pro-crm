/**
 * Alerta de geracao de OS por cliente (substitui o controle no ClickUp).
 *
 * Regra (padrao, ajustavel por OS no editor):
 * - Cada cliente e identificado pelo CNPJ/CPF (Trava Fiscal: CNPJs diferentes nunca se misturam);
 *   sem documento, pelo id do cadastro; sem cadastro, pelo nome.
 * - A OS mais recente do cliente (por fim do periodo de medicao, senao data de emissao) define a
 *   periodicidade (recurrence; padrao MENSAL quando a OS tem periodo de medicao) e o dia de geracao.
 * - Proximo periodo = periodo da ultima OS + periodicidade. A OS desse periodo deve ser gerada no
 *   "dia de geracao" (padrao 1) do mes seguinte ao fim do periodo.
 * - ATRASADA: passou do dia. A_GERAR: faltam ate 7 dias. Periodicidade NENHUMA desliga o alerta.
 * - Contrato ativo (locacao/servico) de um CNPJ sem nenhuma OS: SEM_OS (informativo, mes corrente).
 */
import type { ErpRentalContract, ErpServiceOrder, ErpServiceOrderRecurrence } from '../../db/types';
import { normalizeServiceOrderStatus, parseBr, suggestNextMeasurementPeriod, todayBr } from './service-order-workflow';

export const SERVICE_ORDER_RECURRENCE_MONTHS: Record<Exclude<ErpServiceOrderRecurrence, 'NENHUMA'>, number> = {
  MENSAL: 1,
  BIMESTRAL: 2,
  TRIMESTRAL: 3,
  SEMESTRAL: 6,
  ANUAL: 12,
};

export const SERVICE_ORDER_RECURRENCE_LABEL: Record<ErpServiceOrderRecurrence, string> = {
  MENSAL: 'Mensal',
  BIMESTRAL: 'Bimestral',
  TRIMESTRAL: 'Trimestral',
  SEMESTRAL: 'Semestral',
  ANUAL: 'Anual',
  NENHUMA: 'Não recorrente (sem alerta)',
};

export const SERVICE_ORDER_ALERT_WINDOW_DAYS = 7;
export const DEFAULT_SERVICE_ORDER_GENERATION_DAY = 1;
/** Atraso maior que isso (cliente parado ha 2+ ciclos, ex.: OS antigas do GestaoClick) nao alerta. */
export const SERVICE_ORDER_ALERT_STALE_DAYS = 62;

export type ServiceOrderAlertStatus = 'ATRASADA' | 'A_GERAR' | 'SEM_OS';

export interface ServiceOrderAlert {
  key: string;
  status: ServiceOrderAlertStatus;
  companyName: string;
  companyCnpj: string;
  companyId?: string;
  recurrence: ErpServiceOrderRecurrence;
  periodStart: string;
  periodEnd: string;
  /** Data em que a OS do periodo deve ser gerada (DD/MM/AAAA). */
  dueDate: string;
  /** Dias ate o prazo (negativo = atrasada). */
  daysToDue: number;
  lastOrderId?: string;
  lastOrderCode?: string;
  contractId?: string;
  contractNumber?: string;
}

const digits = (v: unknown) => String(v ?? '').replace(/\D+/g, '');
const fold = (v: unknown) =>
  String(v ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

/** Chave do cliente: CNPJ/CPF > id do cadastro > nome. Nunca junta CNPJs diferentes. */
export function serviceOrderCustomerKey(r: { companyCnpj?: string | null; companyId?: string | null; companyName?: string | null }): string {
  const d = digits(r.companyCnpj);
  if (d) return `doc:${d}`;
  if (r.companyId) return `id:${r.companyId}`;
  const n = fold(r.companyName);
  return n ? `nome:${n}` : '';
}

export function recurrenceMonths(rec: ErpServiceOrderRecurrence | undefined | null): number {
  if (!rec || rec === 'NENHUMA') return 1;
  return SERVICE_ORDER_RECURRENCE_MONTHS[rec] || 1;
}

function clampDay(day: unknown): number {
  const n = Math.floor(Number(day) || DEFAULT_SERVICE_ORDER_GENERATION_DAY);
  return Math.max(1, Math.min(28, n));
}

function dayDiff(a: Date, b: Date): number {
  const ua = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
  const ub = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
  return Math.round((ua - ub) / 86_400_000);
}

/** Prazo de geracao: dia N do mes seguinte ao fim do periodo. */
export function serviceOrderDueDate(periodEnd: string, generationDay?: number): Date | null {
  const e = parseBr(periodEnd);
  if (!e) return null;
  return new Date(e.getFullYear(), e.getMonth() + 1, clampDay(generationDay));
}

function orderSortKey(o: ErpServiceOrder): number {
  const end = parseBr(o.measurementPeriodEnd);
  if (end) return end.getTime();
  const entry = parseBr(o.entryDate);
  return entry ? entry.getTime() : 0;
}

/** Recorrencia efetiva da OS: a gravada; sem ela, MENSAL se a OS tem periodo de medicao. */
export function effectiveServiceOrderRecurrence(o: Pick<ErpServiceOrder, 'recurrence' | 'measurementPeriodStart' | 'measurementPeriodEnd'>): ErpServiceOrderRecurrence {
  if (o.recurrence) return o.recurrence;
  return o.measurementPeriodStart && o.measurementPeriodEnd ? 'MENSAL' : 'NENHUMA';
}

const ACTIVE_CONTRACT = new Set(['ATIVO', 'FATURAMENTO', 'RENOVACAO_PROXIMA', 'EM_IMPLANTACAO']);

export function computeServiceOrderAlerts(input: {
  orders: ErpServiceOrder[];
  contracts?: ErpRentalContract[];
  now?: Date;
  windowDays?: number;
  staleDays?: number;
}): ServiceOrderAlert[] {
  const now = input.now || new Date();
  const window = input.windowDays ?? SERVICE_ORDER_ALERT_WINDOW_DAYS;
  const stale = input.staleDays ?? SERVICE_ORDER_ALERT_STALE_DAYS;
  const groups = new Map<string, ErpServiceOrder[]>();
  for (const o of input.orders || []) {
    if (!o || normalizeServiceOrderStatus(o.status) === 'Cancelada') continue;
    const k = serviceOrderCustomerKey(o);
    if (!k) continue;
    const list = groups.get(k) || [];
    list.push(o);
    groups.set(k, list);
  }
  const alerts: ServiceOrderAlert[] = [];
  for (const [key, list] of groups) {
    const last = [...list].sort((a, b) => orderSortKey(b) - orderSortKey(a))[0];
    const rec = effectiveServiceOrderRecurrence(last);
    if (rec === 'NENHUMA') continue;
    const months = recurrenceMonths(rec);
    const next = last.measurementPeriodStart && last.measurementPeriodEnd
      ? suggestNextMeasurementPeriod(last, now, months)
      : (() => {
          // Sem periodo: proximo ciclo a partir da data de emissao.
          const entry = parseBr(last.entryDate) || now;
          const s = new Date(entry.getFullYear(), entry.getMonth() + months, 1);
          const e = new Date(s.getFullYear(), s.getMonth() + months, 0);
          return { start: todayBr(s), end: todayBr(e) };
        })();
    const due = serviceOrderDueDate(next.end, last.generationDay);
    if (!due) continue;
    const days = dayDiff(due, now);
    if (days < -stale) continue;
    const status: ServiceOrderAlertStatus | null = days < 0 ? 'ATRASADA' : days <= window ? 'A_GERAR' : null;
    if (!status) continue;
    alerts.push({
      key,
      status,
      companyName: last.companyName,
      companyCnpj: String(last.companyCnpj || ''),
      ...(last.companyId ? { companyId: last.companyId } : {}),
      recurrence: rec,
      periodStart: next.start,
      periodEnd: next.end,
      dueDate: todayBr(due),
      daysToDue: days,
      lastOrderId: last.id,
      lastOrderCode: last.code,
      ...(last.rentalContractId ? { contractId: last.rentalContractId, contractNumber: last.rentalContractNumber } : {}),
    });
  }
  for (const c of input.contracts || []) {
    if (!c || !ACTIVE_CONTRACT.has(String(c.status))) continue;
    const key = serviceOrderCustomerKey(c);
    if (!key || groups.has(key)) continue;
    const s = new Date(now.getFullYear(), now.getMonth(), 1);
    const e = new Date(now.getFullYear(), now.getMonth() + 1, 0);
    const due = serviceOrderDueDate(todayBr(e)) as Date;
    alerts.push({
      key,
      status: 'SEM_OS',
      companyName: c.companyName,
      companyCnpj: String(c.companyCnpj || ''),
      ...(c.companyId ? { companyId: c.companyId } : {}),
      recurrence: 'MENSAL',
      periodStart: todayBr(s),
      periodEnd: todayBr(e),
      dueDate: todayBr(due),
      daysToDue: dayDiff(due, now),
      contractId: c.id,
      contractNumber: c.contractNumber,
    });
    groups.set(key, []);
  }
  const rank: Record<ServiceOrderAlertStatus, number> = { ATRASADA: 0, A_GERAR: 1, SEM_OS: 2 };
  return alerts.sort((a, b) => rank[a.status] - rank[b.status] || a.daysToDue - b.daysToDue || a.companyName.localeCompare(b.companyName));
}

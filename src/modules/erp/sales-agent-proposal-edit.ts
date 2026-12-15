// ============================================================================
// STI-hub — Conta de servico "Assistente de Vendas": EDICAO e STATUS de proposta (CISO 14/12/2026).
// Funcoes puras (sem rede, sem Node). Escopo (Marcello, 14/12): propostas criadas pela propria conta
// e propostas importadas do GestaoClick; as demais => 404 neutro. Edicao segue a regra da tela (sem
// trava por situacao); nao mexe em dono, numero, id, totais calculados, exportacao nem historico.
// Desconto: teto padrao 10%; acima so com discountAuthorization (autorizado pelo Marcello); teto absoluto 100%.
// ============================================================================
import { SALES_AGENT_CREATED_NOTE, SERVICE_MAX_DISCOUNT_PERCENT, SERVICE_ABSOLUTE_MAX_DISCOUNT_PERCENT } from '../../app/lib/service-account';
import { isServiceCreatedProposal } from '../../app/lib/proposal-client-view';
import { proposalCameFromGestaoClick } from './proposal-gc-export';

/** Campos de conteudo que a conta de servico pode alterar numa proposta existente. */
export const SVC_PROPOSAL_EDITABLE_FIELDS = [
  'title', 'contractMonths', 'validUntil', 'paymentCondition', 'shippingCost', 'commercialNotes', 'items',
  'setupFee', 'deliveryLeadTime', 'warrantyTerms', 'introductionText', 'readjustmentIndex',
  'discountPercentGlobal', 'discountAmount',
] as const;
/** Mudanca de situacao: passa pelas mesmas regras da tela (checkProposalStatusChange do router). */
export const SVC_STATUS_FIELDS = ['status', 'approvalJustification'] as const;
/** Situacoes que a conta pode pedir. Conversao em contrato/faturamento nunca por aqui. */
export const SVC_ALLOWED_TARGET_STATUSES = ['RASCUNHO', 'ENVIADA', 'EM_NEGOCIACAO', 'RECUSADA', 'APROVADA'] as const;
/** Situacoes travadas: sair delas e so de administrador (regra 3 da tela). */
const LOCKED_STATUSES = ['APROVADA', 'CONVERTIDA_CONTRATO'];

export interface DiscountAuthorization { authorizedBy: string; reason: string }

export type SvcPatchResult =
  | { ok: true; patch: Record<string, unknown>; expectedUpdatedAt: string; fields: string[]; discountAuthorization?: DiscountAuthorization }
  | { ok: false; status: 400; code: string; error: string };

const bad = (code: string, error: string): SvcPatchResult => ({ ok: false, status: 400, code, error });
const isNum = (v: unknown, min: number, max: number) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const isText = (v: unknown, max: number) => typeof v === 'string' && v.length <= max;
const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();

/** Corpo do PATCH da conta de servico: allowlist estrita; campo fora dela => 400 (nada e ignorado em silencio). */
export function sanitizeSalesAgentProposalPatch(raw: Record<string, unknown> | null | undefined): SvcPatchResult {
  const src = raw && typeof raw === 'object' ? raw : {};
  const expected = src.expectedUpdatedAt;
  if (typeof expected !== 'string' || !expected.trim() || expected.length > 60) {
    return bad('SVC_EXPECTED_VERSION_REQUIRED', 'Envie expectedUpdatedAt (o updatedAt lido no GET da proposta) para evitar sobrescrever alteração de outra pessoa.');
  }
  const allowed = new Set<string>([...SVC_PROPOSAL_EDITABLE_FIELDS, ...SVC_STATUS_FIELDS, 'expectedUpdatedAt', 'discountAuthorization']);
  const forbidden = Object.keys(src).filter((k) => !allowed.has(k));
  if (forbidden.length) {
    return bad('SVC_FIELD_FORBIDDEN', 'Campos fora do escopo da conta de serviço: ' + forbidden.slice(0, 10).map((k) => k.slice(0, 40)).join(', ') + '.');
  }
  let discountAuthorization: DiscountAuthorization | undefined;
  if (src.discountAuthorization !== undefined) {
    const a = src.discountAuthorization as Record<string, unknown> | null;
    const extra = a && typeof a === 'object' ? Object.keys(a).filter((k) => k !== 'authorizedBy' && k !== 'reason') : ['?'];
    const reason = a && typeof a.reason === 'string' ? a.reason.replace(/\s+/g, ' ').trim() : '';
    if (!a || typeof a !== 'object' || extra.length || typeof a.authorizedBy !== 'string' || fold(a.authorizedBy) !== 'marcello' || reason.length < 10 || reason.length > 300) {
      return bad('SVC_DISCOUNT_AUTH_INVALID', 'discountAuthorization inválido: use { authorizedBy: "Marcéllo", reason: <motivo de 10 a 300 caracteres> }.');
    }
    discountAuthorization = { authorizedBy: 'Marcéllo', reason };
  }
  const patch: Record<string, unknown> = {};
  for (const k of [...SVC_PROPOSAL_EDITABLE_FIELDS, ...SVC_STATUS_FIELDS]) if (src[k] !== undefined) patch[k] = src[k];
  const fields = Object.keys(patch);
  if (!fields.length) return bad('SVC_EMPTY_PATCH', 'Nenhum campo para alterar.');
  const p = patch;
  if (p.title !== undefined && !(isText(p.title, 160) && String(p.title).trim())) return bad('SVC_FIELD_INVALID', 'title inválido.');
  if (p.status !== undefined && !(typeof p.status === 'string' && p.status.length <= 40)) return bad('SVC_FIELD_INVALID', 'status inválido.');
  if (p.approvalJustification !== undefined && !isText(p.approvalJustification, 1000)) return bad('SVC_FIELD_INVALID', 'approvalJustification inválido.');
  if (p.contractMonths !== undefined && !(isNum(p.contractMonths, 1, 120) && Number.isInteger(p.contractMonths))) return bad('SVC_FIELD_INVALID', 'contractMonths deve ser inteiro de 1 a 120.');
  if (p.validUntil !== undefined && !(typeof p.validUntil === 'string' && /^\d{4}-\d{2}-\d{2}/.test(p.validUntil))) return bad('SVC_FIELD_INVALID', 'validUntil deve ser AAAA-MM-DD.');
  for (const k of ['shippingCost', 'setupFee', 'discountAmount']) {
    if (p[k] !== undefined && !isNum(p[k], 0, 100_000_000)) return bad('SVC_FIELD_INVALID', k + ' inválido.');
  }
  if (p.discountPercentGlobal !== undefined && !isNum(p.discountPercentGlobal, 0, SERVICE_ABSOLUTE_MAX_DISCOUNT_PERCENT)) return bad('SVC_FIELD_INVALID', 'discountPercentGlobal deve estar entre 0 e 100.');
  for (const [k, max] of [['paymentCondition', 200], ['commercialNotes', 4000], ['deliveryLeadTime', 120], ['warrantyTerms', 2000], ['introductionText', 4000], ['readjustmentIndex', 40]] as const) {
    if (p[k] !== undefined && !isText(p[k], max)) return bad('SVC_FIELD_INVALID', k + ' inválido.');
  }
  if (p.items !== undefined) {
    if (!Array.isArray(p.items) || p.items.length < 1 || p.items.length > 100) return bad('SVC_FIELD_INVALID', 'items deve ter de 1 a 100 itens.');
    for (const it of p.items as unknown[]) {
      const o = it as Record<string, unknown>;
      if (!o || typeof o !== 'object' || !isText(o.description, 300) || !isNum(Number(o.quantity ?? 1), 0.0001, 1_000_000) || !isNum(Number(o.unitPrice ?? 0), 0, 100_000_000)) {
        return bad('SVC_FIELD_INVALID', 'item inválido (description, quantity e unitPrice).');
      }
      if (!isNum(Number(o.discountPercent ?? 0), 0, SERVICE_ABSOLUTE_MAX_DISCOUNT_PERCENT) || !isNum(Number(o.discountAmount ?? 0), 0, 100_000_000)) {
        return bad('SVC_FIELD_INVALID', 'item inválido (desconto entre 0 e 100%, sem valor negativo).');
      }
    }
  }
  return { ok: true, patch, expectedUpdatedAt: expected.trim(), fields, ...(discountAuthorization ? { discountAuthorization } : {}) };
}

/** Em propostas criadas pela conta, a marca de origem nunca sai das observacoes (e como a proposta e reconhecida). */
export function keepServiceNote(patch: Record<string, unknown>, current: Record<string, any>): void {
  if (typeof patch.commercialNotes === 'string' && isServiceCreatedProposal(current as never) && !patch.commercialNotes.includes(SALES_AGENT_CREATED_NOTE)) {
    patch.commercialNotes = (patch.commercialNotes + ' ' + SALES_AGENT_CREATED_NOTE).trim();
  }
}

export type SvcEditGate = { ok: true } | { ok: false; status: 404 | 409; code: string; error: string };

/** Escopo: criadas pela conta OU importadas do GestaoClick (mesmo criterio do sistema). O resto: 404 neutro. */
export function checkSalesAgentProposalScope(p: Record<string, any> | null | undefined): SvcEditGate {
  if (p && (isServiceCreatedProposal(p as never) || proposalCameFromGestaoClick(p as never))) return { ok: true };
  return { ok: false, status: 404, code: 'SVC_NOT_FOUND', error: 'Proposta comercial não encontrada.' };
}

/** Avisos para o log (a tela permite editar nestes casos; a conta tambem, com registro). */
export function salesAgentEditWarnings(p: Record<string, any>, gcExportEnabled: boolean): string[] {
  const w: string[] = [];
  const status = String(p.status || '').toUpperCase();
  if (status && status !== 'RASCUNHO') w.push('situacao=' + status);
  if (p.convertedContractId || p.convertedInvoiceId) w.push('ja_convertida_em_contrato_ou_fatura');
  if (p.digitalSignature?.signedAt || p.approvedAt) w.push('ja_aceita');
  if (!proposalCameFromGestaoClick(p as never) && String(p.gestaoClickOrcamentoId || p.gestaoClickExport?.orcamentoId || '').trim()) {
    w.push('ja_exportada_ao_gestaoclick' + (gcExportEnabled ? '(exportacao ligada: a edicao reenfileira atualizacao)' : '(exportacao desligada)'));
  }
  return w;
}

/**
 * Mudanca de situacao pedida pela conta. Mesmas regras da tela (o router aplica checkProposalStatusChange:
 * justificativa de 10+ caracteres para APROVADA, conversao nunca); aqui so a transicao valida => 409.
 */
export function checkSalesAgentStatusChange(current: Record<string, any>, requested: unknown): { ok: true; transition: boolean; from: string; to: string } | { ok: false; status: 409; code: string; error: string } {
  const from = String(current.status || '').trim().toUpperCase();
  const to = String(requested ?? '').normalize('NFKC').trim().toUpperCase();
  if (!to || to === from) return { ok: true, transition: false, from, to: to || from };
  if (!(SVC_ALLOWED_TARGET_STATUSES as readonly string[]).includes(to)) {
    return { ok: false, status: 409, code: 'SVC_STATUS_TRANSITION_INVALID', error: 'Transição inválida: a conta de serviço só muda para ' + SVC_ALLOWED_TARGET_STATUSES.join(', ') + '. Conversão em contrato/faturamento não é feita por aqui.' };
  }
  if (LOCKED_STATUSES.includes(from)) {
    return { ok: false, status: 409, code: 'SVC_STATUS_TRANSITION_INVALID', error: 'Transição inválida: proposta ' + from + ' só pode ser reaberta por um administrador.' };
  }
  return { ok: true, transition: true, from, to };
}

export type DiscountCheck =
  | { ok: true; percent: number; override: boolean }
  | { ok: false; code: 'SVC_DISCOUNT_ABOVE_LIMIT' | 'SVC_DISCOUNT_ABSOLUTE_CAP'; error: string; percent: number };

/**
 * Alcada de desconto. percent = maior desconto implicito no PATCH (item, valor, global ou reducao do
 * valor unitario). Ate 10%: livre. Acima: so com discountAuthorization. Acima de 100%: nunca.
 */
export function checkSalesAgentDiscount(patch: Record<string, unknown>, current: Record<string, any>, authorization?: DiscountAuthorization, maxPercent = SERVICE_MAX_DISCOUNT_PERCENT): DiscountCheck {
  let percent = 0;
  const take = (v: number) => { if (Number.isFinite(v) && v > percent) percent = v; };
  if (typeof patch.discountPercentGlobal === 'number') take(patch.discountPercentGlobal);
  const itens = (Array.isArray(patch.items) ? patch.items : Array.isArray(current.items) ? current.items : []) as Array<Record<string, any>>;
  const bruto = itens.reduce((s, i) => s + Number(i.quantity ?? 1) * Number(i.unitPrice ?? 0), 0);
  if (typeof patch.discountAmount === 'number' && bruto > 0) take((patch.discountAmount / bruto) * 100);
  if (typeof patch.discountAmount === 'number' && bruto === 0 && patch.discountAmount > 0) take(101);
  if (Array.isArray(patch.items)) {
    const antes = new Map<string, Record<string, any>>((Array.isArray(current.items) ? current.items : []).map((i: Record<string, any>) => [String(i.id), i]));
    for (const i of patch.items as Array<Record<string, any>>) {
      take(Number(i.discountPercent ?? 0));
      const g = Number(i.quantity ?? 1) * Number(i.unitPrice ?? 0);
      if (g > 0) take((Number(i.discountAmount ?? 0) / g) * 100);
      else if (Number(i.discountAmount ?? 0) > 0) take(101);
      const old = antes.get(String(i.id));
      const oldUnit = Number(old?.unitPrice ?? 0);
      const newUnit = Number(i.unitPrice ?? 0);
      if (old && oldUnit > 0 && newUnit < oldUnit) take(((oldUnit - newUnit) / oldUnit) * 100);
    }
  }
  const fmt = percent.toFixed(1).replace('.', ',');
  if (percent > SERVICE_ABSOLUTE_MAX_DISCOUNT_PERCENT + 1e-9) {
    return { ok: false, code: 'SVC_DISCOUNT_ABSOLUTE_CAP', error: 'Desconto de ' + fmt + '% passa do teto absoluto de 100% (preço não pode ficar negativo).', percent };
  }
  if (percent > maxPercent + 1e-9) {
    if (!authorization) {
      return { ok: false, code: 'SVC_DISCOUNT_ABOVE_LIMIT', error: 'Desconto de ' + fmt + '% passa da alçada da conta de serviço (' + maxPercent + '%). Acima disso só com discountAuthorization { authorizedBy: "Marcéllo", reason } enviado a pedido dele.', percent };
    }
    return { ok: true, percent, override: true };
  }
  return { ok: true, percent, override: false };
}

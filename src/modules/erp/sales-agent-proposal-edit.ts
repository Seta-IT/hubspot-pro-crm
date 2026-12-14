// ============================================================================
// STI-hub — Conta de servico "Assistente de Vendas": EDICAO de proposta (CISO 14/12/2026).
// Funcoes puras (sem rede, sem Node): allowlist de campos, regras de situacao e alcada de desconto.
// Regras: so propostas CRIADAS pela propria conta, so em RASCUNHO, nunca aceita/convertida/exportada;
// sem dono, numero, situacao, historico ou totais calculados; desconto dentro da alcada da conta.
// ============================================================================
import { SALES_AGENT_CREATED_NOTE, SERVICE_MAX_DISCOUNT_PERCENT } from '../../app/lib/service-account';
import { isServiceCreatedProposal } from '../../app/lib/proposal-client-view';

/** Unicos campos que a conta de servico pode alterar numa proposta existente. */
export const SVC_PROPOSAL_EDITABLE_FIELDS = [
  'title', 'contractMonths', 'validUntil', 'paymentCondition', 'shippingCost', 'commercialNotes', 'items',
  'setupFee', 'deliveryLeadTime', 'warrantyTerms', 'introductionText', 'readjustmentIndex',
  'discountPercentGlobal', 'discountAmount',
] as const;

export type SvcPatchResult =
  | { ok: true; patch: Record<string, unknown>; expectedUpdatedAt: string; fields: string[] }
  | { ok: false; status: 400; code: string; error: string };

const bad = (code: string, error: string): SvcPatchResult => ({ ok: false, status: 400, code, error });
const isNum = (v: unknown, min: number, max: number) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const isText = (v: unknown, max: number) => typeof v === 'string' && v.length <= max;

/** Corpo do PATCH da conta de servico: allowlist estrita; campo fora dela => 400 (nada e ignorado em silencio). */
export function sanitizeSalesAgentProposalPatch(raw: Record<string, unknown> | null | undefined): SvcPatchResult {
  const src = raw && typeof raw === 'object' ? raw : {};
  const expected = src.expectedUpdatedAt;
  if (typeof expected !== 'string' || !expected.trim() || expected.length > 60) {
    return bad('SVC_EXPECTED_VERSION_REQUIRED', 'Envie expectedUpdatedAt (o updatedAt lido no GET da proposta) para evitar sobrescrever alteração de outra pessoa.');
  }
  const allowed = new Set<string>([...SVC_PROPOSAL_EDITABLE_FIELDS, 'expectedUpdatedAt']);
  const forbidden = Object.keys(src).filter((k) => !allowed.has(k));
  if (forbidden.length) {
    return bad('SVC_FIELD_FORBIDDEN', 'Campos fora do escopo da conta de serviço: ' + forbidden.slice(0, 10).map((k) => k.slice(0, 40)).join(', ') + '.');
  }
  const patch: Record<string, unknown> = {};
  for (const k of SVC_PROPOSAL_EDITABLE_FIELDS) if (src[k] !== undefined) patch[k] = src[k];
  const fields = Object.keys(patch);
  if (!fields.length) return bad('SVC_EMPTY_PATCH', 'Nenhum campo para alterar.');
  const p = patch;
  if (p.title !== undefined && !(isText(p.title, 160) && String(p.title).trim())) return bad('SVC_FIELD_INVALID', 'title inválido.');
  if (p.contractMonths !== undefined && !(isNum(p.contractMonths, 1, 120) && Number.isInteger(p.contractMonths))) return bad('SVC_FIELD_INVALID', 'contractMonths deve ser inteiro de 1 a 120.');
  if (p.validUntil !== undefined && !(typeof p.validUntil === 'string' && /^\d{4}-\d{2}-\d{2}/.test(p.validUntil))) return bad('SVC_FIELD_INVALID', 'validUntil deve ser AAAA-MM-DD.');
  for (const k of ['shippingCost', 'setupFee', 'discountAmount']) {
    if (p[k] !== undefined && !isNum(p[k], 0, 100_000_000)) return bad('SVC_FIELD_INVALID', k + ' inválido.');
  }
  if (p.discountPercentGlobal !== undefined && !isNum(p.discountPercentGlobal, 0, 100)) return bad('SVC_FIELD_INVALID', 'discountPercentGlobal inválido.');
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
    }
  }
  // A marca de "criada pela conta de servico" nunca sai das observacoes (e como a proposta e reconhecida).
  if (typeof p.commercialNotes === 'string' && !p.commercialNotes.includes(SALES_AGENT_CREATED_NOTE)) {
    p.commercialNotes = (p.commercialNotes + ' ' + SALES_AGENT_CREATED_NOTE).trim();
  }
  return { ok: true, patch, expectedUpdatedAt: expected.trim(), fields };
}

export type SvcEditGate = { ok: true } | { ok: false; status: 404 | 409; code: string; error: string };

/** A proposta pode ser editada pela conta de servico? 404 neutro fora da "carteira" da conta (so as que ela criou). */
export function checkSalesAgentProposalEditable(p: Record<string, any> | null | undefined): SvcEditGate {
  const naoEncontrada: SvcEditGate = { ok: false, status: 404, code: 'SVC_NOT_FOUND', error: 'Proposta comercial não encontrada.' };
  if (!p) return naoEncontrada;
  if (!isServiceCreatedProposal(p as never)) return naoEncontrada;
  const status = String(p.status || '').trim().toUpperCase();
  if (status !== 'RASCUNHO') {
    return { ok: false, status: 409, code: 'SVC_PROPOSAL_NOT_DRAFT', error: 'Só é possível editar proposta em RASCUNHO. Esta já foi enviada, aceita ou encerrada.' };
  }
  if (p.convertedContractId || p.convertedInvoiceId || p.digitalSignature?.signedAt || p.approvedAt) {
    return { ok: false, status: 409, code: 'SVC_PROPOSAL_LOCKED', error: 'Proposta aceita ou convertida não pode ser editada.' };
  }
  const gcId = String(p.gestaoClickOrcamentoId || p.gestaoClickExport?.orcamentoId || '').trim();
  if (gcId || p.gestaoClickExport?.status === 'SYNCED') {
    return { ok: false, status: 409, code: 'SVC_PROPOSAL_EXPORTED', error: 'Proposta já exportada ao GestãoClick não pode ser editada.' };
  }
  return { ok: true };
}

/** Alcada de desconto da conta (percentual maximo). Reducao de preco unitario conta como desconto. */
export function checkSalesAgentDiscount(patch: Record<string, unknown>, current: Record<string, any>, maxPercent = SERVICE_MAX_DISCOUNT_PERCENT): { ok: true } | { ok: false; error: string } {
  const lim = (what: string, pct: number) => ({ ok: false as const, error: what + ' (' + pct.toFixed(1).replace('.', ',') + '%) passa da alçada de desconto da conta de serviço (' + maxPercent + '%).' });
  if (typeof patch.discountPercentGlobal === 'number' && patch.discountPercentGlobal > maxPercent + 1e-9) return lim('Desconto global', patch.discountPercentGlobal);
  const itens = (Array.isArray(patch.items) ? patch.items : Array.isArray(current.items) ? current.items : []) as Array<Record<string, any>>;
  const bruto = itens.reduce((s, i) => s + Number(i.quantity ?? 1) * Number(i.unitPrice ?? 0), 0);
  if (typeof patch.discountAmount === 'number' && bruto > 0 && (patch.discountAmount / bruto) * 100 > maxPercent + 1e-9) return lim('Desconto em valor', (patch.discountAmount / bruto) * 100);
  if (Array.isArray(patch.items)) {
    const antes = new Map<string, Record<string, any>>((Array.isArray(current.items) ? current.items : []).map((i: Record<string, any>) => [String(i.id), i]));
    for (const i of patch.items as Array<Record<string, any>>) {
      const pct = Number(i.discountPercent ?? 0);
      if (pct > maxPercent + 1e-9) return lim('Desconto do item', pct);
      const g = Number(i.quantity ?? 1) * Number(i.unitPrice ?? 0);
      const da = Number(i.discountAmount ?? 0);
      if (g > 0 && (da / g) * 100 > maxPercent + 1e-9) return lim('Desconto em valor do item', (da / g) * 100);
      const old = antes.get(String(i.id));
      const oldUnit = Number(old?.unitPrice ?? 0);
      const newUnit = Number(i.unitPrice ?? 0);
      if (old && oldUnit > 0 && newUnit < oldUnit && ((oldUnit - newUnit) / oldUnit) * 100 > maxPercent + 1e-9) return lim('Redução do valor unitário', ((oldUnit - newUnit) / oldUnit) * 100);
    }
  }
  return { ok: true };
}

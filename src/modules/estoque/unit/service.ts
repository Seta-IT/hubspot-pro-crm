// Regras puras da ficha por unidade: criar, mudar status (com trilha), editar campos permitidos e
// aplicar os fatos do parser Cisco. Nada aqui grava ou chama a rede.
import { activeLicenseLevel, type CiscoParseResult, type ParsedFact } from '../cisco-parser';
import { EstoqueError, type IdGen, defaultIdGen, cleanText } from '../common';
import {
  INV_UNIT_EDITABLE_FIELDS,
  INV_UNIT_READ_ONLY_FIELDS,
  INV_UNIT_STATUS_LABELS,
  canTransitionUnit,
  isInvUnitFamily,
  isInvUnitOriginType,
  isInvUnitStatus,
  unitTransitionRequiresReason,
  type InvStatusLogEntry,
  type InvUnit,
  type InvUnitStatus,
} from './definition';

export interface NewUnitInput {
  sku?: unknown;
  family?: unknown;
  originType?: unknown;
  purchaseWorkflowId?: unknown;
  nfeKey?: unknown;
  diNumber?: unknown;
  contractId?: unknown;
  serviceOrderId?: unknown;
  location?: unknown;
  notes?: unknown;
  [k: string]: unknown;
}

function rejectReadOnly(input: Record<string, unknown>): void {
  const hit = INV_UNIT_READ_ONLY_FIELDS.filter((k) => Object.prototype.hasOwnProperty.call(input, k));
  if (hit.length) {
    throw new EstoqueError(
      'FIELD_READ_ONLY',
      'Serial, PID, versão de IOS/firmware e licença não são editáveis à mão: envie a saída do show inventory/version/license.',
      400,
      { fields: hit }
    );
  }
}

const optText = (v: unknown, max = 200) => {
  const s = cleanText(v, max);
  return s || null;
};

/** Nova ficha: sempre nasce RECEBIDO (entrada por compra/importação ou devolução de cliente). */
export function buildNewUnit(input: NewUnitInput, actor: string, opts: { now?: string; idGen?: IdGen } = {}): { unit: InvUnit; log: InvStatusLogEntry } {
  rejectReadOnly(input);
  const idGen = opts.idGen || defaultIdGen;
  const now = opts.now || new Date().toISOString();
  const sku = cleanText(input.sku, 80);
  if (!sku) throw new EstoqueError('SKU_REQUIRED', 'Informe o SKU do catálogo.', 400);
  if (!isInvUnitFamily(input.family)) throw new EstoqueError('FAMILY_INVALID', 'Família inválida.', 400);
  if (!isInvUnitOriginType(input.originType)) throw new EstoqueError('ORIGIN_INVALID', 'Origem inválida (COMPRA, IMPORTACAO ou DEVOLUCAO_CLIENTE).', 400);
  if (input.originType === 'DEVOLUCAO_CLIENTE' && !cleanText(input.contractId, 80)) {
    throw new EstoqueError('CONTRACT_REQUIRED', 'Devolução de cliente exige o contrato de origem.', 400);
  }
  const unit: InvUnit = {
    id: idGen('unit'),
    sku,
    family: input.family,
    status: 'RECEBIDO',
    statusSince: now,
    originType: input.originType,
    technical: { serialNumber: null, pid: null, vid: null, osVersion: null, osFamily: null, licenseLevel: null, sourceAttachmentIds: {} },
    purchaseWorkflowId: optText(input.purchaseWorkflowId, 80),
    nfeKey: optText(input.nfeKey, 60),
    diNumber: optText(input.diNumber, 40),
    contractId: optText(input.contractId, 80),
    serviceOrderId: optText(input.serviceOrderId, 80),
    location: optText(input.location),
    assetTag: null,
    conditionGrade: null,
    readyFor: 'NENHUM',
    notes: optText(input.notes, 2000),
    alerts: [],
    createdBy: actor,
    createdAt: now,
    updatedAt: now,
    version: 1,
  };
  const log: InvStatusLogEntry = { id: idGen('ulog'), unitId: unit.id, from: null, to: 'RECEBIDO', actor, reason: `Entrada: ${unit.originType}`, at: now };
  return { unit, log };
}

export interface UnitReadiness {
  ok: boolean;
  missing: string[];
}

/**
 * Para ir a PRONTO (§4.6): inspeção aprovada + show inventory/version/license parseados
 * (serial, PID e versão presentes) e sem alerta de divergência pendente.
 * A conferência do kit (regras inv_kit_rules) entra no próximo lote.
 */
export function unitReadiness(unit: InvUnit, ctx: { inspectionApproved: boolean; parsedKinds: string[] }): UnitReadiness {
  const missing: string[] = [];
  if (!ctx.inspectionApproved) missing.push('Inspeção aprovada');
  for (const k of ['SHOW_INVENTORY', 'SHOW_VERSION', 'SHOW_LICENSE']) if (!ctx.parsedKinds.includes(k)) missing.push(`Saída ${k.replace('_', ' ').toLowerCase()} anexada e lida`);
  if (!unit.technical.serialNumber) missing.push('Número de série (extraído do show)');
  if (!unit.technical.osVersion) missing.push('Versão de IOS/firmware (extraída do show version)');
  if (unit.alerts.length) missing.push('Resolver alertas da ficha');
  return { ok: missing.length === 0, missing };
}

export function moveUnitStatus(
  unit: InvUnit,
  to: unknown,
  reason: unknown,
  actor: string,
  opts: { now?: string; idGen?: IdGen; readiness?: UnitReadiness } = {}
): { unit: InvUnit; log: InvStatusLogEntry } {
  if (!isInvUnitStatus(to)) throw new EstoqueError('STATUS_INVALID', 'Status inválido.', 400);
  const from = unit.status;
  if (from === to) throw new EstoqueError('STATUS_SAME', 'A unidade já está nesse status.', 400);
  if (!canTransitionUnit(from, to)) {
    throw new EstoqueError('TRANSITION_NOT_ALLOWED', `Não é possível ir de ${INV_UNIT_STATUS_LABELS[from]} para ${INV_UNIT_STATUS_LABELS[to]}.`, 409, { from, to });
  }
  const why = cleanText(reason, 1000);
  if (unitTransitionRequiresReason(from, to) && !why) throw new EstoqueError('REASON_REQUIRED', 'Informe o motivo.', 400);
  if (to === 'PRONTO') {
    const r = opts.readiness;
    if (!r || !r.ok) throw new EstoqueError('UNIT_NOT_READY', 'Unidade ainda não está completa para Pronto.', 409, { missing: r?.missing || ['Checagem de completude'] });
  }
  const idGen = opts.idGen || defaultIdGen;
  const now = opts.now || new Date().toISOString();
  const next: InvUnit = {
    ...unit,
    status: to as InvUnitStatus,
    statusSince: now,
    readyFor: to === 'PRONTO' ? unit.readyFor : to === 'LOCADO' || to === 'BAIXADO' ? 'NENHUM' : unit.readyFor,
    updatedAt: now,
  };
  return { unit: next, log: { id: idGen('ulog'), unitId: unit.id, from, to: to as InvUnitStatus, actor, reason: why || null, at: now } };
}

export function updateUnitFields(unit: InvUnit, patch: Record<string, unknown>, now = new Date().toISOString()): InvUnit {
  if (!patch || typeof patch !== 'object') throw new EstoqueError('FIELDS_INVALID', 'Campos inválidos.', 400);
  rejectReadOnly(patch);
  const unknown = Object.keys(patch).filter((k) => !(INV_UNIT_EDITABLE_FIELDS as readonly string[]).includes(k));
  if (unknown.length) throw new EstoqueError('FIELDS_NOT_EDITABLE', 'Campo não editável.', 400, { fields: unknown });
  const next: InvUnit = { ...unit, updatedAt: now };
  for (const [k, v] of Object.entries(patch)) {
    switch (k) {
      case 'conditionGrade':
        if (v !== null && v !== 'A' && v !== 'B' && v !== 'C') throw new EstoqueError('FIELDS_INVALID', 'Condição deve ser A, B ou C.', 400);
        next.conditionGrade = v as InvUnit['conditionGrade'];
        break;
      case 'readyFor':
        if (v !== 'LOCACAO' && v !== 'VENDA' && v !== 'NENHUM') throw new EstoqueError('FIELDS_INVALID', 'Destino deve ser LOCACAO, VENDA ou NENHUM.', 400);
        next.readyFor = v;
        break;
      case 'notes':
        next.notes = optText(v, 2000);
        break;
      default:
        (next as unknown as Record<string, unknown>)[k] = optText(v, 200);
    }
  }
  return next;
}

const first = (facts: ParsedFact[], t: ParsedFact['factType']) => facts.find((f) => f.factType === t && f.confidence === 'ALTA');

/**
 * Aplica os fatos ALTA do parser na ficha. Nunca sobrescreve serial/PID já gravados com valor
 * diferente: vira alerta para revisão humana. PID divergente do SKU também vira alerta.
 */
export function applyParsedFactsToUnit(unit: InvUnit, result: CiscoParseResult, attachmentId: string, now = new Date().toISOString()): { unit: InvUnit; alerts: string[] } {
  const t = { ...unit.technical, sourceAttachmentIds: { ...unit.technical.sourceAttachmentIds } };
  const alerts: string[] = [];
  const set = (field: 'serialNumber' | 'pid' | 'vid' | 'osVersion' | 'licenseLevel', value: string | null, locked: boolean) => {
    if (!value) return;
    const cur = t[field];
    if (cur && cur !== value && locked) {
      alerts.push(`${field} divergente: ficha tem "${cur}", saída nova mostra "${value}" (revisar).`);
      return;
    }
    t[field] = value;
    t.sourceAttachmentIds[field] = attachmentId;
  };
  const f = result.facts;
  set('serialNumber', first(f, 'SERIAL')?.value || null, true);
  set('pid', first(f, 'PID')?.value || first(f, 'MODEL')?.value || null, true);
  set('vid', first(f, 'VID')?.value || null, false);
  const os = first(f, 'OS_VERSION');
  if (os) {
    set('osVersion', os.value, false);
    t.osFamily = os.meta?.family || t.osFamily;
  }
  if (result.kind === 'SHOW_LICENSE' || result.kind === 'SHOW_VERSION') set('licenseLevel', activeLicenseLevel(f), false);
  if (t.pid && unit.sku && !t.pid.toUpperCase().startsWith(unit.sku.toUpperCase()) && !unit.sku.toUpperCase().startsWith(t.pid.toUpperCase())) {
    alerts.push(`Unidade cadastrada como ${unit.sku}, mas o equipamento informa ${t.pid}.`);
  }
  const merged = [...unit.alerts, ...alerts.filter((a) => !unit.alerts.includes(a))];
  return { unit: { ...unit, technical: t, alerts: merged, updatedAt: now }, alerts };
}

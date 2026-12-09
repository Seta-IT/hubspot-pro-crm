// ============================================================================
// STI HUB ERP — Módulo Estoque: ficha por unidade física e máquina de estados do status.
// Definição pura (sem rede/banco). Desenho: /workspace/estoque-tecnico/diagnostico-inicial.md §7-§8.
// ============================================================================

export const INV_UNIT_STATUSES = ['RECEBIDO', 'EM_INSPECAO', 'EM_TESTE', 'PRONTO', 'EM_REPARO', 'LOCADO', 'BAIXADO'] as const;
export type InvUnitStatus = (typeof INV_UNIT_STATUSES)[number];

export const INV_UNIT_STATUS_LABELS: Readonly<Record<InvUnitStatus, string>> = Object.freeze({
  RECEBIDO: 'Recebido',
  EM_INSPECAO: 'Em inspeção',
  EM_TESTE: 'Em teste',
  PRONTO: 'Pronto',
  EM_REPARO: 'Em reparo',
  LOCADO: 'Locado',
  BAIXADO: 'Baixado',
});

export const INV_UNIT_ORIGIN_TYPES = ['COMPRA', 'IMPORTACAO', 'DEVOLUCAO_CLIENTE'] as const;
export type InvUnitOriginType = (typeof INV_UNIT_ORIGIN_TYPES)[number];

export const INV_UNIT_FAMILIES = ['SWITCH', 'SERVER', 'AP', 'FIREWALL', 'ROUTER', 'SFP', 'MODULE', 'PSU', 'OUTRO'] as const;
export type InvUnitFamily = (typeof INV_UNIT_FAMILIES)[number];

/**
 * Transições permitidas (§7):
 * RECEBIDO → EM_INSPECAO → EM_TESTE → PRONTO → LOCADO → (devolução) RECEBIDO
 * inspeção/teste/pronto → EM_REPARO → EM_INSPECAO; qualquer um (menos LOCADO) → BAIXADO; LOCADO → BAIXADO (venda/perda).
 * PRONTO → EM_TESTE (reteste) e PRONTO → EM_INSPECAO (reinspeção) são permitidos.
 */
export const INV_UNIT_TRANSITIONS: Readonly<Record<InvUnitStatus, readonly InvUnitStatus[]>> = Object.freeze({
  RECEBIDO: ['EM_INSPECAO', 'BAIXADO'],
  EM_INSPECAO: ['EM_TESTE', 'EM_REPARO', 'BAIXADO'],
  EM_TESTE: ['PRONTO', 'EM_REPARO', 'EM_INSPECAO', 'BAIXADO'],
  PRONTO: ['LOCADO', 'EM_TESTE', 'EM_INSPECAO', 'EM_REPARO', 'BAIXADO'],
  EM_REPARO: ['EM_INSPECAO', 'BAIXADO'],
  LOCADO: ['RECEBIDO', 'BAIXADO'],
  BAIXADO: [],
});

export function isInvUnitStatus(v: unknown): v is InvUnitStatus {
  return typeof v === 'string' && (INV_UNIT_STATUSES as readonly string[]).includes(v);
}
export function isInvUnitOriginType(v: unknown): v is InvUnitOriginType {
  return typeof v === 'string' && (INV_UNIT_ORIGIN_TYPES as readonly string[]).includes(v);
}
export function isInvUnitFamily(v: unknown): v is InvUnitFamily {
  return typeof v === 'string' && (INV_UNIT_FAMILIES as readonly string[]).includes(v);
}

export interface InvUnitTechnical {
  /** Somente parser (show inventory/show version). Nunca digitado. */
  serialNumber: string | null;
  pid: string | null;
  vid: string | null;
  osVersion: string | null;
  osFamily: string | null;
  licenseLevel: string | null;
  /** Anexo de onde cada campo saiu (rastreabilidade). */
  sourceAttachmentIds: Partial<Record<'serialNumber' | 'pid' | 'vid' | 'osVersion' | 'licenseLevel', string>>;
}

export interface InvUnit {
  id: string;
  sku: string;
  family: InvUnitFamily;
  status: InvUnitStatus;
  statusSince: string;
  originType: InvUnitOriginType;
  technical: InvUnitTechnical;
  purchaseWorkflowId: string | null;
  nfeKey: string | null;
  diNumber: string | null;
  contractId: string | null;
  serviceOrderId: string | null;
  location: string | null;
  assetTag: string | null;
  conditionGrade: 'A' | 'B' | 'C' | null;
  readyFor: 'LOCACAO' | 'VENDA' | 'NENHUM';
  notes: string | null;
  /** Avisos do parser/reconciliação (ex.: PID divergente do SKU) para revisão humana. */
  alerts: string[];
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface InvStatusLogEntry {
  id: string;
  unitId: string;
  from: InvUnitStatus | null;
  to: InvUnitStatus;
  actor: string;
  reason: string | null;
  at: string;
}

/** Campos da ficha que o usuário pode editar. Serial/PID/VID/versão/licença ficam de fora (parser). */
export const INV_UNIT_EDITABLE_FIELDS = ['location', 'assetTag', 'conditionGrade', 'readyFor', 'notes', 'contractId', 'serviceOrderId', 'nfeKey', 'diNumber'] as const;
export type InvUnitEditableField = (typeof INV_UNIT_EDITABLE_FIELDS)[number];

/** Campos técnicos que a API recusa quando chegam do usuário. */
export const INV_UNIT_READ_ONLY_FIELDS = ['serialNumber', 'serial_number', 'serial', 'pid', 'vid', 'osVersion', 'os_version', 'iosVersion', 'ios_version', 'firmwareVersion', 'licenseLevel', 'license_level', 'technical'] as const;

/** Motivo é obrigatório para baixar, mandar para reparo ou registrar devolução. */
export function unitTransitionRequiresReason(from: InvUnitStatus, to: InvUnitStatus): boolean {
  return to === 'BAIXADO' || to === 'EM_REPARO' || (from === 'LOCADO' && to === 'RECEBIDO');
}

export function canTransitionUnit(from: InvUnitStatus, to: InvUnitStatus): boolean {
  return INV_UNIT_TRANSITIONS[from].includes(to);
}

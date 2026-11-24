// ============================================================================
// Marcéllo 24/11: o ERP de origem continua sendo a fonte principal, mas a sync
// não recria nem apaga sozinha um registro que está em recordTombstones.
// O caso vira pendência; só um admin decide se mantém (recria com dados de
// origem e remove o tombstone) ou apaga (o tombstone permanece e a sync ignora).
// Persistido em crm_state_v1 (mesmo bloco dos tombstones), sem migração.
// ============================================================================

export const ERP_SYNC_TOMBSTONE_DECISION_STATUSES = ['PENDING', 'KEEP', 'DELETE'] as const;
export type ErpSyncTombstoneDecisionStatus = (typeof ERP_SYNC_TOMBSTONE_DECISION_STATUSES)[number];
export type ErpSyncTombstoneAdminDecision = 'KEEP' | 'DELETE';

export interface ErpSyncTombstoneDecision {
  id: string;
  collection: string;
  recordId: string;
  candidateIds: string[];
  gcId?: string;
  entityLabel: string;
  entityTypeLabel: string;
  detectedAt: string;
  status: ErpSyncTombstoneDecisionStatus;
  decidedAt?: string;
  decidedByEmail?: string;
  decidedByName?: string;
  /** Dados do ERP de origem para recriar se o admin escolher manter. Nunca enviado à UI. */
  gcPayload?: unknown;
}

export type ErpSyncTombstoneDecisionPublic = Omit<ErpSyncTombstoneDecision, 'gcPayload'>;

export const TOMBSTONE_ENTITY_TYPE_LABELS: Record<string, string> = {
  contacts: 'Contato',
  companies: 'Empresa',
  deals: 'Negócio',
  tasks: 'Tarefa',
  'erp.rentalContracts': 'Contrato',
  'erp.invoices': 'Documento fiscal',
  'erp.catalog': 'Item do catálogo',
  'erp.suppliers': 'Fornecedor',
  'erp.employees': 'Funcionário',
  'erp.salesOrders': 'Venda',
  'erp.serviceOrders': 'Ordem de serviço',
  'erp.purchaseOrders': 'Compra',
};

export function erpSyncTombstoneDecisionId(collection: string, recordId: string): string {
  return `${collection}:${recordId}`;
}

export function publicErpSyncTombstoneDecision(
  d: ErpSyncTombstoneDecision
): ErpSyncTombstoneDecisionPublic {
  const { gcPayload: _payload, ...rest } = d;
  return rest;
}

export function uniqueCandidateIds(ids: Array<string | undefined | null>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of ids) {
    const id = String(raw || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

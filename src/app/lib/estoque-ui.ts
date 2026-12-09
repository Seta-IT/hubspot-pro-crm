// Cliente e helpers puros da tela do módulo Estoque (dashboard). Só importa definições puras
// (sem node:*), para poder ir ao bundle do navegador.
import {
  PURCHASE_FLOW_STAGES,
  PURCHASE_SIDE_STAGES,
  PURCHASE_STAGE_LABELS,
  type PurchaseStage,
} from '../../modules/estoque/purchase-workflow/definition';
import { IMPORT_LICENSE_STATUS_LABELS, type ImportLicense, type ImportLicenseAlert } from '../../modules/estoque/purchase-workflow/import-license';
import { INV_UNIT_STATUSES, INV_UNIT_STATUS_LABELS, type InvUnitStatus } from '../../modules/estoque/unit/definition';

export type FetchLike = (input: string, init?: { method?: string; headers?: Record<string, string>; body?: string; cache?: 'no-store' }) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

export interface EstoqueDashboardData {
  generatedAt: string;
  source: string;
  units: { total: number; byStatus: Partial<Record<InvUnitStatus, number>> };
  purchases: {
    total: number;
    byStage: Partial<Record<PurchaseStage, number>>;
    open: Array<{ id: string; code: string; title: string; stage: PurchaseStage; isImport: boolean; needsLI: boolean; daysInStage: number; late: boolean; slaDays: number | null; approved: boolean }>;
  };
  importLicenses: Array<ImportLicense & { alert: ImportLicenseAlert | null }>;
  alerts: Array<{ kind: string; refId: string; text: string }>;
  storage: { provider: string; configured: boolean };
  approverConfigured: boolean;
}

export type EstoqueApiFailure = 'migration_pending' | 'forbidden' | 'error';
export type EstoqueApiResult<T> = { ok: true; data: T } | { ok: false; kind: EstoqueApiFailure; message: string };

export const ESTOQUE_MIGRATION_PENDING_MESSAGE =
  'O módulo Estoque ainda não foi ativado neste ambiente (atualização do banco pendente). Assim que for aplicada, esta tela passa a mostrar fichas, pedidos e LIs.';
export const ESTOQUE_FORBIDDEN_MESSAGE = 'Você não tem permissão para ver o Estoque.';

export async function loadEstoqueDashboard(fetchImpl: FetchLike): Promise<EstoqueApiResult<EstoqueDashboardData>> {
  try {
    const res = await fetchImpl('/api/estoque/dashboard', { method: 'GET', cache: 'no-store' });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.ok) return { ok: true, data: json.data as EstoqueDashboardData };
    if (res.status === 503 && json.code === 'ESTOQUE_MIGRATION_PENDING') return { ok: false, kind: 'migration_pending', message: ESTOQUE_MIGRATION_PENDING_MESSAGE };
    if (res.status === 401 || res.status === 403) return { ok: false, kind: 'forbidden', message: ESTOQUE_FORBIDDEN_MESSAGE };
    return { ok: false, kind: 'error', message: typeof json.error === 'string' ? json.error : 'Não foi possível carregar o Estoque.' };
  } catch {
    return { ok: false, kind: 'error', message: 'Sem conexão com o servidor. Tente novamente.' };
  }
}

/** Linhas de status da unidade, na ordem do ciclo, com zero quando não há registro. */
export function unitStatusRows(d: Pick<EstoqueDashboardData, 'units'>): Array<{ status: InvUnitStatus; label: string; count: number }> {
  return INV_UNIT_STATUSES.map((s) => ({ status: s, label: INV_UNIT_STATUS_LABELS[s], count: d.units.byStatus[s] ?? 0 }));
}

/** Colunas do quadro de compras (etapas de fluxo + laterais), com os pedidos abertos em cada uma. */
export function purchaseBoardColumns(d: Pick<EstoqueDashboardData, 'purchases'>) {
  return [...PURCHASE_FLOW_STAGES, ...PURCHASE_SIDE_STAGES]
    .filter((s) => s !== 'CANCELADO' && s !== 'CONCLUIDO')
    .map((s) => ({ stage: s as PurchaseStage, label: PURCHASE_STAGE_LABELS[s as PurchaseStage], cards: d.purchases.open.filter((p) => p.stage === s) }));
}

export function importLicenseStatusLabel(status: ImportLicense['status']): string {
  return IMPORT_LICENSE_STATUS_LABELS[status] || status;
}

export function isDashboardEmpty(d: EstoqueDashboardData): boolean {
  return d.units.total === 0 && d.purchases.total === 0 && d.importLicenses.length === 0;
}

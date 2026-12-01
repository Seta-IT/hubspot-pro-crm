// Recarga pontual de listagens: só o endpoint da tela, sem reload da página.
export type CrmListingKey = 'contacts' | 'companies' | 'deals' | 'tickets';

export type ErpCollectionKey =
  | 'invoices'
  | 'rentalContracts'
  | 'catalog'
  | 'financialEntries'
  | 'serviceOrders'
  | 'salesOrders'
  | 'purchaseOrders'
  | 'suppliers'
  | 'employees'
  | 'bankAccounts';

export const CRM_LISTING_URL: Record<CrmListingKey, string> = {
  contacts: '/api/contacts',
  companies: '/api/companies',
  deals: '/api/deals',
  tickets: '/api/tickets',
};

export const ERP_COLLECTION_URL: Record<ErpCollectionKey, string> = {
  invoices: '/api/erp/invoices',
  rentalContracts: '/api/erp/rental-contracts',
  catalog: '/api/erp/catalog',
  financialEntries: '/api/erp/financial',
  serviceOrders: '/api/erp/service-orders?limit=500',
  salesOrders: '/api/erp/records/salesOrders',
  purchaseOrders: '/api/erp/records/purchaseOrders',
  suppliers: '/api/erp/records/suppliers',
  employees: '/api/erp/records/employees',
  bankAccounts: '/api/erp/records/bankAccounts',
};

export const ERP_COLLECTION_FIELD: Record<ErpCollectionKey, ErpCollectionKey> = {
  invoices: 'invoices',
  rentalContracts: 'rentalContracts',
  catalog: 'catalog',
  financialEntries: 'financialEntries',
  serviceOrders: 'serviceOrders',
  salesOrders: 'salesOrders',
  purchaseOrders: 'purchaseOrders',
  suppliers: 'suppliers',
  employees: 'employees',
  bankAccounts: 'bankAccounts',
};

export function parseListingData<T = unknown>(
  json: unknown
): { data: T[]; total: number; raw: Record<string, unknown> | null } {
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    return { data: [], total: 0, raw: null };
  }
  const raw = json as Record<string, unknown>;
  const data = Array.isArray(raw.data) ? (raw.data as T[]) : [];
  const total = typeof raw.total === 'number' && Number.isFinite(raw.total) ? raw.total : data.length;
  return { data, total, raw };
}

export async function fetchListingData<T = unknown>(
  url: string,
  init?: RequestInit
): Promise<{ data: T[]; total: number; ok: boolean; status: number; raw: Record<string, unknown> | null }> {
  const res = await fetch(url, { cache: 'no-store', credentials: 'same-origin', ...init });
  if (!res.ok) {
    return { data: [], total: 0, ok: false, status: res.status, raw: null };
  }
  const json = await res.json().catch(() => null);
  const parsed = parseListingData<T>(json);
  return { ...parsed, ok: true, status: res.status };
}

/** Recarrega a lista de chamados em páginas de 500 (teto da API), para não cortar o Kanban. */
export async function fetchAllTicketPages<T = unknown>(
  params?: { pipelineId?: string }
): Promise<{ data: T[]; total: number; ok: boolean; status: number; raw: Record<string, unknown> | null }> {
  const pageSize = 500;
  const collected: T[] = [];
  let total = 0;
  let raw: Record<string, unknown> | null = null;
  let status = 200;
  for (let offset = 0, pages = 0; pages < 40; pages += 1, offset += pageSize) {
    const q = new URLSearchParams();
    q.set('limit', String(pageSize));
    q.set('offset', String(offset));
    if (params?.pipelineId && params.pipelineId !== 'ALL') q.set('pipelineId', params.pipelineId);
    const result = await fetchListingData<T>(`/api/tickets?${q.toString()}`);
    if (!result.ok) {
      return { data: collected, total: collected.length, ok: false, status: result.status, raw: result.raw };
    }
    collected.push(...result.data);
    total = result.total;
    raw = result.raw;
    status = result.status;
    const hasMore = Boolean(result.raw && (result.raw as { hasMore?: boolean }).hasMore);
    if (!hasMore || result.data.length === 0 || collected.length >= total) break;
  }
  return { data: collected, total, ok: true, status, raw };
}


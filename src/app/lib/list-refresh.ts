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
  tickets: '/api/tickets?limit=500',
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

'use client';
// Cliente das listas de contatos (/api/lists). Paridade HubSpot (item 4).

export type CrmListSummary = {
  id: string;
  name: string;
  description: string;
  type: 'STATIC' | 'DYNAMIC';
  filterExpression: string;
  count: number;
  totalCount?: number;
  createdBy: string | null;
  hubspotListId: string | null;
  createdAt: string;
  updatedAt: string;
  canManage: boolean;
};

export type CrmListMember = {
  id: string;
  name: string;
  email: string;
  jobTitle: string;
  companyId: string | null;
  companyName: string;
  ownerName: string;
};

export type ListsApiResult<T> = { ok: true; body: T } | { ok: false; error: string };

export async function listsApi<T = Record<string, unknown>>(
  url: string,
  method = 'GET',
  body?: Record<string, unknown>
): Promise<ListsApiResult<T>> {
  try {
    const r = await fetch(url, {
      method,
      cache: 'no-store',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    if (!r.ok) return { ok: false, error: String(j?.error || `Erro ${r.status}`) };
    return { ok: true, body: j as T };
  } catch {
    return { ok: false, error: 'Falha de conexão. Tente de novo.' };
  }
}

export const fetchLists = (type?: 'STATIC' | 'DYNAMIC') =>
  listsApi<{ data: CrmListSummary[] }>('/api/lists' + (type ? `?type=${type}` : ''));

export const createStaticList = (name: string, contactIds: string[] = [], description = '') =>
  listsApi<{ data: CrmListSummary }>('/api/lists', 'POST', { name, contactIds, description });

export const addListMembers = (listId: string, contactIds: string[]) =>
  listsApi<{ data: CrmListSummary; added: number; skipped: number }>(
    `/api/lists/${encodeURIComponent(listId)}/members`,
    'POST',
    { contactIds }
  );

export const removeListMembers = (listId: string, contactIds: string[]) =>
  listsApi<{ data: CrmListSummary; removed: number }>(
    `/api/lists/${encodeURIComponent(listId)}/members`,
    'DELETE',
    { contactIds }
  );

export function addedMessage(added: number, skipped: number, listName: string): string {
  const parts = [
    added === 0
      ? `Nenhum contato novo em "${listName}" (já estavam na lista).`
      : `${added} contato${added === 1 ? '' : 's'} incluído${added === 1 ? '' : 's'} em "${listName}".`,
  ];
  if (skipped > 0) parts.push(`${skipped} fora da sua carteira ficaram de fora.`);
  return parts.join(' ');
}

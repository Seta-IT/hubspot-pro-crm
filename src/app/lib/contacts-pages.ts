// CCE-2 (14/12/2026): contatos saíram do /api/bootstrap. Carrega a lista de contatos em páginas
// de GET /api/contacts (limit máx. 500), respeitando a carteira do usuário no servidor.
import type { Company, Contact } from '../../db/types';

export type EnrichedContactItem = Contact & { company?: Company | null };

export const CONTACTS_PAGE_SIZE = 500;

export async function fetchAllContactPages(
  extraParams: Record<string, string> = {},
  fetcher: typeof fetch = fetch
): Promise<{ ok: boolean; status: number; data: EnrichedContactItem[]; total: number }> {
  const collected: EnrichedContactItem[] = [];
  let total = 0;
  for (let offset = 0, pages = 0; pages < 200; pages += 1, offset += CONTACTS_PAGE_SIZE) {
    const q = new URLSearchParams({ ...extraParams, limit: String(CONTACTS_PAGE_SIZE), offset: String(offset) });
    const res = await fetcher(`/api/contacts?${q.toString()}`, { cache: 'no-store', credentials: 'same-origin' });
    if (!res.ok) return { ok: false, status: res.status, data: collected, total: collected.length };
    const json = (await res.json().catch(() => null)) as { data?: EnrichedContactItem[]; total?: number } | null;
    const page = Array.isArray(json?.data) ? json!.data! : [];
    collected.push(...page);
    total = typeof json?.total === 'number' ? json.total : collected.length;
    if (page.length === 0 || collected.length >= total) break;
  }
  return { ok: true, status: 200, data: collected, total };
}

/** Resolve a empresa do contato pelo mapa de empresas (o servidor não embute mais a empresa). */
export function attachCompaniesToContacts<T extends { companyId?: string | null; company?: unknown }>(
  contacts: T[],
  companies: Company[]
): T[] {
  const map = new Map(companies.map((c) => [c.id, c]));
  return contacts.map((c) => {
    if (c.company) return c;
    const comp = c.companyId ? map.get(c.companyId) : undefined;
    return comp ? { ...c, company: comp } : { ...c, company: null };
  });
}

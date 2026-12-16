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
  let status = 200;
  let complete = false;
  for (let offset = 0, pages = 0; pages < 200; pages += 1, offset += CONTACTS_PAGE_SIZE) {
    const q = new URLSearchParams({ ...extraParams, limit: String(CONTACTS_PAGE_SIZE), offset: String(offset) });
    let res: Response;
    try {
      res = await fetcher(`/api/contacts?${q.toString()}`, { cache: 'no-store', credentials: 'same-origin' });
    } catch {
      return { ok: false, status: 0, data: collected, total };
    }
    if (!res.ok) return { ok: false, status: res.status, data: collected, total };
    status = res.status;
    // Revisão CISO M3: JSON inválido não pode virar lista vazia com ok:true.
    const json = (await res.json().catch(() => null)) as { data?: EnrichedContactItem[]; total?: number } | null;
    if (!json || !Array.isArray(json.data)) return { ok: false, status, data: collected, total };
    collected.push(...json.data);
    total = typeof json.total === 'number' ? json.total : collected.length;
    if (collected.length >= total) {
      complete = true;
      break;
    }
    if (json.data.length === 0) break;
  }
  // Revisão CISO M3: lista parcial (inclusive por passar de 200 páginas) é falha.
  if (!complete || collected.length < total) return { ok: false, status, data: collected, total };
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

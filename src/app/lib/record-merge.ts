// ============================================================================
// STI-hub — mesclar pela ficha (18/12): regras puras do modal "Mesclar".
// Empresa: fica sempre a ligada ao ERP (base principal); CNPJs diferentes não se juntam
// (o servidor também bloqueia). Contato: fica o contato da ficha aberta.
// ============================================================================
import { getCompanyBase } from '../../modules/crm-base/company-base';

export type MergeCompanyLike = { id: string; name: string; cnpj?: string | null; domain?: string | null; customProperties?: Record<string, unknown> | null };
export type MergeContactLike = { id: string; firstName?: string | null; lastName?: string | null; email?: string | null; companyId?: string | null };

const norm = (v: unknown): string =>
  String(v || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
const digits = (v: unknown): string => String(v || '').replace(/\D/g, '');

export function contactLabel(c: MergeContactLike): string {
  return `${c.firstName || ''} ${c.lastName || ''}`.trim() || String(c.email || '') || c.id;
}

/** Busca do modal: nome, domínio ou CNPJ (empresa); nome ou e-mail (contato). Começa-com vem antes. */
export function companyMergeCandidates<C extends MergeCompanyLike>(currentId: string, list: C[], query: string, limit = 20): C[] {
  const q = norm(query);
  const qd = digits(query);
  if (q.length < 2) return [];
  const scored: Array<{ c: C; rank: number }> = [];
  for (const c of list) {
    if (c.id === currentId) continue;
    const name = norm(c.name);
    const dom = norm(c.domain);
    const cnpj = digits(c.cnpj);
    let rank = -1;
    if (name.startsWith(q) || dom.startsWith(q)) rank = 0;
    else if (name.includes(q) || dom.includes(q)) rank = 1;
    else if (qd.length >= 4 && cnpj.includes(qd)) rank = 1;
    if (rank >= 0) scored.push({ c, rank });
  }
  scored.sort((a, b) => a.rank - b.rank || a.c.name.localeCompare(b.c.name));
  return scored.slice(0, limit).map((x) => x.c);
}

export function contactMergeCandidates<C extends MergeContactLike>(currentId: string, list: C[], query: string, limit = 20): C[] {
  const q = norm(query);
  if (q.length < 2) return [];
  const scored: Array<{ c: C; rank: number }> = [];
  for (const c of list) {
    if (c.id === currentId) continue;
    const name = norm(contactLabel(c));
    const email = norm(c.email);
    let rank = -1;
    if (name.startsWith(q) || email.startsWith(q)) rank = 0;
    else if (name.includes(q) || email.includes(q)) rank = 1;
    if (rank >= 0) scored.push({ c, rank });
  }
  scored.sort((a, b) => a.rank - b.rank || contactLabel(a.c).localeCompare(contactLabel(b.c)));
  return scored.slice(0, limit).map((x) => x.c);
}

/** Qual empresa fica: a ligada ao ERP; empate (as duas ou nenhuma) => a da ficha aberta. */
export function companyMergeKeeper(current: MergeCompanyLike, other: MergeCompanyLike): { keep: MergeCompanyLike; merge: MergeCompanyLike } {
  const cb = getCompanyBase(current);
  const ob = getCompanyBase(other);
  if (cb !== 'PRINCIPAL' && ob === 'PRINCIPAL') return { keep: other, merge: current };
  return { keep: current, merge: other };
}

/** Aviso antes de chamar o servidor: CNPJs diferentes nunca se juntam. */
export function companyMergeBlockText(a: MergeCompanyLike, b: MergeCompanyLike): string | null {
  const da = digits(a.cnpj);
  const db = digits(b.cnpj);
  if (da && db && da !== db) return 'As duas empresas têm CNPJs diferentes e não podem ser unificadas (cada CNPJ fatura separado).';
  return null;
}

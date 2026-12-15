// Exclusão central das listagens do ERP: uma só regra para "apagou => a linha some na hora,
// falhou => a linha fica e o erro aparece".
import { parseRecordInUseResponse } from '../../modules/erp/record-in-use';
import { parseProposalHasSaleResponse } from '../../modules/erp/proposal-sale-lock';
import type { ErpCommercialProposal } from '../../db/types';
import type { ProposalListSnapshot } from './proposal-list-sync';

export type DeleteOutcome =
  | { ok: true }
  | { ok: false; kind: 'in_use'; message: string }
  | { ok: false; kind: 'error'; message: string; code?: string };

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * DELETE com resposta padronizada. Só devolve ok:true quando o servidor confirmou (2xx).
 * 409 "em uso" vira kind 'in_use'; qualquer outro erro (inclusive de rede) vira kind 'error'
 * com a mensagem do servidor, para a tela mostrar e NÃO tirar a linha da lista.
 */
export async function requestDelete(url: string, fallbackMessage: string, fetchImpl?: FetchLike): Promise<DeleteOutcome> {
  const doFetch: FetchLike = fetchImpl || ((u, i) => fetch(u, i));
  let res: Response;
  try {
    res = await doFetch(url, { method: 'DELETE', cache: 'no-store', credentials: 'same-origin' });
  } catch {
    return { ok: false, kind: 'error', message: 'Sem conexão com o servidor. Nada foi excluído. Tente de novo.' };
  }
  const json = (await res.json().catch(() => null)) as { error?: unknown; code?: unknown } | null;
  // Código do erro do servidor (ex.: DEAL_NOT_OWNER), para a tela escolher a mensagem.
  const code = typeof json?.code === 'string' ? json.code : undefined;
  const saleLock = parseProposalHasSaleResponse(json);
  if (saleLock) return { ok: false, kind: 'in_use', message: saleLock.message };
  const blocked = parseRecordInUseResponse(json);
  if (blocked) return { ok: false, kind: 'in_use', message: blocked.usageText };
  if (!res.ok) {
    const serverMsg = typeof json?.error === 'string' ? json.error.trim() : '';
    return { ok: false, kind: 'error', message: serverMsg || fallbackMessage, ...(code ? { code } : {}) };
  }
  return { ok: true };
}

/** Tira da lista as linhas excluídas (por id). Devolve a mesma referência se nada mudou. */
export function removeRowsById<T extends { id: string }>(rows: T[], ids: string[]): T[] {
  if (!ids.length) return rows;
  const gone = new Set(ids);
  return rows.some((r) => gone.has(r.id)) ? rows.filter((r) => !gone.has(r.id)) : rows;
}

/** Tira a proposta da página visível do modo tabela e ajusta o total. */
export function removeProposalFromListPage(page: ProposalListSnapshot | null, id: string): ProposalListSnapshot | null {
  if (!page) return page;
  const data = removeRowsById(page.data, [id]);
  if (data === page.data) return page;
  return {
    ...page,
    data,
    total: Math.max(0, page.total - 1),
    counts: { ...page.counts, TODOS: Math.max(0, page.counts.TODOS - 1) },
  };
}

/**
 * Gravações "pendentes" (salvas nesta sessão e ainda não vistas no GET) reinjetam a linha na lista.
 * Ao excluir, a pendência da proposta tem que sair junto, senão a linha volta.
 */
export function dropPendingProposal(pending: ErpCommercialProposal[], id: string): ErpCommercialProposal[] {
  return removeRowsById(pending, [id]);
}

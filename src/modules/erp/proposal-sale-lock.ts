/**
 * Trava de exclusao: proposta/orcamento que ja gerou venda (salesOrder) nao pode ser excluida.
 * Detecta pelo vinculo salesOrder.proposalId (gravado pelo "Gerar venda") === id ou codigo da proposta.
 */

export const PROPOSAL_HAS_SALE_CODE = 'PROPOSAL_HAS_SALE' as const;

export type ProposalSaleRef = { id?: string | null; code?: string | null };
export type SaleLinkRow = { id?: string | null; code?: string | null; proposalId?: string | null };

const norm = (v: unknown): string => String(v ?? '').trim().toLowerCase();

/** Vendas ligadas a proposta (por id ou codigo da proposta). */
export function findSalesForProposal<T extends SaleLinkRow>(
  proposal: ProposalSaleRef,
  salesOrders: ReadonlyArray<T | null | undefined> | null | undefined
): T[] {
  const keys = new Set([norm(proposal.id), norm(proposal.code)].filter(Boolean));
  if (!keys.size) return [];
  return (salesOrders || []).filter((s): s is T => Boolean(s) && keys.has(norm(s!.proposalId)));
}

export function proposalHasSale(
  proposal: ProposalSaleRef,
  salesOrders: ReadonlyArray<SaleLinkRow | null | undefined> | null | undefined
): boolean {
  return findSalesForProposal(proposal, salesOrders).length > 0;
}

export function proposalHasSaleMessage(proposal: ProposalSaleRef, sales: ReadonlyArray<SaleLinkRow>): string {
  const label = String(proposal.code || proposal.id || '').trim();
  const codes = sales.map((s) => String(s.code || s.id || '').trim()).filter(Boolean);
  const venda = codes.length
    ? codes.length === 1
      ? `a venda ${codes[0]}`
      : `as vendas ${codes.join(', ')}`
    : 'uma venda';
  return `Não é possível excluir a proposta${label ? ` ${label}` : ''}: já existe ${venda} emitida a partir dela.`;
}

export function proposalHasSaleBody(proposal: ProposalSaleRef, sales: ReadonlyArray<SaleLinkRow>) {
  return {
    error: proposalHasSaleMessage(proposal, sales),
    code: PROPOSAL_HAS_SALE_CODE,
    saleIds: sales.map((s) => s.id).filter(Boolean),
  };
}

export function parseProposalHasSaleResponse(payload: unknown): { message: string } | null {
  if (!payload || typeof payload !== 'object') return null;
  const b = payload as { code?: string; error?: string };
  if (b.code !== PROPOSAL_HAS_SALE_CODE) return null;
  return { message: b.error || 'Não é possível excluir a proposta: já existe venda emitida a partir dela.' };
}

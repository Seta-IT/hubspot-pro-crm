// Utilitários comuns do módulo Estoque (erro tipado, gerador de id, limpeza de texto).
export type IdGen = (prefix: string) => string;

let seq = 0;
export const defaultIdGen: IdGen = (prefix) =>
  `${prefix}-${Date.now().toString(36)}-${(++seq).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export class EstoqueError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 400,
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
  }
}

export function cleanText(v: unknown, max: number): string {
  if (v === null || v === undefined) return '';
  if (typeof v !== 'string' && typeof v !== 'number') return '';
  return String(v).replace(/\s+/g, ' ').trim().slice(0, max);
}

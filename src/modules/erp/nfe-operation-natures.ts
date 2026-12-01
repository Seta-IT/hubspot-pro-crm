// Naturezas de operação da NF-e (padrão GestãoClick + as usuais da Seta).
// O formulário "Adicionar NF-e" usa esta lista no autocomplete; ao escolher,
// preenche CFOP (interno 5xxx / interestadual 6xxx) e a finalidade (finNFe).

export type NfeOperationNature = {
  id: string;
  /** Texto gravado em ide.natOp (máx. 60 caracteres). */
  label: string;
  cfopInternal: string;
  cfopInterstate: string;
  /** 1=Normal, 2=Complementar, 3=Ajuste, 4=Devolução, 5=Nota de crédito, 6=Nota de débito (TFinNFe). */
  finNFe: '1' | '2' | '3' | '4' | '5' | '6';
  /** 0=normal, 1=consumidor final. Ausente = não altera o campo. */
  indFinal?: '0' | '1';
};

export const DEFAULT_NFE_OPERATION_NATURES: NfeOperationNature[] = [
  {
    id: 'venda-mercadoria',
    label: 'VENDA DE MERCADORIA',
    cfopInternal: '5102',
    cfopInterstate: '6102',
    finNFe: '1',
    indFinal: '0',
  },
  {
    id: 'venda-consumidor-final',
    label: 'VENDA DE MERCADORIA A CONSUMIDOR FINAL',
    cfopInternal: '5102',
    cfopInterstate: '6102',
    finNFe: '1',
    indFinal: '1',
  },
  {
    id: 'remessa-locacao',
    label: 'REMESSA DE BEM POR CONTA DE CONTRATO DE LOCACAO',
    cfopInternal: '5908',
    cfopInterstate: '6908',
    finNFe: '1',
  },
  {
    id: 'remessa-conserto',
    label: 'REMESSA PARA CONSERTO',
    cfopInternal: '5915',
    cfopInterstate: '6915',
    finNFe: '1',
  },
  {
    id: 'remessa-bonificacao',
    label: 'REMESSA EM BONIFICACAO',
    cfopInternal: '5910',
    cfopInterstate: '6910',
    finNFe: '1',
  },
  {
    id: 'devolucao-mercadoria',
    label: 'DEVOLUCAO DE MERCADORIA',
    cfopInternal: '5202',
    cfopInterstate: '6202',
    finNFe: '4',
  },
  {
    id: 'outras-saidas',
    label: 'OUTRAS SAIDAS NAO ESPECIFICADAS',
    cfopInternal: '5949',
    cfopInterstate: '6949',
    finNFe: '1',
  },
];

function norm(s: unknown): string {
  return String(s ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function dottedCfop(cfop: string): string {
  const d = String(cfop || '').replace(/\D/g, '');
  return d.length === 4 ? `${d[0]}.${d.slice(1)}` : d;
}

export function natureSearchText(n: NfeOperationNature): string {
  return [
    n.label,
    n.cfopInternal,
    n.cfopInterstate,
    dottedCfop(n.cfopInternal),
    dottedCfop(n.cfopInterstate),
  ].join(' ');
}

export function natureListLabel(n: NfeOperationNature): string {
  return `${dottedCfop(n.cfopInternal)} / ${dottedCfop(n.cfopInterstate)}  ${n.label}`;
}

export function natureListSubtitle(n: NfeOperationNature): string {
  const fin =
    n.finNFe === '4'
      ? 'Finalidade: devolução'
      : n.finNFe === '1'
        ? 'Finalidade: normal'
        : n.finNFe === '5'
          ? 'Finalidade: nota de crédito'
          : n.finNFe === '6'
            ? 'Finalidade: nota de débito'
            : `Finalidade ${n.finNFe}`;
  const cons = n.indFinal === '1' ? ' · Consumidor final' : '';
  return `CFOP ${dottedCfop(n.cfopInternal)} (interna) / ${dottedCfop(n.cfopInterstate)} (interestadual) · ${fin}${cons}`;
}

/** Junta as padrão com eventuais naturezas cadastradas (por id ou label), sem duplicar. */
export function mergeOperationNatures(
  registered: NfeOperationNature[] | null | undefined,
  defaults: NfeOperationNature[] = DEFAULT_NFE_OPERATION_NATURES
): NfeOperationNature[] {
  const out: NfeOperationNature[] = [];
  const seen = new Set<string>();
  const push = (n: NfeOperationNature | null | undefined) => {
    if (!n || !n.label) return;
    const key = norm(n.label);
    if (seen.has(key)) return;
    seen.add(key);
    out.push({
      id: String(n.id || norm(n.label)).slice(0, 80),
      label: String(n.label).trim().toUpperCase().slice(0, 60),
      cfopInternal: String(n.cfopInternal || '').replace(/\D/g, '').slice(0, 4) || '5102',
      cfopInterstate: String(n.cfopInterstate || '').replace(/\D/g, '').slice(0, 4) || '6102',
      finNFe: n.finNFe === '2' || n.finNFe === '3' || n.finNFe === '4' || n.finNFe === '5' || n.finNFe === '6' ? n.finNFe : '1',
      ...(n.indFinal === '0' || n.indFinal === '1' ? { indFinal: n.indFinal } : {}),
    });
  };
  defaults.forEach(push);
  (registered || []).forEach(push);
  return out;
}

export function filterOperationNatures(query: string, natures: NfeOperationNature[]): NfeOperationNature[] {
  const q = norm(query);
  if (!q) return natures;
  const qd = q.replace(/\D/g, '');
  return natures.filter((n) => {
    const hay = norm(natureSearchText(n));
    if (hay.includes(q)) return true;
    if (qd.length >= 4 && (n.cfopInternal.includes(qd) || n.cfopInterstate.includes(qd) || hay.replace(/\D/g, '').includes(qd))) {
      return true;
    }
    return false;
  });
}

export function cfopForDestination(nature: NfeOperationNature, idDest: string): string {
  if (idDest === '2') return nature.cfopInterstate;
  return nature.cfopInternal;
}

export function findNatureByLabel(label: string, natures: NfeOperationNature[]): NfeOperationNature | null {
  const q = norm(label);
  if (!q) return null;
  return natures.find((n) => norm(n.label) === q) || null;
}

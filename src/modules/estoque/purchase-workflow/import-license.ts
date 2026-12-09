// Licença de Importação (LI): nº e órgão anuente informados pelo Marcéllo/despachante (nunca gerados).
import { EstoqueError, cleanText, defaultIdGen, type IdGen } from '../common';

export const IMPORT_LICENSE_STATUSES = ['A_REGISTRAR', 'REGISTRADA', 'EM_ANALISE', 'DEFERIDA', 'INDEFERIDA', 'VENCIDA', 'UTILIZADA'] as const;
export type ImportLicenseStatus = (typeof IMPORT_LICENSE_STATUSES)[number];

export const IMPORT_LICENSE_STATUS_LABELS: Readonly<Record<ImportLicenseStatus, string>> = Object.freeze({
  A_REGISTRAR: 'A registrar',
  REGISTRADA: 'Registrada',
  EM_ANALISE: 'Em análise',
  DEFERIDA: 'Deferida',
  INDEFERIDA: 'Indeferida',
  VENCIDA: 'Vencida',
  UTILIZADA: 'Utilizada',
});

export const IMPORT_LICENSE_TRANSITIONS: Readonly<Record<ImportLicenseStatus, readonly ImportLicenseStatus[]>> = Object.freeze({
  A_REGISTRAR: ['REGISTRADA'],
  REGISTRADA: ['EM_ANALISE', 'DEFERIDA', 'INDEFERIDA'],
  EM_ANALISE: ['DEFERIDA', 'INDEFERIDA'],
  DEFERIDA: ['UTILIZADA', 'VENCIDA'],
  INDEFERIDA: [],
  VENCIDA: [],
  UTILIZADA: [],
});

export interface ImportLicense {
  id: string;
  workflowId: string | null;
  liNumber: string | null;
  agency: string | null;
  status: ImportLicenseStatus;
  registeredAt: string | null;
  grantedAt: string | null;
  validUntil: string | null;
  ncms: string[];
  notes: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  version: number;
}

const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
const optDate = (v: unknown, label: string) => {
  if (v === null || v === undefined || v === '') return null;
  const s = cleanText(v, 10);
  if (!isDate(s)) throw new EstoqueError('LI_INVALID', `${label}: data inválida (AAAA-MM-DD).`, 400);
  return s;
};

export function isImportLicenseStatus(v: unknown): v is ImportLicenseStatus {
  return typeof v === 'string' && (IMPORT_LICENSE_STATUSES as readonly string[]).includes(v);
}

export function buildImportLicense(input: Record<string, unknown>, actor: string, opts: { workflowId: string | null; now?: string; idGen?: IdGen }): ImportLicense {
  const now = opts.now || new Date().toISOString();
  const ncms = Array.isArray(input.ncms) ? input.ncms.map((n) => cleanText(n, 10).replace(/\D/g, '')).filter((n) => n.length === 8) : [];
  const li: ImportLicense = {
    id: (opts.idGen || defaultIdGen)('li'),
    workflowId: opts.workflowId,
    liNumber: cleanText(input.liNumber, 30) || null,
    agency: cleanText(input.agency, 80) || null,
    status: 'A_REGISTRAR',
    registeredAt: null,
    grantedAt: null,
    validUntil: null,
    ncms,
    notes: cleanText(input.notes, 1000) || null,
    createdBy: actor,
    createdAt: now,
    updatedAt: now,
    version: 1,
  };
  return li;
}

export function updateImportLicense(li: ImportLicense, patch: Record<string, unknown>, now = new Date().toISOString()): ImportLicense {
  const next: ImportLicense = { ...li, updatedAt: now };
  if ('liNumber' in patch) next.liNumber = cleanText(patch.liNumber, 30) || null;
  if ('agency' in patch) next.agency = cleanText(patch.agency, 80) || null;
  if ('notes' in patch) next.notes = cleanText(patch.notes, 1000) || null;
  if ('registeredAt' in patch) next.registeredAt = optDate(patch.registeredAt, 'Registro');
  if ('grantedAt' in patch) next.grantedAt = optDate(patch.grantedAt, 'Deferimento');
  if ('validUntil' in patch) next.validUntil = optDate(patch.validUntil, 'Validade');
  if ('status' in patch) {
    const to = patch.status;
    if (!isImportLicenseStatus(to)) throw new EstoqueError('LI_INVALID', 'Status de LI inválido.', 400);
    if (to !== li.status && !IMPORT_LICENSE_TRANSITIONS[li.status].includes(to)) {
      throw new EstoqueError('LI_TRANSITION_NOT_ALLOWED', `LI não pode ir de ${IMPORT_LICENSE_STATUS_LABELS[li.status]} para ${IMPORT_LICENSE_STATUS_LABELS[to]}.`, 409);
    }
    next.status = to;
  }
  if (next.status !== 'A_REGISTRAR' && !next.liNumber) throw new EstoqueError('LI_NUMBER_REQUIRED', 'Informe o nº da LI (Siscomex/despachante).', 400);
  if (next.status === 'DEFERIDA' && !next.validUntil) throw new EstoqueError('LI_VALIDITY_REQUIRED', 'LI deferida precisa da validade.', 400);
  return next;
}

export interface ImportLicenseAlert {
  licenseId: string;
  level: 'VENCIDA' | 'D7' | 'D15' | 'D30';
  daysLeft: number;
}

/** Alertas 30/15/7 dias antes do vencimento (só LI deferida, ainda não utilizada). */
export function importLicenseAlert(li: ImportLicense, today: string): ImportLicenseAlert | null {
  if (li.status !== 'DEFERIDA' || !li.validUntil) return null;
  const daysLeft = Math.round((Date.parse(li.validUntil) - Date.parse(today.slice(0, 10))) / 86400000);
  if (daysLeft < 0) return { licenseId: li.id, level: 'VENCIDA', daysLeft };
  if (daysLeft <= 7) return { licenseId: li.id, level: 'D7', daysLeft };
  if (daysLeft <= 15) return { licenseId: li.id, level: 'D15', daysLeft };
  if (daysLeft <= 30) return { licenseId: li.id, level: 'D30', daysLeft };
  return null;
}

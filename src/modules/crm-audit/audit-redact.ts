// ============================================================================
// STI-hub — mascaramento de dados de terceiros no histórico de auditoria (MERGE).
// Puro (sem React, sem rede): usado pelo servidor (GET /api/data-health/audit) e pela tela.
// O MERGE guarda CNPJ e e-mail do registro unificado, que pode ser de outra carteira:
// o histórico mostra só o suficiente para reconhecer (2 primeiros e 2 últimos dígitos).
// ============================================================================
import type { CrmRecordAuditEntry } from '../../db/types';

// CNPJ 12.345.678/0001-90 vira 12.xxx.xxx/xxxx-90 (x = asterisco). Vazio -> null. Fora do formato -> "***".
export function maskCnpjForAudit(v: unknown): string | null {
  const raw = String(v ?? '').trim();
  if (!raw) return null;
  const d = raw.replace(/\D/g, '');
  if (d.length !== 14) return '***';
  return `${d.slice(0, 2)}.***.***/****-${d.slice(12)}`;
}

/** "fulano@empresa.com" -> "f***@empresa.com". */
export function maskEmailForAuditHistory(v: unknown): string | null {
  const raw = String(v ?? '').trim().toLowerCase();
  if (!raw) return null;
  const at = raw.indexOf('@');
  if (at <= 0) return '***';
  return `${raw.slice(0, 1)}***@${raw.slice(at + 1)}`;
}

const CNPJ_KEYS = ['primaryCnpj', 'duplicateCnpj'] as const;
const EMAIL_KEYS = ['primaryEmail', 'duplicateEmail'] as const;

/** Cópia da entrada com CNPJ/e-mail do metadata mascarados (só MERGE tem esses campos). */
export function redactAuditEntryForDisplay(entry: CrmRecordAuditEntry): CrmRecordAuditEntry {
  if (!entry.metadata || typeof entry.metadata !== 'object') return entry;
  const meta: Record<string, unknown> = { ...entry.metadata };
  for (const k of CNPJ_KEYS) if (k in meta) meta[k] = maskCnpjForAudit(meta[k]);
  for (const k of EMAIL_KEYS) if (k in meta) meta[k] = maskEmailForAuditHistory(meta[k]);
  return { ...entry, metadata: meta };
}

// Chamadas das ações em massa às rotas de atualização/exclusão existentes (uma por registro).
// O servidor revalida RBAC, carteira e a trava DEAL_NOT_OWNER em cada chamada.
import { DEAL_NOT_OWNER_CODE, DEAL_NOT_OWNER_MESSAGE } from '../../lib/deal-owner-edit';

export async function crmRecordRequest(
  url: string,
  method: 'PATCH' | 'DELETE',
  body?: Record<string, unknown>,
  fetcher: typeof fetch = fetch
): Promise<{ ok: boolean; message?: string; code?: string }> {
  try {
    const res = await fetcher(url, {
      method,
      cache: 'no-store',
      credentials: 'same-origin',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.ok) return { ok: true };
    const json = (await res.json().catch(() => null)) as { error?: string; code?: string; usageText?: string } | null;
    if (json?.code === DEAL_NOT_OWNER_CODE) return { ok: false, code: DEAL_NOT_OWNER_CODE, message: DEAL_NOT_OWNER_MESSAGE };
    if (res.status === 403 && json?.code === 'CRM_ITEM_FORBIDDEN') {
      return { ok: false, code: json.code, message: json.error || 'Seu perfil não tem permissão para esta ação.' };
    }
    return { ok: false, code: json?.code, message: json?.usageText || json?.error || 'Falha (' + res.status + ').' };
  } catch {
    return { ok: false, message: 'Sem conexão com o servidor.' };
  }
}

export function downloadTextFile(filename: string, text: string, type = 'text/csv;charset=utf-8') {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

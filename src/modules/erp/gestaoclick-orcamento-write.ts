// Escrita de orçamentos no GestãoClick (STI-hub → GC).
// O cliente de leitura (gestaoclick-http.ts) continua só GET.
// Este módulo não é chamado nos testes: NODE_ENV=test e node --test recusam a rede.

import { getEffectiveGestaoClickCredentials } from './gestaoclick-client';

export interface GcOrcamentoWriteRequest {
  method: 'POST' | 'PUT';
  path: string;
  body: Record<string, unknown>;
}

export interface GcOrcamentoWriteResult {
  ok: boolean;
  status: number;
  id?: string;
  codigo?: string;
  message: string;
}

/**
 * Chave mestra da exportação STI-hub → GestãoClick. Desligada por padrão: só liga com
 * GC_PROPOSAL_EXPORT_ENABLED=1 ou true. Desligada, nada é enfileirado, marcado, enviado ou repetido,
 * mesmo com as credenciais do GestãoClick presentes.
 */
export function gcProposalExportEnabled(): boolean {
  return ['1', 'true'].includes((process.env.GC_PROPOSAL_EXPORT_ENABLED ?? '').trim().toLowerCase());
}

export function gcExportNetworkBlocked(): boolean {
  if (process.env.NODE_ENV === 'test') return true;
  if (process.execArgv.some((arg) => arg.includes('test'))) return true;
  if (process.argv.some((arg) => arg.includes('--test'))) return true;
  return false;
}

function readId(json: unknown): string {
  if (!json || typeof json !== 'object') return '';
  const rec = json as Record<string, unknown>;
  const data = rec.data && typeof rec.data === 'object' ? (rec.data as Record<string, unknown>) : null;
  const nested = data?.orcamento && typeof data.orcamento === 'object' ? (data.orcamento as Record<string, unknown>) : null;
  const id = data?.id ?? nested?.id ?? rec.id;
  return id == null ? '' : String(id).trim();
}

function readCodigo(json: unknown): string {
  if (!json || typeof json !== 'object') return '';
  const rec = json as Record<string, unknown>;
  const data = rec.data && typeof rec.data === 'object' ? (rec.data as Record<string, unknown>) : null;
  const nested = data?.orcamento && typeof data.orcamento === 'object' ? (data.orcamento as Record<string, unknown>) : null;
  const codigo = data?.codigo ?? nested?.codigo ?? rec.codigo;
  return codigo == null ? '' : String(codigo).trim();
}

function readMessage(json: unknown, fallback: string): string {
  if (!json || typeof json !== 'object') return fallback;
  const rec = json as Record<string, unknown>;
  const msg = rec.message || rec.error || rec.mensagem;
  return msg == null ? fallback : String(msg);
}

export function assertGcApiHttps(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('GESTAOCLICK_API_URL inválida');
  }
  if (parsed.protocol !== 'https:') throw new Error('GESTAOCLICK_API_URL precisa ser https');
}

/** POST/PUT /orcamentos. Sem credencial ou em teste, não há chamada de rede. */
export async function postOrPutGestaoClickOrcamento(
  req: GcOrcamentoWriteRequest
): Promise<GcOrcamentoWriteResult> {
  if (!gcProposalExportEnabled()) {
    return { ok: false, status: 0, message: 'Exportação de propostas ao GestãoClick desligada (GC_PROPOSAL_EXPORT_ENABLED). Nada foi enviado.' };
  }
  const creds = getEffectiveGestaoClickCredentials();
  if (!creds?.accessToken || !creds.secretAccessToken) {
    return {
      ok: false,
      status: 0,
      message: 'Credenciais do GestãoClick ausentes (GESTAOCLICK_ACCESS_TOKEN / GESTAOCLICK_SECRET_ACCESS_TOKEN). Nada foi enviado.',
    };
  }
  const base = (creds.apiBaseUrl || 'https://api.gestaoclick.com/api').replace(/\/+$/, '');
  try {
    assertGcApiHttps(base);
  } catch (err) {
    return { ok: false, status: 0, message: err instanceof Error ? err.message : 'GESTAOCLICK_API_URL precisa ser https' };
  }
  if (gcExportNetworkBlocked()) {
    return { ok: false, status: 0, message: 'Exportação ao GestãoClick não chama a rede nos testes.' };
  }
  const path = req.path.startsWith('/') ? req.path : `/${req.path}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8500);
  try {
    const res = await fetch(`${base}${path}`, {
      method: req.method,
      headers: {
        'access-token': creds.accessToken,
        'secret-access-token': creds.secretAccessToken,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(req.body),
      signal: controller.signal,
    });
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    const id = readId(json);
    const codigo = readCodigo(json);
    return {
      ok: res.ok,
      status: res.status,
      ...(id ? { id } : {}),
      ...(codigo ? { codigo } : {}),
      message: readMessage(json, res.ok ? 'ok' : `HTTP ${res.status}`),
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'falha de rede';
    return { ok: false, status: 0, message };
  } finally {
    clearTimeout(timer);
  }
}

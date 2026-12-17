'use client';

// Configurações > Integrações: conexões do STI-hub com outros apps e o status de cada uma.
// Os dados vêm de GET /api/admin/integrations (só "configurado ou não", contagens e datas,
// nunca segredos). As chaves de API do MCP são contadas a partir de /api/iam/integration-keys.

import React, { useCallback, useEffect, useState } from 'react';
import { ArrowRight, Plug, RefreshCw } from 'lucide-react';
import type { ConnectionState, ConnectionStatus } from '../../modules/integration/connections-status';

const STATE_PILL: Record<ConnectionState, { label: string; cls: string; dot: string }> = {
  CONECTADO: { label: 'Conectado', cls: 'bg-emerald-50 text-emerald-800 border-emerald-200', dot: 'bg-emerald-500' },
  PARCIAL: { label: 'Parcial', cls: 'bg-amber-50 text-amber-800 border-amber-200', dot: 'bg-amber-500' },
  ATENCAO: { label: 'Atenção', cls: 'bg-rose-50 text-rose-800 border-rose-200', dot: 'bg-rose-500' },
  DISPONIVEL: { label: 'Disponível', cls: 'bg-blue-50 text-[#1e3a6e] border-blue-200', dot: 'bg-[#1e3a6e]' },
  DESLIGADO: { label: 'Não configurado', cls: 'bg-slate-50 text-slate-600 border-slate-200', dot: 'bg-slate-400' },
};

interface KeySummary {
  active: number;
  lastUsedAt: string | null;
  /** Apps ligados por login OAuth (Claude, ChatGPT), de /api/iam/integration-keys/connected-apps. */
  connectedApps?: number | null;
}

/** Aplica ao cartão do MCP as contagens reais de chaves. Sem acesso às chaves, mantém o cartão como veio. */
export function withMcpKeySummary(list: ConnectionStatus[], keys: KeySummary | null): ConnectionStatus[] {
  if (!keys) return list;
  return list.map((c) => {
    if (c.id !== 'MCP_API') return c;
    const last = keys.lastUsedAt ? new Date(keys.lastUsedAt) : null;
    const details = [
      { label: 'Chaves ativas', value: String(keys.active) },
      {
        label: 'Último uso',
        value: last && !Number.isNaN(last.getTime()) ? last.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : 'Nunca',
      },
    ];
    if (typeof keys.connectedApps === 'number') {
      details.push({ label: 'Aplicativos conectados', value: String(keys.connectedApps) });
    }
    const inUse = keys.active > 0 || (keys.connectedApps ?? 0) > 0;
    if (inUse && keys.active === 0) {
      return { ...c, state: 'CONECTADO', summary: 'Aplicativos conectados por login', details };
    }
    return inUse
      ? { ...c, state: 'CONECTADO', summary: keys.active === 1 ? '1 chave ativa' : `${keys.active} chaves ativas`, details }
      : { ...c, state: 'PARCIAL', summary: 'Nenhuma chave ativa', details };
  });
}

export default function IntegrationsPanel({ onOpenSettingsItem }: { onOpenSettingsItem?: (itemId: string) => void }) {
  const [items, setItems] = useState<ConnectionStatus[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [res, keysRes, appsRes] = await Promise.all([
        fetch('/api/admin/integrations', { cache: 'no-store' }),
        fetch('/api/iam/integration-keys', { cache: 'no-store' }).catch(() => null),
        fetch('/api/iam/integration-keys/connected-apps', { cache: 'no-store' }).catch(() => null),
      ]);
      const json = await res.json().catch(() => null);
      if (!res.ok || !Array.isArray(json?.data)) {
        setError(json?.error || 'Não foi possível carregar as integrações.');
        setItems(null);
        return;
      }
      let keys: KeySummary | null = null;
      if (keysRes && keysRes.ok) {
        const kj = await keysRes.json().catch(() => null);
        if (Array.isArray(kj?.data)) {
          const active = kj.data.filter((k: { status?: string }) => k.status === 'ACTIVE');
          const lastUsedAt =
            active
              .map((k: { lastUsedAt?: string | null }) => k.lastUsedAt || '')
              .filter(Boolean)
              .sort()
              .pop() || null;
          let connectedApps: number | null = null;
          if (appsRes && appsRes.ok) {
            const aj = await appsRes.json().catch(() => null);
            if (Array.isArray(aj?.data)) connectedApps = aj.data.length;
          }
          keys = { active: active.length, lastUsedAt, connectedApps };
        }
      }
      setItems(withMcpKeySummary(json.data as ConnectionStatus[], keys));
    } catch {
      setError('Não foi possível carregar as integrações.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs space-y-4 text-xs" data-testid="integracoes-painel">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
        <div>
          <h3 className="text-base font-semibold text-slate-900">Integrações</h3>
          <p className="text-slate-500 mt-0.5">Conexões do STI-hub com outros aplicativos.</p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-200 bg-white hover:bg-slate-50 font-semibold text-slate-700 cursor-pointer disabled:opacity-60"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Atualizar
        </button>
      </div>

      {error && <div className="p-3 rounded-lg border border-rose-200 bg-rose-50 text-rose-800 font-semibold">{error}</div>}

      {!items && !error && <div className="p-6 text-center text-slate-500">Carregando…</div>}

      {items && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
          {items.map((c) => {
            const pill = STATE_PILL[c.state];
            return (
              <div
                key={c.id}
                data-testid={`integracao-${c.id}`}
                className="p-4 rounded-xl border border-slate-200 bg-white flex flex-col gap-3"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <div className="w-8 h-8 rounded-lg bg-slate-100 flex items-center justify-center shrink-0">
                      <Plug className="w-4 h-4 text-[#1e3a6e]" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-slate-900">{c.name}</div>
                      <p className="text-slate-500 mt-0.5">{c.description}</p>
                    </div>
                  </div>
                  <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border font-semibold shrink-0 ${pill.cls}`}>
                    <span className={`w-1.5 h-1.5 rounded-full ${pill.dot}`} />
                    {pill.label}
                  </span>
                </div>

                <div className="text-slate-700 font-semibold">{c.summary}</div>

                {c.details.length > 0 && (
                  <dl className="grid grid-cols-2 gap-x-3 gap-y-1">
                    {c.details.map((d) => (
                      <React.Fragment key={d.label}>
                        <dt className="text-slate-500">{d.label}</dt>
                        <dd className="text-slate-800 font-semibold truncate" title={d.value}>
                          {d.value}
                        </dd>
                      </React.Fragment>
                    ))}
                  </dl>
                )}

                <div className="mt-auto flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
                  <span className="text-slate-500">{c.manageHint || ''}</span>
                  {c.manageSettingsItemId && onOpenSettingsItem && (
                    <button
                      type="button"
                      onClick={() => onOpenSettingsItem(c.manageSettingsItemId as string)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-200 bg-white hover:bg-slate-50 font-semibold text-[#1e3a6e] cursor-pointer"
                    >
                      Gerenciar
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

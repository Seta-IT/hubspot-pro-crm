'use client';

// Configuracoes > Aplicativos conectados.
// Lista os aplicativos ligados ao STI-hub por login OAuth (Claude, ChatGPT, Cursor...) e
// permite desconectar: revoga todos os tokens daquela conexao (cliente + usuario) na hora.

import React, { useCallback, useEffect, useState } from 'react';
import { AppWindow, RefreshCw, Unplug } from 'lucide-react';
import type { StiHubUserRecord } from '../../db/types';

export interface ConnectedApp {
  clientId: string;
  clientName: string;
  redirectHosts: string[];
  clientRevoked: boolean;
  userId: string;
  scopes: string[];
  portfolioScope: string;
  connectedAt: string;
  lastActivityAt: string;
  activeTokens: number;
}

function fmtDateTime(iso: string | null): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  return d.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/** Nome amigavel a partir do host de retorno do cliente (o nome do DCR e escolhido pelo proprio app). */
export function appLabel(app: Pick<ConnectedApp, 'clientName' | 'redirectHosts'>): string {
  const h = app.redirectHosts.join(' ');
  if (/claude\.(ai|com)/.test(h)) return 'Claude';
  if (/chatgpt\.com|openai\.com/.test(h)) return 'ChatGPT';
  if (/cursor\.com/.test(h)) return 'Cursor';
  return app.clientName;
}

export default function ConnectedAppsPanel({
  users,
  onShowToast,
  onOpenApiKeys,
}: {
  users: StiHubUserRecord[];
  onShowToast: (msg: string) => void;
  onOpenApiKeys?: () => void;
}) {
  const [apps, setApps] = useState<ConnectedApp[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [confirmKey, setConfirmKey] = useState<string | null>(null);

  const userName = (id: string) => users.find((u) => u.id === id)?.name || id;

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/iam/integration-keys/connected-apps', { cache: 'no-store' });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(res.status === 503 ? 'O banco das integrações não está disponível nesta instalação.' : json?.detail || json?.title || 'Não foi possível carregar os aplicativos.');
        setApps([]);
        return;
      }
      setApps(Array.isArray(json?.data) ? json.data : []);
    } catch {
      setError('Falha de rede ao carregar os aplicativos.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const disconnect = async (app: ConnectedApp) => {
    try {
      const res = await fetch(
        `/api/iam/integration-keys/connected-apps/${encodeURIComponent(app.clientId)}/${encodeURIComponent(app.userId)}/revoke`,
        { method: 'POST' }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        onShowToast(json?.detail || json?.title || 'Não foi possível desconectar.');
        return;
      }
      onShowToast(`${appLabel(app)} desconectado de ${userName(app.userId)}.`);
      setConfirmKey(null);
      await load();
    } catch {
      onShowToast('Falha de rede ao desconectar.');
    }
  };

  return (
    <div className="space-y-5 text-xs" data-testid="connected-apps-panel">
      <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <AppWindow className="w-5 h-5 text-[#1e3a6e] mt-0.5 shrink-0" />
            <div>
              <h3 className="text-base font-semibold text-slate-900">Aplicativos conectados</h3>
              <p className="text-slate-600 mt-1">
                Assistentes e aplicativos que entraram no STI-hub pelo login de um usuário (Claude, ChatGPT, Cursor). Cada um só
                faz o que o usuário pode fazer. Ao desconectar, o acesso cai na hora e o app precisa de um novo login.
              </p>
              {onOpenApiKeys && (
                <button type="button" onClick={onOpenApiKeys} className="mt-1 font-semibold text-[#1e3a6e] hover:underline cursor-pointer">
                  Conexões por chave ficam em API e MCP
                </button>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 hover:bg-slate-50 font-semibold text-slate-700 cursor-pointer shrink-0"
          >
            <RefreshCw className="w-3 h-3" />
            Atualizar
          </button>
        </div>

        {loading && <div className="text-slate-500">Carregando...</div>}
        {error && <div className="rounded-md border border-red-200 bg-red-50 text-red-700 p-2.5">{error}</div>}
        {!loading && !error && apps.length === 0 && (
          <div className="text-slate-500" data-testid="connected-apps-empty">
            Nenhum aplicativo conectado no momento.
          </div>
        )}
        {apps.length > 0 && (
          <div className="overflow-x-auto border border-slate-200 rounded-md">
            <table className="w-full text-left" data-testid="connected-apps-table">
              <thead className="bg-slate-50 text-[10px] uppercase text-slate-500">
                <tr>
                  <th className="py-2 px-2.5">Aplicativo</th>
                  <th className="py-2 px-2.5">Usuário</th>
                  <th className="py-2 px-2.5">Permissões</th>
                  <th className="py-2 px-2.5">Conectado em</th>
                  <th className="py-2 px-2.5">Última atividade</th>
                  <th className="py-2 px-2.5" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {apps.map((a) => {
                  const key = `${a.clientId}|${a.userId}`;
                  const writes = a.scopes.filter((s) => /:write$/.test(s)).length;
                  return (
                    <tr key={key} className="align-top">
                      <td className="py-2 px-2.5">
                        <div className="font-semibold text-slate-900">{appLabel(a)}</div>
                        <div className="text-[10px] text-slate-500">{a.redirectHosts.join(', ') || a.clientName}</div>
                      </td>
                      <td className="py-2 px-2.5 text-slate-700">
                        {userName(a.userId)}
                        <div className="text-[10px] text-slate-500">{a.portfolioScope === 'TODOS' ? 'Todos os registros' : 'Só os dele'}</div>
                      </td>
                      <td className="py-2 px-2.5 text-slate-700" title={a.scopes.join('\n')}>
                        {a.scopes.length} {writes > 0 ? `(${writes} de escrita)` : '(só leitura)'}
                      </td>
                      <td className="py-2 px-2.5 text-slate-700">{fmtDateTime(a.connectedAt)}</td>
                      <td className="py-2 px-2.5 text-slate-700">{fmtDateTime(a.lastActivityAt)}</td>
                      <td className="py-2 px-2.5 text-right whitespace-nowrap">
                        {confirmKey === key ? (
                          <span className="inline-flex gap-1">
                            <button
                              type="button"
                              onClick={() => void disconnect(a)}
                              className="px-2 py-1 rounded bg-red-600 text-white font-semibold hover:bg-red-700 cursor-pointer"
                              data-testid={`connected-app-confirm-${a.clientId}`}
                            >
                              Confirmar
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmKey(null)}
                              className="px-2 py-1 rounded border border-slate-200 font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                            >
                              Cancelar
                            </button>
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmKey(key)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-red-200 text-red-700 font-semibold hover:bg-red-50 cursor-pointer"
                            data-testid={`connected-app-disconnect-${a.clientId}`}
                          >
                            <Unplug className="w-3 h-3" />
                            Desconectar
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

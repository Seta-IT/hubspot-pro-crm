'use client';

// Configuracoes > MCP e chaves de API.
// Tela para o administrador criar chaves de integracao (stihub_int_...) e ligar o STI-hub
// a clientes MCP (Claude, ChatGPT, Claude Code, Cursor). Toda a regra fica no servidor
// (/api/iam/integration-keys): escopos limitados ao RBAC do dono, segredo exibido uma vez,
// so o hash e gravado. Escopos perigosos (Lote 3) nao sao oferecidos aqui.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Copy, KeyRound, Plug, RefreshCw, ShieldAlert, Trash2 } from 'lucide-react';
import {
  INTEGRATION_SCOPES,
  LOTE3_DANGEROUS_SCOPES,
  SCOPE_DESCRIPTIONS,
  moduleForScope,
  type IntegrationScope,
} from '../../modules/integration/scopes';
import type { StiHubUserRecord } from '../../db/types';

export interface McpIntegrationKey {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: string[];
  portfolioScope: 'PROPRIOS' | 'EQUIPE' | 'TODOS';
  moduleAccess: { crm: boolean; chamados: boolean; erp: boolean };
  ownerUserId: string;
  createdByUserId: string;
  expiresAt: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
  status: 'ACTIVE' | 'REVOKED' | 'EXPIRED';
}

/** Escopos que a tela oferece: todo o catalogo menos os perigosos (exclusao, envio, emissao...). */
export const MCP_UI_SCOPES: IntegrationScope[] = INTEGRATION_SCOPES.filter((s) => !LOTE3_DANGEROUS_SCOPES.has(s));

export function isWriteScope(scope: string): boolean {
  return /:write$/.test(scope);
}

export const MCP_SCOPE_GROUPS: Array<{ id: string; label: string; match: (s: string) => boolean }> = [
  { id: 'crm', label: 'CRM', match: (s) => s.startsWith('crm:') },
  { id: 'chamados', label: 'Chamados (Desk Service)', match: (s) => s.startsWith('tickets:') },
  { id: 'erp', label: 'ERP', match: (s) => s.startsWith('erp:') },
  { id: 'api', label: 'API', match: (s) => s === 'openapi:read' },
];

export const MCP_PRESETS: Array<{ id: string; label: string; scopes: IntegrationScope[] }> = [
  {
    id: 'crm-read',
    label: 'CRM, só leitura',
    scopes: MCP_UI_SCOPES.filter((s) => s.startsWith('crm:') && s.endsWith(':read')),
  },
  {
    id: 'crm-full',
    label: 'CRM, leitura e escrita',
    scopes: MCP_UI_SCOPES.filter((s) => s.startsWith('crm:')),
  },
  {
    id: 'all-read',
    label: 'Tudo, só leitura',
    scopes: MCP_UI_SCOPES.filter((s) => s.endsWith(':read')),
  },
];

/** Modulos que a chave precisa ligar, derivados dos escopos escolhidos. */
export function moduleAccessForScopes(scopes: string[]): { crm: boolean; chamados: boolean; erp: boolean } {
  const out = { crm: false, chamados: false, erp: false };
  for (const s of scopes) {
    const mod = moduleForScope(s as IntegrationScope);
    if (mod) out[mod] = true;
  }
  return out;
}

export function mcpEndpoint(origin: string): string {
  return `${origin.replace(/\/+$/, '')}/api/mcp`;
}

/** Trechos de configuracao prontos para copiar, a partir do endereco e (se houver) do segredo. */
export function mcpClientSnippets(origin: string, secret?: string | null) {
  const url = mcpEndpoint(origin);
  const token = secret || '<SUA_CHAVE_stihub_int>';
  return {
    url,
    claudeCode: `claude mcp add --transport http sti-hub ${url} --header "Authorization: Bearer ${token}"`,
    jsonConfig: JSON.stringify(
      { mcpServers: { 'sti-hub': { type: 'http', url, headers: { Authorization: `Bearer ${token}` } } } },
      null,
      2
    ),
    curlTest: `curl -s ${url} -H "Authorization: Bearer ${token}" -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`,
  };
}

const TTL_OPTIONS = [30, 90, 180, 365];

const STATUS_LABEL: Record<McpIntegrationKey['status'], { label: string; cls: string }> = {
  ACTIVE: { label: 'Ativa', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  REVOKED: { label: 'Revogada', cls: 'bg-slate-100 text-slate-500 border-slate-200' },
  EXPIRED: { label: 'Expirada', cls: 'bg-amber-50 text-amber-700 border-amber-200' },
};

function fmtDate(iso: string | null): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  return d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
}

function errorMessage(json: unknown, fallback: string): string {
  const j = (json || {}) as { detail?: string; title?: string; code?: string; invalid?: string[] };
  const base = j.detail || j.title || fallback;
  return j.invalid && j.invalid.length ? `${base} (${j.invalid.join(', ')})` : base;
}

function CopyBox({ label, value, testId, onCopied }: { label: string; value: string; testId?: string; onCopied: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-semibold text-slate-600">{label}</span>
        <button
          type="button"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(value);
              setCopied(true);
              onCopied();
              setTimeout(() => setCopied(false), 1500);
            } catch {
              /* sem permissao de area de transferencia: o texto continua selecionavel */
            }
          }}
          className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#1e3a6e] hover:underline cursor-pointer"
        >
          {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
          {copied ? 'Copiado' : 'Copiar'}
        </button>
      </div>
      <pre
        data-testid={testId}
        className="text-[11px] bg-slate-900 text-slate-100 rounded-md p-2.5 overflow-x-auto whitespace-pre-wrap break-all select-all"
      >
        {value}
      </pre>
    </div>
  );
}

export default function McpIntegrationsPanel({
  users,
  activeUser,
  onShowToast,
}: {
  users: StiHubUserRecord[];
  activeUser?: StiHubUserRecord | null;
  onShowToast: (msg: string) => void;
}) {
  const [origin, setOrigin] = useState('https://sti-hub.setatelecom.com.br');
  const [keys, setKeys] = useState<McpIntegrationKey[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [showRevoked, setShowRevoked] = useState(false);

  const [name, setName] = useState('');
  const [ownerUserId, setOwnerUserId] = useState<string>(activeUser?.id || '');
  const [portfolio, setPortfolio] = useState<'PROPRIOS' | 'TODOS'>('PROPRIOS');
  const [ttlDays, setTtlDays] = useState(90);
  const [selected, setSelected] = useState<Set<string>>(new Set(MCP_PRESETS[0].scopes));
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ key: McpIntegrationKey; secret: string } | null>(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window !== 'undefined' && window.location?.origin) setOrigin(window.location.origin);
  }, []);

  const activeUsers = useMemo(() => users.filter((u) => u.active), [users]);
  const userName = useCallback(
    (id: string) => users.find((u) => u.id === id)?.name || id,
    [users]
  );

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch('/api/iam/integration-keys', { cache: 'no-store' });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setLoadError(
          res.status === 503
            ? 'O banco das integrações não está disponível nesta instalação.'
            : errorMessage(json, 'Não foi possível carregar as chaves.')
        );
        setKeys([]);
        return;
      }
      setKeys(Array.isArray(json?.data) ? json.data : []);
    } catch {
      setLoadError('Falha de rede ao carregar as chaves.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const toggleScope = (s: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(s)) next.delete(s);
      else next.add(s);
      return next;
    });
  };

  const handleCreate = async () => {
    setCreateError(null);
    if (!name.trim()) {
      setCreateError('Dê um nome para a chave (ex.: "Claude do Marcelo").');
      return;
    }
    if (selected.size === 0) {
      setCreateError('Escolha ao menos uma permissão.');
      return;
    }
    const scopes = MCP_UI_SCOPES.filter((s) => selected.has(s));
    setCreating(true);
    try {
      const res = await fetch('/api/iam/integration-keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          scopes,
          portfolioScope: portfolio,
          moduleAccess: moduleAccessForScopes(scopes),
          ...(ownerUserId ? { ownerUserId } : {}),
          expiresAt: new Date(Date.now() + ttlDays * 86_400_000 - 60_000).toISOString(),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.secret) {
        setCreateError(errorMessage(json, 'Não foi possível criar a chave.'));
        return;
      }
      setCreated({ key: json.data, secret: json.secret });
      setName('');
      onShowToast('Chave criada. Copie o segredo agora: ele não aparece de novo.');
      await load();
    } catch {
      setCreateError('Falha de rede ao criar a chave.');
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = async (id: string) => {
    try {
      const res = await fetch(`/api/iam/integration-keys/${encodeURIComponent(id)}/revoke`, { method: 'POST' });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        onShowToast(errorMessage(json, 'Não foi possível revogar a chave.'));
        return;
      }
      onShowToast('Chave revogada. Quem usava essa chave perde o acesso na hora.');
      setConfirmRevokeId(null);
      if (created?.key.id === id) setCreated(null);
      await load();
    } catch {
      onShowToast('Falha de rede ao revogar a chave.');
    }
  };

  const snippets = mcpClientSnippets(origin, created?.secret);
  const visibleKeys = keys.filter((k) => showRevoked || k.status === 'ACTIVE');
  const copied = () => onShowToast('Copiado.');

  return (
    <div className="space-y-5 text-xs" data-testid="mcp-integrations-panel">
      <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs space-y-4">
        <div className="flex items-start gap-3">
          <Plug className="w-5 h-5 text-[#1e3a6e] mt-0.5 shrink-0" />
          <div>
            <h3 className="text-base font-semibold text-slate-900">Conectar o STI-hub por MCP</h3>
            <p className="text-slate-600 mt-1">
              O STI-hub tem um servidor MCP. Com ele, o Claude, o ChatGPT e outros assistentes consultam e atualizam o CRM, os
              chamados e o ERP, sempre dentro das permissões do usuário.
            </p>
          </div>
        </div>
        <CopyBox label="Endereço do servidor MCP" value={snippets.url} testId="mcp-endpoint" onCopied={copied} />
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="rounded-lg border border-slate-200 p-3.5 space-y-1.5">
            <div className="font-semibold text-slate-900">Claude e ChatGPT (sem chave, com login)</div>
            <ol className="list-decimal pl-4 space-y-1 text-slate-600">
              <li>
                No Claude: Configurações, Conectores, Adicionar conector personalizado. No ChatGPT: Configurações, Aplicativos e conectores, Avançado, ligue o Modo desenvolvedor e clique em Criar (autenticação OAuth).
              </li>
              <li>Cole o endereço acima e salve.</li>
              <li>Clique em Conectar. O STI-hub abre, pede login com 2FA e mostra o que o assistente poderá fazer.</li>
            </ol>
            <p className="text-slate-500">
              O acesso segue o seu perfil. Para criar orçamentos, marque Orçamentos (escrita) no consentimento. Para cortar, desconecte no
              assistente ou em Aplicativos conectados.
            </p>
          </div>
          <div className="rounded-lg border border-slate-200 p-3.5 space-y-1.5">
            <div className="font-semibold text-slate-900">Claude Code, Cursor, n8n e scripts (com chave)</div>
            <p className="text-slate-600">
              Crie uma chave abaixo e use o segredo no cabeçalho <code className="font-mono">Authorization: Bearer</code>. A chave
              vale só para as permissões escolhidas e expira sozinha.
            </p>
          </div>
        </div>
      </div>

      {created && (
        <div className="bg-amber-50 rounded-xl border border-amber-300 p-5 space-y-3" data-testid="mcp-created-secret">
          <div className="flex items-start gap-2">
            <ShieldAlert className="w-4 h-4 text-amber-700 mt-0.5 shrink-0" />
            <div>
              <div className="font-semibold text-amber-900">Chave "{created.key.name}" criada</div>
              <p className="text-amber-800">
                Copie o segredo agora. Ele aparece só desta vez e o STI-hub não consegue mostrar de novo. Se perder, revogue e crie
                outra.
              </p>
            </div>
          </div>
          <CopyBox label="Segredo da chave" value={created.secret} testId="mcp-secret-value" onCopied={copied} />
          <CopyBox label="Claude Code (terminal)" value={snippets.claudeCode} onCopied={copied} />
          <CopyBox label="Configuração JSON (Cursor e outros clientes MCP)" value={snippets.jsonConfig} onCopied={copied} />
          <CopyBox label="Teste rápido (lista as ferramentas)" value={snippets.curlTest} onCopied={copied} />
          <button
            type="button"
            onClick={() => setCreated(null)}
            className="px-3 py-1.5 rounded-md border border-amber-300 bg-white text-amber-900 font-semibold hover:bg-amber-100 cursor-pointer"
          >
            Já copiei, fechar
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 2xl:grid-cols-12 gap-5">
        <div className="2xl:col-span-5 bg-white rounded-xl border border-slate-200 p-5 shadow-xs space-y-3.5">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-[#1e3a6e]" />
            <h3 className="text-sm font-semibold text-slate-900">Nova chave de integração</h3>
          </div>
          <label className="block space-y-1">
            <span className="font-semibold text-slate-700">Nome</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={120}
              placeholder="Ex.: Claude Code do Marcelo"
              className="w-full px-3 py-2 rounded-md border border-slate-200 focus:outline-none focus:ring-2 focus:ring-accent/30"
              data-testid="mcp-key-name"
            />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="font-semibold text-slate-700">Usuário dono</span>
              <select
                value={ownerUserId}
                onChange={(e) => setOwnerUserId(e.target.value)}
                className="w-full px-2 py-2 rounded-md border border-slate-200 bg-white"
                data-testid="mcp-key-owner"
              >
                {!activeUser && <option value="">Eu mesmo</option>}
                {activeUsers.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1">
              <span className="font-semibold text-slate-700">Validade</span>
              <select
                value={ttlDays}
                onChange={(e) => setTtlDays(Number(e.target.value))}
                className="w-full px-2 py-2 rounded-md border border-slate-200 bg-white"
              >
                {TTL_OPTIONS.map((d) => (
                  <option key={d} value={d}>
                    {d} dias
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="space-y-1">
            <span className="font-semibold text-slate-700">Carteira</span>
            <div className="flex gap-2">
              {(['PROPRIOS', 'TODOS'] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setPortfolio(p)}
                  className={`px-3 py-1.5 rounded-md border font-semibold cursor-pointer ${
                    portfolio === p ? 'bg-[#0d2b4e] text-white border-[#0d2b4e]' : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {p === 'PROPRIOS' ? 'Só os registros do dono' : 'Todos os registros'}
                </button>
              ))}
            </div>
            <p className="text-slate-500">Nunca passa da carteira do usuário dono.</p>
          </div>
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-700">Permissões ({selected.size})</span>
              <div className="flex flex-wrap gap-1">
                {MCP_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setSelected(new Set(p.scopes))}
                    className="px-2 py-1 rounded border border-slate-200 bg-slate-50 hover:bg-slate-100 text-[11px] font-semibold text-slate-700 cursor-pointer"
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="max-h-80 overflow-y-auto border border-slate-200 rounded-md divide-y divide-slate-100">
              {MCP_SCOPE_GROUPS.map((g) => {
                const scopes = MCP_UI_SCOPES.filter(g.match);
                if (!scopes.length) return null;
                return (
                  <div key={g.id} className="p-2 space-y-1">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">{g.label}</div>
                    {scopes.map((s) => (
                      <label key={s} className="flex items-start gap-2 py-0.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={selected.has(s)}
                          onChange={() => toggleScope(s)}
                          className="mt-0.5"
                          data-testid={`mcp-scope-${s}`}
                        />
                        <span>
                          <span className="font-mono text-[11px] text-slate-800">{s}</span>
                          {isWriteScope(s) && (
                            <span className="ml-1.5 px-1 rounded bg-red-50 text-red-700 border border-red-200 text-[10px] font-semibold">
                              escrita
                            </span>
                          )}
                          <span className="block text-slate-500">{SCOPE_DESCRIPTIONS[s]}</span>
                        </span>
                      </label>
                    ))}
                  </div>
                );
              })}
            </div>
            <p className="text-slate-500">
              Exclusão, mesclagem, envio de e-mail, emissão fiscal e baixa financeira não ficam disponíveis por chave nesta tela.
            </p>
          </div>
          {createError && (
            <div className="rounded-md border border-red-200 bg-red-50 text-red-700 p-2.5" data-testid="mcp-create-error">
              {createError}
            </div>
          )}
          <button
            type="button"
            onClick={handleCreate}
            disabled={creating}
            className="w-full px-3 py-2 rounded-md bg-[#0d2b4e] text-white font-semibold hover:bg-[#12385f] disabled:opacity-60 cursor-pointer"
            data-testid="mcp-key-create"
          >
            {creating ? 'Criando...' : 'Criar chave'}
          </button>
        </div>

        <div className="2xl:col-span-7 bg-white rounded-xl border border-slate-200 p-5 shadow-xs space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-slate-900">Chaves criadas</h3>
            <div className="flex items-center gap-3">
              <label className="inline-flex items-center gap-1.5 text-slate-600 cursor-pointer">
                <input type="checkbox" checked={showRevoked} onChange={(e) => setShowRevoked(e.target.checked)} />
                Mostrar revogadas e expiradas
              </label>
              <button
                type="button"
                onClick={() => void load()}
                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 hover:bg-slate-50 font-semibold text-slate-700 cursor-pointer"
              >
                <RefreshCw className="w-3 h-3" />
                Atualizar
              </button>
            </div>
          </div>
          {loading && <div className="text-slate-500">Carregando...</div>}
          {loadError && <div className="rounded-md border border-red-200 bg-red-50 text-red-700 p-2.5">{loadError}</div>}
          {!loading && !loadError && visibleKeys.length === 0 && (
            <div className="text-slate-500" data-testid="mcp-keys-empty">
              Nenhuma chave ativa ainda.
            </div>
          )}
          {visibleKeys.length > 0 && (
            <div className="overflow-x-auto border border-slate-200 rounded-md">
              <table className="w-full text-left" data-testid="mcp-keys-table">
                <thead className="bg-slate-50 text-[10px] uppercase text-slate-500">
                  <tr>
                    <th className="py-2 px-2.5">Nome</th>
                    <th className="py-2 px-2.5">Dono</th>
                    <th className="py-2 px-2.5">Permissões</th>
                    <th className="py-2 px-2.5">Último uso</th>
                    <th className="py-2 px-2.5">Expira</th>
                    <th className="py-2 px-2.5">Status</th>
                    <th className="py-2 px-2.5" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {visibleKeys.map((k) => {
                    const st = STATUS_LABEL[k.status] || STATUS_LABEL.ACTIVE;
                    const writes = k.scopes.filter(isWriteScope).length;
                    return (
                      <tr key={k.id} className="align-top">
                        <td className="py-2 px-2.5">
                          <div className="font-semibold text-slate-900">{k.name}</div>
                          <div className="font-mono text-[10px] text-slate-500">{k.keyPrefix}</div>
                        </td>
                        <td className="py-2 px-2.5 text-slate-700">
                          {userName(k.ownerUserId)}
                          <div className="text-[10px] text-slate-500">{k.portfolioScope === 'TODOS' ? 'Todos os registros' : 'Só os dele'}</div>
                        </td>
                        <td className="py-2 px-2.5 text-slate-700" title={k.scopes.join('\n')}>
                          {k.scopes.length} {writes > 0 ? `(${writes} de escrita)` : '(só leitura)'}
                        </td>
                        <td className="py-2 px-2.5 text-slate-700">{fmtDate(k.lastUsedAt)}</td>
                        <td className="py-2 px-2.5 text-slate-700">{fmtDate(k.expiresAt)}</td>
                        <td className="py-2 px-2.5">
                          <span className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${st.cls}`}>{st.label}</span>
                        </td>
                        <td className="py-2 px-2.5 text-right whitespace-nowrap">
                          {k.status === 'ACTIVE' &&
                            (confirmRevokeId === k.id ? (
                              <span className="inline-flex gap-1">
                                <button
                                  type="button"
                                  onClick={() => void handleRevoke(k.id)}
                                  className="px-2 py-1 rounded bg-red-600 text-white font-semibold hover:bg-red-700 cursor-pointer"
                                  data-testid={`mcp-revoke-confirm-${k.id}`}
                                >
                                  Confirmar
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmRevokeId(null)}
                                  className="px-2 py-1 rounded border border-slate-200 font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                                >
                                  Cancelar
                                </button>
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmRevokeId(k.id)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-red-200 text-red-700 font-semibold hover:bg-red-50 cursor-pointer"
                                data-testid={`mcp-revoke-${k.id}`}
                              >
                                <Trash2 className="w-3 h-3" />
                                Revogar
                              </button>
                            ))}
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
    </div>
  );
}

'use client';
// ============================================================================
// STI-hub — Sino de notificações do cabeçalho e caixa de entrada do usuário (18/12/2026).
// Cada usuário vê só as dele (GET /api/notificacoes, filtrado pela sessão no servidor).
// O contador é consultado a cada 60 s com a aba visível, e ao voltar para a aba.
// ============================================================================
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bell,
  BellOff,
  Briefcase,
  CheckCheck,
  CheckSquare,
  Circle,
  Eye,
  FileCheck2,
  Info,
  AtSign,
  LifeBuoy,
  Loader2,
  MessageSquare,
  Reply,
  Trash2,
} from 'lucide-react';

export type NotificationLinkTarget = { tipo: 'negocio' | 'contato' | 'empresa' | 'chamado' | 'proposta' | 'tarefa'; id: string };

interface NotificationItem {
  id: string;
  tipo: string;
  titulo: string;
  corpo: string;
  link: NotificationLinkTarget | null;
  atorNome: string | null;
  criadaEm: string;
  lidaEm: string | null;
}

type Filtro = 'nao_lidas' | 'todas';

const POLL_MS = 60_000;

const ICONE: Record<string, { Icon: React.ComponentType<{ className?: string }>; cor: string }> = {
  tarefa_atribuida: { Icon: CheckSquare, cor: 'bg-sky-50 text-sky-700' },
  negocio_atribuido: { Icon: Briefcase, cor: 'bg-indigo-50 text-indigo-700' },
  chamado_atribuido: { Icon: LifeBuoy, cor: 'bg-amber-50 text-amber-700' },
  chamado_resposta_cliente: { Icon: Reply, cor: 'bg-amber-50 text-amber-700' },
  proposta_visualizada: { Icon: Eye, cor: 'bg-teal-50 text-teal-700' },
  proposta_aceita: { Icon: FileCheck2, cor: 'bg-emerald-50 text-emerald-700' },
  mencao: { Icon: AtSign, cor: 'bg-violet-50 text-violet-700' },
  chat_mensagem: { Icon: MessageSquare, cor: 'bg-slate-100 text-slate-700' },
};

export function tempoRelativo(iso: string, agora = Date.now()): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const s = Math.max(0, Math.round((agora - t) / 1000));
  if (s < 60) return 'agora';
  const m = Math.round(s / 60);
  if (m < 60) return `há ${m} min`;
  const h = Math.round(m / 60);
  if (h < 24) return `há ${h} h`;
  const d = Math.round(h / 24);
  if (d === 1) return 'ontem';
  if (d < 7) return `há ${d} dias`;
  return new Date(t).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit' });
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    cache: 'no-store',
    credentials: 'same-origin',
    ...init,
    headers: { ...(init?.body ? { 'Content-Type': 'application/json' } : {}), ...(init?.headers || {}) },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}

export default function NotificationBell({ onOpenLink }: { onOpenLink?: (link: NotificationLinkTarget) => void }) {
  const [aberto, setAberto] = useState(false);
  const [naoLidas, setNaoLidas] = useState(0);
  const [filtro, setFiltro] = useState<Filtro>('nao_lidas');
  const [itens, setItens] = useState<NotificationItem[]>([]);
  const [proximo, setProximo] = useState<string | null>(null);
  const [carregando, setCarregando] = useState(false);
  const [erro, setErro] = useState(false);
  const raiz = useRef<HTMLDivElement>(null);

  const atualizarContagem = useCallback(async () => {
    try {
      const r = await api<{ naoLidas: number }>('/api/notificacoes/contagem');
      setNaoLidas(Math.max(0, Number(r.naoLidas) || 0));
    } catch {
      // sem sessão ou serviço fora: mantém o último número
    }
  }, []);

  const carregar = useCallback(async (f: Filtro, antes?: string | null) => {
    setCarregando(true);
    setErro(false);
    try {
      const qs = new URLSearchParams({ filtro: f, limite: '30' });
      if (antes) qs.set('antes', antes);
      const r = await api<{ data: NotificationItem[]; naoLidas: number; proximo: string | null }>(`/api/notificacoes?${qs}`);
      setItens((prev) => (antes ? [...prev, ...r.data] : r.data));
      setProximo(r.proximo);
      setNaoLidas(r.naoLidas);
    } catch {
      setErro(true);
    } finally {
      setCarregando(false);
    }
  }, []);

  // Contador: ao montar, a cada 60 s com a aba visível e ao voltar para a aba.
  useEffect(() => {
    void atualizarContagem();
    const tick = () => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') void atualizarContagem();
    };
    const id = setInterval(tick, POLL_MS);
    const onVis = () => {
      if (document.visibilityState === 'visible') void atualizarContagem();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [atualizarContagem]);

  useEffect(() => {
    if (aberto) void carregar(filtro);
  }, [aberto, filtro, carregar]);

  // Fecha ao clicar fora ou com Esc.
  useEffect(() => {
    if (!aberto) return;
    const onDown = (e: MouseEvent) => {
      if (raiz.current && !raiz.current.contains(e.target as Node)) setAberto(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAberto(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [aberto]);

  const marcar = async (n: NotificationItem, lida: boolean) => {
    setItens((prev) =>
      filtro === 'nao_lidas' && lida
        ? prev.filter((x) => x.id !== n.id)
        : prev.map((x) => (x.id === n.id ? { ...x, lidaEm: lida ? new Date().toISOString() : null } : x))
    );
    setNaoLidas((v) => Math.max(0, v + (lida ? (n.lidaEm ? 0 : -1) : n.lidaEm ? 1 : 0)));
    try {
      const r = await api<{ naoLidas: number }>(`/api/notificacoes/${encodeURIComponent(n.id)}`, { method: 'PATCH', body: JSON.stringify({ lida }) });
      setNaoLidas(r.naoLidas);
    } catch {
      void carregar(filtro);
    }
  };

  const apagar = async (n: NotificationItem) => {
    setItens((prev) => prev.filter((x) => x.id !== n.id));
    if (!n.lidaEm) setNaoLidas((v) => Math.max(0, v - 1));
    try {
      const r = await api<{ naoLidas: number }>(`/api/notificacoes/${encodeURIComponent(n.id)}`, { method: 'DELETE' });
      setNaoLidas(r.naoLidas);
    } catch {
      void carregar(filtro);
    }
  };

  const marcarTodas = async () => {
    setItens((prev) => (filtro === 'nao_lidas' ? [] : prev.map((x) => ({ ...x, lidaEm: x.lidaEm || new Date().toISOString() }))));
    setNaoLidas(0);
    try {
      await api('/api/notificacoes/lidas', { method: 'POST', body: '{}' });
    } catch {
      void carregar(filtro);
    }
  };

  const abrir = (n: NotificationItem) => {
    if (!n.lidaEm) void marcar(n, true);
    if (n.link && onOpenLink) {
      onOpenLink(n.link);
      setAberto(false);
    }
  };

  const rotuloContador = naoLidas > 99 ? '99+' : String(naoLidas);

  return (
    <div className="relative" ref={raiz}>
      <button
        type="button"
        data-testid="notification-bell"
        onClick={() => setAberto((v) => !v)}
        title={naoLidas ? `${naoLidas} notificações não lidas` : 'Notificações'}
        aria-label={naoLidas ? `Notificações, ${naoLidas} não lidas` : 'Notificações'}
        aria-expanded={aberto}
        className="relative p-1.5 rounded-[4px] bg-white/10 hover:bg-white/15 border border-white/20 text-white transition cursor-pointer"
      >
        <Bell className="w-3.5 h-3.5" />
        {naoLidas > 0 && (
          <span
            data-testid="notification-badge"
            className="absolute -top-1.5 -right-1.5 min-w-[16px] h-4 px-1 rounded-full bg-[#F2545B] text-white text-[10px] font-semibold leading-4 text-center ring-2 ring-[#213343]"
          >
            {rotuloContador}
          </span>
        )}
      </button>

      {aberto && (
        <div
          role="dialog"
          aria-label="Notificações"
          data-testid="notification-panel"
          className="absolute right-0 mt-1.5 w-[min(400px,calc(100vw-16px))] rounded-xl bg-white text-slate-800 border border-slate-200 shadow-2xl z-50 overflow-hidden text-xs"
        >
          <div className="px-4 pt-3 pb-2 flex items-center justify-between border-b border-slate-100">
            <div className="text-[14px] font-semibold text-slate-900">Notificações</div>
            <button
              type="button"
              onClick={() => void marcarTodas()}
              disabled={naoLidas === 0}
              className="inline-flex items-center gap-1 text-[12px] font-medium text-[#0B7BB8] hover:underline disabled:text-slate-400 disabled:no-underline disabled:cursor-default cursor-pointer"
            >
              <CheckCheck className="w-3.5 h-3.5" />
              Marcar todas como lidas
            </button>
          </div>
          <div className="px-4 flex gap-4 border-b border-slate-100" role="tablist">
            {([
              ['nao_lidas', `Não lidas${naoLidas ? ` (${rotuloContador})` : ''}`],
              ['todas', 'Todas'],
            ] as const).map(([id, rotulo]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={filtro === id}
                onClick={() => setFiltro(id)}
                className={`py-2 text-[12px] font-medium border-b-2 -mb-px cursor-pointer ${
                  filtro === id ? 'border-[#0B7BB8] text-slate-900' : 'border-transparent text-slate-500 hover:text-slate-800'
                }`}
              >
                {rotulo}
              </button>
            ))}
          </div>

          <div className="max-h-[min(480px,70vh)] overflow-y-auto">
            {erro && !itens.length ? (
              <div className="px-4 py-8 text-center text-slate-500">
                Não foi possível carregar as notificações.{' '}
                <button type="button" className="text-[#0B7BB8] hover:underline cursor-pointer" onClick={() => void carregar(filtro)}>
                  Tentar de novo
                </button>
              </div>
            ) : !itens.length && carregando ? (
              <div className="px-4 py-8 flex justify-center text-slate-400">
                <Loader2 className="w-4 h-4 animate-spin" />
              </div>
            ) : !itens.length ? (
              <div className="px-4 py-10 flex flex-col items-center text-center text-slate-500 gap-2">
                <BellOff className="w-6 h-6 text-slate-300" />
                <div className="text-[13px] font-medium text-slate-700">
                  {filtro === 'nao_lidas' ? 'Você está em dia' : 'Nenhuma notificação ainda'}
                </div>
                <div className="max-w-[280px]">
                  Avisamos aqui quando alguém atribuir uma tarefa, um negócio ou um chamado a você, mencionar você com @, ou quando um cliente abrir ou aceitar sua proposta.
                </div>
              </div>
            ) : (
              <ul>
                {itens.map((n) => {
                  const ic = ICONE[n.tipo] || { Icon: Info, cor: 'bg-slate-100 text-slate-600' };
                  const clicavel = Boolean(n.link && onOpenLink);
                  return (
                    <li key={n.id} className={`group relative border-b border-slate-100 last:border-b-0 ${n.lidaEm ? 'bg-white' : 'bg-[#F5FAFE]'}`}>
                      <button
                        type="button"
                        onClick={() => abrir(n)}
                        className={`w-full text-left px-4 py-3 pr-16 flex gap-3 ${clicavel ? 'hover:bg-slate-50 cursor-pointer' : 'cursor-default'}`}
                      >
                        <span className={`mt-0.5 w-7 h-7 rounded-full flex items-center justify-center shrink-0 ${ic.cor}`}>
                          <ic.Icon className="w-3.5 h-3.5" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className={`block text-[13px] leading-snug ${n.lidaEm ? 'text-slate-700' : 'text-slate-900 font-semibold'}`}>{n.titulo}</span>
                          {n.corpo && <span className="block mt-0.5 text-[12px] text-slate-500 line-clamp-2 break-words">{n.corpo}</span>}
                          <span className="block mt-1 text-[11px] text-slate-400">
                            {tempoRelativo(n.criadaEm)}
                            {n.atorNome ? ` · ${n.atorNome}` : ''}
                          </span>
                        </span>
                      </button>
                      {!n.lidaEm && <Circle aria-hidden className="absolute right-4 top-4 w-2 h-2 fill-[#0B7BB8] text-[#0B7BB8] group-hover:hidden" />}
                      <span className="absolute right-2 top-2.5 hidden group-hover:flex gap-0.5">
                        <button
                          type="button"
                          title={n.lidaEm ? 'Marcar como não lida' : 'Marcar como lida'}
                          onClick={() => void marcar(n, !n.lidaEm)}
                          className="p-1 rounded hover:bg-slate-200 text-slate-500 cursor-pointer"
                        >
                          {n.lidaEm ? <Circle className="w-3.5 h-3.5" /> : <CheckCheck className="w-3.5 h-3.5" />}
                        </button>
                        <button
                          type="button"
                          title="Apagar"
                          onClick={() => void apagar(n)}
                          className="p-1 rounded hover:bg-slate-200 text-slate-500 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </span>
                    </li>
                  );
                })}
                {proximo && (
                  <li className="px-4 py-2 text-center">
                    <button
                      type="button"
                      disabled={carregando}
                      onClick={() => void carregar(filtro, proximo)}
                      className="text-[12px] text-[#0B7BB8] hover:underline cursor-pointer disabled:text-slate-400"
                    >
                      {carregando ? 'Carregando…' : 'Ver mais antigas'}
                    </button>
                  </li>
                )}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

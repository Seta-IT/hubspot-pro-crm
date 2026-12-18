'use client';

// STI-hub — Chat interno da equipe (18/12/2026): botão "Chat" no cabeçalho, com contador de não
// lidas, e painel recolhível fixo à direita, disponível em todas as telas. Conversas diretas e em
// grupo entre usuários do STI-hub. Atualiza sozinho por consulta periódica (só com a aba visível).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Check, Loader2, LogOut, MessagesSquare, Search, Send, Users, X } from 'lucide-react';

type HeaderSystem = 'crm' | 'erp' | 'service';

const ACCENT: Record<HeaderSystem, { base: string; soft: string }> = {
  crm: { base: '#D9541E', soft: '#FDF1EC' },
  erp: { base: '#1E3A6E', soft: '#EEF2F9' },
  service: { base: '#047857', soft: '#ECFDF5' },
};

/** Evento compartilhado pelos painéis da direita: abrir um fecha o outro. */
export const PAINEL_DIREITO_EVENT = 'stihub:painel-direito';

const MAX_TEXTO = 4000;
const INTERVALO_FECHADO_MS = 30_000;
const INTERVALO_LISTA_MS = 10_000;
const INTERVALO_CONVERSA_MS = 3_000;

interface Pessoa {
  uid: string;
  nome: string;
}
interface Mensagem {
  id: string;
  seq: number;
  conversaId: string;
  autorUid: string;
  autorNome: string;
  texto: string;
  criadaEm: string;
}
interface Conversa {
  id: string;
  tipo: 'direta' | 'grupo';
  titulo: string;
  participantes: Pessoa[];
  ultimaMensagem: Mensagem | null;
  naoLidas: number;
  atualizadaEm: string;
}
interface Colega {
  id: string;
  nome: string;
  setor: string;
  cargo: string;
}

async function chamar(method: 'GET' | 'POST', url: string, body?: unknown): Promise<{ ok: boolean; status: number; data: any }> {
  try {
    const r = await fetch(url, {
      method,
      cache: 'no-store',
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = await r.json().catch(() => null);
    return { ok: r.ok, status: r.status, data };
  } catch {
    return { ok: false, status: 0, data: null };
  }
}

const dobrar = (v: string) => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

function iniciais(nome: string): string {
  const p = String(nome || '?').trim().split(/\s+/);
  return ((p[0]?.[0] || '?') + (p.length > 1 ? p[p.length - 1][0] : '')).toUpperCase();
}

function corAvatar(uid: string): string {
  const cores = ['#2563EB', '#7C3AED', '#0891B2', '#059669', '#CA8A04', '#DB2777', '#4F46E5', '#0D9488'];
  let h = 0;
  for (const ch of uid) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return cores[h % cores.length];
}

function Avatar({ uid, nome, grupo, tamanho = 32 }: { uid: string; nome: string; grupo?: boolean; tamanho?: number }) {
  return (
    <span
      aria-hidden="true"
      className="inline-flex shrink-0 items-center justify-center rounded-full text-white font-semibold"
      style={{ width: tamanho, height: tamanho, backgroundColor: grupo ? '#475569' : corAvatar(uid), fontSize: tamanho * 0.38 }}
    >
      {grupo ? <Users style={{ width: tamanho * 0.5, height: tamanho * 0.5 }} /> : iniciais(nome)}
    </span>
  );
}

function horaCurta(isoStr: string): string {
  const d = new Date(isoStr);
  const hoje = new Date();
  const ontem = new Date();
  ontem.setDate(hoje.getDate() - 1);
  if (d.toDateString() === hoje.toDateString()) return d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === ontem.toDateString()) return 'ontem';
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
}

function rotuloDia(isoStr: string): string {
  const d = new Date(isoStr);
  const hoje = new Date();
  const ontem = new Date();
  ontem.setDate(hoje.getDate() - 1);
  if (d.toDateString() === hoje.toDateString()) return 'Hoje';
  if (d.toDateString() === ontem.toDateString()) return 'Ontem';
  return d.toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long' });
}

function nomeDaConversa(c: Conversa, meuUid: string | null): string {
  if (c.tipo === 'grupo') return c.titulo || 'Grupo';
  const outro = c.participantes.find((p) => p.uid !== meuUid) || c.participantes[0];
  return outro?.nome || 'Conversa';
}

function useVisivel(): boolean {
  const [vis, setVis] = useState(true);
  useEffect(() => {
    const f = () => setVis(document.visibilityState !== 'hidden');
    f();
    document.addEventListener('visibilitychange', f);
    return () => document.removeEventListener('visibilitychange', f);
  }, []);
  return vis;
}

export default function ChatInternoPanel({ system = 'crm' }: { system?: HeaderSystem }) {
  const accent = ACCENT[system] || ACCENT.crm;
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<'lista' | 'nova' | 'conversa'>('lista');
  const [naoLidas, setNaoLidas] = useState(0);
  const [conversas, setConversas] = useState<Conversa[]>([]);
  const [colegas, setColegas] = useState<Colega[]>([]);
  const [busca, setBusca] = useState('');
  const [ativa, setAtiva] = useState<Conversa | null>(null);
  const [mensagens, setMensagens] = useState<Mensagem[]>([]);
  const [texto, setTexto] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [carregando, setCarregando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [selecionados, setSelecionados] = useState<string[]>([]);
  const [nomeGrupo, setNomeGrupo] = useState('');
  const visivel = useVisivel();
  const listaRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const ultimoSeq = useRef(0);
  const [meuUid, setMeuUid] = useState<string | null>(null);

  // ---- carregamentos ----
  const carregarResumo = useCallback(async () => {
    const r = await chamar('GET', '/api/chat-interno/resumo');
    if (r.ok && typeof r.data?.data?.naoLidas === 'number') {
      setNaoLidas(r.data.data.naoLidas);
      if (typeof r.data.data.uid === 'string') setMeuUid(r.data.data.uid);
    }
  }, []);

  const carregarConversas = useCallback(async () => {
    const r = await chamar('GET', '/api/chat-interno/conversas');
    if (r.ok && Array.isArray(r.data?.data)) {
      const lista: Conversa[] = r.data.data;
      setConversas(lista);
      setNaoLidas(lista.reduce((s, c) => s + (c.naoLidas || 0), 0));
    }
  }, []);

  const carregarColegas = useCallback(async () => {
    const r = await chamar('GET', '/api/chat-interno/diretorio');
    if (r.ok && Array.isArray(r.data?.data)) setColegas(r.data.data);
  }, []);

  const marcarLida = useCallback(async (conversaId: string, seq: number) => {
    if (!seq) return;
    await chamar('POST', `/api/chat-interno/conversas/${encodeURIComponent(conversaId)}/lida`, { ate: seq });
    setConversas((cs) => cs.map((c) => (c.id === conversaId ? { ...c, naoLidas: 0 } : c)));
  }, []);

  const rolarParaFim = () => setTimeout(() => listaRef.current?.scrollTo({ top: listaRef.current.scrollHeight }), 20);

  const abrirConversa = useCallback(
    async (c: Conversa) => {
      setAtiva(c);
      setView('conversa');
      setMensagens([]);
      setErro(null);
      ultimoSeq.current = 0;
      setCarregando(true);
      const r = await chamar('GET', `/api/chat-interno/conversas/${encodeURIComponent(c.id)}/mensagens?limite=100`);
      setCarregando(false);
      if (!r.ok || !Array.isArray(r.data?.data)) {
        setErro('Não foi possível abrir a conversa.');
        return;
      }
      const lista: Mensagem[] = r.data.data;
      setMensagens(lista);
      ultimoSeq.current = lista.length ? lista[lista.length - 1].seq : 0;
      rolarParaFim();
      void marcarLida(c.id, ultimoSeq.current);
      setNaoLidas((n) => Math.max(0, n - (c.naoLidas || 0)));
      setTimeout(() => inputRef.current?.focus(), 40);
    },
    [marcarLida],
  );

  const buscarNovas = useCallback(async () => {
    if (!ativa) return;
    const r = await chamar('GET', `/api/chat-interno/conversas/${encodeURIComponent(ativa.id)}/mensagens?depois=${ultimoSeq.current}`);
    if (!r.ok || !Array.isArray(r.data?.data) || r.data.data.length === 0) return;
    const novas: Mensagem[] = r.data.data;
    const perto = listaRef.current ? listaRef.current.scrollHeight - listaRef.current.scrollTop - listaRef.current.clientHeight < 120 : true;
    setMensagens((ms) => {
      const ids = new Set(ms.map((m) => m.id));
      return [...ms, ...novas.filter((m) => !ids.has(m.id))];
    });
    ultimoSeq.current = Math.max(ultimoSeq.current, novas[novas.length - 1].seq);
    if (perto) rolarParaFim();
    void marcarLida(ativa.id, ultimoSeq.current);
  }, [ativa, marcarLida]);

  // ---- ciclos de atualização ----
  useEffect(() => {
    if (!visivel) return;
    if (!open) {
      void carregarResumo();
      const t = setInterval(() => void carregarResumo(), INTERVALO_FECHADO_MS);
      return () => clearInterval(t);
    }
    void carregarConversas();
    if (!meuUid) void carregarResumo();
    const t = setInterval(() => void carregarConversas(), INTERVALO_LISTA_MS);
    return () => clearInterval(t);
  }, [open, visivel, meuUid, carregarResumo, carregarConversas]);

  useEffect(() => {
    if (!open || !visivel || view !== 'conversa' || !ativa) return;
    const t = setInterval(() => void buscarNovas(), INTERVALO_CONVERSA_MS);
    return () => clearInterval(t);
  }, [open, visivel, view, ativa, buscarNovas]);

  useEffect(() => {
    if (open && colegas.length === 0) void carregarColegas();
  }, [open, colegas.length, carregarColegas]);

  // Abrir este painel fecha o do Assistente IA (e vice-versa).
  useEffect(() => {
    const f = (e: Event) => {
      if ((e as CustomEvent).detail !== 'chat') setOpen(false);
    };
    window.addEventListener(PAINEL_DIREITO_EVENT, f);
    return () => window.removeEventListener(PAINEL_DIREITO_EVENT, f);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      if (view !== 'lista') setView('lista');
      else setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, view]);

  const alternar = () => {
    setOpen((v) => {
      if (!v) window.dispatchEvent(new CustomEvent(PAINEL_DIREITO_EVENT, { detail: 'chat' }));
      return !v;
    });
  };

  // ---- ações ----
  const enviar = async () => {
    const t = texto.trim();
    if (!ativa || !t || enviando) return;
    if (t.length > MAX_TEXTO) {
      setErro(`A mensagem passa de ${MAX_TEXTO} caracteres.`);
      return;
    }
    setEnviando(true);
    setErro(null);
    const r = await chamar('POST', `/api/chat-interno/conversas/${encodeURIComponent(ativa.id)}/mensagens`, { texto: t });
    setEnviando(false);
    if (!r.ok || !r.data?.data) {
      setErro(r.data?.error || 'Não foi possível enviar. Tente de novo.');
      return;
    }
    const m: Mensagem = r.data.data;
    setTexto('');
    setMensagens((ms) => (ms.some((x) => x.id === m.id) ? ms : [...ms, m]));
    ultimoSeq.current = Math.max(ultimoSeq.current, m.seq);
    rolarParaFim();
    void carregarConversas();
    inputRef.current?.focus();
  };

  const iniciarConversa = async () => {
    if (selecionados.length === 0) return;
    setCarregando(true);
    setErro(null);
    const corpo = selecionados.length === 1 ? { com: selecionados[0] } : { participantes: selecionados, titulo: nomeGrupo.trim() };
    const r = await chamar('POST', '/api/chat-interno/conversas', corpo);
    setCarregando(false);
    if (!r.ok || !r.data?.data) {
      setErro(r.data?.error || 'Não foi possível criar a conversa.');
      return;
    }
    setSelecionados([]);
    setNomeGrupo('');
    setBusca('');
    void carregarConversas();
    await abrirConversa(r.data.data);
  };

  const sairDoGrupo = async () => {
    if (!ativa || ativa.tipo !== 'grupo') return;
    if (!window.confirm(`Sair do grupo "${ativa.titulo}"? Você deixa de receber as mensagens dele.`)) return;
    const r = await chamar('POST', `/api/chat-interno/conversas/${encodeURIComponent(ativa.id)}/sair`);
    if (r.ok) {
      setAtiva(null);
      setView('lista');
      void carregarConversas();
    }
  };

  // ---- filtros ----
  const conversasFiltradas = useMemo(() => {
    const q = dobrar(busca.trim());
    if (!q) return conversas;
    return conversas.filter((c) => dobrar(nomeDaConversa(c, meuUid)).includes(q) || c.participantes.some((p) => dobrar(p.nome).includes(q)));
  }, [conversas, busca, meuUid]);

  const colegasFiltrados = useMemo(() => {
    const q = dobrar(busca.trim());
    if (!q) return colegas;
    return colegas.filter((c) => dobrar(`${c.nome} ${c.setor} ${c.cargo}`).includes(q));
  }, [colegas, busca]);

  const btnCab = 'p-1.5 rounded hover:bg-white/15 cursor-pointer inline-flex items-center';

  return (
    <>
      <button
        type="button"
        onClick={alternar}
        aria-expanded={open}
        aria-controls="chat-interno-painel"
        title={naoLidas ? `Chat da equipe (${naoLidas} não lida${naoLidas > 1 ? 's' : ''})` : 'Chat da equipe'}
        data-testid="chat-interno-botao"
        className="relative inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[4px] bg-white/10 hover:bg-white/20 text-[11px] font-semibold text-white border border-white/25 transition cursor-pointer"
      >
        <MessagesSquare className="w-3.5 h-3.5" />
        <span>Chat</span>
        {naoLidas > 0 && (
          <span data-testid="chat-interno-contador" className="absolute -top-1.5 -right-1.5 min-w-[16px] h-4 px-1 rounded-full bg-red-600 text-white text-[9.5px] font-bold leading-4 text-center ring-2 ring-white/80">
            {naoLidas > 99 ? '99+' : naoLidas}
          </span>
        )}
      </button>

      {open && (
        <aside
          id="chat-interno-painel"
          role="dialog"
          aria-label="Chat interno da equipe"
          data-testid="chat-interno-painel"
          className="fixed top-0 right-0 z-[71] h-screen w-full sm:w-[400px] bg-white border-l border-slate-200 shadow-2xl flex flex-col text-slate-800"
        >
          {/* Cabeçalho */}
          <div className="flex items-center justify-between gap-2 px-3 py-2.5 text-white" style={{ backgroundColor: accent.base }}>
            <div className="flex items-center gap-2 min-w-0">
              {view !== 'lista' && (
                <button type="button" onClick={() => { setView('lista'); setErro(null); setBusca(''); }} aria-label="Voltar" title="Voltar" className={btnCab}>
                  <ArrowLeft className="w-4 h-4" />
                </button>
              )}
              {view === 'conversa' && ativa ? (
                <div className="flex items-center gap-2 min-w-0">
                  <Avatar uid={ativa.participantes.find((p) => p.uid !== meuUid)?.uid || ativa.id} nome={nomeDaConversa(ativa, meuUid)} grupo={ativa.tipo === 'grupo'} tamanho={28} />
                  <div className="leading-tight min-w-0">
                    <p className="text-sm font-semibold truncate" title={nomeDaConversa(ativa, meuUid)}>{nomeDaConversa(ativa, meuUid)}</p>
                    <p className="text-[10px] text-white/80 truncate">
                      {ativa.tipo === 'grupo'
                        ? `${ativa.participantes.length} pessoas: ${ativa.participantes.map((p) => p.nome.split(' ')[0]).join(', ')}`
                        : colegas.find((c) => c.id === ativa.participantes.find((p) => p.uid !== meuUid)?.uid)?.setor || 'Conversa direta'}
                    </p>
                  </div>
                </div>
              ) : (
                <div className="leading-tight">
                  <p className="text-sm font-semibold">{view === 'nova' ? 'Nova conversa' : 'Chat da equipe'}</p>
                  <p className="text-[10px] text-white/80">{view === 'nova' ? 'Escolha uma pessoa, ou várias para um grupo' : 'Mensagens entre os usuários do STI-hub'}</p>
                </div>
              )}
            </div>
            <div className="flex items-center gap-0.5 shrink-0">
              {view === 'conversa' && ativa?.tipo === 'grupo' && (
                <button type="button" onClick={sairDoGrupo} title="Sair do grupo" aria-label="Sair do grupo" className={btnCab}><LogOut className="w-4 h-4" /></button>
              )}
              <button type="button" onClick={() => setOpen(false)} aria-label="Fechar (Esc)" title="Fechar (Esc)" className={btnCab}><X className="w-4 h-4" /></button>
            </div>
          </div>

          {/* Lista de conversas */}
          {view === 'lista' && (
            <>
              <div className="p-2 border-b border-slate-100 flex items-center gap-2">
                <label className="flex-1 flex items-center gap-1 rounded border border-slate-300 px-2 py-1">
                  <Search className="w-3.5 h-3.5 text-slate-400" />
                  <input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar conversas" className="flex-1 text-[12px] outline-none" />
                </label>
                <button
                  type="button"
                  onClick={() => { setView('nova'); setBusca(''); setSelecionados([]); setErro(null); }}
                  className="inline-flex items-center gap-1 rounded px-2.5 py-1.5 text-white text-[11.5px] font-semibold cursor-pointer"
                  style={{ backgroundColor: accent.base }}
                  data-testid="chat-interno-nova"
                >
                  <MessagesSquare className="w-3.5 h-3.5" /> Nova
                </button>
              </div>
              <ul className="flex-1 overflow-y-auto" data-testid="chat-interno-lista">
                {conversasFiltradas.length === 0 && (
                  <li className="px-4 py-6 text-[12px] text-slate-500 text-center">
                    {busca ? 'Nada encontrado.' : 'Nenhuma conversa ainda. Clique em Nova para falar com alguém da equipe.'}
                  </li>
                )}
                {conversasFiltradas.map((c) => {
                  const nome = nomeDaConversa(c, meuUid);
                  const outro = c.participantes.find((p) => p.uid !== meuUid);
                  const u = c.ultimaMensagem;
                  const prefixo = u ? (u.autorUid === meuUid ? 'Você: ' : c.tipo === 'grupo' ? `${u.autorNome.split(' ')[0]}: ` : '') : '';
                  return (
                    <li key={c.id} className="border-b border-slate-100">
                      <button type="button" onClick={() => void abrirConversa(c)} className="w-full flex items-center gap-2.5 px-3 py-2.5 text-left hover:bg-slate-50 cursor-pointer">
                        <Avatar uid={outro?.uid || c.id} nome={nome} grupo={c.tipo === 'grupo'} />
                        <span className="flex-1 min-w-0">
                          <span className="flex items-center justify-between gap-2">
                            <span className={`text-[12.5px] truncate ${c.naoLidas ? 'font-bold text-slate-900' : 'font-semibold text-slate-800'}`}>{nome}</span>
                            <span className="text-[10px] text-slate-500 shrink-0">{horaCurta(u?.criadaEm || c.atualizadaEm)}</span>
                          </span>
                          <span className="flex items-center justify-between gap-2">
                            <span className={`text-[11.5px] truncate ${c.naoLidas ? 'text-slate-800' : 'text-slate-500'}`}>{u ? prefixo + u.texto.replace(/\s+/g, ' ') : 'Sem mensagens'}</span>
                            {c.naoLidas > 0 && (
                              <span className="shrink-0 min-w-[18px] h-[18px] px-1 rounded-full text-white text-[10px] font-bold leading-[18px] text-center" style={{ backgroundColor: accent.base }}>{c.naoLidas}</span>
                            )}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          )}

          {/* Nova conversa: escolher pessoas */}
          {view === 'nova' && (
            <>
              <div className="p-2 border-b border-slate-100 space-y-2">
                <label className="flex items-center gap-1 rounded border border-slate-300 px-2 py-1">
                  <Search className="w-3.5 h-3.5 text-slate-400" />
                  <input autoFocus value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar por nome ou setor" className="flex-1 text-[12px] outline-none" />
                </label>
                {selecionados.length > 1 && (
                  <input value={nomeGrupo} onChange={(e) => setNomeGrupo(e.target.value.slice(0, 80))} placeholder="Nome do grupo (opcional)" className="w-full rounded border border-slate-300 px-2 py-1 text-[12px] outline-none" />
                )}
              </div>
              <ul className="flex-1 overflow-y-auto" data-testid="chat-interno-colegas">
                {colegas.length === 0 && <li className="px-4 py-6 text-[12px] text-slate-500 text-center">Carregando a equipe…</li>}
                {colegas.length > 0 && colegasFiltrados.length === 0 && <li className="px-4 py-6 text-[12px] text-slate-500 text-center">Ninguém encontrado.</li>}
                {colegasFiltrados.map((c) => {
                  const marcado = selecionados.includes(c.id);
                  return (
                    <li key={c.id} className="border-b border-slate-100">
                      <button
                        type="button"
                        aria-pressed={marcado}
                        onClick={() => setSelecionados((s) => (marcado ? s.filter((x) => x !== c.id) : [...s, c.id]))}
                        className={`w-full flex items-center gap-2.5 px-3 py-2 text-left cursor-pointer ${marcado ? '' : 'hover:bg-slate-50'}`}
                        style={marcado ? { backgroundColor: accent.soft } : undefined}
                      >
                        <Avatar uid={c.id} nome={c.nome} />
                        <span className="flex-1 min-w-0">
                          <span className="block text-[12.5px] font-semibold text-slate-800 truncate">{c.nome}</span>
                          <span className="block text-[11px] text-slate-500 truncate">{[c.cargo, c.setor].filter(Boolean).join(' · ') || '\u00a0'}</span>
                        </span>
                        <span className={`w-4 h-4 rounded border flex items-center justify-center ${marcado ? 'text-white' : 'border-slate-300'}`} style={marcado ? { backgroundColor: accent.base, borderColor: accent.base } : undefined}>
                          {marcado && <Check className="w-3 h-3" />}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              <div className="p-2 border-t border-slate-200">
                {erro && <p className="mb-1.5 text-[11px] text-red-700">{erro}</p>}
                <button
                  type="button"
                  disabled={selecionados.length === 0 || carregando}
                  onClick={() => void iniciarConversa()}
                  className="w-full inline-flex items-center justify-center gap-1.5 rounded px-3 py-2 text-white text-[12px] font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  style={{ backgroundColor: accent.base }}
                  data-testid="chat-interno-iniciar"
                >
                  {carregando ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
                  {selecionados.length > 1 ? `Criar grupo com ${selecionados.length} pessoas` : 'Iniciar conversa'}
                </button>
              </div>
            </>
          )}

          {/* Conversa aberta */}
          {view === 'conversa' && ativa && (
            <>
              <div ref={listaRef} className="flex-1 overflow-y-auto px-3 py-3 bg-slate-50" data-testid="chat-interno-mensagens">
                {carregando && <p className="text-center text-[11px] text-slate-500 py-4"><Loader2 className="inline w-3.5 h-3.5 animate-spin" /> Carregando…</p>}
                {!carregando && mensagens.length === 0 && (
                  <p className="text-center text-[12px] text-slate-500 py-6">Nenhuma mensagem ainda. Diga oi!</p>
                )}
                {mensagens.map((m, i) => {
                  const minha = m.autorUid === meuUid;
                  const anterior = mensagens[i - 1];
                  const novoDia = !anterior || new Date(anterior.criadaEm).toDateString() !== new Date(m.criadaEm).toDateString();
                  const mesmoAutor = !novoDia && anterior && anterior.autorUid === m.autorUid && new Date(m.criadaEm).getTime() - new Date(anterior.criadaEm).getTime() < 5 * 60_000;
                  return (
                    <div key={m.id}>
                      {novoDia && (
                        <div className="flex justify-center my-2">
                          <span className="text-[10px] font-semibold text-slate-500 bg-white border border-slate-200 rounded-full px-2 py-0.5 first-letter:uppercase">{rotuloDia(m.criadaEm)}</span>
                        </div>
                      )}
                      <div className={`flex ${minha ? 'justify-end' : 'justify-start'} ${mesmoAutor ? 'mt-0.5' : 'mt-2'}`}>
                        <div
                          className={`max-w-[82%] rounded-lg px-2.5 py-1.5 text-[12.5px] leading-snug shadow-sm ${minha ? 'text-white rounded-br-sm' : 'bg-white border border-slate-200 text-slate-800 rounded-bl-sm'}`}
                          style={minha ? { backgroundColor: accent.base } : undefined}
                        >
                          {!minha && ativa.tipo === 'grupo' && !mesmoAutor && (
                            <p className="text-[10.5px] font-semibold mb-0.5" style={{ color: corAvatar(m.autorUid) }}>{m.autorNome}</p>
                          )}
                          <p className="whitespace-pre-wrap break-words select-text">{m.texto}</p>
                          <p className={`text-[9.5px] mt-0.5 text-right ${minha ? 'text-white/75' : 'text-slate-400'}`}>
                            {new Date(m.criadaEm).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
                          </p>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="border-t border-slate-200 p-2 bg-white">
                {erro && <p className="mb-1.5 text-[11px] text-red-700">{erro}</p>}
                <div className="flex items-end gap-2">
                  <textarea
                    ref={inputRef}
                    value={texto}
                    onChange={(e) => setTexto(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        void enviar();
                      }
                    }}
                    rows={Math.min(5, Math.max(1, texto.split('\n').length))}
                    maxLength={MAX_TEXTO}
                    placeholder="Escreva uma mensagem"
                    title="Enter envia, Shift+Enter quebra linha"
                    className="flex-1 resize-none rounded border border-slate-300 px-2 py-1.5 text-[12.5px] outline-none focus:border-slate-400"
                    data-testid="chat-interno-texto"
                  />
                  <button
                    type="button"
                    onClick={() => void enviar()}
                    disabled={!texto.trim() || enviando}
                    aria-label="Enviar"
                    title="Enviar"
                    className="h-[34px] w-[34px] shrink-0 inline-flex items-center justify-center rounded text-white cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                    style={{ backgroundColor: accent.base }}
                    data-testid="chat-interno-enviar"
                  >
                    {enviando ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                  </button>
                </div>
              </div>
            </>
          )}
        </aside>
      )}
    </>
  );
}

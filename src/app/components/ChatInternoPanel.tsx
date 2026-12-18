'use client';

// STI-hub — Chat interno da equipe (18/12/2026): balão flutuante no canto inferior direito, com
// contador de não lidas, que abre a janela do chat, disponível em todas as telas. Conversas diretas e em
// grupo entre usuários do STI-hub. Atualiza sozinho por consulta periódica (só com a aba visível).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Check, CheckCheck, Download, FileText, Loader2, Paperclip, LogOut, MessagesSquare, Pencil, Search, Send, Settings2, UserPlus, Users, X } from 'lucide-react';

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
  anexo?: AnexoChat | null;
}
interface AnexoChat {
  id: string;
  nome: string;
  tipo: string;
  tamanho: number;
}
interface Leitura {
  uid: string;
  lidaAte: number;
}
interface AnexoPendente {
  arquivo: File;
  nome: string;
  preview: string | null;
}

const MAX_BYTES_ANEXO = 10 * 1024 * 1024;
const TIPOS_IMAGEM_INLINE = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

function tamanhoLegivel(b: number): string {
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(0)} KB`;
  return `${(b / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;
}

function urlAnexo(conversaId: string, anexoId: string): string {
  return `/api/chat-interno/conversas/${encodeURIComponent(conversaId)}/anexos/${encodeURIComponent(anexoId)}`;
}

/** Cache das conversas já abertas nesta aba: reabrir mostra na hora e só busca o que chegou depois. */
const cacheConversas = new Map<string, { mensagens: Mensagem[]; leituras: Leitura[] }>();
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

async function chamar(method: 'GET' | 'POST' | 'PATCH', url: string, body?: unknown): Promise<{ ok: boolean; status: number; data: any }> {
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

/** ✓ = entregue; ✓✓ azul = lida por todos os outros participantes. */
function Recibo({ seq, leituras, meuUid, grupo }: { seq: number; leituras: Leitura[]; meuUid: string | null; grupo: boolean }) {
  const outros = leituras.filter((l) => l.uid !== meuUid);
  const leram = outros.filter((l) => l.lidaAte >= seq).length;
  const todos = outros.length > 0 && leram === outros.length;
  const titulo = todos ? 'Lida' : grupo && leram > 0 ? `Lida por ${leram} de ${outros.length}` : 'Entregue';
  return (
    <span title={titulo} aria-label={titulo} data-testid="chat-interno-recibo" data-estado={todos ? 'lida' : 'entregue'} className="inline-flex">
      {todos ? <CheckCheck className="w-3.5 h-3.5 text-sky-200" strokeWidth={2.6} /> : leram > 0 ? <CheckCheck className="w-3.5 h-3.5" /> : <Check className="w-3.5 h-3.5" />}
    </span>
  );
}

function BlocoAnexo({ conversaId, anexo, minha }: { conversaId: string; anexo: AnexoChat; minha: boolean }) {
  const url = urlAnexo(conversaId, anexo.id);
  if (TIPOS_IMAGEM_INLINE.has(anexo.tipo)) {
    return (
      <a href={url} target="_blank" rel="noopener noreferrer" className="block mb-1" title={`${anexo.nome} (${tamanhoLegivel(anexo.tamanho)})`} data-testid="chat-interno-imagem">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={url} alt={anexo.nome} loading="lazy" className="max-h-56 max-w-full rounded border border-black/10 bg-white object-contain" />
      </a>
    );
  }
  return (
    <a
      href={url}
      download={anexo.nome}
      className={`mb-1 flex items-center gap-2 rounded px-2 py-1.5 ${minha ? 'bg-white/15 hover:bg-white/25' : 'bg-slate-100 hover:bg-slate-200'}`}
      data-testid="chat-interno-download"
    >
      <FileText className="w-5 h-5 shrink-0" />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-semibold">{anexo.nome}</span>
        <span className={`block text-[10.5px] ${minha ? 'text-white/75' : 'text-slate-500'}`}>{tamanhoLegivel(anexo.tamanho)}</span>
      </span>
      <Download className="w-4 h-4 shrink-0" />
    </a>
  );
}

export default function ChatInternoPanel({ system = 'crm' }: { system?: HeaderSystem }) {
  const accent = ACCENT[system] || ACCENT.crm;
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<'lista' | 'nova' | 'conversa' | 'grupo'>('lista');
  const [modoNova, setModoNova] = useState<'direta' | 'grupo'>('direta');
  const [adicionando, setAdicionando] = useState(false);
  const [naoLidas, setNaoLidas] = useState(0);
  const [conversas, setConversas] = useState<Conversa[]>([]);
  const [colegas, setColegas] = useState<Colega[]>([]);
  const [busca, setBusca] = useState('');
  const [ativa, setAtiva] = useState<Conversa | null>(null);
  const [mensagens, setMensagens] = useState<Mensagem[]>([]);
  const [leituras, setLeituras] = useState<Leitura[]>([]);
  const [anexo, setAnexo] = useState<AnexoPendente | null>(null);
  const [arrastando, setArrastando] = useState(false);
  const arquivoRef = useRef<HTMLInputElement>(null);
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

  const limparAnexo = () => {
    setAnexo((a) => {
      if (a?.preview) URL.revokeObjectURL(a.preview);
      return null;
    });
    if (arquivoRef.current) arquivoRef.current.value = '';
  };

  const escolherArquivo = (f: File | null | undefined) => {
    if (!f) return;
    if (f.size > MAX_BYTES_ANEXO) {
      setErro(`O arquivo "${f.name}" passa de 10 MB.`);
      return;
    }
    if (f.size === 0) {
      setErro('O arquivo está vazio.');
      return;
    }
    setErro(null);
    const ehImagem = TIPOS_IMAGEM_INLINE.has(f.type);
    const ext = (f.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
    // Imagem colada vem como "image.png": dá um nome com data e hora.
    const nome = f.name && f.name !== 'image.png' ? f.name : `imagem-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}.${ext}`;
    setAnexo((a) => {
      if (a?.preview) URL.revokeObjectURL(a.preview);
      return { arquivo: f, nome, preview: ehImagem ? URL.createObjectURL(f) : null };
    });
    inputRef.current?.focus();
  };

  const rolarParaFim = () => setTimeout(() => listaRef.current?.scrollTo({ top: listaRef.current.scrollHeight }), 20);

  const abrirConversa = useCallback(
    async (c: Conversa) => {
      const emCache = cacheConversas.get(c.id);
      setAtiva(c);
      setView('conversa');
      setErro(null);
      limparAnexo();
      setMensagens(emCache ? emCache.mensagens : []);
      setLeituras(emCache ? emCache.leituras : []);
      ultimoSeq.current = emCache?.mensagens.length ? emCache.mensagens[emCache.mensagens.length - 1].seq : 0;
      if (emCache) rolarParaFim();
      setCarregando(!emCache);
      setTimeout(() => inputRef.current?.focus(), 40);
      const url = emCache
        ? `/api/chat-interno/conversas/${encodeURIComponent(c.id)}/mensagens?depois=${ultimoSeq.current}`
        : `/api/chat-interno/conversas/${encodeURIComponent(c.id)}/mensagens?limite=100`;
      const r = await chamar('GET', url);
      setCarregando(false);
      if (!r.ok || !Array.isArray(r.data?.data)) {
        if (!emCache) setErro('Não foi possível abrir a conversa.');
        return;
      }
      const lista: Mensagem[] = r.data.data;
      if (Array.isArray(r.data.leituras)) setLeituras(r.data.leituras);
      setMensagens((ms) => {
        if (!emCache) return lista;
        const ids = new Set(ms.map((m) => m.id));
        return [...ms, ...lista.filter((m) => !ids.has(m.id))];
      });
      if (lista.length) ultimoSeq.current = Math.max(ultimoSeq.current, lista[lista.length - 1].seq);
      rolarParaFim();
      void marcarLida(c.id, ultimoSeq.current);
      setNaoLidas((n) => Math.max(0, n - (c.naoLidas || 0)));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [marcarLida],
  );

  const buscarNovas = useCallback(async () => {
    if (!ativa) return;
    const r = await chamar('GET', `/api/chat-interno/conversas/${encodeURIComponent(ativa.id)}/mensagens?depois=${ultimoSeq.current}`);
    if (!r.ok || !Array.isArray(r.data?.data)) return;
    if (Array.isArray(r.data.leituras)) {
      const novasLeituras: Leitura[] = r.data.leituras;
      setLeituras((ls) => (JSON.stringify(ls) === JSON.stringify(novasLeituras) ? ls : novasLeituras));
    }
    if (r.data.data.length === 0) return;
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

  // Guarda a conversa aberta no cache (as últimas 200 mensagens).
  useEffect(() => {
    if (ativa && !carregando) cacheConversas.set(ativa.id, { mensagens: mensagens.slice(-200), leituras });
  }, [ativa, mensagens, leituras, carregando]);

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
      if (view === 'grupo') setView('conversa');
      else if (view !== 'lista') setView('lista');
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
    if (!ativa || (!t && !anexo) || enviando) return;
    if (t.length > MAX_TEXTO) {
      setErro(`A mensagem passa de ${MAX_TEXTO} caracteres.`);
      return;
    }
    setEnviando(true);
    setErro(null);
    let anexoId: string | undefined;
    if (anexo) {
      try {
        const q = new URLSearchParams({ nome: anexo.nome, tipo: anexo.arquivo.type || 'application/octet-stream' });
        const up = await fetch(`/api/chat-interno/conversas/${encodeURIComponent(ativa.id)}/anexos?${q}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: anexo.arquivo,
        });
        const j = await up.json().catch(() => null);
        if (!up.ok || !j?.data?.id) {
          setEnviando(false);
          setErro(j?.error || 'Não foi possível enviar o arquivo.');
          return;
        }
        anexoId = j.data.id;
      } catch {
        setEnviando(false);
        setErro('Sem conexão com o servidor.');
        return;
      }
    }
    const r = await chamar('POST', `/api/chat-interno/conversas/${encodeURIComponent(ativa.id)}/mensagens`, { texto: t, anexoId });
    setEnviando(false);
    if (!r.ok || !r.data?.data) {
      setErro(r.data?.error || 'Não foi possível enviar. Tente de novo.');
      return;
    }
    const m: Mensagem = r.data.data;
    setTexto('');
    limparAnexo();
    setMensagens((ms) => (ms.some((x) => x.id === m.id) ? ms : [...ms, m]));
    ultimoSeq.current = Math.max(ultimoSeq.current, m.seq);
    rolarParaFim();
    void carregarConversas();
    inputRef.current?.focus();
  };

  const criar = async (corpo: Record<string, unknown>) => {
    setCarregando(true);
    setErro(null);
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

  const abrirNova = (modo: 'direta' | 'grupo') => {
    setModoNova(modo);
    setView('nova');
    setBusca('');
    setSelecionados([]);
    setNomeGrupo('');
    setErro(null);
  };

  const abrirGestaoGrupo = () => {
    if (!ativa || ativa.tipo !== 'grupo') return;
    setNomeGrupo(ativa.titulo);
    setSelecionados([]);
    setAdicionando(false);
    setBusca('');
    setErro(null);
    setView('grupo');
  };

  const atualizarAtiva = (c: Conversa) => {
    setAtiva(c);
    setConversas((cs) => cs.map((x) => (x.id === c.id ? c : x)));
  };

  const salvarNomeGrupo = async () => {
    if (!ativa || !nomeGrupo.trim() || nomeGrupo.trim() === ativa.titulo) return;
    setCarregando(true);
    setErro(null);
    const r = await chamar('PATCH', `/api/chat-interno/conversas/${encodeURIComponent(ativa.id)}`, { titulo: nomeGrupo.trim() });
    setCarregando(false);
    if (!r.ok || !r.data?.data) return setErro(r.data?.error || 'Não foi possível renomear o grupo.');
    atualizarAtiva(r.data.data);
  };

  const adicionarPessoas = async () => {
    if (!ativa || selecionados.length === 0) return;
    setCarregando(true);
    setErro(null);
    const r = await chamar('POST', `/api/chat-interno/conversas/${encodeURIComponent(ativa.id)}/participantes`, { participantes: selecionados });
    setCarregando(false);
    if (!r.ok || !r.data?.data) return setErro(r.data?.error || 'Não foi possível adicionar as pessoas.');
    atualizarAtiva(r.data.data);
    setSelecionados([]);
    setAdicionando(false);
    setBusca('');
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
    const membros = view === 'grupo' && ativa ? new Set(ativa.participantes.map((p) => p.uid)) : null;
    return colegas.filter((c) => (!membros || !membros.has(c.id)) && (!q || dobrar(`${c.nome} ${c.setor} ${c.cargo}`).includes(q)));
  }, [colegas, busca, view, ativa]);

  // Lista de colegas para escolher: um clique abre a conversa (direta) ou marca/desmarca (grupo).
  const seletorDeColegas = (multiplo: boolean) => (
    <ul className="flex-1 overflow-y-auto" data-testid="chat-interno-colegas">
      {colegas.length === 0 && <li className="px-4 py-6 text-[12px] text-slate-500 text-center">Carregando a equipe…</li>}
      {colegas.length > 0 && colegasFiltrados.length === 0 && <li className="px-4 py-6 text-[12px] text-slate-500 text-center">Ninguém encontrado.</li>}
      {colegasFiltrados.map((c) => {
        const marcado = selecionados.includes(c.id);
        return (
          <li key={c.id} className="border-b border-slate-100">
            <button
              type="button"
              aria-pressed={multiplo ? marcado : undefined}
              disabled={carregando && !multiplo}
              onClick={() => (multiplo ? setSelecionados((s) => (marcado ? s.filter((x) => x !== c.id) : [...s, c.id])) : void criar({ com: c.id }))}
              className={`w-full flex items-center gap-2.5 px-3 py-2 text-left cursor-pointer ${marcado ? '' : 'hover:bg-slate-50'}`}
              style={marcado ? { backgroundColor: accent.soft } : undefined}
            >
              <Avatar uid={c.id} nome={c.nome} />
              <span className="flex-1 min-w-0">
                <span className="block text-[12.5px] font-semibold text-slate-800 truncate">{c.nome}</span>
                <span className="block text-[11px] text-slate-500 truncate">{[c.cargo, c.setor].filter(Boolean).join(' · ') || '\u00a0'}</span>
              </span>
              {multiplo && (
                <span className={`w-4 h-4 rounded border flex items-center justify-center ${marcado ? 'text-white' : 'border-slate-300'}`} style={marcado ? { backgroundColor: accent.base, borderColor: accent.base } : undefined}>
                  {marcado && <Check className="w-3 h-3" />}
                </span>
              )}
            </button>
          </li>
        );
      })}
    </ul>
  );

  const campoBusca = (placeholder: string) => (
    <label className="flex items-center gap-1 rounded border border-slate-300 px-2 py-1">
      <Search className="w-3.5 h-3.5 text-slate-400" />
      <input autoFocus value={busca} onChange={(e) => setBusca(e.target.value)} placeholder={placeholder} className="flex-1 text-[12px] outline-none" />
    </label>
  );

  const botaoPrincipal = (rotulo: string, onClick: () => void, desabilitado: boolean, testid: string) => (
    <button
      type="button"
      disabled={desabilitado || carregando}
      onClick={onClick}
      className="w-full inline-flex items-center justify-center gap-1.5 rounded px-3 py-2 text-white text-[12px] font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
      style={{ backgroundColor: accent.base }}
      data-testid={testid}
    >
      {carregando ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
      {rotulo}
    </button>
  );

  const btnCab = 'p-1.5 rounded hover:bg-white/15 cursor-pointer inline-flex items-center';

  return (
    <>
      {/* Balão flutuante: fica no canto inferior direito em todas as telas. */}
      <button
        type="button"
        onClick={alternar}
        aria-expanded={open}
        aria-controls="chat-interno-painel"
        aria-label={naoLidas ? `Chat da equipe, ${naoLidas} não lida${naoLidas > 1 ? 's' : ''}` : 'Chat da equipe'}
        title={naoLidas ? `Chat da equipe (${naoLidas} não lida${naoLidas > 1 ? 's' : ''})` : 'Chat da equipe'}
        data-testid="chat-interno-botao"
        className={`fixed bottom-5 right-5 z-[60] h-14 w-14 rounded-full text-white shadow-xl hover:shadow-2xl hover:scale-105 transition flex items-center justify-center cursor-pointer ${open ? 'max-sm:hidden' : ''}`}
        style={{ backgroundColor: accent.base }}
      >
        {open ? <X className="w-6 h-6" /> : <MessagesSquare className="w-6 h-6" />}
        {naoLidas > 0 && !open && (
          <span data-testid="chat-interno-contador" className="absolute -top-1 -right-1 min-w-[20px] h-5 px-1 rounded-full bg-red-600 text-white text-[10.5px] font-bold leading-5 text-center ring-2 ring-white">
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
          className="fixed z-[60] inset-0 sm:inset-auto sm:bottom-[92px] sm:right-5 sm:w-[380px] sm:h-[min(620px,calc(100vh-120px))] sm:rounded-xl overflow-hidden bg-white border border-slate-200 shadow-2xl flex flex-col text-slate-800"
        >
          {/* Cabeçalho */}
          <div className="flex items-center justify-between gap-2 px-3 py-2.5 text-white" style={{ backgroundColor: accent.base }}>
            <div className="flex items-center gap-2 min-w-0">
              {view !== 'lista' && (
                <button type="button" onClick={() => { setView(view === 'grupo' ? 'conversa' : 'lista'); setErro(null); setBusca(''); }} aria-label="Voltar" title="Voltar" className={btnCab}>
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
                  <p className="text-sm font-semibold">
                    {view === 'grupo' ? 'Configurações do grupo' : view === 'nova' ? (modoNova === 'grupo' ? 'Novo grupo' : 'Nova conversa') : 'Chat da equipe'}
                  </p>
                  <p className="text-[10px] text-white/80">
                    {view === 'grupo'
                      ? ativa?.titulo
                      : view === 'nova'
                        ? modoNova === 'grupo' ? 'Dê um nome e escolha quem participa' : 'Escolha com quem falar'
                        : 'Mensagens entre os usuários do STI-hub'}
                  </p>
                </div>
              )}
            </div>
            <div className="flex items-center gap-0.5 shrink-0">
              {view === 'conversa' && ativa?.tipo === 'grupo' && (
                <button type="button" onClick={abrirGestaoGrupo} title="Configurações do grupo" aria-label="Configurações do grupo" className={btnCab} data-testid="chat-interno-config-grupo"><Settings2 className="w-4 h-4" /></button>
              )}
              <button type="button" onClick={() => setOpen(false)} aria-label="Fechar (Esc)" title="Fechar (Esc)" className={btnCab}><X className="w-4 h-4" /></button>
            </div>
          </div>

          {/* Lista de conversas */}
          {/* Tela inicial: buscar e escolher com quem falar, criar grupo e retomar conversas */}
          {view === 'lista' && (
            <>
              <div className="p-2 border-b border-slate-100 flex items-center gap-2">
                <label className="flex-1 flex items-center gap-1 rounded border border-slate-300 px-2 py-1.5">
                  <Search className="w-3.5 h-3.5 text-slate-400" />
                  <input autoFocus value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar pessoa ou conversa" className="flex-1 text-[12px] outline-none" data-testid="chat-interno-busca" />
                </label>
                <button
                  type="button"
                  onClick={() => abrirNova('grupo')}
                  title="Criar um grupo"
                  className="inline-flex items-center gap-1 rounded px-2.5 py-1.5 text-white text-[11.5px] font-semibold cursor-pointer"
                  style={{ backgroundColor: accent.base }}
                  data-testid="chat-interno-novo-grupo"
                >
                  <Users className="w-3.5 h-3.5" /> Novo grupo
                </button>
              </div>
              <div className="flex-1 overflow-y-auto">
                {erro && <p className="px-3 pt-2 text-[11px] text-red-700">{erro}</p>}
                {conversasFiltradas.length > 0 && (
                  <>
                    <p className="px-3 pt-3 pb-1 text-[10.5px] font-semibold uppercase tracking-wide text-slate-500">Conversas</p>
                    <ul data-testid="chat-interno-lista">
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
                                  <span className={`text-[11.5px] truncate ${c.naoLidas ? 'text-slate-800' : 'text-slate-500'}`}>{u ? prefixo + (u.texto ? u.texto.replace(/\s+/g, ' ') : u.anexo ? `📎 ${u.anexo.nome}` : '') : 'Sem mensagens'}</span>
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
                <p className="px-3 pt-3 pb-1 text-[10.5px] font-semibold uppercase tracking-wide text-slate-500">Pessoas</p>
                <ul data-testid="chat-interno-pessoas">
                  {colegas.length === 0 && <li className="px-4 py-4 text-[12px] text-slate-500 text-center">Carregando a equipe…</li>}
                  {colegas.length > 0 && colegasFiltrados.length === 0 && <li className="px-4 py-4 text-[12px] text-slate-500 text-center">Ninguém encontrado.</li>}
                  {colegasFiltrados.map((c) => (
                    <li key={c.id} className="border-b border-slate-100">
                      <button
                        type="button"
                        disabled={carregando}
                        onClick={() => void criar({ com: c.id })}
                        title={`Conversar com ${c.nome}`}
                        className="w-full flex items-center gap-2.5 px-3 py-2 text-left hover:bg-slate-50 cursor-pointer disabled:cursor-wait"
                      >
                        <Avatar uid={c.id} nome={c.nome} />
                        <span className="flex-1 min-w-0">
                          <span className="block text-[12.5px] font-semibold text-slate-800 truncate">{c.nome}</span>
                          <span className="block text-[11px] text-slate-500 truncate">{[c.cargo, c.setor].filter(Boolean).join(' · ') || '\u00a0'}</span>
                        </span>
                        <MessagesSquare className="w-4 h-4 text-slate-400 shrink-0" />
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            </>
          )}

          {/* Nova conversa (um clique) ou novo grupo (nome + pessoas) */}
          {view === 'nova' && (
            <>
              <div className="p-2 border-b border-slate-100 space-y-2">
                {modoNova === 'grupo' && (
                  <input
                    value={nomeGrupo}
                    onChange={(e) => setNomeGrupo(e.target.value.slice(0, 80))}
                    placeholder="Nome do grupo (ex.: Comercial, Propostas de dezembro)"
                    className="w-full rounded border border-slate-300 px-2 py-1.5 text-[12px] outline-none focus:border-slate-400"
                    data-testid="chat-interno-nome-grupo"
                  />
                )}
                {campoBusca('Buscar por nome ou setor')}
                {modoNova === 'grupo' && selecionados.length > 0 && (
                  <p className="text-[11px] text-slate-600">
                    {selecionados.length} {selecionados.length === 1 ? 'pessoa escolhida' : 'pessoas escolhidas'}, mais você
                  </p>
                )}
              </div>
              {seletorDeColegas(modoNova === 'grupo')}
              {(modoNova === 'grupo' || erro) && (
                <div className="p-2 border-t border-slate-200">
                  {erro && <p className="mb-1.5 text-[11px] text-red-700">{erro}</p>}
                  {modoNova === 'grupo' &&
                    botaoPrincipal(
                      !nomeGrupo.trim() ? 'Dê um nome ao grupo' : selecionados.length === 0 ? 'Escolha quem participa' : `Criar grupo "${nomeGrupo.trim()}"`,
                      () => void criar({ tipo: 'grupo', titulo: nomeGrupo.trim(), participantes: selecionados }),
                      !nomeGrupo.trim() || selecionados.length === 0,
                      'chat-interno-criar-grupo',
                    )}
                </div>
              )}
            </>
          )}

          {/* Configurações do grupo: nome, participantes, adicionar pessoas, sair */}
          {view === 'grupo' && ativa && (
            adicionando ? (
              <>
                <div className="p-2 border-b border-slate-100 space-y-2">
                  {campoBusca('Buscar quem adicionar')}
                </div>
                {seletorDeColegas(true)}
                <div className="p-2 border-t border-slate-200 space-y-1.5">
                  {erro && <p className="text-[11px] text-red-700">{erro}</p>}
                  {botaoPrincipal(
                    selecionados.length ? `Adicionar ${selecionados.length} ${selecionados.length === 1 ? 'pessoa' : 'pessoas'}` : 'Escolha quem adicionar',
                    () => void adicionarPessoas(),
                    selecionados.length === 0,
                    'chat-interno-adicionar-confirmar',
                  )}
                  <button type="button" onClick={() => { setAdicionando(false); setSelecionados([]); setBusca(''); }} className="w-full text-[11.5px] text-slate-600 hover:underline cursor-pointer">Cancelar</button>
                </div>
              </>
            ) : (
              <div className="flex-1 overflow-y-auto" data-testid="chat-interno-gestao-grupo">
                <div className="p-3 border-b border-slate-100">
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">Nome do grupo</label>
                  <div className="flex items-center gap-2">
                    <input
                      value={nomeGrupo}
                      onChange={(e) => setNomeGrupo(e.target.value.slice(0, 80))}
                      onKeyDown={(e) => { if (e.key === 'Enter') void salvarNomeGrupo(); }}
                      className="flex-1 rounded border border-slate-300 px-2 py-1.5 text-[12px] outline-none focus:border-slate-400"
                      data-testid="chat-interno-renomear"
                    />
                    <button
                      type="button"
                      onClick={() => void salvarNomeGrupo()}
                      disabled={!nomeGrupo.trim() || nomeGrupo.trim() === ativa.titulo || carregando}
                      className="inline-flex items-center gap-1 rounded px-2.5 py-1.5 text-white text-[11.5px] font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                      style={{ backgroundColor: accent.base }}
                    >
                      <Pencil className="w-3 h-3" /> Salvar
                    </button>
                  </div>
                  {erro && <p className="mt-1.5 text-[11px] text-red-700">{erro}</p>}
                </div>
                <div className="px-3 pt-3 pb-1 flex items-center justify-between">
                  <p className="text-[11px] font-semibold text-slate-600">{ativa.participantes.length} participantes</p>
                  <button
                    type="button"
                    onClick={() => { setAdicionando(true); setSelecionados([]); setBusca(''); setErro(null); }}
                    className="inline-flex items-center gap-1 text-[11.5px] font-semibold cursor-pointer"
                    style={{ color: accent.base }}
                    data-testid="chat-interno-adicionar"
                  >
                    <UserPlus className="w-3.5 h-3.5" /> Adicionar pessoas
                  </button>
                </div>
                <ul>
                  {ativa.participantes.map((p) => {
                    const c = colegas.find((x) => x.id === p.uid);
                    return (
                      <li key={p.uid} className="flex items-center gap-2.5 px-3 py-2 border-b border-slate-100">
                        <Avatar uid={p.uid} nome={p.nome} />
                        <span className="flex-1 min-w-0">
                          <span className="block text-[12.5px] font-semibold text-slate-800 truncate">{p.nome}{p.uid === meuUid ? ' (você)' : ''}</span>
                          <span className="block text-[11px] text-slate-500 truncate">{c ? [c.cargo, c.setor].filter(Boolean).join(' · ') : '\u00a0'}</span>
                        </span>
                      </li>
                    );
                  })}
                </ul>
                <div className="p-3">
                  <button type="button" onClick={() => void sairDoGrupo()} className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-red-700 hover:underline cursor-pointer" data-testid="chat-interno-sair">
                    <LogOut className="w-3.5 h-3.5" /> Sair do grupo
                  </button>
                </div>
              </div>
            )
          )}

          {/* Conversa aberta */}
          {view === 'conversa' && ativa && (
            <>
              <div
                ref={listaRef}
                className={`flex-1 overflow-y-auto px-3 py-3 bg-slate-50 ${arrastando ? 'outline-2 outline-dashed outline-offset-[-6px] outline-slate-400' : ''}`}
                data-testid="chat-interno-mensagens"
                onDragOver={(e) => {
                  if (!Array.from(e.dataTransfer.types).includes('Files')) return;
                  e.preventDefault();
                  setArrastando(true);
                }}
                onDragLeave={() => setArrastando(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setArrastando(false);
                  escolherArquivo(e.dataTransfer.files?.[0]);
                }}
              >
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
                          {m.anexo && <BlocoAnexo conversaId={ativa.id} anexo={m.anexo} minha={minha} />}
                          {m.texto && <p className="whitespace-pre-wrap break-words select-text">{m.texto}</p>}
                          <p className={`flex items-center justify-end gap-1 text-[9.5px] mt-0.5 ${minha ? 'text-white/75' : 'text-slate-400'}`}>
                            {new Date(m.criadaEm).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
                            {minha && <Recibo seq={m.seq} leituras={leituras} meuUid={meuUid} grupo={ativa.tipo === 'grupo'} />}
                          </p>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="border-t border-slate-200 p-2 bg-white">
                {erro && <p className="mb-1.5 text-[11px] text-red-700">{erro}</p>}
                {anexo && (
                  <div className="mb-1.5 flex items-center gap-2 rounded border border-slate-200 bg-slate-50 p-1.5" data-testid="chat-interno-anexo-pendente">
                    {anexo.preview ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={anexo.preview} alt="" className="h-12 w-12 rounded object-cover border border-slate-200" />
                    ) : (
                      <span className="h-12 w-12 rounded bg-white border border-slate-200 inline-flex items-center justify-center text-slate-500"><FileText className="w-5 h-5" /></span>
                    )}
                    <span className="flex-1 min-w-0">
                      <span className="block text-[12px] font-semibold text-slate-800 truncate">{anexo.nome}</span>
                      <span className="block text-[11px] text-slate-500">{tamanhoLegivel(anexo.arquivo.size)}</span>
                    </span>
                    <button type="button" onClick={limparAnexo} aria-label="Tirar anexo" title="Tirar anexo" className="p-1 rounded text-slate-500 hover:bg-slate-200 cursor-pointer">
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                )}
                <div className="flex items-end gap-2">
                  <input
                    ref={arquivoRef}
                    type="file"
                    className="hidden"
                    onChange={(e) => escolherArquivo(e.target.files?.[0])}
                    data-testid="chat-interno-arquivo"
                  />
                  <button
                    type="button"
                    onClick={() => arquivoRef.current?.click()}
                    aria-label="Anexar arquivo"
                    title="Anexar arquivo (até 10 MB). Também dá para colar uma imagem ou arrastar o arquivo."
                    className="h-[34px] w-[30px] shrink-0 inline-flex items-center justify-center rounded text-slate-500 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
                    data-testid="chat-interno-anexar"
                  >
                    <Paperclip className="w-4 h-4" />
                  </button>
                  <textarea
                    onPaste={(e) => {
                      const itens = Array.from(e.clipboardData?.items || []);
                      const arq = itens.find((i) => i.kind === 'file')?.getAsFile();
                      if (arq) {
                        e.preventDefault();
                        escolherArquivo(arq);
                      }
                    }}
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
                    disabled={(!texto.trim() && !anexo) || enviando}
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

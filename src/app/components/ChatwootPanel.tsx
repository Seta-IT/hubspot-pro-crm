'use client';

// STI-hub — Painel dentro da conversa do Chatwoot (Dashboard App), etapa 1.
// O Chatwoot entrega a conversa aberta por postMessage (evento appContext). Aqui o vendedor vê
// o contato/empresa do STI-hub, liga a empresa, pede o rascunho de proposta à IA e envia o
// link do cliente na conversa. Tudo com a sessão do STI-hub (mesmo site que o Chatwoot).
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Bot, Building2, CheckCircle2, ExternalLink, FileText, LifeBuoy, Loader2, Pencil, RefreshCw, Send, User } from 'lucide-react';
import AssistenteIaPanel from './AssistenteIaPanel';
import { ASSISTENTE_PERGUNTAR_EVENT } from '../lib/assistente-chat-texto';
import { conversaDoAppContext } from '../../modules/chatwoot/core';
import { buildEditProposalHref } from '../lib/proposal-validity-return';

interface Empresa {
  id: string;
  name: string;
  domain?: string | null;
  cnpj?: string | null;
}
interface Contato {
  id: string;
  nome: string;
  email: string;
  telefone: string;
  companyId: string | null;
}
interface Proposta {
  id: string;
  code: string;
  title: string;
  status: string;
  validUntil: string | null;
  valor: number | null;
}
interface Contexto {
  conversa: { id: number; status: string };
  chatwoot: { nome: string; email: string; telefone: string; empresa: string } | null;
  contato: Contato | null;
  contatoCriado: boolean;
  contatosAmbiguos: Contato[];
  empresa: Empresa | null;
  empresasCandidatas: Empresa[];
  empresaSugerida: { nome: string; dominio: string } | null;
  propostas: Proposta[];
  pedidoIa: string;
  avisos: string[];
}

type Estado =
  | { tipo: 'esperando' }
  | { tipo: 'carregando' }
  | { tipo: 'ok'; ctx: Contexto }
  | { tipo: 'login' }
  | { tipo: 'erro'; mensagem: string };

const STATUS: Record<string, string> = {
  RASCUNHO: 'Rascunho',
  ENVIADA: 'Enviada',
  EM_NEGOCIACAO: 'Em negociação',
  APROVADA: 'Aprovada',
  RECUSADA: 'Recusada',
  EXPIRADA: 'Expirada',
  CONVERTIDA_CONTRATO: 'Convertida',
};

const brl = (v: number | null) => (v == null ? '' : v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }));

async function chamar(method: 'GET' | 'POST', url: string, body?: unknown) {
  const r = await fetch(url, {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => null);
  return { status: r.status, data };
}

interface ChamadoInfo {
  id: string;
  key: string;
  assunto: string;
  statusTexto: string;
  fila: string | null;
  pipeline: 'TEC' | 'FIN';
  noLixo: boolean;
  url: string;
}
interface ChamadoCtx {
  chamado: ChamadoInfo | null;
  sugestao: { pipeline: 'TEC' | 'FIN'; fila: string } | null;
  filas: { TEC: string[]; FIN: string[] };
}

// Desk Service (17/12): chamado ligado à conversa, ou abrir um na fila escolhida.
function ChamadoDaConversa({ conversa, versao }: { conversa: number; versao: number }) {
  const [info, setInfo] = useState<ChamadoCtx | null>(null);
  const [erro, setErro] = useState('');
  const [pipeline, setPipeline] = useState<'TEC' | 'FIN'>('TEC');
  const [fila, setFila] = useState('');
  const [ocupado, setOcupado] = useState(false);

  useEffect(() => {
    let vivo = true;
    setInfo(null);
    setErro('');
    void chamar('GET', `/api/chatwoot/chamado?conversa=${conversa}`).then((r) => {
      if (!vivo) return;
      if (r.status !== 200 || !r.data?.data) {
        // Sem o módulo Chamados ou sem banco: o bloco some (o resto do painel continua).
        if (r.status === 403 && r.data?.code === 'MODULO_CHAMADOS') return;
        return setErro(r.data?.error || 'Não consegui ver o chamado desta conversa.');
      }
      const d = r.data.data as ChamadoCtx;
      setInfo(d);
      const p = d.sugestao?.pipeline || 'TEC';
      setPipeline(p);
      setFila(d.sugestao?.fila || d.filas[p][0] || '');
    });
    return () => {
      vivo = false;
    };
  }, [conversa, versao]);

  const abrir = async () => {
    setOcupado(true);
    const r = await chamar('POST', '/api/chatwoot/abrir-chamado', { conversationId: conversa, pipeline, fila });
    setOcupado(false);
    if (r.status !== 200 && r.status !== 201) return setErro(r.data?.error || 'Não consegui abrir o chamado.');
    setInfo((i) => (i ? { ...i, chamado: r.data.data.chamado } : i));
  };

  const card = 'rounded border border-slate-200 bg-white p-3 space-y-2';
  if (!info && !erro) return null;
  return (
    <section className={card} aria-label="Chamado">
      <p className="flex items-center gap-1.5 font-semibold">
        <LifeBuoy className="w-4 h-4" /> Chamado (Desk Service)
      </p>
      {erro && <p className="text-red-700">{erro}</p>}
      {info?.chamado && !info.chamado.noLixo && info.chamado.statusTexto !== 'Fechado' ? (
        <div>
          <p className="font-medium">
            {info.chamado.key} · {info.chamado.assunto}
          </p>
          <p className="text-slate-500">{[info.chamado.statusTexto, info.chamado.fila].filter(Boolean).join(' · ')}</p>
          <a className="mt-1 inline-flex items-center gap-1 text-[#0b3d91] underline" href={info.chamado.url} target="_blank" rel="noopener noreferrer">
            <ExternalLink className="w-3.5 h-3.5" /> Abrir no Desk Service
          </a>
          <p className="text-[11px] text-slate-500">As mensagens desta conversa entram no chamado, e a resposta pública do chamado vem para cá.</p>
        </div>
      ) : info ? (
        <div className="space-y-1.5">
          <p>{info.chamado ? `O chamado ${info.chamado.key} já foi fechado. Abrir um novo?` : 'Esta conversa ainda não tem chamado.'}</p>
          <div className="flex gap-2">
            <select
              value={pipeline}
              aria-label="Área"
              className="rounded border border-slate-300 px-2 py-1"
              onChange={(e) => {
                const p = e.target.value === 'FIN' ? 'FIN' : 'TEC';
                setPipeline(p);
                setFila(info.filas[p][0] || '');
              }}
            >
              <option value="TEC">Suporte</option>
              <option value="FIN">Financeiro</option>
            </select>
            <select value={fila} aria-label="Fila" className="flex-1 rounded border border-slate-300 px-2 py-1" onChange={(e) => setFila(e.target.value)}>
              {info.filas[pipeline].map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
            </select>
          </div>
          <button
            type="button"
            className="inline-flex items-center gap-1 rounded px-2.5 py-1.5 text-[12px] font-semibold cursor-pointer disabled:opacity-50 bg-[#0b3d91] text-white hover:bg-[#0a3480]"
            disabled={ocupado}
            onClick={abrir}
          >
            {ocupado ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <LifeBuoy className="w-3.5 h-3.5" />} Abrir chamado
          </button>
        </div>
      ) : null}
    </section>
  );
}

export default function ChatwootPanel({ chatwootOrigin }: { chatwootOrigin: string | null }) {
  const [conversa, setConversa] = useState<number | null>(null);
  const [estado, setEstado] = useState<Estado>({ tipo: 'esperando' });
  const [aviso, setAviso] = useState('');
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [confirmarEnvio, setConfirmarEnvio] = useState<Proposta | null>(null);
  const [nomeEmpresa, setNomeEmpresa] = useState('');
  const ultima = useRef<number | null>(null);
  const [versao, setVersao] = useState(0);

  // Conversa: ?conversa= (abrir à mão) ou o appContext do Chatwoot.
  useEffect(() => {
    const q = Number(new URLSearchParams(window.location.search).get('conversa'));
    if (Number.isSafeInteger(q) && q > 0) setConversa(q);
    const onMsg = (e: MessageEvent) => {
      if (!chatwootOrigin || e.origin !== chatwootOrigin) return;
      const id = conversaDoAppContext(e.data);
      if (id) setConversa(id);
    };
    window.addEventListener('message', onMsg);
    if (window.parent !== window && chatwootOrigin) window.parent.postMessage('chatwoot-dashboard-app:fetch-info', chatwootOrigin);
    return () => window.removeEventListener('message', onMsg);
  }, [chatwootOrigin]);

  const carregar = useCallback(async (id: number) => {
    setEstado({ tipo: 'carregando' });
    setAviso('');
    const r = await chamar('GET', `/api/chatwoot/contexto?conversa=${id}`);
    if (r.status === 401) return setEstado({ tipo: 'login' });
    if (r.status !== 200 || !r.data?.data) return setEstado({ tipo: 'erro', mensagem: r.data?.error || 'Não consegui carregar a conversa.' });
    const ctx = r.data.data as Contexto;
    setNomeEmpresa(ctx.empresaSugerida?.nome || '');
    setEstado({ tipo: 'ok', ctx });
  }, []);

  useEffect(() => {
    if (conversa && conversa !== ultima.current) {
      ultima.current = conversa;
      setConfirmarEnvio(null);
      void carregar(conversa);
    }
  }, [conversa, carregar]);

  const recarregar = () => {
    if (!conversa) return;
    setVersao((v) => v + 1);
    void carregar(conversa);
  };

  const vincular = async (companyId: string) => {
    if (estado.tipo !== 'ok' || !estado.ctx.contato) return;
    setOcupado(`v:${companyId}`);
    const r = await chamar('POST', '/api/chatwoot/vincular', { contactId: estado.ctx.contato.id, companyId });
    setOcupado(null);
    if (r.status !== 200) return setAviso(r.data?.error || 'Não consegui vincular.');
    recarregar();
  };

  const criarEmpresa = async () => {
    if (estado.tipo !== 'ok' || !estado.ctx.contato || !nomeEmpresa.trim()) return;
    setOcupado('criar');
    const r = await chamar('POST', '/api/chatwoot/criar-empresa', {
      contactId: estado.ctx.contato.id,
      nome: nomeEmpresa.trim(),
      dominio: estado.ctx.empresaSugerida?.dominio || '',
      confirmado: true,
    });
    setOcupado(null);
    if (r.status !== 201) return setAviso(r.data?.error || 'Não consegui criar a empresa.');
    recarregar();
  };

  const enviar = async (p: Proposta) => {
    if (!conversa) return;
    setOcupado(`e:${p.id}`);
    const r = await chamar('POST', '/api/chatwoot/enviar', { conversationId: conversa, proposalId: p.id });
    setOcupado(null);
    setConfirmarEnvio(null);
    if (r.status !== 200) return setAviso(r.data?.error || 'Não consegui enviar a proposta.');
    setAviso(`Proposta ${p.code || p.title} enviada na conversa.`);
    recarregar();
  };

  const pedirIa = () => {
    if (estado.tipo !== 'ok') return;
    window.dispatchEvent(new CustomEvent(ASSISTENTE_PERGUNTAR_EVENT, { detail: { texto: estado.ctx.pedidoIa } }));
  };

  const ctx = estado.tipo === 'ok' ? estado.ctx : null;
  const card = 'rounded border border-slate-200 bg-white p-3 space-y-2';
  const btn = 'inline-flex items-center gap-1 rounded px-2.5 py-1.5 text-[12px] font-semibold cursor-pointer disabled:opacity-50';
  const btnPrim = `${btn} bg-[#0b3d91] text-white hover:bg-[#0a3480]`;
  const btnSec = `${btn} border border-slate-300 text-slate-700 hover:bg-slate-50`;

  return (
    <main className="min-h-screen bg-slate-50 text-slate-800 text-[13px]">
      <header className="sticky top-0 z-10 flex items-center justify-between bg-[#0b3d91] px-3 py-2 text-white">
        <p className="font-semibold">STI-hub{conversa ? ` · conversa #${conversa}` : ''}</p>
        <div className="flex items-center gap-2">
          {conversa && (
            <button type="button" onClick={recarregar} title="Atualizar" aria-label="Atualizar" className="p-1 rounded hover:bg-white/15 cursor-pointer">
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          )}
          {estado.tipo === 'ok' && (
            <AssistenteIaPanel
              system="erp"
              onAbrirRegistro={(alvo) => {
                // O STI-hub não abre dentro do iframe: o registro vai para outra aba.
                const href = alvo.type === 'PROPOSAL' ? buildEditProposalHref(alvo.id) : null;
                window.open(href || '/', '_blank', 'noopener,noreferrer');
              }}
            />
          )}
        </div>
      </header>

      <div className="p-3 space-y-3">
        {!chatwootOrigin && <p className={card}>A integração com o Chatwoot ainda não foi configurada no STI-hub.</p>}
        {estado.tipo === 'esperando' && chatwootOrigin && <p className="text-slate-500">Abra uma conversa no Chatwoot para ver o cliente aqui.</p>}
        {estado.tipo === 'carregando' && (
          <p className="flex items-center gap-2 text-slate-500">
            <Loader2 className="w-4 h-4 animate-spin" /> Carregando a conversa…
          </p>
        )}
        {estado.tipo === 'login' && (
          <div className={card}>
            <p>Entre no STI-hub para usar o painel. Depois volte aqui e clique em “Já entrei”.</p>
            <div className="flex gap-2">
              <a className={btnPrim} href="/login?next=%2F" target="_blank" rel="noopener noreferrer">
                <ExternalLink className="w-3.5 h-3.5" /> Entrar no STI-hub
              </a>
              <button type="button" className={btnSec} onClick={recarregar}>
                Já entrei
              </button>
            </div>
          </div>
        )}
        {estado.tipo === 'erro' && (
          <div className={card}>
            <p className="text-red-700">{estado.mensagem}</p>
            <button type="button" className={btnSec} onClick={recarregar}>
              Tentar de novo
            </button>
          </div>
        )}
        {aviso && <p className="rounded bg-amber-50 border border-amber-200 px-3 py-2 text-amber-900">{aviso}</p>}
        {conversa && estado.tipo !== 'login' && estado.tipo !== 'esperando' && <ChamadoDaConversa conversa={conversa} versao={versao} />}

        {ctx && (
          <>
            {ctx.avisos.map((a) => (
              <p key={a} className="rounded bg-amber-50 border border-amber-200 px-3 py-2 text-amber-900">
                {a}
              </p>
            ))}

            <section className={card} aria-label="Contato">
              <p className="flex items-center gap-1.5 font-semibold">
                <User className="w-4 h-4" /> Contato
                {ctx.contatoCriado && <span className="ml-1 rounded bg-emerald-100 px-1.5 text-[11px] text-emerald-800">criado agora</span>}
              </p>
              {ctx.contato ? (
                <div>
                  <p>{ctx.contato.nome}</p>
                  <p className="text-slate-500">{[ctx.contato.email, ctx.contato.telefone].filter(Boolean).join(' · ')}</p>
                </div>
              ) : ctx.contatosAmbiguos.length ? (
                <div>
                  <p>Há {ctx.contatosAmbiguos.length} contatos com esse e-mail ou telefone no STI-hub. Resolva as duplicatas no Data Health:</p>
                  <ul className="list-disc pl-5 text-slate-600">
                    {ctx.contatosAmbiguos.map((c) => (
                      <li key={c.id}>{c.nome}</li>
                    ))}
                  </ul>
                </div>
              ) : (
                <p className="text-slate-500">Sem contato no STI-hub.</p>
              )}
            </section>

            {ctx.contato && (
              <section className={card} aria-label="Empresa">
                <p className="flex items-center gap-1.5 font-semibold">
                  <Building2 className="w-4 h-4" /> Empresa
                </p>
                {ctx.empresa ? (
                  <p>
                    {ctx.empresa.name}
                    {ctx.empresa.cnpj ? <span className="text-slate-500"> · {ctx.empresa.cnpj}</span> : null}
                  </p>
                ) : ctx.empresasCandidatas.length ? (
                  <div className="space-y-1.5">
                    <p>Encontrei estas empresas. Qual é a do cliente?</p>
                    {ctx.empresasCandidatas.map((e) => (
                      <div key={e.id} className="flex items-center justify-between gap-2">
                        <span>
                          {e.name}
                          {e.cnpj ? <span className="text-slate-500"> · {e.cnpj}</span> : null}
                        </span>
                        <button type="button" className={btnSec} disabled={!!ocupado} onClick={() => vincular(e.id)}>
                          {ocupado === `v:${e.id}` ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null} Vincular
                        </button>
                      </div>
                    ))}
                  </div>
                ) : ctx.empresaSugerida ? (
                  <div className="space-y-1.5">
                    <p>A empresa não existe no STI-hub. Criar e vincular ao contato?</p>
                    <input
                      value={nomeEmpresa}
                      onChange={(e) => setNomeEmpresa(e.target.value)}
                      className="w-full rounded border border-slate-300 px-2 py-1"
                      aria-label="Nome da empresa"
                    />
                    {ctx.empresaSugerida.dominio && <p className="text-slate-500">Domínio: {ctx.empresaSugerida.dominio}</p>}
                    <button type="button" className={btnPrim} disabled={!!ocupado || !nomeEmpresa.trim()} onClick={criarEmpresa}>
                      {ocupado === 'criar' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />} Confirmar e criar
                    </button>
                  </div>
                ) : (
                  <p className="text-slate-500">Contato sem empresa e sem pista para sugerir uma.</p>
                )}
              </section>
            )}

            <section className={card} aria-label="Propostas">
              <div className="flex items-center justify-between">
                <p className="font-semibold">Propostas</p>
                <button type="button" className={btnPrim} onClick={pedirIa}>
                  <Bot className="w-3.5 h-3.5" /> Rascunho com IA
                </button>
              </div>
              {!ctx.propostas.length && <p className="text-slate-500">{ctx.empresa ? 'Nenhuma proposta para esta empresa ainda.' : 'Ligue o contato a uma empresa para ver as propostas.'}</p>}
              {ctx.propostas.map((p) => (
                <div key={p.id} className="border-t border-slate-100 pt-2">
                  <p className="font-medium">
                    {p.code ? `${p.code} · ` : ''}
                    {p.title || 'Proposta'}
                  </p>
                  <p className="text-slate-500">{[STATUS[p.status] || p.status, brl(p.valor)].filter(Boolean).join(' · ')}</p>
                  {confirmarEnvio?.id === p.id ? (
                    <div className="mt-1 flex items-center gap-2">
                      <span>Enviar o link desta proposta ao cliente nesta conversa?</span>
                      <button type="button" className={btnPrim} disabled={!!ocupado} onClick={() => enviar(p)}>
                        {ocupado === `e:${p.id}` ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null} Enviar
                      </button>
                      <button type="button" className={btnSec} onClick={() => setConfirmarEnvio(null)}>
                        Cancelar
                      </button>
                    </div>
                  ) : (
                    <div className="mt-1 flex flex-wrap gap-2">
                      {buildEditProposalHref(p.id) && (
                        <a className={btnSec} href={buildEditProposalHref(p.id) || '#'} target="_blank" rel="noopener noreferrer" title="Abre a proposta no STI-hub em outra aba">
                          <Pencil className="w-3.5 h-3.5" /> Editar
                        </a>
                      )}
                      <a className={btnSec} href={`/interno/proposta/${encodeURIComponent(p.id)}`} target="_blank" rel="noopener noreferrer" title="Folha interna da proposta">
                        <FileText className="w-3.5 h-3.5" /> Ver
                      </a>
                      <button type="button" className={btnSec} disabled={!!ocupado} onClick={() => setConfirmarEnvio(p)}>
                        <Send className="w-3.5 h-3.5" /> Enviar link na conversa
                      </button>
                    </div>
                  )}
                </div>
              ))}
              <p className="text-[11px] text-slate-500">Depois de criar o rascunho com a IA, clique em atualizar (↻) para ele aparecer aqui.</p>
            </section>
          </>
        )}
      </div>
    </main>
  );
}

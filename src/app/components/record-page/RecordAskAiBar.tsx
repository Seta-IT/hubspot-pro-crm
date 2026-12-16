'use client';
// ============================================================================
// STI-hub — barra flutuante "Faça qualquer pergunta" no rodapé das fichas/listas do CRM.
// Não tem backend próprio: abre o Assistente de IA do cabeçalho (AssistenteIaPanel) numa
// conversa nova e envia a pergunta com o contexto do registro (evento ASSISTENTE_PERGUNTAR_EVENT).
// As leituras do assistente seguem as permissões e a carteira do usuário no servidor.
// ============================================================================
import React, { useState } from 'react';
import { ArrowUp, Bot } from 'lucide-react';
import { ASK_AI_MAX_CHARS, ASSISTENTE_PERGUNTAR_EVENT, buildAskAiMessage, type AskAiContext } from '../../lib/company-record';

/** Dispara a pergunta para o painel do assistente. Retorna false se não houver texto. */
export function askAssistant(ctx: AskAiContext, question: string): boolean {
  const texto = buildAskAiMessage(ctx, question);
  if (!texto || typeof window === 'undefined') return false;
  window.dispatchEvent(new CustomEvent(ASSISTENTE_PERGUNTAR_EVENT, { detail: { texto } }));
  return true;
}

export default function RecordAskAiBar({ context, testId = 'record-ask-ai', placeholder = 'Faça qualquer pergunta' }: { context: AskAiContext; testId?: string; placeholder?: string }) {
  const [q, setQ] = useState('');
  const submit = () => {
    if (askAssistant(context, q)) setQ('');
  };
  return (
    <>
    {/* Espaço reservado no fim da página: a barra é fixa e, sem ele, cobria as últimas linhas e a paginação. */}
    <div aria-hidden="true" className="h-16 shrink-0" data-testid={`${testId}-spacer`} />
    <div className="pointer-events-none fixed bottom-4 left-0 right-0 z-[60] flex justify-center px-4" data-testid={testId}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        className="pointer-events-auto w-full max-w-xl flex items-center gap-2 rounded-full border border-slate-200 bg-white/95 backdrop-blur shadow-lg pl-3 pr-1.5 py-1.5"
      >
        <Bot className="w-4 h-4 text-accent shrink-0" aria-hidden="true" />
        <input
          type="text"
          value={q}
          maxLength={ASK_AI_MAX_CHARS}
          onChange={(e) => setQ(e.target.value)}
          placeholder={placeholder}
          aria-label="Pergunta para o Assistente de IA"
          className="flex-1 min-w-0 bg-transparent text-xs text-slate-800 placeholder:text-slate-400 outline-none"
          data-testid={`${testId}-input`}
        />
        <button
          type="submit"
          disabled={!q.trim()}
          title="Perguntar ao Assistente de IA"
          aria-label="Perguntar ao Assistente de IA"
          className="w-7 h-7 rounded-full bg-accent hover:bg-accent-hover text-white flex items-center justify-center disabled:opacity-40 cursor-pointer disabled:cursor-default"
          data-testid={`${testId}-send`}
        >
          <ArrowUp className="w-3.5 h-3.5" />
        </button>
      </form>
    </div>
    </>
  );
}

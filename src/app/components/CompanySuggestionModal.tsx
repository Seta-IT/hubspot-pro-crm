'use client';

import React, { useEffect, useId, useRef } from 'react';
import {
  COMPANY_BAND_LABEL,
  COMPANY_BASE_BADGE,
  FOCUSABLE_SELECTOR,
  buildCompanyChoice,
  nextFocusIndex,
  noneLabel,
  suggestionIntroText,
  unifyConfirmText,
  visibleSuggestionActions,
  type CompanyChoicePayload,
  type CompanySuggestionItem,
  type CompanySuggestionMode,
  type CompanySummaryItem,
} from '../lib/company-suggestion-ui';

export interface CompanySuggestionModalProps {
  mode: CompanySuggestionMode;
  current?: CompanySummaryItem | null;
  suggestions: CompanySuggestionItem[];
  busy?: boolean;
  error?: string | null;
  /** Título curto do fluxo (ex.: "Empresa do negócio do orçamento"). */
  title?: string;
  /** O servidor diz se a sessão pode unificar / criar empresa (oculta os botões). */
  canMerge?: boolean;
  canCreate?: boolean;
  /** Texto do botão que fecha sem decidir (ERP: "Decidir depois"; Kanban: "Voltar ao formulário"). */
  closeLabel?: string;
  onChoose: (choice: CompanyChoicePayload) => void;
  onClose: () => void;
  /** Testes: confirmação injetável (padrão window.confirm). */
  confirmFn?: (text: string) => boolean;
}

/**
 * Sugestão de empresa ao criar um negócio (ERP e Kanban do CRM): Unificar, Usar sem unificar ou
 * Nenhuma. Nada é unificado sem o clique e a confirmação de quem cria o negócio.
 * Acessível: Esc fecha, foco inicial, focus trap e aria-labelledby no título.
 */
export function CompanySuggestionModal({
  mode,
  current,
  suggestions,
  busy = false,
  error,
  title,
  canMerge,
  canCreate,
  closeLabel = 'Decidir depois',
  onChoose,
  onClose,
  confirmFn,
}: CompanySuggestionModalProps) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement | null>(null);
  const actions = visibleSuggestionActions(mode, current, { canMerge, canCreate });
  const confirmer = confirmFn || ((t: string) => (typeof window !== 'undefined' ? window.confirm(t) : false));

  useEffect(() => {
    const panel = panelRef.current;
    const first = panel?.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
    (first || panel)?.focus();
    // foco inicial só na abertura
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      if (!busy) onClose();
      return;
    }
    if (e.key !== 'Tab' || !panelRef.current) return;
    const items = Array.from(panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
    if (!items.length) return;
    e.preventDefault();
    const idx = items.indexOf(document.activeElement as HTMLElement);
    items[nextFocusIndex(idx, items.length, e.shiftKey)]?.focus();
  };

  const choose = (action: 'MERGE' | 'USE', s: CompanySuggestionItem) => {
    let confirmMissing = false;
    if (action === 'MERGE') {
      // Nova 15/12 (ALTA): Unificar sempre pede confirmação.
      if (!confirmer(unifyConfirmText(current, s))) return;
      confirmMissing = s.requiresMissingCnpjConfirmation;
    }
    onChoose(buildCompanyChoice(action, mode, current, s, confirmMissing));
  };

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/40" data-testid="company-suggestion-modal">
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className="w-[min(640px,94vw)] max-h-[86vh] overflow-y-auto bg-white rounded-[4px] shadow-xl border border-[#cbd6e2] outline-none"
      >
        <div className="px-4 py-3 border-b border-[#eaf0f6]">
          <h3 id={titleId} className="text-[15px] font-semibold text-[#33475b]">{title || 'Empresa do negócio'}</h3>
          <p className="text-[12px] text-[#516f90] mt-0.5" data-testid="company-suggestion-intro">{suggestionIntroText(mode, current)}</p>
        </div>
        <ul className="divide-y divide-[#eaf0f6]">
          {suggestions.length === 0 && <li className="px-4 py-3 text-[12px] text-[#516f90]">Nenhuma sugestão encontrada.</li>}
          {suggestions.map((s) => (
            <li key={s.companyId} className="px-4 py-2.5" data-testid={'company-suggestion-' + s.companyId}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[13px] font-semibold text-[#33475b] truncate">{s.companyName}</div>
                  <div className="text-[11px] text-[#516f90]">
                    {[s.companyCnpj || 'Sem CNPJ', s.companyCity && s.companyState ? s.companyCity + '/' + s.companyState : '', COMPANY_BASE_BADGE[s.base]]
                      .filter(Boolean)
                      .join(' • ')}
                  </div>
                  <div className="text-[11px] text-[#7c98b6] mt-0.5">
                    <span className="font-semibold">{COMPANY_BAND_LABEL[s.band]} ({s.score}/100)</span> — {s.note}
                  </div>
                </div>
                <div className="flex flex-col gap-1 shrink-0">
                  {actions.merge && (
                    <button type="button" disabled={busy} data-testid={'company-suggestion-merge-' + s.companyId} onClick={() => choose('MERGE', s)} className="px-2.5 py-1 text-[12px] rounded-[3px] bg-[#ff7a59] text-white disabled:opacity-50 cursor-pointer">
                      Unificar
                    </button>
                  )}
                  <button type="button" disabled={busy} data-testid={'company-suggestion-use-' + s.companyId} onClick={() => choose('USE', s)} className="px-2.5 py-1 text-[12px] rounded-[3px] border border-[#cbd6e2] text-[#33475b] disabled:opacity-50 cursor-pointer">
                    {mode === 'UNIFY' && current ? 'Usar sem unificar' : 'Usar esta empresa'}
                  </button>
                </div>
              </div>
            </li>
          ))}
        </ul>
        {error && (
          <div role="alert" className="px-4 py-2 text-[12px] text-rose-600" data-testid="company-suggestion-error">
            {error}
          </div>
        )}
        <div className="px-4 py-3 border-t border-[#eaf0f6] flex justify-between gap-2">
          <button type="button" disabled={busy} data-testid="company-suggestion-close" onClick={onClose} className="px-3 py-1.5 text-[12px] text-[#516f90] cursor-pointer">
            {closeLabel}
          </button>
          {actions.none && (
            <button type="button" disabled={busy} data-testid="company-suggestion-none" onClick={() => onChoose(buildCompanyChoice('CREATE', mode, current, null))} className="px-3 py-1.5 text-[12px] rounded-[3px] border border-[#cbd6e2] text-[#33475b] cursor-pointer">
              {noneLabel(mode, current)}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export default CompanySuggestionModal;

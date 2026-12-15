'use client';

import React from 'react';
import {
  COMPANY_BAND_LABEL,
  COMPANY_BASE_BADGE,
  buildCompanyChoice,
  canUnify,
  missingCnpjConfirmText,
  noneLabel,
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
  onChoose: (choice: CompanyChoicePayload) => void;
  onClose: () => void;
  /** Testes: confirmação injetável (padrão window.confirm). */
  confirmFn?: (text: string) => boolean;
}

/**
 * Sugestão de empresa ao criar um negócio (ERP e Kanban do CRM): Unificar, Usar sem unificar ou
 * Nenhuma. Nada é unificado sem o clique de quem cria o negócio.
 */
export function CompanySuggestionModal({ mode, current, suggestions, busy = false, error, title, onChoose, onClose, confirmFn }: CompanySuggestionModalProps) {
  const unify = canUnify(mode, current);
  const confirmer = confirmFn || ((t: string) => (typeof window !== 'undefined' ? window.confirm(t) : false));
  const choose = (action: 'MERGE' | 'USE', s: CompanySuggestionItem) => {
    let confirmMissing = false;
    if (action === 'MERGE' && s.requiresMissingCnpjConfirmation) {
      if (!confirmer(missingCnpjConfirmText(s))) return;
      confirmMissing = true;
    }
    onChoose(buildCompanyChoice(action, mode, current, s, confirmMissing));
  };
  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/40" data-testid="company-suggestion-modal" role="dialog" aria-modal="true">
      <div className="w-[min(640px,94vw)] max-h-[86vh] overflow-y-auto bg-white rounded-[4px] shadow-xl border border-[#cbd6e2]">
        <div className="px-4 py-3 border-b border-[#eaf0f6]">
          <h3 className="text-[15px] font-semibold text-[#33475b]">{title || 'Empresa do negócio'}</h3>
          <p className="text-[12px] text-[#516f90] mt-0.5">
            {unify && current
              ? 'Encontramos empresa(s) parecida(s) com "' + current.name + '" na outra base. Unificar junta os registros e fica sempre a empresa ligada ao ERP.'
              : 'Nenhuma empresa do CRM tem o mesmo CNPJ. Escolha uma sugestão ou crie uma nova.'}
          </p>
        </div>
        <ul className="divide-y divide-[#eaf0f6]">
          {suggestions.length === 0 && <li className="px-4 py-3 text-[12px] text-slate-500">Nenhuma sugestão encontrada.</li>}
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
                  {unify && (
                    <button type="button" disabled={busy} data-testid={'company-suggestion-merge-' + s.companyId} onClick={() => choose('MERGE', s)} className="px-2.5 py-1 text-[12px] rounded-[3px] bg-[#ff7a59] text-white disabled:opacity-50 cursor-pointer">
                      Unificar
                    </button>
                  )}
                  <button type="button" disabled={busy} data-testid={'company-suggestion-use-' + s.companyId} onClick={() => choose('USE', s)} className="px-2.5 py-1 text-[12px] rounded-[3px] border border-[#cbd6e2] text-[#33475b] disabled:opacity-50 cursor-pointer">
                    {unify ? 'Usar sem unificar' : 'Usar esta empresa'}
                  </button>
                </div>
              </div>
            </li>
          ))}
        </ul>
        {error && <div className="px-4 py-2 text-[12px] text-rose-600" data-testid="company-suggestion-error">{error}</div>}
        <div className="px-4 py-3 border-t border-[#eaf0f6] flex justify-between gap-2">
          <button type="button" disabled={busy} onClick={onClose} className="px-3 py-1.5 text-[12px] text-[#516f90] cursor-pointer">
            Decidir depois
          </button>
          <button type="button" disabled={busy} data-testid="company-suggestion-none" onClick={() => onChoose(buildCompanyChoice('CREATE', mode, current, null))} className="px-3 py-1.5 text-[12px] rounded-[3px] border border-[#cbd6e2] text-[#33475b] cursor-pointer">
            {noneLabel(mode, current)}
          </button>
        </div>
      </div>
    </div>
  );
}

export default CompanySuggestionModal;

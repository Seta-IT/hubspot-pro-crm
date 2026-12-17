'use client';

import React, { useEffect, useId, useRef, useState } from 'react';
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
import {
  DE_PARA_FIELDS,
  DE_PARA_LABELS,
  DIFFERENT_CNPJ_WARNING_UI,
  DIFFERENT_CNPJ_PERMISSION_MESSAGE_UI,
  canConfirmDeParaMerge,
  differentCnpjMergeBlockedByPermission,
  buildMergeSelectedPayload,
  canOpenMergeSelected,
  defaultFieldChoices,
  defaultSurvivorId,
  formatDeParaValue,
  hasDifferentCnpjs,
  type DeParaField,
  type MergeCandidateFields,
  type MergeSelectedPayload,
} from '../lib/company-merge-de-para-ui';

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
  onChoose: (choice: CompanyChoicePayload | MergeSelectedPayload) => void;
  onClose: () => void;
  /**
   * ERP (orçamento): permite marcar 2+ sugestões e mesclar com comparação de/para.
   * Marcéllo 16/12: "Eu escolho o que juntar, o sistema somente sugere".
   */
  allowMergeSelected?: boolean;
  /**
   * CISO B2 (17/12): a sessão tem a alçada de mesclar (canMergeAny do servidor). Sem ela, mesclar
   * sugestões com CNPJs diferentes fica desabilitado. Ausente = sem alçada (o servidor confere).
   */
  canMergeDifferentCnpj?: boolean;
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
  allowMergeSelected = false,
  canMergeDifferentCnpj = false,
}: CompanySuggestionModalProps) {
  const mergeSelectEnabled = allowMergeSelected && canMerge !== false;
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [compare, setCompare] = useState<null | {
    companies: MergeCandidateFields[];
    survivorId: string;
    choices: Record<DeParaField, string>;
    confirmedDifferent: boolean;
    loading: boolean;
    error: string | null;
  }>(null);

  const toggleSelected = (id: string) =>
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const openCompare = async () => {
    const picked = suggestions.filter((s) => selectedIds.includes(s.companyId));
    const base: MergeCandidateFields[] = picked.map((s) => ({
      id: s.companyId,
      name: s.companyName,
      cnpj: s.companyCnpj,
      city: s.companyCity || null,
      state: s.companyState || null,
      base: s.base,
    }));
    const survivorId = defaultSurvivorId(base);
    setCompare({ companies: base, survivorId, choices: defaultFieldChoices(base, survivorId), confirmedDifferent: false, loading: true, error: null });
    // Campos completos de cada empresa (domínio, segmento, porte...) para o de/para.
    const full = await Promise.all(
      base.map(async (b) => {
        try {
          const r = await fetch('/api/companies/' + encodeURIComponent(b.id) + '/record', { cache: 'no-store' });
          const j = r.ok ? await r.json().catch(() => null) : null;
          const d = j && j.data ? (j.data as Record<string, unknown>) : null;
          return d ? ({ ...b, ...Object.fromEntries(DE_PARA_FIELDS.map((f) => [f, d[f] ?? null])), id: b.id, name: String(d.name ?? b.name), base: b.base } as MergeCandidateFields) : b;
        } catch {
          return b;
        }
      })
    );
    setCompare((cur) =>
      cur ? { ...cur, companies: full, choices: defaultFieldChoices(full, cur.survivorId), loading: false } : cur
    );
  };

  const confirmMergeSelected = () => {
    if (!compare) return;
    const ids = compare.companies.map((c) => c.id);
    const diff = hasDifferentCnpjs(compare.companies);
    try {
      (onChoose as (c: MergeSelectedPayload) => void)(buildMergeSelectedPayload(ids, compare.survivorId, compare.choices, diff, compare.confirmedDifferent));
    } catch (e) {
      setCompare({ ...compare, error: e instanceof Error ? e.message : 'Não foi possível montar a mescla.' });
    }
  };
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
        {compare && (() => {
          const diff = hasDifferentCnpjs(compare.companies);
          const blockedByPermission = differentCnpjMergeBlockedByPermission(diff, canMergeDifferentCnpj);
          return (
            <div className="px-4 py-3 space-y-3" data-testid="company-merge-de-para">
              <p className="text-[12px] text-[#516f90]">
                Comparação de/para: escolha qual registro fica e qual valor permanece em cada campo. Contatos, negócios e associações das outras vão para a que ficar.
              </p>
              <fieldset className="space-y-1">
                <legend className="text-[12px] font-semibold text-[#33475b]">Registro que fica</legend>
                {compare.companies.map((c) => (
                  <label key={c.id} className="flex items-center gap-2 text-[12px] text-[#33475b] cursor-pointer">
                    <input
                      type="radio"
                      name={titleId + '-survivor'}
                      checked={compare.survivorId === c.id}
                      disabled={busy}
                      onChange={() => setCompare({ ...compare, survivorId: c.id })}
                      data-testid={'company-merge-survivor-' + c.id}
                    />
                    <span className="truncate">{c.name} <span className="text-[#7c98b6]">({c.cnpj || 'Sem CNPJ'})</span></span>
                  </label>
                ))}
              </fieldset>
              <div className="overflow-x-auto border border-[#eaf0f6] rounded-[3px]">
                <table className="w-full text-[11px] text-[#33475b]">
                  <thead className="bg-[#f5f8fa]">
                    <tr>
                      <th className="text-left px-2 py-1 font-semibold">Campo</th>
                      {compare.companies.map((c) => (
                        <th key={c.id} className="text-left px-2 py-1 font-semibold max-w-[160px] truncate">{c.name}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {DE_PARA_FIELDS.map((f) => (
                      <tr key={f} className="border-t border-[#eaf0f6]" data-testid={'company-merge-field-' + f}>
                        <td className="px-2 py-1 font-semibold whitespace-nowrap">{DE_PARA_LABELS[f]}</td>
                        {compare.companies.map((c) => (
                          <td key={c.id} className="px-2 py-1">
                            <label className="flex items-start gap-1 cursor-pointer">
                              <input
                                type="radio"
                                name={titleId + '-field-' + f}
                                checked={compare.choices[f] === c.id}
                                disabled={busy || compare.loading}
                                onChange={() => setCompare({ ...compare, choices: { ...compare.choices, [f]: c.id } })}
                                data-testid={'company-merge-choice-' + f + '-' + c.id}
                              />
                              <span className="break-words">{formatDeParaValue(c[f])}</span>
                            </label>
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {compare.loading && <p className="text-[11px] text-[#7c98b6]">Carregando os campos das empresas…</p>}
              {diff && (
                <div role="alert" className="rounded-[3px] border border-amber-300 bg-amber-50 px-3 py-2 text-[12px] text-amber-900 space-y-1" data-testid="company-merge-different-cnpj-warning">
                  <p className="font-semibold">{DIFFERENT_CNPJ_WARNING_UI}</p>
                  {blockedByPermission ? (
                    <p className="font-semibold" data-testid="company-merge-different-cnpj-no-permission">{DIFFERENT_CNPJ_PERMISSION_MESSAGE_UI}</p>
                  ) : (
                  <label className="flex items-start gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={compare.confirmedDifferent}
                      disabled={busy}
                      onChange={(e) => setCompare({ ...compare, confirmedDifferent: e.target.checked })}
                      data-testid="company-merge-confirm-different-cnpj"
                    />
                    <span>Confirmo que quero mesclar estas empresas mesmo com CNPJs diferentes.</span>
                  </label>
                  )}
                </div>
              )}
              {(compare.error || error) && (
                <div role="alert" className="text-[12px] text-rose-600" data-testid="company-merge-de-para-error">{compare.error || error}</div>
              )}
              <div className="flex justify-between gap-2 pt-1">
                <button type="button" disabled={busy} onClick={() => setCompare(null)} data-testid="company-merge-de-para-back" className="px-3 py-1.5 text-[12px] text-[#516f90] cursor-pointer">
                  Voltar
                </button>
                <button
                  type="button"
                  disabled={
                    !canConfirmDeParaMerge({
                      busy,
                      loading: compare.loading,
                      differentCnpjs: diff,
                      confirmedDifferent: compare.confirmedDifferent,
                      canMergeDifferentCnpj,
                    })
                  }
                  onClick={confirmMergeSelected}
                  data-testid="company-merge-de-para-confirm"
                  className="px-3 py-1.5 text-[12px] rounded-[3px] bg-[#ff7a59] text-white disabled:opacity-50 cursor-pointer"
                >
                  Mesclar e vincular ao negócio
                </button>
              </div>
            </div>
          );
        })()}
        {!compare && (
        <>
        <ul className="divide-y divide-[#eaf0f6]">
          {suggestions.length === 0 && <li className="px-4 py-3 text-[12px] text-[#516f90]">Nenhuma sugestão encontrada.</li>}
          {suggestions.map((s) => (
            <li key={s.companyId} className="px-4 py-2.5" data-testid={'company-suggestion-' + s.companyId}>
              <div className="flex items-start justify-between gap-3">
                {mergeSelectEnabled && (
                  <input
                    type="checkbox"
                    className="mt-1 shrink-0 cursor-pointer"
                    checked={selectedIds.includes(s.companyId)}
                    disabled={busy}
                    onChange={() => toggleSelected(s.companyId)}
                    aria-label={'Selecionar ' + s.companyName + ' para mesclar'}
                    data-testid={'company-suggestion-select-' + s.companyId}
                  />
                )}
                <div className="min-w-0 flex-1">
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
        {mergeSelectEnabled && suggestions.length >= 2 && (
          <div className="px-4 py-2 border-t border-[#eaf0f6] flex items-center justify-between gap-2" data-testid="company-merge-selected-bar">
            <span className="text-[11px] text-[#516f90]">
              {selectedIds.length < 2 ? 'Marque 2 ou mais sugestões para mesclar (de/para).' : selectedIds.length + ' sugestões marcadas.'}
            </span>
            <button
              type="button"
              disabled={busy || !canOpenMergeSelected(selectedIds, canMerge)}
              onClick={() => void openCompare()}
              data-testid="company-merge-selected-open"
              className="px-2.5 py-1 text-[12px] rounded-[3px] bg-[#ff7a59] text-white disabled:opacity-50 cursor-pointer"
            >
              Mesclar selecionadas
            </button>
          </div>
        )}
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
        </>
        )}
      </div>
    </div>
  );
}

export default CompanySuggestionModal;

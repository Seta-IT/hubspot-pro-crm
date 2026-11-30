'use client';

import React, { useState } from 'react';
import { Edit3, X } from 'lucide-react';
import { CannotDeleteModal } from './CannotDeleteModal';
import {
  formatBrPhoneMask,
  formatCnpjMask,
  formatCpfMask,
  validateDocumentByPersonType,
} from '../../modules/data-health/validators';

/**
 * Modal genérico de cadastro/edição (ex.: "Cadastro rápido" de item na tela Itens).
 * Separado de ErpEditModals para ser reutilizado pelo campo de produtos (CatalogItemPicker)
 * sem importação circular.
 */
export interface GenericFieldSpec {
  key: string;
  label: string;
  /** integer: só números inteiros (ex.: Estoque Disponível). */
  type?: 'text' | 'number' | 'integer' | 'select' | 'textarea';
  options?: string[];
  placeholder?: string;
}

/**
 * Campos da tela "Novo Item no Catálogo" / "Editar Item" (cadastro rápido).
 * Categoria, natureza fiscal e qtd locada não aparecem na tela: o cadastro mantém os padrões
 * (catalogQuickCreateInitialValues) e a edição mantém os valores já gravados no item.
 */
export const CATALOG_ITEM_EDITOR_FIELDS: GenericFieldSpec[] = [
  { key: 'gestaoClickCode', label: 'Código / SKU *' },
  { key: 'name', label: 'Descrição do Equipamento / Serviço *' },
  { key: 'ncmOrLc116', label: 'Classificação NCM / Item LC 116' },
  { key: 'cfopDefault', label: 'CFOP Padrão (5.908 / 5.102 / 5.933 / 5.303)' },
  { key: 'stockAvailable', label: 'Estoque Disponível', type: 'integer' },
  { key: 'monthlyRentalPrice', label: 'Valor Mensal de Locação (R$)', type: 'number' },
  { key: 'saleOrSetupPrice', label: 'Valor de venda', type: 'number' },
  { key: 'costPrice', label: 'Valor de custo', type: 'number' },
];

/** Estoque só aceita inteiros: "0.98" vira 1, vazio/ inválido vira 0. */
export function toIntegerStock(value: unknown): number {
  const n = Number(String(value ?? '').replace(',', '.'));
  return Number.isFinite(n) ? Math.round(n) : 0;
}

/** Título e valores iniciais do "Cadastro rápido" de item (tela Itens e campo de produtos/serviços). */
export const CATALOG_QUICK_CREATE_TITLE = 'Novo Item no Catálogo (SKU, CFOP, Locação & Setup/Venda)';

export function catalogQuickCreateInitialValues(isService: boolean, name = ''): Record<string, unknown> {
  return {
    gestaoClickCode: '',
    name,
    category: isService ? 'SERVICO_TECNICO_LC116' : 'EQUIPAMENTO_LOCACAO',
    fiscalNature: isService ? 'SERVICO_TECNICO_TI_TELECOM' : 'LOCACAO_BENS_MOVEIS',
    ncmOrLc116: '',
    cfopDefault: isService ? '5.933' : '5.908',
    stockAvailable: 0,
    stockRentedInClients: 0,
    monthlyRentalPrice: 0,
    saleOrSetupPrice: 0,
    costPrice: 0,
  };
}

export function GenericRecordEditModal({
  title,
  initialValues,
  fields,
  readOnly = false,
  onClose,
  onSave,
  onDelete,
  deleteInUse = false,
  deleteUsageText,
}: {
  title: string;
  initialValues: Record<string, unknown>;
  fields: GenericFieldSpec[];
  readOnly?: boolean;
  onClose: () => void;
  onSave: (values: Record<string, unknown>) => Promise<void>;
  onDelete?: () => Promise<void>;
  deleteInUse?: boolean;
  deleteUsageText?: string;
}) {
  const [values, setValues] = useState<Record<string, unknown>>(() => ({ ...initialValues }));
  const [isReadOnly, setIsReadOnly] = useState<boolean>(Boolean(readOnly));
  const [confirmDelete, setConfirmDelete] = useState<boolean>(false);
  const [showInUseModal, setShowInUseModal] = useState(false);
  const [deleting, setDeleting] = useState<boolean>(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const cnpjFieldSpec = fields.find((f) => /cnpj|cpf/i.test(f.key));
  const rawDocVal = cnpjFieldSpec ? String(values[cnpjFieldSpec.key] ?? '') : '';
  const docDigits = rawDocVal.replace(/\D/g, '');
  const docFeedback =
    cnpjFieldSpec && docDigits.length > 0
      ? validateDocumentByPersonType(rawDocVal, docDigits.length <= 11 ? 'PF' : 'PJ')
      : null;
  const hasInvalidDoc = Boolean(docFeedback && !docFeedback.isValid);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (hasInvalidDoc && docFeedback) {
      setErrorMsg(`${docFeedback.message}. Corrija o documento antes de salvar.`);
      return;
    }
    setErrorMsg(null);
    setSaving(true);
    const toSave = { ...values };
    for (const f of fields) {
      if (f.type === 'integer' && f.key in toSave) toSave[f.key] = toIntegerStock(toSave[f.key]);
    }
    try {
      await onSave(toSave);
    } finally {
      setSaving(false);
    }
  };

  const isWide = fields.length > 6;

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/70 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
      {showInUseModal && (
        <CannotDeleteModal text={deleteUsageText || "Este registro está em uso."} onClose={() => setShowInUseModal(false)} />
      )}
      <div
        className={`bg-white rounded-lg border border-slate-300 shadow-2xl ${
          isWide ? 'max-w-2xl' : 'max-w-lg'
        } w-full overflow-hidden my-8`}
      >
        <div className="px-6 py-4 bg-[#1e3a6e] text-white flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Edit3 className="w-4 h-4 text-slate-200" />
            <h3 className="text-sm font-semibold">
              {isReadOnly ? title.replace(/^Editar/i, 'Consultar') : title}
            </h3>
          </div>
          <div className="flex items-center gap-2">
            {isReadOnly && (
              <button
                type="button"
                onClick={() => setIsReadOnly(false)}
                className="px-2.5 py-1 rounded text-xs font-semibold cursor-pointer bg-white border border-slate-300 text-slate-700 hover:bg-slate-50"
              >
                Habilitar Edição
              </button>
            )}
            <button type="button" onClick={onClose} className="text-slate-300 hover:text-white cursor-pointer">
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-3 text-xs max-h-[82vh] overflow-y-auto">
          <fieldset disabled={isReadOnly} className={isWide ? 'grid grid-cols-1 sm:grid-cols-2 gap-3' : 'space-y-3'}>
            {fields.map((f) => {
              const isFullSpan =
                f.type === 'textarea' ||
                f.key === 'name' ||
                f.key === 'description' ||
                f.key === 'technicalReport' ||
                f.key === 'itemsSummary' ||
                f.key === 'nfeAccessKey';
              return (
                <div key={f.key} className={isWide && isFullSpan ? 'sm:col-span-2' : undefined}>
                  <label className="block font-semibold text-slate-700 mb-1">{f.label}</label>
                  {f.type === 'select' && f.options ? (
                    <select
                      value={String(values[f.key] ?? f.options[0] ?? '')}
                      onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}
                      className="w-full px-3 py-2 rounded border border-slate-300 bg-white"
                    >
                      {f.options.map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                    </select>
                  ) : f.type === 'textarea' ? (
                    <textarea
                      rows={2}
                      placeholder={f.placeholder}
                      value={String(values[f.key] ?? '')}
                      onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}
                      className="w-full px-3 py-2 rounded border border-slate-300"
                    />
                  ) : (
                    <div>
                      <input
                        type={f.type === 'number' || f.type === 'integer' ? 'number' : 'text'}
                        step={f.type === 'number' ? '0.01' : f.type === 'integer' ? '1' : undefined}
                        inputMode={f.type === 'integer' ? 'numeric' : undefined}
                        onBlur={
                          f.type === 'integer'
                            ? (e) => setValues((prev) => ({ ...prev, [f.key]: toIntegerStock(e.target.value) }))
                            : undefined
                        }
                        placeholder={
                          f.placeholder ||
                          (/cnpj/i.test(f.key)
                            ? '00.000.000/0000-00'
                            : /phone|telefone/i.test(f.key)
                              ? '(00) 00000-0000'
                              : undefined)
                        }
                        value={String(values[f.key] ?? '')}
                        onChange={(e) => {
                          let nextVal: unknown =
                            f.type === 'number'
                              ? Number(e.target.value)
                              : e.target.value;
                          if (typeof nextVal === 'string') {
                            if (/cnpj|cpf/i.test(f.key)) {
                              const d = nextVal.replace(/\D/g, '');
                              nextVal = d.length <= 11 && /cpf/i.test(f.label) ? formatCpfMask(d) : formatCnpjMask(d);
                            } else if (/phone|telefone/i.test(f.key)) {
                              nextVal = formatBrPhoneMask(nextVal);
                            }
                          }
                          setErrorMsg(null);
                          setValues({
                            ...values,
                            [f.key]: nextVal,
                          });
                        }}
                        className={`w-full px-3 py-2 rounded border ${
                          /cnpj|cpf/i.test(f.key) && docFeedback
                            ? docFeedback.isValid
                              ? 'border-slate-200 bg-slate-50 font-mono'
                              : 'border-rose-500 bg-rose-50/40 text-rose-900 font-mono'
                            : 'border-slate-300'
                        }`}
                      />
                      {/cnpj|cpf/i.test(f.key) && docFeedback && (
                        <span
                          className={`block text-[10px] font-semibold mt-1 ${
                            docFeedback.isValid ? 'text-slate-800' : 'text-rose-600'
                          }`}
                        >
                          {docFeedback.message}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </fieldset>

          {errorMsg && (
            <div className="p-2.5 rounded bg-rose-50 border border-rose-300 text-rose-800 font-semibold text-xs">
              {errorMsg}
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t">
            <div>
              {!isReadOnly && onDelete && (
                deleteInUse ? (
                  <button
                    type="button"
                    title="Em uso"
                    aria-disabled
                    onClick={() => setShowInUseModal(true)}
                    className="px-3 py-1.5 rounded border border-slate-200 bg-slate-50 text-slate-400 font-semibold cursor-not-allowed"
                  >
                    Excluir Registro
                  </button>
                ) : !confirmDelete ? (
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(true)}
                    className="px-3 py-1.5 rounded border border-rose-300 bg-rose-50 hover:bg-rose-100 text-rose-700 font-semibold cursor-pointer"
                  >
                    Excluir Registro
                  </button>
                ) : (
                  <div className="flex items-center gap-1.5 p-1.5 rounded bg-rose-50 border border-rose-300">
                    <span className="font-semibold text-rose-800">Confirmar exclusão?</span>
                    <button
                      type="button"
                      disabled={deleting}
                      onClick={async () => {
                        setDeleting(true);
                        try {
                          await onDelete();
                          onClose();
                        } finally {
                          setDeleting(false);
                        }
                      }}
                      className="px-2.5 py-1 rounded bg-rose-600 text-white font-semibold cursor-pointer"
                    >
                      {deleting ? 'Excluindo...' : 'Sim, Excluir'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(false)}
                      className="px-2 py-1 rounded border bg-white text-slate-700 font-semibold cursor-pointer"
                    >
                      Não
                    </button>
                  </div>
                )
              )}
            </div>
            <div className="flex items-center gap-2">
              <button type="button" onClick={onClose} className="px-4 py-2 rounded border font-semibold cursor-pointer">
                {isReadOnly ? 'Fechar Consulta' : 'Cancelar'}
              </button>
              {isReadOnly ? (
                <button
                  type="button"
                  onClick={() => setIsReadOnly(false)}
                  className="px-5 py-2 rounded font-semibold cursor-pointer bg-white border border-slate-300 text-slate-700 hover:bg-slate-50"
                >
                  Editar Registro
                </button>
              ) : (
                <button type="submit" disabled={saving || hasInvalidDoc} className="px-5 py-2 rounded font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed bg-white border border-slate-300 text-slate-700 hover:bg-slate-50">
                  {saving ? 'Salvando...' : 'Salvar Registro'}
                </button>
              )}
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}

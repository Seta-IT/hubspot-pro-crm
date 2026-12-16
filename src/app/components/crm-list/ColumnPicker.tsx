'use client';
import React, { useState } from 'react';
import { ArrowDown, ArrowUp, X } from 'lucide-react';
import { moveColumn, toggleColumn } from '../../lib/crm-list';

export interface ColumnPickerProps {
  available: Array<{ id: string; label: string }>;
  selected: string[];
  onSave: (ids: string[]) => void;
  onClose: () => void;
  onReset?: () => void;
  testId: string;
}

/** Escolher e ordenar colunas (salvo na visualização). */
export default function ColumnPicker({ available, selected, onSave, onClose, onReset, testId }: ColumnPickerProps) {
  const [cols, setCols] = useState<string[]>(selected);
  const [q, setQ] = useState('');
  const label = (id: string) => available.find((c) => c.id === id)?.label || id;
  const list = available.filter((c) => c.label.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Escolher colunas" data-testid={testId + '-columns-modal'}>
      <button type="button" aria-label="Fechar" className="absolute inset-0 bg-[#2d3e50]/40 cursor-default" onClick={onClose} />
      <div className="relative w-full max-w-2xl bg-white rounded-[6px] shadow-xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3.5 bg-[#00a4bd] text-white">
          <h2 className="text-sm font-semibold">Escolher quais colunas exibir</h2>
          <button type="button" onClick={onClose} aria-label="Fechar" className="cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 divide-y sm:divide-y-0 sm:divide-x divide-[#cbd6e2]">
          <div className="p-4 space-y-2">
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Pesquisar propriedades" aria-label="Pesquisar propriedades" className="w-full px-2.5 py-1.5 rounded border border-[#cbd6e2] text-xs" />
            <div className="max-h-72 overflow-y-auto space-y-1">
              {list.map((c) => (
                <label key={c.id} className="flex items-center gap-2 text-xs text-[#33475b] cursor-pointer">
                  <input type="checkbox" checked={cols.includes(c.id)} onChange={() => setCols((x) => toggleColumn(x, c.id))} />
                  {c.label}
                </label>
              ))}
            </div>
          </div>
          <div className="p-4">
            <div className="text-[11px] font-semibold uppercase text-[#516f90] mb-2">Colunas selecionadas ({cols.length})</div>
            <ol className="max-h-80 overflow-y-auto space-y-1">
              {cols.map((id, i) => (
                <li key={id} className="flex items-center gap-1 px-2 py-1.5 rounded border border-[#dfe3eb] bg-[#f5f8fa] text-xs text-[#33475b]">
                  <span className="flex-1 truncate">{label(id)}</span>
                  <button type="button" aria-label={'Mover ' + label(id) + ' para cima'} disabled={i === 0} onClick={() => setCols((x) => moveColumn(x, id, -1))} className="p-0.5 disabled:opacity-30 cursor-pointer">
                    <ArrowUp className="w-3 h-3" />
                  </button>
                  <button type="button" aria-label={'Mover ' + label(id) + ' para baixo'} disabled={i === cols.length - 1} onClick={() => setCols((x) => moveColumn(x, id, 1))} className="p-0.5 disabled:opacity-30 cursor-pointer">
                    <ArrowDown className="w-3 h-3" />
                  </button>
                  <button type="button" aria-label={'Remover ' + label(id)} disabled={cols.length <= 1} onClick={() => setCols((x) => toggleColumn(x, id))} className="p-0.5 disabled:opacity-30 cursor-pointer">
                    <X className="w-3 h-3" />
                  </button>
                </li>
              ))}
            </ol>
          </div>
        </div>
        <div className="flex items-center justify-between gap-2 px-5 py-3 border-t border-[#cbd6e2] bg-[#f5f8fa]">
          {onReset ? (
            <button type="button" onClick={onReset} className="text-xs font-semibold text-[#0091ae] hover:underline cursor-pointer">
              Restaurar colunas padrão
            </button>
          ) : (
            <span />
          )}
          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} className="px-3 py-1.5 rounded-[4px] border border-[#cbd6e2] bg-white text-xs font-semibold text-[#33475b] cursor-pointer">
              Cancelar
            </button>
            <button type="button" onClick={() => onSave(cols)} className="px-3 py-1.5 rounded-[4px] bg-[#425b76] text-white text-xs font-semibold cursor-pointer" data-testid={testId + '-columns-apply'}>
              Aplicar
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

'use client';
import React from 'react';
import { X } from 'lucide-react';
import type { CrmFilterDef } from './types';

export interface FiltersPanelProps {
  filters: CrmFilterDef[];
  values: Record<string, string>;
  onChange: (id: string, value: string) => void;
  onClear: () => void;
  onClose: () => void;
  testId: string;
}

/** Painel lateral "Todos os filtros". */
export default function FiltersPanel({ filters, values, onChange, onClear, onClose, testId }: FiltersPanelProps) {
  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label="Todos os filtros" data-testid={testId + '-filters-panel'}>
      <button type="button" aria-label="Fechar" className="absolute inset-0 bg-[#2d3e50]/30 cursor-default" onClick={onClose} />
      <aside className="relative w-full max-w-sm h-full bg-white shadow-xl flex flex-col">
        <div className="flex items-center justify-between px-5 py-4 bg-[#00a4bd] text-white">
          <h2 className="text-sm font-semibold">Todos os filtros</h2>
          <button type="button" onClick={onClose} aria-label="Fechar" className="cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-5 space-y-3">
          {filters.map((f) => (
            <label key={f.id} className="block text-[11px] font-semibold text-[#516f90]">
              {f.label}
              <select
                value={values[f.id] || ''}
                onChange={(e) => onChange(f.id, e.target.value)}
                className="mt-1 w-full px-2 py-1.5 rounded border border-[#cbd6e2] text-xs text-[#33475b]"
              >
                <option value="">Qualquer</option>
                {f.options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
        <div className="flex items-center justify-between gap-2 px-5 py-3 border-t border-[#cbd6e2]">
          <button type="button" onClick={onClear} className="text-xs font-semibold text-[#0091ae] hover:underline cursor-pointer">
            Limpar tudo
          </button>
          <button type="button" onClick={onClose} className="px-3 py-1.5 rounded-[4px] bg-[#425b76] text-white text-xs font-semibold cursor-pointer">
            Aplicar
          </button>
        </div>
      </aside>
    </div>
  );
}

'use client';
import React from 'react';
import { Pencil, Plus, SlidersHorizontal, X } from 'lucide-react';
import type { CrmFilterDef } from './types';

export interface QuickFiltersProps {
  filters: CrmFilterDef[];
  values: Record<string, string>;
  onChange: (id: string, value: string) => void;
  onOpenAll: () => void;
  onClear: () => void;
  activeCount: number;
  testId: string;
}

const PILL = 'max-w-[220px] pl-2.5 pr-6 py-1 rounded-full border text-[11px] font-semibold cursor-pointer appearance-none bg-no-repeat';

/** Filtros rápidos em linha + "+", lápis e "Todos os filtros". */
export default function QuickFilters({ filters, values, onChange, onOpenAll, onClear, activeCount, testId }: QuickFiltersProps) {
  return (
    <div className="flex flex-wrap items-center gap-1.5" data-testid={testId + '-quick-filters'}>
      {filters.map((f) => {
        const v = values[f.id] || '';
        const on = Boolean(v);
        return (
          <div key={f.id} className="relative">
            <select
              value={v}
              onChange={(e) => onChange(f.id, e.target.value)}
              aria-label={f.label}
              className={PILL + ' ' + (on ? 'bg-[#e5f5f8] border-[#0091ae] text-[#0091ae]' : 'bg-white border-[#cbd6e2] text-[#33475b] hover:bg-[#f5f8fa]')}
              data-testid={testId + '-filter-' + f.id}
            >
              <option value="">{f.label}</option>
              {f.options.map((o) => (
                <option key={o.value} value={o.value}>
                  {f.label}: {o.label}
                </option>
              ))}
            </select>
            <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[9px] text-[#516f90]">▾</span>
          </div>
        );
      })}
      <button type="button" onClick={onOpenAll} aria-label="Adicionar filtro" title="Adicionar filtro" className="p-1 rounded text-[#0091ae] hover:bg-[#eaf0f6] cursor-pointer">
        <Plus className="w-3.5 h-3.5" />
      </button>
      <button type="button" onClick={onOpenAll} aria-label="Editar filtros" title="Editar filtros" className="p-1 rounded text-[#0091ae] hover:bg-[#eaf0f6] cursor-pointer">
        <Pencil className="w-3.5 h-3.5" />
      </button>
      <button type="button" onClick={onOpenAll} className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-[#0091ae] hover:underline cursor-pointer" data-testid={testId + '-all-filters'}>
        <SlidersHorizontal className="w-3.5 h-3.5" /> Todos os filtros{activeCount ? ' (' + activeCount + ')' : ''}
      </button>
      {activeCount ? (
        <button type="button" onClick={onClear} className="inline-flex items-center gap-0.5 px-1 text-[11px] font-semibold text-[#516f90] hover:text-[#33475b] cursor-pointer" data-testid={testId + '-clear-filters'}>
          <X className="w-3 h-3" /> Limpar filtros
        </button>
      ) : null}
    </div>
  );
}

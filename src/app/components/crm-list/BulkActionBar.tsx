'use client';
import React, { useState } from 'react';
import { X } from 'lucide-react';
import type { CrmBulkAction } from './types';

export interface BulkActionBarProps {
  label: string;
  actions: CrmBulkAction[];
  onClear: () => void;
  testId: string;
}

/** Barra de ações em massa (aparece com linhas selecionadas). */
export default function BulkActionBar({ label, actions, onClear, testId }: BulkActionBarProps) {
  const [moreOpen, setMoreOpen] = useState(false);
  const inline = actions.filter((a) => !a.overflow);
  const more = actions.filter((a) => a.overflow);
  const btn = (a: CrmBulkAction, menu = false) => (
    <button
      key={a.id}
      type="button"
      onClick={() => {
        setMoreOpen(false);
        a.onClick?.();
      }}
      disabled={a.disabled}
      title={a.hint || undefined}
      aria-label={a.hint && a.disabled ? a.label + ' (' + a.hint + ')' : a.label}
      className={
        (menu ? 'w-full text-left px-3 py-1.5 ' : 'px-2 py-1 rounded ') +
        'inline-flex items-center gap-1 text-xs font-semibold cursor-pointer disabled:cursor-not-allowed disabled:opacity-45 ' +
        (a.danger ? 'text-[#d9374b] hover:bg-[#fde8ea]' : 'text-[#0091ae] hover:bg-[#e5f5f8]')
      }
      data-testid={testId + '-bulk-' + a.id}
    >
      {a.icon}
      {a.label}
    </button>
  );
  return (
    <div className="flex flex-wrap items-center gap-1 px-3 py-1.5 bg-[#f5f8fa] border border-[#cbd6e2] rounded-[4px]" role="toolbar" aria-label="Ações em massa" data-testid={testId + '-bulk-bar'}>
      <span className="text-xs font-semibold text-[#33475b] mr-2">{label}</span>
      {inline.map((a) => btn(a))}
      {more.length ? (
        <div className="relative">
          <button type="button" onClick={() => setMoreOpen((v) => !v)} aria-expanded={moreOpen} className="px-2 py-1 rounded text-xs font-semibold text-[#0091ae] hover:bg-[#e5f5f8] cursor-pointer" data-testid={testId + '-bulk-more'}>
            Mais ▾
          </button>
          {moreOpen ? <div className="absolute z-30 left-0 mt-1 w-60 rounded-[4px] border border-[#cbd6e2] bg-white shadow-lg py-1">{more.map((a) => btn(a, true))}</div> : null}
        </div>
      ) : null}
      <button type="button" onClick={onClear} aria-label="Limpar seleção" title="Limpar seleção" className="ml-auto p-1 rounded text-[#516f90] hover:bg-[#eaf0f6] cursor-pointer" data-testid={testId + '-bulk-clear'}>
        <X className="w-4 h-4" />
      </button>
    </div>
  );
}

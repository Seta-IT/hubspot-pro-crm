'use client';
import React, { useState } from 'react';
import { Plus, X } from 'lucide-react';
import type { CrmListView } from '../../lib/crm-list';

export interface ViewTabsProps {
  views: CrmListView[];
  activeId: string;
  onSelect: (id: string) => void;
  onCreate: (name: string) => void;
  onRemove?: (id: string) => void;
  canAdd: boolean;
  testId: string;
}

/** Abas de visualização: "Todos ...", "Meus ..." e "+" (nova visualização). */
export default function ViewTabs({ views, activeId, onSelect, onCreate, onRemove, canAdd, testId }: ViewTabsProps) {
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const submit = () => {
    const n = name.trim();
    if (n) onCreate(n);
    setName('');
    setAdding(false);
  };
  return (
    <div className="flex flex-wrap items-end gap-0.5 border-b border-[#cbd6e2]" role="tablist" aria-label="Visualizações" data-testid={testId + '-view-tabs'}>
      {views.map((v) => {
        const active = v.id === activeId;
        return (
          <div
            key={v.id}
            className={'group relative flex items-center rounded-t-[4px] border border-b-0 ' + (active ? 'bg-white border-[#cbd6e2] -mb-px' : 'bg-[#f5f8fa] border-transparent hover:bg-[#eaf0f6]')}
          >
            <button
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => onSelect(v.id)}
              className={'px-3.5 py-2 text-xs font-semibold cursor-pointer max-w-[220px] truncate ' + (active ? 'text-[#33475b]' : 'text-[#516f90]')}
              data-testid={testId + '-view-' + (v.builtin ? v.builtin : v.id)}
            >
              {v.name}
            </button>
            {!v.builtin && onRemove && active ? (
              <button type="button" aria-label={'Excluir visualização ' + v.name} title="Excluir visualização" onClick={() => onRemove(v.id)} className="pr-2 text-[#7c98b6] hover:text-[#33475b] cursor-pointer">
                <X className="w-3 h-3" />
              </button>
            ) : null}
            {active ? <span className="absolute top-0 left-0 right-0 h-[2px] bg-[#0091ae] rounded-t" /> : null}
          </div>
        );
      })}
      {adding ? (
        <form
          className="flex items-center gap-1 px-2 pb-1"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <input
            autoFocus
            value={name}
            maxLength={60}
            onChange={(e) => setName(e.target.value)}
            onBlur={submit}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setName('');
                setAdding(false);
              }
            }}
            placeholder="Nome da visualização"
            aria-label="Nome da nova visualização"
            className="px-2 py-1 rounded border border-[#cbd6e2] text-xs w-44"
          />
        </form>
      ) : (
        <button
          type="button"
          onClick={() => setAdding(true)}
          disabled={!canAdd}
          title={canAdd ? 'Criar visualização' : 'Limite de visualizações atingido'}
          aria-label="Criar visualização"
          className="ml-1 mb-1 p-1.5 rounded text-[#0091ae] hover:bg-[#eaf0f6] disabled:opacity-40 cursor-pointer"
          data-testid={testId + '-view-add'}
        >
          <Plus className="w-4 h-4" />
        </button>
      )}
    </div>
  );
}

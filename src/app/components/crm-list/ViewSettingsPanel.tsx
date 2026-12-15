'use client';
import React, { useState } from 'react';
import { Columns3, Copy, Download, Kanban, Link2, RotateCcw, Save, Share2, Table2, X } from 'lucide-react';
import type { CrmListDisplay, CrmListView } from '../../lib/crm-list';
import type { CrmSortOption } from './types';

export interface ViewSettingsPanelProps {
  view: CrmListView;
  dirty: boolean;
  canBoard: boolean;
  pipelines?: Array<{ id: string; name: string }>;
  filterSummary: string[];
  sortOptions: CrmSortOption[];
  columnsLabel: string;
  canExport: boolean;
  exporting?: boolean;
  canClone: boolean;
  onRename: (name: string) => void;
  onDisplay: (d: CrmListDisplay) => void;
  onPipeline?: (id: string) => void;
  onSort: (s: string) => void;
  onOpenColumns: () => void;
  onOpenFilters: () => void;
  onExport: () => void;
  onSave: () => void;
  onRestore: () => void;
  onClone: () => void;
  onClose: () => void;
  testId: string;
}

const H = 'text-[11px] font-semibold uppercase tracking-wide text-[#516f90]';
const ROW = 'w-full flex items-center gap-2 px-3 py-2 rounded-[4px] border border-[#cbd6e2] bg-white text-xs font-semibold text-[#33475b] hover:bg-[#f5f8fa] cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed';

/** Painel lateral "Exibir configurações" (abre pela engrenagem). */
export default function ViewSettingsPanel(p: ViewSettingsPanelProps) {
  const [name, setName] = useState(p.view.name);
  const soon = 'Em breve: as visualizações ficam salvas só neste navegador.';
  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label="Exibir configurações" data-testid={p.testId + '-settings-panel'}>
      <button type="button" aria-label="Fechar" className="absolute inset-0 bg-[#2d3e50]/30 cursor-default" onClick={p.onClose} />
      <aside className="relative w-full max-w-sm h-full bg-white shadow-xl flex flex-col">
        <div className="flex items-center justify-between px-5 py-4 bg-[#00a4bd] text-white">
          <h2 className="text-sm font-semibold">Exibir configurações</h2>
          <button type="button" onClick={p.onClose} aria-label="Fechar" className="cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs text-[#33475b]">
          <section className="space-y-2">
            <label className={H} htmlFor={p.testId + '-view-name'}>
              Nome da visualização
            </label>
            <input
              id={p.testId + '-view-name'}
              value={p.view.builtin ? p.view.name : name}
              disabled={Boolean(p.view.builtin)}
              maxLength={60}
              onChange={(e) => setName(e.target.value)}
              onBlur={() => name.trim() && name !== p.view.name && p.onRename(name)}
              title={p.view.builtin ? 'As visualizações padrão não podem ser renomeadas.' : undefined}
              className="w-full px-2.5 py-1.5 rounded border border-[#cbd6e2] disabled:bg-[#f5f8fa]"
            />
            <div className={H}>Tipo de exibição</div>
            <div className="inline-flex rounded-[4px] border border-[#cbd6e2] overflow-hidden">
              <button type="button" aria-pressed={p.view.display === 'table'} onClick={() => p.onDisplay('table')} className={'inline-flex items-center gap-1 px-3 py-1.5 font-semibold cursor-pointer ' + (p.view.display === 'table' ? 'bg-[#eaf0f6]' : 'bg-white')}>
                <Table2 className="w-3.5 h-3.5" /> Tabela
              </button>
              <button type="button" aria-pressed={p.view.display === 'board'} disabled={!p.canBoard} title={p.canBoard ? undefined : 'Quadro disponível só para negócios.'} onClick={() => p.onDisplay('board')} className={'inline-flex items-center gap-1 px-3 py-1.5 font-semibold border-l border-[#cbd6e2] cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ' + (p.view.display === 'board' ? 'bg-[#eaf0f6]' : 'bg-white')}>
                <Kanban className="w-3.5 h-3.5" /> Quadro
              </button>
            </div>
          </section>
          <section className="space-y-2">
            <div className={H}>Configurações da tabela</div>
            <button type="button" onClick={p.onOpenColumns} className={ROW} data-testid={p.testId + '-settings-columns'}>
              <Columns3 className="w-3.5 h-3.5 text-[#0091ae]" /> Escolher e ordenar colunas
              <span className="ml-auto text-[#516f90] font-normal">{p.columnsLabel}</span>
            </button>
          </section>
          <section className="space-y-2">
            <div className={H}>Dados</div>
            {p.pipelines && p.onPipeline ? (
              <label className="block font-semibold">
                Pipeline
                <select value={p.view.pipelineId || ''} onChange={(e) => p.onPipeline?.(e.target.value)} className="mt-1 w-full px-2 py-1.5 rounded border border-[#cbd6e2]">
                  {p.pipelines.map((pl) => (
                    <option key={pl.id} value={pl.id}>
                      {pl.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            <button type="button" onClick={p.onOpenFilters} className={ROW}>
              Filtros
              <span className="ml-auto text-[#516f90] font-normal truncate max-w-[160px]">{p.filterSummary.length ? p.filterSummary.join(', ') : 'Nenhum'}</span>
            </button>
            <label className="block font-semibold">
              Classificar por
              <select value={p.view.sort} onChange={(e) => p.onSort(e.target.value)} className="mt-1 w-full px-2 py-1.5 rounded border border-[#cbd6e2]">
                {p.sortOptions.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
          </section>
          <section className="space-y-2">
            <div className={H}>Compartilhamento</div>
            <button type="button" disabled title={soon} aria-label={'Copiar link para visualizar (' + soon + ')'} className={ROW}>
              <Link2 className="w-3.5 h-3.5" /> Copiar link para visualizar <span className="ml-auto text-[10px] text-[#7c98b6]">Em breve</span>
            </button>
            <button type="button" disabled title={soon} aria-label={'Gerenciar compartilhamento (' + soon + ')'} className={ROW}>
              <Share2 className="w-3.5 h-3.5" /> Gerenciar compartilhamento <span className="ml-auto text-[10px] text-[#7c98b6]">Em breve</span>
            </button>
            <button type="button" disabled={!p.canExport || p.exporting} title={p.canExport ? undefined : 'Seu perfil não tem a alçada "Exportar dados".'} onClick={p.onExport} className={ROW} data-testid={p.testId + '-settings-export'}>
              <Download className="w-3.5 h-3.5 text-[#0091ae]" /> {p.exporting ? 'Exportando...' : 'Exportar'}
            </button>
          </section>
        </div>
        <div className="px-5 py-3 border-t border-[#cbd6e2] space-y-2">
          <button type="button" onClick={p.onSave} disabled={!p.dirty} className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-[4px] bg-[#ff7a59] hover:bg-[#ff8f73] text-white text-xs font-semibold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed" data-testid={p.testId + '-settings-save'}>
            <Save className="w-3.5 h-3.5" /> Salvar alterações
          </button>
          <div className="flex gap-2">
            <button type="button" onClick={p.onRestore} disabled={!p.dirty} className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-[4px] border border-[#cbd6e2] text-xs font-semibold cursor-pointer disabled:opacity-45">
              <RotateCcw className="w-3.5 h-3.5" /> Restaurar o último salvamento
            </button>
            <button type="button" onClick={p.onClone} disabled={!p.canClone} className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-[4px] border border-[#cbd6e2] text-xs font-semibold cursor-pointer disabled:opacity-45">
              <Copy className="w-3.5 h-3.5" /> Clonar para nova exibição
            </button>
          </div>
        </div>
      </aside>
    </div>
  );
}

'use client';
import React from 'react';
import { CRM_LIST_PAGE_SIZES, pageCount, paginationWindow } from '../../lib/crm-list';

export interface PaginationProps {
  page: number;
  total: number;
  perPage: number;
  onPage: (page: number) => void;
  onPerPage: (perPage: number) => void;
  testId: string;
}

/** "‹ Voltar 1 2 3 … 11 Próximo ›" e "25 por página ▾". */
export default function Pagination({ page, total, perPage, onPage, onPerPage, testId }: PaginationProps) {
  const pages = pageCount(total, perPage);
  return (
    <div className="flex flex-wrap items-center justify-center gap-3 text-xs" data-testid={testId + '-pagination'}>
      <nav className="flex items-center gap-1" aria-label="Paginação">
        <button type="button" disabled={page <= 1} onClick={() => onPage(page - 1)} className="px-2 py-1 font-semibold text-[#0091ae] disabled:text-[#7c98b6] cursor-pointer disabled:cursor-default">
          ‹ Voltar
        </button>
        {paginationWindow(page, pages).map((p, i) =>
          p === '…' ? (
            <span key={'e' + i} className="px-1 text-[#7c98b6]">
              …
            </span>
          ) : (
            <button
              key={p}
              type="button"
              onClick={() => onPage(p)}
              aria-current={p === page ? 'page' : undefined}
              className={'min-w-[26px] px-1.5 py-1 rounded font-semibold cursor-pointer ' + (p === page ? 'border border-[#cbd6e2] bg-white text-[#33475b]' : 'text-[#0091ae] hover:bg-[#f5f8fa]')}
            >
              {p}
            </button>
          )
        )}
        <button type="button" disabled={page >= pages} onClick={() => onPage(page + 1)} className="px-2 py-1 font-semibold text-[#0091ae] disabled:text-[#7c98b6] cursor-pointer disabled:cursor-default">
          Próximo ›
        </button>
      </nav>
      <select value={perPage} onChange={(e) => onPerPage(Number(e.target.value))} aria-label="Registros por página" className="px-2 py-1 rounded border border-transparent hover:border-[#cbd6e2] bg-transparent text-xs font-semibold text-[#0091ae] cursor-pointer" data-testid={testId + '-per-page'}>
        {CRM_LIST_PAGE_SIZES.map((n) => (
          <option key={n} value={n}>
            {n} por página
          </option>
        ))}
      </select>
    </div>
  );
}

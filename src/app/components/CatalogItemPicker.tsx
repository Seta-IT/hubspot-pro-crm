'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import type { ErpCatalogItem } from '../../db/types';
import { formatBRL } from './ui-helpers';
import { filterCatalogProducts, findExactCatalogMatch } from '../lib/catalog-search';
import { createPortal } from 'react-dom';
import { FixedPortalMenu } from './FixedPortalMenu';
import {
  CATALOG_ITEM_EDITOR_FIELDS,
  CATALOG_QUICK_CREATE_TITLE,
  catalogQuickCreateInitialValues,
  GenericRecordEditModal,
} from './GenericRecordEditModal';

export {
  catalogPriceFor,
  catalogRentalPrice,
  filterCatalogProducts,
  findExactCatalogMatch,
  isServiceCatalogItem,
} from '../lib/catalog-search';

/** Estilo dos campos da grade de itens (orçamento e contrato). */
export const CATALOG_GRID_INPUT =
  'w-full h-8 px-2 rounded-[3px] border border-[#ced4da] bg-[#e9ecef] text-[12px] text-slate-800 focus:outline-none focus:border-[#1b2559] focus:bg-white';

export interface CatalogItemPickerProps {
  /** Itens já filtrados (produtos ou serviços ativos). */
  catalog: ErpCatalogItem[];
  /** Preço exibido na lista (o mesmo que entra na linha). */
  priceFor: (item: ErpCatalogItem) => number;
  /** Adiciona a linha: item do catálogo, ou null para "Adicionar novo" com o texto digitado. */
  onAdd: (found: ErpCatalogItem | null, freeText: string) => void;
  /**
   * Linha já preenchida: o campo mostra este texto e, ao escolher outro item do catálogo,
   * chama onSelectItem em vez de acrescentar uma linha.
   */
  value?: string;
  onSelectItem?: (item: ErpCatalogItem) => void;
  /** Prefixo dos data-testid (ex.: proposal-grid-produtos, contract-products). */
  testIdPrefix: string;
  placeholder?: string;
  disabled?: boolean;
  invalid?: boolean;
  maxResults?: number;
  /** Sobrescreve o estilo do campo (a grade do orçamento usa fundo branco). */
  inputClassName?: string;
  /** Grade de serviços: o cadastro rápido de "Adicionar novo" abre com os padrões de serviço da tela Itens. */
  catalogKind?: 'PRODUCT' | 'SERVICE';
}

/** Grava o item do cadastro rápido no catálogo (mesmo POST da tela Itens) e devolve o item criado. */
export async function createCatalogItemFromQuickForm(
  values: Record<string, unknown>,
  fetcher: typeof fetch = fetch
): Promise<ErpCatalogItem> {
  const res = await fetcher('/api/erp/catalog', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(values),
  });
  const j = await res.json().catch(() => null);
  if (!res.ok || !j?.data) {
    throw new Error(String(j?.error || 'Não foi possível salvar o item no catálogo.'));
  }
  return j.data as ErpCatalogItem;
}

/** Se o campo voltou a ter foco (limpar e escolher outro), o blur atrasado não fecha a lista. */
export function shouldCloseCatalogPickerAfterBlur(
  input: object | null | undefined,
  activeElement: object | null | undefined
): boolean {
  return !input || activeElement !== input;
}

/**
 * Campo de adicionar produto/serviço da grade de orçamentos, reutilizado no contrato.
 * Linha vazia sempre pronta: ao focar lista os primeiros itens; ao digitar filtra por nome,
 * código (ignorando separadores), marca e modelo; setas + Enter escolhem; "Adicionar novo"
 * inclui um item livre com o texto digitado. Depois de adicionar, o foco volta para o campo.
 * A listagem abre no FixedPortalMenu, acima do overflow da grade/modal.
 */
export function CatalogItemPicker({
  catalog,
  priceFor,
  onAdd,
  value,
  onSelectItem,
  testIdPrefix,
  placeholder = 'Digite para buscar',
  disabled = false,
  invalid = false,
  maxResults = 8,
  inputClassName,
  catalogKind = 'PRODUCT',
}: CatalogItemPickerProps) {
  /** Cadastro rápido aberto por "Adicionar novo" (nome = texto digitado). */
  const [quickCreateName, setQuickCreateName] = useState<string | null>(null);
  const [query, setQuery] = useState(value ?? '');
  const [open, setOpen] = useState(false);
  const [focused, setFocused] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const valueRef = useRef(value);
  valueRef.current = value;

  useEffect(() => {
    if (!focused) {
      setQuery(value ?? '');
      return;
    }
    // O pai limpou o produto (botão Limpar) com o campo ainda focado: esvazia e abre a lista.
    if (!(value ?? '').trim()) {
      setQuery('');
      setOpen(true);
    }
  }, [value, focused]);

  const matches = useMemo(() => {
    const q = query.trim();
    const pool = (catalog || []).filter((c) => c && c.isActive !== false);
    if (!q) return pool.slice(0, maxResults);
    return filterCatalogProducts(pool, q, maxResults);
  }, [catalog, query, maxResults]);

  const add = (found: ErpCatalogItem | null, rawText?: string) => {
    // Linha já preenchida (value/onSelectItem): escolher outro item troca o produto da linha.
    if (found && onSelectItem) {
      onSelectItem(found);
      setOpen(false);
      setFocused(false);
      setHighlight(0);
      return;
    }
    const text = (rawText ?? query).trim();
    if (!found && !text) return;
    onAdd(found, text);
    setQuery(value ?? '');
    setOpen(false);
    setHighlight(0);
    setTimeout(() => inputRef.current?.focus(), 0);
  };

  const keepOpenOnTouch = (e: React.PointerEvent | React.MouseEvent) => {
    e.preventDefault();
  };

  /**
   * Colar ou concluir um texto que casa exatamente com o catálogo já inclui a linha.
   * Na linha preenchida, o texto atual (value) não conta: sair do campo sem mudar nada não troca o item.
   */
  const autoSelectIfExact = (text: string): boolean => {
    const current = valueRef.current;
    if (current !== undefined && text.trim() === String(current).trim()) return false;
    const found = findExactCatalogMatch(catalog, text);
    if (!found) return false;
    add(found, text);
    return true;
  };

  const listOpen = open && !disabled && (!!query.trim() || matches.length > 0);

  return (
    <div className="relative" data-testid="catalog-item-picker">
      <input
        ref={inputRef}
        type="text"
        value={query}
        disabled={disabled}
        data-testid={`${testIdPrefix}-search`}
        placeholder={placeholder}
        autoComplete="off"
        role="combobox"
        aria-expanded={listOpen}
        aria-autocomplete="list"
        onFocus={() => {
          setFocused(true);
          setOpen(true);
          requestAnimationFrame(() => inputRef.current?.select());
        }}
        onBlur={() => {
          const text = inputRef.current?.value || query;
          setTimeout(() => {
            if (!shouldCloseCatalogPickerAfterBlur(inputRef.current, document.activeElement)) return;
            if (autoSelectIfExact(text)) return;
            setOpen(false);
            setFocused(false);
            if (valueRef.current !== undefined) setQuery(valueRef.current);
          }, 200);
        }}
        onPaste={(e) => {
          const pasted = e.clipboardData?.getData('text') ?? '';
          if (!pasted) return;
          const input = e.currentTarget;
          const start = input.selectionStart ?? query.length;
          const end = input.selectionEnd ?? query.length;
          const next = `${query.slice(0, start)}${pasted}${query.slice(end)}`;
          if (findExactCatalogMatch(catalog, next)) {
            e.preventDefault();
            autoSelectIfExact(next);
            return;
          }
          setQuery(next);
          setHighlight(0);
          setOpen(true);
          e.preventDefault();
        }}
        onChange={(e) => {
          const text = e.target.value;
          setQuery(text);
          setHighlight(0);
          if (autoSelectIfExact(text)) return;
          setOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setOpen(true);
            setHighlight((h) => Math.min(h + 1, Math.max(0, matches.length - 1)));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setHighlight((h) => Math.max(0, h - 1));
          } else if (e.key === 'Enter') {
            e.preventDefault();
            add(matches[highlight] || null);
          } else if (e.key === 'Escape') {
            setOpen(false);
          }
        }}
        className={`${inputClassName || CATALOG_GRID_INPUT} ${invalid ? 'border-rose-500' : ''}`}
      />
      <FixedPortalMenu
        open={listOpen}
        onClose={() => setOpen(false)}
        anchorRef={inputRef}
        width={560}
        estimatedHeight={320}
        align="stretch"
        testId={`${testIdPrefix}-dropdown`}
        role="listbox"
        className="p-0 rounded-[3px] border border-[#ced4da] shadow-lg"
      >
        <ul className="max-h-72 overflow-y-auto py-0.5" role="listbox">
          {matches.length === 0 && (
            <li className="px-3 py-2 text-[12px] text-slate-500">Nenhum item do catálogo encontrado.</li>
          )}
          {matches.map((c, i) => (
            <li key={c.id || c.gestaoClickCode} role="option" aria-selected={i === highlight}>
              <button
                type="button"
                onPointerDown={keepOpenOnTouch}
                onMouseDown={keepOpenOnTouch}
                onMouseEnter={() => setHighlight(i)}
                onClick={() => add(c)}
                className={`w-full text-left px-3 py-1.5 cursor-pointer ${
                  i === highlight ? 'bg-[#1b2559] text-white' : 'text-slate-800 hover:bg-slate-100'
                }`}
              >
                <div className="text-[13px] font-semibold leading-snug truncate">
                  {c.gestaoClickCode && !String(c.name || '').startsWith(c.gestaoClickCode)
                    ? `${c.gestaoClickCode} - ${c.name}`
                    : c.name}
                </div>
                <div className={`text-[10.5px] leading-tight ${i === highlight ? 'text-white/75' : 'text-slate-500'}`}>
                  {c.gestaoClickCode}
                  {' • '}
                  {formatBRL(priceFor(c))}
                </div>
              </button>
            </li>
          ))}
        </ul>
        {!onSelectItem && (
          <div className="p-1.5 border-t border-slate-100">
            <button
              type="button"
              onPointerDown={keepOpenOnTouch}
              onMouseDown={keepOpenOnTouch}
              onClick={() => {
                setOpen(false);
                setQuickCreateName(query.trim());
              }}
              className="w-full inline-flex items-center justify-center gap-1 h-8 rounded-[3px] bg-[#28a745] hover:bg-[#218838] disabled:opacity-60 text-white text-[12px] font-semibold cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> Adicionar novo
            </button>
          </div>
        )}
      </FixedPortalMenu>
      {quickCreateName !== null &&
        typeof document !== 'undefined' &&
        createPortal(
          // Acima do editor (z-50) e da lista em portal (z-[1000]). O submit do cadastro não sobe
          // para o formulário do orçamento (eventos do React atravessam o portal).
          <div
            className="relative z-[1100]"
            data-testid={`${testIdPrefix}-quick-create`}
            onSubmit={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
          >
            <GenericRecordEditModal
              title={CATALOG_QUICK_CREATE_TITLE}
              initialValues={catalogQuickCreateInitialValues(catalogKind === 'SERVICE', quickCreateName)}
              fields={CATALOG_ITEM_EDITOR_FIELDS}
              onClose={() => setQuickCreateName(null)}
              onSave={async (vals) => {
                let created: ErpCatalogItem;
                try {
                  created = await createCatalogItemFromQuickForm(vals);
                } catch (err) {
                  window.alert(err instanceof Error ? err.message : String(err));
                  return;
                }
                setQuickCreateName(null);
                // O item novo entra na linha atual com código, nome e valor.
                add(created, created.name);
              }}
            />
          </div>,
          document.body
        )}
    </div>
  );
}

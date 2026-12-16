'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  cloneCrmView,
  createCrmView,
  crmListStorageKey,
  isCrmViewDirty,
  loadCrmListState,
  removeCrmView,
  saveCrmListState,
  upsertCrmView,
  canAddCrmView,
  type CrmListObject,
  type CrmListState,
  type CrmListView,
} from '../../lib/crm-list';

export interface UseCrmListViewsOptions {
  object: CrmListObject;
  userKey: string | null | undefined;
  defaults: CrmListView[];
  allowedColumns: readonly string[];
  allowedFilters: readonly string[];
  allowedSorts: readonly string[];
}

export interface CrmListViewsApi {
  views: CrmListView[];
  activeId: string;
  saved: CrmListView;
  draft: CrmListView;
  dirty: boolean;
  canAdd: boolean;
  select: (id: string) => void;
  /** Muda o rascunho (filtros, ordenação, pipeline). Colunas, "por página" e exibição já ficam salvas. */
  patch: (p: Partial<CrmListView>) => void;
  setFilter: (id: string, value: string) => void;
  clearFilters: (keepSearch?: boolean) => void;
  save: () => void;
  restore: () => void;
  clone: () => void;
  create: (name: string) => void;
  rename: (name: string) => void;
  remove: (id: string) => void;
}

const AUTO_SAVE_KEYS: Array<keyof CrmListView> = ['columns', 'perPage', 'display'];

/** Visualizações por usuário em localStorage (sem banco). SSR: começa nas padrão e carrega no mount. */
export function useCrmListViews(opts: UseCrmListViewsOptions): CrmListViewsApi {
  const { object, userKey, defaults, allowedColumns, allowedFilters, allowedSorts } = opts;
  const key = crmListStorageKey(object, userKey);
  const parseOpts = useMemo(() => ({ allowedColumns, allowedFilters, allowedSorts }), [allowedColumns, allowedFilters, allowedSorts]);
  const [state, setState] = useState<CrmListState>(() => ({ views: defaults, activeId: defaults[0].id }));
  const [draft, setDraft] = useState<CrmListView>(defaults[0]);
  const loadedKey = useRef<string | null>(null);

  useEffect(() => {
    if (loadedKey.current === key) return;
    loadedKey.current = key;
    const storage = typeof window !== 'undefined' ? window.localStorage : null;
    const next = loadCrmListState(storage, key, defaults, parseOpts);
    setState(next);
    setDraft(next.views.find((v) => v.id === next.activeId) || next.views[0]);
  }, [key, defaults, parseOpts]);

  const persist = useCallback(
    (next: CrmListState) => {
      setState(next);
      saveCrmListState(typeof window !== 'undefined' ? window.localStorage : null, key, next);
    },
    [key]
  );

  const saved = state.views.find((v) => v.id === state.activeId) || state.views[0];

  const select = (id: string) => {
    const v = state.views.find((x) => x.id === id);
    if (!v) return;
    persist({ ...state, activeId: id });
    setDraft(v);
  };
  const patch = (p: Partial<CrmListView>) => {
    setDraft((d) => ({ ...d, ...p }));
    const auto = AUTO_SAVE_KEYS.filter((k) => k in p);
    if (auto.length) {
      const nextSaved: CrmListView = { ...saved };
      for (const k of auto) (nextSaved as unknown as Record<string, unknown>)[k] = (p as unknown as Record<string, unknown>)[k];
      persist(upsertCrmView(state, nextSaved));
    }
  };
  const setFilter = (id: string, value: string) =>
    setDraft((d) => {
      const filters = { ...d.filters };
      if (value) filters[id] = value;
      else delete filters[id];
      return { ...d, filters };
    });
  const clearFilters = (keepSearch = true) =>
    setDraft((d) => {
      const filters: Record<string, string> = keepSearch && d.filters.q ? { q: d.filters.q } : {};
      return { ...d, filters };
    });
  const save = () => persist(upsertCrmView(state, { ...draft, id: saved.id, builtin: saved.builtin, name: saved.builtin ? saved.name : draft.name }));
  const restore = () => setDraft(saved);
  const create = (name: string) => {
    if (!canAddCrmView(state)) return;
    const v = createCrmView({ ...draft, filters: {} }, name);
    persist(upsertCrmView(state, v));
    setDraft(v);
  };
  const clone = () => {
    if (!canAddCrmView(state)) return;
    const v = cloneCrmView({ ...draft, name: saved.name });
    persist(upsertCrmView(state, v));
    setDraft(v);
  };
  const rename = (name: string) => {
    if (saved.builtin) return;
    const n = name.trim().slice(0, 60);
    if (!n) return;
    persist(upsertCrmView(state, { ...saved, name: n }));
    setDraft((d) => ({ ...d, name: n }));
  };
  const remove = (id: string) => {
    const next = removeCrmView(state, id);
    persist(next);
    setDraft(next.views.find((v) => v.id === next.activeId) || next.views[0]);
  };

  return {
    views: state.views,
    activeId: state.activeId,
    saved,
    draft,
    dirty: isCrmViewDirty(saved, draft),
    canAdd: canAddCrmView(state),
    select,
    patch,
    setFilter,
    clearFilters,
    save,
    restore,
    clone,
    create,
    rename,
    remove,
  };
}

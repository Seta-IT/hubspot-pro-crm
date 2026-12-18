'use client';
// ============================================================================
// STI-hub — botão "Ações" da ficha (contato e empresa), como no HubSpot (18/12):
// Mesclar (modal com busca; empresa: fica a ligada ao ERP; dá para desfazer) e Excluir.
// ============================================================================
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Search, X } from 'lucide-react';
import {
  companyMergeBlockText,
  companyMergeCandidates,
  companyMergeKeeper,
  contactLabel,
  contactMergeCandidates,
  type MergeCompanyLike,
  type MergeContactLike,
} from '../../lib/record-merge';

export function RecordActionsMenu({
  canMerge,
  canDelete,
  onMerge,
  onDelete,
  testId,
}: {
  canMerge: boolean;
  canDelete: boolean;
  onMerge: () => void;
  onDelete: () => void;
  testId: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDoc);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);
  if (!canMerge && !canDelete) return null;
  const item = 'w-full text-left px-3 py-2 text-sm hover:bg-slate-50 cursor-pointer';
  return (
    <div ref={ref} className="relative" data-testid={testId}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
        aria-haspopup="menu"
        aria-expanded={open}
        data-testid={`${testId}-button`}
      >
        Ações <ChevronDown className="w-3.5 h-3.5" />
      </button>
      {open ? (
        <div role="menu" className="absolute z-[66] left-0 top-full mt-1 w-44 bg-white border border-slate-200 rounded-md shadow-xl py-1">
          {canMerge ? (
            <button type="button" role="menuitem" className={`${item} text-slate-800`} onClick={() => { setOpen(false); onMerge(); }} data-testid={`${testId}-merge`}>
              Mesclar
            </button>
          ) : null}
          {canDelete ? (
            <button type="button" role="menuitem" className={`${item} text-rose-700`} onClick={() => { setOpen(false); onDelete(); }} data-testid={`${testId}-delete`}>
              Excluir
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

type MergeModalProps =
  | {
      kind: 'company';
      current: MergeCompanyLike;
      candidates: MergeCompanyLike[];
      onConfirm: (keepId: string, mergeId: string) => Promise<void>;
      onClose: () => void;
    }
  | {
      kind: 'contact';
      current: MergeContactLike;
      candidates: MergeContactLike[];
      companyName?: (id: string | null | undefined) => string;
      onConfirm: (keepId: string, mergeId: string) => Promise<void>;
      onClose: () => void;
    };

export function MergeRecordModal(props: MergeModalProps) {
  const [q, setQ] = useState('');
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isCompany = props.kind === 'company';
  const results = useMemo(
    () =>
      props.kind === 'company'
        ? companyMergeCandidates(props.current.id, props.candidates, q)
        : contactMergeCandidates(props.current.id, props.candidates, q),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [props.kind, props.current.id, props.candidates, q]
  );
  const picked = pickedId ? (props.candidates as Array<{ id: string }>).find((c) => c.id === pickedId) || null : null;

  let keepLabel = '';
  let mergeLabel = '';
  let keepId = '';
  let mergeId = '';
  let block: string | null = null;
  if (picked) {
    if (props.kind === 'company') {
      const other = picked as MergeCompanyLike;
      const r = companyMergeKeeper(props.current, other);
      keepId = r.keep.id;
      mergeId = r.merge.id;
      keepLabel = r.keep.name;
      mergeLabel = r.merge.name;
      block = companyMergeBlockText(props.current, other);
    } else {
      keepId = props.current.id;
      mergeId = picked.id;
      keepLabel = contactLabel(props.current);
      mergeLabel = contactLabel(picked as MergeContactLike);
    }
  }

  const confirm = async () => {
    if (!picked || block) return;
    setBusy(true);
    setError(null);
    try {
      await props.onConfirm(keepId, mergeId);
      props.onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível mesclar.');
    } finally {
      setBusy(false);
    }
  };

  const title = isCompany ? 'Mesclar empresas' : 'Mesclar contatos';
  return (
    <div className="fixed inset-0 z-[80] bg-slate-900/40 flex items-start justify-center overflow-y-auto p-4" data-testid="merge-record-modal">
      <div className="w-full max-w-lg bg-white rounded-xl shadow-2xl">
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200">
          <h2 className="text-sm font-semibold text-slate-900">{title}</h2>
          <button type="button" onClick={props.onClose} className="p-1 rounded hover:bg-slate-100 cursor-pointer" aria-label="Fechar">
            <X className="w-4 h-4 text-slate-500" />
          </button>
        </div>
        <div className="p-4 space-y-3">
          <p className="text-xs text-slate-600">
            {isCompany
              ? 'Escolha a empresa que será mesclada com esta. Fica sempre a empresa ligada ao ERP; contatos, negócios e atividades passam para ela. Dá para desfazer depois.'
              : 'Escolha o contato que será mesclado com este. Este contato fica; atividades, negócios e cadências do outro passam para ele. Dá para desfazer depois.'}
          </p>
          <div className="relative">
            <input
              autoFocus
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setPickedId(null);
              }}
              placeholder={isCompany ? 'Buscar por nome, domínio ou CNPJ' : 'Buscar por nome ou e-mail'}
              className="w-full pl-3 pr-8 py-2 rounded-md border border-slate-300 text-sm"
              data-testid="merge-record-search"
            />
            <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
          </div>
          {q.trim().length >= 2 ? (
            <ul className="max-h-64 overflow-y-auto border border-slate-200 rounded-md divide-y divide-slate-100" data-testid="merge-record-results">
              {results.map((c) => {
                const active = c.id === pickedId;
                const line1 = props.kind === 'company' ? (c as MergeCompanyLike).name : contactLabel(c as MergeContactLike);
                const line2 =
                  props.kind === 'company'
                    ? [(c as MergeCompanyLike).cnpj ? `CNPJ ${(c as MergeCompanyLike).cnpj}` : 'Sem CNPJ', (c as MergeCompanyLike).domain || ''].filter(Boolean).join(' · ')
                    : [(c as MergeContactLike).email || '', props.companyName ? props.companyName((c as MergeContactLike).companyId) : ''].filter(Boolean).join(' · ');
                return (
                  <li key={c.id}>
                    <button
                      type="button"
                      onClick={() => setPickedId(c.id)}
                      className={`w-full text-left px-3 py-2 cursor-pointer ${active ? 'bg-sky-50' : 'hover:bg-slate-50'}`}
                      data-testid="merge-record-option"
                    >
                      <div className="text-sm font-semibold text-slate-800 truncate">{line1}</div>
                      <div className="text-[11px] text-slate-500 truncate">{line2}</div>
                    </button>
                  </li>
                );
              })}
              {!results.length ? <li className="px-3 py-2 text-sm text-slate-500">Nada encontrado.</li> : null}
            </ul>
          ) : null}
          {picked ? (
            <div className={`rounded-md border p-3 text-xs space-y-1 ${block ? 'border-rose-200 bg-rose-50' : 'border-slate-200 bg-slate-50'}`} data-testid="merge-record-summary">
              {block ? (
                <p className="text-rose-700 font-semibold">{block}</p>
              ) : (
                <>
                  <div>
                    <span className="text-slate-500">Fica:</span> <span className="font-semibold text-slate-900">{keepLabel}</span>
                  </div>
                  <div>
                    <span className="text-slate-500">Sai (é mesclado):</span> <span className="font-semibold text-slate-900">{mergeLabel}</span>
                  </div>
                </>
              )}
            </div>
          ) : null}
          {error ? (
            <p role="alert" className="text-xs text-rose-700" data-testid="merge-record-error">
              {error}
            </p>
          ) : null}
        </div>
        <div className="flex justify-end gap-2 px-4 py-3 border-t border-slate-200">
          <button type="button" onClick={props.onClose} className="px-3 py-1.5 rounded-md border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer">
            Cancelar
          </button>
          <button
            type="button"
            disabled={!picked || Boolean(block) || busy}
            onClick={() => void confirm()}
            className="px-3 py-1.5 rounded-md bg-[#2D3E50] hover:bg-[#213343] text-white text-xs font-semibold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            data-testid="merge-record-confirm"
          >
            {busy ? 'Mesclando...' : 'Mesclar'}
          </button>
        </div>
      </div>
    </div>
  );
}

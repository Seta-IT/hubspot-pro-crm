'use client';
// Modal "Adicionar à lista estática" da lista de Contatos (paridade HubSpot, item 4).
import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { addedMessage, addListMembers, createStaticList, fetchLists, type CrmListSummary } from '../../lib/crm-lists-client';

export default function AddToListModal({
  contactIds,
  onClose,
  onDone,
}: {
  contactIds: string[];
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [lists, setLists] = useState<CrmListSummary[] | null>(null);
  const [mode, setMode] = useState<'existing' | 'new'>('existing');
  const [listId, setListId] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void fetchLists('STATIC').then((r) => {
      if (!r.ok) return setError(r.error);
      setLists(r.body.data);
      if (!r.body.data.length) setMode('new');
    });
  }, []);

  const confirm = async () => {
    setBusy(true);
    setError(null);
    if (mode === 'new') {
      const r = await createStaticList(name.trim(), contactIds);
      setBusy(false);
      if (!r.ok) return setError(r.error);
      const skipped = contactIds.length - r.body.data.count;
      return onDone(addedMessage(r.body.data.count, skipped, r.body.data.name));
    }
    const target = lists?.find((l) => l.id === listId);
    const r = await addListMembers(listId, contactIds);
    setBusy(false);
    if (!r.ok) return setError(r.error);
    onDone(addedMessage(r.body.added, r.body.skipped, target?.name || 'lista'));
  };

  const n = contactIds.length;
  const canConfirm = !busy && (mode === 'new' ? !!name.trim() : !!listId);
  return (
    <div className="fixed inset-0 z-50 bg-black/30 flex items-center justify-center p-4" role="dialog" aria-label="Adicionar à lista estática" data-testid="contacts-add-to-list">
      <div className="bg-white rounded-lg shadow-xl w-full max-w-md p-5 space-y-3 text-xs">
        <div className="flex items-center justify-between">
          <h4 className="text-sm font-semibold text-slate-900">
            Adicionar {n} contato{n === 1 ? '' : 's'} a uma lista estática
          </h4>
          <button type="button" onClick={onClose} aria-label="Fechar" className="p-1 cursor-pointer"><X className="w-4 h-4" /></button>
        </div>
        <div className="flex gap-3">
          <label className="inline-flex items-center gap-1 cursor-pointer">
            <input type="radio" checked={mode === 'existing'} onChange={() => setMode('existing')} disabled={!lists?.length} /> Lista existente
          </label>
          <label className="inline-flex items-center gap-1 cursor-pointer">
            <input type="radio" checked={mode === 'new'} onChange={() => setMode('new')} /> Nova lista
          </label>
        </div>
        {mode === 'existing' ? (
          <select value={listId} onChange={(e) => setListId(e.target.value)} className="w-full px-2.5 py-1.5 rounded border border-slate-300" data-testid="contacts-add-to-list-select">
            <option value="">{lists === null ? 'Carregando...' : 'Escolha a lista'}</option>
            {(lists || []).map((l) => (
              <option key={l.id} value={l.id}>
                {l.name} ({l.count})
              </option>
            ))}
          </select>
        ) : (
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder="Nome da nova lista" className="w-full px-2.5 py-1.5 rounded border border-slate-300" data-testid="contacts-add-to-list-name" />
        )}
        {error ? <div className="p-2 rounded bg-rose-50 text-rose-800">{error}</div> : null}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="px-3 py-1.5 rounded border border-slate-300 cursor-pointer">Cancelar</button>
          <button type="button" disabled={!canConfirm} onClick={() => void confirm()} className="px-3 py-1.5 rounded bg-[#ff7a59] text-white font-semibold cursor-pointer disabled:opacity-50" data-testid="contacts-add-to-list-confirm">
            Adicionar
          </button>
        </div>
      </div>
    </div>
  );
}

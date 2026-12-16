'use client';
// ============================================================================
// Segmentos (listas de contatos) no padrão HubSpot — item 4 da paridade (16/12/2026).
// Mostra listas estáticas e dinâmicas, cria lista estática, abre a lista com os
// membros, retira contatos, renomeia e exclui (quem criou ou administrador).
// A inclusão em massa fica na lista de Contatos ("Adicionar à lista estática").
// ============================================================================
import React, { useCallback, useEffect, useState } from 'react';
import { Plus, Trash2, X, Pencil } from 'lucide-react';
import {
  createStaticList,
  fetchLists,
  listsApi,
  removeListMembers,
  type CrmListMember,
  type CrmListSummary,
} from '../lib/crm-lists-client';

const fmtDate = (iso: string) => {
  const d = new Date(iso);
  return Number.isFinite(d.getTime()) ? d.toLocaleDateString('pt-BR') : '';
};

export default function StaticListsPanel({
  onShowToast,
  onOpenContact,
}: {
  onShowToast?: (msg: string) => void;
  onOpenContact?: (contactId: string) => void;
}) {
  const [lists, setLists] = useState<CrmListSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<'ALL' | 'STATIC' | 'DYNAMIC'>('ALL');
  const [search, setSearch] = useState('');
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [busy, setBusy] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [localMsg, setLocalMsg] = useState<string | null>(null);
  const toast = (m: string) => (onShowToast ? onShowToast(m) : setLocalMsg(m));
  useEffect(() => {
    if (!localMsg) return;
    const t = setTimeout(() => setLocalMsg(null), 6000);
    return () => clearTimeout(t);
  }, [localMsg]);

  const load = useCallback(async () => {
    setLoading(true);
    const r = await fetchLists();
    if (r.ok) {
      setLists(r.body.data || []);
      setError(null);
    } else setError(r.error);
    setLoading(false);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const create = async () => {
    if (!newName.trim()) return;
    setBusy(true);
    const r = await createStaticList(newName.trim(), [], newDesc.trim());
    setBusy(false);
    if (!r.ok) return toast(r.error);
    toast(`Lista "${r.body.data.name}" criada. Inclua contatos pela lista de Contatos.`);
    setCreating(false);
    setNewName('');
    setNewDesc('');
    await load();
    setOpenId(r.body.data.id);
  };

  const q = search.trim().toLowerCase();
  const visible = lists.filter((l) => (filter === 'ALL' || l.type === filter) && (!q || l.name.toLowerCase().includes(q)));

  return (
    <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-3 text-xs" data-testid="static-lists-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">Listas de contatos</h3>
          <p className="text-[11px] text-slate-500">
            Estática: você escolhe quem entra. Dinâmica: entra quem atende aos critérios, em tempo real.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setCreating(true)}
          className="inline-flex items-center gap-1 px-3 py-1.5 rounded bg-[#ff7a59] text-white font-semibold cursor-pointer"
          data-testid="static-lists-new"
        >
          <Plus className="w-3.5 h-3.5" /> Criar lista estática
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Pesquisar listas..."
          className="px-2.5 py-1.5 rounded border border-slate-300 w-56"
        />
        {(['ALL', 'STATIC', 'DYNAMIC'] as const).map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => setFilter(f)}
            className={`px-2.5 py-1 rounded-full border cursor-pointer ${filter === f ? 'bg-[#e5f5f8] border-[#0091ae] text-[#0091ae] font-semibold' : 'border-slate-300 text-slate-600'}`}
          >
            {f === 'ALL' ? 'Todas' : f === 'STATIC' ? 'Estáticas' : 'Dinâmicas'}
          </button>
        ))}
      </div>

      {localMsg ? <div className="p-2 rounded bg-emerald-50 border border-emerald-200 text-emerald-900" role="status">{localMsg}</div> : null}
      {error ? <div className="p-2 rounded bg-rose-50 text-rose-800">{error}</div> : null}
      <div className="overflow-x-auto">
        <table className="w-full text-left">
          <thead>
            <tr className="text-[11px] uppercase text-slate-500 border-b border-slate-200">
              <th className="py-2 pr-2">Nome</th>
              <th className="py-2 pr-2">Tipo</th>
              <th className="py-2 pr-2 text-right">Contatos</th>
              <th className="py-2 pr-2">Criada por</th>
              <th className="py-2 pr-2">Atualizada</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={5} className="py-4 text-slate-500">Carregando listas...</td>
              </tr>
            ) : visible.length === 0 ? (
              <tr>
                <td colSpan={5} className="py-4 text-slate-500">Nenhuma lista encontrada.</td>
              </tr>
            ) : (
              visible.map((l) => (
                <tr key={l.id} className="border-b border-slate-100 hover:bg-slate-50">
                  <td className="py-2 pr-2">
                    <button type="button" onClick={() => setOpenId(l.id)} className="text-[#0091ae] font-medium hover:underline cursor-pointer text-left" data-testid="static-lists-row">
                      {l.name}
                    </button>
                    {l.description ? <div className="text-[10px] text-slate-500 truncate max-w-md">{l.description}</div> : null}
                  </td>
                  <td className="py-2 pr-2">
                    <span className={`px-2 py-0.5 rounded text-[10px] font-semibold ${l.type === 'STATIC' ? 'bg-slate-100 text-slate-700' : 'bg-blue-50 text-blue-800'}`}>
                      {l.type === 'STATIC' ? 'Estática' : 'Dinâmica'}
                    </span>
                  </td>
                  <td className="py-2 pr-2 text-right font-semibold">{new Intl.NumberFormat('pt-BR').format(l.count)}</td>
                  <td className="py-2 pr-2 text-slate-600">{l.createdBy || (l.hubspotListId ? 'HubSpot' : '—')}</td>
                  <td className="py-2 pr-2 text-slate-600">{fmtDate(l.updatedAt)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {creating ? (
        <div className="fixed inset-0 z-50 bg-black/30 flex items-center justify-center p-4" role="dialog" aria-label="Criar lista estática">
          <div className="bg-white rounded-lg shadow-xl w-full max-w-md p-5 space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <h4 className="text-sm font-semibold text-slate-900">Criar lista estática</h4>
              <button type="button" onClick={() => setCreating(false)} aria-label="Fechar" className="p-1 cursor-pointer"><X className="w-4 h-4" /></button>
            </div>
            <label className="block space-y-1">
              <span className="font-semibold text-slate-700">Nome</span>
              <input autoFocus value={newName} onChange={(e) => setNewName(e.target.value)} maxLength={120} className="w-full px-2.5 py-1.5 rounded border border-slate-300" data-testid="static-lists-new-name" />
            </label>
            <label className="block space-y-1">
              <span className="font-semibold text-slate-700">Descrição (opcional)</span>
              <textarea value={newDesc} onChange={(e) => setNewDesc(e.target.value)} maxLength={500} rows={2} className="w-full px-2.5 py-1.5 rounded border border-slate-300" />
            </label>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setCreating(false)} className="px-3 py-1.5 rounded border border-slate-300 cursor-pointer">Cancelar</button>
              <button type="button" disabled={busy || !newName.trim()} onClick={() => void create()} className="px-3 py-1.5 rounded bg-[#ff7a59] text-white font-semibold cursor-pointer disabled:opacity-50" data-testid="static-lists-new-save">
                Criar
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {openId ? (
        <ListDetail
          listId={openId}
          onClose={() => setOpenId(null)}
          onChanged={() => void load()}
          onDeleted={() => {
            setOpenId(null);
            void load();
          }}
          toast={toast}
          onOpenContact={onOpenContact}
        />
      ) : null}
    </div>
  );
}

function ListDetail({
  listId,
  onClose,
  onChanged,
  onDeleted,
  toast,
  onOpenContact,
}: {
  listId: string;
  onClose: () => void;
  onChanged: () => void;
  onDeleted: () => void;
  toast: (m: string) => void;
  onOpenContact?: (contactId: string) => void;
}) {
  const PAGE = 50;
  const [list, setList] = useState<CrmListSummary | null>(null);
  const [members, setMembers] = useState<CrmListMember[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const p = new URLSearchParams({ limit: String(PAGE), offset: String(page * PAGE) });
    if (search.trim()) p.set('search', search.trim());
    const r = await listsApi<{ data: CrmListSummary; members: CrmListMember[]; membersTotal: number }>(
      `/api/lists/${encodeURIComponent(listId)}?${p.toString()}`
    );
    if (!r.ok) return setError(r.error);
    setError(null);
    setList(r.body.data);
    setMembers(r.body.members || []);
    setTotal(r.body.membersTotal || 0);
    setSelected(new Set());
  }, [listId, page, search]);
  useEffect(() => {
    void load();
  }, [load]);

  const remove = async () => {
    if (!list || !selected.size) return;
    setBusy(true);
    const r = await removeListMembers(list.id, Array.from(selected));
    setBusy(false);
    if (!r.ok) return toast(r.error);
    toast(`${r.body.removed} contato${r.body.removed === 1 ? '' : 's'} retirado${r.body.removed === 1 ? '' : 's'} da lista.`);
    await load();
    onChanged();
  };
  const rename = async () => {
    if (!list) return;
    setBusy(true);
    const r = await listsApi<{ data: CrmListSummary }>(`/api/lists/${encodeURIComponent(list.id)}`, 'PATCH', { name });
    setBusy(false);
    if (!r.ok) return toast(r.error);
    setRenaming(false);
    await load();
    onChanged();
  };
  const del = async () => {
    if (!list) return;
    setBusy(true);
    const r = await listsApi(`/api/lists/${encodeURIComponent(list.id)}`, 'DELETE');
    setBusy(false);
    if (!r.ok) return toast(r.error);
    toast(`Lista "${list.name}" excluída. Os contatos não foram alterados.`);
    onDeleted();
  };

  const isStatic = list?.type === 'STATIC';
  const manage = !!list?.canManage;
  const allOnPage = members.length > 0 && members.every((m) => selected.has(m.id));

  return (
    <div className="fixed inset-0 z-50 bg-black/30 flex justify-end" role="dialog" aria-label="Lista de contatos" data-testid="static-list-detail">
      <div className="bg-white w-full max-w-3xl h-full overflow-y-auto p-5 space-y-3 text-xs shadow-xl">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            {renaming ? (
              <div className="flex items-center gap-2">
                <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} className="px-2 py-1 rounded border border-slate-300 text-sm" autoFocus />
                <button type="button" disabled={busy || !name.trim()} onClick={() => void rename()} className="px-2.5 py-1 rounded bg-[#0091ae] text-white font-semibold cursor-pointer disabled:opacity-50">Salvar</button>
                <button type="button" onClick={() => setRenaming(false)} className="px-2.5 py-1 rounded border border-slate-300 cursor-pointer">Cancelar</button>
              </div>
            ) : (
              <h3 className="text-base font-semibold text-slate-900 truncate">{list?.name || 'Lista'}</h3>
            )}
            <div className="text-[11px] text-slate-500 mt-0.5">
              {list ? (isStatic ? 'Lista estática' : 'Lista dinâmica') : ''}
              {list ? ` · ${new Intl.NumberFormat('pt-BR').format(list.count)} contato(s)` : ''}
              {list?.createdBy ? ` · criada por ${list.createdBy}` : ''}
            </div>
            {list && !isStatic && list.filterExpression ? (
              <div className="text-[10px] font-mono text-slate-500 mt-1">{list.filterExpression}</div>
            ) : null}
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {manage ? (
              <>
                <button type="button" onClick={() => { setName(list?.name || ''); setRenaming(true); }} className="inline-flex items-center gap-1 px-2 py-1 rounded text-[#0091ae] hover:bg-[#e5f5f8] font-semibold cursor-pointer">
                  <Pencil className="w-3.5 h-3.5" /> Renomear
                </button>
                <button type="button" onClick={() => setConfirmDelete(true)} className="inline-flex items-center gap-1 px-2 py-1 rounded text-[#d9374b] hover:bg-[#fde8ea] font-semibold cursor-pointer" data-testid="static-list-delete">
                  <Trash2 className="w-3.5 h-3.5" /> Excluir
                </button>
              </>
            ) : null}
            <button type="button" onClick={onClose} aria-label="Fechar" className="p-1 rounded hover:bg-slate-100 cursor-pointer"><X className="w-4 h-4" /></button>
          </div>
        </div>

        {confirmDelete ? (
          <div className="p-3 rounded border border-rose-200 bg-rose-50 flex flex-wrap items-center justify-between gap-2">
            <span className="text-rose-900">Excluir a lista &quot;{list?.name}&quot;? Os contatos continuam no CRM.</span>
            <div className="flex gap-2">
              <button type="button" onClick={() => setConfirmDelete(false)} className="px-2.5 py-1 rounded border border-slate-300 bg-white cursor-pointer">Cancelar</button>
              <button type="button" disabled={busy} onClick={() => void del()} className="px-2.5 py-1 rounded bg-[#d9374b] text-white font-semibold cursor-pointer" data-testid="static-list-delete-confirm">Excluir lista</button>
            </div>
          </div>
        ) : null}

        {error ? <div className="p-2 rounded bg-rose-50 text-rose-800">{error}</div> : null}

        <div className="flex flex-wrap items-center gap-2">
          <input
            value={search}
            onChange={(e) => { setPage(0); setSearch(e.target.value); }}
            placeholder="Pesquisar nome ou e-mail..."
            className="px-2.5 py-1.5 rounded border border-slate-300 w-64"
          />
          {isStatic && selected.size > 0 ? (
            <button type="button" disabled={busy} onClick={() => void remove()} className="px-2.5 py-1 rounded text-[#d9374b] hover:bg-[#fde8ea] font-semibold cursor-pointer" data-testid="static-list-remove">
              Retirar {selected.size} da lista
            </button>
          ) : null}
          {isStatic && total === 0 && !search ? (
            <span className="text-slate-500">Lista vazia. Em Contatos, selecione contatos e use &quot;Adicionar à lista estática&quot;.</span>
          ) : null}
        </div>

        <table className="w-full text-left">
          <thead>
            <tr className="text-[11px] uppercase text-slate-500 border-b border-slate-200">
              {isStatic ? (
                <th className="py-2 pr-2 w-6">
                  <input type="checkbox" aria-label="Selecionar todos" checked={allOnPage} onChange={() => setSelected(allOnPage ? new Set() : new Set(members.map((m) => m.id)))} />
                </th>
              ) : null}
              <th className="py-2 pr-2">Nome</th>
              <th className="py-2 pr-2">E-mail</th>
              <th className="py-2 pr-2">Empresa</th>
              <th className="py-2 pr-2">Proprietário</th>
            </tr>
          </thead>
          <tbody>
            {members.map((m) => (
              <tr key={m.id} className="border-b border-slate-100">
                {isStatic ? (
                  <td className="py-1.5 pr-2">
                    <input
                      type="checkbox"
                      aria-label={`Selecionar ${m.name}`}
                      checked={selected.has(m.id)}
                      onChange={() => setSelected((s) => { const n = new Set(s); if (n.has(m.id)) n.delete(m.id); else n.add(m.id); return n; })}
                    />
                  </td>
                ) : null}
                <td className="py-1.5 pr-2">
                  {onOpenContact ? (
                    <button type="button" onClick={() => onOpenContact(m.id)} className="text-[#0091ae] hover:underline cursor-pointer text-left">{m.name || '(sem nome)'}</button>
                  ) : (
                    m.name
                  )}
                  {m.jobTitle ? <div className="text-[10px] text-slate-500">{m.jobTitle}</div> : null}
                </td>
                <td className="py-1.5 pr-2 text-slate-600">{m.email}</td>
                <td className="py-1.5 pr-2 text-slate-600">{m.companyName}</td>
                <td className="py-1.5 pr-2 text-slate-600">{m.ownerName}</td>
              </tr>
            ))}
          </tbody>
        </table>

        {total > PAGE ? (
          <div className="flex items-center justify-end gap-2">
            <span className="text-slate-500">
              {page * PAGE + 1}–{Math.min((page + 1) * PAGE, total)} de {total}
            </span>
            <button type="button" disabled={page === 0} onClick={() => setPage((p) => p - 1)} className="px-2 py-1 rounded border border-slate-300 cursor-pointer disabled:opacity-40">Anterior</button>
            <button type="button" disabled={(page + 1) * PAGE >= total} onClick={() => setPage((p) => p + 1)} className="px-2 py-1 rounded border border-slate-300 cursor-pointer disabled:opacity-40">Próxima</button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

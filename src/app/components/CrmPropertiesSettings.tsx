'use client';

// ============================================================================
// Configurações > Propriedades (paridade HubSpot, 16/12/2026).
// Lista as propriedades de Negócios, Contatos e Empresas; o administrador cria propriedades
// novas, renomeia, edita a lista de opções (as do HubSpot só podem ser ocultadas) e arquiva.
// ============================================================================
import React, { useCallback, useEffect, useState } from 'react';
import { Plus, Trash2, X } from 'lucide-react';
import type { CrmPropertyDefinition, CrmPropertyFieldType, CrmPropertyObjectType, CrmPropertyOption } from '../../modules/properties/property-definitions';
import { invalidateCrmProperties } from '../lib/crm-properties-client';

const OBJECTS: { id: CrmPropertyObjectType; label: string }[] = [
  { id: 'DEAL', label: 'Negócios' },
  { id: 'CONTACT', label: 'Contatos' },
  { id: 'COMPANY', label: 'Empresas' },
];

const TYPES: { id: CrmPropertyFieldType; label: string }[] = [
  { id: 'ENUMERATION', label: 'Lista de opções' },
  { id: 'TEXT', label: 'Texto de uma linha' },
  { id: 'TEXTAREA', label: 'Texto de várias linhas' },
  { id: 'NUMBER', label: 'Número' },
  { id: 'DATE', label: 'Data' },
  { id: 'BOOLEAN', label: 'Sim/Não' },
];

const typeLabel = (t: CrmPropertyFieldType) => TYPES.find((x) => x.id === t)?.label || t;

const slug = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/^(\d)/, 'p_$1')
    .slice(0, 60);

type Draft = {
  id?: string;
  system?: boolean;
  objectType: CrmPropertyObjectType;
  name: string;
  label: string;
  fieldType: CrmPropertyFieldType;
  group: string;
  description: string;
  options: CrmPropertyOption[];
  /** Valores que já existiam (opção de fábrica não pode ser excluída). */
  lockedValues: string[];
};

async function api<T>(url: string, init?: RequestInit): Promise<{ ok: boolean; data?: T; error?: string; canEdit?: boolean }> {
  try {
    const r = await fetch(url, { ...init, headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, error: String(j?.error || `Erro ${r.status}`) };
    return { ok: true, data: j?.data as T, canEdit: j?.canEdit === true };
  } catch {
    return { ok: false, error: 'Falha de conexão.' };
  }
}

export default function CrmPropertiesSettings({ onShowToast }: { onShowToast: (msg: string) => void }) {
  const [objectType, setObjectType] = useState<CrmPropertyObjectType>('DEAL');
  const [list, setList] = useState<CrmPropertyDefinition[]>([]);
  const [canEdit, setCanEdit] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [newOption, setNewOption] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    const r = await api<CrmPropertyDefinition[]>(`/api/properties?objectType=${objectType}&includeArchived=1`);
    setLoading(false);
    if (!r.ok) {
      setError(r.error || 'Não foi possível carregar as propriedades.');
      return;
    }
    setError(null);
    setList(r.data || []);
    setCanEdit(Boolean(r.canEdit));
  }, [objectType]);

  useEffect(() => {
    void load();
  }, [load]);

  const openNew = () =>
    setDraft({ objectType, name: '', label: '', fieldType: 'ENUMERATION', group: '', description: '', options: [], lockedValues: [] });

  const openEdit = (p: CrmPropertyDefinition) =>
    setDraft({
      id: p.id,
      system: p.system,
      objectType: p.objectType,
      name: p.name,
      label: p.label,
      fieldType: p.fieldType,
      group: p.group || '',
      description: p.description || '',
      options: (p.options || []).map((o) => ({ ...o })),
      lockedValues: p.system ? (p.options || []).map((o) => o.value) : [],
    });

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    const payload = {
      objectType: draft.objectType,
      name: draft.name || slug(draft.label),
      label: draft.label,
      fieldType: draft.fieldType,
      group: draft.group,
      description: draft.description,
      ...(draft.fieldType === 'ENUMERATION' ? { options: draft.options } : {}),
    };
    const r = draft.id
      ? await api(`/api/properties/${encodeURIComponent(draft.id)}`, { method: 'PATCH', body: JSON.stringify(payload) })
      : await api('/api/properties', { method: 'POST', body: JSON.stringify(payload) });
    setSaving(false);
    if (!r.ok) {
      onShowToast(r.error || 'Não foi possível salvar.');
      return;
    }
    onShowToast(draft.id ? 'Propriedade atualizada.' : 'Propriedade criada.');
    setDraft(null);
    invalidateCrmProperties();
    void load();
  };

  const toggleArchive = async (p: CrmPropertyDefinition) => {
    const r = p.archived
      ? await api(`/api/properties/${encodeURIComponent(p.id)}`, { method: 'PATCH', body: JSON.stringify({ archived: false }) })
      : await api(`/api/properties/${encodeURIComponent(p.id)}`, { method: 'DELETE' });
    if (!r.ok) {
      onShowToast(r.error || 'Não foi possível alterar.');
      return;
    }
    onShowToast(p.archived ? 'Propriedade restaurada.' : 'Propriedade arquivada. Os valores gravados continuam nos registros.');
    invalidateCrmProperties();
    void load();
  };

  const addOption = () => {
    if (!draft) return;
    const label = newOption.trim();
    if (!label) return;
    if (draft.options.some((o) => o.label.toLowerCase() === label.toLowerCase())) {
      onShowToast('Essa opção já existe.');
      return;
    }
    setDraft({ ...draft, options: [...draft.options, { value: label, label }] });
    setNewOption('');
  };

  return (
    <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs space-y-4" data-testid="crm-properties-settings">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-slate-900">Propriedades</h3>
          <p className="text-xs text-slate-500">
            Campos dos registros do CRM. As propriedades marcadas como HubSpot usam os mesmos valores internos do portal da Seta.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-lg border border-slate-300 overflow-hidden">
            {OBJECTS.map((o) => (
              <button
                key={o.id}
                type="button"
                onClick={() => setObjectType(o.id)}
                className={`px-3 py-1.5 text-xs font-semibold ${objectType === o.id ? 'bg-[#0d2b4e] text-white' : 'bg-white text-slate-700 hover:bg-slate-50'}`}
              >
                {o.label}
              </button>
            ))}
          </div>
          {canEdit && (
            <button type="button" onClick={openNew} className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-accent text-white text-xs font-semibold" data-testid="crm-properties-new">
              <Plus className="w-3.5 h-3.5" /> Criar propriedade
            </button>
          )}
        </div>
      </div>

      {error && <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{error}</div>}

      <div className="border border-slate-200 rounded-xl overflow-hidden">
        <table className="w-full text-left text-xs">
          <thead className="bg-slate-50 text-slate-500">
            <tr>
              <th className="py-2 px-3 font-semibold">Rótulo</th>
              <th className="py-2 px-3 font-semibold">Nome interno</th>
              <th className="py-2 px-3 font-semibold">Tipo</th>
              <th className="py-2 px-3 font-semibold">Opções</th>
              <th className="py-2 px-3 font-semibold">Origem</th>
              <th className="py-2 px-3" />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {list.length === 0 && (
              <tr>
                <td colSpan={6} className="py-6 text-center text-slate-400">
                  {loading ? 'Carregando...' : 'Nenhuma propriedade personalizada ainda.'}
                </td>
              </tr>
            )}
            {list.map((p) => (
              <tr key={p.id} className={p.archived ? 'opacity-50' : ''}>
                <td className="py-2 px-3 font-semibold text-slate-800">
                  {p.label}
                  {p.archived && <span className="ml-1 text-[10px] text-slate-500">(arquivada)</span>}
                </td>
                <td className="py-2 px-3 font-mono text-[11px] text-slate-600">{p.name}</td>
                <td className="py-2 px-3 text-slate-600">{typeLabel(p.fieldType)}</td>
                <td className="py-2 px-3 text-slate-600">
                  {p.fieldType === 'ENUMERATION' ? `${(p.options || []).filter((o) => !o.hidden).length} opções` : '—'}
                </td>
                <td className="py-2 px-3">
                  {p.system ? (
                    <span className="px-2 py-0.5 rounded bg-orange-50 text-accent border border-orange-200 font-semibold text-[10px]">HubSpot</span>
                  ) : (
                    <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-600 font-semibold text-[10px]">STI-hub</span>
                  )}
                </td>
                <td className="py-2 px-3 text-right whitespace-nowrap">
                  {canEdit && !p.archived && (
                    <button type="button" onClick={() => openEdit(p)} className="text-[#0091ae] font-semibold hover:underline mr-3">
                      Editar
                    </button>
                  )}
                  {canEdit && !p.system && (
                    <button type="button" onClick={() => void toggleArchive(p)} className="text-slate-500 font-semibold hover:underline">
                      {p.archived ? 'Restaurar' : 'Arquivar'}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {draft && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="bg-white rounded-xl shadow-xl w-full max-w-lg max-h-[90vh] overflow-y-auto p-5 space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <h4 className="text-sm font-semibold text-slate-900">{draft.id ? `Editar ${draft.label}` : 'Criar propriedade'}</h4>
              <button type="button" onClick={() => setDraft(null)} className="text-slate-400 hover:text-slate-700" aria-label="Fechar">
                <X className="w-4 h-4" />
              </button>
            </div>
            <label className="block space-y-1">
              <span className="font-semibold text-slate-700">Rótulo</span>
              <input value={draft.label} onChange={(e) => setDraft({ ...draft, label: e.target.value })} className="w-full px-2 py-1.5 rounded border border-slate-300" />
            </label>
            <label className="block space-y-1">
              <span className="font-semibold text-slate-700">Nome interno</span>
              <input
                value={draft.id ? draft.name : draft.name || slug(draft.label)}
                disabled={Boolean(draft.id)}
                onChange={(e) => setDraft({ ...draft, name: slug(e.target.value) })}
                className="w-full px-2 py-1.5 rounded border border-slate-300 font-mono disabled:bg-slate-100"
              />
              {!draft.id && <span className="text-[11px] text-slate-500">Não pode ser trocado depois de criado.</span>}
            </label>
            <label className="block space-y-1">
              <span className="font-semibold text-slate-700">Tipo</span>
              <select
                value={draft.fieldType}
                disabled={Boolean(draft.system)}
                onChange={(e) => setDraft({ ...draft, fieldType: e.target.value as CrmPropertyFieldType })}
                className="w-full px-2 py-1.5 rounded border border-slate-300 disabled:bg-slate-100"
              >
                {TYPES.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1">
              <span className="font-semibold text-slate-700">Grupo</span>
              <input value={draft.group} onChange={(e) => setDraft({ ...draft, group: e.target.value })} className="w-full px-2 py-1.5 rounded border border-slate-300" />
            </label>
            <label className="block space-y-1">
              <span className="font-semibold text-slate-700">Descrição</span>
              <textarea value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} rows={2} className="w-full px-2 py-1.5 rounded border border-slate-300" />
            </label>
            {draft.fieldType === 'ENUMERATION' && (
              <div className="space-y-1.5">
                <span className="font-semibold text-slate-700">Opções</span>
                {draft.options.map((o, i) => {
                  const locked = draft.lockedValues.includes(o.value);
                  return (
                    <div key={`${o.value}-${i}`} className="flex items-center gap-2">
                      <input
                        value={o.label}
                        onChange={(e) => {
                          const options = [...draft.options];
                          options[i] = { ...o, label: e.target.value };
                          setDraft({ ...draft, options });
                        }}
                        className={`flex-1 px-2 py-1 rounded border border-slate-300 ${o.hidden ? 'text-slate-400 line-through' : ''}`}
                      />
                      {o.value !== o.label && <span className="font-mono text-[10px] text-slate-400 max-w-[120px] truncate" title={o.value}>{o.value}</span>}
                      <label className="flex items-center gap-1 text-[11px] text-slate-600">
                        <input
                          type="checkbox"
                          checked={Boolean(o.hidden)}
                          onChange={(e) => {
                            const options = [...draft.options];
                            options[i] = { ...o, hidden: e.target.checked || undefined };
                            setDraft({ ...draft, options });
                          }}
                        />
                        Ocultar
                      </label>
                      {!locked && (
                        <button
                          type="button"
                          onClick={() => setDraft({ ...draft, options: draft.options.filter((_, j) => j !== i) })}
                          className="text-slate-400 hover:text-red-600"
                          aria-label={`Excluir ${o.label}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  );
                })}
                <div className="flex items-center gap-2">
                  <input
                    value={newOption}
                    onChange={(e) => setNewOption(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addOption();
                      }
                    }}
                    placeholder="Nova opção"
                    className="flex-1 px-2 py-1 rounded border border-slate-300"
                  />
                  <button type="button" onClick={addOption} className="px-2 py-1 rounded border border-slate-300 font-semibold text-slate-700">
                    Adicionar
                  </button>
                </div>
                {draft.system && <p className="text-[11px] text-slate-500">As opções do HubSpot podem ser renomeadas ou ocultadas, mas não excluídas.</p>}
              </div>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setDraft(null)} className="px-3 py-1.5 rounded-lg border border-slate-300 font-semibold text-slate-700">
                Cancelar
              </button>
              <button type="button" disabled={saving} onClick={() => void save()} className="px-3 py-1.5 rounded-lg bg-[#0d2b4e] text-white font-semibold disabled:opacity-60">
                {saving ? 'Salvando...' : 'Salvar'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

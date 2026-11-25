'use client';

/** Aba Perfil da Central de Configurações: dados e formatos do próprio usuário. */
import React, { useEffect, useState } from 'react';
import type { StiHubUserRecord } from '../../db/types';
import {
  PROFILE_DATE_FORMATS,
  PROFILE_LANGUAGES,
  PROFILE_NUMBER_FORMATS,
  PROFILE_PHOTO_UNAVAILABLE_REASON,
  PROFILE_TIME_FORMATS,
  initialsFromName,
  joinPersonName,
  normalizeProfilePreferences,
  splitPersonName,
  type UserProfilePreferences,
} from '../lib/profile-preferences';

export default function SettingsProfilePanel({
  user,
  onUserUpdated,
  onShowToast,
  homeScreenLabel,
  canChooseHomeScreen,
  onOpenHomeScreenPreference,
}: {
  user: StiHubUserRecord;
  onUserUpdated: (updated: StiHubUserRecord) => void;
  onShowToast: (msg: string) => void;
  homeScreenLabel?: string;
  canChooseHomeScreen?: boolean;
  onOpenHomeScreenPreference?: () => void;
}) {
  const stored = (user as StiHubUserRecord & { profilePreferences?: unknown }).profilePreferences;
  const initial = normalizeProfilePreferences(stored, { name: user.name, phone: user.phone });
  const [form, setForm] = useState<UserProfilePreferences>(initial);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const next = (user as StiHubUserRecord & { profilePreferences?: unknown }).profilePreferences;
    setForm(normalizeProfilePreferences(next, { name: user.name, phone: user.phone }));
  }, [user.id, user.name, user.phone, user.updatedAt]);

  const displayName = joinPersonName(form.firstName, form.lastName) || user.name;
  const initials = initialsFromName(displayName);

  const patch = (partial: Partial<UserProfilePreferences>) => setForm((prev) => ({ ...prev, ...partial }));

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await fetch('/api/me/profile-preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          firstName: form.firstName,
          lastName: form.lastName,
          phone: form.phone,
          language: form.language,
          dateFormat: form.dateFormat,
          timeFormat: form.timeFormat,
          numberFormat: form.numberFormat,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        onShowToast(json.error || 'Não foi possível salvar o perfil.');
        return;
      }
      const preferences = json.data?.preferences as UserProfilePreferences | undefined;
      if (preferences) {
        setForm((prev) => ({ ...prev, ...preferences }));
        onUserUpdated({
          ...user,
          name: json.data.name || joinPersonName(preferences.firstName, preferences.lastName) || user.name,
          phone: json.data.phone ?? preferences.phone,
          profilePreferences: preferences,
        } as unknown as StiHubUserRecord);
      }
      onShowToast('Preferências do perfil salvas.');
    } catch {
      onShowToast('Não foi possível salvar o perfil.');
    } finally {
      setSaving(false);
    }
  };

  const field = 'w-full px-3 py-2 rounded-lg border border-slate-300 text-sm text-slate-900 bg-white';
  const labelCls = 'block text-[11px] font-semibold uppercase text-slate-600 mb-1';

  return (
    <form onSubmit={(e) => void save(e)} className="bg-white rounded-xl border border-slate-200 p-5 space-y-5" data-testid="settings-profile-panel">
      <div className="flex items-center gap-4">
        <div
          className="w-16 h-16 rounded-full bg-slate-100 text-slate-700 font-semibold text-lg flex items-center justify-center ring-1 ring-slate-200 shrink-0"
          aria-hidden="true"
          data-testid="settings-profile-initials"
        >
          {initials}
        </div>
        <div className="min-w-0 space-y-1">
          <div className="text-sm font-semibold text-slate-900">Foto do perfil</div>
          <button
            type="button"
            disabled
            title={PROFILE_PHOTO_UNAVAILABLE_REASON}
            data-testid="settings-profile-photo-upload"
            className="px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-400 cursor-not-allowed"
          >
            Enviar foto
          </button>
          <p className="text-[11px] text-slate-500 leading-snug">{PROFILE_PHOTO_UNAVAILABLE_REASON}</p>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className={labelCls} htmlFor="settings-profile-first-name">Nome</label>
          <input
            id="settings-profile-first-name"
            data-testid="settings-profile-first-name"
            type="text"
            required
            value={form.firstName}
            onChange={(e) => patch({ firstName: e.target.value })}
            className={field}
          />
        </div>
        <div>
          <label className={labelCls} htmlFor="settings-profile-last-name">Sobrenome</label>
          <input
            id="settings-profile-last-name"
            data-testid="settings-profile-last-name"
            type="text"
            value={form.lastName}
            onChange={(e) => patch({ lastName: e.target.value })}
            className={field}
          />
        </div>
        <div>
          <label className={labelCls} htmlFor="settings-profile-phone">Telefone</label>
          <input
            id="settings-profile-phone"
            data-testid="settings-profile-phone"
            type="text"
            value={form.phone}
            onChange={(e) => patch({ phone: e.target.value })}
            className={field}
          />
        </div>
        <div>
          <label className={labelCls} htmlFor="settings-profile-language">Idioma</label>
          <select
            id="settings-profile-language"
            data-testid="settings-profile-language"
            value={form.language}
            onChange={(e) => patch({ language: e.target.value as UserProfilePreferences['language'] })}
            className={field}
          >
            {PROFILE_LANGUAGES.map((id) => (
              <option key={id} value={id}>
                {id === 'pt-BR' ? 'Português (Brasil)' : id}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className={labelCls} htmlFor="settings-profile-date-format">Formato de data</label>
          <select
            id="settings-profile-date-format"
            data-testid="settings-profile-date-format"
            value={form.dateFormat}
            onChange={(e) => patch({ dateFormat: e.target.value as UserProfilePreferences['dateFormat'] })}
            className={field}
          >
            {PROFILE_DATE_FORMATS.map((id) => (
              <option key={id} value={id}>
                {id} (Brasil)
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className={labelCls} htmlFor="settings-profile-time-format">Formato de hora</label>
          <select
            id="settings-profile-time-format"
            data-testid="settings-profile-time-format"
            value={form.timeFormat}
            onChange={(e) => patch({ timeFormat: e.target.value as UserProfilePreferences['timeFormat'] })}
            className={field}
          >
            {PROFILE_TIME_FORMATS.map((id) => (
              <option key={id} value={id}>
                {id} (24 horas, Brasil)
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className={labelCls} htmlFor="settings-profile-number-format">Formato de número</label>
          <select
            id="settings-profile-number-format"
            data-testid="settings-profile-number-format"
            value={form.numberFormat}
            onChange={(e) => patch({ numberFormat: e.target.value as UserProfilePreferences['numberFormat'] })}
            className={field}
          >
            {PROFILE_NUMBER_FORMATS.map((id) => (
              <option key={id} value={id}>
                {id} (Brasil)
              </option>
            ))}
          </select>
        </div>
      </div>

      {onOpenHomeScreenPreference && (
        <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-xs font-semibold text-slate-900">Tela inicial padrão</div>
            <p className="text-[11px] text-slate-600">{homeScreenLabel || 'Não definida'}</p>
          </div>
          <button
            type="button"
            onClick={onOpenHomeScreenPreference}
            className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            {canChooseHomeScreen ? 'Alterar' : 'Ver'}
          </button>
        </div>
      )}

      <p className="text-[11px] text-slate-500">Essas preferências valem só para a sua conta STI HUB.</p>

      <div className="flex justify-end">
        <button
          type="submit"
          disabled={saving || !form.firstName.trim()}
          data-testid="settings-profile-save"
          className="px-4 py-2 rounded-lg bg-[#0d2b4e] text-white text-sm font-semibold cursor-pointer disabled:opacity-50"
        >
          {saving ? 'Salvando…' : 'Salvar perfil'}
        </button>
      </div>
    </form>
  );
}

'use client';

/** Abas de preferências pessoais (Notificações, Chamadas, Calendário, Tarefas, Automação). */
import React, { useEffect, useState } from 'react';
import type { StiHubUserRecord } from '../../db/types';
import {
  PROFILE_CALL_COUNTRY_CODES,
  PROFILE_TASK_REMINDERS,
  PROFILE_TIME_ZONES,
  PROFILE_WEEK_STARTS,
  normalizeProfilePreferences,
  type UserProfilePreferences,
} from '../lib/profile-preferences';

type PrefKey = keyof UserProfilePreferences;

async function savePreferences(
  user: StiHubUserRecord,
  patch: Partial<UserProfilePreferences>,
  onUserUpdated: (u: StiHubUserRecord) => void,
  onShowToast: (msg: string) => void
): Promise<UserProfilePreferences | null> {
  const res = await fetch('/api/me/profile-preferences', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    onShowToast(json.error || 'Não foi possível salvar as preferências.');
    return null;
  }
  const preferences = json.data?.preferences as UserProfilePreferences | undefined;
  if (preferences) {
    onUserUpdated({
      ...user,
      name: json.data.name || user.name,
      phone: json.data.phone ?? user.phone,
      profilePreferences: preferences,
    } as unknown as StiHubUserRecord);
  }
  onShowToast('Preferências salvas.');
  return preferences || null;
}

function usePrefs(user: StiHubUserRecord) {
  const stored = (user as StiHubUserRecord & { profilePreferences?: unknown }).profilePreferences;
  const [form, setForm] = useState(() => normalizeProfilePreferences(stored, { name: user.name, phone: user.phone }));
  useEffect(() => {
    const next = (user as StiHubUserRecord & { profilePreferences?: unknown }).profilePreferences;
    setForm(normalizeProfilePreferences(next, { name: user.name, phone: user.phone }));
  }, [user.id, user.name, user.phone, user.updatedAt]);
  return { form, setForm };
}

const card = 'bg-white rounded-xl border border-slate-200 p-5 space-y-4';
const field = 'w-full max-w-md px-3 py-2 rounded-lg border border-slate-300 text-sm text-slate-900 bg-white';
const labelCls = 'block text-[11px] font-semibold uppercase text-slate-600 mb-1';
const saveBtn =
  'px-4 py-2 rounded-lg bg-[#0d2b4e] text-white text-sm font-semibold cursor-pointer disabled:opacity-50';

function SaveRow({ saving, onSave, testId }: { saving: boolean; onSave: () => void; testId: string }) {
  return (
    <div className="flex justify-end">
      <button type="button" disabled={saving} data-testid={testId} onClick={onSave} className={saveBtn}>
        {saving ? 'Salvando…' : 'Salvar'}
      </button>
    </div>
  );
}

export function SettingsNotificationsPanel({
  user,
  onUserUpdated,
  onShowToast,
}: {
  user: StiHubUserRecord;
  onUserUpdated: (updated: StiHubUserRecord) => void;
  onShowToast: (msg: string) => void;
}) {
  const { form, setForm } = usePrefs(user);
  const [saving, setSaving] = useState(false);
  const toggle = (key: PrefKey) => setForm((p) => ({ ...p, [key]: !p[key] }));
  const save = async () => {
    setSaving(true);
    try {
      const next = await savePreferences(
        user,
        {
          notificationEmailTasks: form.notificationEmailTasks,
          notificationEmailMeetings: form.notificationEmailMeetings,
          notificationEmailDigest: form.notificationEmailDigest,
        },
        onUserUpdated,
        onShowToast
      );
      if (next) setForm((p) => ({ ...p, ...next }));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className={card} data-testid="settings-notifications-panel">
      <h2 className="text-sm font-semibold text-slate-900">Notificações</h2>
      <p className="text-[11px] text-slate-500">Avisos enviados só para o seu usuário, na caixa de e-mail da conta STI HUB.</p>
      <label className="flex items-center gap-2 text-sm text-slate-800">
        <input type="checkbox" checked={form.notificationEmailTasks} onChange={() => toggle('notificationEmailTasks')} className="accent-[#0d2b4e]" />
        Lembretes de tarefas por e-mail
      </label>
      <label className="flex items-center gap-2 text-sm text-slate-800">
        <input type="checkbox" checked={form.notificationEmailMeetings} onChange={() => toggle('notificationEmailMeetings')} className="accent-[#0d2b4e]" />
        Lembretes de reuniões por e-mail
      </label>
      <label className="flex items-center gap-2 text-sm text-slate-800">
        <input type="checkbox" checked={form.notificationEmailDigest} onChange={() => toggle('notificationEmailDigest')} className="accent-[#0d2b4e]" />
        Resumo diário por e-mail
      </label>
      <SaveRow saving={saving} onSave={() => void save()} testId="settings-notifications-save" />
    </div>
  );
}

export function SettingsCallsPanel({
  user,
  onUserUpdated,
  onShowToast,
}: {
  user: StiHubUserRecord;
  onUserUpdated: (updated: StiHubUserRecord) => void;
  onShowToast: (msg: string) => void;
}) {
  const { form, setForm } = usePrefs(user);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    try {
      const next = await savePreferences(user, { callsDefaultCountry: form.callsDefaultCountry }, onUserUpdated, onShowToast);
      if (next) setForm((p) => ({ ...p, ...next }));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className={card} data-testid="settings-calls-panel">
      <h2 className="text-sm font-semibold text-slate-900">Chamadas</h2>
      <p className="text-[11px] text-slate-500">Código do país padrão para ligações registradas na ficha. Vale só para você.</p>
      <div>
        <label className={labelCls} htmlFor="settings-calls-country">Código do país</label>
        <select
          id="settings-calls-country"
          data-testid="settings-calls-country"
          value={form.callsDefaultCountry}
          onChange={(e) => setForm((p) => ({ ...p, callsDefaultCountry: e.target.value as UserProfilePreferences['callsDefaultCountry'] }))}
          className={field}
        >
          {PROFILE_CALL_COUNTRY_CODES.map((id) => (
            <option key={id} value={id}>
              {id} (Brasil)
            </option>
          ))}
        </select>
      </div>
      <SaveRow saving={saving} onSave={() => void save()} testId="settings-calls-save" />
    </div>
  );
}

export function SettingsCalendarPanel({
  user,
  onUserUpdated,
  onShowToast,
}: {
  user: StiHubUserRecord;
  onUserUpdated: (updated: StiHubUserRecord) => void;
  onShowToast: (msg: string) => void;
}) {
  const { form, setForm } = usePrefs(user);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    try {
      const next = await savePreferences(
        user,
        { calendarTimeZone: form.calendarTimeZone, calendarWeekStartsOn: form.calendarWeekStartsOn },
        onUserUpdated,
        onShowToast
      );
      if (next) setForm((p) => ({ ...p, ...next }));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className={card} data-testid="settings-calendar-panel">
      <h2 className="text-sm font-semibold text-slate-900">Calendário</h2>
      <p className="text-[11px] text-slate-500">Fuso e início da semana usados na programação de reuniões. Padrão do Brasil.</p>
      <div>
        <label className={labelCls} htmlFor="settings-calendar-tz">Fuso horário</label>
        <select
          id="settings-calendar-tz"
          data-testid="settings-calendar-tz"
          value={form.calendarTimeZone}
          onChange={(e) => setForm((p) => ({ ...p, calendarTimeZone: e.target.value as UserProfilePreferences['calendarTimeZone'] }))}
          className={field}
        >
          {PROFILE_TIME_ZONES.map((id) => (
            <option key={id} value={id}>
              {id} (Horário de Brasília)
            </option>
          ))}
        </select>
      </div>
      <div>
        <label className={labelCls} htmlFor="settings-calendar-week">A semana começa em</label>
        <select
          id="settings-calendar-week"
          data-testid="settings-calendar-week"
          value={form.calendarWeekStartsOn}
          onChange={(e) => setForm((p) => ({ ...p, calendarWeekStartsOn: e.target.value as UserProfilePreferences['calendarWeekStartsOn'] }))}
          className={field}
        >
          {PROFILE_WEEK_STARTS.map((id) => (
            <option key={id} value={id}>
              {id === 'monday' ? 'Segunda-feira' : id}
            </option>
          ))}
        </select>
      </div>
      <SaveRow saving={saving} onSave={() => void save()} testId="settings-calendar-save" />
    </div>
  );
}

export function SettingsTasksPanel({
  user,
  onUserUpdated,
  onShowToast,
}: {
  user: StiHubUserRecord;
  onUserUpdated: (updated: StiHubUserRecord) => void;
  onShowToast: (msg: string) => void;
}) {
  const { form, setForm } = usePrefs(user);
  const [saving, setSaving] = useState(false);
  const labels: Record<string, string> = { at: 'No horário da tarefa', '30m': '30 minutos antes', '1h': '1 hora antes' };
  const save = async () => {
    setSaving(true);
    try {
      const next = await savePreferences(user, { taskDefaultReminder: form.taskDefaultReminder }, onUserUpdated, onShowToast);
      if (next) setForm((p) => ({ ...p, ...next }));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className={card} data-testid="settings-tasks-panel">
      <h2 className="text-sm font-semibold text-slate-900">Tarefas</h2>
      <p className="text-[11px] text-slate-500">Lembrete padrão ao criar uma tarefa na ficha. Vale só para você.</p>
      <div>
        <label className={labelCls} htmlFor="settings-task-reminder">Lembrete padrão</label>
        <select
          id="settings-task-reminder"
          data-testid="settings-task-reminder"
          value={form.taskDefaultReminder}
          onChange={(e) => setForm((p) => ({ ...p, taskDefaultReminder: e.target.value as UserProfilePreferences['taskDefaultReminder'] }))}
          className={field}
        >
          {PROFILE_TASK_REMINDERS.map((id) => (
            <option key={id} value={id}>
              {labels[id] || id}
            </option>
          ))}
        </select>
      </div>
      <SaveRow saving={saving} onSave={() => void save()} testId="settings-tasks-save" />
    </div>
  );
}

export function SettingsAutomationPanel({
  user,
  onUserUpdated,
  onShowToast,
}: {
  user: StiHubUserRecord;
  onUserUpdated: (updated: StiHubUserRecord) => void;
  onShowToast: (msg: string) => void;
}) {
  const { form, setForm } = usePrefs(user);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    try {
      const next = await savePreferences(user, { automationDigest: form.automationDigest }, onUserUpdated, onShowToast);
      if (next) setForm((p) => ({ ...p, ...next }));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className={card} data-testid="settings-automation-panel">
      <h2 className="text-sm font-semibold text-slate-900">Automação</h2>
      <p className="text-[11px] text-slate-500">
        As automações da conta continuam no módulo Automações do CRM. Aqui você só escolhe se quer receber um resumo das que envolvem o seu usuário. Nada de Upgrade.
      </p>
      <label className="flex items-center gap-2 text-sm text-slate-800">
        <input
          type="checkbox"
          data-testid="settings-automation-digest"
          checked={form.automationDigest}
          onChange={() => setForm((p) => ({ ...p, automationDigest: !p.automationDigest }))}
          className="accent-[#0d2b4e]"
        />
        Receber resumo das automações que me envolvem
      </label>
      <SaveRow saving={saving} onSave={() => void save()} testId="settings-automation-save" />
    </div>
  );
}

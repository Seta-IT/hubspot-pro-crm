'use client';

// Nome do usuário logado (GET /api/auth/session), com cache por aba. Usado como responsável
// padrão de tarefa; '' enquanto carrega ou sem sessão (o servidor também preenche quando vazio).
import { useEffect, useState } from 'react';

let cached: string | null = null;
let inflight: Promise<string> | null = null;

function loadCurrentUserName(): Promise<string> {
  if (cached !== null) return Promise.resolve(cached);
  if (!inflight) {
    inflight = fetch('/api/auth/session', { credentials: 'same-origin', cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        const u = (j?.data?.user ?? null) as { name?: string; email?: string } | null;
        cached = String(u?.name || u?.email || '').trim();
        return cached;
      })
      .catch(() => '')
      .finally(() => {
        inflight = null;
      });
  }
  return inflight;
}

export function useCurrentUserName(): string {
  const [name, setName] = useState<string>(cached || '');
  useEffect(() => {
    let alive = true;
    void loadCurrentUserName().then((n) => {
      if (alive) setName(n);
    });
    return () => {
      alive = false;
    };
  }, []);
  return name;
}

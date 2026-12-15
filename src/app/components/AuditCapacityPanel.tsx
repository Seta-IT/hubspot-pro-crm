'use client';

import React, { useEffect, useState } from 'react';

// 15/12/2026: aviso do teto do histórico de auditoria (aparece a partir de 80% do teto).
// Só leitura. A API só devolve "capacity" na consulta ampla (admin ou escopo Todos); para os
// demais perfis a resposta não traz o campo ou vem 403, e o painel não aparece.

interface Capacity {
  count: number;
  max: number;
  warnAt: number;
  remaining: number;
  usedPercent: number;
  level: 'OK' | 'WARN' | 'FULL';
  message: string | null;
}

export const AUDIT_CAPACITY_URL = '/api/data-health/audit?limit=1';

export function AuditCapacityPanel() {
  const [capacity, setCapacity] = useState<Capacity | null>(null);

  useEffect(() => {
    let alive = true;
    fetch(AUDIT_CAPACITY_URL, { cache: 'no-store' })
      .then(async (res) => (res.ok ? res.json().catch(() => null) : null))
      .then((json) => {
        if (alive && json && json.capacity) setCapacity(json.capacity as Capacity);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  if (!capacity || capacity.level === 'OK' || !capacity.message) return null;
  const full = capacity.level === 'FULL';
  return (
    <div
      role="alert"
      data-testid="dh-audit-capacity"
      data-level={capacity.level}
      className={
        'rounded-2xl border p-4 text-sm ' +
        (full ? 'border-rose-300 bg-rose-50 text-rose-800' : 'border-amber-300 bg-amber-50 text-amber-900')
      }
    >
      <div className="font-semibold">Histórico de auditoria perto do teto</div>
      <p className="mt-1 text-xs">{capacity.message}</p>
    </div>
  );
}

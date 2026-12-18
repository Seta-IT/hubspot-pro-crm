'use client';
// Propriedades do CRM no navegador (paridade HubSpot, 16/12/2026): busca /api/properties uma vez
// por objeto e guarda em memória. Rótulos das opções vêm daqui (o registro guarda o valor interno).
import { useEffect, useState } from 'react';
import type { CrmPropertyDefinition, CrmPropertyObjectType } from '../../modules/properties/property-definitions';
import { optionLabel } from '../../modules/properties/property-definitions';

const cache = new Map<CrmPropertyObjectType, CrmPropertyDefinition[]>();
const inflight = new Map<CrmPropertyObjectType, Promise<CrmPropertyDefinition[]>>();
const listeners = new Set<() => void>();

export async function fetchCrmProperties(objectType: CrmPropertyObjectType, force = false): Promise<CrmPropertyDefinition[]> {
  if (!force && cache.has(objectType)) return cache.get(objectType)!;
  if (!force && inflight.has(objectType)) return inflight.get(objectType)!;
  const p = (async () => {
    try {
      const r = await fetch(`/api/properties?objectType=${objectType}`, { cache: 'no-store' });
      const j = await r.json().catch(() => ({}));
      const list = r.ok && Array.isArray(j?.data) ? (j.data as CrmPropertyDefinition[]) : [];
      cache.set(objectType, list);
      listeners.forEach((fn) => fn());
      return list;
    } finally {
      inflight.delete(objectType);
    }
  })();
  inflight.set(objectType, p);
  return p;
}

/** Recarrega depois de editar em Configurações > Propriedades. */
export function invalidateCrmProperties(): void {
  cache.clear();
  listeners.forEach((fn) => fn());
}

export function useCrmProperties(objectType: CrmPropertyObjectType): CrmPropertyDefinition[] {
  const [defs, setDefs] = useState<CrmPropertyDefinition[]>(() => cache.get(objectType) || []);
  useEffect(() => {
    let alive = true;
    const sync = () => {
      const c = cache.get(objectType);
      if (c) setDefs(c);
      else void fetchCrmProperties(objectType).then((l) => alive && setDefs(l));
    };
    listeners.add(sync);
    sync();
    return () => {
      alive = false;
      listeners.delete(sync);
    };
  }, [objectType]);
  return defs;
}

export function findProperty(defs: CrmPropertyDefinition[], name: string): CrmPropertyDefinition | undefined {
  return defs.find((d) => d.name === name);
}

/** Valor da propriedade no registro: nome interno primeiro, depois os nomes antigos. */
export function propertyRawValue(def: CrmPropertyDefinition | undefined, name: string, cp: Record<string, unknown> | undefined): unknown {
  if (!cp) return undefined;
  for (const k of [name, ...(def?.aliases || [])]) {
    const v = cp[k];
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return undefined;
}

export function propertyDisplay(def: CrmPropertyDefinition | undefined, raw: unknown): string {
  return optionLabel(def, raw);
}

/** Opções visíveis no menu (+ a opção atual, mesmo oculta, para não sumir do registro). */
export function selectOptions(def: CrmPropertyDefinition | undefined, currentValue?: string): { value: string; label: string }[] {
  if (!def?.options) return [];
  return def.options.filter((o) => !o.hidden || o.value === currentValue).map((o) => ({ value: o.value, label: o.label }));
}

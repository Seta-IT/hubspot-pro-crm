'use client';

import React, { useState } from 'react';

// CISO 15/12/2026: checagem só leitura de coerência entre o estado e as tabelas espelho.
// Nada é limpo por aqui; a limpeza de órfãs exige aprovação e backup.

interface TableReport {
  table: string;
  stateCount: number;
  mirrorCount: number;
  orphanInMirror: string[];
  orphanInMirrorCount: number;
  orphanInMirrorTombstoned: number;
  missingInMirror: string[];
  missingInMirrorCount: number;
}

interface Report {
  available: boolean;
  reason?: string;
  tables?: TableReport[];
  totals?: { orphanInMirror: number; missingInMirror: number };
}

export const MIRROR_ORPHANS_URL = '/api/data-health/mirror-orphans';

export function MirrorOrphansPanel() {
  const [report, setReport] = useState<Report | null>(null);
  const [message, setMessage] = useState<string>('');
  const [loading, setLoading] = useState(false);

  const run = async () => {
    setLoading(true);
    setMessage('');
    try {
      const res = await fetch(MIRROR_ORPHANS_URL, { cache: 'no-store' });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setReport(null);
        setMessage(json?.error || 'Não foi possível conferir o espelho agora.');
      } else if (json?.data) {
        setReport(json.data as Report);
        if (json.data.available === false) setMessage(json.data.reason || 'Espelho indisponível.');
      }
    } catch {
      setMessage('Não foi possível conferir o espelho agora.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div data-testid="dh-mirror-orphans" className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">Coerência do espelho (somente leitura)</h3>
          <p className="text-xs text-slate-500">
            Compara as tabelas espelho (crm_contacts, crm_companies, crm_deals) com o estado gravado. Nenhuma limpeza é feita aqui.
          </p>
        </div>
        <button
          type="button"
          onClick={run}
          disabled={loading}
          className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 disabled:opacity-50"
        >
          {loading ? 'Conferindo...' : 'Conferir espelho'}
        </button>
      </div>
      {message && <p className="text-xs text-rose-600">{message}</p>}
      {report?.available && report.tables && (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-slate-500">
                <th className="py-1 pr-3">Tabela</th>
                <th className="py-1 pr-3">No estado</th>
                <th className="py-1 pr-3">No espelho</th>
                <th className="py-1 pr-3">Órfãs no espelho</th>
                <th className="py-1 pr-3">Faltam no espelho</th>
              </tr>
            </thead>
            <tbody>
              {report.tables.map((t) => (
                <tr key={t.table} className="border-t border-slate-100 align-top">
                  <td className="py-1 pr-3 font-mono">{t.table}</td>
                  <td className="py-1 pr-3">{t.stateCount}</td>
                  <td className="py-1 pr-3">{t.mirrorCount}</td>
                  <td className="py-1 pr-3">
                    {t.orphanInMirrorCount}
                    {t.orphanInMirrorCount > 0 && (
                      <span className="block text-slate-500">
                        {t.orphanInMirrorTombstoned} com tombstone. {t.orphanInMirror.slice(0, 20).join(', ')}
                      </span>
                    )}
                  </td>
                  <td className="py-1 pr-3">
                    {t.missingInMirrorCount}
                    {t.missingInMirrorCount > 0 && <span className="block text-slate-500">{t.missingInMirror.slice(0, 20).join(', ')}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

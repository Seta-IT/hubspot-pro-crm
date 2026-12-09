'use client';

// Painel do módulo Estoque (lote 1): fichas por status, quadro de pedidos de compra, LIs e alertas.
// Só leitura nesta versão; sem dados, mostra vazio (nada de número de exemplo).
import React, { useCallback, useEffect, useState } from 'react';
import ListRefreshButton from './ListRefreshButton';
import {
  importLicenseStatusLabel,
  isDashboardEmpty,
  loadEstoqueDashboard,
  purchaseBoardColumns,
  unitStatusRows,
  type EstoqueDashboardData,
  type FetchLike,
} from '../lib/estoque-ui';

const browserFetch: FetchLike = (input, init) => fetch(input, init);

export default function EstoqueDashboard({ fetchImpl = browserFetch }: { fetchImpl?: FetchLike }) {
  const [data, setData] = useState<EstoqueDashboardData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    const r = await loadEstoqueDashboard(fetchImpl);
    if (r.ok) {
      setData(r.data);
      setError(null);
    } else {
      setData(null);
      setError(r.message);
    }
    setLoading(false);
  }, [fetchImpl]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div data-testid="estoque-dashboard" className="bg-white rounded-md border border-slate-200 p-3.5 space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-base font-semibold text-slate-900">Fichas, compras e LIs</h2>
        <ListRefreshButton listing="estoque" loading={loading} ariaLabel="Atualizar painel do Estoque" onClick={() => void load()} />
      </div>

      {error && (
        <p data-testid="estoque-dashboard-erro" className="text-sm text-slate-600 border border-slate-200 rounded p-3 bg-slate-50">
          {error}
        </p>
      )}

      {!error && !data && <p className="text-sm text-slate-500">Carregando…</p>}

      {data && (
        <>
          {isDashboardEmpty(data) && (
            <p data-testid="estoque-dashboard-vazio" className="text-sm text-slate-600 border border-slate-200 rounded p-3 bg-slate-50">
              Nenhuma ficha de unidade, pedido de compra ou LI cadastrado ainda.
            </p>
          )}

          <section aria-label="Fichas por status">
            <h3 className="text-sm font-semibold text-slate-800 mb-2">Fichas de unidade ({data.units.total})</h3>
            <div className="grid grid-cols-2 md:grid-cols-7 gap-2">
              {unitStatusRows(data).map((r) => (
                <div key={r.status} className="rounded border border-slate-200 p-2">
                  <div className="text-xs text-slate-500">{r.label}</div>
                  <div className="text-lg font-semibold text-slate-900">{r.count}</div>
                </div>
              ))}
            </div>
          </section>

          <section aria-label="Pedidos de compra">
            <h3 className="text-sm font-semibold text-slate-800 mb-2">Pedidos de compra ({data.purchases.total})</h3>
            <div className="flex gap-2 overflow-x-auto pb-1">
              {purchaseBoardColumns(data).map((col) => (
                <div key={col.stage} className="min-w-[150px] rounded border border-slate-200 bg-slate-50 p-2">
                  <div className="text-xs font-semibold text-slate-700">
                    {col.label} <span className="text-slate-400">({col.cards.length})</span>
                  </div>
                  <ul className="mt-1 space-y-1">
                    {col.cards.map((c) => (
                      <li key={c.id} className="rounded bg-white border border-slate-200 p-1.5 text-xs">
                        <div className="font-semibold text-slate-800">{c.code}</div>
                        <div className="text-slate-600">{c.title}</div>
                        <div className="text-slate-400">
                          {c.isImport ? 'Importação' : 'Nacional'} · {c.daysInStage}d na etapa{c.late ? ' · atrasado' : ''}
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </section>

          <section aria-label="Licenças de importação">
            <h3 className="text-sm font-semibold text-slate-800 mb-2">Licenças de Importação ({data.importLicenses.length})</h3>
            {data.importLicenses.length === 0 ? (
              <p className="text-xs text-slate-500">Nenhuma LI registrada.</p>
            ) : (
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-left text-slate-500">
                    <th className="py-1">Nº da LI</th>
                    <th>Órgão anuente</th>
                    <th>Status</th>
                    <th>Validade</th>
                    <th>Aviso</th>
                  </tr>
                </thead>
                <tbody>
                  {data.importLicenses.map((l) => (
                    <tr key={l.id} className="border-t border-slate-100">
                      <td className="py-1">{l.liNumber || '—'}</td>
                      <td>{l.agency || '—'}</td>
                      <td>{importLicenseStatusLabel(l.status)}</td>
                      <td>{l.validUntil || '—'}</td>
                      <td>{l.alert ? (l.alert.daysLeft < 0 ? 'Vencida' : `Vence em ${l.alert.daysLeft} dia(s)`) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          <section aria-label="Alertas">
            <h3 className="text-sm font-semibold text-slate-800 mb-2">Alertas ({data.alerts.length})</h3>
            {data.alerts.length === 0 ? (
              <p className="text-xs text-slate-500">Sem alertas.</p>
            ) : (
              <ul className="text-xs text-slate-700 list-disc pl-4">
                {data.alerts.map((a) => (
                  <li key={`${a.kind}-${a.refId}`}>{a.text}</li>
                ))}
              </ul>
            )}
          </section>

          <p className="text-[11px] text-slate-400">
            Origem: {data.source} Fotos: {data.storage.configured ? 'Cloudflare R2 configurado' : 'Cloudflare R2 ainda não configurado'}. Aprovador de compras:{' '}
            {data.approverConfigured ? 'configurado' : 'não configurado'}.
          </p>
        </>
      )}
    </div>
  );
}

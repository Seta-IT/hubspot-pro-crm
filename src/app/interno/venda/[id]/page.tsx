'use client';

import React, { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { SaleOrderDocumentView } from '../../../components/SaleOrderDocumentView';
import type { SaleOrderDocumentModel } from '../../../lib/sale-order-document';
import { downloadSaleOrderPdf } from '../../../lib/sale-order-pdf';

/**
 * Documento do pedido de venda. Sem link público: o middleware exige sessão antes desta página
 * e a API exige sessão MFA com acesso ao ERP. Sem login, vai para /login?next=... e volta aqui.
 * "?pdf=1" baixa o PDF ao abrir (gerado no navegador, nada é gravado).
 */
export default function InternalSaleOrderPage() {
  const params = useParams();
  const rawId = decodeURIComponent(String(params?.id || '')).trim();
  const [model, setModel] = useState<SaleOrderDocumentModel | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!rawId) {
      setError('Pedido de venda não identificado.');
      setLoading(false);
      return;
    }
    let cancelled = false;
    const next = `/interno/venda/${encodeURIComponent(rawId)}${typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('pdf') === '1' ? '?pdf=1' : ''}`;
    fetch(`/api/erp/sales-orders/${encodeURIComponent(rawId)}/document`, {
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'manual',
    })
      .then(async (res) => {
        if (cancelled) return;
        if (res.status === 401 || res.status === 0 || res.type === 'opaqueredirect') {
          window.location.assign(`/login?next=${encodeURIComponent(next)}`);
          return;
        }
        const json = await res.json().catch(() => null);
        if (!res.ok || !json?.data) {
          setError(
            res.status === 403
              ? 'Seu perfil não tem permissão para ver este pedido.'
              : res.status === 404
                ? 'Pedido de venda não encontrado.'
                : 'Não foi possível carregar o pedido.'
          );
          setLoading(false);
          return;
        }
        setModel(json.data as SaleOrderDocumentModel);
        setLoading(false);
      })
      .catch(() => {
        if (cancelled) return;
        setError('Não foi possível carregar o pedido.');
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [rawId]);

  const pdfBaixado = React.useRef(false);
  useEffect(() => {
    if (!model || pdfBaixado.current || typeof window === 'undefined') return;
    if (new URLSearchParams(window.location.search).get('pdf') !== '1') return;
    pdfBaixado.current = true;
    downloadSaleOrderPdf(model);
  }, [model]);

  if (loading) {
    return (
      <div className="min-h-screen bg-[#f4f6f9] flex items-center justify-center p-6">
        <p className="text-sm font-semibold text-[#1e3a6e]">Carregando pedido de venda...</p>
      </div>
    );
  }
  if (!model) {
    return (
      <div className="min-h-screen bg-[#f4f6f9] flex items-center justify-center p-6">
        <div className="max-w-md rounded-lg border border-slate-200 bg-white p-6 text-center">
          <p className="text-sm text-slate-700">{error || 'Pedido de venda não encontrado.'}</p>
          <a href="/" className="mt-4 inline-flex rounded-md bg-[#1e3a6e] px-4 py-2 text-xs font-semibold text-white">
            Voltar ao STI-hub
          </a>
        </div>
      </div>
    );
  }
  return <SaleOrderDocumentView model={model} />;
}

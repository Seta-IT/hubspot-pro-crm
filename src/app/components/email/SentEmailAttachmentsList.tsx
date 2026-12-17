'use client';

// Arquivos anexados em e-mails enviados, guardados junto do registro (17/12/2026).
// Lista por chamado, contato, empresa, negócio, proposta, fatura, contrato ou OS e baixa pelo STI-hub.
import React, { useEffect, useState } from 'react';
import { Download, Paperclip } from 'lucide-react';
import { formatAttachmentSize } from './EmailAttachmentPicker';

export type SentAttachmentLinkKey =
  | 'ticketId'
  | 'contactId'
  | 'companyId'
  | 'dealId'
  | 'proposalId'
  | 'invoiceId'
  | 'contractId'
  | 'serviceOrderId';

interface SentAttachmentRow {
  id: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  sentAt: string;
  sentBy: string;
  subject: string;
  emailRef: string;
}

function base64ToBlob(b64: string, type: string): Blob {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type });
}

export async function downloadSentAttachment(id: string): Promise<string | null> {
  const res = await fetch(`/api/communications/attachments/${encodeURIComponent(id)}`);
  if (!res.ok) return 'Não foi possível baixar o arquivo.';
  const json = await res.json();
  const d = json?.data;
  if (!d?.contentBase64) return 'Não foi possível baixar o arquivo.';
  const url = URL.createObjectURL(base64ToBlob(String(d.contentBase64), String(d.contentType || 'application/octet-stream')));
  const a = document.createElement('a');
  a.href = url;
  a.download = String(d.filename || 'anexo');
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
  return null;
}

export default function SentEmailAttachmentsList({
  linkKey,
  linkId,
  refreshKey,
  title = 'Arquivos enviados por e-mail',
}: {
  linkKey: SentAttachmentLinkKey;
  linkId: string | null | undefined;
  /** Muda depois de um envio para recarregar a lista. */
  refreshKey?: unknown;
  title?: string;
}) {
  const [rows, setRows] = useState<SentAttachmentRow[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!linkId) {
      setRows([]);
      return;
    }
    let alive = true;
    fetch(`/api/communications/attachments?${linkKey}=${encodeURIComponent(linkId)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (alive) setRows(Array.isArray(j?.data) ? j.data : []);
      })
      .catch(() => {
        if (alive) setRows([]);
      });
    return () => {
      alive = false;
    };
  }, [linkKey, linkId, refreshKey]);

  if (!rows.length) return null;
  return (
    <div data-testid="sent-email-attachments" className="rounded-md border border-slate-200 bg-white p-3 space-y-2">
      <p className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
        <Paperclip className="w-3.5 h-3.5 text-slate-500" /> {title}
      </p>
      <ul className="divide-y divide-slate-100">
        {rows.map((r) => (
          <li key={r.id} className="py-1.5 flex items-center justify-between gap-3 text-[11px]">
            <div className="min-w-0">
              <p className="font-semibold text-slate-800 truncate" title={r.filename}>{r.filename}</p>
              <p className="text-slate-500 truncate">
                {new Date(r.sentAt).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}
                {r.sentBy ? ` • ${r.sentBy}` : ''} • {formatAttachmentSize(r.sizeBytes)}
                {r.subject ? ` • ${r.subject}` : ''}
              </p>
            </div>
            <button
              type="button"
              onClick={async () => {
                setError(null);
                const err = await downloadSentAttachment(r.id);
                if (err) setError(err);
              }}
              className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 text-slate-700 font-semibold hover:bg-slate-50 cursor-pointer"
            >
              <Download className="w-3 h-3" /> Baixar
            </button>
          </li>
        ))}
      </ul>
      {error && <p role="alert" className="text-[11px] font-semibold text-red-700">{error}</p>}
    </div>
  );
}

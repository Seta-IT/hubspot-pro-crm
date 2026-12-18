'use client';

// Botão "Anexar arquivo" dos e-mails de chamados e do ERP (17/12/2026).
// Mesmas regras do e-mail do CRM: PDF, imagens, Word, Excel, PowerPoint, texto e CSV;
// até 5 arquivos e 2,5 MB no total. O servidor confere tudo de novo (tipo pelo conteúdo).
import React, { useRef, useState } from 'react';
import { Paperclip, X } from 'lucide-react';
import {
  ALLOWED_ATTACHMENT_TYPES,
  MAILBOX_ATTACHMENT_LIMIT,
  MAILBOX_ATTACHMENT_TOO_LARGE,
  MAILBOX_ATTACHMENT_TYPE_DENIED,
  MAILBOX_MAX_ATTACHMENTS,
  MAILBOX_MAX_ATTACHMENT_BYTES,
  MAILBOX_MAX_ATTACHMENT_TOTAL_BYTES,
  extensionOf,
  sanitizeAttachmentFilename,
} from '../../../modules/email/mailbox-attachments';

export interface PickedEmailAttachment {
  id: string;
  filename: string;
  contentType: string;
  contentBase64: string;
  size: number;
}

/** O que vai no corpo do POST (o servidor recusa qualquer outro campo). */
export function toUserAttachmentPayload(list: PickedEmailAttachment[]) {
  return list.map((a) => ({ filename: a.filename, contentType: a.contentType, contentBase64: a.contentBase64 }));
}

export function formatAttachmentSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
}

const ACCEPT = Object.keys(ALLOWED_ATTACHMENT_TYPES).map((e) => `.${e}`).join(',');

export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => {
      const res = String(reader.result || '');
      const comma = res.indexOf(',');
      resolve(comma >= 0 ? res.slice(comma + 1) : res);
    };
    reader.readAsDataURL(file);
  });
}

export default function EmailAttachmentPicker({
  value,
  onChange,
  disabled,
  /** Bytes que o sistema já anexa (documentos montados no servidor), somados ao teto. */
  reservedBytes = 0,
}: {
  value: PickedEmailAttachment[];
  onChange: (next: PickedEmailAttachment[]) => void;
  disabled?: boolean;
  reservedBytes?: number;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [error, setError] = useState<string | null>(null);

  const addFiles = async (fileList: FileList | null) => {
    if (!fileList || !fileList.length) return;
    setError(null);
    const next = [...value];
    for (const file of Array.from(fileList)) {
      if (next.length >= MAILBOX_MAX_ATTACHMENTS) {
        setError(MAILBOX_ATTACHMENT_LIMIT);
        break;
      }
      const filename = sanitizeAttachmentFilename(file.name);
      const ext = filename ? extensionOf(filename) : '';
      const mime = ext ? ALLOWED_ATTACHMENT_TYPES[ext] : null;
      if (!filename || !mime) {
        setError(MAILBOX_ATTACHMENT_TYPE_DENIED);
        continue;
      }
      if (file.size > MAILBOX_MAX_ATTACHMENT_BYTES) {
        setError(MAILBOX_ATTACHMENT_TOO_LARGE);
        continue;
      }
      const used = reservedBytes + next.reduce((n, a) => n + a.size, 0);
      if (used + file.size > MAILBOX_MAX_ATTACHMENT_TOTAL_BYTES) {
        setError(MAILBOX_ATTACHMENT_TOO_LARGE);
        continue;
      }
      try {
        next.push({
          id: `att-${Date.now()}-${next.length}`,
          filename,
          contentType: mime,
          contentBase64: await fileToBase64(file),
          size: file.size,
        });
      } catch {
        setError('Não foi possível ler o arquivo.');
      }
    }
    onChange(next);
    if (inputRef.current) inputRef.current.value = '';
  };

  return (
    <div data-testid="email-attachment-picker" className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={disabled || value.length >= MAILBOX_MAX_ATTACHMENTS}
          onClick={() => inputRef.current?.click()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
        >
          <Paperclip className="w-3.5 h-3.5" /> Anexar arquivo
        </button>
        <span className="text-[11px] text-slate-500">
          PDF, imagem, Word, Excel, PowerPoint, texto ou CSV. Até {MAILBOX_MAX_ATTACHMENTS} arquivos e 2,5 MB no total.
        </span>
        <input
          ref={inputRef}
          type="file"
          multiple
          accept={ACCEPT}
          className="hidden"
          data-testid="email-attachment-input"
          onChange={(e) => void addFiles(e.target.files)}
        />
      </div>
      {value.length > 0 && (
        <ul className="flex flex-wrap gap-1.5">
          {value.map((a) => (
            <li
              key={a.id}
              className="inline-flex items-center gap-1.5 pl-2 pr-1 py-1 rounded border border-slate-200 bg-slate-50 text-[11px] text-slate-800"
            >
              <Paperclip className="w-3 h-3 text-slate-500" />
              <span className="font-semibold max-w-[220px] truncate" title={a.filename}>{a.filename}</span>
              <span className="text-slate-500">{formatAttachmentSize(a.size)}</span>
              <button
                type="button"
                aria-label={`Tirar ${a.filename}`}
                disabled={disabled}
                onClick={() => onChange(value.filter((x) => x.id !== a.id))}
                className="p-0.5 rounded hover:bg-slate-200 text-slate-500 cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p role="alert" className="text-[11px] font-semibold text-red-700">
          {error}
        </p>
      )}
    </div>
  );
}

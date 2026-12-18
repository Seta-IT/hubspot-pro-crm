'use client';

// Botão "Inserir campo": lista os campos chave (contato, empresa, negócio, proposta, vendedor)
// para colocar no assunto ou no texto do e-mail. Usado em Modelos de e-mail e nos compositores.
import React, { useEffect, useRef, useState } from 'react';
import { Braces } from 'lucide-react';
import {
  EMAIL_MERGE_FIELD_GROUPS,
  type EmailMergeField,
  type EmailMergeFieldGroupId,
} from '../../lib/email-merge-fields';

export function MergeFieldPicker({
  onPick,
  groups,
  label = 'Inserir campo',
  align = 'left',
  direction = 'down',
  testId = 'merge-field-picker',
}: {
  onPick: (field: EmailMergeField) => void;
  /** Grupos a mostrar (padrão: todos). */
  groups?: readonly EmailMergeFieldGroupId[];
  label?: string;
  align?: 'left' | 'right';
  direction?: 'up' | 'down';
  testId?: string;
}) {
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const shown = EMAIL_MERGE_FIELD_GROUPS.filter((g) => !groups || groups.includes(g.id));

  return (
    <div ref={boxRef} className="relative inline-block">
      <button
        type="button"
        // mousedown no botão não tira o foco/seleção do campo de texto
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        data-testid={testId}
        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 bg-white text-[11px] font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
      >
        <Braces className="w-3.5 h-3.5" /> {label}
      </button>
      {open && (
        <div
          role="menu"
          className={`absolute z-30 w-64 max-h-72 overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-xl p-1 ${
            align === 'right' ? 'right-0' : 'left-0'
          } ${direction === 'up' ? 'bottom-full mb-1' : 'top-full mt-1'}`}
        >
          {shown.map((g) => (
            <div key={g.id}>
              <p className="px-2 pt-1.5 pb-0.5 text-[10px] font-semibold uppercase text-slate-400">{g.label}</p>
              {g.fields.map((f) => (
                <button
                  key={f.key}
                  type="button"
                  role="menuitem"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    onPick(f);
                    setOpen(false);
                  }}
                  data-testid={`${testId}-${f.key}`}
                  className="w-full flex items-center justify-between gap-2 text-left px-2 py-1.5 text-xs text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  <span>{f.label}</span>
                  <code className="text-[10px] text-slate-400">{`{{${f.key}}}`}</code>
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default MergeFieldPicker;

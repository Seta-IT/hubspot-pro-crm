'use client';

import { RefreshCw } from 'lucide-react';

export interface ListRefreshButtonProps {
  onClick: () => void | Promise<void>;
  loading?: boolean;
  disabled?: boolean;
  label?: string;
  ariaLabel?: string;
  listing?: string;
}

export default function ListRefreshButton({
  onClick,
  loading = false,
  disabled = false,
  label = 'Atualizar',
  ariaLabel,
  listing,
}: ListRefreshButtonProps) {
  const busy = Boolean(loading || disabled);
  const accessible = ariaLabel || 'Atualizar listagem';
  return (
    <button
      type="button"
      data-testid="list-refresh-button"
      data-refresh-listing={listing || undefined}
      aria-label={accessible}
      aria-busy={loading ? true : undefined}
      title={accessible}
      disabled={busy}
      onClick={() => {
        if (!busy) void onClick();
      }}
      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
    >
      <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
      {label}
    </button>
  );
}

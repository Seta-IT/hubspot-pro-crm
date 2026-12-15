import type { ReactNode } from 'react';

export interface CrmFilterOption {
  value: string;
  label: string;
}

export interface CrmFilterDef {
  id: string;
  label: string;
  options: CrmFilterOption[];
}

export interface CrmColumnDef<Row> {
  id: string;
  label: string;
  defaultOn: boolean;
  render: (row: Row) => ReactNode;
  csv: (row: Row) => string;
  /** Largura mínima da coluna em px (rolagem horizontal). */
  width?: number;
}

export interface CrmBulkAction {
  id: string;
  label: string;
  icon?: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  /** Dica (title) — ex.: "Em breve" ou o motivo do bloqueio. */
  hint?: string;
  danger?: boolean;
  /** Vai para o menu "Mais". */
  overflow?: boolean;
}

export interface CrmSortOption {
  value: string;
  label: string;
}

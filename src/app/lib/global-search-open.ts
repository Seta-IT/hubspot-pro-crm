// Busca global do cabeçalho: decide ONDE abrir o resultado respeitando o módulo atual
// (CRM, ERP ou STI HUB Desk Service). Quando o tipo não existe no módulo atual, cai no
// módulo dono do registro (destino sensato).

export type SearchSystemContext = 'CRM' | 'ERP' | 'DESK' | 'OTHER';

export function searchSystemContext(activeModule: string): SearchSystemContext {
  if (activeModule === 'ERP_GESTAOCLICK') return 'ERP';
  if (activeModule === 'SERVICE_DESK') return 'DESK';
  if (
    activeModule === 'OVERVIEW_AI' ||
    activeModule === 'DEALS_KANBAN' ||
    activeModule === 'CONTACTS_COMPANIES' ||
    activeModule === 'MARKETING_FORMS' ||
    activeModule === 'AUTOMATIONS' ||
    activeModule === 'DATA_HEALTH'
  ) {
    return 'CRM';
  }
  return 'OTHER';
}

export interface SearchEntryLike {
  id: string;
  entityId: string;
  category: string;
  title: string;
}

export type SearchOpenTarget =
  | { kind: 'CRM_COMPANY_RECORD'; id: string }
  | { kind: 'CRM_CONTACT_RECORD'; id: string }
  | { kind: 'CRM_DEAL'; id: string }
  | { kind: 'DESK_TICKET'; id: string }
  | { kind: 'ERP_ENTITY'; erpType: string; section: string; id: string; query: string };

const ERP_CATEGORY_TARGET: Record<string, { erpType: string; section: string }> = {
  PROPOSALS: { erpType: 'PROPOSAL', section: 'ORCAMENTOS' },
  PRODUCTS: { erpType: 'PRODUCT', section: 'ITENS' },
  CONTRACTS: { erpType: 'CONTRACT', section: 'CONTRATOS' },
  INVOICES: { erpType: 'INVOICE', section: 'FISCAL' },
  SERVICE_ORDERS: { erpType: 'SERVICE_ORDER', section: 'ORDENS_SERVICOS' },
  SALES_ORDERS: { erpType: 'SALE_ORDER', section: 'VENDAS' },
};

export function isSupplierSearchEntry(entry: SearchEntryLike): boolean {
  return entry.category === 'COMPANIES' && entry.id.startsWith('COMPANIES:sup-');
}

export function resolveSearchOpenTarget(entry: SearchEntryLike, activeModule: string): SearchOpenTarget | null {
  const ctx = searchSystemContext(activeModule);
  switch (entry.category) {
    case 'COMPANIES':
      // Fornecedor só existe no ERP. Empresa: no ERP abre o cadastro do ERP; no CRM, no Desk
      // e nas demais telas abre a ficha da empresa no CRM.
      if (isSupplierSearchEntry(entry)) {
        return { kind: 'ERP_ENTITY', erpType: 'SUPPLIER', section: 'CADASTROS', id: entry.entityId, query: entry.title };
      }
      if (ctx === 'ERP') {
        return { kind: 'ERP_ENTITY', erpType: 'CUSTOMER', section: 'CADASTROS', id: entry.entityId, query: entry.title };
      }
      return { kind: 'CRM_COMPANY_RECORD', id: entry.entityId };
    case 'CONTACTS':
      return { kind: 'CRM_CONTACT_RECORD', id: entry.entityId };
    case 'DEALS':
      return { kind: 'CRM_DEAL', id: entry.entityId };
    case 'TICKETS':
      return { kind: 'DESK_TICKET', id: entry.entityId };
    default: {
      const erp = ERP_CATEGORY_TARGET[entry.category];
      return erp ? { kind: 'ERP_ENTITY', erpType: erp.erpType, section: erp.section, id: entry.entityId, query: entry.title } : null;
    }
  }
}


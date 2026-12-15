// ============================================================================
// CCE-5 (15/12/2026) — Montagem da fila de pendentes a partir do extrato do HubSpot.
// Entrada: os arquivos da importação final (/workspace/crm-backups/hubspot-final-2026-12-14):
// empresas, contatos, owners, plano (excludedList/hsDupGroups), pares contato->empresa e
// negócios (+ associações). Saída: HubspotPendingCompany[] com as sugestões calculadas.
// Função pura — o script scripts/cce5/hubspot-pending-queue.ts lê os arquivos e grava (ou não).
// ============================================================================
import type { Company, Contact } from '../../db/types';
import { CompanyMatchIndex, SUGGESTION_LIMIT_DEFAULT } from './hubspot-pending-matching';
import {
  pendingIdFor,
  type HubspotPendingCompany,
  type HubspotPendingContactRef,
  type HubspotPendingDealRef,
  type HubspotPendingEngagement,
  type HubspotPendingHistory,
  type HubspotPendingKind,
} from './hubspot-pending-store';

type Rec = Record<string, any>;

export interface HubspotExtractInput {
  companies: Rec[];
  contacts: Rec[];
  owners?: Rec[];
  /** plan.excludedList: motivo => [{hubspotId, name, cnpj, domain, sti?}] */
  excludedList: Record<string, Rec[]>;
  /** plan.hsDupGroups: cnpjDigits => [{hubspotId,...}] */
  hsDupGroups?: Record<string, Rec[]>;
  /** [contactHubspotId, companyHubspotId] */
  contactCompanyPairs?: Array<[string, string]>;
  deals?: Rec[];
  /** [dealId, companyHubspotId | 'Unassigned', contactHubspotId] */
  dealAssociations?: Array<[string, string, string]>;
  /** companyHubspotId => engagements (quando o extrato tiver notas/atividades). */
  engagementsByCompany?: Record<string, HubspotPendingEngagement[]>;
}

export const EXCLUSION_REASON_KIND: Array<[RegExp, HubspotPendingKind]> = [
  [/sem cnpj/i, 'SEM_CNPJ'],
  [/repetido/i, 'CNPJ_REPETIDO'],
  [/conflito/i, 'CONFLITO'],
  [/(invalido|inválido|digitos|dígitos)/i, 'CNPJ_INVALIDO'],
];

export function kindForExclusionReason(reason: string): HubspotPendingKind | null {
  if (/contato/i.test(reason)) return null;
  for (const [re, kind] of EXCLUSION_REASON_KIND) if (re.test(reason)) return kind;
  return null;
}

const str = (v: unknown): string | null => {
  const s = String(v ?? '').trim();
  return s ? s : null;
};

function brDate(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return String(d.getUTCDate()).padStart(2, '0') + '/' + String(d.getUTCMonth() + 1).padStart(2, '0') + '/' + d.getUTCFullYear();
}

function brl(n: number): string {
  return 'R$ ' + n.toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

export function historySummary(h: Omit<HubspotPendingHistory, 'summary'>): string {
  const parts: string[] = [];
  if (h.hubspotCreatedAt) parts.push('Criada no HubSpot em ' + brDate(h.hubspotCreatedAt));
  parts.push(h.contactsCount + (h.contactsCount === 1 ? ' contato' : ' contatos'));
  parts.push(
    h.dealsCount + (h.dealsCount === 1 ? ' negócio' : ' negócios') + (h.dealsCount ? ' (' + brl(h.dealsAmountTotal) + ')' : '')
  );
  if (h.engagements.length) parts.push(h.engagements.length + ' notas/atividades');
  if (h.hubspotUpdatedAt) parts.push('última alteração em ' + brDate(h.hubspotUpdatedAt));
  return parts.join('; ') + '.';
}

export function buildHubspotPendingQueue(
  input: HubspotExtractInput,
  sti: { companies: Company[]; contacts: Contact[] },
  opts: { now?: string; suggestionLimit?: number } = {}
): HubspotPendingCompany[] {
  const now = opts.now || new Date().toISOString();
  const companiesById = new Map<string, Rec>();
  for (const c of input.companies) companiesById.set(String(c.hubspotId ?? c.hs_object_id), c);
  const contactsById = new Map<string, Rec>();
  for (const c of input.contacts) contactsById.set(String(c.hubspotId ?? c.hs_object_id), c);
  const ownerName = new Map<string, string>();
  for (const o of input.owners || []) ownerName.set(String(o.ownerId), String(o.name || ''));

  const contactsByCompany = new Map<string, Set<string>>();
  const addPair = (ct: string, co: string) => {
    if (!ct || !co) return;
    const s = contactsByCompany.get(co) || new Set<string>();
    s.add(ct);
    contactsByCompany.set(co, s);
  };
  for (const [ct, co] of input.contactCompanyPairs || []) addPair(String(ct), String(co));
  for (const c of input.contacts) if (c.associatedcompanyid) addPair(String(c.hubspotId ?? c.hs_object_id), String(c.associatedcompanyid));

  const dealsById = new Map<string, Rec>();
  for (const d of input.deals || []) dealsById.set(String(d.hubspotDealId ?? d.hs_object_id), d);
  const dealsByCompany = new Map<string, Set<string>>();
  for (const [deal, co] of input.dealAssociations || []) {
    if (!co || co === 'Unassigned') continue;
    const s = dealsByCompany.get(String(co)) || new Set<string>();
    s.add(String(deal));
    dealsByCompany.set(String(co), s);
  }

  const dupOf = new Map<string, string[]>();
  for (const group of Object.values(input.hsDupGroups || {})) {
    const ids = group.map((g) => String(g.hubspotId));
    for (const id of ids) dupOf.set(id, ids.filter((x) => x !== id));
  }

  const index = new CompanyMatchIndex(sti.companies, sti.contacts);
  const out: HubspotPendingCompany[] = [];
  const seen = new Set<string>();

  for (const [reason, list] of Object.entries(input.excludedList || {})) {
    const kind = kindForExclusionReason(reason);
    if (!kind) continue;
    for (const ex of list) {
      const hsId = String(ex.hubspotId);
      if (seen.has(hsId)) continue;
      seen.add(hsId);
      const raw = companiesById.get(hsId) || {};
      const props: Rec = { ...raw, ...Object.fromEntries(Object.entries(ex).filter(([k]) => k !== 'sti')) };

      const contactIds = [...(contactsByCompany.get(hsId) || [])].sort();
      const contacts: HubspotPendingContactRef[] = contactIds.map((id) => {
        const c = contactsById.get(id) || {};
        const name = [str(c.firstname), str(c.lastname)].filter(Boolean).join(' ') || str(c.hs_full_name_or_email) || '';
        return { hubspotId: id, email: str(c.email)?.toLowerCase() ?? null, name, phone: str(c.phone) };
      });

      const dealIds = [...(dealsByCompany.get(hsId) || [])].sort();
      const deals: HubspotPendingDealRef[] = dealIds.map((id) => {
        const d = dealsById.get(id) || {};
        const amount = d.amount !== undefined && d.amount !== null && d.amount !== '' ? Number(d.amount) : null;
        return {
          hubspotDealId: id,
          name: String(d.dealname || ''),
          amount: Number.isFinite(amount as number) ? (amount as number) : null,
          currency: str(d.deal_currency_code),
          pipeline: str(d.pipeline),
          stage: str(d.dealstage),
          closeDate: str(d.closedate),
          createdAt: str(d.createdate),
          ownerName: d.hubspot_owner_id ? ownerName.get(String(d.hubspot_owner_id)) || null : null,
        };
      });
      const engagements = (input.engagementsByCompany || {})[hsId] || [];
      const historyBase = {
        hubspotCreatedAt: str(raw.createdate),
        hubspotUpdatedAt: str(raw.hs_lastmodifieddate),
        contactsCount: contactIds.length,
        dealsCount: dealIds.length,
        dealsAmountTotal: deals.reduce((s, d) => s + (d.amount || 0), 0),
        deals,
        engagements,
      };
      const ownerId = str(raw.hubspot_owner_id);
      const item: HubspotPendingCompany = {
        id: pendingIdFor(hsId),
        hubspotId: hsId,
        kind,
        kindReason: reason,
        status: 'PENDENTE',
        name: str(props.name) || '(sem nome no HubSpot)',
        domain: str(props.domain),
        phone: str(props.phone),
        cnpj: str(props.cnpj),
        address: {
          street: str(props.address),
          city: str(props.city),
          state: str(props.state),
          zip: str(props.zip),
          country: str(props.country),
        },
        hubspotOwnerId: ownerId,
        hubspotOwnerName: ownerId ? ownerName.get(ownerId) || null : null,
        properties: props,
        contacts,
        contactHubspotIds: contactIds,
        dealHubspotIds: dealIds,
        history: { ...historyBase, summary: historySummary(historyBase) },
        related:
          kind === 'CNPJ_REPETIDO'
            ? { hubspotIds: dupOf.get(hsId) || [] }
            : kind === 'CONFLITO' && Array.isArray(ex.sti)
              ? { stiCompanies: ex.sti.map((s: Rec) => ({ id: String(s.id), name: String(s.name || ''), cnpj: str(s.cnpj) })) }
              : undefined,
        suggestions: [],
        bestScore: 0,
        suggestionsComputedAt: null,
        resolution: null,
        rowVersion: 1,
        createdAt: now,
        updatedAt: now,
      };
      applySuggestions(item, index, opts.suggestionLimit, now);
      out.push(item);
    }
  }
  return out;
}

export function applySuggestions(item: HubspotPendingCompany, index: CompanyMatchIndex, limit = SUGGESTION_LIMIT_DEFAULT, now = new Date().toISOString()): HubspotPendingCompany {
  item.suggestions = index.suggest(
    { name: item.name, domain: item.domain, cnpj: item.cnpj, contactEmails: item.contacts.map((c) => c.email || '').filter(Boolean) },
    limit
  );
  item.bestScore = item.suggestions[0]?.score ?? 0;
  item.suggestionsComputedAt = now;
  return item;
}

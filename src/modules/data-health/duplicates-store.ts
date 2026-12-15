// ============================================================================
// Duplicadas sob demanda (perf 15/12/2026)
//
// A detecção de duplicadas (contatos e empresas) saiu do carregamento inicial
// (/api/bootstrap e /api/state). O resultado fica guardado em memória por instância,
// por escopo (carteira), com uma versão tirada do conteúdo dos registros.
// - Mesma versão: devolve o resultado guardado.
// - Poucos registros alterados: reavalia só os pares que envolvem esses registros
//   (O(k·n)); os demais pares vêm do resultado anterior.
// - Muitos registros alterados, inclusões, exclusões ou mudança de ordem: recalcula tudo.
// O resultado é idêntico ao da detecção completa (mesmos pares, mesma ordem).
// ============================================================================

import { Company, Contact, Deal, TimelineEvent } from '../../db/types';
import {
  DuplicateCandidatePair,
  buildCompanyMergePlan,
  buildContactMergePlan,
  buildMergePlanCounts,
  detectDuplicateCompanies,
  detectDuplicateContacts,
} from './deduplication';

export interface DuplicatesInput {
  contacts: Contact[];
  companies: Company[];
  deals: Deal[];
  timeline: TimelineEvent[];
}

export interface DuplicatesResult {
  contactDuplicates: DuplicateCandidatePair<Contact>[];
  companyDuplicates: DuplicateCandidatePair<Company>[];
}

export interface DuplicatesStoreStats {
  fullContactRuns: number;
  fullCompanyRuns: number;
  incrementalContactRuns: number;
  incrementalCompanyRuns: number;
  planRebuilds: number;
  hits: number;
}

interface StoredPair<T> {
  pair: DuplicateCandidatePair<T>;
  /** Posição do par na ordem (i < j) da detecção completa, para desempate estável. */
  order: number;
}

interface Entry {
  contactSig: Map<string, string>;
  companySig: Map<string, string>;
  contactOrder: string[];
  companyOrder: string[];
  dealsSig: string;
  timelineSig: string;
  contactPairs: StoredPair<Contact>[];
  companyPairs: StoredPair<Company>[];
  plansSig: string;
  result: DuplicatesResult;
}

const sigCache = new WeakMap<object, string>();
function recordSig(r: object): string {
  let s = sigCache.get(r);
  if (s === undefined) {
    s = JSON.stringify(r);
    sigCache.set(r, s);
  }
  return s;
}

function snapshot<T extends { id: string }>(arr: T[]): { sig: Map<string, string>; order: string[] } {
  const sig = new Map<string, string>();
  const order = new Array<string>(arr.length);
  for (let i = 0; i < arr.length; i++) {
    order[i] = arr[i].id;
    sig.set(arr[i].id, recordSig(arr[i]));
  }
  return { sig, order };
}

function listSig<T extends object>(arr: T[]): string {
  // Assinatura da lista inteira (conteúdo e ordem), usada só para comparar igualdade.
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  let len = 0;
  for (const r of arr) {
    const s = recordSig(r);
    len += s.length;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
      h2 = Math.imul(h2 + c, 0x5bd1e995) >>> 0;
    }
    h1 = Math.imul(h1 ^ 0x7c, 0x01000193) >>> 0;
  }
  return arr.length + ':' + len + ':' + h1.toString(36) + ':' + h2.toString(36);
}

function sameOrder(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function changedIds(prevSig: Map<string, string>, cur: Map<string, string>): Set<string> {
  const out = new Set<string>();
  for (const [id, s] of cur) if (prevSig.get(id) !== s) out.add(id);
  return out;
}

/** Fração máxima de registros alterados para usar o recálculo incremental. */
const INCREMENTAL_MAX_FRACTION = 0.1;
const INCREMENTAL_MAX_RECORDS = 300;

function pairIds<T extends { id: string }>(p: DuplicateCandidatePair<T>): [string, string] {
  return [p.primary.id, p.duplicate.id];
}

function orderIndex<T extends { id: string }>(arr: T[]): Map<string, number> {
  const m = new Map<string, number>();
  for (let i = 0; i < arr.length; i++) m.set(arr[i].id, i);
  return m;
}

function withOrder<T extends { id: string }>(pairs: DuplicateCandidatePair<T>[], arr: T[]): StoredPair<T>[] {
  const idx = orderIndex(arr);
  const n = arr.length;
  return pairs.map((pair) => {
    const a = idx.get(pair.primary.id) ?? 0;
    const b = idx.get(pair.duplicate.id) ?? 0;
    return { pair, order: Math.min(a, b) * n + Math.max(a, b) };
  });
}

function sortPairs<T>(pairs: StoredPair<T>[]): DuplicateCandidatePair<T>[] {
  // Mesma ordenação da detecção completa: confiança decrescente, estável sobre a ordem (i < j).
  return pairs
    .slice()
    .sort((a, b) => b.pair.confidenceScore - a.pair.confidenceScore || a.order - b.order)
    .map((x) => x.pair);
}

export class DuplicatesStore {
  private entries = new Map<string, Entry>();
  readonly stats: DuplicatesStoreStats = {
    fullContactRuns: 0,
    fullCompanyRuns: 0,
    incrementalContactRuns: 0,
    incrementalCompanyRuns: 0,
    planRebuilds: 0,
    hits: 0,
  };

  constructor(private readonly maxEntries = 6) {}

  private fresh(e: Entry | undefined, input: DuplicatesInput): boolean {
    if (!e) return false;
    return (
      e.dealsSig === listSig(input.deals) &&
      e.timelineSig === listSig(input.timeline) &&
      sameOrder(e.contactOrder, input.contacts.map((c) => c.id)) &&
      sameOrder(e.companyOrder, input.companies.map((c) => c.id)) &&
      changedIds(e.contactSig, snapshot(input.contacts).sig).size === 0 &&
      changedIds(e.companySig, snapshot(input.companies).sig).size === 0
    );
  }

  /** Resultado guardado para este escopo, só se ainda vale para os dados atuais (não calcula). */
  peek(scopeKey: string, input: DuplicatesInput): DuplicatesResult | null {
    const e = this.entries.get(scopeKey);
    return this.fresh(e, input) ? e!.result : null;
  }

  /** Resultado guardado mesmo desatualizado (não usado para exibir números; só diagnóstico). */
  has(scopeKey: string): boolean {
    return this.entries.has(scopeKey);
  }

  get(scopeKey: string, input: DuplicatesInput): DuplicatesResult {
    const prev = this.entries.get(scopeKey);
    const { contacts, companies, deals, timeline } = input;
    const cSnap = snapshot(contacts);
    const kSnap = snapshot(companies);
    const dSig = listSig(deals);
    const tSig = listSig(timeline);

    const contactsSame =
      !!prev && sameOrder(prev.contactOrder, cSnap.order) && changedIds(prev.contactSig, cSnap.sig).size === 0;
    const companiesSame =
      !!prev && sameOrder(prev.companyOrder, kSnap.order) && changedIds(prev.companySig, kSnap.sig).size === 0;
    const plansSame = !!prev && contactsSame && prev.dealsSig === dSig && prev.timelineSig === tSig;

    if (prev && contactsSame && companiesSame && plansSame) {
      this.stats.hits++;
      return prev.result;
    }

    // ---- Contatos ----
    let contactPairs: StoredPair<Contact>[];
    if (prev && contactsSame) {
      contactPairs = prev.contactPairs;
    } else if (
      prev &&
      sameOrder(prev.contactOrder, cSnap.order) &&
      changedIds(prev.contactSig, cSnap.sig).size <= Math.min(INCREMENTAL_MAX_RECORDS, contacts.length * INCREMENTAL_MAX_FRACTION)
    ) {
      const changed = changedIds(prev.contactSig, cSnap.sig);
      const kept = prev.contactPairs.filter((sp) => {
        const [a, b] = pairIds(sp.pair);
        return !changed.has(a) && !changed.has(b);
      });
      const redone = withOrder(detectDuplicateContacts(contacts, deals, timeline, { touchIds: changed }), contacts);
      contactPairs = kept.concat(redone);
      this.stats.incrementalContactRuns++;
    } else {
      contactPairs = withOrder(detectDuplicateContacts(contacts, deals, timeline), contacts);
      this.stats.fullContactRuns++;
    }

    // ---- Empresas ----
    // Pares de empresas dependem também dos contatos? Não para decidir o par; só o plano de mescla
    // (contactsToMove) depende dos contatos.
    let companyPairs: StoredPair<Company>[];
    if (prev && companiesSame) {
      companyPairs = prev.companyPairs;
    } else if (
      prev &&
      sameOrder(prev.companyOrder, kSnap.order) &&
      changedIds(prev.companySig, kSnap.sig).size <= Math.min(INCREMENTAL_MAX_RECORDS, companies.length * INCREMENTAL_MAX_FRACTION)
    ) {
      const changed = changedIds(prev.companySig, kSnap.sig);
      const kept = prev.companyPairs.filter((sp) => {
        const [a, b] = pairIds(sp.pair);
        return !changed.has(a) && !changed.has(b);
      });
      const redone = withOrder(detectDuplicateCompanies(companies, contacts, deals, timeline, { touchIds: changed }), companies);
      companyPairs = kept.concat(redone);
      this.stats.incrementalCompanyRuns++;
    } else {
      companyPairs = withOrder(detectDuplicateCompanies(companies, contacts, deals, timeline), companies);
      this.stats.fullCompanyRuns++;
    }

    // Planos de mescla dependem dos próprios registros e das contagens de negócios/timeline/contatos.
    let contactOut: StoredPair<Contact>[];
    let companyOut: StoredPair<Company>[];
    if (plansSame && prev && contactPairs === prev.contactPairs && companyPairs === prev.companyPairs) {
      contactOut = contactPairs;
      companyOut = companyPairs;
    } else {
      const pc = buildMergePlanCounts(contacts, deals, timeline);
      contactOut = contactPairs.map((sp) => ({ order: sp.order, pair: rebuildContactPlan(sp.pair, deals, timeline, pc) }));
      companyOut = companyPairs.map((sp) => ({ order: sp.order, pair: rebuildCompanyPlan(sp.pair, contacts, deals, timeline, pc) }));
      this.stats.planRebuilds++;
    }

    const result: DuplicatesResult = {
      contactDuplicates: sortPairs(contactOut),
      companyDuplicates: sortPairs(companyOut),
    };
    // Guarda os pares com os planos já atualizados? Não: os pares guardados mantêm planos antigos e
    // são reconstruídos quando necessário. Para simplificar, guarda já com planos atuais e plansSig atual.
    const entry: Entry = {
      contactSig: cSnap.sig,
      companySig: kSnap.sig,
      contactOrder: cSnap.order,
      companyOrder: kSnap.order,
      dealsSig: dSig,
      timelineSig: tSig,
      contactPairs: contactOut,
      companyPairs: companyOut,
      plansSig: '',
      result,
    };
    this.entries.delete(scopeKey);
    this.entries.set(scopeKey, entry);
    while (this.entries.size > this.maxEntries) {
      const first = this.entries.keys().next().value;
      if (first === undefined) break;
      this.entries.delete(first);
    }
    return result;
  }
}

function rebuildContactPlan(
  pair: DuplicateCandidatePair<Contact>,
  deals: Deal[],
  timeline: TimelineEvent[],
  counts: ReturnType<typeof buildMergePlanCounts>
): DuplicateCandidatePair<Contact> {
  return {
    ...pair,
    suggestedMerge: buildContactMergePlan(pair.primary, pair.duplicate, pair.matchReasons, pair.confidenceScore, deals, timeline, counts),
  };
}

function rebuildCompanyPlan(
  pair: DuplicateCandidatePair<Company>,
  contacts: Contact[],
  deals: Deal[],
  timeline: TimelineEvent[],
  counts: ReturnType<typeof buildMergePlanCounts>
): DuplicateCandidatePair<Company> {
  return {
    ...pair,
    suggestedMerge: buildCompanyMergePlan(pair.primary, pair.duplicate, pair.matchReasons, pair.confidenceScore, contacts, deals, timeline, counts),
  };
}

export const sharedDuplicatesStore = new DuplicatesStore();


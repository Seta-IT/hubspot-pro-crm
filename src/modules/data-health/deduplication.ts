// ============================================================================
// Data Health & Hygiene - Exact & Fuzzy Deduplication + Smart Merge Engine
// ============================================================================

import { Company, Contact, Deal, SuggestedMergePlan, TimelineEvent } from '../../db/types';
import { normalizeAndValidatePhone, normalizeCorporateDomain, validateCnpj, validateEmail } from './validators';
import {
  mergeContactChannels,
  allContactEmails,
  allContactPhones,
  haveDifferentSurnames,
  phoneKey,
  DIFFERENT_SURNAME_WARNING,
  type ChannelPlacement,
} from './contact-merge-channels';
export { DIFFERENT_COMPANY_EMAILS_WARNING, DIFFERENT_SURNAME_WARNING } from './contact-merge-channels';

export function normalizeTextForComparison(text: string | null | undefined): string {
  if (!text) return '';
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeCompanyNameForComparison(name: string | null | undefined): string {
  const base = normalizeTextForComparison(name);
  if (!base) return '';
  const suffixes = new Set([
    'ltda',
    'sa',
    's a',
    'me',
    'epp',
    'eireli',
    'inc',
    'corp',
    'llc',
    'co',
    'holding',
    'participacoes',
    'brasil',
  ]);
  const tokens = base.split(' ').filter((token) => !suffixes.has(token));
  return tokens.join(' ').trim() || base;
}

export function levenshteinDistance(a: string, b: string): number {
  const s1 = a;
  const s2 = b;
  const m = s1.length;
  const n = s2.length;

  if (m === 0) return n;
  if (n === 0) return m;

  const dp: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = s1[i - 1] === s2[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

export function levenshteinSimilarity(a: string, b: string): number {
  const s1 = normalizeTextForComparison(a);
  const s2 = normalizeTextForComparison(b);
  if (!s1 && !s2) return 1;
  if (!s1 || !s2) return 0;
  const maxLen = Math.max(s1.length, s2.length);
  if (maxLen === 0) return 1;
  return 1 - levenshteinDistance(s1, s2) / maxLen;
}

export function jaroSimilarity(s1: string, s2: string): number {
  if (s1 === s2) return 1;
  const len1 = s1.length;
  const len2 = s2.length;
  if (len1 === 0 || len2 === 0) return 0;

  const matchDistance = Math.max(0, Math.floor(Math.max(len1, len2) / 2) - 1);
  const s1Matches = new Array<boolean>(len1).fill(false);
  const s2Matches = new Array<boolean>(len2).fill(false);

  let matches = 0;
  for (let i = 0; i < len1; i++) {
    const start = Math.max(0, i - matchDistance);
    const end = Math.min(i + matchDistance + 1, len2);
    for (let j = start; j < end; j++) {
      if (s2Matches[j]) continue;
      if (s1[i] !== s2[j]) continue;
      s1Matches[i] = true;
      s2Matches[j] = true;
      matches++;
      break;
    }
  }

  if (matches === 0) return 0;

  let t = 0;
  let k = 0;
  for (let i = 0; i < len1; i++) {
    if (!s1Matches[i]) continue;
    while (!s2Matches[k]) k++;
    if (s1[i] !== s2[k]) t++;
    k++;
  }

  const transpositions = t / 2;
  return (matches / len1 + matches / len2 + (matches - transpositions) / matches) / 3;
}

export function jaroWinklerSimilarity(a: string, b: string): number {
  const s1 = normalizeTextForComparison(a);
  const s2 = normalizeTextForComparison(b);
  if (!s1 || !s2) return 0;
  const jaro = jaroSimilarity(s1, s2);
  let prefix = 0;
  const maxPrefix = Math.min(4, s1.length, s2.length);
  for (let i = 0; i < maxPrefix; i++) {
    if (s1[i] === s2[i]) prefix++;
    else break;
  }
  return jaro + prefix * 0.1 * (1 - jaro);
}

export interface DuplicateCandidatePair<T> {
  entityType: 'CONTACT' | 'COMPANY';
  primary: T;
  duplicate: T;
  confidenceScore: number;
  matchReasons: string[];
  suggestedMerge: SuggestedMergePlan;
  /**
   * REGRA FISCAL (empresas): o par só é mesclável quando AMBAS têm CNPJ e os dígitos são idênticos.
   * Quando true, o par é um aviso: nunca entra em merge automático/Auto-Clean. Sem CNPJ
   * (MISSING_CNPJ_MERGE_BLOCKED) o merge MANUAL é possível com confirmação explícita;
   * CNPJs diferentes (CONFLICTING_CNPJ_MERGE_BLOCKED) nunca são mesclados.
   */
  mergeBlocked?: boolean;
  mergeBlockedCode?: CompanyMergeBlockCode;
  mergeBlockedReason?: string;
  /** Contatos com sobrenomes diferentes: "Sobrenome diferente — podem ser pessoas diferentes". */
  differentSurnameWarning?: string;
}

export function choosePrimaryRecord<T extends { completenessScore: number; updatedAt: string; createdAt: string }>(
  a: T,
  b: T
): { primary: T; duplicate: T } {
  if (a.completenessScore !== b.completenessScore) {
    return a.completenessScore > b.completenessScore
      ? { primary: a, duplicate: b }
      : { primary: b, duplicate: a };
  }
  const aUpdated = new Date(a.updatedAt).getTime();
  const bUpdated = new Date(b.updatedAt).getTime();
  return aUpdated >= bUpdated ? { primary: a, duplicate: b } : { primary: b, duplicate: a };
}

export function buildContactMergePlan(
  primary: Contact,
  duplicate: Contact,
  matchReasons: string[],
  confidenceScore: number,
  deals: Deal[] = [],
  timelineEvents: TimelineEvent[] = [],
  counts?: MergePlanCounts
): SuggestedMergePlan {
  const fieldResolution: SuggestedMergePlan['fieldResolution'] = {};
  const mergedFields: Record<string, unknown> = {};

  const scalarFields: Array<keyof Contact> = [
    'email',
    'firstName',
    'lastName',
    'phone',
    'jobTitle',
    'seniority',
    'department',
    'companyId',
    'ownerId',
    'ownerName',
    'buyingRole',
    'isUnworked',
    'lifecycleStage',
    'leadStatus',
  ];

  const lifecycleOrder: Record<string, number> = {
    SUBSCRIBER: 1,
    LEAD: 2,
    MQL: 3,
    SQL: 4,
    OPPORTUNITY: 5,
    CUSTOMER: 6,
    EVANGELIST: 7,
    OTHER: 0,
  };

  for (const field of scalarFields) {
    const pVal = primary[field];
    const dVal = duplicate[field];

    if (field === 'lifecycleStage') {
      const pRank = lifecycleOrder[String(pVal)] ?? 0;
      const dRank = lifecycleOrder[String(dVal)] ?? 0;
      const usePrimary = pRank >= dRank;
      const chosenValue = usePrimary ? pVal : dVal;
      mergedFields[field] = chosenValue;
      fieldResolution[field] = {
        chosenValue,
        source: usePrimary ? 'PRIMARY' : 'DUPLICATE',
        primaryValue: pVal,
        duplicateValue: dVal,
      };
      continue;
    }

    if (field === 'phone') {
      const pPhone = normalizeAndValidatePhone(String(pVal || ''));
      const dPhone = normalizeAndValidatePhone(String(dVal || ''));
      if (pPhone.isValid) {
        mergedFields[field] = pPhone.formatted || pVal;
        fieldResolution[field] = {
          chosenValue: mergedFields[field],
          source: 'PRIMARY',
          primaryValue: pVal,
          duplicateValue: dVal,
        };
      } else if (dPhone.isValid) {
        mergedFields[field] = dPhone.formatted || dVal;
        fieldResolution[field] = {
          chosenValue: mergedFields[field],
          source: 'DUPLICATE',
          primaryValue: pVal,
          duplicateValue: dVal,
        };
      } else {
        const chosen = pVal || dVal || null;
        mergedFields[field] = chosen;
        fieldResolution[field] = {
          chosenValue: chosen,
          source: pVal ? 'PRIMARY' : 'DUPLICATE',
          primaryValue: pVal,
          duplicateValue: dVal,
        };
      }
      continue;
    }

    // Prefer non-empty and longer/more complete value
    const pHas = pVal !== null && pVal !== undefined && String(pVal).trim() !== '';
    const dHas = dVal !== null && dVal !== undefined && String(dVal).trim() !== '';

    let source: 'PRIMARY' | 'DUPLICATE' = 'PRIMARY';
    let chosenValue: unknown = pVal;

    if (!pHas && dHas) {
      source = 'DUPLICATE';
      chosenValue = dVal;
    } else if (pHas && dHas && (field === 'firstName' || field === 'lastName' || field === 'jobTitle')) {
      if (String(dVal).trim().length > String(pVal).trim().length + 2) {
        source = 'DUPLICATE';
        chosenValue = dVal;
      }
    }

    mergedFields[field] = chosenValue;
    fieldResolution[field] = {
      chosenValue,
      source,
      primaryValue: pVal,
      duplicateValue: dVal,
    };
  }

  // Combine customProperties without losing keys
  const combinedCustom: Record<string, unknown> = {
    ...(duplicate.customProperties || {}),
    ...(primary.customProperties || {}),
  };

  // E-mails e telefones sem perda (15/12/2026): secundários vão para email2/additionalEmails e
  // phone2/mobile/additionalPhones; caixa genérica nunca vira principal havendo pessoal.
  const channels = mergeContactChannels(primary, duplicate, combinedCustom, mergedFields.phone as string | null);
  mergedFields.email = channels.email || mergedFields.email;
  if (channels.phone) mergedFields.phone = channels.phone;
  mergedFields.customProperties = channels.customProperties;
  const emailRes = fieldResolution.email;
  if (emailRes) {
    emailRes.chosenValue = mergedFields.email;
    emailRes.source =
      String(mergedFields.email || '').toLowerCase() === String(primary.email || '').trim().toLowerCase()
        ? 'PRIMARY'
        : String(mergedFields.email || '').toLowerCase() === String(duplicate.email || '').trim().toLowerCase()
          ? 'DUPLICATE'
          : 'COMBINED';
  }
  // Domínios corporativos diferentes: não herda a empresa do duplicado.
  if (channels.keepPrimaryCompanyOnly) {
    mergedFields.companyId = primary.companyId ?? null;
    if (fieldResolution.companyId) {
      fieldResolution.companyId.chosenValue = mergedFields.companyId;
      fieldResolution.companyId.source = 'PRIMARY';
    }
  }
  fieldResolution.customProperties = {
    chosenValue: combinedCustom,
    source: 'COMBINED',
    primaryValue: primary.customProperties,
    duplicateValue: duplicate.customProperties,
  };

  // Preserve highest leadScore
  mergedFields.leadScore = Math.max(primary.leadScore || 0, duplicate.leadScore || 0);

  const timelineEventsToMove = counts
    ? counts.timelineByContact.get(duplicate.id) || 0
    : timelineEvents.filter((e) => e.contactId === duplicate.id).length;
  const dealsToMove = counts
    ? counts.dealsByContact.get(duplicate.id) || 0
    : deals.filter((d) => d.contactId === duplicate.id).length;

  return {
    entityType: 'CONTACT',
    primaryId: primary.id,
    duplicateId: duplicate.id,
    matchReasons,
    confidenceScore,
    mergedFields,
    fieldResolution,
    timelineEventsToMove,
    dealsToMove,
    emailPlacements: channels.emailPlacements,
    phonePlacements: channels.phonePlacements,
    warnings: channels.warnings,
    differentCompanyEmailDomains: channels.differentCompanyEmailDomains,
  };
}

export function buildCompanyMergePlan(
  primary: Company,
  duplicate: Company,
  matchReasons: string[],
  confidenceScore: number,
  contacts: Contact[] = [],
  deals: Deal[] = [],
  timelineEvents: TimelineEvent[] = [],
  counts?: MergePlanCounts
): SuggestedMergePlan {
  const fieldResolution: SuggestedMergePlan['fieldResolution'] = {};
  const mergedFields: Record<string, unknown> = {};

  const scalarFields: Array<keyof Company> = [
    'name',
    'domain',
    'cnpj',
    'industry',
    'size',
    'annualRevenue',
    'city',
    'state',
    'country',
    'ownerName',
    'isTargetAccount',
    'icpTier',
  ];

  for (const field of scalarFields) {
    const pVal = primary[field];
    const dVal = duplicate[field];
    const pHas = pVal !== null && pVal !== undefined && String(pVal).trim() !== '';
    const dHas = dVal !== null && dVal !== undefined && String(dVal).trim() !== '';

    const usePrimary = pHas || !dHas;
    const chosenValue = usePrimary ? pVal : dVal;
    mergedFields[field] = chosenValue;
    fieldResolution[field] = {
      chosenValue,
      source: usePrimary ? 'PRIMARY' : 'DUPLICATE',
      primaryValue: pVal,
      duplicateValue: dVal,
    };
  }

  const combinedCustom = {
    ...(duplicate.customProperties || {}),
    ...(primary.customProperties || {}),
  };
  mergedFields.customProperties = combinedCustom;
  fieldResolution.customProperties = {
    chosenValue: combinedCustom,
    source: 'COMBINED',
    primaryValue: primary.customProperties,
    duplicateValue: duplicate.customProperties,
  };

  const timelineEventsToMove = counts
    ? counts.timelineByCompany.get(duplicate.id) || 0
    : timelineEvents.filter((e) => e.companyId === duplicate.id).length;
  const dealsToMove = counts
    ? counts.dealsByCompany.get(duplicate.id) || 0
    : deals.filter((d) => d.companyId === duplicate.id).length;
  const contactsToMove = counts
    ? counts.contactsByCompany.get(duplicate.id) || 0
    : contacts.filter((c) => c.companyId === duplicate.id).length;

  return {
    entityType: 'COMPANY',
    primaryId: primary.id,
    duplicateId: duplicate.id,
    matchReasons,
    confidenceScore,
    mergedFields,
    fieldResolution,
    timelineEventsToMove,
    dealsToMove,
    contactsToMove,
  };
}


// ============================================================================
// Busca de duplicados indexada (CCE-2, 14/12/2026)
// Antes: todo par (i, j) era comparado — O(n^2) com validação de e-mail/telefone e
// Jaro-Winkler/Levenshtein por par (8,1 mil contatos => ~4,8 min e 9,6 mil pares = 38 MB).
// Agora: índices por chave (e-mail normalizado, telefone E.164, empresa, domínio corporativo,
// prefixo do e-mail; CNPJ só dígitos, domínio, tokens do nome) geram só os pares candidatos.
// As regras de cada par são as mesmas de antes, aplicadas na mesma ordem (i < j), então o
// resultado é idêntico ao da varredura completa.
// ============================================================================

export interface MergePlanCounts {
  timelineByContact: Map<string, number>;
  dealsByContact: Map<string, number>;
  timelineByCompany: Map<string, number>;
  dealsByCompany: Map<string, number>;
  contactsByCompany: Map<string, number>;
}

function countBy<T>(items: T[], key: (item: T) => string | null | undefined): Map<string, number> {
  const m = new Map<string, number>();
  for (const it of items) {
    const k = key(it);
    if (k) m.set(k, (m.get(k) || 0) + 1);
  }
  return m;
}

export function buildMergePlanCounts(
  contacts: Contact[],
  deals: Deal[],
  timelineEvents: TimelineEvent[]
): MergePlanCounts {
  return {
    timelineByContact: countBy(timelineEvents, (e) => e.contactId),
    dealsByContact: countBy(deals, (d) => d.contactId),
    timelineByCompany: countBy(timelineEvents, (e) => e.companyId),
    dealsByCompany: countBy(deals, (d) => d.companyId),
    contactsByCompany: countBy(contacts, (c) => c.companyId),
  };
}

/**
 * Item 3 da auditoria (15/12): tamanho máximo de um grupo de contatos para gerar pares.
 * Um e-mail ou telefone repetido em mais de 100 contatos é endereço genérico ou central
 * telefônica (não é duplicidade); empresa, domínio ou prefixo com mais de 1.000 contatos geraria
 * mais de meio milhão de comparações. O par continua avaliado por qualquer outro grupo em comum.
 */
export const CONTACT_EXACT_GROUP_MAX = 100;
export const CONTACT_GROUP_MAX = 1000;
export function contactGroupMaxSize(key: string): number {
  return key.startsWith('e:') || key.startsWith('p:') ? CONTACT_EXACT_GROUP_MAX : CONTACT_GROUP_MAX;
}

class PairBuckets {
  private buckets = new Map<string, number[]>();
  add(key: string | null | undefined, idx: number): void {
    if (!key) return;
    const b = this.buckets.get(key);
    if (b) b.push(idx);
    else this.buckets.set(key, [idx]);
  }
  /** Chaves de par i*n+j (i<j), sem repetição entre baldes. Baldes enormes (chave pouco seletiva) são ignorados quando skipLargerThan é dado. */
  pairs(n: number, skipLargerThan = Infinity): Set<number> {
    const out = new Set<number>();
    for (const b of this.buckets.values()) {
      if (b.length < 2 || b.length > skipLargerThan) continue;
      for (let x = 0; x < b.length; x++) {
        for (let y = x + 1; y < b.length; y++) {
          const i = Math.min(b[x], b[y]);
          const j = Math.max(b[x], b[y]);
          out.add(i * n + j);
        }
      }
    }
    return out;
  }
  /**
   * Pares (i<j) que dividem ao menos um grupo, cada um uma vez só (no grupo de menor chave em
   * comum), sem guardar todos os pares em memória. Ordem não definida.
   */
  *uniquePairs(maxSize: (key: string) => number = () => Infinity): Generator<[number, number]> {
    const keysOf = new Map<number, string[]>();
    for (const [key, b] of this.buckets) {
      if (b.length > maxSize(key)) continue;
      for (const idx of b) {
        const ks = keysOf.get(idx);
        if (ks) ks.push(key);
        else keysOf.set(idx, [key]);
      }
    }
    for (const [key, b] of this.buckets) {
      if (b.length < 2 || b.length > maxSize(key)) continue;
      for (let x = 0; x < b.length; x++) {
        const kx = keysOf.get(b[x])!;
        for (let y = x + 1; y < b.length; y++) {
          if (b[x] === b[y]) continue;
          const ky = keysOf.get(b[y])!;
          let first = key;
          for (const k of kx) if (k < first && ky.includes(k)) first = k;
          if (first !== key) continue;
          yield b[x] < b[y] ? [b[x], b[y]] : [b[y], b[x]];
        }
      }
    }
  }
  groups(): number[][] {
    return [...this.buckets.values()];
  }
}

function sortedPairKeys(keys: Iterable<number>, n: number): Array<[number, number]> {
  const arr = [...keys].sort((a, b) => a - b);
  return arr.map((k) => [Math.floor(k / n), k % n] as [number, number]);
}

/** Pontos descontados quando os sobrenomes são diferentes e não há e-mail em comum. */
export const DIFFERENT_SURNAME_PENALTY = 40;

export function detectDuplicateContacts(
  contacts: Contact[],
  deals: Deal[] = [],
  timelineEvents: TimelineEvent[] = []
): DuplicateCandidatePair<Contact>[] {
  const results: DuplicateCandidatePair<Contact>[] = [];
  const n = contacts.length;
  if (n < 2) return results;
  const counts = buildMergePlanCounts(contacts, deals, timelineEvents);

  // Pré-cálculo por contato (antes era refeito em cada par).
  // 15/12/2026: considera TODOS os e-mails (email, email2, additionalEmails, legados) e TODOS os
  // telefones (phone, phone2, mobile/celular, additionalPhones) de cada contato.
  const emailLists = contacts.map((c) => allContactEmails(c).map((e) => validateEmail(e)).filter((e) => e.normalizedEmail));
  const emails = contacts.map((c, i) => emailLists[i][0] || validateEmail(c.email));
  const phones = contacts.map((c) => normalizeAndValidatePhone(c.phone));
  const phoneKeys = contacts.map((c) => {
    return [...new Set(allContactPhones(c).map((p) => phoneKey(p)).filter(Boolean))];
  });
  const fullNames = contacts.map((c) => `${c.firstName || ''} ${c.lastName || ''}`.trim());
  const prefixOf = (e: string) => e.split('@')[0].replace(/[._-]/g, '');
  const localPrefixes = emailLists.map((list) => [...new Set(list.map((e) => prefixOf(e.normalizedEmail)).filter(Boolean))]);
  const corpDomains = emailLists.map((list) => [...new Set(list.filter((e) => e.isCorporate && e.domain).map((e) => e.domain as string))]);

  // Índices: um par só pode casar se compartilha e-mail, telefone, empresa, domínio
  // corporativo ou prefixo de e-mail (únicas condições das regras 1–3).
  const buckets = new PairBuckets();
  for (let i = 0; i < n; i++) {
    for (const e of emailLists[i]) buckets.add(`e:${e.normalizedEmail}`, i);
    for (const k of phoneKeys[i]) buckets.add(`p:${k}`, i);
    if (contacts[i].companyId) buckets.add(`c:${contacts[i].companyId}`, i);
    for (const d of corpDomains[i]) buckets.add(`d:${d}`, i);
    for (const l of localPrefixes[i]) buckets.add(`l:${l}`, i);
  }

  // Telefone geral: o mesmo número em 3 ou mais contatos que dividem empresa ou domínio corporativo.
  const phoneOwners = new Map<string, number[]>();
  for (let i = 0; i < n; i++) for (const k of phoneKeys[i]) {
    const arr = phoneOwners.get(k);
    if (arr) arr.push(i);
    else phoneOwners.set(k, [i]);
  }
  const sharesOrg = (a: number, b: number) =>
    Boolean(contacts[a].companyId && contacts[a].companyId === contacts[b].companyId) ||
    corpDomains[a].some((d) => corpDomains[b].includes(d));
  const generalMemo = new Map<string, boolean>();
  const isGeneralPhone = (k: string, i: number, j: number): boolean => {
    const owners = phoneOwners.get(k) || [];
    if (owners.length < 3) return false;
    const memoKey = `${k}|${i}|${j}`;
    const hit = generalMemo.get(memoKey);
    if (hit !== undefined) return hit;
    const related = owners.filter((o) => o === i || o === j || sharesOrg(o, i) || sharesOrg(o, j));
    const res = related.length >= 3;
    generalMemo.set(memoKey, res);
    return res;
  };

  // Auditoria 15/12 (item 3): os pares não vão mais todos para um Set (com ~5,8 mil contatos no
  // mesmo grupo, como a central telefônica de uma empresa, o Set estourava "Set maximum size
  // exceeded" e derrubava o bootstrap). Cada par é visto uma vez só, no menor grupo em comum, e
  // os resultados são ordenados pela mesma chave de par de antes: saída idêntica.
  const resultKeys: number[] = [];
  for (const [i, j] of buckets.uniquePairs(contactGroupMaxSize)) {
    const c1 = contacts[i];
    const c2 = contacts[j];

    const matchReasons: string[] = [];
    let maxConfidence = 0;

    // 1. Exact Email Match (qualquer e-mail de um lado igual a qualquer e-mail do outro)
    const e1 = emails[i];
    const e2 = emails[j];
    const set2 = new Set(emailLists[j].map((e) => e.normalizedEmail));
    const sharedEmail = emailLists[i].map((e) => e.normalizedEmail).find((e) => set2.has(e));
    const emailIdentical = Boolean(sharedEmail);
    if (sharedEmail) {
      matchReasons.push(`E-mail idêntico (${sharedEmail})`);
      maxConfidence = Math.max(maxConfidence, 99);
    }

    // 2. Exact Phone Match (qualquer telefone). Telefone geral da empresa não conta como sinal forte.
    const keys2 = new Set(phoneKeys[j]);
    const sharedPhones = phoneKeys[i].filter((k) => keys2.has(k));
    let generalPhoneHit: string | null = null;
    for (const k of sharedPhones) {
      if (isGeneralPhone(k, i, j)) {
        generalPhoneHit = generalPhoneHit || k;
        continue;
      }
      matchReasons.push(`Telefone E.164 idêntico (${k})`);
      maxConfidence = Math.max(maxConfidence, 94);
      break;
    }

    // 3. Fuzzy Full Name + Same Company or Same Corporate Domain
    const sameCompany = Boolean(c1.companyId && c2.companyId && c1.companyId === c2.companyId);
    const sharedDomain = corpDomains[i].find((d) => corpDomains[j].includes(d));
    const sameCorpDomain = Boolean(sharedDomain);
    const sameEmailLocalPrefix = localPrefixes[i].some((l) => localPrefixes[j].includes(l));
    // Sem nenhuma dessas condições o par não entra pela regra 3 (evita similaridade cara).
    if (sameCompany || sameCorpDomain || sameEmailLocalPrefix) {
      const jwName = jaroWinklerSimilarity(fullNames[i], fullNames[j]);
      const levName = levenshteinSimilarity(fullNames[i], fullNames[j]);
      const bestNameSim = Math.max(jwName, levName);

      if (bestNameSim >= 0.84 && (sameCompany || sameCorpDomain)) {
        const fuzzyScore = Math.min(93, Math.round(bestNameSim * 95));
        matchReasons.push(
          `Nome similar (${Math.round(bestNameSim * 100)}% Jaro-Winkler) + ${
            sameCompany ? 'mesma empresa vinculada' : `mesmo domínio corporativo (@${sharedDomain || e1.domain})`
          }`
        );
        maxConfidence = Math.max(maxConfidence, fuzzyScore);
      } else if (bestNameSim >= 0.9 && sameEmailLocalPrefix) {
        const fuzzyScore = Math.min(89, Math.round(bestNameSim * 92));
        matchReasons.push(
          `Nome muito similar (${Math.round(bestNameSim * 100)}%) + mesmo prefixo de e-mail`
        );
        maxConfidence = Math.max(maxConfidence, fuzzyScore);
      }
    }

    if (matchReasons.length > 0 && maxConfidence >= 75) {
      if (matchReasons.length >= 2) {
        maxConfidence = Math.min(100, maxConfidence + 3);
      }
      // Sobrenomes diferentes (sem acento) e nenhum e-mail em comum: a nota cai bastante.
      // Sem sobrenome em um dos lados (ex.: "Claudia") não conta como sobrenome diferente.
      const surnameDiff = !emailIdentical && haveDifferentSurnames(c1, c2);
      if (generalPhoneHit) {
        matchReasons.push(`Telefone geral da empresa (${generalPhoneHit}), repetido em vários contatos: não conta como sinal forte`);
      }
      if (surnameDiff) {
        maxConfidence = Math.max(0, maxConfidence - DIFFERENT_SURNAME_PENALTY);
        matchReasons.push(DIFFERENT_SURNAME_WARNING);
      }
      const { primary, duplicate } = choosePrimaryRecord(c1, c2);
      const suggestedMerge = buildContactMergePlan(
        primary,
        duplicate,
        matchReasons,
        maxConfidence,
        deals,
        timelineEvents,
        counts
      );

      resultKeys.push(i * n + j);
      results.push({
        entityType: 'CONTACT',
        primary,
        duplicate,
        confidenceScore: maxConfidence,
        matchReasons,
        suggestedMerge,
        ...(surnameDiff ? { differentSurnameWarning: DIFFERENT_SURNAME_WARNING } : {}),
      });
    }
  }

  const order = results.map((_, x) => x).sort((a, b) => resultKeys[a] - resultKeys[b]);
  return order.map((x) => results[x]).sort((a, b) => b.confidenceScore - a.confidenceScore);
}

export function normalizeCnpjDigits(cnpj: string | null | undefined): string {
  return String(cnpj || '').replace(/\D+/g, '');
}

export function haveConflictingCnpjs(
  cnpjA: string | null | undefined,
  cnpjB: string | null | undefined
): boolean {
  const digitsA = normalizeCnpjDigits(cnpjA);
  const digitsB = normalizeCnpjDigits(cnpjB);
  return Boolean(digitsA.length > 0 && digitsB.length > 0 && digitsA !== digitsB);
}

export type CompanyMergeBlockCode = 'MISSING_CNPJ_MERGE_BLOCKED' | 'CONFLICTING_CNPJ_MERGE_BLOCKED';

export interface CompanyMergeBlock {
  code: CompanyMergeBlockCode;
  reason: string;
}

/**
 * REGRA FISCAL: duas empresas só podem ser mescladas quando AMBAS têm CNPJ cadastrado e o CNPJ
 * (só dígitos) é idêntico. CNPJs diferentes ou CNPJ ausente em qualquer lado => registros separados.
 * Retorna null quando o merge é permitido.
 */
export function getCompanyMergeBlock(
  cnpjA: string | null | undefined,
  cnpjB: string | null | undefined
): CompanyMergeBlock | null {
  const digitsA = normalizeCnpjDigits(cnpjA);
  const digitsB = normalizeCnpjDigits(cnpjB);
  if (!digitsA || !digitsB) {
    return {
      code: 'MISSING_CNPJ_MERGE_BLOCKED',
      reason:
        'Bloqueio Fiscal: mesclagem de empresas exige CNPJ cadastrado e idêntico nas duas. Falta CNPJ em ' +
        (!digitsA && !digitsB ? 'ambas as empresas' : 'uma das empresas') +
        '; nunca há unificação automática (Auto-Clean). A mesclagem manual só é feita com confirmação explícita do usuário.',
    };
  }
  if (digitsA !== digitsB) {
    return {
      code: 'CONFLICTING_CNPJ_MERGE_BLOCKED',
      reason: `Bloqueio Fiscal: CNPJs diferentes (${cnpjA} vs ${cnpjB}); cada CNPJ tem personalidade jurídica e faturamento próprios, os registros ficam separados.`,
    };
  }
  return null;
}

export function canMergeCompaniesByCnpj(
  cnpjA: string | null | undefined,
  cnpjB: string | null | undefined
): boolean {
  return getCompanyMergeBlock(cnpjA, cnpjB) === null;
}

export interface ProtectedBranchPair {
  companyA: Company;
  companyB: Company;
  sharedDomainOrGroup: string;
  reason: string;
}

/**
 * Pares matriz/filial (CNPJs distintos) informativos. Mesmo resultado e mesma ordem da versão
 * original (detectProtectedBranchCompaniesNaive), mas sem renormalizar cada nome 2,8 milhões de
 * vezes: normaliza uma vez por empresa, testa CNPJ/domínio/raiz antes do nome, usa Jaro-Winkler
 * sobre o texto já normalizado e só calcula Levenshtein quando a diferença de tamanho ainda permite
 * similaridade >= 0,85 (com uma linha só de memória e corte antecipado).
 * Data Health 15/12/2026: com 1.674 empresas a versão original levava ~36 s e travava a tela.
 */
export function detectProtectedBranchCompanies(companies: Company[]): ProtectedBranchPair[] {
  const n = companies.length;
  const digits: string[] = new Array(n);
  const doms: Array<string | null> = new Array(n);
  const names: string[] = new Array(n);
  const roots: string[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const c = companies[i];
    digits[i] = normalizeCnpjDigits(c.cnpj);
    const d = normalizeCorporateDomain(c.domain);
    doms[i] = d.isValid && d.domain ? d.domain : null;
    // jaroWinklerSimilarity/levenshteinSimilarity normalizam de novo a entrada: aplicar aqui dá o mesmo texto.
    names[i] = normalizeTextForComparison(normalizeCompanyNameForComparison(c.name));
    const r = digits[i].slice(0, 8);
    roots[i] = r.length === 8 ? r : '';
  }
  const prev: number[] = [];
  const cur: number[] = [];
  const levWithin = (a: string, b: string, maxDist: number): boolean => {
    const m = a.length;
    const k = b.length;
    for (let j = 0; j <= k; j++) prev[j] = j;
    for (let i = 1; i <= m; i++) {
      cur[0] = i;
      let rowMin = i;
      const ca = a.charCodeAt(i - 1);
      for (let j = 1; j <= k; j++) {
        const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
        const v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
        cur[j] = v;
        if (v < rowMin) rowMin = v;
      }
      if (rowMin > maxDist) return false;
      for (let j = 0; j <= k; j++) prev[j] = cur[j];
    }
    return 1 - prev[k] / Math.max(m, k) >= 0.85;
  };
  // Histograma de caracteres (a-z, 0-9, espaço): limite superior barato para Jaro e Levenshtein.
  const SLOTS = 37;
  const hist = new Int16Array(n * SLOTS);
  for (let i = 0; i < n; i++) {
    const t = names[i];
    for (let x = 0; x < t.length; x++) {
      const ch = t.charCodeAt(x);
      const slot = ch >= 97 && ch <= 122 ? ch - 97 : ch >= 48 && ch <= 57 ? 26 + ch - 48 : 36;
      hist[i * SLOTS + slot]++;
    }
  }
  let m1 = new Uint8Array(64);
  let m2 = new Uint8Array(64);
  const jaroFast = (a: string, b: string): number => {
    // Mesmo cálculo de jaroSimilarity, com buffers reaproveitados.
    if (a === b) return 1;
    const len1 = a.length;
    const len2 = b.length;
    if (len1 === 0 || len2 === 0) return 0;
    if (m1.length < len1) m1 = new Uint8Array(len1 * 2);
    if (m2.length < len2) m2 = new Uint8Array(len2 * 2);
    m1.fill(0, 0, len1);
    m2.fill(0, 0, len2);
    const matchDistance = Math.max(0, Math.floor(Math.max(len1, len2) / 2) - 1);
    let matches = 0;
    for (let i = 0; i < len1; i++) {
      const start = Math.max(0, i - matchDistance);
      const end = Math.min(i + matchDistance + 1, len2);
      const ca = a.charCodeAt(i);
      for (let j = start; j < end; j++) {
        if (m2[j]) continue;
        if (ca !== b.charCodeAt(j)) continue;
        m1[i] = 1;
        m2[j] = 1;
        matches++;
        break;
      }
    }
    if (matches === 0) return 0;
    let t = 0;
    let k = 0;
    for (let i = 0; i < len1; i++) {
      if (!m1[i]) continue;
      while (!m2[k]) k++;
      if (a.charCodeAt(i) !== b.charCodeAt(k)) t++;
      k++;
    }
    const transpositions = t / 2;
    return (matches / len1 + matches / len2 + (matches - transpositions) / matches) / 3;
  };
  const similar = (i: number, j: number): boolean => {
    const a = names[i];
    const b = names[j];
    // levenshteinSimilarity: dois vazios = 1; um vazio = 0 (e Jaro-Winkler = 0).
    if (!a && !b) return true;
    if (!a || !b) return false;
    if (a === b) return true;
    const la = a.length;
    const lb = b.length;
    const maxLen = Math.max(la, lb);
    let inter = 0;
    const oi = i * SLOTS;
    const oj = j * SLOTS;
    for (let x = 0; x < SLOTS; x++) inter += Math.min(hist[oi + x], hist[oj + x]);
    // Jaro: matches <= inter e transposições >= 0; Winkler soma no máximo 0,4 * (1 - jaro).
    // Margem de 1e-9 para nunca descartar por arredondamento um par que a versão original aceitaria.
    const jaroUb = inter === 0 ? 0 : (inter / la + inter / lb + 1) / 3;
    const jwUb = jaroUb + 0.4 * (1 - jaroUb);
    // Levenshtein: distância >= maxLen - inter.
    const levUb = 1 - (maxLen - inter) / maxLen;
    if (jwUb < 0.85 - 1e-9 && levUb < 0.85 - 1e-9) return false;
    if (jwUb >= 0.85 - 1e-9) {
      const jaro = jaroFast(a, b);
      let prefix = 0;
      const maxPrefix = Math.min(4, la, lb);
      for (let x = 0; x < maxPrefix; x++) {
        if (a[x] === b[x]) prefix++;
        else break;
      }
      if (jaro + prefix * 0.1 * (1 - jaro) >= 0.85) return true;
    }
    if (levUb < 0.85 - 1e-9) return false;
    if (1 - Math.abs(la - lb) / maxLen < 0.85 - 1e-9) return false;
    return levWithin(a, b, Math.floor(0.15 * maxLen + 1e-9) + 1);
  };
  const pairs: ProtectedBranchPair[] = [];
  for (let i = 0; i < n; i++) {
    const d1 = digits[i];
    if (!d1) continue;
    for (let j = i + 1; j < n; j++) {
      const d2 = digits[j];
      if (!d2 || d1 === d2) continue;
      const sameDom = Boolean(doms[i] && doms[i] === doms[j]);
      const sameRoot = roots[i] !== '' && roots[i] === roots[j];
      if (sameDom || sameRoot || similar(i, j)) {
        const c1 = companies[i];
        const c2 = companies[j];
        pairs.push({
          companyA: c1,
          companyB: c2,
          sharedDomainOrGroup: sameDom
            ? `Mesmo grupo econômico (@${doms[i]})`
            : sameRoot
              ? `Mesmo grupo econômico (matriz/filial — raiz CNPJ ${roots[i]})`
              : 'Mesmo grupo econômico',
          reason: `Bloqueio Fiscal: CNPJs distintos (${c1.cnpj} vs ${c2.cnpj}) não podem ser unificados.`,
        });
      }
    }
  }
  return pairs;
}

/** Implementação original O(n²) com renormalização por par. Mantida só como referência dos testes. */
export function detectProtectedBranchCompaniesNaive(companies: Company[]): ProtectedBranchPair[] {
  const pairs: ProtectedBranchPair[] = [];
  for (let i = 0; i < companies.length; i++) {
    for (let j = i + 1; j < companies.length; j++) {
      const c1 = companies[i];
      const c2 = companies[j];
      if (!haveConflictingCnpjs(c1.cnpj, c2.cnpj)) continue;
      const dom1 = normalizeCorporateDomain(c1.domain);
      const dom2 = normalizeCorporateDomain(c2.domain);
      const sameDom = Boolean(dom1.isValid && dom2.isValid && dom1.domain && dom1.domain === dom2.domain);
      const n1 = normalizeCompanyNameForComparison(c1.name);
      const n2 = normalizeCompanyNameForComparison(c2.name);
      const sim = Math.max(jaroWinklerSimilarity(n1, n2), levenshteinSimilarity(n1, n2));
      // Matriz/filial: mesma raiz de CNPJ (8 primeiros dígitos) — apenas informativo, nunca mesclável
      const root1 = normalizeCnpjDigits(c1.cnpj).slice(0, 8);
      const root2 = normalizeCnpjDigits(c2.cnpj).slice(0, 8);
      const sameRoot = root1.length === 8 && root1 === root2;
      if (sameDom || sim >= 0.85 || sameRoot) {
        pairs.push({
          companyA: c1,
          companyB: c2,
          sharedDomainOrGroup: sameDom
            ? `Mesmo grupo econômico (@${dom1.domain})`
            : sameRoot
              ? `Mesmo grupo econômico (matriz/filial — raiz CNPJ ${root1})`
              : 'Mesmo grupo econômico',
          reason: `Bloqueio Fiscal: CNPJs distintos (${c1.cnpj} vs ${c2.cnpj}) não podem ser unificados.`,
        });
      }
    }
  }
  return pairs;
}

// ----------------------------------------------------------------------------
// Similaridade de nomes de empresa já normalizados (normalizeTextForComparison aplicado).
// Mesma regra de max(jaroWinklerSimilarity, levenshteinSimilarity), sem renormalizar a cada par.
// ----------------------------------------------------------------------------
const NAME_SIM_THRESHOLD = 0.85;

const NAME_HIST_SLOTS = 37; // a-z, 0-9 e espaço (o texto normalizado só tem esses caracteres)

function nameCharHistogram(names: string[]): Int16Array {
  const hist = new Int16Array(names.length * NAME_HIST_SLOTS);
  for (let i = 0; i < names.length; i++) {
    const t = names[i];
    for (let x = 0; x < t.length; x++) {
      const ch = t.charCodeAt(x);
      const slot = ch >= 97 && ch <= 122 ? ch - 97 : ch >= 48 && ch <= 57 ? 26 + ch - 48 : 36;
      hist[i * NAME_HIST_SLOTS + slot]++;
    }
  }
  return hist;
}

/** Caracteres em comum (multiconjunto) entre os nomes i e j: teto para os "matches" do Jaro. */
function commonCharCount(hist: Int16Array, i: number, j: number): number {
  let total = 0;
  const oi = i * NAME_HIST_SLOTS;
  const oj = j * NAME_HIST_SLOTS;
  for (let x = 0; x < NAME_HIST_SLOTS; x++) total += Math.min(hist[oi + x], hist[oj + x]);
  return total;
}

// Levenshtein com teto: distância exata quando <= maxDist; senão devolve maxDist + 1.
// Uma linha só de memória e corte quando o mínimo da linha já passa do teto (limite inferior).
let levPrev = new Int32Array(64);
let levCur = new Int32Array(64);
function levenshteinWithin(a: string, b: string, maxDist: number): number {
  const m = a.length;
  const k = b.length;
  if (Math.abs(m - k) > maxDist) return maxDist + 1;
  if (levPrev.length <= k) {
    levPrev = new Int32Array((k + 1) * 2);
    levCur = new Int32Array((k + 1) * 2);
  }
  let prev = levPrev;
  let cur = levCur;
  for (let j = 0; j <= k; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    let rowMin = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= k; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      let v = prev[j - 1] + cost;
      if (prev[j] + 1 < v) v = prev[j] + 1;
      if (cur[j - 1] + 1 < v) v = cur[j - 1] + 1;
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > maxDist) return maxDist + 1;
    const t = prev;
    prev = cur;
    cur = t;
  }
  return prev[k] <= maxDist ? prev[k] : maxDist + 1;
}

/**
 * max(Jaro-Winkler, Levenshtein) de dois nomes já normalizados, como as funções públicas.
 * O valor é exato sempre que o resultado for >= 0,85 (o único caso em que a nota é usada);
 * abaixo disso garante só que fica abaixo de 0,85.
 */
export function normalizedNameSimilarity(a: string, b: string): number {
  let jw = 0;
  if (a && b) {
    const jaro = jaroSimilarity(a, b);
    let prefix = 0;
    const maxPrefix = Math.min(4, a.length, b.length);
    for (let k = 0; k < maxPrefix; k++) {
      if (a[k] === b[k]) prefix++;
      else break;
    }
    jw = jaro + prefix * 0.1 * (1 - jaro);
  }
  if (!a && !b) return Math.max(jw, 1);
  if (!a || !b) return jw;
  const maxLen = Math.max(a.length, b.length);
  // Levenshtein só importa se puder superar o Jaro-Winkler e chegar a 0,85.
  const floor = Math.max(jw, NAME_SIM_THRESHOLD);
  const maxDist = Math.floor((1 - floor) * maxLen + 1e-9) + 1;
  const d = levenshteinWithin(a, b, maxDist);
  if (d > maxDist) return jw;
  return Math.max(jw, 1 - d / maxLen);
}

export function detectDuplicateCompanies(
  companies: Company[],
  contacts: Contact[] = [],
  deals: Deal[] = [],
  timelineEvents: TimelineEvent[] = []
): DuplicateCandidatePair<Company>[] {
  const results: DuplicateCandidatePair<Company>[] = [];
  const n = companies.length;
  if (n < 2) return results;
  const counts = buildMergePlanCounts(contacts, deals, timelineEvents);

  const cnpjs = companies.map((c) => validateCnpj(c.cnpj));
  const domains = companies.map((c) => normalizeCorporateDomain(c.domain));
  // Mesma normalização usada por jaroWinklerSimilarity/levenshteinSimilarity sobre o nome sem sufixos.
  const names = companies.map((c) => normalizeTextForComparison(normalizeCompanyNameForComparison(c.name)));

  const exact = new PairBuckets();
  const emptyNames: number[] = [];
  // Nomes agrupados por tamanho; para cada nome, só tamanhos compatíveis com Lev >= 0.85 são vistos,
  // e o trigrama filtra dentro disso. Jaro-Winkler alto com tamanhos muito diferentes é raro, por isso
  // a janela de tamanho é larga e, quando o Jaro poderia passar sem Levenshtein, o par é incluído.
  for (let i = 0; i < n; i++) {
    if (cnpjs[i].digits) exact.add(`cnpj:${cnpjs[i].digits}`, i);
    if (domains[i].isValid && domains[i].domain) exact.add(`dom:${domains[i].domain}`, i);
    if (!names[i]) emptyNames.push(i);
  }
  const candidates = exact.pairs(n);
  // Nomes vazios: levenshteinSimilarity('', '') = 1 => duplicados entre si.
  for (let x = 0; x < emptyNames.length; x++) {
    for (let y = x + 1; y < emptyNames.length; y++) {
      candidates.add(emptyNames[x] * n + emptyNames[y]);
    }
  }

  // Comparação de nomes: todos os pares de nomes não vazios, com filtro barato de tamanho antes da
  // similaridade. Para manter equivalência com a varredura completa, o filtro só descarta quando
  // nem Levenshtein nem Jaro-Winkler podem chegar a 0.85.
  // Jaro <= (1/3) * (1 + min/max + 1) quando matches <= min => se min/max <= 0.55, jaro <= 0.85;
  // Winkler soma no máximo prefix*0.1*(1-jaro) <= 0.4*(1-jaro)... então limite conservador.
  // Desempenho (auditoria 15/12): com 4,4 mil empresas são ~9,7 milhões de pares de nomes. Antes,
  // todo par entrava no Set e cada um normalizava os dois nomes 6 vezes e rodava Jaro-Winkler e
  // Levenshtein (~2 min por chamada; o bootstrap chamava 2 vezes). Agora:
  //  1) os nomes já normalizados são usados direto (mesmo texto que jaro/levenshtein normalizariam);
  //  2) um teto barato por contagem de caracteres em comum (m) descarta o par quando nem
  //     Jaro-Winkler nem Levenshtein podem chegar a 0,85: jaro <= (m/l1 + m/l2 + 1)/3 e
  //     levenshtein <= m/maxLen (a distância é >= maxLen - m);
  //  3) só pares com nome similar (>= 0,85) entram nos candidatos, e a nota fica guardada.
  // O resultado é idêntico ao da varredura completa (ver tests/dedup-empresas-desempenho.test.ts).
  const nameSimCache = new Map<number, number>();
  const hist = nameCharHistogram(names);
  const idxByLen: number[] = [];
  for (let i = 0; i < n; i++) if (names[i]) idxByLen.push(i);
  for (let x = 0; x < idxByLen.length; x++) {
    const i = idxByLen[x];
    const a = names[i];
    for (let y = x + 1; y < idxByLen.length; y++) {
      const j = idxByLen[y];
      const b = names[j];
      const maxLen = Math.max(a.length, b.length);
      const minLen = Math.min(a.length, b.length);
      if (minLen / maxLen < 0.85) {
        const jaroUpper = (minLen / a.length + minLen / b.length + 1) / 3;
        const jwUpper = jaroUpper + Math.min(4, minLen) * 0.1 * (1 - jaroUpper);
        if (jwUpper < 0.85) continue;
      }
      if (a !== b) {
        const m = commonCharCount(hist, i, j);
        const jaroCap = m === 0 ? 0 : (m / a.length + m / b.length + 1) / 3;
        const jwCap = jaroCap + Math.min(4, minLen) * 0.1 * (1 - jaroCap);
        if (jwCap < NAME_SIM_THRESHOLD - 1e-9 && m / maxLen < NAME_SIM_THRESHOLD - 1e-9) continue;
      }
      const sim = normalizedNameSimilarity(a, b);
      if (sim < NAME_SIM_THRESHOLD) continue;
      const key = i * n + j;
      nameSimCache.set(key, sim);
      candidates.add(key);
    }
  }

  for (const [i, j] of sortedPairKeys(candidates, n)) {
    const comp1 = companies[i];
    const comp2 = companies[j];

    // REGRA FISCAL ESTRITA: Empresas com CNPJs preenchidos e diferentes NUNCA são duplicadas (ex: Matriz e Filial)
    if (haveConflictingCnpjs(comp1.cnpj, comp2.cnpj)) {
      continue;
    }

    const matchReasons: string[] = [];
    let maxConfidence = 0;

    // 1. Exact CNPJ match
    const cnpj1 = cnpjs[i];
    const cnpj2 = cnpjs[j];
    if (cnpj1.digits && cnpj2.digits && cnpj1.digits === cnpj2.digits) {
      matchReasons.push(`CNPJ idêntico (${cnpj1.formatted || cnpj1.digits})`);
      maxConfidence = Math.max(maxConfidence, 100);
    }

    // 2. Exact Corporate Domain match
    const dom1 = domains[i];
    const dom2 = domains[j];
    if (dom1.isValid && dom2.isValid && dom1.domain && dom1.domain === dom2.domain) {
      matchReasons.push(`Domínio corporativo idêntico (${dom1.domain})`);
      maxConfidence = Math.max(maxConfidence, 97);
    }

    // 3. Fuzzy Company Name similarity
    const cached = nameSimCache.get(i * n + j);
    const bestSim = cached !== undefined ? cached : normalizedNameSimilarity(names[i], names[j]);

    if (bestSim >= 0.85) {
      const fuzzyScore = Math.min(92, Math.round(bestSim * 94));
      matchReasons.push(`Razão social / nome similar (${Math.round(bestSim * 100)}%)`);
      maxConfidence = Math.max(maxConfidence, fuzzyScore);
    }

    if (matchReasons.length > 0 && maxConfidence >= 75) {
      const { primary, duplicate } = choosePrimaryRecord(comp1, comp2);
      const suggestedMerge = buildCompanyMergePlan(
        primary,
        duplicate,
        matchReasons,
        maxConfidence,
        contacts,
        deals,
        timelineEvents,
        counts
      );

      const mergeBlock = getCompanyMergeBlock(primary.cnpj, duplicate.cnpj);
      results.push({
        entityType: 'COMPANY',
        primary,
        duplicate,
        confidenceScore: maxConfidence,
        matchReasons,
        suggestedMerge,
        ...(mergeBlock
          ? { mergeBlocked: true, mergeBlockedCode: mergeBlock.code, mergeBlockedReason: mergeBlock.reason }
          : {}),
      });
    }
  }

  return results.sort((a, b) => b.confidenceScore - a.confidenceScore);
}

/** Implementação anterior (todos os pares no Set, renormalizando por par). Mantida só como referência dos testes. */
export function detectDuplicateCompaniesNaive(
  companies: Company[],
  contacts: Contact[] = [],
  deals: Deal[] = [],
  timelineEvents: TimelineEvent[] = []
): DuplicateCandidatePair<Company>[] {
  const results: DuplicateCandidatePair<Company>[] = [];
  const n = companies.length;
  if (n < 2) return results;
  const counts = buildMergePlanCounts(contacts, deals, timelineEvents);

  const cnpjs = companies.map((c) => validateCnpj(c.cnpj));
  const domains = companies.map((c) => normalizeCorporateDomain(c.domain));
  // Mesma normalização usada por jaroWinklerSimilarity/levenshteinSimilarity sobre o nome sem sufixos.
  const names = companies.map((c) => normalizeTextForComparison(normalizeCompanyNameForComparison(c.name)));

  const exact = new PairBuckets();
  const emptyNames: number[] = [];
  // Nomes agrupados por tamanho; para cada nome, só tamanhos compatíveis com Lev >= 0.85 são vistos,
  // e o trigrama filtra dentro disso. Jaro-Winkler alto com tamanhos muito diferentes é raro, por isso
  // a janela de tamanho é larga e, quando o Jaro poderia passar sem Levenshtein, o par é incluído.
  for (let i = 0; i < n; i++) {
    if (cnpjs[i].digits) exact.add(`cnpj:${cnpjs[i].digits}`, i);
    if (domains[i].isValid && domains[i].domain) exact.add(`dom:${domains[i].domain}`, i);
    if (!names[i]) emptyNames.push(i);
  }
  const candidates = exact.pairs(n);
  // Nomes vazios: levenshteinSimilarity('', '') = 1 => duplicados entre si.
  for (let x = 0; x < emptyNames.length; x++) {
    for (let y = x + 1; y < emptyNames.length; y++) {
      candidates.add(emptyNames[x] * n + emptyNames[y]);
    }
  }

  // Comparação de nomes: todos os pares de nomes não vazios, com filtro barato de tamanho antes da
  // similaridade. Para manter equivalência com a varredura completa, o filtro só descarta quando
  // nem Levenshtein nem Jaro-Winkler podem chegar a 0.85.
  // Jaro <= (1/3) * (1 + min/max + 1) quando matches <= min => se min/max <= 0.55, jaro <= 0.85;
  // Winkler soma no máximo prefix*0.1*(1-jaro) <= 0.4*(1-jaro)... então limite conservador.
  const idxByLen: number[] = [];
  for (let i = 0; i < n; i++) if (names[i]) idxByLen.push(i);
  for (let x = 0; x < idxByLen.length; x++) {
    const i = idxByLen[x];
    const a = names[i];
    for (let y = x + 1; y < idxByLen.length; y++) {
      const j = idxByLen[y];
      const b = names[j];
      const maxLen = Math.max(a.length, b.length);
      const minLen = Math.min(a.length, b.length);
      // Levenshtein sim <= minLen/maxLen. Se minLen/maxLen < 0.85, Levenshtein não alcança 0.85.
      // Jaro-Winkler: limite superior (matches <= minLen): jaro <= (minLen/len1 + minLen/len2 + 1)/3
      // = (minLen/maxLen + 1 + minLen/minLen? ) ... usar (2*minLen/maxLen + 1)/3 como teto de jaro,
      // e Winkler <= jaro + 0.4 * (1 - jaro) = 0.6*jaro + 0.4. Se esse teto < 0.85, descarta.
      if (minLen / maxLen < 0.85) {
        const jaroUpper = (minLen / a.length + minLen / b.length + 1) / 3;
        const jwUpper = jaroUpper + Math.min(4, minLen) * 0.1 * (1 - jaroUpper);
        if (jwUpper < 0.85) continue;
      }
      candidates.add(i * n + j);
    }
  }

  for (const [i, j] of sortedPairKeys(candidates, n)) {
    const comp1 = companies[i];
    const comp2 = companies[j];

    // REGRA FISCAL ESTRITA: Empresas com CNPJs preenchidos e diferentes NUNCA são duplicadas (ex: Matriz e Filial)
    if (haveConflictingCnpjs(comp1.cnpj, comp2.cnpj)) {
      continue;
    }

    const matchReasons: string[] = [];
    let maxConfidence = 0;

    // 1. Exact CNPJ match
    const cnpj1 = cnpjs[i];
    const cnpj2 = cnpjs[j];
    if (cnpj1.digits && cnpj2.digits && cnpj1.digits === cnpj2.digits) {
      matchReasons.push(`CNPJ idêntico (${cnpj1.formatted || cnpj1.digits})`);
      maxConfidence = Math.max(maxConfidence, 100);
    }

    // 2. Exact Corporate Domain match
    const dom1 = domains[i];
    const dom2 = domains[j];
    if (dom1.isValid && dom2.isValid && dom1.domain && dom1.domain === dom2.domain) {
      matchReasons.push(`Domínio corporativo idêntico (${dom1.domain})`);
      maxConfidence = Math.max(maxConfidence, 97);
    }

    // 3. Fuzzy Company Name similarity
    const clean1 = normalizeCompanyNameForComparison(comp1.name);
    const clean2 = normalizeCompanyNameForComparison(comp2.name);
    const jwName = jaroWinklerSimilarity(clean1, clean2);
    const levName = levenshteinSimilarity(clean1, clean2);
    const bestSim = Math.max(jwName, levName);

    if (bestSim >= 0.85) {
      const fuzzyScore = Math.min(92, Math.round(bestSim * 94));
      matchReasons.push(`Razão social / nome similar (${Math.round(bestSim * 100)}%)`);
      maxConfidence = Math.max(maxConfidence, fuzzyScore);
    }

    if (matchReasons.length > 0 && maxConfidence >= 75) {
      const { primary, duplicate } = choosePrimaryRecord(comp1, comp2);
      const suggestedMerge = buildCompanyMergePlan(
        primary,
        duplicate,
        matchReasons,
        maxConfidence,
        contacts,
        deals,
        timelineEvents,
        counts
      );

      const mergeBlock = getCompanyMergeBlock(primary.cnpj, duplicate.cnpj);
      results.push({
        entityType: 'COMPANY',
        primary,
        duplicate,
        confidenceScore: maxConfidence,
        matchReasons,
        suggestedMerge,
        ...(mergeBlock
          ? { mergeBlocked: true, mergeBlockedCode: mergeBlock.code, mergeBlockedReason: mergeBlock.reason }
          : {}),
      });
    }
  }

  return results.sort((a, b) => b.confidenceScore - a.confidenceScore);
}

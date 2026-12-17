// ============================================================================
// Índice incremental de duplicados (Marcéllo, 15/12/2026: "a detecção rodar em segundo plano e
// recalcular só o que mudou, sem travar a abertura da tela").
//
// Antes, toda abertura do CRM, todo resumo do Data Health e toda lista de duplicados recomparavam
// as 4,4 mil empresas entre si (~9,7 milhões de pares) e os 8 mil contatos. Agora:
//  - o índice guarda os PARES QUE CASAM (motivos e nota), que dependem só dos campos dos dois
//    registros (nome, CNPJ, domínio; e-mail, telefone, nome, empresa);
//  - a cada leitura compara uma assinatura desses campos e recalcula só os registros que mudaram
//    (empresa alterada: 1 x n comparações; contato alterado: só os que dividem e-mail, telefone,
//    empresa, domínio ou prefixo);
//  - a carga inicial (ou uma troca grande, como uma importação) roda em fatias, cedendo a vez para
//    as outras requisições (o servidor não fica travado);
//  - a lista final (quem fica, plano de merge, contagens) é montada na leitura, com as listas da
//    carteira de quem pede. O resultado é idêntico ao de detectDuplicateContacts/Companies sobre
//    as mesmas listas (ver tests/duplicados-indice-incremental.test.ts).
// ============================================================================
import type { Company, Contact, Deal, TimelineEvent } from '../../db/types';
import { normalizeAndValidatePhone, normalizeCorporateDomain, validateCnpj, validateEmail } from './validators';
import {
  buildCompanyMergePlan,
  buildContactMergePlan,
  buildMergePlanCounts,
  choosePrimaryRecord,
  detectDuplicateContacts,
  contactGroupMaxSize,
  getCompanyMergeBlock,
  haveConflictingCnpjs,
  jaroWinklerSimilarity,
  levenshteinSimilarity,
  DIFFERENT_SURNAME_PENALTY,
  DIFFERENT_SURNAME_WARNING,
  normalizeCompanyNameForComparison,
  normalizeTextForComparison,
  normalizedNameSimilarity,
  type DuplicateCandidatePair,
} from './deduplication';
import {
  allContactEmails,
  allContactPhones,
  haveDifferentSurnames,
  phoneKey,
} from './contact-merge-channels';

const NAME_SIM = 0.85;
const HIST_SLOTS = 37;

// ----------------------------------------------------------------------------
// Empresas: atributos por registro e avaliação de um par (mesmas regras de detectDuplicateCompanies)
// ----------------------------------------------------------------------------
interface CompanyFeat {
  sig: string;
  cnpjDigits: string;
  cnpjLabel: string;
  rawCnpj: string | null | undefined;
  domain: string | null;
  name: string;
  hist: Int16Array;
}

function companySig(c: Company): string {
  return [c.name ?? '', c.cnpj ?? '', c.domain ?? ''].join('\u0001');
}

function companyFeat(c: Company): CompanyFeat {
  const cnpj = validateCnpj(c.cnpj);
  const dom = normalizeCorporateDomain(c.domain);
  const name = normalizeTextForComparison(normalizeCompanyNameForComparison(c.name));
  const hist = new Int16Array(HIST_SLOTS);
  for (let x = 0; x < name.length; x++) {
    const ch = name.charCodeAt(x);
    hist[ch >= 97 && ch <= 122 ? ch - 97 : ch >= 48 && ch <= 57 ? 26 + ch - 48 : 36]++;
  }
  return {
    sig: companySig(c),
    cnpjDigits: cnpj.digits || '',
    cnpjLabel: cnpj.formatted || cnpj.digits || '',
    rawCnpj: c.cnpj,
    domain: dom.isValid && dom.domain ? dom.domain : null,
    name,
    hist,
  };
}

function companyNameSim(a: CompanyFeat, b: CompanyFeat): number {
  const x = a.name;
  const y = b.name;
  if (!x || !y || x === y) return normalizedNameSimilarity(x, y);
  const maxLen = Math.max(x.length, y.length);
  const minLen = Math.min(x.length, y.length);
  let m = 0;
  for (let k = 0; k < HIST_SLOTS; k++) m += Math.min(a.hist[k], b.hist[k]);
  const jaroCap = m === 0 ? 0 : (m / x.length + m / y.length + 1) / 3;
  const jwCap = jaroCap + Math.min(4, minLen) * 0.1 * (1 - jaroCap);
  if (jwCap < NAME_SIM - 1e-9 && m / maxLen < NAME_SIM - 1e-9) return 0;
  return normalizedNameSimilarity(x, y);
}

export interface PairMatch {
  reasons: string[];
  confidence: number;
  surnameDiff?: boolean;
}

export function evaluateCompanyPair(a: CompanyFeat, b: CompanyFeat): PairMatch | null {
  if (haveConflictingCnpjs(a.rawCnpj, b.rawCnpj)) return null;
  const reasons: string[] = [];
  let conf = 0;
  if (a.cnpjDigits && b.cnpjDigits && a.cnpjDigits === b.cnpjDigits) {
    reasons.push(`CNPJ idêntico (${a.cnpjLabel})`);
    conf = Math.max(conf, 100);
  }
  if (a.domain && a.domain === b.domain) {
    reasons.push(`Domínio corporativo idêntico (${a.domain})`);
    conf = Math.max(conf, 97);
  }
  const sim = companyNameSim(a, b);
  if (sim >= NAME_SIM) {
    reasons.push(`Razão social / nome similar (${Math.round(sim * 100)}%)`);
    conf = Math.max(conf, Math.min(92, Math.round(sim * 94)));
  }
  return reasons.length > 0 && conf >= 75 ? { reasons, confidence: conf } : null;
}

// ----------------------------------------------------------------------------
// Contatos: atributos, chaves de balde e avaliação de um par (mesmas regras de detectDuplicateContacts)
// ----------------------------------------------------------------------------
interface ContactFeat {
  sig: string;
  email: ReturnType<typeof validateEmail>;
  phone: ReturnType<typeof normalizeAndValidatePhone>;
  /** Todos os e-mails (email, email2, additionalEmails, legados), validados. */
  emailList: Array<ReturnType<typeof validateEmail>>;
  /** Todos os telefones (phone, phone2, mobile, additionalPhones), normalizados. */
  phoneKeys: string[];
  localPrefixes: string[];
  corpDomains: string[];
  fullName: string;
  localPrefix: string;
  firstName: string;
  lastName: string;
  companyId: string | null;
  keys: string[];
}

function contactSig(c: Contact): string {
  // Inclui customProperties: mudar email2/phone2/celular muda os pares.
  return [
    c.email ?? '',
    c.phone ?? '',
    c.firstName ?? '',
    c.lastName ?? '',
    c.companyId ?? '',
    JSON.stringify(c.customProperties ?? null),
  ].join('');
}

function contactFeat(c: Contact): ContactFeat {
  const email = validateEmail(c.email);
  const phone = normalizeAndValidatePhone(c.phone);
  const emailList = allContactEmails(c).map((e) => validateEmail(e)).filter((e) => e.normalizedEmail);
  const phoneKeys = [...new Set(allContactPhones(c).map((p) => phoneKey(p)).filter(Boolean))];
  const prefixOf = (e: string) => e.split('@')[0].replace(/[._-]/g, '');
  const localPrefixes = [...new Set(emailList.map((e) => prefixOf(e.normalizedEmail)).filter(Boolean))];
  const corpDomains = [...new Set(emailList.filter((e) => e.isCorporate && e.domain).map((e) => e.domain as string))];
  const localPrefix = email.normalizedEmail ? email.normalizedEmail.split('@')[0].replace(/[._-]/g, '') : '';
  const keys: string[] = [];
  for (const e of emailList) keys.push(`e:${e.normalizedEmail}`);
  for (const k of phoneKeys) keys.push(`p:${k}`);
  if (c.companyId) keys.push(`c:${c.companyId}`);
  for (const d of corpDomains) keys.push(`d:${d}`);
  for (const l of localPrefixes) keys.push(`l:${l}`);
  return {
    sig: contactSig(c),
    email,
    phone,
    emailList,
    phoneKeys,
    localPrefixes,
    corpDomains,
    fullName: `${c.firstName || ''} ${c.lastName || ''}`.trim(),
    localPrefix,
    firstName: c.firstName || '',
    lastName: c.lastName || '',
    companyId: c.companyId || null,
    keys: [...new Set(keys)],
  };
}

/** Mesmas regras de detectDuplicateContacts (inclui email2/telefones adicionais, telefone geral e sobrenome diferente). */
export function evaluateContactPair(
  a: ContactFeat,
  b: ContactFeat,
  isGeneralPhone: (k: string) => boolean = () => false
): PairMatch | null {
  const reasons: string[] = [];
  let conf = 0;
  const e1 = a.email;
  const setB = new Set(b.emailList.map((e) => e.normalizedEmail));
  const sharedEmail = a.emailList.map((e) => e.normalizedEmail).find((e) => setB.has(e));
  const emailIdentical = Boolean(sharedEmail);
  if (sharedEmail) {
    reasons.push(`E-mail idêntico (${sharedEmail})`);
    conf = Math.max(conf, 99);
  }
  const keysB = new Set(b.phoneKeys);
  let generalPhoneHit: string | null = null;
  for (const k of a.phoneKeys.filter((k) => keysB.has(k))) {
    if (isGeneralPhone(k)) {
      generalPhoneHit = generalPhoneHit || k;
      continue;
    }
    reasons.push(`Telefone E.164 idêntico (${k})`);
    conf = Math.max(conf, 94);
    break;
  }
  const sameCompany = Boolean(a.companyId && b.companyId && a.companyId === b.companyId);
  const sharedDomain = a.corpDomains.find((d) => b.corpDomains.includes(d));
  const sameCorpDomain = Boolean(sharedDomain);
  const samePrefix = a.localPrefixes.some((l) => b.localPrefixes.includes(l));
  if (sameCompany || sameCorpDomain || samePrefix) {
    const best = Math.max(jaroWinklerSimilarity(a.fullName, b.fullName), levenshteinSimilarity(a.fullName, b.fullName));
    if (best >= 0.84 && (sameCompany || sameCorpDomain)) {
      reasons.push(
        `Nome similar (${Math.round(best * 100)}% Jaro-Winkler) + ${sameCompany ? 'mesma empresa vinculada' : `mesmo domínio corporativo (@${sharedDomain || e1.domain})`}`
      );
      conf = Math.max(conf, Math.min(93, Math.round(best * 95)));
    } else if (best >= 0.9 && samePrefix) {
      reasons.push(`Nome muito similar (${Math.round(best * 100)}%) + mesmo prefixo de e-mail`);
      conf = Math.max(conf, Math.min(89, Math.round(best * 92)));
    }
  }
  if (reasons.length > 0 && conf >= 75) {
    if (reasons.length >= 2) conf = Math.min(100, conf + 3);
    const surnameDiff = !emailIdentical && haveDifferentSurnames({ firstName: a.firstName, lastName: a.lastName }, { firstName: b.firstName, lastName: b.lastName });
    if (generalPhoneHit) {
      reasons.push(`Telefone geral da empresa (${generalPhoneHit}), repetido em vários contatos: não conta como sinal forte`);
    }
    if (surnameDiff) {
      conf = Math.max(0, conf - DIFFERENT_SURNAME_PENALTY);
      reasons.push(DIFFERENT_SURNAME_WARNING);
    }
    return { reasons, confidence: conf, ...(surnameDiff ? { surnameDiff: true } : {}) };
  }
  return null;
}

/**
 * Telefone geral (mesma regra de detectDuplicateContacts): o número k está em 3 ou mais contatos
 * que dividem empresa ou domínio corporativo com um dos lados do par.
 */
function generalPhoneChecker(
  feats: Map<string, ContactFeat>,
  buckets: Map<string, Set<string>>,
  ida: string,
  idb: string,
  a: ContactFeat,
  b: ContactFeat
): (k: string) => boolean {
  const sharesOrg = (o: ContactFeat, x: ContactFeat) =>
    Boolean(o.companyId && o.companyId === x.companyId) || o.corpDomains.some((d) => x.corpDomains.includes(d));
  return (k: string) => {
    const owners = buckets.get(`p:${k}`);
    if (!owners || owners.size < 3) return false;
    let related = 0;
    for (const id of owners) {
      if (id === ida || id === idb) {
        related++;
      } else {
        const o = feats.get(id);
        if (o && (sharesOrg(o, a) || sharesOrg(o, b))) related++;
      }
      if (related >= 3) return true;
    }
    return false;
  };
}

// ----------------------------------------------------------------------------
// Estrutura de pares por id (chave "idA\u0000idB" com idA < idB)
// ----------------------------------------------------------------------------
class PairStore {
  readonly matches = new Map<string, PairMatch>();
  private byId = new Map<string, Set<string>>();
  static key(a: string, b: string): string {
    return a < b ? a + '\u0000' + b : b + '\u0000' + a;
  }
  set(a: string, b: string, m: PairMatch | null): void {
    const k = PairStore.key(a, b);
    if (!m) {
      if (this.matches.delete(k)) {
        this.byId.get(a)?.delete(k);
        this.byId.get(b)?.delete(k);
      }
      return;
    }
    this.matches.set(k, m);
    for (const id of [a, b]) {
      let s = this.byId.get(id);
      if (!s) this.byId.set(id, (s = new Set()));
      s.add(k);
    }
  }
  dropId(id: string): void {
    const ks = this.byId.get(id);
    if (!ks) return;
    for (const k of ks) {
      this.matches.delete(k);
      const [a, b] = k.split('\u0000');
      this.byId.get(a === id ? b : a)?.delete(k);
    }
    this.byId.delete(id);
  }
  clear(): void {
    this.matches.clear();
    this.byId.clear();
  }
}

/** Monta a lista final na ordem exata de detectDuplicate* sobre `list` (ordem do par, depois nota). */
function assemble<T extends { id: string }, R>(
  list: T[],
  store: PairStore,
  build: (a: T, b: T, m: PairMatch) => R & { confidenceScore: number }
): Array<R & { confidenceScore: number }> | null {
  const n = list.length;
  const pos = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    if (pos.has(list[i].id)) return null; // ids repetidos: a leitura cai na detecção completa
    pos.set(list[i].id, i);
  }
  const hits: Array<[number, PairMatch]> = [];
  for (const [k, m] of store.matches) {
    const sep = k.indexOf('\u0000');
    const i = pos.get(k.slice(0, sep));
    const j = pos.get(k.slice(sep + 1));
    if (i === undefined || j === undefined) continue;
    hits.push([i < j ? i * n + j : j * n + i, m]);
  }
  hits.sort((x, y) => x[0] - y[0]);
  const out = hits.map(([key, m]) => build(list[Math.floor(key / n)], list[key % n], m));
  return out.sort((a, b) => b.confidenceScore - a.confidenceScore);
}

const yieldNow = () => new Promise<void>((resolve) => setImmediate(resolve));
const SLICE_MS = 25;

export interface DuplicatesIndexStats {
  ready: boolean;
  building: boolean;
  fullBuilds: number;
  incrementalUpdates: number;
  lastFullBuildMs: number | null;
  lastSyncMs: number | null;
  lastChanged: { companies: number; contacts: number };
}

export interface DuplicateLists {
  contactDuplicates: DuplicateCandidatePair<Contact>[];
  companyDuplicates: DuplicateCandidatePair<Company>[];
}

/**
 * Índice incremental de pares duplicados. Uso:
 *  - await ensureFresh(contacts, companies)  (async: carga inicial em fatias)
 *  - trySyncFresh(contacts, companies)        (sync: só atualizações pequenas; false se precisa de carga)
 *  - read(contacts, companies, deals, timeline) depois de pronto.
 */
export class DuplicatesIndex {
  /** Troca acima disso (fração da base) refaz a carga inteira em fatias, em vez de 1 x n por registro. */
  static FULL_REBUILD_FRACTION = 0.2;
  /** Base pequena (testes, ambiente novo): a carga inicial roda direto, sem esperar. */
  static SYNC_BUILD_MAX_RECORDS = 3000;

  private companies = new Map<string, CompanyFeat>();
  private contacts = new Map<string, ContactFeat>();
  private buckets = new Map<string, Set<string>>();
  private companyPairs = new PairStore();
  private contactPairs = new PairStore();
  private ready = false;
  private building: Promise<void> | null = null;
  private stats: DuplicatesIndexStats = {
    ready: false,
    building: false,
    fullBuilds: 0,
    incrementalUpdates: 0,
    lastFullBuildMs: null,
    lastSyncMs: null,
    lastChanged: { companies: 0, contacts: 0 },
  };

  getStats(): DuplicatesIndexStats {
    return { ...this.stats, ready: this.ready, building: Boolean(this.building), lastChanged: { ...this.stats.lastChanged } };
  }

  isReady(): boolean {
    return this.ready;
  }

  /** Atualiza o índice (carga inicial em fatias se preciso) e devolve quando estiver em dia. */
  async ensureFresh(contacts: Contact[], companies: Company[]): Promise<void> {
    for (let guard = 0; guard < 5; guard++) {
      if (this.building) {
        await this.building;
        continue;
      }
      if (this.trySyncFresh(contacts, companies)) return;
      this.building = this.fullBuild(contacts, companies, true).finally(() => {
        this.building = null;
      });
      await this.building;
    }
    // Base mudando o tempo todo durante a carga: termina com uma carga direta.
    await this.fullBuild(contacts, companies, false);
  }

  /** Começa a carga em segundo plano (não espera). */
  warmUp(contacts: Contact[], companies: Company[]): void {
    if (this.ready || this.building) return;
    void this.ensureFresh(contacts, companies).catch(() => undefined);
  }

  /**
   * Sincroniza na hora quando a mudança é pequena. Devolve false quando o índice ainda não foi
   * carregado (base grande) ou a mudança pede uma carga inteira: aí use ensureFresh.
   */
  trySyncFresh(contacts: Contact[], companies: Company[]): boolean {
    if (this.building) return false;
    const t0 = Date.now();
    if (!this.ready) {
      if (contacts.length + companies.length > DuplicatesIndex.SYNC_BUILD_MAX_RECORDS) return false;
      this.fullBuildSync(contacts, companies);
      this.stats.lastSyncMs = Date.now() - t0;
      return true;
    }
    const compDiff = this.diff(companies, this.companies, companySig);
    const contDiff = this.diff(contacts, this.contacts, contactSig);
    const total = companies.length + contacts.length;
    const changed = compDiff.changed.length + compDiff.removed.length + contDiff.changed.length + contDiff.removed.length;
    if (changed > Math.max(50, total * DuplicatesIndex.FULL_REBUILD_FRACTION) && total > DuplicatesIndex.SYNC_BUILD_MAX_RECORDS) {
      return false;
    }
    if (changed) {
      this.applyCompanyChanges(compDiff.changed, compDiff.removed);
      this.applyContactChanges(contDiff.changed, contDiff.removed);
      this.stats.incrementalUpdates++;
    }
    this.stats.lastChanged = { companies: compDiff.changed.length + compDiff.removed.length, contacts: contDiff.changed.length + contDiff.removed.length };
    this.stats.lastSyncMs = Date.now() - t0;
    return true;
  }

  /** Lista final para estas listas (carteira de quem pede), idêntica a detectDuplicate*. */
  read(contacts: Contact[], companies: Company[], deals: Deal[], timeline: TimelineEvent[]): DuplicateLists | null {
    if (!this.ready) return null;
    const counts = buildMergePlanCounts(contacts, deals, timeline);
    const companyDuplicates = assemble(companies, this.companyPairs, (a, b, m) => {
      const { primary, duplicate } = choosePrimaryRecord(a, b);
      const block = getCompanyMergeBlock(primary.cnpj, duplicate.cnpj);
      return {
        entityType: 'COMPANY' as const,
        primary,
        duplicate,
        confidenceScore: m.confidence,
        matchReasons: m.reasons.slice(),
        suggestedMerge: buildCompanyMergePlan(primary, duplicate, m.reasons.slice(), m.confidence, contacts, deals, timeline, counts),
        ...(block ? { mergeBlocked: true, mergeBlockedCode: block.code, mergeBlockedReason: block.reason } : {}),
      };
    });
    // Telefone geral e limite de grupo dependem da lista inteira avaliada. Para a base completa vale o
    // índice; para um subconjunto (carteira restrita) a lista sai da detecção completa sobre ele,
    // igual a detectDuplicateContacts sobre esse subconjunto.
    const fullContactList =
      contacts.filter((c) => c && c.id).length === this.contacts.size &&
      contacts.every((c) => c && this.contacts.has(c.id));
    const contactDuplicates = fullContactList ? assemble(contacts, this.contactPairs, (a, b, m) => {
      const { primary, duplicate } = choosePrimaryRecord(a, b);
      return {
        entityType: 'CONTACT' as const,
        primary,
        duplicate,
        confidenceScore: m.confidence,
        matchReasons: m.reasons.slice(),
        suggestedMerge: buildContactMergePlan(primary, duplicate, m.reasons.slice(), m.confidence, deals, timeline, counts),
        ...(m.surnameDiff ? { differentSurnameWarning: DIFFERENT_SURNAME_WARNING } : {}),
      };
    }) : detectDuplicateContacts(contacts, deals, timeline);
    if (!companyDuplicates || !contactDuplicates) return null;
    return { contactDuplicates, companyDuplicates } as DuplicateLists;
  }

  // --------------------------------------------------------------------------
  private diff<T extends { id: string }, F extends { sig: string }>(
    list: T[],
    stored: Map<string, F>,
    sigOf: (x: T) => string
  ): { changed: T[]; removed: string[] } {
    const seen = new Set<string>();
    const changed: T[] = [];
    for (const r of list) {
      if (!r || !r.id) continue;
      seen.add(r.id);
      const f = stored.get(r.id);
      if (!f || f.sig !== sigOf(r)) changed.push(r);
    }
    const removed: string[] = [];
    for (const id of stored.keys()) if (!seen.has(id)) removed.push(id);
    return { changed, removed };
  }

  private applyCompanyChanges(changed: Company[], removed: string[]): void {
    for (const id of removed) {
      this.companyPairs.dropId(id);
      this.companies.delete(id);
    }
    const changedIds = new Set<string>();
    for (const c of changed) {
      this.companyPairs.dropId(c.id);
      this.companies.set(c.id, companyFeat(c));
      changedIds.add(c.id);
    }
    for (const c of changed) {
      const fa = this.companies.get(c.id)!;
      for (const [id, fb] of this.companies) {
        if (id === c.id) continue;
        if (changedIds.has(id) && id < c.id) continue; // par entre dois alterados: avaliado uma vez
        this.companyPairs.set(c.id, id, evaluateCompanyPair(fa, fb));
      }
    }
  }

  private bucketAdd(key: string, id: string): void {
    let s = this.buckets.get(key);
    if (!s) this.buckets.set(key, (s = new Set()));
    s.add(id);
  }

  private bucketRemove(f: ContactFeat, id: string): void {
    for (const k of f.keys) {
      const s = this.buckets.get(k);
      if (!s) continue;
      s.delete(id);
      if (!s.size) this.buckets.delete(k);
    }
  }

  private applyContactChanges(changed: Contact[], removed: string[]): void {
    // Grupos tocados: se um deles passar do limite (ou voltar para baixo dele), todos os membros
    // são reavaliados, para o resultado continuar igual ao da detecção completa.
    const touched = new Map<string, boolean>();
    const noteKeys = (keys: string[]) => {
      for (const k of keys) {
        if (!touched.has(k)) touched.set(k, (this.buckets.get(k)?.size || 0) <= contactGroupMaxSize(k));
      }
    };
    for (const id of removed) {
      const f = this.contacts.get(id);
      if (f) noteKeys(f.keys);
    }
    // Telefone geral (PR #123): a nota de um par depende de OUTROS contatos com o mesmo telefone.
    // Quando um grupo de telefone ganha ou perde membros, os pares já guardados entre membros desse
    // grupo são reavaliados (inclusive os achados por empresa/domínio).
    const phoneTouched = new Set<string>();
    const notePhones = (keys: string[]) => {
      for (const k of keys) if (k.startsWith('p:')) phoneTouched.add(k);
    };
    for (const id of removed) {
      const f = this.contacts.get(id);
      if (f) notePhones(f.keys);
    }
    const newFeats = changed.map((c) => [c, contactFeat(c)] as const);
    for (const [c, f] of newFeats) {
      const old = this.contacts.get(c.id);
      if (old) {
        noteKeys(old.keys);
        notePhones(old.keys);
      }
      noteKeys(f.keys);
      notePhones(f.keys);
    }
    for (const id of removed) {
      const f = this.contacts.get(id);
      if (f) this.bucketRemove(f, id);
      this.contactPairs.dropId(id);
      this.contacts.delete(id);
    }
    for (const [c, f] of newFeats) {
      const old = this.contacts.get(c.id);
      if (old) this.bucketRemove(old, c.id);
      this.contactPairs.dropId(c.id);
      this.contacts.set(c.id, f);
      for (const k of f.keys) this.bucketAdd(k, c.id);
    }
    const dirty = new Set<string>(changed.map((c) => c.id));
    for (const k of phoneTouched) {
      const members = this.buckets.get(k);
      if (members) for (const id of members) dirty.add(id);
    }
    for (const [k, wasAllowed] of touched) {
      const members = this.buckets.get(k);
      const allowed = (members?.size || 0) <= contactGroupMaxSize(k);
      if (allowed !== wasAllowed && members) for (const id of members) dirty.add(id);
    }
    for (const id of dirty) if (!changed.some((c) => c.id === id)) this.contactPairs.dropId(id);
    for (const id of dirty) {
      const fa = this.contacts.get(id);
      if (!fa) continue;
      const others = new Set<string>();
      for (const k of fa.keys) {
        const members = this.buckets.get(k);
        if (!members || members.size > contactGroupMaxSize(k)) continue;
        for (const other of members) if (other !== id) others.add(other);
      }
      for (const other of others) {
        const fb = this.contacts.get(other)!;
        this.contactPairs.set(id, other, evaluateContactPair(fa, fb, generalPhoneChecker(this.contacts, this.buckets, id, other, fa, fb)));
      }
    }
  }

  private resetState(): void {
    this.companies.clear();
    this.contacts.clear();
    this.buckets.clear();
    this.companyPairs.clear();
    this.contactPairs.clear();
  }

  private fullBuildSync(contacts: Contact[], companies: Company[]): void {
    // Mesmo caminho da carga em fatias, sem ceder a vez (base pequena).
    const it = this.buildSteps(contacts, companies);
    for (let r = it.next(); !r.done; r = it.next());
  }

  private async fullBuild(contacts: Contact[], companies: Company[], sliced: boolean): Promise<void> {
    const t0 = Date.now();
    const it = this.buildSteps(contacts, companies);
    let sliceStart = Date.now();
    for (let r = it.next(); !r.done; r = it.next()) {
      if (sliced && Date.now() - sliceStart >= SLICE_MS) {
        await yieldNow();
        sliceStart = Date.now();
      }
    }
    this.stats.lastFullBuildMs = Date.now() - t0;
  }

  /** Carga inteira; cada yield é um ponto em que a carga em fatias pode ceder a vez. */
  private *buildSteps(contactsIn: Contact[], companiesIn: Company[]): Generator<void> {
    // Cópias rasas: as listas do repositório podem ganhar/perder itens durante a carga em fatias.
    const companies = companiesIn.filter((c) => c && c.id);
    const contacts = contactsIn.filter((c) => c && c.id);
    const compFeats = new Map<string, CompanyFeat>();
    for (const c of companies) compFeats.set(c.id, companyFeat(c));
    yield;
    const contFeats = new Map<string, ContactFeat>();
    const buckets = new Map<string, Set<string>>();
    for (const c of contacts) {
      const f = contactFeat(c);
      contFeats.set(c.id, f);
      for (const k of f.keys) {
        let s = buckets.get(k);
        if (!s) buckets.set(k, (s = new Set()));
        s.add(c.id);
      }
    }
    yield;
    const compPairs = new PairStore();
    const ids = Array.from(compFeats.keys());
    const feats = ids.map((id) => compFeats.get(id)!);
    for (let x = 0; x < feats.length; x++) {
      const fa = feats[x];
      for (let y = x + 1; y < feats.length; y++) {
        const fb = feats[y];
        const maxLen = Math.max(fa.name.length, fb.name.length);
        const minLen = Math.min(fa.name.length, fb.name.length);
        // Atalho barato: nome sem chance de 0,85, sem CNPJ e sem domínio em comum.
        if (
          maxLen > 0 &&
          minLen / maxLen < NAME_SIM &&
          !(fa.cnpjDigits && fa.cnpjDigits === fb.cnpjDigits) &&
          !(fa.domain && fa.domain === fb.domain)
        ) {
          const jaroUpper = (minLen / fa.name.length + minLen / fb.name.length + 1) / 3;
          if (minLen > 0 && jaroUpper + Math.min(4, minLen) * 0.1 * (1 - jaroUpper) < NAME_SIM) continue;
        }
        const m = evaluateCompanyPair(fa, fb);
        if (m) compPairs.set(ids[x], ids[y], m);
      }
      yield;
    }
    const contPairs = new PairStore();
    let steps = 0;
    for (const [bucketKey, members] of buckets) {
      if (members.size < 2 || members.size > contactGroupMaxSize(bucketKey)) continue;
      const arr = Array.from(members);
      for (let x = 0; x < arr.length; x++) {
        const kx = contFeats.get(arr[x])!.keys;
        for (let y = x + 1; y < arr.length; y++) {
          // Cada par uma vez só, no grupo de menor chave em comum (sem Set de todos os pares).
          const ky = contFeats.get(arr[y])!.keys;
          let first = bucketKey;
          for (const k of kx) if (k < first && ky.includes(k) && (buckets.get(k)?.size || 0) <= contactGroupMaxSize(k)) first = k;
          if (first !== bucketKey) continue;
          const fx = contFeats.get(arr[x])!;
          const fy = contFeats.get(arr[y])!;
          const m = evaluateContactPair(fx, fy, generalPhoneChecker(contFeats, buckets, arr[x], arr[y], fx, fy));
          if (m) contPairs.set(arr[x], arr[y], m);
          if ((++steps & 4095) === 0) yield;
        }
      }
    }
    // Troca atômica (sem estado pela metade visível às leituras).
    this.resetState();
    for (const [k, v] of compFeats) this.companies.set(k, v);
    for (const [k, v] of contFeats) this.contacts.set(k, v);
    for (const [k, v] of buckets) this.buckets.set(k, v);
    for (const [k, m] of compPairs.matches) {
      const [a, b] = k.split('\u0000');
      this.companyPairs.set(a, b, m);
    }
    for (const [k, m] of contPairs.matches) {
      const [a, b] = k.split('\u0000');
      this.contactPairs.set(a, b, m);
    }
    this.ready = true;
    this.stats.fullBuilds++;
  }
}

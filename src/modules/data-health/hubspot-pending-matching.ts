// ============================================================================
// CCE-5 (15/12/2026) — Painel de empresas pendentes do HubSpot: matching de sugestões.
// Para cada empresa do HubSpot que ficou fora da importação final (sem CNPJ, CNPJ repetido,
// conflito, CNPJ inválido), sugere empresas do STI-hub com nota de semelhança:
//  - nome normalizado (sem acento, sem sufixos societários) com similaridade de trigramas;
//  - mesmo domínio do site;
//  - domínio de e-mail dos contatos que aponta para uma única empresa;
//  - CNPJ igual (só para CNPJ repetido/conflito).
// Candidatas com CNPJ diferente do CNPJ do pendente NUNCA são sugeridas (regra fiscal).
// Funções puras (sem banco): usadas pela API, pelo script de fila e pelos testes.
// ============================================================================
import type { Company, Contact } from '../../db/types';
import { normalizeCorporateDomain } from './validators';

export type HubspotPendingBand = 'ALTA' | 'MEDIA' | 'BAIXA';
export type HubspotPendingSignalType = 'CNPJ' | 'DOMINIO_SITE' | 'DOMINIO_EMAIL' | 'NOME';

export interface HubspotPendingSignal {
  type: HubspotPendingSignalType;
  points: number;
  detail: string;
}

export interface HubspotPendingSuggestion {
  companyId: string;
  companyName: string;
  companyCnpj: string | null;
  companyDomain: string | null;
  companyCity: string | null;
  companyState: string | null;
  score: number;
  band: HubspotPendingBand;
  signals: HubspotPendingSignal[];
  /** true quando o pendente ou a empresa não têm CNPJ: o merge exige confirmMissingCnpj. */
  requiresMissingCnpjConfirmation: boolean;
}

/** Dados mínimos do pendente que o matching usa. */
export interface HubspotPendingMatchInput {
  name: string;
  domain: string | null;
  cnpj: string | null;
  /** E-mails dos contatos associados no HubSpot. */
  contactEmails: string[];
}

export const SUGGESTION_LIMIT_DEFAULT = 3;
export const SUGGESTION_MIN_SCORE = 45;
export const BAND_HIGH_MIN = 85;
export const BAND_MEDIUM_MIN = 65;

/** Domínios que nunca identificam um cliente (a própria Seta). */
export const OWN_EMAIL_DOMAINS = new Set(['setatelecom.com.br', 'stisolucoes.com.br', 'seta.com.br']);

/** CNPJ da própria Seta (STI SOLUCOES EM TI, 09.449.088/0001-06): nunca é sugerida nem recebe merge. */
export const OWN_COMPANY_CNPJS = new Set(['09449088000106']);

/** Sufixos societários e palavras vazias removidos antes da comparação de nomes. */
const NAME_STOP_TOKENS = new Set([
  'ltda', 'limitada', 'me', 'epp', 'eireli', 'mei', 'ss', 'cia', 'inc', 'corp', 'corporation', 'llc', 'ltd',
  'co', 'gmbh', 'plc', 'sa', 'holding', 'participacoes', 'brasil', 'brazil', 'do', 'da', 'de', 'dos', 'das',
  'e', 'the', 'of', 'grupo', 'group',
]);

export function digitsOnly(v: unknown): string {
  return String(v ?? '').replace(/\D+/g, '');
}

/** Texto sem acento, minúsculo, só letras/números e espaços simples (busca sem acento). */
export function foldText(v: unknown): string {
  return String(v ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Nome normalizado: sem acento, sem sufixos societários (LTDA, S.A., S/A, ME, EIRELI...) e sem palavras vazias. */
export function normalizeCompanyNameForMatch(name: unknown): string {
  const tokens = foldText(name).split(' ').filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    // "S.A." / "S/A" / "S A" viram os tokens "s" + "a"
    if (t === 's' && tokens[i + 1] === 'a') {
      i++;
      continue;
    }
    if (NAME_STOP_TOKENS.has(t)) continue;
    out.push(t);
  }
  return out.join(' ');
}

/** Trigramas no estilo pg_trgm (cada palavra com 2 espaços antes e 1 depois). */
export function trigrams(normalized: string): Set<string> {
  const set = new Set<string>();
  for (const word of normalized.split(' ').filter(Boolean)) {
    const padded = '  ' + word + ' ';
    for (let i = 0; i + 3 <= padded.length; i++) set.add(padded.slice(i, i + 3));
  }
  return set;
}

export function trigramSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const ta = trigrams(a);
  const tb = trigrams(b);
  if (!ta.size || !tb.size) return 0;
  let shared = 0;
  for (const t of ta) if (tb.has(t)) shared++;
  return shared / (ta.size + tb.size - shared);
}

/**
 * Similaridade de nomes (0..1): trigramas; quando o nome mais curto (5+ letras) é o INÍCIO do outro
 * palavra por palavra, vale pelo menos 0,75 ("Arklok" x "ARKLOK EQUIPAMENTOS"; "Paulo" x
 * "Universidade de São Paulo" não conta).
 */
export function nameSimilarity(normA: string, normB: string): number {
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;
  let sim = trigramSimilarity(normA, normB);
  const [short, long] = normA.length <= normB.length ? [normA, normB] : [normB, normA];
  if (short.replace(/ /g, '').length >= 5) {
    const st = short.split(' ');
    const lt = long.split(' ');
    if (st.every((t, i) => lt[i] === t)) sim = Math.max(sim, 0.75);
  }
  return sim;
}

/** Domínio normalizado (sem www/protocolo) ou null; provedores gratuitos e a própria Seta => null. */
export function corporateDomainOf(raw: unknown): string | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const r = normalizeCorporateDomain(s);
  if (!r.isValid || !r.domain || r.isFreeProvider) return null;
  if (OWN_EMAIL_DOMAINS.has(r.domain)) return null;
  return r.domain;
}

const TWO_LEVEL_SUFFIXES = new Set(['com.br', 'net.br', 'org.br', 'gov.br', 'ind.br', 'coop.br', 'jus.br', 'edu.br', 'srv.br', 'art.br', 'eng.br', 'co.uk', 'com.ar', 'com.mx']);

/** Domínio registrável (ext.schulergroup.com => schulergroup.com; www.a.com.br => a.com.br). */
export function registrableDomain(domain: string | null): string | null {
  if (!domain) return null;
  const parts = domain.split('.');
  if (parts.length <= 2) return domain;
  const last2 = parts.slice(-2).join('.');
  if (TWO_LEVEL_SUFFIXES.has(last2)) return parts.slice(-3).join('.');
  return last2;
}

export function bandFor(score: number): HubspotPendingBand | null {
  if (score >= BAND_HIGH_MIN) return 'ALTA';
  if (score >= BAND_MEDIUM_MIN) return 'MEDIA';
  if (score >= SUGGESTION_MIN_SCORE) return 'BAIXA';
  return null;
}

function companyDomains(c: Company): string[] {
  const cp = (c.customProperties || {}) as Record<string, unknown>;
  const raw = [c.domain, cp.website, cp.site, cp.email, cp.emailFinanceiro];
  const out = new Set<string>();
  for (const r of raw) {
    if (typeof r !== 'string') continue;
    for (const piece of r.split(/[;,\s]+/)) {
      const d = corporateDomainOf(piece);
      if (d) out.add(d);
    }
  }
  return [...out];
}

/**
 * Índice das empresas do STI-hub para o matching em lote (trigramas invertidos + domínios).
 * Construa uma vez por estado; reutilize para todos os pendentes.
 */
export class CompanyMatchIndex {
  readonly companies: Company[];
  private byId = new Map<string, Company>();
  private norm = new Map<string, string>();
  private triSize = new Map<string, number>();
  private triIndex = new Map<string, string[]>();
  private byCnpj = new Map<string, string[]>();
  private bySiteDomain = new Map<string, Set<string>>();
  private bySiteRoot = new Map<string, Set<string>>();
  /** domínio de e-mail => empresas dos contatos do STI-hub com esse domínio. */
  private byContactEmailDomain = new Map<string, Set<string>>();

  constructor(companies: Company[], contacts: Contact[] = []) {
    this.companies = companies;
    for (const c of companies) {
      this.byId.set(c.id, c);
      const n = normalizeCompanyNameForMatch(c.name);
      this.norm.set(c.id, n);
      const tg = trigrams(n);
      this.triSize.set(c.id, tg.size);
      for (const t of tg) {
        const arr = this.triIndex.get(t);
        if (arr) arr.push(c.id);
        else this.triIndex.set(t, [c.id]);
      }
      const d = digitsOnly(c.cnpj);
      if (d) {
        const arr = this.byCnpj.get(d);
        if (arr) arr.push(c.id);
        else this.byCnpj.set(d, [c.id]);
      }
      for (const dom of companyDomains(c)) {
        add(this.bySiteDomain, dom, c.id);
        const root = registrableDomain(dom);
        if (root) add(this.bySiteRoot, root, c.id);
      }
    }
    for (const ct of contacts) {
      if (!ct.companyId || !this.byId.has(ct.companyId)) continue;
      const d = corporateDomainOf(String(ct.email || '').split('@')[1] || '');
      if (d) add(this.byContactEmailDomain, d, ct.companyId);
    }
  }

  getCompany(id: string): Company | undefined {
    return this.byId.get(id);
  }

  /** Empresa única apontada por um domínio de e-mail (site ou contatos já ligados); null se 0 ou 2+. */
  companyForEmailDomain(domain: string): string | null {
    const ids = new Set<string>([
      ...(this.bySiteDomain.get(domain) || []),
      ...(this.byContactEmailDomain.get(domain) || []),
    ]);
    return ids.size === 1 ? [...ids][0] : null;
  }

  suggest(input: HubspotPendingMatchInput, limit = SUGGESTION_LIMIT_DEFAULT): HubspotPendingSuggestion[] {
    const signals = new Map<string, HubspotPendingSignal[]>();
    const push = (id: string, s: HubspotPendingSignal) => {
      const arr = signals.get(id);
      if (arr) arr.push(s);
      else signals.set(id, [s]);
    };
    const pendingCnpj = digitsOnly(input.cnpj);

    // 1) CNPJ igual (CNPJ repetido / conflito)
    if (pendingCnpj.length === 14) {
      for (const id of this.byCnpj.get(pendingCnpj) || []) push(id, { type: 'CNPJ', points: 100, detail: 'Mesmo CNPJ' });
    }

    // 2) Domínio do site
    const site = corporateDomainOf(input.domain);
    if (site) {
      const exact = this.bySiteDomain.get(site) || new Set<string>();
      for (const id of exact) push(id, { type: 'DOMINIO_SITE', points: 92, detail: 'Mesmo domínio do site (' + site + ')' });
      const root = registrableDomain(site);
      if (root) {
        for (const id of this.bySiteRoot.get(root) || []) {
          if (exact.has(id)) continue;
          push(id, { type: 'DOMINIO_SITE', points: 85, detail: 'Mesmo domínio raiz do site (' + root + ')' });
        }
      }
    }

    // 3) Domínio de e-mail dos contatos que aponta para uma única empresa
    const emailHits = new Map<string, { count: number; domains: Set<string> }>();
    for (const email of input.contactEmails) {
      const d = corporateDomainOf(String(email || '').split('@')[1] || '');
      if (!d) continue;
      const id = this.companyForEmailDomain(d);
      if (!id) continue;
      const h = emailHits.get(id) || { count: 0, domains: new Set<string>() };
      h.count++;
      h.domains.add(d);
      emailHits.set(id, h);
    }
    for (const [id, h] of emailHits) {
      push(id, {
        type: 'DOMINIO_EMAIL',
        points: Math.min(90, 80 + 2 * h.count),
        detail: h.count + ' contato(s) com e-mail @' + [...h.domains].join(', @') + ' apontam para esta empresa',
      });
    }

    // 4) Nome (trigramas via índice invertido)
    const normName = normalizeCompanyNameForMatch(input.name);
    const tg = trigrams(normName);
    if (tg.size) {
      const shared = new Map<string, number>();
      for (const t of tg) for (const id of this.triIndex.get(t) || []) shared.set(id, (shared.get(id) || 0) + 1);
      for (const [id, n] of shared) {
        const jaccard = n / (tg.size + (this.triSize.get(id) || 0) - n);
        // pré-filtro barato; a containment só importa quando há interseção relevante
        if (jaccard < 0.2 && n < 3) continue;
        const sim = nameSimilarity(normName, this.norm.get(id) || '');
        const points = Math.round(sim * 100);
        if (points >= SUGGESTION_MIN_SCORE) {
          push(id, { type: 'NOME', points, detail: 'Nome semelhante (' + points + '%): "' + (this.byId.get(id)?.name || '') + '"' });
        }
      }
    }

    const out: HubspotPendingSuggestion[] = [];
    for (const [id, sigs] of signals) {
      const c = this.byId.get(id);
      if (!c) continue;
      const cCnpj = digitsOnly(c.cnpj);
      // A própria Seta nunca é candidata (CNPJ dela aparece por engano em registros do HubSpot).
      if (OWN_COMPANY_CNPJS.has(cCnpj)) continue;
      // Regra fiscal: CNPJs diferentes nunca são sugeridos (nem mesclados).
      if (pendingCnpj && cCnpj && pendingCnpj !== cCnpj) continue;
      const best = sigs.reduce((m, s) => (s.points > m.points ? s : m), sigs[0]);
      const others = new Set(sigs.filter((s) => s !== best).map((s) => s.type));
      others.delete(best.type);
      const score = Math.min(100, best.points + 4 * others.size);
      const band = bandFor(score);
      if (!band) continue;
      out.push({
        companyId: c.id,
        companyName: c.name,
        companyCnpj: c.cnpj || null,
        companyDomain: c.domain || null,
        companyCity: c.city || null,
        companyState: c.state || null,
        score,
        band,
        signals: sigs.sort((a, b) => b.points - a.points),
        requiresMissingCnpjConfirmation: !pendingCnpj || !cCnpj,
      });
    }
    out.sort((a, b) => b.score - a.score || a.companyName.localeCompare(b.companyName));
    return out.slice(0, Math.max(1, limit));
  }
}

function add(map: Map<string, Set<string>>, key: string, id: string): void {
  const s = map.get(key);
  if (s) s.add(id);
  else map.set(key, new Set([id]));
}

// show license / show license summary / show license right-to-use: features, tipo, estado e Smart.
import type { ParsedFact } from './types';

const KNOWN_LEVEL_RE = /^(lanbase|lanlite|ipbase|ipservices|ipbasek9|ipservicesk9|universalk9|network-essentials|network-advantage|dna-essentials|dna-advantage|securityk9|uck9|datak9|appxk9)$/i;

export function licenseFacts(text: string): { facts: ParsedFact[]; warnings: string[] } {
  const facts: ParsedFact[] = [];
  const warnings: string[] = [];

  // 1) Blocos tradicionais: "Feature: ipservices" seguido de Period left / License Type / License State.
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const fm = lines[i].match(/^[ \t]*(?:Index[ \t]+\d+[ \t]+)?Feature:[ \t]*(\S+)/);
    if (!fm) continue;
    const meta: Record<string, string> = { feature: fm[1] };
    for (let j = i + 1; j < Math.min(lines.length, i + 12); j++) {
      if (/^[ \t]*(?:Index[ \t]+\d+[ \t]+)?Feature:/.test(lines[j])) break;
      const kv = lines[j].match(/^[ \t]*(Period left|License Type|License State|License Count|License Priority)[ \t]*:[ \t]*(.+?)[ \t]*$/);
      if (kv) meta[kv[1].replace(/\s+/g, '').replace(/^./, (c) => c.toLowerCase())] = kv[2];
    }
    facts.push({ factType: 'LICENSE', value: fm[1], rawLine: lines[i].trim(), confidence: 'ALTA', meta });
  }

  // 2) Right-to-use (3850/3650): "Slot#  License name  Type  Count  Period left"
  const rtuHdr = text.search(/^[ \t]*Slot#?[ \t]+License name[ \t]+Type/im);
  if (rtuHdr >= 0) {
    for (const row of text.slice(rtuHdr).split('\n').slice(1)) {
      if (/^\s*-{3,}/.test(row) || !row.trim()) continue;
      const r = row.match(/^[ \t]*(\d+)[ \t]+(\S+)[ \t]+(\S+)[ \t]+(\S+)[ \t]+(.+?)[ \t]*$/);
      if (!r) break;
      facts.push({
        factType: 'LICENSE',
        value: r[2],
        rawLine: row.trim(),
        confidence: KNOWN_LEVEL_RE.test(r[2]) ? 'ALTA' : 'SUSPEITO',
        meta: { slot: r[1], feature: r[2], licenseType: r[3], licenseCount: r[4], periodLeft: r[5] },
      });
    }
  }

  // 3) Nível em uso: "License Level In Use: ipservices" / "License Level: ipservices".
  const lvl = text.match(/^[ \t]*License Level(?: In Use)?[ \t]*:[ \t]*(\S+).*$/im);
  if (lvl) facts.push({ factType: 'LICENSE_LEVEL', value: lvl[1], rawLine: lvl[0].trim(), confidence: KNOWN_LEVEL_RE.test(lvl[1]) ? 'ALTA' : 'SUSPEITO' });

  // 4) Smart Licensing: blocos "Registration:" e "License Authorization:" com "Status: X".
  const reg = text.match(/Registration:\s*\n\s*Status:\s*([A-Z][A-Z _-]*[A-Z])/);
  if (reg) facts.push({ factType: 'SMART_REGISTRATION', value: reg[1].trim(), rawLine: `Registration Status: ${reg[1].trim()}`, confidence: 'ALTA' });
  const auth = text.match(/License Authorization:\s*\n\s*Status:\s*([A-Z][A-Z _-]*[A-Z])/);
  if (auth) facts.push({ factType: 'SMART_AUTHORIZATION', value: auth[1].trim(), rawLine: `License Authorization Status: ${auth[1].trim()}`, confidence: 'ALTA' });

  // 5) show license summary (Smart): "network-advantage   (C9300-48 Network Advantage)   1 IN USE"
  for (const row of lines) {
    const s = row.match(/^[ \t]*([a-z][a-z0-9_-]+)[ \t]+\(([^)]*)\)[ \t]+(\d+)[ \t]+(IN USE|NOT IN USE|AUTHORIZED|NOT AUTHORIZED|EVAL[A-Z ]*)[ \t]*$/);
    if (s) facts.push({ factType: 'LICENSE', value: s[1], rawLine: row.trim(), confidence: 'ALTA', meta: { feature: s[1], descr: s[2], licenseCount: s[3], licenseState: s[4] } });
  }

  if (!facts.length) warnings.push('Nenhuma licença reconhecida na saída.');
  return { facts, warnings };
}

/** Nível de licença "em uso" derivado dos fatos (só ALTA); null se não der para afirmar. */
export function activeLicenseLevel(facts: ParsedFact[]): string | null {
  const lvl = facts.find((f) => f.factType === 'LICENSE_LEVEL' && f.confidence === 'ALTA');
  if (lvl) return lvl.value;
  const inUse = facts.find(
    (f) =>
      f.factType === 'LICENSE' &&
      f.confidence === 'ALTA' &&
      /in use|active/i.test(`${f.meta?.licenseState || ''}`) &&
      KNOWN_LEVEL_RE.test(f.value)
  );
  return inUse ? inUse.value : null;
}

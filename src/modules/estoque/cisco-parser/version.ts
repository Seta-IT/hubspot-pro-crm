// show version: versão do IOS/IOS-XE/NX-OS/ASA, imagem, modelo, serial, nível de licença e stack.
import { isValidCiscoSerial } from './sanitize';
import type { ParsedFact } from './types';

interface VersionPattern {
  family: 'IOS-XE' | 'IOS' | 'NX-OS' | 'ASA';
  re: RegExp;
}

// Ordem importa: IOS-XE antes do IOS clássico (o 16.x imprime as duas linhas).
const VERSION_PATTERNS: VersionPattern[] = [
  { family: 'IOS-XE', re: /^.*Cisco IOS[- ]XE Software,[ \t]*Version[ \t]+([^\s,]+).*$/m },
  { family: 'ASA', re: /^.*Cisco Adaptive Security Appliance Software Version[ \t]+([^\s,]+).*$/m },
  { family: 'NX-OS', re: /^.*\bNXOS:[ \t]*version[ \t]+([^\s,]+).*$/m },
  { family: 'NX-OS', re: /^[ \t]*system:[ \t]*version[ \t]+([^\s,]+).*$/m },
  { family: 'IOS', re: /^.*Cisco IOS Software.*?,[ \t]*Version[ \t]+([^\s,]+).*$/m },
];

/** Versão plausível: começa com dígito e só tem caracteres de versão Cisco. */
const VERSION_VALUE_RE = /^\d+[0-9A-Za-z.()_-]*$/;

function lineOf(m: RegExpMatchArray): string {
  return m[0].trim();
}

export function versionFacts(text: string): { facts: ParsedFact[]; warnings: string[] } {
  const facts: ParsedFact[] = [];
  const warnings: string[] = [];

  for (const p of VERSION_PATTERNS) {
    const m = text.match(p.re);
    if (!m) continue;
    const v = m[1].trim();
    const ok = VERSION_VALUE_RE.test(v);
    facts.push({ factType: 'OS_VERSION', value: v, rawLine: lineOf(m), confidence: ok ? 'ALTA' : 'SUSPEITO', meta: { family: p.family } });
    facts.push({ factType: 'OS_FAMILY', value: p.family, rawLine: lineOf(m), confidence: 'ALTA' });
    break;
  }

  const image = text.match(/^.*System image file is[ \t]+"([^"]+)".*$/m);
  if (image) facts.push({ factType: 'IMAGE', value: image[1], rawLine: lineOf(image), confidence: 'ALTA' });

  const model = text.match(/^[ \t]*Model [Nn]umber[ \t]*:[ \t]*(\S+)[ \t]*$/m);
  if (model) facts.push({ factType: 'MODEL', value: model[1], rawLine: lineOf(model), confidence: 'ALTA' });

  const serial = text.match(/^[ \t]*System [Ss]erial [Nn]umber[ \t]*:[ \t]*(\S+)[ \t]*$/m) || text.match(/^.*Processor board ID[ \t]+(\S+).*$/m);
  if (serial) {
    const s = serial[1].replace(/[.,;]+$/, '');
    const ok = isValidCiscoSerial(s);
    if (!ok) warnings.push('Serial do show version fora do padrão Cisco: marcado como suspeito.');
    facts.push({ factType: 'SERIAL', value: s, rawLine: lineOf(serial), confidence: ok ? 'ALTA' : 'SUSPEITO' });
  }

  const lic = text.match(/^[ \t]*License Level[ \t]*:[ \t]*(\S+).*$/m);
  if (lic) facts.push({ factType: 'LICENSE_LEVEL', value: lic[1], rawLine: lineOf(lic), confidence: 'ALTA' });

  const uptime = text.match(/^[ \t]*(\S+)[ \t]+uptime is[ \t]+(.+)$/m);
  if (uptime) facts.push({ factType: 'UPTIME', value: uptime[2].trim(), rawLine: lineOf(uptime), confidence: 'ALTA', meta: { hostname: uptime[1] } });

  // Tabela de stack: "Switch Ports Model SW Version SW Image [Mode]"
  const hdr = text.search(/^[ \t]*Switch[ \t]+Ports[ \t]+Model[ \t]+SW Version[ \t]+SW Image/m);
  if (hdr >= 0) {
    const rows = text.slice(hdr).split('\n').slice(1);
    for (const row of rows) {
      if (/^\s*-{3,}/.test(row)) continue;
      const r = row.match(/^[ \t]*(\*?)[ \t]*(\d+)[ \t]+(\d+)[ \t]+(\S+)[ \t]+(\S+)[ \t]+(\S+)(?:[ \t]+(\S+))?[ \t]*$/);
      if (!r) {
        if (row.trim()) break;
        continue;
      }
      facts.push({
        factType: 'STACK_MEMBER',
        value: r[4],
        rawLine: row.trim(),
        confidence: VERSION_VALUE_RE.test(r[5]) ? 'ALTA' : 'SUSPEITO',
        meta: { member: r[2], ports: r[3], swVersion: r[5], swImage: r[6], mode: r[7] || '', active: r[1] ? 'true' : 'false' },
      });
    }
  }

  if (!facts.some((f) => f.factType === 'OS_VERSION')) warnings.push('Versão de IOS/firmware não reconhecida no show version.');
  return { facts, warnings };
}

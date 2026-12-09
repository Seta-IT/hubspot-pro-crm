// show inventory: PID, VID e SN do chassi e de cada componente (fonte, NM, SFP, stack, fan).
import { isValidCiscoSerial } from './sanitize';
import type { ParsedFact, ParsedFactType } from './types';

export interface InventoryEntry {
  name: string;
  descr: string;
  pid: string;
  vid: string;
  serial: string;
  rawLine: string;
}

const ENTRY_RE =
  /NAME:[ \t]*"([^"\n]*)"[ \t]*,[ \t]*DESCR:[ \t]*"([^"\n]*)"[ \t]*\n[ \t]*(PID:[ \t]*([^,\n]*?)[ \t]*,[ \t]*VID:[ \t]*([^,\n]*?)[ \t]*,[ \t]*SN:[ \t]*([^\n]*?))[ \t]*$/gm;

const EMPTY = new Set(['', 'N/A', 'NA', 'UNKNOWN', '-']);
const clean = (v: string | undefined) => {
  const s = String(v ?? '').trim();
  return EMPTY.has(s.toUpperCase()) ? '' : s;
};

export function parseInventoryEntries(text: string): InventoryEntry[] {
  const out: InventoryEntry[] = [];
  ENTRY_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = ENTRY_RE.exec(text))) {
    out.push({
      name: m[1].trim(),
      descr: m[2].trim(),
      pid: clean(m[4]),
      vid: clean(m[5]),
      serial: clean(m[6]),
      rawLine: m[3].trim(),
    });
  }
  return out;
}

export type ComponentClass = 'CHASSIS' | 'PSU' | 'MODULE' | 'TRANSCEIVER' | 'STACK_CABLE' | 'FAN' | 'COMPONENT';

export function classifyInventoryEntry(e: Pick<InventoryEntry, 'name' | 'descr' | 'pid'>): ComponentClass {
  const pid = e.pid.toUpperCase();
  const txt = `${e.name} ${e.descr}`;
  if (/^PWR-|^C3KX-PWR|^PWR\b/.test(pid) || /power supply/i.test(txt)) return 'PSU';
  if (/^(GLC|SFP|QSFP|XFP|CVR|X2|DWDM|CWDM|ONS-SI)-/.test(pid) || /\b(SFP|GBIC|transceiver|QSFP)\b/i.test(txt)) return 'TRANSCEIVER';
  if (/^STACK-|^CAB-SPWR|^CAB-STK/.test(pid) || /stack(ing)? cable|stackpower/i.test(txt)) return 'STACK_CABLE';
  if (/^FAN|-FAN/.test(pid) || /\bfan\b/i.test(txt)) return 'FAN';
  if (/-NM-|^NIM-|^EHWIC|^HWIC|^VWIC|^NM-|^C\d+-NM/.test(pid) || /network module|uplink module/i.test(txt)) return 'MODULE';
  if (/^(Switch|Chassis|Stack)\s*\d*$/i.test(e.name) || /^\d+$/.test(e.name) || /chassis/i.test(txt)) return 'CHASSIS';
  return 'COMPONENT';
}

const CLASS_FACT: Record<Exclude<ComponentClass, 'CHASSIS'>, ParsedFactType> = {
  PSU: 'PSU',
  MODULE: 'MODULE',
  TRANSCEIVER: 'TRANSCEIVER',
  STACK_CABLE: 'STACK_CABLE',
  FAN: 'FAN',
  COMPONENT: 'COMPONENT',
};

export function inventoryFacts(text: string): { facts: ParsedFact[]; warnings: string[] } {
  const entries = parseInventoryEntries(text);
  const facts: ParsedFact[] = [];
  const warnings: string[] = [];
  let chassisSeen = 0;
  for (const e of entries) {
    const cls = classifyInventoryEntry(e);
    const serialOk = e.serial ? isValidCiscoSerial(e.serial) : false;
    if (e.serial && !serialOk) warnings.push(`Serial fora do padrão Cisco em "${e.name}": marcado como suspeito.`);
    if (cls === 'CHASSIS') {
      chassisSeen += 1;
      // Só o primeiro chassi vira dado da ficha; membros extras de stack ficam como componente.
      const primary = chassisSeen === 1;
      if (e.pid) facts.push({ factType: primary ? 'PID' : 'COMPONENT', value: e.pid, rawLine: e.rawLine, confidence: 'ALTA', meta: { slot: e.name, descr: e.descr, vid: e.vid, serial: e.serial } });
      if (primary && e.vid) facts.push({ factType: 'VID', value: e.vid, rawLine: e.rawLine, confidence: 'ALTA' });
      if (primary && e.serial) facts.push({ factType: 'SERIAL', value: e.serial, rawLine: e.rawLine, confidence: serialOk ? 'ALTA' : 'SUSPEITO' });
      continue;
    }
    if (!e.pid) continue;
    facts.push({
      factType: CLASS_FACT[cls],
      value: e.pid,
      rawLine: e.rawLine,
      confidence: !e.serial || serialOk ? 'ALTA' : 'SUSPEITO',
      meta: { slot: e.name, descr: e.descr, vid: e.vid, serial: e.serial },
    });
  }
  if (entries.length > 0 && chassisSeen === 0) warnings.push('Nenhum chassi identificado no show inventory.');
  return { facts, warnings };
}

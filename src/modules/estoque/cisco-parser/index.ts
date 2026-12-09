// Parser Cisco (show inventory / show version / show license). Determinístico, em regex, sem rede.
// Nunca "chuta" valor: o que não reconhece vira PARSE_FALHOU/aviso para revisão humana.
import { inventoryFacts } from './inventory';
import { licenseFacts } from './license';
import { sanitizeCiscoOutput, type SanitizedOutput } from './sanitize';
import { CISCO_PARSER_VERSION, CiscoParserInputError, isCiscoCommandKind, type CiscoCommandKind, type CiscoParseResult } from './types';
import { versionFacts } from './version';

export * from './types';
export * from './sanitize';
export { parseInventoryEntries, classifyInventoryEntry, inventoryFacts } from './inventory';
export { versionFacts } from './version';
export { licenseFacts, activeLicenseLevel } from './license';

/** Parse de texto já higienizado. */
export function parseCiscoOutput(kind: CiscoCommandKind, sanitizedText: string): CiscoParseResult {
  if (!isCiscoCommandKind(kind)) throw new CiscoParserInputError('INVALID_KIND', 'Tipo de comando não suportado.');
  const { facts, warnings } =
    kind === 'SHOW_INVENTORY' ? inventoryFacts(sanitizedText) : kind === 'SHOW_VERSION' ? versionFacts(sanitizedText) : licenseFacts(sanitizedText);
  const hasAlta = facts.some((f) => f.confidence === 'ALTA');
  const hasSuspeito = facts.some((f) => f.confidence === 'SUSPEITO');
  const status = !facts.length || !hasAlta ? 'PARSE_FALHOU' : hasSuspeito || warnings.length ? 'PARCIAL' : 'OK';
  return { kind, status, parserVersion: CISCO_PARSER_VERSION, facts, warnings };
}

/** Higieniza (recusa running-config, remove linhas com segredo) e parseia. */
export function sanitizeAndParseCiscoOutput(kind: CiscoCommandKind, raw: unknown): { sanitized: SanitizedOutput; result: CiscoParseResult } {
  if (!isCiscoCommandKind(kind)) throw new CiscoParserInputError('INVALID_KIND', 'Tipo de comando não suportado.');
  const sanitized = sanitizeCiscoOutput(raw);
  return { sanitized, result: parseCiscoOutput(kind, sanitized.text) };
}

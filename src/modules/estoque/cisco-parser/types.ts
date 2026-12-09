// Tipos do parser determinístico (regex, sem IA) das saídas Cisco anexadas à ficha da unidade.
export const CISCO_PARSER_VERSION = 'cisco-regex-1.0.0';

export const CISCO_COMMAND_KINDS = ['SHOW_INVENTORY', 'SHOW_VERSION', 'SHOW_LICENSE'] as const;
export type CiscoCommandKind = (typeof CISCO_COMMAND_KINDS)[number];

export function isCiscoCommandKind(v: unknown): v is CiscoCommandKind {
  return typeof v === 'string' && (CISCO_COMMAND_KINDS as readonly string[]).includes(v);
}

export type ParsedFactType =
  | 'SERIAL'
  | 'PID'
  | 'VID'
  | 'MODEL'
  | 'OS_VERSION'
  | 'OS_FAMILY'
  | 'IMAGE'
  | 'LICENSE'
  | 'LICENSE_LEVEL'
  | 'SMART_REGISTRATION'
  | 'SMART_AUTHORIZATION'
  | 'MODULE'
  | 'PSU'
  | 'TRANSCEIVER'
  | 'STACK_CABLE'
  | 'FAN'
  | 'COMPONENT'
  | 'STACK_MEMBER'
  | 'UPTIME';

/** ALTA = padrão reconhecido e validado; SUSPEITO = reconhecido, mas não passa na validação (não grava na ficha). */
export type ParsedFactConfidence = 'ALTA' | 'SUSPEITO';

export interface ParsedFact {
  factType: ParsedFactType;
  value: string;
  /** Linha crua de onde o valor saiu (já higienizada). */
  rawLine: string;
  confidence: ParsedFactConfidence;
  meta?: Record<string, string>;
}

export type ParseStatus = 'OK' | 'PARCIAL' | 'PARSE_FALHOU';

export interface CiscoParseResult {
  kind: CiscoCommandKind;
  status: ParseStatus;
  parserVersion: string;
  facts: ParsedFact[];
  warnings: string[];
}

export class CiscoParserInputError extends Error {
  constructor(
    public readonly code: 'EMPTY' | 'TOO_LARGE' | 'BINARY' | 'RUNNING_CONFIG_REJECTED' | 'INVALID_KIND',
    message: string
  ) {
    super(message);
  }
}

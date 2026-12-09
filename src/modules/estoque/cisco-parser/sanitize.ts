// Higienização das saídas de comando ANTES de parsear/gravar: aceita só show inventory/version/
// license; recusa running-config e remove linhas que possam carregar segredo.
import { createHash } from 'node:crypto';
import { CiscoParserInputError } from './types';

/** Limite por saída colada/enviada (texto). show tech não é aceito. */
export const CISCO_OUTPUT_MAX_BYTES = 256 * 1024;

const SECRET_LINE =
  /(password|passwd|secret|community|key-string|pre-shared|pre_shared|psk|private[- ]key|enable\s+secret|snmp-server\s+(user|community)|tacacs|radius-server\s+key|\btoken\b|\bkey\s+\d+\s+\S+)/i;

const RUNNING_CONFIG_MARKERS = [
  /^\s*Building configuration\.\.\./m,
  /^\s*Current configuration\s*:\s*\d+\s+bytes/m,
  /^\s*!\s*Last configuration change/m,
  /^\s*startup-config/m,
];

export const REDACTED_LINE = '[linha removida: possível segredo]';

export interface SanitizedOutput {
  text: string;
  redactedLines: number;
  sha256: string;
  sizeBytes: number;
}

export function sanitizeCiscoOutput(raw: unknown): SanitizedOutput {
  if (typeof raw !== 'string' || !raw.trim()) throw new CiscoParserInputError('EMPTY', 'Saída do comando vazia.');
  const sizeBytes = Buffer.byteLength(raw, 'utf8');
  if (sizeBytes > CISCO_OUTPUT_MAX_BYTES) {
    throw new CiscoParserInputError('TOO_LARGE', `Saída acima de ${CISCO_OUTPUT_MAX_BYTES / 1024} KB.`);
  }
  // eslint-disable-next-line no-control-regex
  if (/\u0000/.test(raw)) throw new CiscoParserInputError('BINARY', 'Arquivo binário não é aceito; cole o texto do comando.');
  if (RUNNING_CONFIG_MARKERS.some((re) => re.test(raw))) {
    throw new CiscoParserInputError(
      'RUNNING_CONFIG_REJECTED',
      'Saída de running/startup-config não é aceita (pode conter senhas). Envie só show inventory, show version ou show license.'
    );
  }
  let redactedLines = 0;
  const text = raw
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => {
      if (SECRET_LINE.test(line)) {
        redactedLines += 1;
        return REDACTED_LINE;
      }
      return line.replace(/\s+$/, '');
    })
    .join('\n');
  // Hash do original: prova de integridade do arquivo recebido (o original não é gravado).
  const sha256 = createHash('sha256').update(raw, 'utf8').digest('hex');
  return { text, redactedLines, sha256, sizeBytes };
}

/** Serial Cisco: 11 caracteres, 3 letras + 4 dígitos + 4 alfanuméricos (ex.: FOC1234X0AB). */
export const CISCO_SERIAL_RE = /^[A-Z]{3}\d{4}[A-Z0-9]{4}$/;

export function isValidCiscoSerial(v: string): boolean {
  return CISCO_SERIAL_RE.test(v);
}

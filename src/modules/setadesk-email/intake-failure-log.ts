// Log de uma linha do poll de entrada de e-mail (GET/POST /api/tickets/email-intake/poll).
// So codigo de erro (cfg.code, SetaDeskGraphError.code ou EMAIL_INTAKE_FAILED + classe).
// Nunca mensagem de excecao, env ou segredo.
import { SetaDeskGraphError } from './graph-app-client';

export const EMAIL_INTAKE_FAILED_CODE = 'EMAIL_INTAKE_FAILED';
const CODE_RE = /^[A-Za-z0-9._-]{1,120}$/;

export type EmailIntakeFailureLog = {
  event: typeof EMAIL_INTAKE_FAILED_CODE;
  code: string;
  errorClass?: string;
};

function safeCode(value: unknown): string | null {
  return typeof value === 'string' && CODE_RE.test(value) ? value : null;
}

export function emailIntakeFailureLogPayload(input: {
  cfgCode?: string;
  err?: unknown;
}): EmailIntakeFailureLog {
  const fromCfg = safeCode(input.cfgCode);
  if (fromCfg) return { event: EMAIL_INTAKE_FAILED_CODE, code: fromCfg };
  const err = input.err;
  if (err instanceof SetaDeskGraphError) {
    const code = safeCode(err.code);
    if (code) return { event: EMAIL_INTAKE_FAILED_CODE, code };
  }
  const rawName =
    err && typeof err === 'object' && typeof (err as { name?: unknown }).name === 'string'
      ? String((err as { name: string }).name)
      : 'Error';
  return {
    event: EMAIL_INTAKE_FAILED_CODE,
    code: EMAIL_INTAKE_FAILED_CODE,
    errorClass: safeCode(rawName) || 'Error',
  };
}

export function logEmailIntakeFailure(input: { cfgCode?: string; err?: unknown }): void {
  console.error(JSON.stringify(emailIntakeFailureLogPayload(input)));
}

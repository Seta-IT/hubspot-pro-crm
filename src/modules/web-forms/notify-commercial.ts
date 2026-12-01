import { escapeHtml } from '../email/email-html';

export const COMMERCIAL_NOTIFY_EMAIL = 'comercial@setatelecom.com.br';

export interface FormLeadNotification {
  formName: string;
  formId: string;
  email: string;
  firstName: string;
  lastName?: string;
  phone?: string;
  companyName?: string;
  message?: string;
  values: Record<string, string>;
}

export interface FormNotificationResult {
  sent: boolean;
  skipped: boolean;
  reason?: string;
  to: string;
  subject: string;
}

export type FormNotificationSender = (input: {
  to: string[];
  subject: string;
  html: string;
  text: string;
}) => Promise<void>;

export function buildCommercialFormNotification(lead: FormLeadNotification): {
  to: string;
  subject: string;
  html: string;
  text: string;
} {
  const name = `${lead.firstName} ${lead.lastName || ''}`.trim() || 'Visitante';
  const subject = `Novo lead no formulário: ${lead.formName}`;
  const lines = [
    `Formulário: ${lead.formName} (${lead.formId})`,
    `Nome: ${name}`,
    `E-mail: ${lead.email}`,
    lead.phone ? `Telefone: ${lead.phone}` : '',
    lead.companyName ? `Empresa: ${lead.companyName}` : '',
    lead.message ? `Mensagem: ${lead.message}` : '',
  ].filter(Boolean);
  const text = lines.join('\n');
  const rows = lines
    .map((l) => `<li>${escapeHtml(l)}</li>`)
    .join('');
  const html = `<p>Um novo preenchimento chegou pelo site.</p><ul>${rows}</ul>`;
  return { to: COMMERCIAL_NOTIFY_EMAIL, subject, html, text };
}

/**
 * Notifica o comercial. Em teste, ou sem remetente, só monta o conteúdo e não envia
 * (nunca dispara e-mail real na suíte).
 */
export async function notifyCommercialOfFormSubmission(
  lead: FormLeadNotification,
  deps: { send?: FormNotificationSender; env?: NodeJS.ProcessEnv } = {}
): Promise<FormNotificationResult> {
  const msg = buildCommercialFormNotification(lead);
  const env = deps.env || process.env;
  if (env.NODE_ENV === 'test' && !deps.send) {
    return { sent: false, skipped: true, reason: 'TEST_SKIPPED', to: msg.to, subject: msg.subject };
  }
  if (!deps.send) {
    return { sent: false, skipped: true, reason: 'NO_SENDER', to: msg.to, subject: msg.subject };
  }
  await deps.send({ to: [msg.to], subject: msg.subject, html: msg.html, text: msg.text });
  return { sent: true, skipped: false, to: msg.to, subject: msg.subject };
}

// OS: e-mail "Enviar ao cliente". Destinatario pre-preenchido (editavel no composer), PDF da OS
// anexado no servidor na hora do envio (attachServiceOrderId; nunca armazenado) e registro
// ENVIADA no historico da OS.
import type { Company, Contact, ErpRentalContract, ErpServiceOrder } from '../../db/types';
import type { ClientEmailInitialPayload } from '../components/ClientEmailComposerModal';
import { serviceOrderRecipientEmails } from '../../modules/erp/service-order-items';

export function buildServiceOrderEmailPayload(
  os: ErpServiceOrder,
  ctx: { contacts?: Contact[]; contracts?: ErpRentalContract[]; companies?: Company[]; senderName?: string } = {}
): ClientEmailInitialPayload {
  const emails = serviceOrderRecipientEmails(os, ctx);
  const contact = os.companyId
    ? (ctx.contacts || []).find((c) => c.companyId === os.companyId && emails.includes(String(c.email || '').toLowerCase()))
    : undefined;
  const contactName = contact ? `${contact.firstName || ''} ${contact.lastName || ''}`.trim() : '';
  const period = os.measurementPeriodStart && os.measurementPeriodEnd ? ` referente ao período de ${os.measurementPeriodStart} a ${os.measurementPeriodEnd}` : '';
  const body = [
    `Olá${contactName ? ` ${contactName.split(' ')[0]}` : ''},`,
    '',
    `Segue em anexo a Ordem de Serviço nº ${os.code}${os.serviceType ? ` (${os.serviceType})` : ''}${period}.`,
    '',
    'Qualquer dúvida, estamos à disposição.',
    '',
    'Atenciosamente,',
    ctx.senderName || 'Equipe Seta Telecom',
  ].join('\n');
  return {
    docType: 'TICKET_REPLY',
    recipientEmail: emails.join(', '),
    recipientName: contactName || os.companyName,
    companyName: os.companyName,
    companyCnpj: os.companyCnpj,
    companyId: os.companyId || null,
    contactId: contact?.id || null,
    documentCode: os.code,
    amountBrl: Number(os.totalAmount) || 0,
    serviceOrderId: os.id,
    serviceOrderCode: os.code,
    customSubject: `Ordem de Serviço nº ${os.code} - Seta Telecom`,
    customBody: body,
  };
}

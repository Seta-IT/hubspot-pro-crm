import type { WebForm } from '../../db/types';

/** formId do HubSpot usado hoje no site institucional (portal 4369067). */
export const SITE_CONTACT_HUBSPOT_FORM_ID = 'f6d4dd2b-1ed7-4afb-baec-dd8f1c7ff33d';
export const SITE_CONTACT_FORM_ID = 'form-site-contato';
export const SITE_CONTACT_FORM_SLUG = 'solicitar-orcamento';

export const SITE_CONTACT_LGPD_TEXT =
  'Autorizo o tratamento dos meus dados pela Seta Telecom LTDA para contato comercial e envio de conteúdos técnicos, com direito de gerenciar preferências ou descadastrar a qualquer momento.';

export const SITE_CONTACT_MOTIVO_OPTIONS = [
  'Locação',
  'Soluções de backup',
  'NOC / SOC',
  'Vendas',
  'Suporte Técnico',
  'Outros',
] as const;

export function buildSiteContactWebForm(nowIso: string): WebForm {
  return {
    id: SITE_CONTACT_FORM_ID,
    name: 'Solicitar Orçamento — Site Seta Telecom',
    slug: SITE_CONTACT_FORM_SLUG,
    title: 'Solicite uma proposta',
    description:
      'Formulário do site institucional setatelecom.com.br (equivalente ao HubSpot f6d4dd2b-1ed7-4afb-baec-dd8f1c7ff33d).',
    targetType: 'LEAD_CAPTURE',
    fields: [
      { name: 'firstName', label: 'Nome Completo', type: 'TEXT', required: true, placeholder: 'Nome Completo' },
      { name: 'companyName', label: 'Empresa', type: 'COMPANY', required: false, placeholder: 'Nome da Empresa' },
      { name: 'email', label: 'E-mail Corporativo', type: 'EMAIL', required: true, placeholder: 'E-mail Corporativo' },
      { name: 'phone', label: 'Telefone', type: 'PHONE', required: true, placeholder: 'Telefone' },
      {
        name: 'motivo',
        label: 'Motivo',
        type: 'SELECT',
        required: true,
        options: [...SITE_CONTACT_MOTIVO_OPTIONS],
      },
      { name: 'message', label: 'Mensagem', type: 'TEXTAREA', required: false, placeholder: 'Mensagem' },
      { name: 'lgpdConsent', label: 'Consentimento LGPD', type: 'LGPD_CONSENT', required: true },
    ],
    submitButtonText: 'Enviar',
    redirectUrl: 'https://setatelecom.com.br/blog/',
    lifecycleStageOnSubmit: 'MQL',
    autoCreateDeal: false,
    autoCreateTicket: false,
    viewsCount: 0,
    submissionsCount: 0,
    conversionRate: 0,
    requireLgpdConsent: true,
    lgpdConsentText: SITE_CONTACT_LGPD_TEXT,
    externalHubSpotFormId: SITE_CONTACT_HUBSPOT_FORM_ID,
    isActive: true,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

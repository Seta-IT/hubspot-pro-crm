// ============================================================================
// STI-hub — Leitura dos arquivos anexados em e-mails enviados (17/12/2026).
//   GET /api/communications/attachments?ticketId=|contactId=|companyId=|dealId=|
//       proposalId=|invoiceId=|contractId=|serviceOrderId=   -> lista (sem conteúdo)
//   GET /api/communications/attachments/:id                  -> arquivo (base64)
// Sessão com 2FA obrigatória. O acesso segue o registro: Chamados para chamado,
// CRM + carteira para contato/empresa/negócio, ERP para proposta/fatura/contrato/OS.
// Quem enviou sempre pode baixar o próprio arquivo. Fora do acesso: 404 (não revela).
// ============================================================================
import {
  SENT_ATTACHMENT_LINK_KEYS,
  cleanLinkId,
  isSentAttachmentId,
  type SentAttachmentLinks,
  type SentAttachmentMeta,
  type SentAttachmentStore,
} from '../modules/email/sent-attachments-store';

type ApiResponse = { status: number; body: unknown; headers?: Record<string, string> };

export interface SentAttachmentRouteDeps {
  store: SentAttachmentStore;
  /** E-mail da sessão autenticada com 2FA, ou null. */
  sessionEmail: () => string | null;
  /** A sessão enxerga este registro? */
  canAccessLink: (key: keyof SentAttachmentLinks, id: string) => boolean;
}

const BASE = '/api/communications/attachments';
const NO_STORE = { 'Cache-Control': 'no-store' };

export function isSentAttachmentRoute(cleanPath: string): boolean {
  return cleanPath === BASE || cleanPath.startsWith(`${BASE}/`);
}

/** Forma pública (sem hash e sem conteúdo) devolvida às telas. */
export function sentAttachmentSummary(m: SentAttachmentMeta) {
  return {
    id: m.id,
    filename: m.filename,
    contentType: m.contentType,
    sizeBytes: m.sizeBytes,
    sentAt: m.sentAt,
    sentBy: m.sentBy,
    subject: m.subject,
    emailRef: m.emailRef,
    module: m.module,
  };
}

function notFound(): ApiResponse {
  return { status: 404, body: { error: 'Anexo não encontrado.', code: 'SENT_ATTACHMENT_NOT_FOUND' }, headers: NO_STORE };
}

export function canReadSentAttachment(deps: SentAttachmentRouteDeps, meta: SentAttachmentMeta, email: string): boolean {
  if (meta.sentBy && meta.sentBy === email.toLowerCase()) return true;
  return SENT_ATTACHMENT_LINK_KEYS.some((k) => {
    const id = meta[k];
    return Boolean(id) && deps.canAccessLink(k, String(id));
  });
}

export async function handleSentAttachmentRoute(
  deps: SentAttachmentRouteDeps,
  method: string,
  cleanPath: string,
  query: Record<string, string | undefined>
): Promise<ApiResponse> {
  if (String(method).toUpperCase() !== 'GET') {
    return { status: 405, body: { error: 'Método não permitido.', code: 'METHOD_NOT_ALLOWED' }, headers: NO_STORE };
  }
  const email = deps.sessionEmail();
  if (!email) {
    return {
      status: 401,
      body: { error: 'Acesso não autorizado. Autenticação corporativa STI-hub + MFA 2FA obrigatória.', code: 'MFA_AUTH_REQUIRED' },
      headers: NO_STORE,
    };
  }

  if (cleanPath === BASE) {
    const key = SENT_ATTACHMENT_LINK_KEYS.find((k) => query[k] != null && String(query[k]).trim() !== '');
    const id = key ? cleanLinkId(query[key]) : null;
    if (!key || !id) {
      return {
        status: 400,
        body: { error: 'Informe o registro (chamado, contato, empresa, negócio, proposta, fatura, contrato ou OS).', code: 'SENT_ATTACHMENT_LINK_REQUIRED' },
        headers: NO_STORE,
      };
    }
    if (!deps.canAccessLink(key, id)) return { status: 200, body: { data: [], total: 0 }, headers: NO_STORE };
    const list = await deps.store.listByLink(key, id, 200);
    const data = list.map(sentAttachmentSummary);
    return { status: 200, body: { data, total: data.length }, headers: NO_STORE };
  }

  let id = '';
  try {
    id = decodeURIComponent(cleanPath.slice(BASE.length + 1));
  } catch {
    return notFound();
  }
  if (!isSentAttachmentId(id)) return notFound();
  const rec = await deps.store.get(id);
  if (!rec || !canReadSentAttachment(deps, rec, email)) return notFound();
  return {
    status: 200,
    body: { data: { ...sentAttachmentSummary(rec), contentBase64: rec.contentBase64 } },
    headers: NO_STORE,
  };
}

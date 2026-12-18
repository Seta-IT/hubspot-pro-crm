// Cliente do e-mail individual do CRM (navegador). Tudo passa pelas rotas /api/mailbox/*
// com a sessao do usuario; nenhum token da Microsoft chega ao navegador.

export interface MailboxAccountView {
  id: string;
  mailboxAddress: string;
  displayName: string;
  status: 'ATIVADO' | 'RECONECTAR';
  createdAt: string;
  lastSyncAt: string | null;
}

export interface MailboxStatusView {
  enabled: boolean;
  message: string | null;
  accounts: MailboxAccountView[];
  signature: string;
  canManageNeverLog: boolean;
}

export interface TimelineEmailView {
  id: string;
  ownerEmail: string | null;
  conversationId: string | null;
  direction: 'ENVIADO' | 'RECEBIDO';
  source: 'STI_HUB' | 'OUTLOOK' | 'HUBSPOT';
  fromAddress: string;
  fromName: string;
  to: string[];
  cc: string[];
  subject: string;
  bodyPreview: string;
  occurredAt: string;
  contactId: string | null;
  companyId: string | null;
  dealId: string | null;
  openCount: number;
  clickCount: number;
  lastOpenedAt: string | null;
  lastClickedAt: string | null;
  tracked: boolean;
  attachmentNames?: string[];
}

export interface EmailRecordRef {
  contactId?: string | null;
  companyId?: string | null;
  dealId?: string | null;
}

export const GENERIC_ERROR = 'Não foi possível concluir agora. Tente novamente em instantes.';
/** Servidor ocupado ou fora do ar (429/502/503/504 da plataforma, sem JSON do STI-hub). */
export const BUSY_ERROR = 'O STI-hub está sobrecarregado neste momento. Tente novamente em instantes.';
/** Status da caixa não pôde ser lido: não dá para afirmar que a caixa está desconectada. */
export const MAILBOX_STATUS_UNKNOWN =
  'Não foi possível verificar sua caixa do Outlook agora. Isso não quer dizer que ela esteja desconectada.';

const TRANSIENT_STATUS = new Set([429, 502, 503, 504]);
/** Esperas entre tentativas das leituras (GET) quando o servidor está ocupado. */
export const MAILBOX_GET_RETRY_DELAYS_MS = [800, 2000];

export function isTransientHttpStatus(status: number): boolean {
  return TRANSIENT_STATUS.has(status);
}

/** Mensagem de erro de uma resposta não-ok: a do STI-hub quando vier em JSON; senão, por status. */
export function mailboxErrorMessage(status: number, json: unknown): string {
  const err = json && typeof json === 'object' ? (json as { error?: unknown }).error : undefined;
  if (typeof err === 'string' && err.trim()) return err;
  if (isTransientHttpStatus(status) || status === 0) return BUSY_ERROR;
  return GENERIC_ERROR;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function mailboxApi<T = unknown>(
  path: string,
  init?: { method?: string; body?: unknown; retryDelaysMs?: number[] }
): Promise<{ ok: boolean; data: T | null; error: string | null; status: number }> {
  const method = init?.method || 'GET';
  // Só leituras são repetidas: um POST (enviar) repetido poderia mandar o e-mail duas vezes.
  const delays = method === 'GET' ? init?.retryDelaysMs ?? MAILBOX_GET_RETRY_DELAYS_MS : [];
  for (let attempt = 0; ; attempt++) {
    let status = 0;
    let json: unknown = null;
    try {
      const res = await fetch(`/api/mailbox${path}`, {
        method,
        headers: init?.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
        body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
        cache: 'no-store',
      });
      status = res.status;
      json = await res.json().catch(() => null);
      if (res.ok) return { ok: true, data: ((json as { data?: T } | null)?.data ?? null) as T, error: null, status };
    } catch {
      status = 0;
    }
    const retriable = status === 0 || isTransientHttpStatus(status);
    if (retriable && attempt < delays.length) {
      await sleep(delays[attempt]);
      continue;
    }
    return { ok: false, data: null, error: mailboxErrorMessage(status, json), status };
  }
}

export function recordQuery(ref: EmailRecordRef): string {
  if (ref.dealId) return `dealId=${encodeURIComponent(ref.dealId)}`;
  if (ref.companyId) return `companyId=${encodeURIComponent(ref.companyId)}`;
  if (ref.contactId) return `contactId=${encodeURIComponent(ref.contactId)}`;
  return '';
}

export function formatEmailDate(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/** Classes do padrao visual: so o botao principal do bloco em azul-marinho. */
export const BTN_PRIMARY =
  'inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-accent hover:bg-accent-hover text-white text-xs font-semibold transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed';
export const BTN_OUTLINE =
  'inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed';
export const TAG_GRAY = 'inline-flex items-center px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 text-[10px] font-semibold uppercase tracking-wide';
export const CARD = 'bg-white rounded-xl border border-slate-200 p-4 space-y-3';
export const INPUT = 'w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs text-slate-800 font-semibold focus:outline-none focus:border-accent';
export const LABEL = 'block text-[11px] font-semibold text-slate-600 mb-1';

/** Motivo legível quando o botão Enviar do compositor Outlook deve ficar desabilitado. */
export function mailboxSendDisabledReason(opts: {
  loading?: boolean;
  enabled?: boolean;
  activeAccountCount?: number;
  to?: string;
  subject?: string;
  sending?: boolean;
  statusMessage?: string | null;
}): string | null {
  if (opts.loading) return 'Carregando status da caixa...';
  if (opts.sending) return 'Enviando...';
  if (!opts.enabled) {
    return (opts.statusMessage && opts.statusMessage.trim()) || 'Caixa de e-mail não liberada pelo administrador.';
  }
  if (!opts.activeAccountCount) return 'Conecte sua caixa do Outlook em Minha Conta.';
  if (!String(opts.to || '').trim()) return 'Informe o destinatário (Para).';
  if (!String(opts.subject || '').trim()) return 'Informe o assunto.';
  return null;
}

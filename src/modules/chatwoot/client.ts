// ============================================================================
// STI-hub — Integração Chatwoot (etapa 1): cliente da API do Chatwoot.
// Só o que o painel usa: ler conversa/mensagens/contato, listar agentes e postar mensagem.
// O token vai só no cabeçalho api_access_token; nunca aparece em erro, log ou resposta.
// ============================================================================
import { CHATWOOT_LIMITS, type ChatwootConfig } from './config';

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

export class ChatwootError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) {
    super(message);
    this.name = 'ChatwootError';
  }
}

export interface CwContact {
  id: number;
  name: string;
  email: string;
  phone: string;
  companyName: string;
  /** CNPJ/documento gravado no contato do Chatwoot (atributos), cru; vazio se não houver. */
  documento?: string;
}

export interface CwMessage {
  id: number;
  /** 0 recebida do cliente, 1 enviada pelo agente, 2 atividade, 3 template. */
  messageType: number;
  privada: boolean;
  content: string;
  createdAt: number;
  /** Quem escreveu (Desk Service, 17/12): contact = cliente, user = agente, agent_bot = robô. */
  senderType?: string;
  senderName?: string;
  senderEmail?: string;
}

export interface CwConversation {
  id: number;
  inboxId: number | null;
  status: string;
  contact: CwContact | null;
  /** Etiquetas da conversa (Desk Service: escolhem o pipeline e a fila). */
  labels?: string[];
  /** Tipo do canal da caixa (ex.: Channel::Whatsapp, Channel::Api, Channel::Email). */
  channel?: string;
}

export interface ChatwootClient {
  getConversation(id: number): Promise<CwConversation>;
  listMessages(id: number): Promise<CwMessage[]>;
  getContact(id: number): Promise<CwContact>;
  listAgentEmails(): Promise<string[]>;
  sendMessage(conversationId: number, content: string): Promise<{ id: number }>;
  /** Desk Service (17/12): muda o status da conversa (resolver quando o chamado é resolvido). */
  toggleStatus?(conversationId: number, status: 'open' | 'resolved' | 'pending'): Promise<void>;
}

const str = (v: unknown, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : Number(v) || 0);

export function parseContact(raw: unknown): CwContact | null {
  const r = (raw && typeof raw === 'object' ? raw : null) as Record<string, any> | null;
  if (!r || !num(r.id)) return null;
  const extra = (r.additional_attributes && typeof r.additional_attributes === 'object' ? r.additional_attributes : {}) as Record<string, unknown>;
  return {
    id: num(r.id),
    name: str(r.name, 200),
    email: str(r.email, 200).toLowerCase(),
    phone: str(r.phone_number, 40),
    companyName: str(extra.company_name, 200),
    documento: documentoDosAtributos(extra, r.custom_attributes),
  };
}

/** Primeiro atributo do contato com cara de CNPJ/documento (cnpj, documento, cpf_cnpj...). */
function documentoDosAtributos(...fontes: unknown[]): string {
  for (const f of fontes) {
    if (!f || typeof f !== 'object') continue;
    for (const [k, v] of Object.entries(f as Record<string, unknown>)) {
      if (/cnpj|documento|tax_?id/i.test(k) && (typeof v === 'string' || typeof v === 'number')) {
        const t = String(v).trim().slice(0, 40);
        if (t) return t;
      }
    }
  }
  return '';
}

export function parseMessage(raw: unknown): CwMessage | null {
  const r = (raw && typeof raw === 'object' ? raw : null) as Record<string, any> | null;
  if (!r || !num(r.id)) return null;
  const tipo = typeof r.message_type === 'string' ? ({ incoming: 0, outgoing: 1, activity: 2, template: 3 } as Record<string, number>)[r.message_type] ?? 2 : num(r.message_type);
  const sender = (r.sender && typeof r.sender === 'object' ? r.sender : null) as Record<string, unknown> | null;
  const senderType = str(r.sender_type, 40) || str(sender?.type, 40);
  return {
    id: num(r.id),
    messageType: tipo,
    privada: r.private === true,
    content: str(r.content, 4000),
    createdAt: num(r.created_at),
    senderType: senderType.toLowerCase(),
    senderName: str(sender?.name, 200) || str(sender?.available_name, 200),
    senderEmail: str(sender?.email, 200).toLowerCase(),
  };
}

export function createChatwootClient(cfg: ChatwootConfig, fetchImpl: FetchLike = fetch as unknown as FetchLike): ChatwootClient {
  const base = `${cfg.baseUrl}/api/v1/accounts/${encodeURIComponent(cfg.accountId)}`;

  async function call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<any> {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), CHATWOOT_LIMITS.timeoutMs);
    let res;
    try {
      res = await fetchImpl(`${base}${path}`, {
        method,
        headers: { api_access_token: cfg.apiToken, 'content-type': 'application/json', accept: 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: ctrl.signal,
      });
    } catch {
      throw new ChatwootError(502, 'CHATWOOT_INDISPONIVEL', 'O Chatwoot não respondeu. Tente de novo em instantes.');
    } finally {
      clearTimeout(t);
    }
    if (res.status === 401 || res.status === 403) throw new ChatwootError(502, 'CHATWOOT_TOKEN', 'O token do Chatwoot foi recusado. Avise o administrador.');
    if (res.status === 404) throw new ChatwootError(404, 'CHATWOOT_NAO_ENCONTRADO', 'Conversa ou contato não encontrado no Chatwoot.');
    if (!res.ok) throw new ChatwootError(502, 'CHATWOOT_ERRO', `O Chatwoot devolveu erro ${res.status}.`);
    return res.json().catch(() => null);
  }

  return {
    async getConversation(id) {
      const b = await call('GET', `/conversations/${id}`);
      const sender = b?.meta?.sender ?? null;
      return {
        id: num(b?.id) || id,
        inboxId: b?.inbox_id ? num(b.inbox_id) : null,
        status: str(b?.status, 30),
        contact: parseContact(sender),
        labels: Array.isArray(b?.labels) ? b.labels.map((l: unknown) => str(l, 80).toLowerCase()).filter(Boolean) : [],
        channel: str(b?.meta?.channel, 60),
      };
    },
    async listMessages(id) {
      const b = await call('GET', `/conversations/${id}/messages`);
      const lista: unknown[] = Array.isArray(b?.payload) ? b.payload : [];
      return lista.map(parseMessage).filter((m): m is CwMessage => !!m);
    },
    async getContact(id) {
      const b = await call('GET', `/contacts/${id}`);
      const c = parseContact(b?.payload ?? b);
      if (!c) throw new ChatwootError(404, 'CHATWOOT_NAO_ENCONTRADO', 'Contato não encontrado no Chatwoot.');
      return c;
    },
    async listAgentEmails() {
      const b = await call('GET', '/agents');
      const lista: any[] = Array.isArray(b) ? b : Array.isArray(b?.payload) ? b.payload : [];
      return lista.map((a) => str(a?.email, 200).toLowerCase()).filter(Boolean);
    },
    async sendMessage(conversationId, content) {
      const b = await call('POST', `/conversations/${conversationId}/messages`, { content, message_type: 'outgoing', private: false });
      return { id: num(b?.id) };
    },
    async toggleStatus(conversationId, status) {
      await call('POST', `/conversations/${conversationId}/toggle_status`, { status });
    },
  };
}

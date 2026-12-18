// ============================================================================
// STI-hub — Arquivos anexados pelo usuário em e-mails enviados (17/12/2026).
// Pedido do Marcelo: anexar arquivos nos e-mails de chamados, CRM e ERP, e o
// arquivo fica guardado junto do registro (chamado, contato/empresa/negócio,
// proposta, fatura, contrato, OS).
//
// - Só arquivos que o USUÁRIO escolheu entram aqui. Os documentos montados no
//   servidor (PDF da OS, boleto, recibo, DANFE) já têm a própria origem.
// - Gravado só DEPOIS que o envio foi aceito (nada fica de um envio que falhou).
// - Conteúdo em BYTEA numa tabela própria, fora do crm_state_v1 e fora de
//   qualquer storage público. A leitura passa pela rota autenticada
//   GET /api/communications/attachments/:id, com o mesmo acesso do registro.
// - Tabela criada sob demanda (CREATE TABLE IF NOT EXISTS, DDL guardado):
//   migração aditiva, nada existente é alterado.
// ============================================================================
import crypto from 'node:crypto';
import { getPostgresPool, isPostgresEnabled } from '../../db/postgres';
import { runGuardedDdl } from '../../db/schema-guard';

export type SentAttachmentModule = 'CRM' | 'ERP' | 'CHAMADOS';

/** Registros a que o arquivo fica ligado (todos opcionais; ao menos um é exigido). */
export interface SentAttachmentLinks {
  ticketId?: string | null;
  contactId?: string | null;
  companyId?: string | null;
  dealId?: string | null;
  proposalId?: string | null;
  invoiceId?: string | null;
  contractId?: string | null;
  serviceOrderId?: string | null;
}

export const SENT_ATTACHMENT_LINK_KEYS: ReadonlyArray<keyof SentAttachmentLinks> = Object.freeze([
  'ticketId',
  'contactId',
  'companyId',
  'dealId',
  'proposalId',
  'invoiceId',
  'contractId',
  'serviceOrderId',
]);

export interface SentAttachmentInput {
  filename: string;
  contentType: string;
  /** Conteúdo em base64 (já validado por parseMailboxAttachments). */
  contentBase64: string;
}

export interface SentAttachmentMeta extends SentAttachmentLinks {
  id: string;
  module: SentAttachmentModule;
  /** Protocolo (ERP/Chamados) ou id da mensagem do CRM. */
  emailRef: string;
  subject: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  sha256: string;
  sentBy: string;
  sentAt: string;
}

export interface SentAttachmentRecord extends SentAttachmentMeta {
  contentBase64: string;
}

export interface SaveSentAttachmentsInput {
  module: SentAttachmentModule;
  emailRef: string;
  subject: string;
  sentBy: string;
  links: SentAttachmentLinks;
  files: SentAttachmentInput[];
  now?: Date;
}

export interface SentAttachmentStore {
  save(input: SaveSentAttachmentsInput): Promise<SentAttachmentMeta[]>;
  /** Lista os arquivos ligados a um registro (sem o conteúdo), mais recentes primeiro. */
  listByLink(key: keyof SentAttachmentLinks, id: string, limit?: number): Promise<SentAttachmentMeta[]>;
  get(id: string): Promise<SentAttachmentRecord | null>;
}

const ID_RE = /^[A-Za-z0-9_.:@-]{1,200}$/;

export function cleanLinkId(raw: unknown): string | null {
  const s = String(raw ?? '').trim();
  return s && ID_RE.test(s) ? s : null;
}

export function isSentAttachmentId(raw: unknown): boolean {
  return /^satt_[A-Za-z0-9]{10,40}$/.test(String(raw ?? ''));
}

function newId(): string {
  return `satt_${crypto.randomBytes(12).toString('hex')}`;
}

function normalizeLinks(links: SentAttachmentLinks): SentAttachmentLinks {
  const out: SentAttachmentLinks = {};
  for (const k of SENT_ATTACHMENT_LINK_KEYS) out[k] = cleanLinkId(links[k]);
  return out;
}

function hasAnyLink(links: SentAttachmentLinks): boolean {
  return SENT_ATTACHMENT_LINK_KEYS.some((k) => Boolean(links[k]));
}

function buildRecords(input: SaveSentAttachmentsInput): SentAttachmentRecord[] {
  const links = normalizeLinks(input.links);
  if (!hasAnyLink(links) || !input.files.length) return [];
  const sentAt = (input.now || new Date()).toISOString();
  return input.files.map((f) => {
    const buf = Buffer.from(String(f.contentBase64 || ''), 'base64');
    return {
      id: newId(),
      module: input.module,
      emailRef: String(input.emailRef || '').slice(0, 200),
      subject: String(input.subject || '').slice(0, 300),
      filename: String(f.filename || 'anexo').slice(0, 180),
      contentType: String(f.contentType || 'application/octet-stream').slice(0, 120),
      sizeBytes: buf.length,
      sha256: crypto.createHash('sha256').update(buf).digest('hex'),
      sentBy: String(input.sentBy || '').toLowerCase().slice(0, 254),
      sentAt,
      ...links,
      contentBase64: buf.toString('base64'),
    };
  });
}

function stripContent(r: SentAttachmentRecord): SentAttachmentMeta {
  const { contentBase64: _c, ...meta } = r;
  return meta;
}

export class MemorySentAttachmentStore implements SentAttachmentStore {
  private rows: SentAttachmentRecord[] = [];

  async save(input: SaveSentAttachmentsInput): Promise<SentAttachmentMeta[]> {
    const recs = buildRecords(input);
    this.rows.push(...recs);
    return recs.map(stripContent);
  }

  async listByLink(key: keyof SentAttachmentLinks, id: string, limit = 100): Promise<SentAttachmentMeta[]> {
    const clean = cleanLinkId(id);
    if (!clean || !SENT_ATTACHMENT_LINK_KEYS.includes(key)) return [];
    return this.rows
      .filter((r) => r[key] === clean)
      .sort((a, b) => (a.sentAt < b.sentAt ? 1 : a.sentAt > b.sentAt ? -1 : 0))
      .slice(0, limit)
      .map(stripContent);
  }

  async get(id: string): Promise<SentAttachmentRecord | null> {
    const r = this.rows.find((x) => x.id === id);
    return r ? { ...r } : null;
  }
}

export const SENT_ATTACHMENTS_DDL = `
CREATE TABLE IF NOT EXISTS crm_email_sent_attachments (
  id TEXT PRIMARY KEY,
  module TEXT NOT NULL,
  email_ref TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '',
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  content BYTEA NOT NULL,
  sent_by TEXT NOT NULL DEFAULT '',
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ticket_id TEXT,
  contact_id TEXT,
  company_id TEXT,
  deal_id TEXT,
  proposal_id TEXT,
  invoice_id TEXT,
  contract_id TEXT,
  service_order_id TEXT
);
CREATE INDEX IF NOT EXISTS crm_email_sent_att_ticket_idx ON crm_email_sent_attachments (ticket_id) WHERE ticket_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS crm_email_sent_att_contact_idx ON crm_email_sent_attachments (contact_id) WHERE contact_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS crm_email_sent_att_company_idx ON crm_email_sent_attachments (company_id) WHERE company_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS crm_email_sent_att_deal_idx ON crm_email_sent_attachments (deal_id) WHERE deal_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS crm_email_sent_att_proposal_idx ON crm_email_sent_attachments (proposal_id) WHERE proposal_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS crm_email_sent_att_invoice_idx ON crm_email_sent_attachments (invoice_id) WHERE invoice_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS crm_email_sent_att_contract_idx ON crm_email_sent_attachments (contract_id) WHERE contract_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS crm_email_sent_att_os_idx ON crm_email_sent_attachments (service_order_id) WHERE service_order_id IS NOT NULL;
`;

const LINK_COLUMN: Record<keyof SentAttachmentLinks, string> = {
  ticketId: 'ticket_id',
  contactId: 'contact_id',
  companyId: 'company_id',
  dealId: 'deal_id',
  proposalId: 'proposal_id',
  invoiceId: 'invoice_id',
  contractId: 'contract_id',
  serviceOrderId: 'service_order_id',
};

const META_COLUMNS =
  'id, module, email_ref, subject, filename, content_type, size_bytes, sha256, sent_by, sent_at, ticket_id, contact_id, company_id, deal_id, proposal_id, invoice_id, contract_id, service_order_id';

function rowToMeta(r: Record<string, any>): SentAttachmentMeta {
  return {
    id: String(r.id),
    module: String(r.module) as SentAttachmentModule,
    emailRef: String(r.email_ref || ''),
    subject: String(r.subject || ''),
    filename: String(r.filename),
    contentType: String(r.content_type),
    sizeBytes: Number(r.size_bytes) || 0,
    sha256: String(r.sha256 || ''),
    sentBy: String(r.sent_by || ''),
    sentAt: r.sent_at instanceof Date ? r.sent_at.toISOString() : String(r.sent_at),
    ticketId: r.ticket_id ?? null,
    contactId: r.contact_id ?? null,
    companyId: r.company_id ?? null,
    dealId: r.deal_id ?? null,
    proposalId: r.proposal_id ?? null,
    invoiceId: r.invoice_id ?? null,
    contractId: r.contract_id ?? null,
    serviceOrderId: r.service_order_id ?? null,
  };
}

type Q = { query: (text: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }> };

export class PostgresSentAttachmentStore implements SentAttachmentStore {
  private ready: Promise<void> | null = null;
  constructor(private readonly q: Q | null = getPostgresPool()) {}

  private async db(): Promise<Q> {
    if (!this.q) throw new Error('SENT_ATTACHMENTS_STORE_UNAVAILABLE');
    if (!this.ready) {
      this.ready = runGuardedDdl(this.q, SENT_ATTACHMENTS_DDL)
        .then(() => undefined)
        .catch((e) => {
          this.ready = null;
          throw e;
        });
    }
    await this.ready;
    return this.q;
  }

  async save(input: SaveSentAttachmentsInput): Promise<SentAttachmentMeta[]> {
    const recs = buildRecords(input);
    if (!recs.length) return [];
    const db = await this.db();
    for (const r of recs) {
      await db.query(
        `INSERT INTO crm_email_sent_attachments
           (id, module, email_ref, subject, filename, content_type, size_bytes, sha256, content, sent_by, sent_at,
            ticket_id, contact_id, company_id, deal_id, proposal_id, invoice_id, contract_id, service_order_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
        [
          r.id, r.module, r.emailRef, r.subject, r.filename, r.contentType, r.sizeBytes, r.sha256,
          Buffer.from(r.contentBase64, 'base64'), r.sentBy, r.sentAt,
          r.ticketId, r.contactId, r.companyId, r.dealId, r.proposalId, r.invoiceId, r.contractId, r.serviceOrderId,
        ]
      );
    }
    return recs.map(stripContent);
  }

  async listByLink(key: keyof SentAttachmentLinks, id: string, limit = 100): Promise<SentAttachmentMeta[]> {
    const clean = cleanLinkId(id);
    const col = LINK_COLUMN[key];
    if (!clean || !col) return [];
    const db = await this.db();
    const r = await db.query(
      `SELECT ${META_COLUMNS} FROM crm_email_sent_attachments WHERE ${col} = $1 ORDER BY sent_at DESC LIMIT $2`,
      [clean, Math.max(1, Math.min(500, limit))]
    );
    return r.rows.map(rowToMeta);
  }

  async get(id: string): Promise<SentAttachmentRecord | null> {
    if (!isSentAttachmentId(id)) return null;
    const db = await this.db();
    const r = await db.query(`SELECT ${META_COLUMNS}, content FROM crm_email_sent_attachments WHERE id = $1`, [id]);
    const row = r.rows[0];
    if (!row) return null;
    const content: Buffer = Buffer.isBuffer(row.content) ? row.content : Buffer.from(row.content || []);
    return { ...rowToMeta(row), contentBase64: content.toString('base64') };
  }
}

let defaultStore: SentAttachmentStore | null = null;
export function getDefaultSentAttachmentStore(): SentAttachmentStore {
  if (!defaultStore) defaultStore = isPostgresEnabled() ? new PostgresSentAttachmentStore() : new MemorySentAttachmentStore();
  return defaultStore;
}

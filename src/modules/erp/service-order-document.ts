// ============================================================================
// STI-hub - Documento da Ordem de Servico (OS) em PDF A4.
// Mesmo gerador sem dependencias usado no PDF da proposta interna (Helvetica com
// WinAnsiEncoding), com quebra automatica de pagina para interacoes longas.
// Emissor: sempre o cadastro da empresa emissora (Dados da Empresa / Emitente).
// Trava Fiscal: o CNPJ do emissor nunca vem do cliente nem do chamado; os dois
// CNPJs aparecem em blocos separados e nunca sao mesclados.
// Interacoes: so as publicas (visiveis ao cliente). Notas internas nunca entram.
// ============================================================================
import type { ErpServiceOrder, ErpServiceOrderDocumentEntry, ServiceTicket } from '../../db/types';
import { normalizeServiceOrderItems, SERVICE_ORDER_ITEM_KIND_LABEL, serviceOrderEquipmentSummary, serviceOrderItemsTotal } from './service-order-items';

export interface ServiceOrderIssuer {
  legalName: string;
  cnpj: string;
  addressLine: string;
  phone: string;
  email: string;
}

export interface ServiceOrderIssuerSource {
  legalName?: string;
  tradeName?: string;
  cnpj?: string;
  addressStreet?: string;
  addressNumber?: string;
  addressComplement?: string;
  neighborhood?: string;
  city?: string;
  state?: string;
  cep?: string;
  phone?: string;
  financialEmail?: string;
}

export interface ServiceOrderInteraction {
  at: string;
  author: string;
  text: string;
}

export interface ServiceOrderDocumentModel {
  issuer: ServiceOrderIssuer;
  osCode: string;
  osId: string;
  status: string;
  priority: string;
  customerName: string;
  customerCnpj: string;
  ticketKey: string;
  ticketSubject: string;
  equipment: string;
  serialNumber: string;
  reportedDefect: string;
  interactions: ServiceOrderInteraction[];
  validatedSolution: string;
  technician: string;
  entryDate: string;
  exitDate: string;
  openedAt: string;
  resolvedAt: string;
  generatedAt: string;
  accessUrl: string;
  /** Rotulo exibido no topo quando os dados sao de exemplo. */
  sampleLabel?: string;
  /** Tipo de servico executado. */
  serviceType?: string;
  /** Periodo da medicao (DD/MM/AAAA a DD/MM/AAAA). */
  measurementPeriod?: string;
  /** Orcamento / contrato de origem. */
  proposalCode?: string;
  contractNumber?: string;
  /** Equipamentos (locados ou nao), servicos e spare, com part number, quantidade e valores. */
  items?: ServiceOrderDocumentItem[];
  totalAmount?: number;
}

export interface ServiceOrderDocumentItem {
  kindLabel: string;
  partNumber: string;
  description: string;
  serialNumber: string;
  quantity: number;
  unitPrice: number;
  total: number;
  recurring: boolean;
}

export function formatBrlPdf(value: number): string {
  const n = Math.round((Number(value) || 0) * 100) / 100;
  const [int, dec] = Math.abs(n).toFixed(2).split('.');
  return `${n < 0 ? '-' : ''}R$ ${int.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${dec}`;
}

function formatQty(q: number): string {
  const n = Number(q) || 0;
  return Number.isInteger(n) ? String(n) : n.toFixed(3).replace(/0+$/, '').replace('.', ',');
}

export type ServiceOrderDocumentEntry = ErpServiceOrderDocumentEntry;

export const SERVICE_ORDER_HISTORY_MAX = 50;
const NOT_INFORMED = 'Não informado';

function clean(value: unknown): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function digits(value: unknown): string {
  return String(value ?? '').replace(/\D+/g, '');
}

/** Emissor a partir do cadastro (nunca do cliente). */
export function serviceOrderIssuerFromEmitter(src: ServiceOrderIssuerSource): ServiceOrderIssuer {
  const street = [clean(src.addressStreet), clean(src.addressNumber)].filter(Boolean).join(', ');
  const parts = [
    street,
    clean(src.addressComplement),
    clean(src.neighborhood),
    [clean(src.city), clean(src.state)].filter(Boolean).join('/'),
    clean(src.cep) ? `CEP ${clean(src.cep)}` : '',
  ].filter(Boolean);
  return {
    legalName: clean(src.legalName) || clean(src.tradeName),
    cnpj: clean(src.cnpj),
    addressLine: parts.join(' - '),
    phone: clean(src.phone),
    email: clean(src.financialEmail),
  };
}

export function serviceOrderInternalPath(osId: string): string {
  return `/interno/os/${encodeURIComponent(String(osId || '').trim())}`;
}

export function serviceOrderPdfFileName(code: string, customerName: string): string {
  const safeCode = String(code || '').replace(/^#/, '').trim().replace(/[^\w.-]+/g, '') || 'sem-numero';
  const client = String(customerName || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '');
  return `OS-${safeCode}-${client || 'Cliente'}.pdf`;
}

/** Chamado vinculado a OS (o chamado guarda o id ou o numero da OS). */
export function findTicketForServiceOrder(
  os: Pick<ErpServiceOrder, 'id' | 'code'>,
  tickets: ServiceTicket[]
): ServiceTicket | undefined {
  return tickets.find((t) => t && t.serviceOrderId && (t.serviceOrderId === os.id || t.serviceOrderId === os.code));
}

function formatDateTimeBr(iso: string): string {
  const raw = clean(iso);
  if (!raw) return '';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  return d.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' });
}

export function buildServiceOrderDocumentModel(input: {
  serviceOrder: ErpServiceOrder;
  ticket?: ServiceTicket | null;
  issuer: ServiceOrderIssuer;
  customerCnpj?: string | null;
  origin?: string;
  now?: Date;
  sampleLabel?: string;
}): ServiceOrderDocumentModel {
  const os = input.serviceOrder;
  const ticket = input.ticket || null;
  const issuer = { ...input.issuer };
  let customerCnpj = clean(input.customerCnpj);
  // Trava Fiscal: se o CNPJ do cliente coincidir com o do emissor, nao repete o do
  // emissor como se fosse do cliente (cadastro trocado). Mostra "nao informado".
  if (customerCnpj && digits(customerCnpj) === digits(issuer.cnpj)) customerCnpj = '';
  const interactions: ServiceOrderInteraction[] = (ticket?.comments || [])
    .filter((c) => c && !c.isInternal && clean(c.body))
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
    .map((c) => ({ at: formatDateTimeBr(c.createdAt), author: clean(c.author) || (c.authorRole === 'CUSTOMER' ? 'Cliente' : 'Equipe técnica'), text: String(c.body || '').trim() }));
  const origin = clean(input.origin).replace(/\/+$/, '');
  const path = serviceOrderInternalPath(os.id);
  const items = normalizeServiceOrderItems(os.items);
  return {
    issuer,
    osCode: clean(os.code),
    osId: os.id,
    status: clean(os.status) || NOT_INFORMED,
    priority: clean(os.priority) || 'NORMAL',
    customerName: clean(os.companyName) || NOT_INFORMED,
    customerCnpj: customerCnpj || NOT_INFORMED,
    ticketKey: clean(ticket?.key),
    ticketSubject: clean(ticket?.subject),
    equipment: clean(serviceOrderEquipmentSummary(os)) || NOT_INFORMED,
    serialNumber: clean(os.serialNumber) || clean(ticket?.equipmentSerial) || NOT_INFORMED,
    reportedDefect: String(ticket?.description || os.description || '').trim() || NOT_INFORMED,
    interactions,
    validatedSolution: String(ticket?.resolution || os.technicalReport || '').trim() || 'Ainda não validada',
    technician: clean(ticket?.assigneeAgent) || clean(os.technicianName) || NOT_INFORMED,
    entryDate: clean(os.entryDate) || NOT_INFORMED,
    exitDate: clean(os.exitDate) && clean(os.exitDate) !== '—' ? clean(os.exitDate) : NOT_INFORMED,
    openedAt: ticket?.createdAt ? formatDateTimeBr(ticket.createdAt) : NOT_INFORMED,
    resolvedAt: ticket?.resolvedAt ? formatDateTimeBr(ticket.resolvedAt) : NOT_INFORMED,
    generatedAt: formatDateTimeBr((input.now || new Date()).toISOString()),
    accessUrl: origin ? `${origin}${path}` : path,
    sampleLabel: input.sampleLabel,
    serviceType: clean(os.serviceType) || NOT_INFORMED,
    measurementPeriod: os.measurementPeriodStart && os.measurementPeriodEnd ? `${clean(os.measurementPeriodStart)} a ${clean(os.measurementPeriodEnd)}` : '',
    proposalCode: clean(os.sourceProposalCode),
    contractNumber: clean(os.rentalContractNumber),
    items: items.map((it) => ({
      kindLabel: SERVICE_ORDER_ITEM_KIND_LABEL[it.kind],
      partNumber: it.partNumber,
      description: it.description,
      serialNumber: it.serialNumber || '',
      quantity: it.quantity,
      unitPrice: it.unitPrice,
      total: it.total,
      recurring: Boolean(it.recurring),
    })),
    totalAmount: items.length ? serviceOrderItemsTotal(items) : Math.round((Number(os.totalAmount) || 0) * 100) / 100,
  };
}

/**
 * Diretriz 12/11: o PDF nunca e armazenado. O historico guarda so dados do evento
 * (tipo, data, autor, nome do arquivo, rota do link e destinatarios). O PDF e gerado
 * na hora do download, do link /interno/os/[id] e do anexo do e-mail.
 * Qualquer outro campo (conteudo, base64, blob, URL de arquivo) e descartado.
 */
export function sanitizeServiceOrderDocumentEntry(raw: unknown): ServiceOrderDocumentEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const str = (v: unknown, max: number) => String(v ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, max);
  const kind = r.kind === 'ENVIADA' ? 'ENVIADA' : r.kind === 'GERADA' ? 'GERADA' : null;
  if (!kind) return null;
  const accessPath = str(r.accessPath, 200);
  const fileName = str(r.fileName, 120);
  const entry: ServiceOrderDocumentEntry = {
    id: str(r.id, 64),
    kind,
    at: str(r.at, 40),
    by: str(r.by, 120),
    fileName: /\.pdf$/i.test(fileName) ? fileName : '',
    // So a rota interna da OS; nunca URL de arquivo armazenado.
    accessPath: /^\/interno\/os\/[^/?#]+$/.test(accessPath) ? accessPath : '',
  };
  if (Array.isArray(r.sentTo)) {
    entry.sentTo = r.sentTo.map((x) => str(x, 254)).filter((x) => /^[^\s@]+@[^\s@]+$/.test(x)).slice(0, 20);
  }
  return entry;
}

/** Historico de documentos da OS: acrescenta (so dados) e mantem os ultimos 50. */
export function appendServiceOrderDocumentEntry(
  history: ServiceOrderDocumentEntry[] | undefined,
  entry: ServiceOrderDocumentEntry
): ServiceOrderDocumentEntry[] {
  const list = (Array.isArray(history) ? history : [])
    .map((h) => sanitizeServiceOrderDocumentEntry(h))
    .filter((h): h is ServiceOrderDocumentEntry => Boolean(h));
  const clean = sanitizeServiceOrderDocumentEntry(entry);
  if (clean) list.push(clean);
  return list.slice(-SERVICE_ORDER_HISTORY_MAX);
}

// ---------------------------------------------------------------------------
// PDF (A4, multipagina)
// ---------------------------------------------------------------------------
const PAGE_W = 595.28;
const PAGE_H = 841.89;
const NAVY = '0.118 0.227 0.431'; // #1e3a6e
const SLATE = '0.392 0.455 0.545';
const INK = '0.118 0.161 0.231';
const SOFT = '0.973 0.980 0.988';
const LINE = '0.886 0.910 0.941';

const WINANSI_EXTRA: Record<string, number> = {
  '\u20AC': 0x80, '\u201A': 0x82, '\u0192': 0x83, '\u201E': 0x84, '\u2026': 0x85, '\u2020': 0x86,
  '\u2021': 0x87, '\u02C6': 0x88, '\u2030': 0x89, '\u0160': 0x8a, '\u2039': 0x8b, '\u0152': 0x8c,
  '\u017D': 0x8e, '\u2018': 0x91, '\u2019': 0x92, '\u201C': 0x93, '\u201D': 0x94, '\u2022': 0x95,
  '\u2013': 0x96, '\u2014': 0x97, '\u02DC': 0x98, '\u2122': 0x99, '\u0161': 0x9a, '\u203A': 0x9b,
  '\u0153': 0x9c, '\u017E': 0x9e, '\u0178': 0x9f,
};

function winAnsi(value: string): string {
  const src = String(value || '').normalize('NFC').replace(/[\u00A0\u202F]/g, ' ');
  let out = '';
  for (const ch of src) {
    if (ch === '\\' || ch === '(' || ch === ')') {
      out += `\\${ch}`;
      continue;
    }
    const cp = ch.codePointAt(0) || 0;
    if (cp >= 32 && cp <= 255) {
      out += ch;
      continue;
    }
    const mapped = WINANSI_EXTRA[ch];
    out += mapped === undefined ? '?' : String.fromCharCode(mapped);
  }
  return out;
}

function wrap(text: string, size: number, width: number): string[] {
  const max = Math.max(8, Math.floor(width / (size * 0.5)));
  const out: string[] = [];
  for (const para of String(text || '').split(/\r?\n/)) {
    const words = para.split(/\s+/).filter(Boolean);
    let cur = '';
    for (const word of words) {
      const next = cur ? `${cur} ${word}` : word;
      if (next.length > max && cur) {
        out.push(cur);
        cur = word;
      } else cur = next;
    }
    out.push(cur);
  }
  while (out.length > 1 && out[out.length - 1] === '') out.pop();
  return out.length ? out : [''];
}

function latin1Bytes(value: string): Uint8Array {
  const out = new Uint8Array(value.length);
  for (let i = 0; i < value.length; i++) out[i] = value.charCodeAt(i) & 0xff;
  return out;
}

export function buildServiceOrderPdf(model: ServiceOrderDocumentModel): Uint8Array {
  const pages: string[][] = [];
  let ops: string[] = [];
  const left = 36;
  const right = PAGE_W - 36;
  const width = right - left;
  const bottom = 54;
  let y = 0;

  const text = (x: number, yy: number, size: number, value: string, font: 'F1' | 'F2', color: string) => {
    ops.push(`BT /${font} ${size} Tf ${color} rg ${x.toFixed(2)} ${yy.toFixed(2)} Td (${winAnsi(value)}) Tj ET`);
  };
  const rect = (x: number, yy: number, w: number, h: number, color: string) => {
    ops.push(`${color} rg ${x.toFixed(2)} ${yy.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f`);
  };
  const stroke = (x: number, yy: number, w: number, h: number) => {
    ops.push(`${LINE} RG 0.8 w ${x.toFixed(2)} ${yy.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re S`);
  };
  const footer = () => {
    ops.push(`${LINE} RG 0.6 w ${left} 40 m ${right} 40 l S`);
    text(left, 28, 7, `${model.issuer.legalName} - CNPJ ${model.issuer.cnpj}`, 'F1', SLATE);
    text(right - 120, 28, 7, `OS ${model.osCode} - página ${pages.length + 1}`, 'F1', SLATE);
  };
  const newPage = (first: boolean) => {
    if (!first) {
      footer();
      pages.push(ops);
      ops = [];
    }
    if (first) {
      rect(0, PAGE_H - 92, PAGE_W, 92, '1 1 1');
      rect(0, PAGE_H - 6, PAGE_W, 6, NAVY);
      text(left, PAGE_H - 32, 15, 'SETA TELECOM | STI IT', 'F2', NAVY);
      text(left, PAGE_H - 46, 8, `${model.issuer.legalName}  -  CNPJ ${model.issuer.cnpj}`, 'F1', INK);
      text(left, PAGE_H - 57, 8, model.issuer.addressLine || NOT_INFORMED, 'F1', SLATE);
      text(left, PAGE_H - 68, 8, [model.issuer.phone, model.issuer.email].filter(Boolean).join('  -  '), 'F1', SLATE);
      text(right - 150, PAGE_H - 30, 8, 'ORDEM DE SERVIÇO', 'F2', SLATE);
      text(right - 150, PAGE_H - 52, 20, `Nº ${model.osCode}`, 'F2', NAVY);
      text(right - 150, PAGE_H - 66, 8, `Emitida em ${model.generatedAt}`, 'F1', SLATE);
      ops.push(`${NAVY} RG 1.2 w ${left} ${PAGE_H - 82} m ${right} ${PAGE_H - 82} l S`);
      y = PAGE_H - 100;
      if (model.sampleLabel) {
        rect(left, y - 14, width, 18, '1 0.973 0.882');
        text(left + 8, y - 9, 8, model.sampleLabel, 'F2', '0.573 0.251 0.055');
        y -= 26;
      }
    } else {
      rect(0, PAGE_H - 6, PAGE_W, 6, NAVY);
      text(left, PAGE_H - 30, 9, `ORDEM DE SERVIÇO Nº ${model.osCode} (continuação)`, 'F2', NAVY);
      y = PAGE_H - 48;
    }
  };
  const ensure = (h: number) => {
    if (y - h < bottom) newPage(false);
  };
  const section = (title: string) => {
    ensure(30);
    y -= 6;
    rect(left, y - 14, width, 17, NAVY);
    text(left + 8, y - 9, 8, title.toUpperCase(), 'F2', '1 1 1');
    y -= 24;
  };
  const paragraph = (value: string, size = 9, color = INK, indent = 0) => {
    for (const line of wrap(value, size, width - 16 - indent)) {
      ensure(size + 4);
      text(left + 8 + indent, y, size, line, 'F1', color);
      y -= size + 3;
    }
  };
  const cells = (items: Array<{ label: string; value: string }>, cols: number) => {
    const gapX = 6;
    const cw = (width - gapX * (cols - 1)) / cols;
    for (let i = 0; i < items.length; i += cols) {
      const row = items.slice(i, i + cols);
      // Negrito 9pt: largura media maior que a do wrap padrao (evita texto saindo da celula).
      const lines = row.map((it) => wrap(it.value, 10.5, cw - 14).slice(0, 3));
      const h = 18 + Math.max(...lines.map((l) => l.length)) * 11;
      ensure(h + 6);
      row.forEach((it, j) => {
        const x = left + j * (cw + gapX);
        rect(x, y - h + 8, cw, h, SOFT);
        stroke(x, y - h + 8, cw, h);
        text(x + 7, y - 3, 7, it.label.toUpperCase(), 'F2', SLATE);
        lines[j].forEach((ln, k) => text(x + 7, y - 16 - k * 11, 9, ln, 'F2', INK));
      });
      y -= h + 6;
    }
  };

  // Tabela: Tipo | Part number | Descricao (S/N) | Qtd | Unitario | Total.
  function itemsTable(): void {
    const list = model.items || [];
    section('Equipamentos, serviços e valores');
    if (!list.length) {
      paragraph('Nenhum item informado nesta O.S.', 9, SLATE);
      y -= 4;
      return;
    }
    const cols = [
      { w: 72, label: 'TIPO', align: 'l' as const },
      { w: 112, label: 'PART NUMBER', align: 'l' as const },
      { w: width - 72 - 112 - 34 - 74 - 78, label: 'DESCRIÇÃO / S/N', align: 'l' as const },
      { w: 34, label: 'QTD', align: 'r' as const },
      { w: 74, label: 'UNITÁRIO', align: 'r' as const },
      { w: 78, label: 'TOTAL', align: 'r' as const },
    ];
    const header = () => {
      ensure(20);
      rect(left, y - 12, width, 16, SOFT);
      let x = left;
      for (const c of cols) {
        const tx = c.align === 'r' ? x + c.w - 6 - c.label.length * 4.1 : x + 5;
        text(tx, y - 7, 7, c.label, 'F2', SLATE);
        x += c.w;
      }
      y -= 14;
    };
    header();
    // Quebra por largura estimada (Helvetica ~0,56 em) e corta tokens longos (part numbers).
    const hardWrap = (value: string, size: number, w: number, maxLines: number) => {
      const max = Math.max(4, Math.floor(w / (size * 0.56)));
      const out: string[] = [];
      let cur = '';
      for (const word0 of String(value || '').split(/\s+/).filter(Boolean)) {
        let word = word0;
        while (word.length > max) {
          if (cur) {
            out.push(cur);
            cur = '';
          }
          out.push(word.slice(0, max));
          word = word.slice(max);
        }
        const next = cur ? `${cur} ${word}` : word;
        if (next.length > max && cur) {
          out.push(cur);
          cur = word;
        } else cur = next;
      }
      if (cur) out.push(cur);
      return (out.length ? out : ['-']).slice(0, maxLines);
    };
    for (const it of list) {
      const vals = [
        hardWrap(`${it.kindLabel}${it.recurring ? ' (mensal)' : ''}`, 8, cols[0].w - 8, 2),
        hardWrap(it.partNumber || '-', 8, cols[1].w - 8, 3),
        hardWrap(`${it.description}${it.serialNumber ? ` (S/N ${it.serialNumber})` : ''}`, 8, cols[2].w - 8, 4),
        [formatQty(it.quantity)],
        [formatBrlPdf(it.unitPrice)],
        [formatBrlPdf(it.total)],
      ];
      const h = Math.max(...vals.map((v) => v.length)) * 10 + 6;
      if (y - h < bottom) {
        newPage(false);
        header();
      }
      const top = y;
      let x = left;
      cols.forEach((c, j) => {
        vals[j].forEach((ln, k) => {
          const tx = c.align === 'r' ? x + c.w - 6 - ln.length * 4.2 : x + 5;
          text(tx, top - 8 - k * 10, 8, ln, j === 5 ? 'F2' : 'F1', INK);
        });
        x += c.w;
      });
      y = top - h;
      ops.push(`${LINE} RG 0.5 w ${left} ${y.toFixed(2)} m ${right} ${y.toFixed(2)} l S`);
    }
    ensure(20);
    const totalLabel = `Total da O.S.: ${formatBrlPdf(model.totalAmount || 0)}`;
    text(right - 6 - totalLabel.length * 4.9, y - 12, 9, totalLabel, 'F2', NAVY);
    y -= 22;
  }

  newPage(true);

  section('Dados do cliente');
  cells(
    [
      { label: 'Cliente', value: model.customerName },
      { label: 'CNPJ do cliente', value: model.customerCnpj },
      { label: 'Chamado', value: model.ticketKey ? `${model.ticketKey}${model.ticketSubject ? ` - ${model.ticketSubject}` : ''}` : NOT_INFORMED },
    ],
    3
  );

  section('Serviço executado');
  cells(
    [
      { label: 'Tipo de serviço', value: model.serviceType || NOT_INFORMED },
      { label: 'Período da medição', value: model.measurementPeriod || NOT_INFORMED },
      {
        label: 'Origem',
        value: [model.proposalCode ? `Orçamento ${model.proposalCode}` : '', model.contractNumber ? `Contrato ${model.contractNumber}` : '']
          .filter(Boolean)
          .join(' - ') || NOT_INFORMED,
      },
    ],
    3
  );

  itemsTable();

  section('Equipamento e atendimento');
  cells(
    [
      { label: 'Equipamento / modelo', value: model.equipment },
      { label: 'Nº de série', value: model.serialNumber },
      { label: 'Situação', value: model.status },
      { label: 'Técnico responsável', value: model.technician },
      { label: 'Prioridade', value: model.priority },
      { label: 'Abertura do chamado', value: model.openedAt },
      { label: 'Entrada', value: model.entryDate },
      { label: 'Saída', value: model.exitDate },
      { label: 'Finalização', value: model.resolvedAt },
    ],
    3
  );

  section('Defeito relatado');
  paragraph(model.reportedDefect);
  y -= 4;

  section('Interações');
  if (!model.interactions.length) {
    paragraph('Sem interações registradas.', 9, SLATE);
  } else {
    for (const it of model.interactions) {
      ensure(30);
      text(left + 8, y, 8, `${it.at}  -  ${it.author}`, 'F2', NAVY);
      y -= 12;
      paragraph(it.text, 9, INK, 6);
      ops.push(`${LINE} RG 0.5 w ${left + 8} ${y + 4} m ${right - 8} ${y + 4} l S`);
      y -= 6;
    }
  }

  section('Solução validada');
  paragraph(model.validatedSolution);
  y -= 6;

  ensure(70);
  section('Link de acesso');
  paragraph(model.accessUrl, 9, NAVY);
  y -= 22;
  ensure(40);
  ops.push(`${SLATE} RG 0.6 w ${left + 8} ${y} m ${left + 230} ${y} l S`);
  ops.push(`${SLATE} RG 0.6 w ${right - 230} ${y} m ${right - 8} ${y} l S`);
  text(left + 8, y - 11, 8, `Técnico: ${model.technician}`, 'F1', SLATE);
  text(right - 230, y - 11, 8, `Cliente: ${model.customerName}`, 'F1', SLATE);
  footer();
  pages.push(ops);

  // Montagem: catalogo(1), paginas(2), fontes(3,4), depois pares pagina/conteudo.
  const objs: Array<{ head: string; stream?: string }> = [];
  const pageIds = pages.map((_, i) => 5 + i * 2);
  objs.push({ head: '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n' });
  objs.push({ head: `2 0 obj << /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >> endobj\n` });
  objs.push({ head: '3 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >> endobj\n' });
  objs.push({ head: '4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >> endobj\n' });
  pages.forEach((p, i) => {
    const pid = 5 + i * 2;
    const cid = pid + 1;
    const stream = p.join('\n') + '\n';
    objs.push({
      head: `${pid} 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Contents ${cid} 0 R /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> >> endobj\n`,
    });
    objs.push({ head: `${cid} 0 obj << /Length ${latin1Bytes(stream).length} >> stream\n`, stream });
  });
  const chunks: Uint8Array[] = [latin1Bytes('%PDF-1.4\n')];
  const offsets: number[] = [];
  let cursor = chunks[0].length;
  for (const o of objs) {
    offsets.push(cursor);
    const parts = [latin1Bytes(o.head)];
    if (o.stream !== undefined) parts.push(latin1Bytes(o.stream), latin1Bytes('endstream\nendobj\n'));
    for (const part of parts) {
      chunks.push(part);
      cursor += part.length;
    }
  }
  const size = objs.length + 1;
  let xref = `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (const off of offsets) xref += `${String(off).padStart(10, '0')} 00000 n \n`;
  xref += `trailer << /Size ${size} /Root 1 0 R >>\nstartxref\n${cursor}\n%%EOF`;
  chunks.push(latin1Bytes(xref));
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

export function serviceOrderPdfBase64(model: ServiceOrderDocumentModel): string {
  return Buffer.from(buildServiceOrderPdf(model)).toString('base64');
}

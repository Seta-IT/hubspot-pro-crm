/**
 * Impressao e PDF do pedido de venda. Mesmo padrao da folha interna da proposta:
 * HTML A4 + window.print() ("Imprimir / salvar como PDF") e PDF gerado no navegador.
 * Nada e gravado. Observacao interna nunca entra (o modelo nem a carrega).
 */
import type { SaleOrderDocumentLine, SaleOrderDocumentModel } from './sale-order-document';
import { SETA_IT_LOGO_PDF } from './seta-it-logo-pdf';

function escHtml(value: string): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function linesHtml(list: SaleOrderDocumentLine[]): string {
  return list
    .map(
      (l) =>
        `<tr><td>${l.index}</td><td>${escHtml(l.code)}</td><td>${escHtml(l.name)}${l.detail ? `<br><small>${escHtml(l.detail)}</small>` : ''}</td><td class="c">${escHtml(l.unit)}</td><td class="r">${escHtml(l.qty)}</td><td class="r">${escHtml(l.unitPrice)}</td><td class="r">${escHtml(l.discount)}</td><td class="r">${escHtml(l.subtotal)}</td></tr>`
    )
    .join('');
}

function itemsTable(title: string, list: SaleOrderDocumentLine[], total: string, totalLabel: string): string {
  if (!list.length) return '';
  return `<section class="sec"><div class="t">${escHtml(title)}</div><table><thead><tr><th>Item</th><th>Código</th><th>Nome</th><th class="c">Und.</th><th class="r">Qtd.</th><th class="r">Valor unit.</th><th class="r">Desc.</th><th class="r">Subtotal</th></tr></thead><tbody>${linesHtml(list)}<tr><td colspan="7"><b>${escHtml(totalLabel)}</b></td><td class="r"><b>${escHtml(total)}</b></td></tr></tbody></table></section>`;
}

export function buildSaleOrderPrintHtml(m: SaleOrderDocumentModel): string {
  const logo = typeof window !== 'undefined' ? `${window.location.origin}/brand/seta-it-logo.png` : '/brand/seta-it-logo.png';
  const c = m.client;
  const pay = m.paymentRows
    .map((r) => `<tr><td>${escHtml(r.number)}</td><td>${escHtml(r.due)}</td><td class="r">${escHtml(r.amount)}</td><td>${escHtml(r.method)}</td></tr>`)
    .join('');
  const title = m.fileName.replace(/\.pdf$/, '');
  return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"/><title>${escHtml(title)}</title>
<style>
@page{size:A4;margin:8mm 9mm}
body{margin:0;font-family:Arial,Helvetica,sans-serif;color:#1f2937;font-size:10.5px;line-height:1.3}
.head{display:flex;justify-content:space-between;gap:12px;padding-bottom:7px;border-bottom:2px solid #1e3a6e}
.brand{display:flex;gap:10px;align-items:center}
.brand img{width:100px;height:32px}
h1{margin:0 0 1px;font-size:14px;color:#1e3a6e}
.l,.contact{font-size:10px;line-height:1.3}
.contact{text-align:right}
.contact strong{color:#1e3a6e}
.docline{display:grid;grid-template-columns:1fr auto;margin-top:7px;padding:4px 10px;background:#eef2f8;border:1px solid #cdd7e6}
.docline .n{font-size:13px;font-weight:700;color:#1e3a6e;text-align:center}
.docline .d{font-size:12px;font-weight:700;color:#1e3a6e}
.conds{width:100%;border-collapse:collapse;margin-top:6px}
.conds th,.conds td{border:0;border-bottom:0.5px solid #e5e9f0;padding:1px 4px 1px 0;font-size:10px;color:#1e3a6e;text-align:left;vertical-align:baseline;background:transparent;text-transform:none}
.conds th{font-weight:600;width:150px}
.sec{margin-top:6px;break-inside:avoid}
.t{background:#eef2f8;border:1px solid #cdd7e6;border-bottom:0;color:#1e3a6e;font-weight:700;padding:3px 7px}
table{width:100%;border-collapse:collapse}
td,th{border:1px solid #cdd7e6;padding:2px 6px;vertical-align:top}
th{background:#fafbfd;font-size:9.5px;text-transform:uppercase;text-align:left}
.r{text-align:right;white-space:nowrap}.c{text-align:center}
.k{font-weight:700;background:#fafbfd;white-space:nowrap}
.sum{margin-left:auto;width:270px;border:1px solid #cdd7e6;margin-top:6px}
.sum div{display:flex;justify-content:space-between;padding:2px 8px;border-top:1px solid #e5eaf2}
.sum div:first-child{border-top:0}
.sum .g{font-weight:700;color:#1e3a6e}
.obs{border:1px solid #cdd7e6;padding:5px 8px;font-size:10px;line-height:1.28}
.obs p{margin:0 0 3px}
.foot{margin-top:4px;text-align:right;font-size:9.5px;color:#6b7280}
</style></head><body>
<header class="head"><div class="brand"><img src="${escHtml(logo)}" alt="SETA | IT"><div><h1>${escHtml(m.brandTitle)}</h1><div class="l">${escHtml(m.issuer.legalName)}</div><div class="l">CNPJ: ${escHtml(m.issuer.cnpj)}</div><div class="l">${escHtml(m.issuer.street)}</div><div class="l">${escHtml(m.issuer.city)}</div></div></div>
<div class="contact">${m.issuer.phone ? `<div><strong>${escHtml(m.issuer.phone)}</strong></div>` : ''}${m.sellerName ? `<div>Vendedor: <strong>${escHtml(m.sellerName)}</strong></div>` : ''}</div></header>
<div class="docline"><div class="n">PEDIDO DE VENDA Nº ${escHtml(m.code)}</div><div class="d">${escHtml(m.dateLabel)}</div></div>
<table class="conds">${m.summaryRows.map((r) => `<tr><th>${escHtml(r.label)}</th><td>${escHtml(r.value)}</td></tr>`).join('')}</table>
<section class="sec"><div class="t">DADOS DO CLIENTE</div><table><tr><td class="k">Razão social:</td><td>${escHtml(c.legalName)}</td><td class="k">Nome fantasia:</td><td>${escHtml(c.name)}</td></tr><tr><td class="k">CNPJ/CPF:</td><td>${escHtml(c.cnpj)}</td><td class="k">Inscrição estadual:</td><td>${escHtml(c.ie)}</td></tr><tr><td class="k">Endereço:</td><td>${escHtml(c.address)}</td><td class="k">CEP:</td><td>${escHtml(c.cep)}</td></tr><tr><td class="k">Cidade/UF:</td><td>${escHtml(c.cityUf)}</td><td class="k">Telefone:</td><td>${escHtml(c.phone)}</td></tr><tr><td class="k">E-mail:</td><td colspan="3">${escHtml(c.email)}</td></tr></table></section>
${itemsTable('PRODUTOS', m.products, m.totals.products, 'TOTAL DE PRODUTOS')}
${itemsTable('SERVIÇOS', m.services, m.totals.services, 'TOTAL DE SERVIÇOS')}
<div class="sum">${m.totals.showFreight ? `<div><span>FRETE:</span><span>${escHtml(m.totals.freight)}</span></div>` : ''}${m.totals.showDiscount ? `<div><span>DESCONTO:</span><span>- ${escHtml(m.totals.discount)}</span></div>` : ''}<div class="g"><span>VALOR TOTAL:</span><span>${escHtml(m.totals.total)}</span></div></div>
<section class="sec"><div class="t">DADOS DO PAGAMENTO</div><table><tr><td class="k">Forma de pagamento:</td><td>${escHtml(m.paymentMethod)}</td>${m.paymentCondition ? `<td class="k">Condição:</td><td>${escHtml(m.paymentCondition)}</td>` : ''}</tr></table>${m.paymentRows.length ? `<table><thead><tr><th>Parcela</th><th>Vencimento</th><th class="r">Valor</th><th>Forma de pagamento</th></tr></thead><tbody>${pay}</tbody></table>` : ''}</section>
${m.notes.length ? `<section class="sec"><div class="t">OBSERVAÇÕES</div><div class="obs">${m.notes.map((n) => `<p>${escHtml(n)}</p>`).join('')}</div></section>` : ''}
<div class="foot">Pedido de venda Nº ${escHtml(m.code)} · ${escHtml(m.brandTitle)}</div>
</body></html>`;
}

export function printSaleOrder(m: SaleOrderDocumentModel): void {
  if (typeof window === 'undefined') return;
  const html = buildSaleOrderPrintHtml(m);
  const opened = window.open('', '_blank');
  if (opened) {
    opened.document.open();
    opened.document.write(html);
    opened.document.close();
    opened.focus();
    setTimeout(() => opened.print(), 300);
    return;
  }
  window.print();
}

// ---------------------------------------------------------------------------
// PDF A4 multipagina (Helvetica WinAnsi, logo SETA | IT)
// ---------------------------------------------------------------------------
const PAGE_W = 595.28;
const PAGE_H = 841.89;
const NAVY = '0.118 0.227 0.431'; // #1e3a6e
const SLATE = '0.392 0.455 0.545';
const INK = '0.118 0.161 0.231';
const BAND = '0.933 0.949 0.973';
const RULE = '0.804 0.843 0.902';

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

function wrapText(value: string, size: number, width: number): string[] {
  const max = Math.max(4, Math.floor(width / (size * 0.52)));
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
  return out.length ? out : [''];
}

function latin1Bytes(value: string): Uint8Array {
  const out = new Uint8Array(value.length);
  for (let i = 0; i < value.length; i++) out[i] = value.charCodeAt(i) & 0xff;
  return out;
}

function decodeBase64(value: string): Uint8Array {
  const bin = atob(value);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function buildSaleOrderPdf(m: SaleOrderDocumentModel): Uint8Array {
  const pages: string[][] = [];
  let ops: string[] = [];
  let y = 0;
  const left = 36;
  const right = PAGE_W - 36;
  const width = right - left;
  const bottom = 48;
  const text = (x: number, yy: number, size: number, value: string, font: 'F1' | 'F2', color: string) => {
    ops.push(`BT /${font} ${size} Tf ${color} rg ${x.toFixed(2)} ${yy.toFixed(2)} Td (${winAnsi(value)}) Tj ET`);
  };
  const rect = (x: number, yy: number, w: number, h: number, color: string) => {
    ops.push(`${color} rg ${x.toFixed(2)} ${yy.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f`);
  };
  const hline = (yy: number, color: string, w = 0.6, x1 = left, x2 = right) => {
    ops.push(`${color} RG ${w} w ${x1.toFixed(2)} ${yy.toFixed(2)} m ${x2.toFixed(2)} ${yy.toFixed(2)} l S`);
  };
  const newPage = (withHeader: boolean) => {
    if (ops.length) pages.push(ops);
    ops = [];
    y = PAGE_H - 36;
    if (withHeader) {
      const logoW = 78;
      const logoH = (logoW * SETA_IT_LOGO_PDF.height) / SETA_IT_LOGO_PDF.width;
      ops.push(`q ${logoW.toFixed(2)} 0 0 ${logoH.toFixed(2)} ${left.toFixed(2)} ${(y - 14).toFixed(2)} cm /Im1 Do Q`);
      const bx = left + logoW + 8;
      text(bx, y, 11, m.brandTitle, 'F2', NAVY);
      text(bx, y - 12, 8, m.issuer.legalName, 'F1', INK);
      text(bx, y - 22, 8, `CNPJ: ${m.issuer.cnpj}`, 'F1', INK);
      text(bx, y - 32, 7, m.issuer.street, 'F1', INK);
      text(bx, y - 42, 7, m.issuer.city, 'F1', INK);
      if (m.issuer.phone) text(right - 150, y, 8, m.issuer.phone, 'F2', NAVY);
      if (m.sellerName) text(right - 150, y - 32, 7, `Vendedor: ${m.sellerName}`, 'F1', INK);
      hline(y - 50, NAVY, 1.2);
      y -= 66;
    } else {
      text(left, y, 7, `Pedido de venda Nº ${m.code} · ${m.brandTitle}`, 'F1', SLATE);
      y -= 18;
    }
  };
  const ensure = (h: number) => {
    if (y - h < bottom) newPage(false);
  };
  const sectionTitle = (title: string) => {
    ensure(40);
    rect(left, y - 4, width, 14, BAND);
    text(left + 4, y, 8, title, 'F2', NAVY);
    y -= 16;
  };

  newPage(true);
  rect(left, y - 4, width, 16, BAND);
  text(left + 140, y, 9, `PEDIDO DE VENDA Nº ${m.code}`, 'F2', NAVY);
  text(right - 70, y, 8, m.dateLabel, 'F2', NAVY);
  y -= 18;
  for (const row of m.summaryRows) {
    const bits = wrapText(row.value, 6.5, width - 120);
    ensure(10 * bits.length + 2);
    hline(y - 2, '0.898 0.914 0.941', 0.5, left, left + 330);
    text(left + 1, y, 6.5, row.label, 'F2', NAVY);
    bits.forEach((bit, i) => {
      text(left + 108, y - i * 8, 6.5, bit, 'F1', NAVY);
    });
    y -= 9 + (bits.length - 1) * 8;
  }
  y -= 8;

  sectionTitle('DADOS DO CLIENTE');
  const c = m.client;
  const clientRows: Array<[string, string, string, string]> = [
    ['Razão social:', c.legalName, 'Nome fantasia:', c.name],
    ['CNPJ/CPF:', c.cnpj, 'Inscrição estadual:', c.ie],
    ['Endereço:', c.address, 'CEP:', c.cep],
    ['Cidade/UF:', c.cityUf, 'Telefone:', c.phone],
    ['E-mail:', c.email, '', ''],
  ];
  for (const r of clientRows) {
    const a = wrapText(r[1], 6.5, 170);
    const b = wrapText(r[3], 6.5, 170);
    const n = Math.max(a.length, b.length);
    ensure(10 * n);
    text(left + 2, y, 6.5, r[0], 'F2', INK);
    text(left + 262, y, 6.5, r[2], 'F2', INK);
    for (let i = 0; i < n; i++) {
      if (a[i]) text(left + 70, y - i * 8, 6.5, a[i], 'F1', INK);
      if (b[i]) text(left + 340, y - i * 8, 6.5, b[i], 'F1', INK);
    }
    y -= 10 + (n - 1) * 8;
  }
  y -= 6;

  const cols = [
    { x: left, label: 'ITEM', w: 22 },
    { x: left + 22, label: 'CÓDIGO', w: 58 },
    { x: left + 80, label: 'NOME', w: 210 },
    { x: left + 290, label: 'UND.', w: 28 },
    { x: left + 318, label: 'QTD.', w: 36, r: true },
    { x: left + 354, label: 'VR. UNIT.', w: 62, r: true },
    { x: left + 416, label: 'DESC.', w: 40, r: true },
    { x: left + 456, label: 'SUBTOTAL', w: width - 456, r: true },
  ];
  const cellText = (col: (typeof cols)[number], yy: number, value: string, font: 'F1' | 'F2', size = 6.5) => {
    if (col.r) {
      const w = value.length * size * 0.5;
      text(col.x + col.w - 2 - w, yy, size, value, font, INK);
    } else text(col.x + 2, yy, size, value, font, INK);
  };
  const itemsBlock = (title: string, list: SaleOrderDocumentLine[], totalLabel: string, total: string) => {
    if (!list.length) return;
    sectionTitle(title);
    const header = () => {
      for (const col of cols) cellText(col, y, col.label, 'F2', 6);
      hline(y - 3, RULE, 0.6);
      y -= 11;
    };
    header();
    for (const l of list) {
      const nameBits = wrapText(l.name, 6.5, cols[2].w - 4);
      const detailBits = l.detail ? wrapText(l.detail, 5.5, cols[2].w - 4) : [];
      const rows = nameBits.length + detailBits.length;
      if (y - rows * 8 < bottom) {
        newPage(false);
        header();
      }
      cellText(cols[0], y, String(l.index), 'F1');
      cellText(cols[1], y, wrapText(l.code, 6.5, cols[1].w - 4)[0], 'F1');
      cellText(cols[3], y, l.unit, 'F1');
      cellText(cols[4], y, l.qty, 'F1');
      cellText(cols[5], y, l.unitPrice, 'F1');
      cellText(cols[6], y, l.discount, 'F1');
      cellText(cols[7], y, l.subtotal, 'F1');
      nameBits.forEach((bit, i) => text(cols[2].x + 2, y - i * 8, 6.5, bit, 'F1', INK));
      detailBits.forEach((bit, i) => text(cols[2].x + 2, y - (nameBits.length + i) * 8, 5.5, bit, 'F1', SLATE));
      y -= rows * 8 + 3;
      hline(y + 4, '0.898 0.914 0.941', 0.4);
    }
    ensure(14);
    text(left + 2, y, 7, totalLabel, 'F2', INK);
    cellText(cols[7], y, total, 'F2', 7);
    y -= 14;
  };
  itemsBlock('PRODUTOS', m.products, 'TOTAL DE PRODUTOS', m.totals.products);
  itemsBlock('SERVIÇOS', m.services, 'TOTAL DE SERVIÇOS', m.totals.services);

  const sums: Array<[string, string, boolean]> = [];
  if (m.totals.showFreight) sums.push(['FRETE:', m.totals.freight, false]);
  if (m.totals.showDiscount) sums.push(['DESCONTO:', `- ${m.totals.discount}`, false]);
  sums.push(['VALOR TOTAL:', m.totals.total, true]);
  ensure(sums.length * 11 + 16);
  const sumX = left + 300;
  ops.push(`${RULE} RG 0.6 w ${sumX.toFixed(2)} ${(y - sums.length * 11 + 6).toFixed(2)} ${(width - 300).toFixed(2)} ${(sums.length * 11 + 2).toFixed(2)} re S`);
  for (const [label, value, bold] of sums) {
    text(sumX + 4, y, 7, label, bold ? 'F2' : 'F1', bold ? NAVY : INK);
    const w = value.length * 7 * 0.5;
    text(right - 4 - w, y, 7, value, bold ? 'F2' : 'F1', bold ? NAVY : INK);
    y -= 11;
  }
  y -= 10;

  sectionTitle('DADOS DO PAGAMENTO');
  ensure(12);
  text(left + 2, y, 6.5, 'Forma de pagamento:', 'F2', INK);
  text(left + 90, y, 6.5, m.paymentMethod, 'F1', INK);
  if (m.paymentCondition) {
    text(left + 260, y, 6.5, 'Condição:', 'F2', INK);
    wrapText(m.paymentCondition, 6.5, width - 320).slice(0, 3).forEach((bit, i) => text(left + 305, y - i * 8, 6.5, bit, 'F1', INK));
  }
  y -= 12;
  if (m.paymentRows.length) {
    ensure(14);
    text(left + 2, y, 6, 'PARCELA', 'F2', INK);
    text(left + 70, y, 6, 'VENCIMENTO', 'F2', INK);
    text(left + 160, y, 6, 'VALOR', 'F2', INK);
    text(left + 260, y, 6, 'FORMA DE PAGAMENTO', 'F2', INK);
    hline(y - 3, RULE, 0.6);
    y -= 11;
    for (const r of m.paymentRows) {
      ensure(10);
      text(left + 2, y, 6.5, r.number, 'F1', INK);
      text(left + 70, y, 6.5, r.due, 'F1', INK);
      text(left + 160, y, 6.5, r.amount, 'F1', INK);
      text(left + 260, y, 6.5, r.method, 'F1', INK);
      y -= 10;
    }
  }
  y -= 8;

  if (m.notes.length) {
    sectionTitle('OBSERVAÇÕES');
    for (const note of m.notes) {
      for (const bit of wrapText(note, 6.5, width - 8)) {
        ensure(9);
        text(left + 2, y, 6.5, bit, 'F1', INK);
        y -= 8;
      }
      y -= 2;
    }
  }
  ensure(14);
  text(right - 200, y - 6, 7, `Pedido de venda Nº ${m.code} · ${m.brandTitle}`, 'F1', SLATE);
  if (ops.length) pages.push(ops);

  const logo = decodeBase64(SETA_IT_LOGO_PDF.flateBase64);
  type Obj = { head: string; stream?: Uint8Array; tail?: string };
  const objs: Obj[] = [];
  const pageIds = pages.map((_, i) => 6 + i * 2);
  objs.push({ head: '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n' });
  objs.push({ head: `2 0 obj << /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >> endobj\n` });
  objs.push({ head: '3 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >> endobj\n' });
  objs.push({ head: '4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >> endobj\n' });
  objs.push({
    head: `5 0 obj << /Type /XObject /Subtype /Image /Width ${SETA_IT_LOGO_PDF.width} /Height ${SETA_IT_LOGO_PDF.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${logo.length} >> stream\n`,
    stream: logo,
    tail: '\nendstream\nendobj\n',
  });
  pages.forEach((p, i) => {
    const pid = 6 + i * 2;
    const content = latin1Bytes(p.join('\n') + '\n');
    objs.push({
      head: `${pid} 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Contents ${pid + 1} 0 R /Resources << /Font << /F1 3 0 R /F2 4 0 R >> /XObject << /Im1 5 0 R >> >> >> endobj\n`,
    });
    objs.push({ head: `${pid + 1} 0 obj << /Length ${content.length} >> stream\n`, stream: content, tail: 'endstream\nendobj\n' });
  });
  const chunks: Uint8Array[] = [latin1Bytes('%PDF-1.4\n')];
  const offsets: number[] = [];
  let cursor = chunks[0].length;
  for (const o of objs) {
    offsets.push(cursor);
    const parts = [latin1Bytes(o.head)];
    if (o.stream) parts.push(o.stream, latin1Bytes(o.tail || ''));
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
  const total = chunks.reduce((n, ch) => n + ch.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const ch of chunks) {
    out.set(ch, at);
    at += ch.length;
  }
  return out;
}

export function downloadSaleOrderPdf(m: SaleOrderDocumentModel): string {
  const bytes = buildSaleOrderPdf(m);
  if (typeof document === 'undefined') return m.fileName;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const url = URL.createObjectURL(new Blob([copy], { type: 'application/pdf' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = m.fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  return m.fileName;
}

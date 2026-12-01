import React, { useEffect } from 'react';
import type { SaleOrderDocumentLine, SaleOrderDocumentModel } from '../lib/sale-order-document';
import { downloadSaleOrderPdf, printSaleOrder } from '../lib/sale-order-pdf';

const MISSING = 'text-[#9ca3af]';
const BLANK = 'não informado';
const H = 'border border-b-0 border-[#cdd7e6] bg-[#eef2f8] px-2 py-1 text-[11px] font-bold tracking-wide text-[#1e3a6e]';
const TD = 'border border-[#cdd7e6] px-1.5 py-1';

/**
 * Documento do pedido de venda: mesmo padrão da folha interna da proposta. A barra com
 * Imprimir e Baixar PDF não entra na impressão. Só leitura; sem observação interna.
 */
export function SaleOrderDocumentView({ model }: { model: SaleOrderDocumentModel }) {
  useEffect(() => {
    const previous = document.title;
    document.title = model.fileName.replace(/\.pdf$/, '');
    return () => {
      document.title = previous;
    };
  }, [model.fileName]);
  const c = model.client;
  const tone = (v: string) => (v === BLANK ? MISSING : '');
  return (
    <div className="min-h-screen bg-[#f4f6fa] text-[#1f2937] print:bg-white" data-testid="sale-order-document">
      <style>{`@media print { @page { size: A4; margin: 8mm 9mm; } .no-print { display: none !important; } }`}</style>
      <div className="no-print border-b border-[#dbe2ee] bg-white">
        <div className="mx-auto flex max-w-[794px] items-center justify-between px-4 py-3" data-testid="sale-order-toolbar">
          <b className="text-[13px] tracking-[0.06em] text-[#1e3a6e]">Pedido de venda</b>
          <span>
            <button
              type="button"
              data-testid="sale-order-print"
              onClick={() => printSaleOrder(model)}
              className="mr-2 rounded-md border border-[#1e3a6e] bg-white px-3 py-1.5 text-xs font-bold text-[#1e3a6e] cursor-pointer"
            >
              Imprimir
            </button>
            <button
              type="button"
              data-testid="sale-order-download-pdf"
              onClick={() => downloadSaleOrderPdf(model)}
              className="rounded-md bg-[#1e3a6e] px-3 py-1.5 text-xs font-bold text-white cursor-pointer"
            >
              Baixar PDF
            </button>
          </span>
        </div>
      </div>
      <main className="mx-auto my-4 max-w-[794px] rounded-md border border-[#dbe2ee] bg-white px-6 py-6 print:m-0 print:max-w-none print:border-0 print:p-0 sm:px-10">
        <header className="flex items-start justify-between gap-4 border-b-2 border-[#1e3a6e] pb-2">
          <div className="flex items-center gap-3">
            <img src="/brand/seta-it-logo.png" alt="SETA | IT" className="h-8 w-auto" />
            <div>
              <h1 className="text-sm font-semibold tracking-wide text-[#1e3a6e]">{model.brandTitle}</h1>
              <div className="text-[11px]">{model.issuer.legalName}</div>
              <div className="text-[11px]">CNPJ: {model.issuer.cnpj}</div>
              <div className="text-[11px]">{model.issuer.street}</div>
              <div className="text-[11px]">{model.issuer.city}</div>
            </div>
          </div>
          <div className="text-right text-[11px]">
            {model.issuer.phone ? <div className="font-semibold text-[#1e3a6e]">{model.issuer.phone}</div> : null}
            {model.sellerName ? <div>Vendedor: <strong className="text-[#1e3a6e]">{model.sellerName}</strong></div> : null}
          </div>
        </header>

        <div className="mt-2 grid grid-cols-[1fr_auto] items-center border border-[#cdd7e6] bg-[#eef2f8] px-3 py-1.5">
          <div className="text-center text-sm font-bold text-[#1e3a6e]" data-testid="sale-order-code">PEDIDO DE VENDA Nº {model.code}</div>
          <div className="text-sm font-bold text-[#1e3a6e]">{model.dateLabel}</div>
        </div>

        <table className="mt-2 w-full border-collapse text-[10.5px] leading-tight" data-testid="sale-order-conditions">
          <tbody>
            {model.summaryRows.map((row) => (
              <tr key={row.label} className="border-b border-[#e5e9f0]" style={{ borderBottomWidth: '0.5px' }}>
                <th className="w-[170px] py-px pr-2 text-left align-baseline font-semibold text-[#1e3a6e]">{row.label}</th>
                <td className="py-px text-left align-baseline text-[#1e3a6e]">{row.value}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <section className="mt-2">
          <div className={H}>DADOS DO CLIENTE</div>
          <table className="w-full border-collapse text-[11px]">
            <tbody>
              <Row k1="Razão social:" v1={c.legalName} k2="Nome fantasia:" v2={c.name} tone={tone} />
              <Row k1="CNPJ/CPF:" v1={c.cnpj} k2="Inscrição estadual:" v2={c.ie} tone={tone} testId="sale-order-cnpj" />
              <Row k1="Endereço:" v1={c.address} k2="CEP:" v2={c.cep} tone={tone} />
              <Row k1="Cidade/UF:" v1={c.cityUf} k2="Telefone:" v2={c.phone} tone={tone} />
              <tr>
                <td className="w-[15%] whitespace-nowrap border border-[#cdd7e6] bg-[#fafbfd] px-1.5 py-0.5 font-bold">E-mail:</td>
                <td colSpan={3} className={`border border-[#cdd7e6] px-1.5 py-0.5 ${tone(c.email)}`}>{c.email}</td>
              </tr>
            </tbody>
          </table>
        </section>

        <ItemsSection title="PRODUTOS" lines={model.products} totalLabel="TOTAL DE PRODUTOS" total={model.totals.products} testId="sale-order-products" />
        <ItemsSection title="SERVIÇOS" lines={model.services} totalLabel="TOTAL DE SERVIÇOS" total={model.totals.services} testId="sale-order-services" />

        <div className="mt-2 ml-auto w-[270px] border border-[#cdd7e6] text-[11px]">
          {model.totals.showFreight ? <div className="flex justify-between border-b border-[#e5eaf2] px-2 py-0.5"><span>FRETE:</span><span>{model.totals.freight}</span></div> : null}
          {model.totals.showDiscount ? <div className="flex justify-between border-b border-[#e5eaf2] px-2 py-0.5"><span>DESCONTO:</span><span>- {model.totals.discount}</span></div> : null}
          <div className="flex justify-between px-2 py-0.5 font-bold text-[#1e3a6e]" data-testid="sale-order-total"><span>VALOR TOTAL:</span><span>{model.totals.total}</span></div>
        </div>

        <section className="mt-2">
          <div className={H}>DADOS DO PAGAMENTO</div>
          <table className="w-full border-collapse text-[11px]">
            <tbody>
              <tr>
                <td className="w-[18%] whitespace-nowrap border border-[#cdd7e6] bg-[#fafbfd] px-1.5 py-0.5 font-bold">Forma de pagamento:</td>
                <td className={`border border-[#cdd7e6] px-1.5 py-0.5 ${tone(model.paymentMethod)}`}>{model.paymentMethod}</td>
                {model.paymentCondition ? (
                  <>
                    <td className="w-[12%] whitespace-nowrap border border-[#cdd7e6] bg-[#fafbfd] px-1.5 py-0.5 font-bold">Condição:</td>
                    <td className="border border-[#cdd7e6] px-1.5 py-0.5">{model.paymentCondition}</td>
                  </>
                ) : null}
              </tr>
            </tbody>
          </table>
          {model.paymentRows.length ? (
            <table className="w-full border-collapse text-[11px]">
              <thead>
                <tr className="bg-[#fafbfd] text-left text-[10px] uppercase">
                  <th className={TD}>Parcela</th>
                  <th className={TD}>Vencimento</th>
                  <th className={`${TD} text-right`}>Valor</th>
                  <th className={TD}>Forma de pagamento</th>
                </tr>
              </thead>
              <tbody>
                {model.paymentRows.map((r) => (
                  <tr key={`${r.number}|${r.due}`}>
                    <td className={TD}>{r.number}</td>
                    <td className={TD}>{r.due}</td>
                    <td className={`${TD} text-right whitespace-nowrap`}>{r.amount}</td>
                    <td className={TD}>{r.method}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
        </section>

        {model.notes.length ? (
          <section className="mt-2" data-testid="sale-order-notes">
            <div className={H}>OBSERVAÇÕES</div>
            <div className="border border-[#cdd7e6] px-2 py-1 text-[10.5px] leading-snug">
              {model.notes.map((line, i) => (
                <p key={`${i}|${line}`} className="mb-1">{line}</p>
              ))}
            </div>
          </section>
        ) : null}
        <div className="mt-1 text-right text-[9.5px] text-[#6b7280]">Pedido de venda Nº {model.code} · {model.brandTitle}</div>
      </main>
    </div>
  );
}

function ItemsSection({ title, lines, totalLabel, total, testId }: { title: string; lines: SaleOrderDocumentLine[]; totalLabel: string; total: string; testId: string }) {
  if (!lines.length) return null;
  return (
    <section className="mt-2" data-testid={testId}>
      <div className={H}>{title}</div>
      <table className="w-full border-collapse text-[11px]">
        <thead>
          <tr className="bg-[#fafbfd] text-left text-[10px] uppercase">
            <th className={TD}>Item</th>
            <th className={TD}>Código</th>
            <th className={TD}>Nome</th>
            <th className={`${TD} text-center`}>Und.</th>
            <th className={`${TD} text-right`}>Qtd.</th>
            <th className={`${TD} text-right`}>Valor unit.</th>
            <th className={`${TD} text-right`}>Desc.</th>
            <th className={`${TD} text-right`}>Subtotal</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.index}>
              <td className={TD}>{l.index}</td>
              <td className={TD}>{l.code}</td>
              <td className={TD}>{l.name}{l.detail ? <div className="text-[10px] text-[#6b7280]">{l.detail}</div> : null}</td>
              <td className={`${TD} text-center`}>{l.unit}</td>
              <td className={`${TD} text-right whitespace-nowrap`}>{l.qty}</td>
              <td className={`${TD} text-right whitespace-nowrap`}>{l.unitPrice}</td>
              <td className={`${TD} text-right whitespace-nowrap`}>{l.discount}</td>
              <td className={`${TD} text-right whitespace-nowrap`}>{l.subtotal}</td>
            </tr>
          ))}
          <tr className="bg-[#fafbfd] font-bold">
            <td className={TD} colSpan={7}>{totalLabel}</td>
            <td className={`${TD} text-right whitespace-nowrap`}>{total}</td>
          </tr>
        </tbody>
      </table>
    </section>
  );
}

function Row({ k1, v1, k2, v2, tone, testId }: { k1: string; v1: string; k2: string; v2: string; tone: (v: string) => string; testId?: string }) {
  return (
    <tr>
      <td className="w-[15%] whitespace-nowrap border border-[#cdd7e6] bg-[#fafbfd] px-1.5 py-0.5 font-bold">{k1}</td>
      <td className={`w-[35%] border border-[#cdd7e6] px-1.5 py-0.5 ${tone(v1)}`} data-testid={testId}>{v1}</td>
      <td className="w-[15%] whitespace-nowrap border border-[#cdd7e6] bg-[#fafbfd] px-1.5 py-0.5 font-bold">{k2}</td>
      <td className={`w-[35%] border border-[#cdd7e6] px-1.5 py-0.5 ${tone(v2)}`}>{v2}</td>
    </tr>
  );
}

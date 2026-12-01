// ============================================================================
// Texto obrigatório de <infCpl> (infAdic) da NF-e (mod. 55) emitida pelo STI-hub.
// Impresso no DANFE em DADOS ADICIONAIS > INFORMAÇÕES COMPLEMENTARES, antes de
// qualquer outra observação, separado por " - ". Não altera CNPJ nem o emitente
// (Trava Fiscal).
// ============================================================================

/** Texto literal pedido para Informações complementares / Inf. Contribuinte. */
export const NFE_INF_CONTRIBUINTE_CPL =
  'Inf. Contribuinte: Empresa ME ou EPP optante pelo simples nacional, nao gera direito a credito fiscal de ISS e IPI';

/** Valor padrão do campo Informações complementares da NF-e nas Configurações Fiscais. */
export const DEFAULT_NFE_ADDITIONAL_INFO = NFE_INF_CONTRIBUINTE_CPL;

const LEADING_NOTICE_RE =
  /^(?:Inf\.\s*Contribuinte:\s*)?Empresa ME ou EPP optante pelo simples nacional,\s*n[aã]o gera direito a cr[eé]dito fiscal de ISS e IPI/i;

/**
 * Garante o texto obrigatório no início de infCpl.
 * Se já houver outra observação, ela é mantida depois de " - ".
 * Se o texto atual for só o aviso (com ou sem prefixo/acentos), devolve o literal exato,
 * sem duplicar.
 */
export function ensureNfeInfContribuinteCpl(existing: string | null | undefined): string {
  const required = NFE_INF_CONTRIBUINTE_CPL;
  const raw = String(existing ?? '').trim();
  if (!raw) return required;
  const lead = LEADING_NOTICE_RE.exec(raw);
  if (lead && lead.index === 0) {
    const rest = raw.slice(lead[0].length).replace(/^\s*[-–—]\s*/, '').trim();
    return rest ? `${required} - ${rest}` : required;
  }
  return `${required} - ${raw}`;
}

function unescapeXmlText(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

/** Monta o texto de Informações complementares a partir do rascunho gravado ou do XML. */
export function productNfeComplementaryFromStored(input: {
  form?: unknown;
  xmlContent?: string | null;
}): string {
  const form = input.form as { additionalInfo?: { complementary?: string } } | undefined;
  const fromForm = String(form?.additionalInfo?.complementary || '').trim();
  const xml = String(input.xmlContent || '');
  const fromXml = (xml.match(/<infCpl>([\s\S]*?)<\/infCpl>/i) || [])[1] || '';
  return ensureNfeInfContribuinteCpl(fromForm || unescapeXmlText(fromXml));
}

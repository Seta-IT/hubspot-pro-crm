// Exportação STI-hub → GestãoClick (orçamentos).
// O id do GC e o log ficam no JSON da proposta (gestaoClickOrcamentoId + gestaoClickExport).
// A chamada HTTP não bloqueia o salvamento: a fila dispara depois do return.
// Propostas prop-gc-* ou com gcSource não são reexportadas.

import type {
  Company,
  ErpCatalogItem,
  ErpCommercialProposal,
  ErpProposalGcExportLogEntry,
  ErpProposalGcExportState,
  ErpProposalItem,
  ErpProposalStatus,
} from '../../db/types';
import type { GcOrcamentoWriteRequest, GcOrcamentoWriteResult } from './gestaoclick-orcamento-write';
import { gcExportNetworkBlocked, gcProposalExportEnabled, postOrPutGestaoClickOrcamento } from './gestaoclick-orcamento-write';
import { getEffectiveGestaoClickCredentials } from './gestaoclick-client';
import { gestaoClickFetch } from './gestaoclick-http';

export { gcProposalExportEnabled };

/** Loja Matriz do GestãoClick. O orçamento não tem coluna de CNPJ do emitente; a loja é o emitente. */
export const GC_EXPORT_EMITTER = {
  lojaId: '118887',
  nomeLoja: 'Matriz',
  cnpj: '14.806.925/0001-32',
} as const;

export const GC_EXPORT_BACKOFF_MS = [5_000, 30_000, 120_000, 600_000, 1_800_000] as const;
const LOG_LIMIT = 20;

export type GcExportTransport = (req: GcOrcamentoWriteRequest) => Promise<GcOrcamentoWriteResult>;

export interface GcExportLookups {
  clienteId?: string | null;
  /** Número já usado no GC por outro cliente: o POST não manda `codigo`. */
  omitCodigo?: boolean;
  catalog?: Array<Pick<ErpCatalogItem, 'id' | 'gestaoClickId' | 'gestaoClickCode'>>;
}

export interface ProposalGcExportStore {
  getProposal(id: string): ErpCommercialProposal | null;
  recordProposalGcExport(id: string, state: ErpProposalGcExportState, orcamentoId: string | null): void;
  lookupsFor(proposal: ErpCommercialProposal): GcExportLookups;
  listProposals(): ErpCommercialProposal[];
}

export interface GcExportPlanItem {
  id: string;
  code: string;
  action: 'CREATE' | 'UPDATE';
  orcamentoId: string | null;
}

export interface GcExportPlan {
  exportable: GcExportPlanItem[];
  skipped: Array<{ id: string; code: string; reason: string }>;
}

let autoFlushOverride: boolean | null = null;
let transportOverride: GcExportTransport | null = null;
let chain: Promise<void> = Promise.resolve();

export function setProposalGcExportAutoFlush(on: boolean | null): void {
  autoFlushOverride = on;
}

export function setProposalGcExportTransport(transport: GcExportTransport | null): void {
  transportOverride = transport;
}

export function proposalGcExportAutoFlushEnabled(): boolean {
  if (!gcProposalExportEnabled()) return false;
  if (autoFlushOverride !== null) return autoFlushOverride;
  return !gcExportNetworkBlocked();
}

export function flushProposalGcExportQueue(): Promise<void> {
  return chain;
}

export function sanitizeGcExportMessage(message: string): string {
  return String(message || '')
    .replace(/access-token['"]?\s*[:=]\s*\S+/gi, 'access-token=[redacted]')
    .replace(/secret-access-token['"]?\s*[:=]\s*\S+/gi, 'secret-access-token=[redacted]')
    .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/[A-Za-z0-9_-]{24,}/g, '[redacted]')
    .slice(0, 500);
}

/** Mesma regra do assistente: id prop-gc-<n> ou gcSource.id. O id gravado na exportação não conta. */
export function proposalCameFromGestaoClick(p: {
  id?: string | null;
  gcSource?: { id?: string | null } | null;
} | null | undefined): boolean {
  if (p?.gcSource && String(p.gcSource.id || '').trim()) return true;
  return /^prop-gc-\d+$/.test(String(p?.id || ''));
}

export type GcClienteMetodo = 'comp-gc' | 'cnpj' | 'nome';

export interface GcClienteHit {
  id: string;
  nome: string;
  cnpjDigits: string;
}

export interface GcOrcamentoHit {
  id: string;
  codigo: string;
  clienteId: string | null;
}

/** Leitura do GC usada só para achar cliente e número. Os testes injetam um mock. */
export interface GcExportDirectory {
  getCliente(id: string): Promise<GcClienteHit | null>;
  findClientesByCnpj(digits: string): Promise<GcClienteHit[]>;
  findClientesByNome(nome: string): Promise<GcClienteHit[]>;
  findOrcamentoByCodigo(codigo: string): Promise<GcOrcamentoHit | null>;
}

export interface GcClienteResolution {
  clienteId: string | null;
  metodo: GcClienteMetodo | null;
  motivo: 'cliente_nao_encontrado' | null;
}

export interface GcExportPreviewRow {
  id: string;
  code: string;
  acao: 'CREATE' | 'UPDATE' | 'SKIP';
  clienteId: string | null;
  metodo: GcClienteMetodo | null;
  conflitoNumero: boolean;
  pulada: boolean;
  motivo: string | null;
  orcamentoId: string | null;
}

export function normalizeGcClienteNome(value: string | null | undefined): string {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function cnpjDigitsOf(value: string | null | undefined): string {
  const digits = String(value || '').replace(/\D+/g, '');
  return digits.length === 11 || digits.length === 14 ? digits : '';
}

export function parseGcCodeList(raw: string | undefined): Set<string> {
  return new Set(
    String(raw || '')
      .split(/[,;\s]+/)
      .map((part) => part.trim())
      .filter(Boolean)
  );
}

export function parseGcExportCliArgs(argv: string[]): {
  file: string;
  apply: boolean;
  only: Set<string>;
  exclude: Set<string>;
} {
  const fileAt = argv.indexOf('--file');
  const file = fileAt >= 0 ? String(argv[fileAt + 1] || '') : '';
  const read = (flag: string) => {
    const at = argv.indexOf(flag);
    if (at < 0) return new Set<string>();
    const raw = argv[at + 1];
    if (!raw || raw.startsWith('--')) return new Set<string>();
    return parseGcCodeList(raw);
  };
  return { file, apply: argv.includes('--apply'), only: read('--only'), exclude: read('--exclude') };
}

/** Uma busca por chave nesta execução. */
export function createGcExportLookupCache(directory: GcExportDirectory): GcExportDirectory {
  const clientes = new Map<string, Promise<GcClienteHit | null>>();
  const cnpjs = new Map<string, Promise<GcClienteHit[]>>();
  const nomes = new Map<string, Promise<GcClienteHit[]>>();
  const orcamentos = new Map<string, Promise<GcOrcamentoHit | null>>();
  return {
    getCliente(id) {
      const key = String(id || '').trim();
      let pending = clientes.get(key);
      if (!pending) {
        pending = directory.getCliente(key);
        clientes.set(key, pending);
      }
      return pending;
    },
    findClientesByCnpj(digits) {
      const key = cnpjDigitsOf(digits) || String(digits || '').replace(/\D+/g, '');
      let pending = cnpjs.get(key);
      if (!pending) {
        pending = directory.findClientesByCnpj(key);
        cnpjs.set(key, pending);
      }
      return pending;
    },
    findClientesByNome(nome) {
      const key = normalizeGcClienteNome(nome);
      let pending = nomes.get(key);
      if (!pending) {
        pending = directory.findClientesByNome(nome);
        nomes.set(key, pending);
      }
      return pending;
    },
    findOrcamentoByCodigo(codigo) {
      const key = String(codigo || '').trim();
      let pending = orcamentos.get(key);
      if (!pending) {
        pending = directory.findOrcamentoByCodigo(key);
        orcamentos.set(key, pending);
      }
      return pending;
    },
  };
}

export function offlineGcExportDirectory(): GcExportDirectory {
  return {
    getCliente: async () => null,
    findClientesByCnpj: async () => [],
    findClientesByNome: async () => [],
    findOrcamentoByCodigo: async () => null,
  };
}

function clienteHit(row: Record<string, unknown> | null | undefined): GcClienteHit | null {
  if (!row) return null;
  const id = String(row.id || '').trim();
  if (!id) return null;
  return {
    id,
    nome: String(row.razao_social || row.nome || '').trim(),
    cnpjDigits: String(row.cnpj || row.cpf_cnpj || row.cpf || '').replace(/\D+/g, ''),
  };
}

function rowsOf(json: unknown): Record<string, unknown>[] {
  if (!json || typeof json !== 'object') return [];
  const data = (json as { data?: unknown }).data;
  if (Array.isArray(data)) return data.filter((row) => row && typeof row === 'object') as Record<string, unknown>[];
  if (data && typeof data === 'object') return [data as Record<string, unknown>];
  return [];
}

async function gcGetJson(path: string): Promise<unknown | null> {
  if (gcExportNetworkBlocked()) return null;
  const creds = getEffectiveGestaoClickCredentials();
  if (!creds?.accessToken || !creds.secretAccessToken) return null;
  const base = (creds.apiBaseUrl || 'https://api.gestaoclick.com/api').replace(/\/+$/, '');
  const clean = path.startsWith('/') ? path : `/${path}`;
  try {
    const res = await gestaoClickFetch(`${base}${clean}`, {
      method: 'GET',
      headers: {
        'access-token': creds.accessToken,
        'secret-access-token': creds.secretAccessToken,
        Accept: 'application/json',
      },
    });
    if (!res.ok) return null;
    return await res.json();
  } catch (err) {
    console.error('[gc-export] leitura', sanitizeGcExportMessage(err instanceof Error ? err.message : String(err)));
    return null;
  }
}

/** GET reais. Não é usado nos testes: o CLI recebe um diretório falso. */
export function liveGcExportDirectory(): GcExportDirectory {
  return {
    async getCliente(id) {
      const json = await gcGetJson(`/clientes/${encodeURIComponent(id)}`);
      return clienteHit(rowsOf(json)[0]);
    },
    async findClientesByCnpj(digits) {
      const json = await gcGetJson(`/clientes?cpf_cnpj=${encodeURIComponent(digits)}`);
      return rowsOf(json).map((row) => clienteHit(row)).filter((hit): hit is GcClienteHit => Boolean(hit));
    },
    async findClientesByNome(nome) {
      const json = await gcGetJson(`/clientes?nome=${encodeURIComponent(nome)}`);
      return rowsOf(json).map((row) => clienteHit(row)).filter((hit): hit is GcClienteHit => Boolean(hit));
    },
    async findOrcamentoByCodigo(codigo) {
      const json = await gcGetJson(`/orcamentos?codigo=${encodeURIComponent(codigo)}`);
      const row = rowsOf(json).find((item) => String(item.codigo || '').trim() === codigo);
      if (!row) return null;
      const id = String(row.id || '').trim();
      if (!id) return null;
      const clienteId = String(row.cliente_id || '').trim();
      return { id, codigo: String(row.codigo || codigo), clienteId: clienteId || null };
    },
  };
}

export async function resolveGcClienteForProposal(
  proposal: { companyId?: string | null; companyName?: string | null; companyCnpj?: string | null },
  company: { name?: string | null; cnpj?: string | null } | null | undefined,
  directory: GcExportDirectory
): Promise<GcClienteResolution> {
  const fromCompany = String(proposal.companyId || '').match(/^comp-gc-(\d+)$/);
  if (fromCompany) {
    const confirmed = await directory.getCliente(fromCompany[1]);
    if (confirmed?.id) return { clienteId: confirmed.id, metodo: 'comp-gc', motivo: null };
  }
  const digits = [cnpjDigitsOf(company?.cnpj), cnpjDigitsOf(proposal.companyCnpj)].filter((value, index, all) => value && all.indexOf(value) === index);
  for (const cnpj of digits) {
    const found = (await directory.findClientesByCnpj(cnpj)).filter((hit) => hit.cnpjDigits === cnpj);
    if (found.length === 1) return { clienteId: found[0].id, metodo: 'cnpj', motivo: null };
  }
  const names = [company?.name, proposal.companyName]
    .map((name) => String(name || '').trim())
    .filter((name, index, all) => name && all.findIndex((other) => normalizeGcClienteNome(other) === normalizeGcClienteNome(name)) === index);
  for (const name of names) {
    const wanted = normalizeGcClienteNome(name);
    const found = (await directory.findClientesByNome(name)).filter((hit) => normalizeGcClienteNome(hit.nome) === wanted);
    if (found.length === 1) return { clienteId: found[0].id, metodo: 'nome', motivo: null };
  }
  return { clienteId: null, metodo: null, motivo: 'cliente_nao_encontrado' };
}

export async function assessGcNumeroConflict(
  code: string,
  clienteId: string | null,
  knownOrcamentoId: string | null,
  directory: GcExportDirectory
): Promise<{ conflito: boolean; existingId: string | null }> {
  const numero = String(code || '').trim();
  if (!/^\d+$/.test(numero) || !clienteId) return { conflito: false, existingId: null };
  const existing = await directory.findOrcamentoByCodigo(numero);
  if (!existing) return { conflito: false, existingId: null };
  if (knownOrcamentoId && existing.id === knownOrcamentoId) return { conflito: false, existingId: existing.id };
  if (existing.clienteId && existing.clienteId === clienteId) return { conflito: false, existingId: existing.id };
  return { conflito: true, existingId: null };
}

export async function buildGcExportPreview(
  proposals: ErpCommercialProposal[],
  directory: GcExportDirectory,
  opts: { only?: Set<string>; exclude?: Set<string> } = {}
): Promise<GcExportPreviewRow[]> {
  const only = opts.only || new Set<string>();
  const exclude = opts.exclude || new Set<string>();
  const rows: GcExportPreviewRow[] = [];
  const seenGc = new Set<string>();
  for (const proposal of proposals || []) {
    if (!proposal?.id) continue;
    const code = String(proposal.code || '').trim();
    const base = {
      id: proposal.id,
      code,
      clienteId: null as string | null,
      metodo: null as GcClienteMetodo | null,
      conflitoNumero: false,
      orcamentoId: knownGcOrcamentoId(proposal),
    };
    if (only.size > 0 && !only.has(code)) {
      rows.push({ ...base, acao: 'SKIP', pulada: true, motivo: 'fora de --only' });
      continue;
    }
    if (exclude.has(code)) {
      rows.push({ ...base, acao: 'SKIP', pulada: true, motivo: 'exclude' });
      continue;
    }
    if (proposalCameFromGestaoClick(proposal)) {
      rows.push({ ...base, acao: 'SKIP', pulada: true, motivo: 'origem GestãoClick' });
      continue;
    }
    if (base.orcamentoId && seenGc.has(base.orcamentoId)) {
      rows.push({ ...base, acao: 'SKIP', pulada: true, motivo: 'id do GestãoClick já visto nesta carga' });
      continue;
    }
    const resolved = await resolveGcClienteForProposal(proposal, null, directory);
    if (!resolved.clienteId) {
      rows.push({ ...base, acao: 'SKIP', pulada: true, motivo: 'cliente_nao_encontrado' });
      continue;
    }
    const numero = await assessGcNumeroConflict(code, resolved.clienteId, base.orcamentoId, directory);
    const orcamentoId = base.orcamentoId || numero.existingId;
    if (orcamentoId && seenGc.has(orcamentoId) && orcamentoId !== base.orcamentoId) {
      rows.push({
        ...base,
        acao: 'SKIP',
        clienteId: resolved.clienteId,
        metodo: resolved.metodo,
        pulada: true,
        motivo: 'id do GestãoClick já visto nesta carga',
      });
      continue;
    }
    if (orcamentoId) seenGc.add(orcamentoId);
    rows.push({
      ...base,
      acao: orcamentoId ? 'UPDATE' : 'CREATE',
      clienteId: resolved.clienteId,
      metodo: resolved.metodo,
      conflitoNumero: numero.conflito,
      pulada: false,
      motivo: null,
      orcamentoId,
    });
  }
  return rows;
}

export function gestaoClickClienteId(
  proposal: { companyId?: string | null },
  company?: Pick<Company, 'customProperties'> | null
): string | null {
  const fromId = String(proposal.companyId || '').match(/^comp-gc-(\d+)$/);
  if (fromId) return fromId[1];
  const custom = company?.customProperties?.gestaoClickClientId;
  if (custom != null && String(custom).trim()) return String(custom).trim();
  return null;
}

export function gcExportBackoffMs(attempts: number): number {
  const i = Math.min(Math.max(attempts, 1), GC_EXPORT_BACKOFF_MS.length) - 1;
  return GC_EXPORT_BACKOFF_MS[i];
}

export function mapProposalStatusToGcSituacao(status: ErpProposalStatus | string | null | undefined): string {
  switch (String(status || '').trim().toUpperCase()) {
    case 'RASCUNHO':
      return 'Em aberto';
    case 'ENVIADA':
    case 'EM_NEGOCIACAO':
      return 'Em andamento';
    case 'APROVADA':
    case 'CONCRETIZADA':
    case 'CONVERTIDA_CONTRATO':
      return 'Concretizado';
    case 'FATURAMENTO':
      return 'Faturamento';
    case 'RECUSADA':
    case 'CANCELADA':
      return 'Cancelado';
    default:
      return 'Em aberto';
  }
}

function isServiceItem(item: ErpProposalItem): boolean {
  if (item.itemType === 'SERVICE') return true;
  if (item.itemType === 'PRODUCT') return false;
  return item.fiscalNature === 'SERVICO_TECNICO_TI_TELECOM' || item.fiscalNature === 'SERVICO_COMUNICACAO_SCM_SVA';
}

function gcCatalogId(item: ErpProposalItem, lookups: GcExportLookups): string | undefined {
  const sku = String(item.sku || '').trim();
  const found = (lookups.catalog || []).find((c) => c && (c.gestaoClickCode === sku || c.id === sku));
  if (found?.gestaoClickId) return String(found.gestaoClickId);
  if (/^\d+$/.test(sku)) return sku;
  return undefined;
}

function lineDetails(item: ErpProposalItem): string {
  const text = String(item.lineDetails || item.details || '').trim();
  return text;
}

function pushLog(log: ErpProposalGcExportLogEntry[] | undefined, entry: ErpProposalGcExportLogEntry): ErpProposalGcExportLogEntry[] {
  return [...(log || []), { ...entry, message: sanitizeGcExportMessage(entry.message) }].slice(-LOG_LIMIT);
}

export function knownGcOrcamentoId(proposal: ErpCommercialProposal): string | null {
  const id = proposal.gestaoClickOrcamentoId || proposal.gestaoClickExport?.orcamentoId;
  const text = String(id || '').trim();
  return text || null;
}

/** Marca a fila no próprio objeto. Não chama a rede. */
export function stampProposalGcExportQueue(proposal: ErpCommercialProposal, now = new Date()): 'pending' | 'skipped' | 'unchanged' {
  // Flag desligada: a proposta não ganha marcador nenhum.
  if (!gcProposalExportEnabled()) return 'unchanged';
  if (proposalCameFromGestaoClick(proposal)) {
    if (proposal.gestaoClickExport?.origin === 'GESTAOCLICK' && proposal.gestaoClickExport.status === 'SKIPPED') {
      return 'unchanged';
    }
    const orcamentoId = proposal.gcSource?.id || String(proposal.id || '').replace(/^prop-gc-/, '') || null;
    proposal.gestaoClickExport = {
      origin: 'GESTAOCLICK',
      status: 'SKIPPED',
      orcamentoId,
      attempts: proposal.gestaoClickExport?.attempts || 0,
      log: pushLog(proposal.gestaoClickExport?.log, {
        at: now.toISOString(),
        ok: true,
        action: 'SKIP',
        message: 'Proposta de origem GestãoClick; não reexportada.',
      }),
    };
    return 'skipped';
  }
  const prev = proposal.gestaoClickExport;
  const orcamentoId = knownGcOrcamentoId(proposal);
  proposal.gestaoClickOrcamentoId = orcamentoId;
  proposal.gestaoClickExport = {
    origin: 'STI_HUB',
    status: 'PENDING',
    orcamentoId,
    attempts: prev?.origin === 'STI_HUB' ? prev.attempts || 0 : 0,
    nextRetryAt: null,
    lastAttemptAt: prev?.lastAttemptAt || null,
    lastSuccessAt: prev?.lastSuccessAt || null,
    lastError: prev?.lastError || null,
    log: prev?.origin === 'STI_HUB' ? prev.log || [] : [],
  };
  return 'pending';
}

export function buildGcOrcamentoPayload(
  proposal: ErpCommercialProposal,
  lookups: GcExportLookups = {}
): Record<string, unknown> {
  const produtos: Array<{ produto: Record<string, unknown> }> = [];
  const servicos: Array<{ servico: Record<string, unknown> }> = [];
  for (const item of proposal.items || []) {
    const qty = Math.max(1, Number(item.quantity || 1));
    const unit = Number(item.unitPrice || 0);
    const total = Number(item.subtotal ?? item.totalMonthly ?? qty * unit);
    const details = lineDetails(item);
    const gcId = gcCatalogId(item, lookups);
    const row: Record<string, unknown> = {
      ...(gcId ? (isServiceItem(item) ? { servico_id: gcId } : { produto_id: gcId }) : {}),
      ...(isServiceItem(item) ? { nome_servico: item.description } : { nome_produto: item.description }),
      ...(details ? { detalhes: details } : {}),
      quantidade: qty,
      valor_venda: unit,
      valor_total: total,
      desconto_valor: Number(item.discountAmount || 0),
      desconto_porcentagem: Number(item.discountPercent || 0),
      ...(item.discountType ? { tipo_desconto: item.discountType } : {}),
      sigla_unidade: item.unit || (isServiceItem(item) ? 'SV' : 'UN'),
    };
    if (isServiceItem(item)) servicos.push({ servico: row });
    else produtos.push({ produto: row });
  }

  const installments = Array.isArray(proposal.installments) ? proposal.installments : [];
  const pagamentos = installments.map((inst) => ({
    pagamento: {
      data_vencimento: inst.dueDate,
      valor: Number(inst.amount || 0),
      nome_forma_pagamento: inst.paymentMethod || '',
      ...(inst.notes ? { observacao: inst.notes } : {}),
    },
  }));
  let intervalo: number | null = null;
  if (installments.length >= 2) {
    const a = Date.parse(installments[0].dueDate);
    const b = Date.parse(installments[1].dueDate);
    if (Number.isFinite(a) && Number.isFinite(b)) intervalo = Math.max(0, Math.round((b - a) / 86_400_000));
  }

  const introducao = String(proposal.introductionText || '').trim();
  const observacoes = [proposal.commercialNotes, proposal.technicalClauses]
    .map((s) => String(s || '').trim())
    .filter((s, i, arr) => s && arr.indexOf(s) === i && s !== introducao)
    .join('\n\n');
  const code = String(proposal.code || '').trim();
  const clienteId = lookups.clienteId || null;
  const sendCodigo = /^\d+$/.test(code) && lookups.omitCodigo !== true;

  return {
    ...(sendCodigo ? { codigo: code } : {}),
    ...(clienteId ? { cliente_id: clienteId } : {}),
    nome_cliente: proposal.companyName || '',
    nome_vendedor: proposal.sellerName || '',
    data: String(proposal.proposalDate || proposal.createdAt || '').slice(0, 10),
    previsao_entrega: proposal.deliveryForecast || proposal.validUntil || '',
    validade: proposal.deliveryLeadTime || proposal.validUntil || '',
    nome_situacao: mapProposalStatusToGcSituacao(proposal.status),
    aos_cuidados_de: proposal.careOf || proposal.contactName || '',
    introducao,
    observacoes,
    observacoes_interna: String(proposal.internalNotes || ''),
    valor_frete: Number(proposal.shippingCost || 0),
    desconto_valor: Number(proposal.discountAmount || 0),
    desconto_porcentagem: Number(proposal.discountPercentGlobal || 0),
    condicao_pagamento: proposal.paymentCondition || '',
    numero_parcelas: installments.length,
    ...(installments[0]?.dueDate ? { data_primeira_parcela: installments[0].dueDate } : {}),
    ...(intervalo != null ? { intervalo_dias: intervalo } : {}),
    loja_id: GC_EXPORT_EMITTER.lojaId,
    nome_loja: GC_EXPORT_EMITTER.nomeLoja,
    produtos,
    servicos,
    pagamentos,
  };
}

export function mergeImportedGcProposals<T extends ErpCommercialProposal>(existing: T[], incoming: T[]): T[] {
  const ids = new Set(existing.map((p) => p.id));
  const gcIds = new Set(
    existing
      .map((p) => {
        const src = p.gcSource?.id || p.gestaoClickOrcamentoId || p.gestaoClickExport?.orcamentoId;
        if (src) return String(src);
        const m = String(p.id || '').match(/^prop-gc-(\d+)$/);
        return m ? m[1] : '';
      })
      .filter(Boolean)
  );
  const added: T[] = [];
  for (const prop of incoming || []) {
    if (!prop?.id || ids.has(prop.id)) continue;
    const m = String(prop.id).match(/^prop-gc-(\d+)$/);
    const gid = String(prop.gcSource?.id || prop.gestaoClickOrcamentoId || (m ? m[1] : '') || '');
    if (gid && gcIds.has(gid)) continue;
    added.push(prop);
    ids.add(prop.id);
    if (gid) gcIds.add(gid);
  }
  return added;
}

export function planInitialGcExport(proposals: ErpCommercialProposal[]): GcExportPlan {
  const exportable: GcExportPlanItem[] = [];
  const skipped: GcExportPlan['skipped'] = [];
  const seen = new Set<string>();
  for (const proposal of proposals || []) {
    if (!proposal?.id) continue;
    if (proposalCameFromGestaoClick(proposal)) {
      skipped.push({ id: proposal.id, code: String(proposal.code || ''), reason: 'origem GestãoClick' });
      continue;
    }
    const orcamentoId = knownGcOrcamentoId(proposal);
    if (orcamentoId && seen.has(orcamentoId)) {
      skipped.push({ id: proposal.id, code: String(proposal.code || ''), reason: 'id do GestãoClick já visto nesta carga' });
      continue;
    }
    if (orcamentoId) seen.add(orcamentoId);
    exportable.push({
      id: proposal.id,
      code: String(proposal.code || ''),
      action: orcamentoId ? 'UPDATE' : 'CREATE',
      orcamentoId,
    });
  }
  return { exportable, skipped };
}

function applyResult(
  proposal: ErpCommercialProposal,
  req: GcOrcamentoWriteRequest,
  result: GcOrcamentoWriteResult,
  now: Date,
  extra?: { clienteId?: string | null; clienteMetodo?: GcClienteMetodo | null; codeMap?: ErpProposalGcExportState['codeMap'] }
): { state: ErpProposalGcExportState; orcamentoId: string | null } {
  const prev = proposal.gestaoClickExport;
  const attempts = (prev?.attempts || 0) + (result.ok ? 0 : 1);
  const orcamentoId = result.ok ? (result.id || knownGcOrcamentoId(proposal)) : knownGcOrcamentoId(proposal);
  const action = req.method === 'PUT' ? 'UPDATE' : 'CREATE';
  const codeMap = extra?.codeMap
    ? {
        ...extra.codeMap,
        gcId: orcamentoId || extra.codeMap.gcId,
        gcCode: result.codigo || extra.codeMap.gcCode,
      }
    : prev?.codeMap || null;
  const state: ErpProposalGcExportState = {
    origin: 'STI_HUB',
    status: result.ok ? 'SYNCED' : 'FAILED',
    orcamentoId,
    clienteId: extra?.clienteId ?? prev?.clienteId ?? null,
    clienteMetodo: extra?.clienteMetodo ?? prev?.clienteMetodo ?? null,
    codeMap,
    attempts: result.ok ? 0 : attempts,
    nextRetryAt: result.ok ? null : new Date(now.getTime() + gcExportBackoffMs(attempts)).toISOString(),
    lastAttemptAt: now.toISOString(),
    lastSuccessAt: result.ok ? now.toISOString() : prev?.lastSuccessAt || null,
    lastError: result.ok ? null : sanitizeGcExportMessage(result.message || 'falha'),
    log: pushLog(prev?.log, {
      at: now.toISOString(),
      ok: result.ok,
      action,
      httpStatus: result.status,
      message: result.ok
        ? `Orçamento ${orcamentoId || ''} ${action === 'CREATE' ? 'criado' : 'atualizado'} no GestãoClick.`
        : result.message || 'falha',
    }),
  };
  return { state, orcamentoId };
}

function dueForRetry(proposal: ErpCommercialProposal, now: number, force: boolean): boolean {
  if (proposalCameFromGestaoClick(proposal)) return false;
  const state = proposal.gestaoClickExport;
  if (!state || state.origin !== 'STI_HUB') return force;
  if (state.status === 'SKIPPED') return false;
  if (state.status === 'PENDING') return true;
  if (state.status === 'SYNCED') return force;
  if (force) return true;
  if (!state.nextRetryAt) return true;
  const at = Date.parse(state.nextRetryAt);
  return !Number.isFinite(at) || at <= now;
}

async function persistMarker(proposal: ErpCommercialProposal): Promise<void> {
  if (gcExportNetworkBlocked()) return;
  if (!process.env.DATABASE_URL) return;
  try {
    const { getPostgresPool, isPostgresEnabled } = await import('../../db/postgres');
    if (!isPostgresEnabled()) return;
    const pool = getPostgresPool();
    if (!pool) return;
    const { persistProposalGcExportMarker } = await import('../../db/proposal-store');
    await persistProposalGcExportMarker(pool, proposal);
  } catch (err) {
    console.error('[gc-export] falha ao gravar o marcador na tabela', sanitizeGcExportMessage(err instanceof Error ? err.message : String(err)));
  }
}

export interface GcExportRunResult {
  action: 'MISSING' | 'SKIP' | 'WAIT' | 'DRY_RUN' | 'SYNCED' | 'FAILED';
  payload?: Record<string, unknown>;
  state?: ErpProposalGcExportState;
}

export async function runProposalGcExport(
  store: ProposalGcExportStore,
  proposalId: string,
  opts: {
    transport?: GcExportTransport;
    dryRun?: boolean;
    force?: boolean;
    now?: Date;
    clienteId?: string | null;
    clienteMetodo?: GcClienteMetodo | null;
    omitCodigo?: boolean;
    codeMap?: ErpProposalGcExportState['codeMap'];
  } = {}
): Promise<GcExportRunResult> {
  const proposal = store.getProposal(proposalId);
  if (!proposal) return { action: 'MISSING' };
  if (!opts.dryRun && !gcProposalExportEnabled()) return { action: 'SKIP' };
  if (proposalCameFromGestaoClick(proposal)) return { action: 'SKIP' };
  const now = opts.now || new Date();
  if (!dueForRetry(proposal, now.getTime(), opts.force === true)) {
    return { action: 'WAIT' };
  }
  const lookups = store.lookupsFor(proposal);
  const payload = buildGcOrcamentoPayload(proposal, {
    ...lookups,
    clienteId: opts.clienteId !== undefined ? opts.clienteId : lookups.clienteId,
    omitCodigo: opts.omitCodigo === true || lookups.omitCodigo === true,
  });
  if (opts.dryRun) return { action: 'DRY_RUN', payload };
  const orcamentoId = knownGcOrcamentoId(proposal);
  const req: GcOrcamentoWriteRequest = {
    method: orcamentoId ? 'PUT' : 'POST',
    path: orcamentoId ? `/orcamentos/${encodeURIComponent(orcamentoId)}` : '/orcamentos',
    body: payload,
  };
  const transport = opts.transport || transportOverride || postOrPutGestaoClickOrcamento;
  let result: GcOrcamentoWriteResult;
  try {
    result = await transport(req);
  } catch (err) {
    result = { ok: false, status: 0, message: err instanceof Error ? err.message : 'falha' };
  }
  result = { ...result, message: sanitizeGcExportMessage(result.message) };
  const applied = applyResult(proposal, req, result, now, {
    clienteId: opts.clienteId,
    clienteMetodo: opts.clienteMetodo,
    codeMap: opts.codeMap,
  });
  try {
    store.recordProposalGcExport(proposal.id, applied.state, applied.orcamentoId);
  } catch (err) {
    console.error('[gc-export] falha ao registrar a tentativa', sanitizeGcExportMessage(err instanceof Error ? err.message : String(err)));
  }
  const saved = store.getProposal(proposal.id) || proposal;
  await persistMarker(saved);
  return { action: result.ok ? 'SYNCED' : 'FAILED', payload, state: applied.state };
}

export async function drainDueProposalGcExports(
  store: ProposalGcExportStore,
  limit = 5,
  opts: { transport?: GcExportTransport; now?: Date } = {}
): Promise<number> {
  if (!gcProposalExportEnabled()) return 0;
  const now = opts.now || new Date();
  const due = store
    .listProposals()
    .filter((p) => dueForRetry(p, now.getTime(), false))
    .slice(0, Math.max(0, limit));
  let n = 0;
  for (const proposal of due) {
    const res = await runProposalGcExport(store, proposal.id, { transport: opts.transport, now, force: false });
    if (res.action === 'SYNCED' || res.action === 'FAILED') n += 1;
  }
  return n;
}

export function scheduleProposalGcExport(store: ProposalGcExportStore, proposalId: string): void {
  if (!gcProposalExportEnabled()) return;
  if (!proposalGcExportAutoFlushEnabled()) return;
  const task = async () => {
    try {
      await runProposalGcExport(store, proposalId, { force: true });
      await drainDueProposalGcExports(store, 3);
    } catch (err) {
      console.error('[gc-export]', sanitizeGcExportMessage(err instanceof Error ? err.message : String(err)));
    }
  };
  chain = chain.then(task, task);
}

export async function reprocessProposalGcExports(
  store: ProposalGcExportStore,
  opts: { transport?: GcExportTransport; dryRun?: boolean; force?: boolean; now?: Date } = {}
): Promise<GcExportRunResult[]> {
  if (!opts.dryRun && !gcProposalExportEnabled()) return [];
  const now = opts.now || new Date();
  const force = opts.force === true;
  const targets = store.listProposals().filter((p) => dueForRetry(p, now.getTime(), force));
  const out: GcExportRunResult[] = [];
  for (const proposal of targets) {
    out.push(await runProposalGcExport(store, proposal.id, { transport: opts.transport, dryRun: opts.dryRun, now, force }));
  }
  return out;
}

export async function applyGcExportPreview(
  rows: GcExportPreviewRow[],
  proposals: ErpCommercialProposal[],
  opts: { transport?: GcExportTransport; now?: Date } = {}
): Promise<Array<GcExportRunResult & { id: string; motivo: string | null }>> {
  const byId = new Map(proposals.map((proposal) => [proposal.id, proposal]));
  const byRow = new Map(rows.map((row) => [row.id, row]));
  const store: ProposalGcExportStore = {
    getProposal: (id) => byId.get(id) || null,
    listProposals: () => [...byId.values()],
    lookupsFor: (proposal) => {
      const row = byRow.get(proposal.id);
      return { clienteId: row?.clienteId || null, omitCodigo: row?.conflitoNumero === true, catalog: [] };
    },
    recordProposalGcExport: (id, state, orcamentoId) => {
      const found = byId.get(id);
      if (!found) return;
      found.gestaoClickExport = state;
      found.gestaoClickOrcamentoId = orcamentoId;
    },
  };
  const out: Array<GcExportRunResult & { id: string; motivo: string | null }> = [];
  for (const row of rows) {
    if (row.pulada || !row.clienteId) {
      out.push({ id: row.id, action: 'SKIP', motivo: row.motivo || 'cliente_nao_encontrado' });
      continue;
    }
    const res = await runProposalGcExport(store, row.id, {
      transport: opts.transport,
      force: true,
      now: opts.now,
      clienteId: row.clienteId,
      clienteMetodo: row.metodo,
      omitCodigo: row.conflitoNumero,
      codeMap: {
        stiCode: row.code,
        gcCode: null,
        gcId: row.orcamentoId,
        conflitoNumero: row.conflitoNumero,
      },
    });
    out.push({ id: row.id, motivo: row.motivo, ...res });
  }
  return out;
}

export async function runProposalGcExportCli(
  argv: string[],
  deps: { directory?: GcExportDirectory } = {}
): Promise<number> {
  const args = parseGcExportCliArgs(argv);
  if (!args.file || args.file.startsWith('--')) {
    console.log('Uso: npx tsx scripts/export-proposals-to-gestaoclick.ts --dry-run --file propostas.json [--exclude 4726,4730] [--only 4745]');
    console.log('Sem --apply nada é enviado. A carga lê o JSON local e não abre o Neon.');
    return 0;
  }
  const fs = await import('fs');
  const raw = JSON.parse(fs.readFileSync(args.file, 'utf8')) as ErpCommercialProposal[];
  const list = Array.isArray(raw) ? raw : [];
  const directory = createGcExportLookupCache(
    deps.directory || (gcExportNetworkBlocked() || !getEffectiveGestaoClickCredentials() ? offlineGcExportDirectory() : liveGcExportDirectory())
  );
  const rows = await buildGcExportPreview(list, directory, { only: args.only, exclude: args.exclude });
  if (!args.apply) {
    console.log(JSON.stringify({ dryRun: true, propostas: rows }, null, 2));
    return 0;
  }
  if (!gcProposalExportEnabled()) {
    console.error('Recusado: GC_PROPOSAL_EXPORT_ENABLED está desligada. Nada foi enviado.');
    return 2;
  }
  if (gcExportNetworkBlocked()) {
    console.error('Recusado: --apply não envia ao GestãoClick a partir dos testes.');
    return 2;
  }
  const proposals = list.map((proposal) => ({ ...proposal }));
  const results = await applyGcExportPreview(rows, proposals, {});
  const outFile = `${args.file}.gc-export-result.json`;
  fs.writeFileSync(outFile, JSON.stringify({ apply: true, propostas: rows, results, proposals }, null, 2));
  const failed = results.filter((row) => row.action === 'FAILED').length;
  console.log(JSON.stringify({
    apply: true,
    outFile,
    ok: results.filter((row) => row.action === 'SYNCED').length,
    skipped: results.filter((row) => row.action === 'SKIP').length,
    failed,
  }, null, 2));
  return failed ? 1 : 0;
}

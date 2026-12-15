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
import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import os from 'os';
import fs from 'fs';
import path from 'path';
import type { GcOrcamentoWriteRequest, GcOrcamentoWriteResult } from './gestaoclick-orcamento-write';
import { assertGcApiHttps, gcExportNetworkBlocked, gcProposalExportEnabled, postOrPutGestaoClickOrcamento } from './gestaoclick-orcamento-write';

export { assertGcApiHttps };
import { getEffectiveGestaoClickCredentials } from './gestaoclick-client';
import { gestaoClickFetch } from './gestaoclick-http';

/** Leitura do GC sem resposta utilizável (erro, 429, timeout). Não é "não existe". */
export class GcReadIndeterminate extends Error {
  constructor(message = 'leitura indeterminada') {
    super(message);
    this.name = 'GcReadIndeterminate';
  }
}

const GC_GET_TIMEOUT_MS = 8000;
const GC_MAX_PER_SECOND = 3;
const gcReadTimes: number[] = [];

async function paceGcRead(): Promise<void> {
  const now = Date.now();
  while (gcReadTimes.length && now - gcReadTimes[0] >= 1000) gcReadTimes.shift();
  if (gcReadTimes.length >= GC_MAX_PER_SECOND) {
    const wait = 1000 - (now - gcReadTimes[0]) + 1;
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
  gcReadTimes.push(Date.now());
}

export function stiHubRefMarker(proposalId: string): string {
  return `[STI-hub ref: ${String(proposalId || '').trim()}]`;
}

function prepareStiHubText(text: string | null | undefined): string {
  return String(text || '').normalize('NFKC').replace(/[ \t]{2,}/g, ' ');
}

export function stripStiHubRefs(text: string | null | undefined): string {
  return prepareStiHubText(text)
    .replace(/[ \t]*\[\s*sti-hub\s+ref:\s*[^\]]*\][ \t]*/gi, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** A marca só vale numa linha inteira, sem texto antes ou depois. */
export function hasExactStiHubRef(text: string | null | undefined, proposalId: string): boolean {
  const id = String(proposalId || '').trim();
  if (!id) return false;
  return prepareStiHubText(text).split('\n').some((line) => {
    const match = line.trim().match(/^\[\s*sti-hub\s+ref:\s*(.*?)\s*\]$/i);
    return Boolean(match && match[1].trim() === id);
  });
}

export function gcPageCount(json: unknown): number {
  const meta = json && typeof json === 'object' ? (json as { meta?: { total_paginas?: unknown } }).meta : undefined;
  const pages = Number(meta?.total_paginas || 1);
  if (!Number.isFinite(pages) || pages < 1) return 1;
  return Math.min(Math.floor(pages), 250);
}

export { gcProposalExportEnabled };

/** Loja Matriz do GestãoClick. O orçamento não tem coluna de CNPJ do emitente; a loja é o emitente. */
export const GC_EXPORT_EMITTER = {
  lojaId: '118887',
  nomeLoja: 'Matriz',
  cnpj: '09.449.088/0001-06',
} as const;

export const GC_EXPORT_BACKOFF_MS = [5_000, 30_000, 120_000, 600_000, 1_800_000] as const;
const LOG_LIMIT = 20;

export type GcExportTransport = (req: GcOrcamentoWriteRequest) => Promise<GcOrcamentoWriteResult>;

export interface GcItemLinkRef {
  itemId: string;
  gcId: string | null;
}

export interface GcExportLookups {
  clienteId?: string | null;
  /** Número já usado no GC por outro cliente: o POST não manda `codigo`. */
  omitCodigo?: boolean;
  catalog?: Array<Pick<ErpCatalogItem, 'id' | 'gestaoClickId' | 'gestaoClickCode' | 'barcodeEan'>>;
  /** Ids já confirmados no GC. Sem isto, o item sai só com nome e valor. */
  itemLinks?: GcItemLinkRef[];
  /** Data da gravação (AAAA-MM-DD). Sem vencimento na proposta, a 1ª parcela vence 30 dias depois. */
  dataGravacao?: string | null;
  /** Forma de pagamento definida explicitamente para esta proposta (override auditável da carga). */
  formaPagamento?: { id: string; nome: string } | null;
  /** --sem-texto-recebimento: não acrescenta a frase do recebimento nas observações públicas (ex.: licenças sem equipamento). */
  omitirTextoRecebimento?: boolean;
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
  /** null = o campo não veio no GET. undefined = ainda não consultado. */
  observacoesInterna?: string | null;
}

export type GcItemMetodo = 'id' | 'codigo' | 'codigo_barra' | 'nome';

export interface GcItemHit {
  id: string;
  nome: string;
  codigo: string;
  codigoBarra: string;
}

export interface GcCatalogRef {
  id: string;
  gestaoClickId?: string | null;
  gestaoClickCode?: string | null;
  barcodeEan?: string | null;
  name?: string | null;
}

export interface GcItemLink {
  itemId: string;
  descricao: string;
  tipo: 'produto' | 'servico';
  gcId: string | null;
  metodo: GcItemMetodo | null;
  motivo: 'item_sem_vinculo' | null;
}

/** Leitura do GC usada só para achar cliente, número, produto e serviço. Os testes injetam um mock. */
export interface GcExportDirectory {
  getCliente(id: string): Promise<GcClienteHit | null>;
  findClientesByCnpj(digits: string): Promise<GcClienteHit[]>;
  findClientesByNome(nome: string): Promise<GcClienteHit[]>;
  findOrcamentoByCodigo(codigo: string): Promise<GcOrcamentoHit | null>;
  findOrcamentoByCodigoECliente(codigo: string, clienteId: string): Promise<GcOrcamentoHit | null>;
  getOrcamento(id: string): Promise<GcOrcamentoHit | null>;
  /** Busca que decide escrita: referência STI-hub, ou cliente + data + valor. Sem cache. */
  findOrcamentosDaProposta(query: { proposalId: string; clienteId: string; data: string; valor: number }): Promise<GcOrcamentoHit[]>;
  getProduto(id: string): Promise<GcItemHit | null>;
  getServico(id: string): Promise<GcItemHit | null>;
  findProdutosByCodigo(codigo: string): Promise<GcItemHit[]>;
  findServicosByCodigo(codigo: string): Promise<GcItemHit[]>;
  findProdutosByCodigoBarra(codigo: string): Promise<GcItemHit[]>;
  findProdutosByNome(nome: string): Promise<GcItemHit[]>;
  findServicosByNome(nome: string): Promise<GcItemHit[]>;
}

export interface GcClienteResolution {
  clienteId: string | null;
  metodo: GcClienteMetodo | null;
  motivo: 'cliente_nao_encontrado' | null;
}

export interface GcExportPreviewRow {
  id: string;
  code: string;
  avisos?: string[];
  /** Forma de pagamento definida por --forma-pagamento, registrada para auditoria. */
  formaPagamentoOverride?: { id: string; nome: string };
  /** Registrado quando o código está em --sem-texto-recebimento. */
  semTextoRecebimento?: true;
  acao: 'CREATE' | 'UPDATE' | 'SKIP';
  clienteId: string | null;
  metodo: GcClienteMetodo | null;
  conflitoNumero: boolean;
  pulada: boolean;
  motivo: string | null;
  orcamentoId: string | null;
  itens: GcItemLink[];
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

export interface GcExportCliArgs {
  file: string;
  apply: boolean;
  persistDb: boolean;
  only: Set<string>;
  exclude: Set<string>;
  /** Forma de pagamento definida explicitamente por código da proposta (--forma-pagamento 4728=boleto,...). */
  formaPagamento: Map<string, { id: string; nome: string }>;
  /** Códigos em --sem-texto-recebimento. */
  semTextoRecebimento: Set<string>;
  error: string | null;
}

export function parseGcExportCliArgs(argv: string[]): GcExportCliArgs {
  const fileAt = argv.indexOf('--file');
  const file = fileAt >= 0 && argv[fileAt + 1] && !argv[fileAt + 1].startsWith('--') ? argv[fileAt + 1] : '';
  const read = (flag: string): { values: Set<string>; error: string | null } => {
    const at = argv.indexOf(flag);
    if (at < 0) return { values: new Set<string>(), error: null };
    const raw = argv[at + 1];
    if (!raw || raw.startsWith('--')) return { values: new Set<string>(), error: `${flag} exige uma lista de códigos` };
    const values = parseGcCodeList(raw);
    if (!values.size) return { values, error: `${flag} exige uma lista de códigos` };
    return { values, error: null };
  };
  const only = read('--only');
  const exclude = read('--exclude');
  const semTextoRecebimento = read('--sem-texto-recebimento');
  const formaPagamento = new Map<string, { id: string; nome: string }>();
  let formaError: string | null = null;
  const formaAt = argv.indexOf('--forma-pagamento');
  if (formaAt >= 0) {
    const raw = argv[formaAt + 1];
    if (!raw || raw.startsWith('--')) formaError = '--forma-pagamento exige uma lista código=forma';
    else {
      for (const part of raw.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean)) {
        const m = part.match(/^(\d+)=(boleto|pix)$/i);
        if (!m) {
          formaError = `--forma-pagamento inválido: ${part} (use código=boleto ou código=pix)`;
          break;
        }
        if (formaPagamento.has(m[1])) {
          formaError = `--forma-pagamento repetido para o código ${m[1]}`;
          break;
        }
        formaPagamento.set(m[1], m[2].toLowerCase() === 'boleto' ? GC_EXPORT_FORMA_BOLETO : GC_EXPORT_FORMA_PIX);
      }
      if (!formaError && !formaPagamento.size) formaError = '--forma-pagamento exige uma lista código=forma';
    }
  }
  return {
    file,
    apply: argv.includes('--apply'),
    persistDb: argv.includes('--persist-db'),
    only: only.values,
    exclude: exclude.values,
    formaPagamento,
    semTextoRecebimento: semTextoRecebimento.values,
    error: only.error || exclude.error || formaError || semTextoRecebimento.error,
  };
}

/** Uma busca por chave nesta execução. */
export function createGcExportLookupCache(directory: GcExportDirectory): GcExportDirectory {
  const clientes = new Map<string, Promise<GcClienteHit | null>>();
  const cnpjs = new Map<string, Promise<GcClienteHit[]>>();
  const nomes = new Map<string, Promise<GcClienteHit[]>>();
  const produtos = new Map<string, Promise<GcItemHit | null>>();
  const servicos = new Map<string, Promise<GcItemHit | null>>();
  const produtoCodigos = new Map<string, Promise<GcItemHit[]>>();
  const servicoCodigos = new Map<string, Promise<GcItemHit[]>>();
  const produtoBarras = new Map<string, Promise<GcItemHit[]>>();
  const produtoNomes = new Map<string, Promise<GcItemHit[]>>();
  const servicoNomes = new Map<string, Promise<GcItemHit[]>>();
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
    findOrcamentoByCodigo: (codigo) => directory.findOrcamentoByCodigo(codigo),
    findOrcamentoByCodigoECliente: (codigo, clienteId) => directory.findOrcamentoByCodigoECliente(codigo, clienteId),
    getOrcamento: (id) => directory.getOrcamento(id),
    findOrcamentosDaProposta: (query) => directory.findOrcamentosDaProposta(query),
    getProduto: (id) => cachedItem(produtos, `id:${id}`, () => directory.getProduto(id)),
    getServico: (id) => cachedItem(servicos, `id:${id}`, () => directory.getServico(id)),
    findProdutosByCodigo: (codigo) => cachedList(produtoCodigos, codigo, () => directory.findProdutosByCodigo(codigo)),
    findServicosByCodigo: (codigo) => cachedList(servicoCodigos, codigo, () => directory.findServicosByCodigo(codigo)),
    findProdutosByCodigoBarra: (codigo) => cachedList(produtoBarras, codigo, () => directory.findProdutosByCodigoBarra(codigo)),
    findProdutosByNome: (nome) => cachedList(produtoNomes, normalizeGcClienteNome(nome), () => directory.findProdutosByNome(nome)),
    findServicosByNome: (nome) => cachedList(servicoNomes, normalizeGcClienteNome(nome), () => directory.findServicosByNome(nome)),
  };
}

function cachedItem(map: Map<string, Promise<GcItemHit | null>>, key: string, load: () => Promise<GcItemHit | null>): Promise<GcItemHit | null> {
  const id = String(key || '').trim();
  let pending = map.get(id);
  if (!pending) {
    pending = load();
    map.set(id, pending);
  }
  return pending;
}

function cachedList(map: Map<string, Promise<GcItemHit[]>>, key: string, load: () => Promise<GcItemHit[]>): Promise<GcItemHit[]> {
  const id = String(key || '').trim();
  let pending = map.get(id);
  if (!pending) {
    pending = load();
    map.set(id, pending);
  }
  return pending;
}

export function offlineGcExportDirectory(): GcExportDirectory {
  return {
    getCliente: async () => null,
    findClientesByCnpj: async () => [],
    findClientesByNome: async () => [],
    findOrcamentoByCodigo: async () => null,
    findOrcamentoByCodigoECliente: async () => null,
    getOrcamento: async () => null,
    findOrcamentosDaProposta: async () => [],
    getProduto: async () => null,
    getServico: async () => null,
    findProdutosByCodigo: async () => [],
    findServicosByCodigo: async () => [],
    findProdutosByCodigoBarra: async () => [],
    findProdutosByNome: async () => [],
    findServicosByNome: async () => [],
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

type GcGet = { kind: 'data'; json: unknown } | { kind: 'absent' };

async function gcGetJson(path: string): Promise<GcGet> {
  if (gcExportNetworkBlocked()) throw new GcReadIndeterminate('leitura bloqueada neste ambiente');
  const creds = getEffectiveGestaoClickCredentials();
  if (!creds?.accessToken || !creds.secretAccessToken) throw new GcReadIndeterminate('credenciais ausentes');
  const base = (creds.apiBaseUrl || 'https://api.gestaoclick.com/api').replace(/\/+$/, '');
  try {
    assertGcApiHttps(base);
  } catch (err) {
    throw new GcReadIndeterminate(err instanceof Error ? err.message : 'GESTAOCLICK_API_URL precisa ser https');
  }
  const clean = path.startsWith('/') ? path : `/${path}`;
  await paceGcRead();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GC_GET_TIMEOUT_MS);
  try {
    const res = await gestaoClickFetch(`${base}${clean}`, {
      method: 'GET',
      headers: {
        'access-token': creds.accessToken,
        'secret-access-token': creds.secretAccessToken,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    if (res.status === 404) return { kind: 'absent' };
    if (res.status === 429 || res.status >= 500 || !res.ok) {
      throw new GcReadIndeterminate(`HTTP ${res.status}`);
    }
    return { kind: 'data', json: await res.json() };
  } catch (err) {
    if (err instanceof GcReadIndeterminate) throw err;
    const message = err instanceof Error ? err.message : 'falha de leitura';
    console.error('[gc-export] leitura', sanitizeGcExportMessage(message));
    throw new GcReadIndeterminate(message);
  } finally {
    clearTimeout(timer);
  }
}

function withPage(path: string, page: number): string {
  if (page <= 1) return path;
  return `${path}${path.includes('?') ? '&' : '?'}pagina=${page}`;
}

async function gcListAll(path: string): Promise<Record<string, unknown>[]> {
  const first = await gcGetJson(withPage(path, 1));
  if (first.kind === 'absent') return [];
  const rows = rowsOf(first.json);
  const pages = gcPageCount(first.json);
  for (let page = 2; page <= pages; page++) {
    const next = await gcGetJson(withPage(path, page));
    if (next.kind === 'absent') throw new GcReadIndeterminate('página seguinte ausente');
    rows.push(...rowsOf(next.json));
  }
  return rows;
}

/** GET reais. Não é usado nos testes: o CLI recebe um diretório falso. */
export function liveGcExportDirectory(): GcExportDirectory {
  return {
    async getCliente(id) {
      const got = await gcGetJson(`/clientes/${encodeURIComponent(id)}`);
      return got.kind === 'absent' ? null : clienteHit(rowsOf(got.json)[0]);
    },
    async findClientesByCnpj(digits) {
      const rows = await gcListAll(`/clientes?cpf_cnpj=${encodeURIComponent(digits)}`);
      return rows.map((row) => clienteHit(row)).filter((hit): hit is GcClienteHit => Boolean(hit));
    },
    async findClientesByNome(nome) {
      const rows = await gcListAll(`/clientes?nome=${encodeURIComponent(nome)}`);
      return rows.map((row) => clienteHit(row)).filter((hit): hit is GcClienteHit => Boolean(hit));
    },
    async findOrcamentoByCodigo(codigo) {
      return orcamentoFromRows(await gcListAll(`/orcamentos?codigo=${encodeURIComponent(codigo)}`), codigo, null);
    },
    async findOrcamentoByCodigoECliente(codigo, clienteId) {
      return orcamentoFromRows(await gcListAll(`/orcamentos?codigo=${encodeURIComponent(codigo)}`), codigo, clienteId);
    },
    async findOrcamentosDaProposta(query) {
      const rows = await gcListAll(`/orcamentos?cliente_id=${encodeURIComponent(query.clienteId)}&data_inicio=${encodeURIComponent(query.data)}&data_fim=${encodeURIComponent(query.data)}`);
      return resolveListedOrcamentoHits(rows, query, async (id) => {
        const got = await gcGetJson(`/orcamentos/${encodeURIComponent(id)}`);
        if (got.kind === 'absent') throw new GcReadIndeterminate('orçamento candidato ausente');
        return rowsOf(got.json)[0];
      });
    },
    async getOrcamento(id) {
      const got = await gcGetJson(`/orcamentos/${encodeURIComponent(id)}`);
      if (got.kind === 'absent') return null;
      return orcamentoFromRows(rowsOf(got.json), null, null);
    },
    async getProduto(id) {
      const got = await gcGetJson(`/produtos/${encodeURIComponent(id)}`);
      return got.kind === 'absent' ? null : itemHit(rowsOf(got.json)[0]);
    },
    async getServico(id) {
      const got = await gcGetJson(`/servicos/${encodeURIComponent(id)}`);
      return got.kind === 'absent' ? null : itemHit(rowsOf(got.json)[0]);
    },
    async findProdutosByCodigo(codigo) {
      return itemHits(await gcListAll(`/produtos?codigo=${encodeURIComponent(codigo)}`));
    },
    async findServicosByCodigo(codigo) {
      return itemHits(await gcListAll(`/servicos?codigo=${encodeURIComponent(codigo)}`));
    },
    async findProdutosByCodigoBarra(codigo) {
      return itemHits(await gcListAll(`/produtos?codigo_barra=${encodeURIComponent(codigo)}`));
    },
    async findProdutosByNome(nome) {
      return itemHits(await gcListAll(`/produtos?nome=${encodeURIComponent(nome)}`));
    },
    async findServicosByNome(nome) {
      return itemHits(await gcListAll(`/servicos?nome=${encodeURIComponent(nome)}`));
    },
  };
}

function itemHit(row: Record<string, unknown> | null | undefined): GcItemHit | null {
  if (!row) return null;
  const id = String(row.id || '').trim();
  if (!id) return null;
  return {
    id,
    nome: String(row.nome || '').trim(),
    codigo: String(row.codigo_interno || row.codigo || '').trim(),
    codigoBarra: String(row.codigo_barra || row.codigo_barras || '').replace(/\D+/g, ''),
  };
}

function itemHits(json: unknown): GcItemHit[] {
  const rows = Array.isArray(json) ? (json as Record<string, unknown>[]) : rowsOf(json);
  return rows.map((row) => itemHit(row)).filter((hit): hit is GcItemHit => Boolean(hit));
}

/** A listagem pode omitir observacoes_interna. Sem o campo, busca o orçamento inteiro antes de decidir. */
export async function resolveListedOrcamentoHits(
  rows: Record<string, unknown>[],
  query: { proposalId: string; valor: number },
  loadFull: (id: string) => Promise<Record<string, unknown> | null | undefined>
): Promise<GcOrcamentoHit[]> {
  const hits: GcOrcamentoHit[] = [];
  for (const row of rows) {
    const id = String(row.id || '').trim();
    if (!id) continue;
    let notes = row.observacoes_interna;
    if (notes === undefined) {
      const full = await loadFull(id);
      if (!full || full.observacoes_interna === undefined) throw new GcReadIndeterminate('observacoes_interna ausente');
      notes = full.observacoes_interna;
      row.observacoes_interna = notes;
      if (!row.codigo && full.codigo) row.codigo = full.codigo;
      if (!row.cliente_id && full.cliente_id) row.cliente_id = full.cliente_id;
    }
    const hit = orcamentoFromRows([row], null, null);
    if (!hit) continue;
    hit.observacoesInterna = notes == null ? '' : String(notes);
    const sameValue = Math.abs(Number(row.valor_total || 0) - Number(query.valor)) < 0.01;
    if (hasExactStiHubRef(hit.observacoesInterna, query.proposalId) || sameValue) hits.push(hit);
  }
  return hits;
}

function orcamentoFromRows(rows: Record<string, unknown>[], codigo: string | null, clienteId: string | null): GcOrcamentoHit | null {
  const row = rows.find((item) => {
    const codeOk = codigo == null || String(item.codigo || '').trim() === codigo;
    const clientOk = clienteId == null || String(item.cliente_id || '').trim() === clienteId;
    return codeOk && clientOk && String(item.id || '').trim();
  });
  if (!row) return null;
  const id = String(row.id || '').trim();
  const client = String(row.cliente_id || '').trim();
  return { id, codigo: String(row.codigo || codigo || ''), clienteId: client || null };
}

export async function resolveGcClienteForProposal(
  proposal: { companyId?: string | null; companyName?: string | null; companyCnpj?: string | null },
  company: { name?: string | null; cnpj?: string | null } | null | undefined,
  directory: GcExportDirectory
): Promise<GcClienteResolution> {
  const fromCompany = String(proposal.companyId || '').match(/^comp-gc-(\d+)$/);
  let compGcUnconfirmed = false;
  if (fromCompany) {
    const confirmed = await directory.getCliente(fromCompany[1]);
    if (confirmed?.id) return { clienteId: confirmed.id, metodo: 'comp-gc', motivo: null };
    compGcUnconfirmed = true;
  }
  const digits = [cnpjDigitsOf(company?.cnpj), cnpjDigitsOf(proposal.companyCnpj)].filter((value, index, all) => value && all.indexOf(value) === index);
  if (digits.length) {
    for (const cnpj of digits) {
      const found = (await directory.findClientesByCnpj(cnpj)).filter((hit) => hit.cnpjDigits === cnpj);
      if (found.length === 1) return { clienteId: found[0].id, metodo: 'cnpj', motivo: null };
    }
    return { clienteId: null, metodo: null, motivo: 'cliente_nao_encontrado' };
  }
  if (compGcUnconfirmed) return { clienteId: null, metodo: null, motivo: 'cliente_nao_encontrado' };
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

function catalogRefFor(item: ErpProposalItem, catalog: GcCatalogRef[]): GcCatalogRef | undefined {
  const sku = String(item.sku || '').trim();
  if (!sku) return undefined;
  return catalog.find((entry) => entry && (entry.gestaoClickCode === sku || entry.id === sku || (entry.barcodeEan && entry.barcodeEan === sku)));
}

function savedGcItemId(item: ErpProposalItem, catalog: GcCatalogRef[]): string | null {
  const fromCatalog = String(catalogRefFor(item, catalog)?.gestaoClickId || '').trim();
  if (fromCatalog) return fromCatalog;
  const prefixed = String(item.sku || '').trim().match(/^cat-gc-(?:prod|srv)-(\d+)$/);
  return prefixed ? prefixed[1] : null;
}

function uniqueTexts(values: Array<string | null | undefined>): string[] {
  const out: string[] = [];
  for (const value of values) {
    const text = String(value || '').trim();
    if (text && !out.includes(text)) out.push(text);
  }
  return out;
}

function oneExact(hits: GcItemHit[], accept: (hit: GcItemHit) => boolean): GcItemHit | null {
  const found = hits.filter(accept);
  return found.length === 1 ? found[0] : null;
}

export async function resolveGcItemForExport(
  item: ErpProposalItem,
  catalog: GcCatalogRef[],
  directory: GcExportDirectory
): Promise<GcItemLink> {
  const service = isServiceItem(item);
  const tipo = service ? 'servico' : 'produto';
  const descricao = String(item.description || '').trim();
  const linked = (gcId: string, metodo: GcItemMetodo): GcItemLink => ({
    itemId: item.id,
    descricao,
    tipo,
    gcId,
    metodo,
    motivo: null,
  });
  const savedId = savedGcItemId(item, catalog);
  if (savedId) {
    const confirmed = await (service ? directory.getServico(savedId) : directory.getProduto(savedId));
    if (confirmed?.id) return linked(confirmed.id, 'id');
  }
  const catalogRow = catalogRefFor(item, catalog);
  const codes = uniqueTexts([item.sku, catalogRow?.gestaoClickCode]).filter((code) => !code.startsWith('cat-gc-'));
  for (const codigo of codes) {
    const hits = await (service ? directory.findServicosByCodigo(codigo) : directory.findProdutosByCodigo(codigo));
    const found = oneExact(hits, (hit) => hit.codigo === codigo);
    if (found) return linked(found.id, 'codigo');
  }
  if (!service) {
    const barras = uniqueTexts([catalogRow?.barcodeEan, /^\d{8,}$/.test(String(item.sku || '').trim()) ? item.sku : '']).map((value) => value.replace(/\D+/g, '')).filter(Boolean);
    for (const barra of uniqueTexts(barras)) {
      const hits = await directory.findProdutosByCodigoBarra(barra);
      const found = oneExact(hits, (hit) => hit.codigoBarra === barra);
      if (found) return linked(found.id, 'codigo_barra');
    }
  }
  if (descricao) {
    const wanted = normalizeGcClienteNome(descricao);
    const hits = await (service ? directory.findServicosByNome(descricao) : directory.findProdutosByNome(descricao));
    const found = oneExact(hits, (hit) => normalizeGcClienteNome(hit.nome) === wanted);
    if (found) return linked(found.id, 'nome');
  }
  return { itemId: item.id, descricao, tipo, gcId: null, metodo: null, motivo: 'item_sem_vinculo' };
}

export async function resolveGcItemsForProposal(
  proposal: ErpCommercialProposal,
  catalog: GcCatalogRef[],
  directory: GcExportDirectory
): Promise<GcItemLink[]> {
  const links: GcItemLink[] = [];
  for (const item of proposal.items || []) {
    if (!item) continue;
    links.push(await resolveGcItemForExport(item, catalog, directory));
  }
  return links;
}

export async function buildGcExportPreview(
  proposals: ErpCommercialProposal[],
  directory: GcExportDirectory,
  opts: { semTextoRecebimento?: Set<string>; formaPagamento?: Map<string, { id: string; nome: string }>; only?: Set<string>; exclude?: Set<string>; catalog?: GcCatalogRef[]; companies?: Array<{ id?: string | null; name?: string | null; cnpj?: string | null }> } = {}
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
      itens: [] as GcItemLink[],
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
    const company = (opts.companies || []).find((entry) => entry.id && entry.id === proposal.companyId)
      || (proposal.companyName || proposal.companyCnpj ? { name: proposal.companyName, cnpj: proposal.companyCnpj } : null);
    let itens: GcItemLink[] = [];
    let resolved: GcClienteResolution;
    try {
      itens = await resolveGcItemsForProposal(proposal, opts.catalog || [], directory);
      resolved = await resolveGcClienteForProposal(proposal, company, directory);
    } catch (err) {
      if (err instanceof GcReadIndeterminate) {
        rows.push({ ...base, acao: 'SKIP', pulada: true, motivo: 'leitura_indeterminada' });
        continue;
      }
      throw err;
    }
    if (!resolved.clienteId) {
      rows.push({ ...base, itens, acao: 'SKIP', pulada: true, motivo: 'cliente_nao_encontrado' });
      continue;
    }
    let numero: { conflito: boolean; existingId: string | null };
    try {
      numero = await assessGcNumeroConflict(code, resolved.clienteId, base.orcamentoId, directory);
    } catch (err) {
      if (err instanceof GcReadIndeterminate) {
        rows.push({
          ...base,
          itens,
          clienteId: resolved.clienteId,
          metodo: resolved.metodo,
          acao: 'SKIP',
          pulada: true,
          motivo: 'leitura_indeterminada',
        });
        continue;
      }
      throw err;
    }
    const orcamentoId = base.orcamentoId || numero.existingId;
    if (orcamentoId && seenGc.has(orcamentoId) && orcamentoId !== base.orcamentoId) {
      rows.push({
        ...base,
        acao: 'SKIP',
        clienteId: resolved.clienteId,
        metodo: resolved.metodo,
        itens,
        pulada: true,
        motivo: 'id do GestãoClick já visto nesta carga',
      });
      continue;
    }
    if (orcamentoId) seenGc.add(orcamentoId);
    const avisosPagamento = avisosPagamentoDoPayload(
      buildGcOrcamentoPayload(proposal, {
        formaPagamento: opts.formaPagamento?.get(code) || null,
        omitirTextoRecebimento: opts.semTextoRecebimento?.has(code) === true,
        dataGravacao: gcHojeSaoPaulo(),
        clienteId: resolved.clienteId,
        omitCodigo: numero.conflito === true,
        itemLinks: itens.map((item) => ({ itemId: item.itemId, gcId: item.gcId })),
      })
    );
    const valoresInvalidos = validarValoresGc(proposal);
    if (valoresInvalidos.length) {
      rows.push({
        ...base,
        acao: 'SKIP',
        clienteId: resolved.clienteId,
        metodo: resolved.metodo,
        conflitoNumero: numero.conflito,
        pulada: true,
        motivo: `revisao_manual: valores_invalidos: ${valoresInvalidos.join('; ')}`,
        orcamentoId,
        itens,
      });
      continue;
    }
    const override = opts.formaPagamento?.get(code);
    rows.push({
      ...base,
      ...(avisosPagamento.length ? { avisos: avisosPagamento } : {}),
      ...(override ? { formaPagamentoOverride: override } : {}),
      ...(opts.semTextoRecebimento?.has(code) ? { semTextoRecebimento: true as const } : {}),
      acao: orcamentoId ? 'UPDATE' : 'CREATE',
      clienteId: resolved.clienteId,
      metodo: resolved.metodo,
      conflitoNumero: numero.conflito,
      pulada: false,
      motivo: null,
      orcamentoId,
      itens,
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

/** IDs de /situacoes_orcamentos da loja 118887 (GET em 15/12/2026). O GC ignora nome_situacao no POST/PUT. */
export const GC_EXPORT_SITUACAO_IDS: Record<string, string> = {
  'Em aberto': '1406913',
  'Em andamento': '1406914',
  Concretizado: '1406915',
  Cancelado: '1406916',
};

export function mapProposalStatusToGcSituacaoId(status: ErpProposalStatus | string | null | undefined): string | null {
  return GC_EXPORT_SITUACAO_IDS[mapProposalStatusToGcSituacao(status)] || null;
}

/** Formas de pagamento da loja (/formas_pagamentos, GET em 15/12/2026). */
export const GC_EXPORT_FORMA_BOLETO = { id: '6321209', nome: 'Boleto Bancário - Conta Integrada' };
export const GC_EXPORT_FORMA_PIX = { id: '6321210', nome: 'PIX - Conta Integrada' };

function gcNormText(value: unknown): string {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function gcDataExiste(y: number, m: number, d: number): boolean {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return false;
  if (m < 1 || m > 12 || d < 1) return false;
  return d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** Data ISO válida (a data precisa existir: 2026-02-31 e 31/02/2026 são recusadas). */
function gcIsoDate(value: unknown): string | null {
  const raw = String(value || '').trim();
  let y: number, m: number, d: number;
  let match = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) {
    [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  } else {
    match = raw.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if (!match) return null;
    [y, m, d] = [Number(match[3]), Number(match[2]), Number(match[1])];
  }
  if (!gcDataExiste(y, m, d)) return null;
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function gcAddMonths(iso: string, months: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const base = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + 1, 0)).getUTCDate();
  const day = Math.min(d, last);
  return `${base.getUTCFullYear()}-${String(base.getUTCMonth() + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function gcFormaPagamentoFromText(text: unknown): { id: string; nome: string } | null {
  const t = gcNormText(text);
  if (/boleto/.test(t)) return GC_EXPORT_FORMA_BOLETO;
  if (/\bpix\b/.test(t)) return GC_EXPORT_FORMA_PIX;
  return null;
}

/**
 * O GC só grava condicao_pagamento 'a_vista' ou 'parcelado' (o texto livre virou "B").
 * Mensalidades de contrato/locação (prazo > 1 mês) ou mais de uma parcela => parcelado; o resto => a_vista.
 */
export function mapPaymentConditionToGc(proposal: ErpCommercialProposal): 'a_vista' | 'parcelado' {
  const t = gcNormText(proposal.paymentCondition);
  const installments = Array.isArray(proposal.installments) ? proposal.installments : [];
  if (installments.length > 1) return 'parcelado';
  if (/a[\s_]vista/.test(t)) return 'a_vista';
  if (/parcel/.test(t)) return 'parcelado';
  const mensalidades = t.match(/(\d+)\s*mensalidades?/);
  if (mensalidades && Number(mensalidades[1]) > 1) return 'parcelado';
  if (/mensal/.test(t) && Number(proposal.contractMonths || 0) > 1) return 'parcelado';
  if (proposal.budgetType === 'LOCACAO' && Number(proposal.contractMonths || 0) > 1) return 'parcelado';
  return 'a_vista';
}

function gcDueDateFromConditionText(proposal: ErpCommercialProposal): string | null {
  const t = String(proposal.paymentCondition || '').trim();
  if (!t) return null;
  const m = gcNormText(t).match(/1[o\u00ba\u00b0]?\s*venc(?:imento|\.)?\s*:?\s*(\d{2}\/\d{2}\/\d{4}|\d{4}-\d{2}-\d{2})/);
  if (m) return gcIsoDate(m[1]);
  const v = gcNormText(t).match(/vencimento\s*:?\s*(\d{4}-\d{2}-\d{2}|\d{2}\/\d{2}\/\d{4})/);
  return v ? gcIsoDate(v[1]) : null;
}

export function gcOrcamentoTotalFromPayload(
  produtos: Array<{ produto: Record<string, unknown> }>,
  servicos: Array<{ servico: Record<string, unknown> }>,
  proposal: ErpCommercialProposal
): number {
  const sum = (rows: Array<Record<string, unknown>>) => rows.reduce((acc, row) => acc + Number(row.valor_total || 0), 0);
  const bruto = sum(produtos.map((r) => r.produto)) + sum(servicos.map((r) => r.servico));
  const descValor = Number(proposal.discountAmount || 0);
  const descPct = Number(proposal.discountPercentGlobal || 0);
  const total = bruto - descValor - (bruto * descPct) / 100 + Number(proposal.shippingCost || 0);
  return Math.round(total * 100) / 100;
}

function gcSplitAmount(total: number, n: number): number[] {
  const cents = Math.round(total * 100);
  const base = Math.floor(cents / n);
  const out = Array.from({ length: n }, () => base);
  out[n - 1] += cents - base * n;
  return out.map((c) => c / 100);
}

export interface GcPagamentoPlano {
  condicao: 'a_vista' | 'parcelado';
  pagamentos: Array<{ pagamento: Record<string, unknown> }>;
  numeroParcelas: number;
  primeiraParcela: string | null;
  intervaloDias: number | null;
  formaPagamentoId: string | null;
  avisos: string[];
  /** Sem vencimento e sem data de recebimento do equipamento: vai sem parcelas (regra b). */
  pendenteRecebimento?: boolean;
}

/**
 * Parcelas enviadas ao GC, sempre a partir de uma data explícita da proposta
 * (parcela gravada, billingFirstDueDate ou "1º vencimento"/"Vencimento AAAA-MM-DD" no texto).
 * Sem data conhecida não inventa vencimento: não envia parcelas.
 * Locação/contrato parcelado: contractMonths parcelas mensais que somam o total do orçamento no GC.
 */
function gcDataInformadaInvalida(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  const raw = String(value).trim();
  if (!raw) return false;
  return gcIsoDate(raw) === null;
}

function gcTextoTemVencimentoInvalido(text: unknown): boolean {
  const t = gcNormText(text);
  if (!t) return false;
  const re = /(?:1[o\u00ba\u00b0]?\s*venc(?:imento|\.)?|vencimento)\s*:?\s*(\d{1,4}[\/-]\d{1,2}[\/-]\d{2,4})/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(t))) {
    if (gcIsoDate(m[1]) === null) return true;
  }
  return false;
}

function gcNumero(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return 0;
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return value;
}

/**
 * Validação monetária antes de enviar ao GC. Qualquer problema => revisao_manual, sem envio.
 * Roda sempre, mesmo sem data de vencimento.
 */
export function validarValoresGc(proposal: ErpCommercialProposal): string[] {
  const motivos: string[] = [];
  const frete = gcNumero(proposal.shippingCost);
  if (frete === null) motivos.push(`frete_invalido: ${JSON.stringify(proposal.shippingCost)}`);
  else if (frete < 0) motivos.push(`frete_negativo: ${frete}`);
  const setupFee = gcNumero(proposal.setupFee);
  if (setupFee === null) motivos.push(`setup_invalido: ${JSON.stringify(proposal.setupFee)}`);
  else if (setupFee < 0) motivos.push(`setup_negativo: ${setupFee}`);
  const descValor = gcNumero(proposal.discountAmount);
  if (descValor === null) motivos.push(`desconto_valor_invalido: ${JSON.stringify(proposal.discountAmount)}`);
  else if (descValor < 0) motivos.push(`desconto_valor_negativo: ${descValor}`);
  const descPct = gcNumero(proposal.discountPercentGlobal);
  if (descPct === null) motivos.push(`desconto_percentual_invalido: ${JSON.stringify(proposal.discountPercentGlobal)}`);
  else if (descPct < 0 || descPct > 100) motivos.push(`desconto_percentual_fora_de_0_a_100: ${descPct}`);

  let bruto = 0;
  let somaLinhas = 0;
  let itensOk = true;
  (proposal.items || []).forEach((item, idx) => {
    const nome = `item_${idx + 1}`;
    const qtyRaw = item.quantity === null || item.quantity === undefined ? 1 : item.quantity;
    const qty = typeof qtyRaw === 'number' && Number.isFinite(qtyRaw) ? qtyRaw : null;
    const unit = typeof item.unitPrice === 'number' && Number.isFinite(item.unitPrice) ? item.unitPrice : item.unitPrice === undefined || item.unitPrice === null ? 0 : null;
    const totalRaw = item.subtotal ?? item.totalMonthly;
    const dA = gcNumero(item.discountAmount);
    const dP = gcNumero(item.discountPercent);
    if (qty === null || qty < 0) { motivos.push(`${nome}_quantidade_invalida: ${JSON.stringify(item.quantity)}`); itensOk = false; }
    if (unit === null || unit < 0) { motivos.push(`${nome}_preco_invalido: ${JSON.stringify(item.unitPrice)}`); itensOk = false; }
    if (totalRaw !== undefined && totalRaw !== null && (typeof totalRaw !== 'number' || !Number.isFinite(totalRaw) || totalRaw < 0)) {
      motivos.push(`${nome}_total_invalido: ${JSON.stringify(totalRaw)}`);
      itensOk = false;
    }
    if (dA === null || dA < 0) { motivos.push(`${nome}_desconto_valor_invalido: ${JSON.stringify(item.discountAmount)}`); itensOk = false; }
    if (dP === null || dP < 0 || dP > 100) { motivos.push(`${nome}_desconto_percentual_invalido: ${JSON.stringify(item.discountPercent)}`); itensOk = false; }
    if (!itensOk || qty === null || unit === null || dA === null || dP === null) return;
    const q = Math.max(1, qty || 1);
    const b = q * unit;
    const esperado = b * (1 - dP / 100) - dA;
    const total = typeof totalRaw === 'number' ? totalRaw : b;
    if (total < 0) { motivos.push(`${nome}_total_negativo: ${total}`); return; }
    if (dA + (b * dP) / 100 - b > 0.01 + 1e-9) motivos.push(`${nome}_desconto_maior_que_o_bruto`);
    if (Math.abs(total - esperado) > 0.01 + 1e-9) {
      motivos.push(`${nome}_total_diferente_de_qtd_x_preco_menos_descontos: total=${total.toFixed(2)} esperado=${esperado.toFixed(2)}`);
    }
    bruto += b;
    somaLinhas += total;
  });
  if (frete !== null && descValor !== null && descPct !== null && itensOk) {
    const descontoGlobal = descValor + (somaLinhas * descPct) / 100;
    if (descontoGlobal - somaLinhas > 0.01 + 1e-9) motivos.push(`desconto_maior_que_o_bruto: desconto=${descontoGlobal.toFixed(2)} bruto=${somaLinhas.toFixed(2)}`);
    const total = somaLinhas - descontoGlobal + frete;
    if (!Number.isFinite(total) || total < 0) motivos.push(`total_invalido: ${String(total)}`);
    const esperado = bruto >= 0 ? somaLinhas - descontoGlobal + frete : total;
    if (Math.abs(total - esperado) > 0.01 + 1e-9) motivos.push('total_diferente_da_soma');
  }
  if (
    gcEhContratoMensal(proposal) &&
    ((descValor !== null && descValor > 0) || (descPct !== null && descPct > 0))
  ) {
    motivos.push('desconto_global_em_locacao: parcelas da locação não consideram o desconto global');
  }
  return motivos;
}

/** Teto de parcelas geradas a partir de contractMonths. */
export const GC_EXPORT_MAX_PARCELAS = 120;

function gcAddDays(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(t.getUTCDate()).padStart(2, '0')}`;
}

/** Data de hoje no fuso de São Paulo (AAAA-MM-DD). */
export function gcHojeSaoPaulo(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/**
 * Locação/contrato mensal: budgetType LOCACAO, ou serviço/contrato com mensalidade e prazo > 1 mês
 * marcado como parcelado. Nesses casos cada parcela é a mensalidade (monthlyRecurringTotal).
 */
/**
 * Itens cobrados uma única vez (isRecurring === false) numa locação/contrato mensal, como o serviço de
 * instalação da 4710. Entram somados na 1ª parcela, junto com o frete e o setup (Marcéllo, 15/12/2026 12:42: "a primeira parcela leva o frete e o setup").
 */
export function gcAvulsosContratoMensal(proposal: ErpCommercialProposal): number {
  const soma = (proposal.items || [])
    .filter((item) => item.isRecurring === false)
    .reduce((acc, item) => {
      const qty = Math.max(1, Number(item.quantity || 1));
      const total = Number(item.subtotal ?? item.totalMonthly ?? qty * Number(item.unitPrice || 0));
      return acc + (Number.isFinite(total) ? total : 0);
    }, 0);
  return Math.round(soma * 100) / 100;
}

/**
 * Data confiável de recebimento do equipamento, se existir na proposta.
 * Hoje a proposta não tem esse campo: deliveryForecast/deliveryLeadTime/deliveryDays são prazos estimados
 * ("10 dias", "A combinar"), não datas de recebimento. Só aceita um campo explícito dataRecebimentoEquipamento
 * com data real (AAAA-MM-DD ou DD/MM/AAAA).
 */
export const GC_EXPORT_TEXTO_PENDENTE_RECEBIMENTO = '1ª parcela 30 dias após o recebimento do equipamento';

export function gcDataRecebimentoEquipamento(proposal: ErpCommercialProposal): string | null {
  const raw = (proposal as unknown as Record<string, unknown>).dataRecebimentoEquipamento;
  if (typeof raw !== 'string') return null;
  return gcIsoDate(raw.trim());
}

export function gcEhContratoMensal(proposal: ErpCommercialProposal): boolean {
  const meses = Number(proposal.contractMonths || 0);
  if (!(meses > 1)) return false;
  if (proposal.budgetType === 'LOCACAO') return true;
  return Number(proposal.monthlyRecurringTotal || 0) > 0 && mapPaymentConditionToGc(proposal) === 'parcelado';
}

export function buildGcPagamentos(
  proposal: ErpCommercialProposal,
  totalOrcamento: number,
  opts: { dataGravacao?: string | null; formaPagamento?: { id: string; nome: string } | null } = {}
): GcPagamentoPlano {
  const condicao = mapPaymentConditionToGc(proposal);
  const installments = Array.isArray(proposal.installments) ? proposal.installments : [];
  const formaInst = installments.map((i) => gcFormaPagamentoFromText(i.paymentMethod)).find(Boolean) || null;
  // Override explícito da carga (--forma-pagamento) prevalece sobre a forma inferida do texto.
  const forma = opts.formaPagamento || formaInst || gcFormaPagamentoFromText(proposal.paymentCondition);
  const primeira =
    gcIsoDate(installments[0]?.dueDate) || gcIsoDate(proposal.billingFirstDueDate) || gcDueDateFromConditionText(proposal);
  const linha = (data: string, valor: number, obs?: string) => ({
    pagamento: {
      data_vencimento: data,
      valor,
      ...(forma ? { forma_pagamento_id: forma.id, nome_forma_pagamento: forma.nome } : {}),
      ...(obs ? { observacao: stripStiHubRefs(obs) } : {}),
    },
  });
  const avisos: string[] = [];
  const aVistaSemParcelas = (aviso: string): GcPagamentoPlano => ({
    condicao: 'a_vista',
    pagamentos: [],
    numeroParcelas: 0,
    primeiraParcela: null,
    intervaloDias: null,
    formaPagamentoId: forma?.id || null,
    avisos: [aviso],
  });
  // Datas informadas mas inexistentes (ex.: 2026-02-31, 31/02/2026) são recusadas antes de qualquer retorno antecipado.
  const dataInvalida =
    installments.some((inst) => gcDataInformadaInvalida(inst.dueDate)) ||
    gcDataInformadaInvalida(proposal.billingFirstDueDate) ||
    gcTextoTemVencimentoInvalido(proposal.paymentCondition);
  if (dataInvalida) {
    return aVistaSemParcelas('vencimento_invalido: data de vencimento inexistente; enviado à vista sem parcelas');
  }
  // Parcela gravada sem data (null/vazia) nunca vai com data_vencimento null.
  if (installments.some((inst) => !gcIsoDate(inst.dueDate))) {
    return aVistaSemParcelas('vencimento_invalido: parcela gravada sem data de vencimento; enviado à vista sem parcelas');
  }
  // Proposta sem vencimento (Marcéllo, 15/12/2026 12:42: os 30 dias contam "do recebimento do equipamento").
  // Regra (b), alinhada com o CISO e ainda pendente de aprovação do Marcéllo:
  //  - com data de recebimento confiável: 1ª parcela = recebimento + 30 dias, as seguintes mensais;
  //  - sem essa data: sem pagamentos[], condição em texto nas observações públicas e aviso
  //    vencimento_pendente_recebimento. Não inventa data (nem gravação, nem carga + 30).
  let primeiraData = primeira;
  let pendenteRecebimento = false;
  if (!primeiraData) {
    const recebimento = gcDataRecebimentoEquipamento(proposal);
    if (recebimento) {
      primeiraData = gcAddDays(recebimento, 30);
      avisos.push(`vencimento_pelo_recebimento: 1ª parcela em ${primeiraData} (recebimento ${recebimento} + 30 dias)`);
    } else {
      pendenteRecebimento = true;
      primeiraData = '';
      avisos.push(
        'vencimento_pendente_recebimento: sem vencimento na proposta e sem data de recebimento do equipamento; enviado sem parcelas'
      );
    }
    if (!forma) avisos.push('forma_pagamento_nao_inferida: parcelas sem forma de pagamento');
  }
  const primeiraFinal = primeiraData;
  if (pendenteRecebimento) {
    return {
      condicao,
      pagamentos: [],
      numeroParcelas: 0,
      primeiraParcela: null,
      intervaloDias: null,
      formaPagamentoId: forma?.id || null,
      avisos,
      pendenteRecebimento: true,
    };
  }
  let pagamentos: Array<{ pagamento: Record<string, unknown> }>;
  let contratoMensal = false;
  let parcelasGravadas = false;
  const umaGravadaSoPrimeiraMensalidade =
    installments.length === 1 &&
    gcEhContratoMensal(proposal) &&
    typeof installments[0].amount === 'number' &&
    Math.abs(installments[0].amount - Number(proposal.monthlyRecurringTotal)) <= 0.01 + 1e-9 &&
    Math.abs(installments[0].amount - Number(proposal.monthlyRecurringTotal) * Math.floor(Number(proposal.contractMonths || 0)) -
      Number(proposal.shippingCost || 0) - Number(proposal.setupFee || 0) - gcAvulsosContratoMensal(proposal)) > 0.01 + 1e-9;
  if (umaGravadaSoPrimeiraMensalidade) {
    avisos.push('parcela_gravada_unica_usada_como_primeiro_vencimento: cronograma gerado pela mensalidade');
  }
  if (installments.length > 1 || (installments.length === 1 && gcEhContratoMensal(proposal) && !umaGravadaSoPrimeiraMensalidade)) {
    parcelasGravadas = true;
    if (installments.length > GC_EXPORT_MAX_PARCELAS) {
      return aVistaSemParcelas(`parcelas_acima_do_teto: ${installments.length} parcelas (máximo ${GC_EXPORT_MAX_PARCELAS}); enviado à vista sem parcelas`);
    }
    pagamentos = installments.map((inst) => {
      const item = linha(gcIsoDate(inst.dueDate) as string, 0, inst.notes);
      item.pagamento.valor = typeof inst.amount === 'number' ? inst.amount : Number.NaN;
      return item;
    });
  } else if (gcEhContratoMensal(proposal)) {
    const n = Math.floor(Number(proposal.contractMonths));
    if (!Number.isFinite(n) || n > GC_EXPORT_MAX_PARCELAS) {
      return aVistaSemParcelas(`parcelas_acima_do_teto: contractMonths=${String(proposal.contractMonths)} (máximo ${GC_EXPORT_MAX_PARCELAS}); enviado à vista sem parcelas`);
    }
    const mensalidade = Number(proposal.monthlyRecurringTotal);
    if (!Number.isFinite(mensalidade) || mensalidade <= 0) {
      return aVistaSemParcelas(`mensalidade_invalida: monthlyRecurringTotal=${String(proposal.monthlyRecurringTotal)}; enviado à vista sem parcelas`);
    }
    const extra =
      Math.round((Number(proposal.shippingCost || 0) + Number(proposal.setupFee || 0) + gcAvulsosContratoMensal(proposal)) * 100) / 100;
    contratoMensal = true;
    const recorrentes = Math.round(
      (proposal.items || [])
        .filter((item) => item.isRecurring !== false)
        .reduce((acc, item) => {
          const qty = Math.max(1, Number(item.quantity || 1));
          return acc + Number(item.subtotal ?? item.totalMonthly ?? qty * Number(item.unitPrice || 0));
        }, 0) * 100
    ) / 100;
    if (Math.abs(recorrentes - mensalidade) > 0.01 + 1e-9) {
      avisos.push(`mensalidade_diferente_dos_itens_recorrentes: mensalidade=${mensalidade.toFixed(2)} itens=${recorrentes.toFixed(2)}`);
    }
    pagamentos = Array.from({ length: n }, (_, i) =>
      linha(gcAddMonths(primeiraFinal, i), Math.round((mensalidade + (i === 0 ? extra : 0)) * 100) / 100)
    );
  } else if (condicao === 'parcelado' && Number(proposal.contractMonths || 0) > 1) {
    const n = Math.floor(Number(proposal.contractMonths));
    if (!Number.isFinite(n) || n > GC_EXPORT_MAX_PARCELAS) {
      return aVistaSemParcelas(`parcelas_acima_do_teto: contractMonths=${String(proposal.contractMonths)} (máximo ${GC_EXPORT_MAX_PARCELAS}); enviado à vista sem parcelas`);
    }
    pagamentos = gcSplitAmount(totalOrcamento, n).map((valor, i) => linha(gcAddMonths(primeiraFinal, i), valor));
  } else {
    pagamentos = [linha(primeiraFinal, totalOrcamento, installments[0]?.notes)];
  }

  let intervalo: number | null = null;
  if (pagamentos.length >= 2) {
    const a = Date.parse(String(pagamentos[0].pagamento.data_vencimento));
    const b = Date.parse(String(pagamentos[1].pagamento.data_vencimento));
    if (Number.isFinite(a) && Number.isFinite(b)) intervalo = Math.max(0, Math.round((b - a) / 86_400_000));
  }
  // Validação: valor negativo, não finito ou texto, total inválido ou soma diferente do total (tolerância 0,01).
  const valores = pagamentos.map((x) => x.pagamento.valor);
  const valorInvalido = valores.some((v) => typeof v !== 'number' || !Number.isFinite(v) || v < 0);
  const soma = valores.reduce((acc: number, v) => acc + (typeof v === 'number' && Number.isFinite(v) ? v : 0), 0);
  if (!Number.isFinite(totalOrcamento) || totalOrcamento < 0) {
    return aVistaSemParcelas(`total_invalido: ${String(totalOrcamento)}; enviado à vista sem parcelas`);
  }
  if (valorInvalido) {
    return aVistaSemParcelas('parcela_com_valor_invalido: enviado à vista sem parcelas');
  }
  // Locação/contrato: a soma das parcelas é o valor do contrato (mensalidades + frete + setup + avulsos), não o total
  // do orçamento no GC (mensalidade + frete). Confere contra o contrato.
  const totalContrato = Math.round(
    (Number(proposal.monthlyRecurringTotal) * Math.floor(Number(proposal.contractMonths || 0)) +
      Number(proposal.shippingCost || 0) +
      Number(proposal.setupFee || 0) +
      gcAvulsosContratoMensal(proposal)) *
      100
  ) / 100;
  const totalEsperado = contratoMensal
    ? Math.round(
        (Number(proposal.monthlyRecurringTotal) * pagamentos.length +
          Number(proposal.shippingCost || 0) +
          Number(proposal.setupFee || 0) +
          gcAvulsosContratoMensal(proposal)) *
          100
      ) / 100
    : parcelasGravadas && gcEhContratoMensal(proposal)
      ? totalContrato
      : totalOrcamento;
  const bateGravadas =
    parcelasGravadas && gcEhContratoMensal(proposal) && Math.abs(soma - totalContrato) <= 0.01 + 1e-9;
  if (!bateGravadas && Math.abs(soma - totalEsperado) > 0.01 + 1e-9) {
    return aVistaSemParcelas(`soma_parcelas_diferente_do_total: soma=${soma.toFixed(2)} total=${totalEsperado.toFixed(2)}; enviado à vista sem parcelas`);
  }
  return {
    condicao: contratoMensal && pagamentos.length > 1 ? 'parcelado' : condicao,
    pagamentos,
    numeroParcelas: pagamentos.length,
    primeiraParcela: primeiraFinal,
    intervaloDias: intervalo,
    formaPagamentoId: forma?.id || null,
    avisos,
  };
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
      return 'Concretizado';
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

function confirmedItemId(item: ErpProposalItem, lookups: GcExportLookups): string | undefined {
  const link = (lookups.itemLinks || []).find((entry) => entry.itemId === item.id && entry.gcId);
  return link?.gcId || undefined;
}

function lineDetails(item: ErpProposalItem): string {
  return stripStiHubRefs(item.lineDetails || item.details);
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

/** Avisos de pagamento por payload montado. Não entram no JSON enviado ao GC. */
const gcPayloadAvisos = new WeakMap<object, string[]>();

export function avisosPagamentoDoPayload(payload: Record<string, unknown> | null | undefined): string[] {
  return payload && typeof payload === 'object' ? [...(gcPayloadAvisos.get(payload) || [])] : [];
}

export function buildGcOrcamentoPayload(
  proposal: ErpCommercialProposal,
  lookups: GcExportLookups = {}
): Record<string, unknown> {
  const produtos: Array<{ produto: Record<string, unknown> }> = [];
  const servicos: Array<{ servico: Record<string, unknown> }> = [];
  const contratoTotal = gcEhContratoMensal(proposal);
  const linhasRecorrentes: Array<Record<string, unknown>> = [];
  for (const item of proposal.items || []) {
    const qty = Math.max(1, Number(item.quantity || 1));
    const unit = Number(item.unitPrice || 0);
    const total = Number(item.subtotal ?? item.totalMonthly ?? qty * unit);
    const details = lineDetails(item);
    const gcId = confirmedItemId(item, lookups);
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
    if (contratoTotal && item.isRecurring !== false) linhasRecorrentes.push(row);
  }
  if (contratoTotal) {
    // Locação: o total do orçamento no GC passa a ser o valor do contrato (Marcéllo, 15/12/2026 12:42).
    // Os itens recorrentes passam a valer mensalidade × meses. A quantidade continua sendo a dos equipamentos,
    // para não distorcer o estoque (os produtos de locação no GC têm movimenta_estoque = 1).
    const meses = Math.floor(Number(proposal.contractMonths));
    for (const row of linhasRecorrentes) {
      row.valor_venda = Math.round(Number(row.valor_venda) * meses * 100) / 100;
      row.valor_total = Math.round(Number(row.valor_total) * meses * 100) / 100;
      row.detalhes = [row.detalhes, `Locação: valor mensal × ${meses} meses`].filter(Boolean).join(' | ');
    }
    const setup = Number(proposal.setupFee || 0);
    if (Number.isFinite(setup) && setup > 0) {
      servicos.push({
        servico: {
          nome_servico: 'Setup / instalação (cobrança única)',
          quantidade: 1,
          valor_venda: setup,
          valor_total: setup,
          desconto_valor: 0,
          desconto_porcentagem: 0,
          sigla_unidade: 'SV',
        },
      });
    }
  }

  const introducao = stripStiHubRefs(proposal.introductionText);
  const observacoes = [stripStiHubRefs(proposal.commercialNotes), stripStiHubRefs(proposal.technicalClauses)]
    .map((s) => String(s || '').trim())
    .filter((s, i, arr) => s && arr.indexOf(s) === i && s !== introducao)
    .join('\n\n');
  const code = String(proposal.code || '').trim();
  const clienteId = lookups.clienteId || null;
  const sendCodigo = /^\d+$/.test(code) && lookups.omitCodigo !== true;

  const planoPagamento = buildGcPagamentos(proposal, gcOrcamentoTotalFromPayload(produtos, servicos, proposal), {
    dataGravacao: lookups.dataGravacao,
    formaPagamento: lookups.formaPagamento,
  });
  const situacaoId = mapProposalStatusToGcSituacaoId(proposal.status);
  const condicaoTexto = String(proposal.paymentCondition || '').trim();
  const observacoesComCondicaoBase =
    condicaoTexto && !['a_vista', 'parcelado'].includes(condicaoTexto) && !observacoes.includes(condicaoTexto)
      ? [observacoes, `Condição de pagamento: ${stripStiHubRefs(condicaoTexto)}`].filter(Boolean).join('\n\n')
      : observacoes;

  const observacoesComCondicao = planoPagamento.pendenteRecebimento && lookups.omitirTextoRecebimento !== true
    ? [observacoesComCondicaoBase, GC_EXPORT_TEXTO_PENDENTE_RECEBIMENTO].filter(Boolean).join('\n\n')
    : observacoesComCondicaoBase;

  const payload: Record<string, unknown> = {
    ...(sendCodigo ? { codigo: code } : {}),
    ...(clienteId ? { cliente_id: clienteId } : {}),
    nome_cliente: proposal.companyName || '',
    nome_vendedor: proposal.sellerName || '',
    data: String(proposal.proposalDate || proposal.createdAt || '').slice(0, 10),
    previsao_entrega: proposal.deliveryForecast || proposal.validUntil || '',
    validade: proposal.deliveryLeadTime || proposal.validUntil || '',
    nome_situacao: mapProposalStatusToGcSituacao(proposal.status),
    ...(situacaoId ? { situacao_id: situacaoId } : {}),
    aos_cuidados_de: proposal.careOf || proposal.contactName || '',
    introducao,
    observacoes: observacoesComCondicao,
    observacoes_interna: [stripStiHubRefs(proposal.internalNotes), stiHubRefMarker(proposal.id)].filter(Boolean).join('\n'),
    valor_frete: Number(proposal.shippingCost || 0),
    desconto_valor: Number(proposal.discountAmount || 0),
    desconto_porcentagem: Number(proposal.discountPercentGlobal || 0),
    condicao_pagamento: planoPagamento.condicao,
    numero_parcelas: planoPagamento.numeroParcelas,
    ...(planoPagamento.primeiraParcela ? { data_primeira_parcela: planoPagamento.primeiraParcela } : {}),
    ...(planoPagamento.intervaloDias != null ? { intervalo_dias: planoPagamento.intervaloDias } : {}),
    ...(planoPagamento.formaPagamentoId ? { forma_pagamento_id: planoPagamento.formaPagamentoId } : {}),
    loja_id: GC_EXPORT_EMITTER.lojaId,
    nome_loja: GC_EXPORT_EMITTER.nomeLoja,
    produtos,
    servicos,
    pagamentos: planoPagamento.pagamentos,
  };
  const avisosPayload = [...planoPagamento.avisos];
  if (planoPagamento.pendenteRecebimento && lookups.omitirTextoRecebimento === true) {
    avisosPayload.push('texto_recebimento_omitido: --sem-texto-recebimento; frase do recebimento fora das observações públicas');
  }
  if (avisosPayload.length) gcPayloadAvisos.set(payload, avisosPayload);
  return payload;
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
    persistDb?: boolean;
    forceMethod?: 'POST' | 'PUT';
    forceOrcamentoId?: string | null;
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
    dataGravacao: lookups.dataGravacao || gcHojeSaoPaulo(opts.now || new Date()),
    clienteId: opts.clienteId !== undefined ? opts.clienteId : lookups.clienteId,
    omitCodigo: opts.omitCodigo === true || lookups.omitCodigo === true,
  });
  if (opts.dryRun) return { action: 'DRY_RUN', payload };
  // Valores monetários inválidos: revisão manual, nada é enviado ao GC.
  if (validarValoresGc(proposal).length) return { action: 'SKIP', payload };
  const method = opts.forceMethod || (knownGcOrcamentoId(proposal) ? 'PUT' : 'POST');
  const orcamentoId = method === 'PUT' ? (opts.forceMethod ? opts.forceOrcamentoId || null : knownGcOrcamentoId(proposal)) : null;
  if (method === 'PUT' && !orcamentoId) return { action: 'SKIP' };
  const req: GcOrcamentoWriteRequest = {
    method,
    path: method === 'PUT' && orcamentoId ? `/orcamentos/${encodeURIComponent(orcamentoId)}` : '/orcamentos',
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
  if (opts.persistDb) await persistMarker(saved);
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

export interface GcCargaProof {
  proposalId: string;
  stiCode: string;
  gcId: string;
  clienteId: string;
  gcCode?: string | null;
}

export interface GcWriteLookup<T> {
  status: 'ok' | 'indeterminate';
  value: T | null;
}

function codigoConfere(
  hit: GcOrcamentoHit,
  stiCode: string,
  conflitoNumero: boolean,
  codigoConflito: string | null
): boolean {
  if (String(hit.codigo || '') === stiCode) return true;
  return conflitoNumero && Boolean(codigoConflito) && String(hit.codigo || '') === codigoConflito;
}

function referenciaValida(
  hit: GcOrcamentoHit,
  proposalId: string,
  clienteId: string,
  stiCode: string,
  conflitoNumero: boolean,
  codigoConflito: string | null
): boolean {
  if (hit.observacoesInterna == null) return false;
  if (!hasExactStiHubRef(hit.observacoesInterna, proposalId)) return false;
  if (!hit.clienteId || hit.clienteId !== clienteId) return false;
  return codigoConfere(hit, stiCode, conflitoNumero, codigoConflito);
}

export function decideGcOrcamentoWrite(input: {
  provedGcId: string | null;
  inputOrcamentoId: string | null;
  clienteId: string;
  stiCode: string;
  conflitoNumero: boolean;
  codigoConflito: string | null;
  proposalId: string;
  byCodigoCliente: GcWriteLookup<GcOrcamentoHit>;
  verifiedProof: GcWriteLookup<GcOrcamentoHit>;
  porReferencia: GcWriteLookup<GcOrcamentoHit[]>;
}): { action: 'POST' | 'PUT' | 'SKIP'; orcamentoId: string | null; motivo: string | null } {
  void input.inputOrcamentoId;
  if (
    input.byCodigoCliente.status === 'indeterminate' ||
    input.verifiedProof.status === 'indeterminate' ||
    input.porReferencia.status === 'indeterminate'
  ) {
    return { action: 'SKIP', orcamentoId: null, motivo: 'leitura_indeterminada' };
  }
  const candidatos = input.porReferencia.value || [];
  if (candidatos.some((hit) => hit.observacoesInterna == null)) {
    return { action: 'SKIP', orcamentoId: null, motivo: 'leitura_indeterminada' };
  }
  const validos = candidatos.filter((hit) => referenciaValida(
    hit,
    input.proposalId,
    input.clienteId,
    input.stiCode,
    input.conflitoNumero,
    input.codigoConflito
  ));
  if (validos.length === 1) return { action: 'PUT', orcamentoId: validos[0].id, motivo: null };
  if (validos.length > 1 || candidatos.length > 0) {
    return { action: 'SKIP', orcamentoId: null, motivo: 'revisao_manual' };
  }
  const verified = input.verifiedProof.value;
  const provaConfere = Boolean(
    input.provedGcId
    && verified
    && verified.id === input.provedGcId
    && verified.clienteId === input.clienteId
    && codigoConfere(verified, input.stiCode, input.conflitoNumero, input.codigoConflito)
  );
  if (provaConfere && verified) return { action: 'PUT', orcamentoId: verified.id, motivo: null };
  if (input.provedGcId && input.verifiedProof.value && input.verifiedProof.value.id === input.provedGcId) {
    return { action: 'SKIP', orcamentoId: null, motivo: 'revisao_manual' };
  }
  if (input.byCodigoCliente.value) return { action: 'SKIP', orcamentoId: null, motivo: 'orcamento_ja_existe' };
  return { action: 'POST', orcamentoId: null, motivo: null };
}

export function gcProofKey(accessToken: string, secret: string): string {
  return createHmac('sha256', 'sti-hub-gc-export-v1').update(String(accessToken)).update('\0').update(String(secret)).digest('hex');
}

function proofMac(body: string, key: string): string {
  return createHmac('sha256', key).update(body).digest('hex');
}

export function sealGcExportResult(data: Record<string, unknown>, key: string | null): Record<string, unknown> {
  const body = JSON.stringify({
    proofs: data.proofs || [],
    results: data.results || [],
    propostas: data.propostas || [],
    pending: data.pending || null,
  });
  if (!key) return JSON.parse(body) as Record<string, unknown>;
  return { ...(JSON.parse(body) as Record<string, unknown>), hmac: proofMac(body, key) };
}

function signedRecord(raw: unknown, key: string | null): Record<string, unknown> | null {
  if (!key || !raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  const given = String(rec.hmac || '');
  if (!/^[0-9a-f]{64}$/i.test(given)) return null;
  const body = JSON.stringify({
    proofs: rec.proofs || [],
    results: rec.results || [],
    propostas: rec.propostas || [],
    pending: rec.pending || null,
  });
  const mac = proofMac(body, key);
  const a = Buffer.from(given, 'hex');
  const b = Buffer.from(mac, 'hex');
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return rec;
}

export function readTrustedProofs(raw: unknown, key: string | null): GcCargaProof[] {
  const rec = signedRecord(raw, key);
  return rec ? proofsFromResultFile(rec) : [];
}

export function readTrustedPending(raw: unknown, key: string | null): Array<{ proposalId: string; ref: string }> {
  const rec = signedRecord(raw, key);
  if (!rec) return [];
  const pending = rec.pending;
  const list = Array.isArray(pending) ? pending : pending && typeof pending === 'object' ? [pending] : [];
  return list
    .map((item) => item as { proposalId?: string; ref?: string })
    .filter((item) => item.proposalId)
    .map((item) => ({ proposalId: String(item.proposalId), ref: String(item.ref || '') }));
}

export function proofsFromResultFile(raw: unknown): GcCargaProof[] {
  if (!raw || typeof raw !== 'object') return [];
  const rec = raw as { proofs?: GcCargaProof[]; results?: Array<{ id?: string; action?: string; state?: ErpProposalGcExportState }> };
  if (Array.isArray(rec.proofs) && rec.proofs.length) {
    return rec.proofs.filter((proof) => proof && proof.proposalId && proof.gcId);
  }
  const out: GcCargaProof[] = [];
  for (const row of rec.results || []) {
    if (row?.action !== 'SYNCED' || !row.id) continue;
    const gcId = String(row.state?.orcamentoId || row.state?.codeMap?.gcId || '').trim();
    if (!gcId) continue;
    out.push({
      proposalId: String(row.id),
      stiCode: String(row.state?.codeMap?.stiCode || ''),
      gcId,
      gcCode: row.state?.codeMap?.gcCode || null,
      clienteId: String(row.state?.clienteId || ''),
    });
  }
  return out;
}

export function openExclusiveNoFollow(file: string): number {
  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW || 0);
  return fs.openSync(file, flags, 0o600);
}

export function writeGcExportResultFile(file: string, data: unknown): void {
  const tmp = path.join(path.dirname(file), `.gc-export-${randomBytes(16).toString('hex')}.tmp`);
  const fd = openExclusiveNoFollow(tmp);
  try {
    fs.writeFileSync(fd, JSON.stringify(data, null, 2));
    fs.fchmodSync(fd, 0o600);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
  fs.chmodSync(file, 0o600);
}

export function acquireGcExportLock(lockPath: string): { release: () => void } {
  const body = `${JSON.stringify({ pid: process.pid, hostname: os.hostname(), startedAt: new Date().toISOString() })}\n`;
  let fd: number;
  try {
    fd = fs.openSync(lockPath, 'wx', 0o600);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
      let info = '';
      try {
        info = fs.readFileSync(lockPath, 'utf8').trim();
      } catch {
        info = 'sem metadados';
      }
      const occupied = new Error(
        `Trava ocupada em ${lockPath}. ${info} Se a execução caiu, confira que o PID não existe e apague o arquivo. Não há expiração automática.`
      );
      (occupied as NodeJS.ErrnoException).code = 'EEXIST';
      throw occupied;
    }
    throw err;
  }
  fs.writeFileSync(fd, body);
  return {
    release() {
      fs.closeSync(fd);
      try {
        fs.unlinkSync(lockPath);
      } catch {
        // o lock já saiu
      }
    },
  };
}

type GcExportApplyResult = GcExportRunResult & { id: string; motivo: string | null; status?: string; avisos?: string[] };

function pendingSemDesfechoParaCodigo(
  pending: Array<{ proposalId: string; ref: string }>,
  rows: Array<{ id: string; code: string }>,
  row: { id: string; code: string },
  proposals: Array<{ id: string; code?: string | null }> = []
): boolean {
  // Usa todas as propostas do arquivo, inclusive as fora de --only, para achar o código da pendente.
  const codeOf = new Map<string, string>();
  for (const item of proposals) codeOf.set(item.id, String(item.code || '').trim());
  for (const item of rows) if (!codeOf.get(item.id)) codeOf.set(item.id, item.code);
  return pending.some((item) => {
    if (item.proposalId === row.id) return true;
    const code = codeOf.get(item.proposalId);
    return Boolean(code) && code === row.code;
  });
}

export async function applyGcExportPreview(
  rows: GcExportPreviewRow[],
  proposals: ErpCommercialProposal[],
  opts: {
    transport?: GcExportTransport;
    now?: Date;
    directory?: GcExportDirectory;
    proofs?: GcCargaProof[];
    formaPagamento?: Map<string, { id: string; nome: string }>;
    semTextoRecebimento?: Set<string>;
    pending?: Array<{ proposalId: string; ref: string }>;
    resultadoAnterior?: unknown;
    proofKey?: string | null;
    persistDb?: boolean;
    onProgress?: (snapshot: {
      proofs: GcCargaProof[];
      results: GcExportApplyResult[];
      pending: Array<{ proposalId: string; ref: string }>;
    }) => void;
  } = {}
): Promise<GcExportApplyResult[]> {
  const byId = new Map(proposals.map((proposal) => [proposal.id, proposal]));
  const byRow = new Map(rows.map((row) => [row.id, row]));
  const store: ProposalGcExportStore = {
    getProposal: (id) => byId.get(id) || null,
    listProposals: () => [...byId.values()],
    lookupsFor: (proposal) => {
      const row = byRow.get(proposal.id);
      return {
        formaPagamento: row ? opts.formaPagamento?.get(row.code) || null : null,
        omitirTextoRecebimento: row ? opts.semTextoRecebimento?.has(row.code) === true : false,
        clienteId: row?.clienteId || null,
        omitCodigo: row?.conflitoNumero === true,
        itemLinks: (row?.itens || []).map((item) => ({ itemId: item.itemId, gcId: item.gcId })),
        catalog: [],
      };
    },
    recordProposalGcExport: (id, state, orcamentoId) => {
      const found = byId.get(id);
      if (!found) return;
      found.gestaoClickExport = state;
      found.gestaoClickOrcamentoId = orcamentoId;
    },
  };
  const proofs = [...(opts.proofs || [])];
  const sentCodeClient = new Set<string>();
  const pendingConfiavel = opts.resultadoAnterior !== undefined
    ? readTrustedPending(opts.resultadoAnterior, opts.proofKey ?? null)
    : [...(opts.pending || [])];
  const openPending = pendingConfiavel.filter((item) => !proofs.some((proof) => proof.proposalId === item.proposalId));
  const out: GcExportApplyResult[] = [];
  const snapshot = (extra: { proposalId: string; ref: string } | null = null) => {
    const pending = extra
      ? [...openPending.filter((item) => item.proposalId !== extra.proposalId), extra]
      : openPending;
    opts.onProgress?.({ proofs, results: out, pending });
  };
  for (const row of rows) {
    const propostaDaLinha = byId.get(row.id);
    const valoresInvalidos = !row.pulada && propostaDaLinha ? validarValoresGc(propostaDaLinha) : [];
    if (valoresInvalidos.length) {
      out.push({
        id: row.id,
        action: 'SKIP',
        status: 'revisao_manual',
        motivo: `revisao_manual: valores_invalidos: ${valoresInvalidos.join('; ')}`,
      });
      snapshot();
      continue;
    }
    if (row.pulada || !row.clienteId) {
      out.push({ id: row.id, action: 'SKIP', motivo: row.motivo || 'cliente_nao_encontrado' });
      snapshot();
      continue;
    }
    const sentKey = row.code;
    if (sentCodeClient.has(sentKey)) {
      out.push({ id: row.id, action: 'SKIP', motivo: 'codigo_ja_enviado_nesta_execucao' });
      snapshot();
      continue;
    }
    const proof = proofs.find((item) => item.proposalId === row.id && item.clienteId === row.clienteId) || null;
    const proposal = byId.get(row.id);
    let decision: { action: 'POST' | 'PUT' | 'SKIP'; orcamentoId: string | null; motivo: string | null };
    if (!opts.directory) {
      decision = { action: 'POST', orcamentoId: null, motivo: null };
    } else {
      try {
        const found = await opts.directory.findOrcamentoByCodigoECliente(row.code, row.clienteId);
        const verified = proof ? await opts.directory.getOrcamento(proof.gcId) : null;
        const refs = await opts.directory.findOrcamentosDaProposta({
          proposalId: row.id,
          clienteId: row.clienteId,
          data: String(proposal?.proposalDate || '').slice(0, 10),
          valor: Number(proposal?.totalContractValue || 0),
        });
        decision = decideGcOrcamentoWrite({
          provedGcId: proof?.gcId || null,
          inputOrcamentoId: proposal ? knownGcOrcamentoId(proposal) : null,
          clienteId: row.clienteId,
          stiCode: row.code,
          conflitoNumero: row.conflitoNumero,
          codigoConflito: proof?.gcCode || null,
          proposalId: row.id,
          byCodigoCliente: { status: 'ok', value: found },
          verifiedProof: { status: 'ok', value: verified },
          porReferencia: { status: 'ok', value: refs },
        });
      } catch (err) {
        if (!(err instanceof GcReadIndeterminate)) throw err;
        decision = { action: 'SKIP', orcamentoId: null, motivo: 'leitura_indeterminada' };
      }
    }
    if (decision.action === 'SKIP') {
      out.push({ id: row.id, action: 'SKIP', motivo: decision.motivo });
      snapshot();
      continue;
    }
    if (decision.action === 'POST' && pendingSemDesfechoParaCodigo(openPending, rows, row, proposals)) {
      out.push({ id: row.id, action: 'SKIP', status: 'revisao_manual', motivo: 'pending_sem_desfecho' });
      snapshot();
      continue;
    }
    if (decision.action === 'POST') {
      sentCodeClient.add(sentKey);
      snapshot({ proposalId: row.id, ref: stiHubRefMarker(row.id) });
    }
    const res = await runProposalGcExport(store, row.id, {
      transport: opts.transport,
      force: true,
      now: opts.now,
      clienteId: row.clienteId,
      clienteMetodo: row.metodo,
      omitCodigo: row.conflitoNumero,
      persistDb: opts.persistDb === true,
      forceMethod: decision.action,
      forceOrcamentoId: decision.orcamentoId,
      codeMap: {
        stiCode: row.code,
        gcCode: null,
        gcId: decision.orcamentoId,
        conflitoNumero: row.conflitoNumero,
      },
    });
    if (res.action === 'SYNCED' && res.state?.orcamentoId) {
      const done = openPending.findIndex((item) => item.proposalId === row.id);
      if (done >= 0) openPending.splice(done, 1);
      const next: GcCargaProof = {
        proposalId: row.id,
        stiCode: row.code,
        gcId: String(res.state.orcamentoId),
        gcCode: res.state.codeMap?.gcCode || null,
        clienteId: row.clienteId,
      };
      const at = proofs.findIndex((item) => item.proposalId === row.id);
      if (at >= 0) proofs[at] = next;
      else proofs.push(next);
    }
    const avisosRes = avisosPagamentoDoPayload(res.payload);
    out.push({ id: row.id, motivo: row.motivo, ...res, ...(avisosRes.length ? { avisos: avisosRes } : {}) });
    snapshot();
  }
  return out;
}

export async function runProposalGcExportCli(
  argv: string[],
  deps: { directory?: GcExportDirectory; proofKey?: string | null } = {}
): Promise<number> {
  const args = parseGcExportCliArgs(argv);
  if (args.error) {
    console.error(args.error);
    return 2;
  }
  if (!args.file) {
    console.log('Uso: npx tsx scripts/export-proposals-to-gestaoclick.ts --dry-run --file propostas.json [--exclude 4726,4730] [--only 4745]');
    console.log('Sem --apply nada é enviado. A carga lê o JSON local e não abre o Neon. erp_proposals só é gravado com --persist-db.');
    return 0;
  }
  const raw = JSON.parse(fs.readFileSync(args.file, 'utf8')) as ErpCommercialProposal[];
  const list = Array.isArray(raw) ? raw : [];
  let lock: { release: () => void } | null = null;
  try {
    lock = acquireGcExportLock(`${args.file}.gc-export.lock`);
  } catch (err) {
    console.error(err instanceof Error ? err.message : 'Não foi possível criar a trava.');
    return 2;
  }
  try {
  const sourceDirectory = deps.directory || (gcExportNetworkBlocked() || !getEffectiveGestaoClickCredentials() ? offlineGcExportDirectory() : liveGcExportDirectory());
  const directory = createGcExportLookupCache(sourceDirectory);
  const rows = await buildGcExportPreview(list, directory, {
    only: args.only,
    exclude: args.exclude,
    formaPagamento: args.formaPagamento,
    semTextoRecebimento: args.semTextoRecebimento,
  });
  const dryFile = `${args.file}.gc-export-dry-run.json`;
  if (!args.apply) {
    writeGcExportResultFile(dryFile, { dryRun: true, propostas: rows });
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
  const outFile = `${args.file}.gc-export-result.json`;
  const creds = getEffectiveGestaoClickCredentials();
  const proofKey = deps.proofKey || (creds ? gcProofKey(creds.accessToken, creds.secretAccessToken) : null);
  let proofs: GcCargaProof[] = [];
  let resultadoAnterior: unknown;
  if (fs.existsSync(outFile)) {
    try {
      resultadoAnterior = JSON.parse(fs.readFileSync(outFile, 'utf8')) as unknown;
      proofs = readTrustedProofs(resultadoAnterior, proofKey);
    } catch {
      console.error('O arquivo de resultado anterior não pôde ser lido. Nada foi enviado.');
      return 2;
    }
  }
  const proposals = list.map((proposal) => ({ ...proposal }));
  const results = await applyGcExportPreview(rows, proposals, {
    directory: sourceDirectory,
    formaPagamento: args.formaPagamento,
    semTextoRecebimento: args.semTextoRecebimento,
    proofs,
    resultadoAnterior,
    proofKey,
    persistDb: args.persistDb,
    onProgress: (snapshot) => writeGcExportResultFile(outFile, sealGcExportResult({
      apply: true,
      proofs: snapshot.proofs,
      results: snapshot.results,
      propostas: rows,
      pending: snapshot.pending,
    }, proofKey)),
  });
  const failed = results.filter((row) => row.action === 'FAILED').length;
  console.log(JSON.stringify({
    apply: true,
    outFile,
    ok: results.filter((row) => row.action === 'SYNCED').length,
    skipped: results.filter((row) => row.action === 'SKIP').length,
    failed,
  }, null, 2));
  return failed ? 1 : 0;
  } finally {
    lock.release();
  }
}

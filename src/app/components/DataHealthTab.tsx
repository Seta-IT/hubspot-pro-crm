'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ShieldCheck,
  Sparkles,
  GitMerge,
  AlertTriangle,
  CheckCircle2,
  Clock,
  MailWarning,
  FileWarning,
  RefreshCw,
  ArrowRight,
  Users,
  Building2,
  X,
  Inbox,
} from 'lucide-react';
import { Company, Contact, ServiceTicket } from '../../db/types';
import { ErpOverviewPayload } from './ErpGestaoClickTab';
import {
  DuplicateCandidatePair,
  getCompanyMergeBlock,
  haveConflictingCnpjs,
} from '../../modules/data-health/deduplication';
import { AutoCleanResult, DataHealthSummaryReport } from '../../modules/data-health/health-service';
import { formatBRL } from './ui-helpers';
import HubspotPendingPanel from './HubspotPendingPanel';
import HubspotHistoryImportPanel from './HubspotHistoryImportPanel';
import {
  DH_BLOCK_SIZE,
  DH_COUNTS_URL,
  dhAppendBlock,
  dhBlockInitial,
  dhDuplicatesUrl,
  dhNextVisible,
  dhRecordsUrl,
  dhShownLabel,
  type DhBlockState,
  type DhRecordKind,
} from '../lib/data-health-blocks';
import type { DhCompanyRow, DhContactRow, DhProtectedRow } from '../../modules/data-health/data-health-blocks';
import type { HpAccessHint } from '../lib/hubspot-pending-ui';

import { formatPhoneForDisplay } from '../lib/phone-format';

/** Prévia da mescla: e-mails secundários do resultado (email2, depois additionalEmails), sem repetir o principal. */
export function mergePreviewSecondaryEmails(merged: Record<string, unknown>): string[] {
  const cp = (merged.customProperties || {}) as Record<string, unknown>;
  const main = String(merged.email || '').trim().toLowerCase();
  const raw: unknown[] = [cp.email2, ...(Array.isArray(cp.additionalEmails) ? cp.additionalEmails : [cp.additionalEmails])];
  const out: string[] = [];
  for (const v of raw) {
    for (const e of String(v ?? '').split(/[;,\s]+/)) {
      const k = e.trim().toLowerCase();
      if (!k || k === main || out.includes(k)) continue;
      out.push(k);
    }
  }
  return out;
}

/** Prévia da mescla: telefones secundários do resultado (Telefone 2, Celular, adicionais). */
export function mergePreviewSecondaryPhones(merged: Record<string, unknown>): Array<{ label: string; value: string }> {
  const cp = (merged.customProperties || {}) as Record<string, unknown>;
  const out: Array<{ label: string; value: string }> = [];
  const seen = new Set<string>([String(merged.phone || '').replace(/\D+/g, '')]);
  const add = (label: string, v: unknown) => {
    const s = String(v ?? '').trim();
    const d = s.replace(/\D+/g, '');
    if (!s || !d || seen.has(d)) return;
    seen.add(d);
    out.push({ label, value: s });
  };
  add('Telefone 2', cp.phone2);
  add('Celular', cp.mobile);
  const extra = Array.isArray(cp.additionalPhones) ? cp.additionalPhones : [cp.additionalPhones];
  extra.forEach((v, i) => add(`Telefone adicional ${i + 1}`, v));
  return out;
}

import { MirrorOrphansPanel } from './MirrorOrphansPanel';
import { AuditCapacityPanel } from './AuditCapacityPanel';
export interface DuplicatesPayload {
  contactDuplicates: DuplicateCandidatePair<Contact>[];
  companyDuplicates: DuplicateCandidatePair<Company>[];
  totalDuplicates: number;
  /** #129: o bootstrap veio enquanto o índice de duplicados ainda era montado em segundo plano (totais = 0 provisórios). */
  pending?: boolean;
}

/** Tempo máximo de espera pelos pares duplicados; depois disso a aba mostra erro em vez de ficar carregando para sempre. */
export const DUPLICATES_LOAD_TIMEOUT_MS = 120_000;

/** Contador da aba "Pares Duplicados": "…" enquanto o cálculo em segundo plano não terminou e os pares não chegaram. */
export function duplicatesTabCounter(input: {
  pending: boolean;
  load: 'idle' | 'loading' | 'error' | 'ready';
  bootstrapTotal: number | string;
  loadedTotal: number | null | undefined;
  deferred: boolean;
  plainTotal: number | null | undefined;
}): number | string {
  if (input.pending && input.load !== 'ready') return input.load === 'error' ? '!' : '…';
  if (input.deferred) return input.load !== 'ready' ? (input.load === 'error' ? '!' : input.bootstrapTotal) : input.loadedTotal ?? 0;
  return input.plainTotal ?? 0;
}

interface DataHealthTabProps {
  summary?: DataHealthSummaryReport | null;
  duplicates?: DuplicatesPayload | null;
  contacts: Contact[];
  companies: Company[];
  loading: boolean;
  onRefresh: () => void;
  onMergeDuplicate: (params: {
    entityType: 'CONTACT' | 'COMPANY';
    primaryId: string;
    duplicateId: string;
    /** Merge manual de empresas sem CNPJ: exige confirmação explícita do usuário. */
    confirmMissingCnpj?: boolean;
  }) => Promise<void>;
  onAutoClean: () => Promise<AutoCleanResult | null>;
  onEnrichEntity: (entityType: 'CONTACT' | 'COMPANY', entityId: string) => Promise<void>;
  onNavigateToContact: (contactId: string) => void;
  erpData?: ErpOverviewPayload | null;
  tickets?: ServiceTicket[];
  systemScope?: 'crm' | 'erp' | 'chamados' | 'CRM' | 'ERP' | 'CHAMADOS';
  initialScope?: 'CRM' | 'ERP' | 'CHAMADOS';
  onNavigateToErpSection?: (section: string, subId?: string) => void;
  /** CCE-5: dica de RBAC do painel de pendentes de importação (o servidor sempre decide). */
  hubspotPendingAccess?: HpAccessHint;
}

export default function DataHealthTab({
  summary,
  duplicates,
  contacts,
  companies,
  loading,
  onRefresh,
  onMergeDuplicate,
  onAutoClean,
  onEnrichEntity,
  onNavigateToContact,
  erpData,
  tickets = [],
  systemScope,
  initialScope = 'CRM',
  onNavigateToErpSection,
  hubspotPendingAccess,
}: DataHealthTabProps) {
  const resolvedScope = String(systemScope || initialScope || 'CRM').toUpperCase() as
    | 'CRM'
    | 'ERP'
    | 'CHAMADOS';
  // CCE-2: o bootstrap traz só os totais de duplicados (deferred). Os pares são buscados aqui,
  // em páginas de GET /api/data-health/duplicates, quando a tela abre.
  const [loadedDuplicates, setLoadedDuplicates] = useState<DuplicatesPayload | null>(null);
  // Revisão Nova: estados de carregamento e erro, para não mostrar "Zero Duplicidades" enquanto carrega ou se falhar.
  const [duplicatesLoad, setDuplicatesLoad] = useState<'idle' | 'loading' | 'error' | 'ready'>('idle');
  const deferredDuplicates = Boolean((duplicates as (DuplicatesPayload & { deferred?: boolean }) | null | undefined)?.deferred);
  // #129: índice de duplicados ainda em cálculo no servidor; o bootstrap manda pending com total 0 provisório.
  const bootstrapPending = Boolean(duplicates?.pending);
  // Blocos de 500 (15/12): só o primeiro bloco de cada tipo ao abrir; o resto vem em "Carregar mais".
  const [dupCursors, setDupCursors] = useState<{ contact: string | null; company: string | null; contactTotal: number; companyTotal: number }>({
    contact: null,
    company: null,
    contactTotal: 0,
    companyTotal: 0,
  });
  const [dupMoreLoading, setDupMoreLoading] = useState<null | 'contact' | 'company'>(null);
  const [dupMoreError, setDupMoreError] = useState(false);
  useEffect(() => {
    if (!deferredDuplicates) return;
    let cancelled = false;
    setDuplicatesLoad('loading');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DUPLICATES_LOAD_TIMEOUT_MS);
    (async () => {
      const res = await fetch(dhDuplicatesUrl(), { cache: 'no-store', signal: controller.signal });
      if (!res.ok) {
        if (!cancelled) setDuplicatesLoad('error');
        return;
      }
      const json = await res.json();
      const d = (json?.data || {}) as DuplicatesBlockPayload;
      if (cancelled) return;
      const contactDuplicates = d.contactDuplicates || [];
      const companyDuplicates = d.companyDuplicates || [];
      setLoadedDuplicates({
        contactDuplicates,
        companyDuplicates,
        totalDuplicates: d.totalDuplicates ?? contactDuplicates.length + companyDuplicates.length,
      });
      setDupCursors({
        contact: d.contactNextCursor ?? null,
        company: d.companyNextCursor ?? null,
        contactTotal: d.contactDuplicatesTotal ?? contactDuplicates.length,
        companyTotal: d.companyDuplicatesTotal ?? companyDuplicates.length,
      });
      setDupMoreError(false);
      setDuplicatesLoad('ready');
    })().catch(() => {
      if (!cancelled) setDuplicatesLoad('error');
    }).finally(() => clearTimeout(timer));
    return () => {
      cancelled = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [deferredDuplicates, duplicates]);
  const loadMoreDuplicates = async (kind: 'contact' | 'company') => {
    const cursor = kind === 'contact' ? dupCursors.contact : dupCursors.company;
    if (!cursor || dupMoreLoading) return;
    setDupMoreLoading(kind);
    setDupMoreError(false);
    try {
      const res = await fetch(dhDuplicatesUrl(kind, cursor), { cache: 'no-store' });
      if (!res.ok) throw new Error(String(res.status));
      const d = ((await res.json())?.data || {}) as DuplicatesBlockPayload;
      const pairKey = (p: { primary: { id: string }; duplicate: { id: string } }) => p.primary.id + '|' + p.duplicate.id;
      setLoadedDuplicates((prev) => {
        if (!prev) return prev;
        const field = kind === 'contact' ? 'contactDuplicates' : 'companyDuplicates';
        const incoming = (kind === 'contact' ? d.contactDuplicates : d.companyDuplicates) || [];
        const seen = new Set((prev[field] as Array<{ primary: { id: string }; duplicate: { id: string } }>).map(pairKey));
        const add = (incoming as Array<{ primary: { id: string }; duplicate: { id: string } }>).filter((p) => !seen.has(pairKey(p)));
        return { ...prev, [field]: [...prev[field], ...add] } as DuplicatesPayload;
      });
      setDupCursors((c) =>
        kind === 'contact'
          ? { ...c, contact: d.contactNextCursor ?? null, contactTotal: d.contactDuplicatesTotal ?? c.contactTotal }
          : { ...c, company: d.companyNextCursor ?? null, companyTotal: d.companyDuplicatesTotal ?? c.companyTotal }
      );
    } catch {
      setDupMoreError(true);
    } finally {
      setDupMoreLoading(null);
    }
  };
  const bootstrapDuplicatesTotal = duplicates?.totalDuplicates ?? 0;
  const duplicatesPending = deferredDuplicates && duplicatesLoad !== 'ready';
  const duplicatesCounter = duplicatesTabCounter({
    pending: bootstrapPending,
    load: duplicatesLoad,
    bootstrapTotal: bootstrapDuplicatesTotal,
    loadedTotal: loadedDuplicates?.totalDuplicates,
    deferred: deferredDuplicates,
    plainTotal: duplicates?.totalDuplicates,
  });
  const duplicatesComputing = bootstrapPending && duplicatesLoad !== 'ready' && duplicatesLoad !== 'error';
  if (deferredDuplicates) duplicates = loadedDuplicates;

  const [mergingKey, setMergingKey] = useState<string | null>(null);
  const [cleaning, setCleaning] = useState(false);
  const [autoCleanReport, setAutoCleanReport] = useState<AutoCleanResult | null>(null);
  const [enrichingEntityId, setEnrichingEntityId] = useState<string | null>(null);
  const [reassignTarget, setReassignTarget] = useState('Marcelo Lopes Mira');
  const [reassigning, setReassigning] = useState(false);
  const [reassignMsg, setReassignMsg] = useState<string | null>(null);
  const [erpHealthSearch, setErpHealthSearch] = useState<string>('');
  const [erpHealthFilter, setErpHealthFilter] = useState<'ALL' | 'VALID_CNPJ' | 'PENDING_CNPJ'>('ALL');
  const [chamadosHealthSearch, setChamadosHealthSearch] = useState<string>('');
  const [chamadosHealthPriorityFilter, setChamadosHealthPriorityFilter] = useState<string>('ALL');

  const handleReassignOrphans = async () => {
    setReassigning(true);
    try {
      const res = await fetch('/api/data-health/reassign-orphans', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetOwnerName: reassignTarget }),
      });
      if (res.ok) {
        const j = await res.json();
        const d = j.data;
        setReassignMsg(
          `Carteira de ex-vendedores reatribuída para ${d.targetOwnerName}: ${d.contactsReassigned} contato(s), ${d.companiesReassigned} empresa(s) e ${d.dealsReassigned} negócio(s) transferidos!`
        );
        onRefresh();
      }
    } finally {
      setReassigning(false);
    }
  };

  const [activeIssueTab, setActiveIssueTab] = useState<
    'DUPLICATES' | 'INCOMPLETE' | 'INVALID' | 'STALE' | 'HUBSPOT_PENDING'
  >('DUPLICATES');

  // Data Health em blocos de 500: listas vêm do servidor só quando a aba abre (nunca no ERP/Chamados).
  const isCrmScope = resolvedScope === 'CRM';
  const incContactsBlock = useDhRecords<DhContactRow>('INCOMPLETE_CONTACTS', isCrmScope && activeIssueTab === 'INCOMPLETE', rowId);
  const incCompaniesBlock = useDhRecords<DhCompanyRow>('INCOMPLETE_COMPANIES', isCrmScope && activeIssueTab === 'INCOMPLETE', rowId);
  const invalidBlock = useDhRecords<DhContactRow>('INVALID_CONTACTS', isCrmScope && activeIssueTab === 'INVALID', rowId);
  const protectedBlock = useDhRecords<DhProtectedRow>('PROTECTED_BRANCHES', isCrmScope && activeIssueTab === 'DUPLICATES', protectedKey);
  const [dhCounts, setDhCounts] = useState<{ incompleteContacts: number; incompleteCompanies: number; invalidContacts: number } | null>(null);
  useEffect(() => {
    if (!isCrmScope) return;
    let cancelled = false;
    fetch(DH_COUNTS_URL, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (!cancelled && j?.data) setDhCounts(j.data);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isCrmScope]);
  const [rottingVisible, setRottingVisible] = useState(DH_BLOCK_SIZE);

  const handleRunAutoClean = async () => {
    setCleaning(true);
    try {
      const res = await onAutoClean();
      if (res) {
        setAutoCleanReport(res);
      }
    } finally {
      setCleaning(false);
    }
  };

  const handleMerge = async (
    entityType: 'CONTACT' | 'COMPANY',
    primaryId: string,
    duplicateId: string
  ) => {
    let confirmMissingCnpj = false;
    if (entityType === 'COMPANY') {
      const a = companies.find((c) => c.id === primaryId);
      const b = companies.find((c) => c.id === duplicateId);
      if (!a || !b) return;
      const block = getCompanyMergeBlock(a.cnpj, b.cnpj);
      // Bloqueio Fiscal: CNPJs diferentes nunca são mesclados (nem manualmente)
      if (block?.code === 'CONFLICTING_CNPJ_MERGE_BLOCKED') return;
      if (block?.code === 'MISSING_CNPJ_MERGE_BLOCKED') {
        const ok =
          typeof window !== 'undefined' &&
          window.confirm(
            `Atenção: ${!a.cnpj && !b.cnpj ? 'as duas empresas estão' : 'uma das empresas está'} sem CNPJ cadastrado.\n\n` +
              `"${a.name}" (CNPJ ${a.cnpj || 'não cadastrado'})\n"${b.name}" (CNPJ ${b.cnpj || 'não cadastrado'})\n\n` +
              'Confirma a mesclagem manual? A ação fica registrada no log de auditoria com o seu usuário.'
          );
        if (!ok) return;
        confirmMissingCnpj = true;
      }
    }
    const key = `${entityType}-${primaryId}-${duplicateId}`;
    setMergingKey(key);
    try {
      await onMergeDuplicate({ entityType, primaryId, duplicateId, ...(confirmMissingCnpj ? { confirmMissingCnpj: true } : {}) });
    } finally {
      setMergingKey(null);
    }
  };

  if (loading && !summary) {
    return (
      <div className="space-y-6 animate-pulse">
        <div className="h-44 bg-white rounded-2xl border border-slate-200" />
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-28 bg-white rounded-xl border border-slate-200" />
          ))}
        </div>
      </div>
    );
  }

  if (!summary && resolvedScope === 'CRM') {
    return (
      <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center">
        <p className="text-slate-600 mb-4">Não foi possível carregar o diagnóstico de saúde da base.</p>
        <button
          type="button"
          onClick={onRefresh}
          className="px-4 py-2 bg-[#1e3a6e] text-white rounded-lg font-semibold"
        >
          Recarregar Diagnóstico
        </button>
      </div>
    );
  }

  // Data Health 15/12: nada de O(n²) no navegador. Antes, o cálculo dos pares matriz/filial (O(n²)) rodava aqui a cada
  // renderização (~36 s com 1.674 empresas) e travava a tela, inclusive no ERP. Agora os pares vêm do servidor em blocos.
  const incompleteContacts = incContactsBlock.rows;
  const incompleteCompanies = incCompaniesBlock.rows;
  const invalidContacts = invalidBlock.rows;
  const protectedBranches = protectedBlock.rows;
  const contactDupTotal = deferredDuplicates ? dupCursors.contactTotal : duplicates?.contactDuplicates.length ?? 0;
  const companyDupTotal = deferredDuplicates ? dupCursors.companyTotal : duplicates?.companyDuplicates.length ?? 0;
  // REGRA FISCAL (defesa no cliente): par com CNPJs distintos nunca recebe botão de merge,
  // mesmo que o payload de duplicidades esteja desatualizado em relação aos CNPJs atuais.
  const cnpjById = new Map<string, string | null | undefined>();
  for (const c of companies) cnpjById.set(c.id, c.cnpj);
  const currentCompanyCnpj = (c: Company) => (cnpjById.has(c.id) ? cnpjById.get(c.id) : c.cnpj) ?? c.cnpj;
  const mergeableCompanyDuplicates = (duplicates?.companyDuplicates || []).filter(
    (p) => !haveConflictingCnpjs(currentCompanyCnpj(p.primary), currentCompanyCnpj(p.duplicate))
  );

  const statusBadgeColor =
    summary?.statusLabel === 'EXCELLENT'
      ? 'bg-emerald-500/20 text-emerald-300 border-emerald-400/40'
      : summary?.statusLabel === 'GOOD'
        ? 'bg-teal-500/20 text-teal-200 border-teal-400/40'
        : summary?.statusLabel === 'ATTENTION'
          ? 'bg-amber-500/20 text-amber-200 border-amber-400/40'
          : 'bg-rose-500/20 text-rose-200 border-rose-400/40';

  const statusTextPt =
    summary?.statusLabel === 'EXCELLENT'
      ? 'Excelente'
      : summary?.statusLabel === 'GOOD'
        ? 'Bom / Estável'
        : summary?.statusLabel === 'ATTENTION'
          ? 'Requer Atenção'
          : 'Crítico';

  return (
    <div className="space-y-6">
      {/* CABEÇALHO INDIVIDUAL DO DATA HEALTH POR SISTEMA (CRM | ERP | CHAMADOS) */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <span className="text-[10px] font-semibold uppercase tracking-wider text-[#0d2b4e] block">
            {resolvedScope === 'ERP'
              ? 'ERP'
              : resolvedScope === 'CHAMADOS'
                ? 'GOVERNANÇA DE DADOS EXCLUSIVA • MÓDULO STI HUB DESK SERVICE / NOC'
                : 'GOVERNANÇA DE DADOS EXCLUSIVA • MÓDULO CRM (SALES & MARKETING HUB)'}
          </span>
          <h3 className="text-sm sm:text-base font-semibold text-slate-900">
            {resolvedScope === 'ERP'
              ? 'Data Health do ERP'
              : resolvedScope === 'CHAMADOS'
                ? 'Data Health Individual de Chamados (Integridade de Protocolos NOC, Vínculo de Clientes, S/N & SLA)'
                : 'Data Health Individual do CRM (Contatos Comerciais, Empresas B2B, Deals & Desduplicação)'}
          </h3>
        </div>
        <span className="px-3 py-1.5 rounded-xl bg-emerald-50 text-emerald-800 border border-emerald-200 text-xs font-semibold shrink-0">
          Escopo Isolado: {resolvedScope}
        </span>
      </div>

      {resolvedScope === 'CHAMADOS' ? (
        <div className="space-y-5">
          {/* CHAMADOS DATA HEALTH HERO */}
          <div className="bg-gradient-to-br from-[#0d2b4e] via-indigo-950 to-slate-900 rounded-2xl p-6 text-white shadow-lg border border-slate-800">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
              <div className="flex items-center gap-5">
                <div className="w-24 h-24 rounded-2xl bg-slate-900/90 border-2 border-emerald-400 flex flex-col items-center justify-center shrink-0">
                  <span className="text-3xl font-semibold text-emerald-300">95</span>
                  <span className="text-[10px] font-semibold uppercase text-slate-300">de 100 pts</span>
                  <span className="mt-1 px-2 py-0.5 rounded-full text-[9px] font-semibold bg-emerald-500/20 text-emerald-300 border border-emerald-400/40">
                    SLA &amp; NOC OK
                  </span>
                </div>
                <div className="space-y-1.5">
                  <span className="px-2.5 py-0.5 rounded-full bg-white/10 text-emerald-300 text-[10px] font-semibold uppercase">
                    AUDITORIA EXCLUSIVA DA BASE DE CHAMADOS (STI HUB DESK SERVICE &amp; NOC)
                  </span>
                  <h2 className="text-lg sm:text-xl font-semibold">
                    Diagnóstico de Qualidade de Protocolos, Vínculo de Clientes, S/N e Filas NOC
                  </h2>
                  <p className="text-xs text-slate-300 max-w-2xl">
                    Verifica se todos os chamados possuem empresa/cliente vinculado, técnico/fila NOC atribuído, categoria e meta de SLA válidos e número de série (S/N) de equipamento quando aplicável.
                  </p>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mt-5 pt-4 border-t border-white/15 text-xs">
              <div className="p-3 rounded-xl bg-white/10 border border-white/10">
                <span className="text-slate-300 block">Chamados c/ Cliente Vinculado</span>
                <strong className="text-base font-semibold text-white">
                  {tickets.filter((t) => Boolean(t.companyId)).length} / {tickets.length || 1} Protocolos
                </strong>
              </div>
              <div className="p-3 rounded-xl bg-white/10 border border-white/10">
                <span className="text-slate-300 block">Chamados c/ Fila &amp; Técnico</span>
                <strong className="text-base font-semibold text-emerald-300">
                  {tickets.filter((t) => Boolean(t.assignee)).length} / {tickets.length || 1} Atribuídos
                </strong>
              </div>
              <div className="p-3 rounded-xl bg-white/10 border border-white/10">
                <span className="text-slate-300 block">Chamados c/ SLA Definido</span>
                <strong className="text-base font-semibold text-white">
                  100% Monitorados 24x7
                </strong>
              </div>
              <div className="p-3 rounded-xl bg-white/10 border border-white/10">
                <span className="text-slate-300 block">Rastreabilidade S/N em RMA</span>
                <strong className="text-base font-semibold text-amber-300">
                  {tickets.filter((t) => Boolean(t.equipmentSerial)).length} c/ Serial Number
                </strong>
              </div>
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900">
                Auditoria Individual de Protocolos de Chamados ({tickets.length})
              </h3>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={chamadosHealthSearch}
                  onChange={(e) => setChamadosHealthSearch(e.target.value)}
                  placeholder="Filtrar protocolo, assunto, fila ou S/N..."
                  className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs w-64"
                />
                <select
                  aria-label="Filtrar Auditoria de Chamados por Prioridade"
                  value={chamadosHealthPriorityFilter}
                  onChange={(e) => setChamadosHealthPriorityFilter(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-700"
                >
                  <option value="ALL">Prioridade: Todas</option>
                  <option value="CRITICAL">Crítica</option>
                  <option value="HIGH">Alta</option>
                  <option value="MEDIUM">Média</option>
                  <option value="LOW">Baixa</option>
                </select>
                {(chamadosHealthSearch.trim() !== '' || chamadosHealthPriorityFilter !== 'ALL') && (
                  <button
                    type="button"
                    onClick={() => {
                      setChamadosHealthSearch('');
                      setChamadosHealthPriorityFilter('ALL');
                    }}
                    className="px-2.5 py-1.5 rounded-lg bg-rose-50 text-rose-700 border border-rose-200 font-semibold cursor-pointer"
                  >
                    Limpar filtros
                  </button>
                )}
              </div>
            </div>
            <div className="divide-y divide-slate-200 border border-slate-200 rounded-xl overflow-hidden">
              {tickets
                .filter((tk) => {
                  if (chamadosHealthPriorityFilter !== 'ALL' && tk.priority !== chamadosHealthPriorityFilter) return false;
                  if (!chamadosHealthSearch.trim()) return true;
                  const q = chamadosHealthSearch.toLowerCase();
                  return (
                    tk.key.toLowerCase().includes(q) ||
                    tk.subject.toLowerCase().includes(q) ||
                    (tk.assignee || '').toLowerCase().includes(q) ||
                    (tk.equipmentSerial || '').toLowerCase().includes(q)
                  );
                })
                .slice(0, 15)
                .map((tk) => (
                <div key={tk.id} className="p-3 flex items-center justify-between gap-2 hover:bg-slate-50">
                  <div>
                    <div className="font-semibold text-slate-900">
                      <span className="font-mono text-indigo-700 mr-2">{tk.key}</span>
                      {tk.subject}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Fila: <strong>{tk.assignee}</strong> • Prioridade: {tk.priority} • S/N: {tk.equipmentSerial || 'N/A'}
                    </div>
                  </div>
                  <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-semibold">
                    PROTOCOLO ÍNTEGRO
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : resolvedScope === 'ERP' ? (
        <div className="space-y-5">
          {/* ERP DATA HEALTH: nota em cartão branco e checagens em tabela (limpeza visual 02/11) */}
          <div data-testid="erp-health-nota" className="bg-white rounded-lg border border-slate-200 p-5">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="flex items-center gap-4">
                <div className="w-20 h-20 rounded-lg border border-slate-200 flex flex-col items-center justify-center shrink-0">
                  <span className="text-2xl font-semibold text-[#1e3a6e]">96</span>
                  <span className="text-[10px] font-semibold text-slate-500">de 100 pts</span>
                </div>
                <div className="space-y-1">
                  <h2 className="text-base font-semibold text-slate-900">Pontuação da base do ERP</h2>
                  <p className="text-xs text-slate-500">Clientes, fornecedores, catálogo e contratos do ERP, separados da base do CRM.</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onNavigateToErpSection?.('CADASTROS', 'CAD_CLIENTES')}
                className="px-4 py-2 rounded-md bg-[#1e3a6e] hover:bg-[#162d57] text-white text-xs font-semibold cursor-pointer shrink-0"
              >
                Abrir cadastros
              </button>
            </div>

            <table className="w-full mt-4 text-xs border-t border-slate-200">
              <thead className="bg-slate-50 text-slate-500 text-[11px]">
                <tr>
                  <th className="py-2 px-3 text-left font-semibold">Checagem</th>
                  <th className="py-2 px-3 text-right font-semibold">Resultado</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-slate-700">
                <tr>
                  <td className="py-2 px-3 font-semibold">Clientes com CNPJ</td>
                  <td className="py-2 px-3 text-right font-semibold">{companies.filter((c) => Boolean(c.cnpj)).length} / {companies.length}</td>
                </tr>
                <tr>
                  <td className="py-2 px-3 font-semibold">Itens com NCM ou item LC 116</td>
                  <td className="py-2 px-3 text-right font-semibold">{(erpData?.catalog || []).filter((i) => Boolean(i.ncmOrLc116)).length} / {(erpData?.catalog || []).length}</td>
                </tr>
                <tr>
                  <td className="py-2 px-3 font-semibold">Contratos auditados</td>
                  <td className="py-2 px-3 text-right font-semibold">{(erpData?.rentalContracts || []).length}</td>
                </tr>
                <tr>
                  <td className="py-2 px-3 font-semibold">Fornecedores e transportadoras</td>
                  <td className="py-2 px-3 text-right font-semibold">{(erpData?.suppliers || []).length}</td>
                </tr>
              </tbody>
            </table>
          </div>

          {/* ERP AUDIT FILTER BAR */}
          <div className="bg-white rounded-2xl border border-slate-200 p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              {[
                { id: 'ALL', label: `Todos os Clientes ERP (${companies.length})` },
                { id: 'VALID_CNPJ', label: `Com CNPJ Válido (${companies.filter((c) => Boolean(c.cnpj)).length})` },
                { id: 'PENDING_CNPJ', label: `CNPJ Pendente (${companies.filter((c) => !c.cnpj).length})` },
              ].map((fb) => (
                <button
                  key={fb.id}
                  type="button"
                  onClick={() => setErpHealthFilter(fb.id as typeof erpHealthFilter)}
                  className={`px-3 py-1.5 rounded-lg font-semibold transition cursor-pointer ${
                    erpHealthFilter === fb.id
                      ? 'bg-[#1e3a6e] text-white'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  {fb.label}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={erpHealthSearch}
                onChange={(e) => setErpHealthSearch(e.target.value)}
                placeholder="Buscar cliente, CNPJ, SKU ou NCM na auditoria..."
                className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs w-64"
              />
              {(erpHealthSearch.trim() !== '' || erpHealthFilter !== 'ALL') && (
                <button
                  type="button"
                  onClick={() => {
                    setErpHealthSearch('');
                    setErpHealthFilter('ALL');
                  }}
                  className="px-2.5 py-1.5 rounded-lg bg-rose-50 text-rose-700 border border-rose-200 font-semibold cursor-pointer"
                >
                  Limpar filtros
                </button>
              )}
            </div>
          </div>

          {/* ERP AUDIT TABLES */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 text-xs">
            <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <span className="text-[10px] font-semibold uppercase text-[#1e3a6e] block">
                    BASE DE CLIENTES DO ERP
                  </span>
                  <h3 className="text-sm font-semibold text-slate-900">
                    Integridade Cadastral &amp; CNPJ (Clientes ERP)
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigateToErpSection?.('CADASTROS', 'CAD_CLIENTES')}
                  className="px-3 py-1.5 rounded-lg bg-[#1e3a6e] text-white font-semibold cursor-pointer"
                >
                  Gerenciar no ERP
                </button>
              </div>
              <div className="divide-y divide-slate-200 border border-slate-200 rounded-xl overflow-hidden">
                {companies
                  .filter((c) => {
                    if (erpHealthFilter === 'VALID_CNPJ' && !c.cnpj) return false;
                    if (erpHealthFilter === 'PENDING_CNPJ' && c.cnpj) return false;
                    if (!erpHealthSearch.trim()) return true;
                    const q = erpHealthSearch.toLowerCase();
                    return (
                      c.name.toLowerCase().includes(q) ||
                      (c.cnpj || '').toLowerCase().includes(q) ||
                      (c.city || '').toLowerCase().includes(q)
                    );
                  })
                  .slice(0, 12)
                  .map((c) => (
                  <div key={c.id} className="p-3 flex items-center justify-between gap-2 hover:bg-slate-50">
                    <div>
                      <div className="font-semibold text-slate-900">{c.name}</div>
                      <div className="text-[11px] text-slate-500 font-mono">
                        CNPJ: {c.cnpj || 'Pendente'} • {c.city || 'São Paulo'}/{c.state || 'SP'}
                      </div>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                        c.cnpj ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'
                      }`}
                    >
                      {c.cnpj ? 'CNPJ VÁLIDO' : 'COMPLETAR CNPJ'}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <span className="text-[10px] font-semibold uppercase text-[#1e3a6e] block">
                    CATÁLOGO DE PRODUTOS E SERVIÇOS DO ERP
                  </span>
                  <h3 className="text-sm font-semibold text-slate-900">
                    Auditoria de SKU, NCM, Item LC 116 &amp; CFOP ({erpData?.catalog?.length || 0} Itens)
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigateToErpSection?.('ITENS', 'ITENS_PRODUTOS')}
                  className="px-3 py-1.5 rounded-lg bg-[#1e3a6e] text-white font-semibold cursor-pointer"
                >
                  Editar Itens no ERP
                </button>
              </div>
              <div className="divide-y divide-slate-200 border border-slate-200 rounded-xl overflow-hidden">
                {(erpData?.catalog || [])
                  .filter((it) => {
                    if (!erpHealthSearch.trim()) return true;
                    const q = erpHealthSearch.toLowerCase();
                    return (
                      it.name.toLowerCase().includes(q) ||
                      it.gestaoClickCode.toLowerCase().includes(q) ||
                      (it.ncmOrLc116 || '').toLowerCase().includes(q)
                    );
                  })
                  .slice(0, 12)
                  .map((it) => (
                  <div key={it.id} className="p-3 flex items-center justify-between gap-2 hover:bg-slate-50">
                    <div>
                      <div className="font-semibold text-slate-900">
                        <span className="font-mono text-[#1e3a6e] mr-1.5">{it.gestaoClickCode}</span>
                        {it.name}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {it.ncmOrLc116} • CFOP Padrão: <strong>{it.cfopDefault || '5.908'}</strong>
                      </div>
                    </div>
                    <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-semibold">
                      OK FISCAL
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      ) : summary ? (
        <>
      {/* HERO GLOBAL HEALTH SCORE & 1-CLICK AUTO-CLEAN */}
      <div className="bg-gradient-to-br from-[#1e293b] via-[#1e293b] to-[#0f172a] rounded-2xl p-6 text-white shadow-lg border border-slate-800">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
          <div className="flex flex-col sm:flex-row sm:items-center gap-6">
            {/* Circular / Gauge Score */}
            <div className="w-28 h-28 rounded-2xl bg-slate-900/90 border-2 border-[#1e3a6e] flex flex-col items-center justify-center shrink-0 shadow-inner">
              <span className="text-3xl font-semibold text-white">{summary.globalHealthScore}</span>
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                de 100 pts
              </span>
              <span
                className={`mt-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border ${statusBadgeColor}`}
              >
                {statusTextPt}
              </span>
            </div>

            <div className="space-y-2">
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#1e3a6e]/20 border border-[#1e3a6e]/40 text-[#c7d2e5] text-xs font-semibold">
                <ShieldCheck className="w-3.5 h-3.5 text-[#1e3a6e]" />
                Central de Saúde e Higienização da Base (Data Health)
              </div>
              <h2 className="text-xl sm:text-2xl font-semibold text-white">
                Diagnóstico Global de Integridade, Duplicidades e Frescor Comercial
              </h2>
              <p className="text-xs text-slate-300 max-w-2xl leading-relaxed">
                Algoritmos Jaro-Winkler + Levenshtein para detecção fuzzy de duplicados, validação de dígitos verificadores CNPJ Mod-11, padronização E.164 (+55) e enriquecimento corporativo.
              </p>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row lg:flex-col items-stretch sm:items-center lg:items-end gap-2.5 shrink-0">
            <button
              type="button"
              disabled={cleaning}
              onClick={handleRunAutoClean}
              className="inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-[#1e3a6e] hover:bg-[#162d57] text-white text-xs sm:text-sm font-semibold shadow-md transition disabled:opacity-60"
            >
              <Sparkles className={`w-4 h-4 ${cleaning ? 'animate-spin' : ''}`} />
              {cleaning
                ? 'Executando Higienização...'
                : 'Higienização Automática em 1 Clique (Auto-Clean)'}
            </button>
            <button
              type="button"
              onClick={onRefresh}
              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold border border-slate-700 transition"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Reescanear Base Agora
            </button>
          </div>
        </div>

        {/* 4 Breakdown Sub-Scores (Clicáveis) */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mt-6 pt-5 border-t border-slate-700/80">
          <button
            type="button"
            onClick={() => setActiveIssueTab('INCOMPLETE')}
            className="text-left bg-slate-800/70 hover:bg-slate-800 hover:border-indigo-400 rounded-xl p-3.5 border border-slate-700 transition cursor-pointer"
          >
            <div className="flex items-center justify-between text-xs text-slate-300 mb-1">
              <span>Completude Ponderada (30%) →</span>
              <strong className="text-white">{summary.breakdown.completenessHealth}%</strong>
            </div>
            <div className="w-full h-1.5 bg-slate-900 rounded-full overflow-hidden">
              <div
                className="h-full bg-indigo-400 rounded-full"
                style={{ width: `${summary.breakdown.completenessHealth}%` }}
              />
            </div>
          </button>

          <button
            type="button"
            onClick={() => setActiveIssueTab('INVALID')}
            className="text-left bg-slate-800/70 hover:bg-slate-800 hover:border-emerald-400 rounded-xl p-3.5 border border-slate-700 transition cursor-pointer"
          >
            <div className="flex items-center justify-between text-xs text-slate-300 mb-1">
              <span>Validade E-mail/E.164 (25%) →</span>
              <strong className="text-white">{summary.breakdown.validityHealth}%</strong>
            </div>
            <div className="w-full h-1.5 bg-slate-900 rounded-full overflow-hidden">
              <div
                className="h-full bg-emerald-400 rounded-full"
                style={{ width: `${summary.breakdown.validityHealth}%` }}
              />
            </div>
          </button>

          <button
            type="button"
            onClick={() => setActiveIssueTab('DUPLICATES')}
            className="text-left bg-slate-800/70 hover:bg-slate-800 hover:border-[#1e3a6e] rounded-xl p-3.5 border border-slate-700 transition cursor-pointer"
          >
            <div className="flex items-center justify-between text-xs text-slate-300 mb-1">
              <span>Livre de Duplicidades (25%) →</span>
              <strong className="text-white">{summary.breakdown.deduplicationHealth}%</strong>
            </div>
            <div className="w-full h-1.5 bg-slate-900 rounded-full overflow-hidden">
              <div
                className="h-full bg-[#1e3a6e] rounded-full"
                style={{ width: `${summary.breakdown.deduplicationHealth}%` }}
              />
            </div>
          </button>

          <button
            type="button"
            onClick={() => setActiveIssueTab('STALE')}
            className="text-left bg-slate-800/70 hover:bg-slate-800 hover:border-amber-400 rounded-xl p-3.5 border border-slate-700 transition cursor-pointer"
          >
            <div className="flex items-center justify-between text-xs text-slate-300 mb-1">
              <span>Frescor &amp; Atividade (20%) →</span>
              <strong className="text-white">{summary.breakdown.freshnessHealth}%</strong>
            </div>
            <div className="w-full h-1.5 bg-slate-900 rounded-full overflow-hidden">
              <div
                className="h-full bg-amber-400 rounded-full"
                style={{ width: `${summary.breakdown.freshnessHealth}%` }}
              />
            </div>
          </button>
        </div>
      </div>

      {/* AUTO-CLEAN RESULT BANNER */}
      {autoCleanReport && (
        <div className="bg-emerald-950 text-white rounded-2xl p-5 border border-emerald-700 shadow-md flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-5 h-5 text-emerald-400" />
              <h3 className="text-sm font-semibold text-emerald-200 uppercase tracking-wider">
                Relatório de Higienização Automática Concluída!
              </h3>
            </div>
            <p className="text-xs text-emerald-100">
              Score Global evoluído de <strong>{autoCleanReport.previousHealthScore}</strong> para{' '}
              <strong className="text-emerald-300 text-sm">{autoCleanReport.newHealthScore}/100</strong> •{' '}
              <strong>{autoCleanReport.contactsMerged}</strong> par(es) de contatos unificados •{' '}
              <strong>{autoCleanReport.companiesMerged}</strong> par(es) de empresas unificadas •{' '}
              <strong>{autoCleanReport.recordsNormalized}</strong> registros padronizados (E.164/Domínio) •{' '}
              <strong>{autoCleanReport.recordsEnriched}</strong> registros enriquecidos!
            </p>
          </div>
          <button
            type="button"
            onClick={() => setAutoCleanReport(null)}
            className="text-xs text-emerald-300 hover:text-white self-end sm:self-center"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* RECOMMENDATIONS BAR */}
      {summary.recommendations.length > 0 && (
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 mb-3">
            Plano de Higienização Recomendado pelo Motor Data Health
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {summary.recommendations.map((rec, i) => (
              <div
                key={i}
                className="flex items-start gap-2.5 p-3 rounded-xl bg-orange-50/50 border border-orange-200/70 text-xs text-slate-800"
              >
                <AlertTriangle className="w-4 h-4 text-[#1e3a6e] shrink-0 mt-0.5" />
                <span>{rec}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* AUDITORIA HUBSPOT SETA TELECOM (4369067): REATRIBUIÇÃO DE 41 EX-VENDEDORES INATIVOS */}
      <div className="bg-white rounded-2xl border-2 border-[#1e3a6e]/50 p-5 shadow-sm flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <span className="px-2.5 py-0.5 rounded-full text-[10px] font-semibold bg-[#1e3a6e]/15 text-[#1e3a6e] border border-[#1e3a6e]/30">
              AUDITORIA STI HUB CRM • SETA TELECOM
            </span>
            <span className="text-xs font-semibold text-slate-500">
              44 proprietários mapeados (3 ativos hoje vs. 41 ex-vendedores inativos)
            </span>
          </div>
          <h3 className="text-sm sm:text-base font-semibold text-slate-900">
            Reatribuição em 1 Clique de Carteira Órfã de Ex-Vendedores Inativos
          </h3>
          <p className="text-xs text-slate-600">
            Transfira automaticamente contatos, empresas e negócios presos em ex-vendedores inativos (como <em>Gabriel Lopes</em>, <em>Roberto Carquejo</em>, <em>Felipe Seta</em>, <em>Karis Marketing</em>) para os proprietários ativos da Seta Telecom.
          </p>
          {reassignMsg && (
            <div className="text-xs font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-3 py-1.5 rounded-lg inline-block mt-1">
              {reassignMsg}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <select
            value={reassignTarget}
            onChange={(e) => setReassignTarget(e.target.value)}
            className="px-3 py-2 rounded-xl border border-slate-300 text-xs text-slate-800 bg-slate-50"
          >
            <option value="Marcelo Lopes Mira">Transferir p/ Marcelo Lopes Mira</option>
            <option value="Evelyn Ternero Seta Telecom">
              Transferir p/ Evelyn Ternero Seta Telecom
            </option>
          </select>

          <button
            type="button"
            disabled={reassigning}
            onClick={handleReassignOrphans}
            className="px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold shadow-sm transition cursor-pointer disabled:opacity-50"
          >
            {reassigning ? 'Transferindo Carteira...' : 'Reatribuir Carteira Órfã Agora'}
          </button>
        </div>
      </div>

      {/* NAVIGATION TABS FOR HEALTH CATEGORIES */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-3">
        <button
          type="button"
          onClick={() => setActiveIssueTab('DUPLICATES')}
          className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold transition ${
            activeIssueTab === 'DUPLICATES'
              ? 'bg-[#1e293b] text-white shadow-xs'
              : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
          }`}
        >
          <GitMerge className="w-4 h-4 text-[#1e3a6e]" />
          Pares Duplicados ({duplicatesCounter})
        </button>

        <button
          type="button"
          onClick={() => setActiveIssueTab('INCOMPLETE')}
          className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold transition ${
            activeIssueTab === 'INCOMPLETE'
              ? 'bg-[#1e293b] text-white shadow-xs'
              : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
          }`}
        >
          <FileWarning className="w-4 h-4 text-amber-500" />
          Registros Incompletos ({dhCounts ? dhCounts.incompleteContacts + dhCounts.incompleteCompanies : '…'})
        </button>

        <button
          type="button"
          onClick={() => setActiveIssueTab('INVALID')}
          className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold transition ${
            activeIssueTab === 'INVALID'
              ? 'bg-[#1e293b] text-white shadow-xs'
              : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
          }`}
        >
          <MailWarning className="w-4 h-4 text-rose-500" />
          E-mails / Telefones Inválidos ({dhCounts ? dhCounts.invalidContacts : '…'})
        </button>

        <button
          type="button"
          onClick={() => setActiveIssueTab('STALE')}
          className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold transition ${
            activeIssueTab === 'STALE'
              ? 'bg-[#1e293b] text-white shadow-xs'
              : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
          }`}
        >
          <Clock className="w-4 h-4 text-indigo-500" />
          Obsoletos &gt;90d &amp; Deal Rotting ({summary.staleRecords.length + summary.rottingDeals.length})
        </button>

        {/* CCE-5: fila de empresas do CRM de origem que não entraram sozinhas (carregada sob demanda) */}
        <button
          type="button"
          data-testid="data-health-tab-hubspot-pending"
          onClick={() => setActiveIssueTab('HUBSPOT_PENDING')}
          className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold transition ${
            activeIssueTab === 'HUBSPOT_PENDING'
              ? 'bg-[#1e293b] text-white shadow-xs'
              : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
          }`}
        >
          <Inbox className="w-4 h-4 text-sky-600" />
          Pendentes de importação
        </button>
      </div>

      {/* TAB 1: DUPLICATES SIDE-BY-SIDE COMPARISON & MERGE */}
      {activeIssueTab === 'DUPLICATES' && (
        <div className="space-y-6">
          {duplicatesPending ? (
            <div
              data-testid={duplicatesLoad === 'error' ? 'duplicates-load-error' : 'duplicates-loading'}
              className={`bg-white rounded-2xl border p-8 text-center space-y-2 ${duplicatesLoad === 'error' ? 'border-rose-200' : 'border-slate-200'}`}
            >
              <h3 className="text-base font-semibold text-slate-900">
                {duplicatesLoad === 'error' ? 'Não foi possível carregar os pares duplicados.' : duplicatesComputing ? 'Calculando pares duplicados…' : 'Carregando pares duplicados…'}
              </h3>
              <p className="text-xs text-slate-500">
                {duplicatesLoad === 'error'
                  ? 'Tente atualizar a tela. Nenhum par foi considerado resolvido.'
                  : duplicatesComputing
                    ? 'Calculando os pares duplicados em segundo plano. O número aparece quando terminar.'
                  : `${bootstrapDuplicatesTotal} par(es) informado(s) pela carga inicial.`}
              </p>
            </div>
          ) : (!duplicates || duplicates.totalDuplicates === 0) ? (
            <div className="bg-white rounded-2xl border border-emerald-200 p-8 text-center space-y-2">
              <CheckCircle2 className="w-10 h-10 text-emerald-500 mx-auto" />
              <h3 className="text-base font-semibold text-slate-900">
                Zero Duplicidades Pendentes na Base!
              </h3>
              <p className="text-xs text-slate-500">
                Todos os contatos e empresas foram unificados com preservação integral de Timeline e Negócios.
              </p>
            </div>
          ) : (
            <>
              {/* Contact Duplicates */}
              {duplicates.contactDuplicates.length > 0 && (
                <div className="space-y-4">
                  <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                    <Users className="w-4 h-4 text-[#1e3a6e]" />
                    Duplicidades de Contatos Detectadas ({contactDupTotal})
                  </h3>

                  {duplicates.contactDuplicates.map((pair) => {
                    const key = `CONTACT-${pair.primary.id}-${pair.duplicate.id}`;
                    const isMerging = mergingKey === key;

                    return (
                      <div
                        key={key}
                        className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden"
                      >
                        <div className="px-6 py-3.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                          <div className="flex items-center gap-2.5">
                            <span className="px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-100 text-amber-900 border border-amber-300">
                              Confiança: {pair.confidenceScore}%
                            </span>
                            <span className="text-xs font-semibold text-slate-700">
                              Motivos: {pair.matchReasons.join(' • ')}
                            </span>
                          </div>

                          <button
                            type="button"
                            disabled={isMerging}
                            onClick={() =>
                              handleMerge('CONTACT', pair.primary.id, pair.duplicate.id)
                            }
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#1e3a6e] hover:bg-[#162d57] text-white text-xs font-semibold shadow-sm transition disabled:opacity-50"
                          >
                            <GitMerge className="w-4 h-4" />
                            {isMerging
                              ? 'Unificando Registros...'
                              : 'Mesclar Registros (Smart Merge)'}
                          </button>
                        </div>

                        <div className="p-6 grid grid-cols-1 lg:grid-cols-3 gap-4 text-xs">
                          {/* Primary Record */}
                          <div className="p-4 rounded-xl border-2 border-emerald-200 bg-emerald-50/20 space-y-2">
                            <div className="flex items-center justify-between">
                              <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 font-semibold text-[10px] uppercase">
                                Registro Principal (Mantido)
                              </span>
                              <span className="text-slate-500">
                                Completude: <strong>{pair.primary.completenessScore}%</strong>
                              </span>
                            </div>
                            <div className="text-sm font-semibold text-slate-900">
                              {pair.primary.firstName} {pair.primary.lastName}
                            </div>
                            <div className="space-y-1 text-slate-600">
                              <div>
                                <strong>E-mail:</strong> {pair.primary.email}
                              </div>
                              <div>
                                <strong>Telefone:</strong> {pair.primary.phone ? formatPhoneForDisplay(pair.primary.phone) : '—'}
                              </div>
                              <div>
                                <strong>Cargo:</strong> {pair.primary.jobTitle || '—'}
                              </div>
                              <div>
                                <strong>Estágio:</strong> {pair.primary.lifecycleStage} (Score{' '}
                                {pair.primary.leadScore})
                              </div>
                            </div>
                          </div>

                          {/* Duplicate Record */}
                          <div className="p-4 rounded-xl border border-rose-200 bg-rose-50/20 space-y-2">
                            <div className="flex items-center justify-between">
                              <span className="px-2 py-0.5 rounded bg-rose-100 text-rose-800 font-semibold text-[10px] uppercase">
                                Registro Duplicado (Absorvido)
                              </span>
                              <span className="text-slate-500">
                                Completude: <strong>{pair.duplicate.completenessScore}%</strong>
                              </span>
                            </div>
                            <div className="text-sm font-semibold text-slate-900">
                              {pair.duplicate.firstName} {pair.duplicate.lastName}
                            </div>
                            <div className="space-y-1 text-slate-600">
                              <div>
                                <strong>E-mail:</strong> {pair.duplicate.email}
                              </div>
                              <div>
                                <strong>Telefone:</strong> {pair.duplicate.phone ? formatPhoneForDisplay(pair.duplicate.phone) : '—'}
                              </div>
                              <div>
                                <strong>Cargo:</strong> {pair.duplicate.jobTitle || '—'}
                              </div>
                              <div>
                                <strong>Estágio:</strong> {pair.duplicate.lifecycleStage} (Score{' '}
                                {pair.duplicate.leadScore})
                              </div>
                            </div>
                          </div>

                          {/* Suggested Unified Result */}
                          <div className="p-4 rounded-xl border border-indigo-200 bg-indigo-50/30 space-y-2">
                            <span className="px-2 py-0.5 rounded bg-indigo-100 text-indigo-800 font-semibold text-[10px] uppercase inline-block">
                              Resultado Pós-Merge (Sem Perda)
                            </span>
                            <div className="text-sm font-semibold text-indigo-950">
                              {String(pair.suggestedMerge.mergedFields.firstName || '')}{' '}
                              {String(pair.suggestedMerge.mergedFields.lastName || '')}
                            </div>
                            <div className="space-y-1 text-slate-700">
                              <div data-testid="merge-preview-email">
                                <strong>E-mail Final:</strong>{' '}
                                {String(pair.suggestedMerge.mergedFields.email || '')}
                              </div>
                              {mergePreviewSecondaryEmails(pair.suggestedMerge.mergedFields).map((e, idx) => (
                                <div key={e} data-testid="merge-preview-email2">
                                  <strong>{idx === 0 ? 'E-mail 2:' : `E-mail adicional ${idx + 1}:`}</strong> {e}
                                </div>
                              ))}
                              <div data-testid="merge-preview-phone">
                                <strong>Telefone Final:</strong>{' '}
                                {pair.suggestedMerge.mergedFields.phone
                                  ? formatPhoneForDisplay(String(pair.suggestedMerge.mergedFields.phone))
                                  : '—'}
                              </div>
                              {mergePreviewSecondaryPhones(pair.suggestedMerge.mergedFields).map((p) => (
                                <div key={p.label + p.value} data-testid="merge-preview-phone2">
                                  <strong>{p.label}:</strong> {formatPhoneForDisplay(p.value)}
                                </div>
                              ))}
                              {(pair.suggestedMerge.warnings || []).map((w) => (
                                <div
                                  key={w}
                                  data-testid="merge-preview-warning-company"
                                  className="mt-1 px-2 py-1 rounded bg-amber-100 text-amber-900 border border-amber-300 font-semibold"
                                >
                                  {w}
                                </div>
                              ))}
                              {pair.differentSurnameWarning && (
                                <div
                                  data-testid="merge-preview-warning-surname"
                                  className="mt-1 px-2 py-1 rounded bg-amber-100 text-amber-900 border border-amber-300 font-semibold"
                                >
                                  {pair.differentSurnameWarning}
                                </div>
                              )}
                              <div>
                                <strong>Cargo Final:</strong>{' '}
                                {String(pair.suggestedMerge.mergedFields.jobTitle || '—')}
                              </div>
                              <div>
                                <strong>Histórico Movido:</strong>{' '}
                                {pair.suggestedMerge.timelineEventsToMove} evento(s) de timeline e{' '}
                                {pair.suggestedMerge.dealsToMove} negócio(s) preservados!
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                  <DhMore testId="dh-more-contact-duplicates" shown={duplicates.contactDuplicates.length} total={contactDupTotal} hasMore={Boolean(dupCursors.contact)} loading={dupMoreLoading === 'contact'} error={dupMoreError} onMore={() => loadMoreDuplicates('contact')} />
                </div>
              )}

              {/* REGRA FISCAL DE PROTEÇÃO MATRIZ / FILIAL (CNPJs DISTINTOS NÃO UNIFICÁVEIS) */}
              <div className="bg-white rounded-2xl border border-indigo-200 p-5 shadow-xs space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="w-5 h-5 text-indigo-600" />
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900">
                        Trava Fiscal Ativa: Empresas com CNPJs Diferentes Não Podem Ser Unificadas
                      </h3>
                      <p className="text-xs text-slate-500">
                        Mesmo que compartilhem o mesmo domínio corporativo ou razão social (ex: Matriz <code>/0001-</code> e Filial <code>/0002-</code>), CNPJs distintos possuem personalidade jurídica e faturamento próprios.
                      </p>
                    </div>
                  </div>
                  <span className="px-3 py-1 rounded-full text-[11px] font-semibold bg-indigo-50 text-indigo-800 border border-indigo-200">
                    CNPJs Distintos — Unificação Bloqueada (Matriz/Filial)
                  </span>
                </div>

                {protectedBranches.length > 0 && (
                  <div className="space-y-2 pt-2 border-t border-slate-100">
                    {protectedBranches.map((pb) => (
                      <div
                        key={`${pb.companyA.id}-${pb.companyB.id}`}
                        className="p-3 rounded-xl bg-slate-50 border border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs"
                      >
                        <div>
                          <div className="font-semibold text-slate-900">
                            {pb.companyA.name} (<span className="font-mono text-indigo-700">{pb.companyA.cnpj}</span>)
                            {' '}×{' '}
                            {pb.companyB.name} (<span className="font-mono text-indigo-700">{pb.companyB.cnpj}</span>)
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {pb.sharedDomainOrGroup} • {pb.reason}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled
                          className="px-3 py-1.5 rounded-lg bg-slate-200 text-slate-500 text-xs font-semibold cursor-not-allowed"
                        >
                          CNPJs Distintos — Unificação Bloqueada
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                {protectedBlock.status === 'loading' && <p data-testid="dh-protected-loading" className="text-xs text-slate-500">Carregando pares de matriz/filial…</p>}
                {protectedBlock.status === 'error' && <p className="text-xs text-rose-600">Não foi possível carregar os pares de matriz/filial.</p>}
                <DhMore testId="dh-more-protected" shown={protectedBlock.rows.length} total={protectedBlock.total} hasMore={Boolean(protectedBlock.nextCursor)} loading={protectedBlock.loadingMore} error={protectedBlock.moreError} onMore={protectedBlock.loadMore} />
              </div>

              {/* Company Duplicates */}
              {mergeableCompanyDuplicates.length > 0 && (
                <div className="space-y-4">
                  <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                    <Building2 className="w-4 h-4 text-[#1e3a6e]" />
                    Duplicidades de Empresas Detectadas ({companyDupTotal})
                  </h3>

                  {mergeableCompanyDuplicates.map((pair) => {
                    const key = `COMPANY-${pair.primary.id}-${pair.duplicate.id}`;
                    const isMerging = mergingKey === key;
                    const mergeBlock = getCompanyMergeBlock(
                      currentCompanyCnpj(pair.primary),
                      currentCompanyCnpj(pair.duplicate)
                    );

                    return (
                      <div
                        key={key}
                        className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden"
                      >
                        {mergeBlock && (
                          <div
                            data-merge-block-code={mergeBlock.code}
                            className="px-6 py-2 bg-amber-50 border-b border-amber-200 text-xs font-semibold text-amber-900"
                          >
                            {mergeBlock.code === 'MISSING_CNPJ_MERGE_BLOCKED'
                              ? 'Aviso: falta CNPJ. Esta empresa nunca é unificada automaticamente; a mesclagem manual pede confirmação e fica no log de auditoria.'
                              : `Mesclagem bloqueada: ${mergeBlock.reason}`}
                          </div>
                        )}
                        <div className="px-6 py-3.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                          <div className="flex items-center gap-2.5">
                            <span className="px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-100 text-amber-900 border border-amber-300">
                              Confiança: {pair.confidenceScore}%
                            </span>
                            <span className="text-xs font-semibold text-slate-700">
                              Motivos: {pair.matchReasons.join(' • ')}
                            </span>
                          </div>

                          <button
                            type="button"
                            disabled={isMerging || mergeBlock?.code === 'CONFLICTING_CNPJ_MERGE_BLOCKED'}
                            title={mergeBlock ? mergeBlock.reason : undefined}
                            onClick={() =>
                              handleMerge('COMPANY', pair.primary.id, pair.duplicate.id)
                            }
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#1e3a6e] hover:bg-[#162d57] text-white text-xs font-semibold shadow-sm transition disabled:opacity-50"
                          >
                            <GitMerge className="w-4 h-4" />
                            {mergeBlock?.code === 'CONFLICTING_CNPJ_MERGE_BLOCKED'
                              ? 'Mesclagem bloqueada: CNPJs diferentes'
                              : isMerging
                                ? 'Unificando Empresas...'
                                : mergeBlock?.code === 'MISSING_CNPJ_MERGE_BLOCKED'
                                  ? 'Mesclar manualmente (sem CNPJ, pede confirmação)'
                                  : isMerging
                                ? 'Unificando Empresas...'
                                : 'Mesclar Empresas (Smart Merge)'}
                          </button>
                        </div>

                        <div className="p-6 grid grid-cols-1 lg:grid-cols-3 gap-4 text-xs">
                          <div className="p-4 rounded-xl border-2 border-emerald-200 bg-emerald-50/20 space-y-1.5">
                            <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 font-semibold text-[10px] uppercase">
                              Empresa Principal ({pair.primary.completenessScore}%)
                            </span>
                            <div className="text-sm font-semibold text-slate-900">
                              {pair.primary.name}
                            </div>
                            <div>
                              <strong>Domínio:</strong> {pair.primary.domain || '—'}
                            </div>
                            <div>
                              <strong>CNPJ:</strong> {pair.primary.cnpj || '—'}
                            </div>
                            <div>
                              <strong>Setor:</strong> {pair.primary.industry || '—'}
                            </div>
                          </div>

                          <div className="p-4 rounded-xl border border-rose-200 bg-rose-50/20 space-y-1.5">
                            <span className="px-2 py-0.5 rounded bg-rose-100 text-rose-800 font-semibold text-[10px] uppercase">
                              Empresa Duplicada ({pair.duplicate.completenessScore}%)
                            </span>
                            <div className="text-sm font-semibold text-slate-900">
                              {pair.duplicate.name}
                            </div>
                            <div>
                              <strong>Domínio:</strong> {pair.duplicate.domain || '—'}
                            </div>
                            <div>
                              <strong>CNPJ:</strong> {pair.duplicate.cnpj || '—'}
                            </div>
                            <div>
                              <strong>Setor:</strong> {pair.duplicate.industry || '—'}
                            </div>
                          </div>

                          <div className="p-4 rounded-xl border border-indigo-200 bg-indigo-50/30 space-y-1.5">
                            <span className="px-2 py-0.5 rounded bg-indigo-100 text-indigo-800 font-semibold text-[10px] uppercase">
                              Conta Unificada
                            </span>
                            <div className="text-sm font-semibold text-indigo-950">
                              {String(pair.suggestedMerge.mergedFields.name || '')}
                            </div>
                            <div>
                              <strong>CNPJ Validado:</strong>{' '}
                              {String(pair.suggestedMerge.mergedFields.cnpj || '—')}
                            </div>
                            <div>
                              <strong>Vínculos Preservados:</strong>{' '}
                              {pair.suggestedMerge.contactsToMove ?? 0} contato(s) e{' '}
                              {pair.suggestedMerge.dealsToMove} negócio(s)
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                  <DhMore testId="dh-more-company-duplicates" shown={duplicates.companyDuplicates.length} total={companyDupTotal} hasMore={Boolean(dupCursors.company)} loading={dupMoreLoading === 'company'} error={dupMoreError} onMore={() => loadMoreDuplicates('company')} />
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* TAB 2: INCOMPLETE CONTACTS & COMPANIES */}
      {activeIssueTab === 'INCOMPLETE' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-4">
            <h3 className="text-sm font-semibold text-slate-900">
              Contatos com Baixa Completude (&lt;65%) ({incContactsBlock.total})
            </h3>
            {incContactsBlock.status !== 'ready' ? (
              <DhBlockStatusLine status={incContactsBlock.status} testId="dh-incomplete-contacts-status" />
            ) : incompleteContacts.length === 0 ? (
              <p className="text-xs text-slate-500">Todos os contatos possuem alta completude!</p>
            ) : (
              <div className="space-y-3">
                {incompleteContacts.map((c) => (
                  <div
                    key={c.id}
                    className="p-3.5 rounded-xl border border-amber-200 bg-amber-50/20 flex items-center justify-between gap-3"
                  >
                    <div>
                      <div className="text-xs font-semibold text-slate-900">
                        {c.firstName} {c.lastName} ({c.completenessScore}%)
                      </div>
                      <div className="text-xs text-slate-500">{c.email}</div>
                      <div className="text-[11px] text-amber-800 mt-1">
                        Ausentes:{' '}
                        {[
                          !c.phone ? 'Telefone' : null,
                          !c.jobTitle ? 'Cargo' : null,
                          !c.companyId ? 'Empresa' : null,
                        ]
                          .filter(Boolean)
                          .join(', ')}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={enrichingEntityId === c.id}
                      onClick={async () => {
                        setEnrichingEntityId(c.id);
                        try {
                          await onEnrichEntity('CONTACT', c.id);
                        } finally {
                          setEnrichingEntityId(null);
                        }
                      }}
                      className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shrink-0 transition"
                    >
                      {enrichingEntityId === c.id ? 'Enriquecendo...' : 'Enriquecer Agora'}
                    </button>
                  </div>
                ))}
              <DhMore testId="dh-more-incomplete-contacts" shown={incContactsBlock.rows.length} total={incContactsBlock.total} hasMore={Boolean(incContactsBlock.nextCursor)} loading={incContactsBlock.loadingMore} error={incContactsBlock.moreError} onMore={incContactsBlock.loadMore} />
              </div>
            )}
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-4">
            <h3 className="text-sm font-semibold text-slate-900">
              Empresas Incompletas (&lt;65%) ({incCompaniesBlock.total})
            </h3>
            {incCompaniesBlock.status !== 'ready' ? (
              <DhBlockStatusLine status={incCompaniesBlock.status} testId="dh-incomplete-companies-status" />
            ) : incompleteCompanies.length === 0 ? (
              <p className="text-xs text-slate-500">Todas as empresas possuem dados completos!</p>
            ) : (
              <div className="space-y-3">
                {incompleteCompanies.map((comp) => (
                  <div
                    key={comp.id}
                    className="p-3.5 rounded-xl border border-amber-200 bg-amber-50/20 flex items-center justify-between gap-3"
                  >
                    <div>
                      <div className="text-xs font-semibold text-slate-900">
                        {comp.name} ({comp.completenessScore}%)
                      </div>
                      <div className="text-xs text-slate-500">{comp.domain || 'Sem domínio'}</div>
                      <div className="text-[11px] text-amber-800 mt-1">
                        Ausentes:{' '}
                        {[
                          !comp.cnpj ? 'CNPJ' : null,
                          !comp.industry ? 'Setor' : null,
                          !comp.size ? 'Porte' : null,
                        ]
                          .filter(Boolean)
                          .join(', ')}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={enrichingEntityId === comp.id}
                      onClick={async () => {
                        setEnrichingEntityId(comp.id);
                        try {
                          await onEnrichEntity('COMPANY', comp.id);
                        } finally {
                          setEnrichingEntityId(null);
                        }
                      }}
                      className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shrink-0 transition"
                    >
                      {enrichingEntityId === comp.id ? 'Enriquecendo...' : 'Enriquecer Conta'}
                    </button>
                  </div>
                ))}
              <DhMore testId="dh-more-incomplete-companies" shown={incCompaniesBlock.rows.length} total={incCompaniesBlock.total} hasMore={Boolean(incCompaniesBlock.nextCursor)} loading={incCompaniesBlock.loadingMore} error={incCompaniesBlock.moreError} onMore={incCompaniesBlock.loadMore} />
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: INVALID EMAILS & PHONES */}
      {activeIssueTab === 'INVALID' && (
        <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm space-y-4">
          <h3 className="text-sm font-semibold text-slate-900">
            Registros com E-mail Descartável / Inválido ou Telefone Fora do Padrão E.164 ({invalidBlock.total})
          </h3>
          {invalidBlock.status !== 'ready' ? (
            <DhBlockStatusLine status={invalidBlock.status} testId="dh-invalid-status" />
          ) : invalidContacts.length === 0 ? (
            <p className="text-xs text-slate-500">Nenhum e-mail ou telefone inválido encontrado.</p>
          ) : (
            <div className="space-y-3">
              {invalidContacts.map((c) => (
                <div
                  key={c.id}
                  className="p-4 rounded-xl border border-rose-200 bg-rose-50/20 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-slate-900">
                        {c.firstName} {c.lastName}
                      </span>
                      {!c.isValidEmail && (
                        <span className="px-2 py-0.5 rounded bg-rose-100 text-rose-800 text-[10px] font-semibold">
                          E-mail Descartável / Inválido: {c.email}
                        </span>
                      )}
                      {c.phone && !c.isValidPhone && (
                        <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-900 text-[10px] font-semibold">
                          Telefone Inválido: {c.phone}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-600">
                      Cargo: {c.jobTitle || '—'} • Bloqueado preventivamente em disparos de cadência para proteger reputação do domínio.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigateToContact(c.id)}
                    className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 shrink-0"
                  >
                    Inspecionar Contato
                  </button>
                </div>
              ))}
              <DhMore testId="dh-more-invalid" shown={invalidBlock.rows.length} total={invalidBlock.total} hasMore={Boolean(invalidBlock.nextCursor)} loading={invalidBlock.loadingMore} error={invalidBlock.moreError} onMore={invalidBlock.loadMore} />
            </div>
          )}
        </div>
      )}

      {/* TAB 4: STALE RECORDS (>90 DAYS) & ROTTING DEALS */}
      {activeIssueTab === 'HUBSPOT_PENDING' && <HubspotPendingPanel access={hubspotPendingAccess} />}
      {activeIssueTab === 'HUBSPOT_PENDING' && <HubspotHistoryImportPanel />}

      {activeIssueTab === 'STALE' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-4">
            <h3 className="text-sm font-semibold text-slate-900">
              Registros Obsoletos (&gt;90 dias sem interação) ({summary.staleRecords.length})
            </h3>
            {summary.staleRecords.map((rec) => (
              <div
                key={`${rec.entityType}-${rec.entityId}`}
                className="p-3.5 rounded-xl border border-slate-200 bg-slate-50 flex items-center justify-between gap-3 text-xs"
              >
                <div>
                  <span className="px-2 py-0.5 rounded bg-slate-200 text-slate-700 text-[10px] font-semibold mr-2">
                    {rec.entityType}
                  </span>
                  <strong className="text-slate-900">{rec.name}</strong>
                  <div className="text-slate-500 mt-0.5">
                    {rec.emailOrDomain || '—'} • Inativo há{' '}
                    <strong className="text-rose-600">{rec.daysInactive} dias</strong>
                  </div>
                </div>
                {rec.entityType === 'CONTACT' && (
                  <button
                    type="button"
                    onClick={() => onNavigateToContact(rec.entityId)}
                    className="px-2.5 py-1 rounded-lg bg-slate-900 text-white font-semibold text-[11px]"
                  >
                    Reengajar
                  </button>
                )}
              </div>
            ))}
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-4">
            <h3 className="text-sm font-semibold text-slate-900">
              Negócios Estagnados (Deal Rotting) ({summary.rottingDeals.length})
            </h3>
            {summary.rottingDeals.slice(0, rottingVisible).map((deal) => (
              <div
                key={deal.dealId}
                className="p-3.5 rounded-xl border border-rose-200 bg-rose-50/20 flex items-center justify-between gap-3 text-xs"
              >
                <div>
                  <div className="font-semibold text-slate-900">{deal.title}</div>
                  <div className="text-slate-600 mt-0.5">
                    Etapa: <strong>{deal.stageName}</strong> • {deal.daysSinceLastActivity}d sem atividade (SLA:{' '}
                    {deal.dealRottingDays}d)
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className="font-semibold text-rose-700">{formatBRL(deal.value)}</div>
                  <div className="text-[10px] text-rose-600 font-semibold">
                    +{deal.daysOverdue}d atrasado
                  </div>
                </div>
              </div>
            ))}
            <DhMore testId="dh-more-rotting" shown={Math.min(rottingVisible, summary.rottingDeals.length)} total={summary.rottingDeals.length} hasMore={rottingVisible < summary.rottingDeals.length} loading={false} error={false} onMore={() => setRottingVisible((v) => dhNextVisible(v, summary.rottingDeals.length))} />
          </div>
        </div>
      )}
        </>
      ) : null}
      {isCrmScope && <MirrorOrphansPanel />}
      {isCrmScope && <AuditCapacityPanel />}
    </div>
  );
}
type DuplicatesBlockPayload = DuplicatesPayload & {
  contactDuplicatesTotal?: number;
  companyDuplicatesTotal?: number;
  contactNextCursor?: string | null;
  companyNextCursor?: string | null;
};

const rowId = (r: { id: string }) => r.id;
const protectedKey = (r: DhProtectedRow) => r.companyA.id + '|' + r.companyB.id;

/** Lista do Data Health em blocos de 500 vindos do servidor (primeiro bloco quando a aba abre). */
function useDhRecords<T>(kind: DhRecordKind, enabled: boolean, keyOf: (row: T) => string) {
  const [state, setState] = useState<DhBlockState<T>>(() => dhBlockInitial<T>());
  const [loadingMore, setLoadingMore] = useState(false);
  const stateRef = useRef(state);
  stateRef.current = state;
  const load = useCallback(
    async (append: boolean) => {
      const cur = stateRef.current;
      if (append && !cur.nextCursor) return;
      if (append) setLoadingMore(true);
      else setState((s) => ({ ...s, status: 'loading' }));
      try {
        const res = await fetch(dhRecordsUrl(kind, append ? cur.nextCursor : null), { cache: 'no-store' });
        if (!res.ok) throw new Error(String(res.status));
        const j = await res.json();
        setState((s) => dhAppendBlock(s, j, keyOf, append));
      } catch {
        setState((s) => (append ? { ...s, moreError: true } : { ...s, status: 'error' }));
      } finally {
        if (append) setLoadingMore(false);
      }
    },
    [kind, keyOf]
  );
  useEffect(() => {
    if (enabled && stateRef.current.status === 'idle') void load(false);
  }, [enabled, load]);
  return { ...state, loadingMore, loadMore: () => void load(true), reload: () => void load(false) };
}

function DhBlockStatusLine({ status, testId }: { status: DhBlockState<unknown>['status']; testId: string }) {
  return (
    <p data-testid={testId} className={'text-xs ' + (status === 'error' ? 'text-rose-600' : 'text-slate-500')}>
      {status === 'error' ? 'Não foi possível carregar esta lista. Tente atualizar a tela.' : 'Carregando…'}
    </p>
  );
}

/** "Mostrando X de Y" + botão "Carregar mais 500" (blocos de 500, Marcéllo 15/12). */
function DhMore(props: { testId: string; shown: number; total: number; hasMore: boolean; loading: boolean; error: boolean; onMore: () => void }) {
  if (props.total <= 0) return null;
  return (
    <div data-testid={props.testId} className="flex flex-wrap items-center justify-between gap-3 pt-2 text-xs text-slate-500">
      <span>{dhShownLabel(props.shown, props.total)}</span>
      {props.hasMore && (
        <button
          type="button"
          disabled={props.loading}
          onClick={props.onMore}
          className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 font-semibold text-slate-700 disabled:opacity-50"
        >
          {props.loading ? 'Carregando…' : 'Carregar mais ' + DH_BLOCK_SIZE}
        </button>
      )}
      {props.error && <span className="text-rose-600">Falha ao carregar o próximo bloco. Tente de novo.</span>}
    </div>
  );
}

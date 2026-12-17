'use client';

// CCE-5 (15/12/2026) — Painel "Pendentes de importação" (Data Health do STI HUB CRM).
// Empresas do CRM de origem sem CNPJ / CNPJ repetido / conflito / CNPJ inválido, com sugestão de
// empresa do STI HUB CRM/ERP e merge manual. Fila carregada SOB DEMANDA (fora do bootstrap).
// Contrato: docs/cce5-painel-pendentes-api.md. Regras puras: src/app/lib/hubspot-pending-ui.ts.

import HubspotPendingBatchModal from './HubspotPendingBatchModal';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ArrowLeft, ArrowRight, Building2, CheckCircle2, GitMerge, Link2, Loader2, Plus, RefreshCw, RotateCcw, Search, SkipForward, X, XCircle } from 'lucide-react';
import {
  addressLine,
  allowedDecisions,
  bandTone,
  buildAssignPayload,
  buildCreatePayload,
  buildDecisionPayload,
  buildMergePayload,
  buildPendingListUrl,
  canMergeOrCreate,
  checkCnpjForCreate,
  cnpjDigits,
  companySearchUrl,
  fillPreviewFields,
  viewerReadOnly,
  assignWarningText,
  HP_CANDIDATE_STILL_PENDING_TEXT,
  formatCnpj,
  HP_BAND_LABEL,
  HP_BANDS,
  HP_CANDIDATE_SOURCE_LABEL,
  HP_DEAL_REASON_LABEL,
  HP_DEALS_BASE,
  HP_DECISION_LABEL,
  HP_DEFAULT_FILTER,
  HP_KIND_LABEL,
  HP_KINDS,
  HP_PAGE_SIZES,
  HP_SIGNAL_LABEL,
  HP_SORT_LABEL,
  HP_STATUS_LABEL,
  HP_STATUSES,
  hpRequest,
  isPermissionError,
  needsMissingCnpjConfirmation,
  pageInfo,
  patchFilter,
  pendingDealUrl,
  pendingUrl,
  resolutionLine,
  searchHint,
  shouldReloadAfter,
  type HpAccessHint,
  type HpApiError,
  type HpBand,
  type HpCounts,
  type HpDealView,
  type HpDecision,
  type HpDetail,
  type HpKind,
  type HpListFilter,
  type HpListItem,
  type HpListResponse,
  type HpSort,
  type HpStatus,
  type HpSuggestion,
} from '../lib/hubspot-pending-ui';

type Fetcher = typeof fetch;
type Load = 'loading' | 'ready' | 'error';

const nf = new Intl.NumberFormat('pt-BR');
const brl = (n: number | null | undefined) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 2 }).format(Number(n ?? 0));
const dateBr = (s?: string | null) => {
  if (!s) return '—';
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? String(s) : d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
};

function BandBadge({ band, score }: { band?: HpBand | null; score?: number | null }) {
  if (!band) return <span className="text-[11px] text-slate-400">sem sugestão</span>;
  return (
    <span className={'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold ' + bandTone(band)}>
      {typeof score === 'number' ? score : ''} · {band === 'ALTA' ? 'Alta' : band === 'MEDIA' ? 'Média' : 'Baixa'}
    </span>
  );
}

function StatusBadge({ status }: { status: HpStatus }) {
  const tone =
    status === 'PENDENTE' ? 'bg-sky-50 text-sky-700 border-sky-200'
      : status === 'MESCLADO' || status === 'CRIADO' ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
      : status === 'REJEITADO' ? 'bg-rose-50 text-rose-700 border-rose-200'
      : 'bg-slate-100 text-slate-600 border-slate-200';
  return <span className={'inline-flex rounded-full border px-2 py-0.5 text-[11px] font-semibold ' + tone}>{HP_STATUS_LABEL[status] || status}</span>;
}

function ErrorBox({ error, testId = 'hp-error' }: { error: HpApiError | string | null; testId?: string }) {
  if (!error) return null;
  const msg = typeof error === 'string' ? error : error.message;
  const code = typeof error === 'string' ? '' : error.code;
  return (
    <div data-testid={testId} role="alert" className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
      <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
      <div>
        <p className="font-semibold">{msg}</p>
        {code && code !== 'NETWORK' && code !== 'INVALID_RESPONSE' ? <p className="mt-0.5 text-[10px] text-rose-500">Código: {code}</p> : null}
      </div>
    </div>
  );
}

function Field({ label, value }: { label: string; value?: React.ReactNode }) {
  const empty = value === null || value === undefined || value === '';
  return (
    <div className="min-w-0">
      <dt className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">{label}</dt>
      <dd className={'truncate text-xs ' + (empty ? 'text-slate-300' : 'text-slate-800')}>{empty ? '—' : value}</dd>
    </div>
  );
}

function Modal({ title, onClose, children, testId, width = 'max-w-lg' }: { title: string; onClose: () => void; children: React.ReactNode; testId: string; width?: string }) {
  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/40 p-4" role="dialog" aria-modal="true" aria-label={title}>
      <div data-testid={testId} className={'w-full ' + width + ' rounded-2xl bg-white shadow-xl'}>
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
          <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
          <button type="button" aria-label="Fechar" onClick={onClose} className="rounded p-1 text-slate-500 hover:bg-slate-100"><X className="h-4 w-4" /></button>
        </div>
        <div className="space-y-3 px-5 py-4">{children}</div>
      </div>
    </div>
  );
}

function ReasonInput({ value, onChange, required, testId }: { value: string; onChange: (v: string) => void; required: boolean; testId: string }) {
  return (
    <label className="block text-xs">
      <span className="font-semibold text-slate-700">Motivo {required ? <span className="text-rose-600">*</span> : <span className="font-normal text-slate-400">(opcional)</span>}</span>
      <textarea
        data-testid={testId}
        value={value}
        maxLength={1000}
        onChange={(e) => onChange(e.target.value)}
        rows={3}
        placeholder="Ex.: mesma empresa, confirmado pelo domínio dos contatos"
        className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs focus:border-[#1e3a6e] focus:outline-none"
      />
      <span className="text-[10px] text-slate-400">{value.trim().length}/1.000 · mínimo de 3 caracteres</span>
    </label>
  );
}

// ---------------------------------------------------------------------------
// Seletor de empresa com busca sob demanda (GET /api/companies?search=&limit=10)
// ---------------------------------------------------------------------------

type PickedCompany = { id: string; name: string; cnpj?: string | null; domain?: string | null; stillPending?: boolean };

export function CompanySearchPicker({ onPick, fetcher, testId = 'hp-company-picker', placeholder = 'Buscar empresa por nome, CNPJ ou domínio' }: { onPick: (c: PickedCompany) => void; fetcher: Fetcher; testId?: string; placeholder?: string }) {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<PickedCompany[]>([]);
  const [state, setState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [err, setErr] = useState<HpApiError | null>(null);
  useEffect(() => {
    const s = q.trim();
    if (s.length < 2) { setRows([]); setState('idle'); return; }
    const ctrl = new AbortController();
    const t = setTimeout(async () => {
      setState('loading');
      try {
        const r = await hpRequest<Array<Record<string, unknown>>>(companySearchUrl(s, 10), { signal: ctrl.signal }, fetcher);
        if (!r.ok) { setErr(r.error); setState('error'); return; }
        const list = Array.isArray(r.data) ? r.data : [];
        setRows(list.filter((c) => c && c.id).map((c) => ({ id: String(c.id), name: String(c.name || c.id), cnpj: (c.cnpj as string) || null, domain: (c.domain as string) || null })));
        setState('ready');
      } catch { /* abortado */ }
    }, 300);
    return () => { clearTimeout(t); ctrl.abort(); };
  }, [q, fetcher]);
  return (
    <div data-testid={testId} className="space-y-1">
      <div className="relative">
        <Search className="pointer-events-none absolute left-2 top-2 h-3.5 w-3.5 text-slate-400" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder} className="w-full rounded-lg border border-slate-300 py-1.5 pl-7 pr-2 text-xs" />
      </div>
      {state === 'loading' ? <p className="text-[11px] text-slate-500">Buscando…</p> : null}
      {state === 'error' ? <ErrorBox error={err} testId={testId + '-error'} /> : null}
      {state === 'ready' && rows.length === 0 ? <p className="text-[11px] text-slate-500">Nenhuma empresa encontrada.</p> : null}
      {rows.length > 0 ? (
        <ul className="max-h-44 overflow-auto rounded-lg border border-slate-200 bg-white text-xs">
          {rows.map((c) => (
            <li key={c.id}>
              <button type="button" onClick={() => { onPick(c); setQ(''); setRows([]); setState('idle'); }} className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left hover:bg-slate-50">
                <span className="truncate font-medium text-slate-800">{c.name}</span>
                <span className="shrink-0 text-[10px] text-slate-500">{c.cnpj ? formatCnpj(c.cnpj) : 'sem CNPJ'}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Modais de ação
// ---------------------------------------------------------------------------

type MergeTarget = { companyId: string; companyName: string; companyCnpj?: string | null; requiresMissingCnpj: boolean; score?: number; band?: HpBand };

function MergeModal({ pending, target, onClose, onDone, fetcher }: { pending: HpDetail; target: MergeTarget; onClose: () => void; onDone: (msg: string, err?: HpApiError) => void; fetcher: Fetcher }) {
  const [confirm, setConfirm] = useState(false);
  const [confirmMissing, setConfirmMissing] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<HpApiError | string | null>(null);
  const [needMissing, setNeedMissing] = useState(target.requiresMissingCnpj);
  const submit = async () => {
    const built = buildMergePayload({ targetCompanyId: target.companyId, confirm, confirmMissingCnpj: confirmMissing, reason, rowVersion: pending.rowVersion, requiresMissingCnpj: needMissing });
    if (!built.ok) { setError(built.message); return; }
    setBusy(true); setError(null);
    const r = await hpRequest<{ alreadyApplied?: boolean; details?: { contactsLinked?: string[]; filledFields?: string[] } }>(pendingUrl(pending.id, 'merge'), { method: 'POST', body: built.body }, fetcher);
    setBusy(false);
    if (!r.ok) {
      // O servidor pediu confirmMissingCnpj que a tela não previa: mostra a caixa e deixa confirmar.
      if (r.error.code === 'MISSING_CNPJ_CONFIRMATION_REQUIRED') setNeedMissing(true);
      setError(r.error);
      if (shouldReloadAfter(r.error) || isPermissionError(r.error)) onDone('', r.error);
      return;
    }
    const d = r.data?.details;
    onDone(r.data?.alreadyApplied
      ? 'Este merge já tinha sido aplicado; nada foi duplicado.'
      : 'Merge aprovado com "' + target.companyName + '". ' + (d?.contactsLinked?.length ?? 0) + ' contato(s) ligado(s); campos completados: ' + ((d?.filledFields || []).join(', ') || 'nenhum') + '.');
  };
  return (
    <Modal title="Aprovar merge manual" onClose={onClose} testId="hp-merge-modal" width="max-w-xl">
      <div className="grid grid-cols-2 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs">
        <div>
          <p className="text-[10px] font-semibold uppercase text-slate-400">CRM de origem</p>
          <p className="font-semibold text-slate-900">{pending.name}</p>
          <p className="text-slate-500">{pending.cnpj ? 'CNPJ ' + formatCnpj(pending.cnpj) : 'sem CNPJ'}</p>
        </div>
        <div>
          <p className="text-[10px] font-semibold uppercase text-slate-400">Empresa do STI HUB CRM/ERP</p>
          <p className="font-semibold text-slate-900">{target.companyName}</p>
          <p className="text-slate-500">{target.companyCnpj ? 'CNPJ ' + formatCnpj(target.companyCnpj) : 'sem CNPJ'}{typeof target.score === 'number' ? ' · nota ' + target.score : ''}</p>
        </div>
      </div>
      <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11px] text-emerald-900">
        Nada é apagado. A empresa do STI HUB mantém CNPJ, nome, dono e os campos já preenchidos; só os campos vazios são completados.
        Os contatos, os negócios e todo o histórico do CRM de origem são mantidos: os contatos sem empresa são ligados, cada negócio e atividade vira um evento na linha do tempo e o registro completo fica guardado na empresa. A decisão vai para a auditoria com o seu usuário.
      </div>
      {needMissing ? (
        <label className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <input data-testid="hp-merge-confirm-missing" type="checkbox" checked={confirmMissing} onChange={(e) => setConfirmMissing(e.target.checked)} className="mt-0.5" />
          <span><AlertTriangle className="mr-1 inline h-3.5 w-3.5" />{!cnpjDigits(pending.cnpj) && !cnpjDigits(target.companyCnpj) ? 'As duas empresas estão sem CNPJ.' : 'Uma das empresas está sem CNPJ.'} Confirmo que conferi e que são a mesma empresa.</span>
        </label>
      ) : null}
      <label className="flex items-start gap-2 text-xs text-slate-800">
        <input data-testid="hp-merge-confirm" type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} className="mt-0.5" />
        <span>Confirmo o merge manual de <b>{pending.name}</b> em <b>{target.companyName}</b>.</span>
      </label>
      <ReasonInput value={reason} onChange={setReason} required testId="hp-merge-reason" />
      <ErrorBox error={error} />
      <div className="flex justify-end gap-2 pt-1">
        <button type="button" onClick={onClose} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700">Cancelar</button>
        <button data-testid="hp-merge-submit" type="button" disabled={busy} onClick={submit} className="inline-flex items-center gap-1.5 rounded-lg bg-[#1e3a6e] px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50">
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <GitMerge className="h-3.5 w-3.5" />} Aprovar merge
        </button>
      </div>
    </Modal>
  );
}

function CreateModal({ pending, onClose, onDone, onOfferMerge, fetcher }: { pending: HpDetail; onClose: () => void; onDone: (msg: string, err?: HpApiError) => void; onOfferMerge: (t: MergeTarget) => void; fetcher: Fetcher }) {
  const [cnpj, setCnpj] = useState(pending.kind === 'CNPJ_INVALIDO' ? '' : pending.cnpj ? formatCnpj(pending.cnpj) : '');
  const [name, setName] = useState(pending.name || '');
  const [confirm, setConfirm] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<HpApiError | string | null>(null);
  const check = cnpj.trim() ? checkCnpjForCreate(cnpj) : null;
  const submit = async () => {
    const built = buildCreatePayload({ cnpj, name: name.trim() && name.trim() !== pending.name ? name : '', confirm, reason, rowVersion: pending.rowVersion });
    if (!built.ok) { setError(built.message); return; }
    setBusy(true); setError(null);
    const r = await hpRequest<{ alreadyApplied?: boolean; company?: { id?: string; name?: string } }>(pendingUrl(pending.id, 'create-company'), { method: 'POST', body: built.body }, fetcher);
    setBusy(false);
    if (!r.ok) {
      setError(r.error);
      if (shouldReloadAfter(r.error) || isPermissionError(r.error)) onDone('', r.error);
      return;
    }
    onDone(r.data?.alreadyApplied ? 'A empresa já tinha sido criada; nada foi duplicado.' : 'Empresa "' + (r.data?.company?.name || pending.name) + '" criada com os contatos e o histórico do CRM de origem.');
  };
  const existing = error && typeof error !== 'string' && error.code === 'CNPJ_ALREADY_EXISTS' && error.extra.existingCompanyId
    ? { id: String(error.extra.existingCompanyId), name: String(error.extra.existingCompanyName || error.extra.existingCompanyId) }
    : null;
  return (
    <Modal title="Criar empresa no STI HUB CRM" onClose={onClose} testId="hp-create-modal">
      <p className="text-xs text-slate-600">Use só quando a empresa ainda não existe. Ela é criada com o CNPJ informado e os dados de <b>{pending.name}</b>; contatos, negócios e histórico do CRM de origem são mantidos.</p>
      <label className="block text-xs">
        <span className="font-semibold text-slate-700">CNPJ <span className="text-rose-600">*</span></span>
        <input data-testid="hp-create-cnpj" value={cnpj} onChange={(e) => setCnpj(e.target.value)} placeholder="00.000.000/0000-00" inputMode="numeric" className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs" />
        {check && !check.ok ? <span data-testid="hp-create-cnpj-error" className="text-[11px] text-rose-600">{check.message}</span> : null}
        {check && check.ok ? <span className="text-[11px] text-emerald-700">CNPJ válido: {formatCnpj(check.digits)}. A existência é conferida no servidor.</span> : null}
      </label>
      <label className="block text-xs">
        <span className="font-semibold text-slate-700">Nome <span className="font-normal text-slate-400">(opcional; padrão: nome da origem)</span></span>
        <input value={name} onChange={(e) => setName(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs" />
      </label>
      <label className="flex items-start gap-2 text-xs text-slate-800">
        <input data-testid="hp-create-confirm" type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} className="mt-0.5" />
        <span>Confirmo que esta empresa ainda não existe no STI HUB CRM/ERP.</span>
      </label>
      <ReasonInput value={reason} onChange={setReason} required testId="hp-create-reason" />
      <ErrorBox error={error} />
      {existing ? (
        <button type="button" onClick={() => onOfferMerge({ companyId: existing.id, companyName: existing.name, companyCnpj: cnpj, requiresMissingCnpj: needsMissingCnpjConfirmation(pending, { companyCnpj: cnpj }) })} className="text-xs font-semibold text-[#1e3a6e] underline">
          Aprovar merge com "{existing.name}"
        </button>
      ) : null}
      <div className="flex justify-end gap-2 pt-1">
        <button type="button" onClick={onClose} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700">Cancelar</button>
        <button data-testid="hp-create-submit" type="button" disabled={busy || !check || !check.ok} onClick={submit} className="inline-flex items-center gap-1.5 rounded-lg bg-[#1e3a6e] px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50">
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />} Criar empresa
        </button>
      </div>
    </Modal>
  );
}

function DecisionModal({ pending, decision, onClose, onDone, fetcher }: { pending: HpDetail; decision: HpDecision; onClose: () => void; onDone: (msg: string, err?: HpApiError) => void; fetcher: Fetcher }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<HpApiError | string | null>(null);
  const text: Record<HpDecision, string> = {
    reject: 'A empresa sai da fila como rejeitada (não é a mesma de nenhuma sugestão e não deve ser criada). Dá para reabrir depois.',
    skip: 'A empresa fica marcada como pulada para revisar depois.',
    reopen: 'A empresa volta para a fila como pendente.',
  };
  const submit = async () => {
    const built = buildDecisionPayload(decision, reason, pending.rowVersion);
    if (!built.ok) { setError(built.message); return; }
    setBusy(true); setError(null);
    const r = await hpRequest<{ alreadyApplied?: boolean }>(pendingUrl(pending.id, decision), { method: 'POST', body: built.body }, fetcher);
    setBusy(false);
    if (!r.ok) { setError(r.error); if (shouldReloadAfter(r.error) || isPermissionError(r.error)) onDone('', r.error); return; }
    onDone(r.data?.alreadyApplied ? 'Esta decisão já estava registrada.' : HP_DECISION_LABEL[decision] + ': decisão registrada para "' + pending.name + '".');
  };
  return (
    <Modal title={HP_DECISION_LABEL[decision] + ' — ' + pending.name} onClose={onClose} testId={'hp-decision-modal-' + decision}>
      <p className="text-xs text-slate-600">{text[decision]}</p>
      <ReasonInput value={reason} onChange={setReason} required={decision !== 'skip'} testId="hp-decision-reason" />
      <ErrorBox error={error} />
      <div className="flex justify-end gap-2 pt-1">
        <button type="button" onClick={onClose} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700">Cancelar</button>
        <button data-testid="hp-decision-submit" type="button" disabled={busy} onClick={submit} className="rounded-lg bg-[#1e3a6e] px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50">{busy ? 'Salvando…' : HP_DECISION_LABEL[decision]}</button>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Comparação lado a lado
// ---------------------------------------------------------------------------

function SuggestionCard({ s, selected, onSelect }: { s: HpSuggestion; selected: boolean; onSelect: () => void }) {
  const fill = fillPreviewFields(s.fillPreview);
  return (
    <button type="button" onClick={onSelect} data-testid="hp-suggestion" className={'w-full rounded-xl border p-3 text-left transition ' + (selected ? 'border-[#1e3a6e] bg-blue-50/40 ring-1 ring-[#1e3a6e]' : 'border-slate-200 bg-white hover:border-slate-300')}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-slate-900">{s.companyName}</p>
          <p className="text-[11px] text-slate-500">{s.companyCnpj ? 'CNPJ ' + formatCnpj(s.companyCnpj) : 'sem CNPJ'}</p>
        </div>
        <BandBadge band={s.band} score={s.score} />
      </div>
      <dl className="mt-2 grid grid-cols-2 gap-2">
        <Field label="Domínio" value={s.companyDomain} />
        <Field label="Cidade/UF" value={[s.companyCity, s.companyState].filter(Boolean).join('/')} />
      </dl>
      {(s.signals || []).length > 0 ? (
        <div className="mt-2">
          <p className="text-[10px] font-semibold uppercase text-slate-400">Por que parece a mesma</p>
          <ul className="mt-1 space-y-0.5">
            {(s.signals || []).map((sig, i) => (
              <li key={i} className="flex items-start justify-between gap-2 text-[11px] text-slate-700">
                <span>{HP_SIGNAL_LABEL[sig.type as keyof typeof HP_SIGNAL_LABEL] || sig.type}{sig.detail ? ': ' + sig.detail : ''}</span>
                <span className="shrink-0 font-semibold text-slate-500">{sig.points} pts</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {fill.length > 0 ? (
        <p className="mt-2 text-[11px] text-slate-500">O merge completa: {fill.map((f) => f.field + (f.value ? ' (' + f.value + ')' : '')).join(', ')}</p>
      ) : null}
      {s.requiresMissingCnpjConfirmation ? <p className="mt-1 text-[11px] font-semibold text-amber-700">Exige confirmação de merge sem CNPJ.</p> : null}
    </button>
  );
}

function DetailPanel({ id, readOnly, fetcher, onClose, onChanged, onPermissionDenied }: { id: string; readOnly: boolean; fetcher: Fetcher; onClose: () => void; onChanged: (msg: string) => void; onPermissionDenied: () => void }) {
  const [state, setState] = useState<Load>('loading');
  const [detail, setDetail] = useState<HpDetail | null>(null);
  const [error, setError] = useState<HpApiError | null>(null);
  const [selected, setSelected] = useState(0);
  const [modal, setModal] = useState<null | { type: 'merge'; target: MergeTarget } | { type: 'create' } | { type: 'decision'; d: HpDecision }>(null);
  const [banner, setBanner] = useState<HpApiError | null>(null);
  const [otherTarget, setOtherTarget] = useState(false);
  const load = useCallback(async () => {
    setState('loading');
    const r = await hpRequest<HpDetail>(pendingUrl(id), {}, fetcher);
    if (!r.ok) { setError(r.error); setState('error'); if (isPermissionError(r.error)) onPermissionDenied(); return; }
    setDetail(r.data); setSelected(0); setState('ready');
  }, [id, fetcher, onPermissionDenied]);
  useEffect(() => { void load(); }, [load]);

  const done = (msg: string, err?: HpApiError) => {
    if (err) {
      if (isPermissionError(err)) onPermissionDenied();
      if (shouldReloadAfter(err)) { setBanner(err); setModal(null); void load(); }
      return;
    }
    setModal(null); setBanner(null);
    onChanged(msg);
    void load();
  };

  const d = detail;
  const sugg = d?.suggestions || [];
  const cur = sugg[selected];
  const actionable = d ? canMergeOrCreate(d.status) : false;
  const decisions = d ? allowedDecisions(d.status) : [];

  return (
    <div data-testid="hp-detail" className="fixed inset-0 z-[70] flex justify-end bg-slate-900/30">
      <div className="flex h-full w-full max-w-6xl flex-col bg-slate-50 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 bg-white px-5 py-3">
          <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Revisar pendente de importação</p>
            <h2 className="truncate text-base font-semibold text-slate-900">{d?.name || 'Carregando…'}</h2>
          </div>
          <div className="flex items-center gap-2">
            {d ? <StatusBadge status={d.status} /> : null}
            <button type="button" aria-label="Fechar" onClick={onClose} className="rounded p-1.5 text-slate-500 hover:bg-slate-100"><X className="h-4 w-4" /></button>
          </div>
        </div>
        <div className="flex-1 space-y-4 overflow-auto p-5">
          {state === 'loading' ? <div className="flex items-center gap-2 text-xs text-slate-500"><Loader2 className="h-4 w-4 animate-spin" /> Carregando o pendente e recalculando as sugestões…</div> : null}
          {state === 'error' ? (
            <div className="space-y-2"><ErrorBox error={error} /><button type="button" onClick={() => void load()} className="text-xs font-semibold text-[#1e3a6e] underline">Tentar de novo</button></div>
          ) : null}
          {banner ? <ErrorBox error={banner} testId="hp-detail-banner" /> : null}
          {d && state === 'ready' ? (
            <>
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2" data-testid="hp-compare">
                <section className="rounded-2xl border border-slate-200 bg-white p-4">
                  <div className="mb-3 flex items-center justify-between">
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">CRM de origem</h3>
                    <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600">{HP_KIND_LABEL[d.kind]}</span>
                  </div>
                  <p className="text-lg font-semibold text-slate-900">{d.name}</p>
                  {d.kindReason ? <p className="text-[11px] text-slate-500">{d.kindReason}</p> : null}
                  <dl className="mt-3 grid grid-cols-2 gap-3">
                    <Field label="CNPJ" value={d.cnpj ? formatCnpj(d.cnpj) : ''} />
                    <Field label="Domínio" value={d.domain} />
                    <Field label="Telefone" value={d.phone} />
                    <Field label="Dono na origem" value={d.hubspotOwnerName} />
                    <div className="col-span-2"><Field label="Endereço" value={addressLine(d.address) || [d.city, d.state].filter(Boolean).join('/')} /></div>
                    <Field label="Contatos" value={nf.format(d.history?.contactsCount ?? d.contactsCount ?? (d.contacts || []).length)} />
                    <Field label="Negócios" value={nf.format(d.history?.dealsCount ?? d.dealsCount ?? 0) + (d.history?.dealsAmountTotal ? ' · ' + brl(d.history.dealsAmountTotal) : '')} />
                    <Field label="Criada na origem" value={dateBr(d.history?.hubspotCreatedAt)} />
                    <Field label="Última alteração" value={dateBr(d.history?.hubspotUpdatedAt)} />
                  </dl>
                  {d.history?.summary || d.historySummary ? <p className="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-[11px] text-slate-600">{d.history?.summary || d.historySummary}</p> : null}
                  {(d.contacts || []).length > 0 ? (
                    <div className="mt-3">
                      <p className="text-[10px] font-semibold uppercase text-slate-400">Contatos ({(d.contacts || []).length})</p>
                      <ul className="mt-1 max-h-40 divide-y divide-slate-100 overflow-auto text-[11px]">
                        {(d.contacts || []).slice(0, 50).map((c) => {
                          const sti = (d.stiContacts || []).find((x) => x.hubspotId === c.hubspotId);
                          return (
                            <li key={c.hubspotId} className="flex items-center justify-between gap-2 py-1">
                              <span className="min-w-0 truncate text-slate-800">{c.name || '—'} <span className="text-slate-400">{c.email || ''}</span></span>
                              <span className="shrink-0 text-[10px] text-slate-500">
                                {!sti || !sti.inStiHub ? 'fora do STI HUB' : sti.companyId ? 'já em ' + (sti.companyName || sti.companyId) + ' (não muda)' : 'sem empresa: será ligado'}
                              </span>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  ) : null}
                  {(d.history?.deals || []).length > 0 ? (
                    <div className="mt-3">
                      <p className="text-[10px] font-semibold uppercase text-slate-400">Negócios na origem (vão para a linha do tempo)</p>
                      <ul className="mt-1 max-h-32 divide-y divide-slate-100 overflow-auto text-[11px]">
                        {(d.history?.deals || []).map((x) => (
                          <li key={x.hubspotDealId} className="flex justify-between gap-2 py-1"><span className="truncate text-slate-800">{x.name || x.hubspotDealId}</span><span className="shrink-0 text-slate-500">{brl(x.amount)} · {x.stage || '—'}</span></li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  {d.related?.hubspotIds?.length ? <p className="mt-3 text-[11px] text-amber-700">Mesmo CNPJ em outros registros da origem: {d.related.hubspotIds.join(', ')}</p> : null}
                  {d.related?.stiCompanies?.length ? (
                    <p className="mt-3 text-[11px] text-amber-700">Conflito com: {d.related.stiCompanies.map((c) => c.name + (c.cnpj ? ' (' + formatCnpj(c.cnpj) + ')' : '')).join('; ')}</p>
                  ) : null}
                </section>

                <section className="rounded-2xl border border-slate-200 bg-white p-4">
                  <div className="mb-3 flex items-center justify-between">
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Sugestão no STI HUB CRM/ERP</h3>
                    <span className="text-[11px] text-slate-400">{sugg.length} sugestão(ões){d.suggestionsComputedAt ? ' · calculadas em ' + dateBr(d.suggestionsComputedAt) : ''}</span>
                  </div>
                  {sugg.length === 0 ? (
                    <div data-testid="hp-no-suggestion" className="rounded-xl border border-dashed border-slate-300 p-4 text-center text-xs text-slate-500">
                      Nenhuma empresa parecida (nota mínima 45). Você pode escolher outra empresa abaixo, criar a empresa com um CNPJ válido ou rejeitar.
                    </div>
                  ) : (
                    <div className="space-y-2">{sugg.map((s, i) => <SuggestionCard key={s.companyId} s={s} selected={i === selected && !otherTarget} onSelect={() => { setSelected(i); setOtherTarget(false); }} />)}</div>
                  )}
                  {!readOnly && actionable ? (
                    <div className="mt-3 border-t border-slate-100 pt-3">
                      <button type="button" onClick={() => setOtherTarget((v) => !v)} className="text-[11px] font-semibold text-[#1e3a6e] underline">{otherTarget ? 'Voltar às sugestões' : 'Unir com outra empresa…'}</button>
                      {otherTarget ? (
                        <div className="mt-2"><CompanySearchPicker fetcher={fetcher} testId="hp-other-target" onPick={(c) => setModal({ type: 'merge', target: { companyId: c.id, companyName: c.name, companyCnpj: c.cnpj, requiresMissingCnpj: needsMissingCnpjConfirmation(d, { companyCnpj: c.cnpj }) } })} /></div>
                      ) : null}
                    </div>
                  ) : null}
                </section>
              </div>
              {d.resolution ? (
                <div className="rounded-xl border border-slate-200 bg-white p-3 text-[11px] text-slate-600">
                  <p className="font-semibold text-slate-700">Última decisão</p>
                  <p data-testid="hp-resolution">{resolutionLine(d.resolution)}</p>
                </div>
              ) : null}
            </>
          ) : null}
        </div>
        {d && state === 'ready' ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-white px-5 py-3">
            {readOnly ? (
              <p data-testid="hp-readonly" className="text-xs text-slate-500">Somente leitura: seu perfil não tem a alçada de mesclar registros.</p>
            ) : (
              <>
                <div className="flex flex-wrap gap-2">
                  {decisions.map((dec) => (
                    <button key={dec} data-testid={'hp-action-' + dec} type="button" onClick={() => setModal({ type: 'decision', d: dec })} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                      {dec === 'reject' ? <XCircle className="h-3.5 w-3.5" /> : dec === 'skip' ? <SkipForward className="h-3.5 w-3.5" /> : <RotateCcw className="h-3.5 w-3.5" />}{HP_DECISION_LABEL[dec]}
                    </button>
                  ))}
                </div>
                {actionable ? (
                  <div className="flex flex-wrap gap-2">
                    <button data-testid="hp-action-create" type="button" onClick={() => setModal({ type: 'create' })} className="inline-flex items-center gap-1.5 rounded-lg border border-[#1e3a6e] bg-white px-3 py-1.5 text-xs font-semibold text-[#1e3a6e]"><Plus className="h-3.5 w-3.5" />Criar empresa</button>
                    <button data-testid="hp-action-merge" type="button" disabled={!cur || otherTarget} onClick={() => cur && setModal({ type: 'merge', target: { companyId: cur.companyId, companyName: cur.companyName, companyCnpj: cur.companyCnpj, requiresMissingCnpj: needsMissingCnpjConfirmation(d, cur), score: cur.score, band: cur.band } })} className="inline-flex items-center gap-1.5 rounded-lg bg-[#1e3a6e] px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-40">
                      <GitMerge className="h-3.5 w-3.5" />Aprovar merge{cur ? ' com ' + (cur.companyName.length > 28 ? cur.companyName.slice(0, 28) + '…' : cur.companyName) : ''}
                    </button>
                  </div>
                ) : null}
              </>
            )}
          </div>
        ) : null}
      </div>
      {d && modal?.type === 'merge' ? <MergeModal pending={d} target={modal.target} fetcher={fetcher} onClose={() => setModal(null)} onDone={done} /> : null}
      {d && modal?.type === 'create' ? <CreateModal pending={d} fetcher={fetcher} onClose={() => setModal(null)} onDone={done} onOfferMerge={(t) => setModal({ type: 'merge', target: t })} /> : null}
      {d && modal?.type === 'decision' ? <DecisionModal pending={d} decision={modal.d} fetcher={fetcher} onClose={() => setModal(null)} onDone={done} /> : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Negócios sem empresa
// ---------------------------------------------------------------------------

function AssignModal({ deal, company, fromCandidates, onClose, onDone, fetcher }: { deal: HpDealView; company: PickedCompany; fromCandidates: boolean; onClose: () => void; onDone: (msg: string, err?: HpApiError) => void; fetcher: Fetcher }) {
  const [confirm, setConfirm] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<HpApiError | string | null>(null);
  const submit = async () => {
    const built = buildAssignPayload(company.id, confirm, reason);
    if (!built.ok) { setError(built.message); return; }
    setBusy(true); setError(null);
    const r = await hpRequest<{ alreadyApplied?: boolean; candidateStillPending?: boolean; warnings?: Array<{ code: string; message?: string }> }>(pendingDealUrl(deal.dealId, true), { method: 'POST', body: built.body }, fetcher);
    setBusy(false);
    if (!r.ok) { setError(r.error); if (isPermissionError(r.error)) onDone('', r.error); return; }
    const warn = assignWarningText(r.data);
    onDone(r.data?.alreadyApplied ? 'O negócio já estava com esta empresa.' : 'Negócio "' + deal.title + '" vinculado a "' + company.name + '".' + (warn ? ' ' + warn : ''));
  };
  return (
    <Modal title="Vincular empresa ao negócio" onClose={onClose} testId="hp-assign-modal">
      <p className="text-xs text-slate-700"><b>{deal.title}</b> → <b>{company.name}</b>{company.cnpj ? ' (CNPJ ' + formatCnpj(company.cnpj) + ')' : ''}</p>
      {!fromCandidates ? <p className="text-[11px] text-amber-700">Esta empresa não está entre as candidatas sugeridas para o negócio.</p> : null}
      {company.stillPending ? <p data-testid="hp-assign-still-pending" className="text-[11px] text-amber-700">{HP_CANDIDATE_STILL_PENDING_TEXT}</p> : null}
      <p className="text-[11px] text-slate-500">Só a empresa do negócio muda. Valor, MRR/TCV, etapa, situação e dono continuam iguais.</p>
      <label className="flex items-start gap-2 text-xs text-slate-800">
        <input data-testid="hp-assign-confirm" type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} className="mt-0.5" />
        <span>Confirmo a empresa deste negócio.</span>
      </label>
      <ReasonInput value={reason} onChange={setReason} required testId="hp-assign-reason" />
      <ErrorBox error={error} />
      <div className="flex justify-end gap-2 pt-1">
        <button type="button" onClick={onClose} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700">Cancelar</button>
        <button data-testid="hp-assign-submit" type="button" disabled={busy} onClick={submit} className="inline-flex items-center gap-1.5 rounded-lg bg-[#1e3a6e] px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"><Link2 className="h-3.5 w-3.5" />Vincular</button>
      </div>
    </Modal>
  );
}

function PendingDealsSection({ fetcher, readOnly, onOpenPending, onPermissionDenied }: { fetcher: Fetcher; readOnly: boolean; onOpenPending: (id: string) => void; onPermissionDenied: () => void }) {
  const [state, setState] = useState<Load>('loading');
  const [deals, setDeals] = useState<HpDealView[]>([]);
  const [error, setError] = useState<HpApiError | null>(null);
  const [includeResolved, setIncludeResolved] = useState(false);
  const [picking, setPicking] = useState<string | null>(null);
  const [assign, setAssign] = useState<{ deal: HpDealView; company: PickedCompany; fromCandidates: boolean } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const load = useCallback(async () => {
    setState('loading');
    const r = await hpRequest<HpDealView[]>(HP_DEALS_BASE + (includeResolved ? '?includeResolved=true' : ''), {}, fetcher);
    if (!r.ok) { setError(r.error); setState('error'); if (isPermissionError(r.error)) onPermissionDenied(); return; }
    setDeals(Array.isArray(r.data) ? r.data : []); setState('ready');
  }, [fetcher, includeResolved, onPermissionDenied]);
  useEffect(() => { void load(); }, [load]);
  return (
    <section data-testid="hp-deals" className="rounded-2xl border border-slate-200 bg-white">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">Negócios sem empresa {state === 'ready' ? '(' + deals.filter((x) => !x.companyId).length + ')' : ''}</h3>
          <p className="text-[11px] text-slate-500">Negócios do CRM de origem que precisam da escolha manual da empresa.</p>
        </div>
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-1.5 text-[11px] text-slate-600"><input type="checkbox" checked={includeResolved} onChange={(e) => setIncludeResolved(e.target.checked)} />Mostrar resolvidos</label>
          <button type="button" onClick={() => void load()} className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#1e3a6e]"><RefreshCw className="h-3.5 w-3.5" />Atualizar</button>
        </div>
      </div>
      {msg ? <p className="mx-4 mt-3 rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-800"><CheckCircle2 className="mr-1 inline h-3.5 w-3.5" />{msg}</p> : null}
      <div className="p-4">
        {state === 'loading' ? <p className="text-xs text-slate-500">Carregando negócios…</p> : null}
        {state === 'error' ? <ErrorBox error={error} testId="hp-deals-error" /> : null}
        {state === 'ready' && deals.length === 0 ? <p data-testid="hp-deals-empty" className="text-xs text-slate-500">Nenhum negócio sem empresa. Tudo certo por aqui.</p> : null}
        {state === 'ready' && deals.length > 0 ? (
          <ul className="divide-y divide-slate-100">
            {deals.map((deal) => (
              <li key={deal.dealId} data-testid="hp-deal-row" className="py-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-slate-900">{deal.title}</p>
                    <p className="text-[11px] text-slate-500">{deal.ownerName || 'sem dono'} · {brl(deal.value)} · {(deal.reasons || []).map((r) => HP_DEAL_REASON_LABEL[r] || r).join('; ')}</p>
                  </div>
                  {deal.companyId ? <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">Resolvido</span> : null}
                </div>
                {!deal.companyId ? (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {(deal.candidates || []).map((c, i) => {
                      if (c.source === 'FILA_PENDENTES') {
                        return (
                          <span key={i} className="inline-flex items-center gap-1 rounded-lg border border-dashed border-slate-300 px-2 py-1 text-[11px] text-slate-600">
                            {c.pendingName || c.hubspotCompanyId} <span className="text-slate-400">({HP_CANDIDATE_SOURCE_LABEL[c.source]})</span>
                            {c.candidateStillPending ? <span data-testid="hp-candidate-still-pending" className="font-semibold text-amber-700" title={HP_CANDIDATE_STILL_PENDING_TEXT}>Ainda na fila: não será resolvida automaticamente</span> : null}
                            {c.pendingId ? <button type="button" onClick={() => onOpenPending(String(c.pendingId))} className="font-semibold text-[#1e3a6e] underline">Revisar</button> : null}
                            {!readOnly && c.pendingTopSuggestion?.companyId ? (
                              <button type="button" onClick={() => setAssign({ deal, company: { id: c.pendingTopSuggestion!.companyId, name: c.pendingTopSuggestion!.companyName, stillPending: c.candidateStillPending !== false }, fromCandidates: true })} className="font-semibold text-[#1e3a6e] underline">Usar sugestão: {c.pendingTopSuggestion.companyName}</button>
                            ) : null}
                          </span>
                        );
                      }
                      if (!c.companyId) return null;
                      return (
                        <button key={i} type="button" disabled={readOnly} onClick={() => setAssign({ deal, company: { id: String(c.companyId), name: c.companyName || String(c.companyId), cnpj: c.companyCnpj }, fromCandidates: true })} className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px] text-slate-800 hover:bg-slate-50 disabled:opacity-60" title={HP_CANDIDATE_SOURCE_LABEL[c.source] || c.source}>
                          <Building2 className="h-3 w-3 text-slate-400" />{c.companyName || c.companyId}<span className="text-slate-400"> · {HP_CANDIDATE_SOURCE_LABEL[c.source] || c.source}</span>
                        </button>
                      );
                    })}
                    {!readOnly ? (
                      <button type="button" onClick={() => setPicking(picking === deal.dealId ? null : deal.dealId)} className="rounded-lg px-2 py-1 text-[11px] font-semibold text-[#1e3a6e] underline">{picking === deal.dealId ? 'Fechar busca' : 'Escolher outra empresa'}</button>
                    ) : null}
                  </div>
                ) : null}
                {picking === deal.dealId ? (
                  <div className="mt-2 max-w-md"><CompanySearchPicker fetcher={fetcher} testId="hp-deal-picker" onPick={(c) => { setPicking(null); setAssign({ deal, company: c, fromCandidates: (deal.candidates || []).some((x) => x.companyId === c.id) }); }} /></div>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {assign ? (
        <AssignModal deal={assign.deal} company={assign.company} fromCandidates={assign.fromCandidates} fetcher={fetcher} onClose={() => setAssign(null)} onDone={(m, err) => { if (err) { onPermissionDenied(); return; } setAssign(null); setMsg(m); void load(); }} />
      ) : null}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Painel principal
// ---------------------------------------------------------------------------

export interface HubspotPendingPanelProps {
  /** Dica do cliente (RBAC da sessão). O servidor sempre decide; 403 vira somente leitura. */
  access?: HpAccessHint;
  /** Injetável para os testes e os prints; padrão é o fetch do navegador. */
  fetcher?: Fetcher;
  /** Abre direto um pendente (ex.: vindo de outra tela). */
  initialPendingId?: string | null;
}

export default function HubspotPendingPanel({ access, fetcher: fetcherProp, initialPendingId = null }: HubspotPendingPanelProps) {
  const fetcher = useMemo<Fetcher>(() => fetcherProp || ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init)), [fetcherProp]);
  const [filter, setFilter] = useState<HpListFilter>(HP_DEFAULT_FILTER);
  const [qInput, setQInput] = useState('');
  const [state, setState] = useState<Load>('loading');
  const [list, setList] = useState<HpListResponse | null>(null);
  const [counts, setCounts] = useState<HpCounts | null>(null);
  const [error, setError] = useState<HpApiError | null>(null);
  const [openId, setOpenId] = useState<string | null>(initialPendingId);
  const [toast, setToast] = useState<string | null>(null);
  const [batchOpen, setBatchOpen] = useState(false);
  const [denied, setDenied] = useState<'none' | 'act' | 'view'>(access?.canView === false ? 'view' : access?.canAct === false ? 'act' : 'none');
  const reqSeq = useRef(0);
  const readOnly = denied !== 'none';

  useEffect(() => {
    const t = setTimeout(() => setFilter((f) => (f.q === qInput ? f : patchFilter(f, { q: qInput }))), 350);
    return () => clearTimeout(t);
  }, [qInput]);

  const load = useCallback(async () => {
    const seq = ++reqSeq.current;
    setState('loading');
    const r = await hpRequest<HpListItem[]>(buildPendingListUrl(filter), {}, fetcher);
    if (seq !== reqSeq.current) return;
    if (!r.ok) {
      setError(r.error); setState('error');
      if (r.error.code === 'CRM_HUBSPOT_PENDING_FORBIDDEN' || r.error.code === 'MODULE_CRM_FORBIDDEN') setDenied('view');
      return;
    }
    const j = r.json as HpListResponse;
    if (viewerReadOnly(j)) setDenied((d) => (d === 'view' ? d : 'act'));
    setList({ ...j, data: Array.isArray(j.data) ? j.data : [] });
    if (j.counts) setCounts(j.counts);
    setState('ready');
  }, [filter, fetcher]);

  useEffect(() => { if (denied !== 'view') void load(); }, [load, denied]);

  const onPermissionDenied = useCallback(() => setDenied((d) => (d === 'view' ? d : 'act')), []);
  const set = (patch: Partial<HpListFilter>) => setFilter((f) => patchFilter(f, patch));
  const info = list ? pageInfo(list.total, list.offset, list.limit, list.data.length) : null;
  const hint = searchHint(qInput);

  if (denied === 'view') {
    return (
      <div data-testid="hp-forbidden" className="rounded-2xl border border-slate-200 bg-white p-8 text-center">
        <AlertTriangle className="mx-auto mb-2 h-6 w-6 text-amber-500" />
        <p className="text-sm font-semibold text-slate-900">Sem permissão para os pendentes de importação</p>
        <p className="mt-1 text-xs text-slate-500">{error?.message || 'A fila é da base inteira e exige carteira "Todos" ou perfil de administrador.'}</p>
      </div>
    );
  }

  const kindTabs: Array<{ id: HpKind | 'ALL'; label: string; n?: number }> = [
    { id: 'ALL', label: 'Todas', n: counts?.total },
    ...HP_KINDS.map((k) => ({ id: k, label: HP_KIND_LABEL[k], n: counts?.byKind?.[k] })),
  ];

  return (
    <div data-testid="hp-panel" className="space-y-4">
      <div className="rounded-2xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Pendentes de importação do CRM de origem</h2>
            <p className="mt-1 max-w-3xl text-xs text-slate-500">
              Empresas do CRM de origem que não entraram sozinhas no STI HUB CRM (sem CNPJ, CNPJ repetido, em conflito ou com CNPJ inválido).
              Compare com a sugestão do STI HUB CRM/ERP e aprove o merge manualmente. Contatos, negócios e histórico são mantidos.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => void load()} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"><RefreshCw className={'h-3.5 w-3.5 ' + (state === 'loading' ? 'animate-spin' : '')} />Atualizar</button>
          {!readOnly ? (
            <button type="button" data-testid="hp-batch-open" onClick={() => setBatchOpen(true)} className="inline-flex items-center gap-1.5 rounded-lg bg-[#1e3a6e] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#172d56]"><GitMerge className="h-3.5 w-3.5" />Aprovar sugestões ≥ 90 em lote</button>
          ) : null}
          </div>
        </div>
        <div data-testid="hp-counters" className="mt-4 grid grid-cols-2 gap-2 md:grid-cols-4 xl:grid-cols-7">
          {[
            { l: 'Na fila', v: counts?.total },
            ...HP_KINDS.map((k) => ({ l: HP_KIND_LABEL[k], v: counts?.byKind?.[k] })),
            { l: 'Com sugestão', v: counts?.withSuggestion },
            { l: 'Pendentes', v: counts?.byStatus?.PENDENTE },
          ].map((c) => (
            <div key={c.l} className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">{c.l}</p>
              <p className="text-lg font-semibold text-slate-900">{typeof c.v === 'number' ? nf.format(c.v) : '—'}</p>
            </div>
          ))}
        </div>
        {counts ? (
          <p className="mt-2 text-[11px] text-slate-500">
            {HP_STATUSES.map((s) => HP_STATUS_LABEL[s] + ': ' + nf.format(counts.byStatus?.[s] ?? 0)).join(' · ')}
          </p>
        ) : null}
      </div>

      {readOnly ? <p data-testid="hp-readonly-banner" className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">Somente leitura: seu perfil não tem a alçada de mesclar registros. Você pode consultar a fila, mas não decidir.</p> : null}
      {toast ? (
        <p data-testid="hp-toast" className="flex items-center justify-between rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
          <span><CheckCircle2 className="mr-1 inline h-3.5 w-3.5" />{toast}</span>
          <button type="button" aria-label="Fechar aviso" onClick={() => setToast(null)}><X className="h-3.5 w-3.5" /></button>
        </p>
      ) : null}

      <div className="rounded-2xl border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center gap-1 border-b border-slate-100 px-4 pt-3">
          {kindTabs.map((t) => (
            <button key={t.id} type="button" data-testid={'hp-tab-' + t.id} onClick={() => set({ kind: t.id })} className={'rounded-t-lg border-b-2 px-3 py-2 text-xs font-semibold ' + (filter.kind === t.id ? 'border-[#1e3a6e] text-[#1e3a6e]' : 'border-transparent text-slate-500 hover:text-slate-800')}>
              {t.label}{typeof t.n === 'number' ? ' (' + nf.format(t.n) + ')' : ''}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-end gap-2 px-4 py-3">
          <div className="min-w-[260px] flex-1">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" />
              <input data-testid="hp-search" value={qInput} maxLength={120} onChange={(e) => setQInput(e.target.value)} placeholder="Buscar por nome, domínio, CNPJ, cidade, ID de origem ou contato" className="w-full rounded-lg border border-slate-300 py-2 pl-8 pr-2 text-xs" />
            </div>
            {hint ? <p className="mt-0.5 text-[10px] text-amber-700">{hint}</p> : null}
          </div>
          <label className="text-[11px] text-slate-500">Situação
            <select data-testid="hp-filter-status" value={filter.status} onChange={(e) => set({ status: e.target.value as HpStatus | 'ALL' })} className="mt-0.5 block rounded-lg border border-slate-300 px-2 py-1.5 text-xs text-slate-800">
              {HP_STATUSES.map((s) => <option key={s} value={s}>{HP_STATUS_LABEL[s]}</option>)}
              <option value="ALL">Todas</option>
            </select>
          </label>
          <label className="text-[11px] text-slate-500">Nota da sugestão
            <select data-testid="hp-filter-band" value={filter.band} onChange={(e) => set({ band: e.target.value as HpBand | 'ALL' })} className="mt-0.5 block rounded-lg border border-slate-300 px-2 py-1.5 text-xs text-slate-800">
              <option value="ALL">Todas</option>
              {HP_BANDS.map((b) => <option key={b} value={b}>{HP_BAND_LABEL[b]}</option>)}
            </select>
          </label>
          <label className="text-[11px] text-slate-500">Sugestão
            <select data-testid="hp-filter-has" value={filter.hasSuggestion} onChange={(e) => set({ hasSuggestion: e.target.value as HpListFilter['hasSuggestion'] })} className="mt-0.5 block rounded-lg border border-slate-300 px-2 py-1.5 text-xs text-slate-800">
              <option value="ALL">Com e sem</option>
              <option value="true">Com sugestão</option>
              <option value="false">Sem sugestão</option>
            </select>
          </label>
          <label className="text-[11px] text-slate-500">Ordenar por
            <select data-testid="hp-sort" value={filter.sort} onChange={(e) => set({ sort: e.target.value as HpSort })} className="mt-0.5 block rounded-lg border border-slate-300 px-2 py-1.5 text-xs text-slate-800">
              {(Object.keys(HP_SORT_LABEL) as HpSort[]).map((s) => <option key={s} value={s}>{HP_SORT_LABEL[s]}</option>)}
            </select>
          </label>
          {(filter.kind !== 'ALL' || filter.status !== 'PENDENTE' || filter.band !== 'ALL' || filter.hasSuggestion !== 'ALL' || filter.q) ? (
            <button type="button" onClick={() => { setQInput(''); setFilter({ ...HP_DEFAULT_FILTER, pageSize: filter.pageSize }); }} className="pb-1.5 text-[11px] font-semibold text-[#1e3a6e] underline">Limpar filtros</button>
          ) : null}
        </div>

        <div className="overflow-x-auto">
          <table className="min-w-full text-left text-xs">
            <thead className="border-y border-slate-100 bg-slate-50 text-[10px] uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-2 font-semibold">Empresa (CRM de origem)</th>
                <th className="px-3 py-2 font-semibold">Categoria</th>
                <th className="px-3 py-2 font-semibold">Contatos / negócios</th>
                <th className="px-3 py-2 font-semibold">Melhor sugestão no STI HUB</th>
                <th className="px-3 py-2 font-semibold">Nota</th>
                <th className="px-3 py-2 font-semibold">Situação</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {state === 'loading' && !list ? Array.from({ length: 6 }).map((_, i) => (
                <tr key={i} data-testid="hp-row-skeleton"><td colSpan={7} className="px-4 py-3"><div className="h-4 animate-pulse rounded bg-slate-100" /></td></tr>
              )) : null}
              {state === 'error' ? (
                <tr><td colSpan={7} className="px-4 py-6"><ErrorBox error={error} testId="hp-list-error" /><button type="button" onClick={() => void load()} className="mt-2 text-xs font-semibold text-[#1e3a6e] underline">Tentar de novo</button></td></tr>
              ) : null}
              {state !== 'error' && list && list.data.length === 0 ? (
                <tr><td colSpan={7} data-testid="hp-empty" className="px-4 py-10 text-center text-xs text-slate-500">{filter.q || filter.kind !== 'ALL' || filter.band !== 'ALL' || filter.hasSuggestion !== 'ALL' ? 'Nenhum pendente com estes filtros.' : 'Nenhum pendente nesta situação. A fila está em dia.'}</td></tr>
              ) : null}
              {state !== 'error' && list ? list.data.map((it) => (
                <tr key={it.id} data-testid="hp-row" className={'cursor-pointer hover:bg-slate-50 ' + (state === 'loading' ? 'opacity-60' : '')} onClick={() => setOpenId(it.id)}>
                  <td className="max-w-[280px] px-4 py-2.5">
                    <p className="truncate font-semibold text-slate-900">{it.name}</p>
                    <p className="truncate text-[11px] text-slate-500">{[it.domain, [it.city, it.state].filter(Boolean).join('/'), it.cnpj ? 'CNPJ ' + formatCnpj(it.cnpj) : ''].filter(Boolean).join(' · ') || '—'}</p>
                  </td>
                  <td className="px-3 py-2.5"><span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600">{HP_KIND_LABEL[it.kind] || it.kind}</span></td>
                  <td className="px-3 py-2.5 text-slate-700">{nf.format(it.contactsCount ?? 0)} / {nf.format(it.dealsCount ?? 0)}</td>
                  <td className="max-w-[280px] px-3 py-2.5">
                    {it.topSuggestion ? <p className="truncate text-slate-800">{it.topSuggestion.companyName}</p> : <p className="text-slate-400">—</p>}
                    {(it.suggestionsCount ?? 0) > 1 ? <p className="text-[10px] text-slate-400">+{(it.suggestionsCount ?? 0) - 1} outra(s)</p> : null}
                  </td>
                  <td className="px-3 py-2.5"><BandBadge band={it.bestBand} score={it.bestScore} /></td>
                  <td className="px-3 py-2.5"><StatusBadge status={it.status} /></td>
                  <td className="px-3 py-2.5 text-right"><button type="button" onClick={(e) => { e.stopPropagation(); setOpenId(it.id); }} className="text-[11px] font-semibold text-[#1e3a6e]">Revisar</button></td>
                </tr>
              )) : null}
            </tbody>
          </table>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 px-4 py-2.5 text-xs text-slate-600">
          <span data-testid="hp-page-info">{info ? (info.total ? nf.format(info.from) + '–' + nf.format(info.to) + ' de ' + nf.format(info.total) : '0 resultados') : '—'}</span>
          <div className="flex items-center gap-2">
            <label className="flex items-center gap-1">Por página
              <select data-testid="hp-page-size" value={filter.pageSize} onChange={(e) => set({ pageSize: Number(e.target.value) })} className="rounded border border-slate-300 px-1.5 py-1 text-xs">
                {HP_PAGE_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
            <button type="button" aria-label="Página anterior" disabled={!info?.hasPrev || state === 'loading'} onClick={() => set({ page: Math.max(1, filter.page - 1) })} className="rounded border border-slate-300 p-1 disabled:opacity-40"><ArrowLeft className="h-3.5 w-3.5" /></button>
            <span>{info ? 'Página ' + info.page + ' de ' + nf.format(info.pages) : ''}</span>
            <button type="button" aria-label="Próxima página" disabled={!info?.hasNext || state === 'loading'} onClick={() => set({ page: filter.page + 1 })} className="rounded border border-slate-300 p-1 disabled:opacity-40"><ArrowRight className="h-3.5 w-3.5" /></button>
          </div>
        </div>
      </div>

      <PendingDealsSection fetcher={fetcher} readOnly={readOnly} onOpenPending={setOpenId} onPermissionDenied={onPermissionDenied} />

      {batchOpen && !readOnly ? (
        <HubspotPendingBatchModal
          fetcher={fetcher}
          onClose={() => setBatchOpen(false)}
          onPermissionDenied={onPermissionDenied}
          onFinished={(m) => { setBatchOpen(false); if (m) setToast(m); void load(); }}
        />
      ) : null}

      {openId ? (
        <DetailPanel
          id={openId}
          readOnly={readOnly}
          fetcher={fetcher}
          onClose={() => setOpenId(null)}
          onPermissionDenied={onPermissionDenied}
          onChanged={(m) => { setToast(m); void load(); }}
        />
      ) : null}
    </div>
  );
}

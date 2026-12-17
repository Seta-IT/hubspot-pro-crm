// ============================================================================
// STI-hub — Importação do histórico do HubSpot: não duplicar, complementar (regra do Marcelo, 17/12).
// Antes de gravar uma atividade do HubSpot, procura a mesma atividade já registrada no STI-hub
// (linha do tempo ou tarefas). Se achar, NÃO cria outra: completa a existente (id do HubSpot,
// texto que estiver vazio) e conta como "complementada".
// Casamento (precisa ligar ao mesmo contato, empresa ou negócio):
//   1. mesmo id do HubSpot já gravado na linha do tempo (metadata.hubspotId / hubspotEngagementId);
//   2. TAREFA: mesmo título (normalizado) e vencimento no mesmo dia (tolerância de 1 dia);
//   3. NOTA: mesmo dia (tolerância de 1 dia) e mesmo começo de texto;
//   4. CHAMADA / REUNIÃO: horário a até 5 min, ou mesmo dia com o mesmo título.
// Um registro do STI-hub que já carrega outro id do HubSpot não casa por semelhança, e cada
// registro complementa no máximo uma atividade do HubSpot por lote.
// ============================================================================
import type { CrmTask, TimelineEvent } from '../../db/types';
import type { HubSpotActivityKind, HubSpotActivityRow } from './activity-history';

export interface ExistingActivity {
  source: 'TIMELINE' | 'TASK';
  id: string;
  kind: HubSpotActivityKind;
  at: number;
  title: string;
  body: string;
  contactId: string | null;
  companyId: string | null;
  dealId: string | null;
  hubspotIds: string[];
  bodyEmpty: boolean;
}

const DAY = 86_400_000;

/** Minúsculas, sem acento, sem pontuação e com espaços simples. */
export function normText(s: string | null | undefined): string {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/<[^>]+>/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const TIMELINE_KIND: Record<string, HubSpotActivityKind | undefined> = {
  NOTE: 'NOTE',
  CALL: 'CALL',
  MEETING: 'MEETING',
  TASK: 'TASK',
};

/** Data de uma tarefa (vencimento) em ms; tarefa sem data usa a criação. */
function taskAt(t: CrmTask): number {
  if (t.dueDate && /^\d{4}-\d{2}-\d{2}$/.test(t.dueDate)) {
    const ms = Date.parse(`${t.dueDate}T${/^\d{2}:\d{2}$/.test(t.dueTime || '') ? t.dueTime : '12:00'}:00-03:00`);
    if (Number.isFinite(ms)) return ms;
  }
  return Date.parse(t.createdAt);
}

export function buildExistingActivities(timeline: TimelineEvent[], tasks: CrmTask[]): ExistingActivity[] {
  const out: ExistingActivity[] = [];
  for (const e of timeline) {
    const kind = TIMELINE_KIND[e.type];
    if (!kind) continue;
    const md = (e.metadata || {}) as Record<string, unknown>;
    // Linhas que vieram do próprio importador (hs-...) já são idempotentes pela chave.
    const ids = [md.hubspotId, md.hubspotEngagementId].filter((x) => x !== undefined && x !== null && x !== '').map(String);
    const at = Date.parse(e.createdAt);
    if (!Number.isFinite(at)) continue;
    out.push({
      source: 'TIMELINE',
      id: e.id,
      kind,
      at,
      title: normText(e.title.replace(/^HubSpot:\s*/i, '')),
      body: normText(e.body),
      contactId: e.contactId,
      companyId: e.companyId,
      dealId: e.dealId,
      hubspotIds: ids,
      bodyEmpty: !String(e.body || '').trim(),
    });
  }
  for (const t of tasks) {
    const at = taskAt(t);
    if (!Number.isFinite(at)) continue;
    out.push({
      source: 'TASK',
      id: t.id,
      kind: 'TASK',
      at,
      title: normText(t.title),
      body: normText(t.notes),
      contactId: t.contactId,
      companyId: t.companyId,
      dealId: t.dealId,
      hubspotIds: [],
      bodyEmpty: !String(t.notes || '').trim(),
    });
  }
  return out;
}

function sharesRecord(row: HubSpotActivityRow, ex: ExistingActivity): boolean {
  const contacts = new Set<string>([row.contactId, ...(((row.metadata?.contactIds as string[]) || []))].filter((x): x is string => !!x));
  return (
    (!!ex.contactId && contacts.has(ex.contactId)) ||
    (!!ex.companyId && ex.companyId === row.companyId) ||
    (!!ex.dealId && ex.dealId === row.dealId)
  );
}

/** Índice para procurar rápido por registro ligado. */
export function makeExistingMatcher(existing: ExistingActivity[]) {
  const byHubspotId = new Map<string, ExistingActivity>();
  const byRecord = new Map<string, ExistingActivity[]>();
  const add = (k: string | null, ex: ExistingActivity) => {
    if (!k) return;
    const list = byRecord.get(k);
    if (list) list.push(ex);
    else byRecord.set(k, [ex]);
  };
  for (const ex of existing) {
    for (const id of ex.hubspotIds) if (!byHubspotId.has(id)) byHubspotId.set(id, ex);
    add(ex.contactId && `c:${ex.contactId}`, ex);
    add(ex.companyId && `o:${ex.companyId}`, ex);
    add(ex.dealId && `d:${ex.dealId}`, ex);
  }
  const used = new Set<ExistingActivity>();
  return function match(row: HubSpotActivityRow): ExistingActivity | null {
    const byId = byHubspotId.get(row.hubspotId);
    if (byId) return byId;
    const at = Date.parse(row.occurredAt);
    const title = normText(row.title);
    const bodyHead = normText(row.body).slice(0, 80);
    const keys = [
      row.contactId && `c:${row.contactId}`,
      ...(((row.metadata?.contactIds as string[]) || []).map((c) => `c:${c}`)),
      row.companyId && `o:${row.companyId}`,
      row.dealId && `d:${row.dealId}`,
    ].filter((x): x is string => !!x);
    const seen = new Set<ExistingActivity>();
    let best: ExistingActivity | null = null;
    let bestDelta = Infinity;
    for (const k of keys) {
      for (const ex of byRecord.get(k) || []) {
        if (seen.has(ex)) continue;
        seen.add(ex);
        if (ex.kind !== row.kind || !sharesRecord(row, ex) || used.has(ex)) continue;
        if (ex.hubspotIds.length && !ex.hubspotIds.includes(row.hubspotId)) continue;
        const delta = Math.abs(ex.at - at);
        let ok = false;
        if (row.kind === 'TASK') ok = delta <= DAY + 12 * 3_600_000 && !!title && ex.title === title;
        else if (row.kind === 'NOTE') {
          const exHead = ex.body.slice(0, 80);
          ok = delta <= DAY && !!bodyHead && (exHead === bodyHead || (bodyHead.length >= 20 && (ex.body.startsWith(bodyHead) || bodyHead.startsWith(exHead) && exHead.length >= 20)));
        } else ok = delta <= 5 * 60_000 || (delta <= DAY && !!title && ex.title === title);
        if (ok && delta < bestDelta) {
          best = ex;
          bestDelta = delta;
        }
      }
    }
    if (best) {
      used.add(best);
      best.hubspotIds.push(row.hubspotId);
      byHubspotId.set(row.hubspotId, best);
    }
    return best;
  };
}

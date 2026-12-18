// ============================================================================
// STI-hub — Chatwoot + Desk Service (17/12/2026): para onde vai cada conversa.
//
// Pedido do Marcelo: "os tickets/conversas de suporte e financeiro no Chatwoot devem estar
// conectados ao service desk". A conversa vira chamado no pipeline TEC ou FIN, na fila certa,
// pela CAIXA (inbox) ou pela ETIQUETA (label) do Chatwoot.
//
//   CHATWOOT_DESK_ROUTES   regras separadas por ";" (ordem não importa; etiqueta vence caixa):
//                            inbox:<id>=TEC                    caixa 3 inteira é suporte
//                            inbox:<id>=FIN/Nota Fiscal        caixa com fila definida
//                            label:<etiqueta>=FIN/2ª Via de Boleto
//                          Sem a variável: label:suporte=TEC; label:financeiro=FIN.
//   CHATWOOT_DESK_AUTO     on (padrão) abre o chamado sozinho quando a conversa casa uma regra;
//                          off = só pelo botão "Abrir chamado" do painel.
//   CHATWOOT_WEBHOOK_TOKEN segredo (>= 24 caracteres) que vai na URL do webhook do Chatwoot
//                          (?token=...). Sem ele o webhook responde 503 e não grava nada.
// ============================================================================
import crypto from 'node:crypto';
import { SETADESK_FIN_QUEUES, SETADESK_TEC_QUEUES } from '../../app/lib/setadesk-queues';

type Env = Record<string, string | undefined>;

export type DeskPipeline = 'TEC' | 'FIN';

export interface DeskTarget {
  pipelineId: 'pl-tec' | 'pl-fin';
  prefix: DeskPipeline;
  category: 'SUPPORT' | 'BILLING';
  queue: string;
}

export interface DeskRule {
  kind: 'inbox' | 'label';
  /** id da caixa (texto com dígitos) ou etiqueta em minúsculas. */
  match: string;
  target: DeskTarget;
}

export const DEFAULT_DESK_ROUTES = 'label:suporte=TEC; label:financeiro=FIN';

const normLabel = (v: unknown) => String(v ?? '').trim().toLowerCase();
const normQueue = (v: string) => v.normalize('NFC').trim().toLowerCase();

export function deskTarget(prefix: DeskPipeline, queue?: string | null): DeskTarget | null {
  const filas: readonly string[] = prefix === 'FIN' ? SETADESK_FIN_QUEUES : SETADESK_TEC_QUEUES;
  let fila = filas[0];
  if (queue && queue.trim()) {
    const achada = filas.find((f) => normQueue(f) === normQueue(queue));
    if (!achada) return null;
    fila = achada;
  }
  return prefix === 'FIN'
    ? { pipelineId: 'pl-fin', prefix: 'FIN', category: 'BILLING', queue: fila }
    : { pipelineId: 'pl-tec', prefix: 'TEC', category: 'SUPPORT', queue: fila };
}

/** Lê as regras; regra inválida é ignorada e aparece em `erros` (para o painel/log, sem segredo). */
export function parseDeskRoutes(raw: string | undefined | null): { rules: DeskRule[]; erros: string[] } {
  const texto = raw === undefined || raw === null || !String(raw).trim() ? DEFAULT_DESK_ROUTES : String(raw);
  const rules: DeskRule[] = [];
  const erros: string[] = [];
  for (const parte of texto.split(';')) {
    const item = parte.trim();
    if (!item) continue;
    const m = /^(inbox|label)\s*:\s*([^=]+?)\s*=\s*(TEC|FIN)\s*(?:\/\s*(.+))?$/i.exec(item);
    if (!m) {
      erros.push(item.slice(0, 80));
      continue;
    }
    const kind = m[1].toLowerCase() as 'inbox' | 'label';
    const match = kind === 'inbox' ? m[2].trim() : normLabel(m[2]);
    if (kind === 'inbox' && !/^\d{1,10}$/.test(match)) {
      erros.push(item.slice(0, 80));
      continue;
    }
    const target = deskTarget(m[3].toUpperCase() as DeskPipeline, m[4] || null);
    if (!target) {
      erros.push(item.slice(0, 80));
      continue;
    }
    rules.push({ kind, match, target });
  }
  return { rules, erros };
}

/**
 * Destino da conversa: a primeira etiqueta que casa (na ordem das regras) vence; sem etiqueta,
 * a regra da caixa. null = conversa que não é de suporte nem de financeiro (não abre chamado).
 */
export function routeConversation(rules: DeskRule[], conv: { inboxId: number | null; labels?: string[] }): DeskTarget | null {
  const labels = new Set((conv.labels || []).map(normLabel));
  for (const r of rules) if (r.kind === 'label' && labels.has(r.match)) return r.target;
  const inbox = conv.inboxId ? String(conv.inboxId) : '';
  for (const r of rules) if (r.kind === 'inbox' && r.match === inbox) return r.target;
  return null;
}

export function isDeskAutoEnabled(env: Env = process.env): boolean {
  const v = String(env.CHATWOOT_DESK_AUTO ?? '').trim().toLowerCase();
  return !(v === '0' || v === 'false' || v === 'no' || v === 'off');
}

export function readWebhookToken(env: Env = process.env): string | null {
  const t = String(env.CHATWOOT_WEBHOOK_TOKEN || '').trim();
  return t.length >= 24 ? t : null;
}

/** Token da URL do webhook confere (tempo constante; vazio nunca confere). */
export function webhookTokenOk(received: string | null | undefined, expected: string | null | undefined): boolean {
  if (!received || !expected) return false;
  const a = crypto.createHash('sha256').update(String(received)).digest();
  const b = crypto.createHash('sha256').update(String(expected)).digest();
  return crypto.timingSafeEqual(a, b);
}

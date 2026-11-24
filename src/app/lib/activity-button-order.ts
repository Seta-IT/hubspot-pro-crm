/**
 * Ordem dos botões de atividade na ficha (Observação, E-mail, Chamada, Tarefa, Reunião, Mais).
 * Persistida por usuário em /api/me/activity-button-order. Sem migração: campo opcional no IAM.
 */

export const ACTIVITY_BUTTON_IDS = ['note', 'email', 'call', 'task', 'meeting', 'more'] as const;

export type ActivityButtonId = (typeof ACTIVITY_BUTTON_IDS)[number];

export const DEFAULT_ACTIVITY_BUTTON_ORDER: ActivityButtonId[] = [...ACTIVITY_BUTTON_IDS];

export const ACTIVITY_BUTTON_LABELS: Record<ActivityButtonId, string> = {
  note: 'Observação',
  email: 'E-mail',
  call: 'Chamada',
  task: 'Tarefa',
  meeting: 'Reunião',
  more: 'Mais',
};

const ALLOWED = new Set<string>(ACTIVITY_BUTTON_IDS);

export function isActivityButtonId(value: unknown): value is ActivityButtonId {
  return typeof value === 'string' && ALLOWED.has(value);
}

/** Completa ids faltantes, remove desconhecidos e duplicatas, preservando a ordem pedida. */
export function normalizeActivityButtonOrder(raw: unknown): ActivityButtonId[] {
  const seen = new Set<string>();
  const out: ActivityButtonId[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const id = String(item || '').trim();
      if (!isActivityButtonId(id) || seen.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
  }
  for (const id of ACTIVITY_BUTTON_IDS) {
    if (!seen.has(id)) out.push(id);
  }
  return out;
}

export function parseActivityButtonOrderPatch(body: unknown):
  | { ok: true; order: ActivityButtonId[] }
  | { ok: false; error: string; code: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Informe activityButtonOrder.', code: 'INVALID_ACTIVITY_BUTTON_ORDER' };
  }
  const rec = body as Record<string, unknown>;
  const keys = Object.keys(rec).filter((k) => k !== '_sessionToken' && k !== '_reconcileJournal');
  if (keys.length !== 1 || keys[0] !== 'activityButtonOrder') {
    return {
      ok: false,
      error: 'Apenas a chave activityButtonOrder é aceita neste endpoint.',
      code: 'ACTIVITY_BUTTON_ORDER_ALLOWLIST',
    };
  }
  if (!Array.isArray(rec.activityButtonOrder)) {
    return { ok: false, error: 'activityButtonOrder deve ser uma lista de ids.', code: 'INVALID_ACTIVITY_BUTTON_ORDER' };
  }
  const unknown = rec.activityButtonOrder.filter((id) => !isActivityButtonId(id));
  if (unknown.length) {
    return {
      ok: false,
      error: `Ids de botão inválidos: ${unknown.map(String).join(', ')}.`,
      code: 'INVALID_ACTIVITY_BUTTON_ORDER',
    };
  }
  return { ok: true, order: normalizeActivityButtonOrder(rec.activityButtonOrder) };
}

/**
 * Motivo exibido nos botões Imagem/Anexo das janelas de atividade.
 * Não há @vercel/blob nem BLOB_READ_WRITE_TOKEN no repositório; não se criam variáveis.
 */
export const ACTIVITY_ATTACHMENT_UNAVAILABLE_REASON =
  'Imagem e anexo indisponíveis: o STI HUB ainda não tem armazenamento privado de arquivos (Vercel Blob privado). O botão permanece desabilitado até esse armazenamento ser liberado.';

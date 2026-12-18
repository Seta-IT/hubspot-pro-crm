// Último acesso dos usuários (Configurações > Usuários).
// O login com 2FA (verifyMfaAndCreateSession) grava lastLoginAt no registro IAM.
// Funções puras: formatação para a tabela e escolha do valor mais recente.

/** Devolve o mais recente de dois carimbos ISO (ignora vazios e inválidos). */
export function latestLoginAt(
  a: string | null | undefined,
  b: string | null | undefined
): string | null {
  const ta = Date.parse(String(a || ''));
  const tb = Date.parse(String(b || ''));
  const okA = Number.isFinite(ta);
  const okB = Number.isFinite(tb);
  if (!okA && !okB) return null;
  if (!okB) return String(a);
  if (!okA) return String(b);
  return tb > ta ? String(b) : String(a);
}

export interface LastAccessLabel {
  /** Data e hora no fuso de São Paulo, ex.: "17/12/2026 12:05". Vazio quando nunca acessou. */
  dateTime: string;
  /** Texto relativo, ex.: "há 3 dias", ou "Nunca acessou". */
  relative: string;
  /** true quando não há registro de acesso. */
  never: boolean;
}

const TZ = 'America/Sao_Paulo';

function formatDateTimeBr(d: Date): string {
  const parts = new Intl.DateTimeFormat('pt-BR', {
    timeZone: TZ,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value || '';
  return `${get('day')}/${get('month')}/${get('year')} ${get('hour')}:${get('minute')}`;
}

function plural(n: number, um: string, varios: string): string {
  return n === 1 ? `há 1 ${um}` : `há ${n} ${varios}`;
}

/** Rótulo da coluna "Último acesso". */
export function describeLastAccess(
  lastLoginAt: string | null | undefined,
  now: Date = new Date()
): LastAccessLabel {
  const t = Date.parse(String(lastLoginAt || ''));
  if (!lastLoginAt || !Number.isFinite(t)) {
    return { dateTime: '', relative: 'Nunca acessou', never: true };
  }
  const diffMin = Math.max(0, Math.floor((now.getTime() - t) / 60000));
  let relative: string;
  if (diffMin < 1) relative = 'agora há pouco';
  else if (diffMin < 60) relative = plural(diffMin, 'minuto', 'minutos');
  else if (diffMin < 24 * 60) relative = plural(Math.floor(diffMin / 60), 'hora', 'horas');
  else if (diffMin < 30 * 24 * 60) relative = plural(Math.floor(diffMin / (24 * 60)), 'dia', 'dias');
  else if (diffMin < 365 * 24 * 60) relative = plural(Math.floor(diffMin / (30 * 24 * 60)), 'mês', 'meses');
  else relative = plural(Math.floor(diffMin / (365 * 24 * 60)), 'ano', 'anos');
  return { dateTime: formatDateTimeBr(new Date(t)), relative, never: false };
}

// STI-hub — LPU (lista de preços unitários), 16/12/2026.
//   GET  /api/lpu?q=&modalidade=&confiaveis=1&limit=&offset=   lista (recalcula sozinha se o último cálculo tem 7+ dias)
//   POST /api/lpu  { acao: 'recalcular' }                       recalcula agora (gerente/admin)
// Só leitura de propostas e contratos; grava apenas nas tabelas erp_lpu_*.
// Sessão MFA + acesso ao módulo ERP.
import { NextRequest, NextResponse } from 'next/server';
import { verifyStiHubSessionToken } from '../../lib/auth';
import { isSessionTokenRevoked } from '../../lib/session-revocation';
import { SlidingWindowRateLimiter } from '../../../api/password-reset';
import { getPostgresPool } from '../../../db/postgres';
import { calculoVencido, ensureLpuTables, listarLpu, recalcularLpu, ultimoCalculo, type PgPoolLike } from '../../../modules/lpu/store';
import { LPU_MODALIDADES, type LpuModalidade } from '../../../modules/lpu/compute';
import { origemPermitida } from '../../../modules/chatwoot/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
const json = (status: number, body: unknown) => NextResponse.json(body, { status, headers: NO_STORE });
const limiterRecalculo = new SlidingWindowRateLimiter(3, 10 * 60_000);
const PAPEIS_RECALCULO = new Set(['SUPER_ADMIN', 'SALES_MANAGER', 'ERP_ADMIN']);

function sessao(req: NextRequest) {
  const token = req.cookies.get('stihub_session')?.value || '';
  const v = token && !isSessionTokenRevoked(token) ? verifyStiHubSessionToken(token) : null;
  const c: any = v?.valid ? v.claims : null;
  if (!c || !c.mfaVerified || !c.uid) return { erro: json(401, { error: 'Entre no STI-hub.', code: 'MFA_AUTH_REQUIRED' }) };
  const enabled = Array.isArray(c.enabledModules) ? c.enabledModules : [];
  const erp = c.moduleAccess ? Boolean(c.moduleAccess.erp) : enabled.includes('ERP');
  if (!erp) return { erro: json(403, { error: 'Sem acesso ao ERP.', code: 'SEM_ACESSO' }) };
  return { uid: String(c.uid), email: String(c.email || ''), role: String(c.roleId || ''), erpRole: String(c.erpRole || '') };
}

function pool(): PgPoolLike | null {
  return getPostgresPool() as unknown as PgPoolLike | null;
}

export async function GET(req: NextRequest) {
  const s = sessao(req);
  if (s.erro) return s.erro;
  const db = pool();
  if (!db) return json(503, { error: 'A LPU precisa do banco Postgres.', code: 'SEM_BANCO' });
  await ensureLpuTables(db);
  let run = await ultimoCalculo(db);
  if (calculoVencido(run)) {
    await recalcularLpu(db, { origem: 'auto' });
    run = await ultimoCalculo(db);
  }
  const u = new URL(req.url);
  const m = String(u.searchParams.get('modalidade') || '').toUpperCase();
  const lista = await listarLpu(db, {
    q: u.searchParams.get('q') || '',
    modalidade: (LPU_MODALIDADES as string[]).includes(m) ? (m as LpuModalidade) : '',
    somenteConfiaveis: u.searchParams.get('confiaveis') === '1',
    limit: Number(u.searchParams.get('limit') || 100),
    offset: Number(u.searchParams.get('offset') || 0),
  });
  return json(200, { calculo: run, podeRecalcular: (PAPEIS_RECALCULO.has(s.role!) || PAPEIS_RECALCULO.has(s.erpRole!)), ...lista });
}

export async function POST(req: NextRequest) {
  const s = sessao(req);
  if (s.erro) return s.erro;
  if (!origemPermitida(req.headers.get('origin'), new URL(req.url).origin)) return json(403, { error: 'Origem não permitida.', code: 'ORIGEM' });
  if (!(PAPEIS_RECALCULO.has(s.role!) || PAPEIS_RECALCULO.has(s.erpRole!))) return json(403, { error: 'Só gerente ou administrador recalcula a LPU.', code: 'SEM_PERMISSAO' });
  if (!limiterRecalculo.hit(`u:${s.uid}`)) return json(429, { error: 'Aguarde alguns minutos para recalcular de novo.', code: 'LIMITE' });
  const db = pool();
  if (!db) return json(503, { error: 'A LPU precisa do banco Postgres.', code: 'SEM_BANCO' });
  const res = await recalcularLpu(db, { origem: 'manual', usuario: s.email || s.uid });
  if (!res) return json(409, { error: 'Já existe um recálculo em andamento.', code: 'EM_ANDAMENTO' });
  return json(200, { ok: true, itens: res.itens.length, linhasUsadas: res.linhasUsadas, calculadoEm: res.calculadoEm });
}

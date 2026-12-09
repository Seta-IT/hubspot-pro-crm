// Rotas /api/estoque/* do módulo Estoque (dentro do ERP, módulo separado para promover depois).
// O roteador principal resolve sessão/RBAC e entrega o acesso pronto; aqui só despacha.
import { EstoqueError } from './common';
import type { EstoqueService } from './service';
import { EstoqueStoreUnavailableError } from './store';
import type { PurchaseActor } from './purchase-workflow/types';

export interface EstoqueRouteAccess {
  /** Fichas de unidade (item RBAC erp.estoque_movimentacoes). */
  units: { view: boolean; edit: boolean };
  /** Pedidos de compra e LI (item RBAC erp.estoque_cotacoes_compras). */
  purchases: { view: boolean; edit: boolean };
  actor: PurchaseActor;
}

export interface EstoqueRouteResponse {
  status: number;
  body: Record<string, unknown>;
  headers?: Record<string, string>;
}

const NO_STORE = { 'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0', Pragma: 'no-cache' };
const reply = (status: number, body: Record<string, unknown>): EstoqueRouteResponse => ({ status, body, headers: NO_STORE });

const SAFE_ID = /^[A-Za-z0-9_-]{1,100}$/;

export function isEstoquePath(path: string): boolean {
  return path === '/api/estoque' || path.startsWith('/api/estoque/');
}

export async function handleEstoqueRoute(
  service: EstoqueService,
  req: { method: string; path: string; body: Record<string, unknown> },
  access: EstoqueRouteAccess | null
): Promise<EstoqueRouteResponse> {
  if (!access) return reply(401, { error: 'Sessão necessária.' });
  const { method, path } = req;
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const seg = path.replace(/^\/api\/estoque\/?/, '').split('/').filter(Boolean);
  for (const s of seg) if (!SAFE_ID.test(s)) return reply(400, { error: 'Identificador inválido.' });
  const isRead = method === 'GET';
  const need = (area: 'units' | 'purchases'): EstoqueRouteResponse | null => {
    const p = access[area];
    if (!p.view || (!isRead && !p.edit)) {
      return reply(403, { error: 'Sem permissão para o Estoque.', code: 'ESTOQUE_FORBIDDEN', item: area === 'units' ? 'erp.estoque_movimentacoes' : 'erp.estoque_cotacoes_compras' });
    }
    return null;
  };
  const notAllowed = () => reply(405, { error: 'Método não permitido.' });
  const a = access.actor;

  try {
    // GET /api/estoque/dashboard
    if (seg[0] === 'dashboard' && seg.length === 1) {
      if (!isRead) return notAllowed();
      if (!access.units.view && !access.purchases.view) return need('units')!;
      const data = await service.dashboard();
      // Quem não vê compras não recebe pedidos/LIs.
      if (!access.purchases.view) return reply(200, { data: { ...data, purchases: { total: 0, byStage: {}, open: [] }, importLicenses: [], alerts: data.alerts.filter((x) => x.kind === 'UNIDADE_ALERTA') } });
      if (!access.units.view) return reply(200, { data: { ...data, units: { total: 0, byStatus: {} }, alerts: data.alerts.filter((x) => x.kind !== 'UNIDADE_ALERTA') } });
      return reply(200, { data });
    }

    // Unidades
    if (seg[0] === 'units') {
      const denied = need('units');
      if (denied) return denied;
      if (seg.length === 1) {
        if (method === 'GET') return reply(200, { data: await service.listUnits(undefined) });
        if (method === 'POST') return reply(201, { data: await service.createUnit(body, a) });
        return notAllowed();
      }
      const id = seg[1];
      if (seg.length === 2) {
        if (method === 'GET') return reply(200, { data: await service.unitView(id) });
        if (method === 'PATCH') {
          const { version, ...patch } = body;
          return reply(200, { data: await service.patchUnit(id, (patch.fields as Record<string, unknown>) ?? patch, version, a) });
        }
        return notAllowed();
      }
      if (seg.length === 3 && method === 'POST') {
        if (seg[2] === 'status') return reply(200, { data: await service.moveUnit(id, body.status, body.reason, body.version, a) });
        if (seg[2] === 'inspections') return reply(201, { data: await service.addInspection(id, body, a) });
        if (seg[2] === 'command-outputs') return reply(201, { data: await service.addCommandOutput(id, body.kind, body.text, a) });
        if (seg[2] === 'photos') {
          return reply(503, { error: 'Upload de fotos desligado até o bucket Cloudflare R2 da Seta ser provisionado.', code: 'ESTOQUE_STORAGE_NOT_CONFIGURED' });
        }
      }
      return reply(404, { error: 'Não encontrado.' });
    }

    // Pedidos de compra
    if (seg[0] === 'purchases') {
      const denied = need('purchases');
      if (denied) return denied;
      if (seg.length === 1) {
        if (method === 'GET') return reply(200, { data: await service.listPurchases() });
        if (method === 'POST') return reply(201, { data: await service.createPurchase(body, a) });
        return notAllowed();
      }
      const id = seg[1];
      if (seg.length === 2) {
        if (method === 'GET') return reply(200, { data: await service.purchaseView(id) });
        if (method === 'PATCH') return reply(200, { data: await service.patchPurchase(id, body.fields, body.version, a) });
        return notAllowed();
      }
      if (seg.length === 3 && method === 'POST') {
        if (seg[2] === 'stage') return reply(200, { data: await service.movePurchase(id, body.stage, body.reason, body.version, a) });
        if (seg[2] === 'approval') return reply(200, { data: await service.approvePurchase(id, body.text, body.version, a) });
        if (seg[2] === 'import-licenses') return reply(201, { data: await service.createLicense(id, body, a) });
      }
      if (seg.length === 4 && seg[2] === 'tasks' && method === 'PATCH') {
        return reply(200, { data: await service.setPurchaseTask(id, seg[3], body.done, a) });
      }
      return reply(404, { error: 'Não encontrado.' });
    }

    // Licenças de importação
    if (seg[0] === 'import-licenses') {
      const denied = need('purchases');
      if (denied) return denied;
      if (seg.length === 1 && method === 'GET') return reply(200, { data: await service.listLicenses() });
      if (seg.length === 2 && method === 'PATCH') {
        const { version, ...patch } = body;
        return reply(200, { data: await service.patchLicense(seg[1], patch, version, a) });
      }
      return seg.length <= 2 ? notAllowed() : reply(404, { error: 'Não encontrado.' });
    }

    return reply(404, { error: 'Não encontrado.' });
  } catch (err) {
    if (err instanceof EstoqueStoreUnavailableError) {
      return reply(503, { error: 'Módulo Estoque indisponível: migração 0010 pendente.', code: 'ESTOQUE_MIGRATION_PENDING' });
    }
    if (err instanceof EstoqueError) return reply(err.status, { error: err.message, code: err.code, ...(err.details || {}) });
    throw err;
  }
}

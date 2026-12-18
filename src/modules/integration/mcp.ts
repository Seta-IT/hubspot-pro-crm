// ============================================================================
// STI-hub — Servidor MCP remoto (/api/mcp), Streamable HTTP STATELESS, JSON-RPC 2.0.
// - Bearer obrigatorio (chave stihub_int_* ou token OAuth 2.1); 401 com
//   WWW-Authenticate apontando o metadata RFC 9728.
// - tools/list filtrado por escopo + moduleAccess da credencial.
// - tools/call executa os MESMOS casos de uso Zod da API v1 (channel 'mcp'), com
//   carteira, rate-limit, idempotencia (_meta["stihub/idempotencyKey"]) e auditoria.
// - Sem sessao MCP (stateless): GET (SSE) e DELETE => 405.
// - Sem batch JSON-RPC (array => 400 Invalid Request; spec 2025-06-18 e rate-limit por requisicao).
// ============================================================================
import { z } from 'zod/v4';
import { authenticateBearer, hasScope, type AuthContext } from './auth-context';
import { audit, beginIdempotency, checkRateLimit, credentialBucket, executeUseCase, finishIdempotency, IDEMPOTENCY_PREVIOUS_FAILED, newRequestId, preauthorizeUseCase } from './executor';
import { json, postgresUnavailable, problem, type IntegrationHttpRequest, type IntegrationHttpResponse } from './http';
import { API_V1_VERSION } from './openapi';
import { resolveIntegrationDeps, type IntegrationDeps } from './runtime';
import type { IntegrationStore } from './store';
import { INTEGRATION_USE_CASES, findUseCaseByToolName, isUseCaseEnabled, useCaseDisabledReason, type UseCaseDefinition } from './use-cases';

export const MCP_SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'] as const;
export const MCP_SERVER_INFO = { name: 'stihub-mcp', title: 'STI-hub (CRM, Chamados e ERP)', version: API_V1_VERSION };

type JsonRpcId = string | number | null;
interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: JsonRpcId;
  method: string;
  params?: Record<string, unknown>;
}

const rpcResult = (id: JsonRpcId, result: unknown) => ({ jsonrpc: '2.0' as const, id, result });
const rpcError = (id: JsonRpcId, code: number, message: string, data?: unknown) => ({
  jsonrpc: '2.0' as const,
  id,
  error: { code, message, ...(data !== undefined ? { data } : {}) },
});

export function protectedResourceMetadataUrl(origin: string): string {
  return `${origin}/.well-known/oauth-protected-resource`;
}

function toolSchema(schema: z.ZodType, io: 'input' | 'output'): Record<string, unknown> {
  const js = z.toJSONSchema(schema, { target: 'draft-2020-12', io, unrepresentable: 'any' }) as Record<string, unknown>;
  delete js.$schema;
  if (js.type !== 'object') return { type: 'object', properties: {} };
  return js;
}

export function visibleTools(auth: Pick<AuthContext, 'scopes' | 'moduleAccess'>): UseCaseDefinition[] {
  return INTEGRATION_USE_CASES.filter((uc) => isUseCaseEnabled(uc) && hasScope(auth as AuthContext, uc.requiredScope));
}

/**
 * Chave de idempotencia como ARGUMENTO da tool. Clientes de chat (ChatGPT, Claude) nao enviam
 * _meta personalizado, entao sem isto toda criacao voltava 428. O modelo gera a chave; repeticao
 * com o mesmo payload devolve a resposta original, payload diferente => 409 (mesma regra do _meta).
 */
export const IDEMPOTENCY_ARG = 'idempotencyKey';
const IDEMPOTENCY_ARG_SCHEMA = {
  type: 'string',
  minLength: 8,
  maxLength: 128,
  pattern: '^[A-Za-z0-9_.:-]{8,128}$',
  description:
    'Chave unica desta operacao (8-128 caracteres A-Z a-z 0-9 _ . : -), por exemplo um UUID novo. Gere uma nova para cada criacao; repita a mesma so ao reenviar exatamente o mesmo pedido.',
};

function inputSchemaFor(uc: UseCaseDefinition): Record<string, unknown> {
  const js = toolSchema(uc.inputSchema, 'input');
  if (!uc.mutation) return js;
  const properties = { ...((js.properties as Record<string, unknown>) || {}), [IDEMPOTENCY_ARG]: IDEMPOTENCY_ARG_SCHEMA };
  const required = Array.isArray(js.required) ? [...(js.required as string[])] : [];
  if (uc.requireIdempotencyKey && !required.includes(IDEMPOTENCY_ARG)) required.push(IDEMPOTENCY_ARG);
  return { ...js, properties, ...(required.length ? { required } : {}) };
}

/** Separa a chave de idempotencia (argumento) dos argumentos do caso de uso (schema strict). */
export function splitIdempotencyArg(args: unknown): { args: unknown; key?: string } {
  if (!args || typeof args !== 'object' || Array.isArray(args) || !(IDEMPOTENCY_ARG in (args as Record<string, unknown>))) return { args };
  const { [IDEMPOTENCY_ARG]: raw, ...rest } = args as Record<string, unknown>;
  return { args: rest, key: typeof raw === 'string' ? raw : String(raw ?? '') };
}

export function describeTool(uc: UseCaseDefinition) {
  return {
    name: uc.toolName,
    title: uc.summary,
    description: `${uc.description} (escopo: ${uc.requiredScope})`,
    inputSchema: inputSchemaFor(uc),
    outputSchema: toolSchema(uc.outputSchema, 'output'),
    annotations: {
      title: uc.summary,
      readOnlyHint: !uc.mutation,
      // Lote 3: commit de operacao perigosa (excluir/mesclar/enviar/emitir/baixar) => destrutivo.
      destructiveHint: uc.dangerous === 'commit',
      idempotentHint: uc.idempotent,
      openWorldHint: false,
    },
  };
}

async function handleMessage(
  msg: unknown,
  auth: AuthContext,
  store: IntegrationStore,
  deps: IntegrationDeps,
  req: IntegrationHttpRequest,
  requestId: string,
  startedAt: number
): Promise<object | null> {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg) || (msg as { jsonrpc?: unknown }).jsonrpc !== '2.0') {
    return rpcError(null, -32600, 'Invalid Request');
  }
  const m = msg as JsonRpcRequest;
  const isNotification = !('id' in m) || m.id === undefined;
  const id: JsonRpcId = isNotification ? null : (m.id as JsonRpcId);
  if (typeof m.method !== 'string') return isNotification ? null : rpcError(id, -32600, 'Invalid Request');
  const params = m.params && typeof m.params === 'object' && !Array.isArray(m.params) ? m.params : {};

  if (isNotification) {
    // notifications/initialized, notifications/cancelled etc.: aceitas sem resposta.
    return null;
  }

  switch (m.method) {
    case 'initialize': {
      const requested = String((params as { protocolVersion?: unknown }).protocolVersion || '');
      const protocolVersion = (MCP_SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
        ? requested
        : MCP_SUPPORTED_PROTOCOL_VERSIONS[0];
      return rpcResult(id, {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: MCP_SERVER_INFO,
        instructions:
          'Servidor MCP do STI-hub: CRM (contatos, empresas, negocios, atividades, pipelines, tarefas, automacao, marketing, insights, saude da base), ' +
          'Chamados SetaDesk (TEC-/FIN-) e ERP (leitura: painel, orcamentos, contratos, OS, vendas, compras, catalogo, cadastros, financeiro, bancos, fiscal; escrita reversivel: orcamentos, contratos, OS, pedidos, catalogo, fornecedores, lancamentos em aberto). ' +
          'Dados respeitam a carteira, os escopos e as alcadas do usuario; chamados mascarados; segredos fiscais nunca expostos. ' +
          'Criacoes exigem o argumento idempotencyKey (um UUID novo por criacao; tambem aceito em _meta["stihub/idempotencyKey"]). Para orcamento: ache a empresa (crm_companies_list) e, se precisar, o catalogo (erp_catalog_list) antes de erp_proposals_create; o orcamento nasce como RASCUNHO no STI-hub. Entregue ao usuario o appUrl da resposta (link interno, com login); o link do cliente e gerado por ele na tela do orcamento. Sem exclusao, merge, envio de e-mail/sequence, emissao de fatura/NF/remessa, baixa/pagamento, aprovacao/aceite, ativacao/disparo de automacao, sincronizacao ou administracao.',
      });
    }
    case 'ping':
      return rpcResult(id, {});
    case 'tools/list':
      return rpcResult(id, { tools: visibleTools(auth).map(describeTool) });
    case 'tools/call': {
      const name = String((params as { name?: unknown }).name || '');
      const rawArgs = (params as { arguments?: unknown }).arguments ?? {};
      const meta = ((params as { _meta?: unknown })._meta || {}) as Record<string, unknown>;
      const uc = findUseCaseByToolName(name);
      // CISO 26/11 (Lote 3, 1): commit perigoso com a flag desligada => 404 OPERATION_DISABLED (fora do tools/list).
      if (uc && useCaseDisabledReason(uc) === 'DANGEROUS_COMMIT' && hasScope(auth as AuthContext, uc.requiredScope)) {
        await audit(store, { requestId, channel: 'mcp', authType: auth.authType, auth, scope: uc.requiredScope, action: `tools/call:${uc.toolName}`, path: req.path, statusCode: 404, ip: req.ip, startedAt, errorCode: 'OPERATION_DISABLED', now: deps.now() });
        return rpcResult(id, { isError: true, content: [{ type: 'text', text: JSON.stringify({ status: 404, code: 'OPERATION_DISABLED', title: 'Execucao de operacoes perigosas desligada nesta instalacao (INTEGRATION_ENABLE_DANGEROUS_COMMITS). So a previa (*_prepare) esta disponivel.' }) }] });
      }
      if (!uc || !visibleTools(auth).includes(uc)) {
        await audit(store, { requestId, channel: 'mcp', authType: auth.authType, auth, action: `tools/call:${name.slice(0, 64) || '?'}`, path: req.path, statusCode: 404, ip: req.ip, startedAt, errorCode: 'TOOL_NOT_FOUND', now: deps.now() });
        return rpcError(id, -32602, `Unknown tool: ${name.slice(0, 64)}`);
      }
      // Leitura: argumentos intactos (o schema strict recusa campo extra). Escrita: a chave pode vir
      // no _meta (stihub/idempotencyKey) ou como argumento idempotencyKey (clientes de chat).
      const split = uc.mutation ? splitIdempotencyArg(rawArgs) : { args: rawArgs };
      const args = split.args;
      let idem: Awaited<ReturnType<typeof beginIdempotency>> = { kind: 'none' };
      if (uc.mutation) {
        const metaKey = typeof meta['stihub/idempotencyKey'] === 'string' ? String(meta['stihub/idempotencyKey']) : undefined;
        const key = metaKey ?? split.key;
        if (uc.requireIdempotencyKey && !key) {
          await audit(store, { requestId, channel: 'mcp', authType: auth.authType, auth, scope: uc.requiredScope, action: `tools/call:${uc.toolName}`, path: req.path, statusCode: 428, ip: req.ip, startedAt, errorCode: 'IDEMPOTENCY_KEY_REQUIRED', now: deps.now() });
          return rpcResult(id, { isError: true, content: [{ type: 'text', text: JSON.stringify({ status: 428, code: 'IDEMPOTENCY_KEY_REQUIRED', title: 'Esta criacao exige o argumento idempotencyKey (ou _meta["stihub/idempotencyKey"]): 8-128 caracteres A-Z a-z 0-9 _ . : -, por exemplo um UUID novo.' }) }] });
        }
        if (key) {
          // Reautoriza (escopo, dono ativo, teto vivo, alcada) ANTES de olhar o cache de replay.
          const pre = await preauthorizeUseCase(uc, auth, deps);
          if (pre && !pre.ok) {
            await audit(store, { requestId, channel: 'mcp', authType: auth.authType, auth, scope: uc.requiredScope, action: `tools/call:${uc.toolName}`, path: req.path, statusCode: pre.status, ip: req.ip, startedAt, errorCode: pre.code, now: deps.now() });
            return rpcResult(id, { isError: true, content: [{ type: 'text', text: JSON.stringify({ status: pre.status, code: pre.code, title: pre.title }) }] });
          }
        }
        idem = await beginIdempotency(store, auth, key, 'MCP', `tools/call:${uc.toolName}`, args, deps);
        if (idem.kind === 'invalid') return rpcError(id, -32602, 'idempotencyKey invalida (8-128 caracteres A-Z a-z 0-9 _ . : -).');
        if (idem.kind === 'conflict') {
          return rpcResult(id, { isError: true, content: [{ type: 'text', text: JSON.stringify({ status: 409, code: idem.code, title: idem.title }) }] });
        }
        if (idem.kind === 'replay') {
          return rpcResult(id, idem.body);
        }
      }
      const r = await executeUseCase(uc, args, auth, deps);
      const result = r.ok
        ? { content: [{ type: 'text', text: JSON.stringify(r.body) }], structuredContent: r.body, isError: false }
        : { content: [{ type: 'text', text: JSON.stringify({ status: r.status, code: r.code, title: r.title, ...(r.extra || {}) }) }], isError: true };
      if (uc.mutation) {
        await finishIdempotency(store, idem, r.status, result, {
          writeAttempted: r.writeAttempted === true,
          failedBody: { isError: true, content: [{ type: 'text', text: JSON.stringify({ status: IDEMPOTENCY_PREVIOUS_FAILED.status, code: IDEMPOTENCY_PREVIOUS_FAILED.code, title: IDEMPOTENCY_PREVIOUS_FAILED.title }) }] },
        });
      }
      await audit(store, {
        requestId,
        channel: 'mcp',
        authType: auth.authType,
        auth,
        scope: uc.requiredScope,
        action: `tools/call:${uc.toolName}`,
        path: req.path,
        statusCode: r.status,
        ip: req.ip,
        startedAt,
        errorCode: r.ok ? null : r.code,
        details: r.ok && r.audit ? { ...r.audit } : null,
        now: deps.now(),
      });
      return rpcResult(id, result);
    }
    default:
      return rpcError(id, -32601, 'Method not found');
  }
}

export async function handleMcp(req: IntegrationHttpRequest, depsIn?: IntegrationDeps): Promise<IntegrationHttpResponse> {
  const deps = depsIn || resolveIntegrationDeps();
  const requestId = newRequestId();
  const startedAt = Date.now();
  const method = req.method.toUpperCase();
  const store = deps.store;
  if (!store) return postgresUnavailable();
  const wwwAuth = { 'WWW-Authenticate': `Bearer resource_metadata="${protectedResourceMetadataUrl(req.origin)}"` };

  if (method !== 'POST') {
    // Stateless: sem stream SSE (GET) e sem sessao para encerrar (DELETE).
    return problem(405, 'METHOD_NOT_ALLOWED', 'Servidor MCP stateless: use POST com JSON-RPC 2.0.', {}, { Allow: 'POST' });
  }

  const authResult = await authenticateBearer(store, req.headers['authorization'], { channel: 'mcp', requestId, ip: req.ip, now: deps.now(), listUsers: () => deps.createDataPort().listUsers() });
  if (!authResult.ok) {
    await audit(store, { requestId, channel: 'mcp', authType: 'none', action: 'mcp:auth', path: req.path, statusCode: authResult.status, ip: req.ip, startedAt, errorCode: authResult.code, now: deps.now() });
    return problem(authResult.status, authResult.code, authResult.title, {}, wwwAuth);
  }
  const auth = authResult.ctx;

  const rate = await checkRateLimit(store, credentialBucket(auth), deps.limits.perCredentialPerMinute, deps.now());
  if (!rate.allowed) {
    await audit(store, { requestId, channel: 'mcp', authType: auth.authType, auth, action: 'mcp:rate_limited', path: req.path, statusCode: 429, ip: req.ip, startedAt, errorCode: 'RATE_LIMITED', now: deps.now() });
    return problem(429, 'RATE_LIMITED', 'Limite de requisicoes excedido. Tente novamente apos Retry-After.', {}, rate.headers);
  }

  const body = req.body;
  if (body === undefined || body === null || typeof body !== 'object') {
    return json(400, rpcError(null, -32700, 'Parse error'), rate.headers);
  }
  const headers = { ...rate.headers, 'X-Request-Id': requestId };
  if (Array.isArray(body)) {
    // MCP 2025-06-18 removeu o batch JSON-RPC; tambem impede contornar o rate-limit por requisicao.
    await audit(store, { requestId, channel: 'mcp', authType: auth.authType, auth, action: 'mcp:batch_rejected', path: req.path, statusCode: 400, ip: req.ip, startedAt, errorCode: 'BATCH_NOT_SUPPORTED', now: deps.now() });
    return json(400, rpcError(null, -32600, 'Invalid Request: batch JSON-RPC nao suportado (MCP 2025-06-18).'), headers);
  }
  const r = await handleMessage(body, auth, store, deps, req, requestId, startedAt);
  return r ? json(200, r, headers) : { status: 202, headers };
}

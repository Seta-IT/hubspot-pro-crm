// STI-hub — Chat interno da equipe: /api/chat-interno/* (sessão MFA do usuário; regras em modules/chat-interno/api).
import type { NextRequest } from 'next/server';
import { jsonAssistente, sessaoAssistente } from '../../assistente/_sessao';
import { origemMutacaoPermitida } from '../../../../modules/assistente/origem';
import { readBodyWithCap } from '../../../lib/bridge-body-limit';
import { handleChatApi, type ChatApiReq } from '../../../../modules/chat-interno/api';
import { getChatStore, LIMITES_CHAT, TIPOS_IMAGEM_INLINE, type AnexoChat } from '../../../../modules/chat-interno/store';
import { carregarDiretorioChat } from '../../../../modules/chat-interno/diretorio';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_BODY = 32_000;

type Ctx = { params: { slug?: string[] } };

/** Lê o corpo binário do upload, parando no teto. null = grande demais. */
async function lerBytesComTeto(req: NextRequest, max: number): Promise<Uint8Array | null> {
  const declarado = Number(req.headers.get('content-length') || '0');
  if (Number.isFinite(declarado) && declarado > max) return null;
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const partes: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel('ARQUIVO_GRANDE').catch(() => undefined);
      return null;
    }
    partes.push(value);
  }
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of partes) {
    out.set(p, pos);
    pos += p.byteLength;
  }
  return out;
}

/**
 * Download do anexo. Só imagens comuns (sem SVG) abrem na própria página; o resto vai como
 * application/octet-stream para download, e o sandbox impede qualquer script no arquivo.
 */
function respostaArquivo(a: AnexoChat & { dados: Uint8Array }): Response {
  const inline = TIPOS_IMAGEM_INLINE.has(a.tipo);
  const nomeAscii = a.nome.replace(/[^\x20-\x7e]+/g, '_').replace(/["\\]/g, '_');
  return new Response(Buffer.from(a.dados), {
    status: 200,
    headers: {
      'Content-Type': inline ? a.tipo : 'application/octet-stream',
      'Content-Length': String(a.dados.byteLength),
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${nomeAscii}"; filename*=UTF-8''${encodeURIComponent(a.nome)}`,
      'Cache-Control': 'private, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    },
  });
}

async function h(req: NextRequest, ctx: Ctx) {
  const s = sessaoAssistente(req);
  if (!s) return jsonAssistente(401, { error: 'Sessão corporativa STI-hub com MFA obrigatória.', code: 'MFA_AUTH_REQUIRED' });
  const method = req.method.toUpperCase() as ChatApiReq['method'];
  let body: unknown = undefined;
  let bin: Uint8Array | undefined;
  const segs = ctx.params?.slug || [];
  if (method !== 'GET') {
    if (!origemMutacaoPermitida(req.headers.get('origin'), new URL(req.url).origin)) return jsonAssistente(403, { error: 'Origem não permitida.', code: 'ORIGEM' });
    const upload = method === 'POST' && segs[0] === 'conversas' && segs[2] === 'anexos';
    if (upload) {
      const lido = await lerBytesComTeto(req, LIMITES_CHAT.maxBytesAnexo);
      if (!lido) return jsonAssistente(413, { error: 'O arquivo passa de 10 MB.', code: 'ARQUIVO_GRANDE' });
      bin = lido;
    } else {
      const capped = await readBodyWithCap(req, MAX_BODY);
      if (!capped.ok) return jsonAssistente(413, { error: 'Mensagem grande demais.', code: 'BODY_TOO_LARGE' });
      try {
        body = capped.text ? JSON.parse(capped.text) : undefined;
      } catch {
        return jsonAssistente(400, { error: 'JSON inválido.', code: 'ENTRADA_INVALIDA' });
      }
    }
  }
  try {
    const out = await handleChatApi(
      { method, segs, query: new URL(req.url).searchParams, body, bin },
      { uid: s.user.uid, name: s.user.name },
      getChatStore(),
      () => carregarDiretorioChat(),
    );
    if (out.arquivo) return respostaArquivo(out.arquivo);
    return jsonAssistente(out.status, out.body);
  } catch (e) {
    console.error('[chat-interno] erro', e instanceof Error ? e.message : 'erro');
    return jsonAssistente(500, { error: 'Erro interno.', code: 'ERRO_INTERNO' });
  }
}

export const GET = h;
export const POST = h;
export const PATCH = h;

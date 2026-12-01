// Rotas públicas isoladas de Formulários Web (embed JS + definição + submit).
// O middleware ainda bloqueia estes caminhos até o CISO liberar a exceção estreita.
import { NextRequest, NextResponse } from 'next/server';
import { resolveTrustedClientIp } from '../../../../../api/client-ip';
import { CrmApiRouter, TRUSTED_INTERNAL_CONTEXT } from '../../../../../api/router';
import { getRepository } from '../../../../../db/repository';
import { handlePublicFormsRequest, publicResponseBody } from '../../../../../modules/web-forms/public-form-routes';
import { readBodyWithCap } from '../../../../lib/bridge-body-limit';
import { PUBLIC_FORM_SUBMIT_MAX_BODY_BYTES } from '../../../../../modules/web-forms/public-form-security';

export const dynamic = 'force-dynamic';
export const revalidate = 0;
export const fetchCache = 'force-no-store';
export const runtime = 'nodejs';

const router = new CrmApiRouter();

function toNext(r: { status: number; headers: Record<string, string>; body: string }): NextResponse {
  return new NextResponse(publicResponseBody(r), { status: r.status, headers: r.headers });
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const method = req.method;
  const pathname = new URL(req.url).pathname;
  let bodyText = '';
  let bodyBytes = 0;
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
    const capped = await readBodyWithCap(req, PUBLIC_FORM_SUBMIT_MAX_BODY_BYTES);
    if (!capped.ok) {
      return NextResponse.json({ error: 'Corpo da requisição acima do limite.', code: 'BODY_TOO_LARGE' }, { status: 413 });
    }
    bodyText = capped.text;
    bodyBytes = Buffer.byteLength(bodyText);
  }
  const r = await handlePublicFormsRequest(
    {
      method,
      pathname,
      origin: req.headers.get('origin') || undefined,
      ip: resolveTrustedClientIp(req.headers),
      bodyText,
      bodyBytes,
    },
    {
      getForm: (id) => getRepository().getWebFormById(id),
      incrementViews: (id) => getRepository().incrementWebFormViews(id),
      submit: async (payload) => {
        const res = await router.dispatch({
          context: TRUSTED_INTERNAL_CONTEXT,
          method: 'POST',
          path: '/api/forms/submit',
          body: payload,
        });
        return { status: res.status, body: res.body };
      },
    }
  );
  return toNext(r);
}

export async function GET(req: NextRequest) {
  return handle(req);
}
export async function POST(req: NextRequest) {
  return handle(req);
}
export async function OPTIONS(req: NextRequest) {
  return handle(req);
}

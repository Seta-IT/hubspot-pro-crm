// ============================================================================
// STI-hub — Assistente: origem aceita nas mutações (conversas, memórias, regras).
// No Cloud Run, req.url chega como http://0.0.0.0:8080 (o TLS termina antes do container), então a
// origem do navegador (https://sti-hub.setatelecom.com.br) nunca batia e todo POST/PATCH voltava 403:
// o histórico da IA não era gravado (18/12). Aceita também STI_HUB_PUBLIC_ORIGIN, como o Chatwoot e a LPU.
// ============================================================================

/** Sem cabeçalho Origin (mesma origem em navegadores antigos) segue; com Origin, só a do próprio STI-hub. */
export function origemMutacaoPermitida(origin: string | null, origemDaRequisicao: string, env: Record<string, string | undefined> = process.env): boolean {
  if (!origin) return true;
  const permitidas = new Set<string>([origemDaRequisicao]);
  try {
    const pub = String(env.STI_HUB_PUBLIC_ORIGIN || '').trim();
    if (pub) permitidas.add(new URL(pub).origin);
  } catch {
    /* env inválido: só a origem da requisição */
  }
  return permitidas.has(origin);
}

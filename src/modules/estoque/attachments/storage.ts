// Camada de armazenamento de fotos/PDFs do Estoque: Cloudflare R2 (decisão do Marcéllo, 09/12/2026).
// LOTE 1: só abstração + configuração por env + validação. Nenhum cliente real, nenhuma chamada de
// rede, nenhum bucket criado. Sem as envs, o storage fica DESLIGADO e o upload de foto responde 503.
// Segredos nunca são devolvidos nem logados: a "view" de configuração só mostra booleanos.

export const ESTOQUE_R2_ENV = {
  accountId: 'ESTOQUE_R2_ACCOUNT_ID',
  bucket: 'ESTOQUE_R2_BUCKET',
  accessKeyId: 'ESTOQUE_R2_ACCESS_KEY_ID',
  secretAccessKey: 'ESTOQUE_R2_SECRET_ACCESS_KEY',
  signedUrlTtlSeconds: 'ESTOQUE_R2_SIGNED_URL_TTL_SECONDS',
} as const;

export interface EstoqueR2Config {
  accountId: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Endpoint S3 do R2 derivado da conta (bucket privado; nunca URL pública). */
  endpoint: string;
  signedUrlTtlSeconds: number;
}

export interface EstoqueStorageConfigView {
  provider: 'cloudflare-r2';
  configured: boolean;
  missing: string[];
  bucketSet: boolean;
  signedUrlTtlSeconds: number;
}

const TTL_DEFAULT = 300;
const TTL_MAX = 600;

export function resolveEstoqueR2Config(env: Record<string, string | undefined> = process.env): { config: EstoqueR2Config | null; view: EstoqueStorageConfigView } {
  const get = (k: string) => String(env[k] ?? '').trim();
  const accountId = get(ESTOQUE_R2_ENV.accountId);
  const bucket = get(ESTOQUE_R2_ENV.bucket);
  const accessKeyId = get(ESTOQUE_R2_ENV.accessKeyId);
  const secretAccessKey = get(ESTOQUE_R2_ENV.secretAccessKey);
  const ttlRaw = Number(get(ESTOQUE_R2_ENV.signedUrlTtlSeconds) || TTL_DEFAULT);
  const signedUrlTtlSeconds = Number.isFinite(ttlRaw) && ttlRaw >= 60 ? Math.min(TTL_MAX, Math.floor(ttlRaw)) : TTL_DEFAULT;
  const missing: string[] = (
    [
      [ESTOQUE_R2_ENV.accountId, accountId],
      [ESTOQUE_R2_ENV.bucket, bucket],
      [ESTOQUE_R2_ENV.accessKeyId, accessKeyId],
      [ESTOQUE_R2_ENV.secretAccessKey, secretAccessKey],
    ] as const
  )
    .filter(([, v]) => !v)
    .map(([k]) => k);
  // Conta R2 = 32 hex; bucket = regras S3 (3-63, minúsculas, dígitos, hífen).
  if (accountId && !/^[a-f0-9]{32}$/.test(accountId)) missing.push(`${ESTOQUE_R2_ENV.accountId} (formato)`);
  if (bucket && !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)) missing.push(`${ESTOQUE_R2_ENV.bucket} (formato)`);
  const configured = missing.length === 0;
  const view: EstoqueStorageConfigView = { provider: 'cloudflare-r2', configured, missing, bucketSet: Boolean(bucket), signedUrlTtlSeconds };
  return {
    config: configured ? { accountId, bucket, accessKeyId, secretAccessKey, endpoint: `https://${accountId}.r2.cloudflarestorage.com`, signedUrlTtlSeconds } : null,
    view,
  };
}

export interface EstoqueObjectStorage {
  readonly enabled: boolean;
  putObject(key: string, bytes: Uint8Array, mime: string): Promise<void>;
  signedGetUrl(key: string): Promise<string>;
}

export class ObjectStorageNotConfiguredError extends Error {
  constructor() {
    super('Armazenamento de fotos/anexos (Cloudflare R2) ainda não configurado.');
  }
}

/** Padrão enquanto o bucket não existe: recusa tudo (sem fallback para disco, Postgres ou terceiros). */
export class DisabledObjectStorage implements EstoqueObjectStorage {
  readonly enabled = false;
  async putObject(): Promise<void> {
    throw new ObjectStorageNotConfiguredError();
  }
  async signedGetUrl(): Promise<string> {
    throw new ObjectStorageNotConfiguredError();
  }
}

/** Cliente real (assinatura S3 v4 para R2) entra no próximo lote, depois do bucket provisionado. */
export function resolveEstoqueObjectStorage(): EstoqueObjectStorage {
  return new DisabledObjectStorage();
}

export const ATTACHMENT_KINDS = [
  'PHOTO_PAINT',
  'PHOTO_DAMAGE',
  'PHOTO_RACK',
  'PHOTO_CABLES',
  'PHOTO_CONSOLE',
  'PHOTO_OTHER',
  'CMD_SHOW_INVENTORY',
  'CMD_SHOW_VERSION',
  'CMD_SHOW_LICENSE',
  'PROFORMA',
  'LI_PDF',
  'OUTRO',
] as const;
export type AttachmentKind = (typeof ATTACHMENT_KINDS)[number];

const MIME_EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };
export const PHOTO_MAX_BYTES = 10 * 1024 * 1024;
export const PDF_MAX_BYTES = 20 * 1024 * 1024;

export function validateBinaryUpload(input: { kind: string; mime: string; sizeBytes: number }): { ok: true; ext: string } | { ok: false; error: string } {
  if (!(ATTACHMENT_KINDS as readonly string[]).includes(input.kind) || input.kind.startsWith('CMD_')) return { ok: false, error: 'Tipo de anexo inválido para arquivo.' };
  const ext = MIME_EXT[input.mime];
  if (!ext) return { ok: false, error: 'Formato não aceito (JPEG, PNG, WEBP ou PDF).' };
  const isPhoto = input.kind.startsWith('PHOTO_');
  if (isPhoto && input.mime === 'application/pdf') return { ok: false, error: 'Foto precisa ser imagem.' };
  const max = input.mime === 'application/pdf' ? PDF_MAX_BYTES : PHOTO_MAX_BYTES;
  if (!Number.isFinite(input.sizeBytes) || input.sizeBytes <= 0 || input.sizeBytes > max) return { ok: false, error: `Arquivo acima de ${max / 1024 / 1024} MB.` };
  return { ok: true, ext };
}

/** Chave no bucket: inventario/<ano>/<unidade>/<tipo>/<uuid>.<ext> (sem dado pessoal, sem nome do arquivo original). */
export function buildAttachmentObjectKey(input: { now: string; unitId: string; kind: AttachmentKind; uuid: string; ext: string }): string {
  const safe = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);
  const year = input.now.slice(0, 4);
  if (!/^\d{4}$/.test(year)) throw new Error('Data inválida para chave do anexo.');
  const unit = safe(input.unitId);
  const uuid = safe(input.uuid);
  if (!unit || !uuid) throw new Error('Identificador inválido para chave do anexo.');
  return `inventario/${year}/${unit}/${input.kind.toLowerCase()}/${uuid}.${safe(input.ext)}`;
}

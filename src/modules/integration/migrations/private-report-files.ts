/**
 * CISO 14/12b (ressalva c): relatorios do backfill de donos (plano.json etc.) trazem nomes e IDs de
 * usuarios e registros. Gravacao SEMPRE com mode 0o600 (so o dono do processo le), inclusive quando o
 * arquivo ja existe (fchmod explicito no descritor: o mode do open so vale na criacao). Symlink no
 * destino e recusado (O_NOFOLLOW), para nao gravar/chmod em outro arquivo.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const PRIVATE_REPORT_FILE_MODE = 0o600;
export const PRIVATE_REPORT_DIR_MODE = 0o700;

export class UnsafeReportDirError extends Error {}

/**
 * Pasta do relatorio sempre 0o700 (CISO 14/12c, baixo 2): chmod explicito mesmo se ja existir.
 * Recusa (fail-closed): pasta pai que e symlink, a propria pasta como symlink ou nao-diretorio, e
 * pastas genericas onde o chmod atingiria mais do que o relatorio (raiz, HOME, diretorio atual).
 */
export function ensurePrivateReportDir(dir: string, opts: { cwd?: string; home?: string } = {}): void {
  const abs = path.resolve(dir);
  const generic = new Set([path.parse(abs).root, path.resolve(opts.home ?? os.homedir()), path.resolve(opts.cwd ?? process.cwd())]);
  if (generic.has(abs)) throw new UnsafeReportDirError(`pasta de saida generica (${abs}): use uma pasta dedicada ao relatorio (--out <pasta-nova>)`);
  const parent = path.dirname(abs);
  const parentStat = lstatOrNull(parent);
  if (parentStat?.isSymbolicLink()) throw new UnsafeReportDirError(`pasta pai da saida e symlink (${parent}): recusado`);
  const own = lstatOrNull(abs);
  if (own?.isSymbolicLink()) throw new UnsafeReportDirError(`pasta de saida e symlink (${abs}): recusado`);
  if (own && !own.isDirectory()) throw new UnsafeReportDirError(`saida existe e nao e pasta (${abs})`);
  fs.mkdirSync(abs, { recursive: true, mode: PRIVATE_REPORT_DIR_MODE });
  // Reconfere depois de criar (pai criado agora ou corrida) e aplica 0o700 sempre.
  if (lstatOrNull(parent)?.isSymbolicLink() || lstatOrNull(abs)?.isSymbolicLink()) throw new UnsafeReportDirError('symlink na pasta de saida: recusado');
  fs.chmodSync(abs, PRIVATE_REPORT_DIR_MODE);
}

function lstatOrNull(p: string): fs.Stats | null {
  try {
    return fs.lstatSync(p);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}

export function writePrivateReportFile(file: string, content: string): void {
  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | (fs.constants.O_NOFOLLOW ?? 0);
  const fd = fs.openSync(file, flags, PRIVATE_REPORT_FILE_MODE);
  try {
    fs.fchmodSync(fd, PRIVATE_REPORT_FILE_MODE);
    fs.writeFileSync(fd, content);
  } finally {
    fs.closeSync(fd);
  }
}

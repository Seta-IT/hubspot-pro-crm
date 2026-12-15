/**
 * CISO 14/12b (ressalva c): relatorios do backfill de donos (plano.json etc.) trazem nomes e IDs de
 * usuarios e registros. Gravacao SEMPRE com mode 0o600 (so o dono do processo le), inclusive quando o
 * arquivo ja existe (fchmod explicito no descritor: o mode do open so vale na criacao). Symlink no
 * destino e recusado (O_NOFOLLOW), para nao gravar/chmod em outro arquivo.
 */
import fs from 'node:fs';

export const PRIVATE_REPORT_FILE_MODE = 0o600;
export const PRIVATE_REPORT_DIR_MODE = 0o700;

/** Cria a pasta do relatorio (0o700). So aplica chmod se a pasta foi criada agora (nunca mexe em pasta alheia). */
export function ensurePrivateReportDir(dir: string): void {
  const created = fs.mkdirSync(dir, { recursive: true, mode: PRIVATE_REPORT_DIR_MODE });
  if (created !== undefined) fs.chmodSync(dir, PRIVATE_REPORT_DIR_MODE);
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

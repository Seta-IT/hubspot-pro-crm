// ============================================================================
// STI-hub — CISO 14/12b (ressalva c): plano.json do backfill de donos gravado com mode 0o600,
// inclusive quando o arquivo ja existe com permissao aberta (chmod explicito).
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensurePrivateReportDir, writePrivateReportFile } from '../src/modules/integration/migrations/private-report-files';

const mode = (p: string) => fs.statSync(p).mode & 0o777;
const isPosix = process.platform !== 'win32';

describe('CISO 14/12b (c): relatorio do backfill com permissao 0o600', () => {
  it('arquivo novo nasce 0o600 (mesmo com umask permissiva) e pasta nova 0o700', { skip: !isPosix }, () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ciso-plano-'));
    const prev = process.umask(0o000);
    try {
      const out = path.join(base, 'api-v1-owners-x');
      ensurePrivateReportDir(out);
      assert.equal(mode(out), 0o700);
      const f = path.join(out, 'plano.json');
      writePrivateReportFile(f, '{"a":1}');
      assert.equal(mode(f), 0o600);
      assert.equal(fs.readFileSync(f, 'utf8'), '{"a":1}');
    } finally {
      process.umask(prev);
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it('arquivo JA existente com 0o644/0o666 vira 0o600 e o conteudo e substituido', { skip: !isPosix }, () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ciso-plano-'));
    try {
      for (const m of [0o644, 0o666, 0o640]) {
        const f = path.join(base, 'plano.json');
        fs.writeFileSync(f, 'conteudo antigo bem mais longo que o novo');
        fs.chmodSync(f, m);
        writePrivateReportFile(f, 'novo');
        assert.equal(mode(f), 0o600, m.toString(8));
        assert.equal(fs.readFileSync(f, 'utf8'), 'novo');
      }
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it('symlink no destino e recusado (nao grava nem muda permissao do alvo)', { skip: !isPosix }, () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ciso-plano-'));
    try {
      const target = path.join(base, 'alvo.txt');
      fs.writeFileSync(target, 'alvo');
      fs.chmodSync(target, 0o644);
      const link = path.join(base, 'plano.json');
      fs.symlinkSync(target, link);
      assert.throws(() => writePrivateReportFile(link, 'x'));
      assert.equal(fs.readFileSync(target, 'utf8'), 'alvo');
      assert.equal(mode(target), 0o644);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it('pasta ja existente (ex.: --out .) nao tem a permissao alterada', { skip: !isPosix }, () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ciso-plano-'));
    try {
      fs.chmodSync(base, 0o755);
      ensurePrivateReportDir(base);
      assert.equal(mode(base), 0o755);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it('estatico: o CLI do backfill grava os relatorios so pelo escritor privado', () => {
    const src = fs.readFileSync('src/modules/integration/migrations/cli-record-owners-backfill.ts', 'utf8');
    assert.doesNotMatch(src, /\bfs\.(writeFileSync|writeFile|appendFileSync|createWriteStream)\b/);
    for (const f of ['plano.json', 'ambiguos-homonimos.json', 'resumo.json']) {
      assert.match(src, new RegExp(`writePrivateReportFile\\(path\\.join\\(out, '${f.replace('.', '\\.')}'\\)`), f);
    }
    assert.match(src, /ensurePrivateReportDir\(out\)/);
  });
});

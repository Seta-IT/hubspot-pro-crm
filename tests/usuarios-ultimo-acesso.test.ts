import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import { describeLastAccess, latestLoginAt } from '../src/app/lib/last-access';
import { CrmRepository } from '../src/db/repository';
import { sealIamRecord } from '../src/db/iam-security';

describe('Configurações > Usuários: coluna Último acesso', () => {
  const now = new Date('2026-12-17T15:00:00.000Z');

  it('formata data e hora no horário de Brasília com texto relativo', () => {
    const r = describeLastAccess('2026-12-17T14:58:00.000Z', now);
    assert.equal(r.never, false);
    assert.equal(r.dateTime, '17/12/2026 11:58');
    assert.equal(r.relative, 'há 2 minutos');
    assert.equal(describeLastAccess('2026-12-17T14:59:40.000Z', now).relative, 'agora há pouco');
    assert.equal(describeLastAccess('2026-12-17T12:00:00.000Z', now).relative, 'há 3 horas');
    assert.equal(describeLastAccess('2026-12-16T14:00:00.000Z', now).relative, 'há 1 dia');
    assert.equal(describeLastAccess('2026-10-01T14:00:00.000Z', now).relative, 'há 2 meses');
    assert.equal(describeLastAccess('2024-12-01T14:00:00.000Z', now).relative, 'há 2 anos');
  });

  it('sem registro mostra "Nunca acessou"', () => {
    for (const v of [null, undefined, '', 'lixo']) {
      const r = describeLastAccess(v as string | null | undefined, now);
      assert.equal(r.never, true);
      assert.equal(r.relative, 'Nunca acessou');
      assert.equal(r.dateTime, '');
    }
  });

  it('latestLoginAt fica com o mais recente e ignora valores inválidos', () => {
    assert.equal(latestLoginAt('2026-12-01T00:00:00.000Z', '2026-12-10T00:00:00.000Z'), '2026-12-10T00:00:00.000Z');
    assert.equal(latestLoginAt('2026-12-10T00:00:00.000Z', '2026-12-01T00:00:00.000Z'), '2026-12-10T00:00:00.000Z');
    assert.equal(latestLoginAt(null, '2026-12-01T00:00:00.000Z'), '2026-12-01T00:00:00.000Z');
    assert.equal(latestLoginAt('2026-12-01T00:00:00.000Z', undefined), '2026-12-01T00:00:00.000Z');
    assert.equal(latestLoginAt(null, 'x'), null);
  });

  it('a tabela de usuários tem a coluna e usa o valor mais recente do navegador', () => {
    const src = readFileSync('src/app/components/StiHubAdminRbacPanel.tsx', 'utf8');
    assert.ok(src.includes('>Último acesso</th>'));
    assert.ok(src.includes('data-testid="user-last-access"'));
    assert.ok(src.includes('describeLastAccess(u.lastLoginAt)'));
    assert.ok(src.includes('latestLoginAt(prev.lastLoginAt, ov.lastLoginAt)'));
  });

  it('o login com 2FA grava lastLoginAt no registro do usuário', () => {
    const src = readFileSync('src/db/repository.ts', 'utf8');
    assert.ok(src.includes('realUserRecord.lastLoginAt = new Date().toISOString();'));
  });

  it('registro selado antigo não volta o último acesso para trás', () => {
    const repo = new CrmRepository();
    const u = repo.getRbacState().users[0];
    assert.ok(u, 'seed com usuário');
    const live = repo.findRbacUserRecord(u.id, u.email)!;
    // Selo emitido quando o último acesso ainda era antigo...
    const seal = sealIamRecord({ ...live, lastLoginAt: '2026-12-01T10:00:00.000Z', jobTitle: 'Cargo novo' });
    // ...e depois o usuário entrou de novo.
    live.lastLoginAt = '2026-12-17T14:00:00.000Z';
    const applied = repo.applySealedIamOverrides([{ iamSeal: seal }]);
    assert.equal(applied, 1);
    const after = repo.findRbacUserRecord(u.id, u.email)!;
    assert.equal(after.jobTitle, 'Cargo novo');
    assert.equal(after.lastLoginAt, '2026-12-17T14:00:00.000Z');
  });

  it('selo mais novo atualiza o último acesso', () => {
    const repo = new CrmRepository();
    const u = repo.getRbacState().users[0];
    const live = repo.findRbacUserRecord(u.id, u.email)!;
    live.lastLoginAt = '2026-12-01T10:00:00.000Z';
    const seal = sealIamRecord({ ...live, lastLoginAt: '2026-12-17T14:00:00.000Z' });
    repo.applySealedIamOverrides([{ iamSeal: seal }]);
    assert.equal(repo.findRbacUserRecord(u.id, u.email)!.lastLoginAt, '2026-12-17T14:00:00.000Z');
  });
});

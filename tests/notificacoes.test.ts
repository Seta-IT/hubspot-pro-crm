// ============================================================================
// STI-hub — Caixa de notificações por usuário (18/12/2026).
// Store (memória), destinatários, menções, API do usuário e os disparos do roteador:
// tarefa/negócio/chamado atribuído, menção em nota e falha que não notifica. Sem rede.
// ============================================================================
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { createInMemoryRepository } from '../src/db/repository';
import { CrmApiRouter } from '../src/api/router';
import { MemoryNotificacoesStore, NOTIFICACOES_MIGRATIONS, setNotificacoesStore } from '../src/modules/notificacoes/store';
import { mencoesNoTexto, resolverDestinatarios, resolverUsuario } from '../src/modules/notificacoes/destinatarios';
import { comFilaDeNotificacoes, enfileirarNotificacao, entregarNotificacoes } from '../src/modules/notificacoes/fila';
import { handleNotificacoesApi } from '../src/modules/notificacoes/api';
import { linkValido, sanearNova } from '../src/modules/notificacoes/tipos';

const USERS = [
  { id: 'usr-ana', name: 'Ana Souza', email: 'ana@seta.test', active: true },
  { id: 'usr-bia', name: 'Beatriz Lima', email: 'bia@seta.test', active: true },
  { id: 'usr-bru', name: 'Bruno Lima', email: 'bruno@seta.test', active: true },
  { id: 'usr-joao', name: 'João Pereira', email: 'joao@seta.test', active: true },
  { id: 'usr-ex', name: 'Ex Funcionario', email: 'ex@seta.test', active: false },
];

describe('notificações — store em memória', () => {
  it('grava, lista do mais novo, conta, marca lida e apaga só do dono', async () => {
    const s = new MemoryNotificacoesStore();
    assert.equal(await s.inserir([
      { para: 'usr-ana', tipo: 'tarefa_atribuida', titulo: 'T1' },
      { para: 'usr-ana', tipo: 'mencao', titulo: 'T2', link: { tipo: 'negocio', id: 'deal-1' } },
      { para: 'usr-bia', tipo: 'mencao', titulo: 'Da Bia' },
    ]), 3);
    const l = await s.listar('usr-ana');
    assert.deepEqual(l.itens.map((n) => n.titulo), ['T2', 'T1']);
    assert.equal(l.naoLidas, 2);
    assert.deepEqual(l.itens[0].link, { tipo: 'negocio', id: 'deal-1' });
    const daBia = (await s.listar('usr-bia')).itens[0];
    assert.equal(await s.marcarLida('usr-ana', daBia.id, true), false, 'não marca a de outro usuário');
    assert.equal(await s.apagar('usr-ana', daBia.id), false, 'não apaga a de outro usuário');
    assert.equal(await s.marcarLida('usr-ana', l.itens[0].id, true), true);
    assert.equal(await s.contarNaoLidas('usr-ana'), 1);
    assert.equal((await s.listar('usr-ana', { filtro: 'nao_lidas' })).itens.length, 1);
    assert.equal(await s.marcarTodasLidas('usr-ana'), 1);
    assert.equal(await s.contarNaoLidas('usr-ana'), 0);
    assert.equal(await s.contarNaoLidas('usr-bia'), 1);
  });

  it('chave repetida não duplica; teto por usuário; linha inválida é ignorada', async () => {
    const s = new MemoryNotificacoesStore();
    assert.equal(await s.inserir([{ para: 'u', tipo: 'proposta_aceita', titulo: 'x', chave: 'k1' }]), 1);
    assert.equal(await s.inserir([{ para: 'u', tipo: 'proposta_aceita', titulo: 'x', chave: 'k1' }]), 0);
    assert.equal(await s.inserir([{ para: 'v', tipo: 'proposta_aceita', titulo: 'x', chave: 'k1' }]), 1, 'mesma chave para outro usuário');
    assert.equal(await s.inserir([{ para: '', tipo: 'mencao', titulo: 'x' }, { para: 'u', tipo: 'xx' as never, titulo: 'x' }, { para: 'u', tipo: 'mencao', titulo: '  ' }]), 0);
    const muitas = Array.from({ length: 510 }, (_, i) => ({ para: 'w', tipo: 'sistema' as const, titulo: `n${i}` }));
    await s.inserir(muitas);
    assert.equal(s.linhas.filter((l) => l.owner === 'w').length, 500);
  });

  it('link só para tipos conhecidos e ids seguros; textos cortados', () => {
    assert.equal(linkValido({ tipo: 'url', id: 'x' }), null);
    assert.equal(linkValido({ tipo: 'negocio', id: 'javascript:alert(1)//<b>' }), null);
    assert.deepEqual(linkValido({ tipo: 'chamado', id: 'tkt-1' }), { tipo: 'chamado', id: 'tkt-1' });
    const n = sanearNova({ para: 'u', tipo: 'mencao', titulo: 'a'.repeat(400), corpo: 'b\n\n'.repeat(500) })!;
    assert.ok(n.titulo.length <= 160 && n.corpo!.length <= 400);
  });

  it('migração cria a tabela, o índice de não lidas e a chave única por usuário', () => {
    const sql = NOTIFICACOES_MIGRATIONS.map((m) => m.sql).join('\n');
    assert.match(sql, /CREATE TABLE IF NOT EXISTS crm_notificacoes/);
    assert.match(sql, /WHERE lida_em IS NULL/);
    assert.match(sql, /UNIQUE INDEX IF NOT EXISTS uidx_crm_notificacoes_chave ON crm_notificacoes \(owner_uid, chave\)/);
  });
});

describe('notificações — destinatários e menções', () => {
  it('resolve por id, e-mail ou nome (sem acento/caixa); inativo e ambíguo não recebem', () => {
    assert.equal(resolverUsuario(USERS, 'usr-bia')?.id, 'usr-bia');
    assert.equal(resolverUsuario(USERS, 'ANA@seta.test')?.id, 'usr-ana');
    assert.equal(resolverUsuario(USERS, 'joao pereira')?.id, 'usr-joao');
    assert.equal(resolverUsuario(USERS, 'Ex Funcionario'), null);
    assert.equal(resolverUsuario([...USERS, { id: 'usr-ana2', name: 'Ana Souza', email: 'ana2@seta.test' }], 'Ana Souza'), null);
    assert.equal(resolverUsuario(USERS, ''), null);
  });

  it('não avisa o próprio autor e não repete', () => {
    assert.deepEqual(resolverDestinatarios(USERS, ['Ana Souza', 'ana@seta.test', 'usr-bia'], { id: 'usr-bia' }), ['usr-ana']);
    assert.deepEqual(resolverDestinatarios(USERS, ['usr-ana'], { email: 'ana@seta.test' }), []);
  });

  it('menções: nome completo, e-mail, primeiro nome único; primeiro nome repetido não', () => {
    assert.deepEqual(mencoesNoTexto(USERS, 'Pode ver, @joao? Obrigado'), ['usr-joao']);
    assert.deepEqual(mencoesNoTexto(USERS, 'cc @Ana Souza e @bia@seta.test'), ['usr-ana', 'usr-bia']);
    assert.deepEqual(mencoesNoTexto(USERS, '@Beatriz Lima'), ['usr-bia']);
    assert.deepEqual(mencoesNoTexto(USERS, 'escreve para contato@ana.com.br'), [], 'e-mail no meio do texto não é menção');
    assert.deepEqual(mencoesNoTexto(USERS, '@Anabela, oi'), [], 'prefixo de outra palavra não conta');
    assert.deepEqual(mencoesNoTexto(USERS, 'sem arroba'), []);
    const doisBrunos = [...USERS, { id: 'usr-bru2', name: 'Bruno Costa', email: 'bc@seta.test', active: true }];
    assert.deepEqual(mencoesNoTexto(doisBrunos, 'oi @bruno'), [], 'primeiro nome ambíguo');
    assert.deepEqual(mencoesNoTexto(doisBrunos, 'oi @bruno costa'), ['usr-bru2']);
  });

  it('fila: entrega só quando a resposta deu certo', async () => {
    const store = new MemoryNotificacoesStore();
    const entregar = (ev: Parameters<typeof entregarNotificacoes>[1]) => entregarNotificacoes(USERS, ev, store).then(() => undefined);
    await comFilaDeNotificacoes(async () => {
      enfileirarNotificacao({ para: ['usr-ana'], tipo: 'sistema', titulo: 'ok' });
      return { status: 200 };
    }, (r) => r.status < 400, entregar);
    await comFilaDeNotificacoes(async () => {
      enfileirarNotificacao({ para: ['usr-ana'], tipo: 'sistema', titulo: 'falhou' });
      return { status: 500 };
    }, (r) => r.status < 400, entregar);
    assert.deepEqual((await store.listar('usr-ana')).itens.map((n) => n.titulo), ['ok']);
    assert.equal(enfileirarNotificacao({ para: ['usr-ana'], tipo: 'sistema', titulo: 'fora' }), false);
  });
});

describe('notificações — API do usuário', () => {
  it('lista, conta, marca, apaga e recusa entradas inválidas', async () => {
    const s = new MemoryNotificacoesStore();
    await s.inserir([{ para: 'usr-ana', tipo: 'mencao', titulo: 'A' }, { para: 'usr-ana', tipo: 'mencao', titulo: 'B' }, { para: 'usr-bia', tipo: 'mencao', titulo: 'C' }]);
    const call = (method: any, segs: string[], body?: unknown, q = '') => handleNotificacoesApi({ method, segs, body, query: new URLSearchParams(q) }, 'usr-ana', s);
    const l = await call('GET', []);
    assert.equal(l.status, 200);
    assert.equal((l.body.data as any[]).length, 2);
    assert.equal(l.body.naoLidas, 2);
    assert.deepEqual((await call('GET', ['contagem'])).body, { naoLidas: 2 });
    const id = (l.body.data as any[])[0].id;
    assert.equal((await call('PATCH', [id], { lida: 'sim' })).status, 400);
    assert.equal((await call('PATCH', [id], { lida: true })).body.naoLidas, 1);
    assert.equal((await call('PATCH', ['ntf-xyz-0000000000'], { lida: true })).status, 404);
    assert.equal((await call('PATCH', ['../../x'], { lida: true })).status, 404);
    assert.equal((await call('DELETE', [id])).status, 200);
    assert.equal((await call('POST', ['lidas'])).body.marcadas, 1);
    assert.equal((await call('GET', ['contagem'])).body.naoLidas, 0);
    assert.equal((await call('POST', [])).status, 405);
    assert.equal((await call('GET', ['contagem', 'x'])).status, 404);
    const bia = (await s.listar('usr-bia')).itens[0];
    assert.equal((await call('DELETE', [bia.id])).status, 404, 'não apaga a de outro usuário');
  });
});

describe('notificações — disparos do roteador', () => {
  let store: MemoryNotificacoesStore;
  beforeEach(() => {
    store = new MemoryNotificacoesStore();
    setNotificacoesStore(store);
  });
  afterEach(() => setNotificacoesStore(null));

  function setup() {
    const repo = createInMemoryRepository();
    const router = new CrmApiRouter(repo);
    const mods = { crm: true, erp: true, chamados: true };
    const mk = (email: string, name: string) => {
      repo.upsertRbacUser({ email, name, roleId: 'SUPER_ADMIN', scope: 'TODOS', enabledModules: ['CRM', 'ERP', 'CHAMADOS'], moduleAccess: mods } as never);
      for (const t0 = Date.now(); Date.now() === t0; );
      const u = repo.findRbacUserRecord('', email)!;
      const token = signStiHubSessionToken({
        uid: u.id, email: u.email, name, roleId: 'SUPER_ADMIN', scope: 'TODOS', enabledModules: ['CRM', 'ERP', 'CHAMADOS'], moduleAccess: mods,
        mfaVerified: true, mfaMethod: 'TOTP_AUTHENTICATOR', iat: Date.now() - 1000, exp: Date.now() + 3_600_000,
      } as Parameters<typeof signStiHubSessionToken>[0]);
      return { u, token };
    };
    const A = mk('ntf.ana@setatelecom.com.br', 'Ana Notifica');
    const B = mk('ntf.bruno@setatelecom.com.br', 'Bruno Notifica');
    const call = (method: string, path: string, token: string, body: Record<string, unknown> = {}) =>
      router.dispatch({ method, path, query: { _fromHttpBridge: '1', _sessionToken: token }, body } as never) as Promise<{ status: number; body: any }>;
    return { repo, A, B, call };
  }

  it('tarefa atribuída a outra pessoa avisa só ela; atribuída a si mesmo não', async () => {
    const { A, B, call } = setup();
    const r = await call('POST', '/api/tasks', A.token, { title: 'Ligar para o cliente', assignedTo: 'Bruno Notifica', dueDate: '2026-12-20' });
    assert.equal(r.status, 201);
    const doB = (await store.listar(B.u.id)).itens;
    assert.equal(doB.length, 1);
    assert.equal(doB[0].tipo, 'tarefa_atribuida');
    assert.match(doB[0].titulo, /Ligar para o cliente/);
    assert.match(doB[0].corpo, /20\/12\/2026/);
    assert.equal(doB[0].atorNome, 'Ana Notifica');
    await call('POST', '/api/tasks', A.token, { title: 'Minha', assignedTo: 'Ana Notifica' });
    assert.equal((await store.listar(A.u.id)).itens.length, 0);
    // Reatribuir para a Ana (pelo Bruno) avisa a Ana; editar sem trocar o responsável não avisa ninguém.
    const id = r.body.data.id;
    await call('PATCH', `/api/tasks/${id}`, B.token, { assignedTo: A.u.email });
    assert.equal((await store.listar(A.u.id)).itens.length, 1);
    await call('PATCH', `/api/tasks/${id}`, B.token, { title: 'Ligar de novo' });
    assert.equal((await store.listar(A.u.id)).itens.length, 1);
  });

  it('pedido recusado não gera notificação', async () => {
    const { B, A, call } = setup();
    const r = await call('POST', '/api/tasks', A.token, { title: '', assignedTo: 'Bruno Notifica' });
    assert.equal(r.status, 400);
    assert.equal((await store.listar(B.u.id)).itens.length, 0);
  });

  it('negócio com outro proprietário avisa o novo dono com link para o negócio', async () => {
    const { repo, A, B, call } = setup();
    const pipe = repo.listPipelines()[0];
    const r = await call('POST', '/api/deals', A.token, { title: 'Locação 40 switches', value: 12000, ownerId: B.u.id, pipelineId: pipe.id, stageId: pipe.stages[0].id });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const n = (await store.listar(B.u.id)).itens[0];
    assert.equal(n?.tipo, 'negocio_atribuido');
    assert.deepEqual(n.link, { tipo: 'negocio', id: r.body.data.id });
    assert.match(n.corpo, /12\.000/);
  });

  it('menção numa nota avisa o mencionado', async () => {
    const { repo, A, B, call } = setup();
    const c = repo.createContact({ firstName: 'Cli', lastName: 'Ente', email: 'cli@ex.test' } as never);
    const r = await call('POST', '/api/timeline', A.token, { type: 'NOTE', title: 'Nota', body: '@Bruno Notifica pode retornar amanhã?', contactId: c.id });
    assert.equal(r.status, 201);
    const n = (await store.listar(B.u.id)).itens[0];
    assert.equal(n?.tipo, 'mencao');
    assert.match(n.titulo, /Ana Notifica mencionou você/);
    assert.deepEqual(n.link, { tipo: 'contato', id: c.id });
  });

  it('chamado atribuído avisa o responsável', async () => {
    const { A, B, call } = setup();
    const r = await call('POST', '/api/tickets', A.token, { subject: 'Link caiu na filial', assignee: 'Bruno Notifica' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const n = (await store.listar(B.u.id)).itens[0];
    assert.equal(n?.tipo, 'chamado_atribuido');
    assert.equal(n.corpo, 'Link caiu na filial');
  });
});

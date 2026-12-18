// Anexos escolhidos pelo usuário nos e-mails de chamados, CRM e ERP (17/12/2026):
// validação (tipo pelo conteúdo, tamanho), gravação ligada ao registro e leitura com o acesso do registro.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { signStiHubSessionToken } from '../src/app/lib/auth';
import { CrmApiRouter } from '../src/api/router';
import { createInMemoryRepository, type CrmRepository } from '../src/db/repository';
import { isLargeBodyRoute } from '../src/app/lib/bridge-body-limit';
import { MemorySentAttachmentStore } from '../src/modules/email/sent-attachments-store';

const HTTP = { _fromHttpBridge: '1' };
const saved: Record<string, string | undefined> = {};

before(() => {
  saved.STI_HUB_SESSION_SECRET = process.env.STI_HUB_SESSION_SECRET;
  process.env.STI_HUB_SESSION_SECRET = process.env.STI_HUB_SESSION_SECRET || 's'.repeat(48);
});
after(() => {
  if (saved.STI_HUB_SESSION_SECRET === undefined) delete process.env.STI_HUB_SESSION_SECRET;
  else process.env.STI_HUB_SESSION_SECRET = saved.STI_HUB_SESSION_SECRET;
});

const tokFor = (repo: CrmRepository, uid = 'usr-seta-01', extra: Record<string, unknown> = {}) => {
  const r = repo.findRbacUserRecord(uid, '')!;
  return signStiHubSessionToken({
    uid: r.id,
    email: r.email,
    name: r.name,
    roleId: r.roleId,
    scope: r.scope,
    enabledModules: ['CRM', 'ERP', 'CHAMADOS'],
    moduleAccess: { crm: true, erp: true, chamados: true },
    mfaVerified: true,
    mfaMethod: 'TOTP_AUTHENTICATOR',
    iat: Date.now() - 1000,
    exp: Date.now() + 3_600_000,
    ...extra,
  } as Parameters<typeof signStiHubSessionToken>[0]);
};

const chamadosOnly = (repo: CrmRepository) =>
  tokFor(repo, 'usr-seta-05', { enabledModules: ['CHAMADOS'], moduleAccess: { crm: false, erp: false, chamados: true } });

const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n');

function setup() {
  const repo = createInMemoryRepository();
  const store = new MemorySentAttachmentStore();
  const router = new CrmApiRouter(repo, { sentAttachmentStore: store });
  const deal = repo.listDeals()[0]!;
  return { repo, store, router, deal };
}

function send(router: CrmApiRouter, token: string, extra: Record<string, unknown>) {
  return router.dispatch({
    method: 'POST',
    path: '/api/communications/send-email',
    query: { ...HTTP, _clientIp: '198.51.100.40', _sessionToken: token },
    body: { to: 'cliente@exemplo.invalid', subject: 'Documentos', body: 'Segue em anexo.', docType: 'PROPOSAL', ...extra },
  });
}

describe('Anexar arquivos no e-mail de chamados e do ERP', () => {
  it('envia o arquivo, guarda ligado ao negócio e devolve na lista e no download', async () => {
    const { repo, router, deal } = setup();
    const token = tokFor(repo);
    const res = await send(router, token, {
      dealId: deal.id,
      userAttachments: [{ filename: 'contrato assinado.pdf', contentType: 'application/pdf', contentBase64: PDF.toString('base64') }],
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const data = (res.body as { data: { userAttachments: Array<{ id: string; filename: string }>; emailHistoryEntry: { attachments: string[] } } }).data;
    assert.equal(data.userAttachments.length, 1);
    assert.equal(data.userAttachments[0]!.filename, 'contrato assinado.pdf');
    assert.ok(data.emailHistoryEntry.attachments.includes('contrato assinado.pdf'));

    const list = await router.dispatch({
      method: 'GET',
      path: '/api/communications/attachments',
      query: { ...HTTP, _sessionToken: token, dealId: deal.id },
      body: {},
    });
    assert.equal(list.status, 200);
    const rows = (list.body as { data: Array<{ id: string; sizeBytes: number }> }).data;
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.sizeBytes, PDF.length);

    const dl = await router.dispatch({
      method: 'GET',
      path: `/api/communications/attachments/${rows[0]!.id}`,
      query: { ...HTTP, _sessionToken: token },
      body: {},
    });
    assert.equal(dl.status, 200);
    assert.equal((dl.body as { data: { contentBase64: string } }).data.contentBase64, PDF.toString('base64'));
  });

  it('quem não tem acesso ao registro não vê nem baixa o arquivo (404, sem revelar)', async () => {
    const { repo, router, deal } = setup();
    const res = await send(router, tokFor(repo), {
      dealId: deal.id,
      userAttachments: [{ filename: 'a.pdf', contentType: 'application/pdf', contentBase64: PDF.toString('base64') }],
    });
    const id = (res.body as { data: { userAttachments: Array<{ id: string }> } }).data.userAttachments[0]!.id;
    const other = chamadosOnly(repo);
    const list = await router.dispatch({ method: 'GET', path: '/api/communications/attachments', query: { ...HTTP, _sessionToken: other, dealId: deal.id }, body: {} });
    assert.deepEqual((list.body as { data: unknown[] }).data, []);
    const dl = await router.dispatch({ method: 'GET', path: `/api/communications/attachments/${id}`, query: { ...HTTP, _sessionToken: other }, body: {} });
    assert.equal(dl.status, 404);
    const anon = await router.dispatch({ method: 'GET', path: `/api/communications/attachments/${id}`, query: { ...HTTP }, body: {} });
    assert.equal(anon.status, 401);
  });

  it('recusa tipo não permitido, conteúdo que não bate com a extensão e arquivo acima de 2,5 MB', async () => {
    const { repo, store, router, deal } = setup();
    const token = tokFor(repo);
    const exe = await send(router, token, {
      dealId: deal.id,
      userAttachments: [{ filename: 'nota.exe', contentType: 'application/octet-stream', contentBase64: Buffer.from('MZ....').toString('base64') }],
    });
    assert.equal(exe.status, 400);
    assert.equal((exe.body as { code: string }).code, 'MAILBOX_ATTACHMENT_TYPE');

    const fakePdf = await send(router, token, {
      dealId: deal.id,
      userAttachments: [{ filename: 'boleto.pdf', contentType: 'application/pdf', contentBase64: Buffer.from('<html><script>x</script></html>').toString('base64') }],
    });
    assert.equal(fakePdf.status, 400);
    assert.equal((fakePdf.body as { code: string }).code, 'MAILBOX_ATTACHMENT_TYPE');

    const big = Buffer.concat([PDF, Buffer.alloc(Math.floor(2.6 * 1024 * 1024), 0x20)]);
    const tooBig = await send(router, token, {
      dealId: deal.id,
      userAttachments: [{ filename: 'grande.pdf', contentType: 'application/pdf', contentBase64: big.toString('base64') }],
    });
    assert.equal(tooBig.status, 400);

    const urlRef = await send(router, token, {
      dealId: deal.id,
      userAttachments: [{ filename: 'x.pdf', url: 'https://exemplo.invalid/x.pdf' }],
    });
    assert.equal(urlRef.status, 400);
    assert.deepEqual(await store.listByLink('dealId', deal.id), []);
  });

  it('a rota de envio aceita corpo maior (anexos em base64) e a loja exige um registro', async () => {
    assert.equal(isLargeBodyRoute('POST', '/api/communications/send-email'), true);
    const store = new MemorySentAttachmentStore();
    const none = await store.save({
      module: 'CRM',
      emailRef: 'x',
      subject: 's',
      sentBy: 'a@b.c',
      links: {},
      files: [{ filename: 'a.pdf', contentType: 'application/pdf', contentBase64: PDF.toString('base64') }],
    });
    assert.equal(none.length, 0);
  });
});

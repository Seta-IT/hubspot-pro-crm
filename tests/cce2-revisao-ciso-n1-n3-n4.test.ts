// Revisão CISO do 1148dc3 (PR #113): N1 respostas fora de ordem na carga de contatos,
// N3 lista parcial como sucesso no assistente e na porta interna, N4 texto do aviso na primeira carga.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createInMemoryRepository } from '../src/db/repository';
import { CrmApiRouter } from '../src/api/router';
import { RouterDataPort } from '../src/modules/integration/data-port';
import { getTool, buscaUniversal, type ApiCaller, type ApiCallRequest } from '../src/modules/assistente/tools';

const src = (p: string) => fs.readFileSync(path.join(__dirname, '..', '..', p), 'utf8');

describe('N1/N4: page.tsx loadContactsInBackground', () => {
  const s = src('src/app/page.tsx');
  const fn = s.slice(s.indexOf('const loadContactsInBackground'), s.indexOf('const refreshCrmListing'));
  it('N1: usa contador de sequência e ignora respostas que não são da chamada mais recente', () => {
    assert.ok(s.includes('const contactsLoadSeq = useRef(0);'));
    assert.ok(fn.includes('const my = ++contactsLoadSeq.current;'));
    const guard = fn.indexOf('if (my !== contactsLoadSeq.current) return false;');
    assert.ok(guard > 0);
    assert.ok(guard < fn.indexOf('if (!pages.ok)'), 'a checagem vem antes de aplicar falha');
    assert.ok(guard < fn.indexOf('setContacts('), 'a checagem vem antes de aplicar sucesso');
  });
  it('N4: na primeira carga o aviso não diz "lista anterior"', () => {
    assert.ok(fn.includes("contactsLoadedOnceRef.current ? 'A lista anterior foi mantida' : 'Os contatos ainda não foram carregados'"));
    assert.ok(!fn.includes("(sem permissão). A lista anterior foi mantida."));
  });
});

const rows = (n: number, from = 0) =>
  Array.from({ length: n }, (_, i) => ({ id: `c${from + i}`, firstName: `Pessoa${from + i}`, lastName: 'Teste', email: `p${from + i}@x.com`, createdAt: '2026-12-01' }));

function apiWith(handler: (r: ApiCallRequest) => { status: number; body: any }): ApiCaller {
  return async (r) => {
    if (r.method === 'GET' && r.path.split('?')[0] === '/api/contacts') return handler(r);
    if (r.path.startsWith('/api/erp/dashboard')) return { status: 200, body: { data: { financeVisible: true } } };
    return { status: 200, body: { data: [] } };
  };
}

function paged(opts: { total: number; failSecond?: boolean; emptySecond?: boolean }) {
  return (r: ApiCallRequest) => {
    const q = new URLSearchParams(r.path.split('?')[1] || '');
    const offset = Number(q.get('offset') || 0);
    const limit = Number(q.get('limit') || 200);
    if (offset > 0 && opts.failSecond) return { status: 500, body: { error: 'falhou' } };
    if (offset > 0 && opts.emptySecond) return { status: 200, body: { data: [], total: opts.total } };
    const n = Math.max(0, Math.min(limit, opts.total - offset));
    return { status: 200, body: { data: rows(n, offset), total: opts.total } };
  };
}

describe('N3: assistente não devolve lista parcial de contatos como sucesso', () => {
  const consultar = getTool('consultar')!;
  it('consultar contatos: todas as páginas => sucesso com o total', async () => {
    const res: any = await consultar.executar({ entidade: 'contatos' } as any, apiWith(paged({ total: 650 })));
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.match(res.mensagem, /650 contatos/);
  });
  it('consultar contatos: página seguinte falha => erro', async () => {
    const res: any = await consultar.executar({ entidade: 'contatos' } as any, apiWith(paged({ total: 650, failSecond: true })));
    assert.equal(res.ok, false, JSON.stringify(res));
  });
  it('consultar contatos: página vazia antes do total => erro', async () => {
    const res: any = await consultar.executar({ entidade: 'contatos' } as any, apiWith(paged({ total: 650, emptySecond: true })));
    assert.equal(res.ok, false, JSON.stringify(res));
  });
  it('busca: página seguinte falha => avisa que não conseguiu consultar Contatos', async () => {
    const ok: any = await buscaUniversal({ termo: 'Pessoa640' } as any, apiWith(paged({ total: 650 })));
    assert.ok(!String(ok.mensagem || '').includes('Não consegui consultar agora: Contatos'), JSON.stringify(ok.mensagem));
    const bad: any = await buscaUniversal({ termo: 'Pessoa640' } as any, apiWith(paged({ total: 650, failSecond: true })));
    assert.match(String(bad.mensagem || ''), /Não consegui consultar agora: Contatos/);
  });
});

describe('N3: porta interna da API v1 não devolve duplicados parciais como sucesso', () => {
  function routerWithDups() {
    const base = createInMemoryRepository();
    const st: any = (base as any).getState();
    const proto = st.contacts[0];
    const extra: any[] = [];
    for (let g = 0; g < 30; g++) {
      extra.push({ ...proto, id: `d-${g}-a`, email: `dup${g}@x.com.br`, phone: null, companyId: null });
      extra.push({ ...proto, id: `d-${g}-b`, email: `dup${g}@x.com.br`, phone: null, companyId: null });
    }
    return new CrmApiRouter(createInMemoryRepository({ ...st, contacts: [...st.contacts, ...extra] }));
  }
  it('leitura completa continua 200', async () => {
    const port = new RouterDataPort(routerWithDups());
    const d = await port.read('/api/data-health/duplicates');
    assert.equal(d.status, 200);
    assert.ok((d.body as any).data.contactDuplicates.length >= 30);
  });
  it('offset além do fim devolve lista vazia, não erro', async () => {
    const port = new RouterDataPort(routerWithDups());
    const d = await port.read('/api/data-health/duplicates', { offset: '100000' });
    assert.equal(d.status, 200);
  });
  it('página vazia antes do total vira erro 502', async () => {
    const router = routerWithDups();
    const orig = router.dispatch.bind(router);
    let calls = 0;
    (router as any).dispatch = async (req: any) => {
      const res: any = await orig(req);
      calls += 1;
      if (calls > 1 && res.body?.data) {
        res.body.data.contactDuplicates = [];
        res.body.data.companyDuplicates = [];
      }
      return res;
    };
    // força mais de uma página: total maior que a primeira página exige simulação; aqui a primeira página já traz tudo,
    // então aumentamos o total informado para obrigar a próxima página.
    (router as any).dispatch = async (req: any) => {
      const res: any = await orig(req);
      calls += 1;
      if (res.body?.data) {
        if (calls === 1) res.body.data.contactDuplicatesTotal = 5000;
        else {
          res.body.data.contactDuplicates = [];
          res.body.data.companyDuplicates = [];
          res.body.data.contactDuplicatesTotal = 5000;
        }
      }
      return res;
    };
    calls = 0;
    const port = new RouterDataPort(router);
    const d = await port.read('/api/data-health/duplicates');
    assert.equal(d.status, 502);
    assert.equal((d.body as any).code, 'INTERNAL_READ_INCOMPLETE');
  });
});

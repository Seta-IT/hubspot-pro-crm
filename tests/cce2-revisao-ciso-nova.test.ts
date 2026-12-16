// Revisão do PR #113 (CISO M1–M3 e Nova): limites padrão nas listas, leituras internas completas,
// falha parcial na carga de contatos.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createInMemoryRepository } from '../src/db/repository';
import { CrmApiRouter, TRUSTED_INTERNAL_CONTEXT, boundedListLimit } from '../src/api/router';
import { RouterDataPort } from '../src/modules/integration/data-port';
import { fetchAllContactPages } from '../src/app/lib/contacts-pages';

const NOW = '2026-12-14T12:00:00.000Z';

function repoWith(nContacts: number, dupGroups = 0) {
  const base = createInMemoryRepository();
  const st: any = (base as any).getState();
  const proto = st.contacts[0];
  const contacts = Array.from({ length: nContacts }, (_, i) => ({
    ...proto,
    id: `cont-rev-${i}`,
    email: `rev${i}@dominio${i}.com.br`,
    firstName: `Rev${i}`,
    lastName: `Sobrenome${i}`,
    phone: null,
    companyId: null,
    createdAt: NOW,
    updatedAt: NOW,
  }));
  // dupGroups pares com e-mail idêntico
  for (let g = 0; g < dupGroups; g++) {
    contacts.push({ ...proto, id: `cont-dup-${g}`, email: `dup${g}@x.com.br`, firstName: `Dup${g}`, lastName: 'X', phone: null, companyId: null, createdAt: NOW, updatedAt: NOW });
  }
  return createInMemoryRepository({ ...st, contacts: [...st.contacts, ...contacts] });
}

const get = (router: CrmApiRouter, p: string) =>
  router.dispatch({ context: TRUSTED_INTERNAL_CONTEXT, method: 'GET', path: p.split('?')[0], query: Object.fromEntries(new URLSearchParams(p.split('?')[1] || '')) } as any);

describe('Revisão CISO M1: limites padrão e teto', () => {
  it('boundedListLimit aplica padrão e teto 500', () => {
    assert.equal(boundedListLimit(undefined, 200), '200');
    assert.equal(boundedListLimit('', 200), '200');
    assert.equal(boundedListLimit('abc', 200), '200');
    assert.equal(boundedListLimit('0', 200), '200');
    assert.equal(boundedListLimit('1000', 200), '500');
    assert.equal(boundedListLimit('50', 200), '50');
  });

  it('GET /api/contacts sem limit devolve no máximo 200; limit acima de 500 é limitado a 500', async () => {
    const repo = repoWith(650);
    const router = new CrmApiRouter(repo);
    const total = repo.listContacts().length;
    assert.ok(total > 600);
    const noLimit = (await get(router, '/api/contacts')).body as any;
    assert.equal(noLimit.data.length, 200);
    assert.equal(noLimit.limit, 200);
    assert.equal(noLimit.total, total);
    const big = (await get(router, '/api/contacts?limit=5000')).body as any;
    assert.equal(big.data.length, 500);
    assert.equal(big.limit, 500);
  });

  it('GET /api/data-health/duplicates sem limit devolve no máximo 200 pares por lista; teto 500', async () => {
    const repo = repoWith(5, 260);
    const router = new CrmApiRouter(repo);
    const noLimit = (await get(router, '/api/data-health/duplicates')).body as any;
    assert.ok(noLimit.data.contactDuplicatesTotal >= 260, String(noLimit.data.contactDuplicatesTotal));
    assert.equal(noLimit.data.contactDuplicates.length, 200);
    assert.equal(noLimit.data.limit, 200);
    const big = (await get(router, '/api/data-health/duplicates?limit=9999')).body as any;
    assert.equal(big.data.contactDuplicates.length, Math.min(500, big.data.contactDuplicatesTotal));
    const page2 = (await get(router, '/api/data-health/duplicates?limit=200&offset=200')).body as any;
    assert.equal(page2.data.contactDuplicates.length, Math.min(200, page2.data.contactDuplicatesTotal - 200));
  });

  it('leitura interna da API v1 sem limit recebe o conjunto completo (contatos e duplicados)', async () => {
    const repo = repoWith(650, 260);
    const router = new CrmApiRouter(repo);
    const port = new RouterDataPort(router);
    // /api/contacts não está na allowlist de leitura da porta da API v1; a leitura interna de contatos é do assistente.
    const d = await port.read('/api/data-health/duplicates');
    const direct = (await get(router, '/api/data-health/duplicates?limit=500')).body as any;
    assert.equal((d.body as any).data.contactDuplicates.length, direct.data.contactDuplicatesTotal);
    assert.ok((d.body as any).data.contactDuplicates.length > 200);
    const lim = await port.read('/api/data-health/duplicates', { limit: '10' });
    assert.equal((lim.body as any).data.contactDuplicates.length, 10);
    // com limit explícito, a leitura interna continua paginada como pedido
  });
});

describe('Revisão CISO M3: carga paginada de contatos não devolve lista parcial como ok', () => {
  const mk = (pages: Array<{ status?: number; body?: unknown; bad?: boolean }>) => {
    let i = 0;
    return (async () => {
      const p = pages[Math.min(i++, pages.length - 1)];
      return {
        ok: (p.status ?? 200) < 400,
        status: p.status ?? 200,
        json: async () => {
          if (p.bad) throw new Error('json inválido');
          return p.body;
        },
      } as any;
    }) as any;
  };
  const rows = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ id: `c${from + i}` }));

  it('todas as páginas: ok', async () => {
    const r = await fetchAllContactPages({}, mk([{ body: { data: rows(500), total: 700 } }, { body: { data: rows(200, 500), total: 700 } }]));
    assert.equal(r.ok, true);
    assert.equal(r.data.length, 700);
  });
  it('JSON inválido: ok:false', async () => {
    const r = await fetchAllContactPages({}, mk([{ body: { data: rows(500), total: 700 } }, { bad: true }]));
    assert.equal(r.ok, false);
  });
  it('página vazia antes do total: ok:false', async () => {
    const r = await fetchAllContactPages({}, mk([{ body: { data: rows(500), total: 700 } }, { body: { data: [], total: 700 } }]));
    assert.equal(r.ok, false);
  });
  it('403: ok:false com status', async () => {
    const r = await fetchAllContactPages({}, mk([{ status: 403 }]));
    assert.equal(r.ok, false);
    assert.equal(r.status, 403);
  });
  it('mais de 200 páginas: ok:false', async () => {
    const r = await fetchAllContactPages({}, mk([{ body: { data: rows(500), total: 10_000_000 } }]));
    assert.equal(r.ok, false);
    assert.equal(r.data.length, 500 * 200);
  });
});

describe('Revisão CISO M2 e Nova: telas', () => {
  const src = (p: string) => fs.readFileSync(path.join(__dirname, '..', '..', p), 'utf8');
  it('page.tsx carrega contatos sem segurar o bootstrap, mantém os já carregados e mostra aviso', () => {
    const s = src('src/app/page.tsx');
    assert.ok(!s.includes('const contactsLoaded = await fetchAllContactPages()'));
    assert.ok(s.includes('void loadContactsInBackground();'));
    assert.ok(s.includes('data-testid="contacts-load-warning"'));
    assert.ok(s.includes('contactsTotal ?? contacts.length'));
    const fn = s.slice(s.indexOf('const loadContactsInBackground'), s.indexOf('const refreshCrmListing'));
    assert.ok(fn.includes('if (!pages.ok)'));
    assert.ok(!/if \(!pages\.ok\)[\s\S]*setContacts\(/.test(fn.split('return false;')[0]));
  });
  it('DataHealthTab mostra carregando/erro em vez de Zero Duplicidades', () => {
    const s = src('src/app/components/DataHealthTab.tsx');
    assert.ok(s.includes('data-testid={duplicatesLoad === \'error\' ? \'duplicates-load-error\' : \'duplicates-loading\'}'));
    assert.ok(s.includes('duplicatesPending ? ('));
  });
  it('ContactsCompaniesTab: sequência, sort=recent, sem contactsListTick, mensagens', () => {
    const s = src('src/app/components/ContactsCompaniesTab.tsx');
    assert.ok(!s.includes('contactsListTick'));
    assert.ok(s.includes("q.set('sort', 'recent')"));
    assert.ok(s.includes('my !== contactsListSeq.current'));
    assert.ok(s.includes('contacts-list-empty'));
    assert.ok(s.includes('contacts-list-loading'));
    assert.ok(!s.includes('contactsListTick, contacts]'));
  });
  it('FormsBuilderTab não mostra "HubSpot" no aviso visível', () => {
    const s = src('src/app/components/FormsBuilderTab.tsx');
    assert.ok(!s.includes('A importação final do HubSpot'));
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import DataHealthTab, { duplicatesTabCounter, DUPLICATES_LOAD_TIMEOUT_MS } from '../src/app/components/DataHealthTab';

const summary = {
  globalHealthScore: 80,
  statusLabel: 'GOOD',
  breakdown: { completenessHealth: 80, validityHealth: 80, deduplicationHealth: 80, freshnessHealth: 80 },
  counts: {
    totalContacts: 10, totalCompanies: 5, totalOpenDeals: 1, duplicateContactsCount: 0, duplicateCompaniesCount: 0,
    incompleteContactsCount: 0, incompleteCompaniesCount: 0, invalidEmailsCount: 0, invalidPhonesCount: 0,
    staleRecordsCount: 0, rottingDealsCount: 0, totalOpenIssues: 0,
  },
  rottingDeals: [],
  recommendations: [],
  staleRecords: [],
  issues: [],
} as never;

const noop = async () => {};
function render(duplicates: Record<string, unknown>): string {
  return renderToStaticMarkup(
    React.createElement(DataHealthTab, {
      summary,
      duplicates: duplicates as never,
      contacts: [],
      companies: [],
      loading: false,
      onRefresh: () => {},
      onMergeDuplicate: noop,
      onAutoClean: async () => null,
      onEnrichEntity: noop,
      onNavigateToContact: () => {},
    })
  );
}

describe('Data Health: aba Pares Duplicados enquanto o cálculo em segundo plano está pendente', () => {
  it('bootstrap com pending mostra "…" no contador e estado de cálculo no conteúdo, sem 0 nem "nenhum par"', () => {
    const html = render({ contactDuplicates: [], companyDuplicates: [], totalDuplicates: 0, deferred: true, pending: true });
    assert.ok(html.includes('Pares Duplicados (…)'), html.match(/Pares Duplicados \([^)]*\)/)?.[0]);
    assert.ok(!html.includes('Pares Duplicados (0)'));
    assert.ok(html.includes('data-testid="duplicates-loading"'));
    assert.ok(html.includes('Calculando pares duplicados…'));
    assert.ok(!html.includes('0 par(es) informado(s)'));
    assert.ok(!html.includes('Zero Duplicidades'));
  });

  it('bootstrap sem pending mantém o total da carga inicial enquanto os pares carregam', () => {
    const html = render({ contactDuplicates: [], companyDuplicates: [], totalDuplicates: 7, deferred: true });
    assert.ok(html.includes('Pares Duplicados (7)'));
    assert.ok(html.includes('Carregando pares duplicados…'));
  });

  it('quando os pares chegam, o contador troca "…" pelo número (inclusive 0 real)', () => {
    const base = { pending: true, bootstrapTotal: 0, deferred: true, plainTotal: 0 };
    assert.equal(duplicatesTabCounter({ ...base, load: 'idle', loadedTotal: null }), '…');
    assert.equal(duplicatesTabCounter({ ...base, load: 'loading', loadedTotal: null }), '…');
    assert.equal(duplicatesTabCounter({ ...base, load: 'ready', loadedTotal: 12 }), 12);
    assert.equal(duplicatesTabCounter({ ...base, load: 'ready', loadedTotal: 0 }), 0);
    assert.equal(duplicatesTabCounter({ ...base, load: 'error', loadedTotal: null }), '!');
  });

  it('sem pending o comportamento anterior continua', () => {
    const base = { pending: false, loadedTotal: null };
    assert.equal(duplicatesTabCounter({ ...base, load: 'loading', bootstrapTotal: 7, deferred: true, plainTotal: 7 }), 7);
    assert.equal(duplicatesTabCounter({ ...base, load: 'ready', bootstrapTotal: 7, deferred: true, loadedTotal: 9, plainTotal: 7 }), 9);
    assert.equal(duplicatesTabCounter({ ...base, load: 'idle', bootstrapTotal: 0, deferred: false, plainTotal: 3 }), 3);
  });

  it('a busca dos pares tem limite de tempo e é cancelada ao sair', () => {
    const s = readFileSync(join(process.cwd(), 'src/app/components/DataHealthTab.tsx'), 'utf8');
    assert.ok(DUPLICATES_LOAD_TIMEOUT_MS > 0 && DUPLICATES_LOAD_TIMEOUT_MS <= 300_000);
    assert.ok(s.includes('setTimeout(() => controller.abort(), DUPLICATES_LOAD_TIMEOUT_MS)'));
    assert.ok(s.includes('signal: controller.signal'));
  });
});

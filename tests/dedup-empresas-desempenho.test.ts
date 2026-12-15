// Auditoria 15/12/2026: detecção de empresas duplicadas com a base de 4,4 mil empresas.
// A versão anterior colocava os ~9,7 milhões de pares de nomes num Set e renormalizava os dois nomes
// a cada par (~2 min por chamada; o bootstrap chamava duas vezes). A versão nova precisa dar
// exatamente o mesmo resultado (pares, ordem, notas, motivos e plano de merge).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Company, Contact, Deal } from '../src/db/types';
import {
  detectDuplicateCompanies,
  detectDuplicateCompaniesNaive,
  jaroWinklerSimilarity,
  levenshteinSimilarity,
  normalizeCompanyNameForComparison,
  normalizeTextForComparison,
  normalizedNameSimilarity,
} from '../src/modules/data-health/deduplication';

function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}
function cnpjFrom(n: number) {
  return String(n).padStart(14, '0').replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
}
const WORDS = ['Seta', 'Telecom', 'Alfa', 'Beta', 'Comércio', 'Serviços', 'Usina', 'Álcool', 'Verde', 'Grupo', 'São', 'Paulo', 'Tech', 'Data', 'Net', 'Ltda', 'S.A.', 'ME', 'Holding', 'Distribuidora', 'Brasil', 'Participações'];
function base(count: number, seed: number) {
  const r = rng(seed);
  const companies: Company[] = [];
  for (let i = 0; i < count; i++) {
    const k = 1 + Math.floor(r() * 4);
    let name = Array.from({ length: k }, () => WORDS[Math.floor(r() * WORDS.length)]).join(' ');
    if (r() < 0.3) name += ' ' + Math.floor(r() * 50);
    if (r() < 0.1) name = name.toUpperCase();
    const cnpj = r() < 0.5 ? null : cnpjFrom((10000000 + Math.floor(r() * (count / 3))) * 1000000 + Math.floor(r() * 3) * 100 + 1);
    const domain = r() < 0.4 ? 'empresa' + Math.floor(r() * (count / 4)) + '.com.br' : r() < 0.1 ? 'gmail.com' : null;
    companies.push({ id: 'c' + i, name: r() < 0.03 ? '' : name, cnpj, domain, updatedAt: '2026-12-01T00:00:00.000Z', createdAt: '2026-11-01T00:00:00.000Z', completenessScore: Math.floor(r() * 100), customProperties: {} } as unknown as Company);
  }
  const contacts = Array.from({ length: count }, (_, i) => ({ id: 'k' + i, companyId: 'c' + Math.floor(r() * count) }) as unknown as Contact);
  const deals = Array.from({ length: Math.floor(count / 3) }, (_, i) => ({ id: 'd' + i, companyId: 'c' + Math.floor(r() * count), value: 100 }) as unknown as Deal);
  return { companies, contacts, deals };
}

describe('Empresas duplicadas: versão rápida = versão anterior', () => {
  it('mesmo resultado, na mesma ordem, em bases sintéticas variadas', () => {
    for (const [n, seed] of [[80, 3], [300, 11], [600, 42]] as Array<[number, number]>) {
      const b = base(n, seed);
      const fast = detectDuplicateCompanies(b.companies, b.contacts, b.deals, []);
      const naive = detectDuplicateCompaniesNaive(b.companies, b.contacts, b.deals, []);
      assert.ok(naive.length > 10, 'a base sintética precisa gerar pares (n=' + n + ')');
      assert.deepEqual(fast, naive, 'n=' + n);
    }
  });

  it('casos de borda: nomes vazios, só sufixo, iguais, acentos e tamanhos diferentes', () => {
    const c = (id: string, name: string, cnpj: string | null = null, domain: string | null = null) =>
      ({ id, name, cnpj, domain, customProperties: {}, updatedAt: 'x', createdAt: 'x' }) as unknown as Company;
    const comps = [
      c('a', ''), c('b', ''), c('c', 'LTDA'), c('d', 'Comércio São José'), c('e', 'Comercio Sao Jose ME'),
      c('f', 'X'), c('g', 'XY'), c('h', 'Seta Telecom'), c('i', 'SETA TELECOM LTDA'), c('j', 'Setta Telecon'),
      c('k', 'Grupo Alfa Beta Distribuidora de Alimentos e Bebidas'), c('l', 'Alfa'), c('m', 'Brasil Participações'),
      c('n', 'Brasil'), c('o', 'A B C', '11.222.333/0001-81'), c('p', 'A B C', '11.222.333/0001-81'),
      c('q', 'Outra', null, 'empresa.com.br'), c('r', 'Diferente', null, 'empresa.com.br'),
    ];
    assert.deepEqual(detectDuplicateCompanies(comps), detectDuplicateCompaniesNaive(comps));
  });

  it('normalizedNameSimilarity = max(Jaro-Winkler, Levenshtein) das funções públicas quando >= 0,85', () => {
    const r = rng(9);
    for (let t = 0; t < 6000; t++) {
      const mk = () => {
        const w = Array.from({ length: 1 + Math.floor(r() * 3) }, () => WORDS[Math.floor(r() * WORDS.length)]).join(' ');
        // erros de digitação: troca/remoção de uma letra
        if (r() < 0.4 && w.length > 3) { const p = Math.floor(r() * w.length); return w.slice(0, p) + (r() < 0.5 ? '' : 'x') + w.slice(p + 1); }
        return w;
      };
      const a = normalizeTextForComparison(normalizeCompanyNameForComparison(mk()));
      const b = normalizeTextForComparison(normalizeCompanyNameForComparison(mk()));
      const expected = Math.max(jaroWinklerSimilarity(a, b), levenshteinSimilarity(a, b));
      const got = normalizedNameSimilarity(a, b);
      if (expected >= 0.85) assert.equal(got, expected, a + ' x ' + b);
      else assert.ok(got < 0.85, a + ' x ' + b);
    }
  });

  it('4.400 empresas com nomes variados ficam bem abaixo do tempo da versão anterior', () => {
    const r = rng(5);
    const syl = ['ka', 'lo', 'mi', 'tre', 'van', 'zu', 'po', 're', 'xi', 'sa', 'du', 'ne', 'fo', 'bri', 'gal'];
    const companies: Company[] = [];
    for (let i = 0; i < 4400; i++) {
      const w = Array.from({ length: 2 + Math.floor(r() * 3) }, () => syl[Math.floor(r() * syl.length)]).join('');
      const tail = Array.from({ length: Math.floor(r() * 3) }, () => WORDS[Math.floor(r() * WORDS.length)]).join(' ');
      companies.push({ id: 'c' + i, name: (w + ' ' + tail).trim(), cnpj: null, domain: null, customProperties: {}, updatedAt: 'x', createdAt: 'x' } as unknown as Company);
    }
    const t0 = Date.now();
    detectDuplicateCompanies(companies);
    const ms = Date.now() - t0;
    // A versão anterior levava ~110 s nesta base; folga larga para máquinas lentas de CI.
    assert.ok(ms < 30000, 'levou ' + ms + ' ms');
  });
});

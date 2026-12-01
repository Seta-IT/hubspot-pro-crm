// ============================================================================
// Busca de endereço por CEP: preenche só campos vazios / da busca anterior
// e aceita CEP de cidade única (sem logradouro, com IBGE).
// ============================================================================
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { applyCepLookup, digitsCep, fetchCepFromViaCep, type CepAddressFields } from '../src/modules/erp/cep-lookup';

const ROOT = path.resolve(__dirname, '..', '..');
const empty = (): CepAddressFields => ({ street: '', district: '', city: '', uf: '', cityIbge: '' });

const jundiai = {
  street: 'Avenida Marginal da Rodovia dos Bandeirantes',
  district: 'Distrito Industrial',
  city: 'Jundiaí',
  uf: 'SP',
  cityIbge: '3525904',
};

describe('digitsCep', () => {
  it('normaliza 13213-008 para 8 dígitos', () => {
    assert.equal(digitsCep('13213-008'), '13213008');
    assert.equal(digitsCep('13213008'), '13213008');
    assert.equal(digitsCep('13213'), '13213');
  });
});

describe('applyCepLookup', () => {
  it('preenche logradouro, bairro, cidade, UF e IBGE quando estão vazios', () => {
    const { next, lastAuto } = applyCepLookup(empty(), jundiai);
    assert.deepEqual(next, jundiai);
    assert.deepEqual(lastAuto, jundiai);
  });

  it('com cidade/UF já preenchidos (cadastro), preenche só o que está vazio — inclusive o IBGE', () => {
    const current = { street: '', district: '', city: 'Jundiaí', uf: 'SP', cityIbge: '' };
    const { next, lastAuto } = applyCepLookup(current, jundiai);
    assert.equal(next.street, jundiai.street);
    assert.equal(next.district, jundiai.district);
    assert.equal(next.city, 'Jundiaí');
    assert.equal(next.uf, 'SP');
    assert.equal(next.cityIbge, '3525904');
    assert.equal(lastAuto.city, undefined);
    assert.equal(lastAuto.uf, undefined);
    assert.equal(lastAuto.cityIbge, '3525904');
  });

  it('não apaga logradouro ou bairro digitados pelo usuário', () => {
    const current = { street: 'Rua do Usuário', district: 'Centro', city: '', uf: '', cityIbge: '' };
    const { next, lastAuto } = applyCepLookup(current, jundiai);
    assert.equal(next.street, 'Rua do Usuário');
    assert.equal(next.district, 'Centro');
    assert.equal(next.city, 'Jundiaí');
    assert.equal(next.uf, 'SP');
    assert.equal(lastAuto.street, undefined);
    assert.equal(lastAuto.district, undefined);
  });

  it('atualiza campos que ainda têm o valor da busca anterior, se o CEP mudar', () => {
    const first = applyCepLookup(empty(), jundiai);
    const other = { street: 'Rua Nova', district: 'Outro', city: 'Campinas', uf: 'SP', cityIbge: '3509502' };
    const second = applyCepLookup(first.next, other, first.lastAuto);
    assert.deepEqual(second.next, other);
  });

  it('CEP de cidade única: sem logradouro/bairro, ainda preenche o IBGE', () => {
    const result = { street: '', district: '', city: 'Jundiaí', uf: 'SP', cityIbge: '3525904' };
    const { next } = applyCepLookup(empty(), result);
    assert.equal(next.street, '');
    assert.equal(next.district, '');
    assert.equal(next.city, 'Jundiaí');
    assert.equal(next.uf, 'SP');
    assert.equal(next.cityIbge, '3525904');
  });
});

describe('fetchCepFromViaCep', () => {
  it('mapeia a resposta do ViaCEP (caso 13213-008) e ignora número/complemento', async () => {
    const fetchImpl = (async () =>
      new Response(
        JSON.stringify({
          cep: '13213-008',
          logradouro: 'Avenida Marginal da Rodovia dos Bandeirantes',
          complemento: 'de 1 ao fim',
          bairro: 'Distrito Industrial',
          localidade: 'Jundiaí',
          uf: 'SP',
          ibge: '3525904',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;
    const result = await fetchCepFromViaCep('13213-008', fetchImpl);
    assert.deepEqual(result, jundiai);
    assert.equal((result as { complement?: string }).complement, undefined);
  });

  it('retorna null para CEP inexistente ou incompleto', async () => {
    assert.equal(await fetchCepFromViaCep('13213'), null);
    const erro = (async () =>
      new Response(JSON.stringify({ erro: true }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
    assert.equal(await fetchCepFromViaCep('00000000', erro), null);
  });
});

describe('NF-e Destinatário — o formulário dispara a busca de CEP', () => {
  it('ProductNfeForm busca CEP no destinatário e nos endereços de entrega/retirada, ao completar 8 dígitos e ao sair do campo', () => {
    const form = fs.readFileSync(path.join(ROOT, 'src/app/components/ProductNfeForm.tsx'), 'utf8');
    assert.match(form, /modules\/erp\/cep-lookup/);
    assert.match(form, /fetchCepFromViaCep/);
    assert.match(form, /function CepField/);
    assert.match(form, /onBlur=/);
    assert.match(form, /void lookup\(/);
    assert.ok((form.match(/<CepField/g) || []).length >= 2, 'destinatário e PlaceFields devem usar CepField');
    assert.match(form, /title="Endereço de entrega"/);
    assert.match(form, /title="Endereço de retirada"/);
  });
});

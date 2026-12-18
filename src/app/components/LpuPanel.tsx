'use client';
// STI-hub — LPU (lista de preços unitários): tela só de leitura, 16/12/2026.
// Dados de GET /api/lpu (recalculada toda semana a partir das propostas e contratos).
import React, { useCallback, useEffect, useState } from 'react';

type Modalidade = 'VENDA' | 'LOCACAO_MENSAL' | 'SERVICO' | 'SPARE_PARTS';

interface Item {
  modalidade: Modalidade;
  chave: string;
  nome: string;
  partNumber: string;
  ocorrencias: number;
  media: number;
  mediana: number;
  minimo: number;
  maximo: number;
  mediaSemOutliers: number;
  outliers: number;
  ocorrencias12m: number;
  mediana12m: number | null;
  ultimoPreco: number;
  ultimaData: string;
  precoReferencia: number;
  precoObservado: number;
  precoSpare: number | null;
  regra: string | null;
  poucasAmostras: boolean;
  fontes: string[];
}

interface Resposta {
  calculo: { calculadoEm: string; janelaInicio: string; recorteInicio: string; linhasUsadas: number; itens: number; origem: string } | null;
  podeRecalcular: boolean;
  total: number;
  itens: Item[];
}

const ROTULO: Record<Modalidade, string> = {
  VENDA: 'Venda',
  LOCACAO_MENSAL: 'Locação mensal',
  SERVICO: 'Serviço',
  SPARE_PARTS: 'Spare Parts',
};

const brl = (n: number | null) => (n === null ? '—' : n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }));
const dataBr = (s: string) => (s ? s.slice(0, 10).split('-').reverse().join('/') : '—');
const POR_PAGINA = 100;

export default function LpuPanel() {
  const [q, setQ] = useState('');
  const [busca, setBusca] = useState('');
  const [modalidade, setModalidade] = useState<'' | Modalidade>('');
  const [confiaveis, setConfiaveis] = useState(false);
  const [offset, setOffset] = useState(0);
  const [dados, setDados] = useState<Resposta | null>(null);
  const [carregando, setCarregando] = useState(false);
  const [erro, setErro] = useState('');
  const [aberto, setAberto] = useState<string | null>(null);

  const carregar = useCallback(async () => {
    setCarregando(true);
    setErro('');
    try {
      const p = new URLSearchParams({ q: busca, modalidade, limit: String(POR_PAGINA), offset: String(offset) });
      if (confiaveis) p.set('confiaveis', '1');
      const r = await fetch(`/api/lpu?${p.toString()}`, { credentials: 'same-origin' });
      const j = await r.json();
      if (!r.ok) throw new Error(j?.error || 'Falha ao carregar a LPU.');
      setDados(j);
    } catch (e: any) {
      setErro(e?.message || 'Falha ao carregar a LPU.');
    } finally {
      setCarregando(false);
    }
  }, [busca, modalidade, confiaveis, offset]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  useEffect(() => {
    const t = setTimeout(() => {
      setOffset(0);
      setBusca(q.trim());
    }, 350);
    return () => clearTimeout(t);
  }, [q]);

  const recalcular = async () => {
    setCarregando(true);
    setErro('');
    try {
      const r = await fetch('/api/lpu', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ acao: 'recalcular' }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j?.error || 'Falha ao recalcular.');
      await carregar();
    } catch (e: any) {
      setErro(e?.message || 'Falha ao recalcular.');
      setCarregando(false);
    }
  };

  const c = dados?.calculo;
  const total = dados?.total || 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">LPU: preços médios dos orçamentos</h2>
          <p className="text-sm text-slate-500">
            Preço de referência = mediana dos últimos 12 meses (com 3 ou mais orçamentos); senão, mediana dos últimos 24 meses. Spare Parts = locação mensal do mesmo item com 45% de desconto.
            {c ? ` Calculada em ${new Date(c.calculadoEm).toLocaleString('pt-BR')} com ${c.linhasUsadas.toLocaleString('pt-BR')} linhas de propostas e contratos desde ${dataBr(c.janelaInicio)}. Recalcula sozinha toda semana.` : ''}
          </p>
        </div>
        {dados?.podeRecalcular && (
          <button type="button" onClick={recalcular} disabled={carregando} className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">
            Recalcular agora
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar por nome ou part number" className="w-72 rounded-md border border-slate-300 px-3 py-1.5 text-sm" />
        <select value={modalidade} onChange={(e) => { setOffset(0); setModalidade(e.target.value as any); }} className="rounded-md border border-slate-300 px-2 py-1.5 text-sm">
          <option value="">Todas as modalidades</option>
          {(Object.keys(ROTULO) as Modalidade[]).map((m) => (
            <option key={m} value={m}>{ROTULO[m]}</option>
          ))}
        </select>
        <label className="flex items-center gap-1.5 text-sm text-slate-600">
          <input type="checkbox" checked={confiaveis} onChange={(e) => { setOffset(0); setConfiaveis(e.target.checked); }} />
          Só itens com 3 ou mais orçamentos
        </label>
        <span className="text-sm text-slate-500">{total.toLocaleString('pt-BR')} itens</span>
      </div>

      {erro && <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{erro}</div>}

      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="min-w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
            <tr>
              <th className="px-3 py-2">Item</th>
              <th className="px-3 py-2">Modalidade</th>
              <th className="px-3 py-2 text-right">Referência</th>
              <th className="px-3 py-2 text-right">Mediana 24m</th>
              <th className="px-3 py-2 text-right">Média</th>
              <th className="px-3 py-2 text-right">Mín – Máx</th>
              <th className="px-3 py-2 text-right">Último</th>
              <th className="px-3 py-2 text-right">Orçamentos</th>
            </tr>
          </thead>
          <tbody>
            {(dados?.itens || []).map((it) => {
              const id = `${it.modalidade}|${it.chave}`;
              return (
                <React.Fragment key={id}>
                  <tr className="cursor-pointer border-t border-slate-100 hover:bg-slate-50" onClick={() => setAberto(aberto === id ? null : id)}>
                    <td className="max-w-md px-3 py-2">
                      <div className="truncate font-medium text-slate-800" title={it.nome}>{it.nome}</div>
                      {it.partNumber && <div className="text-xs text-slate-500">{it.partNumber}</div>}
                    </td>
                    <td className="px-3 py-2 text-slate-600">{ROTULO[it.modalidade]}</td>
                    <td className="px-3 py-2 text-right font-semibold text-slate-900">
                      {brl(it.precoReferencia)}
                      {it.precoSpare !== null && <div className="text-xs font-normal text-slate-500" title="Spare Parts = locação com 45% de desconto">spare: {brl(it.precoSpare)}</div>}
                      {it.regra === 'SPARE_45_LOCACAO' && <div className="text-xs font-normal text-slate-500" title="45% abaixo da referência de locação do mesmo item">regra: locação − 45%</div>}
                    </td>
                    <td className="px-3 py-2 text-right">{brl(it.mediana)}</td>
                    <td className="px-3 py-2 text-right">{brl(it.media)}</td>
                    <td className="px-3 py-2 text-right text-slate-600">{brl(it.minimo)} – {brl(it.maximo)}</td>
                    <td className="px-3 py-2 text-right text-slate-600">{brl(it.ultimoPreco)}<div className="text-xs text-slate-400">{dataBr(it.ultimaData)}</div></td>
                    <td className="px-3 py-2 text-right">
                      {it.ocorrencias}
                      {it.poucasAmostras && <span className="ml-1 rounded bg-amber-100 px-1 text-xs text-amber-800" title="Menos de 3 orçamentos">poucos</span>}
                      {it.outliers > 0 && <span className="ml-1 rounded bg-rose-100 px-1 text-xs text-rose-800" title="Preços fora da curva">{it.outliers} fora da curva</span>}
                    </td>
                  </tr>
                  {aberto === id && (
                    <tr className="bg-slate-50 text-xs text-slate-600">
                      <td colSpan={8} className="px-3 py-2">
                        Últimos 12 meses: {it.ocorrencias12m} orçamento(s), mediana {brl(it.mediana12m)}. Média sem os fora da curva: {brl(it.mediaSemOutliers)}.{it.regra ? ` Mediana dos orçamentos de spare: ${brl(it.precoObservado)}.` : ''} Origens mais recentes: {it.fontes.join(', ') || '—'}.
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
            {!carregando && dados && dados.itens.length === 0 && (
              <tr><td colSpan={8} className="px-3 py-6 text-center text-slate-500">Nenhum item encontrado.</td></tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="flex items-center justify-between text-sm text-slate-600">
        <span>{carregando ? 'Carregando…' : total ? `${offset + 1}–${Math.min(offset + POR_PAGINA, total)} de ${total.toLocaleString('pt-BR')}` : ''}</span>
        <div className="flex gap-2">
          <button type="button" disabled={offset === 0 || carregando} onClick={() => setOffset(Math.max(offset - POR_PAGINA, 0))} className="rounded border border-slate-300 px-2 py-1 disabled:opacity-40">Anterior</button>
          <button type="button" disabled={offset + POR_PAGINA >= total || carregando} onClick={() => setOffset(offset + POR_PAGINA)} className="rounded border border-slate-300 px-2 py-1 disabled:opacity-40">Próxima</button>
        </div>
      </div>
    </div>
  );
}

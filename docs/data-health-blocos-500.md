# Data Health em blocos de 500 (15/12/2026)

Pedido do Marcéllo (11:02 ET): "quando clico em datahealth no ERP a tela trava / datahealth do crm demora demais para carregar, podemos carregar em blocos de 500".

## Causa do travamento
- `DataHealthTab.tsx` chamava `detectProtectedBranchCompanies(companies)` **a cada renderização**, para qualquer escopo (CRM, ERP e Chamados). A conta é O(n²) e, em cada par com CNPJs diferentes, normalizava os dois nomes de novo e calculava Jaro-Winkler e Levenshtein (com matriz 2D).
- Com a base de 15/12 (1.674 empresas, 1.641 com CNPJ), isso dá cerca de 1,4 milhão de pares e **~36 s de CPU** (medidos em Node; no navegador, na thread principal, é igual ou pior), repetidos em cada clique ou mudança de estado. Ao abrir pelo ERP, a tela recebe as mesmas empresas do CRM, por isso também trava.
- No CRM, além disso, a tela baixava **todos** os pares duplicados em laço (9.648 pares de contatos em blocos de 200, ~38 MB) e montava todos os cartões de uma vez.
- O cálculo está no código desde 26/10 (2607a47). Ele piorou com o crescimento da base. **Não vem do painel de pendentes (00073)**: a aba nova só busca 50 itens quando é aberta, e as consultas da fila levam de 0,5 a 10 ms no banco.

## O que mudou
- Pares matriz/filial: saíram do navegador e passaram para `GET /api/data-health/records?kind=PROTECTED_BRANCHES`, com cache no servidor (só recalcula quando muda alguma empresa). O algoritmo dá o mesmo resultado, na mesma ordem, e caiu de ~36 s para ~1,9 s (uma vez, depois vem do cache).
- Listas do CRM em blocos de 500, paginadas no servidor:
  - `GET /api/data-health/records?kind=INCOMPLETE_CONTACTS|INCOMPLETE_COMPANIES|INVALID_CONTACTS|PROTECTED_BRANCHES&limit=500&cursor=<n>` → `{ kind, blockSize, data, total, limit, cursor, nextCursor, hasMore }`. As linhas são enxutas (só os campos que a tela usa). O padrão e o teto são 500. Kind inválido dá 400 `INVALID_FILTER`; cursor inválido dá 400 `INVALID_CURSOR`.
  - `GET /api/data-health/records/counts` → `{ incompleteContacts, incompleteCompanies, invalidContacts }`, para os rótulos das abas.
  - Mesma proteção das duplicidades: sessão com 2FA, módulo CRM e carteira (escopo restrito só vê o que é seu).
- `GET /api/data-health/duplicates`: aceita `kind=contact|company` e `cursor` (sinônimo de `offset`), e devolve `contactNextCursor`/`companyNextCursor`. Sem `limit`, o padrão continua 200 (teto 500).
- Tela: carrega o primeiro bloco quando a aba abre e mostra "Mostrando X de Y" com o botão "Carregar mais 500". No ERP e em Chamados, as listas do CRM não são pedidas. Negócios estagnados (já em memória) aparecem em blocos de 500.
- Pendentes de importação: o tamanho de página padrão e o teto passaram a 500, e a lista não traz mais do banco `properties`, contatos, `related` e o histórico completo (o detalhe `/:id` continua trazendo tudo).

## Banco
Nenhuma mudança de esquema nem de índice. As consultas da fila usam os índices que já existem.

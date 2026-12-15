# Base principal x secundária de empresas (CRM) — 15/12/2026

Decisões do Marcéllo (15/12/2026, 13:33 ET):
1. "Sim, marcar a base pelo vínculo com o ERP."
2. "Sim, no merge fica sempre a empresa ligada ao ERP."
3. "Sim, casar por nome e criar empresa passam a ser só sugestão, com confirmação."
4. "Quem cria o negócio confirma o merge."
5. "Sim, criar o desfazer do merge."

## A) Base
- `getCompanyBase(company)` (src/modules/crm-base/company-base.ts) é a única regra: PRINCIPAL se tem
  `customProperties.gestaoClickClientId` ou id `comp-gc-*`; `customProperties.crmBase = 'PRINCIPAL'` marca a mão;
  o vínculo com o ERP sempre vence. Sem migração de dados.
- Filtro `?base=principal|secundaria|todas` em GET /api/companies e GET /api/companies/list; filtro "Base" na lista
  de Empresas e no seletor de empresa (company-search.ts).

## B) Sugestão com confirmação
- CNPJ/CPF e id continuam casando sozinhos (são exatos). Nome sem CNPJ não casa mais e nenhuma empresa é criada sozinha
  no fluxo proposta -> negócio: o negócio nasce sem empresa e com sugestões (motor CCE-5, CompanyMatchIndex).
- Nunca se sugere candidata com CNPJ diferente; domínio (site/e-mail) é só apoio; a empresa da Seta nunca é candidata.
- Quem cria o negócio escolhe: Unificar / Usar sem unificar / Nenhuma (criar uma nova).
  - ERP: GET /api/erp/proposals/:id/company-suggestions e POST /api/erp/proposals/:id/resolve-company.
  - CRM (Kanban): POST /api/deals com `companyResolution`; empresa secundária escolhida => GET
    /api/companies/suggestions?companyId= sugere a principal correspondente.

### Fluxos automáticos (não casam por nome nem criam empresa em silêncio)
- Sync do GestãoClick (mergeGcCompanies): casa só por id GC e documento. Mesmo nome sem documento conflitante cria a
  empresa do GC marcada com `customProperties.possibleDuplicateIds` (stats.nameMatchesFlagged); a unificação fica para a
  sugestão com confirmação.
- Fluxo proposta -> negócio (criação e reaproveitamento): só id/CNPJ; sem isso, sugestão pendente.
- Ficaram fora desta fase (ainda casam por nome/criam): criação de contato com `companyName`, envios de formulário e o
  Auto-Clean da Saúde da Base (que agora respeita as travas e o "fica a ligada ao ERP").

## C) Merge confirmado
- Fica sempre a ligada ao ERP (troca automática). Bloqueios: CNPJs distintos (422 CONFLICTING_CNPJ_MERGE_BLOCKED),
  Seta comp-gc-5125758 / 09.449.088/0001-06 (422 OWN_COMPANY_MERGE_BLOCKED), duas empresas ligadas a clientes diferentes
  do ERP (422 BOTH_ERP_LINKED_MERGE_BLOCKED), sem CNPJ em algum lado só com confirmMissingCnpj.
- Reaponta contatos, negócios, timeline, chamados, tarefas, follow-ups, formulários, cadências, erp_proposals,
  contratos, faturas, vendas e OS; listas associatedCompanyIds.
- Auditoria MERGE na empresa que ficou: quem, quando, origem (ERP/CRM/DATA_HEALTH/AUTO_CLEAN/API), antes/depois,
  contagem do que foi movido, mergeId e a nota da sugestão.

## D) Desfazer
- A duplicada é arquivada como alias (companyAliases) apontando para a principal; getCompanyById resolve o alias.
- Foto em companyMergeSnapshots (teto 2.000). POST /api/companies/merge/undo { mergeId } (alçada de mesclar ou quem fez
  a unificação com edição de empresas); GET /api/companies/:id/merges alimenta o botão "Desfazer" na página da empresa.
- Auditoria UNMERGE.

## Teto da auditoria
- crmRecordAudit tem teto CRM_RECORD_AUDIT_MAX = 5.000 (não alterado). Merge, desfazer, CREATE e resolve-company gravam
  entradas novas; ao passar do teto, appendCrmRecordAudit corta as mais antigas em silêncio (FIFO, sem erro).

## Revisão CISO + Nova (15/12/2026)
- MERGE na criação do negócio (POST /api/deals companyResolution e POST /api/erp/proposals/:id/resolve-company) só vale
  para um par que o servidor sugere agora (recalculado com a carteira) e que envolve a empresa atual; fora disso exige a
  alçada de mesclar (403 CRM_MERGE_NOT_SUGGESTED).
- Modo tabela: Auto-Clean carrega antes as propostas das empresas candidatas; merge carrega TODAS as propostas das
  empresas (paginação por id, sem LIMIT 500) e o desfazer todas as da foto (lotes de 200 por id).
- canUndo e o desfazer exigem editar empresas. O desfazer só devolve a troca do merge em associatedCompanyIds.
- Notas e sinais de sugestão não contam contatos. Sugestão aceita no ERP grava audit enxuto (UPDATE na empresa).
- Respostas de sugestão trazem canMerge/canCreate; a UI oculta Unificar/Criar para quem não pode.

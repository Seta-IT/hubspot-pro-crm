# CCE-5 — Painel de empresas pendentes do HubSpot (contrato da API)

Pedido do Marcéllo (15/12/2026): "um painel, aonde mostra a empresa HS sem CNPJ e uma sugestão de empresa do ERP já com o mesmo nome ou semelhanças, com aprovação de merge manual, mantendo toda informação e histórico do CRM HS".

Escopo extra (15/12): os 13 negócios do HubSpot gravados sem empresa que precisam de decisão manual (`pendentePainel` / `contatosEmpresasDivergentes`).

Backend: `src/api/hubspot-pending-routes.ts`, `src/modules/data-health/hubspot-pending-*.ts`. Testes: `tests/cce5-*.test.ts`.

## Autenticação e permissões

Igual às outras rotas de CRM (cookie/sessão via bridge):

| Situação | Resposta |
|---|---|
| Sem sessão, ou sessão sem 2FA | 401 `MFA_AUTH_REQUIRED` |
| Perfil sem o módulo CRM | 403 `MODULE_CRM_FORBIDDEN` |
| Carteira restrita (escopo PROPRIOS/EQUIPE e não é admin) | 403 `CRM_HUBSPOT_PENDING_FORBIDDEN`. A fila é da base inteira, como o auto-clean. |
| `POST` sem a alçada de mesclar (`canMergeCrmRecords` / `canMergeRecords`) | 403 `CRM_MERGE_FORBIDDEN` |

- Todas as respostas trazem `Cache-Control: no-store`.
- Erros sempre vêm como `{ error: string, code: string, ...extras }`.

## Tipos

- `kind`: `SEM_CNPJ` | `CNPJ_REPETIDO` | `CONFLITO` | `CNPJ_INVALIDO`
- `status`: `PENDENTE` | `PULADO` | `REJEITADO` | `MESCLADO` | `CRIADO`
- `band` (nota da sugestão): `ALTA` (≥ 85) | `MEDIA` (65–84) | `BAIXA` (45–64). Abaixo de 45 não é sugerido.
- `signals[].type`:
  - `CNPJ`: mesmo CNPJ, 100 pontos.
  - `DOMINIO_SITE`: mesmo domínio, 92; mesmo domínio raiz, 85.
  - `DOMINIO_EMAIL`: e-mail dos contatos aponta para uma única empresa, 80 + 2 por contato, até 90.
  - `NOME`: trigramas do nome normalizado, de 0 a 100.
- Nota final: o maior sinal + 4 pontos por tipo de sinal extra (teto de 100). Até 3 sugestões por pendente.
- Nunca entram como sugestão:
  - empresas com CNPJ diferente do CNPJ do pendente;
  - a própria Seta (09.449.088/0001-06).

## Fila de empresas

### GET `/api/data-health/hubspot-pending`

Query (todos opcionais):

| Parâmetro | Valores | Padrão |
|---|---|---|
| `kind` | `SEM_CNPJ` | `CNPJ_REPETIDO` | `CONFLITO` | `CNPJ_INVALIDO` | todos |
| `status` | um dos status ou `ALL` | `PENDENTE` |
| `hasSuggestion` | `true` | `false` | — |
| `band` | `ALTA` | `MEDIA` | `BAIXA` (banda da melhor sugestão) | — |
| `q` | busca sem acento e sem caixa em nome, domínio, CNPJ (dígitos, mínimo 4), cidade, id do HubSpot e e-mail/nome dos contatos. Todas as palavras precisam aparecer. Máximo de 120 caracteres. | — |
| `sort` | `score` (nota desc, nome) | `name` | `recent` | `score` |
| `limit` | 1–200 | 50 |
| `offset` | ≥ 0 | 0 |

Resposta 200:

```json
{
  "data": [{
    "id": "hsp-16184612419", "hubspotId": "16184612419", "kind": "SEM_CNPJ", "kindReason": "empresa sem CNPJ",
    "status": "PENDENTE", "name": "Arklok", "domain": "arklok.com.br", "phone": "…", "cnpj": null,
    "city": "…", "state": "…", "hubspotOwnerName": "Marcelo Lopes Mira",
    "contactsCount": 19, "dealsCount": 4,
    "historySummary": "Criada no HubSpot em 22/06/2023; 19 contatos; 4 negócios (R$ 784.513,20); última alteração em 30/11/2026.",
    "bestScore": 100, "bestBand": "ALTA",
    "topSuggestion": { "companyId": "comp-gc-13342821", "companyName": "ARKLOK - EQUIPAMENTOS DE INFORMATICA S.A.", "score": 100, "band": "ALTA" },
    "suggestionsCount": 1, "resolution": null, "rowVersion": 1, "updatedAt": "…"
  }],
  "total": 4314, "limit": 50, "offset": 0, "hasMore": true,
  "counts": {
    "total": 4314,
    "byKind": { "SEM_CNPJ": 4250, "CNPJ_REPETIDO": 28, "CONFLITO": 28, "CNPJ_INVALIDO": 8 },
    "byStatus": { "PENDENTE": 4314, "PULADO": 0, "REJEITADO": 0, "MESCLADO": 0, "CRIADO": 0 },
    "withSuggestion": 1638
  }
}
```

Erro 400 `INVALID_FILTER`: valor de `kind`, `status`, `band` ou `sort` inválido.

### GET `/api/data-health/hubspot-pending/summary`

Resposta 200: `{ data: counts }`, com o mesmo formato de `counts` acima.

### GET `/api/data-health/hubspot-pending/:id`

- `id` = `hsp-<idHubSpot>`.
- Recalcula as sugestões contra o estado atual quando o pendente está PENDENTE ou PULADO.

Resposta 200, `data` traz o registro completo:

- Dados da empresa: `id`, `hubspotId`, `kind`, `kindReason`, `status`, `name`, `domain`, `phone`, `cnpj`.
- `address`: `{ street, city, state, zip, country }`.
- Dono no HubSpot: `hubspotOwnerId`, `hubspotOwnerName`.
- `properties`: todas as propriedades do extrato.
- `contacts`: lista de `{ hubspotId, email, name, phone }`. Também `contactHubspotIds` e `dealHubspotIds`.
- `history`:
  - `hubspotCreatedAt`, `hubspotUpdatedAt`, `contactsCount`, `dealsCount`, `dealsAmountTotal`;
  - `deals`: lista de `{ hubspotDealId, name, amount, currency, pipeline, stage, closeDate, createdAt, ownerName }`;
  - `engagements`, `summary`.
- `related`:
  - CNPJ repetido: `{ hubspotIds }` com os outros registros do mesmo CNPJ;
  - conflito: `{ stiCompanies: [{ id, name, cnpj }] }`.
- `suggestions`: lista de `{ companyId, companyName, companyCnpj, companyDomain, companyCity, companyState, score, band, signals: [{ type, points, detail }], requiresMissingCnpjConfirmation, fillPreview }`.
  - `fillPreview` lista os campos que o merge completaria na empresa: `domain`, `city`, `state`, `phone`, `hubspotId`.
- `stiContacts`: lista de `{ hubspotId, hubspotEmail, hubspotName, contactId, ownerName, companyId, companyName, inStiHub }`.
  - Contato com `companyId` de outra empresa não é movido no merge.
- Controle: `resolution`, `rowVersion`, `suggestionsComputedAt`.

Erros:

- 400 `PENDING_ID_INVALID`.
- 404 `PENDING_NOT_FOUND`.

### POST `/api/data-health/hubspot-pending/:id/merge`

Corpo:

```json
{ "targetCompanyId": "comp-gc-13342821", "confirm": true, "confirmMissingCnpj": true, "reason": "Mesma empresa (domínio dos contatos)", "expectedRowVersion": 1 }
```

- `confirm` precisa ser o booleano `true` (todo merge é manual).
- `confirmMissingCnpj` (booleano `true`) é obrigatório quando o pendente ou a empresa não têm CNPJ. Mostre o aviso a partir de `requiresMissingCnpjConfirmation`.
- `reason` é obrigatório, de 3 a 1.000 caracteres.
- `expectedRowVersion` é opcional e recomendado: use o `rowVersion` do detalhe.

O que o merge faz:

- A empresa-alvo mantém CNPJ, nome, dono e os campos já preenchidos.
- Completa só os campos vazios: domínio, cidade, estado, `customProperties.phone` e `customProperties.hubspotId`.
- O registro inteiro do HubSpot vai para `customProperties.hubspotMergedRecords[<idHubSpot>]`, e o id entra em `customProperties.hubspotMergedIds`.
- Liga à empresa os contatos do STI-hub associados no HubSpot que estão sem empresa. Os donos não mudam.
- Cria eventos de timeline na empresa com `metadata.source = 'HUBSPOT'` e ids determinísticos `evt-hsp-<id>-…`:
  - a criação no HubSpot;
  - um evento por negócio do HubSpot (só histórico; não cria negócio);
  - notas e atividades, quando o extrato tiver;
  - o próprio merge.
- Grava a auditoria em `crmRecordAuditLogs`:
  - `action: MERGE`, com ator (nome e e-mail), motivo e `changes` antes/depois;
  - `metadata.source = 'HUBSPOT_PENDING'` e os contatos ligados.

Resposta 200:

- Primeira vez: `{ data: { alreadyApplied: false, pending, company, details: { filledFields, contactsLinked, contactsAlreadyLinked, contactsLinkedElsewhere, contactsNotFound, timelineEventIds, auditId } } }`.
- Repetir a mesma aprovação devolve `alreadyApplied: true` e não duplica nada.

Erros:

| Status | code | Quando |
|---|---|---|
| 400 | `TARGET_REQUIRED` / `REASON_REQUIRED` | falta destino ou motivo |
| 404 | `PENDING_NOT_FOUND` / `TARGET_COMPANY_NOT_FOUND` | |
| 422 | `CONFLICTING_CNPJ_MERGE_BLOCKED` | o pendente tem CNPJ e a empresa tem outro (inclui CNPJ inválido do HubSpot contra CNPJ cadastrado) |
| 422 | `OWN_COMPANY_MERGE_BLOCKED` | o destino é a própria Seta |
| 422 | `CONFIRMATION_REQUIRED` | falta `confirm: true` (`requiresConfirmation: true`) |
| 422 | `MISSING_CNPJ_CONFIRMATION_REQUIRED` | falta `confirmMissingCnpj: true` (`requiresConfirmation`, `pendingCnpj`, `targetCnpj`) |
| 409 | `PENDING_ALREADY_RESOLVED` | já mesclado em outra empresa, criado ou rejeitado (reabra antes) |
| 409 | `HUBSPOT_ALREADY_LINKED_ELSEWHERE` | este id do HubSpot já está em outra empresa (`companyId`) |
| 409 | `PENDING_VERSION_CONFLICT` | outra pessoa alterou o pendente (`rowVersion` atual) |

### POST `/api/data-health/hubspot-pending/:id/create-company`

Corpo:

```json
{ "cnpj": "33.000.167/0001-01", "name": "opcional", "confirm": true, "reason": "Cliente novo", "expectedRowVersion": 1 }
```

- Cria a empresa `comp-hs-<idHubSpot>` com o CNPJ informado e os dados do HubSpot. O dono padrão é Marcelo Lopes Mira.
- Depois faz o mesmo que o merge: contatos, timeline, registro do HubSpot e auditoria (`action: CREATE`).
- Resposta 201 na criação. Repetir devolve 200 com `alreadyApplied: true`.

Erros:

| Status | code | Quando |
|---|---|---|
| 422 | `INVALID_CNPJ` | CNPJ inválido |
| 409 | `CNPJ_ALREADY_EXISTS` | o CNPJ já existe (`existingCompanyId`, `existingCompanyName`): ofereça o merge |
| 422 | `CNPJ_DIFFERS_FROM_HUBSPOT` | o HubSpot tem um CNPJ válido diferente do informado |
| 422 | `OWN_COMPANY_MERGE_BLOCKED` | CNPJ da Seta |
| 422 | `CONFIRMATION_REQUIRED` | falta `confirm: true` |
| 400 | `REASON_REQUIRED` | falta o motivo |
| 409 | `PENDING_ALREADY_RESOLVED` / `HUBSPOT_ALREADY_LINKED_ELSEWHERE` / `PENDING_VERSION_CONFLICT` / `COMPANY_ID_CONFLICT` | |

### POST `/api/data-health/hubspot-pending/:id/reject` · `/skip` · `/reopen`

Corpo: `{ reason, expectedRowVersion? }`. O motivo é obrigatório em `reject` e `reopen` e opcional em `skip`.

Transições:

| Rota | De | Para |
|---|---|---|
| `reject` | PENDENTE ou PULADO | REJEITADO |
| `skip` | PENDENTE | PULADO |
| `reopen` | PULADO ou REJEITADO | PENDENTE |

- Repetir a mesma decisão devolve `alreadyApplied: true`.
- Toda decisão é auditada: `action: UPDATE`, `entityType: COMPANY`, `entityId` = id do pendente, `metadata.source = HUBSPOT_PENDING`.

Resposta 200: `{ data: { alreadyApplied, pending } }`.

Erros:

- 409 `PENDING_INVALID_TRANSITION` / `PENDING_VERSION_CONFLICT`.
- 400 `REASON_REQUIRED`.

## Negócios sem empresa (escopo extra)

### GET `/api/data-health/hubspot-pending-deals`

- Lista os negócios com `customProperties.pendentePainel = true` ou `contatosEmpresasDivergentes = true`. Hoje são 13.
- Com `?includeResolved=true`, a lista inclui também os já resolvidos.

Resposta 200: `{ data: [view], total }`.

Formato de `view`:

```json
{
  "dealId": "deal-hs-14759689138", "title": "Prospecção - Usina Alcool Verde", "value": 0, "status": "OPEN",
  "pipelineId": "pipe-hubspot-vendas", "stageId": "…", "ownerId": "…", "ownerName": "Elaine Silva",
  "hubspotDealId": "14759689138", "companyId": null,
  "reasons": ["EMPRESAS_HUBSPOT_PENDENTES"],
  "hubspotCompanyIdsPendentes": ["17046460052", "17046376870"],
  "contacts": [{ "contactId": "…", "name": "…", "email": "…", "companyId": "…", "companyName": "…" }],
  "candidates": [
    { "source": "EMPRESA_HUBSPOT_NO_STI", "companyId": "comp-hs-17046460052", "companyName": "Usina Alcool Verde", "companyCnpj": "…", "hubspotCompanyId": "17046460052" },
    { "source": "FILA_PENDENTES", "companyId": null, "hubspotCompanyId": "17046376870", "pendingId": "hsp-17046376870", "pendingStatus": "PENDENTE", "pendingName": "Grupo Farias",
      "pendingTopSuggestion": { "companyId": "comp-hs-17046460052", "companyName": "Usina Alcool Verde", "score": 86, "band": "ALTA" } },
    { "source": "EMPRESA_DO_CONTATO", "companyId": "…", "companyName": "…", "contactIds": ["…"] }
  ],
  "resolution": null
}
```

- `reasons`: `EMPRESAS_HUBSPOT_PENDENTES` | `CONTATOS_EM_EMPRESAS_DIVERGENTES`.
- Candidata com `source: FILA_PENDENTES` ainda não existe no STI-hub. A tela pode:
  - abrir o pendente (merge ou criação);
  - ou usar `pendingTopSuggestion.companyId`.

### GET `/api/data-health/hubspot-pending-deals/:dealId`

Resposta: `{ data: view }`. Erro 404 `DEAL_NOT_FOUND`.

### POST `/api/data-health/hubspot-pending-deals/:dealId/assign-company`

Corpo: `{ companyId, confirm: true, reason }`.

- Grava só `companyId` e os marcadores:
  - `pendentePainel`, `contatosEmpresasDivergentes` e `semEmpresa` passam a `false`;
  - `customProperties.painelPendentesResolucao` guarda os marcadores anteriores, quem decidiu, o motivo e se a empresa estava entre as candidatas.
- Valor, MRR/TCV, etapa, status e dono não mudam.
- Auditoria: `entityType: DEAL`, `action: UPDATE`.
- Repetir com a mesma empresa devolve `alreadyApplied: true`.

Erros:

| Status | code |
|---|---|
| 400 | `TARGET_REQUIRED` / `REASON_REQUIRED` / `DEAL_ID_INVALID` |
| 404 | `DEAL_NOT_FOUND` / `TARGET_COMPANY_NOT_FOUND` |
| 422 | `CONFIRMATION_REQUIRED` |
| 409 | `DEAL_NOT_PENDING` (negócio fora do painel) / `DEAL_ALREADY_HAS_COMPANY` |

## Persistência e carga

- Tabela própria `crm_hubspot_pending_companies`, criada por `npm run db:migrate` (`ensureHubspotPendingSchema`) ou na primeira requisição.
  - Colunas: `id`, `hubspot_id` (único), `kind`, `status`, `name`, `search_text` (sem acento), `best_score`, `best_band`, `suggestions_count`, `data jsonb`, `row_version`.
  - Fica fora do `crm_state_v1` e do bootstrap. São cerca de 7,3 MB de JSON para 4.314 linhas.
- Carga:
  - Comando: `node dist/src/modules/data-health/cli-hubspot-pending-queue.js --dir <pasta da importação final> [--state-file …] [--out prévia.json] [--apply]`.
  - Sem `--apply` é só prévia.
  - Com `--apply`, faz upsert e nunca sobrescreve itens MESCLADO, CRIADO ou REJEITADO.
- Sem banco (dev e testes), a fila vive em memória (`MemoryHubspotPendingStore`).

# Integração Chatwoot (etapa 1, 16/12/2026)

Painel do STI-hub dentro da conversa do Chatwoot (`wapp.setatelecom.com.br`) para criar e enviar propostas.

## O que o painel faz

1. Lê a conversa aberta no Chatwoot (evento `appContext` do Dashboard App).
2. Acha o contato no STI-hub pelo e-mail ou pelos 8 últimos dígitos do telefone.
   - Não existe: **cria o contato sozinho** (pedido do Marcéllo) e anota na timeline.
   - Mais de um contato igual: mostra a lista e não cria outro (resolver no Data Health).
3. Empresa do contato:
   - Contato novo e **uma** empresa casa (domínio do e-mail ou nome igual): liga sozinho.
   - Várias empresas casam: o vendedor escolhe e clica em **Vincular**.
   - Nenhuma casa: sugere criar a empresa (nome do Chatwoot ou domínio); só cria depois do **Confirmar e criar**.
4. Lista as propostas da empresa e o botão **Rascunho com IA**, que abre o Assistente já com o pedido montado a partir das mensagens públicas da conversa (sem notas privadas). O rascunho continua passando pelo "Confirmar" do assistente.
5. **Enviar link na conversa**: gera o link do cliente pelo mesmo caminho do botão da tela (`POST /api/erp/proposals/:id/public-link`: alçada, carteira, validade, RASCUNHO → ENVIADA) e posta a mensagem pública na conversa. A timeline do negócio recebe uma nota (sem o link).

## Segurança

- A página `/chatwoot` é só a casca (pública, GET exato) e é a **única** que pode ser emoldurada: `frame-ancestors 'self' <CHATWOOT_BASE_URL>`. O resto continua `X-Frame-Options: SAMEORIGIN`.
- `/api/chatwoot/*` exige a sessão MFA do STI-hub. Funciona no iframe porque `wapp.` e `sti-hub.` são o mesmo site (`setatelecom.com.br`) e o cookie é `SameSite=Lax`.
- Só lê conversas quem tem o mesmo e-mail cadastrado como **agente** na conta do Chatwoot (lista em cache de 5 min).
- As gravações no STI-hub usam a sessão do vendedor e uma lista fixa de rotas (`src/modules/chatwoot/api-caller.ts`). POST só da própria origem. Limite de 30 ações/min por usuário (10 envios/min).
- O token do Chatwoot fica só no servidor (cabeçalho `api_access_token`), nunca em log, resposta ou navegador.

## Configuração

1. Cloud Run `sti-hub` (segredo para o token):
   - `CHATWOOT_BASE_URL=https://wapp.setatelecom.com.br`
   - `CHATWOOT_ACCOUNT_ID=<número da conta>` (aparece na URL do Chatwoot: `/app/accounts/<n>/...`)
   - `CHATWOOT_API_TOKEN=<token>` (Chatwoot > Perfil > Token de acesso de um administrador ou de um bot)
2. Chatwoot > Configurações > Integrações > **Dashboard Apps** > Adicionar:
   - Nome: `STI-hub`
   - URL: `https://sti-hub.setatelecom.com.br/chatwoot`
3. Cada vendedor precisa ter o mesmo e-mail no STI-hub e no Chatwoot.

Sem as três variáveis as rotas respondem 503 e o painel avisa.

## Limites conhecidos

- A mensagem aparece no Chatwoot como enviada pelo dono do token (não pelo vendedor). Etapa 2: token por agente ou Agent Bot.
- Contato só é criado quando alguém abre a conversa com o painel. Etapa 2: webhook do Chatwoot (`conversation_created`/`message_created`) para criar e registrar a conversa na timeline sem abrir o painel.

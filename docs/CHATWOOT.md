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

# Chatwoot + Desk Service (17/12/2026)

Pedido do Marcelo: as conversas de suporte e financeiro do Chatwoot ficam conectadas ao Desk Service.

## O que acontece

- **Conversa vira chamado** no pipeline TEC ou FIN, na fila da regra (caixa ou etiqueta do Chatwoot):
  - automático, quando a conversa casa uma regra e o cliente já escreveu (`CHATWOOT_DESK_AUTO=on`, padrão);
  - ou pelo botão **Abrir chamado** no painel do STI-hub dentro da conversa (escolhe Suporte/Financeiro e a fila).
- **Mensagens da conversa entram no chamado** (uma vez cada, pelo id da mensagem):
  - cliente → resposta pública do cliente (tira de "Aguardando cliente" ou "Resolvido" para "Em andamento");
  - agente no Chatwoot → resposta pública do agente; nota privada → nota interna;
  - atividade do Chatwoot (atribuição, resolvida…) → nota interna "Chatwoot: …".
- **Resposta pública no Desk vai para a conversa** (no lugar do e-mail), assinada: `— Ana, Seta Telecom (chamado TEC-12)`. O eco que o Chatwoot devolve pelo webhook é reconhecido e não duplica.
- **Chamado resolvido ou fechado no Desk resolve a conversa** no Chatwoot. Resolver só no Chatwoot não fecha o chamado.
- Chamado fechado ou na lixeira: se o cliente volta a escrever, a conversa ganha um chamado **novo** (a lixeira nunca é reaberta em silêncio, como na entrada de e-mail).
- O painel mostra o chamado da conversa (número, status, fila e link `/?chamado=<id>` que abre o chamado no STI-hub).

## Configuração

1. Cloud Run `sti-hub`:
   - `CHATWOOT_WEBHOOK_TOKEN=<segredo de 24+ caracteres>` (Secret Manager). Sem ele o webhook responde 503.
   - `CHATWOOT_DESK_ROUTES` (opcional). Regras separadas por `;`, etiqueta vence caixa:
     - `inbox:3=TEC` caixa 3 inteira é suporte (fila padrão Suporte N1 - RMA)
     - `inbox:5=FIN/Faturamento` caixa com fila definida
     - `label:boleto=FIN/2ª Via de Boleto`
     - Sem a variável: `label:suporte=TEC; label:financeiro=FIN`.
   - `CHATWOOT_DESK_AUTO=off` para abrir chamado só pelo botão do painel.
2. Chatwoot > Configurações > Integrações > **Webhooks** > Adicionar:
   - URL: `https://sti-hub.setatelecom.com.br/api/chatwoot/webhook?token=<CHATWOOT_WEBHOOK_TOKEN>`
   - Eventos: Conversa criada, Conversa atualizada, Status da conversa alterado, Mensagem criada.

## Segurança

- `/api/chatwoot/webhook` é público só em `POST` exato; o token é conferido em tempo constante.
- Do corpo do webhook só saem o evento e o número da conversa. Caixa, etiquetas, contato e mensagens são relidos na API do Chatwoot com o token do servidor (um corpo forjado não inventa mensagem nem escolhe fila).
- Uma transação por evento com trava por conversa (dois webhooks juntos não abrem dois chamados).
- O bloco do chamado no painel exige agente do Chatwoot (mesmo e-mail) **e** o módulo Chamados.
- Log sem conteúdo de conversa (só número do chamado e contagem).

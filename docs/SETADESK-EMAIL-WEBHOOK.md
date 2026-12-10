# SetaDesk: chamado no instante em que o e-mail chega (webhook do Microsoft Graph)

Status: implementado atrás da flag `SETADESK_EMAIL_WEBHOOK_ENABLED`, **desligada por padrão**. Com a flag
desligada, nada muda: o webhook responde 404, a renovação responde `{ enabled: false }` e o poll de 10 min
segue exatamente como antes. O poll **continua como reserva** mesmo com o webhook ligado.

## Plano (como funciona)

1. **Assinatura**: uma assinatura do Graph por caixa (`suporte-sti@`, `financeiro-sti@`) em
   `users/{caixa}/mailFolders('inbox')/messages`, `changeType: created`, `clientState` secreto e
   `lifecycleNotificationUrl` = a mesma URL do webhook. Validade 6 dias (o Graph aceita até 10080 min).
2. **Renovação diária**: `GET /api/tickets/email-intake/subscriptions/renew` (OIDC do Cloud Scheduler, como o poll).
   Cria quando não há assinatura, venceu ou a URL mudou; renova (PATCH) quando faltam menos de 5 dias; recria se o
   Graph devolver 404. Grava `subscriptionId` e validade em `setadesk_mail_subscriptions` (nunca o `clientState`).
   Responde 502 se alguma caixa falhar (o Scheduler registra a falha).
3. **Webhook**: `POST /api/tickets/email-intake/webhook` (rota pública, credencial = `clientState`):
   - validação (`?validationToken=`): 200 `text/plain` com o token (ASCII curto, `nosniff`);
   - notificação: `clientState` conferido em tempo constante (SHA-256 + `timingSafeEqual`) em **todas** as
     entradas do lote; qualquer erro => 401 com corpo fixo `{"error":"unauthorized"}`, sem eco, sem banco, sem
     processar. Corpo malformado => 400. Corpo > 256 KiB => 413;
   - clientState certo => **202 em até ~1,5 s** (configurável, máx. 2,5 s) e dispara o **mesmo delta do poll**
     (`runSetaDeskEmailIntake` com `onlyMailboxes`) para a caixa da assinatura. A caixa vem do banco (pelo
     `subscriptionId`), nunca do payload, e precisa continuar na lista autorizada (lista fixa de produção);
   - **idempotência**: a deduplicação por Message-ID (índice único) continua valendo; aviso repetido só reexecuta o delta;
   - **sem paralelismo**: trava por caixa (`crm_distributed_locks`, TTL 180 s) usada também pelo poll quando a flag
     está ligada. Trava ocupada => marca "pendente" e o dono faz mais uma rodada (máx. 3 por aviso);
   - ciclo de vida: `missed` roda o delta; `subscriptionRemoved` vence a assinatura (a renovação recria);
     `reauthorizationRequired` renova na hora.
4. **Logs**: só contagens e códigos (`SETADESK_EMAIL_WEBHOOK`); nunca clientState, token, e-mail, assunto ou corpo.

## Migração (aditiva e idempotente)

`0009_email_webhook` (renumerada pelo CISO: a `0007` é a lixeira, `0007_ticket_trash`, e a `0008` é do CRM, `0008_crm_won_workflow_and_deal_chat`; SQL em `src/db/migrations/0009_setadesk_email_webhook.sql`): `CREATE TABLE IF NOT EXISTS setadesk_mail_subscriptions` + um índice único. **CISO 10/12:
atrás de flag.** O runner automático (primeiro acesso ao SetaDesk) só aplica a 0009 com `SETADESK_EMAIL_WEBHOOK_ENABLED` e a entrada de e-mail ligadas; com a flag desligada o app não toca na
tabela e a migração fica pendente, sem registro. Para aplicar antes de ligar: `npm run db:migrate:setadesk` (aplica também as migrações atrás de flag), com aprovação separada. Não altera nem apaga nada.

## O que o CISO precisa fazer (em ordem)

1. **Liberações de código** (arquivos protegidos; patch pronto e testado: `docs/setadesk-email-webhook-ciso-middleware.patch`,
   `git apply`). Só `src/middleware.ts`, duas linhas:
   - em `isPublicStiHubPath`, dentro do bloco `upper` (logo após o webhook do Resend):
     `if (upper === 'POST' && clean === '/api/tickets/email-intake/webhook') return true;`
   - em `isCronGetPath` (lista de GETs de cron do Edge): `pathname === '/api/tickets/email-intake/subscriptions/renew' ||`
   - `src/app/lib/auth.ts` e `src/app/api/_bridge.ts`: **nada** (as duas rotas são arquivos próprios e não passam pelo bridge).
   - A trava de origem não precisa mudar: pelo Worker o cabeçalho `X-STI-Origin-Auth` já vai. **Só se** o job do Scheduler apontar
     direto para o `run.app` (sem Worker), incluir o caminho de renovação em `isOriginLockCronPath` (`src/app/lib/origin-lock.ts`).
   - Os testes `COM a liberação` de `tests/setadesk-email-webhook.test.ts` ficam "skipped" até o patch entrar e passam depois.
2. **Segredo clientState**: criar no Secret Manager (ex.: `sti-hub-setadesk-email-webhook-client-state`) um valor aleatório de
   32 a 128 caracteres `[A-Za-z0-9._~-]` (ex.: `openssl rand -hex 32`) e mapear no Cloud Run como `SETADESK_EMAIL_WEBHOOK_CLIENT_STATE`.
   Trocar o segredo = recriar as assinaturas (o Graph não permite alterar o clientState em PATCH).
3. **Variáveis do Cloud Run**: `SETADESK_EMAIL_WEBHOOK_PUBLIC_ORIGIN=https://sti-hub.setatelecom.com.br` (ou reaproveitar
   `STI_HUB_PUBLIC_ORIGIN`, que já existe) e, por último, `SETADESK_EMAIL_WEBHOOK_ENABLED=true`. Opcional: `SETADESK_EMAIL_WEBHOOK_WAIT_MS`.
   Já exigidas e existentes: `SETADESK_EMAIL_INTAKE_ENABLED=true`, certificado Graph, `SETADESK_EMAIL_INTAKE_MAILBOXES`.
4. **Cloud Run**: recomendado CPU sempre alocada (`--no-cpu-throttling`) para o processamento continuar depois do 202
   (ver riscos). Sem isso o poll de 10 min recolhe o que sobrar.
5. **Cloudflare**: conferir que o Worker repassa `POST /api/tickets/email-intake/webhook` com query e `Content-Type` intactos
   (testado hoje com curl: o POST chega ao app) e criar regra de WAF que **pule** Bot Fight/desafio/rate limit só para
   `POST` nesse caminho exato (os IPs da Microsoft podem ser desafiados). Não bloquear por país.
6. **Job do Cloud Scheduler** (não criado por este PR; não está no `jobs.yaml` para o `apply.sh` não criá-lo antes da hora):
   ```
   gcloud scheduler jobs create http sti-hub-tickets-email-webhook-renew \
     --project=sti-hub-seta --location=southamerica-east1 \
     --schedule="0 9 * * *" --time-zone=UTC \
     --uri=https://sti-hub.setatelecom.com.br/api/tickets/email-intake/subscriptions/renew \
     --http-method=GET \
     --oidc-service-account-email=$CRON_OIDC_SERVICE_ACCOUNT \
     --oidc-token-audience=https://sti-hub.setatelecom.com.br
   ```
   Disparar uma vez à mão logo depois de ligar a flag (cria as assinaturas; o Graph valida o webhook na hora).
7. **Entra/Exchange**: nenhuma permissão nova (Mail.Read de aplicação já existe). Confirmar no teste que o RBAC for Applications
   escopado às duas caixas aceita criar assinaturas (se vier `ErrorAccessDenied`, ver riscos).
8. **Verificar**: resposta da renovação (`CREATED`), linhas em `setadesk_mail_subscriptions`, e-mail de teste virando TEC-/FIN- em segundos,
   logs `SETADESK_EMAIL_WEBHOOK` (`notifications`, `done`, `failed`).

## Reverter

`SETADESK_EMAIL_WEBHOOK_ENABLED` desligada: o webhook passa a responder 404 e o Graph desiste das assinaturas por conta própria
(elas expiram em até 6 dias; nada é processado). O poll segue normal. Não é preciso mexer no banco.

## Riscos conhecidos

- **CPU do Cloud Run depois do 202**: sem CPU sempre alocada, o trabalho que passar do orçamento (~1,5 s) pode ficar lento ou parar; o poll recolhe.
- **Delta atrasado**: o delta do Graph pode ainda não listar a mensagem no instante do aviso; o poll de 10 min recolhe (não há segunda tentativa automática).
- **Janela do debounce**: aviso que chegar enquanto o *poll* roda (o poll não consome o "pendente") pode esperar o próximo poll.
- **RBAC for Applications**: não verificado se assinaturas respeitam o escopo por caixa; precisa do teste real. Falhando, o poll segue sozinho.
- **Rota pública nova**: custo de uma chamada inválida = ler até 256 KiB e comparar hashes (sem banco, sem Graph); recomenda-se limite de taxa no Cloudflare.
- **Latência/falhas**: o Graph reenvia aviso não respondido e pode desativar assinatura com muita falha ou lentidão; por isso o 202 rápido. O evento `subscriptionRemoved` é tratado (a renovação diária recria).
- **Leitura do `crm_state_v1`**: o webhook lê contatos/empresas do `crm_state_v1` (cache de 60 s por instância) para o vínculo do solicitante, igual ao poll.

## Parecer CISO (01/12)

- Liberação do middleware **aplicada** neste branch (as 2 linhas do patch, sem outras rotas). Testes "COM a liberação" passam.
- Endurecimento: CSP `default-src 'none'; sandbox` nas respostas do webhook; caixa precisa estar também em
  `SETADESK_EMAIL_INTAKE_MAILBOXES` (não só na lista fixa); aviso com `tenantId` diferente de `SETADESK_GRAPH_TENANT_ID` é ignorado;
  `clientState` com menos de 10 caracteres distintos é recusado (fail-closed).
- A renovação passa pela trava de origem (não está em `isOriginLockCronPath`): o job do Scheduler **tem** de usar o domínio do Worker.

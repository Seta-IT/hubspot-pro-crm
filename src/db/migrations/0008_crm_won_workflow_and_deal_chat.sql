-- ============================================================================
-- STI HUB CRM 0008 - Workflow de negócio ganho + chat interno do negócio
-- (pedido do Marcéllo em 02/12/2026; substitui a lista "Negócios Fechados" do ClickUp)
--
-- ADITIVA e IDEMPOTENTE: só cria tabelas e índices novos (IF NOT EXISTS). Não altera nem apaga
-- nenhuma tabela existente. Reexecutar é seguro.
--
-- NÃO É APLICADA PELO APP. Diferente das migrações do SetaDesk, o código NÃO roda este DDL:
-- enquanto ela não for aplicada manualmente (depois da revisão do CISO e do "sim" do Marcéllo),
-- as rotas /api/deals/:id/won-workflow e /api/deals/:id/chat respondem 503
-- "migração pendente" e a aprovação de propostas segue funcionando normalmente.
--
-- Reversão (manual, só se necessário; APAGA os fluxos, mensagens e eventos gravados):
--   DROP TABLE IF EXISTS crm_won_workflow_notifications, crm_deal_events, crm_deal_messages,
--     crm_won_workflow_tasks, crm_won_workflows;
-- ============================================================================

CREATE TABLE IF NOT EXISTS crm_won_workflows (
  id          TEXT PRIMARY KEY,
  deal_id     TEXT NOT NULL,
  proposal_id TEXT NOT NULL,
  stage       TEXT NOT NULL,
  version     INTEGER NOT NULL DEFAULT 1,
  data        JSONB NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Um fluxo por negócio (aprovação repetida não duplica).
CREATE UNIQUE INDEX IF NOT EXISTS crm_won_workflows_deal_uidx ON crm_won_workflows (deal_id);
CREATE INDEX IF NOT EXISTS crm_won_workflows_stage_idx ON crm_won_workflows (stage);

CREATE TABLE IF NOT EXISTS crm_won_workflow_tasks (
  id          TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL REFERENCES crm_won_workflows (id) ON DELETE CASCADE,
  deal_id     TEXT NOT NULL,
  data        JSONB NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS crm_won_workflow_tasks_wf_idx ON crm_won_workflow_tasks (workflow_id);

-- Chat interno do negócio (autor sempre da sessão).
CREATE TABLE IF NOT EXISTS crm_deal_messages (
  id          TEXT PRIMARY KEY,
  deal_id     TEXT NOT NULL,
  workflow_id TEXT,
  author_id   TEXT,
  author_name TEXT NOT NULL,
  data        JSONB NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS crm_deal_messages_deal_idx ON crm_deal_messages (deal_id, created_at DESC);

-- Eventos automáticos (etapa, tarefa, campos) da linha do tempo.
CREATE TABLE IF NOT EXISTS crm_deal_events (
  id          TEXT PRIMARY KEY,
  deal_id     TEXT NOT NULL,
  workflow_id TEXT,
  type        TEXT NOT NULL,
  data        JSONB NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS crm_deal_events_deal_idx ON crm_deal_events (deal_id, created_at DESC);

-- Fila de avisos (Slack desligado: ficam SKIPPED até o canal/plugin existir).
CREATE TABLE IF NOT EXISTS crm_won_workflow_notifications (
  id          TEXT PRIMARY KEY,
  deal_id     TEXT NOT NULL,
  workflow_id TEXT,
  kind        TEXT NOT NULL,
  status      TEXT NOT NULL,
  data        JSONB NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at     TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS crm_won_workflow_notifications_status_idx ON crm_won_workflow_notifications (status, created_at);

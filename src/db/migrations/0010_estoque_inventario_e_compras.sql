-- ============================================================================
-- STI HUB ERP 0010 - Módulo "Estoque" (lote 1): ficha por unidade (inv_*), pedidos de compra
-- com workflow e Licenças de Importação (LI). Decisões do Marcéllo em 09/12/2026: área dentro do
-- ERP com módulo separado (src/modules/estoque, /api/estoque/*), cotação ANTES da aprovação dele,
-- fotos/anexos no Cloudflare R2 (aqui só metadados; nenhum binário no Postgres).
--
-- ADITIVA e IDEMPOTENTE: só cria tabelas e índices novos (IF NOT EXISTS). Não altera nem apaga
-- nenhuma tabela existente (crm_kv_store / erp.catalog continuam intactos). Reexecutar é seguro.
-- Número 0010 porque 0009 já foi usado em outra branch (0009_setadesk_email_webhook.sql).
--
-- NÃO É APLICADA PELO APP. Igual à 0008: o código não roda este DDL. Enquanto ela não for aplicada
-- manualmente (depois da revisão do CISO e do "sim" do Marcéllo), as rotas /api/estoque/*
-- respondem 503 "migração pendente" quando o Postgres está ligado.
--
-- Campos técnicos (serial, PID, versão de IOS/firmware, licença) da unidade só são gravados pelo
-- parser das saídas de comando (inv_parsed_facts); a API recusa edição manual desses campos.
--
-- Reversão (manual, só se necessário; APAGA fichas, anexos, pedidos e LIs gravados):
--   DROP TABLE IF EXISTS inv_purchase_notifications, inv_purchase_events, inv_purchase_messages,
--     inv_purchase_workflow_tasks, inv_import_license_items, inv_import_licenses, inv_quotes,
--     inv_purchase_items, inv_purchase_workflows, inv_status_log, inv_parsed_facts,
--     inv_attachments, inv_inspections, inv_kit_rules, inv_unit_components, inv_units;
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Ficha por unidade física (um equipamento = uma linha)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS inv_units (
  id              TEXT PRIMARY KEY,
  sku             TEXT NOT NULL,                 -- FK lógica: erp.catalog[].gestaoClickCode
  family          TEXT NOT NULL,                 -- SWITCH | SERVER | AP | FIREWALL | ROUTER | SFP | MODULE | PSU | OUTRO
  status          TEXT NOT NULL,                 -- RECEBIDO | EM_INSPECAO | EM_TESTE | PRONTO | EM_REPARO | LOCADO | BAIXADO
  status_since    TIMESTAMPTZ NOT NULL DEFAULT now(),
  origin_type     TEXT NOT NULL,                 -- COMPRA | IMPORTACAO | DEVOLUCAO_CLIENTE
  -- Somente parser (nunca digitado à mão):
  serial_number   TEXT,
  pid             TEXT,
  vid             TEXT,
  os_version      TEXT,
  license_level   TEXT,
  -- Vínculos de origem
  purchase_workflow_id TEXT,
  nfe_key         TEXT,
  di_number       TEXT,
  contract_id     TEXT,
  service_order_id TEXT,
  version         INTEGER NOT NULL DEFAULT 1,
  data            JSONB NOT NULL,                -- objeto completo (location, assetTag, condição, notas...)
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Serial único por PID (o mesmo serial pode existir em fabricantes diferentes).
CREATE UNIQUE INDEX IF NOT EXISTS inv_units_pid_serial_uidx ON inv_units (pid, serial_number)
  WHERE serial_number IS NOT NULL AND pid IS NOT NULL;
CREATE INDEX IF NOT EXISTS inv_units_status_idx ON inv_units (status);
CREATE INDEX IF NOT EXISTS inv_units_sku_idx ON inv_units (sku);
CREATE INDEX IF NOT EXISTS inv_units_family_idx ON inv_units (family);

-- O que está instalado/acompanha a unidade (fonte, NM, SFP, stack, rack, cabo...).
CREATE TABLE IF NOT EXISTS inv_unit_components (
  id               TEXT PRIMARY KEY,
  unit_id          TEXT NOT NULL REFERENCES inv_units (id) ON DELETE CASCADE,
  component_sku    TEXT,
  component_pid    TEXT,
  component_serial TEXT,
  slot_name        TEXT,
  required         BOOLEAN NOT NULL DEFAULT false,
  present          BOOLEAN NOT NULL DEFAULT true,
  source           TEXT NOT NULL,              -- INVENTORY_PARSE | INSPECAO
  data             JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS inv_unit_components_unit_idx ON inv_unit_components (unit_id);

-- Kit padrão por família/modelo (evolução de assistente_regras_acessorios; sem carga de dados aqui).
CREATE TABLE IF NOT EXISTS inv_kit_rules (
  id                  TEXT PRIMARY KEY,
  family_pattern      TEXT NOT NULL,
  category            TEXT NOT NULL,           -- PSU | UPLINK | STACK | RACK | SFP | LICENCA | RAID | NIC | TRILHO | CABO | OUTRO
  component_pattern   TEXT NOT NULL,
  required_for_rental BOOLEAN NOT NULL DEFAULT false,
  required_for_sale   BOOLEAN NOT NULL DEFAULT false,
  min_qty             INTEGER NOT NULL DEFAULT 1,
  exclude_pattern     TEXT,
  note                TEXT,
  active              BOOLEAN NOT NULL DEFAULT true,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Inspeção com checklist (pintura, avarias, rack mount, cabos de força, cabo console).
CREATE TABLE IF NOT EXISTS inv_inspections (
  id                     TEXT PRIMARY KEY,
  unit_id                TEXT NOT NULL REFERENCES inv_units (id) ON DELETE CASCADE,
  inspected_by           TEXT NOT NULL,
  inspected_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  paint_ok               BOOLEAN,
  damage_level           TEXT,                 -- NENHUM | LEVE | GRAVE
  damage_notes           TEXT,
  rack_mount_included    BOOLEAN,
  rack_mount_model       TEXT,
  power_cords_qty        INTEGER,
  console_cable_included BOOLEAN,
  verdict                TEXT,                 -- APROVADO | REPROVADO | REPARO
  data                   JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS inv_inspections_unit_idx ON inv_inspections (unit_id, inspected_at DESC);

-- Anexos: fotos/PDF ficam no R2 (storage_key); saídas de show (texto já higienizado) em content_text.
CREATE TABLE IF NOT EXISTS inv_attachments (
  id             TEXT PRIMARY KEY,
  unit_id        TEXT REFERENCES inv_units (id) ON DELETE CASCADE,
  inspection_id  TEXT REFERENCES inv_inspections (id) ON DELETE SET NULL,
  purchase_workflow_id TEXT,
  kind           TEXT NOT NULL,                -- PHOTO_* | CMD_SHOW_INVENTORY | CMD_SHOW_VERSION | CMD_SHOW_LICENSE | PROFORMA | LI_PDF | OUTRO
  storage_key    TEXT,                         -- chave no bucket R2 privado (nunca URL pública)
  mime           TEXT,
  size_bytes     INTEGER,
  sha256         TEXT NOT NULL,
  content_text   TEXT,                         -- só para CMD_* (linhas com password/secret/community removidas)
  uploaded_by    TEXT NOT NULL,
  uploaded_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  parsed_at      TIMESTAMPTZ,
  parser_version TEXT,
  parse_status   TEXT                          -- OK | PARSE_FALHOU | PARCIAL
);
CREATE INDEX IF NOT EXISTS inv_attachments_unit_idx ON inv_attachments (unit_id, uploaded_at DESC);

-- Fatos extraídos pelo parser (não editáveis à mão).
CREATE TABLE IF NOT EXISTS inv_parsed_facts (
  id            TEXT PRIMARY KEY,
  attachment_id TEXT NOT NULL REFERENCES inv_attachments (id) ON DELETE CASCADE,
  unit_id       TEXT REFERENCES inv_units (id) ON DELETE CASCADE,
  fact_type     TEXT NOT NULL,                 -- SERIAL | PID | VID | OS_VERSION | IMAGE | LICENSE | MODULE | PSU | UPTIME | MODEL
  value         TEXT NOT NULL,
  raw_line      TEXT NOT NULL,
  confidence    TEXT NOT NULL,                 -- ALTA | SUSPEITO
  data          JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS inv_parsed_facts_unit_idx ON inv_parsed_facts (unit_id, fact_type);

-- Trilha de status da unidade (quem, quando, de/para, motivo).
CREATE TABLE IF NOT EXISTS inv_status_log (
  id          TEXT PRIMARY KEY,
  unit_id     TEXT NOT NULL REFERENCES inv_units (id) ON DELETE CASCADE,
  from_status TEXT,
  to_status   TEXT NOT NULL,
  actor       TEXT NOT NULL,
  reason      TEXT,
  at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS inv_status_log_unit_idx ON inv_status_log (unit_id, at DESC);

-- ---------------------------------------------------------------------------
-- 2. Pedido de compra com workflow (mesma forma de crm_won_workflows*)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS inv_purchase_workflows (
  id          TEXT PRIMARY KEY,
  code        TEXT NOT NULL,
  stage       TEXT NOT NULL,                   -- RASCUNHO ... INSPECAO | PENDENCIAS | PAUSADO | CANCELADO | CONCLUIDO
  is_import   BOOLEAN NOT NULL DEFAULT false,
  needs_li    BOOLEAN NOT NULL DEFAULT false,
  deal_id     TEXT,
  version     INTEGER NOT NULL DEFAULT 1,
  data        JSONB NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS inv_purchase_workflows_code_uidx ON inv_purchase_workflows (code);
CREATE INDEX IF NOT EXISTS inv_purchase_workflows_stage_idx ON inv_purchase_workflows (stage);

CREATE TABLE IF NOT EXISTS inv_purchase_items (
  id          TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL REFERENCES inv_purchase_workflows (id) ON DELETE CASCADE,
  sku         TEXT NOT NULL,
  qty         INTEGER NOT NULL CHECK (qty > 0),
  data        JSONB NOT NULL,                  -- motivo + origem do número (regra de kit/saldo/proposta)
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS inv_purchase_items_wf_idx ON inv_purchase_items (workflow_id);

CREATE TABLE IF NOT EXISTS inv_quotes (
  id          TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL REFERENCES inv_purchase_workflows (id) ON DELETE CASCADE,
  supplier    TEXT NOT NULL,
  selected    BOOLEAN NOT NULL DEFAULT false,
  data        JSONB NOT NULL,                  -- valor, moeda, prazo, validade, observação
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS inv_quotes_wf_idx ON inv_quotes (workflow_id);

CREATE TABLE IF NOT EXISTS inv_purchase_workflow_tasks (
  id          TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL REFERENCES inv_purchase_workflows (id) ON DELETE CASCADE,
  data        JSONB NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS inv_purchase_workflow_tasks_wf_idx ON inv_purchase_workflow_tasks (workflow_id);

CREATE TABLE IF NOT EXISTS inv_purchase_events (
  id          TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL,
  type        TEXT NOT NULL,
  data        JSONB NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS inv_purchase_events_wf_idx ON inv_purchase_events (workflow_id, created_at DESC);

CREATE TABLE IF NOT EXISTS inv_purchase_messages (
  id          TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL,
  author_id   TEXT,
  author_name TEXT NOT NULL,
  data        JSONB NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS inv_purchase_messages_wf_idx ON inv_purchase_messages (workflow_id, created_at DESC);

-- Fila de avisos (Slack desligado até o "sim" do Marcéllo: ficam SKIPPED).
CREATE TABLE IF NOT EXISTS inv_purchase_notifications (
  id          TEXT PRIMARY KEY,
  workflow_id TEXT,
  kind        TEXT NOT NULL,
  status      TEXT NOT NULL,
  data        JSONB NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at     TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS inv_purchase_notifications_status_idx ON inv_purchase_notifications (status, created_at);

-- ---------------------------------------------------------------------------
-- 3. Licenças de Importação (LI) — nº informado pelo Marcéllo/despachante, nunca gerado
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS inv_import_licenses (
  id            TEXT PRIMARY KEY,
  workflow_id   TEXT REFERENCES inv_purchase_workflows (id) ON DELETE SET NULL,
  li_number     TEXT,
  agency        TEXT,                          -- órgão anuente (Anatel, INMETRO...)
  status        TEXT NOT NULL,                 -- A_REGISTRAR | REGISTRADA | EM_ANALISE | DEFERIDA | INDEFERIDA | VENCIDA | UTILIZADA
  registered_at DATE,
  granted_at    DATE,
  valid_until   DATE,
  version       INTEGER NOT NULL DEFAULT 1,
  data          JSONB NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS inv_import_licenses_number_uidx ON inv_import_licenses (li_number) WHERE li_number IS NOT NULL;
CREATE INDEX IF NOT EXISTS inv_import_licenses_wf_idx ON inv_import_licenses (workflow_id);
CREATE INDEX IF NOT EXISTS inv_import_licenses_valid_idx ON inv_import_licenses (status, valid_until);

CREATE TABLE IF NOT EXISTS inv_import_license_items (
  id         TEXT PRIMARY KEY,
  license_id TEXT NOT NULL REFERENCES inv_import_licenses (id) ON DELETE CASCADE,
  ncm        TEXT,
  sku        TEXT,
  qty        INTEGER,
  data       JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS inv_import_license_items_lic_idx ON inv_import_license_items (license_id);

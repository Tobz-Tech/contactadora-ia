-- ================================================================
-- SCHEMA: Contactadora IA
-- Ejecutar en el SQL Editor de Supabase
-- ================================================================

-- ----------------------------------------------------------------
-- TIPOS ENUMERADOS
-- ----------------------------------------------------------------
CREATE TYPE campaign_state  AS ENUM ('creada', 'activa', 'pausada', 'finalizada');
CREATE TYPE contact_status  AS ENUM ('pendiente', 'contactado', 'agotado', 'exitoso');
CREATE TYPE call_status     AS ENUM ('ended', 'error', 'ongoing');
CREATE TYPE call_result     AS ENUM ('successful', 'unsuccessful', 'unknown');

-- ----------------------------------------------------------------
-- AGENTS
-- Agentes importados desde Retell AI
-- ----------------------------------------------------------------
CREATE TABLE agents (
  id                UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  retell_agent_id   TEXT        UNIQUE NOT NULL,
  name              TEXT        NOT NULL,
  voice_id          TEXT,
  imported_at       TIMESTAMPTZ DEFAULT NOW(),
  deleted           BOOLEAN     DEFAULT FALSE
);

ALTER TABLE agents ENABLE ROW LEVEL SECURITY;
CREATE POLICY "agents_all" ON agents FOR ALL USING (true);

-- ----------------------------------------------------------------
-- PHONE NUMBERS
-- Números de origen importados desde Retell AI
-- ----------------------------------------------------------------
CREATE TABLE phone_numbers (
  id                    UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  retell_phone_number   TEXT        UNIQUE NOT NULL,
  pretty                TEXT,
  nickname              TEXT,
  imported_at           TIMESTAMPTZ DEFAULT NOW(),
  deleted               BOOLEAN     DEFAULT FALSE
);

ALTER TABLE phone_numbers ENABLE ROW LEVEL SECURITY;
CREATE POLICY "phone_numbers_all" ON phone_numbers FOR ALL USING (true);

-- ----------------------------------------------------------------
-- CAMPAIGNS
-- Campañas de llamadas automatizadas
-- ----------------------------------------------------------------
CREATE TABLE campaigns (
  id                      UUID            PRIMARY KEY DEFAULT gen_random_uuid(),
  name                    TEXT            NOT NULL,
  description             TEXT,
  agent_id                UUID            REFERENCES agents(id),
  from_numbers            UUID[]          DEFAULT '{}',        -- IDs de phone_numbers
  max_attempts            INT             NOT NULL DEFAULT 3,
  retry_interval_minutes  INT             NOT NULL DEFAULT 60,
  active_weekdays         INT[]           NOT NULL DEFAULT ARRAY[0,1,2,3,4], -- 0=Lun..6=Dom
  start_hour              TEXT            NOT NULL DEFAULT '09:00',           -- HH:MM
  end_hour                TEXT            NOT NULL DEFAULT '18:00',           -- HH:MM
  start_date              DATE,
  end_date                DATE,
  max_calls_per_minute    INT             DEFAULT 3,
  state                   campaign_state  DEFAULT 'creada',
  created_at              TIMESTAMPTZ     DEFAULT NOW()
);

ALTER TABLE campaigns ENABLE ROW LEVEL SECURITY;
CREATE POLICY "campaigns_all" ON campaigns FOR ALL USING (true);

-- ----------------------------------------------------------------
-- CAMPAIGN CONTACTS
-- Contactos individuales de cada campaña
-- ----------------------------------------------------------------
CREATE TABLE campaign_contacts (
  id            UUID            PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id   UUID            NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  phone         TEXT            NOT NULL,
  name          TEXT,
  dynamic_vars  JSONB           DEFAULT '{}',
  attempts      INT             DEFAULT 0,
  last_attempt  TIMESTAMPTZ,
  status        contact_status  DEFAULT 'pendiente',
  last_call_id  UUID,
  created_at    TIMESTAMPTZ     DEFAULT NOW()
);

CREATE INDEX idx_cc_campaign_status  ON campaign_contacts(campaign_id, status);
CREATE INDEX idx_cc_campaign_attempt ON campaign_contacts(campaign_id, last_attempt);

ALTER TABLE campaign_contacts ENABLE ROW LEVEL SECURITY;
CREATE POLICY "campaign_contacts_all" ON campaign_contacts FOR ALL USING (true);

-- ----------------------------------------------------------------
-- CALL QUEUE
-- Cola temporal de llamadas pendientes de ejecución
-- ----------------------------------------------------------------
CREATE TABLE call_queue (
  id                UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id       UUID        NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  contact_id        UUID        NOT NULL REFERENCES campaign_contacts(id) ON DELETE CASCADE,
  agent_id          UUID        REFERENCES agents(id),
  phone_number      TEXT        NOT NULL,   -- número destino
  from_number       TEXT        NOT NULL,   -- número origen (texto real, no UUID)
  dynamic_vars      JSONB       DEFAULT '{}',
  scheduled_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  status            TEXT        DEFAULT 'queued',  -- queued | executing | completed | failed | cancelled
  attempts          INT         DEFAULT 0,
  last_attempt_at   TIMESTAMPTZ,
  retell_call_id    TEXT,
  error_message     TEXT,
  created_at        TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_cq_status_scheduled ON call_queue(status, scheduled_at);
CREATE INDEX idx_cq_campaign          ON call_queue(campaign_id);

ALTER TABLE call_queue ENABLE ROW LEVEL SECURITY;
CREATE POLICY "call_queue_all" ON call_queue FOR ALL USING (true);

-- ----------------------------------------------------------------
-- CONVERSATIONS
-- Registro de todas las llamadas realizadas
-- ----------------------------------------------------------------
CREATE TABLE conversations (
  id                    UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  retell_call_id        TEXT        UNIQUE NOT NULL,
  agent_id              UUID        REFERENCES agents(id),
  campaign_id           UUID        REFERENCES campaigns(id),
  contact_id            UUID        REFERENCES campaign_contacts(id),
  started_at            TIMESTAMPTZ,
  ended_at              TIMESTAMPTZ,
  duration_ms           INT,
  status                call_status,
  result                call_result,
  disconnection_reason  TEXT,
  from_number           TEXT,
  to_number             TEXT,
  cost_total            NUMERIC,
  recording_url         TEXT,
  transcript            TEXT,
  summary               TEXT,
  analysis_json         JSONB,
  dynamic_vars          JSONB,
  created_at            TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_conv_campaign ON conversations(campaign_id);
CREATE INDEX idx_conv_contact  ON conversations(contact_id);

ALTER TABLE conversations ENABLE ROW LEVEL SECURITY;
CREATE POLICY "conversations_all" ON conversations FOR ALL USING (true);

-- ----------------------------------------------------------------
-- RPC: Estadísticas por campaña
-- Retorna métricas de contactos y llamadas para un array de campañas
-- ----------------------------------------------------------------
CREATE OR REPLACE FUNCTION get_campaign_stats(p_campaign_ids UUID[])
RETURNS TABLE (
  campaign_id         UUID,
  total_contacts      BIGINT,
  pending_contacts    BIGINT,
  contacted_contacts  BIGINT,
  successful_contacts BIGINT,
  exhausted_contacts  BIGINT,
  total_calls         BIGINT,
  successful_calls    BIGINT
) AS $$
  SELECT
    cc.campaign_id,
    COUNT(*)                                                FILTER (WHERE TRUE)                     AS total_contacts,
    COUNT(*)                                                FILTER (WHERE cc.status = 'pendiente')  AS pending_contacts,
    COUNT(*)                                                FILTER (WHERE cc.status = 'contactado') AS contacted_contacts,
    COUNT(*)                                                FILTER (WHERE cc.status = 'exitoso')    AS successful_contacts,
    COUNT(*)                                                FILTER (WHERE cc.status = 'agotado')    AS exhausted_contacts,
    (SELECT COUNT(*) FROM conversations cv WHERE cv.campaign_id = cc.campaign_id)                   AS total_calls,
    (SELECT COUNT(*) FROM conversations cv WHERE cv.campaign_id = cc.campaign_id AND cv.result = 'successful') AS successful_calls
  FROM campaign_contacts cc
  WHERE cc.campaign_id = ANY(p_campaign_ids)
  GROUP BY cc.campaign_id
$$ LANGUAGE sql STABLE;

-- ================================================================
-- MIGRATION: Multi-workspace support
-- Ejecutar en el SQL Editor de Supabase DESPUÉS del schema inicial
-- ================================================================

-- ── WORKSPACES ────────────────────────────────────────────────────
-- Cada workspace = 1 cuenta Retell (API key propia + agente + número)
-- Se insertan manualmente en Supabase; agente y número se sincronizan desde Retell.
-- Un workspace sin phone_number queda en estado "pendiente" y no puede usarse en campañas.
CREATE TABLE workspaces (
  id               UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  nombre           VARCHAR(50)  NOT NULL,              -- "WS-01", "WS-02", etc.
  retell_api_key   VARCHAR(255) NOT NULL,               -- API key de este workspace
  retell_agent_id  TEXT,                                -- Agent ID (NULL hasta que se configure)
  phone_number_id  UUID         REFERENCES phone_numbers(id),
  phone_number     TEXT,                                -- NULL = workspace pendiente sin número
  max_concurrent   INTEGER      DEFAULT 20,             -- Llamadas simultáneas permitidas
  active           BOOLEAN      DEFAULT true,
  created_at       TIMESTAMPTZ  DEFAULT NOW()
);
ALTER TABLE workspaces ENABLE ROW LEVEL SECURITY;
CREATE POLICY "workspaces_all" ON workspaces FOR ALL USING (true);

-- ── CAMPAIGNS: columnas adicionales ───────────────────────────────
ALTER TABLE campaigns ADD COLUMN workspace_ids      UUID[]  DEFAULT '{}';
ALTER TABLE campaigns ADD COLUMN contacts_per_batch INTEGER DEFAULT 100;

-- ── CAMPAIGN CONTACTS: columna de batch ───────────────────────────
ALTER TABLE campaign_contacts ADD COLUMN batch_number INTEGER;
CREATE INDEX idx_cc_batch ON campaign_contacts(campaign_id, batch_number, status);

-- ── BATCH EXECUTIONS ──────────────────────────────────────────────
-- Trackea la ejecución de cada lote (batch) por intento
CREATE TABLE batch_executions (
  id                UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id       UUID        REFERENCES campaigns(id) ON DELETE CASCADE,
  batch_number      INTEGER     NOT NULL,
  attempt           INTEGER     NOT NULL DEFAULT 1,     -- Número de reintento (1, 2, 3...)
  workspace_id      UUID        REFERENCES workspaces(id),
  status            VARCHAR(20) DEFAULT 'queued',       -- queued|in_progress|waiting_retry|completed
  total_contacts    INTEGER     DEFAULT 0,
  contacts_called   INTEGER     DEFAULT 0,
  contacts_answered INTEGER     DEFAULT 0,
  started_at        TIMESTAMPTZ,
  finished_at       TIMESTAMPTZ,
  next_run_at       TIMESTAMPTZ,                        -- Cuándo ejecutar el próximo intento
  created_at        TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX idx_be_campaign_status ON batch_executions(campaign_id, status);
CREATE INDEX idx_be_campaign_batch  ON batch_executions(campaign_id, batch_number, attempt);
ALTER TABLE batch_executions ENABLE ROW LEVEL SECURITY;
CREATE POLICY "batch_executions_all" ON batch_executions FOR ALL USING (true);

-- ── CALL QUEUE: columnas adicionales ─────────────────────────────
ALTER TABLE call_queue ADD COLUMN workspace_id   UUID    REFERENCES workspaces(id);
ALTER TABLE call_queue ADD COLUMN batch_number   INTEGER;
ALTER TABLE call_queue ADD COLUMN attempt_number INTEGER;

-- ── CONVERSATIONS: columna de workspace ───────────────────────────
ALTER TABLE conversations ADD COLUMN workspace_id UUID REFERENCES workspaces(id);

-- ── WORKSPACES: hacer retell_agent_id y phone_number nullables ────
-- (si ya ejecutaste el CREATE TABLE con NOT NULL, correr esto)
ALTER TABLE workspaces ALTER COLUMN retell_agent_id DROP NOT NULL;
ALTER TABLE workspaces ALTER COLUMN phone_number    DROP NOT NULL;

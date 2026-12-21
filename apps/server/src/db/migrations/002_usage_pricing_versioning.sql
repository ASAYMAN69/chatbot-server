ALTER TABLE schema_migrations
  ADD COLUMN IF NOT EXISTS schema_version INTEGER,
  ADD COLUMN IF NOT EXISTS app_version TEXT,
  ADD COLUMN IF NOT EXISTS checksum TEXT;

CREATE TABLE IF NOT EXISTS system_metadata (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  schema_version INTEGER NOT NULL,
  app_version TEXT NOT NULL,
  encryption_key_id TEXT NOT NULL DEFAULT 'v1',
  encryption_key_fingerprint TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS pricing_settings (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  default_input_cost_per_token NUMERIC(18, 12) NOT NULL DEFAULT 0.000003,
  default_output_cost_per_token NUMERIC(18, 12) NOT NULL DEFAULT 0.000015,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO pricing_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

ALTER TABLE api_keys
  ADD COLUMN IF NOT EXISTS input_cost_per_token NUMERIC(18, 12),
  ADD COLUMN IF NOT EXISTS output_cost_per_token NUMERIC(18, 12),
  ADD COLUMN IF NOT EXISTS encryption_key_id TEXT NOT NULL DEFAULT 'v1';

ALTER TABLE api_requests
  ADD COLUMN IF NOT EXISTS input_cost_per_token NUMERIC(18, 12) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS output_cost_per_token NUMERIC(18, 12) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS input_cost_usd NUMERIC(18, 8) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS output_cost_usd NUMERIC(18, 8) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS total_cost_usd NUMERIC(18, 8) NOT NULL DEFAULT 0;

ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS total_cost_usd NUMERIC(18, 8) NOT NULL DEFAULT 0;

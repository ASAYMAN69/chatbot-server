CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS schema_migrations (
  name TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS admin_users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS admin_sessions (
  token_hash TEXT PRIMARY KEY,
  admin_id UUID NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  ip_address TEXT,
  user_agent TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS api_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  customer_name TEXT NOT NULL DEFAULT '',
  key_prefix TEXT NOT NULL,
  key_hash TEXT UNIQUE NOT NULL,
  key_encrypted TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'live' CHECK (status IN ('live', 'paused', 'revoked')),
  rpm_limit INTEGER,
  daily_request_limit INTEGER,
  daily_token_limit BIGINT,
  monthly_token_limit BIGINT,
  max_tokens_per_request INTEGER,
  allowed_models TEXT[] NOT NULL DEFAULT '{}',
  allowed_origins TEXT[] NOT NULL DEFAULT '{}',
  default_model TEXT,
  system_prompt TEXT,
  enforce_system_prompt BOOLEAN NOT NULL DEFAULT false,
  notes TEXT NOT NULL DEFAULT '',
  last_used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS end_users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  api_key_id UUID NOT NULL REFERENCES api_keys(id) ON DELETE CASCADE,
  external_user_id TEXT NOT NULL,
  display_name TEXT,
  email TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (api_key_id, external_user_id)
);

CREATE TABLE IF NOT EXISTS conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  api_key_id UUID NOT NULL REFERENCES api_keys(id) ON DELETE CASCADE,
  end_user_id UUID REFERENCES end_users(id) ON DELETE SET NULL,
  external_session_id TEXT,
  title TEXT NOT NULL DEFAULT '',
  message_count INTEGER NOT NULL DEFAULT 0,
  total_input_tokens BIGINT NOT NULL DEFAULT 0,
  total_output_tokens BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS conversations_api_key_ext_session_idx
  ON conversations (api_key_id, external_session_id)
  WHERE external_session_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS api_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  api_key_id UUID REFERENCES api_keys(id) ON DELETE SET NULL,
  api_key_name_snapshot TEXT NOT NULL DEFAULT '',
  conversation_id UUID REFERENCES conversations(id) ON DELETE SET NULL,
  end_user_id UUID REFERENCES end_users(id) ON DELETE SET NULL,
  endpoint TEXT NOT NULL,
  model TEXT NOT NULL DEFAULT '',
  stream BOOLEAN NOT NULL DEFAULT false,
  status_code INTEGER NOT NULL,
  error_message TEXT,
  request_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  response_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  input_text_preview TEXT NOT NULL DEFAULT '',
  output_text_preview TEXT NOT NULL DEFAULT '',
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER GENERATED ALWAYS AS (input_tokens + output_tokens) STORED,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  client_ip TEXT NOT NULL DEFAULT '',
  origin TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS admin_sessions_expires_at_idx ON admin_sessions (expires_at);
CREATE INDEX IF NOT EXISTS api_keys_status_idx ON api_keys (status);
CREATE INDEX IF NOT EXISTS end_users_api_key_last_seen_idx ON end_users (api_key_id, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS conversations_api_key_updated_idx ON conversations (api_key_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS api_requests_created_at_idx ON api_requests (created_at DESC);
CREATE INDEX IF NOT EXISTS api_requests_api_key_created_idx ON api_requests (api_key_id, created_at DESC);
CREATE INDEX IF NOT EXISTS api_requests_conversation_created_idx ON api_requests (conversation_id, created_at ASC);
CREATE INDEX IF NOT EXISTS api_requests_end_user_created_idx ON api_requests (end_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS api_requests_status_code_idx ON api_requests (status_code);

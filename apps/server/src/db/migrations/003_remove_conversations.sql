ALTER TABLE api_requests
  DROP COLUMN IF EXISTS conversation_id;

DROP TABLE IF EXISTS conversations;

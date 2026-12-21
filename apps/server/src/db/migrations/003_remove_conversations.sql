ALTER TABLE api_requests
  DROP COLUMN IF EXISTS conversation_id,
  DROP COLUMN IF EXISTS end_user_id;

DROP TABLE IF EXISTS conversations;

DROP TABLE IF EXISTS end_users;

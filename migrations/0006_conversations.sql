-- 0006_conversations
-- Conversations (direct / group / channel) and membership.

CREATE TABLE IF NOT EXISTS conversations (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  type            TEXT NOT NULL CHECK (type IN ('direct', 'group', 'channel')),
  name            TEXT CHECK (name IS NULL OR char_length(name) BETWEEN 1 AND 100),
  avatar_key      TEXT,
  avatar_url      TEXT,
  description     TEXT CHECK (description IS NULL OR char_length(description) <= 1000),
  topic           TEXT CHECK (topic IS NULL OR char_length(topic) <= 500),
  is_public       BOOLEAN NOT NULL DEFAULT FALSE,
  is_archived     BOOLEAN NOT NULL DEFAULT FALSE,
  created_by      UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  owner_id        UUID REFERENCES users (id) ON DELETE SET NULL,
  last_message_at TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT conversations_name_required
    CHECK (type = 'direct' OR name IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS conversations_type_idx ON conversations (type);
CREATE INDEX IF NOT EXISTS conversations_last_message_idx ON conversations (last_message_at DESC);
CREATE INDEX IF NOT EXISTS conversations_public_idx ON conversations (is_public) WHERE is_public = TRUE;

CREATE TABLE IF NOT EXISTS conversation_members (
  id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id         UUID NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
  user_id                 UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  role                    TEXT NOT NULL DEFAULT 'member'
                          CHECK (role IN ('owner', 'admin', 'member')),
  last_read_message_id    UUID,
  last_read_at            TIMESTAMPTZ,
  notification_preference TEXT NOT NULL DEFAULT 'all'
                          CHECK (notification_preference IN ('all', 'mentions', 'none')),
  muted_until             TIMESTAMPTZ,
  invited_by              UUID REFERENCES users (id) ON DELETE SET NULL,
  joined_at               TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (conversation_id, user_id)
);

CREATE INDEX IF NOT EXISTS conversation_members_user_idx ON conversation_members (user_id, joined_at DESC);
CREATE INDEX IF NOT EXISTS conversation_members_conv_idx ON conversation_members (conversation_id);

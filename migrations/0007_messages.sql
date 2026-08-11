-- 0007_messages
-- Threads, messages, reactions and delivery/read receipts.

CREATE TABLE IF NOT EXISTS threads (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id   UUID NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
  root_message_id   UUID NOT NULL UNIQUE,
  created_by        UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS threads_conversation_idx ON threads (conversation_id, created_at DESC);

CREATE TABLE IF NOT EXISTS messages (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
  sender_id       UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  thread_id       UUID REFERENCES threads (id) ON DELETE SET NULL,
  reply_to_id     UUID,
  body            TEXT,
  type            TEXT NOT NULL DEFAULT 'text'
                  CHECK (type IN ('text', 'image', 'video', 'audio', 'file', 'system')),
  is_edited       BOOLEAN NOT NULL DEFAULT FALSE,
  edited_at       TIMESTAMPTZ,
  deleted_at      TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

-- Cursor pagination support: (conversation_id, created_at DESC, id DESC).
CREATE INDEX IF NOT EXISTS messages_conversation_created_idx
  ON messages (conversation_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS messages_thread_idx ON messages (thread_id, created_at ASC, id ASC);
CREATE INDEX IF NOT EXISTS messages_sender_idx ON messages (sender_id, created_at DESC);
CREATE INDEX IF NOT EXISTS messages_reply_to_idx ON messages (reply_to_id);

ALTER TABLE messages ADD CONSTRAINT messages_reply_to_fk
  FOREIGN KEY (reply_to_id) REFERENCES messages (id) ON DELETE SET NULL;

ALTER TABLE conversation_members ADD CONSTRAINT conversation_members_last_read_fk
  FOREIGN KEY (last_read_message_id) REFERENCES messages (id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS message_reactions (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id UUID NOT NULL REFERENCES messages (id) ON DELETE CASCADE,
  user_id    UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  emoji      TEXT NOT NULL CHECK (char_length(emoji) <= 32),
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (message_id, user_id, emoji)
);

CREATE INDEX IF NOT EXISTS message_reactions_message_idx ON message_reactions (message_id);

CREATE TABLE IF NOT EXISTS message_receipts (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id   UUID NOT NULL REFERENCES messages (id) ON DELETE CASCADE,
  user_id      UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  delivered_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  read_at      TIMESTAMPTZ,
  UNIQUE (message_id, user_id)
);

CREATE INDEX IF NOT EXISTS message_receipts_message_idx ON message_receipts (message_id);
-- Find undelivered/unread receipts for a user quickly.
CREATE INDEX IF NOT EXISTS message_receipts_user_unread_idx
  ON message_receipts (user_id) WHERE read_at IS NULL;

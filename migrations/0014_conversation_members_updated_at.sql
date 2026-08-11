-- 0014_conversation_members_updated_at
-- The trg_conversation_members_updated_at trigger (0013) writes NEW.updated_at,
-- but conversation_members was created without that column. Add it so the
-- trigger can fire; the default backfills existing rows on add.
ALTER TABLE conversation_members
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp();

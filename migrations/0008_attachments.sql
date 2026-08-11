-- 0008_attachments
-- File attachments for messages (S3-backed) and media metadata.

CREATE TABLE IF NOT EXISTS attachments (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id    UUID REFERENCES messages (id) ON DELETE SET NULL,
  uploader_id   UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  type          TEXT NOT NULL CHECK (type IN ('image', 'video', 'audio', 'file')),
  mime_type     TEXT NOT NULL,
  file_name     TEXT NOT NULL,
  size_bytes    BIGINT NOT NULL CHECK (size_bytes >= 0),
  storage_key   TEXT NOT NULL,
  thumbnail_key TEXT,
  url           TEXT,
  thumbnail_url TEXT,
  width         INT CHECK (width IS NULL OR width > 0),
  height        INT CHECK (height IS NULL OR height > 0),
  duration_ms   INT CHECK (duration_ms IS NULL OR duration_ms > 0),
  status        TEXT NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'processing', 'ready', 'failed')),
  error         TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS attachments_message_idx ON attachments (message_id);
CREATE INDEX IF NOT EXISTS attachments_uploader_idx ON attachments (uploader_id, created_at DESC);
CREATE INDEX IF NOT EXISTS attachments_status_idx ON attachments (status) WHERE status <> 'ready';

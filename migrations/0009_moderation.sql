-- 0009_moderation
-- User reports, moderation actions and audit of moderator decisions.

CREATE TABLE IF NOT EXISTS moderation_reports (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id UUID REFERENCES users (id) ON DELETE SET NULL,
  target_type TEXT NOT NULL CHECK (target_type IN ('user', 'message', 'conversation')),
  target_id   UUID NOT NULL,
  reason      TEXT NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 2000),
  details     JSONB NOT NULL DEFAULT '{}',
  status      TEXT NOT NULL DEFAULT 'open'
              CHECK (status IN ('open', 'investigating', 'resolved', 'dismissed')),
  resolution  TEXT,
  resolved_by UUID REFERENCES users (id) ON DELETE SET NULL,
  resolved_at TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS moderation_reports_status_idx ON moderation_reports (status, created_at DESC);
CREATE INDEX IF NOT EXISTS moderation_reports_target_idx ON moderation_reports (target_type, target_id);
CREATE INDEX IF NOT EXISTS moderation_reports_reporter_idx ON moderation_reports (reporter_id, created_at DESC);

CREATE TABLE IF NOT EXISTS moderation_actions (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id       UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  target_user_id UUID REFERENCES users (id) ON DELETE SET NULL,
  action         TEXT NOT NULL
                 CHECK (action IN ('warn', 'timeout', 'suspend', 'ban', 'delete_message', 'restore')),
  reason         TEXT NOT NULL,
  duration_seconds INT,
  metadata       JSONB NOT NULL DEFAULT '{}',
  created_at     TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS moderation_actions_target_idx ON moderation_actions (target_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS moderation_actions_actor_idx ON moderation_actions (actor_id, created_at DESC);

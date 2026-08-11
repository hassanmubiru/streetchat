-- 0003_users
-- User accounts, role assignments, presence fields and push devices.

CREATE TABLE IF NOT EXISTS users (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email             TEXT NOT NULL,
  password_hash     TEXT NOT NULL,
  display_name      TEXT NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 64),
  username          TEXT NOT NULL CHECK (username ~ '^[a-z0-9_]{3,32}$'),
  avatar_key        TEXT,
  avatar_url        TEXT,
  bio               TEXT CHECK (bio IS NULL OR char_length(bio) <= 500),
  locale            TEXT NOT NULL DEFAULT 'en' CHECK (locale ~ '^[a-zA-Z]{2}(-[a-zA-Z]{2})?$'),
  timezone          TEXT,
  status            TEXT NOT NULL DEFAULT 'active'
                    CHECK (status IN ('active', 'suspended', 'banned', 'deleted')),
  email_verified_at TIMESTAMPTZ,
  last_seen_at      TIMESTAMPTZ,
  custom_status     TEXT CHECK (custom_status IS NULL OR char_length(custom_status) <= 120),
  token_version     INT NOT NULL DEFAULT 0,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  deleted_at        TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_idx ON users (lower(email));
CREATE UNIQUE INDEX IF NOT EXISTS users_username_idx ON users (username);
CREATE INDEX IF NOT EXISTS users_created_at_idx ON users (created_at DESC);
CREATE INDEX IF NOT EXISTS users_last_seen_at_idx ON users (last_seen_at DESC);
CREATE INDEX IF NOT EXISTS users_status_idx ON users (status);

CREATE TABLE IF NOT EXISTS user_roles (
  user_id    UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  role_id    UUID NOT NULL REFERENCES roles (id) ON DELETE CASCADE,
  granted_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  granted_by UUID REFERENCES users (id) ON DELETE SET NULL,
  PRIMARY KEY (user_id, role_id)
);

CREATE INDEX IF NOT EXISTS user_roles_role_idx ON user_roles (role_id);

CREATE TABLE IF NOT EXISTS push_tokens (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  platform   TEXT NOT NULL CHECK (platform IN ('ios', 'android', 'web')),
  token      TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (platform, token)
);

CREATE INDEX IF NOT EXISTS push_tokens_user_idx ON push_tokens (user_id);

CREATE TABLE IF NOT EXISTS sessions (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id              UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  refresh_token_family TEXT,
  device_name          TEXT,
  platform             TEXT,
  ip                   TEXT,
  user_agent           TEXT,
  last_used_at         TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  revoked_at           TIMESTAMPTZ,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS sessions_family_idx ON sessions (refresh_token_family);

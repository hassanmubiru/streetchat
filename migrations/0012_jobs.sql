-- 0012_jobs
-- PostgreSQL-backed job queue (StreetJS JobQueue contract) and DLQ.

CREATE TABLE IF NOT EXISTS street_jobs (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  type         TEXT NOT NULL,
  payload      JSONB NOT NULL DEFAULT '{}',
  status       TEXT NOT NULL DEFAULT 'pending',
  attempt_count INT NOT NULL DEFAULT 0,
  run_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  worker_id    TEXT,
  locked_at    TIMESTAMPTZ,
  error        TEXT
);

CREATE INDEX IF NOT EXISTS street_jobs_status_run_at ON street_jobs (status, run_at);

CREATE TABLE IF NOT EXISTS street_dead_letter_queue (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id       TEXT,
  type         TEXT NOT NULL,
  payload      JSONB NOT NULL DEFAULT '{}',
  error        TEXT,
  exhausted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS street_job_history (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id       TEXT,
  type         TEXT NOT NULL,
  status       TEXT NOT NULL,
  duration_ms  INT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS street_job_history_type_created_at
  ON street_job_history (type, created_at);

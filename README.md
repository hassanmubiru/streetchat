# StreetChat

Production-grade real-time communication platform built on the [StreetJS](https://github.com/streetjs) framework. Friends, direct/group/channel conversations, rich messaging (reactions, threads, replies), realtime presence and notifications, moderation tooling, and full-text search.

## Stack

- **Runtime**: Node.js 22 (ESM, TypeScript, strict mode)
- **Framework**: StreetJS (HTTP + WebSocket, validation via zod, JWT/refresh auth)
- **Storage**: PostgreSQL (all state), Redis (realtime relay, presence, shared rate limits)
- **Jobs**: PostgreSQL-backed background queue with retries and a dead-letter queue
- **Email / push**: SendGrid v3 and FCM HTTP v1 (real delivery, never simulated)

## Quick start (local)

Prerequisites: Node 22+, a running PostgreSQL and Redis, and a `DATABASE_URL` / `REDIS_URL` pointing at them.

```bash
# 1. Configure environment
cp .env.example .env        # then fill in JWT secrets etc.

# 2. Install dependencies
npm install

# 3. Apply database migrations
npm run migrate

# 4. Start the API + realtime server (tsx watch)
npm run dev
```

The server listens on `http://localhost:3000` and the WebSocket endpoint is `/ws`. Health check: `GET /api/v1/health`.

### Docker

```bash
cp docker-compose.example.yml docker-compose.yml
docker compose up --build
docker compose exec app node dist/scripts/migrate.js
```

## Scripts

| Script | Description |
| --- | --- |
| `npm run dev` | Start the server with tsx watch |
| `npm run build` | Compile TypeScript to `dist/` |
| `npm start` | Run the compiled server (`node dist/src/main.js`) |
| `npm run typecheck` / `npm run lint` | Type-check the whole repo |
| `npm run migrate` | Apply SQL migrations |
| `npm run migrate:down` | Roll back the last migration |
| `npm run seed` | Seed a demo dataset |
| `npm test` | Unit + integration tests |
| `npm run test:unit` | Unit tests only |
| `npm run test:integration` | Integration tests only |

## Tests

- **Unit tests** (`tests/unit/`): password hashing, row casts, error mapping, zod schemas, config/cursor helpers.
- **Integration tests** (`tests/integration/`): boot the full application in-process against the `streetchat_test` database (auto-truncated) on an ephemeral port, then exercise the HTTP API end-to-end (auth, friends, conversations, messages, notifications, moderation).

The moderation suite grants a moderator role directly via SQL because the test database is migrated, not seeded:

Integration tests expect a reachable PostgreSQL and Redis. The test database is configured via `TEST_DATABASE_URL` (defaults to `postgresql://streetchat:streetchat@localhost:5432/streetchat_test`) and must be migrated once:

```bash
DATABASE_URL=postgresql://streetchat:streetchat@localhost:5432/streetchat_test npm run migrate
npm test
```

> `npm run seed` creates the `moderator` role plus demo data in the **dev** database; there is no seed for the test database, so tests that need roles insert them with plain SQL. In production, assign the `moderator` role to users via SQL or the admin tooling of your choice.

## Architecture

```
src/
  app.ts            createApplication() — boot the whole stack (also used by tests)
  main.ts           process entry: boot + signal handlers
  core/             config (zod-validated env), errors, row casts, http envelope, logger
  infra/            db pool, redis, mail, push, rate-limit factories, job registry
  security/         password (scrypt), JWT + rotating refresh tokens, auth guards
  services/         realtime (Redis pub/sub relay + presence), notifications, audit
  modules/          auth, users, friends, conversations, messages, notifications,
                    search, attachments, moderation, health
  jobs/             background handlers: email, push, attachment processing,
                    object deletion, receipts, mention notifications, cleanup
migrations/         versioned SQL migrations (StreetMigrationRunner)
```

### Design notes

- **Auth**: access tokens are JWTs carrying a `ver` (token version) claim; password changes, logout-all, role changes and moderation actions bump the version, instantly invalidating outstanding tokens. Refresh tokens are stored hashed and rotate with replay detection.
- **Realtime**: presence lives in Redis; messages, receipts, typing and notifications are published over a Redis pub/sub channel that the WebSocket relay fans out to connected clients.
- **Jobs**: providers that are unconfigured (no `SENDGRID_API_KEY` / FCM) are never enqueued — the queue is only used for real delivery; failing jobs retry with exponential backoff and land in the dead-letter queue.
- **Consistency**: every response uses `{ success, data, error?, meta? }`; errors carry stable machine-readable `code` values (see `src/core/errors.ts`).

## Configuration

See `.env.example` for every variable and its default. Key groups:

- `DATABASE_URL`, `REDIS_URL` — storage connections
- `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` — 32+ char secrets (generate with `openssl rand -hex 64`)
- `SENDGRID_API_KEY`, `FCM_PROJECT_ID`, `FCM_SERVICE_ACCOUNT` — optional email/push providers
- `S3_*` — optional S3-compatible object storage for attachments
- `RATE_LIMIT_STORE` — `memory` or `redis` (shared limits across instances)
- `CORS_ORIGINS`, `TRUST_PROXY`, `LOG_LEVEL`, `PORT`, `HOST`

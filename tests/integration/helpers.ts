import assert from 'node:assert/strict';

/**
 * Integration test bootstrap. Environment must be configured BEFORE any
 * `src/` module is imported (config caches on first load), so this module is
 * the only import a test file makes besides `node:test`/`node:assert`. The
 * application itself is loaded dynamically inside `startTestServer()`.
 *
 * Tests run against a dedicated `streetchat_test` database on an ephemeral
 * port with an in-memory rate-limit store, fully isolated from the dev server.
 */

process.env.NODE_ENV = 'test';
// Each test file runs in its own process; derive a unique port so concurrent
// runs never collide with each other or with the dev server on :3000.
process.env.PORT = String(20000 + (process.pid % 30000));
process.env.HOST = '127.0.0.1';
process.env.RATE_LIMIT_STORE = 'memory';
process.env.RATE_LIMIT_AUTH_ATTEMPTS = '10000';
process.env.RATE_LIMIT_GENERAL_PER_MINUTE = '100000';
process.env.RATE_LIMIT_WS_PER_MINUTE = '100000';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET ?? 'test-access-secret-0123456789abcdef-0123456789';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET ?? 'test-refresh-secret-0123456789abcdef-0123456789';
process.env.LOG_LEVEL = process.env.LOG_LEVEL ?? 'error';
process.env.UPLOAD_DIR = '/tmp/streetchat-test-uploads';
process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://streetchat:streetchat@localhost:5432/streetchat_test';
process.env.REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';

export interface TestServer {
  baseUrl: string;
  close(): Promise<void>;
  execute(sql: string, params?: unknown[]): Promise<number>;
}

let server: TestServer | null = null;

/** Boot the full application once per test process. */
export async function startTestServer(): Promise<TestServer> {
  if (server) return server;
  const { createApplication } = await import('../../src/app.js');
  const app = await createApplication();
  const execute = app.db.execute.bind(app.db);
  await truncateAllTables(execute);
  server = {
    baseUrl: app.baseUrl,
    close: app.close,
    execute,
  };
  return server;
}

/** Truncate every public table (except the migration ledger). */
async function truncateAllTables(execute: TestServer['execute']): Promise<void> {
  await execute(`
    DO $block$ DECLARE t text; BEGIN
      FOR t IN
        SELECT tablename FROM pg_tables
        WHERE schemaname = 'public' AND tablename <> 'street_migrations'
      LOOP
        EXECUTE 'TRUNCATE TABLE public.' || quote_ident(t) || ' CASCADE';
      END LOOP;
    END $block$;
  `);
}

export interface ApiResult {
  status: number;
  body: any;
}

export async function api(
  baseUrl: string,
  method: string,
  path: string,
  opts: { token?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<ApiResult> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.token) headers['authorization'] = `Bearer ${opts.token}`;
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

export interface RegisteredUser {
  id: string;
  email: string;
  username: string;
  accessToken: string;
  refreshToken: string;
}

export async function registerUser(baseUrl: string, tag: string): Promise<RegisteredUser> {
  const email = `${tag}@test.local`;
  const res = await api(baseUrl, 'POST', '/api/v1/auth/register', {
    body: {
      email,
      password: 'Sup3r-Secure-9',
      displayName: `User ${tag}`,
      username: tag,
    },
  });
  assert.equal(res.status, 200, `register(${tag}) failed: ${JSON.stringify(res.body)}`);
  return {
    id: res.body.data.user.id,
    email,
    username: tag,
    accessToken: res.body.data.accessToken,
    refreshToken: res.body.data.refreshToken,
  };
}

export async function loginUser(baseUrl: string, email: string, password: string): Promise<ApiResult> {
  return api(baseUrl, 'POST', '/api/v1/auth/login', { body: { email, password } });
}

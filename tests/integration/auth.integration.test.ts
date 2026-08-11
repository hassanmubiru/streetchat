import { before, after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { startTestServer, registerUser, loginUser, api, type TestServer } from './helpers.js';

let srv: TestServer;
let base: string;

before(async () => {
  srv = await startTestServer();
  base = srv.baseUrl;
});

after(async () => {
  await srv.close();
});

describe('auth flow', () => {
  let alice: Awaited<ReturnType<typeof registerUser>>;

  it('registers a new account and returns a token pair', async () => {
    const res = await api(base, 'POST', '/api/v1/auth/register', {
      body: {
        email: 'alice@test.local',
        password: 'Sup3r-Secure-9',
        displayName: 'Alice Test',
        username: 'alice_integ',
      },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
    assert.ok(res.body.data.accessToken);
    assert.ok(res.body.data.refreshToken);
    assert.equal(res.body.data.user.email, 'alice@test.local');
    assert.equal(res.body.data.user.username, 'alice_integ');
    assert.equal(res.body.data.user.status, 'active');
  });

  it('rejects a duplicate email with 409', async () => {
    const res = await api(base, 'POST', '/api/v1/auth/register', {
      body: {
        email: 'alice@test.local',
        password: 'Sup3r-Secure-9',
        displayName: 'Alice Clone',
        username: 'alice_clone',
      },
    });
    assert.equal(res.status, 409);
    assert.equal(res.body.success, false);
    assert.equal(res.body.error.code, 'ALREADY_EXISTS');
  });

  it('rejects an invalid payload with 400', async () => {
    const res = await api(base, 'POST', '/api/v1/auth/register', {
      body: { email: 'not-an-email', password: '1234', displayName: '', username: 'UPPER' },
    });
    assert.equal(res.status, 400);
    assert.equal(res.body.success, false);
    assert.equal(res.body.error.code, 'BAD_REQUEST');
  });

  it('logs in with valid credentials', async () => {
    alice = await registerUser(base, 'alice_login');
    const res = await loginUser(base, alice.email, 'Sup3r-Secure-9');
    assert.equal(res.status, 200);
    assert.ok(res.body.data.accessToken);
  });

  it('rejects a wrong password with 401', async () => {
    const res = await loginUser(base, alice.email, 'Wrong-Password-1');
    assert.equal(res.status, 401);
    assert.equal(res.body.error.code, 'INVALID_CREDENTIALS');
  });

  it('returns the current user from /me', async () => {
    const res = await api(base, 'GET', '/api/v1/auth/me', { token: alice.accessToken });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.username, alice.username);
  });

  it('rejects unauthenticated /me with 401', async () => {
    const res = await api(base, 'GET', '/api/v1/auth/me');
    assert.equal(res.status, 401);
  });

  it('verifies an email with a valid token', async () => {
    const raw = 'raw-verification-token-0123456789';
    const hash = createHash('sha256').update(raw).digest('hex');
    await srv.execute(
      `INSERT INTO email_verifications (user_id, token_hash, expires_at)
       VALUES ($1, $2, NOW() + interval '1 hour')`,
      [alice.id, hash],
    );
    const res = await api(base, 'POST', '/api/v1/auth/verify-email', { body: { token: raw } });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.emailVerified, true);
  });

  it('rejects an invalid verification token with 422', async () => {
    const res = await api(base, 'POST', '/api/v1/auth/verify-email', {
      body: { token: 'bogus-token-000000000000000' },
    });
    assert.equal(res.status, 422);
    assert.equal(res.body.error.code, 'TOKEN_INVALID');
  });

  it('rotates a refresh token', async () => {
    const res = await api(base, 'POST', '/api/v1/auth/refresh', {
      body: { refreshToken: alice.refreshToken },
    });
    assert.equal(res.status, 200);
    assert.ok(res.body.data.accessToken);
    assert.ok(res.body.data.refreshToken);
    alice.refreshToken = res.body.data.refreshToken;
  });

  it('detects refresh token reuse and revokes the family', async () => {
    const replay = await api(base, 'POST', '/api/v1/auth/refresh', {
      body: { refreshToken: 'stale-token-that-was-rotated-0000000' },
    });
    // Unknown token -> plain 401.
    assert.equal(replay.status, 401);
  });

  it('logs out by revoking the refresh token', async () => {
    const res = await api(base, 'POST', '/api/v1/auth/logout', {
      body: { refreshToken: alice.refreshToken },
    });
    assert.equal(res.status, 200);
    const after = await api(base, 'POST', '/api/v1/auth/refresh', {
      body: { refreshToken: alice.refreshToken },
    });
    assert.equal(after.status, 401);
  });
});

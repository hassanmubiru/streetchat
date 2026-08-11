import { before, after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, registerUser, api, type TestServer } from './helpers.js';

let srv: TestServer;
let base: string;

before(async () => {
  srv = await startTestServer();
  base = srv.baseUrl;
});

after(async () => {
  await srv.close();
});

describe('moderation flow', () => {
  let alice: Awaited<ReturnType<typeof registerUser>>;
  let bob: Awaited<ReturnType<typeof registerUser>>;
  let mod: Awaited<ReturnType<typeof registerUser>>;

  before(async () => {
    alice = await registerUser(base, 'ma_alice');
    bob = await registerUser(base, 'mb_bob');
    mod = await registerUser(base, 'mm_mod');

    // Grant the moderator role directly (the test DB is migrated, not seeded).
    await srv.execute(
      `INSERT INTO roles (name, description, is_system)
       VALUES ('moderator', 'Community moderator', TRUE)
       ON CONFLICT (name) DO NOTHING`,
    );
    const granted = await srv.execute(
      `INSERT INTO user_roles (user_id, role_id)
       SELECT $1, id FROM roles WHERE name = 'moderator'
       ON CONFLICT DO NOTHING`,
      [mod.id],
    );
    assert.equal(granted, 1);
  });

  it('alice reports bob', async () => {
    const res = await api(base, 'POST', '/api/v1/moderation/reports', {
      token: alice.accessToken,
      body: { targetType: 'user', targetId: bob.id, reason: 'Spam behaviour' },
    });
    assert.equal(res.status, 201);
    assert.equal(res.body.data.targetType, 'user');
    assert.equal(res.body.data.status, 'open');
    assert.equal(res.body.data.reporterId, alice.id);
  });

  it('a non-moderator cannot list reports', async () => {
    const res = await api(base, 'GET', '/api/v1/moderation/reports', {
      token: alice.accessToken,
    });
    assert.equal(res.status, 403);
    assert.equal(res.body.error.code, 'FORBIDDEN');
  });

  it('a moderator lists reports and resolves one', async () => {
    const list = await api(base, 'GET', '/api/v1/moderation/reports', {
      token: mod.accessToken,
    });
    assert.equal(list.status, 200);
    assert.equal(list.body.data.length, 1);
    const report = list.body.data[0];
    assert.equal(report.status, 'open');

    const resolved = await api(base, 'PATCH', `/api/v1/moderation/reports/${report.id}`, {
      token: mod.accessToken,
      body: { status: 'resolved', resolution: 'Reviewed — no action' },
    });
    assert.equal(resolved.status, 200);
    assert.equal(resolved.body.data.status, 'resolved');
    assert.equal(resolved.body.data.resolution, 'Reviewed — no action');
  });

  it('a non-moderator cannot take moderation actions', async () => {
    const res = await api(base, 'POST', '/api/v1/moderation/actions', {
      token: alice.accessToken,
      body: { targetUserId: bob.id, action: 'warn', reason: 'be nice' },
    });
    assert.equal(res.status, 403);
  });

  it('a moderator bans bob and his tokens stop working', async () => {
    const action = await api(base, 'POST', '/api/v1/moderation/actions', {
      token: mod.accessToken,
      body: { targetUserId: bob.id, action: 'ban', reason: 'Repeated harassment' },
    });
    assert.equal(action.status, 200);
    assert.equal(action.body.data.recorded, true);

    const after = await api(base, 'GET', '/api/v1/auth/me', { token: bob.accessToken });
    // Banning bumps token_version, so the old token is invalidated (401) before
    // the status guard (403) is even reached.
    assert.equal(after.status, 401);
    assert.match(after.body.error.message, /no longer valid/i);
  });

  it('a moderator restores bob and his account works again', async () => {
    const restore = await api(base, 'POST', '/api/v1/moderation/actions', {
      token: mod.accessToken,
      body: { targetUserId: bob.id, action: 'restore', reason: 'Appeal accepted' },
    });
    assert.equal(restore.status, 200);

    const login = await api(base, 'POST', '/api/v1/auth/login', {
      body: { email: bob.email, password: 'Sup3r-Secure-9' },
    });
    assert.equal(login.status, 200, 'bob should be able to log in after restore');
    assert.ok(login.body.data.accessToken);
  });
});

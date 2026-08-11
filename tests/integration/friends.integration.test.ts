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

describe('friends flow', () => {
  let alice: Awaited<ReturnType<typeof registerUser>>;
  let bob: Awaited<ReturnType<typeof registerUser>>;

  before(async () => {
    alice = await registerUser(base, 'fa_alice');
    bob = await registerUser(base, 'fb_bob');
  });

  it('searches for users by username', async () => {
    const res = await api(base, 'GET', `/api/v1/users/search?q=${bob.username.slice(0, 5)}`, {
      token: alice.accessToken,
    });
    assert.equal(res.status, 200);
    const usernames = res.body.data.map((u: { username: string }) => u.username);
    assert.ok(usernames.includes(bob.username));
  });

  it('reports no relationship before any interaction', async () => {
    const res = await api(base, 'GET', `/api/v1/friends/relationship/${bob.id}`, {
      token: alice.accessToken,
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.friendship, 'none');
    assert.equal(res.body.data.isBlockedByMe, false);
    assert.equal(res.body.data.isBlockedByThem, false);
  });

  it('bob sends a friend request to alice', async () => {
    const res = await api(base, 'POST', '/api/v1/friends/requests', {
      token: bob.accessToken,
      body: { userId: alice.id },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.status, 'pending');
  });

  it('alice sees the incoming request', async () => {
    const res = await api(base, 'GET', '/api/v1/friends/requests/incoming', {
      token: alice.accessToken,
    });
    assert.equal(res.status, 200);
    const items = res.body.data.items;
    assert.equal(items.length, 1);
    assert.equal(items[0].id, bob.id);
  });

  it('cannot accept a request that does not exist', async () => {
    // alice never sent bob a request, so accepting "alice's request" 404s
    // without leaking any request data to an unrelated party.
    const res = await api(base, 'POST', `/api/v1/friends/requests/${alice.id}`, {
      token: bob.accessToken,
      body: { action: 'accept' },
    });
    assert.equal(res.status, 404);
  });

  it('alice accepts and they become friends', async () => {
    const res = await api(base, 'POST', `/api/v1/friends/requests/${bob.id}`, {
      token: alice.accessToken,
      body: { action: 'accept' },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.status, 'accepted');
  });

  it('alice lists bob as a friend', async () => {
    const res = await api(base, 'GET', '/api/v1/friends', { token: alice.accessToken });
    assert.equal(res.status, 200);
    const usernames = res.body.data.items.map((f: { username: string }) => f.username);
    assert.ok(usernames.includes(bob.username));
  });

  it('bob blocks alice, then alice cannot message bob', async () => {
    const conv = await api(base, 'POST', '/api/v1/conversations/direct', {
      token: bob.accessToken,
      body: { userId: alice.id },
    });
    assert.equal(conv.status, 200);
    const convId = conv.body.data.id;

    const block = await api(base, 'POST', `/api/v1/friends/${alice.id}/block`, {
      token: bob.accessToken,
    });
    assert.equal(block.status, 200);

    const send = await api(base, 'POST', `/api/v1/conversations/${convId}/messages`, {
      token: alice.accessToken,
      body: { body: 'hello?' },
    });
    assert.equal(send.status, 403);
    assert.equal(send.body.error.code, 'BLOCKED_BY_USER');
  });

  it('bob lists alice in blocked', async () => {
    const res = await api(base, 'GET', '/api/v1/friends/blocked', { token: bob.accessToken });
    assert.equal(res.status, 200);
    const ids = res.body.data.items.map((b: { id: string }) => b.id);
    assert.ok(ids.includes(alice.id));
  });

  it('bob unblocks alice', async () => {
    const res = await api(base, 'DELETE', `/api/v1/friends/${alice.id}/block`, {
      token: bob.accessToken,
    });
    assert.equal(res.status, 200);
    const blocked = await api(base, 'GET', '/api/v1/friends/blocked', { token: bob.accessToken });
    const ids = blocked.body.data.items.map((b: { id: string }) => b.id);
    assert.ok(!ids.includes(alice.id));
  });

  it('alice can message bob again after unblock', async () => {
    const conv = await api(base, 'POST', '/api/v1/conversations/direct', {
      token: bob.accessToken,
      body: { userId: alice.id },
    });
    const convId = conv.body.data.id;
    const send = await api(base, 'POST', `/api/v1/conversations/${convId}/messages`, {
      token: alice.accessToken,
      body: { body: 'are you there?' },
    });
    assert.equal(send.status, 201);
    assert.ok(send.body.data.id);
  });
});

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

describe('notifications flow', () => {
  let alice: Awaited<ReturnType<typeof registerUser>>;
  let bob: Awaited<ReturnType<typeof registerUser>>;

  before(async () => {
    alice = await registerUser(base, 'na_alice');
    bob = await registerUser(base, 'nb_bob');
  });

  it('starts with zero unread notifications', async () => {
    const res = await api(base, 'GET', '/api/v1/notifications/unread-count', {
      token: alice.accessToken,
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.unreadCount, 0);
  });

  it('alice receives a notification when bob sends a friend request', async () => {
    const req = await api(base, 'POST', '/api/v1/friends/requests', {
      token: bob.accessToken,
      body: { userId: alice.id },
    });
    assert.equal(req.status, 200);

    const unread = await api(base, 'GET', '/api/v1/notifications/unread-count', {
      token: alice.accessToken,
    });
    assert.equal(unread.body.data.unreadCount, 1);

    const list = await api(base, 'GET', '/api/v1/notifications', { token: alice.accessToken });
    assert.equal(list.status, 200);
    assert.equal(list.body.data.length, 1);
    const notif = list.body.data[0];
    assert.equal(notif.type, 'friend_request');
    assert.equal(notif.actorId, bob.id);
    assert.equal(notif.readAt, null);
  });

  it('alice marks the notification read', async () => {
    const list = await api(base, 'GET', '/api/v1/notifications', { token: alice.accessToken });
    const id = list.body.data[0].id;
    const res = await api(base, 'POST', '/api/v1/notifications/read', {
      token: alice.accessToken,
      body: { notificationId: id },
    });
    assert.equal(res.status, 200);
    const unread = await api(base, 'GET', '/api/v1/notifications/unread-count', {
      token: alice.accessToken,
    });
    assert.equal(unread.body.data.unreadCount, 0);
  });

  it('mark-all clears a batch of unread notifications', async () => {
    // alice accepts bob's request; the 'friend_accepted' notification is
    // delivered to the requester (bob), so bob gains one unread.
    const accept = await api(base, 'POST', `/api/v1/friends/requests/${bob.id}`, {
      token: alice.accessToken,
      body: { action: 'accept' },
    });
    assert.equal(accept.status, 200);

    const unreadBefore = await api(base, 'GET', '/api/v1/notifications/unread-count', {
      token: bob.accessToken,
    });
    assert.equal(unreadBefore.body.data.unreadCount, 1);

    const res = await api(base, 'POST', '/api/v1/notifications/read-all', {
      token: bob.accessToken,
    });
    assert.equal(res.status, 200);
    assert.ok(res.body.data.updated >= 1);

    const unreadAfter = await api(base, 'GET', '/api/v1/notifications/unread-count', {
      token: bob.accessToken,
    });
    assert.equal(unreadAfter.body.data.unreadCount, 0);
  });
});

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

describe('conversations and messages', () => {
  let alice: Awaited<ReturnType<typeof registerUser>>;
  let bob: Awaited<ReturnType<typeof registerUser>>;
  let carol: Awaited<ReturnType<typeof registerUser>>;
  let convId: string;

  before(async () => {
    alice = await registerUser(base, 'ca_alice');
    bob = await registerUser(base, 'cb_bob');
    carol = await registerUser(base, 'cc_carol');
  });

  it('creates a direct conversation', async () => {
    const res = await api(base, 'POST', '/api/v1/conversations/direct', {
      token: alice.accessToken,
      body: { userId: bob.id },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.type, 'direct');
    assert.ok(res.body.data.id);
    convId = res.body.data.id;
  });

  it('reuses the existing direct conversation on a second create', async () => {
    const res = await api(base, 'POST', '/api/v1/conversations/direct', {
      token: alice.accessToken,
      body: { userId: bob.id },
    });
    assert.equal(res.body.data.id, convId);
  });

  it('alice sends a message (201)', async () => {
    const res = await api(base, 'POST', `/api/v1/conversations/${convId}/messages`, {
      token: alice.accessToken,
      body: { body: 'hello bob!' },
    });
    assert.equal(res.status, 201);
    assert.equal(res.body.data.body, 'hello bob!');
    assert.equal(res.body.data.sender.id, alice.id);
  });

  it('bob sees the conversation in his list', async () => {
    const res = await api(base, 'GET', '/api/v1/conversations', { token: bob.accessToken });
    assert.equal(res.status, 200);
    const ids = res.body.data.map((c: { conversation: { id: string } }) => c.conversation.id);
    assert.ok(ids.includes(convId));
  });

  it('bob reads the messages in the conversation', async () => {
    const res = await api(base, 'GET', `/api/v1/conversations/${convId}/messages`, {
      token: bob.accessToken,
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.length, 1);
    assert.equal(res.body.data[0].body, 'hello bob!');
  });

  it('bob marks messages read', async () => {
    const list = await api(base, 'GET', `/api/v1/conversations/${convId}/messages`, {
      token: bob.accessToken,
    });
    const upTo = list.body.data[0].id;
    const res = await api(base, 'POST', `/api/v1/conversations/${convId}/messages/read`, {
      token: bob.accessToken,
      body: { upToMessageId: upTo },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.updated, 1);
  });

  it('alice reacts to her message', async () => {
    const list = await api(base, 'GET', `/api/v1/conversations/${convId}/messages`, {
      token: alice.accessToken,
    });
    const msgId = list.body.data[0].id;
    const res = await api(base, 'POST', `/api/v1/conversations/${convId}/messages/${msgId}/reactions`, {
      token: alice.accessToken,
      body: { emoji: '👍' },
    });
    assert.equal(res.status, 200);
    const after = await api(base, 'GET', `/api/v1/conversations/${convId}/messages`, {
      token: alice.accessToken,
    });
    const msg = after.body.data[0];
    assert.equal(msg.reactionCounts['👍'], 1);
    assert.ok(msg.myReactions.includes('👍'));
  });

  it('bob cannot create a direct conversation with himself', async () => {
    const res = await api(base, 'POST', '/api/v1/conversations/direct', {
      token: bob.accessToken,
      body: { userId: bob.id },
    });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'SELF_OPERATION');
  });

  it('alice creates a group conversation and invites carol', async () => {
    const res = await api(base, 'POST', '/api/v1/conversations/group', {
      token: alice.accessToken,
      body: { name: 'Trip Planning', memberIds: [carol.id] },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.type, 'group');
    assert.equal(res.body.data.name, 'Trip Planning');
  });

  it('carol can send a message to the group', async () => {
    const conv = await api(base, 'GET', '/api/v1/conversations', { token: carol.accessToken });
    const group = conv.body.data.find((c: { conversation: { type: string } }) => c.conversation.type === 'group');
    assert.ok(group, 'carol should see the group conversation');
    const res = await api(base, 'POST', `/api/v1/conversations/${group.conversation.id}/messages`, {
      token: carol.accessToken,
      body: { body: 'I am in!' },
    });
    assert.equal(res.status, 201);
  });

  it('searches messages via full-text search', async () => {
    const res = await api(base, 'GET', `/api/v1/search/messages?q=hello&conversationId=${convId}`, {
      token: bob.accessToken,
    });
    assert.equal(res.status, 200);
    const bodies = res.body.data.map((m: { body: string | null }) => m.body ?? '');
    assert.ok(bodies.some((b: string) => b.includes('hello')));
  });
});

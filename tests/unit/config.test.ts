import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseRedisUrl, parseDatabaseUrl } from '../../src/core/config.js';
import { encodeCursor, decodeCursor, resolveLimit, parsePositiveInt } from '../../src/core/http.js';

describe('parseRedisUrl', () => {
  it('parses host and port', () => {
    assert.deepEqual(parseRedisUrl('redis://localhost:6379'), {
      host: 'localhost',
      port: 6379,
      password: undefined,
      db: undefined,
    });
  });

  it('parses credentials and db index', () => {
    assert.deepEqual(parseRedisUrl('rediss://:s3cret@cache.example.com:6380/2'), {
      host: 'cache.example.com',
      port: 6380,
      password: 's3cret',
      db: 2,
    });
  });

  it('defaults port to 6379', () => {
    assert.equal(parseRedisUrl('redis://host').port, 6379);
  });

  it('URL-decodes credentials', () => {
    const parsed = parseRedisUrl('redis://:p%40ss@host/0');
    assert.equal(parsed.password, 'p@ss');
  });
});

describe('parseDatabaseUrl', () => {
  it('parses full postgres URL', () => {
    assert.deepEqual(parseDatabaseUrl('postgresql://user:pw@localhost:5432/streetchat'), {
      host: 'localhost',
      port: 5432,
      user: 'user',
      password: 'pw',
      database: 'streetchat',
    });
  });

  it('defaults user to postgres and port to 5432', () => {
    assert.deepEqual(parseDatabaseUrl('postgres:///app'), {
      host: '',
      port: 5432,
      user: 'postgres',
      password: '',
      database: 'app',
    });
  });
});

describe('cursor helpers', () => {
  it('round-trips encode/decode', () => {
    const keys = ['2026-08-09T12:00:00.000Z', 'abc-123'];
    assert.deepEqual(decodeCursor(encodeCursor(keys)), keys);
  });

  it('decodeCursor returns null for garbage', () => {
    assert.equal(decodeCursor('!!not-base64!!'), null);
    assert.equal(decodeCursor(undefined), null);
    assert.equal(decodeCursor('e30'), null); // '{}' is not an array
  });
});

describe('parsePositiveInt', () => {
  it('parses valid numbers and falls back otherwise', () => {
    assert.equal(parsePositiveInt('25', 50), 25);
    assert.equal(parsePositiveInt(undefined, 50), 50);
    assert.equal(parsePositiveInt('0', 50), 50);
    assert.equal(parsePositiveInt('-3', 50), 50);
    assert.equal(parsePositiveInt('abc', 50), 50);
  });
});

describe('resolveLimit', () => {
  it('clamps to max and defaults', () => {
    assert.equal(resolveLimit({ query: { limit: '10' } } as never, 200, 50), 10);
    assert.equal(resolveLimit({ query: {} } as never, 200, 50), 50);
    assert.equal(resolveLimit({ query: { limit: '999' } } as never, 200, 50), 200);
    assert.equal(resolveLimit({ query: { limit: '0' } } as never, 200, 50), 50);
  });
});

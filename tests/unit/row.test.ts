import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { cast, mapRow, pgArray, snakeToCamel } from '../../src/core/row.js';

describe('row casts', () => {
  it('cast.text normalizes null/undefined', () => {
    assert.equal(cast.text('x'), 'x');
    assert.equal(cast.text(null), null);
    assert.equal(cast.text(undefined), null);
    assert.equal(cast.textOrEmpty(null), '');
  });

  it('cast.int parses numbers and rejects garbage', () => {
    assert.equal(cast.int('42'), 42);
    assert.equal(cast.int('0'), 0);
    assert.equal(cast.int(null), null);
    assert.equal(cast.int('abc'), null);
    assert.equal(cast.intOrZero(undefined), 0);
  });

  it('cast.bool handles pg truthy strings', () => {
    assert.equal(cast.bool('t'), true);
    assert.equal(cast.bool('true'), true);
    assert.equal(cast.bool('1'), true);
    assert.equal(cast.bool('f'), false);
    assert.equal(cast.bool('false'), false);
    assert.equal(cast.bool('0'), false);
    assert.equal(cast.bool(null), null);
    assert.equal(cast.boolOrFalse(null), false);
  });

  it('cast.date parses ISO timestamps', () => {
    const d = cast.date('2026-08-09T12:00:00.000Z');
    assert.ok(d instanceof Date);
    assert.equal(d?.toISOString(), '2026-08-09T12:00:00.000Z');
    assert.equal(cast.date('not-a-date'), null);
    assert.equal(cast.date(null), null);
  });

  it('cast.json parses JSON and returns null on failure', () => {
    assert.deepEqual(cast.json('{"a":1}'), { a: 1 });
    assert.equal(cast.json('{broken'), null);
    assert.deepEqual(cast.jsonOrEmpty(null), {});
  });
});

describe('snakeToCamel', () => {
  it('converts snake_case to camelCase', () => {
    assert.equal(snakeToCamel('created_at'), 'createdAt');
    assert.equal(snakeToCamel('password_hash'), 'passwordHash');
    assert.equal(snakeToCamel('id'), 'id');
  });
});

describe('mapRow', () => {
  it('maps columns by exact name or snake_case form', () => {
    const row = { id: 'u1', password_hash: 'hash', created_at: '2026-08-09T00:00:00.000Z' };
    const out = mapRow<{ id: string; passwordHash: string; createdAt: string }>(row, {
      id: cast.text,
      passwordHash: cast.text,
      createdAt: cast.text,
    });
    assert.equal(out.id, 'u1');
    assert.equal(out.passwordHash, 'hash');
    assert.equal(out.createdAt, '2026-08-09T00:00:00.000Z');
  });

  it('passes through unmapped columns raw', () => {
    const out = mapRow<{ raw: string }>({ raw: 'v' }, {});
    assert.equal(out.raw, 'v');
  });
});

describe('pgArray', () => {
  it('renders a simple array literal', () => {
    assert.equal(pgArray(['a', 'b']), '{a,b}');
  });

  it('quotes values with special characters', () => {
    assert.equal(pgArray(['a,b', 'c']), '{"a,b",c}');
    assert.equal(pgArray(['has "quote"']), '{"has \\"quote\\""}');
    assert.equal(pgArray(['a', 'b', 'c']), '{a,b,c}');
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  registerBodySchema,
  loginBodySchema,
  refreshBodySchema,
  resetPasswordSchema,
  registerDeviceSchema,
} from '../../src/modules/auth/auth.schema.js';

const validRegister = {
  email: 'alice@example.com',
  password: 'Sup3r-Secure-9',
  displayName: 'Alice',
  username: 'alice_01',
};

describe('registerBodySchema', () => {
  it('accepts a valid payload', () => {
    const res = registerBodySchema.safeParse(validRegister);
    assert.equal(res.success, true);
  });

  it('rejects an invalid email', () => {
    const res = registerBodySchema.safeParse({ ...validRegister, email: 'not-an-email' });
    assert.equal(res.success, false);
  });

  it('rejects short passwords', () => {
    const res = registerBodySchema.safeParse({ ...validRegister, password: 'short1' });
    assert.equal(res.success, false);
  });

  it('rejects passwords without letters or numbers', () => {
    assert.equal(registerBodySchema.safeParse({ ...validRegister, password: '12345678' }).success, false);
    assert.equal(registerBodySchema.safeParse({ ...validRegister, password: 'abcdefgh' }).success, false);
  });

  it('rejects usernames with uppercase or special characters', () => {
    assert.equal(registerBodySchema.safeParse({ ...validRegister, username: 'Alice' }).success, false);
    assert.equal(registerBodySchema.safeParse({ ...validRegister, username: 'ali ce' }).success, false);
    assert.equal(registerBodySchema.safeParse({ ...validRegister, username: 'ab' }).success, false);
  });

  it('accepts a valid locale', () => {
    assert.equal(registerBodySchema.safeParse({ ...validRegister, locale: 'en-US' }).success, true);
    assert.equal(registerBodySchema.safeParse({ ...validRegister, locale: 'en' }).success, true);
    assert.equal(registerBodySchema.safeParse({ ...validRegister, locale: 'x' }).success, false);
    assert.equal(registerBodySchema.safeParse({ ...validRegister, locale: 'en1' }).success, false);
  });
});

describe('loginBodySchema', () => {
  it('requires email and password', () => {
    assert.equal(loginBodySchema.safeParse({ email: 'a@b.co', password: 'x' }).success, true);
    assert.equal(loginBodySchema.safeParse({ email: 'a@b.co' }).success, false);
    assert.equal(loginBodySchema.safeParse({ email: 'a@b.co', password: '' }).success, false);
  });
});

describe('refreshBodySchema', () => {
  it('requires a token of at least 20 chars', () => {
    assert.equal(refreshBodySchema.safeParse({ refreshToken: 'a'.repeat(20) }).success, true);
    assert.equal(refreshBodySchema.safeParse({ refreshToken: 'short' }).success, false);
  });
});

describe('resetPasswordSchema', () => {
  it('enforces the same password policy as register', () => {
    const base = { token: 't'.repeat(24) };
    assert.equal(resetPasswordSchema.safeParse({ ...base, password: 'Sup3r-Secure-9' }).success, true);
    assert.equal(resetPasswordSchema.safeParse({ ...base, password: '12345678' }).success, false);
    assert.equal(resetPasswordSchema.safeParse({ ...base, token: 'short' }).success, false);
  });
});

describe('registerDeviceSchema', () => {
  it('validates platform + token', () => {
    assert.equal(registerDeviceSchema.safeParse({ platform: 'ios', token: 'tok1234567890' }).success, true);
    assert.equal(registerDeviceSchema.safeParse({ platform: 'web', token: 'tok1234567890' }).success, true);
    assert.equal(registerDeviceSchema.safeParse({ platform: 'desktop', token: 'tok1234567890' }).success, false);
    assert.equal(registerDeviceSchema.safeParse({ platform: 'ios', token: 'short' }).success, false);
  });
});

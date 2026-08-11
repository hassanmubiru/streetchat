import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PasswordHasher } from '../../src/security/password.js';

describe('PasswordHasher', () => {
  it('hashes and verifies a correct password', async () => {
    const hash = await PasswordHasher.hash('Sup3r-Secure-Pass!');
    assert.match(hash, /^scrypt\$/);
    assert.equal(await PasswordHasher.verify('Sup3r-Secure-Pass!', hash), true);
  });

  it('rejects a wrong password', async () => {
    const hash = await PasswordHasher.hash('Correct-Horse-9');
    assert.equal(await PasswordHasher.verify('Wrong-Horse-9', hash), false);
  });

  it('produces a unique salt per hash', async () => {
    const a = await PasswordHasher.hash('same-password-1');
    const b = await PasswordHasher.hash('same-password-1');
    assert.notEqual(a, b);
  });

  it('returns false for a malformed hash', async () => {
    assert.equal(await PasswordHasher.verify('anything', 'not-a-hash'), false);
    assert.equal(await PasswordHasher.verify('anything', 'scrypt$1$1$1$1'), false);
  });

  it('returns false for a hash with bad parameters', async () => {
    const malformed = 'bcrypt$10$abcd$efgh$ijkl$mno$pqr';
    assert.equal(await PasswordHasher.verify('anything', malformed), false);
  });
});

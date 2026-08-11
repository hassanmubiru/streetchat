import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb) as (
  password: string | Buffer,
  salt: Buffer,
  keylen: number,
  options: { N: number; r: number; p: number; maxmem: number },
) => Promise<Buffer>;

/**
 * Password hashing with Node's built-in scrypt (Argon2/Bcrypt-grade CPU/memory
 * cost, zero native dependencies). Format:
 *
 *   scrypt$N$r$p$maxmem$<salt base64url>$<hash base64url>
 *
 * Parameters follow the libsodium/OWASP recommendation for interactive logins
 * (N = 2^15, r = 8, p = 1) with a generous maxmem ceiling.
 */

const N = 1 << 15; // 32768
const r = 8;
const p = 1;
const KEYLEN = 64;
const MAXMEM = 256 * 1024 * 1024; // 256 MiB

function serialize(n: number, rOpt: number, pOpt: number, maxmem: number, salt: Buffer, hash: Buffer): string {
  return [
    'scrypt',
    String(n),
    String(rOpt),
    String(pOpt),
    String(maxmem),
    salt.toString('base64url'),
    hash.toString('base64url'),
  ].join('$');
}

function parse(encoded: string): {
  n: number;
  r: number;
  p: number;
  maxmem: number;
  salt: Buffer;
  hash: Buffer;
} {
  const parts = encoded.split('$');
  if (parts.length !== 7 || parts[0] !== 'scrypt') {
    throw new Error('Invalid password hash format');
  }
  const [, nStr, rStr, pStr, maxmemStr, saltB64, hashB64] = parts;
  const n = Number(nStr);
  const rOpt = Number(rStr);
  const pOpt = Number(pStr);
  const maxmem = Number(maxmemStr);
  if (!n || !rOpt || !pOpt || !maxmem || !saltB64 || !hashB64) {
    throw new Error('Invalid password hash parameters');
  }
  return {
    n,
    r: rOpt,
    p: pOpt,
    maxmem,
    salt: Buffer.from(saltB64, 'base64url'),
    hash: Buffer.from(hashB64, 'base64url'),
  };
}

export class PasswordHasher {
  static async hash(password: string): Promise<string> {
    const salt = randomBytes(16);
    const hash = await scrypt(password, salt, KEYLEN, { N, r, p, maxmem: MAXMEM });
    return serialize(N, r, p, MAXMEM, salt, hash);
  }

  static async verify(password: string, encoded: string): Promise<boolean> {
    let params: ReturnType<typeof parse>;
    try {
      params = parse(encoded);
    } catch {
      return false;
    }
    const candidate = await scrypt(password, params.salt, params.hash.length, {
      N: params.n,
      r: params.r,
      p: params.p,
      maxmem: params.maxmem,
    });
    return candidate.length === params.hash.length && timingSafeEqual(candidate, params.hash);
  }
}

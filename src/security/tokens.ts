import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { JwtService, RefreshTokenService, type AuditEventDetails } from 'streetjs';
import { getConfig } from '../core/config.js';
import { getDatabase } from '../infra/db.js';
import { ApiError, ErrorCode, unauthorized } from '../core/errors.js';
import type { AuthContextUser } from '../core/domain.js';

/**
 * Access (JWT) + refresh (opaque, hashed) token lifecycle.
 *
 * Access tokens carry `sub`, `email`, `username`, `roles` and `ver`
 * (token_version). The `ver` claim lets the platform invalidate outstanding
 * tokens instantly on password change, logout-all, role change or ban.
 *
 * Refresh tokens are stored hashed in PostgreSQL via the StreetJS
 * `RefreshTokenService`, which implements rotation with replay detection
 * (a replayed token revokes its whole family).
 */

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

type AccessClaims = {
  sub: string;
  email: string;
  username: string;
  roles: string[];
  ver: number;
  jti: string;
  type: 'access';
  [key: string]: unknown;
};

export class TokenService {
  private readonly accessJwt: JwtService;
  private readonly refresh: RefreshTokenService;
  private readonly accessTtlSeconds: number;
  private readonly issuer: string;
  private readonly audience: string;

  constructor() {
    const cfg = getConfig();
    this.accessJwt = new JwtService(cfg.JWT_ACCESS_SECRET);
    const refreshJwt = new JwtService(cfg.JWT_REFRESH_SECRET);
    this.refresh = new RefreshTokenService(getDatabase().pool, refreshJwt, {
      accessTokenTtlMs: cfg.JWT_ACCESS_TTL_SECONDS * 1000,
      refreshTokenTtlMs: cfg.JWT_REFRESH_TTL_DAYS * 24 * 60 * 60 * 1000,
    });
    this.accessTtlSeconds = cfg.JWT_ACCESS_TTL_SECONDS;
    this.issuer = cfg.JWT_ISSUER;
    this.audience = cfg.JWT_AUDIENCE;
  }

  signAccessToken(user: Pick<AuthContextUser, 'id' | 'email' | 'username' | 'roles' | 'tokenVersion'>): string {
    const claims: AccessClaims = {
      sub: user.id,
      email: user.email,
      username: user.username,
      roles: user.roles,
      ver: user.tokenVersion,
      jti: randomUUID(),
      type: 'access',
    };
    return this.accessJwt.sign(claims, {
      expiresInSeconds: this.accessTtlSeconds,
      issuer: this.issuer,
      audience: this.audience,
    });
  }

  verifyAccessToken(token: string): AccessClaims | null {
    const payload = this.accessJwt.verify(token, {
      issuer: this.issuer,
      audience: this.audience,
    });
    if (!payload?.sub || payload['type'] !== 'access') return null;
    return payload as unknown as AccessClaims;
  }

  /** Issue a fresh access+refresh pair, optionally reusing a refresh family. */
  async issuePair(user: AuthContextUser, familyId?: string): Promise<TokenPair> {
    const issued = await this.refresh.issue(user.id, familyId);
    const accessToken = this.signAccessToken(user);
    return {
      accessToken,
      refreshToken: issued.refreshToken,
      expiresIn: this.accessTtlSeconds,
    };
  }

  /** Rotate a refresh token; throws {@link ApiError} on replay or expiry. */
  async rotatePair(
    rawRefreshToken: string,
    auditContext: AuditEventDetails = {},
  ): Promise<{ userId: string; refreshToken: string; expiresIn: number }> {
    try {
      const rotated = await this.refresh.rotate(rawRefreshToken, auditContext);
      const sub = this.accessJwt.decode(rotated.accessToken)?.sub;
      if (!sub) throw unauthorized('Invalid or expired refresh token');
      return {
        refreshToken: rotated.refreshToken,
        expiresIn: this.accessTtlSeconds,
        userId: sub,
      };
    } catch (err) {
      if ((err as Error).name === 'TokenReplayError') {
        throw new ApiError(401, 'Refresh token reuse detected; session revoked', {
          code: ErrorCode.TOKEN_REPLAY,
        });
      }
      const message = (err as Error).message ?? '';
      if (message.includes('expired') || message.includes('not found')) {
        throw unauthorized('Invalid or expired refresh token');
      }
      throw err;
    }
  }

  /** Revoke a specific refresh token (logout of a single device). */
  async revokeRefreshToken(rawRefreshToken: string): Promise<void> {
    const hash = createHash('sha256').update(rawRefreshToken).digest('hex');
    const db = getDatabase();
    const res = await db.execute(
      `UPDATE street_refresh_tokens SET revoked_at = NOW() WHERE token_hash = $1 AND revoked_at IS NULL`,
      [hash],
    );
    if (res === 0) {
      // Unknown or already-revoked token — treat as idempotent success.
      return;
    }
    const family = await db.row(`SELECT family_id FROM street_refresh_tokens WHERE token_hash = $1`, [hash]);
    if (family) {
      await db.execute(
        `UPDATE sessions SET revoked_at = NOW() WHERE refresh_token_family = $1 AND revoked_at IS NULL`,
        [family['family_id']],
      );
    }
  }

  async revokeAllForUser(userId: string): Promise<void> {
    await this.refresh.revokeAll(userId);
    await getDatabase().execute(`UPDATE sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL`, [userId]);
    await getDatabase().execute(`UPDATE users SET token_version = token_version + 1, updated_at = clock_timestamp() WHERE id = $1`, [userId]);
  }

  async revokeFamily(familyId: string): Promise<void> {
    await this.refresh.revokeFamily(familyId);
  }
}

let tokens: TokenService | null = null;

export function createTokenService(): TokenService {
  tokens = new TokenService();
  return tokens;
}

export function getTokenService(): TokenService {
  if (!tokens) return createTokenService();
  return tokens;
}

export function resetTokenService(): void {
  tokens = null;
}

/** Generate a single-use opaque token and return { raw, hash }. */
export function generateOpaqueToken(): { raw: string; hash: string } {
  const raw = randomBytes(32).toString('base64url');
  return { raw, hash: createHash('sha256').update(raw).digest('hex') };
}

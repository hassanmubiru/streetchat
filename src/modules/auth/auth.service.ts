import { randomUUID, createHash } from 'node:crypto';
import { getConfig } from '../../core/config.js';
import { getDatabase } from '../../infra/db.js';
import { getEmailSender } from '../../infra/mail.js';
import { getLogger } from '../../core/logger.js';
import { getJobRegistry, JOB_TYPES } from '../../infra/jobs.js';
import { getAuditService } from '../../services/audit.service.js';
import { getTokenService, generateOpaqueToken, type TokenService } from '../../security/tokens.js';
import { PasswordHasher } from '../../security/password.js';
import { invalidateUserCache } from '../../security/guards.js';
import { getUserRepository } from '../users/users.repo.js';
import { cast } from '../../core/row.js';
import {
  ApiError,
  ErrorCode,
  alreadyExists,
  invalidCredentials,
  unauthorized,
} from '../../core/errors.js';
import type { AuthContextUser } from '../../core/domain.js';

/**
 * Authentication flows: registration, login, token refresh, logout, email
 * verification and password reset. All state transitions run inside database
 * transactions and are audited.
 */

export interface AuthResult {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  user: PublicUser;
}

export interface PublicUser {
  id: string;
  email: string;
  displayName: string;
  username: string;
  avatarUrl: string | null;
  bio: string | null;
  emailVerified: boolean;
  status: string;
  roles: string[];
  createdAt: string;
}

export function toPublicUser(user: {
  id: string;
  email: string;
  displayName: string;
  username: string;
  avatarUrl: string | null;
  bio: string | null;
  emailVerifiedAt: Date | null;
  status: string;
  createdAt: Date;
  roles?: string[];
}, roles: string[] = []): PublicUser {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    username: user.username,
    avatarUrl: user.avatarUrl,
    bio: user.bio,
    emailVerified: user.emailVerifiedAt !== null,
    status: user.status,
    roles: user.roles ?? roles,
    createdAt: user.createdAt.toISOString(),
  };
}

export class AuthService {
  constructor(private readonly tokens: TokenService = getTokenService()) {}

  // --- Registration -----------------------------------------------------------

  async register(input: {
    email: string;
    password: string;
    displayName: string;
    username: string;
    locale?: string;
  }): Promise<AuthResult> {
    const db = getDatabase();
    const repo = getUserRepository();

    if (await repo.emailExists(input.email)) {
      throw alreadyExists('An account with this email already exists');
    }
    if (await repo.usernameExists(input.username)) {
      throw alreadyExists('This username is already taken');
    }

    const passwordHash = await PasswordHasher.hash(input.password);

    const created = await db.transaction(async (conn) => {
      const res = await conn.query(
        `INSERT INTO users (email, password_hash, display_name, username, locale)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, email, display_name, username, avatar_url, bio, email_verified_at, status, created_at`,
        [input.email, passwordHash, input.displayName, input.username, input.locale ?? 'en'],
      );
      const row = res.rows[0];
      if (!row) throw new Error('failed to create user');
      const user = {
        id: row['id'] ?? '',
        email: row['email'] ?? '',
        username: row['username'] ?? '',
        displayName: row['display_name'] ?? '',
        avatarUrl: cast.text(row['avatar_url']),
        bio: cast.text(row['bio']),
        emailVerifiedAt: cast.date(row['email_verified_at']),
        status: row['status'] ?? 'active',
        createdAt: cast.date(row['created_at']) ?? new Date(),
      };

      const role = await conn.query(`SELECT id FROM roles WHERE name = 'member'`);
      const memberRoleId = role.rows[0]?.['id'] ?? null;
      if (memberRoleId) {
        await conn.query(
          `INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
          [user.id, memberRoleId],
        );
      }
      return { user, memberRoleId };
    });

    // Fire off a verification email asynchronously (never blocks registration).
    const verification = await this.createVerificationToken(created.user.id, true);
    if (verification) {
      void this.sendVerificationEmail(created.user.email, verification.raw).catch(() => undefined);
    }

    const authCtx: AuthContextUser = {
      id: created.user.id,
      email: created.user.email,
      username: created.user.username,
      roles: created.memberRoleId ? ['member'] : [],
      status: 'active',
      tokenVersion: 0,
    };
    const pair = await this.issueAndRecordSession(authCtx);
    return { ...pair, user: toPublicUser(created.user, authCtx.roles) };
  }

  // --- Login / refresh / logout -------------------------------------------------

  async login(input: { email: string; password: string }, meta: { ip?: string | null; userAgent?: string | null; deviceName?: string | null } = {}): Promise<AuthResult> {
    const repo = getUserRepository();
    const user = await repo.findByEmail(input.email);
    const valid = user ? await PasswordHasher.verify(input.password, user.passwordHash) : false;

    if (!user || !valid) {
      await getAuditService().loginFailure({ ip: meta.ip ?? undefined, userAgent: meta.userAgent ?? undefined });
      throw invalidCredentials();
    }

    if (user.status === 'banned') {
      throw new ApiError(403, 'This account has been banned', { code: ErrorCode.ACCOUNT_BANNED });
    }
    if (user.status === 'suspended') {
      throw new ApiError(403, 'This account is suspended', { code: ErrorCode.ACCOUNT_SUSPENDED });
    }
    if (user.status === 'deleted') {
      throw invalidCredentials();
    }

    const authCtx = (await repo.authContext(user.id))!;
    const pair = await this.issueAndRecordSession(authCtx, meta);
    await getAuditService().loginSuccess({ actorId: user.id, ip: meta.ip ?? undefined, userAgent: meta.userAgent ?? undefined });
    return { ...pair, user: toPublicUser(user, authCtx.roles) };
  }

  async refresh(rawRefreshToken: string, meta: { ip?: string | null; userAgent?: string | null } = {}): Promise<AuthResult> {
    const db = getDatabase();
    // Resolve the refresh family before rotation for session bookkeeping.
    const familyRow = await db.row(
      `SELECT family_id FROM street_refresh_tokens WHERE token_hash = $1`,
      [sha256Token(rawRefreshToken)],
    );
    const familyId = familyRow?.['family_id'] ?? null;

    const rotated = await this.tokens.rotatePair(rawRefreshToken, {
      ip: meta.ip ?? undefined,
      userAgent: meta.userAgent ?? undefined,
    });
    const repo = getUserRepository();
    const user = await repo.findById(rotated.userId);
    if (!user || user.status !== 'active') {
      throw unauthorized('Account unavailable');
    }
    const authCtx = (await repo.authContext(user.id))!;
    const accessToken = this.tokens.signAccessToken(authCtx);
    if (familyId) {
      await db.execute(
        `UPDATE sessions SET last_used_at = clock_timestamp() WHERE user_id = $1 AND refresh_token_family = $2`,
        [user.id, familyId],
      );
    }
    await getAuditService().tokenRefresh({ actorId: user.id, ip: meta.ip ?? undefined, userAgent: meta.userAgent ?? undefined });
    return {
      accessToken,
      refreshToken: rotated.refreshToken,
      expiresIn: rotated.expiresIn,
      user: toPublicUser(user, authCtx.roles),
    };
  }

  async logout(rawRefreshToken: string, meta: { ip?: string | null; userAgent?: string | null } = {}): Promise<void> {
    await this.tokens.revokeRefreshToken(rawRefreshToken);
    const claims = await this.userIdFromRefreshToken(rawRefreshToken);
    if (claims) {
      await getAuditService().logout({ actorId: claims, ip: meta.ip ?? undefined, userAgent: meta.userAgent ?? undefined });
    }
  }

  async logoutAll(userId: string, meta: { ip?: string | null; userAgent?: string | null } = {}): Promise<void> {
    await this.tokens.revokeAllForUser(userId);
    await invalidateUserCache(userId);
    await getAuditService().logout({ actorId: userId, ip: meta.ip ?? undefined, userAgent: meta.userAgent ?? undefined });
  }

  // --- Email verification -------------------------------------------------------

  private async createVerificationToken(userId: string, silent = false): Promise<{ raw: string; hash: string } | null> {
    const { raw, hash } = generateOpaqueToken();
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    try {
      await getDatabase().execute(
        `INSERT INTO email_verifications (user_id, token_hash, expires_at) VALUES ($1, $2, $3)`,
        [userId, hash, expiresAt.toISOString()],
      );
      return { raw, hash };
    } catch (err) {
      if (!silent) throw err;
      return null;
    }
  }

  async verifyEmail(rawToken: string): Promise<void> {
    const row = await getDatabase().row(
      `SELECT id, user_id, expires_at, used_at FROM email_verifications WHERE token_hash = $1`,
      [sha256Token(rawToken)],
    );
    if (!row || row['used_at'] !== null || !row['expires_at']) {
      throw new ApiError(422, 'Verification link is invalid or already used', { code: ErrorCode.TOKEN_INVALID });
    }
    if (new Date(row['expires_at']) < new Date()) {
      throw new ApiError(422, 'Verification link has expired', { code: ErrorCode.TOKEN_EXPIRED });
    }
    const userId = row['user_id']!;
    await getDatabase().transaction(async (conn) => {
      await conn.query(
        `UPDATE email_verifications SET used_at = clock_timestamp() WHERE id = $1`,
        [row['id']],
      );
      await conn.query(
        `UPDATE users SET email_verified_at = clock_timestamp(), updated_at = clock_timestamp() WHERE id = $1 AND email_verified_at IS NULL`,
        [userId],
      );
    });
    await invalidateUserCache(userId);
  }

  async resendVerification(userId: string): Promise<void> {
    const repo = getUserRepository();
    const user = await repo.findById(userId);
    if (!user) throw new ApiError(404, 'User not found');
    if (user.emailVerifiedAt) {
      throw new ApiError(409, 'Email is already verified', { code: ErrorCode.EMAIL_ALREADY_VERIFIED });
    }
    const verification = await this.createVerificationToken(userId);
    if (verification) {
      await this.sendVerificationEmail(user.email, verification.raw);
    }
  }

  private async sendVerificationEmail(email: string, rawToken: string): Promise<void> {
    if (!getEmailSender().available) {
      getLogger().warn('email provider unavailable; skipping verification email', { email });
      return;
    }
    const cfg = getConfig();
    const url = `${cfg.EMAIL_FRONTEND_URL.replace(/\/+$/, '')}/verify-email?token=${encodeURIComponent(rawToken)}`;
    await getJobRegistry().enqueue(JOB_TYPES.SEND_EMAIL, {
      to: email,
      subject: 'Verify your StreetChat email',
      text: `Welcome to StreetChat! Confirm your email by visiting: ${url}`,
      html: buildEmailHtml('Verify your email', `Confirm your email address to activate your StreetChat account.`, url, 'Verify email'),
    });
  }

  // --- Password reset ------------------------------------------------------------

  async requestPasswordReset(email: string, meta: { ip?: string | null; userAgent?: string | null } = {}): Promise<void> {
    const repo = getUserRepository();
    const user = await repo.findByEmail(email);
    // Always return success to avoid user enumeration.
    if (!user) return;
    const { raw, hash } = generateOpaqueToken();
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000);
    await getDatabase().execute(
      `INSERT INTO password_resets (user_id, token_hash, expires_at, ip, user_agent)
       VALUES ($1, $2, $3, $4, $5)`,
      [user.id, hash, expiresAt.toISOString(), meta.ip ?? null, meta.userAgent ?? null],
    );
    const cfg = getConfig();
    if (!getEmailSender().available) {
      getLogger().warn('email provider unavailable; skipping password reset email', { email });
      return;
    }
    const url = `${cfg.EMAIL_FRONTEND_URL.replace(/\/+$/, '')}/reset-password?token=${encodeURIComponent(raw)}`;
    await getJobRegistry().enqueue(JOB_TYPES.SEND_EMAIL, {
      to: user.email,
      subject: 'Reset your StreetChat password',
      text: `Reset your password by visiting: ${url}`,
      html: buildEmailHtml('Reset your password', 'You requested a password reset for your StreetChat account.', url, 'Reset password'),
    });
  }

  async resetPassword(rawToken: string, newPassword: string, meta: { ip?: string | null; userAgent?: string | null } = {}): Promise<void> {
    const db = getDatabase();
    const row = await db.row(
      `SELECT id, user_id, expires_at, used_at FROM password_resets WHERE token_hash = $1`,
      [sha256Token(rawToken)],
    );
    if (!row || row['used_at'] !== null || !row['expires_at']) {
      throw new ApiError(422, 'Reset link is invalid or already used', { code: ErrorCode.TOKEN_INVALID });
    }
    if (new Date(row['expires_at']) < new Date()) {
      throw new ApiError(422, 'Reset link has expired', { code: ErrorCode.TOKEN_EXPIRED });
    }
    const userId = row['user_id']!;
    const passwordHash = await PasswordHasher.hash(newPassword);
    await db.transaction(async (conn) => {
      await conn.query(`UPDATE password_resets SET used_at = clock_timestamp() WHERE id = $1`, [row['id']]);
      await conn.query(
        `UPDATE users SET password_hash = $2, token_version = token_version + 1, updated_at = clock_timestamp() WHERE id = $1`,
        [userId, passwordHash],
      );
      await conn.query(
        `UPDATE street_refresh_tokens SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL`,
        [userId],
      );
      await conn.query(`UPDATE sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL`, [userId]);
    });
    await invalidateUserCache(userId);
    await getAuditService().write({
      actorId: userId,
      action: 'auth.password_reset',
      ip: meta.ip ?? undefined,
      userAgent: meta.userAgent ?? undefined,
    });
  }

  // --- Change password -------------------------------------------------------------

  async changePassword(userId: string, currentPassword: string, newPassword: string): Promise<void> {
    const repo = getUserRepository();
    const user = await repo.findById(userId);
    if (!user) throw new ApiError(404, 'User not found');
    const valid = await PasswordHasher.verify(currentPassword, user.passwordHash);
    if (!valid) throw invalidCredentials('Current password is incorrect');
    const passwordHash = await PasswordHasher.hash(newPassword);
    await getDatabase().transaction(async (conn) => {
      await conn.query(
        `UPDATE users SET password_hash = $2, token_version = token_version + 1, updated_at = clock_timestamp() WHERE id = $1`,
        [userId, passwordHash],
      );
      await conn.query(`UPDATE street_refresh_tokens SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL`, [userId]);
      await conn.query(`UPDATE sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL`, [userId]);
    });
    await invalidateUserCache(userId);
  }

  // --- Devices / push registration ------------------------------------------------

  async registerDevice(userId: string, platform: 'ios' | 'android' | 'web', token: string): Promise<void> {
    await getDatabase().execute(
      `INSERT INTO push_tokens (user_id, platform, token) VALUES ($1, $2, $3)
       ON CONFLICT (platform, token) DO UPDATE SET user_id = EXCLUDED.user_id`,
      [userId, platform, token],
    );
  }

  async removeDevice(userId: string, deviceId: string): Promise<void> {
    await getDatabase().execute(`DELETE FROM push_tokens WHERE id = $1 AND user_id = $2`, [deviceId, userId]);
  }

  async listDevices(userId: string): Promise<Array<{ id: string; platform: string; createdAt: string }>> {
    const res = await getDatabase().rows(
      `SELECT id, platform, created_at FROM push_tokens WHERE user_id = $1 ORDER BY created_at DESC`,
      [userId],
    );
    return res.map((r) => ({
      id: r['id']!,
      platform: r['platform']!,
      createdAt: cast.date(r['created_at'])?.toISOString() ?? '',
    }));
  }

  // --- Session / token helpers ------------------------------------------------------

  private async issueAndRecordSession(
    authCtx: AuthContextUser,
    meta: { ip?: string | null; userAgent?: string | null; deviceName?: string | null } = {},
  ): Promise<{ accessToken: string; refreshToken: string; expiresIn: number }> {
    const db = getDatabase();
    const familyId = randomUUID();
    const pair = await this.tokens.issuePair(authCtx, familyId);
    const platform = detectPlatform(meta.userAgent);
    await db.execute(
      `INSERT INTO sessions (user_id, refresh_token_family, device_name, platform, ip, user_agent)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [authCtx.id, familyId, meta.deviceName ?? null, platform, meta.ip ?? null, meta.userAgent ?? null],
    );
    return pair;
  }

  private async userIdFromRefreshToken(rawRefreshToken: string): Promise<string | null> {
    const row = await getDatabase().row(
      `SELECT user_id FROM street_refresh_tokens WHERE token_hash = $1`,
      [sha256Token(rawRefreshToken)],
    );
    return row ? (row['user_id'] ?? null) : null;
  }
}

function sha256Token(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

function detectPlatform(userAgent: string | null | undefined): string | null {
  if (!userAgent) return null;
  const ua = userAgent.toLowerCase();
  if (ua.includes('android')) return 'android';
  if (ua.includes('iphone') || ua.includes('ipad')) return 'ios';
  if (ua.includes('web')) return 'web';
  return null;
}

function buildEmailHtml(headline: string, body: string, url: string, cta: string): string {
  return `
<!doctype html>
<html><body style="margin:0;padding:0;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;background:#f6f7f9;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px;">
  <table role="presentation" width="480" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e5e7eb;">
    <tr><td style="padding:28px 32px;background:#4f46e5;"><h1 style="margin:0;color:#ffffff;font-size:20px;">StreetChat</h1></td></tr>
    <tr><td style="padding:28px 32px;">
      <h2 style="margin:0 0 12px;color:#111827;font-size:18px;">${escapeHtml(headline)}</h2>
      <p style="margin:0 0 20px;color:#4b5563;font-size:14px;line-height:1.6;">${escapeHtml(body)}</p>
      <a href="${escapeHtml(url)}" style="display:inline-block;background:#4f46e5;color:#ffffff;text-decoration:none;padding:12px 24px;border-radius:8px;font-size:14px;">${escapeHtml(cta)}</a>
      <p style="margin:24px 0 0;color:#9ca3af;font-size:12px;">If you did not request this, you can safely ignore this email.</p>
    </td></tr>
  </table>
</td></tr></table>
</body></html>`;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

let authService: AuthService | null = null;

export function createAuthService(): AuthService {
  authService = new AuthService();
  return authService;
}

export function getAuthService(): AuthService {
  if (!authService) return createAuthService();
  return authService;
}

export function resetAuthService(): void {
  authService = null;
}

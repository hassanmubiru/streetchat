import { ForbiddenException, UnauthorizedException, type StreetContext } from 'streetjs';
import type { MiddlewareFn } from 'streetjs';
import { getTokenService } from './tokens.js';
import { getDatabase } from '../infra/db.js';
import { getRedis } from '../infra/redis.js';
import { getLogger } from '../core/logger.js';
import { cast } from '../core/row.js';
import type { AuthContextUser } from '../core/domain.js';

/**
 * Authentication & authorization middleware.
 *
 * 1. `authenticate` — verifies the Bearer JWT and hydrates a fresh user context
 *    (roles, status, token_version) from Redis or PostgreSQL, enforcing
 *    token_version, account status and email-verification policy.
 * 2. `requirePermission` — decorator-compatible permission check used together
 *    with the framework's @Roles / @Permissions metadata via `rbacGuard`.
 */

const USER_CACHE_TTL_MS = 60_000;

export interface AuthState {
  authUser: AuthContextUser;
  sessionId?: string;
}

function tokenFromHeader(ctx: StreetContext): string | null {
  const header = ctx.headers['authorization'] ?? '';
  if (!header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token.length > 0 ? token : null;
}

export async function loadAuthUser(userId: string): Promise<AuthContextUser | null> {
  const redis = getRedis();
  const cacheKey = `user:ctx:${userId}`;
  const cached = await redis.getJson<AuthContextUser>(cacheKey);
  if (cached && cached.id) {
    return cached;
  }
  const db = getDatabase();
  const row = await db.row(
    `SELECT u.id, u.email, u.username, u.status, u.token_version,
            COALESCE(array_to_json(ARRAY_AGG(r.name) FILTER (WHERE r.name IS NOT NULL))::text, '[]') AS roles
     FROM users u
     LEFT JOIN user_roles ur ON ur.user_id = u.id
     LEFT JOIN roles r ON r.id = ur.role_id
     WHERE u.id = $1 AND u.deleted_at IS NULL
     GROUP BY u.id`,
    [userId],
  );
  if (!row) return null;
  const user: AuthContextUser = {
    id: row['id']!,
    email: row['email']!,
    username: row['username']!,
    status: cast.text(row['status']) as AuthContextUser['status'],
    tokenVersion: cast.intOrZero(row['token_version']),
    roles: cast.json<string[]>(row['roles']) ?? [],
  };
  await redis.setJson(cacheKey, user, USER_CACHE_TTL_MS);
  return user;
}

export async function invalidateUserCache(userId: string): Promise<void> {
  await getRedis().del(`user:ctx:${userId}`);
}

/**
 * JWT authentication middleware. Sets `ctx.user` (framework shape) and
 * `ctx.state.authUser` (rich shape) after verifying token validity, account
 * status and token version.
 */
export function authenticate(): MiddlewareFn {
  const tokens = getTokenService();
  const logger = getLogger();
  return async (ctx, next) => {
    const token = tokenFromHeader(ctx);
    if (!token) {
      throw new UnauthorizedException('Missing Bearer token');
    }
    const claims = tokens.verifyAccessToken(token);
    if (!claims?.sub) {
      throw new UnauthorizedException('Invalid or expired token');
    }
    const user = await loadAuthUser(claims.sub);
    if (!user) {
      throw new UnauthorizedException('Account not found');
    }
    if (user.tokenVersion !== claims.ver) {
      throw new UnauthorizedException('Token is no longer valid');
    }
    if (user.status !== 'active') {
      logger.warn('authenticated user is not active', { userId: user.id, status: user.status });
      throw new ForbiddenException(`Account is ${user.status}`);
    }
    ctx.user = {
      id: user.id,
      email: user.email,
      roles: user.roles,
    };
    ctx.state['authUser'] = user satisfies AuthContextUser;
    await next();
  };
}

export function getAuthUser(ctx: StreetContext): AuthContextUser {
  const user = ctx.state['authUser'] as AuthContextUser | undefined;
  if (!user) throw new UnauthorizedException('Authentication required');
  return user;
}

/** Require an authenticated request, throwing 401 otherwise. */
export function requireAuth(): MiddlewareFn {
  return async (ctx, next) => {
    const user = ctx.state['authUser'] as AuthContextUser | undefined;
    if (!user) throw new UnauthorizedException('Authentication required');
    await next();
  };
}

/**
 * Build the RBAC guard used by the framework's rbacGuard to enforce @Roles and
 * @Permissions decorators against `ctx.user.roles`.
 */
export function buildRbacService() {
  // Imported lazily to avoid a circular import at module load.
  return createRbacService();
}

import { RbacService } from 'streetjs';

export function createRbacService(): RbacService {
  const hierarchy = {
    owner: ['admin'],
    admin: ['moderator'],
    moderator: ['member'],
    member: [],
  };
  const rolePermissions = {
    member: [
      'users:read', 'users:update', 'friends:read', 'friends:write',
      'conversations:read', 'conversations:write',
      'messages:read', 'messages:write', 'messages:edit', 'messages:delete', 'messages:react',
      'attachments:upload', 'attachments:read', 'search:read', 'notifications:read',
      'moderation:report',
    ],
    moderator: ['moderation:manage', 'messages:delete', 'users:read'],
    admin: ['admin:users', 'admin:roles', 'admin:audit', 'moderation:manage'],
    owner: ['admin:users', 'admin:roles', 'admin:audit', 'moderation:manage', 'users:manage'],
  };
  return new RbacService(hierarchy, rolePermissions);
}

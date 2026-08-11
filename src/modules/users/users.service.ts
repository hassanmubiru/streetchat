import { getDatabase } from '../../infra/db.js';
import { getUserRepository } from './users.repo.js';
import { getRealtimeService, RT_EVENTS } from '../../services/realtime.service.js';
import { invalidateUserCache } from '../../security/guards.js';
import { cast } from '../../core/row.js';
import { alreadyExists, notFound } from '../../core/errors.js';

/**
 * User profile, lookup, search and presence-facing operations.
 */

export interface PublicProfile {
  id: string;
  email?: string;
  displayName: string;
  username: string;
  avatarUrl: string | null;
  bio: string | null;
  customStatus: string | null;
  createdAt: string;
  roles: string[];
  presence: {
    status: 'online' | 'idle' | 'offline';
    lastSeenAt: string | null;
  };
}

export class UsersService {
  async getPublicProfile(userId: string, viewerId?: string, includeEmail = false): Promise<PublicProfile> {
    const repo = getUserRepository();
    const user = await repo.findById(userId);
    if (!user) throw notFound('User not found');
    const roles = await repo.rolesForUser(userId);
    const presence = await getRealtimeService().presenceStatus(userId);
    const profile: PublicProfile = {
      id: user.id,
      displayName: user.displayName,
      username: user.username,
      avatarUrl: user.avatarUrl,
      bio: user.bio,
      customStatus: user.customStatus,
      createdAt: user.createdAt.toISOString(),
      roles,
      presence: {
        status: presence.status,
        lastSeenAt: presence.lastSeenAt,
      },
    };
    if (includeEmail || viewerId === userId) {
      profile.email = user.email;
    }
    return profile;
  }

  async updateProfile(
    userId: string,
    input: {
      displayName?: string;
      username?: string;
      bio?: string | null;
      locale?: string;
      timezone?: string | null;
    },
  ): Promise<PublicProfile> {
    const repo = getUserRepository();
    if (input.username) {
      const existing = await repo.findByUsername(input.username);
      if (existing && existing.id !== userId) {
        throw alreadyExists('This username is already taken');
      }
    }
    const updated = await repo.update(userId, {
      displayName: input.displayName,
      username: input.username,
      bio: input.bio === undefined ? undefined : (input.bio ?? null),
      locale: input.locale,
      timezone: input.timezone === undefined ? undefined : (input.timezone ?? null),
    });
    if (!updated) throw notFound('User not found');
    await invalidateUserCache(userId);
    getRealtimeService().publishToUser(userId, RT_EVENTS.USER_UPDATE, {
      id: updated.id,
      displayName: updated.displayName,
      username: updated.username,
      avatarUrl: updated.avatarUrl,
      bio: updated.bio,
      customStatus: updated.customStatus,
    });
    return this.getPublicProfile(userId, userId, true);
  }

  async updateAvatar(userId: string, avatarUrl: string | null, avatarKey: string | null): Promise<PublicProfile> {
    const repo = getUserRepository();
    const updated = await repo.update(userId, { avatarUrl, avatarKey });
    if (!updated) throw notFound('User not found');
    await invalidateUserCache(userId);
    getRealtimeService().publishToUser(userId, RT_EVENTS.USER_UPDATE, {
      id: updated.id,
      displayName: updated.displayName,
      username: updated.username,
      avatarUrl: updated.avatarUrl,
      bio: updated.bio,
    });
    return this.getPublicProfile(userId, userId, true);
  }

  async setCustomStatus(userId: string, customStatus: string | null): Promise<void> {
    await getRealtimeService().setCustomStatus(userId, customStatus);
  }

  async search(query: string, opts: { limit: number; cursor?: string | null; viewerId: string }): Promise<{
    items: PublicProfile[];
    nextCursor: string | null;
  }> {
    const db = getDatabase();
    const term = query.trim();
    if (!term) return { items: [], nextCursor: null };

    // Full-text + prefix matching over users, excluding deleted/banned.
    const params: unknown[] = [];
    let where = `u.deleted_at IS NULL AND u.status <> 'banned'`;
    if (opts.cursor) {
      const decoded = decodeCursor(opts.cursor);
      if (decoded && typeof decoded[0] === 'string' && typeof decoded[1] === 'string') {
        params.push(decoded[0], decoded[1]);
        where += ` AND (u.created_at, u.id) < ($1::timestamptz, $2::uuid)`;
      }
    }

    const rows = await db.rows(
      `SELECT u.id, u.display_name, u.username, u.avatar_url, u.bio, u.custom_status, u.created_at
       FROM users u
       WHERE ${where}
         AND (u.search_vector @@ websearch_to_tsquery('english', $${params.length + 1})
              OR u.username % $${params.length + 1}
              OR u.display_name ILIKE $${params.length + 2})
       ORDER BY u.created_at DESC
       LIMIT $${params.length + 3}`,
      [...params, term, `%${term}%`, opts.limit + 1],
    );

    const hasMore = rows.length > opts.limit;
    const page = hasMore ? rows.slice(0, opts.limit) : rows;

    const items: PublicProfile[] = [];
    for (const row of page) {
      const presence = await getRealtimeService().presenceStatus(row['id']!);
      items.push({
        id: row['id']!,
        displayName: row['display_name']!,
        username: row['username']!,
        avatarUrl: cast.text(row['avatar_url']),
        bio: cast.text(row['bio']),
        customStatus: cast.text(row['custom_status']),
        createdAt: cast.date(row['created_at'])?.toISOString() ?? '',
        roles: [],
        presence: { status: presence.status, lastSeenAt: presence.lastSeenAt },
      });
    }

    const nextCursor =
      hasMore && items.length > 0
        ? encodeCursor([items[items.length - 1]!.createdAt, items[items.length - 1]!.id])
        : null;
    void opts.viewerId;
    return { items, nextCursor };
  }

  async deleteAccount(userId: string): Promise<void> {
    const repo = getUserRepository();
    await repo.softDelete(userId);
    await getDatabase().execute(`DELETE FROM push_tokens WHERE user_id = $1`, [userId]);
    const { getTokenService } = await import('../../security/tokens.js');
    await getTokenService().revokeAllForUser(userId);
    await invalidateUserCache(userId);
  }

  async getFriends(userId: string): Promise<PublicProfile[]> {
    const repo = getUserRepository();
    const friendIds = await repo.friendIdsOf(userId);
    const profiles: PublicProfile[] = [];
    for (const id of friendIds) {
      profiles.push(await this.getPublicProfile(id, userId));
    }
    return profiles;
  }

  async mutualFriendIds(a: string, b: string): Promise<string[]> {
    const db = getDatabase();
    const res = await db.rows(
      `SELECT f.friend_id FROM (
         SELECT CASE WHEN requester_id = $1 THEN addressee_id ELSE requester_id END AS friend_id
         FROM friendships WHERE status = 'accepted' AND (requester_id = $1 OR addressee_id = $1)
       ) f
       WHERE f.friend_id IN (
         SELECT CASE WHEN requester_id = $2 THEN addressee_id ELSE requester_id END
         FROM friendships WHERE status = 'accepted' AND (requester_id = $2 OR addressee_id = $2)
       )`,
      [a, b],
    );
    return res.map((r) => r['friend_id'] ?? '').filter(Boolean);
  }
}

export function getPublicProfile(userId: string, viewerId?: string): Promise<PublicProfile> {
  return new UsersService().getPublicProfile(userId, viewerId, viewerId === userId);
}

let usersService: UsersService | null = null;

export function getUsersService(): UsersService {
  if (!usersService) usersService = new UsersService();
  return usersService;
}

export function resetUsersService(): void {
  usersService = null;
}

function encodeCursor(keys: (string | number)[]): string {
  return Buffer.from(JSON.stringify(keys), 'utf8').toString('base64url');
}

function decodeCursor(raw: string): unknown[] | null {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

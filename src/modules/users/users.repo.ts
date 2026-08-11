import { getDatabase } from '../../infra/db.js';
import { cast, mapRow } from '../../core/row.js';
import type { UserRecord, AuthContextUser } from '../../core/domain.js';

/**
 * User persistence. All queries are parameterized (SQL-injection safe) and
 * scoped to non-deleted accounts unless explicitly noted.
 */

const SELECT_USER = `
  SELECT id, email, password_hash, display_name, username, avatar_key, avatar_url, bio,
         locale, timezone, status, email_verified_at, last_seen_at, custom_status,
         token_version, created_at, updated_at, deleted_at
  FROM users`;

function mapUser(row: Record<string, string | null>): UserRecord {
  return mapRow<UserRecord>(row, {
    id: cast.text,
    email: cast.text,
    displayName: cast.text,
    username: cast.text,
    passwordHash: cast.text,
    avatarKey: cast.text,
    avatarUrl: cast.text,
    bio: cast.text,
    locale: cast.text,
    timezone: cast.text,
    status: cast.text,
    emailVerifiedAt: cast.date,
    lastSeenAt: cast.date,
    customStatus: cast.text,
    tokenVersion: cast.intOrZero,
    createdAt: cast.date,
    updatedAt: cast.date,
    deletedAt: cast.date,
  });
}

export class UserRepository {
  async findById(id: string): Promise<UserRecord | null> {
    const row = await getDatabase().row(`${SELECT_USER} WHERE id = $1 AND deleted_at IS NULL`, [id]);
    return row ? mapUser(row) : null;
  }

  async findByIdIncludingDeleted(id: string): Promise<UserRecord | null> {
    const row = await getDatabase().row(`${SELECT_USER} WHERE id = $1`, [id]);
    return row ? mapUser(row) : null;
  }

  async findByEmail(email: string): Promise<UserRecord | null> {
    const row = await getDatabase().row(`${SELECT_USER} WHERE lower(email) = lower($1)`, [email]);
    return row ? mapUser(row) : null;
  }

  async findByUsername(username: string): Promise<UserRecord | null> {
    const row = await getDatabase().row(`${SELECT_USER} WHERE username = $1`, [username]);
    return row ? mapUser(row) : null;
  }

  async emailExists(email: string): Promise<boolean> {
    const row = await getDatabase().row(`SELECT 1 AS ok FROM users WHERE lower(email) = lower($1)`, [email]);
    return row !== null;
  }

  async usernameExists(username: string): Promise<boolean> {
    const row = await getDatabase().row(`SELECT 1 AS ok FROM users WHERE username = $1`, [username]);
    return row !== null;
  }

  async create(input: {
    email: string;
    passwordHash: string;
    displayName: string;
    username: string;
    locale?: string;
  }): Promise<UserRecord> {
    const res = await getDatabase().row(
      `INSERT INTO users (email, password_hash, display_name, username, locale)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, email, password_hash, display_name, username, avatar_key, avatar_url, bio,
                 locale, timezone, status, email_verified_at, last_seen_at, custom_status,
                 token_version, created_at, updated_at, deleted_at`,
      [input.email, input.passwordHash, input.displayName, input.username, input.locale ?? 'en'],
    );
    if (!res) throw new Error('user insert returned no row');
    return mapUser(res);
  }

  async update(id: string, fields: Partial<{
    displayName: string;
    username: string;
    bio: string | null;
    avatarKey: string | null;
    avatarUrl: string | null;
    locale: string;
    timezone: string | null;
    customStatus: string | null;
    passwordHash: string;
    email: string;
    emailVerifiedAt: Date;
    status: UserRecord['status'];
    lastSeenAt: Date;
  }>): Promise<UserRecord | null> {
    const sets: string[] = [];
    const params: unknown[] = [];
    const map: Record<string, keyof typeof fields | null> = {
      display_name: 'displayName',
      username: 'username',
      bio: 'bio',
      avatar_key: 'avatarKey',
      avatar_url: 'avatarUrl',
      locale: 'locale',
      timezone: 'timezone',
      custom_status: 'customStatus',
      password_hash: 'passwordHash',
      email: 'email',
      email_verified_at: 'emailVerifiedAt',
      status: 'status',
      last_seen_at: 'lastSeenAt',
    };
    for (const [col, key] of Object.entries(map)) {
      if (!key) continue;
      const value = (fields as Record<string, unknown>)[key];
      if (value === undefined) continue;
      params.push(value instanceof Date ? value.toISOString() : value);
      sets.push(`${col} = $${params.length}`);
    }
    if (sets.length === 0) return this.findById(id);
    sets.push(`updated_at = clock_timestamp()`);
    params.push(id);
    await getDatabase().execute(
      `UPDATE users SET ${sets.join(', ')} WHERE id = $${params.length}`,
      params,
    );
    const finalRow = await getDatabase().row(`${SELECT_USER} WHERE id = $1`, [id]);
    return finalRow ? mapUser(finalRow) : null;
  }

  async updateEmailVerified(id: string, verifiedAt: Date): Promise<void> {
    await getDatabase().execute(
      `UPDATE users SET email_verified_at = $2, updated_at = clock_timestamp() WHERE id = $1`,
      [id, verifiedAt.toISOString()],
    );
  }

  async bumpTokenVersion(id: string): Promise<number> {
    const res = await getDatabase().row(
      `UPDATE users SET token_version = token_version + 1, updated_at = clock_timestamp()
       WHERE id = $1 RETURNING token_version`,
      [id],
    );
    return cast.intOrZero(res?.['token_version']);
  }

  async setStatus(id: string, status: UserRecord['status']): Promise<void> {
    await getDatabase().execute(
      `UPDATE users SET status = $2, updated_at = clock_timestamp() WHERE id = $1`,
      [id, status],
    );
  }

  async softDelete(id: string): Promise<void> {
    await getDatabase().execute(
      `UPDATE users SET deleted_at = clock_timestamp(), status = 'deleted', username = username || '_deleted_' || id,
        updated_at = clock_timestamp()
       WHERE id = $1`,
      [id],
    );
  }

  async rolesForUser(userId: string): Promise<string[]> {
    const res = await getDatabase().rows(
      `SELECT r.name FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = $1`,
      [userId],
    );
    return res.map((r) => r['name'] ?? '').filter(Boolean);
  }

  async assignRole(userId: string, roleId: string, grantedBy?: string): Promise<void> {
    await getDatabase().execute(
      `INSERT INTO user_roles (user_id, role_id, granted_by) VALUES ($1, $2, $3)
       ON CONFLICT DO NOTHING`,
      [userId, roleId, grantedBy ?? null],
    );
  }

  async removeRole(userId: string, roleId: string): Promise<void> {
    await getDatabase().execute(
      `DELETE FROM user_roles WHERE user_id = $1 AND role_id = $2`,
      [userId, roleId],
    );
  }

  async setRoles(userId: string, roleIds: string[], grantedBy?: string): Promise<void> {
    await getDatabase().transaction(async (conn) => {
      await conn.query(`DELETE FROM user_roles WHERE user_id = $1`, [userId]);
      for (const roleId of roleIds) {
        await conn.query(
          `INSERT INTO user_roles (user_id, role_id, granted_by) VALUES ($1, $2, $3)`,
          [userId, roleId, grantedBy ?? null],
        );
      }
    });
  }

  async authContext(userId: string): Promise<AuthContextUser | null> {
    const row = await getDatabase().row(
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
    return {
      id: row['id']!,
      email: row['email']!,
      username: row['username']!,
      status: cast.text(row['status']) as AuthContextUser['status'],
      tokenVersion: cast.intOrZero(row['token_version']),
      roles: cast.json<string[]>(row['roles']) ?? [],
    };
  }

  /** User IDs that can be notified about `userId` presence (accepted friends). */
  async friendIdsOf(userId: string): Promise<string[]> {
    const res = await getDatabase().rows(
      `SELECT CASE WHEN requester_id = $1 THEN addressee_id ELSE requester_id END AS friend_id
       FROM friendships
       WHERE status = 'accepted' AND (requester_id = $1 OR addressee_id = $1)`,
      [userId],
    );
    return res.map((r) => r['friend_id'] ?? '').filter(Boolean);
  }
}

let repo: UserRepository | null = null;

export function getUserRepository(): UserRepository {
  if (!repo) repo = new UserRepository();
  return repo;
}

export function resetUserRepository(): void {
  repo = null;
}

import { loadConfig } from '../src/core/config.js';
import { createDatabase } from '../src/infra/db.js';
import { pgArray } from '../src/core/row.js';

/**
 * Seed only required *system* data — default roles and permissions.
 * Never seeds fake users, conversations or messages.
 */

const PERMISSIONS: Array<{ name: string; description: string }> = [
  { name: 'users:read', description: 'Read user profiles' },
  { name: 'users:update', description: 'Update own profile' },
  { name: 'users:manage', description: 'Administer user accounts' },
  { name: 'friends:read', description: 'Read friend relationships' },
  { name: 'friends:write', description: 'Send, accept and revoke friend requests' },
  { name: 'conversations:read', description: 'Read conversations' },
  { name: 'conversations:write', description: 'Create and update conversations' },
  { name: 'conversations:manage', description: 'Administer conversations and membership' },
  { name: 'messages:read', description: 'Read messages' },
  { name: 'messages:write', description: 'Send messages' },
  { name: 'messages:edit', description: 'Edit own messages' },
  { name: 'messages:delete', description: 'Delete messages' },
  { name: 'messages:react', description: 'React to messages' },
  { name: 'attachments:upload', description: 'Upload attachments' },
  { name: 'attachments:read', description: 'Read attachments' },
  { name: 'search:read', description: 'Search messages and users' },
  { name: 'notifications:read', description: 'Read notifications' },
  { name: 'moderation:report', description: 'Submit moderation reports' },
  { name: 'moderation:manage', description: 'Resolve reports and take moderation action' },
  { name: 'admin:users', description: 'Administer users, roles and bans' },
  { name: 'admin:roles', description: 'Manage roles and permissions' },
  { name: 'admin:audit', description: 'Read audit logs' },
];

const ROLES: Array<{ name: string; description: string; permissions: string[] }> = [
  {
    name: 'owner',
    description: 'Platform owner — full access',
    permissions: PERMISSIONS.map((p) => p.name),
  },
  {
    name: 'admin',
    description: 'Platform administrator',
    permissions: [
      ...PERMISSIONS.map((p) => p.name).filter(
        (n) => n.startsWith('admin:') || n.startsWith('moderation:manage'),
      ),
      'users:read',
      'users:update',
      'users:manage',
      'messages:read',
      'conversations:read',
      'audit:read',
    ],
  },
  {
    name: 'moderator',
    description: 'Community moderator',
    permissions: [
      'moderation:manage',
      'moderation:report',
      'users:read',
      'messages:read',
      'messages:delete',
      'conversations:read',
    ],
  },
  {
    name: 'member',
    description: 'Regular registered user',
    permissions: [
      'users:read',
      'users:update',
      'friends:read',
      'friends:write',
      'conversations:read',
      'conversations:write',
      'messages:read',
      'messages:write',
      'messages:edit',
      'messages:delete',
      'messages:react',
      'attachments:upload',
      'attachments:read',
      'search:read',
      'notifications:read',
      'moderation:report',
    ],
  },
];

async function main(): Promise<void> {
  loadConfig();
  const db = createDatabase();
  await db.initialize();

  const roleIdByName = new Map<string, string>();

  await db.transaction(async (conn) => {
    for (const p of PERMISSIONS) {
      await conn.query(
        `INSERT INTO permissions (name, description) VALUES ($1, $2)
         ON CONFLICT (name) DO UPDATE SET description = EXCLUDED.description`,
        [p.name, p.description],
      );
    }

    for (const role of ROLES) {
      const res = await conn.query(
        `INSERT INTO roles (name, description, is_system) VALUES ($1, $2, TRUE)
         ON CONFLICT (name) DO UPDATE SET description = EXCLUDED.description
         RETURNING id, name`,
        [role.name, role.description],
      );
      const row = res.rows[0];
      roleIdByName.set(role.name, row?.['id'] ?? '');
    }

    for (const role of ROLES) {
      const roleId = roleIdByName.get(role.name);
      if (!roleId) continue;
      const permRes = await conn.query(
        `SELECT id, name FROM permissions WHERE name = ANY($1::text[])`,
        [pgArray(role.permissions)],
      );
      for (const row of permRes.rows) {
        const permId = row['id'];
        await conn.query(
          `INSERT INTO role_permissions (role_id, permission_id) VALUES ($1, $2)
           ON CONFLICT DO NOTHING`,
          [roleId, permId],
        );
      }
      // Remove permissions that are no longer in the seed for system roles.
      await conn.query(
        `DELETE FROM role_permissions rp
         USING permissions p
         WHERE rp.permission_id = p.id
           AND rp.role_id = $1
           AND p.name NOT IN (SELECT unnest($2::text[]))`,
        [roleId, pgArray(role.permissions)],
      );
    }
  });

  // eslint-disable-next-line no-console
  console.log(`[seed] Seeded ${ROLES.length} roles and ${PERMISSIONS.length} permissions`);
  await db.close();
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('[seed] failed', err);
  process.exit(1);
});

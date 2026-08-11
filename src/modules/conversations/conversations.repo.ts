import { getDatabase } from '../../infra/db.js';
import { cast, mapRow } from '../../core/row.js';
import type { ConversationRecord, MemberRole, ConversationType } from '../../core/domain.js';

/**
 * Conversation & membership persistence.
 */

const SELECT_CONVERSATION = `
  SELECT id, type, name, avatar_key, avatar_url, description, topic,
         is_public, is_archived, created_by, owner_id, last_message_at, created_at, updated_at
  FROM conversations`;

function mapConversation(row: Record<string, string | null>): ConversationRecord {
  return mapRow<ConversationRecord>(row, {
    id: cast.text,
    type: cast.text,
    name: cast.text,
    avatarKey: cast.text,
    avatarUrl: cast.text,
    description: cast.text,
    topic: cast.text,
    isPublic: cast.boolOrFalse,
    isArchived: cast.boolOrFalse,
    createdBy: cast.text,
    ownerId: cast.text,
    lastMessageAt: cast.date,
    createdAt: cast.date,
    updatedAt: cast.date,
  });
}

export interface MemberRow {
  id: string;
  conversationId: string;
  userId: string;
  role: MemberRole;
  lastReadMessageId: string | null;
  lastReadAt: Date | null;
  notificationPreference: 'all' | 'mentions' | 'none';
  mutedUntil: Date | null;
  joinedAt: Date;
  displayName: string | null;
  username: string | null;
  avatarUrl: string | null;
  isActive: boolean;
}

export interface ConversationListItem {
  conversation: ConversationRecord;
  role: MemberRole;
  lastMessage: {
    id: string;
    senderId: string;
    body: string | null;
    type: string;
    createdAt: Date;
  } | null;
  unreadCount: number;
}

export class ConversationRepository {
  async findById(id: string): Promise<ConversationRecord | null> {
    const row = await getDatabase().row(`${SELECT_CONVERSATION} WHERE id = $1`, [id]);
    return row ? mapConversation(row) : null;
  }

  async memberRole(conversationId: string, userId: string): Promise<MemberRole | null> {
    const row = await getDatabase().row(
      `SELECT role FROM conversation_members WHERE conversation_id = $1 AND user_id = $2`,
      [conversationId, userId],
    );
    if (!row?.role) return null;
    return cast.text(row.role) as MemberRole;
  }

  async isMember(conversationId: string, userId: string): Promise<boolean> {
    return (await this.memberRole(conversationId, userId)) !== null;
  }

  async memberIds(conversationId: string): Promise<string[]> {
    const rows = await getDatabase().rows(
      `SELECT user_id FROM conversation_members WHERE conversation_id = $1`,
      [conversationId],
    );
    return rows.map((r) => r['user_id'] ?? '').filter(Boolean);
  }

  async members(conversationId: string): Promise<MemberRow[]> {
    const rows = await getDatabase().rows(
      `SELECT cm.id, cm.conversation_id, cm.user_id, cm.role, cm.last_read_message_id,
              cm.last_read_at, cm.notification_preference, cm.muted_until, cm.joined_at,
              u.display_name, u.username, u.avatar_url, (u.status = 'active') AS is_active
       FROM conversation_members cm
       JOIN users u ON u.id = cm.user_id
       WHERE cm.conversation_id = $1
       ORDER BY cm.joined_at ASC`,
      [conversationId],
    );
    return rows.map((r) => ({
      id: r['id'] ?? '',
      conversationId: r['conversation_id'] ?? '',
      userId: r['user_id'] ?? '',
      role: cast.text(r['role']) as MemberRole,
      lastReadMessageId: cast.text(r['last_read_message_id']),
      lastReadAt: cast.date(r['last_read_at']),
      notificationPreference: (cast.text(r['notification_preference']) ?? 'all') as 'all' | 'mentions' | 'none',
      mutedUntil: cast.date(r['muted_until']),
      joinedAt: cast.date(r['joined_at']) ?? new Date(),
      displayName: cast.text(r['display_name']),
      username: cast.text(r['username']),
      avatarUrl: cast.text(r['avatar_url']),
      isActive: cast.boolOrFalse(r['is_active']),
    }));
  }

  /** The other participant of a direct conversation. */
  async directPeer(conversationId: string, selfUserId: string): Promise<string | null> {
    const row = await getDatabase().row(
      `SELECT user_id FROM conversation_members
        WHERE conversation_id = $1 AND user_id <> $2 LIMIT 1`,
      [conversationId, selfUserId],
    );
    return row ? (row['user_id'] ?? null) : null;
  }

  /** Find an existing direct conversation between two users. */
  async findDirectBetween(a: string, b: string): Promise<ConversationRecord | null> {
    const row = await getDatabase().row(
      `SELECT c.id, c.type, c.name, c.avatar_key, c.avatar_url, c.description, c.topic,
              c.is_public, c.is_archived, c.created_by, c.owner_id, c.last_message_at, c.created_at, c.updated_at
         FROM conversations c
         JOIN conversation_members m1 ON m1.conversation_id = c.id AND m1.user_id = $1
         JOIN conversation_members m2 ON m2.conversation_id = c.id AND m2.user_id = $2
        WHERE c.type = 'direct' AND c.is_archived = FALSE
        LIMIT 1`,
      [a, b],
    );
    return row ? mapConversation(row) : null;
  }

  async create(
    input: {
      type: ConversationType;
      name?: string | null;
      description?: string | null;
      topic?: string | null;
      isPublic?: boolean;
      createdBy: string;
    },
    memberIds: string[],
    ownerId?: string,
  ): Promise<ConversationRecord> {
    const db = getDatabase();
    const res = await db.row(
      `INSERT INTO conversations (type, name, description, topic, is_public, created_by, owner_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, type, name, avatar_key, avatar_url, description, topic,
                 is_public, is_archived, created_by, owner_id, last_message_at, created_at, updated_at`,
      [
        input.type,
        input.name ?? null,
        input.description ?? null,
        input.topic ?? null,
        input.isPublic ?? false,
        input.createdBy,
        ownerId ?? input.createdBy,
      ],
    );
    if (!res) throw new Error('conversation insert returned no row');
    const conversation = mapConversation(res);

    const uniqueIds = [...new Set([input.createdBy, ...memberIds])];
    for (const userId of uniqueIds) {
      const role: MemberRole = userId === input.createdBy ? 'owner' : 'member';
      await db.execute(
        `INSERT INTO conversation_members (conversation_id, user_id, role, invited_by)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (conversation_id, user_id) DO NOTHING`,
        [conversation.id, userId, role, input.createdBy],
      );
    }
    return conversation;
  }

  async addMember(conversationId: string, userId: string, role: MemberRole, invitedBy: string): Promise<void> {
    await getDatabase().execute(
      `INSERT INTO conversation_members (conversation_id, user_id, role, invited_by)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (conversation_id, user_id) DO UPDATE SET invited_by = EXCLUDED.invited_by`,
      [conversationId, userId, role, invitedBy],
    );
  }

  async removeMember(conversationId: string, userId: string): Promise<boolean> {
    const res = await getDatabase().execute(
      `DELETE FROM conversation_members WHERE conversation_id = $1 AND user_id = $2`,
      [conversationId, userId],
    );
    return res > 0;
  }

  async updateMemberRole(conversationId: string, userId: string, role: MemberRole): Promise<void> {
    await getDatabase().execute(
      `UPDATE conversation_members SET role = $3 WHERE conversation_id = $1 AND user_id = $2`,
      [conversationId, userId, role],
    );
  }

  async setNotificationPreference(
    conversationId: string,
    userId: string,
    preference: 'all' | 'mentions' | 'none',
  ): Promise<void> {
    await getDatabase().execute(
      `UPDATE conversation_members SET notification_preference = $3
       WHERE conversation_id = $1 AND user_id = $2`,
      [conversationId, userId, preference],
    );
  }

  async update(
    conversationId: string,
    fields: Partial<{
      name: string | null;
      description: string | null;
      topic: string | null;
      avatarKey: string | null;
      avatarUrl: string | null;
      isPublic: boolean;
    }>,
  ): Promise<ConversationRecord | null> {
    const db = getDatabase();
    const sets: string[] = [];
    const params: unknown[] = [];
    const map: Record<string, keyof typeof fields> = {
      name: 'name',
      description: 'description',
      topic: 'topic',
      avatar_key: 'avatarKey',
      avatar_url: 'avatarUrl',
      is_public: 'isPublic',
    };
    for (const [col, key] of Object.entries(map)) {
      const value = (fields as Record<string, unknown>)[key];
      if (value === undefined) continue;
      params.push(typeof value === 'boolean' ? (value ? 'true' : 'false') : value);
      sets.push(`${col} = $${params.length}`);
    }
    if (sets.length === 0) return this.findById(conversationId);
    sets.push(`updated_at = clock_timestamp()`);
    params.push(conversationId);
    await db.execute(`UPDATE conversations SET ${sets.join(', ')} WHERE id = $${params.length}`, params);
    return this.findById(conversationId);
  }

  async setArchived(conversationId: string, archived: boolean): Promise<void> {
    await getDatabase().execute(
      `UPDATE conversations SET is_archived = $2, updated_at = clock_timestamp() WHERE id = $1`,
      [conversationId, archived ? 'true' : 'false'],
    );
  }

  async listForUser(
    userId: string,
    opts: { cursor?: { lastMessageAt: string; conversationId: string } | null; limit: number; archived?: boolean },
  ): Promise<ConversationListItem[]> {
    const db = getDatabase();
    const params: unknown[] = [userId];
    let where = `cm.user_id = $1 AND (cm.conversation_id IN (
      SELECT id FROM conversations WHERE is_archived = $${params.length + 1}
    ))`;
    const archived = opts.archived ?? false;
    params.push(archived ? 'true' : 'false');
    if (opts.cursor) {
      params.push(opts.cursor.lastMessageAt, opts.cursor.conversationId);
      const p1 = params.length - 1;
      const p2 = params.length;
      where += ` AND (c.last_message_at, c.id) < ($${p1}::timestamptz, $${p2}::uuid)`;
    }

    const rows = await db.rows(
      `SELECT c.id, c.type, c.name, c.avatar_key, c.avatar_url, c.description, c.topic,
              c.is_public, c.is_archived, c.created_by, c.owner_id, c.last_message_at, c.created_at, c.updated_at,
              cm.role,
              m.last_message_id, m.last_sender_id, m.last_body, m.last_type, m.last_created_at,
              (SELECT count(*)::int FROM messages mm
                WHERE mm.conversation_id = c.id AND mm.deleted_at IS NULL
                  AND mm.created_at > COALESCE(cm.last_read_at, '-infinity'::timestamptz)
                  AND mm.sender_id <> $1) AS unread_count
       FROM conversation_members cm
       JOIN conversations c ON c.id = cm.conversation_id
       LEFT JOIN LATERAL (
         SELECT id AS last_message_id, sender_id AS last_sender_id,
                body AS last_body, type AS last_type, created_at AS last_created_at
           FROM messages
          WHERE conversation_id = c.id AND deleted_at IS NULL
          ORDER BY created_at DESC, id DESC
          LIMIT 1
       ) m ON TRUE
       WHERE ${where}
       ORDER BY c.last_message_at DESC NULLS LAST, c.id DESC
       LIMIT $${params.length + 1}`,
      [...params, opts.limit + 1],
    );

    const items: ConversationListItem[] = rows.map((r) => ({
      conversation: mapConversation(r),
      role: cast.text(r['role']) as MemberRole,
      lastMessage: r['last_message_id']
        ? {
            id: r['last_message_id']!,
            senderId: r['last_sender_id'] ?? '',
            body: cast.text(r['last_body']),
            type: cast.text(r['last_type']) ?? 'text',
            createdAt: cast.date(r['last_created_at']) ?? new Date(),
          }
        : null,
      unreadCount: cast.intOrZero(r['unread_count']),
    }));
    return items;
  }
}

let repo: ConversationRepository | null = null;

export function getConversationRepository(): ConversationRepository {
  if (!repo) repo = new ConversationRepository();
  return repo;
}

export function resetConversationRepository(): void {
  repo = null;
}

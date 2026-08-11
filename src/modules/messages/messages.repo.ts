import { getDatabase } from '../../infra/db.js';
import { cast, mapRow, pgArray } from '../../core/row.js';
import type { MessageRecord, MessageType } from '../../core/domain.js';

/**
 * Message, thread and reaction persistence.
 */

const SELECT_MESSAGE = `
  SELECT id, conversation_id, sender_id, thread_id, reply_to_id, body, type,
         is_edited, edited_at, deleted_at, created_at, updated_at
  FROM messages`;

export function mapMessage(row: Record<string, string | null>): MessageRecord {
  return mapRow<MessageRecord>(row, {
    id: cast.text,
    conversationId: cast.text,
    senderId: cast.text,
    threadId: cast.text,
    replyToId: cast.text,
    body: cast.text,
    type: cast.text,
    isEdited: cast.boolOrFalse,
    editedAt: cast.date,
    deletedAt: cast.date,
    createdAt: cast.date,
    updatedAt: cast.date,
  });
}

export interface MessageView {
  id: string;
  conversationId: string;
  sender: { id: string; displayName: string | null; username: string | null; avatarUrl: string | null };
  body: string | null;
  type: MessageType;
  isEdited: boolean;
  editedAt: string | null;
  deletedAt: string | null;
  createdAt: string;
  threadId: string | null;
  replyToId: string | null;
  replyPreview: { id: string; body: string | null; senderId: string } | null;
  attachmentIds: string[];
  reactionCounts: Record<string, number>;
  myReactions: string[];
}

const MESSAGE_VIEW_SQL = `
  SELECT m.id, m.conversation_id, m.sender_id, m.thread_id, m.reply_to_id, m.body, m.type,
         m.is_edited, m.edited_at, m.deleted_at, m.created_at,
         u.display_name AS sender_display_name, u.username AS sender_username, u.avatar_url AS sender_avatar_url,
         r.id AS reply_id, r.body AS reply_body, r.sender_id AS reply_sender_id,
         COALESCE(rr.json, '{}'::json) AS reaction_counts,
         COALESCE(myr.json, '[]'::json) AS my_reactions,
         COALESCE(a.arr, '[]'::json) AS attachment_ids
  FROM messages m
  JOIN users u ON u.id = m.sender_id
  LEFT JOIN messages r ON r.id = m.reply_to_id
  LEFT JOIN LATERAL (
    SELECT json_object_agg(emoji, cnt) AS json FROM (
      SELECT emoji, count(*)::int AS cnt FROM message_reactions
       WHERE message_id = m.id GROUP BY emoji
    ) t
  ) rr ON TRUE
  LEFT JOIN LATERAL (
    SELECT json_agg(emoji) AS json FROM message_reactions
     WHERE message_id = m.id AND user_id = $viewer
  ) myr ON TRUE
  LEFT JOIN LATERAL (
    SELECT json_agg(id) AS arr FROM attachments
     WHERE message_id = m.id AND status = 'ready'
  ) a ON TRUE`;

export class MessageRepository {
  async findById(id: string): Promise<MessageRecord | null> {
    const row = await getDatabase().row(`${SELECT_MESSAGE} WHERE id = $1`, [id]);
    return row ? mapMessage(row) : null;
  }

  async insert(input: {
    conversationId: string;
    senderId: string;
    threadId: string | null;
    replyToId: string | null;
    body: string | null;
    type: MessageType;
  }): Promise<MessageRecord> {
    const res = await getDatabase().row(
      `INSERT INTO messages (conversation_id, sender_id, thread_id, reply_to_id, body, type)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, conversation_id, sender_id, thread_id, reply_to_id, body, type,
                 is_edited, edited_at, deleted_at, created_at, updated_at`,
      [input.conversationId, input.senderId, input.threadId, input.replyToId, input.body, input.type],
    );
    if (!res) throw new Error('message insert returned no row');
    return mapMessage(res);
  }

  /** Return the view for a message as seen by `viewerId`. */
  async view(messageId: string, viewerId: string): Promise<MessageView | null> {
    const sql = MESSAGE_VIEW_SQL.replaceAll('$viewer', '$2');
    const row = await getDatabase().row(`${sql} WHERE m.id = $1`, [messageId, viewerId]);
    return row ? this.mapView(row) : null;
  }

  async views(messageIds: string[], viewerId: string): Promise<Map<string, MessageView>> {
    if (messageIds.length === 0) return new Map();
    const sql = MESSAGE_VIEW_SQL.replaceAll('$viewer', `$2`);
    const rows = await getDatabase().rows(
      `${sql} WHERE m.id = ANY($1::uuid[])`,
      [pgArray(messageIds), viewerId],
    );
    const out = new Map<string, MessageView>();
    for (const row of rows) {
      const v = this.mapView(row);
      out.set(v.id, v);
    }
    return out;
  }

  private mapView(row: Record<string, string | null>): MessageView {
    return {
      id: row['id'] ?? '',
      conversationId: row['conversation_id'] ?? '',
      sender: {
        id: row['sender_id'] ?? '',
        displayName: cast.text(row['sender_display_name']),
        username: cast.text(row['sender_username']),
        avatarUrl: cast.text(row['sender_avatar_url']),
      },
      body: cast.text(row['body']),
      type: (cast.text(row['type']) ?? 'text') as MessageType,
      isEdited: cast.boolOrFalse(row['is_edited']),
      editedAt: cast.date(row['edited_at'])?.toISOString() ?? null,
      deletedAt: cast.date(row['deleted_at'])?.toISOString() ?? null,
      createdAt: cast.date(row['created_at'])?.toISOString() ?? '',
      threadId: cast.text(row['thread_id']),
      replyToId: cast.text(row['reply_to_id']),
      replyPreview: row['reply_id']
        ? {
            id: row['reply_id']!,
            body: cast.text(row['reply_body']),
            senderId: row['reply_sender_id'] ?? '',
          }
        : null,
      attachmentIds: cast.json<string[]>(row['attachment_ids']) ?? [],
      reactionCounts: cast.json<Record<string, number>>(row['reaction_counts']) ?? {},
      myReactions: cast.json<string[]>(row['my_reactions']) ?? [],
    };
  }

  /**
   * Paginated messages, newest-first, using a (created_at, id) composite cursor.
   * `threadId` restricts to messages within that thread when provided.
   */
  async listForConversation(
    conversationId: string,
    viewerId: string,
    opts: { cursor?: { createdAt: string; id: string } | null; limit: number; threadId?: string | null },
  ): Promise<MessageView[]> {
    const db = getDatabase();
    const params: unknown[] = [conversationId, viewerId];
    let where = `m.conversation_id = $1 AND m.deleted_at IS NULL`;
    if (opts.threadId) {
      params.push(opts.threadId);
      where += ` AND m.thread_id = $${params.length}`;
    }
    if (opts.cursor) {
      params.push(opts.cursor.createdAt, opts.cursor.id);
      where += ` AND (m.created_at, m.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`;
    }
    const sql = MESSAGE_VIEW_SQL.replaceAll('$viewer', '$2');
    const rows = await db.rows(
      `${sql} WHERE ${where}
       ORDER BY m.created_at DESC, m.id DESC
       LIMIT $${params.length + 1}`,
      [...params, opts.limit + 1],
    );
    return rows.map((r) => this.mapView(r));
  }

  async listThread(
    rootMessageId: string,
    viewerId: string,
    opts: { cursor?: { createdAt: string; id: string } | null; limit: number },
  ): Promise<MessageView[]> {
    const db = getDatabase();
    const params: unknown[] = [rootMessageId, viewerId];
    let where = `(m.id = $1 OR m.thread_id = (SELECT id FROM threads WHERE root_message_id = $1)) AND m.deleted_at IS NULL`;
    if (opts.cursor) {
      params.push(opts.cursor.createdAt, opts.cursor.id);
      where += ` AND (m.created_at, m.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`;
    }
    const sql = MESSAGE_VIEW_SQL.replaceAll('$viewer', '$2');
    const rows = await db.rows(
      `${sql} WHERE ${where}
       ORDER BY m.created_at ASC, m.id ASC
       LIMIT $${params.length + 1}`,
      [...params, opts.limit + 1],
    );
    return rows.map((r) => this.mapView(r));
  }

  async updateBody(messageId: string, newBody: string): Promise<void> {
    await getDatabase().execute(
      `UPDATE messages SET body = $2, is_edited = TRUE, edited_at = clock_timestamp(), updated_at = clock_timestamp()
        WHERE id = $1`,
      [messageId, newBody],
    );
  }

  async softDelete(messageId: string): Promise<void> {
    await getDatabase().execute(
      `UPDATE messages SET body = NULL, deleted_at = clock_timestamp(), updated_at = clock_timestamp()
        WHERE id = $1`,
      [messageId],
    );
  }

  async threadForRoot(rootMessageId: string): Promise<string | null> {
    const row = await getDatabase().row(
      `SELECT id FROM threads WHERE root_message_id = $1`,
      [rootMessageId],
    );
    return row ? (row['id'] ?? null) : null;
  }

  async ensureThread(conversationId: string, rootMessageId: string, createdBy: string): Promise<string> {
    const existing = await this.threadForRoot(rootMessageId);
    if (existing) return existing;
    const row = await getDatabase().row(
      `INSERT INTO threads (conversation_id, root_message_id, created_by)
       VALUES ($1, $2, $3)
       ON CONFLICT (root_message_id) DO UPDATE SET root_message_id = EXCLUDED.root_message_id
       RETURNING id`,
      [conversationId, rootMessageId, createdBy],
    );
    if (!row) throw new Error('thread insert returned no row');
    return row['id'] ?? '';
  }

  // --- Reactions ---------------------------------------------------------------

  async addReaction(messageId: string, userId: string, emoji: string): Promise<void> {
    await getDatabase().execute(
      `INSERT INTO message_reactions (message_id, user_id, emoji) VALUES ($1, $2, $3)
       ON CONFLICT (message_id, user_id, emoji) DO NOTHING`,
      [messageId, userId, emoji],
    );
  }

  async removeReaction(messageId: string, userId: string, emoji: string): Promise<boolean> {
    const res = await getDatabase().execute(
      `DELETE FROM message_reactions WHERE message_id = $1 AND user_id = $2 AND emoji = $3`,
      [messageId, userId, emoji],
    );
    return res > 0;
  }

  async recipientsToNotify(
    conversationId: string,
    senderId: string,
  ): Promise<Array<{ userId: string; preference: string; muted: boolean }>> {
    const rows = await getDatabase().rows(
      `SELECT user_id, notification_preference, (muted_until IS NOT NULL AND muted_until > clock_timestamp()) AS muted
         FROM conversation_members
        WHERE conversation_id = $1 AND user_id <> $2`,
      [conversationId, senderId],
    );
    return rows.map((r) => ({
      userId: r['user_id'] ?? '',
      preference: cast.text(r['notification_preference']) ?? 'all',
      muted: cast.boolOrFalse(r['muted']),
    }));
  }

  /** Members that are not blocked by `senderId` and are not the sender. */
  async deliverableMemberIds(conversationId: string, senderId: string): Promise<string[]> {
    const rows = await getDatabase().rows(
      `SELECT cm.user_id
         FROM conversation_members cm
        WHERE cm.conversation_id = $1 AND cm.user_id <> $2
          AND NOT EXISTS (
            SELECT 1 FROM blocks b
             WHERE b.blocker_id = cm.user_id AND b.blocked_id = $2
          )`,
      [conversationId, senderId],
    );
    return rows.map((r) => r['user_id'] ?? '').filter(Boolean);
  }
}

let repo: MessageRepository | null = null;

export function getMessageRepository(): MessageRepository {
  if (!repo) repo = new MessageRepository();
  return repo;
}

export function resetMessageRepository(): void {
  repo = null;
}

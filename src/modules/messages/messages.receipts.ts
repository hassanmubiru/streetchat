import { getDatabase } from '../../infra/db.js';
import { getRealtimeService, RT_EVENTS } from '../../services/realtime.service.js';
import { pgArray } from '../../core/row.js';
import { forbidden, notFound } from '../../core/errors.js';

/**
 * Delivery & read receipts.
 *
 * Delivery receipts are created for every member when a message is sent.
 * Read receipts are upserted on WebSocket `read` commands and REST read-ack
 * calls; both update the member's `last_read_message_id` watermark.
 */

export interface ReadReceiptResult {
  userId: string;
  messageId: string;
  readAt: string;
}

/**
 * Mark a message as read by `userId`. Verifies membership and that the message
 * belongs to the conversation, then broadcasts the read event to the room.
 */
export async function updateReadReceipt(
  userId: string,
  conversationId: string,
  messageId: string,
): Promise<ReadReceiptResult | null> {
  const db = getDatabase();

  const member = await db.row(
    `SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2`,
    [conversationId, userId],
  );
  if (!member) throw forbidden('You are not a member of this conversation');

  const msg = await db.row(
    `SELECT id, conversation_id FROM messages WHERE id = $1 AND deleted_at IS NULL`,
    [messageId],
  );
  if (!msg || msg['conversation_id'] !== conversationId) {
    throw notFound('Message not found in this conversation');
  }

  await db.execute(
    `INSERT INTO message_receipts (message_id, user_id, delivered_at, read_at)
     VALUES ($1, $2, clock_timestamp(), clock_timestamp())
     ON CONFLICT (message_id, user_id)
     DO UPDATE SET read_at = COALESCE(message_receipts.read_at, EXCLUDED.read_at)`,
    [messageId, userId],
  );

  await db.execute(
    `UPDATE conversation_members
        SET last_read_message_id = $2, last_read_at = clock_timestamp()
      WHERE conversation_id = $1 AND user_id = $3
        AND (last_read_message_id IS NULL OR last_read_message_id < $2::uuid)`,
    [conversationId, messageId, userId],
  );

  const readAt = new Date().toISOString();
  getRealtimeService().publish(`conv:${conversationId}`, RT_EVENTS.MESSAGE_READ, {
    conversationId,
    userId,
    messageId,
    readAt,
  }, userId);

  return { userId, messageId, readAt };
}

/**
 * Mark a range of messages as read (batch read-ack) and advance the watermark.
 * Returns the count of messages newly marked read.
 */
export async function updateReadReceiptsForUser(
  userId: string,
  conversationId: string,
  upToMessageId: string,
): Promise<number> {
  const db = getDatabase();

  const member = await db.row(
    `SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2`,
    [conversationId, userId],
  );
  if (!member) throw forbidden('You are not a member of this conversation');

  const target = await db.row(
    `SELECT id, created_at FROM messages WHERE id = $1 AND conversation_id = $2 AND deleted_at IS NULL`,
    [upToMessageId, conversationId],
  );
  if (!target) throw notFound('Message not found in this conversation');

  const updated = await db.execute(
    `INSERT INTO message_receipts (message_id, user_id, delivered_at, read_at)
     SELECT m.id, $2, clock_timestamp(), clock_timestamp()
       FROM messages m
      WHERE m.conversation_id = $3
        AND m.deleted_at IS NULL
        AND m.created_at <= ($1::text)::timestamptz
        AND NOT EXISTS (SELECT 1 FROM message_receipts r WHERE r.message_id = m.id AND r.user_id = $2 AND r.read_at IS NOT NULL)
     ON CONFLICT (message_id, user_id)
     DO UPDATE SET read_at = COALESCE(message_receipts.read_at, EXCLUDED.read_at)`,
    [target['created_at']!, userId, conversationId],
  );

  await db.execute(
    `UPDATE conversation_members
        SET last_read_message_id = $2, last_read_at = clock_timestamp()
      WHERE conversation_id = $1 AND user_id = $3
        AND (last_read_message_id IS NULL OR last_read_message_id < $2::uuid)`,
    [conversationId, upToMessageId, userId],
  );

  const readAt = new Date().toISOString();
  getRealtimeService().publish(`conv:${conversationId}`, RT_EVENTS.MESSAGE_READ, {
    conversationId,
    userId,
    messageId: upToMessageId,
    readAt,
    bulk: true,
  }, userId);

  return updated;
}

/**
 * Create `delivered` receipts for all current members except `exceptUserId`
 * (the sender reads their own messages immediately). Idempotent.
 */
export async function createDeliveryReceipts(
  messageId: string,
  conversationId: string,
  exceptUserId: string,
): Promise<void> {
  await getDatabase().execute(
    `INSERT INTO message_receipts (message_id, user_id)
     SELECT $1, user_id
       FROM conversation_members
      WHERE conversation_id = $2 AND user_id <> ALL($3::uuid[])
     ON CONFLICT (message_id, user_id) DO NOTHING`,
    [messageId, conversationId, pgArray([exceptUserId])],
  );
}

import { getDatabase } from '../infra/db.js';
import { getJobRegistry, JOB_TYPES } from '../infra/jobs.js';
import { getPushSender } from '../infra/push.js';
import { getRealtimeService, RT_EVENTS } from './realtime.service.js';
import { getLogger } from '../core/logger.js';
import { cast, mapRow } from '../core/row.js';

/**
 * In-app notification creation + realtime delivery + push fan-out.
 */

export interface CreateNotificationInput {
  userId: string;
  type: string;
  actorId?: string;
  title?: string;
  body?: string;
  data?: Record<string, unknown>;
}

export interface NotificationRecord {
  id: string;
  userId: string;
  type: string;
  actorId: string | null;
  title: string | null;
  body: string | null;
  data: Record<string, unknown>;
  readAt: Date | null;
  createdAt: Date;
}

export class NotificationService {
  async create(input: CreateNotificationInput): Promise<NotificationRecord> {
    const db = getDatabase();
    const res = await db.row(
      `INSERT INTO notifications (user_id, type, actor_id, title, body, data)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)
       RETURNING id, user_id, type, actor_id, title, body, data, read_at, created_at`,
      [
        input.userId,
        input.type,
        input.actorId ?? null,
        input.title ?? null,
        input.body ?? null,
        JSON.stringify(input.data ?? {}),
      ],
    );
    if (!res) throw new Error('notification insert returned no row');
    const record = mapNotification(res);

    // Deliver live + enqueue push delivery.
    getRealtimeService().publishToUser(record.userId, RT_EVENTS.NOTIFICATION_NEW, record);
    if (getPushSender().available) {
      void getJobRegistry()
        .enqueue(JOB_TYPES.SEND_PUSH, {
          notificationId: record.id,
          userId: record.userId,
          title: record.title,
          body: record.body,
          data: record.data,
        })
        .catch((err) => getLogger().warn('push job enqueue failed', { err: (err as Error).message }));
    }

    return record;
  }

  async markRead(userId: string, notificationId: string): Promise<boolean> {
    const res = await getDatabase().execute(
      `UPDATE notifications SET read_at = clock_timestamp()
       WHERE id = $1 AND user_id = $2 AND read_at IS NULL`,
      [notificationId, userId],
    );
    return res > 0;
  }

  async markAllRead(userId: string): Promise<number> {
    return getDatabase().execute(
      `UPDATE notifications SET read_at = clock_timestamp()
       WHERE user_id = $1 AND read_at IS NULL`,
      [userId],
    );
  }

  async unreadCount(userId: string): Promise<number> {
    const res = await getDatabase().row(
      `SELECT count(*)::int AS c FROM notifications WHERE user_id = $1 AND read_at IS NULL`,
      [userId],
    );
    return cast.intOrZero(res?.['c']);
  }

  async list(
    userId: string,
    opts: { cursor?: string | null; limit: number },
  ): Promise<{ items: NotificationRecord[]; nextCursor: string | null }> {
    const db = getDatabase();
    const params: unknown[] = [userId];
    let where = `user_id = $1`;
    if (opts.cursor) {
      const decoded = decodeCursor(opts.cursor);
      if (decoded && typeof decoded[0] === 'string' && typeof decoded[1] === 'string') {
        params.push(decoded[0], decoded[1]);
        where += ` AND (created_at, id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`;
      }
    }
    const rows = await db.rows(
      `SELECT id, user_id, type, actor_id, title, body, data, read_at, created_at
         FROM notifications
        WHERE ${where}
        ORDER BY created_at DESC, id DESC
        LIMIT $${params.length + 1}`,
      [...params, opts.limit + 1],
    );
    const items = rows.map(mapNotification);
    const hasMore = items.length > opts.limit;
    const page = hasMore ? items.slice(0, opts.limit) : items;
    const nextCursor =
      hasMore && page.length > 0
        ? encodeCursor([page[page.length - 1]!.createdAt.toISOString(), page[page.length - 1]!.id])
        : null;
    return { items: page, nextCursor };
  }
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

export function mapNotification(row: Record<string, string | null>): NotificationRecord {
  return mapRow<NotificationRecord>(row, {
    id: cast.text,
    userId: cast.text,
    type: cast.text,
    actorId: cast.text,
    title: cast.text,
    body: cast.text,
    data: cast.jsonOrEmpty,
    readAt: cast.date,
    createdAt: cast.date,
  });
}

let notifications: NotificationService | null = null;

export function createNotificationService(): NotificationService {
  notifications = new NotificationService();
  return notifications;
}

export function getNotificationService(): NotificationService {
  if (!notifications) return createNotificationService();
  return notifications;
}

export function resetNotificationService(): void {
  notifications = null;
}

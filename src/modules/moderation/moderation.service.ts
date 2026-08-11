import { getDatabase } from '../../infra/db.js';
import { getRealtimeService, RT_EVENTS } from '../../services/realtime.service.js';
import { getNotificationService } from '../../services/notifications.service.js';
import { invalidateUserCache } from '../../security/guards.js';
import { cast } from '../../core/row.js';
import { notFound, forbidden, badRequest, ApiError, ErrorCode } from '../../core/errors.js';

/**
 * Moderation: user reports and moderator actions.
 *
 * Only users holding the `moderator` role (or above via the RBAC hierarchy:
 * owner > admin > moderator) may resolve reports or take actions.
 */

export interface ReportView {
  id: string;
  reporterId: string | null;
  targetType: 'user' | 'message' | 'conversation';
  targetId: string;
  reason: string;
  details: Record<string, unknown>;
  status: 'open' | 'investigating' | 'resolved' | 'dismissed';
  resolution: string | null;
  createdAt: string;
  updatedAt: string;
}

export class ModerationService {
  private canModerate(roles: string[]): boolean {
    return roles.includes('moderator') || roles.includes('admin') || roles.includes('owner');
  }

  private assertModerator(roles: string[]): void {
    if (!this.canModerate(roles)) throw forbidden('Moderator privileges are required');
  }

  async report(
    reporterId: string,
    input: {
      targetType: 'user' | 'message' | 'conversation';
      targetId: string;
      reason: string;
      details?: Record<string, unknown>;
    },
  ): Promise<ReportView> {
    const row = await getDatabase().row(
      `INSERT INTO moderation_reports (reporter_id, target_type, target_id, reason, details)
       VALUES ($1, $2, $3, $4, $5::jsonb)
       RETURNING id, reporter_id, target_type, target_id, reason, details, status, resolution, created_at, updated_at`,
      [reporterId, input.targetType, input.targetId, input.reason, JSON.stringify(input.details ?? {})],
    );
    if (!row) throw new Error('report insert returned no row');
    return this.toView(row);
  }

  async listReports(
    roles: string[],
    opts: { status?: string; cursor?: string | null; limit: number },
  ): Promise<{ items: ReportView[]; nextCursor: string | null }> {
    this.assertModerator(roles);
    const db = getDatabase();
    const params: unknown[] = [];
    let where = '1 = 1';
    if (opts.status) {
      params.push(opts.status);
      where += ` AND status = $${params.length}`;
    }
    if (opts.cursor) {
      const decoded = decodeCursor(opts.cursor);
      if (decoded && typeof decoded[0] === 'string') {
        params.push(decoded[0]);
        where += ` AND created_at < ($${params.length}::text)::timestamptz`;
      }
    }
    const rows = await db.rows(
      `SELECT id, reporter_id, target_type, target_id, reason, details, status, resolution, created_at, updated_at
         FROM moderation_reports
        WHERE ${where}
        ORDER BY created_at DESC
        LIMIT $${params.length + 1}`,
      [...params, opts.limit + 1],
    );
    const items = rows.map((r) => this.toView(r));
    const hasMore = items.length > opts.limit;
    const page = hasMore ? items.slice(0, opts.limit) : items;
    const nextCursor =
      hasMore && page.length > 0 ? encodeCursor([page[page.length - 1]!.createdAt]) : null;
    return { items: page, nextCursor };
  }

  async resolveReport(
    roles: string[],
    reportId: string,
    input: { status: 'resolved' | 'dismissed'; resolution?: string },
  ): Promise<ReportView> {
    this.assertModerator(roles);
    const row = await getDatabase().row(
      `UPDATE moderation_reports
          SET status = $2, resolution = COALESCE($3, resolution), resolved_at = clock_timestamp()
        WHERE id = $1
        RETURNING id, reporter_id, target_type, target_id, reason, details, status, resolution, created_at, updated_at`,
      [reportId, input.status, input.resolution ?? null],
    );
    if (!row) throw notFound('Report not found');
    return this.toView(row);
  }

  /**
   * Apply a moderation action to a user or message. State-changing actions
   * revoke the target's tokens immediately (via `token_version`).
   */
  async takeAction(
    actorId: string,
    roles: string[],
    input: {
      targetUserId?: string;
      action: 'warn' | 'timeout' | 'suspend' | 'ban' | 'delete_message' | 'restore';
      reason: string;
      durationSeconds?: number;
      messageId?: string;
    },
  ): Promise<{ recorded: boolean }> {
    this.assertModerator(roles);
    const db = getDatabase();

    if (input.action === 'delete_message') {
      if (!input.messageId) throw badRequest('messageId is required for delete_message');
      await db.execute(`UPDATE messages SET body = NULL, deleted_at = clock_timestamp() WHERE id = $1`, [input.messageId]);
    } else {
      if (!input.targetUserId) throw badRequest('targetUserId is required for this action');
      if (input.targetUserId === actorId) throw new ApiError(400, 'You cannot take this action on yourself', { code: ErrorCode.SELF_OPERATION });

      switch (input.action) {
        case 'warn':
          break;
        case 'timeout':
        case 'suspend':
          await this.setUserStatus(input.targetUserId, 'suspended');
          break;
        case 'ban':
          await this.setUserStatus(input.targetUserId, 'banned');
          break;
        case 'restore':
          await db.execute(
            `UPDATE users SET status = 'active', token_version = token_version + 1, updated_at = clock_timestamp() WHERE id = $1`,
            [input.targetUserId],
          );
          await invalidateUserCache(input.targetUserId);
          break;
        default:
          break;
      }
    }

    await db.execute(
      `INSERT INTO moderation_actions (actor_id, target_user_id, action, reason, duration_seconds, metadata)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
      [
        actorId,
        input.targetUserId ?? null,
        input.action,
        input.reason,
        input.durationSeconds ?? null,
        JSON.stringify({ messageId: input.messageId ?? null }),
      ],
    );

    if (input.targetUserId && input.action !== 'restore') {
      void getNotificationService()
        .create({
          userId: input.targetUserId,
          type: `moderation:${input.action}`,
          actorId,
          title: 'Moderation notice',
          body: input.reason,
          data: { action: input.action },
        })
        .catch(() => undefined);
      getRealtimeService().publishToUser(input.targetUserId, RT_EVENTS.MODERATION_ACTION, {
        action: input.action,
        reason: input.reason,
      });
    }

    return { recorded: true };
  }

  private async setUserStatus(userId: string, status: 'active' | 'suspended' | 'banned'): Promise<void> {
    const db = getDatabase();
    await db.transaction(async (conn) => {
      await conn.query(
        `UPDATE users SET status = $2, token_version = token_version + 1, updated_at = clock_timestamp() WHERE id = $1`,
        [userId, status],
      );
      await conn.query(
        `UPDATE street_refresh_tokens SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL`,
        [userId],
      );
      await conn.query(`UPDATE sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL`, [userId]);
    });
    await invalidateUserCache(userId);
  }

  private toView(row: Record<string, string | null>): ReportView {
    return {
      id: row['id'] ?? '',
      reporterId: cast.text(row['reporter_id']),
      targetType: cast.text(row['target_type']) as ReportView['targetType'],
      targetId: row['target_id'] ?? '',
      reason: cast.text(row['reason']) ?? '',
      details: cast.json<Record<string, unknown>>(row['details']) ?? {},
      status: cast.text(row['status']) as ReportView['status'],
      resolution: cast.text(row['resolution']),
      createdAt: cast.date(row['created_at'])?.toISOString() ?? '',
      updatedAt: cast.date(row['updated_at'])?.toISOString() ?? '',
    };
  }
}

export function getModerationService(): ModerationService {
  if (!moderation) moderation = new ModerationService();
  return moderation;
}

let moderation: ModerationService | null = null;

export function resetModerationService(): void {
  moderation = null;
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

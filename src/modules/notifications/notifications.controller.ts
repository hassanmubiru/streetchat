import {
  Controller,
  Get,
  Post,
  ApiOperation,
  validate,
  validated,
  z,
  type StreetContext,
} from 'streetjs';
import { getNotificationService } from '../../services/notifications.service.js';
import { authenticate, getAuthUser } from '../../security/guards.js';
import { sendJson, sendPage } from '../../core/http.js';
import { getConfig } from '../../core/config.js';

const listQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
  cursor: z.string().optional(),
});

const readOneSchema = z.object({ notificationId: z.string().uuid('Invalid notification id') });

@Controller('/api/v1/notifications')
export class NotificationsController {
  private readonly notifications = getNotificationService();

  @Get('', authenticate(), validate({ query: listQuerySchema }))
  @ApiOperation({ summary: 'List my notifications (newest first)', tags: ['notifications'] })
  async list(ctx: StreetContext): Promise<void> {
    const { query } = validated(ctx, { query: listQuerySchema });
    const user = getAuthUser(ctx);
    const limit = Math.min(query.limit ?? getConfig().DEFAULT_PAGE_SIZE, 100);
    const result = await this.notifications.list(user.id, { cursor: query.cursor ?? null, limit });
    sendPage(ctx, result.items, {
      nextCursor: result.nextCursor,
      limit,
      hasMore: result.nextCursor !== null,
    });
  }

  @Get('/unread-count', authenticate())
  @ApiOperation({ summary: 'Count unread notifications', tags: ['notifications'] })
  async unreadCount(ctx: StreetContext): Promise<void> {
    const user = getAuthUser(ctx);
    const count = await this.notifications.unreadCount(user.id);
    sendJson(ctx, { unreadCount: count });
  }

  @Post('/read', authenticate(), validate({ body: readOneSchema }))
  @ApiOperation({ summary: 'Mark a single notification as read', tags: ['notifications'] })
  async markRead(ctx: StreetContext): Promise<void> {
    const { body } = validated(ctx, { body: readOneSchema });
    const user = getAuthUser(ctx);
    const updated = await this.notifications.markRead(user.id, body.notificationId);
    sendJson(ctx, { updated });
  }

  @Post('/read-all', authenticate())
  @ApiOperation({ summary: 'Mark all notifications as read', tags: ['notifications'] })
  async markAllRead(ctx: StreetContext): Promise<void> {
    const user = getAuthUser(ctx);
    const updated = await this.notifications.markAllRead(user.id);
    sendJson(ctx, { updated });
  }
}

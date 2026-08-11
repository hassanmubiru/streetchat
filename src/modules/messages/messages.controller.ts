import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  ApiOperation,
  validate,
  validated,
  z,
  type StreetContext,
} from 'streetjs';
import { getMessagesService } from './messages.service.js';
import {
  sendMessageSchema,
  editMessageSchema,
  reactMessageSchema,
  listMessagesQuerySchema,
  listThreadQuerySchema,
} from './messages.schema.js';
import { authenticate, getAuthUser } from '../../security/guards.js';
import { sendJson, sendPage } from '../../core/http.js';
import { getConfig } from '../../core/config.js';

const upToMessageIdSchema = z.object({ upToMessageId: z.string().uuid('Invalid message id') });

@Controller('/api/v1/conversations/:conversationId/messages')
export class MessagesController {
  private readonly messages = getMessagesService();

  @Get('', authenticate(), validate({ query: listMessagesQuerySchema }))
  @ApiOperation({ summary: 'List messages in a conversation (newest first)', tags: ['messages'] })
  async list(ctx: StreetContext): Promise<void> {
    const { query } = validated(ctx, { query: listMessagesQuerySchema });
    const user = getAuthUser(ctx);
    const limit = Math.min(query.limit ?? getConfig().DEFAULT_PAGE_SIZE, 100);
    const result = await this.messages.list(user.id, ctx.params['conversationId'] ?? '', {
      cursor: query.cursor ?? null,
      limit,
      threadId: query.threadId ?? null,
    });
    sendPage(ctx, result.items, {
      nextCursor: result.nextCursor,
      limit,
      hasMore: result.nextCursor !== null,
    });
  }

  @Post('', authenticate(), validate({ body: sendMessageSchema }))
  @ApiOperation({ summary: 'Send a message', tags: ['messages'] })
  async send(ctx: StreetContext): Promise<void> {
    const { body } = validated(ctx, { body: sendMessageSchema });
    const user = getAuthUser(ctx);
    const message = await this.messages.send(user.id, ctx.params['conversationId'] ?? '', body);
    sendJson(ctx, message, undefined, 201);
  }

  @Get('/thread/:rootMessageId', authenticate(), validate({ query: listThreadQuerySchema }))
  @ApiOperation({ summary: 'List a thread rooted at a message', tags: ['messages'] })
  async thread(ctx: StreetContext): Promise<void> {
    const { query } = validated(ctx, { query: listThreadQuerySchema });
    const user = getAuthUser(ctx);
    const limit = Math.min(query.limit ?? getConfig().DEFAULT_PAGE_SIZE, 100);
    const result = await this.messages.thread(
      user.id,
      ctx.params['conversationId'] ?? '',
      ctx.params['rootMessageId'] ?? '',
      { cursor: query.cursor ?? null, limit },
    );
    sendPage(ctx, result.items, {
      nextCursor: result.nextCursor,
      limit,
      hasMore: result.nextCursor !== null,
      meta: { threadId: result.threadId },
    });
  }

  @Post('/read', authenticate(), validate({ body: upToMessageIdSchema }))
  @ApiOperation({ summary: 'Acknowledge reading up to a message', tags: ['messages'] })
  async markRead(ctx: StreetContext): Promise<void> {
    const { body } = validated(ctx, { body: upToMessageIdSchema });
    const user = getAuthUser(ctx);
    const updated = await this.messages.markRead(user.id, ctx.params['conversationId'] ?? '', body.upToMessageId);
    sendJson(ctx, { updated });
  }

  @Patch('/:messageId', authenticate(), validate({ body: editMessageSchema }))
  @ApiOperation({ summary: 'Edit a message body', tags: ['messages'] })
  async edit(ctx: StreetContext): Promise<void> {
    const { body } = validated(ctx, { body: editMessageSchema });
    const user = getAuthUser(ctx);
    const message = await this.messages.edit(user.id, ctx.params['conversationId'] ?? '', ctx.params['messageId'] ?? '', body.body);
    sendJson(ctx, message);
  }

  @Delete('/:messageId', authenticate())
  @ApiOperation({ summary: 'Delete a message (soft delete)', tags: ['messages'] })
  async remove(ctx: StreetContext): Promise<void> {
    const user = getAuthUser(ctx);
    await this.messages.remove(user.id, ctx.params['conversationId'] ?? '', ctx.params['messageId'] ?? '');
    sendJson(ctx, { success: true });
  }

  @Post('/:messageId/reactions', authenticate(), validate({ body: reactMessageSchema }))
  @ApiOperation({ summary: 'Add a reaction to a message', tags: ['messages'] })
  async react(ctx: StreetContext): Promise<void> {
    const { body } = validated(ctx, { body: reactMessageSchema });
    const user = getAuthUser(ctx);
    const message = await this.messages.react(user.id, ctx.params['conversationId'] ?? '', ctx.params['messageId'] ?? '', body.emoji);
    sendJson(ctx, message);
  }

  @Delete('/:messageId/reactions/:emoji', authenticate())
  @ApiOperation({ summary: 'Remove a reaction from a message', tags: ['messages'] })
  async unreact(ctx: StreetContext): Promise<void> {
    const user = getAuthUser(ctx);
    const emoji = ctx.params['emoji'] ?? '';
    const message = await this.messages.unreact(user.id, ctx.params['conversationId'] ?? '', ctx.params['messageId'] ?? '', emoji);
    sendJson(ctx, message);
  }
}

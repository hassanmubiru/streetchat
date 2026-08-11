import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  ApiOperation,
  validate,
  validated,
  type StreetContext,
} from 'streetjs';
import { getConversationsService } from './conversations.service.js';
import {
  createDirectSchema,
  createGroupSchema,
  createChannelSchema,
  updateConversationSchema,
  addMemberSchema,
  updateMemberSchema,
  listConversationsQuerySchema,
} from './conversations.schema.js';
import { authenticate, getAuthUser } from '../../security/guards.js';
import { sendJson, sendPage } from '../../core/http.js';
import { getConfig } from '../../core/config.js';

@Controller('/api/v1/conversations')
export class ConversationsController {
  private readonly conversations = getConversationsService();

  @Get('', authenticate(), validate({ query: listConversationsQuerySchema }))
  @ApiOperation({ summary: 'List my conversations', tags: ['conversations'] })
  async list(ctx: StreetContext): Promise<void> {
    const { query } = validated(ctx, { query: listConversationsQuerySchema });
    const user = getAuthUser(ctx);
    const limit = Math.min(query.limit ?? getConfig().DEFAULT_PAGE_SIZE, 50);
    const archived = query.archived === 'true';
    const result = await this.conversations.listConversations(user.id, {
      cursor: query.cursor ?? null,
      limit,
      archived,
    });
    sendPage(ctx, result.items, {
      nextCursor: result.nextCursor,
      limit,
      hasMore: result.nextCursor !== null,
    });
  }

  @Post('/direct', authenticate(), validate({ body: createDirectSchema }))
  @ApiOperation({ summary: 'Open a direct conversation with a user', tags: ['conversations'] })
  async createDirect(ctx: StreetContext): Promise<void> {
    const { body } = validated(ctx, { body: createDirectSchema });
    const user = getAuthUser(ctx);
    const conversation = await this.conversations.createDirect(user.id, body.userId);
    sendJson(ctx, conversation);
  }

  @Post('/group', authenticate(), validate({ body: createGroupSchema }))
  @ApiOperation({ summary: 'Create a group conversation', tags: ['conversations'] })
  async createGroup(ctx: StreetContext): Promise<void> {
    const { body } = validated(ctx, { body: createGroupSchema });
    const user = getAuthUser(ctx);
    const conversation = await this.conversations.createGroup(user.id, body);
    sendJson(ctx, conversation);
  }

  @Post('/channel', authenticate(), validate({ body: createChannelSchema }))
  @ApiOperation({ summary: 'Create a channel conversation', tags: ['conversations'] })
  async createChannel(ctx: StreetContext): Promise<void> {
    const { body } = validated(ctx, { body: createChannelSchema });
    const user = getAuthUser(ctx);
    const conversation = await this.conversations.createChannel(user.id, body);
    sendJson(ctx, conversation);
  }

  @Get('/:id', authenticate())
  @ApiOperation({ summary: 'Get a conversation with its members', tags: ['conversations'] })
  async get(ctx: StreetContext): Promise<void> {
    const user = getAuthUser(ctx);
    const conversation = await this.conversations.getConversation(user.id, ctx.params['id'] ?? '');
    sendJson(ctx, conversation);
  }

  @Patch('/:id', authenticate(), validate({ body: updateConversationSchema }))
  @ApiOperation({ summary: 'Update conversation name/description/topic', tags: ['conversations'] })
  async update(ctx: StreetContext): Promise<void> {
    const { body } = validated(ctx, { body: updateConversationSchema });
    const user = getAuthUser(ctx);
    const conversation = await this.conversations.updateConversation(user.id, ctx.params['id'] ?? '', body);
    sendJson(ctx, conversation);
  }

  @Post('/:id/archive', authenticate())
  @ApiOperation({ summary: 'Archive a conversation', tags: ['conversations'] })
  async archive(ctx: StreetContext): Promise<void> {
    const user = getAuthUser(ctx);
    const conversation = await this.conversations.archiveConversation(user.id, ctx.params['id'] ?? '', true);
    sendJson(ctx, conversation);
  }

  @Post('/:id/unarchive', authenticate())
  @ApiOperation({ summary: 'Unarchive a conversation', tags: ['conversations'] })
  async unarchive(ctx: StreetContext): Promise<void> {
    const user = getAuthUser(ctx);
    const conversation = await this.conversations.archiveConversation(user.id, ctx.params['id'] ?? '', false);
    sendJson(ctx, conversation);
  }

  @Post('/:id/members', authenticate(), validate({ body: addMemberSchema }))
  @ApiOperation({ summary: 'Add a member to a group or channel', tags: ['conversations'] })
  async addMember(ctx: StreetContext): Promise<void> {
    const { body } = validated(ctx, { body: addMemberSchema });
    const user = getAuthUser(ctx);
    const conversation = await this.conversations.addMember(user.id, ctx.params['id'] ?? '', body);
    sendJson(ctx, conversation);
  }

  @Patch('/:id/members/:userId', authenticate(), validate({ body: updateMemberSchema }))
  @ApiOperation({ summary: 'Change a member role or notification preference', tags: ['conversations'] })
  async updateMember(ctx: StreetContext): Promise<void> {
    const { body } = validated(ctx, { body: updateMemberSchema });
    const user = getAuthUser(ctx);
    const conversation = await this.conversations.updateMember(
      user.id,
      ctx.params['id'] ?? '',
      ctx.params['userId'] ?? '',
      body,
    );
    sendJson(ctx, conversation);
  }

  @Delete('/:id/members/:userId', authenticate())
  @ApiOperation({ summary: 'Leave, or remove a member from a group or channel', tags: ['conversations'] })
  async removeMember(ctx: StreetContext): Promise<void> {
    const user = getAuthUser(ctx);
    await this.conversations.removeMember(user.id, ctx.params['id'] ?? '', ctx.params['userId'] ?? '');
    sendJson(ctx, { success: true });
  }
}

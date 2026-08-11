import {
  Controller,
  Get,
  Post,
  Delete,
  ApiOperation,
  validate,
  validated,
  type StreetContext,
} from 'streetjs';
import { getFriendsService } from './friends.service.js';
import { friendRequestSchema, respondRequestSchema } from './friends.schema.js';
import { authenticate, getAuthUser } from '../../security/guards.js';
import { sendJson } from '../../core/http.js';

@Controller('/api/v1/friends')
export class FriendsController {
  private readonly friends = getFriendsService();

  @Get('', authenticate())
  @ApiOperation({ summary: 'List accepted friends', tags: ['friends'] })
  async list(ctx: StreetContext): Promise<void> {
    const user = getAuthUser(ctx);
    const items = await this.friends.listFriends(user.id);
    sendJson(ctx, { items });
  }

  @Get('/requests/incoming', authenticate())
  @ApiOperation({ summary: 'List pending friend requests sent to me', tags: ['friends'] })
  async incoming(ctx: StreetContext): Promise<void> {
    const user = getAuthUser(ctx);
    const items = await this.friends.listIncoming(user.id);
    sendJson(ctx, { items });
  }

  @Get('/requests/outgoing', authenticate())
  @ApiOperation({ summary: 'List pending friend requests I sent', tags: ['friends'] })
  async outgoing(ctx: StreetContext): Promise<void> {
    const user = getAuthUser(ctx);
    const items = await this.friends.listOutgoing(user.id);
    sendJson(ctx, { items });
  }

  @Get('/relationship/:userId', authenticate())
  @ApiOperation({ summary: 'Friendship and blocking status with a user', tags: ['friends'] })
  async relationship(ctx: StreetContext): Promise<void> {
    const user = getAuthUser(ctx);
    const rel = await this.friends.relationship(user.id, ctx.params['userId'] ?? '');
    sendJson(ctx, rel);
  }

  @Post('/requests', authenticate(), validate({ body: friendRequestSchema }))
  @ApiOperation({ summary: 'Send a friend request', tags: ['friends'] })
  async sendRequest(ctx: StreetContext): Promise<void> {
    const { body } = validated(ctx, { body: friendRequestSchema });
    const user = getAuthUser(ctx);
    const result = await this.friends.sendRequest(user.id, body.userId);
    sendJson(ctx, result);
  }

  @Post('/requests/:userId', authenticate(), validate({ body: respondRequestSchema }))
  @ApiOperation({ summary: 'Accept, decline or cancel a friend request', tags: ['friends'] })
  async respond(ctx: StreetContext): Promise<void> {
    const { body } = validated(ctx, { body: respondRequestSchema });
    const user = getAuthUser(ctx);
    const result = await this.friends.respond(user.id, ctx.params['userId'] ?? '', body.action);
    sendJson(ctx, result);
  }

  @Delete('/:userId', authenticate())
  @ApiOperation({ summary: 'Remove a friend', tags: ['friends'] })
  async unfriend(ctx: StreetContext): Promise<void> {
    const user = getAuthUser(ctx);
    await this.friends.unfriend(user.id, ctx.params['userId'] ?? '');
    sendJson(ctx, { success: true });
  }

  @Post('/:userId/block', authenticate())
  @ApiOperation({ summary: 'Block a user', tags: ['friends'] })
  async block(ctx: StreetContext): Promise<void> {
    const user = getAuthUser(ctx);
    await this.friends.block(user.id, ctx.params['userId'] ?? '');
    sendJson(ctx, { blocked: true });
  }

  @Delete('/:userId/block', authenticate())
  @ApiOperation({ summary: 'Unblock a user', tags: ['friends'] })
  async unblock(ctx: StreetContext): Promise<void> {
    const user = getAuthUser(ctx);
    await this.friends.unblock(user.id, ctx.params['userId'] ?? '');
    sendJson(ctx, { unblocked: true });
  }

  @Get('/blocked', authenticate())
  @ApiOperation({ summary: 'List users I have blocked', tags: ['friends'] })
  async blocked(ctx: StreetContext): Promise<void> {
    const user = getAuthUser(ctx);
    const items = await this.friends.listBlocked(user.id);
    sendJson(ctx, { items });
  }
}

import {
  Controller,
  Get,
  Patch,
  Post,
  Delete,
  ApiOperation,
  validate,
  validated,
  type StreetContext,
} from 'streetjs';
import { getUsersService } from './users.service.js';
import { updateProfileSchema, customStatusSchema, searchUsersQuerySchema } from './users.schema.js';
import { authenticate, getAuthUser } from '../../security/guards.js';
import { sendJson, sendPage } from '../../core/http.js';
import { getConfig } from '../../core/config.js';

@Controller('/api/v1/users')
export class UsersController {
  private readonly users = getUsersService();

  @Get('/search', authenticate(), validate({ query: searchUsersQuerySchema }))
  @ApiOperation({ summary: 'Search users by name or username', tags: ['users'] })
  async search(ctx: StreetContext): Promise<void> {
    const { query } = validated(ctx, { query: searchUsersQuerySchema });
    const user = getAuthUser(ctx);
    const limit = Math.min(query.limit ?? getConfig().DEFAULT_PAGE_SIZE, getConfig().MAX_PAGE_SIZE);
    const result = await this.users.search(query.q, {
      limit,
      cursor: query.cursor ?? null,
      viewerId: user.id,
    });
    sendPage(ctx, result.items, {
      nextCursor: result.nextCursor,
      limit,
      hasMore: result.nextCursor !== null,
    });
  }

  @Patch('/me', authenticate(), validate({ body: updateProfileSchema }))
  @ApiOperation({ summary: 'Update the authenticated user profile', tags: ['users'] })
  async updateMe(ctx: StreetContext): Promise<void> {
    const { body } = validated(ctx, { body: updateProfileSchema });
    const user = getAuthUser(ctx);
    const profile = await this.users.updateProfile(user.id, body);
    sendJson(ctx, profile);
  }

  @Post('/me/custom-status', authenticate(), validate({ body: customStatusSchema }))
  @ApiOperation({ summary: 'Set or clear the custom presence status', tags: ['users'] })
  async setCustomStatus(ctx: StreetContext): Promise<void> {
    const { body } = validated(ctx, { body: customStatusSchema });
    const user = getAuthUser(ctx);
    await this.users.setCustomStatus(user.id, body.customStatus);
    sendJson(ctx, { success: true, customStatus: body.customStatus });
  }

  @Get('/me/friends', authenticate())
  @ApiOperation({ summary: 'List the authenticated user friends', tags: ['users'] })
  async myFriends(ctx: StreetContext): Promise<void> {
    const user = getAuthUser(ctx);
    const friends = await this.users.getFriends(user.id);
    sendJson(ctx, { items: friends });
  }

  @Get('/:id', authenticate())
  @ApiOperation({ summary: 'Get a public user profile', tags: ['users'] })
  async getProfile(ctx: StreetContext): Promise<void> {
    const user = getAuthUser(ctx);
    const profile = await this.users.getPublicProfile(ctx.params['id'] ?? '', user.id, user.id === ctx.params['id']);
    sendJson(ctx, profile);
  }

  @Delete('/me', authenticate())
  @ApiOperation({ summary: 'Permanently delete the authenticated account', tags: ['users'] })
  async deleteAccount(ctx: StreetContext): Promise<void> {
    const user = getAuthUser(ctx);
    await this.users.deleteAccount(user.id);
    sendJson(ctx, { success: true });
  }
}

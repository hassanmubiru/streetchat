import {
  Controller,
  Get,
  ApiOperation,
  validate,
  validated,
  z,
  type StreetContext,
} from 'streetjs';
import { getSearchService } from './search.service.js';
import { authenticate, getAuthUser } from '../../security/guards.js';
import { sendPage } from '../../core/http.js';
import { getConfig } from '../../core/config.js';

const searchMessagesQuerySchema = z.object({
  q: z.string().trim().min(1).max(200),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  cursor: z.string().optional(),
  conversationId: z.string().uuid('Invalid conversation id').optional(),
});

@Controller('/api/v1/search')
export class SearchController {
  private readonly search = getSearchService();

  @Get('/messages', authenticate(), validate({ query: searchMessagesQuerySchema }))
  @ApiOperation({ summary: 'Full-text search within my conversations', tags: ['search'] })
  async messages(ctx: StreetContext): Promise<void> {
    const { query } = validated(ctx, { query: searchMessagesQuerySchema });
    const user = getAuthUser(ctx);
    const limit = Math.min(query.limit ?? getConfig().DEFAULT_PAGE_SIZE, 100);
    const result = await this.search.searchMessages(user.id, query.q, {
      cursor: query.cursor ?? null,
      limit,
      conversationId: query.conversationId,
    });
    sendPage(ctx, result.items, {
      nextCursor: result.nextCursor,
      limit,
      hasMore: result.nextCursor !== null,
      meta: { total: result.total },
    });
  }
}

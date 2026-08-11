import {
  Controller,
  Get,
  Post,
  Patch,
  ApiOperation,
  validate,
  validated,
  type StreetContext,
} from 'streetjs';
import { getModerationService } from './moderation.service.js';
import {
  createReportSchema,
  resolveReportSchema,
  takeActionSchema,
  listReportsQuerySchema,
} from './moderation.schema.js';
import { authenticate, getAuthUser } from '../../security/guards.js';
import { sendJson, sendPage } from '../../core/http.js';
import { getConfig } from '../../core/config.js';

@Controller('/api/v1/moderation')
export class ModerationController {
  private readonly moderation = getModerationService();

  @Post('/reports', authenticate(), validate({ body: createReportSchema }))
  @ApiOperation({ summary: 'Report a user, message or conversation', tags: ['moderation'] })
  async report(ctx: StreetContext): Promise<void> {
    const { body } = validated(ctx, { body: createReportSchema });
    const user = getAuthUser(ctx);
    const report = await this.moderation.report(user.id, body);
    sendJson(ctx, report, undefined, 201);
  }

  @Get('/reports', authenticate(), validate({ query: listReportsQuerySchema }))
  @ApiOperation({ summary: 'List reports (moderators)', tags: ['moderation'] })
  async listReports(ctx: StreetContext): Promise<void> {
    const { query } = validated(ctx, { query: listReportsQuerySchema });
    const user = getAuthUser(ctx);
    const limit = Math.min(query.limit ?? getConfig().DEFAULT_PAGE_SIZE, 100);
    const result = await this.moderation.listReports(user.roles, {
      status: query.status,
      cursor: query.cursor ?? null,
      limit,
    });
    sendPage(ctx, result.items, {
      nextCursor: result.nextCursor,
      limit,
      hasMore: result.nextCursor !== null,
    });
  }

  @Patch('/reports/:reportId', authenticate(), validate({ body: resolveReportSchema }))
  @ApiOperation({ summary: 'Resolve or dismiss a report (moderators)', tags: ['moderation'] })
  async resolveReport(ctx: StreetContext): Promise<void> {
    const { body } = validated(ctx, { body: resolveReportSchema });
    const user = getAuthUser(ctx);
    const report = await this.moderation.resolveReport(user.roles, ctx.params['reportId'] ?? '', body);
    sendJson(ctx, report);
  }

  @Post('/actions', authenticate(), validate({ body: takeActionSchema }))
  @ApiOperation({ summary: 'Take a moderation action (moderators)', tags: ['moderation'] })
  async takeAction(ctx: StreetContext): Promise<void> {
    const { body } = validated(ctx, { body: takeActionSchema });
    const user = getAuthUser(ctx);
    const result = await this.moderation.takeAction(user.id, user.roles, body);
    sendJson(ctx, result);
  }
}

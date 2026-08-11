import {
  Controller,
  Get,
  Post,
  Delete,
  ApiOperation,
  type StreetContext,
} from 'streetjs';
import { getAttachmentsService } from './attachments.service.js';
import { authenticate, getAuthUser } from '../../security/guards.js';
import { sendJson } from '../../core/http.js';
import { badRequest } from '../../core/errors.js';
import { uploadTooLarge } from './attachments.errors.js';

@Controller('/api/v1/attachments')
export class AttachmentsController {
  private readonly attachments = getAttachmentsService();

  @Post('/upload', authenticate())
  @ApiOperation({ summary: 'Upload a file attachment (multipart/form-data, field `file`)', tags: ['attachments'] })
  async upload(ctx: StreetContext): Promise<void> {
    const user = getAuthUser(ctx);
    const file = ctx.files?.[0];
    if (!file) throw badRequest('No file provided in multipart field `file`');
    if (file.size === 0) throw badRequest('Empty file upload');
    if (file.size > Number(process.env.MAX_UPLOAD_BYTES ?? 50 * 1024 * 1024)) {
      throw uploadTooLarge();
    }
    const attachment = await this.attachments.acceptUpload(user.id, file);
    sendJson(ctx, attachment, undefined, 201);
  }

  @Get('/:id', authenticate())
  @ApiOperation({ summary: 'Get an attachment owned by the caller', tags: ['attachments'] })
  async get(ctx: StreetContext): Promise<void> {
    const user = getAuthUser(ctx);
    const attachment = await this.attachments.getOwned(user.id, ctx.params['id'] ?? '');
    sendJson(ctx, attachment);
  }

  @Delete('/:id', authenticate())
  @ApiOperation({ summary: 'Delete an unattached attachment', tags: ['attachments'] })
  async remove(ctx: StreetContext): Promise<void> {
    const user = getAuthUser(ctx);
    await this.attachments.deleteOwned(user.id, ctx.params['id'] ?? '');
    sendJson(ctx, { success: true });
  }
}

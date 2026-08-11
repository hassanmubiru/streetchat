import { UploadGuard } from 'streetjs';
import type { ParsedFile } from 'streetjs';
import { getConfig } from '../../core/config.js';
import { getDatabase } from '../../infra/db.js';
import { getJobRegistry, JOB_TYPES } from '../../infra/jobs.js';
import { cast } from '../../core/row.js';
import { notFound, forbidden, badRequest } from '../../core/errors.js';

/**
 * Attachment lifecycle.
 *
 * The REST layer accepts the uploaded file (already written to a temp path by
 * the framework's multipart parser), validates it with the framework's
 * `UploadGuard` (magic-byte MIME detection, size caps, EXIF stripping), records
 * an `attachments` row in `pending` status, and enqueues a `process_attachment`
 * job. The job uploads to S3, generates a thumbnail for images (sharp), and
 * flips the row to `ready` — or marks it `failed` and lets the job retry.
 */

export type AttachmentType = 'image' | 'video' | 'audio' | 'file';

export interface AttachmentView {
  id: string;
  uploaderId: string;
  type: AttachmentType;
  mimeType: string;
  fileName: string;
  sizeBytes: number;
  url: string | null;
  thumbnailUrl: string | null;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  status: 'pending' | 'processing' | 'ready' | 'failed';
  error: string | null;
  createdAt: string;
}

function mimeToType(mime: string): AttachmentType {
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  return 'file';
}

export class AttachmentsService {
  async acceptUpload(userId: string, file: ParsedFile): Promise<AttachmentView> {
    const cfg = getConfig();

    const guard = new UploadGuard({
      maxBytes: cfg.MAX_UPLOAD_BYTES,
      allowedMimeTypes: [...cfg.ALLOWED_ATTACHMENT_MIME_TYPES, ...cfg.ALLOWED_IMAGE_MIME_TYPES],
      stripExif: true,
    });
    const { accepted } = await guard.guard(file);

    const type = mimeToType(accepted.detectedMime);
    const row = await getDatabase().row(
      `INSERT INTO attachments (uploader_id, type, mime_type, file_name, size_bytes, status)
       VALUES ($1, $2, $3, $4, $5, 'pending')
       RETURNING id, uploader_id, type, mime_type, file_name, size_bytes, storage_key,
                 thumbnail_key, url, thumbnail_url, width, height, duration_ms, status, error, created_at`,
      [userId, type, accepted.detectedMime, accepted.originalName, accepted.size],
    );
    if (!row) throw new Error('attachment insert returned no row');

    void getJobRegistry()
      .enqueue(JOB_TYPES.PROCESS_ATTACHMENT, {
        attachmentId: row['id'],
        tempPath: accepted.path,
        mimeType: accepted.detectedMime,
        originalName: accepted.originalName,
      })
      .catch(() => undefined);

    return this.toView(row);
  }

  async getOwned(userId: string, attachmentId: string): Promise<AttachmentView> {
    const row = await getDatabase().row(
      `SELECT id, uploader_id, type, mime_type, file_name, size_bytes, storage_key,
              thumbnail_key, url, thumbnail_url, width, height, duration_ms, status, error, created_at
         FROM attachments WHERE id = $1`,
      [attachmentId],
    );
    if (!row) throw notFound('Attachment not found');
    if (row['uploader_id'] !== userId) throw forbidden('You do not own this attachment');
    return this.toView(row);
  }

  async deleteOwned(userId: string, attachmentId: string): Promise<void> {
    const row = await getDatabase().row(
      `SELECT id, uploader_id, storage_key, thumbnail_key, message_id FROM attachments WHERE id = $1`,
      [attachmentId],
    );
    if (!row) throw notFound('Attachment not found');
    if (row['uploader_id'] !== userId) throw forbidden('You do not own this attachment');
    if (row['message_id']) throw badRequest('Cannot delete an attachment that is attached to a message');

    await getDatabase().execute(`DELETE FROM attachments WHERE id = $1`, [attachmentId]);
    if (row['storage_key']) {
      void getJobRegistry()
        .enqueue(JOB_TYPES.DELETE_OBJECT, { keys: [row['storage_key'], row['thumbnail_key']].filter(Boolean) })
        .catch(() => undefined);
    }
  }

  private toView(row: Record<string, string | null>): AttachmentView {
    return {
      id: row['id'] ?? '',
      uploaderId: row['uploader_id'] ?? '',
      type: cast.text(row['type']) as AttachmentType,
      mimeType: cast.text(row['mime_type']) ?? '',
      fileName: cast.text(row['file_name']) ?? '',
      sizeBytes: cast.intOrZero(row['size_bytes']),
      url: cast.text(row['url']),
      thumbnailUrl: cast.text(row['thumbnail_url']),
      width: cast.int(row['width']),
      height: cast.int(row['height']),
      durationMs: cast.int(row['duration_ms']),
      status: cast.text(row['status']) as AttachmentView['status'],
      error: cast.text(row['error']),
      createdAt: cast.date(row['created_at'])?.toISOString() ?? '',
    };
  }
}

export function getAttachmentsService(): AttachmentsService {
  if (!attachments) attachments = new AttachmentsService();
  return attachments;
}

let attachments: AttachmentsService | null = null;

export function resetAttachmentsService(): void {
  attachments = null;
}

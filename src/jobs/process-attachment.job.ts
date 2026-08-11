import { readFileSync, unlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { getDatabase } from '../infra/db.js';
import { getStorage } from '../infra/storage.js';
import { getLogger } from '../core/logger.js';

export interface ProcessAttachmentPayload {
  attachmentId: string;
  tempPath: string;
  mimeType: string;
  originalName?: string;
}

/**
 * Upload a pending attachment to S3, generate an image thumbnail (sharp) and
 * flip the row to `ready`. If object storage is not configured the attachment
 * is marked `failed` (terminal) — the platform never simulates a stored file.
 * Transient provider errors are rethrown so the job retries.
 */
export async function handleProcessAttachment(payload: unknown): Promise<void> {
  const p = payload as ProcessAttachmentPayload;
  if (!p || typeof p.attachmentId !== 'string' || typeof p.tempPath !== 'string') {
    throw new Error('process_attachment job requires attachmentId and tempPath');
  }

  const db = getDatabase();
  const row = await db.row(
    `SELECT id, mime_type, file_name FROM attachments WHERE id = $1`,
    [p.attachmentId],
  );
  if (!row) {
    getLogger().warn('process_attachment skipped: attachment no longer exists', { attachmentId: p.attachmentId });
    return;
  }

  await db.execute(
    `UPDATE attachments SET status = 'processing' WHERE id = $1`,
    [p.attachmentId],
  );

  let storage;
  try {
    storage = getStorage();
  } catch (err) {
    const message = (err as Error).message;
    await markFailed(p.attachmentId, message);
    return;
  }

  let data: Buffer;
  try {
    data = readFileSync(p.tempPath);
  } catch {
    throw new Error(`Attachment temp file is missing: ${p.tempPath}`);
  }

  try {
    const hash = createHash('sha256').update(data).digest('hex').slice(0, 16);
    const baseKey = `attachments/${p.attachmentId}/${hash}`;
    const mime = p.mimeType || row['mime_type'] || 'application/octet-stream';

    let width: number | null = null;
    let height: number | null = null;
    let thumbnailKey: string | null = null;
    let thumbnailUrl: string | null = null;

    const isImage = mime.startsWith('image/');

    if (isImage) {
      const { default: sharp } = await import('sharp');
      const meta = await sharp(data).metadata();
      width = meta.width ?? null;
      height = meta.height ?? null;

      const thumb = await sharp(data)
        .resize({ width: 320, withoutEnlargement: true })
        .jpeg({ quality: 80 })
        .toBuffer();
      const thumbExt = '.jpg';
      thumbnailKey = `${baseKey}_thumb${thumbExt}`;
      await storage.write(thumbnailKey, thumb, 'image/jpeg');
      thumbnailUrl = storage.publicUrl(thumbnailKey);
    }

    const storageKey = `${baseKey}${extensionFor(mime)}`;
    const obj = await storage.write(storageKey, data, mime);

    await db.execute(
      `UPDATE attachments
          SET status = 'ready', storage_key = $2, url = $3, thumbnail_key = $4,
              thumbnail_url = $5, width = $6, height = $7, error = NULL
        WHERE id = $1`,
      [p.attachmentId, storageKey, obj.url, thumbnailKey, thumbnailUrl, width, height],
    );

    try {
      unlinkSync(p.tempPath);
    } catch {
      // Best-effort temp cleanup.
    }
    getLogger().info('attachment processed', { attachmentId: p.attachmentId, size: data.length });
  } catch (err) {
    const message = (err as Error).message;
    getLogger().error('attachment processing failed', { attachmentId: p.attachmentId, err: message });
    if (message.startsWith('S3 storage is not configured')) {
      await markFailed(p.attachmentId, message);
      return;
    }
    throw err;
  }
}

async function markFailed(attachmentId: string, error: string): Promise<void> {
  await getDatabase().execute(
    `UPDATE attachments SET status = 'failed', error = $2 WHERE id = $1`,
    [attachmentId, error.slice(0, 1000)],
  );
}

function extensionFor(mime: string): string {
  const map: Record<string, string> = {
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
    'image/gif': '.gif',
    'image/avif': '.avif',
    'video/mp4': '.mp4',
    'video/webm': '.webm',
    'video/quicktime': '.mov',
    'audio/mpeg': '.mp3',
    'audio/ogg': '.ogg',
    'audio/wav': '.wav',
    'audio/aac': '.aac',
    'application/pdf': '.pdf',
  };
  return map[mime] ?? `.${(mime.split('/')[1] ?? 'bin').replace(/[^a-z0-9]/gi, '')}`;
}

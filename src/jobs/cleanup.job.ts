import { getDatabase } from '../infra/db.js';
import { getLogger } from '../core/logger.js';

/**
 * Periodic maintenance run by the cron scheduler: purge expired single-use
 * tokens and revoked refresh tokens, and sweep orphaned pending attachments.
 */
export async function runCleanupExpired(): Promise<void> {
  const db = getDatabase();
  const deletedVerifications = await db.execute(
    `DELETE FROM email_verifications WHERE expires_at < clock_timestamp() OR used_at IS NOT NULL`,
  );
  const deletedResets = await db.execute(
    `DELETE FROM password_resets WHERE expires_at < clock_timestamp() OR used_at IS NOT NULL`,
  );
  const deletedRefresh = await db.execute(
    `DELETE FROM street_refresh_tokens WHERE expires_at < clock_timestamp() OR revoked_at IS NOT NULL`,
  );
  const staleAttachments = await db.execute(
    `DELETE FROM attachments
      WHERE status IN ('pending', 'processing', 'failed')
        AND created_at < clock_timestamp() - interval '24 hours'
        AND message_id IS NULL`,
  );
  getLogger().info('cleanup run completed', {
    emailVerifications: deletedVerifications,
    passwordResets: deletedResets,
    refreshTokens: deletedRefresh,
    staleAttachments,
  });
}

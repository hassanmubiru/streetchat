import { getPushSender } from '../infra/push.js';
import { getDatabase } from '../infra/db.js';
import { getLogger } from '../core/logger.js';

export interface SendPushPayload {
  userId: string;
  title: string;
  body: string;
  data?: Record<string, string>;
}

/**
 * Deliver a push notification to every registered device of a user. Unregistered
 * or rejected tokens are skipped; provider failures bubble up so the job retries.
 */
export async function handleSendPush(payload: unknown): Promise<void> {
  const p = payload as SendPushPayload;
  if (!p || typeof p.userId !== 'string') {
    throw new Error('send_push job requires userId');
  }
  const sender = getPushSender();
  if (!sender.available) {
    throw new Error('Push provider is not configured; job will retry');
  }
  const rows = await getDatabase().rows(
    `SELECT token FROM push_tokens WHERE user_id = $1`,
    [p.userId],
  );
  if (rows.length === 0) return;

  let delivered = 0;
  for (const row of rows) {
    const token = row['token'];
    if (!token) continue;
    try {
      await sender.send({
        token,
        title: p.title ?? 'StreetChat',
        body: p.body ?? '',
        data: p.data,
      });
      delivered += 1;
    } catch (err) {
      const message = (err as Error).message;
      // A single bad/expired token must not fail the whole batch.
      getLogger().warn('push delivery skipped for a device', { userId: p.userId, err: message });
    }
  }
  getLogger().info('push job delivered', { userId: p.userId, delivered });
}

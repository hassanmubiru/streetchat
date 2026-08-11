import type { JobQueue, CronScheduler } from 'streetjs';
import { JOB_TYPES } from '../infra/jobs.js';
import { handleSendEmail } from './send-email.job.js';
import { handleSendPush } from './send-push.job.js';
import { handleProcessAttachment } from './process-attachment.job.js';
import { handleDeleteObject } from './delete-object.job.js';
import { runCleanupExpired } from './cleanup.job.js';

/**
 * Wire every `JOB_TYPES` queue handler and schedule the periodic maintenance
 * jobs. Must be called once during bootstrap, after the queue is created.
 */
export function registerJobHandlers(queue: JobQueue, scheduler: CronScheduler): void {
  queue.register(JOB_TYPES.SEND_EMAIL, async (payload) => {
    await handleSendEmail(payload);
  });
  queue.register(JOB_TYPES.SEND_PUSH, async (payload) => {
    await handleSendPush(payload);
  });
  queue.register(JOB_TYPES.PROCESS_ATTACHMENT, async (payload) => {
    await handleProcessAttachment(payload);
  });
  queue.register(JOB_TYPES.DELETE_OBJECT, async (payload) => {
    await handleDeleteObject(payload);
  });

  queue.registerDlqPruning(scheduler, 10000);
  queue.registerJobHistoryPruning(scheduler, 1000);

  scheduler.register('0 2 * * *', 'cleanup_expired', runCleanupExpired);
}

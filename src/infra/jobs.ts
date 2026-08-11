import { JobQueue, CronScheduler, type RetryPolicy } from 'streetjs';
import { getConfig } from '../core/config.js';
import { getDatabase } from './db.js';
import { getLogger } from '../core/logger.js';

/**
 * PostgreSQL-backed background job queue and cron scheduler.
 */

export const JOB_TYPES = {
  SEND_EMAIL: 'send_email',
  SEND_PUSH: 'send_push',
  PROCESS_ATTACHMENT: 'process_attachment',
  DELETE_OBJECT: 'delete_object',
  CLEANUP_EXPIRED: 'cleanup_expired',
} as const;

export type JobType = (typeof JOB_TYPES)[keyof typeof JOB_TYPES];

export interface JobRegistry {
  queue: JobQueue;
  scheduler: CronScheduler;
  start(): void;
  stop(): void;
  enqueue(type: string, payload?: unknown, runAt?: Date): Promise<string>;
}

let registry: JobRegistry | null = null;

export function createJobRegistry(): JobRegistry {
  const cfg = getConfig();
  const db = getDatabase();
  const logger = getLogger();
  const queue = new JobQueue(db.pool, {
    concurrency: cfg.JOBS_CONCURRENCY,
    pollIntervalMs: cfg.JOBS_POLL_INTERVAL_MS,
    workerId: `${process.pid}-${Date.now()}`,
    heartbeatIntervalMs: 30_000,
    reaperIntervalMs: 60_000,
    staleJobThresholdMs: 2 * 60_000,
  });
  const scheduler = new CronScheduler();

  const defaultRetry: RetryPolicy = {
    maxAttempts: 5,
    initialDelayMs: 1_000,
    backoffMultiplier: 2,
    maxDelayMs: 5 * 60_000,
  };

  const instance: JobRegistry = {
    queue,
    scheduler,
    start() {
      queue.start();
      scheduler.start();
      logger.info('job registry started', {
        concurrency: cfg.JOBS_CONCURRENCY,
        pollIntervalMs: cfg.JOBS_POLL_INTERVAL_MS,
      });
    },
    stop() {
      queue.stop();
      scheduler.stop();
    },
    async enqueue(type, payload = {}, runAt) {
      const id = await queue.enqueue({ type, payload, runAt });
      return id;
    },
  };

  // Configure retry policies per job type.
  queue.setRetryPolicy(JOB_TYPES.SEND_EMAIL, defaultRetry);
  queue.setRetryPolicy(JOB_TYPES.SEND_PUSH, defaultRetry);
  queue.setRetryPolicy(JOB_TYPES.PROCESS_ATTACHMENT, {
    maxAttempts: 3,
    initialDelayMs: 500,
    backoffMultiplier: 2,
    maxDelayMs: 60_000,
  });
  queue.setRetryPolicy(JOB_TYPES.DELETE_OBJECT, { maxAttempts: 3, initialDelayMs: 1000, backoffMultiplier: 2, maxDelayMs: 60_000 });

  registry = instance;
  return instance;
}

export function getJobRegistry(): JobRegistry {
  if (!registry) return createJobRegistry();
  return registry;
}

export function resetJobRegistry(): void {
  registry = null;
}

import { mkdirSync } from 'node:fs';
import type { Server } from 'node:http';
import { streetApp, securityHeadersMiddleware, corsMiddleware } from 'streetjs';
import { loadConfig, type AppConfig } from './core/config.js';
import { getLogger } from './core/logger.js';
import { responseMiddleware } from './core/http.js';
import { createDatabase, getDatabase, type Database } from './infra/db.js';
import { createRedis, connectRedis, getRedis } from './infra/redis.js';
import { createJobRegistry, type JobRegistry } from './infra/jobs.js';
import { registerJobHandlers } from './jobs/index.js';
import { createRealtimeService, type RealtimeService } from './services/realtime.service.js';
import { generalRateLimit } from './infra/rateLimit.js';
import { AuthController } from './modules/auth/auth.controller.js';
import { UsersController } from './modules/users/users.controller.js';
import { FriendsController } from './modules/friends/friends.controller.js';
import { ConversationsController } from './modules/conversations/conversations.controller.js';
import { MessagesController } from './modules/messages/messages.controller.js';
import { NotificationsController } from './modules/notifications/notifications.controller.js';
import { SearchController } from './modules/search/search.controller.js';
import { AttachmentsController } from './modules/attachments/attachments.controller.js';
import { ModerationController } from './modules/moderation/moderation.controller.js';
import { HealthController } from './modules/health/health.controller.js';

/**
 * Assemble the full application (HTTP app, realtime, job registry) and start
 * listening. Returns a handle the caller can use to inspect and shut down the
 * stack. Kept separate from `main.ts` so integration tests can boot the same
 * process without installing signal handlers.
 */

export interface Application {
  cfg: AppConfig;
  server: Server;
  realtime: RealtimeService;
  jobs: JobRegistry;
  db: Database;
  /** Actual base URL of the listening server (resolves ephemeral ports). */
  baseUrl: string;
  close(): Promise<void>;
}

export async function createApplication(): Promise<Application> {
  const cfg = loadConfig();
  const logger = getLogger();

  logger.info('starting streetchat', {
    env: cfg.NODE_ENV,
    port: cfg.PORT,
    host: cfg.HOST,
  });

  mkdirSync(cfg.UPLOAD_DIR, { recursive: true });

  // --- Infrastructure ------------------------------------------------------
  const db = createDatabase();
  await db.initialize();
  logger.info('database pool initialized', { size: db.pool.size });

  createRedis();
  await connectRedis();

  const jobs = createJobRegistry();
  registerJobHandlers(jobs.queue, jobs.scheduler);

  const realtime = createRealtimeService();

  // --- HTTP application -----------------------------------------------------
  const app = streetApp({
    port: cfg.PORT,
    host: cfg.HOST,
    requestTimeoutMs: cfg.REQUEST_TIMEOUT_MS,
    maxBodyBytes: cfg.MAX_BODY_BYTES,
    uploadsDir: cfg.UPLOAD_DIR,
    globalMiddlewares: [
      responseMiddleware(),
      securityHeadersMiddleware(),
      corsMiddleware(cfg.CORS_ORIGINS),
      // Coarse global safety net (per-user when authenticated, per-IP otherwise).
      generalRateLimit(),
    ],
  });

  // --- Controllers ------------------------------------------------------------
  app.registerController(HealthController);
  app.registerController(AuthController);
  app.registerController(UsersController);
  app.registerController(FriendsController);
  app.registerController(ConversationsController);
  app.registerController(MessagesController);
  app.registerController(NotificationsController);
  app.registerController(SearchController);
  app.registerController(AttachmentsController);
  app.registerController(ModerationController);

  // --- Realtime (must attach before listen) -----------------------------------
  await realtime.attach(app.server);

  await app.listen(cfg.PORT, cfg.HOST);
  jobs.start();

  const addr = app.server.address();
  const port = typeof addr === 'object' && addr && 'port' in addr ? addr.port : cfg.PORT;
  const baseUrl = `http://127.0.0.1:${port}`;
  logger.info('streetchat is ready', {
    http: `http://${cfg.HOST}:${cfg.PORT}`,
    ws: cfg.WS_PATH,
    testBaseUrl: cfg.NODE_ENV === 'test' ? baseUrl : undefined,
  });

  return {
    cfg,
    server: app.server,
    realtime,
    jobs,
    db: getDatabase(),
    baseUrl,
    async close() {
      jobs.stop();
      await realtime.stop();
      await app.close();
      await getRedis().close();
      await db.close();
    },
  };
}

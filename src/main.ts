import { createApplication } from './app.js';
import { getLogger } from './core/logger.js';

async function bootstrap(): Promise<void> {
  const logger = getLogger();
  const application = await createApplication();

  let shuttingDown = false;
  async function shutdown(signal: string): Promise<void> {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('shutting down', { signal });
    const watchdog = setTimeout(() => {
      logger.error('forced exit after shutdown timeout');
      process.exit(1);
    }, 15_000);
    watchdog.unref();
    try {
      await application.close();
      logger.info('shutdown complete');
      process.exit(0);
    } catch (err) {
      logger.error('shutdown failed', { err: (err as Error).message });
      process.exit(1);
    }
  }

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

bootstrap().catch((err) => {
  const logger = getLogger();
  logger.error('fatal startup error', { err: (err as Error).message, stack: (err as Error).stack });
  process.exit(1);
});

import { Logger as StreetLogger } from 'streetjs';
import { getConfig } from './config.js';

/**
 * Application logger facade over the StreetJS structured logger.
 * Emits JSON log lines with service, level, timestamp and correlation id.
 */

export interface AppLogger {
  debug(msg: string, meta?: Record<string, unknown>): void;
  info(msg: string, meta?: Record<string, unknown>): void;
  warn(msg: string, meta?: Record<string, unknown>): void;
  error(msg: string, meta?: Record<string, unknown>): void;
  child(bindings: Record<string, unknown>): AppLogger;
}

class LoggerImpl implements AppLogger {
  constructor(private readonly logger: StreetLogger) {}

  debug(msg: string, meta?: Record<string, unknown>): void {
    this.logger.debug(msg, meta);
  }
  info(msg: string, meta?: Record<string, unknown>): void {
    this.logger.info(msg, meta);
  }
  warn(msg: string, meta?: Record<string, unknown>): void {
    this.logger.warn(msg, meta);
  }
  error(msg: string, meta?: Record<string, unknown>): void {
    this.logger.error(msg, meta);
  }
  child(bindings: Record<string, unknown>): AppLogger {
    return new LoggerImpl(this.logger.child(bindings));
  }
}

let root: AppLogger | null = null;

export function getLogger(): AppLogger {
  if (!root) {
    const cfg = getConfig();
    root = new LoggerImpl(
      new StreetLogger({
        service: cfg.SERVICE_NAME,
        level: cfg.LOG_LEVEL,
      }),
    );
  }
  return root;
}

export function setRootLogger(logger: AppLogger): void {
  root = logger;
}

export function resetLogger(): void {
  root = null;
}

import { PgPool } from 'streetjs';
import type { PgConnection, PgResult } from 'streetjs';
import { getConfig, parseDatabaseUrl } from '../core/config.js';
import { getLogger } from '../core/logger.js';

/**
 * Thin typed wrapper over the StreetJS PostgreSQL wire-driver pool.
 *
 * PostgreSQL returns every value as text or null over the wire protocol; the
 * `cast` helpers in `src/core/row.ts` convert values to their JS types.
 */

export interface Queryable {
  query(sql: string, params?: unknown[]): Promise<PgResult>;
  transaction<T>(fn: (conn: PgConnection) => Promise<T>): Promise<T>;
}

export class Database implements Queryable {
  readonly pool: PgPool;

  constructor(pool: PgPool) {
    this.pool = pool;
  }

  async initialize(): Promise<void> {
    await this.pool.ensureInitialized();
  }

  query(sql: string, params?: unknown[]): Promise<PgResult> {
    return this.pool.query(sql, params);
  }

  async rows(sql: string, params?: unknown[]): Promise<Record<string, string | null>[]> {
    const res = await this.pool.query(sql, params);
    return res.rows;
  }

  async row(sql: string, params?: unknown[]): Promise<Record<string, string | null> | null> {
    const res = await this.pool.query(sql, params);
    return res.rows[0] ?? null;
  }

  async execute(sql: string, params?: unknown[]): Promise<number> {
    const res = await this.pool.query(sql, params);
    return res.rowCount;
  }

  async scalar<T = string>(sql: string, params?: unknown[]): Promise<T | null> {
    const res = await this.pool.query(sql, params);
    const row = res.rows[0];
    if (!row) return null;
    const value = Object.values(row)[0];
    return (value as unknown as T) ?? null;
  }

  transaction<T>(fn: (conn: PgConnection) => Promise<T>): Promise<T> {
    return this.pool.transaction(fn);
  }

  get stats() {
    return {
      size: this.pool.size,
      idle: this.pool.idle,
      waiting: this.pool.waiting,
      avgAcquireMs: this.pool.avgAcquireMs,
    };
  }

  async close(): Promise<void> {
    await this.pool.close();
  }
}

let db: Database | null = null;

export function createDatabase(): Database {
  const cfg = getConfig();
  const pg = parseDatabaseUrl(cfg.DATABASE_URL);
  const logger = getLogger();
  const pool = new PgPool({
    host: pg.host,
    port: pg.port,
    user: pg.user,
    password: pg.password,
    database: pg.database,
    connectTimeoutMs: cfg.DATABASE_CONNECT_TIMEOUT_MS,
    minConnections: cfg.DATABASE_POOL_MIN,
    maxConnections: cfg.DATABASE_POOL_MAX,
  });
  pool.events.on('pool:exhausted', (state) => {
    logger.warn('database pool exhausted', { state });
  });
  db = new Database(pool);
  return db;
}

export function getDatabase(): Database {
  if (!db) return createDatabase();
  return db;
}

export function resetDatabase(): void {
  db = null;
}

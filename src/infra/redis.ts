import { RedisClient } from 'streetjs';
import { getConfig, parseRedisUrl } from '../core/config.js';
import { getLogger } from '../core/logger.js';

/**
 * Redis infrastructure: connection management, key/value operations, pub/sub.
 * Used for distributed rate limiting, presence, realtime fan-out and caching.
 */

export class Redis {
  private readonly client: RedisClient;
  private connected = false;

  constructor(opts?: { host?: string; port?: number; password?: string; url?: string }) {
    const cfg = getConfig();
    if (opts?.url) {
      const parsed = parseRedisUrl(opts.url);
      this.client = new RedisClient({
        host: parsed.host,
        port: parsed.port,
        password: parsed.password,
      });
    } else {
      const parsed = parseRedisUrl(cfg.REDIS_URL);
      this.client = new RedisClient({
        host: opts?.host ?? parsed.host,
        port: opts?.port ?? parsed.port,
        password: opts?.password ?? parsed.password,
      });
    }
  }

  async connect(): Promise<void> {
    if (this.connected) return;
    await this.client.connect();
    this.connected = true;
  }

  get isConnected(): boolean {
    return this.connected;
  }

  command(args: (string | number)[]): Promise<unknown> {
    return this.client.command(args);
  }

  async get(key: string): Promise<string | null> {
    return this.client.get(key);
  }

  async set(key: string, value: string, ttlMs?: number): Promise<void> {
    return this.client.set(key, value, ttlMs);
  }

  async setJson(key: string, value: unknown, ttlMs?: number): Promise<void> {
    await this.client.set(key, JSON.stringify(value), ttlMs);
  }

  async getJson<T>(key: string): Promise<T | null> {
    const raw = await this.client.get(key);
    if (raw === null) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  async del(key: string): Promise<void> {
    return this.client.del(key);
  }

  /** Atomic increment; returns the new value. */
  async incr(key: string, ttlMs?: number): Promise<number> {
    const res = await this.client.command(['INCR', key]);
    const n = typeof res === 'number' ? res : Number(res);
    if (ttlMs && n === 1) {
      await this.client.command(['PEXPIRE', key, String(ttlMs)]);
    }
    return n;
  }

  /** Set a key only if it does not already exist. Returns true when set. */
  async setNx(key: string, value: string, ttlMs?: number): Promise<boolean> {
    const args = ttlMs
      ? ['SET', key, value, 'PX', String(ttlMs), 'NX']
      : ['SET', key, value, 'NX'];
    const res = await this.client.command(args);
    return res === 'OK';
  }

  /** Keyed set for presence / online membership with a TTL. */
  async addToSet(key: string, member: string): Promise<void> {
    await this.client.command(['SADD', key, member]);
  }

  async removeFromSet(key: string, member: string): Promise<void> {
    await this.client.command(['SREM', key, member]);
  }

  async setMembers(key: string): Promise<string[]> {
    const res = await this.client.command(['SMEMBERS', key]);
    if (!Array.isArray(res)) return [];
    return res.map(String);
  }

  /** Publish a JSON payload on a channel. */
  async publish(channel: string, message: unknown): Promise<void> {
    const payload = typeof message === 'string' ? message : JSON.stringify(message);
    await this.client.publish(channel, payload);
  }

  /** Subscribe to a channel; returns an unsubscribe function. */
  async subscribe(channel: string, handler: (message: string) => void): Promise<() => void> {
    return this.client.subscribe(channel, handler);
  }

  async close(): Promise<void> {
    this.client.close();
    this.connected = false;
  }
}

let redis: Redis | null = null;

export function createRedis(url?: string): Redis {
  redis = new Redis({ url });
  return redis;
}

export function getRedis(): Redis {
  if (!redis) return createRedis();
  return redis;
}

export function resetRedis(): void {
  redis = null;
}

export async function connectRedis(): Promise<void> {
  const logger = getLogger();
  const r = getRedis();
  await r.connect();
  logger.info('connected to redis');
}

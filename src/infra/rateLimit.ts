import { rateLimit, RedisRateLimitStore, type MiddlewareFn, type RateLimitStore, InMemoryRateLimitStore } from 'streetjs';
import { getConfig } from '../core/config.js';
import { getRedis } from './redis.js';

/**
 * Rate-limiting factories. When `RATE_LIMIT_STORE=redis`, limits are enforced
 * across all instances via a Redis sliding window; otherwise a per-instance
 * in-memory store is used (single-process deployments).
 */

let store: RateLimitStore | null = null;

function getStore(): RateLimitStore {
  if (store) return store;
  const cfg = getConfig();
  if (cfg.RATE_LIMIT_STORE === 'redis') {
    store = new RedisRateLimitStore(getRedis(), { keyPrefix: 'streetchat:ratelimit:' });
  } else {
    store = new InMemoryRateLimitStore();
  }
  return store;
}

export function resetRateLimitStore(): void {
  store = null;
}

export function authRateLimit(): MiddlewareFn {
  const cfg = getConfig();
  return rateLimit({
    scope: 'ip',
    requests: cfg.RATE_LIMIT_AUTH_ATTEMPTS,
    window: cfg.RATE_LIMIT_AUTH_WINDOW_MS,
    store: getStore(),
    trustProxy: cfg.TRUST_PROXY,
    message: 'Too many authentication attempts. Try again later.',
  });
}

export function generalRateLimit(): MiddlewareFn {
  const cfg = getConfig();
  return rateLimit({
    scope: 'user',
    requests: cfg.RATE_LIMIT_GENERAL_PER_MINUTE,
    window: '1m',
    store: getStore(),
    trustProxy: cfg.TRUST_PROXY,
    message: 'Rate limit exceeded.',
  });
}

export function wsRateLimit(): MiddlewareFn {
  const cfg = getConfig();
  return rateLimit({
    scope: 'user',
    requests: cfg.RATE_LIMIT_WS_PER_MINUTE,
    window: '1m',
    store: getStore(),
    trustProxy: cfg.TRUST_PROXY,
    message: 'Realtime rate limit exceeded.',
  });
}

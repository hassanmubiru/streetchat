import type { StreetContext } from 'streetjs';
import { toApiError } from './errors.js';
import { getLogger } from './logger.js';

/**
 * Consistent response envelope:
 *
 * Success:  { success: true,  data, meta? }
 * Error:    { success: false, error: { code, message, details? } }
 */

export interface PageMeta {
  nextCursor?: string | null;
  prevCursor?: string | null;
  limit: number;
  hasMore: boolean;
}

export function sendJson<T>(ctx: StreetContext, data: T, meta?: Record<string, unknown>, status = 200): void {
  ctx.json({ success: true, data, ...(meta ? { meta } : {}) }, status);
}

export function sendPage<T>(
  ctx: StreetContext,
  items: T[],
  opts: {
    nextCursor?: string | null;
    prevCursor?: string | null;
    limit: number;
    hasMore: boolean;
    meta?: Record<string, unknown>;
  },
): void {
  const pageMeta: PageMeta = {
    limit: opts.limit,
    hasMore: opts.hasMore,
    nextCursor: opts.nextCursor ?? null,
    prevCursor: opts.prevCursor ?? null,
  };
  ctx.json(
    {
      success: true,
      data: items,
      meta: { page: pageMeta, ...(opts.meta ?? {}) },
    },
    200,
  );
}

/** Write an error envelope. If the response was already sent, logs a warning. */
export function sendError(ctx: StreetContext, err: unknown): void {
  if (ctx.sent) {
    getLogger().warn('attempted to send error after response completed', {
      path: ctx.path,
    });
    return;
  }
  const apiError = toApiError(err);
  const body = {
    success: false,
    error: {
      code: apiError.code,
      message: apiError.message,
      ...(apiError.details !== undefined ? { details: apiError.details } : {}),
    },
  };
  ctx.json(body, apiError.status);
}

/**
 * Global response-normalizing middleware. Installed first in the pipeline so
 * every error thrown anywhere below is converted to the consistent error
 * envelope and every success is left untouched.
 */
export function responseMiddleware(): (ctx: StreetContext, next: () => Promise<void>) => Promise<void> {
  return async (ctx, next) => {
    try {
      await next();
    } catch (err) {
      sendError(ctx, err);
    }
  };
}

// --- Cursor encoding --------------------------------------------------------

/**
 * Encode a composite cursor (array of comparable values) as an opaque,
 * lexicographically-safe base64url string.
 */
export function encodeCursor(keys: (string | number)[]): string {
  return Buffer.from(JSON.stringify(keys), 'utf8').toString('base64url');
}

/** Decode a cursor produced by {@link encodeCursor}. Returns null when invalid. */
export function decodeCursor(raw: string | undefined | null): (string | number)[] | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    if (!Array.isArray(parsed)) return null;
    for (const v of parsed) {
      if (typeof v !== 'string' && typeof v !== 'number') return null;
    }
    return parsed as (string | number)[];
  } catch {
    return null;
  }
}

/** Parse the `limit` query param with safe bounds. */
export function resolveLimit(ctx: StreetContext, max = 200, def = 50): number {
  const raw = ctx.query['limit'];
  if (!raw) return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) return def;
  return Math.min(n, max);
}

export function parsePositiveInt(value: string | undefined, def: number): number {
  if (!value) return def;
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : def;
}

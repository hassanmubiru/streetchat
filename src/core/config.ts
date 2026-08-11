import { z } from 'streetjs';

/**
 * StreetChat application configuration.
 *
 * Every value is sourced from environment variables, validated at process
 * startup via a zod schema, and made immutable. Unknown variables are ignored;
 * missing required variables abort the process with the failing variable names
 * printed (never their values).
 */

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  SERVICE_NAME: z.string().min(1).default('streetchat'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),

  // --- PostgreSQL -----------------------------------------------------------
  DATABASE_URL: z
    .string()
    .default('postgresql://postgres:postgres@localhost:5432/streetchat'),
  DATABASE_POOL_MIN: z.coerce.number().int().min(0).default(2),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(200).default(20),
  DATABASE_CONNECT_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),

  // --- Redis -----------------------------------------------------------------
  REDIS_URL: z.string().default('redis://localhost:6379'),
  REDIS_PASSWORD: z.string().optional(),

  // --- JWT --------------------------------------------------------------------
  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
  JWT_REFRESH_SECRET: z.string().min(32, 'JWT_REFRESH_SECRET must be at least 32 characters'),
  JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().positive().default(15 * 60),
  JWT_REFRESH_TTL_DAYS: z.coerce.number().int().positive().default(30),
  JWT_ISSUER: z.string().default('streetchat'),
  JWT_AUDIENCE: z.string().default('streetchat'),

  // --- S3-compatible object storage ------------------------------------------
  S3_ENDPOINT: z.string().url().default('https://s3.amazonaws.com'),
  S3_REGION: z.string().default('us-east-1'),
  S3_BUCKET: z.string().default('streetchat'),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  S3_PREFIX: z.string().default('uploads'),
  /** Public base URL used to build object URLs. Defaults to S3_ENDPOINT/bucket. */
  S3_PUBLIC_BASE_URL: z.string().url().optional(),
  S3_FORCE_PATH_STYLE: z.coerce.boolean().default(false),

  // --- Email (SendGrid) -------------------------------------------------------
  SENDGRID_API_KEY: z.string().optional(),
  EMAIL_FROM: z.string().email().default('no-reply@streetchat.local'),
  /** Public frontend base URL used in email links. */
  EMAIL_FRONTEND_URL: z.string().url().default('http://localhost:3000'),

  // --- Push notifications (Firebase Cloud Messaging HTTP v1) ------------------
  FCM_PROJECT_ID: z.string().optional(),
  /** Service account JSON, either inline or a path to a JSON file. */
  FCM_SERVICE_ACCOUNT: z.string().optional(),
  FCM_VAPID_PUBLIC_KEY: z.string().optional(),

  // --- HTTP -------------------------------------------------------------------
  PUBLIC_API_URL: z.string().url().default('http://localhost:3000'),
  CORS_ORIGINS: z
    .string()
    .default('http://localhost:3000')
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  TRUST_PROXY: z.coerce.boolean().default(false),
  MAX_BODY_BYTES: z.coerce.number().int().positive().default(10 * 1024 * 1024),
  REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(30_000),

  // --- Uploads ----------------------------------------------------------------
  UPLOAD_DIR: z.string().default('./uploads'),
  MAX_UPLOAD_BYTES: z.coerce.number().int().positive().default(50 * 1024 * 1024),
  /** Comma-separated allowed image MIME types for avatar/attachments. */
  ALLOWED_IMAGE_MIME_TYPES: z
    .string()
    .default('image/jpeg,image/png,image/webp,image/gif,image/avif')
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ALLOWED_ATTACHMENT_MIME_TYPES: z
    .string()
    .default('image/jpeg,image/png,image/webp,image/gif,image/avif,video/mp4,video/webm,video/quicktime,audio/mpeg,audio/ogg,audio/wav,audio/aac,application/pdf')
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),

  // --- Rate limiting ----------------------------------------------------------
  RATE_LIMIT_STORE: z.enum(['memory', 'redis']).default('redis'),
  RATE_LIMIT_AUTH_ATTEMPTS: z.coerce.number().int().positive().default(10),
  RATE_LIMIT_AUTH_WINDOW_MS: z.coerce.number().int().positive().default(15 * 60 * 1000),
  RATE_LIMIT_GENERAL_PER_MINUTE: z.coerce.number().int().positive().default(300),
  RATE_LIMIT_WS_PER_MINUTE: z.coerce.number().int().positive().default(600),

  // --- Presence ---------------------------------------------------------------
  PRESENCE_TTL_SECONDS: z.coerce.number().int().positive().default(120),

  // --- Logging ----------------------------------------------------------------
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),

  // --- Realtime ---------------------------------------------------------------
  WS_PATH: z.string().default('/ws'),
  WS_HEARTBEAT_INTERVAL_MS: z.coerce.number().int().positive().default(30_000),
  WS_MAX_CONNECTIONS: z.coerce.number().int().positive().default(100_000),

  // --- Jobs -------------------------------------------------------------------
  JOBS_CONCURRENCY: z.coerce.number().int().positive().default(8),
  JOBS_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(1_000),

  // --- Pagination defaults ----------------------------------------------------
  DEFAULT_PAGE_SIZE: z.coerce.number().int().positive().default(50),
  MAX_PAGE_SIZE: z.coerce.number().int().positive().default(200),
});

export type AppConfig = z.infer<typeof envSchema>;

let cached: AppConfig | null = null;

/**
 * Load and validate configuration from the environment exactly once per
 * process. On validation failure the failing variable *names* are printed to
 * stderr and the process exits (matching the framework's `validateEnv`
 * contract — values are never printed).
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  if (cached) return cached;
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const names = parsed.error.issues.map((i) => `  - ${i.path.join('.')}`).join('\n');
    // eslint-disable-next-line no-console
    console.error(`[config] Invalid configuration. Failing variables:\n${names}`);
    process.exit(1);
  }
  cached = parsed.data;
  return cached;
}

export function getConfig(): AppConfig {
  if (!cached) return loadConfig();
  return cached;
}

export function resetConfig(): void {
  cached = null;
}

/** Parse a redis:// or rediss:// URL into connection options. */
export function parseRedisUrl(url: string): {
  host: string;
  port: number;
  password?: string;
  db?: number;
} {
  const u = new URL(url);
  return {
    host: u.hostname,
    port: Number(u.port || '6379'),
    password: u.password ? decodeURIComponent(u.password) : undefined,
    db: u.pathname && u.pathname.length > 1 ? Number(u.pathname.slice(1)) : undefined,
  };
}

/** Parse a postgres:// or postgresql:// URL into connection options. */
export function parseDatabaseUrl(url: string): {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
} {
  const u = new URL(url);
  return {
    host: u.hostname,
    port: Number(u.port || '5432'),
    user: decodeURIComponent(u.username || 'postgres'),
    password: decodeURIComponent(u.password || ''),
    database: decodeURIComponent(u.pathname.slice(1)),
  };
}

import { Readable } from 'node:stream';
import { createHash } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { signAwsV4 } from 'streetjs';
import { getConfig } from '../core/config.js';
import { getLogger } from '../core/logger.js';
import { providerError } from '../core/errors.js';

/**
 * Object storage facade over an S3-compatible endpoint (AWS S3, MinIO, R2,
 * Scaleway, etc.). Supports path-style and virtual-hosted addressing and real
 * PUT/GET/DELETE with AWS SigV4 signing via the framework's `signAwsV4`.
 */

export type StorageObject = {
  key: string;
  url: string;
  contentType?: string;
};

function sha256Hex(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

const EMPTY_SHA256 = sha256Hex(Buffer.alloc(0));

interface S3ClientOptions {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
}

export class S3Client {
  private readonly endpoint: URL;
  private readonly region: string;
  private readonly bucket: string;
  private readonly accessKeyId: string;
  private readonly secretAccessKey: string;
  private readonly forcePathStyle: boolean;

  constructor(opts: S3ClientOptions) {
    this.endpoint = new URL(opts.endpoint.replace(/\/+$/, ''));
    this.region = opts.region;
    this.bucket = opts.bucket;
    this.accessKeyId = opts.accessKeyId;
    this.secretAccessKey = opts.secretAccessKey;
    this.forcePathStyle = opts.forcePathStyle;
  }

  private hostFor(): { host: string; pathPrefix: string } {
    const isAws = this.endpoint.hostname.endsWith('amazonaws.com');
    if (!isAws || this.forcePathStyle) {
      return {
        host: this.endpoint.host,
        pathPrefix: `/${this.bucket}`,
      };
    }
    return {
      host: `${this.bucket}.${this.endpoint.host}`,
      pathPrefix: '',
    };
  }

  private objectPath(key: string): string {
    const { pathPrefix } = this.hostFor();
    const encoded = key
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    return `${pathPrefix}/${encoded}`;
  }

  private async send(
    method: 'PUT' | 'GET' | 'DELETE' | 'HEAD',
    path: string,
    opts: { headers?: Record<string, string>; body?: Buffer },
  ): Promise<{ status: number; body: Buffer; headers: Record<string, string | string[] | undefined> }> {
    const { host } = this.hostFor();
    const tls = this.endpoint.protocol === 'https:';
    const lib = tls ? httpsRequest : httpRequest;
    const headers: Record<string, string> = {
      ...(opts.headers ?? {}),
      host,
    };
    const payloadHash = opts.body ? sha256Hex(opts.body) : EMPTY_SHA256;
    const signed = signAwsV4({
      method,
      host,
      path,
      region: this.region,
      service: 's3',
      accessKeyId: this.accessKeyId,
      secretAccessKey: this.secretAccessKey,
      payloadHash,
      extraHeaders: headers,
    });
    return await new Promise((resolve, reject) => {
      const req = lib(
        {
          method,
          hostname: this.endpoint.hostname,
          port: this.endpoint.port ? Number(this.endpoint.port) : tls ? 443 : 80,
          path,
          headers: signed,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () =>
            resolve({
              status: res.statusCode ?? 0,
              body: Buffer.concat(chunks),
              headers: res.headers,
            }),
          );
          res.on('error', reject);
        },
      );
      req.on('error', reject);
      if (opts.body) req.write(opts.body);
      req.end();
    });
  }

  async put(key: string, data: Buffer, contentType: string): Promise<void> {
    const path = this.objectPath(key);
    const res = await this.send('PUT', path, {
      body: data,
      headers: { 'content-type': contentType },
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`S3 PUT failed (${res.status}): ${res.body.toString('utf8').slice(0, 256)}`);
    }
  }

  async get(key: string): Promise<Buffer> {
    const path = this.objectPath(key);
    const res = await this.send('GET', path, {});
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`S3 GET failed (${res.status})`);
    }
    return res.body;
  }

  async delete(key: string): Promise<void> {
    const path = this.objectPath(key);
    const res = await this.send('DELETE', path, {});
    // S3 returns 204; 404 means it never existed which is fine.
    if (res.status !== 204 && res.status !== 404) {
      throw new Error(`S3 DELETE failed (${res.status})`);
    }
  }

  async exists(key: string): Promise<boolean> {
    const path = this.objectPath(key);
    const res = await this.send('HEAD', path, {});
    return res.status === 200;
  }
}

export class StorageService {
  private readonly client: S3Client;
  private readonly prefix: string;
  private readonly publicBaseUrl: string;

  constructor() {
    const cfg = getConfig();
    if (!cfg.S3_ACCESS_KEY_ID || !cfg.S3_SECRET_ACCESS_KEY) {
      throw new Error(
        'S3 storage is not configured: S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY must be set',
      );
    }
    this.prefix = cfg.S3_PREFIX.replace(/^\/+|\/+$/g, '');
    this.client = new S3Client({
      endpoint: cfg.S3_ENDPOINT,
      region: cfg.S3_REGION,
      bucket: cfg.S3_BUCKET,
      accessKeyId: cfg.S3_ACCESS_KEY_ID,
      secretAccessKey: cfg.S3_SECRET_ACCESS_KEY,
      forcePathStyle: cfg.S3_FORCE_PATH_STYLE,
    });
    this.publicBaseUrl = cfg.S3_PUBLIC_BASE_URL ?? `${cfg.S3_ENDPOINT.replace(/\/+$/, '')}/${cfg.S3_BUCKET}`;
  }

  private fullKey(key: string): string {
    const normalized = key.replace(/^\/+|\/+$/g, '');
    return normalized ? `${this.prefix}/${normalized}` : normalized;
  }

  /** Build the public URL for a stored object (may be a CDN base URL). */
  publicUrl(key: string): string {
    return `${this.publicBaseUrl.replace(/\/+$/, '')}/${this.fullKey(key)}`;
  }

  async write(key: string, data: Buffer, contentType: string): Promise<StorageObject> {
    try {
      const full = this.fullKey(key);
      await this.client.put(full, data, contentType);
      return { key, url: this.publicUrl(key), contentType };
    } catch (err) {
      getLogger().error('s3 write failed', { key, err: (err as Error).message });
      throw providerError('Failed to store object', (err as Error).message);
    }
  }

  async read(key: string): Promise<Buffer> {
    try {
      return await this.client.get(this.fullKey(key));
    } catch (err) {
      getLogger().error('s3 read failed', { key, err: (err as Error).message });
      throw providerError('Failed to read object', (err as Error).message);
    }
  }

  async readStream(key: string): Promise<NodeJS.ReadableStream> {
    const buf = await this.read(key);
    return Readable.from(buf);
  }

  async delete(key: string): Promise<void> {
    try {
      await this.client.delete(this.fullKey(key));
    } catch (err) {
      getLogger().warn('s3 delete failed', { key, err: (err as Error).message });
    }
  }

  async exists(key: string): Promise<boolean> {
    return this.client.exists(this.fullKey(key));
  }
}

let storage: StorageService | null = null;

export function createStorage(): StorageService {
  storage = new StorageService();
  return storage;
}

export function getStorage(): StorageService {
  if (!storage) return createStorage();
  return storage;
}

export function resetStorage(): void {
  storage = null;
}

import { readFileSync } from 'node:fs';
import { createSign } from 'node:crypto';
import { getConfig } from '../core/config.js';
import { getLogger } from '../core/logger.js';
import { providerError } from '../core/errors.js';

/**
 * Push notification delivery via Firebase Cloud Messaging HTTP v1 API.
 *
 * Requires FCM_PROJECT_ID and FCM_SERVICE_ACCOUNT (inline JSON or path). The
 * service obtains a short-lived OAuth2 access token signed with the service
 * account's private key and sends real `messages:send` requests. When the
 * provider is not configured, sending throws so callers can handle the outage
 * explicitly — delivery is never simulated.
 */

export interface PushMessage {
  /** Push device registration token. */
  token: string;
  title: string;
  body: string;
  /** Arbitrary data payload delivered to the client. */
  data?: Record<string, string>;
  /** Optional image URL shown with the notification. */
  imageUrl?: string;
}

export interface PushSender {
  readonly available: boolean;
  send(message: PushMessage): Promise<void>;
}

interface ServiceAccount {
  project_id?: string;
  client_email?: string;
  private_key?: string;
  token_uri?: string;
}

class FcmV1PushSender implements PushSender {
  private readonly projectId: string;
  private readonly serviceAccount: ServiceAccount;
  private cachedToken: { value: string; expiresAt: number } | null = null;

  constructor() {
    const cfg = getConfig();
    if (!cfg.FCM_PROJECT_ID || !cfg.FCM_SERVICE_ACCOUNT) {
      this.projectId = '';
      this.serviceAccount = {};
      return;
    }
    this.projectId = cfg.FCM_PROJECT_ID;
    const raw = cfg.FCM_SERVICE_ACCOUNT.trim();
    let parsed: ServiceAccount;
    try {
      parsed = raw.startsWith('{') ? (JSON.parse(raw) as ServiceAccount) : (JSON.parse(readFileSync(raw, 'utf8')) as ServiceAccount);
    } catch (err) {
      throw new Error(`Failed to parse FCM_SERVICE_ACCOUNT: ${(err as Error).message}`);
    }
    this.serviceAccount = parsed;
  }

  get available(): boolean {
    return Boolean(this.projectId && this.serviceAccount.client_email && this.serviceAccount.private_key);
  }

  private async accessToken(): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    if (this.cachedToken && this.cachedToken.expiresAt > now + 60) {
      return this.cachedToken.value;
    }
    const { client_email, private_key, token_uri } = this.serviceAccount;
    if (!client_email || !private_key) {
      throw providerError('FCM service account is missing client_email or private_key');
    }
    const header = { alg: 'RS256', typ: 'JWT' };
    const claims = {
      iss: client_email,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: token_uri ?? 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600,
    };
    const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const signingInput = `${b64(header)}.${b64(claims)}`;
    const signature = createSign('RSA-SHA256').update(signingInput).sign(private_key, 'base64url');
    const assertion = `${signingInput}.${signature}`;

    const params = new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    });
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
    });
    if (!res.ok) {
      const body = await res.text();
      throw providerError(`FCM token request failed (${res.status})`, body.slice(0, 300));
    }
    const json = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!json.access_token) {
      throw providerError('FCM token response missing access_token');
    }
    this.cachedToken = {
      value: json.access_token,
      expiresAt: now + (json.expires_in ?? 3600),
    };
    return json.access_token;
  }

  async send(message: PushMessage): Promise<void> {
    if (!this.available) {
      throw providerError(
        'Push provider is not configured. Set FCM_PROJECT_ID and FCM_SERVICE_ACCOUNT.',
      );
    }
    const token = await this.accessToken();
    const body = {
      message: {
        token: message.token,
        notification: {
          title: message.title,
          body: message.body,
          ...(message.imageUrl ? { image: message.imageUrl } : {}),
        },
        ...(message.data && Object.keys(message.data).length > 0
          ? { data: message.data }
          : {}),
      },
    };
    const url = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(this.projectId)}/messages:send`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const text = await res.text();
      getLogger().error('push send failed', { status: res.status, err: text.slice(0, 300) });
      throw providerError(`FCM send failed (${res.status})`, text.slice(0, 300));
    }
    getLogger().info('push sent', { token: maskToken(message.token) });
  }
}

function maskToken(token: string): string {
  return token.length <= 8 ? '***' : `${token.slice(0, 4)}...${token.slice(-4)}`;
}

let sender: PushSender | null = null;

export function createPushSender(): PushSender {
  sender = new FcmV1PushSender();
  return sender;
}

export function getPushSender(): PushSender {
  if (!sender) return createPushSender();
  return sender;
}

export function resetPushSender(): void {
  sender = null;
}

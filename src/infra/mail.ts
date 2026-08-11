import { SendGridClient, type MailMessage } from 'streetjs';
import { getConfig } from '../core/config.js';
import { getLogger } from '../core/logger.js';
import { providerError } from '../core/errors.js';

/**
 * Email delivery over a real provider (SendGrid v3 API).
 *
 * When SENDGRID_API_KEY is unset, the sender is "unavailable": any attempt to
 * send throws `providerError` so background jobs fail and retry — the platform
 * never silently drops mail or simulates delivery.
 */

export interface EmailSender {
  readonly available: boolean;
  send(message: MailMessage): Promise<void>;
}

class SendGridEmailSender implements EmailSender {
  private readonly client: SendGridClient | null;
  private readonly defaultFrom: string;

  constructor() {
    const cfg = getConfig();
    this.defaultFrom = cfg.EMAIL_FROM;
    this.client = cfg.SENDGRID_API_KEY
      ? new SendGridClient({
          apiKey: cfg.SENDGRID_API_KEY,
          defaultFrom: this.defaultFrom,
          timeoutMs: 30_000,
        })
      : null;
  }

  get available(): boolean {
    return this.client !== null;
  }

  async send(message: MailMessage): Promise<void> {
    if (!this.client) {
      throw providerError(
        'Email provider is not configured. Set SENDGRID_API_KEY to enable email delivery.',
      );
    }
    try {
      await this.client.send({
        to: message.to,
        subject: message.subject,
        from: message.from ?? this.defaultFrom,
        text: message.text,
        html: message.html,
      });
      getLogger().info('email sent', { to: message.to, subject: message.subject });
    } catch (err) {
      getLogger().error('email send failed', { to: message.to, err: (err as Error).message });
      throw providerError('Email delivery failed', (err as Error).message);
    }
  }
}

let sender: EmailSender | null = null;

export function createEmailSender(): EmailSender {
  sender = new SendGridEmailSender();
  return sender;
}

export function getEmailSender(): EmailSender {
  if (!sender) return createEmailSender();
  return sender;
}

export function resetEmailSender(): void {
  sender = null;
}

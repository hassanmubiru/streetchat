import { getEmailSender } from '../infra/mail.js';
import { getLogger } from '../core/logger.js';

export interface SendEmailPayload {
  to: string;
  subject: string;
  text?: string;
  html?: string;
}

export async function handleSendEmail(payload: unknown): Promise<void> {
  const p = payload as SendEmailPayload;
  if (!p || typeof p.to !== 'string' || typeof p.subject !== 'string') {
    throw new Error('send_email job requires to and subject');
  }
  await getEmailSender().send({
    to: p.to,
    subject: p.subject,
    text: p.text,
    html: p.html,
  });
  getLogger().info('email job delivered', { to: p.to });
}

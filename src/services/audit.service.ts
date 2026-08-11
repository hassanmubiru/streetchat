import type { StreetContext } from 'streetjs';
import { AuditWriter, auditLoginSuccess, auditLoginFailure, auditLogout, auditTokenRefresh } from 'streetjs';
import { getDatabase } from '../infra/db.js';
import { getLogger } from '../core/logger.js';

/**
 * Business audit logging (append-only `audit_logs` table) plus authentication
 * audit events written through the framework's `AuditWriter`.
 */

export interface AuditEntry {
  actorId?: string | null;
  action: string;
  entityType?: string | null;
  entityId?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  metadata?: Record<string, unknown>;
}

export class AuditService {
  private readonly writer = new AuditWriter(getDatabase());

  async write(entry: AuditEntry): Promise<void> {
    try {
      await getDatabase().execute(
        `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, ip, user_agent, metadata)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
        [
          entry.actorId ?? null,
          entry.action,
          entry.entityType ?? null,
          entry.entityId ?? null,
          entry.ip ?? null,
          entry.userAgent ?? null,
          JSON.stringify(entry.metadata ?? {}),
        ],
      );
    } catch (err) {
      getLogger().error('audit write failed', { action: entry.action, err: (err as Error).message });
    }
  }

  // --- Framework auth-audit helpers ------------------------------------------

  loginSuccess(details: { actorId?: string; ip?: string; userAgent?: string } = {}): Promise<void> {
    return auditLoginSuccess(this.writer, details);
  }

  loginFailure(details: { actorId?: string; ip?: string; userAgent?: string } = {}): Promise<void> {
    return auditLoginFailure(this.writer, details);
  }

  logout(details: { actorId?: string; ip?: string; userAgent?: string } = {}): Promise<void> {
    return auditLogout(this.writer, details);
  }

  tokenRefresh(details: { actorId?: string; ip?: string; userAgent?: string; details?: Record<string, unknown> } = {}): Promise<void> {
    return auditTokenRefresh(this.writer, details);
  }

  static fromContext(ctx: StreetContext): { ip: string | null; userAgent: string | null } {
    return {
      ip: ctx.req.socket.remoteAddress ?? null,
      userAgent: ctx.headers['user-agent'] ?? null,
    };
  }
}

let audit: AuditService | null = null;

export function createAuditService(): AuditService {
  audit = new AuditService();
  return audit;
}

export function getAuditService(): AuditService {
  if (!audit) return createAuditService();
  return audit;
}

export function resetAuditService(): void {
  audit = null;
}

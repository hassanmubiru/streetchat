import { z } from 'streetjs';

export const createReportSchema = z.object({
  targetType: z.enum(['user', 'message', 'conversation']),
  targetId: z.string().uuid('Invalid target id'),
  reason: z.string().trim().min(1).max(2000),
  details: z.record(z.string(), z.unknown()).optional(),
});

export const resolveReportSchema = z.object({
  status: z.enum(['resolved', 'dismissed']),
  resolution: z.string().trim().max(2000).optional(),
});

export const takeActionSchema = z.object({
  targetUserId: z.string().uuid('Invalid user id').optional(),
  action: z.enum(['warn', 'timeout', 'suspend', 'ban', 'delete_message', 'restore']),
  reason: z.string().trim().min(1).max(2000),
  durationSeconds: z.coerce.number().int().positive().optional(),
  messageId: z.string().uuid('Invalid message id').optional(),
});

export const listReportsQuerySchema = z.object({
  status: z.enum(['open', 'investigating', 'resolved', 'dismissed']).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  cursor: z.string().optional(),
});

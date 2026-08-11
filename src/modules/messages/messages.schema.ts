import { z } from 'streetjs';

export const sendMessageSchema = z
  .object({
    body: z.string().trim().min(1).max(4000).optional(),
    type: z.enum(['text', 'image', 'video', 'audio', 'file']).optional(),
    threadId: z.string().uuid('Invalid thread id').optional(),
    replyToId: z.string().uuid('Invalid reply target').optional(),
    attachmentIds: z.array(z.string().uuid('Invalid attachment id')).max(10).optional(),
    clientMessageId: z.string().trim().min(1).max(64).optional(),
  })
  .refine((v) => v.body !== undefined || (v.attachmentIds?.length ?? 0) > 0, {
    message: 'A message must have a body or at least one attachment',
  });

export const editMessageSchema = z.object({
  body: z.string().trim().min(1).max(4000),
});

export const reactMessageSchema = z.object({
  emoji: z.string().trim().min(1).max(32),
});

export const listMessagesQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
  cursor: z.string().optional(),
  threadId: z.string().uuid('Invalid thread id').optional(),
});

export const listThreadQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
  cursor: z.string().optional(),
});

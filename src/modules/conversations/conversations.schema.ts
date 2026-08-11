import { z } from 'streetjs';

export const createDirectSchema = z.object({
  userId: z.string().uuid('Invalid user id'),
});

export const createGroupSchema = z.object({
  name: z.string().trim().min(1).max(100),
  memberIds: z.array(z.string().uuid()).min(1).max(500).optional(),
  description: z.string().trim().max(1000).optional(),
  topic: z.string().trim().max(500).optional(),
});

export const createChannelSchema = z.object({
  name: z.string().trim().min(1).max(100),
  isPublic: z.boolean().optional(),
  description: z.string().trim().max(1000).optional(),
  topic: z.string().trim().max(500).optional(),
});

export const updateConversationSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  description: z.string().trim().max(1000).nullable().optional(),
  topic: z.string().trim().max(500).nullable().optional(),
});

export const addMemberSchema = z.object({
  userId: z.string().uuid('Invalid user id'),
  role: z.enum(['admin', 'member']).optional(),
});

export const updateMemberSchema = z.object({
  role: z.enum(['owner', 'admin', 'member']).optional(),
  notificationPreference: z.enum(['all', 'mentions', 'none']).optional(),
});

export const listConversationsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).optional(),
  cursor: z.string().optional(),
  archived: z.enum(['true', 'false']).optional(),
});

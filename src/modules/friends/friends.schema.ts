import { z } from 'streetjs';

export const friendRequestSchema = z.object({
  userId: z.string().uuid('Invalid user id'),
});

export const respondRequestSchema = z.object({
  action: z.enum(['accept', 'decline', 'cancel']),
});

import { z } from 'streetjs';

export const updateProfileSchema = z
  .object({
    displayName: z.string().trim().min(1).max(64).optional(),
    username: z
      .string()
      .trim()
      .min(3)
      .max(32)
      .regex(/^[a-zA-Z0-9_]+$/, 'Username may only contain letters, numbers and underscores')
      .optional(),
    bio: z.string().trim().max(280).nullable().optional(),
    locale: z.string().min(2).max(10).optional(),
    timezone: z.string().max(64).nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'At least one field is required' });

export const customStatusSchema = z.object({
  customStatus: z.string().trim().max(120).nullable(),
});

export const searchUsersQuerySchema = z.object({
  q: z.string().trim().min(1).max(100),
  limit: z.coerce.number().int().min(1).max(50).optional(),
  cursor: z.string().optional(),
});

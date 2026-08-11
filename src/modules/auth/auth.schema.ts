import { z } from 'streetjs';

/**
 * Auth request/response validation schemas (zod). Each source schema is
 * applied by the `validate()` middleware before the handler runs.
 */

export const registerBodySchema = z.object({
  email: z.string().email('A valid email is required').max(254),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(128, 'Password must be at most 128 characters')
    .regex(/[a-zA-Z]/, 'Password must contain at least one letter')
    .regex(/[0-9]/, 'Password must contain at least one number'),
  displayName: z.string().trim().min(1).max(64),
  username: z
    .string()
    .trim()
    .min(3)
    .max(32)
    .regex(/^[a-z0-9_]+$/, 'Username may only contain lowercase letters, numbers and underscores'),
  locale: z.string().regex(/^[a-zA-Z]{2}(-[a-zA-Z]{2})?$/).optional(),
});

export const loginBodySchema = z.object({
  email: z.string().email('A valid email is required'),
  password: z.string().min(1, 'Password is required'),
  deviceName: z.string().max(200).optional(),
});

export const refreshBodySchema = z.object({
  refreshToken: z.string().min(20, 'A refresh token is required'),
});

export const verifyEmailSchema = z.object({
  token: z.string().min(20, 'A verification token is required'),
});

export const resendVerificationSchema = z.object({
  email: z.string().email().optional(),
});

export const forgotPasswordSchema = z.object({
  email: z.string().email('A valid email is required'),
});

export const resetPasswordSchema = z.object({
  token: z.string().min(20, 'A reset token is required'),
  password: z
    .string()
    .min(8)
    .max(128)
    .regex(/[a-zA-Z]/)
    .regex(/[0-9]/),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z
    .string()
    .min(8)
    .max(128)
    .regex(/[a-zA-Z]/)
    .regex(/[0-9]/),
});

export const registerDeviceSchema = z.object({
  platform: z.enum(['ios', 'android', 'web']),
  token: z.string().min(10).max(512),
});

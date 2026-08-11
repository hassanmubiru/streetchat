import {
  Controller,
  Get,
  Post,
  ApiOperation,
  RateLimit,
  validate,
  validated,
  type StreetContext,
} from 'streetjs';
import { getAuthService } from './auth.service.js';
import { authenticate, getAuthUser } from '../../security/guards.js';
import { sendJson } from '../../core/http.js';
import {
  registerBodySchema,
  loginBodySchema,
  refreshBodySchema,
  verifyEmailSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  changePasswordSchema,
  registerDeviceSchema,
} from './auth.schema.js';

@Controller('/api/v1/auth')
export class AuthController {
  private readonly auth = getAuthService();

  @Post('/register', validate({ body: registerBodySchema }))
  @RateLimit({ requests: 5, window: 60_000, key: 'ip' })
  @ApiOperation({ summary: 'Register a new account', tags: ['auth'] })
  async register(ctx: StreetContext): Promise<void> {
    const { body } = validated(ctx, { body: registerBodySchema });
    const result = await this.auth.register(body);
    sendJson(ctx, result);
  }

  @Post('/login', validate({ body: loginBodySchema }))
  @RateLimit({ requests: 10, window: 15 * 60 * 1000, key: 'ip' })
  @ApiOperation({ summary: 'Log in and receive a token pair', tags: ['auth'] })
  async login(ctx: StreetContext): Promise<void> {
    const { body } = validated(ctx, { body: loginBodySchema });
    const result = await this.auth.login(
      { email: body.email, password: body.password },
      { ip: ctx.req.socket.remoteAddress ?? null, userAgent: ctx.headers['user-agent'] ?? null, deviceName: body.deviceName ?? null },
    );
    sendJson(ctx, result);
  }

  @Post('/refresh', validate({ body: refreshBodySchema }))
  @ApiOperation({ summary: 'Rotate a refresh token and issue a new token pair', tags: ['auth'] })
  async refresh(ctx: StreetContext): Promise<void> {
    const { body } = validated(ctx, { body: refreshBodySchema });
    const result = await this.auth.refresh(body.refreshToken, {
      ip: ctx.req.socket.remoteAddress ?? null,
      userAgent: ctx.headers['user-agent'] ?? null,
    });
    sendJson(ctx, result);
  }

  @Post('/logout', validate({ body: refreshBodySchema }))
  @ApiOperation({ summary: 'Revoke a refresh token (logout a device)', tags: ['auth'] })
  async logout(ctx: StreetContext): Promise<void> {
    const { body } = validated(ctx, { body: refreshBodySchema });
    await this.auth.logout(body.refreshToken, {
      ip: ctx.req.socket.remoteAddress ?? null,
      userAgent: ctx.headers['user-agent'] ?? null,
    });
    sendJson(ctx, { success: true });
  }

  @Post('/logout-all')
  @ApiOperation({ summary: 'Revoke all sessions for the authenticated user', tags: ['auth'] })
  async logoutAll(ctx: StreetContext): Promise<void> {
    const user = getAuthUser(ctx);
    await this.auth.logoutAll(user.id, {
      ip: ctx.req.socket.remoteAddress ?? null,
      userAgent: ctx.headers['user-agent'] ?? null,
    });
    sendJson(ctx, { success: true });
  }

  @Post('/verify-email', validate({ body: verifyEmailSchema }))
  @ApiOperation({ summary: 'Verify an email address with a token', tags: ['auth'] })
  async verifyEmail(ctx: StreetContext): Promise<void> {
    const { body } = validated(ctx, { body: verifyEmailSchema });
    await this.auth.verifyEmail(body.token);
    sendJson(ctx, { emailVerified: true });
  }

  @Post('/resend-verification', authenticate())
  @RateLimit({ requests: 3, window: 60_000, key: 'ip' })
  @ApiOperation({ summary: 'Resend the email verification message', tags: ['auth'] })
  async resendVerification(ctx: StreetContext): Promise<void> {
    const user = getAuthUser(ctx);
    await this.auth.resendVerification(user.id);
    sendJson(ctx, { sent: true });
  }

  @Post('/forgot-password', validate({ body: forgotPasswordSchema }))
  @RateLimit({ requests: 5, window: 15 * 60 * 1000, key: 'ip' })
  @ApiOperation({ summary: 'Request a password reset email', tags: ['auth'] })
  async forgotPassword(ctx: StreetContext): Promise<void> {
    const { body } = validated(ctx, { body: forgotPasswordSchema });
    await this.auth.requestPasswordReset(body.email, {
      ip: ctx.req.socket.remoteAddress ?? null,
      userAgent: ctx.headers['user-agent'] ?? null,
    });
    sendJson(ctx, { sent: true });
  }

  @Post('/reset-password', validate({ body: resetPasswordSchema }))
  @ApiOperation({ summary: 'Set a new password using a reset token', tags: ['auth'] })
  async resetPassword(ctx: StreetContext): Promise<void> {
    const { body } = validated(ctx, { body: resetPasswordSchema });
    await this.auth.resetPassword(body.token, body.password, {
      ip: ctx.req.socket.remoteAddress ?? null,
      userAgent: ctx.headers['user-agent'] ?? null,
    });
    sendJson(ctx, { success: true });
  }

  @Post('/change-password', authenticate(), validate({ body: changePasswordSchema }))
  @ApiOperation({ summary: 'Change the authenticated user password', tags: ['auth'] })
  async changePassword(ctx: StreetContext): Promise<void> {
    const { body } = validated(ctx, { body: changePasswordSchema });
    const user = getAuthUser(ctx);
    await this.auth.changePassword(user.id, body.currentPassword, body.newPassword);
    sendJson(ctx, { success: true });
  }

  @Get('/me', authenticate())
  @ApiOperation({ summary: 'Current authenticated user', tags: ['auth'] })
  async me(ctx: StreetContext): Promise<void> {
    const user = getAuthUser(ctx);
    const { getPublicProfile } = await import('../users/users.service.js');
    const profile = await getPublicProfile(user.id);
    sendJson(ctx, profile);
  }

  @Post('/devices', authenticate(), validate({ body: registerDeviceSchema }))
  @ApiOperation({ summary: 'Register a push notification device', tags: ['auth'] })
  async registerDevice(ctx: StreetContext): Promise<void> {
    const { body } = validated(ctx, { body: registerDeviceSchema });
    const user = getAuthUser(ctx);
    await this.auth.registerDevice(user.id, body.platform, body.token);
    sendJson(ctx, { registered: true });
  }

  @Post('/devices/:deviceId/remove', authenticate())
  @ApiOperation({ summary: 'Remove a registered push device', tags: ['auth'] })
  async removeDevice(ctx: StreetContext): Promise<void> {
    const user = getAuthUser(ctx);
    await this.auth.removeDevice(user.id, ctx.params['deviceId'] ?? '');
    sendJson(ctx, { removed: true });
  }

  @Get('/devices', authenticate())
  @ApiOperation({ summary: 'List registered push devices', tags: ['auth'] })
  async listDevices(ctx: StreetContext): Promise<void> {
    const user = getAuthUser(ctx);
    const devices = await this.auth.listDevices(user.id);
    sendJson(ctx, { devices });
  }
}

/** Lightweight request metadata helper for audit context. */
export const AuditContext = {
  from(ctx: StreetContext) {
    return {
      ip: ctx.req.socket.remoteAddress ?? null,
      userAgent: ctx.headers['user-agent'] ?? null,
    };
  },
};

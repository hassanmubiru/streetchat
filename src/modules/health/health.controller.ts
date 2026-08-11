import { Controller, Get, ApiOperation, type StreetContext } from 'streetjs';
import { sendJson } from '../../core/http.js';
import { getDatabase } from '../../infra/db.js';
import { getRedis } from '../../infra/redis.js';

@Controller('/api/v1/health')
export class HealthController {
  @Get('')
  @ApiOperation({ summary: 'Liveness and dependency health check', tags: ['health'] })
  async health(ctx: StreetContext): Promise<void> {
    const checks: Record<string, { ok: boolean; detail?: string }> = {};

    try {
      await getDatabase().scalar('SELECT 1 AS ok');
      checks.postgres = { ok: true };
    } catch (err) {
      checks.postgres = { ok: false, detail: (err as Error).message };
    }

    try {
      const redis = getRedis();
      if (redis.isConnected) {
        checks.redis = { ok: true };
      } else {
        await redis.connect();
        checks.redis = { ok: true };
      }
    } catch (err) {
      checks.redis = { ok: false, detail: (err as Error).message };
    }

    const allOk = Object.values(checks).every((c) => c.ok);
    sendJson(ctx, { status: allOk ? 'ok' : 'degraded', checks }, undefined, allOk ? 200 : 503);
  }
}

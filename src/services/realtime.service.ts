import type { IncomingMessage } from 'node:http';
import type { Server } from 'node:http';
import { ChannelHub, StreetWebSocketServer, type StreetSocket } from 'streetjs';
import { getConfig } from '../core/config.js';
import { getLogger } from '../core/logger.js';
import { getRedis } from '../infra/redis.js';
import { getDatabase } from '../infra/db.js';
import { cast } from '../core/row.js';
import type { AuthContextUser } from '../core/domain.js';

/**
 * Realtime layer.
 *
 * A per-instance in-process {@link ChannelHub} handles local fan-out; a single
 * shared Redis pub/sub channel relays events across instances so every instance
 * publishes to its local members for every conversation. Per-user presence and
 * per-room membership are stored in Redis with TTL-based liveness so they stay
 * consistent across instances.
 *
 * Room names:
 *   conv:<conversationId>  — live messaging, typing, receipts, reactions
 *   user:<userId>          — notifications, presence, profile updates
 */

export const RT_EVENTS = {
  MESSAGE_NEW: 'message:new',
  MESSAGE_UPDATE: 'message:update',
  MESSAGE_DELETE: 'message:delete',
  REACTION_ADD: 'message:reaction:add',
  REACTION_REMOVE: 'message:reaction:remove',
  TYPING: 'typing',
  RECEIPT_DELIVERED: 'receipt:delivered',
  RECEIPT_READ: 'receipt:read',
  CONVERSATION_UPDATE: 'conversation:update',
  CONVERSATION_MEMBER_UPDATE: 'conversation:member:update',
  CONVERSATION_DELETE: 'conversation:delete',
  NOTIFICATION_NEW: 'notification:new',
  PRESENCE_CHANGE: 'presence:change',
  PRESENCE_JOIN: 'presence:join',
  PRESENCE_LEAVE: 'presence:leave',
  USER_UPDATE: 'user:update',
  THREAD_UPDATE: 'thread:update',
  MESSAGE_READ: 'message:read',
  FRIEND_REQUEST: 'friend:request',
  FRIEND_ACCEPTED: 'friend:accepted',
  MODERATION_ACTION: 'moderation:action',
} as const;

export type PresenceStatus = 'online' | 'idle' | 'offline';

export interface PresenceInfo {
  userId: string;
  status: PresenceStatus;
  customStatus: string | null;
  lastSeenAt: string | null;
}

interface ConnState {
  socket: StreetSocket;
  userId: string;
  channels: Set<string>;
}

const RT_CHANNEL = 'streetchat:rt';
const PRESENCE_KEY = (userId: string) => `presence:${userId}`;
const ROOM_KEY = (room: string) => `rtroom:${room}`;
const SUB_CACHE_TTL = 60_000;

interface RtEnvelope {
  room: string;
  type: string;
  payload: unknown;
  exceptUserId?: string;
  ts: number;
}

export class RealtimeService {
  readonly hub = new ChannelHub({ typingTtlMs: 6_000 });
  private readonly wsServer: StreetWebSocketServer;
  private readonly connections = new Map<string, ConnState>();
  private readonly logger = getLogger();
  private readonly upgradeSessions = new WeakMap<IncomingMessage, AuthContextUser>();
  private unsubscribeRedis: (() => void) | null = null;

  constructor() {
    const cfg = getConfig();
    this.wsServer = new StreetWebSocketServer({
      path: cfg.WS_PATH,
      heartbeatIntervalMs: cfg.WS_HEARTBEAT_INTERVAL_MS,
      maxConnections: cfg.WS_MAX_CONNECTIONS,
      allowedOrigins: [...cfg.CORS_ORIGINS],
      authFn: (req) => this.authorizeUpgrade(req),
    });
  }

  // --- Lifecycle ------------------------------------------------------------

  async attach(server: Server): Promise<void> {
    this.wsServer.attach(server, (socket, req) => {
      void this.onConnection(socket, req);
    });
    const redis = getRedis();
    this.unsubscribeRedis = await redis.subscribe(RT_CHANNEL, (raw) => {
      try {
        const env = JSON.parse(raw) as RtEnvelope;
        this.fanOutLocal(env);
      } catch {
        // Ignore malformed relay frames.
      }
    });
    this.logger.info('realtime relay subscribed', { channel: RT_CHANNEL });
  }

  async stop(): Promise<void> {
    this.unsubscribeRedis?.();
    this.unsubscribeRedis = null;
    await this.wsServer.close();
  }

  // --- WebSocket upgrade auth ------------------------------------------------

  private async authorizeUpgrade(req: IncomingMessage): Promise<boolean> {
    try {
      const { getTokenService } = await import('../security/tokens.js');
      const url = new URL(req.url ?? '/', 'http://localhost');
      const token = url.searchParams.get('token') ?? extractBearer(req.headers['authorization']);
      if (!token) return false;
      const claims = getTokenService().verifyAccessToken(token);
      if (!claims?.sub) return false;
      const { loadAuthUser } = await import('../security/guards.js');
      const user = await loadAuthUser(claims.sub);
      if (!user || user.status !== 'active' || user.tokenVersion !== claims.ver) return false;
      this.upgradeSessions.set(req, user);
      return true;
    } catch {
      return false;
    }
  }

  // --- Connection handling ---------------------------------------------------

  private async onConnection(socket: StreetSocket, req: IncomingMessage): Promise<void> {
    const user = this.upgradeSessions.get(req);
    if (!user) {
      socket.close(4401, 'Unauthorized');
      return;
    }
    this.upgradeSessions.delete(req);

    const state: ConnState = { socket, userId: user.id, channels: new Set() };
    this.connections.set(socket.id, state);

    socket.on('*', (msg) => {
      void this.dispatchCommand(socket, state, msg as { type?: string; payload?: unknown });
    });
    socket.onClose(() => {
      this.connections.delete(socket.id);
      for (const channel of state.channels) {
        this.hub.leave(channel, state.userId, socket);
      }
      void this.setPresenceFromConnections(user.id);
    });

    await this.setPresence(user.id, 'online');
    socket.emit('connected', {
      connectionId: socket.id,
      userId: user.id,
      timestamp: Date.now(),
    });
  }

  // --- Client command dispatch -------------------------------------------------

  private async dispatchCommand(
    socket: StreetSocket,
    state: ConnState,
    msg: { type?: string; payload?: unknown },
  ): Promise<void> {
    const type = msg?.type;
    const payload = (msg?.payload ?? {}) as Record<string, unknown>;
    try {
      switch (type) {
        case 'subscribe':
          await this.handleSubscribe(socket, state, payload);
          break;
        case 'unsubscribe':
          await this.handleUnsubscribe(socket, state, payload);
          break;
        case 'typing':
          await this.handleTyping(state, payload);
          break;
        case 'read':
          await this.handleRead(state, payload);
          break;
        case 'presence:get':
          await this.handlePresenceGet(socket, payload);
          break;
        case 'ping':
          socket.emit('pong', { timestamp: Date.now() });
          break;
        default:
          socket.emit('error', { code: 'UNKNOWN_EVENT', message: `Unknown event: ${String(type)}` });
      }
    } catch (err) {
      this.logger.warn('ws command failed', { type, err: (err as Error).message });
      socket.emit('error', { code: 'COMMAND_FAILED', message: (err as Error).message });
    }
  }

  // --- Subscription authorization ---------------------------------------------

  private async canSubscribe(channel: string, userId: string): Promise<boolean> {
    if (channel === 'system') return true;
    if (channel.startsWith('conv:')) {
      return this.isConversationMember(channel.slice(5), userId);
    }
    if (channel.startsWith('user:')) {
      const targetId = channel.slice(5);
      if (targetId === userId) return true;
      return this.areFriends(userId, targetId);
    }
    return false;
  }

  private async isConversationMember(conversationId: string, userId: string): Promise<boolean> {
    const redis = getRedis();
    const cacheKey = `sub:conv:${conversationId}:${userId}`;
    const cached = await redis.get(cacheKey);
    if (cached === '1') return true;
    if (cached === '0') return false;
    const row = await getDatabase().row(
      `SELECT 1 AS ok FROM conversation_members WHERE conversation_id = $1 AND user_id = $2`,
      [conversationId, userId],
    );
    const ok = row !== null;
    await redis.set(cacheKey, ok ? '1' : '0', SUB_CACHE_TTL);
    return ok;
  }

  private async areFriends(userA: string, userB: string): Promise<boolean> {
    const redis = getRedis();
    const cacheKey = `sub:friend:${userA}:${userB}`;
    const cached = await redis.get(cacheKey);
    if (cached !== null) return cached === '1';
    const db = getDatabase();
    const row = await db.row(
      `SELECT 1 AS ok FROM friendships f
       WHERE f.status = 'accepted'
         AND ((f.requester_id = $1 AND f.addressee_id = $2) OR (f.requester_id = $2 AND f.addressee_id = $1))
       LIMIT 1`,
      [userA, userB],
    );
    const ok = row !== null;
    await redis.set(cacheKey, ok ? '1' : '0', SUB_CACHE_TTL);
    return ok;
  }

  private async handleSubscribe(socket: StreetSocket, state: ConnState, payload: Record<string, unknown>): Promise<void> {
    const channels = Array.isArray(payload['channels']) ? (payload['channels'] as unknown[]) : [];
    for (const ch of channels) {
      if (typeof ch !== 'string') continue;
      const allowed = await this.canSubscribe(ch, state.userId);
      if (!allowed) {
        socket.emit('subscription:denied', { channel: ch, reason: 'forbidden' });
        continue;
      }
      state.channels.add(ch);
      this.hub.join(ch, state.userId, socket);
      await this.markRoomMember(ch, state.userId);
      socket.emit('subscribed', { channel: ch });
    }
  }

  private async handleUnsubscribe(socket: StreetSocket, state: ConnState, payload: Record<string, unknown>): Promise<void> {
    const channel = typeof payload['channel'] === 'string' ? payload['channel'] : null;
    if (!channel) return;
    state.channels.delete(channel);
    this.hub.leave(channel, state.userId, socket);
    socket.emit('unsubscribed', { channel });
  }

  // --- Typing / read ----------------------------------------------------------

  private async handleTyping(state: ConnState, payload: Record<string, unknown>): Promise<void> {
    const conversationId = typeof payload['conversationId'] === 'string' ? payload['conversationId'] : null;
    const typing = payload['typing'] !== false;
    if (!conversationId) return;
    const room = `conv:${conversationId}`;
    this.hub.setTyping(room, state.userId, typing, state.socket);
    this.publish(room, RT_EVENTS.TYPING, {
      conversationId,
      userId: state.userId,
      typing,
      at: Date.now(),
    }, state.userId);
  }

  private async handleRead(state: ConnState, payload: Record<string, unknown>): Promise<void> {
    const conversationId = typeof payload['conversationId'] === 'string' ? payload['conversationId'] : null;
    const messageId = typeof payload['messageId'] === 'string' ? payload['messageId'] : null;
    if (!conversationId || !messageId) return;
    const { updateReadReceipt } = await import('../modules/messages/messages.receipts.js');
    await updateReadReceipt(state.userId, conversationId, messageId);
  }

  // --- Presence ----------------------------------------------------------------

  private async handlePresenceGet(socket: StreetSocket, payload: Record<string, unknown>): Promise<void> {
    const userIds = Array.isArray(payload['userIds']) ? (payload['userIds'] as unknown[]) : [];
    const results: PresenceInfo[] = [];
    for (const uid of userIds) {
      if (typeof uid === 'string') {
        results.push(await this.presenceStatus(uid));
      }
    }
    socket.emit('presence', { users: results });
  }

  async setPresence(userId: string, status: PresenceStatus, customStatus: string | null = null): Promise<void> {
    const redis = getRedis();
    const key = PRESENCE_KEY(userId);
    const info: PresenceInfo = { userId, status, customStatus, lastSeenAt: new Date().toISOString() };
    await redis.setJson(key, info, getConfig().PRESENCE_TTL_SECONDS * 1000);
    this.publish(`user:${userId}`, RT_EVENTS.PRESENCE_CHANGE, info);
  }

  async presenceStatus(userId: string): Promise<PresenceInfo> {
    const cached = await getRedis().getJson<PresenceInfo>(PRESENCE_KEY(userId));
    if (cached && cached.userId) return cached;
    const row = await getDatabase().row(`SELECT last_seen_at, custom_status FROM users WHERE id = $1`, [userId]);
    return {
      userId,
      status: 'offline',
      customStatus: row ? cast.text(row['custom_status']) : null,
      lastSeenAt: row ? cast.date(row['last_seen_at'])?.toISOString() ?? null : null,
    };
  }

  async setCustomStatus(userId: string, customStatus: string | null): Promise<void> {
    await getDatabase().execute(
      `UPDATE users SET custom_status = $2, updated_at = clock_timestamp() WHERE id = $1`,
      [userId, customStatus],
    );
    const info = await this.presenceStatus(userId);
    this.publish(`user:${userId}`, RT_EVENTS.PRESENCE_CHANGE, { ...info, customStatus });
  }

  private async markRoomMember(room: string, userId: string): Promise<void> {
    const redis = getRedis();
    await redis.addToSet(ROOM_KEY(room), userId);
    await redis.command(['PEXPIRE', ROOM_KEY(room), String(2 * 60 * 1000)]);
  }

  /** Recompute a user's presence from their remaining live connections. */
  private async setPresenceFromConnections(userId: string): Promise<void> {
    const anyLive = [...this.connections.values()].some((c) => c.userId === userId);
    if (anyLive) return;
    await getDatabase().execute(
      `UPDATE users SET last_seen_at = clock_timestamp(), updated_at = clock_timestamp() WHERE id = $1`,
      [userId],
    );
    await this.setPresence(userId, 'offline');
  }

  // --- Publishing -------------------------------------------------------------

  /**
   * Publish to a room: deliver locally via the hub and relay to other instances
   * via Redis. `exceptUserId` suppresses delivery to a specific user.
   */
  publish(room: string, type: string, payload: unknown, exceptUserId?: string): void {
    this.hub.publish(room, type, payload, { exceptMemberId: exceptUserId });
    const env: RtEnvelope = { room, type, payload, exceptUserId, ts: Date.now() };
    void getRedis()
      .publish(RT_CHANNEL, env)
      .catch((err) => this.logger.warn('realtime relay publish failed', { err: (err as Error).message }));
  }

  publishToConversation(conversationId: string, type: string, payload: unknown, exceptUserId?: string): void {
    this.publish(`conv:${conversationId}`, type, payload, exceptUserId);
  }

  publishToUser(userId: string, type: string, payload: unknown): void {
    this.publish(`user:${userId}`, type, payload);
  }

  /** Handle an envelope received from the Redis relay (other instances). */
  private fanOutLocal(env: RtEnvelope): void {
    this.hub.publish(env.room, env.type, env.payload, { exceptMemberId: env.exceptUserId });
  }

  get connectionCount(): number {
    return this.wsServer.connectionCount;
  }

  /** Guarded emit with backpressure protection. */
  safeEmit(socket: StreetSocket, type: string, payload: unknown, maxBuffered = 1_048_576): void {
    const raw = (socket as unknown as { ws?: { bufferedAmount?: number } }).ws;
    if (raw && typeof raw.bufferedAmount === 'number' && raw.bufferedAmount > maxBuffered) {
      this.logger.warn('ws backpressure exceeded; closing connection');
      socket.close(1008, 'Too much buffered data');
      return;
    }
    socket.emit(type, payload);
  }
}

let realtime: RealtimeService | null = null;

export function createRealtimeService(): RealtimeService {
  realtime = new RealtimeService();
  return realtime;
}

export function getRealtimeService(): RealtimeService {
  if (!realtime) return createRealtimeService();
  return realtime;
}

export function resetRealtimeService(): void {
  realtime = null;
}

function extractBearer(authHeader: string | undefined): string | null {
  if (!authHeader) return null;
  if (!authHeader.startsWith('Bearer ')) return null;
  return authHeader.slice(7).trim() || null;
}

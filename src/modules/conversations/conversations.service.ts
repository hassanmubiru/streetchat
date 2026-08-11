import { getConversationRepository, type ConversationListItem } from './conversations.repo.js';
import { getUsersService } from '../users/users.service.js';
import { getFriendsRepository } from '../friends/friends.repo.js';
import { getRealtimeService, RT_EVENTS } from '../../services/realtime.service.js';
import { getNotificationService } from '../../services/notifications.service.js';
import { notFound, forbidden, badRequest, unprocessable, ApiError, ErrorCode } from '../../core/errors.js';
import type { ConversationRecord, MemberRole, ConversationType } from '../../core/domain.js';
import { getDatabase } from '../../infra/db.js';
import { cast } from '../../core/row.js';

export interface MemberView {
  userId: string;
  role: MemberRole;
  displayName: string | null;
  username: string | null;
  avatarUrl: string | null;
  isActive: boolean;
  joinedAt: string;
  lastReadAt: string | null;
}

export interface ConversationView {
  id: string;
  type: ConversationType;
  name: string | null;
  description: string | null;
  topic: string | null;
  avatarUrl: string | null;
  isPublic: boolean;
  isArchived: boolean;
  ownerId: string | null;
  lastMessageAt: string | null;
  createdAt: string;
  role: MemberRole;
  unreadCount: number;
  members: MemberView[];
}

export class ConversationsService {
  private async assertMember(conversationId: string, userId: string): Promise<{ conversation: ConversationRecord; role: MemberRole }> {
    const repo = getConversationRepository();
    const conversation = await repo.findById(conversationId);
    if (!conversation) throw notFound('Conversation not found');
    const role = await repo.memberRole(conversationId, userId);
    if (!role) throw forbidden('You are not a member of this conversation');
    return { conversation, role };
  }

  private async assertCanAdminister(conversationId: string, userId: string): Promise<{ conversation: ConversationRecord; role: MemberRole }> {
    const ctx = await this.assertMember(conversationId, userId);
    if (ctx.role !== 'owner' && ctx.role !== 'admin') {
      throw forbidden('Only owners and admins can perform this action');
    }
    return ctx;
  }

  private toView(conversation: ConversationRecord, role: MemberRole, unreadCount = 0, members: MemberView[] = []): ConversationView {
    return {
      id: conversation.id,
      type: conversation.type,
      name: conversation.name,
      description: conversation.description,
      topic: conversation.topic,
      avatarUrl: conversation.avatarUrl,
      isPublic: conversation.isPublic,
      isArchived: conversation.isArchived,
      ownerId: conversation.ownerId,
      lastMessageAt: conversation.lastMessageAt?.toISOString() ?? null,
      createdAt: conversation.createdAt.toISOString(),
      role,
      unreadCount,
      members,
    };
  }

  async createDirect(userId: string, otherUserId: string): Promise<ConversationView> {
    if (userId === otherUserId) throw new ApiError(400, 'You cannot open a direct conversation with yourself', { code: ErrorCode.SELF_OPERATION });
    const repo = getConversationRepository();
    const other = await getUsersService().getPublicProfile(otherUserId, userId);
    if (!other) throw notFound('User not found');

    const friends = getFriendsRepository();
    if (await friends.anyBlockBetween(userId, otherUserId)) {
      throw new ApiError(403, 'Messaging is not available with this user', { code: ErrorCode.BLOCKED_BY_USER });
    }

    const existing = await repo.findDirectBetween(userId, otherUserId);
    if (existing) {
      const role = await repo.memberRole(existing.id, userId);
      return this.toView(existing, role ?? 'member');
    }

    const conversation = await repo.create({ type: 'direct', createdBy: userId }, [otherUserId]);
    const peer = await getUsersService().getPublicProfile(otherUserId, userId);
    getRealtimeService().publishToUser(otherUserId, RT_EVENTS.CONVERSATION_UPDATE, {
      id: conversation.id,
      type: 'direct',
      name: peer.displayName,
      avatarUrl: peer.avatarUrl,
      createdAt: conversation.createdAt.toISOString(),
    });
    return this.toView(conversation, 'owner');
  }

  async createGroup(
    userId: string,
    input: { name: string; memberIds?: string[]; description?: string; topic?: string },
  ): Promise<ConversationView> {
    const repo = getConversationRepository();
    const memberIds = (input.memberIds ?? []).filter((id) => id !== userId);
    if (memberIds.length > 0) {
      for (const id of memberIds) {
        if (!(await getUsersService().getPublicProfile(id, userId))) throw notFound('One of the invited users was not found');
      }
    }
    const conversation = await repo.create(
      {
        type: 'group',
        name: input.name,
        description: input.description ?? null,
        topic: input.topic ?? null,
        createdBy: userId,
      },
      memberIds,
    );
    await this.notifyMembers(conversation.id, memberIds, userId, RT_EVENTS.CONVERSATION_UPDATE, { id: conversation.id, type: 'group', name: conversation.name });
    return this.toView(conversation, 'owner');
  }

  async createChannel(
    userId: string,
    input: { name: string; isPublic?: boolean; description?: string; topic?: string },
  ): Promise<ConversationView> {
    const repo = getConversationRepository();
    const conversation = await repo.create(
      {
        type: 'channel',
        name: input.name,
        description: input.description ?? null,
        topic: input.topic ?? null,
        isPublic: input.isPublic ?? false,
        createdBy: userId,
      },
      [],
    );
    return this.toView(conversation, 'owner');
  }

  async getConversation(userId: string, conversationId: string): Promise<ConversationView> {
    const { conversation, role } = await this.assertMember(conversationId, userId);
    const memberRows = await getConversationRepository().members(conversationId);
    const members: MemberView[] = memberRows.map((m) => ({
      userId: m.userId,
      role: m.role,
      displayName: m.displayName,
      username: m.username,
      avatarUrl: m.avatarUrl,
      isActive: m.isActive,
      joinedAt: m.joinedAt.toISOString(),
      lastReadAt: m.lastReadAt?.toISOString() ?? null,
    }));
    return this.toView(conversation, role, 0, members);
  }

  async listConversations(
    userId: string,
    opts: { cursor?: string | null; limit: number; archived?: boolean },
  ): Promise<{ items: ConversationListItem[]; nextCursor: string | null }> {
    const decoded = opts.cursor ? decodeCursor(opts.cursor) : null;
    const cursor =
      decoded && typeof decoded[0] === 'string' && typeof decoded[1] === 'string'
        ? { lastMessageAt: decoded[0], conversationId: decoded[1] }
        : null;
    const items = await getConversationRepository().listForUser(userId, {
      cursor,
      limit: opts.limit,
      archived: opts.archived,
    });
    const hasMore = items.length > opts.limit;
    const page = hasMore ? items.slice(0, opts.limit) : items;
    const nextCursor =
      hasMore && page.length > 0
        ? encodeCursor([page[page.length - 1]!.conversation.lastMessageAt?.toISOString() ?? '', page[page.length - 1]!.conversation.id])
        : null;
    return { items: page, nextCursor };
  }

  async updateConversation(
    userId: string,
    conversationId: string,
    input: { name?: string; description?: string | null; topic?: string | null },
  ): Promise<ConversationView> {
    const { conversation, role } = await this.assertCanAdminister(conversationId, userId);
    if (conversation.type === 'direct') throw badRequest('Direct conversations cannot be renamed');
    const updated = await getConversationRepository().update(conversationId, {
      name: input.name,
      description: input.description,
      topic: input.topic,
    });
    const memberIds = await getConversationRepository().memberIds(conversationId);
    getRealtimeService().publish(`conv:${conversationId}`, RT_EVENTS.CONVERSATION_UPDATE, {
      id: conversationId,
      name: updated?.name,
      description: updated?.description,
      topic: updated?.topic,
    });
    void this.notifyMembers(conversationId, memberIds, userId, RT_EVENTS.CONVERSATION_UPDATE, { id: conversationId });
    return this.toView(updated ?? conversation, role);
  }

  async archiveConversation(userId: string, conversationId: string, archived: boolean): Promise<ConversationView> {
    const { conversation, role } = await this.assertCanAdminister(conversationId, userId);
    if (conversation.type === 'direct') throw badRequest('Direct conversations cannot be archived');
    await getConversationRepository().setArchived(conversationId, archived);
    getRealtimeService().publish(`conv:${conversationId}`, RT_EVENTS.CONVERSATION_UPDATE, { id: conversationId, isArchived: archived });
    return this.toView({ ...conversation, isArchived: archived }, role);
  }

  async addMember(userId: string, conversationId: string, input: { userId: string; role?: 'admin' | 'member' }): Promise<ConversationView> {
    const { conversation } = await this.assertCanAdminister(conversationId, userId);
    if (conversation.type === 'direct') throw badRequest('Direct conversations have exactly two members');
    if (!(await getUsersService().getPublicProfile(input.userId, userId))) throw notFound('User not found');
    if (await getFriendsRepository().anyBlockBetween(userId, input.userId)) {
      throw unprocessable('Cannot add this user due to a block relationship', { code: ErrorCode.BLOCKED_BY_USER });
    }
    const repo = getConversationRepository();
    await repo.addMember(conversationId, input.userId, input.role ?? 'member', userId);
    getRealtimeService().publishToUser(input.userId, RT_EVENTS.CONVERSATION_MEMBER_UPDATE, {
      id: conversationId,
      added: true,
    });
    getRealtimeService().publish(`conv:${conversationId}`, RT_EVENTS.CONVERSATION_MEMBER_UPDATE, {
      id: conversationId,
      userId: input.userId,
      added: true,
    });
    return this.getConversation(userId, conversationId);
  }

  async removeMember(userId: string, conversationId: string, memberId: string): Promise<void> {
    const { conversation, role } = await this.assertMember(conversationId, userId);
    if (conversation.type === 'direct') throw badRequest('You cannot leave a direct conversation');

    if (userId === memberId) {
      // Leaving: remove self; transfer ownership if leaving as owner with others present.
      await getConversationRepository().removeMember(conversationId, userId);
      await this.ensureOwnerExists(conversationId);
      getRealtimeService().publish(`conv:${conversationId}`, RT_EVENTS.CONVERSATION_MEMBER_UPDATE, {
        id: conversationId,
        userId,
        left: true,
      });
      return;
    }

    if (role !== 'owner' && role !== 'admin') throw forbidden('Only owners and admins can remove members');
    if (await getConversationRepository().memberRole(conversationId, memberId) === 'owner') {
      throw forbidden('The conversation owner cannot be removed');
    }
    await getConversationRepository().removeMember(conversationId, memberId);
    getRealtimeService().publishToUser(memberId, RT_EVENTS.CONVERSATION_MEMBER_UPDATE, {
      id: conversationId,
      removed: true,
    });
    getRealtimeService().publish(`conv:${conversationId}`, RT_EVENTS.CONVERSATION_MEMBER_UPDATE, {
      id: conversationId,
      userId: memberId,
      removed: true,
    });
  }

  async updateMember(
    userId: string,
    conversationId: string,
    memberId: string,
    input: { role?: MemberRole; notificationPreference?: 'all' | 'mentions' | 'none' },
  ): Promise<ConversationView> {
    const { role } = await this.assertMember(conversationId, userId);
    const repo = getConversationRepository();

    if (input.notificationPreference !== undefined && memberId === userId) {
      await repo.setNotificationPreference(conversationId, userId, input.notificationPreference);
      return this.getConversation(userId, conversationId);
    }

    if (role !== 'owner' && role !== 'admin') throw forbidden('Only owners and admins can change member roles');
    if (input.role) {
      const targetRole = await repo.memberRole(conversationId, memberId);
      if (!targetRole) throw notFound('Member not found');
      if (targetRole === 'owner') throw forbidden('The conversation owner role cannot be changed');
      if (role === 'admin' && input.role === 'owner') throw forbidden('Only the owner can assign ownership');
      await repo.updateMemberRole(conversationId, memberId, input.role);
      getRealtimeService().publish(`conv:${conversationId}`, RT_EVENTS.CONVERSATION_MEMBER_UPDATE, {
        id: conversationId,
        userId: memberId,
        role: input.role,
      });
    }
    return this.getConversation(userId, conversationId);
  }

  private async ensureOwnerExists(conversationId: string): Promise<void> {
    const db = getDatabase();
    const res = await db.row(
      `SELECT user_id FROM conversation_members
        WHERE conversation_id = $1
        ORDER BY CASE WHEN role = 'admin' THEN 0 ELSE 1 END, joined_at ASC
        LIMIT 1`,
      [conversationId],
    );
    const remaining = await db.row(
      `SELECT count(*)::int AS c FROM conversation_members WHERE conversation_id = $1`,
      [conversationId],
    );
    if (cast.intOrZero(remaining?.['c']) === 0) return;
    if (res?.user_id) {
      await db.execute(
        `UPDATE conversation_members SET role = 'owner' WHERE conversation_id = $1 AND user_id = $2`,
        [conversationId, res.user_id],
      );
    }
  }

  private async notifyMembers(
    conversationId: string,
    memberIds: string[],
    actorId: string,
    event: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    for (const id of memberIds) {
      getRealtimeService().publishToUser(id, event, payload);
      if (event === RT_EVENTS.CONVERSATION_UPDATE && payload['type']) {
        void getNotificationService()
          .create({
            userId: id,
            type: 'conversation_invite',
            actorId,
            title: 'New conversation',
            body: String(payload['name'] ?? 'You were added to a conversation'),
            data: { conversationId },
          })
          .catch(() => undefined);
      }
    }
  }
}

export function getConversationsService(): ConversationsService {
  if (!conversations) conversations = new ConversationsService();
  return conversations;
}

let conversations: ConversationsService | null = null;

export function resetConversationsService(): void {
  conversations = null;
}

function encodeCursor(keys: (string | number)[]): string {
  return Buffer.from(JSON.stringify(keys), 'utf8').toString('base64url');
}

function decodeCursor(raw: string): unknown[] | null {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

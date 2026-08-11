import { getMessageRepository, type MessageView } from './messages.repo.js';
import { createDeliveryReceipts, updateReadReceiptsForUser } from './messages.receipts.js';
import { getConversationRepository } from '../conversations/conversations.repo.js';
import { getFriendsRepository } from '../friends/friends.repo.js';
import { getRealtimeService, RT_EVENTS } from '../../services/realtime.service.js';
import { getJobRegistry, JOB_TYPES } from '../../infra/jobs.js';
import { getPushSender } from '../../infra/push.js';
import { getDatabase } from '../../infra/db.js';
import { pgArray } from '../../core/row.js';
import { notFound, forbidden, badRequest, unprocessable, ApiError } from '../../core/errors.js';
import { ErrorCode } from '../../core/errors.js';
import type { MessageType } from '../../core/domain.js';

/**
 * Messaging flows: send, edit, delete, react, thread listing, read-ack.
 */

export class MessagesService {
  private async assertMember(conversationId: string, userId: string): Promise<string> {
    const role = await getConversationRepository().memberRole(conversationId, userId);
    if (!role) throw forbidden('You are not a member of this conversation');
    return role;
  }

  async send(
    userId: string,
    conversationId: string,
    input: {
      body?: string;
      type?: MessageType;
      threadId?: string;
      replyToId?: string;
      attachmentIds?: string[];
    },
  ): Promise<MessageView> {
    await this.assertMember(conversationId, userId);
    const repo = getMessageRepository();
    const conversation = await getConversationRepository().findById(conversationId);
    if (!conversation) throw notFound('Conversation not found');
    if (conversation.isArchived) throw unprocessable('This conversation is archived');

    // Direct conversation: reject if any block relationship exists.
    if (conversation.type === 'direct') {
      const peer = await getConversationRepository().directPeer(conversationId, userId);
      if (peer && (await getFriendsRepository().anyBlockBetween(userId, peer))) {
        throw new ApiError(403, 'You cannot send messages to this user', { code: ErrorCode.BLOCKED_BY_USER });
      }
    }

    // Attachments must exist, be owned by the sender and be ready.
    const attachmentIds = input.attachmentIds ?? [];
    if (attachmentIds.length > 0) {
      const rows = await getDatabase().rows(
        `SELECT id FROM attachments
          WHERE id = ANY($1::uuid[]) AND uploader_id = $2 AND status = 'ready'`,
        [pgArray(attachmentIds), userId],
      );
      if (rows.length !== attachmentIds.length) {
        throw badRequest('One or more attachments are invalid or not ready');
      }
    }

    let threadId: string | null = input.threadId ?? null;
    if (input.replyToId) {
      const replyTarget = await repo.findById(input.replyToId);
      if (!replyTarget || replyTarget.conversationId !== conversationId || replyTarget.deletedAt) {
        throw badRequest('The message you are replying to does not exist');
      }
      const rootId = replyTarget.replyToId ?? replyTarget.id;
      threadId = await repo.ensureThread(conversationId, rootId, userId);
    } else if (threadId) {
      const threadRow = await getDatabase().row(
        `SELECT id FROM threads WHERE id = $1 AND conversation_id = $2`,
        [threadId, conversationId],
      );
      if (!threadRow) throw badRequest('The thread does not exist in this conversation');
    }

    const type: MessageType = input.type ?? 'text';
    const message = await repo.insert({
      conversationId,
      senderId: userId,
      threadId,
      replyToId: input.replyToId ?? null,
      body: input.body ?? null,
      type,
    });

    // Wire attachments to the message.
    if (attachmentIds.length > 0) {
      await getDatabase().execute(
        `UPDATE attachments SET message_id = $2 WHERE id = ANY($1::uuid[]) AND uploader_id = $3`,
        [pgArray(attachmentIds), message.id, userId],
      );
    }

    await createDeliveryReceipts(message.id, conversationId, userId);

    const view = (await repo.view(message.id, userId))!;

    getRealtimeService().publish(`conv:${conversationId}`, RT_EVENTS.MESSAGE_NEW, view, userId);
    if (threadId) {
      getRealtimeService().publish(`conv:${conversationId}`, RT_EVENTS.THREAD_UPDATE, {
        threadId,
        message: view,
      });
    }

    await this.fanOutPush(conversationId, userId, message.id, message.body ?? '');
    return view;
  }

  private async fanOutPush(
    conversationId: string,
    senderId: string,
    messageId: string,
    text: string,
  ): Promise<void> {
    const repo = getMessageRepository();
    const recipients = await repo.recipientsToNotify(conversationId, senderId);
    const conversation = await getConversationRepository().findById(conversationId);
    const name = conversation?.name ?? 'Conversation';
    if (!getPushSender().available) return;
    for (const r of recipients) {
      if (r.preference === 'none' || r.muted) continue;
      void getJobRegistry()
        .enqueue(JOB_TYPES.SEND_PUSH, {
          userId: r.userId,
          title: name,
          body: text.length > 200 ? `${text.slice(0, 200)}…` : text,
          data: { conversationId, messageId, type: 'message' },
        })
        .catch(() => undefined);
    }
  }

  async list(
    userId: string,
    conversationId: string,
    opts: { cursor?: string | null; limit: number; threadId?: string | null },
  ): Promise<{ items: MessageView[]; nextCursor: string | null }> {
    await this.assertMember(conversationId, userId);
    const decoded = opts.cursor ? decodeCursor(opts.cursor) : null;
    const cursor =
      decoded && typeof decoded[0] === 'string' && typeof decoded[1] === 'string'
        ? { createdAt: decoded[0], id: decoded[1] }
        : null;
    const items = await getMessageRepository().listForConversation(conversationId, userId, {
      cursor,
      limit: opts.limit,
      threadId: opts.threadId ?? null,
    });
    const hasMore = items.length > opts.limit;
    const page = hasMore ? items.slice(0, opts.limit) : items;
    const nextCursor =
      hasMore && page.length > 0 ? encodeCursor([page[page.length - 1]!.createdAt, page[page.length - 1]!.id]) : null;
    return { items: page, nextCursor };
  }

  async thread(
    userId: string,
    conversationId: string,
    rootMessageId: string,
    opts: { cursor?: string | null; limit: number },
  ): Promise<{ items: MessageView[]; nextCursor: string | null; threadId: string | null }> {
    await this.assertMember(conversationId, userId);
    const repo = getMessageRepository();
    const root = await repo.findById(rootMessageId);
    if (!root || root.conversationId !== conversationId || root.deletedAt) {
      throw notFound('Thread root message not found');
    }
    const threadId = await repo.threadForRoot(rootMessageId);
    const decoded = opts.cursor ? decodeCursor(opts.cursor) : null;
    const cursor =
      decoded && typeof decoded[0] === 'string' && typeof decoded[1] === 'string'
        ? { createdAt: decoded[0], id: decoded[1] }
        : null;
    const items = await repo.listThread(rootMessageId, userId, { cursor, limit: opts.limit });
    const hasMore = items.length > opts.limit;
    const page = hasMore ? items.slice(0, opts.limit) : items;
    const nextCursor =
      hasMore && page.length > 0 ? encodeCursor([page[page.length - 1]!.createdAt, page[page.length - 1]!.id]) : null;
    return { items: page, nextCursor, threadId };
  }

  async edit(userId: string, conversationId: string, messageId: string, newBody: string): Promise<MessageView> {
    await this.assertMember(conversationId, userId);
    const repo = getMessageRepository();
    const message = await repo.findById(messageId);
    if (!message || message.conversationId !== conversationId) throw notFound('Message not found');
    if (message.senderId !== userId) throw forbidden('You can only edit your own messages');
    if (message.deletedAt) throw notFound('Message has been deleted');
    if (message.type !== 'text') throw unprocessable('Only text messages can be edited');

    await repo.updateBody(messageId, newBody);
    const view = (await repo.view(messageId, userId))!;
    getRealtimeService().publish(`conv:${conversationId}`, RT_EVENTS.MESSAGE_UPDATE, view);
    return view;
  }

  async remove(userId: string, conversationId: string, messageId: string): Promise<void> {
    const role = await this.assertMember(conversationId, userId);
    const repo = getMessageRepository();
    const message = await repo.findById(messageId);
    if (!message || message.conversationId !== conversationId) throw notFound('Message not found');
    const canModerate = role === 'owner' || role === 'admin';
    if (message.senderId !== userId && !canModerate) {
      throw forbidden('You can only delete your own messages');
    }
    if (message.deletedAt) throw notFound('Message has already been deleted');
    await repo.softDelete(messageId);
    getRealtimeService().publish(`conv:${conversationId}`, RT_EVENTS.MESSAGE_DELETE, {
      conversationId,
      messageId,
      deletedBy: userId,
    });
  }

  async react(userId: string, conversationId: string, messageId: string, emoji: string): Promise<MessageView> {
    await this.assertMember(conversationId, userId);
    const repo = getMessageRepository();
    const message = await repo.findById(messageId);
    if (!message || message.conversationId !== conversationId) throw notFound('Message not found');
    if (message.deletedAt) throw notFound('Message has been deleted');
    await repo.addReaction(messageId, userId, emoji);
    const view = (await repo.view(messageId, userId))!;
    getRealtimeService().publish(`conv:${conversationId}`, RT_EVENTS.REACTION_ADD, {
      conversationId,
      messageId,
      userId,
      emoji,
      view,
    });
    return view;
  }

  async unreact(userId: string, conversationId: string, messageId: string, emoji: string): Promise<MessageView> {
    await this.assertMember(conversationId, userId);
    const repo = getMessageRepository();
    const message = await repo.findById(messageId);
    if (!message || message.conversationId !== conversationId) throw notFound('Message not found');
    await repo.removeReaction(messageId, userId, emoji);
    const view = (await repo.view(messageId, userId))!;
    getRealtimeService().publish(`conv:${conversationId}`, RT_EVENTS.REACTION_REMOVE, {
      conversationId,
      messageId,
      userId,
      emoji,
      view,
    });
    return view;
  }

  async markRead(userId: string, conversationId: string, upToMessageId: string): Promise<number> {
    const updated = await updateReadReceiptsForUser(userId, conversationId, upToMessageId);
    return updated;
  }
}

export function getMessagesService(): MessagesService {
  if (!messages) messages = new MessagesService();
  return messages;
}

let messages: MessagesService | null = null;

export function resetMessagesService(): void {
  messages = null;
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

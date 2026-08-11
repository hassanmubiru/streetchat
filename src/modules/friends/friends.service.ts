import { getFriendsRepository } from './friends.repo.js';
import { getUsersService } from '../users/users.service.js';
import { getNotificationService } from '../../services/notifications.service.js';
import { getRealtimeService, RT_EVENTS } from '../../services/realtime.service.js';
import { notFound, forbidden, badRequest, conflict, ApiError, ErrorCode } from '../../core/errors.js';
import type { PublicProfile } from '../users/users.service.js';

/**
 * Friend request lifecycle and blocking.
 */

export class FriendsService {
  async sendRequest(userId: string, otherUserId: string): Promise<{ status: string }> {
    if (userId === otherUserId) {
      throw new ApiError(400, 'You cannot send a friend request to yourself', { code: ErrorCode.SELF_OPERATION });
    }
    const repo = getFriendsRepository();
    const target = await getUsersService().getPublicProfile(otherUserId, userId);
    if (!target) throw notFound('User not found');

    // The target may have blocked the sender.
    const blockedByTarget = await repo.isBlockedBy(userId, otherUserId);
    if (blockedByTarget) throw forbidden('You cannot send a friend request to this user');

    const status = await repo.statusBetween(userId, otherUserId);
    if (status === 'accepted') throw conflict('You are already friends');
    if (status === 'pending_out') throw conflict('A friend request is already pending');
    if (status === 'pending_in') throw conflict('This user already sent you a friend request');

    await repo.sendRequest(userId, otherUserId);
    getRealtimeService().publishToUser(otherUserId, RT_EVENTS.FRIEND_REQUEST, {
      from: userId,
      at: new Date().toISOString(),
    });
    void getNotificationService()
      .create({
        userId: otherUserId,
        type: 'friend_request',
        actorId: userId,
        title: 'New friend request',
        body: 'sent you a friend request',
        data: { userId },
      })
      .catch(() => undefined);
    return { status: 'pending' };
  }

  async respond(userId: string, otherUserId: string, action: 'accept' | 'decline' | 'cancel'): Promise<{ status: string }> {
    const repo = getFriendsRepository();
    if (userId === otherUserId) throw new ApiError(400, 'Cannot perform this action on yourself', { code: ErrorCode.SELF_OPERATION });
    if (action === 'cancel') {
      const ok = await repo.cancelRequest(userId, otherUserId);
      if (!ok) throw notFound('No pending friend request from you to this user');
      return { status: 'cancelled' };
    }

    // accept/decline are performed by the addressee.
    const ok = action === 'accept' ? await repo.acceptRequest(userId, otherUserId) : await repo.declineRequest(userId, otherUserId);
    if (!ok) throw notFound('No pending friend request from this user');

    if (action === 'accept') {
      getRealtimeService().publishToUser(otherUserId, RT_EVENTS.FRIEND_ACCEPTED, {
        by: userId,
        at: new Date().toISOString(),
      });
      void getNotificationService()
        .create({
          userId: otherUserId,
          type: 'friend_accepted',
          actorId: userId,
          title: 'Friend request accepted',
          body: 'accepted your friend request',
          data: { userId },
        })
        .catch(() => undefined);
    }
    return { status: action === 'accept' ? 'accepted' : 'declined' };
  }

  async unfriend(userId: string, otherUserId: string): Promise<void> {
    const repo = getFriendsRepository();
    if ((await repo.statusBetween(userId, otherUserId)) !== 'accepted') {
      throw badRequest('You are not friends with this user');
    }
    await repo.removeEdge(userId, otherUserId);
  }

  async listFriends(userId: string): Promise<PublicProfile[]> {
    return getUsersService().getFriends(userId);
  }

  async listIncoming(userId: string): Promise<PublicProfile[]> {
    const rows = await getFriendsRepository().pendingIncoming(userId);
    const out: PublicProfile[] = [];
    for (const r of rows) {
      out.push(await getUsersService().getPublicProfile(r.requesterId, userId));
    }
    return out;
  }

  async listOutgoing(userId: string): Promise<PublicProfile[]> {
    const rows = await getFriendsRepository().pendingOutgoing(userId);
    const out: PublicProfile[] = [];
    for (const r of rows) {
      out.push(await getUsersService().getPublicProfile(r.addresseeId, userId));
    }
    return out;
  }

  async relationship(userId: string, otherUserId: string): Promise<{
    friendship: string;
    isBlockedByMe: boolean;
    isBlockedByThem: boolean;
  }> {
    const repo = getFriendsRepository();
    const friendship = await repo.statusBetween(userId, otherUserId);
    return {
      friendship,
      isBlockedByMe: await repo.isBlockedBy(otherUserId, userId),
      isBlockedByThem: await repo.isBlockedBy(userId, otherUserId),
    };
  }

  async block(userId: string, otherUserId: string): Promise<void> {
    if (userId === otherUserId) throw new ApiError(400, 'You cannot block yourself', { code: ErrorCode.SELF_OPERATION });
    await getFriendsRepository().block(userId, otherUserId);
  }

  async unblock(userId: string, otherUserId: string): Promise<void> {
    await getFriendsRepository().unblock(userId, otherUserId);
  }

  async listBlocked(userId: string): Promise<PublicProfile[]> {
    const ids = await getFriendsRepository().blockedUsers(userId);
    const out: PublicProfile[] = [];
    for (const id of ids) {
      out.push(await getUsersService().getPublicProfile(id, userId));
    }
    return out;
  }
}

export function getFriendsService(): FriendsService {
  if (!friendsService) friendsService = new FriendsService();
  return friendsService;
}

let friendsService: FriendsService | null = null;

export function resetFriendsService(): void {
  friendsService = null;
}

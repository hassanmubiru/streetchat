import { getDatabase } from '../../infra/db.js';
import { cast } from '../../core/row.js';

/**
 * Friendship & blocking persistence.
 *
 * Friendship edges are stored in one direction (requester → addressee).
 * Blocks are stored as (blocker → blocked) and always win over friendship:
 * blocking a user removes any existing friendship edge.
 */

export type FriendshipStatus = 'none' | 'pending_out' | 'pending_in' | 'accepted';

export interface FriendshipRow {
  id: string;
  requesterId: string;
  addresseeId: string;
  status: 'pending' | 'accepted' | 'declined' | 'cancelled';
  createdAt: Date;
  updatedAt: Date;
}

export class FriendsRepository {
  async sendRequest(requesterId: string, addresseeId: string): Promise<void> {
    await getDatabase().execute(
      `INSERT INTO friendships (requester_id, addressee_id, status)
       VALUES ($1, $2, 'pending')
       ON CONFLICT (requester_id, addressee_id)
       DO UPDATE SET status = 'pending', updated_at = clock_timestamp()`,
      [requesterId, addresseeId],
    );
  }

  /** Find the friendship row between two users in either direction. */
  async findBetween(a: string, b: string): Promise<FriendshipRow | null> {
    const row = await getDatabase().row(
      `SELECT id, requester_id, addressee_id, status, created_at, updated_at
         FROM friendships
        WHERE (requester_id = $1 AND addressee_id = $2)
           OR (requester_id = $2 AND addressee_id = $1)
        LIMIT 1`,
      [a, b],
    );
    if (!row) return null;
    return {
      id: row['id'] ?? '',
      requesterId: row['requester_id'] ?? '',
      addresseeId: row['addressee_id'] ?? '',
      status: cast.text(row['status']) as FriendshipRow['status'],
      createdAt: cast.date(row['created_at']) ?? new Date(),
      updatedAt: cast.date(row['updated_at']) ?? new Date(),
    };
  }

  async acceptRequest(addresseeId: string, requesterId: string): Promise<boolean> {
    const res = await getDatabase().execute(
      `UPDATE friendships SET status = 'accepted', updated_at = clock_timestamp()
        WHERE requester_id = $1 AND addressee_id = $2 AND status = 'pending'`,
      [requesterId, addresseeId],
    );
    return res > 0;
  }

  async declineRequest(addresseeId: string, requesterId: string): Promise<boolean> {
    const res = await getDatabase().execute(
      `UPDATE friendships SET status = 'declined', updated_at = clock_timestamp()
        WHERE requester_id = $1 AND addressee_id = $2 AND status = 'pending'`,
      [requesterId, addresseeId],
    );
    return res > 0;
  }

  async cancelRequest(requesterId: string, addresseeId: string): Promise<boolean> {
    const res = await getDatabase().execute(
      `UPDATE friendships SET status = 'cancelled', updated_at = clock_timestamp()
        WHERE requester_id = $1 AND addressee_id = $2 AND status = 'pending'`,
      [requesterId, addresseeId],
    );
    return res > 0;
  }

  async removeEdge(a: string, b: string): Promise<void> {
    await getDatabase().execute(
      `DELETE FROM friendships
        WHERE (requester_id = $1 AND addressee_id = $2)
           OR (requester_id = $2 AND addressee_id = $1)`,
      [a, b],
    );
  }

  async pendingIncoming(userId: string): Promise<Array<{ id: string; requesterId: string; createdAt: Date }>> {
    const rows = await getDatabase().rows(
      `SELECT id, requester_id, created_at FROM friendships
        WHERE addressee_id = $1 AND status = 'pending'
        ORDER BY created_at DESC`,
      [userId],
    );
    return rows.map((r) => ({
      id: r['id'] ?? '',
      requesterId: r['requester_id'] ?? '',
      createdAt: cast.date(r['created_at']) ?? new Date(),
    }));
  }

  async pendingOutgoing(userId: string): Promise<Array<{ id: string; addresseeId: string; createdAt: Date }>> {
    const rows = await getDatabase().rows(
      `SELECT id, addressee_id, created_at FROM friendships
        WHERE requester_id = $1 AND status = 'pending'
        ORDER BY created_at DESC`,
      [userId],
    );
    return rows.map((r) => ({
      id: r['id'] ?? '',
      addresseeId: r['addressee_id'] ?? '',
      createdAt: cast.date(r['created_at']) ?? new Date(),
    }));
  }

  async statusBetween(a: string, b: string): Promise<FriendshipStatus> {
    const edge = await this.findBetween(a, b);
    if (!edge) return 'none';
    if (edge.status === 'accepted') return 'accepted';
    if (edge.status === 'pending') {
      return edge.requesterId === a ? 'pending_out' : 'pending_in';
    }
    return 'none';
  }

  // --- Blocks -----------------------------------------------------------------

  async isBlockedBy(userId: string, otherId: string): Promise<boolean> {
    const row = await getDatabase().row(
      `SELECT 1 FROM blocks WHERE blocker_id = $1 AND blocked_id = $2`,
      [otherId, userId],
    );
    return row !== null;
  }

  async anyBlockBetween(a: string, b: string): Promise<boolean> {
    const row = await getDatabase().row(
      `SELECT 1 FROM blocks
        WHERE (blocker_id = $1 AND blocked_id = $2)
           OR (blocker_id = $2 AND blocked_id = $1)
        LIMIT 1`,
      [a, b],
    );
    return row !== null;
  }

  async block(blockerId: string, blockedId: string): Promise<void> {
    const db = getDatabase();
    await db.transaction(async (conn) => {
      await conn.query(
        `INSERT INTO blocks (blocker_id, blocked_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
        [blockerId, blockedId],
      );
      // Blocking removes any friendship edge between the two.
      await conn.query(
        `DELETE FROM friendships
          WHERE (requester_id = $1 AND addressee_id = $2)
             OR (requester_id = $2 AND addressee_id = $1)`,
        [blockerId, blockedId],
      );
    });
  }

  async unblock(blockerId: string, blockedId: string): Promise<boolean> {
    const res = await getDatabase().execute(
      `DELETE FROM blocks WHERE blocker_id = $1 AND blocked_id = $2`,
      [blockerId, blockedId],
    );
    return res > 0;
  }

  async blockedUsers(userId: string): Promise<string[]> {
    const rows = await getDatabase().rows(
      `SELECT blocked_id FROM blocks WHERE blocker_id = $1 ORDER BY created_at DESC`,
      [userId],
    );
    return rows.map((r) => r['blocked_id'] ?? '').filter(Boolean);
  }
}

let repo: FriendsRepository | null = null;

export function getFriendsRepository(): FriendsRepository {
  if (!repo) repo = new FriendsRepository();
  return repo;
}

export function resetFriendsRepository(): void {
  repo = null;
}

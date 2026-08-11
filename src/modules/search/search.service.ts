import { getDatabase } from '../../infra/db.js';
import { cast } from '../../core/row.js';
import { getMessageRepository, type MessageView } from '../messages/messages.repo.js';

/**
 * Full-text message search, scoped to conversations the user is a member of.
 */

export class SearchService {
  async searchMessages(
    userId: string,
    query: string,
    opts: { cursor?: string | null; limit: number; conversationId?: string },
  ): Promise<{ items: MessageView[]; nextCursor: string | null; total: number }> {
    const term = query.trim();
    if (!term) return { items: [], nextCursor: null, total: 0 };

    const db = getDatabase();
    const params: unknown[] = [userId];
    let where = `
      m.conversation_id IN (
        SELECT conversation_id FROM conversation_members WHERE user_id = $1
      )`;
    if (opts.conversationId) {
      params.push(opts.conversationId);
      where += ` AND m.conversation_id = $${params.length}`;
    }
    let cursorClause = '';
    if (opts.cursor) {
      const decoded = decodeCursor(opts.cursor);
      if (decoded && typeof decoded[0] === 'string' && typeof decoded[1] === 'string') {
        params.push(decoded[0], decoded[1]);
        cursorClause = ` AND (m.created_at, m.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`;
      }
    }

    const n = params.length + 1;
    const rows = await db.rows(
      `SELECT m.id, m.conversation_id, m.created_at,
              ts_rank(m.search_vector, websearch_to_tsquery('english', $${n})) AS rank
         FROM messages m
        WHERE ${where} AND m.deleted_at IS NULL
          AND m.search_vector @@ websearch_to_tsquery('english', $${n})
          ${cursorClause}
        ORDER BY rank DESC, m.created_at DESC, m.id DESC
        LIMIT $${n + 1}`,
      [...params, term, opts.limit + 1],
    );

    const hasMore = rows.length > opts.limit;
    const page = hasMore ? rows.slice(0, opts.limit) : rows;
    const ids = page.map((r) => r['id'] ?? '').filter(Boolean);
    const views = await getMessageRepository().views(ids, userId);
    const items = ids.map((id) => views.get(id)).filter((v): v is MessageView => Boolean(v));

    const totalRes = await db.row(
      `SELECT count(*)::int AS c
         FROM messages m
        WHERE ${where} AND m.deleted_at IS NULL
          AND m.search_vector @@ websearch_to_tsquery('english', $${params.length + 1})`,
      [...params.slice(0, params.length), term],
    );
    const total = cast.intOrZero(totalRes?.['c']);

    const nextCursor =
      hasMore && page.length > 0 ? encodeCursor([cast.date(page[page.length - 1]?.['created_at'])?.toISOString() ?? '', page[page.length - 1]?.['id'] ?? '']) : null;
    return { items, nextCursor, total };
  }
}

export function getSearchService(): SearchService {
  if (!search) search = new SearchService();
  return search;
}

let search: SearchService | null = null;

export function resetSearchService(): void {
  search = null;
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

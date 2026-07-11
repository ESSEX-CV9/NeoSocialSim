import type { WorldDb } from '../../core/db/database.js';
import { escapeLike, NOT_BLOCKED_AUTHOR, NOT_HIDDEN, type PostRow } from '../posts/posts.repo.js';

export interface SearchUserRow {
  id: number;
  handle: string;
  display_name: string;
  is_bot: number;
  avatar_media_id: number | null;
  verified: string;
}

/** searchPosts 的可选过滤：按作者与发帖时间范围（模拟时间 ms）收窄 */
export interface PostSearchFilter {
  authorId?: number | undefined;
  from?: number | undefined;
  to?: number | undefined;
}

/**
 * FTS5 全文索引（migration v18：posts_fts / users_fts，trigram 分词器）：
 * trigram 按三字符滑窗建索引，中文无需分词即可子串匹配；结构性限制是查询词必须 ≥3 个字符
 * （码点计），更短的查询索引帮不上忙——回落 LIKE 全表扫描（短词本就常见于小世界，可接受）。
 * MATCH 串一律整词包双引号（短语查询 = 子串语义），内部引号翻倍转义，杜绝查询语法注入。
 */
function ftsEligible(query: string): boolean {
  return [...query].length >= 3;
}

function ftsPhrase(query: string): string {
  return `"${query.replace(/"/g, '""')}"`;
}

export const searchRepo = {
  /** 帖子按内容子串匹配，新帖在前，可按作者/时间范围过滤；≥3 字符走 FTS5，短词回落 LIKE */
  searchPosts(
    db: WorldDb,
    query: string,
    viewerId: number | null,
    beforeId: number | null,
    limit: number,
    filter?: PostSearchFilter,
  ): PostRow[] {
    const cursorClause = beforeId !== null ? 'AND p.id < @beforeId' : '';
    const viewerClause = viewerId !== null ? `${NOT_BLOCKED_AUTHOR} ${NOT_HIDDEN}` : '';
    const filterClause =
      (filter?.authorId != null ? 'AND p.author_id = @authorId ' : '') +
      (filter?.from != null ? 'AND p.created_at >= @from ' : '') +
      (filter?.to != null ? 'AND p.created_at <= @to' : '');
    const params = {
      limit,
      ...(viewerId !== null ? { viewerId } : {}),
      ...(beforeId !== null ? { beforeId } : {}),
      ...(filter?.authorId != null ? { authorId: filter.authorId } : {}),
      ...(filter?.from != null ? { from: filter.from } : {}),
      ...(filter?.to != null ? { to: filter.to } : {}),
    };
    const selectCols = `p.*,
                u.handle          AS author_handle,
                u.display_name    AS author_display_name,
                u.is_bot          AS author_is_bot,
                u.avatar_media_id AS author_avatar_media_id,
                u.verified        AS author_verified`;
    if (ftsEligible(query)) {
      return db
        .prepare(
          `SELECT ${selectCols}
           FROM posts_fts
           JOIN posts p ON p.id = posts_fts.rowid
           JOIN users u ON u.id = p.author_id
           WHERE posts_fts MATCH @match
             AND p.deleted = 0 ${viewerClause} ${cursorClause} ${filterClause}
           ORDER BY p.id DESC
           LIMIT @limit`,
        )
        .all({ match: ftsPhrase(query), ...params }) as PostRow[];
    }
    return db
      .prepare(
        `SELECT ${selectCols}
         FROM posts p
         JOIN users u ON u.id = p.author_id
         WHERE p.deleted = 0
           AND p.content LIKE @pattern ESCAPE '\\' ${viewerClause} ${cursorClause} ${filterClause}
         ORDER BY p.id DESC
         LIMIT @limit`,
      )
      .all({ pattern: `%${escapeLike(query)}%`, ...params }) as PostRow[];
  },

  /** 近期含 # 的帖子正文（LIKE 预筛，话题解析在 service 的 JS 端进行） */
  recentHashtagContents(db: WorldDb, sinceTs: number): { content: string }[] {
    return db
      .prepare(
        `SELECT content FROM posts
         WHERE deleted = 0 AND created_at >= ? AND content LIKE '%#%'`,
      )
      .all(sinceTs) as { content: string }[];
  },

  /** 用户按 handle / 昵称子串匹配；≥3 字符走 FTS5（两列任一命中），短词回落 LIKE */
  searchUsers(db: WorldDb, query: string, beforeId: number | null, limit: number): SearchUserRow[] {
    if (ftsEligible(query)) {
      const cursorClause = beforeId !== null ? 'AND u.id < @beforeId' : '';
      return db
        .prepare(
          `SELECT u.id, u.handle, u.display_name, u.is_bot, u.avatar_media_id, u.verified
           FROM users_fts
           JOIN users u ON u.id = users_fts.rowid
           WHERE users_fts MATCH @match ${cursorClause}
           ORDER BY u.id DESC
           LIMIT @limit`,
        )
        .all({
          match: ftsPhrase(query),
          limit,
          ...(beforeId !== null ? { beforeId } : {}),
        }) as SearchUserRow[];
    }
    const cursorClause = beforeId !== null ? 'AND id < @beforeId' : '';
    return db
      .prepare(
        `SELECT id, handle, display_name, is_bot, avatar_media_id, verified
         FROM users
         WHERE (handle LIKE @pattern ESCAPE '\\' OR display_name LIKE @pattern ESCAPE '\\')
           ${cursorClause}
         ORDER BY id DESC
         LIMIT @limit`,
      )
      .all({
        pattern: `%${escapeLike(query)}%`,
        limit,
        ...(beforeId !== null ? { beforeId } : {}),
      }) as SearchUserRow[];
  },
};

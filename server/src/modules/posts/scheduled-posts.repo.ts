import type { WorldDb } from '../../core/db/database.js';

/** scheduled_posts 原始行 */
export interface ScheduledPostRow {
  id: number;
  author_id: number;
  content: string;
  reply_to_id: number | null;
  quote_of_id: number | null;
  media_ids: string; // JSON 数组
  scheduled_at: number;
  status: 'pending' | 'published' | 'failed';
  published_post_id: number | null;
  created_at: number;
}

export const scheduledPostsRepo = {
  insert(
    db: WorldDb,
    input: {
      authorId: number;
      content: string;
      replyToId: number | null;
      quoteOfId: number | null;
      mediaIds: number[];
      scheduledAt: number;
      createdAt: number;
    },
  ): number {
    const r = db
      .prepare(
        `INSERT INTO scheduled_posts (author_id, content, reply_to_id, quote_of_id, media_ids, scheduled_at, status, created_at)
         VALUES (@authorId, @content, @replyToId, @quoteOfId, @mediaIds, @scheduledAt, 'pending', @createdAt)`,
      )
      .run({
        authorId: input.authorId,
        content: input.content,
        replyToId: input.replyToId,
        quoteOfId: input.quoteOfId,
        mediaIds: JSON.stringify(input.mediaIds),
        scheduledAt: input.scheduledAt,
        createdAt: input.createdAt,
      });
    return Number(r.lastInsertRowid);
  },

  findById(db: WorldDb, id: number): ScheduledPostRow | undefined {
    return db.prepare('SELECT * FROM scheduled_posts WHERE id = ?').get(id) as ScheduledPostRow | undefined;
  },

  /** 某作者的定时帖，最近排定的在前；status 缺省列全部。 */
  listByAuthor(db: WorldDb, authorId: number, status?: ScheduledPostRow['status']): ScheduledPostRow[] {
    const rows = status
      ? db.prepare('SELECT * FROM scheduled_posts WHERE author_id = ? AND status = ? ORDER BY scheduled_at ASC').all(authorId, status)
      : db.prepare('SELECT * FROM scheduled_posts WHERE author_id = ? ORDER BY scheduled_at ASC').all(authorId);
    return rows as ScheduledPostRow[];
  },

  /** 到点待发（pending 且 scheduled_at ≤ nowSim），早的在前。 */
  listDue(db: WorldDb, nowSim: number): ScheduledPostRow[] {
    return db
      .prepare(`SELECT * FROM scheduled_posts WHERE status = 'pending' AND scheduled_at <= ? ORDER BY scheduled_at ASC`)
      .all(nowSim) as ScheduledPostRow[];
  },

  /** 改一条待发帖（只给的字段改；只作用于 pending 行）。 */
  update(db: WorldDb, id: number, patch: { content?: string; scheduledAt?: number; mediaIds?: number[] }): void {
    const sets: string[] = [];
    const params: Record<string, unknown> = { id };
    if (patch.content !== undefined) { sets.push('content = @content'); params.content = patch.content; }
    if (patch.scheduledAt !== undefined) { sets.push('scheduled_at = @scheduledAt'); params.scheduledAt = patch.scheduledAt; }
    if (patch.mediaIds !== undefined) { sets.push('media_ids = @mediaIds'); params.mediaIds = JSON.stringify(patch.mediaIds); }
    if (!sets.length) return;
    db.prepare(`UPDATE scheduled_posts SET ${sets.join(', ')} WHERE id = @id AND status = 'pending'`).run(params);
  },

  delete(db: WorldDb, id: number): void {
    db.prepare('DELETE FROM scheduled_posts WHERE id = ?').run(id);
  },

  markPublished(db: WorldDb, id: number, postId: number): void {
    db.prepare(`UPDATE scheduled_posts SET status = 'published', published_post_id = ? WHERE id = ?`).run(postId, id);
  },

  markFailed(db: WorldDb, id: number): void {
    db.prepare(`UPDATE scheduled_posts SET status = 'failed' WHERE id = ?`).run(id);
  },
};

/** 解析 media_ids JSON 列为 number[]（坏数据兜成空）。 */
export function parseMediaIds(raw: string): number[] {
  try {
    const arr = JSON.parse(raw) as unknown;
    return Array.isArray(arr) ? arr.filter((x): x is number => typeof x === 'number') : [];
  } catch {
    return [];
  }
}

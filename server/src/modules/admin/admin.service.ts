import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { WorldManager } from '../../core/world/world-manager.js';
import type { WorldDb } from '../../core/db/database.js';
import { ValidationError, NotFoundError, ConflictError } from '../../core/errors/app-error.js';
import { config } from '../../config.js';
import { hashPassword } from '../auth/password.js';
import { postsRepo } from '../posts/posts.repo.js';
import { followsRepo } from '../follows/follows.repo.js';
import { usersRepo } from '../users/users.repo.js';
import { normalizeLlmConfig, normalizeLlmPolicy, normalizeOpenAIBaseUrl, looksLikeBotHandle, type SimulatorHeartbeat, type SimulatorStatus, type LlmConfigFile, type LlmProviderEntry, type LlmWorldPolicy, type LlmPriceTable } from '@socialsim/shared';
import { UsageReader } from './usage-reader.js';

// --- Topic types & repo ---

export type TopicStage = 'emerging' | 'fermenting' | 'peak' | 'declining' | 'retired';

export interface Topic {
  id: number;
  title: string;
  description: string;
  stage: TopicStage;
  heat: number;
  tags: string[];
  createdAt: number;
  peakAt: number | null;
  retiredAt: number | null;
}

interface TopicRow {
  id: number;
  title: string;
  description: string;
  stage: string;
  heat: number;
  tags: string;
  created_at: number;
  peak_at: number | null;
  retired_at: number | null;
}

function rowToTopic(row: TopicRow): Topic {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    stage: row.stage as TopicStage,
    heat: row.heat,
    tags: JSON.parse(row.tags) as string[],
    createdAt: row.created_at,
    peakAt: row.peak_at,
    retiredAt: row.retired_at,
  };
}

const topicsRepo = {
  insert(db: WorldDb, input: { title: string; description: string; stage: TopicStage; heat: number; tags: string[]; createdAt: number }): number {
    const r = db.prepare('INSERT INTO topics (title, description, stage, heat, tags, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
      input.title, input.description, input.stage, input.heat, JSON.stringify(input.tags), input.createdAt,
    );
    return Number(r.lastInsertRowid);
  },
  findById(db: WorldDb, id: number): TopicRow | undefined {
    return db.prepare('SELECT * FROM topics WHERE id = ?').get(id) as TopicRow | undefined;
  },
  listActive(db: WorldDb): TopicRow[] {
    return db.prepare("SELECT * FROM topics WHERE stage != 'retired' ORDER BY heat DESC").all() as TopicRow[];
  },
  listAll(db: WorldDb): TopicRow[] {
    return db.prepare('SELECT * FROM topics ORDER BY created_at DESC').all() as TopicRow[];
  },
  update(db: WorldDb, id: number, fields: Partial<{ title: string; description: string; stage: TopicStage; heat: number; tags: string[]; peakAt: number; retiredAt: number }>): void {
    const sets: string[] = [];
    const params: unknown[] = [];
    if (fields.title !== undefined) { sets.push('title = ?'); params.push(fields.title); }
    if (fields.description !== undefined) { sets.push('description = ?'); params.push(fields.description); }
    if (fields.stage !== undefined) { sets.push('stage = ?'); params.push(fields.stage); }
    if (fields.heat !== undefined) { sets.push('heat = ?'); params.push(fields.heat); }
    if (fields.tags !== undefined) { sets.push('tags = ?'); params.push(JSON.stringify(fields.tags)); }
    if (fields.peakAt !== undefined) { sets.push('peak_at = ?'); params.push(fields.peakAt); }
    if (fields.retiredAt !== undefined) { sets.push('retired_at = ?'); params.push(fields.retiredAt); }
    if (sets.length === 0) return;
    params.push(id);
    db.prepare(`UPDATE topics SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  },
  remove(db: WorldDb, id: number): boolean {
    return db.prepare('DELETE FROM topics WHERE id = ?').run(id).changes > 0;
  },
};

// LLM 配置文件类型上移 @socialsim/shared（types/llm-config.ts），server/editor/simulator 三方共用。
type LlmConfigFilePublic = LlmConfigFile;

export class AdminService {
  constructor(private readonly worldManager: WorldManager) {}

  async createPost(input: {
    authorId: number;
    content: string;
    createdAt?: number;
    replyToId?: number;
    quoteOfId?: number;
    /** 折叠回复：不加父帖 reply_count（那截数字已由注水计入）、不进常规回复列表。须与 replyToId 同用。 */
    folded?: boolean;
  }): Promise<{ id: number }> {
    const { db, clock } = this.worldManager.current();

    const content = (input.content ?? '').trim();
    if (!content) throw new ValidationError('content is required');
    if (input.folded && !input.replyToId) throw new ValidationError('folded 只能用于回复（须带 replyToId）');

    const authorExists = db
      .prepare('SELECT 1 FROM users WHERE id = ?')
      .get(input.authorId);
    if (!authorExists) throw new NotFoundError(`User ${input.authorId} not found`);

    const createdAt = input.createdAt ?? clock.now();

    if (input.replyToId) {
      const parent = postsRepo.findById(db, input.replyToId);
      if (!parent) throw new NotFoundError(`Parent post ${input.replyToId} not found`);
    }

    if (input.quoteOfId) {
      const quoted = postsRepo.findById(db, input.quoteOfId);
      if (!quoted) throw new NotFoundError(`Quoted post ${input.quoteOfId} not found`);
    }

    const postId = db.transaction(() => {
      const id = postsRepo.insert(db, {
        authorId: input.authorId,
        content,
        replyToId: input.replyToId ?? null,
        quoteOfId: input.quoteOfId ?? null,
        createdAt,
        ...(input.folded ? { folded: true } : {}),
      });

      // 折叠回复不加父帖回复数：那截数字已由回复数注水计入，再加会双记。
      if (input.replyToId && !input.folded) {
        db.prepare('UPDATE posts SET reply_count = reply_count + 1 WHERE id = ?')
          .run(input.replyToId);
      }
      if (input.quoteOfId) {
        db.prepare('UPDATE posts SET quote_count = quote_count + 1 WHERE id = ?')
          .run(input.quoteOfId);
      }

      return id;
    })();

    return { id: postId };
  }

  bulkFollow(pairs: Array<{ followerId: number; followeeId: number }>): { created: number } {
    const { db, clock } = this.worldManager.current();
    const now = clock.now();
    let created = 0;

    db.transaction(() => {
      for (const { followerId, followeeId } of pairs) {
        if (followerId === followeeId) continue;
        const ok = followsRepo.insert(db, followerId, followeeId, now);
        if (ok) created++;
      }
    })();

    return { created };
  }

  updateCounts(postId: number, deltas: {
    likeCount?: number;
    repostCount?: number;
    replyCount?: number;
    viewCount?: number;
  }): void {
    const { db } = this.worldManager.current();

    const post = postsRepo.findById(db, postId);
    if (!post) throw new NotFoundError(`Post ${postId} not found`);

    const sets: string[] = [];
    const params: number[] = [];

    if (deltas.likeCount) { sets.push('like_count = like_count + ?'); params.push(deltas.likeCount); }
    if (deltas.repostCount) { sets.push('repost_count = repost_count + ?'); params.push(deltas.repostCount); }
    if (deltas.replyCount) {
      // 回复数注水拆账：显示数与注水台账同增，真实回复数 = reply_count − injected_reply_count。
      sets.push('reply_count = reply_count + ?');
      params.push(deltas.replyCount);
      sets.push('injected_reply_count = injected_reply_count + ?');
      params.push(deltas.replyCount);
    }
    if (deltas.viewCount) { sets.push('view_count = view_count + ?'); params.push(deltas.viewCount); }

    if (sets.length === 0) return;

    db.prepare(`UPDATE posts SET ${sets.join(', ')} WHERE id = ?`).run(...params, postId);
  }

  /**
   * 合成粉丝：绝对写入某账号的注入粉丝数（非增量）。模拟器把内部盘子直接推来，幂等——
   * 只随时间涨、单值覆盖即可，无需服务端记增量。主页显示粉丝数 = 真实关注 + 此值。
   */
  setInjectedFollowerCount(userId: number, injected: number): void {
    const { db } = this.worldManager.current();
    const user = usersRepo.findById(db, userId);
    if (!user) throw new NotFoundError(`User ${userId} not found`);
    db.prepare('UPDATE users SET injected_follower_count = ? WHERE id = ?').run(Math.max(0, Math.round(injected)), userId);
  }

  /** 改某账号密码（运维/编辑器真人账号台用）：绝对写入新密码哈希。≥6 位。 */
  setUserPassword(userId: number, password: string): void {
    if (typeof password !== 'string' || password.length < 6) throw new ValidationError('密码至少 6 位');
    const { db } = this.worldManager.current();
    const user = usersRepo.findById(db, userId);
    if (!user) throw new NotFoundError(`User ${userId} not found`);
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(password), userId);
  }

  async bulkImport(input: {
    posts?: Array<{ authorId: number; content: string; createdAt?: number; replyToId?: number }>;
    follows?: Array<{ followerId: number; followeeId: number }>;
    counts?: Array<{ postId: number; likeCount?: number; repostCount?: number; viewCount?: number }>;
  }): Promise<{ postsCreated: number; followsCreated: number; countsUpdated: number }> {
    let postsCreated = 0;
    let followsCreated = 0;
    let countsUpdated = 0;

    if (input.posts?.length) {
      for (const post of input.posts) {
        await this.createPost(post);
        postsCreated++;
      }
    }

    if (input.follows?.length) {
      const result = this.bulkFollow(input.follows);
      followsCreated = result.created;
    }

    if (input.counts?.length) {
      for (const c of input.counts) {
        this.updateCounts(c.postId, c);
        countsUpdated++;
      }
    }

    return { postsCreated, followsCreated, countsUpdated };
  }

  // --- Topics ---

  listTopics(activeOnly = false): Topic[] {
    const { db } = this.worldManager.current();
    const rows = activeOnly ? topicsRepo.listActive(db) : topicsRepo.listAll(db);
    return rows.map(rowToTopic);
  }

  createTopic(input: { title: string; description?: string; heat?: number; tags?: string[] }): Topic {
    const { db, clock } = this.worldManager.current();
    if (!input.title?.trim()) throw new ValidationError('title is required');
    const id = topicsRepo.insert(db, {
      title: input.title.trim(),
      description: input.description ?? '',
      stage: 'emerging',
      heat: input.heat ?? 0.5,
      tags: input.tags ?? [],
      createdAt: clock.now(),
    });
    return rowToTopic(topicsRepo.findById(db, id)!);
  }

  updateTopic(id: number, fields: { title?: string; description?: string; stage?: TopicStage; heat?: number; tags?: string[] }): Topic {
    const { db, clock } = this.worldManager.current();
    const row = topicsRepo.findById(db, id);
    if (!row) throw new NotFoundError(`Topic ${id} not found`);

    const update: Parameters<typeof topicsRepo.update>[2] = {};
    if (fields.title !== undefined) update.title = fields.title;
    if (fields.description !== undefined) update.description = fields.description;
    if (fields.heat !== undefined) update.heat = fields.heat;
    if (fields.tags !== undefined) update.tags = fields.tags;
    if (fields.stage !== undefined) {
      update.stage = fields.stage;
      if (fields.stage === 'peak' && !row.peak_at) update.peakAt = clock.now();
      if (fields.stage === 'retired' && !row.retired_at) update.retiredAt = clock.now();
    }
    topicsRepo.update(db, id, update);
    return rowToTopic(topicsRepo.findById(db, id)!);
  }

  deleteTopic(id: number): void {
    const { db } = this.worldManager.current();
    if (!topicsRepo.remove(db, id)) throw new NotFoundError(`Topic ${id} not found`);
  }

  listUsers(): Array<{ id: number; handle: string; displayName: string; isBot: number }> {
    const { db } = this.worldManager.current();
    return db.prepare('SELECT id, handle, display_name AS displayName, is_bot AS isBot FROM users ORDER BY id').all() as any[];
  }

  /** 世界数据统计（编辑器观察面板用）：账号/帖量/互动/话题/活跃度聚合，全从 world.db 现算。 */
  getStats(): {
    now: number;
    users: { total: number; bots: number; real: number };
    posts: { total: number; topLevel: number; replies: number; quotes: number; folded: number; last24h: number };
    interactions: { likes: number; reposts: number; follows: number };
    topics: { total: number; active: number };
    span: { earliest: number | null; latest: number | null };
    activeAuthorsLast24h: number;
    topAuthors: Array<{ handle: string; displayName: string; posts: number }>;
    topTopics: Array<{ title: string; heat: number; stage: string }>;
  } {
    const { db, clock } = this.worldManager.current();
    const now = clock.now();
    const dayAgo = now - 24 * 3600 * 1000;
    const c = (sql: string, ...args: unknown[]): number => (db.prepare(sql).get(...args) as { c: number }).c;
    const users = {
      total: c('SELECT COUNT(*) AS c FROM users'),
      bots: c('SELECT COUNT(*) AS c FROM users WHERE is_bot = 1'),
      real: c('SELECT COUNT(*) AS c FROM users WHERE is_bot = 0'),
    };
    const posts = {
      total: c('SELECT COUNT(*) AS c FROM posts WHERE deleted = 0'),
      topLevel: c('SELECT COUNT(*) AS c FROM posts WHERE deleted = 0 AND reply_to_id IS NULL AND quote_of_id IS NULL'),
      replies: c('SELECT COUNT(*) AS c FROM posts WHERE deleted = 0 AND reply_to_id IS NOT NULL'),
      quotes: c('SELECT COUNT(*) AS c FROM posts WHERE deleted = 0 AND quote_of_id IS NOT NULL'),
      folded: c('SELECT COUNT(*) AS c FROM posts WHERE deleted = 0 AND folded = 1'),
      last24h: c('SELECT COUNT(*) AS c FROM posts WHERE deleted = 0 AND created_at >= ?', dayAgo),
    };
    const interactions = {
      likes: c('SELECT COUNT(*) AS c FROM likes'),
      reposts: c('SELECT COUNT(*) AS c FROM reposts'),
      follows: c('SELECT COUNT(*) AS c FROM follows'),
    };
    const topics = {
      total: c('SELECT COUNT(*) AS c FROM topics'),
      active: c("SELECT COUNT(*) AS c FROM topics WHERE stage != 'retired'"),
    };
    const span = db.prepare('SELECT MIN(created_at) AS earliest, MAX(created_at) AS latest FROM posts WHERE deleted = 0').get() as { earliest: number | null; latest: number | null };
    const activeAuthorsLast24h = c('SELECT COUNT(DISTINCT author_id) AS c FROM posts WHERE deleted = 0 AND created_at >= ?', dayAgo);
    const topAuthors = db.prepare(
      'SELECT u.handle AS handle, u.display_name AS displayName, COUNT(*) AS posts FROM posts p JOIN users u ON u.id = p.author_id WHERE p.deleted = 0 GROUP BY p.author_id ORDER BY posts DESC LIMIT 10',
    ).all() as Array<{ handle: string; displayName: string; posts: number }>;
    const topTopics = db.prepare('SELECT title, heat, stage FROM topics ORDER BY heat DESC LIMIT 10').all() as Array<{ title: string; heat: number; stage: string }>;
    return { now, users, posts, interactions, topics, span, activeAuthorsLast24h, topAuthors, topTopics };
  }

  /** 世界级媒体列表（编辑器媒体库面板用）：全世界媒体带所有者，新→旧，beforeId 游标分页。
   *  文件流仍走既有 GET /api/media/:id/file?w=<worldId>（编辑器有同名代理），此处只给元数据。 */
  listMedia(opts: { limit?: number; beforeId?: number; type?: 'image' | 'video'; ownerId?: number }): {
    items: Array<{
      id: number; type: string; storage: string | null; width: number | null; height: number | null;
      alt: string | null; source: string; sizeBytes: number; createdAt: number;
      owner: { id: number; handle: string; displayName: string };
    }>;
    nextCursor: number | null;
    total: number;
  } {
    const { db } = this.worldManager.current();
    const limit = Math.min(Math.max(opts.limit ?? 60, 1), 200);
    const conds: string[] = [];
    const args: unknown[] = [];
    if (opts.beforeId !== undefined) { conds.push('m.id < ?'); args.push(opts.beforeId); }
    if (opts.type) { conds.push('m.type = ?'); args.push(opts.type); }
    if (opts.ownerId !== undefined) { conds.push('m.owner_id = ?'); args.push(opts.ownerId); }
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const rows = db.prepare(
      `SELECT m.id, m.type, m.storage, m.width, m.height, m.alt, m.source, m.size_bytes AS sizeBytes, m.created_at AS createdAt,
              u.id AS ownerId, u.handle AS ownerHandle, u.display_name AS ownerName
       FROM media m JOIN users u ON u.id = m.owner_id ${where} ORDER BY m.id DESC LIMIT ?`,
    ).all(...args, limit + 1) as Array<Record<string, unknown>>;
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const items = page.map((r) => ({
      id: r.id as number, type: r.type as string, storage: (r.storage as string | null) ?? null,
      width: (r.width as number | null) ?? null, height: (r.height as number | null) ?? null,
      alt: (r.alt as string | null) ?? null, source: r.source as string, sizeBytes: r.sizeBytes as number,
      createdAt: r.createdAt as number,
      owner: { id: r.ownerId as number, handle: r.ownerHandle as string, displayName: r.ownerName as string },
    }));
    const total = (db.prepare('SELECT COUNT(*) AS c FROM media').get() as { c: number }).c;
    return { items, nextCursor: hasMore ? (items[items.length - 1]?.id ?? null) : null, total };
  }

  /** 社交图谱（编辑器图谱面板用）：全部账号为节点 + 关注关系为边，world.db 现查。 */
  getGraph(): {
    nodes: Array<{ id: number; handle: string; displayName: string; isBot: boolean; followers: number; following: number; posts: number; avatarMediaId: number | null }>;
    edges: Array<{ from: number; to: number }>;
    interactions: Array<{ a: number; b: number; w: number }>;
  } {
    const { db } = this.worldManager.current();
    const nodes = (db.prepare(
      `SELECT u.id, u.handle, u.display_name AS displayName, u.is_bot AS isBot, u.avatar_media_id AS avatarMediaId,
              (SELECT COUNT(*) FROM follows f WHERE f.followee_id = u.id) AS followers,
              (SELECT COUNT(*) FROM follows f WHERE f.follower_id = u.id) AS following,
              (SELECT COUNT(*) FROM posts p WHERE p.author_id = u.id AND p.deleted = 0) AS posts
       FROM users u ORDER BY u.id`,
    ).all() as Array<Record<string, unknown>>).map((r) => ({
      id: r.id as number, handle: r.handle as string, displayName: r.displayName as string,
      isBot: (r.isBot as number) === 1, followers: r.followers as number, following: r.following as number,
      posts: r.posts as number, avatarMediaId: (r.avatarMediaId as number | null) ?? null,
    }));
    const edges = (db.prepare('SELECT follower_id AS f, followee_id AS t FROM follows').all() as Array<{ f: number; t: number }>)
      .map((e) => ({ from: e.f, to: e.t }));

    // 互动密度：账号两两之间的真实往来强度（无向，A↔B 两向相加）。四张真实表统计——
    // 注水只改帖子上的计数列、不造这些行，故这里是纯真实互动，不含合成数字。
    // 加权：对话（回复/引用）比顺手（点赞/转发）更能体现关系亲密度。
    const W_REPLY = 3, W_QUOTE = 3, W_REPOST = 2, W_LIKE = 1;
    const pairW = new Map<string, number>(); // key = `${min}-${max}` → 权重
    const add = (f: number, t: number, w: number): void => {
      if (f === t) return;
      const key = f < t ? `${f}-${t}` : `${t}-${f}`;
      pairW.set(key, (pairW.get(key) ?? 0) + w);
    };
    const accum = (rows: Array<{ f: number; t: number; c: number }>, unit: number): void => {
      for (const r of rows) add(r.f, r.t, r.c * unit);
    };
    accum(db.prepare(
      `SELECT r.author_id AS f, p.author_id AS t, COUNT(*) AS c
       FROM posts r JOIN posts p ON r.reply_to_id = p.id
       WHERE r.deleted = 0 AND p.deleted = 0 AND r.author_id <> p.author_id
       GROUP BY r.author_id, p.author_id`,
    ).all() as Array<{ f: number; t: number; c: number }>, W_REPLY);
    accum(db.prepare(
      `SELECT r.author_id AS f, p.author_id AS t, COUNT(*) AS c
       FROM posts r JOIN posts p ON r.quote_of_id = p.id
       WHERE r.deleted = 0 AND p.deleted = 0 AND r.author_id <> p.author_id
       GROUP BY r.author_id, p.author_id`,
    ).all() as Array<{ f: number; t: number; c: number }>, W_QUOTE);
    accum(db.prepare(
      `SELECT rp.user_id AS f, p.author_id AS t, COUNT(*) AS c
       FROM reposts rp JOIN posts p ON rp.post_id = p.id
       WHERE p.deleted = 0 AND rp.user_id <> p.author_id
       GROUP BY rp.user_id, p.author_id`,
    ).all() as Array<{ f: number; t: number; c: number }>, W_REPOST);
    accum(db.prepare(
      `SELECT l.user_id AS f, p.author_id AS t, COUNT(*) AS c
       FROM likes l JOIN posts p ON l.post_id = p.id
       WHERE p.deleted = 0 AND l.user_id <> p.author_id
       GROUP BY l.user_id, p.author_id`,
    ).all() as Array<{ f: number; t: number; c: number }>, W_LIKE);

    const interactions = [...pairW.entries()].map(([key, w]) => {
      const [a, b] = key.split('-').map(Number);
      return { a: a!, b: b!, w };
    });
    return { nodes, edges, interactions };
  }

  /** 代理建号：默认 is_bot=1 的虚拟账号（拒绝暴露虚拟身份的命名约定）；
   *  isBot=false 建真人号（is_bot=0，跳过拟真命名限制——真人爱叫啥叫啥）。
   *  未提供 password 时随机生成并在响应中返回（roster 需凭证登录驱动 / 真人可凭其登录）。 */
  createBotUser(input: { handle: string; displayName: string; password?: string; isBot?: boolean }): {
    id: number;
    handle: string;
    displayName: string;
    password: string;
  } {
    const { db, clock } = this.worldManager.current();
    const handle = (input.handle ?? '').trim();
    const displayName = (input.displayName ?? '').trim();
    const isBot = input.isBot !== false; // 缺省 true=虚拟号

    if (!/^[a-zA-Z0-9_]{2,20}$/.test(handle)) {
      throw new ValidationError('handle 只能由字母、数字、下划线组成（2-20 字符）');
    }
    if (isBot && looksLikeBotHandle(handle)) {
      throw new ValidationError(`handle "${handle}" 含暴露虚拟身份的命名约定，须用拟真名称`);
    }
    if (!displayName) throw new ValidationError('displayName 不能为空');

    const password = input.password ?? randomBytes(9).toString('base64url');
    if (password.length < 6) throw new ValidationError('密码至少 6 位');

    if (db.prepare('SELECT 1 FROM users WHERE handle = ?').get(handle)) {
      throw new ConflictError(`@${handle} 已存在`);
    }

    const r = db
      .prepare('INSERT INTO users (handle, display_name, password_hash, is_bot, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(handle, displayName, hashPassword(password), isBot ? 1 : 0, clock.now());

    return { id: Number(r.lastInsertRowid), handle, displayName, password };
  }

  /** 为指定账号签发登录票据所需的声明（凭 admin key）。模拟器拿声明换 JWT 后，
   *  走与真人完全相同的用户端点驱动账号，任何地方不存明文密码。 */
  loginClaims(userId: number): { sub: number; worldId: string; handle: string; displayName: string } {
    const ctx = this.worldManager.current();
    const user = ctx.db
      .prepare('SELECT id, handle, display_name AS displayName FROM users WHERE id = ?')
      .get(userId) as { id: number; handle: string; displayName: string } | undefined;
    if (!user) throw new NotFoundError(`User ${userId} not found`);
    return { sub: user.id, worldId: ctx.worldId, handle: user.handle, displayName: user.displayName };
  }

  // --- LLM Config ---

  private llmConfigPath(): string {
    return path.join(config.dataDir, 'llm-config.json');
  }

  private readRawConfig(): LlmConfigFile {
    const filePath = this.llmConfigPath();
    if (!fs.existsSync(filePath)) return { providers: [], highModel: '', lowModel: '' };
    const raw = fs.readFileSync(filePath, 'utf-8').replace(/^﻿/, '');
    // 规范化单点（shared）：旧 v1（models 字符串数组/source 四值）读入即升格 v2，下次保存落盘
    return normalizeLlmConfig(JSON.parse(raw));
  }

  private writeRawConfig(config: LlmConfigFile): void {
    const filePath = this.llmConfigPath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(config, null, 2), 'utf-8');
  }

  getLlmConfig(): LlmConfigFilePublic {
    const config = this.readRawConfig();
    return {
      ...config,
      providers: config.providers.map(p => ({
        ...p,
        apiKey: p.apiKey ? p.apiKey.slice(0, 8) + '...' + p.apiKey.slice(-4) : '',
      })),
    };
  }

  saveLlmConfig(input: {
    providers?: LlmProviderEntry[];
    highModel?: string;
    lowModel?: string;
    roles?: LlmConfigFile['roles'];
    media?: LlmConfigFile['media'];
    usdToCny?: number;
  }): void {
    const existing = this.readRawConfig();
    if (input.providers) {
      existing.providers = input.providers.map(p => {
        if (p.apiKey.includes('...')) {
          // 收到打码 key：只能从已存的同 id provider 还原真 key；还原不到就清空，
          // 绝不把掩码串（sk-xxxx...yyyy）当真 key 落盘损坏配置。
          const old = existing.providers.find(op => op.id === p.id);
          p.apiKey = old ? old.apiKey : '';
        }
        return p;
      });
    }
    if (input.highModel !== undefined) existing.highModel = input.highModel;
    if (input.lowModel !== undefined) existing.lowModel = input.lowModel;
    if (input.roles !== undefined) existing.roles = input.roles;
    if (input.media !== undefined) existing.media = input.media;
    if (input.usdToCny !== undefined) existing.usdToCny = input.usdToCny;
    this.writeRawConfig(normalizeLlmConfig(existing));
  }

  // --- LLM 资费表 / 世界级策略 / 用量（供 studio 与编辑器的 LLM 面板；studio 凭 admin key 直连）---

  /** 内置资费表（data/global-config/llm-prices.json）；缺失/解析失败返回空表。 */
  getLlmPrices(): LlmPriceTable {
    try {
      const raw = fs.readFileSync(path.join(config.dataDir, 'global-config', 'llm-prices.json'), 'utf-8').replace(/^﻿/, '');
      return JSON.parse(raw) as LlmPriceTable;
    } catch {
      return { asOf: '', entries: [] };
    }
  }

  private llmPolicyPath(worldId: string): string {
    return path.join(config.dataDir, 'worlds', worldId, 'llm-policy.json');
  }

  /** 读活动世界的 LLM 策略覆盖（无文件/解析失败=空对象，全跟随全局）。 */
  getLlmPolicy(): LlmWorldPolicy {
    const worldId = this.worldManager.current().worldId;
    try {
      const raw = fs.readFileSync(this.llmPolicyPath(worldId), 'utf-8').replace(/^﻿/, '');
      return normalizeLlmPolicy(JSON.parse(raw));
    } catch {
      return {};
    }
  }

  /** 写活动世界的 LLM 策略覆盖（规范化落盘、无 BOM）；模拟器 fs watch 即热载。 */
  saveLlmPolicy(raw: unknown): LlmWorldPolicy {
    const worldId = this.worldManager.current().worldId;
    const policy = normalizeLlmPolicy(raw);
    const file = this.llmPolicyPath(worldId);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(policy, null, 2), 'utf-8');
    return policy;
  }

  getLlmUsage(days: number, world?: string): unknown {
    const reader = new UsageReader(config.dataDir);
    return { rows: reader.recentDays(days, world), worlds: reader.worlds() };
  }

  getLlmUsageSince(providerId: string, sinceMs: number): unknown {
    return { byModel: new UsageReader(config.dataDir).sinceByModel(providerId, sinceMs) };
  }

  /**
   * 测试连接：按协议真发一个最小 chat 请求，验证 Key / 地址 / 协议选没选对（比拉模型列表更贴近真实调用路径）。
   * providerId 给出且 key 打码/为空时用服务端已存配置补齐。model 缺省取该供应商第一个模型。
   */
  async testLlmConnection(input: {
    providerId?: string;
    dialect?: string;
    apiKey?: string;
    baseUrl?: string;
    headers?: Record<string, string>;
    model?: string;
  }): Promise<{ ok: boolean; latencyMs?: number; model?: string; error?: string }> {
    let { dialect, apiKey, baseUrl, headers, model } = input;
    if (input.providerId) {
      const stored = this.readRawConfig().providers.find(p => p.id === input.providerId);
      if (stored) {
        dialect = dialect ?? stored.dialect;
        if (!apiKey || apiKey.includes('...')) apiKey = stored.apiKey;
        baseUrl = baseUrl ?? stored.baseUrl;
        headers = headers ?? stored.headers;
        model = model ?? stored.models[0]?.id;
      }
    }
    if (!apiKey) return { ok: false, error: '没有可用的 API Key' };
    if (!model) return { ok: false, error: '该供应商还没有模型——先拉取模型或手填一个模型 id' };

    const started = Date.now();
    try {
      let url: string;
      let init: { method: string; headers: Record<string, string>; body: string };
      const extra = headers ?? {};
      if (dialect === 'anthropic') {
        url = `${baseUrl || 'https://api.anthropic.com'}/v1/messages`;
        init = {
          method: 'POST',
          headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json', ...extra },
          body: JSON.stringify({ model, max_tokens: 1, messages: [{ role: 'user', content: 'hi' }] }),
        };
      } else if (dialect === 'google') {
        const base = baseUrl || 'https://generativelanguage.googleapis.com';
        url = `${base}/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
        init = {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...extra },
          body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'hi' }] }], generationConfig: { maxOutputTokens: 8 } }),
        };
      } else if (dialect === 'openai-responses') {
        // OpenAI 新版 Responses API（max_output_tokens 下限 16）
        url = `${normalizeOpenAIBaseUrl(baseUrl) || 'https://api.openai.com/v1'}/responses`;
        init = {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}`, 'content-type': 'application/json', ...extra },
          body: JSON.stringify({ model, input: 'hi', max_output_tokens: 16 }),
        };
      } else {
        // openai 兼容协议（DeepSeek/网关都走它）
        url = `${normalizeOpenAIBaseUrl(baseUrl) || 'https://api.openai.com/v1'}/chat/completions`;
        init = {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}`, 'content-type': 'application/json', ...extra },
          body: JSON.stringify({ model, max_tokens: 1, messages: [{ role: 'user', content: 'hi' }] }),
        };
      }
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(15000) });
      const latencyMs = Date.now() - started;
      if (!res.ok) {
        const text = (await res.text()).slice(0, 300);
        return { ok: false, latencyMs, model, error: `HTTP ${res.status}: ${text}` };
      }
      return { ok: true, latencyMs, model };
    } catch (err) {
      return { ok: false, latencyMs: Date.now() - started, model, error: String(err) };
    }
  }

  async fetchModels(source: string, apiKey: string, baseUrl?: string, providerId?: string): Promise<{ models: string[]; error?: string }> {
    // apiKey 打码（含 ...）或空时，按 providerId 取服务端已存的真 key（GET 出去的 key 是打码的，已存 provider 无需重输）。
    if ((!apiKey || apiKey.includes('...')) && providerId) {
      const stored = this.readRawConfig().providers.find(p => p.id === providerId);
      if (stored?.apiKey) apiKey = stored.apiKey;
    }
    try {
      switch (source) {
        case 'openai':
        case 'openai-responses': // 模型列表仍走 /v1/models（Responses 只是对话接口不同）
        case 'deepseek': {
          // base 归一化到「含 /v1」后接 /models——与测试连接、运行时 SDK 同一口径（作者填带不带 /v1 都行）。
          const base = normalizeOpenAIBaseUrl(baseUrl) || (source === 'deepseek' ? 'https://api.deepseek.com/v1' : 'https://api.openai.com/v1');
          const url = base + '/models';
          const res = await fetch(url, { headers: { Authorization: `Bearer ${apiKey}` } });
          if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
          const data = await res.json() as { data: Array<{ id: string }> };
          return { models: data.data.map(m => m.id).sort() };
        }
        case 'anthropic': {
          const url = (baseUrl || 'https://api.anthropic.com') + '/v1/models';
          const res = await fetch(url, { headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' } });
          if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
          const data = await res.json() as { data: Array<{ id: string }> };
          return { models: data.data.map(m => m.id).sort() };
        }
        case 'google': {
          const url = `${baseUrl || 'https://generativelanguage.googleapis.com'}/v1beta/models?key=${apiKey}`;
          const res = await fetch(url);
          if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
          const data = await res.json() as { models: Array<{ name: string }> };
          return { models: data.models.map(m => m.name.replace('models/', '')).sort() };
        }
        default:
          return { models: [], error: `不认识的协议来源：${source}` };
      }
    } catch (err) {
      return { models: [], error: String(err instanceof Error ? err.message : err) };
    }
  }

  // --- 模拟器状态（心跳上报；按新鲜度判 running） ---

  private simHeartbeat: (SimulatorHeartbeat & { reportedAt: number }) | null = null;
  private readonly SIM_STALE_MS = 30_000;

  recordSimulatorHeartbeat(hb: SimulatorHeartbeat): void {
    this.simHeartbeat = { ...hb, reportedAt: Date.now() };
  }

  getSimulatorStatus(): SimulatorStatus {
    const hb = this.simHeartbeat;
    const running = !!hb && Date.now() - hb.reportedAt < this.SIM_STALE_MS;
    return {
      running,
      boundWorldId: hb?.boundWorldId ?? null,
      accountCount: hb?.accountCount ?? 0,
      tickNumber: hb?.tickNumber ?? 0,
      lastFlushedWorldId: hb?.lastFlushedWorldId ?? null,
      lastFlushAt: hb?.lastFlushAt ?? null,
      reportedAt: hb?.reportedAt ?? null,
    };
  }
}

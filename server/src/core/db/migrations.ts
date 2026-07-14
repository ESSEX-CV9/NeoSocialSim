import { WORLD_DB_SCHEMA_VERSION } from '@socialsim/shared';
import type { WorldDb } from './database.js';

interface Migration {
  version: number;
  name: string;
  sql: string;
}

/**
 * 版本化 migration：以 PRAGMA user_version 记录已应用到的版本，
 * 新世界从 0 跑到最新；旧世界增量应用。只增不改——已发布的条目不要再编辑。
 */
const migrations: Migration[] = [
  {
    version: 1,
    name: 'init',
    sql: `
      CREATE TABLE users (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        handle        TEXT    NOT NULL UNIQUE COLLATE NOCASE,
        display_name  TEXT    NOT NULL,
        bio           TEXT    NOT NULL DEFAULT '',
        password_hash TEXT    NOT NULL,
        is_bot        INTEGER NOT NULL DEFAULT 0,
        created_at    INTEGER NOT NULL
      );

      CREATE TABLE posts (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        author_id    INTEGER NOT NULL REFERENCES users(id),
        content      TEXT    NOT NULL,
        reply_to_id  INTEGER REFERENCES posts(id),
        quote_of_id  INTEGER REFERENCES posts(id),
        created_at   INTEGER NOT NULL,
        like_count   INTEGER NOT NULL DEFAULT 0,
        repost_count INTEGER NOT NULL DEFAULT 0,
        reply_count  INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX idx_posts_author   ON posts(author_id, created_at DESC);
      CREATE INDEX idx_posts_created  ON posts(created_at DESC);
      CREATE INDEX idx_posts_reply_to ON posts(reply_to_id);

      CREATE TABLE likes (
        user_id    INTEGER NOT NULL REFERENCES users(id),
        post_id    INTEGER NOT NULL REFERENCES posts(id),
        created_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, post_id)
      );
      CREATE INDEX idx_likes_post ON likes(post_id);

      CREATE TABLE reposts (
        user_id    INTEGER NOT NULL REFERENCES users(id),
        post_id    INTEGER NOT NULL REFERENCES posts(id),
        created_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, post_id)
      );
      CREATE INDEX idx_reposts_post ON reposts(post_id);

      CREATE TABLE follows (
        follower_id INTEGER NOT NULL REFERENCES users(id),
        followee_id INTEGER NOT NULL REFERENCES users(id),
        created_at  INTEGER NOT NULL,
        PRIMARY KEY (follower_id, followee_id)
      );
      CREATE INDEX idx_follows_followee ON follows(followee_id);

      CREATE TABLE notifications (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id    INTEGER NOT NULL REFERENCES users(id),
        type       TEXT    NOT NULL,
        actor_id   INTEGER NOT NULL REFERENCES users(id),
        post_id    INTEGER REFERENCES posts(id),
        read       INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX idx_notifications_user ON notifications(user_id, created_at DESC);
    `,
  },
  {
    version: 2,
    name: 'posts-soft-delete',
    sql: `
      ALTER TABLE posts ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: 3,
    name: 'bookmarks',
    sql: `
      CREATE TABLE bookmarks (
        user_id    INTEGER NOT NULL REFERENCES users(id),
        post_id    INTEGER NOT NULL REFERENCES posts(id),
        created_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, post_id)
      );
      CREATE INDEX idx_bookmarks_user_time ON bookmarks(user_id, created_at DESC);
    `,
  },
  {
    version: 4,
    name: 'posts-quote-count',
    sql: `
      ALTER TABLE posts ADD COLUMN quote_count INTEGER NOT NULL DEFAULT 0;
      CREATE INDEX idx_posts_quote_of ON posts(quote_of_id);
      UPDATE posts SET quote_count = (
        SELECT COUNT(*) FROM posts p2
        WHERE p2.quote_of_id = posts.id AND p2.deleted = 0
      );
    `,
  },
  {
    version: 5,
    name: 'posts-view-count',
    sql: `
      ALTER TABLE posts ADD COLUMN view_count INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: 6,
    name: 'blocks-hidden-pin',
    sql: `
      CREATE TABLE blocks (
        blocker_id INTEGER NOT NULL REFERENCES users(id),
        blocked_id INTEGER NOT NULL REFERENCES users(id),
        created_at INTEGER NOT NULL,
        PRIMARY KEY (blocker_id, blocked_id)
      );

      CREATE TABLE hidden_posts (
        user_id    INTEGER NOT NULL REFERENCES users(id),
        post_id    INTEGER NOT NULL REFERENCES posts(id),
        created_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, post_id)
      );

      ALTER TABLE users ADD COLUMN pinned_post_id INTEGER REFERENCES posts(id);
    `,
  },
  {
    version: 7,
    name: 'media',
    sql: `
      CREATE TABLE media (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        owner_id    INTEGER NOT NULL REFERENCES users(id),
        type        TEXT    NOT NULL,
        file_name   TEXT    NOT NULL,
        mime        TEXT    NOT NULL,
        width       INTEGER,
        height      INTEGER,
        size_bytes  INTEGER NOT NULL,
        source      TEXT    NOT NULL DEFAULT 'upload',
        origin_url  TEXT,
        created_at  INTEGER NOT NULL
      );
      CREATE INDEX idx_media_owner ON media(owner_id, created_at DESC);

      CREATE TABLE post_media (
        post_id  INTEGER NOT NULL REFERENCES posts(id),
        media_id INTEGER NOT NULL REFERENCES media(id),
        position INTEGER NOT NULL,
        PRIMARY KEY (post_id, position)
      );
      CREATE INDEX idx_post_media_media ON post_media(media_id);
      CREATE INDEX idx_post_media_post  ON post_media(post_id);

      ALTER TABLE users ADD COLUMN avatar_media_id INTEGER REFERENCES media(id);
      ALTER TABLE users ADD COLUMN banner_media_id INTEGER REFERENCES media(id);
    `,
  },
  {
    version: 8,
    name: 'link-cards',
    sql: `
      CREATE TABLE link_cards (
        url            TEXT PRIMARY KEY,
        title          TEXT,
        description    TEXT,
        image_media_id INTEGER REFERENCES media(id),
        site_name      TEXT,
        status         TEXT NOT NULL DEFAULT 'ok',
        fetched_at     INTEGER NOT NULL
      );
    `,
  },
  {
    version: 9,
    name: 'user-verified-website',
    sql: `
      ALTER TABLE users ADD COLUMN verified TEXT NOT NULL DEFAULT 'none';
      ALTER TABLE users ADD COLUMN website TEXT;
    `,
  },
  {
    version: 10,
    name: 'user-profile-extras',
    sql: `
      ALTER TABLE users ADD COLUMN location TEXT;
      ALTER TABLE users ADD COLUMN birth_date TEXT;
      ALTER TABLE users ADD COLUMN profession TEXT;
      ALTER TABLE users ADD COLUMN verified_at INTEGER;
    `,
  },
  {
    version: 11,
    name: 'direct-messages',
    sql: `
      CREATE TABLE conversations (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        type            TEXT    NOT NULL DEFAULT 'dm',
        dm_key          TEXT    UNIQUE,
        created_by      INTEGER NOT NULL REFERENCES users(id),
        created_at      INTEGER NOT NULL,
        last_message_id INTEGER,
        last_message_at INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX idx_conversations_last ON conversations(last_message_at DESC);

      CREATE TABLE conversation_participants (
        conversation_id      INTEGER NOT NULL REFERENCES conversations(id),
        user_id              INTEGER NOT NULL REFERENCES users(id),
        state                TEXT    NOT NULL DEFAULT 'inbox',
        last_read_message_id INTEGER NOT NULL DEFAULT 0,
        hidden_at            INTEGER,
        joined_at            INTEGER NOT NULL,
        PRIMARY KEY (conversation_id, user_id)
      );
      CREATE INDEX idx_participants_user ON conversation_participants(user_id, state);

      CREATE TABLE messages (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        conversation_id INTEGER NOT NULL REFERENCES conversations(id),
        sender_id       INTEGER NOT NULL REFERENCES users(id),
        content         TEXT    NOT NULL DEFAULT '',
        created_at      INTEGER NOT NULL,
        deleted         INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX idx_messages_conv ON messages(conversation_id, id DESC);

      CREATE TABLE message_media (
        message_id INTEGER NOT NULL REFERENCES messages(id),
        media_id   INTEGER NOT NULL REFERENCES media(id),
        position   INTEGER NOT NULL,
        PRIMARY KEY (message_id, position)
      );
      CREATE INDEX idx_message_media_media ON message_media(media_id);

      CREATE TABLE message_reactions (
        message_id INTEGER NOT NULL REFERENCES messages(id),
        user_id    INTEGER NOT NULL REFERENCES users(id),
        emoji      TEXT    NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (message_id, user_id)
      );
      CREATE INDEX idx_message_reactions_msg ON message_reactions(message_id);
    `,
  },
  {
    version: 12,
    name: 'conversation-participant-flags',
    sql: `
      ALTER TABLE conversation_participants ADD COLUMN marked_unread INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE conversation_participants ADD COLUMN muted INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE conversation_participants ADD COLUMN pinned_at INTEGER;
    `,
  },
  {
    version: 13,
    name: 'media-video-import',
    // storage：'library' 文件在世界 media 目录 / 'stream' 流式引用（只存 origin_url 与元数据，D 期启用）
    // poster_media_id：视频海报图（独立 image media 行，不挂帖）；origin_url 索引服务同源去重
    sql: `
      ALTER TABLE media ADD COLUMN storage TEXT NOT NULL DEFAULT 'library';
      ALTER TABLE media ADD COLUMN duration_ms INTEGER;
      ALTER TABLE media ADD COLUMN poster_media_id INTEGER REFERENCES media(id);
      CREATE INDEX idx_media_origin_url ON media(origin_url) WHERE origin_url IS NOT NULL;
    `,
  },
  {
    version: 14,
    name: 'topics',
    sql: `
      CREATE TABLE topics (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        title       TEXT    NOT NULL,
        description TEXT    NOT NULL DEFAULT '',
        stage       TEXT    NOT NULL DEFAULT 'emerging',
        heat        REAL    NOT NULL DEFAULT 0.5,
        tags        TEXT    NOT NULL DEFAULT '[]',
        created_at  INTEGER NOT NULL,
        peak_at     INTEGER,
        retired_at  INTEGER
      );
    `,
  },
  {
    version: 15,
    name: 'media-alt',
    // 替代文字（对应真实平台的图片 alt）：作者/前端可见可改；同图的视觉描述只沉淀一次，下游直接读
    sql: `
      ALTER TABLE media ADD COLUMN alt TEXT;
    `,
  },
  {
    version: 16,
    name: 'users-injected-follower-count',
    // 合成粉丝：模拟器给驱动账号灌的"沉默粉丝"数（真人也会有粉丝数，故按分库原则存 world.db）。
    // 主页显示粉丝数 = 真实关注边计数 + 此列；真人账号恒为 0。模拟器经 admin 接口绝对写入。
    sql: `
      ALTER TABLE users ADD COLUMN injected_follower_count INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: 17,
    name: 'posts-injected-replies-and-folded',
    // 回复数注水拆账 + 折叠回复：
    // injected_reply_count = reply_count 里注水的部分（admin 计数接口的 replyCount 增量同步计入），
    //   真实回复数 = reply_count − injected_reply_count，前端据此点亮"有真实回复"的图标。
    // folded = 折叠回复标记（模拟器预生成的"被折叠的更多回复"实体帖）：创建时不加父帖 reply_count
    //   （那截数字已由注水计入）、不发通知；常规回复列表不含它，详情页真实回复取尽后按页放出。
    sql: `
      ALTER TABLE posts ADD COLUMN injected_reply_count INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE posts ADD COLUMN folded INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: 18,
    name: 'fts5-search-index',
    // 站内搜索 LIKE → FTS5 全文索引（外部内容表 + 触发器同步）。
    // trigram 分词器：中文无词边界，按三字符滑窗建索引——查询词 ≥3 字符走 MATCH（子串语义），
    // 更短的查询 FTS 结构性帮不上忙，search.repo 回落 LIKE。
    // 软删除的帖子留在索引里（deleted 只是标记位翻转，不动 content），查询侧照旧过滤 deleted=0。
    sql: `
      CREATE VIRTUAL TABLE posts_fts USING fts5(
        content,
        content='posts', content_rowid='id',
        tokenize='trigram'
      );
      INSERT INTO posts_fts(rowid, content) SELECT id, content FROM posts;
      CREATE TRIGGER posts_fts_ai AFTER INSERT ON posts BEGIN
        INSERT INTO posts_fts(rowid, content) VALUES (new.id, new.content);
      END;
      CREATE TRIGGER posts_fts_ad AFTER DELETE ON posts BEGIN
        INSERT INTO posts_fts(posts_fts, rowid, content) VALUES ('delete', old.id, old.content);
      END;
      CREATE TRIGGER posts_fts_au AFTER UPDATE OF content ON posts BEGIN
        INSERT INTO posts_fts(posts_fts, rowid, content) VALUES ('delete', old.id, old.content);
        INSERT INTO posts_fts(rowid, content) VALUES (new.id, new.content);
      END;

      CREATE VIRTUAL TABLE users_fts USING fts5(
        handle, display_name,
        content='users', content_rowid='id',
        tokenize='trigram'
      );
      INSERT INTO users_fts(rowid, handle, display_name) SELECT id, handle, display_name FROM users;
      CREATE TRIGGER users_fts_ai AFTER INSERT ON users BEGIN
        INSERT INTO users_fts(rowid, handle, display_name) VALUES (new.id, new.handle, new.display_name);
      END;
      CREATE TRIGGER users_fts_ad AFTER DELETE ON users BEGIN
        INSERT INTO users_fts(users_fts, rowid, handle, display_name) VALUES ('delete', old.id, old.handle, old.display_name);
      END;
      CREATE TRIGGER users_fts_au AFTER UPDATE OF handle, display_name ON users BEGIN
        INSERT INTO users_fts(users_fts, rowid, handle, display_name) VALUES ('delete', old.id, old.handle, old.display_name);
        INSERT INTO users_fts(rowid, handle, display_name) VALUES (new.id, new.handle, new.display_name);
      END;
    `,
  },
  {
    version: 19,
    name: 'scheduled-posts',
    // 定时发布（网站正经功能，仿 X）：写好一条帖锁定内容，到设定的世界时间由服务端周期任务
    // 自动发出（走正常发帖，不依赖模拟器）。真人在前端用、虚拟用户走同一 API。
    // scheduled_at=到点发出的世界模拟时间；media_ids=JSON 数组（发出时才真正 attach）；
    // status pending→published/failed；published_post_id 指向真正发出的帖。
    // 与编辑器「排未来帖」（世界文件 scheduled-posts.json，模拟器发布）是两套、不共表。
    sql: `
      CREATE TABLE scheduled_posts (
        id                INTEGER PRIMARY KEY AUTOINCREMENT,
        author_id         INTEGER NOT NULL REFERENCES users(id),
        content           TEXT    NOT NULL,
        reply_to_id       INTEGER REFERENCES posts(id),
        quote_of_id       INTEGER REFERENCES posts(id),
        media_ids         TEXT    NOT NULL DEFAULT '[]',
        scheduled_at      INTEGER NOT NULL,
        status            TEXT    NOT NULL DEFAULT 'pending',
        published_post_id INTEGER REFERENCES posts(id),
        created_at        INTEGER NOT NULL
      );
      CREATE INDEX idx_scheduled_posts_author ON scheduled_posts(author_id, scheduled_at);
      CREATE INDEX idx_scheduled_posts_due ON scheduled_posts(status, scheduled_at);
    `,
  },
];

export function migrate(db: WorldDb): void {
  // 与 shared 常量保持一致（编辑器 .world 导入的版本闸依赖它）：加新 migration 时同步改 WORLD_DB_SCHEMA_VERSION。
  if (migrations[migrations.length - 1]!.version !== WORLD_DB_SCHEMA_VERSION) {
    throw new Error(
      `migrations 最新版本(${migrations[migrations.length - 1]!.version}) 与 shared.WORLD_DB_SCHEMA_VERSION(${WORLD_DB_SCHEMA_VERSION}) 不一致`,
    );
  }
  const current = db.pragma('user_version', { simple: true }) as number;
  const pending = migrations
    .filter((m) => m.version > current)
    .sort((a, b) => a.version - b.version);

  for (const m of pending) {
    db.transaction(() => {
      db.exec(m.sql);
      db.pragma(`user_version = ${m.version}`);
    })();
  }
}

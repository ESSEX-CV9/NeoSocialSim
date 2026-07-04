import path from 'node:path';
import { mkdirSync } from 'node:fs';
import Database from 'better-sqlite3';
import type {
  InventoryItemView,
  InventoryKind,
  InventoryLifespan,
  InventoryListRequest,
  InventoryListResponse,
  InventoryPackageNode,
  InventoryShape,
  InventoryStance,
  LifeIntent,
  LifeLineEntry,
  LifeMediaRef,
  StatusEvent,
} from '@socialsim/shared';
import type { TuningService } from '../tuning/tuning-service.js';
import type { Entity } from '../ecs/types.js';
import type { Activity, Attention, Edge, MemoryEntry, Mood, PostTopic, SceneSeen, ScheduleOverride } from './inner-state.js';
import { applyGapMitigation } from '../systems/sm/maintain.js';
import { logger } from '../logger.js';

/**
 * 模拟器自有的"我们发的帖"的引擎注解（绝不进 world.db，分库原则）。
 * 真站帖没有 scene/mode/topic/birthSceneHeat 这些引擎内部概念，发帖时写这里、读帖时回贴。
 * injected_* 为 Phase 3 计数注水的累计已注入量（只增收敛），Phase 2 留默认。
 */
export interface SimPostMeta {
  postId: string;
  scene?: string;
  mode?: string;
  sentiment?: string;
  topic?: PostTopic;
  birthSceneHeat?: number;
  rootId?: string;
  createdAtSim: number;
}

/**
 * NPC 运行时内态 sink：把每个被驱动 NPC 的 mood/关系/记忆/话题厌倦/活动/注意/标量
 * 落到该世界独占的 npc-state.db（WAL）。分库原则：内态属模拟器运行时态，绝不进社交站 world.db。
 *
 * 模式同 trace-sink：库随活动世界切换（setWorld 关旧开新），开库失败优雅降级、不中断模拟。
 * 落盘策略：每 NPC 一行 + JSON blob（内态是一棵树、整读整写最省）+ 少量真列供查询/gap-mitigation。
 * 提交防抖按真实时间（I/O 节流，非业务时间）；切世界 / 停止时强制 flush。
 * 启动时按 npc-state.db 行恢复内态并做 Gap Mitigation（停机折算衰减），无行则用 registry 的新 NPC 默认。
 */

interface InnerBlob {
  mood: Mood;
  relationships: [string, Edge][];
  memory: MemoryEntry[];
  sceneSeen: [string, SceneSeen][];
  attention: Attention | null;
  activity: Activity;
  /** 近身事件流水（带原文，喂 RP 上下文）。旧行无此字段，读回缺省 []。 */
  recentEvents?: StatusEvent[];
  lastPostAt: number;
  lastBeefEndAt: number;
  /** 上次生活线推演的 sim time（旧行缺省 0）。 */
  lastLifeRunAt?: number;
  /** 送信员水位线：已扫描过的最大通知 id（旧行缺省 -1 = 从未扫描）。 */
  lastSeenNotificationId?: number;
  /** 作息临时覆盖（旧行缺省 null）。 */
  scheduleOverride?: ScheduleOverride | null;
  /** 半 LLM 近期发帖形态记录（形态抽样近期降权数据源；旧行缺省 []）。 */
  recentForms?: string[];
}

interface StateRow {
  user_id: string;
  saved_at_real_ms: number;
  saved_at_sim_ms: number;
  activity_state: string;
  activity_entered_at: number;
  synthetic_followers: number;
  blob: string;
}

interface LifeLineRow {
  user_id: string;
  id: string;
  title: string;
  status: string;
  started_at: number;
  updated_at: number;
  visibility: string;
  affects_mood: number;
  media_json: string | null;
  archived: number;
  archived_at: number | null;
  archive_summary: string | null;
}

function rowToLifeLine(r: LifeLineRow): LifeLineEntry {
  return {
    id: r.id,
    title: r.title,
    status: r.status,
    startedAt: r.started_at,
    updatedAt: r.updated_at,
    visibility: r.visibility === 'private' ? 'private' : 'public',
    ...(r.affects_mood ? { affectsMood: true } : {}),
    ...(r.media_json ? { media: JSON.parse(r.media_json) as LifeMediaRef[] } : {}),
    ...(r.archived ? { archived: true } : {}),
    ...(r.archived_at !== null ? { archivedAt: r.archived_at } : {}),
    ...(r.archive_summary !== null ? { archiveSummary: r.archive_summary } : {}),
  };
}

interface LifeIntentRow {
  user_id: string;
  id: string;
  due_at: number;
  note: string;
  line_id: string | null;
  status: string;
  created_at: number;
}

function rowToIntent(r: LifeIntentRow): LifeIntent {
  return {
    id: r.id,
    dueAt: r.due_at,
    note: r.note,
    ...(r.line_id !== null ? { lineId: r.line_id } : {}),
    status: r.status === 'done' ? 'done' : r.status === 'skipped' ? 'skipped' : 'pending',
    createdAt: r.created_at,
  };
}

/** 待入库的库存条目（agent 产出解析后的形态）。 */
export interface NewInventoryItem {
  kind: InventoryKind;
  lifespan: InventoryLifespan;
  topic: string;
  shape: InventoryShape;
  stance: InventoryStance;
  genre?: string;
  text: string;
  pkg?: InventoryPackageNode;
  sourceTopicId?: number;
}

interface InventoryRow {
  id: number;
  kind: InventoryKind;
  lifespan: InventoryLifespan;
  topic: string;
  shape: InventoryShape;
  stance: InventoryStance;
  genre: string | null;
  text: string;
  package_json: string | null;
  source_topic_id: number | null;
  created_at_sim: number;
  used_count: number;
  last_used_at_sim: number;
  retired: number;
}

function rowToInventoryView(r: InventoryRow): InventoryItemView {
  return {
    id: r.id,
    kind: r.kind,
    lifespan: r.lifespan,
    topic: r.topic,
    shape: r.shape,
    stance: r.stance,
    ...(r.genre ? { genre: r.genre } : {}),
    text: r.text,
    ...(r.package_json ? { pkg: JSON.parse(r.package_json) as InventoryPackageNode } : {}),
    ...(r.source_topic_id != null ? { sourceTopicId: r.source_topic_id } : {}),
    createdAtSim: r.created_at_sim,
    usedCount: r.used_count,
    lastUsedAtSim: r.last_used_at_sim,
    retired: r.retired === 1,
  };
}

export class NpcStateStore {
  private db: Database.Database | null = null;
  private upsertStmt: Database.Statement | null = null;
  private selectStmt: Database.Statement | null = null;
  private metaGetStmt: Database.Statement | null = null;
  private metaPutStmt: Database.Statement | null = null;
  private worldId: string | null = null;
  private lastFlushRealMs = 0;

  constructor(private dataDir: string, private tuning: TuningService) {}

  /** 切到某世界的内态库；同世界重复调用为 no-op。 */
  setWorld(worldId: string): void {
    if (this.worldId === worldId && this.db) return;
    this.close();
    try {
      const dir = path.join(this.dataDir, 'worlds', worldId);
      mkdirSync(dir, { recursive: true });
      const dbPath = path.join(dir, 'npc-state.db');
      const db = new Database(dbPath);
      db.pragma('journal_mode = WAL');
      db.exec(`
        CREATE TABLE IF NOT EXISTS npc_state (
          user_id TEXT PRIMARY KEY,
          saved_at_real_ms INTEGER NOT NULL,
          saved_at_sim_ms INTEGER NOT NULL,
          activity_state TEXT NOT NULL,
          activity_entered_at INTEGER NOT NULL,
          synthetic_followers INTEGER NOT NULL DEFAULT 0,
          blob TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sim_post_meta (
          post_id TEXT PRIMARY KEY,
          scene TEXT,
          mode TEXT,
          sentiment TEXT,
          topic_json TEXT,
          birth_scene_heat REAL,
          root_id TEXT,
          created_at_sim INTEGER NOT NULL,
          injected_likes INTEGER NOT NULL DEFAULT 0,
          injected_views INTEGER NOT NULL DEFAULT 0,
          injected_reposts INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS life_line (
          user_id TEXT NOT NULL,
          id TEXT NOT NULL,
          title TEXT NOT NULL,
          status TEXT NOT NULL,
          started_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          visibility TEXT NOT NULL,
          affects_mood INTEGER NOT NULL DEFAULT 0,
          media_json TEXT,
          archived INTEGER NOT NULL DEFAULT 0,
          archived_at INTEGER,
          archive_summary TEXT,
          PRIMARY KEY (user_id, id)
        );
        CREATE TABLE IF NOT EXISTS life_intent (
          user_id TEXT NOT NULL,
          id TEXT NOT NULL,
          due_at INTEGER NOT NULL,
          note TEXT NOT NULL,
          line_id TEXT,
          status TEXT NOT NULL DEFAULT 'pending',
          created_at INTEGER NOT NULL,
          PRIMARY KEY (user_id, id)
        );
        CREATE TABLE IF NOT EXISTS inventory_item (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          kind TEXT NOT NULL,
          lifespan TEXT NOT NULL,
          topic TEXT NOT NULL,
          shape TEXT NOT NULL,
          stance TEXT NOT NULL,
          genre TEXT,
          text TEXT NOT NULL,
          package_json TEXT,
          source_topic_id INTEGER,
          created_at_sim INTEGER NOT NULL,
          used_count INTEGER NOT NULL DEFAULT 0,
          last_used_at_sim INTEGER NOT NULL DEFAULT 0,
          retired INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_inventory_pick ON inventory_item (topic, shape, retired);
      `);
      if ((db.pragma('user_version', { simple: true }) as number) < 4) {
        db.pragma('user_version = 4'); // v1=仅 npc_state；v2=+sim_post_meta；v3=+life_line/life_intent；v4=+inventory_item
      }
      this.upsertStmt = db.prepare(`
        INSERT INTO npc_state
          (user_id, saved_at_real_ms, saved_at_sim_ms, activity_state, activity_entered_at, synthetic_followers, blob)
        VALUES
          (@user_id, @saved_at_real_ms, @saved_at_sim_ms, @activity_state, @activity_entered_at, @synthetic_followers, @blob)
        ON CONFLICT(user_id) DO UPDATE SET
          saved_at_real_ms = excluded.saved_at_real_ms,
          saved_at_sim_ms = excluded.saved_at_sim_ms,
          activity_state = excluded.activity_state,
          activity_entered_at = excluded.activity_entered_at,
          synthetic_followers = excluded.synthetic_followers,
          blob = excluded.blob
      `);
      this.selectStmt = db.prepare('SELECT * FROM npc_state WHERE user_id = ?');
      this.metaGetStmt = db.prepare('SELECT * FROM sim_post_meta WHERE post_id = ?');
      this.metaPutStmt = db.prepare(`
        INSERT INTO sim_post_meta (post_id, scene, mode, sentiment, topic_json, birth_scene_heat, root_id, created_at_sim)
        VALUES (@post_id, @scene, @mode, @sentiment, @topic_json, @birth_scene_heat, @root_id, @created_at_sim)
        ON CONFLICT(post_id) DO UPDATE SET
          scene = excluded.scene, mode = excluded.mode, sentiment = excluded.sentiment,
          topic_json = excluded.topic_json, birth_scene_heat = excluded.birth_scene_heat,
          root_id = excluded.root_id, created_at_sim = excluded.created_at_sim
      `);
      this.db = db;
      this.worldId = worldId;
      logger.info(`NPC state store bound to ${dbPath}`);
    } catch (err) {
      logger.error(`NPC state store failed to open world ${worldId} (continuing without persistence):`, err);
      this.db = null;
      this.upsertStmt = null;
      this.selectStmt = null;
      this.metaGetStmt = null;
      this.metaPutStmt = null;
      this.worldId = null;
    }
  }

  /** 读某帖的引擎注解（我们自己发的帖才有）。 */
  getPostMeta(postId: string): SimPostMeta | undefined {
    if (!this.metaGetStmt) return undefined;
    try {
      const r = this.metaGetStmt.get(postId) as
        | { post_id: string; scene: string | null; mode: string | null; sentiment: string | null; topic_json: string | null; birth_scene_heat: number | null; root_id: string | null; created_at_sim: number }
        | undefined;
      if (!r) return undefined;
      const out: SimPostMeta = { postId: r.post_id, createdAtSim: r.created_at_sim };
      if (r.scene !== null) out.scene = r.scene;
      if (r.mode !== null) out.mode = r.mode;
      if (r.sentiment !== null) out.sentiment = r.sentiment;
      if (r.topic_json !== null) out.topic = JSON.parse(r.topic_json) as PostTopic;
      if (r.birth_scene_heat !== null) out.birthSceneHeat = r.birth_scene_heat;
      if (r.root_id !== null) out.rootId = r.root_id;
      return out;
    } catch (err) {
      logger.error(`sim_post_meta get failed for ${postId}:`, err);
      return undefined;
    }
  }

  /** 写某帖的引擎注解（发帖成功后同步调用）。 */
  putPostMeta(meta: SimPostMeta): void {
    if (!this.metaPutStmt) return;
    try {
      this.metaPutStmt.run({
        post_id: meta.postId,
        scene: meta.scene ?? null,
        mode: meta.mode ?? null,
        sentiment: meta.sentiment ?? null,
        topic_json: meta.topic ? JSON.stringify(meta.topic) : null,
        birth_scene_heat: meta.birthSceneHeat ?? null,
        root_id: meta.rootId ?? null,
        created_at_sim: meta.createdAtSim,
      });
    } catch (err) {
      logger.error(`sim_post_meta put failed for ${meta.postId}:`, err);
    }
  }

  // ─── 生活线 / 发帖意向（L2 叙事层，设计 docs/llm-layer/m5-context-assembly.md §4/§7）───

  /** 列某角色的生活线（缺省只列进行中；includeArchived=true 连归档一起，按开始时间升序）。 */
  listLifeLines(userId: string, opts?: { includeArchived?: boolean }): LifeLineEntry[] {
    if (!this.db) return [];
    try {
      const where = opts?.includeArchived ? '' : 'AND archived = 0';
      const rows = this.db
        .prepare(`SELECT * FROM life_line WHERE user_id = ? ${where} ORDER BY started_at ASC`)
        .all(userId) as LifeLineRow[];
      return rows.map(rowToLifeLine);
    } catch (err) {
      logger.error(`life_line list failed for ${userId}:`, err);
      return [];
    }
  }

  /**
   * 按关键字搜某角色**已归档**的生活线（标题/状态叙述/归档索引子串匹配，L3 CA 检索面）。
   * 只搜本人的线——别人的线是"她不知道的事"（§2 隔离）。keyword 空则返回全部归档。
   */
  searchArchivedLifeLines(userId: string, keyword: string): LifeLineEntry[] {
    if (!this.db) return [];
    try {
      const kw = keyword.trim();
      const likeClause = kw
        ? "AND (title LIKE @pattern ESCAPE '\\' OR status LIKE @pattern ESCAPE '\\' OR archive_summary LIKE @pattern ESCAPE '\\')"
        : '';
      const rows = this.db
        .prepare(
          `SELECT * FROM life_line WHERE user_id = @userId AND archived = 1 ${likeClause} ORDER BY archived_at DESC`,
        )
        .all({
          userId,
          ...(kw ? { pattern: `%${kw.replace(/[\\%_]/g, (c) => `\\${c}`)}%` } : {}),
        }) as LifeLineRow[];
      return rows.map(rowToLifeLine);
    } catch (err) {
      logger.error(`life_line archived search failed for ${userId}:`, err);
      return [];
    }
  }

  /** 写入/更新一条生活线（upsert 语义；归档也经此——entry.archived=true）。 */
  upsertLifeLine(userId: string, entry: LifeLineEntry): void {
    if (!this.db) return;
    try {
      this.db
        .prepare(`
          INSERT INTO life_line (user_id, id, title, status, started_at, updated_at, visibility, affects_mood, media_json, archived, archived_at, archive_summary)
          VALUES (@user_id, @id, @title, @status, @started_at, @updated_at, @visibility, @affects_mood, @media_json, @archived, @archived_at, @archive_summary)
          ON CONFLICT(user_id, id) DO UPDATE SET
            title = excluded.title, status = excluded.status, started_at = excluded.started_at,
            updated_at = excluded.updated_at, visibility = excluded.visibility, affects_mood = excluded.affects_mood,
            media_json = excluded.media_json, archived = excluded.archived, archived_at = excluded.archived_at,
            archive_summary = excluded.archive_summary
        `)
        .run({
          user_id: userId,
          id: entry.id,
          title: entry.title,
          status: entry.status,
          started_at: entry.startedAt,
          updated_at: entry.updatedAt,
          visibility: entry.visibility,
          affects_mood: entry.affectsMood ? 1 : 0,
          media_json: entry.media?.length ? JSON.stringify(entry.media) : null,
          archived: entry.archived ? 1 : 0,
          archived_at: entry.archivedAt ?? null,
          archive_summary: entry.archiveSummary ?? null,
        });
    } catch (err) {
      logger.error(`life_line upsert failed for ${userId}/${entry.id}:`, err);
    }
  }

  /** 该角色有没有任何生活线数据（灌库判空：无行才灌作者基线，文件为准仅作初始）。 */
  hasLifeLines(userId: string): boolean {
    if (!this.db) return false;
    try {
      return this.db.prepare('SELECT 1 FROM life_line WHERE user_id = ? LIMIT 1').get(userId) !== undefined;
    } catch {
      return false;
    }
  }

  /** 列某角色的发帖意向（缺省只列待发，按到点时间升序）。 */
  listIntents(userId: string, opts?: { status?: LifeIntent['status'] | 'all' }): LifeIntent[] {
    if (!this.db) return [];
    try {
      const status = opts?.status ?? 'pending';
      const where = status === 'all' ? '' : `AND status = '${status}'`;
      const rows = this.db
        .prepare(`SELECT * FROM life_intent WHERE user_id = ? ${where} ORDER BY due_at ASC`)
        .all(userId) as LifeIntentRow[];
      return rows.map(rowToIntent);
    } catch (err) {
      logger.error(`life_intent list failed for ${userId}:`, err);
      return [];
    }
  }

  /** 写入/更新一条发帖意向。 */
  upsertIntent(userId: string, intent: LifeIntent): void {
    if (!this.db) return;
    try {
      this.db
        .prepare(`
          INSERT INTO life_intent (user_id, id, due_at, note, line_id, status, created_at)
          VALUES (@user_id, @id, @due_at, @note, @line_id, @status, @created_at)
          ON CONFLICT(user_id, id) DO UPDATE SET
            due_at = excluded.due_at, note = excluded.note, line_id = excluded.line_id, status = excluded.status
        `)
        .run({
          user_id: userId,
          id: intent.id,
          due_at: intent.dueAt,
          note: intent.note,
          line_id: intent.lineId ?? null,
          status: intent.status,
          created_at: intent.createdAt,
        });
    } catch (err) {
      logger.error(`life_intent upsert failed for ${userId}/${intent.id}:`, err);
    }
  }

  /** 改一条意向的状态（发了/放弃）。 */
  setIntentStatus(userId: string, id: string, status: LifeIntent['status']): void {
    if (!this.db) return;
    try {
      this.db.prepare('UPDATE life_intent SET status = ? WHERE user_id = ? AND id = ?').run(status, userId, id);
    } catch (err) {
      logger.error(`life_intent status failed for ${userId}/${id}:`, err);
    }
  }

  /**
   * 用持久态恢复实体内态并做 Gap Mitigation。
   * 有行：反序列化 blob → 覆盖实体内态 → 按 (realNow - saved_at_real_ms) × scale 折算停机衰减。
   * 无行：保留 registry 初始化的新 NPC 默认，仅把 activity.enteredAt 校到当前 sim 时间。
   * @param scale 当前世界时钟流速（real→sim 倍率），用于把停机的真实时长折算成 sim 时长。
   */
  loadInto(entities: Entity[], simNow: number, scale: number): void {
    const realNow = Date.now(); // gap 折算需真实墙钟流逝，非业务时间
    for (const e of entities) {
      let row: StateRow | undefined;
      try {
        row = this.selectStmt?.get(e.profile.userId) as StateRow | undefined;
      } catch (err) {
        logger.error(`NPC state load failed for ${e.profile.handle}:`, err);
      }
      if (!row) {
        e.activity.enteredAt = simNow;
        continue;
      }
      try {
        const blob = JSON.parse(row.blob) as InnerBlob;
        e.mood = blob.mood;
        e.relationships = new Map(blob.relationships);
        e.memory = blob.memory;
        e.sceneSeen = new Map(blob.sceneSeen);
        e.attention = blob.attention;
        e.activity = blob.activity;
        e.recentEvents = blob.recentEvents ?? [];
        e.scheduleOverride = blob.scheduleOverride ?? null;
        e.recentForms = blob.recentForms ?? [];
        e.flags.lastLifeRunAt = blob.lastLifeRunAt ?? 0;
        e.flags.lastSeenNotificationId = blob.lastSeenNotificationId ?? -1;
        e.flags.lastPostAt = blob.lastPostAt;
        e.flags.lastBeefEndAt = blob.lastBeefEndAt;
        e.flags.syntheticFollowers = row.synthetic_followers;
        const gapSimMs = Math.max(0, (realNow - row.saved_at_real_ms) * scale);
        applyGapMitigation(e, gapSimMs, simNow, this.tuning);
      } catch (err) {
        logger.error(`NPC state deserialize failed for ${e.profile.handle} (using fresh defaults):`, err);
        e.activity.enteredAt = simNow;
      }
    }
  }

  // —— LLM 预生成库存（L5-2，设计 m5-content-production.md §3 / §5.3；世界级表，与具体 NPC 无关）——

  /** 批量入库（一次补水任务的产出整批落）。返回实际插入条数；库不可用返回 0。 */
  insertInventoryItems(items: NewInventoryItem[], simNow: number): number {
    if (!this.db || !items.length) return 0;
    try {
      const stmt = this.db.prepare(`
        INSERT INTO inventory_item (kind, lifespan, topic, shape, stance, genre, text, package_json, source_topic_id, created_at_sim)
        VALUES (@kind, @lifespan, @topic, @shape, @stance, @genre, @text, @package_json, @source_topic_id, @created_at_sim)
      `);
      const tx = this.db.transaction((rows: NewInventoryItem[]) => {
        for (const it of rows) {
          stmt.run({
            kind: it.kind,
            lifespan: it.lifespan,
            topic: it.topic,
            shape: it.shape,
            stance: it.stance,
            genre: it.genre ?? null,
            text: it.text,
            package_json: it.pkg ? JSON.stringify(it.pkg) : null,
            source_topic_id: it.sourceTopicId ?? null,
            created_at_sim: simNow,
          });
        }
      });
      tx(items);
      return items.length;
    } catch (err) {
      logger.error('inventory insert failed:', err);
      return 0;
    }
  }

  /** 某话题某形态的可用条数（未退役；复用间隔资格由消费端按条判，水位只看存量）。 */
  countInventory(topic: string, shape: InventoryShape): number {
    if (!this.db) return 0;
    try {
      const r = this.db
        .prepare('SELECT COUNT(*) AS n FROM inventory_item WHERE topic = ? AND shape = ? AND retired = 0')
        .get(topic, shape) as { n: number };
      return r.n;
    } catch {
      return 0;
    }
  }

  /** 库存查询（面板 / 消费端）。带话题水位一览。 */
  listInventory(req: InventoryListRequest): InventoryListResponse {
    if (!this.db) return { items: [], counts: {} };
    try {
      const conds: string[] = [];
      const args: unknown[] = [];
      if (req.topic) { conds.push('topic = ?'); args.push(req.topic); }
      if (req.shape) { conds.push('shape = ?'); args.push(req.shape); }
      if (req.kind) { conds.push('kind = ?'); args.push(req.kind); }
      if (!req.includeRetired) conds.push('retired = 0');
      const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
      const limit = Math.min(Math.max(req.limit ?? 200, 1), 1000);
      const rows = this.db
        .prepare(`SELECT * FROM inventory_item ${where} ORDER BY id DESC LIMIT ?`)
        .all(...args, limit) as InventoryRow[];
      const countRows = this.db
        .prepare('SELECT topic, shape, COUNT(*) AS n FROM inventory_item WHERE retired = 0 GROUP BY topic, shape')
        .all() as Array<{ topic: string; shape: InventoryShape; n: number }>;
      const counts: InventoryListResponse['counts'] = {};
      for (const c of countRows) {
        const slot = (counts[c.topic] ??= { standalone: 0, reply: 0 });
        slot[c.shape] = c.n;
      }
      return { items: rows.map(rowToInventoryView), counts };
    } catch (err) {
      logger.error('inventory list failed:', err);
      return { items: [], counts: {} };
    }
  }

  /** 记一次取用（复用闸）：次数 +1、刷新时刻；到次数上限即退役。 */
  markInventoryUse(id: number, simNow: number, maxUses: number): void {
    if (!this.db) return;
    try {
      this.db
        .prepare('UPDATE inventory_item SET used_count = used_count + 1, last_used_at_sim = ?, retired = CASE WHEN used_count + 1 >= ? THEN 1 ELSE retired END WHERE id = ?')
        .run(simNow, maxUses, id);
    } catch (err) {
      logger.error(`inventory mark use failed for #${id}:`, err);
    }
  }

  /** 话题退潮作废：按来源话题 id 整批退役（时事内容随话题生灭）。返回退役条数。 */
  retireInventoryByTopicId(sourceTopicId: number): number {
    if (!this.db) return 0;
    try {
      const r = this.db.prepare('UPDATE inventory_item SET retired = 1 WHERE source_topic_id = ? AND retired = 0').run(sourceTopicId);
      return r.changes;
    } catch {
      return 0;
    }
  }

  /** 防抖提交：距上次提交超过 persistence.moodDebounceMs（真实时间）才写盘。force=true 立即写。 */
  flush(entities: Entity[], simNow: number, force = false): void {
    if (!this.db || !this.upsertStmt) return;
    const realNow = Date.now();
    const debounceMs = this.tuning.get<number>('persistence.moodDebounceMs') ?? 30000;
    if (!force && realNow - this.lastFlushRealMs < debounceMs) return;
    this.lastFlushRealMs = realNow;
    try {
      const upsert = this.upsertStmt;
      const tx = this.db.transaction((rows: StateRow[]) => {
        for (const r of rows) upsert.run(r);
      });
      tx(entities.map((e) => this.toRow(e, realNow, simNow)));
    } catch (err) {
      logger.error('NPC state flush failed:', err);
    }
  }

  private toRow(e: Entity, realNow: number, simNow: number): StateRow {
    const blob: InnerBlob = {
      mood: e.mood,
      relationships: [...e.relationships.entries()],
      memory: e.memory,
      sceneSeen: [...e.sceneSeen.entries()],
      attention: e.attention,
      activity: e.activity,
      recentEvents: e.recentEvents,
      lastPostAt: e.flags.lastPostAt,
      lastBeefEndAt: e.flags.lastBeefEndAt,
      lastLifeRunAt: e.flags.lastLifeRunAt,
      lastSeenNotificationId: e.flags.lastSeenNotificationId,
      scheduleOverride: e.scheduleOverride,
      recentForms: e.recentForms,
    };
    return {
      user_id: e.profile.userId,
      saved_at_real_ms: realNow,
      saved_at_sim_ms: simNow,
      activity_state: e.activity.state,
      activity_entered_at: e.activity.enteredAt,
      synthetic_followers: Math.round(e.flags.syntheticFollowers),
      blob: JSON.stringify(blob),
    };
  }

  close(): void {
    if (this.db) {
      try { this.db.close(); } catch { /* ignore */ }
    }
    this.db = null;
    this.upsertStmt = null;
    this.selectStmt = null;
    this.metaGetStmt = null;
    this.metaPutStmt = null;
    this.worldId = null;
  }
}

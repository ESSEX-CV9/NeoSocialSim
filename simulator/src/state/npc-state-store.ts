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
  VariableChangeEntry,
} from '@socialsim/shared';
import type { TuningService } from '../tuning/tuning-service.js';
import type { Entity } from '../ecs/types.js';
import type { Activity, Edge, MemoryEntry, Mood, PostTopic, SceneSeen, ScheduleOverride } from './inner-state.js';
import type { AttentionTier } from '../systems/sm/attention.js';
import { applyGapMitigation } from '../systems/sm/maintain.js';
import { logger } from '../logger.js';

/**
 * 模拟器自有的"我们发的帖"的引擎注解（绝不进 world.db，分库原则）。
 * 真站帖没有 scene/mode/topic/birthSceneHeat 这些引擎内部概念，发帖时写这里、读帖时回贴。
 * injected_* 为计数注水的累计已注入量（只增收敛，写回 System 消费；见 counts-writeback.ts）。
 */
export interface SimPostMeta {
  postId: string;
  /** 作者 user id（灌水写回按此对上作者的粉丝盘子；旧行缺省 undefined 不注水）。 */
  authorId?: string;
  scene?: string;
  mode?: string;
  sentiment?: string;
  topic?: PostTopic;
  birthSceneHeat?: number;
  rootId?: string;
  /** 正文来源（模板 pool / 库存 inventory / 大模型 llm）。半 LLM 回帖路由要看父帖来源——罐头回复只应罐头帖。 */
  source?: 'pool' | 'llm' | 'inventory';
  /** 注意力档位（顶层帖才判：high/mid/low，L5-4 §5.1）。决定级联给它配几条回复、能否注水回复数。 */
  attentionTier?: AttentionTier;
  createdAtSim: number;
}

/** 灌水写回的候选顶层帖（root_id = post_id）：公式所需的最小字段 + 已注入累计。 */
export interface InflatablePost {
  postId: string;
  authorId: string;
  birthSceneHeat: number;
  createdAtSim: number;
  injectedLikes: number;
  injectedViews: number;
  injectedReposts: number;
  /** 已注入的回复数（§5.3，只高档串注）：显示回复数 = 真实回复 + 此值。 */
  injectedReplies: number;
  /** 注意力档位（回复数注水只对 high）。 */
  attentionTier?: AttentionTier;
  /** 帖子话题名（sim_post_meta.topic_json 的 scene）：折叠回复按它领同话题库存。无话题标记则缺省。 */
  topic?: string;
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
  /** 枚举参数当前值（docs/m5-enum-params.md §4；旧行缺省 {}，零迁移）。 */
  vars?: Record<string, string>;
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
  dm_to: string | null;
  status: string;
  created_at: number;
}

function rowToIntent(r: LifeIntentRow): LifeIntent {
  return {
    id: r.id,
    dueAt: r.due_at,
    note: r.note,
    ...(r.line_id !== null ? { lineId: r.line_id } : {}),
    ...(r.dm_to !== null && r.dm_to !== undefined ? { dmTo: r.dm_to } : {}),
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
  /** 内容语言（缺省 = 世界默认语言，入库存 null）。 */
  language?: string;
  /** 归属（v2 有主生成）：loose 必带（现造素描入库前已实体化）；package 角色表在 pkg 节点、根若绑定已有账号则冗余于此。 */
  ownerUserId?: string;
  ownerHandle?: string;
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
  language: string | null;
  owner_user_id: string | null;
  owner_handle: string | null;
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
    ...(r.language ? { language: r.language } : {}),
    ...(r.owner_user_id ? { ownerUserId: r.owner_user_id } : {}),
    ...(r.owner_handle ? { ownerHandle: r.owner_handle } : {}),
    ...(r.package_json ? { pkg: JSON.parse(r.package_json) as InventoryPackageNode } : {}),
    ...(r.source_topic_id != null ? { sourceTopicId: r.source_topic_id } : {}),
    createdAtSim: r.created_at_sim,
    usedCount: r.used_count,
    lastUsedAtSim: r.last_used_at_sim,
    retired: r.retired === 1,
  };
}

/** 打包树拍平后的一楼（发布顺序即数组序；parentIdx=-1 为根帖）。说话人生成时已绑定（v2 有主）。 */
export interface PublishPlanNode {
  text: string;
  stance: InventoryStance;
  genre?: string;
  parentIdx: number;
  /** 名单成员 handle（sim 实体或册内号）。 */
  speaker?: string;
  /** 现造当事人素描（发布到本楼时实体化为专属号）。 */
  newPersona?: { sketch: string };
  /** 楼主再发言（解析为根楼实际账号）。 */
  op?: boolean;
}

/** 已发布一楼的落点（null = 该楼被跳过，如无立场相容账号，连带子树跳过）。 */
export type PublishProgressEntry = { postId: string; userId: string } | null;

export interface PublishPlan {
  id: number;
  itemId: number;
  topic: string;
  state: 'active' | 'done' | 'aborted';
  nodes: PublishPlanNode[];
  progress: PublishProgressEntry[];
  nextAtSim: number;
  createdAtSim: number;
  /** 该打包的语言（整串同一语言，发布挑同语言账号）；缺省 = 世界默认。 */
  language?: string;
}

interface PublishPlanRow {
  id: number;
  item_id: number;
  topic: string;
  state: string;
  nodes_json: string;
  progress_json: string;
  next_at_sim: number;
  created_at_sim: number;
  language: string | null;
}

function rowToPublishPlan(r: PublishPlanRow): PublishPlan {
  return {
    id: r.id,
    itemId: r.item_id,
    topic: r.topic,
    state: r.state as PublishPlan['state'],
    nodes: JSON.parse(r.nodes_json) as PublishPlanNode[],
    progress: JSON.parse(r.progress_json) as PublishProgressEntry[],
    nextAtSim: r.next_at_sim,
    createdAtSim: r.created_at_sim,
    ...(r.language ? { language: r.language } : {}),
  };
}

/**
 * 推送级联的一条延迟反应（L5-4 §5.4）：一条顶层帖发出时按档位排若干条排队，引擎每 tick 到点点火派活。
 * 挂在 rootPostId 下、回复 parentPostId（根或更低楼），带话题（供挑合适账号+领库存）与档位（决定回复来源）。
 */
export interface CascadeReaction {
  id: number;
  rootPostId: string;
  parentPostId: string;
  topic?: string;
  tier: AttentionTier;
  depth: number;
  /** 只用模板（低档 / 深层楼中楼），不领 LLM 库存。 */
  poolOnly: boolean;
  nextAtSim: number;
  language?: string;
  /** 通用氛围反应（真人无话题帖的光环反应，aura-watcher）：无话题、挑任一 sim/氛围号发通用模板回复。 */
  generic?: boolean;
}

/** 入队一条反应（id/state 由库生成）。 */
export interface NewCascadeReaction {
  rootPostId: string;
  parentPostId: string;
  topic?: string;
  tier: AttentionTier;
  depth: number;
  poolOnly: boolean;
  nextAtSim: number;
  language?: string;
  generic?: boolean;
}

interface CascadeReactionRow {
  id: number;
  root_post_id: string;
  parent_post_id: string;
  topic: string | null;
  tier: string;
  depth: number;
  pool_only: number;
  next_at_sim: number;
  state: string;
  created_at_sim: number;
  language: string | null;
  generic: number;
}

function rowToCascadeReaction(r: CascadeReactionRow): CascadeReaction {
  return {
    id: r.id,
    rootPostId: r.root_post_id,
    parentPostId: r.parent_post_id,
    ...(r.topic ? { topic: r.topic } : {}),
    tier: r.tier as AttentionTier,
    depth: r.depth,
    poolOnly: r.pool_only !== 0,
    nextAtSim: r.next_at_sim,
    ...(r.language ? { language: r.language } : {}),
    ...(r.generic ? { generic: true } : {}),
  };
}

export class NpcStateStore {
  private db: Database.Database | null = null;
  private upsertStmt: Database.Statement | null = null;
  private selectStmt: Database.Statement | null = null;
  private metaGetStmt: Database.Statement | null = null;
  private metaPutStmt: Database.Statement | null = null;
  private metaInflatableStmt: Database.Statement | null = null;
  private metaInjectStmt: Database.Statement | null = null;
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
          injected_reposts INTEGER NOT NULL DEFAULT 0,
          injected_replies INTEGER NOT NULL DEFAULT 0,
          source TEXT,
          author_id TEXT,
          attention_tier TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_meta_inflatable ON sim_post_meta (created_at_sim);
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
          dm_to TEXT,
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
          retired INTEGER NOT NULL DEFAULT 0,
          language TEXT,
          owner_user_id TEXT,
          owner_handle TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_inventory_pick ON inventory_item (topic, shape, retired);
        CREATE INDEX IF NOT EXISTS idx_inventory_owner ON inventory_item (owner_user_id, retired);
        CREATE TABLE IF NOT EXISTS inventory_publish (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          item_id INTEGER NOT NULL,
          topic TEXT NOT NULL,
          state TEXT NOT NULL DEFAULT 'active',
          nodes_json TEXT NOT NULL,
          progress_json TEXT NOT NULL DEFAULT '[]',
          next_at_sim INTEGER NOT NULL,
          created_at_sim INTEGER NOT NULL,
          language TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_publish_active ON inventory_publish (state, next_at_sim);
        CREATE TABLE IF NOT EXISTS cascade_reaction (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          root_post_id TEXT NOT NULL,
          parent_post_id TEXT NOT NULL,
          topic TEXT,
          tier TEXT NOT NULL,
          depth INTEGER NOT NULL DEFAULT 0,
          pool_only INTEGER NOT NULL DEFAULT 0,
          next_at_sim INTEGER NOT NULL,
          state TEXT NOT NULL DEFAULT 'pending',
          created_at_sim INTEGER NOT NULL,
          language TEXT,
          generic INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_cascade_due ON cascade_reaction (state, next_at_sim);
        CREATE TABLE IF NOT EXISTS world_kv (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS scheduled_published (
          scheduled_id TEXT PRIMARY KEY,
          post_id TEXT NOT NULL,
          published_at_sim INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS var_change_log (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          handle TEXT NOT NULL,
          at_sim INTEGER NOT NULL,
          hand TEXT NOT NULL,
          key TEXT NOT NULL,
          before TEXT,
          after TEXT NOT NULL,
          note TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_var_log_handle ON var_change_log (handle, id);
      `);
      // v5：sim_post_meta 加 source 列（旧库 ALTER，新库建表已含）+ inventory_publish 打包发布进度表。
      if ((db.pragma('user_version', { simple: true }) as number) < 5) {
        const metaCols = db.pragma('table_info(sim_post_meta)') as Array<{ name: string }>;
        if (!metaCols.some((c) => c.name === 'source')) db.exec('ALTER TABLE sim_post_meta ADD COLUMN source TEXT');
        db.pragma('user_version = 5'); // v1=仅 npc_state；v2=+sim_post_meta；v3=+life_line/life_intent；v4=+inventory_item；v5=+meta.source/inventory_publish
      }
      // v6：sim_post_meta 加 author_id 列（灌水写回按作者对上粉丝盘子）。
      if ((db.pragma('user_version', { simple: true }) as number) < 6) {
        const metaCols = db.pragma('table_info(sim_post_meta)') as Array<{ name: string }>;
        if (!metaCols.some((c) => c.name === 'author_id')) db.exec('ALTER TABLE sim_post_meta ADD COLUMN author_id TEXT');
        db.exec('CREATE INDEX IF NOT EXISTS idx_meta_inflatable ON sim_post_meta (created_at_sim)');
        db.pragma('user_version = 6'); // v6=+meta.author_id（计数注水写回）
      }
      // v7：inventory_item / inventory_publish 加 language 列（库存语言→发布晚绑定挑同语言账号）。
      if ((db.pragma('user_version', { simple: true }) as number) < 7) {
        const invCols = db.pragma('table_info(inventory_item)') as Array<{ name: string }>;
        if (!invCols.some((c) => c.name === 'language')) db.exec('ALTER TABLE inventory_item ADD COLUMN language TEXT');
        const pubCols = db.pragma('table_info(inventory_publish)') as Array<{ name: string }>;
        if (!pubCols.some((c) => c.name === 'language')) db.exec('ALTER TABLE inventory_publish ADD COLUMN language TEXT');
        db.pragma('user_version = 7'); // v7=+inventory 语言列
      }
      // v8：sim_post_meta 加 attention_tier（注意力档位，L5-4 §5.1）+ injected_replies（回复数注水累计，§5.3）+ cascade_reaction 表（推送级联队列）。
      if ((db.pragma('user_version', { simple: true }) as number) < 8) {
        const metaCols = db.pragma('table_info(sim_post_meta)') as Array<{ name: string }>;
        if (!metaCols.some((c) => c.name === 'attention_tier')) db.exec('ALTER TABLE sim_post_meta ADD COLUMN attention_tier TEXT');
        if (!metaCols.some((c) => c.name === 'injected_replies')) db.exec('ALTER TABLE sim_post_meta ADD COLUMN injected_replies INTEGER NOT NULL DEFAULT 0');
        db.pragma('user_version = 8'); // v8=+meta.attention_tier/injected_replies +cascade_reaction
      }
      // v9：inventory_item 加归属列（v2 有主生成——条目生成时绑定说话人，发布只让主人发出）。
      // 旧行归属为 null = 无主旧数据，发布侧按作废处理（不回落无主发布，见 m5-content-production.md §3）。
      if ((db.pragma('user_version', { simple: true }) as number) < 9) {
        const invCols = db.pragma('table_info(inventory_item)') as Array<{ name: string }>;
        if (!invCols.some((c) => c.name === 'owner_user_id')) db.exec('ALTER TABLE inventory_item ADD COLUMN owner_user_id TEXT');
        if (!invCols.some((c) => c.name === 'owner_handle')) db.exec('ALTER TABLE inventory_item ADD COLUMN owner_handle TEXT');
        db.exec('CREATE INDEX IF NOT EXISTS idx_inventory_owner ON inventory_item (owner_user_id, retired)');
        db.pragma('user_version = 9'); // v9=+inventory 归属列
      }
      // v10：scheduled_published（排程帖已发账本，防重、重启安全）——表本身在上方建表块已建，此处仅记版本。
      if ((db.pragma('user_version', { simple: true }) as number) < 10) {
        db.pragma('user_version = 10'); // v10=+scheduled_published（时间轴排未来帖）
      }
      // v11：world_kv（世界级键值——剧情推演水位 / 话题衰减时间戳等单值状态）——表在上方建表块已建，此处仅记版本。
      if ((db.pragma('user_version', { simple: true }) as number) < 11) {
        db.pragma('user_version = 11'); // v11=+world_kv（剧情 agent / 话题生命周期）
      }
      // v12：life_intent 加 dm_to 列（私聊意向——到点开私聊回合而非发帖，m5-behavior-parity §4）。
      if ((db.pragma('user_version', { simple: true }) as number) < 12) {
        const intentCols = db.pragma('table_info(life_intent)') as Array<{ name: string }>;
        if (!intentCols.some((c) => c.name === 'dm_to')) db.exec('ALTER TABLE life_intent ADD COLUMN dm_to TEXT');
        db.pragma('user_version = 12'); // v12=+life_intent.dm_to（主动私聊意向）
      }
      // v13：cascade_reaction 加 generic 列（真人无话题帖的光环通用反应，aura-watcher）。旧行默认 0=既有话题反应不变。
      if ((db.pragma('user_version', { simple: true }) as number) < 13) {
        const casCols = db.pragma('table_info(cascade_reaction)') as Array<{ name: string }>;
        if (!casCols.some((c) => c.name === 'generic')) db.exec('ALTER TABLE cascade_reaction ADD COLUMN generic INTEGER NOT NULL DEFAULT 0');
        db.pragma('user_version = 13'); // v13=+cascade_reaction.generic（光环通用反应）
      }
      // v14：var_change_log（值变化流水，docs/m5-variable-cards.md §六）——表在上方建表块已建，此处仅记版本。
      if ((db.pragma('user_version', { simple: true }) as number) < 14) {
        db.pragma('user_version = 14'); // v14=+var_change_log（事件冲量/回写/手改/定义变更四只手的账）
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
        INSERT INTO sim_post_meta (post_id, scene, mode, sentiment, topic_json, birth_scene_heat, root_id, source, author_id, attention_tier, created_at_sim)
        VALUES (@post_id, @scene, @mode, @sentiment, @topic_json, @birth_scene_heat, @root_id, @source, @author_id, @attention_tier, @created_at_sim)
        ON CONFLICT(post_id) DO UPDATE SET
          scene = excluded.scene, mode = excluded.mode, sentiment = excluded.sentiment,
          topic_json = excluded.topic_json, birth_scene_heat = excluded.birth_scene_heat,
          root_id = excluded.root_id, source = excluded.source, author_id = excluded.author_id,
          attention_tier = excluded.attention_tier,
          created_at_sim = excluded.created_at_sim
      `);
      // 灌水写回：候选顶层帖（root_id = post_id）+ 只取活跃窗口内、有作者的帖。
      this.metaInflatableStmt = db.prepare(`
        SELECT post_id, author_id, birth_scene_heat, created_at_sim, injected_likes, injected_views, injected_reposts, injected_replies, attention_tier, topic_json
        FROM sim_post_meta
        WHERE author_id IS NOT NULL AND root_id = post_id AND created_at_sim >= @windowStart
        ORDER BY created_at_sim DESC
        LIMIT @limit
      `);
      this.metaInjectStmt = db.prepare(`
        UPDATE sim_post_meta SET injected_likes = @likes, injected_views = @views, injected_reposts = @reposts, injected_replies = @replies
        WHERE post_id = @post_id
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
      this.metaInflatableStmt = null;
      this.metaInjectStmt = null;
      this.worldId = null;
    }
  }

  /** 读某帖的引擎注解（我们自己发的帖才有）。 */
  getPostMeta(postId: string): SimPostMeta | undefined {
    if (!this.metaGetStmt) return undefined;
    try {
      const r = this.metaGetStmt.get(postId) as
        | { post_id: string; scene: string | null; mode: string | null; sentiment: string | null; topic_json: string | null; birth_scene_heat: number | null; root_id: string | null; source: string | null; author_id: string | null; attention_tier: string | null; created_at_sim: number }
        | undefined;
      if (!r) return undefined;
      const out: SimPostMeta = { postId: r.post_id, createdAtSim: r.created_at_sim };
      if (r.scene !== null) out.scene = r.scene;
      if (r.mode !== null) out.mode = r.mode;
      if (r.sentiment !== null) out.sentiment = r.sentiment;
      if (r.topic_json !== null) out.topic = JSON.parse(r.topic_json) as PostTopic;
      if (r.birth_scene_heat !== null) out.birthSceneHeat = r.birth_scene_heat;
      if (r.root_id !== null) out.rootId = r.root_id;
      if (r.source !== null) out.source = r.source as 'pool' | 'llm' | 'inventory';
      if (r.author_id !== null) out.authorId = r.author_id;
      if (r.attention_tier !== null) out.attentionTier = r.attention_tier as AttentionTier;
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
        source: meta.source ?? null,
        author_id: meta.authorId ?? null,
        attention_tier: meta.attentionTier ?? null,
        created_at_sim: meta.createdAtSim,
      });
    } catch (err) {
      logger.error(`sim_post_meta put failed for ${meta.postId}:`, err);
    }
  }

  /** 灌水写回：列活跃窗口内、有作者的顶层帖（root_id = post_id），供写回 System 逐帖算注水量。 */
  listInflatablePosts(windowStartSim: number, limit: number): InflatablePost[] {
    if (!this.metaInflatableStmt) return [];
    try {
      const rows = this.metaInflatableStmt.all({ windowStart: windowStartSim, limit }) as Array<{
        post_id: string; author_id: string; birth_scene_heat: number | null; created_at_sim: number;
        injected_likes: number; injected_views: number; injected_reposts: number; injected_replies: number; attention_tier: string | null;
        topic_json: string | null;
      }>;
      return rows.map((r) => {
        let topic: string | undefined;
        if (r.topic_json) {
          try {
            const t = JSON.parse(r.topic_json) as { scene?: string };
            if (typeof t.scene === 'string' && t.scene) topic = t.scene;
          } catch { /* 非法 JSON 当无话题 */ }
        }
        return {
          postId: r.post_id,
          authorId: r.author_id,
          birthSceneHeat: r.birth_scene_heat ?? 0,
          createdAtSim: r.created_at_sim,
          injectedLikes: r.injected_likes,
          injectedViews: r.injected_views,
          injectedReposts: r.injected_reposts,
          injectedReplies: r.injected_replies,
          ...(r.attention_tier ? { attentionTier: r.attention_tier as AttentionTier } : {}),
          ...(topic ? { topic } : {}),
        };
      });
    } catch (err) {
      logger.error('sim_post_meta listInflatable failed:', err);
      return [];
    }
  }

  /** 真人升档（§5.2）：把某帖注意力档位抬到 tier（只抬不降由调用方按 tierRank 保证；tier 列即去重闸）。 */
  upTierPost(postId: string, tier: AttentionTier): void {
    if (!this.db) return;
    try {
      this.db.prepare('UPDATE sim_post_meta SET attention_tier = ? WHERE post_id = ?').run(tier, postId);
    } catch (err) {
      logger.error(`sim_post_meta upTier failed for ${postId}:`, err);
    }
  }

  /** 灌水写回：绝对写入某帖的累计已注入量（只增收敛，由 System 保证单调）。replies=回复数注入累计（§5.3）。 */
  setInjectedCounts(postId: string, likes: number, views: number, reposts: number, replies: number): void {
    if (!this.metaInjectStmt) return;
    try {
      this.metaInjectStmt.run({ post_id: postId, likes: Math.round(likes), views: Math.round(views), reposts: Math.round(reposts), replies: Math.round(replies) });
    } catch (err) {
      logger.error(`sim_post_meta setInjected failed for ${postId}:`, err);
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
          INSERT INTO life_intent (user_id, id, due_at, note, line_id, dm_to, status, created_at)
          VALUES (@user_id, @id, @due_at, @note, @line_id, @dm_to, @status, @created_at)
          ON CONFLICT(user_id, id) DO UPDATE SET
            due_at = excluded.due_at, note = excluded.note, line_id = excluded.line_id, dm_to = excluded.dm_to, status = excluded.status
        `)
        .run({
          user_id: userId,
          id: intent.id,
          due_at: intent.dueAt,
          note: intent.note,
          line_id: intent.lineId ?? null,
          dm_to: intent.dmTo ?? null,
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
        e.activity = blob.activity;
        e.recentEvents = blob.recentEvents ?? [];
        e.scheduleOverride = blob.scheduleOverride ?? null;
        e.recentForms = blob.recentForms ?? [];
        e.vars = blob.vars ?? {};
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
        INSERT INTO inventory_item (kind, lifespan, topic, shape, stance, genre, text, package_json, source_topic_id, created_at_sim, language, owner_user_id, owner_handle)
        VALUES (@kind, @lifespan, @topic, @shape, @stance, @genre, @text, @package_json, @source_topic_id, @created_at_sim, @language, @owner_user_id, @owner_handle)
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
            language: it.language ?? null,
            owner_user_id: it.ownerUserId ?? null,
            owner_handle: it.ownerHandle ?? null,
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

  /** 消费一条（v2 条目一次性：同人同话发两遍必穿帮）——记取用时刻并即刻退役。 */
  consumeInventory(id: number, simNow: number): void {
    if (!this.db) return;
    try {
      this.db
        .prepare('UPDATE inventory_item SET used_count = used_count + 1, last_used_at_sim = ?, retired = 1 WHERE id = ?')
        .run(simNow, id);
    } catch (err) {
      logger.error(`inventory consume failed for #${id}:`, err);
    }
  }

  /**
   * 手动复活一条退役库存（编辑器「强制再次使用」）：退役→在役、重置复用闸（次数/时刻清零），
   * 并删掉它的发布进度记录（inventory_publish）——这样打包串会被 PackagePublisher 重新挑出来再发一遍。
   * 返回是否改到（条目存在且原为退役）。
   */
  reviveInventory(id: number): boolean {
    if (!this.db) return false;
    try {
      const r = this.db.prepare('UPDATE inventory_item SET retired = 0, used_count = 0, last_used_at_sim = 0 WHERE id = ?').run(id);
      this.db.prepare('DELETE FROM inventory_publish WHERE item_id = ?').run(id);
      return r.changes > 0;
    } catch (err) {
      logger.error(`inventory revive failed for #${id}:`, err);
      return false;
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

  /**
   * 可领取的松散条目（v2 条目一次性：未退役即未用过，used_count 恒 0）。
   * 挑哪条由调用方持 rng 决定，选定后调 consumeInventory 结账（单线程同步库，两步无竞态）。
   */
  listLeasableInventory(topic: string, shape: InventoryShape, stances: readonly InventoryStance[], language?: string): InventoryItemView[] {
    if (!this.db || !stances.length) return [];
    try {
      const marks = stances.map(() => '?').join(', ');
      // 语言门：给定 language 时只取同语言（或旧库 null 语言条目，向后兼容）；不给则不限语言。
      const langClause = language ? 'AND (language = ? OR language IS NULL)' : '';
      const langArgs = language ? [language] : [];
      const rows = this.db
        .prepare(`
          SELECT * FROM inventory_item
          WHERE kind = 'loose' AND topic = ? AND shape = ? AND retired = 0
            AND stance IN (${marks})
            ${langClause}
        `)
        .all(topic, shape, ...stances, ...langArgs) as InventoryRow[];
      return rows.map(rowToInventoryView);
    } catch (err) {
      logger.error('inventory leasable query failed:', err);
      return [];
    }
  }

  /** 某账号名下待发的顶层帖条目（主人执行拉取路径：pure_sim 状态机到点领自己的）。 */
  listOwnedStandalone(ownerUserId: string, limit = 50): InventoryItemView[] {
    if (!this.db) return [];
    try {
      const rows = this.db
        .prepare("SELECT * FROM inventory_item WHERE kind = 'loose' AND shape = 'standalone' AND retired = 0 AND owner_user_id = ? ORDER BY id ASC LIMIT ?")
        .all(ownerUserId, limit) as InventoryRow[];
      return rows.map(rowToInventoryView);
    } catch (err) {
      logger.error('inventory owned query failed:', err);
      return [];
    }
  }

  /** 全部有主待发的顶层帖条目（氛围主人发布器每 tick 扫；调用方按 owner 区分 sim/册内）。 */
  listUnpublishedOwnedStandalone(limit = 500): InventoryItemView[] {
    if (!this.db) return [];
    try {
      const rows = this.db
        .prepare("SELECT * FROM inventory_item WHERE kind = 'loose' AND shape = 'standalone' AND retired = 0 AND owner_user_id IS NOT NULL ORDER BY id ASC LIMIT ?")
        .all(limit) as InventoryRow[];
      return rows.map(rowToInventoryView);
    } catch (err) {
      logger.error('inventory unpublished query failed:', err);
      return [];
    }
  }

  // —— 打包发布进度（L5-3，设计 m5-content-production.md §3.5/§4：整串按楼层关系发布、错峰、进度持久化）——

  /** 还没建过发布计划的打包条目（未退役；建计划时即记取用退役，天然防重）。 */
  pickUnpublishedPackage(): InventoryItemView | null {
    if (!this.db) return null;
    try {
      const r = this.db
        .prepare("SELECT * FROM inventory_item WHERE kind = 'package' AND retired = 0 ORDER BY id ASC LIMIT 1")
        .get() as InventoryRow | undefined;
      return r ? rowToInventoryView(r) : null;
    } catch {
      return null;
    }
  }

  /** 建发布计划（nodes = 打包树拍平后的楼层序列）。language = 该打包语言（挑同语言账号）。返回计划 id；库不可用返回 null。 */
  createPublishPlan(itemId: number, topic: string, nodes: PublishPlanNode[], nextAtSim: number, simNow: number, language?: string): number | null {
    if (!this.db) return null;
    try {
      const r = this.db
        .prepare('INSERT INTO inventory_publish (item_id, topic, nodes_json, next_at_sim, created_at_sim, language) VALUES (?, ?, ?, ?, ?, ?)')
        .run(itemId, topic, JSON.stringify(nodes), nextAtSim, simNow, language ?? null);
      return Number(r.lastInsertRowid);
    } catch (err) {
      logger.error('publish plan create failed:', err);
      return null;
    }
  }

  /** 进行中的发布计划（按 next_at_sim 升序）。 */
  listActivePublishPlans(): PublishPlan[] {
    if (!this.db) return [];
    try {
      const rows = this.db
        .prepare("SELECT * FROM inventory_publish WHERE state = 'active' ORDER BY next_at_sim ASC")
        .all() as PublishPlanRow[];
      return rows.map(rowToPublishPlan);
    } catch {
      return [];
    }
  }

  /** 推进发布进度：progress 追加一格（或标 skipped），并更新下次发布时刻 / 完结状态。 */
  advancePublishPlan(id: number, progress: PublishProgressEntry[], nextAtSim: number, state: 'active' | 'done' | 'aborted'): void {
    if (!this.db) return;
    try {
      this.db
        .prepare('UPDATE inventory_publish SET progress_json = ?, next_at_sim = ?, state = ? WHERE id = ?')
        .run(JSON.stringify(progress), nextAtSim, state, id);
    } catch (err) {
      logger.error(`publish plan advance failed for #${id}:`, err);
    }
  }

  // —— 排程帖已发账本（时间轴排未来帖）：世界文件存"计划"，本表存"发过了"，防重、重启安全 ——

  /** 已发布过的排程帖 id 集（ScheduledPublisher 每 tick 据此跳过已发条目）。 */
  publishedScheduledIds(): Set<string> {
    if (!this.db) return new Set();
    try {
      const rows = this.db.prepare('SELECT scheduled_id FROM scheduled_published').all() as Array<{ scheduled_id: string }>;
      return new Set(rows.map((r) => r.scheduled_id));
    } catch {
      return new Set();
    }
  }

  /** 记一条排程帖已发出（scheduled_id → 真站 post id）。重复 id 忽略（幂等）。 */
  markScheduledPublished(scheduledId: string, postId: string, atSim: number): void {
    if (!this.db) return;
    try {
      this.db
        .prepare('INSERT OR IGNORE INTO scheduled_published (scheduled_id, post_id, published_at_sim) VALUES (?, ?, ?)')
        .run(scheduledId, postId, atSim);
    } catch (err) {
      logger.error(`mark scheduled published failed for ${scheduledId}:`, err);
    }
  }

  // —— 世界级键值（v11：剧情推演水位 / 话题衰减时间戳等单值状态）——

  getWorldKv(key: string): string | null {
    if (!this.db) return null;
    try {
      const row = this.db.prepare('SELECT value FROM world_kv WHERE key = ?').get(key) as { value: string } | undefined;
      return row?.value ?? null;
    } catch {
      return null;
    }
  }

  setWorldKv(key: string, value: string): void {
    if (!this.db) return;
    try {
      this.db.prepare('INSERT INTO world_kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
    } catch (err) {
      logger.error(`world_kv set failed for ${key}:`, err);
    }
  }

  // —— 推送级联队列（L5-4，设计 m5-content-production.md §5：注意力配给的延迟反应）——

  /** 批量入队若干条延迟反应（一条顶层帖发出/升档时排一批）。 */
  enqueueCascadeReactions(rows: NewCascadeReaction[]): void {
    if (!this.db || !rows.length) return;
    try {
      const stmt = this.db.prepare(`
        INSERT INTO cascade_reaction (root_post_id, parent_post_id, topic, tier, depth, pool_only, next_at_sim, created_at_sim, language, generic)
        VALUES (@root_post_id, @parent_post_id, @topic, @tier, @depth, @pool_only, @next_at_sim, @created_at_sim, @language, @generic)
      `);
      const tx = this.db.transaction((rs: NewCascadeReaction[]) => {
        for (const r of rs) {
          stmt.run({
            root_post_id: r.rootPostId,
            parent_post_id: r.parentPostId,
            topic: r.topic ?? null,
            tier: r.tier,
            depth: r.depth,
            pool_only: r.poolOnly ? 1 : 0,
            next_at_sim: r.nextAtSim,
            created_at_sim: r.nextAtSim,
            language: r.language ?? null,
            generic: r.generic ? 1 : 0,
          });
        }
      });
      tx(rows);
    } catch (err) {
      logger.error('cascade reaction enqueue failed:', err);
    }
  }

  /** 到点待点火的反应（pending 且 next_at_sim <= simNow），按到期先后。 */
  listDueCascadeReactions(simNow: number, limit: number): CascadeReaction[] {
    if (!this.db) return [];
    try {
      const rows = this.db
        .prepare("SELECT * FROM cascade_reaction WHERE state = 'pending' AND next_at_sim <= ? ORDER BY next_at_sim ASC LIMIT ?")
        .all(simNow, limit) as CascadeReactionRow[];
      return rows.map(rowToCascadeReaction);
    } catch {
      return [];
    }
  }

  /** 点火后标记结果（done=发出/aborted=父帖没了或凑不出账号）。 */
  advanceCascadeReaction(id: number, state: 'done' | 'aborted'): void {
    if (!this.db) return;
    try {
      this.db.prepare('UPDATE cascade_reaction SET state = ? WHERE id = ?').run(state, id);
    } catch (err) {
      logger.error(`cascade reaction advance failed for #${id}:`, err);
    }
  }

  /** 某条串已排/已发的反应条数（测试/观察用）。 */
  countCascadeReactions(rootPostId: string): number {
    if (!this.db) return 0;
    try {
      const r = this.db.prepare('SELECT COUNT(*) AS n FROM cascade_reaction WHERE root_post_id = ?').get(rootPostId) as { n: number };
      return r.n;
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
      this.drainVarLogs(entities);
    } catch (err) {
      logger.error('NPC state flush failed:', err);
    }
  }

  /** 排空实体的值变化流水缓冲 → var_change_log，并按每角色环形上限清旧（docs/m5-variable-cards.md §六）。 */
  private drainVarLogs(entities: Entity[]): void {
    if (!this.db) return;
    const dirty = entities.filter((e) => e.varLog.length > 0);
    if (!dirty.length) return;
    const cap = this.tuning.get<number>('vars.logCap') ?? 200;
    const insert = this.db.prepare(
      'INSERT INTO var_change_log (handle, at_sim, hand, key, before, after, note) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    const prune = this.db.prepare(
      'DELETE FROM var_change_log WHERE handle = ? AND id NOT IN (SELECT id FROM var_change_log WHERE handle = ? ORDER BY id DESC LIMIT ?)',
    );
    const tx = this.db.transaction((list: Entity[]) => {
      for (const e of list) {
        const handle = e.profile.handle;
        for (const entry of e.varLog) {
          insert.run(
            handle,
            entry.atSim,
            entry.hand,
            entry.key,
            entry.before === null ? null : String(entry.before),
            String(entry.after),
            entry.note ?? null,
          );
        }
        prune.run(handle, handle, cap);
        e.varLog = [];
      }
    });
    tx(dirty);
  }

  /** 某角色的值变化流水（新在前；key 给了只看该变量）。供控制口只读端点。 */
  listVarChanges(handle: string, key?: string, limit = 50): VariableChangeEntry[] {
    if (!this.db) return [];
    try {
      const rows = (key
        ? this.db.prepare('SELECT at_sim, hand, key, before, after, note FROM var_change_log WHERE handle = ? AND key = ? ORDER BY id DESC LIMIT ?').all(handle, key, limit)
        : this.db.prepare('SELECT at_sim, hand, key, before, after, note FROM var_change_log WHERE handle = ? ORDER BY id DESC LIMIT ?').all(handle, limit)
      ) as Array<{ at_sim: number; hand: string; key: string; before: string | null; after: string; note: string | null }>;
      return rows.map((r) => {
        const beforeNum = r.before === null ? null : Number(r.before);
        const afterNum = Number(r.after);
        return {
          atSim: r.at_sim,
          hand: r.hand as VariableChangeEntry['hand'],
          key: r.key,
          before: r.before === null ? null : Number.isNaN(beforeNum) ? r.before : beforeNum,
          after: Number.isNaN(afterNum) ? r.after : afterNum,
          ...(r.note ? { note: r.note } : {}),
        };
      });
    } catch (err) {
      logger.error('listVarChanges failed:', err);
      return [];
    }
  }

  private toRow(e: Entity, realNow: number, simNow: number): StateRow {
    const blob: InnerBlob = {
      mood: e.mood,
      relationships: [...e.relationships.entries()],
      memory: e.memory,
      sceneSeen: [...e.sceneSeen.entries()],
      activity: e.activity,
      recentEvents: e.recentEvents,
      lastPostAt: e.flags.lastPostAt,
      lastBeefEndAt: e.flags.lastBeefEndAt,
      lastLifeRunAt: e.flags.lastLifeRunAt,
      lastSeenNotificationId: e.flags.lastSeenNotificationId,
      scheduleOverride: e.scheduleOverride,
      recentForms: e.recentForms,
      vars: e.vars,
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
    this.metaInflatableStmt = null;
    this.metaInjectStmt = null;
    this.worldId = null;
  }
}

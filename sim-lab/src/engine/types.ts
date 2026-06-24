import type { NpcProfile, PersonaTraits, PoolShape } from '@socialsim/shared';
import type { ContentSpec } from '../agent-protocol';

/**
 * 状态机沙盒的运行时类型。这是验证的核心：把 docs/m5-npc-state-machine.md 的数值五层
 * （Mood / Relationship / Memory / Attention / Activity）落成实际跑得起来的数据结构。
 *
 * 装回 simulator 时，这些 runtime 态对应 npc-state.db 的行（mood/关系/记忆/activity）；
 * persona 是 alignment 派生的静态层；profile 是作者基线（已对齐 shared 的 NpcProfile）。
 */

/** Mood 五维。 */
export type MoodDim = 'energy' | 'valence' | 'volatility' | 'boredom' | 'confidence';
export type Mood = Record<MoodDim, number>;
export const MOOD_DIMS: readonly MoodDim[] = ['energy', 'valence', 'volatility', 'boredom', 'confidence'];

/** 关系边（A→B 的数值面）。叙事面（阶段化文本）属后续，本 MVP 只做数值面。 */
export interface Edge {
  affinity: number; // -100..100 好感
  salience: number; // 0..1 此人在认知里的占位
  lastInteractedAt: number; // sim time
}

/** 短记忆条目（只存事件 id/类型/时间，不存内容文本）。 */
export type MemoryEntry =
  | { type: 'liked_received'; from: number; postId: string; at: number }
  | { type: 'reply_received'; from: number; postId: string; sentiment: Sentiment; at: number }
  | { type: 'replied_to'; to: number; postId: string; at: number }
  | { type: 'own_post_dead'; postId: string; at: number };

/** 互动语气（驱动 mood 事件与关系增减）。 */
export type Sentiment = 'friendly' | 'hostile' | 'neutral';

/** 回复意图（粗粒度，映射到内容池 模式 维度）。 */
export type ReplyIntent = 'attack' | 'mock' | 'support' | 'earnest';

/**
 * 发帖档位（lab 本地概念，不进 shared 的 NpcProfile）：决定一个号发顶层帖的频率量级。
 * 真实世界发帖频率因账号类型差异巨大——KOL 高频、普通人 1–2 帖/天、潜水党几天一帖。
 * 档位→发帖速率（概率倍率 + 冷却）映射在 tuning.posting.archetypes。
 */
export type PostingArchetype = 'kol' | 'active' | 'regular' | 'lurker';

/** Activity FSM 状态。本 MVP 实现 Offline/Lurking/Browsing/Composing/InThread/Beefing 全套，
 *  Hyped/Tilted 为撕逼结算的轻量态（影响频率/语气，超时回 Lurking）。 */
export type ActivityState =
  | 'Offline'
  | 'Lurking'
  | 'Browsing'
  | 'Composing'
  | 'InThread'
  | 'Beefing'
  | 'Hyped'
  | 'Tilted';

export interface Activity {
  state: ActivityState;
  enteredAt: number; // sim time
  /** InThread/Beefing 盯的串根帖；Beefing 盯的对手。 */
  targetPostId?: string;
  targetUserId?: number;
}

/** 注意力指针：InThread/Beefing 时不为空，决定本 tick 看哪条串/盯谁。 */
export interface Attention {
  kind: 'post' | 'user';
  id: string;
  ttl: number; // sim time absolute
}

/** 一个被驱动 NPC 的完整运行时态。 */
export interface NpcRuntime {
  profile: NpcProfile;
  /** 站内身份：显示名（沙盒里简化，等于一个好认的名字）。 */
  displayName: string;
  /** alignment 派生的静态性格层（可被 profile.personaOverrides 覆盖）。 */
  persona: PersonaTraits;
  /** 发帖档位（KOL/活跃/普通/潜水）：决定顶层帖发帖频率量级。 */
  archetype: PostingArchetype;
  /**
   * 粉丝量：注水计数（曝光/赞/转）的主驱动——账号盘子有多大。
   * 起始值=演员表显式覆盖 ?? 档位默认区间内随机；模拟中被赞/被友好回复会动态涨粉。
   * 装回 simulator 时改取 world.db 的真实关注数。
   */
  followers: number;
  mood: Mood;
  /** 稀疏关系映射：仅交互过的人入表。 */
  relationships: Map<number, Edge>;
  memory: MemoryEntry[];
  /** 话题厌倦：最近撞见各场景(话题)几次（随时间衰减）。看多了→对该话题互动意愿下降、超阈值阴阳。 */
  sceneSeen: Map<string, { count: number; lastSeenAt: number }>;
  activity: Activity;
  attention: Attention | null;
  /** 上次发顶层帖的 sim time（发帖冷却用）。 */
  lastPostAt: number;
  /** 上次结束对线的 sim time（撕逼冷却，避免刚撕完又被点着、连环开战）。 */
  lastBeefEndAt: number;
  /** 本 NPC 已读过的帖子 id（浏览推进用）。 */
  seen: Set<string>;
  /** agent 驱动号：有一个 agent 回合正在跑（已入队/进行中），此间引擎不再为它入队、不替它行动。 */
  agentBusy: boolean;
}

/**
 * 帖子话题：发帖时定好这帖聊的具体东西（哪个主体 / 卖点 / 黑点），以「组件名 → 选定值」记录。
 * 回复继承父帖的 bindings，使回复绑定到同一批变量上——确定性阶段「读懂父帖」的实现方式。
 */
export interface PostTopic {
  scene: string;
  bindings: Record<string, string>;
}

/** 内存内的一条帖子（顶层帖 / 回复 / 引用）。 */
export interface LabPost {
  id: string;
  authorId: number;
  text: string;
  shape: PoolShape;
  createdAt: number; // sim time
  /** 回复挂的父帖 id。 */
  replyToId?: string;
  /** 串根帖 id（顶层帖 = 自身）。 */
  rootId: string;
  /** 内容场景：作品（如 原神）。 */
  scene?: string;
  /** 内容模式：挑衅/贬低/吹捧/正常讨论/灌水。 */
  mode?: string;
  /** 该帖语气（回复才有；驱动被回复者的 mood 事件）。 */
  sentiment?: Sentiment;
  /** 这帖聊的话题（顶层帖发帖时定，回复继承父帖的，使对话围绕同一对象/卖点/黑点）。 */
  topic?: PostTopic;
  /** 发帖时该场景的热度（注水的话题热度倍率用此值"出生即定"，使曝光只增不减、不随话题冷却回落）。 */
  birthSceneHeat?: number;
  /** 产出该帖的 NPC 当时所用池/语法（追溯，UI 显示「为什么」）。source 区分 LLM 成品帖 / 模板兜底。 */
  trace?: { poolId: string; grammar: string; intent?: ReplyIntent; source?: 'pool' | 'llm' };
  /** 收到的赞（互动者 id）。 */
  likedBy: Set<number>;
  /** 已有回复的 id。 */
  replyIds: string[];
  /** 已做过"死帖"判定（顶层帖过时零互动触发 ownPostDead 后置位，避免重复触发）。 */
  deadChecked?: boolean;
}

/**
 * 待生成内容的动作（half_llm）：状态机已决定要做什么，**先不建帖**，入队等 LLM 文本返回，
 * 再由 commit 真正建帖 + 触发连锁（text=null 表示 LLM 失败，commit 用确定性兜底文本建帖 = degrade）。
 */
export interface PendingContent {
  npcId: number;
  spec: ContentSpec;
  commit: (text: string | null) => void;
}

/** 引擎对外暴露的一次 tick 后世界快照（UI 订阅）。 */
export interface WorldSnapshot {
  simTime: number;
  tick: number;
  npcs: NpcRuntime[];
  posts: LabPost[];
  /** 本 tick 产生的事件日志（UI narrator 行）。 */
  log: string[];
}

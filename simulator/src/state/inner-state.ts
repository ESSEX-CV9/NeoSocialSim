/**
 * NPC 运行时内态类型（数值五层的 Mood / Relationship / Memory / Attention / Activity）。
 * 忠实移植自 sim-lab `engine/types.ts`，差别仅在：用户 id 在 simulator 侧一律为 string（sim-lab 用 number），
 * 故关系 map、记忆 from/to、Beefing 对手指针均用 string。
 *
 * 这些内态属模拟器独占的运行时态，落 per-world `npc-state.db`（不进 world.db，分库原则）。
 * 静态人设层（persona）已在 `entity.profile.persona`（由 alignment 派生）；profile 是作者基线。
 */

/** Mood 五维。 */
export type MoodDim = 'energy' | 'valence' | 'volatility' | 'boredom' | 'confidence';
export type Mood = Record<MoodDim, number>;
export const MOOD_DIMS: readonly MoodDim[] = ['energy', 'valence', 'volatility', 'boredom', 'confidence'];

/** 互动语气（驱动 mood 事件与关系增减）。 */
export type Sentiment = 'friendly' | 'hostile' | 'neutral';

/** 回复意图（粗粒度，映射到内容池 模式 维度）。行为层（Phase 2+）消费。 */
export type ReplyIntent = 'attack' | 'mock' | 'support' | 'earnest';

/** 关系边（A→B 的数值面）。叙事面（阶段化文本）属后续。 */
export interface Edge {
  affinity: number; // -100..100 好感
  salience: number; // 0..1 此人在认知里的占位
  lastInteractedAt: number; // sim time
}

/** 短记忆条目（只存事件 id/类型/时间，不存内容文本）。 */
export type MemoryEntry =
  | { type: 'liked_received'; from: string; postId: string; at: number }
  | { type: 'reply_received'; from: string; postId: string; sentiment: Sentiment; at: number }
  | { type: 'replied_to'; to: string; postId: string; at: number }
  | { type: 'own_post_dead'; postId: string; at: number };

/**
 * 发帖档位：决定一个号发顶层帖的频率量级。KOL 高频 / active 活跃 / regular 普通 / lurker 潜水。
 * 档位→发帖速率映射在 `activity.posting.archetypes`。
 */
export type PostingArchetype = 'kol' | 'active' | 'regular' | 'lurker';

/** Activity FSM 状态。 */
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
  /** InThread/Beefing 盯的串根帖。 */
  targetPostId?: string;
  /** Beefing 盯的对手 userId。 */
  targetUserId?: string;
}

/** 注意力指针：InThread/Beefing 时不为空，决定本 tick 看哪条串/盯谁。 */
export interface Attention {
  kind: 'post' | 'user';
  id: string;
  ttl: number; // sim time absolute
}

/** 话题厌倦计数项。 */
export interface SceneSeen {
  count: number;
  lastSeenAt: number;
}

/**
 * 帖子话题：发帖时定好这帖聊的具体东西（哪个主体/卖点/黑点），以「组件名 → 选定值」记录。
 * 回复继承父帖的 bindings，使对话围绕同一对象——确定性阶段「读懂父帖」的实现方式。
 */
export interface PostTopic {
  scene: string;
  bindings: Record<string, string>;
}

/**
 * 运行时标量与瞬态标记。lastPostAt/lastBeefEndAt/syntheticFollowers 持久化；
 * seen/agentBusy 为瞬态（浏览去重 / agent 占用），不持久、重建无害。
 */
export interface RuntimeFlags {
  /** 上次发顶层帖的 sim time（发帖冷却用）。 */
  lastPostAt: number;
  /** 上次结束对线的 sim time（撕逼冷却）。 */
  lastBeefEndAt: number;
  /** 合成涨粉叠加值（显示=真实关注数 + 此值；m5-design 计数注水/大V 体系）。 */
  syntheticFollowers: number;
  /** 本 NPC 已读过的帖子 id（浏览推进用，瞬态）。 */
  seen: Set<string>;
  /** 本 NPC 已赞过的帖子 id（避免重复赞；赞幂等故瞬态、重启重建无害）。 */
  liked: Set<string>;
  /** agent 驱动号：有一个 agent 回合正在跑（瞬态）。 */
  agentBusy: boolean;
}

export function emptyRuntimeFlags(): RuntimeFlags {
  return { lastPostAt: 0, lastBeefEndAt: 0, syntheticFollowers: 0, seen: new Set(), liked: new Set(), agentBusy: false };
}

export function initActivity(simTime: number): Activity {
  return { state: 'Offline', enteredAt: simTime };
}

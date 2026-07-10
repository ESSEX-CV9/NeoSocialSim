import type { StatusEvent } from '@socialsim/shared';

/**
 * NPC 运行时内态类型（数值五层的 Mood / Relationship / Memory / Attention / Activity）。
 * 忠实移植自 sim-lab `engine/types.ts`，差别仅在：用户 id 在 simulator 侧一律为 string（sim-lab 用 number），
 * 故关系 map、记忆 from/to、Beefing 对手指针均用 string。
 *
 * 这些内态属模拟器独占的运行时态，落 per-world `npc-state.db`（不进 world.db，分库原则）。
 * 静态人设层（persona）已在 `entity.profile.persona`（由 alignment 派生）；profile 是作者基线。
 */

/**
 * 参数池（一池数值，见 docs/llm-layer/m5-llm-statemachine-bridge.md §4）：以「参数名 → 当前值」记录。
 * 元信息（范围/类型/基线/衰减/公式/上行桥刻度）在通用参数注册表 data/global-config/params.json，
 * 由 ParamRegistry/param-engine 驱动；本类型只是值表。情绪五维是其内置种子成员，作者可往里加自定义参数
 * （如「恰饭压力」），无需改本类型——故是开放的字符串键表，而非写死五维。
 *
 * 字段名仍叫 `mood` 是为最小化散点改动（历史读法 entity.mood.valence 不变）；语义已是通用参数池。
 */
export type MoodDim = 'energy' | 'valence' | 'volatility' | 'boredom' | 'confidence';
/**
 * 通用参数值表（参数名 → 当前值）。情绪五维是内置种子成员（命名字段，便于类型安全的常用读取）；
 * 字符串索引让作者自定义参数（如「恰饭压力」）无需改本类型即可加入。引擎按注册表通用驱动、不写死五维，
 * 命名字段只是对最常用参数的类型便利。自定义参数经 `mood['名字']` 读取（类型 number | undefined，引擎已守空）。
 */
export interface Mood {
  energy: number;
  valence: number;
  volatility: number;
  boredom: number;
  confidence: number;
  [param: string]: number;
}
/** 情绪五维种子名（参数注册表的内置参数；自定义参数额外加在 params.json）。 */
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

/** 作息临时覆盖（生活线推演产出：赶工通宵/生病早睡）。到期回落派生曲线；持久化随内态 blob。 */
export interface ScheduleOverride {
  /** 24 个 0..1 的活跃强度（整条替换）。 */
  activeHours: number[];
  /** 到期模拟时刻（ms）。 */
  until: number;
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
 * 运行时标量与瞬态标记。lastPostAt/lastBeefEndAt/syntheticFollowers/lastLifeRunAt 持久化；
 * seen/agentBusy/lastStatusWritebackAt/pendingStatusEvents 为瞬态（不持久、重建无害）。
 */
export interface RuntimeFlags {
  /** 上次发顶层帖的 sim time（发帖冷却用）。 */
  lastPostAt: number;
  /** 上次生活线推演的 sim time（三节奏判定：每日/陈旧/gap；持久化）。 */
  lastLifeRunAt: number;
  /** 上次结束对线的 sim time（撕逼冷却）。 */
  lastBeefEndAt: number;
  /** 合成涨粉叠加值（显示=真实关注数 + 此值；m5-design 计数注水/大V 体系）。 */
  syntheticFollowers: number;
  /** 本 NPC 已读过的帖子 id（浏览推进用，瞬态）。 */
  seen: Set<string>;
  /** 本 NPC 已赞过的帖子 id（避免重复赞；赞幂等故瞬态、重启重建无害）。 */
  liked: Set<string>;
  /** 本 NPC 已转发过的帖子 id（避免重复转；服务端幂等开关故瞬态无害）。 */
  reposted: Set<string>;
  /** 我已关注的账号 id（会话建立时从服务端真值加载——服务端是唯一事实源；瞬态）。 */
  following: Set<string>;
  /** 当模拟日已主动关注次数（防一天关四十个；day=模拟日序号，瞬态）。 */
  followsToday: { day: number; count: number };
  /** agent 驱动号：有一个 agent 回合正在跑（瞬态）。 */
  agentBusy: boolean;
  /** 上次 Status 回写完成的 sim time（频率控制用，瞬态）。 */
  lastStatusWritebackAt: number;
  /** 上次事件唤起 RP 回合的 sim time（内容盲频率闸，瞬态）。 */
  lastRpReactAt: number;
  /** 积累的待回写事件（自己发的帖/回复 + 收到的互动；瞬态不持久化，每 tick 统一触发点打包给 Status agent）。 */
  pendingStatusEvents: StatusEvent[];
  /**
   * 送信员水位线：已扫描过的最大通知 id（引擎外互动经通知流送达，见 systems/inbound-mail.ts）。
   * -1 = 从未扫描（首扫只立水位不重放历史）；持久化——停机期间攒下的通知重启后照常送达。
   */
  lastSeenNotificationId: number;
}

export function emptyRuntimeFlags(): RuntimeFlags {
  return { lastPostAt: 0, lastLifeRunAt: 0, lastBeefEndAt: 0, syntheticFollowers: 0, seen: new Set(), liked: new Set(), reposted: new Set(), following: new Set(), followsToday: { day: -1, count: 0 }, agentBusy: false, lastStatusWritebackAt: 0, lastRpReactAt: 0, pendingStatusEvents: [], lastSeenNotificationId: -1 };
}

export function initActivity(simTime: number): Activity {
  return { state: 'Offline', enteredAt: simTime };
}

/**
 * ECS type definitions for the simulator.
 * Entity = a driven account, Components = data attached to it,
 * Systems = logic that operates on entities each tick.
 *
 * 数据归属（见 docs/m5-npc-model.md）：档案层（alignment / interests / factions / stances /
 * poolAffinities / chronotype）来自世界文件夹 npc-profiles.json；性格细项与行为参数由 alignment
 * 经 TuningService 派生（见 ecs/derive-npc.ts）；运行层情绪/关系/记忆属状态机层、暂以占位组件存。
 */

import type { DegradePolicy, DrivingMode, NpcProfile, PersonaTraits, StatusEvent, VariableChangeEntry } from '@socialsim/shared';
import type { Mood, Edge, MemoryEntry, SceneSeen, Activity, RuntimeFlags, PostingArchetype, ScheduleOverride } from '../state/inner-state.js';

export interface ProfileComponent {
  userId: string;
  handle: string;
  displayName: string;
  /** 账号默认驱动模式（账号类型）。选池准用门槛按此过滤，见 docs/m5-account-model.md。 */
  drivingMode: DrivingMode;
  /** 降级地板：LLM 资源不足时 degrade=退低档继续产出、silent=跳过本次（内容来源路由消费）。 */
  degradePolicy: DegradePolicy;
  /** 可选：内容语言代码（zh/en/ja/ko…）。设了则 LLM 提示词加"只用该语言发帖"一句。 */
  language?: string;
  /** 性格的根：善恶 / 秩序双轴。 */
  alignment: { lawfulness: number; morality: number };
  /** 由 alignment 派生（可被作者覆盖）的性格细项。 */
  persona: PersonaTraits;
  /** 发帖档位：决定发顶层帖的频率量级（KOL/活跃/普通/潜水）。缺省 regular。 */
  archetype: PostingArchetype;
  interests: string[];
  factions: string[];
  /** 初始关注名单（档案 follows：handle 列表）；会话建立时只补不删实体化，见 systems/sm/follow.ts。 */
  follows?: string[];
  /** 初始关系声明（handle→好感/熟悉度）；会话建立时只在边不存在时播种，见 systems/sm/follow.ts seedInitialRelations。 */
  initialRelations?: { handle: string; affinity: number; salience: number }[];
  /** 立场（争议轴 → 位置）；缺省由 factions 派生，状态机层消费。 */
  stances: Record<string, number>;
  /** 池亲和权重表（场景名/维度值 → 权重）；选池加权用。缺省走中性默认权重。 */
  poolAffinities?: Record<string, number>;
}

export interface ScheduleComponent {
  /** 24 个 0..1 的活跃强度（按小时）；0 = 该小时离线。 */
  activeHours: number[];
  nextActionAt: number;
}

/** 行为参数（由性格细项经 tuning.npc.derive 派生，可被 behaviorOverrides 覆盖）。 */
export interface BehaviorComponent {
  /** 平均每活跃日"发帖念头"次数（频率）。 */
  postsPerActiveDay: number;
  /** 每次念头真发出的概率（兑现率）。 */
  postRealizeProb: number;
  /** 撞到相关帖时各动作的基础反应倾向 0..1。 */
  reactLike: number;
  reactRepost: number;
  reactReply: number;
  /** 立场容忍（状态机层消费）。 */
  stanceTolerance: number;
}

export interface EmotionComponent {
  mood: 'neutral' | 'happy' | 'angry' | 'sad' | 'excited';
  intensity: number;
}

export interface TopicInterestComponent {
  topicWeights: Map<string, number>;
}

export interface AuthComponent {
  token: string;
  expiresAt: number;
}

export interface Entity {
  id: string;
  profile: ProfileComponent;
  schedule: ScheduleComponent;
  behavior: BehaviorComponent;
  emotion: EmotionComponent;
  topicInterest: TopicInterestComponent;
  auth?: AuthComponent;
  // --- 状态机运行时内态（Layer 4–5，落 npc-state.db；见 state/inner-state.ts）---
  /** 情绪五维（energy/valence/volatility/boredom/confidence）。 */
  mood: Mood;
  /** 稀疏关系映射：仅交互过的人入表（key = string userId）。 */
  relationships: Map<string, Edge>;
  /** 短记忆环形队列。 */
  memory: MemoryEntry[];
  /** 话题厌倦：各场景最近撞见次数（随时间衰减）。 */
  sceneSeen: Map<string, SceneSeen>;
  /** Activity FSM 当前态。 */
  activity: Activity;
  /** 近身事件流水（发生在自己身上的事，带原文，新在后）：喂 RP「近身事件」块，随内态持久化。 */
  recentEvents: StatusEvent[];
  /** 作息临时覆盖（生活线推演产出，到期回落派生曲线；随内态持久化）。 */
  scheduleOverride: ScheduleOverride | null;
  /** 半 LLM 近期发帖形态记录（新在后；形态抽样近期降权的数据源，随内态持久化）。 */
  recentForms: string[];
  /** 枚举参数当前值（参数稳定键 → 文本值；docs/m5-enum-params.md §4，随内态持久化零迁移）。 */
  vars: Record<string, string>;
  /**
   * 值变化流水待写缓冲（docs/m5-variable-cards.md §六）：事件冲量/回写/手改/定义变更四只手
   * 推入，NpcStateStore flush 时落 var_change_log 表并清空。瞬态，不进内态 blob。
   */
  varLog: VariableChangeEntry[];
  /** 运行时标量与瞬态标记（lastPostAt/合成涨粉持久化；seen/agentBusy 瞬态）。 */
  flags: RuntimeFlags;
}

export interface System {
  name: string;
  update(entities: Entity[], context: TickContext): Promise<void>;
}

export interface TickContext {
  simTime: number;
  tickNumber: number;
  deltaMs: number;
}

/** 模拟器启动配置：只含与世界无关的基础设施，不含任何特定世界的数据。
 *  worldId / 账号名单 / 内容池均随活动世界从世界文件夹加载，不写在这里。 */
export interface SimulatorConfig {
  apiBaseUrl: string;
  adminToken: string;
  tickIntervalMs: number;
  /** 世界数据根目录（基础设施配置，与具体世界无关）。决策轨迹库写在
   *  `${dataDir}/worlds/<id>/sim-trace.db`。默认 repoRoot/data，可经 SOCIALSIM_DATA_DIR 覆盖。 */
  dataDir: string;
  /** 决策轨迹实时推送 sink（基础设施配置）：编辑器后端 ingest 地址，空/缺失则仅本地落盘。 */
  traceSinkUrl?: string | undefined;
  /** 本地控制接口端口（基础设施配置）：仅绑 127.0.0.1，供编辑器后端代理预览等控制请求。 */
  controlPort: number;
}

/** 一个被驱动账号：登录态（string userId + displayName）+ 作者档案。组件由档案经 TuningService 派生。 */
export interface DrivenAccount {
  userId: string;
  displayName: string;
  profile: NpcProfile;
}

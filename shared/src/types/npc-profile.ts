/**
 * NPC 人设档案与账号驱动模型（见 docs/m5-npc-model.md、docs/m5-account-model.md、
 * docs/m5-npc-state-machine.md）。
 *
 * 账号"类型"即其**默认驱动模式**——运行时基线而非固定身份。真人账号 = 没有 npc 档案（铁墙，
 * 模拟器/GM 永不触碰），故"真人"不是档案里的取值；被驱动账号的档案 drivingMode 取以下之一。
 *
 * 文件 `data/worlds/<id>/npc-profiles.json` 的一条 = 一个被设计角色的驱动配置；文件为准、DB 为副本。
 * 氛围背景账号不进此档案（见 docs/m5-npc-model.md「氛围人口」）。
 */

/**
 * 账号驱动模式（命名预设，引擎内部展开为四条轴，见 docs/m5-account-model.md）。
 * - `pure_sim`（纯模拟器）：内容来自池组装、互动来自引擎、维护持久内态。确定性、零 LLM。
 * - `half_llm`（半 LLM）：内容由 LLM 生成、互动来自引擎、维护持久内态。**待 LLM 行为层接入**。
 * - `pure_llm`（纯 LLM）：内容与互动均由 LLM 产出、维护持久内态、退出确定性互动层。**待 LLM 行为层接入**。
 *
 * 确定性阶段只有 pure_sim 真正运转（吃内容池）；half_llm / pure_llm 的内容由 LLM 生成，本阶段不接、
 * 设计器暂不开放选择，但类型/schema 已为其留位。一次性氛围账号已退出档案，改由世界级氛围人口规格产。
 */
export type DrivingMode = 'pure_sim' | 'half_llm' | 'pure_llm';

/**
 * 降级地板（与四轴正交）：资源不足时的兜底策略。
 * - `degrade`（默认）：退到更低档（LLM → 池组装）继续产出，世界变平庸但不停转。
 * - `silent`：跳过本次动作、宁可不出现也不出 OOC（最常用于纯 LLM 核心 NPC）。
 */
export type DegradePolicy = 'degrade' | 'silent';

/** 驱动模式元数据：UI 列项、校验、引擎门槛都从这里取，不在各处散落字面量。 */
export interface DrivingModeMeta {
  key: DrivingMode;
  label: string;
  /** 是否消费内容池（确定性拼装）。 */
  consumesPools: boolean;
  /** 确定性阶段引擎能否真正驱动其发帖。half_llm / pure_llm 为 false（待 LLM 层）。 */
  deterministic: boolean;
  /** 是否维护持久内态（决定有无 npc-state.db 行）。 */
  persistentState: boolean;
}

export const DRIVING_MODES: readonly DrivingModeMeta[] = [
  { key: 'pure_sim', label: '纯模拟器', consumesPools: true, deterministic: true, persistentState: true },
  { key: 'half_llm', label: '半 LLM', consumesPools: false, deterministic: false, persistentState: true },
  { key: 'pure_llm', label: '纯 LLM', consumesPools: false, deterministic: false, persistentState: true },
];

/** 当前确定性阶段能真正运转（被模拟器驱动发帖）的驱动模式 = 吃内容池者。half_llm / pure_llm 待 LLM 行为层。 */
export const POOL_CONSUMING_MODES: readonly DrivingMode[] = DRIVING_MODES.filter((m) => m.consumesPools).map((m) => m.key);

/** 该驱动模式是否消费内容池（确定性拼装）。 */
export function consumesPools(mode: DrivingMode): boolean {
  return POOL_CONSUMING_MODES.includes(mode);
}

/**
 * 性格细项（8 维）。由 alignment 两轴经 `tuning.alignment.derive` 派生，作者可在
 * `NpcProfile.personaOverrides` 覆盖单项。各项 0–100，slangDensity 为 0–1。
 */
export interface PersonaTraits {
  combativeness: number;  // 易撕逼度
  partisanship: number;   // 站队倾向
  chaosSeeking: number;   // 找事倾向
  slangDensity: number;   // 黑话浓度（0–1）
  egoSize: number;        // 自我评价
  insecurity: number;     // 玻璃心
  socialNeed: number;     // 社交需求
  attentionSpan: number;  // 注意力跨度
}

/** 作息型：填活跃时段曲线的预设源。曲线在 `tuning.npc.chronotypeCurves`。 */
export type Chronotype = 'early' | 'balanced' | 'night';

/**
 * 发帖档位：决定一个号发顶层帖的频率量级（互动频率不受此限）。
 * kol 高频博主 / active 活跃 / regular 普通（1–2 帖/天）/ lurker 潜水（几天一帖、主点赞）。
 * 档位→发帖速率映射在 `tuning.sandbox.activity.posting.archetypes`；缺省按 `regular`。
 */
export type PostingArchetype = 'kol' | 'active' | 'regular' | 'lurker';

/**
 * 行为参数覆盖（可选精调）。不填则由性格细项经 `tuning.npc.derive` 派生。
 */
export interface NpcBehaviorOverrides {
  postsPerActiveDay?: number;  // 平均每活跃日"发帖念头"次数
  postRealizeProb?: number;    // 每次念头真发出的概率 0–1
  reactLike?: number;          // 撞到相关帖时点赞的基础倾向 0–1
  reactRepost?: number;
  reactReply?: number;
  stanceTolerance?: number;    // 立场差多大从趋同转无视/开怼 0–1
}

/**
 * NPC 人设档案（被设计角色的驱动配置）。作者只填少量旋钮，其余由性格定位派生、想精调再覆盖。
 * 运行层数值（情绪 / 关系 / 记忆）不在此档案，由引擎运行时维护。
 */
export interface NpcProfile {
  userId: number;
  handle: string;
  drivingMode: DrivingMode;
  degradePolicy: DegradePolicy;
  /** 性格的根：善恶（morality）/ 秩序（lawfulness）双轴，各 -100..100；其余性格细项由它派生。 */
  alignment: { lawfulness: number; morality: number };
  /** 可选：覆盖派生出的性格细项。 */
  personaOverrides?: Partial<PersonaTraits>;
  /** 关心的话题：选题与"帖子是否与我相关"判定用。 */
  interests: string[];
  /** 圈子/派系：选池资格 / 对家识别 / 站队同质性。 */
  factions: string[];
  /** 可选：争议轴上的位置 -1..1；缺省由 factions 派生（互动定向用，状态机层消费）。 */
  stances?: Record<string, number>;
  /** 池亲和权重表（池 id / 维度值 → 权重）：选池加权用。 */
  poolAffinities?: Record<string, number>;
  /** 作息型（填活跃曲线的预设源）。 */
  chronotype: Chronotype;
  /** 可选：发帖档位（顶层帖频率量级）。缺省按 `regular`。 */
  postingArchetype?: PostingArchetype;
  /** 可选：24 个 0..1 强度，覆盖作息型曲线（0 = 该小时离线）。 */
  activeHours?: number[];
  /** 可选：精调行为参数；不填全走派生。 */
  behaviorOverrides?: NpcBehaviorOverrides;
}

/**
 * 变量面板契约（设计 docs/m5-variable-cards.md）：作者眼里唯一的状态建模单元——
 * 一张卡 = 一个变量的 定义 + 每档话术，可属于全世界、指定名单或单个角色，角色可重写卡内容（一层）。
 * 编辑器写卡文件、模拟器读卡合成「每角色变量视图」，属跨进程契约故放 shared。
 * （旧 Param* 与 PersonaPromptConfig 家族已随迁移退役删除。）
 *
 * 文件落点（§八）：
 *  - 全局出厂卡 `data/global-config/variables/<key>.json`（一卡一文件，文件名=key，入 git）；
 *  - 世界卡     `data/worlds/<id>/variables/<key>.json`（自定义 + 对出厂卡的世界级重写=同 key 文件）；
 *  - 角色重写与私有卡 `data/worlds/<id>/npcs/<handle>/variables.json`（CharacterVariablesFile）；
 *  - 世界级补充说明 `variables/_extra.json`（{ extra: string }；下划线开头的文件不当卡解析）。
 */
import type { PersonaBand } from './persona.js';

/** 变量类型：cumulative=数值累积（有自存值、随时间/事件变）/ derived=数值派生（公式现算不持久）/ enum=文本档。 */
export type VariableKind = 'cumulative' | 'derived' | 'enum';

/**
 * 数值卡的自动变化方式：线性/缓动回归基线（速率每模拟分钟）、引擎专属动态（按名分派，
 * 出厂卡专用且只读——如精力扣血/无聊上涨）、不自动变。文本卡永远不自动变。
 */
export type VariableDecay =
  | { mode: 'linear'; ratePerSimMin: number }
  | { mode: 'ease'; ratePerSimMin: number }
  | { mode: 'builtin'; dynamic: string }
  | { mode: 'none' };

/**
 * 值的来源标签（§五）：runtime=随世界运行变化（值在角色运行池里）/ profile=从角色档案算出
 * （性格细项、立场双轴——话术随便改、值去档案改）/ relation=对某人（好感/熟悉度，每段关系一份）。
 * 作者自建卡一律 runtime（缺省）。
 */
export type VariableValueSource = 'runtime' | 'profile' | 'relation';

/**
 * 数值卡基线：常数 / 受限算式字符串（可 {引用} 数值卡与信号）/ 档案加权对象
 * （{"base":30,"socialNeed":0.7} = 底数 + Σ 性格细项×系数，出厂五维的既有形态）。
 * 文本卡的基线是初始值字符串（须在候选集内，freeText 放宽）。
 */
export type VariableBaseline = number | string | Record<string, number>;

/**
 * 一张变量面板（文件形态）。一卡一文件、文件名即 key；文件内 key 可省略（加载方按文件名回填），
 * 写了则必须与文件名一致。
 */
export interface VariableCard {
  /** 稳定键：公式引用与落盘用，创建后不可改。 */
  key?: string;
  /** 显示名（面板与公式书写可用），缺省 = key。 */
  displayName?: string;
  kind: VariableKind;
  /** 数值卡取值范围 [下限, 上限]，所有写入夹取到此区间。文本卡不用。 */
  range?: [number, number];
  /** 文本卡候选值闭集（回写只能从中选，除非 freeText）。 */
  values?: string[];
  /** 文本卡：true = 回写可自由填新文本（候选集仅作提示）。 */
  freeText?: boolean;
  /** 初始值 / 基线（也是数值卡自动回归的目标）。 */
  baseline?: VariableBaseline;
  /** 自动变化方式（仅数值累积卡）。 */
  decay?: VariableDecay;
  /** 受限算式：累积卡 = 每模拟分钟变化速率；派生卡 = 直接算出值。 */
  formula?: string;
  /** 允不允许回写 AI（Var agent）调它。 */
  llmAdjustable?: boolean;
  /** 数值卡幅度梯子：档名（小/中/大幅）→ 加减量。 */
  amplitudeLadder?: Record<string, number>;
  /** 数值卡状态档：档名（爆棚/扫地…）→ 直接拽到的值。 */
  stateAnchors?: Record<string, number>;
  /** 作者写给回写 AI 的更新规则，逐字进它的参数行。对所有 AI 可调卡开放（v2 起数值卡也有）。 */
  updateHint?: string;
  /**
   * 适用范围（仅世界卡）：'all' = 全体被驱动角色（缺省），或 handle 名单。
   * 全局出厂卡恒为全体（此字段忽略）；角色私有卡不需要（在谁的文件里就是谁的）。
   */
  appliesTo?: 'all' | string[];
  /**
   * 每档话术：数值卡按区间分档（min/max）、文本卡按值分档（value 全等）。
   * 哪一档没写话术哪一档等于不存在（铁律）。
   */
  bands?: PersonaBand[];
  /** 值的来源标签。出厂卡文件里写明；作者卡省略 = runtime。 */
  source?: VariableValueSource;
}

/**
 * 角色对世界卡/出厂卡的重写：字段级替换——给了哪个字段就用哪个字段的值，没给的沿用卡上原文。
 * 例外是话术档的合并粒度（§四）：文本卡的 bands 按值合并（重写里给了「工装围裙」档，
 * 卡上原有的「浴衣」档照常生效）；数值卡的 bands 整组替换（数值分档是一套连贯区间划分）。
 * key / kind / appliesTo / source 不可重写。
 */
export type VariableCardOverride = Partial<
  Omit<VariableCard, 'key' | 'kind' | 'appliesTo' | 'source'>
>;

/** 角色变量文件 `npcs/<handle>/variables.json`：对世界卡的重写 + 私有卡 + 角色级补充说明。 */
export interface CharacterVariablesFile {
  /** 世界卡/出厂卡的稳定键 → 重写内容。 */
  overrides?: Record<string, VariableCardOverride>;
  /** 私有卡：稳定键 → 完整卡（appliesTo 忽略）。 */
  cards?: Record<string, VariableCard>;
  /** 角色级补充说明（迁移自旧 persona-overrides[handle].extra；组装人设卡时角色级优先于世界级）。 */
  extra?: string;
}

/** 卡归属：某角色视角下这张卡的定义最终来自哪层。 */
export type VariableOrigin = 'global' | 'world' | 'override' | 'private';

/**
 * 合成后的一张生效卡（某角色的变量视图条目）：全局出厂卡 → 适用于她的世界卡 → 她的重写 → 她的私有卡
 * 逐层合成的最终形态，字段全部就位（引擎、回写 AI、话术命中、预览统一按此消费）。
 */
export interface ResolvedVariable {
  key: string;
  displayName: string;
  kind: VariableKind;
  /** 数值卡范围；文本卡为 [0,0] 占位。 */
  range: [number, number];
  values?: string[];
  freeText?: boolean;
  baseline?: VariableBaseline;
  /** 文本卡规范化后的初始值（baseline 合法则取之，否则 values[0]）。 */
  enumDefault?: string;
  decay: VariableDecay;
  formula?: string;
  llmAdjustable: boolean;
  amplitudeLadder?: Record<string, number>;
  stateAnchors?: Record<string, number>;
  updateHint?: string;
  bands: PersonaBand[];
  origin: VariableOrigin;
  source: VariableValueSource;
}

// ─── 值变化流水（§六）───

/**
 * 哪只手改的值：event=世界的事撞它（互动冲量）/ agent=Var 回写 / author=作者手改 /
 * definition=定义变更引发的值调整（如范围收紧夹回）。时间的连续演化（回归/公式）不记账。
 */
export type VariableChangeHand = 'event' | 'agent' | 'author' | 'definition';

/** 一条值变化流水。 */
export interface VariableChangeEntry {
  /** 模拟时间（unix 毫秒形态）。 */
  atSim: number;
  hand: VariableChangeHand;
  /** 变量稳定键。 */
  key: string;
  before: number | string | null;
  after: number | string;
  /** 一句备注（回写操作说明、事件种类等）。 */
  note?: string;
}

// ─── 控制口契约（编辑器 ↔ 模拟器，取代 npc-params.ts 的 Param* 响应）───

/** 一个运行时变量的现值与元信息（带来源标签与卡归属）。 */
export interface NpcVariableValue {
  key: string;
  displayName: string;
  /** 运行现值；未初始化为 null。文本卡为文本值。 */
  value: number | string | null;
  kind: VariableKind;
  range: [number, number];
  values?: string[];
  freeText?: boolean;
  llmAdjustable: boolean;
  updateHint?: string;
  origin: VariableOrigin;
  source: VariableValueSource;
}

/** `/npc-vars` 响应：该角色视图里的运行时变量（source='runtime'）+ 性格细项沿用 traits 面（数值页编辑档案覆盖用）。 */
export interface NpcVariablesResponse {
  handle: string;
  vars: NpcVariableValue[];
  /** 性格细项：纯双轴派生基线 + 含档案覆盖的生效值（形态同旧 NpcTraitValue）。 */
  traits: Array<{ key: string; base: number; effective: number }>;
}

export interface NpcVariableSetRequest {
  handle: string;
  key: string;
  /** 数值卡为数字；文本卡为文本值（须在候选集内，除非 freeText）。 */
  value: number | string;
}

export interface NpcVariableSetResponse {
  ok: boolean;
  /** 实际写入值（数值夹取到范围后）。 */
  value?: number | string;
  error?: string;
}

/** `/var-log` 响应：该角色某变量（或全部变量）的值变化流水，新的在前。 */
export interface NpcVariableLogResponse {
  handle: string;
  entries: VariableChangeEntry[];
}

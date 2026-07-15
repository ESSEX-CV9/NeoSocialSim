/**
 * 人设话术配置（作者资产）：把 NPC 的数值（alignment / traits / mood / 自定义参数）翻成"怎么演"的自然语言
 * 喂给 LLM（下行桥，设计 docs/llm-layer/m5-llm-statemachine-bridge.md §3.1）。引擎只按数值命中档，说出来的每句话都是
 * 作者写的；裸数字只给引擎、不给 LLM。这是编辑器↔模拟器的跨进程契约——编辑器面板编辑文件、模拟器读文件
 * 组装提示词，故类型放 shared。全局默认存 data/global-config/persona-prompt.json（入 git）+ 每 NPC 覆盖按
 * handle 存世界级 persona-overrides.json。
 */

/** 例帖体裁（固定枚举——将来按体裁选取例帖需要它机器可判）。 */
export type BandExampleGenre = '帖子' | '回复' | '引用' | '私信';

/** 结构化例帖：先说明什么场景/对什么人什么事，再给写出的内容——模型不用猜语境。 */
export interface BandExample {
  genre: BandExampleGenre;
  /** 场景 / 对象说明（如「对方发了条晒成绩的帖」）。 */
  ctx?: string;
  text: string;
}

/**
 * 例帖库行（npcs/<handle>/fewshot.json，设计 docs/llm-layer/m5-agent-prompt-defaults.md §3）：
 * 一行 = 一个体裁下的一个场景 + 该场景的例子列表。编辑器列表编辑器序列化写盘、模拟器全量渲染进
 * RP 提示词（按体裁分组、本次体裁组在前）。旧 fewshot.yaml（ctx 字段名）读入即映射为本形态。
 */
export interface NpcFewshotRow {
  genre: BandExampleGenre;
  /** 场景说明（渲染成 <example scene="…"> 属性；空=用体裁名）。 */
  scene?: string;
  examples: string[];
  /** 语言码（多语言角色留位；缺省=角色语言）。 */
  language?: string;
}

/**
 * 人设话术分档：数值命中此档（min≤值≤max，缺省边界不限）则激活一个**完整的角色刻画模块**。
 * 设计硬要求：模块要写满、写具体，**不得**写成一句话概括（一句话无表演价值）。结构由作者定、系统不限制，
 * 下列字段是推荐模板（行为指导 / 结构化例帖 / 语气·爱聊·底线），作者可经 extra 自由扩展。
 */
export interface PersonaBand {
  min?: number;
  max?: number;
  /** 枚举形态（docs/m5-enum-params.md §6）：当前文本值全等此值即命中；与 min/max 互斥（枚举参数没有数值区间）。 */
  value?: string;
  /** 档名（作者给这一档起的名，标尺与提示词标题用）。 */
  name?: string;
  /** 行为指导：此档下怎么说话、在乎什么、对何刺激如何反应、避开什么。写满写具体，非一句话。 */
  behavior: string;
  /** few-shot 例帖：此档专属的原声示例（结构化：体裁 + 场景 + 内容）。 */
  examples?: BandExample[];
  /** 语气（腔调）。 */
  tone?: string;
  /** 爱聊（偏好话题）。 */
  topics?: string;
  /** 底线 / 禁忌（不碰的内容）。 */
  taboo?: string;
  /** 作者自由扩展段（小标题 → 内容），系统不限制结构。 */
  extra?: Record<string, string>;
}

/** 人设话术配置：各组按维度名 → 分档表；extra 是每次都附的额外说明。 */
export interface PersonaPromptConfig {
  alignment: Record<string, PersonaBand[]>;
  traits: Record<string, PersonaBand[]>;
  mood: Record<string, PersonaBand[]>;
  /** 关系组（维度 v1 只有 affinity 好感）：全局层=「这个世界一般人对各好感档的人什么态度」，不指名任何人。 */
  rel?: Record<string, PersonaBand[]>;
  extra: string;
}

/** 单个 NPC 的人设话术覆盖（稀疏、逐字段）：只记被自定义的字段，其余回落全局默认。 */
export interface PersonaOverride {
  alignment?: Record<string, PersonaBand[]>;
  traits?: Record<string, PersonaBand[]>;
  mood?: Record<string, PersonaBand[]>;
  /** 关系组·角色层=「这个角色对任何人的处世方式」；对指定某人的专属档在 npcs/<handle>/relations/<对方>.json。 */
  rel?: Record<string, PersonaBand[]>;
  extra?: string;
}

/** 全部 NPC 的覆盖映射，按 handle 索引。 */
export type PersonaOverrides = Record<string, PersonaOverride>;

/** 给定数值命中第一条满足 min/max 的档，返回该档（模拟器组装提示词、编辑器实时提示共用）。 */
export function pickBand(value: number, bands: PersonaBand[] | undefined): PersonaBand | undefined {
  for (const b of bands ?? []) {
    if (b.value !== undefined) continue; // 枚举档不参与数值命中
    if (b.min !== undefined && value < b.min) continue;
    if (b.max !== undefined && value > b.max) continue;
    return b;
  }
  return undefined;
}

/** 枚举参数命中：当前文本值全等某档的 value 即命中；没写该值的档 = 不注入（静默）。 */
export function pickEnumBand(value: string, bands: PersonaBand[] | undefined): PersonaBand | undefined {
  return (bands ?? []).find((b) => b.value !== undefined && b.value === value);
}

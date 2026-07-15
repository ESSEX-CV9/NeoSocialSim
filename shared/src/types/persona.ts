/**
 * 人设话术分档与例帖（作者资产）：把角色的数值翻成"怎么演"的自然语言喂给 LLM。引擎只按数值命中档，
 * 说出来的每句话都是作者写的；裸数字只给引擎、不给 LLM。这是编辑器↔模拟器的跨进程契约，故类型放 shared。
 * 话术档（PersonaBand）随变量面板存放（variables.ts，docs/m5-variable-cards.md）；对指定某人的关系专属档
 * 仍存 npcs/<handle>/relations/<对方>.json（维度 → PersonaBand[]）。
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

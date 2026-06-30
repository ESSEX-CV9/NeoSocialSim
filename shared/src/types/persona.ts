/**
 * 人设话术配置（作者资产）：把 NPC 的数值（alignment / traits / mood / 自定义参数）翻成"怎么演"的自然语言
 * 喂给 LLM（下行桥，设计 docs/m5-llm-statemachine-bridge.md §3.1）。引擎只按数值命中档，说出来的每句话都是
 * 作者写的；裸数字只给引擎、不给 LLM。这是编辑器↔模拟器的跨进程契约——编辑器面板编辑文件、模拟器读文件
 * 组装提示词，故类型放 shared。全局默认存 data/global-config/persona-prompt.json（入 git）+ 每 NPC 覆盖按
 * handle 存世界级 persona-overrides.json。
 */

/**
 * 人设话术分档：数值命中此档（min≤值≤max，缺省边界不限）则激活一个**完整的角色刻画模块**。
 * 设计硬要求：模块要写满、写具体，**不得**写成一句话概括（一句话无表演价值）。结构由作者定、系统不限制，
 * 下列字段是推荐模板（行为指导 / 例帖 / 语气话题禁忌），作者可经 extra 自由扩展。
 */
export interface PersonaBand {
  min?: number;
  max?: number;
  /** 行为指导：此档下怎么说话、在乎什么、对何刺激如何反应、避开什么。写满写具体，非一句话。 */
  behavior: string;
  /** few-shot 例帖：此档专属的若干条原声示例帖。 */
  examples?: string[];
  /** 语气 / 话题 / 禁忌：此档的具体腔调、偏好话题、不碰的内容。 */
  toneTopicTaboo?: string;
  /** 作者自由扩展段（小标题 → 内容），系统不限制结构。 */
  extra?: Record<string, string>;
}

/** 人设话术配置：各组按维度名 → 分档表；extra 是每次都附的额外说明。 */
export interface PersonaPromptConfig {
  alignment: Record<string, PersonaBand[]>;
  traits: Record<string, PersonaBand[]>;
  mood: Record<string, PersonaBand[]>;
  extra: string;
}

/** 单个 NPC 的人设话术覆盖（稀疏、逐字段）：只记被自定义的字段，其余回落全局默认。 */
export interface PersonaOverride {
  alignment?: Record<string, PersonaBand[]>;
  traits?: Record<string, PersonaBand[]>;
  mood?: Record<string, PersonaBand[]>;
  extra?: string;
}

/** 全部 NPC 的覆盖映射，按 handle 索引。 */
export type PersonaOverrides = Record<string, PersonaOverride>;

/** 给定数值命中第一条满足 min/max 的档，返回该档（模拟器组装提示词、编辑器实时提示共用）。 */
export function pickBand(value: number, bands: PersonaBand[] | undefined): PersonaBand | undefined {
  for (const b of bands ?? []) {
    if (b.min !== undefined && value < b.min) continue;
    if (b.max !== undefined && value > b.max) continue;
    return b;
  }
  return undefined;
}

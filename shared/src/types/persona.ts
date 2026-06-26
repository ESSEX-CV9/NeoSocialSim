/**
 * 人设话术配置（作者资产）：把 NPC 的数值（alignment / traits / mood）翻成"怎么演"的自然语言喂给 LLM。
 * 引擎只按数值命中档，说出来的每句话都是作者写的；裸数字只给引擎、不给 LLM。
 * 这是编辑器↔模拟器的跨进程契约——编辑器面板编辑文件、模拟器读文件生成内容，故类型放 shared。
 * 全局默认存 data/global-config/persona-prompt.json（入 git）+ 每 NPC 覆盖按 handle 存世界级 persona-overrides.json。
 */

/** 人设话术分档：数值命中此档（min≤值≤max，缺省边界不限）则贡献 text。 */
export interface PersonaBand {
  min?: number;
  max?: number;
  text: string;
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

/**
 * 提示词预览契约（编辑器后端 ↔ 模拟器本地控制接口，见 docs/llm-layer/m5-editor-design.md §5）。
 *
 * 预览面板让作者在跑模拟前看到「角色的一堆参数怎么拼成喂给大模型的那段提示词」：拨参数滑块构造一个
 * 假想状态 → 模拟器用**真引擎**（下行桥组装器 buildPersonaPrompt）拼出提示词、逐块标来源 → 面板展示，
 * 并可「真跑一次」让 RP 就这段提示词生成内容。预览须用模拟器真引擎、不在编辑器自算副本，故类型放 shared。
 *
 * 本片（第一片）的下行桥分档维度只覆盖现有三组（alignment/traits/mood），尚未泛化到统一参数注册表的
 * 自定义参数——那属第三片（见 docs/llm-layer/m5-llm-layer-roadmap.md、docs/llm-layer/m5-editor-design.md §8）。
 */

/** 拼好提示词的逐块明细（供预览面板逐块显示并标注来源）。模拟器组装器与预览响应共用。 */
export interface PromptSection {
  title: string;
  /** 这段从哪来：基础人设（character.yaml）/ 某参数命中档 / few-shot / 任务。 */
  source: string;
  text: string;
}

/** 下行桥分档维度所属组：善恶秩序双轴 / 派生性格细项 / 运行时心情参数。 */
export type PersonaDimGroup = 'alignment' | 'traits' | 'mood';

/** 一个维度里的一档（供面板画分档标尺并高亮命中档）。min/max 缺省表示该侧不限；枚举维度用 value。 */
export interface PersonaDimBand {
  min?: number;
  max?: number;
  /** 枚举维度：此档对应的候选文本值。 */
  value?: string;
  /** 当前（假想）值是否命中此档。 */
  hit: boolean;
}

/** 一个可拨的下行桥维度：当前值 + 滑块范围 + 分档（用于标尺与命中高亮）。枚举维度拨杆是下拉（values）。 */
export interface PersonaDim {
  group: PersonaDimGroup;
  /** 稳定键（引擎键）。 */
  name: string;
  /** 中文显示名（面板显示用；缺省回落 name）。 */
  zh?: string;
  /** 当前（假想）值（枚举维度为文本值）。 */
  value: number | string;
  /** 滑块范围 [lo, hi]（枚举维度无意义，给 [0,0]）。 */
  range: [number, number];
  /** 枚举维度标记 + 候选值（面板画下拉）。 */
  kind?: 'enum';
  values?: string[];
  /** 该维度按顺序的分档；无下行桥配置档时为空数组。 */
  bands: PersonaDimBand[];
}

/**
 * 预览/真跑请求（编辑器后端 → 模拟器本地控制接口）。
 * overrides = 作者用滑块拨的假想参数值（维度名 → 值），覆盖在该角色当前态之上。
 */
export interface PromptPreviewRequest {
  /** 预览哪个角色（当前活动世界里被驱动的账号）。 */
  handle: string;
  /** 本次任务，缺省「发一条顶层帖」。 */
  task?: string;
  /** 假想参数值覆盖：维度名 → 值（如 { valence: -40, confidence: 80 }；枚举参数为文本值）。 */
  overrides?: Record<string, number | string>;
}

/** 预览响应：拼好的完整提示词 + 逐块明细 + 各可拨维度（滑块与标尺用）。 */
export interface PromptPreviewResponse {
  system: string;
  sections: PromptSection[];
  dims: PersonaDim[];
}

/** 真跑一次的响应：RP 就当前提示词写出的内容；不可用时给一句说明。 */
export interface PromptRunResponse {
  /** 写出的内容；失败/未接大模型为 null。 */
  text: string | null;
  /** text 为 null 时的说明（如「未配置大模型」）。 */
  message?: string;
}

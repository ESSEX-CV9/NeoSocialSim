import { TRAIT_NAMES, SIGNAL_NAMES } from '@socialsim/shared';
import { logger } from '../logger.js';

/**
 * 参数注册表：把 data/global-config/params.json（+ 世界级覆盖）解析成带元信息的参数清单。
 * 设计见 docs/llm-layer/m5-llm-statemachine-bridge.md §4。参数引擎（param-engine.ts）与下/上行桥按此驱动。
 *
 * 这是「每个被驱动 NPC 一份的标量参数」的元信息源（情绪五维 + 作者自定义）。
 * 关系好感是「每对关系一份」、结构不同，不在此表（仍由 relationship 组件承载）。
 */

/** 自衰减/动态方式：线性回归基线 / 缓动回归基线 / 内置专属动态（按名分派）/ 不自动变。 */
export type DecaySpec =
  | { mode: 'linear'; ratePerSimMin: number }
  | { mode: 'ease'; ratePerSimMin: number }
  | { mode: 'builtin'; dynamic: string }
  | { mode: 'none' };

export interface ParamMeta {
  /** 稳定键：落盘进文件与公式引用，创建后不可改。 */
  name: string;
  /** 显示名（中文，面板与公式书写用，可改）；缺省 = name。 */
  displayName: string;
  /** 取值范围 [lo, hi]，所有写入后夹取到此区间（枚举型无意义，为 [0,0] 占位）。 */
  range: [number, number];
  /** 累积型=有自存值、随时间/事件变；派生型=每 tick 由公式现算、不持久；枚举型=文本档（docs/m5-enum-params.md）。 */
  kind: 'cumulative' | 'derived' | 'enum';
  /** 基线：evalDerive 对象式规则（base+Σ系数×persona细项）、常数，或受限算式字符串（可 {引用} 其他参数/信号）。供 init 与 linear/ease 回归目标。 */
  baseline?: Record<string, number> | number | string;
  /** 自衰减/动态方式（仅累积型）。 */
  decay: DecaySpec;
  /** 作者公式（受限算式，见 tuning/expr.ts）：累积型=每模拟分钟变化速率；派生型=取值。 */
  formula?: string;
  /** 上行桥可否调（仅累积型 true 才接受 Status agent 操作）。 */
  llmAdjustable: boolean;
  /** 幅度梯子：上行桥把「小/中/大幅」增量翻成数值（作者/LLM 面向，故中文档名）。 */
  amplitudeLadder?: Record<string, number>;
  /** 状态档：上行桥把「爆棚/扫地」等极端档直接拽到某值。 */
  stateAnchors?: Record<string, number>;
  /** 枚举型：候选值闭集（回写只能从中选，除非 freeText）。 */
  values?: string[];
  /** 枚举型：初始值（缺省 = values[0]）。 */
  enumDefault?: string;
  /** 枚举型：true = 回写可自由填新文本（候选集仅作提示）。 */
  freeText?: boolean;
  /** 枚举型：作者写的更新规则，逐字进回写 agent 的可调参数行。 */
  updateHint?: string;
}

function asNumberPair(v: unknown, fallback: [number, number]): [number, number] {
  if (Array.isArray(v) && v.length === 2 && typeof v[0] === 'number' && typeof v[1] === 'number') {
    return [v[0], v[1]];
  }
  return fallback;
}

function parseDecay(v: unknown): DecaySpec {
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if (o.mode === 'linear' && typeof o.ratePerSimMin === 'number') return { mode: 'linear', ratePerSimMin: o.ratePerSimMin };
    if (o.mode === 'ease' && typeof o.ratePerSimMin === 'number') return { mode: 'ease', ratePerSimMin: o.ratePerSimMin };
    if (o.mode === 'builtin' && typeof o.dynamic === 'string') return { mode: 'builtin', dynamic: o.dynamic };
  }
  return { mode: 'none' };
}

/** 枚举型解析：候选值必给且非空，初始值须在候选集（freeText 放宽）；数值专属字段忽略并告警。 */
function parseEnumMeta(name: string, raw: Record<string, unknown>): ParamMeta | null {
  const values = Array.isArray(raw.values)
    ? [...new Set((raw.values as unknown[]).filter((v): v is string => typeof v === 'string' && !!v.trim()).map((v) => v.trim()))]
    : [];
  if (!values.length) {
    logger.warn(`ParamRegistry: 枚举参数 '${name}' 候选值为空，忽略该参数`);
    return null;
  }
  const freeText = raw.freeText === true;
  const rawDefault = typeof raw.baseline === 'string' ? raw.baseline.trim() : '';
  const enumDefault = rawDefault && (freeText || values.includes(rawDefault)) ? rawDefault : values[0]!;
  if (raw.formula || raw.decay || raw['幅度梯子'] || raw['状态档']) {
    logger.warn(`ParamRegistry: 枚举参数 '${name}' 带数值专属字段（formula/decay/档位），已忽略`);
  }
  return {
    name,
    displayName: typeof raw.displayName === 'string' && raw.displayName.trim() ? raw.displayName.trim() : name,
    range: [0, 0],
    kind: 'enum',
    decay: { mode: 'none' },
    llmAdjustable: raw.llmAdjustable === true,
    values,
    enumDefault,
    freeText,
    ...(typeof raw.updateHint === 'string' && raw.updateHint.trim() ? { updateHint: raw.updateHint.trim() } : {}),
  };
}

function parseMeta(name: string, raw: Record<string, unknown>): ParamMeta | null {
  if (raw.kind === 'enum') return parseEnumMeta(name, raw);
  const kind = raw.kind === 'derived' ? 'derived' : 'cumulative';
  const meta: ParamMeta = {
    name,
    displayName: typeof raw.displayName === 'string' && raw.displayName.trim() ? raw.displayName.trim() : name,
    range: asNumberPair(raw.range, [0, 100]),
    kind,
    decay: parseDecay(raw.decay),
    llmAdjustable: raw.llmAdjustable === true,
  };
  if (
    typeof raw.baseline === 'number' ||
    (typeof raw.baseline === 'string' && raw.baseline.trim()) ||
    (raw.baseline && typeof raw.baseline === 'object')
  ) {
    meta.baseline = raw.baseline as Record<string, number> | number | string;
  }
  if (typeof raw.formula === 'string' && raw.formula.trim()) meta.formula = raw.formula.trim();
  if (raw['幅度梯子'] && typeof raw['幅度梯子'] === 'object') meta.amplitudeLadder = raw['幅度梯子'] as Record<string, number>;
  if (raw['状态档'] && typeof raw['状态档'] === 'object') meta.stateAnchors = raw['状态档'] as Record<string, number>;
  // 派生型不持久、不接受 agent 操作、其值必须来自公式。
  if (meta.kind === 'derived') {
    meta.llmAdjustable = false;
    meta.decay = { mode: 'none' };
    if (!meta.formula) {
      logger.warn(`ParamRegistry: 派生型参数 '${name}' 缺 formula，将恒为 baseline/0`);
    }
  }
  return meta;
}

export class ParamRegistry {
  private metas: ParamMeta[] = [];
  private byName = new Map<string, ParamMeta>();

  /** 从 deep-merge 后的 `params` 对象（稳定键 → 元信息）构建。缺失/空 → 空注册表（引擎无参数可维护）。 */
  constructor(rawParams: Record<string, unknown> | undefined) {
    if (!rawParams || typeof rawParams !== 'object') return;
    for (const [name, raw] of Object.entries(rawParams)) {
      if (!raw || typeof raw !== 'object') continue;
      const meta = parseMeta(name, raw as Record<string, unknown>);
      if (meta) { this.metas.push(meta); this.byName.set(name, meta); }
    }
    // 公式引用规范化：{显示名} → {稳定键}。编辑器落盘已规范化，此处兜手编文件写中文名的情况；
    // 求值上下文只认稳定键。别名表 = 参数（键+显示名）+ 性格细项 + 计数信号。
    const alias = new Map<string, string>();
    for (const { key, zh } of [...TRAIT_NAMES, ...SIGNAL_NAMES]) { alias.set(key, key); alias.set(zh, key); }
    // 枚举参数不进别名表：公式引用枚举参数按未知引用对待（值是文本，进不了数值算式）。
    for (const m of this.metas) {
      if (m.kind === 'enum') continue;
      alias.set(m.name, m.name);
      alias.set(m.displayName, m.name);
    }
    const normalize = (expr: string): string =>
      expr.replace(/\{([^}]*)\}/g, (whole, t: string) => {
        const k = alias.get(t.trim());
        return k ? `{${k}}` : whole;
      });
    for (const m of this.metas) {
      if (m.formula) m.formula = normalize(m.formula);
      if (typeof m.baseline === 'string') m.baseline = normalize(m.baseline);
    }
  }

  list(): ParamMeta[] { return this.metas; }
  get(name: string): ParamMeta | undefined { return this.byName.get(name); }
  has(name: string): boolean { return this.byName.has(name); }
  names(): string[] { return this.metas.map((m) => m.name); }
  cumulative(): ParamMeta[] { return this.metas.filter((m) => m.kind === 'cumulative'); }
  derived(): ParamMeta[] { return this.metas.filter((m) => m.kind === 'derived'); }
  enums(): ParamMeta[] { return this.metas.filter((m) => m.kind === 'enum'); }
}

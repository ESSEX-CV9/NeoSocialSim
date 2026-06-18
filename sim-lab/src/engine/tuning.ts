import rawTuning from '../../tuning.json';

/**
 * 沙盒 TuningService（最小实现，对齐 simulator 的 TuningService 接口语义）：
 * `get(path)` 按点路径取值、`evalDerive(rule, ctx)` 求派生公式。
 * 沙盒里 tuning.json 是单文件静态导入；装回 simulator 时换成 defaults + 世界 override 的 deep-merge。
 * 所有系统经此取值，代码里不出现业务可调字面量（见 memory no-hardcoding-tuning-values）。
 */

export interface DeriveRule {
  base: number;
  [coefficientKey: string]: number;
}

const tuning = rawTuning as Record<string, unknown>;

/** 按点路径取值；缺失即抛（便于早暴露 tuning 键拼写错误）。 */
export function get<T>(path: string): T {
  let cur: unknown = tuning;
  for (const key of path.split('.')) {
    if (cur === null || typeof cur !== 'object' || !(key in (cur as Record<string, unknown>))) {
      throw new Error(`tuning 缺少键：${path}（断在 ${key}）`);
    }
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur as T;
}

/** 带默认值取值（沙盒便利）。 */
export function getOr<T>(path: string, fallback: T): T {
  try {
    return get<T>(path);
  } catch {
    return fallback;
  }
}

/**
 * 求派生公式：base + Σ 系数×ctx 变量。键名前缀 `abs` 表示取该变量绝对值（如 absMorality）。
 * 与 simulator TuningService.evalDerive 同语义。
 */
export function evalDerive(rule: DeriveRule, ctx: Record<string, number>): number {
  let out = rule.base;
  for (const [key, coeff] of Object.entries(rule)) {
    if (key === 'base') continue;
    let varName = key;
    let abs = false;
    if (key.startsWith('abs')) {
      abs = true;
      varName = key.charAt(3).toLowerCase() + key.slice(4);
    }
    const v = ctx[varName] ?? 0;
    out += coeff * (abs ? Math.abs(v) : v);
  }
  return out;
}

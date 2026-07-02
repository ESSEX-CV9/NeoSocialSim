import { TRAIT_NAMES, SIGNAL_NAMES, extractRefs } from '@socialsim/shared';

/** 公式引用的编辑器侧校验工具（与服务端 param-files 校验同一套 extractRefs，来自 shared）。 */

export interface RefEntry {
  zh: string;
  key: string;
}

/** 可引用集合 = 心情/自定义参数（名字+键）+ 性格细项 + 计数信号（关系参数禁入公式，不在此）。 */
export function buildKnownRefs(moodParams: RefEntry[]): RefEntry[] {
  const seen = new Set<string>();
  const out: RefEntry[] = [];
  for (const r of [...moodParams, ...TRAIT_NAMES, ...SIGNAL_NAMES]) {
    if (seen.has(r.zh)) continue;
    seen.add(r.zh);
    out.push({ zh: r.zh, key: r.key });
  }
  return out;
}

export interface ExprCheck {
  used: RefEntry[];
  unknown: { u: string; sug: string | null }[];
  bare: string[];
}

function suggest(u: string, known: RefEntry[]): string | null {
  let best: string | null = null;
  let score = 0;
  for (const r of known) {
    for (const k of [r.zh, r.key]) {
      let s = 0;
      for (const ch of u) if (k.includes(ch)) s++;
      s = s / Math.max(k.length, u.length);
      if (s > score) { score = s; best = r.zh; }
    }
  }
  return score >= 0.4 ? best : null;
}

/** 解析一条算式：{引用} 逐个对到已知集（名字或键都认），花括号外的裸标识符单独列出提醒。 */
export function checkExpr(text: string, known: RefEntry[]): ExprCheck {
  const { braced, bare } = extractRefs(text);
  const used: RefEntry[] = [];
  const unknown: { u: string; sug: string | null }[] = [];
  for (const t of braced) {
    const r = known.find((x) => x.zh === t || x.key === t);
    if (r) used.push(r);
    else unknown.push({ u: t, sug: suggest(t, known) });
  }
  return { used, unknown, bare };
}

/** 校验状态一行字（HTML 由组件渲染，这里给结构化结果拼装可读文案的辅助）。 */
export function exprOk(check: ExprCheck): boolean {
  return check.unknown.length === 0;
}

/** 变化公式的单位换算：面板选「每模拟天/小时」，落盘统一为每模拟分钟速率（包一层除法）。 */
export type RateUnit = '每模拟分钟' | '每模拟小时' | '每模拟天';

export function wrapRate(expr: string, unit: RateUnit): string {
  const e = expr.trim();
  if (!e) return '';
  if (unit === '每模拟小时') return `(${e}) / 60`;
  if (unit === '每模拟天') return `(${e}) / 1440`;
  return e;
}

/** 从落盘公式还原单位（识别面板自己包的 (…)/60、(…)/1440；手写公式一律按每分钟显示）。 */
export function unwrapRate(stored: string): { expr: string; unit: RateUnit } {
  const m = stored.trim().match(/^\((.*)\)\s*\/\s*(60|1440)$/s);
  if (m) return { expr: m[1]!, unit: m[2] === '60' ? '每模拟小时' : '每模拟天' };
  return { expr: stored, unit: '每模拟分钟' };
}

/** 性格细项的滑块范围（引擎 TRAIT_MAX 的编辑器侧镜像；黑话浓度 0~1，其余 0~100）。 */
export function traitRange(key: string): [number, number] {
  return key === 'slangDensity' ? [0, 1] : [0, 100];
}

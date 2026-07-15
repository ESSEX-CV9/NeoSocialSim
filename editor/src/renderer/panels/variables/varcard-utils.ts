import type { VariableCard, VariableKind, VariableOrigin, VariableValueSource } from '@socialsim/shared';
import { buildKnownRefs, type RefEntry } from '../bridge/expr-utils.js';

/** 变量面板编辑器共用小件：引用集、话术缺口计数、来源/归属人话标签。 */

export interface CardLite {
  key: string;
  displayName: string;
  kind: VariableKind;
  source: VariableValueSource;
}

/** 公式可引用集 = 全部「随世界运行变化」的数值卡（名字+键）+ 性格细项 + 计数信号。 */
export function buildVarKnownRefs(cards: CardLite[]): RefEntry[] {
  const numericRuntime = cards
    .filter((c) => (c.kind === 'cumulative' || c.kind === 'derived') && c.source === 'runtime')
    .map((c) => ({ zh: c.displayName, key: c.key }));
  return buildKnownRefs(numericRuntime);
}

/** 数值卡区间（文本卡返回占位 [0,0]）。 */
export function cardRange(card: VariableCard): [number, number] {
  const r = Array.isArray(card.range) ? card.range : [0, 100];
  return [r[0] ?? 0, r[1] ?? 100];
}

/**
 * 还有几档没写话术：
 *  - 文本卡 = 没有对应值签片（或该档 behavior 为空）的候选值个数；
 *  - 数值卡 = 没有任何分档时返回 -1（渲染成"还没写话术"），有分档返回 0。
 */
export function unwrittenBandCount(card: VariableCard): number {
  const bands = card.bands ?? [];
  if (card.kind === 'enum') {
    const values = card.values ?? [];
    const covered = new Set(bands.filter((b) => b.value !== undefined && b.behavior?.trim()).map((b) => b.value));
    return values.filter((v) => !covered.has(v)).length;
  }
  return bands.length ? 0 : -1;
}

export function originKey(origin: VariableOrigin): string {
  return `variables.origin.${origin}`;
}

export function sourceKey(source: VariableValueSource): string {
  return `variables.source.${source}`;
}

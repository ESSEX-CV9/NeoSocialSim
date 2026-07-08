/**
 * 公式/面板引用的「显示名 ↔ 稳定键」对照（设计见 docs/tmp-提示词系统问题清单.md 公式引用方案）。
 *
 * 公式里引用写 `{名字}` 或 `{ID}` 皆可，编辑器落盘规范化为 `{ID}`、显示时换回当前名字。
 * 参数的显示名在参数注册表（params.json 的 displayName）；性格细项与计数信号不是参数、
 * 显示名固定，登记在本表——编辑器校验与模拟器求值共用，故放 shared。
 * 名字与 ID 跨命名空间不得互撞（编辑器建参数时校验），保证 `{x}` 永远指代唯一。
 */

export interface NameRef {
  /** 稳定键：落盘进文件与公式，不可改。 */
  key: string;
  /** 显示名：面板与公式书写用，中文。 */
  zh: string;
}

/** 性格细项（persona traits，engine 派生自双轴、作者可覆盖）。 */
export const TRAIT_NAMES: NameRef[] = [
  { key: 'combativeness', zh: '好斗度' },
  { key: 'partisanship', zh: '站队倾向' },
  { key: 'chaosSeeking', zh: '找事倾向' },
  { key: 'slangDensity', zh: '黑话浓度' },
  { key: 'egoSize', zh: '自我评价' },
  { key: 'insecurity', zh: '玻璃心' },
  { key: 'socialNeed', zh: '社交需求' },
  { key: 'attentionSpan', zh: '耐心' },
];

/** 计数信号（世界里发生的事的读数，供作者公式引用；引擎每 tick 注入求值上下文）。 */
export const SIGNAL_NAMES: NameRef[] = [
  { key: 'recentReplies', zh: '最近被回复次数' },
  { key: 'ownPostLikes', zh: '自帖被赞数' },
  { key: 'minsSinceLastPost', zh: '距上帖模拟分钟' },
];

/** 善恶/秩序双轴（alignment，档案静态值）。 */
export const ALIGNMENT_NAMES: NameRef[] = [
  { key: 'lawfulness', zh: '守序度' },
  { key: 'morality', zh: '善恶度' },
];

/** 关系维度（按对象一人一份，禁入单角色公式）：好感=态度冷热、熟悉度=处了多深（引擎随互动累积/随时间衰减）。 */
export const REL_NAMES: NameRef[] = [
  { key: 'affinity', zh: '对某人好感' },
  { key: 'salience', zh: '对某人熟悉度' },
];

/** 关系维度的值域（下行桥命中档与面板标尺共用）。 */
export const REL_RANGES: Record<string, [number, number]> = {
  affinity: [-100, 100],
  salience: [0, 1],
};

/** 受限算式的白名单函数（求值器与引用抽取共用同一张表）。 */
export const EXPR_FUNCTIONS = ['min', 'max', 'abs', 'clamp', 'floor', 'ceil', 'round'] as const;

/**
 * 抽取一条公式里的引用（编辑器实时校验与后端「未知引用拒存」共用）：
 * braced = 花括号引用 {x} 的内容；bare = 花括号外的裸标识符（函数名除外，书写规范应为花括号引用）。
 */
export function extractRefs(expr: string): { braced: string[]; bare: string[] } {
  const fns = new Set<string>(EXPR_FUNCTIONS);
  const braced = [...new Set([...expr.matchAll(/\{([^}]*)\}/g)].map((m) => m[1]!.trim()).filter(Boolean))];
  const stripped = expr.replace(/\{[^}]*\}/g, ' ');
  const bare = [...new Set((stripped.match(/[A-Za-z_一-龥][A-Za-z0-9_一-龥]*/g) ?? []).filter((t) => !fns.has(t)))];
  return { braced, bare };
}

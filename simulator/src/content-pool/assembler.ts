import { POOL_DIM_SHAPE, type Fragment, type Grammar, type GrammarSlot, type LoadedPools, type Pool, type PoolShape, type PreviewSegment } from '@socialsim/shared';

/**
 * 内容组装引擎（1.2，零 LLM）：给定一个池，按其语法拼出一条文本。
 *
 * 流程：按权重选一套语法 → 逐槽判定是否出现（optional / prob）→ 取一个片段
 *   （**池级覆盖优先、退回共享组件库**）→ 解析内联占位符 `{key}` / `{key:variant}` → 拼接。
 * 注入 RNG（[0,1)）即可复现；给定同一种子，输出确定。
 *
 * 片段选择：alignment 软加权（说话人腔调）+ novelty 降权（窗口内用过的片段少复读，真值由调用方
 * 经 recentlyUsed 闭包提供）+ topic 过滤（声明了 `topics` 的片段只在当前话题命中时可选，
 * 在 fragmentsFor 源头一次生效——可填性判定/选组件/占位符全跟着走）。
 * 占位符的 faction variant 暂按基础组件名解析（faction 注册表未建，variant 限定先忽略）。
 */

/** 占位符递归解析的安全深度上限（防自引用/环导致无限展开；机制护栏，非业务可调值）。 */
const MAX_PLACEHOLDER_DEPTH = 6;
/** 单槽内片段重抽上限（占位符解析不到时丢弃该候选重抽；护栏）。 */
const MAX_FRAGMENT_TRIES = 12;
/** 中性默认：调用方未提供时用 0.5（业务可调值应由调用方从 tuning 取后注入）。 */
const NEUTRAL_PROB = 0.5;

export interface AssembleContext {
  /** 已加载的组件库 / 语法库（占位符与槽取片段都查这里）。 */
  pools: LoadedPools;
  /** 随机源 [0,1)；注入种子化 RNG 即可复现。 */
  rng: () => number;
  /** prob 表达式里的变量值（如 slangDensity）；表达式引用未知变量时用 exprVarDefault。 */
  vars?: Record<string, number> | undefined;
  /** prob 表达式未知变量的默认值（调用方从 tuning 取，缺省时 assembler 内部回退中性值）。 */
  exprVarDefault?: number | undefined;
  /** 标了 optional 但无 prob 的槽，出现概率（调用方从 tuning 取，缺省时回退中性值）。 */
  optionalProb?: number | undefined;
  /** 说话人 alignment 双轴；提供后按片段 preferredAlignment 加权选片段（缺省=等权，向后兼容）。 */
  speaker?: { lawfulness: number; morality: number } | undefined;
  /** alignment 匹配三档权重（调用方从 tuning.pools.alignmentMatchWeight 取）。 */
  alignmentWeights?: { match: number; neutral: number; mismatch: number } | undefined;
  /** 平均轴距 ≤ 此值算 match（缺省 35）。 */
  alignmentMatchWithin?: number | undefined;
  /** 平均轴距 ≥ 此值算 mismatch（缺省 75）。 */
  alignmentMismatchBeyond?: number | undefined;
  /** 当前话题/场景名：声明了 `topics` 的片段只在命中时可选；缺省=话题受限片段一律不可选。 */
  topic?: string | undefined;
  /** novelty 真值：某片段原文最近是否用过（窗口维护在调用方，如 WorldRuntime）。 */
  recentlyUsed?: ((fragText: string) => boolean) | undefined;
  /** 近期用过的片段权重乘数（调用方从 tuning.pools.noveltyPenalty 取）；缺省 1=不降权。 */
  noveltyPenalty?: number | undefined;
}

/**
 * 片段与说话人 alignment 的匹配权重：片段 preferredAlignment 与说话人双轴的平均距离落在
 * match / neutral / mismatch 三档。无说话人 / 无权重 / 片段无 preferredAlignment 时返回 1（等权）。
 * 这是「腔调由 alignment 加权」的落地（见 docs/m5-content-conflict-model），可选、向后兼容。
 */
function alignmentMatchFactor(frag: Fragment, ctx: AssembleContext): number {
  const sp = ctx.speaker;
  const w = ctx.alignmentWeights;
  const pa = frag.preferredAlignment;
  if (!sp || !w || !pa) return 1;
  let dist = 0;
  let n = 0;
  if (pa.lawfulness !== undefined) { dist += Math.abs(sp.lawfulness - pa.lawfulness); n++; }
  if (pa.morality !== undefined) { dist += Math.abs(sp.morality - pa.morality); n++; }
  if (n === 0) return w.neutral;
  const avg = dist / n;
  if (avg <= (ctx.alignmentMatchWithin ?? 35)) return w.match;
  if (avg >= (ctx.alignmentMismatchBeyond ?? 75)) return w.mismatch;
  return w.neutral;
}

/** 片段综合权重：alignment 匹配 × novelty（窗口内用过的乘 noveltyPenalty，治短时间复读）。 */
function fragWeight(frag: Fragment, ctx: AssembleContext): number {
  const novelty = ctx.noveltyPenalty !== undefined && ctx.recentlyUsed?.(frag.text) ? ctx.noveltyPenalty : 1;
  return alignmentMatchFactor(frag, ctx) * novelty;
}

/** 话题过滤：声明了 `topics` 的片段只在当前话题（ctx.topic）命中时可选。 */
function topicEligible(frags: Fragment[], ctx: AssembleContext): Fragment[] {
  return frags.filter((f) => !f.topics?.length || (ctx.topic !== undefined && f.topics.includes(ctx.topic)));
}

const SHAPES: readonly PoolShape[] = ['standalone', 'reply', 'quote'];

/** 池的形态（取自维度 POOL_DIM_SHAPE）；未声明或非法值返回 null（不可被任何动作选中）。 */
export function poolShape(pool: Pool): PoolShape | null {
  const s = pool.dimensions[POOL_DIM_SHAPE];
  return SHAPES.includes(s as PoolShape) ? (s as PoolShape) : null;
}

/** 按形态过滤池：顶层发帖只取 standalone、回复只取 reply、引用只取 quote（形态忠实，见 re-plan）。 */
export function poolsForShape(pools: Pool[], shape: PoolShape): Pool[] {
  return pools.filter((p) => poolShape(p) === shape);
}

/**
 * 形态过滤的组装入口：只在与 `shape` 匹配的池里选一个组装，杜绝错形态内容混入。
 * 本步（1.3）池选择为等权随机；按人设（factions / poolAffinities）选池属 1.4，将复用本过滤。
 */
export function assembleForShape(shape: PoolShape, ctx: AssembleContext): string | null {
  const matching = poolsForShape(ctx.pools.pools, shape);
  if (!matching.length) return null;
  const pool = matching[Math.floor(ctx.rng() * matching.length)]!;
  return assemble(pool, ctx);
}

/** mulberry32：32 位种子 PRNG，返回 [0,1) 的取数函数，供复现。 */
export function seededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 组装结果（轨迹用）：成文 + 所用语法名 + 各 present 槽所选片段原始 text（「所选模块」）。
 *  segments：覆盖语法**全部**槽位（按顺序），含未出现的槽及其原因（prob 概率落选 / excluded 被互斥），供预览器可视化。 */
export interface AssembleResult {
  text: string;
  grammar: string;
  fragments: string[];
  segments: PreviewSegment[];
}

/** 组装一条内容（只要成文）；无可用语法或必填槽无法填充时返回 null（调用方降级：跳过本次发帖）。 */
export function assemble(pool: Pool, ctx: AssembleContext): string | null {
  return assembleDetailed(pool, ctx)?.text ?? null;
}

/** 组装并返回追溯信息（语法 + 所选片段）；供 PostingSystem 吐 poolId / entryId 轨迹。 */
export function assembleDetailed(pool: Pool, ctx: AssembleContext): AssembleResult | null {
  const fragmentsFor = (name: string): Fragment[] => topicEligible(pool.fragments?.[name] ?? ctx.pools.components[name] ?? [], ctx);
  const exprVarDefault = ctx.exprVarDefault ?? NEUTRAL_PROB;
  const optionalProb = ctx.optionalProb ?? NEUTRAL_PROB;
  const slotFillable = (s: GrammarSlot): boolean => s.components.some((c) => fragmentsFor(c).length > 0);
  // 出现判定：prob 优先（数字/表达式），否则 optional 用 optionalProb，否则必出现。互斥组成员也走这套。
  const appears = (s: GrammarSlot): boolean =>
    s.prob !== undefined
      ? ctx.rng() < evalProb(s.prob, ctx.vars, exprVarDefault)
      : s.optional
        ? ctx.rng() < optionalProb
        : true;

  // 候选语法：存在于语法库、且每个必填槽可填、每个互斥组至少一个成员可填。
  const candidates = pool.grammars
    .map((g) => ({ ref: g.ref, weight: g.weight ?? 1, grammar: ctx.pools.grammars[g.ref] }))
    .filter((c) => c.grammar && c.weight > 0)
    .filter((c) => grammarViable(c.grammar!, slotFillable));
  if (!candidates.length) return null;

  const chosen = weightedPick(candidates, (c) => c.weight, ctx.rng);
  if (!chosen) return null;
  const slots = chosen.grammar!.slots;

  // 解互斥组：组内按槽位顺序，首个「可填 且 掷概率通过」的成为 winner（前者中了后者因互斥不出）；
  // 都没中则该组不出。例：夸赞70%+贬低100% → 70% 夸赞 / 30% 贬低；贬低改 50% 则有 15% 两者都不出。
  const groupRes = resolveGroups(slots, slotFillable, appears);

  const parts: string[] = [];
  const picked: string[] = [];
  const segments: PreviewSegment[] = [];
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i]!;
    const skippable = slot.group !== undefined || slot.optional === true || slot.prob !== undefined;

    // 决定本槽是否出现（互斥组成员的概率已在 resolveGroups 掷过，这里不再重掷）。
    let show: boolean;
    let skipStatus: 'prob' | 'excluded' = 'prob';
    if (slot.group !== undefined) {
      const r = groupRes.get(slot.group)!;
      show = r.winner === i;
      if (!show) skipStatus = r.failed.has(i) ? 'prob' : 'excluded'; // 掷过没中=概率落选；没掷=被互斥
    } else {
      show = appears(slot);
    }

    if (!show) {
      segments.push({ status: skipStatus, components: slot.components });
      continue;
    }

    // 槽内多选一：在可填组件里按权重挑一个。
    const comp = pickComponent(slot, fragmentsFor, ctx.rng);
    if (comp === null) {
      if (skippable) { segments.push({ status: 'prob', components: slot.components }); continue; }
      return null; // 必填槽填不上：整条作废
    }
    const slotPick = pickSlot(comp, fragmentsFor, ctx);
    if (slotPick === null) {
      if (skippable) { segments.push({ status: 'prob', components: slot.components }); continue; }
      return null;
    }
    parts.push(slotPick.text);
    picked.push(slotPick.raw);
    segments.push({ status: 'shown', components: slot.components, component: comp, text: slotPick.text });
  }

  const out = parts.join('').trim();
  if (!out.length) return null;
  return { text: out, grammar: chosen.ref, fragments: picked, segments };
}

/** 语法可行性：每个必填槽（非可选、无 prob、不在互斥组）可填，且每个互斥组至少一个成员可填。 */
function grammarViable(grammar: Grammar, slotFillable: (s: GrammarSlot) => boolean): boolean {
  const groups = new Set<string>();
  for (const s of grammar.slots) {
    if (s.group !== undefined) {
      groups.add(s.group);
      continue;
    }
    if (!s.optional && s.prob === undefined && !slotFillable(s)) return false;
  }
  for (const g of groups) {
    if (!grammar.slots.some((s) => s.group === g && slotFillable(s))) return false;
  }
  return true;
}

interface GroupResolution {
  /** 胜出槽下标（null = 组内都没中、该组不出）。 */
  winner: number | null;
  /** 掷过出现概率但没中的成员下标（= 概率落选；其余非 winner 成员为被互斥）。 */
  failed: Set<number>;
}

/** 互斥组顺序优先：组内按槽位顺序，首个「可填 且 掷概率通过」的成员胜出；更靠前的中了，靠后的不再掷（被互斥）；
 *  掷过没中的记为 failed（概率落选）。成员各自出现概率仍生效——全 100% 时退化为恰好出列在最前的那个。 */
function resolveGroups(
  slots: GrammarSlot[],
  slotFillable: (s: GrammarSlot) => boolean,
  appears: (s: GrammarSlot) => boolean,
): Map<string, GroupResolution> {
  const res = new Map<string, GroupResolution>();
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i]!;
    if (s.group === undefined) continue;
    let r = res.get(s.group);
    if (!r) { r = { winner: null, failed: new Set<number>() }; res.set(s.group, r); }
    if (r.winner !== null) continue; // 已有 winner：后续成员不掷（被互斥）
    if (!slotFillable(s)) continue; // 不可填：跳过（视为被互斥）
    if (appears(s)) r.winner = i;
    else r.failed.add(i);
  }
  return res;
}

/** 槽内多选一：在可填组件里按 weights 加权挑一个组件名；无可填则 null。 */
function pickComponent(slot: GrammarSlot, fragmentsFor: (name: string) => Fragment[], rng: () => number): string | null {
  const opts = slot.components
    .map((c, i) => ({ c, w: slot.weights?.[i] ?? 1 }))
    .filter((o) => fragmentsFor(o.c).length > 0);
  const pick = weightedPick(opts, (o) => o.w, rng);
  return pick ? pick.c : null;
}

/** 为某组件取一个片段并解析其占位符；返回 { raw 原始片段, text 解析后 }；候选解析不到则丢弃重抽，全失败返回 null。 */
function pickSlot(
  component: string,
  fragmentsFor: (name: string) => Fragment[],
  ctx: AssembleContext,
): { raw: string; text: string } | null {
  const frags = fragmentsFor(component);
  if (!frags.length) return null;
  for (let i = 0; i < MAX_FRAGMENT_TRIES; i++) {
    // 按说话人 alignment × novelty 对片段加权（无说话人/无 novelty 真值时退化为等权）。
    const frag = weightedPick(frags, (f) => fragWeight(f, ctx), ctx.rng) ?? frags[0]!;
    const resolved = resolvePlaceholders(frag.text, fragmentsFor, ctx, 0);
    if (resolved !== null) return { raw: frag.text, text: resolved };
  }
  return null;
}

/** 解析文本中的 `{key}` / `{key:variant}` 内联组件引用；任一解析不到返回 null（让调用方丢弃重抽）。 */
function resolvePlaceholders(
  text: string,
  fragmentsFor: (name: string) => Fragment[],
  ctx: AssembleContext,
  depth: number,
): string | null {
  if (!text.includes('{')) return text;
  if (depth >= MAX_PLACEHOLDER_DEPTH) return null;

  let failed = false;
  const out = text.replace(/\{([^}:]+)(?::[^}]+)?\}/g, (_m, keyRaw: string) => {
    if (failed) return '';
    const key = keyRaw.trim();
    const frags = fragmentsFor(key);
    if (!frags.length) {
      failed = true;
      return '';
    }
    // 内联占位符（含两级组装里嵌套的句子角色）也按 alignment × novelty 加权，使腔调与新鲜度落到实际句子上。
    const frag = weightedPick(frags, (f) => fragWeight(f, ctx), ctx.rng) ?? frags[0]!;
    const nested = resolvePlaceholders(frag.text, fragmentsFor, ctx, depth + 1);
    if (nested === null) {
      failed = true;
      return '';
    }
    return nested;
  });
  return failed ? null : out;
}

/** prob 取值：数字直用；字符串支持 `var` 或 `var * const`（var 取自 vars，缺省 varDefault）。 */
function evalProb(expr: number | string, vars: Record<string, number> | undefined, varDefault: number): number {
  if (typeof expr === 'number') return clamp01(expr);
  const s = expr.trim();
  const asNum = Number(s);
  if (Number.isFinite(asNum)) return clamp01(asNum);
  const m = s.match(/^([A-Za-z_]\w*)\s*(?:\*\s*([\d.]+))?$/);
  if (m) {
    const v = vars?.[m[1]!] ?? varDefault;
    const mult = m[2] ? Number(m[2]) : 1;
    return clamp01(v * mult);
  }
  return clamp01(varDefault);
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** 按权重抽一个；空数组返回 null。 */
export function weightedPick<T>(items: T[], weightOf: (t: T) => number, rng: () => number): T | null {
  if (!items.length) return null;
  const total = items.reduce((s, it) => s + Math.max(0, weightOf(it)), 0);
  if (total <= 0) return items[0]!;
  let roll = rng() * total;
  for (const it of items) {
    roll -= Math.max(0, weightOf(it));
    if (roll < 0) return it;
  }
  return items[items.length - 1]!;
}

import type { PersonaTraits, ResolvedVariable } from '@socialsim/shared';
import type { TuningService } from '../tuning/tuning-service.js';
import type { Entity } from '../ecs/types.js';
import type { Mood } from './inner-state.js';
import { evalExpr } from '../tuning/expr.js';
import { clamp, req } from '../systems/sm/util.js';

/**
 * 参数引擎（设计 docs/llm-layer/m5-llm-statemachine-bridge.md §4）：维护「一池数值」。
 *
 * 每 tick 固定更新顺序（§4.6）：
 *   ① 内置自衰减与动态（线性/缓动回归基线、energy/boredom 专属动态）
 *   ② 作者累积公式（受限算式给出每模拟分钟速率，× 流逝分钟数）
 *   ③ 上行桥的 Status agent 参数操作（不在每 tick maintain 里跑——互动回写时单独应用，见步骤 B）
 *   ④ 累积参数定值后，重算全部派生型
 * 循环安全：所有公式读「上一 tick 快照」、单遍求值、不迭代到收敛。
 * 结算后所有参数夹回声明范围。
 *
 * 情绪五维是注册表里的内置种子参数；作者自定义参数（如「恰饭压力」）跑在同一台引擎上、同样待遇。
 * energy/boredom 的专属动态搬到本模块（原在 mood.ts），以免 mood.ts ↔ param-engine 循环依赖。
 */

interface EnergyDyn {
  costPerMin: Record<string, number>;
  composeCost: number;
  replyCost: number;
  restRegenPerMin: number;
  tiredThreshold: number;
  wakeThreshold: number;
}

/** 把值夹到变量面板声明范围。 */
export function clampToRange(meta: Pick<ResolvedVariable, 'range'>, v: number): number {
  return clamp(v, meta.range[0], meta.range[1]);
}

/** 单个变量的基线：常数 / evalDerive 对象式规则（base+Σ系数×persona）/ 受限算式字符串（可 {引用}），夹到范围。 */
export function paramBaseline(meta: ResolvedVariable, ctx: Record<string, number>, tuning: TuningService): number {
  let raw: number;
  if (typeof meta.baseline === 'number') raw = meta.baseline;
  else if (typeof meta.baseline === 'string') raw = evalExpr(meta.baseline, ctx);
  else if (meta.baseline) raw = tuning.evalDerive(meta.baseline, ctx);
  else raw = 0;
  return clampToRange(meta, raw);
}

/**
 * 计数信号（设计 §4.4：作者公式可读「世界里发生的事」的读数）。每 tick 注入公式求值上下文，
 * 稳定键见 shared SIGNAL_NAMES。"最近"窗口 = 记忆组件的 TTL 窗口（条目自然过期）。
 * 从未发过帖时 minsSinceLastPost 取封顶值（避免天文数字炸公式），封顶在 tuning `signals.minsSinceLastPostCap`。
 */
export function signalCtx(entity: Entity, simNow: number, tuning: TuningService): Record<string, number> {
  let recentReplies = 0;
  let ownPostLikes = 0;
  for (const m of entity.memory) {
    if (m.type === 'reply_received') recentReplies++;
    else if (m.type === 'liked_received') ownPostLikes++;
  }
  const cap = req<number>(tuning, 'signals.minsSinceLastPostCap');
  const mins = entity.flags.lastPostAt > 0 ? (simNow - entity.flags.lastPostAt) / 60_000 : cap;
  return { recentReplies, ownPostLikes, minsSinceLastPost: Math.min(cap, Math.max(0, mins)) };
}

/**
 * 全部累积型变量的基线表（供 init、energy 回血上限、content.ts 等读「相对基线」用）。
 * 按该角色的变量视图构建（运行时含情绪五维出厂卡），故安全 cast 为 Mood。
 */
export function moodBaseline(handle: string, persona: PersonaTraits, tuning: TuningService): Mood {
  const ctx = persona as unknown as Record<string, number>;
  const out: Record<string, number> = {};
  for (const meta of tuning.viewFor(handle).cumulative()) out[meta.key] = paramBaseline(meta, ctx, tuning);
  return out as Mood;
}

/** 新 NPC 的初始变量池：累积型=基线；派生型=按公式从基线现算。 */
export function initParams(handle: string, persona: PersonaTraits, tuning: TuningService): Mood {
  const view = tuning.viewFor(handle);
  const personaCtx = persona as unknown as Record<string, number>;
  const out: Record<string, number> = {};
  for (const meta of view.cumulative()) out[meta.key] = paramBaseline(meta, personaCtx, tuning);
  for (const meta of view.derived()) {
    out[meta.key] = meta.formula
      ? clampToRange(meta, evalExpr(meta.formula, { ...out, ...personaCtx }))
      : clampToRange(meta, 0);
  }
  return out as Mood;
}

/** 精力动态：活动状态按 costPerMin 扣、休息态回血到基线。 */
export function applyEnergyDynamics(entity: Entity, simMinutes: number, tuning: TuningService): void {
  const dyn = req<EnergyDyn>(tuning, 'mood.energy');
  const cost = dyn.costPerMin[entity.activity.state];
  if (cost !== undefined) {
    entity.mood.energy = Math.max(0, (entity.mood.energy ?? 0) - cost * simMinutes);
  } else {
    const cap = moodBaseline(entity.profile.handle, entity.profile.persona, tuning).energy ?? 100;
    entity.mood.energy = Math.min(cap, (entity.mood.energy ?? 0) + dyn.restRegenPerMin * simMinutes);
  }
}

/** 无聊动态：在线时随时间涨（耐心高涨得慢）。Offline 不涨。 */
export function applyBoredomDynamics(entity: Entity, simMinutes: number, tuning: TuningService): void {
  if (entity.activity.state === 'Offline') return;
  const dyn = req<{ gainPerMin: number; attentionSpanDamp: number }>(tuning, 'mood.boredom');
  const damp = Math.max(0, 1 - entity.profile.persona.attentionSpan * dyn.attentionSpanDamp);
  entity.mood.boredom = Math.min(100, (entity.mood.boredom ?? 0) + dyn.gainPerMin * damp * simMinutes);
}

/** 线性向 target 回归 step 的量（不越过 target）。 */
function regressLinear(cur: number, target: number, step: number): number {
  if (cur > target) return Math.max(target, cur - step);
  if (cur < target) return Math.min(target, cur + step);
  return cur;
}

/**
 * 跑一段 simMinutes 的参数演化（步骤 ①②④ + 夹取）。每 tick 的 maintain 与启动 gap 折算共用此函数。
 * 上行桥的 agent 操作（步骤 ③）不在此——它在互动回写时机单独应用（见步骤 B 的 up-bridge）。
 * 公式求值上下文 = 上一拍参数快照 + persona 细项 + 计数信号（simNow 供信号计算）。
 */
export function tickParams(entity: Entity, simMinutes: number, tuning: TuningService, simNow: number): void {
  const view = tuning.viewFor(entity.profile.handle);
  const personaCtx = entity.profile.persona as unknown as Record<string, number>;
  const signals = signalCtx(entity, simNow, tuning);

  // 缺省补齐：blob 里没有的变量（如世界新增的卡）按基线补入（§七调和：新卡按初始值补）。
  for (const meta of view.cumulative()) {
    if (typeof entity.mood[meta.key] !== 'number') {
      entity.mood[meta.key] = paramBaseline(meta, { ...personaCtx, ...signals }, tuning);
    }
  }
  // 文本卡缺省补齐（文本池；无衰减无公式，每 tick 只补缺不动值——变更全来自回写/手改）。
  for (const meta of view.enums()) {
    if (typeof entity.vars[meta.key] !== 'string') entity.vars[meta.key] = meta.enumDefault ?? meta.values?.[0] ?? '';
  }

  const snapshot: Mood = { ...entity.mood };
  const exprCtx: Record<string, number> = { ...snapshot, ...personaCtx, ...signals };

  // ① 内置自衰减与动态（基线目标读快照上下文，与单遍原则一致）
  for (const meta of view.cumulative()) {
    const d = meta.decay;
    if (d.mode === 'linear') {
      const target = paramBaseline(meta, exprCtx, tuning);
      entity.mood[meta.key] = regressLinear(entity.mood[meta.key]!, target, d.ratePerSimMin * simMinutes);
    } else if (d.mode === 'ease') {
      const target = paramBaseline(meta, exprCtx, tuning);
      const cur = entity.mood[meta.key]!;
      entity.mood[meta.key] = cur + (target - cur) * Math.min(1, d.ratePerSimMin * simMinutes);
    } else if (d.mode === 'builtin') {
      if (d.dynamic === 'energy') applyEnergyDynamics(entity, simMinutes, tuning);
      else if (d.dynamic === 'boredom') applyBoredomDynamics(entity, simMinutes, tuning);
    }
  }

  // ② 作者累积公式（速率/每模拟分钟，读上一 tick 快照 + 信号）
  for (const meta of view.cumulative()) {
    if (!meta.formula) continue;
    const rate = evalExpr(meta.formula, exprCtx);
    entity.mood[meta.key] = (entity.mood[meta.key] ?? 0) + rate * simMinutes;
  }

  // ④ 重算派生型（累积型已定值；派生型之间读上一 tick 快照，单遍）
  const derivedCards = view.derived();
  if (derivedCards.length) {
    const derivedCtx: Record<string, number> = { ...entity.mood, ...personaCtx, ...signals };
    for (const meta of derivedCards) derivedCtx[meta.key] = snapshot[meta.key] ?? 0; // 派生互引读快照
    for (const meta of derivedCards) {
      entity.mood[meta.key] = meta.formula ? evalExpr(meta.formula, derivedCtx) : 0;
    }
  }

  // 夹取所有运行时数值变量到声明范围
  for (const meta of view.runtime()) {
    if (meta.kind === 'enum') continue;
    if (typeof entity.mood[meta.key] === 'number') entity.mood[meta.key] = clampToRange(meta, entity.mood[meta.key]!);
  }
}
